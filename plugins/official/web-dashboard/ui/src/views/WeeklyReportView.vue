<script setup>
import { ref, onMounted, onBeforeUnmount, computed } from 'vue';
import { get } from '../api.js';
import { fmtMin } from '../utils.js';
import { openUser, openWorld, openGroup, copyText } from '../store.js';
import { toast } from '../toast.js';
import { cleanList } from '../utils/listShapes.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiStatCard from '../components/ui/UiStatCard.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent note: weekly report (aligned with MCP get_weekly_report): overview + daily world footprint +
// top worlds + top co-play companions + group activity + own online rhythm (Beijing time).
const days = ref(7);
const report = ref(null);
const loading = ref(false);
const loadErr = ref('');

const RANGE_OPTIONS = [
  { value: 7, label: '7 天' },
  { value: 14, label: '14 天' },
  { value: 30, label: '30 天' },
];

// AI Agent note: seq guard. A range switch while loading issues a new request; stale responses are dropped.
let seq = 0;
async function load() {
  const mySeq = ++seq;
  loading.value = true;
  try {
    loadErr.value = '';
    const r = await get(`/api/dashboard/weekly-report?days=${days.value}`);
    if (mySeq !== seq) return;
    if (r && r.error) throw new Error(r.error);
    // AI Agent note: nested lists may contain dirty elements (daily:[null] once crashed the page on d.day).
    // Clean once at assignment so the template and computeds need no per-site guards.
    report.value = r && {
      ...r,
      daily: cleanList(r.daily),
      topWorlds: cleanList(r.topWorlds),
      topCompanions: cleanList(r.topCompanions),
      groupActivities: cleanList(r.groupActivities),
    };
  } catch (e) {
    // AI Agent note: a same-range refresh failure keeps the existing report; a range switch already cleared it in setDays.
    if (mySeq === seq) {
      loadErr.value = String((e && e.message) || e);
      toast('加载周报失败：' + loadErr.value, 'error');
    }
  } finally {
    if (mySeq === seq) loading.value = false;
  }
}

function setDays(d) {
  if (days.value === d) return;
  days.value = d;
  // The old report's dates and metrics no longer apply to the new range.
  report.value = null;
  load();
}

// AI Agent note: the API returns one record per visit; merge by group (eventCount does not exist on the payload).
const groupRows = computed(() => {
  const merged = new Map();
  for (const a of report.value?.groupActivities || []) {
    const gid = a.groupId || a.groupName;
    if (!gid) continue;
    const cur = merged.get(gid) || { groupId: a.groupId, groupName: a.groupName || a.groupId, memberCount: a.memberCount || 0, count: 0, worlds: new Set() };
    cur.count += 1;
    if (a.worldId) cur.worlds.add(a.worldId);
    if (a.memberCount) cur.memberCount = a.memberCount;
    merged.set(gid, cur);
  }
  return [...merged.values()].sort((x, y) => y.count - x.count);
});

// AI Agent note: hourly is a sparse object (only hours with events); pad to 24 slots for a continuous chart.
const hourBars = computed(() => {
  const src = report.value?.ownPattern?.hourly || {};
  const peak = report.value?.ownPattern?.peakHour;
  return Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    label: String(h).padStart(2, '0'),
    value: Number(src[h] || src[String(h)] || 0),
    isPeak: peak != null && Number(peak) === h,
  }));
});
const hourMax = computed(() => Math.max(1, ...hourBars.value.map((b) => b.value)));
const maxWorldMinutes = computed(() => Math.max(1, ...(report.value?.topWorlds || []).slice(0, 10).map((w) => Number(w.minutes) || 0)));
const peakLabel = computed(() => {
  const p = report.value?.ownPattern?.peakHour;
  return p != null ? String(p).padStart(2, '0') + ':00' : '';
});

const ov = computed(() => (report.value && report.value.overview) || {});
const totalHour = computed(() => fmtMin(ov.value.totalMinutes) || '0 分钟');
const periodDate = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
const periodLabel = computed(() => {
  const p = report.value?.period;
  if (!p?.start || !p.end) return '';
  const start = Date.parse(p.start);
  const end = Date.parse(p.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
  return periodDate.format(start) + ' ~ ' + periodDate.format(end);
});

const nameOf = (c) => c.nickname || c.displayName || c.userId;

function summaryText() {
  const lines = [];
  lines.push('VRChat 游玩周报（近 ' + days.value + ' 天）' + (periodLabel.value ? ' ' + periodLabel.value : ''));
  lines.push(`活跃 ${ov.value.activeDays || 0} 天 · 游玩 ${totalHour.value} · 到访 ${ov.value.worldsVisited || 0} 个世界 · 同屏伙伴 ${ov.value.companionUsers || 0} 位`);
  const tw = (report.value?.topWorlds || []).slice(0, 3);
  if (tw.length) lines.push('常去世界：' + tw.map((w) => `${w.name || w.worldId}（${fmtMin(w.minutes)}）`).join('、'));
  const tc = (report.value?.topCompanions || []).slice(0, 3);
  if (tc.length) lines.push('同玩伙伴：' + tc.map((c) => `${nameOf(c)}（${c.matchCount} 次）`).join('、'));
  if (peakLabel.value) lines.push('活跃高峰：' + peakLabel.value + '（北京时间）');
  return lines.join('\n');
}
function copySummary() {
  if (!report.value) { toast('暂无可复制的周报', 'warn'); return; }
  copyText(summaryText(), '周报摘要已复制');
}

onMounted(load);
onBeforeUnmount(() => {
  // Leaving the page: pending requests must no longer update state or raise global toasts.
  seq += 1;
});
</script>

<template>
  <div class="ui-page wr" data-view-ready="report">
    <UiPageHeader
      title="游玩周报"
      icon="pi-book"
      subtitle="过去周期 VRChat 游玩时长、世界足迹、同玩伙伴与作息画像"
    >
      <template #actions>
        <UiSegmented
          class="wr-chips"
          size="sm"
          :model-value="days"
          :options="RANGE_OPTIONS"
          aria-label="报告天数"
          @update:model-value="setDays"
        />
        <UiButton icon="pi-copy" :disabled="!report" title="复制周报摘要" @click="copySummary">复制摘要</UiButton>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" aria-label="刷新" @click="load">刷新</UiButton>
      </template>
    </UiPageHeader>

    <p class="wr-count t-num">{{ periodLabel || 'VRChat 活动报告' }} · 北京时间</p>

    <div v-if="loadErr" class="wr-error" role="alert">
      <div>加载周报失败：{{ loadErr }}</div>
      <div v-if="report">仍显示上次成功加载的报告。可点「刷新」重试。</div>
      <div v-else>可点「刷新」重试当前范围。</div>
    </div>
    <UiStatePanel v-if="loading && !report" state="loading" title="正在生成周报..." />
    <UiStatePanel
      v-else-if="!report && !loadErr"
      state="empty"
      icon="pi-book"
      title="暂无报告数据"
      description="事件库为空或未认证。"
    />

    <div v-else-if="report" class="wr-body">
      <div class="wr-kpis">
        <UiStatCard label="活跃天数" :value="ov.activeDays || 0" icon="pi-calendar" tone="accent" />
        <UiStatCard label="游玩总时长" :value="totalHour" icon="pi-clock" tone="info" />
        <UiStatCard label="到访世界" :value="ov.worldsVisited || 0" icon="pi-globe" tone="success" />
        <UiStatCard label="同屏伙伴" :value="ov.companionUsers || 0" icon="pi-users" tone="warn" />
        <button
          v-if="ov.topCompanion"
          type="button"
          class="wr-best"
          :aria-label="'打开最佳玩伴 ' + (ov.topCompanion.nickname || ov.topCompanion.displayName)"
          @click="openUser(ov.topCompanion.userId)"
        >
          <span class="wr-best-label"><i class="pi pi-star" aria-hidden="true"></i> 最佳玩伴</span>
          <b class="wr-best-name">{{ ov.topCompanion.nickname || ov.topCompanion.displayName }}</b>
          <small>同屏 {{ ov.topCompanion.days }} 天 · {{ ov.topCompanion.matchCount }} 次</small>
        </button>
      </div>

      <section v-if="report.ownPattern" class="ui-card wr-sec" aria-labelledby="wr-rhythm-title">
        <div class="ui-section-head">
          <h2 id="wr-rhythm-title" class="sec-title">上线规律 · 24 小时作息（北京时间）</h2>
          <UiBadge v-if="peakLabel" tone="accent" mono>高峰 {{ peakLabel }}</UiBadge>
        </div>
        <div class="pat-grid">
          <div class="pat-box"><span class="pb-label">30 天活跃天数</span><b class="t-num">{{ report.ownPattern.activeDays30 || 0 }}</b></div>
          <div class="pat-box"><span class="pb-label">活跃高峰时段（北京时间）</span><b class="t-num">{{ peakLabel || '—' }}</b></div>
          <div class="pat-box"><span class="pb-label">平均间隔</span><b class="t-num">{{ report.ownPattern.avgGapDays != null ? report.ownPattern.avgGapDays + ' 天' : '—' }}</b></div>
          <div class="pat-box"><span class="pb-label">最长间隔</span><b class="t-num">{{ report.ownPattern.longestGapDays != null ? report.ownPattern.longestGapDays + ' 天' : '—' }}</b></div>
        </div>
        <div class="hr-panel">
          <div class="hr-chart" role="img" :aria-label="'每小时活跃次数（北京时间），峰值 ' + (peakLabel || '无')">
            <div
              v-for="b in hourBars"
              :key="b.hour"
              class="hr-bar"
              :class="{ 'hr-peak': b.isPeak }"
              :data-value="b.value"
              :data-peak="b.isPeak ? String(b.hour) : undefined"
              :title="b.label + ':00 · ' + b.value + ' 次'"
            >
              <span class="hr-val t-num">{{ b.value || '' }}</span>
              <i :style="{ height: Math.max(4, Math.round((b.value / hourMax) * 100)) + '%' }"></i>
              <span class="hr-tick t-mono">{{ b.hour % 6 === 0 ? b.label : '' }}</span>
            </div>
          </div>
          <p class="hr-hint">按北京时间每小时统计活跃次数，柱高为该小时占峰值的比例。</p>
        </div>
      </section>

      <div class="wr-cols">
        <section class="ui-card wr-sec" aria-labelledby="wr-worlds-title">
          <div class="ui-section-head">
            <h2 id="wr-worlds-title" class="sec-title">游玩世界排行</h2>
            <UiBadge v-if="(report.topWorlds || []).length" tone="neutral" mono>{{ Math.min(report.topWorlds.length, 10) }} 个</UiBadge>
          </div>
          <div v-if="(report.topWorlds || []).length" class="tw-list">
            <button
              v-for="(w, i) in report.topWorlds.slice(0, 10)"
              :key="w.worldId"
              type="button"
              class="tw-row"
              :aria-label="'打开世界 ' + (w.name || w.worldId)"
              @click="openWorld(w.worldId)"
            >
              <span class="tw-bar" :style="{ width: Math.max(4, Math.round(((Number(w.minutes) || 0) / maxWorldMinutes) * 100)) + '%' }" aria-hidden="true"></span>
              <span class="tw-rank t-num" :class="{ 'is-top': i < 3 }">{{ i + 1 }}</span>
              <span class="tw-name" :title="w.name || w.worldId">{{ w.name || w.worldId }}</span>
              <span class="tw-sub t-num">{{ w.visits }} 次</span>
              <span class="tw-min t-mono t-num">{{ fmtMin(w.minutes) }}</span>
            </button>
          </div>
          <UiStatePanel v-else compact state="empty" icon="pi-globe" title="暂无世界数据" description="和好友一起逛过世界后自动统计。" />
        </section>

        <section class="ui-card wr-sec" aria-labelledby="wr-comp-title">
          <div class="ui-section-head">
            <h2 id="wr-comp-title" class="sec-title">同屏伙伴排行</h2>
            <UiBadge v-if="(report.topCompanions || []).length" tone="neutral" mono>{{ Math.min(report.topCompanions.length, 10) }} 位</UiBadge>
          </div>
          <div v-if="(report.topCompanions || []).length" class="cp-list">
            <button
              v-for="(c, i) in report.topCompanions.slice(0, 10)"
              :key="c.userId"
              type="button"
              class="cp-row"
              :aria-label="'打开用户 ' + nameOf(c)"
              @click="openUser(c.userId)"
            >
              <span class="cp-rank t-num" :class="{ 'is-top': i < 3 }">{{ i + 1 }}</span>
              <UiAvatar size="xs" :src="c.userIcon || c.thumbnail || c.avatarUrl || ''" :name="nameOf(c)" />
              <span class="cp-name" :title="nameOf(c)">{{ nameOf(c) }}</span>
              <span class="cp-sub t-num">同屏 {{ c.days }} 天 · {{ c.matchCount }} 次</span>
              <span v-if="c.minutes != null" class="cp-min t-mono t-num">{{ fmtMin(c.minutes) }}</span>
            </button>
          </div>
          <UiStatePanel v-else compact state="empty" icon="pi-users" title="暂无同屏记录" description="与好友在同实例待过即计入。" />
        </section>
      </div>

      <section class="ui-card wr-sec" aria-labelledby="wr-daily-title">
        <div class="ui-section-head">
          <h2 id="wr-daily-title" class="sec-title">每日世界足迹</h2>
          <UiBadge v-if="(report.daily || []).length" tone="neutral" mono>{{ report.daily.length }} 天</UiBadge>
        </div>
        <div v-if="(report.daily || []).length" class="daily-list">
          <div v-for="d in report.daily" :key="d.day" class="daily-row">
            <span class="dl-day t-mono t-num">{{ d.day }}</span>
            <div class="dl-content">
              <div v-if="d.worlds?.length" class="dl-worlds">
                <button
                  v-for="w in d.worlds"
                  :key="w.worldId"
                  type="button"
                  class="dl-chip"
                  :title="w.name || w.worldId"
                  @click="openWorld(w.worldId)"
                >{{ w.name || w.worldId }}</button>
              </div>
              <div v-if="d.companions?.length" class="dl-companions" role="group" :aria-label="d.day + ' 同屏伙伴'">
                <span class="dl-label">同屏伙伴</span>
                <button
                  v-for="c in d.companions"
                  :key="c.userId"
                  type="button"
                  class="dl-chip"
                  @click="openUser(c.userId)"
                >{{ c.nickname || c.displayName || c.userId }} · {{ c.matchCount }} 次</button>
              </div>
            </div>
          </div>
        </div>
        <UiStatePanel v-else compact state="empty" icon="pi-map" title="暂无世界足迹" description="和好友同屏后自动累积。" />
      </section>

      <div v-if="groupRows.length || (report.friendGroupCalendar || []).length" class="wr-cols">
        <section v-if="groupRows.length" class="ui-card wr-sec" aria-labelledby="wr-group-title">
          <div class="ui-section-head">
            <h2 id="wr-group-title" class="sec-title">群组活动</h2>
            <UiBadge tone="neutral" mono>{{ groupRows.length }} 个</UiBadge>
          </div>
          <div class="ga-list">
            <button
              v-for="a in groupRows"
              :key="a.groupId || a.groupName"
              type="button"
              class="ga-row"
              :aria-label="'打开群组 ' + a.groupName"
              @click="openGroup(a.groupId)"
            >
              <i class="pi pi-users ga-icon" aria-hidden="true"></i>
              <span class="ga-name" :title="a.groupName">{{ a.groupName }}</span>
              <span class="ga-sub t-num">{{ a.count }} 条 · {{ a.worlds.size }} 个世界 · {{ a.memberCount }} 成员</span>
            </button>
          </div>
        </section>

        <section v-if="(report.friendGroupCalendar || []).length" class="ui-card wr-sec" aria-labelledby="wr-fgc-title">
          <div class="ui-section-head">
            <h2 id="wr-fgc-title" class="sec-title">好友群组活跃</h2>
            <UiBadge tone="neutral" mono>{{ report.friendGroupCalendar.length }} 个</UiBadge>
          </div>
          <div class="ga-list">
            <button
              v-for="c in report.friendGroupCalendar"
              :key="c.groupId"
              type="button"
              class="ga-row"
              :aria-label="'打开群组 ' + (c.groupName || c.groupId)"
              @click="openGroup(c.groupId)"
            >
              <i class="pi pi-users ga-icon" aria-hidden="true"></i>
              <span class="ga-name" :title="c.groupName || c.groupId">{{ c.groupName || c.groupId }}</span>
              <span class="ga-sub t-num">{{ c.friendCount || 0 }} 位好友 · {{ c.eventCount || 0 }} 次活动 · {{ c.worldCount || 0 }} 个世界</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.wr { min-width: 0; }
.wr-chips { flex: none; max-width: 100%; overflow-x: auto; scrollbar-width: none; }
.wr-count { margin: 0; font-size: 12px; color: var(--text-dim); }
.wr-error {
  padding: 10px 14px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
  overflow-wrap: anywhere;
}
.wr-body { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.wr-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
.wr-kpis :deep(.ui-stat__value) { font-size: clamp(14px, 1.15vw, 17px); white-space: nowrap; word-break: keep-all; }
.wr-best {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
  border-radius: var(--r-lg);
  background: var(--surface);
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
}
.wr-best:hover { border-color: var(--accent); background: var(--surface-2); }
.wr-best:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.wr-best-label { font-size: 11px; color: var(--text-dim); }
.wr-best-label i { color: var(--accent); margin-right: 2px; }
.wr-best-name { font-size: 16px; color: var(--accent); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wr-best small { font-size: 11px; color: var(--text-dim); }
.wr-cols { display: grid; grid-template-columns: 1fr; gap: 14px; }
.wr-sec { display: flex; flex-direction: column; gap: 10px; }
.sec-title { margin: 0; font-size: 13px; font-weight: 700; }

.pat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; }
.pat-box {
  padding: 10px 12px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--surface-2);
}
.pb-label { display: block; margin-bottom: 4px; font-size: 11px; color: var(--text-dim); }
.pat-box b { font-size: 16px; }
.hr-panel {
  padding: 10px 10px 8px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--surface-2);
}
.hr-chart { display: grid; grid-template-columns: repeat(24, 1fr); align-items: end; gap: 2px; height: 96px; }
.hr-bar {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  align-items: center;
  min-width: 0;
  height: 100%;
}
.hr-bar i {
  display: block;
  width: 100%;
  min-height: 2px;
  border-radius: 2px 2px 0 0;
  background: color-mix(in srgb, var(--accent) 40%, var(--surface-3));
}
.hr-peak i { background: var(--accent); }
.hr-val { height: 11px; font-size: 9px; line-height: 11px; color: var(--text); opacity: 0; }
.hr-bar:hover .hr-val,
.hr-peak .hr-val { opacity: 1; }
.hr-tick { margin-top: 3px; font-size: 9px; color: var(--text-dim); }
.hr-hint { margin: 6px 0 0; font-size: 11px; color: var(--text-dim); }

.tw-list,
.cp-list,
.ga-list { display: flex; flex-direction: column; gap: 6px; }
.tw-row,
.cp-row,
.ga-row {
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
.tw-row:hover,
.cp-row:hover,
.ga-row:hover { border-color: var(--accent); background: var(--surface-3); }
.tw-row:focus-visible,
.cp-row:focus-visible,
.ga-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tw-bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  pointer-events: none;
}
.tw-rank,
.cp-rank {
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
.tw-rank.is-top,
.cp-rank.is-top {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
}
.cp-row :deep(.ui-avatar) { flex: none; }
.tw-name,
.cp-name,
.ga-name {
  position: relative;
  z-index: 1;
  flex: 1;
  min-width: 0;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tw-sub,
.cp-sub,
.ga-sub { position: relative; z-index: 1; flex: none; font-size: 11px; color: var(--text-dim); }
.tw-min,
.cp-min {
  position: relative;
  z-index: 1;
  flex: none;
  width: auto;
  white-space: nowrap;
  text-align: right;
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
}
.ga-icon { color: var(--accent); }

.daily-list { display: flex; flex-direction: column; gap: 8px; }
.daily-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  background: var(--surface-2);
}
.dl-day { flex: none; padding-top: 7px; font-size: 11px; color: var(--text-dim); }
.dl-content { display: flex; flex-direction: column; gap: 6px; flex: 1; min-width: 0; }
.dl-worlds,
.dl-companions { display: flex; flex-wrap: wrap; gap: 5px; }
.dl-companions { align-items: center; }
.dl-label { font-size: 11px; color: var(--text-dim); }
.dl-chip {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  min-width: 0;
  min-height: 32px;
  padding: 5px 13px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition: border-color 0.12s;
}
.dl-chip:hover { border-color: var(--accent); }
.dl-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

@media (min-width: 1120px) {
  .wr-cols { grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
  .wr-cols > .wr-sec:only-child { grid-column: 1 / -1; }
}

@media (max-width: 899px) {
  .wr-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .wr-kpis :deep(.ui-stat) { padding: 10px 12px; }
  .wr-kpis :deep(.ui-stat__value) { font-size: clamp(14px, 3.9vw, 18px); white-space: nowrap; word-break: keep-all; }
  .ga-row { flex-wrap: wrap; row-gap: 4px; }
  .wr-chips { flex-wrap: wrap; }
  .hr-val { display: none; }
}
</style>
