// content.js 消息层集成冒烟测试：暂停 / 停止 / 配置查询必须真的应答，
// 且「停止」要同时通知 background 取消在途请求。
// 之前这几条只在浏览器里手点过，回归成本极高；这里用 jsdom + chrome 桩把契约锁住。
// 用法：node tests/content-messages.test.mjs
import { JSDOM } from 'jsdom';
import fs from 'node:fs';

const SRC = {
  snapshot: fs.readFileSync('src/quiz-snapshot.js', 'utf8'),
  highlight: fs.readFileSync('src/highlight.js', 'utf8'),
  executor: fs.readFileSync('src/answer-executor.js', 'utf8'),
  badge: fs.readFileSync('src/answer-badge.js', 'utf8'),
  queue: fs.readFileSync('src/manual-queue.js', 'utf8'),
  control: fs.readFileSync('src/run-control.js', 'utf8'),
  content: fs.readFileSync('src/content.js', 'utf8'),
};

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}

const dom = new JSDOM('<!doctype html><html><body><div class="question"><p>1+1=?</p>' +
  '<label><input type="radio" name="q0">A.1</label><label><input type="radio" name="q0">B.2</label></div></body></html>',
  { runScripts: 'outside-only', url: 'https://example.com/quiz', pretendToBeVisual: true });
const { window } = dom;
window.Element.prototype.getBoundingClientRect = () => ({ width: 200, height: 24, top: 0, left: 0, right: 200, bottom: 24, x: 0, y: 0 });

const sent = [];
let listener = null;
window.chrome = {
  runtime: {
    onMessage: { addListener: (fn) => { listener = fn; } },
    sendMessage: (msg, cb) => { sent.push(msg); if (cb) cb({ ok: true, cfg: {} }); },
    openOptionsPage: () => {},
    lastError: null,
  },
  storage: { sync: { get: (_d, cb) => cb && cb({}), set: () => {} }, local: { get: (_d, cb) => cb && cb({}), set: () => {} } },
};
if (!window.CSS) window.CSS = {};
window.CSS.escape = (s) => String(s);

// 默认必须静默：日志要走 localStorage.qkuDebug 开关，不能污染用户控制台
const logs = [];
const origLog = window.console.log;
window.console.log = (...a) => { logs.push(a.join(' ')); };
for (const key of ['snapshot', 'highlight', 'executor', 'badge', 'queue', 'control']) {
  window.eval(SRC[key]);
}
window.eval(SRC.content);
window.console.log = origLog;
ok(typeof listener === 'function', 'content.js 注册了 runtime.onMessage 监听');
ok(logs.filter((l) => l.includes('[qku]')).length === 0, '默认静默：加载期不打 [qku] 日志', logs.slice(0, 3).join(' | '));

function send(msg) {
  let out = 'NO_RESPONSE';
  const ret = listener(msg, {}, (r) => { out = r; });
  return { out, ret };
}

console.log('== 暂停/继续 ==');
{
  const r1 = send({ type: 'aqh/pause-toggle' });
  ok(r1.out && r1.out.ok === true && r1.out.paused === true, '第一次 pause-toggle → paused=true', JSON.stringify(r1.out));
  const r2 = send({ type: 'aqh/pause-toggle' });
  ok(r2.out && r2.out.paused === false, '第二次 pause-toggle → paused=false', JSON.stringify(r2.out));
}

console.log('== 停止 ==');
{
  sent.length = 0;
  const r = send({ type: 'aqh/stop' });
  ok(r.out && r.out.ok === true && r.out.stopped === true, 'aqh/stop 应答 stopped=true', JSON.stringify(r.out));
  ok(sent.some(m => m && m.type === 'aqh/stop'), '同时向 background 发了 aqh/stop（用于 abort 在途请求）',
    JSON.stringify(sent.map(m => m && m.type)));
  const r2 = send({ type: 'aqh/pause-toggle' });
  ok(r2.out && r2.out.paused === false, '停止后 pause-toggle 不再生效（终态）', JSON.stringify(r2.out));
}

console.log('== 其它消息不应抛错 ==');
{
  for (const type of ['aqh/ping', 'aqh/close', 'aqh/show-fab']) {
    let threw = null;
    let out = null;
    try { out = send({ type }).out; } catch (e) { threw = e; }
    ok(!threw, type + ' 不抛错', threw && threw.message);
  }
}

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
