<script setup>
import { computed, ref } from 'vue';
import { store, openUser, applyStatus, openInstance } from '../store.js';
import { trustColor, locLabel, locLabelFull, statusLabels, platformLabel, platformIcon } from '../utils.js';
import { toast } from '../toast.js';
import { useFriendGroups, statusColor, friendDotStyle } from '../composables/useFriendGroups.js';
import UiAvatar from './ui/UiAvatar.vue';
import UiBadge from './ui/UiBadge.vue';
import UiButton from './ui/UiButton.vue';
import UiSearchInput from './ui/UiSearchInput.vue';
import TrustBadge from './TrustBadge.vue';

const q = ref('');
const desc = ref('');
const statusPop = ref(null);

// Presence choices shown in the status popover.
const STATUS_CHOICES = [
  { v: 'active', l: '在线' },
  { v: 'join me', l: '欢迎加入' },
  { v: 'ask me', l: '忙碌' },
  { v: 'busy', l: '请勿打扰' },
];

// Grouping, collapse state, row labels and dot colors are shared with the friends view.
const {
  toggleGroup, isCollapsed, sameInstanceOf, sameWorldOf, groupByWorld,
  statusText, avatarOf, groupIcon, nameFor, roomLabelOf,
} = useFriendGroups();

const friends = computed(() => store.friends || []);
const qf = computed(() => {
  const query = q.value.trim().toLowerCase();
  return friends.value.filter((f) => !query
    || (f.displayName || '').toLowerCase().includes(query)
    || (store.nicknameMap[f.userId] || '').toLowerCase().includes(query)
    || (f.userId || '').includes(query));
});
const isFav = (f) => !!(store.favFriendIds && store.favFriendIds.has(f.userId));
const isWatched = (f) => !!(store.watchlistIds && store.watchlistIds.has(f.userId));

// Every online friend lands in exactly one section: favorites, watchlist, then the location groups.
const favOnline = computed(() => qf.value.filter((f) => f.isOnline && isFav(f)));
const watchOnline = computed(() => qf.value.filter((f) => f.isOnline && !isFav(f) && isWatched(f)));
const rest = computed(() => qf.value.filter((f) => f.isOnline && !isFav(f) && !isWatched(f)));
const offline = computed(() => qf.value.filter((f) => !f.isOnline));
const onlineTotal = computed(() => friends.value.filter((f) => f.isOnline).length);
const onlineShown = computed(() => favOnline.value.length + watchOnline.value.length + rest.value.length);

const sameInstance = computed(() => sameInstanceOf(rest.value));
const sameWorld = computed(() => sameWorldOf(rest.value));
const worldGroups = computed(() => groupByWorld(rest.value));

// My own presence text and room.
const myRoomLabel = computed(() => {
  const loc = (store.me && store.me.location) || '';
  return loc && loc !== 'offline' ? locLabelFull(loc) : '';
});
const meStatusText = computed(() => {
  const me = store.me;
  if (!me) return '';
  if (me.travelingToLocation) return '传送中';
  if ((me.location || '') === 'offline') return '离线';
  if (me.statusDescription) return me.statusDescription;
  return statusLabels[me.status] || '在线';
});
const meLocText = computed(() => {
  const me = store.me;
  if (!me) return '';
  const loc = me.location || '';
  if (loc === 'offline' || !loc || me.travelingToLocation) return '';
  return locLabel(loc) || '';
});

// One list of sections drives the template: every section shares the same row markup.
const sections = computed(() => {
  const out = [];
  const myLoc = (store.me && store.me.location) || '';
  if (sameInstance.value.length) {
    out.push({ key: 'same', icon: 'pi-map-marker', label: '同实例', accent: true, roomTag: myRoomLabel.value, roomLoc: myLoc, list: sameInstance.value });
  }
  if (sameWorld.value.length) {
    out.push({ key: 'sworld', icon: 'pi-compass', label: '同世界', hint: '同世界、不同实例的在线好友', list: sameWorld.value });
  }
  if (favOnline.value.length) {
    out.push({ key: 'fav', icon: 'pi-star', label: '收藏好友在线', list: favOnline.value });
  }
  if (watchOnline.value.length) {
    out.push({ key: 'watch', icon: 'pi-eye', label: '关注好友在线', list: watchOnline.value });
  }
  worldGroups.value.forEach((g, gi) => {
    out.push({
      key: 'w:' + (g.worldId || g.label) + '#' + gi,
      icon: g.worldId ? 'pi-globe' : 'pi-desktop',
      thumb: groupIcon(g),
      label: g.label,
      pending: !!g.nameUnavailable,
      roomTag: g.loc && !g.mixedRooms ? g.loc : '',
      roomLoc: g.locFrom || (g.list[0] && g.list[0].location) || '',
      mixed: g.mixedRooms ? g.roomCount : 0,
      list: g.list,
    });
  });
  return out;
});

// Recent co-play (store.coPlay is refreshed by load()); avatars and nicknames are backfilled from friends.
const coSecOpen = ref(true);
const coAll = ref(false);
const coShown = computed(() => { const l = store.coPlay || []; return coAll.value ? l : l.slice(0, 8); });
const friendMap = computed(() => { const m = new Map(); for (const f of friends.value) m.set(f.userId, f); return m; });
function coAvatar(c) {
  const f = friendMap.value.get(c.userId);
  return (f && (f.userIcon || f.avatarUrl)) || c.userIcon || c.avatarUrl || '';
}
function coName(c) { return store.nicknameMap[c.userId] || c.displayName || '?'; }

// Status switching: optimistic update, rolled back when the request fails.
const applyingStatus = ref(false);
const statusError = ref('');

function toggleStatusPop(e) {
  desc.value = (store.me && store.me.statusDescription) || '';
  statusError.value = '';
  if (statusPop.value) statusPop.value.toggle(e);
}

// text === undefined keeps the current description; an explicit string replaces it.
async function setMyStatus(target, text) {
  if (applyingStatus.value || !store.me) return;
  const nextDesc = text === undefined ? (store.me.statusDescription || '') : String(text).trim();
  const prevStatus = store.me.status;
  const prevDesc = store.me.statusDescription;
  store.me.status = target;
  store.me.statusDescription = nextDesc;
  applyingStatus.value = true;
  statusError.value = '';
  try {
    const msg = await applyStatus(target, nextDesc);
    const failed = typeof msg === 'object' && msg !== null
      ? !msg.ok
      : (!msg || /^(更新失败|状态更新失败|更新状态失败|安全模式|失败|HTTP\s)/.test(String(msg)));
    if (failed) throw new Error((typeof msg === 'object' && msg ? msg.message : msg) || '更新失败');
    toast(typeof msg === 'object' && msg ? msg.message : msg, 'success');
    if (statusPop.value) statusPop.value.hide();
  } catch (e) {
    store.me.status = prevStatus;
    store.me.statusDescription = prevDesc;
    const reason = e && e.message ? String(e.message) : '';
    statusError.value = reason && reason !== '更新失败' ? reason + '，已恢复原状态' : '状态更新失败，已恢复原状态';
    toast(statusError.value, 'error');
  } finally {
    applyingStatus.value = false;
  }
}
function saveDesc() {
  if (!store.me) return;
  setMyStatus(store.me.status || 'active', desc.value);
}

const trustTitle = (f) => nameFor(f) + (f.trustLevel ? '（信任等级：' + f.trustLevel + '）' : '');
</script>

<template>
  <div class="rb-inner">
    <div class="rb-head">
      <h2 class="rb-title">好友</h2>
      <UiBadge tone="accent" :title="'在线 ' + onlineTotal + ' / 共 ' + friends.length">{{ onlineTotal }} / {{ friends.length }}</UiBadge>
    </div>

    <div v-if="store.me" class="me-card">
      <div class="me-row">
        <div class="me-top" v-clickable="() => openUser(store.me.userId)">
          <UiAvatar size="md" :src="store.me.userIcon || store.me.avatarUrl" :name="store.me.displayName" :status="store.me.status" />
          <div class="me-text">
            <b class="me-name" :style="{ color: trustColor(store.me.trustLevel) }" :title="(store.me.displayName || store.me.userId) + (store.me.trustLevel ? '（信任等级：' + store.me.trustLevel + '）' : '')">{{ store.me.displayName || store.me.userId }}</b>
            <span class="me-sub">
              <i class="rf-dot" :style="{ background: statusColor(store.me.status) }" aria-hidden="true"></i>
              <span class="me-st">{{ meStatusText }}</span>
            </span>
          </div>
        </div>
        <UiButton variant="ghost" icon="pi-chevron-down" aria-label="切换我的状态" title="切换我的状态" :disabled="applyingStatus" @click="toggleStatusPop" />
      </div>
      <TrustBadge v-if="store.me.trustLevel" :level="store.me.trustLevel" />
      <button v-if="meLocText" type="button" class="me-loc" title="查看我所在房间" @click="openInstance(store.me.location)">
        <i class="pi pi-map-marker" aria-hidden="true"></i>
        <span>{{ meLocText }}</span>
      </button>
      <span v-if="statusError" class="mp-error" role="alert">{{ statusError }}</span>
    </div>

    <Popover ref="statusPop">
      <div class="sp-body">
        <div class="sp-choices" role="group" aria-label="在线状态">
          <button
            v-for="s in STATUS_CHOICES"
            :key="s.v"
            type="button"
            class="sp-choice"
            :class="{ 'is-current': store.me && store.me.status === s.v }"
            :aria-pressed="!!(store.me && store.me.status === s.v)"
            :disabled="applyingStatus"
            @click="setMyStatus(s.v)"
          >
            <i class="sp-dot" :style="{ background: statusColor(s.v) }" aria-hidden="true"></i>
            <span>{{ s.l }}</span>
            <i v-if="store.me && store.me.status === s.v" class="pi pi-check sp-check" aria-hidden="true"></i>
          </button>
        </div>
        <div class="sp-desc">
          <input
            v-model="desc"
            class="sp-input"
            placeholder="状态描述（可选）"
            aria-label="自定义状态描述"
            maxlength="32"
            @keydown.enter="saveDesc"
          />
          <UiButton variant="primary" icon="pi-check" :disabled="applyingStatus" aria-label="保存状态描述" title="保存状态描述" @click="saveDesc" />
        </div>
      </div>
    </Popover>

    <UiSearchInput v-model="q" class="rb-search" placeholder="搜索好友" aria-label="搜索好友" />

    <p v-if="!onlineShown" class="rb-empty">{{ q.trim() ? '没有匹配的在线好友' : '暂无在线好友' }}</p>

    <section v-for="s in sections" :key="s.key" class="wg" :class="{ accent: s.accent }">
      <div class="wg-head" :title="s.hint || '折叠 / 展开'" :aria-expanded="!isCollapsed(s.key)" v-clickable="() => toggleGroup(s.key)">
        <img v-if="s.thumb" :src="s.thumb" class="wg-thumb" alt="" loading="lazy" @error="(e) => { e.target.style.display = 'none'; }" />
        <i v-else class="pi wg-ico" :class="s.icon" aria-hidden="true"></i>
        <span class="wg-label" :title="s.pending ? s.label + '（世界名待补，服务会在后台回源；稍后刷新即可）' : s.label">{{ s.label }}</span>
        <i v-if="s.pending" class="pi pi-hourglass wg-pending" title="世界名待补：服务正在后台回源，稍后刷新即显示真名" aria-label="世界名待补"></i>
        <span v-if="s.roomTag" class="wg-loc" title="查看房间信息" v-clickable.stop="() => openInstance(s.roomLoc)">{{ s.roomTag }}</span>
        <span v-if="s.mixed" class="wg-mixed" title="该世界下有多个房间，成员分别在不同房间">（{{ s.mixed }} 房间）</span>
        <span class="wg-num">{{ s.list.length }}</span>
        <i class="pi wg-arrow" :class="isCollapsed(s.key) ? 'pi-chevron-down' : 'pi-chevron-up'" aria-hidden="true"></i>
      </div>
      <template v-if="!isCollapsed(s.key)">
        <div v-for="f in s.list" :key="f.userId" class="rb-friend" v-clickable="() => openUser(f.userId)">
          <UiAvatar size="sm" :src="avatarOf(f)" :name="f.displayName" />
          <div class="rf-text">
            <span class="rf-nameline">
              <b class="rf-name" :style="{ color: trustColor(f.trustLevel) }" :title="trustTitle(f)">{{ nameFor(f) }}</b>
              <i v-if="isWatched(f)" class="pi pi-eye rb-watch" title="关注名单" aria-label="关注名单"></i>
            </span>
            <span v-if="s.mixed && roomLabelOf(f)" class="rf-room" title="查看房间信息" v-clickable.stop="() => openInstance(f.location)">
              <i class="pi pi-map-marker" aria-hidden="true"></i> {{ roomLabelOf(f) }}
            </span>
            <span class="rf-sub">
              <i class="rf-dot" :style="friendDotStyle(f)" aria-hidden="true"></i>
              <span class="rf-st">{{ statusText(f) }}</span>
              <i v-if="platformIcon(f.platform)" class="pi rf-plat" :class="platformIcon(f.platform)" :title="platformLabel(f.platform)" aria-hidden="true"></i>
            </span>
          </div>
        </div>
      </template>
    </section>

    <section v-if="coShown.length" class="wg">
      <div class="wg-head" title="折叠 / 展开" :aria-expanded="coSecOpen" v-clickable="() => (coSecOpen = !coSecOpen)">
        <i class="pi pi-history wg-ico" aria-hidden="true"></i>
        <span class="wg-label">最近同玩</span>
        <span class="wg-num">{{ (store.coPlay || []).length }}</span>
        <i class="pi wg-arrow" :class="coSecOpen ? 'pi-chevron-up' : 'pi-chevron-down'" aria-hidden="true"></i>
      </div>
      <template v-if="coSecOpen">
        <div v-for="c in coShown" :key="c.userId" class="rb-friend" v-clickable="() => openUser(c)">
          <UiAvatar size="sm" :src="coAvatar(c)" :name="c.displayName" />
          <div class="rf-text">
            <b class="rf-name">{{ coName(c) }}</b>
            <span class="rf-sub co-sub">{{ c.matchCount }} 次<template v-if="c.daysCount > 1"> · {{ c.daysCount }} 天</template><template v-if="c.lastDay"> · 最近 {{ c.lastDay }}</template></span>
          </div>
        </div>
        <button v-if="(store.coPlay || []).length > 8" type="button" class="co-more" @click="coAll = !coAll">
          {{ coAll ? '收起' : '展开全部 ' + (store.coPlay || []).length + ' 人' }}
        </button>
      </template>
    </section>

    <section class="wg wg-offline">
      <div class="wg-head" title="折叠 / 展开" :aria-expanded="!isCollapsed('offline')" v-clickable="() => toggleGroup('offline')">
        <i class="pi pi-moon wg-ico" aria-hidden="true"></i>
        <span class="wg-label">离线</span>
        <span class="wg-num">{{ offline.length }}</span>
        <i class="pi wg-arrow" :class="isCollapsed('offline') ? 'pi-chevron-down' : 'pi-chevron-up'" aria-hidden="true"></i>
      </div>
      <template v-if="!isCollapsed('offline')">
        <p v-if="!offline.length" class="rb-empty">暂无离线好友</p>
        <div v-for="f in offline" :key="f.userId" class="rb-friend" v-clickable="() => openUser(f.userId)">
          <UiAvatar size="sm" :src="avatarOf(f)" :name="f.displayName" />
          <div class="rf-text">
            <span class="rf-nameline">
              <b class="rf-name" :style="{ color: trustColor(f.trustLevel) }" :title="trustTitle(f)">{{ nameFor(f) }}</b>
              <i v-if="isWatched(f)" class="pi pi-eye rb-watch" title="关注名单" aria-label="关注名单"></i>
            </span>
            <span v-if="f.worldName" class="rb-loc" :title="'最后所在世界：' + f.worldName">{{ f.worldName }}</span>
            <span class="rf-sub">
              <i class="rf-dot" :style="friendDotStyle(f)" aria-hidden="true"></i>
              <span class="rf-st">{{ statusText(f) }}</span>
              <i v-if="platformIcon(f.platform)" class="pi rf-plat" :class="platformIcon(f.platform)" :title="platformLabel(f.platform)" aria-hidden="true"></i>
            </span>
          </div>
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.rb-inner { display: flex; flex-direction: column; gap: 8px; height: 100%; min-height: 0; overflow-y: auto; padding: 0 10px 14px; }
.rb-inner > * { flex-shrink: 0; }
.rb-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 2px 0; }
.rb-title { margin: 0; font-size: 13px; font-weight: 700; color: var(--text); }

.me-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-2);
}
.me-row { display: flex; align-items: center; gap: 4px; width: 100%; min-width: 0; }
.me-top { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; cursor: pointer; border-radius: var(--r-sm); }
.me-top:hover .me-name { color: var(--accent); }
.me-text { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.me-name { display: block; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.me-sub { display: flex; align-items: center; gap: 5px; color: var(--text-dim); font-size: 11px; min-width: 0; }
.me-st { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.me-loc {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  min-height: 24px;
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text-2);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  transition: border-color 0.12s ease, color 0.12s ease;
}
.me-loc:hover { border-color: var(--accent); color: var(--accent); }
.me-loc span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mp-error { font-size: 11px; color: var(--danger); }

.sp-body { display: flex; flex-direction: column; gap: 10px; width: 220px; }
.sp-choices { display: flex; flex-direction: column; gap: 2px; }
.sp-choice {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.sp-choice:hover:not(:disabled) { background: var(--surface-3); }
.sp-choice.is-current { border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); background: color-mix(in srgb, var(--accent) 12%, transparent); font-weight: 600; }
.sp-choice:disabled { opacity: 0.6; cursor: not-allowed; }
.sp-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.sp-check { margin-left: auto; color: var(--accent); font-size: 11px; }
.sp-desc { display: flex; align-items: center; gap: 6px; }
.sp-input {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text);
  font: inherit;
  font-size: 12px;
  outline: none;
}
.sp-input:focus { border-color: var(--accent); }
.sp-input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.rb-empty { margin: 0; padding: 6px 4px; color: var(--text-dim); font-size: 11px; }

.wg { flex: 0 0 auto; border: 1px solid var(--border-soft); border-radius: var(--r-sm); overflow: hidden; transition: border-color 0.14s ease; }
.wg:hover { border-color: var(--border); }
.wg.accent { border-color: color-mix(in srgb, var(--accent) 55%, var(--border)); }
.wg-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 5px 8px;
  background: var(--surface-2);
  color: var(--text-dim);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
  transition: background 0.12s ease, color 0.12s ease;
}
.wg-head:hover { background: var(--surface-3); color: var(--text); }
.wg.accent .wg-head { background: color-mix(in srgb, var(--accent) 14%, var(--surface-2)); color: var(--text); }
.wg-ico { flex: none; font-size: 11px; }
.wg-thumb { width: 16px; height: 16px; flex: none; object-fit: cover; border-radius: var(--r-xs); }
.wg-label { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wg-loc {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 42%;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface-3);
  color: var(--text-dim);
  font-size: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wg-loc:hover { border-color: var(--accent); color: var(--accent); }
.wg-mixed { font-size: 10px; color: var(--text-dim); white-space: nowrap; }
.wg-num { flex: none; font-size: 10px; font-variant-numeric: tabular-nums; }
.wg-arrow { flex: none; font-size: 9px; opacity: 0.7; }
.wg-pending { flex: none; font-size: 10px; color: var(--warn); }

.rb-friend {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--r-xs);
  cursor: pointer;
  transition: background 0.1s ease;
}
.rb-friend:hover { background: var(--surface-3); }
.rf-text { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.rf-nameline { display: flex; align-items: center; gap: 4px; min-width: 0; }
.rf-name { display: block; min-width: 0; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rb-watch { flex: none; font-size: 10px; color: var(--accent-2); }
.rf-sub { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--text-dim); font-size: 10px; white-space: nowrap; overflow: hidden; }
.rf-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; display: inline-block; }
.rf-st { min-width: 0; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rf-plat { flex: none; font-size: 10px; color: var(--text-dim); cursor: help; }
.rf-room { display: block; font-size: 10px; color: var(--text-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
.rf-room:hover { color: var(--accent); }
.rb-loc { display: block; font-size: 10px; color: var(--text-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.co-sub { display: block; overflow: hidden; text-overflow: ellipsis; }
.co-more {
  display: block;
  width: 100%;
  padding: 6px 0;
  border: none;
  background: transparent;
  color: var(--accent);
  font: inherit;
  font-size: 11px;
  text-align: center;
  cursor: pointer;
}
.co-more:hover { text-decoration: underline; }

@media (max-width: 899px) {
  .wg-head { min-height: 38px; padding: 8px; }
  .wg-label { font-size: 12px; }
  .rb-friend { min-height: 44px; padding: 8px 9px; }
  .rf-name { font-size: 13px; }
  .rf-sub { font-size: 11px; }
}
</style>
