/**
 * plugins-swarm-fixes.test.mjs — 官方插件修复回归测试（B1-B5 + PluginLoader 装载）
 *
 * 覆盖：
 *   1. B1: events 热重载 dispose() 竞态安全（runDailyRefresh 挂起期间 dispose 后不续订孤儿定时器、不继续调用/清理）
 *   2. B2: events httpGet/tryFetchWithProxy 按显式 service 留痕（RLVRC vs GoogleCalendar）及 resolveShortcodeToGroupId 的 AbortSignal.timeout + extLog 留痕
 *   3. B3: presence-status 并发互斥（setInterval 与 set_presence_status(syncNow=true) 不并发交叉 fetchMe/PUT）与 dispose() 后不写状态/不发 PUT
 *   4. B4: x-creators 中 x_remove_creator 声明 destructive: true（与 core/safe-mode.js 对齐）
 *   5. B5: friend-removals 在 days > 0 时页最旧 created_at < since 即早退停页，不翻满 50 页
 *   6. PluginLoader 装载全部 14 个非 dashboard 官方插件（无静态扫描错误、全部 loaded、可安全卸载）
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import registerEvents, {
  httpGet,
  resolveShortcodeToGroupId,
} from '../plugins/official/events/index.js';
import registerPresence from '../plugins/official/presence-status/index.js';
import registerXCreators from '../plugins/official/x-creators/index.js';
import registerFriendRemovals from '../plugins/official/friend-removals/index.js';

const PLACEHOLDER_USER_ID = 'usr_01234567-0123-4123-8123-0123456789ab';

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

function makeExtLogRecorder() {
  const entries = [];
  return {
    entries,
    extLog: {
      success: (service, op, meta) => entries.push({ kind: 'success', service, op, meta }),
      failure: (service, op, err, meta) => entries.push({ kind: 'failure', service, op, err, meta }),
      fallback: (service, op, reason) => entries.push({ kind: 'fallback', service, op, reason }),
    },
  };
}

// 宿主代理环境变量隔离（审查 nixi-agent ⚠️）：B2 用例断言精确的 extLog 条数，宿主若设了不可达的
// VRC_MONITOR_HTTP_PROXY，tryFetchWithProxy 会先记一条「代理失败 → 回退直连」的 fallback 留痕
// ⇒ entries 多一条：维护者本机 npm test 失败，而 CI（无该变量）全绿。用例内临时摘除并在 finally 原样恢复。
const PROXY_ENV_KEYS = ['VRC_MONITOR_HTTP_PROXY', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];
function snapshotProxyEnv() {
  const saved = {};
  for (const k of PROXY_ENV_KEYS) {
    if (k in process.env) saved[k] = process.env[k];
  }
  return saved;
}
function clearProxyEnv() {
  for (const k of PROXY_ENV_KEYS) delete process.env[k];
}
function restoreProxyEnv(saved) {
  clearProxyEnv();
  Object.assign(process.env, saved);
}

// ── B1: events 热重载 dispose() 竞态安全 ──────────────────────────────────
test('B1: events dispose() 在 runDailyRefresh 等待期间触发后不继续执行或续订孤儿定时器', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const toolCalls = [];
    const dbRuns = [];
    const firstCallGate = deferred();
    let onlineChecks = 0;

    const api = {
      db: {
        table: () => ({
          get: () => null,
          all: () => [],
          run: (sql, params) => { dbRuns.push({ sql, params }); },
        }),
      },
      log: () => {},
      hasService: () => false,
      consume: (svc) => {
        if (svc === 'dashboard.isSelfOnline') {
          onlineChecks++;
          return false; // 离线 → 触发每日重挖
        }
        return null;
      },
      provide: () => {},
      tools: {
        call: async (name, args) => {
          toolCalls.push({ name, args });
          if (toolCalls.length === 1) {
            await firstCallGate.promise;
          }
          return { ok: true };
        },
      },
      registerTool: () => {},
    };

    const dispose = registerEvents(api);

    // 触发首次 1 小时延迟定时器（进入 runDailyRefresh 并挂起在第一轮 fetch_community_events）
    mock.timers.tick(60 * 60 * 1000);
    await flushMicrotasks();
    assert.equal(onlineChecks, 1);
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].args.window, 'week');

    // 热重载场景：正在 await fetch_community_events 时旧实例被 dispose()
    dispose();

    // 挂起的调用恢复完成
    firstCallGate.resolve();
    await flushMicrotasks();

    // 不应继续跑 month/tonight，也不应调用 cleanupStaleEvents 写库
    assert.equal(toolCalls.length, 1, 'dispose 后不应继续后续时间窗抓取');
    assert.equal(dbRuns.length, 0, 'dispose 后不应执行 cleanupStaleEvents');

    // 推进 25 小时，确认没有续订出孤儿定时器循环
    mock.timers.tick(25 * 60 * 60 * 1000);
    await flushMicrotasks();
    assert.equal(onlineChecks, 1, 'dispose 后不应再次触发 runDailyRefresh');
    assert.equal(toolCalls.length, 1);
  } finally {
    mock.timers.reset();
  }
});

// ── B2: events service 归属与 resolveShortcodeToGroupId 留痕/超时 ──────────
test('B2: httpGet 按显式 service 记录 RLVRC / 默认 GoogleCalendar', async () => {
  const savedProxyEnv = snapshotProxyEnv();
  clearProxyEnv();
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ Activity: [] }));
      return;
    }
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('server error');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const { entries, extLog } = makeExtLogRecorder();

    const okBody = await httpGet(`${baseUrl}/ok`, {
      service: 'RLVRC',
      op: '抓取 RLVRC 活动',
      extLog,
    });
    assert.deepEqual(okBody, { Activity: [] });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, 'success');
    assert.equal(entries[0].service, 'RLVRC');

    await assert.rejects(
      () => httpGet(`${baseUrl}/fail`, { service: 'RLVRC', op: '抓取 RLVRC 活动', extLog }),
      /HTTP 500/
    );
    assert.equal(entries.length, 2);
    assert.equal(entries[1].kind, 'failure');
    assert.equal(entries[1].service, 'RLVRC');

    await httpGet(`${baseUrl}/ok`, { extLog });
    assert.equal(entries[2].kind, 'success');
    assert.equal(entries[2].service, 'GoogleCalendar');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    restoreProxyEnv(savedProxyEnv);
  }
});

test('B2: resolveShortcodeToGroupId 携带 AbortSignal.timeout 且全分支 extLog 留痕', async () => {
  const origFetch = globalThis.fetch;
  try {
    // 1) 302 命中 groupId
    {
      const { entries, extLog } = makeExtLogRecorder();
      let seenInit = null;
      globalThis.fetch = async (_url, init) => {
        seenInit = init;
        return new Response(null, {
          status: 302,
          headers: { location: '/home/group/grp_11111111-1111-4111-8111-111111111111' },
        });
      };
      const gid = await resolveShortcodeToGroupId('TEST.1234', { extLog });
      assert.equal(gid, 'grp_11111111-1111-4111-8111-111111111111');
      assert.ok(seenInit?.signal instanceof AbortSignal, '应传入 AbortSignal.timeout');
      assert.equal(entries.length, 1);
      assert.equal(entries[0].kind, 'success');
      assert.equal(entries[0].service, 'VRChatWeb');
    }

    // 2) 非 3xx 失败留痕
    {
      const { entries, extLog } = makeExtLogRecorder();
      globalThis.fetch = async () => new Response('not found', { status: 404 });
      const gid = await resolveShortcodeToGroupId('MISSING', { extLog });
      assert.equal(gid, null);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].kind, 'failure');
      assert.equal(entries[0].service, 'VRChatWeb');
    }

    // 3) 网络/超时异常不静默吞掉，必须 failure 留痕
    {
      const { entries, extLog } = makeExtLogRecorder();
      globalThis.fetch = async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      };
      const gid = await resolveShortcodeToGroupId('TIMEOUT', { extLog });
      assert.equal(gid, null);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].kind, 'failure');
      assert.equal(entries[0].service, 'VRChatWeb');
      assert.match(entries[0].err.message, /timeout/i);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ── B3: presence-status 并发互斥与 dispose() 防护 ──────────────────────────
function makePresenceApi({ initial = {}, onFetchMe, onPut } = {}) {
  const rows = new Map(Object.entries(initial));
  const tools = new Map();
  const events = [];
  const api = {
    db: {
      table: () => ({
        all: () => [...rows.entries()].map(([cfg_key, cfg_val]) => ({ cfg_key, cfg_val })),
        run: (_sql, params = {}) => {
          rows.set(params.$k, params.$v);
          events.push({ type: 'db', key: params.$k, val: params.$v });
        },
      }),
    },
    registerTool: (def) => tools.set(def.name, def),
    log: () => {},
    hasService: () => true,
    consume: async () => ({ state: 'not_in_game', location: 'offline:offline' }),
    vrchat: {
      fetch: async (p, opts) => {
        if (p === '/auth/user') {
          events.push({ type: 'fetchMe' });
          if (onFetchMe) return onFetchMe();
          return { id: PLACEHOLDER_USER_ID, status: 'active', statusDescription: '旧状态' };
        }
        if (opts?.method === 'PUT') {
          events.push({ type: 'put', path: p, text: opts.body?.statusDescription });
          if (onPut) return onPut(p, opts);
          return { ok: true };
        }
        return {};
      },
    },
  };
  return { api, tools, rows, events };
}

test('B3: presence-status 轮询与 set_presence_status(syncNow=true) 互斥串行，不交叉 fetchMe/PUT', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    let fetchCount = 0;
    const firstFetchGate = deferred();
    const { api, tools, events } = makePresenceApi({
      initial: { enabled: 'true', idleTemplate: '挂机中A', pollSeconds: '20', lastState: 'in_game' },
      onFetchMe: async () => {
        fetchCount++;
        if (fetchCount === 1) await firstFetchGate.promise;
        return {
          id: PLACEHOLDER_USER_ID,
          status: 'active',
          statusDescription: fetchCount === 1 ? '在玩世界' : '挂机中A',
        };
      },
    });

    const dispose = registerPresence(api);

    // 触发首个 setInterval 轮询（进入 fetchMe #1 并挂起）
    mock.timers.tick(20 * 1000);
    await flushMicrotasks();
    assert.equal(fetchCount, 1);

    // 轮询尚在 in-flight：再 tick 一次后台轮询，应直接跳过不重入
    mock.timers.tick(20 * 1000);
    await flushMicrotasks();
    assert.equal(fetchCount, 1, '并发后台轮询应被互斥锁跳过');

    // 同时发起手动 set_presence_status(syncNow=true) —— 必须等待第一个完成，不得并发 fetchMe
    const manualPromise = tools.get('set_presence_status').handler({
      idleTemplate: '挂机中B',
      syncNow: true,
    });
    await flushMicrotasks();
    assert.equal(fetchCount, 1, '手动同步在后台 sync 完成前不得并发调用 fetchMe');

    // 放行第一个 fetchMe
    firstFetchGate.resolve();
    const manualRes = await manualPromise;
    assert.equal(manualRes.ok, true);

    // 验证网络操作严格串行（fetchMe -> put），无交叉
    const netSeq = events.filter((e) => e.type === 'fetchMe' || e.type === 'put').map((e) => e.type);
    assert.equal(netSeq[0], 'fetchMe');
    assert.equal(netSeq[1], 'put');
    if (netSeq.length > 2) {
      assert.equal(netSeq[2], 'fetchMe');
    }

    dispose();
  } finally {
    mock.timers.reset();
  }
});

test('B3: presence-status 在 fetchMe 挂起期间 dispose() 后不写 PUT 也不改 DB 状态', async () => {
  const fetchGate = deferred();
  const { api, tools, rows, events } = makePresenceApi({
    initial: { enabled: 'true', idleTemplate: '挂机中', lastState: 'in_game' },
    onFetchMe: async () => {
      await fetchGate.promise;
      return { id: PLACEHOLDER_USER_ID, status: 'active', statusDescription: '正在游玩' };
    },
  });

  const dispose = registerPresence(api);
  const callPromise = tools.get('set_presence_status').handler({ syncNow: true });
  await flushMicrotasks();

  // 确认已经进入 fetchMe，然后立即卸载插件
  assert.equal(events.filter((e) => e.type === 'fetchMe').length, 1);
  dispose();

  // 挂起的 fetchMe 返回
  fetchGate.resolve();
  const res = await callPromise;
  assert.equal(res.syncResult.reason, 'disposed');
  assert.equal(events.filter((e) => e.type === 'put').length, 0, 'dispose 后绝不发 PUT');
  assert.equal(rows.get('savedText'), undefined, 'dispose 后不得写入 savedText');
  assert.equal(rows.get('lastText'), undefined, 'dispose 后不得写入 lastText');
  assert.equal(rows.get('lastState'), 'in_game', 'dispose 后不得改写 lastState');
});

// ── B4: x_remove_creator destructive: true ────────────────────────────────
test('B4: x_remove_creator 声明 destructive: true', () => {
  const tools = new Map();
  registerXCreators({
    registerTool: (def) => tools.set(def.name, def),
    consume: async () => ({}),
  });
  const def = tools.get('x_remove_creator');
  assert.ok(def, 'x_remove_creator 应已注册');
  assert.equal(def.destructive, true);
});

// ── B5: friend-removals 早退分页 ──────────────────────────────────────────
test('B5: friend-removals 在页内最旧 created_at < since 时早退，不翻满 50 页', async () => {
  const tools = new Map();
  const recentCalls = [];
  const now = Date.now();
  const dayMs = 86400 * 1000;

  // 构造 5 页（500 条）倒序 friend-delete 事件：
  // page 0 (0..99): 全部在 1~3 天内（>= since）
  // page 1 (100..199): 前 30 条在 4 天内，后 70 条在 10~15 天前（< since）
  // page 2..4: 更早（绝不应被请求）
  const allEvents = Array.from({ length: 500 }, (_, idx) => {
    let ageDays;
    if (idx < 100) ageDays = 1 + (idx / 100) * 2;
    else if (idx < 130) ageDays = 4;
    else ageDays = 10 + (idx - 130) * 0.1;
    return {
      user_id: PLACEHOLDER_USER_ID,
      display_name: 'Tester',
      created_at: new Date(now - ageDays * dayMs).toISOString(),
      source: 'ws',
    };
  });

  registerFriendRemovals({
    registerTool: (def) => tools.set(def.name, def),
    log: () => {},
    tools: {
      call: async (name, args) => {
        if (name === 'get_recent_events') {
          recentCalls.push(args);
          const slice = allEvents.slice(args.offset, args.offset + args.limit);
          return { events: slice };
        }
        if (name === 'get_nicknames') return { nicknames: [] };
        if (name === 'get_friend_events') return { events: [{ display_name: 'Tester' }] };
        return {};
      },
    },
  });

  const res = await tools.get('get_friend_removals').handler({ days: 7, limit: 20, offset: 0 });
  assert.equal(recentCalls.length, 2, '应在跨过 since 的第 2 页后立即早退，而非翻满 50 页');
  assert.equal(res.total, 130, '窗口内精确计数应为 130');
  assert.equal(res.items.length, 20);
  assert.equal(res.items[0].userId, PLACEHOLDER_USER_ID);
});

// ── PluginLoader 全量装载与卸载验证 ─────────────────────────────────────────
test('PluginLoader: 14 个非 dashboard 官方插件全部通过静态扫描、加载并可干净卸载', async () => {
  const repoDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const { ctx } = await import(pathToFileURL(path.join(repoDir, 'core', 'server-context.js')).href);
  const { Storage } = await import(pathToFileURL(path.join(repoDir, 'core', 'storage.js')).href);
  const { PluginLoader } = await import(pathToFileURL(path.join(repoDir, 'core', 'plugin-loader.js')).href);
  const registry = await import(pathToFileURL(path.join(repoDir, 'core', 'registry.js')).href);

  const prevStorage = ctx.storage;
  const prevState = ctx.serverState;
  const prevRateLimiter = ctx.rateLimiter;
  const prevApi = ctx.api;

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vrc-plg-swarm-'));
  const tmpDb = path.join(tmpDir, 'test.sqlite3');
  const loader = new PluginLoader({
    registry,
    ctx,
    log: () => {},
    notifier: { notifyAuth: () => {} },
  });

  try {
    ctx.storage = new Storage();
    await ctx.storage.init(tmpDb);
    ctx.serverState = { started: null, authUser: null, needsOtp: false, needsTotp: false };
    ctx.rateLimiter = { execute: async (fn) => fn() };
    ctx.api = null;

    await loader.loadAll();

    const expected = [
      'auth-guard',
      'booth',
      'emoji-notes',
      'events',
      'favorites',
      'friend-removals',
      'groups',
      'media',
      'planet',
      'presence-status',
      'recommend',
      'redeem',
      'world-kb',
      'x-creators',
    ];
    for (const name of expected) {
      const p = loader.plugins.get(name);
      assert.ok(p, `插件 ${name} 应被加载`);
      assert.equal(p.status, 'loaded', `插件 ${name} 状态应为 loaded，实际 error=${p.error || ''}`);
    }

    const regMap = registry.getRegistryMap();
    assert.equal(regMap.get('x_remove_creator')?.destructive, true, 'x_remove_creator 在注册表中应带 destructive: true');
  } finally {
    for (const name of [...loader.plugins.keys()]) {
      loader._unloadPlugin(name);
    }
    try { ctx.storage?.db?.close?.(); } catch {}
    ctx.storage = prevStorage;
    ctx.serverState = prevState;
    ctx.rateLimiter = prevRateLimiter;
    ctx.api = prevApi;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
