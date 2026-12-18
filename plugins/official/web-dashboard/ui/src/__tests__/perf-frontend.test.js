// @vitest-environment happy-dom
// Layer 4 frontend performance optimizations:
// (a) synchronous setView() without 120ms throttle,
// (b) in-flight GET deduplication in api.js,
// (c) KeepAlive state preservation across view switches and passive scroll in App.vue.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import PrimeVue from 'primevue/config';
import Aura from '@primevue/themes/aura';
import ToastService from 'primevue/toastservice';
import ConfirmationService from 'primevue/confirmationservice';
import Tooltip from 'primevue/tooltip';
import Dialog from 'primevue/dialog';
import Drawer from 'primevue/drawer';
import Popover from 'primevue/popover';
import ConfirmDialog from 'primevue/confirmdialog';
import Toast from 'primevue/toast';
import Calendar from 'primevue/calendar';

import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';
import UiFactList from '../components/ui/UiFactList.vue';
import UiStatCard from '../components/ui/UiStatCard.vue';
import { clickable } from '../directives/clickable.js';

if (typeof window.matchMedia !== 'function') {
  window.matchMedia = () => ({
    matches: false,
    media: '',
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
}
if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (typeof globalThis.IntersectionObserver !== 'function') {
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (typeof Element.prototype.scrollTo !== 'function') {
  Element.prototype.scrollTo = () => {};
}
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => {};
}

import { get } from '../api.js';
import { store, setView } from '../store.js';
import App from '../App.vue';

const origFetch = globalThis.fetch;
const origEventSource = globalThis.EventSource;

function resetStore() {
  store.authRequired = null;
  store.authVerified = false;
  store.view = 'feed';
  store.isMobile = false;
  store.navOpen = false;
  store.friendsOpen = false;
  store.quickSearchOpen = false;
  store.previewUrl = null;
  store.feedFilter = [];
  store.feedDateFrom = '';
  store.feedDateTo = '';
  store.feedOnlyFav = false;
  store.feedOnlyWatch = false;
  store.feedOnlyMe = false;
  store.feedOnlyUser = '';
  store.feedOnlyTracked = false;
  store.feedOnlyWorld = '';
  store.feedSearch = '';
  store.feedEvents = [];
  store.feedHasMore = false;
  store.feedTotal = 0;
  store.feedLoading = false;
  store.feedLoadingMore = false;
  store.loadError = '';
  store.friends = [];
  store.friendsSearch = '';
  store.friendsTab = 'all';
  store.overview = null;
  store.me = null;
  store.nicknameMap = {};
  store.favFriendIds = new Set();
  store.watchlistIds = new Set();
  store.trackedIds = new Set();
  store.notifCount = 0;
  store.annHasNew = false;
  store.coPlay = [];
  store.onlineFriends = [];
  store.offlineFriends = [];
  store.favFriends = [];
  store.userModal = null;
  store.worldModal = null;
  store.avatarModal = null;
  store.groupModal = null;
  store.instanceModal = null;
}

function mountApp() {
  return mount(App, {
    global: {
      plugins: [
        [PrimeVue, { theme: { preset: Aura, options: { darkModeSelector: '.app-dark' } } }],
        ToastService,
        ConfirmationService,
      ],
      components: {
        Dialog,
        Drawer,
        Popover,
        ConfirmDialog,
        Toast,
        Calendar,
        UiButton,
        UiSegmented,
        UiChipGroup,
        UiSearchInput,
        UiPageHeader,
        UiAvatar,
        UiBadge,
        UiStatePanel,
        UiFactList,
        UiStatCard,
      },
      directives: {
        tooltip: Tooltip,
        clickable,
      },
      stubs: {
        teleport: true,
      },
    },
  });
}

let mounted = [];

beforeEach(() => {
  mounted = [];
  resetStore();
  localStorage.clear();
  sessionStorage.clear();
  if (typeof window !== 'undefined' && window.history?.replaceState) {
    window.history.replaceState(null, '', '/');
  }
  globalThis.EventSource = class {
    constructor() {}
    close() {}
  };
});

afterEach(() => {
  for (const w of mounted) w.unmount();
  mounted = [];
  globalThis.fetch = origFetch;
  globalThis.EventSource = origEventSource;
  vi.restoreAllMocks();
});

describe('Layer 4 frontend performance optimizations', () => {
  it('setView() switches views synchronously without 120ms throttle', () => {
    setView('feed');
    expect(store.view).toBe('feed');

    setView('friends');
    expect(store.view).toBe('friends');
    expect(document.title).toContain('好友');

    setView('settings');
    expect(store.view).toBe('settings');

    setView('worlds');
    expect(store.view).toBe('worlds');
    expect(document.title).toContain('足迹');
  });

  it('concurrent get() calls deduplicate in-flight fetch; sequential calls hit fetch again', async () => {
    let callCount = 0;
    let resolveFirst;
    globalThis.fetch = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveFirst = () => resolve({
            ok: true,
            status: 200,
            json: async () => ({ seq: 1, items: ['a'] }),
          });
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ seq: callCount, items: ['b'] }),
      });
    });

    const p1 = get('/api/dedup');
    const p2 = get('/api/dedup');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    resolveFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ seq: 1, items: ['a'] });
    expect(r2).toEqual({ seq: 1, items: ['a'] });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    const r3 = await get('/api/dedup');
    expect(r3).toEqual({ seq: 2, items: ['b'] });
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('cleans up inflightGets on failure so subsequent sequential get() retries fetch', async () => {
    let attempt = 0;
    globalThis.fetch = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        return { ok: false, status: 500 };
      }
      return { ok: true, status: 200, json: async () => ({ recovered: true }) };
    });

    const [a, b] = await Promise.allSettled([get('/api/dedup-err'), get('/api/dedup-err')]);
    expect(a.status).toBe('rejected');
    expect(b.status).toBe('rejected');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    const okRes = await get('/api/dedup-err');
    expect(okRes).toEqual({ recovered: true });
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('App.vue KeepAlive preserves FeedView state across feed -> friends -> feed without destroying main-container', async () => {
    globalThis.fetch = vi.fn(async (url) => {
      const s = String(url);
      if (s.includes('/auth-probe')) {
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (s.includes('/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            overview: { auth: { authenticated: true }, ws: { status: 'connected' }, db: { events: 1 }, uptime: 10 },
            friends: [],
            events: [
              {
                eventId: 'ev_keepalive_1',
                type: 'location',
                userId: 'usr_ka_1',
                displayName: 'KeepAliveTester',
                worldId: 'wrld_ka_1',
                worldName: 'TestWorld',
                createdAt: new Date().toISOString(),
              },
            ],
            total: 1,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ friends: [], events: [], notifications: [], items: [], worlds: [], groups: [], total: 0 }),
      };
    });

    const w = mountApp();
    mounted.push(w);
    await flushPromises();
    await nextTick();

    expect(w.find('[data-view-ready="feed"]').exists()).toBe(true);
    const containerEl = w.find('.main-container').element;

    const firstRow = w.find('.fv-trow');
    expect(firstRow.exists()).toBe(true);
    expect(firstRow.classes()).not.toContain('is-open');
    await firstRow.trigger('click');
    await nextTick();
    expect(firstRow.classes()).toContain('is-open');

    setView('friends');
    await flushPromises();
    await nextTick();
    expect(store.view).toBe('friends');
    expect(w.find('[data-view-ready="friends"]').exists()).toBe(true);
    expect(w.find('.main-container').element).toBe(containerEl);

    setView('feed');
    await flushPromises();
    await nextTick();
    expect(store.view).toBe('feed');
    expect(w.find('[data-view-ready="feed"]').exists()).toBe(true);
    expect(w.find('.main-container').element).toBe(containerEl);
    expect(w.find('.fv-trow').classes()).toContain('is-open');
  });
});
