import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(__dirname, '..');

const { Storage } = await import(pathToFileURL(path.join(REPO, 'core', 'storage.js')).href);
const { readJsonBody, sendHtml, sendJson } = await import(
  pathToFileURL(path.join(REPO, 'plugins/official/web-dashboard/server/http.js')).href
);
const {
  CACHE_TTLS,
  attachPersistentCache,
  createDashboardState,
  invalidateCachePrefix,
  isCacheablePayload,
  persistGet,
  persistSet,
  setCached,
  singleflight,
} = await import(pathToFileURL(path.join(REPO, 'plugins/official/web-dashboard/server/state.js')).href);
const {
  IMAGE_PROXY_LIMITS,
  registerImageProxyRoutes,
  resetImageProxyState,
} = await import(pathToFileURL(path.join(REPO, 'plugins/official/web-dashboard/server/routes/image-proxy.js')).href);
const { registerFavoriteRoutes } = await import(
  pathToFileURL(path.join(REPO, 'plugins/official/web-dashboard/server/routes/favorites.js')).href
);
const { registerAvatarRoutes, loadMe } = await import(
  pathToFileURL(path.join(REPO, 'plugins/official/web-dashboard/server/routes/avatars.js')).href
);
const { registerSocialRoutes } = await import(
  pathToFileURL(path.join(REPO, 'plugins/official/web-dashboard/server/routes/social.js')).href
);
const registerDashboard = (await import(
  pathToFileURL(path.join(REPO, 'plugins/official/web-dashboard/index.js')).href
)).default;
const registerGroups = (await import(
  pathToFileURL(path.join(REPO, 'plugins/official/groups/index.js')).href
)).default;
const registerMedia = (await import(
  pathToFileURL(path.join(REPO, 'plugins/official/media/index.js')).href
)).default;

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

function makeRes(reqHeaders = {}) {
  let status = 200;
  let headers = {};
  const chunks = [];
  const res = new EventEmitter();
  res.req = { headers: reqHeaders };
  res.destroyed = false;
  res.writableEnded = false;
  res.writeHead = (s, h = {}) => { status = s; headers = h; };
  res.write = (c) => { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); };
  res.end = (c) => {
    if (c !== undefined) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
    res.writableEnded = true;
  };
  return {
    res,
    out: () => ({ status, headers, buf: Buffer.concat(chunks), text: Buffer.concat(chunks).toString('utf8') }),
  };
}

function makeReq(url, bodyObj) {
  if (bodyObj !== undefined) {
    const buf = Buffer.isBuffer(bodyObj) ? bodyObj : Buffer.from(JSON.stringify(bodyObj));
    const req = Readable.from([buf]);
    req.url = url;
    return req;
  }
  const req = new EventEmitter();
  req.url = url;
  req.destroyed = false;
  req.destroy = () => { req.destroyed = true; };
  return req;
}

function createTableApi(storage) {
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

function createMockApi({ db, toolsCall, vrchatFetch, consume, logs, extFailures } = {}) {
  const routes = new Map();
  const tools = new Map();
  const bus = { subscribe: () => () => {}, count: () => 0 };
  return {
    routes,
    tools,
    api: {
      log(msg) { if (logs) logs.push(String(msg)); },
      health() {},
      db,
      extLog: {
        failure(service, op, err) { if (extFailures) extFailures.push({ service, op, err: String(err?.message || err) }); },
        fallback() {},
        success() {},
      },
      registerTool(def) { tools.set(def.name, def); },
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

describe('audit web-dashboard server/http.js', () => {
  it('readJsonBody decodes split multi-byte UTF-8 chunks cleanly', async () => {
    const payload = Buffer.from(JSON.stringify({ msg: '你好世界🎉' }), 'utf8');
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = () => { req.destroyed = true; };
    const promise = readJsonBody(req);
    for (let i = 0; i < payload.length; i += 2) {
      req.emit('data', payload.subarray(i, i + 2));
    }
    req.emit('end');
    assert.deepEqual(await promise, { msg: '你好世界🎉' });
  });

  it('readJsonBody rejects immediately on tooLarge even without end/close, and accepts { maxBytes } option', async () => {
    const req = new EventEmitter();
    req.destroyed = false;
    let destroyCalled = false;
    req.destroy = () => { destroyCalled = true; req.destroyed = true; };
    const p = readJsonBody(req, 10);
    req.emit('data', Buffer.alloc(11, 0x61));
    await assert.rejects(p, /上限/);
    assert.equal(destroyCalled, true);

    const reqClose = new EventEmitter();
    reqClose.destroyed = false;
    const pClose = readJsonBody(reqClose);
    reqClose.emit('close');
    await assert.rejects(pClose, /关闭/);

    const bigStr = JSON.stringify({ data: 'x'.repeat(1_200_000) });
    const reqOpt = makeReq('/upload', Buffer.from(bigStr));
    const parsed = await readJsonBody(reqOpt, { maxBytes: 22 * 1024 * 1024 });
    assert.equal(parsed.data.length, 1_200_000);
  });

  it('sendHtml respects numeric q weights, whitespace around =, and wildcard *', () => {
    const bigHtml = '<html><body>' + 'a'.repeat(4096) + '</body></html>';

    const gzPref = makeRes({ 'accept-encoding': 'gzip;q=1.0, br;q=0.1' });
    sendHtml(gzPref.res, bigHtml);
    assert.equal(gzPref.out().headers['Content-Encoding'], 'gzip');
    assert.equal(gunzipSync(gzPref.out().buf).toString('utf8'), bigHtml);

    const brZero = makeRes({ 'accept-encoding': 'br;q = 0, gzip' });
    sendHtml(brZero.res, bigHtml);
    assert.equal(brZero.out().headers['Content-Encoding'], 'gzip');

    const wild = makeRes({ 'accept-encoding': 'br;q=0, *;q=0.8' });
    sendHtml(wild.res, bigHtml);
    assert.equal(wild.out().headers['Content-Encoding'], 'gzip');

    const wildAll = makeRes({ 'accept-encoding': '*' });
    sendHtml(wildAll.res, bigHtml);
    assert.equal(wildAll.out().headers['Content-Encoding'], 'br');
    assert.equal(brotliDecompressSync(wildAll.out().buf).toString('utf8'), bigHtml);

    const none = makeRes({ 'accept-encoding': 'br;q=0, gzip;q=0.0' });
    sendHtml(none.res, bigHtml);
    assert.equal(none.out().headers['Content-Encoding'], undefined);
    assert.equal(none.out().headers.Vary, 'Accept-Encoding');
  });

  it('sendJson sets Vary: Accept-Encoding on both gzip and identity responses', () => {
    const small = makeRes({ 'accept-encoding': 'gzip' });
    sendJson(small.res, { ok: true });
    assert.equal(small.out().headers['Content-Encoding'], undefined);
    assert.equal(small.out().headers.Vary, 'Accept-Encoding');

    const big = makeRes({ 'accept-encoding': 'gzip' });
    sendJson(big.res, { items: 'z'.repeat(2048) });
    assert.equal(big.out().headers['Content-Encoding'], 'gzip');
    assert.equal(big.out().headers.Vary, 'Accept-Encoding');

    const identity = makeRes({ 'accept-encoding': 'identity' });
    sendJson(identity.res, { items: 'z'.repeat(2048) });
    assert.equal(identity.out().headers['Content-Encoding'], undefined);
    assert.equal(identity.out().headers.Vary, 'Accept-Encoding');
  });
});

describe('audit web-dashboard server/state.js', () => {
  let tmpDir;
  let storage;

  beforeEach(async () => {
    tmpDir = mkdtempSync(path.join(tmpdir(), 'vrc-audit-state-'));
    storage = new Storage();
    await storage.init(path.join(tmpDir, 'test.sqlite3'));
  });

  afterEach(() => {
    storage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('prunes corrupt JSON rows with logging and caps table size at 200', () => {
    const logs = [];
    const db = createTableApi(storage);
    const tbl = db.table('cache');
    tbl.exec('CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at INTEGER NOT NULL)');
    tbl.run('INSERT INTO cache (key, payload, updated_at) VALUES ($k, $p, $t)', { $k: 'corrupt_1', $p: '{bad json', $t: 999999 });
    for (let i = 0; i < 230; i++) {
      tbl.run('INSERT INTO cache (key, payload, updated_at) VALUES ($k, $p, $t)', {
        $k: `k_${i}`,
        $p: JSON.stringify({ i }),
        $t: 1000 + i,
      });
    }

    const state = createDashboardState();
    attachPersistentCache(state, { db, log: (m) => logs.push(m) });

    assert.equal(tbl.get('SELECT COUNT(*) AS n FROM cache').n, 200);
    assert.equal(tbl.get("SELECT key FROM cache WHERE key = 'corrupt_1'"), undefined);
    assert.equal(persistGet(state, 'k_0'), null);
    assert.deepEqual(persistGet(state, 'k_229')?.data, { i: 229 });
    assert.ok(logs.some((m) => m.includes('corrupt_1')));

    // Trigger periodic prune by writing past threshold (250): 51 new distinct keys prune 251 -> 200
    for (let i = 230; i <= 280; i++) {
      persistSet(state, `k_${i}`, { i }, 1000 + i);
    }
    assert.equal(tbl.get('SELECT COUNT(*) AS n FROM cache').n, 200);
    assert.deepEqual(persistGet(state, 'k_280')?.data, { i: 280 });
  });

  it('isCacheablePayload rejects null/undefined/error/ok:false and singleflight times out cleanly', async () => {
    assert.equal(isCacheablePayload(null), false);
    assert.equal(isCacheablePayload(undefined), false);
    assert.equal(isCacheablePayload({ error: 'boom' }), false);
    assert.equal(isCacheablePayload({ ok: false, message: 'fail' }), false);
    assert.equal(isCacheablePayload({ ok: true, data: [] }), true);
    assert.equal(isCacheablePayload({ worlds: [] }), true);

    const state = createDashboardState();
    await assert.rejects(
      singleflight(state, 'hang', () => new Promise(() => {}), 30),
      /timeout/
    );
    assert.equal(state._inflight.has('hang'), false);
    const recovered = await singleflight(state, 'hang', async () => 'ok', 1000);
    assert.equal(recovered, 'ok');

    persistSet(state, 'prints:10', { prints: [1] });
    persistSet(state, 'prints:50', { prints: [2] });
    persistSet(state, 'other:10', { v: 3 });
    invalidateCachePrefix(state, 'prints');
    assert.equal(persistGet(state, 'prints:10'), null);
    assert.equal(persistGet(state, 'prints:50'), null);
    assert.deepEqual(persistGet(state, 'other:10')?.data, { v: 3 });
  });
});

describe('audit web-dashboard image-proxy security & resilience', () => {
  let origFetch;
  let origDir;
  let origDbPath;
  let tmpDir;

  beforeEach(() => {
    origFetch = globalThis.fetch;
    origDir = process.env.VRC_MONITOR_DIR;
    origDbPath = process.env.VRC_MONITOR_DB_PATH;
    tmpDir = mkdtempSync(path.join(tmpdir(), 'vrc-audit-img-'));
    process.env.VRC_MONITOR_DIR = tmpDir;
    delete process.env.VRC_MONITOR_DB_PATH;
    resetImageProxyState();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origDir === undefined) delete process.env.VRC_MONITOR_DIR;
    else process.env.VRC_MONITOR_DIR = origDir;
    if (origDbPath === undefined) delete process.env.VRC_MONITOR_DB_PATH;
    else process.env.VRC_MONITOR_DB_PATH = origDbPath;
    resetImageProxyState();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects non-https protocols and sets nosniff', async () => {
    const { api, routes } = createMockApi();
    registerImageProxyRoutes(api);
    const handler = routes.get('GET /api/dashboard/image-proxy');

    for (const bad of ['http://files.vrchat.cloud/a.png', 'file:///etc/passwd']) {
      const r = makeRes();
      await handler({ url: `/api/dashboard/image-proxy?url=${encodeURIComponent(bad)}`, destroyed: false, on() {}, off() {} }, r.res);
      assert.equal(r.out().status, 403);
      assert.equal(r.out().headers['X-Content-Type-Options'], 'nosniff');
    }
  });

  it('uses redirect: manual and blocks redirects to disallowed hosts or non-https', async () => {
    const extFailures = [];
    const { api, routes } = createMockApi({ extFailures });
    registerImageProxyRoutes(api);
    const handler = routes.get('GET /api/dashboard/image-proxy');

    const seenOpts = [];
    globalThis.fetch = async (u, opts) => {
      seenOpts.push({ u, redirect: opts.redirect, accept: opts.headers?.Accept || '' });
      return {
        ok: false,
        status: 302,
        headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://evil.example.com/pwn.png' : null) },
      };
    };

    const r = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent('https://files.vrchat.cloud/redir.png')}`,
      destroyed: false,
      on() {},
      off() {},
    }, r.res);
    assert.equal(seenOpts.length, 1);
    assert.equal(seenOpts[0].redirect, 'manual');
    assert.ok(!seenOpts[0].accept.includes('image/avif'), 'Accept must not request disallowed image/avif');
    assert.ok(!seenOpts[0].accept.includes('image/apng'), 'Accept must not request disallowed image/apng');
    assert.equal(r.out().status, 403);
    assert.equal(r.out().headers['X-Content-Type-Options'], 'nosniff');
    assert.ok(extFailures.some((e) => e.op === 'redirect-blocked'));

    // Verify valid allowlisted redirect chain (<=3 hops succeeds, >3 hops fails with no-store SVG)
    let hops = 0;
    globalThis.fetch = async (u) => {
      if (u.includes('ok-hop-0')) {
        hops++;
        return {
          ok: false,
          status: 302,
          headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://api.vrchat.cloud/ok-hop-1.png' : null) },
        };
      }
      if (u.includes('ok-hop-1')) {
        hops++;
        return {
          ok: true,
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'image/png' : null) },
          arrayBuffer: async () => PNG_BYTES,
        };
      }
      return {
        ok: false,
        status: 302,
        headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://api.vrchat.cloud/loop.png?n=' + Math.random() : null) },
      };
    };
    const hopOk = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent('https://files.vrchat.cloud/ok-hop-0.png')}`,
      destroyed: false,
      on() {},
      off() {},
    }, hopOk.res);
    assert.equal(hops, 2);
    assert.equal(hopOk.out().headers['Content-Type'], 'image/png');
    assert.equal(hopOk.out().headers['X-Content-Type-Options'], 'nosniff');

    const hopLoop = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent('https://files.vrchat.cloud/loop-start.png')}`,
      destroyed: false,
      on() {},
      off() {},
    }, hopLoop.res);
    assert.equal(hopLoop.out().headers['Content-Type'], 'image/svg+xml');
    assert.equal(hopLoop.out().headers['Cache-Control'], 'no-store');
    assert.ok(extFailures.some((e) => e.op === 'upstream-transient' && e.err.includes('too many redirects')));
  });

  it('rejects disallowed Content-Type (html/svg) and oversized body, serving safe SVG with nosniff', async () => {
    const extFailures = [];
    const { api, routes } = createMockApi({ extFailures });
    registerImageProxyRoutes(api);
    const handler = routes.get('GET /api/dashboard/image-proxy');

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
      arrayBuffer: async () => Buffer.from('<script>alert(1)</script>'),
    });
    const htmlRes = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent('https://files.vrchat.cloud/xss.png')}`,
      destroyed: false,
      on() {},
      off() {},
    }, htmlRes.res);
    assert.equal(htmlRes.out().headers['Content-Type'], 'image/svg+xml');
    assert.equal(htmlRes.out().headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(htmlRes.out().headers['Cache-Control'], 'no-store');
    assert.ok(!htmlRes.out().text.includes('<script>'));

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: {
        get: (k) => {
          const lk = k.toLowerCase();
          if (lk === 'content-type') return 'image/png';
          if (lk === 'content-length') return String(IMAGE_PROXY_LIMITS.MAX_RESPONSE_BYTES + 1);
          return null;
        },
      },
      arrayBuffer: async () => Buffer.alloc(16),
    });
    const bigRes = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent('https://files.vrchat.cloud/huge.png')}`,
      destroyed: false,
      on() {},
      off() {},
    }, bigRes.res);
    assert.equal(bigRes.out().headers['Content-Type'], 'image/svg+xml');
    assert.equal(bigRes.out().headers['Cache-Control'], 'no-store');
    assert.ok(extFailures.some((e) => e.op === 'response-too-large'));
  });

  it('uses 60s neg-cache only for 404/410, 5s no-store for 429/5xx, and writes cache under VRC_MONITOR_DIR', async () => {
    const extFailures = [];
    const { api, routes } = createMockApi({ extFailures });
    registerImageProxyRoutes(api);
    const handler = routes.get('GET /api/dashboard/image-proxy');

    globalThis.fetch = async (u) => {
      if (u.includes('missing404')) return { ok: false, status: 404, headers: { get: () => null } };
      if (u.includes('limit429')) return { ok: false, status: 429, headers: { get: () => null } };
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => PNG_BYTES,
      };
    };

    const r404 = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent('https://files.vrchat.cloud/missing404.png')}`,
      destroyed: false,
      on() {},
      off() {},
    }, r404.res);
    assert.equal(r404.out().headers['Cache-Control'], 'public, max-age=60');
    assert.equal(r404.out().headers['X-Content-Type-Options'], 'nosniff');

    const r429 = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent('https://files.vrchat.cloud/limit429.png')}`,
      destroyed: false,
      on() {},
      off() {},
    }, r429.res);
    assert.equal(r429.out().headers['Cache-Control'], 'no-store');
    assert.equal(r429.out().headers['X-Content-Type-Options'], 'nosniff');

    const rOk = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent('https://files.vrchat.cloud/valid.png')}`,
      destroyed: false,
      on() {},
      off() {},
    }, rOk.res);
    assert.equal(rOk.out().status, 200);
    assert.equal(rOk.out().headers['Content-Type'], 'image/png');
    assert.equal(rOk.out().headers['X-Content-Type-Options'], 'nosniff');
    const cacheDir = path.join(tmpDir, 'data', 'img-cache');
    assert.ok(existsSync(cacheDir));
    assert.ok(readdirSync(cacheDir).some((f) => f.endsWith('.png')));
    assert.ok(!existsSync(path.join(tmpDir, 'img-cache')));
    assert.ok(extFailures.length >= 2);
  });
});

describe('audit web-dashboard routes (caching, invalidation, enrichment, encoding)', () => {
  it('keys favorites/avatars/prints/gallery by limit, skips caching errors, and enriches favorite friends', async () => {
    const logs = [];
    const worldCalls = [];
    const printCalls = [];
    const galleryCalls = [];
    const avatarCalls = [];
    let failWorlds = false;
    let meCalls = 0;
    let meShouldFail = false;

    const { api, routes } = createMockApi({
      logs,
      toolsCall: async (name, args) => {
        if (name === 'get_my_favorite_worlds') {
          worldCalls.push(args.limit);
          if (failWorlds) return { ok: false, error: 'rate limited' };
          return { worlds: [{ worldId: `wrld_${args.limit}` }] };
        }
        if (name === 'get_prints') {
          printCalls.push(args.limit);
          return { prints: [{ id: `prnt_${args.limit}` }] };
        }
        if (name === 'get_gallery_images') {
          galleryCalls.push(args.limit);
          return { images: [{ id: `file_${args.limit}` }] };
        }
        if (name === 'rate_world' || name === 'mark_world_visited') {
          return { ok: true };
        }
        if (name === 'recommend_worlds') {
          return { recommended: [{ id: 'wrld_rec' }] };
        }
        return {};
      },
      vrchatFetch: async (p) => {
        if (p === '/auth/user') {
          meCalls++;
          if (meShouldFail) throw new Error('auth down');
          return { id: 'usr_me', location: 'offline' };
        }
        if (p === '/favorites?type=friend') {
          return [{ favoriteId: 'usr_f1', note: 'bestie', tags: ['group_friends1'] }];
        }
        if (p.startsWith('/avatars?userId=')) {
          const m = p.match(/n=(\d+)/);
          const n = m ? Number(m[1]) : 0;
          avatarCalls.push(n);
          return [{ id: `avtr_${n}`, name: `Avatar ${n}` }];
        }
        if (p.startsWith('/avatars/favorites')) return [];
        if (p.startsWith('/avatars/') && p.endsWith('/select')) return { id: 'usr_me' };
        return [];
      },
      consume: async (name) => {
        if (name === 'dashboard.friends') {
          return [{
            userId: 'usr_f1',
            displayName: 'Alice',
            avatarUrl: '/api/dashboard/image-proxy?url=test',
            isOnline: 1,
            status: 'active',
            statusDescription: 'chilling',
            trustLevel: 'trusted',
            platform: 'standalonewindows',
          }];
        }
        return {};
      },
    });

    const dispose = registerDashboard(api);

    // Limit-keyed favoriteWorlds + non-caching of { ok: false }
    const favHandler = routes.get('GET /api/dashboard/favorites');
    const fw10 = makeRes();
    await favHandler(makeReq('/api/dashboard/favorites?type=worlds&limit=10'), fw10.res);
    const fw50 = makeRes();
    await favHandler(makeReq('/api/dashboard/favorites?type=worlds&limit=50'), fw50.res);
    assert.deepEqual(worldCalls, [10, 50]);
    assert.equal(JSON.parse(fw10.out().text).worlds[0].worldId, 'wrld_10');
    assert.equal(JSON.parse(fw50.out().text).worlds[0].worldId, 'wrld_50');

    failWorlds = true;
    const fwErr = makeRes();
    await favHandler(makeReq('/api/dashboard/favorites?type=worlds&limit=20'), fwErr.res);
    assert.ok(JSON.parse(fwErr.out().text).error);
    failWorlds = false;
    const fwRetry = makeRes();
    await favHandler(makeReq('/api/dashboard/favorites?type=worlds&limit=20'), fwRetry.res);
    assert.equal(JSON.parse(fwRetry.out().text).worlds[0].worldId, 'wrld_20');

    // Enriched favorite friends
    const ff = makeRes();
    await favHandler(makeReq('/api/dashboard/favorites?type=friends'), ff.res);
    const ffItem = JSON.parse(ff.out().text).favorites[0];
    assert.equal(ffItem.userId, 'usr_f1');
    assert.equal(ffItem.name, 'Alice');
    assert.equal(ffItem.isOnline, true);
    assert.equal(ffItem.status, 'active');
    assert.equal(ffItem.statusDescription, 'chilling');
    assert.equal(ffItem.trustLevel, 'trusted');
    assert.equal(ffItem.platform, 'standalonewindows');
    assert.equal(ffItem.avatarUrl, '/api/dashboard/image-proxy?url=test');

    // Limit-keyed prints & gallery
    const printsHandler = routes.get('GET /api/dashboard/prints');
    await printsHandler(makeReq('/api/dashboard/prints?limit=10'), makeRes().res);
    await printsHandler(makeReq('/api/dashboard/prints?limit=50'), makeRes().res);
    assert.deepEqual(printCalls, [10, 50]);

    const galleryHandler = routes.get('GET /api/dashboard/gallery');
    await galleryHandler(makeReq('/api/dashboard/gallery?limit=10'), makeRes().res);
    await galleryHandler(makeReq('/api/dashboard/gallery?limit=50'), makeRes().res);
    assert.deepEqual(galleryCalls, [10, 50]);

    // Limit-keyed avatars + avatar/select clears avatars cache & meCache
    const avatarsHandler = routes.get('GET /api/dashboard/avatars');
    await avatarsHandler(makeReq('/api/dashboard/avatars?limit=10'), makeRes().res);
    await avatarsHandler(makeReq('/api/dashboard/avatars?limit=50'), makeRes().res);
    assert.deepEqual(avatarCalls, [10, 50]);

    const beforeMe = meCalls;
    await loadMe(api);
    assert.equal(meCalls, beforeMe, 'meCache should be warm');
    const selectHandler = routes.get('POST /api/dashboard/avatar/select');
    await selectHandler(makeReq('/api/dashboard/avatar/select', { avatarId: 'avtr_123' }), makeRes().res);
    await loadMe(api);
    assert.equal(meCalls, beforeMe + 1, 'avatar/select must clear meCache');
    await avatarsHandler(makeReq('/api/dashboard/avatars?limit=10'), makeRes().res);
    assert.deepEqual(avatarCalls, [10, 50, 10], 'avatar/select must invalidate avatars:* cache');

    // player-list must NOT cache when /auth/user returns null
    meShouldFail = true;
    const plHandler = routes.get('GET /api/dashboard/player-list');
    const pl1 = makeRes();
    await plHandler(makeReq('/api/dashboard/player-list'), pl1.res);
    assert.ok(JSON.parse(pl1.out().text).error);
    meShouldFail = false;
    const pl2 = makeRes();
    await plHandler(makeReq('/api/dashboard/player-list'), pl2.res);
    assert.equal(JSON.parse(pl2.out().text).error, undefined);

    // recommend:* invalidated on world/rate
    const recHandler = routes.get('GET /api/dashboard/recommend-worlds');
    let recCalls = 0;
    const origToolsCall = api.tools.call;
    api.tools.call = async (name, args) => {
      if (name === 'recommend_worlds') { recCalls++; return { recommended: [{ n: recCalls }] }; }
      return origToolsCall(name, args);
    };
    await recHandler(makeReq('/api/dashboard/recommend-worlds?theme=sleep'), makeRes().res);
    await recHandler(makeReq('/api/dashboard/recommend-worlds?theme=sleep'), makeRes().res);
    assert.equal(recCalls, 1);
    await routes.get('POST /api/dashboard/world/rate')(
      makeReq('/api/dashboard/world/rate', { worldId: 'wrld_1', rating: 1 }),
      makeRes().res
    );
    await recHandler(makeReq('/api/dashboard/recommend-worlds?theme=sleep'), makeRes().res);
    assert.equal(recCalls, 2);

    // gallery/upload accepts >1MB JSON payload (up to 22MB cap)
    const uploadBase64 = Buffer.alloc(900_000, 0x42).toString('base64'); // ~1.2MB JSON
    const galUpRes = makeRes();
    await routes.get('POST /api/dashboard/gallery/upload')(
      makeReq('/api/dashboard/gallery/upload', { data: `data:image/png;base64,${uploadBase64}` }),
      galUpRes.res
    );
    assert.equal(JSON.parse(galUpRes.out().text).error, undefined);

    dispose();
  });

  it('social invite-response sends plain object (single JSON encoding), encodes IDs, and invalidates notification caches', async () => {
    const fetchCalls = [];
    let notifFetchCount = 0;
    const { api, routes } = createMockApi({
      vrchatFetch: async (p, opts) => {
        fetchCalls.push({ p, opts });
        if (p === '/auth/user/notifications?n=50') {
          notifFetchCount++;
          return [{ id: 'not_1', hidden: false, seen: false }];
        }
        return { id: 'ok' };
      },
      toolsCall: async (name) => {
        if (name === 'get_notifications') return { notifications: [{ id: 'not_1' }] };
        if (name === 'see_notification') return { ok: true };
        if (name === 'accept_friend_request') return { ok: true };
        return {};
      },
      consume: async () => [],
    });

    const state = createDashboardState();
    registerSocialRoutes(api, state);
    registerAvatarRoutes(api, state);

    // Warm both notifications and notifCountCache
    const notifHandler = routes.get('GET /api/dashboard/notifications');
    const countHandler = routes.get('GET /api/dashboard/notifications/count');
    await notifHandler(makeReq('/api/dashboard/notifications'), makeRes().res);
    await countHandler(makeReq('/api/dashboard/notifications/count'), makeRes().res);
    assert.equal(notifFetchCount, 1);
    assert.ok(state.notifications.data);

    // invite-response must pass plain object, not JSON string
    const inviteRes = makeRes();
    await routes.get('POST /api/dashboard/notifications/invite-response')(
      makeReq('/api/dashboard/notifications/invite-response', { notificationId: 'not/a b', accept: true }),
      inviteRes.res
    );
    const invCall = fetchCalls.find((c) => c.p.startsWith('/invite/'));
    assert.equal(invCall.p, '/invite/not%2Fa%20b/response');
    assert.deepEqual(invCall.opts.body, { responseSlot: 0 });
    assert.equal(typeof invCall.opts.body, 'object');
    assert.equal(state.notifications.data, null);

    // Re-warm and verify see invalidates
    await countHandler(makeReq('/api/dashboard/notifications/count'), makeRes().res);
    assert.equal(notifFetchCount, 2);
    await routes.get('POST /api/dashboard/notifications/see')(
      makeReq('/api/dashboard/notifications/see', { notificationId: 'not_1' }),
      makeRes().res
    );
    await countHandler(makeReq('/api/dashboard/notifications/count'), makeRes().res);
    assert.equal(notifFetchCount, 3);

    // user and avatar routes encode path IDs
    await routes.get('GET /api/dashboard/user')(makeReq('/api/dashboard/user?userId=usr_a%2Fb'), makeRes().res);
    assert.ok(fetchCalls.some((c) => c.p === '/users/usr_a%2Fb'));

    await routes.get('GET /api/dashboard/avatar')(makeReq('/api/dashboard/avatar?avatarId=avtr_x%2Fy'), makeRes().res);
    assert.ok(fetchCalls.some((c) => c.p === '/avatars/avtr_x%2Fy'));
  });

  it('groups and media plugins encode VRChat path IDs with encodeURIComponent', async () => {
    const groupPaths = [];
    const gMock = createMockApi({
      vrchatFetch: async (p) => {
        groupPaths.push(p);
        return p.includes('/users/') ? [] : { id: 'grp_1' };
      },
    });
    registerGroups(gMock.api);
    await gMock.tools.get('get_group_info').handler({ groupId: 'grp_a/b', includeAnnouncement: false });
    await gMock.tools.get('get_user_groups').handler({ userId: 'usr_a/b', withDetails: false });
    assert.deepEqual(groupPaths, ['/groups/grp_a%2Fb', '/users/usr_a%2Fb/groups']);

    const mediaPaths = [];
    const mMock = createMockApi({ vrchatFetch: async (p) => { mediaPaths.push(p); return []; } });
    registerMedia(mMock.api);
    await mMock.tools.get('get_prints').handler({ userId: 'usr_a/b', limit: 10 });
    await mMock.tools.get('remove_print').handler({ printId: 'prnt_a/b', confirm: true });
    await mMock.tools.get('remove_gallery_image').handler({ fileId: 'file_a/b', confirm: true });
    assert.deepEqual(mediaPaths, [
      '/prints/user/usr_a%2Fb?n=10',
      '/prints/prnt_a%2Fb',
      '/file/file_a%2Fb',
    ]);
  });

  it('logs SWR background refresh failures instead of swallowing them', async () => {
    const logs = [];
    const state = createDashboardState();
    setCached(state, 'favoriteGroups', { groups: [{ id: 'stale' }] }, Date.now() - CACHE_TTLS.favoriteGroups - 1000);
    const { api, routes } = createMockApi({
      logs,
      toolsCall: async () => { throw new Error('swr boom'); },
    });
    registerFavoriteRoutes(api, state);
    const res = makeRes();
    await routes.get('GET /api/dashboard/favorites')(makeReq('/api/dashboard/favorites?type=groups'), res.res);
    assert.deepEqual(JSON.parse(res.out().text), { groups: [{ id: 'stale' }] });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(logs.some((m) => m.includes('swr boom')));
  });
});
