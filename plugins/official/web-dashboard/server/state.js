export const CACHE_TTLS = Object.freeze({
  homeFavorites: 5 * 60_000,     // 首页收藏好友位置：数据变化不频繁，5 分钟
  avatars: 30 * 60_000,          // 我的模型（3 个限流请求 ~5s）：用户模型列表很少变，30 分钟
  moderation: 30 * 60_000,       // 屏蔽管理（2 个限流请求 ~5s）：屏蔽列表很少变，30 分钟
  favoriteWorlds: 30 * 60_000,   // 收藏世界（逐个查详情 ~7s）：30 分钟
  favoriteAvatars: 30 * 60_000,  // 收藏模型：30 分钟
  favoriteGroups: 30 * 60_000,   // 收藏分组：30 分钟
  favoriteFriends: 10 * 60_000,  // 收藏好友：10 分钟
  myGroups: 10 * 60_000,         // 我的群组：10 分钟
  groupInvites: 5 * 60_000,      // 群组邀请：5 分钟
  weeklyReport: 10 * 60_000,     // 周报：10 分钟
  recommendWorlds: 15 * 60_000,  // 世界推荐：15 分钟
  coPlay: 10 * 60_000,           // 最近一起玩（DB 聚合 7 天同屏）：10 分钟
  // 2026-11-17 第 199 轮：prints 此前**完全没有缓存**，每次走 VRChat API 实测 3.1-6.4s。
  // 前端 prints 视图因此是 23 个视图里最慢的（3155ms，98% 花在这个接口）。
  // 照片列表变化不频繁（只有用户在游戏里拍照才变）⇒ 30 分钟足够。
  prints: 30 * 60_000,
  // 2026-11-17 第 200 轮：gallery 与 prints 同型（同样无缓存，实测两次 8.1s / 10.4s）。
  gallery: 30 * 60_000,
  // 2026-11-17 第 201 轮：notifications 无缓存（实测 3.9s / 5.2s）。
  // 通知是时效性数据 ⇒ TTL 只能 30 秒，且**不做** stale-while-revalidate
  // （宁可多等一会儿，也不能让用户看到过期通知）。
  notifications: 30_000,
  // 2026-11-17 第 201 轮：player-list 无缓存（实测 13.2s / 10.4s）。
  // 它串行跑 3 次 API（/auth/user → /instances/... → friends）⇒ 慢。
  // 实例成员变化快（进进出出）⇒ TTL 只 15 秒。
  playerList: 15_000,
});

const PERSIST_KV_MAX = 500;

export function createDashboardState() {
  return {
    homeFavorites: { at: 0, data: null },
    avatars: { at: 0, data: null },
    moderation: { at: 0, data: null },
    favoriteWorlds: { at: 0, data: null },
    favoriteAvatars: { at: 0, data: null },
    favoriteGroups: { at: 0, data: null },
    favoriteFriends: { at: 0, data: null },
    myGroups: { at: 0, data: null },
    groupInvites: { at: 0, data: null },
    weeklyReport: { at: 0, data: null },
    recommendWorlds: { at: 0, data: null },
    coPlay: { at: 0, data: null },
    prints: { at: 0, data: null },
    gallery: { at: 0, data: null },
    notifications: { at: 0, data: null },
    playerList: { at: 0, data: null },
    worldRefillRunning: false,
    _inflight: new Map(),
    _kv: new Map(),
    _cacheTable: null,
  };
}

export function getCached(state, key) {
  const entry = state && state[key];
  const ttl = CACHE_TTLS[key];
  if (!entry || !ttl || !entry.data) return null;
  return Date.now() - entry.at < ttl ? entry.data : null;
}

export function getStale(state, key) {
  const entry = state && state[key];
  return (entry && entry.data) ? entry.data : null;
}

function writePersistentRow(state, key, val, at) {
  const table = state && state._cacheTable;
  if (!table) return;
  try {
    if (val === null || val === undefined) {
      table.run('DELETE FROM cache WHERE key = $k', { $k: key });
    } else {
      table.run(
        'INSERT OR REPLACE INTO cache (key, payload, updated_at) VALUES ($k, $p, $t)',
        { $k: key, $p: JSON.stringify(val), $t: at }
      );
    }
  } catch { /* ignore persistence failure */ }
}

export function setCached(state, key, data, at = Date.now()) {
  if (!state || !state[key]) throw new Error(`未知 Dashboard 缓存: ${key}`);
  state[key].at = at;
  state[key].data = data;
  if (state._kv) {
    if (data === null || data === undefined) state._kv.delete(key);
    else setBoundedMap(state._kv, key, { at, data }, PERSIST_KV_MAX);
  }
  writePersistentRow(state, key, data, at);
  return data;
}

export function attachPersistentCache(state, api) {
  if (!state || !api?.db || typeof api.db.table !== 'function') return state;
  if (!state._kv) state._kv = new Map();
  if (!state._inflight) state._inflight = new Map();
  try {
    const table = api.db.table('cache');
    table.exec('CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at INTEGER NOT NULL)');
    state._cacheTable = table;
    const rows = table.all('SELECT key, payload, updated_at FROM cache');
    for (const row of rows) {
      if (!row || !row.key) continue;
      let data;
      try { data = JSON.parse(row.payload); } catch { continue; }
      const at = Number(row.updated_at) || 0;
      setBoundedMap(state._kv, row.key, { at, data }, PERSIST_KV_MAX);
      if (Object.hasOwn(CACHE_TTLS, row.key) && Object.hasOwn(state, row.key) && state[row.key]) {
        state[row.key] = { at, data };
      }
    }
  } catch { /* safe fallback when DB unavailable */ }
  return state;
}

export function persistGet(state, key) {
  if (!state || !key) return null;
  if (state._kv) {
    const hit = state._kv.get(key);
    if (hit && hit.data !== null && hit.data !== undefined) return hit;
  }
  if (Object.hasOwn(CACHE_TTLS, key) && state[key] && state[key].data != null) {
    return { at: state[key].at, data: state[key].data };
  }
  if (state._cacheTable) {
    try {
      const row = state._cacheTable.get('SELECT payload, updated_at FROM cache WHERE key = $k', { $k: key });
      if (row) {
        const data = JSON.parse(row.payload);
        const at = Number(row.updated_at) || 0;
        if (!state._kv) state._kv = new Map();
        const entry = { at, data };
        setBoundedMap(state._kv, key, entry, PERSIST_KV_MAX);
        return entry;
      }
    } catch { /* ignore */ }
  }
  return null;
}

export function persistSet(state, key, val, at = Date.now()) {
  if (!state || !key) return val;
  if (!state._kv) state._kv = new Map();
  if (val === null || val === undefined) {
    state._kv.delete(key);
    if (Object.hasOwn(CACHE_TTLS, key) && state[key]) {
      state[key].at = 0;
      state[key].data = null;
    }
    writePersistentRow(state, key, null, 0);
    return null;
  }
  setBoundedMap(state._kv, key, { at, data: val }, PERSIST_KV_MAX);
  if (Object.hasOwn(CACHE_TTLS, key) && state[key]) {
    state[key].at = at;
    state[key].data = val;
  }
  writePersistentRow(state, key, val, at);
  return val;
}

export function singleflight(state, key, fn) {
  if (!state) return Promise.resolve().then(fn);
  const inflight = state._inflight || (state._inflight = new Map());
  if (inflight.has(key)) return inflight.get(key);
  const p = Promise.resolve().then(fn).finally(() => {
    if (inflight.get(key) === p) inflight.delete(key);
  });
  inflight.set(key, p);
  return p;
}

/**
 * 写入有上限的 Map（LRU 顺序：命中/重设移到尾部，超限先清理过期项再从头部淘汰）
 */
export function setBoundedMap(map, key, val, max = 200, ttlMs = 0) {
  if (map.has(key)) map.delete(key);
  if (ttlMs > 0 && map.size >= max) {
    const now = Date.now();
    for (const [k, v] of map) {
      if (v && typeof v.at === 'number' && now - v.at >= ttlMs) map.delete(k);
    }
  }
  while (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, val);
  return val;
}
