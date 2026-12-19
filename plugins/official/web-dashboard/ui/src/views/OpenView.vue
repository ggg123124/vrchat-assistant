<script setup>
import { ref, computed } from 'vue';
import { openUser, openWorld, openAvatar, openGroup, openInstance, copyText } from '../store.js';
import { toast } from '../toast.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiFactList from '../components/ui/UiFactList.vue';

// AI Agent note: direct-open workbench. Paste a VRChat ID, instance location string,
// vrchat:// protocol link or web link; detect the entity kind and open its dialog.
const targetId = ref('');
const idErr = ref('');

function resolveTarget(raw) {
  const t = String(raw || '').trim();
  if (!t) return { kind: 'empty', label: '待识别', id: '' };

  // 1. URL parameter instance link: vrchat.com/home/launch?worldId=wrld_xxx&instanceId=12345...
  const launchWorld = t.match(/[?&]worldId=(wrld_[a-f0-9-]+)/i);
  const launchInst = t.match(/[?&]instanceId=([^&#\s]+)/i);
  if (launchWorld && launchInst) {
    let inst = launchInst[1];
    try { inst = decodeURIComponent(inst); } catch { /* keep raw instance id when percent-decoding fails */ }
    return { kind: 'instance', label: '房间实例', id: `${launchWorld[1]}:${inst}` };
  }

  // 2. Full instance location: wrld_xxx:12345~hidden(usr_xxx)~region(jp)
  const instMatch = t.match(/wrld_[a-f0-9-]+:[^\s&#]+/i);
  if (instMatch) {
    return { kind: 'instance', label: '房间实例', id: instMatch[0] };
  }

  // 3. Standard entity ID (bare ID or embedded in a vrchat.com/home/... link)
  const idMatch = t.match(/(usr|wrld|avtr|grp)_[a-f0-9-]+/i);
  if (idMatch) {
    const id = idMatch[0];
    if (id.startsWith('usr_')) return { kind: 'user', label: '用户', id };
    if (id.startsWith('wrld_')) return { kind: 'world', label: '世界', id };
    if (id.startsWith('avtr_')) return { kind: 'avatar', label: '模型', id };
    if (id.startsWith('grp_')) return { kind: 'group', label: '群组', id };
  }

  // 4. Web link without any known entity ID
  if (/^https?:\/\//i.test(t)) {
    return { kind: 'url', label: '网页链接', id: t };
  }

  return { kind: 'unknown', label: '待识别', id: '' };
}

const detected = computed(() => resolveTarget(targetId.value));
const openable = computed(() => ['instance', 'user', 'world', 'avatar', 'group'].includes(detected.value.kind));

const KIND_ICON = {
  user: 'pi-user',
  world: 'pi-globe',
  avatar: 'pi-box',
  group: 'pi-users',
  instance: 'pi-map-marker',
  url: 'pi-link',
};
const KIND_TONE = {
  user: 'info',
  world: 'success',
  avatar: 'accent',
  group: 'warn',
  instance: 'info',
  url: 'neutral',
};
const DIALOG_LABEL = {
  user: '用户资料',
  world: '世界详情',
  avatar: '模型详情',
  group: '群组详情',
  instance: '房间实例',
};

const webLink = computed(() => {
  const { kind, id } = detected.value;
  if (!id) return '';
  if (kind === 'url') return id;
  const map = { user: 'user', world: 'world', avatar: 'avatar', group: 'group' };
  if (map[kind]) return `https://vrchat.com/home/${map[kind]}/${id}`;
  if (kind === 'instance') {
    const i = id.indexOf(':');
    return `https://vrchat.com/home/launch?worldId=${encodeURIComponent(id.slice(0, i))}&instanceId=${encodeURIComponent(id.slice(i + 1))}`;
  }
  return '';
});

const facts = computed(() => {
  const d = detected.value;
  if (!d.id) return [];
  const rows = [
    { label: '识别类型', value: d.label },
    { label: d.kind === 'instance' ? '实例位置串' : d.kind === 'url' ? '链接地址' : '实体 ID', value: d.id, mono: true, copyable: true },
  ];
  if (d.kind === 'instance') {
    const i = d.id.indexOf(':');
    rows.push({ label: '世界 ID', value: d.id.slice(0, i), mono: true, copyable: true });
    rows.push({ label: '实例参数', value: d.id.slice(i + 1), mono: true, copyable: true });
  }
  if (d.kind !== 'url' && webLink.value) {
    rows.push({ label: '官方网页', value: webLink.value, href: webLink.value, linkText: '在 vrchat.com 打开' });
  }
  return rows;
});

const EXAMPLES = [
  { kind: 'user', icon: 'pi-user', title: '用户资料', prefix: 'usr_...', sample: 'usr_01234567-0123-4123-8123-0123456789ab' },
  { kind: 'world', icon: 'pi-globe', title: '世界详情', prefix: 'wrld_...', sample: 'wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd' },
  { kind: 'instance', icon: 'pi-map-marker', title: '房间实例', prefix: 'wrld_...:12345~...', sample: 'wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd:12345~region(jp)' },
  { kind: 'link', icon: 'pi-link', title: '网页链接', prefix: 'https://vrchat.com/home/...', sample: 'https://vrchat.com/home/world/wrld_4432ea9b-729c-46e3-8eaf-846aa0a37fdd' },
  { kind: 'group', icon: 'pi-users', title: '群组', prefix: 'grp_...', sample: 'grp_01234567-0123-4123-8123-0123456789ab' },
  { kind: 'avatar', icon: 'pi-box', title: '模型', prefix: 'avtr_...', sample: 'avtr_01234567-0123-4123-8123-0123456789ab' },
];

function fillExample(sample) {
  targetId.value = sample;
  idErr.value = '';
}

function clearInput() {
  targetId.value = '';
  idErr.value = '';
}

function copyResolvedId() {
  if (!detected.value.id) return;
  copyText(detected.value.id, '已复制 ' + detected.value.label + ' ID');
}

function openTarget() {
  idErr.value = '';
  const t = targetId.value.trim();
  if (!t) {
    idErr.value = '请输入 VRChat ID、房间实例串或网页链接';
    return;
  }
  const res = resolveTarget(t);
  if (res.kind === 'instance') openInstance(res.id);
  else if (res.kind === 'user') openUser(res.id);
  else if (res.kind === 'world') openWorld(res.id);
  else if (res.kind === 'avatar') openAvatar(res.id);
  else if (res.kind === 'group') openGroup(res.id);
  else {
    idErr.value = '未能识别有效的 VRChat ID（应以 usr_ / wrld_ / avtr_ / grp_ 开头）';
    toast('未能识别有效的 VRChat ID', 'warn');
    return;
  }
  targetId.value = '';
}
</script>

<template>
  <div class="ui-page op" data-view-ready="open">
    <UiPageHeader
      title="链接与 ID 解析器"
      icon="pi-external-link"
      subtitle="粘贴任意 VRChat 网页链接、vrchat:// 启动协议或 usr_/wrld_/grp_/avtr_ ID 一键识别并打开"
    />

    <section class="ui-card op-bench" aria-label="输入工作台">
      <div class="op-row">
        <div class="op-input" @input="idErr = ''">
          <UiSearchInput
            v-model="targetId"
            size="md"
            icon="pi-link"
            placeholder="输入或粘贴 VRChat 链接 / vrchat:// / ID…"
            aria-label="VRChat ID 或链接"
            @submit="openTarget"
          />
        </div>
        <UiButton variant="primary" size="md" icon="pi-arrow-right" @click="openTarget">打开</UiButton>
      </div>
      <p v-if="idErr" class="op-err" role="alert">
        <i class="pi pi-exclamation-triangle" aria-hidden="true"></i> {{ idErr }}
      </p>
      <p v-else class="op-note">
        <i class="pi pi-info-circle" aria-hidden="true"></i>
        支持完整网页链接、vrchat://launch 启动协议、房间实例位置串或纯实体 ID，识别后按回车即可打开对应弹窗。
      </p>
    </section>

    <section v-if="detected.id" class="ui-card ui-section op-preview" aria-label="解析结果">
      <div class="ui-section-head">
        <div class="op-preview-title">
          <UiBadge :tone="KIND_TONE[detected.kind] || 'neutral'" :icon="KIND_ICON[detected.kind]">{{ detected.label }}</UiBadge>
          <span class="op-preview-hint">已识别，可直接打开</span>
        </div>
        <div class="ui-toolbar-row">
          <UiButton icon="pi-copy" :disabled="detected.kind === 'url'" @click="copyResolvedId">复制 ID</UiButton>
          <UiButton variant="primary" icon="pi-arrow-right" :disabled="!openable" @click="openTarget">
            {{ openable ? '打开' + DIALOG_LABEL[detected.kind] : '无法直接打开' }}
          </UiButton>
          <UiButton icon="pi-times" title="清空" @click="clearInput">清空</UiButton>
        </div>
      </div>
      <UiFactList :items="facts" :columns="2" />
    </section>

    <section class="ui-section" aria-label="格式示例">
      <div class="ui-section-head">
        <h2 class="op-sec-title">格式示例</h2>
        <span class="op-sec-sub">点击示例填入输入框，或复制标准格式</span>
      </div>
      <div class="ui-grid-cards">
        <div v-for="ex in EXAMPLES" :key="ex.kind" class="ui-card op-ex">
          <div class="op-ex-top">
            <span class="op-ex-title"><i class="pi" :class="ex.icon" aria-hidden="true"></i> {{ ex.title }}</span>
            <code class="op-ex-prefix t-mono">{{ ex.prefix }}</code>
          </div>
          <div class="op-ex-foot">
            <button type="button" class="op-chip" @click="fillExample(ex.sample)">
              <i class="pi pi-arrow-up-left" aria-hidden="true"></i> 填入示例
            </button>
            <button type="button" class="op-chip" @click="copyText(ex.sample, '已复制示例')">
              <i class="pi pi-copy" aria-hidden="true"></i> 复制格式
            </button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.op { max-width: 900px; }
.op-bench { display: flex; flex-direction: column; gap: 10px; padding: 16px 18px; }
.op-row { display: flex; align-items: center; gap: 10px; }
.op-input { flex: 1; min-width: 0; }
.op-err {
  margin: 0;
  font-size: 12px;
  color: var(--danger);
  display: flex;
  align-items: center;
  gap: 6px;
}
.op-note {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-dim);
  display: flex;
  align-items: flex-start;
  gap: 6px;
  line-height: 1.6;
}
.op-preview { padding: 14px 16px; }
.op-preview-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
.op-preview-hint { font-size: 12px; color: var(--text-dim); }
.op-sec-title { margin: 0; font-size: 14px; font-weight: 700; }
.op-sec-sub { font-size: 11px; color: var(--text-dim); }
.op-ex { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; }
.op-ex-top { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.op-ex-title { font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; }
.op-ex-title .pi { color: var(--accent); }
.op-ex-prefix {
  font-size: 11px;
  color: var(--text-dim);
  background: var(--surface-2);
  border-radius: var(--r-sm);
  padding: 2px 6px;
  width: fit-content;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.op-ex-foot { display: flex; gap: 6px; flex-wrap: wrap; }
.op-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  font-size: 11.5px;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 999px;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s, background 0.12s;
}
.op-chip:hover { border-color: var(--accent); color: var(--accent); }
.op-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.op-chip .pi { font-size: 10px; }
@media (max-width: 640px) {
  .op-row { flex-direction: column; align-items: stretch; }
}
</style>
