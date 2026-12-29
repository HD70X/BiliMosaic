# 第三方素材与模型授权登记（CREDITS）

本文档记录 `assets/` 目录下正式纳入工程使用的第三方开源模型与运行时资源来源、精确校验摘要及许可协议。随包分发的完整许可正文位于 [`assets/THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt)，由 `tools/sync_extension_assets.py` 连同根目录 [`LICENSE`](../LICENSE) 一并单向同步至 `extension/vendor/` 并随扩展安装包分发。

## 1. PaddleOCR PP-OCRv4 中英文轻量识别模型

- **存放路径与 SHA-256 校验值**：
  - `assets/models/ppocr-v4/ch_PP-OCRv4_det_infer.onnx`（文本检测模型 DBNet，`30a86f5731181461d08021402766601e4302a9b9b9666be8aff402696339cdff`）
  - `assets/models/ppocr-v4/ch_PP-OCRv4_rec_infer.onnx`（中英文及标点文本识别模型 SVTR-LCNet，`06b3e6af6c59a1ba5d53790ed8c2e4b2de389870b6cf5a97f349f3412cb269c0`）
  - `assets/models/ppocr-v4/ppocr_keys_v1.txt`（6623 字符识别词表，`28b2362ad4ab2dc38769aa72feb535e3a9ddb3fd2a7585a05920e6393b1dc7f7`）
- **上游来源**：
  - 模型与转换器源项目：[PaddlePaddle/PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) 与 [PaddlePaddle/Paddle2ONNX](https://github.com/PaddlePaddle/Paddle2ONNX)（Apache License 2.0）
  - ONNX 转换分发包：`@gutenye/ocr-models@1.4.2`（[gutenye/ocr](https://github.com/gutenye/ocr)，MIT License）
- **许可证**：Apache License 2.0 / MIT License
- **用途**：浏览器扩展离线端侧提取视频封面排版文字内容（原样分发未修改推理权重与词表）。

## 2. ONNX Runtime Web（WASM 离线推理运行时）

- **同步目标路径与 SHA-256 校验值**（由构建同步脚本从 `extension/node_modules/onnxruntime-web/dist/` 单向同步至 `extension/vendor/ort/`，不重复入库）：
  - `ort.wasm.min.mjs`（`c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234`）
  - `ort-wasm-simd-threaded.mjs`（`30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3`）
  - `ort-wasm-simd-threaded.wasm`（`4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d`）
- **上游来源**：[microsoft/onnxruntime](https://github.com/microsoft/onnxruntime)（`onnxruntime-web@1.31.1` 官方 npm 包）
- **许可证**：MIT License（预编译 WASM 内静态链接算子库声明详见上游 [`ThirdPartyNotices.txt`](https://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt)）
- **用途**：在浏览器扩展 MV3 Offscreen Document 中纯离线运行本地 ONNX 视觉与 OCR 模型。
