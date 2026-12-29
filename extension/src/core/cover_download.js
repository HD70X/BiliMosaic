// 两条下载路径共用地址校验和请求策略。仅在扩展上下文执行，不借用网页或登录态。
import './cover_url.js';

const MAX_BYTES = 1024 * 1024; // 480×270 缩略图，限制跨上下文转发的消息大小。
const COLD_TIMEOUT_MS = 10000;
const RETRY_TIMEOUT_MS = 6000;
const WARM_TIMEOUT_MS = 4000;

function retryAfter(value) {
  if (!value) return 0;
  const at = /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value);
  return at > Date.now() && Number.isFinite(new Date(at).getTime()) ? at : 0;
}

export async function downloadCover(coverUrl, signal, options = false) {
  const { retry = false, cold = false } = typeof options === 'boolean'
    ? { retry: options, cold: false }
    : (options || {});
  if (!coverUrl || normalizeBiliCoverUrl(coverUrl) !== coverUrl) {
    throw new Error('封面地址无效');
  }
  signal.throwIfAborted();
  const start = Date.now();
  const request = new AbortController();
  const cancel = () => request.abort();
  signal.addEventListener('abort', cancel, { once: true });
  const timeoutMs = cold ? COLD_TIMEOUT_MS : retry ? RETRY_TIMEOUT_MS : WARM_TIMEOUT_MS;
  const timer = setTimeout(cancel, timeoutMs);
  let stage = '响应';
  try {
    const response = await fetch(coverUrl, {
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      cache: retry ? 'no-store' : 'default', signal: request.signal,
    });
    if (!response.ok) {
      const status = response.status;
      const retryAt = [429, 503].includes(status) ? retryAfter(response.headers.get('Retry-After')) : 0;
      response.body?.cancel().catch(() => {});
      throw Object.assign(new Error(`封面 HTTP ${status}`), {
        code: 'http', status, retryAfter: retryAt,
      });
    }
    stage = '读取';
    if (Number(response.headers.get('Content-Length')) > MAX_BYTES) {
      response.body?.cancel().catch(() => {});
      throw new Error('封面文件过大');
    }
    const blob = await response.blob();
    if (blob.size > MAX_BYTES) throw new Error('封面文件过大');
    return { blob, downloadMs: Date.now() - start };
  } catch (err) {
    if (signal.aborted) throw signal.reason;
    const downloadMs = Date.now() - start;
    if (request.signal.aborted) {
      throw Object.assign(new Error(`封面${stage}超时`), {
        code: stage === '响应' ? 'headers_timeout' : 'body_timeout', downloadMs,
      });
    }
    if (err instanceof TypeError) {
      throw Object.assign(new Error(`封面${stage}时网络出错`), { code: 'network', downloadMs });
    }
    throw Object.assign(err, { downloadMs });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

// MV3 消息按 JSON 传递。仅备用路径需要转发图片，数据不写入 storage。
export async function encodeCover(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.toBase64) return bytes.toBase64();
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export function decodeCover(encoded) {
  const bytes = Uint8Array.fromBase64
    ? Uint8Array.fromBase64(encoded)
    : Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  return new Blob([bytes], { type: 'image/jpeg' });
}
