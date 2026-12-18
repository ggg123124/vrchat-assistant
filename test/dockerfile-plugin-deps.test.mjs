// test/dockerfile-plugin-deps.test.mjs — Dockerfile 官方插件依赖安装回归测试
//
// 背景：
//   干净克隆与 CI Docker 构建上下文不包含官方插件子目录的 `node_modules`，且 `.dockerignore`
//   使用 `**/node_modules` 排除宿主机各级 `node_modules`；`Dockerfile` 曾仅在根路径执行
//   `npm install --omit=dev`，未对 `plugins/official/<name>/package.json` 安装生产依赖，
//   导致带第三方依赖的官方插件（如 `plugins/official/emoji-notes` 依赖 `pinyin-pro`）在干净
//   Docker 镜像中无法加载。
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

  let runtimeStart = -1;
  lines.forEach((l, i) => {
    if (/^FROM\s+\S+/i.test(l.trim())) runtimeStart = i;
  });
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

test('.dockerignore 使用 **/node_modules 排除宿主机插件依赖，防止 COPY . . 带入宿主机 node_modules', () => {
  const dockerignore = readFileSync(path.join(REPO, '.dockerignore'), 'utf8');
  const entries = dockerignore
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  assert.ok(
    entries.includes('**/node_modules'),
    '.dockerignore 应包含 **/node_modules 以排除宿主机根目录与插件目录的 node_modules'
  );
});
