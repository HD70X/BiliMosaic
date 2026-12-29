<p align="center">
  <img src="assets/readme/hero-banner.svg" alt="BiliMask — B 站模板水视频可逆马赛克折叠器" width="100%" />
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Version-v1.7.0-fb7299?style=flat-square" alt="Version v1.7.0" /></a>
  <img src="https://img.shields.io/badge/Chrome_Web_Store-即将上架-38bdf8?style=flat-square" alt="Chrome Web Store Coming Soon" />
  <img src="https://img.shields.io/badge/Edge_Add--ons-即将上架-34d399?style=flat-square" alt="Edge Add-ons Coming Soon" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-facc15?style=flat-square" alt="MIT License" /></a>
</p>

**BiliMask** 是一款面向 Chrome 与 Edge 浏览器的开源 Bilibili 内容风格折叠扩展。它在 B 站**首页推荐**与**搜索结果页**中，将高产套路化的模板水视频（悬念设问、伪科普断言等）的封面与标题模糊折叠为**可逆毛玻璃马赛克**。

不删卡片、不打乱原有网格排版——你可以随时一键展开查看原内容，或将喜欢的 UP 主加入豁免白名单；带有 B 站官方「广告 / 商业合作 / 创作推广」标识的内容则始终无条件豁免。

<p align="center">
  <img src="assets/readme/pixel-divider.svg" alt="" width="100%" />
</p>

## 当前识别原理

为了既拦住流水线模板水视频、又不误伤正经科普和日常创作，目前版本完全在**浏览器本地**通过「画面配色 + 文字句式」双重条件协同判断：

<p align="center">
  <img src="assets/readme/v1-step-formula.svg" alt="核心判定原则：模板封面与套路句式同时命中才折叠" width="100%" />
</p>

识别时先快速筛查封面是否带有典型的**高对比撞色描边大字**，命中的封面再在本地读取封面文字并与视频标题拼合比对，同时自动放行个人挑战、常规教程与深度解读：

<p align="center">
  <img src="assets/readme/v1-cover-and-text.svg" alt="两步识别流程：先扫封面撞色，再读图文拼句" width="100%" />
</p>

所有识别计算均在本地后台独立完成，兼顾隐私安全与浏览流畅度：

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
