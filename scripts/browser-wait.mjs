#!/usr/bin/env node
//
// wait-for.mjs —— 在浏览器页面里轮询等待条件成立（替代固定 sleep）2026-11-17 第 183 轮
//
// 为什么需要：第 182 轮我用固定 6000ms 等搜索结果，误判「搜索无结果」——
// 实际是 Vue 更新 + 图片加载还没完成。这是同类错误的第 9 次（88/104/111/115/118/134/149/150/182）。
//
// 固定 sleep 的根本问题：它只能覆盖「我知道要等多久」的场景。
// 而网络请求、Vue 响应式更新、图片解码的耗时都是变化的。
//
// 用法（在 ego_script / page.evaluate 里）：
//
//   await waitFor(() => document.querySelectorAll('.sv-row').length > 0, 15000);
//
// 返回：{ ok: true, ms } 或 { ok: false, ms, lastValue }

export async function waitFor(predicate, timeoutMs = 15000, intervalMs = 200) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const v = predicate();
      last = v;
      if (v) return { ok: true, ms: Date.now() - start };
    } catch (e) {
      last = 'throw: ' + (e && e.message);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { ok: false, ms: Date.now() - start, lastValue: last };
}

// 等「元素数量达到 N」的便捷包装
export function waitForCount(selector, n = 1, timeoutMs = 15000) {
  return waitFor(() => document.querySelectorAll(selector).length >= n, timeoutMs);
}

// 等「元素从有变无」（弹窗关闭之类）
export function waitForGone(selector, timeoutMs = 10000) {
  return waitFor(() => !document.querySelector(selector), timeoutMs);
}

// 等「元素出现」（弹窗打开之类）
export function waitForPresent(selector, timeoutMs = 15000) {
  return waitFor(() => !!document.querySelector(selector), timeoutMs);
}

// 各视图的「就绪标志」选择器（第 195/196 轮实测校准）。
//
// 为什么需要这张表：用通用的 `innerText.length > 20` 当就绪条件会立刻满足
// （页面刚渲染完标题就超过 20 字符）⇒ 量到未就绪的数据：
//   charts    测出 37 字符   实际 634
//   logs      测出 75 字符   实际 8136
//   recommend 测出 96 字符   实际 4578
//
// 每个视图必须用**自己的**标志。这张表是唯一来源，改视图时同步更新。
export const VIEW_READY = {
  feed: '[data-view-ready="feed"]',
  friends: '[data-view-ready="friends"]',
  tracked: '[data-view-ready="tracked"]',
  players: '[data-view-ready="players"]',
  notifications: '[data-view-ready="notifications"]',
  search: '[data-view-ready="search"]',
  favorites: '[data-view-ready="favorites"]',
  worlds: '[data-view-ready="worlds"]',
  avatars: '[data-view-ready="avatars"]',
  prints: '[data-view-ready="prints"]',
  booth: '[data-view-ready="booth"]',
  groups: '[data-view-ready="groups"]',
  announcements: '[data-view-ready="announcements"]',
  recommend: '[data-view-ready="recommend"]',
  xworlds: '[data-view-ready="xworlds"]',
  events: '[data-view-ready="events"]',
  logs: '[data-view-ready="logs"]',
  charts: '[data-view-ready="charts"]',
  report: '[data-view-ready="report"]',
  moderation: '[data-view-ready="moderation"]',
  tools: '[data-view-ready="tools"]',
  settings: '[data-view-ready="settings"]',
  open: '[data-view-ready="open"]',
};

// 等某个视图就绪（用上表的标志，而不是文本长度）
export function waitForView(view, timeoutMs = 15000) {
  const sig = VIEW_READY[view];
  if (!sig) throw new Error('未登记的视图: ' + view + '（请先在 VIEW_READY 里加就绪标志）');
  return waitFor(() => document.querySelectorAll(sig).length > 0, timeoutMs);
}