// 运行 node --test tools/test_extension_runtime.mjs。无需联网、安装浏览器或读写真实用户数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import '../extension/src/core/cover_url.js';
import {
  analyzeCoverRgba, checkCombinedCoverTitleQuestion, checkTitleQuestionIntent, evaluateCover,
} from '../extension/src/core/cover_analyzer.js';
import {
  buildColorClassMap, PIXEL_OTHER, PIXEL_RED, PIXEL_YELLOW,
  preFilterCoverStyle, verifyBoxesTypographyStyle,
} from '../extension/src/core/cover_color_stroke.js';

globalThis.crypto ??= webcrypto;
const image = 'https://i0.hdslb.com/bfs/test/one.jpg';
const bvid = 'BV0000000001';
const zero = { scanned: 0, prefilterSkipped: 0, ocrEvaluated: 0, matched: 0 };

test('只处理首页、综合和视频搜索结果，并规范化 CDN 封面', async () => {
  const sandbox = { window: {} };
  const url = new URL('../extension/src/content/selectors.js', import.meta.url);
  vm.runInNewContext(await readFile(url, 'utf8'), sandbox);
  const { isSupportedListPage } = sandbox.window.BiliCoverSelectors;
  for (const [hostname, pathname, allowed] of [
    ['www.bilibili.com', '/', true],
    ['www.bilibili.com', '/video/BV0000000001', false],
    ['search.bilibili.com', '/', false],
    ['search.bilibili.com', '/all', true],
    ['search.bilibili.com', '/video/', true],
    ['search.bilibili.com', '/user', false],
  ]) assert.equal(isSupportedListPage({ hostname, pathname }), allowed);
  assert.equal(normalizeBiliCoverUrl('//i0.hdslb.com/bfs/test/one.jpg@100w.webp?foo=1'), image + '@480w_270h_1c.jpg');
  assert.equal(normalizeBiliCoverUrl('https://example.org/hdslb.com/bfs/one.jpg'), '');
  assert.equal(normalizeBiliCoverUrl('https://i0.hdslb.com/other/one.jpg'), '');
});

function recognized() {
  return {
    ok: true,
    features: {
      stage: 'ocr_verified', ocrText: '为什么测试这么难', metrics: { totalMs: 1 },
      lines: [{ text: '为什么测试这么难', rect: { height: 32 } }],
      style: {
        layoutScore: 24, paletteScore: 14,
        styleMatched: true,
        styleVariant: 'white_yellow_black',
        boxSummaries: [{ text: '为什么测试', whiteStrokeRatio: 0.8 }],
      },
    },
  };
}

test('第一人称挑战按原有句式豁免设问（含句首表情混排），普通问句仍可命中', () => {
  const features = recognized().features;
  for (const prefix of ['', '🔥', '【跑步挑战】', '【跑步挑战】🔥', '[跑步日记]']) {
    const challenge = prefix + '我能跑完这400米吗？';
    assert.equal(checkTitleQuestionIntent(challenge).hasQuestionIntent, false, challenge);
    assert.equal(evaluateCover(features, challenge).matched, false, challenge);
    const ordinary = prefix + '为什么400米这么难跑？';
    const question = checkTitleQuestionIntent(ordinary);
    assert.equal(question.hasQuestionIntent, true, ordinary);
    assert.equal(question.matchedLine, ordinary);
    assert.equal(evaluateCover(features, ordinary).matched, true, ordinary);
  }
  assert.equal(checkCombinedCoverTitleQuestion('到底', '我能跑完吗？').hasQuestionIntent, false);
  assert.equal(checkCombinedCoverTitleQuestion('到底', '你能跑完吗？').hasQuestionIntent, true);
});

test('保留正文、普通数字和独立的断言判定', () => {
  const features = recognized().features;
  for (const title of ['小编说🔥我能跑完这400米吗？', '3我能跑完这400米吗？', '🔥他能跑完这400米吗？']) {
    assert.equal(evaluateCover(features, title).matched, true, title);
  }
  const title = '我能坚持30天早睡吗？';
  const hook = evaluateCover({ ...features, ocrText: '10个信号' }, title);
  assert.equal(hook.matched, true);
  assert.equal(hook.flags.hookType, 'pseudo_science');
  assert.equal(hook.flags.questionTrigger, '10个信号');
  const titleHook = evaluateCover(features, '【身体警报】我能坚持30天早睡吗？');
  assert.equal(titleHook.flags.questionTrigger, '身体警报');
});

// 模拟存储及离屏文档，直接调用后台的真实消息处理器和标题判定。
async function worker(t, run = recognized, session = {}) {
  let listener;
  let offscreenOpen = true;
  let closeCalls = 0;
  const storage = {
    coverAnalysisCacheV1_6: [['old', {}]],
    coverAnalysisCacheV1_6_1: [['old161', {}]],
    coverAnalysisCacheV1_7_0: [['old170', {}]],
    coverAnalysisCacheV1_7_1: [['old171', {}]],
    exemptUids: { 777: { name: 'test' } },
  };
  const requests = [];
  globalThis.chrome = {
    offscreen: {
      async createDocument() { offscreenOpen = true; },
      async closeDocument() { offscreenOpen = false; closeCalls++; },
    },
    storage: { session: {
      async get() { return structuredClone(session); },
      async set(data) { Object.assign(session, structuredClone(data)); },
      async remove(key) { delete session[key]; },
    }, local: {
      async get(keys) {
        return structuredClone(Object.fromEntries([keys].flat().map(k => [k, storage[k]])));
      },
      async set(data) { Object.assign(storage, structuredClone(data)); },
      async remove(keys) { for (const k of keys) delete storage[k]; },
    } },
    runtime: {
      onInstalled: { addListener() {} },
      onMessage: { addListener(fn) { listener = fn; } },
      getURL: p => p,
      getContexts: async () => (offscreenOpen ? [{}] : []),
      async sendMessage({ type, payload }) {
        if (type === 'OFFSCREEN_RESET' || type === 'OFFSCREEN_CANCEL') return { ok: true };
        requests.push(payload);
        return run(payload);
      },
    },
  };
  await import('../extension/background.js?test=' + crypto.randomUUID());
  const message = (type, payload) => new Promise(resolve => {
    assert.equal(listener({ target: 'background', type, payload }, {}, resolve), true);
  });
  const analyze = (args = {}) => message('ANALYZE_COVER', { bvid, coverUrl: image, ...args });
  const cancel = (args = {}) => message('CANCEL_ANALYZE', { coverUrl: image, ...args });
  const idle = () => message('OFFSCREEN_IDLE');
  const report = ({ result }, masked) => message('CARD_RENDERED', {
    generation: result.generation, cacheKey: result.cacheKey, masked,
  });
  const reset = (keepStats = false) => message('CLEAR_CACHE', { keepStats });
  const summary = filterLevel => message('GET_CACHE_SUMMARY', { filterLevel });
  const state = () => ({ offscreenOpen, closeCalls });
  t.after(() => reset());
  return { analyze, cancel, idle, requests, report, reset, state, storage, summary };
}

test('后台重启仍遵守主机限流，调试信息没有视频和封面路径，清缓存后移除', async t => {
  const session = {};
  const until = Date.now() + 60000;
  const first = await worker(t, () => ({
    ok: false, error: '封面 HTTP 429', code: 'http', status: 429, retryAfter: until,
  }), session);
  assert.ok((await first.analyze()).retryAt >= until);
  assert.ok(session.coverTransport);
  assert.doesNotMatch(JSON.stringify(session), /BV000|bfs|one\.jpg/);
  const second = await worker(t, recognized, session);
  const blocked = await second.analyze({ coverUrl: image + '.two' });
  assert.equal(blocked.code, 'cooldown');
  assert.equal(second.requests.length, 0);
  assert.equal((await second.summary()).lastIssue.status, 429);
  await second.reset(true);
  assert.deepEqual(session, {});
  assert.equal((await second.analyze()).result.timing.via, 'offscreen');
});

test('离屏传输故障后后台只补一次下载，备用识别结果可复用，图片不进识别缓存', async t => {
  const session = {};
  const failed = { ok: false, error: '封面响应超时', code: 'headers_timeout', downloadMs: 4000 };
  const { analyze, requests, report, summary, storage } = await worker(t, p => p.jpeg ? recognized() : failed, session);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('jpeg-sample'));
  const error = await analyze();
  assert.equal(error.code, 'headers_timeout');
  assert.equal(error.downloadMs, 4000);
  assert.equal(error.via, 'offscreen');
  const now = error.retryAt + 10;
  t.mock.method(Date, 'now', () => now);
  const ok = await analyze({ retry: true });
  assert.equal(ok.result.timing.via, 'worker');
  assert.equal(atob(requests[1].jpeg), 'jpeg-sample');
  assert.equal(requests[1].coverUrl, requests[0].coverUrl);
  assert.equal((await summary()).lastIssue.recovered, true);
  await report(ok, true);
  assert.equal((await analyze()).result.fromCache, true);
  assert.equal(fetch.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify([storage, session, await summary()]), new RegExp(requests[1].jpeg));
});

test('升级清旧缓存、保留豁免。改标题复用 OCR，换图重新识别', async t => {
  const { analyze, storage, requests } = await worker(t);
  assert.equal((await analyze()).result.matched, true);
  assert.equal(storage.coverAnalysisCacheV1_6, undefined);
  assert.equal(storage.coverAnalysisCacheV1_6_1, undefined);
  assert.equal(storage.coverAnalysisCacheV1_7_0, undefined);
  assert.equal(storage.coverAnalysisCacheV1_7_1, undefined);
  assert.equal(storage.settings.filterLevel, 'medium');
  assert.equal(storage.exemptUids[777].name, 'test');
  const renamed = await analyze({ titleText: '深度解读测试' });
  assert.equal(renamed.result.fromCache, true);
  assert.equal(renamed.result.matched, false);
  const challenge = await analyze({ titleText: '我能跑完这400米吗？' });
  assert.equal(challenge.result.fromCache, true);
  assert.equal(challenge.result.matched, false);
  assert.equal((await analyze({ titleText: '🔥为什么400米这么难跑？' })).result.matched, true);
  assert.equal(requests.length, 1);
  assert.equal((await analyze({ coverUrl: image + '.new' })).result.fromCache, false);
  assert.equal(requests.length, 2);
});

test('旧设置补齐档位，切档复用 OCR，历史计数不随当前门槛反复增加', async t => {
  const { analyze, storage, requests, summary, report } = await worker(t);
  storage.settings = { theme: 'dark', enabled: false, debugBadge: true, filterLevel: 'invalid' };
  const first = await analyze({ filterLevel: 'light' });
  assert.deepEqual(storage.settings, {
    theme: 'dark', enabled: false, debugBadge: true, filterLevel: 'medium',
  });
  assert.equal(first.result.matched, false);
  await report(first, false);
  const next = await analyze({ filterLevel: 'medium' });
  assert.equal(next.result.matched, true);
  assert.equal(next.result.fromCache, true);
  assert.equal(next.result.flags.score, first.result.flags.score);
  await report(next, true);
  await report(first, false);
  await report(next, true);
  assert.equal((await summary('light')).recent[0].matched, false);
  assert.equal((await summary('full')).recent[0].matched, true);
  assert.equal(requests.length, 1);
  assert.deepEqual(storage.stats, { ...zero, scanned: 1, matched: 1, ocrEvaluated: 1 });
});

test('同图并发合并推理，标题分别判定。页面未确认的结果不计入屏蔽', async t => {
  const { analyze, requests, report, storage, summary } = await worker(t, async () => {
    await delay(15);
    return recognized();
  });
  const [match, pass] = await Promise.all([analyze(), analyze({ titleText: '深度解读测试' })]);
  assert.equal(requests.length, 1);
  assert.equal(match.result.matched, true);
  assert.equal(pass.result.matched, false);
  assert.deepEqual(storage.stats, zero);
  assert.equal((await summary()).cacheSize, 0);
  await report(pass, false);
  assert.equal(storage.stats.matched, 0);
  await Promise.all([report(match, true), report(match, true)]);
  assert.deepEqual(storage.stats, { ...zero, scanned: 1, ocrEvaluated: 1, matched: 1 });
});

test('调试补跑不重复计入总扫描，白名单和仅调试不计屏蔽', async t => {
  const { analyze, report, reset, storage } = await worker(t, p => p.forceOcr ? recognized() : {
    ok: true, features: { stage: 'prefilter_skipped', flags: {}, matched: false, metrics: {} },
  });
  await report(await analyze(), false);
  assert.equal(storage.stats.prefilterSkipped, 1);
  await report(await analyze({ forceOcr: true }), false);
  await reset(true);
  assert.deepEqual(storage.stats, { ...zero, scanned: 1, ocrEvaluated: 1 });
});

test('失败封面进入冷却，同地址不随页面变化反复请求', async t => {
  const { analyze, requests } = await worker(t, () => ({ ok: false, error: 'HTTP 404' }));
  for (let i = 0; i < 10; i++) assert.equal((await analyze()).ok, false);
  assert.equal(requests.length, 1);
});

test('清除前的异步回复和页面确认不能在重置后重新写回', async t => {
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  const { analyze, report, reset, summary, storage } = await worker(t, p => {
    if (!p.coverUrl.includes('slow')) return recognized();
    started();
    return new Promise(resolve => { release = resolve; });
  });
  const old = await analyze();
  await report(old, true);
  const slow = analyze({ coverUrl: image + '.slow' });
  await ready;
  await reset();
  release(recognized());
  assert.equal((await slow).ok, false);
  assert.equal((await report(old, true)).ok, false);
  assert.equal((await summary()).cacheSize, 0);
  assert.deepEqual(storage.stats, zero);
  assert.deepEqual(storage.coverAnalysisCacheV1_7_2, []);
});

test('视口外取消仅移除无其他订阅者的排队任务，多卡片共享请求不受影响', async t => {
  let releaseFirst;
  const firstReady = new Promise(resolve => {
    releaseFirst = resolve;
  });
  const { analyze, cancel, requests } = await worker(t, async p => {
    if (p.coverUrl.includes('blocking')) await firstReady;
    return recognized();
  });
  // 第 1 张处于冷探路进行中，使同主机后续不同封面进入排队态。
  const blocking = analyze({ coverUrl: image + '.blocking', requestId: 'r-block' });
  await delay(10);
  const soloQueued = analyze({ coverUrl: image + '.solo', requestId: 'r-solo' });
  const sharedA = analyze({ coverUrl: image + '.shared', requestId: 'r-a' });
  const sharedB = analyze({ coverUrl: image + '.shared', requestId: 'r-b' });
  await delay(10);

  // 仅取消共享图的一个订阅者时不应取消底层任务；单独排队任务取消后立即退出且不发请求。
  assert.equal((await cancel({ coverUrl: image + '.shared', requestId: 'r-a' })).cancelled, false);
  assert.equal((await cancel({ coverUrl: image + '.solo', requestId: 'r-solo' })).cancelled, true);
  assert.equal((await soloQueued).code, 'cancelled');

  releaseFirst();
  assert.equal((await blocking).ok, true);
  assert.equal((await sharedA).ok, true);
  assert.equal((await sharedB).ok, true);
  assert.equal(requests.some(r => r.coverUrl.includes('.solo')), false);
});

test('空闲信号在无任务时关闭离屏文档，后续新图自动重建，落盘缓存剔除冗余 boxSummaries', async t => {
  let release;
  let hold = true;
  const { analyze, idle, report, state, storage } = await worker(t, async () => {
    if (hold) await new Promise(r => { release = r; });
    return recognized();
  });
  const pending = analyze({ coverUrl: image + '.busy' });
  await delay(10);
  // 有在途任务时拒绝关闭离屏文档
  assert.equal((await idle()).closed, false);
  assert.equal(state().offscreenOpen, true);

  hold = false;
  release();
  const done = await pending;
  await report(done, true);
  await delay(1600);
  // 持久化缓存中不再携带未消费的 boxSummaries，但改标题重判依然准确
  assert.doesNotMatch(JSON.stringify(storage.coverAnalysisCacheV1_7_2), /boxSummaries/);
  assert.equal((await analyze({ coverUrl: image + '.busy', titleText: '深度解读测试' })).result.matched, false);

  // 空闲后关闭离屏文档，下次新封面请求自动重新创建
  assert.equal((await idle()).closed, true);
  assert.equal(state().offscreenOpen, false);
  assert.equal(state().closeCalls, 1);
  assert.equal((await analyze({ coverUrl: image + '.reopen' })).ok, true);
  assert.equal(state().offscreenOpen, true);
});

test('Stage 2 复用 Stage 1 全图统计与缺省重算结果完全一致', () => {
  const width = 96;
  const height = 64;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const x = i % width;
    const y = Math.floor(i / width);
    const p = i * 4;
    if (y >= 16 && y <= 40 && x >= 16 && x <= 40) {
      data[p] = 250; data[p + 1] = 240; data[p + 2] = 60; data[p + 3] = 255;
    } else if (y >= 16 && y <= 40 && x > 40 && x <= 72) {
      data[p] = 250; data[p + 1] = 250; data[p + 2] = 250; data[p + 3] = 255;
    } else {
      data[p] = 20; data[p + 1] = 20; data[p + 2] = 20; data[p + 3] = 255;
    }
  }
  const pre = preFilterCoverStyle({ data, width, height });
  const lines = [{ text: '为什么测试', rect: { x0: 14, y0: 14, x1: 74, y1: 42, width: 60, height: 28 } }];
  const withReuse = verifyBoxesTypographyStyle(pre.classMap, width, height, lines, pre.globalStats);
  const withoutReuse = verifyBoxesTypographyStyle(pre.classMap, width, height, lines);
  assert.deepEqual(withReuse, withoutReuse);
});

test('V1.7 选择器解析卡片时长与播放/弹幕统计，拒绝将时间戳误判为计数', async () => {
  const sandbox = { window: {} };
  const url = new URL('../extension/src/content/selectors.js', import.meta.url);
  vm.runInNewContext(await readFile(url, 'utf8'), sandbox);
  const { parseDurationText, parseCountText } = sandbox.window.BiliCoverSelectors;

  assert.equal(parseDurationText('00:53'), 53);
  assert.equal(parseDurationText('04:08'), 248);
  assert.equal(parseDurationText('01:02:05'), 3725);
  assert.equal(parseDurationText('invalid'), null);

  assert.equal(parseCountText('3.4万'), 34000);
  assert.equal(parseCountText('1.2亿'), 120000000);
  assert.equal(parseCountText('16'), 16);
  assert.equal(parseCountText('00:53'), null);
  assert.equal(parseCountText('--'), null);
});

test('V1.7 弹性暖色连续谱覆盖淡黄断档与 AI 偏红橘黄，隔离人像肤色，并对单色特征字放行 OCR', () => {
  const classifyRgb = (r, g, b) =>
    buildColorClassMap({ data: new Uint8Array([r, g, b, 255]), width: 1, height: 1 })[0];

  // 打通此前 B=154..183 淡黄断档与 AI 奶油黄、偏红橘黄
  assert.equal(classifyRgb(255, 245, 170), PIXEL_YELLOW);
  assert.equal(classifyRgb(255, 225, 165), PIXEL_YELLOW);
  assert.equal(classifyRgb(255, 140, 35), PIXEL_YELLOW);
  assert.equal(classifyRgb(245, 140, 98), PIXEL_RED);

  // 自然人像亮部肤色保持为 OTHER，不误入淡黄或偏红橘通道
  assert.equal(classifyRgb(240, 195, 168), PIXEL_OTHER);
  assert.equal(classifyRgb(248, 212, 188), PIXEL_OTHER);

  // 构造左半纯黑抠图 + 顶部纯白大字、右半暖色实拍图（复现单白字分屏封面），验证 Stage 1 放行且 Stage 2 识别为 solo_white_emphasis
  const width = 160;
  const height = 100;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      data[p + 3] = 255;
      const inTopText = y >= 12 && y <= 24 && x >= 14 && x <= 140 && (x % 6 !== 0);
      if (inTopText) {
        data[p] = 250; data[p + 1] = 250; data[p + 2] = 250;
      } else if (x < 80) {
        // 左半屏黑底配非文字物体块，避免全屏 90%+ 纯死黑
        if (y >= 48 && y <= 82 && x >= 20 && x <= 64) {
          data[p] = 150; data[p + 1] = 130; data[p + 2] = 60;
        } else {
          data[p] = 8; data[p + 1] = 8; data[p + 2] = 8;
        }
      } else {
        data[p] = 135; data[p + 1] = 95; data[p + 2] = 55;
      }
    }
  }
  const pre = preFilterCoverStyle({ data, width, height });
  assert.equal(pre.passed, true, '单色白字特征封面必须进入 OCR');

  const topLines = [{ text: '手抓饭黄胡萝卜 为啥内地少见', rect: { x0: 12, y0: 10, x1: 144, y1: 26, width: 132, height: 16 } }];
  const topStyle = verifyBoxesTypographyStyle(pre.classMap, width, height, topLines, pre.globalStats);
  assert.equal(topStyle.visualTier, 'solo_white_emphasis');
  assert.equal(topStyle.styleScore, 30);

  // 若仅为画面底部单行小号白字字幕（y0>=0.72H 且字高<0.115H），不视为强调贴片大字
  const bottomSubStyle = verifyBoxesTypographyStyle(
    pre.classMap,
    width,
    height,
    [{ text: '普通视频底部字幕', rect: { x0: 12, y0: 10, x1: 144, y1: 26, width: 132, height: 16 } }]
      .map(l => ({ ...l, rect: { x0: 20, y0: 80, x1: 120, y1: 89, width: 100, height: 9 } })),
    pre.globalStats
  );
  assert.notEqual(bottomSubStyle.visualTier, 'solo_white_emphasis');
});

test('V1.7 四层推理：捕获单白字短视频营销设问，同时放行橘色强调争议点与高互动长视频', () => {
  // 1. 单色纯白贴片 + 53秒短视频 + 极低弹幕比 + 双端同句“为啥”强设问 => 命中屏蔽
  const carrotFeatures = {
    stage: 'ocr_verified',
    ocrText: '手抓饭黄胡萝卜 为啥内地少见',
    lines: [{ text: '手抓饭黄胡萝卜 为啥内地少见', rect: { x0: 12, y0: 14, x1: 220, y1: 42, width: 208, height: 28 } }],
    style: {
      styleMatched: false,
      visualTier: 'solo_white_emphasis',
      layoutScore: 24, paletteScore: 6,
      styleScore: 30,
      hasSoloWhiteEmphasis: true,
      styleVariant: 'solo_white_emphasis',
      hasWhiteText: true,
    },
    metrics: { totalMs: 95 },
  };
  const carrotEval = evaluateCover(carrotFeatures, {
    titleText: '新疆黄胡萝卜为啥内地少见？',
    durationSec: 53,
    viewCount: 34000,
    danmakuCount: 16,
  });
  assert.equal(carrotEval.matched, true);
  assert.ok(carrotEval.flags.score >= 100);

  // 2. 同样单色纯白封面，但属于 11 分钟高弹幕正经长科普 => 反向保护放行
  const deepScienceFeatures = {
    ...carrotFeatures,
    ocrText: '宇宙外面是什么',
    lines: [{ text: '宇宙外面是什么', rect: { x0: 20, y0: 20, x1: 200, y1: 50, width: 180, height: 30 } }],
  };
  const deepEval = evaluateCover(deepScienceFeatures, {
    titleText: '走到宇宙的尽头，外面还有什么？【宇宙杂谈】',
    durationSec: 658,
    viewCount: 1480000,
    danmakuCount: 4154,
  });
  assert.equal(deepEval.matched, false);

  // 3. 橘白双色强视觉封面，但属于直接抛出反常事实与技术指标的争议点直陈（非挖空设问） => 放行
  const carrierFeatures = {
    stage: 'ocr_verified',
    ocrText: '杨叔洞察 中国新航母弹射器是歪的？ 能弹射50吨六代机？',
    lines: [
      { text: '杨叔洞察', rect: { height: 20 } },
      { text: '中国新航母弹射器是歪的？', rect: { height: 32 } },
      { text: '能弹射50吨六代机？', rect: { height: 40 } },
    ],
    style: {
      styleMatched: true,
      visualTier: 'strong_dual',
      layoutScore: 28, paletteScore: 14, styleScore: 42,
      styleVariant: 'white_yellow_black',
      hasWhiteText: true,
      hasYellowText: true,
      hasBlackStroke: true,
    },
    metrics: { totalMs: 108 },
  };
  const carrierEval = evaluateCover(carrierFeatures, {
    titleText: '中国新航母弹射器竟然是歪的！轨道长度大幅提升，能弹射50吨六代机？',
    durationSec: 248,
    viewCount: 212714,
    danmakuCount: 416,
  });
  assert.equal(carrierEval.matched, false);
  assert.equal(carrierEval.flags.hookType, 'controversy_topic');

  // 即便争议标题末尾采用“能不能…？”极性问法，在前半句完整事实铺垫 + 正常高弹幕互动下依然由 L3 抵消放行
  const carrierPolarVariant = evaluateCover(carrierFeatures, {
    titleText: '中国新航母弹射器竟然是歪的！轨道长度大幅提升，能不能弹射50吨六代机？',
    durationSec: 248,
    viewCount: 212714,
    danmakuCount: 416,
  });
  assert.equal(carrierPolarVariant.matched, false);
});

function headline(text, layoutScore = 28, paletteScore = 14) {
  return {
    stage: 'ocr_verified', ocrText: text,
    lines: [{ text, confidence: 0.97, rect: { height: 32 } }],
    style: { layoutScore, paletteScore },
  };
}

test('三档命中逐级包含，未知设置回退中等，单凭疑问词或配色在全量也不折叠', () => {
  const levels = ['light', 'medium', 'full'];
  const cases = [
    [headline('今日记录'), '今日记录', [false, false, false]],
    [headline('普通风景', 0, 14), '为什么山这么高？', [false, false, false]],
    [headline('图解海洋生态'), '海洋深处的鱼类是怎样适应环境的呢？', [false, false, true]],
    [headline('为什么山谷这么深？'), '地质调查', [false, true, true]],
    [headline('为什么这里的山谷这么深？'), '为什么这里的山谷这么深？', [true, true, true]],
  ];
  for (const [features, titleText, expected] of cases) {
    const results = levels.map(filterLevel => evaluateCover(features, { titleText, filterLevel }));
    assert.deepEqual(results.map(r => r.matched), expected, titleText);
    assert.equal(new Set(results.map(r => r.flags.score)).size, 1);
    for (const filterLevel of [null, 'unknown', 'constructor', ['full']]) {
      assert.equal(evaluateCover(features, { titleText, filterLevel }).matched, expected[1]);
    }
  }
  assert.equal(checkTitleQuestionIntent('雨林里生活着哪些动物❓').hasQuestionIntent, true);
  assert.equal(checkTitleQuestionIntent('我能挑战多少个回合❓').hasQuestionIntent, false);
});

test('官方标识在提取封面和评估档位之前豁免，标题中的同名词不算标识', async () => {
  const sandbox = { window: {} };
  const url = new URL('../extension/src/content/selectors.js', import.meta.url);
  vm.runInNewContext(await readFile(url, 'utf8'), sandbox);
  const { extractCardInfo, isOfficialAdCard } = sandbox.window.BiliCoverSelectors;
  for (const textContent of ['广告', '商业合作', '创作推广']) {
    const badge = { children: [], closest: () => null, textContent };
    const card = {
      classList: { contains: () => false }, hasAttribute: () => false, getAttribute: () => '',
      querySelector: () => null, querySelectorAll: () => [badge],
    };
    assert.equal(extractCardInfo(card).isOfficialAd, true);
    card.querySelector = sel => sel === '.bili-video-card__info--tit'
      ? { contains: node => node === badge } : null;
    assert.equal(isOfficialAdCard(card), false);
  }
});

test('游戏模组资源、实战感叹与普通设问分离，游戏相关词本身不豁免', () => {
  for (const [titleText, cover] of [
    ['【太空战士3MOD】为什么要发射火箭!!!（替换音效）', '为什么要发射火箭？'],
    ['新版本长弓更强了，什么叫击退的同时还能顺带清怪？', '近战也能轻松获胜'],
  ]) {
    const r = evaluateCover(headline(cover), {
      titleText, filterLevel: 'full', durationSec: 40, viewCount: 20000, danmakuCount: 0,
    });
    assert.equal(r.flags.showcase, true);
    assert.equal(r.matched, false);
  }
  const title = '为什么游戏模组总是这么受欢迎？';
  assert.equal(evaluateCover(headline(title), title).matched, true);
});

test('问答截图按实际问句复述加权，互不相干的两个问题和只概括主题的封面不加分', () => {
  const title = '古代航运究竟是依靠风帆，还是依靠人力？';
  const panel = headline('古代航运究竟是依靠风帆 还是依靠人力？ 2,310 个回答', 18, 0);
  const r = evaluateCover(panel, title);
  assert.ok(r.flags.scoreBreakdown.panel > 0);
  assert.ok(r.flags.scoreBreakdown.echo > 0);
  assert.equal(r.flags.scoreBreakdown.palette, 0);
  assert.equal(r.matched, true);
  for (const cover of ['古代航运与人力风帆', '为什么气候变暖？ 123 个回答']) {
    const unrelated = evaluateCover(headline(cover), title);
    assert.equal(unrelated.flags.scoreBreakdown.echo, 0);
    assert.equal(unrelated.flags.scoreBreakdown.panel, 0);
    assert.equal(unrelated.matched, false);
  }
});

test('长时长无互动数据时不减分，活跃讨论仅弱降权，预告后文不视为给出结论', () => {
  const features = headline('为何总是这么奇特？');
  const ctx = { titleText: '为什么深海生物总是这么特别？一次看懂深海生物的生存方式', durationSec: 1200 };
  const missing = evaluateCover(features, ctx);
  assert.equal(missing.flags.scoreBreakdown.duration, 0);
  assert.equal(missing.flags.scoreBreakdown.engagement, 0);
  const popular = evaluateCover(features, { ...ctx, viewCount: 200000, danmakuCount: 1300 });
  assert.equal(popular.flags.scoreBreakdown.relief, 0);
  assert.equal(missing.flags.score - popular.flags.score, 8);
  assert.equal(popular.matched, true);
  const thesis = evaluateCover(features, '为什么深海生物这样生长？水压改变了它们的骨骼结构');
  assert.ok(thesis.flags.scoreBreakdown.relief < 0);
});

test('解释和转述只移除从句中的发问，封面分行、组合和标题兜底不能重新激活', () => {
  const full = { filterLevel: 'full', durationSec: 55, viewCount: 12000, danmakuCount: 0 };
  const features = headline('一个模型搭出整座城', 28, 0);
  for (const titleText of [
    '这就是为啥整个关卡只占几百兆，模型复用得太妙了',
    '这也正是为什么这套场景能压缩到这么小',
    '我终于明白了为何这里总是下雨！',
    '当别人问我为什么这么擅长做模型',
    '有人问我：“为什么这么省空间？”',
  ]) {
    assert.equal(checkTitleQuestionIntent(titleText).hasQuestionIntent, false, titleText);
    const r = evaluateCover(features, { ...full, titleText });
    assert.ok(r.flags.languageContext, titleText);
    assert.equal(r.flags.score, 0, titleText);
    assert.equal(r.matched, false);
  }
  const split = ['当别人问我', '为什么这么擅长做模型'];
  const reported = {
    ...headline(split.join(' ')),
    lines: split.map(text => ({ text, rect: { height: 28 } })),
  };
  const r = evaluateCover(reported, { ...full, titleText: split.join('') });
  assert.equal(r.flags.languageContext, 'reported');
  assert.equal(r.flags.score, 0);
  assert.equal(r.headlineText, split.join(' '));
  const separate = evaluateCover(headline('为什么这么擅长做模型？'), split.join(''));
  assert.equal(separate.flags.relation, 'reported');
  assert.equal(separate.matched, false);
  assert.equal(describeBiliMosaicEvidence(separate.flags), '间接转述');
  assert.equal(checkCombinedCoverTitleQuestion('到底', '这就是为啥模型能压缩').hasQuestionIntent, false);
  assert.equal(checkTitleQuestionIntent('这究竟是为什么？').hasQuestionIntent, true);
  assert.equal(checkTitleQuestionIntent('这是为何？').hasQuestionIntent, true);
});

test('保留后续独立问句和另一端的独立证据，不用被消解的词或跨端拼接提升强度', () => {
  const first = '这就是为啥雪山这么高。';
  const question = '海水为什么是咸的？';
  const q = checkTitleQuestionIntent(first + question);
  assert.equal(q.questionTrigger, '为什么');
  const r = evaluateCover(headline('海水的味道'), first + question);
  assert.equal(r.flags.hookStrength, 'standard');
  assert.equal(evaluateCover(headline('山风为何停了'), '这么漂亮的云').flags.hookStrength, 'standard');
  assert.equal(evaluateCover(headline('为什么火山总是喷发？'), first).matched, true);
  const p = evaluateCover(headline('身体的警报'), first);
  assert.equal(p.flags.hookType, 'pseudo_science');
  assert.equal(p.matched, true);
  const later = evaluateCover(headline(first + '火山为什么总是喷发？'), '火山喷发');
  assert.equal(later.flags.questionSource, 'cover');
  assert.equal(later.matched, true);
});

test('口语疑问词不单独增强设问，同一句式的强度一致，限制无佐证标题的辅助分', () => {
  for (const word of ['为什么', '为啥', '为何']) {
    const ctx = { titleText: '古桥' + word + '会弯曲？', durationSec: 40, viewCount: 5000, danmakuCount: 0 };
    const r = evaluateCover(headline('周末记录'), ctx);
    assert.equal(r.flags.hookStrength, 'standard');
    assert.ok(r.flags.scoreBreakdown.supportAdjustment < 0);
    assert.equal(r.matched, false);
    const strong = evaluateCover(headline('周末记录'), '古桥' + word + '总是这么建？');
    assert.equal(strong.flags.hookStrength, 'strong');
    assert.equal(strong.matched, true);
  }
});

test('封面提问时区分答复、创作说明、预告和同主题复述，不重复加分', () => {
  const cover = headline('整个城市为什么这么小？');
  for (const title of [
    '整个城市为什么这么小？因为反复使用了同一套模型',
    '整个城市为啥这么小，因为只加载当前街区',
    '这就是为什么整个城市这么小，建筑共用一套贴图',
    '因为整座城市共用同一套贴图',
  ]) {
    const r = evaluateCover(cover, title);
    assert.equal(r.flags.relation, 'answer', title);
    assert.equal(r.flags.scoreBreakdown.echo, 0);
    assert.ok(r.flags.scoreBreakdown.relief < 0);
    assert.equal(r.matched, false);
    const short = evaluateCover(cover, {
      titleText: title, filterLevel: 'full', durationSec: 40, viewCount: 18000, danmakuCount: 1,
    });
    assert.equal(short.matched, false, title);
  }
  const placeholder = evaluateCover(cover, '整个城市为什么这么小？答案就在视频里');
  assert.equal(placeholder.flags.scoreBreakdown.relief, 0);
  assert.equal(placeholder.matched, true);
  const teaser = evaluateCover(cover, '整个城市为什么这么小？真相令人意外');
  assert.equal(teaser.flags.scoreBreakdown.relief, 0);
  assert.equal(teaser.flags.scoreBreakdown.relation, 0);
  assert.equal(teaser.flags.relation, 'echo');
  assert.equal(teaser.matched, true);
  assert.equal(evaluateCover(cover, '因为模型太大，为什么总是加载失败？').flags.relation, '');
  const demo = headline('沙漠里的城市为何这么逼真？');
  assert.equal(evaluateCover(demo, '实机演示，用三种贴图还原沙漠里的城市').flags.relation, 'answer');
  assert.equal(evaluateCover(demo, '实机演示，沙漠里的城市').flags.relation, '');
  assert.equal(evaluateCover(demo, '实机演示，用三种贴图还原海底生物').flags.relation, '');
});

test('短定义复述须有相同主语，跨端溯源反差需要同一主题', () => {
  const short = headline('到底 雾 是什么', 24, 8);
  const ctx = { durationSec: 800, viewCount: 100000, danmakuCount: 800 };
  const echo = evaluateCover(short, { ...ctx, titleText: '雾到底是什么 _ 它会消失吗？' });
  assert.equal(echo.flags.relation, 'echo');
  assert.equal(echo.matched, true);
  assert.equal(evaluateCover(short, '雨到底是什么？').flags.scoreBreakdown.echo, 0);
  const title = '全球都在用的 123.456，最初只是一个实验';
  const history = evaluateCover(headline('123.456 谁定的？界面 123.456.7.8'), title);
  assert.equal(history.flags.relation, 'origin_contrast');
  assert.equal(history.matched, true);
  assert.equal(evaluateCover(headline('987.654 谁定的？'), title).flags.relation, '');
  assert.equal(evaluateCover(headline('12.3456 谁定的？'), title).flags.relation, '');
  assert.equal(evaluateCover(headline('123.456 的历史'), title).flags.score, 0);
});

test('反常识量值对比要同时出现同主题、量值追问和夸张参照，普通事实不激活', () => {
  const title = '整片云层的重量，竟不如一颗豆子？';
  const card = headline('整片云层的重量 35克？ 下方附注', 18, 0);
  const r = evaluateCover(card, title);
  assert.equal(r.flags.relation, 'measurement_contrast');
  assert.equal(r.flags.questionSource, 'combined');
  assert.equal(r.flags.scoreBreakdown.echo, 0);
  assert.equal(r.matched, true);
  assert.equal(evaluateCover(card, { titleText: title, filterLevel: 'light' }).matched, false);
  for (const [cover, t] of [
    ['整片云层的重量 35克', title],
    ['一张邮票的重量 35克？', title],
    ['整片云层的重量 35克？', '整片云层的重量，只有35克？'],
    ['整片云层的重量 35克？', '深度解析' + title],
  ]) assert.equal(evaluateCover(headline(cover), t).flags.score, 0, t);
});

test('蓝绿高对比多行字可通过预筛并按版式计分，空白和单条边缘跳过 OCR', async () => {
  const width = 180, height = 110;
  const image = { width, height, data: new Uint8Array(width * height * 4) };
  const draw = patterned => {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const band = (y >= 10 && y < 34) || (y >= 44 && y < 68);
        const foreground = patterned ? band && x >= 12 && x < 156 && x % 8 < 4 : x >= 90;
        image.data.set(foreground ? [25, 236, 150, 255] : [57, 79, 180, 255], (y * width + x) * 4);
      }
    }
  };
  assert.equal(preFilterCoverStyle(image).passed, false);
  draw(false);
  assert.equal(preFilterCoverStyle(image).passed, false);
  draw(true);
  const lines = ['为什么这里的海水', '总是这么蓝？'].map((text, i) => ({
    text, confidence: 0.95,
    rect: { x0: 12, x1: 156, y0: 10 + i * 34, y1: 34 + i * 34, width: 144, height: 24 },
  }));
  const titleText = lines.map(l => l.text).join('');
  const engine = { recognize: async () => ({ lines, fullText: titleText, totalMs: 1 }) };
  const r = await analyzeCoverRgba(image, engine, { titleText });
  assert.equal(r.stage, 'ocr_verified');
  assert.equal(r.flags.scoreBreakdown.palette, 0);
  assert.ok(r.flags.scoreBreakdown.layout > 0);
  assert.equal(r.matched, true);
  const { classMap } = preFilterCoverStyle(image);
  for (const text of ['0', '计时器']) {
    const noise = [{ ...lines[0], text, confidence: text === '0' ? 0.99 : 0.49 }];
    assert.equal(verifyBoxesTypographyStyle(classMap, width, height, noise).styleScore, 0);
  }
});

test('黑边白字后面的橙色背景不计为第二种字色', () => {
  const width = 180, height = 110;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const stroke = y >= 18 && y < 44 && x >= 18 && x < 162 && x % 12 < 10;
      const fill = stroke && y >= 20 && y < 42 && x % 12 >= 2 && x % 12 < 8;
      const rgb = fill ? [255, 255, 255] : stroke ? [0, 0, 0] : [255, 140, 0];
      data.set(rgb, (y * width + x) * 4);
    }
  }
  const { classMap } = preFilterCoverStyle({ width, height, data });
  const line = { text: '一行白字', rect: { x0: 18, y0: 18, x1: 162, y1: 44, width: 144, height: 26 } };
  const style = verifyBoxesTypographyStyle(classMap, width, height, [line]);
  assert.equal(style.hasWhiteText, true);
  assert.equal(style.hasYellowText, false);
  assert.equal(style.visualTier, 'solo_white_emphasis');
});

test('打包脚本强制执行白名单与随包许可校验，混入额外文件时拒绝构建', async () => {
  const runFile = promisify(execFile);
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const extDir = path.join(repoRoot, 'extension');
  const notices = await readFile(path.join(repoRoot, 'assets', 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  assert.match(notices, /Apache License[\s\S]*Version 2\.0/);
  assert.match(notices, /PaddleOCR/);
  assert.match(notices, /@gutenye\/ocr-models@1\.4\.2/);
  assert.match(notices, /onnxruntime-web@1\.31\.1/);

  const sandbox = await mkdtemp(path.join(tmpdir(), 'bilimosaic-pkg-'));
  try {
    const fakeExt = path.join(sandbox, 'ext');
    // 仅复制轻量非 node_modules 文件以快速测试白名单拦截逻辑
    await cp(extDir, fakeExt, {
      recursive: true,
      filter: src => !src.includes(`${path.sep}node_modules`) && !src.endsWith('.onnx') && !src.endsWith('.wasm'),
    });
    for (const stub of [
      'vendor/LICENSE',
      'vendor/THIRD_PARTY_NOTICES.txt',
      'vendor/models/ch_PP-OCRv4_det_infer.onnx',
      'vendor/models/ch_PP-OCRv4_rec_infer.onnx',
      'vendor/ort/ort-wasm-simd-threaded.wasm',
    ]) {
      await writeFile(path.join(fakeExt, stub), 'stub-content');
    }
    const cleanZip = path.join(sandbox, 'clean.zip');
    await runFile('python3', [path.join(repoRoot, 'tools', 'package_extension.py'), '--ext-dir', fakeExt, '--out-zip', cleanZip]);

    // 注入任意未授权临时文件后，打包必须失败并中止输出
    await writeFile(path.join(fakeExt, 'src', 'accidental_debug.js'), 'console.log(1);');
    const dirtyZip = path.join(sandbox, 'dirty.zip');
    await assert.rejects(
      runFile('python3', [path.join(repoRoot, 'tools', 'package_extension.py'), '--ext-dir', fakeExt, '--out-zip', dirtyZip]),
      /未列入打包白名单/
    );
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('仓库门禁检查版本号、许可哈希一致，并拦截私有路径、追踪链接与错误标签', async () => {
  const runFile = promisify(execFile);
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const script = path.join(repoRoot, 'tools', 'check_repo_hygiene.py');
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'extension', 'manifest.json'), 'utf8'));

  // 当前工作区跟踪文件与正确版本标签必须通过门禁
  await runFile('python3', [script, '--tracked', '--check-tag', `v${manifest.version}`]);

  // 标签版本不一致时必须拒绝
  await assert.rejects(
    runFile('python3', [script, '--tracked', '--check-tag', 'v0.0.1']),
    /不一致/
  );

  // 直接调用 Python 模块函数验证禁入路径与个人追踪参数链接拦截
  const sandbox = await mkdtemp(path.join(tmpdir(), 'bilimosaic-hygiene-'));
  try {
    const syntheticDirtyUrl = 'https://www.bilibili.com/video/BV1uhTF6qEpA?' + 'vd_source=123456';
    await writeFile(
      path.join(sandbox, 'bad.md'),
      `测试链接 ${syntheticDirtyUrl}\n`
    );
    const pyCheck = `
import sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'tools'))})
import check_repo_hygiene as h
errs = h.check_paths_and_contents(Path(${JSON.stringify(sandbox)}), [
    "assets/samples/samples.json",
    "docs/local/now.md",
    "tmp/builds/a.zip",
    "bad.md",
])
assert len(errs) == 4, errs
print("HYGIENE_UNIT_OK")
`;
    const { stdout } = await runFile('python3', ['-c', pyCheck]);
    assert.match(stdout, /HYGIENE_UNIT_OK/);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});
