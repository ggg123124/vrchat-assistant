import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(__dirname, '..');

const { Storage } = await import(pathToFileURL(path.join(REPO, 'core', 'storage.js')).href);
const { registerDashboardServices } = await import(pathToFileURL(path.join(REPO, 'core', 'dashboard-services.js')).href);
const { sendHtml, sendJson } = await import(pathToFileURL(path.join(REPO, 'plugins', 'official', 'web-dashboard', 'server', 'http.js')).href);
const {
  CACHE_TTLS,
  attachPersistentCache,
  createDashboardState,
  getCached,
  getStale,
  persistGet,
  persistSet,
  setCached,
  singleflight,
} = await import(pathToFileURL(path.join(REPO, 'plugins', 'official', 'web-dashboard', 'server', 'state.js')).href);
const registerDashboard = (await import(pathToFileURL(path.join(REPO, 'plugins', 'official', 'web-dashboard', 'index.js')).href)).default;
const { registerFavoriteRoutes } = await import(pathToFileURL(path.join(REPO, 'plugins', 'official', 'web-dashboard', 'server', 'routes', 'favorites.js')).href);
const { registerAvatarRoutes } = await import(pathToFileURL(path.join(REPO, 'plugins', 'official', 'web-dashboard', 'server', 'routes', 'avatars.js')).href);
const { registerSocialRoutes } = await import(pathToFileURL(path.join(REPO, 'plugins', 'official', 'web-dashboard', 'server', 'routes', 'social.js')).href);

const tmpDb = path.join(__dirname, 'test-perf-storage-cache.sqlite3');
const tmpDbRoutes = path.join(__dirname, 'test-perf-routes-cache.sqlite3');
for (const f of [tmpDb, tmpDb + '-wal', tmpDb + '-shm', tmpDbRoutes, tmpDbRoutes + '-wal', tmpDbRoutes + '-shm']) {
  try { rmSync(f, { force: true }); } catch {}
}

after(() => {
  for (const f of [tmpDb, tmpDb + '-wal', tmpDb + '-shm', tmpDbRoutes, tmpDbRoutes + '-wal', tmpDbRoutes + '-shm']) {
    try { rmSync(f, { force: true }); } catch {}
  }
});

function makeMockRes(headers = {}) {
  let status = 200;
  let resHeaders = {};
  const chunks = [];
  const res = new EventEmitter();
  res.req = { headers };
  res.destroyed = false;
  res.writableEnded = false;
  res.writeHead = (s, h = {}) => { status = s; resHeaders = h; };
  res.write = (chunk) => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); };
  res.end = (chunk) => {
    if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    res.writableEnded = true;
  };
  return {
    res,
    result: () => ({ status, headers: resHeaders, buf: Buffer.concat(chunks) }),
  };
}

function createSqliteTableApi(storage) {
  return {
    table(alias) {
      const actual = `plg_dash_${alias}`;
      const rw = (sql) => sql.replace(new RegExp(`\\b${alias}\\b`, 'g'), actual);
      return {
        exec: (sql) => storage.exec(rw(sql)),
        run: (sql, params) => storage.run(rw(sql), params),
        get: (sql, params) => storage.get(rw(sql), params),
        all: (sql, params) => storage.query(rw(sql), params),
      };
    },
  };
}

function createMockApi({ db, toolsCall, vrchatFetch, consume } = {}) {
  const routes = new Map();
  const bus = { subscribe: () => () => {}, count: () => 0 };
  return {
    routes,
    api: {
      log() {},
      health() {},
      db,
      http: {
        registerRoute({ method, path: p, handler }) {
          routes.set(`${method.toUpperCase()} ${p}`, handler);
        },
      },
      tools: {
        async call(name, args) {
          return toolsCall ? toolsCall(name, args) : {};
        },
      },
      vrchat: {
        async fetch(p, opts) {
          return vrchatFetch ? vrchatFetch(p, opts) : {};
        },
      },
      async consume(name, args) {
        if (name === 'dashboard.bus') return bus;
        return consume ? consume(name, args) : {};
      },
    },
  };
}

describe('Layer 1: Storage PRAGMAs, composite indexes, and prepared statement LRU', () => {
  it('sets PRAGMAs, creates composite indexes, and bounds _stmtCache at 256', async () => {
    const storage = new Storage();
    await storage.init(tmpDb);

    assert.equal(storage.db.pragma('journal_mode', { simple: true }), 'wal');
    assert.equal(storage.db.pragma('synchronous', { simple: true }), 1);
    assert.equal(storage.db.pragma('busy_timeout', { simple: true }), 5000);
    assert.equal(storage.db.pragma('cache_size', { simple: true }), -65536);
    assert.equal(storage.db.pragma('temp_store', { simple: true }), 2);

    const idxRows = storage.query(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events'`
    );
    const idxNames = new Set(idxRows.map((r) => r.name));
    assert.ok(idxNames.has('idx_events_type_subtype_time'));
    assert.ok(idxNames.has('idx_events_user_type_id'));
    assert.ok(idxNames.has('idx_events_created_type_user'));

    assert.deepEqual(storage._normParams({}), {});
    assert.deepEqual(storage._normParams({ $a: 1, b: 2 }), { a: 1, b: 2 });

    storage._stmtCache.clear();
    for (let i = 0; i < 270; i++) {
      storage.query(`SELECT ${i} AS v`);
    }
    assert.equal(storage._stmtCache.size, 256);
    assert.equal(storage._stmtCache.has('SELECT 0 AS v'), false);
    assert.equal(storage._stmtCache.has('SELECT 269 AS v'), true);

    storage.close();
    assert.equal(storage._stmtCache.size, 0);
  });
});

describe('Layer 2: dashboard-services indexed filtering, N+1 elimination, and watermark memoization', () => {
  it('uses content_subtype, incremental icon timeline catchup, prevLocLRU, and watermark memo', async () => {
    const storage = new Storage();
    await storage.init(tmpDb);

    const loader = { services: new Map(), serviceOwners: new Map() };
    const ctx = {
      storage,
      serverState: { started: new Date().toISOString(), authUser: { id: 'usr_self' } },
    };
    registerDashboardServices(loader, ctx);

    const uid = 'usr_alpha';
    storage.upsertWorld({ worldId: 'wrld_old', name: 'Old World', imageUrl: 'https://api.vrchat.cloud/old.png' });
    storage.insertEvent({
      type: 'friend-location',
      userId: uid,
      displayName: 'Alpha',
      contentJson: { location: 'wrld_old:123', userIcon: 'https://api.vrchat.cloud/icon1.png' },
      worldId: 'wrld_old',
      worldName: '',
      createdAt: '2026-10-01T01:00:00.000Z',
    });
    storage.insertEvent({
      type: 'friend-location',
      userId: uid,
      displayName: 'Alpha',
      contentJson: { location: 'traveling:traveling' },
      worldId: '',
      worldName: '',
      createdAt: '2026-10-01T01:05:00.000Z',
    });
    storage.insertEvent({
      type: 'friend-location',
      userId: uid,
      displayName: 'Alpha',
      contentJson: { location: 'wrld_new:456' },
      worldId: 'wrld_new',
      worldName: 'New World',
      createdAt: '2026-10-01T01:10:00.000Z',
    });
    storage.insertEvent({
      type: 'friend-update',
      userId: uid,
      displayName: 'Alpha',
      contentJson: { type: 'bio', bio: 'hello' },
      worldId: '',
      worldName: '',
      createdAt: '2026-10-01T01:15:00.000Z',
    });
    storage.insertEvent({
      type: 'friend-update',
      userId: uid,
      displayName: 'Alpha',
      contentJson: { type: '' },
      worldId: '',
      worldName: '',
      createdAt: '2026-10-01T01:16:00.000Z',
    });

    const eventsSvc = loader.services.get('dashboard.events');
    const rangeSvc = loader.services.get('dashboard.eventsRange');
    const trackedSvc = loader.services.get('dashboard.trackedNonFriends');
    const trackedAddSvc = loader.services.get('dashboard.trackedAdd');
    const trackedMemoSvc = loader.services.get('dashboard.trackedMemo');
    const statsSvc = loader.services.get('dashboard.stats');

    const page1 = await eventsSvc({ limit: 50, offset: 0 });
    assert.equal(page1.total, 4);
    assert.equal(page1.events.length, 4);

    const newLocEv = page1.events.find((e) => e.worldId === 'wrld_new');
    assert.ok(newLocEv);
    assert.equal(newLocEv.previousWorldId, 'wrld_old');
    assert.equal(newLocEv.previousWorldName, 'Old World');
    assert.ok(newLocEv.userIcon.includes('icon1.png'));

    const bioRes = await eventsSvc({ limit: 50, offset: 0, updateTypes: ['bio'] });
    assert.equal(bioRes.total, 1);
    assert.equal(bioRes.events[0].updateType, 'bio');

    // Watermark memo hit on repeated calls without DB writes
    const page1Again = await eventsSvc({ limit: 50, offset: 0 });
    assert.strictEqual(page1Again, page1);
    const r1 = rangeSvc();
    const r2 = rangeSvc();
    assert.strictEqual(r2, r1);
    const s1 = statsSvc({ days: 7 });
    const s2 = statsSvc({ days: 7 });
    assert.strictEqual(s2, s1);

    // Insert a newer icon event: watermark invalidates hot cache and incremental catchup updates timeline
    storage.insertEvent({
      type: 'friend-update',
      userId: uid,
      displayName: 'Alpha',
      contentJson: { type: 'user_icon', userIcon: 'https://api.vrchat.cloud/icon2.png' },
      worldId: '',
      worldName: '',
      createdAt: '2026-10-01T01:20:00.000Z',
    });
    storage.insertEvent({
      type: 'friend-location',
      userId: uid,
      displayName: 'Alpha',
      contentJson: { location: 'wrld_third:789' },
      worldId: 'wrld_third',
      worldName: 'Third World',
      createdAt: '2026-10-01T01:25:00.000Z',
    });

    const page2 = await eventsSvc({ limit: 50, offset: 0 });
    assert.notStrictEqual(page2, page1);
    assert.equal(page2.total, 6);
    const thirdEv = page2.events.find((e) => e.worldId === 'wrld_third');
    assert.ok(thirdEv.userIcon.includes('icon2.png'));

    // trackedRev invalidation on trackedAdd / trackedMemo
    const t1 = trackedSvc({ limit: 50 });
    assert.equal(t1.tracked.length, 0);
    assert.strictEqual(trackedSvc({ limit: 50 }), t1);
    trackedAddSvc({ userId: 'usr_tracked_1', displayName: 'TrackedOne' });
    const t2 = trackedSvc({ limit: 50 });
    assert.equal(t2.tracked.length, 1);
    trackedMemoSvc({ userId: 'usr_tracked_1', memo: 'note-1' });
    const t3 = trackedSvc({ limit: 50 });
    assert.equal(t3.tracked[0].memo, 'note-1');

    storage.close();
  });

  it('backfills row-time avatars on deep pages earlier than the 400-event icon timeline window', async () => {
    const storage = new Storage();
    await storage.init(tmpDb);

    const loader = { services: new Map(), serviceOwners: new Map() };
    const ctx = {
      storage,
      serverState: { started: new Date().toISOString(), authUser: { id: 'usr_self' } },
    };
    registerDashboardServices(loader, ctx);

    const uid = 'usr_deep';
    const base = Date.parse('2026-09-01T00:00:00.000Z');
    for (let i = 0; i < 460; i++) {
      storage.insertEvent({
        type: 'friend-location',
        userId: uid,
        displayName: 'Deep',
        contentJson: i === 0
          ? { location: 'wrld_a:1', userIcon: 'https://api.vrchat.cloud/deep-old.png' }
          : { location: 'wrld_a:1' },
        worldId: 'wrld_a',
        worldName: 'A',
        createdAt: new Date(base + i * 60000).toISOString(),
      });
    }

    const eventsSvc = loader.services.get('dashboard.events');
    const page = await eventsSvc({ limit: 50, offset: 400 });
    assert.equal(page.events.length, 50);
    const filled = page.events.filter((e) => String(e.userIcon || '').includes('deep-old.png')).length;
    assert.equal(filled, 50, '深分页（早于 iconTimelineCache 的 400 条窗口）应回填该行当时的头像');

    storage.close();
  });
});

describe('Layer 3: HTTP Brotli/gzip, persistent SQLite SWR cache, and singleflight', () => {
  it('prefers Brotli for HTML, handles 304 ETag, and compresses JSON with gzip', () => {
    const bigHtml = '<html><body>' + 'hello world '.repeat(200) + '</body></html>';

    const rBr = makeMockRes({ 'accept-encoding': 'gzip, deflate, br' });
    sendHtml(rBr.res, bigHtml);
    const resBr = rBr.result();
    assert.equal(resBr.status, 200);
    assert.equal(resBr.headers['Content-Encoding'], 'br');
    assert.equal(resBr.headers['Vary'], 'Accept-Encoding');
    assert.equal(brotliDecompressSync(resBr.buf).toString('utf8'), bigHtml);

    const rGz = makeMockRes({ 'accept-encoding': 'gzip' });
    sendHtml(rGz.res, bigHtml);
    const resGz = rGz.result();
    assert.equal(resGz.status, 200);
    assert.equal(resGz.headers['Content-Encoding'], 'gzip');
    assert.equal(gunzipSync(resGz.buf).toString('utf8'), bigHtml);

    const r304 = makeMockRes({ 'if-none-match': resBr.headers.ETag });
    sendHtml(r304.res, bigHtml);
    const res304 = r304.result();
    assert.equal(res304.status, 304);
    assert.equal(res304.headers['Content-Encoding'], undefined);
    assert.equal(res304.headers['Vary'], 'Accept-Encoding');

    const bigJson = { items: Array.from({ length: 100 }, (_, i) => ({ id: i, text: 'sample-payload' })) };
    const rJson = makeMockRes({ 'accept-encoding': 'gzip' });
    sendJson(rJson.res, bigJson);
    const resJson = rJson.result();
    assert.equal(resJson.status, 200);
    assert.equal(resJson.headers['Content-Encoding'], 'gzip');
    assert.deepEqual(JSON.parse(gunzipSync(resJson.buf).toString('utf8')), bigJson);
  });

  it('persists cache entries in SQLite across restart and deduplicates via singleflight', async () => {
    const storage = new Storage();
    await storage.init(tmpDb);
    const dbApi = createSqliteTableApi(storage);

    // Safe no-op without api.db.table
    const plainState = createDashboardState();
    assert.strictEqual(attachPersistentCache(plainState, {}), plainState);

    const state1 = createDashboardState();
    attachPersistentCache(state1, { db: dbApi });
    setCached(state1, 'prints', { prints: [{ id: 'prnt_1' }] });
    persistSet(state1, 'weeklyReport:7d', { days: 7, summary: 'ok' });

    const state2 = createDashboardState();
    attachPersistentCache(state2, { db: dbApi });
    assert.deepEqual(getCached(state2, 'prints'), { prints: [{ id: 'prnt_1' }] });
    assert.deepEqual(persistGet(state2, 'weeklyReport:7d')?.data, { days: 7, summary: 'ok' });

    let sfCalls = 0;
    const [a, b, c] = await Promise.all([
      singleflight(state2, 'k1', async () => {
        sfCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return { n: sfCalls };
      }),
      singleflight(state2, 'k1', async () => { sfCalls += 1; return { n: sfCalls }; }),
      singleflight(state2, 'k1', async () => { sfCalls += 1; return { n: sfCalls }; }),
    ]);
    assert.equal(sfCalls, 1);
    assert.deepEqual(a, { n: 1 });
    assert.deepEqual(b, { n: 1 });
    assert.deepEqual(c, { n: 1 });

    // Stale helper returns expired entry while getCached returns null
    setCached(state2, 'gallery', { images: [{ id: 'file_old' }] }, Date.now() - CACHE_TTLS.gallery - 1000);
    assert.equal(getCached(state2, 'gallery'), null);
    assert.deepEqual(getStale(state2, 'gallery'), { images: [{ id: 'file_old' }] });

    storage.close();
  });

  it('serves prints/gallery with zero upstream calls on fresh hit, 1 SWR refresh on stale, and singleflight on cold', async () => {
    let printsCalls = 0;
    let galleryCalls = 0;
    let weeklyCalls = 0;
    let coPlayCalls = 0;
    let favGroupsCalls = 0;
    let moderationCalls = 0;
    let myGroupsCalls = 0;

    const storage = new Storage();
    await storage.init(tmpDbRoutes);
    const dbApi = createSqliteTableApi(storage);

    const { api, routes } = createMockApi({
      db: dbApi,
      toolsCall: async (name, args) => {
        await new Promise((r) => setTimeout(r, 15));
        if (name === 'get_prints') { printsCalls += 1; return { prints: [{ id: `prnt_${printsCalls}` }] }; }
        if (name === 'get_gallery_images') { galleryCalls += 1; return { images: [{ id: `file_${galleryCalls}` }] }; }
        if (name === 'get_weekly_report') { weeklyCalls += 1; return { days: args.days, seq: weeklyCalls }; }
        if (name === 'get_recent_cooplay') { coPlayCalls += 1; return { days: args.days, companions: [{ n: coPlayCalls }] }; }
        if (name === 'get_my_favorite_groups') { favGroupsCalls += 1; return { groups: [{ n: favGroupsCalls }] }; }
        if (name === 'get_user_groups') { myGroupsCalls += 1; return { groups: [{ id: 'grp_1' }] }; }
        return {};
      },
      vrchatFetch: async (p) => {
        await new Promise((r) => setTimeout(r, 10));
        if (p.startsWith('/auth/user/playermoderations') || p === '/auth/user/blocked' || p === '/auth/user/muted') {
          moderationCalls += 1;
          return [];
        }
        return [];
      },
    });

    const dispose = registerDashboard(api);
    const printsHandler = routes.get('GET /api/dashboard/prints');
    const galleryHandler = routes.get('GET /api/dashboard/gallery');
    const weeklyHandler = routes.get('GET /api/dashboard/weekly-report');
    const coPlayHandler = routes.get('GET /api/dashboard/co-play');
    const favHandler = routes.get('GET /api/dashboard/favorites');
    const modHandler = routes.get('GET /api/dashboard/moderation');
    const myGroupsHandler = routes.get('GET /api/dashboard/my-groups');

    // Cold concurrent requests to /prints -> singleflight deduplicates to 1 upstream call
    const p1 = makeMockRes();
    const p2 = makeMockRes();
    await Promise.all([
      printsHandler({ url: '/api/dashboard/prints' }, p1.res),
      printsHandler({ url: '/api/dashboard/prints' }, p2.res),
    ]);
    const p1Body = p1.result().buf.toString('utf8');
    assert.equal(printsCalls, 1);
    assert.deepEqual(JSON.parse(p1Body), { prints: [{ id: 'prnt_1' }] });

    // Fresh hit -> ZERO upstream calls
    const p3 = makeMockRes();
    await printsHandler({ url: '/api/dashboard/prints' }, p3.res);
    assert.equal(printsCalls, 1);

    // Cold concurrent /gallery, then fresh hit -> 1 upstream call total
    const g1 = makeMockRes();
    const g2 = makeMockRes();
    await Promise.all([
      galleryHandler({ url: '/api/dashboard/gallery' }, g1.res),
      galleryHandler({ url: '/api/dashboard/gallery' }, g2.res),
    ]);
    assert.equal(galleryCalls, 1);
    const g3 = makeMockRes();
    await galleryHandler({ url: '/api/dashboard/gallery' }, g3.res);
    assert.equal(galleryCalls, 1);

    // Parameterized weekly-report & co-play singleflight + fresh hit
    const w1 = makeMockRes();
    const w2 = makeMockRes();
    await Promise.all([
      weeklyHandler({ url: '/api/dashboard/weekly-report?days=7' }, w1.res),
      weeklyHandler({ url: '/api/dashboard/weekly-report?days=7' }, w2.res),
    ]);
    assert.equal(weeklyCalls, 1);
    const w3 = makeMockRes();
    await weeklyHandler({ url: '/api/dashboard/weekly-report?days=7' }, w3.res);
    assert.equal(weeklyCalls, 1);

    const c1 = makeMockRes();
    const c2 = makeMockRes();
    await Promise.all([
      coPlayHandler({ url: '/api/dashboard/co-play?days=7&limit=30' }, c1.res),
      coPlayHandler({ url: '/api/dashboard/co-play?days=7&limit=30' }, c2.res),
    ]);
    assert.equal(coPlayCalls, 1);

    // Favorites groups, moderation, my-groups singleflight + fresh hit
    await Promise.all([
      favHandler({ url: '/api/dashboard/favorites?type=groups' }, makeMockRes().res),
      favHandler({ url: '/api/dashboard/favorites?type=groups' }, makeMockRes().res),
    ]);
    assert.equal(favGroupsCalls, 1);

    await Promise.all([
      modHandler({ url: '/api/dashboard/moderation' }, makeMockRes().res),
      modHandler({ url: '/api/dashboard/moderation' }, makeMockRes().res),
    ]);
    assert.equal(moderationCalls, 2); // 1 block + 1 mute for singleflighted refresh

    await Promise.all([
      myGroupsHandler({ url: '/api/dashboard/my-groups' }, makeMockRes().res),
      myGroupsHandler({ url: '/api/dashboard/my-groups' }, makeMockRes().res),
    ]);
    assert.equal(myGroupsCalls, 1);

    // Stale SWR test on standalone routes with pre-expired state
    const staleState = createDashboardState();
    setCached(staleState, 'favoriteGroups', { groups: [{ id: 'stale_grp' }] }, Date.now() - CACHE_TTLS.favoriteGroups - 5000);
    let bgCalls = 0;
    const swrMock = createMockApi({
      toolsCall: async (name) => {
        if (name === 'get_my_favorite_groups') {
          bgCalls += 1;
          await new Promise((r) => setTimeout(r, 15));
          return { groups: [{ id: 'fresh_grp' }] };
        }
        return {};
      },
    });
    registerFavoriteRoutes(swrMock.api, staleState);
    registerAvatarRoutes(swrMock.api, staleState);
    registerSocialRoutes(swrMock.api, staleState);
    const swrFavHandler = swrMock.routes.get('GET /api/dashboard/favorites');
    const swr1 = makeMockRes();
    const swr2 = makeMockRes();
    await Promise.all([
      swrFavHandler({ url: '/api/dashboard/favorites?type=groups' }, swr1.res),
      swrFavHandler({ url: '/api/dashboard/favorites?type=groups' }, swr2.res),
    ]);
    assert.deepEqual(JSON.parse(swr1.result().buf.toString('utf8')), { groups: [{ id: 'stale_grp' }] });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(bgCalls, 1);
    assert.deepEqual(getCached(staleState, 'favoriteGroups'), { groups: [{ id: 'fresh_grp' }] });

    dispose();
    storage.close();
  });
});
