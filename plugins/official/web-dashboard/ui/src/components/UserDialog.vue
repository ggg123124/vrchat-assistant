<script setup>
// UserDialog: user profile modal bound to store.userModal.
// Data: /api/dashboard/user-profile (aggregate), /friend-events, /pair-screen (all loaded in parallel, non-blocking).
import { ref, computed, watch } from 'vue';
import { createSeqGuard } from '../utils/seq-guard.js';
import { store, closeUser, openWorld, openGroup, copyText, openPreview, toggleWatch } from '../store.js';
import { get, post } from '../api.js';
import { trustColor, trustName, locLabelFull, parseLoc, parseTs, statusLabels, fmtMin, time, date, platformLabel } from '../utils.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import { STATUS_COLORS } from '../composables/useFriendGroups.js';
import UiButton from './ui/UiButton.vue';
import UiSegmented from './ui/UiSegmented.vue';
import UiAvatar from './ui/UiAvatar.vue';
import UiBadge from './ui/UiBadge.vue';
import UiStatePanel from './ui/UiStatePanel.vue';
import UiFactList from './ui/UiFactList.vue';
import TrustBadge from './TrustBadge.vue';

const visible = computed({
  get: () => !!store.userModal,
  set: (v) => { if (!v) closeUser(); },
});

const user = computed(() => store.userModal || {});
const activeTab = ref('info');

// Every field the template reads from the profile aggregate has an empty default here.
// profile is never null: a null profile made every tab throw a TypeError on bare access.
const EMPTY_PROFILE = {
  representedGroup: '',
  mutualFriendCount: 0,
  mutualGroupCount: 0,
  mutualFriends: [],
  mutualGroups: [],
  groups: [],
  worlds: [],
  avatars: [],
  favoriteWorlds: [],
  avatarName: '',
};
const profile = ref({ ...EMPTY_PROFILE });
const loading = ref(false);
const loadErr = ref('');
const events = ref(null);
const eventsError = ref('');
const pair = ref(null);
const pairError = ref('');

const pUser = computed(() => (profile.value && profile.value.user) || {});
const pStats = computed(() => (profile.value && profile.value.stats) || {});
const pLocal = computed(() => (profile.value && profile.value.localFriend) || {});

// Non-friends get a reduced dialog. The viewer is treated as a friend of self.
// store.friends is a capped display cache, so the authoritative sources are the
// profile's localFriend and user.isFriend as well.
const isFriend = computed(() => !!(store.friends || []).find((f) => f.userId === user.value.userId)
  || (store.me && store.me.userId === user.value.userId)
  || !!(profile.value && (profile.value.localFriend || (profile.value.user && profile.value.user.isFriend))));

const displayName = computed(() => user.value.displayName || pUser.value.displayName || '?');
const titleKey = computed(() => user.value.userId || 'dialog');
const nickname = computed(() => (user.value.userId && store.nicknameMap[user.value.userId]) || '');

const favTotal = computed(() => (profile.value && Array.isArray(profile.value.favoriteWorlds)
  ? profile.value.favoriteWorlds.reduce((s, g) => s + (g.worlds ? g.worlds.length : 0), 0) : 0));
function favVisTone(v) {
  if (v === 'public') return 'success';
  if (v === 'friends') return 'info';
  return 'warn';
}
function favVisLabel(v) {
  return v === 'public' ? '公开' : v === 'friends' ? '好友可见' : '私密';
}
function favVisIcon(v) {
  return v === 'public' ? 'pi-globe' : v === 'friends' ? 'pi-users' : 'pi-lock';
}

// Favorite friend (favorite-add / favorite-remove, type=friend; store.favFriendIds drives the state).
const isFavFriend = computed(() => !!user.value.userId && store.favFriendIds.has(user.value.userId));
const favLoading = ref(false);
async function onToggleFavFriend() {
  if (favLoading.value || !user.value.userId || !isFriend.value) return;
  favLoading.value = true;
  try {
    if (isFavFriend.value) {
      // Removing a favorite cannot be undone on the cloud side: ask first.
      if (!await confirm({ message: '确认取消收藏该好友？不可恢复。', header: '取消收藏', acceptLabel: '取消收藏' })) return;
      const r = await post('/api/dashboard/favorite-remove', { type: 'friend', id: user.value.userId });
      if (r && r.ok) {
        store.favFriendIds = new Set([...store.favFriendIds].filter((x) => x !== user.value.userId));
        toast('已取消收藏好友', 'success');
      } else toast((r && r.error) || '取消失败', 'error');
    } else {
      const r = await post('/api/dashboard/favorite-add', { type: 'friend', id: user.value.userId });
      if (r && r.ok) {
        store.favFriendIds = new Set([...store.favFriendIds, user.value.userId]);
        toast('已收藏好友', 'success');
      } else toast((r && r.error) || '收藏失败', 'error');
    }
  } catch (e) {
    toast((isFavFriend.value ? '取消收藏失败：' : '收藏失败：') + (e.message || e), 'error');
  } finally {
    favLoading.value = false;
  }
}

// Tracking for non-friends (reuses /api/dashboard/tracked).
const isTrackedUser = computed(() => store.trackedIds.has(user.value.userId));
const trackLoading = ref(false);
async function onToggleTracked() {
  if (trackLoading.value || !user.value.userId || isFriend.value) return;
  trackLoading.value = true;
  try {
    if (isTrackedUser.value) {
      const r = await post('/api/dashboard/tracked/remove', { userId: user.value.userId });
      if (!r || r.error || r.ok === false || r.success === false) throw new Error((r && r.error) || '操作失败');
      store.trackedIds = new Set([...store.trackedIds].filter((x) => x !== user.value.userId));
      toast('已移除追踪', 'success');
    } else {
      const r = await post('/api/dashboard/tracked', { userId: user.value.userId, displayName: user.value.displayName || '' });
      if (!r || r.error || r.ok === false || r.success === false) throw new Error((r && r.error) || '操作失败');
      store.trackedIds = new Set([...store.trackedIds, user.value.userId]);
      toast('已添加追踪，正在拉取资料…', 'success');
    }
  } catch (e) {
    toast((isTrackedUser.value ? '移除追踪失败：' : '添加追踪失败：') + (e.message || e), 'error');
  } finally {
    trackLoading.value = false;
  }
}

// Watchlist: linked with the "watched only" filter of the feed page.
const isWatched = computed(() => store.watchlistIds.has(user.value.userId));
const watchLoading = ref(false);
async function onToggleWatch() {
  if (watchLoading.value || !user.value.userId) return;
  watchLoading.value = true;
  try {
    const msg = await toggleWatch(user.value.userId, displayName.value || user.value.userId);
    if (msg) toast(msg, msg.includes('失败') ? 'error' : 'success');
  } finally {
    watchLoading.value = false;
  }
}

const avatarUrl = computed(() => user.value.userIcon || user.value.avatarUrl || pUser.value.currentAvatarThumbnailImageUrl || pUser.value.currentAvatarImageUrl || '');
const trustLevel = computed(() => {
  // Local record first, then derive from API tags. Tags are cumulative
  // (basic -> known -> trusted -> veteran), so the highest rank wins.
  const lt = pLocal.value.trustLevel;
  if (lt) return lt;
  const RANK = { basic: 1, known: 2, trusted: 3, veteran: 4, legend: 5 };
  const hits = (pUser.value.tags || []).map((x) => String(x)).filter((x) => x.startsWith('system_trust_'));
  const best = hits.sort((a, b) => (RANK[b.replace('system_trust_', '')] || 0) - (RANK[a.replace('system_trust_', '')] || 0))[0];
  return best ? String(best) : '';
});
const trustNameText = computed(() => trustName(trustLevel.value));

// Nickname: local alias stored through /api/dashboard/nickname (empty string clears it).
const nickDraft = ref('');
const nickSaving = ref(false);
async function saveNickname() {
  if (nickSaving.value || !user.value.userId) return;
  nickSaving.value = true;
  const uid = user.value.userId;
  const name = nickDraft.value.trim();
  try {
    const r = await post('/api/dashboard/nickname', { userId: uid, displayName: displayName.value, nickname: name });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '保存失败');
    const next = { ...store.nicknameMap };
    if (name) next[uid] = name;
    else delete next[uid];
    store.nicknameMap = next;
    if (user.value.userId !== uid) return;
    nickDraft.value = name;
    toast(name ? '昵称已保存' : '昵称已清除', 'success');
  } catch (e) {
    if (user.value.userId === uid) toast('昵称保存失败：' + (e.message || e), 'error');
  } finally {
    nickSaving.value = false;
  }
}

// Tracked memo (non-friends): edited in place, saved through /api/dashboard/tracked/memo.
const memoDraft = ref('');
const memoSaving = ref(false);
watch(() => profile.value && profile.value.trackedMemo, (v) => { memoDraft.value = v || ''; }, { immediate: true });
async function saveMemo() {
  if (memoSaving.value || !user.value.userId) return;
  memoSaving.value = true;
  const uid = user.value.userId;
  const memo = memoDraft.value;
  try {
    const r = await post('/api/dashboard/tracked/memo', { userId: uid, memo });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '保存失败');
    if (user.value.userId !== uid) return;
    // The server answers { ok: true, updated: false } when the row was removed concurrently.
    // Judge by `updated`, otherwise a silent no-op would be reported as saved.
    if (r.updated === false) { toast('该用户已不在追踪列表，备注未生效', 'info'); return; }
    if (profile.value) profile.value.trackedMemo = memo;
    toast('备注已保存', 'success');
  } catch (e) {
    if (user.value.userId === uid) toast('备注保存失败：' + (e.message || e), 'error');
  } finally {
    memoSaving.value = false;
  }
}

const statusValue = computed(() => pUser.value.status || pLocal.value.status || '');
const statusText = computed(() => {
  if (pUser.value.statusDescription) return pUser.value.statusDescription;
  if (statusValue.value) return statusLabels[statusValue.value] || statusValue.value;
  return '离线';
});
const statusDotColor = computed(() => STATUS_COLORS[statusValue.value] || 'var(--status-offline)');
const isOnline = computed(() => !!pLocal.value.isOnline || pUser.value.state === 'online');
const location = computed(() => pLocal.value.location || pUser.value.location || '');
const instanceName = computed(() => ((isOnline.value && location.value && location.value.includes(':')) ? locLabelFull(location.value) : ''));
const currentWorldId = computed(() => {
  const uw = String(user.value.worldId || '');
  if (uw.startsWith('wrld_')) return uw;
  const p = parseLoc(location.value);
  return (p && p.worldId && p.worldId.startsWith('wrld_')) ? p.worldId : '';
});
const bio = computed(() => pUser.value.bio || pLocal.value.bio || '');
const onlineFriends = computed(() => pStats.value.onlineFriends || 0);

function fmtDur(ms) {
  if (!ms || ms <= 0) return '-';
  const m = Math.floor(ms / 60000);
  if (m < 1) return '不足 1 分钟';
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  return `${h} 小时 ${m % 60} 分钟`;
}
function ago(iso) {
  if (!iso) return '-';
  const ts = parseTs(iso).getTime();
  if (!Number.isFinite(ts)) return '-';
  const diff = Date.now() - ts;
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时`;
  return `${Math.floor(diff / 86400000)} 天`;
}
const dateTime = (s) => (s ? `${date(s)} ${time(s)}` : '-');
const dash = (v) => (v === undefined || v === null || v === '' ? '-' : v);

function openAvatarImage(a) {
  // Must go through openPreview: assigning store.previewUrl directly skips the focus stack push,
  // so closing the preview would pop the parent dialog's focus entry instead.
  if (a) openPreview(a.imageUrl || a.thumbnailImageUrl || '');
}
function hideImg(e) { e.target.style.display = 'none'; }

// Fact rows (rendered by UiFactList, one list per group).
const profileFacts = computed(() => [
  profile.value.avatarName
    ? { key: 'avatar', label: '正在使用的模型', linkText: profile.value.avatarName }
    : { label: '正在使用的模型', value: '-' },
]);
const statFacts = computed(() => {
  if (!isFriend.value) return [{ label: '上次资料变化', value: ago(pStats.value.lastActivity) }];
  return [
    { label: '最后见面时间', value: dateTime(pStats.value.lastMeet) },
    { label: '见面的次数', value: dash(pStats.value.meetCount) },
    { label: '一起游玩的时长', value: fmtDur(pStats.value.timeSpentMs) },
    { label: '本次在线时长', value: fmtDur(pStats.value.currentOnlineMs) },
    { label: '上次资料变化', value: ago(pStats.value.lastActivity) },
    { label: '上线次数', value: dash(pStats.value.joinCount) },
  ];
});
const accountFacts = computed(() => {
  const rows = [{ label: '账号创建日期', value: pStats.value.dateJoined || '-' }];
  if (isFriend.value) rows.push({ label: '添加为好友的时间', value: pStats.value.dateFriended ? date(pStats.value.dateFriended) : '-' });
  rows.push({ label: '是否允许克隆模型', value: pStats.value.allowAvatarCopying ? '允许' : '不允许' });
  return rows;
});
const presenceFacts = computed(() => {
  const u = user.value;
  const rows = [];
  if (u.platform) rows.push({ label: '平台', value: platformLabel(u.platform) });
  if (u.pronouns) rows.push({ label: '代词', value: u.pronouns });
  if (u.isOnline && u.lastOnline) rows.push({ label: '本次上线时间', value: dateTime(u.lastOnline) });
  if (!u.isOnline && u.lastOffline) rows.push({ label: '上次下线时间', value: dateTime(u.lastOffline) });
  if (!u.isOnline && u.lastSeen) rows.push({ label: '最后活跃', value: dateTime(u.lastSeen) });
  return rows;
});
const idFacts = computed(() => [{ label: '玩家 ID', value: user.value.userId, mono: true, copyable: true }]);
function onFactClick(item) {
  if (item && item.key === 'avatar') openPreview(pUser.value.currentAvatarImageUrl || pUser.value.currentAvatarThumbnailImageUrl || '');
}

// Tab strip. Created worlds / created avatars are only available for friends.
const tabOptions = computed(() => {
  const p = profile.value;
  const opts = [
    { value: 'info', label: '概览' },
    { value: 'pair', label: '同框历史' },
    { value: 'activity', label: '近期动态' },
    { value: 'groups', label: '群组', count: p.groups.length || null },
  ];
  const worldCount = (isFriend.value ? p.worlds.length : 0) + favTotal.value;
  opts.push({ value: 'worlds', label: '世界', count: worldCount || null });
  if (isFriend.value) opts.push({ value: 'avatars', label: '模型', count: p.avatars.length || null });
  opts.push({ value: 'json', label: '原始 JSON' });
  return opts;
});
watch(tabOptions, (opts) => {
  if (!opts.some((o) => o.value === activeTab.value)) activeTab.value = 'info';
});

// ---- Data loading ----
// Race protection: when the dialog switches subject quickly, a slow response for A must not
// land in B. createSeqGuard rejects out-of-order responses (sequence) and subject changes (userId key).
const profileGuard = createSeqGuard();
async function loadProfile() {
  if (!user.value.userId) return;
  const rec = profileGuard.begin(user.value.userId);
  loading.value = true;
  loadErr.value = '';
  profile.value = { ...EMPTY_PROFILE };
  try {
    const d = await get(`/api/dashboard/user-profile?userId=${encodeURIComponent(rec.key)}`, 60000);
    if (!profileGuard.isCurrent(rec) || user.value.userId !== rec.key) return;
    if (d && d.error) { loadErr.value = String(d.error); }
    // Merge with defaults: some branches (non-friend, privacy restricted) omit fields.
    else profile.value = { ...EMPTY_PROFILE, ...(d || {}) };
  } catch (e) {
    if (!profileGuard.isCurrent(rec) || user.value.userId !== rec.key) return;
    loadErr.value = '加载失败：' + (e.message || e);
  } finally {
    if (profileGuard.isCurrent(rec)) loading.value = false;
  }
}

// /api/dashboard/pair-screen: how often the viewer shared an instance with this user in 30 days.
// pairSeq is bumped on every subject switch so a late answer for the previous user is dropped.
let pairSeq = 0;
async function loadPair() {
  if (!user.value.userId) return;
  const mySeq = ++pairSeq;
  pairError.value = '';
  try {
    const d = await get(`/api/dashboard/pair-screen?userId=${encodeURIComponent(user.value.userId)}&days=30`);
    if (mySeq !== pairSeq) return;
    if (d && d.error) pairError.value = String(d.error);
    else if (d) pair.value = d;
  } catch (e) {
    if (mySeq !== pairSeq) return;
    pairError.value = '同屏统计加载失败：' + ((e && e.message) || e);
  }
}

const eventsGuard = createSeqGuard();
async function loadEvents() {
  if (events.value || !user.value.userId) return;
  const rec = eventsGuard.begin(user.value.userId);
  eventsError.value = '';
  try {
    const d = await get(`/api/dashboard/friend-events?userId=${encodeURIComponent(rec.key)}&limit=20`);
    if (!eventsGuard.isCurrent(rec) || user.value.userId !== rec.key) return;
    if (d && d.error) { eventsError.value = String(d.error); return; }
    events.value = (d && d.events) || [];
  } catch (e) {
    if (!eventsGuard.isCurrent(rec) || user.value.userId !== rec.key) return;
    // A failure never becomes an empty list: events stays unset and the error panel is shown.
    eventsError.value = '好友事件加载失败：' + ((e && e.message) || e);
  }
}

const joining = ref(false);
async function openJoin() {
  // Entry guard: repeated clicks would send repeated join requests.
  if (joining.value) return;
  joining.value = true;
  try {
    const d = await post('/api/dashboard/invite-request', { userId: user.value.userId });
    toast(
      d && d.ok ? '已发送加入请求' : ('发送请求失败：' + ((d && d.error) || '后端未返回原因') + '（可稍后重试；若持续失败，检查登录态或对方是否接收邀请）'),
      d && d.ok ? 'success' : 'error',
    );
  } catch (e) {
    toast('发送请求失败：' + (e.message || e), 'error');
  } finally {
    joining.value = false;
  }
}

watch(activeTab, (t) => {
  if (t === 'activity') { loadEvents(); loadPair(); }
  if (t === 'pair' && !pair.value) loadPair();
});
watch(() => store.userModal, (v) => {
  if (!v) return;
  activeTab.value = 'info';
  events.value = null;
  pair.value = null;
  pairSeq += 1;
  nickDraft.value = (v.userId && store.nicknameMap[v.userId]) || '';
  loadProfile();
  loadEvents();
  loadPair();
});

function nameOf(u) { return store.nicknameMap[u.userId || u.id] || u.displayName || '?'; }
function openMutual(f) {
  store.userModal = { userId: f.id, displayName: f.displayName, avatarUrl: f.avatarUrl };
}
function eventTypeLabel(t) {
  const m = { 'friend-online': '上线', 'friend-offline': '离线', 'friend-location': '位置', 'friend-active': '状态', 'friend-update': '资料' };
  return m[t] || t;
}
const rawJson = computed(() => {
  if (!profile.value) return '';
  return JSON.stringify({ user: pUser.value, localFriend: pLocal.value, stats: pStats.value }, null, 2);
});
</script>

<template>
  <Dialog v-model:visible="visible" :dismissable-mask="true" :modal="true" :close-on-escape="true" :maximizable="!store.isMobile" :style="{ width: 'min(720px, 92vw)' }" :aria-labelledby="'ud-title-' + titleKey">
    <template #header>
      <div class="ud-hero">
        <UiAvatar :src="avatarUrl" :name="displayName" size="xl" />
        <div class="ud-hero__main">
          <div class="ud-hero__name">
            <b :id="'ud-title-' + titleKey" class="ud-hero__title" :title="displayName" :style="{ color: trustColor(trustNameText || trustLevel) }">{{ displayName }}</b>
            <TrustBadge v-if="trustNameText" :level="trustNameText" />
            <UiBadge v-if="onlineFriends" icon="pi-users" title="在线好友数">{{ onlineFriends }}</UiBadge>
            <i v-if="loading" class="pi pi-spin pi-spinner ud-hero__spin" role="status" aria-label="资料加载中"></i>
          </div>
          <div v-if="nickname" class="ud-hero__nick">昵称：{{ nickname }}</div>
          <div class="ud-hero__status">
            <span class="ud-dot" :style="{ background: statusDotColor }" aria-hidden="true"></span>
            <span>{{ statusText }}</span>
            <span v-if="instanceName" class="ud-dim">· {{ instanceName }}</span>
            <span v-else-if="!isOnline" class="ud-dim">· 离线</span>
          </div>
          <div v-if="profile.representedGroup" class="ud-hero__group ud-link" title="查看群组" v-clickable="() => openGroup(profile.representedGroup.id)">
            <i class="pi pi-shield" aria-hidden="true"></i>展示群组：{{ profile.representedGroup.name }} ({{ profile.representedGroup.memberCount }})
          </div>
        </div>
      </div>
    </template>

    <div class="ud-body">
      <div v-if="user.userId" class="ud-actions">
        <UiButton v-if="isOnline" variant="primary" icon="pi-send" :loading="joining" @click="openJoin">请求加入</UiButton>
        <UiButton :variant="isWatched ? 'danger' : 'outline'" :icon="isWatched ? 'pi-eye-slash' : 'pi-eye'" :loading="watchLoading" @click="onToggleWatch">{{ isWatched ? '取消关注' : '关注' }}</UiButton>
        <template v-if="!loading && !loadErr">
          <UiButton v-if="!isFriend" :variant="isTrackedUser ? 'danger' : 'outline'" :icon="isTrackedUser ? 'pi-user-minus' : 'pi-user-plus'" :loading="trackLoading" @click="onToggleTracked">{{ isTrackedUser ? '取消追踪' : '追踪' }}</UiButton>
          <UiButton v-if="isFriend" :variant="isFavFriend ? 'secondary' : 'outline'" :icon="isFavFriend ? 'pi-star-fill' : 'pi-star'" :loading="favLoading" @click="onToggleFavFriend">{{ isFavFriend ? '取消收藏' : '收藏好友' }}</UiButton>
        </template>
        <UiButton variant="ghost" icon="pi-copy" @click="copyText(user.userId)">复制 ID</UiButton>
      </div>

      <UiStatePanel v-if="loadErr" state="error" title="资料加载失败" :description="loadErr" compact @retry="loadProfile" />
      <UiStatePanel v-else-if="loading" state="loading" title="正在加载资料..." compact />

      <template v-else>
        <div class="ud-tabs">
          <UiSegmented v-model="activeTab" :options="tabOptions" aria-label="用户资料分栏" />
        </div>

        <!-- Overview -->
        <section v-if="activeTab === 'info'" class="ud-panel" role="tabpanel">
          <div v-if="!isFriend" class="ud-note"><i class="pi pi-info-circle" aria-hidden="true"></i>非好友：创建的世界和模型列表不可见（群组、共同好友已可查看）</div>
          <div v-if="isOnline && instanceName" class="ud-loc">
            <i class="pi pi-map-marker" aria-hidden="true"></i>
            <button v-if="currentWorldId" type="button" class="ud-link ud-linkbtn" @click="openWorld(currentWorldId)">{{ instanceName }}</button>
            <span v-else>{{ instanceName }}</span>
            <span v-if="pStats.currentOnlineMs" class="ud-dim">· 本次在线 {{ fmtDur(pStats.currentOnlineMs) }}</span>
          </div>
          <div v-if="bio" class="ud-bio">{{ bio }}</div>

          <h4 class="ud-sec">资料</h4>
          <UiFactList :items="profileFacts" :columns="2" @item-click="onFactClick" />
          <h4 class="ud-sec">游玩统计</h4>
          <UiFactList :items="statFacts" :columns="2" />
          <h4 class="ud-sec">账号</h4>
          <UiFactList :items="accountFacts" :columns="2" />
          <UiFactList :items="idFacts" :columns="1" />
          <template v-if="presenceFacts.length">
            <h4 class="ud-sec">在线状态</h4>
            <UiFactList :items="presenceFacts" :columns="2" />
          </template>

          <h4 class="ud-sec">本地备注</h4>
          <div class="ud-edit">
            <label class="ud-edit__label" :for="'ud-nick-' + titleKey">本地昵称</label>
            <input :id="'ud-nick-' + titleKey" v-model="nickDraft" class="ud-input" placeholder="给这个人起个昵称（留空清除）" maxlength="64" @keydown.enter="saveNickname" />
            <UiButton variant="primary" :loading="nickSaving" @click="saveNickname">保存</UiButton>
          </div>
          <div v-if="!isFriend" class="ud-edit">
            <label class="ud-edit__label" :for="'ud-memo-' + titleKey">追踪备注</label>
            <input :id="'ud-memo-' + titleKey" v-model="memoDraft" class="ud-input" placeholder="给这个人加个备注..." aria-label="给这位玩家加备注" @keydown.enter="saveMemo" />
            <UiButton variant="primary" :loading="memoSaving" @click="saveMemo">保存</UiButton>
          </div>
        </section>

        <!-- Shared-instance history + mutual relations -->
        <section v-else-if="activeTab === 'pair'" class="ud-panel" role="tabpanel">
          <div v-if="pair && pair.matchCount" class="ud-pair">
            <i class="pi pi-users" aria-hidden="true"></i>
            <span>最近 30 天同屏 <b>{{ pair.matchCount }}</b> 次 · 共 <b>{{ fmtMin(pair.totalMinutes) }}</b><span v-if="pair.worlds && pair.worlds.length"> · {{ pair.worlds.slice(0, 3).join('、') }}</span></span>
          </div>
          <UiStatePanel v-else-if="pairError" state="error" title="同屏统计加载失败" :description="pairError" compact @retry="loadPair" />
          <UiStatePanel v-else-if="pair" state="empty" icon="pi-users" title="最近 30 天没有同屏记录" compact />
          <UiStatePanel v-else state="loading" title="正在加载同屏统计..." compact />

          <h4 class="ud-sec">共同好友<span v-if="profile.mutualFriendCount" class="ud-dim"> ({{ profile.mutualFriendCount }})</span></h4>
          <UiStatePanel v-if="!profile.mutualFriends.length" state="empty" icon="pi-users" title="暂无共同好友" description="VRChat 只返回你们共有的好友（对方需开启共享好友列表）" compact />
          <div v-else class="ud-list">
            <div v-for="f in profile.mutualFriends" :key="f.id" class="ud-row" v-clickable="() => openMutual(f)">
              <UiAvatar :src="f.avatarUrl" :name="f.displayName" size="sm" />
              <span class="ud-row__name">{{ nameOf(f) }}</span>
            </div>
          </div>

          <h4 class="ud-sec">共同群组<span v-if="profile.mutualGroupCount" class="ud-dim"> ({{ profile.mutualGroupCount }})</span></h4>
          <UiStatePanel v-if="!profile.mutualGroups || !profile.mutualGroups.length" state="empty" icon="pi-shield" title="暂无共同群组" description="你们没有同时加入的群组" compact />
          <div v-else class="ud-list">
            <div v-for="g in profile.mutualGroups" :key="g.id" class="ud-row" v-clickable="() => openGroup(g.id)">
              <span class="ud-row__name">{{ g.name }}</span>
              <small v-if="g.memberCount" class="ud-dim ud-row__end">{{ g.memberCount }} 成员</small>
            </div>
          </div>
        </section>

        <!-- Recent events -->
        <section v-else-if="activeTab === 'activity'" class="ud-panel" role="tabpanel">
          <UiStatePanel v-if="eventsError" state="error" title="好友事件加载失败" :description="eventsError" compact @retry="loadEvents" />
          <UiStatePanel v-else-if="!events" state="loading" title="正在加载动态..." compact />
          <UiStatePanel v-else-if="!events.length" state="empty" icon="pi-clock" title="暂无活动记录" description="对方与你互动、或上线后会自动累积" compact />
          <ul v-else class="ud-events">
            <li v-for="e in events" :key="e.eventId" class="ud-event">
              <span class="ud-event__time t-mono">{{ date(e.createdAt) }} {{ time(e.createdAt) }}</span>
              <UiBadge>{{ eventTypeLabel(e.type) }}</UiBadge>
              <span class="ud-event__sum">{{ e.summary || '' }}<span v-if="e.worldName"> · {{ e.worldName }}</span></span>
            </li>
          </ul>
        </section>

        <!-- Groups -->
        <section v-else-if="activeTab === 'groups'" class="ud-panel" role="tabpanel">
          <UiStatePanel v-if="!profile.groups.length" state="empty" icon="pi-users" title="暂未加入群组" description="对方没有公开的群组成员身份" compact />
          <div v-else class="ud-list">
            <div v-for="g in profile.groups" :key="g.id" class="ud-row" v-clickable="() => openGroup(g.id)">
              <UiAvatar :src="g.iconUrl" :name="g.name" size="sm" shape="rounded" />
              <span class="ud-row__name">{{ g.name }} <small class="ud-dim">({{ g.memberCount }}人)</small></span>
              <UiBadge v-if="g.isRepresenting" tone="warn">展示</UiBadge>
            </div>
          </div>
        </section>

        <!-- Worlds: created (friends only) + public favorites -->
        <section v-else-if="activeTab === 'worlds'" class="ud-panel" role="tabpanel">
          <template v-if="isFriend">
            <h4 class="ud-sec">创建的世界<span v-if="profile.worlds.length" class="ud-dim"> ({{ profile.worlds.length }})</span></h4>
            <UiStatePanel v-if="!profile.worlds.length" state="empty" icon="pi-globe" title="暂无创建的世界" description="对方未公开创建的世界" compact />
            <div v-else class="ud-grid">
              <button v-for="w in profile.worlds" :key="w.id" type="button" class="ud-card" @click="openWorld(w.id)">
                <img v-if="w.imageUrl" :src="w.imageUrl" class="ud-card__img" :alt="w.name || '世界封面'" loading="lazy" @error="hideImg" />
                <span v-else class="ud-card__img ud-card__img--empty"><i class="pi pi-globe" aria-hidden="true"></i></span>
                <span class="ud-card__info">
                  <b class="ud-ellipsis" :title="w.name">{{ w.name }}</b>
                  <span class="ud-dim ud-card__sub">
                    <span><i class="pi pi-heart" aria-hidden="true"></i>{{ w.favorites }}</span>
                    <span><i class="pi pi-eye" aria-hidden="true"></i>{{ w.visits }}</span>
                  </span>
                </span>
              </button>
            </div>
          </template>

          <h4 class="ud-sec">收藏的世界<span v-if="favTotal" class="ud-dim"> ({{ favTotal }})</span></h4>
          <UiStatePanel v-if="!profile.favoriteWorlds || !profile.favoriteWorlds.length" state="empty" icon="pi-lock" title="未公开收藏" description="VRChat 只返回公开或好友可见的收藏夹" compact />
          <div v-else>
            <div v-for="g in profile.favoriteWorlds" :key="g.name" class="ud-fav">
              <div class="ud-fav__head">
                <i class="pi pi-bookmark" aria-hidden="true"></i>
                <span>{{ g.name }}</span>
                <UiBadge :tone="favVisTone(g.visibility)" :icon="favVisIcon(g.visibility)">{{ favVisLabel(g.visibility) }}</UiBadge>
                <span class="ud-dim ud-fav__count">{{ g.worlds ? g.worlds.length : 0 }}</span>
              </div>
              <div class="ud-grid">
                <button v-for="w in g.worlds" :key="w.worldId || w.name" type="button" class="ud-card" @click="openWorld(w.worldId)">
                  <img v-if="w.imageUrl" :src="w.imageUrl" class="ud-card__img" :alt="w.name || '世界封面'" loading="lazy" @error="hideImg" />
                  <span v-else class="ud-card__img ud-card__img--empty"><i class="pi pi-globe" aria-hidden="true"></i></span>
                  <span class="ud-card__info">
                    <b class="ud-ellipsis" :title="w.name">{{ w.name }}</b>
                    <span class="ud-dim ud-card__sub">{{ w.authorName || '' }}</span>
                  </span>
                </button>
              </div>
            </div>
          </div>
        </section>

        <!-- Created avatars (friends only) -->
        <section v-else-if="activeTab === 'avatars'" class="ud-panel" role="tabpanel">
          <UiStatePanel v-if="!profile.avatars.length" state="empty" icon="pi-user-edit" title="暂无创建的模型" description="VRChat 只允许查询自己的模型列表，无法看到他人的" compact />
          <div v-else class="ud-grid">
            <button v-for="a in profile.avatars" :key="a.id" type="button" class="ud-card" @click="openAvatarImage(a)">
              <img v-if="a.thumbnailImageUrl" :src="a.thumbnailImageUrl" class="ud-card__img" :alt="a.name || '模型缩略图'" loading="lazy" @error="hideImg" />
              <span v-else class="ud-card__img ud-card__img--empty"><i class="pi pi-user-edit" aria-hidden="true"></i></span>
              <span class="ud-card__info">
                <b class="ud-ellipsis" :title="a.name">{{ a.name }}</b>
                <span class="ud-dim ud-card__sub">{{ a.releaseStatus || 'public' }}</span>
              </span>
            </button>
          </div>
        </section>

        <!-- Raw JSON -->
        <section v-else-if="activeTab === 'json'" class="ud-panel" role="tabpanel">
          <div class="ud-json">
            <UiButton class="ud-json__copy" variant="ghost" icon="pi-copy" aria-label="复制 JSON" title="复制 JSON" @click="copyText(rawJson)" />
            <pre>{{ rawJson }}</pre>
          </div>
        </section>
      </template>
    </div>
  </Dialog>
</template>

<style scoped>
.ud-hero { display: flex; align-items: center; gap: 14px; width: 100%; min-width: 0; }
.ud-hero__main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
.ud-hero__name { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.ud-hero__title { font-size: 16px; font-weight: 700; overflow-wrap: anywhere; }
.ud-hero__spin { color: var(--accent); font-size: 13px; }
.ud-hero__nick { font-size: 11.5px; color: var(--text-dim); }
.ud-hero__status { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12px; color: var(--text); }
.ud-hero__group { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; font-size: 11px; color: var(--text-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ud-hero__group .pi { font-size: 10px; flex: none; }
.ud-dot { width: 9px; height: 9px; border-radius: 50%; flex: none; }
.ud-dim { color: var(--text-dim); }
.ud-link { color: var(--accent-2); cursor: pointer; }
.ud-link:hover { text-decoration: underline; }
.ud-linkbtn { background: none; border: 0; padding: 0; font: inherit; text-align: left; }

.ud-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.ud-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.ud-tabs { overflow-x: auto; touch-action: pan-x; scrollbar-width: none; }
.ud-tabs::-webkit-scrollbar { display: none; }
.ud-panel { display: flex; flex-direction: column; gap: 10px; min-width: 0; }

.ud-sec { margin: 6px 0 0; font-size: 12px; font-weight: 700; color: var(--text-2); }
.ud-note { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--warn); background: color-mix(in srgb, var(--warn) 10%, transparent); border: 1px solid color-mix(in srgb, var(--warn) 30%, transparent); border-radius: var(--r-md); padding: 8px 10px; }
.ud-loc { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12px; color: var(--text); padding: 8px 10px; background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: var(--r-md); }
.ud-bio { font-size: 12px; color: var(--text-dim); background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: var(--r-md); padding: 10px 12px; white-space: pre-wrap; line-height: 1.6; overflow-wrap: anywhere; }

.ud-edit { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.ud-edit__label { flex: none; min-width: 64px; font-size: 12px; color: var(--text-dim); }
.ud-input { flex: 1; min-width: 160px; background: var(--surface-2); border: 1px solid var(--border); color: var(--text); border-radius: var(--r-sm); padding: 6px 10px; font-size: 12.5px; }
.ud-input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-color: var(--accent); }

.ud-pair { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--text-dim); padding: 8px 10px; background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: var(--r-md); overflow-wrap: anywhere; }
.ud-pair .pi { color: var(--accent); flex: none; }
.ud-pair b { color: var(--text); }

.ud-list { display: flex; flex-direction: column; gap: 4px; }
.ud-row { display: flex; align-items: center; gap: 8px; padding: 5px 8px; border-radius: var(--r-sm); cursor: pointer; font-size: 12.5px; min-width: 0; }
.ud-row:hover { background: var(--surface-2); }
.ud-row__name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.ud-row__end { margin-left: auto; font-size: 11px; }

.ud-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.ud-card { display: flex; flex-direction: column; padding: 0; text-align: left; font: inherit; color: inherit; background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: var(--r-md); overflow: hidden; cursor: pointer; transition: border-color 0.12s, background 0.12s, transform 0.12s; }
.ud-card:hover { border-color: var(--accent); background: var(--surface-3); transform: translateY(-1px); box-shadow: 0 4px 12px var(--shadow-soft); }
.ud-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.ud-card__img { width: 100%; height: 84px; object-fit: cover; display: block; background: var(--surface-3); }
.ud-card__img--empty { display: flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 20px; }
.ud-card__info { display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; min-width: 0; }
.ud-card__info b { font-size: 12px; }
.ud-card__sub { display: flex; gap: 8px; font-size: 11px; }
.ud-card__sub span { display: inline-flex; align-items: center; gap: 3px; }
.ud-ellipsis { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.ud-fav { margin-bottom: 12px; }
.ud-fav__head { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; color: var(--text-dim); margin-bottom: 6px; }
.ud-fav__count { font-size: 10.5px; background: var(--surface-3); border-radius: var(--r-md); padding: 0 7px; line-height: 16px; }

.ud-events { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.ud-event { display: flex; align-items: center; gap: 8px; font-size: 12px; padding: 5px 0; border-bottom: 1px dashed var(--border-soft); }
.ud-event__time { color: var(--text-dim); font-size: 11px; flex: none; }
.ud-event__sum { flex: 1; min-width: 0; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.ud-json { position: relative; }
.ud-json__copy { position: absolute; top: 6px; right: 6px; }
.ud-json pre { margin: 0; background: var(--surface-2); border-radius: var(--r-md); padding: 12px; font-family: var(--font-mono); font-size: 11px; max-height: 420px; overflow: auto; white-space: pre-wrap; word-break: break-all; }

@media (max-width: 560px) {
  .ud-hero { gap: 10px; }
  .ud-event { flex-wrap: wrap; row-gap: 2px; }
  .ud-event__sum { white-space: normal; }
  .ud-edit__label { min-width: 100%; }
}
</style>
