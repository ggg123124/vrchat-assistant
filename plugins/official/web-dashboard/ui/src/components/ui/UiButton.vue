<script setup>
import { computed, useSlots } from 'vue';

const props = defineProps({
  variant: { type: String, default: 'secondary' },
  size: { type: String, default: 'sm' },
  icon: { type: String, default: '' },
  iconRight: { type: String, default: '' },
  loading: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  active: { type: Boolean, default: false },
  toggle: { type: Boolean, default: false },
  block: { type: Boolean, default: false },
  type: { type: String, default: 'button' },
  title: { type: String, default: '' },
  ariaLabel: { type: String, default: '' },
});

const slots = useSlots();

function toIconClass(name) {
  if (!name) return '';
  return name.startsWith('pi ') ? name : `pi ${name}`;
}

const isIconOnly = computed(() => !slots.default && (Boolean(props.icon) || props.loading));
const leftIconClass = computed(() => (props.loading ? 'pi pi-spin pi-spinner' : toIconClass(props.icon)));
const rightIconClass = computed(() => toIconClass(props.iconRight));
</script>

<template>
  <button
    :type="type"
    class="ui-btn"
    :class="[
      `ui-btn--${variant}`,
      `ui-btn--${size}`,
      {
        'is-active': active,
        'is-block': block,
        'is-loading': loading,
        'is-icon-only': isIconOnly,
      },
    ]"
    :disabled="disabled || loading"
    :title="title || undefined"
    :aria-label="ariaLabel || title || undefined"
    :aria-busy="loading || undefined"
    :aria-pressed="(toggle || active) ? String(!!active) : undefined"
  >
    <i v-if="leftIconClass" :class="leftIconClass" aria-hidden="true"></i>
    <span v-if="$slots.default" class="ui-btn__label"><slot /></span>
    <i v-if="rightIconClass && !loading" :class="rightIconClass" aria-hidden="true"></i>
  </button>
</template>

<style scoped>
.ui-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  font-family: inherit;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  flex: none;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}
.ui-btn:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}

.ui-btn--xs {
  height: 26px;
  min-height: 26px;
  max-height: 26px;
  padding: 0 9px;
  font-size: 11.5px;
  border-radius: var(--r-xs);
}
.ui-btn--sm {
  height: 32px;
  min-height: 32px;
  max-height: 32px;
  padding: 0 12px;
  font-size: 12.5px;
}
.ui-btn--md {
  height: 38px;
  min-height: 38px;
  max-height: 38px;
  padding: 0 16px;
  font-size: 13px;
}

.ui-btn--xs.is-icon-only {
  width: 26px;
  padding: 0;
}
.ui-btn--sm.is-icon-only {
  width: 32px;
  padding: 0;
}
.ui-btn--md.is-icon-only {
  width: 38px;
  padding: 0;
}

.ui-btn.is-block {
  width: 100%;
  flex: 1 1 auto;
}

.ui-btn--primary {
  background: var(--accent-solid);
  border-color: var(--accent-solid);
  color: var(--on-accent);
  box-shadow: 0 1px 2px var(--shadow-soft);
}
.ui-btn--primary:not(:disabled):hover {
  background: color-mix(in srgb, var(--accent) 85%, var(--accent-solid));
  border-color: var(--accent);
}

.ui-btn--secondary {
  background: var(--surface-2);
  border-color: var(--border);
  color: var(--text);
}
.ui-btn--secondary:not(:disabled):hover {
  background: var(--surface-3);
  border-color: var(--border-strong);
}

.ui-btn--outline {
  background: transparent;
  border-color: var(--border-strong);
  color: var(--text);
}
.ui-btn--outline:not(:disabled):hover {
  background: var(--surface-2);
  border-color: var(--accent);
}

.ui-btn--ghost {
  background: transparent;
  border-color: transparent;
  color: var(--text-dim);
}
.ui-btn--ghost:not(:disabled):hover {
  background: var(--surface-2);
  color: var(--text);
}

.ui-btn--danger {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border-color: color-mix(in srgb, var(--danger) 36%, var(--border));
  color: var(--danger);
}
.ui-btn--danger:not(:disabled):hover {
  background: color-mix(in srgb, var(--danger) 20%, transparent);
  border-color: var(--danger);
}

.ui-btn.is-active {
  background: color-mix(in srgb, var(--accent) 14%, var(--surface-2));
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  color: var(--accent);
}
.ui-btn--primary.is-active {
  background: var(--accent-solid);
  border-color: var(--accent);
  color: var(--on-accent);
}

.ui-btn__label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>
