<script setup>
import { ref, watch, computed, nextTick, onUnmounted } from 'vue';
import { store, setView, openUser, openWorld, openGroup, restoreFocusAfterModal } from '../store.js';
import { get } from '../api.js';
import { toast } from '../toast.js';
import { createSeqGuard } from '../utils/seq-guard.js';
import UiSearchInput from './ui/UiSearchInput.vue';
import UiAvatar from './ui/UiAvatar.vue';
import UiBadge from './ui/UiBadge.vue';
import UiStatePanel from './ui/UiStatePanel.vue';

// Command palette: instant page jumps, instant local friend matches and debounced remote search.

// Every navigable view (keep in sync with the nav rail in App.vue).
const PAGES = [
  { view: 'feed', ico: 'pi-bolt', label: '动态', group: '核心' },
  { view: 'friends', ico: 'pi-users', label: '好友', group: '核心' },
  { view: 'tracked', ico: 'pi-user-plus', label: '非好友追踪', group: '核心' },
  { view: 'players', ico: 'pi-id-card', label: '玩家', group: '核心' },
  { view: 'notifications', ico: 'pi-bell', label: '通知', group: '核心' },
  { view: 'search', ico: 'pi-search', label: '搜索', group: '核心' },
  { view: 'favorites', ico: 'pi-star', label: '收藏', group: '内容' },
  { view: 'worlds', ico: 'pi-globe', label: '足迹', group: '内容' },
  { view: 'avatars', ico: 'pi-user-edit', label: '模型', group: '内容' },
  { view: 'prints', ico: 'pi-images', label: '相册', group: '内容' },
  { view: 'booth', ico: 'pi-shopping-bag', label: '素材', group: '内容' },
  { view: 'groups', ico: 'pi-sitemap', label: '群组', group: '内容' },
  { view: 'announcements', ico: 'pi-megaphone', label: '公告', group: '内容' },
  { view: 'recommend', ico: 'pi-compass', label: '推荐', group: '发现' },
  { view: 'xworlds', ico: 'pi-twitter', label: 'X推荐', group: '发现' },
  { view: 'events', ico: 'pi-calendar', label: '活动', group: '发现' },
  { view: 'logs', ico: 'pi-history', label: '日志', group: '发现' },
  { view: 'charts', ico: 'pi-chart-bar', label: '图表', group: '数据' },
  { view: 'report', ico: 'pi-calendar-clock', label: '周报', group: '数据' },
  { view: 'moderation', ico: 'pi-ban', label: '屏蔽', group: '管理' },
  { view: 'tools', ico: 'pi-wrench', label: '工具', group: '管理' },
  { view: 'settings', ico: 'pi-cog', label: '设置', group: '管理' },
  { view: 'open', ico: 'pi-external-link', label: '直接打开', group: '管理' },
];
const REMOTE_TYPES = [
  { type: 'users', kind: 'user', label: '玩家' },
  { type: 'worlds', kind: 'world', label: '世界' },
  { type: 'groups', kind: 'group', label: '群组' },
];


const visible = computed({
  get: () => store.quickSearchOpen,
  set: (v) => { store.quickSearchOpen = v; },
});

const q = ref('');
const remote = ref([]);
const searching = ref(false);
const remoteErr = ref('');
const activeIdx = ref(0);
const inputRef = ref(null);
const searchGuard = createSeqGuard();
let timer = null;
let skipReturnFocus = false;

// Return focus to the opener after the dialog finishes closing (PrimeVue refocuses once more after after-hide).
function returnFocus() {
  if (skipReturnFocus) { skipReturnFocus = false; return; }
  setTimeout(() => restoreFocusAfterModal(), 0);
}
function focusInput() { if (inputRef.value) inputRef.value.focus(); }

const query = computed(() => q.value.trim().toLowerCase());

const pageHits = computed(() => {
  const s = query.value;
  const list = !s
    ? PAGES
    : PAGES.filter((p) => p.label.toLowerCase().includes(s) || p.view.includes(s) || p.group.includes(s));
  return list.map((p) => ({ key: 'p:' + p.view, kind: 'page', view: p.view, name: p.label, sub: p.group, icon: p.ico }));
});
const friendHits = computed(() => {
  const s = query.value;
  if (!s) return [];
  return (store.friends || [])
    .filter((f) => (f.displayName || '').toLowerCase().includes(s) || (store.nicknameMap[f.userId] || '').toLowerCase().includes(s))
    .slice(0, 8)
    .map((f) => ({
      key: 'f:' + f.userId,
      kind: 'friend',
      id: f.userId,
      name: store.nicknameMap[f.userId] || f.displayName || '?',
      sub: f.isOnline ? '在线' : '离线',
      image: f.userIcon || f.avatarUrl || '',
      online: !!f.isOnline,
    }));
});
const remoteHits = computed(() => remote.value.map((x) => ({ ...x, key: 'r:' + x.kind + ':' + x.id })));

const sections = computed(() => {
  const defs = [
    { key: 'pages', label: '页面跳转', icon: 'pi-compass', items: pageHits.value },
    { key: 'friends', label: '本地好友', icon: 'pi-users', items: friendHits.value },
    { key: 'users', label: '玩家', icon: 'pi-user', items: remoteHits.value.filter((x) => x.kind === 'user') },
    { key: 'worlds', label: '世界', icon: 'pi-globe', items: remoteHits.value.filter((x) => x.kind === 'world') },
    { key: 'groups', label: '群组', icon: 'pi-sitemap', items: remoteHits.value.filter((x) => x.kind === 'group') },
  ];
  let idx = 0;
  return defs
    .filter((s) => s.items.length)
    .map((s) => ({ ...s, items: s.items.map((it) => ({ ...it, idx: idx++ })) }));
});
const flat = computed(() => sections.value.flatMap((s) => s.items));
const hasQuery = computed(() => query.value.length > 0);
const noResults = computed(() => hasQuery.value && !flat.value.length && !searching.value && !remoteErr.value);

watch(flat, (list) => {
  if (activeIdx.value >= list.length) activeIdx.value = Math.max(0, list.length - 1);
});

watch(() => store.quickSearchOpen, (v) => {
  clearTimeout(timer);
  searchGuard.begin('');
  searching.value = false;
  if (!v) return;
  skipReturnFocus = false;
  q.value = '';
  remote.value = [];
  remoteErr.value = '';
  activeIdx.value = 0;
});

watch(q, (v) => {
  clearTimeout(timer);
  activeIdx.value = 0;
  const raw = v.trim();
  if (!raw) {
    searchGuard.begin('');
    searching.value = false;
    remote.value = [];
    remoteErr.value = '';
    return;
  }
  const rec = searchGuard.begin(raw);
  timer = setTimeout(() => runRemote(raw, rec), 300);
});

function normalizeRemote(kind, resp) {
  const rows = (resp && (resp.results || resp.items || resp.users)) || [];
  return rows
    .map((x) => ({
      kind,
      id: x.id || x.userId || x.worldId || x.groupId || '',
      name: x.name || x.displayName || '',
      sub: x.sub || x.status || '',
      image: x.image || x.currentAvatarThumbnailImageUrl || x.userIcon || x.avatarUrl || '',
    }))
    .filter((x) => x.id);
}

async function runRemote(raw, rec) {
  if (!searchGuard.isCurrent(rec)) return;
  searching.value = true;
  try {
    const settled = await Promise.allSettled(
      REMOTE_TYPES.map((t) => get('/api/dashboard/search?type=' + t.type + '&q=' + encodeURIComponent(raw) + '&limit=6')),
    );
    if (!searchGuard.isCurrent(rec)) return;
    const next = [];
    const fails = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') next.push(...normalizeRemote(REMOTE_TYPES[i].kind, r.value));
      else fails.push(String((r.reason && r.reason.message) || r.reason || '未知错误'));
    });
    if (fails.length === settled.length) {
      // Keep the previous remote hits and report the failure instead of showing a fake empty result.
      remoteErr.value = fails[0];
      toast('远程搜索失败：' + fails[0], 'error');
    } else {
      remoteErr.value = '';
      remote.value = next;
    }
  } finally {
    if (searchGuard.isCurrent(rec)) searching.value = false;
  }
}

function retryRemote() {
  const raw = q.value.trim();
  if (raw) runRemote(raw, searchGuard.begin(raw));
}

onUnmounted(() => { clearTimeout(timer); searchGuard.begin(''); });

function pick(item) {
  if (!item) return;
  if (item.kind !== 'page') skipReturnFocus = true;
  store.quickSearchOpen = false;
  if (item.kind === 'page') setView(item.view);
  else if (item.kind === 'friend') openUser(item.id);
  else if (item.kind === 'user') openUser({ userId: item.id, displayName: item.name });
  else if (item.kind === 'world') openWorld(item.id);
  else if (item.kind === 'group') openGroup(item.id);
}

function scrollActive() {
  nextTick(() => {
    const el = document.querySelector('.qs-item.is-active');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  });
}
function onKey(e) {
  const n = flat.value.length;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (n) { activeIdx.value = (activeIdx.value + 1) % n; scrollActive(); }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (n) { activeIdx.value = (activeIdx.value - 1 + n) % n; scrollActive(); }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    pick(flat.value[activeIdx.value]);
  }
}
</script>

<template>
  <Dialog
    v-model:visible="visible"
    header="快速搜索"
    class="qs-dialog"
    :style="{ width: 'min(600px, 92vw)' }"
    :dismissable-mask="true"
    @after-show="focusInput"
    @after-hide="returnFocus"
  >
    <div class="qs-body" @keydown="onKey">
      <UiSearchInput
        ref="inputRef"
        v-model="q"
        class="qs-search"
        placeholder="搜索页面 / 好友 / 玩家 / 世界 / 群组"
        aria-label="快速搜索"
        shortcut="ESC"
        :loading="searching"
        autofocus
      />

      <UiStatePanel
        v-if="remoteErr"
        state="error"
        compact
        title="远程搜索失败"
        :description="remoteErr"
        @retry="retryRemote"
      />

      <div class="qs-list" role="listbox" aria-label="搜索结果">
        <section v-for="s in sections" :key="s.key" class="qs-sec">
          <h3 class="qs-label">
            <i class="pi" :class="s.icon" aria-hidden="true"></i>
            <span>{{ s.label }}</span>
            <UiBadge size="xs">{{ s.items.length }}</UiBadge>
          </h3>
          <button
            v-for="it in s.items"
            :key="it.key"
            type="button"
            role="option"
            class="qs-item"
            :class="{ 'is-active': it.idx === activeIdx }"
            :aria-selected="it.idx === activeIdx"
            @mousemove="activeIdx = it.idx"
            @click="pick(it)"
          >
            <span v-if="it.kind === 'page'" class="qs-ico" aria-hidden="true"><i class="pi" :class="it.icon"></i></span>
            <UiAvatar
              v-else
              size="sm"
              :shape="it.kind === 'world' || it.kind === 'group' ? 'rounded' : 'circle'"
              :src="it.image"
              :name="it.name"
              :online="it.kind === 'friend' ? it.online : undefined"
            />
            <span class="qs-name" :title="it.name">{{ it.name || it.id }}</span>
            <span v-if="it.sub" class="qs-sub">{{ it.sub }}</span>
            <i v-if="it.idx === activeIdx" class="pi pi-arrow-right qs-go" aria-hidden="true"></i>
          </button>
        </section>

        <UiStatePanel
          v-if="noResults"
          compact
          icon="pi-search"
          title="没有匹配的结果"
          description="试试完整昵称，或确认拼写；也可以用 ID 直接搜索。"
        />
      </div>

      <p class="qs-hint" aria-hidden="true">
        <kbd>Up</kbd><kbd>Down</kbd> 选择 <kbd>Enter</kbd> 打开 <kbd>Esc</kbd> 关闭
      </p>
    </div>
  </Dialog>
</template>

<style scoped>
.qs-body { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.qs-list { display: flex; flex-direction: column; gap: 10px; max-height: min(56dvh, 460px); overflow-y: auto; min-width: 0; }
.qs-list > * { flex-shrink: 0; }
.qs-sec { display: flex; flex-direction: column; gap: 2px; }
.qs-label {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 4px;
  font-size: 11px;
  font-weight: 700;
  color: var(--text-dim);
  letter-spacing: 0.04em;
}
.qs-label .pi { font-size: 11px; }
.qs-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.1s ease, border-color 0.1s ease;
}
.qs-item.is-active {
  background: color-mix(in srgb, var(--accent) 12%, var(--surface-2));
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
}
.qs-ico {
  width: 32px;
  height: 32px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--accent);
  font-size: 14px;
}
.qs-name { flex: 1; min-width: 0; font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.qs-sub { flex: 0 1 auto; max-width: 40%; color: var(--text-dim); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.qs-go { color: var(--accent); font-size: 11px; flex: none; }
.qs-hint { margin: 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11px; color: var(--text-dim); }
.qs-hint kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border: 1px solid var(--border);
  border-radius: var(--r-xs);
  background: var(--surface-2);
  color: var(--text-2);
}
</style>
