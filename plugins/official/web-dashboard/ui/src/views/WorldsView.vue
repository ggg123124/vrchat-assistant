<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import { get } from '../api.js';
import { date, fmtMin, reltime } from '../utils.js';
import { openWorld, setView } from '../store.js';
import { toast } from '../toast.js';
import { usePersistedRef } from '../composables/usePersistedRef.js';
import { cleanList } from '../utils/listShapes.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent: 世界足迹。个人近期访问世界（recent-worlds）+ 好友热门世界排行（friend-world-stats）。
const worlds = ref(null);
const loading = ref(false);
// 持久错误态：toast 只存在 3 秒，断网时不能让界面落到「暂无足迹」把失败说成「没逛过」
const loadErr = ref('');
const onlyFlags = ref([]);   // 'noted' | 'fav'
const q = ref('');

// 排序（usePersistedRef 统一持久化）：recent | minutes | visits
const sortBy = usePersistedRef('ws_sort', 'recent');
const SORT_OPTIONS = [
  { value: 'recent', label: '最近访问' },
  { value: 'minutes', label: '停留时长' },
  { value: 'visits', label: '访问次数' },
];
const FLAG_OPTIONS = [
  { value: 'noted', label: '只看有备注', icon: 'pi-pencil' },
  { value: 'fav', label: '只看收藏', icon: 'pi-star' },
];

// 好友地图统计：好友群体最近 N 天去过的世界热度
const fws = ref(null);
const fwsErr = ref('');
const fwsDays = ref(30);
const fwsOpen = ref(true);
const fwsExpanded = ref(false);
const FWS_DAY_OPTIONS = [
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: 90, label: '90 天' },
];
const visibleFws = computed(() => {
  const list = fws.value || [];
  return fwsExpanded.value || list.length <= 6 ? list : list.slice(0, 6);
});

// 请求序号防乱序覆盖：快速切「7天→90天」时，7 天的旧响应后到不得覆盖 90 天的结果
let fwsSeq = 0;
async function loadFws() {
  const mySeq = ++fwsSeq;
  try {
    const r = await get(`/api/dashboard/friend-world-stats?days=${fwsDays.value}&limit=12`);
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    if (mySeq === fwsSeq) {
      fws.value = cleanList((r && r.stats) || []);
      fwsErr.value = '';
    }
  } catch (err) {
    // 失败不写正常态（[] =「确实没有」）⇒ 保持旧值 + 如实报错
    if (mySeq === fwsSeq) {
      fwsErr.value = String((err && err.message) || err);
      toast('好友地图统计加载失败：' + fwsErr.value, 'error');
    }
  }
}
watch(fwsDays, () => loadFws());

let loadSeq = 0;
async function load() {
  const mySeq = ++loadSeq;
  loading.value = true;
  try {
    const r = await get('/api/dashboard/recent-worlds?limit=60');
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    if (mySeq === loadSeq) {
      worlds.value = cleanList((r && r.worlds) || []);
      loadErr.value = '';
    }
  } catch (e) {
    if (mySeq === loadSeq) {
      loadErr.value = String((e && e.message) || e);
      toast('加载足迹失败：' + loadErr.value, 'error');
    }
  } finally {
    if (mySeq === loadSeq) loading.value = false;
  }
}
function reload() {
  loadFws();
  return load();
}
onMounted(() => {
  load();
  loadFws();
});

const shown = computed(() => {
  let list = worlds.value || [];
  const query = q.value.trim().toLowerCase();
  if (query) list = list.filter((w) => (w.worldName || w.name || '').toLowerCase().includes(query));
  if (onlyFlags.value.includes('noted')) list = list.filter((w) => w.note);
  if (onlyFlags.value.includes('fav')) list = list.filter((w) => w.favorited);
  // 最近（服务端已按 lastSeen 倒序）/ 停留时长 / 访问次数
  if (sortBy.value === 'visits') list = [...list].sort((a, b) => (b.visits || 0) - (a.visits || 0));
  else if (sortBy.value === 'minutes') list = [...list].sort((a, b) => (b.minutes || 0) - (a.minutes || 0));
  return list;
});
const maxMinutes = computed(() => Math.max(1, ...(worlds.value || []).map((w) => w.minutes || 0)));
const hasFilter = computed(() => Boolean(q.value.trim()) || onlyFlags.value.length > 0);
function clearFilters() {
  q.value = '';
  onlyFlags.value = [];
}
function hideImg(e) {
  e.target.style.display = 'none';
}
</script>

<template>
  <div class="ui-page ws" data-view-ready="worlds">
    <UiPageHeader
      title="世界足迹"
      icon="pi-globe"
      :badge="worlds ? worlds.length : 0"
      :loading="loading"
      subtitle="个人近期访问世界时长统计与好友热门世界排行"
    >
      <template #actions>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" @click="reload">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiSegmented v-model="sortBy" :options="SORT_OPTIONS" aria-label="足迹排序" />
          <UiSearchInput v-model="q" class="ws-search" placeholder="过滤世界名" aria-label="过滤世界名" />
        </div>
        <div class="ui-toolbar-row">
          <UiChipGroup v-model="onlyFlags" :options="FLAG_OPTIONS" multiple aria-label="足迹筛选" />
        </div>
      </template>
    </UiPageHeader>

    <section class="ui-card ui-section ws-fws">
      <div class="ui-section-head">
        <button
          type="button"
          class="ws-fws-toggle"
          :aria-expanded="fwsOpen"
          @click="fwsOpen = !fwsOpen"
        >
          <i :class="fwsOpen ? 'pi pi-chevron-down' : 'pi pi-chevron-right'" aria-hidden="true"></i>
          <h2 class="ws-fws-title">好友常去世界 Top 排行</h2>
          <span class="ws-fws-sub">最近 {{ fwsDays }} 天 · 按去过的好友数排序</span>
        </button>
        <UiSegmented v-if="fwsOpen" v-model="fwsDays" :options="FWS_DAY_OPTIONS" aria-label="统计天数" />
      </div>
      <template v-if="fwsOpen">
        <UiStatePanel v-if="fws === null && fwsErr" state="error" compact title="好友世界统计加载失败" :description="fwsErr" @retry="loadFws" />
        <UiStatePanel v-else-if="fws === null" state="loading" compact title="加载中" />
        <UiStatePanel v-else-if="!fws.length" state="empty" compact title="暂无好友世界记录" description="统计会自动累积" />
        <template v-else>
          <div class="ws-fws-list">
            <div
              v-for="(s, idx) in visibleFws"
              :key="s.worldId || idx"
              class="ws-fws-row"
              v-clickable="() => s.worldId && openWorld(s.worldId)"
            >
              <span class="ws-fws-rank t-mono">#{{ idx + 1 }}</span>
              <img v-if="s.imageUrl" :src="s.imageUrl" class="ws-fws-thumb" :alt="s.worldName || '世界封面'" loading="lazy" @error="hideImg" />
              <div v-else class="ws-fws-thumb ws-fws-thumb-empty"><i class="pi pi-globe" aria-hidden="true"></i></div>
              <div class="ws-fws-info">
                <span class="world-link ws-fws-name" :title="s.worldName || s.worldId">{{ s.worldName || s.worldId }}</span>
                <small
                  class="ws-fws-meta"
                  :title="s.visitors + ' 位好友去过 · ' + s.visits + ' 次' + ((s.friends || []).length ? ' · ' + (s.friends || []).join('、') : '')"
                >
                  {{ s.visitors }} 位好友去过 · {{ s.visits }} 次
                  <template v-if="(s.friends || []).length"> · {{ (s.friends || []).join('、') }}</template>
                </small>
              </div>
              <UiButton size="xs" variant="ghost" icon="pi-external-link" title="打开世界页" aria-label="打开世界页" @click.stop="openWorld(s.worldId)" />
            </div>
          </div>
          <div v-if="fws.length > 6" class="ws-fws-more">
            <UiButton variant="ghost" :icon="fwsExpanded ? 'pi-chevron-up' : 'pi-chevron-down'" @click="fwsExpanded = !fwsExpanded">
              {{ fwsExpanded ? '收起' : '展开全部 ' + fws.length + ' 个' }}
            </UiButton>
          </div>
        </template>
      </template>
    </section>

    <UiStatePanel v-if="loading && !worlds" state="loading" title="正在加载足迹" />
    <!-- 错误态排在空态之前：断网时不能显示「暂无足迹」 -->
    <UiStatePanel
      v-else-if="loadErr && !worlds"
      role="alert"
      state="error"
      title="加载足迹失败"
      :description="loadErr + '（这不代表没有足迹，是请求本身失败了）'"
      @retry="reload"
    />
    <template v-else>
      <UiStatePanel
        v-if="loadErr"
        role="alert"
        state="error"
        compact
        title="足迹刷新失败，当前显示的是旧数据"
        :description="loadErr"
        @retry="reload"
      />
      <UiStatePanel
        v-if="!shown.length"
        state="empty"
        icon="pi-globe"
        :title="hasFilter ? '没有匹配的世界' : '暂无足迹'"
        :description="hasFilter ? '' : '去逛逛，回来就有了'"
      >
        <template #actions>
          <UiButton v-if="hasFilter" icon="pi-filter-slash" @click="clearFilters">清除筛选</UiButton>
          <UiButton v-else icon="pi-list" @click="setView('feed')">去动态页看看</UiButton>
        </template>
      </UiStatePanel>
      <div v-else class="ui-grid-media">
        <div
          v-for="(w, i) in shown"
          :key="w.worldId || i"
          class="ui-card ui-card-interactive ws-card"
          v-clickable="() => openWorld(w.worldId)"
        >
          <div class="ws-imgwrap">
            <img
              v-if="w.imageUrl || w.thumbnailUrl"
              class="ws-img"
              :src="w.imageUrl || w.thumbnailUrl"
              :alt="w.worldName || w.name || '世界封面'"
              loading="lazy"
              @error="hideImg"
            />
            <div v-else class="ws-img ws-img-empty"><i class="pi pi-globe" aria-hidden="true"></i></div>
            <UiBadge v-if="i === 0 && sortBy === 'recent' && !hasFilter" class="ws-latest" tone="accent">最近</UiBadge>
            <div v-if="w.favorited || w.note" class="ws-flags">
              <i v-if="w.note" class="pi pi-pencil ws-flag" title="有备注" aria-label="有备注"></i>
              <i v-if="w.favorited" class="pi pi-star-fill ws-flag ws-flag-fav" title="已收藏的世界" aria-label="已收藏的世界"></i>
            </div>
          </div>
          <div class="ws-info">
            <b class="ws-name" :title="w.worldName || w.name">{{ w.worldName || w.name || w.worldId }}</b>
            <div class="ws-meta">
              <span class="ws-time t-mono" :title="date(w.lastSeen)">{{ reltime(w.lastSeen) }}<small>{{ date(w.lastSeen) }}</small></span>
              <span v-if="w.visits" class="ws-visits t-num" title="访问次数">x {{ w.visits }}</span>
            </div>
            <div v-if="w.minutes" class="ws-dur" :title="'30 天内游玩 ' + fmtMin(w.minutes)">
              <span class="ws-bar-track" role="progressbar" :aria-valuenow="w.minutes" aria-valuemin="0" :aria-valuemax="maxMinutes" :aria-label="'停留时长 ' + fmtMin(w.minutes)">
                <span class="ws-bar" :style="{ width: Math.max(4, Math.round((w.minutes / maxMinutes) * 100)) + '%' }"></span>
              </span>
              <span class="ws-min t-num">{{ fmtMin(w.minutes) }}</span>
            </div>
            <span v-if="w.note" class="ws-note" :title="w.note">{{ w.note }}</span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.ws { min-width: 0; }
.ws-search { flex: 1 1 200px; max-width: 320px; min-width: 140px; margin-left: auto; }
.ws-fws { min-width: 0; }
.ws-fws-toggle { display: inline-flex; align-items: center; gap: 8px; background: none; border: none; padding: 0; margin: 0; color: var(--text); font-family: inherit; cursor: pointer; min-width: 0; text-align: left; }
.ws-fws-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-xs); }
.ws-fws-title { margin: 0; font-size: 13px; font-weight: 700; }
.ws-fws-sub { font-size: 11px; color: var(--text-dim); }
.ws-fws-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 8px; }
.ws-fws-row { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface-2); cursor: pointer; transition: border-color 0.12s; }
.ws-fws-row:hover { border-color: var(--accent); }
.ws-fws-rank { flex: none; width: 28px; font-size: 11px; font-weight: 700; color: var(--text-dim); }
.ws-fws-thumb { flex: none; width: 56px; aspect-ratio: 16 / 9; border-radius: var(--r-xs); object-fit: cover; background: var(--surface-3); display: block; }
.ws-fws-thumb-empty { display: flex; align-items: center; justify-content: center; color: var(--text-dim); }
.ws-fws-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ws-fws-name { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
.ws-fws-meta { font-size: 11px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-fws-more { display: flex; justify-content: center; }

.ws-card { position: relative; padding: 0; overflow: hidden; display: flex; flex-direction: column; }
.ws-imgwrap { position: relative; }
.ws-img { width: 100%; aspect-ratio: 16 / 9; object-fit: cover; display: block; background: var(--surface-3); }
.ws-img-empty { display: flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 22px; }
.ws-latest { position: absolute; top: 6px; left: 6px; background: var(--accent-solid); color: var(--on-accent); }
.ws-flags { position: absolute; top: 6px; right: 6px; display: flex; align-items: center; gap: 6px; background: var(--overlay-soft); border-radius: 999px; padding: 3px 8px; }
.ws-flag { color: var(--on-overlay); font-size: 11px; }
.ws-flag-fav { color: var(--star); }
.ws-info { padding: 8px 10px 10px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.ws-name { font-size: 12px; font-weight: 600; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; display: block; }
.ws-meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--text-dim); min-width: 0; }
.ws-time { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.ws-time small { margin-left: 4px; font-size: 11px; }
.ws-visits { flex: none; background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: 999px; padding: 0 6px; line-height: 16px; font-size: 11px; color: var(--text-dim); white-space: nowrap; }
.ws-dur { display: flex; align-items: center; gap: 6px; }
.ws-bar-track { flex: 1; height: 4px; background: var(--surface-3); border-radius: 2px; overflow: hidden; display: block; }
.ws-bar { display: block; height: 100%; background: var(--accent); border-radius: 2px; }
.ws-min { flex: none; font-size: 11px; color: var(--text-dim); white-space: nowrap; }
.ws-note { font-size: 11px; color: var(--accent); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; display: block; }

@media (max-width: 899px) {
  .ws-search { max-width: none; flex-basis: 100%; margin-left: 0; }
  .ws-fws-list { grid-template-columns: 1fr; }
}
</style>
