<script setup>
import { computed, onMounted, ref } from 'vue';

const props = defineProps({
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '搜索...' },
  loading: { type: Boolean, default: false },
  clearable: { type: Boolean, default: true },
  shortcut: { type: String, default: '' },
  ariaLabel: { type: String, default: '' },
  autofocus: { type: Boolean, default: false },
  icon: { type: String, default: 'pi-search' },
  size: { type: String, default: 'sm' },
});

const emit = defineEmits(['update:modelValue', 'submit', 'clear']);
const inputRef = ref(null);

const iconClass = computed(() => {
  if (props.loading) return 'pi pi-spin pi-spinner';
  if (!props.icon) return 'pi pi-search';
  return props.icon.startsWith('pi ') ? props.icon : `pi ${props.icon}`;
});

function onInput(e) {
  emit('update:modelValue', e.target.value);
}

function clear() {
  emit('update:modelValue', '');
  emit('clear');
  inputRef.value?.focus();
}

function onSubmit() {
  emit('submit', props.modelValue);
}

onMounted(() => {
  if (props.autofocus) {
    inputRef.value?.focus();
  }
});

defineExpose({
  focus: () => inputRef.value?.focus(),
  blur: () => inputRef.value?.blur(),
});
</script>

<template>
  <div class="ui-search-box" :class="`ui-search-box--${size}`">
    <i :class="iconClass" class="ui-search-box__ico" aria-hidden="true"></i>
    <input
      ref="inputRef"
      type="text"
      class="ui-search-field search-input"
      :value="modelValue"
      :placeholder="placeholder"
      :aria-label="ariaLabel || placeholder"
      @input="onInput"
      @keydown.enter="onSubmit"
    />
    <kbd v-if="shortcut && !modelValue" class="ui-search-box__kbd t-mono">{{ shortcut }}</kbd>
    <button
      v-if="clearable && modelValue"
      type="button"
      class="ui-search-box__clear"
      aria-label="清空搜索"
      @click="clear"
    >
      <i class="pi pi-times" aria-hidden="true"></i>
    </button>
  </div>
</template>

<style scoped>
.ui-search-box {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  min-width: 0;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.ui-search-box--sm {
  height: 32px;
  min-height: 32px;
  max-height: 32px;
}
.ui-search-box--md {
  height: 38px;
  min-height: 38px;
  max-height: 38px;
}
.ui-search-box:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent);
}

.ui-search-box__ico {
  font-size: 12.5px;
  color: var(--text-dim);
  flex: none;
}

.ui-search-field {
  flex: 1;
  min-width: 0;
  width: 100%;
  height: 100%;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
}
.ui-search-field::placeholder {
  color: var(--text-dim);
  opacity: 0.85;
}
.ui-search-field:focus-visible {
  outline: none;
}

.ui-search-box__kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: var(--r-xs);
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--text-dim);
  font-size: 11px;
  line-height: 1;
  flex: none;
}

.ui-search-box__clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
  flex: none;
  transition: background 0.12s ease, color 0.12s ease;
}
.ui-search-box__clear:hover {
  background: var(--surface-3);
  color: var(--text);
}
.ui-search-box__clear .pi {
  font-size: 11px;
}
</style>
