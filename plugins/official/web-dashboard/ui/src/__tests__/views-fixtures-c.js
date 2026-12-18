// View specs (part C): Recommend, Search, Settings, Tools, Tracked, WeeklyReport, Worlds, XWorlds.
export default [
  {
    file: 'RecommendView.vue',
    id: 'recommend',
    routes: [
      [/\/api\/dashboard\/recommend-worlds/, {
        recommended: [
          {
            worldId: 'wrld_rec1',
            name: 'Moonlit Garden',
            authorName: 'GardenMaker',
            score: 95,
            reasons: ['Cozy lighting'],
            canOpen: true,
          },
        ],
      }],
    ],
    expectText: ['Moonlit Garden', 'GardenMaker'],
  },
  {
    file: 'SearchView.vue',
    id: 'search',
    routes: [
      [/\/api\/dashboard\/search/, {
        results: [
          {
            kind: 'user',
            id: 'usr_srch1',
            name: 'SearchHitUser',
          },
        ],
      }],
    ],
    async act(wrapper) {
      const input = wrapper.find('.sv-input input');
      await input.setValue('SearchHit');
      await wrapper.find('button[type="button"].ui-btn--primary').trigger('click');
    },
    expectText: ['SearchHitUser'],
    failure: {
      async trigger(wrapper) {
        const input = wrapper.find('.sv-input input');
        await input.setValue('SearchHit');
        await wrapper.find('button[type="button"].ui-btn--primary').trigger('click');
      },
    },
  },
  {
    file: 'SettingsView.vue',
    id: 'settings',
    routes: [
      [/\/api\/dashboard\/dynamic-status/, {
        enabled: true,
        mode: 'fixed',
        template: 'Online {total}',
        separator: ' | ',
        onlineNow: 7,
      }],
    ],
    expectText: ['Online 7'],
  },
  {
    file: 'ToolsView.vue',
    id: 'tools',
    routes: [
      [/\/api\/dashboard\/weekly-report/, {
        topWorlds: [
          {
            worldId: 'wrld_top1',
            name: 'Top Lounge',
            visits: 5,
            minutes: 90,
          },
        ],
      }],
      [/\/api\/dashboard\/recent-worlds/, { worlds: [] }],
    ],
    expectText: ['Top Lounge'],
  },
  {
    file: 'TrackedView.vue',
    id: 'tracked',
    routes: [
      [/\/api\/dashboard\/tracked\?/, {
        tracked: [
          {
            userId: 'usr_trk1',
            displayName: 'TrackedSubject',
            status: 'active',
            location: 'offline',
            memo: 'Observed user',
          },
        ],
      }],
      [/\/api\/dashboard\/tracked-changes/, { changes: [] }],
    ],
    expectText: ['TrackedSubject', 'Observed user'],
  },
  {
    file: 'WeeklyReportView.vue',
    id: 'report',
    routes: [
      [/\/api\/dashboard\/weekly-report/, {
        period: { start: '2026-12-03T00:00:00Z', end: '2026-12-10T00:00:00Z' },
        overview: { activeDays: 5, totalMinutes: 240, worldsRisited: 8, companionUsers: 3 },
        daily: [{ day: '2026-12-10', minutes: 60, worlds: [] }],
        topWorlds: [{ worldId: 'wrld_wr1', name: 'Report Hub', minutes: 120, visits: 3 }],
        topCompanions: [{ userId: 'usr_c1', displayName: 'PartnerOne', matchCount: 4 }],
        groupActivities: [],
        ownPattern: { hourly: { 20: 5 }, peakHour: 20 },
      }],
    ],
    expectText: ['Report Hub', 'PartnerOne'],
    failure: { selector: '.wr-error' },
  },
  {
    file: 'WorldsView.vue',
    id: 'worlds',
    routes: [
      [/\/api\/dashboard\/recent-worlds/, {
        worlds: [
          {
            worldId: 'wrld_ws1',
            worldName: 'Visited Cafe',
            visits: 3,
            minutes: 45,
            lastSeen: '2026-12-10T10:00:00Z',
          },
        ],
      }],
      [/\/api\/dashboard\/friend-world-stats/, {
        stats: [
          {
            worldId: 'wrld_fws1',
            worldName: 'Friend Hot Spot',
            friendCount: 4,
          },
        ],
      }],
    ],
    expectText: ['Visited Cafe', 'Friend Hot Spot'],
  },
  {
    file: 'XWorldsView.vue',
    id: 'xworlds',
    routes: [
      [/\/api\/dashboard\/x-worlds/, {
        total: 1,
        creators: [{ screen_name: 'creator_one', display_name: 'Creator One' }],
        worlds: [
          {
            worldId: 'wrld_xw1',
            worldName: 'X Showcase World',
            creator: 'creator_one',
            tweetedAt: '2026-12-10T06:00:00Z',
          },
        ],
      }],
    ],
    expectText: ['X Showcase World'],
  },
];
