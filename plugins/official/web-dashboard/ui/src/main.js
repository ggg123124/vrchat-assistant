import { createApp } from 'vue';
import App from './App.vue';
import PrimeVue from 'primevue/config';
import Aura from '@primevue/themes/aura';
import { definePreset } from '@primevue/themes';
import ToastService from 'primevue/toastservice';
import ConfirmService from 'primevue/confirmationservice';
import Tooltip from 'primevue/tooltip';

import Dialog from 'primevue/dialog';
import Drawer from 'primevue/drawer';
import Popover from 'primevue/popover';
import ConfirmDialog from 'primevue/confirmdialog';
import Toast from 'primevue/toast';
import Calendar from 'primevue/calendar';

import UiButton from './components/ui/UiButton.vue';
import UiSegmented from './components/ui/UiSegmented.vue';
import UiChipGroup from './components/ui/UiChipGroup.vue';
import UiSearchInput from './components/ui/UiSearchInput.vue';
import UiPageHeader from './components/ui/UiPageHeader.vue';
import UiAvatar from './components/ui/UiAvatar.vue';
import UiBadge from './components/ui/UiBadge.vue';
import UiStatePanel from './components/ui/UiStatePanel.vue';
import UiFactList from './components/ui/UiFactList.vue';
import UiStatCard from './components/ui/UiStatCard.vue';

import 'primeicons/primeicons.css';
import './style.css';
import { startDashboard } from './store.js';
import { imgUrl } from './api.js';
import { readPref, apply, bindSystemWatcher } from './theme.js';
import { clickable } from './directives/clickable.js';

// Sync --vvh and .has-vvk on virtual keyboard resize/scroll across mobile browsers.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const applyViewport = () => {
    const kbVisible = vv.height < window.innerHeight - 40;
    document.documentElement.style.setProperty('--vvh', vv.height + 'px');
    const shell = document.querySelector('.app-shell');
    if (shell) shell.classList.toggle('has-vvk', kbVisible);
  };
  vv.addEventListener('resize', applyViewport);
  vv.addEventListener('scroll', applyViewport);
  applyViewport();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyViewport, { once: true });
  } else {
    setTimeout(applyViewport, 0);
  }
}

// Route VRChat CDN images through the backend image-proxy once without client-side retry storms.
function proxyizeImg(img) {
  const src = img.getAttribute('src') || '';
  if (!src || src.startsWith('/api/') || src.startsWith('data:') || src.startsWith('blob:') || src.includes('/image-proxy')) return;
  const proxied = imgUrl(src);
  if (proxied && proxied !== src) {
    img.setAttribute('data-img-proxied', '1');
    img.setAttribute('src', proxied);
    if (!img.hasAttribute('loading')) img.setAttribute('loading', 'lazy');
  }
}

document.querySelectorAll('img').forEach(proxyizeImg);

const imgObserver = new MutationObserver((mutations) => {
  for (const m of mutations) {
    if (m.type === 'childList') {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'IMG') proxyizeImg(n);
        if (n.childElementCount > 0 && n.querySelectorAll) n.querySelectorAll('img').forEach(proxyizeImg);
      }
    } else if (m.type === 'attributes' && m.target && m.target.tagName === 'IMG' && m.attributeName === 'src') {
      proxyizeImg(m.target);
    }
  }
});
imgObserver.observe(document.body, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ['src'],
});

document.addEventListener('error', (e) => {
  const target = e.target;
  if (!target || target.tagName !== 'IMG') return;
  const cur = target.getAttribute('src') || '';
  if (!cur) return;
  if (String(cur).includes('/api/dashboard/image-proxy') || target.getAttribute('data-img-proxied') === '1') {
    return;
  }
  const proxied = imgUrl(cur);
  if (proxied && proxied !== cur) {
    target.setAttribute('data-img-proxied', '1');
    target.setAttribute('src', proxied);
  }
}, true);

const VrcPreset = definePreset(Aura, {
  semantic: {
    primary: {
      50: '#f5f3ff',
      100: '#ede9fe',
      200: '#ddd6fe',
      300: '#c4b5fd',
      400: '#a78bfa',
      500: '#7c3aed',
      600: '#6d28d9',
      700: '#5b21b6',
      800: '#5b21b6',
      900: '#4c1d95',
      950: '#2e1065',
    },
    colorScheme: {
      dark: {
        surface: {
          0: '#ffffff',
          50: '#f5f5f6',
          100: '#e8e8ea',
          200: '#d4d4d7',
          300: '#b0b0b4',
          400: '#8a8a90',
          500: '#6b6b71',
          600: '#55555b',
          700: '#3a3a40',
          800: '#26262a',
          900: '#1a1a1d',
          950: '#101012',
        },
      },
    },
  },
});

// Apply saved theme before mount to prevent light/dark flash.
apply(readPref());
bindSystemWatcher();

const app = createApp(App);

app.use(PrimeVue, {
  theme: {
    preset: VrcPreset,
    options: {
      darkModeSelector: '.app-dark',
      cssLayer: false,
    },
  },
  zIndex: { modal: 1100, overlay: 1000, menu: 1050, toast: 1200 },
  locale: {
    close: '关闭',
    aria: {
      close: '关闭',
      collapseRow: '收起行',
      expandRow: '展开行',
      selectionMessage: '{0} 项已选中',
    },
    accept: '确定',
    reject: '取消',
    choose: '选择',
    clear: '清除',
    today: '今天',
    firstDayOfWeek: 1,
    dateFormat: 'yy-mm-dd',
    dayNames: ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'],
    dayNamesShort: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
    dayNamesMin: ['日', '一', '二', '三', '四', '五', '六'],
    monthNames: ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'],
    monthNamesShort: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
  },
});

app.use(ToastService);
app.use(ConfirmService);

// Register PrimeVue overlays only.
app.component('Dialog', Dialog);
app.component('Drawer', Drawer);
app.component('Popover', Popover);
app.component('ConfirmDialog', ConfirmDialog);
app.component('Toast', Toast);
app.component('Calendar', Calendar);

// Register shared UI primitives globally.
app.component('UiButton', UiButton);
app.component('UiSegmented', UiSegmented);
app.component('UiChipGroup', UiChipGroup);
app.component('UiSearchInput', UiSearchInput);
app.component('UiPageHeader', UiPageHeader);
app.component('UiAvatar', UiAvatar);
app.component('UiBadge', UiBadge);
app.component('UiStatePanel', UiStatePanel);
app.component('UiFactList', UiFactList);
app.component('UiStatCard', UiStatCard);

app.directive('tooltip', Tooltip);
app.directive('clickable', clickable);

startDashboard();

app.mount('#app');
