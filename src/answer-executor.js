/**
 * QuizKing Ultimate — answer-executor.js
 * 作答执行器：点击选项 / 填写输入框 / 多选多次点击
 * 来源：interface-assistant 移植
 *
 * 注意：highlight.js 在本文件之前加载（见 manifest.json），因此 window.QuizHighlight 可用。
 * 这里仍做懒解析，避免未来调整加载顺序时静默失效。
 */

window.AnswerExecutor = (() => {
  function qh() { return window.QuizHighlight || {}; }
  function qs() { return window.QuizSnapshot || {}; }

  function debugOn() { try { return !!localStorage.getItem('qkuDebug'); } catch (e) { return false; } }
  function log(...a) { try { if (debugOn()) console.log('[executor]', ...a); } catch(e) {} }

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  // 生成元素选择器：优先复用 quiz-snapshot 的实现，缺失时退化为 tag+id
  function buildSelector(el) {
    if (qs().buildSelector) return qs().buildSelector(el);
    if (el.id) return '#' + CSS.escape(el.id);
    return el.tagName.toLowerCase();
  }

  // doc：题目所在文档（iframe 内题目需传入其 contentDocument）
  function findEl(doc, selector) {
    const d = doc || document;
    try { return d.querySelector(selector); } catch(e) { log('querySelector 抛错:', selector, e.message); return null; }
  }

  // 验证选项是否真的被选中 —— 这是 P0 修复的核心：
  // 原生 click 对 React/Vue/自绘控件经常"调用了但状态没变"，不验证就会产生假成功。
  function hasSelectedClass(el) {
    return !!(el && el.classList && (
      el.classList.contains('selected') || el.classList.contains('checked') ||
      el.classList.contains('active') || el.classList.contains('is-active') ||
      el.classList.contains('is-checked')
    ));
  }

  function verifySelected(selector, doc) {
    const d = doc || document;
    const el = findEl(d, selector);
    if (!el) return false;
    // 1) 原生表单控件
    if (el.type === 'checkbox' || el.type === 'radio') {
      if (el.checked) return true;
    }
    // 2) ARIA 控件
    const ari = el.getAttribute && el.getAttribute('aria-checked');
    if (ari === 'true') return true;
    // 3) 真正状态在内部 input 上（点的是 label/容器）
    const inner = el.querySelector && el.querySelector('input[type=radio], input[type=checkbox]');
    if (inner && inner.checked) return true;
    // 4) 自绘控件：只认选项自身及其最多 2 层祖先的选中态 class；
    //    且该祖先内不能包含多个选项控件（否则可能是"当前题"容器带 active，造成假成功）
    if (hasSelectedClass(el)) return true;
    let p = el.parentElement;
    let depth = 0;
    while (p && p !== d.body && p !== d.documentElement && depth < 2) {
      if (hasSelectedClass(p)) {
        const ctrls = p.querySelectorAll
          ? p.querySelectorAll('input[type=radio], input[type=checkbox], [role=radio], [role=checkbox]')
          : [];
        if (!ctrls || ctrls.length <= 1) return true;
      }
      p = p.parentElement;
      depth++;
    }
    return false;
  }

  // 可填写字段选择器：必须与 quiz-snapshot 的 FIELD_SELECTOR 完全一致，
  // 否则「第 N 个空」的全局序号会对不上。
  const FIELD_SEL_FALLBACK = 'input[type=text], input:not([type]), textarea, [contenteditable]:not([contenteditable="false"])';
  function fieldSelector() { return (qs().FIELD_SELECTOR) || FIELD_SEL_FALLBACK; }

  function isCE(el) {
    return !!el && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA'
      && typeof el.getAttribute === 'function'
      && el.getAttribute('contenteditable') != null
      && String(el.getAttribute('contenteditable')).toLowerCase() !== 'false';
  }

  function allFields(doc) {
    const d = doc || document;
    try {
      return Array.from(d.querySelectorAll(fieldSelector()))
        .filter(e => !(e.closest && e.closest('.qku-answer-mark')));
    } catch (e) { return []; }
  }

  // React/Vue 受控组件的 value tracker 只认「原生 setter + input 事件」；
  // 直接 el.value = x 会被框架判定为"值没变"，下次重渲染又把值清掉（填空实战踩过）。
  function setNativeValue(el, text) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    let done = false;
    try {
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) { desc.set.call(el, text); done = true; }
    } catch (e) { void e; }
    if (!done) { try { el.value = text; } catch (e) { void e; } }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  // 富文本（Quill / ProseMirror 等）认 execCommand 的输入事件；
  // 直接覆盖 textContent 会让编辑器内部状态与 DOM 不一致，部分编辑器会整块丢字。
  function setRichText(el, text) {
    try { el.focus && el.focus(); } catch (e) { void e; }
    const d = el.ownerDocument || document;
    try {
      const sel = d.getSelection && d.getSelection();
      if (sel) {
        const range = d.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      if (d.execCommand && d.execCommand('insertText', false, text)) {
        try {
          const sel2 = d.getSelection();
          const r2 = d.createRange();
          r2.selectNodeContents(el);
          r2.collapse(false);
          sel2.removeAllRanges();
          sel2.addRange(r2);
        } catch (e) { void e; }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      }
    } catch (e) { void e; }
    el.textContent = text;
    try {
      const d2 = el.ownerDocument || document;
      const sel = d2.getSelection && d2.getSelection();
      const range = d2.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      if (sel) { sel.removeAllRanges(); sel.addRange(range); }
    } catch (e) { void e; }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  // 多空题：模型按 "a|b" 返回；兼容逗号/分号/顿号分隔，以及"恰好两个词"的兜底
  function splitBlankAnswers(raw, count) {
    const s = String(raw || '').trim();
    if (count <= 1 || !s) return [s];
    let parts = s.split(/\s*[|｜]\s*/).filter(Boolean);
    // 分号/顿号是安全分隔符；逗号在英文答案里可能属于答案本身（如 "Beijing, Shanghai"），
    // 只在 3 个空以上时才用逗号拆。
    if (parts.length < count) parts = s.split(/\s*[;；、]\s*/).filter(Boolean);
    if (parts.length < count && count >= 3) parts = s.split(/\s*[,，]\s*/).filter(Boolean);
    if (parts.length < count && count === 2) {
      const w = s.split(/\s+/).filter(Boolean);
      if (w.length === 2) parts = w;
    }
    if (parts.length < count) parts = [s];
    return parts;
  }

  // 完整事件序列（兼容受控组件），点击未生效时补发
  function dispatchClickSequence(el, doc) {
    const d = doc || document;
    try {
      const view = d.defaultView || window;
      const opts = { bubbles: true, cancelable: true, view };
      ['mousedown', 'mouseup', 'click', 'pointerdown', 'pointerup'].forEach(type => {
        const Ctor = type.startsWith('pointer') ? view.PointerEvent : view.MouseEvent;
        el.dispatchEvent(new Ctor(type, opts));
      });
      return true;
    } catch(e) { log('事件序列点击失败:', e.message); return false; }
  }

  async function clickOption(selector, dryRun, doc) {
    if (dryRun) return true;
    const el = findEl(doc, selector);
    if (!el) { log('element not found:', selector, '| doc 是 iframe?', !!(doc && doc !== document)); return false; }
    log('click:', selector, '| tag=', el.tagName, '| disabled=', !!el.disabled);
    try {
      el.click();
      await sleep(60);
      if (verifySelected(selector, doc)) return true;
      // 原生 click 未改变选中态 → 补发事件序列（受控组件常见）
      log('原生 click 未生效，降级事件序列:', selector);
      dispatchClickSequence(el, doc);
      await sleep(60);
      if (verifySelected(selector, doc)) return true;
      log('点击后仍验证失败（可能需人工）:', selector);
      return false;
    } catch(e) {
      log('clickOption 异常，降级事件序列:', e.message);
      try {
        const e2el = findEl(doc, selector);
        if (e2el) { dispatchClickSequence(e2el, doc); await sleep(60); return verifySelected(selector, doc); }
      } catch(e2) { log('force click failed:', e2.message); }
      return false;
    }
  }

  // opts: { dryRun, doc }
  async function executeAnswer(question, answer, opts) {
    opts = opts || {};
    const dryRun = opts.dryRun;
    const doc = opts.doc || document;
    const type = question.type;
    const reason = answer.reasoning || answer.reason || '';

    switch (type) {
      case 'single_choice':
      case 'true_false': {
        const idx = answer.optionIndex;
        if (idx === undefined || idx === null || idx < 0) {
          qh().showPanel && qh().showPanel('⚠ 作答失败', '无法确定选项', '推理结果缺少选项索引');
          return false;
        }
        const opt = question.options[idx];
        if (!opt || !opt.selector) {
          qh().showPanel && qh().showPanel('⚠ 作答失败', '选项元素未找到', '页面结构可能已变化');
          return false;
        }

        qh().highlightElement && qh().highlightElement(opt.selector, doc);
        qh().moveCursor && qh().moveCursor(opt.selector, doc);
        qh().showPanel && qh().showPanel(dryRun ? '📖 讲解' : '🖱 选择', '[' + opt.text + ']', reason);

        if (!dryRun) {
          await sleep(300);
          return await clickOption(opt.selector, false, doc);
        }
        return true;
      }

      case 'multi_choice': {
        const indices = answer.optionIndices || [];
        if (indices.length === 0) return false;
        let allOk = true;
        for (const idx of indices) {
          const opt = question.options[idx];
          if (!opt || !opt.selector) { allOk = false; continue; }
          qh().highlightElement && qh().highlightElement(opt.selector, doc);
          qh().showPanel && qh().showPanel('☑ 多选', '[' + opt.text + ']', reason);
          if (!dryRun) { await sleep(200); const ok = await clickOption(opt.selector, false, doc); if (!ok) allOk = false; }
        }
        return allOk;
      }

      case 'fill_blank':
      case 'short_answer': {
        const text = answer.answer || '';
        if (!text) return false;
        const fields = allFields(doc);
        // 优先按「全局空位」精确取框：即使题目锚点被 SPA 重渲染冲掉，
        // 也不会把每道填空题的答案都写进页面第一个输入框。
        let positions = Array.isArray(question.blankPositions) ? question.blankPositions : null;
        // 动态表单可能增删输入框：字段总数对不上时，全局序号已不可信，退回锚点定位
        if (positions && question.fieldCount && fields.length !== question.fieldCount) {
          positions = null;
        }
        let targets = [];
        if (positions && positions.length) {
          targets = positions.map(p => fields[p]).filter(Boolean);
        }
        if (!targets.length) {
          let root = null;
          try { root = qs().findQuestionRoot && qs().findQuestionRoot(doc, question.index); } catch (e) { void e; }
          const scope = (root && root !== doc.body) ? root : doc;
          targets = allFields(scope);
          if (!targets.length) targets = fields;
        }
        if (!targets.length) return false;

        const count = Math.max(1, question.blankCount || targets.length);
        const values = splitBlankAnswers(text, count);
        let allOk = true;
        // 多空题但答案拆不出足够份数：绝不把同一个答案重复写进每个空
        if (count > 1 && values.length < count) allOk = false;
        if (targets.length < count) allOk = false;
        for (let i = 0; i < targets.length && i < count; i++) {
          const input = targets[i];
          const val = values[i];
          qh().highlightElement && qh().highlightElement(buildSelector(input), doc);
          qh().showPanel && qh().showPanel('⌨ 填入', String(val || '').substring(0, 30), reason);
          if (dryRun) continue;
          if (!val) { allOk = false; continue; }
          try { input.focus && input.focus(); } catch (e) { void e; }
          if (isCE(input)) setRichText(input, val);
          else setNativeValue(input, val);
          const written = isCE(input) ? (input.textContent || '').trim() : (input.value || '').trim();
          if (!written) allOk = false;
        }
        return dryRun ? true : allOk;
      }

      default:
        qh().showPanel && qh().showPanel('⚠ 未知题型', '无法处理: ' + type, '请手动作答');
        return false;
    }
  }

  return { executeAnswer, clickOption };
})();
