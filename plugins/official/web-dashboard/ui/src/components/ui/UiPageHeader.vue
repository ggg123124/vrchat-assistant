<script setup>
import { computed } from 'vue';
import UiBadge from './UiBadge.vue';

const props = defineProps({
  title: { type: String, required: true },
  subtitle: { type: String, default: '' },
  icon: { type: String, default: '' },
  badge: { type: [String, Number], default: null },
  loading: { type: Boolean, default: false },
});

const iconClass = computed(() => {
  if (!props.icon) return '';
  return props.icon.startsWith('pi ') ? props.icon : `pi ${props.icon}`;
});

const hasBadge = computed(() => props.badge !== null && props.badge !== undefined && props.badge !== '');
</script>

<template>
  <header class="ui-page-header">
    <div class="ui-page-header__top">
      <div class="ui-page-header__left">
        <span v-if="iconClass || loading" class="ui-page-header__icon" aria-hidden="true">
          <i :class="loading ? 'pi pi-spin pi-spinner' : iconClass"></i>
        </span>
        <div class="ui-page-header__titles">
          <div class="ui-page-header__title-row">
            <h1 class="ui-page-header__title">{{ title }}</h1>
            <UiBadge v-if="hasBadge" tone="neutral" mono size="xs">{{ badge }}</UiBadge>
          </div>
          <p v-if="subtitle" class="ui-page-header__sub">{{ subtitle }}</p>
        </div>
      </div>
      <div v-if="$slots.actions" class="ui-page-header__actions">
        <slot name="actions" />
      </div>
    </div>
    <div v-if="$slots.toolbar" class="ui-toolbar">
      <slot name="toolbar" />
    </div>
  </header>
</template>

<style scoped>
.ui-page-header {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.ui-page-header__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.ui-page-header__left {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
.ui-page-header__icon {
  width: 30px;
  height: 30px;
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--accent) 14%, var(--surface-2));
  border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  flex: none;
  margin-top: 1px;
}
.ui-page-header__titles {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ui-page-header__title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ui-page-header__title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--text);
}
.ui-page-header__sub {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-dim);
  line-height: 1.4;
}
.ui-page-header__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}
</style>
