// View specs (part A): Announcements, Avatars, Booth, Charts, Events, Favorites, Feed, Friends.
export default [
  {
    file: 'AnnouncementsView.vue',
    id: 'announcements',
    routes: [
      [/\/api\/dashboard\/group-announcements-all/, {
        announcements: [
          {
            eventId: 'evt-ann-1',
            groupId: 'grp_ann1',
            groupName: 'Test Group Alpha',
            title: 'Weekly Meetup Notice',
            text: 'Meetup starts Saturday evening.',
            createdAt: '2026-12-10T10:00:00Z',
          },
        ],
      }],
    ],
    expectText: ['Test Group Alpha', 'Weekly Meetup Notice'],
  },
  {
    file: 'AvatarsView.vue',
    id: 'avatars',
    routes: [
      [/\/api\/dashboard\/avatars/, {
        current: { avatarId: 'avtr_a1' },
        avatars: [
          {
            avatarId: 'avtr_a1',
            name: 'Aria Test Avatar',
            authorName: 'MakerOne',
            releaseStatus: 'private',
          },
        ],
        favoriteAvatars: [],
      }],
    ],
    expectText: ['Aria Test Avatar', 'MakerOne'],
  },
  {
    file: 'BoothView.vue',
    id: 'booth',
    routes: [
      [/\/api\/dashboard\/booth-searches/, { searches: [{ query: 'kimono' }] }],
      [/\/api\/dashboard\/booth-search/, {
        results: [
          {
            id: '9001',
            name: 'Cyber Jacket 3D',
            shopName: 'Atelier Test',
            price: '1200 JPY',
            wishlistCount: 42,
            url: 'https://booth.pm/items/9001',
          },
        ],
      }],
    ],
    async act(wrapper) {
      const input = wrapper.find('.bh-search input');
      await input.setValue('jacket');
      await wrapper.find('button[type="button"].ui-btn--primary').trigger('click');
    },
    expectText: ['Cyber Jacket 3D', 'Atelier Test'],
    failure: {
      async trigger(wrapper) {
        const input = wrapper.find('.bh-search input');
        await input.setValue('jacket');
        await wrapper.find('button[type="button"].ui-btn--primary').trigger('click');
      },
    },
  },
  {
    file: 'ChartsView.vue',
    id: 'charts',
    routes: [
      [/\/api\/dashboard\/stats/, {
        onlineNow: 5,
        totalEvents: 120,
        byHour: [{ label: '20', value: 12 }],
        byDay: [{ day: '2026-12-10', count: 18 }],
        byType: [{ type: 'friend-online', count: 30 }],
        topFriends: [{ userId: 'usr_1', displayName: 'ChartFriend', count: 25 }],
      }],
      [/\/api\/dashboard\/game-sessions/, { totalMinutes: 180, count: 4 }],
      [/\/api\/dashboard\/activity-heatmap/, {
        days: [{ date: '2026-12-10', hours: Array.from({ length: 24 }, (_, i) => (i === 20 ? 1 : 0)) }],
      }],
    ],
    expectText: ['ChartFriend', '120'],
    failure: {
      // ChartsView shows the error banner above its per-section empty placeholders.
      allowEmpty: true,
    },
  },
  {
    file: 'EventsView.vue',
    id: 'events',
    routes: [
      [/\/api\/dashboard\/community-events/, {
        events: [
          {
            id: 'ce-1',
            name: 'Community Jam',
            group_id: 'grp_jam1',
            group_name: 'Jam Group',
            start: '2026-12-19T12:00:00Z',
            start_bj: '12/19 20:00',
            category_zh: '音乐',
          },
        ],
      }],
      [/\/api\/dashboard\/calendar/, {
        events: [
          {
            id: 'cal-1',
            title: 'Official Showcase',
            startsAt: '2026-12-20T12:00:00Z',
            category: 'hangout',
          },
        ],
        hasNext: false,
      }],
    ],
    expectText: ['Community Jam', 'Official Showcase'],
  },
  {
    file: 'FavoritesView.vue',
    id: 'favorites',
    routes: [
      [/type=groups/, { groups: [{ name: 'worlds1', displayName: 'Fav Worlds', type: 'world', tag: 'worlds1' }] }],
      [/type=worlds/, {
        worlds: [
          {
            worldId: 'wrld_fav1',
            worldName: 'Favorite Sanctuary',
            authorName: 'WorldSmith',
            favoriteGroup: 'worlds1',
          },
        ],
      }],
      [/type=avatars/, { avatars: [] }],
      [/type=friends/, { favorites: [] }],
    ],
    expectText: ['Favorite Sanctuary', 'WorldSmith'],
  },
  {
    file: 'FeedView.vue',
    id: 'feed',
    setup(store) {
      store.friends = [{ userId: 'usr_f1', displayName: 'Alice', isOnline: true, status: 'active' }];
      store.feedEvents = [
        {
          eventId: 'ev-1',
          type: 'friend-location',
          userId: 'usr_f1',
          displayName: 'Alice',
          worldId: 'wrld_1',
          worldName: 'Sunset Harbor',
          location: 'wrld_1:12345~region(jp)',
          createdAt: '2026-12-10T12:00:00Z',
        },
      ];
      store.feedHasMore = false;
      store.feedLoading = false;
      store.loadError = '';
    },
    routes: [],
    expectText: ['Alice', 'Sunset Harbor'],
    failure: {
      showsMessage: false,
      async trigger(wrapper) {
        await wrapper.find('button[title="刷新动态"]').trigger('click');
      },
    },
  },
  {
    file: 'FriendsView.vue',
    id: 'friends',
    setup(store) {
      store.me = { userId: 'usr_me', location: 'wrld_1:100' };
      store.friends = [
        {
          userId: 'usr_f1',
          displayName: 'BobFriend',
          isOnline: true,
          status: 'active',
          worldId: 'wrld_2',
          worldName: 'Test Plaza',
          location: 'wrld_2:200',
        },
      ];
      store.onlineFriends = store.friends;
      store.friendGroups = { sameInstance: [], sameWorld: [], byWorld: [], otherOnline: [], offline: [] };
    },
    routes: [],
    expectText: ['BobFriend', 'Test Plaza'],
    failure: { none: 'reads store.friends directly' },
  },
];
