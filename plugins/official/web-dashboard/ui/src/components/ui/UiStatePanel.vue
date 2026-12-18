<script setup>
import { computed } from 'vue';
import UiButton from './UiButton.vue';

const props = defineProps({
  state: { type: String, default: 'empty' },
  title: { type: String, default: '' },
  description: { type: String, default: '' },
  icon: { type: String, default: '' },
  retryLabel: { type: String, default: '重试' },
  compact: { type: Boolean, default: false },
});

const emit = defineEmits(['retry']);

const resolvedIcon = computed(() => {
  if (props.state === 'loading') return 'pi pi-spin pi-spinner';
  if (props.icon) return props.icon.startsWith('pi ') ? props.icon : `pi ${props.icon}`;
  if (props.state === 'error') return 'pi pi-exclamation-triangle';
  return 'pi pi-inbox';
});

const resolvedTitle = computed(() => {
  if (props.title) return props.title;
  if (props.state === 'loading') return '加载中...';
  if (props.state === 'error') return '加载失败';
  return '暂无数据';
});
</script>

<template>
  <div
    class="ui-state"
    :class="[`ui-state--${state}`, { 'is-compact': compact }]"
    :role="state === 'error' ? 'alert' : 'status'"
  >
    <span class="ui-state__ico" aria-hidden="true">
      <i :class="resolvedIcon"></i>
    </span>
    <p class="ui-state__title">{{ resolvedTitle }}</p>
    <p v-if="description" class="ui-state__desc">{{ description }}</p>
    <div v-if="$slots.default" class="ui-state__body">
      <slot />
    </div>
    <div v-if="$slots.actions || state === 'error'" class="ui-state__actions">
      <slot name="actions">
        <UiButton
          v-if="state === 'error'"
          variant="outline"
          size="sm"
          icon="pi-refresh"
          @click="emit('retry')"
        >
          {{ retryLabel }}
        </UiButton>
      </slot>
    </div>
  </div>
</template>

<style scoped>
.ui-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 44px 20px;
  border: 1px dashed var(--border);
  border-radius: var(--r-lg);
  background: var(--surface);
  color: var(--text-dim);
}
.ui-state.is-compact {
  padding: 24px 16px;
  gap: 6px;
}

.ui-state__ico {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: var(--surface-2);
  border: 1px solid var(--border);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  color: var(--text-dim);
}
.ui-state--error .ui-state__ico {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 36%, var(--border));
  background: color-mix(in srgb, var(--danger) 10%, var(--surface));
}
.ui-state--loading .ui-state__ico {
  color: var(--accent);
}

.ui-state__title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
}
.ui-state__desc {
  margin: 0;
  max-width: 420px;
  font-size: 12px;
  color: var(--text-dim);
  line-height: 1.5;
}
.ui-state__body {
  font-size: 12px;
  color: var(--text-2);
}
.ui-state__actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 4px;
  flex-wrap: wrap;
}
</style>
