// 统一调度离屏下载、备用下载与等待 OCR 的任务：新主机先做单连接冷探路，建连后允许下载与推理重叠执行。
const MAX_ACTIVE = 6;
const MAX_WAIT_MS = 15000;
const MAX_JOB_MS = 20000;
const TRANSPORT_ERRORS = new Set(['headers_timeout', 'body_timeout', 'network']);

function cancelled(message = '识别已重置') {
  return Object.assign(new Error(message), { code: 'cancelled' });
}

export class CoverQueue {
  constructor(run, onChange = () => {}) {
    this.run = run;
    this.onChange = onChange;
    this.active = new Set();
    this.pending = [];
    this.hosts = new Map();
    this.failures = new Map();
  }

  // 后台休眠时只保留主机级冷却和最近一次故障分类，不保存路径或封面。
  snapshot() {
    const now = Date.now();
    const hosts = [];
    for (const [host, state] of this.hosts) {
      const { until, workerUntil, needsProbe } = state;
      if (until > now || workerUntil > now) hosts.push([host, { until, workerUntil, needsProbe }]);
    }
    return { hosts, lastIssue: this.lastIssue };
  }

  restore(data) {
    if (!data) return;
    this.hosts = new Map(data.hosts);
    this.lastIssue = data.lastIssue;
  }

  reset() {
    this.failures.clear();
    this.hosts.clear();
    this.lastIssue = undefined;
    for (const job of this.pending.splice(0)) {
      clearTimeout(job.timer);
      job.reject(cancelled());
    }
    for (const job of this.active) job.controller.abort(cancelled());
  }

  cancelPending(coverUrl) {
    let removed = false;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.pending[i].coverUrl === coverUrl) {
        const [job] = this.pending.splice(i, 1);
        clearTimeout(job.timer);
        job.reject(cancelled('视口外排队已取消'));
        removed = true;
      }
    }
    return removed;
  }

  submit(payload) {
    const { coverUrl } = payload;
    const failure = this.failures.get(coverUrl);
    if (failure?.until > Date.now()) return Promise.reject(failure.error);
    const host = new URL(coverUrl).hostname;
    return new Promise((resolve, reject) => {
      const job = {
        ...payload, host, resolve, reject, queuedAt: Date.now(),
        retry: Boolean(payload.retry ||
          (failure?.error.retryAt && Date.now() - failure.until < 30000)),
      };
      job.timer = setTimeout(() => {
        const index = this.pending.indexOf(job);
        if (index < 0) return;
        this.pending.splice(index, 1);
        reject(Object.assign(new Error('封面排队超时'), {
          code: 'queue_timeout', waitMs: Date.now() - job.queuedAt,
          retryAt: job.retry ? 0 : Date.now() + 1000 + Math.floor(Math.random() * 500),
          recoverAt: Date.now() + 15000,
        }));
      }, MAX_WAIT_MS);
      this.pending.push(job);
      this.pump();
    });
  }

  pump() {
    while (this.active.size < MAX_ACTIVE) {
      // 冷启动新主机与传输故障后的备用路径均先单连接探路，其他主机仍可并行。
      const index = this.pending.findIndex(job => !this.hosts.get(job.host)?.probing);
      if (index === -1) return;
      const [job] = this.pending.splice(index, 1);
      clearTimeout(job.timer);
      const state = this.hosts.get(job.host) || {};
      if (state.until > Date.now()) {
        job.reject(Object.assign(new Error('封面服务冷却中'), {
          code: 'cooldown', hostPaused: true, recoverAt: state.until,
          retryAt: state.until + Math.floor(Math.random() * 500),
        }));
        continue;
      }
      job.useWorker = state.workerUntil > Date.now();
      job.probe = Boolean(job.useWorker && state.needsProbe);
      job.cold = Boolean(!job.useWorker && !state.warm);
      const serialProbe = job.probe || job.cold;
      if (serialProbe) {
        state.probing = true;
        this.hosts.set(job.host, state);
      }
      job.controller = new AbortController();
      this.active.add(job);
      this.execute(job, state).then(
        result => {
          if (serialProbe) state.probing = false;
          this.active.delete(job);
          this.pump();
          job.resolve(result);
        },
        error => {
          if (serialProbe) state.probing = false;
          this.active.delete(job);
          this.pump();
          job.reject(error);
        }
      );
    }
  }

  async execute(job, state) {
    const { coverUrl, host, retry, useWorker, controller } = job;
    const waitMs = Date.now() - job.queuedAt;
    const timer = setTimeout(() => {
      controller.abort(Object.assign(new Error('后台识别响应超时'), { code: 'job_timeout' }));
    }, MAX_JOB_MS);
    const signal = controller.signal;
    const interrupted = new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    try {
      const result = await Promise.race([this.run(job, signal), interrupted]);
      signal.throwIfAborted();
      this.failures.delete(coverUrl);
      state.warm = true;
      this.hosts.set(host, state);
      if (this.hosts.size > 128) this.hosts.delete(this.hosts.keys().next().value);
      if (job.probe) {
        state.needsProbe = false;
        if (this.lastIssue?.host === host) this.lastIssue = { ...this.lastIssue, recovered: true };
        this.onChange(this.snapshot());
      }
      return { ...result, waitMs, via: useWorker ? 'worker' : 'offscreen' };
    } catch (error) {
      if (signal.reason?.code === 'cancelled') throw signal.reason;
      if (error.code === 'cancelled') throw error;
      const now = Date.now();
      const transport = TRANSPORT_ERRORS.has(error.code);
      const { status } = error;
      const temporary = transport || status === 408 || status === 429 || status >= 500;
      // 读取最新状态，避免同批的旧回复覆盖已启动的探测或限流期限。
      const health = this.hosts.get(host) || state;
      if (error.code === 'http') health.warm = true;
      if (transport) {
        health.warm = false;
        health.workerUntil = now + 60000;
        health.needsProbe = true;
        if (job.probe) health.until = Math.max(health.until || 0, now + 15000);
      } else if (job.probe) {
        health.needsProbe = false;
      }
      if (status === 429 || error.retryAfter) {
        health.until = Math.max(health.until || 0, error.retryAfter || now + 30000);
      }
      this.hosts.set(host, health);
      if (this.hosts.size > 128) this.hosts.delete(this.hosts.keys().next().value);
      if (temporary || job.probe || error.code === 'job_timeout') {
        this.lastIssue = {
          host, at: now, via: useWorker ? 'worker' : 'offscreen',
          code: error.code, status, downloadMs: error.downloadMs,
        };
        this.onChange(this.snapshot());
      }

      const delay = transport ? 1000 : 2000;
      const retryAt = temporary && !retry
        ? Math.max(now + delay, health.until || 0) + Math.floor(Math.random() * 500)
        : 0;
      const resumable = temporary || error.code === 'job_timeout';
      const until = retryAt || Math.max(health.until || 0, now + (resumable ? 30000 : 300000));
      Object.assign(error, {
        waitMs, via: useWorker ? 'worker' : 'offscreen', retryAt, hostPaused: health.until > now,
        recoverAt: resumable ? until : 0,
      });
      this.failures.set(coverUrl, { error, until });
      if (this.failures.size > 1200) this.failures.delete(this.failures.keys().next().value);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
