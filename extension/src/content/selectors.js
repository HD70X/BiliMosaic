/**
 * B 站首页推荐与搜索结果页 DOM 选择器与卡片元数据解析层（集中配置，便于应对前端改版）
 * 严格遵循需求红线：
 * 1. 仅在首页推荐 (www.bilibili.com 根路径) 与搜索结果页 (search.bilibili.com) 生效；
 * 2. 无条件豁免带有 B 站官方广告 / 商业推广标识的卡片；
 * 3. 仅读取现有 DOM，零额外 B 站 API 请求。
 */

(function initBiliCoverSelectors() {
  const CARD_SELECTORS = [
    '.bili-video-card',
    '.video-item.matrix',
  ];

  const COVER_WRAP_SELECTORS = [
    '.bili-video-card__image--wrap',
    '.bili-video-card__image',
    '.bili-video-card__cover',
    'a.img-anchor',
  ];

  const TITLE_SELECTORS = [
    '.bili-video-card__info--tit',
    'h3.bili-video-card__info--tit',
    'a.title',
  ];

  const AUTHOR_NAME_SELECTORS = [
    '.bili-video-card__info--author',
    '.up-name__text',
    'a.up-name',
  ];

  const AUTHOR_LINK_SELECTORS = [
    'a.bili-video-card__info--owner[href*="space.bilibili.com"]',
    'a[href*="space.bilibili.com/"]',
  ];

  const DURATION_SELECTORS = [
    '.bili-video-card__stats__duration',
    'span.so-imgTag_rb',
    '.bili-cover-card__stats .duration',
    '.duration',
  ];

  const STATS_LEFT_ITEM_SELECTORS = [
    '.bili-video-card__stats--left .bili-video-card__stats--item',
    '.bili-video-card__stats .bili-video-card__stats--item',
  ];

  const LEGACY_VIEW_SELECTORS = [
    'span[title="观看"]',
    'span.watch-num',
  ];

  const LEGACY_DANMAKU_SELECTORS = [
    'span[title="弹幕"]',
  ];

  const OFFICIAL_AD_BADGE_SELECTORS = [
    '.bili-video-card__info--ad',
    '.bili-video-card__stats--ad',
    'svg.bili-video-card__info--ad-icon',
    '.bili-avi-ad',
    '.vui_tag--ad',
    '.ad-tag',
  ];

  const OFFICIAL_AD_EXACT_LABELS = new Set([
    '广告',
    '商业合作',
    '创作推广',
    '商业推广',
    '品牌合作',
  ]);

  const BVID_RE = /\/video\/(BV[0-9A-Za-z]{10})/i;
  const SPACE_UID_RE = /space\.bilibili\.com\/(\d+)/i;
  const DURATION_TEXT_RE = /^(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)$/;
  const COUNT_TEXT_RE = /^(\d+(?:\.\d+)?)\s*([万亿])?$/;

  function parseDurationText(raw) {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.trim();
    const m = cleaned.match(DURATION_TEXT_RE);
    if (!m) return null;
    if (m[1] !== undefined) {
      const h = Number(m[1]);
      const min = Number(m[2]);
      const sec = Number(m[3]);
      if (min >= 60) return null;
      return h * 3600 + min * 60 + sec;
    }
    return Number(m[2]) * 60 + Number(m[3]);
  }

  function parseCountText(raw) {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.replace(/[,，\s]+/g, '').replace(/(?:次播放|播放|弹幕)$/u, '');
    if (!cleaned || cleaned.includes(':')) return null;
    const m = cleaned.match(COUNT_TEXT_RE);
    if (!m) return null;
    const num = Number(m[1]);
    if (!Number.isFinite(num)) return null;
    const unit = m[2] === '亿' ? 1e8 : m[2] === '万' ? 1e4 : 1;
    return Math.round(num * unit);
  }

  function extractCardStats(cardEl) {
    const durEl = queryFirst(cardEl, DURATION_SELECTORS);
    const durationSec = durEl ? parseDurationText(durEl.textContent || '') : null;

    let viewCount = null;
    let danmakuCount = null;

    for (const sel of STATS_LEFT_ITEM_SELECTORS) {
      const items = cardEl.querySelectorAll(sel);
      if (items && items.length > 0) {
        const firstTextEl = items[0].querySelector('.bili-video-card__stats--text') || items[0];
        viewCount = parseCountText(firstTextEl.textContent || '');
        if (items.length >= 2) {
          const secondTextEl = items[1].querySelector('.bili-video-card__stats--text') || items[1];
          danmakuCount = parseCountText(secondTextEl.textContent || '');
        }
        break;
      }
    }

    if (viewCount === null) {
      const vEl = queryFirst(cardEl, LEGACY_VIEW_SELECTORS);
      if (vEl) viewCount = parseCountText(vEl.textContent || '');
    }
    if (danmakuCount === null) {
      const dEl = queryFirst(cardEl, LEGACY_DANMAKU_SELECTORS);
      if (dEl) danmakuCount = parseCountText(dEl.textContent || '');
    }

    return { durationSec, viewCount, danmakuCount };
  }

  function isSupportedListPage(loc = window.location) {
    const host = loc.hostname;
    const path = loc.pathname || '/';
    if (host === 'www.bilibili.com') {
      return path === '/' || path === '/index.html';
    }
    if (host === 'search.bilibili.com') {
      return /^\/(all|video)\/?$/.test(path);
    }
    return false;
  }

  function queryFirst(root, selectors) {
    for (const sel of selectors) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function isOfficialAdCard(cardEl) {
    if (!cardEl) return false;
    if (
      cardEl.classList.contains('is-ad') ||
      cardEl.hasAttribute('data-ad-Mark') ||
      (cardEl.getAttribute('data-report') || '').includes('cm_')
    ) {
      return true;
    }

    // 检查是否存在商业广告跳转链接 (cm.bilibili.com)
    const adLink = cardEl.querySelector(
      'a[href*="cm.bilibili.com"], a[data-target-url*="cm.bilibili.com"]'
    );
    if (adLink) return true;

    for (const sel of OFFICIAL_AD_BADGE_SELECTORS) {
      if (cardEl.querySelector(sel)) return true;
    }

    // 检查标题以外的小角标文本
    const titleEl = queryFirst(cardEl, TITLE_SELECTORS);
    const badgeCandidates = cardEl.querySelectorAll('span, em, i, div, .vui_tag');
    for (const node of badgeCandidates) {
      if (titleEl && titleEl.contains(node)) continue;
      if (node.children.length > 0 || node.closest('.blibli-cf-debug-badge')) continue;
      const txt = (node.textContent || '').trim();
      if (OFFICIAL_AD_EXACT_LABELS.has(txt)) {
        return true;
      }
    }

    return false;
  }

  function extractCoverUrl(cardEl) {
    const coverWrap = queryFirst(cardEl, COVER_WRAP_SELECTORS) || cardEl;
    const sources = coverWrap.querySelectorAll('picture source[srcset], img[srcset]');
    for (const srcEl of sources) {
      const normalized = normalizeBiliCoverUrl(srcEl.getAttribute('srcset').split(',')[0]);
      if (normalized) return normalized;
    }
    const imgs = coverWrap.querySelectorAll('img');
    for (const img of imgs) {
      // currentSrc 在换卡和懒加载期间可能仍指向上一张图。
      const normalized = normalizeBiliCoverUrl(img.getAttribute('src')) ||
        normalizeBiliCoverUrl(img.getAttribute('data-src'));
      if (normalized) return normalized;
    }
    return '';
  }

  function extractCardInfo(cardEl) {
    if (isOfficialAdCard(cardEl)) {
      return { isOfficialAd: true };
    }

    const videoLink = cardEl.querySelector('a[href*="/video/BV"]');
    if (!videoLink) {
      return null;
    }
    const href = videoLink.getAttribute('href') || '';
    const bvidMatch = href.match(BVID_RE);
    if (!bvidMatch) {
      return null;
    }
    // Normalize standard 12-char BV prefix casing
    const bvid = `BV${bvidMatch[1].slice(2)}`;

    const coverWrapEl = queryFirst(cardEl, COVER_WRAP_SELECTORS);
    const titleEl = queryFirst(cardEl, TITLE_SELECTORS);
    if (!coverWrapEl || !titleEl) {
      return null;
    }

    const coverUrl = extractCoverUrl(cardEl);
    const authorEl = queryFirst(cardEl, AUTHOR_NAME_SELECTORS);
    const authorLinkEl = queryFirst(cardEl, AUTHOR_LINK_SELECTORS);
    const upName = authorEl ? (authorEl.textContent || '').trim() : '';
    let upUid = '';
    if (authorLinkEl) {
      const m = (authorLinkEl.getAttribute('href') || '').match(SPACE_UID_RE);
      if (m) upUid = m[1];
    }

    const { durationSec, viewCount, danmakuCount } = extractCardStats(cardEl);

    return {
      isOfficialAd: false,
      bvid,
      coverUrl,
      coverWrapEl,
      titleEl,
      titleText: (titleEl.textContent || '').trim(),
      upUid,
      upName,
      durationSec,
      viewCount,
      danmakuCount,
    };
  }

  window.BiliCoverSelectors = {
    CARD_SELECTOR_JOINED: CARD_SELECTORS.join(', '),
    isSupportedListPage,
    isOfficialAdCard,
    extractCardInfo,
    parseDurationText,
    parseCountText,
  };
})();
