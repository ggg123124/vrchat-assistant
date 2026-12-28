<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { store, openWorld, openAvatar, openUser, openPreview, setView } from '../store.js';
import { get, post } from '../api.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import { usePersistedRef } from '../composables/usePersistedRef.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent: 收藏夹视图。世界 / 模型 / 好友三类云端收藏并行加载，互不阻塞；
// 取消收藏为云端不可逆操作，必须先 confirm()。
const tab = ref('worlds');
const q = ref('');
const worlds = ref(null);
const avatars = ref(null);
const friends = ref(null);
const loading = ref(false);
// 还有几项在飞（并行加载后，三项各自完成；0 表示全部落位）
const pending = ref(0);
// 各列表的加载错误：失败必须显示为错误，不能被渲染成「暂无收藏」
const errs = ref({ worlds: '', avatars: '', friends: '' });
const removing = ref(new Set());

// 收藏分组列表（/favorites?type=groups，按 tag 数值序），用于收藏夹编号：
// 用「实际分组列表顺序」而非 tag 尾号，兼容有/无 worlds0 两种账号
let groupsList = [];
function tagNum(tag) {
  const m = String(tag || '').match(/(\d+)$/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}
function favName(tag) {
  const worldGroupsOrdered = groupsList.filter((g) => g.type === 'world').sort((a, b) => tagNum(a.tag) - tagNum(b.tag));
  const vrcOrdered = groupsList.filter((g) => g.type === 'vrcPlusWorld').sort((a, b) => tagNum(a.tag) - tagNum(b.tag));
  const wIdx = worldGroupsOrdered.findIndex((g) => g.tag === tag);
  if (wIdx >= 0) return `收藏夹 ${wIdx + 1}`;
  const vIdx = vrcOrdered.findIndex((g) => g.tag === tag);
  if (vIdx >= 0) return `VRC+ 收藏夹 ${vIdx + 1}`;
  // 模型夹 / 好友夹：VRChat tag 从 1 开始（avatars1/2...、friends1/2...）
  const a = String(tag || '').match(/^avatars(\d+)$/);
  if (a) return `模型夹 ${Number(a[1])}`;
  const f = String(tag || '').match(/^friends(\d+)$/);
  if (f) return `好友夹 ${Number(f[1])}`;
  return tag || '未分类';
}

// reload() 置 forceNext=true：下一次 load 重新拉取全部列表（失败时仍保留旧数据）
let forceNext = false;
async function load() {
  const force = forceNext;
  forceNext = false;
  loading.value = true;
  errs.value = { worlds: '', avatars: '', friends: '' };
  try {
    const tasks = [
      // groups 只用于「收藏夹编号」文案，缺了不影响列表渲染 ⇒ 与三个列表同级并发
      ['分组', '/api/dashboard/favorites?type=groups', (v) => (v && Array.isArray(v.groups)) ? v.groups : null, (x) => { if (x) groupsList = x; }],
      (!force && worlds.value) ? null : ['世界', '/api/dashboard/favorites?type=worlds&limit=200', (v) => (v && v.worlds) || [], (x) => { worlds.value = x; }],
      (!force && avatars.value) ? null : ['模型', '/api/dashboard/favorites?type=avatars&limit=120', (v) => (v && v.avatars) || [], (x) => { avatars.value = x; }],
      (!force && friends.value) ? null : ['好友', '/api/dashboard/favorites?type=friends&limit=120', (v) => (v && v.favorites) || [], (x) => { friends.value = x; }],
    ].filter(Boolean);
    pending.value = tasks.length;
    await Promise.all(tasks.map(async ([name, url, pick, assign]) => {
      try {
        const v = await get(url);
        if (v && (v.error || v.ok === false)) {
          throw new Error(String(v.error || '加载失败'));
        }
        if (v && v.message && /失败|error|timeout|超时/i.test(String(v.message))) {
          throw new Error(String(v.message));
        }
        assign(pick(v));
      } catch (e) {
        const key = name === '世界' ? 'worlds' : name === '模型' ? 'avatars' : name === '好友' ? 'friends' : '';
        if (key) errs.value = { ...errs.value, [key]: String((e && e.message) || e) };
        toast('加载收藏' + name + '失败：' + ((e && e.message) || e), 'error');
      } finally {
        pending.value = Math.max(0, pending.value - 1);
      }
    }));
  } catch (e) {
    toast('加载收藏失败：' + (e.message || e), 'error');
  } finally {
    loading.value = false;
  }
}
function reload() {
  forceNext = true;
  return load();
}
onMounted(load);

// 收藏夹按 tag 编号排序（worlds1 < worlds2 < ...；未分类/无编号最后）
function sortGroups(entries) {
  return [...entries].sort((a, b) => (tagNum(a[0]) - tagNum(b[0])) || String(a[0]).localeCompare(String(b[0])));
}
function groupBy(list, keyOf) {
  const g = {};
  for (const it of list || []) {
    const k = keyOf(it) || '未分类';
    (g[k] = g[k] || []).push(it);
  }
  return sortGroups(Object.entries(g));
}

const worldGroups = computed(() => groupBy(worlds.value, (w) => w.favoriteGroup));
const avatarGroups = computed(() => groupBy(avatars.value, (a) => a.group));
// 好友收藏按夹分组（tags[0] = friends1/2...）
const friendGroups = computed(() => groupBy(friends.value, (f) => (Array.isArray(f.tags) && f.tags[0]) || ''));

// 收藏夹切换：'all' 全部堆叠 / 具体 tag 只看该夹；刷新后夹消失自动回退全部
const folderSel = usePersistedRef('fv_folder', { worlds: 'all', avatars: 'all', friends: 'all' }, { json: true });
const effSel = (groups, sel) => (sel && sel !== 'all' && !groups.some(([g]) => g === sel) ? 'all' : (sel || 'all'));
const pickGroups = (groups, sel) => (sel === 'all' ? groups : groups.filter(([g]) => g === sel));
function filterByQuery(groups, pickFields) {
  const query = q.value.trim().toLowerCase();
  if (!query) return groups;
  return groups
    .map(([g, list]) => [g, list.filter((it) => pickFields(it).some((v) => String(v || '').toLowerCase().includes(query)))])
    .filter(([, list]) => list.length);
}

const TAB_OPTIONS = computed(() => [
  { value: 'worlds', label: '世界', icon: 'pi-globe', count: worlds.value ? worlds.value.length : null },
  { value: 'avatars', label: '模型', icon: 'pi-user-edit', count: avatars.value ? avatars.value.length : null },
  { value: 'friends', label: '好友', icon: 'pi-users', count: friends.value ? friends.value.length : null },
]);

const curList = computed(() => (tab.value === 'worlds' ? worlds.value : tab.value === 'avatars' ? avatars.value : friends.value));
const curGroups = computed(() => (tab.value === 'worlds' ? worldGroups.value : tab.value === 'avatars' ? avatarGroups.value : friendGroups.value));
const curErr = computed(() => errs.value[tab.value] || '');
const curSel = computed(() => effSel(curGroups.value, folderSel.value[tab.value]));
const folderOptions = computed(() => [
  { value: 'all', label: '全部', count: (curList.value || []).length },
  ...curGroups.value.map(([g, list]) => ({ value: g, label: favName(g), count: list.length })),
]);
const folderModel = computed({
  get: () => curSel.value,
  set: (v) => { folderSel.value = { ...folderSel.value, [tab.value]: v || 'all' }; },
});
const visibleGroups = computed(() => {
  const picked = pickGroups(curGroups.value, curSel.value);
  if (tab.value === 'worlds') return filterByQuery(picked, (w) => [w.worldName, w.authorName, w.worldId, w.category]);
  if (tab.value === 'avatars') return filterByQuery(picked, (a) => [a.name, a.authorName, a.avatarId]);
  return filterByQuery(picked, (f) => [f.name, f.userId]);
});
const activeCount = computed(() => (curList.value ? curList.value.length : 0));
const tabNoun = computed(() => (tab.value === 'worlds' ? '世界' : tab.value === 'avatars' ? '模型' : '好友'));

// AI Agent: 增量切片渲染，避免百余收藏世界同时挂载触发大量图片代理请求。
const PAGE_SIZE = 36;
const visibleCount = ref(PAGE_SIZE);
watch([tab, q, curSel], () => {
  visibleCount.value = PAGE_SIZE;
});
const totalVisibleItems = computed(() => visibleGroups.value.reduce((sum, [, list]) => sum + list.length, 0));
const renderedGroups = computed(() => {
  let remaining = visibleCount.value;
  const out = [];
  for (const [g, list] of visibleGroups.value) {
    if (remaining <= 0) break;
    const slice = list.length > remaining ? list.slice(0, remaining) : list;
    out.push([g, slice, list.length]);
    remaining -= slice.length;
  }
  return out;
});
const hasMoreItems = computed(() => totalVisibleItems.value > visibleCount.value);
function showMore() {
  visibleCount.value += PAGE_SIZE;
}

const sentinelEl = ref(null);
let moreObserver = null;
function setupMoreObserver() {
  if (moreObserver) {
    moreObserver.disconnect();
    moreObserver = null;
  }
  if (!sentinelEl.value || typeof IntersectionObserver !== 'function') return;
  const rootEl = document.querySelector('.main-viewport') || null;
  moreObserver = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && hasMoreItems.value) {
      showMore();
    }
  }, { root: rootEl, rootMargin: '200px' });
  moreObserver.observe(sentinelEl.value);
}
watch(sentinelEl, () => setupMoreObserver(), { flush: 'post' });
onUnmounted(() => {
  if (moreObserver) {
    moreObserver.disconnect();
    moreObserver = null;
  }
});

async function removeFav(type, id, displayName) {
  const key = type + ':' + id;
  if (removing.value.has(key)) return;
  // 取消收藏=云端不可逆，UI 二次确认
  if (!await confirm({ message: '确认取消收藏' + (displayName ? '「' + displayName + '」' : '该项') + '？不可恢复。', header: '取消收藏', acceptLabel: '取消收藏' })) return;
  removing.value = new Set(removing.value).add(key);
  try {
    const r = await post('/api/dashboard/favorite-remove', { type, id });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    if (type === 'world') worlds.value = (worlds.value || []).filter((w) => w.worldId !== id);
    else if (type === 'avatar') avatars.value = (avatars.value || []).filter((a) => a.avatarId !== id);
    else {
      friends.value = (friends.value || []).filter((f) => f.userId !== id);
      if (store.favFriendIds && store.favFriendIds.has(id)) {
        const nextFavs = new Set(store.favFriendIds);
        nextFavs.delete(id);
        store.favFriendIds = nextFavs;
      }
    }
    toast('已取消收藏' + (displayName ? '「' + displayName + '」' : ''), 'success');
  } catch (e) {
    toast('取消收藏失败：' + (e.message || e), 'error');
  } finally {
    const next = new Set(removing.value);
    next.delete(key);
    removing.value = next;
  }
}

// 移动收藏分组（move_world_group；安全模式下被拦截——破坏性工具）
const movePop = ref(null);
const moveWorldRec = ref(null);
const moveFrom = ref('');
const movingTo = ref('');
function openMove(ev, w, currentGroup) {
  moveWorldRec.value = w;
  moveFrom.value = currentGroup;
  movePop.value?.toggle(ev);
}
const moveTargets = computed(() => (worldGroups.value || [])
  .filter(([g]) => g !== moveFrom.value)
  .map(([g]) => ({ tag: g, label: favName(g) })));
async function moveWorld(toGroup) {
  const w = moveWorldRec.value;
  if (!w || movingTo.value) return;
  movingTo.value = toGroup;
  try {
    const r = await post('/api/dashboard/favorites/move', { worldId: w.worldId, toGroup });
    if (r && r.error) throw new Error(typeof r.error === 'string' ? r.error : JSON.stringify(r.error));
    toast('已移动到「' + (r.toGroup || toGroup) + '」', 'success');
    movePop.value?.hide();
    await reload();
  } catch (e) {
    toast('移动失败：' + (e.message || e), 'error');
  } finally {
    movingTo.value = '';
  }
}

// 收藏夹分组管理（update_favorite_group：重命名/可见性）
const groupPop = ref(null);
const grpNewName = ref('');
const grpVis = ref('private');
const grpBusy = ref(false);
const VIS_OPTIONS = [
  { value: 'private', label: '私密' },
  { value: 'friends', label: '好友' },
  { value: 'public', label: '公开' },
];
function openGroupPop(ev) {
  if (curSel.value === 'all') return;
  grpNewName.value = '';
  grpVis.value = 'private';
  groupPop.value?.toggle(ev);
}
async function saveGroup(visOnly = false) {
  const g = curSel.value;
  if (grpBusy.value || !g || g === 'all') return;
  grpBusy.value = true;
  try {
    const body = { group: g };
    if (!visOnly && grpNewName.value.trim()) body.displayName = grpNewName.value.trim();
    if (visOnly) body.visibility = grpVis.value;
    if (!body.displayName && !body.visibility) {
      toast('请先填写新名称，或选择可见性', 'info');
      return;
    }
    const r = await post('/api/dashboard/favorites/group', body);
    if (r && r.error) throw new Error(typeof r.error === 'string' ? r.error : JSON.stringify(r.error));
    toast('收藏夹已更新', 'success');
    groupPop.value?.hide();
    await reload();
  } catch (e) {
    toast('更新失败：' + (e.message || e), 'error');
  } finally {
    grpBusy.value = false;
  }
}

const statusText = (f) => {
  const labels = { active: '在线', 'join me': '欢迎加入', 'ask me': '忙碌', busy: '请勿打扰', offline: '离线' };
  return labels[f.status] || (f.isOnline ? '在线' : '离线');
};
function hideImg(e) {
  e.target.style.display = 'none';
}
</script>

<template>
  <div class="ui-page fv" data-view-ready="favorites">
    <UiPageHeader
      title="收藏夹"
      icon="pi-star"
      :badge="activeCount"
      :loading="(loading || pending > 0)"
      subtitle="同步管理 VRChat 云端世界、模型与好友分组收藏"
    >
      <template #actions>
        <UiButton
          icon="pi-pencil"
          :disabled="curSel === 'all'"
          :title="curSel === 'all' ? '先在下方选择一个具体收藏夹' : '编辑收藏夹名称与可见性'"
          @click="openGroupPop($event)"
        >编辑收藏夹</UiButton>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" @click="reload">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="fv-toolrows">
          <div class="ui-toolbar-row">
            <UiSegmented v-model="tab" :options="TAB_OPTIONS" aria-label="收藏分类" />
            <UiSearchInput v-model="q" class="fv-search" :placeholder="`过滤收藏${tabNoun}名称 / 作者 / ID`" aria-label="过滤收藏" />
          </div>
          <div v-if="folderOptions.length > 2" class="ui-toolbar-row">
            <UiChipGroup v-model="folderModel" :options="folderOptions" aria-label="收藏夹筛选" />
          </div>
        </div>
      </template>
    </UiPageHeader>

    <UiStatePanel v-if="loading && !curList" state="loading" title="正在加载收藏" />
    <UiStatePanel
      v-else-if="curErr && !curList"
      state="error"
      :title="`收藏${tabNoun}加载失败`"
      :description="curErr"
      @retry="reload"
    />
    <template v-else-if="curList">
      <UiStatePanel
        v-if="curErr"
        state="error"
        compact
        :title="`收藏${tabNoun}刷新失败，当前显示的是旧数据`"
        :description="curErr"
        @retry="reload"
      />
      <UiStatePanel
        v-if="!curList.length"
        state="empty"
        :title="`暂无收藏${tabNoun}`"
        :description="tab === 'worlds' ? '在「足迹」页点击星标收藏，或打开世界详情后收藏' : tab === 'avatars' ? '在「模型」页点击星标收藏' : '在好友卡片或资料弹窗点击星标收藏'"
      >
        <template v-if="tab !== 'friends'" #actions>
          <UiButton :icon="tab === 'worlds' ? 'pi-compass' : 'pi-user-edit'" @click="setView(tab === 'worlds' ? 'worlds' : 'avatars')">
            {{ tab === 'worlds' ? '去「足迹」页' : '去「模型」页' }}
          </UiButton>
        </template>
      </UiStatePanel>
      <UiStatePanel v-else-if="q && !visibleGroups.length" state="empty" :title="`无匹配收藏${tabNoun}`" description="试试清空搜索">
        <template #actions>
          <UiButton icon="pi-filter-slash" @click="q = ''">清空搜索</UiButton>
        </template>
      </UiStatePanel>

      <section v-for="[g, list, totalLen] in renderedGroups" :key="tab + ':' + g" class="ui-section">
        <div class="ui-section-head">
          <h2 class="fv-group-head"><i class="pi pi-bookmark" aria-hidden="true"></i>{{ favName(g) }}</h2>
          <UiBadge tone="neutral" mono>{{ totalLen }}</UiBadge>
        </div>

        <div v-if="tab === 'worlds'" class="ui-grid-media">
          <div
            v-for="w in list"
            :key="w.worldId"
            class="ui-card ui-card-interactive fv-card"
            v-clickable="() => openWorld(w.worldId)"
          >
            <img v-if="w.imageUrl" :src="w.imageUrl" class="fv-thumb fv-thumb-wide" :alt="w.worldName || '世界封面'" loading="lazy" @error="hideImg" />
            <div v-else class="fv-thumb fv-thumb-wide fv-thumb-empty"><i class="pi pi-globe" aria-hidden="true"></i></div>
            <div class="fv-info">
              <b class="ellipsis fv-name" :title="w.worldName">{{ w.worldName }}</b>
              <span class="fv-sub" :title="w.authorName">{{ w.authorName }}</span>
              <span class="fv-meta">
                <UiBadge v-if="w.category" tone="neutral">{{ w.category }}</UiBadge>
                <span v-if="w.favorites" class="t-num"><i class="pi pi-heart" aria-hidden="true"></i> {{ w.favorites }}</span>
              </span>
            </div>
            <div class="fv-actions" @click.stop>
              <UiButton size="xs" variant="ghost" icon="pi-arrow-right" title="移动分组" :aria-label="'移动分组 ' + w.worldName" @click.stop="openMove($event, w, g)" />
              <UiButton
                size="xs"
                variant="ghost"
                icon="pi-star-fill"
                class="fv-fav"
                title="取消收藏"
                aria-label="取消收藏"
                :loading="removing.has('world:' + w.worldId)"
                @click.stop="removeFav('world', w.worldId, w.worldName)"
              />
            </div>
          </div>
        </div>

        <div v-else-if="tab === 'avatars'" class="ui-grid-media">
          <div
            v-for="a in list"
            :key="a.avatarId"
            class="ui-card ui-card-interactive fv-card"
            v-clickable="() => openAvatar(a.avatarId)"
          >
            <img v-if="a.imageUrl" :src="a.imageUrl" class="fv-thumb fv-thumb-sq" :alt="a.name || '模型预览'" loading="lazy" @error="hideImg" />
            <div v-else class="fv-thumb fv-thumb-sq fv-thumb-empty"><i class="pi pi-user" aria-hidden="true"></i></div>
            <div class="fv-info">
              <b class="ellipsis fv-name" :title="a.name">{{ a.name }}</b>
              <span class="fv-sub" :title="a.authorName || ''">{{ a.authorName || '' }}</span>
            </div>
            <div class="fv-actions" @click.stop>
              <UiButton
                v-if="a.imageUrl"
                size="xs"
                variant="ghost"
                icon="pi-search-plus"
                title="查看大图"
                :aria-label="'查看大图 ' + (a.name || '')"
                @click.stop="openPreview(a.imageUrl || '')"
              />
              <UiButton
                size="xs"
                variant="ghost"
                icon="pi-star-fill"
                class="fv-fav"
                title="取消收藏"
                aria-label="取消收藏"
                :loading="removing.has('avatar:' + a.avatarId)"
                @click.stop="removeFav('avatar', a.avatarId, a.name)"
              />
            </div>
          </div>
        </div>

        <div v-else class="ui-grid-cards">
          <div
            v-for="f in list"
            :key="f.userId"
            class="ui-card ui-card-interactive fv-friend"
            v-clickable="() => openUser({ userId: f.userId, displayName: f.name, avatarUrl: f.avatarUrl || '' })"
          >
            <UiAvatar :src="f.avatarUrl || ''" :name="f.name || ''" size="md" :status="f.status || ''" :online="!!f.isOnline" />
            <div class="fv-info fv-info-row">
              <b class="ellipsis fv-name" :title="f.name">{{ f.name }}</b>
              <span class="fv-sub">{{ statusText(f) }}</span>
            </div>
            <UiButton
              size="xs"
              variant="ghost"
              icon="pi-star-fill"
              class="fv-fav"
              title="取消收藏"
              aria-label="取消收藏"
              :loading="removing.has('friend:' + f.userId)"
              @click.stop="removeFav('friend', f.userId, f.name)"
            />
          </div>
        </div>
      </section>
      <div v-if="hasMoreItems" ref="sentinelEl" class="fv-more">
        <UiButton icon="pi-angle-down" @click="showMore">加载更多（{{ Math.min(visibleCount, totalVisibleItems) }} / {{ totalVisibleItems }}）</UiButton>
      </div>
    </template>

    <Popover ref="movePop">
      <div class="fv-pop">
        <div class="fv-pop-title">移动到收藏夹</div>
        <div v-if="!moveTargets.length" class="fv-pop-note">没有其他可用收藏夹</div>
        <button
          v-for="t in moveTargets"
          :key="t.tag"
          type="button"
          class="fv-pop-item"
          :disabled="!!movingTo"
          @click="moveWorld(t.tag)"
        >
          <span>{{ t.label }}</span>
          <i v-if="movingTo === t.tag" class="pi pi-spin pi-spinner" aria-hidden="true"></i>
        </button>
      </div>
    </Popover>

    <Popover ref="groupPop">
      <div class="fv-pop fv-pop-wide">
        <div class="fv-pop-title">编辑 {{ favName(curSel) }}</div>
        <div class="fv-pop-row">
          <UiSearchInput
            v-model="grpNewName"
            icon="pi-pencil"
            placeholder="新名称（留空不改）"
            :aria-label="'重命名 ' + favName(curSel)"
            @submit="saveGroup(false)"
          />
          <UiButton variant="primary" :loading="grpBusy" @click="saveGroup(false)">改名</UiButton>
        </div>
        <div class="fv-pop-label">可见性</div>
        <div class="fv-pop-row">
          <UiChipGroup v-model="grpVis" :options="VIS_OPTIONS" aria-label="收藏夹可见性" />
          <UiButton :loading="grpBusy" @click="saveGroup(true)">应用可见性</UiButton>
        </div>
        <div class="fv-pop-note">设为公开后收藏夹对他人可见（敏感操作）</div>
      </div>
    </Popover>
  </div>
</template>

<style scoped>
.fv { min-width: 0; }
.fv-toolrows { display: flex; flex-direction: column; gap: 8px; width: 100%; min-width: 0; }
.fv-search { margin-left: auto; width: 260px; max-width: 100%; }
.fv-group-head { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 13px; font-weight: 700; color: var(--text-dim); }
.fv-card { position: relative; padding: 0; overflow: hidden; display: flex; flex-direction: column; }
.fv-thumb { width: 100%; display: block; object-fit: cover; background: var(--surface-3); }
.fv-thumb-wide { aspect-ratio: 16 / 9; }
.fv-thumb-sq { aspect-ratio: 1; }
.fv-thumb-empty { display: flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 22px; }
.fv-info { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; min-width: 0; }
.fv-info-row { flex: 1; padding: 0; }
.fv-name { font-size: 13px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fv-sub { font-size: 11px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fv-meta { display: flex; align-items: center; gap: 6px; margin-top: 2px; font-size: 11px; color: var(--text-dim); }
.fv-actions { position: absolute; top: 6px; right: 6px; display: flex; align-items: center; gap: 4px; z-index: 2; }
.fv-actions :deep(.ui-btn) { background: var(--overlay-soft); border-color: var(--border); color: var(--on-overlay); }
.fv-actions :deep(.ui-btn:hover) { background: var(--overlay); }
.fv-actions :deep(.fv-fav) { color: var(--star); }
.fv-friend { display: flex; align-items: center; gap: 10px; padding: 10px 12px; }
.fv-friend :deep(.fv-fav) { color: var(--star); }
.fv-more { display: flex; justify-content: center; padding: 14px 0 6px; }

.fv-pop { display: flex; flex-direction: column; gap: 6px; min-width: 160px; }
.fv-pop-wide { min-width: 280px; gap: 10px; }
.fv-pop-title { font-size: 12px; font-weight: 700; color: var(--text); }
.fv-pop-label { font-size: 11px; color: var(--text-dim); }
.fv-pop-note { font-size: 11px; color: var(--text-dim); }
.fv-pop-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fv-pop-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; text-align: left; background: none; border: none; color: var(--text); font-size: 12px; padding: 8px 10px; border-radius: var(--r-xs); cursor: pointer; font-family: inherit; min-height: 34px; }
.fv-pop-item:hover { background: var(--surface-3); }
.fv-pop-item:disabled { opacity: 0.5; cursor: default; }
.fv-pop-item:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

@media (max-width: 899px) {
  .fv-search { width: 100%; margin-left: 0; }
}
</style>
