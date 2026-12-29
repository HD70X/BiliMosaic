<p align="center">
  <img src="assets/readme/hero-banner.svg" alt="BiliMask — B 站内容风格折叠扩展" width="100%" />
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Version-v1.7.1-fb7299?style=flat-square" alt="Version v1.7.1" /></a>
  <img src="https://img.shields.io/badge/Chrome_Web_Store-即将上架-38bdf8?style=flat-square" alt="Chrome Web Store Coming Soon" />
  <img src="https://img.shields.io/badge/Edge_Add--ons-即将上架-34d399?style=flat-square" alt="Edge Add-ons Coming Soon" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-facc15?style=flat-square" alt="MIT License" /></a>
</p>

**BiliMask** 是一款面向 Chrome 与 Edge 浏览器的开源 Bilibili 内容风格折叠扩展。它在 B 站**首页推荐**与**搜索结果页**中，按你的偏好折叠带有模板化设问、悬念断言等特征的视频。遮罩只覆盖封面和标题。

不删卡片、不打乱原有网格排版——你可以随时一键展开查看原内容，或将喜欢的 UP 主加入豁免白名单；带有 B 站官方「广告 / 商业合作 / 创作推广」标识的内容则始终无条件豁免。

<p align="center">
  <img src="assets/readme/pixel-divider.svg" alt="" width="100%" />
</p>

## 选择屏蔽档位

在扩展弹窗的「屏蔽档位」切换。已经识别的卡片会立即按新档位显示，切换时复用封面识别结果。

| 档位 | 适合的浏览偏好 |
| --- | --- |
| 轻度 | 优先减少误屏，只折叠多项特征都很明显的卡片。 |
| **中等（默认）** | 综合句式、封面排版、图文复述等特征，兼顾日常浏览和过滤范围。 |
| 全量 | 也折叠较弱的模板信号。普通科普和实测视频可能受影响。 |

## 本地识别的依据和边界

扩展在本机读取标题与封面文字，结合文字大小、多行排版、配色描边、图文是否重复提问和问答截图特征来评分。黄白字黑边能加分，其他配色的大字也能进入识别。视频时长与弹幕密度只提供少量辅助信息。所有档位都要求目标句式，官方广告和本地白名单始终豁免。

分数只表示卡片符合这些风格特征的程度。仅凭卡片无法确认视频是否用 AI 制作、内容是否可靠或实际信息量。开启「调试分栏」中的透视角标，悬停可以查看各项分值与当前门槛。详见 [1.7.1 真实封面回放与局限](docs/filter-evaluation-1.7.1.md)。

<p align="center">
  <img src="assets/readme/v1-local-privacy.svg" alt="纯本地运行与浏览体验保障" width="100%" />
</p>

<p align="center">
  <img src="assets/readme/pixel-divider.svg" alt="" width="100%" />
</p>

## 2.0 版本计划

下一阶段计划引入跨用户的加密脱敏共享机制，补齐单靠列表页封面难以直接看穿的「隐蔽伪干货 / 软广」场景：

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

- **版本更新记录**：[CHANGELOG.md](CHANGELOG.md)
- **底层技术与合规设计文档**：[产品需求规格](docs/requirements/bilibili-low-quality-filter.md) · [架构与脱敏方案](docs/architecture-memo.md) · [样本词表规范](docs/sample-library-rules.md)
- **开源许可与致谢**：源码采用 [MIT License](LICENSE) 开源；内置端侧离线模型与推理运行时致谢见 [assets/CREDITS.md](assets/CREDITS.md)。
