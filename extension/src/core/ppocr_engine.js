/**
 * 纯 JS 零 OpenCV 依赖的 PP-OCRv4 离线推理引擎（DBNet 检测 + 凸包旋转卡尺框提取 + SVTR 识别）
 * 同时支持浏览器 MV3 Offscreen Document (onnxruntime-web WASM) 与 Node.js 离线基准测试。
 */

const DET_BASE_SIZE = 32;
const REC_HEIGHT = 48;

export class PpOcrEngine {
  /**
   * @param {object} params
   * @param {any} params.ort - onnxruntime-web 模块实例
   * @param {any} params.detSession - DBNet 检测会话
   * @param {any} params.recSession - SVTR 识别会话
   * @param {string[]} params.dictionary - 字符词表（末尾含空格）
   */
  constructor({ ort, detSession, recSession, dictionary }) {
    this.ort = ort;
    this.detSession = detSession;
    this.recSession = recSession;
    this.dictionary = dictionary;
  }

  static parseDictionary(rawText) {
    const lines = rawText.replace(/\r\n/g, '\n').split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }
    lines.push(' ');
    return lines;
  }

  static async create({
    ort,
    detModelSource,
    recModelSource,
    dictionaryText,
    sessionOptions = {},
  }) {
    const mergedOpts = {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      ...sessionOptions,
    };
    const [detSession, recSession] = await Promise.all([
      ort.InferenceSession.create(detModelSource, mergedOpts),
      ort.InferenceSession.create(recModelSource, mergedOpts),
    ]);
    const dictionary = PpOcrEngine.parseDictionary(dictionaryText);
    return new PpOcrEngine({ ort, detSession, recSession, dictionary });
  }

  /**
   * 对 RGBA 像素图像执行完整文本检测与识别
   * @param {{ data: Uint8Array|Uint8ClampedArray, width: number, height: number }} image
   * @param {object} [options]
   */
  async recognize(image, options = {}) {
    const {
      detMaxSide = 640,
      detThreshold = 0.3,
      boxThreshold = 0.45,
      unclipRatio = 1.85,
      minConfidence = 0.48,
    } = options;

    const t0 = performance.now();
    const { resized, scaleX, scaleY } = resizeToMultipleOf32(image, detMaxSide);
    const detTensor = rgbaToBgrTensor(this.ort, resized, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
    let detOutputs;
    let rawBoxes;
    try {
      const detFeeds = { [this.detSession.inputNames[0]]: detTensor };
      detOutputs = await this.detSession.run(detFeeds);
      const probTensor = detOutputs[this.detSession.outputNames[0]];
      const probMap = probTensor.data;
      const mapH = probTensor.dims[2];
      const mapW = probTensor.dims[3];

      rawBoxes = extractTextBoxesFromProbMap(
        probMap,
        mapW,
        mapH,
        image.width,
        image.height,
        scaleX,
        scaleY,
        { detThreshold, boxThreshold, unclipRatio }
      );
    } finally {
      detTensor.dispose?.();
      if (detOutputs) {
        for (const tensor of Object.values(detOutputs)) {
          if (tensor !== detTensor) tensor?.dispose?.();
        }
      }
    }

    const tDet = performance.now();
    const rawLines = [];

    const minLinePx = Math.max(10, Math.round(image.height * 0.055));
    for (const item of rawBoxes) {
      const crop = cropRotatedQuadRgba(image, item.box);
      if (crop.width < 6 || crop.height < 6) continue;
      if (Math.min(crop.width, crop.height) < minLinePx) continue;
      // 若为明显竖排大字（高宽比 >= 1.8 且字数通常 >= 2），逆时针旋转 90 度尝试识别
      let oriented = crop;
      if (crop.height / crop.width >= 1.85 && crop.height >= 48) {
        oriented = rotateRgba90Ccw(crop);
      }
      const targetW = Math.max(32, Math.min(960, Math.round((oriented.width * REC_HEIGHT) / oriented.height)));
      const recImg = resizeRgbaBilinear(oriented, targetW, REC_HEIGHT);
      const recTensor = rgbaToBgrTensor(this.ort, recImg, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
      let recOutputs;
      let decoded;
      try {
        const recFeeds = { [this.recSession.inputNames[0]]: recTensor };
        recOutputs = await this.recSession.run(recFeeds);
        const logits = recOutputs[this.recSession.outputNames[0]];
        decoded = ctcGreedyDecode(logits, this.dictionary);
      } finally {
        recTensor.dispose?.();
        if (recOutputs) {
          for (const tensor of Object.values(recOutputs)) {
            if (tensor !== recTensor) tensor?.dispose?.();
          }
        }
      }
      if (decoded.text.trim().length > 0 && decoded.confidence >= minConfidence) {
        rawLines.push({
          text: decoded.text.trim(),
          confidence: Number(decoded.confidence.toFixed(3)),
          detScore: Number(item.score.toFixed(3)),
          box: item.box,
          rect: boxToAabb(item.box, image.width, image.height),
        });
      }
    }

    const mergedLines = groupAndSortLines(rawLines, image.width, image.height);
    const tEnd = performance.now();

    return {
      lines: mergedLines,
      fullText: mergedLines.map((l) => l.text).join(' '),
      detMs: Math.round(tDet - t0),
      recMs: Math.round(tEnd - tDet),
      totalMs: Math.round(tEnd - t0),
    };
  }
}

function resizeToMultipleOf32(image, maxSide) {
  let targetW = image.width;
  let targetH = image.height;
  // B 站缩略图常见 320x200，适当放大到 ~480 宽能显著提升描边小字与问号的 DBNet 召回率
  if (Math.max(targetW, targetH) < 480) {
    const up = 480 / Math.max(targetW, targetH);
    targetW *= up;
    targetH *= up;
  } else if (maxSide && Math.max(targetW, targetH) > maxSide) {
    const down = maxSide / Math.max(targetW, targetH);
    targetW *= down;
    targetH *= down;
  }
  const newW = Math.max(DET_BASE_SIZE, Math.round(targetW / DET_BASE_SIZE) * DET_BASE_SIZE);
  const newH = Math.max(DET_BASE_SIZE, Math.round(targetH / DET_BASE_SIZE) * DET_BASE_SIZE);
  const resized = resizeRgbaBilinear(image, newW, newH);
  return {
    resized,
    scaleX: image.width / newW,
    scaleY: image.height / newH,
  };
}

function rgbaToBgrTensor(ort, image, mean, std) {
  const { data, width, height } = image;
  const planeSize = width * height;
  const floatData = new Float32Array(3 * planeSize);
  const inv255 = 1 / 255;
  const mR = mean[0], mG = mean[1], mB = mean[2];
  const sR = 1 / std[0], sG = 1 / std[1], sB = 1 / std[2];

  let p = 0;
  for (let i = 0; i < planeSize; i++) {
    const r = (data[p] * inv255 - mR) * sR;
    const g = (data[p + 1] * inv255 - mG) * sG;
    const b = (data[p + 2] * inv255 - mB) * sB;
    floatData[i] = b;
    floatData[planeSize + i] = g;
    floatData[2 * planeSize + i] = r;
    p += 4;
  }
  return new ort.Tensor('float32', floatData, [1, 3, height, width]);
}

export function resizeRgbaBilinear(src, dstW, dstH) {
  const srcW = src.width;
  const srcH = src.height;
  if (srcW === dstW && srcH === dstH) {
    return src;
  }
  const srcData = src.data;
  const dstData = new Uint8Array(dstW * dstH * 4);
  const xRatio = srcW / dstW;
  const yRatio = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.max(0, (y + 0.5) * yRatio - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const wy = sy - y0;
    const wy0 = 1 - wy;

    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.max(0, (x + 0.5) * xRatio - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const wx = sx - x0;
      const wx0 = 1 - wx;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const dstIdx = (y * dstW + x) * 4;

      for (let c = 0; c < 3; c++) {
        const top = srcData[i00 + c] * wx0 + srcData[i10 + c] * wx;
        const bot = srcData[i01 + c] * wx0 + srcData[i11 + c] * wx;
        dstData[dstIdx + c] = Math.round(top * wy0 + bot * wy);
      }
      dstData[dstIdx + 3] = 255;
    }
  }
  return { data: dstData, width: dstW, height: dstH };
}

function rotateRgba90Ccw(src) {
  const dstW = src.height;
  const dstH = src.width;
  const dst = new Uint8Array(dstW * dstH * 4);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const sIdx = (y * src.width + x) * 4;
      const dx = y;
      const dy = src.width - 1 - x;
      const dIdx = (dy * dstW + dx) * 4;
      dst[dIdx] = src.data[sIdx];
      dst[dIdx + 1] = src.data[sIdx + 1];
      dst[dIdx + 2] = src.data[sIdx + 2];
      dst[dIdx + 3] = 255;
    }
  }
  return { data: dst, width: dstW, height: dstH };
}

/**
 * 从 DBNet 概率图提取旋转文本框（8 邻域连通域 + 凸包旋转卡尺最小外接矩形 + Unclip 扩张）
 */
function extractTextBoxesFromProbMap(
  probMap,
  w,
  h,
  origW,
  origH,
  scaleX,
  scaleY,
  { detThreshold, boxThreshold, unclipRatio }
) {
  const total = w * h;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const results = [];

  for (let idx = 0; idx < total; idx++) {
    if (visited[idx] || probMap[idx] <= detThreshold) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = idx;
    visited[idx] = 1;

    let scoreSum = 0;
    const boundaryPts = [];

    while (head < tail) {
      const cur = queue[head++];
      scoreSum += probMap[cur];
      const cy = (cur / w) | 0;
      const cx = cur - cy * w;

      let isBoundary = cx === 0 || cx === w - 1 || cy === 0 || cy === h - 1;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        const rowOff = ny * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = rowOff + nx;
          if (probMap[nIdx] <= detThreshold) {
            if (dx === 0 || dy === 0) isBoundary = true;
          } else if (!visited[nIdx]) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }

      if (isBoundary) {
        boundaryPts.push([cx, cy]);
      }
    }

    const areaCount = tail;
    if (areaCount < 10 || boundaryPts.length < 4) continue;
    const meanScore = scoreSum / areaCount;
    if (meanScore < boxThreshold) continue;

    const hull = convexHull(boundaryPts);
    if (hull.length < 3) continue;

    const rect = minAreaRectFromHull(hull);
    if (Math.min(rect.width, rect.height) < 3) continue;

    const polyArea = Math.max(polygonArea(hull), rect.width * rect.height * 0.6);
    const polyPerim = Math.max(polygonPerimeter(hull), 2 * (rect.width + rect.height) * 0.7);
    const expand = (polyArea * unclipRatio) / Math.max(1, polyPerim);

    // 额外在水平长边方向留出少量余量，防止行末问号“？”被裁切半边
    const isWidthLonger = rect.width >= rect.height;
    const padX = isWidthLonger ? Math.min(rect.height * 0.25, 6) : 0;
    const padY = !isWidthLonger ? Math.min(rect.width * 0.25, 6) : 0;
    const expW = rect.width + 2 * expand + 2 * padX;
    const expH = rect.height + 2 * expand + 2 * padY;

    if (Math.min(expW, expH) < 5) continue;

    const corners = rectToOrderedCorners(rect.cx, rect.cy, expW, expH, rect.angle).map(([px, py]) => [
      clamp(Math.round(px * scaleX), 0, origW - 1),
      clamp(Math.round(py * scaleY), 0, origH - 1),
    ]);

    const outW = Math.hypot(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]);
    const outH = Math.hypot(corners[3][0] - corners[0][0], corners[3][1] - corners[0][1]);
    if (outW < 6 || outH < 6) continue;

    results.push({
      box: corners,
      score: meanScore,
    });
  }

  return results;
}

function convexHull(points) {
  if (points.length <= 3) return points.slice();
  const sorted = points.slice().sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function minAreaRectFromHull(hull) {
  const n = hull.length;
  let bestArea = Infinity;
  let best = { cx: hull[0][0], cy: hull[0][1], width: 1, height: 1, angle: 0 };

  for (let i = 0; i < n; i++) {
    const p1 = hull[i];
    const p2 = hull[(i + 1) % n];
    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const ux = dx / len;
    const uy = dy / len;
    const vx = -uy;
    const vy = ux;

    let minU = Infinity, maxU = -Infinity;
    let minV = Infinity, maxV = -Infinity;
    for (let j = 0; j < n; j++) {
      const px = hull[j][0];
      const py = hull[j][1];
      const u = px * ux + py * uy;
      const v = px * vx + py * vy;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    const w = maxU - minU;
    const h = maxV - minV;
    const area = w * h;
    if (area < bestArea) {
      bestArea = area;
      const midU = (minU + maxU) * 0.5;
      const midV = (minV + maxV) * 0.5;
      best = {
        cx: midU * ux + midV * vx,
        cy: midU * uy + midV * vy,
        width: w,
        height: h,
        angle: Math.atan2(uy, ux),
      };
    }
  }
  return best;
}

/**
 * 输出按 [TL, TR, BR, BL] 顺时针排列的四个顶点，保证 TL->TR 为文本行主方向
 */
function rectToOrderedCorners(cx, cy, width, height, angle) {
  let w = width;
  let h = height;
  let theta = angle;

  // 归一化角度使长边尽量接近水平方向 [-PI/4, PI/4] 或保持正立
  if (w < h) {
    // 若角度本身接近垂直（竖排文字），保留竖向框交给后续旋转判断；若接近倾斜水平框则扶正轴
    const deg = ((theta * 180) / Math.PI + 360) % 180;
    if (deg > 45 && deg < 135) {
      const tmp = w;
      w = h;
      h = tmp;
      theta -= Math.PI / 2;
    }
  }
  // 确保主轴向量朝右 (cos(theta) >= 0)
  if (Math.cos(theta) < 0) {
    theta += Math.PI;
  }

  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const hw = w * 0.5;
  const hh = h * 0.5;

  // u = (cosT, sinT), v = (-sinT, cosT) 朝下
  const ux = cosT, uy = sinT;
  const vx = -sinT, vy = cosT;

  const tl = [cx - hw * ux - hh * vx, cy - hw * uy - hh * vy];
  const tr = [cx + hw * ux - hh * vx, cy + hw * uy - hh * vy];
  const br = [cx + hw * ux + hh * vx, cy + hw * uy + hh * vy];
  const bl = [cx - hw * ux + hh * vx, cy - hw * uy + hh * vy];
  return [tl, tr, br, bl];
}

function polygonArea(pts) {
  let area = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area) * 0.5;
}

function polygonPerimeter(pts) {
  let perim = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return perim;
}

function cropRotatedQuadRgba(src, box) {
  const [tl, tr, br, bl] = box;
  const cropW = Math.max(
    1,
    Math.round(Math.max(Math.hypot(tr[0] - tl[0], tr[1] - tl[1]), Math.hypot(br[0] - bl[0], br[1] - bl[1])))
  );
  const cropH = Math.max(
    1,
    Math.round(Math.max(Math.hypot(bl[0] - tl[0], bl[1] - tl[1]), Math.hypot(br[0] - tr[0], br[1] - tr[1])))
  );

  const dst = new Uint8Array(cropW * cropH * 4);
  const srcData = src.data;
  const srcW = src.width;
  const srcH = src.height;

  for (let y = 0; y < cropH; y++) {
    const v = cropH > 1 ? y / (cropH - 1) : 0;
    const leftX = tl[0] + (bl[0] - tl[0]) * v;
    const leftY = tl[1] + (bl[1] - tl[1]) * v;
    const rightX = tr[0] + (br[0] - tr[0]) * v;
    const rightY = tr[1] + (br[1] - tr[1]) * v;

    for (let x = 0; x < cropW; x++) {
      const u = cropW > 1 ? x / (cropW - 1) : 0;
      const sx = clamp(leftX + (rightX - leftX) * u, 0, srcW - 1);
      const sy = clamp(leftY + (rightY - leftY) * u, 0, srcH - 1);

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const y1 = Math.min(srcH - 1, y0 + 1);
      const wx = sx - x0;
      const wy = sy - y0;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const dIdx = (y * cropW + x) * 4;

      for (let c = 0; c < 3; c++) {
        const top = srcData[i00 + c] * (1 - wx) + srcData[i10 + c] * wx;
        const bot = srcData[i01 + c] * (1 - wx) + srcData[i11 + c] * wx;
        dst[dIdx + c] = Math.round(top * (1 - wy) + bot * wy);
      }
      dst[dIdx + 3] = 255;
    }
  }
  return { data: dst, width: cropW, height: cropH };
}

function ctcGreedyDecode(outputTensor, dictionary) {
  const data = outputTensor.data;
  const timeSteps = outputTensor.dims[1];
  const numClasses = outputTensor.dims[2];

  const chars = [];
  let confSum = 0;
  let confCount = 0;
  let prevIdx = 0;

  for (let t = 0; t < timeSteps; t++) {
    const offset = t * numClasses;
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let c = 0; c < numClasses; c++) {
      const v = data[offset + c];
      if (v > bestVal) {
        bestVal = v;
        bestIdx = c;
      }
    }
    if (bestIdx > 0 && bestIdx !== prevIdx) {
      const ch = dictionary[bestIdx - 1];
      if (ch !== undefined) {
        chars.push(ch);
        confSum += bestVal;
        confCount++;
      }
    }
    prevIdx = bestIdx;
  }

  return {
    text: chars.join(''),
    confidence: confCount > 0 ? confSum / confCount : 0,
  };
}

function boxToAabb(box, maxW, maxH) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of box) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  x0 = clamp(Math.floor(x0), 0, maxW - 1);
  y0 = clamp(Math.floor(y0), 0, maxH - 1);
  x1 = clamp(Math.ceil(x1), x0 + 1, maxW);
  y1 = clamp(Math.ceil(y1), y0 + 1, maxH);
  return { x0, y0, x1, y1, width: x1 - x0, height: y1 - y0 };
}

function groupAndSortLines(lines, imgW, imgH) {
  if (lines.length <= 1) return lines;
  const avgH = lines.reduce((acc, l) => acc + l.rect.height, 0) / lines.length;
  const sorted = lines.slice().sort((a, b) => {
    const midYa = (a.rect.y0 + a.rect.y1) * 0.5;
    const midYb = (b.rect.y0 + b.rect.y1) * 0.5;
    if (Math.abs(midYa - midYb) < avgH * 0.42) {
      return a.rect.x0 - b.rect.x0;
    }
    return midYa - midYb;
  });

  const merged = [];
  for (const item of sorted) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const midYp = (prev.rect.y0 + prev.rect.y1) * 0.5;
      const midYc = (item.rect.y0 + item.rect.y1) * 0.5;
      const sameRow =
        Math.abs(midYp - midYc) < Math.min(prev.rect.height, item.rect.height) * 0.45 &&
        item.rect.x0 >= prev.rect.x1 - prev.rect.height * 0.5;
      if (sameRow) {
        prev.text = `${prev.text}${item.text}`;
        prev.confidence = Number(((prev.confidence + item.confidence) * 0.5).toFixed(3));
        prev.rect = {
          x0: Math.min(prev.rect.x0, item.rect.x0),
          y0: Math.min(prev.rect.y0, item.rect.y0),
          x1: Math.max(prev.rect.x1, item.rect.x1),
          y1: Math.max(prev.rect.y1, item.rect.y1),
          width: Math.max(prev.rect.x1, item.rect.x1) - Math.min(prev.rect.x0, item.rect.x0),
          height: Math.max(prev.rect.y1, item.rect.y1) - Math.min(prev.rect.y0, item.rect.y0),
        };
        prev.box = [
          [prev.rect.x0, prev.rect.y0],
          [prev.rect.x1, prev.rect.y0],
          [prev.rect.x1, prev.rect.y1],
          [prev.rect.x0, prev.rect.y1],
        ];
        continue;
      }
    }
    merged.push({ ...item, rect: { ...item.rect } });
  }
  return merged;
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}
