#!/usr/bin/env node
/**
 * 离线封面识别端到端基准测试脚本
 * 复用生产图片特征提取与评分逻辑。--offline 只读缓存，--baseline 指定本地解压的旧版扩展目录。
 * 所有缓存缩略图与评测报告均输出至 tmp/scratch/。
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

import { PpOcrEngine } from '../extension/src/core/ppocr_engine.js';
import '../extension/src/core/cover_url.js';
import { evaluateCover, extractCoverFeatures } from '../extension/src/core/cover_analyzer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(REPO_ROOT, 'extension');
const CACHE_DIR = path.join(REPO_ROOT, 'tmp', 'scratch', 'cover_cache_16x9');
const REPORT_PATH = path.join(REPO_ROOT, 'tmp', 'scratch', 'cover_ocr_benchmark_report.md');

const require = createRequire(path.join(EXT_DIR, 'package.json'));
const jpeg = require('jpeg-js');
const { values: options } = parseArgs({
  options: { offline: { type: 'boolean' }, baseline: { type: 'string' } },
});
const levels = ['light', 'medium', 'full'].map(getBiliMosaicLevel);
const versionOf = dir => JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).version;

// 旧版可能只有单一门槛。各版本使用自己的特征提取、档位配置与判定函数。
function evaluateLevels(evaluate, features, context) {
  const decisions = levels.map(({ key }) => evaluate(features, { ...context, filterLevel: key }));
  if (decisions[0].filterLevel === undefined) return [decisions[1]];
  if (decisions.some((d, i) => d.filterLevel !== levels[i].key ||
      (i > 0 && decisions[i - 1].matched && !d.matched))) {
    throw new Error('档位不一致或三档命中集合不满足包含关系');
  }
  return decisions;
}

function levelLabels(version, decisions) {
  return decisions.map((d, i) => d.filterLevel
    ? `v${version} ${levels[i].label}（≥${d.threshold}）`
    : `v${version}`);
}

function errorSummary(groups, labels) {
  const lines = [
    '## 逐条标注样本的误屏与漏判',
    '',
    '| 版本与档位 | 误屏 / 期望保留 | 漏判 / 期望折叠 |',
    '| --- | ---: | ---: |',
  ];
  const format = (rows, index, unexpected) => {
    if (!rows?.length) return '—';
    const n = rows.filter(r => r.hits[index] === unexpected).length;
    return `${n}/${rows.length}（${(100 * n / rows.length).toFixed(1)}%）`;
  };
  for (const [i, label] of labels.entries()) {
    lines.push(`| ${label} | ${format(groups.get('allow'), i, true)} | ${format(groups.get('block'), i, false)} |`);
  }
  return lines;
}

function verifySelectorsLogic() {
  const code = fs.readFileSync(path.join(EXT_DIR, 'src/content/selectors.js'), 'utf8');
  const sandbox = { window: { location: { hostname: 'www.bilibili.com', pathname: '/' } } };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  const S = sandbox.window.BiliCoverSelectors;
  if (!S) throw new Error('selectors.js 未挂载 BiliCoverSelectors');

  const cases = [
    [{ hostname: 'www.bilibili.com', pathname: '/' }, true],
    [{ hostname: 'www.bilibili.com', pathname: '/index.html' }, true],
    [{ hostname: 'search.bilibili.com', pathname: '/all' }, true],
    [{ hostname: 'www.bilibili.com', pathname: '/video/BV0000000001' }, false],
    [{ hostname: 'www.bilibili.com', pathname: '/v/popular/all' }, false],
    [{ hostname: 'space.bilibili.com', pathname: '/1' }, false],
  ];
  for (const [loc, expected] of cases) {
    const actual = S.isSupportedListPage(loc);
    if (actual !== expected) {
      throw new Error(`页面范围校验失败: ${JSON.stringify(loc)} 期望 ${expected} 实际 ${actual}`);
    }
  }
  console.log('[OK] selectors.js 页面作用范围校验通过（仅首页推荐与搜索页生效，非目标页豁免）');
}

async function fetchCoverJpegBuffer(bvid, picUrl) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const localPath = path.join(CACHE_DIR, `${bvid}.jpg`);
  if (fs.existsSync(localPath) && fs.statSync(localPath).size > 500) {
    return fs.readFileSync(localPath);
  }

  if (options.offline) throw new Error('未缓存缩略图');
  let resolvedPic = picUrl;
  if (!resolvedPic) {
    const apiResp = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000),
    });
    const apiJson = await apiResp.json();
    resolvedPic = apiJson?.data?.pic || '';
  }
  const thumbUrl = normalizeBiliCoverUrl(resolvedPic);
  if (!thumbUrl) throw new Error('没有有效的封面地址');

  const imgResp = await fetch(thumbUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0',
      Referer: 'https://www.bilibili.com/',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!imgResp.ok) throw new Error('封面 HTTP ' + imgResp.status);
  const buf = Buffer.from(await imgResp.arrayBuffer());
  fs.writeFileSync(localPath, buf);
  return buf;
}

async function main() {
  verifySelectorsLogic();

  const ortPath = path.join(EXT_DIR, 'node_modules/onnxruntime-web/dist/ort.wasm.min.mjs');
  const ort = await import(ortPath);
  ort.env.wasm.wasmPaths = `${path.join(EXT_DIR, 'vendor/ort')}/`;
  ort.env.wasm.numThreads = 1;

  const detBuf = fs.readFileSync(path.join(EXT_DIR, 'vendor/models/ch_PP-OCRv4_det_infer.onnx'));
  const recBuf = fs.readFileSync(path.join(EXT_DIR, 'vendor/models/ch_PP-OCRv4_rec_infer.onnx'));
  const dictText = fs.readFileSync(path.join(EXT_DIR, 'vendor/models/ppocr_keys_v1.txt'), 'utf8');

  const engine = await PpOcrEngine.create({
    ort,
    detModelSource: new Uint8Array(detBuf),
    recModelSource: new Uint8Array(recBuf),
    dictionaryText: dictText,
  });

  const samplesPath = path.join(REPO_ROOT, 'assets/samples/samples.json');
  if (!fs.existsSync(samplesPath)) {
    console.error(
      '[ERROR] 未找到本地样本库 assets/samples/samples.json（公开仓库出于合规脱敏仅提供 samples.example.json 模板，请先在本地准备样本后再运行基准实测）。'
    );
    process.exit(1);
  }
  const samplesData = JSON.parse(fs.readFileSync(samplesPath, 'utf8'));
  const uploadsFlatPath = path.join(REPO_ROOT, 'tmp/scratch/uploads_flat.json');
  const uploads = fs.existsSync(uploadsFlatPath)
    ? JSON.parse(fs.readFileSync(uploadsFlatPath, 'utf8'))
    : [];
  const picByBvid = new Map(uploads.map((u) => [u.bvid, u.pic]));

  // 覆盖全部逐条标注和按作者采样的记录。不再依据数组位置推断分组。
  const items = samplesData.items.map(item => ({
    ...item,
    group: item.polarity === 'block' && item.metadata?.sample_source === 'user_bilibili_blacklist'
      ? 'block_author' : item.polarity,
  }));
  const controlPath = path.join(REPO_ROOT, 'tmp/scratch/cover_controls.json');
  if (fs.existsSync(controlPath)) {
    const seen = new Set(items.map(item => item.bvid));
    for (const item of JSON.parse(fs.readFileSync(controlPath, 'utf8'))) {
      if (seen.has(item.bvid)) continue;
      if (!/^[a-z_]+$/.test(item.group)) throw new Error('无效的补充评测分组');
      seen.add(item.bvid);
      items.push({ ...item, id: `extra-${items.length + 1}`, group: `proxy_${item.group}` });
    }
  }
  if (!items.length) throw new Error('没有可评测的样本');
  if (items.some(item => !/^BV[0-9A-Za-z]{10}$/.test(item.bvid))) throw new Error('样本编号格式错误');

  const baseline = options.baseline
    ? await import(pathToFileURL(path.resolve(options.baseline, 'src/core/cover_analyzer.js')))
    : null;
  const version = versionOf(EXT_DIR);
  const oldVersion = baseline ? versionOf(options.baseline) : '';
  let labels;
  const results = [];
  const failures = [];
  console.log(`[评测开始] ${items.length} 张封面，使用同一份 OCR 结果比较各档位`);
  for (const item of items) {
    try {
      const buf = await fetchCoverJpegBuffer(item.bvid, item.pic || picByBvid.get(item.bvid));
      const image = jpeg.decode(buf, { useTArray: true });
      const context = {
        titleText: item.title_snapshot || '',
        durationSec: item.metadata?.duration_sec ?? null,
        viewCount: item.metadata?.view ?? null,
        danmakuCount: item.metadata?.danmaku ?? null,
      };
      // 各版本分别走自己的预筛与评分，仅在需要 OCR 时对同一张图识别一次。
      let ocr;
      const cachedEngine = { recognize: () => (ocr ??= engine.recognize(image)) };
      const features = await extractCoverFeatures(image, cachedEngine);
      const decisions = evaluateLevels(evaluateCover, features, context);
      const old = baseline
        ? evaluateLevels(baseline.evaluateCover, await baseline.extractCoverFeatures(image, cachedEngine), context)
        : [];
      const hits = [...old, ...decisions].map(d => d.matched);
      const checkSkipped = features.stage === 'prefilter_skipped' && item.polarity && item.group !== 'block_author';
      const ocrText = checkSkipped ? (await cachedEngine.recognize()).fullText : features.ocrText;
      labels ??= [...levelLabels(oldVersion, old), ...levelLabels(version, decisions)];
      results.push({
        item, result: decisions[1], hits, ocrText, checkSkipped, oldScore: old[0]?.flags.score,
      });
    } catch (err) {
      failures.push(`${item.id} · ${err.message}`);
    }
  }

  if (!results.length) throw new Error(`全部样本失败，首个错误为 ${failures[0]}`);
  const groups = Map.groupBy(results, r => r.item.group);
  const skipped = results.filter(r => r.result.stage === 'prefilter_skipped').length;
  const mean = results.reduce((sum, r) => sum + r.result.metrics.totalMs, 0) / results.length;
  const missing = results.filter(({ item: { metadata: m } }) =>
    ![m?.duration_sec, m?.view, m?.danmaku].every(Number.isFinite)
  ).length;
  const md = [
    `# BiliMosaic v${version} 本地卡片回放`,
    '',
    `有效 ${results.length}/${items.length}，失败 ${failures.length}，时长或互动数据不完整 ${missing}。`,
    `本版图像预筛跳过 ${skipped} 张，平均特征提取用时 ${mean.toFixed(1)} ms。`,
    '基准使用 jpeg-js 解码和当前 OCR 模型。浏览器解码、页面数据与缓存快照可能存在差异。',
    '',
    ...errorSummary(groups, labels),
    '',
    '## 各组折叠数与组内占比',
    '',
    'block 为逐条期望折叠，block_author 为按作者抽样。allow 统计误屏。borderline 和 proxy 分组只观察命中，不计入对错。',
    '',
    `| 分组 | 样本数 | ${labels.join(' | ')} |`,
    `| --- | ---: | ${labels.map(() => '---:').join(' | ')} |`,
  ];
  for (const [group, rows] of groups) {
    const counts = labels.map((_, i) => rows.filter(r => r.hits[i]).length);
    const columns = counts.map(n => `${n}（${(n * 100 / rows.length).toFixed(1)}%）`);
    md.push(`| ${group} | ${rows.length} | ${columns.join(' | ')} |`);
  }
  console.log(md.join('\n'));
  const clean = str => (str || '').replace(/[|\r\n]/g, ' ').replaceAll('<', '&lt;');
  const scoreLabel = baseline ? '得分（基线 → 本版）' : '本版得分';
  md.push('', '## 逐条核验', '', '特征依次为句式、排版、配色、复述、问答截图、图文补充、短句、时长、互动、辅助分修正和抵消。无目标句式时总分为零。带 * 的文字仅供核对预筛，未参与本版打分。', '',
    `| 编号 | 分组 | ${labels.join(' | ')} | ${scoreLabel} | 句意与关系 | 特征 | 封面文字 | 标题 |`,
    `| --- | --- | ${labels.map(() => '---').join(' | ')} | ---: | --- | --- | --- | --- |`);
  for (const { item, result, hits, ocrText, checkSkipped, oldScore } of results) {
    const bd = result.flags.scoreBreakdown;
    const scores = [bd.hook, bd.layout, bd.palette, bd.echo, bd.panel, bd.relation, bd.brevity,
      bd.duration, bd.engagement, bd.supportAdjustment, bd.relief];
    const reason = describeBiliMosaicEvidence(result.flags);
    const score = baseline ? `${oldScore} → ${result.flags.score}` : result.flags.score;
    md.push(`| ${item.id} | ${item.group} | ${hits.map(v => v ? '折叠' : '放行').join(' | ')} | ${score} | ${reason} | ${scores.join('/')} | ${checkSkipped ? '* ' : ''}${clean(ocrText)} | ${clean(item.title_snapshot)} |`);
  }
  if (failures.length) {
    md.push('', '## 未计入分母的失败样本', '', ...failures.map(f => '- ' + clean(f)));
    process.exitCode = 1;
  }
  fs.writeFileSync(REPORT_PATH, md.join('\n') + '\n', 'utf8');
  console.log(`[报告] ${path.relative(REPO_ROOT, REPORT_PATH)}`);
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
