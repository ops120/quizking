// prompt-util 单测：promptMode 必须决定真正发给模型的系统提示词。
// 之前 reasoningPrompt 字段只在选项页出现、后台从不读取，用户在"解析 Prompt"里的修改完全无效。
import { systemPromptFor, DEFAULT_SYSTEM_PROMPT, DEFAULT_REASONING_PROMPT } from '../src/prompt-util.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}

console.log('== promptMode 选择 ==');
ok(systemPromptFor({ promptMode: 'reason', reasoningPrompt: 'R', systemPrompt: 'S' }) === 'R', 'reason 模式使用解析 Prompt');
ok(systemPromptFor({ promptMode: 'custom', reasoningPrompt: 'R', systemPrompt: 'S' }) === 'S', 'custom 模式使用自定义 Prompt');
ok(systemPromptFor({ promptMode: 'reason' }) === DEFAULT_REASONING_PROMPT, '解析 Prompt 缺省回退默认解析提示词');
ok(systemPromptFor({ promptMode: 'custom' }) === DEFAULT_SYSTEM_PROMPT, '自定义 Prompt 缺省回退默认系统提示词');
ok(systemPromptFor(null) === DEFAULT_REASONING_PROMPT, '空配置安全');

console.log('');
if (fail) { console.log('----- ' + pass + ' 通过 / ' + fail + ' 失败 -----'); process.exit(1); }
console.log('----- ' + pass + ' 全部通过 -----');
