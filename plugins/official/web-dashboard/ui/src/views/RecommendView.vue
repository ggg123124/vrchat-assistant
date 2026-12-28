<script setup>
import { ref, onMounted, computed } from 'vue';
import { get, post } from '../api.js';
import { openWorld } from '../store.js';
import { toast } from '../toast.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent note: multi-source world recommendations (local x PlanetVRC x user feedback) with
// explainable reasons. Feedback (rate / visited) feeds back into the recommendation engine.
const theme = ref('default');
const data = ref(null);
const loading = ref(false);
const loadErr = ref('');
const q = ref('');
const ratedMap = ref({});
const visitedMap = ref({});

const THEME_OPTIONS = [
  { value: 'default', label: '综合' },
  { value: 'sleep', label: '助眠' },
  { value: 'chat', label: '聊天' },
  { value: 'onsen', label: '温泉' },
  { value: 'game', label: '游戏' },
];

// AI Agent note: seq guard. A theme switch while loading issues a new request at once and the
// stale response is dropped (an early-return on loading would swallow the switch).
let seq = 0;
async function load() {
  const mySeq = ++seq;
  loading.value = true;
  try {
    loadErr.value = '';
    const r = await get(`/api/dashboard/recommend-worlds?theme=${theme.value}`, 40000);
    if (mySeq !== seq) return;
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    data.value = r;
  } catch (e) {
    // AI Agent note: keep the previously loaded data; only surface a persistent error state.
    // Clearing data would turn a failed request into "no recommendations yet".
    if (mySeq === seq) {
      loadErr.value = String((e && e.message) || e);
      toast('加载推荐失败：' + loadErr.value, 'error');
    }
  } finally {
    if (mySeq === seq) loading.value = false;
  }
}

function setTheme(t) {
  if (theme.value === t) return;
  theme.value = t;
  load();
}

const recs = computed(() => (data.value && Array.isArray(data.value.recommended) ? data.value.recommended : []).filter((w) => w && typeof w === 'object'));
const filtered = computed(() => {
  const query = q.value.trim().toLowerCase();
  if (!query) return recs.value;
  return recs.value.filter((w) =>
    (w.name || '').toLowerCase().includes(query) ||
    (w.authorName || '').toLowerCase().includes(query) ||
    (w.worldId || '').toLowerCase().includes(query) ||
    tagList(w).some((t) => t.toLowerCase().includes(query)));
});

const fmtHeat = (h) => {
  if (!h) return '';
  const parts = [];
  if (h.occupants) parts.push('在线 ' + h.occupants);
  if (h.officialFavorites) parts.push('收藏 ' + h.officialFavorites);
  if (h.planetVisitors != null) parts.push('访问 ' + Number(h.planetVisitors).toLocaleString());
  return parts.join(' · ');
};
const reasonLabel = (r) => (typeof r === 'string' ? r : (r && r.label) || JSON.stringify(r).slice(0, 60));
function tagList(w) {
  const t = w && w.tags;
  if (!Array.isArray(t)) return [];
  return t.filter((x) => typeof x === 'string' && x).slice(0, 4);
}
const isVisited = (w) => Boolean(w.visited || visitedMap.value[w.worldId]);

// AI Agent note: feedback loop. rating 1 = interested, -1 = not interested; visited lowers later weight.
const acting = ref('');
async function rate(w, rating) {
  if (!w.worldId || acting.value) return;
  acting.value = w.worldId + ':' + rating;
  try {
    const r = await post('/api/dashboard/world/rate', { worldId: w.worldId, rating });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    ratedMap.value = { ...ratedMap.value, [w.worldId]: rating };
    toast(rating === 1 ? '已标记为感兴趣（影响后续推荐）' : rating === -1 ? '已标记为不感兴趣' : '已清除评分', 'success');
  } catch (e) {
    toast('评分失败：' + (e.message || e), 'error');
  } finally {
    acting.value = '';
  }
}
async function markVisited(w) {
  if (!w.worldId || acting.value) return;
  acting.value = w.worldId + ':v';
  try {
    const r = await post('/api/dashboard/world/visited', { worldId: w.worldId });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    visitedMap.value = { ...visitedMap.value, [w.worldId]: true };
    toast('已标记为去过（后续推荐将减少此类）', 'success');
  } catch (e) {
    toast('标记失败：' + (e.message || e), 'error');
  } finally {
    acting.value = '';
  }
}

function hideImg(e) {
  if (e && e.target) e.target.style.display = 'none';
}

onMounted(load);
</script>

<template>
  <div class="ui-page rc" data-view-ready="recommend">
    <UiPageHeader
      title="推荐世界"
      icon="pi-compass"
      :badge="filtered.length"
      subtitle="融合好友常去、社交同玩与社区热度的个性化世界推荐"
    >
      <template #actions>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" aria-label="刷新" @click="load">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiSegmented
            class="rc-theme"
            :model-value="theme"
            :options="THEME_OPTIONS"
            aria-label="推荐主题"
            @update:model-value="setTheme"
          />
          <UiSearchInput
            v-model="q"
            class="rc-search"
            placeholder="搜索世界 / 作者 / 标签…"
            aria-label="搜索推荐世界"
          />
        </div>
      </template>
    </UiPageHeader>

    <p class="rc-legend" title="综合评分 = 收藏x2 + 在线人数x10 + Planet热度 + 主题加分 + 新图加分 + 作者偏好">
      <i class="pi pi-info-circle" aria-hidden="true"></i>
      <span>分数 = 收藏x2 + 在线x10 + Planet 热度 + 主题 / 新图 / 作者加分</span>
    </p>

    <UiStatePanel v-if="loading && !data" state="loading" title="正在生成推荐..." />
    <UiStatePanel
      v-else-if="loadErr && !recs.length"
      role="alert"
      state="error"
      title="加载推荐失败"
      :description="loadErr"
      @retry="load"
    />
    <template v-else>
      <UiStatePanel
        v-if="loadErr"
        role="alert"
        compact
        state="error"
        title="刷新失败，仍显示上次结果"
        :description="loadErr"
        @retry="load"
      />
      <UiStatePanel
        v-if="!filtered.length"
        state="empty"
        icon="pi-compass"
        :title="q ? '无匹配的推荐世界' : '暂无推荐'"
        :description="q ? '换个关键词再试试。' : (data && data.error ? '推荐失败：' + data.error + '（可稍后重试）' : '先给几个世界点「感兴趣」或「标记已去过」，推荐会随反馈变准；也可以稍后重试。')"
      />
      <div v-else class="ui-grid-cards rc-list">
        <article
          v-for="w in filtered"
          :key="(w.worldId || w.name) + ':' + (w.canOpen ? 1 : 0)"
          v-clickable="w.canOpen ? () => openWorld(w.worldId) : null"
          class="ui-card rc-card"
          :class="w.canOpen ? 'ui-card-interactive' : 'rc-disabled'"
        >
          <img
            v-if="w.imageUrl"
            class="rc-cover"
            :src="w.imageUrl"
            :alt="w.name || '世界封面'"
            loading="lazy"
            @error="hideImg"
          />
          <div v-else class="rc-cover rc-nocover" aria-hidden="true"><i class="pi pi-globe"></i></div>
          <div class="rc-body">
            <div class="rc-top">
              <b class="rc-name" :title="w.name || w.worldId || '未知世界'">{{ w.name || w.worldId || '未知世界' }}</b>
              <UiBadge v-if="w.score != null" tone="accent" mono :title="'综合评分 ' + Number(w.score).toFixed(1)">{{ Number(w.score).toFixed(1) }}</UiBadge>
            </div>
            <small class="rc-author">{{ w.authorName || '作者未知' }}{{ w.capacity ? ' · 容量 ' + w.capacity : '' }}</small>
            <small v-if="fmtHeat(w.heat)" class="rc-heat t-num">{{ fmtHeat(w.heat) }}</small>
            <div v-if="(w.reasons && w.reasons.length) || w.source" class="rc-reasons">
              <UiBadge v-if="w.source" tone="info" icon="pi-database">{{ w.source }}</UiBadge>
              <UiBadge v-for="(r, i) in (w.reasons || []).slice(0, 3)" :key="i" tone="accent">{{ reasonLabel(r) }}</UiBadge>
            </div>
            <div v-if="tagList(w).length" class="rc-tags">
              <UiBadge v-for="t in tagList(w)" :key="t" tone="neutral">{{ t }}</UiBadge>
            </div>
            <div class="rc-foot" @click.stop>
              <UiButton
                size="xs"
                variant="outline"
                icon="pi-thumbs-up"
                :active="ratedMap[w.worldId] === 1"
                :loading="acting === w.worldId + ':1'"
                :title="'感兴趣（影响后续推荐）'"
                :aria-label="'感兴趣 ' + (w.name || w.worldId)"
                @click="rate(w, 1)"
              >感兴趣</UiButton>
              <UiButton
                size="xs"
                variant="outline"
                icon="pi-thumbs-down"
                :active="ratedMap[w.worldId] === -1"
                :loading="acting === w.worldId + ':-1'"
                :title="'不感兴趣'"
                :aria-label="'不感兴趣 ' + (w.name || w.worldId)"
                @click="rate(w, -1)"
              >不感兴趣</UiButton>
              <UiButton
                size="xs"
                variant="outline"
                icon="pi-check"
                :active="isVisited(w)"
                :loading="acting === w.worldId + ':v'"
                :title="'标记已去过（后续减少推荐）'"
                :aria-label="'标记已去过 ' + (w.name || w.worldId)"
                @click="markVisited(w)"
              >标记已去过</UiButton>
              <UiBadge v-if="isVisited(w)" tone="success" icon="pi-check-circle" title="已标记为去过">已去过</UiBadge>
            </div>
          </div>
        </article>
      </div>
    </template>
  </div>
</template>

<style scoped>
.rc { min-width: 0; }
.rc-theme { flex: none; }
.rc-search { flex: 1 1 200px; max-width: 320px; margin-left: auto; }
.rc-legend {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 11px;
  color: var(--text-dim);
}
.rc-legend i { font-size: 11px; color: var(--accent); flex: none; }
.rc-list { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
.rc-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  overflow: hidden;
  text-align: left;
}
.rc-card.rc-disabled { opacity: 0.6; cursor: default; }
.rc-cover {
  display: block;
  width: 100%;
  height: 120px;
  object-fit: cover;
  border-radius: var(--r-md);
  background: var(--surface-2);
  flex: none;
}
.rc-nocover {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-dim);
  font-size: 24px;
}
.rc-body { display: flex; flex-direction: column; gap: 5px; min-width: 0; flex: 1; padding: 0 2px 2px; }
.rc-top { display: flex; align-items: center; gap: 8px; min-width: 0; }
.rc-name {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rc-author,
.rc-heat {
  font-size: 11px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rc-reasons,
.rc-tags { display: flex; flex-wrap: wrap; gap: 5px; }
.rc-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid var(--border-soft);
}

@media (max-width: 899px) {
  .rc-search { max-width: none; margin-left: 0; flex-basis: 100%; }
  .rc-list { grid-template-columns: 1fr; }
}
</style>
