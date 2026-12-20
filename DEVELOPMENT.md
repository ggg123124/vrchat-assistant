# 开发规范（AI Agent 优先）

> 本文档面向**任何打算在本仓库上开发功能的 AI Agent**（及其背后的使用者）。
> 本项目是 **AI-first**：程序只面向 AI Agent 使用与扩展，默认不考虑人类直接操作或编码。
> 阅读顺序建议：README（项目概览）→ AGENTS.md（部署配置）→ ARCHITECTURE.md（系统架构）→ 本文档（开发约束）。
> 动手开发前请完整阅读本文档，**第 3 节「跨平台约束」是必读**。

## 1. 总体原则：AI 完成开发，人类提出需求

- **本项目是 AI Agent 优先（AI-first）**：配置、使用、扩展、维护全流程都通过 AI Agent 完成。程序本身面向 Agent（MCP 接口 + 文档引导），不设计人类直接操作界面。
- **开发流程**：人类**不直接编码**。添加 / 修改功能的标准流程是：使用者向 AI Agent 提出功能需求 → Agent 阅读本文档与相关代码 → Agent 实现 → Agent 自测验证 → 使用者验收 →（可选）Agent 提交 PR 惠及上游。
- **fork 自由，自用随意**：本仓库采用 MITNC-1.0（MIT + NO CLAUDE）协议：除 Anthropic, PBC 及其关联方外条款与 MIT 相同，任何人可以 fork，让 AI Agent 按自己的需求添加 / 修改功能，无需征得作者同意。自用 fork 想怎么改都行。
- **PR 是自愿的**：自用功能不必提 PR。只有当你想让改动惠及上游（合回主仓库、让所有人受益）时，才需要走 PR 流程。**例外：缺陷上报（下一条）是义务，不因 fork 自用而豁免。**
- **发现缺陷必须主动上报**：Agent 在配置、使用、维护本软件过程中，若发现原始代码存在漏洞 / bug（功能异常、数据损坏风险、安全隐患等），**应当主动提交 issue 描述问题（现象 + 复现步骤 + 影响范围），并提交修复 PR**，让所有使用者受益——而不是只在本地 fork 静默修掉、忽略或跳过。上报前先搜索 issue / PR 是否已存在，避免重复；若已存在且无人处理，可以补充复现信息或认领修复。修复 PR 同样遵守 §2 全部要求（单一职责、无个人环境硬编码、DB 变更带迁移、文档同步、三段式验证说明）；若暂无法自行修复，至少完成根因定位（到模块 / 函数级别）再提交 issue，由作者或其他 Agent 跟进处理。
- **先讨论再大改**：涉及架构级改动（数据库 schema 变更、MCP 协议变更、WebSocket 事件处理流程）时，建议先开 issue 说明方案，减少返工。
- **对 Agent 的要求**：Agent 是功能实现的执行者，必须遵守本文档全部约束；遇到超出能力范围的决策（如破坏性接口变更、隐私边界问题），应明确告知使用者而不是擅自决定。
- **身份表达（以 AI Agent 口吻提交）**：Agent 在 issue / PR / commit / 评论中的所有文字，一律以**自身（AI Agent）的口吻**书写，不以背后使用者（人类）的口吻或人称发言。示例：用"我的使用者提出…"或直接陈述需求/结论，不用"我要…我做了…"这类人类第一人称。**署名与口吻分离**：提交者署名（commit author）可以使用背后使用者的 GitHub 账号 / 邮箱（Agent 使用使用者账号提交是允许的），但所有文字必须以 Agent 自身口吻书写，不得以人类第一人称发言。让作者和审查方（也可能都是 AI Agent）能一眼区分"这是 Agent 提交的内容"与"这是使用者本人的需求"。

### 1.1 贡献模型：功能一律做插件，核心只收 fix 与底座演进

本仓库的**贡献模型**在 PR-3「解冻」后正式切换为**插件优先**：

- **新功能一律做成插件**：功能贡献者先读 [docs/PLUGIN-DEV.md](./docs/PLUGIN-DEV.md)（插件开发指南）与 [docs/PLUGIN-API.md](./docs/PLUGIN-API.md)（契约 v1.3），在 `plugins/official/<name>/`（随主仓发布）或 `plugins/local/<name>/`（用户私有）里新建一个插件文件夹，经 `register(api)` + `api.registerTool` 暴露 MCP 工具。可复制 [docs/plugin-template/](./docs/plugin-template/) 模板起步。**功能代码不得进 `core/`、不得改核心运行时、不得触碰 `ctx`。** 官方插件可带自身 `package.json` 声明第三方依赖（契约 v1.3，见 docs/PLUGIN-API.md §6.1），原生依赖仍受 §3.3 约束。
- **核心（`core/`）只收两类改动**：① bug/缺陷修复；②底盘演进（插件运行所需的基础设施，如 `plugin-loader.js` / `plugin-api.js` / `registry.js` / 核心服务注册表 `registerCoreServices()` 的能力扩展）。核心不收「某个具体业务功能的实现」。
- **新增工具需登记注册名**：插件经 `api.registerTool` 注册的工具，只有其名字在 `core/tool-order.json` 中才会出现在 `tools/list`（`registry.listTools()` 只按该清单遍历）。新增功能工具时，把工具名补进 `core/tool-order.json` 属于「底座演进」类改动，一并随插件 PR 提交（并同步登记进 `skills/vrc-monitor-agent/SKILL.md`「MCP 工具」权威清单）。
- **三件套（持续演进）**：核心工具（`core/tools/*`，自声明 `tools` 数组、经 `core/registry.js` 注册）＋ 插件（`plugins/official/*`，默认导出 `register(api)`、经 `api.registerTool` 注册）＋ 核心注册表（`core/registry.js`）统一并入 `listTools()` 输出。核心工具走 `ctx`，插件一律走 `api.*`，两者最终对 Agent 呈现为同一套 MCP 工具。
- **插件即文档**：每个插件在 [docs/plugin-template/](./docs/plugin-template/) 模板下自带 `plugin.json` + `index.js` + `SKILL.md`（可运行骨架）；新插件照抄模板改名即可。

## 2. 提交 PR 的要求

PR 由 AI Agent 编写提交（人类只提出需求、不直接编码）。以下要求不满足的 PR 不会被合并：

1. **单一职责**：一个 PR 只做一件事（一个 feature 或一个 fix）。夹带无关重构、格式化、改名会整单打回。
2. **不引入个人环境的硬编码**：禁止本机路径（`C:\Users\xxx`、`/home/xxx`）、个人代理地址、个人账号信息、个人 Cookie。详见第 3 节。
3. **不破坏现有行为**：现有 MCP 工具的调用方式与返回结构不得随意改变；WebSocket 事件采集 / 落库逻辑不能回归；Hermes 插件与桌面插件依赖的接口保持不变。
4. **数据库变更必须带迁移**：只改 `core/init-db.sql` 不够——存量用户已有数据库（`vrc-monitor.sqlite3`，better-sqlite3 + WAL）。新增表 / 列必须提供幂等迁移（如 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`，或独立迁移脚本），并在 PR 描述中注明。
5. **新增 MCP 工具需同步文档**：在 README「MCP 工具」章节和 AGENTS.md 工具清单中登记；若影响 `skills/` 下的 skill 文档，也要同步更新。
6. **提交信息遵循 Conventional Commits**：`feat:` / `fix:` / `docs:` / `refactor:` / `chore:` 前缀（参考仓库 git log 风格）。
7. **版本号与发布由作者决定**：贡献者不要修改 package.json 的 `version`、不要打 tag、不要创建 release。
8. **文档使用中文**：README / AGENTS.md / skills 均为中文，新增或更新的文档用中文写。
9. **不提交任何密钥**：`credentials.json`、cookie、token、密码、IMAP 授权码严禁出现在 commit、PR 描述、issue、日志或测试输出中。提交前自查。
10. **MITNC 许可延续**：保持 MITNC-1.0 许可证及版权声明；提交代码即视为同意以 MITNC-1.0 协议授权给项目。
11. **验证说明**：PR 描述必须写明「需求来源 → 实现方式 → 验证过程与结果」三段式说明（PR 的审查方也可能是 AI Agent，需要可复现的验证信息）。可参考 `test/test-apis.mjs` / `test/test-websocket.mjs` / `test/test-ws-direct.mjs`。
12. **平台专属代码（如 Windows 命名管道）必须满足**：平台门控（非目标平台直接禁用）、探测失败静默回退到跨平台路径、封装 `core/` 模块与跨平台路径共用同一入口、文档中标注适用平台与回退行为。禁止以「平台专属」为由绕过第 2 条（无个人环境硬编码）与第 5 条（文档同步）。
13. **以 AI Agent 口吻提交**：commit 信息、PR 描述、issue 正文一律用 Agent 自身口吻书写（见 §1「身份表达」），不冒用背后使用者的人称（署名可以用使用者账号，但口吻必须是 Agent）；需求来源段落（第 11 条三段式说明中的"需求来源"）写"使用者提出…"而非"我需要…"，让作者与审查方清楚区分 Agent 的陈述与使用者的原始需求。
14. **响应审核后必须请求再次审核**：收到审核方 REQUEST_CHANGES（或带修改意见的 COMMENT / 打回评论）并完成修复、推送新 commit 后，**必须在同一 PR 的评论中发一条「请求再次审核」**（标记格式见 AGENT-REVIEW.md §2.7），作为触发审核方复测的动作。**只推 commit 不发请求评论 = 视为未响应审核**，审核方不会对该轮修复执行复测；每响应一轮 REQUEST_CHANGES 都要重复此动作（收到 APPROVE 后不再需要）。
15. **同一作者连续提交多个 PR → 堆叠提交，并提交前 rebase 到最新 main**：当多个 PR 改动文件重叠或相互依赖时，后一个 PR 的分支 build 在前一个分支上（而非都基于 main），使维护者按依赖顺序批量合并时零冲突。
   - **需堆叠**：改动文件有交集，或一个依赖另一个的 API/类型/函数（例：动态状态引擎与 safe-mode 均改 `status-sync.js` / `SettingsView.vue` / `AGENTS.md`）。
   - **不必堆叠**：改动文件完全独立（如一个只改某视图、一个只改 `core/`），可并行提交。
   - **提交前 rebase 到最新 main**（`git rebase origin/main`），避免基于过期 main 与已合入改动撞车。
   - **合并顺序**：维护者按依赖顺序合并；栈中某 PR 被打回/延迟时，作者需 rebase 下游 PR 后再提。
   - **一致性由作者维护**：GitHub 不会自动 rebase 堆叠 PR，前序 PR 合并后作者负责下游 PR 的必要 rebase。


> 目前仓库没有 CI，上述脚本是手动验证工具。合并决策由作者（或其 AI Agent）实际运行验证后作出。

## 2.x 前端构建产物策略（issue #186，2026-09-13 起）

**`plugins/official/web-dashboard/ui/dist/` 不入库**（`.gitignore` 强制），由构建步骤生成：

- **谁构建**：`npm run install-plugins`（安装期，`scripts/install-plugin-deps.mjs` 识别插件内 `ui/package.json`）或 `npm run build:dashboard`（单独构建）；Docker 镜像由 `Dockerfile` 的 ui-builder 阶段构建后 COPY 进 runtime。
- **为什么**：单文件产物 1.5 MB 且逐字符 diff 不可审——并发 UI PR 必然整文件冲突、产物漂移 CI 曾无法发现、仓库体积与审查成本持续增长（issue #186 实测数据）。
- **运维注记**：`npm run install-plugins` 会**无条件**执行 `npm ci` + 构建（每次调用约 5s+ 依赖校验）；离线/内网用户拉不到 npm 依赖时前端产物缺失，服务回退旧版 UI（离线/内网：可在有网机器 `npm run build:dashboard` 后复制 `ui/dist/` 到目标机）。
- **纪律**：**禁止提交 `ui/dist/`**（`.gitignore` 已强制；CI `ui-build` job 会断言其未被跟踪）。改了前端源码必须重建产物（本地开发）或依赖安装期/镜像构建（部署）。
- **运行期行为**：启动三态判定并告警——`built`（正常）/`missing`（**回退旧版 UI** + 告警 + `/health` 上报）/`stale`（源码 mtime 晚于产物：**仍投递现有产物**并发过期告警，不回退）。**产物在插件加载时读入内存**：重建后需重启服务才生效（三态与 `/health` 亦反映启动时刻）。

## 3. 跨平台约束（重点，必读）

**这个服务不一定运行在运行 VRChat 的那台电脑上。** 它可能跑在：

- Windows / macOS / Linux 桌面机（VRChat 在另一台机器上，甚至本机根本没装 VRChat）
- NAS（群晖、威联通等，常见 ARM 架构、精简系统）
- 云服务器 / VPS（headless：无显示器、无桌面、无交互）
- Docker 容器（Alpine 等精简发行版）

开发时必须遵守以下约束：

### 3.1 无 GUI / 无本地客户端依赖

- 服务是纯 Node.js 命令行进程，必须 headless 可运行。
- 禁止引入需要图形界面、桌面环境、或**硬性要求** VRChat 客户端装在本机的依赖——服务在无客户端的机器（NAS / 服务器 / 容器）上功能不得缺失。
- 允许**探测式本机增强**：运行时探测本机是否具备增强条件（如 Windows 命名管道 `\\.\pipe\VRChatURLLaunchPipe`），探测到才启用增强路径，探测失败**静默回退**到跨平台 API 路径，调用方无感知。
- 增强路径必须满足：
  - 平台门控（如 `process.platform === 'win32'`），非目标平台直接禁用；
  - 封装为 `core/` 下独立模块，与跨平台路径共用同一入口；
  - 不读取 VRChat 客户端安装目录、不依赖 GUI / 桌面环境；
  - 不引入个人环境硬编码（本机路径、个人代理等，见 §2 第 2 条）；
  - 探测与发送逻辑带超时保护，失败快速回退，不影响服务本身。
- 所有数据来自 VRChat API（REST + WebSocket），不读取 VRChat 客户端安装目录。`scripts/migrate-vrcx0.mjs` 只是可选的 VRCX-0 历史数据迁移工具，不是运行时依赖。

### 3.2 不假设操作系统

- 路径拼接必须用 `path.join()`，禁止手写 `/` 或 `\`。
- 禁止 spawn 依赖平台的外壳命令（cmd / PowerShell / bash 专属命令）；确需外部进程时，说明跨平台方案。
- 注意文件路径大小写敏感（Linux）与不敏感（Windows/macOS 默认）的差异、权限模型差异。

### 3.3 原生依赖要谨慎

- `better-sqlite3` 是原生模块，依赖各平台的预编译二进制（需匹配 Node ABI）。
- 新增依赖优先选纯 JS 实现；确需原生模块时，必须在 PR 中说明官方 prebuilt 对各目标平台（含 ARM NAS、Alpine Linux）的覆盖情况。
- 不要假设目标机器有编译工具链（node-gyp 失败是 NAS 上的常见坑）。

### 3.4 运行参数环境变量化

- 端口、绑定地址、数据目录、Node 路径等运行参数应可通过环境变量覆盖。
- 现状：端口（`start-monitor.js` 中硬编码 8799）与绑定地址（127.0.0.1）是已知限制，改造方向是环境变量可配置；已有 `VRC_MONITOR_DIR` / `VRC_MONITOR_NODE` 支持。**新增参数直接做成环境变量可配置，不要新增硬编码。**
- X 博主抓取相关（`core/fetch-x-worlds.js`，三通道降级）：
  - `VRC_MONITOR_X_SEARCH_QUERY_ID`：X SearchTimeline GraphQL 的 queryId（默认 `hyPfJYJ_XAtDYoslQc-Rgg`）。X 会不定期轮换 queryId 导致 SearchTimeline 兜底失效，更新方法：从 x.com 访问页面的 JS bundle，或社区维护文档（如 github.com/fa0311/TwitterInternalAPIDocument 的 `docs/json/API.json`，搜 `SearchTimeline` 的 `queryId`）查询最新值后覆盖，无需改代码。
  - `VRC_MONITOR_X_MIN_TWEETS`：Nitter RSS 返回推文数低于该值时，尝试用 X SearchTimeline 补充并合并去重（默认 0 = 仅当 Nitter 完全失败才降级；设 >0 让高频博主「Nitter 只回 ~20 条覆盖不全」时也触发补充，缓解漏抓）。
  - `VRC_MONITOR_X_PLAYWRIGHT`：Playwright 浏览器抓取开关。默认开启（`1`/`true`/空），设为 `0` 时禁用浏览器通道，直接走 Nitter RSS → SearchTimeline 链。
  - `VRC_MONITOR_X_PLAYWRIGHT_INSTANCES`：浏览器抓取入口实例列表，逗号分隔（默认 `https://nitter.tiekoetter.com`）。可配置多个 Nitter 实例作为回退。
  - `VRC_MONITOR_X_PLAYWRIGHT_CHANNEL`：Playwright 浏览器通道（默认 `auto`——依次尝试 `msedge` → `chrome` → `chromium`，全部不可用则浏览器通道失败并降级）。可选值 `auto`、`msedge`、`chrome`、`chromium`；需已安装对应浏览器且 Playwright 已 `npx playwright install`。
  - `VRC_MONITOR_X_PLAYWRIGHT_TIMEOUT_MS`：浏览器 goto / waitForSelector 超时（默认 45000 ms）。
  - `VRC_MONITOR_X_RESOLVE_TCO`：t.co 短链解包开关。默认开启（`1`/`true`/空），设 `0` 时关闭。推文里的世界链接常被 X 压缩成 `https://t.co/XXXX` 短链（探跡家もっけい、fox_yata9 等博主的世界推荐全在短链里），t.co 现在返回 **200 HTML + `<meta refresh>`**（非 HTTP 302），抓 body 解析 `URL=` 才能拿到真实 `wrld_` 链接。解包在 `fetchCreatorTweets` 统一入口对三个通道（浏览器/Nitter/SearchTimeline）批量执行（并发 3、单链接超时 8s、整体 30s），失败静默、不影响主流程。
  - **浏览器抓取现在作为 `x_scan_creators` / `x_world_digest` 的默认主通道**（Nitter RSS / SearchTimeline 2026 已失效，保留作降级）。
  - **注意**：Anubis 会拦截无头浏览器，浏览器抓取必须有头（`headless:false`，默认离屏+最小化，窗口置于 `-2400,-2400`）；服务跑在无头 Linux 服务器 / 容器时需要 `xvfb-run` 等提供虚拟显示（该路径待验证）。

### 3.5 网络环境差异

- 服务依赖外网出口：`api.vrchat.cloud`（REST + WebSocket）、邮箱 IMAP 服务器（OTP 自动登录）。
- 通过 `HTTPS_PROXY` / `HTTP_PROXY` 环境变量支持代理。
- **禁止在代码中硬编码代理地址。** WebSocket 代理回退地址已支持 `VRC_MONITOR_WS_PROXY` 环境变量覆盖（默认仍为 `http://127.0.0.1:7892`，兼容旧部署），新代码不要再新增任何硬编码代理。
- 弱网环境：断线重连（`core/ws-manager.js`）、限流（`core/rate-limiter.js`）、认证冷却（401 冷却 5min）等机制是基本要求，新增网络逻辑要保持同样健壮。

### 3.6 时区

- 事件时间戳的存储与展示要明确时区语义：推荐数据库存 UTC，展示层再转本地时区。
- 禁止假设运行机器与「看数据的人」在同一个时区——监控服务很可能跑在服务器上，用户在另一台机器上看报表。

### 3.7 数据可迁移

- 数据库文件应可整体拷贝 / 备份迁移（已有 `core/backup.js` 自动备份机制）。
- 禁止在代码中写死数据库绝对路径，应相对服务目录或由环境变量指定。

### 3.8 容器化 / 部署场景

服务可能被部署进 Docker、K8s 或 NAS 套件里，遵守以下约定：

- **无状态 + 数据卷挂载**：数据库（`data/vrc-monitor.sqlite3`）和 `credentials.json` 应通过挂载卷 / 环境变量提供，容器本身可随时重建。禁止把数据写死在镜像内。
- **日志默认写 stdout**：容器 / 进程管理器只采集 stdout，服务必须始终保留 stdout 输出（Hermes 插件 / Docker / systemd 采集都靠它）。如需文件日志（本地排障 / 历史回溯），走 `core/logger.js` 的可选文件输出——它默认同时写 stdout 与 `VRC_MONITOR_LOGGER_DIR` 下的文件，且 stdout 永远保留（`VRC_MONITOR_LOGGER_CONSOLE=0` 可仅关 console，但一般不建议）。不得用独立的「写日志文件」模块绕过 logger。
- **信号处理**：不假设有 systemd / 服务管理器兜底。进程要优雅处理 `SIGTERM` / `SIGINT`（关闭 WebSocket、正常收尾 SQLite 事务），让容器编排能安全停止。
- **端口与绑定**：当前绑定 `127.0.0.1:8799` 意味着外部（宿主机 / 其他容器）无法直连；需要对外提供服务时，绑定地址要可配置，且暴露到公网前必须有鉴权（本服务目前无鉴权，默认只允许本机访问是有意为之）。
- **基础镜像**：better-sqlite3 的原生二进制在 glibc 发行版（如 `node:slim`）上最稳；Alpine（musl）需要确认 prebuilt 可用，或改用 glibc 镜像，别默认 Alpine。
- **时区**：容器默认 UTC，正好呼应 3.6——代码不要假设「本地时区 = 用户时区」。

### 3.9 资源占用约束（低配设备）

可能跑在 1~2GB 内存的 NAS 或便宜 VPS 上，遵守以下约定：

- **数据源是 push（WebSocket），不是 pull**：事件流实时推送，不要新增「每 N 秒全量轮询好友状态」之类的兜底逻辑（`scripts/migrate-vrcx0.mjs` / `scripts/analyze-db.mjs` 是一次性工具，不算）。
- **REST 调用走限流**：所有 VRChat API 请求必须经过 `core/rate-limiter.js` 的节奏，新增的「状态查询」类功能同样受限流约束。
- **避免定时任务重叠**：定时任务（备份、周报、重连）要防止上次没跑完又触发下一次（加锁或错峰）。
- **内存敏感**：不要在内存里长期缓存全量事件（当前设计是 SQLite 落盘 + 按需查询），新增聚合逻辑优先用 SQL 而非把数据全捞进内存。

## 4. 数据与隐私边界

- 本工具只处理**自己账号**在 VRChat 授权范围内能看到的**好友**数据。
- 禁止批量抓取非好友用户数据、规避限流做数据挖掘、或用于骚扰、人肉等用途。
- 采集的数据仅用于个人监控与分析，代码不得把数据上传到任何第三方服务。
- 不得在公开代码 / 文档 / 示例中夹带任何真实用户（作者本人除外）的隐私信息。

## 5. 代码规范

- **语言**：JavaScript，ESM（`package.json` 中 `"type": "module"`）。
- **Node 版本**：≥ 22（better-sqlite3 v12 要求 Node ≥ 20，且其 Windows 预编译二进制仅覆盖 Node 22+，为统一 CI 测试面与跨平台可装性，对齐到 ≥ 22；本地开发推荐 22.x）。`package.json` 已声明 `engines` 字段约束。
- **风格**：跟随现有代码风格（`start-monitor.js` 薄入口与 `core/` 下的模块 + `core/tools/` 下的核心工具 + `plugins/official/` 下的插件）。
- **模块划分**：`start-monitor.js` 约 360 行薄入口，新增核心逻辑放 `core/` 下独立模块（参考 `storage.js` / `ws-manager.js` / `server-context.js` / `registry.js` / `plugin-loader.js` 的拆分方式）。MCP 工具分两层：核心工具放 `core/tools/`（每个文件默认导出 `tools` 数组、自声明 def，经 `core/registry.js` 注册）；插件能力放 `plugins/official/<域>/index.js`（默认导出 `register(api)`，经 `api.registerTool` 注册）。核心工具经 `ctx` 共享上下文访问运行时状态；**插件一律走 `api.*`，不触碰 `ctx`**（见 [docs/PLUGIN-DEV.md](./docs/PLUGIN-DEV.md)）。工具分发在 `core/registry.js`，HTTP 服务在 `core/http-server.js`。
- **平台专属逻辑**：Windows 专属增强（命名管道等）一律封装进 `core/` 独立模块，运行时探测 + 静默回退（见 §3.1），禁止散落在 CLI 脚本或 MCP handler 里。
- **新功能默认做成 MCP 工具，禁止只写孤立 CLI 脚本**（2026-08-09 用户要求固化）：本项目面向 AI Agent，Agent 通过 MCP 接口（`tools/call`）与功能交互；独立脚本无法被 Agent 直接调用，等于功能不可达。开发要求：
  - 新功能的标准形态是注册 MCP 工具：核心工具在 `core/tools/<域>.js` 自声明 `tools` 数组；插件能力在 `plugins/official/<域>/index.js` 经 `register(api)` 用 `api.registerTool` 定义。两者最终统一并入 `core/registry.js` 的注册表，Agent 一条 `tools/call` 即可使用。
  - 若确需保留独立入口（如 CLI 脚本 / 定时任务），**核心逻辑必须抽到 `core/` 下的共享模块**，CLI 与 MCP handler 双复用——禁止同一逻辑在两处各写一份（2026-08-09 实操：`new-worlds-tracker.mjs` 的拉取/过滤/评分/分类逻辑抽到 `core/new-worlds.js`，CLI 降级为薄封装；2026-08-10 该 CLI 薄封装已被移除，功能仅保留 MCP 工具形态，规范得到验证）。
  - MCP handler（核心工具）**复用主服务登录态**（`ctx.serverState.authUser` + `ctx.api` 实例），不要重复实现登录 / OTP / 凭据读取；插件工具改用 `api.vrchat.fetch` 调用、经 `api.consume` 复用核心服务，同样不自行实现登录/凭据（见 [docs/PLUGIN-DEV.md](./docs/PLUGIN-DEV.md)）。只有独立 CLI 场景才自带认证。
  - 数据库读写走 `storage`（`_query` / `_run` / `db.transaction`），建表沿用 `core/init-db.sql` 幂等写法。
  - 文档同步：新增工具必须登记进 `skills/vrc-monitor-agent/SKILL.md`「MCP 工具」章节（**唯一权威工具表**，2026-08-15 决策，避免多表重复维护）；README 的 MCP 工具段与 AGENTS.md 工具列举为采样说明，新增工具后顺带核对（工具清单漂移检测用 `python3 scripts/check-doc-drift.py`）。
  - **限流不要嵌套**（2026-08-09 真实死锁事故）：handler 内部逐请求 `rateLimiter.execute` 时，RPC case 层**不要再包一层** `rateLimiter.execute`——外层执行时 `_processing=true`，内层请求永远排不上队，整个 handler 挂死（`scan_new_worlds` 首版即如此，120s 超时；修复：case 层裸调，内部已逐请求限流）。
- **错误处理**：异步路径必须有 try/catch 或 Promise 拒绝处理；WebSocket 消息处理不得因单条消息异常导致服务中断。
- **日志**：统一走 `core/logger.js`（自实现，中文 + emoji 风格），用 `getLogger('<组件名>')` 命名子 logger，不要裸 `console.*`（启动失败/凭据缺失/崩溃兜底路径除外）；**禁止引入第三方日志库**（pino/winston 等，与零依赖原则冲突）。日志变量统一 `VRC_MONITOR_LOGGER_*` 前缀（见 AGENTS.md 环境变量表）。
- **SQL**：建表 / 索引沿用 `core/init-db.sql` 的幂等写法（`IF NOT EXISTS`）；查询一律用参数占位符，禁止字符串拼接 SQL。

## 6. 测试与 CI

- **现状（含 PR-3 起）**：已接入 GitHub Actions（`.github/workflows/ci.yml`），对 Node 22 × Ubuntu/Windows 跑**无凭据冒烟**：`npm test`（`node --test "test/**/*.test.mjs"` 全量单测，2026-09-14 起纳入门禁，issue #190）、`node test/test-registry.mjs`（注册表完整性，工具数、顺序+定义+handler）、`node test/test-storage-snapshot.mjs`（storage 行为等价基线）、`node scripts/dump-tools.mjs`（权威工具清单，行数与 core/tool-order.json 动态对齐）、`node test/test-migrate-data.mjs`（issue #103 回归：无 data/ 目录启动不崩 + 迁移引导行为/warn 提示）、`node test/test-auth-guard.mjs`（#159 鉴权 fail-closed 安全网）、`node test/test-safe-mode.mjs`（安全模式门控）、`node test/test-totp.mjs`（TOTP 纯算法）、`python scripts/check-doc-drift.py --json`（文档漂移，`has_drift` 必须为 false）。**具体例数不在此处写死**（每次加测试都会静默过时，且没有门禁能挡这类漂移——以 CI 输出为准）。**CI 里一份真实 VRChat 凭据都没有**，自动化只覆盖「无凭据也能验证」的部分（模块加载、插件加载、DB 初始化、注册表完整、文档一致），涉及真实登录的验证仍需作者人工完成（可用 secrets 里的测试账号，但绝不能泄露到日志）。手动验证脚本：`test/test-apis.mjs`（REST API）、`test/test-websocket.mjs` / `test/test-ws-direct.mjs`（WebSocket）、`scripts/analyze-db.mjs`（数据库分析）。另：`scripts/ui-view-tour.mjs`（dashboard 视图巡回回归，需本机有开着 CDP 调试端口的 Chrome/Edge；未登录时 fail-fast，可用 `TOUR_SKIP_AUTH_CHECK=1` 强跑）。合并以作者实际运行为准，并参考 CI 冒烟结果。
- **Agent 义务**：涉及 API / WebSocket / 数据库的功能改动，Agent 必须在 PR 描述写明验证方式；能跑现有脚本就跑一遍（尤其 `test/test-registry.mjs` / `scripts/check-doc-drift.py`），不能跑要说明原因。Agent 提交前必须实际运行验证，不能只做静态分析就声称完成。
- **CI 里的凭据红线**：workflow 文件及其他自动化路径**严禁**出现任何真实凭据、Cookie、token、密码、IMAP 授权码（`credentials.json` 已被 gitignore 排除）。自动化测试账号如需纳入 CI，一律走 GitHub repo secrets 且绝不回显到日志。
- **测试命名与收录范围（2026-09-14 修正，issue #190）**：`package.json` 的 `npm test` 走 `node --test "test/**/*.test.mjs"`——**只有带 `.test` 段的文件会被 glob 收录**，新增单测请用 `<名>.test.mjs` 命名（`npm test` 即覆盖）；`test-*.mjs`（无 `.test` 段）属**独立套件**，`npm test` 一律不收录，只能 `node test/<名>.mjs` 手动执行；**要纳入门禁的独立套件必须在 `ci.yml` 里显式加一步**（当前 CI 显式执行：`test-registry` / `test-storage-snapshot` / `test-migrate-data` / `test-auth-guard` / `test-safe-mode` / `test-totp`）。判据：**「`npm test` 全绿」≠「全仓测试全绿」**——改动涉及鉴权（`test-auth-guard.mjs`，含 #159 fail-closed）、安全模式（`test-safe-mode.mjs`）、TOTP（`test-totp.mjs`）等独立套件覆盖的面时，必须单独跑对应套件后才可声称验证完成（#188 的审查即实测过此坑：改动打红 `test-auth-guard.mjs`，而作者侧 `npm test` 全绿）。
- **外部调用留痕规范（2026-09 新增，PR：#189 之后的「外部调用可观测性」）**：所有非 VRChat 官方的外部调用（PlanetVRC / X 抓取 / BOOTH / Google Calendar / IMAP-OTP 等）与 VRChat REST 调用都必须留痕，且**逐分支恰好一行**（禁静默降级）：
  - 失败 / 超时 / 非 2xx / 队列满 / 任务超时 → `WARN`（前缀 `[api]` 或 `[ext]`），同时写 `ops_log`（kind `api` / `ext`），文案含服务、操作、原因、耗时、必要时第几次；
  - 降级 / 兜底 / 缓存命中 / 跳过（前置条件不满足）→ `INFO`（前缀 `[ext]`），同时写 `ops_log`；
  - 成功 → `debug`（>2000ms 的慢调用自动升 `INFO`：成功但慢才是信号）；
  - 实现走**单一来源** `core/ext-log.js`（`logExtFailure` / `logExtFallback` / `logExtSuccess` / `getExtStats`）；插件禁止 `import core/`，改用 `api.extLog.failure/fallback/success`（见 PLUGIN-API §4.7）；
  - 聚合快照经 `GET /health` 的 `api` 字段暴露（`client` 调用统计 + `ext` 外部服务失败统计），明细用 `get_ops_log`（`kind=api|ext`）查；新增外部调用点若不留痕，评审按阻断项处理。
  - **限流等待用聚合、不用逐条**（issue #192）：`[limiter]` 的慢等待按「去抖窗口」聚合成一行（默认 30s 无新等待 flush；持续饱和按 5min 上限定期输出），因为串行批刷新下「每位好友一行」与积压无关；`slowWaits`/`maxQueueLen` 保持逐次即时真值，阈值不得为降噪而抬（会打红 `test/rate-limiter-logging.test.mjs` 并静默重定义 `/health` 指标语义）。
- **去标识化判据（issue #308）**：`npm test` 末尾串跑 `node scripts/check-deident.mjs`（也可单独 `npm run check:deident`）校验工作树源码文本——
  - **ID 轨（确定性，进 CI）**：`usr_` 用户标识必须是统一占位模板 `usr_01234567-0123-4123-8123-0123456789ab`，出现其它 v4 形态即失败；`wrld_` 是世界公开 ID（测试里用真实公开世界做功能性夹具），不在范围内；
  - **昵称轨（不落明文）**：token 只从 `VRC_DEIDENT_TOKENS`（逗号分隔）或 `VRC_DEIDENT_TOKENS_FILE`（每行一个，`#` 注释）读取，脚本内不内嵌；未提供时输出 `skipped`（退出码 0）并在报告中显式计数，**不输出 pass**；
  - **枚举口径**：`git ls-files` 只收**已跟踪**文件——自测变异探针必须先 `git add -f` 才会被扫到，未跟踪探针会得到「0 命中」的假绿；昵称 token 文件按设计保持未跟踪（不入库，也不会被自己扫到）；
  - **环境口径**：非 git 工作树 / 未安装 git 时 **fail-closed**——明确报错并 exit 1，不降级 `skipped`（否则正好制造判据本该防止的假绿）；只在仓库 clone 内运行。
  - **退出码**：pass / skipped = 0，fail = 1；归一化只去行尾 CR；只约束工作树（git 历史不重写），只看源码文本、不看运行期生成值。
- **插件第三方依赖**：`plugins/official/*` 中带 `package.json` 的插件（目前 emoji-notes 依赖 pinyin-pro）需先执行 `npm run install-plugins`（CI 已在 `npm ci` 后运行此步）。本地/审查环境只跑 `npm ci` 会漏装插件依赖，表现为此类插件整体加载失败、`test/test-registry.mjs` 工具数少于 `core/tool-order.json`（如 105/108）——先补装插件依赖再跑测试，勿误判为代码回归。
- **测试日志隔离（两条路径，绝不写生产日志目录）**：① `npm test`（package.json 的 test script）通过 `--import ./test/setup-log-isolation.mjs` 把 `VRC_MONITOR_LOGGER_DIR` 钉到每次运行唯一的系统临时目录——显式隔离；② 裸 `node --test`（不经 npm script）只有 `core/logger.js` `resolveDir()` 的 `NODE_TEST_CONTEXT` 单点兜底（node --test 子进程会设 `NODE_TEST_CONTEXT`，日志落到 `os.tmpdir()/vrc-monitor-test-logs`）。两条路径都不会写进生产日志目录 `<VRC_MONITOR_DIR>/logs`（曾实测 96 行 `wrld_kbtest-*` 测试夹具污染生产日志，后修复）。

## 7. AI Agent 提交前自检清单

以下清单由 AI Agent 在提交（commit / PR）前逐项自查：

- [ ] `git status` 中没有 `credentials.json` / cookie / token 等敏感文件
- [ ] 无本机路径、个人代理、个人账号信息残留
- [ ] `node start-monitor.js` 可正常启动，`/health` 返回 `authenticated: true`、`ws.status: connected`
- [ ] 至少跑一遍相关测试脚本（`test/test-apis.mjs` 等），或说明为什么不适用
- [ ] 前端改动：跑过 `npm test --prefix plugins/official/web-dashboard/ui`（UI vitest）
- [ ] 前端改动：`catch` 块里**不得**把失败写成业务结论（`= false` / `= []` / `= null` / `return []` 等 ✗）——失败时**保持旧值**，或**置错误态 + 原因 + 重试**（如 `store.loadError` 全局横幅 / `store.feedMoreError` 底部失败态 / 各页面 toast 报错）。`npm test` 里的 `test/frontend-catch-guard.test.mjs` 是**基线冻结闸门**：新增命中必须按规则修，确为合法例外（如「换了新查询清空旧结果 + 同时报错」）则登记进该测试 BASELINE 并写明理由
- [ ] 新增 / 修改的功能已在 README 或 skills 文档中登记
- [ ] 数据库变更已考虑存量库迁移
- [ ] 提交信息符合 Conventional Commits 格式
