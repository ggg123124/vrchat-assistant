// VRChat 图片代理与加速缓存：解决公网 / 移动端访问时 api.vrchat.cloud CDN 被阻断或无法直连的问题
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ALLOWED_HOSTS = [
  'api.vrchat.cloud',
  'd348imysud55la.cloudfront.net',
  'assets.vrchat.com',
  'files.vrchat.cloud',
];

// 内存 LRU 简易缓存（最大缓存 120 张最近头像/缩略图，避免重复回源）
const imageCache = new Map();
const MAX_CACHE = 120;

// 磁盘缓存：持久化，30 天 TTL
const CACHE_DIR = path.join(__dirname, '..', '..', '..', '..', '..', 'data', 'img-cache');
const DISK_TTL = 30 * 24 * 60 * 60 * 1000;

const MEM_TTL = 3600 * 1000 * 6;
const DISK_PRUNE_INTERVAL = 6 * 3600 * 1000;
let lastPruneAt = 0;
let pruneInflight = null;

// 失败/超时 URL 负缓存（60s 短 TTL，最多 500 条），避免重复回源阻塞并发池
const NEG_TTL = 60_000;
const MAX_NEG_CACHE = 500;
const negCache = new Map();

// 并发回源限制与队列上限
const MAX_INFLIGHT = 8;
const MAX_WAIT_QUEUE = 48;
const FETCH_TIMEOUT_MS = 5000;
let inflight = 0;
const slotWaiters = [];
const inflightFetches = new Map();

export const IMAGE_PROXY_LIMITS = {
  MAX_INFLIGHT,
  MAX_WAIT_QUEUE,
  FETCH_TIMEOUT_MS,
  NEG_TTL,
  MAX_NEG_CACHE,
};

export function resetImageProxyState() {
  imageCache.clear();
  negCache.clear();
  inflightFetches.clear();
  while (slotWaiters.length > 0) {
    const waiter = slotWaiters.shift();
    if (waiter) waiter.resolve('aborted');
  }
  inflight = 0;
}

function setMemCache(url, entry) {
  if (imageCache.has(url)) imageCache.delete(url);
  while (imageCache.size >= MAX_CACHE) {
    const firstKey = imageCache.keys().next().value;
    if (firstKey === undefined) break;
    imageCache.delete(firstKey);
  }
  imageCache.set(url, entry);
}

function isNegCached(url) {
  const entry = negCache.get(url);
  if (!entry) return false;
  if (Date.now() - entry.time >= NEG_TTL) {
    negCache.delete(url);
    return false;
  }
  return true;
}

function setNegCache(url) {
  if (negCache.has(url)) negCache.delete(url);
  const now = Date.now();
  if (negCache.size >= MAX_NEG_CACHE) {
    for (const [k, v] of negCache) {
      if (now - v.time >= NEG_TTL) negCache.delete(k);
    }
    while (negCache.size >= MAX_NEG_CACHE) {
      const firstKey = negCache.keys().next().value;
      if (firstKey === undefined) break;
      negCache.delete(firstKey);
    }
  }
  negCache.set(url, { time: now });
}

export async function pruneDiskCache({ maxAgeMs = DISK_TTL, maxEntries = 2000 } = {}) {
  if (pruneInflight) return pruneInflight;
  pruneInflight = (async () => {
    try {
      if (!existsSync(CACHE_DIR)) return { removed: 0 };
      const entries = await fs.readdir(CACHE_DIR, { withFileTypes: true });
      const now = Date.now();
      const kept = [];
      let removed = 0;
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const p = path.join(CACHE_DIR, ent.name);
        try {
          const st = await fs.stat(p);
          if (now - st.mtimeMs > maxAgeMs) {
            await fs.unlink(p).catch(() => {});
            removed++;
          } else {
            kept.push({ p, mtimeMs: st.mtimeMs });
          }
        } catch {}
      }
      if (kept.length > maxEntries) {
        kept.sort((a, b) => a.mtimeMs - b.mtimeMs);
        const excess = kept.slice(0, kept.length - maxEntries);
        for (const item of excess) {
          await fs.unlink(item.p).catch(() => {});
          removed++;
        }
      }
      lastPruneAt = Date.now();
      return { removed };
    } catch {
      return { removed: 0 };
    } finally {
      pruneInflight = null;
    }
  })();
  return pruneInflight;
}

function maybePruneDiskCache() {
  if (Date.now() - lastPruneAt >= DISK_PRUNE_INTERVAL) {
    pruneDiskCache().catch(() => {});
  }
}

function ensureCacheDir() {
  if (!existsSync(CACHE_DIR)) {
    try { mkdirSync(CACHE_DIR, { recursive: true }); } catch {}
  }
}

function getCacheHash(url) {
  return createHash('md5').update(url).digest('hex');
}

function extFromContentType(ct) {
  if (!ct) return '';
  const map = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
  };
  const mime = ct.toLowerCase().split(';')[0].trim();
  return map[mime] || '';
}

function detectContentType(buf) {
  if (!buf || buf.length < 4) return 'application/octet-stream';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xFF && buf[1] === 0xD8) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf.length >= 12 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
  return 'application/octet-stream';
}

function contentTypeFromExt(p) {
  const ext = path.extname(p).slice(1).toLowerCase();
  const map = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
  return map[ext] || '';
}

async function findCacheFile(hash) {
  for (const ext of ['png', 'jpg', 'gif', 'webp']) {
    const p = path.join(CACHE_DIR, `${hash}.${ext}`);
    try {
      await fs.access(p);
      return p;
    } catch {}
  }
  const p = path.join(CACHE_DIR, hash);
  try {
    await fs.access(p);
    return p;
  } catch {}
  return null;
}

async function readDiskCache(url) {
  try {
    const hash = getCacheHash(url);
    const filePath = await findCacheFile(hash);
    if (!filePath) return null;
    const stat = await fs.stat(filePath);
    if (Date.now() - stat.mtime.getTime() > DISK_TTL) {
      fs.unlink(filePath).catch(() => {});
      return null;
    }
    const buffer = await fs.readFile(filePath);
    const contentType = contentTypeFromExt(filePath) || detectContentType(buffer);
    return { buffer, contentType, time: stat.mtime.getTime() };
  } catch { return null; }
}

async function writeDiskCache(url, buffer, contentType) {
  try {
    ensureCacheDir();
    const hash = getCacheHash(url);
    const ext = extFromContentType(contentType);
    const fileName = ext ? `${hash}.${ext}` : hash;
    for (const e of ['', 'png', 'jpg', 'gif', 'webp']) {
      const old = e ? `${hash}.${e}` : hash;
      const oldPath = path.join(CACHE_DIR, old);
      try { await fs.unlink(oldPath); } catch {}
    }
    await fs.writeFile(path.join(CACHE_DIR, fileName), buffer);
    maybePruneDiskCache();
  } catch {}
}

function waitSlot(req, res) {
  if (req?.destroyed || res?.destroyed || res?.writableEnded) {
    return Promise.resolve('aborted');
  }
  if (inflight < MAX_INFLIGHT) {
    inflight++;
    return Promise.resolve('acquired');
  }
  if (slotWaiters.length >= MAX_WAIT_QUEUE) {
    return Promise.resolve('overflow');
  }
  return new Promise((resolve) => {
    let settled = false;
    const cleanup = () => {
      if (req && typeof req.off === 'function') req.off('close', onClose);
      else if (req && typeof req.removeListener === 'function') req.removeListener('close', onClose);
      if (res && typeof res.off === 'function') res.off('close', onClose);
      else if (res && typeof res.removeListener === 'function') res.removeListener('close', onClose);
    };
    const waiter = {
      resolve: (outcome) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(outcome);
      },
    };
    const onClose = () => {
      if (settled) return;
      settled = true;
      const idx = slotWaiters.indexOf(waiter);
      if (idx !== -1) slotWaiters.splice(idx, 1);
      cleanup();
      resolve('aborted');
    };
    if (req && typeof req.on === 'function') req.on('close', onClose);
    if (res && typeof res.on === 'function') res.on('close', onClose);
    slotWaiters.push(waiter);
  });
}

function releaseSlot() {
  while (slotWaiters.length > 0) {
    const next = slotWaiters.shift();
    if (next) {
      next.resolve('acquired');
      return;
    }
  }
  if (inflight > 0) {
    inflight--;
  }
}

async function fetchOnce(u) {
  try {
    const resp = await fetch(u, {
      headers: {
        'User-Agent': 'VRCX-Web-Dashboard/1.0',
        'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    return { resp, timedOut: false };
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError'
      || err?.name === 'AbortError'
      || /timed?\s*out/i.test(String(err?.message || ''));
    return { resp: null, timedOut };
  }
}

async function runUpstreamFetch(normUrl, req, res) {
  const slotStatus = await waitSlot(req, res);
  if (slotStatus !== 'acquired') {
    return { ok: false, status: slotStatus };
  }
  try {
    let { resp, timedOut } = await fetchOnce(normUrl);
    if (!timedOut && (!resp || resp.status >= 500)) {
      await new Promise((r) => setTimeout(r, 250));
      ({ resp, timedOut } = await fetchOnce(normUrl));
    } else if (!timedOut && resp && (resp.status === 404 || resp.status === 403)) {
      const fallback = normUrl.replace(/\/api\/1\/image\/(file_[a-f0-9-]+)\/\d+\/\d+/, '/api/1/file/$1/1/file');
      if (fallback !== normUrl) {
        ({ resp, timedOut } = await fetchOnce(fallback));
      }
    }

    if (!resp || !resp.ok) {
      setNegCache(normUrl);
      return { ok: false, status: 'failed' };
    }

    const contentType = resp.headers.get('content-type') || 'image/jpeg';
    const buffer = Buffer.from(await resp.arrayBuffer());
    await writeDiskCache(normUrl, buffer, contentType);
    setMemCache(normUrl, { contentType, buffer, time: Date.now() });
    return { ok: true, contentType, buffer };
  } finally {
    releaseSlot();
  }
}

const DEFAULT_AVATAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 24 24" fill="none" stroke="#6e7d8c" stroke-width="1.5"><circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 1 0-16 0"/></svg>`;

function sendSvgFallback(res, cacheControl) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(200, {
    'Content-Type': 'image/svg+xml',
    'Cache-Control': cacheControl,
  });
  res.end(DEFAULT_AVATAR_SVG);
}

export function registerImageProxyRoutes(api) {
  api.http.registerRoute({
    method: 'GET',
    path: '/api/dashboard/image-proxy',
    handler: async (req, res) => {
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        const targetUrl = urlObj.searchParams.get('url');
        if (!targetUrl) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          return res.end('missing url parameter');
        }

        let parsed;
        try {
          parsed = new URL(targetUrl);
        } catch {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          return res.end('invalid url');
        }

        const normUrl = parsed.href;

        // 安全检查：仅允许白名单域名
        const isAllowed = ALLOWED_HOSTS.some((h) => parsed.hostname === h || parsed.hostname.endsWith('.' + h));
        if (!isAllowed) {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          return res.end('host not allowed');
        }

        // 1) 优先检查内存缓存
        const cached = imageCache.get(normUrl);
        if (cached && (Date.now() - cached.time < MEM_TTL)) {
          setMemCache(normUrl, cached);
          res.writeHead(200, {
            'Content-Type': cached.contentType,
            'Cache-Control': 'public, max-age=86400, immutable',
            'Content-Length': cached.buffer.length,
          });
          return res.end(cached.buffer);
        }
        if (cached) imageCache.delete(normUrl);

        // 2) 检查负缓存（60s 短 TTL 快速回退）
        if (isNegCached(normUrl)) {
          return sendSvgFallback(res, 'public, max-age=60');
        }

        // 3) 检查磁盘缓存（持久化，30 天）
        const diskCached = await readDiskCache(normUrl);
        if (diskCached) {
          setMemCache(normUrl, { contentType: diskCached.contentType, buffer: diskCached.buffer, time: Date.now() });
          res.writeHead(200, {
            'Content-Type': diskCached.contentType,
            'Cache-Control': 'public, max-age=86400, immutable',
            'Content-Length': diskCached.buffer.length,
          });
          return res.end(diskCached.buffer);
        }

        // 4) 同 URL 并发去重回源
        while (!req?.destroyed && !res?.destroyed && !res?.writableEnded) {
          let p = inflightFetches.get(normUrl);
          if (!p) {
            const created = runUpstreamFetch(normUrl, req, res).finally(() => {
              if (inflightFetches.get(normUrl) === created) {
                inflightFetches.delete(normUrl);
              }
            });
            inflightFetches.set(normUrl, created);
            p = created;
          }

          const outcome = await p;
          if (req?.destroyed || res?.destroyed || res?.writableEnded) return;
          if (outcome.status === 'aborted') continue;

          if (outcome.ok) {
            res.writeHead(200, {
              'Content-Type': outcome.contentType,
              'Cache-Control': 'public, max-age=86400, immutable',
              'Content-Length': outcome.buffer.length,
            });
            return res.end(outcome.buffer);
          }
          if (outcome.status === 'overflow') {
            return sendSvgFallback(res, 'no-store');
          }
          return sendSvgFallback(res, 'public, max-age=60');
        }
      } catch {
        sendSvgFallback(res, 'public, max-age=60');
      }
    },
  });
}
