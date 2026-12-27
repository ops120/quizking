// options 页面单测：字段回填/保存往返、开关不被静默重置、端点校验、legacy 密钥迁移。
// 用法：node tests/options.test.mjs
import { JSDOM } from 'jsdom';
import fs from 'node:fs';

const HTML = fs.readFileSync('src/options.html', 'utf8');
const JS = fs.readFileSync('src/options.js', 'utf8');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}

function makeArea(store) {
  return {
    get(keys, cb) {
      let out = {};
      if (Array.isArray(keys)) {
        for (const k of keys) if (k in store) out[k] = store[k];
      } else if (keys && typeof keys === 'object') {
        for (const k of Object.keys(keys)) out[k] = (k in store) ? store[k] : keys[k];
      } else if (typeof keys === 'string') {
        if (keys in store) out[keys] = store[keys];
      } else {
        Object.assign(out, store);
      }
      if (cb) cb(out);
    },
    set(obj, cb) {
      Object.assign(store, obj);
      if (cb) cb();
    },
    remove(keys, cb) {
      for (const k of (Array.isArray(keys) ? keys : [keys])) delete store[k];
      if (cb) cb();
    },
  };
}

function boot(seedSync = {}, seedLocal = {}) {
  const syncStore = { ...seedSync };
  const localStore = { ...seedLocal };
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'chrome-extension://test/options.html', pretendToBeVisual: true });
  const { window } = dom;
  const messages = [];
  window.chrome = {
    storage: { sync: makeArea(syncStore), local: makeArea(localStore) },
    runtime: {
      lastError: null,
      openOptionsPage: () => {},
      sendMessage: (m, cb) => { messages.push(m); if (cb) cb({ ok: true }); },
    },
  };
  window.confirm = () => true;
  window.eval(JS);
  window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  return { window, doc: window.document, syncStore, localStore, messages };
}

const provider = { id: 'p1', label: '测试', endpoint: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'm1', enabled: true };

console.log('== 字段回填 + 保存往返 ==');
{
  const { window, doc, syncStore, localStore } = boot({
    inlineBadge: true, temperature: 0.35, promptMode: 'reason',
    reasoningPrompt: 'R-PROMPT', systemPrompt: 'S-PROMPT', autoBatch: 7, autoDelay: 600,
  }, { providers: [provider] });
  ok(doc.getElementById('inlineBadge').checked === true, 'inlineBadge 回填为已勾选（此前永远未勾选，保存会静默重置）');
  ok(doc.getElementById('temperature').value === '0.35', 'temperature 回填正确', doc.getElementById('temperature').value);
  ok(doc.getElementById('reasoningPrompt').value === 'R-PROMPT', 'reasoningPrompt 回填正确');
  ok(doc.getElementById('systemPrompt').value === 'S-PROMPT', 'systemPrompt 回填正确');
  window.save();
  ok(syncStore.inlineBadge === true, '保存后 inlineBadge 仍为 true');
  ok(syncStore.temperature === 0.35, '保存后 temperature 保持 0.35');
  ok(localStore.providers && localStore.providers[0].apiKey === 'sk-test', '服务商仍保存在 storage.local');
  for (const id of ['providers','temperature','systemPrompt','promptMode','reasoningPrompt','bubbleOpacity','saveHistory','autoDelay','autoBatch','silentMode','visualFx','inlineBadge','captureBox','refEnabled','dualMode','refMode','refTopK','refMaxChars']) {
    const exists = id === 'promptMode'
      ? !!doc.querySelector('input[name="promptMode"]')
      : (!!doc.getElementById(id) || id === 'providers');
    ok(exists, 'FIELDS 字段存在: ' + id);
  }
}

console.log('== 明文 HTTP 端点：允许保存但告警 ==');
{
  const { window, doc, syncStore, localStore } = boot({ temperature: 0.1 }, { providers: [{ ...provider, endpoint: 'http://api.example.com/v1' }] });
  doc.getElementById('temperature').value = '0.9';
  syncStore.temperature = 0.1;
  window.save();
  ok(/已保存/.test(doc.getElementById('saveRes').textContent), '明文端点保存成功', doc.getElementById('saveRes').textContent);
  ok(/HTTP 明文/.test(doc.getElementById('saveRes').textContent), '保存结果提示明文风险', doc.getElementById('saveRes').textContent);
  ok(syncStore.temperature === 0.9, '设置正常写入', String(syncStore.temperature));
  ok(localStore.providers[0].endpoint === 'http://api.example.com/v1', '服务商端点按用户填写保存');
}

console.log('== 非法格式端点仍被拒绝 ==');
{
  const { window, doc, syncStore } = boot({ temperature: 0.1 }, { providers: [{ ...provider, endpoint: 'not-a-url' }] });
  doc.getElementById('temperature').value = '0.9';
  syncStore.temperature = 0.1;
  window.save();
  ok(/保存失败/.test(doc.getElementById('saveRes').textContent), '非法端点保存失败', doc.getElementById('saveRes').textContent);
  ok(syncStore.temperature === 0.1, '非法端点时不会写入设置', String(syncStore.temperature));
}

console.log('== 旧版 sync 密钥立刻迁移并清理 ==');
{
  const { syncStore, localStore } = boot({ endpoint: 'https://old.example.com/v1', apiKey: 'sk-legacy', model: 'old-model' });
  ok(Array.isArray(localStore.providers) && localStore.providers[0].apiKey === 'sk-legacy', 'legacy 配置迁移到 local.providers');
  ok(!('apiKey' in syncStore) && !('endpoint' in syncStore) && !('model' in syncStore), 'sync 里的旧密钥副本立即删除（不等用户点保存）');
}

console.log('== 默认 Temperature 与后台一致 ==');
{
  const { doc } = boot({}, { providers: [] });
  ok(doc.getElementById('temperature').value === '0.1', '空配置默认温度 0.1（与 background/README 一致）', doc.getElementById('temperature').value);
  ok(doc.getElementById('tempV').textContent === '0.1', '默认温度显示 0.1');
}

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
