// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import {
  mountOptions, installFetch, snapshotStore, restoreStore, settle, spyConsole,
} from './views-harness.js';
import { store } from '../store.js';
import TrackedView from '../views/TrackedView.vue';
import FeedView from '../views/FeedView.vue';

describe('TrackedView & FeedView redesign', () => {
  let snap;
  let spy;
  let wrapper;

  beforeEach(() => {
    snap = snapshotStore();
    spy = spyConsole();
    wrapper = null;
    try { sessionStorage.clear(); localStorage.clear(); } catch { /* ignore */ }
  });

  afterEach(async () => {
    if (wrapper) {
      wrapper.unmount();
      wrapper = null;
    }
    await settle(1);
    document.body.innerHTML = '';
    spy.restore();
    restoreStore(snap);
  });

  describe('TrackedView split-pane workbench', () => {
    const nowIso = new Date().toISOString();
    const trackedRows = [
      {
        userId: 'usr_alpha',
        displayName: 'AlphaSubject',
        status: 'active',
        statusDescription: 'Chilling in Japan',
        location: 'wrld_cafe:101~region(jp)',
        worldName: 'Midnight Cafe',
        trustLevel: 'trusted',
        platform: 'standalonewindows',
        memo: 'Met at cafe',
        addedAt: '2026-12-01T10:00:00Z',
        lastRefreshAt: nowIso,
        lastChangeAt: nowIso,
      },
      {
        userId: 'usr_beta',
        displayName: 'BetaSubject',
        status: 'busy',
        statusDescription: 'AFK',
        location: 'offline',
        trustLevel: 'known',
        memo: '',
        addedAt: '2026-12-02T10:00:00Z',
        lastRefreshAt: nowIso,
        lastChangeAt: '',
      },
    ];

    const changesByUser = {
      usr_alpha: [
        {
          eventId: 101,
          createdAt: nowIso,
          type: 'bio',
          previousBio: 'Old bio line',
          bio: 'New bio line',
        },
        {
          eventId: 102,
          createdAt: nowIso,
          type: 'avatar',
          previousAvatarImageUrl: 'https://example.com/old.png',
          avatarImageUrl: 'https://example.com/new.png',
        },
      ],
      usr_beta: [
        {
          eventId: 201,
          createdAt: nowIso,
          type: 'status',
          previousStatus: 'active',
          previousStatusDescription: 'Here',
          status: 'busy',
          statusDescription: 'AFK',
        },
      ],
    };

    it('auto-selects first user on desktop, switches selection, edits memo inline, and filters changes', async () => {
      let memoPayload = null;
      const log = installFetch({
        routes: [
          [/\/api\/dashboard\/tracked\?/, { tracked: trackedRows }],
          [/\/api\/dashboard\/tracked-changes/, (url) => {
            const u = new URL(url, 'http://localhost');
            const uid = u.searchParams.get('userId');
            return { changes: changesByUser[uid] || [] };
          }],
          [/\/api\/dashboard\/tracked\/memo/, (_url, init) => {
            memoPayload = JSON.parse(init.body);
            return { ok: true, updated: true, userId: memoPayload.userId, memo: memoPayload.memo };
          }],
        ],
      });

      wrapper = mount(TrackedView, mountOptions());
      await settle();

      // KPIs & split pane rendered
      expect(wrapper.find('.tk-kpis').exists()).toBe(true);
      expect(wrapper.find('.tk-rail').exists()).toBe(true);
      expect(wrapper.find('.tk-stage').exists()).toBe(true);

      // First user auto-selected in inspector with bio & avatar changes
      expect(wrapper.find('.tk-stage .tk-hero__name').text()).toBe('AlphaSubject');
      expect(wrapper.find('.tk-stage').text()).toContain('Old bio line');
      expect(wrapper.find('.tk-stage').text()).toContain('New bio line');

      // Filter changes to avatar only
      const avatarChip = wrapper.findAll('.tk-changes-card .ui-chip').find((b) => b.text().includes('头像'));
      expect(avatarChip).toBeTruthy();
      await avatarChip.trigger('click');
      await settle(1);
      expect(wrapper.find('.tk-stage').text()).not.toContain('Old bio line');
      expect(wrapper.find('.tk-stage').text()).toContain('头像更新');

      // Inline memo save
      const textarea = wrapper.find('.tk-memo-input');
      await textarea.setValue('Updated memo note');
      const saveBtn = wrapper.findAll('.tk-memo-card button').find((b) => b.text().includes('保存备注'));
      await saveBtn.trigger('click');
      await settle();
      expect(memoPayload).toEqual({ userId: 'usr_alpha', memo: 'Updated memo note' });

      // Switch to second roster item
      const rosterBtns = wrapper.findAll('.tk-roster-item');
      expect(rosterBtns.length).toBe(2);
      await rosterBtns[1].trigger('click');
      await settle();
      expect(wrapper.find('.tk-stage .tk-hero__name').text()).toBe('BetaSubject');
      expect(wrapper.find('.tk-stage').text()).toContain('AFK');
      expect(log.unmatched.filter((u) => u.includes('/api/'))).toEqual([]);
    });

    it('opens add tracked user dialog and submits direct userId', async () => {
      let addedBody = null;
      installFetch({
        routes: [
          [/\/api\/dashboard\/tracked\?/, { tracked: trackedRows }],
          [/\/api\/dashboard\/tracked-changes/, { changes: [] }],
          [/\/api\/dashboard\/tracked$/, (_url, init) => {
            addedBody = JSON.parse(init.body);
            return { ok: true, added: true, userId: addedBody.userId };
          }],
        ],
      });

      wrapper = mount(TrackedView, mountOptions());
      await settle();

      const addBtn = wrapper.findAll('button').find((b) => b.text().includes('添加追踪'));
      expect(addBtn).toBeTruthy();
      await addBtn.trigger('click');
      await settle(2);

      // Switch segmented mode to direct user ID
      const directTab = wrapper.findAll('.ui-seg__tab').find((b) => b.text().includes('输入用户 ID'));
      expect(directTab).toBeTruthy();
      await directTab.trigger('click');
      await settle(1);

      const idInput = wrapper.find('#tk-direct-id-input');
      await idInput.setValue('usr_12345678-1234-1234-1234-1234567890ab');
      const submitBtn = wrapper.findAll('.tk-direct-row button').find((b) => b.text().includes('添加'));
      await submitBtn.trigger('click');
      await settle();

      expect(addedBody).toEqual({ userId: 'usr_12345678-1234-1234-1234-1234567890ab' });
    });

    it('opens mobile drawer when tapping a roster row on narrow viewports', async () => {
      store.isMobile = true;
      installFetch({
        routes: [
          [/\/api\/dashboard\/tracked\?/, { tracked: trackedRows }],
          [/\/api\/dashboard\/tracked-changes/, { changes: [] }],
        ],
      });

      wrapper = mount(TrackedView, mountOptions());
      await settle();

      expect(wrapper.find('.tk-stage').exists()).toBe(false);
      await wrapper.find('.tk-roster-item').trigger('click');
      await settle(2);

      expect(wrapper.find('.tk-mobile-drawer').exists()).toBe(true);
      expect(wrapper.find('.tk-mobile-drawer').text()).toContain('AlphaSubject');
    });
  });

  describe('FeedView mobile timeline, filter drawer & scan cap', () => {
    const sampleEvents = [
      {
        eventId: 'ev-loc-1',
        type: 'friend-location',
        userId: 'usr_f1',
        displayName: 'Alice',
        trustLevel: 'trusted',
        previousLocation: 'wrld_secret:999~private(usr_owner)',
        previousWorldId: 'wrld_secret',
        previousWorldName: 'SecretRoomShouldBeHidden',
        previousWorldImageUrl: 'https://example.com/secret-origin.png',
        worldId: 'wrld_harbor',
        worldName: 'Sunset Harbor',
        worldImageUrl: 'https://example.com/world.png',
        location: 'wrld_harbor:12345~hidden(usr_f1)~region(jp)',
        instanceType: 'hidden',
        region: 'jp',
        instanceId: '12345',
        source: 'websocket',
        createdAt: '2026-12-10T12:00:00Z',
      },
    ];

    it('expands mobile activity card on tap and enforces private origin room rule', async () => {
      store.isMobile = true;
      store.friends = [{ userId: 'usr_f1', displayName: 'Alice', isOnline: true }];
      store.feedEvents = sampleEvents;
      store.feedHasMore = false;
      store.feedTotal = 1;

      installFetch({ routes: [] });
      wrapper = mount(FeedView, mountOptions());
      await settle();

      const card = wrapper.find('.fv-mcard');
      expect(card.exists()).toBe(true);
      // Private previous location must render 私人房间 and hide previousWorldName
      expect(card.text()).toContain('私人房间');
      expect(card.text()).not.toContain('SecretRoomShouldBeHidden');
      expect(card.text()).toContain('Sunset Harbor');

      // Tapping mobile card expands detail panel (not blocked on mobile!)
      expect(wrapper.find('.fv-detail-panel').exists()).toBe(false);
      await card.trigger('click');
      await settle(1);

      const panel = wrapper.find('.fv-detail-panel');
      expect(panel.exists()).toBe(true);
      expect(panel.text()).toContain('只看此人');
      expect(panel.text()).toContain('只看此世界');
      expect(panel.text()).toContain('复制 ID');
    });

    it('opens mobile bottom filter drawer when filter button is clicked', async () => {
      store.isMobile = true;
      store.feedEvents = sampleEvents;
      store.feedHasMore = false;

      installFetch({ routes: [] });
      wrapper = mount(FeedView, mountOptions());
      await settle();

      const filterBtn = wrapper.find('.fv-mfilter-btn');
      expect(filterBtn.exists()).toBe(true);
      await filterBtn.trigger('click');
      await settle(2);

      const drawer = wrapper.find('.fv-filter-drawer');
      expect(drawer.exists()).toBe(true);
      expect(drawer.text()).toContain('时间范围');
      expect(drawer.text()).toContain('事件类型');
      expect(drawer.text()).toContain('Twitch 掉宝');
    });

    it('renders feedScanCapped banner and invokes loadMoreFeed manual scan on click', async () => {
      store.feedEvents = sampleEvents;
      store.feedHasMore = true;
      store.feedScanCapped = true;
      store.feedScannedCount = 250;

      const log = installFetch({
        routes: [
          [/\/api\/dashboard\/events/, { events: [], total: 1 }],
        ],
      });

      wrapper = mount(FeedView, mountOptions());
      await settle();

      const banner = wrapper.find('.fv-cap-banner');
      expect(banner.exists()).toBe(true);
      expect(banner.text()).toContain('250');

      const contBtn = banner.find('button');
      expect(contBtn.text()).toContain('继续向前查找');
      await contBtn.trigger('click');
      await settle();

      expect(log.urls.some((u) => u.includes('/api/dashboard/events'))).toBe(true);
    });

    it('renders symmetric origin and destination world pills for non-private worlds and hides private origin world info', async () => {
      store.friends = [{ userId: 'usr_f1', displayName: 'Alice', isOnline: true }];
      store.feedEvents = [
        {
          eventId: 'ev-loc-public-move',
          type: 'friend-location',
          userId: 'usr_f1',
          displayName: 'Alice',
          trustLevel: 'trusted',
          previousLocation: 'wrld_origin:111~public(usr_o)~region(us)',
          previousWorldId: 'wrld_origin',
          previousWorldName: 'Origin Meadow',
          previousWorldImageUrl: 'https://example.com/origin.png',
          worldId: 'wrld_dest',
          worldName: 'Destination Lounge',
          worldImageUrl: 'https://example.com/dest.png',
          location: 'wrld_dest:222~hidden(usr_f1)~region(jp)',
          instanceType: 'hidden',
          region: 'jp',
          instanceId: '222',
          source: 'websocket',
          createdAt: '2026-12-10T13:00:00Z',
        },
        ...sampleEvents,
      ];
      store.feedHasMore = false;
      store.feedTotal = 2;

      installFetch({ routes: [] });
      wrapper = mount(FeedView, mountOptions());
      await settle();

      const cards = wrapper.findAll('.fv-trow');
      expect(cards.length).toBe(2);

      // Non-private move: BOTH origin and destination render .fv-world-pill + .fv-world-pill__thumb symmetrically
      const publicPills = cards[0].findAll('.fv-world-pill');
      expect(publicPills.length).toBe(2);
      expect(publicPills[0].classes()).toContain('is-origin');
      expect(publicPills[0].classes()).not.toContain('has-no-thumb');
      expect(publicPills[0].find('.fv-world-pill__thumb').attributes('src')).toBe('https://example.com/origin.png');
      expect(publicPills[0].find('.fv-world-pill__name').text()).toBe('Origin Meadow');
      expect(publicPills[0].find('.fv-inst').text()).toContain('111');

      expect(publicPills[1].classes()).not.toContain('is-origin');
      expect(publicPills[1].classes()).not.toContain('has-no-thumb');
      expect(publicPills[1].find('.fv-world-pill__thumb').attributes('src')).toBe('https://example.com/dest.png');
      expect(publicPills[1].find('.fv-world-pill__name').text()).toBe('Destination Lounge');
      expect(publicPills[1].find('.fv-inst').text()).toContain('222');

      // Private origin: renders 私人房间 and hides BOTH previousWorldName and previousWorldImageUrl
      const privatePills = cards[1].findAll('.fv-world-pill');
      expect(privatePills.length).toBe(2);
      expect(privatePills[0].classes()).toContain('is-origin');
      expect(privatePills[0].classes()).toContain('has-no-thumb');
      expect(privatePills[0].text()).toContain('私人房间');
      expect(privatePills[0].text()).not.toContain('SecretRoomShouldBeHidden');
      expect(privatePills[0].find('.fv-world-pill__thumb').exists()).toBe(false);
      expect(privatePills[0].html()).not.toContain('secret-origin.png');

      expect(privatePills[1].find('.fv-world-pill__thumb').attributes('src')).toBe('https://example.com/world.png');
      expect(privatePills[1].find('.fv-world-pill__name').text()).toBe('Sunset Harbor');
    });
  });
});
