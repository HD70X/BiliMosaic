// 内容脚本、后台和离屏文档共用。仅接受目标 CDN 的公开封面，统一尺寸并去掉查询参数。
globalThis.normalizeBiliCoverUrl = function normalizeBiliCoverUrl(raw) {
  if (typeof raw !== 'string') return '';
  const candidate = raw.trim().split(/\s+/, 1)[0];
  let url;
  try {
    url = new URL(candidate.startsWith('//') ? 'https:' + candidate : candidate);
  } catch {
    return '';
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username || url.password || url.port ||
    !url.hostname.endsWith('.hdslb.com') ||
    !url.pathname.startsWith('/bfs/')
  ) return '';
  const path = url.pathname.split('@', 1)[0];
  if (path.endsWith('/')) return '';
  return `https://${url.hostname}${path}@480w_270h_1c.jpg`;
};
