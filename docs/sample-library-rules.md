# 样本库结构与脱敏标注规范

本文档定义离线评测样本库的数据结构、隐私脱敏规则及受控打标流程。通过**“受控候选词表映射 + 识破层级标注”**保证分类标签的一致性与可校验性。

---

## 1. 存放位置与边界

- **公开词表与结构模板**：[`assets/samples/samples.example.json`](../assets/samples/samples.example.json)（纳入 Git 公开跟踪，仅保留 `tag_vocabulary` 受控词表与空 `items`，不含任何明文 `UID` / `UP主昵称` / `BV号` 名单）。
- **本地私有真值文件**：`assets/samples/samples.json`（已列入 `.gitignore`，仅保存在本地或受控私有环境，严禁推入 GitHub 公开仓库；新环境可通过 `cp assets/samples/samples.example.json assets/samples/samples.json` 初始化）。
- **校验脚本**：[`tools/validate_samples.py`](../tools/validate_samples.py)（每次增改样本后必跑；本地无 `samples.json` 时自动校验 `samples.example.json`）。
- **临时分析产物**：后续批量拉取的超大原始评论流、字幕文本或聚类实验草稿统一写入 `tmp/scratch/`（Git 自动忽略），仅将提炼后的结构化元数据摘要回填至 `assets/samples/samples.json` 的 `metadata` 字段。

---

## 2. 样本收集范围与输入来源

在本地建立或扩充评测样本时，单条原始线索通常包含：

1. 视频链接或标准 `BV号`；
2. 简要归类说明：
   - **期望屏蔽的低质正样本（`block`）**：记录具体低质套路（如疑问句起手推销工具的伪干货软广、复读浅薄常识且易出错的伪科普、模板化考古流水账等）；
   - **防误伤优质对照样本（`allow`）**：表面带有设问句式或高对比封面、但内容扎实的正常科普/教程/实况视频，用于回归测试误伤率；
   - **官方带“广告”标识的视频不收录**：按合规红线，平台官方商业投放广告无条件豁免，不纳入屏蔽样本库。

---

## 3. 录入与脱敏标准化流程（五步防错）

向本地 `assets/samples/samples.json` 增改样本时，必须严格遵循以下步骤：

1. **提取 `BV号` 与 URL 隐私脱敏**
   - 提取标准 12 位 `bvid`（格式 `^BV[0-9A-Za-z]{10}$`；若用户粘贴的是 `b23.tv` 短链或 `av号`，先解析转换为标准 `bvid`）。
   - 将 `url` 统一归一化为 `https://www.bilibili.com/video/<bvid>`。
   - **强制剥离** `vd_source`（含个人账号分享指纹）、`share_source`、`spm_id_from` 等所有查询参数；`raw_user_note` 字段中同样不得保留含追踪参数的原始链接。
2. **主键查重与账号关联检查**
   - 以 `bvid` 为唯一主键检查 `items`：若该 `bvid` 已存在，**禁止重复新增**，改为合并补充 `raw_user_note` 或标签并提示用户。
   - 若已知 `metadata.up_mid` 或 `metadata.up_name` 在库中出现过，在回显时提醒“该 UP 主在样本库中已有 N 条记录”。
3. **三层受控打标（杜绝分类词随手乱起）**
   - **`polarity`（样本极性，必填枚举）**：
     - `block`：期望屏蔽的低质正样本；
     - `allow`：绝不希望被误伤的优质对照负样本；
     - `borderline`：尺度介于中间、留待讨论边界的争议样本。
   - **`provisional_subtypes`（受控候选子类，非空数组）**：
     - 只能使用 `samples.json` 顶部 `tag_vocabulary.subtypes` 中已注册的键名，支持一条视频挂多个子类（例如既是“伪科普句式”又是“伪干货暗广”）。
     - 当 `polarity` 为 `allow`（防误伤对照样本）时，此处填写**“它表面上最容易被误伤成哪一类”**（例如一条用疑问句做标题的硬核科普，填 `["pseudo-science"]`）。
     - 若遇到现有词表确实无法表达的新型低质套路，须先在 `tag_vocabulary.subtypes`（及公开模板 `samples.example.json`）中新增规范的 `kebab-case` 键名与中文定义。
   - **`feature_tags` 与 `detection_surface`（套路特征与识破层级）**：
     - `feature_tags`：从 `tag_vocabulary.features` 选取具体表面/内容特征（可多选，可为空数组）。
     - `detection_surface`（用来验证本地识别 vs 服务端复核边界的关键字段）：
       - `card_surface`：仅看列表卡片（标题、封面、时长、播放/弹幕比、UP 主名）即可看穿；
       - `metadata_or_comments`：列表卡片看不出，需看简介、标签、置顶评论、热评吐槽或 UP 主近期投稿列表才能识破；
       - `content_only`：连简介和评论区也无破绽，必须看视频正片/字幕才能识破；
       - `unverified`：仅知点进去看过后识破，尚未核查简介与评论区是否已露马脚（留待元数据拉取脚本验证）。
4. **运行校验脚本**
   - 写入后立即执行 `python3 tools/validate_samples.py`，确保 JSON 语法合法、无隐私参数残留、无重复 `bvid`、无越界自由标签。
5. **核对统计摘要**
   - 核对校验脚本输出的 `总计条数（正样本 / 对照负样本 / 边界样本）` 与各候选子类分布。

---

## 4. 单条样本字段契约

```json
{
  "id": "sample-0001",
  "bvid": "BV0000000001",
  "url": "https://www.bilibili.com/video/BV0000000001",
  "title_snapshot": "【游戏开发】如何获得美术风格统一的游戏角色",
  "polarity": "block",
  "provisional_subtypes": ["disguised-soft-ad"],
  "feature_tags": ["question-hook", "short-bait", "product-pitch", "normal-looking-cover"],
  "detection_surface": "unverified",
  "granularity_hint": "unknown",
  "raw_user_note": "包装成科普的广告，短小、问题起手、低质量内容（实际是推荐使用某某产品，不过甚至我们不能直接从封面察觉）",
  "added_at": "2026-12-20",
  "metadata": null
}
```

- **`granularity_hint`**：枚举值 `account`（整号均为同类流水线低质，倾向封 `UID`）、`video`（正常 UP 主偶发单条低质/软广，倾向仅标 `BV号`）、`not_applicable`（用于 `allow` 对照样本）、`unknown`（待查主页后判定）。
- **`metadata`**：初始录入时可为 `null`（仅填已知的 `title_snapshot`）；后续由批量分析脚本填充 `up_mid`、`up_name`、`duration_sec`、`view`、`danmaku`、`desc`、`top_comments_digest` 等公开数据。
