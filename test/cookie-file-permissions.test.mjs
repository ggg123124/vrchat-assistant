/**
 * test/cookie-file-permissions.test.mjs —
 *   持久化 cookie 的文件权限回归测试
 *
 * 背景：
 *   `saveCookieToFile()` 原来调用 `writeFileSync(path, authCookie)`（不带 mode），
 *   按 umask（通常 022）会写出 644 文件——同机其它用户可读。
 *   authCookie 是 VRChat 的有效登录凭据，必须收紧为文件 0o600、父目录 0o700。
 *
 * 注意：本测试使用临时目录，不触碰真实 data/auth_cookie.txt。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, chmodSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { VrchatApiClient } from '../vrchat-api.js';

const modeOf = (p) => statSync(p).mode & 0o777;

function makeClient(cookie) {
  const api = new VrchatApiClient();
  api.authCookie = cookie;
  return api;
}

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'vrca-cookie-'));
}

const skipWin32Posix = process.platform === 'win32'
  ? 'Windows NTFS 不暴露 POSIX 0600/0700 权限位（由 Linux CI 覆盖）'
  : false;

test('新建 cookie 文件必须是 600（不能是 644）', { skip: skipWin32Posix }, () => {
  const dir = tempDir();
  try {
    const p = path.join(dir, 'auth_cookie.txt');
    makeClient('auth=secretcookievalue').saveCookieToFile(p);

    assert.ok(readFileSync(p, 'utf8').includes('secretcookievalue'), '应写入 cookie 内容');
    assert.equal(modeOf(p), 0o600, `新建 cookie 应为 600，实际 ${modeOf(p).toString(8)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('自动创建不存在的父目录并收紧到 700', { skip: skipWin32Posix }, () => {
  const dir = tempDir();
  try {
    const nested = path.join(dir, 'nested-data');
    const p = path.join(nested, 'auth_cookie.txt');
    makeClient('auth=nestedcookie').saveCookieToFile(p);

    assert.equal(modeOf(nested), 0o700, `父目录应为 700，实际 ${modeOf(nested).toString(8)}`);
    assert.equal(modeOf(p), 0o600, `文件应为 600，实际 ${modeOf(p).toString(8)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('已存在的 644 cookie 会被收紧到 600', { skip: skipWin32Posix }, () => {
  const dir = tempDir();
  try {
    const p = path.join(dir, 'auth_cookie.txt');
    writeFileSync(p, 'auth=oldcookie', 'utf8');
    chmodSync(p, 0o644);
    assert.equal(modeOf(p), 0o644, '前置条件：旧文件应为 644');

    makeClient('auth=newcookie').saveCookieToFile(p);

    assert.equal(modeOf(p), 0o600, `旧文件应被收紧到 600，实际 ${modeOf(p).toString(8)}`);
    assert.ok(readFileSync(p, 'utf8').includes('newcookie'), '内容也应更新');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('group/other 权限位必须全部清零', { skip: skipWin32Posix }, () => {
  const dir = tempDir();
  try {
    const p = path.join(dir, 'auth_cookie.txt');
    makeClient('auth=x').saveCookieToFile(p);
    assert.equal(modeOf(p) & 0o077, 0, 'group/other 权限位应全为 0');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cookie 内容不被破坏且自动创建不存在的父目录（全平台）', () => {
  const dir = tempDir();
  try {
    const p = path.join(dir, 'sub', 'auth_cookie.txt');
    const cookie = 'auth=abc123; twoFactorAuth=def456';
    makeClient(cookie).saveCookieToFile(p);
    assert.equal(readFileSync(p, 'utf8'), cookie, '内容应逐字节一致');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
