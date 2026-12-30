# BiliMosaic 隐私政策（Privacy Policy）

生效日期：2026-12-29  
适用版本：BiliMosaic 1.7.1、1.7.2（Chrome / Edge 浏览器扩展）<br>
项目仓库：https://github.com/HD70X/BiliMosaic

## 1. 核心原则

BiliMosaic 是一款**纯本地离线运行**的浏览器扩展。扩展不包含任何自建后端接口、统计埋点、广告 SDK 或远端脚本，也不向开发者或任何第三方服务器上传用户数据。

## 2. 我们不收集的信息

BiliMosaic **不会**收集、存储于远端、出售或共享以下任何信息：

- 用户的 B 站账号信息、登录 Cookie、UID 或个人资料；
- 用户的浏览历史、搜索记录、点击行为或观看记录；
- 任何视频封面图像、OCR 识别原文、个人识别信息（PII）或设备指纹；
- 任何分析遥测或崩溃上报数据。

## 3. 扩展在本地处理和保存的数据

仅为了实现扩展的核心功能，BiliMosaic 会在你的浏览器本地执行以下处理：

1. **网页卡片读取**：仅在 `www.bilibili.com` 首页与 `search.bilibili.com` 搜索结果页（综合/视频）读取公开渲染的视频卡片 DOM（标题、规范化封面地址、公开时长/播放/弹幕数值、作者标识及官方广告标识）。带有平台官方广告/商业合作/创作推广标识的卡片会被无条件跳过。
2. **缩略图无凭据拉取与离线识别**：针对非白名单、非广告卡片，扩展仅从 `*.hdslb.com/bfs/` 的 HTTPS 规范化缩略图地址（`480×270`）以 `credentials: 'omit'`、`referrerPolicy: 'no-referrer'`、`redirect: 'error'` 方式拉取图片，并在本地 Offscreen Document 中使用随扩展打包的 PP-OCRv4 与 ONNX Runtime Web（WASM）完成离线识别。图片仅在内存中处理，不会上传或持久化保存。
3. **本地存储（`chrome.storage.local` / `chrome.storage.session`）**：
   - 用户设置：主开关、屏蔽档位（轻度/中等/全量）、主题偏好、调试透视角标开关；
   - 本地豁免白名单：用户主动点击「豁免此 UP」时记录的作者/视频豁免项；
   - 累计统计与特征缓存：本地累计扫描/折叠计数，以及以「视频编号 + 规范化封面地址 SHA-256 摘要」为键的离线特征评分缓存（不存储明文视频标题；最多 1200 条）。用户可随时在扩展弹窗点击「重置数据」清除缓存或统计；
   - 会话诊断摘要（`chrome.storage.session`）：仅在当前浏览器会话内存中保留网络传输耗时与异常摘要，不含视频标题、BV 号或 OCR 文本。

## 4. 权限说明

- `storage`：在本地保存扩展设置、屏蔽档位、白名单、统计及离线特征缓存。
- `offscreen`：在独立的离屏扩展文档中解码缩略图并运行本地离线 ONNX OCR 推理，避免阻塞网页主线程；空闲 3 分钟后自动回收。
- `*://www.bilibili.com/*` 与 `*://search.bilibili.com/*`：在首页推荐与搜索结果页注入内容脚本，对符合条件的卡片提供可逆模糊遮罩与豁免控制。
- `*://*.hdslb.com/*`：在扩展上下文无凭据获取公开缩略图，供本地离线 OCR 模型分析。

## 5. 开源透明与联系方式

BiliMosaic 基于 [MIT License](LICENSE) 开源，全部随包模型与运行时均在 [`assets/CREDITS.md`](assets/CREDITS.md) 与 [`assets/THIRD_PARTY_NOTICES.txt`](assets/THIRD_PARTY_NOTICES.txt) 中公示校验摘要与许可证正文。<br>
如对本隐私政策有疑问，请通过 GitHub 仓库 Issue 联系维护者：https://github.com/HD70X/BiliMosaic/issues

## 6. 变更说明

若未来版本引入需要网络通信的可选功能（如社区匿名反馈或脱敏特征库同步），我们将在发布前更新本隐私政策，并在扩展商店权限与隐私声明中如实披露。
