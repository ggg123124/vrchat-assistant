/**
 * Dashboard 核心数据服务注册（dashboard.* 服务，owner='core'）
 *
 * 2026-08-30 架构债重构：从 start-monitor.js 的 registerCoreServices 中抽出。
 * 这些服务由 web-dashboard 插件经 api.consume('dashboard.*') 消费；实现需要
 * 直读核心表（events/friends/world_cache/planet_cache）+ 限流 API 调用，
 * 因此保留在 core 侧（插件契约禁止触碰 ctx 与核心表），仅把注册代码移出主入口，
 * 让 start-monitor.js 恢复"薄入口"定位。
 *
 * 纯搬移重构：服务名、owner、实现逐字节一致，无行为变更。
 */
import { isSafeModeEnabled } from './safe-mode.js';
import { getLogger } from './logger.js';   // 2026-09-22 评审 ⚠️1：新增的外部调用点必须逐分支留痕（不许 console.log 绕过 VRC_MONITOR_LOGGER_*）
const log = getLogger('dashboard');
import { resolveSelfPresence } from './self-presence.js';

// 世界缓存新鲜度（2026-09-15 新增，env 可配）：world_cache 里的名字/描述/标签是**快照**，
// 世界作者改名后不会自动变（实测 Idle Merchant 掛機商人 V0.1.4 → V0.3.1 停了 11 天）。
// 超期即触发一次后台回源刷新（走 dashboard.world，内部限流 + 10s 超时）。
const WORLD_CACHE_TTL_DAYS = Math.max(1, Number(process.env.VRC_MONITOR_WORLD_CACHE_TTL_DAYS) || 7);
const WORLD_CACHE_TTL_MS = WORLD_CACHE_TTL_DAYS * 24 * 60 * 60 * 1000;
// 失败冷却（审查 💡1）：与新鲜度阈值**解耦**——用 7 天 TTL 当冷却会让一次瞬时失败
// （网络抖动/限流/超时）把展示名停在旧值最多 7 天（旧行为「每请求重试」顺带的自愈没了）。
// 30 分钟足够压住「不可见世界每 ~2 分钟被重试」的配额浪费，又保留快速自愈。
// 可配（审查 💡）：VRC_MONITOR_WORLD_FETCH_COOLDOWN_MS——非法值/0/负回落到 30 分钟；
// 正数 <60s 钳到 60s（最小下限）。注意：负值走 Math.max 会被钳到 60s 而非回落默认
// （方向=最激进重试，与冷却意图相反），故显式区分。
const WORLD_FETCH_COOLDOWN_RAW = Number(process.env.VRC_MONITOR_WORLD_FETCH_COOLDOWN_MS);
const WORLD_FETCH_COOLDOWN_MS = Number.isFinite(WORLD_FETCH_COOLDOWN_RAW) && WORLD_FETCH_COOLDOWN_RAW > 0
  ? Math.max(60 * 1000, WORLD_FETCH_COOLDOWN_RAW)
  : 30 * 60 * 1000;
// 回源失败冷却（2026-09-15 审查 💡1）：dashboard.world 失败时不写占位 → 若不做冷却，
// 一个永久 404/不可见的世界会在每次 friends 请求里被反复回源（前端 120s 轮询 → 最坏每 ~2 分钟一次）。
// 内存 Map 即可（重启即重置 → 重试一次，可接受）；无 schema 变更。
const worldFetchCooldown = new Map(); // worldId -> lastAttemptAt
// worldId -> VRChat 对当前账号返回 404/403（不可见/已下架）。注意：实测 404 可能是**暂时**的（同一批世界 8 分钟后重试即 200）⇒ 只作「本次取不到」的标注，取到即撤销
const worldUnavailable = new Set();
const worldFetchInflight = new Map();   // worldId -> 正在进行的回源 Promise（并发去重）
/** 同一世界在同一时刻只发一次回源（复审 ⚠️：dashboard.events 与 dashboard.friends 会在同一轮 bootstrap 的
 *  Promise.all 里并发点名同一个世界，而失败冷却要等失败之后才写入 ⇒ 没有 in-flight 去重会重复打 API）。 */
function worldFetchOnce(worldSvc, worldId) {
  let p = worldFetchInflight.get(worldId);
  if (!p) {
    p = Promise.resolve().then(() => worldSvc({ worldId })).finally(() => worldFetchInflight.delete(worldId));
    worldFetchInflight.set(worldId, p);
  }
  return p;
}

// world_cache.updated_at 由 SQLite datetime('now') 写入（UTC、无时区后缀）→ 补 Z 再解析。
// 注意（审查 💡2）：updated_at 是「行被写过」的时间，setWorldNote/setWorldFavorited 也会刷新它而
// 不动 name——所以拿它当新鲜度阈值是**近似值**（会写备注/收藏的世界往往刚玩过、名字本就新，
// 影响小），不要据它推断「名字必然新鲜」。
function worldCacheStale(updatedAt) {
  if (!updatedAt) return true;
  const t = Date.parse(String(updatedAt).replace(' ', 'T') + (String(updatedAt).endsWith('Z') ? '' : 'Z'));
  if (Number.isNaN(t)) return true;
  return Date.now() - t >= WORLD_CACHE_TTL_MS;
}
import { imgProxy, avatarThumb, avatarOf, avatarFileId, isPlausibleAvatarName } from './img-util.js';
import { handleGetFriendWorldStats } from './tools/events.js';

// 通知类型→中文标签（与前端 ui/src/utils.js 的 notificationTypeLabels 对齐，供 see/hide-notification 摘要拼类型）。
// 通知相关事件 content 可能携带 notificationType / updateType / type 之一；历史遗留也可能是裸字符串 ID，
// 取不到类型时返回 ''，摘要回退为固定标签。见 T2：通知已读/已隐藏摘要需写清楚通知类型。
function notificationTypeLabel(content) {
  const c = (content && typeof content === 'object') ? content : {};
  const t = c.notificationType || c.updateType || c.type || '';
  if (!t) return '';
  const label = {
    friendRequest: '好友请求',
    invite: '房间邀请',
    requestInvite: '请求加入',
    requestInviteResponse: '加入响应',
    friendRequestResponse: '好友响应',
    giftSub: '订阅礼物',
    votetokick: '投票踢人',
    groupInvite: '群组邀请',
    groupJoinRequest: '群组加入请求',
    groupAnnouncement: '群公告',
    'group.event.started': '群活动开始',
    'group.event.ended': '群活动结束',
    'group.event.scheduled': '群活动计划',
    moderationWarning: '警告',
    message: '消息',
    group: '群组',
    boop: '戳一戳',
    'twitchdrop.fulfilled': 'Twitch 掉宝到账',
    'group.event.created': '群活动创建',
  }[t];
  return label || '';
}

// 自己 userId 的权威推导：user-location/user-update 事件只会是自己的（事件管线保证），
// 种子导入/列表展示用它排除自己（/auth/user 在启动早期可能失败或缓存未就绪）
export function getSelfUserId(storage) {
  try {
    const row = storage.query(
      `SELECT user_id FROM events WHERE type IN ('user-location', 'user-update') AND user_id LIKE 'usr_%' LIMIT 1`);
    return (row[0] && row[0].user_id) || '';
  } catch { return ''; }
}

/**
 * 看板动态流「类型筛选」→ SQL 条件（2026-10-07 用户报障「筛选简介加载慢 / signal timed out」）
 *
 * 背景：前端的类型筛选是**纯客户端**的——先按 50 条一页拉全量、再在浏览器里过滤，并且
 * `fillFeed()` 会为凑够 50 条匹配一路翻页。稀有类型（简介/模型变动/等级变动）几乎必然
 * 翻到数据库底部（本库 1.8 万+ 事件 ⇒ 数百个请求；公网链路 400-500ms/请求 ⇒ 很慢、最终超时）。
 * 故把**可由 content_json.type 判定**的筛选值下沉到 SQL。
 *
 * ⚠️ 映射必须与前端 `ui/src/constants/event-types.js` 的 `typeOf()` **完全一致**——
 * `test/dashboard-events-type-filter.test.mjs` 用同一批样本对两者做等价性断言（防漂移）。
 * 未列出的筛选值（位置/上下线/通知/群组等）**不支持服务端过滤**，前端仍走客户端过滤。
 */
export const UI_UPDATE_TYPE_SQL = {
  // ⚠️ 逐字对齐前端 typeOf()（含它几个"非直觉"分支，不一致就会与服务端筛选分叉）：
  // ① status：friend-active（转网页/App 在线）算状态变动；user-update 分支**除显式列出的
  //    avatar/bio/user_icon/pronouns/displayName 之外一律归 status**（含无子类型的旧格式）
  //    ⇒ 注意 user-update + trust_level 在前端也是 status（不是等级变动），此处必须照搬。
  status: "((e.type = 'friend-active') OR (e.type = 'friend-update' AND json_extract(e.content_json,'$.type') = 'status') OR (e.type = 'user-update' AND COALESCE(json_extract(e.content_json,'$.type'),'') NOT IN ('avatar','bio','user_icon','pronouns','displayName')))",
  avatar: "(e.type IN ('friend-update','user-update') AND json_extract(e.content_json,'$.type') = 'avatar')",
  bio: "(e.type IN ('friend-update','user-update') AND json_extract(e.content_json,'$.type') = 'bio')",
  // trustLevel：前端只把 **friend-update** 的 trust_level 归为等级变动（user-update 那支落 status）
  trustLevel: "(e.type = 'friend-update' AND json_extract(e.content_json,'$.type') = 'trust_level')",
};

/**
 * 把 UI 类型筛选值列表编译成一条 SQL 条件（多选=OR；未知值忽略）。
 * 入参只用于查表，**不做字符串插值**（值不进 SQL），故无注入面。
 * @param {string[]|string|null} uiTypes
 * @returns {string} SQL 条件片段（无可识别项时返回 ''）
 */
export function updateTypeConds(uiTypes) {
  const list = Array.isArray(uiTypes) ? uiTypes : String(uiTypes || '').split(',');
  const seen = new Set();
  const frags = [];
  for (const raw of list) {
    const key = String(raw || '').trim();
    // ⚠️ 必须用 Object.hasOwn —— 直接取属性会走原型链：constructor/__proto__/toString 等取到 truthy 的
    // 原型成员，会被当成已知筛选值拼进 SQL ⇒ 主查询抛错 ⇒ 该路由无 try/catch ⇒ HTTP 500（2026-10-07 评审 ⚠️ 实测）。
    // 另外语义上：**混入白名单外的值只会按白名单内的过滤**（不是整条拒绝），API 使用者须知。
    if (!key || seen.has(key) || !Object.hasOwn(UI_UPDATE_TYPE_SQL, key)) continue;
    seen.add(key);
    frags.push(UI_UPDATE_TYPE_SQL[key]);
  }
  return frags.length ? '(' + frags.join(' OR ') + ')' : '';
}

function setBoundedMap(map, key, value, maxSize, isExpired = null) {
  if (map.has(key)) map.delete(key);
  if (map.size >= maxSize && typeof isExpired === 'function') {
    const now = Date.now();
    for (const [k, v] of map) {
      if (isExpired(v, now)) map.delete(k);
    }
  }
  while (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, value);
}

export function registerDashboardServices(loader, ctx) {
  // Detect generated column content_subtype once at service registration.
  let hasContentSubtype = false;
  try {
    const evCols = ctx.storage.query('PRAGMA table_xinfo(events)');
    hasContentSubtype = Array.isArray(evCols) && evCols.some((c) => c.name === 'content_subtype');
  } catch { hasContentSubtype = false; }

  let trackedRev = 0;
  let eventsMetaRev = 0;
  const eventsWatermark = () => {
    try {
      const rows = ctx.storage.query('SELECT COALESCE(MAX(id), 0) AS m FROM events');
      return rows[0] ? (Number(rows[0].m) || 0) : 0;
    } catch { return 0; }
  };
  const trackedWatermark = () => {
    try {
      const f = ctx.storage.get("SELECT COUNT(*) AS n, COALESCE(MAX(rowid), 0) AS m, COALESCE(MAX(updated_at), '') AS u FROM friends");
      const t = ctx.storage.get("SELECT COUNT(*) AS n, COALESCE(MAX(rowid), 0) AS m, COALESCE(MAX(last_refresh_at), '') AS r, COALESCE(SUM(length(memo)), 0) AS ml, COALESCE(SUM(length(display_name)), 0) AS dl FROM tracked_non_friends WHERE removed_at = ''");
      return `${f ? f.n : 0}:${f ? f.m : 0}:${f ? f.u : ''}:${t ? t.n : 0}:${t ? t.m : 0}:${t ? t.r : ''}:${t ? t.ml : 0}:${t ? t.dl : 0}:${trackedRev}`;
    } catch { return ''; }
  };
  const friendsWatermark = () => {
    try {
      const f = ctx.storage.get("SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS u, COALESCE(SUM(CASE WHEN is_online = 1 THEN 1 ELSE 0 END), 0) AS onCnt FROM friends");
      return `${f ? f.n : 0}:${f ? f.u : ''}:${f ? f.onCnt : 0}`;
    } catch { return ''; }
  };
  const worldCacheWatermark = () => {
    try {
      const w = ctx.storage.get("SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS u FROM world_cache");
      return `${w ? w.n : 0}:${w ? w.u : ''}`;
    } catch { return ''; }
  };

  // Instance-level bounded caches for hot read paths and N+1 elimination.
  const iconTimelineCache = new Map(); // userId -> { lastId, checkedWm, list: [{ t, icon }], coverFrom }
  const MAX_ICON_TIMELINE = 500;
  const prevLocLRU = new Map();        // `${userId}:${eventId}` -> prevLocation | null
  const MAX_PREV_LOC_LRU = 4000;
  const INV_MISS_TTL_MS = 6 * 3600 * 1000;
  const MAX_INV_ITEM_CACHE = 1000;
  let invItemCache = null;
  const setInvItemCache = (iid, val) => {
    if (!invItemCache) invItemCache = new Map();
    setBoundedMap(
      invItemCache,
      iid,
      val,
      MAX_INV_ITEM_CACHE,
      (v, now) => !!(v && v.miss && v.until && v.until <= now)
    );
  };
  const isInvMissActive = (entry, now = Date.now()) => !!(entry && entry.miss && (!entry.until || entry.until > now));
  const getInvItemCache = () => {
    if (invItemCache) return invItemCache;
    invItemCache = new Map();
    try {
      const now = Date.now();
      const invRows = ctx.storage.query(`SELECT key, payload FROM planet_cache WHERE key LIKE 'invitem:%'`);
      for (const r of invRows) {
        const iid = String(r.key).slice('invitem:'.length);
        try {
          const parsed = JSON.parse(r.payload);
          if (parsed && parsed.miss && parsed.until && parsed.until <= now) continue;
          setBoundedMap(invItemCache, iid, parsed, MAX_INV_ITEM_CACHE, (v, t) => !!(v && v.miss && v.until && v.until <= t));
        } catch { /* ignore */ }
      }
    } catch { /* ignore if table missing */ }
    return invItemCache;
  };

  let eventsRangeMemo = null;
  let unfilteredTotalMemo = null;
  const hotEventsPageCache = new Map();
  const statsMemo = new Map();
  const friendWorldStatsMemo = new Map();
  const recentWorldsMemo = new Map();
  const activityHeatmapMemo = new Map();
  const gameSessionsMemo = new Map();
  const trackedMemo = new Map();

  // Dashboard 只通过只读服务取数，插件不直接触碰核心 ctx 或数据库文件。
  loader.services.set('dashboard.snapshot', () => ({
    auth: ctx.serverState.authUser && !ctx.serverState.needsTotp
      ? { authenticated: true, user: ctx.serverState.authUser }
      : { authenticated: false, needsOtp: ctx.serverState.needsOtp, needsTotp: ctx.serverState.needsTotp },
    ws: ctx.wsManager?.getState() || null,
    friendState: ctx.friendState?.getStats() || null,
    db: ctx.storage?.getStats() || null,
    plugins: ctx.pluginLoader?.getStatus() || [],
    safeMode: isSafeModeEnabled(),   // 安全模式指示（页脚 🔒 徽标；破坏性操作被拦截时用户可见原因）
    uptime: ctx.serverState.started ? Math.floor((Date.now() - new Date(ctx.serverState.started).getTime()) / 1000) : 0,
  }));
  loader.serviceOwners.set('dashboard.snapshot', 'core');
  function getDashboardFriend(userId) {
    if (!userId) return null;
    return ctx.storage.query(`SELECT display_name AS displayName,
      avatar_image_url AS avatarUrl, user_icon AS userIcon
      FROM friends WHERE user_id = $userId LIMIT 1`, { $userId: userId })[0] || null;
  }
  // Dashboard SSE 事件总线：核心事件落库后广播轻量 DTO，插件经 api.consume('dashboard.bus') 订阅
  const dashboardBus = {
    _subs: new Set(),
    subscribe(fn) { this._subs.add(fn); return () => this._subs.delete(fn); },
    emit(dto) { for (const fn of [...this._subs]) { try { fn(dto); } catch {} } },
    count() { return this._subs.size; },
  };
  loader.services.set('dashboard.bus', () => dashboardBus);
  loader.serviceOwners.set('dashboard.bus', 'core');
  ctx.dashboardBus = dashboardBus;
  if (ctx.eventPipeline) {
    ctx.eventPipeline.onStoredEvent = (dto) => dashboardBus.emit(dto);
  }
  loader.services.set('dashboard.friends', ({ limit = 100 } = {}) => {
    const rows = ctx.storage.query(`SELECT f.user_id AS userId, f.display_name AS displayName, f.is_online AS isOnline,
      f.location, f.world_id AS worldId, COALESCE(NULLIF(wc.name,''), f.world_name, '') AS worldName, wc.image_url AS worldImageUrl, wc.updated_at AS worldCacheUpdatedAt,
      f.platform, f.status, f.status_description AS statusDescription, f.bio, f.pronouns,
      f.trust_level AS trustLevel, f.memo, f.avatar_image_url AS avatarUrl, f.user_icon AS userIcon,
      f.last_seen AS lastSeen, f.last_online AS lastOnline, f.last_offline AS lastOffline
      FROM friends f LEFT JOIN world_cache wc ON wc.world_id = f.world_id
      ORDER BY f.is_online DESC, f.display_name COLLATE NOCASE LIMIT $limit`,
    // issue #127：limit 上限提高到 1000，好友列表全量进 store.friends——
    // 「最近一起玩」按历史同屏聚合（与在线状态无关），排序靠后的好友此前被前 100/200 截断
    // → 点开误判「非好友」，共同好友/群组/世界/模型信息丢失。
    { $limit: Math.min(Math.max(Number(limit) || 100, 1), 1000) });
    // 后台预热：在线好友所在世界**缺缓存**或**缓存过期**（超过 VRC_MONITOR_WORLD_CACHE_TTL_DAYS）
    // 时拉取刷新 world_cache（限流+10s 超时，不阻塞响应；填充/刷新后下次请求 worldName 即为新值——
    // 这是「世界改名后本服务能跟上」的关键路径，原先只处理缺名，导致有名字的旧缓存永不更新）
    try {
      const missing = rows.filter((r) => r.isOnline && r.worldId && String(r.worldId).startsWith('wrld_')
        && (!r.worldName || worldCacheStale(r.worldCacheUpdatedAt))
        && (!worldFetchCooldown.has(r.worldId) || Date.now() - worldFetchCooldown.get(r.worldId) >= WORLD_FETCH_COOLDOWN_MS));
      if (missing.length) {
        const worldSvc = loader.services.get('dashboard.world');
        (async () => {
          for (const r of missing.slice(0, 5)) {
            try { await worldFetchOnce(worldSvc, r.worldId); } catch { /* 单个世界失败不影响 */ }
          }
        })();
      }
    } catch { /* 预热失败不影响响应 */ }
    return rows.map((r) => ({ ...r, avatarUrl: avatarOf(r.userIcon, r.avatarUrl) || '' }));
  });
  loader.serviceOwners.set('dashboard.friends', 'core');

  loader.services.set('dashboard.gameSessions', ({ days = 7 } = {}) => {
    const d = Number(days) || 7;
    const wm = eventsWatermark();
    const now = Date.now();
    const memoHit = gameSessionsMemo.get(d);
    if (memoHit && memoHit.wm === wm && now - memoHit.at < 60_000) return memoHit.value;
    const since = new Date(now - d * 86400000).toISOString();
    // 取全部 user-location（含离开/传送 world_id=''），用 location 切分会话：
    // 进入世界（wrld_xxx:instance）→ 开新段；离开/传送（traveling/offline/空）→ 结束当前段
    const rows = ctx.storage.query(`SELECT e.world_id AS worldId, COALESCE(NULLIF(wc.name,''), e.world_name, '') AS worldName, e.created_at AS createdAt, e.content_json AS content
      FROM events e LEFT JOIN world_cache wc ON wc.world_id = e.world_id
      WHERE e.type = 'user-location' AND e.created_at >= $since
      ORDER BY e.created_at ASC`, { $since: since });
    const sessions = [];
    let cur = null;
    for (const r of rows) {
      let loc = '';
      try { loc = (JSON.parse(r.content || '{}').location) || ''; } catch { /* ignore */ }
      const inWorld = r.worldId && String(r.worldId).startsWith('wrld_');
      const isOffline = loc === 'offline:offline' || loc === 'offline';
      if (inWorld) {
        if (cur && cur.worldId === r.worldId) {
          // 同世界（含实例内传送后回来）：延续当前段，不切分
          cur.lastSeen = r.createdAt;
          continue;
        }
        if (cur) {
          // 进入不同世界 → 结束旧段
          cur.end = r.createdAt;
          cur.durationMinutes = Math.max(1, Math.round((Date.parse(cur.end) - Date.parse(cur.start)) / 60000));
        }
        cur = { worldId: r.worldId, worldName: r.worldName || r.worldId, start: r.createdAt, lastSeen: r.createdAt, end: null, durationMinutes: 0 };
        sessions.push(cur);
      } else if (isOffline && cur) {
        // 明确离线 → 结束当前段（traveling 传送中不结束，同世界回来合并）
        cur.end = r.createdAt;
        cur.durationMinutes = Math.max(1, Math.round((Date.parse(cur.end) - Date.parse(cur.start)) / 60000));
        cur = null;
      }
    }
    // 最后一段仍在世界（未记录离开）→ 时长到当前
    if (cur) {
      cur.end = new Date().toISOString();
      cur.durationMinutes = Math.max(1, Math.round((Date.parse(cur.end) - Date.parse(cur.start)) / 60000));
    }
    sessions.reverse();
    const totalMinutes = sessions.reduce((a, s) => a + (s.durationMinutes || 0), 0);
    const out = { count: sessions.length, totalMinutes, days: d, sessions };
    setBoundedMap(gameSessionsMemo, d, { wm, at: now, value: out }, 32);
    return out;
  });
  loader.serviceOwners.set('dashboard.gameSessions', 'core');

  // 自己最近一次状态（从本地 events 表取，即时反映别的客户端改状态，不依赖 /auth/user 缓存）
  loader.services.set('dashboard.latestSelfStatus', () => {
    try {
      const row = ctx.storage.query(
        `SELECT content_json FROM events WHERE type = 'user-update' AND content_json LIKE '%"type":"status"%' ORDER BY id DESC LIMIT 1`);
      if (!row[0]) return null;
      const c = JSON.parse(row[0].content_json || '{}');
      return { userId: c.userId || '', status: c.status || '', statusDescription: c.statusDescription || '' };
    } catch {
      return null;
    }
  });
  loader.serviceOwners.set('dashboard.latestSelfStatus', 'core');

  // 自己是否在线（issue #118 每日离线刷新的在线感知；events 插件经 api.consume 判定，
  // 插件契约禁止直读核心 events 表）。返回 true（明确在线）/ false（明确离线）/
  // null（无法判定——无 selfId/无 user-location 记录/异常）。
  // 护栏：WS 断链期间收不到 offline 推送，最近一条在线记录超过 1 小时无新事件时
  // 视为"可能仍在线"返回 null，由调用方保守推迟刷新（宁可晚刷不在可能在线时刷）。
  // 判定实现统一在 core/self-presence.js（与 dashboard.selfPresence 共用，本服务只是三态→三值的薄映射）。
  loader.services.set('dashboard.isSelfOnline', () => {
    try {
      const presence = resolveSelfPresence(ctx.storage, { selfId: getSelfUserId(ctx.storage) });
      if (presence.state === 'in_game') return true;
      if (presence.state === 'not_in_game') return false;
      return null;
    } catch { return null; }
  });
  loader.serviceOwners.set('dashboard.isSelfOnline', 'core');

  // 自己的在场状态三态（in_game / not_in_game / unknown），带位置、时间与新鲜度，
  // 供插件区分"在游戏内"与"只在网页端在线"（服务常驻登录时自己的 location 恒为
  // offline:offline）——例如 presence-status 插件据此切换自定义状态描述。
  // 语义与不变量见 core/self-presence.js 头部说明。
  loader.services.set('dashboard.selfPresence', () =>
    resolveSelfPresence(ctx.storage, { selfId: getSelfUserId(ctx.storage) }));
  loader.serviceOwners.set('dashboard.selfPresence', 'core');


  // 动态数据时间范围（最早/最新事件日期）：日历筛选的可选范围（VRCX 对齐）
  loader.services.set('dashboard.eventsRange', () => {
    const wm = eventsWatermark();
    if (eventsRangeMemo && eventsRangeMemo.wm === wm) return eventsRangeMemo.value;
    try {
      const row = ctx.storage.query('SELECT MIN(created_at) AS mn, MAX(created_at) AS mx FROM events');
      const value = { min: (row[0] && row[0].mn) || null, max: (row[0] && row[0].mx) || null };
      eventsRangeMemo = { wm, value };
      return value;
    } catch { return { min: null, max: null }; }
  });
  loader.serviceOwners.set('dashboard.eventsRange', 'core');

  // 「最近一张已知头像」按 userId 进程内缓存（含负缓存：无图的用户 6 小时内不重复查库 ✓）
  // —— 用于 status/bio 这类 WS 未带图的 profile 事件，避免行内头像空白（2026-09-22 用户报障 ✓）
  const _lastAvatarCache = new Map();
  const lastKnownAvatarUrl = (userId) => {
    if (!userId) return '';
    const hit = _lastAvatarCache.get(userId);
    if (hit && hit.until > Date.now()) return hit.url;
    let url = '';
    try {
      const r = ctx.storage.query(
        `SELECT content_json AS c FROM events WHERE user_id = $u`
        + ` AND json_extract(content_json,'$.avatarImageUrl') <> ''`
        + ` ORDER BY created_at DESC LIMIT 1`, { $u: userId })[0];
      if (r) {
        let c = {}; try { c = JSON.parse(r.c); } catch { /* ignore */ }
        url = imgProxy(avatarThumb(c.avatarImageUrl) || '');
      }
    } catch { /* 查询失败按无图处理 */ }
    _lastAvatarCache.set(userId, { url, until: Date.now() + (url ? 6 * 3600 * 1000 : 30 * 60 * 1000) });
    return url;
  };

  loader.services.set('dashboard.events', async ({ limit = 50, offset = 0, dateFrom = '', dateTo = '', updateTypes = null } = {}) => {
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const off = Math.max(Number(offset) || 0, 0);
    const wm = eventsWatermark();
    // 日期范围过滤（VRCX 式日历范围选择）：只查首尾范围内的数据，分页也按范围
    const conds = [];
    const dateConds = [];
    const params = {};
    if (dateFrom) { conds.push('e.created_at >= $from'); dateConds.push('e.created_at >= $from'); params.$from = dateFrom; }
    if (dateTo) { conds.push('e.created_at <= $to'); dateConds.push('e.created_at <= $to'); params.$to = dateTo; }
    // 无子类型的原始重推副本必须在 SQL 层过滤：JS 层过滤会让每页不足 limit 条，
    // 前端 `length >= limit` 判定"数据库到底"→ 加载更多/自动加载消失（回归：用户反馈）
    // 无子类型的原始重推副本 + **空串子类型**（content.type = ''）都必须在 SQL 层排除：
    // DTO 出口对这两者一视同仁（`if (!ct.type) return null`）⇒ SQL 判据必须同口径，
    // 否则 total 会比实际可见行数多（2026-10-07 评审 💡2：main 既有的不一致，实测 total=3 / events=1）。
    conds.push(`NOT (e.type IN ('friend-update','user-update') AND COALESCE(json_extract(e.content_json,'$.type'),'') = '')`);
    // 类型筛选服务端化（2026-10-07 用户报障「筛选简介加载慢」）：前端原先是纯客户端过滤 + 自动补齐，
    // 稀有类型（简介/模型/等级）会一路翻到库底（实测数百请求 ⇒ 公网链路上很慢/超时）。
    // 这里把可由 content_json.type 判定的筛选值下沉到 SQL（映射见 updateTypeConds，与前端 typeOf 等价）。
    const utCond = updateTypeConds(updateTypes);
    if (utCond) conds.push(utCond);

    if (!dateFrom && !dateTo && !utCond && off === 0) {
      const hotHit = hotEventsPageCache.get(lim);
      if (hotHit && hotHit.wm === wm && hotHit.metaRev === eventsMetaRev && Date.now() - hotHit.at < 10_000) {
        return hotHit.value;
      }
    }

    const strictUtKeys = new Set(['bio', 'avatar', 'trustLevel']);
    const parsedUtKeys = [...new Set(
      (Array.isArray(updateTypes) ? updateTypes : String(updateTypes || '').split(','))
        .map((s) => String(s || '').trim())
        .filter((k) => k && Object.hasOwn(UI_UPDATE_TYPE_SQL, k))
    )];
    const allStrictNonEmpty = !!utCond && parsedUtKeys.length > 0 && parsedUtKeys.every((k) => strictUtKeys.has(k));

    let execConds;
    if (hasContentSubtype) {
      execConds = [...dateConds];
      if (!allStrictNonEmpty) {
        execConds.push(`NOT (e.type IN ('friend-update','user-update') AND COALESCE(e.content_subtype,'') = '')`);
      }
      if (utCond) {
        execConds.push(utCond.replaceAll("json_extract(e.content_json,'$.type')", 'e.content_subtype'));
      }
    } else {
      execConds = conds;
    }
    const execWhere = execConds.length ? 'WHERE ' + execConds.join(' AND ') : '';

    const rows = ctx.storage.query(`SELECT e.id, e.type, e.user_id, e.display_name, e.content_json, e.world_id,
      e.world_name, e.created_at, e.source,
      f.display_name AS friendDisplayName,
      f.avatar_image_url AS avatarUrl, f.user_icon AS userIcon, f.trust_level AS trustLevel,
      COALESCE(NULLIF(wc.name,''), e.world_name, '') AS world_name,
      wc.image_url AS world_image_url,
      wc.updated_at AS world_cache_updated_at
      FROM events e LEFT JOIN friends f ON f.user_id = e.user_id
      LEFT JOIN world_cache wc ON wc.world_id = e.world_id
      ${execWhere}
      ORDER BY e.created_at DESC LIMIT $limit OFFSET $offset`,
    { ...params, $limit: lim, $offset: off });
    // 旧位置推断（对齐 VRCX GPS：本地历史里该用户在此事件之前最近一次 friend-location）
    // 内容库物品名/图缓存：planet_cache（invitem:{itemId}，后台拉取后落盘），仅当页面含 content-refresh 时懒加载
    const hasContentRefresh = rows.some((r) => r.type === 'content-refresh');
    const invItemCache = hasContentRefresh ? getInvItemCache() : null;
    // 「从哪来」：向前回溯最多 25 条，取**紧邻的上一个位置**（纯值特殊位置也算）。
    // VRChat 换房前几乎总先推一条 traveling（也是 friend-location 类型），若只取上一条事件，
    // 到达行的 prev 几乎都是 traveling（无 world 对象，名字为空）→「从哪」永远显示不出来（用户反馈）。
    // 三条判据彼此不同，别混成一句（2026-10-18 复审 EMeow R5 指出块首与行内都在说旧语义）：
    //   ① traveling ⇒ **跳过**、继续往前找（它没有地点，跳过不改变「紧邻」的含义）；
    //   ② offline / offline:offline ⇒ **终止**回溯、返回 null（上一刻不在游戏里 ⇒ 没有「从哪」，本 PR 的核心修复）；
    //   ③ 其余位置 ⇒ **就是答案本身**，不论有没有世界信息（纯值 private / local / … 照此；未知纯值前端无标签 ⇒ 左端整块隐藏）。
    // 同世界重进的行（prev==当前世界）由前端 previousWorldName !== worldName 条件自然隐藏。
    // 兼容迁移数据（顶层 worldName）与实时数据（world 对象）两种字段形态。
    const previousLocationOf = (userId, eventId) => {
      const key = `${userId}:${eventId}`;
      if (prevLocLRU.has(key)) {
        const hit = prevLocLRU.get(key);
        prevLocLRU.delete(key);
        prevLocLRU.set(key, hit);
        return hit;
      }
      let prev = null;
      try {
        const r = ctx.storage.query(
          `SELECT content_json, world_id, world_name
           FROM events
           WHERE user_id = $uid AND type IN ('friend-location', 'user-location')
             AND id < $id ORDER BY id DESC LIMIT 25`,
          { $uid: userId, $id: eventId });
        for (const row of r) {
          let cj = {};
          try { cj = JSON.parse(row.content_json || '{}'); } catch { /* malformed */ }
          const loc = cj.location || '';
          if (!loc || loc.startsWith('traveling')) continue;   // traveling 没有地点，继续往前找
          if (loc === 'offline' || loc === 'offline:offline') { prev = null; break; }
          const worldId = row.world_id || cj.world?.id || (loc.startsWith('wrld_') ? loc.split(':')[0] : '');
          let cachedName = '';
          let cachedImage = '';
          if (worldId && typeof ctx.storage.getWorldName === 'function') {
            try {
              const wc = ctx.storage.getWorldName(worldId);
              if (wc) {
                cachedName = wc.name || '';
                cachedImage = wc.image_url || '';
              }
            } catch { /* ignore */ }
          }
          const worldName = cachedName || row.world_name || cj.world?.name || cj.worldName || '';
          if (!worldName && !worldId) {
            prev = { location: loc, worldName: '', worldId: '', worldImageUrl: '' };
            break;
          }
          prev = {
            location: loc,
            worldName,
            worldId,
            worldImageUrl: imgProxy(cachedImage || cj.world?.imageUrl || cj.world?.thumbnailImageUrl || ''),
          };
          break;
        }
      } catch { prev = null; }
      setBoundedMap(prevLocLRU, key, prev, MAX_PREV_LOC_LRU);
      return prev;
    };
    const parseLocInfo = (loc) => {
      if (!loc) return { instanceType: '', region: '', instanceId: '', ownerId: '' };
      // 特殊值：offline / offline:offline / traveling 不是"世界:实例"格式，不能误解析成 public
      if (loc === 'offline' || loc === 'offline:offline' || loc === 'traveling') {
        return { instanceType: '', region: '', instanceId: '', ownerId: '' };
      }
      const sep = loc.indexOf(':');
      const rest = sep >= 0 ? loc.slice(sep + 1) : '';
      const im = rest.match(/^([^~]+)/);
      const tm = rest.match(/~((?:friends\+|private|hidden|friends|group|public))\(([^)]+)\)/);
      const rm = rest.match(/~region\(([^)]+)\)/);
      // Luo 语义：private(usr)+canRequestInvite = invite+（邀请+）；hidden = 好友+（前端 instanceLabel 映射）
      let instType = tm ? tm[1] : (rest.includes('~local') ? 'local' : (im ? 'public' : ''));
      if (instType === 'private' && /~canRequestInvite\b/.test(rest)) instType = 'invite+';
      return {
        instanceId: im ? im[1] : '',
        instanceType: instType,
        ownerId: tm ? tm[2] : '',
        region: rm ? rm[1] : '',
      };
    };
    // ⭐ 2026-09-27（用户定案 B）：左侧圆头像一律取【该行当时】的图——
    //   原先无图标载荷的行会回落到「好友当前图标」（friends 表实时值），于是同一列里
    //   「当时快照」与「当前值」混排（用户截图：同一好友几行头像不一样）✗。
    //   这里按 userId 取一段历史事件、抽出「带图标的那些」做时间 carry-forward：
    //   该行有载荷图标 ⇒ 用它；否则取「该行时刻之前最近一次已知图标」；再没有才回落当前值（最老的行）。
    // ⚠️1（审查 nixi-agent）：回填有上限，超出的行会静默沿用旧行为 ✗ ⇒ 必须留痕 ✓
    // 💡1（审查 nixi-agent）：窗口按 created_at 排序（与索引 idx_events_user_time 同序；
    //   实测 id 序 ≠ 时间序的老数据上，按 id 排序会让最近图标掉出窗口 ⇒ 静默失效）。
    const HIST_CAP = 40;
    const histFailed = { n: 0 };
    // 深分页兜底时间线（审查 nixi-agent ⚠️1）：iconTimelineCache 的窗口是「该好友最新 400 条事件」，
    // 本页若早于窗口下界（offset 越过 400 条）缓存里查不到当时的图标 ⇒ 回退旧口径：
    // 以本页上界（pageMaxT）为界取 400 条事件建一份本页专用时间线（不写回主缓存）。
    const deepIconHistory = new Map();
    {
      let pageMinT = ''; // 本页需要回填的行里最早的 created_at
      const needUids = [...new Set(rows.filter((r) => {
        const rt = String(r.type || '');
        if (!(rt.startsWith('friend-') || rt.startsWith('user-'))) return false;
        let c = {};
        try { c = JSON.parse(r.content_json || '{}'); } catch { return false; }
        const hasIcon = !!(c.userIcon || c.iconUrl || (c.user && (c.user.iconUrl || c.user.userIcon)));
        if (!hasIcon && r.created_at && (pageMinT === '' || r.created_at < pageMinT)) pageMinT = r.created_at;
        return !hasIcon;
      }).map((r) => r.user_id).filter(Boolean))];
      const allUids = needUids;
      const uids = allUids.slice(0, HIST_CAP);
      const pageMaxT = rows.reduce((a, r) => (r.created_at > a ? r.created_at : a), '');
      for (const uid of uids) {
        try {
          const cachedEntry = iconTimelineCache.get(uid);
          let entry = cachedEntry;
          if (!cachedEntry) {
            const histRows = ctx.storage.query(
              `SELECT id, created_at AS t, content_json AS c FROM events WHERE user_id = $u ORDER BY created_at DESC LIMIT 400`,
              { $u: uid });
            let maxId = 0;
            const list = [];
            for (const h of histRows) {
              if (h.id > maxId) maxId = h.id;
              if (!h.c || (!h.c.includes('userIcon') && !h.c.includes('iconUrl'))) continue;
              let c = {};
              try { c = JSON.parse(h.c); } catch { continue; }
              const icon = c.userIcon || c.iconUrl || (c.user && (c.user.iconUrl || c.user.userIcon)) || '';
              if (icon) list.push({ t: h.t, icon });
            }
            list.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
            const coverFrom = histRows.length ? histRows[histRows.length - 1].t : '';
            entry = { lastId: maxId, checkedWm: wm, list, coverFrom };
            setBoundedMap(iconTimelineCache, uid, entry, MAX_ICON_TIMELINE);
          } else {
            setBoundedMap(iconTimelineCache, uid, cachedEntry, MAX_ICON_TIMELINE);
            if (wm > cachedEntry.checkedWm) {
              const deltaRows = ctx.storage.query(
                `SELECT id, created_at AS t, content_json AS c FROM events WHERE user_id = $u AND id > $lastId ORDER BY id ASC`,
                { $u: uid, $lastId: cachedEntry.lastId });
              let needsSort = false;
              for (const h of deltaRows) {
                if (h.id > cachedEntry.lastId) cachedEntry.lastId = h.id;
                if (!h.c || (!h.c.includes('userIcon') && !h.c.includes('iconUrl'))) continue;
                let c = {};
                try { c = JSON.parse(h.c); } catch { continue; }
                const icon = c.userIcon || c.iconUrl || (c.user && (c.user.iconUrl || c.user.userIcon)) || '';
                if (icon) {
                  const lastItem = cachedEntry.list.length ? cachedEntry.list[cachedEntry.list.length - 1] : null;
                  if (lastItem && h.t < lastItem.t) needsSort = true;
                  cachedEntry.list.push({ t: h.t, icon });
                }
              }
              if (needsSort) cachedEntry.list.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
              if (cachedEntry.list.length > 800) cachedEntry.list.splice(0, cachedEntry.list.length - 800);
              cachedEntry.checkedWm = wm;
            }
          }
          // coverFrom：缓存窗口覆盖到的最早时刻（空串 = 已覆盖全部历史）。
          // 本页需要的行更早（深分页）⇒ 主缓存查不到当时的图标，按本页上界补一条本页专用时间线。
          const cacheCoversPage = !entry.coverFrom || pageMinT === '' || pageMinT >= entry.coverFrom;
          if (!cacheCoversPage) {
            const deepRows = ctx.storage.query(
              `SELECT created_at AS t, content_json AS c FROM events WHERE user_id = $u AND created_at <= $t ORDER BY created_at DESC LIMIT 400`,
              { $u: uid, $t: pageMaxT });
            const list = [];
            for (const h of deepRows) {
              if (!h.c || (!h.c.includes('userIcon') && !h.c.includes('iconUrl'))) continue;
              let c = {};
              try { c = JSON.parse(h.c); } catch { continue; }
              const icon = c.userIcon || c.iconUrl || (c.user && (c.user.iconUrl || c.user.userIcon)) || '';
              if (icon) list.push({ t: h.t, icon });
            }
            list.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
            deepIconHistory.set(uid, list);
          }
        } catch { histFailed.n++; }
      }
      if (allUids.length > uids.length) {
        log.info('头像历史回填按上限 ' + HIST_CAP + ' 截断：' + (allUids.length - uids.length) + ' 位好友未回填（其行仍回落「当前图标」）');
      }
      if (histFailed.n) {
        log.warn('头像历史回填失败 ' + histFailed.n + ' 位好友（本次按「当前图标」回落）');
      }
    }
    const histIconAt = (uid, t) => {
      // 深分页：本页建了专用时间线（以本页上界为界）时优先用它 —— 它覆盖本页所有行（含跨窗口边界的行）
      const list = deepIconHistory.has(uid)
        ? deepIconHistory.get(uid)
        : (iconTimelineCache.get(uid) && iconTimelineCache.get(uid).list);
      if (!list || !list.length) return '';
      let lo = 0;
      let hi = list.length - 1;
      let ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (list[mid].t <= t) {
          ans = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return ans >= 0 ? list[ans].icon : '';
    };
    const staleWorldIds = new Set();
    const result = rows.map((row) => {
      // 无子类型的原始 friend-update/user-update 重推副本：diff 子事件已带完整详情，
      // 原始副本只会显示成无详情的"资料变化"噪音 → 不进动态流
      if (row.type === 'friend-update' || row.type === 'user-update') {
        let ct = {};
        try { ct = JSON.parse(row.content_json || '{}'); } catch { /* malformed */ }
        if (!ct.type) return null;
      }
      let content = {};
      try { content = JSON.parse(row.content_json || '{}'); } catch { /* malformed historical payload */ }
      const user = content.user || {};
      const world = content.world || {};
      const worldId = row.world_id || content.worldId || world.id || '';
      const worldName = row.world_name || world.name || '';
      if (worldId && String(worldId).startsWith('wrld_') && worldName && worldCacheStale(row.world_cache_updated_at)) {
        staleWorldIds.add(worldId);
      }
      // VRChat 的「传送中」实际推的是 location = traveling:traveling（不是纯 traveling，2026-09-25 生产实测）：
      //  它既躲过 parseLocInfo 的特殊值特判（instType 回落成 public、instId 变成 traveling），
      //  也躲过前端 x.location === 'traveling' 的判断 ⇒ 位置行会渲染成荒谬的「公开 · traveling」。
      //  在 DTO 层统一规范化：一处改动，历史事件同样生效，前端无需调整。
      const rawLocation = content.location || '';
      // 判据与 event-pipeline / previousLocationOf 保持统一：用【前缀】而不是精确比 ——
      // 上游若再出现 traveling:<其他> 变体，两边不会出现「pipeline 已放行、DTO 仍漏」的不一致。
      const location = rawLocation.startsWith('traveling:') ? 'traveling' : rawLocation;
      const locInfo = parseLocInfo(location);
      const prev = (row.type === 'friend-location' || row.type === 'user-location') ? previousLocationOf(row.user_id, row.id) : null;
      // 群组名解析（缓存优先）：group-joined/group-member-updated 平铺 groupId；
      // group-role-updated 的 content 是嵌套 {role:{groupId,name,permissions}} → 回退 role.groupId（字段错位 T4）
      // 未命中的丢后台限流拉 /groups/{id} 回填 group_cache，下次请求即有群名
      const gidForGName = content.groupId || (content.role && content.role.groupId) || '';
      const gName = gidForGName ? (((ctx.storage.getGroupCached(gidForGName) || {}).name) || '') : '';
      // 通知更新事件（notification-v2-update/notification-update）只有 {id, updates}：
      // content.id 指向被更新的原通知（user_id），关联回原通知取群组信息与内容
      let src = content;
      // 反查原通知：notification-v2-update/notification-update 用 content.id（通知 ID）；
      // see/hide-notification 的 content 是裸通知 ID 字符串（历史遗留），也反查 user_id=通知ID 的原通知，
      // 取类型/发送者/标题，让摘要显示详细信息而非固定标签。
      const notiId = (row.type === 'notification-v2-update' || row.type === 'notification-update')
        ? (content && content.id)
        : ((row.type === 'see-notification' || row.type === 'hide-notification') && typeof content === 'string')
          ? content
          : '';
      if (notiId) {
        try {
          // 排除 update/see/hide 事件自身（同 user_id，id 更大排前面）
          const rc = ctx.storage.query(`SELECT content_json AS c FROM events WHERE user_id = $id AND type NOT IN ('notification-v2-update','notification-update','see-notification','hide-notification') ORDER BY id DESC LIMIT 1`, { $id: notiId });
          if (rc[0]) { try { const rcj = JSON.parse(rc[0].c || '{}'); if (rcj && rcj.type) src = rcj; } catch { /* ignore */ } }
        } catch { /* ignore */ }
      }
      return {
        eventId: row.id,
        type: row.type,
        userId: row.user_id,
        displayName: row.display_name || row.friendDisplayName || user.displayName || row.user_id || '系统',
        trustLevel: row.trustLevel || '',
        createdAt: row.created_at,
        worldId,
        worldName,
        worldImageUrl: imgProxy(row.world_image_url || world.imageUrl || world.thumbnailImageUrl || ''),
        groupName: ((content.groupName) || ''),
        // 通知事件字段（notification v1 / notification-v2）：好友申请/邀请/私信/群组消息；
        // 更新类事件（notification*-update）从关联的原通知（src）取群组信息与内容
        senderUserId: src.senderUserId || content.senderUserId || '',
        senderUsername: src.senderUsername || content.senderUsername || '',
        notiImageUrl: imgProxy(src.imageUrl || ''),
        notiMessage: src.message || '',
        notiTitle: src.title || '',
        notiGroupName: ((src.data && src.data.groupName) || gName || (src.title ? String(src.title).split(':')[0].trim() : '') || ''),
        notiGroupId: ((src.data && src.data.groupId) || ''),
        groupId: content.groupId || (content.role && content.role.groupId) || '',
        // group-role-updated 角色详情（content.role 嵌套；字段错位 T4）供前端详单
        roleName: (content.role && content.role.name) || '',
        rolePermissions: Array.isArray(content.role && content.role.permissions) ? content.role.permissions : [],
        contentActionType: content.actionType || '',
        reconcile: !!content.reconcile,
        lastSeenAt: content.lastSeen || '',
        offlineWindowStart: content.offlineWindowStart || '',
        reconcileDetectedAt: content.detectedAt || '',
        unknownContent: row.type === 'unknown' ? JSON.stringify(content).slice(0, 400) : '',
        contentItemId: content.itemId || '',
        contentItemTypeLabel: ({ prop: '道具', bundle: '捆绑包', accessory: '配件', shared: '共享物品' }[content.itemType] || content.itemType || '物品'),
        contentItemName: (() => {
          const hit = invItemCache && content.itemId ? invItemCache.get(content.itemId) : null;
          return hit && !hit.miss ? hit.name || '' : '';
        })(),
        contentItemImageUrl: imgProxy((() => {
          const hit = invItemCache && content.itemId ? invItemCache.get(content.itemId) : null;
          return hit && !hit.miss ? hit.imageUrl || '' : '';
        })()),
        location,
        summary: row.type === 'friend-location' ? '位置变化'
          : row.type === 'friend-update' ? ({ avatar: '更换模型', status: '状态变化', bio: '简介变化', user_icon: '更新用户头像', pronouns: '更新代词' }[content.type] || '资料变化')
          : row.type === 'friend-online' ? '上线'
          : row.type === 'friend-offline' ? (content.reconcile ? '掉线期间离线' : '离线')
          : row.type === 'friend-active' ? (content.platform === 'web' ? '转网页端在线' : content.platform === 'nativemobile' ? '转App在线' : '状态变化')
          : row.type === 'notification' || row.type === 'notification-v2' ? (content.message || content.title || '通知')
          : row.type === 'notification-v2-update' || row.type === 'notification-update' ? (content.updates && content.updates.seen ? '通知已读' : '通知状态更新')
          : row.type === 'user-update' ? ({ status: '状态变化', bio: '简介变化', avatar: '更换模型', user_icon: '更新用户头像' }[content.type] || '资料变化')
          : row.type === 'user-location' ? '我的位置变化'
          : row.type === 'friend-add' ? '新增好友'
          : row.type === 'friend-delete' ? '已解除好友'
          : row.type === 'content-refresh' ? ('内容库：' + (content.actionType === 'add' ? '获得' : content.actionType === 'delete' ? '移除' : content.actionType || '更新') + ({ prop: '道具', bundle: '捆绑包', accessory: '配件', shared: '共享物品' }[content.itemType] || content.itemType || '物品'))
          : row.type === 'group-joined' ? ('加入群组' + (gName ? '：' + gName : ''))
          : row.type === 'group-member-updated' ? ('群组成员信息更新' + (gName ? '：' + gName : ''))
          : row.type === 'group-role-updated' ? ('群组角色更新' + (gName ? '：' + gName : '') + ((content.role && content.role.name) ? '（角色：' + content.role.name + '）' : ''))
          : row.type === 'hide-notification' ? ('通知已隐藏' + ((notificationTypeLabel(src) || notificationTypeLabel(content)) ? '：' + (notificationTypeLabel(src) || notificationTypeLabel(content)) + (src.senderUsername ? '（' + src.senderUsername + '）' : '') : ''))
          : row.type === 'see-notification' ? ('通知已读' + ((notificationTypeLabel(src) || notificationTypeLabel(content)) ? '：' + (notificationTypeLabel(src) || notificationTypeLabel(content)) + (src.senderUsername ? '（' + src.senderUsername + '）' : '') : ''))
          : row.type === 'unknown' ? '未知事件'
          : '未分类事件: ' + row.type,
        // 对齐 VRCX Feed detail：各类型的具体字段
        updateType: content.type || '',
        status: user.status || content.status || '',
        statusDescription: user.statusDescription || content.statusDescription || '',
        previousStatus: content.previousStatus || '',
        previousStatusDescription: content.previousStatusDescription || '',
        avatarName: content.avatarName || user.currentAvatarName || '',
        previousAvatarName: isPlausibleAvatarName(content.previousAvatarName) ? content.previousAvatarName : '',
        // avatarId 富化：WS 推送不含 currentAvatar，从 planet_cache 的 imageUrl→avatarId 映射反查（_syncFriendAvatars 建立）
        avatarId: content.avatarId || user.currentAvatar || (() => {
          // 2026-09-22 #225：收敛到 avatarFileId()（原内联正则只认 /file/ ✗）
          // 2026-09-22 评审纠正：avatarFileId() 返回**字符串**（不是正则 match 数组）✗
          const fm = avatarFileId(content.avatarImageUrl) || '';
          if (!fm) return '';
          try {
            const avr = ctx.storage.query(`SELECT payload FROM planet_cache WHERE key = $k`, { $k: `avimg:${fm}` });
            if (avr[0]) { const v = JSON.parse(avr[0].payload); if (v && v.avatarId) return v.avatarId; }
          } catch { /* ignore */ }
          return '';
        })(),
        // 模型图：只用事件载荷（已过 bannerType 门禁）或仍在的旧字段 ——
        // 不能再回落 user.iconUrl（那是 users 表的原始值，非 avatarBanner 时不是模型图；
        // 写入侧 event-pipeline 已按门禁存进 avatar_image_url，读取侧应与它统一口径）。
        avatarImageUrl: imgProxy(content.avatarImageUrl || user.currentAvatarImageUrl || ''),
        avatarThumbnailUrl: imgProxy(content.avatarThumbnailUrl || user.currentAvatarThumbnailImageUrl || (content.avatarImageUrl ? avatarThumb(content.avatarImageUrl) : '')),
        avatarTags: Array.isArray(content.avatarTags) ? content.avatarTags : (Array.isArray(user.currentAvatarTags) ? user.currentAvatarTags : []),
        previousAvatarImageUrl: imgProxy(content.previousAvatarImageUrl || ''),
        bio: content.bio || user.bio || '',
        previousBio: content.previousBio || '',
        userIcon: imgProxy(content.userIcon || user.userIcon || user.iconUrl || ''),
        // 2026-09-22 用户报障「为什么会有没头像的（某非好友）」——实测：该用户 status 事件的载荷里
        // `avatarImageUrl` **就是空串** ✗（WS 没带图），所以本块即使拼了 avatarUrl 也不会有图 ✓。
        // 正解：回退到「该 userId **最近一次带图的事件**」（数据就在 events 表里 ✓ 不需要发 API ✓），带进程内缓存 + 负缓存 ✓。
        // 2026-09-22 用户报障「为什么会有没头像的（某非好友，半天也不加载）」：
        // 本块（profile 变更）**此前没有 avatarUrl** ✗，而前端 playerAvatarOf 优先读 avatarUrl ⇒ 非好友行头像空白 ✓。
        // 数据其实就在事件载荷里（status 事件自带 avatarImageUrl ✓）—— 不是「没加载」，是没被拼进去 ✓。
        avatarUrl: avatarOf(row.userIcon || user.userIcon, row.avatarUrl || content.avatarImageUrl || user.currentAvatarImageUrl)
          || lastKnownAvatarUrl(row.user_id),
        previousUserIcon: content.previousUserIcon || '',
        pronouns: content.pronouns || user.pronouns || '',
        previousPronouns: content.previousPronouns || '',
        previousDisplayName: content.previousDisplayName || '',
        instanceType: locInfo.instanceType,
        region: locInfo.region,
        instanceId: locInfo.instanceId,
        previousLocation: prev ? prev.location : '',
        previousWorldName: prev ? prev.worldName : '',
        previousWorldId: prev ? prev.worldId : '',
        previousWorldImageUrl: imgProxy(prev ? prev.worldImageUrl : ''),
        canRequestInvite: !!content.canRequestInvite,
        travelingToLocation: content.travelingToLocation || '',
        // 平台（对齐 VRCX 网页端在线判断：platform === 'web'）：friend-location 事件 content 顶层带 platform
        platform: content.platform || '',
        source: row.source || '',  // 事件来源（websocket / poll / api），展开详情显示
      };
    }).filter(Boolean);
    // avatar 事件补模型名（非阻塞 + 持久化）：WebSocket 推送无 currentAvatar/currentAvatarName，
    // 从 avatarImageUrl 的 file ID 查 /file/{id}（file.name 形如 "Avatar - 模型名 - Image - ..."）。
    // 冷启动时不能阻塞 events 响应（限流器 2.6s/请求 + 路由器到 VRChat API 延迟大 → 首屏可等 1 分钟+）。
    // 策略：内存缓存 + planet_cache 落盘（重启不丢）；未命中的丢后台限流补，本次响应立即返回。
    const parseAvName = (n) => { if (!n) return ''; const m = String(n).match(/^Avatar\s*-\s*(.+?)(\s*-\s*(Image|File|Texture|Thumbnail|VRChat)?.*)?$/i); return m ? m[1].trim() : String(n); };
    const anCache = loader._avatarNameCache || (loader._avatarNameCache = new Map());
    if (!loader._avatarNameCacheLoaded) {
      loader._avatarNameCacheLoaded = true;
      try {
        const rows = ctx.storage.query(`SELECT key, payload FROM planet_cache WHERE key LIKE 'avatar_name:%'`);
        for (const r of rows) {
          const fid = String(r.key).slice('avatar_name:'.length);
          try {
            const v = JSON.parse(r.payload);
            // 负缓存也要载入，否则每次翻页都会重试同一批不可解析的 fileId ✗
            if (v && v.miss) { if (!v.until || v.until > Date.now()) anCache.set(fid, ''); }
            else if (v && v.name) anCache.set(fid, v.name);
          } catch { /* ignore */ }
        }
      } catch { /* 无表/查询失败则仅用内存缓存 */ }
    }
    // 2026-09-22：补名**失败**时写负缓存（6 小时内不再重试同一 fileId）—— 深层页全是老数据，
    // 其 fileId 多不可解析，若失败什么都不写就会每次翻页重试同一批 ⇒ 限流器被打爆（实测 40–105 秒等待/分钟）
    const saveAvMiss = (fileId) => {
      anCache.set(fileId, '');
      try { ctx.storage.setPlanetCache(`avatar_name:${fileId}`, { name: '', miss: true, until: Date.now() + 6 * 3600 * 1000 }); } catch { /* 落盘失败不影响响应 */ }
    };
    const saveAvName = (fileId, name) => {
      const ok = isPlausibleAvatarName(name);   // 2026-09-27：blob/文件名类脏值不入缓存
      anCache.set(fileId, ok ? name : '');
      try { ctx.storage.setPlanetCache(`avatar_name:${fileId}`, ok ? { name, at: Date.now() } : { name: '', miss: true, until: Date.now() + 6 * 3600 * 1000 }); } catch { /* 落盘失败不影响响应 */ }
    };
    // 群组名后台补全（限流）：缓存未命中的群组事件拉 /groups/{id} 回填 group_cache，本次响应立即返回
    const needGroup = [...new Set(result
      .filter((e) => (e.type === 'group-joined' || e.type === 'group-member-updated' || e.type === 'group-role-updated') && e.groupId && !e.notiGroupName)
      .map((e) => e.groupId))].slice(0, 5);
    if (needGroup.length) {
      (async () => {
        try {
          for (const gid of needGroup) {
            try {
              const g = await ctx.rateLimiter.execute(() => ctx.api._request('GET', `/groups/${encodeURIComponent(gid)}`));
              const name = g && g.data && g.data.name;
              if (name) {
                try { ctx.storage.upsertGroupCache({ groupId: gid, name, description: g.data.description || '', memberCount: g.data.memberCount || 0 }); } catch { /* 落缓存失败忽略 */ }
                for (const ev of result) if (ev.groupId === gid) ev.notiGroupName = name;
              }
            } catch { /* 拉取失败下次再试 */ }
          }
        } finally {
          eventsMetaRev += 1;
          hotEventsPageCache.clear();
        }
      })();
    }
    // 内容库物品名/图补全（限流 + planet_cache 落盘）：GET /inventory/{id}。
    // add 的物品在库存内可解析；delete 已移除或无权访问（404/403）写 6h 有界负缓存避免反复请求。
    const invNow = Date.now();
    const needInv = [...new Set(result
      .filter((e) => {
        if (e.type !== 'content-refresh' || !e.contentItemId || e.contentItemName) return false;
        const hit = invItemCache ? invItemCache.get(e.contentItemId) : null;
        return !isInvMissActive(hit, invNow);
      })
      .map((e) => e.contentItemId))].slice(0, 5);
    if (needInv.length) {
      (async () => {
        try {
          for (const iid of needInv) {
            try {
              const r = await ctx.rateLimiter.execute(() => ctx.api._request('GET', `/inventory/${encodeURIComponent(iid)}`));
              const it = r && r.data;
              if (r && (r.status === 404 || r.status === 403)) {
                const miss = { name: '', imageUrl: '', miss: true, until: Date.now() + INV_MISS_TTL_MS };
                try { ctx.storage.setPlanetCache(`invitem:${iid}`, miss); } catch { /* 落盘失败忽略 */ }
                setInvItemCache(iid, miss);
              } else if (it && it.name) {
                const info = { name: it.name, imageUrl: it.imageUrl || '', itemType: it.itemType || '', at: Date.now() };
                try { ctx.storage.setPlanetCache(`invitem:${iid}`, info); } catch { /* 落盘失败忽略 */ }
                setInvItemCache(iid, info);
                for (const ev of result) if (ev.contentItemId === iid) { ev.contentItemName = info.name; ev.contentItemImageUrl = imgProxy(info.imageUrl); }
              }
            } catch (err) {
              if (err && (err.status === 404 || err.status === 403)) {
                const miss = { name: '', imageUrl: '', miss: true, until: Date.now() + INV_MISS_TTL_MS };
                try { ctx.storage.setPlanetCache(`invitem:${iid}`, miss); } catch { /* 落盘失败忽略 */ }
                setInvItemCache(iid, miss);
              }
            }
          }
        } finally {
          eventsMetaRev += 1;
          hotEventsPageCache.clear();
        }
      })();
    }
    const needName = result.filter((e) => e.updateType === 'avatar');
    const pending = [];
    const seen = new Set();
    // 收集需要解析的模型名：新模型（avatarName）+ 旧模型（previousAvatarName），按 fileId 去重。
    // 扫描全部 avatar 事件（不只 slice(0,10)）：正则匹配是纯内存操作，pending 上限 6 已限流；
    // 若只扫最新 10 条，回归期间积累的历史 avatar 事件永远轮不到补名（实测 14 条一直"未知模型"）。
    for (const ev of needName) {
      const jobs = [
        { url: ev.avatarImageUrl, key: 'avatarName' },
        { url: ev.previousAvatarImageUrl, key: 'previousAvatarName' },
      ];
      // 载荷没带新模型图时，只回落到【同一条事件】里已有的模型图字段（avatarThumbnailUrl）——
      // ⚠️ 绝不跨事件取「该好友最近一次带图的那条」（2026-09-25 审查 EMeowAGENT 实测指出）：
      //    那条对本事件而言是【更早或更晚】的模型（lastKnownAvatarUrl = ORDER BY created_at DESC，
      //    无「created_at < 本事件」下界）⇒ 会把「未知模型」写成「确定但错误」的名（实测渲染成「模型B → 模型B」），
      //    比留空更误导；且它带 6h 正缓存，新图到达不失效 ⇒ 回落名最多滞后 6 小时。
      // 另：仅在 avatarName 为空时回落，避免覆盖本已正确的名字（有名字但无图的推送）。
      if (!ev.avatarImageUrl && !ev.avatarName && ev.avatarThumbnailUrl) {
        jobs.push({ url: ev.avatarThumbnailUrl, key: 'avatarName' });
      }
      for (const j of jobs) {
        if (!j.url) continue;
        // j.url 已过 imgProxy 代理（/api/dashboard/image-proxy?url=<encodeURIComponent(原URL)>），
        // 原 URL 里的 /file/ 被编码成 %2Ffile%2F，直接 match 必然失败（#122 引入 img-util 后回归，
        // 导致模型名全部显示"未知模型"）。avatarFileId 会先还原代理 URL 再提取 fileId。
        const fileId = avatarFileId(j.url);
        if (!fileId) continue;
        if (anCache.has(fileId)) { ev[j.key] = anCache.get(fileId); continue; }
        if (seen.has(fileId)) continue;
        seen.add(fileId);
        pending.push({ ev, fileId, key: j.key });
        if (pending.length >= 6) break;
      }
      if (pending.length >= 6) break;
    }
    if (pending.length) {
      // 后台补名字（走限流器，不阻塞本次响应；补完下次请求即命中）
      (async () => {
        try {
          for (const { ev, fileId, key } of pending) {
            try {
              const a = await ctx.rateLimiter.execute(() => ctx.api._request('GET', `/file/${fileId}`));
              // 🔴 审查 EMeowAGENT 实测：本赋值发生在 DTO 出口过滤【之后】（异步 await 让出口循环先跑完），
              //   故出口那层罩不住它 ⇒ 透出侧必须用同一判据过滤，否则 blob 名仍会作为模型名透出 ✓
              const nmRaw = parseAvName(a && a.data && a.data.name);
              const nm = isPlausibleAvatarName(nmRaw) ? nmRaw : '';
              if (nm) { ev[key] = nm; saveAvName(fileId, nm); try { log.debug(`[模型名] 已解析 ${fileId.slice(0,20)}… → ${nm}`); } catch { /* 日志失败忽略 */ } }
              else { log.info(`[模型名] 解析不出，落负缓存 6h：${fileId.slice(0,20)}…`); saveAvMiss(fileId); }   // 降级决策必须留痕 ✓
            } catch (e) { log.warn('[模型名] 解析失败（保留空名，下次再试）：' + (e && e.message ? e.message : e)); }
          }
        } finally {
          eventsMetaRev += 1;
          hotEventsPageCache.clear();
        }
      })();
    }
    // 数据库事件总数（**同一套条件**，含类型筛选 ⇒ 前端"已加载/总数"显示的是筛选后的总数）
    let total = 0;
    try {
      if (!dateFrom && !dateTo && !utCond && unfilteredTotalMemo && unfilteredTotalMemo.wm === wm) {
        total = unfilteredTotalMemo.total;
      } else if (!utCond) {
        const restWhere = dateConds.length ? ' AND ' + dateConds.join(' AND ') : '';
        if (hasContentSubtype) {
          const nonUpdate = ctx.storage.query(`SELECT COUNT(*) AS c FROM events e WHERE e.type NOT IN ('friend-update','user-update')${restWhere}`, params);
          const withSubtype = ctx.storage.query(`SELECT COUNT(*) AS c FROM events e WHERE e.type IN ('friend-update','user-update') AND e.content_subtype IS NOT NULL AND e.content_subtype <> ''${restWhere}`, params);
          total = (nonUpdate[0] ? nonUpdate[0].c : 0) + (withSubtype[0] ? withSubtype[0].c : 0);
        } else {
          const tw = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
          const totalRows = ctx.storage.query(`SELECT COUNT(*) AS c FROM events e ${tw}`, params);
          total = totalRows[0] ? totalRows[0].c : 0;
        }
        if (!dateFrom && !dateTo) {
          unfilteredTotalMemo = { wm, total };
        }
      } else {
        const totalRows = ctx.storage.query(`SELECT COUNT(*) AS c FROM events e ${execWhere}`, params);
        total = totalRows[0] ? totalRows[0].c : 0;
      }
    } catch { total = 0; }
    // 💡1（审查 EMeowAGENT）：本出口只回填 userIcon；avatarUrl 仍走「好友当前值」⇒ 同一行两字段可能指向不同图。
    //   前端左侧圆头像取 userIcon 优先，故显示正确；此处按现状保留（要彻底统一需另开 PR 把 avatarUrl 纳入同口径）。
    // 2026-09-27（用户定案）：左侧圆头像一律取「该行当时」的图 —— 出口统一回填；
    //   并把不可信的模型名（blob / 文件名类脏值）一并清掉。统一放出口，避免改动散落影响无关上下文。
    for (const ev of result) {
      if (!ev.userIcon) {
        const hist = histIconAt(ev.userId, ev.createdAt);
        if (hist) ev.userIcon = imgProxy(hist);
      }
      if (ev.avatarName && !isPlausibleAvatarName(ev.avatarName)) ev.avatarName = '';
      if (ev.previousAvatarName && !isPlausibleAvatarName(ev.previousAvatarName)) ev.previousAvatarName = '';
    }
    // 世界名预热（2026-10-17 用户报「有些获取不到地图名」）：
    // 事件列 e.world_name 是**写入那一刻**的快照；自己的位置事件写入时，那个世界往往还没进
    // world_cache（只有好友列表 / 最近游玩那两条路会预热）⇒ 这些行永远只剩「好友＋ · JP · 12345」。
    // 这里对本次窗口里**缺名字**的世界按同一「限流 + 失败冷却」回填。回源是异步的：
    // **本次响应里这些行仍是空的**（首帧恒空），回填进 world_cache 后由 DTO 的
    // COALESCE(world_cache.name, e.world_name) 在**下一次请求**起显示世界名 ✓
    try {
      const worldSvc = loader.services.get('dashboard.world');
      if (worldSvc) {
        const canFetch = (id) => !worldFetchCooldown.has(id) || Date.now() - worldFetchCooldown.get(id) >= WORLD_FETCH_COOLDOWN_MS;
        const missingNames = [...new Set(result
          .filter((e) => e.worldId && String(e.worldId).startsWith('wrld_') && !e.worldName)
          .map((e) => e.worldId))]
          .filter(canFetch);
        const missingSet = new Set(missingNames);
        const staleIds = [...staleWorldIds]
          .filter((id) => !missingSet.has(id) && !worldUnavailable.has(id) && canFetch(id));
        const need = [...missingNames, ...staleIds].slice(0, 5);
        if (need.length) {
          (async () => {
            try {
              for (const id of need) {
                try {
                  const isMissing = missingSet.has(id);
                  const w = await worldFetchOnce(worldSvc, id);   // 与 friends 预热共享同一张 in-flight 表
                  if (w && w.unavailable && isMissing) worldUnavailable.add(id);   // 404/403：仅对缺名世界标注不可得，避免瞬时异常误伤已有世界
                  const name = w && w.name;
                  if (name && isMissing) for (const ev of result) if (ev.worldId === id) ev.worldName = name;
                } catch { /* 单个世界失败不影响响应（失败冷却由 dashboard.world 记录） */ }
              }
            } finally {
              eventsMetaRev += 1;
              hotEventsPageCache.clear();
            }
          })();
        }
      }
    } catch { /* 预热失败不影响响应 */ }
    // 世界名不可得标注（2026-10-17 用户定：显示成「404世界 + 完整 worldId」，房间号照旧保留）
    for (const ev of result) {
      if (ev.worldId && !ev.worldName && worldUnavailable.has(ev.worldId)) ev.worldNameUnavailable = true;
    }
    const out = { events: result, total };
    if (!dateFrom && !dateTo && !utCond && off === 0) {
      setBoundedMap(hotEventsPageCache, lim, { wm, metaRev: eventsMetaRev, at: Date.now(), value: out }, 8);
    }
    return out;
  });
  loader.serviceOwners.set('dashboard.events', 'core');
  loader.services.set('dashboard.friendEvents', ({ userId, limit = 12 } = {}) => {
    if (typeof userId !== 'string' || !userId) throw new Error('userId is required');
    const rows = ctx.storage.getEventsByUser(userId, {
      limit: Math.min(Math.max(Number(limit) || 12, 1), 50),
    });
    const friend = getDashboardFriend(userId);
    // 过滤无子类型的原始 friend-update/user-update 重推副本（diff 子事件已带详情，原始副本是"资料变化"噪音）
    const rowsFiltered = rows.filter((row) => {
      if (row.type !== 'friend-update' && row.type !== 'user-update') return true;
      try { return !!JSON.parse(row.content_json || '{}').type; } catch { return true; }
    });
    return rowsFiltered.map((row) => {
      let content = {};
      try { content = JSON.parse(row.content_json || '{}'); } catch { /* malformed historical payload */ }
      // see/hide-notification 反查原通知（content 是裸通知 ID，user_id=通知ID 存于原 notification 事件）
      let notiSrc = content;
      if ((row.type === 'see-notification' || row.type === 'hide-notification') && typeof content === 'string') {
        try {
          const rc = ctx.storage.query(`SELECT content_json AS c FROM events WHERE user_id = $id AND type IN ('notification','notification-v2') ORDER BY id DESC LIMIT 1`, { $id: content });
          if (rc[0]) { try { const rcj = JSON.parse(rc[0].c || '{}'); if (rcj && rcj.type) notiSrc = rcj; } catch { /* ignore */ } }
        } catch { /* ignore */ }
      }
      const world = content.world || {};
      return {
        eventId: row.id,
        type: row.type,
        userId: row.user_id,
        displayName: row.display_name || friend?.displayName || row.user_id || '系统',
        createdAt: row.created_at,
        worldId: row.world_id || content.worldId || world.id || '',
        worldName: row.world_name || world.name || '',
        // 非好友时 friend 为空 ⇒ 头像会空 ✗，回退到该用户最近一次带图的事件 ✓
        avatarUrl: avatarOf(friend?.userIcon, friend?.avatarUrl) || lastKnownAvatarUrl(userId),
        summary: row.type === 'friend-location' ? '位置变化' : row.type === 'friend-online' ? '上线' : row.type === 'friend-offline' ? '离线' : row.type === 'friend-active' ? (content.platform === 'web' ? '转网页端在线' : content.platform === 'nativemobile' ? '转App在线' : '状态变化') : row.type === 'friend-update' ? ({ avatar: '更换模型', status: '状态变化', bio: '简介变化', user_icon: '更新用户头像', pronouns: '更新代词', displayName: '改名' }[content.type] || '资料变化') : row.type === 'notification' || row.type === 'notification-v2' ? (content.message || content.title || '通知') : row.type === 'notification-v2-update' || row.type === 'notification-update' ? (content.updates && content.updates.seen ? '通知已读' : '通知状态更新') : row.type === 'user-update' ? ({ status: '状态变化', bio: '简介变化', avatar: '更换模型', user_icon: '更新用户头像', pronouns: '更新代词', displayName: '改名' }[content.type] || '资料变化') : row.type === 'user-location' ? '我的位置变化' : row.type === 'friend-add' ? '新增好友' : row.type === 'friend-delete' ? '已解除好友' : row.type === 'content-refresh' ? ('内容库：' + (content.actionType === 'add' ? '获得' : content.actionType === 'delete' ? '移除' : content.actionType || '更新') + ({ prop: '道具', bundle: '捆绑包' }[content.itemType] || content.itemType || '物品')) : row.type === 'group-joined' ? '加入群组' : row.type === 'group-member-updated' ? '群组成员信息更新' : row.type === 'group-role-updated' ? '群组角色更新' : row.type === 'hide-notification' ? ('通知已隐藏' + ((notificationTypeLabel(notiSrc) || notificationTypeLabel(content)) ? '：' + (notificationTypeLabel(notiSrc) || notificationTypeLabel(content)) + (notiSrc.senderUsername ? '（' + notiSrc.senderUsername + '）' : '') : '')) : row.type === 'see-notification' ? ('通知已读' + ((notificationTypeLabel(notiSrc) || notificationTypeLabel(content)) ? '：' + (notificationTypeLabel(notiSrc) || notificationTypeLabel(content)) + (notiSrc.senderUsername ? '（' + notiSrc.senderUsername + '）' : '') : '')) : row.type === 'unknown' ? '未知事件' : '未分类事件: ' + row.type,
      };
    });
  });
  loader.serviceOwners.set('dashboard.friendEvents', 'core');

  // 最近访问世界（对齐 VRCX Dashboard Recently Visited）：事件里出现过的世界按最近出现排序去重
  loader.services.set('dashboard.recentWorlds', ({ limit = 12 } = {}) => {
    const l = Math.min(Math.max(Number(limit) || 12, 1), 60);
    const wm = eventsWatermark();
    const wcm = worldCacheWatermark();
    const now = Date.now();
    const memoHit = recentWorldsMemo.get(l);
    if (memoHit && memoHit.wm === wm && memoHit.wcm === wcm && now - memoHit.at < 60_000) return memoHit.value;
    const worlds = ctx.storage.query(`SELECT e.world_id AS worldId,
        COALESCE(NULLIF(wc.name,''), e.world_name, '') AS worldName,
        wc.image_url AS imageUrl,
        wc.favorited AS favorited,
        MAX(wc.note) AS note,
        MAX(e.created_at) AS lastSeen, COUNT(*) AS visits
      FROM events e LEFT JOIN world_cache wc ON wc.world_id = e.world_id
      WHERE e.world_id != '' AND e.type = 'user-location'
      GROUP BY e.world_id ORDER BY lastSeen DESC LIMIT $limit`,
      { $limit: l });
    // 游玩分钟：30 天窗口 user-location 会话切分（同 gameSessions 口径：进入世界开段、离开/传送关段、同世界延续）
    const since = new Date(now - 30 * 86400000).toISOString();
    const rows = ctx.storage.query(
      `SELECT e.world_id AS worldId, e.created_at AS createdAt, e.content_json AS content FROM events e
       WHERE e.type = 'user-location' AND e.created_at >= $since ORDER BY e.created_at ASC`,
      { $since: since });
    const minutes = new Map();
    const segCount = new Map();   // 进入段数（与 worldHistory 同口径：一次连续停留 = 1 次进入）
    const addMin = (s) => {
      const m = Math.max(1, Math.round((Date.parse(s.end) - Date.parse(s.start)) / 60000));
      if (m > 0 && s.worldId && String(s.worldId).startsWith('wrld_')) {
        minutes.set(s.worldId, (minutes.get(s.worldId) || 0) + m);
        segCount.set(s.worldId, (segCount.get(s.worldId) || 0) + 1);
      }
    };
    let cur = null;
    for (const r of rows) {
      let loc = '';
      try { loc = (JSON.parse(r.content || '{}').location) || ''; } catch { /* 脏数据忽略 */ }
      const inWorld = r.worldId && String(r.worldId).startsWith('wrld_');
      if (inWorld) {
        if (cur && cur.worldId === r.worldId) { cur.lastSeen = r.createdAt; continue; }
        if (cur) { cur.end = r.createdAt; addMin(cur); }
        cur = { worldId: r.worldId, start: r.createdAt, lastSeen: r.createdAt };
      } else if (cur && (loc === 'offline:offline' || loc === 'offline' || loc === 'traveling')) {
        cur.end = r.createdAt; addMin(cur); cur = null;
      }
    }
    if (cur) { cur.end = cur.lastSeen; addMin(cur); }
    // 补名：world_cache 无记录（事件与缓存皆无名字）的世界，fire-and-forget 走 dashboard.world
    // （自带限流+10s 超时+upsert 缓存）拉取资料落库——本次响应不阻塞，下次查询即有名字。
    // 触发频率受限：仅 world_cache 无记录、或空名占位已超 TTL 的世界触发；补名失败（404/私有/
    // 不可见/瞬时超时）时 upsert 空名占位（负缓存，updated_at 刷新）走 emptyWorldIds 既有冷却
    // 机制——TTL（24h）内不再对同一世界重复发起 API 尝试，超时自动放行一次重试（瞬时失败可自愈）。
    const worldSvc = loader.services.get('dashboard.world');
    const EMPTY_PLACEHOLDER_TTL_MS = 24 * 60 * 60 * 1000;
    for (const w of worlds) {
      if (!w.worldName && String(w.worldId).startsWith('wrld_') && worldSvc) {
        const cached = ctx.storage.getWorldName(w.worldId);
        let placeholderAge = NaN;
        if (cached && !cached.name) {
          // updated_at 为 SQLite datetime('now')（UTC 无时区串），补 Z 按 UTC 解析
          placeholderAge = Date.now() - Date.parse(String(cached.updated_at || '').replace(' ', 'T') + 'Z');
        }
        const placeholderExpired = cached && !cached.name && (Number.isNaN(placeholderAge) || placeholderAge >= EMPTY_PLACEHOLDER_TTL_MS);
        if (!cached || placeholderExpired) {
          Promise.resolve(worldSvc({ worldId: w.worldId }))
            .then((r) => {
              if (!r || !r.name) ctx.storage.upsertWorld({ worldId: w.worldId, name: '' }); // 不可见/失败 → 空名占位（负缓存）
            })
            .catch(() => { /* 补名失败静默 */ });
        }
      }
    }
    const out = worlds.map((w) => ({ ...w, visits: segCount.get(w.worldId) || 0, minutes: minutes.get(w.worldId) || 0 }));  // 保持数组契约（路由层再包 {worlds: [...]}）；visits 统一为进入段数
    setBoundedMap(recentWorldsMemo, l, { wm, wcm, at: now, value: out }, 32);
    return out;
  });
  loader.serviceOwners.set('dashboard.recentWorlds', 'core');

  // 通知历史（对齐 VRCX Notifications 可回看已处理）：本地 events 里的通知类事件
  loader.services.set('dashboard.notificationEvents', ({ limit = 30 } = {}) =>
    ctx.storage.query(`SELECT e.* FROM events e
      WHERE e.type IN ('notification','notification-v2')
      ORDER BY e.created_at DESC LIMIT $limit`,
    { $limit: Math.min(Math.max(Number(limit) || 30, 1), 100) }).map(row => {
      let content = {};
      try { content = JSON.parse(row.content_json || '{}'); } catch { /* malformed */ }
      const n = (content && content.notification) || content || {};
      return {
        eventId: row.id, createdAt: row.created_at,
        notificationType: n.type || content.type || '',
        senderUserId: n.senderUserId || content.senderUserId || content.userId || '',
        senderUsername: n.senderUsername || (n.sender && n.sender.displayName) || '',
        message: n.message || content.message || content.details || '',
        title: n.title || content.title || '',
        imageUrl: imgProxy(n.imageUrl || (content.data && content.data.imageUrl) || ''),
        groupName: (content.data && (content.data.groupName || content.data.ownerName)) ||
          (String(content.type || '').startsWith('group.') ? (String(content.title || '').split(':')[0].trim().replace(/^New event by /i, '')) : '') || '',
        groupId: (content.data && (content.data.groupId || content.data.ownerId)) || '',
      };
    })
  );
  loader.serviceOwners.set('dashboard.notificationEvents', 'core');

  // 群组历史公告（本地事件库：WS 推送过的 group.announcement 通知，按 content.data.groupId 匹配）
  loader.services.set('dashboard.groupAnnouncements', ({ groupId } = {}) => {
    if (!groupId || !String(groupId).startsWith('grp_')) return [];
    const rows = ctx.storage.query(
      `SELECT id, content_json AS c, created_at FROM events
       WHERE type='notification-v2' AND content_json LIKE '%' || $gid || '%'
       ORDER BY created_at DESC LIMIT 30`,
      { $gid: groupId });
    return rows.map((row) => {
      let content = {};
      try { content = JSON.parse(row.c || '{}'); } catch { /* malformed */ }
      const data = content.data || {};
      return {
        eventId: row.id,
        createdAt: row.created_at,
        groupId: data.groupId || groupId,
        groupName: data.groupName || (content.title ? String(content.title).split(':')[0].trim() : '') || '',
        title: data.announcementTitle || content.title || '',
        text: content.message || '',
      };
    });
  });
  loader.serviceOwners.set('dashboard.groupAnnouncements', 'core');

  // 全部群组公告时间线（跨群组汇总：type=group.announcement 的 notification-v2 事件）
  loader.services.set('dashboard.groupAnnouncementsAll', ({ limit = 100 } = {}) => {
    try {
      const rows = ctx.storage.query(
        `SELECT id, content_json AS c, created_at FROM events
         WHERE type='notification-v2' AND content_json LIKE '%group.announcement%'
         ORDER BY created_at DESC LIMIT $limit`,
        { $limit: Math.min(Math.max(Number(limit) || 100, 1), 200) });
      return {
        total: rows.length,
        announcements: rows.map((row) => {
          let content = {};
          try { content = JSON.parse(row.c || '{}'); } catch { /* malformed */ }
          const data = content.data || {};
          const t = content.title || data.announcementTitle || '';
          const groupName = data.groupName || String(t).split(':')[0].trim() || '';
          const annTitle = data.announcementTitle || (String(t).includes(':') ? String(t).split(':').slice(1).join(':').trim() : t);
          return {
            eventId: row.id,
            createdAt: row.created_at,
            groupId: data.groupId || content.groupId || '',
            groupName,
            title: annTitle,
            text: content.message || '',
            // 公告封面图：content 顶层 imageUrl（notification-v2 群公告实测字段），经本地代理
            imageUrl: imgProxy(content.imageUrl || (content.data && content.data.imageUrl) || ''),
          };
        }),
      };
    } catch {
      return { total: 0, announcements: [] };
    }
  });
  loader.serviceOwners.set('dashboard.groupAnnouncementsAll', 'core');

  // world_cache 中空名世界（占位记录，供插件按需 forceRefresh 回填真实名字）
  loader.services.set('dashboard.emptyWorldIds', () =>
    ctx.storage.query(`SELECT world_id AS worldId FROM world_cache
      WHERE (name IS NULL OR name = '') AND world_id LIKE 'wrld_%'
      ORDER BY updated_at DESC LIMIT 100`)
  );
  loader.serviceOwners.set('dashboard.emptyWorldIds', 'core');

  // 非好友追踪列表（tracked_non_friends：历史非好友，定时拉取资料/头像——VRCX-Luo 对齐；供 tracked 视图）
  loader.services.set('dashboard.trackedNonFriends', ({ limit = 200 } = {}) => {
    const lim = Math.min(Math.max(Number(limit) || 200, 1), 500);
    const wm = eventsWatermark();
    const twm = trackedWatermark();
    const now = Date.now();
    const memoHit = trackedMemo.get(lim);
    if (memoHit && memoHit.wm === wm && memoHit.twm === twm && memoHit.rev === trackedRev && now - memoHit.at < 30_000) {
      return memoHit.value;
    }
    try {
      const rows = ctx.storage.query(
        `SELECT t.user_id AS userId, t.display_name AS displayName, t.avatar_image_url AS avatarUrl,
                t.status, t.status_description AS statusDescription, t.location, t.memo, t.trust_level AS trustLevel,   -- 2026-09-22：SELECT 是显式清单 ⇒ 新列必须显式加 ✗
                t.added_at AS addedAt, t.last_refresh_at AS lastRefreshAt,
                (SELECT e.created_at FROM events e
                  WHERE e.user_id = t.user_id AND e.type = 'friend-update' AND e.source = 'poll'
                  ORDER BY e.id DESC LIMIT 1) AS lastChangeAt
         FROM tracked_non_friends t
         -- 权威源兜底(#164 补漏):列表只含"当前非好友"。friend-add 联动写 removed_at 是事件驱动,
         -- 事件丢失(停机/断连窗口内加好友)会残留;LEFT JOIN friends 排除,若日后解除好友自动回列。
         LEFT JOIN friends f ON f.user_id = t.user_id
         WHERE t.removed_at = '' AND f.user_id IS NULL
         ORDER BY t.last_refresh_at DESC, t.added_at DESC LIMIT $limit`,
        { $limit: lim });
      const selfId = getSelfUserId(ctx.storage);
      // 2026-09-22 用户报障「非好友追踪页全是大写首字母」：追踪表的 avatarUrl 常常是空的 ⇒ 回退到该用户最近一次带图的事件 ✓
      const out = { tracked: rows.filter((r) => r.userId !== selfId).map((r) => ({ ...r, trustLevel: r.trustLevel || '', avatarUrl: avatarThumb(r.avatarUrl) || lastKnownAvatarUrl(r.userId) || '' })) };
      setBoundedMap(trackedMemo, lim, { wm, twm, rev: trackedRev, at: now, value: out }, 16);
      return out;
    } catch {
      return { tracked: [] };
    }
  });
  loader.serviceOwners.set('dashboard.trackedNonFriends', 'core');

  // 添加追踪非好友（幂等 INSERT OR IGNORE；刷新循环自动接管新用户）
  loader.services.set('dashboard.trackedAdd', ({ userId, displayName = '' } = {}) => {
    if (typeof userId !== 'string' || !userId.startsWith('usr_')) {
      throw new Error('userId 必须是 usr_ 开头的用户 ID');
    }
    if (userId === getSelfUserId(ctx.storage)) throw new Error('不能追踪自己');
    const dn = String(displayName || '').slice(0, 64);
    const existing = ctx.storage.query(
      `SELECT user_id, display_name FROM tracked_non_friends WHERE user_id = $u`,
      { $u: userId });
    ctx.storage.run(
      `INSERT OR IGNORE INTO tracked_non_friends (user_id, display_name) VALUES ($u, $d)`,
      { $u: userId, $d: dn });
    // 重新添加：清除移除标记（若是历史移除过的用户）
    ctx.storage.run(`UPDATE tracked_non_friends SET removed_at = '', fail_count = 0 WHERE user_id = $u`, { $u: userId });
    trackedRev += 1;
    const added = !existing.length;
    return { ok: true, added, userId, displayName: dn };
  });
  loader.serviceOwners.set('dashboard.trackedAdd', 'core');

  // 移除追踪非好友（DELETE；安全模式由路由层拦截）
  loader.services.set('dashboard.trackedRemove', ({ userId } = {}) => {
    if (typeof userId !== 'string' || !userId.startsWith('usr_')) {
      throw new Error('userId 必须是 usr_ 开头的用户 ID');
    }
    const r = ctx.storage.run(
      `UPDATE tracked_non_friends SET removed_at = datetime('now') WHERE user_id = $u AND removed_at = ''`,
      { $u: userId });
    trackedRev += 1;
    return { ok: true, removed: r.changes > 0, userId };
  });
  loader.serviceOwners.set('dashboard.trackedRemove', 'core');

  // 备注非好友（自由文本，≤200 字符；空串=清除）。本地可恢复操作，无 safe-mode 拦截。
  loader.services.set('dashboard.trackedMemo', ({ userId, memo } = {}) => {
    if (typeof userId !== 'string' || !userId.startsWith('usr_')) {
      throw new Error('userId 必须是 usr_ 开头的用户 ID');
    }
    // 码点级截断（review #173：UTF-16 slice 会把 emoji 切半成 U+FFFD）
    const chars = Array.from(String(memo ?? '').trim());
    const m = chars.length <= 200 ? chars.join('') : chars.slice(0, 200).join('');
    const r = ctx.storage.run(
      `UPDATE tracked_non_friends SET memo = $m WHERE user_id = $u AND removed_at = ''`,
      { $m: m, $u: userId });
    trackedRev += 1;
    return { ok: true, updated: r.changes > 0, userId, memo: m };
  });
  loader.serviceOwners.set('dashboard.trackedMemo', 'core');

  // VRChat 官方活动日历（/calendar 三态：全部/精选/关注的群组活动；2026-09-10 探测验证可用）
  // 新分页风格：{ hasNext, results, totalCount }。只读探测，8s 竞速超时，失败降级空列表。
  loader.services.set('dashboard.calendar', async ({ scope = 'all', n = 30, offset = 0 } = {}) => {
    if (!ctx.api) return { events: [], hasNext: false, totalCount: null };
    const lim = Math.min(Math.max(Number(n) || 30, 1), 50);
    const off = Math.max(Number(offset) || 0, 0);
    const suffix = off ? `&offset=${off}` : '';
    const p = scope === 'featured' ? `/calendar/featured?n=${lim}${suffix}`
      : scope === 'following' ? `/calendar/following?n=${lim}${suffix}`
      : `/calendar?n=${lim}${suffix}`;
    try {
      const r = await Promise.race([
        ctx.api._request('GET', p),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
      ]);
      const d = r.data || {};
      const list = Array.isArray(d.results) ? d.results : [];
      return {
        events: list.map((e) => ({
          id: e.id, title: e.title || '', category: e.category || '',
          description: (e.description || '').slice(0, 600),
          startsAt: e.startsAt || '', endsAt: e.endsAt || '',
          featured: !!e.featured, interestedUserCount: e.interestedUserCount ?? null,
          ownerId: e.ownerId || null, accessType: e.accessType || '',
          imageUrl: e.imageUrl ? imgProxy(e.imageUrl) : '',
        })),
        hasNext: !!d.hasNext, totalCount: d.totalCount ?? null,
      };
    } catch { return { events: [], hasNext: false, totalCount: null }; }
  });
  loader.serviceOwners.set('dashboard.calendar', 'core');
  // 群组帖子（/groups/{gid}/posts：群组通知/公告类帖子流；2026-09-10 探测验证可用）
  loader.services.set('dashboard.groupPosts', async ({ groupId, n = 20, offset = 0 } = {}) => {
    if (typeof groupId !== 'string' || !groupId.startsWith('grp_')) throw new Error('groupId 必须是 grp_ 开头的群组 ID');
    if (!ctx.api) return { posts: [], total: null };
    const lim = Math.min(Math.max(Number(n) || 20, 1), 50);
    const off = Math.max(Number(offset) || 0, 0);
    const suffix = off ? `&offset=${off}` : '';
    try {
      const r = await Promise.race([
        ctx.api._request('GET', `/groups/${groupId}/posts?n=${lim}${suffix}`),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
      ]);
      const d = r.data || {};
      return {
        posts: (Array.isArray(d.posts) ? d.posts : []).map((p) => ({
          id: p.id, title: p.title || '', text: (p.text || '').slice(0, 800),
          authorId: p.authorId || null, createdAt: p.createdAt || '', updatedAt: p.updatedAt || '',
          imageUrl: p.imageUrl ? imgProxy(p.imageUrl) : null, visibility: p.visibility || '',
        })),
        total: d.total ?? null,
      };
    } catch (e) { throw new Error(`群组帖子获取失败: ${String(e.message || e).slice(0, 60)}`); }
  });
  loader.serviceOwners.set('dashboard.groupPosts', 'core');

  // 非好友资料变化历史：start-monitor.js _recordNonFriendChange 把 bio/status 变化写成
  // friend-update 事件（content.type=bio/status，含 previousX 对比，source=poll）——此处只读查询展示
  loader.services.set('dashboard.trackedChanges', ({ userId, limit = 20 } = {}) => {
    if (typeof userId !== 'string' || !userId || !userId.startsWith('usr_')) return { changes: [] };
    try {
      const rows = ctx.storage.query(
        `SELECT id, created_at AS createdAt, content_json AS content FROM events
         WHERE user_id = $uid AND type = 'friend-update' AND source = 'poll'
         ORDER BY id DESC LIMIT $limit`,
        { $uid: userId, $limit: Math.min(Math.max(Number(limit) || 20, 1), 100) });
      return {
        changes: rows.map((r) => {
          let c = {};
          try { c = JSON.parse(r.content || '{}'); } catch { /* malformed */ }
          return {
            eventId: r.id,
            createdAt: r.createdAt,
            type: c.type || '',
            bio: c.bio || '',
            previousBio: c.previousBio || '',
            status: c.status || '',
            statusDescription: c.statusDescription || '',
            previousStatus: c.previousStatus || '',
            previousStatusDescription: c.previousStatusDescription || '',
            avatarImageUrl: c.avatarImageUrl ? avatarThumb(c.avatarImageUrl) : '',
            location: c.location || '',
            previousLocation: c.previousLocation || '',
            worldId: c.worldId || '',
            worldName: c.worldName || '',
            previousAvatarImageUrl: c.previousAvatarImageUrl ? avatarThumb(c.previousAvatarImageUrl) : '',
          };
        }),
      };
    } catch {
      return { changes: [] };
    }
  });
  loader.serviceOwners.set('dashboard.trackedChanges', 'core');

  loader.services.set('dashboard.stats', ({ days = 7 } = {}) => {
    const d = Math.min(Math.max(Number(days) || 7, 1), 90);
    const wm = eventsWatermark();
    const fwm = friendsWatermark();
    const now = Date.now();
    const memoHit = statsMemo.get(d);
    if (memoHit && memoHit.wm === wm && memoHit.fwm === fwm && now - memoHit.at < 15_000) return memoHit.value;
    const since = new Date(now - d * 86400000).toISOString();
    const params = { $since: since };
    const byType = ctx.storage.query(
      `SELECT type, COUNT(*) AS count FROM events WHERE created_at >= $since GROUP BY type ORDER BY count DESC`,
      params);
    const byDay = ctx.storage.query(
      `SELECT substr(created_at,1,10) AS day, COUNT(*) AS count FROM events
       WHERE created_at >= $since GROUP BY day ORDER BY day ASC`,
      params);
    const topFriends = ctx.storage.query(
      `SELECT user_id AS userId, display_name AS displayName, COUNT(*) AS count FROM events
       WHERE created_at >= $since GROUP BY user_id ORDER BY count DESC LIMIT 10`,
      params);
    // 上线时段分布（对齐 VRCX Charts：好友上线事件按小时统计）
    const byHour = ctx.storage.query(
      `SELECT CAST(strftime('%H', created_at) AS INTEGER) AS hour, COUNT(*) AS count FROM events
       WHERE type = 'friend-online' AND created_at >= $since GROUP BY hour ORDER BY hour ASC`,
      params).map(r => ({ label: `${String(r.hour).padStart(2, '0')}:00`, value: Number(r.count) || 0 }));
    const onlineRow = ctx.storage.get('SELECT COUNT(*) AS n FROM friends WHERE is_online = 1');
    const out = {
      days: d,
      onlineNow: onlineRow?.n || 0,
      totalEvents: byDay.reduce((a, x) => a + (Number(x.count) || 0), 0),
      byType,
      byDay,
      byHour,
      topFriends,
    };
    setBoundedMap(statsMemo, d, { wm, fwm, at: now, value: out }, 32);
    return out;
  });
  loader.serviceOwners.set('dashboard.stats', 'core');
  loader.services.set('dashboard.activityHeatmap', ({ days = 7 } = {}) => {
    const d = Math.min(Math.max(Number(days) || 7, 1), 30);
    const wm = eventsWatermark();
    const now = Date.now();
    const memoHit = activityHeatmapMemo.get(d);
    if (memoHit && memoHit.wm === wm && now - memoHit.at < 60_000) return memoHit.value;
    const since = new Date(now - d * 86400000).toISOString();
    const rows = ctx.storage.query(
      `SELECT e.world_id AS worldId, e.created_at AS createdAt, e.content_json AS content
       FROM events e WHERE e.type='user-location' AND e.created_at >= $since ORDER BY e.created_at ASC`,
      { $since: since });
    // 在线时段（同 gameSessions：进入 wrld 在线、offline 结束、traveling 合并）
    const segs = [];
    let cur = null;
    for (const r of rows) {
      let loc = ''; try { loc = (JSON.parse(r.content || '{}').location) || ''; } catch { /* ignore */ }
      const inWorld = r.worldId && String(r.worldId).startsWith('wrld_');
      const isOffline = loc === 'offline:offline' || loc === 'offline';
      if (inWorld) {
        if (cur && cur.worldId === r.worldId) { cur.lastSeen = r.createdAt; continue; }
        if (cur) { cur.end = r.createdAt; segs.push(cur); }
        cur = { worldId: r.worldId, start: r.createdAt, end: null };
      } else if (isOffline && cur) { cur.end = r.createdAt; segs.push(cur); cur = null; }
    }
    if (cur) { cur.end = new Date().toISOString(); segs.push(cur); }
    // 热图：date -> Set(hour)
    const byDay = {};
    for (const s of segs) {
      const start = Math.floor(Date.parse(s.start) / 3600000) * 3600000;
      const end = Date.parse(s.end);
      for (let t = start; t < end; t += 3600000) {
        const dt = new Date(t);
        const key = dt.toISOString().slice(0, 10);
        (byDay[key] = byDay[key] || new Set()).add(dt.getUTCHours());
      }
    }
    const out = [];
    for (let i = d - 1; i >= 0; i--) {
      const date = new Date(now - i * 86400000).toISOString().slice(0, 10);
      const set = byDay[date] || new Set();
      out.push({ date, hours: Array.from({ length: 24 }, (_, h) => set.has(h) ? 1 : 0) });
    }
    const res = { rangeDays: d, days: out };
    setBoundedMap(activityHeatmapMemo, d, { wm, at: now, value: res }, 32);
    return res;
  });
  loader.serviceOwners.set('dashboard.activityHeatmap', 'core');
  loader.services.set('dashboard.world', async ({ worldId } = {}) => {
    if (typeof worldId !== 'string' || !worldId.startsWith('wrld_')) return { worldId: worldId || '', name: '' };
    const pick = (w) => ({ worldId, name: w?.name || '', imageUrl: imgProxy(w?.image_url || w?.imageUrl || ''), thumbnailImageUrl: imgProxy(w?.thumbnail_image_url || w?.thumbnailImageUrl || ''), authorName: w?.author_name || w?.authorName || '', description: w?.description || '', tags: Array.isArray(w?.tags) ? w.tags : [], featured: !!w?.featured, releaseStatus: w?.release_status || w?.releaseStatus || '', capacity: w?.capacity || 0, recommendedCapacity: w?.recommended_capacity || w?.recommendedCapacity || 0, visits: w?.visits || 0, favorites: w?.favorites || 0, heat: w?.heat || 0, version: w?.version || 0, platforms: Array.isArray(w?.platforms) ? w.platforms : [], occupants: w?.occupants || 0, publicOccupants: w?.public_occupants || w?.publicOccupants || 0, privateOccupants: w?.private_occupants || w?.privateOccupants || 0, instances: Array.isArray(w?.instances) ? w.instances : [], createdAt: w?.created_at || w?.createdAt || '', updatedAt: w?.updated_at || w?.updatedAt || '', publicationDate: w?.publication_date || w?.publicationDate || '', labsPublicationDate: w?.labs_publication_date || w?.labsPublicationDate || '', performance: w?.performance || '' });
    const fetchFresh = async () => {
      if (!ctx.api || !ctx.rateLimiter) return null;
      try {
        // 10s 超时：限流排队 + API 网络慢时不让世界资料无限等待
        const result = await Promise.race([
          ctx.rateLimiter.execute(() => ctx.api._request('GET', `/worlds/${worldId}`)),
          new Promise((_, rej) => setTimeout(() => rej(new Error('world fetch timeout')), 10000)),
        ]);
        if (result.status === 200 && result.data) {
          worldUnavailable.delete(worldId);   // 之前判过不可见、现在能取到 ⇒ 撤销标记
          const w = result.data;
          ctx.storage.upsertWorld({ worldId, name: w.name || '', authorId: w.authorId || '', authorName: w.authorName || '', imageUrl: w.imageUrl || '', description: w.description || '', tags: w.tags || [] });
          eventsMetaRev += 1;
          hotEventsPageCache.clear();
          return pick(w);
        }
        // VRChat 对无权查看/已下架的世界返回 404（不是 403）⇒ 先记下来供界面标注；若之后取到名字会撤销标记（404 实测有过暂时态）
        if (result.status === 404 || result.status === 403) {
          worldUnavailable.add(worldId);
          eventsMetaRev += 1;
          hotEventsPageCache.clear();
        }
      } catch { /* 超时/失败返回 null，由调用方回退缓存或占位 */ }
      worldFetchCooldown.set(worldId, Date.now());   // 失败冷却（💡1），避免每请求重试一个不可见世界
      return null;
    };
    const cached = ctx.storage.getWorldName(worldId);
    if (cached?.name) {
      // world_cache.tags 存的是 JSON 字符串，解析后用于缓存完整性判断
      let cachedTags = cached.tags;
      if (typeof cachedTags === 'string') { try { cachedTags = JSON.parse(cachedTags || '[]'); } catch { cachedTags = []; } }
      // 缓存含标签且带 version 才视为完整（旧缓存缺 version/heat 等字段，需 fetchFresh 补齐一次）
      if (cached.description && Array.isArray(cachedTags) && cachedTags.length && cached.version != null) return { ...pick(cached), tags: cachedTags, note: cached.note || '', unavailable: worldUnavailable.has(worldId) };
      const fresh = await fetchFresh().catch(() => null);
      return fresh ? { ...fresh, note: cached.note || '', unavailable: worldUnavailable.has(worldId) } : { ...pick(cached), tags: cachedTags, note: cached.note || '', unavailable: worldUnavailable.has(worldId) };
    }
    const fresh = await fetchFresh().catch(() => null);
    return { ...(fresh || { worldId, name: '' }), unavailable: worldUnavailable.has(worldId) };
  });
  loader.serviceOwners.set('dashboard.world', 'core');

  // 世界本地游玩统计（VRCX 对齐：最后游玩时间 / 游玩次数 / 总停留时长）——events 里我的 user-location 记录
  loader.services.set('dashboard.worldHistory', ({ worldId } = {}) => {
    if (typeof worldId !== 'string' || !worldId.startsWith('wrld_')) return { visits: 0, minutes: 0, last: '' };
    try {
      // 会话切分（与 gameSessions 同口径）：进入世界开段、离线关段、同世界延续；
      // 跨世界间隔不计入（旧实现按 LIKE 事件时间差累加会把 A→B→A 的 B 段算进 A）
      const rows = ctx.storage.query(
        `SELECT e.world_id AS worldId, e.created_at AS createdAt, e.content_json AS content FROM events e
         WHERE e.type = 'user-location' ORDER BY e.created_at ASC`);
      const segs = [];
      let cur = null;
      for (const r of rows) {
        let loc = '';
        try { loc = (JSON.parse(r.content || '{}').location) || ''; } catch { /* 脏数据忽略 */ }
        const inWorld = r.worldId && String(r.worldId).startsWith('wrld_');
        if (inWorld) {
          if (cur && cur.worldId === r.worldId) { cur.lastSeen = r.createdAt; continue; }
          if (cur) { cur.end = r.createdAt; segs.push(cur); }
          cur = { worldId: r.worldId, start: r.createdAt, lastSeen: r.createdAt };
        } else if (cur && (loc === 'offline:offline' || loc === 'offline')) {
          cur.end = r.createdAt; segs.push(cur); cur = null;
        }
      }
      // 末段不封口修复：仍在世界（未记录离线）→ 封到 lastSeen（避免虚增未来时间）
      if (cur) { cur.end = cur.lastSeen; segs.push(cur); }
      let visits = 0, minutes = 0, last = '';
      for (const s of segs) {
        if (s.worldId !== worldId) continue;
        visits++;
        minutes += Math.max(1, Math.round((Date.parse(s.end) - Date.parse(s.start)) / 60000));
        if (s.lastSeen > last) last = s.lastSeen;
      }
      return { visits, minutes, last };
    } catch { return { visits: 0, minutes: 0, last: '' }; }
  });
  loader.serviceOwners.set('dashboard.worldHistory', 'core');

  // 世界实时实例（在线实例列表是实时数据，不缓存——每次拉最新 /worlds/{id}）
  // 房主信息缓存与并发闸挂在服务作用域，跨请求复用（TTL 5 分钟、有界 500 条、并发上限 6）
  const instOwnerCache = new Map();
  const MAX_INST_OWNER_CACHE = 500;
  const IO_TTL = 5 * 60 * 1000;
  const IO_MAX = 6;
  let _ioActive = 0;
  const _ioWaiters = [];
  const _ioAcquire = () => {
    if (_ioActive < IO_MAX) { _ioActive++; return Promise.resolve(); }
    return new Promise((res) => _ioWaiters.push(res));
  };
  const _ioRelease = () => {
    const next = _ioWaiters.shift();
    if (next) next();          // 名额直接转交，不先减再加
    else _ioActive--;
  };
  loader.services.set('dashboard.worldInstances', async ({ worldId } = {}) => {
    if (typeof worldId !== 'string' || !worldId.startsWith('wrld_')) return { instances: [], publicOccupants: 0, privateOccupants: 0, occupants: 0 };
    if (!ctx.api || !ctx.rateLimiter) return { instances: [], publicOccupants: 0, privateOccupants: 0, occupants: 0 };
    const parseLoc = (loc) => {
      // world.instances 的 location 是纯实例部分（无 worldId 前缀）：如 "86595~group(grp_xxx)~groupAccessType(public)~region(jp)"
      const s = String(loc || '');
      const instId = (s.match(/^([^~]+)/) || [])[1] || '';
      // friends+ 必须排在 friends 前（交替从左到右，否则 friends 先吃掉 friends+ 前缀）
      const tm = s.match(/~((?:friends\+|private|hidden|friends|group|public))\(([^)]+)\)/);
      const gat = (s.match(/~groupAccessType\(([^)]+)\)/) || [])[1] || '';
      return { instId, type: tm ? tm[1] : 'public', ownerId: tm ? tm[2] : '', groupAccessType: gat };
    };
    try {
      const r = await Promise.race([
        ctx.rateLimiter.execute(() => ctx.api._request('GET', `/worlds/${worldId}`)),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000)),
      ]);
      if (r.status === 200 && r.data) {
        const w = r.data;
        // 房主信息增强（用户显示头像+用户名；群组显示群组头像+群组名）：
        // - 群组房：拉 /groups/{id} 拿群组名/图标
        // - 普通房：world.instances 不给 owner，拉 /instances/{worldId}:{loc} 拿 ownerId
        // 并行拉取（弹窗低频，不走全局限流，8s 超时兜底）；结果 5 分钟内存缓存
        const friendMap = {};
        try {
          for (const fr of ctx.storage.query('SELECT user_id, display_name, avatar_image_url, user_icon FROM friends')) {
            friendMap[fr.user_id] = { name: fr.display_name || '', avatar: avatarOf(fr.user_icon, fr.avatar_image_url) };
          }
        } catch { /* 好友查询失败不影响实例 */ }
        const fetchInstApi = async (path) => {
          if (!ctx.api) return null;
          await _ioAcquire();
          try {
            const rr = await Promise.race([
              ctx.api._request('GET', path),
              new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
            ]);
            return rr.status === 200 && rr.data ? rr.data : null;
          } catch { return null; }
          finally { _ioRelease(); }
        };
        const ownerFor = async (p, loc) => {
          const key = p.type === 'group' ? 'g:' + p.ownerId : 'i:' + worldId + ':' + loc;
          const hit = instOwnerCache.get(key);
          if (hit && Date.now() - hit.t < IO_TTL) return hit.v;
          let v = null;
          try {
            if (p.type === 'group') {
              const g = await fetchInstApi(`/groups/${p.ownerId}`);
              v = { kind: 'group', id: p.ownerId, name: (g && (g.name || g.displayName)) || '', avatar: (g && (g.iconUrl || g.$thumbnailUrl)) || '' };
            } else if (p.ownerId) {
              const f = friendMap[p.ownerId];
              v = { kind: 'user', id: p.ownerId, name: f ? f.name : '', avatar: f ? f.avatar : '' };
            } else {
              const d = await fetchInstApi(`/instances/${worldId}:${loc}`);
              const uid = d && d.ownerId ? d.ownerId : '';
              if (uid) {
                const f = friendMap[uid];
                v = {
                  kind: 'user', id: uid,
                  name: f ? f.name : (d.displayName || ''),
                  avatar: f ? f.avatar : avatarThumb(d.currentAvatarThumbnailImageUrl || d.currentAvatarImageUrl || ''),
                  // 实例标题（VRChat+ 实例自定义名，如"#我俩岁了我告老师了"）
                  instanceName: (d && (d.displayName || d.name)) || '',
                };
              }
            }
            if (v) {
              setBoundedMap(
                instOwnerCache,
                key,
                { t: Date.now(), v },
                MAX_INST_OWNER_CACHE,
                (entry, now) => !entry || now - entry.t >= IO_TTL
              );
            }
          } catch { /* owner 解析失败置空 */ }
          return v;
        };
        const raw = Array.isArray(w.instances) ? w.instances : [];
        const instances = await Promise.all(raw.map(async ([loc, cnt]) => {
          const p = parseLoc(loc);
          const owner = await ownerFor(p, loc);
          return { location: loc, count: cnt, type: p.type === 'group' ? 'group' : p.type, groupAccessType: p.groupAccessType || '', shortName: p.instId, owner };
        }));
        return {
          instances,
          publicOccupants: w.publicOccupants || w.public_occupants || 0,
          privateOccupants: w.privateOccupants || w.private_occupants || 0,
          occupants: w.occupants || 0,
        };
      }
    } catch { /* 失败返回空 */ }
    return { instances: [], publicOccupants: 0, privateOccupants: 0, occupants: 0 };
  });
  loader.serviceOwners.set('dashboard.worldInstances', 'core');

  // 实例详情（房主/容量/在线用户——VRChat /instances/{location}，world.instances 不给普通房房主）
  loader.services.set('dashboard.instance', async ({ location } = {}) => {
    if (typeof location !== 'string' || !location) return { error: 'location required' };
    if (!ctx.api || !ctx.rateLimiter) return { error: 'no api' };
    // VRChat /instances/{worldId}:{instanceId} 接受完整 location，且 ~ ( ) 需保持未编码（cURL 示例如此）
    try {
      const r = await Promise.race([
        ctx.rateLimiter.execute(() => ctx.api._request('GET', `/instances/${location}`)),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000)),
      ]);
      if (r.status === 200 && r.data) {
        const d = r.data;
        let ownerName = '', ownerAvatar = '';
        if (d.ownerId) {
          try {
            const fr = ctx.storage.query('SELECT display_name, avatar_image_url FROM friends WHERE user_id=$u', { $u: d.ownerId })[0];
            if (fr) { ownerName = fr.display_name || ''; ownerAvatar = avatarThumb(fr.avatar_image_url || ''); }
          } catch { /* 房主名查询失败不影响 */ }
        }
        return {
          location,
          name: d.name || '',
          displayName: d.displayName || d.name || '',
          ownerId: d.ownerId || '',
          ownerName,
          ownerAvatar,
          capacity: d.capacity || 0,
          region: d.region || '',
          type: d.type || '',
          users: Array.isArray(d.users) ? d.users.map((u) => ({
            id: u.id || u.userId || '',
            displayName: u.displayName || u.username || '',
            avatarUrl: avatarOf(u.userIcon, u.currentAvatarThumbnailImageUrl || u.currentAvatarImageUrl),
          })) : [],
          worldId: (d.world && d.world.id) || '',
          worldName: (d.world && d.world.name) || '',
        };
      }
    } catch { /* 失败返回空 */ }
    return { location, error: 'instance fetch failed' };
  });
  loader.serviceOwners.set('dashboard.instance', 'core');

  // 用户详情聚合（VRCX-Luo UserDialog 对齐）：资料/共同好友/群组/创建的世界/模型 + 本地统计
  // 性能：API 部分 5 分钟内存缓存（弹窗重复打开秒开）；弹窗低频请求不走全局限流队列（避免 5 个串行排队 ~13s）
  const userProfileCache = new Map();
  const UP_TTL = 5 * 60 * 1000;
  loader.services.set('dashboard.userProfile', async ({ userId } = {}) => {
    if (typeof userId !== 'string' || !userId.startsWith('usr_')) return { error: 'invalid userId' };
    const fetchApi = async (path) => {
      if (!ctx.api) return null;
      try {
        const r = await Promise.race([
          ctx.api._request('GET', path),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
        ]);
        return r.status === 200 && r.data ? r.data : null;
      } catch { return null; }
    };
    const uid = encodeURIComponent(userId);
    let user, groups, worlds, avatars, favoriteWorlds;
    const cached = userProfileCache.get(userId);
    if (cached && Date.now() - cached.time < UP_TTL) {
      ({ user, groups, worlds, avatars, favoriteWorlds } = cached);
    } else {
      const selfId = (ctx.api && ctx.api.currentUser && ctx.api.currentUser.id) || '';
      const [u, g, w, av] = await Promise.all([
        fetchApi(`/users/${uid}`),
        fetchApi(`/users/${uid}/groups`),
        fetchApi(`/worlds?userId=${uid}&n=50`),
        // 他人模型列表 VRChat 403（只能查自己）——跳过避免白等，弹窗仍可看群组/世界/共同好友
        userId === selfId ? fetchApi(`/avatars?userId=${uid}&n=50`) : Promise.resolve(null),
      ]);
      user = u; groups = g; worlds = w; avatars = av;
      // 该用户的收藏世界（VRChat 公开收藏：/favorite/groups?ownerId + /worlds/favorites?ownerId&tag，VRCX 同款）
      favoriteWorlds = [];
      try {
        const favGroupsRaw = await fetchApi(`/favorite/groups?ownerId=${uid}&n=100&offset=0`);
        if (Array.isArray(favGroupsRaw)) {
          const groupTasks = favGroupsRaw
            .filter((gr) => gr && (gr.type === 'world' || gr.type === 'vrcPlusWorld'))
            .map(async (gr) => {
              // VRChat worlds/favorites 需同时传 ownerId + userId 才查他人收藏（VRCX getFavoriteWorlds 同款参数）
              const favs = await fetchApi(`/worlds/favorites?ownerId=${uid}&userId=${uid}&tag=${encodeURIComponent(gr.name || '')}&n=100&offset=0`);
              return {
                name: gr.displayName || gr.name || '',
                visibility: gr.visibility || '', // public / friends / private
                worlds: (Array.isArray(favs) ? favs : []).map((x) => ({
                  worldId: x.id || x.worldId || '',
                  name: x.name || x.worldName || '',
                  imageUrl: imgProxy(x.imageUrl || x.thumbnailImageUrl || ''),
                  authorName: x.authorName || '',
                })),
              };
            });
          favoriteWorlds = (await Promise.all(groupTasks)).filter(Boolean);
        }
      } catch { favoriteWorlds = []; }
      userProfileCache.set(userId, { time: Date.now(), user, groups, worlds, avatars, favoriteWorlds });
    }
    // 共同好友：VRChat 专用端点 /users/{id}/mutuals/friends（服务器直接算共同好友，无需对方开启"共享好友列表"）
    // 旧实现用 /users/{id}/friends（对方全部好友）+ 本地交集，对方关闭共享时为空 → 共同好友不显示
    const mf = await fetchApi(`/users/${uid}/mutuals/friends`);
    const mutualFriends = Array.isArray(mf) ? mf : [];
    // 共同群组：对称共同好友（/users/{id}/mutuals/groups，2026-09-10 探测验证可用）
    const mg = await fetchApi(`/users/${uid}/mutuals/groups`).catch(() => null);
    const mutualGroups = Array.isArray(mg) ? mg : [];
    // 本地统计（events 表）
    const q1 = (sql, p) => { try { return ctx.storage.query(sql, p); } catch { return []; } };
    const lastActivityRow = q1(`SELECT MAX(created_at) v FROM events WHERE user_id=$u`, { $u: userId })[0];
    const lastOnlineRow = q1(`SELECT MAX(created_at) v FROM events WHERE user_id=$u AND type IN ('friend-online','friend-location')`, { $u: userId })[0];
    const joinCount = q1(`SELECT COUNT(*) c FROM events WHERE user_id=$u AND type='friend-online'`, { $u: userId })[0]?.c || 0;
    // 见面统计（VRCX 对齐）：
    // VRCX 桌面用本地 gamelog（世界内 OnPlayerJoined/Left）——我在场时对方进出，joinCount=COUNT(DISTINCT location)、timeSpent=SUM(停留时长)。
    // 服务端没有该数据源，用 WS 位置事件推算同屏：我的位置段 ∩ 对方位置段 且 instance 相同（段重叠）。
    const mySegRaw = q1(`SELECT json_extract(content_json,'$.location') loc, created_at at FROM events WHERE type='user-location' AND json_extract(content_json,'$.location') LIKE '%:%' ORDER BY created_at ASC`);
    const theirSegRaw = q1(`SELECT json_extract(content_json,'$.location') loc, created_at at FROM events WHERE user_id=$u AND type='friend-location' AND json_extract(content_json,'$.location') LIKE '%:%' ORDER BY created_at ASC`, { $u: userId });
    const buildSegs = (rows) => {
      const segs = [];
      for (let i = 0; i < rows.length; i++) {
        if (!rows[i].loc) continue;
        const start = new Date(rows[i].at).getTime();
        const end = (i + 1 < rows.length) ? new Date(rows[i + 1].at).getTime() : Date.now();
        if (Number.isFinite(start) && end >= start) segs.push({ loc: String(rows[i].loc), start, end });
      }
      return segs;
    };
    const mySegs = buildSegs(mySegRaw);
    const theirSegs = buildSegs(theirSegRaw);
    let timeSpentMs = 0;          // 同屏重叠时长（一起游玩的时长）
    let lastMeet = '';            // 最后一次同屏开始时间
    let lastMeetMs = 0;
    const meetLocSet = new Set(); // 同屏过的不同实例（见面的次数 ≈ DISTINCT location）
    // 双指针归并 O(N+M)：mySegs 与 theirSegs 均按时间升序且各自区间互不重叠，既避免全量历史 O(N×M) 扫描，又完整保留 90 天前的历史同屏口径
    let i = 0;
    let j = 0;
    while (i < mySegs.length && j < theirSegs.length) {
      const ms = mySegs[i];
      const ts = theirSegs[j];
      const s = Math.max(ts.start, ms.start);
      const e = Math.min(ts.end, ms.end);
      if (e > s && ts.loc === ms.loc) {
        meetLocSet.add(ts.loc);
        timeSpentMs += e - s;
        if (ts.start > lastMeetMs) {
          lastMeetMs = ts.start;
          lastMeet = new Date(ts.start).toISOString();
        }
      }
      if (ms.end <= ts.end) i++;
      else j++;
    }
    // 本地 friend 行（最近数据：位置/平台/签名/信任等）
    const localFriend = q1(`SELECT display_name displayName, is_online isOnline, location, world_name worldName, platform, status, status_description statusDescription, trust_level trustLevel, memo, last_seen lastSeen, avatar_image_url avatarUrl, user_icon userIcon, bio FROM friends WHERE user_id=$u`, { $u: userId })[0] || null;
    if (localFriend) localFriend.avatarUrl = avatarOf(localFriend.userIcon, localFriend.avatarUrl);
    // 模型名（currentAvatarImageUrl → file id → planet_cache avatar_name）
    let avatarName = '';
    try {
      // 2026-09-22 评审纠正：本处原来漏改（仍是旧正则 ✗）且条件里用了未绑定的 fid ✗ ⇒ ReferenceError 被 catch 吞掉 ⇒ 模型名恒空
      const fid = avatarFileId(user && (user.currentAvatarImageUrl || user.currentAvatarThumbnailImageUrl || user.iconUrl) || '') || '';
      if (fid) {   // 2026-09-22 #225：原为 if (fm) ✗ —— 非好友/无 avimg 映射时整段被跳过 ⇒ 好友详情模型名恒空 ✓
        const anCache = loader._avatarNameCache || (loader._avatarNameCache = new Map());
        if (fid && anCache.has(fid)) avatarName = anCache.get(fid);
        else {
          const ar = ctx.storage.query(`SELECT payload FROM planet_cache WHERE key=$k`, { $k: `avatar_name:${fid}` })[0];
          if (ar) { try { const v = JSON.parse(ar.payload); if (v && v.name) avatarName = v.name; } catch { /* ignore */ } }
        }
      }
    } catch { /* 模型名解析失败不影响 */ }
    // 展示群组：isRepresenting 优先，否则第一个
    const groupArr = Array.isArray(groups) ? groups : [];
    const representedGroup = groupArr.find((g) => g && g.isRepresenting) || groupArr[0] || null;
    // 本次在线时长（当前在线时：从最近 friend-online/location 或本地 last_seen 起算）
    let currentOnlineMs = 0;
    if (localFriend && localFriend.isOnline) {
      const t = (lastOnlineRow && lastOnlineRow.v) || localFriend.lastSeen || null;
      if (t) currentOnlineMs = Date.now() - new Date(t).getTime();
    }
    const dateFriendedRow = q1(`SELECT MIN(created_at) v FROM events WHERE user_id=$u AND type='friend-add'`, { $u: userId })[0];
    const pickGroup = (g) => ({ id: g.id || g.groupId || '', name: g.name || '', iconUrl: imgProxy(g.iconUrl || g.$thumbnailUrl || ''), memberCount: g.memberCount || 0, shortCode: g.shortCode || '', isRepresenting: !!g.isRepresenting });
    const pickWorld = (w) => ({ id: w.id || '', name: w.name || '', imageUrl: imgProxy(w.imageUrl || w.thumbnailImageUrl || ''), authorName: w.authorName || '', description: w.description || '', capacity: w.capacity || 0, favorites: w.favorites || 0, visits: w.visits || 0, releaseStatus: w.releaseStatus || '', createdAt: w.createdAt || '' });
    const pickAvatar = (a) => ({ id: a.id || '', name: a.name || '', thumbnailImageUrl: imgProxy(a.thumbnailImageUrl || ''), imageUrl: imgProxy(a.imageUrl || ''), releaseStatus: a.releaseStatus || '', tags: Array.isArray(a.tags) ? a.tags : [] });
    // 2026-09-22：把追踪行的本地备注一起带出（弹窗里直接编辑；免得多挂一个常驻 Dialog）
    let trackedMemo = '';
    try {
      const tm = ctx.storage.query('SELECT memo FROM tracked_non_friends WHERE user_id = $u', { $u: userId })[0];
      trackedMemo = (tm && tm.memo) || '';
    } catch { /* 忽略 */ }
    return {
      user,
      avatarName,
      trackedMemo,   // 2026-09-22：追踪行备注（弹窗可编辑）
      representedGroup: representedGroup ? pickGroup(representedGroup) : null,
      mutualFriendCount: mutualFriends.length,
      mutualFriends: mutualFriends.map((f) => ({ id: f.id, displayName: f.displayName || '', avatarUrl: avatarOf(f.userIcon, f.currentAvatarImageUrl || f.currentAvatarThumbnailImageUrl) })),
      mutualGroupCount: mutualGroups.length,
      mutualGroups: mutualGroups.map(pickGroup),
      groups: groupArr.map(pickGroup),
      favoriteWorlds,
      worlds: Array.isArray(worlds) ? worlds.map(pickWorld) : [],
      avatars: Array.isArray(avatars) ? avatars.map(pickAvatar) : [],
      stats: {
        lastActivity: (user && user.last_activity) || (lastActivityRow && lastActivityRow.v) || '',
        lastOnline: (lastOnlineRow && lastOnlineRow.v) || '',
        joinCount,
        currentOnlineMs,
        meetCount: meetLocSet.size,
        lastMeet,
        timeSpentMs,
        dateJoined: (user && user.date_joined) || '',
        allowAvatarCopying: !!(user && user.allowAvatarCopying),
        dateFriended: (dateFriendedRow && dateFriendedRow.v) || '',
        onlineFriends: (user && Array.isArray(user.onlineFriends)) ? user.onlineFriends.length : 0,
      },
      localFriend,
    };
  });
  loader.serviceOwners.set('dashboard.userProfile', 'core');

  // ── 动态状态（按在线好友数量自动更新自定义状态）──
  // 读写走 ctx.statusSync（DynamicStatusSync，start-monitor 初始化；默认关闭，config 表 dynamic_status 键）。
  // service 层只做转发——引擎逻辑（限流/冷却/PUT）见 core/status-sync.js。
  loader.services.set('dashboard.dynamicStatusGet', () => {
    const sync = ctx.statusSync;
    if (!sync) return { enabled: false, template: '', error: 'status-sync 未初始化' };
    return {
      ...sync.config,
      onlineNow: ctx.friendState?.getOnlineCount() ?? null,
      lastSent: sync._lastSent || '',
      lastAt: sync._lastAt ? new Date(sync._lastAt).toISOString() : '',
      lastPutError: sync._lastPutError || '',
      minIntervalMs: 65_000,
    };
  });
  loader.serviceOwners.set('dashboard.dynamicStatusGet', 'core');
  // ⚠️ 这里必须是 async：await_handle_sync 返回 Promise，同步 service 会把它原样塞进响应
  // （JSON 序列化成 {}）⇒ 面板永远拿不到 syncResult（action/reason），「保存并立即同步」形同没同步。
  loader.services.set('dashboard.dynamicStatusSet', async ({ enabled, mode, template, separator, syncNow = true } = {}) => {
    const sync = ctx.statusSync;
    if (!sync) return { ok: false, error: 'status-sync 未初始化' };
    if (enabled !== undefined && typeof enabled !== 'boolean') return { ok: false, error: 'enabled 必须是 boolean' };
    if (template !== undefined && typeof template !== 'string') return { ok: false, error: 'template 必须是 string' };
    if (mode !== undefined && mode !== 'fixed' && mode !== 'suffix') return { ok: false, error: 'mode 必须是 fixed / suffix' };
    if (separator !== undefined && typeof separator !== 'string') return { ok: false, error: 'separator 必须是 string' };
    const config = sync.setConfig({
      ...(enabled !== undefined ? { enabled } : {}),
      ...(mode !== undefined ? { mode } : {}),
      ...(template !== undefined ? { template } : {}),
      ...(separator !== undefined ? { separator } : {}),
    });
    // ⚠️ 这里必须 await：await_handle_sync 是 async 函数，漏掉 await 会把 Promise 直接放进响应
    // （JSON 序列化成 {}）⇒ 面板拿不到 syncResult（action/reason/statusDescription）。
    const syncResult = syncNow ? await await_handle_sync(sync, config.enabled) : { action: 'skipped', reason: 'not-sync-now' };
    return { ok: true, config, syncResult };
  });
  loader.serviceOwners.set('dashboard.dynamicStatusSet', 'core');

  // ── 好友地图统计（#165 数据层的 dashboard 消费面）──
  // 复用 MCP 工具 handler（同一 ctx 单例）；imageUrl 转 imgProxy 供前端 <img> 直连。
  loader.services.set('dashboard.friendWorldStats', ({ days = 30, limit = 20 } = {}) => {
    const d = Math.min(Math.max(Number.parseInt(days, 10) || 30, 1), 365);
    const lim = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), 100);
    const key = `${d}:${lim}`;
    const wm = eventsWatermark();
    const now = Date.now();
    const memoHit = friendWorldStatsMemo.get(key);
    if (memoHit && memoHit.wm === wm && now - memoHit.at < 60_000) return memoHit.value;
    const r = handleGetFriendWorldStats({ days: d, limit: lim });
    const out = {
      ...r,
      stats: r.stats.map((s) => ({
        ...s,
        imageUrl: s.imageUrl ? `/api/dashboard/image-proxy?url=${encodeURIComponent(s.imageUrl)}` : '',
      })),
    };
    setBoundedMap(friendWorldStatsMemo, key, { wm, at: now, value: out }, 32);
    return out;
  });
  loader.serviceOwners.set('dashboard.friendWorldStats', 'core');
}

// 动态状态 Set 的立即同步（service 内 await 引擎；force=绕过开关与冷却——用户显式保存即意图明确）
async function await_handle_sync(sync, enabled) {
  try { return await sync.sync(enabled); } catch (e) { return { action: 'failed', reason: String(e.message || e) }; }
}
