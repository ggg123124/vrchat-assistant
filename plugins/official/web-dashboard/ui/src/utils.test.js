// utils 纯函数单测（重构行为等价锚点）
import { describe, it, expect } from 'vitest';
import { time, date, reltime, parseTs, parseLoc, avatarLabel, isWebOnline, locLabelFull, platformLabel, platformIcon, dateTime, statusLabels, trustName, locLabel } from './utils.js';

describe('时间格式', () => {
  it('time/date 空值兜底', () => {
    expect(time('')).toBe('--:--');
    expect(date('')).toBe('--/--');
  });
  it('reltime 分级', () => {
    expect(reltime('')).toBe('');
    expect(reltime('not-a-date')).toBe('');
    expect(reltime(Date.now())).toBe('刚刚');
    expect(reltime(Date.now() - 5 * 60_000)).toBe('5 分钟前');
    expect(reltime(Date.now() - 3 * 3_600_000)).toBe('3 小时前');
    expect(reltime(Date.now() - 2 * 86_400_000)).toBe('2 天前');
  });
  it('dateTime 完整', () => {
    const r = dateTime('2026-08-31T06:00:00Z');
    expect(typeof r).toBe('string');
    expect(r.length).toBeGreaterThan(0);
  });
  it('SQLite 无时区串按 UTC 解析（修复 UTC+8 偏移 8h bug）', () => {
    // datetime('now') 产出 "YYYY-MM-DD HH:MM:SS"（UTC，无时区标记）
    // 旧实现 new Date('2026-09-01 08:47:50') 在 UTC+8 设备被当本地时间，偏移 8h
    const sqlite = '2026-09-01 08:47:50';
    const iso = '2026-09-01T08:47:50.000Z'; // 同一时刻的 ISO
    expect(parseTs(sqlite).getTime()).toBe(new Date(iso).getTime());
    expect(parseTs('2026-09-01T08:47:50.000Z').getTime()).toBe(new Date(iso).getTime()); // ISO 原样
    expect(parseTs('2026-09-01 08:47:50.123').getTime()).toBe(new Date('2026-09-01T08:47:50.123Z').getTime()); // 小数秒
    expect(parseTs('2026-09-01 08:47:50Z').getTime()).toBe(new Date(iso).getTime()); // 空格+Z 形态也按 UTC
    expect(Number.isNaN(parseTs('not-a-date').getTime())).toBe(true);
    expect(Number.isNaN(parseTs('').getTime())).toBe(true);
    expect(Number.isNaN(parseTs(null).getTime())).toBe(true);
    expect(parseTs(1725000000000).getTime()).toBe(1725000000000); // 数字时间戳原样
  });
});


describe('位置解析', () => {
  it('特殊值不误解析', () => {
    for (const v of ['offline', 'offline:offline', 'traveling']) {
      const r = parseLoc(v);
      expect(r.worldId).toBe(v);
      expect(r.instanceId).toBeNull();
      expect(r.type).toBeNull();
    }
  });
  it('标准实例格式（type 来自 ~ 标记）', () => {
    const r = parseLoc('wrld_123:abc~private(usr_abc)~region(us)');
    expect(r.worldId).toBe('wrld_123');
    expect(r.instanceId).toBe('abc');
    expect(r.type).toBe('private');
    expect(r.ownerId).toBe('usr_abc');
    expect(r.region).toBe('us');
  });
  it('无 ~ 标记时 type 默认 public', () => {
    const r = parseLoc('wrld_123:abc');
    expect(r.type).toBe('public');
  });
  it('空值', () => {
    expect(parseLoc('')).toBeNull();
    expect(parseLoc(null)).toBeNull();
  });
});

describe('头像/平台', () => {
  it('avatarLabel 无图时显示首字母', () => {
    expect(avatarLabel('', 'Alice')).toBe('A');
    expect(avatarLabel('', '')).toBe('?');
    expect(avatarLabel('http://img')).toBeUndefined();
  });
  it('isWebOnline 识别网页在线（对象）', () => {
    expect(isWebOnline({ isOnline: true, platform: 'web' })).toBe(true);
    expect(isWebOnline({ isOnline: true, platform: 'standalone' })).toBe(false);
    expect(isWebOnline({ isOnline: false, platform: 'web' })).toBe(false);
    expect(isWebOnline({ isOnline: true, location: 'offline:offline' })).toBe(true);
  });
  it('platformLabel/Icon 映射', () => {
    expect(platformLabel('standalone')).toBeTruthy();
    expect(platformIcon('web')).toBe('pi-globe');
    expect(platformIcon('standalone')).toBeTruthy();
    expect(platformIcon('')).toBe('');
  });


// ── 2026-11-17：参照 VRCX 的 isRealInstance 判据修正两处（用户报「侧栏显示未公开位置」）──
describe('isWebOnline 兜底（对齐 VRCX isRealInstance）', () => {
  const f = (o) => ({ isOnline: true, ...o });

  it('web 平台 / offline / offline:offline 仍判为网页在线', () => {
    expect(isWebOnline(f({ platform: 'web' }))).toBe(true);
    expect(isWebOnline(f({ location: 'offline' }))).toBe(true);
    expect(isWebOnline(f({ location: 'offline:offline' }))).toBe(true);
  });

  it('location 为空串也判为网页在线（原实现的漏判路径）', () => {
    expect(isWebOnline(f({ platform: '', location: '' }))).toBe(true);
    expect(isWebOnline(f({ location: undefined }))).toBe(true);
  });

  it("location 为 'traveling'（无冒号后缀）判为网页在线", () => {
    expect(isWebOnline(f({ location: 'traveling' }))).toBe(true);
  });

  it("location 为 'traveling:wrld_x'（正在传送进世界）不算网页在线", () => {
    expect(isWebOnline(f({ location: 'traveling:wrld_123:1' }))).toBe(false);
  });

  it('真实世界（wrld_ 前缀）不算网页在线', () => {
    expect(isWebOnline(f({ location: 'wrld_28d3:45176~hidden(usr_x)' }))).toBe(false);
  });

  it('离线用户一律 false（就算 platform=web）', () => {
    expect(isWebOnline({ isOnline: false, platform: 'web' })).toBe(false);
    expect(isWebOnline({ isOnline: false, location: '' })).toBe(false);
  });
});



  // ── 平台字段与位置冲突时的判据（2026-11-17）──
  // 若 platform 明确是游戏客户端（standalone/安卓/iOS），即使 location 丢了也不能判成网页在线。
  it('platform=standalone + location 空 ⇒ 不算网页在线（在游戏里，只是位置字段丢了）', () => {
    expect(isWebOnline({ isOnline: true, platform: 'standalonewindows', location: '' })).toBe(false);
    expect(isWebOnline({ isOnline: true, platform: 'android', location: '' })).toBe(false);
    expect(isWebOnline({ isOnline: true, platform: 'ios', location: 'offline' })).toBe(false);
  });

  it('platform 空 + location 空 ⇒ 网页在线（无任何游戏证据）', () => {
    expect(isWebOnline({ isOnline: true, platform: '', location: '' })).toBe(true);
  });


  // 复审 Lian-Hu 💡5：traveling:wrld_xxx:12345 的实例串解析
  it('traveling: 前缀被剥离，房间号不再把世界 ID 一起吃进去', () => {
    const a = parseLoc('traveling:wrld_abc:1');
    expect(a.worldId).toBe('wrld_abc');
    expect(a.instanceId).toBe('1');
    expect(locLabelFull('traveling:wrld_abc:1')).toBe('公开 · 1');
    // 不带前缀的同一实例串应得到相同结果（前缀只是状态，不该改变实例语义）
    expect(locLabelFull('traveling:wrld_abc:1')).toBe(locLabelFull('wrld_abc:1'));
  });


describe('platformLabel / platformIcon 兜底（2026-11-17）', () => {
  // 缺陷：兜底 `return v` 会把英文裸值原样上屏（实测 vive / quest），
  // 与其它值的中文标签混排；platformIcon 兜底返回空串会渲染成空白方框。
  it('已知平台给出中文标签与图标', () => {
    expect(platformLabel('standalonewindows')).toBe('PC');
    expect(platformLabel('web')).toBe('网页');
    expect(platformLabel('android')).toBe('安卓');
    expect(platformLabel('ios')).toBe('iOS');
    expect(platformIcon('standalonewindows')).toBe('pi-desktop');
    expect(platformIcon('web')).toBe('pi-globe');
  });

  it('未知平台不得返回英文裸值（中文标签 + 非空图标）', () => {
    for (const v of ['vive', 'quest', 'oculus', 'some-new-platform']) {
      const label = platformLabel(v);
      expect(label, v + ' 的标签仍是英文裸值').not.toBe(v);
      expect(label, v + ' 缺中文标签').toMatch(/[\u4e00-\u9fa5]/);
      expect(platformIcon(v), v + ' 的图标为空（会渲染成空白方框）').toBeTruthy();
    }
  });

  it('空值不产生标签也不产生图标（不给空数据编造内容）', () => {
    expect(platformLabel('')).toBe('');
    expect(platformLabel(null)).toBe('');
    expect(platformIcon('')).toBe('');
    expect(platformIcon(null)).toBe('');
  });
});

describe('生产数据形态回归（2026-11-17）', () => {
  // 值来自生产库只读抽样（46 条 location / 52 条 status / 52 条 platform）。
  // 这组用例的作用是「用真实形状钉住解析器」，而不是构造想象出来的输入。

  it('真实的多修饰段 location 能正确解析（好友+ / region / 房间号）', () => {
    const real = [
      'wrld_9b03ec17-39db-46c5-a466-974cd97725e6:80732~hidden(usr_01234567-0123-4123-8123-0123456789ab)~region(jp)',
      'wrld_ba727d7e-221e-4f55-bb4e-04b31db093ea:83961~hidden(usr_01234567-0123-4123-8123-0123456789ab)~region(jp)',
    ];
    for (const loc of real) {
      const p = parseLoc(loc);
      expect(p.type, loc.slice(0, 20) + ' 的实例类型').toBe('hidden');
      expect(p.region).toBe('jp');
      expect(p.instanceId).toMatch(/^\d+$/);
      expect(locLabel(loc)).toContain('好友+');
      expect(locLabelFull(loc)).toContain('JP');
    }
  });

  it('生产出现过的每个 status 都有中文标签', () => {
    for (const s of ['active', 'join me', 'ask me', 'busy']) {
      expect(statusLabels[s], s + ' 没有标签').toBeTruthy();
    }
  });

  it('生产出现过的每个 trust 值都能规范化（不自成英文裸值）', () => {
    for (const t of ['veteran', 'trusted', 'known', 'basic', 'user', 'visitor', 'legend']) {
      const n = trustName(t);
      expect(n, t + ' 规范化后为空').toBeTruthy();
      expect(n, t + ' 仍是原样（未映射）').not.toBe(t);
    }
  });
});
});
