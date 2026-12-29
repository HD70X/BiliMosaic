#!/usr/bin/env node
/**
 * 离线封面识别端到端基准测试脚本
 * 直接复用 extension/src/core/ 下的生产推理代码（Stage 1 配色描边预筛 + Stage 2 PP-OCRv4 ONNX 识字），
 * 在 assets/samples/samples.json 真实样本与 L0 优质 UP 对照集上评测耗时、预筛过滤率、OCR 识字效果与命中明细。
 * 所有缓存缩略图与评测报告均输出至 tmp/scratch/。
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { PpOcrEngine } from '../extension/src/core/ppocr_engine.js';
import { analyzeCoverRgba } from '../extension/src/core/cover_analyzer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(REPO_ROOT, 'extension');
const CACHE_DIR = path.join(REPO_ROOT, 'tmp', 'scratch', 'cover_cache_16x9');
const REPORT_PATH = path.join(REPO_ROOT, 'tmp', 'scratch', 'cover_ocr_benchmark_report.md');

const require = createRequire(path.join(EXT_DIR, 'package.json'));
const jpeg = require('jpeg-js');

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
    [{ hostname: 'space.bilibili.com', pathname: '/9458053' }, false],
  ];
  for (const [loc, expected] of cases) {
    const actual = S.isSupportedListPage(loc);
    if (actual !== expected) {
      throw new Error(`页面范围校验失败: ${JSON.stringify(loc)} 期望 ${expected} 实际 ${actual}`);
    }
  }
  console.log('[OK] selectors.js 页面作用范围校验通过（仅首页推荐与搜索页生效，非目标页豁免）');
}

function toHttpsThumb16x9(rawPic) {
  if (!rawPic) return '';
  let u = rawPic.trim();
  if (u.startsWith('//')) u = `https:${u}`;
  else if (u.startsWith('http://')) u = `https://${u.slice(7)}`;
  const atIdx = u.indexOf('@');
  if (atIdx !== -1) u = u.slice(0, atIdx);
  return `${u}@480w_270h_1c.jpg`;
}

async function fetchCoverJpegBuffer(bvid, picUrl) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const localPath = path.join(CACHE_DIR, `${bvid}.jpg`);
  if (fs.existsSync(localPath) && fs.statSync(localPath).size > 500) {
    return fs.readFileSync(localPath);
  }

  let resolvedPic = picUrl;
  if (!resolvedPic) {
    const apiResp = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000),
    });
    const apiJson = await apiResp.json();
    resolvedPic = apiJson?.data?.pic || '';
  }
  const thumbUrl = toHttpsThumb16x9(resolvedPic);
  if (!thumbUrl) return null;

  const imgResp = await fetch(thumbUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0',
      Referer: 'https://www.bilibili.com/',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!imgResp.ok) return null;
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

  // 构建评测集：
  // 1) 前 18 条用户手选样本（含 allow 反例 sample-0011 与 borderline）
  // 2) 黑名单各不同 UP 主的代表正样本（每号取 1 条高播放代表，覆盖全部 77 个低质账号）
  // 3) L0 优质 UP 主对照集（优先挑标题含问号/疑问词的视频，共 27 个优质账号每号 1 条）
  const evalItems = [];
  const seenBvids = new Set();

  for (const s of samplesData.items.slice(0, 18)) {
    seenBvids.add(s.bvid);
    evalItems.push({
      group: s.polarity === 'allow' ? 'allow_handpicked' : s.polarity === 'borderline' ? 'borderline_handpicked' : 'block_handpicked',
      id: s.id,
      bvid: s.bvid,
      author: s.metadata?.up_name || '手选样本',
      title: s.title_snapshot || '',
      pic: picByBvid.get(s.bvid) || '',
    });
  }

  const seenBlockMids = new Set();
  for (const s of samplesData.items.slice(18)) {
    if (s.polarity !== 'block' || seenBvids.has(s.bvid)) continue;
    const mid = s.metadata?.up_mid;
    if (mid && seenBlockMids.has(mid)) continue;
    if (mid) seenBlockMids.add(mid);
    seenBvids.add(s.bvid);
    evalItems.push({
      group: 'block_blacklist_ups',
      id: s.id,
      bvid: s.bvid,
      author: s.metadata?.up_name || '',
      title: s.title_snapshot || '',
      pic: picByBvid.get(s.bvid) || '',
    });
  }

  const l0Names = [
    '李永乐老师官方', 'Linvo说宇宙', '李论科学', '波士顿圆脸', '马督工', '敖厂长',
    '老番茄', '文曰小强', '科幻Fans布玛', '戴锦华讲电影', '木鱼水心', '老孙聊游戏',
    '我的样子平平无奇', '皮儿威-', '都说先生', '文西与阿漆', '拧不动啊真拧不动',
    '老片复盘半只猫', '啊粥粥啊粥', '穿毛裤的小拉泽', '月巴哥GO', '哇塞几张',
    '姬一元', '咻咻满', '小琨爱小蛊', '止戈电影',
  ];
  const uploadsByAuthor = new Map();
  for (const u of uploads) {
    if (!uploadsByAuthor.has(u.author)) uploadsByAuthor.set(u.author, []);
    uploadsByAuthor.get(u.author).push(u);
  }
  for (const name of l0Names) {
    const list = (uploadsByAuthor.get(name) || []).sort((a, b) => (b.play || 0) - (a.play || 0));
    if (!list.length) continue;
    const qPick = list.find((u) => /[?？]|为什么|为何|如何|怎么/.test(u.title || ''));
    const pick = qPick || list[0];
    if (seenBvids.has(pick.bvid)) continue;
    seenBvids.add(pick.bvid);
    evalItems.push({
      group: 'control_L0_quality',
      id: 'L0',
      bvid: pick.bvid,
      author: pick.author,
      title: pick.title || '',
      pic: pick.pic || '',
    });
  }

  console.log(`[评测开始] 共计 ${evalItems.length} 张真实 16:9 视频封面（正在拉取/读取本地缓存）...`);

  const results = [];
  for (const item of evalItems) {
    try {
      const buf = await fetchCoverJpegBuffer(item.bvid, item.pic);
      if (!buf) continue;
      const rgba = jpeg.decode(buf, { useTArray: true });
      // 按日常默认两级级联模式运行（预筛通过才调 OCR），对前 18 条手选样本额外记录强制完整 OCR 结果以核验识字质量
      const cascadeRes = await analyzeCoverRgba(rgba, engine, {
        forceOcr: false,
        titleText: item.title,
      });
      let fullOcrText = cascadeRes.headlineText || cascadeRes.ocrText;
      if (item.group.endsWith('_handpicked') && cascadeRes.stage === 'prefilter_skipped') {
        const forced = await analyzeCoverRgba(rgba, engine, {
          forceOcr: true,
          titleText: item.title,
        });
        fullOcrText = forced.headlineText || forced.ocrText;
      }
      results.push({ ...item, res: cascadeRes, fullOcrText });
    } catch (err) {
      console.warn(`[WARN] ${item.bvid} 处理失败:`, err.message);
    }
  }

  const byGroup = {};
  for (const r of results) {
    if (!byGroup[r.group]) {
      byGroup[r.group] = { total: 0, prefilterSkipped: 0, ocrRan: 0, matched: 0, totalMs: 0, hits: [] };
    }
    const g = byGroup[r.group];
    g.total++;
    if (r.res.stage === 'prefilter_skipped') g.prefilterSkipped++;
    else g.ocrRan++;
    if (r.res.matched) {
      g.matched++;
      g.hits.push(r);
    }
    g.totalMs += r.res.metrics.totalMs;
  }

  const totalCount = results.length;
  const totalSkipped = results.filter((r) => r.res.stage === 'prefilter_skipped').length;
  const totalMsAll = results.reduce((a, r) => a + r.res.metrics.totalMs, 0);

  console.log('\n================ 离线两级级联识别实测汇总 ================');
  console.log(
    `总测封面: ${totalCount} 张 | Stage-1 像素预筛直接跳过: ${totalSkipped} 张 (${((totalSkipped / totalCount) * 100).toFixed(1)}%) | 平均单张耗时: ${(totalMsAll / totalCount).toFixed(1)} ms`
  );
  for (const [gName, g] of Object.entries(byGroup)) {
    console.log(
      `- ${gName}: 共 ${g.total} 张 | 进 OCR ${g.ocrRan} 张 | 命中「白/黄/红描边+疑问句式」 ${g.matched} 张 (${((g.matched / g.total) * 100).toFixed(1)}%) | 均耗 ${(g.totalMs / g.total).toFixed(1)} ms`
    );
  }

  const mdLines = [
    '# V1.6 离线封面+标题联合识别（含浅柠檬奶黄双色、移除非典型“如何”设问与英文海报防串色）真实样本实测报告',
    '',
    `- **评测总数**：${totalCount} 张真实 B 站 16:9 封面（480×270）`,
    `- **Stage-1 配色描边预筛直接放行率**：${totalSkipped}/${totalCount}（**${((totalSkipped / totalCount) * 100).toFixed(1)}%** 的无关封面在 ~2ms 内直接放行，无需触发 ONNX OCR）`,
    `- **两级级联平均单卡总耗时**：**${(totalMsAll / totalCount).toFixed(1)} ms / 张**`,
    '',
    '## 1. 分组统计',
    '',
    '| 样本分组 | 封面数 | 预筛跳过 (~2ms) | 进入离线 OCR | 命中打码数 | 命中率 | 平均耗时 |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const [gName, g] of Object.entries(byGroup)) {
    mdLines.push(
      `| \`${gName}\` | ${g.total} | ${g.prefilterSkipped} | ${g.ocrRan} | **${g.matched}** | ${((g.matched / g.total) * 100).toFixed(1)}% | ${(g.totalMs / g.total).toFixed(1)} ms |`
    );
  }

  mdLines.push('', '## 2. 命中「白/黄/红描边 + 疑问句式/疑问词」的封面明细', '');
  mdLines.push('| 分组 | BV号 | UP主 | 命中变体 / 疑问触发 | 本地离线 OCR 提取封面文字 | 视频标题 | 耗时 |');
  mdLines.push('| :--- | :--- | :--- | :--- | :--- | :--- | ---: |');
  for (const r of results.filter((x) => x.res.matched)) {
    const fl = r.res.flags;
    const srcTag = fl.questionSource === 'title' ? '标题' : '封面';
    const variantInfo = `${fl.styleVariant || '-'} / ${srcTag}:${fl.questionTrigger || '?'}`;
    mdLines.push(
      `| \`${r.group}\` | \`${r.bvid}\` | ${r.author} | \`${variantInfo.replace(/\|/g, '｜')}\` | **${(r.res.headlineText || r.res.ocrText).replace(/\|/g, '｜')}** | ${r.title.replace(/\|/g, '｜')} | ${r.res.metrics.totalMs} ms |`
    );
  }

  mdLines.push('', '## 3. 前 18 条手选样本离线 OCR 封面文字提取逐条核验', '');
  mdLines.push('| 样本ID | 极性 | BV号 | 规则命中 | 五项指标 `[白/黄/红/描边/问]` | 离线 PP-OCRv4 提取封面文字 |');
  mdLines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
  for (const r of results.filter((x) => x.group.endsWith('_handpicked'))) {
    const fl = r.res.flags;
    const strokeLabel = fl.hasRedStroke ? '红边✓' : fl.hasBlackStroke ? '黑边✓' : '边✗';
    const qOk = Boolean(fl.hasQuestionIntent ?? fl.endsWithQuestion);
    const qLabel = fl.questionSource === 'title' ? '题' : '问';
    const tag = `白${fl.hasWhiteText ? '✓' : '✗'} 黄${fl.hasYellowText ? '✓' : '✗'} 红${fl.hasRedText ? '✓' : '✗'} ${strokeLabel} ${qLabel}${qOk ? '✓' : '✗'}`;
    mdLines.push(
      `| ${r.id} | ${r.group.split('_')[0]} | \`${r.bvid}\` | ${r.res.matched ? '**命中**' : '未命中'} | ${tag} | ${(r.fullOcrText || '(无封面文字)').replace(/\|/g, '｜')} |`
    );
  }

  fs.writeFileSync(REPORT_PATH, mdLines.join('\n') + '\n', 'utf8');
  console.log(`\n[OK] 详细评测报告已写入: ${path.relative(REPO_ROOT, REPORT_PATH)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
