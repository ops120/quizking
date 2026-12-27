// background 批量回答集成测试（chrome API 用内存桩，fetch 用假响应）：
// 锁住 P0：填空/简答题必须走 isFill 通道返回 ok:true；同时验证 sender 校验、HTTPS 校验、
// get-config 不下发密钥与端点。
// 用法：node tests/background-batch.test.mjs
let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}

const syncStore = {};
const localStore = {
  providers: [{ id: 'p1', label: '测试', endpoint: 'https://api.example.com/v1', apiKey: 'sk-test-key', model: 'm1', enabled: true }],
};
function makeArea(store) {
  return {
    get(keys, cb) {
      let out = {};
      if (Array.isArray(keys)) { for (const k of keys) if (k in store) out[k] = store[k]; }
      else if (keys && typeof keys === 'object') { for (const k of Object.keys(keys)) out[k] = (k in store) ? store[k] : keys[k]; }
      else if (typeof keys === 'string') { if (keys in store) out[keys] = store[keys]; }
      else Object.assign(out, store);
      if (cb) cb(out);
    },
    set(obj, cb) { Object.assign(store, obj); if (cb) cb(); },
    remove(keys, cb) { for (const k of (Array.isArray(keys) ? keys : [keys])) delete store[k]; if (cb) cb(); },
  };
}

let listener = null;
globalThis.chrome = {
  storage: {
    sync: makeArea(syncStore),
    local: makeArea(localStore),
    onChanged: { addListener: () => {} },
  },
  runtime: {
    id: 'test-extension-id',
    lastError: null,
    onMessage: { addListener: (fn) => { listener = fn; } },
    onInstalled: { addListener: () => {} },
  },
  tabs: { sendMessage: () => {}, query: (_q, cb) => cb && cb([{ id: 1, windowId: 1 }]), captureVisibleTab: () => {} },
  contextMenus: { onClicked: { addListener: () => {} }, removeAll: (cb) => cb && cb(), create: () => {} },
  commands: { onCommand: { addListener: () => {} } },
};

let nextAnswer = '北京';
globalThis.fetch = async () => ({
  ok: true, status: 200,
  json: async () => ({ choices: [{ message: { content: JSON.stringify({ answer: nextAnswer, reasoning: '测试解析' }) } }] }),
});

await import('../src/background.js');
ok(typeof listener === 'function', 'background 注册了消息监听');

function send(msg, sender) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    try {
      const ret = listener(msg, sender || { id: 'test-extension-id', tab: { id: 1, windowId: 1 } }, finish);
      if (!ret) finish('NO_RESPONSE');
    } catch (e) { finish({ threw: e.message }); }
  });
}

console.log('== sender 校验 ==');
{
  const r = await send({ type: 'aqh/ping' }, { id: 'evil' });
  ok(r && r.ok === false && r.error === 'forbidden', '非扩展 sender 被拒绝', JSON.stringify(r));
}

console.log('== get-config 不下发密钥/端点 ==');
{
  const r = await send({ type: 'aqh/get-config' });
  ok(r && r.ok === true, 'get-config 正常应答', JSON.stringify(r));
  const p = (r.cfg && r.cfg.providers && r.cfg.providers[0]) || {};
  ok(!('apiKey' in p) && p.hasKey === true, 'provider 不含 apiKey，只保留 hasKey');
  ok(!('endpoint' in p), 'provider 不下发 endpoint');
}

console.log('== 填空/简答批量链路（P0 回归） ==');
{
  nextAnswer = '北京';
  const r = await send({
    type: 'aqh/auto-answer-batch',
    payload: { questions: [{ index: 0, type: 'fill_blank', stem: '中国的首都是___', options: [], blankCount: 1 }] },
  });
  ok(r && r.ok === true, '批量接口返回 ok', JSON.stringify(r));
  const a = (r && r.answers && r.answers[0]) || {};
  ok(a.ok === true, '填空题不再是「无法解析为选项」', JSON.stringify(a));
  ok(a.isFill === true && a.answer === '北京', '填空题返回 isFill + 答案文本', JSON.stringify(a));
  ok(Array.isArray(localStore.history) && localStore.history.length === 1 && localStore.history[0].mode === 'auto',
    '自动答题结果写入历史记录', JSON.stringify(localStore.history && localStore.history[0]));
}

console.log('== 多选 A-F 解析 ==');
{
  nextAnswer = 'A,F';
  const r = await send({
    type: 'aqh/auto-answer-batch',
    payload: { questions: [{ index: 0, type: 'multi_choice', stem: '多选', options: [0,1,2,3,4,5].map(i => ({ index: i, text: '选项' + i })) }] },
  });
  const a = (r && r.answers && r.answers[0]) || {};
  ok(a.ok === true && JSON.stringify(a.optionIndices) === '[0,5]', '6 选项多选 A,F → [0,5]', JSON.stringify(a));
}

console.log('== 运行时明文 HTTP 不拦截 ==');
{
  localStore.providers[0].endpoint = 'http://api.example.com/v1';
  nextAnswer = 'A';
  const r = await send({
    type: 'aqh/auto-answer-batch',
    payload: { questions: [{ index: 0, type: 'single_choice', stem: 'q', options: [{ text: 'A' }, { text: 'B' }] }] },
  });
  const a = (r && r.answers && r.answers[0]) || {};
  ok(r && r.ok === true && a.ok === true, '公网 HTTP 端点运行时正常答题（仅告警不拦截）', JSON.stringify(a));
  localStore.providers[0].endpoint = 'https://api.example.com/v1';
}

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
