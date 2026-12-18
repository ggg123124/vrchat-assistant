// Shared harness for views-smoke-and-states.test.js (happy-dom environment).
//
// Design: the REAL api.js and REAL store.js are used. Only `globalThis.fetch` is stubbed, so
// the real error translation (errMsg / humanizeFetchError) is exercised end to end.
// Each spec in views-fixtures-*.js describes how to populate one view.
import { mount, flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';
import PrimeVue from 'primevue/config';
import ToastService from 'primevue/toastservice';
import ConfirmationService from 'primevue/confirmationservice';
import Tooltip from 'primevue/tooltip';
import Dialog from 'primevue/dialog';
import Drawer from 'primevue/drawer';
import Popover from 'primevue/popover';
import Calendar from 'primevue/calendar';

import { store } from '../store.js';
import { clickable } from '../directives/clickable.js';
import UiButton from '../components/ui/UiButton.vue';
import UiSegmented from '../components/ui/UiSegmented.vue';
import UiChipGroup from '../components/ui/UiChipGroup.vue';
import UiSearchInput from '../components/ui/UiSearchInput.vue';
import UiPageHeader from '../components/ui/UiPageHeader.vue';
import UiAvatar from '../components/ui/UiAvatar.vue';
import UiBadge from '../components/ui/UiBadge.vue';
import UiStatePanel from '../components/ui/UiStatePanel.vue';
import UiFactList from '../components/ui/UiFactList.vue';
import UiStatCard from '../components/ui/UiStatCard.vue';

export { flushPromises };

// Every route in a fixture is [RegExp, payload | (url, init) => payload].
// The first matching route wins; unmatched requests answer `{}` and are recorded.
export function installFetch({ mode = 'ok', routes = [] } = {}) {
  const log = { urls: [], unmatched: [] };
  const fn = vi.fn(async (input, init) => {
    const url = String(input);
    log.urls.push(url);
    if (mode === 'fail') {
      return { ok: false, status: 500, json: async () => ({ error: 'boom' }), text: async () => 'boom' };
    }
    for (const [re, payload] of routes) {
      if (re.test(url)) {
        const body = typeof payload === 'function' ? payload(url, init) : payload;
        return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)), text: async () => '' };
      }
    }
    log.unmatched.push(url);
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  });
  globalThis.fetch = fn;
  if (typeof window !== 'undefined') window.fetch = fn;
  return log;
}

// Shallow snapshot of the reactive store so one view cannot leak state into the next.
export function snapshotStore() {
  const snap = {};
  for (const k of Object.keys(store)) {
    const v = store[k];
    if (v instanceof Set) snap[k] = new Set(v);
    else if (v instanceof Map) snap[k] = new Map(v);
    else if (Array.isArray(v)) snap[k] = v.slice();
    else if (v && typeof v === 'object') snap[k] = { ...v };
    else snap[k] = v;
  }
  return snap;
}

export function restoreStore(snap) {
  for (const k of Object.keys(store)) if (!(k in snap)) delete store[k];
  for (const k of Object.keys(snap)) store[k] = snap[k];
}

export function mountOptions(extra = {}) {
  return {
    global: {
      plugins: [[PrimeVue, { theme: 'none' }], ToastService, ConfirmationService],
      directives: { tooltip: Tooltip, clickable },
      components: {
        Dialog, Drawer, Popover, Calendar,
        UiButton, UiSegmented, UiChipGroup, UiSearchInput, UiPageHeader,
        UiAvatar, UiBadge, UiStatePanel, UiFactList, UiStatCard,
      },
      stubs: { teleport: true },
    },
    attachTo: document.body,
    ...extra,
  };
}

// Mount a view from a spec and wait for the mount-time requests to settle.
export async function mountSpec(Comp, spec, { mode = 'ok' } = {}) {
  const log = installFetch({ mode, routes: spec.routes || [] });
  if (mode === 'ok' && typeof spec.setup === 'function') spec.setup(store);
  const wrapper = mount(Comp, mountOptions({ props: spec.props || {} }));
  await settle();
  return { wrapper, log };
}

export async function settle(rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
}

// Console spy: Vue warnings arrive through console.warn, runtime errors through console.error.
export function spyConsole() {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  return {
    warn,
    error,
    vueProblems() {
      const lines = [...warn.mock.calls, ...error.mock.calls].map((c) => c.map(String).join(' '));
      return lines;
    },
    restore() { warn.mockRestore(); error.mockRestore(); },
  };
}
