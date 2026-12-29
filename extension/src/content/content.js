/**
 * BiliMask — 首页推荐与搜索结果列表页 Content Script
 * 负责监听视频卡片渲染（含无限滚动懒加载与首页“换一换”节点复用）、触发后台离屏封面识别、渲染可逆马赛克与调试角标。
 */

(function initBiliCoverContentScript() {
  const S = window.BiliCoverSelectors;
  if (!S) return;

  let settings = { enabled: true, debugBadge: false };
  let exemptUids = {};
  let exemptBvids = {};

  // 记录每张卡片最新的识别结果，便于切换开关/白名单时即时刷新 UI 无需重跑推理
  const cardStateMap = new WeakMap();
  const trackedCards = new Set();

  let intersectionObserver = null;
  const nearCards = new Set();
  const dirtyCards = new Set();
  const OWN_UI = '.blibli-cf-shield, .blibli-cf-revealed-actions, .blibli-cf-refold-pill, .blibli-cf-debug-badge';
  let frame = 0;
  let generation = 0;
  let pageUrl = '';

  async function loadUserState() {
    const stored = await chrome.storage.local.get(['settings', 'exemptUids', 'exemptBvids', 'analysisEpoch']);
    generation = stored.analysisEpoch || 0;
    if (stored.settings) settings = { ...settings, ...stored.settings };
    if (stored.exemptUids) exemptUids = stored.exemptUids;
    if (stored.exemptBvids) exemptBvids = stored.exemptBvids;
  }

  function isCardExempt(info) {
    if (!info) return true;
    if (info.bvid && exemptBvids[info.bvid]) return true;
    if (info.upUid && exemptUids[info.upUid]) return true;
    return false;
  }

  function clearCardUi(cardEl) {
    cardEl.classList.remove('blibli-cf-masked', 'blibli-cf-revealed');
    for (const el of cardEl.querySelectorAll(OWN_UI)) {
      el.remove();
    }
    for (const el of cardEl.querySelectorAll('.blibli-cf-title-target, .blibli-cf-cover-host')) {
      el.classList.remove('blibli-cf-title-target', 'blibli-cf-cover-host');
    }
  }

  function cancelPendingRequest(state) {
    if (state?.status === 'pending' && state.requestId && state.info?.coverUrl) {
      chrome.runtime.sendMessage({
        target: 'background',
        type: 'CANCEL_ANALYZE',
        payload: { coverUrl: state.info.coverUrl, requestId: state.requestId },
      }).catch(() => {});
    }
  }

  function discardCard(card) {
    const state = cardStateMap.get(card);
    if (state) {
      cancelPendingRequest(state);
      clearTimeout(state.retryTimer);
      clearTimeout(state.replyTimer);
      cardStateMap.delete(card);
      clearCardUi(card);
    }
  }

  function readCard(card) {
    if (!card.isConnected || !card.matches(S.CARD_SELECTOR_JOINED) || !S.isSupportedListPage() ||
        (!settings.enabled && !settings.debugBadge)) return null;
    const info = S.extractCardInfo(card);
    if (info?.isOfficialAd) {
      card.dataset.blibliExempt = 'official-ad';
      return null;
    }
    delete card.dataset.blibliExempt;
    return info?.coverUrl ? info : null;
  }

  function sameCard(a, b) {
    return a && b && a.bvid === b.bvid && a.coverUrl === b.coverUrl &&
      a.titleText === b.titleText && a.durationSec === b.durationSec &&
      a.coverWrapEl === b.coverWrapEl && a.titleEl === b.titleEl;
  }

  function currentState(card) {
    const state = cardStateMap.get(card);
    if (!state) return null;
    const info = readCard(card);
    if (!sameCard(state.info, info)) {
      discardCard(card);
      if (info) scheduleCard(card);
      return null;
    }
    state.info = info;
    return state;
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
          `<span class="blibli-cf-chip ${
            d.active ? `blibli-cf-chip--active blibli-cf-chip--${d.kind}` : 'blibli-cf-chip--inactive'
          }">${escapeHtml(d.label)}</span>`
      )
      .join('');
  }

  function getExemptMeta(info) {
    if (info.upUid) {
      return {
        label: '豁免此 UP',
        title: `将 UP 主「${info.upName || info.upUid}」加入本地白名单`,
      };
    }
    return {
      label: '不再屏蔽此条',
      title: `不再屏蔽视频 ${info.bvid}`,
    };
  }

  function formatTransfer(timing) {
    if (!timing?.via) return '';
    const via = timing.via === 'worker' ? '后台备用下载' : '离屏下载';
    const elapsed = timing.downloadMs == null ? '' : `，下载 ${timing.downloadMs}ms`;
    return `${via}，排队 ${timing.waitMs}ms${elapsed}`;
  }

  function renderCardUi(cardEl) {
    const state = currentState(cardEl);
    if (!state) return;
    const { info, result, status } = state;
    const shouldMask = settings.enabled && Boolean(result?.matched) && !isCardExempt(info);

    info.coverWrapEl.classList.add('blibli-cf-cover-host');
    info.titleEl.classList.add('blibli-cf-title-target');

    // 1. 调试透视角标（标签化彩色/黑色显示屏蔽标准）
    let badgeEl = info.coverWrapEl.querySelector('.blibli-cf-debug-badge');
    if (settings.debugBadge) {
      if (!badgeEl) {
        badgeEl = document.createElement('div');
        badgeEl.className = 'blibli-cf-debug-badge';
        badgeEl.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        info.coverWrapEl.appendChild(badgeEl);
      }

      let html;
      if (status === 'pending') {
        badgeEl.classList.remove('blibli-cf-debug-badge--hit');
        badgeEl.title = '';
        html = `<div class="blibli-cf-debug-row"><span>${state.retry ? '重试中…' : '离线识别中…'}</span><span class="blibli-cf-debug-ms">${escapeHtml(info.bvid)}</span></div>`;
      } else if (status === 'error') {
        badgeEl.classList.remove('blibli-cf-debug-badge--hit');
        const label = state.retryAt ? '等待重试' : '识别跳过';
        badgeEl.title = [state.error, formatTransfer(state.timing),
          state.retryAt ? `预计重试时间 ${new Date(state.retryAt).toLocaleTimeString()}` : '',
        ].filter(Boolean).join('\n');
        html = `<div class="blibli-cf-debug-row"><span>${label}</span><span class="blibli-cf-debug-ms">${escapeHtml(state.error || '')}</span></div>`;
      } else if (result) {
        const fl = result.flags || {};
        const hasQuestion = Boolean(fl.hasQuestionIntent ?? fl.endsWithQuestion);
        const qSourceText =
          fl.questionSource === 'title'
            ? '视频标题'
            : fl.questionSource === 'combined'
            ? '封面+标题组合'
            : fl.questionSource === 'cover'
            ? '封面OCR'
            : '未命中';
        const ocrDisplay = (result.headlineText || result.ocrText || '').trim();
        const timeTag = result.fromCache
          ? `缓存`
          : `${Math.round(result.metrics?.totalMs || 0)}ms`;
        const bd = fl.scoreBreakdown || {};
        badgeEl.classList.toggle('blibli-cf-debug-badge--hit', Boolean(result.matched));
        badgeEl.title = [
          `BV号: ${info.bvid}`,
          result.fromCache ? '复用识别缓存' : formatTransfer(result.timing),
          `判定: ${shouldMask ? '已屏蔽' : result.matched ? '规则命中，已放行' : '放行'} (${result.stage}${fl.styleVariant ? ` · ${fl.styleVariant}` : ''})`,
          `多层评分: ${fl.score ?? 0}/100 (句式=${bd.hook ?? 0} | 视觉=${bd.visual ?? 0}[${fl.visualTier || 'none'}] | 复读/短句=${(bd.echo ?? 0) + (bd.brevity ?? 0)} | 时长=${bd.duration ?? 0} | 互动=${bd.engagement ?? 0} | 反向抵消=${bd.relief ?? 0})`,
          `卡片数据: 时长=${info.durationSec != null ? `${info.durationSec}s` : '未知'} | 播放=${info.viewCount ?? '未知'} | 弹幕=${info.danmakuCount ?? '未知'}`,
          `字色与描边: 白字(${fl.hasWhiteText ? '激活' : '未激活'}) | 黄/橘(${fl.hasYellowText ? '激活' : '未激活'}) | 红/橘红(${fl.hasRedText ? '激活' : '未激活'}) | 黑边(${fl.hasBlackStroke ? '激活' : '未激活'}) | 红边(${fl.hasRedStroke ? '激活' : '未激活'})`,
          `句式判定: ${hasQuestion ? '激活' : fl.hookType === 'controversy_topic' ? '争议点直陈(放行)' : '未激活'} (来源: ${qSourceText}${fl.questionReason ? ` · ${fl.questionReason}: ${fl.questionTrigger || ''}` : ''})`,
          `描边率: 白黑=${result.metrics?.whiteStrokeRatio ?? '-'} | 白红=${result.metrics?.whiteRedStrokeRatio ?? '-'} | 黄黑=${result.metrics?.yellowStrokeRatio ?? '-'} | 红黑=${result.metrics?.redStrokeRatio ?? '-'}`,
          `封面完整OCR: ${result.ocrText || '(空)'}`,
          `视频标题: ${info.titleText || '(空)'}`,
        ].join('\n');
        html = `
          <div class="blibli-cf-debug-row">
            <div class="blibli-cf-debug-chips">
              ${buildCriteriaTagsHtml(fl)}
            </div>
            <span class="blibli-cf-debug-ms">${escapeHtml(timeTag)}</span>
          </div>
          <div class="blibli-cf-debug-ocr">${
            ocrDisplay
              ? `OCR: ${escapeHtml(ocrDisplay)}`
              : result.stage === 'prefilter_skipped'
              ? '(配色预筛放行)'
              : '(未检出封面文字)'
          }</div>
        `;
      }
      if (state.badge !== badgeEl || state.badgeHtml !== html) {
        badgeEl.innerHTML = html;
        state.badge = badgeEl;
        state.badgeHtml = html;
      }
    } else if (badgeEl) {
      badgeEl.remove();
    }

    // 2. 可逆马赛克遮罩与展开态操作组
    // 清理可能残留的旧版 (V1.1) 遮罩与单按钮胶囊，防止新旧扩展并存时旧节点占坑
    for (const legacyEl of info.coverWrapEl.querySelectorAll(
      '.blibli-cf-shield:not([data-v="1.2"]), .blibli-cf-refold-pill'
    )) {
      legacyEl.remove();
    }

    let shieldEl = info.coverWrapEl.querySelector('.blibli-cf-shield[data-v="1.2"]');
    let revealedActionsEl = info.coverWrapEl.querySelector('.blibli-cf-revealed-actions[data-v="1.2"]');

    if (shouldMask) {
      cardEl.classList.add('blibli-cf-masked');
      if (!state.revealed) {
        cardEl.classList.remove('blibli-cf-revealed');
      } else {
        cardEl.classList.add('blibli-cf-revealed');
      }

      const exemptMeta = getExemptMeta(info);

      if (!shieldEl) {
        shieldEl = document.createElement('div');
        shieldEl.className = 'blibli-cf-shield';
        shieldEl.dataset.v = '1.2';
        shieldEl.innerHTML = `
          <div class="blibli-cf-shield-tag">已屏蔽</div>
          <div class="blibli-cf-shield-actions">
            <button type="button" class="blibli-cf-btn" data-action="reveal">查看内容</button>
            <button type="button" class="blibli-cf-btn blibli-cf-btn--secondary" data-action="exempt" title="${escapeHtml(exemptMeta.title)}">${escapeHtml(exemptMeta.label)}</button>
          </div>
        `;

        shieldEl.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const btn = e.target.closest('button[data-action]');
          const action = btn ? btn.dataset.action : 'reveal';
          const live = currentState(cardEl);
          if (!live) return;

          if (action === 'exempt') {
            await addExemption(live.info);
          } else {
            live.revealed = true;
            renderCardUi(cardEl);
          }
        });
        info.coverWrapEl.appendChild(shieldEl);
      } else {
        const shieldExemptBtn = shieldEl.querySelector('button[data-action="exempt"]');
        if (shieldExemptBtn) {
          if (shieldExemptBtn.textContent !== exemptMeta.label) shieldExemptBtn.textContent = exemptMeta.label;
          shieldExemptBtn.title = exemptMeta.title;
        }
      }

      if (!revealedActionsEl) {
        revealedActionsEl = document.createElement('div');
        revealedActionsEl.className = 'blibli-cf-revealed-actions';
        revealedActionsEl.dataset.v = '1.2';
        revealedActionsEl.innerHTML = `
          <button type="button" class="blibli-cf-pill-btn" data-action="refold">重新折叠</button>
          <button type="button" class="blibli-cf-pill-btn blibli-cf-pill-btn--exempt" data-action="exempt" title="${escapeHtml(exemptMeta.title)}">${escapeHtml(exemptMeta.label)}</button>
        `;
        revealedActionsEl.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const btn = e.target.closest('button[data-action]');
          if (!btn) return;
          const live = currentState(cardEl);
          if (!live) return;
          if (btn.dataset.action === 'exempt') {
            await addExemption(live.info);
          } else if (btn.dataset.action === 'refold') {
            live.revealed = false;
            renderCardUi(cardEl);
          }
        });
        info.coverWrapEl.appendChild(revealedActionsEl);
      } else {
        const revExemptBtn = revealedActionsEl.querySelector('button[data-action="exempt"]');
        if (revExemptBtn) {
          if (revExemptBtn.textContent !== exemptMeta.label) revExemptBtn.textContent = exemptMeta.label;
          revExemptBtn.title = exemptMeta.title;
        }
      }
    } else {
      cardEl.classList.remove('blibli-cf-masked', 'blibli-cf-revealed');
      if (shieldEl) shieldEl.remove();
      if (revealedActionsEl) revealedActionsEl.remove();
    }

    if (result && (!state.reported || (shouldMask && !state.reportedMask))) {
      state.reported = true;
      state.reportedMask = shouldMask;
      chrome.runtime.sendMessage({
        target: 'background',
        type: 'CARD_RENDERED',
        payload: { cacheKey: result.cacheKey, generation, masked: shouldMask },
      }).catch(() => {});
    }
  }

  async function addExemption(info) {
    const now = new Date().toISOString().slice(0, 10);
    if (info.upUid) {
      exemptUids = {
        ...exemptUids,
        [info.upUid]: { name: info.upName || info.upUid, addedAt: now },
      };
      await chrome.storage.local.set({ exemptUids });
    } else if (info.bvid) {
      exemptBvids = {
        ...exemptBvids,
        [info.bvid]: { title: info.titleText || info.bvid, addedAt: now },
      };
      await chrome.storage.local.set({ exemptBvids });
    }
    refreshAllTrackedCards();
  }

  function armRetry(card, state) {
    if (cardStateMap.get(card) !== state || !state.retryAt) return;
    const remaining = state.retryAt - Date.now();
    if (remaining > 0) {
      state.retryTimer = setTimeout(() => armRetry(card, state), Math.min(remaining, 2147483647));
    } else if (nearCards.has(card) && !document.hidden) {
      scheduleCard(card);
    }
  }

  function resumeCard(card) {
    const state = cardStateMap.get(card);
    // 用尽重试后仅在重新进入视野、回到页面或恢复联网时重新评估。
    if (state?.recoverAt && !state.retryAt && state.recoverAt <= Date.now()) discardCard(card);
    scheduleCard(card);
  }

  async function analyzeCard(card) {
    const info = readCard(card);
    const existing = cardStateMap.get(card);
    if (!sameCard(existing?.info, info)) discardCard(card);
    if (!info) return;
    const state = cardStateMap.get(card);
    const forceOcr = Boolean(settings.debugBadge);
    const retry = Boolean(state?.retryAt && state.retryAt <= Date.now() && !document.hidden);
    if (state && !retry && !(forceOcr && state.result?.stage === 'prefilter_skipped')) {
      // pending 和 error 不能由无关 DOM 变化触发重试。
      renderCardUi(card);
      return;
    }
    if (!forceOcr && isCardExempt(info)) {
      discardCard(card);
      clearCardUi(card);
      return;
    }
    if (!nearCards.has(card)) return;

    clearTimeout(state?.retryTimer);
    const requestId = crypto.randomUUID();
    const next = { info, status: 'pending', result: null, revealed: false, retry, deferred: state?.deferred, requestId };
    cardStateMap.set(card, next);
    renderCardUi(card);
    let response;
    try {
      // 即使后台未回复，页面也应退出等待。超时不补发仍可能在运行的请求。
      response = await Promise.race([
        chrome.runtime.sendMessage({
          target: 'background',
          type: 'ANALYZE_COVER',
          payload: {
            bvid: info.bvid,
            coverUrl: info.coverUrl,
            titleText: info.titleText,
            durationSec: info.durationSec,
            viewCount: info.viewCount,
            danmakuCount: info.danmakuCount,
            forceOcr,
            generation,
            retry,
            requestId,
          },
        }),
        new Promise(resolve => {
          next.replyTimer = setTimeout(() => resolve({
            ok: false, error: '后台未回复', recoverAt: Date.now() + 15000,
          }), 35000);
        }),
      ]);
    } catch (err) {
      response = { ok: false, error: err.message };
    } finally {
      clearTimeout(next.replyTimer);
    }
    // 同一节点也可能已经换图、改标题、补上广告标识或完成重置。
    if (cardStateMap.get(card) !== next || !currentState(card)) return;
    if (!response?.ok || response.result?.generation !== generation) {
      next.status = 'error';
      next.error = response?.error || '识别已中止';
      next.timing = response;
      next.recoverAt = response?.recoverAt;
      // 同一张卡最多自动重试一次。主机冷却没有发出请求，另允许一次延期。
      const cooldown = response?.code === 'cooldown';
      if (cooldown ? !next.deferred : !retry) next.retryAt = response?.retryAt;
      if (response?.hostPaused) next.deferred = true;
      armRetry(card, next);
    } else {
      next.status = 'done';
      next.result = response.result;
      if (!forceOcr && settings.debugBadge && next.result.stage === 'prefilter_skipped') {
        scheduleCard(card);
      }
    }
    renderCardUi(card);
  }

  function scheduleCard(card) {
    if (!trackedCards.has(card)) return;
    dirtyCards.add(card);
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const cards = [...dirtyCards];
      dirtyCards.clear();
      for (const item of cards) {
        if (nearCards.has(item) || cardStateMap.has(item)) analyzeCard(item);
      }
    });
  }

  function refreshAllTrackedCards() {
    for (const card of trackedCards) {
      if (cardStateMap.has(card) || nearCards.has(card)) scheduleCard(card);
    }
  }

  function track(card) {
    if (trackedCards.has(card) || !card.isConnected) return;
    trackedCards.add(card);
    intersectionObserver.observe(card);
  }

  function untrack(card) {
    if (!trackedCards.delete(card)) return;
    intersectionObserver.unobserve(card);
    nearCards.delete(card);
    dirtyCards.delete(card);
    discardCard(card);
  }

  function visitCards(root, callback) {
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    if (root.matches(S.CARD_SELECTOR_JOINED)) callback(root);
    for (const card of root.querySelectorAll(S.CARD_SELECTOR_JOINED)) callback(card);
  }

  function syncPage() {
    if (pageUrl === location.href) return;
    pageUrl = location.href;
    if (!S.isSupportedListPage()) {
      for (const card of trackedCards) untrack(card);
      return;
    }
    visitCards(document.documentElement, track);
    refreshAllTrackedCards();
  }

  function inspectChanges(records) {
    syncPage();
    if (!S.isSupportedListPage()) return;
    for (const record of records) {
      const target = record.target.nodeType === Node.ELEMENT_NODE
        ? record.target : record.target.parentElement;
      if (!target || target.closest(OWN_UI)) continue;
      if (record.attributeName === 'class') {
        // 忽略扩展自身的遮罩、展开、标题和封面宿主 class 写入。
        const original = (record.oldValue || '').split(/\s+/).filter(c => c && !c.startsWith('blibli-cf-'));
        const current = [...target.classList].filter(c => !c.startsWith('blibli-cf-'));
        if (original.join(' ') === current.join(' ')) continue;
        if (target.matches(S.CARD_SELECTOR_JOINED)) track(target);
        else if (trackedCards.has(target)) untrack(target);
      }
      if (record.type === 'childList') {
        const nodes = [...record.addedNodes, ...record.removedNodes];
        if (nodes.every(node => node.matches?.(OWN_UI))) continue;
        for (const node of record.removedNodes) {
          if (!node.isConnected) visitCards(node, untrack);
        }
        for (const node of record.addedNodes) visitCards(node, track);
      }
      const card = target.closest(S.CARD_SELECTOR_JOINED);
      if (!card) continue;
      if (cardStateMap.has(card) && S.isOfficialAdCard(card)) {
        discardCard(card);
        card.dataset.blibliExempt = 'official-ad';
      }
      scheduleCard(card);
    }
  }

  function setupObservers() {
    intersectionObserver = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!trackedCards.has(target)) continue;
        if (isIntersecting) {
          nearCards.add(target);
          resumeCard(target);
        } else {
          nearCards.delete(target);
          if (cardStateMap.get(target)?.status === 'pending') {
            discardCard(target);
          }
        }
      }
    }, { rootMargin: '320px 0px' });

    new MutationObserver(inspectChanges).observe(document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true, attributeOldValue: true,
      attributeFilter: ['src', 'srcset', 'data-src', 'href', 'class', 'data-ad-mark', 'data-report', 'data-target-url'],
    });
    window.addEventListener('popstate', syncPage);
    window.navigation?.addEventListener('currententrychange', syncPage);
    const resumeVisible = () => {
      if (!document.hidden) for (const card of nearCards) resumeCard(card);
    };
    window.addEventListener('online', resumeVisible);
    document.addEventListener('visibilitychange', resumeVisible);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const previous = settings;
    if (changes.settings?.newValue) settings = { ...settings, ...changes.settings.newValue };
    if (changes.exemptUids) exemptUids = changes.exemptUids.newValue || {};
    if (changes.exemptBvids) exemptBvids = changes.exemptBvids.newValue || {};
    if (changes.analysisEpoch) {
      generation = changes.analysisEpoch.newValue;
      dirtyCards.clear();
      for (const card of trackedCards) discardCard(card);
      return;
    }
    if (previous.enabled !== settings.enabled || previous.debugBadge !== settings.debugBadge ||
        changes.exemptUids || changes.exemptBvids) refreshAllTrackedCards();
  });

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  (async function bootstrap() {
    await loadUserState();
    setupObservers();
    syncPage();
  })();
})();
