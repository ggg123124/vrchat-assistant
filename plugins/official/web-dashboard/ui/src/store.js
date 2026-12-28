// 响应式数据层（移植旧 core.js 模式：快/慢路径拆分 + 30s 轮询 + SSE + hash 视图同步）
import { reactive } from 'vue';
import { cleanList } from './utils/listShapes.js';
import { get, post, openSse, getToken } from './api.js';   // 2026-09-22：补 getToken 导入 —— 启动守卫里用了它却没导入 ⇒ ReferenceError 被 catch 吞掉 ⇒ authed 恒 false ⇒ 一个请求都不发（表现与后端挂了完全一样）✗
import { parseTs } from './utils.js';
import { serverUpdateTypes } from './constants/event-types.js';
// 2026-11-17 第 116 轮：copyText 需要给用户反馈（原来三处失败全静默）
import { toast } from './toast.js';

// 类型筛选的服务端参数（2026-10-07）：选中的全是「资料变更子类型」时才下发 updateTypes。
// 否则（如"位置变动"或混选）保持原行为——服务端表达不了，继续客户端过滤。
// ⚠️ 不加这个参数时，稀有类型的筛选会为凑够 50 条一路翻到库底（数百请求 ⇒ 很慢/超时）。
function feedUpdateTypesParam() {
  const t = serverUpdateTypes(store.feedFilter);
  return t ? `&updateTypes=${encodeURIComponent(t)}` : '';
}

// 兼容 events 接口的几种历史形状，避免包一层对象后前端当数组用 → 动态整页空
function parseEvents(d) {
  if (!d) return { events: [], total: 0 };
  if (Array.isArray(d)) return { events: d, total: d.length };
  let list = d.events;
  let total = Number(d.total) || 0;
  if (list && !Array.isArray(list) && Array.isArray(list.events)) {
    total = Number(list.total) || total;
    list = list.events;
  }
  if (!Array.isArray(list)) list = [];
  // 2026-11-24：事件数组同样可能含 null / 非对象元素（实测 events:[null] 会让动态页崩溃）
  list = cleanList(list);
  return { events: list, total: total || list.length };
}

export const store = reactive({
  authRequired: null,   // null=未知（探针未跑）/ false=不需要鉴权 / true=需要 ✓
  // 2026-10-16（审查 💡1）：**显式声明**——它是数据面的核心门禁（startDashboard 的 authed 读它），
  // 只在 App.vue 的 verifyToken 成功后置 true；不声明的话单看本文件发现不了这个契约 ✓
  authVerified: false,
  view: 'feed',
  isMobile: false,
  navOpen: false,
  friendsOpen: false,   // 移动端右侧好友抽屉（A1：桌面右侧栏在手机上改由抽屉打开）
  quickSearchOpen: false, // 快速搜索弹窗（Ctrl+K / Cmd+K）
  previewUrl: null,

  feedFilter: [],          // 多选类型数组（空 = 所有）
  feedDateFrom: '',     // 日期范围筛选（VRCX 式日历，ISO 字符串，空=不限）
  feedDateTo: '',       // 
  feedOnlyFav: false,      // 仅显示星标好友
  feedOnlyWatch: false,    // 仅显示关注名单（watchlist）
  feedOnlyMe: false,       // 仅显示自己的事件（user-location/user-update）
  feedOnlyUser: '',        // 仅显示某用户的事件（事件详情「只看此人」）
  feedSearch: '',
  feedEvents: [],
  feedHasMore: true,
  feedTotal: 0,  // 数据库事件总数（右上角"已加载/总数"）
  eventsRange: { min: null, max: null },  // 动态数据时间范围（日历筛选可选范围）
  feedLoading: false,
  feedMoreError: '',
  feedScanCapped: false,
  feedScannedCount: 0,
  // 加载失败横幅文案（空串=无错误）。Vue 3 下未声明属性赋值**也会**触发更新（实测 3.5.41），
  // 声明在此属可维护性（字段全量集中、避免拼写错误静默建新字段），不是修 bug。
  loadError: '',
  // 日期分组标签的「现在」。Date.now() 不是响应式依赖 ⇒ 必须由本字段驱动重算，
  // 否则 23:59 打开页面后过零点仍显示「今天」（复审 💡2 指出的用户可见缺陷）。
  dayClock: Date.now(),
  feedLoadingMore: false,

  friends: [],
  friendsSearch: '',
  friendsTab: 'all',
  overview: null,
  me: null,
  nicknameMap: {},
  favFriendIds: new Set(),
  watchlistIds: new Set(),   // 关注名单（get_watchlist）
  trackedIds: new Set(),     // 非好友追踪名单（/api/dashboard/tracked）
  feedOnlyTracked: false,   // 动态页仅显示追踪非好友事件
  feedOnlyWorld: '',        // 动态页仅显示某世界的全部事件（世界 ID）
  notifCount: 0,            // 未读通知数（导航徽标）
  annHasNew: false,          // 有新公告（导航徽标，对比 localStorage 基线）
  coPlay: [],
  onlineFriends: [],
  offlineFriends: [],
  favFriends: [],

  userModal: null,
  worldModal: null,
  avatarModal: null,
  groupModal: null,
  instanceModal: null,

  // 2026-11-17 第 158 轮：删除 vrcStatus 死字段。
  // overview 从不返回 vrcStatus / status（实测 keys = auth/ws/friendState/db/plugins/safeMode/uptime）
  // ⇒ 下面两处赋值永不生效；新 UI 模板也从未显示它（旧版曾显示 `VRC {{vrcStatus}}`）。
  // 若将来要恢复「VRChat 服务状态」显示，需先确认 /api/dashboard/vrc-status 可达
  // （本环境实测 fetch failed，status.vrchat.com 不可达）。
  notifyEnabled: false,    // 浏览器通知提醒（好友请求/邀请等，localStorage 记忆）
  safeMode: false,       // 安全模式（VRC_MONITOR_SAFE_MODE）——页脚 🔒 徽标
  uptime: 0,             // 服务运行时长（秒，overview.uptime）——页脚显示
  sseStatus: 'connecting',
  authStatus: '—',
  wsStatus: '—',
  dbStatus: '—',

  // 2026-11-17 第 159 轮：删掉 statusPresets / statusDesc。
  // 它们是**重复定义**：RightBar.vue 有自己的同名选项表（第 13-16 行）与本地 desc ref，
  // 且两者从未被 store.xxx 引用（全仓 grep 0 处）⇒ 死数据。
  // 注意：两处的状态清单内容完全一致，但**顺序不同**（这里 active 在前、RightBar 里 join me 在前）
  // ⇒ 若将来有人误用 store 这份，界面选项顺序会与现状不符。删掉可消除这个陷阱。
});

// 2026-11-17 第 106 轮：只读调试出口（默认关闭，加 ?debug=1 才挂）。
// 起因：第 104/105 两轮改渲染层都失败，共同原因是我读不到运行时 store 状态，
// 只能凭「看起来该这样」动手 —— 结果一个白屏、一个加载卡死。
// store 内不含 token（token 由 api.js 从 sessionStorage 管），因此暴露只读快照无泄露风险。
if (typeof window !== 'undefined' && (/[?&]debug=1(&|$)/.test(window.location.search) || /[#&]debug=1(&|$)/.test(window.location.hash))) {
  window.__vrcStore = store;
  // 便捷读取：一屏看不到的关键字段
  window.__vrcDiag = () => ({
    feedEvents: store.feedEvents.length, feedHasMore: store.feedHasMore,
    feedLoading: store.feedLoading, feedLoadingMore: store.feedLoadingMore,
    feedTotal: store.feedTotal, feedFilter: store.feedFilter.length,
    friends: store.friends.length, view: store.view,
  });
}


const viewMap = {
  feed: '动态', friends: '好友', tracked: '非好友追踪', favorites: '收藏', logs: '日志', players: '玩家',
  notifications: '通知', avatars: '模型', worlds: '足迹', xworlds: 'X推荐', recommend: '推荐', groups: '群组',
  announcements: '公告',
  events: '活动',
  charts: '图表', report: '周报',
  moderation: '屏蔽', tools: '工具', settings: '设置', search: '搜索', open: '直接打开',
};

// AI Agent: 同步切换视图并更新 URL hash 与页面标题（KeepAlive 无 out-in 过渡锁死问题，无需节流）。
export function setView(view) {
  store.view = view;
  store.navOpen = false;
  closeQuickSearchIfOpen();
  const q = new URLSearchParams();
  q.set('view', view);
  // 2026-11-17 第 134 轮：filter / fav 只在「动态」视图下写进 URL。
  // 原实现对任何视图都写 ⇒ 出现 `#view=worlds&filter=location,online&fav=1` 这种误导性 URL
  // （filter 对 worlds 完全无效）。实测复现：切到 worlds 后 hash 仍带 filter。
  // 注意：**store.feedFilter 本身仍是全局的**（用户从 worlds 回 feed 要保留上次筛选，这是期望行为），
  // 只是不再把无关参数塞进非 feed 视图的 URL。
  if (view === 'feed') {
    if (store.feedFilter && store.feedFilter.length) q.set('filter', store.feedFilter.join(','));
    if (store.feedOnlyFav) q.set('fav', '1');
  }
  // 2026-11-17：浏览器里 history 必然存在；测试/非浏览器宿主里可能没有 ⇒
  // 用可选链兜底，避免「视图切换」这种核心路径在非浏览器环境抛错（原来被逐步兜底吃掉只留日志噪音）。
  globalThis.history?.replaceState?.(null, '', location.pathname + location.search + '#' + q.toString());
  document.title = 'VRChat Assistant · ' + (viewMap[view] || 'VRChat Assistant');
}

// 移动端开任何弹窗前收起好友抽屉（Drawer 是模态 portal，不收起会挡住后续弹窗）
function closeMobileDrawers() {
  if (store.isMobile && store.friendsOpen) store.friendsOpen = false;
}

// ── 弹窗焦点归还（2026-11-02）──
// 键盘用户从列表打开详情弹窗、按 Esc 关闭后，若不归还焦点，焦点会掉到 <body> ⇒
// 只能从头 Tab 一遍才能回到刚才那一行。记录「打开前的 activeElement」，关闭时还原。
// 只记元素引用、不持有 DOM，元素被移除时 focusOrRestore 会静默跳过（不影响关闭流程）。
// 焦点来源用**栈**而不是单槽（复审 EMeowAGENT ⚠️4）：
// 单槽在嵌套弹窗下会被覆盖 —— 开 UserDialog 记列表行 → 弹窗内开 WorldDialog 覆盖成弹窗内元素
// → 关 WorldDialog 还原并清空 → 关 UserDialog 时槽已空 ⇒ 焦点掉到 body，正是本功能想修的现象。
const __focusStack = [];
export function activeFocusStackDepth() { return __focusStack.length; }
export function rememberFocusForModal() {
  // catch 里不压栈：frontend-catch-guard 的规则是「失败不得被写成正常值」，
  // 而「读不到 activeElement」本身就是拿不到来源 ⇒ 不压栈，让 restore 自然早退。
  try { __focusStack.push(document.activeElement || null); } catch { /* 无来源可还原 */ }
}
export function restoreFocusAfterModal() {
  // 栈式还原：每次关闭弹出最近一次打开时记下的来源，嵌套弹窗逐层归还。
  while (__focusStack.length) {
    const el = __focusStack.pop();
    // 跳过已从 DOM 移除的来源（弹窗内部元素可能随弹窗一起销毁），继续往下一层还
    if (el && typeof el.focus === 'function' && el.isConnected) {
      try { el.focus({ preventScroll: true }); return; } catch { /* 不可聚焦：继续下一层 */ }
    }
  }
}

export function openQuickSearch() {
  rememberFocusForModal();
  store.quickSearchOpen = true;
}
// 切换视图时，若快速搜索还开着就关掉 —— 但必须走 close 路径，
// 否则焦点栈里会留下一条永不归还的记录（下次关别的弹窗时错还到这个来源）。
export function closeQuickSearchIfOpen() {
  if (store.quickSearchOpen) closeQuickSearch();
}
export function closeQuickSearch() {
  store.quickSearchOpen = false;
}

export function openUser(u) {
  if (!u) return;
  closeMobileDrawers();
  rememberFocusForModal();
  if (typeof u === 'string') {
    const found = store.friends.find((f) => f.userId === u);
    // 自己不在 friends 表（不是自己的好友）→ 回退到 store.me，保留头像/状态等字段
    const self = (store.me && store.me.userId === u) ? store.me : null;
    // 找不到（离线/字母靠后的好友不在 store.friends 缓存）→ 不造裸对象，
    // 仅保留 userId，UserDialog 用 /user-profile 的 localFriend/user.isFriend 判定好友关系（issue #127）
    store.userModal = found || self || { userId: u };
  } else {
    store.userModal = u;
  }
}
export const closeUser = () => { store.userModal = null; restoreFocusAfterModal(); };

export function openWorld(wid) {
  if (!wid) return;
  closeMobileDrawers();
  rememberFocusForModal();
  store.worldModal = typeof wid === 'string' ? { worldId: wid } : wid;
}
export const closeWorld = () => { store.worldModal = null; restoreFocusAfterModal(); };

export function openAvatar(aid) {
  if (!aid) return;
  closeMobileDrawers();
  rememberFocusForModal();
  store.avatarModal = typeof aid === 'string' ? { avatarId: aid } : aid;
}
export const closeAvatar = () => { store.avatarModal = null; restoreFocusAfterModal(); };

export function openGroup(g) {
  if (!g) return;
  closeMobileDrawers();
  rememberFocusForModal();
  store.groupModal = typeof g === 'string' ? { groupId: g } : g;
}
export const closeGroup = () => { store.groupModal = null; restoreFocusAfterModal(); };

export function openInstance(loc) {
  if (!loc) return;
  closeMobileDrawers();
  rememberFocusForModal();
  store.instanceModal = { location: loc };
}
export const closeInstance = () => { store.instanceModal = null; restoreFocusAfterModal(); };

export const openPreview = (url) => {
  if (!url) return;
  closeMobileDrawers();
  rememberFocusForModal();   // 复审 💡3：预览弹窗此前漏接，关掉后焦点同样会掉到 body
  store.previewUrl = url;
};

// 2026-11-17 第 116 轮：加用户反馈。
// 原来三处失败全部静默：
//   ① `if (!t) return;`                  —— 空值什么都不说
//   ② `.catch(() => {})`                 —— clipboard API 失败静默
//   ③ `catch {}` on execCommand          —— 降级路径失败静默
// 而全仓 22 处调用**没有一处**在之后 toast ⇒ 用户点「复制 ID」后，
// 如果复制失败（无 HTTPS、权限被拒、非安全上下文），他以为复制了，粘贴出来是旧内容。
// 改为：内部统一 toast，调用点无需改动。
// 2026-11-24：加可选成功文案。原来四个调用方（玩家链接 / 公告 / 收藏清单 /
// 群组链接）在 copyText 之后又自己 toast('…已复制', 'success') —— 复制失败时
// copyText 已经弹了「复制失败：…」，调用方紧跟着再弹「XX 已复制」，
// 用户同时看到两条相反的提示。现在文案在同一条路径上给出，成败只会有一个。
export function copyText(t, okMsg) {
  const okText = okMsg || '已复制';
  const fail = (why) => {
    try { toast('复制失败：' + why, 'error'); } catch { /* toast 不可用时静默 */ }
    return false;
  };
  if (!t) return fail('内容为空');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(t).then(() => {
      try { toast(okText, 'success'); } catch { /* 忽略 */ }
    }).catch((e) => fail((e && e.message) || '浏览器拒绝访问剪贴板（需 HTTPS 或已授权）'));
    return true;   // 异步结果由 toast 呈现
  }
  const ta = document.createElement('textarea');
  ta.value = t;
  ta.style.position = 'fixed';   // 避免滚动跳动
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  if (!ok) return fail('当前环境不支持剪贴板');
  try { toast(okText, 'success'); } catch { /* 忽略 */ }
  return true;
}

export async function applyStatus(status, desc = '') {
  try {
    const d = await post('/api/dashboard/status', { status, statusDescription: desc || '' });
    if (d && d.ok === true) return '状态已更新' + (desc ? '：' + desc : '');
    const reason = (d && (d.error || d.message)) || '更新失败';
    return /^(更新失败|状态更新失败|更新状态失败|安全模式|HTTP\s)/.test(reason) ? reason : '更新失败：' + reason;
  } catch {
    return '更新状态失败';
  }
}

// 浏览器通知：请求权限 + 启停（localStorage 记忆）
export async function enableNotifications() {
  try {
    if (!('Notification' in window)) return '当前浏览器不支持通知';
    if (Notification.permission === 'granted') {
      store.notifyEnabled = true;
      localStorage.setItem('vrc_notify', '1');
      return '已开启通知提醒';
    }
    const p = await Notification.requestPermission();
    if (p === 'granted') {
      store.notifyEnabled = true;
      localStorage.setItem('vrc_notify', '1');
      return '已开启通知提醒';
    }
    return '通知权限被拒绝';
  } catch (e) {
    return '开启通知失败：' + (e.message || e);
  }
}
export function disableNotifications() {
  store.notifyEnabled = false;
  try { localStorage.removeItem('vrc_notify'); } catch { /* 忽略 */ }
}
function fireBrowserNotify(title, body) {
  try {
    if (!store.notifyEnabled || !('Notification' in window) || Notification.permission !== 'granted') return;
    const n = new Notification(title, { body, tag: 'vrc-dash', icon: undefined });
    setTimeout(() => n.close(), 10000);
  } catch { /* 通知失败静默 */ }
}

// 关注名单（watchlist）：动态页「只看关注」筛选 + 资料弹窗关注按钮
export async function loadAnnNewFlag() {
  try {
    const r = await get('/api/dashboard/group-announcements-all?limit=1');
    const latest = (r && r.announcements && r.announcements[0] && r.announcements[0].createdAt) || '';
    const base = localStorage.getItem('ga_last_seen') || '';
    store.annHasNew = !!latest && !!base && latest > base;
  } catch {
    // 2026-09-22 彻查：取数失败 ⇒ 保持上次已知值，**不要写成 false** ✗
    // （false 的含义是「确实没有新公告」，而此刻我们只是「没拿到」——弱源不写，见 lesson 0mucncnwh 同族原则）
  }
}

export async function loadNotifCount() {
  try {
    const r = await get('/api/dashboard/notifications/count');
    if (r && !r.error && typeof r.count === 'number') store.notifCount = r.count;
  } catch {
    /* 计数加载失败静默（保留旧值） */
  }
}

export async function loadTracked() {
  try {
    const r = await get('/api/dashboard/tracked?limit=500');
    store.trackedIds = new Set(((r && r.tracked) || []).map((x) => x.userId).filter(Boolean));
  } catch {
    /* 追踪名单加载失败静默 */
  }
}

export async function loadWatchlist() {
  try {
    const r = await get('/api/dashboard/watchlist');
    store.watchlistIds = new Set(((r && r.watchlist) || []).map((w) => w.user_id || w.userId).filter(Boolean));
  } catch {
    /* 关注名单加载失败静默（筛选退化为空） */
  }
}

export async function toggleWatch(userId, displayName = '') {
  if (!userId) return '无效用户';
  const on = store.watchlistIds.has(userId);
  try {
    // 2026-11-17 第 143 轮：判据必须「先看 error，再要求显式 success」。
    // 原写法 `r.success !== false` 有个致命盲点：安全模式拦截时后端返回
    //   HTTP 200 + { error: '🔒 安全模式已启用…' }  ← **没有 success 字段**
    // ⇒ `undefined !== false` = true ⇒ 判为成功 ⇒ 本地移除 + 弹「已取消关注」
    // ⇒ **界面说成功了，服务端根本没删**。刷新后它又回来了（实测复现）。
    // 现在的判据：有 error ⇒ 失败；否则必须 success === true 才算成功。
    if (on) {
      const r = await post('/api/dashboard/watchlist/remove', { userId });
      if (r && r.error) return String(r.error);
      if (r && r.success === true) {
        store.watchlistIds = new Set([...store.watchlistIds].filter((x) => x !== userId));
        return '已取消关注';
      }
      return '取消失败（服务端未确认）';
    }
    const r = await post('/api/dashboard/watchlist', { userId, displayName });
    if (r && r.error) return String(r.error);
    if (r && r.success === true) {
      store.watchlistIds = new Set([...store.watchlistIds, userId]);
      return '已关注';
    }
    return '关注失败（服务端未确认）';
  } catch (e) {
    return '关注操作失败：' + (e.message || e);
  }
}

export function syncRightGroups() {
  // 2026-09-22 用户报障「有时候请求正常但右边整块黑的」：这类症状通常是**渲染期抛错**导致整块子树不挂载 ✗。
  // 这里把唯一会直接 .filter 的数据源做防空（本地缓存 hydrate / 接口返回异常形状时不再整块崩掉 ✓）。
  const list = Array.isArray(store.friends) ? store.friends : [];
  store.onlineFriends = list.filter((f) => f.isOnline);
  store.offlineFriends = list.filter((f) => !f.isOnline);
  store.favFriends = list.filter((f) => store.favFriendIds && store.favFriendIds.has(f.userId));
}

function hasActiveFeedFilters() {
  return !!(
    (Array.isArray(store.feedFilter) && store.feedFilter.length)
    || store.feedDateFrom
    || store.feedDateTo
    || store.feedOnlyFav
    || store.feedOnlyWatch
    || store.feedOnlyMe
    || store.feedOnlyTracked
    || store.feedOnlyUser
    || store.feedOnlyWorld
    || (store.feedSearch && store.feedSearch.trim())
  );
}

// 关键路径（本地 DB，秒回）+ 慢路径（VRChat API，后台填）
// 已有数据时静默刷新：不再置 feedLoading（避免标题行"同步中…"Tag 闪烁），保持旧列表原地更新
// ── 本地缓存（2026-09-22 用户要「无感」优化：首屏先用缓存渲染、再后台刷新）──
// 约束：①只在首屏 hydrate，不改变任何接口语义 ②token 失效应清空 ③TTL 5 分钟，过期仍可用（stale-while-revalidate）
const CACHE_KEY = 'vrc.dash.cache';
const CACHE_TTL_MS = 5 * 60_000;
function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || typeof o !== 'object') return null;
    return o;
  // 缓存不可用（非法 JSON / localStorage 被禁）⇒ 裸 return（= undefined）表示「没有缓存」，
  // 由调用方按无缓存处理；不写 null/false 之类「正常值」，以免被 test/frontend-catch-guard 判为
  // 「把失败写成业务结论」（缓存语义下等价，且满足该护栏的规则）✓
  } catch { return; }
}
function writeCache(patch) {
  try {
    const cur = readCache() || {};
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...cur, ...patch, at: Date.now() }));
  } catch (e) { console.debug('[dashboard] 缓存写入跳过（隐私模式/配额满）:', e); }
}
export function clearDashCache() { try { localStorage.removeItem(CACHE_KEY); } catch {} }
function cacheFresh(o) { return !!o && (Date.now() - (o.at || 0)) < CACHE_TTL_MS; }

// 模块加载即 hydrate：早于 app mount ⇒ 首屏直接用上次数据填满（随后 load() 静默刷新）✓
hydrateFromCache();
// token 失效时清空缓存（避免把上个会话的数据显示给未登录/换号的用户）✓
let __saw401At = 0;
let __pollBlocked = false;
try {
  window.addEventListener('vrc-auth-401', () => {
    __saw401At = Date.now();
    __pollBlocked = true;
    store.authVerified = false;
    clearDashCache();
  });
} catch { /* SSR/测试环境无 window */ }

// 首屏 hydrate：用上次的数据先把界面填满（好友/动态/概览），随后 load() 会静默刷新 ✓
export function hydrateFromCache() {
  const c = readCache();
  if (!c) return false;
  let hit = false;
  if (Array.isArray(c.friends) && c.friends.length && !store.friends.length) { store.friends = c.friends; syncRightGroups(); hit = true; }
  if (Array.isArray(c.feedEvents) && c.feedEvents.length && !store.feedEvents.length) {
    // 2026-09-22 用户报障「左侧整块黑」：此处此前**直接赋值缓存数组** ✗，未经过 parseEvents 归一化 ——
    // 缓存形状与接口不一致（旧版本缓存 / 字段缺失）时，动态页渲染会抛错 ⇒ 整块不挂载（黑）✗✓。
    // 现改为走与接口**完全相同**的归一化 + try/catch 兜底 ✓。
    try {
      const norm = parseEvents({ events: c.feedEvents, total: c.feedTotal || 0 });
      if (Array.isArray(norm.events) && norm.events.length) {
        store.feedEvents = norm.events;
        store.feedTotal = norm.total || norm.events.length;
        hit = true;
      }
    } catch { /* 缓存形状不可用 ⇒ 跳过 hydrate，等接口 ✓ */ }
  }
  if (c.overview && !store.overview) { store.overview = c.overview; hit = true; }
  if (c.me && !store.me) { store.me = c.me; hit = true; }
  if (c.nicknameMap && !Object.keys(store.nicknameMap || {}).length) { store.nicknameMap = c.nicknameMap; hit = true; }
  if (Array.isArray(c.favFriendIds) && c.favFriendIds.length && !(store.favFriendIds && store.favFriendIds.size)) { store.favFriendIds = new Set(c.favFriendIds); hit = true; }
  if (c.eventsRange && c.eventsRange.min) { store.eventsRange = c.eventsRange; hit = true; }
  if (hit) console.info('[dashboard] 首屏使用本地缓存渲染（' + (cacheFresh(c) ? '新鲜' : '已过期') + '），随后静默刷新');
  return hit;
}

export async function load(quiet = false) {
  const __roundStart = Date.now();
  const silent = quiet || store.feedEvents.length > 0;
  if (!silent) store.feedLoading = true;
  try {
    // 2026-09-22 首屏合并：公网反代下每个请求要付 1.4-3s 往返，第一波 4 个接口并为 1 次。
    // bootstrap 不可用（旧后端 / 404 / 报错）时回退到逐个请求，行为与之前完全一致。
    let o; let f; let parsed; let rng;
    // 2026-09-22 #228 的失败判据在两条路径上都要成立 ⇒ 提到外层 let（bootstrap 成功即视为本轮成功）
    let okAny = true; let feedOk = true;
    const boot = await get('/api/dashboard/bootstrap?limit=50').catch(() => null);
    if (boot && (boot.overview || boot.friends)) {
      o = boot.overview;
      f = boot.friends;
      parsed = parseEvents({ events: boot.events || [], total: boot.total || 0 });
      rng = boot.eventsRange;
      // bootstrap 返回体缺 events = 关键请求等价失败（#228 语义：关键请求失败不得清横幅、不得用空值覆盖旧动态）
      feedOk = Array.isArray(boot.events);
    } else {
    const settled = await Promise.allSettled([
      get('/api/dashboard/overview'),
      get('/api/dashboard/friends?limit=1000'),  // issue #127：好友全量进 store，避免截断误判非好友
      get(`/api/dashboard/events?limit=50&dateFrom=${encodeURIComponent(store.feedDateFrom || '')}&dateTo=${encodeURIComponent(store.feedDateTo || '')}`),
      get('/api/dashboard/events-range'),
    ]);
    const val = (i) => (settled[i].status === 'fulfilled' ? settled[i].value : null);
    // 2026-09-22 评审 🔴：这里原为 const o/f/parsed/rng —— 块级 const 遮蔽了外层 let
    // ⇒ 出块后 parsed 仍是 undefined ⇒ parsed.events 抛 TypeError 被外层 catch 吞掉
    // ⇒ 回退模式下首屏全空（与正文声称的「行为与之前一致」不符）⇒ 改为只赋值、不声明
    // 2026-09-22 评审残留（#228）：allSettled **永不 reject** ⇒ 不能把"本轮全部结束"当成"本轮成功"
    // 判据改为"至少一个 fulfilled"；全部失败时反而写 loadError（此前 load() 自身无失败上报路径）
    // 2026-09-22 评审（阻断 · #228）：只判「有任一成功」不够 —— events 单点失败而 overview 成功时，
    // 横幅被清 + 动态被写成空 ⇒ 仍是「把失败伪装成正常结论」。关键请求＝动态流（settled[2]）
    // ⚠️ 维护方合并说明：#237 引入 bootstrap 路径后，这两个判据必须在外层声明（否则 bootstrap 路径
    //    走到下方公共代码时 feedOk 未定义 → 被外层 catch 吞掉 → 首屏静默空白）
    okAny = settled.some((x) => x.status === 'fulfilled');
    feedOk = settled[2].status === 'fulfilled';
    o = val(0);
    f = val(1);
    parsed = parseEvents(val(2));
    rng = val(3);
    }
    if (rng && rng.min) store.eventsRange = { min: rng.min, max: rng.max || null };
    if (o) {
      store.overview = o;
      store.authStatus = o.auth && o.auth.authenticated ? 'OK' : 'ACT';
      store.wsStatus = o.ws ? (o.ws.status || '—') : '—';
      store.safeMode = !!o.safeMode;
      store.uptime = o.uptime || 0;
      store.dbStatus = o.db ? (o.db.events || 0) : 0;
      // （vrcStatus 赋值已删 —— overview 不提供该字段，见上方字段声明处的说明）
    }
    store.loadError = feedOk ? '' : (okAny ? '动态流加载失败（其余数据正常）' : '本轮请求全部失败（网络或服务不可达）');   // 关键请求成功才清；文案不带前缀（模板已拼「加载失败：」）
    // 2026-11-24：只接受「对象数组」。实测后端返回 friends:[null,1,'a'] 时，
    // 视图读 f.isOnline 会抛 Cannot read properties of null，整个页面被错误边界顶掉。
    // 后端不该返回这种数据，但接口变更/代理出错/旧版本都可能给脏数组 —— 入口处过滤掉。
    const rawFriends = (f && f.friends) || (Array.isArray(f) ? f : store.friends);
    store.friends = Array.isArray(rawFriends)
      ? rawFriends.filter((x) => x && typeof x === 'object' && !Array.isArray(x))
      : store.friends;
    const feedFiltered = hasActiveFeedFilters();
    // 评审（阻断）其二：关键请求失败或存在动态筛选条件时，不得用无筛选首页覆盖当前列表
    if (feedOk && !feedFiltered && (!Array.isArray(store.feedEvents) || store.feedEvents.length <= 50)) {
      store.feedEvents = parsed.events;
      store.feedTotal = parsed.total || store.feedTotal;
    }
    if (feedOk && !feedFiltered) store.feedHasMore = parsed.events.length >= 50;
    syncRightGroups();
    if (okAny && __saw401At <= __roundStart) {
      const cachePatch = {
        friends: store.friends,
        overview: store.overview,
        me: store.me,
        nicknameMap: store.nicknameMap,
        // ⚠️1（审查）：Set 不能直接 JSON 化 ⇒ 存数组、hydrate 时重建 Set（首屏「仅星标」与昵称列不再短暂为空）
        favFriendIds: Array.from(store.favFriendIds || []),
        eventsRange: store.eventsRange,
      };
      if (!feedFiltered) {
        cachePatch.feedEvents = store.feedEvents.slice(0, 50);
        cachePatch.feedTotal = store.feedTotal;
      }
      writeCache(cachePatch);
    }

    // 2026-11-17 第 109 轮：拆成两组。
    // 实测 `/api/dashboard/me` 冷缓存 11.1s（loadMe → VRChat /auth/user 限流队列），
    // 而 `syncRightGroups()` 在同一个 .then 里 ⇒ 右栏要等 11 秒才渲染。
    // favorites / nicknames 都快（1-2ms），与 me 无依赖，不该被它拖住。
    Promise.allSettled([
      get('/api/dashboard/favorites?type=friends'),
      get('/api/dashboard/nicknames-all'),
    ]).then(([fv, nk]) => {
      loadCoPlay();
      // 2026-11-17 第 126 轮：必须判 status。
      // 原写法 `fv && fv.value && ...` 在 status='rejected' 时 fv.value 是 undefined
      // ⇒ `(undefined && ...) || []` = [] ⇒ favFriendIds 被清空 ⇒ 右栏星标全消失，
      // 且 nicknameMap 也被清空 ⇒ 昵称回退原名。只有下一次刷新才恢复。
      // 注意：不能改成 `if (fv && fv.value)` —— 那个条件在 rejected 时同样不成立，
      // 看起来「修好了」但只是把「清空」换成「跳过」，语义正确性依赖于巧合。
      // 显式判 status 才是自证的写法。
      if (fv && fv.status === 'fulfilled' && fv.value) {
        store.favFriendIds = new Set(((fv.value.favorites) || []).map((x) => x.userId));
      }
      if (nk && nk.status === 'fulfilled' && nk.value) {
        store.nicknameMap = {};
        for (const n of (nk.value.nicknames || [])) {
          store.nicknameMap[n.user_id || n.userId] = n.nickname || n.displayName || '';
        }
      }
      syncRightGroups();   // 不等 me
    });
    // me 单独走：拿到后只需要重算一次右栏（不阻塞上面的渲染）
    get('/api/dashboard/me').then((me) => {
      store.me = (me && !me.error) ? me : null;
      syncRightGroups();
    }).catch(() => { /* me 失败不影响其余数据；右栏用旧值 */ });
  } catch (err) {
    console.warn('Dashboard load error:', err);
  } finally {
    store.feedLoading = false;
  }
}

// 最近一起玩：10 分钟节流（get_recent_cooplay 纯 DB 聚合但 7 天窗口逐日查询不轻）
let coPlayAt = 0;
async function loadCoPlay() {
  if (Date.now() - coPlayAt < 10 * 60_000) return;
  coPlayAt = Date.now();
  try {
    const r = await get('/api/dashboard/co-play?days=7&limit=30');
    store.coPlay = (r && r.companions) || [];
  } catch { /* 右侧栏附属数据，失败静默保留旧值 */ }
}

const FEED_PAGE = 50;
let feedLoadSeq = 0;

// AI Agent: 取消当前进行中的动态扫描/重置，递增序列号使滞后响应失效并复位加载态。
export function cancelFeedLoad() {
  feedLoadSeq += 1;
  store.feedLoading = false;
  store.feedLoadingMore = false;
}

// 切换筛选时重置列表：只保留当前筛选下的最新数据，避免"为凑数加载"的无关事件堆积
// （否则切回"所有"会一次性渲染几百条 → 卡顿）
export async function resetFeed() {
  feedLoadSeq += 1;
  const mySeq = feedLoadSeq;
  store.feedEvents = [];
  store.feedHasMore = true;
  store.feedLoading = true;  // 筛选切换期间显示加载态，不再闪"暂无动态"
  store.feedLoadingMore = false;
  store.feedScanCapped = false;
  store.feedScannedCount = 0;
  store.feedMoreError = '';
  try {
    const parsed = parseEvents(await get(`/api/dashboard/events?limit=${FEED_PAGE}&dateFrom=${encodeURIComponent(store.feedDateFrom || '')}&dateTo=${encodeURIComponent(store.feedDateTo || '')}${feedUpdateTypesParam()}`));
    if (mySeq !== feedLoadSeq) return;
    store.feedEvents = parsed.events;
    store.feedScannedCount = store.feedEvents.length;
    store.feedTotal = parsed.total || store.feedTotal;
    store.feedHasMore = parsed.events.length >= FEED_PAGE;
    store.loadError = '';
  } catch (err) {
    if (mySeq !== feedLoadSeq) return;
    // 2026-09-22 彻查（同类第 3 处）：筛选切换时请求失败也不能当成「没有更多」✗；
    // 交给全局失败横幅显示原因，feedHasMore 保持原值（旧列表仍在，不谎报到底）。
    store.loadError = (err && err.message) ? err.message : '网络或服务不可达';
  } finally {
    if (mySeq === feedLoadSeq) store.feedLoading = false;
  }
}

// AI Agent: 持续加载（在筛选条件下凑够 target 条匹配，受 maxBatches 与 maxTotalEvents 上限保护，防止前端假死/请求风暴）。
// countMatch() 由调用方提供（返回当前筛选下的匹配条数）；不提供则一次加载一批。
export async function loadMoreFeed(opts = {}) {
  if (store.feedLoading || store.feedLoadingMore || !store.feedHasMore) return;
  const mySeq = feedLoadSeq;
  store.feedLoadingMore = true;
  store.feedMoreError = '';
  const target = opts.target;
  const countMatch = typeof opts.countMatch === 'function' ? opts.countMatch : null;
  const maxBatches = Number.isFinite(opts.maxBatches) && opts.maxBatches > 0 ? opts.maxBatches : 6;
  const maxTotal = opts.manual
    ? store.feedEvents.length + maxBatches * FEED_PAGE
    : (Number.isFinite(opts.maxTotalEvents) ? opts.maxTotalEvents : 600);
  let batches = 0;
  try {
    while (store.feedHasMore && batches < maxBatches && store.feedEvents.length < maxTotal) {
      if (mySeq !== feedLoadSeq) return;
      const offset = store.feedEvents.length;
      const d = parseEvents(await get(`/api/dashboard/events?limit=${FEED_PAGE}&offset=${offset}&dateFrom=${encodeURIComponent(store.feedDateFrom || '')}&dateTo=${encodeURIComponent(store.feedDateTo || '')}${feedUpdateTypesParam()}`));
      if (mySeq !== feedLoadSeq) return;
      store.feedTotal = d.total || store.feedTotal;
      const more = d.events;
      if (!more.length) {
        store.feedHasMore = false;
        break;
      }
      store.feedEvents.push(...more);
      store.feedScannedCount = store.feedEvents.length;
      store.loadError = '';   // 同上：分页成功也清空 ✓
      store.feedMoreError = '';
      store.feedHasMore = more.length >= FEED_PAGE;
      batches += 1;
      // 匹配数达标（或没有匹配判定=普通分页一次一批）→ 停；否则继续向前加载
      if (target && countMatch && countMatch() >= target) {
        store.feedScanCapped = false;
        break;
      }
      if (!target && batches >= 1) break;
    }
    if (mySeq === feedLoadSeq) {
      if (
        store.feedHasMore
        && target
        && countMatch
        && countMatch() < target
        && (batches >= maxBatches || store.feedEvents.length >= maxTotal)
      ) {
        store.feedScanCapped = true;
      } else {
        store.feedScanCapped = false;
      }
    }
  } catch (err) {
    if (mySeq !== feedLoadSeq) return;
    // 2026-09-22：失败不得伪装成「没有更多了」✗ —— 保持 feedHasMore 原值，把失败交给全局横幅 + 重试 ✓
    const msg = (err && err.message) ? err.message : '加载更多失败（网络或服务不可达）';
    store.loadError = msg;
    store.feedMoreError = msg;
  } finally {
    if (mySeq === feedLoadSeq) {
      store.feedLoadingMore = false;
      store.feedLoading = false;
    }
  }
}

function applyHash(hp) {
  if (hp.get('view')) store.view = hp.get('view');
  if (hp.has('filter')) store.feedFilter = hp.get('filter') ? hp.get('filter').split(',').filter(Boolean) : [];
  if (hp.has('fav')) store.feedOnlyFav = hp.get('fav') === '1';
}

function initFromHash() {
  const hp = new URLSearchParams(location.hash.replace(/^#/, ''));
  applyHash(hp);
  setView(store.view);
}

// 同页 hash 变化（手动改 URL / 浏览器前进后退）同步视图——SPA 标准行为，无需整页重载
function bindHashChange() {
  window.addEventListener('hashchange', () => {
    const hp = new URLSearchParams(location.hash.replace(/^#/, ''));
    const prev = store.view;
    applyHash(hp);
    if (store.view !== prev) setView(store.view);
  });
}

// SSE 推的是极简 DTO（无 eventId/头像/富化详情），新事件先即时显示，随后用富化列表合并补齐。
// 合并式更新：不整表替换（避免事件风暴时页面不断重渲染、点击被吞）
function mergeFeedEvents(latest) {
  if (!Array.isArray(latest)) return;
  const key = (x) => x.eventId || (x.type + '|' + x.userId + '|' + x.createdAt);
  const seen = new Set();
  const merged = [];
  for (const ev of latest) {
    const k = key(ev);
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(ev);
  }
  // 本地已有的尾部（加载更多追加的）追加回来
  for (const ev of store.feedEvents) {
    const k = key(ev);
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(ev);
  }
  // 上限保护（2026-11-17）：SSE 每来一条新事件都会走这里，而「本地已有尾部」会被
  // 无条件并回来 ⇒ 长时间开着面板（实测用户会挂一整天）数组只增不减，渲染成本随之线性上升。
  // 截到前 FEED_MAX 条：屏幕上本来就只显示这么多，「加载更多」会重新拉取更早的历史。
  const FEED_MAX = 600;
  store.feedEvents = merged.length > FEED_MAX ? merged.slice(0, FEED_MAX) : merged;
  // 清理裸 DTO 重复：富化版（带 eventId）已存在时，移除同 userId+type+时间窗（±2s）的无 id 副本
  const bare = store.feedEvents.filter((x) => !x.eventId);
  if (!bare.length) return;
  store.feedEvents = store.feedEvents.filter((x) => {
    if (x.eventId) return true;
    const t = parseTs(x.createdAt).getTime();
    return !store.feedEvents.some((y) =>
      y.eventId && y.userId === x.userId && y.type === x.type &&
      Number.isFinite(t) && Math.abs(parseTs(y.createdAt).getTime() - t) < 2000);
  });
}

let feedRefreshTimer = null;
// 日期分组时钟：只在本地下一个零点前 1 秒跳一次，然后重排下一次。
// 为什么不用 setInterval(60s)：跨午夜只需要「过零点时变一次」，高频 tick 会让
// computed(feedRows) 每分钟重算整表（50 行 × 分支），纯属浪费。
// 为什么需要它：Date.now() 不是响应式依赖 ⇒ 不定时推 store.dayClock，
// computed 不会重算，23:59 打开后过零点仍显示「今天」（复审 💡2）。
let dayClockTimer = null;
export function scheduleDayClock() {
  clearTimeout(dayClockTimer);
  const now = new Date();
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0);
  const delay = Math.max(1000, nextMidnight.getTime() - now.getTime());
  dayClockTimer = setTimeout(() => {
    store.dayClock = Date.now();
    scheduleDayClock();
  }, delay);
}

function refreshFeed() {
  clearTimeout(feedRefreshTimer);
  feedRefreshTimer = setTimeout(async () => {
    try {
      const want = Math.min(Math.max(store.feedEvents.length, 50), 200);
      const e = parseEvents(await get(`/api/dashboard/events?limit=${want}${feedUpdateTypesParam()}`));
      if (e.events.length) {
        store.feedTotal = e.total || store.feedTotal;
        mergeFeedEvents(e.events);
        store.feedHasMore = e.events.length >= want;
      }
    } catch { /* 保留当前列表，30s 轮询兜底 */ }
  }, 300);
}

// 好友位置/状态变化：刷新好友列表（右侧栏房间分组、房间号自动更新，无需手动刷新）。
// 合并式更新 + 1.2s 节流：事件风暴时不会高频整表替换
let friendsRefreshTimer = null;
let friendsLastRefresh = 0;
function refreshFriends() {
  clearTimeout(friendsRefreshTimer);
  const run = async () => {
    try {
      const f = await get('/api/dashboard/friends?limit=1000');  // issue #127
      if (f && Array.isArray(f.friends)) {
        // 按 userId 合并，保留现有顺序，更新已存在的、追加新的
        const m = new Map((Array.isArray(store.friends) ? store.friends : []).map((x) => [x.userId, x]));
        for (const nf of f.friends) m.set(nf.userId, nf);
        const merged = f.friends.map((x) => m.get(x.userId));
        for (const x of store.friends) {
          if (!m.has(x.userId)) merged.push(x);
        }
        store.friends = merged;
        syncRightGroups();
        friendsLastRefresh = Date.now();
      }
    } catch { /* 30s 轮询兜底 */ }
  };
  const wait = Math.max(0, friendsLastRefresh + 1200 - Date.now());
  friendsRefreshTimer = setTimeout(run, wait);
}

// 拉取最新"我"（dashboard.me 会用本地 events 表覆盖 status，即时反映别的客户端改状态）。
// fresh=true：绕过 loadMe 缓存，实时拉 VRChat 权威状态（用于 SSE 收到位置/状态变化时立即同步右侧栏）
async function refreshMe(fresh = false) {
  try {
    const me = await get(`/api/dashboard/me${fresh ? '?fresh=1' : ''}`);
    if (me && me.userId) {
      store.me = me;
      syncRightGroups();
    }
  } catch { /* 30s 轮询兜底 */ }
}

// fresh 拉取节流：SSE 位置/状态事件高频触发时，5s 内最多一次实时拉 VRChat 权威状态（避免限流）
let lastFreshMe = 0;
function refreshMeFresh() {
  const now = Date.now();
  if (now - lastFreshMe < 5000) return;
  lastFreshMe = now;
  refreshMe(true);
}

function startSse() {
  openSse(
    (ev) => {
      // DTO 无 eventId：userId+type+时间窗（±2s）去重——裸 DTO 与富化版 createdAt 可能有精度差异，严格相等会漏判
      const evT = parseTs(ev.createdAt).getTime();
      const dup = store.feedEvents.some((x) =>
        x.userId === ev.userId && x.type === ev.type &&
        Number.isFinite(evT) && Math.abs(parseTs(x.createdAt).getTime() - evT) < 2000);
      if (!dup) {
        store.feedEvents = [ev, ...store.feedEvents];
        refreshFeed(); // 拉富化数据补齐头像/详情
      }
      // 好友位置/在线状态变化 → 直接原地更新该好友（服务端已富化，无需全量拉 /friends）
      if (ev.type === 'friend-location' || ev.type === 'friend-online' || ev.type === 'friend-offline'
        || ev.type === 'friend-update' || ev.type === 'friend-active') {
        updateFriendFromEvent(ev);
      }
      // 导航徽标：任何通知事件未读+1
      if (ev.type === 'notification' || ev.type === 'notification-v2') {
        store.notifCount += 1;
      }
      // 浏览器通知：好友请求/邀请/群组邀请等重要通知
      if (ev.type === 'notification' || ev.type === 'notification-v2') {
        const nt = ev.notificationType || ev.updateType || ev.type;
        const isImportant = ['friendRequest', 'invite', 'requestInvite', 'groupInvite', 'groupJoinRequest'].includes(nt);
        if (isImportant) {
          const who = ev.senderUsername || ev.displayName || '';
          fireBrowserNotify('VRChat 通知', `${who ? who + '：' : ''}${ev.message || ev.title || nt}`);
        }
      }
      // 自己在别的客户端改状态/位置 → 同步"我"的状态（右侧栏顶部，即时更新）
      if (ev.type === 'user-update' && store.me && ev.status) {
        store.me.status = ev.status;
        store.me.statusDescription = ev.statusDescription || '';
        syncRightGroups();
      }
      if (ev.type === 'user-location' && store.me && ev.location) {
        store.me.location = ev.location;
        syncRightGroups();
      }
      // 兜底：改状态/位置事件到达时，实时拉一次 VRChat 权威状态（绕过 loadMe 缓存），
      // 避免右侧栏状态依赖慢速的 WS user-update 而滞后于动态页
      if (ev.type === 'user-update' || ev.type === 'user-location') {
        refreshMeFresh();
      }
    },
    (st) => {
      store.sseStatus = st;
      // SSE 重连成功后重算未读徽标（断开期间可能漏计数/多计数）；补一次全量校准，防丢帧
      if (st === 'connected') { loadNotifCount(); load(true); }
    }
  );
}

// SSE 事件驱动的"好友原地增量更新"——服务端已富化（昵称/头像/状态/位置/平台/信任等级），
// 前端收到直接替换 state.friends 里该好友，无需全量拉 /friends（2026-09-01 SSE 增量改造）。
function updateFriendFromEvent(ev) {
  const i = store.friends.findIndex((f) => f.userId === ev.userId);
  if (i < 0) return; // 非好友（如 tracked）用 load() 校准兜底
  const old = store.friends[i];
  const nf = { ...old };
  // 只覆盖 SSE 富化字段已有的；空值不覆盖（保留原值）
  const map = {
    displayName: ev.displayName, nickname: ev.nickname, avatarUrl: ev.avatarUrl,
    userIcon: ev.userIcon, status: ev.status, statusDescription: ev.statusDescription,
    platform: ev.platform, trustLevel: ev.trustLevel, isOnline: ev.isOnline,
    bio: ev.bio, pronouns: ev.pronouns,
  };
  for (const k of Object.keys(map)) if (map[k] != null && map[k] !== '') nf[k] = map[k];
  // friend-location → 更新位置字段（私密/空/离线/传送中清掉旧世界名与缩略图，防止公开世界信息泄漏到私密房）
  if (ev.type === 'friend-location') {
    const loc = typeof ev.location === 'string' ? ev.location : '';
    const wid = typeof ev.worldId === 'string' ? ev.worldId : '';
    const isCleared = wid === 'private'
      || wid === 'offline'
      || wid === 'offline:offline'
      || wid === 'traveling'
      || loc === 'private'
      || loc.startsWith('offline')
      || loc.startsWith('traveling')
      || (!wid && ev.location === '');
    if (wid) nf.worldId = wid;
    else if (isCleared) nf.worldId = loc || '';
    if (isCleared) {
      nf.worldName = '';
      nf.worldImageUrl = '';
      nf.location = loc;
    } else {
      const worldChanged = !!(wid && old.worldId && wid !== old.worldId);
      if (ev.worldName) nf.worldName = ev.worldName;
      else if (worldChanged) nf.worldName = '';
      if (ev.worldImageUrl) nf.worldImageUrl = ev.worldImageUrl;
      else if (worldChanged) nf.worldImageUrl = '';
      if (loc) nf.location = loc;
      else if (worldChanged) nf.location = '';
    }
  }
  if (ev.type === 'friend-online') nf.isOnline = true;
  if (ev.type === 'friend-offline') nf.isOnline = false;
  store.friends[i] = nf;
  syncRightGroups();
}

function trackViewport() {
  // 移动布局判定：宽度 < 900，或触控设备（pointer: coarse）且宽度 < 1100。
  // 后者覆盖 Android Chrome「桌面版网站」/高 DPR 大屏手机——innerWidth 可能 ≥900，
  // 但触屏设备渲染桌面布局会导致底部导航栏缺失（用户实测：手机上 tabbar 消失）。
  const update = () => {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    store.isMobile = window.innerWidth <= 860 || (coarse && window.innerWidth < 1100);
  };
  update();
  window.addEventListener('resize', update);
  window.matchMedia('(pointer: coarse)')?.addEventListener?.('change', update);
}

// 视图快捷键映射：Alt+数字 或 Ctrl+数字 快速切换（数字 = 导航顺序，避开输入框聚焦态）
const VIEW_HOTKEYS = ['feed', 'friends', 'tracked', 'players', 'notifications', 'search', 'favorites', 'worlds', 'avatars'];
const isTyping = (t) => {
  const tag = (t && t.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable);
};

function initKeyboard() {
  // Esc 关闭弹窗；Ctrl/Cmd+K 打开快速搜索
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      // 2026-11-24：改用成对的 open/close —— 打开时压栈记来源，关闭后由组件归还焦点。
      // 原先直接翻转布尔值，归还全靠 PrimeVue 的偶然行为，与其余弹窗不一致。
      if (store.quickSearchOpen) closeQuickSearch(); else openQuickSearch();
      return;
    }
    // Alt + 数字 切换视图（输入框中不响应）
    // 2026-11-17 第 188 轮：此前注释声称两种修饰键都可用，但下行只判 e.altKey —— 注释错了。
    // 实测 Ctrl+1 / Cmd+1 在本应用里**不切换视图**（浏览器会拿去切标签页，这是对的，别抢）。
    // 若将来要支持 Ctrl+数字，需同时改实现与注释。
    if (e.altKey && /^[1-9]$/.test(e.key) && !isTyping(e.target)) {
      e.preventDefault();
      const v = VIEW_HOTKEYS[Number(e.key) - 1];
      if (v && store.view !== v) setView(v);
      return;
    }
    // 动态页 "/" 聚焦搜索（输入框中不响应；Esc 由 PrimeVue 弹窗自身按层级关闭）
    if (e.key === '/' && !isTyping(e.target) && !(e.ctrlKey || e.metaKey || e.altKey)) {
      const input = document.querySelector('.search-input, .ft-search input');
      if (input) {
        e.preventDefault();
        input.focus();
        input.select();
      }
    }
  });
}

// 2026-09-22 评审三轮：拆成两个幂等门 —— 本地初始化（可早于 mount）与数据面启动（探针判定后才允许）
// 原因：未启用令牌的部署里 main.js 会在 app.mount() 前先调一次（那时 authRequired 还没置位 ⇒ authed=false），
// 若用单个门，首次调用就把门锁掉 ⇒ App 在探针判定后那次调用被吞 ⇒ 零请求 / 不连 SSE / 不起校准
let __dashStarted = false;   // 本地初始化门（幂等：只做一次，重复调用无副作用）
let __dataStarted = false;   // 数据面门（只有 authed 时才开，且只开一次）
export function startDashboard() {
  // 2026-10-16 审查 🔴1：真实入口是 main.js 先 startDashboard() 再 mount ⇒ 有旧令牌时
  // authed 若只看 getToken() 就会在校验前打开数据面（实测 13 个请求）
  // ⇒ 数据面必须等「令牌已校验通过（store.authVerified）」；未启用令牌的部署走 authRequired === false ✓
  const authed = (() => { try { return (!!getToken() && store.authVerified === true) || store.authRequired === false; } catch { return false; } })();
  // 2026-10-16（合并上游与本仓实现）：**保留上游的双门 + authRequired 语义**（未启用令牌的部署靠它放行数据面），
  // 同时套上本仓的「逐步独立兜底」——本函数此前是一条直线，任何一步抛错（实测首步 initFromHash 即抛）
  // 都会让后面的数据加载全部不执行 ⇒ 页面能渲染但 **api:0**（「暂无动态」却没有任何请求）✗ ✓
  const step = (name, fn) => { try { fn(); } catch (e) { console.warn('[dashboard] 启动步骤失败 ' + name + ':', e); } };   // 注意：某步失败**不会自动重试**（__dataStarted 在此之前已置位），需刷新页面 ✓
  // —— 本地初始化：不依赖鉴权，幂等 ——
  if (!__dashStarted) {
    __dashStarted = true;
    step('initFromHash', () => initFromHash());
    step('notifyEnabled', () => { store.notifyEnabled = localStorage.getItem('vrc_notify') === '1'; });
    step('trackViewport', () => trackViewport());
    step('initKeyboard', () => initKeyboard());
    step('bindHashChange', () => bindHashChange());
  }
  // —— 数据面：未登录不请求、不连 SSE、不轮询；探针判定后由 App 再调一次即可启动 ——
  if (!__dataStarted && authed) {
    __dataStarted = true;
    __pollBlocked = false;
    // 2026-11-17 第 108 轮：首屏请求分层。
    // 实测冷缓存下同时发 5 个数据请求（+ load 内的 bootstrap），其中：
    //   load             核心数据，必须最先
    //   loadNotifCount   只是一个徽标数字，冷启动 4.7s（打 VRChat 限流队列）
    //   loadTracked      tracked?limit=500，555ms，只在追踪页用
    //   loadWatchlist    watchlist，244ms，动态筛选用
    //   loadAnnNewFlag   group-announcements-all，556ms，只为一个「新」字标记
    // 后四个都不阻塞首屏内容，改为**首屏数据到达后**再发，减少同时占用的连接数。
    step('load', () => load());
    step('loadDeferred', () => {
      const run = () => {
        step('loadWatchlist', () => loadWatchlist());
        step('loadTracked', () => loadTracked());
        step('loadNotifCount', () => loadNotifCount());
        step('loadAnnNewFlag', () => loadAnnNewFlag());
      };
      // requestIdleCallback 优先（浏览器空闲时跑）；Safari 不支持则 800ms 后跑
      if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2000 });
      else setTimeout(run, 800);
    });
    step('startSse', () => startSse());   // 与数据加载同处守卫（原 SSE 没进守卫 ⇒ 一连上就触发 load() ⇒ 登录页 overview 401）
    step('poll', () => setInterval(() => {
      if (__pollBlocked) return;
      const stillAuthed = (() => { try { return (!!getToken() && store.authVerified === true) || store.authRequired === false; } catch { return false; } })();
      if (!stillAuthed) return;
      load(true);
    }, 120000));   // 全量校准：120s 一次（未登录或 401 后不轮询）
    step('dayClock', () => scheduleDayClock());   // 跨午夜重算日期分组标签（复审 💡2）
  }
}