// @vitest-environment node
/**
 * auth-probe-security.test.js —— 轻量鉴权探测端点不得泄露信息（2026-11-17 第 113 轮）
 *
 * 第 108 轮新增了 `/api/dashboard/auth-probe`（替代 `/api/dashboard/me` 做 token 校验），
 * 它把首屏第一个 API 从 7116ms 降到 406ms。
 *
 * 但这个端点的安全性当时是「推断」的，不是实测的：
 * 源码注释写「auth-guard 已在路由层拦截无效 token（返回 401）」，而我没有验证过。
 *
 * 第 113 轮实测（curl）：
 *
 *   无 token         http=401
 *   错误 token       http=401
 *   对照 /me         http=401（两者行为一致）
 *
 * 判据：
 *   1. 该端点的 handler 不得包含任何数据读取
 *   2. 源码里必须有「auth-guard 在路由层拦截」的说明
 *   3. 反向断言：前端必须打这个端点（不是 /me）
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SRC, '../../../../..');
const idx = readFileSync(path.join(REPO, 'plugins/official/web-dashboard/index.js'), 'utf8');

describe('auth-probe 端点安全性', () => {
  it('handler 不得读取或返回任何用户数据', () => {
    const start = idx.indexOf("path: '/api/dashboard/auth-probe'");
    expect(start, 'auth-probe 端点丢失（前端会打回 /me，首屏退回 7s）').toBeGreaterThan(-1);
    const end = idx.indexOf('api.http.registerRoute', start);
    const block = idx.slice(start, end > 0 ? end : start + 800);
    const forbidden = ['api.vrchat.fetch', 'api.tools.call', 'api.consume', 'loadMe(', 'getCached(', 'setCached('];
    const leaked = forbidden.filter((f) => block.includes(f));
    expect(leaked, 'auth-probe 里出现了数据读取: ' + leaked.join(', ')).toEqual([]);
  });

  it('必须写明鉴权由 auth-guard 在路由层完成', () => {
    const start = idx.indexOf("path: '/api/dashboard/auth-probe'");
    // ⚠️ 说明写在 handler **内部**（不是路由之前）—— 第 113 轮实测。
    const end = idx.indexOf('api.http.registerRoute', start);
    const block = idx.slice(start, end > 0 ? end : start + 800);
    expect(block, '缺 auth-guard 说明（后人会误以为它自己做了鉴权）').toMatch(/auth-guard/);
  });

  it('反向断言：前端必须打这个端点（不是 /me）', () => {
    const api = readFileSync(path.join(SRC, 'api.js'), 'utf8');
    expect(api, 'AUTH_PROBE_PATH 打回了 /me（首屏会退回 7s）')
      .toMatch(/const AUTH_PROBE_PATH = '\/api\/dashboard\/auth-probe'/);
    const n = [...api.matchAll(/const AUTH_PROBE_PATH/g)].length;
    expect(n, 'AUTH_PROBE_PATH 应只定义一次，实际 ' + n).toBe(1);
  });
});