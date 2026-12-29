const THEME_CACHE_KEY = 'bilimask_theme_pref';
const systemDarkMql = window.matchMedia('(prefers-color-scheme: dark)');
let currentThemeMode = localStorage.getItem(THEME_CACHE_KEY) || 'system';

function applyThemeMode(mode) {
  const validMode = mode === 'light' || mode === 'dark' ? mode : 'system';
  currentThemeMode = validMode;
  try {
    localStorage.setItem(THEME_CACHE_KEY, validMode);
  } catch (_err) {
    // ignore
  }
  const resolved =
    validMode === 'system' ? (systemDarkMql.matches ? 'dark' : 'light') : validMode;
  document.documentElement.dataset.theme = resolved;

  const buttons = document.querySelectorAll('.theme-btn[data-theme-mode]');
  for (const btn of buttons) {
    const isSelected = btn.dataset.themeMode === validMode;
    btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');
  }
}

// 首屏同步应用缓存主题，消除闪烁
applyThemeMode(currentThemeMode);

systemDarkMql.addEventListener('change', () => {
  if (currentThemeMode === 'system') {
    applyThemeMode('system');
  }
});

const themeSwitcher = document.getElementById('theme-switcher');
const toggleEnabled = document.getElementById('toggle-enabled');
const toggleDebug = document.getElementById('toggle-debug');
const statusPill = document.getElementById('status-pill');

const btnResetTrigger = document.getElementById('btn-reset-trigger');
const resetConfirmBar = document.getElementById('reset-confirm');
const btnClearCacheOnly = document.getElementById('btn-clear-cache-only');
const btnClearAll = document.getElementById('btn-clear-all');
const btnResetCancel = document.getElementById('btn-reset-cancel');

const statScanned = document.getElementById('stat-scanned');
const statMatched = document.getElementById('stat-matched');
const statRate = document.getElementById('stat-rate');
const statDebugScanned = document.getElementById('stat-debug-scanned');
const statPrefilter = document.getElementById('stat-prefilter');
const statOcr = document.getElementById('stat-ocr');
const statDebugMatched = document.getElementById('stat-debug-matched');

const debugActivePill = document.getElementById('debug-active-pill');
const cacheCountLabel = document.getElementById('cache-count-label');
const recentList = document.getElementById('recent-list');
const exemptCountLabel = document.getElementById('exempt-count-label');
const exemptEmpty = document.getElementById('exempt-empty');
const exemptList = document.getElementById('exempt-list');

let resetConfirmTimer = null;

// 防止点击 ? 悬停说明按钮时误触外层 <summary> 折叠或 <label>
document.addEventListener('click', (e) => {
  if (e.target.closest('.help-trigger')) {
    e.preventDefault();
    e.stopPropagation();
  }
});

function setResetConfirmOpen(isOpen) {
  if (resetConfirmTimer) {
    clearTimeout(resetConfirmTimer);
    resetConfirmTimer = null;
  }
  btnResetTrigger.hidden = isOpen;
  resetConfirmBar.hidden = !isOpen;
  if (isOpen) {
    resetConfirmTimer = setTimeout(() => {
      btnResetTrigger.hidden = false;
      resetConfirmBar.hidden = true;
    }, 6000);
  }
}

function flashResetFeedback(text) {
  setResetConfirmOpen(false);
  btnResetTrigger.textContent = text;
  setTimeout(() => {
    btnResetTrigger.textContent = '重置数据';
  }, 1400);
}

function formatRate(matched, scanned) {
  if (!scanned || scanned <= 0) return '0%';
  const pct = (matched / scanned) * 100;
  return pct >= 10 || Number.isInteger(pct) ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`;
}

function buildCriteriaTagsHtml(fl = {}) {
  const hasWhite = Boolean(fl.hasWhiteText);
  const hasYellow = Boolean(fl.hasYellowText);
  const hasRed = Boolean(fl.hasRedText);
  const hasStroke = Boolean(fl.hasBlackStroke || fl.hasRedStroke);
  const strokeLabel =
    fl.hasRedStroke && fl.hasBlackStroke
      ? '双描边'
      : fl.hasRedStroke
      ? '红边'
      : fl.hasBlackStroke
      ? '黑边'
      : '描边';
  const hasQuestion = Boolean(fl.hasQuestionIntent ?? fl.endsWithQuestion);
  const hookLabel = !hasQuestion
    ? fl.hookType === 'controversy_topic'
      ? '争议点'
      : '句式'
    : fl.hookType === 'pseudo_science'
    ? '科普体'
    : fl.questionSource === 'title'
    ? '标题问'
    : fl.questionSource === 'combined'
    ? '组合问'
    : '封面问';

  const defs = [
    { label: '白字', active: hasWhite, kind: 'white' },
    { label: '黄字', active: hasYellow, kind: 'yellow' },
    { label: '红字', active: hasRed, kind: 'red' },
    { label: strokeLabel, active: hasStroke, kind: 'stroke' },
    { label: hookLabel, active: hasQuestion, kind: 'hook' },
  ];

  return defs
    .map(
      (d) =>
        `<span class="criteria-tag ${
          d.active ? `criteria-tag--${d.kind}` : 'criteria-tag--inactive'
        }">${escapeHtml(d.label)}</span>`
    )
    .join('');
}

async function refreshPopup() {
  const {
    settings = { enabled: true, debugBadge: false, theme: 'system' },
    stats = { scanned: 0, prefilterSkipped: 0, ocrEvaluated: 0, matched: 0 },
    exemptUids = {},
    exemptBvids = {},
  } = await chrome.storage.local.get(['settings', 'stats', 'exemptUids', 'exemptBvids']);

  applyThemeMode(settings.theme || 'system');

  const isEnabled = Boolean(settings.enabled);
  const isDebugOn = Boolean(settings.debugBadge);
  toggleEnabled.checked = isEnabled;
  toggleDebug.checked = isDebugOn;
  debugActivePill.hidden = !isDebugOn;

  document.body.classList.toggle('is-paused', !isEnabled);
  statusPill.textContent = isEnabled ? '已启用' : isDebugOn ? '仅调试' : '已暂停';
  statusPill.classList.toggle('status-pill--paused', !isEnabled);

  const scannedNum = Number(stats.scanned || 0);
  const matchedNum = Number(stats.matched || 0);
  const scannedStr = String(scannedNum);
  const matchedStr = String(matchedNum);

  statScanned.textContent = scannedStr;
  statMatched.textContent = matchedStr;
  statRate.textContent = formatRate(matchedNum, scannedNum);

  statDebugScanned.textContent = scannedStr;
  statPrefilter.textContent = String(stats.prefilterSkipped || 0);
  statOcr.textContent = String(stats.ocrEvaluated || 0);
  statDebugMatched.textContent = matchedStr;

  renderExemptList(exemptUids, exemptBvids);

  try {
    const summary = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'GET_CACHE_SUMMARY',
    });
    if (summary?.ok) {
      cacheCountLabel.textContent = `缓存 ${summary.cacheSize} 条`;
      renderTransferReport(summary.lastIssue);
      renderRecentList(summary.recent || []);
    }
  } catch (_err) {
    // ignore
  }
}

function renderTransferReport(issue) {
  const report = document.getElementById('transfer-report');
  report.hidden = !issue;
  if (!issue) return;
  const source = issue.via === 'worker' ? '备用下载' : '离屏下载';
  const cause = {
    headers_timeout: '等待响应超时',
    body_timeout: '读取图片超时',
    network: '网络错误',
    job_timeout: '后台识别响应超时',
  }[issue.code] || (issue.status ? `HTTP ${issue.status}` : '识别失败');
  const time = new Date(issue.at).toLocaleTimeString();
  const elapsed = issue.downloadMs == null ? '' : `（${issue.downloadMs}ms）`;
  const result = issue.recovered ? '，随后备用下载成功' : '';
  report.textContent = `上次异常 ${time} · ${source} · ${cause}${elapsed}${result}`;
}

function renderRecentList(items) {
  if (!items.length) {
    recentList.innerHTML = `<li class="empty-tip">打开 B 站首页或搜索结果页即可开始本地识别</li>`;
    return;
  }
  recentList.innerHTML = items
    .map((item) => {
      const fl = item.flags || {};
      const hasOcrText = Boolean(item.ocrText);
      const ocr = hasOcrText
        ? item.ocrText
        : item.stage === 'prefilter_skipped'
        ? '配色预筛快速放行'
        : '未检出封面文字';
      return `
        <li class="recent-item ${item.matched ? 'recent-item--hit' : ''}">
          <div class="recent-top">
            <span class="recent-id-group">
              <span class="recent-bvid">${escapeHtml(item.key)}</span>
              ${item.matched ? '<span class="hit-pill">规则命中</span>' : ''}
            </span>
            <span>${Math.round(item.totalMs || 0)}ms</span>
          </div>
          <div class="criteria-tags">
            ${buildCriteriaTagsHtml(fl)}
          </div>
          <div class="recent-ocr ${hasOcrText ? '' : 'recent-ocr--muted'}" title="${escapeHtml(ocr)}">${escapeHtml(ocr)}</div>
        </li>
      `;
    })
    .join('');
}

function renderExemptList(exemptUids, exemptBvids) {
  const entries = [
    ...Object.entries(exemptUids).map(([uid, meta]) => ({
      kind: 'uid',
      badge: 'UP主',
      id: uid,
      name: meta?.name || uid,
    })),
    ...Object.entries(exemptBvids).map(([bvid, meta]) => ({
      kind: 'bvid',
      badge: '视频',
      id: bvid,
      name: meta?.title || bvid,
    })),
  ];

  exemptCountLabel.textContent = `${entries.length} 项`;
  if (!entries.length) {
    exemptEmpty.hidden = false;
    exemptList.hidden = true;
    exemptList.innerHTML = '';
    return;
  }

  exemptEmpty.hidden = true;
  exemptList.hidden = false;
  exemptList.innerHTML = entries
    .map(
      (e) => `
      <li class="exempt-item">
        <span class="exempt-item-main" title="${escapeHtml(`${e.badge}: ${e.name}`)}">
          <span class="exempt-kind exempt-kind--${e.kind}">${escapeHtml(e.badge)}</span>
          <span class="exempt-name">${escapeHtml(e.name)}</span>
        </span>
        <button type="button" class="link-btn" data-kind="${e.kind}" data-id="${escapeHtml(e.id)}">移除</button>
      </li>
    `
    )
    .join('');
}

themeSwitcher.addEventListener('click', async (e) => {
  const btn = e.target.closest('.theme-btn[data-theme-mode]');
  if (!btn) return;
  const nextTheme = btn.dataset.themeMode;
  applyThemeMode(nextTheme);
  const { settings = {} } = await chrome.storage.local.get(['settings']);
  await chrome.storage.local.set({
    settings: { ...settings, theme: nextTheme },
  });
});

toggleEnabled.addEventListener('change', async () => {
  const { settings = {} } = await chrome.storage.local.get(['settings']);
  await chrome.storage.local.set({
    settings: { ...settings, enabled: toggleEnabled.checked },
  });
});

toggleDebug.addEventListener('change', async () => {
  const { settings = {} } = await chrome.storage.local.get(['settings']);
  await chrome.storage.local.set({
    settings: { ...settings, debugBadge: toggleDebug.checked },
  });
});

btnResetTrigger.addEventListener('click', () => {
  setResetConfirmOpen(true);
});

btnResetCancel.addEventListener('click', () => {
  setResetConfirmOpen(false);
});

async function resetAnalysis(keepStats) {
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'background', type: 'CLEAR_CACHE', payload: { keepStats },
    });
    flashResetFeedback(response?.ok ? (keepStats ? '缓存已清' : '已重置') : '重置失败');
  } catch {
    flashResetFeedback('重置失败');
  }
  await refreshPopup();
}

btnClearCacheOnly.addEventListener('click', () => resetAnalysis(true));
btnClearAll.addEventListener('click', () => resetAnalysis(false));

exemptList.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-kind]');
  if (!btn) return;
  const { kind, id } = btn.dataset;
  if (kind === 'uid') {
    const { exemptUids = {} } = await chrome.storage.local.get(['exemptUids']);
    delete exemptUids[id];
    await chrome.storage.local.set({ exemptUids });
  } else if (kind === 'bvid') {
    const { exemptBvids = {} } = await chrome.storage.local.get(['exemptBvids']);
    delete exemptBvids[id];
    await chrome.storage.local.set({ exemptBvids });
  }
  await refreshPopup();
});

chrome.storage.onChanged.addListener(() => {
  refreshPopup();
});

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

refreshPopup();
