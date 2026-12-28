<script setup>
import { ref, computed, watch, onMounted, onActivated, onUnmounted, onDeactivated } from 'vue';
import {
  store, setView, openUser, openWorld, openInstance, openPreview, loadMoreFeed, copyText, openGroup,
  resetFeed, load, loadTracked, cancelFeedLoad,
} from '../store.js';
import {
  time, date, dateTime, parseTs, locLabel, specialLocationLabel, prevLocationLabel, parseLoc, isPrivateInstance,
  statusLabels, trustColor, instanceLabel,
} from '../utils.js';
import { post } from '../api.js';
import { toast } from '../toast.js';
import { statusColor } from '../composables/useFriendGroups.js';
import {
  typeOf, isNotiUpdate, TYPE_LABELS, TYPE_ICONS, TYPE_SEVERITIES,
} from '../constants/event-types.js';
import { daySepLabel } from '../utils/feed-day-label.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';
import UiFactList from '../components/ui/UiFactList.vue';

const datePop = ref(null);
const mobileFilterOpen = ref(false);
const loadErr = ref('');
const expanded = ref(null);

function rowId(x) {
  return x.eventId || (x.type + '|' + x.userId + '|' + x.createdAt);
}

// Detail expansion works identically on both desktop timeline rows and mobile cards.
function toggleRow(x) {
  const id = rowId(x);
  expanded.value = expanded.value === id ? null : id;
}

function sourceLabel(s) {
  if (s === 'websocket') return 'WebSocket';
  if (s === 'poll') return '轮询';
  if (s === 'api') return 'API';
  return s || '—';
}

function hideImg(e) {
  const el = e && e.target;
  if (!el) return;
  el.style.display = 'none';
  const pill = typeof el.closest === 'function' ? el.closest('.fv-world-pill') : null;
  if (pill) pill.classList.add('has-no-thumb');
}

function worldThumbSrc(u) {
  const s = String(u || '');
  if (!s) return '';
  if (!s.startsWith('/api/dashboard/image-proxy?')) return s;
  return s.includes('fallback=') ? s : `${s}&fallback=404`;
}

// Location helpers preserving VRChat private-instance & 404 rules
function prevLabelOf(e) { return prevLocationLabel(e.previousLocation, e.previousWorldName); }
function curIsWorld(e) { return String(e.worldId || '').startsWith('wrld_'); }
function destPrivate(e) { return isPrivateInstance(e.location); }
function prevPrivate(e) { return isPrivateInstance(e.previousLocation); }
function prevInstLabel(e) {
  const p = parseLoc(e.previousLocation || '');
  if (!p || !p.type) return '';
  return [instanceLabel(p.type), p.region ? p.region.toUpperCase() : '', p.instanceId || ''].filter(Boolean).join(' · ');
}
function destInstLabel(e) {
  if (!(e.instanceType || e.region || e.instanceId)) return '';
  return instanceLabel(e.instanceType) + (e.region ? ' · ' + e.region.toUpperCase() : '') + (e.instanceId ? ' · ' + e.instanceId : '');
}

/* All 12 Event Type filter options */
const filterOptions = [
  { value: 'all', label: '所有' },
  { value: 'location', label: '位置变动' },
  { value: 'online', label: '上线' },
  { value: 'offline', label: '下线' },
  { value: 'status', label: '状态变动' },
  { value: 'avatar', label: '模型变动' },
  { value: 'bio', label: '简介变更' },
  { value: 'trustLevel', label: '等级变动' },
  { value: 'boop', label: '戳一戳' },
  { value: 'twitchDrop', label: 'Twitch 掉宝' },
  { value: 'hypeTrain', label: 'HypeTrain 奖励' },
  { value: 'instanceAnnouncement', label: '实例公告' },
];
const typeChipOptions = filterOptions.map((o) => ({
  value: o.value,
  label: o.value === 'all' ? o.label : (TYPE_LABELS[o.value] || o.label),
  icon: o.value === 'all' ? 'pi-list' : (TYPE_ICONS[o.value] || ''),
}));
function setTypeFilter(v) { store.feedFilter = Array.isArray(v) ? v : []; }

const TONE_OF = { success: 'success', info: 'info', warn: 'warn', danger: 'danger', secondary: 'neutral' };
function toneOf(x) { return TONE_OF[TYPE_SEVERITIES[typeOf(x)]] || 'neutral'; }

/* Date range filter */
const dateRange = ref(null);
const evMinDate = computed(() => (store.eventsRange && store.eventsRange.min) ? new Date(store.eventsRange.min) : null);
const dateLabel = computed(() => {
  if (!store.feedDateFrom && !store.feedDateTo) return '全部时间';
  const fmt = (iso) => (iso ? iso.slice(5, 10).replace('-', '/') : '');
  if (store.feedDateFrom && store.feedDateTo) return `${fmt(store.feedDateFrom)} - ${fmt(store.feedDateTo)}`;
  return store.feedDateFrom ? `${fmt(store.feedDateFrom)} 起` : `至 ${fmt(store.feedDateTo)}`;
});
const hasDateFilter = computed(() => !!(store.feedDateFrom || store.feedDateTo));
const hasAnyFilter = computed(() =>
  store.feedFilter.length > 0
  || hasDateFilter.value
  || store.feedOnlyFav
  || store.feedOnlyWatch
  || store.feedOnlyMe
  || !!store.feedOnlyWorld
  || !!store.feedOnlyUser
  || store.feedOnlyTracked,
);

const activeFilterCount = computed(() => {
  let cnt = store.feedFilter.length;
  if (hasDateFilter.value) cnt += 1;
  if (store.feedOnlyFav) cnt += 1;
  if (store.feedOnlyWatch) cnt += 1;
  if (store.feedOnlyMe) cnt += 1;
  if (store.feedOnlyTracked) cnt += 1;
  if (store.feedOnlyUser) cnt += 1;
  if (store.feedOnlyWorld) cnt += 1;
  return cnt;
});

function clearAllFilters() {
  store.feedFilter = [];
  store.feedDateFrom = '';
  store.feedDateTo = '';
  store.feedOnlyFav = false;
  store.feedOnlyWatch = false;
  store.feedOnlyMe = false;
  store.feedOnlyWorld = '';
  store.feedOnlyUser = '';
  store.feedOnlyTracked = false;
  dateRange.value = null;
  setView(store.view);
}

const canApplyRange = computed(() => Array.isArray(dateRange.value) && dateRange.value.length === 2 && !!dateRange.value[0] && !!dateRange.value[1]);

function loadFeedRange() {
  const r = dateRange.value;
  if (r && r[0]) {
    const d0 = new Date(r[0]);
    store.feedDateFrom = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).toISOString();
  } else {
    store.feedDateFrom = '';
  }
  if (r && r[1]) {
    const d1 = new Date(r[1]);
    store.feedDateTo = new Date(d1.getFullYear(), d1.getMonth(), d1.getDate(), 23, 59, 59, 999).toISOString();
  } else {
    store.feedDateTo = '';
  }
  if (datePop.value) datePop.value.hide();
}
function clearFeedRange() {
  dateRange.value = null;
  store.feedDateFrom = '';
  store.feedDateTo = '';
  if (datePop.value) datePop.value.hide();
}
function applyPreset(days, closePopover = true) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  dateRange.value = [start, now];
  loadFeedRange();
  if (!closePopover && datePop.value) {
    // loadFeedRange hides datePop if open; harmless here
  }
}
function toggleDatePop(e) {
  if (datePop.value) datePop.value.toggle(e);
}
function finishMobileFilter() {
  if (canApplyRange.value) loadFeedRange();
  mobileFilterOpen.value = false;
}

function statusText(s) {
  return statusLabels[s] || s || '';
}

/* Scope toggles */
function toggleFav() { store.feedOnlyFav = !store.feedOnlyFav; }
function toggleWatchFilter() { store.feedOnlyWatch = !store.feedOnlyWatch; }
function toggleMeFilter() { store.feedOnlyMe = !store.feedOnlyMe; }
function toggleTrackedFilter() {
  store.feedOnlyTracked = !store.feedOnlyTracked;
  if (store.feedOnlyTracked) loadTracked();
}

/* Mobile 1-line quick strip helpers */
const isQuickAll = computed(() =>
  store.feedFilter.length === 0
  && !store.feedOnlyFav
  && !store.feedOnlyWatch
  && !store.feedOnlyTracked
  && !store.feedOnlyMe,
);
const isQuickPresence = computed(() =>
  store.feedFilter.includes('online') || store.feedFilter.includes('offline'),
);

function resetQuickStrip() {
  store.feedFilter = [];
  store.feedOnlyFav = false;
  store.feedOnlyWatch = false;
  store.feedOnlyTracked = false;
  store.feedOnlyMe = false;
}

function toggleQuickType(t) {
  const cur = Array.isArray(store.feedFilter) ? [...store.feedFilter] : [];
  const idx = cur.indexOf(t);
  if (idx >= 0) cur.splice(idx, 1);
  else cur.push(t);
  store.feedFilter = cur;
}

function toggleQuickPresence() {
  const cur = Array.isArray(store.feedFilter) ? store.feedFilter : [];
  if (isQuickPresence.value) {
    store.feedFilter = cur.filter((t) => t !== 'online' && t !== 'offline');
  } else {
    const next = new Set(cur);
    next.add('online');
    next.add('offline');
    store.feedFilter = [...next];
  }
}

const QUICK_TYPES = new Set(['location', 'avatar', 'online', 'offline']);
const extraTypes = computed(() => (store.feedFilter || []).filter((t) => !QUICK_TYPES.has(t)));
const hasExtraMobileChips = computed(() =>
  hasDateFilter.value
  || !!store.feedOnlyUser
  || !!store.feedOnlyWorld
  || extraTypes.value.length > 0,
);
function removeExtraType(t) {
  store.feedFilter = (store.feedFilter || []).filter((x) => x !== t);
}

/* Track non-friend action */
const trackingId = ref('');
function canTrack(x) {
  if (!x.userId) return false;
  if ((store.friends || []).some((f) => f.userId === x.userId)) return false;
  return !store.trackedIds.has(x.userId);
}
async function trackUser(x) {
  if (!x.userId || trackingId.value) return;
  trackingId.value = x.userId;
  try {
    const r = await post('/api/dashboard/tracked', { userId: x.userId, displayName: x.displayName || x.senderUsername || '' });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    store.trackedIds = new Set([...store.trackedIds, x.userId]);
    toast('已添加追踪「' + (x.displayName || x.userId) + '」，正在拉取资料…', 'success');
  } catch (e) {
    toast('追踪失败：' + (e.message || e), 'error');
  } finally {
    trackingId.value = '';
  }
}

function filterByUser(x) {
  if (!x.userId) return;
  store.feedOnlyUser = x.userId;
  store.feedOnlyMe = false;
  expanded.value = null;
}
function filterByWorld(x) {
  if (x.worldId && !destPrivate(x)) store.feedOnlyWorld = x.worldId;
  else if (x.previousWorldId && !prevPrivate(x)) store.feedOnlyWorld = x.previousWorldId;
}
function worldNameOf() {
  const wid = store.feedOnlyWorld;
  if (!wid) return '';
  const hit = rows.value.find((x) => (x.worldId === wid && !destPrivate(x)) || (x.previousWorldId === wid && !prevPrivate(x)));
  if (!hit) return '';
  return (hit.worldId === wid && !destPrivate(hit)) ? (hit.worldName || '') : (hit.previousWorldName || '');
}
function clearWorldFilter() { store.feedOnlyWorld = ''; }
function clearUserFilter() { store.feedOnlyUser = ''; }

function isFav(x) {
  return store.favFriendIds && store.favFriendIds.has(x.userId);
}
function nameFor(x) {
  return store.nicknameMap[x.userId] || x.displayName || '?';
}

function isNoti(x) {
  return x.type === 'notification' || x.type === 'notification-v2'
    || x.type === 'notification-v2-update' || x.type === 'notification-update';
}
function playerNameOf(x) {
  if (!isNoti(x)) return nameFor(x);
  if (x.senderUsername) return x.senderUsername;
  if (typeOf(x) === 'group') return x.notiGroupName || x.notiTitle || '群组通知';
  if (typeOf(x) === 'notificationUpdate') return '系统';
  return x.notiGroupName || '通知';
}
function playerAvatarOf(x) {
  if (!isNoti(x)) return x.userIcon || x.avatarUrl || '';
  if (typeOf(x) === 'group') return x.notiImageUrl || '';
  if (x.senderUserId) {
    const f = store.friends.find((fr) => fr.userId === x.senderUserId);
    if (f) return f.userIcon || f.avatarUrl || '';
  }
  return x.userIcon || x.avatarUrl || '';
}
function playerOpen(x) {
  if (isNoti(x)) {
    if (typeOf(x) === 'group' && x.notiGroupId) return openGroup(x.notiGroupId);
    if (x.senderUserId) return openUser({ userId: x.senderUserId, displayName: x.senderUsername || x.displayName || x.senderUserId, avatarUrl: x.avatarUrl || '' });
  }
  return openUser({ userId: x.userId, displayName: x.displayName || x.userId, avatarUrl: x.avatarUrl || '' });
}

const rows = computed(() => {
  let list = Array.isArray(store.feedEvents) ? store.feedEvents : [];
  if (store.feedFilter.length) {
    list = list.filter((x) => store.feedFilter.some((t) => t === typeOf(x)));
  }
  if (store.feedDateFrom || store.feedDateTo) {
    const fromT = store.feedDateFrom ? parseTs(store.feedDateFrom).getTime() : 0;
    const toT = store.feedDateTo ? parseTs(store.feedDateTo).getTime() : Infinity;
    list = list.filter((x) => {
      const t = parseTs(x.createdAt).getTime();
      return t >= fromT && t <= toT;
    });
  }
  if (store.feedOnlyFav) list = list.filter((x) => isFav(x));
  if (store.feedOnlyWatch) list = list.filter((x) => store.watchlistIds.has(x.userId));
  if (store.feedOnlyMe) list = list.filter((x) => store.me && x.userId === store.me.userId);
  if (store.feedOnlyUser) list = list.filter((x) => x.userId === store.feedOnlyUser);
  if (store.feedOnlyTracked) list = list.filter((x) => store.trackedIds.has(x.userId));
  if (store.feedOnlyWorld) list = list.filter((x) => x.worldId === store.feedOnlyWorld || x.previousWorldId === store.feedOnlyWorld);
  const q = store.feedSearch.trim().toLowerCase();
  if (q) {
    list = list.filter((x) =>
      (x.displayName || '').toLowerCase().includes(q)
      || (store.nicknameMap[x.userId] || '').toLowerCase().includes(q)
      || (x.senderUserId && (store.nicknameMap[x.senderUserId] || '').toLowerCase().includes(q))
      || (x.senderUsername || '').toLowerCase().includes(q)
      || (!destPrivate(x) && (x.worldName || '').toLowerCase().includes(q))
      || (x.summary || '').toLowerCase().includes(q)
      || (x.statusDescription || '').toLowerCase().includes(q)
      || (x.avatarName || '').toLowerCase().includes(q)
      || (x.notiMessage || '').toLowerCase().includes(q)
      || (x.notiGroupName || '').toLowerCase().includes(q),
    );
  }
  return list;
});

const filteredCountLabel = computed(() => {
  const loaded = store.feedEvents.length;
  const total = store.feedTotal;
  if (rows.value.length === loaded) return `${loaded} / ${total}`;
  return `${rows.value.length} / ${loaded} / ${total}`;
});

const feedRows = computed(() => {
  const out = [];
  let lastDay = '';
  const nowMs = store.dayClock;
  for (const x of rows.value) {
    const d = daySepLabel(x.createdAt, nowMs);
    if (d !== lastDay) { out.push({ __sep: d }); lastDay = d; }
    out.push(x);
  }
  return out;
});

/* Build structured facts for expanded detail panel */
function buildFactItems(x) {
  const items = [
    { label: '完整时间', value: dateTime(x.createdAt) || `${date(x.createdAt)} ${time(x.createdAt)}` },
    { label: '来源', value: sourceLabel(x.source) },
    { label: '事件 ID', value: String(x.eventId || rowId(x)), mono: true, copyable: true },
  ];
  if (destPrivate(x)) {
    items.push({ label: '世界', value: '私人房间' });
  } else if (x.worldId) {
    items.push({
      label: '世界',
      value: x.worldId,
      linkText: x.worldName || x.worldId,
      copyable: true,
      action: 'world',
      worldId: x.worldId,
    });
  }
  if (x.location && !['offline', 'offline:offline', 'traveling'].includes(x.location)) {
    items.push({
      label: '实例',
      value: isPrivateInstance(x.location) ? '私人房间' : (locLabel(x.location) || x.location),
      mono: !isPrivateInstance(x.location),
      copyable: !isPrivateInstance(x.location),
    });
  }
  if (x.avatarName || x.avatarId) {
    items.push({
      label: '模型',
      value: x.avatarId || x.avatarName,
      linkText: x.avatarName || '未知模型',
      copyable: Boolean(x.avatarId),
      mono: Boolean(x.avatarId),
    });
  }
  if (x.reconcile) {
    items.push({
      label: '下线判定',
      value: '断线窗口对账' + (x.offlineWindowStart ? `（${time(x.offlineWindowStart)} ~ ${time(x.reconcileDetectedAt)}）` : ''),
    });
  }
  if (x.reconcile && x.lastSeenAt) {
    items.push({ label: '最后在线', value: time(x.lastSeenAt) });
  }
  if (x.type === 'unknown' && x.unknownContent) {
    items.push({ label: '事件内容', value: x.unknownContent, mono: true, copyable: true });
  }
  if (x.updateType === 'displayName') {
    items.push({ label: '改名', value: `${x.previousDisplayName || '?'} → ${x.displayName}` });
  }
  if (x.updateType === 'pronouns') {
    items.push({ label: '代词', value: `${x.previousPronouns || '(空)'} → ${x.pronouns || '(空)'}` });
  }
  if (x.previousStatus && x.previousStatus !== x.status) {
    items.push({
      label: '状态变更',
      value: `${x.previousStatusDescription || statusText(x.previousStatus)} → ${x.statusDescription || statusText(x.status)}`,
    });
  } else if (x.status) {
    items.push({ label: '当前状态', value: x.statusDescription || statusText(x.status) });
  }
  if (isNoti(x) && x.senderUsername) {
    items.push({ label: '发送者', value: x.senderUsername });
  }
  if (x.summary && !['location', 'status'].includes(typeOf(x))) {
    items.push({ label: '摘要', value: x.summary });
  }
  if (typeOf(x) === 'groupRoleUpdated' && (x.roleName || (x.rolePermissions && x.rolePermissions.length))) {
    items.push({
      label: '角色权限',
      value: [x.roleName, (x.rolePermissions || []).join(' / ')].filter(Boolean).join(' · '),
    });
  }
  return items;
}

function onFactClick(item) {
  if (item && item.action === 'world' && item.worldId) {
    openWorld(item.worldId);
  }
}

function copyEventTargetId(x) {
  const id = (!destPrivate(x) && x.worldId) || x.avatarId || x.userId || String(x.eventId || '');
  copyText(id, '已复制 ID');
}

/* Auto loading & scan cap */
const FEED_TARGET = 50;
const isMobileDev = () => (typeof window !== 'undefined' && window.innerWidth < 900);
const feedHardCap = computed(() => (isMobileDev() ? 120 : 200));

const activeFilters = computed(() => {
  const out = [];
  if (store.feedFilter.length) out.push(store.feedFilter.map((t) => TYPE_LABELS[t] || t).join('/'));
  if (store.feedSearch.trim()) out.push('搜索「' + store.feedSearch.trim() + '」');
  if (store.feedDateFrom || store.feedDateTo) {
    const f = store.feedDateFrom || '最早';
    const t = store.feedDateTo || '最新';
    out.push('日期 ' + f + ' ~ ' + t);
  }
  if (store.feedOnlyFav) out.push('仅星标');
  if (store.feedOnlyWorld) out.push('指定世界');
  return out;
});

function hasFilter() {
  return !!(store.feedFilter.length || store.feedSearch || store.feedDateFrom || store.feedDateTo || store.feedOnlyFav || store.feedOnlyWatch || store.feedOnlyMe || store.feedOnlyUser || store.feedOnlyTracked || store.feedOnlyWorld);
}
function fillFeed() {
  if (store.feedLoading || store.feedLoadingMore || !store.feedHasMore) return;
  if (hasFilter()) {
    if (rows.value.length >= FEED_TARGET) return;
    if (store.feedEvents.length >= feedHardCap.value) return;
    loadMoreFeed({ target: FEED_TARGET, countMatch: () => rows.value.length });
  } else {
    if (store.feedEvents.length >= feedHardCap.value) return;
    loadMoreFeed();
  }
}
function loadFeedMore() {
  if (store.feedLoading || store.feedLoadingMore) return;
  loadMoreFeed();
}
function continueScanMore() {
  if (store.feedLoading || store.feedLoadingMore) return;
  loadMoreFeed({ target: rows.value.length + 25, countMatch: () => rows.value.length, manual: true });
}

async function refresh() {
  loadErr.value = '';
  try {
    if (hasFilter()) {
      await resetFeed();
      fillFeed();
    } else {
      await load(true);
    }
  } catch (e) {
    loadErr.value = String(e?.message || e);
  }
}

const errText = computed(() => loadErr.value || (store.feedEvents.length ? '' : (store.loadError || '')));

watch(rows, () => { if (hasFilter()) fillFeed(); });

let filterTimer = null;
watch(
  () => [
    store.feedFilter, store.feedSearch, store.feedDateFrom, store.feedDateTo,
    store.feedOnlyFav, store.feedOnlyWatch, store.feedOnlyMe, store.feedOnlyUser,
    store.feedOnlyTracked, store.feedOnlyWorld,
  ],
  () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => {
      filterTimer = null;
      setView(store.view);
      resetFeed().then(() => fillFeed());
    }, 300);
  },
);

let observer = null;
let onScroll = null;
let deactivated = false;
function attachListeners() {
  const el = document.getElementById('feed-sentinel');
  const rootEl = document.querySelector('.main-viewport');
  if (!observer && el && rootEl && 'IntersectionObserver' in window) {
    observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) fillFeed();
    }, { root: rootEl, rootMargin: '200px' });
    observer.observe(el);
  }
  if (!onScroll && rootEl) {
    let scrollRaf = 0;
    let lastFill = 0;
    onScroll = () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        const now = Date.now();
        if (now - lastFill < 200) return;
        if (rootEl.scrollTop + rootEl.clientHeight >= rootEl.scrollHeight - 240) {
          lastFill = now;
          fillFeed();
        }
      });
    };
    rootEl.addEventListener('scroll', onScroll, { passive: true });
  }
}
function detachListeners() {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  const rootEl = document.querySelector('.main-viewport');
  if (rootEl && onScroll) rootEl.removeEventListener('scroll', onScroll);
  onScroll = null;
}
onMounted(() => {
  attachListeners();
});

onActivated(() => {
  attachListeners();
  if (deactivated) {
    deactivated = false;
    if (!store.feedEvents.length && !store.feedLoading) {
      if (hasFilter()) resetFeed().then(() => fillFeed());
      else load(true);
    } else {
      fillFeed();
    }
  }
});

onDeactivated(() => {
  deactivated = true;
  if (filterTimer) {
    clearTimeout(filterTimer);
    filterTimer = null;
  }
  detachListeners();
  cancelFeedLoad();
  mobileFilterOpen.value = false;
});

onUnmounted(() => {
  if (filterTimer) clearTimeout(filterTimer);
  detachListeners();
  cancelFeedLoad();
});
</script>

<template>
  <div class="ui-page fv-page" data-view-ready="feed">
    <!-- Desktop Date Range Popover -->
    <Popover ref="datePop">
      <div class="fv-date-cal">
        <div class="fv-date-presets">
          <UiButton size="xs" icon="pi-calendar" @click="applyPreset(1)">今天</UiButton>
          <UiButton size="xs" icon="pi-calendar" @click="applyPreset(7)">近 7 天</UiButton>
          <UiButton size="xs" icon="pi-calendar" @click="applyPreset(30)">近 30 天</UiButton>
        </div>
        <Calendar
          v-model="dateRange"
          selectionMode="range"
          :numberOfMonths="store.isMobile ? 1 : 2"
          :minDate="evMinDate"
          :maxDate="new Date()"
          inline
        />
        <div class="fv-dc-actions">
          <UiButton v-if="hasDateFilter" size="xs" @click="clearFeedRange">清除</UiButton>
          <UiButton size="xs" variant="primary" :disabled="!canApplyRange" @click="loadFeedRange">应用</UiButton>
        </div>
      </div>
    </Popover>

    <!-- Desktop Header & Tidy Toolbar (> 860px) -->
    <div class="fv-desktop-only">
      <UiPageHeader
        title="实时动态"
        icon="pi-bolt"
        :badge="filteredCountLabel"
        :loading="store.feedLoading"
        subtitle="好友上下线、房间切换、状态与模型变更实时流"
      >
        <template #actions>
          <UiButton
            :icon="hasDateFilter ? 'pi-calendar-times' : 'pi-calendar'"
            :active="hasDateFilter"
            :aria-label="'日期筛选：' + dateLabel"
            title="日期筛选"
            @click="toggleDatePop($event)"
          >{{ dateLabel }}</UiButton>
          <UiButton icon="pi-refresh" :loading="store.feedLoading" title="刷新动态" @click="refresh">刷新</UiButton>
        </template>
        <template #toolbar>
          <div class="ui-toolbar-row">
            <UiSearchInput v-model="store.feedSearch" placeholder="搜索玩家 / 世界 / 摘要…" aria-label="搜索动态" class="fv-search" />
            <div class="fv-scope-group" role="group" aria-label="范围筛选">
              <UiButton :icon="store.feedOnlyFav ? 'pi-star-fill' : 'pi-star'" :active="store.feedOnlyFav" title="仅显示星标好友" @click="toggleFav">星标</UiButton>
              <UiButton :icon="store.feedOnlyWatch ? 'pi-eye' : 'pi-eye-slash'" :active="store.feedOnlyWatch" title="仅显示关注名单" @click="toggleWatchFilter">关注</UiButton>
              <UiButton :icon="store.feedOnlyMe ? 'pi-verified' : 'pi-user'" :active="store.feedOnlyMe" title="仅显示我的事件" @click="toggleMeFilter">我的</UiButton>
              <UiButton icon="pi-users" :active="store.feedOnlyTracked" title="仅显示追踪非好友的事件" @click="toggleTrackedFilter">追踪</UiButton>
            </div>
            <UiButton v-if="store.feedOnlyWorld" icon="pi-globe" active title="清除只看此世界筛选" @click="clearWorldFilter">
              只看此世界{{ worldNameOf() ? '：' + worldNameOf().slice(0, 16) : '' }}
            </UiButton>
            <UiButton v-if="store.feedOnlyUser" icon="pi-filter" active title="清除只看此人筛选" @click="clearUserFilter">
              此人 {{ store.feedOnlyUser.slice(0, 8) }}…
            </UiButton>
            <UiButton v-if="hasAnyFilter" icon="pi-filter-slash" title="清除全部筛选" @click="clearAllFilters">清除全部</UiButton>
          </div>
          <div class="ui-toolbar-row">
            <UiChipGroup
              :model-value="store.feedFilter"
              :options="typeChipOptions"
              multiple
              aria-label="事件类型筛选"
              @update:model-value="setTypeFilter"
            />
          </div>
        </template>
      </UiPageHeader>
    </div>

    <!-- Mobile Compact Header + Quick Controls (<= 860px) -->
    <div class="fv-mobile-only">
      <header class="fv-mheader">
        <div class="fv-mheader__left">
          <i class="pi pi-bolt fv-mheader__ico" aria-hidden="true"></i>
          <h1 class="fv-mheader__title">动态</h1>
          <UiBadge tone="neutral" mono size="xs">{{ filteredCountLabel }}</UiBadge>
        </div>
        <div class="fv-mheader__actions">
          <UiButton
            size="sm"
            variant="ghost"
            icon="pi-refresh"
            :loading="store.feedLoading"
            title="刷新动态"
            aria-label="刷新动态"
            @click="refresh"
          />
          <UiButton
            size="sm"
            class="fv-mfilter-btn"
            :variant="activeFilterCount > 0 ? 'primary' : 'secondary'"
            icon="pi-sliders-h"
            aria-label="打开筛选面板"
            @click="mobileFilterOpen = true"
          >
            筛选<span v-if="activeFilterCount > 0" class="fv-mfilter-cnt t-num">{{ activeFilterCount }}</span>
          </UiButton>
        </div>
      </header>

      <div class="fv-msearch-row">
        <UiSearchInput v-model="store.feedSearch" placeholder="搜索玩家 / 世界 / 摘要…" aria-label="搜索动态" class="fv-msearch" />
      </div>

      <!-- 1-line horizontally scrollable quick toggle strip -->
      <div class="fv-quick-strip ui-scroll-x" role="group" aria-label="快捷筛选">
        <button type="button" class="fv-qchip" :class="{ 'is-active': isQuickAll }" :aria-pressed="isQuickAll" @click="resetQuickStrip">全部</button>
        <button type="button" class="fv-qchip" :class="{ 'is-active': store.feedFilter.includes('location') }" :aria-pressed="store.feedFilter.includes('location')" @click="toggleQuickType('location')">位置变动</button>
        <button type="button" class="fv-qchip" :class="{ 'is-active': store.feedFilter.includes('avatar') }" :aria-pressed="store.feedFilter.includes('avatar')" @click="toggleQuickType('avatar')">模型变动</button>
        <button type="button" class="fv-qchip" :class="{ 'is-active': isQuickPresence }" :aria-pressed="isQuickPresence" @click="toggleQuickPresence">上线/下线</button>
        <button type="button" class="fv-qchip" :class="{ 'is-active': store.feedOnlyFav }" :aria-pressed="store.feedOnlyFav" @click="toggleFav">星标</button>
        <button type="button" class="fv-qchip" :class="{ 'is-active': store.feedOnlyWatch }" :aria-pressed="store.feedOnlyWatch" @click="toggleWatchFilter">关注</button>
        <button type="button" class="fv-qchip" :class="{ 'is-active': store.feedOnlyTracked }" :aria-pressed="store.feedOnlyTracked" @click="toggleTrackedFilter">追踪</button>
        <button type="button" class="fv-qchip" :class="{ 'is-active': store.feedOnlyMe }" :aria-pressed="store.feedOnlyMe" @click="toggleMeFilter">我的</button>
      </div>

      <!-- Active extra-filter summary chips -->
      <div v-if="hasExtraMobileChips" class="fv-active-chips ui-scroll-x" aria-label="已启用高级筛选">
        <button v-if="hasDateFilter" type="button" class="fv-xchip" @click="clearFeedRange">
          <span>{{ dateLabel }}</span>
          <i class="pi pi-times" aria-hidden="true"></i>
        </button>
        <button v-if="store.feedOnlyUser" type="button" class="fv-xchip" @click="clearUserFilter">
          <span>只看此人</span>
          <i class="pi pi-times" aria-hidden="true"></i>
        </button>
        <button v-if="store.feedOnlyWorld" type="button" class="fv-xchip" @click="clearWorldFilter">
          <span>{{ worldNameOf() ? '世界：' + worldNameOf().slice(0, 12) : '只看此世界' }}</span>
          <i class="pi pi-times" aria-hidden="true"></i>
        </button>
        <button v-for="t in extraTypes" :key="t" type="button" class="fv-xchip" @click="removeExtraType(t)">
          <span>{{ TYPE_LABELS[t] || t }}</span>
          <i class="pi pi-times" aria-hidden="true"></i>
        </button>
        <button type="button" class="fv-xchip fv-xchip--clear" @click="clearAllFilters">清空筛选</button>
      </div>
    </div>

    <!-- Mobile Bottom Filter Drawer -->
    <Drawer
      v-model:visible="mobileFilterOpen"
      position="bottom"
      header="筛选动态"
      class="fv-filter-drawer"
      :style="{ height: 'auto', maxHeight: '86dvh' }"
    >
      <div class="fv-drawer-body">
        <section class="fv-drawer-sec">
          <h3 class="fv-drawer-sec__title">时间范围</h3>
          <div class="fv-drawer-presets">
            <UiButton size="xs" :active="!hasDateFilter" @click="clearFeedRange">不限</UiButton>
            <UiButton size="xs" icon="pi-calendar" @click="applyPreset(1)">今天</UiButton>
            <UiButton size="xs" icon="pi-calendar" @click="applyPreset(7)">近 7 天</UiButton>
            <UiButton size="xs" icon="pi-calendar" @click="applyPreset(30)">近 30 天</UiButton>
          </div>
          <Calendar
            v-model="dateRange"
            selectionMode="range"
            :numberOfMonths="1"
            :minDate="evMinDate"
            :maxDate="new Date()"
            inline
          />
        </section>

        <section class="fv-drawer-sec">
          <h3 class="fv-drawer-sec__title">对象范围</h3>
          <div class="fv-drawer-switches">
            <UiButton :icon="store.feedOnlyFav ? 'pi-star-fill' : 'pi-star'" :active="store.feedOnlyFav" @click="toggleFav">星标好友</UiButton>
            <UiButton :icon="store.feedOnlyWatch ? 'pi-eye' : 'pi-eye-slash'" :active="store.feedOnlyWatch" @click="toggleWatchFilter">关注名单</UiButton>
            <UiButton icon="pi-users" :active="store.feedOnlyTracked" @click="toggleTrackedFilter">追踪非好友</UiButton>
            <UiButton :icon="store.feedOnlyMe ? 'pi-verified' : 'pi-user'" :active="store.feedOnlyMe" @click="toggleMeFilter">仅看自己</UiButton>
          </div>
        </section>

        <section class="fv-drawer-sec">
          <h3 class="fv-drawer-sec__title">事件类型</h3>
          <div class="fv-drawer-types">
            <button
              v-for="opt in typeChipOptions"
              :key="opt.value"
              type="button"
              class="fv-qchip"
              :class="{ 'is-active': opt.value === 'all' ? !store.feedFilter.length : store.feedFilter.includes(opt.value) }"
              @click="opt.value === 'all' ? (store.feedFilter = []) : toggleQuickType(opt.value)"
            >
              <i v-if="opt.icon" class="pi" :class="opt.icon" aria-hidden="true"></i>
              <span>{{ opt.label }}</span>
            </button>
          </div>
        </section>
      </div>
      <template #footer>
        <div class="fv-drawer-footer">
          <UiButton block variant="secondary" @click="clearAllFilters">重置</UiButton>
          <UiButton block variant="primary" @click="finishMobileFilter">完成</UiButton>
        </div>
      </template>
    </Drawer>

    <!-- Loading / Error / Empty States -->
    <UiStatePanel v-if="store.feedLoading && !store.feedEvents.length" state="loading" title="正在加载动态…" />
    <UiStatePanel v-else-if="errText && !rows.length" state="error" :description="errText" @retry="refresh" />
    <UiStatePanel v-else-if="!rows.length" class="empty" state="empty" icon="pi-bolt" title="暂无动态">
      <p v-if="store.feedOnlyWatch" class="fv-empty-hint">暂无动态——关注名单为空或没有新动态，去资料弹窗点「关注」添加</p>
      <p v-else-if="store.feedOnlyMe" class="fv-empty-hint">暂无我的事件（位置/资料变化会出现在这里）</p>
      <p v-else-if="store.feedOnlyUser" class="fv-empty-hint">该用户暂无匹配事件，或调整筛选条件</p>
      <p v-else-if="store.feedOnlyTracked" class="fv-empty-hint">暂无追踪用户事件——去「非好友追踪」页添加追踪，或调整筛选</p>
      <p v-else-if="activeFilters.length" class="fv-empty-hint">当前筛选：{{ activeFilters.join(' · ') }}——试试放宽条件</p>
      <p v-else class="fv-empty-hint">等待好友活动（上线、位置、状态、模型变化）</p>
      <template v-if="hasAnyFilter || store.feedSearch" #actions>
        <UiButton size="xs" icon="pi-filter-slash" @click="clearAllFilters">清除筛选</UiButton>
      </template>
    </UiStatePanel>

    <!-- Timeline Stream (Responsive: Structured Desktop Stream & Mobile Activity Cards) -->
    <div v-else class="fv-stream">
      <div v-if="errText" class="fv-inline-err">
        <span>刷新失败：{{ errText }}</span>
        <UiButton size="xs" icon="pi-refresh" @click="refresh">重试</UiButton>
      </div>

      <template v-for="x in feedRows" :key="x.__sep ? 'sep-' + x.__sep : rowId(x)">
        <div v-if="x.__sep" class="fv-day-sep">
          <span>{{ x.__sep }}</span>
        </div>

        <article
          v-else
          class="fv-mcard fv-trow"
          :class="{ 'is-open': expanded === rowId(x) }"
          :aria-label="(expanded === rowId(x) ? '收起' : '展开') + '活动详情'"
          v-clickable="() => toggleRow(x)"
        >
          <!-- Time & Timeline Dot -->
          <div class="fv-trow__rail t-mono">
            <span class="fv-trow__dot" aria-hidden="true"></span>
            <span class="fv-trow__hm t-num">{{ time(x.createdAt) }}</span>
            <small class="fv-trow__date t-num">{{ date(x.createdAt) }}</small>
          </div>

          <!-- Event Type Badge -->
          <div class="fv-trow__badge">
            <UiBadge :tone="toneOf(x)" :icon="TYPE_ICONS[typeOf(x)] || 'pi-circle'">{{ TYPE_LABELS[typeOf(x)] }}</UiBadge>
          </div>

          <!-- Actor -->
          <div class="fv-trow__actor" :aria-label="'打开 ' + playerNameOf(x) + ' 的资料'" v-clickable.stop="() => playerOpen(x)">
            <UiAvatar :src="playerAvatarOf(x)" :name="playerNameOf(x)" size="sm" />
            <span class="fv-actor-name" :style="{ color: trustColor(x.trustLevel) }" :title="playerNameOf(x)">{{ playerNameOf(x) }}</span>
            <i v-if="isFav(x)" class="pi pi-star-fill fv-ico-star" title="收藏好友" aria-hidden="true"></i>
            <i v-if="store.watchlistIds.has(x.userId)" class="pi pi-eye fv-ico-watch" title="关注名单" aria-hidden="true"></i>
          </div>

          <!-- Rich Visual Payload -->
          <div class="fv-trow__body">
            <!-- Location change -->
            <template v-if="typeOf(x) === 'location'">
              <span v-if="x.location === 'offline' || x.location === 'offline:offline'" class="fv-pill-dim">网页端在线</span>
              <span v-else-if="x.location === 'traveling'" class="fv-pill-dim">传送中</span>
              <div v-else class="fv-loc-flow">
                <template v-if="prevLabelOf(x) && (curIsWorld(x) && !destPrivate(x) ? prevLabelOf(x) !== x.worldName : true)">
                  <div class="fv-world-pill is-origin" :class="{ 'has-no-thumb': prevPrivate(x) || !x.previousWorldImageUrl }">
                    <img v-if="!prevPrivate(x) && x.previousWorldImageUrl" class="fv-world-pill__thumb" :src="worldThumbSrc(x.previousWorldImageUrl)" alt="来源世界缩略图" loading="lazy" @error="hideImg" />
                    <div class="fv-world-pill__meta">
                      <span v-if="prevPrivate(x)" class="fv-dim">私人房间</span>
                      <span v-else-if="x.previousWorldId" class="world-link fv-world-pill__name" :title="x.previousWorldName" v-clickable.stop="() => openWorld(x.previousWorldId)">{{ x.previousWorldName }}</span>
                      <span v-else class="fv-dim">{{ prevLabelOf(x) }}</span>
                      <span v-if="prevInstLabel(x)" class="fv-inst t-mono" :title="prevInstLabel(x)" v-clickable.stop="() => x.previousLocation && openInstance(x.previousLocation)">{{ prevInstLabel(x) }}</span>
                    </div>
                  </div>
                  <i class="pi pi-arrow-right fv-arr" aria-hidden="true"></i>
                </template>

                <div class="fv-world-pill" :class="{ 'has-no-thumb': destPrivate(x) || !x.worldImageUrl }">
                  <img v-if="!destPrivate(x) && x.worldImageUrl" class="fv-world-pill__thumb" :src="worldThumbSrc(x.worldImageUrl)" alt="世界缩略图" loading="lazy" @error="hideImg" />
                  <div class="fv-world-pill__meta">
                    <span v-if="destPrivate(x)" class="fv-dim">私人房间</span>
                    <span v-else-if="x.worldName" class="world-link fv-world-pill__name" :title="x.worldName" v-clickable.stop="() => openWorld(x.worldId)">{{ x.worldName }}</span>
                    <span v-else-if="x.worldId && x.worldNameUnavailable" class="fv-dim t-mono" :title="'VRChat 返回 404/403：' + x.worldId">404世界 {{ x.worldId }}</span>
                    <span v-else-if="x.location" class="fv-dim">{{ specialLocationLabel(x.location) || locLabel(x.location) || x.location }}</span>
                    <span v-if="destInstLabel(x)" class="fv-inst t-mono" :title="destInstLabel(x)" v-clickable.stop="() => openInstance(x.location)">{{ destInstLabel(x) }}</span>
                  </div>
                </div>
              </div>
            </template>

            <!-- Web / app online switch -->
            <template v-else-if="typeOf(x) === 'status' && x.type === 'friend-active'">
              <span class="fv-text-block" :title="x.summary">
                <i class="pi pi-globe fv-inline-ico" aria-hidden="true"></i>{{ x.summary }}
              </span>
            </template>

            <!-- Status change -->
            <template v-else-if="typeOf(x) === 'status'">
              <div class="fv-status-flow">
                <template v-if="x.previousStatus && x.previousStatus !== x.status">
                  <span class="fv-lamp" :style="{ background: statusColor(x.previousStatus) }" :title="statusText(x.previousStatus)"></span>
                  <i class="pi pi-arrow-right fv-arr" aria-hidden="true"></i>
                </template>
                <span class="fv-lamp" :style="{ background: statusColor(x.status) }" :title="statusText(x.status)"></span>
                <span v-if="x.statusDescription" class="fv-text-block" :title="x.statusDescription">{{ x.statusDescription }}</span>
                <span v-else-if="x.status" class="fv-dim">{{ statusText(x.status) }}</span>
              </div>
            </template>

            <!-- Avatar swap -->
            <template v-else-if="typeOf(x) === 'avatar'">
              <div class="fv-av-swap">
                <div class="fv-av-pair">
                  <img v-if="x.previousAvatarImageUrl" class="fv-av-thumb" :src="x.previousAvatarImageUrl" alt="旧模型" loading="lazy" @click.stop="openPreview(x.previousAvatarImageUrl)" @error="hideImg" />
                  <span v-if="x.previousAvatarName" class="fv-av-name is-old" :title="x.previousAvatarName">{{ x.previousAvatarName }}</span>
                </div>
                <i v-if="x.previousAvatarImageUrl || x.previousAvatarName" class="pi pi-arrow-right fv-arr" aria-hidden="true"></i>
                <div class="fv-av-pair">
                  <img v-if="x.avatarThumbnailUrl" class="fv-av-thumb" :src="x.avatarThumbnailUrl" alt="新模型" loading="lazy" @click.stop="openPreview(x.avatarThumbnailUrl)" @error="hideImg" />
                  <span class="fv-av-name" :title="x.avatarName || '未知模型'">{{ x.avatarName || '未知模型' }}</span>
                </div>
                <span v-for="t in (x.avatarTags || []).slice(0, 3)" :key="t" class="fv-av-tag">{{ t }}</span>
              </div>
            </template>

            <!-- Bio change -->
            <template v-else-if="typeOf(x) === 'bio'">
              <span class="fv-text-block" :title="x.bio || '(已清空)'">{{ x.bio || '(已清空)' }}</span>
            </template>

            <!-- Online -->
            <template v-else-if="typeOf(x) === 'online'">
              <div class="fv-world-pill" :class="{ 'has-no-thumb': destPrivate(x) || !x.worldImageUrl }">
                <img v-if="!destPrivate(x) && x.worldImageUrl" class="fv-world-pill__thumb" :src="worldThumbSrc(x.worldImageUrl)" alt="世界缩略图" loading="lazy" @error="hideImg" />
                <div class="fv-world-pill__meta">
                  <span class="fv-dim">进入</span>
                  <span v-if="destPrivate(x)" class="fv-dim">私人房间</span>
                  <span v-else-if="x.worldName" class="world-link fv-world-pill__name" v-clickable.stop="() => openWorld(x.worldId)">{{ x.worldName }}</span>
                  <span v-else class="fv-dim">VRChat</span>
                </div>
              </div>
            </template>

            <!-- Friend request -->
            <template v-else-if="typeOf(x) === 'friendRequest'">
              <span class="fv-text-block">{{ x.senderUsername || '有人' }} 请求加你为好友</span>
            </template>

            <!-- Invite / message -->
            <template v-else-if="typeOf(x) === 'invite' || typeOf(x) === 'message'">
              <span class="fv-text-block">{{ x.notiMessage || x.notiTitle || x.summary || ((x.senderUsername || '') + ' 发来一条' + TYPE_LABELS[typeOf(x)]) }}</span>
            </template>

            <!-- Group notification -->
            <template v-else-if="typeOf(x) === 'group'">
              <span
                class="fv-noti-text"
                :class="{ 'is-link': x.notiGroupId }"
                v-clickable.stop="() => x.notiGroupId && openGroup(x.notiGroupId)"
              >
                <span v-if="isNotiUpdate(x)" class="fv-dim">通知已读：</span>
                <span>{{ x.notiMessage || x.notiTitle || '群组通知' }}</span>
              </span>
            </template>

            <!-- Other notification -->
            <template v-else-if="typeOf(x) === 'notification'">
              <span class="fv-text-block">{{ x.notiMessage || x.notiTitle || x.summary || '通知' }}</span>
            </template>

            <!-- Notification update -->
            <template v-else-if="typeOf(x) === 'notificationUpdate'">
              <span class="fv-dim">{{ x.summary || '通知状态更新' }}</span>
            </template>

            <!-- User icon -->
            <template v-else-if="typeOf(x) === 'userIcon'">
              <div class="fv-av-swap">
                <span class="fv-dim">更新了头像图标</span>
                <img v-if="x.previousUserIcon" class="fv-uicon" :src="x.previousUserIcon" alt="旧头像图标" loading="lazy" @error="hideImg" />
                <i v-if="x.previousUserIcon && x.userIcon" class="pi pi-arrow-right fv-arr" aria-hidden="true"></i>
                <img v-if="x.userIcon" class="fv-uicon" :src="x.userIcon" alt="新头像图标" loading="lazy" @error="hideImg" />
              </div>
            </template>

            <!-- Pronouns / Trust / Rename -->
            <template v-else-if="typeOf(x) === 'pronouns'">
              <span class="fv-text-block">代词：{{ x.previousPronouns || '(空)' }} → {{ x.pronouns || '(空)' }}</span>
            </template>
            <template v-else-if="typeOf(x) === 'trustLevel'">
              <span class="fv-text-block">信任等级：{{ x.previousTrustLevel || '(空)' }} → {{ x.trustLevel || '(空)' }}</span>
            </template>
            <template v-else-if="typeOf(x) === 'displayName'">
              <span class="fv-text-block">改名：{{ x.previousDisplayName || '?' }} → {{ x.displayName }}</span>
            </template>

            <!-- Friend add/delete -->
            <template v-else-if="typeOf(x) === 'friendAdd'">
              <span class="fv-text-block">与 {{ x.displayName }} 成为好友</span>
            </template>
            <template v-else-if="typeOf(x) === 'friendDelete'">
              <span class="fv-text-block">已与 {{ x.displayName }} 解除好友</span>
            </template>

            <!-- Content library -->
            <template v-else-if="typeOf(x) === 'contentRefresh'">
              <div class="fv-av-swap">
                <img v-if="x.contentItemImageUrl" class="fv-av-thumb" :src="x.contentItemImageUrl" alt="物品缩略图" loading="lazy" @click.stop="openPreview(x.contentItemImageUrl)" @error="hideImg" />
                <span class="fv-dim">{{ (x.contentActionType === 'add' ? '获得' : x.contentActionType === 'delete' ? '移除' : x.contentActionType || '更新') }}{{ x.contentItemTypeLabel }}</span>
                <span v-if="x.contentItemName" class="fv-text-block">{{ x.contentItemName }}</span>
                <span v-else-if="x.contentItemId" class="t-mono fv-dim">{{ x.contentItemId }}</span>
              </div>
            </template>

            <!-- Group joined / updated / role -->
            <template v-else-if="typeOf(x) === 'groupJoined'">
              <span class="fv-dim">加入了</span>
              <span v-if="x.notiGroupName" class="world-link" v-clickable.stop="() => openGroup(x.groupId || x.notiGroupId)">{{ x.notiGroupName }}</span>
              <span v-else-if="x.groupId" class="t-mono fv-dim">{{ x.groupId }}</span>
            </template>
            <template v-else-if="typeOf(x) === 'groupMemberUpdated'">
              <span class="fv-text-block">群组成员信息更新<template v-if="x.notiGroupName">：{{ x.notiGroupName }}</template></span>
            </template>
            <template v-else-if="typeOf(x) === 'groupRoleUpdated'">
              <span class="fv-dim">群组角色更新</span>
              <span v-if="x.notiGroupName" class="world-link" v-clickable.stop="() => openGroup(x.groupId || x.notiGroupId)">{{ x.notiGroupName }}</span>
              <span v-if="x.roleName" class="fv-dim">（角色：{{ x.roleName }}）</span>
            </template>

            <!-- Unknown / Offline reconcile / Default -->
            <template v-else-if="typeOf(x) === 'unknown'">
              <span class="fv-dim">未识别的 VRChat 事件（无可解析内容）</span>
            </template>
            <template v-else-if="typeOf(x) === 'offline' && x.reconcile">
              <span v-if="x.offlineWindowStart" class="fv-dim">API 掉线期间离线（{{ time(x.offlineWindowStart) }} ~ {{ time(x.reconcileDetectedAt) }}）</span>
              <span v-else class="fv-dim">对账确认离线（{{ time(x.reconcileDetectedAt) }}）</span>
            </template>
            <template v-else>
              <span class="fv-text-block">{{ x.summary || '—' }}</span>
            </template>
          </div>

          <i class="pi fv-trow__chev" :class="expanded === rowId(x) ? 'pi-chevron-up' : 'pi-chevron-down'" aria-hidden="true"></i>

          <!-- Click-to-Expand Detail Panel (Desktop + Mobile) -->
          <div v-if="expanded === rowId(x)" class="fv-detail-panel" @click.stop>
            <UiFactList :items="buildFactItems(x)" :columns="2" @item-click="onFactClick" />
            <div class="fv-detail-actions">
              <UiButton v-if="x.userId" size="xs" icon="pi-filter" @click="filterByUser(x)">只看此人</UiButton>
              <UiButton v-if="store.feedOnlyUser === x.userId" size="xs" icon="pi-times" @click="clearUserFilter">清除此人</UiButton>
              <UiButton v-if="(x.worldId && !destPrivate(x)) || (x.previousWorldId && !prevPrivate(x))" size="xs" icon="pi-globe" @click="filterByWorld(x)">只看此世界</UiButton>
              <UiButton v-if="canTrack(x)" size="xs" icon="pi-user-plus" :loading="trackingId === x.userId" @click="trackUser(x)">追踪此人</UiButton>
              <UiButton size="xs" icon="pi-copy" @click="copyEventTargetId(x)">复制 ID</UiButton>
              <UiButton size="xs" variant="ghost" icon="pi-code" @click="copyText(JSON.stringify(x, null, 2), '已复制事件 JSON')">复制 JSON</UiButton>
            </div>
          </div>
        </article>
      </template>

      <!-- Scan Cap Banner + Pagination Footer -->
      <div v-if="store.feedScanCapped" class="fv-cap-banner" role="status">
        <div class="fv-cap-banner__text">
          <i class="pi pi-info-circle" aria-hidden="true"></i>
          <span>已扫描最近 {{ store.feedScannedCount || store.feedEvents.length }} 条动态，筛选结果暂未凑满。</span>
        </div>
        <UiButton
          size="xs"
          variant="primary"
          icon="pi-forward"
          :loading="store.feedLoadingMore"
          @click="continueScanMore"
        >继续向前查找</UiButton>
      </div>

      <div class="fv-more">
        <div v-if="store.feedMoreError" class="fv-more-err">
          <span>加载更多失败：{{ store.feedMoreError }}</span>
          <UiButton size="xs" icon="pi-refresh" :loading="store.feedLoadingMore" @click="loadFeedMore()">重试</UiButton>
        </div>
        <UiButton v-else-if="store.feedHasMore" icon="pi-angle-down" :loading="store.feedLoadingMore" @click="loadFeedMore()">
          {{ store.feedLoadingMore ? '加载中…' : '加载更多' }}
        </UiButton>
        <span v-else-if="store.feedEvents.length" class="fv-end">— 已加载全部动态 —</span>
      </div>
    </div>

    <div id="feed-sentinel" class="fv-sentinel"></div>
  </div>
</template>

<style scoped>
.fv-page { min-width: 0; }
.fv-search { flex: 1 1 220px; max-width: 320px; min-width: 160px; }
.fv-scope-group { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.fv-date-cal { padding: 6px; }
.fv-date-presets { display: flex; gap: 6px; flex-wrap: wrap; padding: 0 6px 8px; }
.fv-dc-actions { display: flex; justify-content: flex-end; align-items: center; gap: 8px; padding: 8px 6px 2px 0; }
.fv-empty-hint { margin: 0; color: var(--text-dim); font-size: 12.5px; }

/* Responsive header switches */
.fv-mobile-only { display: none; }
.fv-desktop-only { display: block; }

/* Mobile compact header & controls */
.fv-mheader {
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fv-mheader__left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.fv-mheader__ico { color: var(--accent); font-size: 15px; }
.fv-mheader__title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text);
}
.fv-mheader__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.fv-mfilter-cnt {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--surface);
  color: var(--accent);
  font-size: 10.5px;
  font-weight: 700;
}
.fv-msearch-row { margin-top: 6px; }
.fv-msearch { width: 100%; }

.fv-quick-strip {
  margin-top: 8px;
  padding: 2px 0;
}
.fv-qchip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  flex: none;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.fv-qchip.is-active {
  background: color-mix(in srgb, var(--accent) 16%, var(--surface-2));
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  color: var(--text);
}
.fv-qchip.is-active .pi { color: var(--accent); }

.fv-active-chips { margin-top: 6px; }
.fv-xchip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border));
  background: color-mix(in srgb, var(--accent) 12%, var(--surface));
  color: var(--text);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  flex: none;
}
.fv-xchip--clear {
  border-color: var(--border);
  background: var(--surface-2);
  color: var(--text-dim);
}

/* Mobile Filter Drawer */
.fv-drawer-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.fv-drawer-sec {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fv-drawer-sec__title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-2);
}
.fv-drawer-presets,
.fv-drawer-switches,
.fv-drawer-types {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.fv-drawer-footer {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  width: 100%;
}

/* Stream Container */
.fv-stream {
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  overflow: clip;
}
.fv-inline-err {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  color: var(--danger);
  font-size: 12.5px;
  border-bottom: 1px solid var(--border-soft);
}
.fv-day-sep {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px 4px;
  font-size: 11px;
  font-weight: 700;
  color: var(--text-dim);
  position: sticky;
  top: 0;
  z-index: 4;
  background: var(--surface);
}
.fv-day-sep::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border-soft);
}

/* Desktop Timeline Row */
.fv-trow {
  display: grid;
  grid-template-columns: 74px 104px 176px minmax(0, 1fr) 20px;
  gap: 10px;
  align-items: center;
  min-width: 0;
  padding: 9px 14px;
  border-bottom: 1px solid var(--border-soft);
  cursor: pointer;
  position: relative;
  transition: background 0.12s ease;
}
.fv-trow:hover { background: var(--surface-2); }
.fv-trow.is-open {
  background: color-mix(in srgb, var(--accent) 6%, var(--surface));
  box-shadow: inset 3px 0 0 var(--accent);
}

.fv-trow__rail {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  padding-left: 14px;
  position: relative;
  line-height: 1.25;
}
.fv-trow__dot {
  position: absolute;
  left: 0;
  top: 5px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--border-strong);
}
.fv-trow.is-open .fv-trow__dot { background: var(--accent); }
.fv-trow__hm { font-size: 13px; font-weight: 600; color: var(--text); }
.fv-trow__date { font-size: 10px; color: var(--text-dim); }

.fv-trow__badge { display: flex; align-items: center; min-width: 0; }
.fv-trow__actor {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 2px 4px;
  border-radius: var(--r-xs);
  cursor: pointer;
}
.fv-trow__actor:hover { background: var(--surface-3); }
.fv-actor-name {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fv-ico-star { font-size: 10px; color: var(--star); flex: none; }
.fv-ico-watch { font-size: 10px; color: var(--text-dim); flex: none; }

.fv-trow__body {
  min-width: 0;
  max-width: 100%;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12.5px;
}
.fv-trow__chev {
  font-size: 11px;
  color: var(--text-dim);
  opacity: 0.4;
  justify-self: center;
}
.fv-trow:hover .fv-trow__chev,
.fv-trow.is-open .fv-trow__chev { opacity: 1; color: var(--accent); }

/* Visual Payloads */
.fv-dim { color: var(--text-dim); }
.fv-arr { color: var(--text-dim); font-size: 11px; flex: none; }
.fv-pill-dim {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--r-xs);
  background: var(--surface-2);
  color: var(--text-dim);
  font-size: 12px;
}

.fv-loc-flow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
  max-width: 100%;
}

.fv-world-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px 4px 4px;
  border-radius: var(--r-md);
  background: var(--surface-2);
  border: 1px solid var(--border);
  min-width: 0;
  max-width: 100%;
}
.fv-world-pill.has-no-thumb {
  padding: 4px 10px;
}
.fv-world-pill.is-origin {
  background: var(--surface-2);
  border-color: var(--border-soft);
}
.fv-world-pill__thumb {
  width: 44px;
  height: 33px;
  border-radius: var(--r-xs);
  object-fit: cover;
  flex: none;
  border: 1px solid var(--border-soft);
}
.fv-world-pill__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
  flex: 1 1 auto;
}
.fv-world-pill__name {
  font-size: 12.5px;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.fv-inst {
  font-size: 10.5px;
  color: var(--text-2);
  background: var(--surface-3);
  padding: 1px 6px;
  border-radius: var(--r-xs);
  cursor: pointer;
  max-width: 100%;
  overflow-wrap: anywhere;
}

.fv-status-flow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}
.fv-lamp {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  flex: none;
  border: 1.5px solid var(--shadow-soft);
}
.fv-inline-ico { margin-right: 4px; font-size: 11px; color: var(--info); }
.fv-text-block { color: var(--text); line-height: 1.45; overflow-wrap: anywhere; }

.fv-av-swap {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  min-width: 0;
}
.fv-av-pair {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.fv-av-thumb {
  width: 36px;
  height: 36px;
  object-fit: cover;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  cursor: zoom-in;
  flex: none;
}
.fv-av-name { font-weight: 600; color: var(--text); }
.fv-av-name.is-old { color: var(--text-dim); font-weight: 500; }
.fv-av-tag {
  font-size: 10px;
  color: var(--text-dim);
  background: var(--surface-3);
  border: 1px solid var(--border);
  padding: 1px 6px;
  border-radius: 999px;
}
.fv-uicon {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  object-fit: cover;
  border: 1px solid var(--border);
}
.fv-noti-text { color: var(--text); overflow-wrap: anywhere; }
.fv-noti-text.is-link { color: var(--accent-2); cursor: pointer; }
.fv-noti-text.is-link:hover { text-decoration: underline; }

/* Expanded Detail Panel */
.fv-detail-panel {
  grid-column: 1 / -1;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: 10px 12px;
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  cursor: default;
}
.fv-detail-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px dashed var(--border);
}

/* Scan Cap Banner & More */
.fv-cap-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin: 10px 14px 4px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--info) 10%, var(--surface-2));
  border: 1px solid color-mix(in srgb, var(--info) 35%, var(--border));
  font-size: 12.5px;
  color: var(--text-2);
}
.fv-cap-banner__text {
  display: flex;
  align-items: center;
  gap: 8px;
}
.fv-cap-banner__text .pi { color: var(--info); }

.fv-more {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 12px;
}
.fv-more-err {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-dim);
}
.fv-end { font-size: 11px; color: var(--text-dim); opacity: 0.75; }
.fv-sentinel { height: 1px; width: 100%; }

/* Mobile <= 860px */
@media (max-width: 860px) {
  .fv-desktop-only { display: none; }
  .fv-mobile-only { display: block; }

  .fv-stream {
    background: transparent;
    border: none;
    border-radius: 0;
    overflow: visible;
    gap: 8px;
  }
  .fv-day-sep {
    background: var(--bg);
    padding: 6px 4px 2px;
  }
  .fv-mcard.fv-trow {
    grid-template-columns: minmax(0, 1fr) auto auto;
    grid-template-areas:
      'actor time badge'
      'body body body'
      'detail detail detail';
    gap: 8px 8px;
    padding: 10px 12px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
  }
  .fv-mcard.fv-trow.is-open {
    background: var(--surface);
    border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
    box-shadow: none;
  }
  .fv-trow__actor { grid-area: actor; padding: 0; }
  .fv-trow__rail {
    grid-area: time;
    padding-left: 0;
    align-items: flex-end;
  }
  .fv-trow__dot,
  .fv-trow__date,
  .fv-trow__chev { display: none; }
  .fv-trow__badge { grid-area: badge; justify-self: end; }
  .fv-trow__body {
    grid-area: body;
    padding-top: 6px;
    border-top: 1px dashed var(--border-soft);
  }
  .fv-detail-panel {
    grid-area: detail;
    margin-top: 2px;
  }
  .fv-detail-actions :deep(.ui-btn) {
    min-height: 32px;
  }
  .fv-cap-banner { margin: 4px 0; }
}
</style>
