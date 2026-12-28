<script setup>
import { ref, onMounted, computed } from 'vue';
import { get } from '../api.js';
import { openGroup, copyText } from '../store.js';
import { toast } from '../toast.js';
import { cleanList } from '../utils/listShapes.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent: 我的群组（get_user_groups；详情由 GroupDialog 走 /group 接口带缓存）。
const data = ref(null);
const loading = ref(false);
// 加载错误：失败不再写成「确实没有群组」
const loadErr = ref('');
const q = ref('');

// 最新公告懒加载（每个群组一次本地查询，秒回）
const annMap = ref({});
const annLoading = ref(new Set());
const gidOf = (g) => g.groupId || g.name;
async function loadAnn(g) {
  const gid = gidOf(g);
  if (annLoading.value.has(gid) || annMap.value[gid] !== undefined) return;
  annLoading.value.add(gid);
  try {
    const r = await get('/api/dashboard/group-announcements?groupId=' + encodeURIComponent(gid) + '&limit=1');
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    annMap.value = { ...annMap.value, [gid]: (r && r.announcements && r.announcements[0]) || null };
  } catch (e) {
    // 失败时不写 annMap[gid]：保留「未加载」状态，预览按钮可再次点击重试
    toast('加载群组公告失败：' + ((e && e.message) || e), 'error');
  } finally {
    annLoading.value.delete(gid);
  }
}
function copyGroupLink(g) {
  const gid = gidOf(g);
  if (!String(gid).startsWith('grp_')) { toast('无群组 ID，无法生成链接', 'warn'); return; }
  copyText('https://vrchat.com/home/group/' + gid, '群组链接已复制');
}
function annText(g) {
  const a = annMap.value[gidOf(g)];
  return a ? (a.title || a.text || '').slice(0, 60) : '';
}
const annState = (g) => {
  const gid = gidOf(g);
  if (annLoading.value.has(gid)) return 'loading';
  const a = annMap.value[gid];
  if (a === undefined) return 'idle';
  return a ? 'ready' : 'none';
};

let loadSeq = 0;
async function load() {
  const mySeq = ++loadSeq;
  loading.value = true;
  loadErr.value = '';
  try {
    // get() 默认 25s 超时，而 /my-groups 冷加载实测 51.1s（54 个群组，逐个走限流队列）⇒ 放宽到 90s
    const r = await get('/api/dashboard/my-groups', 90000);
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    if (mySeq === loadSeq) data.value = r;
  } catch (e) {
    // 保持旧值 + 记错误态（模板里有可重试的错误块）
    if (mySeq === loadSeq) {
      loadErr.value = String((e && e.message) || e);
      toast('加载群组失败：' + loadErr.value, 'error');
    }
  } finally {
    if (mySeq === loadSeq) loading.value = false;
  }
}

const invites = ref([]);
const invitesLoading = ref(false);
async function loadInvites() {
  invitesLoading.value = true;
  try {
    const r = await get('/api/dashboard/group-invites');
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    invites.value = cleanList((r && r.invites) || []);
  } catch (err) {
    // 失败不写正常态（[] =「没有邀请」）⇒ 保持旧值 + 如实报错
    toast('群组邀请加载失败：' + ((err && err.message) || err), 'error');
  } finally {
    invitesLoading.value = false;
  }
}

const groups = computed(() => {
  const list = (data.value && data.value.groups) || [];
  const query = q.value.trim().toLowerCase();
  if (!query) return list;
  return list.filter((g) =>
    (g.name || '').toLowerCase().includes(query) || (g.groupId || '').includes(query) || (g.shortCode || '').toLowerCase().includes(query));
});

const RANK_LABEL = { owner: '群主', admin: '管理员', moderator: '版主', member: '成员', invited: '已受邀', banned: '已封禁' };
const rankLabel = (r) => RANK_LABEL[r] || r || '';
function reload() {
  loadInvites();
  return load();
}
function hideImg(e) {
  e.target.style.display = 'none';
}

onMounted(async () => {
  loadInvites();
  await load();
  // 首屏群组最新公告批量懒加载（限 8 个避免瞬时并发）
  (groups.value || []).slice(0, 8).forEach((g) => loadAnn(g));
});
</script>

<template>
  <div class="ui-page mg" data-view-ready="groups">
    <UiPageHeader
      title="我的群组"
      icon="pi-sitemap"
      :badge="groups.length"
      :loading="loading"
      subtitle="已加入的 VRChat 群组、待处理群邀请与各群最新公告速览"
    >
      <template #actions>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新" @click="reload">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiSearchInput v-model="q" class="mg-search" placeholder="搜索群组名称 / 短码 / ID" aria-label="搜索群组" />
        </div>
      </template>
    </UiPageHeader>

    <!-- 收到的群组邀请（self-only 端点；打开群组详情） -->
    <section v-if="invites.length" class="ui-section mg-invites" aria-label="收到的群组邀请">
      <div class="ui-section-head">
        <h2 class="mg-sec-title">收到的邀请</h2>
        <UiBadge tone="warn" mono>{{ invites.length }}</UiBadge>
      </div>
      <div class="mg-inv-strip ui-scroll-x">
        <div
          v-for="g in invites"
          :key="g.groupId"
          class="ui-card ui-card-interactive mg-inv"
          v-clickable="() => openGroup(g.groupId)"
        >
          <UiAvatar :src="g.iconUrl || ''" :name="g.name || g.groupId || ''" shape="rounded" size="md" />
          <div class="mg-inv-info">
            <b class="mg-name" :title="g.name || g.groupId">{{ g.name || g.groupId }}</b>
            <small class="mg-sub">{{ g.memberCount != null ? g.memberCount + ' 成员' : '' }}{{ g.isVerified ? ' · 已认证' : '' }}</small>
          </div>
          <UiBadge tone="warn" icon="pi-envelope">待处理</UiBadge>
        </div>
      </div>
    </section>

    <UiStatePanel v-if="loading && !data" state="loading" title="正在加载群组" description="群组较多时需要几十秒（逐个查询限流），请稍候" />
    <UiStatePanel
      v-else-if="loadErr && !groups.length"
      role="alert"
      state="error"
      title="群组加载失败"
      :description="loadErr"
      @retry="load"
    />
    <template v-else>
      <UiStatePanel
        v-if="loadErr"
        role="alert"
        state="error"
        compact
        title="群组刷新失败，当前显示的是旧数据"
        :description="loadErr"
        @retry="load"
      />
      <UiStatePanel
        v-if="!groups.length"
        state="empty"
        icon="pi-sitemap"
        :title="q ? '无匹配群组' : '暂未加入任何群组'"
        :description="q ? '试试清空搜索' : '在 VRChat 里加入群组后会出现在这里'"
      >
        <template v-if="q" #actions>
          <UiButton icon="pi-filter-slash" @click="q = ''">清空搜索</UiButton>
        </template>
      </UiStatePanel>
      <div v-else class="ui-grid-cards">
        <div
          v-for="g in groups"
          :key="g.groupId || g.name"
          class="ui-card ui-card-interactive mg-card"
          v-clickable="() => { loadAnn(g); openGroup(g.groupId || g.name); }"
        >
          <div class="mg-banner">
            <img v-if="g.bannerUrl" class="mg-banner-img" :src="g.bannerUrl" :alt="(g.name || '群组') + ' 横幅'" loading="lazy" @error="hideImg" />
          </div>
          <div class="mg-head">
            <UiAvatar class="mg-av" :src="g.iconUrl || ''" :name="g.name || g.groupId || ''" shape="rounded" size="lg" />
            <div class="mg-title">
              <div class="mg-title-row">
                <b class="mg-name" :title="g.name || g.groupId">{{ g.name || g.groupId }}</b>
                <i v-if="g.isVerified" class="pi pi-verified mg-verified" title="已认证群组" aria-label="已认证群组"></i>
              </div>
              <div class="mg-sub">
                <span v-if="g.shortCode" class="t-mono">#{{ g.shortCode }}{{ g.discriminator ? '.' + g.discriminator : '' }}</span>
                <span v-if="g.memberCount != null" class="t-num"><i class="pi pi-users" aria-hidden="true"></i> {{ g.memberCount }} 成员</span>
                <UiBadge v-if="g.myRank" tone="info">{{ rankLabel(g.myRank) }}</UiBadge>
              </div>
            </div>
            <UiButton
              v-if="String(g.groupId || '').startsWith('grp_')"
              size="xs"
              variant="ghost"
              icon="pi-link"
              :title="'复制群组链接'"
              :aria-label="'复制群组链接 ' + (g.name || '')"
              @click.stop="copyGroupLink(g)"
            />
          </div>
          <div class="mg-ann-row" @click.stop>
            <small v-if="annState(g) === 'ready'" class="mg-ann" :title="'最新公告：' + annText(g)">
              <i class="pi pi-megaphone" aria-hidden="true"></i> <span>{{ annText(g) }}</span>
            </small>
            <small v-else-if="annState(g) === 'none'" class="mg-ann mg-ann-none">暂无公告</small>
            <UiButton
              v-else
              size="xs"
              variant="ghost"
              icon="pi-megaphone"
              :loading="annState(g) === 'loading'"
              :aria-label="'预览最新公告 ' + (g.name || '')"
              @click.stop="loadAnn(g)"
            >预览最新公告</UiButton>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.mg { min-width: 0; }
.mg-invites { min-width: 0; }
.mg-search { flex: 1 1 200px; max-width: 320px; min-width: 140px; }
.mg-sec-title { margin: 0; font-size: 13px; font-weight: 700; color: var(--text-dim); }
.mg-inv-strip { display: flex; gap: 10px; padding-bottom: 2px; }
.mg-inv { flex: 0 0 280px; display: flex; align-items: center; gap: 10px; border-style: dashed; border-color: var(--warn); padding: 10px 12px; }
.mg-inv-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.mg-card { padding: 0; overflow: hidden; display: flex; flex-direction: column; }
.mg-banner { height: 56px; background: color-mix(in srgb, var(--accent) 14%, var(--surface-2)); overflow: hidden; }
.mg-banner-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.mg-head { display: flex; align-items: flex-start; gap: 10px; padding: 0 12px; margin-top: -20px; }
.mg-av { flex: none; border: 2px solid var(--surface); background: var(--surface); }
.mg-title { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; padding-top: 22px; }
.mg-title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.mg-name { font-size: 13px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
.mg-verified { color: var(--info); font-size: 12px; flex: none; }
.mg-sub { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 11px; color: var(--text-dim); }
.mg-head :deep(.ui-btn) { margin-top: 24px; }
.mg-ann-row { padding: 8px 12px 12px; min-height: 40px; display: flex; align-items: center; }
.mg-ann { display: inline-flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; color: var(--text-dim); }
.mg-ann span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-ann .pi { color: var(--accent); flex: none; }
.mg-ann-none { font-style: normal; }

@media (max-width: 899px) {
  .mg-search { max-width: none; flex-basis: 100%; }
  .mg-inv { flex-basis: 240px; }
}
</style>
