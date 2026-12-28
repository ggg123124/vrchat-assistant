import { gzipSync, brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import { createHash } from 'node:crypto';

/** 内容 ETag（sha1 前 16 位）——使用者 2026-09-22 反馈「无痕打开登录页也要 15 秒」：
 *  页面 1.5MB（gzip 后 ~480KB）此前只有 no-cache、没有任何校验器 ⇒ 只要回源就整包重下 ✗；
 *  加 ETag 后浏览器可带 If-None-Match 复验，内容未变直接 304 = 零正文 ✓✓。
 *  **边界（2026-10-18 复审 💡2 指出，如实写清）**：只覆盖「已有缓存且内容未变」这一半 ——
 *  无痕窗口 / 新会话本来就是空缓存，首次仍要下完整包体；首次优化要靠减小包体或流式首屏，不在本函数职责内。 */
// 返回**不透明**的带引号串；下发时加 W/ 前缀（见 etagHeader）。
// 理由（复审 nixi-agent 💡1）：同一个 tag 同时描述 gzip 与 identity 两种**字节不同**的表示，
// 按 RFC 9110 §8.8.1 强校验器要求「同 tag ⇒ 字节相同」⇒ 这里只能是**弱**校验器。
function etagOf(body) {
  return '"' + createHash('sha1').update(body).digest('hex').slice(0, 16) + '"';
}

// 下发的 ETag 头：弱校验器。客户端原样回传（W/"…"），比较侧剥掉 W/ 后比不透明部分。
const etagHeader = (opaque) => 'W/' + opaque;

/** If-None-Match 是否命中当前 ETag：
 *  ① 逗号分隔多值逐个比较（浏览器与中间缓存会带多个）；
 *  ② '*' 直接命中（RFC 9110 §13.1.2：GET 语义下「已有任何表示」即 304）；
 *  ③ 弱校验器（W/ 前缀）剥掉前缀再比 —— If-None-Match 用的是**弱比较**语义。 */
function ifNoneMatchHits(inm, tag) {
  const raw = String(inm || '').trim();
  if (!raw) return false;
  return raw.split(',').some((item) => {
    const t = item.trim();
    if (t === '*') return true;
    const opaque = t.startsWith('W/') ? t.slice(2) : t;
    return opaque === tag;
  });
}

function parseAcceptEncoding(res) {
  const enc = (res && res.req && res.req.headers && res.req.headers['accept-encoding']) || '';
  const scores = new Map();
  for (const part of String(enc).toLowerCase().split(',')) {
    const [namePart, ...params] = part.split(';');
    const name = namePart.trim();
    if (!name) continue;
    let q = 1;
    let invalid = false;
    for (const p of params) {
      const trimmed = p.trim();
      const m = trimmed.match(/^q\s*=\s*([0-9]+(?:\.[0-9]+)?)$/);
      if (m) {
        q = Number(m[1]);
        if (!Number.isFinite(q) || q < 0 || q > 1) invalid = true;
      } else if (/^q\s*=/.test(trimmed)) {
        invalid = true;
      }
    }
    if (invalid) continue;
    scores.set(name, q);
  }
  return scores;
}

function pickEncoding(scores, candidates) {
  const wildcard = scores.has('*') ? scores.get('*') : 0;
  let best = '';
  let bestQ = 0;
  for (const name of candidates) {
    const q = scores.has(name) ? scores.get(name) : wildcard;
    if (q > bestQ) {
      best = name;
      bestQ = q;
    }
  }
  return best;
}

// 客户端接受 gzip 且 body 足够大时压缩——动态流 JSON ~80KB→~12KB，单文件页面 1.27MB→~300KB（家宽上行显著提速）
function acceptsGzip(res) {
  return pickEncoding(parseAcceptEncoding(res), ['gzip']) === 'gzip';
}

export function sendJson(res, payload, status = 200) {
  const body = Buffer.from(JSON.stringify(payload));
  if (acceptsGzip(res) && body.length > 1024) {
    const gz = gzipSync(body, { level: 1 });
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Vary': 'Accept-Encoding',
      'Content-Encoding': 'gzip',
      'Content-Length': gz.length,
    });
    return res.end(gz);
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Accept-Encoding',
    'Content-Length': body.length,
  });
  res.end(body);
}

/** 单文件页面的压缩缓存（按内容哈希）：
 *  页面只在部署时变化，但每次「回源且客户端未命中缓存」都要重新同步压缩 ~1MB 正文。
 *  以内容 sha1 为键缓存压缩结果（br quality 6 与 gzip level 9 共用同一 ETag 槽位）：
 *  上限 2 条（当前产物 + 上一版），避免部署多次后无限增长。 */
const htmlGzipCache = new Map();   // tag -> { gz?: Buffer, br?: Buffer }
const HTML_GZIP_CACHE_MAX = 2;

function getHtmlCacheEntry(tag) {
  let hit = htmlGzipCache.get(tag);
  if (hit) {
    htmlGzipCache.delete(tag);
    htmlGzipCache.set(tag, hit);
    return hit;
  }
  hit = {};
  if (htmlGzipCache.size >= HTML_GZIP_CACHE_MAX) {
    htmlGzipCache.delete(htmlGzipCache.keys().next().value);
  }
  htmlGzipCache.set(tag, hit);
  return hit;
}

function compressHtmlCached(tag, body, encoding) {
  const entry = getHtmlCacheEntry(tag);
  if (encoding === 'br') {
    if (!entry.br) {
      entry.br = brotliCompressSync(body, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
      });
    }
    return entry.br;
  }
  if (!entry.gz) {
    entry.gz = gzipSync(body, { level: 9 });
  }
  return entry.gz;
}

export function sendHtml(res, html) {
  const body = Buffer.from(html);
  const tag = etagOf(body);
  const inm = String((res.req && res.req.headers && res.req.headers['if-none-match']) || '');
  if (ifNoneMatchHits(inm, tag)) {
    // Vary 必须有：同一 ETag 同时描述 br/gzip 与 identity 多种表示，缺了它共享缓存（反代/CDN）可能
    // 存下压缩表示再对只收 identity 的客户端复验并回 304 ⇒ 把压缩字节发给不收压缩的客户端。
    // 304 是**无表示**响应 ⇒ 不得带表示头（Content-Encoding / Content-Length / Content-Type）：
    // 带了会让中间缓存把它当成「新表示」，甚至按 304 的头覆盖已存表示的元数据。
    // 故本分支只发 ETag / Cache-Control / Vary 三个（2026-10-18 复审 nixi-agent 记录性建议）。
    res.writeHead(304, { ETag: etagHeader(tag), 'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding' });
    return res.end();
  }
  if (body.length > 1024) {
    const chosen = pickEncoding(parseAcceptEncoding(res), ['br', 'gzip']);
    if (chosen) {
      const compressed = compressHtmlCached(tag, body, chosen);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        'ETag': etagHeader(tag),
        'Vary': 'Accept-Encoding',
        'Content-Encoding': chosen,
        'Content-Length': compressed.length,
      });
      return res.end(compressed);
    }
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    'ETag': etagHeader(tag),
    'Vary': 'Accept-Encoding',
    'Content-Length': body.length,
  });
  res.end(body);
}

export function parseLimit(value, fallback, maximum) {
  const limit = Number(value);
  if (!Number.isFinite(limit)) return fallback;
  return Math.min(Math.max(Math.trunc(limit), 1), maximum);
}

export function readJsonBody(req, maxBytesOrOpts = 1_000_000) {
  const maxBytes = typeof maxBytesOrOpts === 'object' && maxBytesOrOpts !== null
    ? (Number(maxBytesOrOpts.maxBytes) || 1_000_000)
    : maxBytesOrOpts;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    const settle = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.length;
      if (bytes > maxBytes) {
        chunks.length = 0;
        settle(reject, new Error('请求体超过上限'));
        if (typeof req.destroy === 'function') req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      const text = chunks.length ? Buffer.concat(chunks, bytes).toString('utf8') : '';
      try {
        settle(resolve, text ? JSON.parse(text) : {});
      } catch {
        settle(reject, new Error('请求体不是有效 JSON'));
      }
    });
    req.on('error', (err) => settle(reject, err));
    req.on('close', () => {
      if (!settled) settle(reject, new Error('请求连接已关闭'));
    });
  });
}
