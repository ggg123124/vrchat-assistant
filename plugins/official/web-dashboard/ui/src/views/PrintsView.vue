<script setup>
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { get, post, imgUrl } from '../api.js';
import { time, date, safeHttpUrl } from '../utils.js';
import { openWorld, rememberFocusForModal, restoreFocusAfterModal } from '../store.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import { cleanList } from '../utils/listShapes.js';
import { createSeqGuard } from '../utils/seq-guard.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent: 拍立得（Prints）与云端图库（Gallery）。两路列表并行加载，各自带序号守卫；
// 加载失败时保留旧数据，只更新错误态。
const tab = ref('prints');           // prints | gallery
const q = ref('');
const prints = ref(null);
const gallery = ref(null);
const loadingPrints = ref(false);
const loadingGallery = ref(false);
const errs = ref({ prints: '', gallery: '' });
const preview = ref(null);           // 当前预览的图片
const previewOpen = ref(false);      // 预览 Dialog 可见性

const loading = computed(() => loadingPrints.value || loadingGallery.value);
const tabLoading = computed(() => (tab.value === 'prints' ? loadingPrints.value : loadingGallery.value));
const loadErr = computed(() => errs.value[tab.value] || '');
const tabNoun = computed(() => (tab.value === 'prints' ? '照片' : '图片'));

// 预览弹窗关闭后把焦点还给打开它的缩略图（同 BOOTH 详情）。
// 延一帧是因为 PrimeVue 在 after-hide 之后还会把焦点摆回弹窗自己的 Close 按钮。
let skipReturnFocus = false;
function returnFocus() {
  if (skipReturnFocus) {
    skipReturnFocus = false;
    return;
  }
  setTimeout(() => restoreFocusAfterModal(), 0);
}
function setPreview(p) { preview.value = p; }
function openPreview(p) { rememberFocusForModal(); setPreview(p); previewOpen.value = true; }
function closePreview() { previewOpen.value = false; preview.value = null; }
function openPreviewWorld(worldId) {
  if (!worldId) return;
  skipReturnFocus = true;
  closePreview();
  restoreFocusAfterModal();
  openWorld(worldId);
}

const idOf = (p) => (p && (p.printId || p.fileId)) || '';

const printsGuard = createSeqGuard();
const galleryGuard = createSeqGuard();
async function loadPrints() {
  const rec = printsGuard.begin('prints');
  loadingPrints.value = true;
  try {
    const r = await get('/api/dashboard/prints?limit=100');
    if (!printsGuard.isCurrent(rec)) return;
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    prints.value = cleanList((r && r.prints) || []);
    errs.value = { ...errs.value, prints: '' };
  } catch (e) {
    // 失败时保留已有数据，只更新错误态与 toast 提示
    if (printsGuard.isCurrent(rec)) {
      errs.value = { ...errs.value, prints: String((e && e.message) || e) };
      toast('加载拍立得失败：' + errs.value.prints, 'error');
    }
  } finally {
    if (printsGuard.isCurrent(rec)) loadingPrints.value = false;
  }
}
async function loadGallery() {
  const rec = galleryGuard.begin('gallery');
  loadingGallery.value = true;
  try {
    const r = await get('/api/dashboard/gallery?limit=100');
    if (!galleryGuard.isCurrent(rec)) return;
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    gallery.value = cleanList((r && r.images) || []);
    errs.value = { ...errs.value, gallery: '' };
  } catch (e) {
    if (galleryGuard.isCurrent(rec)) {
      errs.value = { ...errs.value, gallery: String((e && e.message) || e) };
      toast('加载图库失败：' + errs.value.gallery, 'error');
    }
  } finally {
    if (galleryGuard.isCurrent(rec)) loadingGallery.value = false;
  }
}
function load() {
  return Promise.all([loadPrints(), loadGallery()]);
}

// 删除照片/图库图片（云端不可逆；安全模式下服务端拦截；确认后删除并刷新）
const removingId = ref('');
async function removeMedia(p) {
  if (removingId.value) return;
  const isPrint = tab.value === 'prints';
  if (!await confirm({ message: '确认删除这张' + (isPrint ? '照片' : '图片') + '？不可恢复。', header: '删除图片', acceptLabel: '删除' })) return;
  removingId.value = idOf(p);
  try {
    const r = isPrint
      ? await post('/api/dashboard/prints/remove', { printId: p.printId })
      : await post('/api/dashboard/gallery/remove', { fileId: p.fileId });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    toast('已删除' + (isPrint ? '照片' : '图片'), 'success');
    await (isPrint ? loadPrints() : loadGallery());
  } catch (e) {
    toast('删除失败：' + (e.message || e), 'error');
  } finally {
    removingId.value = '';
  }
}

const worldFilter = ref('all');   // 按世界筛选（仅拍立得 tab）
const activeList = computed(() => (tab.value === 'prints' ? prints.value : gallery.value) || []);
const items = computed(() => {
  let list = activeList.value;
  if (tab.value === 'prints' && worldFilter.value !== 'all') {
    list = list.filter((p) => (p.worldId || '') === worldFilter.value);
  }
  const query = q.value.trim().toLowerCase();
  if (query) {
    list = list.filter((p) =>
      (p.note || '').toLowerCase().includes(query) ||
      (p.worldName || '').toLowerCase().includes(query) ||
      (p.worldId || '').toLowerCase().includes(query) ||
      (p.authorName || '').toLowerCase().includes(query) ||
      (p.printId || p.fileId || '').toLowerCase().includes(query));
  }
  return list;
});
const TAB_OPTIONS = computed(() => [
  { value: 'prints', label: '拍立得', count: prints.value ? prints.value.length : null },
  { value: 'gallery', label: '图库', count: gallery.value ? gallery.value.length : null },
]);
// 世界 chips：由已加载照片推导（按数量取前 8）
const worldOptions = computed(() => {
  const counts = new Map();
  for (const p of (prints.value || [])) {
    const key = p.worldId || '';
    if (!key) continue;
    counts.set(key, { value: key, label: p.worldName || key, count: (counts.get(key)?.count || 0) + 1 });
  }
  const top = [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 8);
  return [{ value: 'all', label: '全部' }, ...top];
});
const hasFilter = computed(() => Boolean(q.value.trim()) || (tab.value === 'prints' && worldFilter.value !== 'all'));
function clearFilters() {
  q.value = '';
  worldFilter.value = 'all';
}
const fmtNote = (p) => (p.note || '').slice(0, 40);

// 预览导航
const previewUrl = computed(() => (preview.value ? imgUrl(preview.value.downloadUrl) : ''));
const safePreviewUrl = computed(() => safeHttpUrl(previewUrl.value, { allowProxy: true }));
const previewDate = computed(() => {
  const p = preview.value;
  if (!p) return '';
  return (p.createdAt || p.uploadedAt) ? date(p.createdAt || p.uploadedAt) + ' ' + time(p.createdAt || p.uploadedAt) : '';
});
function previewIndex() {
  const list = items.value || [];
  if (!preview.value || !list.length) return -1;
  return list.findIndex((x) => idOf(x) === idOf(preview.value));
}
function prevItem() {
  const list = items.value || [];
  const i = previewIndex();
  if (list.length && i >= 0) setPreview(list[(i - 1 + list.length) % list.length]);
}
function nextItem() {
  const list = items.value || [];
  const i = previewIndex();
  if (list.length && i >= 0) setPreview(list[(i + 1) % list.length]);
}
// 预览打开时支持左右方向键
function onKey(e) {
  if (!previewOpen.value) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); prevItem(); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); nextItem(); }
  else if (e.key === 'Escape') { closePreview(); }
}
onMounted(() => {
  window.addEventListener('keydown', onKey);
  load();
});
onUnmounted(() => window.removeEventListener('keydown', onKey));

// 上传（拍立得 / 图库）
const fileInput = ref(null);
const uploading = ref(false);
function pickImage() { if (fileInput.value) fileInput.value.click(); }
async function onFileChosen(ev) {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) { toast('请选择图片文件', 'warn'); return; }
  if (file.size > 15 * 1024 * 1024) { toast('图片超过 15MB', 'warn'); return; }
  if (uploading.value) return;
  uploading.value = true;
  const isPrint = tab.value === 'prints';
  try {
    const data = await new Promise((resolve, reject) => {
      const rd = new FileReader();
      rd.onload = () => resolve(rd.result);
      rd.onerror = () => reject(new Error('读取文件失败'));
      rd.readAsDataURL(file);
    });
    const r = isPrint
      ? await post('/api/dashboard/prints/upload', { data, note: '' })
      : await post('/api/dashboard/gallery/upload', { data });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    toast(isPrint ? '照片已上传到拍立得' : '图片已上传到图库', 'success');
    await (isPrint ? loadPrints() : loadGallery());
  } catch (e) {
    toast('上传失败：' + (e.message || e), 'error');
  } finally {
    uploading.value = false;
  }
}
function hideImg(e) {
  e.target.style.display = 'none';
}
</script>

<template>
  <div class="ui-page pr" data-view-ready="prints">
    <UiPageHeader
      title="拍立得与图库"
      icon="pi-camera"
      :badge="activeList.length"
      :loading="loading"
      subtitle="VRChat+ 拍立得相片与云端图库管理、上传及原图预览"
    >
      <template #actions>
        <UiButton
          variant="primary"
          icon="pi-upload"
          :loading="uploading"
          :title="tab === 'prints' ? '上传照片到 VRChat+ 拍立得' : '上传图片到 VRChat+ 图库'"
          @click="pickImage"
        >上传</UiButton>
        <input ref="fileInput" type="file" accept="image/*" class="pr-file" aria-label="选择要上传的图片" tabindex="-1" @change="onFileChosen" />
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" @click="load">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiSegmented v-model="tab" :options="TAB_OPTIONS" aria-label="媒体类型" />
          <UiSearchInput v-model="q" class="pr-search" placeholder="过滤备注 / 世界 / ID" aria-label="过滤媒体" />
        </div>
      </template>
    </UiPageHeader>

    <UiChipGroup
      v-if="tab === 'prints' && worldOptions.length > 1"
      v-model="worldFilter"
      class="pr-world-chips"
      :options="worldOptions"
      aria-label="按世界筛选"
    />

    <UiStatePanel v-if="tabLoading && !activeList.length" state="loading" :title="'正在加载' + tabNoun" />
    <UiStatePanel
      v-else-if="loadErr && !activeList.length"
      role="alert"
      state="error"
      title="加载失败"
      :description="loadErr"
      @retry="load"
    />
    <template v-else>
      <UiStatePanel
        v-if="loadErr"
        role="alert"
        state="error"
        compact
        title="刷新失败，已保留上次结果"
        :description="loadErr"
        @retry="load"
      />
      <UiStatePanel
        v-if="!items.length"
        state="empty"
        :icon="tab === 'prints' ? 'pi-camera' : 'pi-images'"
        :title="hasFilter ? '无匹配媒体' : (tab === 'prints' ? '拍立得为空' : '图库为空')"
        :description="hasFilter ? '试试清空筛选或搜索关键词' : (tab === 'prints' ? 'VRChat+ 照片（游戏中拍照）会出现在这里' : '资料页展示图会出现在这里')"
      >
        <template v-if="hasFilter" #actions>
          <UiButton icon="pi-filter-slash" @click="clearFilters">清除筛选</UiButton>
        </template>
      </UiStatePanel>
      <div v-else class="ui-grid-media">
        <div v-for="p in items" :key="idOf(p)" class="ui-card ui-card-interactive pr-card">
          <button type="button" class="pr-cardbtn" :aria-label="'预览' + tabNoun + ' ' + (fmtNote(p) || date(p.createdAt))" @click="openPreview(p)">
            <img v-if="p.downloadUrl" :src="imgUrl(p.downloadUrl)" class="pr-img" :alt="fmtNote(p) || tabNoun" loading="lazy" @error="hideImg" />
            <div v-else class="pr-img pr-noimg"><i class="pi pi-image" aria-hidden="true"></i></div>
            <div class="pr-meta">
              <small class="pr-date t-mono">{{ date(p.createdAt) }} {{ time(p.createdAt) }}</small>
              <span v-if="fmtNote(p)" class="pr-note" :title="fmtNote(p)">{{ fmtNote(p) }}</span>
              <span v-if="tab === 'prints' && p.worldName" class="pr-world" :title="p.worldName"><i class="pi pi-globe" aria-hidden="true"></i> {{ p.worldName }}</span>
            </div>
          </button>
          <UiButton
            size="xs"
            variant="ghost"
            class="pr-del"
            :icon="removingId === idOf(p) ? 'pi-spinner' : 'pi-trash'"
            :loading="removingId === idOf(p)"
            :title="'删除' + tabNoun"
            :aria-label="'删除' + tabNoun"
            @click="removeMedia(p)"
          />
        </div>
      </div>
    </template>

    <!-- 原图预览 lightbox -->
    <Dialog
      v-model:visible="previewOpen"
      :header="tabNoun + ' · ' + previewDate"
      :modal="true"
      :style="{ width: 'min(720px, 92vw)' }"
      dismissable-mask
      @hide="closePreview"
      @after-hide="returnFocus"
    >
      <div v-if="preview" class="pr-preview">
        <div class="pr-nav">
          <UiButton variant="outline" icon="pi-chevron-left" title="上一张" aria-label="上一张" @click="prevItem" />
          <span class="pr-navcount t-num">{{ previewIndex() + 1 }} / {{ (items || []).length }}</span>
          <UiButton variant="outline" icon="pi-chevron-right" title="下一张" aria-label="下一张" @click="nextItem" />
        </div>
        <img :src="previewUrl" class="pr-big" :alt="fmtNote(preview) || tabNoun" @error="(e) => { e.target.alt = '图片加载失败（链接可能已过期）'; e.target.classList.add('pr-big-failed'); }" />
        <div class="pr-pinfo">
          <span v-if="fmtNote(preview)" class="pr-pnote">{{ preview.note }}</span>
          <div class="pr-pmeta">
            <button v-if="tab === 'prints' && preview.worldId" type="button" class="world-link pr-pworld" @click="openPreviewWorld(preview.worldId)">
              <i class="pi pi-globe" aria-hidden="true"></i> {{ preview.worldName || preview.worldId }}
            </button>
            <span v-if="preview.authorName || preview.ownerId" class="pr-pauthor">
              <i class="pi pi-user" aria-hidden="true"></i> {{ preview.authorName || preview.ownerId }}
            </span>
            <a v-if="safePreviewUrl" class="world-link pr-open" :href="safePreviewUrl" target="_blank" rel="noopener noreferrer"><i class="pi pi-external-link" aria-hidden="true"></i> 打开原图</a>
          </div>
          <small class="pr-pid t-mono">{{ preview.printId || preview.fileId }}</small>
        </div>
      </div>
    </Dialog>
  </div>
</template>

<style scoped>
.pr { min-width: 0; }
.pr-file { position: absolute; width: 1px; height: 1px; opacity: 0; overflow: hidden; pointer-events: none; }
.pr-search { flex: 1 1 200px; max-width: 320px; margin-left: auto; }
.pr-world-chips :deep(.ui-chip) { max-width: 220px; }
.pr-world-chips :deep(.ui-chip > span:first-of-type) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pr-world-chips :deep(.ui-chip__cnt) { flex: none; }
.pr-card { position: relative; padding: 0; overflow: hidden; }
.pr-cardbtn { display: block; width: 100%; padding: 0; margin: 0; border: none; background: none; color: inherit; font-family: inherit; text-align: left; cursor: pointer; }
.pr-cardbtn:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.pr-img { width: 100%; aspect-ratio: 16 / 9; object-fit: cover; display: block; background: var(--surface-3); }
.pr-noimg { display: flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 24px; }
.pr-meta { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; min-width: 0; }
.pr-date { font-size: 11px; color: var(--text-dim); }
.pr-note { font-size: 12px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pr-world { font-size: 11px; color: var(--accent); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pr-card :deep(.pr-del) { position: absolute; top: 6px; right: 6px; background: var(--overlay-soft); border-color: var(--border); color: var(--on-overlay); }
.pr-card :deep(.pr-del:hover) { background: var(--overlay); }

.pr-preview { display: flex; flex-direction: column; gap: 10px; }
.pr-nav { display: flex; align-items: center; justify-content: center; gap: 12px; }
.pr-navcount { font-size: 12px; color: var(--text-dim); min-width: 56px; text-align: center; }
.pr-big { width: 100%; max-height: 62vh; object-fit: contain; display: block; border-radius: var(--r-sm); background: var(--surface-3); }
.pr-big-failed { min-height: 120px; color: var(--text-dim); font-size: 12px; }
.pr-pinfo { display: flex; flex-direction: column; gap: 6px; }
.pr-pnote { font-size: 13px; color: var(--text); white-space: pre-wrap; }
.pr-pmeta { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 12px; color: var(--text-dim); }
.pr-pworld { background: none; border: none; padding: 0; font-family: inherit; font-size: 12px; }
.pr-pid { font-size: 11px; color: var(--text-dim); word-break: break-all; }
.pr-pauthor { display: inline-flex; align-items: center; gap: 4px; }
.pr-open { font-size: 12px; }

@media (max-width: 899px) {
  .pr-search { max-width: none; flex-basis: 100%; margin-left: 0; }
}
</style>
