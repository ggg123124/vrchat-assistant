// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import WeeklyReportView from './WeeklyReportView.vue';
import { get } from '../api.js';
import { toast } from '../toast.js';
import { openUser } from '../store.js';

vi.mock('../api.js', () => ({ get: vi.fn() }));
vi.mock('../store.js', () => ({ openUser: vi.fn(), openWorld: vi.fn(), openGroup: vi.fn(), copyText: vi.fn() }));
vi.mock('../toast.js', () => ({ toast: vi.fn() }));

const report = (activeDays) => ({ overview: { activeDays } });
let view;
function mountReport() {
  view = mount(WeeklyReportView, {
    global: { stubs: { Button: { template: '<button type="button" />' }, ProgressSpinner: true } },
  });
  return view;
}
function pendingReport() {
  let resolve;
  let reject;
  get.mockReturnValueOnce(new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  }));
  return { resolve, reject };
}

beforeEach(() => { get.mockReset(); toast.mockClear(); });
afterEach(() => { view?.unmount(); view = undefined; });

it('周报标题按北京时间显示跨日的 UTC 时间戳', async () => {
  get.mockResolvedValueOnce({
    ...report(1),
    period: { start: '2026-11-14T17:30:00.000Z', end: '2026-11-21T17:30:00.000Z' },
  });
  const w = mountReport();
  await flushPromises();
  expect(w.get('.wr-count').text()).toBe('2026/11/15 ~ 2026/11/22 · 北京时间');
});

it('上线规律的高峰时段注明是北京时间', async () => {
  get.mockResolvedValueOnce({
    ...report(1),
    ownPattern: { activeDays30: 12, peakHour: 21, avgGapDays: 1.5, longestGapDays: 5 },
  });
  const w = mountReport();
  await flushPromises();
  const boxes = w.findAll('.pat-box').map((b) => b.text());
  expect(boxes[0]).toContain('30 天活跃天数');
  expect(boxes[0]).toContain('12');
  expect(boxes[1]).toContain('活跃高峰时段');
  expect(boxes[1]).toContain('21:00');
  expect(boxes[1]).toContain('北京时间');
});

it('展示按小时分布，并把缺失小时补零', async () => {
  get.mockResolvedValueOnce({
    ...report(1),
    ownPattern: { activeDays30: 3, peakHour: 21, hourly: { 9: 2, 21: 5, 22: 1 } },
  });
  const w = mountReport();
  await flushPromises();
  const bars = w.findAll('.hr-bar');
  expect(bars).toHaveLength(24);
  expect(bars[9].attributes('data-value')).toBe('2');
  expect(bars[21].attributes('data-value')).toBe('5');
  expect(bars[0].attributes('data-value')).toBe('0');
  expect(bars[21].attributes('data-peak')).toBeDefined();
  expect(bars[22].attributes('data-peak')).toBeUndefined();
});

it('单日活跃时间隔显示为破折号而不是 0 天', async () => {
  get.mockResolvedValueOnce({
    ...report(1),
    ownPattern: { activeDays30: 1, peakHour: 10, avgGapDays: null, longestGapDays: null },
  });
  const w = mountReport();
  await flushPromises();
  const boxes = w.findAll('.pat-box').map((b) => b.text());
  expect(boxes[2]).toContain('平均间隔');
  expect(boxes[2]).toContain('—');
  expect(boxes[2]).not.toContain('0 天');
  expect(boxes[3]).toContain('—');
  expect(boxes[3]).not.toContain('0 天');
});

describe('周报群组活动', () => {
  it('同一群组的多条活动合并为一行并显示真实条数', async () => {
    const gid = 'grp_01234567-0123-4123-8123-0123456789ab';
    get.mockResolvedValueOnce({
      ...report(1),
      groupActivities: [
        { time: '2026-11-17T10:00:00.000Z', worldId: 'wrld_a', worldName: 'A', groupId: gid, groupName: '示例群组', memberCount: 120 },
        { time: '2026-11-18T10:00:00.000Z', worldId: 'wrld_b', worldName: 'B', groupId: gid, groupName: '示例群组', memberCount: 120 },
        { time: '2026-11-19T10:00:00.000Z', worldId: 'wrld_c', worldName: 'C', groupId: 'grp_other', groupName: '另一个群组', memberCount: 8 },
      ],
    });
    const w = mountReport();
    await flushPromises();
    const rows = w.findAll('.ga-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('示例群组');
    expect(rows[0].text()).toContain('2 条');
    expect(rows[0].text()).toContain('120 成员');
    expect(rows[0].text()).toContain('2 个世界');
    expect(rows[1].text()).toContain('1 条');
  });
});

describe('周报每日足迹', () => {
  it('在对应日期展示同屏昵称和次数，并打开该伙伴资料', async () => {
    const userId = 'usr_01234567-0123-4123-8123-0123456789ab';
    get.mockResolvedValueOnce({
      ...report(2),
      daily: [
        { day: '2026-11-17', worlds: [], companions: [{ userId, displayName: '示例原名', nickname: '示例昵称', matchCount: 3 }] },
        { day: '2026-11-18', worlds: [{ worldId: 'wrld_example', name: '示例世界' }] },
      ],
    });
    openUser.mockClear();
    const w = mountReport();
    await flushPromises();
    const days = w.findAll('.daily-row');
    expect(days).toHaveLength(2);
    expect(days[0].text()).toContain('2026-11-17');
    const partner = days[0].get('.dl-companions button');
    expect(partner.text()).toMatch(/示例昵称.*3 次/);
    await partner.trigger('click');
    expect(openUser).toHaveBeenCalledExactlyOnceWith(userId);
    expect(days[1].text()).toContain('示例世界');
    expect(days[1].find('.dl-companions').exists()).toBe(false);
  });
});

describe('周报请求状态', () => {
  it('首次等待时显示加载态，收到报告后显示真实零值', async () => {
    const { resolve } = pendingReport();
    const w = mountReport();
    await w.vm.$nextTick();
    expect(get).toHaveBeenCalledWith('/api/dashboard/weekly-report?days=7');
    expect(w.find('.ui-state--loading').exists()).toBe(true);
    expect(w.find('.wr-body').exists()).toBe(false);
    resolve(report(0));
    await flushPromises();
    expect(w.find('.ui-state--loading').exists()).toBe(false);
    expect(w.get('.ui-stat__value').text()).toBe('0');
  });

  it('切换时间范围时先隐藏旧范围的指标，再展示新报告', async () => {
    get.mockResolvedValueOnce(report(3));
    const { resolve } = pendingReport();
    const w = mountReport();
    await flushPromises();
    expect(w.get('.ui-stat__value').text()).toBe('3');
    await w.get('.wr-chips button:nth-child(2)').trigger('click');
    expect(get).toHaveBeenLastCalledWith('/api/dashboard/weekly-report?days=14');
    expect(w.find('.wr-body').exists()).toBe(false);
    expect(w.find('.ui-state--loading').exists()).toBe(true);
    resolve(report(8));
    await flushPromises();
    expect(w.get('.ui-stat__value').text()).toBe('8');
  });

  it('较晚返回的旧报告不会覆盖当前范围', async () => {
    const older = pendingReport();
    const current = pendingReport();
    const w = mountReport();
    await w.get('.wr-chips button:nth-child(3)').trigger('click');
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      '/api/dashboard/weekly-report?days=7',
      '/api/dashboard/weekly-report?days=30',
    ]);
    current.resolve(report(12));
    await flushPromises();
    expect(w.get('.ui-stat__value').text()).toBe('12');
    older.resolve(report(3));
    await flushPromises();
    expect(w.get('.wr-chips button[aria-selected="true"]').text()).toBe('30 天');
    expect(w.get('.ui-stat__value').text()).toBe('12');
  });

  it('旧请求失败时当前请求继续加载且不提示旧错误', async () => {
    const older = pendingReport();
    const current = pendingReport();
    const w = mountReport();
    await w.get('.wr-chips button:nth-child(2)').trigger('click');
    older.reject(new Error('过期请求失败'));
    await flushPromises();
    expect(toast).not.toHaveBeenCalled();
    expect(w.find('.ui-state--loading').exists()).toBe(true);
    current.resolve(report(9));
    await flushPromises();
    expect(w.get('.ui-stat__value').text()).toBe('9');
  });

  it('同一范围刷新时保留报告，响应后更新指标', async () => {
    get.mockResolvedValueOnce(report(3));
    const { resolve } = pendingReport();
    const w = mountReport();
    await flushPromises();
    await w.get('button[aria-label="刷新"]').trigger('click');
    expect(get.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('/api/dashboard/weekly-report?days=7'));
    expect(w.get('.ui-stat__value').text()).toBe('3');
    resolve(report(4));
    await flushPromises();
    expect(w.get('.ui-stat__value').text()).toBe('4');
  });

  it('同范围刷新失败后保留报告并提示旧数据，重试成功后撤下提示', async () => {
    get.mockResolvedValueOnce(report(3))
      .mockRejectedValueOnce(new Error('测试刷新失败'))
      .mockResolvedValueOnce(report(5));
    const w = mountReport();
    await flushPromises();
    await w.get('button[aria-label="刷新"]').trigger('click');
    await flushPromises();
    expect(w.find('.wr-body').exists()).toBe(true);
    expect(w.get('.ui-stat__value').text()).toBe('3');
    expect(w.text()).toContain('仍显示上次成功加载的报告');
    expect(w.text()).toContain('测试刷新失败');
    await w.get('button[aria-label="刷新"]').trigger('click');
    await flushPromises();
    expect(w.get('.ui-stat__value').text()).toBe('5');
    expect(w.text()).not.toContain('测试刷新失败');
  });

  it('切换范围后请求失败时只显示当前范围的错误', async () => {
    get.mockResolvedValueOnce(report(3)).mockRejectedValueOnce(new Error('测试范围请求失败'));
    const w = mountReport();
    await flushPromises();
    await w.get('.wr-chips button:nth-child(2)').trigger('click');
    await flushPromises();
    expect(w.find('.wr-body').exists()).toBe(false);
    expect(w.text()).toContain('测试范围请求失败');
    expect(w.text()).not.toContain('仍显示上次成功加载的报告');
  });

  it('离开周报后，旧请求失败不会在重新进入时弹出过期提示', async () => {
    const older = pendingReport();
    mountReport();
    expect(get).toHaveBeenCalledTimes(1);
    view.unmount();
    view = undefined;

    const current = pendingReport();
    const w = mountReport();
    expect(get).toHaveBeenCalledTimes(2);
    older.reject(new Error('离开周报后的请求失败'));
    await flushPromises();
    expect(toast).not.toHaveBeenCalled();
    expect(w.find('.ui-state--loading').exists()).toBe(true);
    current.resolve(report(2));
    await flushPromises();
    expect(w.get('.ui-stat__value').text()).toBe('2');
  });

  it('失败后显示原因，点击刷新可恢复当前范围', async () => {
    get.mockRejectedValueOnce(new Error('测试网络断开')).mockResolvedValueOnce(report(2));
    const w = mountReport();
    await flushPromises();
    expect(w.text()).toContain('加载周报失败：测试网络断开');
    expect(w.text()).not.toContain('暂无报告数据');
    await w.get('button[aria-label="刷新"]').trigger('click');
    await flushPromises();
    expect(get).toHaveBeenCalledTimes(2);
    expect(w.get('.ui-stat__value').text()).toBe('2');
  });
});
