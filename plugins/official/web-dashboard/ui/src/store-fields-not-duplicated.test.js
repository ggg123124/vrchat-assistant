// @vitest-environment node
//
// store-fields-not-duplicated.test.js —— store 不得重复定义已在组件里的数据（2026-11-17 第 159 轮）
//
// 背景：`store.statusPresets` / `store.statusDesc` 是死数据：
//   · 全仓 `store.statusPresets` / `store.statusDesc` 引用 **0 处**
//   · RightBar.vue 有自己的同名选项表（第 13-16 行）与本地 desc ref
//   · 两处状态清单内容一致但**顺序不同**（store: active 在前；RightBar: join me 在前）
//     ⇒ 若有人误用 store 那份，界面选项顺序会与现状不符
//
// 第 159 轮删除。判据：
//   1. store.js 不得再声明这两个字段
//   2. 反向断言：RightBar 的选项表仍在（不能连真实来源一起删）

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const store = readFileSync(path.join(SRC, 'store.js'), 'utf8');
const rightbar = readFileSync(path.join(SRC, 'components/RightBar.vue'), 'utf8');

describe('store 不重复定义组件数据', () => {
  it('不得再声明 statusPresets / statusDesc', () => {
    expect(store.length, 'store.js 内容异常偏少 ⇒ 判据失效').toBeGreaterThan(10000);
    expect(store, 'statusPresets 又回来了（与 RightBar 重复）').not.toMatch(/^\s*statusPresets:/m);
    expect(store, 'statusDesc 又回来了（与 RightBar 的 desc ref 重复）').not.toMatch(/^\s*statusDesc:\s*''/m);
  });

  it('反向断言：RightBar 的状态选项表仍在（真实来源）', () => {
    expect(rightbar, "RightBar 的 'join me' 选项被删了 ⇒ 状态设置无法用").toContain("'join me'");
    expect(rightbar, "RightBar 的 'busy' 选项被删了").toContain("'busy'");
  });
});