<script setup>
// AvatarDialog: avatar detail modal bound to store.avatarModal.
// Data: /api/dashboard/avatar (detail), /api/dashboard/avatars (favorite + current state, non-blocking).
// Actions: /api/dashboard/avatar/select (set as current), /api/dashboard/avatar/favorite (toggle).
import { ref, computed, watch } from 'vue';
import { store, closeAvatar, copyText, openPreview } from '../store.js';
import { get, post } from '../api.js';
import { createSeqGuard } from '../utils/seq-guard.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import UiButton from './ui/UiButton.vue';
import UiBadge from './ui/UiBadge.vue';
import UiStatePanel from './ui/UiStatePanel.vue';
import UiFactList from './ui/UiFactList.vue';

const visible = computed({
  get: () => !!store.avatarModal,
  set: (v) => { if (!v) closeAvatar(); },
});

const data = ref(null);
const loadErr = ref('');
const loading = ref(false);
// Favorite / current state comes from a second request; null means not known (yet).
const isFav = ref(null);
const currentId = ref('');
const stateError = ref('');
const selectLoading = ref(false);
const favLoading = ref(false);

// The modal value is either an id string or an object carrying avatarId.
const avatarId = computed(() => {
  const m = store.avatarModal;
  if (!m) return '';
  if (typeof m === 'string') return m;
  return m.avatarId || m.id || '';
});

const isCurrent = computed(() => !!currentId.value && currentId.value === avatarId.value);

// Race protection: the dialog can switch subject (open avatar A, then B before A answers).
// Late responses for A are dropped by the guard instead of landing in B's view.
const loadGuard = createSeqGuard();
async function load() {
  if (!avatarId.value) return;
  const rec = loadGuard.begin(avatarId.value);
  loading.value = true;
  loadErr.value = '';
  try {
    const r = await get(`/api/dashboard/avatar?avatarId=${encodeURIComponent(rec.key)}`);
    if (!loadGuard.isCurrent(rec) || avatarId.value !== rec.key) return;
    if (r && r.error) throw new Error(r.error);
    if (!r || !r.avatarId) throw new Error('模型不存在');
    data.value = r;
  } catch (e) {
    if (!loadGuard.isCurrent(rec) || avatarId.value !== rec.key) return;
    loadErr.value = String((e && e.message) || e);
  } finally {
    if (loadGuard.isCurrent(rec)) loading.value = false;
  }
}

const stateGuard = createSeqGuard();
async function loadState() {
  if (!avatarId.value) return;
  const rec = stateGuard.begin(avatarId.value);
  stateError.value = '';
  try {
    const r = await get('/api/dashboard/avatars?limit=100');
    if (!stateGuard.isCurrent(rec) || avatarId.value !== rec.key) return;
    if (!r || r.error) throw new Error((r && r.error) || '收藏状态接口无响应');
    const favs = r.favoriteAvatars || [];
    isFav.value = favs.some((f) => (f.avatarId || f.id) === rec.key);
    if (r && r.current && r.current.avatarId) currentId.value = r.current.avatarId;
  } catch (e) {
    if (!stateGuard.isCurrent(rec) || avatarId.value !== rec.key) return;
    // Favorite state stays unknown (null); the actions remain usable.
    stateError.value = '收藏状态获取失败：' + ((e && e.message) || e);
  }
}

watch(avatarId, (id) => {
  data.value = null;
  loadErr.value = '';
  isFav.value = null;
  if (id) { load(); loadState(); }
}, { immediate: true });

// Set as current avatar (PUT /avatars/{id}/select on the backend; reversible at any time).
async function selectAvatar() {
  if (selectLoading.value || !avatarId.value) return;
  selectLoading.value = true;
  const id = avatarId.value;
  const name = (data.value && data.value.name) || id;
  try {
    const r = await post('/api/dashboard/avatar/select', { avatarId: id });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    currentId.value = id;
    toast('已切换当前模型：' + name, 'success');
  } catch (e) {
    toast('切换失败：' + ((e && e.message) || e), 'error');
  } finally {
    selectLoading.value = false;
  }
}

// Favorite / unfavorite. Removing is irreversible on the cloud side, so it asks first.
async function toggleFavorite() {
  if (favLoading.value || !avatarId.value) return;
  favLoading.value = true;
  const id = avatarId.value;
  const fav = isFav.value === true;
  try {
    if (fav && !await confirm({ message: '确认取消收藏该模型？不可恢复。', header: '取消收藏', acceptLabel: '取消收藏' })) return;
    const r = await post('/api/dashboard/avatar/favorite', { avatarId: id, favorite: !fav });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    if (avatarId.value === id) isFav.value = !fav;
    toast(fav ? '已取消收藏' : '已收藏', 'success');
  } catch (e) {
    toast((fav ? '取消收藏失败：' : '收藏失败：') + ((e && e.message) || e), 'error');
  } finally {
    favLoading.value = false;
  }
}

// Open the VRChat web page of the avatar.
function openVrcPage() {
  if (!avatarId.value) return;
  window.open(`https://vrchat.com/home/avatar/${encodeURIComponent(avatarId.value)}`, '_blank', 'noopener');
}

function copyId() {
  copyText(avatarId.value, '模型 ID 已复制');
}

function hideImg(e) { e.target.style.display = 'none'; }

const releaseLabel = computed(() => {
  const s = data.value && data.value.releaseStatus;
  if (!s) return '';
  return s === 'public' ? '公开' : (s === 'private' ? '私密' : s);
});

const facts = computed(() => {
  const d = data.value || {};
  return [
    { label: '作者', value: d.authorName || '-' },
    { label: '公开状态', value: releaseLabel.value || '-' },
    { label: '版本', value: d.version ? 'v' + d.version : '-' },
    { label: 'Unity', value: d.unityVersion || '-', mono: true },
  ];
});
const idFacts = computed(() => [{ label: '模型 ID', value: (data.value && data.value.avatarId) || avatarId.value, mono: true, copyable: true }]);
const tagList = computed(() => {
  const tags = (data.value && data.value.tags) || [];
  return tags.slice(0, 8).map((t) => String(t).replace(/^avatar_/, '').replace(/_/g, ' '));
});
const moreTags = computed(() => Math.max(0, ((data.value && data.value.tags) || []).length - 8));
</script>

<template>
  <Dialog v-model:visible="visible" :header="data && data.name ? '模型 · ' + data.name : '模型详情'" :style="{ width: 'min(520px, 92vw)' }" :dismissable-mask="true" :modal="true" :close-on-escape="true">
    <UiStatePanel v-if="loadErr" state="error" title="模型加载失败" :description="loadErr" compact @retry="load" />
    <UiStatePanel v-else-if="loading || !data" state="loading" title="正在加载模型..." compact />

    <div v-else class="avd-body">
      <button v-if="data.imageUrl" type="button" class="avd-preview" title="查看大图" @click="openPreview(data.imageUrl)">
        <img :src="data.imageUrl" :alt="data.name || '模型预览'" class="avd-img" loading="lazy" @error="hideImg" />
        <span class="avd-zoom" aria-hidden="true"><i class="pi pi-search-plus"></i></span>
      </button>
      <div v-else class="avd-noimg"><i class="pi pi-id-card" aria-hidden="true"></i></div>

      <div class="avd-badges">
        <UiBadge v-if="releaseLabel" :tone="data.releaseStatus === 'public' ? 'success' : 'warn'">{{ releaseLabel }}</UiBadge>
        <UiBadge v-if="data.featured" tone="star" icon="pi-star-fill">精选</UiBadge>
        <UiBadge v-if="isCurrent" tone="accent" icon="pi-check-circle">当前使用中</UiBadge>
        <UiBadge v-if="isFav === true" tone="info" icon="pi-heart-fill">已收藏</UiBadge>
      </div>

      <div v-if="data.description" class="avd-desc">{{ data.description }}</div>

      <h4 class="avd-sec">概览</h4>
      <UiFactList :items="facts" :columns="2" />
      <UiFactList :items="idFacts" :columns="1" />

      <template v-if="tagList.length">
        <h4 class="avd-sec">标签</h4>
        <div class="avd-tags">
          <UiBadge v-for="tg in tagList" :key="tg">{{ tg }}</UiBadge>
          <span v-if="moreTags" class="avd-tmore">+{{ moreTags }}</span>
        </div>
      </template>

      <p v-if="stateError" class="avd-hint" role="status">{{ stateError }}</p>

      <div class="avd-actions">
        <UiButton variant="primary" icon="pi-check-circle" :loading="selectLoading" :disabled="isCurrent" @click="selectAvatar">{{ isCurrent ? '当前模型' : '设为当前模型' }}</UiButton>
        <UiButton :variant="isFav === true ? 'secondary' : 'outline'" :icon="isFav === true ? 'pi-heart-fill' : 'pi-heart'" :loading="favLoading" @click="toggleFavorite">{{ isFav === true ? '取消收藏' : '收藏' }}</UiButton>
        <UiButton variant="outline" icon="pi-copy" @click="copyId">复制 ID</UiButton>
        <UiButton variant="outline" icon="pi-external-link" @click="openVrcPage">打开 VRChat 页</UiButton>
      </div>
    </div>
  </Dialog>
</template>

<style scoped>
.avd-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.avd-preview {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  overflow: hidden;
  background: var(--surface-2);
  cursor: pointer;
  transition: border-color 0.12s;
}
.avd-preview:hover { border-color: var(--accent); }
.avd-preview:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.avd-img { width: 100%; max-height: 220px; object-fit: cover; display: block; }
.avd-zoom {
  position: absolute;
  right: 8px;
  bottom: 8px;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--overlay-soft);
  color: var(--on-overlay);
  font-size: 12px;
  pointer-events: none;
  transition: background 0.12s, transform 0.12s;
}
.avd-preview:hover .avd-zoom { background: var(--overlay); transform: scale(1.06); }
.avd-noimg { height: 120px; display: flex; align-items: center; justify-content: center; font-size: 28px; color: var(--text-dim); background: var(--surface-2); border-radius: var(--r-md); border: 1px dashed var(--border); }
.avd-badges { display: flex; flex-wrap: wrap; gap: 6px; }
.avd-badges:empty { display: none; }
.avd-desc { font-size: 12px; color: var(--text-dim); background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: var(--r-md); padding: 10px 12px; line-height: 1.6; max-height: 96px; overflow-y: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.avd-sec { margin: 4px 0 0; font-size: 12px; font-weight: 700; color: var(--text-2); }
.avd-tags { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
.avd-tmore { font-size: 10px; color: var(--text-dim); align-self: center; }
.avd-hint { margin: 0; font-size: 11.5px; color: var(--text-dim); }
.avd-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; padding-top: 8px; border-top: 1px solid var(--border-soft); }
</style>
