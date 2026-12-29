<script setup>
import { ref, computed, onMounted, onActivated, onDeactivated, onUnmounted } from 'vue';
import { get, post } from '../api.js';
import { time, date, trustColor, notificationTypeLabels, safeHttpUrl } from '../utils.js';
import { store, openUser, openGroup, openWorld, loadNotifCount } from '../store.js';
import { toast } from '../toast.js';
import { usePersistedRef } from '../composables/usePersistedRef.js';
import { cleanList } from '../utils/listShapes.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// 通知中心：当前可操作通知（好友申请 / 房间邀请 / 群组邀请 / 已读 / 隐藏）+ 历史回看。
// 数据：/api/dashboard/notifications（social.js 富版：get_notifications 当前通知 + notificationEvents 历史）。
// 加载失败只落持久错误态（loadErr），保留旧数据，不把失败说成「没有通知」。

const current = ref(null);
const history = ref(null);
const loading = ref(false);
const loadErr = ref('');
const acting = ref(new Set());

// 视图与类型筛选持久化（常驻某个类型时不用每次重选）
const tab = usePersistedRef('nt_tab', 'pending');
const kindSel = usePersistedRef('nt_kind', 'all');
const onlyUnseen = ref(false);
const q = ref('');

const tabSel = computed(() => (tab.value === 'all' ? 'all' : 'pending'));
function setTab(v) { tab.value = v === 'all' ? 'all' : 'pending'; }

// 消息折叠：默认截断 2 行，点击展开/收起
const msgExpanded = ref(new Set());
function toggleMsg(x) {
  const id = x.id || x.eventId;
  const next = new Set(msgExpanded.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  msgExpanded.value = next;
}
function isMsgExpanded(x) { return msgExpanded.value.has(x.id || x.eventId); }

// 通知图片（封面 / 活动图）页内放大预览
const previewImg = ref('');
const safePreviewImg = computed(() => safeHttpUrl(previewImg.value, { allowProxy: true }));
function openImage(src) { if (src) previewImg.value = src; }
function closePreview() { previewImg.value = ''; }
function onWinKey(e) { if (e.key === 'Escape' && previewImg.value) closePreview(); }

// 群组通知：senderUserId 为 grp_ 或类型以 group. 开头
function isGroupNotif(x) {
  return !!x.isGroup
    || String(x.senderUserId || '').startsWith('grp_')
    || String(x.type || x.notificationType || '').startsWith('group.');
}

const KINDS = [
  { value: 'all', label: '全部' },
  { value: 'friendRequest', label: '好友申请', icon: 'pi-user-plus' },
  { value: 'invite', label: '邀请', icon: 'pi-arrow-right-arrow-left' },
  { value: 'requestInvite', label: '请求邀请', icon: 'pi-arrow-right' },
  { value: 'groupInvite', label: '群组邀请', icon: 'pi-users' },
  { value: 'group', label: '群组', icon: 'pi-users' },
  { value: 'message', label: '私信', icon: 'pi-comment' },
  { value: 'other', label: '其他', icon: 'pi-bell' },
];

function kindOf(x) {
  const t = String(x.type || x.notificationType || '').toLowerCase();
  if (t === 'friendrequest') return 'friendRequest';
  if (t === 'friendrequestresponse' || t === 'requestinviteresponse' || t.endsWith('response')) return 'other';
  // 群组类型必须排在邀请判断之前："groupinvite" 包含 "invite"，
  // 否则会被判成房间邀请而打到房间邀请端点。
  if (t.startsWith('group')) {
    return t === 'groupinvite' ? 'groupInvite' : 'group';
  }
  if (t === 'invite') return 'invite';
  if (t === 'requestinvite') return 'requestInvite';
  if (t === 'message' || t === 'privatemessage') return 'message';
  return 'other';
}
function typeLabel(x) {
  const t = x.type || x.notificationType || '';
  return notificationTypeLabels[t] || KINDS.find((k) => k.value === kindOf(x))?.label || '通知';
}

function friendOf(userId) {
  return (store.friends || []).find((fr) => fr.userId === userId);
}
function friendAvatarOf(userId) {
  const f = friendOf(userId);
  return (f && (f.userIcon || f.avatarUrl)) || '';
}
function nameOf(x) {
  const f = friendOf(x.senderUserId || x.userId);
  return (f && (f.memo || f.displayName)) || x.senderUsername || x.displayName || '?';
}
// 当前区沿用好友备注名；历史区只用事件里记录的发送者名，缺省为「系统」
function titleOf(x, hist) {
  if (x.groupName) return x.groupName;
  return hist ? (x.senderUsername || '系统') : nameOf(x);
}
function avatarSrcOf(x) {
  if (isGroupNotif(x)) return x.groupImageUrl || x.imageUrl || '';
  return friendAvatarOf(x.senderUserId);
}
function msgOf(x, hist) {
  const details = typeof x.details === 'string' ? x.details : '';
  return (hist ? (x.message || x.title) : (x.message || details)) || typeLabel(x);
}
function timeOf(x) { return x.created_at || x.createdAt || ''; }
function senderTrust(x) {
  return trustColor(friendOf(x.senderUserId)?.trustLevel) || undefined;
}
function hasTarget(x) {
  const gid = x.notiGroupId || x.groupId;
  return !!((gid && String(gid).startsWith('grp_')) || String(x.senderUserId || '').startsWith('usr_'));
}
function worldPreviewOf(x) {
  const name = x.worldName || '';
  const cover = x.worldCover || '';
  if (!name && !cover) return null;
  return { id: x.worldId || '', name, cover };
}

// 通知标题跳转：群组通知 -> 群组；用户通知 -> 用户；两者都没有则不可点。
// social.js DTO 的群组字段名是 groupId，同时兼容 notiGroupId。
function openNotificationTarget(x) {
  if (!x) return;
  const gid = x.notiGroupId || x.groupId;
  if (gid && String(gid).startsWith('grp_')) return openGroup(String(gid));
  if (x.senderUserId && String(x.senderUserId).startsWith('usr_')) {
    return openUser({ userId: x.senderUserId, displayName: nameOf(x) });
  }
}
function openWorldOf(x) {
  const id = x && x.worldId;
  if (id && String(id).startsWith('wrld_')) openWorld(String(id));
}

function typeIcon(x) {
  const k = kindOf(x);
  if (k === 'friendRequest') return 'pi-user-plus';
  if (k === 'invite') return 'pi-arrow-right-arrow-left';
  if (k === 'requestInvite') return 'pi-arrow-right';
  if (k === 'group' || k === 'groupInvite') return 'pi-users';
  if (k === 'message') return 'pi-comment';
  return 'pi-bell';
}
function typeTone(x) {
  const k = kindOf(x);
  if (k === 'friendRequest') return 'accent';
  if (k === 'invite' || k === 'requestInvite') return 'info';
  if (k === 'group' || k === 'groupInvite') return 'accent';
  return 'neutral';
}
function isActionable(x) {
  const k = kindOf(x);
  return k === 'friendRequest' || k === 'invite' || k === 'requestInvite' || k === 'groupInvite';
}

function matchesQuery(x, query) {
  if (!query) return true;
  const fields = [
    x.groupName,
    nameOf(x),
    x.senderUsername,
    x.displayName,
    x.worldName,
    x.title,
    x.message,
    typeof x.details === 'string' ? x.details : '',
    typeLabel(x),
  ];
  return fields.some((v) => String(v || '').toLowerCase().includes(query));
}

const currentShown = computed(() => {
  let list = current.value || [];
  if (kindSel.value !== 'all') list = list.filter((x) => kindOf(x) === kindSel.value);
  if (onlyUnseen.value) list = list.filter((x) => !x.seen);
  const query = q.value.trim().toLowerCase();
  if (query) list = list.filter((x) => matchesQuery(x, query));
  return list;
});
const historyShown = computed(() => {
  let list = history.value || [];
  if (kindSel.value !== 'all') list = list.filter((x) => kindOf(x) === kindSel.value);
  const query = q.value.trim().toLowerCase();
  if (query) list = list.filter((x) => matchesQuery(x, query));
  return list;
});

const tabOptions = computed(() => [
  { value: 'pending', label: '待处理', icon: 'pi-inbox', count: currentShown.value.length },
  { value: 'all', label: '全部通知', icon: 'pi-list', count: currentShown.value.length + historyShown.value.length },
]);
const unreadBadge = computed(() => (store.notifCount ? `${store.notifCount} 未读` : ''));

const sections = computed(() => {
  const list = [{
    key: 'current',
    title: '当前通知',
    icon: 'pi-bell',
    hist: false,
    rows: currentShown.value,
    emptyText: '暂无待处理通知，好友请求、邀请与群组公告会出现在这里。',
  }];
  if (tabSel.value === 'all') {
    list.push({
      key: 'history',
      title: '历史通知',
      icon: 'pi-history',
      hist: true,
      rows: historyShown.value,
      emptyText: '暂无历史通知，已处理的通知会归档到这里。',
    });
  }
  return list;
});

// 全部已读（VRChat API 无批量端点：逐个标记，最多 15 条避免拖慢限流）
const seeingAll = ref(false);
async function markAllSeen() {
  if (seeingAll.value) return;
  seeingAll.value = true;
  try {
    const r = await post('/api/dashboard/notifications/see-all');
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    toast(`已标记 ${r.seen || 0} 条为已读`, r.seen ? 'success' : 'info');
    await load();
  } catch (e) {
    toast('标记失败：' + ((e && e.message) || e), 'error');
  } finally {
    seeingAll.value = false;
  }
}

async function load() {
  if (loading.value) return;
  loading.value = true;
  try {
    const r = await get('/api/dashboard/notifications?limit=60');
    if (r && (r.error || r.ok === false)) throw new Error(r.error || '加载失败');
    current.value = cleanList((r && r.notifications) || []);
    history.value = cleanList((r && r.history) || []);
    loadErr.value = '';
  } catch (e) {
    loadErr.value = String((e && e.message) || e);
    toast('加载通知失败：' + loadErr.value, 'error');
  } finally {
    loading.value = false;
    loadNotifCount();
  }
}

// 当前通知操作：乐观移除 + 失败回滚
async function act(x, action) {
  const key = x.id + ':' + action;
  if (acting.value.has(key)) return;
  acting.value = new Set([...acting.value, key]);
  const prev = current.value;
  if (action !== 'see') current.value = (current.value || []).filter((i) => i.id !== x.id);
  try {
    // 邀请类通知必须走专用端点；群组邀请走 group-join，其余走 notification-action。
    const kind = kindOf(x);
    const isInvite = kind === 'invite' || kind === 'requestInvite';
    const isGroupInvite = kind === 'groupInvite';
    const groupId = x.details && (x.details.groupId || (x.details.group && x.details.group.id));
    let url;
    let payload;
    if (isGroupInvite) {
      if (action === 'accept') {
        if (!groupId) throw new Error('这条群组邀请没有带群组 ID，请在 VRChat 里操作');
        url = '/api/dashboard/notifications/group-join';
        payload = { groupId, notificationId: x.id };
      } else {
        url = '/api/dashboard/notification-action';
        payload = { action: 'hide', notificationId: x.id };
      }
    } else if (isInvite) {
      url = '/api/dashboard/notifications/invite-response';
      payload = { notificationId: x.id, accept: action === 'accept' };
    } else {
      url = '/api/dashboard/notification-action';
      payload = { action, notificationId: x.id };
    }
    const r = await post(url, payload);
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    const okText = {
      accept: isGroupInvite ? '已加入群组' : (isInvite ? '已接受邀请' : '已接受好友申请'),
      decline: isGroupInvite ? '已忽略群组邀请' : (isInvite ? '已拒绝邀请' : '已拒绝'),
      see: '已标为已读',
      hide: '已隐藏',
    };
    toast(okText[action] || '已完成', 'success');
  } catch (e) {
    current.value = prev;
    const failText = { accept: '接受失败', decline: '拒绝失败', see: '标记已读失败', hide: '隐藏失败' };
    toast((failText[action] || '操作失败') + '：' + ((e && e.message) || e), 'error');
  } finally {
    const next = new Set(acting.value);
    next.delete(key);
    acting.value = next;
  }
}

function acceptLabel(x) {
  const k = kindOf(x);
  return k === 'friendRequest' ? '接受好友申请' : (k === 'groupInvite' ? '加入该群组' : '接受邀请');
}
function declineLabel(x) {
  const k = kindOf(x);
  return k === 'friendRequest' ? '拒绝好友申请' : (k === 'groupInvite' ? '忽略群组邀请' : '拒绝邀请');
}

let timer = null;
let deactivated = false;
function startActive() {
  if (!timer) timer = setInterval(load, 60_000);
  window.addEventListener('keydown', onWinKey);
}
function stopActive() {
  clearInterval(timer);
  timer = null;
  window.removeEventListener('keydown', onWinKey);
}
onMounted(() => {
  load();
  startActive();
});
onActivated(() => {
  startActive();
  if (deactivated) {
    deactivated = false;
    load();
  }
});
onDeactivated(() => {
  deactivated = true;
  stopActive();
});
onUnmounted(stopActive);
</script>

<template>
  <div class="ui-page nt" data-view-ready="notifications">
    <UiPageHeader
      title="通知中心"
      icon="pi-bell"
      :badge="unreadBadge"
      :loading="loading"
      subtitle="好友申请、房间邀请、群组邀请与历史通知记录"
    >
      <template #actions>
        <UiButton
          icon="pi-check"
          :loading="seeingAll"
          title="标记当前未读通知为已读（最多 15 条）"
          @click="markAllSeen"
        >全部已读</UiButton>
        <UiButton icon="pi-refresh" :loading="loading" title="刷新通知" @click="load">刷新</UiButton>
      </template>
      <template #toolbar>
        <div class="ui-toolbar-row">
          <UiSegmented :model-value="tabSel" :options="tabOptions" aria-label="通知范围" @update:model-value="setTab" />
          <UiSearchInput v-model="q" class="nt-search" placeholder="搜索发送者 / 群组 / 内容…" aria-label="搜索通知" />
          <UiButton icon="pi-bell" :active="onlyUnseen" @click="onlyUnseen = !onlyUnseen">只看未读</UiButton>
        </div>
        <div class="ui-toolbar-row">
          <UiChipGroup v-model="kindSel" :options="KINDS" aria-label="通知类型筛选" />
        </div>
      </template>
    </UiPageHeader>

    <!-- 加载失败：持久错误态，保留旧数据；失败不等于「没有通知」 -->
    <UiStatePanel
      v-if="loadErr"
      state="error"
      title="加载通知失败"
      :description="loadErr + '（这不代表没有通知，是请求本身失败了）'"
      @retry="load"
    />

    <UiStatePanel v-if="loading && !current && !history" state="loading" title="正在加载通知..." />

    <template v-else-if="current || history">
      <section v-for="sec in sections" :key="sec.key" class="ui-section">
        <div class="ui-section-head">
          <h3 class="nt-sec nt-sec-title"><i class="pi" :class="sec.icon" aria-hidden="true"></i>{{ sec.title }}</h3>
          <UiBadge mono>{{ sec.rows.length }}</UiBadge>
        </div>

        <UiStatePanel
          v-if="!sec.rows.length && !loadErr"
          state="empty"
          compact
          :icon="sec.icon"
          :title="sec.emptyText"
        />
        <ul v-else-if="sec.rows.length" class="nt-list">
          <li
            v-for="x in sec.rows"
            :key="sec.hist ? x.eventId : x.id"
            class="ui-card nt-row"
            :class="{ 'is-unseen': !sec.hist && !x.seen, 'is-history': sec.hist }"
          >
            <span v-if="!sec.hist && !x.seen" class="nt-dot" role="img" aria-label="未读"></span>
            <UiAvatar
              :src="avatarSrcOf(x)"
              :name="titleOf(x, sec.hist)"
              size="md"
              :shape="isGroupNotif(x) ? 'rounded' : 'circle'"
            />
            <div class="nt-body">
              <div class="nt-top">
                <strong
                  v-if="hasTarget(x)"
                  class="nt-name nt-link clickable-name"
                  :style="{ color: senderTrust(x) }"
                  :title="titleOf(x, sec.hist)"
                  v-clickable="() => openNotificationTarget(x)"
                >{{ titleOf(x, sec.hist) }}</strong>
                <strong
                  v-else
                  class="nt-name"
                  :style="{ color: senderTrust(x) }"
                  :title="titleOf(x, sec.hist)"
                >{{ titleOf(x, sec.hist) }}</strong>
                <UiBadge :tone="typeTone(x)" :icon="typeIcon(x)">{{ typeLabel(x) }}</UiBadge>
                <span class="nt-time t-mono t-num" :title="date(timeOf(x))">{{ time(timeOf(x)) }}<small>{{ date(timeOf(x)) }}</small></span>
              </div>
              <div
                class="nt-msg"
                :class="{ 'nt-msg-clamp': !isMsgExpanded(x) }"
                :title="!isMsgExpanded(x) ? msgOf(x, sec.hist) : ''"
                v-clickable="() => toggleMsg(x)"
              >{{ msgOf(x, sec.hist) }}</div>

              <div
                v-if="worldPreviewOf(x) && String(x.worldId || '').startsWith('wrld_')"
                class="nt-world"
                :title="worldPreviewOf(x).name ? '查看世界：' + worldPreviewOf(x).name : '查看世界'"
                v-clickable="() => openWorldOf(x)"
              >
                <UiAvatar :src="worldPreviewOf(x).cover" :name="worldPreviewOf(x).name || '世界'" shape="rounded" size="lg" />
                <span class="world-link">{{ worldPreviewOf(x).name || '未知世界' }}</span>
              </div>
              <div
                v-else-if="worldPreviewOf(x)"
                class="nt-world nt-world--static"
              >
                <UiAvatar :src="worldPreviewOf(x).cover" :name="worldPreviewOf(x).name || '世界'" shape="rounded" size="lg" />
                <span>{{ worldPreviewOf(x).name || '未知世界' }}</span>
              </div>

              <img
                v-if="x.imageUrl && !isGroupNotif(x)"
                class="nt-img"
                :src="x.imageUrl"
                alt="通知图片（点击查看原图）"
                loading="lazy"
                title="查看原图"
                v-clickable="() => openImage(x.imageUrl)"
              />
            </div>
            <div v-if="!sec.hist" class="nt-acts">
              <template v-if="isActionable(x)">
                <UiButton
                  variant="primary"
                  icon="pi-check"
                  :loading="acting.has(x.id + ':accept')"
                  :aria-label="acceptLabel(x)"
                  :title="acceptLabel(x)"
                  @click="act(x, 'accept')"
                >接受</UiButton>
                <UiButton
                  icon="pi-times"
                  :loading="acting.has(x.id + ':decline')"
                  :aria-label="declineLabel(x)"
                  :title="declineLabel(x)"
                  @click="act(x, 'decline')"
                >拒绝</UiButton>
              </template>
              <template v-else>
                <UiButton
                  icon="pi-envelope"
                  :loading="acting.has(x.id + ':see')"
                  aria-label="标为已读"
                  title="标为已读"
                  @click="act(x, 'see')"
                >已读</UiButton>
                <UiButton
                  icon="pi-trash"
                  :loading="acting.has(x.id + ':hide')"
                  aria-label="隐藏"
                  title="隐藏"
                  @click="act(x, 'hide')"
                >隐藏</UiButton>
              </template>
            </div>
          </li>
        </ul>
      </section>
    </template>

    <!-- 图片放大预览 -->
    <div v-if="previewImg" class="nt-preview" role="dialog" aria-modal="true" aria-label="图片预览" @click.self="closePreview">
      <img
        :src="previewImg"
        class="nt-preview__img"
        alt="通知图片预览"
        @click.self="closePreview"
        @error="(e) => { e.target.alt = '图片加载失败（链接可能已过期）'; }"
      />
      <UiButton class="nt-preview__close" icon="pi-times" aria-label="关闭预览" title="关闭预览" @click="closePreview" />
      <a v-if="safePreviewImg" class="nt-preview__open" :href="safePreviewImg" target="_blank" rel="noopener noreferrer">新标签打开</a>
    </div>
  </div>
</template>

<style scoped>
.nt-search { flex: 1 1 220px; max-width: 320px; }
.nt-sec { display: inline-flex; align-items: center; gap: 8px; margin: 0; font-size: 13px; font-weight: 700; color: var(--text-2); }
.nt-sec .pi { font-size: 12px; color: var(--text-dim); }

.nt-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.nt-row { position: relative; display: flex; align-items: flex-start; gap: 12px; padding: 12px 14px; }
.nt-row.is-unseen { border-left: 3px solid var(--accent); background: color-mix(in srgb, var(--accent) 6%, var(--surface)); }
.nt-row.is-history { opacity: 0.94; }
.nt-dot { position: absolute; top: 10px; left: -2px; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); }

.nt-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 6px; }
.nt-top { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.nt-name { min-width: 0; max-width: 100%; min-height: 24px; display: inline-flex; align-items: center; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nt-time { margin-left: auto; flex: none; font-size: 11px; color: var(--text-dim); }
.nt-time small { margin-left: 6px; }
.nt-msg { font-size: 12.5px; color: var(--text-2); overflow-wrap: anywhere; white-space: pre-wrap; cursor: pointer; }
.nt-msg-clamp { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 24px; padding: 2px 0; }

.nt-world { display: inline-flex; align-items: center; gap: 10px; align-self: flex-start; max-width: 100%; padding: 6px 10px 6px 6px; background: var(--surface-2); border: 1px solid var(--border-soft); border-radius: var(--r-md); cursor: pointer; }
.nt-world:hover { border-color: var(--accent); }
.nt-world--static { cursor: default; }
.nt-world--static:hover { border-color: var(--border-soft); }
.nt-world .world-link { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.nt-img { display: block; max-width: 100%; max-height: 220px; align-self: flex-start; object-fit: contain; border-radius: var(--r-md); border: 1px solid var(--border-soft); cursor: zoom-in; }
.nt-acts { display: flex; align-items: center; gap: 6px; flex: none; align-self: center; }

.nt-preview { position: fixed; inset: 0; z-index: 3000; display: flex; align-items: center; justify-content: center; padding: 24px; background: var(--overlay); }
.nt-preview__img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: var(--r-sm); box-shadow: 0 8px 40px var(--shadow-strong); }
.nt-preview__close { position: fixed; top: 14px; right: 14px; }
.nt-preview__open { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); padding: 6px 14px; border-radius: 999px; font-size: 12px; color: var(--on-overlay); background: var(--on-overlay-chip); text-decoration: none; }
.nt-preview__open:hover { background: var(--on-overlay-chip-hover); }

@media (max-width: 899px) {
  .nt-search { max-width: none; flex-basis: 100%; }
  .nt-row { flex-wrap: wrap; }
  .nt-body { min-width: 180px; }
  .nt-acts { margin-left: auto; }
}
</style>
