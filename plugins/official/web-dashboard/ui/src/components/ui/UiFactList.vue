<script setup>
import { computed } from 'vue';
import { copyText } from '../../store.js';
import { safeHttpUrl } from '../../utils.js';

const props = defineProps({
  items: { type: Array, default: () => [] },
  columns: { type: [Number, String], default: 2 },
});

const emit = defineEmits(['item-click']);

const colsClass = computed(() => {
  const cols = Number(props.columns) || 2;
  const clamped = Math.max(1, Math.min(3, cols));
  return `ui-facts--cols-${clamped}`;
});

function handleCopy(item) {
  if (item.value === undefined || item.value === null || item.value === '') return;
  copyText(String(item.value));
}

function handleClick(item) {
  emit('item-click', item);
}

function safeHref(item) {
  return item && item.href ? safeHttpUrl(item.href) : '';
}
</script>

<template>
  <dl class="ui-facts" :class="colsClass">
    <div v-for="(item, idx) in items" :key="`${item.label}-${idx}`" class="ui-fact">
      <dt class="ui-fact__label">{{ item.label }}</dt>
      <dd class="ui-fact__val" :class="{ 't-mono': item.mono }">
        <a
          v-if="safeHref(item)"
          :href="safeHref(item)"
          target="_blank"
          rel="noopener noreferrer"
          class="ui-fact__link"
        >
          {{ item.linkText || item.value || '—' }}
        </a>
        <span v-else-if="item.href" class="t-num">{{ item.linkText || item.value || '—' }}</span>
        <button
          v-else-if="item.linkText"
          type="button"
          class="ui-fact__btn-link"
          @click="handleClick(item)"
        >
          {{ item.linkText }}
        </button>
        <span v-else class="t-num">{{ item.value ?? '—' }}</span>

        <button
          v-if="item.copyable && item.value !== undefined && item.value !== null && item.value !== ''"
          type="button"
          class="ui-fact__copy"
          :aria-label="`复制${item.label}`"
          :title="`复制${item.label}`"
          @click="handleCopy(item)"
        >
          <i class="pi pi-copy" aria-hidden="true"></i>
        </button>
      </dd>
    </div>
  </dl>
</template>

<style scoped>
.ui-facts {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 18px;
}
.ui-facts--cols-1 {
  grid-template-columns: minmax(0, 1fr);
}
.ui-facts--cols-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.ui-facts--cols-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.ui-fact {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 0;
  border-bottom: 1px dashed var(--border-soft);
  min-width: 0;
}
.ui-fact__label {
  color: var(--text-dim);
  font-size: 12px;
  flex: none;
}
.ui-fact__val {
  margin: 0;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
  text-align: right;
  font-size: 12.5px;
  color: var(--text);
  word-break: break-word;
}
.ui-fact__link {
  color: var(--accent);
}
.ui-fact__btn-link {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--accent);
  font-family: inherit;
  font-size: inherit;
  cursor: pointer;
  text-align: right;
}
.ui-fact__btn-link:hover {
  text-decoration: underline;
}

.ui-fact__copy {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
  flex: none;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
.ui-fact__copy:hover {
  background: var(--surface-2);
  border-color: var(--border);
  color: var(--text);
}
.ui-fact__copy .pi {
  font-size: 11px;
}

@media (max-width: 640px) {
  .ui-facts {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
