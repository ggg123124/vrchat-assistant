<script setup>
import { ref, onMounted, computed, onDeactivated, onUnmounted } from 'vue';
import { get, post } from '../api.js';
import { date, reltime } from '../utils.js';
import { openWorld } from '../store.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent note: X (Twitter) creator world recommendations. Local x_world_recommendations table
// (filled by x_scan_creators) plus the tracked-creator list. Load failure never degrades into "empty".
const data = ref(null);
const loadErr = ref('');
const loading = ref(false);
const q = ref('');
const creatorSel = ref('all');

async function load() {
  if (loading.value) return;
  loading.value = true;
  try {
    const r = await get('/api/dashboard/x-worlds?limit=200');
    data.value = r;
    loadErr.value = r && (r.error || r.ok === false) ? String(r.error || '加载失败') : '';
  } catch (e) {
    loadErr.value = String((e && e.message) || e);
    toast('加载 X 推荐失败：' + loadErr.value, 'error');
  } finally {
    loading.value = false;
  }
}

const allWorlds = computed(() => {
  const list = data.value && Array.isArray(data.value.worlds) ? data.value.worlds : [];
  return list.filter((w) => w && typeof w === 'object');
});
const creators = computed(() => {
  const list = data.value && Array.isArray(data.value.creators) ? data.value.creators : [];
  return list.filter((c) => c && typeof c === 'object');
});

const normHandle = (s) => String(s || '').trim().replace(/^@/, '').toLowerCase();
// AI Agent note: the creators column may arrive as a JSON string or as an array of names / objects.
function worldCreators(w) {
  const raw = w.creators;
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { parsed = raw.split(','); }
  }
  const list = Array.isArray(parsed) ? parsed : [];
  const names = list.map((c) => normHandle(c && typeof c === 'object' ? (c.screen_name || c.name) : c)).filter(Boolean);
  if (!names.length && w.authorName) names.push(normHandle(w.authorName));
  return names;
}
const primaryCreator = (w) => worldCreators(w)[0] || '';

const creatorOptions = computed(() => {
  const opts = [{ value: 'all', label: '全部博主', count: allWorlds.value.length }];
  for (const c of creators.value) {
    const h = normHandle(c.screen_name);
    if (!h) continue;
    opts.push({ value: h, label: '@' + c.screen_name, count: allWorlds.value.filter((w) => worldCreators(w).includes(h)).length });
  }
  return opts;
});

const worlds = computed(() => {
  const query = q.value.trim().toLowerCase();
  const sel = creatorSel.value;
  return allWorlds.value.filter((w) => {
    if (sel !== 'all' && !worldCreators(w).includes(sel)) return false;
    if (!query) return true;
    return (w.worldName || '').toLowerCase().includes(query) ||
      (w.authorName || '').toLowerCase().includes(query) ||
      (w.description || '').toLowerCase().includes(query) ||
      (w.worldId || '').toLowerCase().includes(query);
  });
});

// AI Agent note: the backend may omit total; never interpolate an undefined count.
const serverTotal = computed(() => (data.value && Number.isFinite(Number(data.value.total)) ? Number(data.value.total) : null));
const fmtNum = (n) => (n == null ? '—' : Number(n).toLocaleString());
const quoteOf = (w) => String(w.description || w.tweetText || w.quote || '').trim();
const stamp = (w) => (w.lastRecommendedAt ? (reltime(w.lastRecommendedAt) || date(w.lastRecommendedAt)) : '');

function openXSearch(w) {
  const term = w.worldName ? `${w.worldName} vrchat` : (w.worldId || '');
  if (!term) return;
  window.open(`https://x.com/search?q=${encodeURIComponent(term)}&f=live`, '_blank', 'noopener');
}

// AI Agent note: creator manager (add / scan / remove). Goes through MCP tools; remove is blocked in safe mode.
const manageOpen = ref(false);
const newCreator = ref('');
const scanning = ref(false);
let scanTimer = null;   // delayed refresh after a scan; must be cleared on unmount
const removing = ref('');
const showManage = computed(() => manageOpen.value || (Boolean(data.value) && !allWorlds.value.length));

const addingCreator = ref(false);
async function addCreator() {
  const screen = newCreator.value.trim().replace(/^@/, '');
  if (!screen) { toast('请输入博主 X 用户名', 'warn'); return; }
  if (addingCreator.value) return;
  addingCreator.value = true;
  try {
    const r = await post('/api/dashboard/x-creators', { screen_name: screen });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    toast('已添加 @' + screen + '，点「立即抓取」获取其推荐世界', 'success');
    newCreator.value = '';
    await load();
  } catch (e) {
    toast('添加失败：' + (e.message || e), 'error');
  } finally {
    addingCreator.value = false;
  }
}

async function scanCreators() {
  if (scanning.value) return;
  scanning.value = true;
  try {
    const r = await post('/api/dashboard/x-creators/scan');
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    toast('已触发抓取（后台执行，可能需要几分钟，稍后刷新列表）', 'info');
    scanTimer = setTimeout(async () => { await load(); scanning.value = false; }, 8000);
  } catch (e) {
    toast('抓取触发失败：' + (e.message || e), 'error');
    scanning.value = false;
  }
}

function clearScanTimer() {
  if (scanTimer) {
    clearTimeout(scanTimer);
    scanTimer = null;
  }
}
onDeactivated(() => {
  clearScanTimer();
  scanning.value = false;
});
onUnmounted(clearScanTimer);

async function removeCreator(c) {
  const screen = c.screen_name || '';
  if (!screen) return;
  if (!await confirm({ message: '确认移除博主 @' + screen + '？其推荐记录将不再展示', header: '移除博主', acceptLabel: '移除' })) return;
  if (removing.value) return;
  removing.value = screen;
  try {
    const r = await post('/api/dashboard/x-creators/remove', { screen_name: screen });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    toast('已移除 @' + screen, 'success');
    if (creatorSel.value === normHandle(screen)) creatorSel.value = 'all';
    await load();
  } catch (e) {
    toast('移除失败：' + (e.message || e), 'error');
  } finally {
    removing.value = '';
  }
}

function hideImg(e) {
  if (e && e.target) e.target.style.display = 'none';
}

onMounted(load);
</script>

<template>
  <div class="ui-page xw" data-view-ready="xworlds">
    <UiPageHeader
      title="X 博主推荐"
      icon="pi-share-alt"
      :badge="`${worlds.length} 个世界`"
      subtitle="自动采集追踪 X (Twitter) 创作者分享的 VRChat 世界知识库"
    >
      <template #actions>
        <UiButton icon="pi-users" :active="manageOpen" aria-label="管理博主" @click="manageOpen = !manageOpen">{{ `管理博主 (${creators.length})` }}</UiButton>
        <UiButton icon="pi-sync" :loading="scanning" title="抓取所有博主的推荐世界（后台执行）" @click="scanCreators">立即抓取</UiButton>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" aria-label="刷新" @click="load">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiChipGroup v-model="creatorSel" class="xw-creator-chips" :options="creatorOptions" aria-label="按博主筛选" />
          <UiSearchInput
            v-model="q"
            class="xw-search"
            placeholder="搜索世界 / 作者…"
            aria-label="搜索推荐世界"
          />
        </div>
      </template>
    </UiPageHeader>

    <section v-if="showManage" class="ui-card xw-manage" aria-label="博主管理">
      <div class="xm-add">
        <UiSearchInput
          v-model="newCreator"
          class="xm-box"
          icon="pi-at"
          placeholder="X 用户名（不带 @）…"
          aria-label="X 博主用户名"
          @submit="addCreator"
        />
        <UiButton variant="primary" icon="pi-plus" :loading="addingCreator" @click="addCreator">添加博主</UiButton>
      </div>
      <div v-if="creators.length" class="xw-creators">
        <span class="xc-label">已追踪</span>
        <span v-for="c in creators" :key="c.screen_name || c.userId" class="xc-chip" :title="c.name || ''">
          <i class="pi pi-at" aria-hidden="true"></i>{{ c.screen_name }}
          <button
            type="button"
            class="xc-remove"
            :disabled="removing === (c.screen_name || '')"
            title="移除博主"
            :aria-label="'移除 ' + c.screen_name"
            @click.stop="removeCreator(c)"
          ><i class="pi pi-times" aria-hidden="true"></i></button>
        </span>
      </div>
      <p v-else class="xc-hint">尚未追踪任何博主，添加后点「立即抓取」获取其推荐世界。</p>
    </section>

    <p v-if="serverTotal !== null && serverTotal > allWorlds.length" class="xc-hint">知识库共收录 {{ serverTotal }} 个世界，当前加载 {{ allWorlds.length }} 个。</p>

    <UiStatePanel v-if="loading && !data" state="loading" title="正在加载 X 推荐..." />
    <UiStatePanel
      v-else-if="loadErr && !allWorlds.length"
      role="alert"
      state="error"
      title="X 推荐加载失败"
      :description="loadErr"
      @retry="load"
    />
    <template v-else>
      <UiStatePanel v-if="loadErr" role="alert" compact state="error" title="刷新失败，仍显示上次结果" :description="loadErr" @retry="load" />
      <UiStatePanel
        v-if="!worlds.length"
        state="empty"
        icon="pi-share-alt"
        :title="q || creatorSel !== 'all' ? '无匹配的推荐世界' : '暂无 X 推荐数据'"
        :description="q || creatorSel !== 'all'
          ? '换个关键词或博主再试试。'
          : (creators.length
            ? '已添加博主但抓取暂无结果：X 匿名抓取通道受限（Nitter / API / 浏览器均不可用），可稍后点「立即抓取」重试，或查看「推荐世界」页。'
            : '先「管理博主」添加博主（如 fox_yata9），再点「立即抓取」获取其推荐世界。')"
      />
      <div v-else class="ui-grid-cards xw-grid">
        <article
          v-for="w in worlds"
          :key="w.worldId"
          v-clickable="() => openWorld(w.worldId)"
          class="ui-card ui-card-interactive xw-card"
        >
          <div class="xw-body">
            <img
              v-if="w.imageUrl"
              class="xw-cover"
              :src="w.imageUrl"
              :alt="w.worldName || '世界封面'"
              loading="lazy"
              @error="hideImg"
            />
            <div class="xw-top">
              <b class="xw-name" :title="w.worldName || w.worldId">{{ w.worldName || w.worldId }}</b>
              <span v-if="stamp(w)" class="xw-time t-mono t-num" :title="date(w.lastRecommendedAt)">{{ stamp(w) }}</span>
            </div>
            <div class="xw-pills">
              <UiBadge tone="info" icon="pi-at" :title="w.authorName || '作者未知'">{{ primaryCreator(w) || w.authorName || '未知作者' }}</UiBadge>
              <UiBadge v-if="w.tweetCount" tone="accent" mono>{{ w.tweetCount }} 推</UiBadge>
            </div>
            <p v-if="quoteOf(w)" class="xw-quote">{{ quoteOf(w) }}</p>
            <small class="xw-meta t-num">
              收藏 {{ fmtNum(w.favorites) }} · 访问 {{ fmtNum(w.visits) }}
              <template v-if="w.popularity != null"> · 热度 {{ fmtNum(w.popularity) }}</template>
            </small>
            <div class="xw-actions" @click.stop>
              <UiButton size="xs" variant="primary" icon="pi-globe" @click="openWorld(w.worldId)">查看世界</UiButton>
              <UiButton
                size="xs"
                variant="ghost"
                icon="pi-external-link"
                title="在 X 搜索相关推文"
                :aria-label="'在 X 搜索 ' + (w.worldName || w.worldId)"
                @click="openXSearch(w)"
              >X 搜推文</UiButton>
            </div>
          </div>
        </article>
      </div>
    </template>
  </div>
</template>

<style scoped>
.xw { min-width: 0; }
.xw-creator-chips { flex: 1 1 260px; min-width: 0; overflow-x: auto; scrollbar-width: none; }
.xw-search { flex: 0 1 240px; margin-left: auto; }
.xw-manage { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; background: var(--surface-2); }
.xm-add { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.xm-box { flex: 0 1 280px; min-width: 180px; height: 34px; background: var(--surface); }
.xw-creators { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.xc-label { font-size: 11px; color: var(--text-dim); }
.xc-hint { margin: 0; font-size: 12px; color: var(--text-dim); }
.xc-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 4px 0 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text);
  font-size: 11px;
}
.xc-chip i { font-size: 10px; color: var(--accent); }
.xc-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  min-height: 28px;
  padding: 4px 6px;
  border: none;
  background: none;
  color: var(--text-dim);
  font-size: 12px;
  cursor: pointer;
}
.xc-remove:hover { color: var(--danger); }
.xc-remove:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: var(--r-xs); }
.xw-grid { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
.xw-card { text-align: left; padding: 12px 14px; }
.xw-body { display: flex; flex-direction: column; gap: 7px; min-width: 0; height: 100%; }
.xw-cover {
  display: block;
  width: 100%;
  height: 96px;
  object-fit: cover;
  border-radius: var(--r-md);
  background: var(--surface-2);
}
.xw-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; min-width: 0; }
.xw-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.xw-time { flex: none; font-size: 10px; color: var(--text-dim); }
.xw-pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.xw-quote {
  margin: 0;
  padding-left: 8px;
  border-left: 2px solid var(--border-strong);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-2);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.xw-meta { font-size: 11px; color: var(--text-dim); }
.xw-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid var(--border-soft);
}

@media (max-width: 899px) {
  .xw-search { flex: 1 1 100%; margin-left: 0; }
  .xm-box { flex: 1 1 100%; }
  .xw-grid { grid-template-columns: 1fr; }
}
</style>
