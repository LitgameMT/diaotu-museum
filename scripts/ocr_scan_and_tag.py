#!/usr/bin/env python3
"""
弔图博物馆 · 高速并发 GLM-OCR 全量扫描 + 重大事件/IP梗精准归类脚本
阶段 1: 并发调用智谱 GLM-OCR 提取文字，缓存至 scripts/.ai_cache/ocr/{ym}.json (支持断点续跑)
阶段 2: 根据严谨的关键词规则库（支持中/英/别名，防误命中）将命中图片归入对应常设专题
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import re
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "public" / "data"
ITEMS_DIR = DATA_DIR / "items"
ASSETS_PARENT = PROJECT_ROOT.parent
OCR_CACHE_DIR = PROJECT_ROOT / "scripts" / ".ai_cache" / "ocr"
ENV_FILE = PROJECT_ROOT / ".env.local"

# 高精准关键词规则库（区分必须词与防误命中上下文）
TOPIC_RULES: dict[str, dict[str, Any]] = {
    "EV-EVT-RUUA": {
        "keywords": [
            "俄乌", "乌克兰", "俄罗斯", "泽连斯基", "普京", "基辅", "顿巴斯", "克里米亚",
            "马里乌波尔", "巴赫穆特", "瓦格纳", "北约", "乌军", "俄军", "特别军事行动",
            "鹅乌", "大鹅", "小泽", "海马斯", "绍伊古", "普里戈任", "ukraine", "russia", "putin", "zelensky",
        ],
    },
    "EV-EVT-PANDEMIC": {
        "keywords": [
            "核酸", "健康码", "行程码", "封控", "静默管理", "方舱", "大白", "奥密克戎",
            "羊了", "阳了", "小阳人", "新冠", "疫情", "防疫", "解封", "抗原", "连花清瘟",
            "居家隔离", "全员检测", "48小时", "24小时核酸", "动态清零", "黄码", "红码",
            "混管", "密接", "次密接", "封校", "教务处通知", "网课", "腾讯会议",
        ],
    },
    "EV-EVT-GAOKAO": {
        "keywords": [
            "高考", "届高考", "高考倒计时", "高考作文", "准考证", "填志愿", "高考数学",
            "高考成绩", "高三", "一模", "二模", "本科线", "一本线", "清北", "考点",
        ],
    },
    "EV-EVT-AI": {
        "keywords": [
            "chatgpt", "gpt-4", "gpt4", "gpt-3", "gpt-5", "openai", "deepseek", "gemini",
            "claude", "sora", "midjourney", "stable diffusion", "ai绘画", "ai生成",
            "人工智能", "大模型", "提示词", "prompt", "copilot", "sam altman",
            "梁文锋", "grok", "通义千问", "文心一言", "豆包", "llm", "suno", "cursor",
        ],
    },
    "EV-EVT-SPORTS": {
        "keywords": [
            "世界杯", "梅西", "c罗", "姆巴佩", "内马尔", "阿根廷", "奥运会", "奥运",
            "潘展乐", "郑钦文", "全红婵", "孙颖莎", "王楚钦", "樊振东", "马龙", "苏炳添",
            "科比", "曼巴", "牢大", "耐摔王", "直升机", "冰红茶", "詹姆斯", "nba", "国足",
            "欧冠", "英超", "库里", "姆总监", "卡塔尔", "巴黎奥运", "东京奥运", "谷爱凌",
        ],
    },
    "EV-IP-GENSHIN": {
        "keywords": [
            "原神", "派蒙", "钟离", "芙宁娜", "胡桃", "纳西妲", "雷电将军", "刻晴",
            "温迪", "提瓦特", "原石", "纠缠之缘", "米哈游", "genshin", "原神启动",
            "原批", "原魔", "米卫兵", "米学长", "散兵", "流浪者", "那维莱特",
            "水龙王", "阿蕾奇诺", "宵宫", "甘雨", "神里绫华", "申鹤", "八重神子",
            "可莉", "七七", "迪卢克", "莫娜", "凝光", "圣遗物", "深渊",
        ],
    },
    "EV-IP-BMWF": {
        "keywords": [
            "黑神话", "黑猴", "天命人", "虎先锋", "广智", "游科", "游戏科学", "冯骥",
            "杨奇", "黑风山", "金池长老", "白衣秀士", "黄风大圣",
            "四妹", "定身术", "筋斗云", "灵虚子", "亢金龙",
            "小西天", "黄眉", "百眼魔君", "大圣残躯", "黑神话悟空", "wukong", "black myth",
            "既见未来", "为何不拜", "直面天命", "八十一难",
        ],
    },
    "EV-IP-MIYAZAKI": {
        "keywords": [
            "宫崎英高", "老贼", "艾尔登法环", "老头环", "黑暗之魂", "黑魂", "dark souls",
            "black souls", "elden ring", "只狼", "sekiro", "血源", "血源诅咒", "bloodborne",
            "恶魔之魂", "魂系", "魂学", "褪色者", "不死人", "传火", "薪王", "防火女",
            "女武神", "玛莲妮亚", "拉塔恩", "梅琳娜", "拉妮", "交界地", "赐福", "毒沼泽",
            "你死了", "you died", "犹犹豫豫", "就会败北", "剑圣",
            "英高", "fromsoftware", "魂三", "魂一", "魂二", "环学家", "黄金树幽影",
            "拉达冈", "葛瑞克", "大树守卫", "米凯拉",
        ],
    },
    "EV-IP-MYGO": {
        "keywords": [
            "mygo", "crychic", "春日影", "千早爱音", "长崎素世", "丰川祥子", "椎名立希",
            "高松灯", "要乐奈", "ave mujica", "mujica", "邦邦", "bang dream", "为什么要演奏",
            "演奏春日影", "组一辈子", "anon", "soyo", "tomori", "taki", "saki",
            "客服小祥", "大莫老师", "若叶睦", "三角初华", "祐天寺若麦",
        ],
    },
    "EV-IP-STARRAIL": {
        "keywords": [
            "星穹铁道", "星铁", "流萤", "砂金", "卡芙卡", "银狼", "符玄", "丹恒",
            "开拓者", "星琼", "黄泉", "知更鸟", "黑塔", "阮梅", "景元", "克拉拉",
            "三月七", "瓦尔特", "姬子", "匹诺康尼", "罗浮", "仙舟", "honkai", "star rail",
            "布洛妮娅", "希儿", "镜流", "饮月", "萨姆", "波提欧", "翡翠", "星期日",
        ],
    },
    "EV-IP-BOCCHI-UMA": {
        "keywords": [
            "赛马娘", "特雷森", "孤独摇滚", "后藤一里", "波奇", "喜多", "山田凉", "伊地知虹夏",
            "结束乐队", "东海帝王", "黄金船", "目白麦昆", "小栗帽", "曼城茶座", "无声铃鹿",
            "特别周", "米浴", "umamusume", "bocchi", "波奇酱", "starry",
            "曼波", "诗歌剧",
        ],
    },
    "EV-IP-MC": {
        "keywords": [
            "minecraft", "我的世界", "玩mc", "苦力怕", "史蒂夫", "末影人", "末影龙",
            "钻石镐", "合成台", "工作台", "红石", "mc联机", "凋灵",
            "方块人", "爬行者", "creeper", "steve",
        ],
    },
    "EV-IP-LOL": {
        "keywords": [
            "英雄联盟", "lol", "lpl", "lck", "faker", "uzi", "theshy", "rookie", "knight",
            "chovy", "keria", "gumayusi", "zeus", "oner", "blg", "edg", "rng", "tes",
            "jdg", "wbg", "t1", "gen.g", "drx", "dk", "ig", "fpx", "召唤师峡谷", "s赛",
            "全球总决赛", "大飞", "乌兹", "晒哥", "亚索", "提莫", "瑞兹",
            "峡谷之巅", "msi", "uzi永远滴神", "clearlove", "jackeylove",
        ],
    },
}


def load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    for line in ENV_FILE.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
    return env


def load_json(path: Path, default: Any) -> Any:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return default


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def img_to_jpeg_b64(img_path: Path, max_side: int = 860, quality: int = 78) -> str:
    with Image.open(img_path) as im:
        im = im.convert("RGB")
        w, h = im.size
        if max(w, h) > max_side:
            s = max_side / float(max(w, h))
            im = im.resize((max(1, int(w * s)), max(1, int(h * s))), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=quality)
        return base64.b64encode(buf.getvalue()).decode("ascii")


def clean_ocr_text(raw: str) -> str:
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", raw or "")
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:600]


def call_glm_ocr(env: dict[str, str], img_path: Path) -> str:
    try:
        b64 = img_to_jpeg_b64(img_path)
    except Exception:
        return ""
    body = json.dumps({"model": "glm-ocr", "file": f"data:image/jpeg;base64,{b64}"}).encode("utf-8")
    req = urllib.request.Request(
        env["ZHIPU_OCR_URL"],
        data=body,
        headers={
            "Authorization": "Bearer " + env["ZHIPU_API_KEY"],
            "Content-Type": "application/json",
        },
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=35) as r:
                data = json.loads(r.read().decode("utf-8"))
                return clean_ocr_text(str(data.get("md_results", "")))
        except urllib.error.HTTPError as e:
            if e.code == 429:
                time.sleep(2.5 * (attempt + 1))
                continue
            return ""
        except Exception:
            if attempt == 2:
                return ""
            time.sleep(1.0 * (attempt + 1))
    return ""


def match_topics(text: str) -> list[tuple[str, list[str]]]:
    if not text:
        return []
    low = text.lower()
    hits = []
    for ev_id, rule in TOPIC_RULES.items():
        matched_kws = []
        for kw in rule["keywords"]:
            kw_l = kw.lower()
            if kw_l.isascii() and len(kw_l) <= 4:
                # 短英文词做边界校验，防止 "ai" 误命中 "wait" / "said" / "lol" 误命中 "lollipop"
                if re.search(rf"(?<![a-z0-9]){re.escape(kw_l)}(?![a-z0-9])", low):
                    matched_kws.append(kw)
            else:
                if kw_l in low:
                    matched_kws.append(kw)
        if matched_kws:
            hits.append((ev_id, matched_kws))
    return hits


def rebuild_search_index() -> None:
    months = load_json(DATA_DIR / "months.json", [])
    idx = []
    for m in months:
        for it in load_json(ITEMS_DIR / f"{m['key']}.json", []):
            idx.append({
                "id": it["id"], "catalogNo": it["catalogNo"], "ym": it["ym"],
                "title": it.get("title", ""), "caption": it.get("caption", ""),
                "eventIds": it.get("eventIds", []), "seriesId": it.get("seriesId"),
                "thumbPath": it["thumbPath"], "year": it["year"], "month": it["month"],
                "animated": it.get("animated", False), "isTreasure": it.get("isTreasure", False),
            })
    save_json(DATA_DIR / "search-index.json", idx)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--months", type=str, default="", help="Comma separated YYYY-MM")
    parser.add_argument("--all", action="store_true", help="Scan all months")
    parser.add_argument("--workers", type=int, default=10, help="Concurrent OCR workers")
    parser.add_argument("--match-only", action="store_true", help="Only match existing OCR cache without API calls")
    parser.add_argument("--apply", action="store_true", help="Apply matches into items JSON and events.json")
    args = parser.parse_args()

    env = load_env()
    months_meta = load_json(DATA_DIR / "months.json", [])
    if args.all:
        target_months = [m["key"] for m in months_meta]
    else:
        target_months = [m.strip() for m in args.months.split(",") if m.strip()]
    if not target_months:
        raise SystemExit("Specify --months or --all")

    events = load_json(DATA_DIR / "events.json", [])
    ev_map = {e["id"]: e for e in events}
    total_hits: dict[str, int] = {e["id"]: 0 for e in events}
    t0 = time.time()

    for ym in target_months:
        mp = ITEMS_DIR / f"{ym}.json"
        if not mp.exists():
            continue
        items = load_json(mp, [])
        ocr_cache_path = OCR_CACHE_DIR / f"{ym}.json"
        ocr_map: dict[str, str] = load_json(ocr_cache_path, {})

        if not args.match_only:
            need = [it for it in items if it["id"] not in ocr_map]
            if need:
                print(f"[OCR] {ym}: scanning {len(need)}/{len(items)} images (workers={args.workers})...", flush=True)
                mt0 = time.time()
                done = 0
                def _work(it: dict[str, Any]) -> tuple[str, str]:
                    p = ASSETS_PARENT / f"diaotu-assets-{it['year']}" / it["thumbPath"]
                    if not p.exists():
                        return it["id"], ""
                    return it["id"], call_glm_ocr(env, p)

                with ThreadPoolExecutor(max_workers=args.workers) as ex:
                    futs = [ex.submit(_work, it) for it in need]
                    for fut in as_completed(futs):
                        iid, txt = fut.result()
                        ocr_map[iid] = txt
                        done += 1
                        if done % 40 == 0 or done == len(need):
                            save_json(ocr_cache_path, ocr_map)
                print(f"  [OK] {ym} OCR done in {time.time()-mt0:.1f}s", flush=True)

        # 关键词精准归类
        month_hits = 0
        changed = False
        for it in items:
            # 合并 OCR 文字 + 已有 AI 草稿 + 已有标题/注释
            draft = it.get("aiDraft") or {}
            blob = " ".join([
                ocr_map.get(it["id"], ""),
                draft.get("ocrExcerpt", ""),
                draft.get("suggestedTitle", ""),
                draft.get("suggestedEvent", ""),
                it.get("title", ""),
                it.get("caption", ""),
            ])
            matches = match_topics(blob)
            if matches:
                month_hits += 1
                if args.apply:
                    for ev_id, kws in matches:
                        if ev_id not in ev_map:
                            continue
                        if ev_id not in it.get("eventIds", []):
                            it.setdefault("eventIds", []).append(ev_id)
                            changed = True
                        if it["id"] not in ev_map[ev_id]["itemIds"]:
                            ev_map[ev_id]["itemIds"].append(it["id"])
                        if not ev_map[ev_id].get("coverId"):
                            ev_map[ev_id]["coverId"] = it["id"]
                        # 同步把简短 OCR 摘录和命中的词保存进 aiDraft 便于复核
                        if not it.get("aiDraft"):
                            it["aiDraft"] = {
                                "suggestedTitle": "",
                                "suggestedEvent": ev_map[ev_id]["title"],
                                "ocrExcerpt": ocr_map.get(it["id"], "")[:200],
                                "matchedKeywords": kws[:5],
                            }
                        total_hits[ev_id] = total_hits.get(ev_id, 0) + 1
        if args.apply and changed:
            save_json(mp, items)
        print(f"[MATCH] {ym}: {month_hits}/{len(items)} matched", flush=True)

    if args.apply:
        # 排序各专题内 itemIds，保证时间顺序一致
        for ev in events:
            ev["itemIds"] = sorted(set(ev["itemIds"]))
        save_json(DATA_DIR / "events.json", events)
        rebuild_search_index()

    print(f"\n=== SUMMARY ({time.time()-t0:.1f}s) ===", flush=True)
    for ev in events:
        print(f"  {ev['title']:18s} | total={len(ev['itemIds']):4d} | newly_matched={total_hits.get(ev['id'], 0)}", flush=True)


if __name__ == "__main__":
    main()
