/**
 * QuizKing — net-util.js
 * 带退避的 fetch 重试（纯函数：fetch 实现可注入，node 里直接单测）。
 *
 * 设计取舍：
 * - 只对「可能自愈」的失败重试：429 / 408 / 425 / 5xx / 网络层异常。
 * - 用户主动取消（AbortError）绝不重试，否则点了停止还在后台偷偷跑。
 * - 重试次数与退避可配，方便不同场景（批量答题 vs 连接测试）复用。
 */

export function isRetryableStatus(status) {
  if (typeof status !== 'number') return false;
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

export function isRetryableError(err) {
  if (!err) return false;
  if (err.name === 'AbortError') return false;          // 主动取消 / 超时：交给上层，不再重试
  // 网络层错误：TypeError（fetch 抛的失败）、ECONNRESET/ETIMEDOUT 等
  return err.name === 'TypeError' || /network|fetch|ECONN|ETIMEDOUT|EAI_AGAIN|socket/i.test(String(err.message || err));
}

export async function fetchWithRetry(fetchImpl, url, opts = {}, retryOpts = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetchWithRetry: 需要注入 fetch 实现');
  const retries = Math.max(0, Number.isFinite(retryOpts.retries) ? retryOpts.retries : 1);
  const baseDelayMs = Math.max(0, Number.isFinite(retryOpts.baseDelayMs) ? retryOpts.baseDelayMs : 500);
  const maxDelayMs = Math.max(baseDelayMs, Number.isFinite(retryOpts.maxDelayMs) ? retryOpts.maxDelayMs : 4000);
  const sleep = typeof retryOpts.sleep === 'function'
    ? retryOpts.sleep
    : (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = Number.isFinite(retryOpts.jitterMs) ? retryOpts.jitterMs : 120;
  const onRetry = typeof retryOpts.onRetry === 'function' ? retryOpts.onRetry : null;
  const shouldRetry = typeof retryOpts.shouldRetry === 'function'
    ? retryOpts.shouldRetry
    : (res, err) => (err ? isRetryableError(err) : isRetryableStatus(res && res.status));

  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, opts);
      if (!shouldRetry(res, null) || attempt === retries) return res;
      lastError = new Error('HTTP ' + res.status);
    } catch (err) {
      if (!(err && err.name === 'AbortError') && attempt < retries && shouldRetry(null, err)) {
        lastError = err;
      } else {
        throw err;
      }
    }
    const delay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt))
      + (jitter > 0 ? Math.floor(Math.random() * jitter) : 0);
    if (onRetry) {
      try { onRetry({ attempt: attempt + 1, delay, error: lastError }); } catch (e) { void e; }
    }
    await sleep(delay);
  }
  throw lastError || new Error('请求失败');
}

// ===== 端点校验 =====
// 只校验格式/协议；公网 HTTP 明文仅告警不强制拦截（兼容内网、自建反代等场景）。
export function isLocalHostname(hostname) {
  return /^(localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\]|::1)$/i.test(String(hostname || ''));
}

// 是否为公网 HTTP 明文端点（仅用于界面告警）
export function isInsecureEndpoint(endpoint) {
  try {
    const u = new URL(String(endpoint || '').trim());
    return u.protocol === 'http:' && !isLocalHostname(u.hostname);
  } catch (e) { return false; }
}

// 返回 '' 表示通过；否则返回可给用户看的中文原因（只拦空值/格式/非 http(s) 协议）
export function endpointError(endpoint) {
  const ep = String(endpoint || '').trim();
  if (!ep) return 'API 端点为空';
  let u;
  try { u = new URL(ep); } catch (e) { return '端点格式不正确（需要 http:// 或 https:// 开头的完整地址）'; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '端点协议不支持：' + u.protocol;
  return '';
}

// 规范化 chat completions 地址：用户误粘贴完整路径时不重复拼接
export function chatCompletionsUrl(endpoint) {
  const base = String(endpoint || '').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) return base;
  return base + '/chat/completions';
}
