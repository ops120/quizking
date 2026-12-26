// ESLint 扁平配置：只做"能出事"的规则（未定义变量/重复声明/不可达代码等），
// 不做风格约束，避免为了排版改写大量历史代码。
const BROWSER_GLOBALS = {
  window: 'readonly', document: 'readonly', navigator: 'readonly', location: 'readonly',
  localStorage: 'readonly', sessionStorage: 'readonly', console: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
  fetch: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', AbortController: 'readonly',
  Event: 'readonly', CustomEvent: 'readonly', MouseEvent: 'readonly', PointerEvent: 'readonly',
  Node: 'readonly', NodeFilter: 'readonly', CSS: 'readonly', MutationObserver: 'readonly',
  HTMLElement: 'readonly', HTMLInputElement: 'readonly', HTMLTextAreaElement: 'readonly',
  getComputedStyle: 'readonly', requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly',
  Image: 'readonly', Blob: 'readonly', FileReader: 'readonly', btoa: 'readonly', atob: 'readonly',
  performance: 'readonly', queueMicrotask: 'readonly', structuredClone: 'readonly',
  chrome: 'readonly', indexedDB: 'readonly', confirm: 'readonly',
  // 扩展内部跨脚本挂载的全局（answer-badge / highlight / quiz-snapshot）
  QuizBadge: 'readonly', QuizHighlight: 'readonly', QuizSnapshot: 'readonly', AnswerExecutor: 'readonly',
};
const NODE_GLOBALS = {
  process: 'readonly', Buffer: 'readonly', console: 'readonly', URL: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
  fetch: 'readonly', AbortController: 'readonly', structuredClone: 'readonly', performance: 'readonly',
};

const BASE_RULES = {
  'no-undef': 'error',
  'no-redeclare': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-class-members': 'error',
  'no-dupe-args': 'error',
  'no-unreachable': 'error',
  'no-fallthrough': 'error',
  'no-constant-condition': ['error', { checkLoops: false }],
  'no-cond-assign': ['error', 'except-parens'],
  'no-self-assign': 'error',
  'no-unsafe-negation': 'error',
  'no-async-promise-executor': 'error',
  'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^(e|err|_)$' }],
  'no-empty': ['warn', { allowEmptyCatch: true }],
};

export default [
  {
    ignores: ['node_modules/**', 'dist/**', 'tmp/**', 'tests/fixtures/**', '.doc/**', '.workbuddy/**', '.zcode/**'],
  },
  {
    // 扩展里以 ES module 形式加载的脚本
    files: ['src/background.js', 'src/refs.js', 'src/net-util.js', 'src/answer-parse.js', 'src/prompt-util.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: BROWSER_GLOBALS },
    rules: BASE_RULES,
  },
  {
    // content script / 选项页 / popup：普通脚本，挂 window 全局
    files: ['src/*.js'],
    ignores: ['src/background.js', 'src/refs.js', 'src/net-util.js', 'src/answer-parse.js', 'src/prompt-util.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: { ...BROWSER_GLOBALS, module: 'readonly' } },
    rules: BASE_RULES,
  },
  {
    files: ['tests/**/*.mjs', 'scripts/**/*.mjs', 'eslint.config.mjs'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: { ...NODE_GLOBALS, ...BROWSER_GLOBALS } },
    rules: { ...BASE_RULES, 'no-undef': 'error' },
  },
  {
    files: ['tests/fixtures/**'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: BROWSER_GLOBALS },
  },
];
