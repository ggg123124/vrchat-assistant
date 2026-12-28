<script setup>
import { ref, onMounted, computed } from 'vue';
import { get } from '../api.js';
import { fmtMin } from '../utils.js';
import { openUser } from '../store.js';
import { toast } from '../toast.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiStatCard from '../components/ui/UiStatCard.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent note: charts (aligned with VRCX Charts). Sources:
//   /stats (byHour / byType / byDay / topFriends), /game-sessions (play time), /activity-heatmap (hours online per day).
const days = ref(7);
const stats = ref({});
const gameStats = ref({});
const heatmap = ref(null);
const loading = ref(false);
const loadErr = ref('');
const partialErr = ref('');

const RANGE_OPTIONS = [
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
];

// AI Agent note: seq guard. A range switch while loading issues a new request; stale responses are dropped.
let seq = 0;
async function load() {
  const mySeq = ++seq;
  loading.value = true;
  try {
    loadErr.value = '';
    partialErr.value = '';
    const settled = await Promise.allSettled([
      get(`/api/dashboard/stats?days=${days.value}`),
      get(`/api/dashboard/game-sessions?days=${days.value}`),
      get(`/api/dashboard/activity-heatmap?days=${Math.min(days.value, 30)}`),
    ]);
    if (mySeq !== seq) return;
    const isOk = (res) => res.status === 'fulfilled' && !(res.value && (res.value.error || res.value.ok === false));
    const errOf = (res) => {
      if (res.status === 'rejected') return (res.reason && (res.reason.message || String(res.reason))) || '原因未知';
      if (res.value && res.value.error) return String(res.value.error);
      if (res.value && res.value.ok === false) return '服务端未确认';
      return '';
    };
    if (isOk(settled[0])) stats.value = settled[0].value || {};
    if (isOk(settled[1])) gameStats.value = settled[1].value || {};
    if (isOk(settled[2])) heatmap.value = settled[2].value || null;
    // AI Agent note: allSettled never rejects, and HTTP 200 { error } must also count as failed.
    const okCount = settled.filter(isOk).length;
    if (okCount === 0) {
      const why = settled.map(errOf).find(Boolean) || '原因未知';
      loadErr.value = why;
      toast('图表数据加载失败：' + why, 'error');
    } else if (okCount < settled.length) {
      const detail = settled.map(errOf).filter(Boolean).join('；');
      partialErr.value = detail;
      toast('部分图表数据加载失败（' + (settled.length - okCount) + '/' + settled.length + '）：' + detail, 'warn');
    }
  } finally {
    if (mySeq === seq) loading.value = false;
  }
}

function setDays(d) {
  if (days.value === d) return;
  days.value = d;
  load();
}

const byHour = computed(() => (Array.isArray(stats.value.byHour) ? stats.value.byHour : []));
const byDay = computed(() => (Array.isArray(stats.value.byDay) ? stats.value.byDay : []));
const byType = computed(() => (Array.isArray(stats.value.byType) ? stats.value.byType : []));
const topFriends = computed(() => (Array.isArray(stats.value.topFriends) ? stats.value.topFriends : []));
const maxHour = computed(() => Math.max(1, ...byHour.value.map((h) => Number(h.value) || 0)));
const dayMax = computed(() => Math.max(1, ...byDay.value.map((d) => Number(d.count) || 0)));
const typeTotal = computed(() => byType.value.reduce((a, x) => a + (Number(x.count) || 0), 0));
const maxTopCount = computed(() => Math.max(1, ...topFriends.value.map((f) => Number(f.count) || 0)));
const TYPE_LABEL = {
  'friend-online': '上线', 'friend-offline': '离线', 'friend-location': '位置',
  'friend-active': '状态', 'friend-update': '资料', 'friend-update-avatar': '模型',
  'friend-update-bio': '简介', 'friend-update-status': '状态', 'user-location': '本人位置',
  'user-update': '本人资料', 'notification': '通知', 'notification-v2': '通知',
  'friend-add': '加好友', 'friend-delete': '删好友', 'group-joined': '入群',
  'content-refresh': '内容库', 'unknown': '未知',
};
const typeLabel = (t) => TYPE_LABEL[t] || t;
const pct = (v, max) => Math.max(4, Math.round(((Number(v) || 0) / max) * 100)) + '%';

// AI Agent note: heatmap.days = [{ date, hours: [0/1 x 24] }] in UTC hours (aligned with VRCX InstanceActivity).
// Folded into a 7 (weekday) x 24 (hour) grid: each cell counts how many days were online in that slot.
const heatRows = computed(() => (heatmap.value && Array.isArray(heatmap.value.days) ? heatmap.value.days : []));
const heatTotal = computed(() => heatRows.value.reduce((a, d) => a + (Array.isArray(d.hours) ? d.hours.reduce((x, v) => x + (v ? 1 : 0), 0) : 0), 0));
const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const heatGrid = computed(() => {
  const grid = WEEKDAYS.map(() => Array.from({ length: 24 }, () => 0));
  for (const row of heatRows.value) {
    const t = new Date(String(row.date) + 'T00:00:00Z').getUTCDay();
    if (Number.isNaN(t) || !Array.isArray(row.hours)) continue;
    const wd = (t + 6) % 7;
    row.hours.forEach((v, h) => { if (v && h < 24) grid[wd][h] += 1; });
  }
  return grid;
});
const heatMax = computed(() => Math.max(1, ...heatGrid.value.flat()));
const heatLevel = (n) => (n <= 0 ? 0 : Math.min(4, Math.ceil((n / heatMax.value) * 4)));
const HOUR_TICKS = Array.from({ length: 24 }, (_, h) => h);

onMounted(load);
</script>

<template>
  <div class="ui-page ch" data-view-ready="charts">
    <UiPageHeader
      title="统计图表"
      icon="pi-chart-bar"
      subtitle="在线活跃热力图、时段分布、游戏会话时长与高频互动统计"
    >
      <template #actions>
        <UiSegmented
          class="ch-range"
          size="sm"
          :model-value="days"
          :options="RANGE_OPTIONS"
          aria-label="统计天数"
          @update:model-value="setDays"
        />
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" aria-label="刷新" @click="load">刷新</UiButton>
      </template>
    </UiPageHeader>

    <UiStatePanel v-if="loading && !stats.totalEvents" state="loading" title="正在加载图表..." />

    <div v-else class="ch-body">
      <div class="ch-kpis">
        <UiStatCard label="当前在线好友" :value="stats.onlineNow || 0" icon="pi-users" tone="success" />
        <UiStatCard label="动态事件总数" :value="stats.totalEvents || 0" icon="pi-bolt" tone="accent" />
        <UiStatCard label="游玩总时长" :value="fmtMin(gameStats.totalMinutes) || '0 分钟'" icon="pi-clock" tone="info" />
        <UiStatCard label="游戏会话数" :value="gameStats.count || 0" icon="pi-play" tone="warn" />
      </div>

      <UiStatePanel
        v-if="loadErr"
        role="alert"
        state="error"
        title="图表数据加载失败"
        :description="loadErr + '。下面各段的「暂无数据」可能是失败的假象，不代表真的没有记录。'"
        @retry="load"
      />
      <UiStatePanel
        v-else-if="partialErr"
        role="alert"
        compact
        state="error"
        title="部分图表数据加载失败"
        :description="partialErr"
        @retry="load"
      />

      <section class="ui-card chart-sec" aria-labelledby="ch-heat-title">
        <div class="ui-section-head">
          <h2 id="ch-heat-title" class="sec-title">在线热图（世界时 UTC · 近 {{ heatRows.length }} 天）</h2>
          <UiBadge v-if="heatTotal" tone="neutral" mono>{{ heatTotal }} 时段</UiBadge>
        </div>
        <!-- AI Agent note: emptiness is decided by heatTotal, not heatRows.length. The backend always
             returns N day objects (all-zero hours still count as rows), so row count says nothing about data. -->
        <div v-if="heatTotal" class="hm-wrap">
          <div class="hm-scroll">
            <div class="hm-grid" role="group" aria-label="每周在线时段热力图（周几 x 小时，UTC）">
              <span class="hm-corner" aria-hidden="true"></span>
              <span v-for="h in HOUR_TICKS" :key="'t' + h" class="hm-hour t-mono" aria-hidden="true">{{ h % 3 === 0 ? String(h).padStart(2, '0') : '' }}</span>
              <template v-for="(wd, r) in WEEKDAYS" :key="wd">
                <span class="hm-wd">{{ wd }}</span>
                <span
                  v-for="(n, h) in heatGrid[r]"
                  :key="wd + h"
                  class="hm-cell"
                  :class="'lv-' + heatLevel(n)"
                  role="img"
                  :aria-label="wd + ' ' + String(h).padStart(2, '0') + ':00 UTC，在线 ' + n + ' 天'"
                  :title="wd + ' ' + String(h).padStart(2, '0') + ':00 UTC · 在线 ' + n + ' 天'"
                ></span>
              </template>
            </div>
          </div>
          <div class="hm-legend">
            <span class="hm-axis t-mono">00:00 — 23:00 UTC</span>
            <span class="hm-scale">
              <span>少</span>
              <span class="hm-swatch lv-0"></span>
              <span class="hm-swatch lv-1"></span>
              <span class="hm-swatch lv-2"></span>
              <span class="hm-swatch lv-3"></span>
              <span class="hm-swatch lv-4"></span>
              <span>多</span>
            </span>
          </div>
        </div>
        <UiStatePanel v-else compact state="empty" icon="pi-chart-bar" title="暂无在线时段数据" description="需要几天的上下线记录。" />
      </section>

      <section class="ui-card chart-sec" aria-labelledby="ch-hour-title">
        <div class="ui-section-head">
          <h2 id="ch-hour-title" class="sec-title">活跃时段分布（好友上线 · 小时）</h2>
        </div>
        <div v-if="byHour.length" class="chart-panel">
          <div class="bar-chart">
            <div
              v-for="h in byHour"
              :key="h.label"
              class="bar-col t-num"
              role="img"
              :aria-label="h.label + ' 点，' + h.value + ' 次'"
              :title="h.label + ' · ' + h.value + ' 次'"
            >
              <!-- AI Agent note: the numeric value is always in the DOM; CSS reveals it on hover / focus / narrow screens. -->
              <span class="bar-val">{{ h.value }}</span>
              <div class="bar-fill" :style="{ height: pct(h.value, maxHour) }"></div>
              <span class="bar-lbl t-mono">{{ String(h.label).slice(0, 2) }}</span>
            </div>
          </div>
        </div>
        <UiStatePanel v-else compact state="empty" icon="pi-chart-bar" title="暂无上线时段数据" description="需要几天的上下线记录。" />
      </section>

      <section class="ui-card chart-sec" aria-labelledby="ch-day-title">
        <div class="ui-section-head">
          <h2 id="ch-day-title" class="sec-title">每日活动量（近 {{ days }} 天）</h2>
        </div>
        <div v-if="byDay.length" class="chart-panel">
          <div class="day-chart">
            <div
              v-for="d in byDay"
              :key="d.day"
              class="day-col t-num"
              role="img"
              :aria-label="d.day + '，' + d.count + ' 条'"
              :title="d.day + ' · ' + d.count + ' 条'"
            >
              <span class="day-val">{{ d.count }}</span>
              <div class="day-bar" :style="{ height: pct(d.count, dayMax) }"></div>
              <span class="day-lbl t-mono">{{ String(d.day).slice(5).replace('-', '/') }}</span>
            </div>
          </div>
        </div>
        <UiStatePanel v-else compact state="empty" icon="pi-chart-bar" title="暂无每日数据" description="需要跨天的记录。" />
      </section>

      <div class="ch-cols">
        <section class="ui-card chart-sec" aria-labelledby="ch-top-title">
          <div class="ui-section-head">
            <h2 id="ch-top-title" class="sec-title">活跃好友排行（近 {{ days }} 天）</h2>
            <UiBadge v-if="topFriends.length" tone="neutral" mono>{{ topFriends.length }} 位</UiBadge>
          </div>
          <div v-if="topFriends.length" class="top-list">
            <button
              v-for="(f, i) in topFriends"
              :key="f.userId"
              type="button"
              class="top-row"
              :aria-label="'查看 ' + (f.displayName || f.userId)"
              @click="openUser(f.userId)"
            >
              <span class="top-bar" :style="{ width: pct(f.count, maxTopCount) }" aria-hidden="true"></span>
              <span class="top-rank t-num" :class="{ 'is-top': i < 3 }">{{ i + 1 }}</span>
              <UiAvatar size="xs" :src="f.userIcon || f.thumbnail || f.avatarUrl || ''" :name="f.displayName || f.userId" />
              <span class="top-name" :title="f.displayName || f.userId">{{ f.displayName || f.userId }}</span>
              <span class="top-count t-num">{{ f.count }} 条</span>
            </button>
          </div>
          <UiStatePanel v-else compact state="empty" icon="pi-users" title="暂无好友活动数据" description="好友有动态后自动累积。" />
        </section>

        <section class="ui-card chart-sec" aria-labelledby="ch-type-title">
          <div class="ui-section-head">
            <h2 id="ch-type-title" class="sec-title">事件类型分布（共 {{ typeTotal }} 条）</h2>
            <UiBadge v-if="byType.length" tone="neutral" mono>{{ byType.length }} 类</UiBadge>
          </div>
          <div v-if="byType.length" class="type-list">
            <div v-for="t in byType.slice(0, 12)" :key="t.type" class="type-row">
              <span class="tp-name" :title="typeLabel(t.type) + '（' + t.type + '）'">{{ typeLabel(t.type) }}</span>
              <div class="tp-bar"><div class="tp-fill" :style="{ width: Math.max(2, Math.round((Number(t.count) / (typeTotal || 1)) * 100)) + '%' }"></div></div>
              <span class="tp-count t-num">{{ t.count }}</span>
            </div>
          </div>
          <UiStatePanel v-else compact state="empty" icon="pi-bolt" title="暂无事件数据" description="事件库为空或筛选过窄。" />
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ch { min-width: 0; }
.ch-range { flex: none; }
.hm-corner { display: block; }
.hm-axis { letter-spacing: 0.02em; }
.ch-body { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.ch-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
.ch-kpis :deep(.ui-stat__value) { font-size: clamp(14px, 1.25vw, 19px); white-space: nowrap; word-break: keep-all; }
.ch-cols { display: grid; grid-template-columns: 1fr; gap: 14px; }
.chart-sec { display: flex; flex-direction: column; gap: 10px; }
.sec-title { margin: 0; font-size: 13px; font-weight: 700; }

.hm-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--surface-2);
}
.hm-scroll { overflow-x: auto; }
.hm-grid {
  display: grid;
  grid-template-columns: 34px repeat(24, minmax(14px, 1fr));
  gap: 3px;
  min-width: 480px;
  align-items: center;
}
.hm-hour { font-size: 9px; color: var(--text-dim); text-align: center; }
.hm-wd { font-size: 10px; color: var(--text-dim); }
.hm-cell {
  display: block;
  aspect-ratio: 1 / 1;
  border-radius: 3px;
  border: 1px solid var(--border-soft);
  background: var(--surface-3);
}
.lv-0 { background: var(--surface-3); }
.lv-1 { background: color-mix(in srgb, var(--accent) 28%, var(--surface-3)); border-color: color-mix(in srgb, var(--accent) 30%, var(--border-soft)); }
.lv-2 { background: color-mix(in srgb, var(--accent) 52%, var(--surface-3)); border-color: color-mix(in srgb, var(--accent) 50%, var(--border-soft)); }
.lv-3 { background: color-mix(in srgb, var(--accent) 76%, var(--surface-3)); border-color: color-mix(in srgb, var(--accent) 70%, var(--border-soft)); }
.lv-4 { background: var(--accent); border-color: var(--accent); }
.hm-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border-soft);
  font-size: 10px;
  color: var(--text-dim);
}
.hm-scale { display: inline-flex; align-items: center; gap: 4px; }
.hm-swatch { width: 12px; height: 12px; border-radius: 3px; border: 1px solid var(--border-soft); display: inline-block; }

.chart-panel {
  padding: 10px 10px 8px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--surface-2);
}
.bar-chart,
.day-chart { display: flex; align-items: flex-end; gap: 3px; height: 128px; }
.bar-col,
.day-col {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 3px;
  border-radius: var(--r-xs);
}
.bar-col:hover,
.day-col:hover { background: color-mix(in srgb, var(--accent) 8%, transparent); }
.bar-val,
.day-val { font-size: 9px; line-height: 1; color: var(--text); opacity: 0; transition: opacity 0.12s ease; }
.bar-col:hover .bar-val,
.day-col:hover .day-val,
.bar-col:focus-within .bar-val,
.day-col:focus-within .day-val { opacity: 1; }
.bar-fill,
.day-bar {
  width: 100%;
  min-height: 3px;
  background: var(--accent);
  border-radius: 3px 3px 0 0;
  opacity: 0.85;
}
.bar-fill { max-width: 18px; }
.day-bar { max-width: 22px; }
.bar-col:hover .bar-fill,
.day-col:hover .day-bar { opacity: 1; }
.bar-lbl,
.day-lbl {
  max-width: 100%;
  font-size: 9px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.top-list,
.type-list { display: flex; flex-direction: column; gap: 6px; }
.top-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  overflow: hidden;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--surface-2);
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
}
.top-row:hover { border-color: var(--accent); background: var(--surface-3); }
.top-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.top-bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  pointer-events: none;
}
.top-rank {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: var(--r-sm);
  background: var(--surface-3);
  font-size: 11px;
  font-weight: 700;
  color: var(--text-dim);
}
.top-rank.is-top {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
}
.top-row :deep(.ui-avatar) { position: relative; z-index: 1; flex: none; }
.top-name {
  position: relative;
  z-index: 1;
  flex: 1;
  min-width: 0;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.top-count { position: relative; z-index: 1; flex: none; font-size: 11px; color: var(--text-dim); }
.type-row { display: flex; align-items: center; gap: 10px; }
.tp-name { width: 90px; flex: none; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tp-bar {
  flex: 1;
  height: 8px;
  overflow: hidden;
  border: 1px solid var(--border-soft);
  border-radius: 4px;
  background: var(--surface-2);
}
.tp-fill { height: 100%; background: var(--accent); border-radius: 4px; }
.tp-count { width: 42px; text-align: right; font-size: 11px; color: var(--text-dim); }

@media (min-width: 1120px) {
  .ch-cols { grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
}

@media (max-width: 900px) {
  .bar-val,
  .day-val { opacity: 1; }
}

@media (max-width: 899px) {
  .ch-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .ch-kpis :deep(.ui-stat) { padding: 10px 12px; }
  .ch-kpis :deep(.ui-stat__value) { font-size: clamp(14px, 3.9vw, 18px); white-space: nowrap; word-break: keep-all; }
  .hm-grid { gap: 2px; }
  .top-row { padding: 9px 10px; min-height: 36px; }
}
</style>
