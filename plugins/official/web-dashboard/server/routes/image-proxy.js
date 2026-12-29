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

const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

// 内存 LRU 简易缓存（最大 120 张且总字节数不超过 32MB，避免重复回源或内存膨胀）
const imageCache = new Map();
let imageCacheBytes = 0;
const MAX_CACHE = 120;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// 磁盘缓存：持久化，30 天 TTL；优先遵守 VRC_MONITOR_DIR / VRC_MONITOR_DB_PATH
const DEFAULT_CACHE_DIR = path.join(__dirname, '..', '..', '..', '..', '..', 'data', 'img-cache');
const DISK_TTL = 30 * 24 * 60 * 60 * 1000;

function getCacheDir() {
  if (process.env.VRC_MONITOR_DIR) {
    return path.join(process.env.VRC_MONITOR_DIR, 'data', 'img-cache');
  }
  if (process.env.VRC_MONITOR_DB_PATH) {
    return path.join(path.dirname(process.env.VRC_MONITOR_DB_PATH), 'img-cache');
  }
  return DEFAULT_CACHE_DIR;
}

const MEM_TTL = 3600 * 1000 * 6;
const DISK_PRUNE_INTERVAL = 6 * 3600 * 1000;
let lastPruneAt = 0;
let pruneInflight = null;

// 404/410 永久缺失负缓存 60s；429/5xx/超时/网络异常短冷却 5s（no-store，避免长期误伤）
const NEG_TTL = 60_000;
const TRANSIENT_NEG_TTL = 5_000;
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
  TRANSIENT_NEG_TTL,
  MAX_NEG_CACHE,
  MAX_RESPONSE_BYTES,
  MAX_CACHE_BYTES,
  MAX_REDIRECTS,
};

export function resetImageProxyState() {
  imageCache.clear();
  imageCacheBytes = 0;
  negCache.clear();
  inflightFetches.clear();
  while (slotWaiters.length > 0) {
    const waiter = slotWaiters.shift();
    if (waiter) waiter.resolve('aborted');
  }
  inflight = 0;
}

function isAllowedTarget(parsed) {
  if (!parsed || parsed.protocol !== 'https:') return false;
  return ALLOWED_HOSTS.some((h) => parsed.hostname === h || parsed.hostname.endsWith('.' + h));
}

function deleteMemCache(url) {
  const prev = imageCache.get(url);
  if (!prev) return;
  imageCacheBytes = Math.max(0, imageCacheBytes - (prev.buffer ? prev.buffer.length : 0));
  imageCache.delete(url);
}

function setMemCache(url, entry) {
  const size = entry && entry.buffer ? entry.buffer.length : 0;
  if (size > MAX_CACHE_BYTES) return;
  deleteMemCache(url);
  while (imageCache.size > 0 && (imageCache.size >= MAX_CACHE || imageCacheBytes + size > MAX_CACHE_BYTES)) {
    const firstKey = imageCache.keys().next().value;
    if (firstKey === undefined) break;
    deleteMemCache(firstKey);
  }
  imageCache.set(url, entry);
  imageCacheBytes += size;
}

function getNegCache(url) {
  const entry = negCache.get(url);
  if (!entry) return null;
  if (Date.now() - entry.time >= entry.ttl) {
    negCache.delete(url);
    return null;
  }
  return entry;
}

function setNegCache(url, ttl = NEG_TTL, cacheControl = 'public, max-age=60') {
  if (negCache.has(url)) negCache.delete(url);
  const now = Date.now();
  if (negCache.size >= MAX_NEG_CACHE) {
    for (const [k, v] of negCache) {
      if (now - v.time >= v.ttl) negCache.delete(k);
    }
    while (negCache.size >= MAX_NEG_CACHE) {
      const firstKey = negCache.keys().next().value;
      if (firstKey === undefined) break;
      negCache.delete(firstKey);
    }
  }
  negCache.set(url, { time: now, ttl, cacheControl });
}

export async function pruneDiskCache({ maxAgeMs = DISK_TTL, maxEntries = 2000 } = {}) {
  if (pruneInflight) return pruneInflight;
  pruneInflight = (async () => {
    try {
      const cacheDir = getCacheDir();
      if (!existsSync(cacheDir)) return { removed: 0 };
      const entries = await fs.readdir(cacheDir, { withFileTypes: true });
      const now = Date.now();
      const kept = [];
      let removed = 0;
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const p = path.join(cacheDir, ent.name);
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
  const cacheDir = getCacheDir();
  if (!existsSync(cacheDir)) {
    try { mkdirSync(cacheDir, { recursive: true }); } catch {}
  }
  return cacheDir;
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
  const cacheDir = getCacheDir();
  for (const ext of ['png', 'jpg', 'gif', 'webp']) {
    const p = path.join(cacheDir, `${hash}.${ext}`);
    try {
      await fs.access(p);
      return p;
    } catch {}
  }
  const p = path.join(cacheDir, hash);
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
    if (!ALLOWED_IMAGE_TYPES.has(contentType)) return null;
    return { buffer, contentType, time: stat.mtime.getTime() };
  } catch { return null; }
}

async function writeDiskCache(url, buffer, contentType) {
  try {
    const cacheDir = ensureCacheDir();
    const hash = getCacheHash(url);
    const ext = extFromContentType(contentType);
    const fileName = ext ? `${hash}.${ext}` : hash;
    for (const e of ['', 'png', 'jpg', 'gif', 'webp']) {
      const old = e ? `${hash}.${e}` : hash;
      const oldPath = path.join(cacheDir, old);
      try { await fs.unlink(oldPath); } catch {}
    }
    await fs.writeFile(path.join(cacheDir, fileName), buffer);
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

function resolveAllowedContentType(rawHeader, buffer) {
  let mime = String(rawHeader || '').toLowerCase().split(';')[0].trim();
  if (mime === 'image/jpg') mime = 'image/jpeg';
  if (ALLOWED_IMAGE_TYPES.has(mime)) return mime;
  if (mime === '' || mime === 'application/octet-stream') {
    const detected = detectContentType(buffer);
    return ALLOWED_IMAGE_TYPES.has(detected) ? detected : '';
  }
  return '';
}

async function readBodyWithLimit(resp, maxBytes) {
  const lenHeader = resp.headers && typeof resp.headers.get === 'function'
    ? resp.headers.get('content-length')
    : null;
  if (lenHeader !== null && lenHeader !== undefined && lenHeader !== '') {
    const declared = Number(lenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try { await resp.body?.cancel?.(); } catch {}
      throw new Error(`upstream image too large (content-length=${declared})`);
    }
  }
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw new Error(`upstream image exceeded ${maxBytes} bytes`);
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    } finally {
      try { reader.releaseLock?.(); } catch {}
    }
    return Buffer.concat(chunks, total);
  }
  const buffer = Buffer.from(await resp.arrayBuffer());
  if (buffer.length > maxBytes) {
    throw new Error(`upstream image exceeded ${maxBytes} bytes`);
  }
  return buffer;
}

async function fetchOnce(initialUrl) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let resp;
    try {
      resp = await fetch(currentUrl, {
        headers: {
          'User-Agent': 'VRCX-Web-Dashboard/1.0',
          'Accept': 'image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError'
        || err?.name === 'AbortError'
        || /timed?\s*out/i.test(String(err?.message || ''));
      return { resp: null, timedOut, blockedRedirect: false, err };
    }

    if (resp && REDIRECT_STATUSES.has(resp.status)) {
      const location = resp.headers && typeof resp.headers.get === 'function'
        ? resp.headers.get('location')
        : '';
      try { await resp.body?.cancel?.(); } catch {}
      if (!location) {
        return { resp: null, timedOut: false, blockedRedirect: true, err: new Error('redirect missing location') };
      }
      let nextParsed;
      try {
        nextParsed = new URL(location, currentUrl);
      } catch {
        return { resp: null, timedOut: false, blockedRedirect: true, err: new Error('redirect invalid url') };
      }
      if (!isAllowedTarget(nextParsed)) {
        return { resp: null, timedOut: false, blockedRedirect: true, err: new Error(`redirect blocked: ${nextParsed.origin}`) };
      }
      if (hop >= MAX_REDIRECTS) {
        return { resp: null, timedOut: false, blockedRedirect: false, err: new Error(`too many redirects (>${MAX_REDIRECTS})`) };
      }
      currentUrl = nextParsed.href;
      continue;
    }

    return { resp, timedOut: false, blockedRedirect: false, err: null };
  }
  return { resp: null, timedOut: false, blockedRedirect: false, err: new Error(`too many redirects (>${MAX_REDIRECTS})`) };
}

function buildFallbackUrls(normUrl) {
  const urls = [];
  const imgFallback = normUrl.replace(/\/api\/1\/image\/(file_[a-f0-9-]+)\/\d+\/\d+/, '/api/1/file/$1/1/file');
  if (imgFallback !== normUrl) {
    urls.push(imgFallback);
    return urls;
  }
  const fileMatch = normUrl.match(/\/api\/1\/file\/(file_[a-f0-9-]+)\/(\d+)\/file/);
  if (fileMatch) {
    const nextVer = Number(fileMatch[2]) + 1;
    const nextUrl = normUrl.replace(/\/api\/1\/file\/(file_[a-f0-9-]+)\/(\d+)\/file/, `/api/1/file/$1/${nextVer}/file`);
    const thumbUrl = normUrl.replace(/\/api\/1\/file\/(file_[a-f0-9-]+)\/(\d+)\/file/, '/api/1/image/$1/$2/256');
    for (const candidate of [nextUrl, thumbUrl]) {
      if (candidate !== normUrl && !urls.includes(candidate)) urls.push(candidate);
    }
  }
  return urls;
}

async function runUpstreamFetch(normUrl, req, res, logIssue) {
  const slotStatus = await waitSlot(req, res);
  if (slotStatus !== 'acquired') {
    return { ok: false, status: slotStatus };
  }
  try {
    let { resp, timedOut, blockedRedirect, err } = await fetchOnce(normUrl);
    if (!blockedRedirect && !timedOut && (!resp || resp.status >= 500)) {
      await new Promise((r) => setTimeout(r, 250));
      ({ resp, timedOut, blockedRedirect, err } = await fetchOnce(normUrl));
    } else if (!blockedRedirect && !timedOut && resp && (resp.status === 404 || resp.status === 403)) {
      for (const fallback of buildFallbackUrls(normUrl)) {
        try { await resp?.body?.cancel?.(); } catch {}
        ({ resp, timedOut, blockedRedirect, err } = await fetchOnce(fallback));
        if (blockedRedirect || timedOut || (resp && resp.ok) || (resp && resp.status === 429)) break;
        if (resp && resp.status !== 404 && resp.status !== 403 && resp.status < 500) break;
      }
    }

    if (blockedRedirect) {
      logIssue?.('redirect-blocked', err || new Error('blocked redirect'));
      return { ok: false, status: 'blocked', cacheControl: 'no-store' };
    }

    if (!resp || !resp.ok) {
      const isPermanent = !!(resp && (resp.status === 404 || resp.status === 410));
      const ttl = isPermanent ? NEG_TTL : TRANSIENT_NEG_TTL;
      const cacheControl = isPermanent ? 'public, max-age=60' : 'no-store';
      setNegCache(normUrl, ttl, cacheControl);
      const reason = err || new Error(`upstream status ${resp ? resp.status : 'none'}`);
      logIssue?.(isPermanent ? 'upstream-missing' : 'upstream-transient', reason);
      return { ok: false, status: 'failed', cacheControl };
    }

    let buffer;
    try {
      buffer = await readBodyWithLimit(resp, MAX_RESPONSE_BYTES);
    } catch (readErr) {
      setNegCache(normUrl, TRANSIENT_NEG_TTL, 'no-store');
      logIssue?.('response-too-large', readErr);
      return { ok: false, status: 'failed', cacheControl: 'no-store' };
    }

    const rawCt = resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-type') : '';
    const contentType = resolveAllowedContentType(rawCt, buffer);
    if (!contentType) {
      setNegCache(normUrl, TRANSIENT_NEG_TTL, 'no-store');
      logIssue?.('disallowed-content-type', new Error(`rejected content-type: ${rawCt || 'empty'}`));
      return { ok: false, status: 'failed', cacheControl: 'no-store' };
    }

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
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(DEFAULT_AVATAR_SVG);
}

function sendMissingFallback(res, cacheControl, want404) {
  if (res.destroyed || res.writableEnded) return;
  if (want404) {
    res.writeHead(404, {
      'Content-Type': 'text/plain',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end('image unavailable');
    return;
  }
  sendSvgFallback(res, cacheControl);
}

export function registerImageProxyRoutes(api) {
  const logIssue = (op, err) => {
    if (api?.extLog && typeof api.extLog.failure === 'function') {
      api.extLog.failure('image-proxy', op, err);
    } else if (typeof api?.log === 'function') {
      api.log(`[image-proxy] ${op}: ${err?.message || err}`);
    }
  };

  api.http.registerRoute({
    method: 'GET',
    path: '/api/dashboard/image-proxy',
    handler: async (req, res) => {
      let want404 = false;
      try {
        const urlObj = new URL(req.url, 'http://localhost');
        want404 = urlObj.searchParams.get('fallback') === '404';
        const targetUrl = urlObj.searchParams.get('url');
        if (!targetUrl) {
          res.writeHead(400, { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' });
          return res.end('missing url parameter');
        }

        let parsed;
        try {
          parsed = new URL(targetUrl);
        } catch {
          res.writeHead(400, { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' });
          return res.end('invalid url');
        }

        if (parsed.protocol !== 'https:') {
          res.writeHead(403, { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' });
          return res.end('protocol not allowed');
        }

        const normUrl = parsed.href;

        // 安全检查：仅允许白名单域名 + https
        if (!isAllowedTarget(parsed)) {
          res.writeHead(403, { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' });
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
            'X-Content-Type-Options': 'nosniff',
          });
          return res.end(cached.buffer);
        }
        if (cached) deleteMemCache(normUrl);

        // 2) 检查负缓存（404/410 为 60s，瞬时错误为 5s no-store）
        const neg = getNegCache(normUrl);
        if (neg) {
          return sendMissingFallback(res, neg.cacheControl, want404);
        }

        // 3) 检查磁盘缓存（持久化，30 天）
        const diskCached = await readDiskCache(normUrl);
        if (diskCached) {
          setMemCache(normUrl, { contentType: diskCached.contentType, buffer: diskCached.buffer, time: Date.now() });
          res.writeHead(200, {
            'Content-Type': diskCached.contentType,
            'Cache-Control': 'public, max-age=86400, immutable',
            'Content-Length': diskCached.buffer.length,
            'X-Content-Type-Options': 'nosniff',
          });
          return res.end(diskCached.buffer);
        }

        // 4) 同 URL 并发去重回源
        while (!req?.destroyed && !res?.destroyed && !res?.writableEnded) {
          let p = inflightFetches.get(normUrl);
          if (!p) {
            const created = runUpstreamFetch(normUrl, req, res, logIssue).finally(() => {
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
              'X-Content-Type-Options': 'nosniff',
            });
            return res.end(outcome.buffer);
          }
          if (outcome.status === 'blocked') {
            res.writeHead(403, { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' });
            return res.end('redirect not allowed');
          }
          if (outcome.status === 'overflow') {
            return sendMissingFallback(res, 'no-store', want404);
          }
          return sendMissingFallback(res, outcome.cacheControl || 'no-store', want404);
        }
      } catch (err) {
        logIssue('handler-error', err);
        sendMissingFallback(res, 'no-store', want404);
      }
    },
  });
}
