#!/usr/bin/env python3
"""校验 assets/samples/samples.json 的结构合法性、隐私脱敏、主键去重与受控标签一致性，并输出统计摘要。"""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SAMPLES_PATH = REPO_ROOT / "assets" / "samples" / "samples.json"
EXAMPLE_SAMPLES_PATH = REPO_ROOT / "assets" / "samples" / "samples.example.json"

ID_RE = re.compile(r"^sample-\d{4,}$")
BVID_RE = re.compile(r"^BV[0-9A-Za-z]{10}$")
KEBAB_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

FORBIDDEN_SUBSTRINGS = ("vd_source=", "share_source=", "spm_id_from=")
VALID_POLARITIES = {"block", "allow", "borderline"}
VALID_SURFACES = {"card_surface", "metadata_or_comments", "content_only", "unverified"}
VALID_GRANULARITIES = {"account", "video", "not_applicable", "unknown"}


def validate(path: Path) -> int:
    if not path.is_file():
        print(f"[ERROR] 样本库文件不存在: {path}", file=sys.stderr)
        return 1

    raw_text = path.read_text(encoding="utf-8")
    errors: list[str] = []

    for token in FORBIDDEN_SUBSTRINGS:
        if token in raw_text:
            errors.append(f"检测到未脱敏的追踪参数 `{token}`，请剥离所有查询追踪参数")

    try:
        data = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        print(f"[ERROR] JSON 解析失败: {exc}", file=sys.stderr)
        return 1

    for key in ("schema_version", "updated_at", "tag_vocabulary", "items"):
        if key not in data:
            errors.append(f"顶层缺少必填字段 `{key}`")
    if errors:
        for err in errors:
            print(f"[ERROR] {err}", file=sys.stderr)
        return 1

    if not DATE_RE.match(str(data["updated_at"])):
        errors.append(f"`updated_at` 日期格式应为 YYYY-MM-DD，当前为: {data['updated_at']!r}")

    vocab = data["tag_vocabulary"]
    subtypes_vocab = vocab.get("subtypes", {})
    features_vocab = vocab.get("features", {})

    if not isinstance(subtypes_vocab, dict) or not subtypes_vocab:
        errors.append("`tag_vocabulary.subtypes` 必须为非空字典")
    else:
        for k, meta in subtypes_vocab.items():
            if not KEBAB_RE.match(k):
                errors.append(f"候选子类键名 `{k}` 必须为小写 kebab-case")
            if not isinstance(meta, dict) or not all(
                meta.get(f) for f in ("label", "provisional_group", "description")
            ):
                errors.append(f"候选子类 `{k}` 缺少 label / provisional_group / description")

    if not isinstance(features_vocab, dict):
        errors.append("`tag_vocabulary.features` 必须为字典")
    else:
        for k, desc in features_vocab.items():
            if not KEBAB_RE.match(k):
                errors.append(f"特征标签键名 `{k}` 必须为小写 kebab-case")
            if not isinstance(desc, str) or not desc.strip():
                errors.append(f"特征标签 `{k}` 说明不能为空")

    items = data["items"]
    if not isinstance(items, list):
        errors.append("`items` 必须为数组")
        items = []

    seen_ids: set[str] = set()
    seen_bvids: set[str] = set()
    polarity_counts: Counter[str] = Counter()
    subtype_counts: Counter[str] = Counter()

    required_item_keys = {
        "id",
        "bvid",
        "url",
        "title_snapshot",
        "polarity",
        "provisional_subtypes",
        "feature_tags",
        "detection_surface",
        "granularity_hint",
        "raw_user_note",
        "added_at",
        "metadata",
    }

    for idx, item in enumerate(items, start=1):
        prefix = f"第 {idx} 条样本"
        if not isinstance(item, dict):
            errors.append(f"{prefix}: 必须为对象")
            continue

        missing = required_item_keys - item.keys()
        if missing:
            errors.append(f"{prefix}: 缺少字段 {sorted(missing)}")
            continue

        sid = str(item["id"])
        bvid = str(item["bvid"])
        prefix = f"样本 {sid} ({bvid})"

        if not ID_RE.match(sid):
            errors.append(f"{prefix}: `id` 格式应为 sample-0001")
        if sid in seen_ids:
            errors.append(f"{prefix}: `id` 重复")
        seen_ids.add(sid)

        if not BVID_RE.match(bvid):
            errors.append(f"{prefix}: `bvid` 格式非法（应为 BV + 10 位字母数字）")
        if bvid in seen_bvids:
            errors.append(f"{prefix}: `bvid` 已存在，禁止重复录入")
        seen_bvids.add(bvid)

        expected_url = f"https://www.bilibili.com/video/{bvid}"
        if item["url"] != expected_url:
            errors.append(f"{prefix}: `url` 必须归一化为 `{expected_url}`，当前为 `{item['url']}`")

        polarity = item["polarity"]
        if polarity not in VALID_POLARITIES:
            errors.append(f"{prefix}: `polarity` 非法 ({polarity!r})，允许值: {sorted(VALID_POLARITIES)}")
        else:
            polarity_counts[polarity] += 1

        p_subtypes = item["provisional_subtypes"]
        if not isinstance(p_subtypes, list) or not p_subtypes:
            errors.append(f"{prefix}: `provisional_subtypes` 必须为非空数组")
        else:
            if len(p_subtypes) != len(set(p_subtypes)):
                errors.append(f"{prefix}: `provisional_subtypes` 存在重复项")
            for st in p_subtypes:
                if st not in subtypes_vocab:
                    errors.append(f"{prefix}: 未注册的候选子类 `{st}`（请先在 tag_vocabulary.subtypes 注册）")
                else:
                    subtype_counts[st] += 1

        f_tags = item["feature_tags"]
        if not isinstance(f_tags, list):
            errors.append(f"{prefix}: `feature_tags` 必须为数组")
        else:
            if len(f_tags) != len(set(f_tags)):
                errors.append(f"{prefix}: `feature_tags` 存在重复项")
            for ft in f_tags:
                if ft not in features_vocab:
                    errors.append(f"{prefix}: 未注册的特征标签 `{ft}`（请先在 tag_vocabulary.features 注册）")

        if item["detection_surface"] not in VALID_SURFACES:
            errors.append(f"{prefix}: `detection_surface` 非法 ({item['detection_surface']!r})")

        if item["granularity_hint"] not in VALID_GRANULARITIES:
            errors.append(f"{prefix}: `granularity_hint` 非法 ({item['granularity_hint']!r})")

        if not isinstance(item["raw_user_note"], str) or not item["raw_user_note"].strip():
            errors.append(f"{prefix}: `raw_user_note` 不能为空")

        if not DATE_RE.match(str(item["added_at"])):
            errors.append(f"{prefix}: `added_at` 日期格式应为 YYYY-MM-DD")

    if errors:
        for err in errors:
            print(f"[ERROR] {err}", file=sys.stderr)
        return 1

    print(
        f"[OK] 样本库校验通过 | 总计 {len(items)} 条 "
        f"(屏蔽正样本 block={polarity_counts['block']}, "
        f"防误伤对照 allow={polarity_counts['allow']}, "
        f"边界样本 borderline={polarity_counts['borderline']})"
    )
    if subtype_counts:
        summary = ", ".join(
            f"{subtypes_vocab[k]['label']}({k}): {v}" for k, v in subtype_counts.most_common()
        )
        print(f"[分布] {summary}")
    return 0


if __name__ == "__main__":
    if len(sys.argv) > 1:
        target = Path(sys.argv[1])
    elif DEFAULT_SAMPLES_PATH.is_file():
        target = DEFAULT_SAMPLES_PATH
    elif EXAMPLE_SAMPLES_PATH.is_file():
        print(
            "[INFO] 未找到本地私有样本库 assets/samples/samples.json，改为校验公开词表模板 assets/samples/samples.example.json"
        )
        target = EXAMPLE_SAMPLES_PATH
    else:
        target = DEFAULT_SAMPLES_PATH
    raise SystemExit(validate(target))
