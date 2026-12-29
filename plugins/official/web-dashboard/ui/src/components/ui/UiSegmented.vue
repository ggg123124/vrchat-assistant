<script setup>
import { ref } from 'vue';

const props = defineProps({
  modelValue: { type: [String, Number, Boolean], default: '' },
  options: { type: Array, default: () => [] },
  size: { type: String, default: 'sm' },
  ariaLabel: { type: String, default: '分段切换' },
});

const emit = defineEmits(['update:modelValue']);
const tabRefs = ref([]);

function toIconClass(name) {
  if (!name) return '';
  return name.startsWith('pi ') ? name : `pi ${name}`;
}

function select(opt) {
  if (opt.disabled) return;
  emit('update:modelValue', opt.value);
}

function onKeydown(e, idx) {
  const opts = props.options || [];
  if (!opts.length) return;
  let step = 0;
  if (e.key === 'ArrowRight') step = 1;
  else if (e.key === 'ArrowLeft') step = -1;
  else if (e.key === 'Home') step = -idx;
  else if (e.key === 'End') step = opts.length - 1 - idx;
  else return;

  e.preventDefault();
  let next = idx;
  if (e.key === 'Home' || e.key === 'End') {
    next = Math.max(0, Math.min(opts.length - 1, idx + step));
    const dir = e.key === 'Home' ? 1 : -1;
    while (opts[next]?.disabled && next >= 0 && next < opts.length) {
      next += dir;
    }
  } else {
    for (let i = 1; i <= opts.length; i++) {
      const cand = (idx + step * i + opts.length) % opts.length;
      if (!opts[cand]?.disabled) {
        next = cand;
        break;
      }
    }
  }
  const target = opts[next];
  if (target && !target.disabled) {
    emit('update:modelValue', target.value);
    tabRefs.value[next]?.focus();
  }
}
</script>

<template>
  <div
    class="ui-seg"
    :class="`ui-seg--${size}`"
    role="tablist"
    :aria-label="ariaLabel"
  >
    <button
      v-for="(opt, idx) in options"
      :key="String(opt.value)"
      :ref="(el) => { if (el) tabRefs[idx] = el; }"
      type="button"
      role="tab"
      class="ui-seg__tab"
      :class="{ 'is-active': modelValue === opt.value }"
      :aria-selected="modelValue === opt.value"
      :tabindex="modelValue === opt.value ? 0 : -1"
      :disabled="opt.disabled"
      @click="select(opt)"
      @keydown="onKeydown($event, idx)"
    >
      <i v-if="opt.icon" :class="toIconClass(opt.icon)" aria-hidden="true"></i>
      <span>{{ opt.label }}</span>
      <span v-if="opt.count !== undefined && opt.count !== null" class="ui-seg__cnt t-num">{{ opt.count }}</span>
    </button>
  </div>
</template>

<style scoped>
.ui-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  flex: none;
  align-self: flex-start;
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}
.ui-seg::-webkit-scrollbar {
  display: none;
}

.ui-seg__tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-dim);
  font-family: inherit;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  border-radius: var(--r-xs);
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}
.ui-seg--sm .ui-seg__tab {
  height: 26px;
  padding: 0 10px;
  font-size: 12px;
}
.ui-seg--md .ui-seg__tab {
  height: 32px;
  padding: 0 14px;
  font-size: 12.5px;
}

.ui-seg__tab:not(:disabled):hover {
  color: var(--text);
}
.ui-seg__tab:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ui-seg__tab.is-active {
  background: var(--surface);
  color: var(--text);
  border-color: var(--border-strong);
  box-shadow: 0 1px 2px var(--shadow-soft);
}
.ui-seg__cnt {
  font-size: 11px;
  color: var(--text-dim);
  font-weight: 600;
}
.ui-seg__tab.is-active .ui-seg__cnt {
  color: var(--accent);
}
</style>
