// API 封装：token 注入 + fetch/SSE（移植自旧 core.js）
const TOKEN_KEY = 'vrc_dashboard_token';
const token = new URLSearchParams(location.search).get('token') || sessionStorage.getItem(TOKEN_KEY) || '';
if (token) sessionStorage.setItem(TOKEN_KEY, token);
// 登录页使用：从 URL 读到的 token 立即清理 URL（防泄露在地址栏），值保留在 sessionStorage
try {
  if (new URLSearchParams(location.search).get('token') && typeof history !== 'undefined') {
    history.replaceState(null, '', location.pathname + location.hash);
  }
} catch { /* 测试环境无 history 时跳过 URL 清理 */ }

export const hasToken = () => !!getToken();
export function getToken() { return sessionStorage.getItem(TOKEN_KEY) || ''; }
export function setToken(t) {
  sessionStorage.setItem(TOKEN_KEY, t);
  clearRequestCaches();
}
export function clearToken() {
  try { sessionStorage.removeItem(TOKEN_KEY); } catch {}
  clearRequestCaches();
  try { window.dispatchEvent(new CustomEvent('vrc-auth-401')); } catch {}
}
// 401 → 清 token 并通知 App 显示登录页（会话过期/服务重启后 token 失效）
function handle401() {
  try { sessionStorage.removeItem(TOKEN_KEY); } catch {}
  clearRequestCaches();
  try { window.dispatchEvent(new CustomEvent('vrc-auth-401')); } catch {}
}

// ── 鉴权门探测（issue #213）──
// 服务未配置 VRC_MONITOR_AUTH_TOKEN 时 auth-guard 对全部请求放行，但登录门此前只看本地
// sessionStorage，于是本地单机用户必须凭空输入一个从未配置过的令牌才能进入面板。
// 这里用「裸探测」直接问服务端：受保护路由 200 → 无需令牌；401 → 需要令牌。
// 判定必须基于 HTTP 状态，不得复用 /health 的 auth.authenticated —— 那是 VRChat 账号的
// 登录态（账号未登录 / 处于 needsTotp 时为 false），与面板令牌是否有效无关。
// 2026-09-22 用户报：登录页（无令牌）仍在请求 /api/dashboard/overview
// 探针本身要打一个【受鉴权保护】的接口来判断是否需要令牌，但原实现指向的是**重数据接口** overview。
// 改用 /api/dashboard/me（本就存在、只回当前用户、同样受 auth-guard 保护 ⇒ 无令牌 401）
// 2026-11-17 第 108 轮：验证 token 不要打 /api/dashboard/me。
// 实测（浏览器内）：`fetch(/api/dashboard/me)` 冷缓存时 3931ms —— 因为该端点会
// 调 `loadMe()`，而 `loadMe` 内部打 VRChat `/auth/user`（限流队列，1-4 秒）。
// 但它只用来判断「token 有效吗」（200 / 401），完全不需要等那份完整数据。
// 改用轻量的 /api/dashboard/auth-probe（只回 ok/401，不打外部 API）。
const AUTH_PROBE_PATH = '/api/dashboard/auth-probe';

export async function probeAuthRequired(timeout = 15000) {
  const r = await fetch(AUTH_PROBE_PATH, { signal: AbortSignal.timeout(timeout) });
  if (r.status === 401) return true;
  if (r.ok) return false;
  throw new Error('HTTP ' + r.status);
}

export async function verifyToken(t, timeout = 20000) {
  const r = await fetch(AUTH_PROBE_PATH, {
    headers: { Authorization: 'Bearer ' + t },
    signal: AbortSignal.timeout(timeout),
  });
  if (r.ok) return true;
  if (r.status === 401) return false;
  throw new Error('HTTP ' + r.status);
}

// 令牌传输方式（issue #217）：普通请求一律走 Authorization 头——query 形态会进访问日志 /
// 反向代理日志 / 浏览器历史。唯一例外是 EventSource（SSE），它无法自定义请求头，故下面这个
// sseUrl() 只允许用于 openSse()（见 docs/DASHBOARD.md「访问」一节）。
export const authHeaders = () => (getToken() ? { Authorization: 'Bearer ' + getToken() } : {});
export const sseUrl = (p) => (getToken() ? `${p}${p.includes('?') ? '&' : '?'}token=${encodeURIComponent(getToken())}` : p);

// 统一错误信息：401 = 会话过期/服务未就绪（容器重启后 TOTP 自动登录自愈，稍等刷新即可）
// 2026-11-24：其余状态码原来只给「HTTP 500」这种裸码 —— 实测足迹页显示
// 「加载足迹失败：HTTP 500」，用户既不知道哪一环坏了，也不知道该不该重试。
// 按状态段给出可理解的说明，同时保留原始码便于对日志。
const errMsg = (r) => {
  const code = r.status;
  if (code === 401) return '会话过期或服务未就绪（容器重启中会自动恢复，稍后重试）';
  if (code === 403) return '没有权限访问该数据（HTTP 403，可能是登录态失效或该资源不可见）';
  if (code === 404) return '接口不存在（HTTP 404，可能是版本不匹配，检查服务是否需要更新）';
  if (code === 408) return '服务端等待请求超时（HTTP 408，稍后重试）';
  if (code === 429) return '请求太频繁，被服务端限流（HTTP 429，稍等一会儿再试）';
  if (code >= 500) return '服务端出错（HTTP ' + code + '，请查看服务端日志）';
  if (code >= 400) return '请求被拒绝（HTTP ' + code + '）';
  return 'HTTP ' + code;
};

// 2026-11-24：fetch 自身的失败（连接中断 / DNS 失败 / 超时）抛的是浏览器英文串
// "Failed to fetch" / "signal timed out"，各视图又会把它拼进中文提示
// （实测足迹页显示「加载足迹失败：Failed to fetch」）。在**网络层统一翻译一次**，
// 上层不必逐处判断，用户也不会在中文界面里看到浏览器内部措辞。
function humanizeFetchError(e) {
  const msg = String((e && e.message) || e || '');
  if (/timed?\s*out|TimeoutError/i.test(msg) || (e && e.name === 'TimeoutError')) return '请求超时，服务没有在预期时间内回应';
  if (/Failed to fetch|NetworkError|Load failed|Network request failed/i.test(msg)) return '网络不可达（连接被中断或服务未启动）';
  if (/JSON|Unexpected token|Unexpected end/i.test(msg)) return '服务返回的数据格式异常';
  return msg || '请求失败';
}

const inflightGets = new Map();
const cacheMap = new Map();   // path -> { at, data }

function clearRequestCaches() {
  inflightGets.clear();
  cacheMap.clear();
}

export async function get(p, timeout = 25000) {
  if (inflightGets.has(p)) return inflightGets.get(p);
  const req = (async () => {
    let r;
    try {
      r = await fetch(p, { headers: authHeaders(), signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      throw new Error(humanizeFetchError(e));
    }
    if (!r.ok) { if (r.status === 401) handle401(); throw new Error(errMsg(r)); }
    try {
      return await r.json();
    } catch (e) {
      throw new Error(humanizeFetchError(e));
    }
  })().finally(() => {
    inflightGets.delete(p);
  });
  inflightGets.set(p, req);
  return req;
}

export async function post(p, body = {}, timeout = 25000) {
  let r;
  try {
    r = await fetch(p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    // 与 get 同一套翻译：写操作失败同样不该把 "Failed to fetch" 拼进中文提示。
    throw new Error(humanizeFetchError(e));
  }
  if (!r.ok) { if (r.status === 401) handle401(); throw new Error(errMsg(r)); }
  try {
    return await r.json();
  } catch (e) {
    throw new Error(humanizeFetchError(e));
  }
}

// 读接口 TTL 缓存（60s）：轮询型/重复加载的视图（动态、好友、概览等）避免重复请求。
// 写操作（post）后调用 invalidateCache(path) 强制下次刷新。
const CACHE_TTL = 60_000;
const MAX_CACHE_ENTRIES = 128;

export async function getCached(p, timeout = 25000) {
  const hit = cacheMap.get(p);
  if (hit && Date.now() - hit.at < CACHE_TTL) {
    cacheMap.delete(p);
    cacheMap.set(p, hit);
    return hit.data;
  }
  const data = await get(p, timeout);
  if (cacheMap.has(p)) cacheMap.delete(p);
  if (cacheMap.size >= MAX_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of cacheMap) {
      if (now - v.at >= CACHE_TTL) cacheMap.delete(k);
    }
    while (cacheMap.size >= MAX_CACHE_ENTRIES) {
      const oldest = cacheMap.keys().next().value;
      if (oldest === undefined) break;
      cacheMap.delete(oldest);
    }
  }
  cacheMap.set(p, { at: Date.now(), data });
  return data;
}

export function invalidateCache(p) {
  if (p) { cacheMap.delete(p); return; }
  cacheMap.clear();
}

export function openSse(onEvent, onStatus) {
  try {
    const es = new EventSource(sseUrl('/api/dashboard/stream'));
    es.onopen = () => onStatus && onStatus('connected');
    es.onmessage = (m) => {
      try {
        const d = JSON.parse(m.data);
        if (d.type === 'event' && d.event) onEvent && onEvent(d.event);
      } catch {}
    };
    es.onerror = () => onStatus && onStatus('reconnecting');
    return es;
  } catch {
    return null;
  }
}

// VRChat 图片统一走路由器代理（浏览器直连 api.vrchat.cloud 可能被墙/无法访问），
// 代理 URL 带 token 通过鉴权；非 VRChat 域名原样返回。
const IMG_HOSTS = ['api.vrchat.cloud', 'd348imysud55la.cloudfront.net', 'assets.vrchat.com', 'files.vrchat.cloud'];
export function imgUrl(url) {
  if (!url) return '';
  if (String(url).startsWith('/api/dashboard/image-proxy')) return url;
  try {
    const u = new URL(url);
    const ok = IMG_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith('.' + h));
    if (!ok) return url;
  } catch {
    return url;
  }
  return `/api/dashboard/image-proxy?url=${encodeURIComponent(url)}`;   // 不带 token：auth-guard 对 image-proxy 无条件豁免（GET），服务端该路由也不校验令牌（issue #217 审核 ⚠️）
}
