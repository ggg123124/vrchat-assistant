// @vitest-environment happy-dom
/**
 * black-white-separation.test.js —— 黑白分明（2026-11-17）
 *
 * 用户原话（2026-10 记入 USER.md）：「你要黑你就黑。要白就白。你这个是什么东西」
 * 并明确要求 浅色/深色/跟随系统 三态。
 *
 * 第 86 轮实测（解析 style.css 所有 hex 令牌，算 WCAG 相对亮度）：
 *
 *   深色档背景：--bg 0.002 / --surface 0.004 / --surface-2 0.007 / --surface-3 0.010
 *   浅色档背景：--bg 0.931 / --surface 1.000 / --surface-2 0.889 / --surface-3 0.809
 *
 *   **两端彻底分离，没有 0.15-0.55 的中间灰背景。**
 *
 * 唯一的中间灰是 `--text-dim`（lum 0.261、sat 0.054），它承担次要文字
 * （meta/sub/label/count/placeholder，11px 以下），是排版层次的必要手段，不是缺陷。
 *
 * 判据：
 *   1. 所有背景/表面类令牌必须落在「近黑」(<0.06) 或「近白」(>0.75)，不得在中间
 *   2. 反向断言：必须真的解析到两档（深色 + 浅色）各自的 4 个表面令牌
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(SRC, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function lum(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  if (h.length !== 6) return null;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const f = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

describe('黑白分明', () => {
  it('背景/表面令牌必须落在近黑或近白，不得是中间灰', () => {
    const hits = [...css.matchAll(/(--(?:bg|surface[\w-]*)):\s*(#[0-9a-fA-F]{3,8})/g)];
    expect(hits.length, '背景令牌解析失败（应至少 8 个：深浅各 4）').toBeGreaterThanOrEqual(8);
    const bad = [];
    for (const m of hits) {
      const L = lum(m[2]);
      if (L === null) continue;
      if (L > 0.06 && L < 0.75) bad.push(m[1] + ' ' + m[2] + ' lum=' + L.toFixed(3));
    }
    expect(bad, '这些背景是中间灰（用户明确要求黑白分明）:\n' + bad.join('\n')).toEqual([]);
  });

  it('反向断言：深浅两档都必须有 4 个表面令牌', () => {
    const names = [...css.matchAll(/--(?:bg|surface[\w-]*):/g)].map((m) => m[0]);
    const deep = names.filter((n) => n.includes('surface')).length;
    expect(deep, '表面令牌数量异常（深浅各 3 个 surface + 各 1 个 bg = 8）').toBeGreaterThanOrEqual(6);
    // 实际形态：深色是 :root 默认值，浅色是 html:not(.app-dark) 覆盖（与 PrimeVue 的
    // darkModeSelector='.app-dark' 对齐）。断言两种形态都存在。
    expect(css, '缺浅色覆盖块 html:not(.app-dark)').toMatch(/html:not\(\.app-dark\)\s*\{/);
    expect(css, '缺默认（深色）:root 令牌').toMatch(/:root\s*\{[^}]*--bg:/);
  });
});