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
const PERSIST_DB_CAP = 200;
const PERSIST_DB_PRUNE_THRESHOLD = 250;

export function isCacheablePayload(val) {
  return val != null && !(typeof val === 'object' && (val.error || val.ok === false));
}

function escapeLike(str) {
  return String(str).replace(/[\\%_]/g, '\\$&');
}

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
    _dbRowCount: 0,
    _dbWritesSincePrune: 0,
    _log: null,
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

function prunePersistentTable(state) {
  const table = state && state._cacheTable;
  if (!table) return;
  try {
    const cntRow = table.get('SELECT COUNT(*) AS n FROM cache');
    const total = Number(cntRow && cntRow.n) || 0;
    if (total > PERSIST_DB_CAP) {
      table.run(
        'DELETE FROM cache WHERE key NOT IN (SELECT key FROM cache ORDER BY updated_at DESC LIMIT $cap)',
        { $cap: PERSIST_DB_CAP }
      );
      state._dbRowCount = PERSIST_DB_CAP;
      state._log?.(`[dashboard] 持久化缓存表超限，已按 updated_at 裁剪至 ${PERSIST_DB_CAP} 行（原 ${total} 行）`);
    } else {
      state._dbRowCount = total;
    }
    state._dbWritesSincePrune = 0;
  } catch { /* ignore prune failure */ }
}

function writePersistentRow(state, key, val, at) {
  const table = state && state._cacheTable;
  if (!table) return;
  try {
    if (val === null || val === undefined) {
      table.run('DELETE FROM cache WHERE key = $k', { $k: key });
      state._dbRowCount = Math.max(0, (state._dbRowCount || 0) - 1);
    } else {
      table.run(
        'INSERT OR REPLACE INTO cache (key, payload, updated_at) VALUES ($k, $p, $t)',
        { $k: key, $p: JSON.stringify(val), $t: at }
      );
      state._dbWritesSincePrune = (state._dbWritesSincePrune || 0) + 1;
      if (state._dbWritesSincePrune >= PERSIST_DB_PRUNE_THRESHOLD
        || (state._dbRowCount || 0) + state._dbWritesSincePrune > PERSIST_DB_PRUNE_THRESHOLD) {
        prunePersistentTable(state);
      }
    }
  } catch { /* ignore persistence failure */ }
}

export function invalidateCachePrefix(state, baseKey) {
  if (!state || !baseKey) return;
  const prefix = `${baseKey}:`;
  if (Object.hasOwn(CACHE_TTLS, baseKey) && state[baseKey]) {
    state[baseKey].at = 0;
    state[baseKey].data = null;
  }
  if (state._kv) {
    for (const k of [...state._kv.keys()]) {
      if (k === baseKey || k.startsWith(prefix)) state._kv.delete(k);
    }
  }
  const table = state._cacheTable;
  if (table) {
    try {
      table.run(
        "DELETE FROM cache WHERE key = $k OR key LIKE $p ESCAPE '\\'",
        { $k: baseKey, $p: `${escapeLike(prefix)}%` }
      );
      prunePersistentTable(state);
    } catch { /* ignore persistence failure */ }
  }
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
  state._log = typeof api?.log === 'function' ? api.log.bind(api) : null;
  try {
    const table = api.db.table('cache');
    table.exec('CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at INTEGER NOT NULL)');
    state._cacheTable = table;
    const rows = table.all('SELECT key, payload, updated_at FROM cache ORDER BY updated_at DESC');
    const kept = [];
    let corruptRemoved = 0;
    for (const row of rows) {
      if (!row || !row.key) continue;
      let data;
      try {
        data = JSON.parse(row.payload);
      } catch {
        try { table.run('DELETE FROM cache WHERE key = $k', { $k: row.key }); } catch { /* ignore */ }
        corruptRemoved++;
        state._log?.(`[dashboard] 已清理损坏的持久化缓存行: ${row.key}`);
        continue;
      }
      const at = Number(row.updated_at) || 0;
      if (kept.length < PERSIST_DB_CAP) {
        kept.push({ key: row.key, at, data });
      }
    }
    const validTotal = rows.length - corruptRemoved;
    if (validTotal > PERSIST_DB_CAP) {
      try {
        table.run(
          'DELETE FROM cache WHERE key NOT IN (SELECT key FROM cache ORDER BY updated_at DESC LIMIT $cap)',
          { $cap: PERSIST_DB_CAP }
        );
        state._log?.(`[dashboard] 启动时已裁剪持久化缓存表至 ${PERSIST_DB_CAP} 行（原有效 ${validTotal} 行）`);
      } catch { /* ignore */ }
    }
    // 逆序插入 _kv 以保持 LRU 顺序（最旧在头部，最新在尾部）
    for (let i = kept.length - 1; i >= 0; i--) {
      const { key, at, data } = kept[i];
      setBoundedMap(state._kv, key, { at, data }, PERSIST_KV_MAX);
      if (Object.hasOwn(CACHE_TTLS, key) && Object.hasOwn(state, key) && state[key]) {
        state[key] = { at, data };
      }
    }
    state._dbRowCount = kept.length;
    state._dbWritesSincePrune = 0;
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
        let data;
        try {
          data = JSON.parse(row.payload);
        } catch {
          try { state._cacheTable.run('DELETE FROM cache WHERE key = $k', { $k: key }); } catch { /* ignore */ }
          state._log?.(`[dashboard] 读取时已清理损坏的持久化缓存行: ${key}`);
          return null;
        }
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

// 25s 默认超时基于实测慢路径（playerList ~13.2s、gallery ~10.4s）留出余量，同时避免 inflight 永久卡死；传 0 可禁用超时。
export function singleflight(state, key, fn, timeoutMs = 25_000) {
  if (!state) return Promise.resolve().then(fn);
  const inflight = state._inflight || (state._inflight = new Map());
  if (inflight.has(key)) return inflight.get(key);
  let timer = null;
  const work = Promise.resolve().then(fn);
  const guarded = timeoutMs > 0
    ? Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`singleflight timeout (${timeoutMs}ms): ${key}`));
        }, timeoutMs);
      }),
    ])
    : work;
  work.catch(() => {});
  const p = guarded.finally(() => {
    if (timer) clearTimeout(timer);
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
