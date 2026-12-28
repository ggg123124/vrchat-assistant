<script setup>
import { ref, computed, onMounted, onActivated, onDeactivated, onUnmounted } from 'vue';
import { get } from '../api.js';
import { openGroup } from '../store.js';
import { toast } from '../toast.js';
import { time, date, parseTs, safeHttpUrl } from '../utils.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent note: two sources merged into one timeline.
//   official  = VRChat group calendar (/calendar, three scopes, paginated)
//   community = community aggregation (group mining + calendar feeds, three time windows)
const source = ref('all');
const statusSel = ref('all');
const q = ref('');
const expanded = ref('');
const now = ref(Date.now());
let nowTimer = null;

const SOURCE_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'official', label: '官方日历' },
  { value: 'community', label: '社区活动' },
];
const CAL_SCOPES = [
  { value: 'all', label: '全部范围' },
  { value: 'featured', label: '精选' },
  { value: 'following', label: '关注的群组' },
];
const WINDOWS = [
  { value: 'tonight', label: '今晚' },
  { value: 'week', label: '本周' },
  { value: 'month', label: '本月' },
];
const STATUS_OPTIONS = [
  { value: 'all', label: '全部状态' },
  { value: 'live', label: '进行中' },
  { value: 'upcoming', label: '即将开始' },
];
const SRC_LABEL = { RLVRC: 'RLVRC', vrceve: 'VRCEve', vrckr: 'VRCEvent-KR', vrcsearch: 'VRC搜索' };
// AI Agent note: the official category is an English enum; unknown values are shown as-is on purpose.
const CAT_ZH = { education: '教育', social: '社交', gaming: '游戏', music: '音乐', art: '艺术', meetup: '聚会', community: '社区', development: '开发', fitness: '健身', charity: '公益', performance: '演出', workshop: '工作坊', talk: '讲座', party: '派对', exhibition: '展览' };
const catZh = (c) => CAT_ZH[c] || c;

// ---- community source ----
const win = ref('week');
const data = ref(null);
const loadErr = ref('');
const loading = ref(false);
let seq = 0;
async function load() {
  const mySeq = ++seq;
  loading.value = true;
  try {
    loadErr.value = '';
    const r = await get(`/api/dashboard/community-events?window=${win.value}`, 60000);
    if (mySeq !== seq) return;
    if (r && r.error) throw new Error(r.error);
    data.value = r;
  } catch (e) {
    if (mySeq === seq) {
      loadErr.value = String((e && e.message) || e);
      toast('加载社区活动失败：' + loadErr.value, 'error');
    }
  } finally {
    if (mySeq === seq) loading.value = false;
  }
}
function setWindow(w) {
  if (win.value === w) return;
  win.value = w;
  load();
}

// ---- official calendar source ----
const calScope = ref('all');
const calEvents = ref([]);
const calHasNext = ref(false);
const calLoading = ref(false);
const calErr = ref('');
const calOffset = ref(0);
let calSeq = 0;
async function loadCal(reset = true) {
  const mySeq = ++calSeq;
  calLoading.value = true;
  try {
    calErr.value = '';
    const off = reset ? 0 : calOffset.value;
    const r = await get(`/api/dashboard/calendar?scope=${calScope.value}&n=30&offset=${off}`, 20000);
    if (mySeq !== calSeq) return;
    if (r && r.error) throw new Error(r.error);
    const list = Array.isArray(r.events) ? r.events : [];
    calEvents.value = reset ? list : calEvents.value.concat(list);
    calHasNext.value = Boolean(r.hasNext);
    calOffset.value = off + list.length;
  } catch (e) {
    if (mySeq === calSeq) {
      calErr.value = String((e && e.message) || e);
      toast('加载 VRChat 日历失败：' + calErr.value, 'error');
    }
  } finally {
    if (mySeq === calSeq) calLoading.value = false;
  }
}
function setCalScope(v) {
  if (calScope.value === v) return;
  calScope.value = v;
  loadCal(true);
}

function refresh() {
  if (source.value !== 'community') loadCal(true);
  if (source.value !== 'official') load();
}

// ---- merge / filter ----
function msOf(v) {
  const t = parseTs(v).getTime();
  return Number.isFinite(t) ? t : NaN;
}
function liveAt(startMs, endMs) {
  if (!Number.isFinite(startMs)) return false;
  if (now.value < startMs) return false;
  if (Number.isFinite(endMs)) return now.value <= endMs;
  return now.value - startMs < 2 * 3600 * 1000;
}

const officialItems = computed(() => calEvents.value.filter((e) => e && typeof e === 'object').map((e) => {
  const startMs = msOf(e.startsAt);
  const endMs = msOf(e.endsAt);
  return {
    key: 'o:' + e.id,
    kind: 'official',
    title: e.title || '未命名活动',
    startMs,
    live: liveAt(startMs, endMs),
    timeText: e.startsAt ? `${date(e.startsAt)} ${time(e.startsAt)}${e.endsAt ? ' → ' + time(e.endsAt) : ''}` : '',
    cover: e.imageUrl || '',
    category: e.category ? catZh(e.category) : '',
    tags: [],
    featured: Boolean(e.featured),
    meta: e.interestedUserCount != null ? e.interestedUserCount + ' 人感兴趣' : '',
    groupId: e.ownerId && String(e.ownerId).startsWith('grp_') ? e.ownerId : '',
    groupName: '',
    desc: e.description || '',
    join: '',
    pageUrl: '',
    pageLabel: '',
    srcLabel: '官方日历',
  };
}));

const communityEvents = computed(() => (data.value && Array.isArray(data.value.events) ? data.value.events : []));
const communityItems = computed(() => communityEvents.value.filter((e) => e && typeof e === 'object').map((e) => {
  const startMs = msOf(e.start);
  const endMs = msOf(e.end);
  const langs = Array.isArray(e.languages) ? e.languages.join('/') : '';
  return {
    // AI Agent note: key = group + start + name so same-name events of different groups never collide.
    key: 'c:' + (e.group_id || '') + '|' + (e.start || '') + '|' + e.name,
    kind: 'community',
    title: e.name || '未命名活动',
    startMs,
    live: liveAt(startMs, endMs),
    timeText: e.start_bj || '',
    cover: e.icon_url || '',
    category: e.category_zh || '',
    tags: langs ? [langs] : [],
    featured: false,
    meta: e.member_count != null ? Number(e.member_count).toLocaleString() + ' 成员' : '',
    groupId: e.group_id || '',
    groupName: e.group_name || '',
    desc: e.desc || '',
    join: e.join_info_zh && e.join_info_zh !== e.desc ? e.join_info_zh : '',
    pageUrl: e.page_url || '',
    pageLabel: e.page_label || '查看原页',
    srcLabel: SRC_LABEL[e.src] || e.src || '社区',
  };
}));

const merged = computed(() => {
  const list = [];
  if (source.value !== 'community') list.push(...officialItems.value);
  if (source.value !== 'official') list.push(...communityItems.value);
  return list.sort((a, b) => {
    const x = Number.isFinite(a.startMs) ? a.startMs : Infinity;
    const y = Number.isFinite(b.startMs) ? b.startMs : Infinity;
    return x - y;
  });
});

const filtered = computed(() => {
  const query = q.value.trim().toLowerCase();
  return merged.value.filter((it) => {
    if (statusSel.value === 'live' && !it.live) return false;
    if (statusSel.value === 'upcoming' && (it.live || !(it.startMs > now.value))) return false;
    if (!query) return true;
    return it.title.toLowerCase().includes(query) ||
      it.groupName.toLowerCase().includes(query) ||
      it.category.toLowerCase().includes(query) ||
      it.desc.toLowerCase().includes(query);
  });
});

// AI Agent note: timeline grouped by local calendar day; events without a parsable time go last.
const groups = computed(() => {
  const map = new Map();
  for (const it of filtered.value) {
    const label = Number.isFinite(it.startMs)
      ? new Date(it.startMs).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit', weekday: 'short' })
      : '时间待定';
    if (!map.has(label)) map.set(label, []);
    map.get(label).push(it);
  }
  return [...map.entries()].map(([label, items]) => ({ label, items }));
});

const errMsg = computed(() => {
  const parts = [];
  if (source.value !== 'community' && calErr.value) parts.push('官方日历：' + calErr.value);
  if (source.value !== 'official' && loadErr.value) parts.push('社区活动：' + loadErr.value);
  return parts.join('；');
});
const busy = computed(() => (source.value !== 'community' && calLoading.value) || (source.value !== 'official' && loading.value));
const showCalMore = computed(() => source.value !== 'community' && calHasNext.value);
const emptyDesc = computed(() => {
  if (q.value.trim() || statusSel.value !== 'all') return '换个关键词或状态再试试。';
  if (source.value === 'official' && calScope.value === 'following') return '关注的群组发布活动后会出现在这里。';
  if (source.value !== 'official' && data.value && data.value.error) return '社区活动加载失败：' + data.value.error;
  return '社区源可通过 set_community_events_google_key 启用 VRCEve / VRCEvent-KR 日历源。';
});

function toggle(key) {
  expanded.value = expanded.value === key ? '' : key;
}
function openPage(url) {
  const safe = safeHttpUrl(url);
  if (!safe) return;
  window.open(safe, '_blank', 'noopener,noreferrer');
}
function hideImg(e) {
  if (e && e.target) e.target.style.display = 'none';
}

function startNowTimer() {
  if (nowTimer) return;
  nowTimer = setInterval(() => { now.value = Date.now(); }, 30000);
}
function stopNowTimer() {
  if (nowTimer) {
    clearInterval(nowTimer);
    nowTimer = null;
  }
}
onMounted(() => {
  loadCal(true);
  load();
  startNowTimer();
});
onActivated(() => {
  now.value = Date.now();
  startNowTimer();
});
onDeactivated(stopNowTimer);
onUnmounted(stopNowTimer);
</script>

<template>
  <div class="ui-page ev" data-view-ready="events">
    <UiPageHeader
      title="活动日历"
      icon="pi-calendar"
      :badge="filtered.length"
      subtitle="VRChat 官方群组日历活动与中文社区活动聚合日程"
    >
      <template #actions>
        <UiButton icon="pi-refresh" :loading="busy" title="刷新" aria-label="刷新" @click="refresh">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="ev-bar">
          <UiSegmented v-model="source" :options="SOURCE_OPTIONS" aria-label="活动来源" />
          <UiChipGroup
            v-if="source !== 'community'"
            :model-value="calScope"
            :options="CAL_SCOPES"
            aria-label="官方日历范围"
            @update:model-value="setCalScope"
          />
          <UiChipGroup
            v-if="source !== 'official'"
            :model-value="win"
            :options="WINDOWS"
            aria-label="社区活动时间窗口"
            @update:model-value="setWindow"
          />
          <UiChipGroup v-model="statusSel" :options="STATUS_OPTIONS" aria-label="活动状态" />
          <UiSearchInput v-model="q" class="ev-search" placeholder="搜索活动 / 群组…" aria-label="搜索活动" />
        </div>
      </template>
    </UiPageHeader>

    <UiStatePanel v-if="busy && !merged.length" state="loading" title="正在加载活动..." />
    <UiStatePanel
      v-else-if="(loadErr || calErr) && !merged.length"
      role="alert"
      state="error"
      title="活动加载失败"
      :description="errMsg"
      @retry="refresh"
    />
    <template v-else>
      <UiStatePanel v-if="calErr && source !== 'community'" role="alert" compact state="error" title="官方日历刷新失败" :description="calErr" @retry="loadCal(true)" />
      <UiStatePanel v-if="loadErr && source !== 'official'" role="alert" compact state="error" title="社区活动刷新失败" :description="loadErr" @retry="load" />
      <UiStatePanel
        v-if="!filtered.length"
        state="empty"
        icon="pi-calendar"
        title="暂无活动"
        :description="emptyDesc"
      />
      <div v-else class="ev-list">
        <section v-for="g in groups" :key="g.label" class="ev-day" :aria-label="g.label">
          <h2 class="ev-day-head t-num">{{ g.label }}</h2>
          <article
            v-for="it in g.items"
            :key="it.key"
            class="ui-card ev-card"
            :class="{ 'is-live': it.live }"
          >
            <div v-clickable="() => toggle(it.key)" class="ev-row">
              <img v-if="it.cover" :src="it.cover" class="ev-cover" :alt="it.title" loading="lazy" @error="hideImg" />
              <div v-else class="ev-cover ev-nocover" aria-hidden="true"><i class="pi pi-calendar"></i></div>
              <div class="ev-info">
                <div class="ev-title-row">
                  <b class="ev-name" :title="it.title">{{ it.title }}</b>
                  <UiBadge v-if="it.live" class="ev-live" tone="success" dot>LIVE</UiBadge>
                  <UiBadge v-if="it.featured" tone="warn" icon="pi-star">精选</UiBadge>
                </div>
                <div class="ev-sub">
                  <span v-if="it.timeText" class="ev-time t-mono t-num"><i class="pi pi-clock" aria-hidden="true"></i>{{ it.timeText }}</span>
                  <UiBadge v-if="it.category" tone="neutral">{{ it.category }}</UiBadge>
                  <UiBadge v-for="t in it.tags" :key="t" tone="neutral">{{ t }}</UiBadge>
                  <UiBadge tone="info">{{ it.srcLabel }}</UiBadge>
                </div>
                <small v-if="it.groupName || it.meta" class="ev-group">
                  <span
                    v-if="it.groupName"
                    v-clickable.stop="() => it.groupId && openGroup({ groupId: it.groupId, name: it.groupName })"
                    class="ev-glink"
                  >{{ it.groupName }}</span>
                  <template v-if="it.groupName && it.meta"> · </template>
                  <template v-if="it.meta">{{ it.meta }}</template>
                </small>
                <p v-if="it.desc && expanded !== it.key" class="ev-snippet">{{ it.desc }}</p>
              </div>
              <i class="pi ev-arrow" :class="expanded === it.key ? 'pi-chevron-up' : 'pi-chevron-down'" aria-hidden="true"></i>
            </div>
            <div v-if="expanded === it.key" class="ev-detail">
              <p v-if="it.desc" class="ev-desc">{{ it.desc }}</p>
              <p v-if="it.join" class="ev-join"><b>参加方式：</b>{{ it.join }}</p>
              <p v-if="!it.desc && !it.join" class="ev-desc ev-dim">暂无活动简介。</p>
              <div class="ev-actions">
                <UiButton v-if="it.groupId" size="xs" icon="pi-users" @click="openGroup(it.groupId)">{{ it.kind === 'official' ? '所属群组' : '打开群组' }}</UiButton>
                <UiButton v-if="safeHttpUrl(it.pageUrl)" size="xs" variant="ghost" icon="pi-external-link" @click="openPage(it.pageUrl)">{{ it.pageLabel }}</UiButton>
              </div>
            </div>
          </article>
        </section>
        <div v-if="showCalMore" class="ev-more">
          <UiButton variant="ghost" :loading="calLoading" @click="loadCal(false)">加载更多官方活动</UiButton>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.ev { min-width: 0; }
.ev-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; width: 100%; min-width: 0; }
.ev-search { flex: 1 1 200px; max-width: 280px; margin-left: auto; }
.ev-list { display: flex; flex-direction: column; gap: 16px; }
.ev-day { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.ev-day-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-dim);
  letter-spacing: 0.02em;
}
.ev-day-head::after { content: ''; flex: 1; height: 1px; background: var(--border-soft); }
.ev-card { padding: 0; overflow: hidden; }
.ev-card.is-live { border-left: 3px solid var(--ok); }
.ev-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 10px 12px;
  cursor: pointer;
}
.ev-row:hover { background: var(--surface-2); }
.ev-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-lg); }
.ev-cover {
  width: 72px;
  height: 52px;
  border-radius: var(--r-md);
  object-fit: cover;
  flex: none;
  background: var(--surface-2);
}
.ev-nocover { display: flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 18px; }
.ev-info { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 5px; }
.ev-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ev-name {
  min-width: 0;
  font-size: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ev-live :deep(.ui-badge__dot) { animation: ev-pulse 1.6s ease-in-out infinite; }
@keyframes ev-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(0.7); }
}
@media (prefers-reduced-motion: reduce) {
  .ev-live :deep(.ui-badge__dot) { animation: none; }
}
.ev-sub { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 11px; color: var(--text-dim); }
.ev-time {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-xs);
  background: var(--surface-2);
  font-size: 11px;
  color: var(--text);
}
.ev-time i { font-size: 10px; color: var(--accent); }
.ev-group { font-size: 11px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ev-glink:hover { color: var(--accent); text-decoration: underline; }
.ev-snippet {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-dim);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.ev-arrow { color: var(--text-dim); flex: none; font-size: 11px; margin-top: 4px; }
.ev-detail { padding: 0 12px 12px 96px; border-top: 1px solid var(--border-soft); }
.ev-desc,
.ev-join { margin: 8px 0 0; font-size: 12px; line-height: 1.7; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; }
.ev-join b { color: var(--text-dim); }
.ev-dim { color: var(--text-dim); }
.ev-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.ev-more { display: flex; justify-content: center; padding: 4px 0; }

@media (max-width: 899px) {
  .ev-search { max-width: none; margin-left: 0; flex-basis: 100%; }
  .ev-cover { width: 56px; height: 42px; }
  .ev-detail { padding-left: 12px; }
}
</style>
