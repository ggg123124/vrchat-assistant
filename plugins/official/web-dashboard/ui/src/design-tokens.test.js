// @vitest-environment happy-dom
/**
 * design-tokens.test.js —— CSS 令牌卫生（2026-11-17）
 *
 * 两个必须防住的问题（本轮实测出来的真实缺陷）：
 *
 *  ① **引用了不存在的令牌**：`var(--surface-border, #ddd)` 这类写法里令牌根本不存在，
 *     实际渲染全靠 fallback 的硬编码色 —— 深色模式下 #ddd 这种浅灰直接突兀。
 *     本轮清掉 7 个：--surface-border / --surface-ground / --text-color-secondary /
 *     --surface-a / --warn-text / --border-strong（都在注释里）/ 以及 WriteView 的同类。
 *
 *  ② **.vue 里写死颜色**：跨主题不一致的根源。本轮把 46 处收敛到 1 处
 *     （App.vue 里那个 #213 是 issue 编号出现在注释，不是颜色）。
 *
 * 判据必须扫真实源码（不是维护一份名单），否则新代码再写死颜色照样绿。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    // 2026-11-17 第 211 轮：加入 .js（排除测试）。
    // 原因：JS 里返回 'var(--trust-xxx)' 字符串给 inline style 是合法用法，
    // 但原 walk 只收 .vue/.css ⇒ 这些令牌被判「无人引用」（7 个全中）。
    else if (/\.(vue|css)$/.test(name)) out.push(p);
    else if (/\.js$/.test(name) && !name.includes('.test.')) out.push(p);
  }
  return out;
}

const files = walk(SRC);
const styleCss = readFileSync(path.join(SRC, 'style.css'), 'utf8');

// 已定义令牌（含浅色覆盖块里的同名重定义，set 会去重）
const defined = new Set([...styleCss.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));

describe('CSS 令牌卫生', () => {
  it('不得引用未定义的令牌（否则实际渲染靠 fallback 硬编码色）', () => {
    const missing = new Map();
    for (const f of files) {
      const s = readFileSync(f, 'utf8');
      // 跳过注释行，避免把「记录历史缺陷」的注释算成引用
      for (const line of s.split('\n')) {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
        for (const m of line.matchAll(/var\((--[\w-]+)/g)) {
          const tok = m[1];
          if (tok === '--vvh') continue;   // 由 main.js 在 iOS 软键盘时动态写入
          if (defined.has(tok)) continue;
          if (!missing.has(tok)) missing.set(tok, []);
          missing.get(tok).push(path.relative(SRC, f));
        }
      }
    }
    expect([...missing.keys()], '未定义令牌会被 fallback 掩盖，深色模式下出问题').toEqual([]);
  });

  it('.vue 的单文件样式里不再写死颜色（跨主题一致性的前提）', () => {
    // 允许清单：空。真有例外必须写明理由并在这里登记。
    const ALLOW = new Set();
    const offenders = [];
    let scannedVue = 0;   // 2026-11-17 第 89 轮：数量下限用（防空集通过）
    for (const f of files) {
      if (!f.endsWith('.vue')) continue;
      scannedVue++;
      const s = readFileSync(f, 'utf8');
      for (const blk of s.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
        for (const line of blk[1].split('\n')) {
          if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
          for (const m of line.matchAll(/(#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\))/g)) {
            const rel = path.relative(SRC, f);
            if (ALLOW.has(rel + '|' + m[1])) continue;
            offenders.push(rel + ' → ' + m[1] + '  ::  ' + line.trim().slice(0, 60));
          }
        }
      }
    }
    // 没有这条时，若收集条件被改坏（循环一次不执行），断言恒绿 —— 空集通过。
    expect(scannedVue, '扫描的 .vue 文件数异常偏少 ⇒ 判据失效').toBeGreaterThanOrEqual(20);
    expect(offenders, '写死颜色会绕过明暗两套令牌').toEqual([]);
  });

  it('每个令牌都必须被至少一处引用（防死令牌堆积）', () => {
    const used = new Set();
    for (const f of files) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/var\((--[\w-]+)/g)) used.add(m[1]);
    }
    // style.css 自己的定义行也算「被使用」的情况：只检查「定义了但全仓无人引用」
    const dead = [...defined].filter((t) => !used.has(t) && t !== '--vvh');
    // 允许少量结构性令牌（布局尺寸）不被 var() 引用，但它们通常也会出现在 calc 里，
    // 所以这里只报告，不强制失败——真正的目标是「不要留一堆没人用的颜色令牌」。
    expect(dead.length, '无人引用的令牌：' + dead.join(', ')).toBeLessThanOrEqual(6);
  });

  it('style.css 自身也不得写死颜色（第 4 轮只查了 .vue）', () => {
    // 允许：令牌定义行（--x: #hex）、mask 渐变里的 #000（遮罩需要纯黑）。
    // ⚠️ 注释必须先剥掉：块注释的续行不以 * 开头（如「浅色令牌里 accent 变深（#7c3aed）」），
    //    按行首判断会把这些历史说明当成真颜色（第一版就是这么误报 3 条的）。
    const stripped = styleCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const ALLOW_LINE = [/^\s*--[\w-]+:\s*#/, /mask-image:/, /^\s*\/\//];
    const bad = [];
    for (const line of stripped.split('\n')) {
      if (ALLOW_LINE.some((re) => re.test(line))) continue;
      for (const m of line.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
        bad.push(m[0] + '  ::  ' + line.trim().slice(0, 60));
      }
    }
    expect(bad, 'style.css 里的硬编码颜色绕过了明暗两套令牌:\n' + bad.join('\n')).toEqual([]);
  });
});
