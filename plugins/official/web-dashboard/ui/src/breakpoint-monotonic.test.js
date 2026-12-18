// @vitest-environment happy-dom
/**
 * breakpoint-monotonic.test.js —— 窗口变宽时主区不得变窄（2026-11-17）
 *
 * 真实缺陷（第 48 轮实测发现）：
 *   1279px  侧栏 168 + 主区 863 + 右栏 248
 *   1281px  侧栏 200 + 主区 781 + 右栏 300   ← 窗口宽了 2px，主区反而窄了 82px
 *
 * 根因：900-1280 段把两侧栏收窄到 168/248，>1280 又回落到默认 200/300 ——
 * 两侧栏同时加宽 84px 全从主区扣。这是断点设计的方向性错误：
 * 宽屏应该给主区更多空间，不是更少。
 *
 * 判据（源码级）：解析每个断点段的 --rail-w / --rightbar-w，
 * 断言「主区宽度 = 视口 - 两栏」随视口单调不减。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(SRC, 'style.css'), 'utf8');

/** 收集所有定义 --rail-w / --rightbar-w 的 @media 段 */
function segments() {
  const out = [];
  // 默认值（无媒体查询）
  const defRail = css.match(/^\s*--rail-w:\s*(\d+)px/m);
  const defRight = css.match(/^\s*--rightbar-w:\s*(\d+)px/m);
  out.push({ min: 0, max: Infinity, rail: defRail ? +defRail[1] : null, right: defRight ? +defRight[1] : null });

  // 2026-11-17：原正则要求第一组必须含 min-width，于是 <900 的「只有 max-width」块被整个漏掉，
  // 解析只拿到 1 条 ⇒ 反向断言把已有规则误报成「解析失败」。
  // 改为捕获任意条件串，再从中分别提取 min/max。
  const re = /@media\s*([^{]+?)\s*\{/g;
  let m;
  while ((m = re.exec(css))) {
    // 取该块内容
    let depth = 0, i = m.index + m[0].length - 1;
    const start = i;
    while (i < css.length) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') { depth--; if (depth === 0) break; }
      i++;
    }
    const body = css.slice(start, i + 1);
    const rail = body.match(/--rail-w:\s*(\d+)px/);
    const right = body.match(/--rightbar-w:\s*(\d+)px/);
    if (!rail && !right) continue;
    const cond = m[1];
    if (!/width/.test(cond)) continue;
    const minM = cond.match(/min-width:\s*(\d+)px/);
    const maxM = cond.match(/max-width:\s*(\d+)px/);
    out.push({
      min: minM ? +minM[1] : 0,
      max: maxM ? +maxM[1] : Infinity,
      rail: rail ? +rail[1] : null,
      right: right ? +right[1] : null,
    });
  }
  return out;
}

/** 在给定视口宽度下，按「后定义者覆盖」求生效的栏宽 */
function effectiveWidths(segs, vw) {
  let rail = 0, right = 0;
  for (const s of segs) {
    if (vw < s.min || vw > s.max) continue;
    if (s.rail !== null) rail = s.rail;
    if (s.right !== null) right = s.right;
  }
  return { rail, right, main: vw - rail - right };
}

describe('断点单调性', () => {
  it('窗口变宽时主区宽度不得变小', () => {
    const segs = segments();
    // 反向断言：至少要解析到「默认档 + 移动端档」两条。
    // 2026-11-17：简化后只剩 :root 168/248 与 <900 的 0/0 两条，
    // 原先写死的 >=3 会误报 —— 但下限仍必须有，否则解析失败会静默通过。
    expect(segs.length, '栏宽定义解析失败').toBeGreaterThanOrEqual(2);

    const bad = [];
    let prev = null;
    for (let vw = 900; vw <= 2000; vw += 10) {
      const e = effectiveWidths(segs, vw);
      if (e.main <= 0) { bad.push(vw + 'px 主区宽度 <= 0'); break; }
      if (prev && e.main < prev.main - 1) {
        bad.push(vw + 'px: 主区 ' + e.main + ' < 上一档 ' + prev.main + '（窗口变宽主区反而变窄）');
        break;
      }
      prev = { vw, main: e.main };
    }
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it('反向断言：各档主区宽度都是正数且合理', () => {
    const segs = segments();
    for (const vw of [1024, 1280, 1440, 1920]) {
      const e = effectiveWidths(segs, vw);
      expect(e.main, vw + 'px 下主区宽度异常').toBeGreaterThan(500);
    }
  });
  it('反向断言：默认档两条栏宽都必须存在（防「删掉一条」这类退化）', () => {
    // ⚠️ 本护栏**不**覆盖「栏宽被删掉」这种情况：删掉 --rightbar-w 后右栏归 0，
    // 主区反而变大，单调性照样成立（实测变异为绿）。所以单独加这一条。
    expect(css, '缺 --rail-w 默认值').toMatch(/^\s*--rail-w:\s*\d+px/m);
    expect(css, '缺 --rightbar-w 默认值').toMatch(/^\s*--rightbar-w:\s*\d+px/m);
    expect(css, '缺移动端 0/0 覆盖').toMatch(/--rail-w:\s*0px[^}]*--rightbar-w:\s*0px/);
  });
});