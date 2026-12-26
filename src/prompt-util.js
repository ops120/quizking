/**
 * QuizKing — prompt-util.js
 * Prompt 模式选择（纯函数，可单测）：promptMode 决定真正发给模型的系统提示词。
 */
export const DEFAULT_SYSTEM_PROMPT = '你是一个严谨的解题助手。输出严格JSON：{"answer":"答案","reasoning":"解析"}。只输出JSON，不要其他文字。';
export const DEFAULT_REASONING_PROMPT = '你是一位严谨的解题助手。用户会给你网页上截取的一道题目。请仔细阅读，输出严格的 JSON：{"answer":"...","reasoning":"..."}，不要任何额外文字、不要 markdown 代码块。answer 用最简洁的方式给出最终答案；reasoning 解释关键步骤（中文）。';

export function systemPromptFor(cfg) {
  const c = cfg || {};
  if (c.promptMode === 'custom') return c.systemPrompt || DEFAULT_SYSTEM_PROMPT;
  return c.reasoningPrompt || DEFAULT_REASONING_PROMPT;
}
