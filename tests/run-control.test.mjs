// run-control 单测：暂停/停止/复位的语义。
// 曾经的坑：点了"停止"之后已发出的批次仍继续点页面 —— 停止必须是终态。
// 用法：node tests/run-control.test.mjs
import { JSDOM } from 'jsdom';
import fs from 'node:fs';

const SRC = fs.readFileSync('src/run-control.js', 'utf8');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only' });
const { window } = dom;
window.eval(SRC);

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}

const RC = window.RunControl;
ok(!!RC && typeof RC.create === 'function', '脚本加载并挂到 window.RunControl');

let c = RC.create();
ok(c.paused === false && c.stopped === false && c.active === true, '初始为运行态');

ok(c.pause() === true && c.paused === true && c.active === false, 'pause 后进入暂停');
ok(c.resume() === true && c.paused === false && c.active === true, 'resume 恢复');
ok(c.togglePause() === true && c.paused === true, 'togglePause 返回暂停态');
ok(c.togglePause() === false && c.paused === false, '再次 toggle 恢复运行');

ok(c.stop() === true && c.stopped === true && c.paused === false, 'stop 是终态且清掉暂停');
ok(c.pause() === false && c.paused === false, '停止后 pause 无效');
ok(c.resume() === false && c.paused === false, '停止后 resume 无效');
ok(c.togglePause() === false && c.paused === false, '停止后 togglePause 无效');
ok(c.active === false, '停止后 active=false');

ok(c.reset() === true && c.stopped === false && c.paused === false && c.active === true, 'reset 后可重新开始');

const d = RC.create({ paused: true, stopped: false });
ok(d.paused === true && d.active === false, '支持用初始状态创建');
const e = RC.create({ stopped: true });
ok(e.stopped === true && d.snapshot().paused === true && e.snapshot().stopped === true, 'snapshot 反映真实状态');

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
