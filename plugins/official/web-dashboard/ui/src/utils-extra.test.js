// @vitest-environment happy-dom
/**
 * utils-extra.test.js —— 补齐 utils.js 里 4 个未测的纯函数（2026-11-17 第 117 轮）
 *
 * 第 116 轮盘点发现：84 个测试文件里只有 7 个真正调被测代码。
 * utils.test.js 已覆盖 parseLoc / locLabel / locLabelFull / platformLabel / platformIcon /
 * isWebOnline / reltime / dateTime / esc / avatarLabel，但**漏了 4 个**：
 *
 *   worldLabel / prevLocationLabel / instanceLabel / statusCls
 *
 * 这 4 个都是纯函数（输入字符串 → 输出字符串），最适合直接测。
 * 全部用**真实 VRChat 数据形态**作为输入，不编造格式。
 */
import { describe, it, expect } from 'vitest';
import { worldLabel, prevLocationLabel, instanceLabel, statusCls, specialLocationLabel } from './utils.js';

describe('worldLabel', () => {
  it('有世界名优先用世界名', () => {
    expect(worldLabel({ worldName: '孤', worldId: 'wrld_abc' })).toBe('孤');
  });
  it('无世界名 → 特殊值给中文（private / offline / traveling）', () => {
    expect(worldLabel({ worldId: 'private' })).toBe(specialLocationLabel('private'));
    expect(worldLabel({ worldId: 'offline' })).toBe(specialLocationLabel('offline'));
    expect(worldLabel({ worldId: 'traveling' })).toBe(specialLocationLabel('traveling'));
  });
  it('无世界名 + 真实 worldId → 直接返回 worldId（VRCX 同做法：可复制去查）', () => {
    const id = 'wrld_9b03ec17-39db-46c5-a466-974cd97725e6';
    expect(worldLabel({ worldId: id })).toBe(id);
  });
  it('空 / 非法 → 空字符串（不发明「未知」）', () => {
    expect(worldLabel(null)).toBe('');
    expect(worldLabel({})).toBe('');
    expect(worldLabel({ worldId: 'not-a-world' })).toBe('');
  });
});

describe('prevLocationLabel', () => {
  it('私人实例优先于世界名（用户 2026-10-17 定案）', () => {
    expect(prevLocationLabel('private', '某个世界')).toBe(specialLocationLabel('private'));
  });
  it('特殊值优先于世界名（offline 等）', () => {
    expect(prevLocationLabel('offline', '某个世界')).toBe(specialLocationLabel('offline'));
  });
  it('非特殊值 → 用上一个世界名', () => {
    expect(prevLocationLabel('wrld_abc:1', '世界A')).toBe('世界A');
  });
  it('都没有 → 空', () => {
    expect(prevLocationLabel('', '')).toBe('');
  });
});

describe('instanceLabel', () => {
  it('VRChat 实例权限映射（VRCX-Luo 权威语义）', () => {
    expect(instanceLabel('public')).toBe('公开');
    expect(instanceLabel('hidden')).toBe('好友+');
    expect(instanceLabel('friends')).toBe('仅限好友');
    expect(instanceLabel('private')).toBe('仅限邀请');
    expect(instanceLabel('group')).toBe('群组房间');
    expect(instanceLabel('local')).toBe('本地');
  });
  it('未知 token 原样返回（不吞掉信息）', () => {
    expect(instanceLabel('weird-token')).toBe('weird-token');
  });
  it('空 → 空', () => {
    expect(instanceLabel('')).toBe('');
    expect(instanceLabel(null)).toBe('');
  });
});

describe('statusCls', () => {
  it('VRChat 状态 → CSS 类', () => {
    expect(statusCls('active')).toBe('s-active');
    expect(statusCls('join me')).toBe('s-joinme');
    expect(statusCls('ask me')).toBe('s-askme');
    expect(statusCls('busy')).toBe('s-busy');
    expect(statusCls('offline')).toBe('s-offline');
    expect(statusCls('web')).toBe('s-web');
  });
  it('大小写与多余字符不影响', () => {
    expect(statusCls('Join Me')).toBe('s-joinme');
    expect(statusCls('ACTIVE')).toBe('s-active');
    expect(statusCls('join-me')).toBe('s-joinme');
  });
  it('未知状态 → 空（不猜）', () => {
    expect(statusCls('unknown-state')).toBe('');
    expect(statusCls('')).toBe('');
  });
  it('关键边界：offline 不得被 active 抢走', () => {
    // 'offline' 含 'line' 但不含 'active'，顺序上 active 在 offline 之前判断
    expect(statusCls('offline')).toBe('s-offline');
  });
});
