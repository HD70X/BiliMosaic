/**
 * 封面 + 视频标题 + 时长/互动密度 四层综合离线识别引擎 (V1.7)
 * - Layer 0：官方广告前置豁免、本地白名单与非营销体裁护栏（时评、深度解读/评测、第一人称实操/挑战、辟谣鉴定）
 * - Layer 1：全特征文字候选 OCR 提取 + 语义意图三级分层（强营销空壳设问 / 标准疑问句 / 争议点直陈与具体命题抛出）
 * - Layer 2：多维正向证据聚合（设问主轴 + 弹性视觉权重 [强双色 / 单色暖调大字 / 单色纯白强调大字] + 短视频时长加权 + 双端同句复读 + 低弹幕快餐比）
 * - Layer 3：争议直陈与深度内容反向甄别（完整事实前置推演、问后直接亮明观点、长视频与高弹幕社区讨论、专有作品标的抵消）
 */

import { preFilterCoverStyle, verifyBoxesTypographyStyle } from './cover_color_stroke.js';

export const MASK_SCORE_THRESHOLD = 100;

const STRIP_PUNCT_AND_SPACE_RE = /[\s\p{P}\p{S}]+/gu;
const QUESTION_MARK_RE = /[?？]/;
const VALID_CONTENT_CHAR_RE = /[\u4e00-\u9fff]|[A-Za-z0-9]{2,}/;
const CJK_CHARS_RE = /[\u4e00-\u9fff]/g;
const NAMED_WORK_BOOKMARK_RE = /《[^》]{1,24}》/;

// 1. 直白因果/反诘核心疑问词（忽略标点符号，封面与视频标题通用）
const WHY_INTERROGATIVE_RE = /(?:为什么|为啥|凭啥|凭什么|为何|因何|何以|为毛)/;

// 1.5 强营销空壳设问特征（口语短促猎奇归因、强程度/真相悬念挖空、反常识普遍化归因钩子）
const STRONG_MARKETING_QUESTION_RE =
  /(?:为啥|凭啥|凭什么|为毛|图啥|图什么|咋回事)|(?:到底|究竟)(?!.{0,2}如何).{0,6}(?:有多|多[大强狠深高惨难贵快重黑乱恐怖可怕神秘夸张离谱神奇低猛牛绝豪华]|长什么样|长啥样|发生了什么|藏着什么|是什么|是啥|图什么|图啥|凭什么|凭啥|为什么|为啥|怎么回事|咋回事)|(?:为什么|为何).{0,14}(?:这么|那么|如此|少见|罕见|没人|不敢|不能|不会|不愿|全都|几乎都|全都是|突然|偏偏|总是|非要)|(?:只因|真相竟|结果让人|结局让人|知道真相后)/;

// 2. 封面高频模板悬念/方式/列举设问短语（忽略标点，排除“如何”非典型设问、“不怎么/无论怎么”及孤立“有多…”反问）
const RHETORICAL_INTERROGATIVE_RE =
  /(?:到底|究竟)(?!.{0,2}如何).{0,6}(?:有多|多[大强狠深高惨难贵快重黑乱恐怖可怕神秘夸张离谱神奇低猛牛绝豪华]|长什么样|长啥样|是|在|会|能|图|凭|为|怎|谁|哪|啥|什么|吗|呢)|(?<!不|没|无论|不管|再)(?:怎么|怎样|咋)(?:回事|办|处理|解决|知道|应对|做到|选|活|破|看|死|输|赢|打|防|逃|治|救|变|来|去|走|样|还|敢|不|没|会|能|可能|成了|变成)|(?:整了|干了|做了|犯了|说了|经历了|留下了|藏着|隐藏了|搞了|出了|闹出|搞出|玩出|都有|有|存在|包含|需要|具备)哪些|哪个(?:更|最|对)/;

// 2.5 封面带显式问号（? / ？）时的语法设问词校验（取消纯陈述争议点+裸问号直通，排除“如何”非典型设问）
const COVER_EXPLICIT_Q_GRAMMAR_RE =
  /哪些|哪[几类种个位款条座家所里儿]|(?<!没|无|不|无论|不管|不论|任何)(?:什么|啥)|有何|何去何从|何在|(?<!不|没|无论|不管)(?:怎么|怎样|咋)|怎(?:会|就|能|敢|肯)|多少|多久|多远|多长|几[个种次位天年岁代成层步招家条项款]|(?:输|错|强|难|差|好|妙|贵|赢|卡|败|胜|弱|坑|神|牛|绝)在哪|在哪(?:里|儿)?|去哪(?:了|里|儿)?|哪儿?来的|谁|是不是|能不能|会不会|有没有|行不行|对不对|好不好|值不值|敢不敢|算不算|是真是假|能否|是否|可否|(?:吗|么|吧)$/;

// 3. 封面句末无问号疑问收尾（排除“如何…呢”）
const TRAILING_INTERROGATIVE_RE =
  /(?:图什么|图啥|靠什么|靠啥|怕什么|怕啥|缺什么|缺啥|算什么|算啥|是什么|是啥|有什么|有啥|干什么|干啥|吃什么|吃啥|用什么|用啥|会发生什么|会发生啥|意味着什么|长什么样|长啥样|什么样|啥样|叫什么|叫啥|选什么|选啥|输在哪|错在哪|强在哪|难在哪|差在哪|好在哪|妙在哪|贵在哪|赢在哪|卡在哪|去哪了|去了哪|在哪|哪里|是谁|谁更强|谁更狠|谁厉害|能撑多久|能活多久|有多远|有多少|毁了多少|对不对|是不是|能不能|会不会|敢不敢|行不行|值不值|好不好|是真是假)$|(?<!干)吗$|(?:[什么啥谁哪怎多几]|(?<!如)何).{0,6}呢$/;

// 4. 视频标题兜底核心反问模式（排除“如何”及“到底是如何…”过程句）
const TITLE_FALLBACK_RHETORICAL_RE =
  /(?:到底|究竟)(?!.{0,2}如何).{0,6}(?:有多|多[大强狠深高惨难贵快重黑乱恐怖可怕神秘夸张离谱神奇低猛牛绝豪华]|长什么样|长啥样|是|在|会|能|图|凭|为|怎|谁|哪|啥|什么|吗|呢)|(?<!不|没|无论|不管|再)(?:怎么|怎样|咋)(?:回事|办|处理|解决|应对|知道自己|会这样)/;

// 4.5 全卡级与标题级防误伤护栏
// 护栏 A（全卡级）：排除时评观点体、长视频深度评测/拉片解读体、第一人称实操分享/自我挑战实况（兼容句首 Emoji 与短栏目框混排，不剥离普通正文或数字）及辟谣鉴定栏目
const GLOBAL_NON_WASH_EXCLUSION_RE =
  /(?:如何|怎么|怎样)看待|(?:全面|深度|逐帧|拉片|硬核|全方面|详细)(?:解读|解析|剖析|复盘|拆解|对比评测|评测)|我是(?:如何|怎么)|我(?:如何|怎么)(?:用|做|手搓|实现|完成)|(?:^|[】\]\s，,！!。：:]|^[\p{Extended_Pictographic}\uFE0F\s]*(?:(?:【[^】]{1,16}】|\[[^\]]{1,16}\])[\p{Extended_Pictographic}\uFE0F\s]*)*)我(?:能|能够|能否|可以|还能|真的能).{1,28}(?:吗|么|[?？])|^[\p{Extended_Pictographic}\uFE0F\s]*(?:(?:【[^】]{1,16}】|\[[^\]]{1,16}\])\s*)*我(?!们)[^?？!！，,。]{1,12}(?:怎么这么|咋这么)|鉴定网络.{0,8}(?:热门|视频|言论|传言|谣言|科普|军事|生物|医学|科学)|网络热门.{0,6}鉴定/u;
// 护栏 B：排除表否定感叹的“谁”字反诘习语（如“输给越南还能输谁？”“谁敢说…”）
const TITLE_RHETORICAL_WHO_EXCLUSION_RE =
  /还能.{0,4}谁|舍我其谁|谁(?:不知道|懂啊|能想到|曾想|敢信|敢说|说)/;
// 护栏 C：排除句中惊叹追问后接第一人称主观转折的正常解说（如“吃播界‘神人糖果’？可是我觉得很神圣啊！”）
const TITLE_PERSONAL_REBUTTAL_AFTER_Q_RE =
  /^[，,\s]*(?:可是|但是|但|其实|不过)?我(?:觉得|认为|却|个人)/;
// 问号后悬念尾巴排除（防止把“只因旁边霸气的标语”“真相令人意外”误当成正经破题结论）
const CLICKBAIT_TAIL_AFTER_Q_RE =
  /(?:只因|真相|结果让人|结局让人|看完|竟然是这样|你知道几个|第\d+个|绝对想不到|太可怕|太离谱)/;

// 带问号（? / ？）的直起自问自答疑问子句语法特征（拒绝无疑问词的纯争议陈述回声问，且不将“如何”作为设问词）
const TITLE_EXPLICIT_Q_PATTERNS = [
  { reason: 'title_which_listicle', re: /哪些|哪[几类种个位款条座家所]|都有那些/ },
  { reason: 'title_what_question', re: /(?<!没|无|不|无论|不管|不论|任何)(?:什么|啥)|有何|何去何从|何在/ },
  {
    reason: 'title_how_question',
    re: /(?<!不|没|无论|不管)(?:怎么|怎样|咋)|怎(?:会|就|能|敢|肯)/,
  },
  {
    reason: 'title_degree_quantity_question',
    re: /多少|多久|多远|多长|多大|多高|多深|多低|多重|多快|多慢|多贵|多难|多惨|多强|多狠|多猛|多牛|多绝|多恐怖|多可怕|多夸张|多离谱|多神秘|多豪华|多危险|多残忍|有多[\u4e00-\u9fff]{1,6}|几[个种次位天年岁代成层步招家条项款]/,
  },
  {
    reason: 'title_who_where_question',
    re: /(?:输|错|强|难|差|好|妙|贵|赢|卡|败|胜|弱|坑|神|牛|绝)在哪|在哪(?:里|儿)?|去哪(?:了|里|儿)?|哪儿?来的|谁/,
  },
  {
    reason: 'title_polar_question',
    re: /是不是|能不能|会不会|有没有|行不行|对不对|好不好|值不值|敢不敢|算不算|成不成|真不真|疼不疼|怕不怕|服不服|香不香|冤不冤|亏不亏|是真是假|孰强孰弱|孰优孰劣|能否|是否|可否/,
  },
  { reason: 'title_yesno_particle', re: /(?:吗|么|吧)$/ },
];

// 省略问号但语法上明确属于自问自答的疑问标题（排除“如何”非典型设问）
const TITLE_UNMARKED_SELF_QA_RE =
  /(?:整了|干了|做了|犯了|说了|经历了|留下了|藏着|隐藏了|搞了|出了|闹出|搞出|玩出|都有|有|存在|包含|需要|具备|盘点.{0,8})哪些|(?:怎么才能|怎样才能).{2,}|(?:是什么体验|是什么概念|是什么感觉|是什么水平|是什么下场|是什么结局|是什么原理|有什么后果|有什么讲究|有什么漏洞|有什么区别|会发生什么|意味着什么|能撑多久|能活多久)$|(?<!干)吗$/;

// 5. 非疑问类的「Vibe 伪科普 / 身体警报 / 反常识辟谣断言体」高置信句式
const PSEUDO_SCIENCE_HOOK_RE =
  /vibe知识|知识大赏|冷知识大赏|科普大赏|身体警报|身体的警报|身体求救|大脑警报|生理警报|健康警报|求救信号|危险信号|预警信号|衰老信号|变老的信号|\d+[个种大]信号|身体发出的.{0,6}信号|过载熔断|熔断保护|大脑的骗局|人体的bug|不是有人想你|不是你想的那样|并不是你想的|不是迷信|不是巧合|不是错觉|别再以为|以为正常其实|你以为.{1,10}其实|你其实(?:严重|已经|根本|一直|并不|从没|从来)|其实你(?:从来没|从没|根本没|一直|已经|严重)|你从来没(?:有)?真正/i;

function matchInterrogativePattern(rawText, cleanText, hasExplicitQ = false) {
  const hasValidChars = VALID_CONTENT_CHAR_RE.test(cleanText);
  if (!hasValidChars) return null;

  const whyMatch = cleanText.match(WHY_INTERROGATIVE_RE);
  if (whyMatch) {
    return { reason: 'why_keyword', trigger: whyMatch[0] };
  }

  const rhetMatch = cleanText.match(RHETORICAL_INTERROGATIVE_RE);
  if (rhetMatch) {
    return { reason: 'rhetorical_phrase', trigger: rhetMatch[0] };
  }

  if (cleanText.length >= 3) {
    const trailMatch = cleanText.match(TRAILING_INTERROGATIVE_RE);
    if (trailMatch) {
      return { reason: 'trailing_interrogative', trigger: trailMatch[0] };
    }
  }

  if (hasExplicitQ || QUESTION_MARK_RE.test(rawText)) {
    const qGramMatch = cleanText.match(COVER_EXPLICIT_Q_GRAMMAR_RE);
    if (qGramMatch) {
      if (
        qGramMatch[0] === '谁' &&
        TITLE_RHETORICAL_WHO_EXCLUSION_RE.test(cleanText)
      ) {
        return null;
      }
      return { reason: 'cover_interrogative_question', trigger: qGramMatch[0] };
    }
  }

  return null;
}

/**
 * 判断提取出的封面主排版文字是否具备发问意图（区分挖空设问与纯争议命题直陈）
 */
export function checkCoverQuestionIntent(lines) {
  if (!lines || lines.length === 0) {
    return {
      hasQuestionIntent: false,
      endsWithQuestion: false,
      hasControversyPitch: false,
      questionSource: '',
      questionReason: '',
      questionTrigger: '',
      headlineText: '',
      matchedLine: '',
    };
  }

  const maxH = Math.max(...lines.map((l) => l.rect.height));
  const primaryLines = lines.filter(
    (l) => l.rect.height >= maxH * 0.26 && l.text.trim().length > 0
  );
  const targetLines = primaryLines.length > 0 ? primaryLines : lines;
  const headlineText = targetLines.map((l) => l.text.trim()).join(' ');

  let explicitQuestionMark = false;
  for (const line of targetLines) {
    const raw = line.text.trim();
    const clean = raw.replace(STRIP_PUNCT_AND_SPACE_RE, '');
    if (VALID_CONTENT_CHAR_RE.test(clean) && QUESTION_MARK_RE.test(raw)) {
      explicitQuestionMark = true;
    }
  }

  const joinedClean = headlineText.replace(STRIP_PUNCT_AND_SPACE_RE, '');
  if (GLOBAL_NON_WASH_EXCLUSION_RE.test(headlineText)) {
    return {
      hasQuestionIntent: false,
      endsWithQuestion: explicitQuestionMark,
      hasControversyPitch: false,
      questionSource: '',
      questionReason: '',
      questionTrigger: '',
      headlineText,
      matchedLine: '',
    };
  }

  for (const line of targetLines) {
    const raw = line.text.trim();
    const clean = raw.replace(STRIP_PUNCT_AND_SPACE_RE, '');
    const hit = matchInterrogativePattern(raw, clean);
    if (hit) {
      return {
        hasQuestionIntent: true,
        endsWithQuestion: explicitQuestionMark,
        hasControversyPitch: false,
        questionSource: 'cover',
        questionReason: hit.reason,
        questionTrigger: hit.trigger,
        headlineText,
        matchedLine: raw,
      };
    }
  }

  const joinedHit = matchInterrogativePattern('', joinedClean, explicitQuestionMark);
  if (joinedHit) {
    return {
      hasQuestionIntent: true,
      endsWithQuestion: explicitQuestionMark,
      hasControversyPitch: false,
      questionSource: 'cover',
      questionReason: joinedHit.reason,
      questionTrigger: joinedHit.trigger,
      headlineText,
      matchedLine: headlineText,
    };
  }

  return {
    hasQuestionIntent: false,
    endsWithQuestion: false,
    hasControversyPitch: explicitQuestionMark,
    questionSource: '',
    questionReason: explicitQuestionMark ? 'controversy_proposition' : '',
    questionTrigger: '',
    headlineText,
    matchedLine: '',
  };
}

/**
 * 剥离视频标题首尾的栏目框（如【神奇的二旦】【冥将风云34】）、分段标记与话题标签，提取核心句干
 */
export function extractTitleCoreSentence(rawTitle) {
  let s = rawTitle.trim();
  s = s.replace(/#[^\s#【】]+/g, ' ').trim();
  s = s
    .replace(
      /(?:\s*(?:｜[^｜|]{1,18}|\|[^｜|]{1,18}|【[^】]{1,20}】|\[[^\]]{1,20}\]|（\d+\/\d+[^）]*）|\(\d+\/\d+[^)]*\)|_[A-Za-z0-9_]+))+\s*$/u,
      ''
    )
    .trim();
  s = s
    .replace(/^[\s🎬🔥⚡💡❓❗\p{Extended_Pictographic}\uFE0F]*(?:(?:【[^】]{1,16}】|\[[^\]]{1,16}\])[\s\p{Extended_Pictographic}\uFE0F]*)+/u, '')
    .replace(/^[\s🎬🔥⚡💡❓❗\p{Extended_Pictographic}\uFE0F]+/u, '')
    .trim();
  return s;
}

/**
 * 分析标题中的“争议事实直陈前置”与“问后直接亮观点”非营销特征
 */
function analyzeTitleDiscourseStructure(rawTitle) {
  const core = extractTitleCoreSentence(rawTitle);
  if (!core) {
    return {
      core: '',
      coreClean: '',
      hasSubstantiveFactLead: false,
      hasPostQuestionThesis: false,
      hasControversyQuestionMark: false,
    };
  }

  const coreClean = core.replace(STRIP_PUNCT_AND_SPACE_RE, '');
  let hasSubstantiveFactLead = false;
  let hasPostQuestionThesis = false;
  const hasQ = QUESTION_MARK_RE.test(core);

  if (/[!！]/.test(core)) {
    const firstExclamIdx = core.search(/[!！]/);
    const firstQIdx = hasQ ? core.search(QUESTION_MARK_RE) : Infinity;
    if (firstExclamIdx !== -1 && firstExclamIdx < firstQIdx) {
      const beforeExclamClean = core.slice(0, firstExclamIdx).replace(STRIP_PUNCT_AND_SPACE_RE, '');
      const beforeQClean = Number.isFinite(firstQIdx)
        ? core.slice(0, firstQIdx).replace(STRIP_PUNCT_AND_SPACE_RE, '')
        : beforeExclamClean;
      // 完整事实/看点陈述（>=7 字，如“中国新航母弹射器竟然是歪的！轨道长度大幅提升，…”），区别于“泰柬局势！”等 2~6 字短话题头
      if (beforeExclamClean.length >= 7 || beforeQClean.length >= 12) {
        hasSubstantiveFactLead = true;
      }
    }
  }

  if (hasQ) {
    const qParts = core.split(/[?？]+/);
    const tail = (qParts[qParts.length - 1] || '').trim();
    const tailClean = tail.replace(STRIP_PUNCT_AND_SPACE_RE, '');
    if (
      tailClean.length >= 7 &&
      !WHY_INTERROGATIVE_RE.test(tailClean) &&
      !TITLE_UNMARKED_SELF_QA_RE.test(tailClean) &&
      !CLICKBAIT_TAIL_AFTER_Q_RE.test(tailClean)
    ) {
      hasPostQuestionThesis = true;
    }
  }

  return {
    core,
    coreClean,
    hasSubstantiveFactLead,
    hasPostQuestionThesis,
    hasControversyQuestionMark: hasQ,
  };
}

/**
 * 视频标题疑问意图检测（V1.7：区分短标签后强设问 vs 完整争议事实铺垫后推演提问）
 */
export function checkTitleQuestionIntent(titleText) {
  const raw = typeof titleText === 'string' ? titleText.trim() : '';
  if (!raw) {
    return {
      hasQuestionIntent: false,
      questionSource: '',
      questionReason: '',
      questionTrigger: '',
      matchedLine: '',
    };
  }

  const withoutHashtags = raw.replace(/#[^\s#]+/g, ' ');
  const clean = withoutHashtags.replace(STRIP_PUNCT_AND_SPACE_RE, '');
  if (!VALID_CONTENT_CHAR_RE.test(clean)) {
    return {
      hasQuestionIntent: false,
      questionSource: '',
      questionReason: '',
      questionTrigger: '',
      matchedLine: '',
    };
  }

  if (GLOBAL_NON_WASH_EXCLUSION_RE.test(withoutHashtags)) {
    return {
      hasQuestionIntent: false,
      questionSource: '',
      questionReason: '',
      questionTrigger: '',
      matchedLine: '',
    };
  }

  const whyMatch = clean.match(WHY_INTERROGATIVE_RE);
  if (whyMatch) {
    return {
      hasQuestionIntent: true,
      questionSource: 'title',
      questionReason: 'title_why_keyword',
      questionTrigger: whyMatch[0],
      matchedLine: raw,
    };
  }

  const rhetMatch = clean.match(TITLE_FALLBACK_RHETORICAL_RE);
  if (rhetMatch) {
    return {
      hasQuestionIntent: true,
      questionSource: 'title',
      questionReason: 'title_rhetorical_phrase',
      questionTrigger: rhetMatch[0],
      matchedLine: raw,
    };
  }

  const core = extractTitleCoreSentence(raw);
  if (!core) {
    return {
      hasQuestionIntent: false,
      questionSource: '',
      questionReason: '',
      questionTrigger: '',
      matchedLine: '',
    };
  }

  if (QUESTION_MARK_RE.test(core)) {
    let cursor = 0;
    let bareEchoCount = 0;
    while (cursor < core.length) {
      const relQ = core.slice(cursor).search(QUESTION_MARK_RE);
      if (relQ === -1) break;
      const qPos = cursor + relQ;
      const prefixUpToQ = core.slice(0, qPos);

      if (/[!！]/.test(prefixUpToQ)) {
        const firstExclamClean = prefixUpToQ.split(/[!！]/)[0].replace(STRIP_PUNCT_AND_SPACE_RE, '');
        const allPrefixClean = prefixUpToQ.replace(STRIP_PUNCT_AND_SPACE_RE, '');
        // 若感叹号前已是 >=7 字的完整事实/观点直陈（如“中国新航母弹射器竟然是歪的！…”），视为争议议题展开，跳过泛疑问匹配；
        // 若仅为 <=6 字的短话题头（如“泰柬局势！”），则继续检查其后的设问主句
        if (firstExclamClean.length >= 7 || allPrefixClean.length >= 12) break;
      }

      const rawSegment = core.slice(cursor, qPos);
      // 若段内含短感叹头（如“泰柬局势！柬埔寨…”），取感叹号后的实际问句分句
      const clauseRaw = rawSegment.split(/[!！]/).pop() || rawSegment;
      let nextCursor = qPos + 1;
      while (nextCursor < core.length && /[?？\s]/.test(core[nextCursor])) {
        nextCursor++;
      }
      const afterQ = core.slice(nextCursor);
      if (TITLE_PERSONAL_REBUTTAL_AFTER_Q_RE.test(afterQ)) break;

      const cleanClause = clauseRaw.replace(STRIP_PUNCT_AND_SPACE_RE, '');
      if (cleanClause.length >= 4) {
        for (const pat of TITLE_EXPLICIT_Q_PATTERNS) {
          if (
            pat.reason === 'title_who_where_question' &&
            TITLE_RHETORICAL_WHO_EXCLUSION_RE.test(cleanClause)
          ) {
            continue;
          }
          const m = cleanClause.match(pat.re);
          if (m) {
            return {
              hasQuestionIntent: true,
              questionSource: 'title',
              questionReason: pat.reason,
              questionTrigger: m[0],
              matchedLine: raw,
            };
          }
        }
      }
      bareEchoCount++;
      if (bareEchoCount >= 2) break;
      cursor = nextCursor;
    }

    const tailAfterLastQ = core.split(/[?？]+/).pop()?.trim() || '';
    if (
      bareEchoCount <= 1 &&
      tailAfterLastQ &&
      !/[!！]/.test(core) &&
      !TITLE_PERSONAL_REBUTTAL_AFTER_Q_RE.test(tailAfterLastQ)
    ) {
      const cleanTail = tailAfterLastQ.replace(STRIP_PUNCT_AND_SPACE_RE, '');
      if (cleanTail.length >= 5) {
        const um = cleanTail.match(TITLE_UNMARKED_SELF_QA_RE);
        if (um) {
          return {
            hasQuestionIntent: true,
            questionSource: 'title',
            questionReason: 'title_unmarked_interrogative',
            questionTrigger: um[0],
            matchedLine: raw,
          };
        }
      }
    }
  } else if (!/[!！]/.test(core)) {
    const cleanCore = core.replace(STRIP_PUNCT_AND_SPACE_RE, '');
    if (cleanCore.length >= 5) {
      const um = cleanCore.match(TITLE_UNMARKED_SELF_QA_RE);
      if (um) {
        return {
          hasQuestionIntent: true,
          questionSource: 'title',
          questionReason: 'title_unmarked_interrogative',
          questionTrigger: um[0],
          matchedLine: raw,
        };
      }
    }
  }

  return {
    hasQuestionIntent: false,
    questionSource: '',
    questionReason: '',
    questionTrigger: '',
    matchedLine: '',
  };
}

/**
 * 检测「Vibe 伪科普 / 身体警报 / 反常识辟谣断言体」模板句式（支持封面全文与视频标题）
 */
export function checkPseudoScienceHook(ocrFullText, titleText) {
  const rawCover = typeof ocrFullText === 'string' ? ocrFullText.trim() : '';
  if (rawCover) {
    const cleanCover = rawCover.replace(STRIP_PUNCT_AND_SPACE_RE, '');
    const mCover = cleanCover.match(PSEUDO_SCIENCE_HOOK_RE);
    if (mCover) {
      return {
        hasPseudoHook: true,
        hookSource: 'cover',
        hookReason: 'pseudo_science_hook',
        hookTrigger: mCover[0],
      };
    }
  }

  const rawTitle = typeof titleText === 'string' ? titleText.trim() : '';
  if (rawTitle) {
    const cleanTitle = rawTitle
      .replace(/#[^\s#]+/g, ' ')
      .replace(STRIP_PUNCT_AND_SPACE_RE, '');
    const mTitle = cleanTitle.match(PSEUDO_SCIENCE_HOOK_RE);
    if (mTitle) {
      return {
        hasPseudoHook: true,
        hookSource: 'title',
        hookReason: 'title_pseudo_science_hook',
        hookTrigger: mTitle[0],
      };
    }
  }

  return {
    hasPseudoHook: false,
    hookSource: '',
    hookReason: '',
    hookTrigger: '',
  };
}

/**
 * 检测封面文本与视频标题跨端组合是否构成经典设问
 */
export function checkCombinedCoverTitleQuestion(headlineText, titleText) {
  const hRaw = typeof headlineText === 'string' ? headlineText.trim() : '';
  const tRaw = typeof titleText === 'string' ? titleText.trim() : '';
  if (!hRaw || !tRaw) {
    return {
      hasQuestionIntent: false,
      questionSource: '',
      questionReason: '',
      questionTrigger: '',
    };
  }
  if (
    GLOBAL_NON_WASH_EXCLUSION_RE.test(hRaw) ||
    GLOBAL_NON_WASH_EXCLUSION_RE.test(tRaw) ||
    GLOBAL_NON_WASH_EXCLUSION_RE.test(`${hRaw} ${tRaw}`)
  ) {
    return {
      hasQuestionIntent: false,
      questionSource: '',
      questionReason: '',
      questionTrigger: '',
    };
  }
  const tCore = extractTitleCoreSentence(tRaw);
  if (!tCore || /[!！]/.test(tCore)) {
    return {
      hasQuestionIntent: false,
      questionSource: '',
      questionReason: '',
      questionTrigger: '',
    };
  }
  const bareQs = (`${hRaw}？${tCore}`.match(/[^?？!！]+[?？]/g) || []).filter((seg) => {
    const c = seg.replace(STRIP_PUNCT_AND_SPACE_RE, '');
    return (
      !WHY_INTERROGATIVE_RE.test(c) &&
      !RHETORICAL_INTERROGATIVE_RE.test(c) &&
      !COVER_EXPLICIT_Q_GRAMMAR_RE.test(c)
    );
  });
  if (bareQs.length >= 2) {
    return {
      hasQuestionIntent: false,
      questionSource: '',
      questionReason: '',
      questionTrigger: '',
    };
  }

  const combinedClean = `${hRaw}${tCore}`.replace(STRIP_PUNCT_AND_SPACE_RE, '');
  const rhet = combinedClean.match(TITLE_FALLBACK_RHETORICAL_RE);
  if (rhet) {
    return {
      hasQuestionIntent: true,
      questionSource: 'combined',
      questionReason: 'combined_rhetorical_question',
      questionTrigger: rhet[0],
    };
  }
  return {
    hasQuestionIntent: false,
    questionSource: '',
    questionReason: '',
    questionTrigger: '',
  };
}

export const checkCoverQuestionEnding = checkCoverQuestionIntent;

function measureCoverTitleOverlap(headlineText, coreTitleClean) {
  if (!headlineText || !coreTitleClean) return 0;
  const coverChars = headlineText.match(CJK_CHARS_RE) || [];
  const titleChars = coreTitleClean.match(CJK_CHARS_RE) || [];
  if (coverChars.length < 4 || titleChars.length < 4) return 0;
  const coverSet = new Set(coverChars);
  let shared = 0;
  for (const ch of titleChars) {
    if (coverSet.has(ch)) shared++;
  }
  return shared / Math.min(coverChars.length, titleChars.length);
}

function normalizeEvalContext(contextOrTitle) {
  if (typeof contextOrTitle === 'string') {
    return {
      titleText: contextOrTitle.trim(),
      durationSec: null,
      viewCount: null,
      danmakuCount: null,
    };
  }
  if (contextOrTitle && typeof contextOrTitle === 'object') {
    return {
      titleText: typeof contextOrTitle.titleText === 'string' ? contextOrTitle.titleText.trim() : '',
      durationSec:
        typeof contextOrTitle.durationSec === 'number' && Number.isFinite(contextOrTitle.durationSec)
          ? contextOrTitle.durationSec
          : null,
      viewCount:
        typeof contextOrTitle.viewCount === 'number' && Number.isFinite(contextOrTitle.viewCount)
          ? contextOrTitle.viewCount
          : null,
      danmakuCount:
        typeof contextOrTitle.danmakuCount === 'number' && Number.isFinite(contextOrTitle.danmakuCount)
          ? contextOrTitle.danmakuCount
          : null,
    };
  }
  return { titleText: '', durationSec: null, viewCount: null, danmakuCount: null };
}

/**
 * 分析单张封面 RGBA 图像（联合封面弹性配色、封面 OCR 文字与卡片 DOM 多维元数据）
 * @param {{ data: Uint8Array|Uint8ClampedArray, width: number, height: number }} image
 * @param {import('./ppocr_engine.js').PpOcrEngine} ocrEngine
 * @param {{ forceOcr?: boolean, titleText?: string, durationSec?: number|null, viewCount?: number|null, danmakuCount?: number|null }} [options]
 */
export async function analyzeCoverRgba(image, ocrEngine, options = {}) {
  const features = await extractCoverFeatures(image, ocrEngine, options);
  return evaluateCover(features, options);
}

// 缓存只复用图片特征，标题与卡片时长/互动元数据在每次请求时独立动态判定。
export async function extractCoverFeatures(image, ocrEngine, { forceOcr = false } = {}) {
  const tStart = performance.now();

  const pre = preFilterCoverStyle(image);

  if (!pre.passed && !forceOcr) {
    return {
      matched: false,
      stage: 'prefilter_skipped',
      flags: {
        hasWhiteText: pre.hasWhiteCandidate,
        hasYellowText: pre.hasYellowCandidate,
        hasRedText: pre.hasRedCandidate,
        hasBlackStroke: pre.hasBlackStrokeCandidate,
        hasRedStroke: pre.hasRedStrokeCandidate,
        endsWithQuestion: false,
        hasQuestionIntent: false,
        hasPseudoScienceHook: false,
        hookType: '',
        hookStrength: '',
        visualTier: 'none',
        questionSource: '',
        styleVariant: '',
        questionReason: '',
        questionTrigger: '',
        score: 0,
      },
      ocrText: '',
      headlineText: '',
      lines: [],
      metrics: {
        preFilterMs: pre.preFilterMs,
        ocrMs: 0,
        totalMs: Number((performance.now() - tStart).toFixed(1)),
        whiteStrokeRatio: Number(pre.globalStats.whiteDarkStrokeRatio.toFixed(3)),
        whiteRedStrokeRatio: Number(pre.globalStats.whiteRedStrokeRatio.toFixed(3)),
        yellowStrokeRatio: Number(pre.globalStats.yellowDarkStrokeRatio.toFixed(3)),
        redStrokeRatio: Number(pre.globalStats.redDarkStrokeRatio.toFixed(3)),
      },
    };
  }

  const ocrRes = await ocrEngine.recognize(image);
  const styleRes = verifyBoxesTypographyStyle(
    pre.classMap,
    image.width,
    image.height,
    ocrRes.lines,
    pre.globalStats
  );
  return {
    stage: 'ocr_verified',
    ocrText: ocrRes.fullText,
    lines: ocrRes.lines.map((l) => ({
      text: l.text,
      confidence: l.confidence,
      rect: l.rect,
    })),
    style: styleRes,
    metrics: {
      preFilterMs: pre.preFilterMs,
      ocrMs: ocrRes.totalMs,
      totalMs: Number((performance.now() - tStart).toFixed(1)),
      whiteStrokeRatio: styleRes.whiteStrokeRatio,
      whiteRedStrokeRatio: styleRes.whiteRedStrokeRatio,
      yellowStrokeRatio: styleRes.yellowStrokeRatio,
      redStrokeRatio: styleRes.redStrokeRatio,
    },
  };
}

/**
 * 四层多维推理裁决器（支持字符串 titleText 或包含 { titleText, durationSec, viewCount, danmakuCount } 的上下文对象）
 */
export function evaluateCover(features, contextOrTitle = '') {
  const ctx = normalizeEvalContext(contextOrTitle);
  const normalizedTitle = ctx.titleText;
  const evaluatedWithTitle = normalizedTitle.length > 0;

  // 若封面无任何特征文字跳过 OCR 且无视频标题，直接保持预筛快速放行状态
  if (features.stage === 'prefilter_skipped' && !evaluatedWithTitle) {
    return { ...features, evaluatedWithTitle };
  }

  const styleRes = features.style || {};
  const ocrText = features.ocrText || '';
  const lines = features.lines || [];
  const metrics = features.metrics || {};

  // Layer 0：全卡级非营销体裁硬性护栏
  const titleWithoutTags = normalizedTitle.replace(/#[^\s#]+/g, ' ');
  const globalExcluded =
    GLOBAL_NON_WASH_EXCLUSION_RE.test(ocrText) ||
    GLOBAL_NON_WASH_EXCLUSION_RE.test(titleWithoutTags) ||
    GLOBAL_NON_WASH_EXCLUSION_RE.test(`${ocrText} ${titleWithoutTags}`);

  // Layer 1：封面、标题与跨端组合的设问 vs 争议点意图提取（双端均检，便于识别同句复读）
  const rawCoverQ = lines.length > 0 ? checkCoverQuestionIntent(lines) : {
    hasQuestionIntent: false,
    endsWithQuestion: false,
    hasControversyPitch: false,
    questionSource: '',
    questionReason: '',
    questionTrigger: '',
    headlineText: '',
    matchedLine: '',
  };
  const coverQ = globalExcluded
    ? {
        ...rawCoverQ,
        hasQuestionIntent: false,
        questionSource: '',
        questionReason: '',
        questionTrigger: '',
      }
    : rawCoverQ;

  const titleQ =
    !globalExcluded && evaluatedWithTitle
      ? checkTitleQuestionIntent(normalizedTitle)
      : {
          hasQuestionIntent: false,
          questionSource: '',
          questionReason: '',
          questionTrigger: '',
          matchedLine: '',
        };

  const combinedQ =
    !globalExcluded && !coverQ.hasQuestionIntent && !titleQ.hasQuestionIntent
      ? checkCombinedCoverTitleQuestion(coverQ.headlineText, normalizedTitle)
      : null;

  const hasQuestionOnly =
    coverQ.hasQuestionIntent ||
    titleQ.hasQuestionIntent ||
    Boolean(combinedQ && combinedQ.hasQuestionIntent);

  const pseudoRes = !hasQuestionOnly
    ? checkPseudoScienceHook(ocrText, normalizedTitle)
    : { hasPseudoHook: false, hookSource: '', hookReason: '', hookTrigger: '' };

  const discourse = evaluatedWithTitle
    ? analyzeTitleDiscourseStructure(normalizedTitle)
    : {
        core: '',
        coreClean: '',
        hasSubstantiveFactLead: false,
        hasPostQuestionThesis: false,
        hasControversyQuestionMark: false,
      };

  const combinedCleanForStrength = `${coverQ.headlineText || ocrText} ${discourse.core || titleWithoutTags}`
    .replace(STRIP_PUNCT_AND_SPACE_RE, '');

  const isStrongMarketingHook =
    pseudoRes.hasPseudoHook ||
    (hasQuestionOnly && STRONG_MARKETING_QUESTION_RE.test(combinedCleanForStrength));

  const hookStrength = isStrongMarketingHook
    ? 'strong'
    : hasQuestionOnly
    ? 'standard'
    : rawCoverQ.hasControversyPitch || discourse.hasControversyQuestionMark
    ? 'controversy'
    : '';

  // Layer 2：多维正向证据聚合
  const hookScore = isStrongMarketingHook ? 62 : hasQuestionOnly ? 50 : 0;

  const baseVisualScore =
    typeof styleRes.styleScore === 'number'
      ? styleRes.styleScore
      : styleRes.styleMatched
      ? 50
      : styleRes.hasDarkPosterMultiColor
      ? 38
      : styleRes.hasSoloWhiteEmphasis
      ? 30
      : 0;
  const visualScore =
    pseudoRes.hasPseudoHook && styleRes.hasDarkPosterMultiColor && baseVisualScore < 50
      ? 50
      : baseVisualScore;
  const visualTier =
    styleRes.visualTier ||
    (styleRes.styleMatched
      ? 'strong_dual'
      : styleRes.hasSoloWhiteEmphasis
      ? 'solo_white_emphasis'
      : 'none');

  let echoScore = 0;
  let brevityScore = 0;
  let durationScore = 0;
  let engagementScore = 0;
  let reliefScore = 0;

  if (hookScore > 0) {
    // 2a. 封面与标题双端同句复读设问
    const overlapRatio = measureCoverTitleOverlap(coverQ.headlineText, discourse.coreClean);
    const hasDualQuestionEcho =
      (coverQ.hasQuestionIntent && titleQ.hasQuestionIntent) ||
      (overlapRatio >= 0.52 && discourse.coreClean.length > 0 && discourse.coreClean.length <= 20);
    if (hasDualQuestionEcho) {
      echoScore = 12;
    }

    // 2b. 极短裸问句标题（缺乏背景与标的上下文的快餐设问标题，如 12 字“新疆黄胡萝卜为啥内地少见？”）
    if (
      titleQ.hasQuestionIntent &&
      discourse.coreClean.length >= 6 &&
      discourse.coreClean.length <= 15 &&
      !NAMED_WORK_BOOKMARK_RE.test(normalizedTitle) &&
      !discourse.hasSubstantiveFactLead &&
      !discourse.hasPostQuestionThesis
    ) {
      brevityScore = 8;
    }

    // 2c. 时长风险与长视频深度保护（仅对具备真实社区互动基数的中长视频授予时长豁免，防止零弹幕洗稿长流水账蹭减免）
    const dur = ctx.durationSec;
    const views = ctx.viewCount;
    const dm = ctx.danmakuCount;
    const dmRatio = views && views > 0 && dm !== null ? dm / views : null;
    const hasLowLongEngagement =
      views !== null && dm !== null && (dm < 25 || (dmRatio !== null && dmRatio < 0.0008));

    if (dur !== null && dur > 0) {
      if (dur <= 75) {
        durationScore = 22;
      } else if (dur <= 135) {
        durationScore = 14;
      } else if (dur <= 210) {
        durationScore = 5;
      } else if (dur >= 540 && !hasLowLongEngagement && !pseudoRes.hasPseudoHook) {
        durationScore = -20;
      } else if (dur >= 360 && !hasLowLongEngagement && !pseudoRes.hasPseudoHook) {
        durationScore = -12;
      }
    }

    // 2d & Layer 3a. 弹幕/播放互动密度双向校准（低弹幕快餐划走加权 vs 具备实质弹幕规模的社区讨论保护）
    if (views !== null && dm !== null && dmRatio !== null) {
      if (views >= 4000 && dmRatio < 0.0006) {
        engagementScore = 10;
      } else if (
        !pseudoRes.hasPseudoHook &&
        ((views >= 10000 && dm >= 80 && dmRatio >= 0.0018) || dm >= 500)
      ) {
        engagementScore = -20;
      }
    }

    // Layer 3b. 争议事实前置直陈 / 问后直接摊牌论断 / 具体《作品名》专有标的深度抵消
    if (!pseudoRes.hasPseudoHook) {
      if (discourse.hasSubstantiveFactLead || discourse.hasPostQuestionThesis) {
        reliefScore -= 25;
      }
      if (
        NAMED_WORK_BOOKMARK_RE.test(normalizedTitle) &&
        (dur === null || dur >= 180 || !isStrongMarketingHook)
      ) {
        reliefScore -= 15;
      }
    }
  }

  const totalScore =
    hookScore > 0
      ? Math.max(
          0,
          hookScore +
            visualScore +
            echoScore +
            brevityScore +
            durationScore +
            engagementScore +
            reliefScore
        )
      : 0;

  const matched = totalScore >= MASK_SCORE_THRESHOLD;

  const effectiveStyleVariant =
    styleRes.styleVariant ||
    (pseudoRes.hasPseudoHook && styleRes.hasDarkPosterMultiColor
      ? 'dark_poster_multicolor'
      : '');

  const hookType = hasQuestionOnly
    ? 'question'
    : pseudoRes.hasPseudoHook
    ? 'pseudo_science'
    : hookStrength === 'controversy'
    ? 'controversy_topic'
    : '';
  const questionSource = coverQ.hasQuestionIntent
    ? 'cover'
    : titleQ.hasQuestionIntent
    ? 'title'
    : combinedQ?.hasQuestionIntent
    ? 'combined'
    : pseudoRes.hookSource;
  const questionReason = coverQ.hasQuestionIntent
    ? coverQ.questionReason
    : titleQ.hasQuestionIntent
    ? titleQ.questionReason
    : combinedQ?.hasQuestionIntent
    ? combinedQ.questionReason
    : pseudoRes.hasPseudoHook
    ? pseudoRes.hookReason
    : hookStrength === 'controversy'
    ? 'controversy_proposition'
    : '';
  const questionTrigger = coverQ.hasQuestionIntent
    ? coverQ.questionTrigger
    : titleQ.hasQuestionIntent
    ? titleQ.questionTrigger
    : combinedQ?.hasQuestionIntent
    ? combinedQ.questionTrigger
    : pseudoRes.hookTrigger;

  return {
    matched,
    stage: features.stage,
    evaluatedWithTitle,
    flags: {
      hasWhiteText: Boolean(styleRes.hasWhiteText ?? features.flags?.hasWhiteText),
      hasYellowText: Boolean(styleRes.hasYellowText ?? features.flags?.hasYellowText),
      hasRedText: Boolean(styleRes.hasRedText ?? features.flags?.hasRedText),
      hasBlackStroke:
        Boolean(styleRes.hasBlackStroke ?? features.flags?.hasBlackStroke) ||
        Boolean(pseudoRes.hasPseudoHook && styleRes.hasDarkPosterMultiColor),
      hasRedStroke: Boolean(styleRes.hasRedStroke ?? features.flags?.hasRedStroke),
      endsWithQuestion: Boolean(coverQ.endsWithQuestion),
      hasQuestionIntent: hasQuestionOnly || pseudoRes.hasPseudoHook,
      hasPseudoScienceHook: pseudoRes.hasPseudoHook,
      hookType,
      hookStrength,
      visualTier,
      questionSource,
      styleVariant: effectiveStyleVariant,
      questionReason,
      questionTrigger,
      score: totalScore,
      scoreBreakdown: {
        hook: hookScore,
        visual: visualScore,
        echo: echoScore,
        brevity: brevityScore,
        duration: durationScore,
        engagement: engagementScore,
        relief: reliefScore,
        durationSec: ctx.durationSec,
      },
    },
    ocrText,
    headlineText: coverQ.headlineText,
    lines,
    boxSummaries: styleRes.boxSummaries,
    metrics,
  };
}
