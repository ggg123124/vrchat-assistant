// @vitest-environment happy-dom
/**
 * contrast-tokens.test.js —— 明暗两套令牌的对比度下限（2026-11-17）
 *
 * 为什么需要：配色是「浅色/深色/跟随系统」三态的，任何一次调色都可能让某个语义色
 * 在某个底色上变得几乎看不见（本项目实际踩过：浅底上星标 #ffca28 只有 1.53:1）。
 * 光靠肉眼看截图不可靠，这里把 WCAG 阈值写成断言。
 *
 * 阈值取法（不是全部 4.5，而是按用途分级）：
 *   - 正文类（--text / --text-dim）：4.5:1（WCAG AA 正文）
 *   - 语义色用于**文字**（--danger / --ok / --info / --accent）：4.5:1
 *   - 语义色用于**图标/描边**（--star / --warn）：3:1（WCAG AA 非文本对比）
 *
 * 实测基线（2026-11-17 生产页面 getComputedStyle）：
 *   浅色：text 18.04 / dim 6.12 / accent 5.70 / danger 4.83 / ok 5.02 / info 5.17 / warn 3.56 / star 3.25
 *   深色：text 16.35 / dim 5.70 / accent 4.55 / danger 6.04 / ok 9.35 / info 4.74 / warn 7.50 / star 12.61
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(SRC, 'style.css'), 'utf8');

/** 取某个选择器块里的令牌表 */
function tokensIn(selectorRegex) {
  const m = css.match(selectorRegex);
  if (!m) return {};
  const out = {};
  for (const kv of m[1].matchAll(/(--[\w-]+)\s*:\s*([^;\n]+)/g)) {
    out[kv[1]] = kv[2].trim().replace(/\s*\/\*[\s\S]*?\*\//g, '').trim();
  }
  return out;
}

const dark = tokensIn(/:root\s*\{([\s\S]*?)\n\}/);
const light = tokensIn(/html:not\(\.app-dark\)\s*\{([\s\S]*?)\n\}/);

function parseColor(c) {
  if (!c) return null;
  if (c.startsWith('#')) {
    let h = c.slice(1);
    if (h.length === 3) h = h.split('').map((x) => x + x).join('');
    if (h.length < 6) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  // 2026-11-17 第 124 轮：只接受 rgb()/rgba()。
  // 原实现对任何含数字的字符串都取前 3 个数字 ⇒ hsl(120, 50%, 50%) 会被当成
  // RGB(120, 50, 50) 算出完全错误的亮度 —— 而对比度断言会静默放行（不是报错）。
  // 实测 style.css 当前 0 处 hsl，属潜伏风险；显式拒绝，遇到 hsl 时测试会红而非算错。
  if (!/^rgba?\(/i.test(c)) return null;
  const m = c.match(/\d+(\.\d+)?/g);
  return m ? m.slice(0, 3).map(Number) : null;
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a, b) {
  const la = luminance(parseColor(a));
  const lb = luminance(parseColor(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const TEXT_MIN = 4.5;   // WCAG AA 正文
const ICON_MIN = 3.0;   // WCAG AA 非文本

const CASES = [
  // [令牌, 说明, 阈值]
  ['--text', '正文', TEXT_MIN],
  ['--text-dim', '次要文字', TEXT_MIN],
  ['--accent', '强调色（用于链接/选中态文字）', TEXT_MIN],
  ['--danger', '危险色（删除/错误文字）', TEXT_MIN],
  ['--ok', '成功色（勾选/在线文字）', TEXT_MIN],
  ['--info', '信息色', TEXT_MIN],
  ['--warn', '警告色（多为图标，取 3:1）', ICON_MIN],
  ['--star', '星标金（图标，取 3:1）', ICON_MIN],
];

describe.each([
  ['浅色（html:not(.app-dark)）', light],
  ['深色（:root 默认）', dark],
])('%s 令牌对比度', (label, tokens) => {
  const surfaces = ['--surface', '--surface-2', '--bg'];

  it('令牌表能被解析到（防止选择器改名后用例静默失效）', () => {
    expect(Object.keys(tokens).length, label + ' 令牌数量').toBeGreaterThanOrEqual(15);
    for (const s of surfaces) expect(tokens[s], label + ' 缺 ' + s).toBeTruthy();
  });

  for (const [tok, desc, min] of CASES) {
    it(desc + '（' + tok + '）在每个底色上都 ≥ ' + min + ':1', () => {
      expect(tokens[tok], label + ' 缺令牌 ' + tok).toBeTruthy();
      const bad = [];
      for (const s of surfaces) {
        const r = ratio(tokens[tok], tokens[s]);
        if (!(r >= min)) bad.push(s + ' 上仅 ' + r.toFixed(2) + ':1');
      }
      expect(bad, desc + ' 对比度不足').toEqual([]);
    });
  }


  // 2026-11-17 第 124 轮：解析器自检。
  // 第 122/123 轮的教训：护栏的**提取/解析逻辑本身**可能有 bug，
  // 它给出的「全部通过」是被污染的，但看起来和真的通过一样。
  it('parseColor 必须正确拒绝非 rgb 格式（自检）', () => {
    // 支持：hex 3/6/8 位、rgb()、rgba()
    expect(parseColor('#fff')).toEqual([255, 255, 255]);
    expect(parseColor('#070708')).toEqual([7, 7, 8]);
    expect(parseColor('rgb(247, 247, 248)')).toEqual([247, 247, 248]);
    expect(parseColor('rgba(0, 0, 0, 0.5)')).toEqual([0, 0, 0]);
    // 必须拒绝：hsl 不是 RGB（原实现会把它当 RGB 算出错误亮度）
    expect(parseColor('hsl(120, 50%, 50%)'), 'hsl 会被误当 RGB ⇒ 对比度结论完全错').toBeNull();
    // 必须拒绝：颜色名 / 空
    expect(parseColor('red')).toBeNull();
    expect(parseColor('')).toBeNull();
    expect(parseColor(null)).toBeNull();
  });
});