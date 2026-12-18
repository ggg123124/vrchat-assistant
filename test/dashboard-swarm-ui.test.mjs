import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_SRC = path.join(ROOT, 'plugins/official/web-dashboard/ui/src');

describe('web-dashboard UI swarm fixes (C5–C7)', () => {
  it('C5: InstanceDialog 与 PlayersView 使用 UiAvatar 并传 name，不再手写 displayName 缩写 :label', () => {
    const inst = readFileSync(path.join(UI_SRC, 'components/InstanceDialog.vue'), 'utf8');
    const players = readFileSync(path.join(UI_SRC, 'views/PlayersView.vue'), 'utf8');
    assert.doesNotMatch(inst, /:label="\(u\.displayName/);
    assert.match(inst, /<UiAvatar[^>]*:src="u\.avatarUrl"[^>]*:name="u\.displayName"/);
    assert.doesNotMatch(players, /:label="\(p\.displayName/);
    assert.match(players, /<UiAvatar[\s\S]*?:src="p\.userIcon \|\| p\.avatarUrl \|\| ''"[\s\S]*?:name="p\.displayName \|\| '\?'"/);
  });

  it('C6: InstanceDialog / QuickSearch / PrintsView / BoothView / GroupDialog 竞态与弹窗修复', () => {
    const inst = readFileSync(path.join(UI_SRC, 'components/InstanceDialog.vue'), 'utf8');
    const qs = readFileSync(path.join(UI_SRC, 'components/QuickSearch.vue'), 'utf8');
    const prints = readFileSync(path.join(UI_SRC, 'views/PrintsView.vue'), 'utf8');
    const booth = readFileSync(path.join(UI_SRC, 'views/BoothView.vue'), 'utf8');
    const groupDlg = readFileSync(path.join(UI_SRC, 'components/GroupDialog.vue'), 'utf8');

    assert.match(inst, /createSeqGuard/);
    assert.match(inst, /detailGuard\.isCurrent\(rec\)/);

    assert.match(qs, /createSeqGuard/);
    assert.match(qs, /searchGuard\.isCurrent\(rec\)/);

    assert.match(prints, /createSeqGuard/);
    assert.doesNotMatch(prints, /async function load\(\)\s*\{\s*if \(loading\.value\) return;/);

    assert.match(booth, /detailGuard\.begin/);
    assert.match(booth, /detailGuard\.isCurrent\(rec\)/);

    assert.match(groupDlg, /watch\(\(\)\s*=>\s*store\.groupModal/);
    assert.match(groupDlg, /loadErr\.value\s*=\s*fails\[0\]/);
    assert.match(groupDlg, /g\.value\s*=\s*\{\};/);
  });

  it('C7: PrintsView / BoothView / GroupsView catch 不清空旧数据/不写 null', () => {
    const prints = readFileSync(path.join(UI_SRC, 'views/PrintsView.vue'), 'utf8');
    const booth = readFileSync(path.join(UI_SRC, 'views/BoothView.vue'), 'utf8');
    const groupsView = readFileSync(path.join(UI_SRC, 'views/GroupsView.vue'), 'utf8');

    assert.doesNotMatch(prints, /prints\.value\s*=\s*\[\]/);
    assert.doesNotMatch(prints, /gallery\.value\s*=\s*\[\]/);
    assert.doesNotMatch(booth, /results\.value\s*=\s*\[\]/);

    const annBlock = groupsView.slice(
      groupsView.indexOf('async function loadAnn'),
      groupsView.indexOf('function copyGroupLink'),
    );
    assert.doesNotMatch(annBlock, /catch[\s\S]*?\[gid\]:\s*null/);
  });

  it('C7: api.js getCached 限制 cacheMap 大小并执行 LRU 淘汰', async () => {
    const origLocation = globalThis.location;
    const origSessionStorage = globalThis.sessionStorage;
    const origFetch = globalThis.fetch;

    const mem = new Map();
    globalThis.location = { search: '', pathname: '/dashboard', hash: '' };
    globalThis.sessionStorage = {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    };
    let fetchCount = 0;
    globalThis.fetch = async (url) => {
      fetchCount++;
      return { ok: true, status: 200, json: async () => ({ url, n: fetchCount }) };
    };

    try {
      const apiMod = await import(`../plugins/official/web-dashboard/ui/src/api.js?t=${Date.now()}`);
      apiMod.invalidateCache();
      for (let i = 0; i < 140; i++) {
        await apiMod.getCached(`/api/dashboard/item/${i}`);
      }
      assert.equal(fetchCount, 140);
      // 最近的键命中缓存
      await apiMod.getCached('/api/dashboard/item/139');
      assert.equal(fetchCount, 140);
      // 最旧的键已被淘汰，应重新 fetch
      await apiMod.getCached('/api/dashboard/item/0');
      assert.equal(fetchCount, 141);
    } finally {
      globalThis.location = origLocation;
      globalThis.sessionStorage = origSessionStorage;
      globalThis.fetch = origFetch;
    }
  });
});
