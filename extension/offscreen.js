/**
 * MV3 Offscreen Document：在独立扩展进程中完成封面图像解码、Canvas 配色描边预筛与本地 ONNX PaddleOCR 推理
 * 下载可并发，Canvas 与 OCR 推理串行使用，避免占用 B 站网页主线程。
 */

import * as ort from './vendor/ort/ort.wasm.min.mjs';
import { PpOcrEngine } from './src/core/ppocr_engine.js';
import { downloadCover, decodeCover } from './src/core/cover_download.js';
import { extractCoverFeatures } from './src/core/cover_analyzer.js';

ort.env.wasm.wasmPaths = chrome.runtime.getURL('vendor/ort/');
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;

const canvas = document.getElementById('decode-canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });

let enginePromise = null;
let inferenceQueue = Promise.resolve();
const active = new Map();
const MAX_DOWNLOADS = 4;
const IDLE_CLOSE_MS = 180000;
let activeDownloads = 0;
const downloadWaiters = [];
let idleTimer = null;
let epoch = 0;
const ocr = { recognize: async image => (await getOcrEngine()).recognize(image) };

function clearIdleClose() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleClose() {
  clearIdleClose();
  if (active.size > 0) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (active.size === 0) {
      chrome.runtime.sendMessage({ target: 'background', type: 'OFFSCREEN_IDLE' }).catch(() => {});
    }
  }, IDLE_CLOSE_MS);
}

function acquireDownloadSlot(signal) {
  signal.throwIfAborted();
  if (activeDownloads < MAX_DOWNLOADS) {
    activeDownloads++;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiter = {
      resolve: () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
    };
    const onAbort = () => {
      const idx = downloadWaiters.indexOf(waiter);
      if (idx >= 0) downloadWaiters.splice(idx, 1);
      reject(signal.reason || new Error('识别已取消'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    downloadWaiters.push(waiter);
  });
}

function releaseDownloadSlot() {
  const next = downloadWaiters.shift();
  if (next) next.resolve();
  else activeDownloads = Math.max(0, activeDownloads - 1);
}

async function getOcrEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      const [detResp, recResp, dictResp] = await Promise.all([
        fetch(chrome.runtime.getURL('vendor/models/ch_PP-OCRv4_det_infer.onnx')),
        fetch(chrome.runtime.getURL('vendor/models/ch_PP-OCRv4_rec_infer.onnx')),
        fetch(chrome.runtime.getURL('vendor/models/ppocr_keys_v1.txt')),
      ]);
      if (!detResp.ok || !recResp.ok || !dictResp.ok) {
        throw new Error('离线 OCR 模型加载失败，请确认已运行 sync_extension_assets.py');
      }
      const [detBuf, recBuf, dictionaryText] = await Promise.all([
        detResp.arrayBuffer(),
        recResp.arrayBuffer(),
        dictResp.text(),
      ]);
      return PpOcrEngine.create({
        ort,
        detModelSource: new Uint8Array(detBuf),
        recModelSource: new Uint8Array(recBuf),
        dictionaryText,
      });
    })();
    enginePromise.catch(() => {
      enginePromise = null;
    });
  }
  return enginePromise;
}

async function decodeCoverToRgba(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const maxW = 480;
    const scale = bitmap.width > maxW ? maxW / bitmap.width : 1;
    const targetW = Math.max(64, Math.round(bitmap.width * scale));
    const targetH = Math.max(64, Math.round(bitmap.height * scale));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    const imgData = ctx.getImageData(0, 0, targetW, targetH);
    return {
      data: imgData.data,
      width: targetW,
      height: targetH,
    };
  } finally {
    bitmap.close();
  }
}

// 下载最多 4 路并发，完成后立即释放下载槽位进入串行 Canvas 与 OCR 推理流水线。
async function runJob(payload, signal) {
  let file;
  if (payload.jpeg === undefined) {
    await acquireDownloadSlot(signal);
    try {
      file = await downloadCover(payload.coverUrl, signal, {
        retry: Boolean(payload.retry),
        cold: Boolean(payload.cold),
      });
    } finally {
      releaseDownloadSlot();
    }
  } else {
    file = { blob: decodeCover(payload.jpeg) };
  }
  signal.throwIfAborted();
  const task = inferenceQueue.then(async () => {
    signal.throwIfAborted();
    const rgba = await decodeCoverToRgba(file.blob);
    signal.throwIfAborted();
    return extractCoverFeatures(rgba, ocr, { forceOcr: Boolean(payload.forceOcr) });
  });
  inferenceQueue = task.catch(() => {});
  return { ok: true, features: await task, downloadMs: file.downloadMs };
}

function resetQueue(nextEpoch) {
  if (nextEpoch <= epoch) return;
  epoch = nextEpoch;
  for (const controller of active.values()) controller.abort();
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'offscreen') return false;
  const payload = message.payload || {};
  if (message.type === 'OFFSCREEN_CANCEL') {
    active.get(payload.id)?.abort();
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'OFFSCREEN_RESET') {
    resetQueue(payload.epoch);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type !== 'OFFSCREEN_ANALYZE_COVER') return false;
  if (payload.epoch < epoch) {
    sendResponse({ ok: false, error: '识别已重置', code: 'cancelled' });
    return false;
  }
  clearIdleClose();
  resetQueue(payload.epoch);
  const controller = new AbortController();
  active.set(payload.id, controller);
  runJob(payload, controller.signal).then(sendResponse, err => {
    sendResponse(controller.signal.aborted
      ? { ok: false, error: '识别已取消', code: 'cancelled' }
      : { ok: false, error: err.message, code: err.code, status: err.status,
          retryAfter: err.retryAfter, downloadMs: err.downloadMs });
  }).finally(() => {
    active.delete(payload.id);
    scheduleIdleClose();
  });
  return true;
});

scheduleIdleClose();
