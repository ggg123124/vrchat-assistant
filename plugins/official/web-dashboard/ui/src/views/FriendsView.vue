<script setup>
// FriendsView: friends clustered by world / room (same data source as RightBar via useFriendGroups).
import { computed, ref } from 'vue';
import { store, openUser, openInstance, openWorld, toggleWatch } from '../store.js';
import { post } from '../api.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import { trustColor, platformLabel, platformIcon, locLabelFull, parseTs } from '../utils.js';
import { useFriendGroups } from '../composables/useFriendGroups.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// Grouping / collapse / signature logic is shared with RightBar (offline group collapsed by default).
const {
  toggleGroup, isCollapsed, sameInstanceOf, sameWorldOf, groupByWorld,
  statusText, locText, avatarOf, groupIcon, nameFor, roomLabelOf,
} = useFriendGroups();

function onToggleGroup(key) {
  toggleGroup(key);
}

const sameInstance = computed(() => sameInstanceOf(store.onlineFriends));
const sameWorld = computed(() => sameWorldOf(store.onlineFriends));

const totalCount = computed(() => (store.friends || []).length);
const onlineCount = computed(() => (store.onlineFriends || []).length);

const tabOptions = computed(() => [
  { label: '全部', value: 'all' },
  { label: '同实例', value: 'same', count: sameInstance.value.length || undefined },
  { label: '同世界', value: 'sworld', count: sameWorld.value.length || undefined },
  { label: '收藏', value: 'fav' },
  { label: '关注', value: 'watch' },
]);

function matchesQuery(f, q) {
  if (!q) return true;
  const hay = [nameFor(f), f.displayName, f.memo, f.worldName, f.statusDescription, f.userId]
    .map((x) => String(x || '').toLowerCase());
  return hay.some((h) => h.includes(q));
}

const grouped = computed(() => {
  const q = (store.friendsSearch || '').trim().toLowerCase();
  const matchedSame = sameInstance.value.filter((f) => matchesQuery(f, q));
  const matchedSameWorld = sameWorld.value.filter((f) => matchesQuery(f, q));
  let list = (store.friends || []).filter((f) => matchesQuery(f, q));
  if (store.friendsTab === 'fav') list = list.filter((f) => store.favFriendIds && store.favFriendIds.has(f.userId));
  if (store.friendsTab === 'watch') list = list.filter((f) => store.watchlistIds.has(f.userId));
  if (store.friendsTab === 'same') return { same: matchedSame, sworld: [], groups: [], offline: [] };
  if (store.friendsTab === 'sworld') return { same: [], sworld: matchedSameWorld, groups: [], offline: [] };

  const si = new Set(sameInstance.value.map((f) => f.userId));
  const sw = new Set(sameWorld.value.map((f) => f.userId));
  const onlineList = list.filter((f) => f.isOnline && !si.has(f.userId) && !sw.has(f.userId));
  return {
    same: store.friendsTab === 'all' ? matchedSame : [],
    sworld: store.friendsTab === 'all' ? matchedSameWorld : [],
    groups: groupByWorld(onlineList),
    offline: list.filter((f) => !f.isOnline),
  };
});

// Flattened section model so one template renders every group kind.
const sections = computed(() => {
  const g = grouped.value;
  const out = [];
  const myLoc = (store.me && store.me.location) || '';
  if (g.same.length) {
    out.push({
      key: 'same', kind: 'same', title: '同实例好友', icon: 'pi-map-marker', tone: 'ok',
      list: g.same, roomLoc: myLoc, roomText: locLabelFull(myLoc), cover: '', worldId: '', showRoom: false,
    });
  }
  if (g.sworld && g.sworld.length) {
    out.push({
      key: 'sworld', kind: 'sworld', title: '同世界好友', icon: 'pi-compass', tone: 'info',
      list: g.sworld, roomLoc: '', roomText: '', cover: '', worldId: '', showRoom: true,
    });
  }
  g.groups.forEach((x, i) => {
    const key = 'w:' + (x.worldId || x.label);
    const icon = x.label === '私密实例' ? 'pi-lock' : (x.label === '网页端在线' ? 'pi-desktop' : 'pi-globe');
    out.push({
      key, uid: key + '#' + i, kind: 'world', title: x.label, icon, tone: 'neutral',
      list: x.list, roomLoc: x.locFrom || (x.list[0] && x.list[0].location) || '',
      roomText: x.mixedRooms ? '' : (x.loc || ''), cover: groupIcon(x),
      worldId: String(x.worldId || '').startsWith('wrld_') ? x.worldId : '',
      mixed: !!x.mixedRooms, roomCount: x.roomCount || 0, showRoom: !!x.mixedRooms,
    });
  });
  if (g.offline.length) {
    out.push({
      key: 'offline', kind: 'offline', title: '离线', icon: 'pi-moon', tone: 'neutral',
      list: g.offline, roomLoc: '', roomText: '', cover: '', worldId: '', showRoom: false,
    });
  }
  return out.map((s) => ({ uid: s.key, mixed: false, roomCount: 0, ...s }));
});

const hasAny = computed(() => sections.value.length > 0);

const emptyText = computed(() => {
  if (store.friendsSearch) return '无匹配好友，试试清空搜索或切换分组';
  if (store.friendsTab === 'fav') return '收藏名单为空，在好友资料弹窗点击收藏加入';
  if (store.friendsTab === 'watch') return '关注名单为空，在好友资料弹窗点击关注加入';
  return '当前分组没有好友，切换到「全部」查看';
});

function onlineSince(f) {
  if (!f.isOnline) return '';
  const t = f.lastOnline || f.lastSeen;
  if (!t) return '';
  const ms = Date.now() - parseTs(t).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.floor(ms / 60000);
  if (m < 1) return '刚上线';
  if (m < 60) return m + ' 分钟';
  const h = Math.floor(m / 60);
  return h + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '');
}

function offlineSince(f) {
  if (f.isOnline) return '';
  const t = f.lastOffline || f.lastSeen;
  if (!t) return '';
  const ms = Date.now() - parseTs(t).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  const h = Math.floor(ms / 3600000);
  if (h < 1) return Math.max(1, Math.floor(ms / 60000)) + ' 分钟前';
  if (h < 48) return h + ' 小时前';
  return Math.floor(h / 24) + ' 天前';
}

function durationOf(f) {
  return f.isOnline ? onlineSince(f) : offlineSince(f);
}

function trustTitle(f) {
  return nameFor(f) + (f.trustLevel ? '（信任等级: ' + f.trustLevel + '）' : '');
}

const busy = ref(new Set());
function setBusy(id, on) {
  const s = new Set(busy.value);
  if (on) s.add(id); else s.delete(id);
  busy.value = s;
}

const isFav = (f) => !!(store.favFriendIds && store.favFriendIds.has(f.userId));
const isWatched = (f) => store.watchlistIds.has(f.userId);

async function onToggleFav(f) {
  const id = 'fav:' + f.userId;
  if (!f.userId || busy.value.has(id)) return;
  setBusy(id, true);
  try {
    if (isFav(f)) {
      const ok = await confirm({ message: '确认取消收藏该好友？不可恢复。', header: '取消收藏', acceptLabel: '取消收藏' });
      if (!ok) return;
      const r = await post('/api/dashboard/favorite-remove', { type: 'friend', id: f.userId });
      if (r && r.ok) {
        store.favFriendIds = new Set([...store.favFriendIds].filter((x) => x !== f.userId));
        toast('已取消收藏好友', 'success');
      } else toast((r && r.error) || '取消失败', 'error');
    } else {
      const r = await post('/api/dashboard/favorite-add', { type: 'friend', id: f.userId });
      if (r && r.ok) {
        store.favFriendIds = new Set([...store.favFriendIds, f.userId]);
        toast('已收藏好友', 'success');
      } else toast((r && r.error) || '收藏失败', 'error');
    }
  } catch (e) {
    toast('收藏操作失败：' + String((e && e.message) || e), 'error');
  } finally {
    setBusy(id, false);
  }
}

async function onToggleWatch(f) {
  const id = 'watch:' + f.userId;
  if (!f.userId || busy.value.has(id)) return;
  setBusy(id, true);
  try {
    const msg = await toggleWatch(f.userId, nameFor(f));
    if (msg) toast(msg, msg.includes('失败') ? 'error' : 'success');
  } finally {
    setBusy(id, false);
  }
}
</script>

<template>
  <div class="ui-page friends-view" data-view-ready="friends">
    <UiPageHeader
      title="好友位置"
      icon="pi-users"
      :badge="`${onlineCount} 在线 / ${totalCount}`"
      subtitle="按所在世界与房间实时聚类好友在线状态"
    >
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiSegmented v-model="store.friendsTab" :options="tabOptions" aria-label="好友视图筛选" />
          <UiSearchInput
            v-model="store.friendsSearch"
            class="fv-search"
            placeholder="搜索好友名称、备注或世界…"
          />
        </div>
      </template>
    </UiPageHeader>

    <UiStatePanel
      v-if="!totalCount"
      state="empty"
      icon="pi-users"
      title="暂无好友数据"
      description="正在同步好友列表…"
    />

    <template v-else>
      <section v-for="s in sections" :key="s.uid" class="ui-card room-section" :class="`is-${s.kind}`">
        <header class="room-head" :class="{ 'is-collapsed': isCollapsed(s.key) }">
          <UiAvatar
            v-if="s.cover"
            :src="s.cover"
            :name="s.title"
            shape="rounded"
            size="md"
          />
          <span v-else class="room-icon" :class="`tone-${s.tone}`" aria-hidden="true">
            <i class="pi" :class="s.icon"></i>
          </span>

          <div class="room-titles">
            <div class="room-title-row">
              <span
                v-if="s.worldId"
                class="world-link room-title"
                :title="'打开世界: ' + s.title"
                v-clickable="() => openWorld(s.worldId)"
              >{{ s.title }}</span>
              <span v-else class="room-title">{{ s.title }}</span>

              <span
                v-if="s.roomText"
                class="room-chip t-num"
                title="查看房间信息"
                v-clickable="() => openInstance(s.roomLoc)"
              ><i class="pi pi-map-marker" aria-hidden="true"></i>{{ s.roomText }}</span>

              <UiBadge
                v-if="s.mixed"
                tone="warn"
                icon="pi-sitemap"
                title="该世界下有多个房间，成员分别在不同房间"
              >{{ s.roomCount }} 个房间</UiBadge>
            </div>
          </div>

          <UiBadge tone="accent" mono>{{ s.list.length }}</UiBadge>
          <button
            type="button"
            class="room-toggle"
            :aria-expanded="!isCollapsed(s.key)"
            :aria-label="(isCollapsed(s.key) ? '展开' : '折叠') + s.title"
            :title="isCollapsed(s.key) ? '展开' : '折叠'"
            @click="onToggleGroup(s.key)"
          >
            <i class="pi" :class="isCollapsed(s.key) ? 'pi-chevron-down' : 'pi-chevron-up'" aria-hidden="true"></i>
          </button>
        </header>

        <div v-if="!isCollapsed(s.key)" class="ui-grid-cards fr-grid">
          <article
            v-for="f in s.list"
            :key="f.userId"
            class="friend-card"
            v-clickable="() => openUser(f.userId)"
          >
            <UiAvatar
              :src="avatarOf(f)"
              :name="nameFor(f)"
              :status="f.isOnline ? f.status : ''"
              :online="f.isOnline"
            />
            <div class="fc-body">
              <b
                class="fc-name"
                :style="{ color: trustColor(f.trustLevel) }"
                :title="trustTitle(f)"
              >{{ nameFor(f) }}</b>
              <small v-if="f.memo" class="fc-memo" :title="'备注: ' + f.memo">{{ f.memo }}</small>

              <span
                v-if="s.kind === 'offline' && f.worldName"
                class="world-link fc-sub"
                :title="'打开世界: ' + f.worldName"
                v-clickable="() => openWorld(f.worldId)"
              ><i class="pi pi-globe" aria-hidden="true"></i>{{ f.worldName }}</span>
              <span
                v-else-if="s.showRoom && roomLabelOf(f)"
                class="room-chip fc-room"
                title="查看房间信息（同一世界下的不同房间会分别标注）"
                v-clickable="() => openInstance(f.location)"
              ><i class="pi pi-map-marker" aria-hidden="true"></i>{{ roomLabelOf(f) }}</span>

              <span class="fc-meta">
                <i
                  v-if="platformIcon(f.platform)"
                  class="pi fc-plat"
                  :class="platformIcon(f.platform)"
                  :title="platformLabel(f.platform)"
                ></i>
                <span class="fc-status">{{ statusText(f) }}</span>
                <span v-if="s.kind === 'sworld' && locText(f)" class="fc-status">{{ locText(f) }}</span>
                <span v-if="durationOf(f)" class="fc-dur t-num">{{ durationOf(f) }}</span>
              </span>
            </div>
            <div class="fc-actions">
              <button
                type="button"
                class="fc-icon-btn"
                :class="{ 'is-on': isFav(f) }"
                :aria-label="(isFav(f) ? '取消收藏 ' : '收藏 ') + nameFor(f)"
                :title="isFav(f) ? '取消收藏' : '收藏好友'"
                :aria-pressed="isFav(f)"
                :disabled="busy.has('fav:' + f.userId)"
                @click="onToggleFav(f)"
              >
                <i class="pi" :class="isFav(f) ? 'pi-star-fill' : 'pi-star'" aria-hidden="true"></i>
              </button>
              <button
                type="button"
                class="fc-icon-btn"
                :class="{ 'is-on': isWatched(f) }"
                :aria-label="(isWatched(f) ? '取消关注 ' : '关注 ') + nameFor(f)"
                :title="isWatched(f) ? '取消关注' : '加入关注'"
                :aria-pressed="isWatched(f)"
                :disabled="busy.has('watch:' + f.userId)"
                @click="onToggleWatch(f)"
              >
                <i class="pi" :class="isWatched(f) ? 'pi-eye' : 'pi-eye-slash'" aria-hidden="true"></i>
              </button>
            </div>
          </article>
        </div>
      </section>

      <UiStatePanel v-if="!hasAny" state="empty" icon="pi-filter-slash" :title="emptyText" />
    </template>
  </div>
</template>

<style scoped>
.fv-search { flex: 1 1 240px; max-width: 360px; margin-left: auto; min-width: 180px; }

.room-section { display: flex; flex-direction: column; gap: 12px; padding: 0; overflow: hidden; }
.room-section.is-same { border-color: color-mix(in srgb, var(--ok) 40%, var(--border)); }
.room-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  background: var(--surface-2);
  border-bottom: 1px solid var(--border-soft);
  min-width: 0;
}
.room-head.is-collapsed { border-bottom-color: transparent; }
.room-section > .fr-grid { padding: 0 14px 14px; }
.room-icon {
  width: 40px;
  height: 40px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-md);
  border: 1px solid var(--border);
  background: var(--surface-3);
  color: var(--text-2);
  font-size: 16px;
}
.room-icon.tone-ok { color: var(--ok); background: color-mix(in srgb, var(--ok) 12%, var(--surface-3)); }
.room-icon.tone-info { color: var(--info); background: color-mix(in srgb, var(--info) 12%, var(--surface-3)); }
.room-titles { flex: 1 1 auto; min-width: 0; }
.room-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.room-title { font-size: 13.5px; font-weight: 700; color: var(--text); overflow-wrap: anywhere; }
.room-title.world-link { color: var(--accent-2); }
.room-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 0 8px;
  height: 20px;
  font-size: 11px;
  color: var(--text-2);
  background: var(--surface-3);
  border: 1px solid var(--border);
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.room-chip:hover { border-color: var(--accent); color: var(--text); }
.room-chip .pi { font-size: 10px; }
.room-toggle {
  flex: none;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
  color: var(--text-2);
  cursor: pointer;
}
.room-toggle:hover { border-color: var(--accent); color: var(--text); }
.room-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.fr-grid { grid-template-columns: repeat(auto-fill, minmax(216px, 1fr)); gap: 8px; }
.friend-card {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 9px 10px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease;
}
.friend-card:hover { background: var(--surface-2); border-color: var(--accent); }
.friend-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.fc-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.fc-name { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fc-memo { font-size: 10.5px; color: var(--accent); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fc-sub { font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; display: inline-flex; }
.fc-room { align-self: flex-start; height: 18px; font-size: 10.5px; }
.fc-meta { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 11px; color: var(--text-dim); }
.fc-status { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fc-plat { flex: none; font-size: 10px; cursor: help; }
.fc-dur { flex: none; color: var(--text-2); }
.fc-actions { flex: none; display: flex; flex-direction: column; gap: 4px; }
.fc-icon-btn {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: var(--r-md);
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
  font-size: 12px;
}
.fc-icon-btn:hover { background: var(--surface-3); color: var(--text); }
.fc-icon-btn.is-on { color: var(--accent); }
.fc-icon-btn:disabled { opacity: 0.5; cursor: progress; }
.fc-icon-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

@media (max-width: 899px) {
  .room-head .room-chip,
  .fc-room { max-width: 100%; height: auto; min-height: 20px; padding: 2px 8px; white-space: normal; word-break: break-word; line-height: 1.3; }
  .fc-icon-btn { width: 32px; height: 32px; font-size: 13px; }
}

@media (max-width: 560px) {
  .fr-grid { grid-template-columns: 1fr; }
  .fv-search { max-width: none; flex-basis: 100%; margin-left: 0; }
}
</style>
