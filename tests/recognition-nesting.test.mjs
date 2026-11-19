// 识别层回归：嵌套容器去重必须保留「最内层的题目容器」。
// 原实现用两两 contains，实际语义与注释相反——保留了外层 fieldset，
// 把一整卷的 3 道题合并成 1 道。这里把语义锁死，避免再退化。
// 用法：node tests/recognition-nesting.test.mjs
import { JSDOM } from 'jsdom';
import fs from 'node:fs';

const SNAP = fs.readFileSync('src/quiz-snapshot.js', 'utf8');
let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}
function snapOf(html) {
  const dom = new JSDOM('<!doctype html><html><body>' + html + '</body></html>',
    { runScripts: 'outside-only', url: 'https://example.com/quiz' });
  const { window } = dom;
  window.Element.prototype.getBoundingClientRect = () => ({ width: 200, height: 24, top: 0, left: 0, right: 200, bottom: 24, x: 0, y: 0 });
  if (!window.CSS) window.CSS = {};
  window.CSS.escape = (s) => String(s);
  window.eval(SNAP);
  return window.QuizSnapshot.takeSnapshot(window.document);
}

const q = (i) => '<div class="question"><p>第 ' + i + ' 题：1+1=?</p>' +
  '<label><input type="radio" name="q' + i + '">A.1</label>' +
  '<label><input type="radio" name="q' + i + '">B.2</label></div>';

console.log('== fieldset 包住 3 道题：应识别为 3 题 ==');
{
  const snap = snapOf('<fieldset>' + q(1) + q(2) + q(3) + '</fieldset>');
  ok(snap.questions.length === 3, '保留内层 .question，不把整卷合并成 1 题', snap.questions.length);
  ok(snap.questions.every(x => x.type === 'single_choice'), '题型均为单选',
    JSON.stringify(snap.questions.map(x => x.type)));
  ok(snap.questions.filter(x => x.options.length === 2).length === 3, '每题抓到 2 个选项',
    JSON.stringify(snap.questions.map(x => x.options.length)));
}

console.log('== 单层容器：不应被误伤 ==');
{
  const snap = snapOf(q(1) + q(2));
  ok(snap.questions.length === 2, '两个独立题目各自成题', snap.questions.length);
}

console.log('== 外层包裹但没有内层候选：保留外层 ==');
{
  // 只有 .item 候选（没有 .question 类），应保留 .item 自身
  const snap = snapOf('<ul><li class="item"><p>题?</p>' +
    '<label><input type="radio" name="x">A</label>' +
    '<label><input type="radio" name="x">B</label></li></ul>');
  ok(snap.questions.length === 1, '仅一层候选时正常识别', snap.questions.length);
}

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
