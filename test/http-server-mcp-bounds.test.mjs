/**
 * test/http-server-mcp-bounds.test.mjs — MCP 会话生命周期与请求体上限回归测试
 *
 * 覆盖：
 *   1. DELETE /mcp 携带 Mcp-Session-Id 时真正从 sessions 中删除会话（后续请求不会复用旧会话）
 *   2. sessions Map 受 VRC_MONITOR_MCP_MAX_SESSIONS 上限约束并按 LRU 淘汰最久未访问会话
 *   3. sessions Map 受 VRC_MONITOR_MCP_SESSION_TTL_MS 过期清理，超时会话被移除
 *   4. POST /mcp 超过 VRC_MONITOR_MCP_MAX_BODY_BYTES（含 chunked 与 Content-Length 场景）返回 HTTP 413
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer, getMcpSessionCount, clearMcpSessions } from '../core/http-server.js';
import { ctx } from '../core/server-context.js';
import { RateLimiter } from '../core/rate-limiter.js';

const ENV_KEYS = [
  'VRC_MONITOR_AUTH_TOKEN',
  'VRC_MONITOR_API_KEY',
  'VRC_MONITOR_MCP_SESSION_TTL_MS',
  'VRC_MONITOR_MCP_MAX_SESSIONS',
  'VRC_MONITOR_MCP_MAX_BODY_BYTES',
];

async function withServer(envOverrides, fn) {
  const savedEnv = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  Object.assign(process.env, envOverrides || {});
  clearMcpSessions();

  ctx.storage = { getStats: () => ({ events: 1, friends: 1, world_cache: 0 }) };
  ctx.rateLimiter = new RateLimiter();
  ctx.serverState = { started: Date.now(), authUser: null, needsOtp: false, needsTotp: false };
  ctx.paths = { PORT: 0, HOST: '127.0.0.1' };
  ctx.httpRoutes = new Map();
  ctx.pluginLoader = { getStatus: () => [], hasService: () => false, consume: () => ({ token: null }) };

  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const request = (urlPath, options = {}) => new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${port}${urlPath}`, options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        data: Buffer.concat(chunks).toString('utf-8'),
        headers: res.headers,
      }));
    });
    req.on('error', reject);
    if (options.chunks) {
      for (const c of options.chunks) req.write(c);
    } else if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });

  try {
    return await fn(request);
  } finally {
    clearMcpSessions();
    await new Promise((r) => server.close(r));
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
}

function mcpPingBody(id = 1) {
  return JSON.stringify({ jsonrpc: '2.0', id, method: 'ping', params: {} });
}

test('DELETE /mcp 携带 mcp-session-id 删除对应会话，后续请求分配新会话 ID', async () => {
  await withServer({}, async (request) => {
    const init = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(init.status, 200);
    const sid = init.headers['mcp-session-id'];
    assert.ok(sid);
    assert.equal(getMcpSessionCount(), 1);

    const pingSame = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sid },
      body: mcpPingBody(2),
    });
    assert.equal(pingSame.headers['mcp-session-id'], sid, '有效会话应被复用');

    const del = await request('/mcp', {
      method: 'DELETE',
      headers: { 'Mcp-Session-Id': sid },
    });
    assert.equal(del.status, 204);
    assert.equal(getMcpSessionCount(), 0, 'DELETE 后会话应从 Map 中移除');

    const afterDel = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sid },
      body: mcpPingBody(3),
    });
    assert.notEqual(afterDel.headers['mcp-session-id'], sid, '已删除会话 ID 不得再被复用');
    assert.equal(getMcpSessionCount(), 1);
  });
});

test('sessions Map 按 VRC_MONITOR_MCP_MAX_SESSIONS 执行 LRU 淘汰', async () => {
  await withServer({ VRC_MONITOR_MCP_MAX_SESSIONS: '2' }, async (request) => {
    const r1 = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: mcpPingBody(1),
    });
    const s1 = r1.headers['mcp-session-id'];

    const r2 = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: mcpPingBody(2),
    });
    const s2 = r2.headers['mcp-session-id'];
    assert.equal(getMcpSessionCount(), 2);

    // 刷新 s1 的活跃时间，使 s2 成为最久未访问（LRU）
    const touchS1 = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': s1 },
      body: mcpPingBody(3),
    });
    assert.equal(touchS1.headers['mcp-session-id'], s1);

    // 创建第 3 个会话 s3，应淘汰 s2 而保留 s1
    const r3 = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: mcpPingBody(4),
    });
    const s3 = r3.headers['mcp-session-id'];
    assert.equal(getMcpSessionCount(), 2, '会话数不得超过 maxSessions=2');

    // 验证 s1 仍存活（不会被新分配），而 s2 已被淘汰（重新分配）
    const checkS1 = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': s1 },
      body: mcpPingBody(5),
    });
    assert.equal(checkS1.headers['mcp-session-id'], s1, '最近访问的 s1 应保留');

    const checkS2 = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': s2 },
      body: mcpPingBody(6),
    });
    assert.notEqual(checkS2.headers['mcp-session-id'], s2, '最久未访问的 s2 应被 LRU 淘汰');
    assert.notEqual(s3, s2);
  });
});

test('sessions Map 按 VRC_MONITOR_MCP_SESSION_TTL_MS 自动清理过期会话', async () => {
  await withServer({ VRC_MONITOR_MCP_SESSION_TTL_MS: '60' }, async (request) => {
    const r1 = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: mcpPingBody(1),
    });
    const s1 = r1.headers['mcp-session-id'];
    assert.equal(getMcpSessionCount(), 1);

    await new Promise((r) => setTimeout(r, 100));

    const r2 = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': s1 },
      body: mcpPingBody(2),
    });
    assert.notEqual(r2.headers['mcp-session-id'], s1, '过期会话不得被复用');
    assert.equal(getMcpSessionCount(), 1, '过期会话被清理后仅保留新会话');
  });
});

test('POST /mcp 超过 VRC_MONITOR_MCP_MAX_BODY_BYTES 返回 HTTP 413（流式分片与声明长度均拦截）', async () => {
  await withServer({ VRC_MONITOR_MCP_MAX_BODY_BYTES: '128' }, async (request) => {
    const okRes = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: mcpPingBody(1),
    });
    assert.equal(okRes.status, 200, '阈值内请求应正常 200');

    // 1) 声明了超限 Content-Length
    const bigPayload = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping', params: { pad: 'a'.repeat(200) } });
    const res413Direct = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bigPayload) },
      body: bigPayload,
    });
    assert.equal(res413Direct.status, 413);
    assert.equal(res413Direct.headers['x-content-type-options'], 'nosniff');
    assert.match(res413Direct.data, /Payload Too Large/);

    // 2) 分片传输（无 Content-Length，逐片累计超过阈值）
    const res413Chunked = await request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      chunks: [
        Buffer.from('{"jsonrpc":"2.0","id":3,"method":"ping","params":{"pad":"'),
        Buffer.from('b'.repeat(90)),
        Buffer.from('c'.repeat(90) + '"}}'),
      ],
    });
    assert.equal(res413Chunked.status, 413);
    assert.match(res413Chunked.data, /128/);
  });
});

test('环境变量配置为 (0, 1) 小数或非法值时回落默认正整数阈值（不截断为 0）', async () => {
  await withServer(
    {
      VRC_MONITOR_MCP_MAX_SESSIONS: '0.5',
      VRC_MONITOR_MCP_SESSION_TTL_MS: '0.5',
      VRC_MONITOR_MCP_MAX_BODY_BYTES: '0.5',
    },
    async (request) => {
      const r1 = await request('/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: mcpPingBody(1),
      });
      assert.equal(r1.status, 200);
      const s1 = r1.headers['mcp-session-id'];
      assert.ok(s1);

      const r2 = await request('/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: mcpPingBody(2),
      });
      assert.equal(r2.status, 200);
      const s2 = r2.headers['mcp-session-id'];
      assert.ok(s2);
      assert.notEqual(s2, s1);
      assert.equal(getMcpSessionCount(), 2, '0.5 应回落默认 maxSessions=200 而非截断为 0');

      const r1Again = await request('/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': s1 },
        body: mcpPingBody(3),
      });
      assert.equal(r1Again.status, 200);
      assert.equal(r1Again.headers['mcp-session-id'], s1, '0.5 TTL 应回落默认 24h，首会话应保留');
    }
  );
});
