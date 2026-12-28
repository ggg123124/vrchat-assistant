/**
 * HTTP 服务器 — MCP SSE 端点 + 健康检查
 *
 * 提供 McpSession 管理、SSE 响应辅助、HTTP 服务器创建与请求路由。
 */

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { ctx, log } from './server-context.js';
import { getLogger, getLoggerInfo } from './logger.js';
import { getExtStats } from './ext-log.js';
import * as registry from './registry.js';

/**
 * 组装 /health 响应体（review #187 💡E：独立导出以便单测——不依赖请求上下文，仅用传入的运行时对象）。
 * 关键约束：插件上报只能落 `extras` 段（键空间按插件名隔离），不得参与核心字段命名空间，
 * 否则插件可覆盖 auth/plugins 等字段（issue #59 的认证语义保护）。
 */
export function buildHealthStatus({ ctx: c, storage, rateLimiter, wsManager, friendState, eventPipeline, serverState }) {
  const startMs = typeof serverState.started === 'number'
    ? serverState.started
    : Date.parse(String(serverState.started || ''));
  const uptime = Number.isFinite(startMs)
    ? Math.max(0, Math.floor((Date.now() - startMs) / 1000))
    : 0;
  return {
    ok: true,
    // needsTotp 状态下账号并未真正登录（运行期 401 需 TOTP），即使 authUser 仍保留上次缓存，
    // 也必须报 authenticated:false 并暴露 needsTotp，避免 /health 误报已认证（issue #59）
    auth: serverState.authUser && !serverState.needsTotp
      ? { authenticated: true, user: serverState.authUser }
      : { authenticated: false, needsOtp: serverState.needsOtp, needsTotp: serverState.needsTotp },
    totpAutoEnabled: !!(c.api?.totpFetcher),
    db: storage.getStats(),
    rateLimiter: rateLimiter.getStats(),
    // 日志配置快照（只读、只增字段）：暴露当前级别/格式/落盘路径/文件与 console 开关/
    // syslog 前缀，便于排查「日志写到哪、为什么 journalctl 里没有/重复」。
    logging: getLoggerInfo(),
    // 外部调用可观测性（只增字段）：VRChat API 客户端统计 + 外部服务失败/兜底统计。
    // 设计：失败/超时/重试明细在 ops_log（get_ops_log kind=api|ext），此处只给聚合快照，
    // payload 保持轻量（topFailures 限 5 条、不带堆栈）。
    api: {
      client: c.api?.getApiStats ? c.api.getApiStats() : null,
      ext: getExtStats(),
    },
    ws: wsManager?.getState(),
    friendState: friendState?.getStats(),
    eventPipeline: eventPipeline?.getStats(),
    plugins: c.pluginLoader?.getStatus() || [],
    // 插件侧运行态扩展（issue #186）：按插件名隔离，位于 extras 段内，不参与核心字段命名空间
    extras: c.healthExtras || {},
    uptime,
  };
}

// 命名日志：MCP 协议层（JSON-RPC 往返），请求日志默认降为 debug 级避免 ping/keepalive 刷屏
const logMCP = getLogger('mcp');
const logApp = getLogger('app');

// ── MCP 会话管理（有界容量 + TTL 过期 + LRU 淘汰）──
const DEFAULT_MCP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MCP_MAX_SESSIONS = 200;
const DEFAULT_MCP_MAX_BODY_BYTES = 1_000_000;

function parsePositiveIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const t = Math.trunc(n);
  return t > 0 ? t : fallback;
}

const sessions = new Map();

class McpSession {
  constructor(now = Date.now()) {
    this.id = randomUUID();
    this.initialized = false;
    this.lastAccessedAt = now;
  }
}

function pruneExpiredSessions(now, ttlMs) {
  for (const [id, session] of sessions) {
    if (now - session.lastAccessedAt >= ttlMs) {
      sessions.delete(id);
    }
  }
}

function getOrCreateSession(sessionId, now = Date.now()) {
  const ttlMs = parsePositiveIntEnv('VRC_MONITOR_MCP_SESSION_TTL_MS', DEFAULT_MCP_SESSION_TTL_MS);
  const maxSessions = parsePositiveIntEnv('VRC_MONITOR_MCP_MAX_SESSIONS', DEFAULT_MCP_MAX_SESSIONS);
  pruneExpiredSessions(now, ttlMs);

  if (sessionId && sessions.has(sessionId)) {
    const existing = sessions.get(sessionId);
    existing.lastAccessedAt = now;
    // 刷新 LRU 顺序：删除并重新插入到 Map 尾部
    sessions.delete(sessionId);
    sessions.set(sessionId, existing);
    return existing;
  }

  while (sessions.size >= maxSessions) {
    const oldestId = sessions.keys().next().value;
    if (!oldestId) break;
    sessions.delete(oldestId);
  }

  const s = new McpSession(now);
  sessions.set(s.id, s);
  return s;
}

export function getMcpSessionCount() {
  return sessions.size;
}

export function clearMcpSessions() {
  sessions.clear();
}

// ── SSE 响应辅助 ──
// 安全：凡可能携带动态文本（异常信息 / 请求派生片段 / 工具输出）的响应一律显式禁用内容嗅探——
// 响应缺 Content-Type 或仅靠嗅探时，浏览器可能把文本按 HTML 渲染（CodeQL #21 js/xss-through-exception 同族）。
const NOSNIFF = { 'X-Content-Type-Options': 'nosniff' };

export function sendSSE(res, events, sessionId) {
  if (res.headersSent) return;
  let body = '';
  for (const event of events) {
    body += `data: ${JSON.stringify(event)}\n\n`;
  }
  const headers = {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Content-Length': Buffer.byteLength(body),
    ...NOSNIFF,
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  res.writeHead(200, headers);
  res.end(body);
}

export function sendError(res, id, message) {
  sendSSE(res, [{
    jsonrpc: '2.0', id,
    error: { code: -32603, message },
  }]);
}

// ── 鉴权 fail-closed ──
// 读取当前生效的鉴权 token：优先 core.authConfig 服务（start-monitor.js 提供，
// 读 VRC_MONITOR_AUTH_TOKEN / VRC_MONITOR_API_KEY），服务缺失时回退环境变量。
function getConfiguredAuthToken() {
  try {
    if (ctx.pluginLoader?.hasService?.('core.authConfig')) {
      const cfg = ctx.pluginLoader.consume('core.authConfig');
      if (cfg?.token) return cfg.token;
    }
  } catch { /* 服务异常按未配置处理 */ }
  return process.env.VRC_MONITOR_AUTH_TOKEN || process.env.VRC_MONITOR_API_KEY || null;
}

function authFailClosedBody() {
  return JSON.stringify({
    error: 'Unauthorized',
    message: '鉴权已启用但 http.authenticate 服务不可用（auth-guard 插件缺失或加载失败），fail-closed 拒绝访问',
  });
}

// ── 请求路由 ──
async function handleRequest(req, res) {
  const { storage, rateLimiter, wsManager, friendState, eventPipeline, serverState, paths } = ctx;
  const pathname = (req.url || '').split('?')[0];

  // ── 全局 HTTP 鉴权中间件（由 auth-guard 插件或环境配置提供）──
  // fail-closed：token 已配置但 http.authenticate 服务缺失（auth-guard 缺失/加载失败/热重载中被卸载）
  // → 一律 401 拒绝，绝不放行。fail-open 仅限「未配置 token」的开发场景。
  if (getConfiguredAuthToken() && !ctx.pluginLoader?.hasService?.('http.authenticate')) {
    const errBody = authFailClosedBody();
    res.writeHead(401, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(errBody),
      'WWW-Authenticate': 'Bearer error="invalid_token"',
      ...NOSNIFF,
    });
    res.end(errBody);
    return;
  }
  if (ctx.pluginLoader?.hasService('http.authenticate')) {
    const authResult = ctx.pluginLoader.consume('http.authenticate', req);
    if (!authResult || !authResult.ok) {
      const errBody = JSON.stringify({ error: 'Unauthorized', message: authResult?.message || 'Invalid or missing API token' });
      res.writeHead(401, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(errBody),
        'WWW-Authenticate': 'Bearer error="invalid_token"',
        ...NOSNIFF,
      });
      res.end(errBody);
      return;
    }
  }

  // ── 浏览器 CSRF 防护（仅未配置 token 时生效；curl/MCP/无 Origin 请求不受影响）──
  const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);
  if (!getConfiguredAuthToken() && STATE_CHANGING_METHODS.has(req.method)) {
    const rawSecFetch = req.headers['sec-fetch-site'];
    const secFetchSite = String(Array.isArray(rawSecFetch) ? rawSecFetch[0] : (rawSecFetch || '')).trim().toLowerCase();
    const rawOrigin = req.headers.origin;
    const origin = String(Array.isArray(rawOrigin) ? rawOrigin[0] : (rawOrigin || '')).trim();
    const rawHost = req.headers.host;
    const host = String(Array.isArray(rawHost) ? rawHost[0] : (rawHost || '')).trim().toLowerCase();
    let crossOrigin = secFetchSite === 'cross-site';
    if (!crossOrigin && origin) {
      if (origin.toLowerCase() === 'null') {
        crossOrigin = true;
      } else {
        try {
          const originHost = new URL(origin).host.toLowerCase();
          if (!host || originHost !== host) crossOrigin = true;
        } catch {
          crossOrigin = true;
        }
      }
    }
    if (crossOrigin) {
      const errBody = JSON.stringify({ error: 'Forbidden', message: '拒绝跨站状态变更请求（CSRF 防护）' });
      res.writeHead(403, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(errBody),
        ...NOSNIFF,
      });
      res.end(errBody);
      return;
    }
  }

  // ── 插件注册的 HTTP 路由（api.http.registerRoute）──
  // 在鉴权中间件之后分发：插件路由与 /health、/mcp 同级，按 method+path 精确匹配。
  const route = ctx.httpRoutes?.get(`${req.method} ${pathname}`);
  if (route) {
    try {
      await route.handler(req, res);
    } catch (err) {
      logApp.error(`插件 HTTP 路由失败 [${route.pluginName} ${pathname}]: ${err.message}`, { stack: err.stack, pathname, pluginName: route.pluginName });
      if (!res.headersSent) {
        const body = JSON.stringify({ error: 'Internal Server Error', message: err.message });
        res.writeHead(500, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...NOSNIFF });
        res.end(body);
      }
    }
    return;
  }

  // Health check
  if (req.method === 'GET' && pathname === '/health') {
    const status = buildHealthStatus({ ctx, storage, rateLimiter, wsManager, friendState, eventPipeline, serverState });
    const body = JSON.stringify(status, null, 2);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...NOSNIFF });
    res.end(body);
    return;
  }

  // MCP GET 流：本服务不推送 server→client 消息，按 MCP Streamable HTTP 规范必须
  // 「返回 text/event-stream」或「返回 405」——**曾经返回 200+空 SSE 并立即 end**，
  // 导致合规客户端（如 MCP Python SDK / Hermes）判定流断开并**每 1000ms 无限重连**，
  // 刷屏日志「GET stream disconnected, reconnecting in 1000ms...」（用户实测反馈）。
  // SDK 行为：405 会计入重连尝试（上限 2 次后停止）；200+立即结束则 attempt 归零 → 死循环。
  if (req.method === 'GET' && pathname === '/mcp') {
    res.writeHead(405, { 'Allow': 'POST, DELETE', 'Content-Type': 'application/json', ...NOSNIFF });
    res.end(JSON.stringify({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'This MCP server does not offer a server-initiated SSE stream; use POST for requests (DELETE to end the session).' },
      id: null,
    }));
    return;
  }

  // MCP session termination（SDK 关闭连接时调用，2026-08-17 加：之前 404 导致客户端 warning）
  if (req.method === 'DELETE' && pathname === '/mcp') {
    const rawId = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(rawId) ? rawId[0] : rawId;
    if (sessionId) {
      sessions.delete(sessionId);
    }
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== 'POST' || pathname !== '/mcp') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...NOSNIFF });
    res.end('Not Found');
    return;
  }

  const maxBodyBytes = parsePositiveIntEnv('VRC_MONITOR_MCP_MAX_BODY_BYTES', DEFAULT_MCP_MAX_BODY_BYTES);
  const chunks = [];
  let totalBytes = 0;
  let tooLarge = false;

  const rejectTooLarge = () => {
    if (tooLarge) return;
    tooLarge = true;
    chunks.length = 0;
    if (!res.headersSent) {
      const errBody = JSON.stringify({
        error: 'Payload Too Large',
        message: `MCP 请求体超过上限（${maxBodyBytes} 字节）`,
      });
      res.writeHead(413, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(errBody),
        'Connection': 'close',
        ...NOSNIFF,
      });
      res.end(errBody, () => {
        if (!req.destroyed) req.destroy();
      });
    } else if (!req.destroyed) {
      req.destroy();
    }
  };

  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBodyBytes) {
    rejectTooLarge();
    return;
  }

  req.on('data', (chunk) => {
    if (tooLarge) return;
    const len = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
    totalBytes += len;
    if (totalBytes > maxBodyBytes) {
      rejectTooLarge();
      return;
    }
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  req.on('error', (err) => {
    if (tooLarge) return;
    log(`Request stream error: ${err.message}`);
  });
  req.on('end', async () => {
    if (tooLarge) return;
    try {
      const body = Buffer.concat(chunks).toString('utf-8');
      chunks.length = 0;
      const rpc = JSON.parse(body);
      const rawId = req.headers['mcp-session-id'];
      const sessionId = Array.isArray(rawId) ? rawId[0] : rawId;
      const session = getOrCreateSession(sessionId);
      logMCP.debug(`MCP ${rpc?.method || '?'} ${body.slice(0, 60)}...`);
      await handleRpc(rpc, session, res);
    } catch (err) {
      log(`Parse error: ${err.message}`);
      sendError(res, null, 'Parse error: ' + err.message);
    }
  });
}

// ── MCP JSON-RPC 协议分发 ──
async function handleRpc(rpc, session, res) {
  if (!rpc || typeof rpc !== 'object' || Array.isArray(rpc)) {
    sendSSE(res, [{
      jsonrpc: '2.0', id: null,
      error: { code: -32602, message: 'Invalid params: JSON-RPC request must be an object' },
    }], session.id);
    return;
  }
  const { id, method, params } = rpc;

  switch (method) {
    case 'initialize': {
      session.initialized = true;
      sendSSE(res, [{
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'vrc-monitor', version: '1.14.0' },
        },
      }], session.id);
      break;
    }

    case 'notifications/initialized':
      sendSSE(res, [], session.id);
      break;

    case 'ping':
      // MCP 协议要求：ping 必须返回 JSON-RPC 结果，否则客户端 keepalive 判定连接不健康
      sendSSE(res, [{ jsonrpc: '2.0', id, result: {} }], session.id);
      break;

    case 'tools/list': {
      sendSSE(res, [{
        jsonrpc: '2.0', id,
        result: { tools: registry.listTools() },
      }], session.id);
      break;
    }

    case 'tools/call': {
      if (!params || typeof params !== 'object' || Array.isArray(params) || typeof params.name !== 'string' || !params.name) {
        sendSSE(res, [{
          jsonrpc: '2.0', id: id ?? null,
          error: { code: -32602, message: 'Invalid params: tools/call requires object params with non-empty string name' },
        }], session.id);
        return;
      }
      const { name, arguments: args } = params;
      try {
        const result = await registry.dispatch(name, args);
        sendSSE(res, [{
          jsonrpc: '2.0', id,
          result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] },
        }], session.id);
      } catch (err) {
        logApp.error(`工具调用失败 [${name}]: ${err.message}`, { stack: err.stack, name });
        sendError(res, id, err.message);
      }
      break;
    }

    default:
      // 未实现的方法：带 id 的请求必须返回 -32601 Method not found，
      // 空响应会让客户端等不到匹配响应而挂起
      if (id === undefined) {
        sendSSE(res, [], session.id);
      } else {
        sendSSE(res, [{ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }], session.id);
      }
  }
}

// ── 服务器创建 ──
export function createServer() {
  const { PORT } = ctx.paths;

  // 鉴权 fail-closed 启动期阻断：token 已配置但 http.authenticate 服务不存在
  // （auth-guard 插件缺失或加载失败）→ 拒绝创建服务器。监听 0.0.0.0 + 有 token 却无鉴权
  // = 危险配置，绝不能 fail-open；未配置 token 的开发场景不受影响。
  if (getConfiguredAuthToken() && !ctx.pluginLoader?.hasService?.('http.authenticate')) {
    throw new Error(
      '鉴权 fail-closed：已配置 VRC_MONITOR_AUTH_TOKEN（或 VRC_MONITOR_API_KEY），' +
      '但 http.authenticate 服务不存在（auth-guard 插件缺失或加载失败）。' +
      '为安全起见拒绝启动：请检查 plugins/official/auth-guard 插件状态，或移除鉴权 token 配置。'
    );
  }

  const server = http.createServer(async (req, res) => {
    try {
      await handleRequest(req, res);
    } catch (err) {
      log(` Unhandled: ${err.message}`);
      if (!res.headersSent) {
        // 安全（CodeQL #21 js/xss-through-exception）：异常文本可能含请求派生的片段，
        // 而原 writeHead(502) 未声明 Content-Type → 浏览器会按内容嗅探成 HTML 渲染。
        // 故不再回显异常文本：固定文案 + 显式 text/plain + nosniff；细节仍进日志（留痕不静默）。
        try {
          res.writeHead(502, {
            'Content-Type': 'text/plain; charset=utf-8',
            ...NOSNIFF,
          });
          res.end('Bad Gateway：内部错误（详见服务日志）');
        } catch {}
      }
    }
  });

  server.on('clientError', (err, socket) => {
    if (socket.writable) {
      try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch {}
    }
  });

  // 端口冲突 → 立即退出（防双实例并存互抢 OTP 验证码，issue #49）
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      log(`[失败] 端口 ${PORT} 已被占用，请检查是否有旧进程残留`);
      log('   检测到监控服务可能已在运行，本进程立即退出，避免双实例并存互抢 OTP 验证码');
      process.exit(1);
    } else {
      log(`[失败] 服务器错误: ${err.message}`);
    }
  });

  return server;
}
