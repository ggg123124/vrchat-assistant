<script setup>
import { setView } from '../store.js';
import UiButton from '../components/ui/UiButton.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';

// AI Agent note: fallback for an unregistered view id (e.g. a mistyped #view= hash).
defineProps({ view: { type: String, default: '' } });
</script>

<template>
  <div class="ui-page" data-view-ready="placeholder">
    <UiStatePanel
      state="empty"
      icon="pi-compass"
      title="页面未就绪或不存在"
      description="请求的视图标识未注册，请返回常用页面继续浏览。"
    >
      <template #actions>
        <UiButton variant="primary" icon="pi-bolt" @click="setView('feed')">返回实时动态</UiButton>
      </template>
    </UiStatePanel>
  </div>
</template>
