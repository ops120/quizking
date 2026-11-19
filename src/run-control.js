/**
 * QuizKing — run-control.js
 * 自动答题的运行控制状态机（暂停 / 停止 / 复位）。
 *
 * 为什么单独抽出来：之前只有 autoAnswerInner 闭包里的一个 paused 变量，
 * 既没法测，也没有"停止"语义——点了停止后已发出的批次仍然会继续点页面。
 * 现在状态机与执行流解耦，content.js 只负责在每个可中断点查询它。
 */
window.RunControl = (() => {
  'use strict';

  function create(initial) {
    const s = { paused: false, stopped: false };
    if (initial && typeof initial === 'object') {
      s.paused = !!initial.paused;
      s.stopped = !!initial.stopped;
    }

    const api = {
      get paused() { return s.paused; },
      get stopped() { return s.stopped; },
      get active() { return !s.stopped && !s.paused; },

      pause() {
        if (s.stopped) return false;
        s.paused = true;
        return true;
      },
      resume() {
        if (s.stopped) return false;
        s.paused = false;
        return true;
      },
      togglePause() {
        if (s.stopped) return false;
        s.paused = !s.paused;
        return s.paused;
      },
      // 停止是终态：必须显式 reset 才能再跑
      stop() {
        s.stopped = true;
        s.paused = false;
        return true;
      },
      reset() {
        s.paused = false;
        s.stopped = false;
        return true;
      },
      snapshot() { return { paused: s.paused, stopped: s.stopped }; }
    };
    return api;
  }

  return { create };
})();
