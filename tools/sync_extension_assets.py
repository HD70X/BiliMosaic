#!/usr/bin/env python3
"""将 assets/ 真值资源（离线 OCR 模型、图标、第三方许可声明）、根目录 LICENSE 与 onnxruntime-web WASM 运行时单向同步至 extension/vendor/，并清理历史残留文件。"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = REPO_ROOT / "assets"
EXT_DIR = REPO_ROOT / "extension"
VENDOR_DIR = EXT_DIR / "vendor"

MODEL_FILES = (
    "ch_PP-OCRv4_det_infer.onnx",
    "ch_PP-OCRv4_rec_infer.onnx",
    "ppocr_keys_v1.txt",
)

ICON_FILES = (
    "icon-16.png",
    "icon-32.png",
    "icon-48.png",
    "icon-128.png",
)

ORT_FILES = (
    "ort.wasm.min.mjs",
    "ort-wasm-simd-threaded.mjs",
    "ort-wasm-simd-threaded.wasm",
)

LICENSE_SOURCES = (
    (REPO_ROOT / "LICENSE", "LICENSE"),
    (ASSETS_DIR / "THIRD_PARTY_NOTICES.txt", "THIRD_PARTY_NOTICES.txt"),
)


def sync() -> int:
    models_src = ASSETS_DIR / "models" / "ppocr-v4"
    icons_src = ASSETS_DIR / "icons"
    ort_src = EXT_DIR / "node_modules" / "onnxruntime-web" / "dist"

    missing: list[str] = []
    for name in MODEL_FILES:
        if not (models_src / name).is_file():
            missing.append(str(models_src / name))
    for name in ICON_FILES:
        if not (icons_src / name).is_file():
            missing.append(str(icons_src / name))
    for name in ORT_FILES:
        if not (ort_src / name).is_file():
            missing.append(f"{ort_src / name} (请先在 extension/ 下执行 npm install)")
    for src_path, _dst_name in LICENSE_SOURCES:
        if not src_path.is_file():
            missing.append(str(src_path))

    if missing:
        for item in missing:
            print(f"[ERROR] 缺少待同步文件: {item}", file=sys.stderr)
        return 1

    models_dst = VENDOR_DIR / "models"
    icons_dst = VENDOR_DIR / "icons"
    ort_dst = VENDOR_DIR / "ort"

    for dst in (VENDOR_DIR, models_dst, icons_dst, ort_dst):
        dst.mkdir(parents=True, exist_ok=True)

    expected_vendor_files: set[Path] = set()

    for name in MODEL_FILES:
        target = models_dst / name
        shutil.copy2(models_src / name, target)
        expected_vendor_files.add(target)
    for name in ICON_FILES:
        target = icons_dst / name
        shutil.copy2(icons_src / name, target)
        expected_vendor_files.add(target)
    for name in ORT_FILES:
        target = ort_dst / name
        shutil.copy2(ort_src / name, target)
        expected_vendor_files.add(target)
    for src_path, dst_name in LICENSE_SOURCES:
        target = VENDOR_DIR / dst_name
        shutil.copy2(src_path, target)
        expected_vendor_files.add(target)

    # 清理 extension/vendor/ 中不在当前白名单内的陈旧同步残留
    removed_stale = 0
    for existing in sorted(VENDOR_DIR.rglob("*"), reverse=True):
        if existing.is_file() and existing not in expected_vendor_files:
            existing.unlink()
            removed_stale += 1
        elif existing.is_dir() and not any(existing.iterdir()):
            existing.rmdir()

    total_bytes = sum(p.stat().st_size for p in expected_vendor_files)
    stale_note = f", 清理残留 {removed_stale} 项" if removed_stale else ""
    print(
        f"[OK] 资源同步完成 -> {VENDOR_DIR.relative_to(REPO_ROOT)} "
        f"(模型 {len(MODEL_FILES)} 项, 图标 {len(ICON_FILES)} 项, ORT {len(ORT_FILES)} 项, "
        f"许可声明 {len(LICENSE_SOURCES)} 项{stale_note}, 合计 {total_bytes / (1024 * 1024):.1f} MB)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(sync())
