// composables/usePersistedRef.js —— 带 localStorage 持久化的 ref（2026-11-17 第 258 轮）
//
// 背景：项目里 6 处各自手写 localStorage.getItem/setItem（vrc.theme / bh_favs /
// bh_recent / ga_last_seen / sv_recent / ws_sort），每处都要自己处理
// 「隐私模式抛异常」「JSON 解析失败」「默认值」。
//
// 而用户偏好类状态（筛选/排序）大部分**完全没持久化** —— LogsView 的 5 个筛选
// 切走再回来就重置。
//
// 这个工具把这些样板收口：
//   const sortBy = usePersistedRef('ws_sort', 'recent')      // 字符串
//   const favs = usePersistedRef('bh_favs', [], { json: true })  // 数组/对象

import { ref, watch } from 'vue';

/**
 * @param {string} key localStorage 键
 * @param {*} fallback 读不到 / 解析失败时的默认值
 * @param {{ json?: boolean }} [opts] json=true 时按 JSON 读写（对象/数组）
 */
export function usePersistedRef(key, fallback, opts = {}) {
  const useJson = opts.json === true;
  let initial = fallback;

  try {
    const raw = localStorage.getItem(key);
    if (raw !== null && raw !== '') {
      if (useJson) {
        const parsed = JSON.parse(raw);
        // 类型守卫：解析出来的必须与 fallback 同类，否则用 fallback
        if (Array.isArray(fallback)) {
          if (Array.isArray(parsed)) initial = parsed;
        } else if (typeof parsed === typeof fallback) {
          initial = parsed;
        }
      } else {
        initial = raw;
      }
    }
  } catch {
    // 隐私模式 / 损坏的 JSON ⇒ 用 fallback
  }

  const r = ref(initial);

  watch(r, (v) => {
    try {
      if (v === null || v === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, useJson ? JSON.stringify(v) : String(v));
    } catch {
      /* 隐私模式忽略 */
    }
  }, { deep: useJson });

  return r;
}
