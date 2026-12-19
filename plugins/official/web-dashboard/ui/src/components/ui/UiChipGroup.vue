<script setup>
const props = defineProps({
  modelValue: { type: [String, Number, Array], default: '' },
  options: { type: Array, default: () => [] },
  multiple: { type: Boolean, default: false },
  allValue: { type: String, default: 'all' },
  ariaLabel: { type: String, default: '筛选条件' },
});

const emit = defineEmits(['update:modelValue']);

function toIconClass(name) {
  if (!name) return '';
  return name.startsWith('pi ') ? name : `pi ${name}`;
}

function isSelected(opt) {
  if (!props.multiple) {
    return props.modelValue === opt.value;
  }
  const arr = Array.isArray(props.modelValue) ? props.modelValue : [];
  if (opt.value === props.allValue) {
    return arr.length === 0 || arr.includes(props.allValue);
  }
  return arr.includes(opt.value);
}

function toggle(opt) {
  if (!props.multiple) {
    emit('update:modelValue', opt.value);
    return;
  }
  if (opt.value === props.allValue) {
    emit('update:modelValue', []);
    return;
  }
  const current = Array.isArray(props.modelValue)
    ? props.modelValue.filter((v) => v !== props.allValue)
    : [];
  const exists = current.includes(opt.value);
  const next = exists ? current.filter((v) => v !== opt.value) : [...current, opt.value];
  emit('update:modelValue', next);
}
</script>

<template>
  <div class="ui-chip-group ui-scroll-x" role="group" :aria-label="ariaLabel">
    <button
      v-for="opt in options"
      :key="String(opt.value)"
      type="button"
      class="ui-chip"
      :class="{ 'is-active': isSelected(opt) }"
      :aria-pressed="isSelected(opt)"
      @click="toggle(opt)"
    >
      <i v-if="opt.icon" :class="toIconClass(opt.icon)" aria-hidden="true"></i>
      <span>{{ opt.label }}</span>
      <span v-if="opt.count !== undefined && opt.count !== null" class="ui-chip__cnt t-num">{{ opt.count }}</span>
    </button>
  </div>
</template>

<style scoped>
.ui-chip-group {
  flex-wrap: nowrap;
  padding: 2px 0;
}

.ui-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-dim);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  flex: none;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.ui-chip:hover {
  border-color: var(--border-strong);
  color: var(--text);
  background: var(--surface-2);
}
.ui-chip.is-active {
  background: color-mix(in srgb, var(--accent) 16%, var(--surface-2));
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  color: var(--text);
  font-weight: 600;
}
.ui-chip.is-active .pi {
  color: var(--accent);
}
.ui-chip__cnt {
  font-size: 10.5px;
  color: var(--text-dim);
}
.ui-chip.is-active .ui-chip__cnt {
  color: var(--text-2);
}

@media (max-width: 860px) {
  .ui-chip {
    height: 34px;
    padding: 0 13px;
    font-size: 12.5px;
  }
}
</style>
