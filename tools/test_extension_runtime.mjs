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
  checkCombinedCoverTitleQuestion, checkTitleQuestionIntent, evaluateCover,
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
      stage: 'ocr_verified', ocrText: '为什么测试', metrics: { totalMs: 1 },
      lines: [{ text: '为什么测试', rect: { height: 32 } }],
      style: {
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
  const summary = () => message('GET_CACHE_SUMMARY');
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
  assert.deepEqual(storage.coverAnalysisCacheV1_7_0, []);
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
  assert.doesNotMatch(JSON.stringify(storage.coverAnalysisCacheV1_7_0), /boxSummaries/);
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
      styleScore: 50,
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

test('打包脚本强制执行白名单与随包许可校验，混入额外文件时拒绝构建', async () => {
  const runFile = promisify(execFile);
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const extDir = path.join(repoRoot, 'extension');
  const notices = await readFile(path.join(repoRoot, 'assets', 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  assert.match(notices, /Apache License[\s\S]*Version 2\.0/);
  assert.match(notices, /PaddleOCR/);
  assert.match(notices, /@gutenye\/ocr-models@1\.4\.2/);
  assert.match(notices, /onnxruntime-web@1\.31\.1/);

  const sandbox = await mkdtemp(path.join(tmpdir(), 'bilimask-pkg-'));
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
  const sandbox = await mkdtemp(path.join(tmpdir(), 'bilimask-hygiene-'));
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
