#!/usr/bin/env python3
"""
弔图博物馆 · 图库全量/增量导入与压缩脚本 (方案 C: 主仓库存 JSON, 按年拆分图库仓库)
支持: HEIC 伪装 png 自动解码 (pillow-heif) + 多线程并发压图 + 保留动图 + 兼容 2020-2026 所有文件夹
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps, ImageSequence

try:
    import pillow_heif
    pillow_heif.register_heif_opener()
    HEIF_ENABLED = True
except ImportError:
    HEIF_ENABLED = False

ARCHIVE_ROOT = Path(r"E:\弔图博物馆")
PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "public" / "data"
ITEMS_DIR = DATA_DIR / "items"
ASSETS_PARENT = PROJECT_ROOT.parent  # G:\workai\diaotu

SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".heic", ".heif"}
THUMB_MAX = 560
FULL_MAX = 1440
THUMB_QUALITY = 76
FULL_QUALITY = 82

MATERIAL_MAP = {
    ".jpg": "电子包浆 JPG 图像",
    ".jpeg": "高频流转 JPEG 图像",
    ".png": "高保真截图 PNG",
    ".gif": "循环动态 GIF 影画",
    ".webp": "现代压缩 WebP 图像",
    ".heic": "果系高效率 HEIC 图像",
}

SPECIAL_FOLDERS: dict[str, tuple[int, int, str, str, str]] = {
    "弔图 20年": (2020, 12, "2020-12", "2020 年合集", "合集"),
    "弔图 21年1-5月": (2021, 1, "2021-01", "2021 年 1-5 月", "1-5 月"),
    "弔图 21年6月": (2021, 6, "2021-06", "2021 年 6 月", "6 月"),
    "弔图 21年7月": (2021, 7, "2021-07", "2021 年 7 月", "7 月"),
    "弔图 21年8月至年底": (2021, 8, "2021-08", "2021 年 8-12 月", "8-12 月"),
}


def parse_folder_meta(folder_name: str) -> tuple[int, int, str, str, str] | None:
    """容错解析文件夹名 -> (year, month, ymKey, label, shortLabel)"""
    name = folder_name.strip()
    if name in SPECIAL_FOLDERS:
        return SPECIAL_FOLDERS[name]
    m = re.match(r"^弔图\s*(\d{2})\s*年\s*(\d{1,2})\s*月$", name)
    if not m:
        return None
    year = 2000 + int(m.group(1))
    month = int(m.group(2))
    if 1 <= month <= 12:
        return year, month, f"{year}-{month:02d}", f"{year} 年 {month} 月", f"{month} 月"
    return None


def extract_timestamp_from_name(name: str, fallback_ts: float) -> float:
    m = re.search(r"(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})", name)
    if m:
        try:
            return datetime(*map(int, m.groups())).timestamp()
        except ValueError:
            pass
    m = re.search(r"(20\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})", name)
    if m:
        try:
            return datetime(*map(int, m.groups())).timestamp()
        except ValueError:
            pass
    for m in re.finditer(r"(?<!\d)(1[5-9]\d{11}|20\d{11})(?!\d)", name):
        ms = int(m.group(1))
        if 1514764800000 <= ms <= 2051222400000:
            return ms / 1000.0
    for m in re.finditer(r"(?<!\d)(1[5-9]\d{8}|20\d{8})(?!\d)", name):
        sec = int(m.group(1))
        if 1514764800 <= sec <= 2051222400:
            return float(sec)
    return fallback_ts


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
    return img.resize((max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.Resampling.LANCZOS)


def to_rgb_or_rgba(img: Image.Image) -> Image.Image:
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        return img.convert("RGBA")
    return img.convert("RGB")


def process_one(args: tuple[int, int, str, int, float, Path, Path, dict[str, Any], bool]) -> dict[str, Any] | None:
    year, month, ym, idx, sort_ts, src, asset_repo, old, force = args
    sha1 = file_sha1_short(src)
    ext = src.suffix.lower() or ".jpg"
    item_id = f"DT-{year}{month:02d}-{idx:03d}"
    file_slug = f"{idx:03d}-{sha1}"
    thumb_rel = f"thumb/{ym}/{file_slug}.webp"
    thumb_out = asset_repo / thumb_rel
    full_stem = asset_repo / "full" / ym / file_slug
    thumb_out.parent.mkdir(parents=True, exist_ok=True)
    full_stem.parent.mkdir(parents=True, exist_ok=True)

    orig_bytes = src.stat().st_size
    need_process = force or not thumb_out.exists() or not any(
        full_stem.with_suffix(e).exists() for e in (".webp", ".gif", ".png", ".jpg", ".jpeg")
    )

    try:
        if not need_process and old and "fullExt" in old:
            fext = old["fullExt"]
            full_path = full_stem.with_suffix(fext)
            meta = {
                "width": old.get("width", 0),
                "height": old.get("height", 0),
                "animated": old.get("animated", False),
                "fullExt": fext,
                "thumbBytes": thumb_out.stat().st_size,
                "fullBytes": full_path.stat().st_size if full_path.exists() else 0,
            }
        else:
            with Image.open(src) as im:
                is_animated = bool(getattr(im, "is_animated", False)) and getattr(im, "n_frames", 1) > 1
                if is_animated and ext in (".gif", ".webp"):
                    full_path = full_stem.with_suffix(ext)
                    shutil.copy2(src, full_path)
                    first_frame = to_rgb_or_rgba(next(ImageSequence.Iterator(im)).copy())
                    w, h = first_frame.size
                    resize_fit(first_frame, THUMB_MAX).save(thumb_out, "WEBP", quality=THUMB_QUALITY, method=3)
                    meta = {
                        "width": w,
                        "height": h,
                        "animated": True,
                        "fullExt": ext,
                        "thumbBytes": thumb_out.stat().st_size,
                        "fullBytes": full_path.stat().st_size,
                    }
                else:
                    im = ImageOps.exif_transpose(im)
                    im = to_rgb_or_rgba(im)
                    w, h = im.size
                    resize_fit(im, THUMB_MAX).save(thumb_out, "WEBP", quality=THUMB_QUALITY, method=3)
                    full_path = full_stem.with_suffix(".webp")
                    resize_fit(im, FULL_MAX).save(full_path, "WEBP", quality=FULL_QUALITY, method=3)
                    meta = {
                        "width": w,
                        "height": h,
                        "animated": False,
                        "fullExt": ".webp",
                        "thumbBytes": thumb_out.stat().st_size,
                        "fullBytes": full_path.stat().st_size,
                    }
    except Exception as exc:
        print(f"[SKIP] {ym}/{src.name}: {exc}", flush=True)
        return None

    full_rel = f"full/{ym}/{file_slug}{meta['fullExt']}"
    dt_str = datetime.fromtimestamp(sort_ts).strftime("%Y-%m-%d %H:%M:%S")
    return {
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
        "origBytes": orig_bytes,
        "thumbBytes": meta["thumbBytes"],
        "fullBytes": meta["fullBytes"],
        "capturedAt": old.get("capturedAt", dt_str),
        "sortTs": sort_ts,
        "title": old.get("title", ""),
        "caption": old.get("caption", ""),
        "material": old.get("material", MATERIAL_MAP.get(ext, "数字图像")),
        "condition": old.get("condition", infer_condition(orig_bytes, meta["width"], meta["height"], meta["animated"])),
        "seriesId": old.get("seriesId", None),
        "seriesOrder": old.get("seriesOrder", None),
        "eventIds": old.get("eventIds", []),
        "isTreasure": old.get("isTreasure", False),
        "aiDraft": old.get("aiDraft", None),
    }


def load_json(path: Path, default: Any) -> Any:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return default


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="Import and compress meme archive.")
    parser.add_argument("--months", type=str, default="", help="Comma separated YYYY-MM")
    parser.add_argument("--all", action="store_true", help="Import all folders (2020-2026)")
    parser.add_argument("--all-from", type=str, default="", help="Import all folders from YYYY-MM onward")
    parser.add_argument("--workers", type=int, default=6, help="Thread pool workers")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    print(f"HEIF_ENABLED={HEIF_ENABLED}, workers={args.workers}", flush=True)
    target_months = {m.strip() for m in args.months.split(",") if m.strip()}
    folders = []
    for entry in sorted(ARCHIVE_ROOT.iterdir()):
        if not entry.is_dir():
            continue
        parsed = parse_folder_meta(entry.name)
        if not parsed:
            continue
        year, month, ym, label, short_label = parsed
        if target_months and ym not in target_months:
            continue
        if args.all_from and ym < args.all_from:
            continue
        if not args.all and not target_months and not args.all_from:
            continue
        folders.append((year, month, ym, label, short_label, entry))

    folders.sort(key=lambda x: x[2])
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ITEMS_DIR.mkdir(parents=True, exist_ok=True)

    existing_months: dict[str, dict[str, Any]] = {
        m["key"]: m for m in load_json(DATA_DIR / "months.json", [])
    }

    total_items = 0
    total_videos = 0
    total_orig = 0
    total_thumb = 0
    total_full = 0

    for year, month, ym, label, short_label, folder in folders:
        asset_repo = ASSETS_PARENT / f"diaotu-assets-{year}"
        asset_repo.mkdir(parents=True, exist_ok=True)
        month_json_path = ITEMS_DIR / f"{ym}.json"
        old_items = load_json(month_json_path, [])
        old_by_hash = {it["sha1"]: it for it in old_items if "sha1" in it}

        raw_files = []
        for f in folder.iterdir():
            if not f.is_file():
                continue
            ext = f.suffix.lower()
            if ext == ".mp4":
                total_videos += 1
                continue
            if ext not in SUPPORTED_EXTS and ext != "":
                continue
            sort_ts = extract_timestamp_from_name(f.name, f.stat().st_mtime)
            raw_files.append((sort_ts, f.name.lower(), f))
        raw_files.sort(key=lambda x: (x[0], x[1]))

        tasks = []
        for idx, (sort_ts, _, src) in enumerate(raw_files, start=1):
            sha1_peek = file_sha1_short(src)
            old = old_by_hash.get(sha1_peek, {})
            tasks.append((year, month, ym, idx, sort_ts, src, asset_repo, old, args.force))

        items: list[dict[str, Any]] = []
        with ThreadPoolExecutor(max_workers=args.workers) as ex:
            futs = [ex.submit(process_one, t) for t in tasks]
            for fut in as_completed(futs):
                rec = fut.result()
                if rec:
                    items.append(rec)

        items.sort(key=lambda x: x["order"])
        save_json(month_json_path, items)

        m_orig = sum(x["origBytes"] for x in items)
        m_thumb = sum(x["thumbBytes"] for x in items)
        m_full = sum(x["fullBytes"] for x in items)
        prev_m = existing_months.get(ym, {})
        existing_months[ym] = {
            "key": ym,
            "year": year,
            "month": month,
            "label": label,
            "shortLabel": short_label,
            "folderName": folder.name,
            "count": len(items),
            "animatedCount": sum(1 for x in items if x["animated"]),
            "origMB": round(m_orig / 1024 / 1024, 2),
            "thumbMB": round(m_thumb / 1024 / 1024, 2),
            "fullMB": round(m_full / 1024 / 1024, 2),
            "coverThumb": prev_m.get("coverThumb") or (items[0]["thumbPath"] if items else ""),
            "coverId": prev_m.get("coverId") or (items[0]["id"] if items else ""),
            "eraTitle": prev_m.get("eraTitle", ""),
            "eraSubtitle": prev_m.get("eraSubtitle", ""),
        }
        total_items += len(items)
        total_orig += m_orig
        total_thumb += m_thumb
        total_full += m_full
        print(
            f"[OK] {ym} ({folder.name}): {len(items)} items | "
            f"orig={m_orig/1024/1024:.1f}MB -> thumb={m_thumb/1024/1024:.1f}MB + full={m_full/1024/1024:.1f}MB",
            flush=True,
        )

    months_list = sorted(existing_months.values(), key=lambda x: x["key"])
    save_json(DATA_DIR / "months.json", months_list)

    config = load_json(DATA_DIR / "config.json", {})
    asset_bases = config.get("assetBases", {})
    for y in sorted({m["year"] for m in months_list}):
        asset_bases[str(y)] = f"https://litgamemt.github.io/diaotu-assets-{y}/"
    config["assetBases"] = asset_bases
    config["updatedAt"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    save_json(DATA_DIR / "config.json", config)

    # 重建轻量 search-index.json
    search_index = []
    for m in months_list:
        for it in load_json(ITEMS_DIR / f"{m['key']}.json", []):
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
        f"\nTOTAL: {total_items} items | videos skipped: {total_videos} | "
        f"orig={total_orig/1024/1024:.1f}MB -> thumb={total_thumb/1024/1024:.1f}MB + full={total_full/1024/1024:.1f}MB",
        flush=True,
    )


if __name__ == "__main__":
    main()
