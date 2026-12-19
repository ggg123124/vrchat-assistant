// @vitest-environment node
// Frontend/backend contract: every /api/dashboard/... endpoint the UI calls must be registered by the server.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)).replace(/\\/g, '/');
const uiSrc = join(here, '..').replace(/\\/g, '/');
const pluginRoot = join(here, '../../..').replace(/\\/g, '/');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name).replace(/\\/g, '/');
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === 'dist' || name === 'ui' || name === 'client') continue;
      walk(full, out);
    } else out.push(full);
  }
  return out;
}

function walkUi(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name).replace(/\\/g, '/');
    if (statSync(full).isDirectory()) walkUi(full, out);
    else if (/\.(vue|js)$/.test(name) && !/\.test\.js$/.test(name)) out.push(full);
  }
  return out;
}

const read = (f) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const stripJsComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

// Server side: every `path: '/api/dashboard/...'` literal passed to registerRoute.
const serverFiles = walk(pluginRoot).filter((f) => /\.js$/.test(f) && !/\/client\//.test(f));
const routes = new Set();
for (const f of serverFiles) {
  const src = stripJsComments(read(f));
  for (const m of src.matchAll(/path:\s*['"`](\/api\/dashboard\/[A-Za-z0-9_\-/]+)['"`]/g)) routes.add(m[1]);
}

// Client side: every quoted /api/dashboard/... literal in UI sources (comments stripped).
const calls = new Map();
for (const f of walkUi(uiSrc)) {
  const raw = read(f);
  const src = f.endsWith('.vue')
    ? raw.replace(/<!--[\s\S]*?-->/g, '').replace(/(<script[^>]*>)([\s\S]*?)(<\/script>)/g, (_m, a, b, c) => a + stripJsComments(b) + c)
    : stripJsComments(raw);
  for (const m of src.matchAll(/['"`](\/api\/dashboard\/[A-Za-z0-9_\-/]+)/g)) {
    const ep = m[1].replace(/\/$/, '');
    if (!calls.has(ep)) calls.set(ep, new Set());
    calls.get(ep).add(f.slice(uiSrc.length + 1));
  }
}

describe('UI -> server route parity', () => {
  it('discovers a realistic number of server routes and UI calls', () => {
    expect(routes.size).toBeGreaterThanOrEqual(60);
    expect(calls.size).toBeGreaterThanOrEqual(45);
  });

  it('every endpoint the UI calls exists on the server', () => {
    const missing = [...calls.keys()].filter((ep) => !routes.has(ep)).sort();
    expect(missing).toEqual([]);
  });

  it('server route discovery sees the core endpoints', () => {
    for (const ep of ['/api/dashboard/auth-probe', '/api/dashboard/friends', '/api/dashboard/stream', '/api/dashboard/image-proxy']) {
      expect(routes.has(ep), ep).toBe(true);
    }
  });
});
