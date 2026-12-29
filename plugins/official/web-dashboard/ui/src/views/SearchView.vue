<script setup>
// SearchView: unified search across users / worlds / groups / public avatars.
import { ref, computed, onDeactivated, onUnmounted } from 'vue';
import { get } from '../api.js';
import { openUser, openWorld, openGroup, openAvatar } from '../store.js';
import { toast } from '../toast.js';
import { cleanList } from '../utils/listShapes.js';
import { createSeqGuard } from '../utils/seq-guard.js';
import { usePersistedRef } from '../composables/usePersistedRef.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

const TYPES = [
  { value: 'users', label: '用户', icon: 'pi-user', ph: '搜索用户名…' },
  { value: 'worlds', label: '世界', icon: 'pi-globe', ph: '搜索世界名…' },
  { value: 'groups', label: '群组', icon: 'pi-users', ph: '搜索群组名…' },
  { value: 'avatars', label: '模型', icon: 'pi-user-edit', ph: '搜索模型名…' },
];
const TYPE_LABEL = { users: '用户', worlds: '世界', groups: '群组', avatars: '模型' };
const KIND_LABEL = { user: '玩家', world: '世界', avatar: '模型', group: '群组' };
const KIND_ICON = { user: 'pi-user', world: 'pi-globe', avatar: 'pi-user-edit', group: 'pi-users' };
const KIND_TONE = { user: 'accent', world: 'info', avatar: 'success', group: 'warn' };

const q = ref('');
const type = ref('users');
const results = ref(null);
const loading = ref(false);
// Search failure must stay distinct from "no matching results".
const loadErr = ref('');
const guard = createSeqGuard();
let debounceTimer = null;

// Recent searches (max 8) persisted via the shared composable; corrupt storage falls back to [].
const recent = usePersistedRef('sv_recent', [], { json: true });

const placeholder = computed(() => (TYPES.find((t) => t.value === type.value) || TYPES[0]).ph);
const shown = computed(() => results.value || []);
const hasQuery = computed(() => q.value.trim().length > 0);
const badge = computed(() => (hasQuery.value && results.value !== null && !loading.value && !loadErr.value
  ? `${shown.value.length} 条结果` : null));

function rememberRecent(t, query) {
  const text = String(query || '').trim();
  if (!text) return;
  const list = cleanList(recent.value).filter((x) => !(x.type === t && x.q === text));
  recent.value = [{ type: t, q: text }, ...list].slice(0, 8);
}

async function runSearch() {
  clearTimeout(debounceTimer);
  const query = q.value.trim();
  const rec = guard.begin(type.value + '|' + query);
  loadErr.value = '';
  if (!query) {
    results.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const r = await get('/api/dashboard/search?type=' + type.value + '&q=' + encodeURIComponent(query) + '&limit=30');
    if (!guard.isCurrent(rec)) return; // stale response
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '搜索失败');
    results.value = cleanList((r && r.results) || []);
    rememberRecent(type.value, query);
  } catch (e) {
    if (guard.isCurrent(rec)) {
      // Keep previous results; record the failure reason separately.
      loadErr.value = String((e && e.message) || e);
      toast('搜索失败：' + loadErr.value, 'error');
    }
  } finally {
    if (guard.isCurrent(rec)) loading.value = false;
  }
}

function onInput(v) {
  q.value = v;
  clearTimeout(debounceTimer);
  if (!v.trim()) {
    guard.begin('');
    results.value = [];
    loadErr.value = '';
    loading.value = false;
    return;
  }
  debounceTimer = setTimeout(runSearch, 500); // 500ms debounce
}

function setType(v) {
  if (type.value === v) return;
  type.value = v;
  clearTimeout(debounceTimer);
  if (q.value.trim()) runSearch();
  else { results.value = []; loadErr.value = ''; }
}

function applyRecent(r) {
  if (type.value !== r.type) type.value = r.type;
  q.value = r.q;
  runSearch();
}

function clearRecent() {
  recent.value = [];
}

function openResult(x) {
  if (x.kind === 'avatar') openAvatar(x.id);
  else if (x.kind === 'user') openUser({ userId: x.id, displayName: x.name });
  else if (x.kind === 'world') openWorld(x.id);
  else if (x.kind === 'group') openGroup(x.id);
}

const recentList = computed(() => cleanList(recent.value));

onDeactivated(() => clearTimeout(debounceTimer));
onUnmounted(() => clearTimeout(debounceTimer));
</script>

<template>
  <div class="ui-page search-view" data-view-ready="search">
    <UiPageHeader
      title="全局搜索"
      icon="pi-search"
      :badge="badge"
      subtitle="跨 VRChat 用户、世界、群组与公开模型实时检索"
    >
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiSegmented
            :model-value="type"
            :options="TYPES"
            aria-label="搜索类型"
            @update:model-value="setType"
          />
          <UiSearchInput
            :model-value="q"
            class="sv-input"
            :placeholder="placeholder"
            :loading="loading"
            aria-label="搜索"
            @update:model-value="onInput"
            @submit="runSearch"
          />
          <UiButton variant="primary" icon="pi-search" :loading="loading" @click="runSearch">搜索</UiButton>
        </div>
      </template>
    </UiPageHeader>

    <div v-if="recentList.length" class="sv-recent" role="group" aria-label="最近搜索">
      <span class="sv-rlabel">最近</span>
      <button
        v-for="(r, i) in recentList"
        :key="r.type + '|' + r.q + '|' + i"
        type="button"
        class="sv-rchip"
        :title="'重新搜索' + (TYPE_LABEL[r.type] || '') + ': ' + r.q"
        @click="applyRecent(r)"
      >
        <i class="pi pi-clock" aria-hidden="true"></i>
        <span class="sv-rtext">{{ r.q }}</span>
      </button>
      <button type="button" class="sv-rchip sv-rclear" title="清除历史" aria-label="清除搜索历史" @click="clearRecent">
        <i class="pi pi-trash" aria-hidden="true"></i>清空
      </button>
    </div>

    <UiStatePanel v-if="loading" state="loading" title="正在搜索..." />
    <UiStatePanel
      v-else-if="!hasQuery"
      state="empty"
      icon="pi-search"
      :title="`输入关键词开始搜索（${TYPE_LABEL[type]}）`"
      description="按回车或点击搜索，输入停顿 0.5 秒后也会自动检索。"
    />
    <UiStatePanel
      v-else-if="loadErr"
      state="error"
      title="搜索失败"
      :description="loadErr"
      @retry="runSearch"
    >
      <p class="sv-note">这不代表没有匹配结果，是请求本身失败了。可改关键词或点击重试。</p>
    </UiStatePanel>
    <UiStatePanel
      v-else-if="!shown.length"
      state="empty"
      icon="pi-search-minus"
      :title="`没有找到匹配的${TYPE_LABEL[type]}`"
      description="换个关键词，或确认拼写（VRChat 搜索区分完整单词）。"
    />

    <section v-else class="ui-section">
      <div class="ui-section-head">
        <span class="sv-reshead">匹配结果</span>
        <UiBadge tone="neutral" mono>{{ shown.length }}</UiBadge>
      </div>
      <div class="ui-grid-cards sv-grid">
        <article
          v-for="x in shown"
          :key="x.kind + ':' + x.id"
          class="ui-card-interactive sv-card"
          v-clickable="() => openResult(x)"
        >
          <UiAvatar
            :src="x.image || ''"
            :name="x.name || '?'"
            :shape="x.kind === 'user' ? 'circle' : 'rounded'"
            size="lg"
          />
          <div class="sv-body">
            <b class="clickable-name sv-name" :title="x.name">{{ x.name }}</b>
            <div v-if="x.sub" class="sv-sub" :title="x.sub">{{ x.sub }}</div>
          </div>
          <UiBadge :tone="KIND_TONE[x.kind] || 'neutral'" :icon="KIND_ICON[x.kind] || 'pi-tag'">
            {{ KIND_LABEL[x.kind] || TYPE_LABEL[type] || '结果' }}
          </UiBadge>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.sv-input { flex: 1 1 260px; max-width: 480px; min-width: 0; }
.sv-recent { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.sv-rlabel { font-size: 11px; color: var(--text-dim); }
.sv-rchip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 220px;
  padding: 3px 11px;
  font-size: 11px;
  font-family: inherit;
  color: var(--text-dim);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 999px;
  cursor: pointer;
  transition: border-color 0.12s ease, color 0.12s ease;
}
.sv-rchip:hover { border-color: var(--accent); color: var(--text); }
.sv-rchip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.sv-rchip i { font-size: 10px; flex: none; }
.sv-rtext { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sv-rclear:hover { border-color: var(--danger); color: var(--danger); }
.sv-note { margin: 0; font-size: 12px; color: var(--text-dim); }
.sv-reshead { font-size: 12px; color: var(--text-dim); }
.sv-grid { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
.sv-card { display: flex; align-items: center; gap: 12px; padding: 10px 12px; }
.sv-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.sv-body { min-width: 0; flex: 1 1 auto; }
.sv-name { display: block; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sv-sub { font-size: 11px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

@media (max-width: 560px) {
  .sv-grid { grid-template-columns: 1fr; }
  .sv-input { max-width: none; flex-basis: 100%; }
}
</style>
