// answer-parse 单测：模型输出不守格式时，这几段解析是唯一的兜底。
// 之前埋在 background.js 里零测试，出错就是整题判错，现在锁住语义。
// 用法：node tests/answer-parse.test.mjs
import { normAnswer, lettersToIndices, resolveSingleIndex, resolveQuestionAnswer, getBestAnswer } from '../src/answer-parse.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}

console.log('== normAnswer：投票前归一化 ==');
ok(normAnswer('A') === normAnswer('A.') && normAnswer('a') === 'A', '大小写与句点不影响同一答案');
ok(normAnswer(' A , C ') === 'AC', '空白与逗号都被归一化（A,C 与 AC 视为同一答案）', normAnswer(' A , C '));
ok(normAnswer('B。') === 'B' && normAnswer('（C）') === 'C', '中文标点/括号被去掉');
ok(normAnswer('') === '' && normAnswer(null) === '', '空值安全');

console.log('== lettersToIndices：多选字母 → 下标 ==');
ok(JSON.stringify(lettersToIndices('A,C', 4)) === '[0,2]', 'A,C → [0,2]');
ok(JSON.stringify(lettersToIndices('AC', 4)) === '[0,2]', 'AC → [0,2]');
ok(JSON.stringify(lettersToIndices('A,A', 4)) === '[0]', '重复字母去重（否则会重复点击取消选中）');
ok(JSON.stringify(lettersToIndices('A,E', 4)) === '[0]', '越界字母被忽略');
ok(JSON.stringify(lettersToIndices('', 4)) === '[]', '空输入 → []');
ok(JSON.stringify(lettersToIndices('z', 4)) === '[]', '非 A-E 字母被忽略');

console.log('== resolveSingleIndex：单选解析 ==');
{
  const opts = [{ text: '猫' }, { text: '狗' }, { text: '鱼' }, { text: '鸟' }];
  ok(resolveSingleIndex('B', opts) === 1, '字母 B → 1');
  ok(resolveSingleIndex('b.', opts) === 1, '小写+句点 b. → 1');
  ok(resolveSingleIndex('（C）', opts) === 2, '带括号答案 → 2');
  ok(resolveSingleIndex('E', opts) === -1, '越界字母 → -1');
  ok(resolveSingleIndex('狗', opts) === 1, '模型直接回选项文本 → 文本匹配');
  ok(resolveSingleIndex('答案是狗', opts) === 1, '答案里包含选项文本 → 文本匹配');
  ok(resolveSingleIndex('完全无关', opts) === -1, '无法解析 → -1');
  ok(resolveSingleIndex('A', []) === -1, '选项为空 → -1');
}

console.log('== getBestAnswer：多路投票 ==');
{
  const items = [
    { ok: true, answer: 'A', label: 'p1' },
    { ok: true, answer: 'A.', label: 'p2' },
    { ok: true, answer: 'B', label: 'p3' },
    { ok: false, error: 'x', label: 'p4' },
  ];
  const best = getBestAnswer(items);
  ok(best && best.label === 'p1', 'A / A. / B → 归一化后 A 得 2 票胜出', best && best.label);

  const tie = [
    { ok: true, answer: 'B', label: 'first' },
    { ok: true, answer: 'A', label: 'second' },
  ];
  const tb = getBestAnswer(tie);
  ok(tb && tb.label === 'first', '平票取最早出现（结果可复现）', tb && tb.label);

  ok(getBestAnswer([{ ok: false }, { ok: false }]) === null, '全部失败 → null');
  ok(getBestAnswer([]) === null && getBestAnswer(null) === null, '空输入安全');
}


console.log('== 6 个以上选项 / 散文不刮字母 ==');
{
  const six = [{ text: '甲' }, { text: '乙' }, { text: '丙' }, { text: '丁' }, { text: '戊' }, { text: '己' }];
  ok(resolveSingleIndex('F', six) === 5, '6 选项题 F → 5（不再被 A-E 截断）');
  ok(JSON.stringify(lettersToIndices('A,F', 6)) === '[0,5]', '多选 A,F → [0,5]');
  ok(resolveSingleIndex('Because A is wrong, the answer is C', six) === 2, '英文解释句能取到显式答案 C');
  ok(resolveSingleIndex('AB都错，选C', six) === 2, '中文解释句能取到"选C"');
  ok(resolveSingleIndex('BECAUSE', six) === -1, '纯英文单词不会刮字母误判成 B');
  ok(JSON.stringify(lettersToIndices('Because A is wrong', 6)) === '[]', '多选不从散文里刮字母');
}

console.log('== resolveQuestionAnswer：填空/简答不走选项解析 ==');
{
  const fill = resolveQuestionAnswer({ type: 'fill_blank', options: [] }, { answer: '北京', reasoning: '首都' });
  ok(fill.ok === true && fill.isFill === true && fill.answer === '北京', '填空题返回 ok + isFill + 答案文本', JSON.stringify(fill));
  const sa = resolveQuestionAnswer({ type: 'short_answer', options: [] }, { answer: '要点一；要点二', reasoning: '' });
  ok(sa.ok === true && sa.isFill === true, '简答题同样返回 ok + isFill', JSON.stringify(sa));
  const single = resolveQuestionAnswer({ type: 'single_choice', options: [{ text: '甲' }, { text: '乙' }] }, { answer: 'B', reasoning: '' });
  ok(single.ok === true && single.optionIndex === 1 && single.isMulti === false, '单选仍解析出下标', JSON.stringify(single));
  const multi = resolveQuestionAnswer({ type: 'multi_choice', options: [{ text: '甲' }, { text: '乙' }, { text: '丙' }] }, { answer: 'A,C', reasoning: '' });
  ok(multi.ok === true && JSON.stringify(multi.optionIndices) === '[0,2]', '多选仍解析出下标数组', JSON.stringify(multi));
  const empty = resolveQuestionAnswer({ type: 'fill_blank', options: [] }, { answer: '  ', reasoning: '' });
  ok(empty.ok === false, '空答案判失败，不进入投票/点击', JSON.stringify(empty));
  const noOpts = resolveQuestionAnswer({ type: 'single_choice', options: [] }, { answer: 'A', reasoning: '' });
  ok(noOpts.ok === false, '选择题缺选项判失败而不是误当填空', JSON.stringify(noOpts));
}

console.log('== 空答案不参与投票 ==');
{
  const best = getBestAnswer([
    { ok: true, answer: '', label: 'empty1' },
    { ok: true, answer: '  ', label: 'empty2' },
    { ok: true, answer: 'A', label: 'good' },
  ]);
  ok(best && best.label === 'good', '两个空答案不会压过唯一有效答案 A', best && best.label);
}

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
