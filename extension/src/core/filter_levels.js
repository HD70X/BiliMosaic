// 内容脚本是经典脚本，弹窗和后台是 ES 模块。三处共用同一组阈值和默认值。
(() => {
  const levels = {
    light: { key: 'light', label: '轻度', threshold: 112, hint: '只折叠多项特征都很明显的内容，优先减少误屏。' },
    medium: { key: 'medium', label: '中等', threshold: 96, hint: '综合句式、封面排版和图文重复程度，适合日常浏览。' },
    full: { key: 'full', label: '全量', threshold: 86, hint: '也折叠部分疑似模板的内容，可能误屏正常科普。' },
  };
  for (const level of Object.values(levels)) Object.freeze(level);
  globalThis.getBiliMosaicLevel = key =>
    typeof key === 'string' && Object.hasOwn(levels, key) ? levels[key] : levels.medium;
  const evidence = {
    reported: '间接转述', explanation: '因果解释', answer: '已答复', preview: '预告',
    echo: '复述', panel: '问答截图', origin_contrast: '溯源反差', measurement_contrast: '量值对比',
  };
  globalThis.describeBiliMosaicEvidence = (flags = {}) =>
    [...new Set([evidence[flags.languageContext], evidence[flags.relation]])].filter(Boolean).join(' · ');
  globalThis.getBiliMosaicCriteria = (flags = {}) => {
    const bd = flags.scoreBreakdown || {};
    let label = '句式';
    if (flags.showcase) label = '演示';
    else if (!bd.hook && flags.languageContext) label = evidence[flags.languageContext];
    else if (flags.hookType === 'controversy_topic') label = '争议点';
    else if (flags.hookType === 'pseudo_science') label = '断言';
    else if (flags.questionSource === 'title') label = '标题问';
    else if (flags.questionSource === 'cover') label = '封面问';
    else if (flags.questionSource === 'combined') label = '组合问';
    return [
      { label: '排版', active: bd.layout, kind: 'white' },
      { label: '配色', active: bd.palette, kind: 'yellow' },
      { label: bd.relation || flags.relation === 'answer' ? evidence[flags.relation] : '复述',
        active: bd.echo || bd.relation || flags.relation === 'answer', kind: 'stroke' },
      { label: '问答', active: bd.panel, kind: 'red' },
      { label, active: flags.hasQuestionIntent || flags.showcase || flags.languageContext, kind: 'hook' },
    ];
  };
})();
