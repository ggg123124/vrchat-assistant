// Design-system token contrast: dark (:root) and light (html:not(.app-dark)) themes must keep
// canvas separation and WCAG AA (>= 4.5:1) text/accent/semantic contrast on every surface.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)).replace(/\\/g, '/');
const css = readFileSync(join(here, '../style.css').replace(/\\/g, '/'), 'utf8').replace(/\r\n/g, '\n');

function block(selector) {
  const start = css.indexOf(selector + ' {');
  expect(start, 'selector not found: ' + selector).toBeGreaterThanOrEqual(0);
  const end = css.indexOf('\n}', start);
  return css.slice(start, end);
}

function tokens(body) {
  const out = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]] = m[2].toLowerCase();
  return out;
}

const dark = tokens(block(':root'));
const lightOverrides = tokens(block('html:not(.app-dark)'));
// The light theme overrides the dark defaults; anything it does not override is inherited.
const light = { ...dark, ...lightOverrides };

const lin = (c) => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};
function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}
function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = ['--bg', '--surface', '--surface-2', '--surface-3'];
const TEXT = ['--text', '--text-2', '--text-dim', '--accent', '--accent-2'];
const TONES = ['--ok', '--warn', '--info', '--danger'];
const TRUST = ['--trust-visitor', '--trust-basic', '--trust-known', '--trust-trusted', '--trust-veteran', '--trust-vip', '--trust-troll'];

describe.each([
  ['dark', dark],
  ['light', light],
])('%s theme', (_name, t) => {
  it('defines every token this suite checks', () => {
    for (const k of [...SURFACES, ...TEXT, ...TONES, ...TRUST, '--accent-solid', '--on-accent']) {
      expect(t[k], k).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('keeps the surface ladder visually separated from the canvas', () => {
    const lums = SURFACES.map((k) => luminance(t[k]));
    // Each step must differ from the previous one (no two adjacent surfaces collapse into one color).
    for (let i = 1; i < lums.length; i++) expect(lums[i], SURFACES[i]).not.toBe(lums[i - 1]);
    expect(ratio(t['--surface'], t['--bg'])).toBeGreaterThan(1.02);
    expect(ratio(t['--surface-3'], t['--bg'])).toBeGreaterThan(1.1);
  });

  it.each(TEXT)('%s reaches 4.5:1 on every surface', (tok) => {
    for (const s of SURFACES) expect(ratio(t[tok], t[s]), `${tok} on ${s}`).toBeGreaterThanOrEqual(4.5);
  });

  it.each(TONES)('%s reaches 4.5:1 on every surface', (tok) => {
    for (const s of SURFACES) expect(ratio(t[tok], t[s]), `${tok} on ${s}`).toBeGreaterThanOrEqual(4.5);
  });

  it.each(TRUST)('%s reaches 4.5:1 on every surface', (tok) => {
    for (const s of SURFACES) expect(ratio(t[tok], t[s]), `${tok} on ${s}`).toBeGreaterThanOrEqual(4.5);
  });

  it('--on-accent is readable on --accent-solid', () => {
    expect(ratio(t['--on-accent'], t['--accent-solid'])).toBeGreaterThanOrEqual(4.5);
  });
});

describe('dark vs light canvas separation', () => {
  it('dark canvas is dark and light canvas is light', () => {
    expect(luminance(dark['--bg'])).toBeLessThan(0.05);
    expect(luminance(light['--bg'])).toBeGreaterThan(0.8);
    expect(ratio(dark['--bg'], light['--bg'])).toBeGreaterThan(10);
  });

  it('primary text flips polarity between themes', () => {
    expect(luminance(dark['--text'])).toBeGreaterThan(0.8);
    expect(luminance(light['--text'])).toBeLessThan(0.05);
  });
});
