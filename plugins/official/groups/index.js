export default function register(api) {
  async function handleGetUserGroups({ userId, withDetails }) {
    let targetId = userId;
    if (!targetId) {
      const me = await api.vrchat.fetch('/auth/user');
      targetId = me?.id;
    }
    if (!targetId) throw new Error('Unable to determine target user id');
    const data = await api.vrchat.fetch(`/users/${encodeURIComponent(targetId)}/groups`);
    const groups = (data || []).map((g) => {
      const item = {};
      if (g.groupId !== undefined && g.groupId !== null) item.groupId = g.groupId;
      if (g.name !== undefined && g.name !== null) item.name = g.name;
      if (g.shortCode !== undefined && g.shortCode !== null) item.shortCode = g.shortCode;
      if (g.memberCount !== undefined && g.memberCount !== null) item.memberCount = g.memberCount;
      if (g.isVerified !== undefined && g.isVerified !== null) item.isVerified = g.isVerified;
      if (g.iconUrl !== undefined && g.iconUrl !== null) item.iconUrl = g.iconUrl;
      if (g.myRank !== undefined && g.myRank !== null) {
        item.myRank = typeof g.myRank === 'object' ? (g.myRank.id || null) : g.myRank;
      }
      return item;
    });
    if (withDetails && groups.length > 0) {
      const CONCURRENCY = 5;
      let idx = 0;
      const workers = Array.from({ length: Math.min(CONCURRENCY, groups.length) }, async () => {
        while (idx < groups.length) {
          const i = idx++;
          const g = groups[i];
          try {
            const d = await api.vrchat.fetch(`/groups/${encodeURIComponent(g.groupId)}`);
            if (d) {
              if (d.description) g.description = d.description;
              if (d.isVerified !== undefined && d.isVerified !== null) g.isVerified = d.isVerified;
            }
          } catch (e) { /* 单群失败忽略 */ }
        }
      });
      await Promise.all(workers);
    }
    return { userId: targetId, count: groups.length, groups };
  }

  async function resolveUserName(userId) {
    if (!userId) return null;
    try {
      const u = await api.vrchat.fetch(`/users/${encodeURIComponent(userId)}`);
      return (u && u.displayName) || null;
    } catch (e) {
      return null;
    }
  }

  async function handleGetGroupInfo({ groupId, includeAnnouncement }) {
    if (!groupId) throw new Error('groupId is required');
    const d = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}`);
    const result = { groupId: d.id };
    if (d.name !== undefined && d.name !== null) result.name = d.name;
    if (d.shortCode !== undefined && d.shortCode !== null) result.shortCode = d.shortCode;
    if (d.memberCount !== undefined && d.memberCount !== null) result.memberCount = d.memberCount;
    if (d.isVerified !== undefined && d.isVerified !== null) result.isVerified = d.isVerified;
    if (d.description !== undefined && d.description !== null) result.description = d.description;
    if (d.discordId !== undefined && d.discordId !== null) result.discordId = d.discordId;
    if (d.bannerId !== undefined && d.bannerId !== null) result.bannerId = d.bannerId;
    if (d.tags !== undefined && d.tags !== null) result.tags = d.tags;
    if (d.joinState !== undefined && d.joinState !== null) result.joinState = d.joinState;
    if (d.allowGroupJoinPrompt !== undefined && d.allowGroupJoinPrompt !== null) result.allowGroupJoinPrompt = d.allowGroupJoinPrompt;
    if (includeAnnouncement) {
      try {
        const a = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/announcement`);
        if (a && typeof a === 'object' && a.text) {
          result.announcement = {
            id: a.id, title: a.title, text: a.text,
            authorId: a.authorId, authorName: await resolveUserName(a.authorId),
            createdAt: a.createdAt, updatedAt: a.updatedAt,
            visibility: a.visibility,
          };
        } else {
          result.announcement = null;
        }
      } catch (e) {
        result.announcement = null;
      }
    }
    return result;
  }

  async function handleGetGroupInstances({ groupId }) {
    if (!groupId) throw new Error('groupId is required');
    const data = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/instances`);
    const instances = (data || []).map((inst) => ({
      instanceId: inst.instanceId,
      location: inst.location,
      memberCount: inst.memberCount,
      worldId: inst.world?.id || null,
      worldName: inst.world?.name || null,
      worldAuthor: inst.world?.authorName || null,
      worldCapacity: inst.world?.capacity || null,
      worldImageUrl: inst.world?.imageUrl || null,
    }));
    return { groupId, count: instances.length, instances };
  }

  async function handleGetGroupAnnouncement({ groupId }) {
    if (!groupId) throw new Error('groupId is required');
    try {
      const d = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/announcement`);
      if (!d || typeof d !== 'object' || !d.text) {
        return { groupId, announcement: null };
      }
      return {
        groupId,
        announcement: {
          id: d.id,
          title: d.title,
          text: d.text,
          authorId: d.authorId,
          authorName: await resolveUserName(d.authorId),
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
          visibility: d.visibility,
          imageUrl: d.imageUrl,
        },
      };
    } catch (e) {
      if (e.status === 403 || e.status === 404) return { groupId, announcement: null };
      throw e;
    }
  }

  /**
   * 公告写操作的权限自查（set / delete 共用）。
   * 返回 null = 有权限可写；否则返回一个**应直接回给调用方**的拒绝结果。
   */
  async function checkAnnouncementPermission(groupId) {
    const g = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}`);
    const permissions = Array.isArray(g?.myMember?.permissions) ? g.myMember.permissions : [];
    if (!permissions.includes('group-announcement-manage')) {
      return {
        groupId,
        permitted: false,
        message: 'Missing permission "group-announcement-manage" - your group role cannot manage announcements.',
      };
    }
    return null;
  }

  /**
   * 发布/覆盖群公告（POST /groups/{groupId}/announcement）。
   * ⚠️ 这是 legacy 的**单公告槽**：发布即覆盖已有公告（spec 原话 "will also remove all announcements"）。
   * 所以默认要求 confirm，且 sendNotification 默认 false（不主动打扰全员）。
   * 发之前先自查 myMember.permissions —— 权限不足时直接返回原因，
   * 不要拿一个 403 让上层去猜（403 只说明"发不出去"，说不清是权限、地域还是限流）。
   */
  async function handleSetGroupAnnouncement({ groupId, title, text, imageId, sendNotification, confirm }) {
    if (!groupId) throw new Error('groupId is required');
    if (!title) throw new Error('title is required');
    if (!text) throw new Error('text is required');
    if (confirm !== true) {
      return {
        groupId,
        confirmRequired: true,
        message: 'This REPLACES the group\'s existing announcement and (with sendNotification) pings every member. Pass confirm: true to publish.',
      };
    }
    const denied = await checkAnnouncementPermission(groupId);
    if (denied) return { ...denied, posted: false };
    const body = { title, text, sendNotification: sendNotification === true };
    if (imageId) body.imageId = imageId;
    // ⚠️ body 必须传**对象**：api.vrchat.fetch → ctx.api._request → _requestRaw 内部
    // 已经 `req.write(JSON.stringify(body))`；这里再 stringify 一次会**双重编码**
    // （服务端收到的是 JSON 字符串字面量而不是对象）。headers 也不必给——fetch 只读 method/body。
    let a;
    try {
      a = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/announcement`, { method: 'POST', body });
    } catch (e) {
      // 服务端 400 的原因（正文超长 / 含不被接受的字符等）原样带出来，
      // 别让上层只看到 "400 /groups/xxx/announcement" 去猜。
      // ⚠️ 只改写 400 —— 其它状态码与网络错误原样抛，不吞不改（有对应用例钉住）。
      const reason = e?.response?.error?.message;
      if (e?.status === 400 && typeof reason === 'string' && reason) {
        throw new Error(`发布群公告被 VRChat 拒绝（400）：${reason}`);
      }
      throw e;
    }
    return {
      groupId,
      posted: true,
      announcement: {
        id: a?.id,
        title: a?.title,
        text: a?.text,
        authorId: a?.authorId,
        authorName: await resolveUserName(a?.authorId),
        createdAt: a?.createdAt,
        updatedAt: a?.updatedAt,
      },
    };
  }

  /**
   * 删除群公告（DELETE /groups/{groupId}/announcement）。
   * ⚠️ **不可恢复**：legacy 单公告槽没有历史版本，删掉就没了，所以强制 confirm。
   */
  async function handleDeleteGroupAnnouncement({ groupId, confirm }) {
    if (!groupId) throw new Error('groupId is required');
    if (confirm !== true) {
      return {
        groupId,
        confirmRequired: true,
        message: 'This permanently deletes the group\'s current announcement (no history, not recoverable). Pass confirm: true to delete.',
      };
    }
    const denied = await checkAnnouncementPermission(groupId);
    if (denied) return { ...denied, deleted: false };
    await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/announcement`, { method: 'DELETE' });
    return { groupId, deleted: true };
  }

  // ────────────────── 群组帖子 posts（官方多帖接口）──────────────────
  // POST /groups/{gid}/announcement 是 legacy **单槽**：发新帖即顶掉旧帖（实测踩过事故）。
  // /groups/{gid}/posts 才是追加式时间线：POST 追加、PUT/DELETE 改删单条、GET 列表。
  // 权限位：实测群 roles 与 /groups/roleTemplates 里没有任何 "post" 权限，
  // 发帖沿用 group-announcement-manage（即 checkAnnouncementPermission）。

  function normalizePostVisibility(v) {
    const vis = v === undefined || v === null || v === '' ? 'group' : v;
    if (vis !== 'group' && vis !== 'public') {
      throw new Error(`visibility must be "group" or "public", got ${JSON.stringify(vis)}`);
    }
    return vis;
  }

  // 作者补名上限：resolveUserName 每次都打全局限流器（core/rate-limiter.js minInterval=2600ms），
  // 逐作者串行 ⇒ 一页上百个不同作者会占满共享额度到分钟级（实测 5 作者 16.4s）。
  // 超出上限的帖子 authorName 回 null，并留一行 INFO——本仓禁静默截断。
  const MAX_POST_AUTHOR_LOOKUPS = 10;

  async function handleGetGroupPosts({ groupId, n, offset, publicOnly }) {
    if (!groupId) throw new Error('groupId is required');
    const q = [];
    const addNum = (key, v) => {
      if (v === undefined || v === null || v === '') return;
      const i = parseInt(v, 10);
      if (Number.isFinite(i)) q.push(`${key}=${i}`);
    };
    addNum('n', n);
    addNum('offset', offset);
    if (publicOnly === true || publicOnly === 'true') q.push('publicOnly=true');
    else if (publicOnly === false || publicOnly === 'false') q.push('publicOnly=false');
    let data;
    try {
      data = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/posts${q.length ? `?${q.join('&')}` : ''}`);
    } catch (e) {
      // 与 get_group_announcement 同口径：非成员 / 无帖子不是故障，回空态不抛错
      if (e.status === 403 || e.status === 404) return { groupId, total: 0, count: 0, posts: [] };
      throw e;
    }
    const list = Array.isArray(data?.posts) ? data.posts : [];
    // 作者名按**去重后的 authorId** 查：逐帖各查一次会在每页白吃十几条 API 配额；
    // 再按 MAX_POST_AUTHOR_LOOKUPS 截断（见上），避免一页上百作者串行占满全局限流器。
    const names = new Map();
    const authorIds = [...new Set(list.map((p) => p.authorId).filter(Boolean))];
    const toResolve = authorIds.slice(0, MAX_POST_AUTHOR_LOOKUPS);
    for (const id of toResolve) {
      names.set(id, await resolveUserName(id));
    }
    if (authorIds.length > toResolve.length) {
      api.log(`[group] get_group_posts ${groupId}: 作者补名截断 ${toResolve.length}/${authorIds.length}（限流保护，其余 authorName=null；本仓禁静默截断）`);
    }
    const posts = list.map((p) => ({
      id: p.id,
      title: p.title,
      text: p.text,
      visibility: p.visibility,
      authorId: p.authorId,
      authorName: names.get(p.authorId) || null,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      imageUrl: p.imageUrl,
      roleIds: p.roleIds,
    }));
    return { groupId, total: data?.total ?? posts.length, count: posts.length, posts };
  }

  async function handleCreateGroupPost({ groupId, title, text, visibility, sendNotification, imageId, roleIds, confirm }) {
    if (!groupId) throw new Error('groupId is required');
    if (!title) throw new Error('title is required');
    if (!text) throw new Error('text is required');
    const vis = normalizePostVisibility(visibility);
    if (confirm !== true) {
      return {
        groupId,
        confirmRequired: true,
        message: 'This ADDS a post to the group feed; existing posts are kept. Pass confirm: true to publish.',
      };
    }
    const denied = await checkAnnouncementPermission(groupId);
    if (denied) return { ...denied, posted: false };
    const body = { title, text, visibility: vis, sendNotification: sendNotification === true };
    if (imageId) body.imageId = imageId;
    // 空数组语义 = 不定向（与不传等价），不要把它写进 body
    if (roleIds && (!Array.isArray(roleIds) || roleIds.length > 0)) body.roleIds = roleIds;
    let p;
    try {
      p = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/posts`, { method: 'POST', body });
    } catch (e) {
      const reason = e?.response?.error?.message;
      if (e?.status === 400 && typeof reason === 'string' && reason) {
        throw new Error(`发布群帖子被 VRChat 拒绝（400）：${reason}`);
      }
      throw e;
    }
    return {
      groupId,
      posted: true,
      post: {
        id: p?.id,
        title: p?.title,
        text: p?.text,
        visibility: p?.visibility,
        authorId: p?.authorId,
        authorName: await resolveUserName(p?.authorId),
        createdAt: p?.createdAt,
        updatedAt: p?.updatedAt,
      },
    };
  }

  async function handleUpdateGroupPost({ groupId, postId, title, text, visibility, confirm }) {
    if (!groupId) throw new Error('groupId is required');
    if (!postId) throw new Error('postId is required');
    const edits = {};
    if (title !== undefined && title !== null) edits.title = title;
    if (text !== undefined && text !== null) edits.text = text;
    if (visibility !== undefined && visibility !== null && visibility !== '') {
      edits.visibility = normalizePostVisibility(visibility);
    }
    if (Object.keys(edits).length === 0) {
      throw new Error('nothing to update: pass at least one of title / text / visibility');
    }
    if (confirm !== true) {
      return {
        groupId,
        postId,
        confirmRequired: true,
        message: 'This EDITS an existing group post in place - the old body is overwritten and cannot be restored from this tool. Pass confirm: true to save.',
      };
    }
    const denied = await checkAnnouncementPermission(groupId);
    if (denied) return { ...denied, updated: false };
    let p;
    try {
      p = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/posts/${encodeURIComponent(postId)}`, { method: 'PUT', body: edits });
    } catch (e) {
      const reason = e?.response?.error?.message;
      if (e?.status === 400 && typeof reason === 'string' && reason) {
        throw new Error(`修改群帖子被 VRChat 拒绝（400）：${reason}`);
      }
      throw e;
    }
    return {
      groupId,
      postId,
      updated: true,
      post: {
        id: p?.id,
        title: p?.title,
        text: p?.text,
        visibility: p?.visibility,
        authorId: p?.authorId,
        authorName: await resolveUserName(p?.authorId),
        createdAt: p?.createdAt,
        updatedAt: p?.updatedAt,
      },
    };
  }

  async function handleDeleteGroupPost({ groupId, postId, confirm }) {
    if (!groupId) throw new Error('groupId is required');
    if (!postId) throw new Error('postId is required');
    if (confirm !== true) {
      return {
        groupId,
        postId,
        confirmRequired: true,
        message: 'This permanently deletes one group post - NOT recoverable, this tool cannot restore it. '
          + 'Pass confirm: true to delete.',
      };
    }
    const denied = await checkAnnouncementPermission(groupId);
    if (denied) return { ...denied, deleted: false };
    await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/posts/${encodeURIComponent(postId)}`, { method: 'DELETE' });
    return { groupId, postId, deleted: true };
  }

  async function handleSearchGroups({ query, n }) {
    if (!query || typeof query !== 'string') throw new Error('query is required');
    const limit = Math.min(Math.max(parseInt(n, 10) || 30, 1), 100);
    const data = await api.vrchat.fetch(`/groups?query=${encodeURIComponent(query)}&n=${limit}`);
    const groups = (data || []).map((g) => {
      const item = {};
      if (g.id !== undefined && g.id !== null) item.groupId = g.id;
      if (g.name !== undefined && g.name !== null) item.name = g.name;
      if (g.shortCode !== undefined && g.shortCode !== null) item.shortCode = g.shortCode;
      if (g.memberCount !== undefined && g.memberCount !== null) item.memberCount = g.memberCount;
      if (g.isVerified !== undefined && g.isVerified !== null) item.isVerified = g.isVerified;
      if (g.description !== undefined && g.description !== null) item.description = g.description;
      return item;
    });
    return { query, count: groups.length, groups };
  }

  async function handleJoinGroup({ groupId }) {
    if (!groupId) throw new Error('groupId is required');
    try {
      const data = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/join`, { method: 'POST' });
      return { groupId, joined: true, membership: data?.membershipId ? { membershipId: data.membershipId } : undefined };
    } catch (e) {
      if (e.status === 400 && typeof e.response?.error?.message === 'string' && e.response.error.message.includes('already a member')) {
        return { groupId, joined: false, alreadyMember: true };
      }
      throw e;
    }
  }

  async function handleLeaveGroup({ groupId, confirm }) {
    if (!groupId) throw new Error('groupId is required');
    if (confirm !== true) {
      return { groupId, confirmRequired: true, message: 'Leaving a group removes you from it. Pass confirm: true to actually leave.' };
    }
    try {
      await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/leave`, { method: 'POST' });
      return { groupId, left: true };
    } catch (e) {
      if (e.status === 403 || e.status === 404 || e.status === 400) return { groupId, left: false, notMember: true };
      throw e;
    }
  }

  async function handlePeekGroupAnnouncement({ groupId, confirm }) {
    if (!groupId) throw new Error('groupId is required');
    if (confirm !== true) {
      return { groupId, confirmRequired: true, message: 'This auto-joins the group, reads its announcement, then leaves (members see the join feed). Pass confirm: true to proceed.' };
    }
    const g = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}`);
    const joinState = g?.joinState;
    if (joinState !== 'open') {
      return { groupId, joinState: joinState || 'unknown', peekable: false,
               message: joinState === 'request' ? 'Group requires request/approval - cannot auto-join.' :
                        joinState === 'invite' ? 'Group is invite-only - cannot auto-join.' : 'Group join state unknown.' };
    }
    let joinedNow = false;
    try {
      await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/join`, { method: 'POST' });
      joinedNow = true;
    } catch (e) {
      if (!(e.status === 400 && typeof e.response?.error?.message === 'string' && e.response.error.message.includes('already a member'))) {
        throw new Error(`join failed: ${e.status}`);
      }
    }
    try {
      const a = await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/announcement`);
      let announcement = null;
      if (a && typeof a === 'object' && a.text) {
        announcement = {
          id: a.id, title: a.title, text: a.text,
          authorId: a.authorId, authorName: await resolveUserName(a.authorId),
          createdAt: a.createdAt, updatedAt: a.updatedAt,
          visibility: a.visibility,
        };
      }
      return { groupId, joinState, peekable: true, joinedNow, announcement };
    } finally {
      if (joinedNow) {
        try { await api.vrchat.fetch(`/groups/${encodeURIComponent(groupId)}/leave`, { method: 'POST' }); } catch (e) { /* 退出失败忽略 */ }
      }
    }
  }

  async function handleGetGroupHeat({ days, startTime, endTime, topK = 5 }) {
    let start, end;
    if (startTime && endTime) {
      start = new Date(startTime).toISOString();
      end = new Date(endTime).toISOString();
    } else {
      const n = Math.min(Math.max(parseInt(days, 10) || 7, 1), 30);
      const bjNow = new Date(Date.now() + 8 * 60 * 60 * 1000);
      const todayStr = bjNow.toISOString().slice(0, 10);
      end = new Date(`${todayStr}T23:59:59.999+08:00`).toISOString();
      const first = new Date(`${todayStr}T00:00:00.000+08:00`);
      first.setUTCDate(first.getUTCDate() - (n - 1));
      start = new Date(`${first.toISOString().slice(0, 10)}T00:00:00.000+08:00`).toISOString();
    }
    const winLen = Date.parse(end) - Date.parse(start);
    if (!(winLen > 0)) throw new Error('Invalid time window');
    const prevStart = new Date(Date.parse(start) - winLen).toISOString();

    const groups = await api.consume('storage.getGroupHeat', start, end);
    const prev = await api.consume('storage.getGroupHeat', prevStart, start);

    const ranked = [...groups.entries()].map(([gid, s]) => {
      const prevCount = prev.has(gid) ? prev.get(gid).count : 0;
      const deltaPct = prevCount === 0
        ? (s.count > 0 ? 100 : 0)
        : Math.round(((s.count - prevCount) / prevCount) * 100);
      return {
        groupId: gid,
        name: '',
        memberCount: 0,
        activityCount: s.count,
        friendCount: s.users.size,
        worldCount: s.worlds.size,
        prevActivityCount: prevCount,
        trendPct: deltaPct,
      };
    }).sort((a, b) => b.activityCount - a.activityCount);

    const k = Math.min(Math.max(parseInt(topK, 10) || 5, 1), 10);
    const backfillN = Math.min(ranked.length, Math.max(10, k * 2));
    const backfillIds = new Set(ranked.slice(0, backfillN).map((g) => g.groupId));
    const cachedGids = [];
    for (const g of ranked) {
      if (!backfillIds.has(g.groupId)) continue;
      const cached = await api.consume('storage.getGroupCached', g.groupId);
      if (cached && cached.name) {
        g.name = cached.name;
        g.memberCount = cached.member_count || 0;
        cachedGids.push(g.groupId);
      }
    }
    const missing = ranked.filter((g) => backfillIds.has(g.groupId) && !cachedGids.includes(g.groupId));
    for (const g of missing) {
      try {
        const d = await api.vrchat.fetch(`/groups/${encodeURIComponent(g.groupId)}`);
        if (d) {
          g.name = d.name || g.groupId;
          g.memberCount = d.memberCount || 0;
          await api.consume('storage.upsertGroupCache', {
            groupId: g.groupId, name: d.name || '', description: d.description || '',
            memberCount: d.memberCount || 0,
          });
        } else g.name = g.groupId;
      } catch { g.name = g.groupId; }
    }
    const heatmap = {};
    const rankByName = new Map(ranked.map((g) => [g.groupId, g.name]));
    for (const [gid, s] of [...groups.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, k)) {
      const cells = {};
      for (const [key, count] of s.hourly) {
        const [dow, hour] = key.split(':');
        if (!cells[dow]) cells[dow] = {};
        cells[dow][hour] = count;
      }
      heatmap[gid] = { name: rankByName.get(gid) || gid, cells };
    }

    return {
      window: { start, end, prevStart },
      totalActivity: ranked.reduce((a, g) => a + g.activityCount, 0),
      groupCount: ranked.length,
      groups: ranked,
      heatmap,
    };
  }

  api.registerTool({
    name: 'get_user_groups',
    description: '[group] List groups a user has joined (default: current account). withDetails=true also fetches descriptions.',
    inputSchema: {
      type: 'object',
      properties: {
        userId: { type: 'string', description: 'VRChat user id (usr_...); omit to use the authenticated account' },
        withDetails: { type: 'boolean', description: 'When true, also fetch each group\'s description (slower, ~1 req/group; failures skipped)' },
      },
    },
    handler: async (args) => handleGetUserGroups(args),
  });

  /** 收到的群组邀请（/users/{id}/groups/invited；self-only——他人 403 隐私门槛，2026-09-10 实测） */
  async function handleGetGroupInvites({ userId }) {
    let targetId = userId;
    if (!targetId) {
      const me = await api.vrchat.fetch('/auth/user');
      targetId = me?.id;
    }
    if (!targetId) throw new Error('Unable to determine target user id');
    const data = await api.vrchat.fetch(`/users/${encodeURIComponent(targetId)}/groups/invited`);
    const invites = (data || []).map((g) => ({
      groupId: g.groupId || g.id || null,
      name: g.name || '',
      shortCode: g.shortCode || null,
      memberCount: g.memberCount ?? null,
      isVerified: g.isVerified ?? null,
      iconUrl: g.iconUrl || null,
      description: g.description ? String(g.description).slice(0, 200) : null,
    }));
    return { userId: targetId, total: invites.length, invites };
  }

  api.registerTool({
    name: 'get_group_invites',
    description: '[group] List pending group invites for an account. Self only (VRChat 403s other users\' invites). Includes name/memberCount/description.',
    inputSchema: {
      type: 'object',
      properties: {
        userId: { type: 'string', description: 'VRChat user id (usr_...); omit to use the authenticated account' },
      },
    },
    handler: async (args) => handleGetGroupInvites(args),
  });

  api.registerTool({
    name: 'get_group_info',
    description: '[group] Get a VRChat group\'s details (name, member count, description, verified status). includeAnnouncement=true also fetches the announcement.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
        includeAnnouncement: { type: 'boolean', description: 'When true, also fetch the group announcement (null if none / not a member)' },
      },
      required: ['groupId'],
    },
    handler: async (args) => handleGetGroupInfo(args),
  });

  api.registerTool({
    name: 'get_group_instances',
    description: '[group] List a group\'s currently open group instances (rooms). Empty array = no rooms open.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
      },
      required: ['groupId'],
    },
    handler: async (args) => handleGetGroupInstances(args),
  });

  api.registerTool({
    name: 'get_group_announcement',
    description: '[group] Get a group\'s announcement post (title/text/author/createdAt). null if none or not a member.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
      },
      required: ['groupId'],
    },
    handler: async (args) => handleGetGroupAnnouncement(args),
  });

  api.registerTool({
    name: 'set_group_announcement',
    description: '[group] Create or REPLACE a group announcement (title + text). Replaces the existing announcement; sendNotification=true pings every member. Requires the group-announcement-manage permission and confirm: true. Legacy single-slot endpoint: it replaces the existing announcement. To ADD a post without replacing, use create_group_post.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
        title: { type: 'string', description: 'Announcement title' },
        text: { type: 'string', description: 'Announcement body text' },
        imageId: { type: 'string', description: 'Optional VRChat file id (file_...) to attach' },
        sendNotification: { type: 'boolean', description: 'Send a notification to all group members (default false)' },
        confirm: { type: 'boolean', description: 'Must be true to actually publish; otherwise returns a preview only' },
      },
      required: ['groupId', 'title', 'text'],
    },
    destructive: true,
    handler: async (args) => handleSetGroupAnnouncement(args),
  });

  api.registerTool({
    name: 'delete_group_announcement',
    description: '[group] Delete the group announcement. NOT recoverable (legacy single-announcement slot keeps no history). Requires the group-announcement-manage permission and confirm: true.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
        confirm: { type: 'boolean', description: 'Must be true to actually delete; otherwise returns a preview only' },
      },
      required: ['groupId'],
    },
    destructive: true,
    handler: async (args) => handleDeleteGroupAnnouncement(args),
  });

  api.registerTool({
    name: 'get_group_posts',
    description: '[group] List a group\'s post feed (the official multi-post endpoint - unlike the legacy single-slot announcement, posts accumulate). Returns id/title/text/visibility/author/createdAt/roleIds per post + total for pagination. Author names are resolved for at most the first 10 distinct authors per call (rate-limiter guard); beyond that authorName is null and a truncation line is logged. 403/404 (not a member) returns an empty list instead of throwing.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
        n: { type: 'number', description: 'Page size (VRChat default applies when omitted)' },
        offset: { type: 'number', description: 'Pagination offset' },
        publicOnly: { type: 'boolean', description: 'When true, only publicly visible posts (no query param when omitted)' },
      },
      required: ['groupId'],
    },
    handler: async (args) => handleGetGroupPosts(args),
  });

  api.registerTool({
    name: 'create_group_post',
    description: '[group] ADD a post to a group\'s feed (POST /groups/{groupId}/posts) - existing posts are kept, unlike set_group_announcement which replaces the single legacy slot. title + text required; visibility \'group\' (default) or \'public\'; sendNotification defaults false (does not ping members). Requires the group-announcement-manage permission and confirm: true. Not destructive (reversible via delete_group_post).',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
        title: { type: 'string', description: 'Post title' },
        text: { type: 'string', description: 'Post body text' },
        visibility: { type: 'string', description: '\'group\' (default, members only) or \'public\'' },
        sendNotification: { type: 'boolean', description: 'Notify group members (default false)' },
        imageId: { type: 'string', description: 'Optional VRChat file id (file_...) to attach' },
        roleIds: { type: 'array', description: 'Optional role ids (grol_...) this post is targeted at' },
        confirm: { type: 'boolean', description: 'Must be true to actually publish; otherwise returns a preview only' },
      },
      required: ['groupId', 'title', 'text'],
    },
    destructive: false,
    handler: async (args) => handleCreateGroupPost(args),
  });

  api.registerTool({
    name: 'update_group_post',
    description: '[group] EDIT one group post IN PLACE (PUT /groups/{groupId}/posts/{postId}) - the previous title/text is overwritten and cannot be restored from this tool (posts keep no version history). Pass postId (from get_group_posts) plus at least one of title / text / visibility. Requires the group-announcement-manage permission and confirm: true. DESTRUCTIVE: blocked in safe mode.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
        postId: { type: 'string', description: 'Post / notification id (not_...)' },
        title: { type: 'string', description: 'New title (omit to keep)' },
        text: { type: 'string', description: 'New body text (omit to keep)' },
        visibility: { type: 'string', description: '\'group\' or \'public\' (omit to keep)' },
        confirm: { type: 'boolean', description: 'Must be true to actually save; otherwise returns a preview only' },
      },
      required: ['groupId', 'postId'],
    },
    destructive: true,
    handler: async (args) => handleUpdateGroupPost(args),
  });

  api.registerTool({
    name: 'delete_group_post',
    description: '[group] DELETE one group post (DELETE /groups/{groupId}/posts/{postId}). Requires the group-announcement-manage permission and confirm: true. The body may still be checked in the group audit log (eventType group.announcement carries title/text) if a local archive exists; this tool cannot restore the post.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
        postId: { type: 'string', description: 'Post / notification id (not_...)' },
        confirm: { type: 'boolean', description: 'Must be true to actually delete; otherwise returns a preview only' },
      },
      required: ['groupId', 'postId'],
    },
    destructive: true,
    handler: async (args) => handleDeleteGroupPost(args),
  });

  api.registerTool({
    name: 'get_group_heat',
    description: '[query·热度] Group activity heat: rank groups by how much your friends/you were in their group rooms (activityCount, friendCount, worldCount, trendPct vs previous equal window) + day-of-week×hour Beijing-time heatmap for top groups. Data from local event history (supports grp_/gmem_ ids).',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', default: 7, description: 'Analyze last N days (Beijing natural days, default 7, max 30)' },
        startTime: { type: 'string', description: 'ISO 8601 start (optional, overrides days)' },
        endTime: { type: 'string', description: 'ISO 8601 end (optional, must pair with startTime)' },
        topK: { type: 'number', default: 5, description: 'Number of top groups to include a heatmap for (default 5, max 10)' },
      },
    },
    handler: async (args) => handleGetGroupHeat(args),
  });

  api.registerTool({
    name: 'search_groups',
    description: '[group] Search VRChat groups by name. Returns matching groups (query param; API requires query, NOT search).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Group name keyword (supports Chinese/Japanese/English)' },
        n: { type: 'number', description: 'Max results (default 30, max 100)' },
      },
      required: ['query'],
    },
    handler: async (args) => handleSearchGroups(args),
  });

  api.registerTool({
    name: 'join_group',
    description: '[group] Join a group. Open groups join instantly; 400 already-member is returned as alreadyMember:true (no error).',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
      },
      required: ['groupId'],
    },
    handler: async (args) => handleJoinGroup(args),
  });

  api.registerTool({
    name: 'leave_group',
    description: '[group] Leave a group (removes your membership). Requires confirm: true. 404 non-member returns notMember:true.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
        confirm: { type: 'boolean', description: 'Must be true to actually leave; otherwise returns preview only' },
      },
      required: ['groupId'],
    },
    destructive: true,
    handler: async (args) => handleLeaveGroup(args),
  });

  api.registerTool({
    name: 'peek_group_announcement',
    description: '[group] Peek a group announcement: joins if joinState=open, reads announcement, then leaves. Non-open groups return peekable:false.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: 'VRChat group id (grp_...)' },
        confirm: { type: 'boolean', description: 'Must be true to auto-join (members see the join feed)' },
      },
      required: ['groupId'],
    },
    handler: async (args) => handlePeekGroupAnnouncement(args),
  });
}
