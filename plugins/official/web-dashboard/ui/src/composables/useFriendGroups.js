// composables/useFriendGroups.js — RightBar 与 FriendsView 共享的好友分组/状态逻辑（C5 去重）
// 曾因两份独立实现导致"两边不一致"被用户抓到；状态色/签名/分组/折叠统一在此。
import { computed, ref } from 'vue';
import { store } from '../store.js';
import { isWebOnline, locLabel, locLabelFull, statusLabels, specialLocationLabel, parseLoc } from '../utils.js';

// 2026-11-17 第 250 轮：状态色改为 CSS 变量（与第 211 轮的信任等级色同样处理）。
// 原实现硬编码 5 个色值 —— 它们是业务语义色，应该在 style.css 里定义，
// 这样深色主题能各取所需（当前硬编码值在白底上 contrast 只有 2-3:1）。
export const STATUS_COLORS = {
  active: 'var(--status-active)',
  'join me': 'var(--status-joinme)',
  'ask me': 'var(--status-askme)',
  busy: 'var(--status-busy)',
  offline: 'var(--status-offline)',
};
export function statusColor(s) { return STATUS_COLORS[s] || 'var(--status-offline)'; }
// 状态点：离线=空心描边 / 在线（含网页在线）=实际在线状态色（用户定稿）
export function friendDotStyle(f) {
  // 2026-11-17 第 250 轮：原写法硬编码 #4a4f5a（冷灰蓝）—— 全站唯一一处业务代码里的硬编码颜色，
  // 且与项目 --text-dim（#61616b，中性灰）不一致。改为走令牌。
  if (!f.isOnline) return { background: 'transparent', border: '1px solid var(--text-dim)' };
  const c = STATUS_COLORS[f.status] || 'var(--status-active)';
  return { background: c, border: '1px solid ' + c };
}

export function useFriendGroups() {
  // 分组折叠（点分组头切换）。2026-11-17 第 98 轮：
  // **离线组默认折叠** —— 实测有 41 个离线好友，展开时占 3-4 屏，
  // 每次刷新都要手动折一次。折叠状态本身不做持久化（那是临时浏览状态，不是配置），
  // 但把「离线默认收起」做成初始值，既省掉重复操作，也不会让用户找不到离线的人。
  //
  // 判断依据：主题/搜索历史这类**配置**要持久化；折叠这类**当前视图状态**不持久化，
  // 但可以选一个更聪明的初始值。
  const collapsed = ref(new Set(['offline']));
  function toggleGroup(key) {
    const s = new Set(collapsed.value);
    if (s.has(key)) s.delete(key); else s.add(key);
    collapsed.value = s;
  }
  function isCollapsed(key) { return collapsed.value.has(key); }

  // 同实例好友：自己位置相同的在线好友（list 由调用方决定来源——右侧栏排除收藏、好友页含收藏）
  function sameInstanceOf(list) {
    const me = store.me;
    if (!me || !me.location) return [];
    const myLoc = String(me.location);
    if (myLoc.startsWith('offline') || myLoc.startsWith('traveling') || !myLoc.includes(':')) return [];
    return (list || []).filter((f) => f.location === myLoc);
  }

  // 我当前所在世界 ID（location 首段 wrld_xxx），不在世界中返回空串
  function myWorldId() {
    const loc = store.me && store.me.location;
    if (!loc || loc === 'offline' || loc === 'traveling' || !loc.includes(':')) return '';
    const wid = loc.split(':')[0];
    return wid.startsWith('wrld_') ? wid : '';
  }

  // 同世界好友：与我同一世界但不同实例的在线好友（排除同实例与网页在线；收藏去重同同实例约定——由调用方的入参决定）
  function sameWorldOf(list) {
    const wid = myWorldId();
    if (!wid) return [];
    const myLoc = store.me.location;
    const si = new Set(sameInstanceOf(list).map((f) => f.userId));
    return (list || []).filter((f) => f.worldId === wid && f.location !== myLoc && !si.has(f.userId) && !isWebOnline(f));
  }

  // 实例键（location 里 `worldId:` 之后整段，含 ~region/~hidden 等修饰）——判断「是否同一房间」
  // 实例键（房间号 + 修饰段）——判断「是否同一房间」。
  // 2026-11-17（复审 EMeow 💡1）：改用 parseLoc 而不是「第一个冒号之后整段」。
  // 原实现把 traveling:wrld_abc:1 的房间键算成 'wrld_abc:1'，而 locLabelFull 已按 '1' 渲染 ⇒
  // 同组内「传送中的同一实例」与「已到达的同一实例」会被算成两个房间，误显示「（N 房间）」。
  function instanceKeyOf(f) {
    const p = parseLoc((f && f.location) || '');
    if (!p || !p.instanceId) return '';
    // 保留修饰段（~region/~hidden 等）：同号不同 region 是不同实例，不能合并
    const loc = String((f && f.location) || '');
    const i = loc.indexOf(':');
    const rest = i > 0 ? loc.slice(i + 1) : '';
    const tilde = rest.indexOf('~');
    return p.instanceId + (tilde >= 0 ? rest.slice(tilde) : '');
  }
  // 房间标签（如「好友+ · JP · 41317」）——世界分组内每张卡片用它标明自己所在的房间
  function roomLabelOf(f) {
    const loc = (f && f.location) || '';
    return loc && loc !== 'offline' && loc !== 'traveling' ? locLabelFull(loc) : '';
  }

  // 世界分组：按 worldId 分组 + 网页端在线独立组（签名优先规则在 statusText）
  // 同实例 / 同世界好友不进世界分组（各自有专属分组区，避免同一人出现两处）
  function groupByWorld(list) {
    const si = new Set(sameInstanceOf(list).map((f) => f.userId));
    const sw = new Set(sameWorldOf(list).map((f) => f.userId));
    const web = (list || []).filter((f) => !si.has(f.userId) && !sw.has(f.userId) && isWebOnline(f));
    const inGame = (list || []).filter((f) => !si.has(f.userId) && !sw.has(f.userId) && !isWebOnline(f));
    const m = new Map();
    for (const f of inGame) {
      const k = f.worldId || 'none';
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(f);
    }
    const gs = [...m.entries()].map(([wid, l]) => {
      // 世界名：组内**任一人**有名字就用（2026-11-17 修）——
      // 原实现只看 l[0]，同一世界里只要排在第一的那个人 worldName 为空（缓存尚未回填），
      // 整组就掉 fallback，即使组内其他人明明有名字。
      const namedOne = l.find((f) => f.worldName && f.worldName !== wid);
      // 真实世界 ID：必须是 wrld_ 前缀（复审 EMeowAGENT ⚠️1）——
      // 原判据只排除 'none' / 'private'，于是 traveling / offline / local 这类**特殊纯值**
      // 会被当成世界 ID 直接上屏（实测标题出现英文裸值 "traveling" / "offline"）。
      const isRealWorld = String(wid || '').startsWith('wrld_');
      // 组标题（参照 VRCX 的 getLocationText：有真实 worldId 就显示它，绝不发明「未知」标签）：
      //   ① 有名字             → 世界名
      //   ② 真实 worldId 无名字 → 直接显示 worldId（准确、可复制去查，VRCX 同做法）
      //   ③ private            → 私密实例（VRChat 不公开房间号，无从得知）
      //   ④ 其余特殊纯值        → 复用 specialLocationLabel（传送中 / 离线 / 本地房间…），
      //                          不另造第三套标签表（复审 EMeowAGENT ⚠️1）
      //   ⑤ wid === 'none'     → 「位置未知」。
      //      ⚠️ 不能写「网页端在线」（复审 Lian-Hu 🔴1 / EMeowAGENT 🔴1）：
      //      落进这个桶的是「游戏端在线但 location 字段丢了」的人，而 isWebOnline 对他们返回 false
      //      （那是本 PR 自己新增的判据）⇒ 两处打架，且会与真正的网页在线组**撞成两个同名分组**。
      let fallback;
      if (wid === 'private') fallback = '私密实例';
      else if (isRealWorld) fallback = wid;
      else if (wid === 'offline' || wid === 'offline:offline') {
        // ⚠️ 不能给「离线」：落进这个桶的人 `isOnline === true`、platform 是游戏客户端、
        // 只是 location/worldId 字段丢了（刚登录未进世界 / 菜单里）—— 行文案会写「在线」，
        // 组标题写「离线」就是自相矛盾（复审 EMeowAGENT ⚠️2 实测）。与 none 桶同口径。
        fallback = '位置未知';
      }
      else if (wid && wid !== 'none') fallback = specialLocationLabel(wid) || '位置未知';
      else fallback = '位置未知';
      // 房间维度（2026-09-15）：同一世界的不同实例此前会被当成一个组、组标题只有世界名，
      // 用户看到两人像在一起、实际不在同一房间（实测实例号 41317 vs 03806）。这里补出房间数，
      // 由视图在组头标注「N 个房间」、并在成员卡片上显示各自房间标签。
      const roomKeys = new Set(l.map((f) => instanceKeyOf(f)).filter(Boolean));
      // 位置标签（房间号 · 实例类型 · 区域）：只要有真实 worldId 就展示，
      // 与「有没有世界名」解耦 —— 名字查不到不代表位置信息拿不到。
      // 取源也解耦（复审 EMeowAGENT 💡1）：**优先组内 location 是真实实例串的人**，
      // 原实现取 namedOne 或 l[0]，若那个人 location 是过期 offline，realLoc 仍为空、
      // 即使别人带完整实例串 —— 与「名字查不到 ≠ 位置拿不到」的初衷不符。
      // 2026-11-17 第 68 轮（同步 PR #319 第 5 轮复审 💡）：判据从 `startsWith('wrld_')` 改为
      // `parseLoc(loc).instanceId` 非空。原判据有两个盲点（都已实测复现）：
      //   ① `traveling:wrld_abc:1` 不以 wrld_ 开头 ⇒ 被跳过，即使它是唯一的真实实例串；
      //   ② 裸 `wrld_abc`（无实例段）会**先命中**并返回 locLabelFull('wrld_abc') = ''
      //      ⇒ 组头空标签，而后面明明有人带完整实例串。
      const locSource = l.find((f) => {
        const p = parseLoc(String(f.location || ''));
        return !!(p && p.instanceId);
      }) || namedOne || l[0];
      const realLoc = isRealWorld && locSource && locSource.location ? locLabelFull(locSource.location) : '';
      // 2026-11-17 第 68 轮：把「loc 标签的来源 location 串」一并带出。
      // 视图层此前用 g.list[0].location 作点击目标 —— 那是**组内第一个人**，
      // 与 loc 的来源（locSource，可能不是同一个人）不同源 ⇒ 点开的房间与看到的不是同一间。
      // 例：第一个人 location='offline'（过期），locSource 选中第三人的完整实例串。
      const locFrom = isRealWorld && locSource && locSource.location ? String(locSource.location) : '';
      return {
        label: namedOne ? namedOne.worldName : fallback,
        list: l,
        worldId: wid,
        loc: realLoc,
        locFrom,
        roomCount: roomKeys.size,
        mixedRooms: roomKeys.size > 1,
        // 供组头提示「世界名待补」——真实世界但没人知道名字（视图已接入，见 RightBar）
        nameUnavailable: !namedOne && isRealWorld,
      };
    });
    if (web.length) gs.push({ label: '网页端在线', list: web });
    return gs;
  }

  // 好友行文案：签名优先（离线有签名也显示签名，用户定稿）；网页在线归"网页端在线"组
  function statusText(f) {
    if (isWebOnline(f)) return f.statusDescription || '网页在线';
    if (f.statusDescription) return f.statusDescription;
    if (!f.isOnline) return '离线';
    return statusLabels[f.status] || '在线';
  }
  function locText(f) {
    if (isWebOnline(f) || !f.isOnline) return '';
    return locLabel(f.location) || '';
  }
  function avatarOf(f) { return f.userIcon || f.avatarUrl || ''; }
  function groupIcon(g) {
    const list = g && g.list;
    const f = Array.isArray(list) ? list.find((m) => m && m.worldImageUrl) : null;
    return f ? f.worldImageUrl : '';
  }
  function nameFor(f) { return store.nicknameMap[f.userId] || f.displayName || '?'; }

  return { collapsed, toggleGroup, isCollapsed, sameInstanceOf, sameWorldOf, myWorldId, groupByWorld, statusText, locText, avatarOf, groupIcon, nameFor, instanceKeyOf, roomLabelOf };
}
