// @vitest-environment happy-dom
/**
 * store-feed-cap.test.js —— SSE 合并不得让事件数组无界增长（2026-11-17）
 *
 * 真实缺陷：`mergeFeedEvents()` 每次 SSE 新事件都会「把本地已有尾部并回来」，
 * 而没有任何上限。用户实测会挂一整天面板 ⇒ 数组只增不减，渲染成本线性上升
 * （computed(feedRows) 每次都要过一遍全表）。
 *
 * 判据：
 *   1. mergeFeedEvents 必须对结果做截断（slice + MAX 常量）
 *   2. 上限值必须落在合理区间（300-2000）——太小会让「加载更多」白做，太大等于没限
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const store = readFileSync(path.join(SRC, 'store.js'), 'utf8');

function mergeBody() {
  const i = store.indexOf('function mergeFeedEvents');
  if (i < 0) return '';
  // 取到下一个顶层 function 之前
  const rest = store.slice(i);
  const next = rest.indexOf('\nfunction ', 1);
  return next > 0 ? rest.slice(0, next) : rest.slice(0, 2000);
}

describe('SSE 事件数组上限', () => {
  it('mergeFeedEvents 必须截断（不允许无界合并）', () => {
    const body = mergeBody();
    expect(body, '找不到 mergeFeedEvents').toBeTruthy();
    expect(body, '缺 slice 截断').toMatch(/\.slice\(0,\s*\w*MAX/);
    expect(body, '缺上限常量').toMatch(/const\s+\w*MAX\s*=\s*\d+/);
  });

  it('上限值必须落在 300-2000（太小浪费「加载更多」，太大等于没限）', () => {
    const body = mergeBody();
    const m = body.match(/const\s+\w*MAX\s*=\s*(\d+)/);
    expect(m, '缺上限常量').toBeTruthy();
    const n = Number(m[1]);
    expect(n, '上限 ' + n + ' 不在合理区间').toBeGreaterThanOrEqual(300);
    expect(n, '上限 ' + n + ' 不在合理区间').toBeLessThanOrEqual(2000);
  });
});