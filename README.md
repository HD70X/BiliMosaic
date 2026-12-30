<p align="center">
  <img src="assets/readme/hero-banner.svg" alt="BiliMosaic — B 站内容风格折叠扩展" width="100%" />
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Version-v1.7.2-fb7299?style=flat-square" alt="Version v1.7.2" /></a>
  <img src="https://img.shields.io/badge/Chrome_Web_Store-即将上架-38bdf8?style=flat-square" alt="Chrome Web Store Coming Soon" />
  <img src="https://img.shields.io/badge/Edge_Add--ons-即将上架-34d399?style=flat-square" alt="Edge Add-ons Coming Soon" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-facc15?style=flat-square" alt="MIT License" /></a>
</p>

**BiliMosaic** 是一款面向 Chrome 与 Edge 浏览器的开源 Bilibili 内容风格折叠扩展。它在 B 站**首页推荐**与**搜索结果页**中，按你的浏览偏好将带有模板化设问、悬念断言等特征的视频封面与标题折叠为**可逆毛玻璃马赛克**。

不删卡片、不打乱原有网格排版——你可以随时一键展开查看原内容，或将喜欢的 UP 主加入豁免白名单；带有 B 站官方「广告 / 商业合作 / 创作推广」标识的内容则始终无条件豁免。

<p align="center">
  <img src="assets/readme/pixel-divider.svg" alt="" width="100%" />
</p>

## 三档屏蔽档位

在扩展弹窗的「屏蔽档位」中可随时切换**轻度、中等（默认）、全量**三档；同一封面只识别一次，切换档位时已识别的页面卡片会立即按新门槛刷新显示：

<p align="center">
  <img src="assets/readme/v1-filter-levels.svg" alt="三档屏蔽档位：轻度、中等（默认）、全量，切换即时生效" width="100%" />
</p>

## 当前本地识别原理与边界

**V1.7.2** 在本机区分直接提问、因果解释和转述，再核对封面与标题是否重复发问、预告答案或已经给出解释。配色、排版、时长和弹幕密度提供辅助线索。对缺少封面佐证的普通标题问句、已有答复或转述的问句，辅助加分最多 42 分。

<p align="center">
  <img src="assets/readme/v1-scoring-flow.svg" alt="V1.7.2 本地判断流程，先区分句意，再核对图文关系并按档位折叠" width="100%" />
</p>

> 分数反映卡片的表达风格。仅凭封面与标题无法核实正片的信息密度、事实准确性或是否使用 AI 制作。各档误屏与漏判见 [1.7.2 与 1.7.1 评测对比](docs/filter-evaluation-1.7.2.md)。

<p align="center">
  <img src="assets/readme/v1-local-privacy.svg" alt="纯本地运行与浏览体验保障" width="100%" />
</p>

<p align="center">
  <img src="assets/readme/pixel-divider.svg" alt="" width="100%" />
</p>

## 2.0 版本计划

下一阶段计划引入跨用户的加密脱敏共享机制，补齐单靠列表页封面难以直接分辨的「隐蔽伪干货 / 软广」场景：

<p align="center">
  <img src="assets/readme/v2-why.svg" alt="2.0 目标场景：列表页看似正常、点进播放页才识破的隐蔽伪干货" width="100%" />
</p>

<p align="center">
  <img src="assets/readme/v2-loop.svg" alt="2.0 协同排雷思路：顺手标记、AI 复核、加密脱敏、全网按需折叠" width="100%" />
</p>

<p align="center">
  <img src="assets/readme/pixel-divider.svg" alt="" width="100%" />
</p>

## 下载与安装

**Chrome Web Store** 与 **Microsoft Edge Add-ons** 官方商店版本正在准备上架，发布后可直接前往对应浏览器的扩展商店一键安装。

## 更多资料与开源协议

- **版本记录与评测**：[CHANGELOG.md](CHANGELOG.md) · [1.7.2 卡片识别评测与局限](docs/filter-evaluation-1.7.2.md) · [隐私权政策](PRIVACY.md)
- **需求与架构规范**：[产品需求规格](docs/requirements/bilibili-low-quality-filter.md) · [架构与脱敏方案](docs/architecture-memo.md) · [样本词表规范](docs/sample-library-rules.md)
- **开源许可与致谢**：源码采用 [MIT License](LICENSE) 开源；内置离线模型与推理运行时授权见 [assets/CREDITS.md](assets/CREDITS.md) 与 [assets/THIRD_PARTY_NOTICES.txt](assets/THIRD_PARTY_NOTICES.txt)。
