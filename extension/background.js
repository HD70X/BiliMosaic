/**
 * MV3 Background Service Worker
 * 负责维护 Offscreen 离线推理文档生命周期、本地识别结果 LRU 缓存、统计计数与用户豁免白名单。
 */

import { downloadCover, encodeCover } from './src/core/cover_download.js';
import { CoverQueue } from './src/core/cover_queue.js';
import './src/core/filter_levels.js';
import { evaluateCover } from './src/core/cover_analyzer.js';

const OFFSCREEN_PATH = 'offscreen.html';
const LEGACY_CACHE_KEYS = [
  'coverAnalysisCacheV1',
  'coverAnalysisCacheV2',
  'coverAnalysisCacheV1_1',
  'coverAnalysisCacheV1_1_r2',
  'coverAnalysisCacheV1_3',
  'coverAnalysisCacheV1_4',
  'coverAnalysisCacheV1_6',
  'coverAnalysisCacheV1_6_1',
  'coverAnalysisCacheV1_7_0',
  'coverAnalysisCacheV1_7_1',
];
const CACHE_STORAGE_KEY = 'coverAnalysisCacheV1_7_2';
const MAX_CACHE_ENTRIES = 1200;

const DEFAULT_SETTINGS = {
  enabled: true,
  debugBadge: false,
  theme: 'system',
  filterLevel: getBiliMosaicLevel().key,
};

const DEFAULT_STATS = {
  scanned: 0,
  prefilterSkipped: 0,
  ocrEvaluated: 0,
  matched: 0,
};

let creatingOffscreenPromise = null;
let offscreenOps = Promise.resolve();
const memoryCache = new Map();
const inflightRequests = new Map();
const cancelledRequests = new Set();
let cacheLoadedPromise = null;
let saveCacheTimer = null;
const coverQueue = new CoverQueue(loadFeatures, snapshot => {
  if (chrome.storage.session) {
    serializeWrite(() => chrome.storage.session.set({ coverTransport: snapshot }));
  }
});
let epoch = 0;
let writes = Promise.resolve();

function compactFeatures(features) {
  if (!features?.style?.boxSummaries) return features;
  const { boxSummaries: _unused, ...restStyle } = features.style;
  return { ...features, style: restStyle };
}

function runOffscreenOp(fn) {
  const next = offscreenOps.then(fn, fn);
  offscreenOps = next.catch(() => {});
  return next;
}

// 缓存落盘、计数与清除按顺序执行。旧任务即使晚返回也不能写入新一代缓存。
function serializeWrite(fn) {
  const task = writes.then(fn);
  writes = task.catch(err => console.warn('BiliMosaic 本地写入失败', err));
  return task;
}

function checkEpoch(expected) {
  if (expected !== epoch) throw new Error('识别已重置');
}

async function initStorageDefaults() {
  const data = await chrome.storage.local.get(['settings', 'exemptUids', 'exemptBvids', 'stats']);
  const updates = {};
  const settings = data.settings || {};
  const filterLevel = getBiliMosaicLevel(settings.filterLevel).key;
  if (!settings.theme || settings.filterLevel !== filterLevel) {
    updates.settings = { ...DEFAULT_SETTINGS, ...settings, theme: settings.theme || 'system', filterLevel };
  }
  if (!data.exemptUids) updates.exemptUids = {};
  if (!data.exemptBvids) updates.exemptBvids = {};
  if (!data.stats) updates.stats = { ...DEFAULT_STATS };
  if (Object.keys(updates).length > 0) {
    await chrome.storage.local.set(updates);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureCacheLoaded();
});

async function ensureCacheLoaded() {
  if (!cacheLoadedPromise) {
    cacheLoadedPromise = (async () => {
      await initStorageDefaults();
      await chrome.storage.local.remove(LEGACY_CACHE_KEYS);
      const stored = await chrome.storage.local.get([CACHE_STORAGE_KEY, 'analysisEpoch']);
      epoch = stored.analysisEpoch || 0;
      if (chrome.storage.session) {
        const session = await chrome.storage.session.get('coverTransport').catch(() => ({}));
        coverQueue.restore(session.coverTransport);
      }
      const entries = stored[CACHE_STORAGE_KEY];
      if (Array.isArray(entries)) {
        for (const [key, val] of entries) {
          if (val?.features) val.features = compactFeatures(val.features);
          memoryCache.set(key, val);
        }
      }
    })();
  }
  return cacheLoadedPromise;
}

function schedulePersistCache() {
  if (saveCacheTimer) return;
  const generation = epoch;
  saveCacheTimer = setTimeout(() => {
    saveCacheTimer = null;
    serializeWrite(async () => {
      if (generation !== epoch) return;
      const entries = [...memoryCache].filter(([, entry]) => entry.countedStage);
      await chrome.storage.local.set({ [CACHE_STORAGE_KEY]: entries });
    });
  }, 1500);
}

// 只有页面再次确认当前卡片有效后才计数。每份缓存至多贡献一次扫描和一次实际遮挡。
async function recordDisplay({ cacheKey, generation, masked }) {
  await ensureCacheLoaded();
  return serializeWrite(async () => {
    const entry = memoryCache.get(cacheKey);
    if (generation !== epoch || !entry) return { ok: false };
    const stage = entry.features.stage;
    const newMask = masked && !entry.countedMask;
    if (entry.countedStage === stage && !newMask) return { ok: true };
    const stored = await chrome.storage.local.get('stats');
    const stats = { ...DEFAULT_STATS, ...stored.stats };
    checkEpoch(generation);
    if (!entry.countedStage) stats.scanned++;
    if (stage === 'prefilter_skipped') {
      if (!entry.countedStage) stats.prefilterSkipped++;
    } else if (entry.countedStage !== stage) {
      if (entry.countedStage) stats.prefilterSkipped = Math.max(0, stats.prefilterSkipped - 1);
      stats.ocrEvaluated++;
    }
    if (newMask) stats.matched++;
    await chrome.storage.local.set({ stats });
    checkEpoch(generation);
    entry.countedStage = stage;
    if (newMask) entry.countedMask = true;
    schedulePersistCache();
    return { ok: true };
  });
}

async function openOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  if (chrome.runtime.getContexts) {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl],
    });
    if (existing.length > 0) return;
  } else if (chrome.offscreen.hasDocument && (await chrome.offscreen.hasDocument())) {
    return;
  }

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['WORKERS', 'BLOBS'],
    justification: '在离屏 Canvas 解码视频封面缩略图并运行本地离线 ONNX OCR 与配色描边识别',
  });
}

function ensureOffscreenDocument() {
  // 初始化期间合并并发请求，并与空闲关闭操作串行化。
  creatingOffscreenPromise ??= runOffscreenOp(() => openOffscreenDocument()).finally(() => {
    creatingOffscreenPromise = null;
  });
  return creatingOffscreenPromise;
}

function closeIdleOffscreenDocument() {
  return runOffscreenOp(async () => {
    if (inflightRequests.size > 0 || coverQueue.active.size > 0 || coverQueue.pending.length > 0) {
      return { ok: true, closed: false };
    }
    if (!chrome.offscreen?.closeDocument) return { ok: true, closed: false };
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
    if (chrome.runtime.getContexts) {
      const existing = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl],
      });
      if (existing.length === 0) return { ok: true, closed: false };
    } else if (chrome.offscreen.hasDocument && !(await chrome.offscreen.hasDocument())) {
      return { ok: true, closed: false };
    }
    await chrome.offscreen.closeDocument();
    return { ok: true, closed: true };
  });
}

// 只存封面地址的摘要，标题不进入缓存。换图与并发分析不同图片时均独立判定。
async function makeCacheKey(bvid, url) {
  const bytes = new TextEncoder().encode(url);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return bvid + ':' + id;
}

async function loadFeatures({ coverUrl, forceOcr, generation, retry, cold, useWorker }, signal) {
  await ensureOffscreenDocument();
  signal.throwIfAborted();
  checkEpoch(generation);
  const payload = { coverUrl, forceOcr, epoch: generation, retry, cold, id: crypto.randomUUID() };
  let downloadMs;
  if (useWorker) {
    // 仅当离屏下载发生传输故障才切换，仍在扩展内请求同一规范地址。
    const file = await downloadCover(coverUrl, signal, true);
    downloadMs = file.downloadMs;
    payload.jpeg = await encodeCover(file.blob);
    signal.throwIfAborted();
  }
  const cancel = () => chrome.runtime.sendMessage({
    target: 'offscreen', type: 'OFFSCREEN_CANCEL', payload: { id: payload.id },
  }).catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'offscreen', type: 'OFFSCREEN_ANALYZE_COVER', payload,
    });
    signal.throwIfAborted();
    checkEpoch(generation);
    downloadMs ??= response?.downloadMs;
    if (!response?.ok) {
      throw Object.assign(new Error(response?.error || '离屏识别失败'), {
        code: response?.code, status: response?.status, retryAfter: response?.retryAfter, downloadMs,
      });
    }
    return { features: response.features, downloadMs };
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function requestFeatures(coverUrl, forceOcr, generation, retry, subscriberId) {
  // 同一张图片同时出现在不同卡片上时只做一次下载和识别；所有订阅卡片均离开视口时才取消排队。
  let entry = inflightRequests.get(coverUrl);
  if (!entry) {
    const subscribers = new Set();
    const promise = coverQueue.submit({ coverUrl, forceOcr, generation, retry }).finally(() => {
      if (inflightRequests.get(coverUrl)?.promise === promise) inflightRequests.delete(coverUrl);
    });
    entry = { promise, subscribers };
    inflightRequests.set(coverUrl, entry);
  }
  if (subscriberId) entry.subscribers.add(subscriberId);
  return entry.promise;
}

async function cancelAnalyzeRequest({ coverUrl, requestId }) {
  await ensureCacheLoaded();
  coverUrl = normalizeBiliCoverUrl(coverUrl);
  if (!coverUrl) return { ok: false };
  const entry = inflightRequests.get(coverUrl);
  if (!entry) {
    if (requestId) {
      cancelledRequests.add(requestId);
      if (cancelledRequests.size > 512) cancelledRequests.delete(cancelledRequests.values().next().value);
    }
    return { ok: true, cancelled: Boolean(requestId) };
  }
  if (requestId) entry.subscribers.delete(requestId);
  if (entry.subscribers.size > 0) return { ok: true, cancelled: false };
  return { ok: true, cancelled: coverQueue.cancelPending(coverUrl) };
}

async function analyzeCoverWithCache({
  bvid,
  coverUrl,
  titleText,
  durationSec = null,
  viewCount = null,
  danmakuCount = null,
  filterLevel,
  forceOcr,
  generation,
  retry = false,
  requestId,
}) {
  if (requestId && cancelledRequests.delete(requestId)) {
    throw Object.assign(new Error('视口外排队已取消'), { code: 'cancelled' });
  }
  await ensureCacheLoaded();
  generation ??= epoch;
  checkEpoch(generation);
  coverUrl = normalizeBiliCoverUrl(coverUrl);
  if (!coverUrl || !bvid) throw new Error('缺少有效的封面地址或视频编号');
  const cacheKey = await makeCacheKey(bvid, coverUrl);
  checkEpoch(generation);
  if (requestId && cancelledRequests.delete(requestId)) {
    throw Object.assign(new Error('视口外排队已取消'), { code: 'cancelled' });
  }
  let entry = memoryCache.get(cacheKey);
  const fromCache = Boolean(entry && (!forceOcr || entry.features.stage === 'ocr_verified'));
  let timing;
  if (!fromCache) {
    const subscriberId = requestId || crypto.randomUUID();
    let run = await requestFeatures(coverUrl, Boolean(forceOcr), generation, retry, subscriberId);
    checkEpoch(generation);
    if (forceOcr && run.features.stage === 'prefilter_skipped') {
      // 调试请求合并到了正在执行的普通预筛，仍需补跑 OCR。
      run = await requestFeatures(coverUrl, true, generation, retry, subscriberId);
      checkEpoch(generation);
    }
    entry = memoryCache.get(cacheKey) || { bvid };
    entry.features = compactFeatures(run.features);
    timing = { via: run.via, downloadMs: run.downloadMs, waitMs: run.waitMs };
  }
  const result = evaluateCover(entry.features, {
    titleText,
    durationSec,
    viewCount,
    danmakuCount,
    filterLevel,
  });
  entry.flags = result.flags;
  entry.headlineText = result.headlineText;
  memoryCache.delete(cacheKey);
  memoryCache.set(cacheKey, entry);
  if (memoryCache.size > MAX_CACHE_ENTRIES) memoryCache.delete(memoryCache.keys().next().value);
  if (entry.countedStage) schedulePersistCache();
  return { ok: true, result: { ...result, cacheKey, generation, fromCache, timing } };
}

async function clearCache({ keepStats }) {
  await ensureCacheLoaded();
  const generation = ++epoch;
  clearTimeout(saveCacheTimer);
  saveCacheTimer = null;
  memoryCache.clear();
  inflightRequests.clear();
  cancelledRequests.clear();
  coverQueue.reset();
  // 未运行过识别时没有离屏文档，不为重置单独创建它。
  chrome.runtime.sendMessage({
    target: 'offscreen', type: 'OFFSCREEN_RESET', payload: { epoch: generation },
  }).catch(() => {});
  return serializeWrite(async () => {
    const data = { [CACHE_STORAGE_KEY]: [], analysisEpoch: generation };
    if (!keepStats) data.stats = { ...DEFAULT_STATS };
    await chrome.storage.session?.remove('coverTransport');
    await chrome.storage.local.set(data);
    return { ok: true, keepStats };
  });
}

async function getCacheSummary({ filterLevel }) {
  await ensureCacheLoaded();
  const { threshold } = getBiliMosaicLevel(filterLevel);
  const accepted = [...memoryCache.values()].filter(entry => entry.countedStage);
  const recent = accepted.slice(-8).reverse().map(entry => ({
    key: entry.bvid,
    matched: entry.flags.score >= threshold,
    flags: entry.flags,
    ocrText: entry.headlineText || entry.features.ocrText || '',
    stage: entry.features.stage,
    totalMs: entry.features.metrics.totalMs,
  }));
  return { ok: true, cacheSize: accepted.length, recent, lastIssue: coverQueue.lastIssue };
}

const handlers = new Map([
  ['ANALYZE_COVER', analyzeCoverWithCache],
  ['CANCEL_ANALYZE', cancelAnalyzeRequest],
  ['OFFSCREEN_IDLE', closeIdleOffscreenDocument],
  ['CARD_RENDERED', recordDisplay],
  ['CLEAR_CACHE', clearCache],
  ['GET_CACHE_SUMMARY', getCacheSummary],
]);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'background') return false;
  const handler = handlers.get(message.type);
  if (!handler) return false;
  handler(message.payload || {}).then(sendResponse, err => sendResponse({
    ok: false, error: err.message, retryAt: err.retryAt || 0, recoverAt: err.recoverAt || 0,
    code: err.code, via: err.via, waitMs: err.waitMs, downloadMs: err.downloadMs, hostPaused: err.hostPaused,
  }));
  return true;
});
