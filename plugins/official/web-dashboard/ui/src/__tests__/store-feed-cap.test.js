// @vitest-environment happy-dom
// AI Agent: 单元测试 store.js 动态流批次/总量上限保护、手动续扫与取消竞态隔离。
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(async () => ({ ok: true })),
  openSse: vi.fn(() => ({ close: vi.fn() })),
  getToken: vi.fn(() => ''),
}));

vi.mock('../api.js', () => ({
  get: (...args) => apiMocks.get(...args),
  post: (...args) => apiMocks.post(...args),
  openSse: (...args) => apiMocks.openSse(...args),
  getToken: (...args) => apiMocks.getToken(...args),
}));

import { store, resetFeed, loadMoreFeed, cancelFeedLoad } from '../store.js';

function makeBatch(startIdx, count = 50, tag = 'miss') {
  return Array.from({ length: count }, (_, i) => ({
    eventId: `ev-${startIdx + i}`,
    type: 'friend-location',
    userId: `usr-${startIdx + i}`,
    tag,
    createdAt: new Date(1700000000000 - (startIdx + i) * 1000).toISOString(),
  }));
}

function resetTestStore() {
  cancelFeedLoad();
  store.feedFilter = [];
  store.feedDateFrom = '';
  store.feedDateTo = '';
  store.feedEvents = [];
  store.feedHasMore = true;
  store.feedTotal = 0;
  store.feedLoading = false;
  store.feedLoadingMore = false;
  store.feedMoreError = '';
  store.feedScanCapped = false;
  store.feedScannedCount = 0;
  store.loadError = '';
}

describe('store feed scan cap and cancellation', () => {
  beforeEach(() => {
    apiMocks.get.mockReset();
    resetTestStore();
  });

  it('caps filtered scanning at maxBatches and sets feedScanCapped + feedScannedCount', async () => {
    let callIdx = 0;
    apiMocks.get.mockImplementation(async () => {
      const batch = makeBatch(callIdx * 50, 50, 'miss');
      callIdx += 1;
      return { events: batch, total: 1000 };
    });

    await loadMoreFeed({
      target: 25,
      countMatch: () => store.feedEvents.filter((e) => e.tag === 'hit').length,
    });

    expect(apiMocks.get).toHaveBeenCalledTimes(6);
    expect(store.feedEvents.length).toBe(300);
    expect(store.feedScannedCount).toBe(300);
    expect(store.feedHasMore).toBe(true);
    expect(store.feedScanCapped).toBe(true);
    expect(store.feedLoading).toBe(false);
    expect(store.feedLoadingMore).toBe(false);
  });

  it('stops early without capping when countMatch reaches target before maxBatches', async () => {
    let callIdx = 0;
    apiMocks.get.mockImplementation(async () => {
      const tag = callIdx === 1 ? 'hit' : 'miss';
      const batch = makeBatch(callIdx * 50, 50, tag);
      callIdx += 1;
      return { events: batch, total: 500 };
    });

    await loadMoreFeed({
      target: 25,
      countMatch: () => store.feedEvents.filter((e) => e.tag === 'hit').length,
    });

    expect(apiMocks.get).toHaveBeenCalledTimes(2);
    expect(store.feedEvents.length).toBe(100);
    expect(store.feedScannedCount).toBe(100);
    expect(store.feedScanCapped).toBe(false);
  });

  it('advances past maxTotalEvents when manual is true and clears cap once matches reach target', async () => {
    store.feedEvents = makeBatch(0, 600, 'miss');
    store.feedScannedCount = 600;
    store.feedHasMore = true;
    store.feedScanCapped = true;

    let callIdx = 0;
    apiMocks.get.mockImplementation(async () => {
      const tag = callIdx === 0 ? 'hit' : 'miss';
      const batch = makeBatch(600 + callIdx * 50, 50, tag);
      callIdx += 1;
      return { events: batch, total: 1000 };
    });

    await loadMoreFeed({
      target: 25,
      countMatch: () => store.feedEvents.filter((e) => e.tag === 'hit').length,
      manual: true,
    });

    expect(apiMocks.get).toHaveBeenCalledTimes(1);
    expect(store.feedEvents.length).toBe(650);
    expect(store.feedScannedCount).toBe(650);
    expect(store.feedScanCapped).toBe(false);
  });

  it('aborts in-flight loadMoreFeed cleanly when cancelFeedLoad is called', async () => {
    let resolveFirst;
    apiMocks.get.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }));

    const pending = loadMoreFeed({
      target: 10,
      countMatch: () => 0,
    });

    expect(store.feedLoadingMore).toBe(true);
    cancelFeedLoad();
    expect(store.feedLoading).toBe(false);
    expect(store.feedLoadingMore).toBe(false);

    resolveFirst({ events: makeBatch(0, 50, 'miss'), total: 200 });
    await pending;

    expect(store.feedEvents.length).toBe(0);
    expect(store.feedScannedCount).toBe(0);
    expect(store.feedScanCapped).toBe(false);
  });

  it('prevents stale resetFeed response from overwriting newer resetFeed state', async () => {
    let resolveSlow;
    let resolveFast;
    apiMocks.get
      .mockImplementationOnce(() => new Promise((r) => { resolveSlow = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resolveFast = r; }));

    const first = resetFeed();
    const second = resetFeed();

    resolveFast({ events: makeBatch(100, 10, 'new'), total: 10 });
    await second;
    expect(store.feedEvents.length).toBe(10);
    expect(store.feedEvents[0].tag).toBe('new');
    expect(store.feedLoading).toBe(false);

    resolveSlow({ events: makeBatch(0, 50, 'stale'), total: 50 });
    await first;
    expect(store.feedEvents.length).toBe(10);
    expect(store.feedEvents[0].tag).toBe('new');
    expect(store.feedScannedCount).toBe(10);
  });

  it('respects maxTotalEvents cap and surfaces feedMoreError on fetch failure', async () => {
    store.feedEvents = makeBatch(0, 550, 'miss');
    store.feedScannedCount = 550;
    store.feedHasMore = true;

    apiMocks.get.mockResolvedValueOnce({
      events: makeBatch(550, 50, 'miss'),
      total: 1000,
    });

    await loadMoreFeed({
      target: 10,
      countMatch: () => 0,
      maxBatches: 6,
      maxTotalEvents: 600,
    });

    expect(apiMocks.get).toHaveBeenCalledTimes(1);
    expect(store.feedEvents.length).toBe(600);
    expect(store.feedScanCapped).toBe(true);

    apiMocks.get.mockRejectedValueOnce(new Error('请求超时'));
    await loadMoreFeed({
      target: 10,
      countMatch: () => 0,
      manual: true,
    });
    expect(store.feedMoreError).toContain('请求超时');
    expect(store.feedLoadingMore).toBe(false);
  });
});
