<script setup>
// PlayersView: realtime snapshot of the current VRChat instance (server only exposes friends in the room).
import { ref, onMounted, onActivated, onDeactivated, onUnmounted, computed } from 'vue';
import { get } from '../api.js';
import { locLabelFull, platformLabel, platformIcon, statusLabels, reltime, dateTime, parseTs } from '../utils.js';
import { store, openUser, openWorld, openInstance, copyText } from '../store.js';
import { toast } from '../toast.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';
import TrustBadge from '../components/TrustBadge.vue';

const statusText = (s) => statusLabels[s] || '';

const data = ref(null);
const loading = ref(false);
// Load failure must stay distinct from "genuinely not in an instance".
const loadErr = ref('');
const q = ref('');
const scope = ref('all');

async function load() {
  if (loading.value) return;
  loading.value = true;
  loadErr.value = '';
  try {
    const r = await get('/api/dashboard/player-list');
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    data.value = r;
  } catch (e) {
    // Keep previous snapshot; only record the reason.
    loadErr.value = String((e && e.message) || e);
  } finally {
    loading.value = false;
  }
}

const inInstance = computed(() => !!(data.value && data.value.inInstance));
const players = computed(() => (data.value && Array.isArray(data.value.players) ? data.value.players : []));
const world = computed(() => (data.value && data.value.world) || {});

const friendIds = computed(() => new Set(((store && store.friends) || []).map((f) => f.userId)));
function isFriendPlayer(p) {
  if (p.isFriend !== undefined && p.isFriend !== null) return !!p.isFriend;
  // Server list is friends-only; fall back to "friend" when the roster is not loaded yet.
  return friendIds.value.size ? friendIds.value.has(p.userId) : true;
}

const friendCount = computed(() => players.value.filter(isFriendPlayer).length);
const guestCount = computed(() => players.value.length - friendCount.value);

const scopeOptions = computed(() => [
  { label: '全部', value: 'all', count: players.value.length },
  { label: '好友', value: 'friend', count: friendCount.value },
  { label: '访客', value: 'guest', count: guestCount.value },
]);

const filteredPlayers = computed(() => {
  const kw = q.value.trim().toLowerCase();
  return players.value.filter((p) => {
    if (scope.value === 'friend' && !isFriendPlayer(p)) return false;
    if (scope.value === 'guest' && isFriendPlayer(p)) return false;
    if (!kw) return true;
    const name = String(p.displayName || '').toLowerCase();
    const desc = String(p.statusDescription || '').toLowerCase();
    const uid = String(p.userId || '').toLowerCase();
    return name.includes(kw) || desc.includes(kw) || uid.includes(kw);
  });
});

const worldTitle = computed(() => world.value.name || world.value.worldId || '未知世界');

const platformText = computed(() => {
  const pl = data.value && data.value.instance && data.value.instance.platforms;
  if (Array.isArray(pl)) return pl.map((x) => platformLabel(x) || x).join(' / ');
  if (pl && typeof pl === 'object') {
    return Object.entries(pl).filter(([, n]) => n > 0).map(([k, n]) => `${platformLabel(k) || k} ${n}`).join(' / ');
  }
  return '';
});

const capacity = computed(() => (data.value && data.value.instance && data.value.instance.capacity) || 0);
const totalUsers = computed(() => (data.value && data.value.instance && data.value.instance.nUsers) || 0);

const occupancyText = computed(() => {
  const total = totalUsers.value || players.value.length;
  return `好友 ${friendCount.value} / 在房 ${total}${capacity.value ? ' / 容量 ' + capacity.value : ''}`;
});

function fmtDuration(from) {
  if (!from) return '';
  const ms = Date.now() - parseTs(from).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.floor(ms / 60000);
  if (m < 1) return '不足 1 分钟';
  if (m < 60) return m + ' 分钟';
  return Math.floor(m / 60) + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '');
}

const stayText = computed(() => {
  const t = data.value && (data.value.joinedAt || data.value.since);
  return fmtDuration(t);
});

function joinedOf(p) { return p.joinedAt || p.joinTime || p.since || ''; }

function roomLink() {
  const loc = (data.value && data.value.location) || '';
  const i = loc.indexOf(':');
  if (i < 0 || !loc.startsWith('wrld_')) return '';
  return 'https://vrchat.com/home/launch?worldId=' + encodeURIComponent(loc.slice(0, i))
    + '&instanceId=' + encodeURIComponent(loc.slice(i + 1));
}

function copyRoomLink() {
  const link = roomLink();
  if (!link) { toast('当前没有可复制的房间链接', 'warn'); return; }
  copyText(link, '房间链接已复制');
}

function copyPlayerLink(p) {
  const uid = p.userId;
  if (!String(uid).startsWith('usr_')) { toast('无用户 ID', 'warn'); return; }
  copyText('https://vrchat.com/home/user/' + uid, '玩家链接已复制');
}

// 30 second auto refresh (paused while deactivated in KeepAlive, cleared on unmount).
let timer = null;
let deactivated = false;
function startTimer() {
  if (timer) return;
  timer = setInterval(load, 30000);
}
function stopTimer() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
onMounted(() => {
  load();
  startTimer();
});
onActivated(() => {
  startTimer();
  if (deactivated) {
    deactivated = false;
    load();
  }
});
onDeactivated(() => {
  deactivated = true;
  stopTimer();
});
onUnmounted(stopTimer);
</script>

<template>
  <div class="ui-page players-view" data-view-ready="players">
    <UiPageHeader
      title="当前房间玩家"
      icon="pi-compass"
      :badge="inInstance ? players.length : null"
      subtitle="当前所在 VRChat 实例的实时同房玩家快照"
      :loading="loading"
    >
      <template #actions>
        <UiButton icon="pi-link" :disabled="!inInstance" @click="copyRoomLink">复制房间链接</UiButton>
        <UiButton
          icon="pi-info-circle"
          :disabled="!inInstance"
          @click="openInstance(data.location)"
        >房间详情</UiButton>
        <UiButton icon="pi-refresh" :loading="loading" @click="load">刷新</UiButton>
      </template>
      <template v-if="inInstance" #toolbar>
        <div class="ui-toolbar-row">
          <UiSearchInput
            v-model="q"
            class="pl-search"
            placeholder="按昵称、状态或 ID 筛选同房玩家…"
          />
          <UiChipGroup v-model="scope" :options="scopeOptions" aria-label="玩家范围" />
        </div>
      </template>
    </UiPageHeader>

    <UiStatePanel
      v-if="loadErr"
      state="error"
      title="加载房间玩家失败"
      :description="loadErr"
      @retry="load"
    >
      <p class="pl-err-note">这不代表你不在实例中，是请求本身失败了。{{ data ? '下方仍显示上一次的快照。' : '' }}</p>
    </UiStatePanel>

    <UiStatePanel v-if="data === null && !loadErr" state="loading" title="正在读取房间玩家..." />

    <template v-if="inInstance">
      <section class="ui-card pl-hero">
        <div
          class="pl-hero-main"
          :title="world.worldId ? '打开世界资料' : ''"
          v-clickable="() => world.worldId && openWorld(world.worldId)"
        >
          <img
            v-if="world.imageUrl"
            class="pl-cover"
            :src="world.imageUrl"
            :alt="world.name || '世界封面'"
            loading="lazy"
          />
          <div v-else class="pl-cover pl-cover-empty" aria-hidden="true">
            <i class="pi pi-globe"></i>
          </div>
          <div class="pl-winfo">
            <div class="pl-wtop">
              <b class="world-link pl-wname" :title="worldTitle">{{ worldTitle }}</b>
              <UiBadge tone="accent" icon="pi-users" mono>{{ occupancyText }}</UiBadge>
            </div>
            <div class="pl-wsub">
              <span class="t-mono">{{ locLabelFull(data.location) }}</span>
              <span v-if="platformText">平台 {{ platformText }}</span>
              <span v-if="stayText" class="t-num">已停留 {{ stayText }}</span>
            </div>
          </div>
        </div>
      </section>

      <div v-if="filteredPlayers.length" class="ui-grid-cards pl-grid">
        <article
          v-for="p in filteredPlayers"
          :key="p.userId"
          class="ui-card-interactive pl-card"
          v-clickable="() => openUser(p)"
        >
          <UiAvatar
            :src="p.userIcon || p.avatarUrl || ''"
            :name="p.displayName || '?'"
            :status="p.status"
          />
          <div class="pl-info">
            <div class="pl-name-row">
              <b class="clickable-name pl-name" :title="p.displayName">{{ p.displayName }}</b>
              <TrustBadge :level="p.trustLevel" />
            </div>
            <small class="pl-sub" :title="p.statusDescription || statusText(p.status) || p.userId">
              {{ p.statusDescription || statusText(p.status) || p.userId }}
            </small>
            <small v-if="joinedOf(p)" class="pl-join t-num" :title="dateTime(joinedOf(p))">
              加入 {{ reltime(joinedOf(p)) }} · {{ fmtDuration(joinedOf(p)) }}
            </small>
          </div>
          <span class="pl-platform" :title="platformLabel(p.platform)">
            <i v-if="platformIcon(p.platform)" class="pi" :class="platformIcon(p.platform)" aria-hidden="true"></i>
            <template v-else>{{ platformLabel(p.platform) }}</template>
          </span>
          <button
            v-if="String(p.userId || '').startsWith('usr_')"
            type="button"
            class="pl-copy"
            :aria-label="'复制玩家链接 ' + (p.displayName || '')"
            title="复制玩家链接"
            @click="copyPlayerLink(p)"
          >
            <i class="pi pi-link" aria-hidden="true"></i>
          </button>
        </article>
      </div>

      <UiStatePanel
        v-else-if="!players.length"
        state="empty"
        icon="pi-users"
        title="同房暂无好友"
        description="非好友玩家 API 不暴露，仅能显示同房在线好友。"
      />
      <UiStatePanel
        v-else
        state="empty"
        icon="pi-filter-slash"
        :title="q ? `没有匹配「${q}」的同房玩家` : '当前范围内没有玩家'"
        description="请尝试更换关键词或切换范围。"
      >
        <template #actions>
          <UiButton icon="pi-filter-slash" @click="q = ''; scope = 'all'">清除筛选</UiButton>
        </template>
      </UiStatePanel>
    </template>

    <UiStatePanel
      v-else-if="data && !loadErr"
      state="empty"
      icon="pi-home"
      title="当前不在任何 VRChat 实例中"
      description="进入 VRChat 世界后即可在此查看同房玩家。"
    />
  </div>
</template>

<style scoped>
.pl-search { flex: 1 1 240px; max-width: 420px; }
.pl-err-note { margin: 0; font-size: 12px; color: var(--text-dim); }

.pl-hero { background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 8%, var(--surface)), var(--surface)); }
.pl-hero-main { display: flex; align-items: center; gap: 14px; min-width: 0; cursor: pointer; flex-wrap: wrap; }
.pl-hero-main:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-md); }
.pl-cover {
  width: 120px;
  height: 68px;
  object-fit: cover;
  border-radius: var(--r-md);
  flex: none;
  background: var(--surface-3);
  border: 1px solid var(--border-soft);
}
.pl-cover-empty { display: flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 22px; }
.pl-winfo { min-width: 0; flex: 1 1 260px; display: flex; flex-direction: column; gap: 6px; }
.pl-wtop { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.pl-wname { font-size: 16px; overflow-wrap: anywhere; }
.pl-wsub { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--text-dim); }

.pl-grid { grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr)); gap: 10px; }
.pl-card { display: flex; align-items: center; gap: 10px; padding: 10px 12px; min-width: 0; }
.pl-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pl-info { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; overflow: hidden; }
.pl-name-row { display: flex; align-items: center; gap: 4px 6px; min-width: 0; flex-wrap: wrap; }
.pl-name { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; max-width: 100%; }
.pl-sub, .pl-join { font-size: 11px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
.pl-platform {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex: none;
  min-height: 22px;
  padding: 2px 7px;
  font-size: 11px;
  color: var(--text-dim);
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: 999px;
}
.pl-copy {
  flex: none;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
}
.pl-copy:hover { background: var(--surface-3); color: var(--text); }
.pl-copy:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

@media (max-width: 560px) {
  .pl-grid { grid-template-columns: 1fr; }
  .pl-cover { width: 96px; height: 56px; }
}
</style>
