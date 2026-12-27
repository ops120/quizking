// net-util 单测：重试策略必须"该重试的重试、不该重试的立刻失败"。
// 用法：node tests/net-util.test.mjs
import { fetchWithRetry, isRetryableStatus, isRetryableError, endpointError, isInsecureEndpoint, chatCompletionsUrl } from '../src/net-util.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}
const noSleep = async () => {};
const res = (status) => ({ status, ok: status >= 200 && status < 300 });

console.log('== 可重试判定 ==');
ok(isRetryableStatus(429) && isRetryableStatus(500) && isRetryableStatus(503) && isRetryableStatus(408), '429/5xx/408 可重试');
ok(!isRetryableStatus(400) && !isRetryableStatus(401) && !isRetryableStatus(404), '4xx（除 408/425/429）不重试');
ok(isRetryableError(new TypeError('network error')) === true, '网络层 TypeError 可重试');
ok(isRetryableError(Object.assign(new Error('x'), { name: 'AbortError' })) === false, 'AbortError 不重试（用户取消/超时）');

console.log('== 成功路径 ==');
{
  let calls = 0;
  const r = await fetchWithRetry(async () => { calls++; return res(200); }, 'u', {}, { sleep: noSleep });
  ok(r.status === 200 && calls === 1, '一次成功不重试', calls);
}

console.log('== 5xx / 429 重试 ==');
{
  let calls = 0;
  const r = await fetchWithRetry(async () => { calls++; return calls < 3 ? res(503) : res(200); }, 'u', {},
    { retries: 2, sleep: noSleep });
  ok(r.status === 200 && calls === 3, '503×2 后成功（共 3 次）', calls);
}
{
  let calls = 0;
  const r = await fetchWithRetry(async () => { calls++; return calls === 1 ? res(429) : res(200); }, 'u', {},
    { retries: 1, sleep: noSleep });
  ok(r.status === 200 && calls === 2, '429 重试一次后成功', calls);
}

console.log('== 不该重试的情况 ==');
{
  let calls = 0;
  const r = await fetchWithRetry(async () => { calls++; return res(400); }, 'u', {}, { retries: 2, sleep: noSleep });
  ok(r.status === 400 && calls === 1, '400 直接返回不重试', calls);
}
{
  let calls = 0;
  let threw = null;
  try {
    await fetchWithRetry(async () => {
      calls++;
      const e = new Error('aborted'); e.name = 'AbortError'; throw e;
    }, 'u', {}, { retries: 3, sleep: noSleep });
  } catch (e) { threw = e; }
  ok(!!threw && threw.name === 'AbortError' && calls === 1, 'AbortError 立刻抛出，不重试', calls);
}
{
  let calls = 0;
  let threw = null;
  try {
    await fetchWithRetry(async () => {
      calls++;
      throw new TypeError('network error');
    }, 'u', {}, { retries: 2, sleep: noSleep });
  } catch (e) { threw = e; }
  ok(!!threw && calls === 3, '网络错误重试到上限后抛出', calls);
}

console.log('== 退避与回调 ==');
{
  const delays = [];
  let retried = 0;
  await fetchWithRetry(async () => res(500), 'u', {}, {
    retries: 2, baseDelayMs: 100, jitterMs: 0,
    sleep: async (ms) => { delays.push(ms); },
    onRetry: () => { retried++; },
  }).catch(() => {});
  ok(delays.length === 2 && delays[0] === 100 && delays[1] === 200, '退避按 100→200 指数增长', JSON.stringify(delays));
  ok(retried === 2, '每次重试都回调 onRetry', retried);
}


console.log('== 端点安全校验 ==');
ok(endpointError('https://api.example.com/v1') === '', 'HTTPS 端点通过');
ok(endpointError('http://localhost:11434/v1') === '', '本机回环 HTTP 允许');
ok(endpointError('http://api.example.com/v1') === '', '公网 HTTP 不再强制拦截（仅告警）');
ok(isInsecureEndpoint('http://api.example.com/v1') === true, '公网 HTTP 被标记为明文告警');
ok(isInsecureEndpoint('http://localhost:11434/v1') === false, '本机回环不触发明文告警');
ok(isInsecureEndpoint('https://api.example.com/v1') === false, 'HTTPS 不触发明文告警');
ok(endpointError('') === 'API 端点为空', '空端点被拒绝');
ok(endpointError('ftp://x') !== '', '非 http(s) 协议被拒绝');
ok(chatCompletionsUrl('https://api.example.com/v1/') === 'https://api.example.com/v1/chat/completions', '普通端点自动拼路径');
ok(chatCompletionsUrl('https://api.example.com/v1/chat/completions') === 'https://api.example.com/v1/chat/completions', '已含完整路径不重复拼接');

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
