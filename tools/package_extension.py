#!/usr/bin/env python3
"""严格按文件白名单校验 extension/ 并打包 Chrome & Edge MV3 扩展压缩包至 tmp/builds/，构建后逐字节回验产物。"""

from __future__ import annotations

import argparse
import json
import sys
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = REPO_ROOT / "extension"
BUILDS_DIR = REPO_ROOT / "tmp" / "builds"

# 唯一打包文件白名单（按此清单写入 ZIP，不再遍历目录盲打）
PACKAGE_FILES: tuple[str, ...] = (
    "manifest.json",
    "background.js",
    "offscreen.html",
    "offscreen.js",
    "popup/popup.html",
    "popup/popup.css",
    "popup/popup.js",
    "src/content/selectors.js",
    "src/content/content.css",
    "src/content/content.js",
    "src/core/ppocr_engine.js",
    "src/core/cover_url.js",
    "src/core/filter_levels.js",
    "src/core/cover_download.js",
    "src/core/cover_queue.js",
    "src/core/cover_color_stroke.js",
    "src/core/cover_language.js",
    "src/core/cover_analyzer.js",
    "vendor/LICENSE",
    "vendor/THIRD_PARTY_NOTICES.txt",
    "vendor/models/ch_PP-OCRv4_det_infer.onnx",
    "vendor/models/ch_PP-OCRv4_rec_infer.onnx",
    "vendor/models/ppocr_keys_v1.txt",
    "vendor/ort/ort.wasm.min.mjs",
    "vendor/ort/ort-wasm-simd-threaded.mjs",
    "vendor/ort/ort-wasm-simd-threaded.wasm",
    "vendor/icons/icon-16.png",
    "vendor/icons/icon-32.png",
    "vendor/icons/icon-48.png",
    "vendor/icons/icon-128.png",
)

ALLOWED_DEV_ONLY_TOP_DIRS = {"node_modules", "dist", ".git"}
ALLOWED_DEV_ONLY_FILES = {"package.json", "package-lock.json"}
IGNORED_OS_FILENAMES = {".DS_Store"}


def verify_zip_archive(zip_path: Path, ext_dir: Path, expected_paths: list[str]) -> list[str]:
    errors: list[str] = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        bad_entry = zf.testzip()
        if bad_entry is not None:
            errors.append(f"ZIP CRC 校验失败: {bad_entry}")
        actual_names = zf.namelist()
        if actual_names != expected_paths:
            extra = sorted(set(actual_names) - set(expected_paths))
            missing = sorted(set(expected_paths) - set(actual_names))
            if extra:
                errors.append(f"ZIP 混入白名单外条目: {extra}")
            if missing:
                errors.append(f"ZIP 缺失白名单条目: {missing}")
            if not extra and not missing:
                errors.append("ZIP 条目顺序或重复项异常")
        for rel in expected_paths:
            if rel in actual_names:
                src_bytes = (ext_dir / rel).read_bytes()
                zip_bytes = zf.read(rel)
                if src_bytes != zip_bytes:
                    errors.append(f"ZIP 条目内容与源文件不一致: {rel}")
    return errors


def package_extension(ext_dir: Path = EXT_DIR, out_zip: Path | None = None) -> int:
    manifest_path = ext_dir / "manifest.json"
    if not manifest_path.is_file():
        print(f"[ERROR] 未找到 {manifest_path}", file=sys.stderr)
        return 1

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    version = manifest.get("version", "0.1.0")

    pkg_json_path = ext_dir / "package.json"
    if pkg_json_path.is_file():
        pkg_version = json.loads(pkg_json_path.read_text(encoding="utf-8")).get("version")
        if pkg_version != version:
            print(
                f"[ERROR] 版本号不一致: manifest.json={version}, package.json={pkg_version}",
                file=sys.stderr,
            )
            return 1

    whitelist_set = set(PACKAGE_FILES)
    if len(whitelist_set) != len(PACKAGE_FILES):
        print("[ERROR] PACKAGE_FILES 白名单存在重复路径定义", file=sys.stderr)
        return 1

    missing: list[str] = []
    empty_or_symlink: list[str] = []
    for rel in PACKAGE_FILES:
        target = ext_dir / rel
        if target.is_symlink():
            empty_or_symlink.append(f"{rel} (禁止符号链接)")
        elif not target.is_file():
            missing.append(rel)
        elif target.stat().st_size == 0:
            empty_or_symlink.append(f"{rel} (空文件)")

    if missing:
        print(
            "[ERROR] 扩展目录缺少白名单运行时文件（请先运行 python3 tools/sync_extension_assets.py）:",
            file=sys.stderr,
        )
        for m in missing:
            print(f"  - {m}", file=sys.stderr)
        return 1

    if empty_or_symlink:
        print("[ERROR] 扩展白名单文件状态异常:", file=sys.stderr)
        for item in empty_or_symlink:
            print(f"  - {item}", file=sys.stderr)
        return 1

    # 扫描宿主目录，拦截任何未列入白名单或已知开发配置的意外文件
    unexpected: list[str] = []
    for path in sorted(ext_dir.rglob("*")):
        rel = path.relative_to(ext_dir)
        if rel.parts[0] in ALLOWED_DEV_ONLY_TOP_DIRS:
            continue
        if path.name in IGNORED_OS_FILENAMES:
            continue
        if path.is_symlink():
            unexpected.append(f"{rel.as_posix()} (符号链接)")
            continue
        if not path.is_file():
            continue
        rel_posix = rel.as_posix()
        if rel_posix not in whitelist_set and rel_posix not in ALLOWED_DEV_ONLY_FILES:
            unexpected.append(rel_posix)

    if unexpected:
        print("[ERROR] 扩展宿主目录存在未列入打包白名单的额外文件，已中止打包:", file=sys.stderr)
        for item in unexpected:
            print(f"  - {item}", file=sys.stderr)
        return 1

    if out_zip is None:
        BUILDS_DIR.mkdir(parents=True, exist_ok=True)
        out_zip = BUILDS_DIR / f"bilimosaic-v{version}.zip"
    else:
        out_zip.parent.mkdir(parents=True, exist_ok=True)

    ordered_paths = sorted(PACKAGE_FILES)
    raw_bytes = 0
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for rel_posix in ordered_paths:
            src_file = ext_dir / rel_posix
            zf.write(src_file, arcname=rel_posix)
            raw_bytes += src_file.stat().st_size

    verify_errors = verify_zip_archive(out_zip, ext_dir, ordered_paths)
    if verify_errors:
        out_zip.unlink(missing_ok=True)
        print("[ERROR] 构建产物校验未通过:", file=sys.stderr)
        for err in verify_errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    zip_mb = out_zip.stat().st_size / (1024 * 1024)
    raw_mb = raw_bytes / (1024 * 1024)
    display_path = out_zip.relative_to(REPO_ROOT) if out_zip.is_relative_to(REPO_ROOT) else out_zip
    print(
        f"[OK] 扩展白名单打包与回验完成: {display_path} "
        f"(严格匹配 {len(ordered_paths)} 个文件, 原始体积 {raw_mb:.1f} MB -> ZIP 压缩包 {zip_mb:.1f} MB)"
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="按严格白名单打包并校验 BiliMosaic 浏览器扩展")
    parser.add_argument("--ext-dir", type=Path, default=EXT_DIR, help="扩展宿主目录路径")
    parser.add_argument("--out-zip", type=Path, default=None, help="输出 ZIP 文件路径")
    args = parser.parse_args()
    return package_extension(ext_dir=args.ext_dir.resolve(), out_zip=args.out_zip.resolve() if args.out_zip else None)


if __name__ == "__main__":
    raise SystemExit(main())
