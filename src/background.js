/**
 * QuizKing Ultimate — background.js
 * service worker：命令路由 / LLM 并行请求 / 存储 / 自动答题编排
 */
import { indexDocuments, search, buildRefPrompt, buildFullRefPrompt, toSnippets } from './refs.js';
import { fetchWithRetry, endpointError, chatCompletionsUrl } from './net-util.js';
import { resolveQuestionAnswer, getBestAnswer } from './answer-parse.js';
import { DEFAULT_SYSTEM_PROMPT, DEFAULT_REASONING_PROMPT, systemPromptFor } from './prompt-util.js';

const DEFAULTS = {
  temperature: 0.1,
  bubbleOpacity: 0.95,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  reasoningPrompt: DEFAULT_REASONING_PROMPT,
  promptMode: 'reason',
  saveHistory: true,
  autoDelay: 300,
  autoBatch: 5,
  silentMode: false,
  inlineBadge: false,
  // 对照模式：每题同时给出「本地资料原文」与「LLM 答案」，都不自动填写，
  // 由用户点选后才执行。本地资料只原样展示，不抽答案、不改写。
  dualMode: false,
  visualFx: true,
  captureBox: 'blue',
  // ===== 本地参考资料（Markdown 知识库）=====
  refEnabled: true,      // 导入文档后即生效；无文档时零影响
  refMode: 'prefer',     // prefer=资料优先、缺失则用通用知识；strict=资料缺失就答"资料未涉及"
  refTopK: 4,            // 每题最多引用几段
  refMaxChars: 2400      // 注入的资料总字数上限（控制 token 成本）
};

// ===== 配置管理 =====
// LLM 服务商统一在选项页手动填写（providers[]），此处不再内置任何默认密钥。
// 开发调试时可在下方 LLM_DEFAULTS 临时填入测试密钥，提交前务必清空。
const LLM_DEFAULTS = {
  endpoint: '', // 例如: 'https://api.openai.com/v1'
  model: '',    // 例如: 'gpt-4o-mini'
  apiKey: ''    // 例如: 'sk-...'
};

// 需要从下发给 content/popup 的配置中剔除的敏感/内部键
const PRIVATE_CFG_KEYS = ['apiKey', 'llmEndpoint', 'llmModel', 'llmApiKey'];

// 在途请求：用户点「停止」时只取消本 tab（或全部）的请求，不再继续消耗额度/填页面
const INFLIGHT = new Set(); // { ctrl, tabId }
function abortInflight(tabId) {
  let n = 0;
  const scopeAll = tabId === undefined || tabId === null;
  for (const rec of Array.from(INFLIGHT)) {
    if (!scopeAll && rec.tabId !== tabId) continue;
    try { rec.ctrl._userStop = true; rec.ctrl.abort(); n++; } catch (e) { void e; }
    INFLIGHT.delete(rec);
  }
  return n;
}

// storage 读写 Promise 化（MV3 里回调与 Promise 两种风格混用容易踩坑）
function storageGet(area, keys) {
  return new Promise(resolve => {
    try { chrome.storage[area].get(keys, res => resolve(res || {})); }
    catch (e) { resolve({}); }
  });
}

// provider 里含 API Key：默认只存本机（storage.local），不随 Google 账号云同步。
// 老版本存在 sync 里的配置会自动迁移过来，并从 sync 删除，避免密钥继续上云。
async function loadProviders(syncCfg, legacyCfg) {
  const local = await storageGet('local', ['providers']);
  if (Array.isArray(local.providers) && local.providers.length) return local.providers;
  const fromSync = Array.isArray(syncCfg && syncCfg.providers) ? syncCfg.providers : [];
  let list = fromSync;
  if (!list.length && legacyCfg && (legacyCfg.apiKey || legacyCfg.endpoint)) {
    list = [{
      id: 'p1',
      label: '默认',
      endpoint: legacyCfg.endpoint || 'https://api.openai.com/v1',
      apiKey: legacyCfg.apiKey || '',
      model: legacyCfg.model || 'gpt-4o-mini',
      enabled: true
    }];
  }
  if (list.length) {
    try {
      chrome.storage.local.set({ providers: list });
      chrome.storage.sync.remove(['providers', 'endpoint', 'apiKey', 'model']);
      bgLog('[config] 已把服务商配置（含密钥）从 sync 迁移到 local');
    } catch (e) { void e; }
    return list;
  }
  return [];
}

async function ensureDefaults() {
  const cur = await storageGet('sync', Object.keys(DEFAULTS));
  const patch = {};
  for (const k of Object.keys(DEFAULTS)) {
    if (cur[k] === undefined) patch[k] = DEFAULTS[k];
  }
  if (Object.keys(patch).length) {
    try { chrome.storage.sync.set(patch); } catch (e) { void e; }
  }

  const legacyCfg = await storageGet('sync', ['endpoint', 'apiKey', 'model']);
  let providers = await loadProviders(await storageGet('sync', ['providers']), legacyCfg);
  if (!providers.length && LLM_DEFAULTS.endpoint && LLM_DEFAULTS.model) {
    // 仅当开发者临时填入 LLM_DEFAULTS 时才创建默认 provider
    providers = [{
      id: 'p1',
      label: '默认',
      endpoint: LLM_DEFAULTS.endpoint,
      apiKey: LLM_DEFAULTS.apiKey || '',
      model: LLM_DEFAULTS.model,
      enabled: true
    }];
    try { chrome.storage.local.set({ providers }); } catch (e) { void e; }
  }
  return { ...DEFAULTS, ...cur, ...patch, providers };
}

// 生成对外安全的配置副本：剔除 apiKey 与内部 llm* 键
function publicConfig(cfg) {
  const safe = { ...cfg };
  PRIVATE_CFG_KEYS.forEach(k => { delete safe[k]; });
  safe.providers = cfg.providers.map(({ apiKey, endpoint, ...p }) => ({ ...p, hasKey: !!apiKey }));
  safe.hasKey = safe.providers.some(p => p.enabled && p.hasKey);
  return safe;
}

function activeProviders(cfg) {
  return (cfg.providers || []).filter(p => p.enabled && p.apiKey);
}

// ===== LLM 调用（单 provider） =====
// opts: { systemPrompt: 覆盖系统提示词, raw: 跳过 JSON 解析直接返回原文 }
async function callProvider(provider, payload, cfg, opts) {
  opts = opts || {};
  const epErr = endpointError(provider.endpoint);
  if (epErr) throw new Error(epErr);
  const url = chatCompletionsUrl(provider.endpoint);
  const userContent = [{ type: 'text', text: payload.text }];
  if (payload.imageDataUrl) {
    userContent.push({ type: 'image_url', image_url: { url: payload.imageDataUrl } });
  }

  const body = {
    model: provider.model,
    temperature: Number(cfg.temperature ?? DEFAULTS.temperature),
    messages: [
      { role: 'system', content: opts.systemPrompt || systemPromptFor(cfg) },
      { role: 'user', content: userContent }
    ]
  };

  const ctrl = new AbortController();
  const rec = { ctrl, tabId: opts.tabId === undefined ? null : opts.tabId };
  ctrl._userStop = false;
  const timeoutMs = opts.timeoutMs || 45000;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  INFLIGHT.add(rec);   // 「停止」时按 tab 取消

  try {
    // 默认重试 1 次（共 2 次尝试）：批量答题时一次 429/5xx 抖动不该直接丢掉整道题。
    const res = await fetchWithRetry(fetch, url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + provider.apiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal
    }, {
      retries: Number(cfg?.llmRetries ?? 1),
      baseDelayMs: 500,
      maxDelayMs: 3000,
      onRetry: (info) => bgLog('LLM 重试', info.attempt, '次，延迟', info.delay + 'ms，原因:', info.error?.message || '')
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error('HTTP ' + res.status + ' ' + (txt || '').slice(0, 120));
    }
    const data = await res.json();
    const raw = extractContentText(data?.choices?.[0]?.message?.content);
    if (opts.raw) return { answer: raw.trim(), reasoning: '', raw };
    return parseAnswer(raw);
  } catch (e) {
    if (e?.name === 'AbortError') {
      if (ctrl._userStop) throw new Error('已取消（用户停止）');
      throw new Error('超时（' + Math.round(timeoutMs / 1000) + 's 无响应）');
    }
    if (/failed to fetch|networkerror|err_/i.test(e?.message || '')) {
      throw new Error('无法连接 API 端点（网络/代理中断或网关临时不可用）');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    INFLIGHT.delete(rec);
  }
}

// OpenAI 兼容响应的 content 可能是字符串，也可能是 [{type:'text',text:'...'}] 数组
function extractContentText(raw) {
  if (Array.isArray(raw)) {
    return raw.map(p => (typeof p === 'string' ? p : (p && typeof p === 'object' ? (p.text ?? '') : ''))).join('');
  }
  if (raw && typeof raw === 'object') return String(raw.text ?? '');
  return String(raw ?? '');
}

function asPlainText(v) {
  if (Array.isArray(v)) return v.map(asPlainText).join('');
  if (v && typeof v === 'object') return String(v.text ?? '');
  return String(v ?? '');
}

function parseAnswer(raw) {
  let text = extractContentText(raw).trim();
  // 去掉 think/scratchpad 标签
  text = text.replace(/<\/?[\w\u4e00-\u9fa5]+>/g, ' ').replace(/\s+\n/g, '\n').trim();
  // 提取第一个 JSON 对象
  const jsonSlice = text.match(/\{[^{}]*?"answer"\s*:\s*"[\s\S]*?"\s*[^{}]*?\}/);
  if (jsonSlice) text = jsonSlice[0];

  let answer = '', reasoning = '';
  try {
    const obj = JSON.parse(text);
    answer = asPlainText(obj.answer).trim();
    reasoning = asPlainText(obj.reasoning).trim();
  } catch {
    reasoning = text;
    answer = text.split(/\r?\n/)[0].trim();
  }
  return { answer, reasoning, raw };
}

// ===== 并行扇出 =====
// ===== 本地参考资料（Markdown 知识库）=====
// 文档原样存在 chrome.storage.local 的 refDocs 里；
// 索引（分词倒排）只放内存，service worker 休眠后按需重建（10 万字约 20ms）。
let _refCache = null; // { sig, index, chunkCount, docCount, builtAt }
let _refWarm = false;
let _refDocsCache = null;

function loadRefDocs() {
  if (_refDocsCache) return Promise.resolve(_refDocsCache);
  return new Promise(res => {
    try {
      chrome.storage.local.get({ refDocs: [] }, o => {
        _refDocsCache = Array.isArray(o.refDocs) ? o.refDocs : [];
        res(_refDocsCache);
      });
    } catch (e) { res([]); }
  });
}

function refSignature(docs) {
  return docs.map(d => d.id + ':' + (d.chars || (d.text ? d.text.length : 0))).join('|');
}

async function getRefIndex() {
  const all = await loadRefDocs();
  const docs = all.filter(d => d.enabled !== false && d.text);
  if (!docs.length) return null;

  const sig = refSignature(docs);
  if (_refCache && _refCache.sig === sig) return _refCache;

  const t0 = Date.now();
  const built = indexDocuments(docs.map(d => ({ id: d.id, name: d.name, text: d.text })));
  const totalChars = docs.reduce((n, d) => n + (d.text ? d.text.length : 0), 0);
  // 资料很小时准备全文（≤8k 字，覆盖所有可能的 refMaxChars 设置），供"全量注入"用
  const fullText = totalChars <= 8000
    ? docs.map(d => '【' + (d.name || '未命名') + '】\n' + String(d.text || '').trim()).join('\n\n')
    : '';
  _refCache = {
    sig,
    index: built.index,
    chunkCount: built.chunkCount,
    docCount: docs.length,
    totalChars,
    fullText,
    builtAt: Date.now()
  };
  bgLog('[refs] 索引就绪：', built.chunkCount, '块 /', docs.length, '份文档 /', totalChars, '字 /', Date.now() - t0, 'ms');
  return _refCache;
}

// 文档增删改后索引必须失效，否则会引用旧内容
if (!_refWarm) {
  _refWarm = true;
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.refDocs) { _refCache = null; _refDocsCache = null; }
    });
  } catch (e) { void e; }
}

// 把检索到的资料段落前置到题目文本（截图模式无文本可检索，跳过）
// 返回 { payload, refCount, hits }：hits 是命中的原始段落，供「对照模式」原样展示
async function injectRefs(payload, cfg) {
  const none = { payload, refCount: 0, hits: [] };
  if (!payload || !cfg || cfg.refEnabled === false) return none;
  if (payload.mode === 'image') return none;
  const q = String(payload.text || '').trim();
  if (q.length < 4) return none;

  let cache = null;
  try { cache = await getRefIndex(); } catch (e) { bgLog('[refs] 建索引失败:', e?.message || e); return none; }
  if (!cache) return none;

  const maxChars = Number(cfg.refMaxChars) || 2400;

  // 小资料全量注入：总量不超上限时直接全文带上，避免分段检索漏召回
  if (cache.fullText && cache.totalChars <= maxChars) {
    bgLog('[refs] 资料量小（', cache.totalChars, '字），全文注入');
    return {
      payload: { ...payload, text: buildFullRefPrompt(cache.fullText, cfg.refMode) + '\n\n' + payload.text },
      refCount: cache.docCount || 1,
      // 全文注入时没有"命中段落"的概念，整篇就是本地资料
      hits: [{ chunk: { section: '', text: cache.fullText }, docName: '全部资料', score: 0 }]
    };
  }

  let hits = [];
  try {
    hits = search(cache.index, q, { topK: Number(cfg.refTopK) || 4, maxChars });
  } catch (e) { bgLog('[refs] 检索异常:', e?.message || e); return none; }

  if (!hits.length) return none;
  bgLog('[refs] 命中', hits.length, '段 ←',
    hits.map(h => (h.docName || '未命名') + (h.chunk.section ? '#' + h.chunk.section : '')).join(' | '));

  return {
    payload: { ...payload, text: buildRefPrompt(hits, cfg.refMode) + '\n\n' + payload.text },
    refCount: hits.length,
    hits
  };
}

async function askAll(payload, onItem, meta) {
  const cfg = await ensureDefaults();
  const active = activeProviders(cfg);
  if (!active.length) throw new Error('未配置LLM，请在选项页添加服务商');

  const injected = await injectRefs(payload, cfg);
  payload = injected.payload;
  const refCount = injected.refCount || 0;

  const items = new Array(active.length);
  await Promise.all(active.map(async (p, i) => {
    let item;
    try {
      const t0 = Date.now();
      const r = await callProvider(p, payload, cfg, { tabId: meta?.tabId });
      if (!r.answer) {
        item = { id: p.id, label: p.label, model: p.model, ok: false, error: '模型返回空答案', ms: Date.now() - t0, refs: refCount };
      } else {
        item = { id: p.id, label: p.label, model: p.model, ok: true, answer: r.answer, reasoning: r.reasoning, raw: r.raw, ms: Date.now() - t0, refs: refCount };
      }
    } catch (e) {
      item = { id: p.id, label: p.label, model: p.model, ok: false, error: (e?.message) || String(e), ms: null, refs: refCount };
    }
    items[i] = item;
    if (onItem) { try { onItem(item); } catch(e) { void e; } }
  }));
  // 显式返回命中资料（对照模式要原文），不再往数组对象上挂 __refHits 旁路字段
  return { items, refHits: injected.hits || [], refCount };
}

// ===== 答案一致性 / 解析 =====
// 实现已抽到 src/answer-parse.js（纯函数，tests/answer-parse.test.mjs 覆盖）

function bgLog(...a) { try { if (globalThis.__QKU_DEBUG__) console.log('[qku-bg]', ...a); } catch(e) {} }

// ===== 历史记录（最近 200 条，写入 chrome.storage.local）=====
// 整批一次读写，避免并行多路写入互相覆盖；尊重 saveHistory 开关。
// 使用写锁队列化，防止并发竞态条件。
let _historyWriteLock = Promise.resolve();

async function saveHistoryMany(entries) {
  if (!entries || !entries.length) return;
  const cfg = await ensureDefaults();
  if (!cfg.saveHistory) return;
  
  // 串行化写入操作
  _historyWriteLock = _historyWriteLock.then(() => 
    new Promise((resolve) => {
      chrome.storage.local.get({ history: [] }, (cur) => {
        const list = [...entries, ...((cur && cur.history) || [])].slice(0, 200);
        chrome.storage.local.set({ history: list }, () => resolve());
      });
    })
  );
  return _historyWriteLock;
}

// ===== Tab 通信 =====
function pushToTab(tabId, type, payload, frameId) {
  if (tabId === undefined || tabId === null) return;
  try {
    const msg = { type, payload };
    const cb = () => { void chrome.runtime.lastError; };
    if (frameId !== undefined && frameId !== null) chrome.tabs.sendMessage(tabId, msg, { frameId }, cb);
    else chrome.tabs.sendMessage(tabId, msg, cb);
  } catch(e) { void e; }
}

async function getActiveTab() {
  return new Promise(resolve => {
    chrome.tabs.query({ active: true, currentWindow: true }, tabs => resolve(tabs?.[0]));
  });
}

// ===== 状态缓存（静默模式下 popup 显示用） =====
let lastStatus = { text: '就绪', loading: false };

// ===== 消息路由 =====
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) {
    try { sendResponse({ ok: false, error: 'forbidden' }); } catch (e) { void e; }
    return;
  }
  (async () => {
    try {
      if (!msg?.type) return sendResponse({ ok: false });

      // 配置查询（已剔除 apiKey 与内部 llm* 键，不下发给页面）
      if (msg.type === 'aqh/get-config') {
        const cfg = await ensureDefaults();
        return sendResponse({ ok: true, cfg: publicConfig(cfg) });
      }

      // 探活 / 状态查询（popup 用）
      if (msg.type === 'aqh/test') {
        const cfg = await ensureDefaults();
        const safe = cfg.providers.map(({ apiKey, endpoint, ...p }) => ({ ...p, hasKey: !!apiKey }));
        const refDocs = (await loadRefDocs()).filter(d => d.enabled !== false).length;
        return sendResponse({
          ok: true,
          cfg: safe,
          hasKey: safe.some(p => p.enabled && p.hasKey),
          providerCount: safe.filter(p => p.enabled).length,
          silentMode: !!cfg.silentMode,
          refEnabled: cfg.refEnabled !== false,
          refDocs,
          dualMode: !!cfg.dualMode,
          status: lastStatus
        });
      }

      // 参考资料：检索预览（选项页「测试检索」用，也用于排查"为什么没引用资料"）
      if (msg.type === 'refs/search') {
        const q = String(msg.payload?.query || '').trim();
        const docs = await loadRefDocs();
        if (!docs.length) {
          return sendResponse({ ok: true, docs: 0, chunks: 0, hits: [], note: '尚未导入任何文档' });
        }
        const cache = await getRefIndex();
        if (!cache) {
          return sendResponse({ ok: true, docs: docs.length, chunks: 0, hits: [], note: '文档均已停用' });
        }
        if (!q) {
          return sendResponse({
            ok: true, docs: cache.docCount, chunks: cache.chunkCount, hits: [],
            note: '共 ' + cache.docCount + ' 份文档、' + cache.chunkCount + ' 个可检索段落'
          });
        }
        const hits = search(cache.index, q, { topK: 5, maxChars: 4000 });
        return sendResponse({
          ok: true,
          docs: cache.docCount,
          chunks: cache.chunkCount,
          hits: hits.map(h => ({
            docName: h.docName || '未命名',
            section: h.chunk.section || '',
            score: Math.round(h.score * 100) / 100,
            chars: h.chunk.chars,
            preview: h.chunk.text.slice(0, 240)
          })),
          note: hits.length ? ('命中 ' + hits.length + ' 段') : '未命中：这段文字与资料相关度太低，答题时不会注入资料'
        });
      }

      // 停止：取消所有在途 LLM 请求
      if (msg.type === 'aqh/stop') {
        const aborted = abortInflight(sender.tab?.id);
        bgLog('收到停止指令，已取消在途请求', aborted, '个');
        return sendResponse({ ok: true, aborted });
      }

      // 状态更新（content.js 静默模式下推送）
      if (msg.type === 'aqh/status-update') {
        lastStatus = msg.payload || { text: '就绪', loading: false };
        return sendResponse({ ok: true });
      }

      // 截图
      if (msg.type === 'aqh/capture-visible-tab') {
        const tab = sender.tab || (await getActiveTab());
        return new Promise(resolve => {
          chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }, dataUrl => {
            if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
            resolve({ ok: true, dataUrl });
          });
        }).then(sendResponse);
      }

      // 单次问答（原 QuizKing 通道）
      if (msg.type === 'aqh/ask') {
        const payload = msg.payload || {};
        const tabId = sender.tab?.id;
        const cfg = await ensureDefaults();
        const active = activeProviders(cfg);
        if (!active.length) {
          return sendResponse({ ok: false, error: '未配置LLM' });
        }
        const reqId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        sendResponse({ ok: true, result: { reqId, pending: active.map(p => ({ id: p.id, label: p.label, model: p.model })), promptMode: cfg.promptMode } });

        // 异步扇出
        askAll(payload, item => pushToTab(tabId, 'aqh/ask-item', { reqId, item }), { tabId })
          .then(({ items }) => {
            pushToTab(tabId, 'aqh/ask-finish', { reqId, items, promptMode: cfg.promptMode });
            saveHistoryMany(
              items.filter(it => it.ok).map(it => ({
                ts: Date.now(),
                mode: payload.mode || 'text',
                question: (payload.text || '(图片)').slice(0, 2000),
                provider: it.label,
                answer: it.answer,
                reasoning: it.reasoning,
                model: it.model
              }))
            );
          })
          .catch(err => {
            pushToTab(tabId, 'aqh/ask-finish', { reqId, items: [], error: err?.message || String(err), promptMode: cfg.promptMode });
          });
        return;   // 已 sendResponse；后续结果通过 aqh/ask-item / aqh/ask-finish 推送
      }

      // （单题通道 aqh/auto-answer 已移除：content 统一走 batch）

      // 批量自动答题——返回所有答案
      if (msg.type === 'aqh/auto-answer-batch') {
        const questions = msg.payload.questions || [];
        const active = activeProviders(await ensureDefaults());
        bgLog('auto-answer-batch: 收到', questions.length, '题；可用服务商', active.length,
              active.map(p => p.id + ':' + p.model).join(',') || '(无)');
        if (!active.length) {
          bgLog('auto-answer-batch: 无可用服务商，直接失败');
          return sendResponse({ ok: false, error: '未配置LLM：请在选项页添加服务商并填写 API Key' });
        }

        // 批量并行推理
        const refMap = {};   // index → 本地资料原文片段（对照模式展示用）
        const answers = await Promise.all(questions.map(async q => {
          const isMulti = q.type === 'multi_choice';
          let prompt = q.stem + '\n';
          if (q.options?.length) {
            prompt += '\n选项:\n';
            q.options.forEach((o, i) => { prompt += String.fromCharCode(65 + i) + '. ' + o.text + '\n'; });
            prompt += isMulti
              ? '\n这是多选题。输出所有正确选项字母（如 A,C），严格JSON：{"answer":"A,C","reasoning":"简析"}'
              : '\n只输出选项字母（如 A），严格JSON：{"answer":"A","reasoning":"简析"}';
          } else {
            const blanks = Number(q.blankCount) || 1;
            prompt += blanks > 1
              ? '\n本题有 ' + blanks + ' 个空，请按顺序给出每个空的答案并用 | 分隔，只输出这些答案本身。'
                + '严格JSON：{"answer":"答案1|答案2","reasoning":"简析"}'
              : '\n请给出要填入的答案，只输出答案本身。严格JSON：{"answer":"...","reasoning":"简析"}';
          }
          try {
            const { items, refHits } = await askAll({ mode: 'text', text: prompt }, null, { tabId: sender.tab?.id });
            const best = getBestAnswer(items);
            const refUsed = (items.find(it => it.refs > 0) || {}).refs || 0;
            // 命中的资料原文（不加工），供页面并排显示；无关题返回空数组
            refMap[q.index] = toSnippets(refHits, { maxItems: 2, maxChars: 400 });
            bgLog('题', q.index, '服务商返回:', items.map(it => it.ok ? ('OK(' + (it.ms||0) + 'ms)') : ('FAIL:' + it.error)).join(' | '),
                  refUsed ? ('| 引用资料 ' + refUsed + ' 段') : '');
            if (best) {
              bgLog('题', q.index, '最佳答案:', JSON.stringify(best.answer).slice(0, 120));
              const resolved = resolveQuestionAnswer(q, best);
              if (!resolved.ok) bgLog('题', q.index, '!! 答案解析失败:', resolved.error);
              return { index: q.index, refs: refUsed, provider: best.label || '', model: best.model || '', ...resolved };
            }
            const reasons = items.map(it => it.ok ? '' : (it.error || '未知错误')).filter(Boolean);
            const detail = Array.from(new Set(reasons)).join('；').slice(0, 220);
            bgLog('题', q.index, '!! 无可用答案（所有服务商均失败）', detail);
            return { index: q.index, answer: '', reasoning: '', optionIndex: -1, ok: false,
              error: '所有服务商推理失败' + (detail ? ('：' + detail) : ''), refs: refUsed };
          } catch(e) {
            bgLog('题', q.index, '!! 推理异常:', e?.message || String(e));
            // null 表示"本次根本没检索"（如无可用服务商，askAll 在检索前就抛了），
            // 与"检索了但没命中"（[]）区分开，页面文案才说得准
            refMap[q.index] = null;
            return { index: q.index, answer: '', reasoning: '', optionIndex: -1, ok: false, error: e?.message || String(e), refs: 0 };
          }
        }));
        const withRefs = answers.filter(a => a.refs > 0).length;
        answers.forEach(a => {
          const v = refMap[a.index];
          // null = 没检索过；[] = 检索了没命中；数组 = 命中原文
          a.localRefs = (v === null) ? null : (v || []);
        });
        bgLog('auto-answer-batch: 返回', answers.filter(a => a.ok).length + '/' + answers.length, '题成功',
              '｜引用资料', withRefs + '/' + answers.length, '题');
        const qByIndex = new Map(questions.map(q => [q.index, q]));
        try {
          await saveHistoryMany(answers.filter(a => a.ok).map(a => {
            const q = qByIndex.get(a.index) || {};
            return {
              ts: Date.now(), mode: 'auto',
              question: String(q.stem || '').slice(0, 2000),
              provider: a.provider || '', model: a.model || '',
              answer: a.answer, reasoning: a.reasoning || ''
            };
          }));
        } catch (e) { void e; }
        sendResponse({ ok: true, answers, refsUsed: withRefs });
        return true;
      }

      return sendResponse({ ok: false, error: 'unknown' });
    } catch(e) {
      return sendResponse({ ok: false, error: e?.message || String(e) });
    }
  })();
  return true;
});

// ===== 快捷键 & 右键 =====
const MENU_IDS = { selection: 'aqh-selection', visible: 'aqh-visible', auto: 'aqh-auto', close: 'aqh-close' };

chrome.runtime.onInstalled.addListener(async () => {
  await ensureDefaults();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_IDS.selection, title: '抓取选区问AI', contexts: ['selection'] });
    chrome.contextMenus.create({ id: MENU_IDS.visible, title: '截图框选问AI', contexts: ['page'] });
    chrome.contextMenus.create({ id: MENU_IDS.auto, title: '🚀 自动检测并作答（不交卷）', contexts: ['page'] });
    chrome.contextMenus.create({ id: MENU_IDS.close, title: '关闭气泡', contexts: ['page'] });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === MENU_IDS.close) return pushToTab(tab?.id, 'aqh/close', {});
  const kind = info.menuItemId === MENU_IDS.selection ? 'selection' : info.menuItemId === MENU_IDS.auto ? 'auto' : 'visible';
  // 只在用户触发的那一层 frame 执行：避免页面里所有跨域 iframe 一起自动答题
  pushToTab(tab?.id, 'aqh/capture', { kind }, typeof info.frameId === 'number' ? info.frameId : 0);
});

chrome.commands.onCommand.addListener(async cmd => {
  // 诊断日志：快捷键无反应时，到 chrome://extensions → 本扩展「Service Worker 检查视图」
  // 看是否有此行；没有说明命令根本没到达扩展（快捷键被系统/其他扩展占用），
  // 此时页面级兜底监听会接棒；有此行但页面没反应则是 content 链路问题。
  bgLog('commands.onCommand:', cmd);
  if (cmd === 'auto-answer') {
    const tab = await getActiveTab();
    pushToTab(tab?.id, 'aqh/capture', { kind: 'auto' }, 0);
  }
  if (cmd === 'capture-selection') {
    const tab = await getActiveTab();
    pushToTab(tab?.id, 'aqh/capture', { kind: 'selection' });
  }
  if (cmd === 'capture-visible') {
    const tab = await getActiveTab();
    pushToTab(tab?.id, 'aqh/capture', { kind: 'visible' }, 0);
  }
  if (cmd === 'toggle-bubble') {
    const tab = await getActiveTab();
    pushToTab(tab?.id, 'aqh/capture', { kind: 'toggle' }, 0);
  }
});