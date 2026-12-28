<script setup>
import { ref, onMounted, computed } from 'vue';
import { get, post } from '../api.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import { openAvatar, openUser } from '../store.js';
import { cleanList } from '../utils/listShapes.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent: 模型库。我的模型 + 收藏模型（/avatars?limit=40；后端 30 分钟缓存 + stale-while-revalidate）。
const tab = ref('my');
const q = ref('');
const myAvatars = ref([]);
const favAvatars = ref([]);
const currentAvatarId = ref('');
const loading = ref(false);
const loaded = ref(false);
// 持久错误态：toast 只存在 3 秒，断网时不能显示「暂无模型」把失败说成「你没有模型」
const loadErr = ref('');

let loadSeq = 0;
async function load() {
  const mySeq = ++loadSeq;
  loading.value = true;
  try {
    const r = await get('/api/dashboard/avatars?limit=40');
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    if (mySeq === loadSeq) {
      myAvatars.value = cleanList((r && r.avatars) || []);
      favAvatars.value = cleanList((r && r.favoriteAvatars) || []);
      if (r && r.current && r.current.avatarId) currentAvatarId.value = r.current.avatarId;
      loaded.value = true;
      loadErr.value = '';
    }
  } catch (e) {
    if (mySeq === loadSeq) {
      loadErr.value = String((e && e.message) || e);
      toast('加载模型失败：' + loadErr.value, 'error');
    }
  } finally {
    if (mySeq === loadSeq) loading.value = false;
  }
}

const TAB_OPTIONS = computed(() => [
  { value: 'my', label: '我的模型', count: myAvatars.value.length },
  { value: 'fav', label: '收藏的模型', count: favAvatars.value.length },
]);
const activeList = computed(() => (tab.value === 'my' ? myAvatars.value : favAvatars.value));
const filteredList = computed(() => {
  const query = q.value.trim().toLowerCase();
  if (!query) return activeList.value;
  return activeList.value.filter((a) =>
    (a.name || '').toLowerCase().includes(query) ||
    (a.authorName || '').toLowerCase().includes(query) ||
    (a.avatarId || a.id || '').toLowerCase().includes(query));
});

const idOf = (a) => a.avatarId || a.id || '';
const isCurrent = (a) => !!(currentAvatarId.value && idOf(a) === currentAvatarId.value);
const releaseLabel = (s) => (s === 'public' ? '公开' : s === 'private' ? '私有' : s || '');

// 收藏模型操作（收藏/取消收藏；走 /avatar/favorite API）
function isFav(a) {
  const id = idOf(a);
  return favAvatars.value.some((f) => idOf(f) === id);
}
const favBusy = ref('');
async function toggleFav(a) {
  const id = idOf(a);
  if (!id) return;
  // 同一模型在请求飞行期间不接受第二次点击 —— 否则会发出两条相反的收藏请求
  if (favBusy.value === id) return;
  const fav = isFav(a);
  // 取消收藏=云端不可逆，UI 二次确认（收藏添加无需确认）
  if (fav && !await confirm({ message: '确认取消收藏该模型？不可恢复。', header: '取消收藏', acceptLabel: '取消收藏' })) return;
  favBusy.value = id;
  try {
    const r = await post('/api/dashboard/avatar/favorite', { avatarId: id, favorite: !fav });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    if (fav) favAvatars.value = favAvatars.value.filter((f) => idOf(f) !== id);
    else favAvatars.value = [a, ...favAvatars.value];
    toast(fav ? '已取消收藏' : '已收藏', 'success');
  } catch (e) {
    toast((fav ? '取消收藏失败：' : '收藏失败：') + (e.message || e), 'error');
  } finally {
    favBusy.value = '';
  }
}

// 设为当前模型（selectAvatar；仅「我的模型」显示）
const selecting = ref('');
async function selectAvatar(a) {
  const id = idOf(a);
  if (!id || selecting.value) return;
  selecting.value = id;
  try {
    const r = await post('/api/dashboard/avatar/select', { avatarId: id });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    currentAvatarId.value = id;
    toast('已切换当前模型：' + (a.name || id), 'success');
  } catch (e) {
    toast('切换失败：' + (e.message || e), 'error');
  } finally {
    selecting.value = '';
  }
}
function hideImg(e) {
  e.target.style.display = 'none';
}

onMounted(load);
</script>

<template>
  <div class="ui-page av" data-view-ready="avatars">
    <UiPageHeader
      title="模型库"
      icon="pi-sparkles"
      :badge="activeList.length"
      :loading="loading"
      subtitle="管理个人上传模型与云端收藏模型，支持一键切换与预览"
    >
      <template #actions>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" @click="load">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiSegmented v-model="tab" :options="TAB_OPTIONS" aria-label="模型类别筛选" />
          <UiSearchInput v-model="q" class="av-search" placeholder="搜索模型名称 / 作者 / ID" aria-label="搜索模型" />
        </div>
      </template>
    </UiPageHeader>

    <UiStatePanel v-if="loading && !loaded" state="loading" title="正在加载模型" />
    <!-- 错误态排在空态之前：断网时不能显示「暂无模型数据」 -->
    <UiStatePanel
      v-else-if="loadErr && !loaded"
      role="alert"
      state="error"
      title="加载模型失败"
      :description="loadErr + '（这不代表你没有模型，是请求本身失败了）'"
      @retry="load"
    />
    <template v-else>
      <UiStatePanel
        v-if="loadErr"
        role="alert"
        state="error"
        compact
        title="模型刷新失败，当前显示的是旧数据"
        :description="loadErr"
        @retry="load"
      />
      <UiStatePanel
        v-if="!filteredList.length"
        state="empty"
        icon="pi-sparkles"
        :title="q ? '无匹配模型' : '暂无模型数据'"
        :description="q ? '试试清空搜索' : (tab === 'my' ? 'VRChat 只返回你自己创建的模型；在游戏里上传后会出现在这里' : '还没有收藏的模型')"
      >
        <template v-if="q" #actions>
          <UiButton icon="pi-filter-slash" @click="q = ''">清空搜索</UiButton>
        </template>
      </UiStatePanel>
      <div v-else class="ui-grid-media">
        <div
          v-for="a in filteredList"
          :key="idOf(a)"
          class="ui-card ui-card-interactive av-card"
          :class="{ 'is-current': isCurrent(a) }"
          v-clickable="() => openAvatar(idOf(a))"
        >
          <div class="av-cover-wrap">
            <img v-if="a.imageUrl" class="av-cover" :src="a.imageUrl" :alt="a.name || '模型预览'" loading="lazy" @error="hideImg" />
            <div v-else class="av-cover av-nocover"><i class="pi pi-user-edit" aria-hidden="true"></i></div>
            <UiBadge v-if="isCurrent(a)" class="av-current" tone="success" icon="pi-check-circle">当前使用</UiBadge>
            <div class="av-actions" @click.stop>
              <UiButton
                v-if="tab === 'my'"
                size="xs"
                variant="ghost"
                :icon="selecting === idOf(a) ? 'pi-spinner' : 'pi-check-circle'"
                class="av-select"
                :class="{ 'is-on': isCurrent(a) }"
                :title="isCurrent(a) ? '当前使用中' : '设为当前模型'"
                :aria-label="'设为当前模型 ' + (a.name || '')"
                :disabled="isCurrent(a)"
                :loading="selecting === idOf(a)"
                @click.stop="selectAvatar(a)"
              />
              <UiButton
                size="xs"
                variant="ghost"
                :icon="isFav(a) ? 'pi-star-fill' : 'pi-star'"
                class="av-fav"
                :class="{ 'is-on': isFav(a) }"
                :title="isFav(a) ? '取消收藏' : '收藏'"
                :aria-label="(isFav(a) ? '取消收藏 ' : '收藏 ') + (a.name || '')"
                :loading="favBusy === idOf(a)"
                @click.stop="toggleFav(a)"
              />
            </div>
          </div>
          <div class="av-body">
            <b class="av-name" :title="a.name || a.avatarId || a.id">{{ a.name || a.avatarId || a.id }}</b>
            <div class="av-meta">
              <small v-if="a.authorName" class="av-sub">
                <span
                  v-if="a.authorId && a.authorId.startsWith('usr_')"
                  class="clickable-name av-author"
                  role="button"
                  tabindex="0"
                  :title="'查看作者：' + a.authorName"
                  v-clickable.stop="() => openUser({ userId: a.authorId, displayName: a.authorName })"
                >{{ a.authorName }}</span>
                <span v-else>{{ a.authorName }}</span>
              </small>
              <UiBadge v-if="a.releaseStatus" :tone="a.releaseStatus === 'public' ? 'info' : 'neutral'">{{ releaseLabel(a.releaseStatus) }}</UiBadge>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.av { min-width: 0; }
.av-search { flex: 1 1 180px; max-width: 320px; margin-left: auto; }
.av-card { position: relative; padding: 0; overflow: hidden; display: flex; flex-direction: column; }
.av-card.is-current { border-color: var(--accent); }
.av-cover-wrap { position: relative; width: 100%; }
.av-cover { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; display: block; background: var(--surface-2); }
.av-nocover { display: flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 28px; }
.av-current { position: absolute; top: 6px; left: 6px; z-index: 2; }
.av-actions { position: absolute; top: 6px; right: 6px; display: flex; gap: 6px; z-index: 2; }
.av-actions :deep(.ui-btn) { background: var(--overlay-soft); border-color: var(--border); color: var(--on-overlay); }
.av-actions :deep(.ui-btn:hover) { background: var(--overlay); }
.av-actions :deep(.av-fav.is-on) { color: var(--star); }
.av-actions :deep(.av-select) { color: var(--ok); }
.av-actions :deep(.av-select.is-on) { background: var(--accent-solid); color: var(--on-accent); border-color: var(--accent-solid); }
.av-body { padding: 8px 10px 10px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.av-name { font-size: 12px; font-weight: 600; color: var(--text); display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.av-meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }
.av-sub { font-size: 11px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.av-author { font-weight: 500; display: inline-flex; align-items: center; min-height: 24px; }

@media (max-width: 899px) {
  .av-search { max-width: none; flex-basis: 100%; margin-left: 0; }
}
</style>
