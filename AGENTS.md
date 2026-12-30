# AGENTS.md — BiliMosaic

## 项目概览
- **简介**：面向 Chrome 与 Edge 的开源 Bilibili 网页扩展及配套识别体系，在首页推荐与搜索结果页对高产模板化低质视频（伪科普、伪干货暗广、流水账盘点等）的缩略图与标题做可逆模糊遮罩处理（严格豁免平台官方带标识广告）。
- **运行时宿主目录**：`extension/`（Chrome / Edge Manifest V3 浏览器扩展；复核服务端 `server/` 待后续阶段建立）。
- **设计规范索引**：需求基线见 [`docs/requirements/bilibili-low-quality-filter.md`](docs/requirements/bilibili-low-quality-filter.md)，读写分离与加盐哈希脱敏架构见 [`docs/architecture-memo.md`](docs/architecture-memo.md)，样本数据结构与脱敏标准见 [`docs/sample-library-rules.md`](docs/sample-library-rules.md)。
- **本地私有开发笔记（可选）**：若工作区存在未纳入 Git 跟踪的 `docs/local/now.md`，维护者在本地开发前后可按需参考并同步更新（保持 <30 行）。

## 目录边界与唯一真值

| 路径 | 角色与存放内容 | 读写与版本规则 |
| :--- | :--- | :--- |
| `extension/` | 纯运行时浏览器扩展宿主工程（MV3），离线模型与 WASM 运行时通过 `tools/sync_extension_assets.py` 单向同步至 `extension/vendor/` | Git 跟踪（排除 `node_modules/`、`vendor/`、`dist/`） |
| `assets/` | **自有资产真值库**：样本受控词表模板（`assets/samples/samples.example.json`；本地私有明文样本库 `samples.json` 由 Git 忽略）、离线模型、图标母版、第三方授权登记与随包许可声明（`CREDITS.md`、`THIRD_PARTY_NOTICES.txt`） | Git 跟踪（排除明文 `samples.json`） |
| `docs/` | 公开产品需求规格（`docs/requirements/`）、架构与隐私合规设计（`docs/architecture-memo.md`）、样本规范（`docs/sample-library-rules.md`） | Git 跟踪（排除本地私有的 `docs/local/`） |
| `tools/` | 自动化与门禁脚本：资源同步、仓库禁敏与版本/哈希门禁（`check_repo_hygiene.py`）、样本校验、扩展回归测试、离线 OCR 基准评测、严格白名单打包脚本 | Git 跟踪（配合 `.githooks/` 与 `.github/workflows/ci.yml` 自动执行） |
| `references/` | **外部只读参考目录**：本地参考资料存放处 | Git 仅保留 `.gitkeep`，**严禁工程引用或打入构建** |
| `tmp/` | **本地临时沙盒**：`candidates/`、`scratch/`（调试草稿/中间产物/截图）、`builds/`（本地构建包） | **Git 整体忽略** |

## 硬性红线（禁令）

1. **单向同步，严禁反向手改**：模型、图标等资产以 `assets/` 为唯一真值，通过 `tools/sync_extension_assets.py` 单向同步至 `extension/vendor/`；禁止直接在 `extension/vendor/` 内手改同步产物。
2. **严禁公开明文黑名单与追踪参数**：严禁将包含明文 `UP主昵称`、`UID` 或批量低质 `BV号` 名单的 `assets/samples/samples.json` 提交至公开仓库。本地维护样本时必须剥离 `vd_source`、`share_source`、`spm_id_from` 等个人追踪参数，使用 `tag_vocabulary` 受控词表，并通过 `python3 tools/validate_samples.py` 校验。
3. **官方商业广告硬性豁免与中立措辞**：带有 B 站官方“广告 / 商业合作 / 创作推广”等投放标识的内容必须无条件跳过遮罩；界面与文档统一使用中立的内容偏好过滤表述。
4. **严禁工程引用 `references/` 或在正式目录遗留临时文件**：任何工程代码与打包脚本不得读取 `references/`；一次性探测脚本、抓包与截图统一放入 `tmp/scratch/`，本地打包产物输出至 `tmp/builds/`。
5. **保持代码与配置对文本友好**：优先使用结构清晰的纯文本 JSON / ES Module 代码配置，控制单文件体积，便于审阅与合并。
6. **白名单打包、版本对齐与随包许可门禁**：增删 `extension/` 运行时文件必须同步更新 `tools/package_extension.py` 的 `PACKAGE_FILES` 白名单；升级第三方模型或 `onnxruntime-web` 时必须同步更新 `assets/CREDITS.md` 与 `assets/THIRD_PARTY_NOTICES.txt` 中的版本及 `SHA-256` 并重跑同步脚本；发版或打 Tag 前须保持 `manifest.json`、`package.json`、`package-lock.json` 与 `popup/popup.html` 四处版本号完全一致，并通过 `tools/check_repo_hygiene.py` 校验。

## 常用命令
- **初始化依赖、启用本地 Git 门禁并同步资源**：`cd extension && npm install && cd .. && git config core.hooksPath .githooks && python3 tools/sync_extension_assets.py`
- **运行仓库禁敏、版本对齐与许可哈希门禁**：`python3 tools/check_repo_hygiene.py --tracked`
- **运行离线回归单元测试**：`npm --prefix extension test`
- **样本库 / 词表模板校验**：`python3 tools/validate_samples.py`
- **真实封面离线 OCR 基准评测**（需本地准备 `assets/samples/samples.json`）：`node tools/benchmark_cover_ocr.mjs`
- **严格白名单打包并回验 Chrome / Edge 扩展 ZIP**：`python3 tools/package_extension.py`（输出至 `tmp/builds/`）
