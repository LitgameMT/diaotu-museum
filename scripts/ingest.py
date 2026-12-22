#!/usr/bin/env python3
"""
弔图博物馆 · 图库导入与压缩脚本 (方案 C: 主仓库存 JSON, 按年拆分图库仓库)
用法示例:
  python scripts/ingest.py --months 2022-12,2024-06,2025-12
  python scripts/ingest.py --all-from 2022-01
  python scripts/ingest.py --months 2026-01 --incremental
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
from datetime import datetime
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps, ImageSequence

ARCHIVE_ROOT = Path(r"E:\弔图博物馆")
PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "public" / "data"
ITEMS_DIR = DATA_DIR / "items"
ASSETS_PARENT = PROJECT_ROOT.parent  # G:\ai-study

SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".webp"}
THUMB_MAX = 560
FULL_MAX = 1440
THUMB_QUALITY = 76
FULL_QUALITY = 82

# 有趣的馆藏文物材质映射（一本正经的冷幽默编目）
MATERIAL_MAP = {
    ".jpg": "电子包浆 JPG 图像",
    ".jpeg": "高频流转 JPEG 图像",
    ".png": "高保真截图 PNG",
    ".gif": "循环动态 GIF 影画",
    ".webp": "现代压缩 WebP 图像",
}


def parse_folder_ym(folder_name: str) -> tuple[int, int, str] | None:
    """容错解析文件夹名, 如 '弔图 22年12月', '弔图 23年 1月'"""
    m = re.match(r"^弔图\s*(\d{2})\s*年\s*(\d{1,2})\s*月$", folder_name.strip())
    if not m:
        return None
    year = 2000 + int(m.group(1))
    month = int(m.group(2))
    if 1 <= month <= 12:
        return year, month, f"{year}-{month:02d}"
    return None


def extract_timestamp_from_name(name: str, fallback_ts: float) -> tuple[float, str]:
    """尝试从微信/QQ/小红书/相机文件名提取时间戳，用于保持连续保存顺序"""
    # 1) YYYYMMDD_HHMMSS
    m = re.search(r"(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})", name)
    if m:
        try:
            dt = datetime(*map(int, m.groups()))
            return dt.timestamp(), "filename-datetime"
        except ValueError:
            pass
    # 2) Screenshot_2025-12-11-15-26-22
    m = re.search(r"(20\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})", name)
    if m:
        try:
            dt = datetime(*map(int, m.groups()))
            return dt.timestamp(), "filename-datetime"
        except ValueError:
            pass
    # 3) 13位毫秒时间戳 (2018-2035)
    for m in re.finditer(r"(?<!\d)(1[5-9]\d{11}|20\d{11})(?!\d)", name):
        ms = int(m.group(1))
        if 1514764800000 <= ms <= 2051222400000:
            return ms / 1000.0, "filename-epoch-ms"
    # 4) 10位秒级时间戳
    for m in re.finditer(r"(?<!\d)(1[5-9]\d{8}|20\d{8})(?!\d)", name):
        sec = int(m.group(1))
        if 1514764800 <= sec <= 2051222400:
            return float(sec), "filename-epoch-s"
    return fallback_ts, "file-mtime"


def file_sha1_short(path: Path) -> str:
    h = hashlib.sha1()
    with path.open("rb") as f:
        while chunk := f.read(65536):
            h.update(chunk)
    return h.hexdigest()[:10]


def infer_condition(size_bytes: int, width: int, height: int, is_animated: bool) -> str:
    if is_animated:
        return "帧率尚可，可循环播放"
    pixels = max(width * height, 1)
    bpp = size_bytes / pixels
    if bpp < 0.08:
        return "包浆浓厚，历经多次转发"
    if bpp < 0.22:
        return "品相端正，轻微压缩痕"
    if bpp < 0.55:
        return "清晰完好，如初见般鲜活"
    return "馆藏级原画，纤毫毕现"


def resize_fit(img: Image.Image, max_side: int) -> Image.Image:
    w, h = img.size
    if max(w, h) <= max_side:
        return img
    scale = max_side / float(max(w, h))
    new_size = (max(1, int(round(w * scale))), max(1, int(round(h * scale))))
    return img.resize(new_size, Image.Resampling.LANCZOS)


def to_rgb_or_rgba(img: Image.Image) -> Image.Image:
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        return img.convert("RGBA")
    return img.convert("RGB")


def process_image(src: Path, thumb_out: Path, full_out_stem: Path) -> dict[str, Any]:
    """压缩生成缩略图 + 浏览图（动图保留原动画格式）"""
    orig_bytes = src.stat().st_size
    ext = src.suffix.lower()
    thumb_out.parent.mkdir(parents=True, exist_ok=True)
    full_out_stem.parent.mkdir(parents=True, exist_ok=True)

    with Image.open(src) as im:
        is_animated = bool(getattr(im, "is_animated", False)) and getattr(im, "n_frames", 1) > 1
        if is_animated:
            # 动图保留原文件以不丢帧动画，缩略图取首帧 webp
            full_path = full_out_stem.with_suffix(ext)
            shutil.copy2(src, full_path)
            first_frame = next(ImageSequence.Iterator(im)).copy()
            first_frame = to_rgb_or_rgba(first_frame)
            w, h = first_frame.size
            thumb_im = resize_fit(first_frame, THUMB_MAX)
            thumb_im.save(thumb_out, "WEBP", quality=THUMB_QUALITY, method=4)
            return {
                "width": w,
                "height": h,
                "animated": True,
                "fullExt": ext,
                "thumbBytes": thumb_out.stat().st_size,
                "fullBytes": full_path.stat().st_size,
                "origBytes": orig_bytes,
            }

        # 静态图: EXIF 方向纠偏 + 双尺寸 WebP
        im = ImageOps.exif_transpose(im)
        im = to_rgb_or_rgba(im)
        w, h = im.size

        thumb_im = resize_fit(im, THUMB_MAX)
        thumb_im.save(thumb_out, "WEBP", quality=THUMB_QUALITY, method=4)

        full_im = resize_fit(im, FULL_MAX)
        full_path = full_out_stem.with_suffix(".webp")
        full_im.save(full_path, "WEBP", quality=FULL_QUALITY, method=4)

        return {
            "width": w,
            "height": h,
            "animated": False,
            "fullExt": ".webp",
            "thumbBytes": thumb_out.stat().st_size,
            "fullBytes": full_path.stat().st_size,
            "origBytes": orig_bytes,
        }


def load_json(path: Path, default: Any) -> Any:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return default


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="Import and compress meme archive into museum datasets.")
    parser.add_argument("--months", type=str, default="", help="Comma separated YYYY-MM, e.g. 2022-12,2024-06,2025-12")
    parser.add_argument("--all-from", type=str, default="", help="Import all months from YYYY-MM onward")
    parser.add_argument("--force", action="store_true", help="Recompress even if target files exist")
    args = parser.parse_args()

    if not ARCHIVE_ROOT.exists():
        raise SystemExit(f"Archive root not found: {ARCHIVE_ROOT}")

    target_months = {m.strip() for m in args.months.split(",") if m.strip()}
    all_from = args.all_from.strip()

    folders: list[tuple[int, int, str, Path]] = []
    for entry in sorted(ARCHIVE_ROOT.iterdir()):
        if not entry.is_dir():
            continue
        parsed = parse_folder_ym(entry.name)
        if not parsed:
            continue
        year, month, ym = parsed
        if target_months and ym not in target_months:
            continue
        if all_from and ym < all_from:
            continue
        if not target_months and not all_from:
            continue
        folders.append((year, month, ym, entry))

    folders.sort(key=lambda x: (x[0], x[1]))
    if not folders:
        raise SystemExit("No matching month folders found.")

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ITEMS_DIR.mkdir(parents=True, exist_ok=True)

    existing_months: dict[str, dict[str, Any]] = {
        m["key"]: m for m in load_json(DATA_DIR / "months.json", [])
    }

    total_new = 0
    total_skipped_video = 0
    total_orig_bytes = 0
    total_thumb_bytes = 0
    total_full_bytes = 0
    touched_years: set[int] = set()

    for year, month, ym, folder in folders:
        touched_years.add(year)
        asset_repo = ASSETS_PARENT / f"diaotu-assets-{year}"
        asset_repo.mkdir(parents=True, exist_ok=True)

        # 保留现有已策展条目（按 sha1 关联）
        month_json_path = ITEMS_DIR / f"{ym}.json"
        old_items = load_json(month_json_path, [])
        old_by_hash: dict[str, dict[str, Any]] = {
            it["sha1"]: it for it in old_items if "sha1" in it
        }

        raw_files: list[tuple[float, str, Path]] = []
        for f in folder.iterdir():
            if not f.is_file():
                continue
            ext = f.suffix.lower()
            if ext == ".mp4":
                total_skipped_video += 1
                continue
            if ext not in SUPPORTED_EXTS:
                continue
            st = f.stat()
            sort_ts, ts_source = extract_timestamp_from_name(f.name, st.st_mtime)
            raw_files.append((sort_ts, f.name.lower(), f))

        # 按提取的时间戳升序（确保连续保存的图片挨在一起）
        raw_files.sort(key=lambda x: (x[0], x[1]))

        items: list[dict[str, Any]] = []
        month_orig = 0
        month_thumb = 0
        month_full = 0

        for idx, (sort_ts, _, src) in enumerate(raw_files, start=1):
            sha1 = file_sha1_short(src)
            ext = src.suffix.lower()
            item_id = f"DT-{year}{month:02d}-{idx:03d}"
            file_slug = f"{idx:03d}-{sha1}"
            thumb_rel = f"thumb/{ym}/{file_slug}.webp"
            thumb_out = asset_repo / thumb_rel
            full_stem = asset_repo / "full" / ym / file_slug

            need_process = args.force or not thumb_out.exists() or not any(
                (full_stem.with_suffix(e)).exists() for e in (".webp", ".gif", ".png", ".jpg", ".jpeg")
            )
            try:
                if need_process:
                    meta = process_image(src, thumb_out, full_stem)
                else:
                    # 复用已压缩产物信息
                    existing_old = old_by_hash.get(sha1)
                    if existing_old and "fullExt" in existing_old:
                        fext = existing_old["fullExt"]
                        full_path = full_stem.with_suffix(fext)
                        meta = {
                            "width": existing_old.get("width", 0),
                            "height": existing_old.get("height", 0),
                            "animated": existing_old.get("animated", False),
                            "fullExt": fext,
                            "thumbBytes": thumb_out.stat().st_size,
                            "fullBytes": full_path.stat().st_size if full_path.exists() else 0,
                            "origBytes": src.stat().st_size,
                        }
                    else:
                        meta = process_image(src, thumb_out, full_stem)
            except Exception as exc:
                print(f"[SKIP] {src.name}: {exc}")
                continue

            full_rel = f"full/{ym}/{file_slug}{meta['fullExt']}"
            dt_str = datetime.fromtimestamp(sort_ts).strftime("%Y-%m-%d %H:%M:%S")
            old = old_by_hash.get(sha1, {})

            record: dict[str, Any] = {
                "id": old.get("id", item_id),
                "catalogNo": old.get("catalogNo", item_id),
                "year": year,
                "month": month,
                "ym": ym,
                "order": idx,
                "sha1": sha1,
                "originalName": src.name,
                "origExt": ext,
                "thumbPath": thumb_rel,
                "fullPath": full_rel,
                "fullExt": meta["fullExt"],
                "width": meta["width"],
                "height": meta["height"],
                "animated": meta["animated"],
                "origBytes": meta["origBytes"],
                "thumbBytes": meta["thumbBytes"],
                "fullBytes": meta["fullBytes"],
                "capturedAt": old.get("capturedAt", dt_str),
                "sortTs": sort_ts,
                # 以下为人工/未来 AI 策展字段，增量重跑时保留
                "title": old.get("title", ""),
                "caption": old.get("caption", ""),
                "material": old.get("material", MATERIAL_MAP.get(ext, "数字图像")),
                "condition": old.get("condition", infer_condition(meta["origBytes"], meta["width"], meta["height"], meta["animated"])),
                "seriesId": old.get("seriesId", None),
                "seriesOrder": old.get("seriesOrder", None),
                "eventIds": old.get("eventIds", []),
                "isTreasure": old.get("isTreasure", False),
                "aiDraft": old.get("aiDraft", None),
            }
            items.append(record)
            month_orig += meta["origBytes"]
            month_thumb += meta["thumbBytes"]
            month_full += meta["fullBytes"]

        save_json(month_json_path, items)

        prev_month = existing_months.get(ym, {})
        existing_months[ym] = {
            "key": ym,
            "year": year,
            "month": month,
            "label": f"{year} 年 {month} 月",
            "shortLabel": f"{month} 月",
            "folderName": folder.name,
            "count": len(items),
            "animatedCount": sum(1 for x in items if x["animated"]),
            "origMB": round(month_orig / 1024 / 1024, 2),
            "thumbMB": round(month_thumb / 1024 / 1024, 2),
            "fullMB": round(month_full / 1024 / 1024, 2),
            "coverThumb": prev_month.get("coverThumb") or (items[0]["thumbPath"] if items else ""),
            "coverId": prev_month.get("coverId") or (items[0]["id"] if items else ""),
            "eraTitle": prev_month.get("eraTitle", ""),
            "eraSubtitle": prev_month.get("eraSubtitle", ""),
        }
        total_new += len(items)
        total_orig_bytes += month_orig
        total_thumb_bytes += month_thumb
        total_full_bytes += month_full
        print(
            f"[OK] {ym} ({folder.name}): {len(items)} items | "
            f"orig={month_orig/1024/1024:.1f}MB -> thumb={month_thumb/1024/1024:.1f}MB + full={month_full/1024/1024:.1f}MB"
        )

    # 更新 months.json（按时间倒序或正序，前端自由切）
    months_list = sorted(existing_months.values(), key=lambda x: x["key"])
    save_json(DATA_DIR / "months.json", months_list)

    # 初始化/更新 config.json
    config = load_json(DATA_DIR / "config.json", {})
    asset_bases = config.get("assetBases", {})
    for y in sorted(touched_years | {m["year"] for m in months_list}):
        asset_bases[str(y)] = f"https://litgamemt.github.io/diaotu-assets-{y}/"
    config = {
        "museumTitle": "弔图博物馆",
        "museumSubtitle": "新世代电子史书 · 模因与梗图编年馆藏",
        "curator": "白玖",
        "repoOwner": "LitgameMT",
        "repoName": "diaotu-museum",
        "repoBranch": "main",
        "blogUrl": "https://litgamemt.github.io/",
        "assetMode": "per-year-pages",
        "assetBases": asset_bases,
        "giscus": {
            "repo": "LitgameMT/LitgameMT.github.io",
            "repoId": "R_kgDOWPMXAg",
            "category": "Announcements",
            "categoryId": "DIC_kwDOWPMXAs4DNMyQ",
            "lang": "zh-CN",
        },
        "supabase": config.get("supabase", {"enabled": False, "url": "", "anonKey": "", "bucket": "pending-submissions"}),
        "updatedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    save_json(DATA_DIR / "config.json", config)

    # 初始化空的 events.json 与 series.json（如果尚不存在）
    if not (DATA_DIR / "events.json").exists():
        save_json(DATA_DIR / "events.json", [])
    if not (DATA_DIR / "series.json").exists():
        save_json(DATA_DIR / "series.json", [])

    # 重建轻量 search-index.json
    search_index = []
    for m in months_list:
        m_items = load_json(ITEMS_DIR / f"{m['key']}.json", [])
        for it in m_items:
            search_index.append({
                "id": it["id"],
                "catalogNo": it["catalogNo"],
                "ym": it["ym"],
                "title": it.get("title", ""),
                "caption": it.get("caption", ""),
                "eventIds": it.get("eventIds", []),
                "seriesId": it.get("seriesId"),
                "thumbPath": it["thumbPath"],
                "year": it["year"],
                "month": it["month"],
                "animated": it.get("animated", False),
                "isTreasure": it.get("isTreasure", False),
            })
    save_json(DATA_DIR / "search-index.json", search_index)

    print(
        f"\nSUMMARY: {total_new} items processed | videos skipped: {total_skipped_video} | "
        f"orig: {total_orig_bytes/1024/1024:.1f}MB -> thumb: {total_thumb_bytes/1024/1024:.1f}MB + full: {total_full_bytes/1024/1024:.1f}MB"
    )


if __name__ == "__main__":
    main()
