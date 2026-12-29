/**
 * 封面描边/柔光暗影/分屏大字/弹性强调色与几何拓扑特征检测模块 (V1.7)
 * 覆盖高产模板化/AI 生成封面的弹性配色与版式层级：
 *   1. 强模板双色/撞色（strong_dual）：白字搭配连续暖色系强调色（淡柠檬奶黄 → 标准黄 → 琥珀橘黄 → AI 偏红橘黄 → 朱红/正红）、白字红边、浅底撞色信息图
 *   2. 单色暖调强调大字（solo_accent）：全黄/淡黄/橘黄/偏红橘/全红描边或暗影主标题，及纯暗底双色海报
 *   3. 单色纯白强调贴片（solo_white_emphasis）：中上部/多行/大字号纯白描边或半屏黑底抠图纯白大字（白色自身即强调色，自动排除底部小号普通视频字幕）
 *
 * 配色之外，连续出现的密集对比边缘也可触发 OCR。大字排版和配色分别计分。
 */

export const PIXEL_OTHER = 0;
export const PIXEL_WHITE = 1;
export const PIXEL_YELLOW = 2;
export const PIXEL_BLACK_STROKE = 3;
export const PIXEL_RED = 4;
export const PIXEL_SOFT_DARK = 5;

/**
 * 将图像每个像素分类为：
 * 其他(0) / 白色(1) / 黄色(2) / 硬黑描边(3) / 红色字面或描边(4) / 柔光暗影或暖深色描边(5)
 */
export function buildColorClassMap(image) {
  const { data, width, height } = image;
  const total = width * height;
  const map = new Uint8Array(total);

  for (let i = 0, p = 0; i < total; i++, p += 4) {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];

    const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const delta = maxC - minC;

    // 1. 硬黑色描边候选：低亮度且不偏高饱和彩色
    if (maxC <= 68 || (maxC <= 82 && delta <= 22 && r + g + b <= 195)) {
      map[i] = PIXEL_BLACK_STROKE;
      continue;
    }

    // 2. V1.7 连续暖色系强调字面（消除淡黄 B=154..183 断档与 AI 偏红橘黄 h=15°..22° 盲区，同时按色相隔离自然人像肤色）
    if (maxC >= 120 && delta >= 28) {
      const s = delta / maxC;
      let h;
      if (maxC === r) {
        h = ((g - b) / delta) * 60;
        if (h < 0) h += 360;
      } else if (maxC === g) {
        h = ((b - r) / delta + 2) * 60;
      } else {
        h = ((r - g) / delta + 4) * 60;
      }

      // 2a. 低~中饱和度淡黄/浅柠檬奶黄/暖奶油黄（须在白色通道前判定；要求 h>=34° 且 g-b>=22 以严格排除 h≈16°..30° 的人像亮部肤色）
      if (
        maxC >= 212 &&
        r >= 212 &&
        g >= 196 &&
        s >= 0.11 &&
        h >= 34 &&
        h <= 74 &&
        g - b >= 22
      ) {
        map[i] = PIXEL_YELLOW;
        continue;
      }

      // 2b. 标准黄 / 琥珀金 / 橘黄色（无缝衔接淡黄并下探至 20° 橘黄）
      if (maxC >= 172 && delta >= 62 && s >= 0.36 && h >= 20 && h <= 74) {
        map[i] = PIXEL_YELLOW;
        continue;
      }

      // 2c. AI 偏红橘黄（15°..20°）与朱红/正红（<=15° 或 >=336°）
      const isPureRedHue = h <= 15 || h >= 336;
      const isReddishOrange = h > 15 && h < 20 && maxC >= 175 && delta >= 72 && r - b >= 72;
      const maxgb = g > b ? g : b;
      if (isPureRedHue && delta >= 48 && s >= 0.42 && r - maxgb >= 38) {
        map[i] = PIXEL_RED;
        continue;
      }
      if (isReddishOrange && s >= 0.42) {
        map[i] = PIXEL_RED;
        continue;
      }
    }

    // 3. 白色字面：高亮度、低饱和度
    if (maxC >= 200 && minC >= 168 && delta <= 48) {
      map[i] = PIXEL_WHITE;
      continue;
    }

    // 5. AI 暖调/中性半透明柔光暗色阴影描边（排除明显偏蓝紫的夜空冷色调底图 b - r >= 18）
    const lum = (77 * r + 150 * g + 29 * b) >> 8;
    if (lum <= 96 && maxC <= 142 && !(b - r >= 18 && b > g)) {
      map[i] = PIXEL_SOFT_DARK;
    }
  }

  return map;
}

/**
 * 在半径 1..3 像素探测精确目标颜色（用于硬黑描边、红色描边等）
 */
function probeNeighborColor(classMap, imgW, idx, targetCls) {
  const hasLeft =
    classMap[idx - 1] === targetCls ||
    classMap[idx - 2] === targetCls ||
    classMap[idx - 3] === targetCls;
  const hasRight =
    classMap[idx + 1] === targetCls ||
    classMap[idx + 2] === targetCls ||
    classMap[idx + 3] === targetCls;
  const hasUp =
    classMap[idx - imgW] === targetCls ||
    classMap[idx - 2 * imgW] === targetCls ||
    classMap[idx - 3 * imgW] === targetCls;
  const hasDown =
    classMap[idx + imgW] === targetCls ||
    classMap[idx + 2 * imgW] === targetCls ||
    classMap[idx + 3 * imgW] === targetCls;
  const hasDiag =
    classMap[idx - 2 * imgW - 2] === targetCls ||
    classMap[idx - 2 * imgW + 2] === targetCls ||
    classMap[idx + 2 * imgW - 2] === targetCls ||
    classMap[idx + 2 * imgW + 2] === targetCls;

  const any = hasLeft || hasRight || hasUp || hasDown || hasDiag;
  const dirCount =
    (hasLeft ? 1 : 0) + (hasRight ? 1 : 0) + (hasUp ? 1 : 0) + (hasDown ? 1 : 0);
  return { any, dirCount };
}

/**
 * 在半径 1..4 像素探测暗色描边或半透明投影（硬黑 PIXEL_BLACK_STROKE 或柔光暗影 PIXEL_SOFT_DARK）
 */
function probeSoftDarkNeighbor(classMap, imgW, idx) {
  const isDark = (c) => c === PIXEL_BLACK_STROKE || c === PIXEL_SOFT_DARK;
  const hasLeft =
    isDark(classMap[idx - 1]) ||
    isDark(classMap[idx - 2]) ||
    isDark(classMap[idx - 3]) ||
    isDark(classMap[idx - 4]);
  const hasRight =
    isDark(classMap[idx + 1]) ||
    isDark(classMap[idx + 2]) ||
    isDark(classMap[idx + 3]) ||
    isDark(classMap[idx + 4]);
  const hasUp =
    isDark(classMap[idx - imgW]) ||
    isDark(classMap[idx - 2 * imgW]) ||
    isDark(classMap[idx - 3 * imgW]) ||
    isDark(classMap[idx - 4 * imgW]);
  const hasDown =
    isDark(classMap[idx + imgW]) ||
    isDark(classMap[idx + 2 * imgW]) ||
    isDark(classMap[idx + 3 * imgW]) ||
    isDark(classMap[idx + 4 * imgW]);
  const hasDiag =
    isDark(classMap[idx - 2 * imgW - 2]) ||
    isDark(classMap[idx - 2 * imgW + 2]) ||
    isDark(classMap[idx + 2 * imgW - 2]) ||
    isDark(classMap[idx + 2 * imgW + 2]) ||
    isDark(classMap[idx - 3 * imgW - 3]) ||
    isDark(classMap[idx + 3 * imgW + 3]);

  const any = hasLeft || hasRight || hasUp || hasDown || hasDiag;
  const dirCount =
    (hasLeft ? 1 : 0) + (hasRight ? 1 : 0) + (hasUp ? 1 : 0) + (hasDown ? 1 : 0);
  return { any, dirCount };
}

/**
 * 采样文本框外扩 expandPx 后的外周长像素环，用于识别纯白底、纯黑底或深暗环境背景
 */
function measureOuterRingStats(classMap, imgW, imgH, rect, expandPx = 6) {
  const x0 = Math.max(1, rect.x0 - expandPx);
  const y0 = Math.max(1, rect.y0 - expandPx);
  const x1 = Math.min(imgW - 2, rect.x1 + expandPx);
  const y1 = Math.min(imgH - 2, rect.y1 + expandPx);

  if (x1 <= x0 + 2 || y1 <= y0 + 2) {
    return { total: 0, whiteRatio: 0, blackRatio: 0, darkRatio: 0, warmRatio: 0 };
  }

  let total = 0;
  let white = 0;
  let black = 0;
  let dark = 0;
  let warm = 0;

  const sample = (c) => {
    total++;
    if (c === PIXEL_WHITE) white++;
    else if (c === PIXEL_BLACK_STROKE) {
      black++;
      dark++;
    } else if (c === PIXEL_SOFT_DARK) {
      dark++;
    } else if (c === PIXEL_RED || c === PIXEL_YELLOW) {
      warm++;
    }
  };

  for (let x = x0; x <= x1; x++) {
    sample(classMap[y0 * imgW + x]);
    sample(classMap[y1 * imgW + x]);
  }
  for (let y = y0 + 1; y < y1; y++) {
    const row = y * imgW;
    sample(classMap[row + x0]);
    sample(classMap[row + x1]);
  }

  return {
    total,
    whiteRatio: total > 0 ? white / total : 0,
    blackRatio: total > 0 ? black / total : 0,
    darkRatio: total > 0 ? dark / total : 0,
    warmRatio: total > 0 ? warm / total : 0,
  };
}

/**
 * 统计指定矩形区域内的白字、黄字、红字以及硬黑/柔光暗影/红色描边包裹度
 */
export function measureRegionStrokeStats(classMap, imgW, imgH, rect) {
  const x0 = Math.max(4, rect.x0);
  const y0 = Math.max(4, rect.y0);
  const x1 = Math.min(imgW - 4, rect.x1);
  const y1 = Math.min(imgH - 4, rect.y1);

  if (x1 <= x0 || y1 <= y0) {
    return emptyRegionStats();
  }

  let area = 0;
  let whitePixels = 0;
  let yellowPixels = 0;
  let redPixels = 0;
  let blackPixels = 0;
  let darkPixels = 0;

  let whiteBoundary = 0;
  let whiteBlackStroked = 0;
  let whiteBlackDual = 0;
  let whiteDarkStroked = 0;
  let whiteDarkDual = 0;
  let whiteRedStroked = 0;
  let whiteRedDual = 0;

  let yellowBoundary = 0;
  let yellowBlackStroked = 0;
  let yellowBlackDual = 0;
  let yellowDarkStroked = 0;
  let yellowDarkDual = 0;

  let redBoundary = 0;
  let redBlackStroked = 0;
  let redBlackDual = 0;
  let redDarkStroked = 0;
  let redDarkDual = 0;
  let redWhiteAdjacent = 0;

  // V1.7 统一暖色通道（YELLOW + RED 合并外轮廓）：解决 AI 偏红橘黄字在 h≈20° 交界处同字内部黄/红分裂导致的假内边缘与占比稀释
  let warmBoundary = 0;
  let warmBlackStroked = 0;
  let warmBlackDual = 0;
  let warmDarkStroked = 0;
  let warmDarkDual = 0;
  const isWarm = (c) => c === PIXEL_YELLOW || c === PIXEL_RED;

  for (let y = y0; y < y1; y++) {
    const row = y * imgW;
    for (let x = x0; x < x1; x++) {
      area++;
      const idx = row + x;
      const cls = classMap[idx];

      if (cls === PIXEL_BLACK_STROKE) {
        blackPixels++;
        darkPixels++;
        continue;
      }
      if (cls === PIXEL_SOFT_DARK) {
        darkPixels++;
        continue;
      }
      if (cls === PIXEL_WHITE) whitePixels++;
      else if (cls === PIXEL_YELLOW) yellowPixels++;
      else if (cls === PIXEL_RED) redPixels++;
      else continue;

      if (cls === PIXEL_YELLOW || cls === PIXEL_RED) {
        const isWarmOuter =
          !isWarm(classMap[idx - 1]) ||
          !isWarm(classMap[idx + 1]) ||
          !isWarm(classMap[idx - imgW]) ||
          !isWarm(classMap[idx + imgW]);
        if (isWarmOuter) {
          warmBoundary++;
          const wBlk = probeNeighborColor(classMap, imgW, idx, PIXEL_BLACK_STROKE);
          if (wBlk.any) warmBlackStroked++;
          if (wBlk.dirCount >= 2) warmBlackDual++;

          const wDk = probeSoftDarkNeighbor(classMap, imgW, idx);
          if (wDk.any) warmDarkStroked++;
          if (wDk.dirCount >= 2) warmDarkDual++;
        }
      }

      const isEdge =
        classMap[idx - 1] !== cls ||
        classMap[idx + 1] !== cls ||
        classMap[idx - imgW] !== cls ||
        classMap[idx + imgW] !== cls;

      if (!isEdge) continue;

      if (cls === PIXEL_WHITE) {
        whiteBoundary++;
        const blk = probeNeighborColor(classMap, imgW, idx, PIXEL_BLACK_STROKE);
        if (blk.any) whiteBlackStroked++;
        if (blk.dirCount >= 2) whiteBlackDual++;

        const dk = probeSoftDarkNeighbor(classMap, imgW, idx);
        if (dk.any) whiteDarkStroked++;
        if (dk.dirCount >= 2) whiteDarkDual++;

        const red = probeNeighborColor(classMap, imgW, idx, PIXEL_RED);
        if (red.any) whiteRedStroked++;
        if (red.dirCount >= 2) whiteRedDual++;
      } else if (cls === PIXEL_YELLOW) {
        yellowBoundary++;
        const blk = probeNeighborColor(classMap, imgW, idx, PIXEL_BLACK_STROKE);
        if (blk.any) yellowBlackStroked++;
        if (blk.dirCount >= 2) yellowBlackDual++;

        const dk = probeSoftDarkNeighbor(classMap, imgW, idx);
        if (dk.any) yellowDarkStroked++;
        if (dk.dirCount >= 2) yellowDarkDual++;
      } else if (cls === PIXEL_RED) {
        redBoundary++;
        const blk = probeNeighborColor(classMap, imgW, idx, PIXEL_BLACK_STROKE);
        if (blk.any) redBlackStroked++;
        if (blk.dirCount >= 2) redBlackDual++;

        const dk = probeSoftDarkNeighbor(classMap, imgW, idx);
        if (dk.any) redDarkStroked++;
        if (dk.dirCount >= 2) redDarkDual++;

        const wht = probeNeighborColor(classMap, imgW, idx, PIXEL_WHITE);
        if (wht.any) redWhiteAdjacent++;
      }
    }
  }

  return {
    area,
    whitePixels,
    yellowPixels,
    redPixels,
    blackPixels,
    darkPixels,
    whiteBoundary,
    whiteStrokedBoundary: whiteBlackStroked,
    whiteDualAxisStroked: whiteBlackDual,
    whiteDarkStrokedBoundary: whiteDarkStroked,
    whiteDarkDualAxisStroked: whiteDarkDual,
    whiteRedStrokedBoundary: whiteRedStroked,
    whiteRedDualAxisStroked: whiteRedDual,
    yellowBoundary,
    yellowStrokedBoundary: yellowBlackStroked,
    yellowDualAxisStroked: yellowBlackDual,
    yellowDarkStrokedBoundary: yellowDarkStroked,
    yellowDarkDualAxisStroked: yellowDarkDual,
    redBoundary,
    redStrokedBoundary: redBlackStroked,
    redDualAxisStroked: redBlackDual,
    redDarkStrokedBoundary: redDarkStroked,
    redDarkDualAxisStroked: redDarkDual,
    redWhiteAdjacentBoundary: redWhiteAdjacent,
    whiteStrokeRatio: whiteBoundary > 0 ? whiteBlackStroked / whiteBoundary : 0,
    whiteDualRatio: whiteBoundary > 0 ? whiteBlackDual / whiteBoundary : 0,
    whiteDarkStrokeRatio: whiteBoundary > 0 ? whiteDarkStroked / whiteBoundary : 0,
    whiteDarkDualRatio: whiteBoundary > 0 ? whiteDarkDual / whiteBoundary : 0,
    whiteRedStrokeRatio: whiteBoundary > 0 ? whiteRedStroked / whiteBoundary : 0,
    whiteRedDualRatio: whiteBoundary > 0 ? whiteRedDual / whiteBoundary : 0,
    yellowStrokeRatio: yellowBoundary > 0 ? yellowBlackStroked / yellowBoundary : 0,
    yellowDualRatio: yellowBoundary > 0 ? yellowBlackDual / yellowBoundary : 0,
    yellowDarkStrokeRatio: yellowBoundary > 0 ? yellowDarkStroked / yellowBoundary : 0,
    yellowDarkDualRatio: yellowBoundary > 0 ? yellowDarkDual / yellowBoundary : 0,
    redStrokeRatio: redBoundary > 0 ? redBlackStroked / redBoundary : 0,
    redDualRatio: redBoundary > 0 ? redBlackDual / redBoundary : 0,
    redDarkStrokeRatio: redBoundary > 0 ? redDarkStroked / redBoundary : 0,
    redDarkDualRatio: redBoundary > 0 ? redDarkDual / redBoundary : 0,
    redWhiteAdjRatio: redBoundary > 0 ? redWhiteAdjacent / redBoundary : 0,
    warmPixels: yellowPixels + redPixels,
    warmBoundary,
    warmStrokedBoundary: warmBlackStroked,
    warmDualAxisStroked: warmBlackDual,
    warmDarkStrokedBoundary: warmDarkStroked,
    warmDarkDualAxisStroked: warmDarkDual,
    warmStrokeRatio: warmBoundary > 0 ? warmBlackStroked / warmBoundary : 0,
    warmDualRatio: warmBoundary > 0 ? warmBlackDual / warmBoundary : 0,
    warmDarkStrokeRatio: warmBoundary > 0 ? warmDarkStroked / warmBoundary : 0,
    warmDarkDualRatio: warmBoundary > 0 ? warmDarkDual / warmBoundary : 0,
    whiteAreaRatio: area > 0 ? whitePixels / area : 0,
    redAreaRatio: area > 0 ? redPixels / area : 0,
    blackAreaRatio: area > 0 ? blackPixels / area : 0,
    darkAreaRatio: area > 0 ? darkPixels / area : 0,
  };
}

function emptyRegionStats() {
  return {
    area: 0,
    whitePixels: 0,
    yellowPixels: 0,
    redPixels: 0,
    blackPixels: 0,
    darkPixels: 0,
    whiteBoundary: 0,
    whiteStrokedBoundary: 0,
    whiteDualAxisStroked: 0,
    whiteDarkStrokedBoundary: 0,
    whiteDarkDualAxisStroked: 0,
    whiteRedStrokedBoundary: 0,
    whiteRedDualAxisStroked: 0,
    yellowBoundary: 0,
    yellowStrokedBoundary: 0,
    yellowDualAxisStroked: 0,
    yellowDarkStrokedBoundary: 0,
    yellowDarkDualAxisStroked: 0,
    redBoundary: 0,
    redStrokedBoundary: 0,
    redDualAxisStroked: 0,
    redDarkStrokedBoundary: 0,
    redDarkDualAxisStroked: 0,
    redWhiteAdjacentBoundary: 0,
    whiteStrokeRatio: 0,
    whiteDualRatio: 0,
    whiteDarkStrokeRatio: 0,
    whiteDarkDualRatio: 0,
    whiteRedStrokeRatio: 0,
    whiteRedDualRatio: 0,
    yellowStrokeRatio: 0,
    yellowDualRatio: 0,
    yellowDarkStrokeRatio: 0,
    yellowDarkDualRatio: 0,
    redStrokeRatio: 0,
    redDualRatio: 0,
    redDarkStrokeRatio: 0,
    redDarkDualRatio: 0,
    redWhiteAdjRatio: 0,
    warmPixels: 0,
    warmBoundary: 0,
    warmStrokedBoundary: 0,
    warmDualAxisStroked: 0,
    warmDarkStrokedBoundary: 0,
    warmDarkDualAxisStroked: 0,
    warmStrokeRatio: 0,
    warmDualRatio: 0,
    warmDarkStrokeRatio: 0,
    warmDarkDualRatio: 0,
    whiteAreaRatio: 0,
    redAreaRatio: 0,
    blackAreaRatio: 0,
    darkAreaRatio: 0,
  };
}

// 仅在原预筛没有候选时稀疏采样。跨色相的窄笔画在相邻行会有反复跳变，
// 纯色、缓变背景和单条轮廓不够。只唤醒 OCR，不给照片纹理直接加分。
function hasContrastBand({ data, width, height }) {
  const minEdges = Math.max(8, Math.round(width / 32));
  let consecutive = 0;
  for (let y = 2; y < height - 2; y += 2) {
    let edges = 0;
    let first = -1;
    let last = -1;
    for (let x = 2, p = (y * width + x) * 4; x < width - 2; x += 2, p += 8) {
      if (Math.abs(data[p] - data[p - 8]) < 80 &&
          Math.abs(data[p + 1] - data[p - 7]) < 80 &&
          Math.abs(data[p + 2] - data[p - 6]) < 80) continue;
      if (!edges) first = x;
      edges++;
      last = x;
    }
    consecutive = edges >= minEdges && last - first >= width * 0.22 ? consecutive + 1 : 0;
    if (consecutive >= 3) return true;
  }
  return false;
}

export function preFilterCoverStyle(image) {
  const t0 = performance.now();
  const classMap = buildColorClassMap(image);
  const stats = measureRegionStrokeStats(classMap, image.width, image.height, {
    x0: 4,
    y0: 4,
    x1: image.width - 4,
    y1: image.height - 4,
  });

  const scaleFactor = (image.width * image.height) / (320 * 200);
  const minStrokedWhite = Math.max(24, Math.round(36 * scaleFactor));
  const minDualWhite = Math.max(6, Math.round(10 * scaleFactor));
  const minStrokedYellow = Math.max(20, Math.round(32 * scaleFactor));
  const minDualYellow = Math.max(6, Math.round(10 * scaleFactor));
  const minStrokedRed = Math.max(20, Math.round(32 * scaleFactor));
  const minDualRed = Math.max(6, Math.round(10 * scaleFactor));
  const minWhiteRed = Math.max(28, Math.round(42 * scaleFactor));
  const minDualWhiteRed = Math.max(10, Math.round(16 * scaleFactor));
  const minLightCanvasWarmPx = Math.max(24, Math.round(36 * scaleFactor));

  const hasWhiteDarkCandidate =
    stats.whiteDarkStrokedBoundary >= minStrokedWhite &&
    stats.whiteDarkDualAxisStroked >= minDualWhite;
  const hasYellowDarkCandidate =
    stats.yellowDarkStrokedBoundary >= minStrokedYellow &&
    stats.yellowDarkDualAxisStroked >= minDualYellow;
  const hasRedDarkCandidate =
    stats.redDarkStrokedBoundary >= minStrokedRed &&
    stats.redDarkDualAxisStroked >= minDualRed;
  const hasWarmDarkCandidate =
    hasYellowDarkCandidate ||
    hasRedDarkCandidate ||
    (stats.warmDarkStrokedBoundary >= minStrokedYellow &&
      stats.warmDarkDualAxisStroked >= minDualYellow);
  const hasWhiteRedCandidate =
    stats.whiteRedStrokedBoundary >= minWhiteRed &&
    stats.whiteRedDualAxisStroked >= minDualWhiteRed;
  // 浅色/米白信息图底板配深色大字与暖色强调字（如米白底深蓝字 + 红字问号）
  const hasLightPosterCandidate =
    stats.whiteAreaRatio >= 0.26 &&
    stats.darkAreaRatio >= 0.035 &&
    stats.warmPixels >= minLightCanvasWarmPx;

  const passed =
    hasWhiteDarkCandidate ||
    hasWarmDarkCandidate ||
    hasWhiteRedCandidate ||
    hasLightPosterCandidate ||
    hasContrastBand(image);

  return {
    passed,
    hasWhiteCandidate: hasWhiteDarkCandidate || hasWhiteRedCandidate,
    hasYellowCandidate: hasYellowDarkCandidate || (hasWarmDarkCandidate && stats.yellowPixels >= stats.redPixels),
    hasRedCandidate: hasRedDarkCandidate || hasWhiteRedCandidate || (hasWarmDarkCandidate && stats.redPixels > stats.yellowPixels),
    hasBlackStrokeCandidate:
      hasWhiteDarkCandidate || hasWarmDarkCandidate || hasLightPosterCandidate,
    hasRedStrokeCandidate: hasWhiteRedCandidate,
    classMap,
    globalStats: stats,
    preFilterMs: Number((performance.now() - t0).toFixed(2)),
  };
}

// 字高、行宽、行间距以图片尺寸归一化，不依赖前景或背景的颜色。
// 同一行被分成多个框时不重复加分，底部小字幕和孤立角标不作为主标题。
function measureHeadlineLayout(boxes, imgW, imgH) {
  const candidates = boxes.filter(r =>
    r.width >= imgW * 0.22 && r.height >= imgH * 0.06 &&
    (r.y0 < imgH * 0.72 || r.height >= imgH * 0.15)
  );
  if (!candidates.length) return 0;
  const largest = candidates.reduce((a, b) => a.height > b.height ? a : b);
  const multiLine = candidates.some(r =>
    Math.abs((r.y0 + r.y1) - (largest.y0 + largest.y1)) >= 0.7 * (r.height + largest.height)
  );
  if (largest.height < imgH * 0.095) return multiLine ? 14 : 0;
  if (multiLine) return 28;
  return largest.height >= imgH * 0.15 ? 24 : 18;
}

export function verifyBoxesTypographyStyle(classMap, imgW, imgH, lines, precomputedGlobalStats = null) {
  if (!lines || lines.length === 0) {
    return {
      styleMatched: false,
      visualTier: 'none',
      layoutScore: 0,
      paletteScore: 0,
      styleScore: 0,
      hasSoloWhiteEmphasis: false,
      hasDarkPosterMultiColor: false,
      styleVariant: '',
      hasWhiteText: false,
      hasYellowText: false,
      hasRedText: false,
      hasBlackStroke: false,
      hasRedStroke: false,
      hasWhiteBlackStyle: false,
      hasYellowBlackStyle: false,
      hasRedBlackStyle: false,
      hasWhiteRedStyle: false,
      whiteStrokeRatio: 0,
      whiteRedStrokeRatio: 0,
      yellowStrokeRatio: 0,
      redStrokeRatio: 0,
      boxSummaries: [],
    };
  }

  const maxLineH = Math.max(...lines.map((l) => l.rect.height));
  const minValidH = Math.max(9, Math.round(maxLineH * 0.26));
  const scaleFactor = (imgW * imgH) / (320 * 200);
  const minColorPixelsInBox = Math.max(18, Math.round(26 * scaleFactor));
  const minSoloRedPixels = Math.max(54, Math.round(80 * scaleFactor));
  const minDropShadowYellowPixels = Math.max(120, Math.round(180 * scaleFactor));

  // V1.6：当封面存在中文文本行时，排除游戏/影视海报自带的纯拉丁字母背景 Logo 行（不含中文且不含数字）
  // 以及卡片底部播放器统计栏数字（播放量/弹幕/时长），防止其跨行与单色白字中文标题“拼出假双色”
  const hasAnyCjkLine = lines.some(
    (l) => l.rect.height >= minValidH && /[\u4e00-\u9fff]/.test(l.text || '')
  );
  const PURE_LATIN_BANNER_RE = /^[A-Za-z\s.'":;!\-–—]+$/;
  const PLAYER_HUD_STATS_RE = /^[\d.\s万亿:：/]+$/;

  // 全图非文字区域纯黑占比：优先复用 Stage 1 预筛结果，避免二次全图像素扫描
  const globalStats =
    precomputedGlobalStats ||
    measureRegionStrokeStats(classMap, imgW, imgH, {
      x0: 4,
      y0: 4,
      x1: imgW - 4,
      y1: imgH - 4,
    });
  const globalFillPixels =
    globalStats.whitePixels + globalStats.yellowPixels + globalStats.redPixels;
  const globalNonFillBlackRatio =
    globalStats.blackPixels / Math.max(1, globalStats.area - globalFillPixels);
  const isFullSolidBlackScreen = globalNonFillBlackRatio >= 0.90;

  let hasWhiteBlackBox = false;
  let hasYellowBlackBox = false;
  let hasRedBlackBox = false;
  let hasWarmBlackBox = false;
  let hasRedBlackSoloBox = false;
  let hasWarmSoloBox = false;
  let hasWhiteRedStrokeBox = false;
  let hasWhiteRedBadgeBox = false;
  let hasSoftShadowBox = false;
  let hasValidContrastBg = false;
  let hasIntraLineDualColor = false;
  let hasLightPosterDarkTextBox = false;
  let hasLightPosterWarmAccentBox = false;
  let prominentWhiteBoxCount = 0;
  let totalWhiteHeadlineBoxes = 0;

  let aggWhiteBoundary = 0;
  let aggWhiteDarkStroked = 0;
  let aggWhiteRedStroked = 0;
  let aggYellowBoundary = 0;
  let aggYellowDarkStroked = 0;
  let aggRedBoundary = 0;
  let aggRedDarkStroked = 0;

  const boxSummaries = [];
  const headlineBoxes = [];

  for (const line of lines) {
    if (line.rect.height < minValidH) continue;
    const trimmedText = (line.text || '').trim();
    const glyphs = trimmedText.replace(/[\s\p{P}\p{S}]/gu, '');
    if (line.confidence < 0.6 || !glyphs ||
        (glyphs.length === 1 && (!/\p{Script=Han}/u.test(glyphs) || line.rect.height < imgH * 0.2))) continue;
    if (hasAnyCjkLine && PURE_LATIN_BANNER_RE.test(trimmedText)) continue;
    if (line.rect.y0 >= imgH * 0.72 && line.rect.height < imgH * 0.095) continue;
    if (
      line.rect.y0 >= imgH * 0.78 &&
      PLAYER_HUD_STATS_RE.test(trimmedText) &&
      /\d{1,2}:\d{2}/.test(trimmedText)
    ) {
      continue;
    }

    headlineBoxes.push(line.rect);
    const paddedRect = {
      x0: Math.max(4, line.rect.x0 - 4),
      y0: Math.max(4, line.rect.y0 - 4),
      x1: Math.min(imgW - 4, line.rect.x1 + 4),
      y1: Math.min(imgH - 4, line.rect.y1 + 4),
    };
    const st = measureRegionStrokeStats(classMap, imgW, imgH, paddedRect);
    const ring = measureOuterRingStats(classMap, imgW, imgH, line.rect, 6);

    // 护栏 1：排除纯白底画布（白纸/白衣背景上的无描边字；若框内白色本身已被高比例双轴硬黑描边包裹，则属于浅米色背景上的白字黑边标题而非白纸底）
    const hasStrongBlackStrokedWhiteGlyphs =
      st.whiteStrokeRatio >= 0.72 &&
      st.whiteDualRatio >= 0.22 &&
      st.blackAreaRatio >= 0.10;
    const isWhiteCanvas =
      ring.whiteRatio >= 0.38 &&
      st.whiteAreaRatio >= 0.22 &&
      !hasStrongBlackStrokedWhiteGlyphs;

    // 护栏 2：双级暗底画布区分 + 文本框内单色字面最低占比门槛（防止插画帽子尖/印章边角 1%~4% 杂色蹭框串色）
    const fillPixels = st.whitePixels + st.yellowPixels + st.redPixels;
    const minDominantColorPx = Math.max(
      minColorPixelsInBox,
      Math.round(fillPixels * 0.14)
    );
    const nonFillBlackRatio = st.blackPixels / Math.max(1, st.area - fillPixels);
    const nonFillDarkRatio = st.darkPixels / Math.max(1, st.area - fillPixels);

    // 纯黑画布（用于过滤纯 #000 背景上的无描边字，但不误伤中等暗度实拍图上的硬黑描边字）
    const isPureBlackCanvas =
      ring.blackRatio >= 0.76 || (ring.blackRatio >= 0.68 && nonFillBlackRatio >= 0.75);
    // 柔光暗底画布（用于约束 AI 半透明柔光暗影：外圈背景本身不能是深暗画布，防止暗墙无描边字误判，同时兼容红旗/暖黄底图）
    const isSoftDarkCanvas =
      ring.darkRatio >= 0.66 || (ring.darkRatio >= 0.50 && nonFillDarkRatio >= 0.68);

    const hardWhiteBlack =
      !isWhiteCanvas &&
      st.whitePixels >= minDominantColorPx &&
      st.whiteStrokeRatio >= 0.44 &&
      st.whiteDualRatio >= 0.08;
    const softWhiteShadow =
      !isWhiteCanvas &&
      !isSoftDarkCanvas &&
      st.whitePixels >= minDominantColorPx &&
      st.whiteDarkStrokeRatio >= 0.52 &&
      st.whiteDarkDualRatio >= 0.12 &&
      st.darkAreaRatio >= 0.05 &&
      st.darkAreaRatio <= 0.55;
    const boxWhiteBlack = hardWhiteBlack || softWhiteShadow;

    // V1.7：半屏抠图黑底 / 顶部黑条上的高对比纯白贴片字（全图非纯黑死屏，即带有实拍/插画主体的分屏封面）
    const boxWhiteOnBlackPanel =
      !isWhiteCanvas &&
      !isFullSolidBlackScreen &&
      isPureBlackCanvas &&
      st.whitePixels >= minDominantColorPx &&
      st.whiteAreaRatio >= 0.08 &&
      st.whiteStrokeRatio >= 0.52;

    const hardYellowBlack =
      st.yellowPixels >= minDominantColorPx &&
      st.yellowStrokeRatio >= 0.44 &&
      st.yellowDualRatio >= 0.08;
    const softYellowShadow =
      !isSoftDarkCanvas &&
      st.yellowPixels >= minDominantColorPx &&
      st.yellowDarkStrokeRatio >= 0.52 &&
      st.yellowDarkDualRatio >= 0.12 &&
      st.darkAreaRatio >= 0.05 &&
      st.darkAreaRatio <= 0.55;
    // V1.4：兼容暗调实拍背景上大字号黄色主标题的单侧偏移深色投影（如右下黑阴影包裹率高但四向硬黑未达对称阈值）
    const dropShadowYellow =
      !isPureBlackCanvas &&
      st.yellowPixels >= Math.max(minDropShadowYellowPixels, minDominantColorPx) &&
      st.yellowStrokeRatio >= 0.36 &&
      st.yellowDarkStrokeRatio >= 0.74 &&
      st.yellowDarkDualRatio >= 0.16 &&
      st.darkAreaRatio >= 0.08 &&
      st.darkAreaRatio <= 0.65;
    // 暖色背景透过白字黑边的空隙时，框外比框内更暖，不应拼成双色标题。
    const warmBackground = ring.warmRatio > 0.55 && ring.warmRatio > st.warmPixels / st.area;
    const boxYellowBlack = !warmBackground && (hardYellowBlack || softYellowShadow || dropShadowYellow);

    const hardRedBlack =
      st.redPixels >= minDominantColorPx &&
      st.redStrokeRatio >= 0.44 &&
      st.redDualRatio >= 0.08;
    const softRedShadow =
      !isSoftDarkCanvas &&
      st.redPixels >= minDominantColorPx &&
      st.redDarkStrokeRatio >= 0.52 &&
      st.redDarkDualRatio >= 0.12 &&
      st.darkAreaRatio >= 0.05 &&
      st.darkAreaRatio <= 0.55;
    const boxRedBlack = !warmBackground && (hardRedBlack || softRedShadow);

    // V1.7 统一暖色（淡黄/黄/橘黄/偏红橘黄/红）外轮廓判定：兼容 AI 生成的偏红橘黄跨通道渐变字面
    const hardWarmBlack =
      st.warmPixels >= minDominantColorPx &&
      st.warmStrokeRatio >= 0.44 &&
      st.warmDualRatio >= 0.08;
    const softWarmShadow =
      !isSoftDarkCanvas &&
      st.warmPixels >= minDominantColorPx &&
      st.warmDarkStrokeRatio >= 0.52 &&
      st.warmDarkDualRatio >= 0.12 &&
      st.darkAreaRatio >= 0.05 &&
      st.darkAreaRatio <= 0.55;
    const dropShadowWarm =
      !isPureBlackCanvas &&
      st.warmPixels >= Math.max(minDropShadowYellowPixels, minDominantColorPx) &&
      st.warmStrokeRatio >= 0.36 &&
      st.warmDarkStrokeRatio >= 0.74 &&
      st.warmDarkDualRatio >= 0.16 &&
      st.darkAreaRatio >= 0.08 &&
      st.darkAreaRatio <= 0.65;
    const boxWarmBlack = !warmBackground &&
      (boxYellowBlack || boxRedBlack || hardWarmBlack || softWarmShadow || dropShadowWarm);

    const boxRedBlackSolo =
      !warmBackground &&
      !isPureBlackCanvas &&
      st.redPixels >= minSoloRedPixels &&
      st.redStrokeRatio >= 0.56 &&
      st.redDualRatio >= 0.14 &&
      st.blackAreaRatio >= 0.06 &&
      st.blackAreaRatio <= 0.72;

    // V1.7：单色全黄 / 淡黄 / 橘黄 / 偏红橘黄描边或暗影主标题（如两行大黄字黑边无白字封面）
    const boxWarmSolo =
      !isPureBlackCanvas &&
      boxWarmBlack &&
      st.warmPixels >= minSoloRedPixels &&
      (st.warmStrokeRatio >= 0.46 || st.warmDarkStrokeRatio >= 0.56) &&
      st.darkAreaRatio >= 0.05 &&
      st.darkAreaRatio <= 0.74;

    // V1.7：浅色/米白信息图底板配深色字体与红/橘色重点词（如米白底深蓝字“为什么只有”+ 红字“4根手指?”）
    if (isWhiteCanvas && st.darkAreaRatio >= 0.08 && st.darkAreaRatio <= 0.58) {
      hasLightPosterDarkTextBox = true;
    }
    if (isWhiteCanvas && st.warmPixels >= minColorPixelsInBox && st.warmPixels >= st.area * 0.03) {
      hasLightPosterWarmAccentBox = true;
    }

    // 护栏 3：区分「白字红边（白在里、红在外）」与「红字白边（红在里、白在外）」
    const isWhiteEnclosedByRed =
      !isWhiteCanvas &&
      st.whitePixels >= minColorPixelsInBox &&
      st.redPixels >= minColorPixelsInBox &&
      st.whiteRedStrokeRatio >= 0.60 &&
      st.whiteRedDualRatio >= 0.12 &&
      st.whiteRedStrokeRatio >= st.redWhiteAdjRatio - 0.09;

    const boxWhiteRedStroke =
      isWhiteEnclosedByRed && st.redAreaRatio >= 0.06 && st.redAreaRatio <= 0.58;
    const boxWhiteRedBadge =
      isWhiteEnclosedByRed && st.redAreaRatio > 0.58 && st.redAreaRatio <= 0.86;

    if (
      (hardWhiteBlack || hardYellowBlack || hardRedBlack || hardWarmBlack) &&
      !isPureBlackCanvas &&
      st.blackAreaRatio >= 0.05 &&
      st.blackAreaRatio <= 0.76
    ) {
      hasValidContrastBg = true;
    }
    if (
      softWhiteShadow ||
      softYellowShadow ||
      softRedShadow ||
      dropShadowYellow ||
      softWarmShadow ||
      dropShadowWarm
    ) {
      hasValidContrastBg = true;
      if (!(hardWhiteBlack || hardYellowBlack || hardRedBlack || hardWarmBlack)) {
        hasSoftShadowBox = true;
      }
    }

    // V1.7：单色纯白强调贴片检测（白色自身即强调色；通过中上部位置 y0<0.68H、大字高 >=0.115H 或多行白字，严格排除画面底部单行普通小字幕）
    const isValidWhiteHeadlineBox =
      (boxWhiteBlack && (!isPureBlackCanvas || !isFullSolidBlackScreen)) ||
      boxWhiteOnBlackPanel;
    if (isValidWhiteHeadlineBox) {
      totalWhiteHeadlineBoxes++;
      if (line.rect.y0 < imgH * 0.68 || line.rect.height >= imgH * 0.115) {
        prominentWhiteBoxCount++;
      }
    }

    if (boxWhiteBlack && boxWarmBlack) {
      hasIntraLineDualColor = true;
    }

    if (boxWhiteBlack) hasWhiteBlackBox = true;
    if (boxYellowBlack || (boxWarmBlack && st.yellowPixels >= st.redPixels)) {
      hasYellowBlackBox = true;
    }
    if (boxRedBlack || (boxWarmBlack && st.redPixels > st.yellowPixels)) {
      hasRedBlackBox = true;
    }
    if (boxWarmBlack) hasWarmBlackBox = true;
    if (boxRedBlackSolo) hasRedBlackSoloBox = true;
    if (boxWarmSolo) hasWarmSoloBox = true;
    if (boxWhiteRedStroke) hasWhiteRedStrokeBox = true;
    if (boxWhiteRedBadge) hasWhiteRedBadgeBox = true;

    if (!isWhiteCanvas && st.whitePixels >= minColorPixelsInBox) {
      aggWhiteBoundary += st.whiteBoundary;
      aggWhiteDarkStroked += st.whiteDarkStrokedBoundary;
      aggWhiteRedStroked += st.whiteRedStrokedBoundary;
    }
    if (st.yellowPixels >= minColorPixelsInBox) {
      aggYellowBoundary += st.yellowBoundary;
      aggYellowDarkStroked += st.yellowDarkStrokedBoundary;
    }
    if (st.redPixels >= minColorPixelsInBox) {
      aggRedBoundary += st.redBoundary;
      aggRedDarkStroked += st.redDarkStrokedBoundary;
    }

    boxSummaries.push({
      text: line.text,
      hasWhiteBlack: boxWhiteBlack,
      hasYellowBlack: boxYellowBlack,
      hasRedBlack: boxRedBlack,
      hasWhiteRed: boxWhiteRedStroke || boxWhiteRedBadge,
      whiteStrokeRatio: Number(st.whiteDarkStrokeRatio.toFixed(2)),
      whiteRedStrokeRatio: Number(st.whiteRedStrokeRatio.toFixed(2)),
      yellowStrokeRatio: Number(st.yellowDarkStrokeRatio.toFixed(2)),
      redStrokeRatio: Number(st.redDarkStrokeRatio.toFixed(2)),
      blackAreaRatio: Number(st.blackAreaRatio.toFixed(2)),
      darkAreaRatio: Number(st.darkAreaRatio.toFixed(2)),
      redAreaRatio: Number(st.redAreaRatio.toFixed(2)),
    });
  }

  // 暗黑信息图双色海报特征（纯黑/暗红底上的白字 + 红/黄/橘黄大字）
  const hasDarkPosterMultiColor = hasWhiteBlackBox && hasWarmBlackBox;

  // V1.4：非全屏死黑底板（带实拍/插画背景 + 暗底或顶部黑渐变遮罩）上的「暖白相间」双色高亮
  const hasDarkBackdropDualColor =
    !isFullSolidBlackScreen && hasDarkPosterMultiColor;

  // V1.7：浅底信息图深色字 + 暖色重点词撞色
  const hasLightPosterDualColor =
    hasLightPosterDarkTextBox && hasLightPosterWarmAccentBox;

  const hasWhiteBlackStyle = hasWhiteBlackBox && hasValidContrastBg;
  const hasYellowBlackStyle = hasYellowBlackBox && hasValidContrastBg;
  const hasRedBlackStyle = hasRedBlackBox && hasValidContrastBg;
  const hasWarmBlackStyle = hasWarmBlackBox && hasValidContrastBg;
  const hasAnyBlackStrokedStyle =
    hasWhiteBlackStyle || hasYellowBlackStyle || hasRedBlackStyle || hasWarmBlackStyle;

  const hasWhiteRedStyle =
    hasWhiteRedStrokeBox || (hasWhiteRedBadgeBox && hasAnyBlackStrokedStyle);

  // V1.7：单色纯白强调贴片（中上部/大字号白字，或 >=2 行白字排版，严格区分底部单行普通小字幕）
  const hasSoloWhiteEmphasis =
    prominentWhiteBoxCount >= 1 || totalWhiteHeadlineBoxes >= 2;

  let styleVariant = '';
  let visualTier = 'none';

  if (hasWhiteRedStyle && hasAnyBlackStrokedStyle) {
    styleVariant = 'white_red_combo';
    visualTier = 'strong_dual';
  } else if (hasWhiteRedStrokeBox) {
    styleVariant = 'white_red_stroke';
    visualTier = 'strong_dual';
  } else if (hasRedBlackStyle && (hasWhiteBlackStyle || hasYellowBlackStyle)) {
    styleVariant = 'red_black_combo';
    visualTier = 'strong_dual';
  } else if (hasWhiteBlackStyle && (hasYellowBlackStyle || hasWarmBlackStyle)) {
    styleVariant = hasSoftShadowBox ? 'white_yellow_shadow' : 'white_yellow_black';
    visualTier = 'strong_dual';
  } else if (hasDarkBackdropDualColor) {
    styleVariant = hasYellowBlackBox
      ? 'dark_backdrop_yellow_white'
      : 'dark_backdrop_red_white';
    visualTier = 'strong_dual';
  } else if (hasLightPosterDualColor) {
    styleVariant = 'light_poster_accent';
    visualTier = 'strong_dual';
  } else if (hasRedBlackSoloBox) {
    styleVariant = 'red_black_solo';
    visualTier = 'solo_accent';
  } else if (hasWarmSoloBox) {
    styleVariant = 'warm_accent_solo';
    visualTier = 'solo_accent';
  } else if (hasDarkPosterMultiColor) {
    styleVariant = 'dark_poster_multicolor';
    visualTier = 'solo_accent';
  } else if (hasSoloWhiteEmphasis) {
    styleVariant = 'solo_white_emphasis';
    visualTier = 'solo_white_emphasis';
  }

  const layoutScore = measureHeadlineLayout(headlineBoxes, imgW, imgH);
  const paletteScore = visualTier === 'strong_dual' ? 14
    : visualTier === 'solo_accent' ? 8 : hasSoloWhiteEmphasis ? 6 : 0;
  if (layoutScore && !paletteScore) {
    visualTier = 'headline';
    styleVariant = 'headline_layout';
  }
  const styleScore = layoutScore + paletteScore;
  const styleMatched = styleScore > 0;

  const hasWhiteText =
    hasWhiteBlackStyle || hasWhiteRedStyle || hasWhiteBlackBox || hasSoloWhiteEmphasis;
  const hasYellowText =
    hasYellowBlackStyle ||
    hasYellowBlackBox ||
    (hasLightPosterDualColor && aggYellowBoundary >= aggRedBoundary && aggYellowBoundary > 0);
  const hasRedText =
    hasRedBlackStyle ||
    hasRedBlackSoloBox ||
    hasRedBlackBox ||
    (hasLightPosterDualColor && aggRedBoundary > aggYellowBoundary);
  const hasBlackStroke =
    hasAnyBlackStrokedStyle ||
    hasRedBlackSoloBox ||
    hasWarmSoloBox ||
    hasDarkBackdropDualColor ||
    hasLightPosterDualColor;
  const hasRedStroke = hasWhiteRedStyle;

  const whiteStrokeRatio =
    aggWhiteBoundary > 0 ? Number((aggWhiteDarkStroked / aggWhiteBoundary).toFixed(3)) : 0;
  const whiteRedStrokeRatio =
    aggWhiteBoundary > 0 ? Number((aggWhiteRedStroked / aggWhiteBoundary).toFixed(3)) : 0;
  const yellowStrokeRatio =
    aggYellowBoundary > 0
      ? Number((aggYellowDarkStroked / aggYellowBoundary).toFixed(3))
      : 0;
  const redStrokeRatio =
    aggRedBoundary > 0 ? Number((aggRedDarkStroked / aggRedBoundary).toFixed(3)) : 0;

  return {
    styleMatched,
    visualTier,
    layoutScore,
    paletteScore,
    styleScore,
    hasSoloWhiteEmphasis,
    hasDarkPosterMultiColor,
    styleVariant,
    hasWhiteText,
    hasYellowText,
    hasRedText,
    hasBlackStroke,
    hasRedStroke,
    hasWhiteBlackStyle,
    hasYellowBlackStyle,
    hasRedBlackStyle: hasRedBlackStyle || hasRedBlackSoloBox,
    hasWhiteRedStyle,
    hasIntraLineDualColor,
    whiteStrokeRatio,
    whiteRedStrokeRatio,
    yellowStrokeRatio,
    redStrokeRatio,
    boxSummaries,
  };
}
