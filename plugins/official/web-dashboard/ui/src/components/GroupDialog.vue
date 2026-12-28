<script setup>
import { ref, computed, watch } from 'vue';
import { store, closeGroup, copyText, openWorld } from '../store.js';
import { get, imgUrl } from '../api.js';
import { date } from '../utils.js';
import { createSeqGuard } from '../utils/seq-guard.js';
import UiButton from './ui/UiButton.vue';
import UiSegmented from './ui/UiSegmented.vue';
import UiAvatar from './ui/UiAvatar.vue';
import UiBadge from './ui/UiBadge.vue';
import UiStatePanel from './ui/UiStatePanel.vue';
import UiFactList from './ui/UiFactList.vue';

// Modal visibility mirrors store.groupModal; closing goes through closeGroup() so focus is restored.
const visible = computed({
  get: () => !!store.groupModal,
  set: (v) => { if (!v) closeGroup(); },
});

const g = ref({});
const announcements = ref([]);
const posts = ref([]);
const hasPosts = computed(() => posts.value.length > 0);
const loading = ref(false);
// Persistent error state, so a failed request never looks like an empty group.
const loadErr = ref('');
const annErr = ref('');
const postsErr = ref('');
const tab = ref('ann');

const loadGuard = createSeqGuard();
watch(() => store.groupModal, (m) => {
  // Reset every field when the target changes so the previous group never lingers on screen.
  g.value = {};
  announcements.value = [];
  posts.value = [];
  loadErr.value = '';
  annErr.value = '';
  postsErr.value = '';
  tab.value = 'ann';
  if (m) loadGroup();
  else {
    loadGuard.begin('');
    loading.value = false;
  }
});

async function loadGroup() {
  const gid = typeof store.groupModal === 'string' ? store.groupModal : (store.groupModal && store.groupModal.groupId);
  if (!gid) return;
  // The sequence guard drops responses from a previously opened group.
  const rec = loadGuard.begin(gid);
  loading.value = true;
  loadErr.value = '';
  annErr.value = '';
  postsErr.value = '';
  try {
    // Each of the three requests lands on its own as soon as it returns, so a fast
    // announcements response is not held back by a slow group-info response.
    const fails = [];
    const land = async (url, assign, onErr) => {
      try {
        const v = await get(url);
        if (!loadGuard.isCurrent(rec)) return;   // switched to another group: discard this response
        // The backend can answer HTTP 200 with an error or message field; never write that into normal state.
        if (v && !v.error && !(v.message && /失败|error|timeout|超时/i.test(String(v.message)))) assign(v);
        else if (v && (v.error || v.message)) {
          const msg = String(v.error || v.message);
          fails.push(msg);
          if (onErr) onErr(msg);
        }
      } catch (e) {
        if (!loadGuard.isCurrent(rec)) return;
        const msg = String((e && e.message) || e);
        fails.push(msg);
        if (onErr) onErr(msg);
      }
    };
    await Promise.all([
      land(`/api/dashboard/group?groupId=${encodeURIComponent(gid)}`,
        (v) => { g.value = v; }),
      land(`/api/dashboard/group-announcements?groupId=${encodeURIComponent(gid)}`,
        (v) => { announcements.value = (v && v.announcements) || []; },
        (msg) => { annErr.value = msg; }),
      land(`/api/dashboard/group-posts?groupId=${encodeURIComponent(gid)}&n=30`,
        (v) => { posts.value = (v && v.posts) || []; },
        (msg) => { postsErr.value = msg; }),
    ]);
    if (!loadGuard.isCurrent(rec)) return;
    if ((!g.value || !g.value.groupId) && fails.length) {
      loadErr.value = fails[0];
    }
    // Default tab: announcements first, then posts, then rooms.
    tab.value = hasAnnouncements.value ? 'ann' : (hasPosts.value ? 'posts' : 'rooms');
  } catch (e) {
    if (!loadGuard.isCurrent(rec)) return;
    loadErr.value = String((e && e.message) || e || '加载失败');
  } finally {
    if (loadGuard.isCurrent(rec)) loading.value = false;
  }
}

// Current announcement (get_group_info includeAnnouncement).
const currentAnn = computed(() => (g.value.announcement && (g.value.announcement.text || g.value.announcement.title)) ? g.value.announcement : null);
// Past announcements, excluding the current one (same notification id).
const historyAnn = computed(() => announcements.value.filter((a) => !currentAnn.value || a.eventId !== currentAnn.value.id));
const hasAnnouncements = computed(() => !!currentAnn.value || historyAnn.value.length > 0);
const rooms = computed(() => (Array.isArray(g.value.instances) ? g.value.instances : []));
const hasRooms = computed(() => rooms.value.length > 0);

const tabOptions = computed(() => {
  const opts = [];
  if (hasAnnouncements.value) opts.push({ value: 'ann', label: '公告', icon: 'pi-megaphone' });
  if (hasPosts.value) opts.push({ value: 'posts', label: '帖子', icon: 'pi-comments', count: posts.value.length });
  if (hasRooms.value) opts.push({ value: 'rooms', label: '群组房间', icon: 'pi-map-marker', count: rooms.value.length });
  return opts;
});

function fileUrl(raw) {
  const s = String(raw || '');
  return s.startsWith('file_') ? `https://api.vrchat.cloud/api/1/file/${s}/1/file` : s;
}
// Banner: bannerId is a file_xxx id.
const bannerUrl = computed(() => fileUrl(g.value.bannerId || g.value.bannerUrl || ''));
const iconUrl = computed(() => {
  const m = store.groupModal;
  const modalIcon = (m && typeof m === 'object' && m.iconUrl) ? m.iconUrl : '';
  return fileUrl(g.value.iconUrl || modalIcon || '');
});

function openVrcPage() {
  if (!g.value || !g.value.groupId) return;
  window.open(`https://vrchat.com/home/group/${encodeURIComponent(g.value.groupId)}`, '_blank', 'noopener');
}

const joinLabels = { open: '开放', invite: '邀请制', closed: '关闭', request: '申请制' };
function joinLabel(s) { return joinLabels[s] || s || ''; }

const groupFacts = computed(() => {
  const x = g.value;
  const items = [
    { label: '成员数', value: x.memberCount != null ? Number(x.memberCount).toLocaleString() : '—' },
    { label: '加入方式', value: x.joinState ? joinLabel(x.joinState) : '—' },
  ];
  if (x.shortCode) items.push({ label: '短码', value: String(x.shortCode), mono: true, copyable: true });
  if (x.isVerified != null) items.push({ label: '认证状态', value: x.isVerified ? '已验证' : '未验证' });
  items.push({ label: '群组 ID', value: x.groupId || '—', mono: true, copyable: !!x.groupId });
  return items;
});

// Group rooms: instance type and region are parsed from the location, e.g. groupAccessType(plus) and region(eu).
function instInfo(inst) {
  const loc = inst.location || inst.instanceId || '';
  const am = loc.match(/groupAccessType\((\w+)\)/);
  const rm = loc.match(/region\((\w+)\)/);
  const accessLabels = { plus: '会员专属', public: '公开', members: '仅成员' };
  return {
    access: am ? am[1] : '',
    accessLabel: accessLabels[am ? am[1] : ''] || '',
    region: rm ? rm[1].toUpperCase() : '',
  };
}
function accessTone(access) {
  if (access === 'plus') return 'star';
  if (access === 'public') return 'success';
  if (access === 'members') return 'accent';
  return 'neutral';
}
</script>

<template>
  <Dialog v-model:visible="visible" :header="g.name || '群组'" :style="{ width: 'min(600px, 92vw)' }" :dismissable-mask="true" :modal="true" :maximizable="!store.isMobile" :closeOnEscape="true">
    <UiStatePanel v-if="loading" state="loading" compact title="正在加载群组信息" />
    <!-- The error branch precedes the unavailable branch so a failed request is never mistaken for an empty or dissolved group. -->
    <UiStatePanel
      v-else-if="loadErr"
      state="error"
      compact
      title="群组信息加载失败"
      :description="loadErr + '。这不代表该群组不存在，是请求失败了。'"
      @retry="loadGroup"
    />
    <UiStatePanel
      v-else-if="!g.groupId"
      state="empty"
      compact
      icon="pi-shield"
      title="群组信息不可用"
      description="VRChat 接口未返回该群组（可能已解散或无权访问）"
    />
    <div v-else class="gd">
      <div class="gd-hero">
        <div v-if="bannerUrl" class="gd-banner"><img :src="imgUrl(bannerUrl)" :alt="(g.name || '群组') + ' 横幅'" loading="lazy" @error="(e) => { e.target.style.display = 'none'; }" /></div>
        <div class="gd-header" :class="{ 'has-banner': !!bannerUrl }">
          <UiAvatar class="gd-icon" :src="iconUrl" :name="g.name || g.groupId" size="xl" shape="rounded" />
          <div class="gd-title">
            <h3>
              {{ g.name || g.groupId }}
              <UiBadge v-if="g.isVerified" tone="info" icon="pi-verified">已验证</UiBadge>
            </h3>
            <div v-if="g.shortCode" class="gd-code t-mono">#{{ g.shortCode }}</div>
          </div>
        </div>
      </div>

      <div v-if="(g.tags || []).length" class="gd-tags">
        <UiBadge v-for="t in g.tags" :key="t">{{ t }}</UiBadge>
      </div>

      <p v-if="g.description" class="gd-desc">{{ g.description }}</p>

      <UiFactList :items="groupFacts" :columns="2" />

      <UiStatePanel
        v-if="annErr || postsErr"
        state="error"
        compact
        title="部分群组内容加载失败"
        :description="[annErr ? '公告：' + annErr : '', postsErr ? '帖子：' + postsErr : ''].filter(Boolean).join('；')"
        @retry="loadGroup"
      />

      <!-- Tabs: announcements / posts / group rooms; a tab without content is hidden -->
      <UiSegmented v-if="tabOptions.length" v-model="tab" :options="tabOptions" aria-label="群组内容分区" />

      <section v-if="tab === 'ann' && hasAnnouncements" class="gd-pane">
        <div v-if="currentAnn" class="gd-card">
          <h4 class="gd-sec-label">当前公告</h4>
          <strong class="gd-card-title">{{ currentAnn.title }}</strong>
          <div class="gd-text">{{ currentAnn.text }}</div>
        </div>
        <div v-if="historyAnn.length" class="gd-list">
          <h4 class="gd-sec-label">历史公告（{{ historyAnn.length }}）</h4>
          <div v-for="a in historyAnn" :key="a.eventId" class="gd-card">
            <div class="gd-card-head">
              <strong class="gd-card-title">{{ a.title }}</strong>
              <span class="gd-date t-mono">{{ date(a.createdAt) }}</span>
            </div>
            <div class="gd-text">{{ a.text }}</div>
          </div>
        </div>
      </section>

      <!-- Posts: the group notification feed (title / text / image / time) -->
      <section v-else-if="tab === 'posts' && hasPosts" class="gd-pane">
        <div class="gd-list">
          <div v-for="p in posts" :key="p.id" class="gd-card">
            <div class="gd-card-head">
              <strong class="gd-card-title">{{ p.title || '（无标题）' }}</strong>
              <span class="gd-card-meta">
                <UiBadge v-if="p.visibility && p.visibility !== 'public'" tone="warn">{{ p.visibility === 'private' ? '私密' : p.visibility }}</UiBadge>
                <span class="gd-date t-mono">{{ date(p.createdAt) }}</span>
              </span>
            </div>
            <img v-if="p.imageUrl" :src="imgUrl(p.imageUrl)" class="gd-post-img" :alt="'帖子配图：' + (p.title || '无标题')" loading="lazy" @error="(e) => { e.target.style.display = 'none'; }" />
            <div class="gd-text">{{ p.text }}</div>
          </div>
        </div>
      </section>

      <!-- Rooms: live instances of this group -->
      <section v-else-if="tab === 'rooms' && hasRooms" class="gd-pane">
        <div class="gd-list">
          <div v-for="(inst, i) in rooms" :key="inst.instanceId || i" class="gd-inst-item" :title="inst.worldId ? '打开世界' : ''" v-clickable="() => (inst.worldId && openWorld(inst.worldId))">
            <img v-if="inst.worldImageUrl" :src="imgUrl(inst.worldImageUrl)" class="gd-inst-img" :alt="(inst.worldName || '群组房间') + ' 封面'" loading="lazy" @error="(e) => { e.target.style.display = 'none'; }" />
            <span v-else class="gd-inst-img gd-inst-img-empty"><i class="pi pi-globe" aria-hidden="true"></i></span>
            <div class="gd-inst-body">
              <strong class="gd-inst-name">{{ inst.worldName || '群组房间' }}</strong>
              <div class="gd-inst-meta">
                <span v-if="inst.memberCount != null"><i class="pi pi-users" aria-hidden="true"></i> {{ inst.memberCount }}/{{ inst.worldCapacity || '?' }}</span>
                <UiBadge v-if="instInfo(inst).region" mono>{{ instInfo(inst).region }}</UiBadge>
                <UiBadge v-if="instInfo(inst).accessLabel" :tone="accessTone(instInfo(inst).access)">{{ instInfo(inst).accessLabel }}</UiBadge>
                <span v-if="inst.worldAuthor" class="gd-inst-author">{{ inst.worldAuthor }}</span>
              </div>
            </div>
            <UiButton v-if="inst.instanceId" variant="ghost" size="xs" icon="pi-copy" title="复制实例 ID" @click.stop="copyText(inst.instanceId)" />
          </div>
        </div>
      </section>

      <div class="gd-actions">
        <UiButton variant="outline" icon="pi-copy" @click="copyText(g.groupId)">复制 ID</UiButton>
        <UiButton variant="primary" icon="pi-external-link" @click="openVrcPage">打开 VRChat 页</UiButton>
      </div>
    </div>
  </Dialog>
</template>

<style scoped>
.gd { display: flex; flex-direction: column; gap: 12px; }
.gd-hero { display: flex; flex-direction: column; }
.gd-banner {
  border-radius: var(--r-md);
  overflow: hidden;
  border: 1px solid var(--border);
  max-height: 160px;
  background: var(--surface-2);
}
.gd-banner img { width: 100%; height: 160px; object-fit: cover; display: block; }
.gd-header { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
.gd-header.has-banner { padding: 0 12px; }
.gd-header.has-banner .gd-icon { margin-top: -28px; position: relative; z-index: 1; }
.gd-icon { flex: none; border: 2px solid var(--surface); box-shadow: 0 4px 12px var(--shadow-soft); }
.gd-title { flex: 1; min-width: 0; padding-top: 8px; }
.gd-title h3 { margin: 0; font-size: 18px; color: var(--text); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.gd-code { font-size: 12px; margin-top: 2px; color: var(--text-dim); }
.gd-tags { display: flex; gap: 6px; flex-wrap: wrap; }
.gd-desc {
  margin: 0;
  color: var(--text-dim);
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  max-height: 140px;
  overflow-y: auto;
}

.gd-pane { display: flex; flex-direction: column; gap: 12px; }
.gd-list { display: flex; flex-direction: column; gap: 8px; }
.gd-sec-label { margin: 0 0 4px; font-size: 11px; font-weight: 700; color: var(--text-dim); letter-spacing: 0.4px; }
.gd-card {
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.gd-card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.gd-card-title { font-size: 13px; color: var(--text); }
.gd-card-meta { display: inline-flex; align-items: center; gap: 6px; flex: none; }
.gd-date { font-size: 11px; color: var(--text-dim); white-space: nowrap; }
.gd-text { color: var(--text); font-size: 12px; line-height: 1.7; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow-y: auto; }
.gd-post-img { max-width: 100%; border-radius: var(--r-xs); }

/* Group rooms */
.gd-inst-item {
  display: flex;
  align-items: center;
  gap: 10px;
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: var(--r-sm);
  padding: 8px 10px;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
}
.gd-inst-item:hover { border-color: var(--accent); background: var(--surface-3); }
.gd-inst-img {
  width: 42px;
  height: 42px;
  object-fit: cover;
  border-radius: var(--r-xs);
  border: 1px solid var(--border);
  flex: none;
}
.gd-inst-img-empty { display: inline-flex; align-items: center; justify-content: center; background: var(--surface-3); color: var(--text-dim); }
.gd-inst-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.gd-inst-name { color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.gd-inst-meta { display: flex; align-items: center; gap: 8px; color: var(--text-dim); font-size: 11px; flex-wrap: wrap; }
.gd-inst-meta .pi-users { font-size: 10px; }
.gd-inst-author { color: var(--text-dim); }
.gd-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; padding-top: 8px; border-top: 1px solid var(--border-soft); }
</style>
