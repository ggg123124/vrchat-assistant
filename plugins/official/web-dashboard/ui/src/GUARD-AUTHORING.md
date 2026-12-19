# 护栏写法规范

本目录下的 `*.test.js` 有两类：**行为测试**（调用函数、断言返回值）与**护栏测试**（扫源码，断言某种形态存在或不存在）。

护栏测试是维护成本最低、也最容易写出「假护栏」的一类。本文档记录本项目踩过的 6 次坑与对应的四种修法。

## 核心规则

> **「源码里有这个字符串」不能证明「这段逻辑会执行」。**
>
> 断言必须落在**使用点**上，而不是**文本存在**上。

## 四种修法（按优先级）

### ① 断言到使用点

最优先。直接断言「这个调用发生在某个具体的绑定/赋值里」。

```js
// ✗ 会被函数定义处命中
expect(src).toContain('openNotificationTarget(x)');

// ✓ 钉住 v-clickable 的表达式
expect(src).toMatch(/v-clickable="\(e\) => openNotificationTarget\(x\)"/);
```

```js
// ✗ 会被注释/字符串命中
expect(body).toContain('worldGuard.isCurrent(rec)');

// ✓ 钉住完整 if 语句
expect(body).toMatch(/if \(!worldGuard\.isCurrent\(rec\)\) return;/);
```

### ② 断言定义存在（当模板与定义分处两地时）

模板里 `{{ myRoomLabel }}` 在定义改名后仍存在，所以必须同时断言定义：

```js
expect(rb).toMatch(/const myRoomLabel = computed\(\(\) => \{/);
expect(rb).toMatch(/class="wg-loc"[^>]*>\s*\{\{ myRoomLabel \}\}/);
```

### ③ 断言数量（当同一形态出现多次时）

```js
// GroupDialog 有 3 处守卫（land 1 + 主流程 2），改坏一处另两处仍匹配
const n = [...body.matchAll(/if \(!loadGuard\.isCurrent\(rec\)\) return;/g)].length;
expect(n).toBe(3);
```

### ④ 断言完整表达式

```js
// ✗ toContain('locLabelFull') 会被 locLabelFullX 命中
// ✓ 完整三元的返回值
expect(rb).toMatch(/return loc && loc !== 'offline' \? locLabelFull\(loc\) : '';/);
```

## 六次踩坑记录

| 轮次 | 断言写法 | 被什么绕过 |
|---|---|---|
| 46 | `toContain('f.worldName')` | `:title="… f.worldName"` 兜底 |
| 53 | 数 `land(` 调用 3 次 | 定义改名成 `landX` 不影响计数 |
| 55 | 断言 `=== null` 存在 | `if (bNull && mNull)` → `if (false)` |
| 56 | 断言 `isCurrent` 存在 ×2 | `if (!guard.isCurrent(rec))` → `if (false)` |
| 57 | 断言 `openNotificationTarget(x)` 存在 | handler 改成 `void 0` |
| 57 | 断言 `locLabelFull` 存在 | 改成 `locLabel`（前缀不同但 substring 逻辑失效） |
| 57 | 断言 `{{ myRoomLabel }}` 存在 | 定义改名 → 运行时 ReferenceError |

## 每条护栏必须自带的三件事

1. **反向断言**（防判据静默退化）：
   ```js
   expect(扫描到的对象数量, '解析失败 ⇒ 判据失效').toBeGreaterThan(0);
   ```
   下限要接近真实值。写 `>0` 而实际是 58，那个 `0` 永远不会触发警报。

2. **变异自证**（在 PR / commit message 里写下「改成 X 会变红」）：
   ```
   变异：把 openInstance(g.locFrom || ...) 改回 g.list[0].location
   结果：用例「好友页 .fg-loc…」精确变红，侧栏用例仍绿
   ```
   **变异必须先证明真的应用了**（`assert mutant != original`），否则会出现「变异没写进去、测试自然绿」。

3. **失败信息点出具体项**（不要只写 `expected true to be false`）：
   ```js
   expect(missing, '这些字段前端在读但后端不提供: ' + missing.join(', ')).toEqual([]);
   ```

## 常见陷阱

### 在 Vue 模板里用正则：永远不要 `[^>]*` 跨属性

`v-clickable="(e) => ..."` 里的 `=>` 含 `>`，`[^>]*` 会在那里截断。
用**引号配对扫描**找开标签边界（进入引号后忽略 `>`，出引号后才认）：

```js
function openTagOf(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) return '';
  let q = null;
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; continue; }
    if (ch === '>') return src.slice(i, j + 1);
  }
  return '';
}
```

### 模板字符串用反引号

只扫 `'…'` 和 `"…"` 会漏掉 `` `…` `` 形式的调用（本项目实测漏 16 个路由）。

### `usage` 的取值范围

判断「这个 CSS 类有没有被用」时，`usage` 不能包含 `.css` 文件自身 ——
否则每个定义都能匹配到自己，判据恒绿（实测过）。

## 护栏 vs 抽查工具

不是所有扫描器都该进 CI。判断标准：**误报率**。

- 误报率 0 且能精确点名 ⇒ 进护栏（红了就是真问题）
- 误报率高（如「同型卡片自动发现器」10 条里 9 条是误报）⇒ 只做定期抽查工具，**不进 CI**

把高误报的扫描器塞进 CI，会让人为了通过而改代码，反而制造问题。

## 锚点唯一性：本会话踩了 10 次（2026-11-17 第 79 轮固化）

最常见的自证失败形态是「锚到了错的地方」，而不是「断言写错」。
实测的 10 次，全部属于下面三类：

| 类型 | 现象 | 次数 |
|---|---|---|
| 注释里原样引用了被测代码 | 变异改的是注释，代码没动 ⇒ 测试仍绿 | 4 |
| 同一字符串在多个组件出现 | 改的是 A 组件，断言的是 B 组件 | 3 |
| 同一字段在同一文件多处使用 | `:title="x.summary"` 在 2 个元素上都有 | 3 |

### 强制用法

**不要手写变异脚本。** 用 `scripts/mutation-check.py`：

```bash
python3 scripts/mutation-check.py \
  --file src/views/FeedView.vue \
  --anchor 'class="ed-ellip" :title="x.summary"' \
  --replace 'class="ed-ellip"' \
  --test-cmd 'npx vitest run src/ellipsis-needs-title.test.js' \
  --cwd plugins/official/web-dashboard/ui
```

它强制三件事，任何一条不满足都不会给出「已验证」的结论：

1. **锚点必须唯一**（`count == 1`）—— 否则打印所有命中行号并退出（exit 2）
2. **写入后读回一致** —— 防编码/磁盘问题导致的假变异
3. **测试结果必须与 `--expect` 一致** —— 记 `pass`/`fail` 与 `--expect` 不符时报 FAIL（exit 1）
4. **永远还原原文件**（`finally`）—— 即使上面任一步失败

### 锚点怎么写才唯一

```
❌ ' :title="x.summary"'                   ← 文件里 2 处
✅ 'class="ed-ellip" :title="x.summary"'   ← 带结构上下文

❌ '.main-viewport > * { animation: ... }'  ← 注释里也有一份
✅ 用行首锚定：l.startswith('.main-viewport > * { animation:')
```

### 元测试

`mutation-check-tool.test.js` 验证工具本身有效（不是安慰剂）：

    非唯一锚点            => exit 2
    唯一锚点 + 变异有效    => exit 0 且文件被还原
    唯一锚点 + 变异无效    => exit 1（防假自证被当成功）

变异工具自己的三条防线（唯一性检查 / 写回校验 / finally 还原）
逐条关掉，元测试都会转红 —— 这一步也做过。

## 空集通过（2026-11-17 第 88/89 轮）

最危险的假绿形态：**扫描结果为空 ⇒ 断言恒真 ⇒ 报告「全部通过」**。

实测案例（第 88 轮）：跑 360px 全视图触控检查，24 个视图全部「≥24×24」。
真相是页面掉回登录页，`querySelectorAll('.main-viewport button')` 返回空集。

```
bodyHead: "VRChat Assistant || 输入访问令牌以进入监控面板 || ..."
hasApp: false   ← .app-shell 不存在
```

### 必须加数量下限

任何「遍历后断言数组为空」的护栏，都要配一条：

```js
expect(scanned, '扫描对象数异常偏少 ⇒ 判据失效').toBeGreaterThanOrEqual(N);
expect(bad, '...').toEqual([]);
```

`N` 必须来自**实测**，不能凭想象。第 89 轮我三次凭空写 `N` 全部错：

```
≥15  → 实测 10（凭想象）
≥1   → OpenView/LoginView/TrustBadge 确实无方法调用（按文件设下限是错的粒度）
≥200 → 实测累计 200+，这次对了（全局累计而非按文件）
```

### 浏览器实测也要断言「在正确的页面上」

```js
// 不够 —— 同一 origin 内可能掉回登录页
if (location.origin !== 'http://127.0.0.1:8799') return;

// 必须同时断言已登录
if (!document.querySelector('.app-shell')) return { notLoggedIn: true };
```

### 与其做成 CI 门禁，不如做成纪律

第 89 轮试过写元护栏自动检查「每个空断言有没有数量下限」，
**三种判据写法都误报严重**：

| 判据 | 误报 |
|---|---|
| 文件内任意处有 `toBeGreaterThan` | 太松（别处的断言会误救）|
| 断言前 600 字符窗口 | 7 个误报（下限常写在下文）|
| 所在 `it(` 块内 | 10+ 个误报（块边界识别不准）|

按本文开头的规矩（高误报不进 CI），已撤掉该元护栏。
**这条只能靠写护栏时自觉遵守，并靠 code review 检查。**