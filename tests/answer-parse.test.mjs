// answer-parse 单测：模型输出不守格式时，这几段解析是唯一的兜底。
// 之前埋在 background.js 里零测试，出错就是整题判错，现在锁住语义。
// 用法：node tests/answer-parse.test.mjs
import { normAnswer, lettersToIndices, resolveSingleIndex, getBestAnswer } from '../src/answer-parse.js';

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

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
