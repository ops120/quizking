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

// 把 "A,C" / "AC" 解析为去重后的选项下标数组
// （重复字母会导致重复点击 = 把已选中的 checkbox 又取消掉，必须去重）
export function lettersToIndices(clean, optionCount) {
  const raw = String(clean || '');
  const letters = raw.includes(',') ? raw.split(',') : raw.split('');
  const seen = new Set();
  const idxs = [];
  letters.forEach((c) => {
    const i = c.charCodeAt(0) - 65;
    if (i >= 0 && i < (optionCount || 0) && !seen.has(i)) {
      seen.add(i);
      idxs.push(i);
    }
  });
  return idxs;
}

// 单选题：把模型答案解析为选项下标。
// 优先按字母解析，失败再退化为按选项文本匹配（模型经常不守格式、直接返回选项内容）。
// 解析不出返回 -1。
export function resolveSingleIndex(answerText, options) {
  const list = Array.isArray(options) ? options : [];
  const clean = String(answerText || '').trim().toUpperCase().replace(/[^A-E,]/g, '');
  const letters = clean.includes(',') ? clean.split(',') : clean.split('');
  for (const c of letters) {
    const i = c.charCodeAt(0) - 65;
    if (i >= 0 && i < list.length) return i;
  }
  const ans = String(answerText || '').trim().toLowerCase();
  if (ans && list.length) {
    const hit = list.findIndex((o) => {
      const t = String((o && o.text) || '').trim().toLowerCase();
      return !!t && (t === ans || ans.includes(t) || t.includes(ans));
    });
    if (hit >= 0) return hit;
  }
  return -1;
}

// 多路结果投票：票数最多者胜；平票时取"最早出现"的那个（结果稳定、可复现）。
export function getBestAnswer(items) {
  const list = Array.isArray(items) ? items : [];
  const okItems = list.filter((it) => it && it.ok);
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
