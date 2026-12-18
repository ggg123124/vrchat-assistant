<script setup>
import { computed } from 'vue';

const props = defineProps({
  tone: { type: String, default: 'neutral' },
  icon: { type: String, default: '' },
  dot: { type: Boolean, default: false },
  mono: { type: Boolean, default: false },
  size: { type: String, default: 'xs' },
});

const iconClass = computed(() => {
  if (!props.icon) return '';
  return props.icon.startsWith('pi ') ? props.icon : `pi ${props.icon}`;
});
</script>

<template>
  <span
    class="ui-badge"
    :class="[
      `ui-badge--${tone}`,
      `ui-badge--${size}`,
      { 't-mono': mono },
    ]"
  >
    <span v-if="dot" class="ui-badge__dot" aria-hidden="true"></span>
    <i v-if="iconClass" :class="iconClass" aria-hidden="true"></i>
    <slot />
  </span>
</template>

<style scoped>
.ui-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text-2);
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.ui-badge--xs {
  height: 20px;
  padding: 0 7px;
  font-size: 11px;
}
.ui-badge--sm {
  height: 24px;
  padding: 0 9px;
  font-size: 12px;
}

.ui-badge__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}

.ui-badge--neutral {
  background: var(--surface-2);
  border-color: var(--border);
  color: var(--text-2);
}
.ui-badge--accent {
  background: color-mix(in srgb, var(--accent) 14%, var(--surface));
  border-color: color-mix(in srgb, var(--accent) 36%, var(--border));
  color: var(--accent);
}
.ui-badge--info {
  background: color-mix(in srgb, var(--info) 14%, var(--surface));
  border-color: color-mix(in srgb, var(--info) 36%, var(--border));
  color: var(--info);
}
.ui-badge--success {
  background: color-mix(in srgb, var(--ok) 14%, var(--surface));
  border-color: color-mix(in srgb, var(--ok) 36%, var(--border));
  color: var(--ok);
}
.ui-badge--warn {
  background: color-mix(in srgb, var(--warn) 14%, var(--surface));
  border-color: color-mix(in srgb, var(--warn) 36%, var(--border));
  color: var(--warn);
}
.ui-badge--danger {
  background: color-mix(in srgb, var(--danger) 14%, var(--surface));
  border-color: color-mix(in srgb, var(--danger) 36%, var(--border));
  color: var(--danger);
}
.ui-badge--star {
  background: color-mix(in srgb, var(--star) 14%, var(--surface));
  border-color: color-mix(in srgb, var(--star) 38%, var(--border));
  color: var(--star);
}
</style>
