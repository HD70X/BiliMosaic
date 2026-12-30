#!/usr/bin/env python3
"""仓库提交门禁与发版一致性检查脚本（供本地 .githooks/pre-commit 与云端 GitHub Actions CI 共用）。

检查项：
1. 禁入公开仓路径拦截：私有明文样本库 samples.json、docs/local/、tmp/、extension/vendor/、references/ 非占位文件、密钥/抓包/压缩包等。
2. 个人追踪参数与目录越界引用拦截：拦截 URL 中的 vd_source / share_source / spm_id_from 参数，以及工程代码对 references/ 的违规引用。
3. 多处版本号严格对齐：校验 manifest.json、package.json、package-lock.json、popup.html（及可选 Git Tag vX.Y.Z）版本号一致。
4. 第三方随包许可 SHA-256 溯源对齐：校验 assets/models/ppocr-v4/（及已同步的 extension/vendor/ort/）文件哈希均已登记于 assets/THIRD_PARTY_NOTICES.txt 与 assets/CREDITS.md。
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

FORBIDDEN_PATH_PREFIXES = (
    "docs/local/",
    "tmp/",
    "extension/vendor/",
    "extension/dist/",
    "extension/node_modules/",
)

FORBIDDEN_EXACT_PATHS = {
    "AGENTS.local.md",
    "CLAUDE.local.md",
    "assets/samples/samples.json",
    ".env",
}

FORBIDDEN_GLOBS = (
    "assets/samples/*.local.json",
    "assets/samples/*.private.json",
    "*.pem",
    "*.key",
    "*.pfx",
    "*.p12",
    "*.crx",
    "*.zip",
    "*.har",
    "*.sqlite",
    "*.sqlite3",
    "*.db",
    "*credentials*.json",
    "*secret*.json",
    "*/.DS_Store",
    ".DS_Store",
)

ALLOWED_REFERENCES_PATHS = {
    "references/.gitkeep",
    "references/README.md",
}

TRACKING_URL_RE = re.compile(
    r"https?://[^\s\"'<>`]+(?:\?|&)(?:vd_source|share_source|spm_id_from)=",
    re.IGNORECASE,
)
POPUP_BADGE_VERSION_RE = re.compile(r'<span\s+class="badge-v">V([^<]+)</span>')
REFERENCES_IMPORT_RE = re.compile(r"""(?:['"`])(?:\.\./)+references/""")

TEXT_EXTENSIONS = {
    ".js",
    ".mjs",
    ".cjs",
    ".json",
    ".html",
    ".css",
    ".md",
    ".txt",
    ".py",
    ".yml",
    ".yaml",
    ".sh",
}


def git_listed_paths(repo_root: Path, mode: str) -> list[str]:
    cmd = (
        ["git", "diff", "--cached", "--name-only", "--diff-filter=ACMR"]
        if mode == "staged"
        else ["git", "ls-files"]
    )
    proc = subprocess.run(
        cmd,
        cwd=repo_root,
        check=True,
        capture_output=True,
        text=True,
    )
    return [line.strip() for line in proc.stdout.splitlines() if line.strip()]


def is_forbidden_path(rel_posix: str) -> str | None:
    if rel_posix in FORBIDDEN_EXACT_PATHS:
        return "命中私有/敏感禁入文件清单"
    for prefix in FORBIDDEN_PATH_PREFIXES:
        if rel_posix.startswith(prefix):
            return f"命中禁入目录 `{prefix}`"
    if rel_posix.startswith("references/") and rel_posix not in ALLOWED_REFERENCES_PATHS:
        return "references/ 目录仅允许提交 .gitkeep 或 README.md"
    name = rel_posix.rsplit("/", 1)[-1]
    if name.startswith(".env.") and not name.endswith(".example"):
        return "禁止提交本地 .env.* 环境配置文件"
    for pattern in FORBIDDEN_GLOBS:
        if fnmatch.fnmatch(rel_posix, pattern) or fnmatch.fnmatch(name, pattern):
            return f"命中禁入通配规则 `{pattern}`"
    return None


def sha256_hex(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def check_paths_and_contents(repo_root: Path, rel_paths: list[str]) -> list[str]:
    errors: list[str] = []
    for rel_posix in rel_paths:
        reason = is_forbidden_path(rel_posix)
        if reason:
            errors.append(f"禁止入库路径 `{rel_posix}`: {reason}")
            continue

        file_path = repo_root / rel_posix
        if not file_path.is_file():
            continue
        if file_path.suffix.lower() not in TEXT_EXTENSIONS:
            continue
        try:
            content = file_path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue

        if TRACKING_URL_RE.search(content):
            errors.append(
                f"`{rel_posix}` 含有带个人追踪参数（vd_source / share_source / spm_id_from）的链接"
            )

        if (
            (rel_posix.startswith("extension/") or rel_posix.startswith("tools/"))
            and rel_posix != "tools/check_repo_hygiene.py"
            and REFERENCES_IMPORT_RE.search(content)
        ):
            errors.append(f"`{rel_posix}` 违规引用了外部只读目录 `references/`")

    return errors


def check_version_alignment(repo_root: Path, expected_tag: str | None = None) -> list[str]:
    errors: list[str] = []
    manifest_path = repo_root / "extension" / "manifest.json"
    pkg_path = repo_root / "extension" / "package.json"
    lock_path = repo_root / "extension" / "package-lock.json"
    popup_path = repo_root / "extension" / "popup" / "popup.html"

    for p in (manifest_path, pkg_path, lock_path, popup_path):
        if not p.is_file():
            errors.append(f"缺少版本校验目标文件: {p.relative_to(repo_root)}")
            return errors

    manifest_ver = json.loads(manifest_path.read_text(encoding="utf-8")).get("version")
    pkg_ver = json.loads(pkg_path.read_text(encoding="utf-8")).get("version")
    lock_data = json.loads(lock_path.read_text(encoding="utf-8"))
    lock_ver = lock_data.get("version")
    lock_root_ver = lock_data.get("packages", {}).get("", {}).get("version")

    popup_html = popup_path.read_text(encoding="utf-8")
    m = POPUP_BADGE_VERSION_RE.search(popup_html)
    popup_ver = m.group(1) if m else None

    versions = {
        "extension/manifest.json": manifest_ver,
        "extension/package.json": pkg_ver,
        "extension/package-lock.json": lock_ver,
        "extension/package-lock.json(packages[''])": lock_root_ver,
        "extension/popup/popup.html": popup_ver,
    }
    if len(set(versions.values())) != 1 or not manifest_ver:
        detail = ", ".join(f"{k}={v!r}" for k, v in versions.items())
        errors.append(f"扩展版本号未对齐: {detail}")

    if expected_tag:
        clean_tag = expected_tag[1:] if expected_tag.startswith("v") else expected_tag
        if clean_tag != manifest_ver:
            errors.append(
                f"Git 标签 `{expected_tag}` 与 extension/manifest.json 版本 `{manifest_ver}` 不一致"
            )

    return errors


def check_third_party_notices(repo_root: Path) -> list[str]:
    errors: list[str] = []
    license_path = repo_root / "LICENSE"
    notices_path = repo_root / "assets" / "THIRD_PARTY_NOTICES.txt"
    credits_path = repo_root / "assets" / "CREDITS.md"

    for p in (license_path, notices_path, credits_path):
        if not p.is_file() or p.stat().st_size == 0:
            errors.append(f"缺少必要的开源许可或授权登记文件: {p.relative_to(repo_root)}")
            return errors

    notices_text = notices_path.read_text(encoding="utf-8")
    credits_text = credits_path.read_text(encoding="utf-8")

    if "Apache License" not in notices_text or "Version 2.0, January 2004" not in notices_text:
        errors.append("assets/THIRD_PARTY_NOTICES.txt 缺少完整的 Apache License 2.0 正文")
    if "MIT License" not in notices_text:
        errors.append("assets/THIRD_PARTY_NOTICES.txt 缺少完整的 MIT License 正文")

    tracked_binaries = [
        repo_root / "assets" / "models" / "ppocr-v4" / "ch_PP-OCRv4_det_infer.onnx",
        repo_root / "assets" / "models" / "ppocr-v4" / "ch_PP-OCRv4_rec_infer.onnx",
        repo_root / "assets" / "models" / "ppocr-v4" / "ppocr_keys_v1.txt",
    ]
    ort_dir = repo_root / "extension" / "vendor" / "ort"
    if ort_dir.is_dir():
        for ort_name in (
            "ort.wasm.min.mjs",
            "ort-wasm-simd-threaded.mjs",
            "ort-wasm-simd-threaded.wasm",
        ):
            candidate = ort_dir / ort_name
            if candidate.is_file():
                tracked_binaries.append(candidate)

    for asset in tracked_binaries:
        if not asset.is_file():
            errors.append(f"缺少待核验第三方资产文件: {asset.relative_to(repo_root)}")
            continue
        digest = sha256_hex(asset)
        rel = asset.relative_to(repo_root)
        if digest not in notices_text:
            errors.append(
                f"`{rel}` 的当前 SHA-256 ({digest}) 未登记于 assets/THIRD_PARTY_NOTICES.txt（升级模型或 ORT 后请同步更新声明）"
            )
        if digest not in credits_text:
            errors.append(
                f"`{rel}` 的当前 SHA-256 ({digest}) 未登记于 assets/CREDITS.md（升级模型或 ORT 后请同步更新登记）"
            )

    return errors


def run_checks(
    repo_root: Path = REPO_ROOT,
    mode: str = "tracked",
    explicit_paths: list[str] | None = None,
    expected_tag: str | None = None,
) -> list[str]:
    paths = explicit_paths if explicit_paths is not None else git_listed_paths(repo_root, mode)
    errors: list[str] = []
    errors.extend(check_paths_and_contents(repo_root, paths))
    errors.extend(check_version_alignment(repo_root, expected_tag=expected_tag))
    errors.extend(check_third_party_notices(repo_root))
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="BiliMosaic 仓库提交禁敏、版本号与随包许可一致性门禁")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--staged", action="store_true", help="仅检查当前 Git 暂存区（pre-commit 使用）")
    group.add_argument("--tracked", action="store_true", help="检查全部 Git 已跟踪文件（默认，CI 使用）")
    parser.add_argument("--repo-root", type=Path, default=REPO_ROOT, help="仓库根目录")
    parser.add_argument("--check-tag", type=str, default=None, help="校验指定 Git 标签（如 v1.6.5）与扩展版本号一致")
    args = parser.parse_args()

    mode = "staged" if args.staged else "tracked"
    repo_root = args.repo_root.resolve()
    errors = run_checks(repo_root=repo_root, mode=mode, expected_tag=args.check_tag)
    if errors:
        print(f"[ERROR] 仓库门禁检查未通过（共 {len(errors)} 项）:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    scope_label = "Git 暂存区" if mode == "staged" else "Git 跟踪文件"
    tag_note = f", 标签对齐={args.check_tag}" if args.check_tag else ""
    print(f"[OK] 仓库门禁检查通过（范围: {scope_label}, 版本号与第三方 SHA-256 声明全部一致{tag_note}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
