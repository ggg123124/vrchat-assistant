<script setup>
import { ref, onMounted, onActivated, computed, watch } from 'vue';
import { get } from '../api.js';
import { time, date, dateTime, safeHttpUrl } from '../utils.js';
import { openGroup, store, copyText, rememberFocusForModal, restoreFocusAfterModal } from '../store.js';
import { toast } from '../toast.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent: 群组公告历史。跨群组汇总本地公告时间线（WS 推送过的 group.announcement）。
const data = ref(null);
const q = ref('');
const expanded = ref('');
const groupFilter = ref('all');
// 加载失败不写成空数组（会把「失败」显示成「暂无」）
const loadErr = ref('');
const loading = ref(false);
// 公告图片放大预览（lightbox）
const previewImg = ref('');
const previewOpen = ref(false);
const safePreviewUrl = computed(() => safeHttpUrl(previewImg.value, { allowProxy: true }));
function openImage(src) {
  if (!src) return;
  rememberFocusForModal();
  previewImg.value = src;
  previewOpen.value = true;
}
function closePreview() {
  previewOpen.value = false;
  previewImg.value = '';
}
function returnFocus() {
  setTimeout(() => restoreFocusAfterModal(), 0);
}

let loadSeq = 0;
async function load() {
  const mySeq = ++loadSeq;
  loading.value = true;
  try {
    const r = await get('/api/dashboard/group-announcements-all?limit=200');
    if (r && r.error) throw new Error(r.error);
    if (mySeq === loadSeq) {
      data.value = r;
      loadErr.value = '';
      markSeen();
    }
  } catch (e) {
    // 保持旧值 + 持久错误态
    if (mySeq === loadSeq) {
      loadErr.value = String((e && e.message) || e);
      toast('加载公告失败：' + loadErr.value, 'error');
    }
  } finally {
    if (mySeq === loadSeq) loading.value = false;
  }
}

const all = computed(() => (data.value && data.value.announcements) || []);
const groupOptions = computed(() => {
  const counts = new Map();
  for (const a of all.value) {
    const g = a.groupId || '';
    if (!g) continue;
    counts.set(g, { value: g, label: a.groupName || g, count: (counts.get(g)?.count || 0) + 1 });
  }
  const top = [...counts.values()].sort((x, y) => y.count - x.count).slice(0, 8);
  return [{ value: 'all', label: '全部' }, ...top];
});
const filtered = computed(() => {
  let list = all.value;
  const query = q.value.trim().toLowerCase();
  if (query) {
    list = list.filter((a) =>
      (a.groupName || '').toLowerCase().includes(query) ||
      (a.title || '').toLowerCase().includes(query) ||
      (a.text || '').toLowerCase().includes(query));
  }
  if (groupFilter.value !== 'all') list = list.filter((a) => (a.groupId || '') === groupFilter.value);
  return list;
});
// 按日期插入分隔项
const rows = computed(() => {
  const out = [];
  let lastDay = '';
  for (const a of filtered.value) {
    const d = date(a.createdAt);
    if (d !== lastDay) { out.push({ __day: d }); lastDay = d; }
    out.push(a);
  }
  return out;
});

// 新公告标记：localStorage 记录上次查看时间，新增的公告高亮「新」
function readLastSeen() {
  try {
    return localStorage.getItem('ga_last_seen') || '';
  } catch {
    // 隐私模式：读不到就当从未查看
  }
  return '';
}
const lastSeenAt = ref(readLastSeen());
function isNew(a) {
  return !!a.createdAt && !!lastSeenAt.value && a.createdAt > lastSeenAt.value;
}
function markSeen() {
  const list = all.value;
  if (list.length && list[0].createdAt) {
    try { localStorage.setItem('ga_last_seen', list[0].createdAt); } catch { /* 隐私模式忽略 */ }
    lastSeenAt.value = list[0].createdAt;
    store.annHasNew = false;  // 同步导航徽标
  }
}
watch(() => (all.value[0] ? `${all.value[0].eventId || ''}|${all.value[0].createdAt || ''}` : ''), (key) => {
  if (key) markSeen();
});
onActivated(() => {
  if (all.value.length) markSeen();
});

function copyAnnouncement(a) {
  const head = [a.groupName, a.title].filter(Boolean).join(' · ');
  copyText((head ? head + '\n' : '') + (a.text || ''), '公告已复制');
}
function toggle(a) {
  expanded.value = expanded.value === a.eventId ? '' : a.eventId;
}
function hideImg(e) {
  e.target.style.display = 'none';
}
onMounted(load);
</script>

<template>
  <div class="ui-page ga" data-view-ready="announcements">
    <UiPageHeader
      title="群组公告"
      icon="pi-megaphone"
      :badge="filtered.length"
      :loading="loading"
      subtitle="聚合所有已加入群组的公告时间线"
    >
      <template #actions>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" @click="load">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiChipGroup v-if="groupOptions.length > 2" v-model="groupFilter" :options="groupOptions" aria-label="按群组筛选" />
          <UiSearchInput v-model="q" class="ga-search" placeholder="搜索群组 / 标题 / 内容" aria-label="搜索公告" />
        </div>
      </template>
    </UiPageHeader>

    <UiStatePanel v-if="loading && !data" state="loading" title="正在加载公告" />
    <UiStatePanel
      v-else-if="loadErr && !filtered.length"
      role="alert"
      state="error"
      title="公告加载失败"
      :description="loadErr"
      @retry="load"
    />
    <template v-else>
      <UiStatePanel
        v-if="loadErr"
        role="alert"
        state="error"
        compact
        title="公告刷新失败，当前显示的是旧数据"
        :description="loadErr"
        @retry="load"
      />
      <UiStatePanel
        v-if="!filtered.length"
        state="empty"
        icon="pi-megaphone"
        :title="q || groupFilter !== 'all' ? '无匹配公告' : '暂无群组公告历史'"
        :description="q || groupFilter !== 'all' ? '试试清空搜索或切换群组' : '群组发布公告后会出现在这里'"
      />
      <div v-else class="ga-list">
        <template v-for="a in rows" :key="a.eventId || a.__day">
          <div v-if="a.__day" class="ga-day"><span class="t-num">{{ a.__day }}</span></div>
          <article v-else class="ui-card ga-card" :class="{ 'is-open': expanded === a.eventId }">
            <div class="ga-row" role="button" tabindex="0" :aria-expanded="expanded === a.eventId" v-clickable="() => toggle(a)">
              <UiAvatar :src="a.imageUrl || ''" :name="a.groupName || a.groupId || ''" shape="rounded" size="lg" />
              <div class="ga-info">
                <div class="ga-line">
                  <button v-if="a.groupId" type="button" class="world-link ga-group" @click.stop="openGroup(a.groupId)">
                    <i class="pi pi-sitemap" aria-hidden="true"></i>
                    <span class="ga-group-txt">{{ a.groupName || a.groupId }}</span>
                  </button>
                  <b class="ga-title" :title="a.title || '（无标题）'">{{ a.title || '（无标题）' }}</b>
                  <UiBadge v-if="isNew(a)" tone="danger">新</UiBadge>
                  <small class="ga-time t-mono" :title="dateTime(a.createdAt)">{{ time(a.createdAt) }} {{ date(a.createdAt) }}</small>
                </div>
                <small v-if="expanded !== a.eventId && a.text" class="ga-snippet">{{ a.text }}</small>
              </div>
              <i class="pi ga-chev" :class="expanded === a.eventId ? 'pi-chevron-up' : 'pi-chevron-down'" aria-hidden="true"></i>
            </div>
            <div v-if="expanded === a.eventId" class="ga-detail">
              <img
                v-if="a.imageUrl"
                class="ga-img"
                :src="a.imageUrl"
                :alt="(a.title || '公告') + ' 配图（点击查看原图）'"
                loading="lazy"
                title="查看原图"
                v-clickable="() => openImage(a.imageUrl)"
                @error="hideImg"
              />
              <p class="ga-text">{{ a.text || '（无内容）' }}</p>
              <div class="ga-copyrow">
                <UiButton size="xs" variant="ghost" icon="pi-copy" @click="copyAnnouncement(a)">复制全文</UiButton>
              </div>
            </div>
          </article>
        </template>
      </div>
    </template>

    <!-- 公告图片放大预览（lightbox） -->
    <Dialog
      v-model:visible="previewOpen"
      header="公告图片"
      :modal="true"
      :style="{ width: 'min(880px, 94vw)' }"
      dismissable-mask
      @hide="closePreview"
      @after-hide="returnFocus"
    >
      <div v-if="previewImg" class="ga-preview">
        <img :src="previewImg" class="ga-preview-img" alt="公告图片预览" @error="(e) => { e.target.alt = '图片加载失败（链接可能已过期）'; }" />
        <a v-if="safePreviewUrl" class="world-link ga-preview-open" :href="safePreviewUrl" target="_blank" rel="noopener noreferrer"><i class="pi pi-external-link" aria-hidden="true"></i> 新标签打开</a>
      </div>
    </Dialog>
  </div>
</template>

<style scoped>
.ga { min-width: 0; }
.ga-search { flex: 1 1 200px; max-width: 320px; min-width: 140px; margin-left: auto; }
.ga-list { display: flex; flex-direction: column; gap: 8px; }
.ga-day { display: flex; align-items: center; gap: 10px; margin: 8px 0 0; font-size: 11px; font-weight: 600; color: var(--text-dim); }
.ga-day span { background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: 999px; padding: 2px 10px; line-height: 16px; }
.ga-day::after { content: ''; flex: 1; height: 1px; background: var(--border-soft); }
.ga-card { padding: 0; overflow: hidden; }
.ga-card.is-open { border-color: var(--accent); }
.ga-row { display: flex; align-items: center; gap: 12px; padding: 12px 14px; cursor: pointer; text-align: left; width: 100%; color: inherit; font-family: inherit; }
.ga-row:hover { background: var(--surface-2); }
.ga-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.ga-info { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 4px; }
.ga-line { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.ga-group { background: var(--surface-2); border: 1px solid var(--border); border-radius: 999px; padding: 2px 9px; font-size: 11px; flex: 0 1 auto; min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: inherit; }
.ga-group .pi { flex: none; }
.ga-group-txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ga-group:hover { border-color: var(--accent); }
.ga-title { font-size: 13px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1 1 140px; }
.ga-time { font-size: 11px; color: var(--text-dim); margin-left: auto; flex: none; }
.ga-snippet { font-size: 12px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ga-chev { color: var(--text-dim); font-size: 12px; flex: none; }
.ga-detail { background: var(--surface-2); border-top: 1px solid var(--border-soft); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
.ga-text { font-size: 13px; line-height: 1.7; margin: 0; white-space: pre-wrap; word-break: break-word; color: var(--text); }
.ga-copyrow { display: flex; justify-content: flex-end; padding-top: 6px; border-top: 1px dashed var(--border-soft); }
.ga-img { display: block; max-width: 100%; max-height: 260px; border-radius: var(--r-sm); object-fit: contain; cursor: zoom-in; border: 1px solid var(--border-soft); }
.ga-preview { display: flex; flex-direction: column; align-items: center; gap: 10px; }
.ga-preview-img { max-width: 100%; max-height: 70vh; object-fit: contain; border-radius: var(--r-sm); }
.ga-preview-open { font-size: 12px; }

@media (max-width: 899px) {
  .ga-search { max-width: none; flex-basis: 100%; margin-left: 0; }
  .ga-time { margin-left: 0; }
}
</style>
