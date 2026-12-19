// View specs (part B): Groups, Logs, Moderation, Notifications, Open, Placeholder, Players, Prints.
export default [
  {
    file: 'GroupsView.vue',
    id: 'groups',
    routes: [
      [/\/api\/dashboard\/my-groups/, {
        groups: [
          {
            groupId: 'grp_bld1',
            name: 'Builders Guild',
            shortCode: 'BLD',
            memberCount: 84,
            myRoles: ['Member'],
          },
        ],
      }],
      [/\/api\/dashboard\/group-invites/, { invites: [] }],
      [/\/api\/dashboard\/group-announcements/, { announcements: [] }],
    ],
    expectText: ['Builders Guild', 'BLD'],
  },
  {
    file: 'LogsView.vue',
    id: 'logs',
    routes: [
      [/\/api\/dashboard\/ops-log/, {
        items: [
          {
            ts: '2026-12-10T08:30:00Z',
            kind: 'auth',
            message: 'Session authenticated cleanly',
            level: 'info',
          },
        ],
      }],
    ],
    expectText: ['Session authenticated cleanly'],
  },
  {
    file: 'ModerationView.vue',
    id: 'moderation',
    routes: [
      [/\/api\/dashboard\/moderation/, {
        blocked: [
          {
            userId: 'usr_blk1',
            displayName: 'BlockedUserOne',
            type: 'block',
            created: '2026-12-01T00:00:00Z',
          },
        ],
        muted: [],
      }],
    ],
    expectText: ['BlockedUserOne'],
  },
  {
    file: 'NotificationsView.vue',
    id: 'notifications',
    routes: [
      [/\/api\/dashboard\/notifications\/unread-count/, { count: 1 }],
      [/\/api\/dashboard\/notifications/, {
        notifications: [
          {
            id: 'noti-1',
            type: 'friendRequest',
            senderUsername: 'RequesterZero',
            senderUserId: 'usr_req0',
            createdAt: '2026-12-10T09:00:00Z',
            seen: false,
          },
        ],
        history: [],
      }],
    ],
    expectText: ['RequesterZero'],
  },
  {
    file: 'OpenView.vue',
    id: 'open',
    routes: [],
    async act(wrapper) {
      const input = wrapper.find('.op-input input');
      await input.setValue('wrld_cafe1234');
    },
    expectText: ['wrld_cafe1234'],
    failure: { none: 'pure client-side ID and URL parser' },
  },
  {
    file: 'PlaceholderView.vue',
    id: 'placeholder',
    props: { view: 'unknown-view' },
    routes: [],
    expectText: ['返回实时动态'],
    failure: { none: 'static fallback view' },
  },
  {
    file: 'PlayersView.vue',
    id: 'players',
    routes: [
      [/\/api\/dashboard\/player-list/, {
        inInstance: true,
        location: 'wrld_1234:5678~region(jp)',
        world: { worldId: 'wrld_1234', name: 'Cozy Rooftop' },
        instance: { capacity: 16, nUsers: 3, platforms: { standalonewindows: 3 } },
        players: [
          {
            userId: 'usr_p1',
            displayName: 'RoomMateOne',
            status: 'active',
            trustLevel: 'trusted',
            isFriend: true,
          },
        ],
      }],
    ],
    expectText: ['Cozy Rooftop', 'RoomMateOne'],
  },
  {
    file: 'PrintsView.vue',
    id: 'prints',
    routes: [
      [/\/api\/dashboard\/prints/, {
        prints: [
          {
            printId: 'prnt_1',
            note: 'Memory Snapshot',
            worldName: 'Starlight Pier',
            authorName: 'PhotoUser',
            createdAt: '2026-12-10T11:00:00Z',
          },
        ],
      }],
      [/\/api\/dashboard\/gallery/, { images: [] }],
    ],
    expectText: ['Memory Snapshot', 'Starlight Pier'],
  },
];
