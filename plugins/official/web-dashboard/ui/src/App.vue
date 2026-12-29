<script setup>
import { computed, ref, watch, onMounted, onUnmounted, onErrorCaptured } from 'vue';
import { useToast } from 'primevue/usetoast';
import { useConfirm } from 'primevue/useconfirm';
import {
  store, setView, load, startDashboard, enableNotifications, disableNotifications,
  restoreFocusAfterModal, openQuickSearch,
} from './store.js';
import { hasToken, clearToken, probeAuthRequired, verifyToken, getToken } from './api.js';
import { bindToast, toast } from './toast.js';
import { bindConfirm } from './confirm.js';
import { readPref, setPref } from './theme.js';
import { usePersistedRef } from './composables/usePersistedRef.js';

import UiButton from './components/ui/UiButton.vue';
import UiBadge from './components/ui/UiBadge.vue';
import UiStatePanel from './components/ui/UiStatePanel.vue';

import FeedView from './views/FeedView.vue';
import FriendsView from './views/FriendsView.vue';
import FavoritesView from './views/FavoritesView.vue';
import LogsView from './views/LogsView.vue';
import NotificationsView from './views/NotificationsView.vue';
import SearchView from './views/SearchView.vue';
import WorldsView from './views/WorldsView.vue';
import TrackedView from './views/TrackedView.vue';
import PlayersView from './views/PlayersView.vue';
import AvatarsView from './views/AvatarsView.vue';
import ChartsView from './views/ChartsView.vue';
import PrintsView from './views/PrintsView.vue';
import BoothView from './views/BoothView.vue';
import AnnouncementsView from './views/AnnouncementsView.vue';
import ModerationView from './views/ModerationView.vue';
import ToolsView from './views/ToolsView.vue';
import SettingsView from './views/SettingsView.vue';
import OpenView from './views/OpenView.vue';
import WeeklyReportView from './views/WeeklyReportView.vue';
import XWorldsView from './views/XWorldsView.vue';
import RecommendView from './views/RecommendView.vue';
import GroupsView from './views/GroupsView.vue';
import EventsView from './views/EventsView.vue';
import PlaceholderView from './views/PlaceholderView.vue';
import RightBar from './components/RightBar.vue';
import QuickSearch from './components/QuickSearch.vue';
import UserDialog from './components/UserDialog.vue';
import WorldDialog from './components/WorldDialog.vue';
import GroupDialog from './components/GroupDialog.vue';
import InstanceDialog from './components/InstanceDialog.vue';
import AvatarDialog from './components/AvatarDialog.vue';
import LoginView from './components/LoginView.vue';

const toastInstance = useToast();
bindToast(toastInstance);
const confirmInstance = useConfirm();
bindConfirm(confirmInstance);

// ---- Render error boundary ----
// A failing child must not blank the whole shell: the broken view is replaced by a recovery panel
// while the rails keep working. Retry re-renders, reload re-fetches, and clearing local data
// recovers from corrupted localStorage values that would crash both of the former.
const renderErr = ref('');
const reloadPage = () => { try { location.reload(); } catch { /* ignore */ } };

// Only keys owned by this app are removed; unrelated site data stays untouched.
// The theme preference is kept so that clearing a crash does not reset the appearance.
const LOCAL_PREFIXES = ['vrc.', 'vrc-', 'lv_', 'nt_', 'fv_', 'ws_', 'bh_', 'sv_', 'ga_', 'theme'];
const LOCAL_KEEP = ['vrc.theme', 'vrc.dash.theme'];
const clearLocalAndReload = () => {
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && LOCAL_PREFIXES.some((p) => k.startsWith(p))) keys.push(k);
    }
    keys.filter((k) => !LOCAL_KEEP.includes(k)).forEach((k) => localStorage.removeItem(k));
  } catch { /* private mode: nothing to clear */ }
  reloadPage();
};
onErrorCaptured((err) => {
  const msg = (err && err.message) ? err.message : String(err);
  console.error('[dashboard] render error:', err);
  renderErr.value = msg;
  return false;
});

// ---- Navigation model: 5 groups covering all 23 views ----
const NAV_GROUPS = [
  { id: 'core', g: '核心', items: [
    { view: 'feed', ico: 'pi pi-bolt', label: '动态' },
    { view: 'friends', ico: 'pi pi-users', label: '好友' },
    { view: 'tracked', ico: 'pi pi-user-plus', label: '非好友追踪' },
    { view: 'players', ico: 'pi pi-id-card', label: '玩家' },
    { view: 'notifications', ico: 'pi pi-bell', label: '通知' },
    { view: 'search', ico: 'pi pi-search', label: '搜索' },
  ] },
  { id: 'content', g: '内容', items: [
    { view: 'favorites', ico: 'pi pi-star', label: '收藏' },
    { view: 'worlds', ico: 'pi pi-globe', label: '足迹' },
    { view: 'avatars', ico: 'pi pi-user-edit', label: '模型' },
    { view: 'prints', ico: 'pi pi-images', label: '相册' },
    { view: 'booth', ico: 'pi pi-shopping-bag', label: '素材' },
    { view: 'groups', ico: 'pi pi-sitemap', label: '群组' },
    { view: 'announcements', ico: 'pi pi-megaphone', label: '公告' },
  ] },
  { id: 'discovery', g: '发现', items: [
    { view: 'recommend', ico: 'pi pi-compass', label: '推荐' },
    { view: 'xworlds', ico: 'pi pi-twitter', label: 'X推荐' },
    { view: 'events', ico: 'pi pi-calendar', label: '活动' },
    { view: 'logs', ico: 'pi pi-history', label: '日志' },
  ] },
  { id: 'data', g: '数据', items: [
    { view: 'charts', ico: 'pi pi-chart-bar', label: '图表' },
    { view: 'report', ico: 'pi pi-calendar-clock', label: '周报' },
  ] },
  { id: 'admin', g: '管理', items: [
    { view: 'moderation', ico: 'pi pi-ban', label: '屏蔽' },
    { view: 'tools', ico: 'pi pi-wrench', label: '工具' },
    { view: 'settings', ico: 'pi pi-cog', label: '设置' },
    { view: 'open', ico: 'pi pi-external-link', label: '直接打开' },
  ] },
];
const navItems = NAV_GROUPS.flatMap((gr) => gr.items.map((it) => ({ ...it, group: gr.g })));
const activeNav = computed(() => navItems.find((it) => it.view === store.view) || null);

// Live badges: online friend count, unread notifications, new announcement flag.
const onlineCount = computed(() => (store.friends || []).filter((f) => f.isOnline).length);
function badgeOf(view) {
  if (view === 'friends' && onlineCount.value) {
    return { text: String(onlineCount.value), tone: 'neutral', title: onlineCount.value + ' 位好友在线' };
  }
  if (view === 'notifications' && store.notifCount) {
    return { text: store.notifCount > 99 ? '99+' : String(store.notifCount), tone: 'alert', title: store.notifCount + ' 条未读通知' };
  }
  if (view === 'announcements' && store.annHasNew) {
    return { text: '新', tone: 'alert', title: '有新公告' };
  }
  return null;
}

const railCollapsed = usePersistedRef('vrc.rail.collapsed', false, { json: true });

// Only mount one RightBar instance across desktop rail and mobile drawer.
const showDesktopRightBar = ref(true);
let rightBarMq = null;
const updateRightBarMq = () => {
  if (!rightBarMq) return;
  showDesktopRightBar.value = !!rightBarMq.matches;
  if (showDesktopRightBar.value && store.friendsOpen) store.friendsOpen = false;
};
onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    rightBarMq = window.matchMedia('(min-width: 1281px)');
    if (rightBarMq && typeof rightBarMq.matches === 'boolean') {
      showDesktopRightBar.value = rightBarMq.matches;
      if (typeof rightBarMq.addEventListener === 'function') {
        rightBarMq.addEventListener('change', updateRightBarMq);
      } else if (typeof rightBarMq.addListener === 'function') {
        rightBarMq.addListener(updateRightBarMq);
      }
    }
  }
});
onUnmounted(() => {
  if (!rightBarMq) return;
  if (typeof rightBarMq.removeEventListener === 'function') {
    rightBarMq.removeEventListener('change', updateRightBarMq);
  } else if (typeof rightBarMq.removeListener === 'function') {
    rightBarMq.removeListener(updateRightBarMq);
  }
});

// ---- Scroll to top (the scroll container is .main-viewport) ----
const mainViewportRef = ref(null);
const showTop = ref(false);
function onViewportScroll() {
  const el = mainViewportRef.value;
  showTop.value = !!(el && el.scrollTop > 400);
}
function scrollTopSmooth() {
  const el = mainViewportRef.value;
  if (el) el.scrollTo({ top: 0, behavior: 'smooth' });
}
watch(() => store.view, () => {
  renderErr.value = '';
  const el = mainViewportRef.value;
  if (el && el.scrollTo) el.scrollTo({ top: 0 });
});

const VIEW_COMPONENTS = {
  feed: FeedView,
  friends: FriendsView,
  tracked: TrackedView,
  players: PlayersView,
  notifications: NotificationsView,
  search: SearchView,
  favorites: FavoritesView,
  worlds: WorldsView,
  avatars: AvatarsView,
  prints: PrintsView,
  booth: BoothView,
  groups: GroupsView,
  announcements: AnnouncementsView,
  recommend: RecommendView,
  xworlds: XWorldsView,
  events: EventsView,
  logs: LogsView,
  charts: ChartsView,
  report: WeeklyReportView,
  moderation: ModerationView,
  tools: ToolsView,
  settings: SettingsView,
  open: OpenView,
};
const activeViewComponent = computed(() => VIEW_COMPONENTS[store.view] || PlaceholderView);
const activeViewProps = computed(() => (VIEW_COMPONENTS[store.view] ? {} : { view: store.view }));

// ---- Auth gate ----
// Two entry paths, both resolved in onMounted while `authChecking` is true:
//  1. No local token: probe whether the server requires one at all. When auth is disabled the
//     dashboard opens directly; when the probe fails the login gate stays and the reason is shown.
//  2. Local token present: verify it before mounting the shell, otherwise every data request
//     would fire at once and fail with 401.
const loginView = ref(!hasToken());
const loginReason = ref('');
const authChecking = ref(true);
// Fallback timer independent of fetch: some environments ignore AbortSignal, which would leave the
// UI stuck on the checking state forever. It must exceed verifyToken's own 20000 ms timeout so a
// slow cold start is not misjudged as a failure.
const AUTH_HARD_TIMEOUT_MS = 25000;
onMounted(async () => {
  let authSettled = false;
  let hardTimeout = null;
  const finishChecking = () => {
    if (authSettled) return true;
    authSettled = true;
    clearTimeout(hardTimeout);
    authChecking.value = false;
    return false;
  };
  hardTimeout = setTimeout(() => {
    // The hard timeout only ends the checking state and shows the gate; it does not decide the
    // auth result. A late success is still handled by the finally block below.
    if (finishChecking()) return;
    console.warn('[auth] probe exceeded ' + AUTH_HARD_TIMEOUT_MS + 'ms, ending the checking state (request still pending)');
    if (!store.authVerified && store.authRequired !== false) {
      loginReason.value = '鉴权服务响应较慢，已先显示登录界面；若你刚打开页面，稍等片刻会自动进入面板。';
      loginView.value = true;
    }
  }, AUTH_HARD_TIMEOUT_MS);
  try {
    if (hasToken()) {
      if (await verifyToken(getToken())) {
        store.authVerified = true;
        store.authRequired = true;
        loginView.value = false;
      } else {
        clearToken();
        loginView.value = true;
      }
    } else if (!(await probeAuthRequired())) {
      store.authRequired = false;
      loginView.value = false;
    } else {
      store.authRequired = true;
    }
  } catch (e) {
    console.warn('[auth] probe or verification failed (keeping the login gate):', e);
    // Surface the reason on the login page instead of leaving a silent, unexplained gate.
    const msg = String((e && e.message) || e || '');
    const isTimeout = /timed?\s*out|TimeoutError/i.test(msg) || (e && e.name === 'TimeoutError');
    loginReason.value = isTimeout
      ? '服务响应超时：页面能打开但鉴权接口没有回应（服务可能正在忙或重启中，稍候重试；也可查看服务端日志）。'
      : /Failed to fetch|NetworkError|Load failed/i.test(msg)
        ? '无法连接服务：网络不可达（请确认服务已启动，或检查网络/反代是否正常）。'
        : /HTTP \d{3}/.test(msg)
          ? '无法连接服务：服务返回了错误状态（请查看服务端日志；详见浏览器控制台）。'
          : '无法连接服务（请确认服务已启动后再试）。';
    loginView.value = true;
  } finally {
    const alreadyDone = finishChecking();
    if (!loginView.value) startDashboard();
    if (alreadyDone && !loginView.value) console.info('[auth] auth succeeded after the timeout, entering the dashboard');
  }
});
function onAuth401() { loginView.value = true; }
onMounted(() => window.addEventListener('vrc-auth-401', onAuth401));
onUnmounted(() => window.removeEventListener('vrc-auth-401', onAuth401));
function doLogout() { clearToken(); location.reload(); }

// ---- Image preview dialog ----
// PrimeVue closes by writing false into the model, so a computed wrapper keeps the store value a URL or null.
const previewOpen = computed({
  get: () => !!store.previewUrl,
  set: (v) => { if (!v) store.previewUrl = null; },
});
watch(() => store.previewUrl, (now, before) => {
  if (before && !now) restoreFocusAfterModal();
});

// ---- Header telemetry ----
const sseOk = computed(() => store.sseStatus === 'connected');
const sseText = computed(() => (sseOk.value ? '已连接' : '重连中'));
const authOk = computed(() => store.authStatus === 'OK');
const wsOk = computed(() => String(store.wsStatus).toLowerCase().includes('connect'));
const safeMode = computed(() => !!((store.overview && store.overview.safeMode) || store.safeMode));
const uptimeText = computed(() => {
  const s = Number(store.uptime) || 0;
  if (s < 60) return s + ' 秒';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' 分钟';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' 小时 ' + (m % 60) + ' 分';
  const d = Math.floor(h / 24);
  return d + ' 天 ' + (h % 24) + ' 小时';
});
function showSafeModeInfo() {
  toast('安全模式：删除 / 移除 / 退出等破坏性操作已被拦截。要执行请先关闭 VRC_MONITOR_SAFE_MODE 并重启服务。', 'info');
}

// Theme switcher cycles system -> light -> dark and persists through theme.js.
const THEME_ORDER = ['system', 'light', 'dark'];
const THEME_META = {
  system: { ico: 'pi-desktop', label: '跟随系统' },
  light: { ico: 'pi-sun', label: '浅色' },
  dark: { ico: 'pi-moon', label: '深色' },
};
const themePref = ref(readPref());
const themeMeta = computed(() => THEME_META[themePref.value] || THEME_META.system);
function cycleTheme() {
  const next = THEME_ORDER[(THEME_ORDER.indexOf(themePref.value) + 1) % THEME_ORDER.length];
  setPref(next);
  themePref.value = next;
}

// Browser notification toggle.
async function onToggleNotify() {
  if (store.notifyEnabled) {
    disableNotifications();
    toast('通知提醒已关闭');
    return;
  }
  try {
    const msg = await enableNotifications();
    if (msg) toast(msg, msg.includes('失败') || msg.includes('拒绝') ? 'error' : 'success');
  } catch (e) {
    toast('通知开关失败：' + ((e && e.message) || e), 'error');
  }
}

// Refresh button: spinner while the request runs, ignored while a refresh is already in flight.
const refreshing = ref(false);
async function refresh() {
  if (refreshing.value) return;
  refreshing.value = true;
  try { await load(); } finally { refreshing.value = false; }
}

// Skip link target: moves focus into <main> (tabindex -1, so it never joins the Tab order).
function focusMain() {
  const el = document.getElementById('main-content');
  if (el) el.focus();
}

// ---- Mobile tab bar ----
const mobileTabs = [
  { view: 'feed', ico: 'pi pi-bolt', label: '动态' },
  { view: 'friends', ico: 'pi pi-users', label: '好友' },
  { view: 'players', ico: 'pi pi-id-card', label: '玩家' },
  { view: 'notifications', ico: 'pi pi-bell', label: '通知' },
];
const moreActive = computed(() => store.navOpen || !mobileTabs.some((m) => m.view === store.view));
</script>

<template>
  <div v-if="authChecking" class="auth-probe" role="status">
    <i class="pi pi-spin pi-spinner" aria-hidden="true"></i>
    <span>正在检查访问鉴权…</span>
  </div>
  <LoginView v-else-if="loginView" :initial-error="loginReason" />
  <div v-else class="app-shell">
    <a href="#main-content" class="skip-link" @click.prevent="focusMain">跳到主内容</a>

    <header class="app-header">
      <div class="header-left">
        <UiButton v-if="store.isMobile" variant="ghost" icon="pi-bars" aria-label="打开菜单" title="打开菜单" @click="store.navOpen = true" />
        <UiButton
          v-else
          variant="ghost"
          :icon="railCollapsed ? 'pi-angle-double-right' : 'pi-angle-double-left'"
          :aria-label="railCollapsed ? '展开侧边栏' : '收起侧边栏'"
          :title="railCollapsed ? '展开侧边栏' : '收起侧边栏'"
          :aria-expanded="!railCollapsed"
          @click="railCollapsed = !railCollapsed"
        />
        <span class="brand-mark" aria-hidden="true"><i class="pi pi-bolt"></i></span>
        <span class="brand">VRChat Assistant</span>
        <span v-if="activeNav" class="crumb">
          <span class="crumb-sep" aria-hidden="true">/</span>
          <span class="crumb-group">{{ activeNav.group }}</span>
          <span class="crumb-sep" aria-hidden="true">/</span>
          <span class="crumb-view" aria-current="page">{{ activeNav.label }}</span>
        </span>
      </div>

      <div class="header-right">
        <div class="hdr-telemetry">
          <UiBadge :tone="sseOk ? 'success' : 'warn'" dot :title="'实时流 ' + sseText">{{ sseText }}</UiBadge>
          <UiBadge :tone="authOk ? 'success' : 'warn'" icon="pi-user" :title="'VRChat 账号状态 ' + store.authStatus">VRChat {{ store.authStatus }}</UiBadge>
          <UiBadge
            v-if="safeMode"
            tone="warn"
            icon="pi-lock"
            title="安全模式已启用：破坏性操作（删除/移除/退出等）被拦截"
            v-clickable="showSafeModeInfo"
          >安全模式</UiBadge>
        </div>

        <UiButton variant="outline" icon="pi-search" class="hdr-search" aria-label="快速搜索" title="快速搜索（Ctrl+K）" @click="openQuickSearch()">
          <span class="hdr-search-text">搜索</span>
          <kbd class="hdr-kbd">Ctrl K</kbd>
        </UiButton>
        <UiButton variant="ghost" :icon="themeMeta.ico" :aria-label="'主题：' + themeMeta.label + '（点击切换）'" :title="'主题：' + themeMeta.label + '（点击切换）'" @click="cycleTheme" />
        <UiButton
          variant="ghost"
          :icon="store.notifyEnabled ? 'pi-bell' : 'pi-bell-slash'"
          :active="store.notifyEnabled"
          :aria-label="store.notifyEnabled ? '关闭通知提醒' : '开启通知提醒'"
          :title="store.notifyEnabled ? '关闭通知提醒（当前已开启）' : '开启通知提醒（好友请求/邀请时桌面弹窗）'"
          @click="onToggleNotify"
        />
        <UiButton variant="ghost" icon="pi-refresh" aria-label="刷新" title="刷新" :loading="refreshing" @click="refresh" />
        <UiButton variant="ghost" icon="pi-sign-out" aria-label="登出" title="登出（清除令牌）" @click="doLogout" />
        <UiButton variant="ghost" icon="pi-users" class="hdr-rb-btn" aria-label="好友列表" title="好友列表" @click="store.friendsOpen = true" />
      </div>
    </header>

    <div class="app-body">
      <nav class="nav-rail" :class="{ collapsed: railCollapsed }" aria-label="主导航">
        <div v-for="gr in NAV_GROUPS" :key="gr.id" class="nav-group">
          <div class="nav-group-label">{{ gr.g }}</div>
          <button
            v-for="item in gr.items"
            :key="item.view"
            type="button"
            class="nav-item"
            :class="{ active: store.view === item.view }"
            :aria-current="store.view === item.view ? 'page' : undefined"
            :title="railCollapsed ? item.label : undefined"
            :aria-label="railCollapsed ? item.label : undefined"
            @click="setView(item.view)"
          >
            <span class="ni-ico"><i :class="item.ico" aria-hidden="true"></i></span>
            <span class="nav-label">{{ item.label }}</span>
            <span v-if="badgeOf(item.view)" class="nav-badge" :class="'is-' + badgeOf(item.view).tone" :title="badgeOf(item.view).title">{{ badgeOf(item.view).text }}</span>
          </button>
        </div>
      </nav>

      <main id="main-content" ref="mainViewportRef" class="main-viewport" tabindex="-1" @scroll.passive="onViewportScroll">
        <div class="main-container">
          <UiStatePanel v-if="renderErr" state="error" title="这个页面渲染出错了" :description="renderErr">
            <template #actions>
              <UiButton variant="primary" icon="pi-refresh" @click="renderErr = ''">重试</UiButton>
              <UiButton variant="outline" icon="pi-sync" @click="reloadPage()">刷新页面</UiButton>
              <UiButton variant="outline" icon="pi-trash" title="清掉筛选/历史等本地数据后重新加载（不影响服务器数据）" @click="clearLocalAndReload()">清除本地缓存</UiButton>
            </template>
          </UiStatePanel>
          <template v-else>
            <div v-if="store.loadError" class="load-error-banner" role="alert">
              <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
              <span>加载失败：{{ store.loadError }}</span>
              <UiButton variant="outline" icon="pi-refresh" :loading="store.feedLoading" @click="load()">重试</UiButton>
            </div>
            <KeepAlive :max="8">
              <component :is="activeViewComponent" :key="store.view" v-bind="activeViewProps" />
            </KeepAlive>
          </template>
        </div>
      </main>

      <aside v-if="showDesktopRightBar" class="right-rail" aria-label="好友侧栏">
        <RightBar />
      </aside>
    </div>

    <UiButton v-if="showTop" class="to-top" variant="secondary" icon="pi-arrow-up" ariaLabel="回到顶部" title="回到顶部" @click="scrollTopSmooth" />

    <footer class="app-footer">
      <span class="footer-item"><i class="f-dot" :class="authOk ? 'ok' : 'warn'"></i>AUTH <b>{{ store.authStatus }}</b></span>
      <span class="footer-item"><i class="f-dot" :class="wsOk ? 'ok' : 'warn'"></i>WS <b>{{ store.wsStatus }}</b></span>
      <span class="footer-item"><i class="f-dot" :class="sseOk ? 'ok' : 'warn'"></i>实时流 <b>{{ sseText }}</b></span>
      <span class="footer-item"><i class="f-dot ok"></i>DB <b>{{ store.dbStatus }}</b></span>
      <span class="footer-item" title="服务运行时长"><i class="pi pi-clock" aria-hidden="true"></i>运行 <b>{{ uptimeText }}</b></span>
      <span
        v-if="safeMode"
        class="footer-item safe-badge"
        title="安全模式已启用：破坏性操作（删除/移除/退出等）被拦截"
        aria-label="安全模式说明"
        v-clickable="showSafeModeInfo"
      ><i class="pi pi-lock" aria-hidden="true"></i>安全模式</span>
      <span class="footer-brand footer-end">24 小时常驻服务</span>
    </footer>

    <nav class="mobile-tabbar" aria-label="底部导航">
      <button
        v-for="m in mobileTabs"
        :key="m.view"
        type="button"
        class="mtab"
        :class="{ active: store.view === m.view }"
        :aria-current="store.view === m.view ? 'page' : undefined"
        @click="setView(m.view)"
      >
        <i :class="m.ico" aria-hidden="true"></i>
        <span>{{ m.label }}<span v-if="badgeOf(m.view) && m.view === 'notifications'" class="nav-badge is-alert" :title="badgeOf(m.view).title">{{ badgeOf(m.view).text }}</span></span>
      </button>
      <button type="button" class="mtab" :class="{ active: moreActive }" @click="store.navOpen = true">
        <i class="pi pi-th-large" aria-hidden="true"></i>
        <span>更多<span v-if="store.annHasNew" class="nav-badge is-alert" title="有新公告">新</span></span>
      </button>
    </nav>

    <Drawer v-model:visible="store.navOpen" position="left" header="导航">
      <div class="drawer-nav">
        <div v-for="gr in NAV_GROUPS" :key="gr.id" class="nav-group">
          <div class="nav-group-label drawer-group">{{ gr.g }}</div>
          <button
            v-for="item in gr.items"
            :key="item.view"
            type="button"
            class="nav-item"
            :class="{ active: store.view === item.view }"
            :aria-current="store.view === item.view ? 'page' : undefined"
            @click="setView(item.view)"
          >
            <span class="ni-ico"><i :class="item.ico" aria-hidden="true"></i></span>
            <span class="nav-label">{{ item.label }}</span>
            <span v-if="badgeOf(item.view)" class="nav-badge" :class="'is-' + badgeOf(item.view).tone" :title="badgeOf(item.view).title">{{ badgeOf(item.view).text }}</span>
          </button>
        </div>
      </div>
    </Drawer>

    <Drawer
      v-model:visible="store.friendsOpen"
      position="right"
      class="friends-drawer"
      :style="{ width: 'min(380px, 92vw)' }"
      :dismissable-mask="true"
    >
      <RightBar v-if="store.friendsOpen" />
    </Drawer>

    <QuickSearch />
    <UserDialog />
    <WorldDialog />
    <GroupDialog />
    <InstanceDialog />
    <AvatarDialog />

    <Dialog v-model:visible="previewOpen" header="图片预览" :style="{ width: 'min(720px, 92vw)' }" :dismissable-mask="true">
      <img v-if="store.previewUrl" :src="store.previewUrl" class="preview-img" alt="预览" />
    </Dialog>

    <Toast position="bottom-center" />
    <ConfirmDialog />
  </div>
</template>

<style scoped>
.auth-probe { min-height: 100dvh; display: flex; align-items: center; justify-content: center; gap: 8px; color: var(--text-dim); font-size: 13px; }

/* Header */
.brand-mark {
  width: 26px;
  height: 26px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--accent) 16%, var(--surface-2));
  border: 1px solid color-mix(in srgb, var(--accent) 34%, var(--border));
  color: var(--accent);
  font-size: 13px;
}
.crumb { display: inline-flex; align-items: center; gap: 6px; min-width: 0; color: var(--text-dim); font-size: 12px; white-space: nowrap; }
.crumb-sep { color: var(--border-strong); font-size: 11px; }
.crumb-view { color: var(--text); font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
.hdr-telemetry { display: flex; align-items: center; gap: 6px; }
.app-header .hdr-search { gap: 8px; }
.hdr-kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  color: var(--text-dim);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-xs);
  padding: 2px 5px;
  line-height: 1;
}
.app-header .hdr-rb-btn { display: none; }

/* Navigation */
.nav-group { display: flex; flex-direction: column; gap: 2px; }
.nav-group + .nav-group { margin-top: 10px; }
.nav-group-label { margin: 4px 10px 4px; font-size: 10px; font-weight: 700; color: var(--text-dim); letter-spacing: 0.08em; opacity: 0.85; }
.nav-rail.collapsed .nav-group + .nav-group { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--border-soft); }
.nav-badge.is-neutral { background: var(--surface-3); color: var(--text); border: 1px solid var(--border-strong); }
.nav-badge.is-alert { background: var(--danger); color: var(--on-accent); }
.mtab .nav-badge { margin-left: 4px; }
.drawer-nav { display: flex; flex-direction: column; }
.drawer-group { margin-left: 8px; }
:deep(.friends-drawer .p-drawer-content) { padding: 0; overflow: hidden; }

/* Main area */
.load-error-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-left: 3px solid var(--danger);
  border-radius: var(--r-sm);
  background: var(--surface-2);
  color: var(--text);
  font-size: 13px;
}
.load-error-banner i { color: var(--danger); }
.load-error-banner span { flex: 1; min-width: 0; }
.app-shell .to-top {
  position: fixed;
  right: calc(var(--rightbar-w) + 20px);
  bottom: 44px;
  z-index: 50;
  width: 38px;
  height: 38px;
  min-height: 38px;
  max-height: none;
  padding: 0;
  border-radius: 50%;
  box-shadow: 0 4px 14px var(--shadow-soft);
}
.preview-img { display: block; width: 100%; border-radius: var(--r-sm); }

/* Footer */
.footer-item .pi { font-size: 11px; }
.footer-end { margin-left: auto; }
.safe-badge { color: var(--warn); cursor: pointer; }

@media (max-width: 1280px) {
  .app-header .hdr-rb-btn { display: inline-flex; }
  .app-shell .to-top { right: 20px; }
}
@media (max-width: 1100px) {
  .hdr-telemetry { display: none; }
}
@media (max-width: 860px) {
  .crumb, .hdr-search-text, .hdr-kbd { display: none; }
  .app-shell .to-top { right: 12px; bottom: calc(92px + env(safe-area-inset-bottom, 0px)); width: 44px; height: 44px; min-height: 44px; max-height: none; }
}
@media (max-width: 520px) {
  .app-header .brand { display: none; }
}
</style>
