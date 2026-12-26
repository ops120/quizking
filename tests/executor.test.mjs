// 作答执行器单测（src/answer-executor.js）。
// 该模块此前完全没有测试，但它是"最后一次改页面状态"的地方：
// 多空题填错框、受控组件被框架回滚，都是用户能直接看到错的 bug，必须锁住。
// 用法：node tests/executor.test.mjs
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SNAP = fs.readFileSync(path.join(ROOT, 'src/quiz-snapshot.js'), 'utf8');
const EXEC = fs.readFileSync(path.join(ROOT, 'src/answer-executor.js'), 'utf8');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}

function makeDom(html) {
  const dom = new JSDOM('<!doctype html><html><body>' + html + '</body></html>', {
    runScripts: 'outside-only',
    url: 'https://example.com/quiz',
  });
  const { window } = dom;
  window.Element.prototype.getBoundingClientRect = function () {
    return { width: 200, height: 24, top: 0, left: 0, right: 200, bottom: 24, x: 0, y: 0 };
  };
  if (!window.CSS) window.CSS = {};
  if (typeof window.CSS.escape !== 'function') {
    window.CSS.escape = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, (m) => '\\' + m);
  }
  window.eval(SNAP);
  window.eval(EXEC);
  return { window, doc: window.document, AE: window.AnswerExecutor };
}

console.log('== 快照：同一句两个空合并成一道多空题 ==');
{
  const { window } = makeDom('<div class="question"><span>We must </span>' +
    '<input type="text"><span> the </span><input type="text"><span>.</span></div>');
  const snap = window.QuizSnapshot.takeSnapshot(window.document);
  ok(snap.questions.length === 1, '两个空合并为 1 道题（而不是拆成 2 道）', snap.questions.length);
  const q = snap.questions[0] || {};
  ok(q.blankCount === 2, 'blankCount = 2', q.blankCount);
  ok(JSON.stringify(q.blankPositions) === '[0,1]', '记录了两个空的全局位置', JSON.stringify(q.blankPositions));
}

console.log('== 快照：无题目容器的页面也要识别多空题 ==');
{
  // 没有 .question 之类容器，只能走 splitByTextInputs 的路径
  const { window } = makeDom('<div><span>We must </span><input type="text">' +
    '<span> the </span><input type="text"><span>.</span></div>');
  const snap = window.QuizSnapshot.takeSnapshot(window.document);
  const fillQs = snap.questions.filter(q => q.type === 'fill_blank');
  ok(fillQs.length === 1, '拆题路径上两个空合并成 1 道题', fillQs.length);
  ok(fillQs[0] && fillQs[0].blankCount === 2, 'blankCount = 2', fillQs[0] && fillQs[0].blankCount);
  ok(fillQs[0] && String(fillQs[0].stem || '').length > 0, '题干不为空（用同组容器文本兜底）', fillQs[0] && JSON.stringify(fillQs[0].stem));
}

console.log('== 选择题：原生控件 / 自绘控件 ==');
{
  const { doc, AE } = makeDom('<form><label id="lb"><input type="radio" name="q1" value="a"></label>' +
    '<div id="cust" role="radio" aria-checked="false">自绘选项</div></form>');
  const radio = doc.querySelector('input[type=radio]');
  ok(await AE.clickOption('label#lb', false, doc) === true, '点 label → 内部 radio 被选中并校验通过', radio.checked);
  ok(radio.checked === true, 'radio.checked 为 true');

  const cust = doc.querySelector('#cust');
  cust.addEventListener('click', () => cust.setAttribute('aria-checked', 'true'));
  ok(await AE.clickOption('#cust', false, doc) === true, '自绘控件（aria-checked）点击后校验通过');
  ok(cust.getAttribute('aria-checked') === 'true', 'aria-checked 已变 true');

  ok(await AE.clickOption('#nope', false, doc) === false, '选择器不存在 → 返回 false');
  ok(await AE.clickOption('#cust', true, doc) === true, 'dryRun 不点击直接返回 true');
}

console.log('== 填空：原生 setter + 事件 ==');
{
  const { doc, AE } = makeDom('<p>He caught a <input id="b1" type="text"> yesterday.</p>');
  const input = doc.querySelector('#b1');
  const events = [];
  input.addEventListener('input', () => events.push('input'));
  input.addEventListener('change', () => events.push('change'));
  const q = { index: 0, type: 'fill_blank', stem: 'He caught a ___ yesterday.', options: [], blankPositions: [0], blankCount: 1 };
  const okFill = await AE.executeAnswer(q, { answer: 'cold', reasoning: '' }, { dryRun: false, doc });
  ok(okFill === true, '填空返回成功');
  ok(input.value === 'cold', '值已写入（原生 setter）', input.value);
  ok(events.includes('input') && events.includes('change'), '补发了 input/change 事件', events.join(','));
}

console.log('== 多空题：按全局空位分别填写 ==');
{
  const { doc, AE } = makeDom('<p>We must <input id="b1" type="text"> the <input id="b2" type="text">.</p>');
  const b1 = doc.querySelector('#b1');
  const b2 = doc.querySelector('#b2');
  // 两个空在同一句里：snapshot 会合并成一道题，带 blankPositions=[0,1]
  const q = { index: 0, type: 'fill_blank', stem: 'We must ___ the ___.', options: [], blankPositions: [0, 1], blankCount: 2 };
  const okFill = await AE.executeAnswer(q, { answer: 'relieve|tension', reasoning: '' }, { dryRun: false, doc });
  ok(okFill === true, '多空填充成功');
  ok(b1.value === 'relieve', '第 1 个空 = relieve', b1.value);
  ok(b2.value === 'tension', '第 2 个空 = tension（不再全塞进第一个框）', b2.value);

  // 两个词用空格分隔也能拆（模型不守 | 格式时的兜底）
  const { doc: doc2, AE: AE2 } = makeDom('<p><input id="c1" type="text"> <input id="c2" type="text"></p>');
  await AE2.executeAnswer(
    { index: 0, type: 'fill_blank', stem: 'x ___ ___', options: [], blankPositions: [0, 1], blankCount: 2 },
    { answer: 'be tough', reasoning: '' }, { dryRun: false, doc: doc2 });
  ok(doc2.querySelector('#c1').value === 'be' && doc2.querySelector('#c2').value === 'tough',
    '空格分隔的答案也能拆到两个空', doc2.querySelector('#c1').value + '/' + doc2.querySelector('#c2').value);
}

console.log('== 锚点丢失时：不同题仍各填各的框 ==');
{
  const { doc, AE } = makeDom('<div><p>题一 <input id="q1" type="text"></p></div>' +
    '<div><p>题二 <input id="q2" type="text"></p></div>');
  // 没有 data-qku-q 锚点：执行器只能靠 blankPositions 定位，不能退化成"页面第一个框"
  await AE.executeAnswer({ index: 0, type: 'fill_blank', stem: '题一', options: [], blankPositions: [0], blankCount: 1 },
    { answer: 'AAA', reasoning: '' }, { dryRun: false, doc });
  await AE.executeAnswer({ index: 1, type: 'fill_blank', stem: '题二', options: [], blankPositions: [1], blankCount: 1 },
    { answer: 'BBB', reasoning: '' }, { dryRun: false, doc });
  ok(doc.querySelector('#q1').value === 'AAA', '第 1 题写入自己的框', doc.querySelector('#q1').value);
  ok(doc.querySelector('#q2').value === 'BBB', '第 2 题写入自己的框（没有串到第一个）', doc.querySelector('#q2').value);
}

console.log('== 动态表单：字段数变化时不用过期空位 ==');
{
  const { doc, AE } = makeDom('<div><input id="a" type="text"></div><div><input id="b" type="text"></div>');
  // 快照时有 3 个字段，执行时页面只剩 2 个 → 空位序号不可信，应退回锚点/范围定位
  await AE.executeAnswer(
    { index: 0, type: 'fill_blank', stem: 'x', options: [], blankPositions: [1], blankCount: 1, fieldCount: 3 },
    { answer: 'FRESH', reasoning: '' }, { dryRun: false, doc });
  ok(doc.querySelector('#a').value === 'FRESH', '过期空位被忽略，回退到范围定位（第一个框）',
    doc.querySelector('#a').value + '/' + doc.querySelector('#b').value);
  ok(doc.querySelector('#b').value === '', '没有按过期序号写进第 2 个框', doc.querySelector('#b').value);
}

console.log('== 富文本（contenteditable）==');
{
  const { doc, AE } = makeDom('<div id="ce" contenteditable="true"></div>');
  const ce = doc.querySelector('#ce');
  const events = [];
  ce.addEventListener('input', () => events.push('input'));
  const q = { index: 0, type: 'short_answer', stem: '请简述', options: [], blankPositions: [0], blankCount: 1 };
  const r = await AE.executeAnswer(q, { answer: '要点若干', reasoning: '' }, { dryRun: false, doc });
  ok(r === true, '富文本填写返回成功');
  ok((ce.textContent || '').includes('要点若干'), '内容已写入富文本', ce.textContent);
  ok(events.includes('input'), '富文本补发 input 事件');
}

console.log('== dryRun 不写页面 ==');
{
  const { doc, AE } = makeDom('<p><input id="d1" type="text"></p>');
  const r = await AE.executeAnswer(
    { index: 0, type: 'fill_blank', stem: 'x', options: [], blankPositions: [0], blankCount: 1 },
    { answer: 'should-not-write', reasoning: '' }, { dryRun: true, doc });
  ok(r === true && doc.querySelector('#d1').value === '', 'dryRun 返回 true 但未写入', doc.querySelector('#d1').value);
}


console.log('== 祖先 active 不能当选项已选中（防"当前题容器"假成功）==');
{
  const { doc, AE } = makeDom('<div id="q" class="question active">' +
    '<div id="opt1" class="opt">甲</div>' +
    '<input type="radio" name="grp"><input type="radio" name="grp"></div>');
  const r = await AE.clickOption('#opt1', false, doc);
  ok(r === false, '题目容器带 active 但选项未选中 → 返回 false（不再假成功）', r);
  const { doc: doc2, AE: AE2 } = makeDom('<div class="option"><div id="opt2" class="opt">乙</div></div>');
  doc2.querySelector('.option').addEventListener('click', () => doc2.querySelector('.option').classList.add('selected'));
  const r2 = await AE2.clickOption('#opt2', false, doc2);
  ok(r2 === true, '选项自身容器出现 selected class 仍能识别为选中', r2);
}

console.log('== 多空题拆不出足够答案时不重复填 ==');
{
  const { doc, AE } = makeDom('<p>We must <input id="b1" type="text"> the <input id="b2" type="text">.</p>');
  const r = await AE.executeAnswer(
    { index: 0, type: 'fill_blank', stem: 'x', options: [], blankPositions: [0, 1], blankCount: 2 },
    { answer: '北京', reasoning: '' }, { dryRun: false, doc });
  ok(r === false, '只有 1 份答案却要填 2 个空 → 返回失败交人工', r);
  ok(doc.querySelector('#b1').value === '北京', '第 1 空填入唯一答案', doc.querySelector('#b1').value);
  ok(doc.querySelector('#b2').value === '', '第 2 空不重复写同一个答案', doc.querySelector('#b2').value);
}

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
