<script setup>
import { ref, computed, watch, onMounted, onDeactivated, onUnmounted } from 'vue';
import { get } from '../api.js';
import { safeHttpUrl } from '../utils.js';
import { toast } from '../toast.js';
import { copyText, rememberFocusForModal, restoreFocusAfterModal } from '../store.js';
import { usePersistedRef } from '../composables/usePersistedRef.js';
import { cleanList } from '../utils/listShapes.js';
import { createSeqGuard } from '../utils/seq-guard.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';
import UiFactList from '../components/ui/UiFactList.vue';

// AI Agent: BOOTH 素材检索（booth.pm，VRChat 模型/衣装/3D 素材市场）：快速列表 + 详情弹窗。
const q = ref('');
const results = ref(null);
const loading = ref(false);
// 持久错误态：toast 只存在 3 秒；搜索失败 != 关键词不对，且不得清空旧结果
const loadErr = ref('');
const detail = ref(null);            // 当前查看的详情
const detailOpen = ref(false);
const detailLoadingId = ref('');
const sortBy = ref('rel');           // rel | wish | price
// 最近搜索（本地持久化，服务端 booth-searches 历史合并进来）
const recent = usePersistedRef('bh_recent', [], { json: true });
// 本地收藏：bh_favs 存 [[id, {name, price, imageUrl, url}], ...]
const favsRaw = usePersistedRef('bh_favs', [], { json: true });
// 「只看收藏」筛选持久化（boolean 用 json 存，避免读回字符串 "true"）
const favFilter = usePersistedRef('bh_onlyfav', false, { json: true });
const searchGuard = createSeqGuard();
const detailGuard = createSeqGuard();
let timer = null;
let lastQuery = '';

const tab = computed({
  get: () => (favFilter.value ? 'favs' : 'search'),
  set: (v) => { favFilter.value = v === 'favs'; },
});
const favs = computed(() => (Array.isArray(favsRaw.value) ? favsRaw.value : [])
  .filter((e) => Array.isArray(e) && e.length === 2 && e[0] != null)
  .map(([id, v]) => ({ id: String(id), ...(v || {}) }))
  .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh')));
const favIds = computed(() => new Set(favs.value.map((f) => f.id)));
const TAB_OPTIONS = computed(() => [
  { value: 'search', label: '市场搜索', icon: 'pi-search' },
  { value: 'favs', label: `本地收藏 (${favs.value.length})`, icon: 'pi-star' },
]);
const SORT_OPTIONS = [
  { value: 'rel', label: '相关度' },
  { value: 'wish', label: '收藏热度' },
  { value: 'price', label: '价格' },
];
const priceNum = (p) => {
  const n = parseInt(String(p == null ? '' : p).replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
};
const sortedResults = computed(() => {
  const list = results.value || [];
  if (sortBy.value === 'wish') return [...list].sort((a, b) => (Number(b.wishlistCount) || 0) - (Number(a.wishlistCount) || 0));
  if (sortBy.value === 'price') return [...list].sort((a, b) => priceNum(a.price) - priceNum(b.price));
  return list;
});
const activeItems = computed(() => (tab.value === 'favs' ? favs.value : sortedResults.value));

function rememberQuery(query) {
  const next = [query, ...recent.value.filter((x) => x !== query)].slice(0, 8);
  recent.value = next;
}

async function search() {
  const query = q.value.trim();
  clearTimeout(timer);
  if (!query) {
    searchGuard.begin('');
    lastQuery = '';
    loading.value = false;
    results.value = null;
    loadErr.value = '';
    return;
  }
  lastQuery = query;
  const rec = searchGuard.begin(query);
  loading.value = true;
  try {
    loadErr.value = '';
    const r = await get('/api/dashboard/booth-search?q=' + encodeURIComponent(query) + '&limit=10');
    if (!searchGuard.isCurrent(rec)) return;
    if (r && r.error) throw new Error(r.error);
    results.value = cleanList((r && r.results) || []);
    rememberQuery(query);
  } catch (e) {
    // 保持旧结果；loadErr 分支排在空态前并带重试按钮
    if (searchGuard.isCurrent(rec)) {
      loadErr.value = String((e && e.message) || e);
      toast('搜索失败：' + loadErr.value, 'error');
    }
  } finally {
    if (searchGuard.isCurrent(rec)) loading.value = false;
  }
}
function doSearch() {
  if (favFilter.value) favFilter.value = false;
  return search();
}
// 输入防抖：停顿 600ms 自动搜索；回车/按钮立即搜索
watch(q, (v) => {
  clearTimeout(timer);
  if (v.trim() === lastQuery) return;
  timer = setTimeout(search, 600);
});
onDeactivated(() => clearTimeout(timer));
onUnmounted(() => clearTimeout(timer));

// 最近搜索（服务端 get_booth_searches 历史合并，失败保留本地）
async function loadRecent() {
  try {
    const r = await get('/api/dashboard/booth-searches?limit=8');
    const list = ((r && r.searches) || []).map((s) => s.query || s.q).filter(Boolean);
    if (list.length) recent.value = [...new Set([...recent.value, ...list])].slice(0, 8);
  } catch (e) {
    // 历史加载失败不影响搜索：保留本地 bh_recent
    toast('最近搜索加载失败：' + ((e && e.message) || e), 'info');
  }
}
function clearRecent() {
  recent.value = [];
  toast('已清空最近搜索', 'info');
}
function applyRecent(query) {
  q.value = query;
  doSearch();
}

// 本地收藏
const isFav = (id) => favIds.value.has(String(id));
function toggleFav(item) {
  const id = String(item.id);
  if (favIds.value.has(id)) {
    favsRaw.value = favsRaw.value.filter((e) => String(e[0]) !== id);
    toast('已取消收藏', 'info');
  } else {
    favsRaw.value = [...favsRaw.value, [id, { name: item.name || '', price: item.price || null, imageUrl: item.imageUrl || null, url: item.url || null }]];
    toast('已收藏（本地）', 'success');
  }
}
function exportFavs() {
  if (!favs.value.length) { toast('暂无收藏素材', 'warn'); return; }
  const lines = favs.value.map((v) => {
    const price = v.price ? ' ' + v.price : '';
    return (v.name || v.id) + price + (v.url ? ' ' + v.url : '');
  });
  copyText(lines.join('\n'), '已复制 ' + favs.value.length + ' 条收藏清单');
}

const fmtPrice = (p) => p || '—';
const fmtWish = (n) => (n == null ? '—' : Number(n).toLocaleString());

function closeDetail() {
  detailOpen.value = false;
  detail.value = null;
}
function searchTag(tag) {
  if (!tag) return;
  closeDetail();
  q.value = tag;
  doSearch();
}
function searchShop() {
  const shop = detail.value && (detail.value.shopName || detail.value.shop);
  if (!shop) return;
  closeDetail();
  q.value = shop;
  doSearch();
}

// PrimeVue 在 after-hide 之后还会再摆一次焦点（实测落回弹窗的 Close 按钮），
// 因此把归还排到下一帧，确保最终焦点在打开它的元素上。
function returnFocus() {
  setTimeout(() => restoreFocusAfterModal(), 0);
}

async function openDetail(item) {
  const id = item && item.id;
  if (!id) return;
  const idStr = String(id);
  const rec = detailGuard.begin(idStr);
  detailLoadingId.value = idStr;
  detail.value = null;
  try {
    const r = await get('/api/dashboard/booth-item?itemId=' + encodeURIComponent(idStr));
    if (!detailGuard.isCurrent(rec)) return;
    if (r && r.error) throw new Error(r.error);
    detail.value = r;
    // 记住打开前的焦点，仅在弹窗真正要打开前压栈，关闭后归还（@after-hide）。
    rememberFocusForModal();
    detailOpen.value = true;
  } catch (e) {
    if (detailGuard.isCurrent(rec)) toast('加载详情失败：' + ((e && e.message) || e), 'error');
  } finally {
    if (detailGuard.isCurrent(rec)) detailLoadingId.value = '';
  }
}

const detailImage = computed(() => {
  const d = detail.value;
  if (!d) return '';
  return d.imageUrl || (d.images && d.images[0] && d.images[0].original) || '';
});
const detailFacts = computed(() => {
  const d = detail.value;
  if (!d) return [];
  const shop = d.shopName || d.shop;
  const facts = [];
  if (d.price) facts.push({ label: '价格', value: d.price });
  if (d.wishlistCount != null) facts.push({ label: '收藏热度', value: fmtWish(d.wishlistCount) });
  if (shop) facts.push({ label: '店铺', value: shop, linkText: shop, action: 'shop' });
  const safeShopUrl = safeHttpUrl(d.shopUrl);
  if (safeShopUrl) facts.push({ label: '店铺主页', value: safeShopUrl, href: safeShopUrl, linkText: '打开店铺主页' });
  if (d.isSoldOut != null) facts.push({ label: '状态', value: d.isSoldOut ? '已售罄' : '在售' });
  return facts;
});
function onFactClick(item) {
  if (item && item.action === 'shop') searchShop();
}
const detailTags = computed(() => ((detail.value && detail.value.tags) || []).slice(0, 6).map((t) => ({ value: t, label: t })));
function toggleDetailFav() {
  const d = detail.value;
  if (!d) return;
  toggleFav({ id: d.id, name: d.name, price: d.price, imageUrl: detailImage.value, url: d.url });
}
function hideImg(e) {
  e.target.style.display = 'none';
}
onMounted(loadRecent);
</script>

<template>
  <div class="ui-page bh" data-view-ready="booth">
    <UiPageHeader
      title="BOOTH 素材"
      icon="pi-shopping-bag"
      :badge="tab === 'favs' ? favs.length : (results ? results.length : 0)"
      :loading="loading"
      subtitle="VRChat 模型、衣装与 3D 资产检索（收藏数反映社区热度）"
    >
      <template #actions>
        <UiButton v-if="favs.length > 0" icon="pi-copy" title="复制收藏清单（名称 价格 链接）" @click="exportFavs">导出收藏</UiButton>
      </template>
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiSegmented v-model="tab" :options="TAB_OPTIONS" aria-label="素材视图" />
          <UiSearchInput
            v-model="q"
            class="bh-search"
            :loading="loading"
            placeholder="搜索素材（日文/英文，如 avatar、衣装、3Dモデル）"
            aria-label="搜索 BOOTH 素材"
            @submit="doSearch"
          />
          <UiButton variant="primary" icon="pi-search" :loading="loading" @click="doSearch">搜索</UiButton>
        </div>
        <div v-if="tab === 'search'" class="ui-toolbar-row">
          <UiChipGroup v-model="sortBy" :options="SORT_OPTIONS" aria-label="结果排序" />
        </div>
      </template>
    </UiPageHeader>

    <div v-if="recent.length && tab === 'search'" class="ui-toolbar-row bh-recent" role="group" aria-label="最近搜索">
      <span class="bh-rlabel">最近</span>
      <button v-for="r in recent" :key="r" type="button" class="bh-rchip" @click="applyRecent(r)">
        <i class="pi pi-clock" aria-hidden="true"></i> {{ r }}
      </button>
      <button type="button" class="bh-rchip" title="清空最近搜索" aria-label="清空最近搜索" @click="clearRecent">
        <i class="pi pi-times" aria-hidden="true"></i>
      </button>
    </div>

    <UiStatePanel
      v-if="tab === 'favs' && !favs.length"
      state="empty"
      icon="pi-star"
      title="暂无收藏素材"
      description="在搜索结果点击星标收藏，离线也能回看"
    />
    <!-- 错误态排在「无匹配素材」之前：搜索失败 != 关键词不对 -->
    <template v-else-if="tab === 'search' && loadErr">
      <UiStatePanel
        v-if="!results"
        state="error"
        title="搜索失败"
        :description="loadErr + '（这不代表没有匹配素材，是请求本身失败了，可重试同一关键词）'"
        @retry="search"
      />
      <UiStatePanel
        v-else
        state="error"
        compact
        title="搜索失败，当前显示的是上次结果"
        :description="loadErr"
        @retry="search"
      />
    </template>
    <UiStatePanel
      v-if="tab === 'search' && loading && !results"
      state="loading"
      title="正在搜索 BOOTH 素材…"
    />
    <UiStatePanel
      v-else-if="tab === 'search' && !loadErr && !results"
      state="empty"
      icon="pi-shopping-bag"
      title="输入关键词搜索 BOOTH 素材"
      description="支持日文 / 英文关键词（如 avatar、衣装、3Dモデル），点击结果查看店铺与标签详情"
    />
    <UiStatePanel v-else-if="tab === 'search' && !loadErr && results && !results.length" state="empty" title="无匹配素材" description="试试其他关键词" />

    <div v-if="activeItems.length && !(tab === 'search' && !results)" class="ui-grid-media bh-grid">
      <div v-for="it in activeItems" :key="it.id" class="ui-card ui-card-interactive bh-card">
        <div class="bh-cover" v-clickable="() => openDetail(it)" :title="'查看详情：' + it.name">
          <img v-if="it.imageUrl" :src="it.imageUrl" class="bh-img" :alt="it.name || '素材封面'" loading="lazy" @error="hideImg" />
          <div v-else class="bh-img bh-noimg"><i class="pi pi-box" aria-hidden="true"></i></div>
          <span v-if="tab === 'search' && it.wishlistCount != null" class="bh-wish t-num" title="BOOTH 收藏热度">
            <i class="pi pi-heart-fill" aria-hidden="true"></i> {{ fmtWish(it.wishlistCount) }}
          </span>
        </div>
        <div class="bh-info">
          <b class="clickable-name bh-name" :title="it.name" v-clickable="() => openDetail(it)">{{ it.name }}</b>
          <div class="bh-meta">
            <UiBadge tone="accent" mono>{{ fmtPrice(it.price) }}</UiBadge>
            <span v-if="it.shopName" class="bh-shop" :title="it.shopName">{{ it.shopName }}</span>
          </div>
          <div class="bh-acts">
            <UiButton
              size="xs"
              variant="ghost"
              :icon="isFav(it.id) ? 'pi-star-fill' : 'pi-star'"
              :class="{ 'bh-fav-on': isFav(it.id) }"
              :title="(isFav(it.id) ? '取消收藏 ' : '收藏 ') + it.name"
              :aria-label="(isFav(it.id) ? '取消收藏 ' : '收藏 ') + it.name"
              @click="toggleFav(it)"
            />
            <UiButton size="xs" variant="ghost" icon="pi-info-circle" :aria-label="'详情 ' + it.name" :loading="detailLoadingId === String(it.id)" @click="openDetail(it)">详情</UiButton>
            <a v-if="safeHttpUrl(it.url)" class="world-link bh-open" :href="safeHttpUrl(it.url)" target="_blank" rel="noopener noreferrer"><i class="pi pi-external-link" aria-hidden="true"></i> 打开</a>
          </div>
        </div>
      </div>
    </div>

    <!-- 详情 -->
    <Dialog
      v-model:visible="detailOpen"
      :header="(detail && (detail.name || '素材详情')) || '素材详情'"
      :modal="true"
      :style="{ width: 'min(640px, 92vw)' }"
      dismissable-mask
      @hide="detail = null"
      @after-hide="returnFocus()"
    >
      <UiStatePanel v-if="!detail && detailLoadingId" state="loading" compact title="正在加载详情" />
      <div v-else-if="detail" class="bh-detail">
        <div class="bh-dfav">
          <UiButton
            :variant="isFav(detail.id) ? 'primary' : 'secondary'"
            :icon="isFav(detail.id) ? 'pi-star-fill' : 'pi-star'"
            @click="toggleDetailFav"
          >{{ isFav(detail.id) ? '已收藏' : '收藏' }}</UiButton>
        </div>
        <img v-if="detailImage" :src="detailImage" class="bh-big" :alt="detail.name || '素材大图'" @error="(e) => { e.target.alt = '图片加载失败（链接可能已过期）'; }" />
        <UiFactList :items="detailFacts" :columns="2" @item-click="onFactClick" />
        <div v-if="detailTags.length" class="bh-tags">
          <span class="bh-rlabel">标签</span>
          <UiChipGroup :model-value="''" :options="detailTags" aria-label="素材标签（点击搜索）" @update:model-value="searchTag" />
        </div>
        <p v-if="detail.description" class="bh-desc">{{ detail.description }}</p>
        <a v-if="safeHttpUrl(detail.url)" class="world-link bh-openbig" :href="safeHttpUrl(detail.url)" target="_blank" rel="noopener noreferrer"><i class="pi pi-external-link" aria-hidden="true"></i> 在 BOOTH 打开</a>
      </div>
    </Dialog>
  </div>
</template>

<style scoped>
.bh { min-width: 0; }
.bh-search { flex: 1 1 240px; max-width: 480px; min-width: 0; }
.bh-recent { gap: 6px; }
.bh-rlabel { font-size: 11px; color: var(--text-dim); }
.bh-rchip { border: 1px solid var(--border); background: var(--surface-2); color: var(--text-dim); border-radius: 999px; padding: 2px 10px; min-height: 26px; font-size: 11px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; font-family: inherit; }
.bh-rchip:hover { border-color: var(--accent); color: var(--text); }
.bh-rchip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.bh-card { padding: 0; overflow: hidden; display: flex; flex-direction: column; }
.bh-cover { position: relative; overflow: hidden; cursor: pointer; background: var(--surface-2); }
.bh-cover:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.bh-img { width: 100%; aspect-ratio: 1 / 1; object-fit: cover; background: var(--surface-2); display: block; transition: transform 0.18s ease; }
.bh-cover:hover .bh-img { transform: scale(1.04); }
.bh-noimg { display: flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 22px; }
.bh-wish { position: absolute; bottom: 6px; right: 6px; display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 600; color: var(--on-overlay); background: var(--overlay-soft); border: 1px solid var(--border); border-radius: 999px; padding: 1px 7px; line-height: 16px; pointer-events: none; }
.bh-wish .pi { font-size: 11px; color: var(--star); }
.bh-info { padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; min-width: 0; flex: 1; }
.bh-name { font-size: 12px; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.bh-meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }
.bh-shop { font-size: 11px; color: var(--text-dim); background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: var(--r-xs); padding: 1px 6px; line-height: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.bh-acts { display: flex; align-items: center; gap: 4px; margin-top: auto; padding-top: 2px; }
.bh-acts :deep(.bh-fav-on) { color: var(--star); }
.bh-open { font-size: 11px; margin-left: auto; }
.bh-detail { display: flex; flex-direction: column; gap: 12px; }
.bh-dfav { display: flex; justify-content: flex-end; }
.bh-big { width: 100%; border-radius: var(--r-sm); max-height: 320px; object-fit: contain; background: var(--surface-2); border: 1px solid var(--border-soft); }
.bh-tags { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.bh-desc { margin: 0; font-size: 13px; color: var(--text); line-height: 1.65; white-space: pre-wrap; word-break: break-word; }
.bh-openbig { align-self: flex-start; }

@media (max-width: 899px) {
  .bh-search { flex: 1 1 180px; max-width: none; }
  .bh-rchip { padding: 4px 12px; font-size: 12px; min-height: 32px; }
}
@media (max-width: 860px) {
  .bh-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .bh-img { aspect-ratio: 4 / 3; max-height: 200px; }
  .bh-acts { flex-wrap: wrap; }
}
</style>
