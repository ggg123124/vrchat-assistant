/**
 * plugin-social-insights.test.mjs — social-insights 官方插件综合回归测试
 *
 * 覆盖：
 *   1. PluginLoader 加载、schema.sql 建表（plg_social-insights_tasks）、工具/服务注册与 dispose()
 *   2. api.db 命名空间隔离（禁止越权访问核心表）与提醒 CRUD（upsert / get / delete / clear_completed）
 *   3. online_only 联查（get_friend_reminders + socialInsights.onlineReminders）与异常降级
 *   4. find_best_meetup_window 时区换算（UTC+8 → UTC+0 / UTC+9 / UTC-5）、工作日/周末权重与多人重叠排序
 *   5. get_dormant_friends 亲密度排序、在线/近期活跃剔除与子工具失败优雅降级
 *   6. VRC_MONITOR_SAFE_MODE=true 过滤并拦截 delete_friend_reminder
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Storage } from '../core/storage.js';
import { PluginLoader } from '../core/plugin-loader.js';
import * as registry from '../core/registry.js';
import { ctx } from '../core/server-context.js';
import { buildPluginApi } from '../core/plugin-api.js';
import register, {
  shiftHourToTimezone,
  computeClosenessScore,
  buildUserPatternProfile,
  computeMeetupWindows,
} from '../plugins/official/social-insights/index.js';

const USR_PLACEHOLDER = 'usr_01234567-0123-4123-8123-0123456789ab';
const USR_BOB = 'usr_test_bob';
const USR_CAROL = 'usr_test_carol';

function makeMockApi(storage, { toolMocks = {}, ctxApi = null } = {}) {
  const tools = new Map();
  const services = new Map();
  const serviceOwners = new Map();
  const logs = [];
  const tempRegistry = {
    registerPluginTool(def) { tools.set(def.name, def); },
    removePluginTools() { tools.clear(); },
    hasTool(name) { return tools.has(name) || Object.hasOwn(toolMocks, name); },
    async dispatch(name, args) {
      if (Object.hasOwn(toolMocks, name)) {
        const fn = toolMocks[name];
        return typeof fn === 'function' ? fn(args) : fn;
      }
      if (tools.has(name)) return tools.get(name).handler(args);
      throw new Error(`工具 ${name} 不存在`);
    },
  };
  const api = buildPluginApi('social-insights', {
    registry: tempRegistry,
    // ctxApi：假 ctx.api（api.vrchat.fetch 走 ctx.api._request + ctx.rateLimiter）
    ctx: {
      storage,
      httpRoutes: new Map(),
      healthExtras: {},
      ...(ctxApi ? { api: ctxApi, rateLimiter: { execute: async (fn) => fn() } } : {}),
    },
    services,
    serviceOwners,
    log: (m) => logs.push(String(m)),
  });
  return { api, tools, services, logs };
}

test('PluginLoader 加载 social-insights：自动建表、注册工具与共享服务、支持 dispose 与安全模式拦截', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vrc-si-loader-'));
  const dbPath = path.join(tmpDir, 'test.sqlite3');
  const prevStorage = ctx.storage;
  const prevSafeMode = process.env.VRC_MONITOR_SAFE_MODE;

  const storage = new Storage();
  await storage.init(dbPath);
  ctx.storage = storage;

  try {
    const loader = new PluginLoader({
      registry,
      ctx,
      log: () => {},
      notifier: { notifyAuth: () => {} },
    });
    await loader.loadAll();

    const status = loader.getStatus().find((p) => p.name === 'social-insights');
    assert.ok(status, 'PluginLoader 应扫描到 social-insights');
    assert.equal(status.status, 'loaded', `social-insights 加载失败: ${status.error}`);

    // 验证私有表 plg_social-insights_tasks 已由 schema.sql 创建
    const tableRow = storage.get(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plg_social-insights_tasks'`
    );
    assert.ok(tableRow, 'schema.sql 应创建 plg_social-insights_tasks 表');

    // 验证共享服务已注册
    assert.equal(loader.hasService('socialInsights.onlineReminders'), true);

    // 验证工具注册与安全模式拦截
    delete process.env.VRC_MONITOR_SAFE_MODE;
    const normalNames = new Set(registry.listTools().map((t) => t.name));
    for (const toolName of [
      'get_dormant_friends',
      'find_best_meetup_window',
      'upsert_friend_reminder',
      'get_friend_reminders',
      'delete_friend_reminder',
    ]) {
      assert.equal(normalNames.has(toolName), true, `普通模式下 tools/list 应包含 ${toolName}`);
    }

    process.env.VRC_MONITOR_SAFE_MODE = 'true';
    const safeNames = new Set(registry.listTools().map((t) => t.name));
    assert.equal(safeNames.has('delete_friend_reminder'), false, '安全模式下 delete_friend_reminder 应从 tools/list 剔除');
    assert.equal(safeNames.has('get_friend_reminders'), true, '安全模式下只读工具应保留');

    await assert.rejects(
      () => registry.dispatch('delete_friend_reminder', { id: 1 }),
      (err) => err?.safeModeBlocked === true && /安全模式/.test(err.message),
      '安全模式下 dispatch delete_friend_reminder 应被拦截'
    );

    // 验证 dispose 卸载清理
    loader._unloadPlugin('social-insights');
    assert.equal(loader.hasService('socialInsights.onlineReminders'), false, '卸载后共享服务应释放');
    assert.equal(registry.hasTool('get_dormant_friends'), false, '卸载后工具应注销');
  } finally {
    if (prevSafeMode === undefined) delete process.env.VRC_MONITOR_SAFE_MODE;
    else process.env.VRC_MONITOR_SAFE_MODE = prevSafeMode;
    ctx.storage = prevStorage;
    try { storage.close(); } catch {}
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('api.db 命名空间隔离与提醒 CRUD（upsert / get / delete / clear_completed）', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vrc-si-crud-'));
  const dbPath = path.join(tmpDir, 'test.sqlite3');
  const storage = new Storage();
  await storage.init(dbPath);

  try {
    // 使用与 schema.sql 一致的表结构（由 rewritePluginTableNames 等价创建）
    storage.exec(`
      CREATE TABLE IF NOT EXISTS "plg_social-insights_tasks" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        world_id TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending',
        expires_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    const { api, tools } = makeMockApi(storage);
    const dispose = register(api);

    // 验证 api.db 沙箱阻止跨表访问核心表
    assert.throws(
      () => api.db.exec('SELECT * FROM events'),
      /不能访问表/,
      'api.db 必须拒绝访问核心表 events'
    );

    // 1. Create
    const c1 = await tools.get('upsert_friend_reminder').handler({
      user_id: USR_PLACEHOLDER,
      display_name: 'Alice',
      world_id: 'wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd',
      note: '下次见面一起去拍照片',
      priority: 4,
    });
    assert.equal(c1.ok, true);
    assert.equal(c1.action, 'created');
    assert.equal(c1.reminder.user_id, USR_PLACEHOLDER);
    assert.equal(c1.reminder.priority, 4);
    assert.equal(c1.reminder.status, 'pending');

    // 已过期的提醒
    const cExpired = await tools.get('upsert_friend_reminder').handler({
      user_id: USR_BOB,
      display_name: 'Bob',
      note: '过期提醒',
      priority: 2,
      expires_at: '2020-01-01T00:00:00.000Z',
    });
    assert.equal(cExpired.ok, true);

    // 2. Read (默认过滤过期)
    const listPending = await tools.get('get_friend_reminders').handler({ status: 'pending' });
    assert.equal(listPending.total, 1);
    assert.equal(listPending.reminders[0].id, c1.reminder.id);

    const listWithExpired = await tools.get('get_friend_reminders').handler({
      status: 'pending',
      include_expired: true,
    });
    assert.equal(listWithExpired.total, 2);

    // 3. Update by id -> done
    const u1 = await tools.get('upsert_friend_reminder').handler({
      id: c1.reminder.id,
      status: 'done',
      note: '已完成拍照',
    });
    assert.equal(u1.ok, true);
    assert.equal(u1.action, 'updated');
    assert.equal(u1.reminder.status, 'done');
    assert.equal(u1.reminder.note, '已完成拍照');
    assert.equal(u1.reminder.user_id, USR_PLACEHOLDER);

    const listDone = await tools.get('get_friend_reminders').handler({
      user_id: USR_PLACEHOLDER,
      status: 'done',
    });
    assert.equal(listDone.total, 1);

    // 4. clear_completed
    const cleared = await tools.get('delete_friend_reminder').handler({ clear_completed: true });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.deleted, 1);

    // 5. delete by id
    const delById = await tools.get('delete_friend_reminder').handler({ id: cExpired.reminder.id });
    assert.equal(delById.ok, true);
    assert.equal(delById.deleted, 1);

    const afterAll = await tools.get('get_friend_reminders').handler({
      status: 'all',
      include_expired: true,
    });
    assert.equal(afterAll.total, 0);

    dispose();
  } finally {
    try { storage.close(); } catch {}
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('get_friend_reminders(online_only=true) 与 socialInsights.onlineReminders 联查及降级', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vrc-si-online-'));
  const dbPath = path.join(tmpDir, 'test.sqlite3');
  const storage = new Storage();
  await storage.init(dbPath);

  try {
    storage.exec(`
      CREATE TABLE IF NOT EXISTS "plg_social-insights_tasks" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        world_id TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending',
        expires_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    let failOnline = false;
    const { api, tools } = makeMockApi(storage, {
      toolMocks: {
        get_online_friends: async () => {
          if (failOnline) throw new Error('Not authenticated');
          return {
            online: 1,
            total: 2,
            friends: [
              {
                userId: USR_PLACEHOLDER,
                displayName: 'Alice',
                nickname: '小爱',
                status: 'join me',
                statusDescription: '拍照中',
                location: 'wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd:12345',
                locationParsed: { worldId: 'wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd' },
                worldName: 'The Great Pug',
                platform: 'standalonewindows',
                durationMinutes: 25,
                onlineMinutes: 40,
              },
            ],
          };
        },
      },
    });
    const dispose = register(api);

    await tools.get('upsert_friend_reminder').handler({
      user_id: USR_PLACEHOLDER,
      note: '把新世界链接发给 Alice',
      priority: 5,
    });
    await tools.get('upsert_friend_reminder').handler({
      user_id: USR_BOB,
      display_name: 'Bob',
      note: 'Bob 不在线时不应在 online_only 返回',
      priority: 3,
    });

    const onlineRes = await tools.get('get_friend_reminders').handler({ online_only: true });
    assert.equal(onlineRes.ok, true);
    assert.equal(onlineRes.onlineChecked, true);
    assert.equal(onlineRes.total, 1);
    assert.equal(onlineRes.reminders[0].user_id, USR_PLACEHOLDER);
    assert.equal(onlineRes.reminders[0].online, true);
    assert.equal(onlineRes.reminders[0].onlineContext.worldName, 'The Great Pug');
    assert.equal(onlineRes.reminders[0].onlineContext.nickname, '小爱');

    // 通过 api.consume 调用共享服务 socialInsights.onlineReminders
    const svcRes = await api.consume('socialInsights.onlineReminders', {});
    assert.equal(svcRes.total, 1);
    assert.equal(svcRes.reminders[0].user_id, USR_PLACEHOLDER);

    // 传入外部 onlineFriends 缓存时可免于重复调工具
    const extRes = await api.consume('socialInsights.onlineReminders', {
      onlineFriends: [{ userId: USR_BOB, displayName: 'Bob', location: 'private', worldName: null }],
    });
    assert.equal(extRes.total, 1);
    assert.equal(extRes.reminders[0].user_id, USR_BOB);

    // get_online_friends 失败时安全降级（不把离线好友误报为在线）
    failOnline = true;
    const degraded = await tools.get('get_friend_reminders').handler({ online_only: true });
    assert.equal(degraded.ok, true);
    assert.equal(degraded.onlineChecked, false);
    assert.equal(degraded.total, 0);
    assert.equal(degraded.warnings.length, 1);

    dispose();
  } finally {
    try { storage.close(); } catch {}
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('find_best_meetup_window：时区偏移计算、工作日/周末加权与多人重叠排序', async () => {
  // 纯函数时区测试：UTC+8 的 22:00 → UTC+0 为 14:00，UTC+9 为 23:00，UTC-5 为 09:00
  assert.equal(shiftHourToTimezone(22, 8).hour, 22);
  assert.equal(shiftHourToTimezone(22, 0).hour, 14);
  assert.equal(shiftHourToTimezone(22, 9).hour, 23);
  assert.equal(shiftHourToTimezone(22, -5).hour, 9);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vrc-si-meetup-'));
  const dbPath = path.join(tmpDir, 'test.sqlite3');
  const storage = new Storage();
  await storage.init(dbPath);

  try {
    // 构造两位好友在 UTC+8 的规律：
    // - 两人均在周六/周日活跃较多，且在 UTC+8 22:00 共同峰值最高
    // - Alice 另在 10:00 有单人峰值（不应排在共同峰值前面）
    const weekendDates = [
      '2026-12-13', // Sun
      '2026-12-12', // Sat
      '2026-12-06', // Sun
      '2026-12-05', // Sat
    ];
    const patternByUser = {
      [USR_PLACEHOLDER]: {
        userId: USR_PLACEHOLDER,
        displayName: 'Alice',
        window: { days: 30 },
        hourly: { location: { '10': 12, '22': 10 }, online: { '22': 4 }, offline: {} },
        activeDates: [...weekendDates, '2026-12-10'],
      },
      [USR_BOB]: {
        userId: USR_BOB,
        displayName: 'Bob',
        window: { days: 30 },
        hourly: { location: { '22': 8, '23': 2 }, online: { '22': 3 }, offline: {} },
        activeDates: weekendDates,
      },
    };

    const { api, tools } = makeMockApi(storage, {
      toolMocks: {
        get_online_pattern: async ({ userId }) => {
          if (!patternByUser[userId]) throw new Error('user not found');
          return patternByUser[userId];
        },
      },
    });
    const dispose = register(api);

    // 验证 UTC+0 时区输出：22:00 (UTC+8) 应映射为 14:00-15:00 (UTC+0) 且周末优于工作日
    const utcRes = await tools.get('find_best_meetup_window').handler({
      user_ids: [USR_PLACEHOLDER, USR_BOB],
      days: 30,
      tz_offset_hours: 0,
    });
    assert.equal(utcRes.timezone.label, 'UTC+0');
    assert.equal(utcRes.bestDayType, 'weekend');
    assert.equal(utcRes.topWindows[0].hour, 14);
    assert.equal(utcRes.topWindows[0].timeRange, '14:00-15:00');
    assert.equal(utcRes.topWindows[0].dayType, 'weekend');
    assert.equal(utcRes.topWindows[0].allUsersActive, true);

    // 验证默认时区 (UTC+8)：top window 应为 22:00-23:00
    const bjRes = await tools.get('find_best_meetup_window').handler({
      user_ids: [USR_PLACEHOLDER, USR_BOB],
    });
    assert.equal(bjRes.timezone.offsetHours, 8);
    assert.equal(bjRes.topWindows[0].hour, 22);
    assert.equal(bjRes.topWindows[0].timeRange, '22:00-23:00');

    // 验证人数越界校验（0 人或 >5 人均报错）
    await assert.rejects(
      () => tools.get('find_best_meetup_window').handler({ user_ids: [] }),
      /1 至 5/
    );
    await assert.rejects(
      () => tools.get('find_best_meetup_window').handler({ user_ids: ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'] }),
      /1 至 5/
    );

    // 纯函数验证 buildUserPatternProfile + computeMeetupWindows 缺数据优雅处理
    const emptyProfile = buildUserPatternProfile(USR_CAROL, null, { days: 30, tzOffsetHours: 8 });
    assert.equal(emptyProfile.hasData, false);
    const partial = computeMeetupWindows([emptyProfile], { tzOffsetHours: 8 });
    assert.deepEqual(partial.topWindows, []);

    dispose();
  } finally {
    try { storage.close(); } catch {}
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('get_dormant_friends：亲密度排序、活跃/在线剔除与子工具异常优雅降级', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vrc-si-dormant-'));
  const dbPath = path.join(tmpDir, 'test.sqlite3');
  const storage = new Storage();
  await storage.init(dbPath);

  try {
    const now = Date.now();
    const isoDaysAgo = (d) => new Date(now - d * 86400000).toISOString();
    const bjDateDaysAgo = (d) => new Date(now - d * 86400000 + 8 * 3600000).toISOString().slice(0, 10);

    // 1) 正常数据：
    //    - USR_PLACEHOLDER: watchlist priority=5，历史同屏 15 次，25 天前最后一次出现 → 应排第 1
    //    - USR_BOB: watchlist priority=1，无同屏记录，20 天前最后一次出现 → 应排第 2
    //    - USR_CAROL: watchlist priority=5，但当前在线 → 应被剔除
    //    - usr_recent_dave: 3 天前刚活跃 → 应被剔除
    const { api, tools } = makeMockApi(storage, {
      toolMocks: {
        get_online_friends: async () => ({
          online: 1,
          friends: [{ userId: USR_CAROL, displayName: 'Carol' }],
        }),
        get_watchlist: async () => ({
          watchlist: [
            { user_id: USR_PLACEHOLDER, display_name: 'Alice', priority: 5 },
            { user_id: USR_BOB, display_name: 'Bob', priority: 1 },
            { user_id: USR_CAROL, display_name: 'Carol', priority: 5 },
            { user_id: 'usr_recent_dave', display_name: 'Dave', priority: 4 },
          ],
        }),
        get_recent_cooplay: async () => ({
          days: 90,
          companions: [
            { userId: USR_PLACEHOLDER, displayName: 'Alice', matchCount: 15, daysCount: 5, lastDay: bjDateDaysAgo(25).slice(5) },
          ],
        }),
        get_nicknames: async () => ({
          nicknames: [{ userId: USR_PLACEHOLDER, nickname: '老友Alice', displayName: 'Alice' }],
        }),
        get_online_pattern: async ({ userId }) => {
          if (userId === USR_PLACEHOLDER) {
            return { userId, displayName: 'Alice', activeDates: [bjDateDaysAgo(25)], frequency: { activeDays: 10 } };
          }
          if (userId === USR_BOB) {
            return { userId, displayName: 'Bob', activeDates: [bjDateDaysAgo(20)], frequency: { activeDays: 2 } };
          }
          if (userId === 'usr_recent_dave') {
            return { userId, displayName: 'Dave', activeDates: [bjDateDaysAgo(3)], frequency: { activeDays: 8 } };
          }
          return { userId, activeDates: [], frequency: { activeDays: 0 } };
        },
        get_friend_events: async ({ userId }) => {
          if (userId === USR_PLACEHOLDER) return { events: [{ created_at: isoDaysAgo(25) }] };
          if (userId === USR_BOB) return { events: [{ created_at: isoDaysAgo(20) }] };
          if (userId === 'usr_recent_dave') return { events: [{ created_at: isoDaysAgo(3) }] };
          return { events: [] };
        },
      },
    });
    const dispose = register(api);

    const res = await tools.get('get_dormant_friends').handler({ min_inactive_days: 14 });
    assert.equal(res.dormantCount, 2);
    assert.equal(res.friends[0].userId, USR_PLACEHOLDER);
    assert.equal(res.friends[0].nickname, '老友Alice');
    assert.ok(res.friends[0].inactiveDays >= 24);
    assert.equal(res.friends[1].userId, USR_BOB);
    assert.ok(res.friends[0].closenessScore > res.friends[1].closenessScore);
    assert.ok(res.warnings.some((w) => w.tool === 'favorites'), '收藏分组读取失败应记录降级警告');
    dispose();

    // 2) 全子工具失败/空态下的极端优雅降级（不抛错）
    const { api: emptyApi, tools: emptyTools } = makeMockApi(storage, {
      toolMocks: {
        get_online_friends: async () => { throw new Error('offline'); },
        get_watchlist: async () => ({ watchlist: [] }),
        get_recent_cooplay: async () => { throw new Error('Not authenticated'); },
      },
    });
    const dispose2 = register(emptyApi);
    const degraded = await emptyTools.get('get_dormant_friends').handler({});
    assert.equal(degraded.dormantCount, 0);
    assert.deepEqual(degraded.friends, []);
    assert.ok(degraded.warnings.length >= 2);
    dispose2();

    // 验证纯函数 computeClosenessScore 排序单调性
    assert.ok(
      computeClosenessScore({ inWatchlist: true, watchlistPriority: 5, matchCount: 10 }) >
      computeClosenessScore({ inWatchlist: true, watchlistPriority: 1, matchCount: 0 })
    );
  } finally {
    try { storage.close(); } catch {}
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('get_dormant_friends：好友收藏分组信号取 /favorites 成员（inFavoriteGroup 生效，不再恒 false）', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vrc-si-fav-'));
  const dbPath = path.join(tmpDir, 'test.sqlite3');
  const storage = new Storage();
  await storage.init(dbPath);

  try {
    const now = Date.now();
    const isoDaysAgo = (d) => new Date(now - d * 86400000).toISOString();
    const requestLog = [];
    const ctxApi = {
      _request: async (method, p) => {
        requestLog.push(`${method} ${p}`);
        if (p.startsWith('/favorite/groups?type=friend')) {
          return { status: 200, data: [{ id: 'fvgrp_1', name: 'group_1', displayName: '常玩' }] };
        }
        if (p.startsWith('/favorites?type=friend')) {
          if (p.includes('offset=0')) {
            return { status: 200, data: [{ id: 'fv_1', favoriteId: USR_BOB, tags: ['group_1'] }] };
          }
          return { status: 200, data: [] };
        }
        return { status: 404, data: {} };
      },
    };
    const { api, tools } = makeMockApi(storage, {
      ctxApi,
      toolMocks: {
        get_online_friends: async () => ({ friends: [] }),
        get_watchlist: async () => ({ watchlist: [] }),
        get_recent_cooplay: async () => ({ companions: [] }),
        get_nicknames: async () => ({ nicknames: [] }),
        get_online_pattern: async ({ userId }) => ({ userId, displayName: 'Bob', activeDates: [], frequency: { activeDays: 1 } }),
        get_friend_events: async () => ({ events: [{ created_at: isoDaysAgo(30), display_name: 'Bob' }] }),
      },
    });
    const dispose = register(api);

    const res = await tools.get('get_dormant_friends').handler({ min_inactive_days: 14 });
    assert.equal(res.dormantCount, 1);
    const bob = res.friends[0];
    assert.equal(bob.userId, USR_BOB);
    assert.equal(bob.signals.inFavoriteGroup, true, '收藏分组成员应被识别（旧实现恒 false）');
    assert.deepEqual(bob.signals.favoriteGroups, ['常玩']);
    assert.ok(bob.signals.sources.includes('favorite_group'));
    assert.equal(res.sources.favoriteGroupsCount, 1);
    assert.ok(
      requestLog.some((r) => r.startsWith('GET /favorites?type=friend')),
      '应实际读取 /favorites?type=friend 的成员记录'
    );
    dispose();
  } finally {
    try { storage.close(); } catch {}
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
