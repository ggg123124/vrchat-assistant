<script setup>
import { ref, watch, onMounted, onActivated, onDeactivated, onUnmounted, computed } from 'vue';
import { get } from '../api.js';
import { LOG_KINDS, LOG_KIND_LABEL } from '../constants/log-kinds.js';
import { usePersistedRef } from '../composables/usePersistedRef.js';
import { parseTs } from '../utils.js';
import { copyText } from '../store.js';
import { toast } from '../toast.js';
import { cleanList } from '../utils/listShapes.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent note: service logs, two sources.
//  - db   (ops_log): auth / connection / ops / api / external-service lifecycle markers
//  - file (monitor.log): structured logger output (app / ws / mcp / storage / migrate)
const items = ref(null);
// AI Agent note: src / kind / level / auto-refresh persist across navigation (debugging sessions pin a combination).
// The logger-name tag and the keyword are temporary queries and are intentionally not persisted.
const src = usePersistedRef('lv_src', 'db');          // 'db' | 'file'
const kindSel = usePersistedRef('lv_kind', 'all');    // db source: kind category
const lvlSel = usePersistedRef('lv_lvl', 'all');      // file source: minimum level
const autoSel = usePersistedRef('lv_auto', '1');      // '1' auto refresh on, '0' off
const nameSel = ref('all');
const qSel = ref('');
const loading = ref(false);
const loadErr = ref('');
const fileExists = ref(true);
const filePath = ref('');
const openRows = ref({});

const SOURCE_OPTIONS = [
  { value: 'db', label: '数据库', icon: 'pi-database' },
  { value: 'file', label: '文件', icon: 'pi-file' },
];
const KIND_OPTIONS = LOG_KINDS.map((k) => ({ value: k.v, label: k.l }));
const KIND_LABEL = LOG_KIND_LABEL;
const LEVEL_OPTIONS = [
  { value: 'all', label: 'ALL' },
  { value: 'info', label: 'INFO' },
  { value: 'warn', label: 'WARN' },
  { value: 'error', label: 'ERROR' },
];
const NAME_OPTIONS = [
  { value: 'all', label: '全部标签' },
  { value: 'app', label: 'app' },
  { value: 'ws', label: 'ws' },
  { value: 'mcp', label: 'mcp' },
  { value: 'storage', label: 'storage' },
  { value: 'migrate', label: 'migrate' },
];
const LEVEL_BADGE = {
  debug: { code: 'DEBUG', tone: 'neutral' },
  info: { code: 'INFO', tone: 'info' },
  warn: { code: 'WARN', tone: 'warn' },
  error: { code: 'ERROR', tone: 'danger' },
};
const levelOf = (x) => LEVEL_BADGE[x.level] || { code: String(x.level || 'INFO').toUpperCase(), tone: 'info' };

let timer = null;
const autoOn = computed(() => autoSel.value !== '0');

const rowTime = (x) => x.createdAt || x.created_at || x.ts || '';
const pad2 = (n) => String(n).padStart(2, '0');
function fmtTs(s) {
  if (!s) return '--';
  const d = parseTs(s);
  if (Number.isNaN(d.getTime())) return String(s);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
const tagOf = (x) => (src.value === 'db' ? (KIND_LABEL[x.kind] || x.kind || 'ops') : (x.name || 'app'));

function formatLogLine(x) {
  return `[${rowTime(x)}] [${levelOf(x).code}] [${tagOf(x)}] ${x.message || ''}`;
}
function copyLogLine(x) {
  copyText(formatLogLine(x), '日志已复制');
}
function copyVisible() {
  if (!filtered.value.length) { toast('当前没有可复制的日志', 'warn'); return; }
  copyText(filtered.value.map(formatLogLine).join('\n'), '已复制 ' + filtered.value.length + ' 条日志');
}

// AI Agent note: detail JSON. Prefer an explicit detail / meta field; otherwise show the raw row.
function detailOf(x) {
  let d = x.detail ?? x.meta ?? x.data ?? x.extra;
  if (d === undefined || d === null || d === '') d = x;
  let parsed = d;
  if (typeof d === 'string') {
    try { parsed = JSON.parse(d); } catch { parsed = d; }
  }
  return typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2);
}
const rowKey = (x, i) => (src.value === 'file' ? 'f' : 'd') + '-' + i + '-' + (x.ts || x.createdAt || x.created_at || '');
function toggleRow(k) {
  openRows.value = { ...openRows.value, [k]: !openRows.value[k] };
}

let loadSeq = 0;
async function load() {
  const mySeq = ++loadSeq;
  loading.value = true;
  try {
    loadErr.value = '';
    if (src.value === 'db') {
      const q = kindSel.value === 'all' ? '' : '&kind=' + kindSel.value;
      const r = await get('/api/dashboard/ops-log?limit=200' + q);
      if (mySeq !== loadSeq) return;   // stale response: drop
      if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
      items.value = cleanList((r && r.items) || []);
      fileExists.value = true;
    } else {
      const p = new URLSearchParams();
      p.set('limit', '200');
      if (lvlSel.value !== 'all') p.set('level', lvlSel.value);
      if (nameSel.value !== 'all') p.set('name', nameSel.value);
      if (qSel.value.trim()) p.set('q', qSel.value.trim());
      const r = await get('/api/dashboard/logger?' + p.toString());
      if (mySeq !== loadSeq) return;   // stale response: drop
      if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
      items.value = cleanList((r && r.items) || []);
      if (r && r.info) {
        fileExists.value = Boolean(r.info.exists);
        filePath.value = r.info.filePath || '';
      }
    }
  } catch (e) {
    if (mySeq !== loadSeq) return;   // a stale failure must not toast or write the error state
    loadErr.value = String((e && e.message) || e);
    toast('加载服务日志失败：' + loadErr.value, 'error');
  } finally {
    if (mySeq === loadSeq) loading.value = false;
  }
}
function reload() {
  items.value = null;
  load();
}
function setSrc(v) {
  if (src.value === v) return;
  src.value = v;
  reload();
}
function setKind(v) {
  if (kindSel.value === v) return;
  kindSel.value = v;
  load();
}
function setLevel(v) {
  if (lvlSel.value === v) return;
  lvlSel.value = v;
  reload();
}
function setName(v) {
  if (nameSel.value === v) return;
  nameSel.value = v;
  reload();
}
let qTimer = null;
function onQInput(v) {
  qSel.value = v;
  // AI Agent note: file source filters server-side (debounced); db source filters the loaded rows locally.
  if (src.value === 'file') {
    clearTimeout(qTimer);
    qTimer = setTimeout(reload, 300);
  }
}

const filtered = computed(() => {
  const list = items.value || [];
  const query = qSel.value.trim().toLowerCase();
  if (!query || src.value === 'file') return list;
  return list.filter((x) => (String(x.message || '') + ' ' + tagOf(x) + ' ' + levelOf(x).code).toLowerCase().includes(query));
});

const lvNote = computed(() => (src.value === 'file'
  ? 'monitor.log 完整文件日志 · 级别 / 标签 / 关键词筛选'
  : '保留最近 500 条生命周期打点记录'));

let isActive = true;
function stopTimer() {
  clearInterval(timer);
  timer = null;
}
function applyTimer() {
  stopTimer();
  if (isActive && autoOn.value) timer = setInterval(load, 30000);
}
function toggleAuto() {
  autoSel.value = autoOn.value ? '0' : '1';
}
watch(autoOn, applyTimer);

let deactivated = false;
onMounted(() => {
  isActive = true;
  load();
  applyTimer();
});
onActivated(() => {
  isActive = true;
  applyTimer();
  if (deactivated) {
    deactivated = false;
    load();
  }
});
onDeactivated(() => {
  isActive = false;
  deactivated = true;
  stopTimer();
  clearTimeout(qTimer);
});
onUnmounted(() => {
  isActive = false;
  stopTimer();
  clearTimeout(qTimer);
});
</script>

<template>
  <div class="ui-page lv" data-view-ready="logs">
    <UiPageHeader
      title="服务日志"
      icon="pi-history"
      :badge="filtered.length"
      subtitle="认证、连接、运维、接口与外部服务生命周期打点记录"
    >
      <template #actions>
        <UiButton
          icon="pi-sync"
          :active="autoOn"
          :title="autoOn ? '自动刷新已开启（30 秒）' : '自动刷新已关闭'"
          @click="toggleAuto"
        >自动刷新</UiButton>
        <UiButton icon="pi-copy" title="复制当前可见日志" :disabled="!filtered.length" @click="copyVisible">复制可见</UiButton>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" aria-label="刷新" @click="reload">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="lv-tools">
          <div class="lv-row1">
            <UiSegmented :model-value="src" :options="SOURCE_OPTIONS" aria-label="日志来源" @update:model-value="setSrc" />
            <UiSearchInput
              :model-value="qSel"
              class="lv-search"
              placeholder="关键词筛选日志…"
              aria-label="按关键词筛选日志"
              @update:model-value="onQInput"
            />
          </div>
          <div class="lv-row2">
            <UiChipGroup
              v-if="src === 'db'"
              :model-value="kindSel"
              :options="KIND_OPTIONS"
              aria-label="日志类别筛选"
              @update:model-value="setKind"
            />
            <template v-else>
              <UiChipGroup :model-value="lvlSel" :options="LEVEL_OPTIONS" aria-label="日志级别筛选" @update:model-value="setLevel" />
              <span class="lv-sep" aria-hidden="true"></span>
              <UiChipGroup :model-value="nameSel" :options="NAME_OPTIONS" aria-label="日志来源标签筛选" @update:model-value="setName" />
            </template>
          </div>
        </div>
      </template>
    </UiPageHeader>

    <p class="lv-note">{{ lvNote }}</p>
    <p v-if="src === 'file' && fileExists === false" class="lv-hint" role="status">
      <i class="pi pi-info-circle" aria-hidden="true"></i> 文件日志 (monitor.log) 不存在：该来源未启用或尚未落盘。
    </p>

    <UiStatePanel v-if="items === null && !loadErr" state="loading" title="正在加载日志..." />
    <!-- AI Agent note: the error state must precede the empty state; a failed request is not "no logs".
         With rows already loaded, the error collapses to a compact banner above the stale list. -->
    <UiStatePanel
      v-else-if="loadErr"
      role="alert"
      state="error"
      :compact="filtered.length > 0"
      :title="filtered.length ? '刷新失败，仍显示上次结果' : '加载服务日志失败'"
      :description="filtered.length ? loadErr : loadErr + '。这不代表没有日志，是请求本身失败了。'"
      @retry="reload"
    />
    <template v-if="items !== null">
      <UiStatePanel
        v-if="!filtered.length && !loadErr"
        state="empty"
        icon="pi-history"
        title="暂无日志"
        :description="src === 'file' ? '暂无文件日志条目（试调低筛选或稍后刷新）' : '暂无日志记录（服务运行平稳时此处安静是正常的）'"
      />
      <div v-if="filtered.length" class="ui-table-wrap lv-list">
        <table class="ui-table lv-table">
          <thead>
            <tr>
              <th class="lv-c-time">时间</th>
              <th class="lv-c-lvl">级别</th>
              <th class="lv-c-tag">{{ src === 'db' ? '类别' : '标签' }}</th>
              <th>内容</th>
              <th class="lv-c-act"><span class="lv-sr">操作</span></th>
            </tr>
          </thead>
          <tbody>
            <template v-for="(x, i) in filtered" :key="rowKey(x, i)">
              <tr class="lv-tr">
                <td class="lv-c-time t-mono t-num" :title="String(rowTime(x))">{{ fmtTs(rowTime(x)) }}</td>
                <td class="lv-c-lvl"><UiBadge :tone="levelOf(x).tone" mono>{{ levelOf(x).code }}</UiBadge></td>
                <td class="lv-c-tag"><UiBadge tone="neutral" mono>{{ tagOf(x) }}</UiBadge></td>
                <td class="lv-c-msg">
                  <button
                    type="button"
                    class="lv-msg t-mono"
                    :class="{ 'is-open': openRows[rowKey(x, i)] }"
                    :title="x.message"
                    :aria-expanded="Boolean(openRows[rowKey(x, i)])"
                    @click="toggleRow(rowKey(x, i))"
                  >
                    <i class="pi lv-chev" :class="openRows[rowKey(x, i)] ? 'pi-chevron-down' : 'pi-chevron-right'" aria-hidden="true"></i>
                    <span class="lv-msg-txt">{{ x.message }}</span>
                  </button>
                </td>
                <td class="lv-c-act">
                  <UiButton size="xs" variant="ghost" icon="pi-copy" title="复制此行日志" aria-label="复制日志行" @click="copyLogLine(x)" />
                </td>
              </tr>
              <tr v-if="openRows[rowKey(x, i)]" class="lv-detail-tr">
                <td colspan="5"><pre class="lv-detail t-mono">{{ detailOf(x) }}</pre></td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<style scoped>
.lv { min-width: 0; }
.lv-list { max-width: 100%; }
.lv-tr { vertical-align: middle; }
.lv-tools { display: flex; flex-direction: column; gap: 8px; width: 100%; min-width: 0; }
.lv-row1,
.lv-row2 { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.lv-row1 { justify-content: space-between; }
.lv-row2 { flex-wrap: nowrap; }
.lv-sep { width: 1px; height: 18px; background: var(--border); flex: none; }
.lv-search { flex: 1 1 220px; max-width: 320px; margin-left: auto; }
.lv-note { margin: 0; font-size: 11.5px; color: var(--text-dim); }
.lv-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 11px;
  color: var(--warn);
}
.lv-table { table-layout: fixed; min-width: 640px; }
.lv-c-time { width: 120px; color: var(--text-dim); font-size: 11.5px; white-space: nowrap; }
.lv-c-lvl { width: 78px; }
.lv-c-tag { width: 96px; }
.lv-c-act { width: 44px; text-align: right; }
.lv-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.lv-c-msg { min-width: 0; }
.lv-msg {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  padding: 0;
  border: none;
  background: none;
  color: var(--text);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.lv-msg:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-xs); }
.lv-chev { font-size: 10px; color: var(--text-dim); flex: none; }
.lv-msg-txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lv-msg.is-open .lv-msg-txt { white-space: normal; overflow-wrap: anywhere; }
.lv-detail-tr td { padding: 0 12px 10px; background: var(--surface-2); }
.lv-detail {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  background: var(--surface);
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 280px;
  overflow: auto;
}

@media (max-width: 899px) {
  .lv-search { max-width: none; margin-left: 0; flex-basis: 100%; }
  .lv-row2 { overflow-x: auto; scrollbar-width: none; }
  .lv-row2::-webkit-scrollbar { display: none; }
}
</style>
