// `.fv-uicon` CSS 规则作用域的源码级回归护栏（适配 FeedView.vue v2 重构）
//
// 为什么需要它：FeedView.vue 中前置规则（如 `.fv-av-tag { … }`）若漏掉闭合 `}`，
//   紧随其后的 `.fv-uicon { width: 28px; … }` 会被 CSS 解析成后代选择器，
//   导致事件行里的头像不受尺寸约束、按原始尺寸撑开。
//
// 判据：`.fv-uicon` 的规则起始行必须处于顶层作用域（brace depth === 0 且不落在前置规则块内），
//   全局 `.world-link` 仍在 `style.css` 顶层定义，且 `.fv-uicon` 保留尺寸约束。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(HERE, '..', 'plugins', 'official', 'web-dashboard', 'ui', 'src');
const feed = readFileSync(path.join(UI, 'views', 'FeedView.vue'), 'utf8');
const styleCss = readFileSync(path.join(UI, 'style.css'), 'utf8');
const lines = feed.split('\n');

/** 返回「以 selector 开头的那条规则」的 [开始行, 闭合行]（0 基）；找不到返回 null。 */
function ruleRange(selector) {
  const start = lines.findIndex((l) => l.startsWith(selector));
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && lines[end].trim() !== '}') end += 1;
  return [start, end];
}

test('`.fv-uicon` 规则是顶层规则，没有被前置规则或 `@media` 吞成嵌套选择器', () => {
  assert.match(styleCss, /^\.world-link\s*\{/m, 'style.css 应当存在顶层 .world-link 规则');

  const avTag = ruleRange('.fv-av-tag {');
  const ui = ruleRange('.fv-uicon {');

  assert.ok(avTag, 'FeedView.vue 里应当存在 .fv-av-tag 规则');
  assert.ok(ui, 'FeedView.vue 里应当存在 .fv-uicon 规则（事件行头像的 28px 约束靠它）');

  const [tagStart, tagEnd] = avTag;
  const [uiStart] = ui;

  assert.ok(
    uiStart > tagEnd,
    [
      '`.fv-uicon` 规则被 `.fv-av-tag` 的块包住了（CSS 会把它解析成后代选择器）：',
      `  .fv-av-tag { 在第 ${tagStart + 1} 行，闭合 } 在第 ${tagEnd + 1} 行`,
      `  但 .fv-uicon { 在第 ${uiStart + 1} 行 —— 落在该区间内`,
    ].join('\n'),
  );

  const styleStart = lines.findIndex((l) => l.startsWith('<style'));
  assert.ok(styleStart >= 0, 'FeedView.vue 应当存在 <style> 块');
  let depth = 0;
  for (let i = styleStart + 1; i < uiStart; i += 1) {
    const line = lines[i].replace(/\/\*.*?\*\//g, '');
    for (const ch of line) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
    }
  }
  assert.equal(depth, 0, `.fv-uicon { 之前 <style> 花括号深度应为 0（当前为 ${depth}）`);
});

test('`.fv-uicon` 规则保留 28px 尺寸约束（防误删）', () => {
  const ui = ruleRange('.fv-uicon {');
  assert.ok(ui, '.fv-uicon 规则必须存在');
  const block = lines.slice(ui[0], ui[1] + 1).join('\n');
  assert.match(block, /width:\s*28px/);
  assert.match(block, /height:\s*28px/);
  assert.match(block, /object-fit:\s*cover/);
});
