/**
 * test/dockerfile-plugin-deps.test.mjs — Dockerfile 官方插件依赖安装回归测试
 *
 * 背景：
 *   `.dockerignore` 排除了 `node_modules`，而 `Dockerfile` 仅在根路径执行 `npm install --omit=dev`，
 *   未对 `plugins/official/<name>/package.json` 安装生产依赖，导致带第三方依赖的官方插件
 *   （如 `plugins/official/emoji-notes` 依赖 `pinyin-pro`）在干净 Docker 镜像中无法加载。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(__dirname, '..');

test('Dockerfile runtime 阶段在 COPY . . 之后安装带 package.json 的官方插件生产依赖', () => {
  const dockerfile = readFileSync(path.join(REPO, 'Dockerfile'), 'utf8');
  const lines = dockerfile.split(/\r?\n/);

  const runtimeStart = lines.findIndex((l) => /^FROM\s+node:\S+\s*$/i.test(l.trim()));
  assert.notEqual(runtimeStart, -1, 'Dockerfile 应存在 runtime FROM 阶段');

  const runtimeLines = lines.slice(runtimeStart);
  const copyAllIdx = runtimeLines.findIndex((l) => /^COPY\s+\.\s+\.\s*$/.test(l.trim()));
  assert.notEqual(copyAllIdx, -1, 'runtime 阶段应包含 COPY . .');

  const pluginInstallIdx = runtimeLines.findIndex(
    (l, i) => i > copyAllIdx
      && /^RUN\b/.test(l.trim())
      && l.includes('plugins/official/')
      && l.includes('package.json')
      && /npm\s+ci\s+--omit=dev\s+--prefix/.test(l)
  );
  assert.notEqual(
    pluginInstallIdx,
    -1,
    'COPY . . 之后必须存在对 plugins/official/* 执行 npm ci --omit=dev --prefix 的 RUN 步骤'
  );
});

test('所有带 package.json 的官方插件均具备 package-lock.json（确保 Dockerfile npm ci 可执行）', () => {
  const officialDir = path.join(REPO, 'plugins', 'official');
  const entries = readdirSync(officialDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  const pluginPkgs = entries.filter((d) => existsSync(path.join(officialDir, d.name, 'package.json')));

  assert.ok(pluginPkgs.length > 0, '预期至少存在一个带 package.json 的官方插件（如 emoji-notes）');
  for (const d of pluginPkgs) {
    const lockPath = path.join(officialDir, d.name, 'package-lock.json');
    assert.ok(existsSync(lockPath), `plugins/official/${d.name} 缺少 package-lock.json，Dockerfile npm ci 将失败`);
  }
});
