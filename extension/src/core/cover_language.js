/** 只处理卡片文字。保留分句边界，避免把标题、封面的无关片段拼成同一个设问。 */
const STRIP = /[\s\p{P}\p{S}]+/gu;
const DEPENDENT_WHY =
  /(?:(?<reported>当(?:有人|别人|大家|朋友|同事|网友|孩子|老师|他|她|你|人们)问(?:我|起我|我们|你|他|她)?|(?:有人|别人|朋友|网友|同事)问(?:过)?我)[，,：:「“"]*|(?:这|那)(?:也|就|正|才|便|恰恰){1,3}是(?:我|你|他|她|它|我们|他们)?|我(?:们)?(?:终于|这才|才|现在才|总算|后来才)?(?:明白|弄懂|想通|知道|理解)了?)(?:为什么|为啥|为何|因何|为毛)(?<body>[^，,。；;！!？?❓❔]+)[？?❓❔]?/gu;

// “这就是为啥…”与“当别人问我为什么…”只在所在分句内消解疑问词。
// 用去空白后的文本匹配跨 OCR 行的短语，再映射回原文，保留行界与其余标点。
export function questionContext(raw) {
  const compact = raw.replace(/\s/g, '');
  const matches = [...compact.matchAll(DEPENDENT_WHY)];
  if (!matches.length) return { text: raw, context: '' };
  let context = '';
  let cursor = 0;
  let text = '';
  const offsets = [];
  for (let i = 0; i < raw.length; i++) {
    if (!/\s/.test(raw[i])) offsets.push(i);
  }
  for (const match of matches) {
    const body = match.groups.body.replace(STRIP, '');
    if (!body || /^(?:吗|呢|呀|啊|么)$/.test(body)) continue;
    const start = offsets[match.index];
    const end = offsets[match.index + match[0].length - 1] + 1;
    text += raw.slice(cursor, start) + raw.slice(start, end).replace(/[^\n]/g, ' ');
    cursor = end;
    context ||= match.groups.reported ? 'reported' : 'explanation';
  }
  return { text: text + raw.slice(cursor), context };
}

// “为啥”“为何”“为什么”使用同一标准。程度、反常、普遍化或悬念预告才增强设问。
const STRONG_QUESTION =
  /凭啥|凭什么|图个?啥|图什么|咋回事|(?:到底|究竟)(?!.{0,2}如何).{0,6}(?:有多|多[大强狠深高惨难贵快重黑乱恐怖可怕神秘夸张离谱神奇低猛牛绝豪华]|长什么样|长啥样|发生了什么|藏着什么|是什么|是啥|图什么|凭什么|为什么|怎么回事)|为什么.{0,14}(?:这么|那么|如此|少见|罕见|没人|不敢|不能|不会|不愿|全都|几乎都|全都是|突然|偏偏|总是|非要)/;
const SUSPENSE = /只因|真相竟|结果让人|结局让人|知道真相后|真相(?:让人|令人|颠覆)|绝对想不到/;
const PREVIEW = /真相(?!是|在于)|看完|(?:隐藏|藏着).{0,4}(?:细节|秘密)|看得.{0,3}(?:冒冷汗|头皮发麻)|竟然是这样|你知道几个|第\d+个|太可怕|太离谱|(?:一次|一口气|\d+分钟)(?:看懂|讲清|带你|了解)|(?:都有了|终于有了|给你)答案|(?:揭秘|揭开|带你看|一文看懂)|(?:答案|原因)(?:就|全|都)?藏?在(?:视频|结尾|最后|片尾|后面)/;

export function isPreview(text) {
  return PREVIEW.test(text) || SUSPENSE.test(text);
}

export function hasStrongQuestion(text) {
  return text.split(/[。；;！!？?❓❔]/u).some(part => {
    const clean = part.replace(STRIP, '').replace(/为啥|为何|为毛/g, '为什么');
    return STRONG_QUESTION.test(clean) || SUSPENSE.test(clean);
  });
}

// 相邻字对的重合度。共同疑问词不作主题，同一句问话也不重复计两种图文关系。
export function sharesTopic(headline, title) {
  if (!headline || !title) return false;
  function pairs(text) {
    const clean = text.toLowerCase().replace(STRIP, '')
      .replace(/为什么|是什么|究竟|到底|为啥|为何|怎么|什么/g, '');
    const result = new Set();
    for (let i = 1; i < clean.length; i++) result.add(clean.slice(i - 1, i + 1));
    return result;
  }
  const a = pairs(headline);
  const b = pairs(title);
  const size = Math.min(a.size, b.size);
  if (size < 3) return false;
  let shared = 0;
  for (const pair of a) if (b.has(pair)) shared++;
  return shared >= 3 && (shared / size >= 0.48 || shared >= 7);
}

// 极短定义问句缺少足够字对。只认可同一明确主语及相同问法，容纳 OCR 的分行顺序。
export function repeatsDefinition(headline, title) {
  const subject = text => {
    const clause = text.toLowerCase().split(/[，,。；;！!？?❓❔_]/u)[0].replace(STRIP, '');
    return clause.match(/^(?:到底|究竟)?([\u4e00-\u9fffa-z0-9]{1,6}?)(?:到底|究竟)?是(?:什么|啥)$/)?.[1];
  };
  const topic = subject(headline);
  return Boolean(topic && !/^(?:这|那|它|他|她|到底|究竟)$/.test(topic) && topic === subject(title));
}

export function givesReason(title) {
  // 因果词在另一个问题之前只是铺垫。只检查最后一次提问之后给出的答案。
  const tail = title.split(/[？?❓❔]/u).at(-1).trim();
  const cause = tail.match(/(?:^|[，,。；;！!])\s*(?:是?因为|这是由于|原因(?:在于|是)|关键(?:在于|是)|答案是|真相是)/u);
  if (!cause) return false;
  const answer = tail.slice(cause.index + cause[0].length).replace(STRIP, '');
  return answer.length >= 3 && !/^(?:这个|这点|这样|什么|啥|谁|一个字)/.test(answer) &&
    !/为什么|为何|为啥|究竟|到底/.test(answer) && !isPreview(answer);
}

// 创作说明需要演示语境和具体做法，题材名和“演示”字样本身均不足以豁免。
export function explainsProcess(title) {
  return /实机|演示|自制|制作过程|开发日志|幕后|我用/.test(title) &&
    /(?:用|通过|利用|复用|借助).{2,16}(?:实现|制作|做出|搭出|拼出|画出|建成|还原|生成|重建|构建|渲染)/.test(title) &&
    !isPreview(title);
}

const ORIGIN = /(?:全网|全球|全世界|所有人|人人|大家)(?:都|几乎都)(?:在|爱|会|常)?用的?(.{2,22}?)(?:当年|最初|原本|起初|一开始)(?:竟然?|却)?(?:只是|不过是)/;
const COMPARISON = /(.{2,16}?(?:重量|质量|体积|大小|长度|速度|能量|温度|寿命|厚度|价格)).{0,6}(?:竟然?不如|还不如|竟然?比不上|竟然?还没|还没)(?:一|半|个)/;
const QUANTITY_QUESTION = /\d+(?:\.\d+)?\s*(?:毫|厘|千|公)?(?:克|米|升|斤|吨|秒|度|元|岁|年|焦|[km]?g|[cmk]?m)\s*[？?❓❔]/iu;

// 比较具体的对象。封面可能另有角标、数字和背景文字，不能用整段重合率代替对象核对。
export function pairedTemplate(headline, title, coverAsks, titleAsks) {
  if (!headline || !title) return '';
  // 保留数字之间的点，避免 1.23 和 12.3 被合并成同一对象。
  const normalize = text => text.toLowerCase().replace(/(?<=\d)\.(?=\d)/g, '点').replace(STRIP, '');
  const clean = normalize(title);
  const cover = normalize(headline);
  if (coverAsks) {
    const origin = clean.match(ORIGIN);
    if (origin && cover.includes(origin[1])) return 'origin_contrast';
  } else if (!titleAsks && /[?？❓❔]/u.test(title) && QUANTITY_QUESTION.test(headline)) {
    const contrast = clean.match(COMPARISON);
    if (contrast && cover.includes(contrast[1])) return 'measurement_contrast';
  }
  return '';
}
