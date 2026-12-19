<script setup>
import { computed } from 'vue';

const props = defineProps({
  label: { type: String, required: true },
  value: { type: [String, Number], required: true },
  sub: { type: String, default: '' },
  icon: { type: String, default: '' },
  tone: { type: String, default: 'neutral' },
});

const iconClass = computed(() => {
  if (!props.icon) return '';
  return props.icon.startsWith('pi ') ? props.icon : `pi ${props.icon}`;
});
</script>

<template>
  <div class="ui-stat" :class="`ui-stat--${tone}`">
    <div class="ui-stat__head">
      <span class="ui-stat__label">{{ label }}</span>
      <span v-if="iconClass" class="ui-stat__icon" aria-hidden="true">
        <i :class="iconClass"></i>
      </span>
    </div>
    <div class="ui-stat__value t-num">{{ value }}</div>
    <div v-if="sub" class="ui-stat__sub">{{ sub }}</div>
  </div>
</template>

<style scoped>
.ui-stat {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  min-width: 0;
  transition: border-color 0.14s ease;
}
.ui-stat:hover {
  border-color: var(--border-strong);
}

.ui-stat__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ui-stat__label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-dim);
}
.ui-stat__icon {
  width: 24px;
  height: 24px;
  border-radius: var(--r-xs);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  background: var(--surface-2);
  color: var(--text-dim);
  flex: none;
}

.ui-stat--accent .ui-stat__icon {
  background: color-mix(in srgb, var(--accent) 14%, var(--surface));
  color: var(--accent);
}
.ui-stat--info .ui-stat__icon {
  background: color-mix(in srgb, var(--info) 14%, var(--surface));
  color: var(--info);
}
.ui-stat--success .ui-stat__icon {
  background: color-mix(in srgb, var(--ok) 14%, var(--surface));
  color: var(--ok);
}
.ui-stat--warn .ui-stat__icon {
  background: color-mix(in srgb, var(--warn) 14%, var(--surface));
  color: var(--warn);
}
.ui-stat--danger .ui-stat__icon {
  background: color-mix(in srgb, var(--danger) 14%, var(--surface));
  color: var(--danger);
}

.ui-stat__value {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--text);
}
.ui-stat__sub {
  font-size: 11.5px;
  color: var(--text-dim);
}
</style>
