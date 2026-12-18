/**
 * test-registry.mjs — registry 完整性无凭据测试（PR-2 插件化版，自包含，供 CI 使用）
 *
 * 启动 PluginLoader 加载全部插件后校验：
 *   1. listTools() 数量 = 95（core + 官方插件，逐字节 = core/tool-order.json 全量 + 定义合法）
 *   2. 工具名唯一
 *   3. 每个工具定义合法（name/description/inputSchema/handler）
 *   4. listTools() 返回顺序与 core/tool-order.json 完全一致
 *   5. dispatch 能路由到真实 handler（无副作用工具，测试环境无凭据）
 *   6. safe-mode 开启时破坏性工具被过滤/拦截（含插件注册的）
 */
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// 仓库根 = 本文件所在目录的上一级（不再硬编码本机绝对路径，满足跨平台/CI 要求）
const REPO = path.join(__dirname, '..');
const Database = require('better-sqlite3');
const { ctx } = await import(pathToFileURL(path.join(REPO, 'core', 'server-context.js')).href);
const { Storage } = await import(pathToFileURL(path.join(REPO, 'core', 'storage.js')).href);
const { PluginLoader, DESTRUCTIVE_TOOL_NAME_PREFIXES } = await import(pathToFileURL(path.join(REPO, 'core', 'plugin-loader.js')).href);
const registry = await import(pathToFileURL(path.join(REPO, 'core', 'registry.js')).href);
const { DESTRUCTIVE_TOOLS, isSafeModeEnabled } = await import(pathToFileURL(path.join(REPO, 'core', 'safe-mode.js')).href);
const order = JSON.parse(readFileSync(path.join(REPO, 'core', 'tool-order.json'), 'utf-8')).tool_order;

let pass = true;
const errors = [];
const assert = (c, m) => { if (!c) { pass = false; errors.push(m); } };

// ── 准备运行时（临时 db + loader 加载插件）──
const tmpDb = path.join(__dirname, 'test-registry.sqlite3');
for (const f of [tmpDb, tmpDb + '-wal', tmpDb + '-shm']) { try { rmSync(f, { force: true }); } catch {} }
ctx.storage = new Storage();
await ctx.storage.init(tmpDb);
ctx.serverState = { started: null, authUser: null, needsOtp: false, needsTotp: false };
ctx.rateLimiter = { execute: async (fn) => fn() };
ctx.api = null;
const log = () => {};
const notifier = { notifyAuth: () => {} };
const loader = new PluginLoader({ registry, ctx, log, notifier });
const whitelist = ['getGroupCached','upsertGroupCache','getGroupHeat','setWorldFavorited','getWorldName','upsertWorld','getZhTranslations','getBoothItemCache','upsertBoothItem','listBoothItems','recordBoothSearch','getBoothSearches','getPlanetCache','setPlanetCache'];
for (const n of whitelist) { if (typeof ctx.storage[n] === 'function') { const svc = 'storage.' + n; loader.services.set(svc, (...a) => ctx.storage[n](...a)); loader.serviceOwners.set(svc, 'core'); } }
loader.services.set('core.authConfig', () => ({ token: null, host: '127.0.0.1', port: 8799 }));
loader.serviceOwners.set('core.authConfig', 'core');
await loader.loadAll();

// 模式判定与生产同口径（isSafeModeEnabled 认 true/1/yes/on，含 .env 值），不自行解析 env
const safeMode = isSafeModeEnabled();
const tools = registry.listTools();
const names = tools.map(t => t.name);

// 1. 数量：期望值从事实源推导（core/safe-mode.js 的 DESTRUCTIVE_TOOLS + 定义上的 destructive 标志），
//    不再硬编码数字——否则清单每次增长都会让本套件在安全模式下误报（issue #208）。
const registryMap = registry.getRegistryMap ? registry.getRegistryMap() : null;
const destructiveRegistered = new Set(
  order.filter(n => DESTRUCTIVE_TOOLS.includes(n) || (registryMap && registryMap.get(n) && registryMap.get(n).destructive))
);
const expectedCount = safeMode ? order.length - destructiveRegistered.size : order.length;
assert(tools.length === expectedCount, `listTools() returned ${tools.length}, expected ${expectedCount}`);

// 2. 唯一
assert(new Set(names).size === names.length, 'duplicate tool names detected');

// 3. 定义合法 + handler 存在
const map = registry.getRegistryMap ? registry.getRegistryMap() : null;
for (const t of tools) {
  assert(typeof t.name === 'string' && t.name.length > 0, 'tool missing name');
  assert(typeof t.description === 'string', `tool ${t.name} missing description`);
  assert(t.inputSchema && typeof t.inputSchema === 'object' && t.inputSchema.type === 'object', `tool ${t.name} has invalid inputSchema`);
  if (map) assert(map.has(t.name) && typeof map.get(t.name).handler === 'function', `tool ${t.name} missing handler in registry map`);
}

// 4. 顺序与 tool-order.json 一致（非安全模式）
if (!safeMode) {
  assert(JSON.stringify(names) === JSON.stringify(order), 'listTools() order differs from core/tool-order.json');
}

// 5. dispatch 路由到 handler（无凭据工具）
try {
  const r = await registry.dispatch('get_server_status', {});
  assert(r && typeof r === 'object', 'dispatch(get_server_status) returned unexpected result');
} catch (err) {
  assert(!err.message.startsWith('Unknown tool'), `dispatch('get_server_status') did not reach handler: ${err.message}`);
}
// 插件工具（booth）也应该路由到 handler（外网，无 query 抛业务错误）
try {
  await registry.dispatch('search_booth_items', {});
  assert(false, 'search_booth_items should throw (query required)');
} catch (err) {
  assert(!err.message.startsWith('Unknown tool'), `dispatch('search_booth_items') did not reach handler: ${err.message}`);
}

// 6. safe-mode 破坏性过滤与拦截（清单与 core/safe-mode.js 的 DESTRUCTIVE_TOOLS 同步，含插件工具）
if (safeMode) {
  assert(JSON.stringify(names) === JSON.stringify(order.filter(n => !destructiveRegistered.has(n))),
    "safe mode 应恰好剔除已注册的破坏性工具（" + destructiveRegistered.size + " 项）");
  assert(names.every(n => !destructiveRegistered.has(n)), 'safe mode 仍对外暴露了破坏性工具');

  // 6.1 独立命名守卫：防「新增破坏性工具却漏进 DESTRUCTIVE_TOOLS」的二次漂移（issue #208），
  // 也是核心工具唯一的前缀兜底（core/tools/* 不经 loader 的插件静态扫描）。
  // 前缀表**同源复用** core/plugin-loader.js 的 DESTRUCTIVE_TOOL_NAME_PREFIXES（= docs/PLUGIN-API.md §7 契约），
  // 不再自列动词表——#209 审查 ⚠️ 指出的正是「两份清单必然漂移」（曾漏 delete_ / unfriend_）。
  const suspects = order.filter(n =>
    DESTRUCTIVE_TOOL_NAME_PREFIXES.some(p => n.startsWith(p)) && !destructiveRegistered.has(n)
  );
  assert(suspects.length === 0,
    "以下工具名匹配 §7 破坏性前缀但既不在 DESTRUCTIVE_TOOLS 也无 destructive 标志，请确认口径并同步清单：" + suspects.join(', '));

  // 6.1b 反向自检（#211 审查 ⚠️ 的闭合）：清单每一项必须"能被 §7 前缀识别"，否则必须**显式登记**在例外表里。
  // 原因：#209 的旧自列正则能覆盖「中段命名」(x_remove_creator) 与 clear_/move_ 两个动词族，
  // 换成 §7 前缀后这两类不再被识别 → 若清单里新增/保留这类项而不登记，守卫会静默——
  // 本断言把「清单里有守卫不认识的动词」变成显式失败（两个方向都报警，不靠人记）。
  const PREFIX_UNRECOGNIZED_EXCEPTIONS = [
    // 不被 §7 前缀识别、但确属破坏性的清单项（改动本表必须写明理由）
    'clear_favorite_group',   // clear_ 不在 §7 前缀；批量删除收藏（插件侧另有 destructive:true 声明）
    'move_world_group',       // move_ 不在 §7 前缀；删旧建新非原子（同上）
    'move_friend_group',      // 同上
    'set_group_announcement', // set_ 不在 §7 前缀；覆盖 legacy 单公告槽不可逆（插件侧另有 destructive:true 声明）
    'update_group_post',      // update_ 不在 §7 前缀；原地覆盖群帖子不可逆（同上）
    'x_remove_creator',       // 中段命名 _remove_；移除追踪博主（插件侧另有 destructive:true 声明）
  ];
  const unrecognized = DESTRUCTIVE_TOOLS.filter(n =>
    !DESTRUCTIVE_TOOL_NAME_PREFIXES.some(p => n.startsWith(p)) && !PREFIX_UNRECOGNIZED_EXCEPTIONS.includes(n)
  );
  assert(unrecognized.length === 0,
    "以下清单项既不被 §7 前缀识别、也不在例外表，请确认口径（改 §7 或登记例外）：" + unrecognized.join(', '));
  const staleExceptions = PREFIX_UNRECOGNIZED_EXCEPTIONS.filter(n => !DESTRUCTIVE_TOOLS.includes(n));
  assert(staleExceptions.length === 0,
    "例外表里的项已不在 DESTRUCTIVE_TOOLS，请同步移除：" + staleExceptions.join(', '));
  if (registryMap) {
    const missingFromAllowlist = [...registryMap.values()]
      .filter(def => def.destructive === true && !DESTRUCTIVE_TOOLS.includes(def.name))
      .map(def => def.name);
    assert(missingFromAllowlist.length === 0,
      "以下工具声明了 destructive:true 但漏入 core/safe-mode.js DESTRUCTIVE_TOOLS：" + missingFromAllowlist.join(', '));
  }

  // 6.2 纵深防御（tools/call）：破坏性必被拦 + 非破坏性必须放行（双向断言，防再次空转）
  let blockedMsg = '';
  try { await registry.dispatch('remove_print', { printId: 'test' }); }
  catch (err) { blockedMsg = err && err.message ? err.message : ''; }
  assert(blockedMsg.includes('安全模式已启用'), 'safe mode 应拦截破坏性工具 remove_print（tools/call 纵深防御）');

  let nonBlockedResult = null;
  let nonBlockedErr = '';
  try { nonBlockedResult = await registry.dispatch('get_server_status', {}); }
  catch (err) { nonBlockedErr = err && err.message ? err.message : String(err); }
  // 收紧（#209 审查 💡）：不只是"没被安全模式拦"，而是必须真的 resolve 并返回对象——
  // 否则"因其它原因抛错"也会被判过。
  assert(nonBlockedErr === '', 'safe mode 下 get_server_status 不应抛错：' + nonBlockedErr);
  assert(nonBlockedResult && typeof nonBlockedResult === 'object',
    'safe mode 下 get_server_status 应正常 resolve 并返回对象');
}

if (pass) {
  console.log(`registry integrity: PASS (plugins loaded, ${tools.length} tools, order+defs OK)`);
  process.exit(0);
} else {
  console.log('registry integrity: FAIL');
  for (const e of errors) console.log(' -', e);
  process.exit(1);
}
