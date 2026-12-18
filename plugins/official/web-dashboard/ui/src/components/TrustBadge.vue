<script setup>
// Trust rank pill: outlined badge with a shield icon and the rank name.
// The rank is always spelled out as text, so color is never the only signal.
import { computed } from 'vue';
import { trustColor, trustName } from '../utils.js';

const props = defineProps({
  level: { type: String, default: '' },
});
const name = computed(() => trustName(props.level));
const color = computed(() => trustColor(props.level));
</script>

<template>
  <span
    v-if="name"
    class="trust-badge"
    :style="{ color, borderColor: color }"
    :title="'信任等级: ' + name"
  >
    <i class="pi pi-shield" aria-hidden="true"></i>{{ name }}
  </span>
</template>

<style scoped>
.trust-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid;
  border-radius: 999px;
  padding: 0 8px;
  background: transparent;
  line-height: 18px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.trust-badge .pi { font-size: 10px; }
</style>
