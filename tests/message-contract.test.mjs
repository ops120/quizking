// 消息契约测试：跨文件的消息类型必须"发的都有收的"。
// 这类问题在运行时只表现为"点了没反应"，极难排查；用静态扫描把契约锁住。
// 用法：node tests/message-contract.test.mjs
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const content = read('src/content.js');
const bg = read('src/background.js');
const options = read('src/options.js');
const popup = read('src/popup.js');
const popupHtml = read('src/popup.html');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}
const uniq = (arr) => [...new Set(arr)];
const matchAll = (src, re) => uniq([...src.matchAll(re)].map((m) => m[1]));

// 谁发了什么
const contentToBg = matchAll(content, /callBg\(\s*['"](aqh\/[\w-]+)['"]/g);
const contentToBgRaw = matchAll(content, /sendMessage\(\s*\{\s*type:\s*['"](aqh\/[\w-]+)['"]/g);
const bgToTab = matchAll(bg, /pushToTab\([^,]+,\s*'(aqh\/[\w-]+)'/g);
const optionsToBg = matchAll(options, /sendMessage\(\s*\{\s*type:\s*['"]((?:aqh|refs)\/[\w-]+)['"]/g);

// 谁收什么
const bgHandled = new Set(matchAll(bg, /msg\.type === '((?:aqh|refs)\/[\w-]+)'/g));
const contentHandled = new Set(matchAll(content, /msg\.type === '(aqh\/[\w-]+)'/g));

console.log('== content → background ==');
ok(contentToBg.length > 0, '扫描到 content 发给 background 的消息', contentToBg.join(','));
{
  const missing = [...contentToBg, ...contentToBgRaw].filter((t) => !bgHandled.has(t));
  ok(missing.length === 0, '每个类型在 background 都有 handler', JSON.stringify(missing));
}

console.log('== background → content（pushToTab）==');
ok(bgToTab.length > 0, '扫描到 background 推给页面的消息', bgToTab.join(','));
{
  const missing = bgToTab.filter((t) => !contentHandled.has(t));
  ok(missing.length === 0, '每个类型在 content 都有 handler', JSON.stringify(missing));
}

console.log('== options → background ==');
ok(optionsToBg.length > 0, '扫描到 options 发给 background 的消息', optionsToBg.join(','));
{
  const missing = optionsToBg.filter((t) => !bgHandled.has(t));
  ok(missing.length === 0, '每个类型在 background 都有 handler', JSON.stringify(missing));
}

console.log('== popup 按钮 → content ==');
{
  const kinds = matchAll(popupHtml, /data-k="([\w-]+)"/g);
  ok(kinds.length > 0, 'popup 有按钮', kinds.join(','));
  // popup 里 data-k 到消息类型的映射写死在这里，防止改了按钮忘了接线
  const expected = {
    pause: 'aqh/pause-toggle',
    stop: 'aqh/stop',
    'show-fab': 'aqh/show-fab',
    auto: 'aqh/capture',
    detect: 'aqh/capture',
    selection: 'aqh/capture',
    visible: 'aqh/capture',
    'badge-toggle': 'aqh/capture',
  };
  const missingKind = kinds.filter((k) => !expected[k]);
  ok(missingKind.length === 0, '每个 popup 按钮都有约定映射', JSON.stringify(missingKind));
  const missingHandler = uniq(Object.values(expected).filter((t) => !contentHandled.has(t)));
  ok(missingHandler.length === 0, '约定映射的类型在 content 都有 handler', JSON.stringify(missingHandler));
  ok(/aqh\/pause-toggle/.test(popup) && /aqh\/stop/.test(popup), 'popup.js 里确实发出了 pause/stop 消息');
}

console.log('== 后台侧的关键 handler 存在 ==');
for (const t of ['aqh/get-config', 'aqh/test', 'refs/search', 'aqh/stop', 'aqh/capture-visible-tab', 'aqh/auto-answer-batch']) {
  ok(bgHandled.has(t), 'background 处理 ' + t);
}
for (const t of ['aqh/capture', 'aqh/stop', 'aqh/pause-toggle', 'aqh/close', 'aqh/show-fab']) {
  ok(contentHandled.has(t), 'content 处理 ' + t);
}

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
