<script setup>
import { ref, onMounted, computed } from 'vue';
import { get, post } from '../api.js';
import { trustColor, statusLabels } from '../utils.js';
import { openUser } from '../store.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent note: moderation list (VRCX-style). Removal is keyed by userId + type
// (VRChat has no delete-by-moderationId endpoint; PUT /auth/user/unplayermoderate).
// Backend returns { blocked: null, muted: null } when the VRChat endpoint fails, which
// must stay distinct from a genuinely empty array.
const tab = ref('all');
const q = ref('');
const blocked = ref([]);
const muted = ref([]);
const blockedFailed = ref(false);
const mutedFailed = ref(false);
const loaded = ref(false);
const loading = ref(false);
const acting = ref('');
const loadErr = ref('');

const merged = computed(() => {
  const out = [];
  if (tab.value !== 'muted') for (const x of blocked.value) out.push({ ...x, type: 'block' });
  if (tab.value !== 'blocked') for (const x of muted.value) out.push({ ...x, type: 'mute' });
  return out;
});

const filtered = computed(() => {
  const kw = q.value.trim().toLowerCase();
  if (!kw) return merged.value;
  return merged.value.filter((x) =>
    String(x.displayName || '').toLowerCase().includes(kw) ||
    String(x.userId || '').toLowerCase().includes(kw)
  );
});

const tabOptions = computed(() => [
  { value: 'all', label: '全部', count: blocked.value.length + muted.value.length },
  { value: 'blocked', label: '已屏蔽', count: blocked.value.length },
  { value: 'muted', label: '已静音', count: muted.value.length },
]);

// Failed branch relevant to the current tab (null from backend, not an empty list).
const branchFailed = computed(() => {
  if (tab.value === 'blocked') return blockedFailed.value;
  if (tab.value === 'muted') return mutedFailed.value;
  return blockedFailed.value || mutedFailed.value;
});
const failedLabel = computed(() => {
  if (tab.value === 'blocked') return '屏蔽';
  if (tab.value === 'muted') return '静音';
  if (blockedFailed.value && mutedFailed.value) return '屏蔽与静音';
  return blockedFailed.value ? '屏蔽' : '静音';
});

function kindOf(type) {
  return type === 'block' ? '屏蔽' : '静音';
}

async function load() {
  if (loading.value) return;
  loading.value = true;
  loadErr.value = '';
  try {
    const r = await get('/api/dashboard/moderation');
    if (r && r.error) throw new Error(String(r.error));
    const bNull = !r || r.blocked === null || r.blocked === undefined;
    const mNull = !r || r.muted === null || r.muted === undefined;
    blockedFailed.value = bNull;
    mutedFailed.value = mNull;
    if (bNull && mNull) {
      loadErr.value = 'VRChat 屏蔽/静音接口暂不可用（后端返回空）';
      return;
    }
    if (!bNull) blocked.value = Array.isArray(r.blocked) ? r.blocked : [];
    if (!mNull) muted.value = Array.isArray(r.muted) ? r.muted : [];
    loaded.value = true;
  } catch (e) {
    loadErr.value = String((e && e.message) || e);
    toast('加载屏蔽列表失败：' + ((e && e.message) || e), 'error');
  } finally {
    loading.value = false;
  }
}

async function remove(x) {
  const type = x.type;
  const kind = kindOf(type);
  if (!await confirm({ message: `确认解除对「${x.displayName || x.userId}」的${kind}？解除后需在 VRChat 里重新操作才能恢复。`, header: '解除屏蔽', acceptLabel: '解除' })) return;
  const key = x.userId + ':' + type;
  if (acting.value === key) return;
  acting.value = key;
  try {
    const r = await post('/api/dashboard/moderation/delete', { userId: x.userId, type });
    if (r && r.ok) {
      toast(`已解除${kind}`, 'success');
      const arr = type === 'block' ? blocked : muted;
      arr.value = arr.value.filter((i) => i.userId !== x.userId);
    } else {
      toast((r && r.error) || '解除失败', 'error');
    }
  } catch (e) {
    toast('解除失败：' + ((e && e.message) || e), 'error');
  } finally {
    acting.value = '';
  }
}

function nameStyle(x) {
  const c = trustColor(x.trustLevel);
  return c ? { color: c } : {};
}

function subLine(x) {
  const st = statusLabels[x.status] || x.status;
  return st ? `${x.userId} · ${st}` : x.userId;
}

onMounted(load);
</script>

<template>
  <div class="ui-page" data-view-ready="moderation">
    <UiPageHeader
      title="玩家管理"
      icon="pi-ban"
      :badge="filtered.length"
      :loading="loading"
      subtitle="查看与解除 VRChat 账号已屏蔽（Block）或已静音（Mute）的玩家记录"
    >
      <template #actions>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" @click="load">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiSegmented v-model="tab" :options="tabOptions" aria-label="列表筛选" />
          <UiSearchInput v-model="q" class="md-search" placeholder="按玩家名或 usr_ ID 筛选…" aria-label="筛选屏蔽记录" />
        </div>
      </template>
    </UiPageHeader>

    <UiStatePanel v-if="loading && !loaded && !loadErr" state="loading" title="正在加载玩家管理记录…" />
    <UiStatePanel v-else-if="loadErr && !loaded" state="error" :description="loadErr" @retry="load" />
    <template v-else>
      <div v-if="loadErr" class="md-warn" role="alert">
        <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
        <span>刷新失败，当前显示的是上次加载的数据：{{ loadErr }}</span>
        <UiButton size="xs" variant="ghost" icon="pi-refresh" :loading="loading" @click="load">重试</UiButton>
      </div>
      <div v-else-if="branchFailed" class="md-warn" role="alert">
        <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
        <span>VRChat {{ failedLabel }}接口暂不可用，该部分未能加载（并非没有记录）。</span>
        <UiButton size="xs" variant="ghost" icon="pi-refresh" :loading="loading" @click="load">重试</UiButton>
      </div>

      <UiStatePanel
        v-if="!merged.length && !branchFailed"
        state="empty"
        title="暂无记录"
        description="在 VRChat 中屏蔽或静音玩家后，会显示在这里。"
      />
      <UiStatePanel
        v-else-if="!merged.length && branchFailed"
        state="error"
        :title="`${failedLabel}列表加载失败`"
        description="上游接口未返回数据，请稍后重试。"
        @retry="load"
      />
      <UiStatePanel v-else-if="!filtered.length" state="empty" :title="`没有匹配「${q}」的记录`" description="请尝试更换关键词或清除筛选。">
        <template #actions>
          <UiButton icon="pi-filter-slash" @click="q = ''">清除筛选</UiButton>
        </template>
      </UiStatePanel>

      <div v-else class="ui-grid-cards">
        <div
          v-for="x in filtered"
          :key="x.userId + ':' + x.type"
          class="ui-card ui-card-interactive md-card"
          v-clickable="() => openUser(x.userId)"
        >
          <div class="md-top">
            <UiAvatar :src="x.avatarImageUrl" :name="x.displayName || x.userId" :status="x.status" />
            <div class="md-info">
              <b class="md-name" :style="nameStyle(x)" :title="x.displayName || x.userId">{{ x.displayName || x.userId }}</b>
              <small class="md-sub t-mono" :title="subLine(x)">{{ subLine(x) }}</small>
            </div>
          </div>
          <div class="md-foot">
            <UiBadge :tone="x.type === 'block' ? 'danger' : 'warn'" :icon="x.type === 'block' ? 'pi-ban' : 'pi-volume-off'">
              {{ x.type === 'block' ? '已屏蔽' : '已静音' }}
            </UiBadge>
            <UiButton
              variant="danger"
              size="xs"
              :loading="acting === x.userId + ':' + x.type"
              @click.stop="remove(x)"
            >解除</UiButton>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.md-search {
  flex: 1 1 200px;
  max-width: 320px;
  margin-left: auto;
}
.md-warn {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-radius: var(--r-md);
  font-size: 12.5px;
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 12%, var(--surface-2));
  border: 1px solid color-mix(in srgb, var(--warn) 30%, var(--border));
}
.md-warn span { flex: 1; min-width: 160px; }
.md-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
}
.md-top {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.md-info { min-width: 0; flex: 1; }
.md-name {
  display: block;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.md-sub {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.md-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-soft);
}
@media (max-width: 899px) {
  .md-search {
    max-width: none;
    flex-basis: 100%;
    margin-left: 0;
  }
}
</style>
