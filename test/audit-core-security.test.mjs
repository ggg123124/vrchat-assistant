/**
 * audit-core-security.test.mjs — Core/security/live-ops audit regression tests
 *
 * Covers full-repo core/security/live-ops audit fixes:
 *   1. core/plugin-api.js: comma joins, subquery comma joins, WITH+INSERT/DELETE,
 *      PRAGMA schema qualifier, DELETE...USING, case-insensitive AS, rewrite() skipping literals/comments
 *   2. start-monitor.js: groups.resolve cache-miss guard & WS cooldown clear wiring
 *   3. core/ws-manager.js: genuine auth failure vs transient timeout backoff & clearAuthCooldown()
 *   4. vrchat-api.js: timeout error message reports actual timeoutMs, _rawRequest search/Content-Type,
 *      saveCookieToFile skips chmod on '.'
 *   5. core/dashboard-services.js: deepIconHistory (offset 400 -> 50/50), needInv negative cache & imgProxy,
 *      needGroup metaRev bump, hoisted instOwnerCache, userProfile raw userId & O(N+M) full-history meet stats,
 *      stale world_cache async refresh, trackedWatermark & live stats.onlineNow
 *   6. core/http-server.js: buildHealthStatus ISO/number/invalid started, CSRF guard when auth token unset,
 *      handleRpc -32602 for missing rpc/params
 *   7. core/storage.js: run(sql, null)
 *   8. core/domains/world-store.js: backfillWorldKbInfo missing row
 *   9. core/event-pipeline.js: SSE DTO includes location
 *  10. core/tools/notifications.js: encodeURIComponent on notificationId path segments
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(__dirname, '..');

const tmpRoots = [];
function makeTmpDir(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpRoots.push(dir);
  return dir;
}

after(() => {
  for (const dir of tmpRoots) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

const flushAsync = async (ms = 20) => {
  await new Promise((r) => setTimeout(r, ms));
};

// ── 1. core/plugin-api.js SQL sandbox hardening ──
test('plugin-api: blocks comma joins, WITH+INSERT, PRAGMA main., DELETE...USING; allows lowercase AS and preserves literals in rewrite()', async () => {
  const { buildPluginApi, findForeignTableName, rewritePluginTableNames } = await import(
    pathToFileURL(path.join(REPO, 'core', 'plugin-api.js')).href
  );
  const prefix = 'plg_foo_';

  const blocked = [
    ['SELECT * FROM plg_foo_t, events', 'events'],
    ['SELECT * FROM (SELECT 1), friends', 'friends'],
    ['SELECT * FROM plg_foo_t AS a, events AS b', 'events'],
    ['SELECT * FROM plg_foo_t JOIN plg_foo_u ON 1=1, events', 'events'],
    ['WITH x AS (SELECT 1) INSERT INTO events(type,user_id,content_json,created_at) VALUES (1,2,3,4)', 'events'],
    ['WITH x AS (SELECT 1) UPDATE events SET type = 1', 'events'],
    ['WITH x AS (SELECT 1) DELETE FROM plg_foo_t USING events', 'events'],
    ['PRAGMA main.table_info(events)', 'events'],
    ['PRAGMA temp.table_info(events)', 'events'],
    ['DELETE FROM plg_foo_t USING events', 'events'],
    ['DELETE FROM plg_foo_t USING plg_foo_u, events', 'events'],
  ];
  for (const [sql, offender] of blocked) {
    assert.equal(findForeignTableName(sql, prefix), offender, `findForeignTableName must block: ${sql}`);
    assert.throws(
      () => rewritePluginTableNames(sql, 'foo', prefix),
      new RegExp(offender),
      `rewritePluginTableNames must block: ${sql}`
    );
  }

  const allowed = [
    'WITH x as (SELECT 1) SELECT * FROM x',
    'WITH x As (SELECT * FROM plg_foo_t) SELECT * FROM x',
    'SELECT a, b FROM plg_foo_t WHERE c IN (1, 2) ORDER BY a, b',
    'SELECT * FROM plg_foo_t JOIN plg_foo_u USING (id)',
    'DELETE FROM plg_foo_t JOIN plg_foo_u USING (id)',
    'PRAGMA main.table_info(plg_foo_t)',
    'PRAGMA main.journal_mode = WAL',
  ];
  for (const sql of allowed) {
    assert.equal(findForeignTableName(sql, prefix), null, `findForeignTableName must allow: ${sql}`);
  }
  assert.doesNotThrow(() => rewritePluginTableNames('CREATE TABLE t (id INT); WITH x as (SELECT 1) SELECT * FROM x', 'foo', prefix));

  // Verify rewrite() skips string literals and comments
  const seenSql = [];
  const storage = {
    run: (sql) => { seenSql.push(sql); return { changes: 1 }; },
    get: (sql) => { seenSql.push(sql); return null; },
    query: (sql) => { seenSql.push(sql); return []; },
    exec: (sql) => { seenSql.push(sql); },
    transaction: (fn) => () => fn(storage),
  };
  const api = buildPluginApi('foo', {
    registry: {},
    ctx: { storage, httpRoutes: new Map() },
    services: new Map(),
    serviceOwners: new Map(),
    log: () => {},
  });
  const cacheTbl = api.db.table('cache');
  cacheTbl.run("INSERT INTO cache (k) VALUES ('cache ''cache''') -- cache\n /* cache */");
  assert.equal(
    seenSql[0],
    "INSERT INTO plg_foo_cache (k) VALUES ('cache ''cache''') -- cache\n /* cache */"
  );
  // Quoted identifier in rewrite() does not double-quote hyphenated plugin names
  const hApi = buildPluginApi('my-mod', {
    registry: {},
    ctx: { storage, httpRoutes: new Map() },
    services: new Map(),
    serviceOwners: new Map(),
    log: () => {},
  });
  const hTbl = hApi.db.table('cache');
  hTbl.all('SELECT * FROM "cache" WHERE k = \'cache\'');
  assert.equal(seenSql[1], 'SELECT * FROM "plg_my-mod_cache" WHERE k = \'cache\'');
});

// ── 2. start-monitor.js guards & WS cooldown clear wiring ──
test('start-monitor: groups.resolve guards cache miss and auth success clears WS cooldown', () => {
  const src = readFileSync(path.join(REPO, 'start-monitor.js'), 'utf-8');
  assert.match(src, /const _ct = cached && cached\.updated_at/, 'groups.resolve must guard cached before Date.parse');
  const clearMatches = src.match(/clearAuthCooldown\(\)/g) || [];
  assert.ok(clearMatches.length >= 2, 'start-monitor.js must clear WS auth cooldown on /auth/user and checkAuth success');
});

// ── 3. core/ws-manager.js transient backoff vs auth cooldown ──
test('ws-manager: short 15s backoff on transient timeout, 120s on 401/2FA, clearAuthCooldown resets', async () => {
  const { WsManager, isGenuineAuthFailure } = await import(
    pathToFileURL(path.join(REPO, 'core', 'ws-manager.js')).href
  );

  assert.equal(isGenuineAuthFailure(new Error('VRChat API 请求超时 (5000ms): GET /auth/user')), false);
  assert.equal(isGenuineAuthFailure(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), false);
  assert.equal(isGenuineAuthFailure(Object.assign(new Error('Unauthorized'), { status: 401 })), true);
  assert.equal(isGenuineAuthFailure(Object.assign(new Error('Forbidden'), { status: 403 })), true);
  assert.equal(isGenuineAuthFailure(Object.assign(new Error('need otp'), { needsOtp: true })), true);
  assert.equal(isGenuineAuthFailure(Object.assign(new Error('need totp'), { needsTotp: true })), true);
  assert.equal(isGenuineAuthFailure(Object.assign(new Error('rate limited'), { isRateLimited: true })), true);

  const ws = new WsManager({ apiClient: {}, onEvent: () => {}, onStatusChange: () => {} });

  const t0 = Date.now();
  ws._setAuthCooldown(new Error('VRChat API 请求超时 (5000ms): GET /auth/user'));
  const transientMs = ws.authCooldownUntil - t0;
  assert.ok(transientMs >= 10_000 && transientMs <= 20_000, `expected ~15s transient backoff, got ${transientMs}ms`);

  const t1 = Date.now();
  ws._setAuthCooldown(Object.assign(new Error('Unauthorized'), { status: 401 }));
  const authMs = ws.authCooldownUntil - t1;
  assert.ok(authMs >= 115_000 && authMs <= 125_000, `expected ~120s auth cooldown, got ${authMs}ms`);

  const t2 = Date.now();
  ws._setAuthCooldown(Object.assign(new Error('rate limited'), { isRateLimited: true }));
  const rlMs = ws.authCooldownUntil - t2;
  assert.ok(rlMs >= 295_000 && rlMs <= 305_000, `expected ~300s rate-limit cooldown, got ${rlMs}ms`);

  ws.clearAuthCooldown();
  assert.equal(ws.authCooldownUntil, 0);
});

// ── 4. vrchat-api.js timeout message, _rawRequest search & Content-Type, saveCookieToFile ──
test('vrchat-api: reports actual timeoutMs, preserves url.search and omits GET Content-Type in _rawRequest', async () => {
  const { VrchatApiClient } = await import(pathToFileURL(path.join(REPO, 'vrchat-api.js')).href);
  const savedBase = process.env.VRC_MONITOR_API_BASE;
  const savedTimeout = process.env.VRC_MONITOR_API_TIMEOUT_MS;
  const received = [];

  const server = http.createServer((req, res) => {
    received.push({ method: req.method, url: req.url, contentType: req.headers['content-type'] || null });
    if (req.url?.startsWith('/hang')) return; // intentional hang
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    process.env.VRC_MONITOR_API_BASE = `http://127.0.0.1:${port}`;
    process.env.VRC_MONITOR_API_TIMEOUT_MS = '80';

    const client = new VrchatApiClient('user@example.com', 'pass');
    await client._rawRequest('GET', '/echo?foo=bar&x=1', null, 'auth=abc');
    await client._rawRequest('POST', '/echo?a=1', { hello: 'world' }, 'auth=abc');
    assert.deepEqual(received[0], { method: 'GET', url: '/echo?foo=bar&x=1', contentType: null });
    assert.deepEqual(received[1], { method: 'POST', url: '/echo?a=1', contentType: 'application/json' });

    await assert.rejects(
      () => client._rawRequest('GET', '/hang', null, 'auth=abc'),
      /\(80ms\)/,
      'timeout error must report actual configured timeoutMs'
    );

    const cwdPrev = process.cwd();
    const tmpDir = makeTmpDir('vrc-cookie-dot-');
    try {
      process.chdir(tmpDir);
      client.authCookie = 'cookie-val';
      assert.doesNotThrow(() => client.saveCookieToFile('cookie.txt'));
    } finally {
      process.chdir(cwdPrev);
    }
  } finally {
    if (savedBase === undefined) delete process.env.VRC_MONITOR_API_BASE;
    else process.env.VRC_MONITOR_API_BASE = savedBase;
    if (savedTimeout === undefined) delete process.env.VRC_MONITOR_API_TIMEOUT_MS;
    else process.env.VRC_MONITOR_API_TIMEOUT_MS = savedTimeout;
    await new Promise((r) => server.close(r));
  }
});

// ── 5. core/dashboard-services.js fixes ──
test('dashboard-services: deepIconHistory, needInv neg-cache/imgProxy, needGroup metaRev, hoisted instOwnerCache, userProfile, watermarks', async () => {
  const { Storage } = await import(pathToFileURL(path.join(REPO, 'core', 'storage.js')).href);
  const { registerDashboardServices } = await import(pathToFileURL(path.join(REPO, 'core', 'dashboard-services.js')).href);

  const dir = makeTmpDir('vrc-dash-audit-');
  const dbPath = path.join(dir, 'test.sqlite3');
  const storage = new Storage();
  await storage.init(dbPath);

  const apiHits = new Map();
  const bump = (k) => apiHits.set(k, (apiHits.get(k) || 0) + 1);
  const mockApi = {
    currentUser: { id: 'usr_self' },
    _request: async (method, p) => {
      const key = `${method} ${p}`;
      bump(key);
      if (p === '/inventory/inv_missing_404') return { status: 404, data: { error: { message: 'Not Found' } } };
      if (p === '/inventory/inv_found_1') {
        return { status: 200, data: { name: 'Cool Prop', imageUrl: 'https://api.vrchat.cloud/api/1/file/file_prop/1/file', itemType: 'prop' } };
      }
      if (p === '/groups/grp_meta_1') return { status: 200, data: { name: 'Resolved Group', description: '', memberCount: 42 } };
      if (p === '/worlds/wrld_inst_1') return { status: 200, data: { instances: [['12345~public', 5]], occupants: 5 } };
      if (p === '/worlds/wrld_stale_1') {
        return {
          status: 200,
          data: {
            id: 'wrld_stale_1',
            name: 'Stale World Fresh',
            imageUrl: 'https://api.vrchat.cloud/api/1/file/file_new/2/file',
            tags: ['system_approved'],
          },
        };
      }
      if (p.startsWith('/instances/wrld_inst_1:')) return { status: 200, data: { ownerId: 'usr_owner1', displayName: 'Room Name' } };
      return { status: 200, data: {} };
    },
  };
  const loader = { services: new Map(), serviceOwners: new Map() };
  registerDashboardServices(loader, {
    storage,
    api: mockApi,
    rateLimiter: { execute: async (fn) => fn() },
    serverState: { started: new Date().toISOString(), authUser: { id: 'usr_self' } },
  });

  try {
    // a) deepIconHistory: 460 events for usr_deep; only oldest has userIcon
    const baseMs = Date.parse('2026-06-01T00:00:00.000Z');
    for (let i = 0; i < 460; i++) {
      storage.insertEvent({
        type: 'friend-location',
        userId: 'usr_deep',
        displayName: 'DeepUser',
        contentJson: i === 0
          ? { location: 'wrld_a:1', userIcon: 'https://api.vrchat.cloud/api/1/file/file_deep/1/file' }
          : { location: `wrld_a:${i}` },
        worldId: 'wrld_a',
        worldName: 'World A',
        createdAt: new Date(baseMs + i * 60_000).toISOString(),
      });
    }
    const eventsSvc = loader.services.get('dashboard.events');
    const deepPage = await eventsSvc({ limit: 50, offset: 400 });
    const deepRows = deepPage.events.filter((e) => e.userId === 'usr_deep');
    assert.equal(deepRows.length, 50);
    assert.equal(deepRows.filter((e) => e.userIcon && e.userIcon.includes('file_deep')).length, 50, 'deep pagination must backfill 50/50 userIcons');

    // b) needInv negative cache (404) + imgProxy wrap, and c) needGroup bumps eventsMetaRev
    const nowIso = new Date().toISOString();
    storage.insertEvent({
      type: 'content-refresh',
      userId: 'usr_self',
      displayName: 'Self',
      contentJson: { actionType: 'delete', itemType: 'prop', itemId: 'inv_missing_404' },
      worldId: '',
      worldName: '',
      createdAt: nowIso,
    });
    storage.insertEvent({
      type: 'content-refresh',
      userId: 'usr_self',
      displayName: 'Self',
      contentJson: { actionType: 'add', itemType: 'prop', itemId: 'inv_found_1' },
      worldId: '',
      worldName: '',
      createdAt: nowIso,
    });
    storage.insertEvent({
      type: 'group-joined',
      userId: 'usr_self',
      displayName: 'Self',
      contentJson: { groupId: 'grp_meta_1' },
      worldId: '',
      worldName: '',
      createdAt: nowIso,
    });

    await eventsSvc({ limit: 50, offset: 0 });
    await flushAsync(40);
    const afterBackfill = await eventsSvc({ limit: 50, offset: 0 });

    const foundEv = afterBackfill.events.find((e) => e.contentItemId === 'inv_found_1');
    assert.equal(foundEv?.contentItemName, 'Cool Prop');
    assert.ok(foundEv?.contentItemImageUrl.startsWith('/api/dashboard/image-proxy?url='), 'contentItemImageUrl must be imgProxy-wrapped');

    const grpEv = afterBackfill.events.find((e) => e.groupId === 'grp_meta_1');
    assert.equal(grpEv?.notiGroupName, 'Resolved Group', 'needGroup backfill must invalidate hotEventsPageCache');

    // Trigger another fetch (even after clearing hot cache by asking limit=51) — 404 item must NOT be re-requested
    await eventsSvc({ limit: 51, offset: 0 });
    await flushAsync(30);
    assert.equal(apiHits.get('GET /inventory/inv_missing_404'), 1, '404 inventory item must be negatively cached for 6h');
    const negRow = storage.get(`SELECT payload FROM planet_cache WHERE key = 'invitem:inv_missing_404'`);
    assert.ok(negRow && JSON.parse(negRow.payload).miss === true);

    // b2) stale world_cache async refresh in dashboard.events (refreshes once, then stops when updated_at is fresh)
    storage.run(
      `INSERT INTO world_cache (world_id, name, image_url, updated_at) VALUES ('wrld_stale_1', 'Stale World', 'https://api.vrchat.cloud/api/1/file/file_old/1/file', '2026-01-01 00:00:00')`
    );
    storage.insertEvent({
      type: 'friend-location',
      userId: 'usr_stale_ev',
      displayName: 'StaleFriend',
      contentJson: { location: 'wrld_stale_1:100~public' },
      worldId: 'wrld_stale_1',
      worldName: 'Stale World',
      createdAt: new Date(Date.now() + 1000).toISOString(),
    });
    await eventsSvc({ limit: 50, offset: 0 });
    await flushAsync(40);
    assert.equal(apiHits.get('GET /worlds/wrld_stale_1'), 1, 'stale world_cache entry must trigger async refresh once');
    const refreshedStale = await eventsSvc({ limit: 52, offset: 0 });
    await flushAsync(30);
    const staleEv = refreshedStale.events.find((e) => e.worldId === 'wrld_stale_1');
    assert.ok(staleEv?.worldImageUrl.includes('file_new%2F2%2Ffile'), 'refreshed worldImageUrl must be served after backfill');
    assert.equal(apiHits.get('GET /worlds/wrld_stale_1'), 1, 'freshly updated world_cache must not be re-fetched');

    // d) worldInstances hoisted instOwnerCache across calls
    const wiSvc = loader.services.get('dashboard.worldInstances');
    await wiSvc({ worldId: 'wrld_inst_1' });
    await wiSvc({ worldId: 'wrld_inst_1' });
    assert.equal(apiHits.get('GET /instances/wrld_inst_1:12345~public'), 1, 'instOwnerCache must persist across requests');

    // e) userProfile queries tracked_non_friends using raw userId and counts >90d overlap via O(N+M) two-pointer merge
    storage.run(
      `INSERT INTO tracked_non_friends (user_id, display_name, memo) VALUES ($u, 'RawUser', 'raw-memo-ok')`,
      { $u: 'usr_raw_test' }
    );
    const oldBaseMs = Date.now() - 180 * 86400000;
    const oldMyStart = new Date(oldBaseMs).toISOString();
    const oldFriendStart = new Date(oldBaseMs + 10 * 60_000).toISOString();
    const oldMyEnd = new Date(oldBaseMs + 40 * 60_000).toISOString();
    const oldFriendEnd = new Date(oldBaseMs + 60 * 60_000).toISOString();
    storage.insertEvent({ type: 'user-location', userId: 'usr_self', displayName: 'Self', contentJson: { location: 'wrld_old:1~public' }, worldId: 'wrld_old', worldName: 'Old World', createdAt: oldMyStart });
    storage.insertEvent({ type: 'user-location', userId: 'usr_self', displayName: 'Self', contentJson: { location: 'wrld_other:2~public' }, worldId: 'wrld_other', worldName: 'Other World', createdAt: oldMyEnd });
    storage.insertEvent({ type: 'friend-location', userId: 'usr_raw_test', displayName: 'RawUser', contentJson: { location: 'wrld_old:1~public' }, worldId: 'wrld_old', worldName: 'Old World', createdAt: oldFriendStart });
    storage.insertEvent({ type: 'friend-location', userId: 'usr_raw_test', displayName: 'RawUser', contentJson: { location: 'wrld_third:3~public' }, worldId: 'wrld_third', worldName: 'Third World', createdAt: oldFriendEnd });
    const prof = await loader.services.get('dashboard.userProfile')({ userId: 'usr_raw_test' });
    assert.equal(prof.trackedMemo, 'raw-memo-ok');
    assert.equal(prof.stats.meetCount, 1, '>90d historical overlap must be counted');
    assert.equal(prof.stats.timeSpentMs, 30 * 60_000, 'two-pointer overlap duration must equal 30 minutes');
    assert.equal(prof.stats.lastMeet, oldFriendStart);

    // f) trackedWatermark notices in-place memo update; stats.onlineNow notices friends.is_online update
    const trackedSvc = loader.services.get('dashboard.trackedNonFriends');
    const t1 = trackedSvc({ limit: 50 });
    assert.equal(t1.tracked.find((x) => x.userId === 'usr_raw_test')?.memo, 'raw-memo-ok');
    storage.run(`UPDATE tracked_non_friends SET memo = 'updated-memo' WHERE user_id = 'usr_raw_test'`);
    const t2 = trackedSvc({ limit: 50 });
    assert.equal(t2.tracked.find((x) => x.userId === 'usr_raw_test')?.memo, 'updated-memo');

    const statsSvc = loader.services.get('dashboard.stats');
    storage.upsertFriend({ userId: 'usr_online_1', displayName: 'On1', isOnline: false });
    const s1 = statsSvc({ days: 7 });
    assert.equal(s1.onlineNow, 0);
    storage.upsertFriend({ userId: 'usr_online_1', displayName: 'On1', isOnline: true });
    const s2 = statsSvc({ days: 7 });
    assert.equal(s2.onlineNow, 1);
  } finally {
    storage.close();
  }
});

// ── 6. core/http-server.js buildHealthStatus, CSRF guard, handleRpc -32602 ──
test('http-server: buildHealthStatus handles ISO started, CSRF blocks cross-origin without token, handleRpc returns -32602', async () => {
  const { buildHealthStatus, createServer } = await import(pathToFileURL(path.join(REPO, 'core', 'http-server.js')).href);
  const { ctx } = await import(pathToFileURL(path.join(REPO, 'core', 'server-context.js')).href);
  const { RateLimiter } = await import(pathToFileURL(path.join(REPO, 'core', 'rate-limiter.js')).href);

  const isoTenSecAgo = new Date(Date.now() - 10_000).toISOString();
  const baseArgs = {
    ctx: { api: null, pluginLoader: { getStatus: () => [] }, healthExtras: {} },
    storage: { getStats: () => ({}) },
    rateLimiter: { getStats: () => ({}) },
    wsManager: { getState: () => ({}) },
    friendState: { getStats: () => ({}) },
    eventPipeline: { getStats: () => ({}) },
  };
  const hIso = buildHealthStatus({ ...baseArgs, serverState: { started: isoTenSecAgo, authUser: null, needsOtp: false, needsTotp: false } });
  assert.ok(Number.isFinite(hIso.uptime) && hIso.uptime >= 9 && hIso.uptime <= 15, `expected ~10s uptime from ISO string, got ${hIso.uptime}`);
  const hNum = buildHealthStatus({ ...baseArgs, serverState: { started: Date.now() - 5_000, authUser: null, needsOtp: false, needsTotp: false } });
  assert.ok(hNum.uptime >= 4 && hNum.uptime <= 10);
  const hBad = buildHealthStatus({ ...baseArgs, serverState: { started: 'invalid', authUser: null, needsOtp: false, needsTotp: false } });
  assert.equal(hBad.uptime, 0);

  const savedToken = process.env.VRC_MONITOR_AUTH_TOKEN;
  const savedKey = process.env.VRC_MONITOR_API_KEY;
  delete process.env.VRC_MONITOR_AUTH_TOKEN;
  delete process.env.VRC_MONITOR_API_KEY;

  ctx.storage = { getStats: () => ({ events: 0, friends: 0, world_cache: 0 }) };
  ctx.rateLimiter = new RateLimiter({ minInterval: 1 });
  ctx.serverState = { started: isoTenSecAgo, authUser: null, needsOtp: false, needsTotp: false };
  ctx.paths = { PORT: 0, HOST: '127.0.0.1' };
  ctx.httpRoutes = new Map([
    ['POST /api/test-action', {
      method: 'POST',
      path: '/api/test-action',
      pluginName: 'test',
      handler: (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      },
    }],
  ]);
  ctx.pluginLoader = { getStatus: () => [], hasService: () => false, consume: () => ({ token: null }) };

  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    // CSRF blocks cross-site Sec-Fetch-Site & mismatched/null Origin
    const rSec = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(rSec.status, 403);

    const rEvil = await fetch(`http://127.0.0.1:${port}/api/test-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': 'https://evil.example' },
      body: '{}',
    });
    assert.equal(rEvil.status, 403);

    const rNullOrigin = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'DELETE',
      headers: { 'Origin': 'null' },
    });
    assert.equal(rNullOrigin.status, 403);

    // Same-origin and no-Origin (curl/MCP) allowed
    const rSame = await fetch(`http://127.0.0.1:${port}/api/test-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': `http://127.0.0.1:${port}` },
      body: '{}',
    });
    assert.equal(rSame.status, 200);

    const rNoOrigin = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    });
    assert.equal(rNoOrigin.status, 200);

    // handleRpc missing rpc / params -> -32602 (not 502)
    for (const payload of ['null', JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call' }), JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: {} })]) {
      const rRpc = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });
      assert.equal(rRpc.status, 200, `expected 200 SSE JSON-RPC error for ${payload}`);
      const text = await rRpc.text();
      assert.match(text, /"code":-32602/, `expected -32602 for ${payload}, got ${text}`);
    }
  } finally {
    await new Promise((r) => server.close(r));
    if (savedToken === undefined) delete process.env.VRC_MONITOR_AUTH_TOKEN;
    else process.env.VRC_MONITOR_AUTH_TOKEN = savedToken;
    if (savedKey === undefined) delete process.env.VRC_MONITOR_API_KEY;
    else process.env.VRC_MONITOR_API_KEY = savedKey;
  }
});

// ── 7. core/storage.js run(null) ──
test('storage.run handles null params without throwing', async () => {
  const { Storage } = await import(pathToFileURL(path.join(REPO, 'core', 'storage.js')).href);
  const dir = makeTmpDir('vrc-storage-null-');
  const storage = new Storage();
  await storage.init(path.join(dir, 'test.sqlite3'));
  try {
    storage.exec('CREATE TABLE t (id INTEGER)');
    assert.doesNotThrow(() => storage.run('INSERT INTO t (id) VALUES (1)', null));
    assert.equal(storage.get('SELECT COUNT(*) AS c FROM t').c, 1);
  } finally {
    storage.close();
  }
});

// ── 8. core/domains/world-store.js backfillWorldKbInfo missing row ──
test('world-store.backfillWorldKbInfo handles missing world_kb row gracefully', async () => {
  const { Storage } = await import(pathToFileURL(path.join(REPO, 'core', 'storage.js')).href);
  const { WorldStore } = await import(pathToFileURL(path.join(REPO, 'core', 'domains', 'world-store.js')).href);
  const dir = makeTmpDir('vrc-world-store-');
  const storage = new Storage();
  await storage.init(path.join(dir, 'test.sqlite3'));
  try {
    const store = new WorldStore(storage);
    const res = store.backfillWorldKbInfo({ worldId: 'wrld_missing', name: 'Ghost' });
    assert.deepEqual(res, { worldId: 'wrld_missing', worldName: '', authorName: '', authorId: '', createdAt: '' });
  } finally {
    storage.close();
  }
});

// ── 9. core/event-pipeline.js SSE DTO includes location ──
test('event-pipeline: SSE DTO includes location field', async () => {
  const { EventPipeline } = await import(pathToFileURL(path.join(REPO, 'core', 'event-pipeline.js')).href);
  const emitted = [];
  const storage = {
    insertEvent: () => {},
    save: () => {},
    getFriend: () => null,
    getNickname: () => null,
  };
  const pipeline = new EventPipeline(storage, null);
  pipeline.onStoredEvent = (dto) => emitted.push(dto);
  pipeline._storeEvent({
    type: 'friend-location',
    userId: 'usr_loc_1',
    displayName: 'LocUser',
    location: 'private',
    worldId: 'private',
    content: { location: 'private' },
    receivedAt: new Date().toISOString(),
  }, '');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].location, 'private');
});

// ── 10. core/tools/notifications.js encodes path segments ──
test('notifications: encodes notificationId path segments with encodeURIComponent', async () => {
  const { ctx } = await import(pathToFileURL(path.join(REPO, 'core', 'server-context.js')).href);
  const {
    handleSeeNotification,
    handleHideNotification,
    handleAcceptFriendRequest,
    handleDeclineFriendRequest,
  } = await import(pathToFileURL(path.join(REPO, 'core', 'tools', 'notifications.js')).href);

  const prevApi = ctx.api;
  const called = [];
  ctx.api = {
    _request: async (method, p) => {
      called.push(`${method} ${p}`);
      return { status: 200, data: {} };
    },
  };
  try {
    const nastyId = 'not_1/../../evil?x=1';
    const enc = encodeURIComponent(nastyId);
    await handleSeeNotification({ notificationId: nastyId });
    await handleHideNotification({ notificationId: nastyId });
    await handleAcceptFriendRequest({ notificationId: nastyId, confirm: true });
    await handleDeclineFriendRequest({ notificationId: nastyId, confirm: true });
    assert.deepEqual(called, [
      `PUT /auth/user/notifications/${enc}/see`,
      `PUT /auth/user/notifications/${enc}/hide`,
      `PUT /auth/user/notifications/${enc}/accept`,
      `PUT /auth/user/notifications/${enc}/hide`,
    ]);
  } finally {
    ctx.api = prevApi;
  }
});
