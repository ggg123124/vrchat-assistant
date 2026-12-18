// @vitest-environment node
// PrimeVue 内置文案必须是中文（2026-11-24）
//
// 实测：中文界面里抽屉关闭按钮的 aria-label 是英文 "Close"，读屏念英文。
// 根因：PrimeVue 的 locale 默认是英文，且 Drawer 的关闭按钮读的是
// config.locale.aria.close（见 node_modules/primevue/drawer/Drawer.vue 的 closeAriaLabel），
// 不是顶层 close 键 —— 只覆盖顶层仍然显示 Close（实测 label 仍为 Close）。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const main = readFileSync(path.join(SRC, 'main.js'), 'utf8');

describe('PrimeVue 内置文案本地化', () => {
  it('必须覆盖 locale.aria.close（抽屉/弹窗关闭按钮的可访问名）', () => {
    expect(main, '缺 locale 配置').toContain('locale:');
    const m = main.match(/aria:\s*\{([^}]*)\}/);
    expect(m, '缺 locale.aria 对象 ⇒ 关闭按钮会念 Close').toBeTruthy();
    expect(m[1], 'aria.close 未本地化').toMatch(/close:\s*'[^']+'/);
  });

  it('反向断言：main.js 内容长度合理（防解析失败后静默通过）', () => {
    expect(main.length, 'main.js 内容异常短').toBeGreaterThan(3000);
  });

  it('反向断言：确认文案不是英文（防改回 Close）', () => {
    const m = main.match(/aria:\s*\{([^}]*)\}/);
    expect(m[1]).not.toContain("'Close'");
  });
});
