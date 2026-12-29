// @vitest-environment node
// Cross-platform UI source hygiene gate: LF line endings, zero emojis, zero v-html,
// token-only <style> blocks, no banned legacy PrimeVue components, view-ready markers, and a11y basics.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)).replace(/\\/g, '/');
const uiSrc = join(here, '..').replace(/\\/g, '/');

function walkUi(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name).replace(/\\/g, '/');
    if (statSync(full).isDirectory()) walkUi(full, out);
    else if (/\.(vue|js)$/.test(name) && !/\.test\.js$/.test(name)) out.push(full);
  }
  return out;
}

const files = walkUi(uiSrc);
const vueFiles = files.filter((f) => f.endsWith('.vue'));
const viewFiles = vueFiles.filter((f) => f.includes('/views/'));
const rel = (f) => f.slice(uiSrc.length + 1);
const readRaw = (f) => readFileSync(f, 'utf8');

// `git ls-files --eol` 的 i/ 列（索引里存的内容的 eol）→ { 相对 uiSrc 的路径: 'lf' | 'crlf' }；
// git 不可用时返回 null（退回去读工作区字节）。
function gitIndexEols(dir) {
  try {
    const out = execFileSync('git', ['ls-files', '--eol', '-z', '--', '.'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const map = {};
    for (const rec of out.split('\0')) {
      if (!rec) continue;
      const tab = rec.indexOf('\t');
      if (tab === -1) continue;
      const idx = rec.slice(0, tab).split(/\s+/).find((t) => t.startsWith('i/'));
      if (!idx) continue;
      map[rec.slice(tab + 1).replace(/\\/g, '/')] = idx.slice(2);
    }
    return Object.keys(map).length ? map : null;
  } catch {
    // git 不可用 / 不在仓库内：不提供索引信息（undefined 交由调用方退回读工作区）
    return undefined;
  }
}

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;
const BANNED_PRIMEVUE = ['Button', 'Tag', 'Avatar', 'InputText', 'SelectButton', 'Tabs', 'TabList', 'TabPanel', 'Textarea', 'ProgressSpinner'];
const BANNED_RE = new RegExp(`<(${BANNED_PRIMEVUE.join('|')})(?=[\\s/>])`, 'g');
const DIRECT_TOOLBAR_FORBIDDEN = new Set(['UiSearchInput', 'UiSegmented', 'UiButton', 'UiChipGroup']);

function findToolbarBlock(tpl) {
  let i = 0;
  let capturing = false;
  let captureStart = -1;
  let tplDepth = 0;
  while (i < tpl.length) {
    if (tpl[i] !== '<') {
      i++;
      continue;
    }
    const isClose = tpl[i + 1] === '/';
    let j = i + (isClose ? 2 : 1);
    const nameMatch = tpl.slice(j).match(/^([A-Za-z][A-Za-z0-9-]*)/);
    if (!nameMatch) {
      i++;
      continue;
    }
    const name = nameMatch[1];
    j += name.length;
    let quote = null;
    while (j < tpl.length) {
      const ch = tpl[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    const attrs = tpl.slice(i + (isClose ? 2 : 1) + name.length, j);
    const isSelfClose = !isClose && tpl[j - 1] === '/';
    if (name.toLowerCase() === 'template') {
      if (!capturing) {
        if (!isClose && !isSelfClose && /(?:^|\s)#toolbar(?:\s|$|=)/.test(attrs)) {
          capturing = true;
          captureStart = j + 1;
          tplDepth = 1;
        }
      } else if (isClose) {
        tplDepth--;
        if (tplDepth === 0) return tpl.slice(captureStart, i);
      } else if (!isSelfClose) {
        tplDepth++;
      }
    }
    i = j + 1;
  }
  return null;
}

function getTopLevelToolbarTags(toolbarTpl) {
  const direct = [];
  let depth = 0;
  let i = 0;
  while (i < toolbarTpl.length) {
    if (toolbarTpl[i] !== '<') {
      i++;
      continue;
    }
    const isClose = toolbarTpl[i + 1] === '/';
    let j = i + (isClose ? 2 : 1);
    const nameMatch = toolbarTpl.slice(j).match(/^([A-Za-z][A-Za-z0-9-]*)/);
    if (!nameMatch) {
      i++;
      continue;
    }
    const name = nameMatch[1];
    j += name.length;
    let quote = null;
    while (j < toolbarTpl.length) {
      const ch = toolbarTpl[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    const isSelfClose = !isClose && toolbarTpl[j - 1] === '/';
    i = j + 1;
    if (name.toLowerCase() === 'template') continue;
    if (isClose) {
      if (depth > 0) depth--;
    } else {
      if (depth === 0) direct.push(name);
      if (!isSelfClose) depth++;
    }
  }
  return direct;
}

function stripComments(s) {
  return s.replace(/<!--[\s\S]*?-->/g, '');
}

function getTemplate(vue) {
  const m = vue.match(/<template[^>]*>([\s\S]*)<\/template>/);
  return m ? m[1] : '';
}

function getStyles(vue) {
  return [...vue.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
}

function extractTags(tpl, tagName) {
  const out = [];
  const re = new RegExp(`<${tagName}(?=[\\s>/])`, 'gi');
  let m;
  while ((m = re.exec(tpl))) {
    let i = m.index + m[0].length;
    let quote = null;
    while (i < tpl.length) {
      const ch = tpl[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        out.push({ attrs: tpl.slice(m.index + m[0].length, i), end: i + 1 });
        break;
      }
      i++;
    }
  }
  return out;
}

describe('UI source hygiene', () => {
  it('1) every .vue and non-test .js file uses LF (zero CRLF)', () => {
    // 已跟踪文件以 git 索引内容的 eol 为准（i/ 列）：core.autocrlf=true 的 Windows 旧 clone 上，
    // git pull 不会重写本次未改动的文件 —— 工作区仍留着 CRLF 的旧检出（仓库内容本身是 LF），
    // 直接读工作区会把「检出痕迹」误判成仓库违规（CI / 新鲜 clone 均全 LF，只有旧 clone 会假红）。
    // 未入库的新文件（索引里没有）与 git 不可用时，退回读工作区字节。
    const indexEols = gitIndexEols(uiSrc);
    const crlf = files.filter((f) => {
      const idx = indexEols ? indexEols[rel(f)] : undefined;
      if (idx) return idx === 'crlf';
      return readRaw(f).includes('\r\n');
    }).map(rel);
    expect(crlf).toEqual([]);
  });

  it('2) zero emojis in .vue templates or non-test UI strings', () => {
    const hits = [];
    for (const f of files) {
      const src = readRaw(f).replace(/\r\n/g, '\n');
      if (f.endsWith('.vue')) {
        const tpl = stripComments(getTemplate(src));
        if (EMOJI_RE.test(tpl)) hits.push(rel(f) + ' (template)');
        const script = (src.match(/<script[^>]*>([\s\S]*?)<\/script>/) || [, ''])[1];
        const noComments = script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
        if (EMOJI_RE.test(noComments)) hits.push(rel(f) + ' (script)');
      } else {
        const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
        if (EMOJI_RE.test(noComments)) hits.push(rel(f));
      }
    }
    expect(hits).toEqual([]);
  });

  it('3) zero v-html usages in .vue templates', () => {
    const hits = vueFiles
      .filter((f) => /\bv-html\b/.test(stripComments(getTemplate(readRaw(f)))))
      .map(rel);
    expect(hits).toEqual([]);
  });

  it('4) zero raw hex/rgb/rgba literals inside .vue <style> blocks', () => {
    const hits = [];
    for (const f of vueFiles) {
      for (const st of getStyles(readRaw(f))) {
        const cleaned = st.replace(/\/\*[\s\S]*?\*\//g, '');
        const hex = cleaned.match(/#[0-9a-fA-F]{3,8}\b/g);
        const rgb = cleaned.match(/\brgba?\s*\(/gi);
        if (hex || rgb) hits.push(`${rel(f)}: ${(hex || []).concat(rgb || []).join(', ')}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('5) zero banned legacy PrimeVue components in .vue templates', () => {
    const hits = [];
    for (const f of vueFiles) {
      const tpl = stripComments(getTemplate(readRaw(f)));
      const found = [...tpl.matchAll(BANNED_RE)].map((m) => m[1]);
      if (found.length) hits.push(`${rel(f)}: ${[...new Set(found)].join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('6) all 24 view files (23 routed views + PlaceholderView) declare data-view-ready="<id>"', () => {
    expect(viewFiles.length).toBe(24);
    const missing = [];
    for (const f of viewFiles) {
      const tpl = stripComments(getTemplate(readRaw(f)));
      if (!/data-view-ready="[a-z][a-z0-9-]*"/.test(tpl)) missing.push(rel(f));
    }
    expect(missing).toEqual([]);
  });

  it('7) every <img> has alt/:alt and every native <button> has text or aria-label/:aria-label/:title', () => {
    const imgHits = [];
    const btnHits = [];
    for (const f of vueFiles) {
      const tpl = stripComments(getTemplate(readRaw(f)));
      for (const { attrs } of extractTags(tpl, 'img')) {
        if (!/(?:^|\s):?alt\s*=/.test(attrs)) imgHits.push(rel(f));
      }
      for (const { attrs, end } of extractTags(tpl, 'button')) {
        if (/(?:^|\s)(?::?aria-label|:?title)\s*=/.test(attrs)) continue;
        if (/\/\s*$/.test(attrs)) {
          btnHits.push(rel(f));
          continue;
        }
        const closeIdx = tpl.indexOf('</button>', end);
        const inner = closeIdx >= 0 ? tpl.slice(end, closeIdx) : '';
        const textOnly = inner.replace(/<[^>]+>/g, '').trim();
        if (!textOnly) btnHits.push(rel(f));
      }
    }
    expect(imgHits).toEqual([]);
    expect(btnHits).toEqual([]);
  });

  it('8) <template #toolbar> in views wraps horizontal controls in an enclosing row container', () => {
    const hits = [];
    for (const f of viewFiles) {
      const tpl = stripComments(getTemplate(readRaw(f)));
      const tb = findToolbarBlock(tpl);
      if (tb === null) continue;
      const bad = getTopLevelToolbarTags(tb).filter((t) => DIRECT_TOOLBAR_FORBIDDEN.has(t));
      if (bad.length) hits.push(`${rel(f)}: ${[...new Set(bad)].join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('9) UiSearchInput.vue locks max-height on .ui-search-box--sm and .ui-search-box--md', () => {
    const src = readRaw(join(uiSrc, 'components/ui/UiSearchInput.vue'));
    const styles = getStyles(src).join('\n');
    expect(styles).toMatch(/\.ui-search-box--sm\s*\{[^}]*max-height\s*:\s*32px\b/);
    expect(styles).toMatch(/\.ui-search-box--md\s*\{[^}]*max-height\s*:\s*38px\b/);
  });

  it('10) RightBar.vue prevents flex-shrink squashing of overflow:hidden friend groups inside .rb-inner', () => {
    const src = readRaw(join(uiSrc, 'components/RightBar.vue'));
    const styles = getStyles(src).join('\n');
    expect(styles).toMatch(/\.rb-inner\s*>\s*\*\s*\{[^}]*flex-shrink\s*:\s*0\b/);
    expect(styles).toMatch(/\.wg\s*\{[^}]*flex\s*:\s*(?:0\s+0\s+auto|none)\b/);
  });

  it('11) external target="_blank" dynamic :href links are guarded by a safe URL helper', () => {
    const hits = [];
    for (const f of vueFiles) {
      const tpl = stripComments(getTemplate(readRaw(f)));
      for (const { attrs } of extractTags(tpl, 'a')) {
        if (!/target\s*=\s*["']_blank["']/.test(attrs)) continue;
        const m = attrs.match(/:href\s*=\s*["']([^"']+)["']/);
        if (!m) continue;
        if (!/\bsafe(?:HttpUrl|Href|Preview\w*)\b/.test(m[1])) {
          hits.push(`${rel(f)}: :href="${m[1]}"`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
