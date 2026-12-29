// AI Agent: 测试 image-proxy 的并发去重、超时/失败负缓存、队列断开取消与队列上限保护。
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  registerImageProxyRoutes,
  resetImageProxyState,
  IMAGE_PROXY_LIMITS,
} from '../plugins/official/web-dashboard/server/routes/image-proxy.js';

function createHarness() {
  const routes = new Map();
  registerImageProxyRoutes({
    http: {
      registerRoute({ method, path, handler }) {
        routes.set(`${method.toUpperCase()} ${path}`, handler);
      },
    },
  });
  return routes.get('GET /api/dashboard/image-proxy');
}

function makeReq() {
  const req = new EventEmitter();
  req.destroyed = false;
  return req;
}

function makeRes() {
  let status = 200;
  let headers = {};
  const chunks = [];
  const res = new EventEmitter();
  res.destroyed = false;
  res.writableEnded = false;
  res.writeHead = (s, h = {}) => {
    status = s;
    headers = h;
  };
  res.end = (chunk) => {
    if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    res.writableEnded = true;
  };
  return {
    res,
    result: () => ({
      status,
      headers,
      body: Buffer.concat(chunks),
      ended: res.writableEnded,
    }),
  };
}

describe('image-proxy resilience', () => {
  let origFetch;
  let origDir;
  let origDbPath;
  let tmpDir;

  beforeEach(() => {
    origFetch = globalThis.fetch;
    origDir = process.env.VRC_MONITOR_DIR;
    origDbPath = process.env.VRC_MONITOR_DB_PATH;
    tmpDir = mkdtempSync(path.join(tmpdir(), 'vrc-img-resilience-'));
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

  it('deduplicates concurrent in-flight requests for the same URL into one upstream fetch', async () => {
    const handler = createHarness();
    let fetchCalls = 0;
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    globalThis.fetch = async () => {
      fetchCalls++;
      await new Promise((r) => setTimeout(r, 30));
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => pngBytes.buffer,
      };
    };

    const url = `/api/dashboard/image-proxy?url=${encodeURIComponent(`https://files.vrchat.cloud/dedup-${Date.now()}.png`)}`;
    const pairs = Array.from({ length: 6 }, () => ({ req: makeReq(), ...makeRes() }));
    await Promise.all(pairs.map(({ req, res }) => handler({ ...req, url, on: req.on.bind(req), off: req.off.bind(req) }, res)));

    assert.equal(fetchCalls, 1);
    for (const p of pairs) {
      const r = p.result();
      assert.equal(r.status, 200);
      assert.equal(r.headers['Content-Type'], 'image/png');
      assert.deepEqual(r.body, Buffer.from(pngBytes));
    }
  });

  it('caches timed-out URLs in negative cache and serves SVG fallback without retrying', async () => {
    const handler = createHarness();
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    };

    const url = `/api/dashboard/image-proxy?url=${encodeURIComponent(`https://files.vrchat.cloud/timeout-${Date.now()}.png`)}`;
    const first = makeRes();
    await handler({ url, destroyed: false, on() {}, off() {} }, first.res);
    assert.equal(fetchCalls, 1);
    assert.equal(first.result().status, 200);
    assert.equal(first.result().headers['Content-Type'], 'image/svg+xml');
    assert.equal(first.result().headers['Cache-Control'], 'no-store');

    const second = makeRes();
    await handler({ url, destroyed: false, on() {}, off() {} }, second.res);
    assert.equal(fetchCalls, 1);
    assert.equal(second.result().headers['Content-Type'], 'image/svg+xml');
    assert.equal(second.result().headers['Cache-Control'], 'no-store');
  });

  it('retries at most once on 5xx and caches failure in negative cache', async () => {
    const handler = createHarness();
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      return {
        ok: false,
        status: 503,
        headers: { get: () => null },
      };
    };

    const url = `/api/dashboard/image-proxy?url=${encodeURIComponent(`https://files.vrchat.cloud/err503-${Date.now()}.png`)}`;
    const first = makeRes();
    await handler({ url, destroyed: false, on() {}, off() {} }, first.res);
    assert.equal(fetchCalls, 2);
    assert.equal(first.result().headers['Content-Type'], 'image/svg+xml');
    assert.equal(first.result().headers['Cache-Control'], 'no-store');

    const second = makeRes();
    await handler({ url, destroyed: false, on() {}, off() {} }, second.res);
    assert.equal(fetchCalls, 2);
  });

  it('attempts /file/ fallback on 404/403 and skips fallback on 400/429', async () => {
    const handler = createHarness();
    const seenUrls = [];
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    globalThis.fetch = async (u) => {
      seenUrls.push(u);
      if (u.includes('/api/1/image/')) {
        return { ok: false, status: 404, headers: { get: () => null } };
      }
      if (u.includes('/api/1/file/')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/png' },
          arrayBuffer: async () => pngBytes.buffer,
        };
      }
      return { ok: false, status: 429, headers: { get: () => null } };
    };

    const ts = Date.now();
    const fileId = 'file_12345678-1234-1234-1234-1234567890ab';
    const imgApiUrl = `https://api.vrchat.cloud/api/1/image/${fileId}/1/256?t=${ts}`;
    const okRes = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent(imgApiUrl)}`,
      destroyed: false,
      on() {},
      off() {},
    }, okRes.res);
    assert.equal(seenUrls.length, 2);
    assert.ok(seenUrls[1].includes(`/api/1/file/${fileId}/1/file`));
    assert.equal(okRes.result().headers['Content-Type'], 'image/png');

    seenUrls.length = 0;
    const rateLimitedUrl = `https://api.vrchat.cloud/api/1/image/file_abcdefab-1234-1234-1234-1234567890ab/1/256?t=${ts}`;
    globalThis.fetch = async (u) => {
      seenUrls.push(u);
      return { ok: false, status: 429, headers: { get: () => null } };
    };
    const rlRes = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent(rateLimitedUrl)}`,
      destroyed: false,
      on() {},
      off() {},
    }, rlRes.res);
    assert.equal(seenUrls.length, 1);
    assert.equal(rlRes.result().headers['Content-Type'], 'image/svg+xml');
  });

  it('cancels queued waiter on client disconnect and rejects queue overflow with no-store SVG', async () => {
    const handler = createHarness();
    const { MAX_INFLIGHT, MAX_WAIT_QUEUE } = IMAGE_PROXY_LIMITS;
    const gates = [];
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    globalThis.fetch = async () => {
      let release;
      const p = new Promise((r) => { release = r; });
      gates.push(release);
      await p;
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'image/png' },
        arrayBuffer: async () => pngBytes.buffer,
      };
    };

    const ts = Date.now();
    // Fill all MAX_INFLIGHT slots
    const activePromises = [];
    for (let i = 0; i < MAX_INFLIGHT; i++) {
      const req = makeReq();
      req.url = `/api/dashboard/image-proxy?url=${encodeURIComponent(`https://files.vrchat.cloud/active-${ts}-${i}.png`)}`;
      const { res } = makeRes();
      activePromises.push(handler(req, res));
    }
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(gates.length, MAX_INFLIGHT);

    // Queue a waiter, let it enter slotWaiters, then disconnect via req close event
    const abortReq = makeReq();
    abortReq.url = `/api/dashboard/image-proxy?url=${encodeURIComponent(`https://files.vrchat.cloud/abort-${ts}.png`)}`;
    const abortRes = makeRes();
    const abortPromise = handler(abortReq, abortRes.res);
    await new Promise((r) => setTimeout(r, 25));
    abortReq.destroyed = true;
    abortReq.emit('close');
    await abortPromise;
    assert.equal(abortRes.result().ended, false);

    // Fill the entire MAX_WAIT_QUEUE and wait for all to enter slotWaiters
    const queuedPromises = [];
    for (let i = 0; i < MAX_WAIT_QUEUE; i++) {
      const req = makeReq();
      req.url = `/api/dashboard/image-proxy?url=${encodeURIComponent(`https://files.vrchat.cloud/queued-${ts}-${i}.png`)}`;
      const { res } = makeRes();
      queuedPromises.push(handler(req, res));
    }
    await new Promise((r) => setTimeout(r, 40));

    // One more request overflows MAX_WAIT_QUEUE and returns SVG with no-store immediately
    const overflowReq = makeReq();
    overflowReq.url = `/api/dashboard/image-proxy?url=${encodeURIComponent(`https://files.vrchat.cloud/overflow-${ts}.png`)}`;
    const overflowRes = makeRes();
    await handler(overflowReq, overflowRes.res);
    assert.equal(overflowRes.result().status, 200);
    assert.equal(overflowRes.result().headers['Content-Type'], 'image/svg+xml');
    assert.equal(overflowRes.result().headers['Cache-Control'], 'no-store');

    // Drain active and queued requests cleanly until all settle
    let allDone = false;
    const allPending = Promise.all([...activePromises, ...queuedPromises]).then(() => {
      allDone = true;
    });
    while (!allDone) {
      while (gates.length > 0) gates.shift()();
      await new Promise((r) => setTimeout(r, 15));
    }
    await allPending;
  });

  it('recovers stale /api/1/file/<id>/<ver>/file 404 via next version or /image/<id>/<ver>/256', async () => {
    const handler = createHarness();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const fileId = 'file_088b49c6-cd40-49d9-a23b-e99a5dcaad09';
    const ts = Date.now();
    const seen = [];
    globalThis.fetch = async (u) => {
      seen.push(u);
      if (u.includes(`/api/1/file/${fileId}/6/file`)) {
        return { ok: false, status: 404, headers: { get: () => null } };
      }
      if (u.includes(`/api/1/file/${fileId}/7/file`)) {
        return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => pngBytes.buffer };
      }
      return { ok: false, status: 404, headers: { get: () => null } };
    };
    const nextRes = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent(`https://api.vrchat.cloud/api/1/file/${fileId}/6/file?t=${ts}`)}`,
      destroyed: false,
      on() {},
      off() {},
    }, nextRes.res);
    assert.equal(nextRes.result().status, 200);
    assert.equal(nextRes.result().headers['Content-Type'], 'image/png');
    assert.ok(seen.some((u) => u.includes(`/api/1/file/${fileId}/7/file`)));

    const fileId2 = 'file_c7c4b266-75ab-4e8d-9819-32f28cdf9f98';
    seen.length = 0;
    globalThis.fetch = async (u) => {
      seen.push(u);
      if (u.includes(`/api/1/image/${fileId2}/1/256`)) {
        return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => pngBytes.buffer };
      }
      return { ok: false, status: 404, headers: { get: () => null } };
    };
    const thumbRes = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent(`https://api.vrchat.cloud/api/1/file/${fileId2}/1/file?t=${ts}`)}`,
      destroyed: false,
      on() {},
      off() {},
    }, thumbRes.res);
    assert.equal(thumbRes.result().status, 200);
    assert.equal(thumbRes.result().headers['Content-Type'], 'image/png');
    assert.equal(seen.length, 3);
    assert.ok(seen[1].includes(`/api/1/file/${fileId2}/2/file`));
    assert.ok(seen[2].includes(`/api/1/image/${fileId2}/1/256`));
  });

  it('returns 404 text/plain instead of SVG when fallback=404 is requested', async () => {
    const handler = createHarness();
    const ts = Date.now();
    globalThis.fetch = async () => ({ ok: false, status: 404, headers: { get: () => null } });
    const url = `https://api.vrchat.cloud/api/1/file/file_99999999-1234-1234-1234-1234567890ab/3/file?t=${ts}`;
    const first = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent(url)}&fallback=404`,
      destroyed: false,
      on() {},
      off() {},
    }, first.res);
    assert.equal(first.result().status, 404);
    assert.equal(first.result().headers['Content-Type'], 'text/plain');
    assert.equal(first.result().headers['X-Content-Type-Options'], 'nosniff');

    const second = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent(url)}`,
      destroyed: false,
      on() {},
      off() {},
    }, second.res);
    assert.equal(second.result().status, 200);
    assert.equal(second.result().headers['Content-Type'], 'image/svg+xml');

    const third = makeRes();
    await handler({
      url: `/api/dashboard/image-proxy?url=${encodeURIComponent(url)}&fallback=404`,
      destroyed: false,
      on() {},
      off() {},
    }, third.res);
    assert.equal(third.result().status, 404);
  });
});
