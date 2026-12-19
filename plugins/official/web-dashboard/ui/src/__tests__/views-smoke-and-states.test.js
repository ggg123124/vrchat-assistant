// @vitest-environment happy-dom
// Smoke + failure-state coverage for every dashboard view (23 routed views + PlaceholderView).
//
// For each view we verify:
//   1. populated render  - root declares [data-view-ready="<id>"], fixture data is visible,
//                          every mount-time request is covered by the fixture, and Vue logs
//                          no warning / error;
//   2. API failure       - a rejected (HTTP 500) request surfaces a visible error state
//                          (.ui-state--error carrying the translated message) instead of a
//                          fake "no data" empty state.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mountSpec, snapshotStore, restoreStore, spyConsole, settle,
} from './views-harness.js';
import specsA from './views-fixtures-a.js';
import specsB from './views-fixtures-b.js';
import specsC from './views-fixtures-c.js';

const here = path.dirname(fileURLToPath(import.meta.url)).replace(/\\/g, '/');
const viewsDir = path.posix.join(here, '../views');
const viewFiles = fs.readdirSync(viewsDir).filter((f) => f.endsWith('.vue')).sort();

// Eagerly load every view component once (Vite resolves this relative to the test file).
const viewModules = import.meta.glob('../views/*.vue', { eager: true });
const moduleFor = (file) => viewModules[`../views/${file}`].default;

const SPECS = [...specsA, ...specsB, ...specsC];

describe('view inventory', () => {
  it('covers exactly 24 view files (23 routed + PlaceholderView)', () => {
    expect(viewFiles.length).toBe(24);
    expect(viewFiles).toContain('PlaceholderView.vue');
    expect(Object.keys(viewModules).length).toBe(24);
  });

  it('has one spec per view file, with unique ids', () => {
    const files = SPECS.map((s) => s.file).sort();
    expect(files).toEqual(viewFiles);
    const ids = SPECS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every spec id matches the data-view-ready value declared in its source', () => {
    for (const s of SPECS) {
      const src = fs.readFileSync(path.posix.join(viewsDir, s.file), 'utf8').replace(/\r\n/g, '\n');
      expect(src, s.file).toContain(`data-view-ready="${s.id}"`);
    }
  });
});

describe('views: populated render and API failure states', () => {
  let snap;
  let spy;
  let wrapper;

  beforeEach(() => {
    snap = snapshotStore();
    spy = spyConsole();
    wrapper = null;
    try { sessionStorage.clear(); localStorage.clear(); } catch { /* ignore */ }
  });

  afterEach(async () => {
    if (wrapper) { wrapper.unmount(); wrapper = null; }
    await settle(1);
    document.body.innerHTML = '';
    spy.restore();
    restoreStore(snap);
  });

  for (const spec of SPECS) {
    describe(`${spec.file} (${spec.id})`, () => {
      it('renders populated data with no Vue warnings or errors', async () => {
        const Comp = moduleFor(spec.file);
        const res = await mountSpec(Comp, spec, { mode: 'ok' });
        wrapper = res.wrapper;
        if (typeof spec.act === 'function') {
          await spec.act(wrapper);
          await settle();
        }

        const root = wrapper.find(`[data-view-ready="${spec.id}"]`);
        expect(root.exists(), `[data-view-ready="${spec.id}"] missing`).toBe(true);
        expect(wrapper.element.getAttribute('data-view-ready')).toBe(spec.id);

        const text = wrapper.text();
        for (const needle of spec.expectText || []) {
          expect(text, `populated text "${needle}" not rendered`).toContain(needle);
        }
        for (const sel of spec.expectSelectors || []) {
          expect(wrapper.find(sel).exists(), `selector ${sel} missing`).toBe(true);
        }
        expect(wrapper.find('.ui-state--error').exists(), 'error state shown for a successful load').toBe(false);

        const apiUnmatched = res.log.unmatched.filter((u) => u.includes('/api/'));
        expect(apiUnmatched, 'fixture does not cover these requests').toEqual([]);
        expect(spy.vueProblems()).toEqual([]);
      });

      if (spec.failure && spec.failure.none) {
        it(`does not fetch on mount (${spec.failure.none})`, async () => {
          const Comp = moduleFor(spec.file);
          const res = await mountSpec(Comp, spec, { mode: 'fail' });
          wrapper = res.wrapper;
          expect(wrapper.find(`[data-view-ready="${spec.id}"]`).exists()).toBe(true);
          expect(wrapper.find('.ui-state--error').exists()).toBe(false);
          expect(spy.vueProblems()).toEqual([]);
        });
      } else {
        it('shows a visible error state when the API fails (not a fake empty state)', async () => {
          const failure = spec.failure || {};
          const Comp = moduleFor(spec.file);
          const res = await mountSpec(Comp, spec, { mode: 'fail' });
          wrapper = res.wrapper;
          if (typeof failure.trigger === 'function') {
            await failure.trigger(wrapper);
            await settle();
          }

          expect(wrapper.find(`[data-view-ready="${spec.id}"]`).exists()).toBe(true);
          const selector = failure.selector || '.ui-state--error';
          const err = wrapper.find(selector);
          expect(err.exists(), `${selector} missing after a rejected request`).toBe(true);
          if (failure.showsMessage !== false) {
            expect(wrapper.text(), 'translated HTTP 500 message not surfaced').toContain('HTTP 500');
          }
          if (!failure.allowEmpty) {
            expect(wrapper.find('.ui-state--empty').exists(), 'fake empty state shown after failure').toBe(false);
          }
          expect(spy.vueProblems().filter((l) => l.includes('[Vue warn]'))).toEqual([]);
        });
      }
    });
  }
});
