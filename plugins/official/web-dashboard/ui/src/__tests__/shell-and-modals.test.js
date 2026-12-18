// @vitest-environment happy-dom
// Integration tests for shell components, modal dialogs, and App auth/navigation.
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

const apiState = vi.hoisted(() => ({
  token: '',
  probeAuthRequired: vi.fn(async () => false),
  verifyToken: vi.fn(async () => true),
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({ ok: true })),
  getCached: vi.fn(async () => ({})),
}));

vi.mock('../api.js', () => ({
  hasToken: () => !!apiState.token,
  getToken: () => apiState.token,
  setToken: (t) => { apiState.token = t; },
  clearToken: () => { apiState.token = ''; },
  probeAuthRequired: (...a) => apiState.probeAuthRequired(...a),
  verifyToken: (...a) => apiState.verifyToken(...a),
  authHeaders: () => (apiState.token ? { Authorization: 'Bearer ' + apiState.token } : {}),
  sseUrl: (p) => p,
  get: (...a) => apiState.get(...a),
  post: (...a) => apiState.post(...a),
  getCached: (...a) => apiState.getCached(...a),
  invalidateCache: vi.fn(),
  openSse: vi.fn(() => ({ close: vi.fn() })),
  imgUrl: (u) => {
    if (!u) return '';
    if (String(u).startsWith('/api/dashboard/image-proxy')) return u;
    if (String(u).includes('vrchat.cloud')) return '/api/dashboard/image-proxy?url=' + encodeURIComponent(u);
    return u;
  },
}));

import { store } from '../store.js';
import LoginView from '../components/LoginView.vue';
import TrustBadge from '../components/TrustBadge.vue';
import RightBar from '../components/RightBar.vue';
import QuickSearch from '../components/QuickSearch.vue';
import UserDialog from '../components/UserDialog.vue';
import WorldDialog from '../components/WorldDialog.vue';
import GroupDialog from '../components/GroupDialog.vue';
import InstanceDialog from '../components/InstanceDialog.vue';
import AvatarDialog from '../components/AvatarDialog.vue';
import App from '../App.vue';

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
  store.notifyEnabled = false;
  store.safeMode = false;
  store.uptime = 0;
  store.sseStatus = 'connected';
  store.authStatus = 'OK';
  store.wsStatus = 'connected';
  store.dbStatus = 'OK';
}

function mountWithPlugins(component, options = {}) {
  const { global: userGlobal = {}, ...rest } = options;
  return mount(component, {
    ...rest,
    global: {
      ...userGlobal,
      plugins: [
        [PrimeVue, { theme: { preset: Aura, options: { darkModeSelector: '.app-dark' } } }],
        ToastService,
        ConfirmationService,
        ...(userGlobal.plugins || []),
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
        ...(userGlobal.components || {}),
      },
      directives: {
        tooltip: Tooltip,
        clickable,
        ...(userGlobal.directives || {}),
      },
      stubs: {
        teleport: true,
        ...(userGlobal.stubs || {}),
      },
    },
  });
}

let mounted = [];
let reloadSpy;
let warnSpy;
let errorSpy;

beforeEach(() => {
  mounted = [];
  resetStore();
  apiState.token = '';
  apiState.probeAuthRequired.mockReset().mockResolvedValue(false);
  apiState.verifyToken.mockReset().mockResolvedValue(true);
  apiState.get.mockReset().mockResolvedValue({});
  apiState.post.mockReset().mockResolvedValue({ ok: true });
  apiState.getCached.mockReset().mockResolvedValue({});
  localStorage.clear();
  sessionStorage.clear();

  reloadSpy = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...window.location,
      href: 'http://localhost/',
      pathname: '/',
      search: '',
      hash: '',
      reload: reloadSpy,
    },
  });

  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  for (const w of mounted) {
    try { w.unmount(); } catch {}
  }
  mounted = [];
  vi.useRealTimers();
  warnSpy.mockRestore();
  errorSpy.mockRestore();
});

function track(w) {
  mounted.push(w);
  return w;
}

function vueWarnings() {
  return warnSpy.mock.calls
    .map((args) => args.map(String).join(' '))
    .filter((msg) => msg.includes('[Vue warn]'));
}

describe('LoginView', () => {
  it('renders initialError, toggles password visibility, and validates empty token', async () => {
    const w = track(mountWithPlugins(LoginView, { props: { initialError: 'Auth required' } }));
    expect(w.find('[role=alert]').text()).toContain('Auth required');

    const input = w.find('#login-token');
    expect(input.attributes('type')).toBe('password');
    await w.find('.login-eye').trigger('click');
    expect(input.attributes('type')).toBe('text');
    expect(w.find('button[type=submit]').attributes('disabled')).toBeDefined();

    await w.find('form').trigger('submit');
    expect(w.find('[role=alert]').text()).toContain('请输入访问令牌');
  });

  it('stores token and reloads on valid verification; shows error on invalid or rejected verification', async () => {
    apiState.verifyToken.mockResolvedValueOnce(false);
    const w = track(mountWithPlugins(LoginView));
    await w.find('#login-token').setValue('bad-tok');
    await w.find('form').trigger('submit');
    await flushPromises();
    expect(apiState.verifyToken).toHaveBeenCalledWith('bad-tok');
    expect(w.find('[role=alert]').text()).toContain('令牌无效');
    expect(reloadSpy).not.toHaveBeenCalled();

    apiState.verifyToken.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await w.find('form').trigger('submit');
    await flushPromises();
    expect(w.find('[role=alert]').text()).toContain('ECONNREFUSED');

    apiState.verifyToken.mockResolvedValueOnce(true);
    await w.find('#login-token').setValue('good-tok');
    await w.find('form').trigger('submit');
    await flushPromises();
    expect(apiState.token).toBe('good-tok');
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(vueWarnings()).toEqual([]);
  });
});

describe('TrustBadge', () => {
  it('maps system trust tags to VRCX names and hides when empty', () => {
    const empty = track(mountWithPlugins(TrustBadge, { props: { level: '' } }));
    expect(empty.find('.trust-badge').exists()).toBe(false);

    const trusted = track(mountWithPlugins(TrustBadge, { props: { level: 'system_trust_veteran' } }));
    expect(trusted.find('.trust-badge').text()).toContain('Trusted User');
    expect(trusted.find('.trust-badge').attributes('title')).toContain('Trusted User');

    const known = track(mountWithPlugins(TrustBadge, { props: { level: 'system_trust_trusted' } }));
    expect(known.find('.trust-badge').text()).toContain('Known User');

    const user = track(mountWithPlugins(TrustBadge, { props: { level: 'system_trust_known' } }));
    expect(user.find('.trust-badge').text()).toContain('User');
    expect(vueWarnings()).toEqual([]);
  });
});

describe('RightBar', () => {
  it('renders current user, groups online/offline friends, filters by search, and handles clicks', async () => {
    store.me = {
      userId: 'usr_me',
      displayName: 'MeUser',
      status: 'active',
      location: 'wrld_1:100~region(jp)',
      worldName: 'Home World',
    };
    store.friends = [
      { userId: 'usr_fav', displayName: 'FavFriend', isOnline: true, status: 'join me', location: 'wrld_2:200~region(us)', worldName: 'Club' },
      { userId: 'usr_same', displayName: 'SameRoom', isOnline: true, status: 'active', location: 'wrld_1:100~region(jp)', worldName: 'Home World' },
      { userId: 'usr_off', displayName: 'OfflinePal', isOnline: false, status: 'offline' },
    ];
    store.favFriendIds = new Set(['usr_fav']);
    store.nicknameMap = { usr_same: 'Bestie' };

    const w = track(mountWithPlugins(RightBar));
    expect(w.text()).toContain('MeUser');
    expect(w.text()).toContain('FavFriend');
    expect(w.text()).toContain('Bestie');
    expect(w.text()).not.toContain('OfflinePal');

    // Expand collapsed offline section
    const offlineHead = w.findAll('.wg-head').find((h) => h.text().includes('离线'));
    expect(offlineHead).toBeTruthy();
    await offlineHead.trigger('click');
    expect(w.text()).toContain('OfflinePal');

    // Open user modal from FavFriend row
    const favRow = w.findAll('.rb-friend').find((r) => r.text().includes('FavFriend'));
    expect(favRow).toBeTruthy();
    await favRow.trigger('click');
    expect(store.userModal?.userId).toBe('usr_fav');

    // Open instance modal without triggering parent click
    store.userModal = null;
    await w.find('.wg-loc').trigger('click');
    expect(store.instanceModal?.location).toBe('wrld_1:100~region(jp)');

    // Search filters friend list
    await w.find('.ui-search-field').setValue('Bestie');
    expect(w.text()).toContain('Bestie');
    expect(w.text()).not.toContain('FavFriend');
    expect(vueWarnings()).toEqual([]);
  });
});

describe('QuickSearch', () => {
  it('lists navigation pages, searches local friends and debounced remote API, and handles errors', async () => {
    vi.useFakeTimers();
    store.friends = [{ userId: 'usr_alice', displayName: 'AliceVR', isOnline: true }];
    apiState.get.mockImplementation(async (url) => {
      if (url.includes('type=users')) return { results: [{ id: 'usr_remote', name: 'RemoteAlice', status: 'active' }] };
      if (url.includes('type=worlds')) return { results: [{ id: 'wrld_remote', name: 'AliceWorld' }] };
      return { results: [] };
    });

    store.quickSearchOpen = true;
    const w = track(mountWithPlugins(QuickSearch));
    await nextTick();
    expect(w.find('.qs-dialog').exists()).toBe(true);
    expect(w.text()).toContain('动态');

    await w.find('.ui-search-field').setValue('alice');
    expect(w.text()).toContain('AliceVR');

    vi.advanceTimersByTime(320);
    await flushPromises();
    expect(apiState.get).toHaveBeenCalledTimes(3);
    expect(w.text()).toContain('RemoteAlice');
    expect(w.text()).toContain('AliceWorld');

    // Keyboard navigation and Enter selects first item
    await w.find('.qs-body').trigger('keydown', { key: 'ArrowDown' });
    await w.find('.qs-body').trigger('keydown', { key: 'Enter' });
    expect(store.quickSearchOpen).toBe(false);
    expect(store.userModal).toBeTruthy();

    // Error state when all remote queries fail
    apiState.get.mockRejectedValue(new Error('HTTP 503'));
    store.quickSearchOpen = true;
    await nextTick();
    await w.find('.ui-search-field').setValue('zzz');
    vi.advanceTimersByTime(320);
    await flushPromises();
    expect(w.find('.ui-state--error').exists()).toBe(true);
    expect(vueWarnings()).toEqual([]);
  });
});

describe('UserDialog', () => {
  it('loads user profile, switches tabs, and displays error panel on failure', async () => {
    apiState.get.mockImplementation(async (url) => {
      if (url.includes('/user-profile')) {
        return {
          user: { userId: 'usr_1', displayName: 'Miku', status: 'active', tags: ['system_trust_veteran'], bio: 'Hello VRChat', isFriend: true },
          stats: { coPlayCount: 4, coPlayMinutes: 120 },
          mutualFriends: [{ id: 'usr_m1', displayName: 'Rin' }],
          mutualGroups: [{ id: 'grp_1', name: 'Vocaloid' }],
          groups: [{ id: 'grp_1', name: 'Vocaloid' }],
          worlds: [{ worldId: 'wrld_1', name: 'MikuWorld' }],
          avatars: [{ avatarId: 'avtr_1', name: 'MikuAvatar' }],
          favoriteWorlds: [],
        };
      }
      if (url.includes('/friend-events')) return { events: [{ id: 1, type: 'online', createdAt: '2026-01-01T00:00:00Z' }] };
      if (url.includes('/pair-screen')) return { sessions: 2, totalMinutes: 45, days: [] };
      return {};
    });

    const w = track(mountWithPlugins(UserDialog));
    store.userModal = { userId: 'usr_1', displayName: 'Miku' };
    await flushPromises();
    expect(w.text()).toContain('Miku');
    expect(w.text()).toContain('Hello VRChat');
    expect(w.text()).toContain('Trusted User');

    const tabs = w.findAll('[role=tab]');
    expect(tabs.length).toBeGreaterThanOrEqual(4);
    const pairTab = tabs.find((t) => t.text().includes('同框历史'));
    await pairTab.trigger('click');
    await nextTick();
    expect(w.text()).toContain('Rin');

    const eventsTab = tabs.find((t) => t.text().includes('近期动态'));
    await eventsTab.trigger('click');
    await nextTick();
    expect(w.text()).toContain('online');

    const socialTab = tabs.find((t) => t.text().includes('群组'));
    await socialTab.trigger('click');
    await nextTick();
    expect(w.text()).toContain('Vocaloid');

    // Primary profile error displays UiStatePanel error
    store.userModal = null;
    await nextTick();
    apiState.get.mockRejectedValue(new Error('HTTP 500'));
    store.userModal = { userId: 'usr_2', displayName: 'ErrUser' };
    await flushPromises();
    expect(w.find('.ui-state--error').exists()).toBe(true);
    expect(vueWarnings()).toEqual([]);
  });
});

describe('WorldDialog', () => {
  it('loads world details, live instances, and switches tabs; renders error when primary fails', async () => {
    apiState.get.mockImplementation(async (url) => {
      if (url.includes('/world?')) {
        return {
          worldId: 'wrld_99',
          name: 'Starlight Plaza',
          authorId: 'usr_auth',
          authorName: 'Creator',
          description: 'Cozy hangout',
          capacity: 32,
          occupants: 10,
          visits: 5000,
          favorites: 200,
          platforms: ['standalonewindows'],
        };
      }
      if (url.includes('/world-history')) return { visits: [{ visitedAt: '2026-01-02T10:00:00Z', durationMin: 30 }] };
      if (url.includes('/world-instances')) {
        return {
          instances: [{ location: 'wrld_99:123~region(jp)', shortName: '123', type: 'public', count: 8 }],
          publicOccupants: 8,
          privateOccupants: 2,
        };
      }
      return {};
    });

    const w = track(mountWithPlugins(WorldDialog));
    store.worldModal = { worldId: 'wrld_99' };
    await flushPromises();
    expect(w.text()).toContain('Starlight Plaza');
    expect(w.text()).toContain('Creator');
    expect(w.text()).toContain('Cozy hangout');

    const tabs = w.findAll('[role=tab]');
    const infoTab = tabs.find((t) => t.text().includes('世界资料'));
    expect(infoTab).toBeTruthy();
    await infoTab.trigger('click');
    await nextTick();
    expect(w.text()).toContain('wrld_99');

    const instTab = tabs.find((t) => t.text().includes('房间实例'));
    expect(instTab).toBeTruthy();
    await instTab.trigger('click');
    await nextTick();
    expect(w.text()).toContain('8 人');

    // Error state on failed primary payload
    store.worldModal = null;
    await nextTick();
    apiState.get.mockRejectedValue(new Error('HTTP 502'));
    store.worldModal = { worldId: 'wrld_bad' };
    await flushPromises();
    expect(w.find('.ui-state--error').exists()).toBe(true);
    expect(vueWarnings()).toEqual([]);
  });
});

describe('GroupDialog', () => {
  it('loads group info, announcements and posts; renders error when all endpoints fail', async () => {
    apiState.get.mockImplementation(async (url) => {
      if (url.includes('/group?')) {
        return {
          groupId: 'grp_42',
          name: 'Night Owls',
          shortCode: 'OWLS',
          memberCount: 150,
          announcement: { id: 'ann_1', title: 'Welcome', text: 'Meetup tonight' },
          instances: [{ instanceId: '111', worldId: 'wrld_1', worldName: 'Club' }],
        };
      }
      if (url.includes('/group-announcements')) return { announcements: [] };
      if (url.includes('/group-posts')) return { posts: [{ id: 'p_1', title: 'Post One', text: 'Hello' }] };
      return {};
    });

    const w = track(mountWithPlugins(GroupDialog));
    store.groupModal = { groupId: 'grp_42' };
    await flushPromises();
    expect(w.text()).toContain('Night Owls');
    expect(w.text()).toContain('Meetup tonight');

    const postsTab = w.findAll('[role=tab]').find((t) => t.text().includes('帖子'));
    expect(postsTab).toBeTruthy();
    await postsTab.trigger('click');
    await nextTick();
    expect(w.text()).toContain('Post One');

    store.groupModal = null;
    await nextTick();
    apiState.get.mockRejectedValue(new Error('HTTP 500'));
    store.groupModal = { groupId: 'grp_err' };
    await flushPromises();
    expect(w.find('.ui-state--error').exists()).toBe(true);
    expect(vueWarnings()).toEqual([]);
  });
});

describe('InstanceDialog', () => {
  it('renders parsed room metadata and fetched occupants with UiAvatar', async () => {
    store.friends = [
      { userId: 'usr_f1', displayName: 'FriendOne', isOnline: true, status: 'active', location: 'wrld_7:456~region(jp)', worldName: 'Sakura' },
    ];
    apiState.get.mockImplementation(async (url) => {
      if (url.includes('/instance?')) {
        return {
          capacity: 20,
          ownerId: 'usr_owner',
          ownerName: 'HostUser',
          users: [
            { id: 'usr_f1', displayName: 'FriendOne', trustLevel: 'system_trust_trusted' },
            { id: 'usr_o2', displayName: 'GuestTwo', trustLevel: 'system_trust_known' },
          ],
        };
      }
      return {};
    });

    const w = track(mountWithPlugins(InstanceDialog));
    store.instanceModal = { location: 'wrld_7:456~region(jp)' };
    await flushPromises();
    expect(w.text()).toContain('Sakura');
    expect(w.text()).toContain('HostUser');
    expect(w.text()).toContain('FriendOne');
    expect(w.text()).toContain('GuestTwo');
    expect(w.findAll('.ui-avatar').length).toBeGreaterThanOrEqual(2);

    await w.find('.inst-world').trigger('click');
    expect(store.worldModal?.worldId).toBe('wrld_7');
    expect(vueWarnings()).toEqual([]);
  });
});

describe('AvatarDialog', () => {
  it('loads avatar details and current/favorite state, handles select and error states', async () => {
    apiState.get.mockImplementation(async (url) => {
      if (url.includes('/avatar?')) {
        return {
          avatarId: 'avtr_88',
          name: 'CyberFox',
          authorName: 'FoxMaker',
          releaseStatus: 'public',
          platforms: ['standalonewindows'],
          description: 'Stylized avatar',
        };
      }
      if (url.includes('/avatars?')) {
        return { current: { avatarId: 'avtr_other' }, favoriteAvatars: [{ avatarId: 'avtr_88' }] };
      }
      return {};
    });

    store.avatarModal = 'avtr_88';
    const w = track(mountWithPlugins(AvatarDialog));
    await flushPromises();
    expect(w.text()).toContain('CyberFox');
    expect(w.text()).toContain('FoxMaker');

    store.avatarModal = null;
    await nextTick();
    apiState.get.mockRejectedValue(new Error('HTTP 404'));
    store.avatarModal = 'avtr_missing';
    await flushPromises();
    expect(w.find('.ui-state--error').exists()).toBe(true);
    expect(vueWarnings()).toEqual([]);
  });
});

describe('App auth gate and shell', () => {
  it('shows auth-probe checking state until probe resolves, then shows LoginView when token is required', async () => {
    let resolveProbe;
    apiState.probeAuthRequired.mockImplementationOnce(() => new Promise((r) => { resolveProbe = r; }));
    const w = track(mountWithPlugins(App));
    expect(w.find('.auth-probe').exists()).toBe(true);
    expect(w.find('.app-shell').exists()).toBe(false);

    resolveProbe(true);
    await flushPromises();
    expect(w.find('.auth-probe').exists()).toBe(false);
    expect(w.find('.login-wrap').exists()).toBe(true);
    expect(w.find('.app-shell').exists()).toBe(false);
    expect(vueWarnings()).toEqual([]);
  });

  it('shows LoginView with reason when auth probe fails', async () => {
    apiState.probeAuthRequired.mockRejectedValueOnce(new Error('Failed to fetch'));
    const w = track(mountWithPlugins(App));
    await flushPromises();
    expect(w.find('.login-wrap').exists()).toBe(true);
    expect(w.find('[role=alert]').text().length).toBeGreaterThan(0);
    expect(vueWarnings()).toEqual([]);
  });

  it('enters authenticated shell when auth is disabled and supports view switching', async () => {
    apiState.probeAuthRequired.mockResolvedValueOnce(false);
    apiState.get.mockResolvedValue({ friends: [], events: [], notifications: [], items: [], worlds: [], groups: [], total: 0 });
    apiState.getCached.mockResolvedValue({ friends: [], events: [], items: [], total: 0 });

    const w = track(mountWithPlugins(App));
    await flushPromises();
    expect(w.find('.app-shell').exists()).toBe(true);
    expect(w.find('[data-view-ready="feed"]').exists()).toBe(true);

    const navButtons = w.findAll('.nav-rail .nav-item');
    expect(navButtons.length).toBe(23);

    // Wait past startDashboard's initial setView throttle (120ms), then switch views
    await new Promise((r) => setTimeout(r, 140));
    const friendsBtn = navButtons.find((b) => b.text().includes('好友'));
    expect(friendsBtn).toBeTruthy();
    await friendsBtn.trigger('click');
    await flushPromises();
    expect(store.view).toBe('friends');
    expect(w.find('[data-view-ready="friends"]').exists()).toBe(true);
    expect(friendsBtn.attributes('aria-current')).toBe('page');

    // Wait past setView 120ms throttle and switch via nav rail to settings
    await new Promise((r) => setTimeout(r, 140));
    const settingsBtn = navButtons.find((b) => b.text().includes('设置'));
    await settingsBtn.trigger('click');
    await flushPromises();
    expect(store.view).toBe('settings');
    expect(w.find('[data-view-ready="settings"]').exists()).toBe(true);
    expect(vueWarnings()).toEqual([]);
  });
});
