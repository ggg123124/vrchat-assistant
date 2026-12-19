// @vitest-environment happy-dom
//
// usePersistedRef.test.js —— 持久化 ref 的读写与容错（2026-11-17 第 258 轮）
//
// 覆盖四类边界：
//   1. 首次读（无 key）→ fallback
//   2. 已有值 → 读出来
//   3. JSON 解析失败 / 类型不符 → fallback（不抛）
//   4. 隐私模式（setItem 抛异常）→ 不崩

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { nextTick } from 'vue';
import { usePersistedRef } from './usePersistedRef.js';

describe('usePersistedRef', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('无 key 时用 fallback', () => {
    const r = usePersistedRef('k1', 'default');
    expect(r.value).toBe('default');
  });

  it('已有值读出来', () => {
    localStorage.setItem('k2', 'saved');
    expect(usePersistedRef('k2', 'default').value).toBe('saved');
  });

  it('JSON 模式：数组往返', async () => {
    const r = usePersistedRef('k3', [], { json: true });
    expect(r.value).toEqual([]);
    r.value = [1, 2, 3];
    await nextTick();
    expect(JSON.parse(localStorage.getItem('k3'))).toEqual([1, 2, 3]);
    expect(usePersistedRef('k3', [], { json: true }).value).toEqual([1, 2, 3]);
  });

  it('JSON 损坏时回落 fallback（不抛）', () => {
    localStorage.setItem('k4', '{broken');
    expect(() => usePersistedRef('k4', [], { json: true })).not.toThrow();
    expect(usePersistedRef('k4', [], { json: true }).value).toEqual([]);
  });

  it('类型不符时回落 fallback（存了字符串但期望数组）', () => {
    localStorage.setItem('k5', 'not-an-array');
    expect(usePersistedRef('k5', [], { json: true }).value).toEqual([]);
  });

  it('setItem 抛异常时不崩（隐私模式）', async () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded');
    });
    const r = usePersistedRef('k6', 'a');
    r.value = 'b';
    await nextTick();
    expect(r.value, '值应仍更新（只是没写进去）').toBe('b');
    spy.mockRestore();
  });

  it('置 null 时删除 key', async () => {
    localStorage.setItem('k7', 'x');
    const r = usePersistedRef('k7', 'a');
    r.value = null;
    await nextTick();
    expect(localStorage.getItem('k7')).toBeNull();
  });
});
