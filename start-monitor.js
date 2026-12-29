/**
 * VRChat 好友监控系统 — 主入口
 * 
 * 独立 MCP 服务（不依赖 VRCX-0）
 * 提供 WebSocket 实时监控 + SQLite 存储 + MCP 工具服务
 * 
 * 启动: node start-monitor.js
 */
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import net from 'node:net';

import { ctx, log, refreshWatchlistCache } from './core/server-context.js';
import { isWebPresence } from './core/event-pipeline.js';
import { readOnlineCountIncludeWeb, isOnlineForCount } from './core/online-count-policy.js';
import { refreshFriendList } from './core/friend-refresh.js';
import { avatarFileId, parseAvatarName } from './core/img-util.js';
import { fetchProfileBio } from './core/profile-bio.js';   // 简介真值只能从 GET /profile/{id} 取（user 对象已无 bio 键，2026-10-07）   // 2026-09-22 #225：fileId 提取统一走它（支持 /image/ 形态 + 代理 URL 还原）；#233 由 parseAvatarName 解析模型名
import { initLogger, getLevelName, getLogger } from './core/logger.js';
import { recordOpsLog, setOpsLogSink } from './core/ops-log.js';
import * as registry from './core/registry.js';
import { isSafeModeEnabled, DESTRUCTIVE_TOOLS } from './core/safe-mode.js';
import { Storage } from './core/storage.js';
import { RateLimiter } from './core/rate-limiter.js';
import { VrchatApiClient } from './vrchat-api.js';
import { WsManager } from './core/ws-manager.js';
import { EventPipeline } from './core/event-pipeline.js';
import { createImageKindResolver } from './core/image-kind.js';
import { FriendStateManager } from './core/friend-state.js';
import { DynamicStatusSync } from './core/status-sync.js';
import { createServer } from './core/http-server.js';
import { PluginLoader } from './core/plugin-loader.js';
import { registerDashboardServices } from './core/dashboard-services.js';
import { migrateLegacyData } from './core/migrate-legacy-data.js';
import { fetchOtpFromEmail } from './core/otp-fetcher.js';
import {
  getCreators, addCreator, removeCreator,
  scanCreatorWorlds, getWorldDigest,
} from './core/fetch-x-worlds.js';
import { browserFetchMany } from './core/browser-fetch.js';
import {
  handleScanNewWorlds, handleGetNewWorlds, handleRateWorld, handleMarkWorldVisited,
  handleSetWorldSleep,
  handleAddToBacklog, handleGetBacklog, handleRemoveFromBacklog, handleSearchWorlds,
} from './core/tools/misc.js';
import {
  handleGetFavoriteFriendsLocations, handleSetJoinPreference, handleGetJoinPreference,
  handleRecordJoinChoice, handleGetJoinLearning, handleRecommendJoin,
} from './core/tools/recommend.js';
import { handleRecommendWorlds } from './core/tools/recommend-worlds.js';
import { parseTotpSecret, generateTotp } from './core/totp.js';
import { notifier } from './core/notifier.js';
import { buildChannels } from './core/notify-channels.js';
import { decideTrackedFail } from './core/tracked-fail-policy.js';
import { pickOfflineWindowStart } from './core/offline-window.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const logApp = getLogger('app');
const logMCP = getLogger('mcp');

// ── .env 加载（只取 VRC_MONITOR_*）──
// 注意：无条件覆盖 process.env——服务被插件 spawn 时可能继承旧值，跳过会导致 .env 配置失效
// 个人配置（分组权重/联系人名单/DB 路径等）放仓库根 .env（.gitignore 已忽略），不硬编码进代码
try {
  const envFile = path.join(__dirname, '.env');
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, 'utf-8').split(/\r?\n/)) {
      const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (m && m[1].startsWith('VRC_MONITOR_')) {
        process.env[m[1]] = m[2];
      }
    }
  }
} catch (e) { /* .env 加载失败不阻断 */ }

// ── 路径常量 → 写入 ctx.paths ──
// DB / 备份目录 / Cookie / 凭据可通过环境变量覆盖（Docker 部署时由 compose 显式传入）
const rawPort = parseInt(process.env.VRC_MONITOR_PORT || '8799', 10);
const PORT = Number.isNaN(rawPort) || rawPort <= 0 || rawPort > 65535 ? 8799 : rawPort;
const HOST = process.env.VRC_MONITOR_HOST || '127.0.0.1';
const COOKIE_FILE = process.env.VRC_MONITOR_COOKIE_FILE || path.join(__dirname, 'data', 'auth_cookie.txt');
const CRED_FILE = process.env.VRC_MONITOR_CRED_FILE || path.join(__dirname, 'credentials.json');
const NOTIFY_FILE = path.join(__dirname, 'notify-config.json');
const DB_PATH = process.env.VRC_MONITOR_DB_PATH
  ? path.resolve(process.env.VRC_MONITOR_DB_PATH)
  : path.join(__dirname, 'data', 'vrc-monitor.sqlite3');
const BACKUP_DIR = process.env.VRC_MONITOR_BACKUP_DIR
  ? path.resolve(process.env.VRC_MONITOR_BACKUP_DIR)
  : path.join(__dirname, 'data', 'backups');
const BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000; // 每 24h 自动备份

Object.assign(ctx.paths, { __dirname, PORT, HOST, COOKIE_FILE, CRED_FILE, DB_PATH, BACKUP_DIR, BACKUP_INTERVAL_MS });

// ── 日志配置 → 写入 ctx.paths（供其他模块/插件查询）──
// LOG_DIR/LOG_LEVEL/LOG_FORMAT 由 logger 自行从 env 解析，这里只在 main() 初始化后回填可读值
// 见 main() 顶部 initLogger() 逻辑

// ── WebSocket 事件 → 好友状态更新 ──
async function _updateFriendState(event) {
  const { friendState } = ctx;
  switch (event.type) {
    case 'friend-online':
      friendState.setOnline(event.userId, {
        displayName: event.displayName,
        location: event.location,
        worldId: event.worldId,
      });
      break;
    case 'friend-offline':
      friendState.setOffline(event.userId);
      break;
    case 'friend-location':
      friendState.updateLocation(event.userId, {
        displayName: event.displayName,
        location: event.location,
        worldId: event.worldId,
      });
      break;
    case 'friend-active':
      friendState.setOnline(event.userId);
      break;
  }
}

// ── WebSocket 重连后刷新全量在线状态 ──
// 每个好友「最近一次对账确认他在在线集合里」的时刻。
// ⚠️ 必须模块级、跨轮保留：对账要处理的 stale 行必然【不在本轮】在线集合里（在即 continue），
//    所以只有跨轮保留的值才能作为 pickOfflineWindowStart 的 lastOnlineSeen 候选真正生效
//    （此前它是每次调用新建的局部 Map，那个候选恒为 undefined —— review 指出）。
const lastOnlineAt = new Map();
// 网页/移动端在线是否计入「在线好友数」（默认计入；VRC_MONITOR_ONLINE_INCLUDE_WEB=0 只算游戏内）
// ⚠️ 不用模块级常量：与仓库其它开关一致，调用时读取（运行期改 env 能生效）

// 对账定时器：模块级（不用 globalThis —— 那是临时/取巧的写法，且会污染全局）
let onlineReconcileTimer = null;

async function _refreshOnlineState() {
  const { api, friendState, storage } = ctx;
  try {
    // offline=false = 仅返回在线+active 好友（docs vrchat.community /reference/get-friends；
    // 注意 offline=true 是「仅离线」，不是全量）。分页拉全，任何一页失败则放弃本轮对账（防误标）
    const online = [];
    let offset = 0, complete = false;
    for (let i = 0; i < 6; i++) {
      const r = await api._request('GET', `/auth/user/friends?offline=false&n=100&offset=${offset}`);
      if (r.status !== 200 || !Array.isArray(r.data)) break; // complete 保持 false → 跳过本轮对账
      online.push(...r.data);
      if (r.data.length < 100) { complete = true; break; }
      offset += r.data.length;
    }
    if (!complete) { log('[警告] 刷新在线状态: 好友列表未拉全，跳过本轮对账'); return; }

    friendState.batchSetOnline(online.map(f => ({
      userId: f.id,
      displayName: f.displayName,
      location: f.location || '',
      worldId: f.worldId || (f.location || '').split(':')[0],
      // 在线口径与 MCP get_online_friends 一致：仅「有有效 location」计在线（offline=false 返回含
      // active/菜单中用户，location 为空者不算在线——issue #114 ⚠️2 复测遗留修复）
      isOnline: isOnlineForCount(f, readOnlineCountIncludeWeb()),
    })));
    // 网页端在线自愈（2026-09-10 用户报 bug：转网页在线后 friends 表残留最后进房世界）。
    // REST 在线列表里 location='offline' 的条目=仅网页在线（VRChat 语义），把 platform/location
    // 真值落 friends 表并清残留世界——与 WS friend-active(platform=web) 修复同口径。
    for (const f of online) {
      if (f.location === 'offline' && isWebPresence(f.platform)) {
        try {
          storage.upsertFriend({ userId: f.id, platform: f.platform || 'web', location: 'offline', worldId: '', worldName: '', isOnline: true, lastSeen: f.last_activity || new Date().toISOString() });
        } catch { /* 单条失败不阻断对账 */ }
      }
    }

    // 断线窗口对账：WS 断开期间的好友下线事件会错过（下线不再广播），本地状态会卡在「在线」。
    // 好友表标记在线、但不在真实在线集合中的 → 置离线 + 补记 friend-offline 事件（动态流可见）。
    // 准确下线时刻在断线窗口内无法得知，记对账时刻。
    // lastOnlineAt 是模块级、跨轮保留的（见文件上方）——本轮只负责写入"此刻他在在线集合里"
    const onlineIds = new Set(online.map(f => f.id));
    const stale = storage.query(`SELECT user_id, display_name, last_seen FROM friends WHERE is_online = 1`);
    const nowIso = new Date().toISOString();
    for (const f of online) lastOnlineAt.set(f.id, nowIso);
    // API 掉线窗口起点 = WS 最近一次断开时刻（重连对账的「期间」语义）
    const disconnectedAt = ctx.wsManager && ctx.wsManager.disconnectedAt
      ? new Date(ctx.wsManager.disconnectedAt).toISOString() : '';
    let fixed = 0;
    for (const row of stale) {
      if (onlineIds.has(row.user_id)) continue;
      // 窗口下界 = 最后一次能证明他在线的时刻（三者取最大；纯函数见 core/offline-window.js）
      const anchorIso = pickOfflineWindowStart({
        lastSeen: row.last_seen || '',
        lastOnlineSeen: lastOnlineAt.get(row.user_id),
        disconnectedAt,
      });
      storage.upsertFriend({
        userId: row.user_id,
        isOnline: false,
        location: 'offline',
        lastSeen: nowIso,
        lastOffline: nowIso,
      });
      // 去重：重连风暴期 WS 实时下线可能已先入账（窗口内已有该好友的 offline 事件）→ 只修状态不补事件
      try {
        const since = anchorIso || disconnectedAt || new Date(Date.now() - 10 * 60_000).toISOString();
        const dup = storage.query(
          `SELECT id FROM events WHERE type = 'friend-offline' AND user_id = $uid AND created_at >= $since LIMIT 1`,
          { $uid: row.user_id, $since: since }
        );
        if (dup.length) { fixed++; continue; }
      } catch { /* 去重查询失败按无重复处理 */ }
      try {
        storage.insertEvent({
          type: 'friend-offline',
          userId: row.user_id,
          displayName: row.display_name || '',
          contentJson: {
            userId: row.user_id, location: 'offline',
            reconcile: true,
            offlineWindowStart: anchorIso || disconnectedAt,   // 最后一次确认他在线的时刻（窗口下界）
            detectedAt: nowIso,                    // 对账确认离线时刻
            lastSeen: row.last_seen || '',         // 好友最后活动时刻（更紧的下界）
          },
          worldId: '',
          worldName: '',
          createdAt: nowIso,
          source: 'api_poll',
        });
      } catch { /* 补事件失败不影响状态对账 */ }
      fixed++;
    }
    log(`[重连] 刷新在线状态: 在线 ${online.length} 人${fixed ? `，断线窗口对账补离线 ${fixed} 人` : ''}`);
  } catch (err) {
    log(`[警告] 刷新在线状态失败: ${err.message}`);
  }
}

// ── 好友头像/信任等级补全（低频）：拉全量好友列表，补齐头像为空或 trustLevel 缺失的（VRChat 对部分用户不返回 trustLevel 字段，但 tags 里有 system_trust_* 标记）
function inferTrustFromTags(tags) {
  // 对齐 VRCX computeTrustLevel（src/shared/utils/userTransforms.js）：system_trust_veteran→Trusted User / trusted→Known User / known→User / basic→New User
  const t = Array.isArray(tags) ? tags : [];
  if (t.includes('system_trust_veteran')) return 'Trusted User';
  if (t.includes('system_trust_trusted')) return 'Known User';
  if (t.includes('system_trust_known')) return 'User';
  if (t.includes('system_trust_basic')) return 'New User';
  return '';
}
async function _syncFriendAvatars() {
  const { api, rateLimiter, storage } = ctx;
  if (!api || !rateLimiter) return;
  let updated = 0;
  try {
    // 全量好友 = offline=false（在线+active）∪ offline=true（离线）——docs 实测：不传参数仅返回在线（2/13），
    // offline=true 仅离线（11/13）。旧实现只拉 offline=true，在线好友的头像/信任等级永远补不到。
    for (const flag of ['false', 'true']) {
    let offset = 0;
    for (let i = 0; i < 10; i++) {
      const r = await rateLimiter.execute(() => api._request('GET', `/auth/user/friends?offline=${flag}&n=100&offset=${offset}`));
      if (r.status !== 200 || !Array.isArray(r.data) || !r.data.length) break;
      for (const f of r.data) {
        // 模型 ID ↔ 图片映射：VRChat WS 推送的 friend-update 不含 currentAvatar（只有图片 URL），
        // 这里用全量好友列表建 imageUrl→avatarId 映射，供 events 服务富化模型变动事件的 avtr ID
        // 2026-09-22 #225：收敛到 avatarFileId()（原内联正则只认 /file/ ✗ ⇒ image 形态被静默跳过）
        // 2026-09-22 评审纠正：avatarFileId() 返回字符串 ✗（原来按 match 数组取 fm[1] ⇒ 键退化成 avimg:i，所有好友挤一个键、后写覆盖）
        const fm = avatarFileId(f.currentAvatarImageUrl) || '';
        if (fm && f.currentAvatar) {
          try { storage.setPlanetCache(`avimg:${fm}`, { avatarId: f.currentAvatar, at: Date.now() }); } catch { /* 落盘失败忽略 */ }
        }
        // VRChat API User 对象：头像字段 currentAvatarImageUrl/currentAvatarThumbnailImageUrl/userIcon，信任等级 trustLevel
        const av = f.currentAvatarImageUrl || f.currentAvatarThumbnailImageUrl || '';
        const ic = f.userIcon || '';
        const tl = f.trustLevel || inferTrustFromTags(f.tags);
        if (!av && !ic && !tl) continue;
        const ex = storage.getFriend(f.id);
        // issue #127 补漏：好友列表 API 响应带 f.displayName，但此前 upsert 未传 displayName，
        // 离线好友（无 WS 事件带名字）的 display_name 永远为空 → 前端显示 '?'。故：
        // ① 跳过条件要求 display_name 也已填（否则名字空的好友被 continue 漏掉）；
        // ② upsert 补传 displayName，下次头像同步即回填离线好友名字。
        if (ex && (ex.avatar_image_url || ex.user_icon) && ex.trust_level && ex.display_name) continue; // 头像+信任等级+display_name 都有则不覆盖
        storage.upsertFriend({ userId: f.id, displayName: f.displayName, avatarImageUrl: av, userIcon: ic, trustLevel: tl });
        updated++;
      }
      offset += r.data.length;
      if (r.data.length < 100) break;
    }
    }
    if (updated) log(`[头像] 好友头像补全: 更新 ${updated} 人（全量=在线+离线双列表）`);
  } catch (err) {
    log(`[警告] 好友头像补全失败: ${err.message}`);
  }
}

// ── 追踪非好友（VRCX-Luo 对齐）──
// VRChat 任何用户的 bio/status/头像都是公开的（GET /users/{id}），
// 非好友不推 WS 事件，只能定时拉取 diff 记录变化；同时用拉到的头像回填历史事件。
async function _seedTrackedNonFriends() {
  try {
    // 自己 userId：优先事件推导（user-location/user-update 只会是自己的事件，启动早期即可用），
    // /auth/user 在启动早期可能失败导致自己被误导入（2026-08-30 用户反馈）
    let selfId = ctx.storage.query(
      `SELECT user_id FROM events WHERE type IN ('user-location', 'user-update') AND user_id LIKE 'usr_%' LIMIT 1`
    )[0]?.user_id || '';
    const me = await ctx.rateLimiter.execute(() => ctx.api._request('GET', '/auth/user')).catch(() => null);
    if (me && me.status === 200 && me.data && me.data.id) {
      selfId = me.data.id || selfId;
      if (!ctx.serverState.authUser && me.data.displayName) {
        ctx.serverState.authUser = { id: me.data.id, displayName: me.data.displayName };
      }
      if (ctx.wsManager && typeof ctx.wsManager.clearAuthCooldown === 'function') {
        ctx.wsManager.clearAuthCooldown();
      }
    }
    // 启动清理：移除历史误导入的自己
    if (selfId) {
      const del = ctx.storage.run(`DELETE FROM tracked_non_friends WHERE user_id = $u`, { $u: selfId });
      if (del.changes > 0) log(`[清理] 追踪列表移除误导入的自己（${selfId.slice(0, 12)}…）`);
    }
    // 自动导入上限（issue #114 ⚠️3 复测遗留修复）：仅导入近 30 天出现过的非好友，最多 100 人——
    // 长历史全量导入会数百上千行，每小时逐人拉资料触发 VRChat 限流；手动添加不受此限
    const rows = ctx.storage.query(
      `SELECT user_id, MAX(display_name) AS dn FROM events
       WHERE user_id LIKE 'usr_%' AND user_id != ''
         AND created_at >= datetime('now', '-30 days')
       GROUP BY user_id
       LIMIT 100`
    );
    let added = 0;
    for (const r of rows) {
      if (r.user_id === selfId) continue;                 // 排除自己
      if (ctx.storage.getFriend(r.user_id)) continue;     // 排除当前好友
      // 已移除追踪的用户不再重新导入（removed_at 标记，INSERT OR IGNORE 不覆盖）
      const wasRemoved = ctx.storage.query(
        `SELECT user_id FROM tracked_non_friends WHERE user_id = $u AND removed_at != ''`,
        { $u: r.user_id });
      if (wasRemoved.length) continue;
      ctx.storage.run(
        `INSERT OR IGNORE INTO tracked_non_friends (user_id, display_name) VALUES ($u, $d)`,
        { $u: r.user_id, $d: r.dn || '' }
      );
      added++;
    }
    if (added) log(`[追踪] 追踪非好友: 自动导入 ${added} 人（历史非好友，定时拉取资料/头像）`);
  } catch (e) {
    log(`[警告] 追踪非好友初始化失败: ${e.message}`);
  }
}

let _trackedRefreshRunning = false;  // 手动/定时刷新并发闸（防重复 diff 事件）

const dn0 = (u) => u.display_name || u.user_id;

async function _refreshTrackedNonFriends() {
  const { api, rateLimiter, storage } = ctx;
  if (!api || !rateLimiter) return;
  const list = storage.query(`SELECT * FROM tracked_non_friends WHERE removed_at = ''`);
  if (!list.length) return;
  let ok = 0;
  for (const u of list) {
    try {
      const r = await rateLimiter.execute(() => api._request('GET', `/users/${encodeURIComponent(u.user_id)}`));
      if (r.status !== 200 || !r.data || r.data.error) {
        // 2026-09-23 issue #241（评审 ⚠️2 修正）：判定抽到 core/tracked-fail-policy.js 的纯函数 ✓
        // 只把「明确 404」当永久失效 —— 429/5xx 等暂时性故障不累计，避免误杀有效条目（且不会自愈）✗
        const d = decideTrackedFail({ failCount: u.fail_count, status: r.status, hasDataError: !!(r.data && r.data.error) });
        try {
          if (d.remove) {
            storage.run(`UPDATE tracked_non_friends SET removed_at = $t, fail_count = $n WHERE user_id = $u`,
              { $t: new Date().toISOString(), $n: d.next, $u: u.user_id });
            log("[追踪] " + dn0(u) + " 连续 " + d.next + " 次" + d.reason + " => 判定为失效并移出刷新列表（数据保留、可手工恢复）");
          } else {
            storage.run(`UPDATE tracked_non_friends SET fail_count = $n WHERE user_id = $u`, { $n: d.next, $u: u.user_id });
          }
        } catch { /* 标记失败不影响刷新 */ }
        continue;
      }
      // 成功 => 清零（曾有失败但恢复的条目）
      if (u.fail_count) { try { storage.run(`UPDATE tracked_non_friends SET fail_count = 0 WHERE user_id = $u`, { $u: u.user_id }); } catch { /* 忽略 */ } }
      const userObj = r.data;
      const av = userObj.currentAvatarImageUrl || userObj.currentAvatarThumbnailImageUrl || userObj.userIcon || '';
      const dn = userObj.displayName || u.display_name || '';
      // 2026-09-22：非好友也能拿信任等级（/users/{id} 的 tags 有值 ⇒ 与好友页同一套映射）
      // 2026-09-22 评审 🔴：原先顶层 import 了 core/friend-refresh.js —— 该模块只由**仍 open 的 #222** 引入 ✗
      // ⇒ 若本 PR 先合并，node start-monitor.js 会在加载阶段 ERR_MODULE_NOT_FOUND 直接崩 ✗
      // ⇒ 改用**本文件既有**的 inferTrustFromTags()（main 上就有 ✓，映射与 VRCX computeTrustLevel 对齐 ✓）
      const tl = (() => { try { return inferTrustFromTags(Array.isArray(userObj.tags) ? userObj.tags : []) || ''; } catch { return ''; } })();
      // 2026-09-22：非好友的**当前模型名**也能拿 ✓（实测：iconUrl 的 fileId → GET /file/{id} → name = 「Avatar - 模型名 - Image - …」✓）
      // 与事件补名共用同一张缓存 planet_cache 的 avatar_name:<fid> ✓；解析不到就留空、不覆盖旧值 ✓
      // ⚠️ 失败时也写一条 miss（6 小时 TTL）—— 否则每次刷新都会重试同一批不可解析的 fileId ✗
      const parseAvName = parseAvatarName;
      let avatarName = '';
      try {
        const fid = avatarFileId(userObj.iconUrl || '');
        if (fid) {
          const cached = ctx.storage.query('SELECT payload FROM planet_cache WHERE key = $k', { $k: 'avatar_name:' + fid })[0];
          let hit = null;
          if (cached) { try { hit = JSON.parse(cached.payload); } catch { /* 忽略 */ } }
          if (hit && typeof hit.until === 'number' && hit.until <= Date.now()) hit = null;
          if (hit) avatarName = hit.name || '';
          else {
            const fr = await rateLimiter.execute(() => api._request('GET', '/file/' + encodeURIComponent(fid)));
            // 实测 iconUrl 有时是「用户头像/相机图」而非模型图 ✗ ⇒ 文件名形如 file_xxx_camera_user_icon
            // 这类**不是模型名**，必须过滤 ✓（真模型名解析后是纯名字，如「测试」✓）
            // 2026-09-22 评审 ⚠️2：只挡 file_ 前缀是不够的 —— iconUrl 也可能指向资料头像/相机图，
            // 文件名可为任意值（实测 selfie.png / My cute avatar / IMG_20240101_123456.jpg 都会被原过滤当模型名）
            // ⇒ 改为只采信 VRChat 模型文件的命名形态「Avatar - <名> - Image …」
            const rawName = String((fr && fr.data && fr.data.name) || '');
            const parsed = String(parseAvName(rawName) || '');
            avatarName = /^Avatar\s*-\s*/i.test(rawName) ? parsed : '';
            try {
              ctx.storage.setPlanetCache('avatar_name:' + fid, avatarName
                ? { name: avatarName, at: Date.now() }
                : { name: '', miss: true, until: Date.now() + 6 * 3600 * 1000 });
            } catch { /* 落盘失败不影响刷新 */ }
            if (avatarName) { try { log('[模型名] 追踪解析 ' + fid.slice(0, 16) + '… → ' + avatarName); } catch { /* 忽略 */ } }
          }
        }
      } catch { /* 解析失败留空，下次再试 */ }
      // 头像变化检测：按 file id 归一化比较（防 currentAvatarImageUrl vs Thumbnail 兜底链或 URL 版本号 /1/ vs /3/ 波动误报）
      const prevAv = u.avatar_image_url || '';
      // 2026-09-22 #225：同上，统一用 avatarFileId()（它会先还原代理 URL ✓ 且支持 /image/ 形态 ✓）
      const fileIdOf = (url) => avatarFileId(url) || '';
      const changed = fileIdOf(av) && fileIdOf(prevAv) ? fileIdOf(av) !== fileIdOf(prevAv) : (av !== prevAv);
      if (av && prevAv && changed) {
        try {
          storage.insertEvent({
            type: 'friend-update', userId: u.user_id, displayName: dn || u.display_name || '',
            contentJson: { userId: u.user_id, displayName: dn || u.display_name || '', type: 'avatar', avatarImageUrl: av, previousAvatarImageUrl: prevAv },
            worldId: '', worldName: '', createdAt: new Date().toISOString(), source: 'poll',
          });
          log(`[追踪] 追踪非好友头像变化: ${dn || u.user_id}`);
        } catch { /* 记录失败不影响刷新 */ }
      }
      const st = userObj.status || '';
      const stDesc = userObj.statusDescription || '';
      const loc = userObj.location || '';
      if (av || dn || st || loc) {
        storage.run(
          `UPDATE tracked_non_friends SET avatar_image_url=$a, display_name=$d, status=$s, status_description=$sd, location=$l, trust_level=$tl, last_refresh_at=datetime('now') WHERE user_id=$u`,
          { $a: av, $d: dn, $s: st, $sd: stDesc, $l: loc, $tl: tl || (u.trust_level || ''), $u: u.user_id }
        );
      }
      // location/上下线变化检测（#146）：轮询 1h 低频，offline/offline:offline/traveling 离线态微动与转场不记录
      const locPrev = u.location || '';
      const locOffline = (v) => { const s = String(v || ''); return s === '' || s === 'offline' || s === 'offline:offline' || s === 'traveling'; };
      if (String(loc) !== String(locPrev) && !(locOffline(loc) && locOffline(locPrev))) {
        try {
          const lastLoc = storage.query(
            `SELECT created_at FROM events WHERE user_id=$u AND type='friend-update'
             AND json_extract(content_json,'$.type')='location' ORDER BY id DESC LIMIT 1`, { $u: u.user_id });
          let locSkip = false;
          if (lastLoc.length) {
            const dt = (Date.now() - new Date(lastLoc[0].created_at).getTime()) / 1000;
            if (dt >= 0 && dt < 300) locSkip = true; // 5 分钟去重窗（轮询 1h 几乎不触发，防御编辑型高频）
          }
          if (!locSkip) {
            let wId = '', wName = '';
            if (!locOffline(loc)) {
              const w0 = String(loc).split(':')[0];
              if (w0.startsWith('wrld_')) {
                wId = w0;
                try {
                  const wc = storage.query(`SELECT name FROM world_cache WHERE world_id=$w LIMIT 1`, { $w: w0 });
                  if (wc.length) wName = wc[0].name || '';
                } catch { /* 无缓存忽略 */ }
              }
            }
            storage.insertEvent({
              type: 'friend-update', userId: u.user_id, displayName: dn || u.display_name || '',
              contentJson: { userId: u.user_id, displayName: dn || u.display_name || '', type: 'location', location: String(loc), previousLocation: locPrev, worldId: wId, worldName: wName, avatarImageUrl: av },
              worldId: wId, worldName: wName, createdAt: new Date().toISOString(), source: 'poll',
            });
            log('[追踪] 追踪非好友位置变化: ' + (dn || u.user_id) + ' ' + (locPrev || '离线') + ' → ' + (loc || '离线'));
          }
        } catch { /* 记录失败不影响刷新 */ }
      }
      // 简介真值单独取一次：/users/{id} 的 user 对象已无 bio 键 ⇒ 直接读会把「拿不到」当成「被清空」✗
      const bioText = await rateLimiter.execute(() => fetchProfileBio(api, u.user_id));
      _recordNonFriendChange(u.user_id, dn, userObj, av, bioText);
      // 回填历史事件头像（之前没存头像的事件，如 VRCX 迁移数据）
      if (av) {
        try {
          storage.run(
            `UPDATE events SET content_json = json_set(COALESCE(content_json,'{}'), '$.avatarImageUrl', $a)
             WHERE user_id = $u AND (
               json_extract(content_json, '$.avatarImageUrl') IS NULL
               OR json_extract(content_json, '$.avatarImageUrl') = ''
             )`,
            { $a: av, $u: u.user_id }
          );
        } catch { /* 个别 JSON 解析失败忽略 */ }
      }
      ok++;
    } catch { /* 404/网络错误跳过，非致命 */ }
  }
  if (ok) log(`[追踪] 追踪非好友刷新: ${ok}/${list.length} 位已更新`);
}

// 对照 events 表该用户最新 bio/status 事件，变化则记录（事件带头像）
function _recordNonFriendChange(userId, displayName, userObj, av, bioText) {
  const { storage } = ctx;
  // 简介真值来自 GET /profile/{id}（见 core/profile-bio.js）。bioText === undefined ＝ **未知**
  // （请求失败 / 响应缺 bio 键）⇒ 整段 bio 逻辑跳过：既不 diff 也不落库，否则会把
  // 「拿不到」写成「简介被清空」（前端渲染成「(已清空)」）✗ —— 与 event-pipeline 的 hasBioField 同口径。
  const bioKnown = bioText !== undefined;
  const curBio = bioKnown ? bioText : '';
  const lastBio = storage.query(
    `SELECT content_json, created_at FROM events WHERE user_id=$u AND type='friend-update'
     AND json_extract(content_json,'$.type')='bio' ORDER BY id DESC LIMIT 1`, { $u: userId });
  let prevBio = '';
  if (lastBio.length) { try { prevBio = (JSON.parse(lastBio[0].content_json).bio || ''); } catch { /* 脏数据忽略 */ } }
  // bio 刷屏防护：①unicode NFC 归一化比较（emoji/组合字符在不同刷新返回的字节不稳定，
  // 归一化后相等视为无变化）；②时间窗去重——同用户 5 分钟内已记录过 bio 事件则跳过
  // （VRChat 编辑 bio 时逐字保存，逐次抓取内容不同会高频产生事件）。
  // bio 刷屏彻底方案:过滤 U+FFFD 后剥离标点只比核心文字(乱码会随机吞字符,标点差异全忽略)——
  // 例: '最好的' vs '最好'+U+FFFD 剥离后都归一, emoji/冒号/空格差异不误判
  // 根源修复(Buffer chunk 解码)后乱码不再产生,此处只需 NFC 归一化(规范等价) + 防御性滤 U+FFFD,
  // 不做核心文字剥离——真实微小变化(标点/emoji 增减)也要记录
  const norm = (x) => String(x || '').replace(/\uFFFD/g, '').normalize('NFC');

  // ⚠️ 2026-10-07 评审 ⚠️2：这里原先在「5 分钟内已有 bio 事件」时 `return` —— 会把**同一函数后半段的
  // status 判定一起跳过**（同一个刷新里 bio 与 status 都变了就只记 bio）。改为置标记跳过 bio、继续走 status。
  const bioDiffers = bioKnown && norm(prevBio) !== norm(curBio);
  let skipBio = false;
  if (bioDiffers) {
    const recent = lastBio[0] && lastBio[0].created_at;
    if (recent) {
      const dt = (new Date().getTime() - new Date(recent).getTime()) / 1000;
      if (dt >= 0 && dt < 300) skipBio = true;  // 仅防 VRChat 编辑中逐字保存连发
    }
  }
  if (bioKnown && !skipBio && (!lastBio.length || bioDiffers)) {
    storage.insertEvent({
      type: 'friend-update', userId, displayName,
      contentJson: { userId, displayName, type: 'bio', bio: curBio, previousBio: prevBio, avatarImageUrl: av },
      worldId: '', worldName: '', createdAt: new Date().toISOString(), source: 'poll',
    });
  }
  const valid = ['join me', 'active', 'ask me', 'busy'];
  const curStatus = valid.includes(userObj.status) ? userObj.status : '';
  if (curStatus) {
    const lastSt = storage.query(
      `SELECT content_json FROM events WHERE user_id=$u AND type='friend-update'
       AND json_extract(content_json,'$.type')='status' ORDER BY id DESC LIMIT 1`, { $u: userId });
    let prev = null;
    if (lastSt.length) { try { prev = JSON.parse(lastSt[0].content_json); } catch { /* 脏数据忽略 */ } }
    const prevStatus = prev ? (prev.status || '') : '';
    if (!lastSt.length || prevStatus !== curStatus) {
      storage.insertEvent({
        type: 'friend-update', userId, displayName,
        contentJson: {
          userId, displayName, type: 'status',
          status: curStatus,
          statusDescription: userObj.statusDescription || '',
          previousStatus: prevStatus,
          previousStatusDescription: prev ? (prev.statusDescription || '') : '',
          avatarImageUrl: av,
        },
        worldId: '', worldName: '', createdAt: new Date().toISOString(), source: 'poll',
      });
    }
  }
}

// ── 端口占用探测（net.connect 成功 = 已有进程监听）──
function isPortBusy(port, timeoutMs = 800) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => { socket.destroy(); resolve(false); });
    socket.setTimeout(timeoutMs, () => { socket.destroy(); resolve(false); });
  });
}

// ── 核心数据服务容器（供官方插件 consume）──
function registerCoreServices(loader, ctx) {
  const whitelist = [
    'getGroupCached',
    'upsertGroupCache',
    'getGroupHeat',
    'setWorldFavorited',
    'getWorldName',
    'upsertWorld',
    'getZhTranslations',
    'getBoothItemCache',
    'upsertBoothItem',
    'listBoothItems',
    'recordBoothSearch',
    'getBoothSearches',
    'getPlanetCache',
    'setPlanetCache',
  ];
  for (const name of whitelist) {
    if (typeof ctx.storage[name] !== 'function') {
      log(`[警告] 核心存储服务 ${name} 不存在，跳过`);
      continue;
    }
    const svc = `storage.${name}`;
    loader.services.set(svc, (...args) => ctx.storage[name](...args));
    loader.serviceOwners.set(svc, 'core');
  }

  // x-creators 服务（供插件 consume）
  const xSvcs = {
    'x.creators': () => ({ creators: getCreators(ctx.storage) }),
    'x.addCreator': ({ screen_name, name } = {}) => addCreator(ctx.storage, { screen_name, name }),
    'x.removeCreator': ({ screen_name } = {}) => removeCreator(ctx.storage, screen_name || ''),
    'x.worlds': ({ limit = 50 } = {}) => {
      const rows = ctx.storage.getAllXWorlds(limit);
      return {
        total: rows.length,
        worlds: rows.map(r => ({
          worldId: r.world_id,
          worldName: r.world_name,
          authorName: r.author_name,
          favorites: r.favorites,
          visits: r.visits,
          popularity: r.popularity,
          lastRecommendedAt: r.last_recommended_at,
          tweetCount: r.tweet_count,
        })),
      };
    },
    'x.scanCreators': () => scanCreatorWorlds(),
    'x.worldDigest': (args) => {
      const refArgs = args || {};
      if (refArgs.refresh) {
        return scanCreatorWorlds().then(() => getWorldDigest(args || {}));
      }
      return getWorldDigest(args || {});
    },
  };
  for (const [name, fn] of Object.entries(xSvcs)) {
    loader.services.set(name, fn);
    loader.serviceOwners.set(name, 'core');
  }

  // world-kb 服务（供插件 consume；handler 绑定 core/tools/misc.js，owner='core'）
  // searchWorlds 保留原 rateLimiter 包裹（工具条目层原有行为）
  const worldSvcs = {
    'world.scanNewWorlds': (args) => handleScanNewWorlds(args || {}),
    'world.getNewWorlds': (args) => handleGetNewWorlds(args || {}),
    'world.rateWorld': (args) => handleRateWorld(args || {}),
    'world.markWorldVisited': (args) => handleMarkWorldVisited(args || {}),
    'world.setWorldSleep': (args) => handleSetWorldSleep(args || {}),
    'world.addToBacklog': (args) => handleAddToBacklog(args || {}),
    'world.getBacklog': (args) => handleGetBacklog(args || {}),
    'world.removeFromBacklog': (args) => handleRemoveFromBacklog(args || {}),
    'world.searchWorlds': (args) => ctx.rateLimiter.execute(() => handleSearchWorlds(args || {})),
  };
  for (const [name, fn] of Object.entries(worldSvcs)) {
    loader.services.set(name, fn);
    loader.serviceOwners.set(name, 'core');
  }

  // 推荐域服务（供插件 consume；handler 绑定 core/tools/recommend.js / recommend-worlds.js，owner='core'）
  // 注意：recommend.js 的 handler 内部用 ctx + _query/_run/rateLimiter，完整保留实现，不加额外包裹。
  const recommendSvcs = {
    'recommend.favoriteFriendsLocations': (args) => handleGetFavoriteFriendsLocations(args || {}),
    'recommend.setJoinPreference': (args) => handleSetJoinPreference(args || {}),
    'recommend.getJoinPreference': (args) => handleGetJoinPreference(args || {}),
    'recommend.recordJoinChoice': (args) => handleRecordJoinChoice(args || {}),
    'recommend.getJoinLearning': (args) => handleGetJoinLearning(args || {}),
    'recommend.recommendJoin': (args) => handleRecommendJoin(args || {}),
    'recommend.recommendWorlds': (args) => handleRecommendWorlds(args || {}),
  };
  for (const [name, fn] of Object.entries(recommendSvcs)) {
    loader.services.set(name, fn);
    loader.serviceOwners.set(name, 'core');
  }

  // 群组信息解析服务（issue #118：缓存优先 + API 回填，供 events 插件等 consume）。
  // 复用 core/domains/cache-store.js 的 getGroupCached/upsertGroupCache（TTL 7 天，与周报一致），
  // 命中缓存零限流 API；未命中才经 rateLimiter 拉 /groups/{id} 并回填 group_cache。
  loader.services.set('groups.resolve', async ({ groupId, force = false } = {}) => {
    if (!groupId || !String(groupId).startsWith('grp_')) throw new Error('groupId 必填且以 grp_ 开头');
    const cached = ctx.storage.getGroupCached(groupId);
    const TTL = 7 * 24 * 60 * 60 * 1000;
    const _ct = cached && cached.updated_at
      ? Date.parse(String(cached.updated_at).replace(' ', 'T') + 'Z')
      : NaN;
    if (!force && cached && cached.name && Number.isFinite(_ct) && (Date.now() - _ct) < TTL) {
      return {
        groupId,
        name: cached.name,
        description: cached.description || '',
        memberCount: cached.member_count || 0,
        iconUrl: cached.icon_url || '',
        source: 'cache',
      };
    }
    const r = await ctx.rateLimiter.execute(() => ctx.api._request('GET', `/groups/${encodeURIComponent(groupId)}`));
    if (r.status === 200 && r.data) {
      const d = r.data;
      ctx.storage.upsertGroupCache({
        groupId,
        name: d.name || '',
        description: d.description || '',
        memberCount: d.memberCount || 0,
      });
      return {
        groupId,
        name: d.name || '',
        description: d.description || '',
        memberCount: d.memberCount || 0,
        iconUrl: d.iconUrl || '',
        source: 'api',
      };
    }
    throw new Error(`groups.resolve 失败: ${r.status}`);
  });
  loader.serviceOwners.set('groups.resolve', 'core');

  // 群组缓存写服务（issue #118）：供插件把搜索/采集得到的群组信息回填 group_cache，
  // 让后续 groups.resolve 命中缓存。仅写 name/description/member_count（group_cache 无
  // icon_url 列，icon 暂不入缓存；活动自带 icon_url 不受影响）。
  loader.services.set('groups.cache', ({ groupId, name, description, memberCount } = {}) => {
    if (!groupId || !String(groupId).startsWith('grp_')) throw new Error('groupId 必填且以 grp_ 开头');
    ctx.storage.upsertGroupCache({ groupId, name: name || '', description: description || '', memberCount: memberCount || 0 });
    return { ok: true };
  });
  loader.serviceOwners.set('groups.cache', 'core');

  // 有头浏览器页面抓取服务（供 events 插件 consume）：VRC Search（search.vrcwwt.com）被
  // Cloudflare JS 挑战保护，裸 HTTP 一律 403，必须有头浏览器过挑战。浏览器能力只放 core
  // （零依赖契约：插件不得 import playwright / 自行拉起浏览器），插件只 consume。
  loader.services.set('web.browserFetchMany', (args) => browserFetchMany((args && args.urls) || [], args || {}));
  loader.serviceOwners.set('web.browserFetchMany', 'core');

  // 认证与网络配置服务（供 auth-guard 插件查询，owner='core'）
  loader.services.set('core.authConfig', () => ({
    token: process.env.VRC_MONITOR_AUTH_TOKEN || process.env.VRC_MONITOR_API_KEY || null,
    host: process.env.VRC_MONITOR_HOST || '127.0.0.1',
    port: parseInt(process.env.VRC_MONITOR_PORT || '8799', 10),
  }));
  loader.serviceOwners.set('core.authConfig', 'core');

  // 手动触发非好友资料刷新（tracked 视图「立即刷新」按钮；fire-and-forget，立即返回）。
  // 并发闸：模块级 _trackedRefreshRunning 防与每小时例行任务/连续点击并发——并发下两个任务读到
  // 相同旧头像/旧状态会重复插入 friend-update 事件（diff 只在串行下保证去重）
  loader.services.set('dashboard.refreshTracked', () => {
    if (_trackedRefreshRunning) return { ok: true, started: false, reason: 'already-running' };
    _trackedRefreshRunning = true;
    _refreshTrackedNonFriends()
      .catch(() => {})
      .finally(() => { _trackedRefreshRunning = false; });
    return { ok: true, started: true };
  });
  loader.serviceOwners.set('dashboard.refreshTracked', 'core');

}

// ── 启动 ──

async function main() {
  // 动态读取版本号（package.json，避免硬编码漂移）
  let APP_VERSION = 'unknown';
  try {
    APP_VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')).version;
  } catch { /* 读不到则显示 unknown，不阻断启动 */ }

  // 0. 初始化日志（必须在任何业务输出之前；logger 从 env 自读全部 VRC_MONITOR_LOG_*）
  //    返回的 state 含 dir/level/format，回写 ctx.paths 供其他模块/插件查询
  const logState = initLogger();
  Object.assign(ctx.paths, { LOG_DIR: logState.dir, LOG_LEVEL: getLevelName(logState.level), LOG_FORMAT: logState.format });

  log('══════════════════════════════════════════════');
  log(`  VRChat-Assistant v${APP_VERSION}`);
  log(`  LOG_DIR=${ctx.paths.LOG_DIR} | LOG_LEVEL=${ctx.paths.LOG_LEVEL} | LOG_FORMAT=${ctx.paths.LOG_FORMAT}`);
  log('══════════════════════════════════════════════\n');

  // 0. 端口预检：MCP 端口已被占用 → 立即退出（防双实例并存 → OTP 验证码互抢循环，issue #49）
  //    必须前置：认证+OTP 抓取/WebSocket 在 main() 靠后位置，若等 listen 阶段才发现端口冲突，
  //    第二个实例早已抢走/消费验证码，触发 VRChat 重复下发，造成邮箱验证码轰炸
  if (await isPortBusy(PORT)) {
    console.error('');
    console.error(`[失败] 端口 ${PORT} 已被占用，检测到监控服务可能已在运行`);
    console.error('   为避免双实例并存互抢 OTP 验证码（造成邮箱验证码轰炸），本进程将退出。');
    console.error('   请先确认旧实例状态并结束残留进程后重启：');
    console.error('     Windows: netstat -ano | findstr 8799  或  tasklist | findstr node');
    console.error('     Linux:   ss -ltnp | grep 8799         或  ps aux | grep start-monitor');
    console.error('');
    process.exit(1);
  }

  ctx.serverState.started = new Date().toISOString();

  // 0b. 安全模式（VRC_MONITOR_SAFE_MODE=true）：启动即剔除破坏性工具，tools/list 不暴露、tools/call 拦截
  if (isSafeModeEnabled()) {
    log('\n[认证] 安全模式已启用（VRC_MONITOR_SAFE_MODE=true）');
    log(`   已移除 ${DESTRUCTIVE_TOOLS.length} 个破坏性工具: ${DESTRUCTIVE_TOOLS.join(', ')}`);
  } else {
    log('\n[认证] 安全模式未启用（VRC_MONITOR_SAFE_MODE 未设置或非 true）');
  }

  // 0c. 旧数据迁移（issue #103）：根目录旧文件 → data/
  migrateLegacyData(__dirname, path.join(__dirname, 'data'));

  // 0d. 启动戳记：供 service-windows/vrcmon_watchdog.py 判断"本服务已启动多久"。
  //     必须写在 storage.init 之前 —— 大库 init 实测 50-70s+，期间 /health 必然不可用；
  //     有了这枚由**服务自己**写下的戳记，无论服务由谁拉起（计划任务 watchdog /
  //     vrcmon_service_launcher.py / 手动 / Hermes 插件 vrc_start）都能在初始化期间获得宽限。
  //     进程启动即崩溃时戳记会留在磁盘上，由 watchdog 的验证失败分支清除（不留静默窗口）。
  try {
    writeFileSync(path.join(logState.dir, '.vrcmon-service-start'), new Date().toISOString());
  } catch (e) {
    // 不阻断启动，但必须留痕：写失败会让 service-windows 的 watchdog 失去启动宽限，
    // 而"宽限失效"只会在误杀时才显形、极难归因（仓库「禁静默降级、逐分支留痕」规范）。
    log(`[警告] 启动戳记写入失败（watchdog 启动宽限将不生效）: ${e.message}`);
  }

  // 1. 初始化数据库
  log('[初始化] 初始化数据库...');
  ctx.storage = new Storage();
// 服务运维日志（ops_log）：认证/连接生命周期打点的落库出口
setOpsLogSink((kind, level, message) => {
  try { ctx.storage.insertOpsLog({ kind, level, message, createdAt: new Date().toISOString() }); } catch { /* 不影响主流程 */ }
});
  await ctx.storage.init(DB_PATH);
  const stats = ctx.storage.getStats();
  // 服务进程启动打点：必须在 storage.init（建表）与 sink 接线之后，否则静默失败
  recordOpsLog('ops', 'info', `服务进程启动（v${APP_VERSION}，部署/容器重建/手动重启）`);
  ctx.serverState.version = APP_VERSION;
  log(`   [成功] 数据库就绪: ${DB_PATH}`);
  log(`   [统计] 事件: ${stats.events} 条 | 好友: ${stats.friends} 位 | 世界缓存: ${stats.world_cache} 个`);
  refreshWatchlistCache();  // 初始化 watchlist 内存缓存

  // 2. 初始化 API 客户端
  log('\n[认证] 初始化 API 客户端...');
  if (!existsSync(CRED_FILE)) {
    console.error('\n[失败] 未找到 credentials.json — 无法登录 VRChat');
    console.error('');
    console.error('   请先完成配置：');
    console.error('   1. 复制 credentials.example.json 为 credentials.json');
    console.error('   2. 填入 VRChat 邮箱、密码、邮箱 IMAP 授权码（imap_auth_code）');
    console.error('   3. 配置说明详见仓库根目录 AGENTS.md');
    console.error('');
    process.exit(1);
  }
  let creds;
  try {
    creds = JSON.parse(readFileSync(CRED_FILE, 'utf-8'));
  } catch (parseErr) {
    console.error(`\n[失败] credentials.json 解析失败: ${parseErr.message}`);
    console.error('   请检查文件是否为合法 JSON（参考 credentials.example.json 模板）');
    process.exit(1);
  }
  if (!creds.email || !creds.password) {
    console.error('\n[失败] credentials.json 缺少 email 或 password 字段');
    console.error('   请参考 credentials.example.json 补全配置');
    process.exit(1);
  }
  ctx.api = new VrchatApiClient(creds.email, creds.password);
  ctx.api.setOtpFetcher(fetchOtpFromEmail);  // 401 自动重认证时复用邮箱 OTP 抓取

  // 可选的 TOTP 自动登录（credentials.json 配置 totp_secret 后启用）
  // 服务用 RFC 6238 本地生成验证码，登录/401 重认证/WS 重连全程自动，无需手动 submit_totp
  let totpFetcher = null;
  if (creds.totp_secret) {
    try {
      const { secretBytes, digits, period, algorithm } = parseTotpSecret(creds.totp_secret);
      // 利用前后窗口容错（审核 #70 🟡 建议 2）：返回 [前窗口, 当前, 后窗口] 三窗口验证码，
      // 由 _autoTotpLogin 依次尝试，容忍时钟漂移/窗口轮换（getTotpCodes count=1）
      totpFetcher = () => {
        const counter = Math.floor(Math.floor(Date.now() / 1000) / period);
        return [counter - 1, counter, counter + 1].map((c) => generateTotp(secretBytes, c, { digits, algorithm }));
      };
      ctx.api.setTotpFetcher(totpFetcher);
      log(`   [认证] TOTP 自动登录已启用（digits=${digits}, period=${period}s, ${algorithm}，前后窗口容错）`);
    } catch (parseErr) {
      console.error(`   [警告] totp_secret 解析失败（${parseErr.message}）：TOTP 自动登录不可用，将回退手动 submit_totp`);
    }
  }

  // 登录状态主动通知（issue #69）：加载 notify-config.json，注册跨平台通道
  // 默认关闭（缺文件 / enabled:false），只在需人工介入/异常时通知，多次失败聚合去抖
  let notifyConfig = { enabled: false };
  try {
    if (existsSync(NOTIFY_FILE)) {
      notifyConfig = JSON.parse(readFileSync(NOTIFY_FILE, 'utf-8'));
    }
  } catch (cfgErr) {
    console.error(`   [警告] notify-config.json 解析失败（${cfgErr.message}），通知已关闭`);
    notifyConfig = { enabled: false };
  }
  notifier.configure(notifyConfig);
  for (const ch of buildChannels(notifyConfig)) {
    notifier.registerChannel(ch);
  }
  if (notifier.enabled) {
    log(`   [通知] 登录状态主动通知已启用（通道: ${(notifyConfig.channels || []).join(', ') || '无'}，连续失败阈值 ${notifier.config.consecutiveFailThreshold}，间隔 ${notifier.config.minIntervalSec}s）`);
  }
  ctx.api.loadCookieFromFile(COOKIE_FILE);
  try {
    const user = await ctx.api.ensureAuthWithAutoOtp(fetchOtpFromEmail);
    ctx.serverState.authUser = { id: user.id, displayName: user.displayName };
    ctx.serverState.needsOtp = false;
    log(`   [成功] 已登录: ${user.displayName} (${user.id})`);
    ctx.api.saveCookieToFile(COOKIE_FILE);
  } catch (err) {
    ctx.serverState.needsOtp = false;
    ctx.serverState.needsTotp = !!err.needsTotp;
    if (err.needsTotp) {
      if (totpFetcher) {
        log(`   [警告] 账号需要 TOTP 验证码：已配置自动登录，将在认证冷却后自动重试（或调用 submit_totp 手动提交）`);
        notifier.notifyAuth('needsTotp', '账号需要 TOTP 验证码（已配置自动登录，若持续失败请检查 totp_secret 或手动提交）');
      } else {
        log(`   [警告] 账号启用 TOTP 两步验证：请调用 MCP 工具 submit_totp 提交当前验证码（或在 credentials.json 配置 totp_secret 启用自动登录）`);
        notifier.notifyAuth('needsTotp', '账号需要 TOTP 验证码，服务暂停——请调用 submit_totp 提交当前验证码');
      }
    } else {
      notifier.notifyAuth('otpFailed', `启动登录失败：${err.message}`);
    }
    log(`   [失败] 登录失败: ${err.message}`);
    // 不退出进程，让 MCP/WS 服务启动以便后续重试
  }

  // 3. 初始化限流器
  ctx.rateLimiter = new RateLimiter({ minInterval: 2600 });
  log(`\n⏱  限流器: 间隔 ${ctx.rateLimiter.minInterval}ms`);

  // 4. 初始化好友状态管理器
  ctx.friendState = new FriendStateManager();
  log(`\n[好友] 好友状态管理器就绪`);

  // 5. 初始化事件处理管道
  ctx.eventPipeline = new EventPipeline(ctx.storage, null);
  // 换模型 vs 只换头像 的判据（2026-09-27）：查 file 的 tags 含不含 icon
  // （权威实现 yixijun/VRCX-Luo；生产正反样本各 4 例实测）—— 命中缓存零成本，未命中过一次限流器
  // 💡（审查 nixi-agent）：聚合留痕桶在进程退出时会丢 ⇒ 存到 ctx 并在
  //   SIGINT/SIGTERM/beforeExit 里 flush（与 rateLimiter.flushSlowWaitAgg 同款）✓
  ctx.imageKindResolver = createImageKindResolver({ storage: ctx.storage, api: ctx.api, rateLimiter: ctx.rateLimiter });
  ctx.eventPipeline.setImageKindResolver(ctx.imageKindResolver);

  // 5.4 动态状态引擎（按在线好友数量自动更新自定义状态；默认关闭,MCP set_dynamic_status 控制）
  ctx.statusSync = new DynamicStatusSync(ctx, { log });
  const _statusSyncLowFreq = () => { ctx.statusSync.sync().catch(() => {}); };
  setInterval(_statusSyncLowFreq, 5 * 60 * 1000); // 定时核对兜底(事件驱动为主)

  // 5.5 加载插件（失败不阻断核心启动）
  const pluginLoader = new PluginLoader({ registry, ctx, log, notifier });
  registerCoreServices(pluginLoader, ctx);
  registerDashboardServices(pluginLoader, ctx);
  await pluginLoader.loadAll();
  pluginLoader.watch();
  ctx.pluginLoader = pluginLoader;
  log(` 插件系统就绪`);
  log(`[事件] 事件处理管道就绪`);

  // 6. 启动 WebSocket
  log('\n[连接] 启动 WebSocket 连接...');
  ctx.wsManager = new WsManager({
    apiClient: ctx.api,
    otpFetcher: fetchOtpFromEmail,
    onEvent: async (event) => {
      try {
        await ctx.eventPipeline.process(event);
        await _updateFriendState(event);

        // 动态状态：在线好友数量变化（上线/下线）即触发核对（引擎内置 unchanged 早退 + 冷却防刷）
        if (event.type === 'friend-online' || event.type === 'friend-offline') {
          ctx.statusSync.sync().catch(() => {});
        }
        // 动态状态（2026-10-12；用户报「我手动设置状态后，要下次在线人数变更他才会加后缀」）：
        // 自己改状态会推 user-update / user-location ⇒ 当场核对一次：引擎记下「刚被改过」，
        // 并**自动排一次静默期结束后的重试**（不再干等 5 分钟定时器或好友上下线事件）。
        // 我们自己的写入也会回来自触发 ⇒ remote === _lastSent ⇒ unchanged 早退，不会成环。
        if (event.type === 'user-update' || event.type === 'user-location') {
          ctx.statusSync.sync(false, { hint: 'self-edit' }).catch(() => {});
        }

        // 核心关注好友活动日志（从内存缓存读取，不查 DB）
        if (ctx.watchlist.dirty) refreshWatchlistCache();
        const isWatched = ctx.watchlist.cache.some(w => w.user_id === event.userId);
        if (isWatched) {
          log(`[追踪] [关注] ${event.displayName || event.userId}: ${event.type}`);
        }
      } catch (err) {
        logApp.error(`事件处理失败: ${err.message}`, { stack: err.stack, type: event?.type, userId: event?.userId });
      }
    },
    onStatusChange: (status) => {
      log(`[连接] WebSocket: ${status}`);
      if (status === 'connected') {
        // 连接后延迟对账：先让重连突发的实时推送（上线/下线）落地，再对账补漏，避免双记
        // 首轮延迟（等重连突发的实时推送落地）+ 之后每 5 分钟一次（WS 连接间隙错过的事件靠它补）
        setTimeout(() => { _refreshOnlineState().catch(() => {}); }, 25_000);
        if (!onlineReconcileTimer) onlineReconcileTimer = setInterval(() => { _refreshOnlineState().catch(() => {}); }, 5 * 60_000);
        // WS 重连成功但启动登录可能失败(如 OTP 错位)，此处复查认证并同步 authUser
        ctx.api.checkAuth().then((res) => {
          if (res.valid) {
            ctx.serverState.authUser = { id: res.user.id, displayName: res.displayName };
            if (ctx.wsManager && typeof ctx.wsManager.clearAuthCooldown === 'function') {
              ctx.wsManager.clearAuthCooldown();
            }
          }
        }).catch((err) => {
          log(`[警告] 认证复查失败: ${err.message}`);
        });
      }
    },
  });
  ctx.wsManager.start();

  // 7a. 数据库自动备份：启动时立即做一次 + 每 24h 一次（保留最近 2 份）
  const runAutoBackup = async () => {
    try {
      const r = await ctx.storage.backup(BACKUP_DIR);
      log(`[备份] 自动备份完成: ${r.path} (${r.size} bytes)`);
    } catch (e) {
      log(`[警告] 自动备份失败: ${e.message}`);
    }
  };
  runAutoBackup();
  setInterval(runAutoBackup, BACKUP_INTERVAL_MS);

  // 7a. 好友头像补全：启动 90s 后首次 + 每 6 小时（低频，只补空头像）
  setTimeout(_syncFriendAvatars, 90 * 1000);
  setInterval(_syncFriendAvatars, 6 * 3600 * 1000);

  // 好友资料权威刷新（issue：trust_level 陈旧无自愈；#222 审核 🔴1 指出本接线缺失 → 补上）：
  // 启动 60 秒后跑首轮（部署即自愈存量陈旧等级），之后每 VRC_MONITOR_FRIEND_REFRESH_HOURS（默认 6）小时一次；
  // 刷新时回写非空资料字段 + 记录 trust_level 变化事件；每周期上限 VRC_MONITOR_FRIEND_REFRESH_MAX（默认 50）。
  const FRIEND_REFRESH_HOURS = Math.max(1, Number(process.env.VRC_MONITOR_FRIEND_REFRESH_HOURS) || 6);
  const runFriendRefresh = () => {
    // #222 审核 💡2：未认证时跳过（否则每周期 50 次 401 + 逐个触发自动重认证 ✗）；
    // 且异常必须记一行（原来的 .catch(() => {}) 会静默吞掉模块级异常 ✗）。
    if (!ctx.serverState || !ctx.serverState.authUser) {
      log('[追踪] 好友资料刷新跳过：尚未认证（避免未登录时打 401）');
      return;
    }
    refreshFriendList(ctx, log).catch((e) => log('[警告] 好友资料刷新异常: ' + e.message));
  };
  setTimeout(runFriendRefresh, 60_000);
  setInterval(runFriendRefresh, FRIEND_REFRESH_HOURS * 3600 * 1000);

  // 7a2. 追踪非好友（VRCX-Luo 对齐）：启动 20s 后自动导入历史非好友并首次拉取，之后每小时刷新
  setTimeout(async () => {
    await _seedTrackedNonFriends();
    await _refreshTrackedNonFriends();
  }, 20 * 1000);
  setInterval(_refreshTrackedNonFriends, 3600 * 1000);

  // 7b. 启动 MCP 服务
  const server = createServer();
  server.listen(PORT, HOST, () => {
    log(`\n[启动] MCP 服务运行在 http://${HOST}:${PORT}/mcp\n`);
    log(`可用工具: ${registry.listTools().length} 个（完整清单通过 tools/list 或 /health 查询）`);
    for (const t of registry.listTools()) {
      logMCP.debug(`  ${t.name} — ${t.description}`);
    }
    log(`\n健康检查: http://${HOST}:${PORT}/health`);
    log('\n按 Ctrl+C 停止\n');
  });
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});

// ── 优雅关闭 ──
async function shutdown(signal) {
  recordOpsLog('ops', 'info', `服务进程停止（${signal}——容器重建/手动停止）`);
  const { wsManager, eventPipeline, storage, rateLimiter } = ctx;
  log(`\n[警告] 收到 ${signal}，正在关闭...`);
  try {
    if (wsManager) wsManager.stop();
    if (eventPipeline) eventPipeline.flush();
    // review #193 🟡：退出前把未满窗口的慢等待聚合桶 flush 出来，否则「禁静默降级」只对运行期成立
    if (rateLimiter && typeof rateLimiter.flushSlowWaitAgg === 'function') rateLimiter.flushSlowWaitAgg();
    try { if (ctx.imageKindResolver && typeof ctx.imageKindResolver.flush === 'function') ctx.imageKindResolver.flush(); } catch { /* 退出路径不抛 */ }
    if (storage) storage.save();
    log('[成功] 已保存数据');
  } catch (e) {
    console.error('关闭时出错:', e);
  }
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('beforeExit', () => {
  if (ctx.eventPipeline) ctx.eventPipeline.flush();
  if (ctx.rateLimiter && typeof ctx.rateLimiter.flushSlowWaitAgg === 'function') ctx.rateLimiter.flushSlowWaitAgg();
  try { if (ctx.imageKindResolver && typeof ctx.imageKindResolver.flush === 'function') ctx.imageKindResolver.flush(); } catch { /* 退出路径不抛 */ }
  if (ctx.storage) ctx.storage.save();
});

// ── 全局异常兜底（防止僵尸进程 + 端口残留）──
process.on('uncaughtException', (err) => {
  console.error('[崩溃] Uncaught Exception:', err);
  shutdown('uncaughtException');
});
process.on('unhandledRejection', (reason) => {
  console.error('[崩溃] Unhandled Rejection:', reason);
  shutdown('unhandledRejection');
});
