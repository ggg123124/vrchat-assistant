<script setup>
import { ref, computed, watch } from 'vue';
import { store, closeWorld, openUser, copyText, openPreview, openInstance, openGroup, openWorld, rememberFocusForModal, restoreFocusAfterModal } from '../store.js';
import { get, post, imgUrl } from '../api.js';
import { date, dateTime, time, instanceLabel } from '../utils.js';
import { createSeqGuard } from '../utils/seq-guard.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import { cleanList } from '../utils/listShapes.js';
import UiButton from './ui/UiButton.vue';
import UiSegmented from './ui/UiSegmented.vue';
import UiChipGroup from './ui/UiChipGroup.vue';
import UiAvatar from './ui/UiAvatar.vue';
import UiBadge from './ui/UiBadge.vue';
import UiStatePanel from './ui/UiStatePanel.vue';
import UiFactList from './ui/UiFactList.vue';

// Modal visibility mirrors store.worldModal; closing goes through closeWorld() so focus is restored.
const visible = computed({
  get: () => !!store.worldModal,
  set: (v) => { if (!v) closeWorld(); },
});

const world = ref(null);
const history = ref(null);
// Live instances come from the world-instances endpoint; online rooms change often, so they are never cached.
const liveInst = ref(null);
const loading = ref(false);
// Persistent error state: only set when the primary world payload never landed.
const loadErr = ref('');
const activeTab = ref('rooms');
const noteText = ref('');
const noteSaving = ref(false);
const favBusy = ref(false);
const faved = ref(false);
const showJson = ref(false);

// Header falls back to the modal payload so the title is visible while the request is in flight.
const w = computed(() => world.value || store.worldModal || {});

function platformLabel(p) {
  const v = String(p || '').toLowerCase();
  if (v.includes('standalone')) return 'PC';
  if (v.includes('android')) return '安卓';
  if (v.includes('ios')) return 'iOS';
  return v || '';
}

async function load() {
  const modal = store.worldModal;
  if (!modal || !modal.worldId) return;
  loading.value = true;
  loadErr.value = '';
  world.value = null;
  history.value = null;
  liveInst.value = null;
  activeTab.value = 'rooms';
  authorWorlds.value = [];
  authorLoaded.value = false;
  authorLoading.value = false;
  authorErr.value = '';
  worldPrints.value = [];
  printsLoaded.value = false;
  photosLoading.value = false;
  photosErr.value = '';
  instResult.value = null;
  noteText.value = '';
  showJson.value = false;
  faved.value = false;
  printsGuard.begin('');
  authorGuard.begin('');
  // The guard checks both the sequence number and the worldId, so a late response for a
  // previously opened world is dropped and loading is only finished by the latest request.
  const rec = worldGuard.begin(modal.worldId);
  // The three requests only depend on worldId, so they run concurrently and each one
  // lands on its own as soon as it returns instead of waiting for the slowest.
  const wq = `/api/dashboard/world?worldId=${encodeURIComponent(modal.worldId)}`;
  const wqId = encodeURIComponent(modal.worldId);
  // Every failure reason is recorded so a total failure is reported as a failed request
  // and never mislabeled as "this world was removed".
  const fails = [];
  const land = async (url, assign) => {
    try {
      const d = await get(url);
      if (!worldGuard.isCurrent(rec)) return;
      // The backend can answer HTTP 200 with an error or message field; never write that into normal state.
      if (d && !d.error && !(d.message && /失败|error|timeout|超时/i.test(String(d.message)))) assign(d);
      else if (d && (d.error || d.message)) fails.push(String(d.error || d.message));
    } catch (e) { fails.push(String((e && e.message) || e)); }
  };
  await Promise.all([
    land(wq, (d) => {
      world.value = d;
      noteText.value = d.note || '';
      if (typeof d.isFavorite === 'boolean') faved.value = d.isFavorite;
      else if (typeof d.isFavorited === 'boolean') faved.value = d.isFavorited;
      else if (typeof d.favorite === 'boolean') faved.value = d.favorite;
      else if (typeof d.faved === 'boolean') faved.value = d.faved;
    }),
    land(`/api/dashboard/world-history?worldId=${wqId}`, (d) => { history.value = d; }),
    land(`/api/dashboard/world-instances?worldId=${wqId}`, (d) => { liveInst.value = d; }),
  ]);
  if (worldGuard.isCurrent(rec)) {
    // Only a missing primary payload is an error; history or instance failures leave the body readable.
    if (!world.value || !world.value.worldId) {
      loadErr.value = fails.length ? fails[0] : '主数据未返回';
    }
    loading.value = false;
  }
}
const worldGuard = createSeqGuard();
const printsGuard = createSeqGuard();
const authorGuard = createSeqGuard();
watch(() => store.worldModal, (v) => {
  wpPreviewOpen.value = false;
  wpPreview.value = null;
  if (v) load();
});

// World facts grouped by what the reader wants to know: overview, release timeline, popularity.
const factGroups = computed(() => {
  const ww = world.value;
  if (!ww) return [];
  const platformStr = (Array.isArray(ww.platforms) ? ww.platforms.map(platformLabel).filter(Boolean) : []).join(', ');
  const webUrl = ww.worldId ? 'https://vrchat.com/home/world/' + ww.worldId : '';
  return [
    {
      title: '概览',
      items: [
        { label: '世界 ID', value: ww.worldId || '—', mono: true, copyable: !!ww.worldId },
        { label: '网页链接', value: webUrl || '—', href: webUrl || '', linkText: webUrl ? '在 VRChat 网页版查看' : '', copyable: !!webUrl },
        { label: '公开状态', value: ww.releaseStatus || '—' },
        { label: '支持的平台', value: platformStr || '—' },
        { label: '版本', value: ww.version ? String(ww.version) : '—' },
        { label: '作者添加的标签', value: (Array.isArray(ww.tags) && ww.tags.length) ? ww.tags.join(', ') : '—' },
      ],
    },
    {
      title: '发布',
      items: [
        { label: '创建时间', value: ww.createdAt ? dateTime(ww.createdAt) : '—' },
        { label: '进入实验室的日期', value: ww.labsPublicationDate ? date(ww.labsPublicationDate) : '—' },
        { label: '正式公开于', value: ww.publicationDate ? date(ww.publicationDate) : '—' },
        { label: '最后更新时间', value: ww.updatedAt ? dateTime(ww.updatedAt) : '—' },
        { label: '特色世界', value: ww.featured ? '是' : '—' },
      ],
    },
    {
      title: '数据',
      items: [
        { label: '地图内总在线人数', value: ww.occupants != null ? String(ww.occupants) : '—' },
        { label: '收藏人数', value: ww.favorites ? ww.favorites.toLocaleString() : '—' },
        { label: '总游玩人次', value: ww.visits ? ww.visits.toLocaleString() : '—' },
        { label: '推荐人数', value: ww.recommendedCapacity ? `${ww.recommendedCapacity} (${ww.capacity || '?'})` : (ww.capacity ? `${ww.capacity} 人` : '—') },
        { label: '热度', value: ww.heat ? String(ww.heat) : '—' },
      ],
    },
  ];
});

const fmtMinutes = (m) => {
  if (!m || m <= 0) return '—';
  if (m < 60) return `${m} 分钟`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分钟`;
};

// Local play record (visit history tab).
const historyFacts = computed(() => {
  const h = history.value;
  if (!h) return [];
  return [
    { label: '最后游玩时间', value: h.last ? dateTime(h.last) : '—' },
    { label: '游玩次数', value: String(h.visits || 0) },
    { label: '总停留时长', value: fmtMinutes(h.minutes) },
  ];
});

// Instance creator (create_instance: hidden / friends / group / public plus region).
const INST_TYPES = [
  { value: 'hidden', label: '私密' },
  { value: 'friends', label: '仅好友' },
  { value: 'group', label: '群组' },
  { value: 'public', label: '公开' },
];
const INST_REGIONS = [
  { value: 'jp', label: 'JP' },
  { value: 'us', label: 'US' },
  { value: 'eu', label: 'EU' },
];
const instType = ref('hidden');
const instRegion = ref('jp');
const instCreating = ref(false);
const instResult = ref(null);
async function createInstance() {
  if (!world.value || !world.value.worldId || instCreating.value) return;
  instCreating.value = true;
  instResult.value = null;
  try {
    const r = await post('/api/dashboard/instance/create', { worldId: world.value.worldId, type: instType.value, region: instRegion.value });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '创建失败');
    instResult.value = r;
    toast('房间已创建', 'success');
  } catch (e) {
    toast('创建失败：' + (e.message || e), 'error');
  } finally {
    instCreating.value = false;
  }
}

// Friends currently online in this world (shown at the bottom of the rooms tab).
const onlineHere = computed(() => {
  const wid = w.value.worldId;
  if (!wid) return [];
  return (store.friends || []).filter((f) => f.isOnline && f.worldId === wid);
});

// Live instance list; the backend already resolves type, owner and short id.
const instances = computed(() => (liveInst.value ? (liveInst.value.instances || []) : []));
// Permission order, high to low: public > friends+ (hidden) > friends > invite+ > invite (private) > group rooms.
const TYPE_ORDER = { public: 0, 'friends+': 1, hidden: 1, friends: 2, 'invite+': 3, private: 4, group: 5, local: 6 };
const GROUP_ORDER = { public: 0, plus: 1, members: 2 };
const sortedInstances = computed(() =>
  [...instances.value].sort((a, b) => {
    const ta = TYPE_ORDER[a.type] ?? 9;
    const tb = TYPE_ORDER[b.type] ?? 9;
    if (ta !== tb) return ta - tb;
    if (a.type === 'group' && b.type === 'group') {
      const ga = GROUP_ORDER[a.groupAccessType] ?? 9;
      const gb = GROUP_ORDER[b.groupAccessType] ?? 9;
      return ga - gb;
    }
    return 0;
  })
);
const pubOcc = computed(() => (liveInst.value ? liveInst.value.publicOccupants : (w.value.publicOccupants || 0)));
const privOcc = computed(() => (liveInst.value ? liveInst.value.privateOccupants : (w.value.privateOccupants || 0)));
function instOwnerName(inst) {
  if (!inst.owner) return '';
  if (inst.owner.name) return inst.owner.name;
  return inst.owner.kind === 'group' ? '群组' : String(inst.owner.id).slice(0, 8) + '…';
}
// Permission label (VRChat: public / friends+ / friends / invite+ / invite / group; groups split by access type).
function instTypeLabel(inst) {
  if (inst.type === 'group') {
    const m = { public: '群组公开', plus: '群组+', members: '群组成员' };
    return m[inst.groupAccessType] || '群组房间';
  }
  return instanceLabel(inst.type) || '房间';
}
function instIcon(inst) {
  const m = { group: 'pi-shield', public: 'pi-globe', friends: 'pi-users', 'friends+': 'pi-user-plus', private: 'pi-envelope', hidden: 'pi-lock' };
  return m[inst.type] || 'pi-map-marker';
}
function instOwnerClick(inst) {
  if (!inst.owner || !inst.owner.id) return;
  if (inst.owner.kind === 'group') openGroup(inst.owner.id);
  else openUser({ userId: inst.owner.id, displayName: inst.owner.name || '' });
}

async function saveNote() {
  if (!world.value) return;
  noteSaving.value = true;
  try {
    const nr = await post('/api/dashboard/world-note', { worldId: world.value.worldId, note: noteText.value });
    if (!nr || nr.error || nr.ok === false) throw new Error((nr && nr.error) || '服务端未确认');
    if (world.value) world.value.note = noteText.value;
    toast('备注已保存', 'success');
  } catch (e) {
    toast('保存备注失败：' + (e.message || e), 'error');
  } finally { noteSaving.value = false; }
}

async function toggleFav() {
  if (!world.value || favBusy.value) return;
  favBusy.value = true;
  try {
    if (faved.value) {
      // Removing a favorite is irreversible in the cloud, so it needs a second confirmation.
      if (!await confirm({ message: '确认取消收藏该世界？不可恢复。', header: '取消收藏', acceptLabel: '取消收藏' })) { favBusy.value = false; return; }
      const rr = await post('/api/dashboard/favorite-remove', { type: 'world', id: world.value.worldId });
      if (!rr || rr.error || rr.ok === false) throw new Error((rr && rr.error) || '服务端未确认');
      faved.value = false;
      toast('已取消收藏', 'success');
    } else {
      const d = await post('/api/dashboard/favorite-add', { type: 'world', id: world.value.worldId });
      if (d && d.ok) { faved.value = true; toast('已收藏', 'success'); }
      else toast((d && d.error) || '收藏失败', 'error');
    }
  } catch (e) {
    toast((faved.value ? '取消收藏失败：' : '收藏失败：') + (e.message || e), 'error');
  } finally { favBusy.value = false; }
}

// Recommendation feedback: rating and visited share the route used by the recommend view.
const rateBusy = ref(0);
async function rateWorld(rating) {
  if (!world.value || rateBusy.value) return;
  rateBusy.value = rating;
  try {
    const r = await post('/api/dashboard/world/rate', { worldId: world.value.worldId, rating });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    toast(rating === 1 ? '已标记喜欢' : rating === -1 ? '已标记不喜欢' : '已清除评分', 'success');
  } catch (e) {
    toast('评分失败：' + (e.message || e), 'error');
  } finally { rateBusy.value = 0; }
}
async function markVisited() {
  if (!world.value || rateBusy.value) return;
  rateBusy.value = -2;
  try {
    const r = await post('/api/dashboard/world/visited', { worldId: world.value.worldId });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    toast('已标记为逛过', 'success');
  } catch (e) {
    toast('标记失败：' + (e.message || e), 'error');
  } finally { rateBusy.value = 0; }
}

// Photos taken in this world: prints are filtered by worldId and fetched lazily once.
const worldPrints = ref([]);
const photosLoading = ref(false);
const photosErr = ref('');
const printsLoaded = ref(false);
const wpPreview = ref(null);
const wpPreviewOpen = ref(false);
function previewPrint(p) {
  rememberFocusForModal();
  wpPreview.value = p;
  wpPreviewOpen.value = true;
}
function onWpPreviewHide() {
  wpPreview.value = null;
  restoreFocusAfterModal();
}
async function loadWorldPrints() {
  if (printsLoaded.value || photosLoading.value || !world.value || !world.value.worldId) return;
  // Capture the worldId before awaiting; otherwise switching worlds mid-request would mark the
  // new world as loaded and filter by the wrong id.
  const wid = world.value.worldId;
  const rec = printsGuard.begin(wid);
  photosLoading.value = true;
  photosErr.value = '';
  try {
    const r = await get('/api/dashboard/prints?limit=100');
    if (!printsGuard.isCurrent(rec)) return;
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '相册加载失败');
    const all = r.prints || [];
    worldPrints.value = cleanList(all).filter((p) => p.worldId === wid);
    printsLoaded.value = true;
  } catch (e) {
    if (!printsGuard.isCurrent(rec)) return;
    photosErr.value = String((e && e.message) || e || '相册加载失败');
  } finally {
    if (printsGuard.isCurrent(rec)) photosLoading.value = false;
  }
}

// Other worlds by the same author (lazy, loaded when the tab is opened).
const authorWorlds = ref([]);
const authorLoading = ref(false);
const authorLoaded = ref(false);
const authorErr = ref('');
async function loadAuthorWorlds() {
  const aid = world.value && world.value.authorId;
  if (!aid || authorLoading.value || authorLoaded.value) return;
  // The response is validated against the author id so a world switch cannot leak
  // the previous author's list into the new world's tab.
  const rec = authorGuard.begin(aid);
  authorLoading.value = true;
  authorErr.value = '';
  try {
    const r = await get('/api/dashboard/worlds-by-author?authorId=' + encodeURIComponent(aid) + '&limit=10');
    if (!authorGuard.isCurrent(rec)) return;
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '加载失败');
    authorWorlds.value = cleanList(r.worlds || []);
    authorLoaded.value = true;
  } catch (e) {
    if (!authorGuard.isCurrent(rec)) return;
    authorErr.value = String((e && e.message) || e || '加载失败');
    toast('加载作者世界失败：' + (e.message || e), 'error');
  } finally {
    if (authorGuard.isCurrent(rec)) authorLoading.value = false;
  }
}
watch(() => [activeTab.value, world.value && world.value.worldId], ([t]) => {
  if (t === 'history') loadWorldPrints();
  else if (t === 'author') loadAuthorWorlds();
});

const tabOptions = computed(() => [
  { value: 'rooms', label: '房间实例', icon: 'pi-map-marker', count: liveInst.value ? instances.value.length : null },
  { value: 'info', label: '世界资料', icon: 'pi-info-circle' },
  { value: 'history', label: '访问历史', icon: 'pi-history', count: worldPrints.value.length || null },
  { value: 'author', label: '同作者', icon: 'pi-user', disabled: !(world.value && world.value.authorId) },
]);

const worldJson = computed(() => (world.value ? JSON.stringify(world.value, null, 2) : ''));
</script>

<template>
  <Dialog v-model:visible="visible" :style="{ width: 'min(680px, 92vw)' }" :dismissable-mask="true" :modal="true" :maximizable="!store.isMobile" :closeOnEscape="true" aria-labelledby="wd-title-text">
    <template #header>
      <div class="wd-head">
        <button v-if="w.imageUrl" type="button" class="wd-cover wd-cover-btn" title="查看大图" @click="openPreview(w.imageUrl)">
          <img :src="imgUrl(w.imageUrl)" :alt="(w.name || '世界') + ' 封面'" loading="lazy" @error="(e) => { e.target.style.display = 'none'; }" />
        </button>
        <div v-else class="wd-cover wd-cover-empty"><i class="pi pi-globe" aria-hidden="true"></i></div>
        <div class="wd-title">
          <div class="wd-name-row">
            <span id="wd-title-text" class="wd-name">{{ w.name || w.worldId }}</span>
            <UiButton variant="ghost" size="xs" icon="pi-copy" title="复制世界名" @click="copyText(w.name || w.worldId)" />
          </div>
          <div class="wd-sub">
            <span v-if="w.authorName" class="wd-author" v-clickable="() => openUser({ userId: w.authorId || '', displayName: w.authorName })">{{ w.authorName }}</span>
            <UiBadge v-if="w.releaseStatus" :tone="w.releaseStatus === 'public' ? 'success' : 'warn'">{{ w.releaseStatus === 'public' ? '公开' : w.releaseStatus }}</UiBadge>
            <UiBadge v-if="w.heat" icon="pi-bolt" :title="'热度 ' + w.heat">{{ w.heat }}</UiBadge>
            <UiBadge v-if="w.version" mono>v{{ w.version }}</UiBadge>
          </div>
        </div>
        <div class="wd-actions">
          <UiButton variant="ghost" size="sm" :icon="faved ? 'pi-star-fill' : 'pi-star'" :active="faved" :loading="favBusy" :title="faved ? '取消收藏' : '收藏'" @click="toggleFav" />
          <UiButton variant="ghost" size="sm" icon="pi-thumbs-up" :loading="rateBusy === 1" title="喜欢（影响推荐）" @click="rateWorld(1)" />
          <UiButton variant="ghost" size="sm" icon="pi-thumbs-down" :loading="rateBusy === -1" title="不喜欢" @click="rateWorld(-1)" />
          <UiButton variant="ghost" size="sm" icon="pi-check" :loading="rateBusy === -2" title="标记已逛（减少推荐）" @click="markVisited()" />
        </div>
      </div>
    </template>

    <UiStatePanel v-if="loading" state="loading" compact title="正在加载世界信息" />
    <!-- The error branch precedes the unavailable branch so a network failure is never reported as "world removed". -->
    <UiStatePanel
      v-else-if="loadErr"
      state="error"
      compact
      title="世界信息加载失败"
      :description="loadErr + '。这不代表世界已下架，是请求失败了。'"
      @retry="load"
    />
    <UiStatePanel
      v-else-if="!w.worldId"
      state="empty"
      compact
      icon="pi-globe"
      title="世界信息不可用"
      description="VRChat 接口未返回该世界（可能已下架）"
    />
    <div v-else class="wd-body">
      <p v-if="w.description" class="wd-desc">{{ w.description }}</p>

      <UiSegmented v-model="activeTab" :options="tabOptions" aria-label="世界详情分区" />

      <!-- Room instances: creator, live list, friends in this world -->
      <section v-if="activeTab === 'rooms'" class="wd-pane">
        <div class="inst-create">
          <h3 class="ic-title"><i class="pi pi-plus-circle" aria-hidden="true"></i> 创建房间</h3>
          <div class="ic-row">
            <span class="ic-label">类型</span>
            <UiChipGroup v-model="instType" :options="INST_TYPES" aria-label="房间类型" />
          </div>
          <div class="ic-row">
            <span class="ic-label">区域</span>
            <UiChipGroup v-model="instRegion" :options="INST_REGIONS" aria-label="房间区域" />
            <UiButton class="ic-go" variant="primary" icon="pi-plus" :loading="instCreating" @click="createInstance()">创建</UiButton>
          </div>
          <div v-if="instResult" class="ic-result">
            <span class="ic-loc t-mono">{{ instResult.location || instResult.shortName }}</span>
            <UiButton variant="ghost" size="xs" icon="pi-copy" title="复制房间位置" @click="copyText(instResult.location || instResult.shortName)" />
            <small class="ic-note">在 VRChat 中打开该世界后加入此房间</small>
          </div>
        </div>

        <div class="inst-head">
          <UiBadge icon="pi-globe">公开 {{ pubOcc }} 人</UiBadge>
          <UiBadge icon="pi-lock">私密 {{ privOcc }} 人</UiBadge>
        </div>
        <div v-if="sortedInstances.length" class="inst-list">
          <div v-for="inst in sortedInstances" :key="inst.location" class="inst-row" :title="'打开房间详情：' + inst.location" v-clickable="() => openInstance(inst.location)">
            <div class="inst-line1">
              <i :class="['pi', instIcon(inst), 'inst-icon', { 'inst-icon--group': inst.type === 'group' }]" aria-hidden="true"></i>
              <span class="inst-type">{{ instTypeLabel(inst) }}</span>
              <span v-if="inst.owner && inst.owner.instanceName" class="inst-title" :title="'实例标题：' + inst.owner.instanceName">{{ inst.owner.instanceName }}</span>
              <UiBadge class="inst-cnt">{{ inst.count }} 人</UiBadge>
            </div>
            <div class="inst-line2">
              <span v-if="inst.owner && inst.owner.id" class="inst-owner" :title="inst.owner.kind === 'group' ? '打开群组' : '打开用户'" v-clickable.stop="() => instOwnerClick(inst)">
                <UiAvatar :src="inst.owner.avatar || ''" :name="instOwnerName(inst)" size="xs" :shape="inst.owner.kind === 'group' ? 'rounded' : 'circle'" />
                <span class="inst-owner-name">{{ instOwnerName(inst) }}</span>
              </span>
              <span v-else class="inst-owner-no">—</span>
              <span class="inst-loc t-mono">{{ inst.shortName }}</span>
            </div>
          </div>
        </div>
        <UiStatePanel v-else-if="liveInst" state="empty" compact icon="pi-map-marker" title="当前无在线实例" />
        <UiStatePanel v-else state="empty" compact icon="pi-exclamation-triangle" title="实例列表暂不可用" description="实例数据未能加载，可关闭后重开重试。" />

        <div v-if="onlineHere.length" class="wd-online-here">
          <h4 class="wd-sec-title">该世界的好友</h4>
          <div class="mini-list">
            <div v-for="f in onlineHere" :key="f.userId" class="mini-row" v-clickable="() => openUser({ userId: f.userId, displayName: f.displayName, avatarUrl: f.userIcon || f.avatarUrl || '' })">
              <UiAvatar :src="f.userIcon || f.avatarUrl || ''" :name="f.displayName" size="xs" />
              <span class="mini-name">{{ f.displayName }}</span>
              <span class="mini-loc text-dim">{{ f.instanceName || '' }}</span>
            </div>
          </div>
        </div>
      </section>

      <!-- World profile: facts, note, raw JSON -->
      <section v-else-if="activeTab === 'info'" class="wd-pane">
        <div v-for="grp in factGroups" :key="grp.title" class="wd-group">
          <h4 class="wd-sec-title">{{ grp.title }}</h4>
          <UiFactList :items="grp.items" :columns="2" />
        </div>

        <div class="wd-group">
          <h4 class="wd-sec-title">备注</h4>
          <textarea v-model="noteText" class="wd-note-input" rows="4" aria-label="世界备注" placeholder="点击此处添加备注（本地保存，API 刷新不会覆盖）"></textarea>
          <div class="wd-note-actions">
            <UiButton variant="primary" icon="pi-check" :loading="noteSaving" @click="saveNote">保存备注</UiButton>
            <UiButton variant="danger" icon="pi-times" @click="noteText = ''">清空</UiButton>
          </div>
        </div>

        <div class="wd-group">
          <UiButton variant="outline" icon="pi-code" :active="showJson" @click="showJson = !showJson">原始 JSON</UiButton>
          <div v-if="showJson" class="json-box">
            <UiButton class="json-copy" variant="ghost" size="xs" icon="pi-copy" title="复制 JSON" @click="copyText(worldJson)" />
            <pre>{{ worldJson }}</pre>
          </div>
        </div>
      </section>

      <!-- Visit history: local play record and photos taken in this world -->
      <section v-else-if="activeTab === 'history'" class="wd-pane">
        <div class="wd-group">
          <h4 class="wd-sec-title">本地游玩记录</h4>
          <UiFactList v-if="history" :items="historyFacts" :columns="2" />
          <UiStatePanel v-else state="empty" compact icon="pi-history" title="本地游玩记录暂不可用" description="未能取得游玩记录，可关闭后重开重试。" />
        </div>
        <div class="wd-group">
          <h4 class="wd-sec-title">世界相册<span v-if="worldPrints.length" class="wd-sec-cnt"> ({{ worldPrints.length }})</span></h4>
          <UiStatePanel v-if="photosLoading" state="loading" compact title="正在加载相册" />
          <UiStatePanel v-else-if="photosErr" state="error" compact title="相册加载失败" :description="photosErr" @retry="loadWorldPrints" />
          <UiStatePanel v-else-if="!worldPrints.length" state="empty" compact icon="pi-image" title="此世界暂无相册照片" description="VRChat Plus 照片带世界记录" />
          <div v-else class="wp-grid">
            <button v-for="p in worldPrints" :key="p.printId" type="button" class="wp-card" @click="previewPrint(p)">
              <img v-if="p.downloadUrl" :src="imgUrl(p.downloadUrl)" class="wp-img" :alt="'世界相册照片 ' + date(p.createdAt)" loading="lazy" @error="(e) => { e.target.style.display = 'none'; }" />
              <small class="wp-date t-mono">{{ date(p.createdAt) }} {{ time(p.createdAt) }}</small>
            </button>
          </div>
        </div>
        <Dialog v-model:visible="wpPreviewOpen" :header="'照片 · ' + (wpPreview ? date(wpPreview.createdAt) + ' ' + time(wpPreview.createdAt) : '')" :modal="true" :style="{ width: 'min(640px, 92vw)' }" dismissable-mask @hide="onWpPreviewHide">
          <img v-if="wpPreview && wpPreview.downloadUrl" :src="imgUrl(wpPreview.downloadUrl)" class="wp-preview-img" :alt="'世界相册照片 ' + date(wpPreview.createdAt)" @error="(e) => { e.target.style.display = 'none'; }" />
        </Dialog>
      </section>

      <!-- Same author: other worlds by the author of this world -->
      <section v-else-if="activeTab === 'author'" class="wd-pane">
        <UiStatePanel v-if="authorLoading" state="loading" compact title="正在加载作者的其他世界" />
        <UiStatePanel v-else-if="authorErr" state="error" compact title="作者世界加载失败" :description="authorErr" @retry="loadAuthorWorlds" />
        <UiStatePanel v-else-if="authorLoaded && !authorWorlds.length" state="empty" compact icon="pi-globe" title="该作者暂无其他公开世界" />
        <div v-else class="aw-list">
          <button v-for="aw in authorWorlds" :key="aw.worldId" type="button" class="aw-item" @click="openWorld(aw.worldId)">
            <img v-if="aw.imageUrl" :src="imgUrl(aw.imageUrl)" class="aw-thumb" :alt="(aw.name || '世界') + ' 封面'" loading="lazy" @error="(e) => { e.target.style.display = 'none'; }" />
            <span v-else class="aw-thumb aw-thumb-empty"><i class="pi pi-globe" aria-hidden="true"></i></span>
            <span class="aw-name" :title="aw.name">{{ aw.name }}</span>
            <UiBadge v-if="aw.worldId === w.worldId" tone="accent">当前</UiBadge>
            <UiBadge v-if="aw.favorites" icon="pi-heart">{{ aw.favorites }}</UiBadge>
          </button>
        </div>
      </section>
    </div>
  </Dialog>
</template>

<style scoped>
.wd-head { display: flex; align-items: flex-start; gap: 12px; width: 100%; min-width: 0; }
.wd-cover { width: 56px; height: 56px; border-radius: var(--r-md); overflow: hidden; flex: none; background: var(--surface-3); border: 1px solid var(--border); padding: 0; }
.wd-cover-btn { cursor: pointer; display: block; transition: border-color 0.12s; }
.wd-cover-btn:hover { border-color: var(--accent); }
.wd-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.wd-cover-empty { display: flex; align-items: center; justify-content: center; color: var(--text-dim); }
.wd-title { flex: 1; min-width: 0; }
.wd-name-row { display: flex; align-items: center; gap: 4px; min-width: 0; }
.wd-name { font-size: 15px; font-weight: 700; line-height: 1.3; overflow-wrap: anywhere; color: var(--text); }
.wd-sub { display: flex; align-items: center; gap: 6px; margin-top: 4px; font-size: 12px; color: var(--text-dim); flex-wrap: wrap; }
.wd-author { color: var(--accent-2); cursor: pointer; }
.wd-author:hover { text-decoration: underline; }
.wd-actions { display: flex; align-items: center; gap: 2px; flex: none; }

.wd-body { display: flex; flex-direction: column; gap: 12px; }
.wd-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-dim);
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  padding: 10px 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  max-height: 120px;
  overflow-y: auto;
}
.wd-pane { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.wd-group { display: flex; flex-direction: column; gap: 6px; }
.wd-sec-title { margin: 0; font-size: 12px; font-weight: 700; color: var(--text-2); letter-spacing: 0.3px; }
.wd-sec-cnt { color: var(--text-dim); font-weight: 600; }

/* Instance creator */
.inst-create {
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  padding: 12px 14px;
  background: var(--surface-2);
}
.ic-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  margin: 0 0 10px;
}
.ic-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.ic-row:last-child { margin-bottom: 0; }
.ic-label { font-size: 12px; color: var(--text-dim); min-width: 28px; }
.ic-go { margin-left: auto; }
.ic-result {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--border-soft);
}
.ic-loc { font-size: 12px; word-break: break-all; }
.ic-note { font-size: 11px; color: var(--text-dim); width: 100%; }

/* Live instance list */
.inst-head { display: flex; gap: 8px; flex-wrap: wrap; }
.inst-list { display: flex; flex-direction: column; gap: 6px; }
.inst-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  cursor: pointer;
  font-size: 12px;
  transition: border-color 0.12s, background 0.12s;
}
.inst-row:hover { border-color: var(--accent); background: var(--surface-3); }
.inst-line1 { display: flex; align-items: center; gap: 7px; min-width: 0; }
.inst-line2 { display: flex; align-items: center; gap: 7px; padding-left: 20px; min-width: 0; }
.inst-icon { flex: none; font-size: 12px; color: var(--text-dim); }
.inst-icon--group { color: var(--accent-2); }
.inst-type { font-weight: 600; flex: none; color: var(--text); }
.inst-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--accent-2); }
.inst-cnt { margin-left: auto; flex: none; }
.inst-owner { display: inline-flex; align-items: center; gap: 5px; flex: 1; min-width: 0; cursor: pointer; }
.inst-owner:hover .inst-owner-name { color: var(--accent-2); }
.inst-owner-name { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: color 0.12s; }
.inst-owner-no { font-size: 11px; color: var(--text-dim); flex: 1; }
.inst-loc { flex: none; font-size: 11px; color: var(--text-dim); }

/* Friends in this world */
.wd-online-here { display: flex; flex-direction: column; gap: 6px; }
.mini-list { display: flex; flex-direction: column; gap: 4px; }
.mini-row { display: flex; align-items: center; gap: 8px; padding: 5px 8px; border-radius: var(--r-xs); cursor: pointer; font-size: 12px; }
.mini-row:hover { background: var(--surface-2); }
.mini-name { font-weight: 600; color: var(--text); }
.mini-loc { font-size: 11px; margin-left: auto; }

/* Note and raw JSON */
.wd-note-input {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  padding: 8px 10px;
}
.wd-note-input:focus { outline: none; border-color: var(--accent); }
.wd-note-actions { display: flex; gap: 6px; justify-content: flex-end; }
.json-box { position: relative; margin-top: 8px; }
.json-copy { position: absolute; top: 6px; right: 6px; }
.json-box pre {
  margin: 0;
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  padding: 12px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-2);
  max-height: 420px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

/* Photos */
.wp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 8px; }
.wp-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  background: var(--surface-2);
  color: var(--text-dim);
  cursor: pointer;
  overflow: hidden;
  text-align: left;
  transition: border-color 0.12s;
}
.wp-card:hover { border-color: var(--accent); }
.wp-img { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; display: block; }
.wp-date { font-size: 10.5px; padding: 0 8px 6px; }
.wp-preview-img { width: 100%; border-radius: var(--r-sm); display: block; }

/* Same author */
.aw-list { display: flex; flex-direction: column; gap: 6px; }
.aw-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  color: var(--text);
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  font-size: 12.5px;
  transition: border-color 0.12s, background 0.12s;
}
.aw-item:hover { border-color: var(--accent); background: var(--surface-3); }
.aw-thumb { width: 40px; height: 40px; border-radius: var(--r-xs); object-fit: cover; flex: none; border: 1px solid var(--border); background: var(--surface-3); }
.aw-thumb-empty { display: inline-flex; align-items: center; justify-content: center; color: var(--text-dim); }
.aw-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }

@media (max-width: 899px) {
  .inst-create { padding: 12px; }
  .ic-go { margin-left: 0; }
  .wd-head { flex-wrap: wrap; }
  .wd-actions { width: 100%; }
}
</style>
