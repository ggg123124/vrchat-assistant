<script setup>
// AI Agent note: settings view. Appearance (theme pref via ../theme.js), browser
// notifications (store), local cache reset, and the dynamic status studio.
// Backend: GET/POST /api/dashboard/dynamic-status (save triggers one immediate sync).
import { ref, computed, onMounted, nextTick } from 'vue';
import { get, post } from '../api.js';
import { toast } from '../toast.js';
import { confirm } from '../confirm.js';
import { readPref, setPref } from '../theme.js';
import { isWebOnline } from '../utils.js';
import { store, enableNotifications, disableNotifications, clearDashCache } from '../store.js';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiButton from '../components/ui/UiButton.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

const enabled = ref(false);
const template = ref('');
const mode = ref('fixed');
const separator = ref(' · ');
const onlineNow = ref(null);
const lastSent = ref('');
const loading = ref(true);
const loaded = ref(false);
const loadErr = ref('');
const saving = ref(false);
const notifyBusy = ref(false);
const tplInputRef = ref(null);

// Theme: light / dark / system (persisted by theme.js to localStorage)
const THEME_OPTIONS = [
  { v: 'light', icon: 'pi-sun', label: '浅色', hint: '白底深字，白天室内阅读更清晰' },
  { v: 'dark', icon: 'pi-moon', label: '深色', hint: '黑底浅字，夜间或低光环境更舒适' },
  { v: 'system', icon: 'pi-desktop', label: '跟随系统', hint: '自动同步操作系统深浅色切换' },
];
const themePref = ref(readPref());
function pickTheme(v) {
  themePref.value = v;
  setPref(v);
}

const MODE_OPTIONS = [
  { v: 'fixed', icon: 'pi-file-edit', label: '整段覆盖', hint: '按模板文案完整替换 VRChat 自定义状态' },
  { v: 'suffix', icon: 'pi-plus-circle', label: '保留正文加后缀', hint: '保留你在 VRChat 里手写的正文，只在结尾自动追加或更新后缀' },
];

// The 7 placeholders supported by core/status-sync.js render() (incl. Chinese aliases)
const PLACEHOLDERS = [
  { key: '{total}', desc: '总在线' },
  { key: '{online}', desc: '总在线（同上）' },
  { key: '{webOnline}', desc: '网页/App' },
  { key: '{gameOnline}', desc: '游戏内' },
  { key: '{总在线}', desc: '中文别名' },
  { key: '{web在线}', desc: '中文别名' },
  { key: '{非web在线}', desc: '中文别名' },
];
const VALID_PLACEHOLDER_SET = new Set(PLACEHOLDERS.map((p) => p.key));

function insertPlaceholder(ph) {
  const cur = template.value || '';
  const el = tplInputRef.value;
  if (el && typeof el.selectionStart === 'number') {
    const start = el.selectionStart;
    const end = el.selectionEnd ?? start;
    template.value = (cur.slice(0, start) + ph + cur.slice(end)).slice(0, 64);
    nextTick(() => {
      const pos = Math.min(start + ph.length, template.value.length);
      el.focus();
      el.setSelectionRange(pos, pos);
    });
    return;
  }
  const sep = cur && !cur.endsWith(' ') ? ' ' : '';
  template.value = (cur + sep + ph).slice(0, 64);
}

const unknownPlaceholders = computed(() => {
  const matches = (template.value || '').match(/\{[^}]+\}/g) || [];
  return [...new Set(matches.filter((m) => !VALID_PLACEHOLDER_SET.has(m)))];
});

const previewText = computed(() => {
  const friendsList = Array.isArray(store.friends) ? store.friends : [];
  const hasFriends = friendsList.length > 0;
  const onlineFriends = friendsList.filter((f) => f && f.isOnline);
  const total = onlineNow.value ?? (hasFriends ? onlineFriends.length : 12);
  const web = hasFriends ? onlineFriends.filter((f) => isWebOnline(f)).length : 0;
  const game = Math.max(0, total - web);
  let rendered = (template.value || '').trim() || '在线 {total} 人';
  for (const [k, v] of [
    ['{总在线}', total],
    ['{web在线}', web],
    ['{非web在线}', game],
    ['{online}', total],
    ['{total}', total],
    ['{webOnline}', web],
    ['{gameOnline}', game],
  ]) {
    rendered = rendered.replaceAll(k, String(v));
  }
  if (mode.value === 'suffix') {
    const sep = separator.value || ' · ';
    return '打机中' + sep + rendered;
  }
  return rendered;
});

async function load() {
  loading.value = true;
  loadErr.value = '';
  try {
    const r = await get('/api/dashboard/dynamic-status');
    if (r && r.error) throw new Error(String(r.error));
    enabled.value = !!r.enabled;
    mode.value = r.mode === 'suffix' ? 'suffix' : 'fixed';
    template.value = r.template || '';
    separator.value = r.separator || ' · ';
    onlineNow.value = r.onlineNow ?? null;
    lastSent.value = r.lastSent || '';
    loaded.value = true;
  } catch (e) {
    loadErr.value = String((e && e.message) || e);
    toast('加载失败：' + ((e && e.message) || e), 'error');
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (saving.value) return;
  const tpl = template.value.trim();
  // Backend setConfig silently falls back to defaults for empty template/separator,
  // so tell the user what will be substituted before submitting.
  if (!tpl) {
    toast('模板为空，将使用默认模板「在线 {total} 人」（清空不代表关闭，要关请关掉上方开关）', 'warn');
  } else {
    const unknown = unknownPlaceholders.value;
    if (unknown.length) {
      toast('检测到未识别的占位符：' + unknown.join('、') + '，保存时将按原样输出', 'warn');
    } else if (!PLACEHOLDERS.some((p) => tpl.includes(p.key))) {
      toast('模板建议包含占位符：{total} / {总在线} / {webOnline} / {gameOnline}（会替换为对应计数）', 'warn');
    }
  }
  if (!separator.value) {
    toast('分隔符为空，将使用默认值「 · 」', 'warn');
  }
  saving.value = true;
  let savedOk = false;
  try {
    const r = await post('/api/dashboard/dynamic-status', { enabled: enabled.value, mode: mode.value, template: tpl, separator: separator.value });
    if (!r || r.error || r.ok === false) throw new Error((r && r.error) || '服务端未确认');
    savedOk = true;
    const sr = (r && r.syncResult) || {};
    if (sr.action === 'synced') {
      toast(`已保存并同步状态：${sr.statusDescription}`, 'success');
      lastSent.value = sr.statusDescription || lastSent.value;
    } else if (sr.reason === 'unchanged') {
      toast('已保存（状态文本无变化，未提交 API）', 'info');
    } else if (sr.reason === 'cooldown') {
      toast('已保存；刚提交过状态，稍后自动同步', 'info');
    } else {
      toast('已保存', 'success');
    }
  } catch (e) {
    toast('保存失败：' + ((e && e.message) || e), 'error');
  } finally {
    saving.value = false;
    if (savedOk) await load();
  }
}

// Browser desktop notifications
async function toggleNotify(ev) {
  if (notifyBusy.value) return;
  const want = ev.target.checked;
  notifyBusy.value = true;
  try {
    if (want) {
      const msg = await enableNotifications();
      toast(msg, store.notifyEnabled ? 'success' : 'warn');
    } else {
      disableNotifications();
      toast('已关闭通知提醒', 'info');
    }
  } finally {
    notifyBusy.value = false;
    ev.target.checked = !!store.notifyEnabled;
  }
}

// Local UI cache reset: removes all app keys except theme preferences
async function resetLocalCache() {
  const ok = await confirm({
    message: '将清除本机保存的面板缓存（不影响主题偏好与服务器数据），下次打开会重新拉取。是否继续？',
    header: '重置本地缓存',
    acceptLabel: '清除',
  });
  if (!ok) return;
  try {
    const APP_PREFIXES = ['vrc.', 'vrc-', 'lv_', 'nt_', 'fv_', 'ws_', 'bh_', 'sv_', 'ga_'];
    const THEME_KEYS = new Set(['vrc.theme', 'vrc-theme']);
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || THEME_KEYS.has(k)) continue;
      if (k === 'vrc_notify' || APP_PREFIXES.some((p) => k.startsWith(p))) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
    if (keys.includes('vrc_notify')) disableNotifications();
    clearDashCache();
    toast(`已清除 ${keys.length} 项本地缓存`, 'success');
  } catch (e) {
    toast('清除失败：' + ((e && e.message) || e), 'error');
  }
}

onMounted(load);
</script>

<template>
  <div class="ui-page st" data-view-ready="settings">
    <UiPageHeader
      title="面板设置"
      icon="pi-cog"
      subtitle="外观主题、浏览器通知与 VRChat 动态状态轮播模板配置"
    />

    <section class="ui-card ui-section" aria-labelledby="st-look-title">
      <div class="ui-section-head">
        <h2 id="st-look-title" class="st-title"><i class="pi pi-palette" aria-hidden="true"></i> 外观与通知</h2>
        <span class="st-sub">界面配色立即生效并记住；通知与缓存仅作用于当前浏览器</span>
      </div>

      <div class="st-group">
        <span class="st-label" id="st-theme-lbl">外观主题</span>
        <div class="st-cards" role="radiogroup" aria-labelledby="st-theme-lbl">
          <label
            v-for="t in THEME_OPTIONS"
            :key="t.v"
            class="st-opt"
            :class="{ 'is-active': themePref === t.v }"
          >
            <input
              type="radio"
              name="vrc-theme-pref"
              class="st-sr"
              :value="t.v"
              :checked="themePref === t.v"
              @change="pickTheme(t.v)"
            />
            <span class="st-opt-top">
              <span class="st-opt-name"><i class="pi" :class="t.icon" aria-hidden="true"></i> {{ t.label }}</span>
              <i v-if="themePref === t.v" class="pi pi-check st-check" aria-hidden="true"></i>
            </span>
            <small class="st-opt-hint">{{ t.hint }}</small>
          </label>
        </div>
      </div>

      <div class="st-switch-row">
        <label class="st-switch">
          <input
            type="checkbox"
            class="st-sr"
            role="switch"
            :checked="store.notifyEnabled"
            :disabled="notifyBusy"
            @change="toggleNotify"
          />
          <span class="st-track" :class="{ on: store.notifyEnabled }" aria-hidden="true"><span class="st-knob"></span></span>
          <span class="st-switch-copy">
            <span class="st-switch-label">浏览器桌面通知</span>
            <span class="st-switch-hint">好友请求、邀请等通知到达时弹出系统通知（需浏览器授权）</span>
          </span>
        </label>
      </div>

      <div class="st-switch-row st-cache-row">
        <div class="st-switch-copy">
          <span class="st-switch-label">本地界面缓存</span>
          <span class="st-switch-hint">清除本机缓存的好友与面板快照，主题偏好会保留</span>
        </div>
        <UiButton variant="danger" icon="pi-trash" @click="resetLocalCache">重置缓存</UiButton>
      </div>
    </section>

    <section class="ui-card ui-section" aria-labelledby="st-status-title">
      <div class="ui-section-head">
        <h2 id="st-status-title" class="st-title"><i class="pi pi-sync" aria-hidden="true"></i> 动态状态轮播</h2>
        <span class="st-sub">根据在线好友数量自动更新自己的自定义状态（statusDescription）</span>
      </div>

      <UiStatePanel v-if="loading && !loaded" state="loading" compact title="正在加载动态状态配置…" />
      <UiStatePanel v-else-if="!loaded" state="error" compact :description="loadErr" @retry="load" />
      <template v-else>
        <div v-if="loadErr" class="st-warn" role="alert">
          <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
          <span>配置刷新失败，当前为上次加载的内容：{{ loadErr }}</span>
        </div>

        <div class="st-switch-row">
          <label class="st-switch">
            <input v-model="enabled" type="checkbox" class="st-sr" role="switch" />
            <span class="st-track" :class="{ on: enabled }" aria-hidden="true"><span class="st-knob"></span></span>
            <span class="st-switch-copy">
              <span class="st-switch-label">启用动态状态</span>
              <span class="st-switch-hint">开启后好友上下线时自动更新；状态种类（在线/忙碌等）保持不变，只改自定义文本</span>
            </span>
          </label>
        </div>

        <div class="st-group">
          <span class="st-label" id="st-mode-lbl">写入模式</span>
          <div class="st-cards" role="radiogroup" aria-labelledby="st-mode-lbl">
            <label
              v-for="m in MODE_OPTIONS"
              :key="m.v"
              class="st-opt"
              :class="{ 'is-active': mode === m.v }"
            >
              <input v-model="mode" type="radio" name="ds-mode" class="st-sr" :value="m.v" />
              <span class="st-opt-top">
                <span class="st-opt-name"><i class="pi" :class="m.icon" aria-hidden="true"></i> {{ m.label }}</span>
                <i v-if="mode === m.v" class="pi pi-check st-check" aria-hidden="true"></i>
              </span>
              <small class="st-opt-hint">{{ m.hint }}</small>
            </label>
          </div>
        </div>

        <div class="st-group">
          <div class="st-label-bar">
            <label class="st-label" for="ds-template">{{ mode === 'suffix' ? '后缀文本模板' : '状态文本模板' }}</label>
            <span class="st-count t-mono">{{ (template || '').length }} / 64</span>
          </div>
          <textarea
            id="ds-template"
            ref="tplInputRef"
            v-model="template"
            class="st-field st-textarea"
            rows="2"
            maxlength="64"
            :placeholder="mode === 'suffix' ? '在线 {total} 人（会接在你正文后面）' : '在线 {total} 人'"
            aria-label="状态文本模板"
          ></textarea>
          <div class="st-chips" role="group" aria-label="插入可用占位符">
            <span class="st-chips-lbl">快捷插入：</span>
            <button
              v-for="p in PLACEHOLDERS"
              :key="p.key"
              type="button"
              class="st-chip"
              :title="'插入 ' + p.key + '（' + p.desc + '）'"
              @click="insertPlaceholder(p.key)"
            >
              <code class="t-mono">{{ p.key }}</code>
              <span class="st-chip-desc">{{ p.desc }}</span>
            </button>
          </div>
          <div v-if="unknownPlaceholders.length" class="st-warn" role="status">
            <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
            <span>未识别占位符：{{ unknownPlaceholders.join('、') }}</span>
          </div>
          <div class="st-preview">
            <span class="st-preview-lbl">效果预览</span>
            <span class="st-preview-pill">{{ previewText }}</span>
          </div>
          <small class="st-hint">最长 64 字符（「保留正文加后缀」模式下超长时先截正文、保住计数）。频繁变更受 VRChat 接口限频，引擎内置 65 秒冷却、文本无变化不提交。</small>
        </div>

        <div v-if="mode === 'suffix'" class="st-group">
          <label class="st-label" for="ds-sep">分隔符</label>
          <input id="ds-sep" v-model="separator" class="st-field st-field-short" maxlength="4" placeholder=" · " />
          <small class="st-hint">正文与后缀之间的连接符，默认「 · 」（两边各一个空格，最多 4 字符）。</small>
        </div>

        <div class="st-meta">
          <UiBadge tone="neutral">当前在线好友：{{ onlineNow ?? '—' }}</UiBadge>
          <UiBadge v-if="lastSent" tone="info">最近提交：{{ lastSent }}</UiBadge>
        </div>

        <div class="ui-toolbar-row">
          <UiButton variant="primary" icon="pi-check" :loading="saving" @click="save">保存并同步</UiButton>
          <UiButton icon="pi-refresh" :loading="loading" @click="load">刷新配置</UiButton>
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.st { max-width: 860px; }
.st > .ui-card { gap: 14px; }
.st-title { margin: 0; font-size: 14px; font-weight: 700; display: flex; align-items: center; gap: 6px; }
.st-title .pi { color: var(--accent); }
.st-sub { font-size: 11.5px; color: var(--text-dim); }
.st-group { display: flex; flex-direction: column; gap: 8px; }
.st-label { font-size: 12.5px; font-weight: 600; color: var(--text); }
.st-label-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.st-count { font-size: 11px; color: var(--text-dim); }
.st-hint { font-size: 11px; color: var(--text-dim); line-height: 1.6; }
.st-sr { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }

.st-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }
.st-opt {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  cursor: pointer;
  transition: border-color 0.14s, background 0.14s;
}
.st-opt:hover { border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); }
.st-opt:has(.st-sr:focus-visible) { outline: 2px solid var(--accent); outline-offset: 1px; }
.st-opt.is-active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, var(--surface-2));
}
.st-opt-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.st-opt-name { font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; }
.st-opt-name .pi { color: var(--accent); }
.st-check { color: var(--accent); font-size: 12px; }
.st-opt-hint { font-size: 11.5px; color: var(--text-dim); line-height: 1.5; }

.st-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border-soft);
}
.st-cache-row { flex-wrap: wrap; }
.st-switch { display: flex; align-items: center; gap: 12px; cursor: pointer; min-width: 0; position: relative; }
.st-switch-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.st-switch-label { font-size: 13px; font-weight: 600; }
.st-switch-hint { font-size: 11.5px; color: var(--text-dim); line-height: 1.5; }
.st-track {
  flex: none;
  position: relative;
  width: 38px;
  height: 22px;
  border-radius: 999px;
  background: var(--surface-3);
  border: 1px solid var(--border);
  transition: background 0.14s, border-color 0.14s;
}
.st-track.on { background: var(--accent-solid); border-color: var(--accent-solid); }
.st-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--on-accent);
  box-shadow: 0 1px 3px var(--shadow-soft);
  transition: transform 0.14s;
}
.st-track.on .st-knob { transform: translateX(16px); }
.st-switch:has(.st-sr:focus-visible) .st-track { outline: 2px solid var(--accent); outline-offset: 2px; }

.st-field {
  width: 100%;
  padding: 8px 10px;
  font: inherit;
  font-size: 13px;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  transition: border-color 0.14s, box-shadow 0.14s;
}
.st-field:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent);
}
.st-textarea { resize: vertical; min-height: 56px; line-height: 1.5; }
.st-field-short { width: 96px; }

.st-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.st-chips-lbl { font-size: 11.5px; color: var(--text-dim); }
.st-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  font: inherit;
  font-size: 11.5px;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 999px;
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}
.st-chip:hover { border-color: var(--accent); color: var(--accent); }
.st-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.st-chip code { font-size: 11.5px; }
.st-chip-desc { color: var(--text-dim); font-size: 11px; }

.st-preview {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: var(--surface-2);
  border: 1px dashed var(--border);
  border-radius: var(--r-sm);
}
.st-preview-lbl { font-size: 11.5px; color: var(--text-dim); flex: none; }
.st-preview-pill {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--accent);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.st-meta { display: flex; flex-wrap: wrap; gap: 8px; }
.st-warn {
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
</style>
