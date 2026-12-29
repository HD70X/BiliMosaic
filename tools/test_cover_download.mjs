// 使用 Node 内置模拟时钟和合成响应，不访问网络或个人浏览器配置。
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { downloadCover, encodeCover, decodeCover } from '../extension/src/core/cover_download.js';
import { CoverQueue } from '../extension/src/core/cover_queue.js';

const cover = (id, host = 'i0') => ({
  coverUrl: `https://${host}.hdslb.com/bfs/test/${id}.jpg@480w_270h_1c.jpg`,
});
const fakeTime = t => t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1800000000000 });
const stall = signal => new Promise((_, reject) =>
  signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
const errorWith = fields => Object.assign(new Error('模拟故障'), fields);

test('两条路径下载同一规范地址，不带凭据和来源，备用下载避开缓存并无损转发', async t => {
  const bytes = new Uint8Array([255, 216, 0, 1, 2, 253, 255, 217]);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options]);
    return new Response(bytes);
  });
  const signal = new AbortController().signal;
  for (const retry of [false, true]) {
    const { blob } = await downloadCover(cover(0).coverUrl, signal, retry);
    const restored = decodeCover(await encodeCover(blob));
    assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), bytes);
  }
  await assert.rejects(downloadCover('https://example.org/bfs/test/1.jpg', signal), /地址无效/);
  assert.deepEqual(calls.map(([, o]) => o.cache), ['default', 'no-store']);
  for (const [url, options] of calls) {
    assert.equal(url, cover(0).coverUrl);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
  }
});

test('分开报告响应超时、读图超时、网络断开和主动取消', async t => {
  fakeTime(t);
  let mode;
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    if (mode === 'body') return { ok: true, headers: new Headers(), blob: () => stall(signal) };
    if (mode === 'network') throw new TypeError('Failed to fetch');
    return stall(signal);
  });
  const action = (controller, opts = false) => downloadCover(cover(1).coverUrl, controller.signal, opts);
  for (const [stage, opts, code, ms] of [
    ['headers', false, 'headers_timeout', 4000],
    ['headers', { cold: true }, 'headers_timeout', 10000],
    ['body', true, 'body_timeout', 6000],
  ]) {
    mode = stage;
    const check = assert.rejects(action(new AbortController(), opts), { code, downloadMs: ms });
    await nextTurn();
    t.mock.timers.tick(ms);
    await check;
  }
  mode = 'network';
  await assert.rejects(action(new AbortController()), { code: 'network' });
  mode = 'headers';
  const controller = new AbortController();
  const reset = action(controller);
  controller.abort(errorWith({ code: 'cancelled' }));
  await assert.rejects(reset, { code: 'cancelled' });
});

test('首次传输错误后，同主机只用一个备用请求探测，其他主机可并行，成功后恢复', async t => {
  fakeTime(t);
  const calls = [];
  let release;
  const queue = new CoverQueue(async job => {
    calls.push([job.coverUrl, job.useWorker]);
    if (calls.length === 1) throw errorWith({ code: 'headers_timeout' });
    if (job.probe) await new Promise(resolve => { release = resolve; });
    return { features: {} };
  });
  await assert.rejects(queue.submit(cover(0)), e =>
    e.retryAt >= Date.now() + 1000 && e.retryAt < Date.now() + 1500);
  const start = queue.submit(cover(1));
  const blocked = queue.submit(cover(2));
  const other = await queue.submit(cover(3, 'i1'));
  assert.equal(other.via, 'offscreen');
  assert.deepEqual(calls.map(([, via]) => via), [false, true, false]);
  release();
  assert.equal((await start).via, 'worker');
  assert.equal((await blocked).via, 'worker');
  t.mock.timers.tick(60001);
  assert.equal((await queue.submit(cover(4))).via, 'offscreen');
});

test('两条路径均无响应时，冷主机仅启动 1 个离屏探路和 1 个备用探测，冷却后单张试探恢复', async t => {
  fakeTime(t);
  const calls = [];
  let online = false;
  const queue = new CoverQueue(async job => {
    calls.push(job);
    if (!online) throw errorWith({ code: 'network' });
    return { features: {} };
  });
  const batch = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => queue.submit(cover(i))));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(c => [c.useWorker, c.cold, c.probe]), [
    [false, true, false],
    [true, false, true],
  ]);
  assert.equal(batch.filter(b => b.reason.code === 'cooldown').length, 18);
  const last = batch.at(-1).reason;
  assert.equal(last.hostPaused, true);
  assert.equal(last.recoverAt, Date.now() + 15000);
  await assert.rejects(queue.submit(cover(25)), { code: 'cooldown' });
  assert.equal(calls.length, 2);
  t.mock.timers.tick(15000);
  online = true;
  const recovered = await Promise.all([queue.submit(cover(26)), queue.submit(cover(27))]);
  assert.deepEqual(calls.slice(2).map(c => c.probe), [true, false]);
  assert.ok(recovered.every(r => r.via === 'worker'));
});

test('新主机首张单连接冷探路打通后放开并发，视口外排队任务可无副作用取消', async () => {
  let maxConcurrent = 0;
  let running = 0;
  let releaseProbe;
  const seen = [];
  const queue = new CoverQueue(async job => {
    running++;
    maxConcurrent = Math.max(maxConcurrent, running);
    seen.push([job.coverUrl.split('/').pop().split('.')[0], job.cold]);
    try {
      if (job.cold) await new Promise(resolve => { releaseProbe = resolve; });
      else await Promise.resolve();
      return { features: {} };
    } finally {
      running--;
    }
  });
  const p0 = queue.submit(cover(0));
  const p1 = queue.submit(cover(1));
  const p2 = queue.submit(cover(2));
  const pCancel = queue.submit(cover(99));
  // 冷探路未返回前，同主机仅启动第 0 张；排队中的第 99 张滑出视口后可直接取消。
  assert.equal(running, 1);
  assert.equal(queue.cancelPending(cover(99).coverUrl), true);
  await assert.rejects(pCancel, { code: 'cancelled' });
  assert.equal(queue.failures.has(cover(99).coverUrl), false);
  releaseProbe();
  await Promise.all([p0, p1, p2]);
  assert.deepEqual(seen, [['0', true], ['1', false], ['2', false]]);
  assert.ok(maxConcurrent >= 2);
});

test('429 和 503 尊重秒数或日期形式的 Retry-After，同主机排队请求也必须等待', async t => {
  fakeTime(t);
  let response;
  const mock = t.mock.method(globalThis, 'fetch', async () => response);
  for (const [status, value, ms] of [[429, '40', 40000], [503, new Date(Date.now() + 60000).toUTCString(), 60000], [429, 'invalid', 30000]]) {
    response = new Response(null, { status, headers: { 'Retry-After': value } });
    const queue = new CoverQueue((job, signal) => downloadCover(job.coverUrl, signal));
    const now = Date.now();
    await assert.rejects(queue.submit(cover(1)), err =>
      err.status === status && err.retryAt >= now + ms && err.retryAt < now + ms + 500);
    await assert.rejects(queue.submit(cover(2)), { code: 'cooldown', recoverAt: now + ms });
  }
  assert.equal(mock.mock.callCount(), 3);
});

test('408 和 5xx 只自动重试一次，403、404、412 和解码错误不重试', async t => {
  fakeTime(t);
  for (const status of [408, 500, 502, 503, 403, 404, 412, undefined]) {
    let calls = 0;
    const queue = new CoverQueue(async () => {
      calls++;
      throw errorWith({ status });
    });
    const transient = status === 408 || status >= 500;
    await assert.rejects(queue.submit(cover(1)), err => transient
      ? err.retryAt >= Date.now() + 2000 && err.retryAt < Date.now() + 2500
      : err.retryAt === 0);
    await assert.rejects(queue.submit(cover(1)));
    assert.equal(calls, 1);
    t.mock.timers.tick(2500);
    await assert.rejects(queue.submit(cover(1)), { retryAt: 0 });
    assert.equal(calls, transient ? 2 : 1);
  }
});

test('排队和未回复各有上限，旧任务不阻塞后续请求', async t => {
  fakeTime(t);
  let started = 0;
  const queue = new CoverQueue(async () => {
    if (++started === 1) return { features: {} };
    if (started <= 7) await new Promise(() => {});
    return { features: {} };
  });
  // 先跑通 1 张使主机进入热连接并发态，随后占满 6 个并发槽位，第 7 张进入排队。
  await queue.submit(cover(99));
  const running = Array.from({ length: 6 }, (_, i) =>
    assert.rejects(queue.submit(cover(i)), { code: 'job_timeout' }));
  const waiting = assert.rejects(queue.submit(cover(6)), { code: 'queue_timeout', waitMs: 15000 });
  t.mock.timers.tick(15000);
  await waiting;
  assert.equal(started, 7);
  t.mock.timers.tick(5000);
  await Promise.all(running);
  await queue.submit(cover(7));
  assert.equal(started, 8);
});

test('重置取消活动与待处理任务，不能污染下一轮的路径和冷却记录', async () => {
  const queue = new CoverQueue((_job, signal) => stall(signal));
  const promises = Array.from({ length: 6 }, (_, i) =>
    assert.rejects(queue.submit(cover(i)), { code: 'cancelled' }));
  queue.reset();
  await Promise.all(promises);
  assert.equal(queue.failures.size, 0);
  assert.equal(queue.hosts.size, 0);
  assert.equal(queue.pending.length, 0);
  assert.equal(queue.active.size, 0);
});
