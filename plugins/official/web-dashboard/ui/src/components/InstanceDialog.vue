<script setup>
import { computed, ref, watch } from 'vue';
import { store, closeInstance, openWorld, openUser, copyText } from '../store.js';
import { get, imgUrl } from '../api.js';
import { parseLoc, instanceLabel, statusLabels } from '../utils.js';
import { createSeqGuard } from '../utils/seq-guard.js';
import UiButton from './ui/UiButton.vue';
import UiAvatar from './ui/UiAvatar.vue';
import UiBadge from './ui/UiBadge.vue';
import UiStatePanel from './ui/UiStatePanel.vue';
import UiFactList from './ui/UiFactList.vue';
import TrustBadge from './TrustBadge.vue';

// Modal visibility mirrors store.instanceModal; closing goes through closeInstance() so focus is restored.
const visible = computed({
  get: () => !!store.instanceModal,
  set: (v) => { if (!v) closeInstance(); },
});

const inst = computed(() => {
  const m = store.instanceModal;
  if (!m || !m.location) return null;
  const p = parseLoc(m.location);
  if (!p) return null;
  // Online friends at the same location.
  const members = (store.friends || []).filter((f) => f.isOnline && f.location === m.location);
  // World name and cover come from a friend at the same location, or from the current user.
  const sample = members[0] || (store.me && store.me.location === m.location ? store.me : null);
  return {
    location: m.location,
    worldId: p.worldId || '',
    worldName: (sample && sample.worldName) || '',
    worldImageUrl: (sample && sample.worldImageUrl) || '',
    accessType: p.type || '',
    typeLabel: instanceLabel(p.type),
    region: p.region ? p.region.toUpperCase() : '',
    instanceId: p.instanceId || '',
    members,
  };
});

// Badge tone per access type.
function accessTone(t) {
  if (t === 'public') return 'success';
  if (t === 'group') return 'accent';
  if (t === 'private' || t === 'invite+' || t === 'invite') return 'warn';
  if (t === 'hidden' || t === 'friends+' || t === 'friends') return 'info';
  return 'neutral';
}

// Instance detail: owner, capacity and the full occupant list.
const detail = ref(null);
const detailLoading = ref(false);
const detailErr = ref('');
const detailGuard = createSeqGuard();

const playerCount = computed(() => (detail.value && Array.isArray(detail.value.users) ? detail.value.users.length : (inst.value ? inst.value.members.length : 0)));
const capacity = computed(() => (detail.value && detail.value.capacity) || 0);
const capRatio = computed(() => (capacity.value > 0 ? Math.min(100, Math.round((playerCount.value / capacity.value) * 100)) : 0));
const capWarn = computed(() => capacity.value > 0 && capRatio.value >= 85);

// Occupants: the full instance detail when available, otherwise the online friends at this location.
const occupants = computed(() => {
  const nick = store.nicknameMap || {};
  if (detail.value && Array.isArray(detail.value.users) && detail.value.users.length) {
    return detail.value.users.map((u) => ({
      id: u.id,
      displayName: nick[u.id] || u.displayName || '?',
      avatarUrl: u.avatarUrl || '',
      trustLevel: u.trustLevel || '',
      sub: '',
    }));
  }
  if (inst.value && inst.value.members.length) {
    return inst.value.members.map((f) => ({
      id: f.userId,
      displayName: nick[f.userId] || f.displayName || '?',
      avatarUrl: f.userIcon || f.avatarUrl || '',
      trustLevel: f.trustLevel || '',
      sub: f.statusDescription || statusLabels[f.status] || '在线',
    }));
  }
  return [];
});

const roomFacts = computed(() => {
  const i = inst.value;
  if (!i) return [];
  const items = [];
  if (i.worldId) items.push({ label: '世界 ID', value: i.worldId, mono: true, copyable: true });
  items.push({ label: '房间 ID', value: i.instanceId || '—', mono: true, copyable: !!i.instanceId });
  if (i.region) items.push({ label: '区域', value: i.region });
  if (detail.value && detail.value.displayName && detail.value.displayName !== i.instanceId) {
    items.push({ label: '房间标题', value: String(detail.value.displayName) });
  }
  if (capacity.value) items.push({ label: '人数 / 容量', value: `${playerCount.value} / ${capacity.value}` });
  return items;
});

// Shareable VRChat launch link for this room (disabled for offline/private/traveling pseudo-locations).
const isNonLaunchable = computed(() => {
  const loc = String((inst.value && inst.value.location) || '').toLowerCase();
  return !loc || loc === 'private' || loc.startsWith('offline') || loc.startsWith('traveling');
});
const canOpenWorld = computed(() => !!(inst.value && inst.value.worldId && inst.value.worldId.startsWith('wrld_') && !isNonLaunchable.value));
const launchLink = computed(() => {
  const i = inst.value;
  if (!canOpenWorld.value || !i || !i.instanceId) return '';
  return `https://vrchat.com/home/launch?worldId=${encodeURIComponent(i.worldId)}&instanceId=${encodeURIComponent(i.instanceId)}`;
});

async function loadDetail(m) {
  detail.value = null;
  detailErr.value = '';
  if (!m || !m.location) {
    detailGuard.begin('');
    detailLoading.value = false;
    return;
  }
  const rec = detailGuard.begin(m.location);
  detailLoading.value = true;
  try {
    const d = await get(`/api/dashboard/instance?location=${encodeURIComponent(m.location)}`);
    if (!detailGuard.isCurrent(rec)) return;
    if (!d) throw new Error('接口无响应');
    if (d.error) throw new Error(String(d.error));
    detail.value = d;
  } catch (e) {
    if (!detailGuard.isCurrent(rec)) return;
    // Keep the friend-based fallback list and surface the reason instead of hiding it.
    detailErr.value = String((e && e.message) || e || '加载失败');
  } finally {
    if (detailGuard.isCurrent(rec)) detailLoading.value = false;
  }
}
watch(() => store.instanceModal, (m) => { loadDetail(m); });
</script>

<template>
  <Dialog v-model:visible="visible" header="房间信息" :style="{ width: 'min(480px, 92vw)' }" :dismissable-mask="true" :modal="true" :closeOnEscape="true">
    <div v-if="inst" class="inst">
      <!-- Hero: world cover, access and region badges, copy and open actions -->
      <div class="inst-hero">
        <div v-if="canOpenWorld" class="inst-world" v-clickable="() => openWorld(inst.worldId)">
          <img v-if="inst.worldImageUrl" :src="imgUrl(inst.worldImageUrl)" class="inst-img" :alt="(inst.worldName || '世界') + ' 封面'" loading="lazy" @error="(e) => { e.target.style.display = 'none'; }" />
          <div v-else class="inst-img inst-img-empty"><i class="pi pi-globe" aria-hidden="true"></i></div>
          <div class="inst-wtext">
            <!-- With a worldId but no resolved name, show the worldId itself rather than inventing a label. -->
            <strong class="inst-wname">{{ inst.worldName || inst.worldId || '未知世界' }}</strong>
            <small v-if="inst.worldName && inst.worldId !== inst.worldName" class="inst-wid t-mono">{{ inst.worldId }}</small>
          </div>
          <i class="pi pi-angle-right inst-go" aria-hidden="true"></i>
        </div>
        <div v-else class="inst-world inst-world--static">
          <img v-if="inst.worldImageUrl" :src="imgUrl(inst.worldImageUrl)" class="inst-img" :alt="(inst.worldName || '世界') + ' 封面'" loading="lazy" @error="(e) => { e.target.style.display = 'none'; }" />
          <div v-else class="inst-img inst-img-empty"><i class="pi pi-globe" aria-hidden="true"></i></div>
          <div class="inst-wtext">
            <strong class="inst-wname">{{ inst.worldName || inst.worldId || '未知世界' }}</strong>
          </div>
        </div>
        <div class="inst-meta">
          <UiBadge size="sm" :tone="accessTone(inst.accessType)">{{ inst.typeLabel || '房间' }}</UiBadge>
          <UiBadge v-if="inst.region" size="sm" mono>{{ inst.region }}</UiBadge>
          <UiBadge v-if="detail && detail.displayName && detail.displayName !== inst.instanceId" size="sm" tone="accent">{{ detail.displayName }}</UiBadge>
        </div>
        <div class="inst-actions">
          <UiButton variant="outline" icon="pi-copy" @click="copyText(inst.location, '房间位置已复制')">复制位置</UiButton>
          <UiButton v-if="launchLink" variant="outline" icon="pi-link" @click="copyText(launchLink, '房间链接已复制')">复制链接</UiButton>
          <UiButton v-if="canOpenWorld" variant="primary" icon="pi-external-link" @click="openWorld(inst.worldId)">打开世界</UiButton>
        </div>
      </div>

      <UiFactList :items="roomFacts" :columns="1" />

      <!-- Owner (instance detail) -->
      <div v-if="detail && detail.ownerId" class="inst-owner-row" :title="'打开房主：' + (detail.ownerName || detail.ownerId)" v-clickable="() => openUser(detail.ownerId)">
        <UiAvatar :src="detail.ownerAvatar || ''" :name="detail.ownerName || detail.ownerId" size="sm" />
        <div class="io-text">
          <strong>{{ detail.ownerName || detail.ownerId.slice(0, 8) + '…' }}</strong>
          <small>房主</small>
        </div>
      </div>

      <!-- Capacity bar and occupants (full instance detail, friends as fallback) -->
      <div class="inst-sec-row">
        <h4 class="inst-sec">本房间用户{{ playerCount ? '（' + playerCount + (capacity ? ' / ' + capacity : '') + '）' : '' }}</h4>
        <span v-if="capacity" class="inst-cap-pct t-mono">{{ capRatio }}%</span>
      </div>
      <div v-if="capacity" class="inst-cap-track" role="progressbar" aria-label="房间容量" aria-valuemin="0" :aria-valuemax="capacity" :aria-valuenow="playerCount" :title="`房间容量 ${playerCount} / ${capacity}`">
        <div class="inst-cap-fill" :class="{ 'cap-warn': capWarn }" :style="{ width: capRatio + '%' }"></div>
      </div>

      <UiStatePanel v-if="detailErr" state="error" compact title="房间详情加载失败" :description="detailErr + (occupants.length ? '。下方为本地在线好友。' : '')" @retry="loadDetail(store.instanceModal)" />
      <UiStatePanel v-if="detailLoading" state="loading" compact title="正在加载房间用户" />
      <div v-else-if="occupants.length" class="occ-grid">
        <div v-for="u in occupants" :key="u.id" class="occ" :title="u.displayName" v-clickable="() => openUser(u.id)">
          <UiAvatar :src="u.avatarUrl" :name="u.displayName" size="sm" />
          <div class="occ-text">
            <span class="occ-name">{{ u.displayName }}</span>
            <TrustBadge v-if="u.trustLevel" :level="u.trustLevel" />
            <small v-if="u.sub" class="occ-sub">{{ u.sub }}</small>
          </div>
        </div>
      </div>
      <UiStatePanel v-else-if="!detailErr" state="empty" compact icon="pi-users" title="暂无其他用户在此房间" />
    </div>
  </Dialog>
</template>

<style scoped>
.inst { display: flex; flex-direction: column; gap: 10px; }
.inst-hero {
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-md);
  padding: 10px;
}
.inst-world {
  display: flex;
  align-items: center;
  gap: 10px;
  border-radius: var(--r-sm);
  padding: 4px;
  cursor: pointer;
  transition: background 0.12s;
}
.inst-world:hover { background: var(--surface-3); }
.inst-world--static { cursor: default; }
.inst-world--static:hover { background: transparent; }
.inst-img { width: 52px; height: 52px; object-fit: cover; border-radius: var(--r-sm); flex: none; border: 1px solid var(--border); background: var(--surface-3); }
.inst-img-empty { display: flex; align-items: center; justify-content: center; color: var(--text-dim); font-size: 18px; }
.inst-wtext { min-width: 0; flex: 1; }
.inst-wname { display: block; font-size: 14px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.inst-wid { display: block; color: var(--text-dim); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
.inst-go { color: var(--text-dim); flex: none; }
.inst-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.inst-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }

.inst-owner-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  cursor: pointer;
  transition: border-color 0.12s;
}
.inst-owner-row:hover { border-color: var(--accent); }
.io-text { display: flex; flex-direction: column; line-height: 1.3; }
.io-text strong { font-size: 13px; color: var(--text); }
.io-text small { font-size: 11px; color: var(--text-dim); }

.inst-sec-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.inst-sec { margin: 0; font-size: 11px; font-weight: 700; color: var(--text-dim); letter-spacing: 0.4px; }
.inst-cap-pct { font-size: 11px; color: var(--text-dim); }
.inst-cap-track { height: 6px; border-radius: 999px; background: var(--surface-3); overflow: hidden; }
.inst-cap-fill { height: 100%; border-radius: 999px; background: var(--accent); transition: width 0.2s ease; }
.inst-cap-fill.cap-warn { background: var(--warn); }

.occ-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 6px;
  max-height: 280px;
  overflow-y: auto;
}
.occ {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border-soft);
  background: var(--surface-2);
  cursor: pointer;
  min-width: 0;
  transition: border-color 0.12s, background 0.12s;
}
.occ:hover { border-color: var(--accent); background: var(--surface-3); }
.occ-text { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; min-width: 0; flex: 1; }
.occ-name { max-width: 100%; font-size: 12px; font-weight: 600; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.occ-sub { max-width: 100%; color: var(--text-dim); font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
