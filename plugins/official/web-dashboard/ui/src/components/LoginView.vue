<script setup>
import { ref, watch } from 'vue';
import { setToken, verifyToken } from '../api.js';
import UiButton from './ui/UiButton.vue';
import UiBadge from './ui/UiBadge.vue';

// The parent passes the reason an auth probe failed so the form can explain it on arrival.
const props = defineProps({ initialError: { type: String, default: '' } });
const token = ref('');
const showPwd = ref(false);
const error = ref(props.initialError || '');
const loading = ref(false);

// Follow later updates from the parent, but never overwrite an error the user already triggered.
watch(() => props.initialError, (v) => {
  if (v && !error.value) error.value = v;
});

async function submit() {
  const t = token.value.trim();
  if (!t) { error.value = '请输入访问令牌'; return; }
  loading.value = true;
  error.value = '';
  try {
    // Verify against a protected dashboard route: the decision must rely on the HTTP status,
    // not on the VRChat account login state reported by /health.
    const ok = await verifyToken(t);
    if (ok) {
      setToken(t);
      location.reload();
      return;
    }
    error.value = '令牌无效，请检查后重试';
  } catch (e) {
    error.value = '无法连接服务，请确认服务已启动（' + ((e && e.message) || e) + '）';
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="login-wrap">
    <main class="login-card" aria-labelledby="login-title">
      <div class="login-logo" aria-hidden="true"><i class="pi pi-shield"></i></div>
      <div class="login-pill-wrap">
        <UiBadge tone="accent" icon="pi-lock">访问鉴权</UiBadge>
      </div>
      <h1 id="login-title" class="login-title">VRChat Assistant</h1>
      <p class="login-sub">输入访问令牌以进入监控面板</p>

      <form class="login-form" @submit.prevent="submit">
        <label class="login-label" for="login-token">访问令牌</label>
        <div class="login-input-row">
          <i class="pi pi-key login-ico" aria-hidden="true"></i>
          <input
            id="login-token"
            v-model="token"
            :type="showPwd ? 'text' : 'password'"
            class="login-input"
            placeholder="粘贴 VRC_MONITOR_AUTH_TOKEN"
            autocomplete="off"
            spellcheck="false"
          />
          <button
            type="button"
            class="login-eye"
            :title="showPwd ? '隐藏令牌' : '显示令牌'"
            :aria-label="showPwd ? '隐藏令牌' : '显示令牌'"
            :aria-pressed="showPwd"
            @click="showPwd = !showPwd"
          >
            <i :class="showPwd ? 'pi pi-eye-slash' : 'pi pi-eye'" aria-hidden="true"></i>
          </button>
        </div>

        <div v-if="error" class="login-error" role="alert">
          <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
          <span>{{ error }}</span>
        </div>

        <UiButton
          type="submit"
          variant="primary"
          size="md"
          block
          icon="pi-sign-in"
          :loading="loading"
          :disabled="!token.trim()"
        >{{ loading ? '验证中…' : '登录' }}</UiButton>
      </form>

      <p class="login-hint">
        <i class="pi pi-info-circle" aria-hidden="true"></i>
        <span>令牌仅保存在本机 sessionStorage，关闭页面自动清除；不会写入地址栏。</span>
      </p>
    </main>
  </div>
</template>

<style scoped>
.login-wrap {
  min-height: 100dvh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background:
    radial-gradient(circle at 50% 18%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 60%),
    var(--bg);
}
.login-card {
  width: min(400px, 92vw);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-xl);
  padding: 34px 28px 26px;
  box-shadow: 0 18px 48px var(--shadow-soft);
}
.login-logo {
  width: 52px;
  height: 52px;
  margin: 0 auto 12px;
  border-radius: var(--r-lg);
  background: color-mix(in srgb, var(--accent) 16%, var(--surface-2));
  border: 1px solid color-mix(in srgb, var(--accent) 34%, var(--border));
  color: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 24px;
}
.login-pill-wrap { display: flex; justify-content: center; margin-bottom: 10px; }
.login-title { text-align: center; font-size: 18px; font-weight: 700; margin: 0 0 4px; color: var(--text); }
.login-sub { text-align: center; font-size: 12px; color: var(--text-dim); margin: 0 0 22px; }
.login-form { display: flex; flex-direction: column; gap: 12px; }
.login-label { font-size: 12px; font-weight: 600; color: var(--text-2); }
.login-input-row { position: relative; display: flex; align-items: center; }
.login-ico {
  position: absolute;
  left: 12px;
  color: var(--text-dim);
  font-size: 14px;
  pointer-events: none;
  transition: color 0.14s ease;
}
.login-input-row:focus-within .login-ico { color: var(--accent); }
.login-input {
  flex: 1;
  min-width: 0;
  height: 44px;
  padding: 0 46px 0 36px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  color: var(--text);
  font-size: 14px;
  font-family: var(--font-mono);
  outline: none;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.login-input:focus { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 20%, transparent); }
.login-input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.login-eye {
  position: absolute;
  right: 6px;
  width: 36px;
  height: 36px;
  background: none;
  border: none;
  color: var(--text-dim);
  cursor: pointer;
  border-radius: var(--r-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: color 0.12s ease, background 0.12s ease;
}
.login-eye:hover { color: var(--text); background: var(--surface-3); }
.login-error {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  background: color-mix(in srgb, var(--danger) 12%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--danger) 34%, var(--border));
  border-radius: var(--r-sm);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
}
.login-error .pi { margin-top: 2px; flex: none; }
.login-hint {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 18px 0 0;
  font-size: 11px;
  color: var(--text-dim);
  line-height: 1.5;
}
.login-hint .pi { margin-top: 2px; flex: none; }
</style>
