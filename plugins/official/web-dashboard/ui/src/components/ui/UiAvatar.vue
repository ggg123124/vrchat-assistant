<script setup>
import { computed, ref, watch } from 'vue';
import { imgUrl } from '../../api.js';
import { avatarLabel, statusCls } from '../../utils.js';

const SIZE_MAP = {
  xs: 24,
  sm: 32,
  md: 40,
  lg: 52,
  xl: 72,
};

const props = defineProps({
  src: { type: String, default: '' },
  name: { type: String, default: '' },
  size: { type: [String, Number], default: 'md' },
  shape: { type: String, default: 'circle' },
  status: { type: String, default: '' },
  online: { type: Boolean, default: undefined },
});

const imgFailed = ref(false);

watch(
  () => props.src,
  () => {
    imgFailed.value = false;
  },
);

const pxSize = computed(() => {
  if (typeof props.size === 'number' && Number.isFinite(props.size)) return props.size;
  return SIZE_MAP[props.size] || 40;
});

const proxiedSrc = computed(() => (props.src ? imgUrl(props.src) : ''));
const showImg = computed(() => Boolean(proxiedSrc.value) && !imgFailed.value);
const initial = computed(() => avatarLabel(null, props.name) || '?');

const dotClass = computed(() => {
  if (props.status) {
    const cls = statusCls(props.status);
    if (cls) return cls;
  }
  if (props.online !== undefined) {
    return props.online ? 's-active' : 's-offline';
  }
  return '';
});

const boxStyle = computed(() => ({
  width: `${pxSize.value}px`,
  height: `${pxSize.value}px`,
  fontSize: `${Math.max(11, Math.round(pxSize.value * 0.4))}px`,
}));

const dotSize = computed(() => Math.max(8, Math.round(pxSize.value * 0.26)));
</script>

<template>
  <span
    class="ui-avatar"
    :class="`ui-avatar--${shape}`"
    :style="boxStyle"
  >
    <img
      v-if="showImg"
      class="ui-avatar__img"
      :src="proxiedSrc"
      :alt="name || '头像'"
      loading="lazy"
      @error="imgFailed = true"
    />
    <span v-else class="ui-avatar__fallback" aria-hidden="true">{{ initial }}</span>
    <span
      v-if="dotClass"
      class="ui-avatar__dot"
      :class="dotClass"
      :style="{ width: `${dotSize}px`, height: `${dotSize}px` }"
      aria-hidden="true"
    ></span>
  </span>
</template>

<style scoped>
.ui-avatar {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  background: color-mix(in srgb, var(--accent) 14%, var(--surface-3));
  border: 1px solid var(--border-strong);
  color: var(--text);
  font-weight: 700;
  user-select: none;
}
.ui-avatar--circle {
  border-radius: 50%;
}
.ui-avatar--rounded {
  border-radius: var(--r-md);
}

.ui-avatar__img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  border-radius: inherit;
}
.ui-avatar__fallback {
  line-height: 1;
  text-align: center;
}
.ui-avatar__dot {
  position: absolute;
  right: -1px;
  bottom: -1px;
  border-radius: 50%;
  border: 2px solid var(--surface);
  box-sizing: content-box;
}
.ui-avatar__dot.s-offline {
  background: var(--surface);
  border: 2px solid var(--status-offline);
}
</style>
