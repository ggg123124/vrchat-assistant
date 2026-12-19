/**
 * social-insights —— 官方社交洞察与好友提醒插件（契约 v1.3）
 *
 * 严格遵循插件契约：仅通过 api.* 与核心交互，零 core/ 导入、零 ctx、零裸 console.*、
 * 零第三方依赖、零 child_process、零后台轮询定时器。
 *
 * 工具：
 *   - get_dormant_friends       发现沉睡的重要好友（按历史亲密度排序，支持优雅降级）
 *   - find_best_meetup_window   多人最佳碰面时间窗（支持时区偏移与工作日/周末加权）
 *   - upsert_friend_reminder    新增/更新好友上下文提醒（持久化于 tasks 表）
 *   - get_friend_reminders      查询好友提醒（支持 online_only 联查当前在线好友）
 *   - delete_friend_reminder    删除单条或清理已完成提醒（destructive: true）
 *
 * 共享服务：
 *   - socialInsights.onlineReminders
 */

const VALID_STATUSES = new Set(['pending', 'done']);
const DAY_MS = 86400000;
const SOURCE_TZ_HOURS = 8; // core/analytics/social.js getOnlinePattern 固定输出 UTC+8

function clampInt(value, def, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(n, min), max);
}

function clampTzOffset(value, def = 8) {
  if (value === undefined || value === null || value === '') return def;
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(n, -12), 14);
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatTzLabel(offsetHours) {
  const totalMin = Math.round(offsetHours * 60);
  if (totalMin === 0) return 'UTC+0';
  const sign = totalMin >= 0 ? '+' : '-';
  const absMin = Math.abs(totalMin);
  const h = Math.floor(absMin / 60);
  const m = absMin % 60;
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${pad2(m)}`;
}

/**
 * 把 UTC+8 小时索引（0..23）转换为目标时区（tzOffsetHours）的小时索引（0..23）与分钟偏移。
 */
export function shiftHourToTimezone(bjHour, tzOffsetHours) {
  const diffMinutes = Math.round((tzOffsetHours - SOURCE_TZ_HOURS) * 60);
  const totalMinutes = (((bjHour * 60 + diffMinutes) % 1440) + 1440) % 1440;
  const hour = Math.floor(totalMinutes / 60);
  const minute = totalMinutes % 60;
  const endTotal = (totalMinutes + 60) % 1440;
  const endHour = Math.floor(endTotal / 60);
  const endMinute = endTotal % 60;
  return {
    hour,
    minute,
    label: `${pad2(hour)}:${pad2(minute)}-${pad2(endHour)}:${pad2(endMinute)}`,
  };
}

/**
 * 把 get_recent_cooplay 返回的 'MM-DD'（UTC+8）近似解析为毫秒时间戳（不晚于 nowMs）。
 */
export function resolveMmDdToMs(mmDd, nowMs = Date.now()) {
  if (typeof mmDd !== 'string' || !/^\d{2}-\d{2}$/.test(mmDd.trim())) return null;
  const [mm, dd] = mmDd.trim().split('-').map((x) => Number.parseInt(x, 10));
  if (!mm || !dd) return null;
  const bjNow = new Date(nowMs + SOURCE_TZ_HOURS * 3600000);
  let year = bjNow.getUTCFullYear();
  let candidate = Date.parse(`${year}-${pad2(mm)}-${pad2(dd)}T12:00:00+08:00`);
  if (!Number.isFinite(candidate)) return null;
  if (candidate - nowMs > 2 * DAY_MS) {
    year -= 1;
    candidate = Date.parse(`${year}-${pad2(mm)}-${pad2(dd)}T12:00:00+08:00`);
  }
  return Number.isFinite(candidate) ? candidate : null;
}

/**
 * 计算好友历史亲密度评分（用于沉睡重要好友排序）。
 */
export function computeClosenessScore({
  inWatchlist = false,
  watchlistPriority = 0,
  matchCount = 0,
  daysCount = 0,
  activeDays = 0,
  inFavoriteGroup = false,
} = {}) {
  const wl = inWatchlist ? 20 + Math.min(Math.max(Number(watchlistPriority) || 0, 0), 5) * 8 : 0;
  const cooplay = Math.min((Number(matchCount) || 0) * 2, 40) + Math.min((Number(daysCount) || 0) * 4, 20);
  const activity = Math.min((Number(activeDays) || 0) * 1.5, 20);
  const fav = inFavoriteGroup ? 15 : 0;
  return round1(wl + cooplay + activity + fav);
}

/**
 * 从多个观测来源取最近一次活跃时间（毫秒），无记录返回 null。
 */
export function resolveLastSeenMs({ latestEventAt, latestActiveDate, latestCooplayDay, nowMs = Date.now() } = {}) {
  const candidates = [];
  if (latestEventAt) {
    const t = Date.parse(latestEventAt);
    if (Number.isFinite(t)) candidates.push(t);
  }
  if (typeof latestActiveDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(latestActiveDate)) {
    const t = Date.parse(`${latestActiveDate}T12:00:00+08:00`);
    if (Number.isFinite(t)) candidates.push(t);
  }
  if (latestCooplayDay) {
    const t = resolveMmDdToMs(latestCooplayDay, nowMs);
    if (Number.isFinite(t)) candidates.push(t);
  }
  if (candidates.length === 0) return null;
  return Math.max(...candidates);
}

/**
 * 从单个用户的 get_online_pattern 结果提取目标时区的小时分布与工作日/周末亲和度。
 */
export function buildUserPatternProfile(userId, pattern, { days = 30, tzOffsetHours = 8 } = {}) {
  const hourlyRaw = new Array(24).fill(0);
  const hourLabels = new Array(24);
  for (let bjHour = 0; bjHour < 24; bjHour++) {
    const shifted = shiftHourToTimezone(bjHour, tzOffsetHours);
    hourLabels[shifted.hour] = shifted.label;
    const loc = Number(pattern?.hourly?.location?.[String(bjHour)] || 0);
    const on = Number(pattern?.hourly?.online?.[String(bjHour)] || 0);
    const off = Number(pattern?.hourly?.offline?.[String(bjHour)] || 0);
    hourlyRaw[shifted.hour] += loc * 1.0 + on * 0.8 + off * 0.3;
  }

  const maxRaw = Math.max(...hourlyRaw, 0);
  const hourlyNorm = hourlyRaw.map((v) => (maxRaw > 0 ? v / maxRaw : 0));

  const activeDates = Array.isArray(pattern?.activeDates) ? pattern.activeDates : [];
  let weekdayDays = 0;
  let weekendDays = 0;
  const shiftMs = (tzOffsetHours - SOURCE_TZ_HOURS) * 3600000;
  for (const d of activeDates) {
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const ms = Date.parse(`${d}T12:00:00+08:00`);
    if (!Number.isFinite(ms)) continue;
    const day = new Date(ms + shiftMs).getUTCDay();
    if (day === 0 || day === 6) weekendDays += 1;
    else weekdayDays += 1;
  }

  const effectiveDays = Math.max(1, Number(pattern?.window?.days || days || 30));
  const hasDateInfo = weekdayDays + weekendDays > 0;
  const weekdayAffinity = hasDateInfo
    ? Math.min(1, weekdayDays / Math.max(1, (effectiveDays * 5) / 7))
    : (maxRaw > 0 ? 0.5 : 0);
  const weekendAffinity = hasDateInfo
    ? Math.min(1, weekendDays / Math.max(1, (effectiveDays * 2) / 7))
    : (maxRaw > 0 ? 0.5 : 0);

  return {
    userId,
    displayName: pattern?.displayName || '',
    hasData: maxRaw > 0,
    hourlyRaw,
    hourlyNorm,
    hourLabels,
    weekdayDays,
    weekendDays,
    weekdayAffinity: round1(weekdayAffinity),
    weekendAffinity: round1(weekendAffinity),
  };
}

/**
 * 基于多位用户的画像计算联合重叠时间窗（跨小时 × 工作日/周末）。
 */
export function computeMeetupWindows(profiles, { tzOffsetHours = 8, limit = 8 } = {}) {
  const n = profiles.length;
  const slots = [];
  const hourlyOverview = [];

  for (let hour = 0; hour < 24; hour++) {
    const label = profiles[0]?.hourLabels?.[hour] || `${pad2(hour)}:00-${pad2((hour + 1) % 24)}:00`;
    const activeUsers = profiles.filter((p) => p.hourlyNorm[hour] > 0).length;
    const perSlot = {};

    for (const dayType of ['weekday', 'weekend']) {
      const userScores = profiles.map((p) => {
        const aff = dayType === 'weekday' ? p.weekdayAffinity : p.weekendAffinity;
        return p.hourlyNorm[hour] * (0.65 + 0.35 * aff);
      });
      let score = 0;
      if (activeUsers > 0 && n > 0) {
        const sum = userScores.reduce((a, b) => a + b, 0);
        const avg = sum / n;
        if (activeUsers === n) {
          const prod = userScores.reduce((a, b) => a * b, 1);
          const geoMean = Math.pow(prod, 1 / n);
          score = round1((0.7 * geoMean + 0.3 * avg) * 100);
        } else {
          score = round1(avg * (activeUsers / n) * 0.4 * 100);
        }
      }
      perSlot[dayType] = score;
      if (score > 0) {
        slots.push({
          dayType,
          hour,
          timeRange: label,
          timezone: formatTzLabel(tzOffsetHours),
          score,
          activeUsers,
          totalUsers: n,
          allUsersActive: activeUsers === n,
          participants: profiles.map((p, idx) => ({
            userId: p.userId,
            displayName: p.displayName,
            hourScore: round1(p.hourlyNorm[hour] * 100),
            slotScore: round1(userScores[idx] * 100),
          })),
        });
      }
    }

    hourlyOverview.push({
      hour,
      timeRange: label,
      activeUsers,
      weekdayScore: perSlot.weekday,
      weekendScore: perSlot.weekend,
      bestScore: Math.max(perSlot.weekday, perSlot.weekend),
    });
  }

  slots.sort((a, b) => (
    b.score - a.score
    || b.activeUsers - a.activeUsers
    || a.hour - b.hour
    || (a.dayType === 'weekend' ? -1 : 1)
  ));

  const topWindows = slots.slice(0, limit);
  const topWeekday = slots.find((s) => s.dayType === 'weekday')?.score ?? 0;
  const topWeekend = slots.find((s) => s.dayType === 'weekend')?.score ?? 0;
  const bestDayType = topWeekend > topWeekday ? 'weekend' : (topWeekday > 0 ? 'weekday' : null);

  return {
    topWindows,
    bestDayType,
    hourlyOverview,
  };
}

export function normalizeReminderRow(row, nowIso = new Date().toISOString()) {
  if (!row) return null;
  const expiresAt = row.expires_at || null;
  return {
    id: row.id,
    user_id: row.user_id,
    display_name: row.display_name || '',
    world_id: row.world_id || '',
    note: row.note,
    priority: Number.isFinite(Number(row.priority)) ? Number(row.priority) : 1,
    status: row.status || 'pending',
    expires_at: expiresAt,
    expired: Boolean(expiresAt && expiresAt <= nowIso),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export default function register(api) {
  let disposed = false;
  const tasksDb = api.db.table('tasks');

  function ensureActive() {
    if (disposed) throw new Error('social-insights 插件已卸载');
  }

  async function safeCallTool(name, args, warnings) {
    try {
      if (api.tools && typeof api.tools.has === 'function' && !api.tools.has(name)) {
        const msg = `工具 ${name} 未注册`;
        warnings.push({ tool: name, reason: msg });
        api.log(`[降级] ${msg}`);
        return null;
      }
      return await api.tools.call(name, args);
    } catch (err) {
      const msg = err?.message || String(err);
      warnings.push({ tool: name, reason: msg });
      api.log(`[降级] 调用 ${name} 失败: ${msg}`);
      return null;
    }
  }

  /**
   * 好友收藏分组 → 成员清单（userId → 分组显示名集合）。
   * 取 /favorite/groups?type=friend + /favorites?type=friend（与 favorites 插件 fetchFriendGroups 同源）：
   * `get_friend_favorite_groups` 只返回 memberCount、没有成员列表，用它取成员恒为空（收藏分组信号死路径）。
   * 失败只记 warning 返回 null（与其它子来源一样优雅降级）。
   */
  async function fetchFavoriteFriendMembers(warnings) {
    try {
      const groupsRaw = await api.vrchat.fetch('/favorite/groups?type=friend&n=100');
      const groups = Array.isArray(groupsRaw) ? groupsRaw : [];
      const labelByTag = new Map();
      for (const g of groups) {
        if (g && g.name) labelByTag.set(g.name, g.displayName || g.name);
      }
      const favs = [];
      let offset = 0;
      for (let page = 0; page < 20; page++) {
        const batch = await api.vrchat.fetch(`/favorites?type=friend&n=100&offset=${offset}`);
        const rows = Array.isArray(batch) ? batch : [];
        if (rows.length === 0) break;
        favs.push(...rows);
        if (rows.length < 100) break;
        offset += rows.length;
      }
      const members = new Map(); // userId -> Set<分组显示名>
      for (const f of favs) {
        const uid = f?.favoriteId || '';
        if (!uid) continue;
        const tag = (f.tags || [])[0] || '';
        const label = labelByTag.get(tag) || tag || 'favorite';
        if (!members.has(uid)) members.set(uid, new Set());
        members.get(uid).add(label);
      }
      return { totalGroups: groups.length, members };
    } catch (err) {
      const msg = err?.message || String(err);
      warnings.push({ tool: 'favorites', reason: msg });
      api.log(`[降级] 读取好友收藏分组失败: ${msg}`);
      return null;
    }
  }

  async function handleGetDormantFriends(args = {}) {
    ensureActive();
    const minInactiveDays = clampInt(args.min_inactive_days, 14, 1, 365);
    const lookbackDays = clampInt(args.lookback_days, 90, 14, 365);
    const limit = clampInt(args.limit, 20, 1, 100);
    const nowMs = Date.now();
    const warnings = [];

    // 1) 在线好友、关注名单、好友收藏分组、近期同屏、昵称（均允许优雅降级）
    const [onlineRes, watchlistRes, favMembersRes, cooplayRes, nicknamesRes] = await Promise.all([
      safeCallTool('get_online_friends', {}, warnings),
      safeCallTool('get_watchlist', {}, warnings),
      fetchFavoriteFriendMembers(warnings),
      safeCallTool('get_recent_cooplay', { days: Math.min(lookbackDays, 90), limit: 100 }, warnings),
      safeCallTool('get_nicknames', {}, warnings),
    ]);

    const onlineSet = new Set();
    for (const f of Array.isArray(onlineRes?.friends) ? onlineRes.friends : []) {
      const uid = f.userId || f.id;
      if (uid) onlineSet.add(uid);
    }

    const nickMap = new Map();
    for (const n of Array.isArray(nicknamesRes?.nicknames) ? nicknamesRes.nicknames : []) {
      if (n.userId) nickMap.set(n.userId, n);
    }

    const candidates = new Map();
    function ensureCandidate(userId) {
      if (!candidates.has(userId)) {
        const nick = nickMap.get(userId);
        candidates.set(userId, {
          userId,
          displayName: nick?.displayName || '',
          nickname: nick?.nickname || null,
          inWatchlist: false,
          watchlistPriority: 0,
          inFavoriteGroup: false,
          favoriteGroups: [],
          matchCount: 0,
          daysCount: 0,
          lastCooplayDay: '',
          sources: new Set(),
        });
      }
      return candidates.get(userId);
    }

    const watchlistItems = Array.isArray(watchlistRes?.watchlist) ? watchlistRes.watchlist : [];
    for (const w of watchlistItems) {
      const uid = w.user_id || w.userId;
      if (!uid) continue;
      const c = ensureCandidate(uid);
      c.inWatchlist = true;
      c.watchlistPriority = Math.max(c.watchlistPriority, Number(w.priority) || 0);
      if (!c.displayName && (w.display_name || w.displayName)) {
        c.displayName = w.display_name || w.displayName;
      }
      c.sources.add('watchlist');
    }

    const favMembers = favMembersRes?.members instanceof Map ? favMembersRes.members : new Map();
    for (const [uid, labels] of favMembers) {
      const c = ensureCandidate(uid);
      c.inFavoriteGroup = true;
      for (const label of labels) {
        if (!c.favoriteGroups.includes(label)) c.favoriteGroups.push(label);
      }
      c.sources.add('favorite_group');
    }

    const companions = Array.isArray(cooplayRes?.companions) ? cooplayRes.companions : [];
    for (const cp of companions) {
      const uid = cp.userId || cp.user_id;
      if (!uid) continue;
      const c = ensureCandidate(uid);
      c.matchCount = Math.max(c.matchCount, Number(cp.matchCount) || 0);
      c.daysCount = Math.max(c.daysCount, Number(cp.daysCount) || 0);
      if (!c.lastCooplayDay && cp.lastDay) c.lastCooplayDay = cp.lastDay;
      if (!c.displayName && cp.displayName) c.displayName = cp.displayName;
      c.sources.add('cooplay');
    }

    // 按初筛分排序并截断，避免候选过多引发大量子查询
    const preSorted = [...candidates.values()].sort((a, b) => (
      computeClosenessScore(b) - computeClosenessScore(a)
      || a.userId.localeCompare(b.userId)
    )).slice(0, 60);

    const dormant = [];
    for (const c of preSorted) {
      if (onlineSet.has(c.userId)) continue; // 当前在线不属沉睡

      const [pattern, evRes] = await Promise.all([
        safeCallTool('get_online_pattern', { userId: c.userId, days: lookbackDays }, warnings),
        safeCallTool('get_friend_events', { userId: c.userId, limit: 1 }, warnings),
      ]);

      const latestEv = Array.isArray(evRes?.events) && evRes.events.length > 0 ? evRes.events[0] : null;
      if (!c.displayName && pattern?.displayName) c.displayName = pattern.displayName;
      if (!c.displayName && latestEv?.display_name) c.displayName = latestEv.display_name;

      const latestActiveDate = Array.isArray(pattern?.activeDates) && pattern.activeDates.length > 0
        ? pattern.activeDates[0]
        : '';
      const activeDays = Number(pattern?.frequency?.activeDays ?? pattern?.total?.activeDays ?? 0) || 0;

      const lastSeenMs = resolveLastSeenMs({
        latestEventAt: latestEv?.created_at || latestEv?.createdAt || '',
        latestActiveDate,
        latestCooplayDay: c.lastCooplayDay,
        nowMs,
      });

      const inactiveDays = lastSeenMs !== null
        ? Math.max(0, Math.floor((nowMs - lastSeenMs) / DAY_MS))
        : null;

      if (inactiveDays !== null && inactiveDays < minInactiveDays) continue;

      const closenessScore = computeClosenessScore({
        inWatchlist: c.inWatchlist,
        watchlistPriority: c.watchlistPriority,
        matchCount: c.matchCount,
        daysCount: c.daysCount,
        activeDays,
        inFavoriteGroup: c.inFavoriteGroup,
      });

      dormant.push({
        userId: c.userId,
        displayName: c.displayName || c.nickname || c.userId,
        nickname: c.nickname,
        inactiveDays,
        neverSeen: inactiveDays === null,
        lastSeenAt: lastSeenMs !== null ? new Date(lastSeenMs).toISOString() : null,
        closenessScore,
        signals: {
          inWatchlist: c.inWatchlist,
          watchlistPriority: c.watchlistPriority,
          inFavoriteGroup: c.inFavoriteGroup,
          favoriteGroups: c.favoriteGroups,
          cooplayMatches: c.matchCount,
          cooplayDays: c.daysCount,
          activeDays,
          sources: [...c.sources],
        },
      });
    }

    dormant.sort((a, b) => (
      b.closenessScore - a.closenessScore
      || (b.inactiveDays ?? Number.MAX_SAFE_INTEGER) - (a.inactiveDays ?? Number.MAX_SAFE_INTEGER)
      || a.userId.localeCompare(b.userId)
    ));

    return {
      minInactiveDays,
      lookbackDays,
      totalCandidates: candidates.size,
      dormantCount: dormant.length,
      friends: dormant.slice(0, limit),
      sources: {
        watchlistCount: watchlistItems.length,
        cooplayCount: companions.length,
        favoriteGroupsCount: favMembersRes?.totalGroups || 0,
        onlineChecked: onlineRes !== null,
      },
      warnings,
    };
  }

  async function handleFindBestMeetupWindow(args = {}) {
    ensureActive();
    if (!Array.isArray(args.user_ids)) {
      throw new Error('user_ids 必须是包含 1 至 5 个用户 ID 的数组');
    }
    const userIds = [];
    const seen = new Set();
    for (const raw of args.user_ids) {
      const uid = typeof raw === 'string' ? raw.trim() : '';
      if (uid && !seen.has(uid)) {
        seen.add(uid);
        userIds.push(uid);
      }
    }
    if (userIds.length < 1 || userIds.length > 5) {
      throw new Error('user_ids 去重后必须包含 1 至 5 个有效 userId');
    }

    const days = clampInt(args.days, 30, 1, 365);
    const tzOffsetHours = clampTzOffset(args.tz_offset_hours, 8);
    const limit = clampInt(args.limit, 8, 1, 24);
    const warnings = [];

    const patterns = await Promise.all(
      userIds.map((uid) => safeCallTool('get_online_pattern', { userId: uid, days }, warnings))
    );

    const profiles = userIds.map((uid, idx) =>
      buildUserPatternProfile(uid, patterns[idx], { days, tzOffsetHours })
    );

    const { topWindows, bestDayType, hourlyOverview } = computeMeetupWindows(profiles, {
      tzOffsetHours,
      limit,
    });

    return {
      userIds,
      days,
      timezone: {
        offsetHours: tzOffsetHours,
        label: formatTzLabel(tzOffsetHours),
      },
      bestDayType,
      topWindows,
      participants: profiles.map((p) => ({
        userId: p.userId,
        displayName: p.displayName,
        hasData: p.hasData,
        weekdayDays: p.weekdayDays,
        weekendDays: p.weekendDays,
        weekdayAffinity: p.weekdayAffinity,
        weekendAffinity: p.weekendAffinity,
      })),
      hourlyOverview,
      warnings,
    };
  }

  async function handleUpsertFriendReminder(args = {}) {
    ensureActive();
    const nowIso = new Date().toISOString();
    const hasId = args.id !== undefined && args.id !== null && args.id !== '';
    const id = hasId ? Number.parseInt(args.id, 10) : null;
    if (hasId && (!Number.isFinite(id) || id <= 0)) {
      throw new Error('id 必须是正整数');
    }

    const validateStatus = (st) => {
      if (st === undefined || st === null || st === '') return 'pending';
      const s = String(st).trim().toLowerCase();
      if (!VALID_STATUSES.has(s)) {
        throw new Error(`status 只能是 pending 或 done（实际: ${st}）`);
      }
      return s;
    };

    const normalizeExpiresAt = (val) => {
      if (val === undefined) return undefined;
      if (val === null || val === '') return null;
      const ms = Date.parse(String(val));
      if (!Number.isFinite(ms)) {
        throw new Error(`expires_at 不是有效时间格式: ${val}`);
      }
      return new Date(ms).toISOString();
    };

    if (id !== null) {
      const existing = tasksDb.get('SELECT * FROM tasks WHERE id = $id', { $id: id });
      if (!existing) {
        return { ok: false, error: `未找到提醒 id=${id}` };
      }
      const nextUserId = args.user_id !== undefined ? String(args.user_id).trim() : existing.user_id;
      if (!nextUserId) throw new Error('user_id 不能为空');
      const nextNote = args.note !== undefined ? String(args.note).trim() : existing.note;
      if (!nextNote) throw new Error('note 不能为空');
      if (nextNote.length > 2000) throw new Error('note 超长（上限 2000 字符）');

      const nextDisplayName = args.display_name !== undefined
        ? String(args.display_name || '').trim()
        : (existing.display_name || '');
      const nextWorldId = args.world_id !== undefined
        ? String(args.world_id || '').trim()
        : (existing.world_id || '');
      const nextPriority = args.priority !== undefined
        ? clampInt(args.priority, existing.priority, 0, 5)
        : existing.priority;
      const nextStatus = args.status !== undefined
        ? validateStatus(args.status)
        : existing.status;
      const parsedExp = normalizeExpiresAt(args.expires_at);
      const nextExpiresAt = parsedExp === undefined ? (existing.expires_at || null) : parsedExp;

      tasksDb.run(
        `UPDATE tasks SET
           user_id = $user_id,
           display_name = $display_name,
           world_id = $world_id,
           note = $note,
           priority = $priority,
           status = $status,
           expires_at = $expires_at,
           updated_at = $updated_at
         WHERE id = $id`,
        {
          $id: id,
          $user_id: nextUserId,
          $display_name: nextDisplayName,
          $world_id: nextWorldId,
          $note: nextNote,
          $priority: nextPriority,
          $status: nextStatus,
          $expires_at: nextExpiresAt,
          $updated_at: nowIso,
        }
      );

      const updated = tasksDb.get('SELECT * FROM tasks WHERE id = $id', { $id: id });
      api.log(`更新好友提醒 #${id} (${nextUserId}, status=${nextStatus})`);
      return { ok: true, action: 'updated', reminder: normalizeReminderRow(updated, nowIso) };
    }

    const userId = typeof args.user_id === 'string' ? args.user_id.trim() : '';
    const note = typeof args.note === 'string' ? args.note.trim() : '';
    if (!userId) throw new Error('新增提醒时 user_id 必填');
    if (!note) throw new Error('新增提醒时 note 必填');
    if (note.length > 2000) throw new Error('note 超长（上限 2000 字符）');

    const displayName = typeof args.display_name === 'string' ? args.display_name.trim() : '';
    const worldId = typeof args.world_id === 'string' ? args.world_id.trim() : '';
    const priority = clampInt(args.priority, 1, 0, 5);
    const status = validateStatus(args.status);
    const parsedExp = normalizeExpiresAt(args.expires_at);
    const expiresAt = parsedExp === undefined ? null : parsedExp;

    const info = tasksDb.run(
      `INSERT INTO tasks (user_id, display_name, world_id, note, priority, status, expires_at, created_at, updated_at)
       VALUES ($user_id, $display_name, $world_id, $note, $priority, $status, $expires_at, $created_at, $updated_at)`,
      {
        $user_id: userId,
        $display_name: displayName,
        $world_id: worldId,
        $note: note,
        $priority: priority,
        $status: status,
        $expires_at: expiresAt,
        $created_at: nowIso,
        $updated_at: nowIso,
      }
    );

    const insertedId = Number(info?.lastInsertRowid);
    const created = Number.isFinite(insertedId) && insertedId > 0
      ? tasksDb.get('SELECT * FROM tasks WHERE id = $id', { $id: insertedId })
      : tasksDb.get(
          'SELECT * FROM tasks WHERE user_id = $user_id ORDER BY id DESC LIMIT 1',
          { $user_id: userId }
        );

    api.log(`新增好友提醒 #${created?.id ?? '?'} (${userId}, priority=${priority})`);
    return { ok: true, action: 'created', reminder: normalizeReminderRow(created, nowIso) };
  }

  async function queryReminders(args = {}, externalOnlineFriends = null) {
    ensureActive();
    const nowIso = new Date().toISOString();
    const userId = typeof args.user_id === 'string' && args.user_id.trim()
      ? args.user_id.trim()
      : (typeof args.userId === 'string' && args.userId.trim() ? args.userId.trim() : '');
    const rawStatus = args.status === undefined || args.status === null || args.status === ''
      ? 'pending'
      : String(args.status).trim().toLowerCase();
    if (!['pending', 'done', 'all'].includes(rawStatus)) {
      throw new Error(`status 只能是 pending / done / all（实际: ${args.status}）`);
    }
    const onlineOnly = args.online_only === true;
    const includeExpired = args.include_expired === true;
    const limit = clampInt(args.limit, 50, 1, 200);

    const clauses = [];
    const params = { $limit: limit };
    if (userId) {
      clauses.push('user_id = $user_id');
      params.$user_id = userId;
    }
    if (rawStatus !== 'all') {
      clauses.push('status = $status');
      params.$status = rawStatus;
    }
    if (!includeExpired) {
      clauses.push('(expires_at IS NULL OR expires_at > $now)');
      params.$now = nowIso;
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = tasksDb.all(
      `SELECT id, user_id, display_name, world_id, note, priority, status, expires_at, created_at, updated_at
       FROM tasks
       ${whereSql}
       ORDER BY priority DESC, updated_at DESC, id DESC
       LIMIT $limit`,
      params
    );

    let reminders = rows.map((r) => normalizeReminderRow(r, nowIso));

    if (!onlineOnly) {
      return {
        ok: true,
        status: rawStatus,
        onlineOnly: false,
        total: reminders.length,
        reminders,
      };
    }

    const warnings = [];
    let onlineList = externalOnlineFriends;
    let onlineChecked = Array.isArray(externalOnlineFriends);
    if (!onlineChecked) {
      const res = await safeCallTool('get_online_friends', {}, warnings);
      if (res && Array.isArray(res.friends)) {
        onlineList = res.friends;
        onlineChecked = true;
      }
    }

    if (!onlineChecked) {
      return {
        ok: true,
        status: rawStatus,
        onlineOnly: true,
        onlineChecked: false,
        total: 0,
        reminders: [],
        warnings,
      };
    }

    const onlineMap = new Map();
    for (const f of onlineList) {
      const uid = f?.userId || f?.id;
      if (uid) onlineMap.set(uid, f);
    }

    reminders = reminders
      .filter((r) => onlineMap.has(r.user_id))
      .map((r) => {
        const f = onlineMap.get(r.user_id);
        return {
          ...r,
          display_name: r.display_name || f.displayName || '',
          online: true,
          onlineContext: {
            displayName: f.displayName || r.display_name || '',
            nickname: f.nickname || null,
            status: f.status || '',
            statusDescription: f.statusDescription || '',
            location: f.location || '',
            worldId: f.locationParsed?.worldId || null,
            worldName: f.worldName || null,
            platform: f.platform || '',
            durationMinutes: f.durationMinutes ?? null,
            onlineMinutes: f.onlineMinutes ?? null,
          },
        };
      });

    return {
      ok: true,
      status: rawStatus,
      onlineOnly: true,
      onlineChecked: true,
      onlineFriendCount: onlineMap.size,
      total: reminders.length,
      reminders,
      warnings,
    };
  }

  async function handleDeleteFriendReminder(args = {}) {
    ensureActive();
    const hasId = args.id !== undefined && args.id !== null && args.id !== '';
    const clearCompleted = args.clear_completed === true;
    const userId = typeof args.user_id === 'string' && args.user_id.trim() ? args.user_id.trim() : '';

    if (!hasId && !clearCompleted) {
      throw new Error('请提供要删除的提醒 id，或设置 clear_completed: true');
    }

    if (hasId) {
      const id = Number.parseInt(args.id, 10);
      if (!Number.isFinite(id) || id <= 0) {
        throw new Error('id 必须是正整数');
      }
      const existing = tasksDb.get('SELECT * FROM tasks WHERE id = $id', { $id: id });
      if (!existing) {
        return { ok: false, deleted: 0, id, error: `未找到提醒 id=${id}` };
      }
      const res = tasksDb.run('DELETE FROM tasks WHERE id = $id', { $id: id });
      const deleted = Number(res?.changes ?? 1);
      api.log(`删除好友提醒 #${id} (${existing.user_id})`);
      return {
        ok: true,
        deleted,
        id,
        removed: normalizeReminderRow(existing),
      };
    }

    const res = userId
      ? tasksDb.run(`DELETE FROM tasks WHERE status = 'done' AND user_id = $user_id`, { $user_id: userId })
      : tasksDb.run(`DELETE FROM tasks WHERE status = 'done'`);
    const deleted = Number(res?.changes ?? 0);
    api.log(`清理已完成好友提醒: ${deleted} 条${userId ? ` (user_id=${userId})` : ''}`);
    return {
      ok: true,
      clearCompleted: true,
      userId: userId || null,
      deleted,
    };
  }

  api.registerTool({
    name: 'get_dormant_friends',
    description:
      '[query·社交洞察] 发现超过 min_inactive_days（默认 14 天）未上线或未同屏的重要好友（整合 watchlist / 好友收藏分组 / 近期同屏记录），按历史亲密度排序。子工具未就绪或未登录时优雅降级。',
    inputSchema: {
      type: 'object',
      properties: {
        min_inactive_days: {
          type: 'number',
          default: 14,
          description: '判定沉睡的最少未活跃天数（1-365，默认 14）',
        },
        lookback_days: {
          type: 'number',
          default: 90,
          description: '历史亲密度回溯天数（14-365，默认 90）',
        },
        limit: {
          type: 'number',
          default: 20,
          description: '返回好友数量上限（1-100，默认 20）',
        },
      },
    },
    handler: async (args) => handleGetDormantFriends(args),
  });

  api.registerTool({
    name: 'find_best_meetup_window',
    description:
      '[query·社交洞察] 为 1-5 位好友计算最佳碰面时间窗：逐人查询上线规律并在指定时区（tz_offset_hours，默认 8 即 UTC+8）聚合小时与工作日/周末的联合重叠活跃度。',
    inputSchema: {
      type: 'object',
      properties: {
        user_ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 5,
          description: '目标好友 userId 列表（1-5 个 usr_...）',
        },
        days: {
          type: 'number',
          default: 30,
          description: '统计窗口天数（1-365，默认 30）',
        },
        tz_offset_hours: {
          type: 'number',
          default: 8,
          description: '目标展示时区相对 UTC 的小时偏移（-12 至 +14，默认 8 即北京时间 UTC+8）',
        },
        limit: {
          type: 'number',
          default: 8,
          description: '返回推荐时间窗数量上限（1-24，默认 8）',
        },
      },
      required: ['user_ids'],
    },
    handler: async (args) => handleFindBestMeetupWindow(args),
  });

  api.registerTool({
    name: 'upsert_friend_reminder',
    description:
      '[manage·社交洞察] 新增或更新好友上下文提醒/备忘（持久化在插件私有表 plg_social-insights_tasks），可关联 world_id、优先级（0-5）、状态（pending/done）与过期时间（ISO UTC）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '可选：传入已有提醒 id 时执行更新，否则新建' },
        user_id: { type: 'string', description: '好友 VRChat userId（usr_...；新建时必填）' },
        display_name: { type: 'string', description: '可选：好友显示名' },
        world_id: { type: 'string', description: '可选：关联世界 ID（wrld_...）' },
        note: { type: 'string', description: '提醒内容（新建时必填，上限 2000 字符）' },
        priority: { type: 'number', default: 1, description: '优先级（0-5，默认 1）' },
        status: { type: 'string', enum: ['pending', 'done'], default: 'pending', description: '状态：pending / done' },
        expires_at: { type: ['string', 'null'], description: '可选：过期时间（ISO 8601 UTC 字符串，传 null 或空串清除）' },
      },
    },
    handler: async (args) => handleUpsertFriendReminder(args),
  });

  api.registerTool({
    name: 'get_friend_reminders',
    description:
      '[query·社交洞察] 查询好友提醒列表，支持按 user_id、status（pending/done/all）筛选；当 online_only=true 时实时联查 get_online_friends，仅返回当前在线好友的提醒并附带其所在房间/状态上下文。',
    inputSchema: {
      type: 'object',
      properties: {
        user_id: { type: 'string', description: '可选：只看指定好友的提醒' },
        status: { type: 'string', enum: ['pending', 'done', 'all'], default: 'pending', description: '状态过滤（默认 pending）' },
        online_only: { type: 'boolean', default: false, description: '设为 true 时仅返回当前在线好友的提醒并附带在线上下文' },
        include_expired: { type: 'boolean', default: false, description: '是否包含已过期提醒（默认 false）' },
        limit: { type: 'number', default: 50, description: '返回条数上限（1-200，默认 50）' },
      },
    },
    handler: async (args) => queryReminders(args),
  });

  api.registerTool({
    name: 'delete_friend_reminder',
    description:
      '[write·社交洞察] 删除好友提醒（按 id 删除单条，或传 clear_completed: true 清理全部已完成提醒）。破坏性写操作，安全模式下自动禁用。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '要删除的提醒 id（与 clear_completed 二选一）' },
        clear_completed: { type: 'boolean', default: false, description: '设为 true 时批量清理所有 status=done 的提醒' },
        user_id: { type: 'string', description: '可选：配合 clear_completed 仅清理指定好友的已完成提醒' },
      },
    },
    destructive: true,
    handler: async (args) => handleDeleteFriendReminder(args),
  });

  api.provide('socialInsights.onlineReminders', async (opts = {}) => {
    const externalOnline = Array.isArray(opts?.onlineFriends) ? opts.onlineFriends : null;
    return queryReminders(
      {
        user_id: opts?.userId || opts?.user_id,
        status: opts?.status || 'pending',
        online_only: true,
        include_expired: opts?.includeExpired === true || opts?.include_expired === true,
        limit: opts?.limit ?? 50,
      },
      externalOnline
    );
  });

  api.log('social-insights 已加载：已注册 get_dormant_friends / find_best_meetup_window / upsert_friend_reminder / get_friend_reminders / delete_friend_reminder 与 socialInsights.onlineReminders');

  return function dispose() {
    disposed = true;
    api.log('social-insights 已卸载');
  };
}
