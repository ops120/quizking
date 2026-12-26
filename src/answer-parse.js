/**
 * QuizKing — answer-parse.js
 * 答案解析与投票（纯函数，零浏览器依赖，可在 node 直接单测）。
 *
 * 抽出来的原因：这几段逻辑原本埋在 background.js 里，既没有测试，
 * 也是"模型返回格式不守规矩"时唯一的兜底路径——出错就是整题判错。
 */

// 归一化答案用于投票：大小写/空白/常见标点都不该影响"是否同一个答案"
export function normAnswer(s) {
  return String(s || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[.。,，、；;：:！!？?（）()"'“”‘’【】\[\]]/g, '');
}

// 把答案里显式的"答案是 X / 选 X / answer is X"抽成字母；抽不到返回 ''
function explicitLetter(answerText) {
  const s = String(answerText || '').trim();
  if (!s) return '';
  // 整串就是一个字母（允许括号/引号/句点/中文标点包裹）
  const pure = s.replace(/^[\s"'“”‘’(（\[【]+/, '').replace(/[\s"'“”‘’)\]】）.。、,，:：;；!！]+$/, '');
  if (/^[A-Za-z]$/.test(pure)) return pure.toUpperCase();
  // "A. 正确" / "A、..."：以字母 + 分隔符开头，只取首个字母
  const lead = /^([A-Za-z])\s*[.。、:：)）]\s*\S+/.exec(s);
  if (lead) return lead[1].toUpperCase();
  // 显式表述：答案是 C / 正确答案为（C） / answer is C / 选 C
  const m = /(?:正确答案|答案|应选|选择|选|answer|option|choice)\s*(?:是|为|is)?\s*[:：]?\s*[（(\[【"']?\s*([A-Za-z])(?![A-Za-z])/i.exec(s);
  if (m) return m[1].toUpperCase();
  // 英文语序 "the answer is C"（answer 在 is 前）单独兜一层
  const m2 = /\banswer\b\s*(?:is|:|=)\s*[（(\[【"']?\s*([A-Za-z])(?![A-Za-z])/i.exec(s);
  if (m2) return m2[1].toUpperCase();
  return '';
}

// 把 "A,C" / "AC" / "A、C" / "答案：A,C" 解析为去重后的选项下标数组
// （重复字母会导致重复点击 = 把已选中的 checkbox 又取消掉，必须去重）
export function lettersToIndices(clean, optionCount) {
  const count = Math.max(0, Math.min(26, Number(optionCount) || 0));
  let s = String(clean || '').trim().toUpperCase();
  // 去掉显式前缀（"答案：A,C"）
  s = s.replace(/^(?:正确答案|答案|应选|选择|选|ANSWER|OPTION|CHOICE)\s*(?:是|为|IS)?\s*[:：]?\s*/i, '').trim();
  // 去掉括号/引号包裹
  s = s.replace(/^[\s"'“(（\[【]+/, '').replace(/[\s"'”)）\]】]+$/, '');
  // 只接受两种形态：分隔符分开的单字母（A,C / A、C），或连续字母串（AC）
  // 连续串长度不能超过选项数，避免 "BECAUSE" 这类单词被当成一串字母
  const sep = /[\s,，、;；|&和与]+/;
  let letters;
  if (sep.test(s)) {
    const tokens = s.split(sep).filter(Boolean);
    if (!tokens.length || !tokens.every(t => /^[A-Z]$/.test(t))) return [];
    letters = tokens;
  } else {
    if (!/^[A-Z]+$/.test(s) || s.length > count) return [];
    letters = s.split('');
  }
  const seen = new Set();
  const idxs = [];
  letters.forEach((c) => {
    const code = c.charCodeAt(0) - 65;
    if (code >= 0 && code < count && !seen.has(code)) {
      seen.add(code);
      idxs.push(code);
    }
  });
  return idxs;
}

// 单选题：把模型答案解析为选项下标。
// 优先按字母解析，失败再退化为按选项文本匹配（模型经常不守格式、直接返回选项内容）。
// 解析不出返回 -1。
export function resolveSingleIndex(answerText, options) {
  const list = Array.isArray(options) ? options : [];
  if (!list.length) return -1;
  const letter = explicitLetter(answerText);
  if (letter) {
    const i = letter.charCodeAt(0) - 65;
    if (i >= 0 && i < list.length) return i;
  }
  const ans = String(answerText || '').trim().toLowerCase();
  if (ans) {
    const hit = list.findIndex((o) => {
      const t = String((o && o.text) || '').trim().toLowerCase();
      return !!t && (t === ans || ans.includes(t) || t.includes(ans));
    });
    if (hit >= 0) return hit;
  }
  return -1;
}

// 单题解析：把"最佳答案文本"变成执行器可直接消费的结果对象。
// 这里是填空/简答与选择题的**唯一分流点**：填空类不走选项下标解析。
export function resolveQuestionAnswer(question, best) {
  const q = question || {};
  const opts = Array.isArray(q.options) ? q.options : [];
  const answer = best && best.answer != null ? String(best.answer).trim() : '';
  const reasoning = (best && best.reasoning) || '';
  if (!answer) {
    return { ok: false, answer: '', reasoning, optionIndex: -1, error: '模型返回空答案' };
  }
  if (q.type === 'fill_blank' || q.type === 'short_answer') {
    return { ok: true, isFill: true, answer, reasoning };
  }
  if (!opts.length) {
    return { ok: false, answer, reasoning, optionIndex: -1, error: '题目缺少可作答选项' };
  }
  if (q.type === 'multi_choice') {
    const idxs = lettersToIndices(answer, opts.length);
    if (!idxs.length) {
      return { ok: false, answer, reasoning, optionIndex: -1,
        error: '答案无法解析为选项（模型未按格式返回字母）：' + JSON.stringify(answer).slice(0, 80) };
    }
    return { ok: true, isMulti: true, answer, reasoning, optionIndices: idxs };
  }
  const idx = resolveSingleIndex(answer, opts);
  if (idx < 0) {
    return { ok: false, answer, reasoning, optionIndex: -1,
      error: '答案无法解析为选项（模型未按格式返回字母）：' + JSON.stringify(answer).slice(0, 80) };
  }
  return { ok: true, isMulti: false, answer, reasoning, optionIndex: idx };
}

// 多路结果投票：票数最多者胜；平票时取"最早出现"的那个（结果稳定、可复现）。
// 空答案不参与投票（否则多个 provider 拒答/返回空会压过唯一有效答案）。
export function getBestAnswer(items) {
  const list = Array.isArray(items) ? items : [];
  const okItems = list.filter((it) => it && it.ok && normAnswer(it.answer) !== '');
  if (!okItems.length) return null;
  const order = new Map();   // 归一化答案 → 首次出现顺序
  const counts = new Map();
  let seq = 0;
  okItems.forEach((it) => {
    const key = normAnswer(it.answer);
    if (!order.has(key)) order.set(key, seq++);
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  let bestKey = null;
  let bestCount = -1;
  counts.forEach((count, key) => {
    if (count > bestCount || (count === bestCount && order.get(key) < order.get(bestKey))) {
      bestCount = count;
      bestKey = key;
    }
  });
  return okItems.find((it) => normAnswer(it.answer) === bestKey) || okItems[0];
}
