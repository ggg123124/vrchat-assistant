<script setup>
import { ref, computed, onMounted } from 'vue';
import { get } from '../api.js';
import { fmtMin } from '../utils.js';
import { store, load, setView, openUser, openWorld, openAvatar, openGroup, openInstance, syncRightGroups } from '../store.js';
import { toast } from '../toast.js';
import { cleanList } from '../utils/listShapes.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatCard from '../components/ui/UiStatCard.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent note: toolbox = quick jump launcher + shortcut grid + data sync + 7-day world overview.
const syncing = ref(false);
const refreshingAll = ref(false);
const jumpInput = ref('');
const topWorlds = ref(null);
const loadingWorlds = ref(false);
const loadErr = ref('');

const onlineFriendsCount = computed(() => (Array.isArray(store.onlineFriends) ? store.onlineFriends.length : 0));
const totalFriendsCount = computed(() => (Array.isArray(store.friends) ? store.friends.length : 0));

const QUICK_NAV = [
  { view: 'open', icon: 'pi-external-link', title: '直达打开', desc: '粘贴 ID、实例串或链接直达弹窗' },
  { view: 'search', icon: 'pi-search', title: '全站搜索', desc: '搜索玩家、世界、模型与群组' },
  { view: 'logs', icon: 'pi-history', title: '服务日志', desc: '排查连接状态与运行期日志' },
  { view: 'moderation', icon: 'pi-ban', title: '玩家管理', desc: '管理已屏蔽与已静音玩家列表' },
];

// Resolve a pasted ID / instance string / web link to an entity kind.
function resolveJump(raw) {
  const t = String(raw || '').trim();
  if (!t) return { kind: 'empty', id: '' };
  const launchWorld = t.match(/[?&]worldId=(wrld_[a-f0-9-]+)/i);
  const launchInst = t.match(/[?&]instanceId=([^&#\s]+)/i);
  if (launchWorld && launchInst) {
    let inst = launchInst[1];
    try { inst = decodeURIComponent(inst); } catch { /* keep raw instance id when percent-decoding fails */ }
    return { kind: 'instance', id: `${launchWorld[1]}:${inst}` };
  }
  const instMatch = t.match(/wrld_[a-f0-9-]+:[^\s&#]+/i);
  if (instMatch) return { kind: 'instance', id: instMatch[0] };
  const idMatch = t.match(/(usr|wrld|avtr|grp)_[a-f0-9-]+/i);
  if (idMatch) {
    const id = idMatch[0];
    if (id.startsWith('usr_')) return { kind: 'user', id };
    if (id.startsWith('wrld_')) return { kind: 'world', id };
    if (id.startsWith('avtr_')) return { kind: 'avatar', id };
    if (id.startsWith('grp_')) return { kind: 'group', id };
  }
  return { kind: 'unknown', id: '' };
}

function jump() {
  const t = jumpInput.value.trim();
  if (!t) {
    toast('请先粘贴 VRChat ID、实例串或链接', 'warn');
    return;
  }
  const res = resolveJump(t);
  if (res.kind === 'instance') openInstance(res.id);
  else if (res.kind === 'user') openUser(res.id);
  else if (res.kind === 'world') openWorld(res.id);
  else if (res.kind === 'avatar') openAvatar(res.id);
  else if (res.kind === 'group') openGroup(res.id);
  else {
    toast('未能直接识别，已转到链接与 ID 解析器', 'info');
    setView('open');
    return;
  }
  jumpInput.value = '';
}

async function syncNow() {
  if (syncing.value) return;
  syncing.value = true;
  try {
    const f = await get('/api/dashboard/friends?limit=1000');
    if (f && (f.error || f.ok === false)) throw new Error(f.error || '同步失败');
    if (f && Array.isArray(f.friends)) {
      const cleaned = cleanList(f.friends);
      store.friends = cleaned;
      syncRightGroups();
      toast(`已同步好友列表（${cleaned.length} 人）`, 'success');
    } else {
      throw new Error('响应格式异常');
    }
  } catch (e) {
    toast('同步失败：' + ((e && e.message) || e), 'error');
  } finally {
    syncing.value = false;
  }
}

async function refreshAll() {
  if (refreshingAll.value) return;
  refreshingAll.value = true;
  try {
    await Promise.all([load(true), loadTopWorlds()]);
    toast('已刷新面板数据', 'success');
  } catch (e) {
    toast('刷新失败：' + ((e && e.message) || e), 'error');
  } finally {
    refreshingAll.value = false;
  }
}

async function loadTopWorlds() {
  if (loadingWorlds.value) return;
  loadingWorlds.value = true;
  loadErr.value = '';
  try {
    const [wrRes, rwRes] = await Promise.allSettled([
      get('/api/dashboard/weekly-report?days=7'),
      get('/api/dashboard/recent-worlds?limit=30'),
    ]);
    const rwOk = rwRes.status === 'fulfilled' && rwRes.value && Array.isArray(rwRes.value.worlds);
    const wrOk = wrRes.status === 'fulfilled' && wrRes.value && !wrRes.value.error;
    if (!wrOk && !rwOk) {
      const reason = (wrRes.reason && wrRes.reason.message)
        || (wrRes.value && wrRes.value.error)
        || (rwRes.reason && rwRes.reason.message)
        || (rwRes.value && rwRes.value.error)
        || '接口请求失败';
      throw new Error(String(reason));
    }
    const thumbMap = new Map();
    const recentList = rwOk ? cleanList(rwRes.value.worlds) : [];
    for (const w of recentList) {
      if (w.worldId && w.imageUrl) thumbMap.set(w.worldId, w.imageUrl);
    }
    const wrList = wrOk ? cleanList(wrRes.value.topWorlds || []) : [];
    if (wrList.length) {
      topWorlds.value = wrList.slice(0, 8).map((w) => ({
        worldId: w.worldId,
        name: w.name || w.worldName || w.worldId,
        visits: w.visits || 0,
        minutes: w.minutes || 0,
        imageUrl: w.imageUrl || thumbMap.get(w.worldId) || '',
      }));
    } else {
      topWorlds.value = recentList
        .slice()
        .sort((a, b) => (b.minutes || 0) - (a.minutes || 0) || (b.visits || 0) - (a.visits || 0))
        .slice(0, 8)
        .map((w) => ({
          worldId: w.worldId,
          name: w.worldName || w.name || w.worldId,
          visits: w.visits || 0,
          minutes: w.minutes || 0,
          imageUrl: w.imageUrl || '',
        }));
    }
  } catch (e) {
    loadErr.value = String((e && e.message) || e);
  } finally {
    loadingWorlds.value = false;
  }
}

const totalVisits = computed(() => (topWorlds.value || []).reduce((s, w) => s + (w.visits || 0), 0));
const totalMinutes = computed(() => (topWorlds.value || []).reduce((s, w) => s + (w.minutes || 0), 0));

onMounted(loadTopWorlds);
</script>

<template>
  <div class="ui-page" data-view-ready="tools">
    <UiPageHeader
      title="工具箱"
      icon="pi-wrench"
      subtitle="常用巡检快捷入口、VRChat ID 直达跳转与近 7 日概览"
    >
      <template #actions>
        <UiBadge tone="neutral" mono>
          在线 {{ onlineFriendsCount }} / {{ totalFriendsCount }} · WS {{ store.wsStatus || '—' }} · SSE {{ store.sseStatus === 'connected' ? '已连接' : '重连中' }}
        </UiBadge>
      </template>
    </UiPageHeader>

    <section class="ui-card ui-section" aria-labelledby="tl-jump-title">
      <div class="ui-section-head">
        <h2 id="tl-jump-title" class="tl-title"><i class="pi pi-bolt" aria-hidden="true"></i> 快速跳转</h2>
        <span class="tl-sub">支持 usr_ / wrld_ / grp_ / avtr_ ID、房间实例串与 vrchat.com 链接</span>
      </div>
      <div class="tl-jump-row">
        <div class="tl-jump-input">
          <UiSearchInput
            v-model="jumpInput"
            size="md"
            icon="pi-link"
            placeholder="粘贴 usr_ / wrld_ / grp_ / avtr_ ID 或实例串直达详情…"
            aria-label="VRChat ID 或实例串"
            @submit="jump"
          />
        </div>
        <UiButton variant="primary" size="md" icon="pi-arrow-right" @click="jump">跳转</UiButton>
      </div>
    </section>

    <section class="ui-section" aria-labelledby="tl-nav-title">
      <div class="ui-section-head">
        <h2 id="tl-nav-title" class="tl-title"><i class="pi pi-th-large" aria-hidden="true"></i> 快捷入口与数据同步</h2>
        <div class="ui-toolbar-row">
          <UiButton icon="pi-sync" :loading="syncing" @click="syncNow">同步好友</UiButton>
          <UiButton icon="pi-refresh" :loading="refreshingAll" @click="refreshAll">刷新全部数据</UiButton>
        </div>
      </div>
      <div class="ui-grid-cards" role="navigation" aria-label="快捷工具入口">
        <div
          v-for="item in QUICK_NAV"
          :key="item.view"
          class="ui-card ui-card-interactive tl-nav"
          v-clickable="() => setView(item.view)"
        >
          <span class="tl-nav-ico"><i class="pi" :class="item.icon" aria-hidden="true"></i></span>
          <div class="tl-nav-body">
            <b class="tl-nav-title">{{ item.title }}</b>
            <small class="tl-nav-desc">{{ item.desc }}</small>
          </div>
          <i class="pi pi-angle-right tl-nav-arrow" aria-hidden="true"></i>
        </div>
      </div>
    </section>

    <section class="ui-section" aria-labelledby="tl-world-title">
      <div class="ui-section-head">
        <h2 id="tl-world-title" class="tl-title"><i class="pi pi-globe" aria-hidden="true"></i> 近 7 日世界到访</h2>
        <UiButton icon="pi-refresh" :loading="loadingWorlds" title="刷新近 7 日世界到访" @click="loadTopWorlds">刷新</UiButton>
      </div>

      <UiStatePanel v-if="loadingWorlds && topWorlds === null" state="loading" compact title="正在加载世界到访概览…" />
      <UiStatePanel
        v-else-if="loadErr && topWorlds === null"
        state="error"
        compact
        title="加载常去世界失败"
        :description="loadErr"
        @retry="loadTopWorlds"
      />
      <template v-else>
        <div v-if="loadErr" class="tl-warn" role="alert">
          <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
          <span>刷新失败，当前为上次加载的数据：{{ loadErr }}</span>
        </div>
        <UiStatePanel
          v-if="!topWorlds || !topWorlds.length"
          state="empty"
          compact
          icon="pi-map"
          title="本周暂无世界到访记录"
          description="在 VRChat 进入任意世界后会自动累计到此处。"
        />
        <template v-else>
          <div class="ui-grid-cards tl-stats">
            <UiStatCard label="常去世界数" :value="topWorlds.length" icon="pi-globe" />
            <UiStatCard label="累计到访" :value="totalVisits + ' 次'" icon="pi-sign-in" tone="info" />
            <UiStatCard label="累计时长" :value="fmtMin(totalMinutes) || '0 分钟'" icon="pi-clock" tone="success" />
          </div>
          <div class="tl-world-grid">
            <div
              v-for="(w, idx) in topWorlds"
              :key="w.worldId || idx"
              class="ui-card ui-card-interactive tl-world"
              v-clickable="() => w.worldId && openWorld(w.worldId)"
            >
              <div class="tl-thumb-wrap">
                <img
                  v-if="w.imageUrl"
                  :src="w.imageUrl"
                  :alt="w.name"
                  class="tl-thumb"
                  loading="lazy"
                  @error="(e) => { e.target.style.display = 'none'; }"
                />
                <div v-else class="tl-thumb tl-thumb-empty"><i class="pi pi-globe" aria-hidden="true"></i></div>
                <span class="tl-rank" :class="{ 'is-top': idx < 3 }">#{{ idx + 1 }}</span>
              </div>
              <div class="tl-wbody">
                <b class="tl-wname" :title="w.name">{{ w.name }}</b>
                <div class="tl-wpills">
                  <UiBadge tone="neutral" mono>{{ w.visits || 0 }} 次</UiBadge>
                  <UiBadge tone="neutral" mono>{{ fmtMin(w.minutes) || '0 分钟' }}</UiBadge>
                </div>
              </div>
            </div>
          </div>
        </template>
      </template>
    </section>
  </div>
</template>

<style scoped>
.tl-title { margin: 0; font-size: 14px; font-weight: 700; display: flex; align-items: center; gap: 6px; }
.tl-title .pi { color: var(--accent); }
.tl-sub { font-size: 11.5px; color: var(--text-dim); }
.tl-jump-row { display: flex; align-items: center; gap: 10px; }
.tl-jump-input { flex: 1; min-width: 0; }

.tl-nav {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  cursor: pointer;
}
.tl-nav-ico {
  width: 32px;
  height: 32px;
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--accent) 14%, var(--surface-2));
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  font-size: 14px;
}
.tl-nav-body { min-width: 0; flex: 1; }
.tl-nav-title { display: block; font-size: 13px; font-weight: 600; }
.tl-nav-desc { display: block; font-size: 11px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tl-nav-arrow { color: var(--text-dim); font-size: 12px; flex: none; transition: color 0.12s, transform 0.12s; }
.tl-nav:hover .tl-nav-arrow { color: var(--accent); transform: translateX(2px); }

.tl-warn {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 12%, var(--surface-2));
  border: 1px solid color-mix(in srgb, var(--warn) 30%, var(--border));
  border-radius: var(--r-sm);
}
.tl-stats { grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }
.tl-world-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 10px;
}
.tl-world { padding: 0; overflow: hidden; cursor: pointer; }
.tl-thumb-wrap { position: relative; aspect-ratio: 16 / 9; background: var(--surface-3); overflow: hidden; }
.tl-thumb { width: 100%; height: 100%; object-fit: cover; display: block; }
.tl-thumb-empty { display: flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 20px; }
.tl-rank {
  position: absolute;
  top: 6px;
  left: 6px;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--overlay-soft);
  color: var(--on-overlay);
}
.tl-rank.is-top { background: var(--accent-solid); color: var(--on-accent); }
.tl-wbody { padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.tl-wname {
  font-size: 12px;
  font-weight: 600;
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tl-wpills { display: flex; gap: 6px; flex-wrap: wrap; }
@media (max-width: 640px) {
  .tl-jump-row { flex-direction: column; align-items: stretch; }
}
</style>
