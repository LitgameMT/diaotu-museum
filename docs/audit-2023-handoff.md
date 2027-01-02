# 弔图博物馆 · 2023 年图片全量考据验核与推送交接文档

> **交接对象**：WorkBuddy（限免模型并行验核）  
> **交接时间**：2026-12-31  
> **任务目标**：完成 **2023 年全部 12 个月（共 `2,445` 张）** 的逐张真看图 + 联网考据审校 + 索引关键词补全 + 专题标签校对，合并写入馆藏数据并安全推送到 GitHub `LitgameMT/diaotu-museum`（`main` 分支）。  
> **路径更新（2027-01-02）**：主仓库与 7 个 `diaotu-assets-*` 图库已统一迁移至 `G:\workai\diaotu\` 下（详见 `docs/workbuddy-path-migration-notice.md`）。

> **安全说明**：本文档不包含任何 API Key、密码或 GitHub PAT。

---

## 一、项目当前进度总览

截至交接时，主仓库最新数据提交为 `d5c4901`（远端 `origin/main` 截至 `bd3af27` 另有 3 个热词自动更新提交 `4fc681b / 9b26b45 / bd3af27`）。

| 年份 | 已验核月数 | 已验核条数 | 状态 |
| --- | :---: | :---: | --- |
| 2026 | 10 个月 | 480 | 已完成（priority + 补漏清零） |
| 2025 | 12 个月 | 783 | 已完成（priority + 补漏清零） |
| 2024 | 12 个月 | 1,019 | 已完成（priority + 补漏清零） |
| **2023** | **0 个月** | **0 / 2,445** | **本次待完成（全馆唯一未验核年份）** |
| 2022 | 12 个月 | 935 | 已完成（全量清零） |
| 2021 | 4 个月 | 196 | 已完成（全量清零） |
| 2020 | 1 个月 | 18 | 已完成（全量清零） |

---

## 二、2023 年逐月精确清单

| 月份 | 总张数 | 其中 priority 待修 | 已有 keywords | 动图数 | OCR 已扫 | 建议拆分数（每批 ~25–30 张） |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| `2023-01` | 98 | 40 | 17 | 1 | 98 | 4 批 |
| `2023-02` | 99 | 37 | 18 | 0 | 99 | 4 批 |
| `2023-03` | 212 | 68 | 42 | 1 | 212 | 8 批 |
| `2023-04` | 194 | 75 | 44 | 1 | 194 | 7 批 |
| `2023-05` | 264 | 118 | 38 | 0 | 264 | 10 批 |
| `2023-06` | 307 | 119 | 55 | 1 | 307 | 11 批 |
| `2023-07` | 216 | 88 | 47 | 0 | 216 | 8 批 |
| `2023-08` | 271 | 104 | 47 | 0 | 271 | 10 批 |
| `2023-09` | 178 | 79 | 39 | 0 | 178 | 6 批 |
| `2023-10` | 246 | 113 | 43 | 0 | 246 | 9 批 |
| `2023-11` | 158 | 51 | 31 | 0 | 158 | 6 批 |
| `2023-12` | 202 | 88 | 48 | 0 | 204 | 7 批 |
| **合计** | **2,445** | **980** | **469** | **4** | **2,445** | **约 90 批** |

> 建议执行顺序：**从新到旧（`2023-12` → `2023-01`）**，或按限免时间先跑 **priority 980 张** 再补剩余 `1,465` 张。每完成 1~3 个月就合并、提交、推送一次，防止中途中断丢成果。

---

## 三、关键路径与运行环境

- **主仓库**：`G:\workai\diaotu\diaotu-museum`（分支 `main`，远端 `https://github.com/LitgameMT/diaotu-museum.git`）
- **线上站点**：`https://litgamemt.github.io/diaotu-museum/`
- **2023 年图片仓库（本地实体图）**：`G:\workai\diaotu\diaotu-assets-2023\`
  - 每条展品在 `public/data/items/2023-XX.json` 中有 `fullPath`（高清原图相对路径）与 `thumbPath`（缩略图相对路径），绝对路径拼法：
    `G:\workai\diaotu\diaotu-assets-2023\` + `fullPath`（若不存在则回退 `thumbPath`）
- **OCR 缓存（已 100% 扫描完，仅作辅助线索，不可替代看原图）**：`G:\workai\diaotu\diaotu-museum\scripts\.ai_cache\ocr\2023-XX.json`
- **验核缓存目录**：`G:\workai\diaotu\diaotu-museum\scripts\.ai_cache\longcat_audit\2023-XX.json`
- **人工批注豁免文件**：`G:\workai\diaotu\diaotu-museum\scripts\.ai_cache\manual_revisions.json`（当前 19 条）
- **托管 Python**：`F:\AppData\workbuddy\.workbuddy\binaries\python\envs\default\Scripts\python.exe`
- **通用合并脚本（已内置）**：`G:\workai\diaotu\diaotu-museum\scripts\merge_audit_results.py`
- **本地监控看板（可选）**：`G:\workai\diaotu\diaotu-museum\scripts\audit_dashboard.py`（默认 `http://127.0.0.1:8787/`）
- **临时文件目录**：放 `%TEMP%\diaotu_2023_work\`（**绝不要**把拆帧图、裁切图、中间 `manifest/result` JSON 写进仓库目录），合并校验完毕后直接删除。

---

## 四、绝对红线（务必遵守）

1. **禁止打印/提交任何密钥**：不要读取、打印或提交 `.env.local`、API Key、GitHub PAT。
2. **禁止修改热词系统文件**：不要碰 `scripts/fetch_hotwords.py`、`scripts/data/corpus_pool/*`、`scripts/data/snapshots/*`、`public/data/hotwords.json`。
3. **保护人工修改与豁免条目**：绝不要覆盖 `humanVerified: true`、`manual_revisions.json` 内的条目，以及 `PROTECTED_IDS_DEFAULT`（`DT-202401-001`、`DT-202401-008`、`DT-202406-001`、`DT-202512-001`、`DT-202601-004`、`DT-202611-001`）。`merge_audit_results.py` 已内置此保护。
4. **禁止覆盖 `events.json` 新增/改名专题**：`merge_audit_results.py` 会重读磁盘最新 `events.json` 仅做 2023 月份的反向增量同步；**严禁**编造词表外的新专题名称。
5. **推送前必先同步远端**：线上馆长和热词自动任务都会持续向 `origin/main` 推送提交，每次 `git push` 前必须先执行 `git fetch origin main` 并 `git merge --no-edit origin/main`（不要 force push）。
6. **真看原图、严禁猜图**：绝不能仅靠 OCR 或旧标题重写！文字细小的长截图请切片放大看；动图（2023 年共 `4` 张：`01`、`03`、`04`、`06` 各 1 张）务必抽帧确认是否有结尾反转；无法读取的坏图记为 `{"skipped": "bad_image"}`。

---

## 五、专题标签精确白名单（共 23 个，严格区分大小写与标点）

### 重大事件（6 个）
`俄乌冲突`、`叮咚鸡时代`、`高考`、`老马与三角洲`、`格陵兰岛`、`中日关系再恶化`

### IP 与圈层梗（17 个）
`AI笑话`、`原神`、`黑神话：悟空`、`宫崎英高笑话`、`MyGO / 邦邦二创`、`米油除原`、`赛马娘与孤独摇滚二创`、`Minecraft（我的世界）`、`仇恨之书`、`东方圈子笑话`、`抽象二游`、`公主连结`、`集美笑话`、`明日方舟\终末地`、`模板`、`东方project`、`见证笑话`

> **易错提醒**：
> - `明日方舟\终末地` 中间是**反斜杠 `\`**；
> - `MyGO / 邦邦二创` 斜杠前后有**空格**；
> - `Minecraft（我的世界）` 是**全角括号**；
> - `东方project` 的 `project` 全小写；
> - 严禁看到二次元就瞎贴 `原神` / `米油除原`，看到校园/考试图就瞎贴 `高考`，看到日常通知就瞎贴 `叮咚鸡时代`！

---

## 六、考据审校标准与单批输出格式

### 写作风格
- **`title`**：`6~14` 字。像**国家博物馆编目风**般简练庄重，却暗藏幽默，直指图片核心事件或梗。
- **`caption`**：`35~105` 字。**直击真正笑点 / 深层梗 / 原作名场面与真实历史背景**。
  - **绝对禁止**：“图片展示了……”“图中可以看到……”“体现了……”“旧注误认”“已修正”“据搜索结果”等废话或审校元话语！
  - 所有纠错原因、检索依据说明**只写进 `reason` 字段**。
- **`keywords`**：每条必给 `3~6` 个可检索关键词（作品名、角色名、热梗、真实事件、圈层词，单个 `1~18` 字）。
- **联网核查原则**：只要涉及真实人物/新闻/时事/特定台词/游戏或动漫出处/不确定梗，**务必联网核实史实与出处**（可使用 WorkBuddy 内置联网工具，或 `tvly search` CLI），杜绝幻觉；查不到的细节宁可留白，严禁编造姓名、日期、编号。

### 2023 年常见热点背景提示（仅作核查线索，一切以原图与联网核实为准）
- **2023-01~02**：《狂飙》（高启强/安欣）、ChatGPT 爆火 / Bing Sydney、流浪地球2、春节后疫情余波
- **2023-03~05**：孔乙己文学、淄博烧烤、《崩坏：星穹铁道》4 月 26 日公测、《塞尔达传说：王国之泪》5 月 12 日发售、AI 绘画/孙燕姿 AI、笑果事件
- **2023-06~08**：高考（各省作文题）、鼠头鸭脖、瓦格纳兵变（6 月 23–24 日）、《BanG Dream! It's MyGO!!!!!》6 月开播热播、泰坦号潜艇、日本福岛核污染水 8 月 24 日排海
- **2023-09~12**：酱香拿铁、花西子/李佳琦「哪里贵了」、巴以冲突（10 月 7 日）、科目三、《完蛋！我被美女包围了！》、猫meme/哈基米等

### 输出 JSON 格式（每批写为一个独立 JSON 文件）
```json
{
  "DT-202312-001": {
    "changed": true,
    "title": "6到14字编目风标题",
    "caption": "35到105字直击笑点与出处的考据注释（零元话语）",
    "addEvents": ["仅限白名单中的精确专题名"],
    "removeEvents": ["要移除的误标专题名"],
    "keywords": ["关键词1", "关键词2", "关键词3", "关键词4"],
    "reason": "一句话说明纠错点或补挖的深层梗（供后台审校查看）",
    "researchVerified": true,
    "searchQuery": "若联网搜过填精炼词，否则留空",
    "searchEngine": "workbuddy+web"
  }
}
```
> 若某图确实无法读取，写 `"DT-2023XX-YYY": {"skipped": "bad_image"}`。  
> 若原 `title / caption / eventIds` 已经精准到位且无错漏，设 `changed: false`，但**仍请提供 `keywords`**（便于前端搜索与登记卡展示）。

---

## 七、推荐操作流程（PowerShell 5.1）

### Step 1：开工前同步远端
```powershell
git -C G:\workai\diaotu\diaotu-museum fetch origin main
git -C G:\workai\diaotu\diaotu-museum merge --no-edit origin/main
```

### Step 2：生成 2023 年分片 Manifest 到 `%TEMP%\diaotu_2023_work\`
```powershell
$py = "F:\AppData\workbuddy\.workbuddy\binaries\python\envs\default\Scripts\python.exe"
@'
import json
from pathlib import Path

ROOT = Path(r"G:\workai\diaotu\diaotu-museum")
ASSETS = ROOT.parent / "diaotu-assets-2023"
OCR_DIR = ROOT / "scripts" / ".ai_cache" / "ocr"
AUDIT_DIR = ROOT / "scripts" / ".ai_cache" / "longcat_audit"
EVENTS = json.loads((ROOT / "public" / "data" / "events.json").read_text(encoding="utf-8"))
EV_BY_ID = {e["id"]: e["title"] for e in EVENTS}
OUT = Path.home() / "AppData" / "Local" / "Temp" / "diaotu_2023_work"
OUT.mkdir(parents=True, exist_ok=True)

BATCH_SIZE = 28
for m in range(12, 0, -1):
    ym = f"2023-{m:02d}"
    items = json.loads((ROOT / "public" / "data" / "items" / f"{ym}.json").read_text(encoding="utf-8"))
    cache = json.loads((AUDIT_DIR / f"{ym}.json").read_text(encoding="utf-8")) if (AUDIT_DIR / f"{ym}.json").exists() else {}
    ocr = json.loads((OCR_DIR / f"{ym}.json").read_text(encoding="utf-8")) if (OCR_DIR / f"{ym}.json").exists() else {}
    todo = []
    for it in items:
        iid = it["id"]
        if iid in cache or it.get("humanVerified"):
            continue
        fp = ASSETS / it["fullPath"].lstrip("/")
        tp = ASSETS / it["thumbPath"].lstrip("/")
        use_p = fp if fp.exists() else tp
        todo.append({
            "id": iid,
            "catalogNo": it["catalogNo"],
            "ym": ym,
            "year": it["year"],
            "imagePath": str(use_p),
            "animated": bool(it.get("animated")),
            "ocr": str(ocr.get(iid) or "")[:400],
            "oldTitle": str(it.get("title") or ""),
            "oldCaption": str(it.get("caption") or ""),
            "oldEvents": [EV_BY_ID[eid] for eid in (it.get("eventIds") or []) if eid in EV_BY_ID],
            "oldKeywords": list(it.get("keywords") or []),
        })
    for i in range(0, len(todo), BATCH_SIZE):
        part = i // BATCH_SIZE + 1
        out_f = OUT / f"manifest_{ym}_p{part}.json"
        out_f.write_text(json.dumps(todo[i:i+BATCH_SIZE], ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"{ym}: {len(todo)} items -> {(len(todo)+BATCH_SIZE-1)//BATCH_SIZE} batches")
'@ | & $py -
```

### Step 3：并行分配子智能体逐批看图核验
将每个 `manifest_2023-XX_pY.json` 交给一个子智能体（多路并行），输出到对应的 `result_2023-XX_pY.json`。  
**子智能体不能直接改 `public/data/` 或 `scripts/`**，只写自己的 `result_*.json`，避免并发写冲突。

### Step 4：用内置脚本一键原子合并
每完成一个或几个月份，由主控运行：
```powershell
$py = "F:\AppData\workbuddy\.workbuddy\binaries\python\envs\default\Scripts\python.exe"
$files = Get-ChildItem "$env:TEMP\diaotu_2023_work\result_2023-*.json" | ForEach-Object { $_.FullName }
& $py "G:\workai\diaotu\diaotu-museum\scripts\merge_audit_results.py" @files
```
脚本会自动完成：
1. 写入 `scripts/.ai_cache/longcat_audit/2023-XX.json`（不覆盖已有缓存外的人工项）；
2. 写入 `public/data/items/2023-XX.json`（更新 `title`、`caption`、`keywords`、`eventIds`）；
3. 增量同步 `public/data/events.json`（仅增删涉及的 2023 ID）；
4. 重建 `public/data/search-index.json`；
5. 打印 `MERGED_OK loaded=... applied=... skipped=... touched_yms=...`（若发现词表外标签会输出 `[WARN]`）。

### Step 5：质量验收 + 同步推送上线
```powershell
$py = "F:\AppData\workbuddy\.workbuddy\binaries\python\envs\default\Scripts\python.exe"
@'
import json
from pathlib import Path
ROOT = Path(r"G:\workai\diaotu\diaotu-museum")
A = ROOT / "scripts" / ".ai_cache" / "longcat_audit"
tot = done = kw_has = bad_meta = 0
BANNED = ("图片展示了", "图中展示", "旧注", "已修正", "据搜索结果", "原标注")
for m in range(1, 13):
    ym = f"2023-{m:02d}"
    items = json.loads((ROOT / "public" / "data" / "items" / f"{ym}.json").read_text(encoding="utf-8"))
    cache = json.loads((A / f"{ym}.json").read_text(encoding="utf-8")) if (A / f"{ym}.json").exists() else {}
    tot += len(items); done += len(cache)
    for it in items:
        if it.get("keywords"): kw_has += 1
        cap = it.get("caption") or ""
        if any(b in cap for b in BANNED): bad_meta += 1
print(f"2023 CHECK: cached={done}/{tot} ({done/tot*100:.1f}%) keywords={kw_has}/{tot} ({kw_has/tot*100:.1f}%) meta_talk={bad_meta}")
'@ | & $py -

# 安全提交、先拉合并远端（保留热词与线上编辑）、再推送
git -C G:\workai\diaotu\diaotu-museum fetch origin main
git -C G:\workai\diaotu\diaotu-museum add public/data/items/2023-*.json public/data/events.json public/data/search-index.json
git -C G:\workai\diaotu\diaotu-museum commit -m "data(audit): complete 2023 full audit with vision and web verification"
git -C G:\workai\diaotu\diaotu-museum merge --no-edit origin/main
git -C G:\workai\diaotu\diaotu-museum push origin main
```

> **若分阶段推送（推荐）**：每完成 1~3 个月就 `git add` 对应 `public/data/items/2023-XX.json public/data/events.json public/data/search-index.json` 并按上面 `commit -> fetch -> merge -> push` 流程推一次。

### Step 6：收尾清理
确认已全部推送后，删除 `%TEMP%\diaotu_2023_work\` 临时目录。

---

## 八、给 WorkBuddy 的开场指令模板（可直接复制粘贴）

```text
请先完整阅读 G:\workai\diaotu\diaotu-museum\docs\audit-2023-handoff.md，严格按照其中的红线、专题白名单、考据风格、分片步骤与合并脚本，开始并行验核「弔图博物馆」2023 年全部 2,445 张图片（优先从 2023-12 往回推进；每张图务必真看原图 + 必要时联网核实 + 生成 3~6 个 keywords）。每完成 1~2 个月用 scripts/merge_audit_results.py 合并并按文档步骤 fetch/merge 后推送到 origin/main。全程不要碰热词文件、不要打印任何密钥、临时文件放 %TEMP%\diaotu_2023_work\ 并在收尾后清理。
```
