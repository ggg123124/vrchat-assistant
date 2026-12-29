<script setup>
import { ref, computed, watch, onMounted, onUnmounted, defineComponent } from 'vue';
import { get, post } from '../api.js';
import {
  time, date, dateTime, reltime, parseTs, statusLabels, trustColor, trustName,
  platformIcon, platformLabel, isPrivateInstance, locLabelFull, parseLoc,
} from '../utils.js';
import { statusColor } from '../composables/useFriendGroups.js';
import { store, setView, openUser, openWorld, openPreview, copyText } from '../store.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import { cleanList } from '../utils/listShapes.js';
import { createSeqGuard } from '../utils/seq-guard.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';
import UiStatCard from '../components/ui/UiStatCard.vue';

// Reusable inline template helper so desktop inspector stage and mobile drawer share identical DOM/logic.
function createReusableTemplate() {
  let renderFn = null;
  const Define = defineComponent({
    setup(_, { slots }) {
      return () => {
        renderFn = slots.default || null;
        return null;
      };
    },
  });
  const Reuse = defineComponent({
    setup() {
      return () => (renderFn ? renderFn() : null);
    },
  });
  return [Define, Reuse];
}
const [DefineInspector, ReuseInspector] = createReusableTemplate();

const SEVEN_DAYS_MS = 7 * 86400 * 1000;
const MEMO_MAX_LEN = 200;

const items = ref(null);
const q = ref('');
const rosterFilter = ref('all');
const sortBy = ref('recent');
const loading = ref(false);
const loadErr = ref('');
const refreshing = ref(false);

const selectedId = ref('');
const mobileDetailOpen = ref(false);
const isMobileViewport = ref(typeof window !== 'undefined' ? window.innerWidth <= 900 : false);
const isNarrow = computed(() => store.isMobile || isMobileViewport.value);

// Change history cache: userId -> Array<change>
const changesMap = ref(new Map());
const changesErrMap = ref({});
const loadingChanges = ref('');
const changeFilter = ref('all');
const inflight = ref(new Set());

// Inline memo editing
const memoDraft = ref('');
const savingMemo = ref(false);
const removingId = ref('');

// Add tracked modal
const addOpen = ref(false);
const addMode = ref('search');
const addQuery = ref('');
const addResults = ref(null);
const addBusy = ref(false);
const addErr = ref('');
const directId = ref('');
const directBusy = ref(false);
const directErr = ref('');
const addGuard = createSeqGuard();
let addTimer = null;
let refreshTimer = null;

function onResize() {
  if (typeof window !== 'undefined') {
    isMobileViewport.value = window.innerWidth <= 900;
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onResize, { passive: true });
    onResize();
  }
  load();
});

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', onResize);
  }
  clearTimeout(addTimer);
  clearTimeout(refreshTimer);
});

const SORT_OPTIONS = [
  { value: 'recent', label: '最近变动' },
  { value: 'online', label: '在线优先' },
  { value: 'added', label: '最近添加' },
  { value: 'name', label: '名称' },
];

const CHANGE_TYPES = [
  { value: 'all', label: '全部' },
  { value: 'avatar', label: '头像' },
  { value: 'bio', label: '简介' },
  { value: 'status', label: '状态' },
  { value: 'other', label: '其他' },
];

const CHANGE_LABEL = {
  bio: '简介变更',
  status: '状态变更',
  avatar: '头像更新',
  user_icon: '头像图标更新',
  pronouns: '代词更新',
  trust_level: '等级变更',
  displayName: '改名',
  location: '位置/上下线',
};

const isOnline = (loc) => {
  const v = String(loc || '').trim().toLowerCase();
  return v !== '' && !['offline', 'offline:offline', 'traveling'].includes(v);
};

const isWeb = (loc) => String(loc || '').trim().toLowerCase() === 'offline:offline';

const nameOf = (x) => (x && (x.displayName || x.userId)) || '';
const memoOf = (x) => String((x && x.memo) || '').trim();
const statusText = (s) => statusLabels[s] || s || '—';

const lastChangeAt = (x) => {
  if (!x) return '';
  const cs = changesMap.value.get(x.userId);
  if (cs && cs.length && cs[0].createdAt) return cs[0].createdAt;
  return x.lastChangeAt || '';
};

function tsMs(s) {
  if (!s) return 0;
  const t = parseTs(s).getTime();
  return Number.isFinite(t) ? t : 0;
}

function isWithin7Days(s) {
  const t = tsMs(s);
  return t > 0 && (Date.now() - t) <= SEVEN_DAYS_MS;
}

function fmtRefresh(s) {
  if (!s) return '从未检测';
  return reltime(s) || (time(s) + ' ' + date(s));
}

function locText(loc, worldName) {
  const v = String(loc || '').trim();
  if (!v || v === 'offline') return '离线';
  if (v === 'offline:offline') return '网页在线';
  if (v === 'traveling') return '传送中';
  if (isPrivateInstance(v)) return '私人房间';
  return worldName || locLabelFull(v) || v;
}

function locWorldId(loc, explicitWorldId) {
  if (explicitWorldId && String(explicitWorldId).startsWith('wrld_')) return explicitWorldId;
  const p = parseLoc(loc || '');
  return (p && p.worldId && String(p.worldId).startsWith('wrld_')) ? p.worldId : '';
}

function rosterPreview(x) {
  const memo = memoOf(x);
  if (memo) return memo;
  if (x.statusDescription) return x.statusDescription;
  if (isOnline(x.location)) return locText(x.location, x.worldName);
  if (isWeb(x.location)) return '网页在线';
  return statusText(x.status);
}

// KPI metrics
const kpiTotal = computed(() => (items.value ? items.value.length : 0));
const kpiOnline = computed(() => (items.value || []).filter((x) => isOnline(x.location)).length);
const kpiRecent7d = computed(() => (items.value || []).filter((x) => isWithin7Days(lastChangeAt(x))).length);
const latestRefreshTs = computed(() => {
  let maxStr = '';
  let maxMs = 0;
  for (const x of (items.value || [])) {
    const ms = tsMs(x.lastRefreshAt);
    if (ms > maxMs) {
      maxMs = ms;
      maxStr = x.lastRefreshAt;
    }
  }
  return maxStr;
});
const kpiLastRefresh = computed(() => (latestRefreshTs.value ? fmtRefresh(latestRefreshTs.value) : '暂无'));

const ROSTER_FILTERS = computed(() => {
  const list = items.value || [];
  return [
    { value: 'all', label: '全部', count: list.length },
    { value: 'online', label: '在线', count: kpiOnline.value },
    { value: 'recent7d', label: '近7天变动', count: kpiRecent7d.value },
    { value: 'memo', label: '有备注', count: list.filter((x) => Boolean(memoOf(x))).length },
  ];
});

function sortTracked(list, mode) {
  const arr = [...list];
  if (mode === 'name') {
    return arr.sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'zh-CN'));
  }
  if (mode === 'added') {
    return arr.sort((a, b) =>
      tsMs(b.addedAt) - tsMs(a.addedAt)
      || tsMs(lastChangeAt(b)) - tsMs(lastChangeAt(a))
      || nameOf(a).localeCompare(nameOf(b), 'zh-CN'));
  }
  if (mode === 'online') {
    return arr.sort((a, b) =>
      (isOnline(b.location) ? 1 : 0) - (isOnline(a.location) ? 1 : 0)
      || tsMs(lastChangeAt(b)) - tsMs(lastChangeAt(a))
      || tsMs(b.lastRefreshAt) - tsMs(a.lastRefreshAt));
  }
  // 'recent': most recent change first, then last refresh
  return arr.sort((a, b) =>
    tsMs(lastChangeAt(b)) - tsMs(lastChangeAt(a))
    || (isOnline(b.location) ? 1 : 0) - (isOnline(a.location) ? 1 : 0)
    || tsMs(b.lastRefreshAt) - tsMs(a.lastRefreshAt));
}

const filtered = computed(() => {
  const list = items.value || [];
  const query = q.value.trim().toLowerCase();
  const mode = rosterFilter.value;
  const matched = list.filter((x) => {
    if (mode === 'online' && !isOnline(x.location)) return false;
    if (mode === 'recent7d' && !isWithin7Days(lastChangeAt(x))) return false;
    if (mode === 'memo' && !memoOf(x)) return false;
    if (!query) return true;
    return (x.displayName || '').toLowerCase().includes(query)
      || (x.userId || '').toLowerCase().includes(query)
      || memoOf(x).toLowerCase().includes(query);
  });
  return sortTracked(matched, sortBy.value);
});

const countBadge = computed(() => (items.value && !loadErr.value ? `${items.value.length} 人` : ''));

const selectedUser = computed(() => {
  if (!selectedId.value) return null;
  return filtered.value.find((x) => x.userId === selectedId.value)
    || (items.value || []).find((x) => x.userId === selectedId.value)
    || null;
});

// Auto-select first user on desktop when filtered list populates or active user disappears
watch(filtered, (list) => {
  if (!list.length) {
    if (!isNarrow.value) selectedId.value = '';
    return;
  }
  if (!isNarrow.value) {
    const stillHere = list.some((x) => x.userId === selectedId.value);
    if (!stillHere) {
      selectedId.value = list[0].userId;
    }
  }
}, { immediate: true });

watch(selectedUser, (u) => {
  if (!u) {
    memoDraft.value = '';
    return;
  }
  memoDraft.value = memoOf(u);
  changeFilter.value = 'all';
  if (!changesMap.value.has(u.userId)) {
    loadChanges(u.userId);
  }
}, { immediate: true });

const memoDirty = computed(() => {
  if (!selectedUser.value) return false;
  return memoDraft.value.trim() !== memoOf(selectedUser.value);
});

function selectUser(u) {
  if (!u || !u.userId) return;
  selectedId.value = u.userId;
  if (isNarrow.value) {
    mobileDetailOpen.value = true;
  }
  if (!changesMap.value.has(u.userId)) {
    loadChanges(u.userId);
  }
}

const currentChanges = computed(() => {
  if (!selectedUser.value) return [];
  return changesMap.value.get(selectedUser.value.userId) || [];
});

const currentChangesErr = computed(() => {
  if (!selectedUser.value) return '';
  return changesErrMap.value[selectedUser.value.userId] || '';
});

const filteredChanges = computed(() => {
  const cs = currentChanges.value;
  if (changeFilter.value === 'all') return cs;
  if (changeFilter.value === 'other') {
    return cs.filter((c) => !['avatar', 'bio', 'status'].includes(c.type));
  }
  return cs.filter((c) => c.type === changeFilter.value);
});

function formatOtherChange(c) {
  if (!c || typeof c !== 'object') return '资料已更新';
  if (c.summary) return String(c.summary);
  if (c.type === 'displayName') {
    return `${c.previousDisplayName || '（空）'} → ${c.displayName || '（空）'}`;
  }
  if (c.type === 'pronouns') {
    return `${c.previousPronouns || '（空）'} → ${c.pronouns || '（空）'}`;
  }
  if (c.type === 'trust_level' || c.type === 'trustLevel') {
    return `${trustName(c.previousTrustLevel) || c.previousTrustLevel || '（空）'} → ${trustName(c.trustLevel) || c.trustLevel || '（空）'}`;
  }
  if (c.type === 'user_icon' || c.type === 'userIcon') {
    return '头像图标已变更';
  }
  return CHANGE_LABEL[c.type] ? `${CHANGE_LABEL[c.type]}已记录` : '检测到资料变更';
}

// ---- API Calls ----
async function load() {
  if (loading.value) return;
  loading.value = true;
  try {
    const r = await get('/api/dashboard/tracked?limit=500');
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    const list = cleanList((r && r.tracked) || []);
    items.value = list;
    store.trackedIds = new Set(list.map((x) => x.userId).filter(Boolean));
    loadErr.value = '';
  } catch (e) {
    loadErr.value = String((e && e.message) || e);
    toast('加载非好友追踪失败：' + loadErr.value, 'error');
  } finally {
    loading.value = false;
  }
}

async function refreshNow() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    const r = await post('/api/dashboard/tracked/refresh');
    if (r && r.ok) {
      toast('已触发资料巡检（限流队列中，稍后自动更新列表）', 'info');
      refreshTimer = setTimeout(async () => {
        await load();
        if (selectedId.value) await loadChanges(selectedId.value, true);
        refreshing.value = false;
      }, 6000);
    } else {
      toast((r && r.error) || '巡检触发失败', 'error');
      refreshing.value = false;
    }
  } catch (e) {
    toast('巡检触发失败：' + ((e && e.message) || e), 'error');
    refreshing.value = false;
  }
}

async function loadChanges(userId, force = false) {
  if (!userId) return;
  if (!force && changesMap.value.has(userId)) return;
  if (inflight.value.has(userId)) return;
  inflight.value = new Set([...inflight.value, userId]);
  loadingChanges.value = userId;
  const nextErr = { ...changesErrMap.value };
  delete nextErr[userId];
  changesErrMap.value = nextErr;
  try {
    const r = await get(`/api/dashboard/tracked-changes?userId=${encodeURIComponent(userId)}&limit=50`);
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    const nextMap = new Map(changesMap.value);
    nextMap.set(userId, cleanList(r && r.changes));
    changesMap.value = nextMap;
  } catch (e) {
    const msg = String((e && e.message) || e);
    changesErrMap.value = { ...changesErrMap.value, [userId]: msg };
  } finally {
    const next = new Set(inflight.value);
    next.delete(userId);
    inflight.value = next;
    if (loadingChanges.value === userId) loadingChanges.value = '';
  }
}

async function saveMemo(overrideText = null) {
  const u = selectedUser.value;
  if (!u || savingMemo.value) return;
  const targetUserId = u.userId;
  const text = (overrideText !== null ? overrideText : memoDraft.value).trim();
  const chars = Array.from(text);
  const clamped = chars.length <= MEMO_MAX_LEN ? chars.join('') : chars.slice(0, MEMO_MAX_LEN).join('');
  savingMemo.value = true;
  try {
    const r = await post('/api/dashboard/tracked/memo', { userId: targetUserId, memo: clamped });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    const saved = r && typeof r.memo === 'string' ? r.memo : clamped;
    items.value = (items.value || []).map((x) => (x.userId === targetUserId ? { ...x, memo: saved } : x));
    if (selectedUser.value && selectedUser.value.userId === targetUserId) {
      memoDraft.value = saved;
    }
    toast(saved ? '已保存备注' : '已清空备注', 'success');
  } catch (e) {
    toast('保存备注失败：' + ((e && e.message) || e), 'error');
  } finally {
    savingMemo.value = false;
  }
}

async function removeTracked(u) {
  if (!u || !u.userId || removingId.value) return;
  const ok = await confirm({
    header: '移除追踪',
    message: `确定要将「${nameOf(u)}」从非好友追踪列表中移除吗？（移除后可重新添加，历史事件仍保留）`,
    acceptLabel: '移除',
    rejectLabel: '取消',
    severity: 'danger',
  });
  if (!ok) return;
  removingId.value = u.userId;
  try {
    const r = await post('/api/dashboard/tracked/remove', { userId: u.userId });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    items.value = (items.value || []).filter((x) => x.userId !== u.userId);
    const nextIds = new Set(store.trackedIds);
    nextIds.delete(u.userId);
    store.trackedIds = nextIds;
    if (selectedId.value === u.userId) {
      selectedId.value = '';
      mobileDetailOpen.value = false;
    }
    toast(`已移除追踪「${nameOf(u)}」`, 'success');
  } catch (e) {
    toast('移除失败：' + ((e && e.message) || e), 'error');
  } finally {
    removingId.value = '';
  }
}

function openSelectedUser(u) {
  if (!u || !u.userId) return;
  openUser({ userId: u.userId, displayName: u.displayName || u.userId, avatarUrl: u.avatarUrl || '' });
}

function openRelatedFeed(u) {
  if (!u || !u.userId) return;
  mobileDetailOpen.value = false;
  store.feedOnlyUser = u.userId;
  store.feedOnlyMe = false;
  setView('feed');
}

// ---- Add Dialog ----
function openAddDialog() {
  addErr.value = '';
  directErr.value = '';
  addOpen.value = true;
}

async function searchUsers() {
  const query = addQuery.value.trim();
  const rec = addGuard.begin(query);
  if (!query) {
    addResults.value = null;
    addErr.value = '';
    addBusy.value = false;
    return;
  }
  addBusy.value = true;
  try {
    const r = await get('/api/dashboard/search?type=users&q=' + encodeURIComponent(query) + '&limit=8');
    if (!addGuard.isCurrent(rec)) return;
    addErr.value = '';
    addResults.value = cleanList((r && r.results) || []);
  } catch (e) {
    if (addGuard.isCurrent(rec)) {
      addErr.value = String((e && e.message) || e);
      toast('搜索失败：' + addErr.value, 'error');
    }
  } finally {
    if (addGuard.isCurrent(rec)) addBusy.value = false;
  }
}

function onAddInput() {
  clearTimeout(addTimer);
  addTimer = setTimeout(searchUsers, 450);
}

function clearAddQuery() {
  addQuery.value = '';
  addResults.value = null;
  addErr.value = '';
  addGuard.begin('');
  addBusy.value = false;
}

function isTracked(userId) {
  return (items.value || []).some((x) => x.userId === userId);
}

async function addTracked(user) {
  const uid = user.id || user.userId;
  if (addBusy.value || !uid) return;
  addBusy.value = true;
  try {
    const r = await post('/api/dashboard/tracked', { userId: uid, displayName: user.name });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    toast(r.added ? `已添加追踪「${user.name}」，正在拉取资料…` : `「${user.name}」已在追踪列表中`, r.added ? 'success' : 'info');
    addOpen.value = false;
    clearAddQuery();
    await load();
    selectedId.value = uid;
  } catch (e) {
    toast('添加失败：' + ((e && e.message) || e), 'error');
  } finally {
    addBusy.value = false;
  }
}

async function addDirectId() {
  const id = directId.value.trim();
  directErr.value = '';
  if (!id) {
    directErr.value = '请输入用户 ID';
    return;
  }
  if (!id.startsWith('usr_')) {
    directErr.value = '用户 ID 必须以 usr_ 开头';
    return;
  }
  if (directBusy.value) return;
  directBusy.value = true;
  try {
    const r = await post('/api/dashboard/tracked', { userId: id });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    toast(r.added ? '已添加追踪（正在拉取资料…）' : '该用户已在追踪列表中', r.added ? 'success' : 'info');
    directId.value = '';
    addOpen.value = false;
    await load();
    selectedId.value = id;
  } catch (e) {
    directErr.value = String((e && e.message) || e);
    toast('添加失败：' + directErr.value, 'error');
  } finally {
    directBusy.value = false;
  }
}

function resetRosterFilters() {
  q.value = '';
  rosterFilter.value = 'all';
}
</script>

<template>
  <div class="ui-page tk-workbench" data-view-ready="tracked">
    <!-- Reusable Inspector Stage template -->
    <DefineInspector>
      <div v-if="selectedUser" class="tk-inspector">
        <!-- 1. Hero header -->
        <header class="tk-hero">
          <div class="tk-hero__id">
            <UiAvatar
              :src="selectedUser.userIcon || selectedUser.avatarUrl || ''"
              :name="nameOf(selectedUser)"
              size="lg"
              :status="isOnline(selectedUser.location) ? selectedUser.status : ''"
              :online="isOnline(selectedUser.location)"
            />
            <div class="tk-hero__meta">
              <div class="tk-hero__title-row">
                <h2
                  class="tk-hero__name"
                  :style="{ color: trustColor(selectedUser.trustLevel) || undefined }"
                >{{ nameOf(selectedUser) }}</h2>
                <UiBadge v-if="selectedUser.trustLevel" tone="accent">{{ trustName(selectedUser.trustLevel) }}</UiBadge>
                <UiBadge
                  :tone="isOnline(selectedUser.location) ? 'success' : (isWeb(selectedUser.location) ? 'info' : 'neutral')"
                  dot
                >{{ isOnline(selectedUser.location) ? statusText(selectedUser.status) : (isWeb(selectedUser.location) ? '网页在线' : '离线') }}</UiBadge>
                <UiBadge
                  v-if="platformLabel(selectedUser.platform)"
                  tone="neutral"
                  :icon="platformIcon(selectedUser.platform)"
                >{{ platformLabel(selectedUser.platform) }}</UiBadge>
              </div>
              <div class="tk-hero__uid-row">
                <span class="tk-hero__uid t-mono">{{ selectedUser.userId }}</span>
                <UiButton
                  size="xs"
                  variant="ghost"
                  icon="pi-copy"
                  title="复制用户 ID"
                  aria-label="复制用户 ID"
                  @click="copyText(selectedUser.userId, '已复制用户 ID')"
                />
              </div>
            </div>
          </div>
          <div class="tk-hero__actions">
            <UiButton size="xs" icon="pi-id-card" @click="openSelectedUser(selectedUser)">完整资料</UiButton>
            <UiButton size="xs" icon="pi-bolt" @click="openRelatedFeed(selectedUser)">相关动态</UiButton>
            <UiButton
              size="xs"
              variant="danger"
              icon="pi-trash"
              :loading="removingId === selectedUser.userId"
              @click="removeTracked(selectedUser)"
            >移除追踪</UiButton>
          </div>
        </header>

        <!-- 2. Compact Snapshot Facts Bar -->
        <dl class="tk-facts-bar">
          <div class="tk-fact">
            <dt>签名状态</dt>
            <dd :title="selectedUser.statusDescription || statusText(selectedUser.status)">
              {{ selectedUser.statusDescription || statusText(selectedUser.status) }}
            </dd>
          </div>
          <div class="tk-fact">
            <dt>当前位置</dt>
            <dd>
              <span
                v-if="!isPrivateInstance(selectedUser.location) && locWorldId(selectedUser.location, selectedUser.worldId)"
                class="world-link"
                v-clickable="() => openWorld(locWorldId(selectedUser.location, selectedUser.worldId))"
              >{{ locText(selectedUser.location, selectedUser.worldName) }}</span>
              <span v-else>{{ locText(selectedUser.location, selectedUser.worldName) }}</span>
            </dd>
          </div>
          <div class="tk-fact">
            <dt>添加时间</dt>
            <dd class="t-num" :title="selectedUser.addedAt ? dateTime(selectedUser.addedAt) : ''">
              {{ selectedUser.addedAt ? dateTime(selectedUser.addedAt) : '—' }}
            </dd>
          </div>
          <div class="tk-fact">
            <dt>最近巡检</dt>
            <dd class="t-num" :title="selectedUser.lastRefreshAt ? dateTime(selectedUser.lastRefreshAt) : '从未检测'">
              {{ fmtRefresh(selectedUser.lastRefreshAt) }}
            </dd>
          </div>
          <div class="tk-fact">
            <dt>最近变动</dt>
            <dd class="t-num" :title="lastChangeAt(selectedUser) ? dateTime(lastChangeAt(selectedUser)) : '暂无变动记录'">
              {{ lastChangeAt(selectedUser) ? reltime(lastChangeAt(selectedUser)) : '暂无记录' }}
            </dd>
          </div>
        </dl>

        <!-- 3. Inline Editable Memo Card -->
        <section class="tk-panel-card tk-memo-card" aria-label="追踪备注">
          <div class="tk-panel-card__head">
            <span class="tk-panel-card__title">
              <i class="pi pi-bookmark" aria-hidden="true"></i>
              <span>备注</span>
            </span>
            <span class="tk-hint t-num">{{ Array.from(memoDraft).length }} / {{ MEMO_MAX_LEN }}</span>
          </div>
          <textarea
            v-model="memoDraft"
            class="tk-memo-input"
            rows="3"
            :maxlength="MEMO_MAX_LEN"
            placeholder="记录来源、群组或特征备注（保存后自动同步）…"
            aria-label="追踪用户备注"
          ></textarea>
          <div class="tk-memo-card__actions">
            <UiButton
              v-if="memoOf(selectedUser) || memoDraft.trim()"
              size="xs"
              variant="ghost"
              :disabled="savingMemo"
              @click="saveMemo('')"
            >清空</UiButton>
            <UiButton
              size="xs"
              variant="primary"
              icon="pi-check"
              :loading="savingMemo"
              :disabled="!memoDirty"
              @click="saveMemo()"
            >保存备注</UiButton>
          </div>
        </section>

        <!-- 4. Change History Timeline -->
        <section class="tk-panel-card tk-changes-card" aria-label="变动历史时间线">
          <div class="tk-panel-card__head">
            <div class="tk-panel-card__title">
              <i class="pi pi-history" aria-hidden="true"></i>
              <span>资料变动历史</span>
              <UiBadge v-if="currentChanges.length" tone="neutral" size="xs">{{ currentChanges.length }}</UiBadge>
            </div>
            <UiButton
              size="xs"
              variant="ghost"
              icon="pi-refresh"
              :loading="loadingChanges === selectedUser.userId"
              title="刷新变动历史"
              @click="loadChanges(selectedUser.userId, true)"
            >刷新</UiButton>
          </div>

          <UiChipGroup v-model="changeFilter" :options="CHANGE_TYPES" aria-label="变动类型筛选" />

          <UiStatePanel
            v-if="loadingChanges === selectedUser.userId && !changesMap.has(selectedUser.userId)"
            state="loading"
            compact
            title="正在加载变动历史..."
          />
          <UiStatePanel
            v-else-if="currentChangesErr"
            state="error"
            compact
            title="加载变动历史失败"
            :description="currentChangesErr"
            @retry="loadChanges(selectedUser.userId, true)"
          />
          <UiStatePanel
            v-else-if="!currentChanges.length"
            state="empty"
            compact
            icon="pi-inbox"
            title="暂无变动记录"
            description="简介、状态、头像或位置变动后，系统会在此记录前后对比。"
          />
          <UiStatePanel
            v-else-if="!filteredChanges.length"
            state="empty"
            compact
            icon="pi-filter"
            title="该分类暂无变动"
            description="尝试切换到「全部」查看完整记录。"
          />

          <ol v-else class="tk-timeline">
            <li v-for="c in filteredChanges" :key="c.eventId || `${c.type}-${c.createdAt}`" class="tk-change">
              <div class="tk-change__marker" aria-hidden="true"></div>
              <div class="tk-change__content">
                <div class="tk-change__head">
                  <UiBadge :tone="c.type === 'avatar' ? 'warn' : (c.type === 'status' ? 'success' : 'info')">
                    {{ CHANGE_LABEL[c.type] || c.type || '资料变动' }}
                  </UiBadge>
                  <span class="tk-change__time t-mono t-num" :title="dateTime(c.createdAt)">
                    {{ date(c.createdAt) }} {{ time(c.createdAt) }}
                  </span>
                </div>

                <!-- Avatar visual diff -->
                <div v-if="c.type === 'avatar'" class="tk-diff-avatars">
                  <div class="tk-diff-av-box">
                    <span class="tk-diff-tag">旧头像</span>
                    <button
                      v-if="c.previousAvatarImageUrl"
                      type="button"
                      class="tk-av-thumb-btn"
                      title="查看大图"
                      aria-label="查看旧头像大图"
                      @click="openPreview(c.previousAvatarImageUrl)"
                    >
                      <img :src="c.previousAvatarImageUrl" alt="旧头像" class="tk-av-thumb" loading="lazy" />
                    </button>
                    <UiAvatar v-else name="旧" shape="rounded" size="lg" />
                  </div>
                  <i class="pi pi-arrow-right tk-diff-arrow" aria-hidden="true"></i>
                  <div class="tk-diff-av-box">
                    <span class="tk-diff-tag is-new">新头像</span>
                    <button
                      v-if="c.avatarImageUrl"
                      type="button"
                      class="tk-av-thumb-btn"
                      title="查看大图"
                      aria-label="查看新头像大图"
                      @click="openPreview(c.avatarImageUrl)"
                    >
                      <img :src="c.avatarImageUrl" alt="新头像" class="tk-av-thumb" loading="lazy" />
                    </button>
                    <UiAvatar v-else name="新" shape="rounded" size="lg" />
                  </div>
                </div>

                <!-- Bio text diff -->
                <div v-else-if="c.type === 'bio'" class="tk-diff-blocks">
                  <div v-if="c.previousBio" class="tk-diff-block is-old">
                    <span class="tk-diff-block__lbl">旧</span>
                    <p>{{ c.previousBio }}</p>
                  </div>
                  <div class="tk-diff-block is-new">
                    <span class="tk-diff-block__lbl">新</span>
                    <p>{{ c.bio || '（已清空）' }}</p>
                  </div>
                </div>

                <!-- Status diff -->
                <div v-else-if="c.type === 'status'" class="tk-diff-blocks">
                  <div v-if="c.previousStatus || c.previousStatusDescription" class="tk-diff-block is-old">
                    <span class="tk-lamp" :style="{ background: statusColor(c.previousStatus) }"></span>
                    <span>{{ c.previousStatusDescription || statusText(c.previousStatus) }}</span>
                  </div>
                  <div class="tk-diff-block is-new">
                    <span class="tk-lamp" :style="{ background: statusColor(c.status) }"></span>
                    <span>{{ c.statusDescription || statusText(c.status) }}</span>
                  </div>
                </div>

                <!-- Location diff -->
                <div v-else-if="c.type === 'location'" class="tk-diff-loc">
                  <span class="tk-diff-loc__old">{{ locText(c.previousLocation, '') }}</span>
                  <i class="pi pi-arrow-right tk-diff-arrow" aria-hidden="true"></i>
                  <span
                    v-if="!isPrivateInstance(c.location) && c.worldId && c.worldName"
                    class="world-link"
                    v-clickable="() => openWorld(c.worldId)"
                  >{{ c.worldName }}</span>
                  <span v-else class="tk-diff-loc__new">{{ locText(c.location, c.worldName) }}</span>
                </div>

                <!-- Other -->
                <p v-else class="tk-diff-plain">{{ formatOtherChange(c) }}</p>
              </div>
            </li>
          </ol>
        </section>
      </div>
    </DefineInspector>

    <UiPageHeader
      title="非好友追踪"
      icon="pi-eye"
      :badge="countBadge"
      :loading="loading"
      subtitle="每小时自动巡检公开档案并记录变动"
    >
      <template #actions>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新列表" @click="load">刷新</UiButton>
        <UiButton
          icon="pi-sync"
          :loading="refreshing"
          title="手动触发全部追踪用户资料巡检（限流队列执行）"
          @click="refreshNow"
        >立即巡检</UiButton>
        <UiButton
          variant="primary"
          icon="pi-user-plus"
          @click="openAddDialog"
        >添加追踪</UiButton>
      </template>
    </UiPageHeader>

    <!-- Error / Loading -->
    <UiStatePanel
      v-if="loadErr"
      state="error"
      title="加载追踪列表失败"
      :description="loadErr + '（请求本身失败，不代表列表为空）'"
      @retry="load"
    />
    <UiStatePanel v-else-if="items === null" state="loading" title="正在加载追踪列表..." />

    <template v-else>
      <!-- KPI Summary Strip -->
      <section class="tk-kpis" aria-label="追踪概览统计">
        <UiStatCard label="追踪总数" :value="kpiTotal" icon="pi-users" tone="accent" />
        <UiStatCard label="当前在线" :value="kpiOnline" icon="pi-circle-fill" tone="success" />
        <UiStatCard label="近 7 天变动" :value="kpiRecent7d" icon="pi-bolt" tone="info" />
        <UiStatCard
          label="最近巡检"
          :value="kpiLastRefresh"
          :sub="latestRefreshTs ? dateTime(latestRefreshTs) : ''"
          icon="pi-clock"
          tone="neutral"
        />
      </section>

      <!-- Empty all state -->
      <UiStatePanel
        v-if="!items.length"
        state="empty"
        icon="pi-user-plus"
        title="暂无追踪用户"
        description="好友动态中出现过的非好友会自动加入，也可点击「添加追踪」手动指定。"
      >
        <template #actions>
          <UiButton variant="primary" icon="pi-user-plus" @click="openAddDialog">添加追踪</UiButton>
        </template>
      </UiStatePanel>

      <!-- Split Workbench -->
      <div v-else class="tk-split">
        <!-- Left Roster Rail -->
        <aside class="tk-rail" aria-label="追踪名单">
          <div class="tk-rail__head">
            <UiSearchInput
              v-model="q"
              placeholder="搜索昵称 / ID / 备注…"
              aria-label="搜索追踪用户"
            />
            <UiChipGroup v-model="rosterFilter" :options="ROSTER_FILTERS" aria-label="名单筛选" />
            <div class="tk-sort-row" role="group" aria-label="排序方式">
              <button
                v-for="opt in SORT_OPTIONS"
                :key="opt.value"
                type="button"
                class="tk-sort-btn"
                :class="{ 'is-active': sortBy === opt.value }"
                :aria-pressed="sortBy === opt.value"
                @click="sortBy = opt.value"
              >{{ opt.label }}</button>
            </div>
          </div>

          <UiStatePanel
            v-if="!filtered.length"
            state="empty"
            compact
            icon="pi-search"
            title="无匹配用户"
            description="换个关键词或筛选条件试试。"
          >
            <template #actions>
              <UiButton size="xs" icon="pi-times" @click="resetRosterFilters">重置筛选</UiButton>
            </template>
          </UiStatePanel>

          <div v-else class="tk-roster-list" role="listbox" aria-label="追踪对象列表">
            <button
              v-for="x in filtered"
              :key="x.userId"
              type="button"
              role="option"
              class="tk-roster-item"
              :class="{ 'is-selected': selectedId === x.userId }"
              :aria-selected="selectedId === x.userId"
              @click="selectUser(x)"
            >
              <UiAvatar
                :src="x.userIcon || x.avatarUrl || ''"
                :name="nameOf(x)"
                size="md"
                :status="isOnline(x.location) ? x.status : ''"
                :online="isOnline(x.location)"
              />
              <div class="tk-roster-item__body">
                <div class="tk-roster-item__top">
                  <span
                    class="tk-roster-item__name"
                    :style="{ color: trustColor(x.trustLevel) || undefined }"
                  >{{ nameOf(x) }}</span>
                  <span
                    v-if="isWithin7Days(lastChangeAt(x))"
                    class="tk-recent-dot"
                    title="近 7 天有资料变动"
                    aria-hidden="true"
                  ></span>
                  <span class="tk-roster-item__time t-num">
                    {{ lastChangeAt(x) ? reltime(lastChangeAt(x)) : '无变动' }}
                  </span>
                </div>
                <div class="tk-roster-item__sub">
                  <i v-if="memoOf(x)" class="pi pi-bookmark tk-roster-item__memo-ico" aria-hidden="true"></i>
                  <span class="ellipsis">{{ rosterPreview(x) }}</span>
                </div>
              </div>
              <i class="pi pi-chevron-right tk-roster-chev" aria-hidden="true"></i>
            </button>
          </div>
        </aside>

        <!-- Right Inspector Stage (Desktop) -->
        <section v-if="!isNarrow" class="tk-stage" aria-label="用户档案详情工作台">
          <ReuseInspector v-if="selectedUser" />
          <UiStatePanel
            v-else
            state="empty"
            icon="pi-user"
            title="选择一位追踪对象"
            description="在左侧名单点击任意用户，即可查看快照、编辑备注与变动对比。"
          />
        </section>
      </div>
    </template>

    <!-- Mobile Detail Drawer -->
    <Drawer
      v-if="isNarrow"
      v-model:visible="mobileDetailOpen"
      position="right"
      :header="selectedUser ? nameOf(selectedUser) : '追踪详情'"
      class="tk-mobile-drawer"
      :style="{ width: 'min(480px, 100vw)' }"
    >
      <ReuseInspector v-if="selectedUser" />
    </Drawer>

    <!-- Add Tracked User Modal -->
    <Dialog
      v-model:visible="addOpen"
      header="添加非好友追踪"
      :modal="true"
      :dismissable-mask="true"
      :close-on-escape="true"
      :style="{ width: 'min(520px, 94vw)' }"
    >
      <div class="tk-add-modal">
        <UiSegmented
          v-model="addMode"
          :options="[
            { value: 'search', label: '搜索用户名', icon: 'pi-search' },
            { value: 'direct', label: '输入用户 ID', icon: 'pi-id-card' },
          ]"
          aria-label="选择添加方式"
        />

        <template v-if="addMode === 'search'">
          <div class="tk-add-search-row">
            <UiSearchInput
              v-model="addQuery"
              :loading="addBusy"
              class="tk-add-search-input"
              placeholder="输入 VRChat 用户名搜索…"
              aria-label="搜索要追踪的用户"
              @update:model-value="onAddInput"
              @submit="searchUsers"
              @clear="clearAddQuery"
            />
            <UiButton variant="primary" :loading="addBusy" @click="searchUsers">搜索</UiButton>
          </div>
          <UiStatePanel
            v-if="addErr"
            state="error"
            compact
            title="用户搜索失败"
            :description="addErr"
            @retry="searchUsers"
          />
          <p v-else-if="addResults === null" class="tk-hint">输入用户名搜索 VRChat 公开账号，加入后将立即拉取一次档案快照。</p>
          <p v-else-if="!addResults.length" class="tk-hint">未找到匹配用户，可尝试切换「输入用户 ID」。</p>
          <ul v-if="addResults && addResults.length" class="tk-results">
            <li v-for="u in addResults" :key="u.id" class="tk-result">
              <UiAvatar :src="u.image || ''" :name="u.name" size="md" />
              <div class="tk-result__info">
                <strong class="tk-result__name" :title="u.name">{{ u.name }}</strong>
                <span class="tk-result__sub t-mono">{{ u.id }}{{ u.sub ? ' · ' + u.sub : '' }}</span>
              </div>
              <UiButton v-if="isTracked(u.id)" size="xs" disabled>已追踪</UiButton>
              <UiButton v-else size="xs" variant="primary" icon="pi-plus" @click="addTracked(u)">追踪</UiButton>
            </li>
          </ul>
        </template>

        <template v-else>
          <div class="tk-direct-form">
            <label class="tk-direct-label" for="tk-direct-id-input">VRChat 用户 ID（以 usr_ 开头）</label>
            <div class="tk-direct-row">
              <input
                id="tk-direct-id-input"
                v-model="directId"
                class="tk-input t-mono"
                type="text"
                placeholder="usr_xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                :aria-invalid="directErr ? 'true' : undefined"
                @input="directErr = ''"
                @keydown.enter="addDirectId"
              />
              <UiButton variant="primary" :loading="directBusy" @click="addDirectId">添加</UiButton>
            </div>
            <p v-if="directErr" class="tk-direct-err" role="alert">{{ directErr }}</p>
            <p v-else class="tk-hint">支持在搜不到用户名时直接粘贴完整用户 ID。</p>
          </div>
        </template>
      </div>
    </Dialog>
  </div>
</template>

<style scoped>
.tk-workbench { min-width: 0; }
.tk-hint { margin: 0; font-size: 12px; color: var(--text-dim); }

/* KPI Strip */
.tk-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

/* Split Workbench */
.tk-split {
  display: grid;
  grid-template-columns: 340px minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}

/* Left Roster Rail */
.tk-rail {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-width: 0;
}
.tk-rail__head {
  position: sticky;
  top: 0;
  z-index: 3;
  background: var(--surface);
  padding: 12px;
  border-bottom: 1px solid var(--border-soft);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.tk-sort-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  background: var(--surface-2);
  padding: 3px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border-soft);
}
.tk-sort-btn {
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-dim);
  font-size: 11px;
  font-weight: 600;
  padding: 5px 4px;
  border-radius: var(--r-xs);
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
.tk-sort-btn:hover { color: var(--text); }
.tk-sort-btn.is-active {
  background: var(--surface);
  color: var(--text);
  border-color: var(--border-strong);
  box-shadow: 0 1px 2px var(--shadow-soft);
}

.tk-roster-list {
  display: flex;
  flex-direction: column;
}
.tk-roster-list > * { flex-shrink: 0; }
.tk-roster-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: none;
  border-bottom: 1px solid var(--border-soft);
  background: transparent;
  text-align: left;
  cursor: pointer;
  position: relative;
  transition: background 0.12s ease;
}
.tk-roster-item:last-child { border-bottom: none; }
.tk-roster-item:hover { background: var(--surface-2); }
.tk-roster-item.is-selected {
  background: color-mix(in srgb, var(--accent) 10%, var(--surface-2));
}
.tk-roster-item.is-selected::before {
  content: '';
  position: absolute;
  left: 0;
  top: 6px;
  bottom: 6px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
}
.tk-roster-item__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tk-roster-item__top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.tk-roster-item__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}
.tk-recent-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--info);
  flex: none;
}
.tk-roster-item__time {
  font-size: 11px;
  color: var(--text-dim);
  flex: none;
}
.tk-roster-item__sub {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-2);
  min-width: 0;
}
.tk-roster-item__memo-ico {
  font-size: 10.5px;
  color: var(--accent);
  flex: none;
}
.tk-roster-chev {
  display: none;
  font-size: 12px;
  color: var(--text-dim);
  flex: none;
}

/* Right Inspector Stage */
.tk-stage {
  min-width: 0;
}
.tk-inspector {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.tk-hero {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  padding: 14px 16px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.tk-hero__id {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex: 1 1 240px;
}
.tk-hero__meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.tk-hero__title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.tk-hero__name {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--text);
  overflow-wrap: anywhere;
}
.tk-hero__uid-row {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.tk-hero__uid {
  font-size: 11.5px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tk-hero__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

/* Facts Bar */
.tk-facts-bar {
  margin: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  padding: 10px 14px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px 14px;
}
.tk-fact {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.tk-fact dt {
  font-size: 11px;
  color: var(--text-dim);
}
.tk-fact dd {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tk-fact dd > .world-link {
  display: block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Memo & Timeline Panel Cards */
.tk-panel-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tk-panel-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tk-panel-card__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text);
}
.tk-panel-card__title .pi { color: var(--accent); font-size: 13px; }

.tk-memo-input {
  width: 100%;
  resize: vertical;
  min-height: 54px;
  padding: 8px 10px;
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
}
.tk-memo-input:focus {
  outline: none;
  border-color: var(--accent);
}
.tk-memo-card__actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

/* Change History Timeline */
.tk-timeline {
  list-style: none;
  margin: 0;
  padding: 0 0 0 8px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.tk-change {
  display: flex;
  gap: 12px;
  position: relative;
  padding-left: 12px;
  border-left: 2px solid var(--border);
}
.tk-change__marker {
  position: absolute;
  left: -6px;
  top: 4px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--accent);
  border: 2px solid var(--surface);
}
.tk-change__content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  padding: 10px 12px;
}
.tk-change__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.tk-change__time { font-size: 11.5px; color: var(--text-dim); }

.tk-diff-avatars {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.tk-diff-av-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.tk-diff-tag {
  font-size: 10.5px;
  color: var(--text-dim);
  font-weight: 600;
}
.tk-diff-tag.is-new { color: var(--accent); }
.tk-av-thumb-btn {
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--surface);
  overflow: hidden;
  cursor: zoom-in;
  display: block;
}
.tk-av-thumb {
  width: 64px;
  height: 48px;
  object-fit: cover;
  display: block;
}
.tk-diff-arrow { color: var(--text-dim); font-size: 12px; flex: none; }

.tk-diff-blocks {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tk-diff-block {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 9px;
  border-radius: var(--r-sm);
  font-size: 12.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.tk-diff-block p { margin: 0; white-space: pre-wrap; }
.tk-diff-block.is-old {
  background: color-mix(in srgb, var(--danger) 8%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--danger) 24%, var(--border-soft));
  color: var(--text-2);
}
.tk-diff-block.is-new {
  background: color-mix(in srgb, var(--ok) 8%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--ok) 26%, var(--border-soft));
  color: var(--text);
}
.tk-diff-block__lbl {
  font-size: 10.5px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: var(--r-xs);
  background: var(--surface-3);
  color: var(--text-2);
  flex: none;
}
.tk-lamp {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  flex: none;
  margin-top: 3px;
  border: 1px solid var(--border-strong);
}

.tk-diff-loc {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12.5px;
}
.tk-diff-loc__old { color: var(--text-dim); text-decoration: line-through; }
.tk-diff-loc__new { color: var(--text); font-weight: 600; }
.tk-diff-plain { margin: 0; font-size: 12px; color: var(--text-2); overflow-wrap: anywhere; }

/* Add Modal */
.tk-add-modal {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.tk-add-search-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tk-add-search-input { flex: 1; min-width: 0; }
.tk-results {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 280px;
  overflow-y: auto;
}
.tk-results > * { flex-shrink: 0; }
.tk-result {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border-soft);
  background: var(--surface-2);
}
.tk-result__info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.tk-result__name { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tk-result__sub { font-size: 11px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.tk-direct-form { display: flex; flex-direction: column; gap: 8px; }
.tk-direct-label { font-size: 12px; font-weight: 600; color: var(--text-2); }
.tk-direct-row { display: flex; align-items: center; gap: 8px; }
.tk-input {
  flex: 1;
  min-width: 0;
  height: 34px;
  padding: 0 10px;
  font-size: 12.5px;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
}
.tk-input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tk-direct-err { margin: 0; font-size: 12px; color: var(--danger); }

/* Mobile <= 860px */
@media (max-width: 860px) {
  .tk-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .tk-split { grid-template-columns: 1fr; }
  .tk-stage { display: none; }
  .tk-roster-list { max-height: none; }
  .tk-roster-item { padding: 12px 14px; }
  .tk-roster-chev { display: inline-flex; }
}
</style>
