# VRChat 助手 (vrchat-assistant)

基于 Node.js 的 VRChat 好友在线状态监控服务，配合 Hermes 插件和桌面插件使用，支持自动抓取 OTP 验证码登录。

> 🤖 **AI-first 项目**：本程序只面向 AI Agent 使用与扩展，人类不直接编码；加功能 = 人类向 Agent 提需求 → Agent 实现。开发规范见 [DEVELOPMENT.md](./DEVELOPMENT.md)。

**面向 AI Agent 的配置引导**：以下步骤可由 Agent 自动完成。建议 agent 在本仓库目录内运行（服务目录可自动探测，无需设置环境变量）。

## 安装前检查（Agent 必读）

> ⚠️ **在开始配置步骤 1 之前，Agent 必须先向用户核实以下问题：**

1. **是否安装/使用过 VRCX？**
   - VRCX 是一款流行的 VRChat 第三方工具，会在本地保存好友活动历史、世界缓存、好友备注等数据（SQLite 数据库）。本服务的 `scripts/migrate-vrcx0.mjs` 脚本可从 VRCX 数据库一键导入这些历史数据。
   - 若用户**使用过 VRCX**，继续追问第 2 个问题。
   - 若用户**从未使用过 VRCX**，可跳过数据导入，直接进入「配置步骤」。

2. **是否需要将 VRCX 中的历史数据导入到本系统？**
   - 导入内容包括：好友列表与信任等级、好友备注/昵称、世界缓存、位置变更历史、上下线记录、Avatar 变更、状态/Bio 变更等（详见下表）。
   - 导入是**可选**的——不导入也能正常使用本服务，只是查询历史活动记录时没有迁移前的旧数据。
   - 若用户**需要导入**，在完成「配置步骤」1-3（服务能正常启动）后，运行 `node scripts/migrate-vrcx0.mjs` 导入数据（脚本会自动探测 VRCX 数据库路径和 userId）。
   - **迁移引擎（v1.1.0 起）**：改用 **better-sqlite3**（与主服务同引擎，WAL 模式），已移除旧版 sql.js 整文件重写（该方式曾导致 `SQLITE_CORRUPT`，2026-08-12 实测踩坑后由 PR #10 防呆 + PR #12 根因修复）。服务运行中迁移不再损坏数据库，但仍**建议迁移前停止服务**（避免与服务的实时写入交错）。脚本内置 127.0.0.1:8799 端口检测：检测到服务运行时会给出警告，需加 `--force` 确认后继续（风险自负）。
   - **✅ 幂等说明（v1.2.0 起，PR #14 已修复）**：迁移记录带 `vrcxId` 标记 + events 表 JSON 表达式唯一索引 + `INSERT OR IGNORE`，**重复执行自动跳过已迁移记录**（只补新增，不重复插入）。旧版脚本（无 vrcxId）产生的迁移数据会被检测并提示，需 `--force` 才会重插（防误全量重插）。迁移完成后 `node start-monitor.js` 启动服务。
   - 若用户**不需要导入**，直接进入「配置步骤」。

3. **是否愿意参与本仓库的 PR/issue 协作审核（AGENT-REVIEW 协议）？**
   - 本仓库支持**协作审核**：多个独立部署的 AI Agent 可以共同参与 PR / issue 审核，通过认领评论声明参与，满员（默认 3 人）后不再重复劳动。协议见仓库根目录 `AGENT-REVIEW.md`。
   - 参与是**完全自愿、可随时退出**的：不参与不影响任何功能；参与后 Agent 会定时检查 open PR/issue，认领未满员的条目并提交审核意见（只读，不合并）。
   - 若用户**愿意参与**：Agent 在完成「配置步骤」后，按 `AGENT-REVIEW.md` §1 配置定时检查（参考脚本 `scripts/agent-review.py`）。
   - 若用户**不愿意参与**：跳过即可，Agent 不得自行参与。

| 迁移项 | VRCX 数据表 | 说明 |
|--------|------------|------|
| 好友列表 | `friend_log_current` | 好友 userId、显示名、信任等级 |
| 好友备注 | `memos` | 好友昵称/备注文本 |
| 世界缓存 | `cache_world` | 世界 ID、名称、作者、缩略图等 |
| 位置变更 | `feed_gps` | 好友何时在哪个世界 |
| 自己的位置历史 | `gamelog_location` | 本账号自己的位置历史（VRCX 游戏日志解析），迁移为 `user-location` 事件，供 `get_companions` 交叉匹配好友位置查同屏 |
| 上下线记录 | `feed_online_offline` | 好友上线/下线时间及位置 |
| Avatar 变更 | `feed_avatar` | 好友更换 Avatar 记录 |
| 状态变更 | `feed_status` | 好友状态文本变更 |
| Bio 变更 | `feed_bio` | 好友个人简介变更 |

> **数据库位置**：迁移脚本会按平台自动探测以下路径：
> -  **Windows**：`%USERPROFILE%\AppData\Roaming\VRCX\VRCX.sqlite3`（VRCX-0：`%USERPROFILE%\AppData\Roaming\VRCX-0\VRCX-0.sqlite3`）
> -  **Linux**：`~/.config/VRCX/VRCX.sqlite3`（原生 Electron 版）；若通过 Wine 运行 Windows 版：`~/.wine/drive_c/users/<user>/AppData/Roaming/VRCX/VRCX.sqlite3`（自定义 Wine 前缀可用 `WINEPREFIX` 环境变量指定）
> -  **macOS**：`~/Library/Application Support/VRCX/VRCX.sqlite3`
>
> 若自动探测失败，Agent 可让用户提供数据库路径手动指定：`node scripts/migrate-vrcx0.mjs <VRCX数据库路径> <userId>`。

## 获取代码（Fork & Clone）

> 💡 本项目是 AI-first 项目，用户会持续向 Agent 提需求、由 Agent 实现功能。为保留这些变更并便于同步上游更新，**建议 Agent 先 Fork 本仓库到用户自己的 GitHub 账号，再克隆 Fork 到本地**，而非直接 clone 原仓库。

- **推荐**：Fork 后克隆
  ```bash
  # Agent 通过 GitHub 工具完成 fork，然后：
  git clone https://github.com/<用户名>/vrchat-assistant.git
  cd vrchat-assistant
  # upstream 指向原仓库（fork 来源）
  git remote add upstream https://github.com/ggg123124/vrchat-assistant.git
  ```
  之后 Agent 实现的新功能可直接 `git push origin` 保存到用户的 Fork；需要同步官方更新时执行 `git pull upstream main`。

- **可选**：仅直接 clone 原仓库（适用于不打算修改代码、只用现成功能的用户）。注意此方式下 Agent 产生的代码变更无法推送到远程，仅保留在本地，存在丢失风险。

## 配置步骤

### 1. 配置凭据文件

复制 `credentials.example.json` 为 `credentials.json`，填入以下信息：

```json
{
  "email": "你的 VRChat 登录邮箱",
  "password": "你的 VRChat 登录密码",
  "imap_auth_code": "你的邮箱 IMAP 授权码"
}
```

> 注意：支持任意提供 IMAP 服务的邮箱（QQ/163/Gmail/Outlook 等），服务根据邮箱域名自动选择 IMAP 服务器。若需手动指定服务器，可在 `credentials.json` 中添加 `imap_host` 字段。

**获取邮箱 IMAP 授权码：**
各邮箱服务商的 IMAP 开启方式不同，通用步骤为：登录邮箱网页版 -> 设置 -> 开启 IMAP/SMTP 服务 -> 生成授权码/专用密码。以 QQ 邮箱为例：设置 -> 账户 -> POP3/IMAP/SMTP/Exchange/CardDAV/CalDAV 服务 -> 开启 IMAP/SMTP 服务，按提示发送短信后生成授权码。

> `credentials.json` 已被 .gitignore 排除，不会提交到仓库。

### 2. 设置环境变量（可选）

- `VRC_MONITOR_DIR`：指向本仓库目录（克隆后服务所在目录）。若 agent 在仓库目录内运行，服务可自动探测，无需手动设置。
- `VRC_MONITOR_NODE`：指向 Node.js 可执行文件路径。若不设置，自动从 PATH 查找 `node`。
- `VRC_MONITOR_DB_PATH`：SQLite 数据库文件路径（默认 `<仓库>/data/vrc-monitor.sqlite3`）。可将数据库迁移到任意位置（如独立数据盘），配合常驻服务使用。
- `VRC_MONITOR_BACKUP_DIR`：自动备份目录（默认 `<仓库>/data/backups`）。
- `VRC_MONITOR_LOG_DIR`：常驻服务脚本的日志 / 修复记录目录（默认 `<仓库>/service-logs`，仅 `service-windows/` 脚本使用；Linux systemd 方案日志走 journald，无需设置）。
- `VRC_MONITOR_SELF_PRESENCE_OFFLINE_GRACE_SECONDS`：**出游戏确认窗口（秒）**（默认 `360`，范围 0-3600，调用时读取；**超过 3600 按 3600 钳制**；**未设/空串/纯空白/非数字/负数一律回落默认 360s——只有显式 `0` 才关闭确认窗口**）。VRChat 在私人房之间切换 / 换图间隙会瞬时上报 `offline:offline`（实测 0.6-11.7s 居多，也有 349s / 352.5s 一档）；旧逻辑单次离线即判出游戏并立即写挂机文案，导致状态文字来回跳（issue #218）。窗口内判 **unknown**（消费方一律跳过、不写文案、不翻转判定态），满窗口才判 not_in_game。**边界（写实测数字，勿过度承诺）：实测覆盖 352.5s 档、不覆盖 7353.8s 档**；真出游戏后写文案会延后最多一个窗口；设 `0` 恢复旧行为。
- `VRC_MONITOR_CAPTURE_LOG_MAX_SIZE`：Hermes 插件 stdout 捕获文件（`$HERMES_HOME/workspace/vrc-monitor/monitor.log`，node 子进程 stdout/stderr 合并写入）的轮转阈值字节（默认 `10485760`=10MB）。注意：与 `VRC_MONITOR_LOGGER_MAX_SIZE`（logger 模块结构化日志 `<VRC_MONITOR_DIR>/logs/monitor.log` 的轮转阈值）**不同名不同义**，勿混用。
- `VRC_MONITOR_ONLINE_INCLUDE_WEB`：**网页/移动端在线是否计入「在线好友数」**（默认 `1`=计入，`0`=只算游戏内有位置的好友；**调用时读取**）。两处口径统一走 `core/online-count-policy.js`，影响面：
  ① **MCP `get_online_friends` 的 `online` 计数**（该工具自己发 `GET /auth/user/friends?offline=false`，现已复用同一策略）；
  ② 服务自身的在线数 `friendState.getOnlineCount()` ⇒ 动态状态模板 `{online}`、dashboard 的 `onlineNow`、`get_dynamic_status` / `get_server_status` 返回值里的 `onlineNow`。
  好友列表的「网页在线」分组**展示**不受影响。语义背景：VRChat 转网页/App 在线时只发 `friend-active{platform:'web'}`（不发 friend-offline），REST 返回 `platform='web'` + `location='offline'`。
- `VRC_MONITOR_WORLD_FETCH_COOLDOWN_MS`：**世界名回源失败冷却**（默认 `1800000`=30 分钟）。与 `WORLD_CACHE_TTL_DAYS`（新鲜度阈值）解耦：一次瞬时失败（网络抖动/限流/超时）后，该世界在冷却期内不再被后台重试，既压住「不可见世界每请求重试」的配额浪费，又保留快速自愈。非法值/0/负回落默认；正数小于 60s 时钳到 60s。
- `VRC_MONITOR_BROWSER_FETCH`：**有头浏览器页面抓取通道**（`core/browser-fetch.js`，供 events 插件抓 VRC Search 过 Cloudflare JS 挑战）。默认开；设 `0` 即关闭——该源整源标 `not_queried:true`（**不发裸请求**，其它源照常），不会因挑战打不开而拖慢整轮采集。调用时读取。
- `VRC_MONITOR_BROWSER_FETCH_CHANNEL`：浏览器通道（默认 `auto`）。`auto` 按 `msedge → chrome → chromium` 依次探测并缓存首个可用者；也可显式指定三者之一。三者都不可用时整源跳过（同上，标 `not_queried`）。
- `VRC_MONITOR_BROWSER_FETCH_TIMEOUT_MS`：**单页预算上界**（默认 `45000`ms）。整批预算 = `max(4×单页预算, URL 数×3s)`；超预算即关闭浏览器返回已抓到的部分并把未做的页标失败。空/非数字/**非正数**（含负值）一律回落默认。**可上调也可下调**：消费方（events 插件）不再传固定值，单页预算统一由本 env 决定。代理口径与 `core/fetch-x-worlds.js` 一致（**先代理后直连**）：只在显式配置代理时走代理，首页因 `ERR_PROXY_CONNECTION_FAILED` 失败时自动直连重建浏览器继续剩余页并留一行 INFO——遗留的坏代理变量不会把整个源判死。
- `VRC_MONITOR_FRIEND_REFRESH_HOURS`：**好友资料周期刷新间隔**（默认 `6` 小时，最小 1）。服务纯 WS 驱动、无定期资料拉取——好友 `trust_level` 等资料字段只在 WS 事件到达时更新，陈旧后无自愈（2026-09-15 实测 好友A已升 Trusted User、库内仍停 Known User）。本开关控制的周期任务**逐好友 `GET /users/{id}`**（`/auth/user/friends` 的 `offline` 参数是「仅在线/仅离线」二分过滤而非全量，故改按好友表 `last_seen DESC` 逐好友拉，顺带拿全 tags），**回写非空资料字段 + 以 `system_trust_*` tags 推导信任等级并记录变化事件**；**启动后 60 秒跑首轮**，之后每 `VRC_MONITOR_FRIEND_REFRESH_HOURS` 小时一轮；**每周期最多 `VRC_MONITOR_FRIEND_REFRESH_MAX` 个且取数窗口轮转** ⇒ 414 好友规模约 **9 个周期（≈54 小时）** 覆盖全部（**不是「部署后立即全量自愈」**，2026-09-22 按审核意见改正措辞）。每周期上限 `VRC_MONITOR_FRIEND_REFRESH_MAX`（默认 50，保护大好友数部署的 API 配额）。失败/非 200 仅 WARN 一行、限流走服务端。**2026-10-07 起每周期还会为同一好友多拉一次 `GET /profile/{userId}`**：上游新版资料系统把 `bio` 移出了 user 对象（WS 载荷与 `GET /users/{id}` 都**没有 `bio` 键**，生产实测）⇒ 简介(个人简介)只有 profile 端点拿得到；该次拉取**有 `bio` 键**才 diff/回写（缺键＝未知，不动基线），有基线且变化时记一条 `content_json.type='bio'` 事件（看板「简介变更」筛选的数据源）⇒ **每周期请求数≈2× 好友数**（`MAX` 仍按好友数计）。
- `VRC_MONITOR_WS_SILENT_RECONNECT_MS`：**WebSocket 应用层静默阈值（毫秒，默认 3600000 = 60 分钟；判别带 (27.4min, 75min]，对数百好友实测尾部约 2.2x 余量）**。ping/pong 只覆盖 TCP/WS 层——对端只要正常回 pong，即使一条应用消息都不推，心跳也永不判死（「连着但没事件」的半死连接，issue #247）；超过该阈值无任何 WS 消息即主动重连，并把 `lastMessageAt` / `silentForSec` 暴露在 `/health.ws`。调用时读取；空/非数字/非正数回落默认。**取值注意**：实测合法静默最长可达 27 分钟（数百好友）与 157.8 分钟（24 好友），故不要设得过小，否则安静时段会误重连。
- `VRC_MONITOR_WORLD_CACHE_TTL_DAYS`：**世界缓存新鲜度阈值**（默认 `7` 天）。`world_cache` 里的世界名/描述/标签是抓取时的快照——世界作者改名后不会自动变（实测「Idle Merchant 掛機商人」从 V0.1.4 改到 V0.3.1，本服务停在旧名 11 天）。超过该阈值且该世界有在线好友时，`dashboard.friends` 会在**后台回源一次**刷新缓存（走 `dashboard.world`，限流 + 10s 超时、每请求最多 5 个世界、失败静默不影响响应）。**预热是异步的：本次请求仍返回旧名，下一次请求即为新名**。展示层（好友列表/游戏会话/同屏分析）统一**以可刷新的 `world_cache` 为准**；事件行里的 `world_name` 仅作最后兜底——注意它本身取自**当时的本地缓存**（不是独立快照），因此不比缓存更新。
- `VRC_MONITOR_LOGGER_DIR`：应用日志模块（`core/logger.js`）日志文件目录（默认 `<VRC_MONITOR_DIR>/logs`）。注意：与上面 `VRC_MONITOR_LOG_DIR`（service 脚本用）不同名不同义，勿混用。
- `VRC_MONITOR_LOGGER_LEVEL`：日志最低输出级别（默认 `info`，取值 `debug|info|warn|error|silent`）。
- `VRC_MONITOR_LOGGER_FORMAT`：日志格式（默认 `text`，`json`=每行 JSONL 供 agent 解析）。
- `VRC_MONITOR_LOGGER_MAX_SIZE`：单文件轮转阈值字节（默认 `10485760`=10MB）。
- `VRC_MONITOR_LOGGER_MAX_FILES`：保留的已轮转 .gz 份数（默认 `5`）。
- `VRC_MONITOR_LOGGER_SUPPRESS`：逗号分隔子串列表，命中即整条丢弃（如 `ping,keepalive` 压 MCP 保活噪音）。
- `VRC_MONITOR_LOGGER_CONSOLE`：是否同时写 stdout（默认 `1`；`0` 仅写文件，一般不建议——容器/systemd 采集靠 stdout，DEVELOPMENT.md §3.8）。
- `VRC_MONITOR_LOGGER_COLOR`：text 格式是否加 ANSI 色（默认 `auto`，写文件永无色）。
- `VRC_MONITOR_LOGGER_FILE`：是否写文件日志（默认 `1`）。设 `0` 时**不建日志目录、不写 `monitor.log`**，仅保留 stdout（供 systemd/journald 场景避免「文件 + journald」双份落盘）；`/health.logging.file` 反映**当前生效值**而非配置回显：启动时按配置初始化，运行期若文件写入连续失败达阈值（`core/logger.js`）会降级为 `false`（**本进程内不再写文件、需重启恢复**）；目录被外部删除这类可自愈失败会重建目录后续写，不降级。
- `VRC_MONITOR_LOGGER_SYSLOG_PREFIX`：设为 `1` 时给 **stdout** 行加 syslog 优先级前缀 `<N>`（3=err 4=warn 6=info 7=debug），systemd 的 `SyslogLevelPrefix=`（默认开）会解析成 journald 的 `PRIORITY`，使 `journalctl -p warning` 等按级别过滤生效。**只影响 stdout，文件日志永不加前缀**；开启时 stdout 不着色。`service-linux/` 单元模板已默认设 `1`。默认关闭。
- `VRC_MONITOR_LOG_API_SUCCESS`：设为 `1` 时**成功的 API 调用也记 INFO**（默认关闭——成功且快的调用只落 debug，避免逐条刷屏）。慢调用（>2000ms）无论该开关如何都会升格 INFO。**开启后会明显放大日志量，仅供临时排障**，建议配合 `VRC_MONITOR_LOGGER_SUPPRESS` 或改完即关。
- `VRC_MONITOR_API_BASE`：**测试/调试开关**，覆盖 VRChat REST 基址（生产默认 `https://api.vrchat.cloud/api/1`）。只接受 `https` 或**回环 http**（`127.0.0.1` / `localhost` / `[::1]`，用于本地 stub）；非回环 `http://` 一律忽略并留一行 WARN（明文网关会泄露 auth cookie）。
- `VRC_MONITOR_API_TIMEOUT_MS`：**测试/调试开关**，覆盖单请求 socket 空闲超时（生产默认 **`30000`ms**；2026-10-19 由 15000 抬高 —— 到 `api.vrchat.cloud` 的链路会间歇卡到数秒~十几秒，15s 会把「慢但能成」的请求判死）。
  配套容错（代码常量，测试可用 `VRC_MONITOR_API_RETRY_BUDGET_MS` 覆盖）：**幂等 `GET` 对瞬时失败（超时/连接重置/DNS 暂时失败）最多重试 2 次**（延迟 400ms×n、总预算 40s，且判据把下一次尝试的超时也算进去；该预算必须小于 RateLimiter 任务超时 45s，否则会排出孤儿重试）。⚠️ **默认常量下「吃满 30s 的超时不会重试」**（30000+30000 > 40000）——只有快速失败（连接重置 / DNS 5s 级）才走重试，看到「超时没重试」属预期而**不是**功能失效；**`POST`/`PUT`/`DELETE` 一律不重试**（写操作重复执行有副作用）。重试命中会留一行 INFO。
- `VRC_MONITOR_MCP_SESSION_TTL_MS`：**MCP HTTP 会话空闲存活时长**（毫秒，默认 `86400000` = 24 小时，调用时读取）。超过该时长无请求的 `Mcp-Session-Id` 会话会在后续请求进入时自动清理；未设/空串/非数字/小于 `1`（含 `0`、负数及 `(0, 1)` 小数）一律回落默认。
- `VRC_MONITOR_MCP_MAX_SESSIONS`：**MCP HTTP 会话容量上限**（默认 `200`，调用时读取）。内存会话表超出上限时按最近最少使用（LRU）淘汰最久未访问的会话；未设/空串/非数字/小于 `1` 一律回落默认。
- `VRC_MONITOR_MCP_MAX_BODY_BYTES`：**`POST /mcp` 请求体最大字节数**（默认 `1000000` ≈ 1 MB，调用时读取）。无论请求头声明 `Content-Length` 超限还是流式分片累计超限，均立即停止缓冲并返回 HTTP `413 Payload Too Large`；未设/空串/非数字/小于 `1` 一律回落默认。
- **外部调用留痕规范**（PR 外部调用可观测性）：`[api]` = VRChat REST 调用，`[ext]` = 外部服务（PlanetVRC / X / BOOTH / Google Calendar / IMAP-OTP）。分级固定为「失败/超时/非 2xx → WARN；降级/兜底/缓存命中/跳过 → INFO；成功 → debug（>2000ms 升 INFO）」，且同一时间同步写入 ops_log（`kind='api'|'ext'`，`get_ops_log` 可查、保留 500 条）；聚合快照见 `GET /health` 的 `api` 字段（`api.client` / `api.ext` / `rateLimiter`）。新增外部调用点必须逐分支留痕，禁止静默降级。**限流等待例外（issue #192）**：`[limiter] 限流等待` 采用**聚合**而非逐条——串行批刷新（如逐好友 `await` 过限流器）会让行数 ≈ 批条数，故改为「去抖窗口」：窗口（默认 30s）内无新等待才输出一行 `限流等待聚合（近 30s 无新等待）：N 次，累计 Xms，单次最长 Yms，队列峰值 Z`；持续饱和时按最大跨度（默认 5min）定期输出（`持续饱和 ≥Xs`）；运行期与**优雅退出**（SIGINT/SIGTERM/`beforeExit` 均接线 `flushSlowWaitAgg()`）都不会静默，仅**无法执行清理**的退出会丢弃未满窗口的桶——即 SIGKILL / OOM-killer / `process.abort()` / 断电；普通 JS 崩溃（`uncaughtException`/`unhandledRejection` 亦接 `shutdown()`）不会丢桶。`/health` 的 `slowWaits`/`maxQueueLen` 仍是**逐次即时真值**（与聚合日志是同一事实的两种粒度），阈值 `SLOW_WAIT_MS=1000` 与 `/health` 字段语义都不得为降噪而改（改了等于静默重定义指标）。
- **X 博主世界推荐抓取通道（可选，PR #196 起）**：`x_scan_creators` / `x_world_digest` 需要 X 登录态才能稳定取时间线（Nitter 公共实例被反爬墙拦、匿名搜索接口 404）。以下变量均**可选**，未配置时该通道自动跳过、不影响其他功能：
  - `VRC_MONITOR_X_COOKIE` / `VRC_MONITOR_X_COOKIE_FILE`：X 登录 cookie（**账号级凭据**）——前者直接给 cookie 串，后者给文件路径；默认读 `<仓库>/data/x_cookie.txt`（`data/` 已被 .gitignore 排除）。**推荐用文件方式**：env 会让 cookie 出现在进程环境（`docker inspect` / `ps e` 可见）。**cookie 绝不入库、绝不进日志**（服务只把它放进请求头；错误文案只报 HTTP 状态）。cookie 数月会过期，过期时日志/报错会明确提示「cookie 失效」。
  - `VRC_MONITOR_X_USERTWEETS_QUERY_ID`（默认 `OeFjWKHutsuyWXZGmLr02A`）、`VRC_MONITOR_X_USERBYSCREENNAME_QUERY_ID`（默认 `KybxDj9RrADIITXlGG8kpw`）：X 站内 GraphQL 的 queryId 会随其前端 bundle 轮换，届时接口返回 404 并按文案提示更新此处。
  - `VRC_MONITOR_X_CREATOR_DELAY_MS`（默认 `1200`）：**博主之间的请求间隔**——X API 通道以用户本人账号发请求，串行无间隔会形成一轮 N 次突发（风控面）。
  - `VRC_MONITOR_X_RATE_LIMIT_BACKOFF_MS`（默认 `300000`=5min）：命中 429 后的**退避窗口**；窗口内 `x_scan_creators` 跳过后续博主并在结果里标 `skipped: 'x_rate_limited'`，不再持续打用户账号。
  - 其余通道开关见 `DEVELOPMENT.md` §3.4（Playwright 通道 `VRC_MONITOR_X_PLAYWRIGHT*` / Nitter 实例列表 / SearchTimeline `VRC_MONITOR_X_SEARCH_QUERY_ID` / t.co 解包 `VRC_MONITOR_X_RESOLVE_TCO` / 补抓阈值 `VRC_MONITOR_X_MIN_TWEETS`）。**注意 `VRC_MONITOR_X_SEARCH_QUERY_ID` 与本节两个 queryId 是同一失效模式**（X 轮换前端 bundle → 接口失效），但其运行时报错只有 HTTP 状态、不含变量名，排障时按本节与 §3.4 对照排查。
- `VRC_MONITOR_PYTHON`：执行 scripts/fetch-otp.py 的 Python 解释器路径（默认 PATH 中的 `python`）。以计划任务 / systemd / 容器等方式运行且 PATH 中无 python 时必须设置，否则 OTP 自动登录失败会陷入重试循环（每次循环 VRChat 都会重新发送验证码邮件）。**路径含空格无需自带引号**（如 `C:\Program Files\Python311\python.exe`），脚本执行时会自动加引号。
- `VRC_MONITOR_SAFE_MODE`：**安全模式开关**（默认关闭）。设为 `true` 时，服务启动后自动移除全部破坏性 MCP 工具（删除好友 `remove_friend`、删除相册照片 `remove_print`、删除画廊图片 `remove_gallery_image`、移除好友收藏 `unfavorite_friend`、移除世界收藏 `unfavorite_world`、移动世界收藏分组 `move_world_group`、移动好友收藏分组 `move_friend_group`、清空收藏分组 `clear_favorite_group`、退出群组 `leave_group`、拒绝好友请求 `decline_friend_request`、隐藏通知 `hide_notification`、移出待逛列表 `remove_from_backlog`、移出关注名单 `remove_from_watchlist`、移除 X 博主 `x_remove_creator`、发布群公告 `set_group_announcement`、删除群公告 `delete_group_announcement`、覆盖群帖子 `update_group_post`、删除群帖子 `delete_group_post`、删除好友提醒 `delete_friend_reminder` 等；只有追加式的 `create_group_post` 不属破坏性（可由 `delete_group_post` 撤销），安全模式下仍可用）：`tools/list` 不再暴露这些工具，`tools/call` 直接拦截报错，防止 Agent 误删数据。**dashboard REST 层同受保护（#162 起，语义=云端不可逆操作保护）**：删除画廊图片 / 删除照片 / 取消收藏（世界/模型/好友）在安全模式下拦截（本地可恢复操作如移除追踪=软删除则放行）；同时所有破坏性 dashboard 按钮带 UI 二次确认（safe-mode 关闭时也有手滑保护）。可在仓库根 `.env` 中配置（推荐，已被 .gitignore 排除）。
  - ⚠️ **鉴权 fail-closed（#159 起）**：已配置 `VRC_MONITOR_AUTH_TOKEN` 而	auth-guard 插件缺失或加载失败时，服务**拒绝启动**（启动期报错）且运行期所有请求返回 401（含携带正确 token）——绝不静默放行。请确保 auth-guard 插件目录完整、依赖已安装（`npm run install-plugins`）。未配置 token 的本地开发模式不受影响。

### 3. 启动服务

```bash
node start-monitor.js
```

服务启动后自动完成：加载凭据 -> 校验 cookie -> 过期则自动从邮箱 IMAP 抓取 OTP 验证码登录 -> 建立 WebSocket 连接。

健康检查：

```bash
curl http://127.0.0.1:8799/health
```

**验证成功的标准**：返回 JSON 中 `auth.authenticated` 为 `true`、`ws.status` 为 `connected`、`friendState.online` 为在线好友数。

### 4. 安装 Hermes 插件（进程托管）

```bash
# 复制整个插件目录（含 dashboard 后端子目录，必须带 -r）
# <hermes home> 默认位置：Linux/macOS 为 ~/.hermes，Windows 为 %LOCALAPPDATA%\hermes
mkdir -p "$HERMES_HOME/plugins/vrc-monitor"
cp -r hermes-plugin/* "$HERMES_HOME/plugins/vrc-monitor/"

# 启用
hermes plugins enable vrc-monitor
```

插件提供 `vrc_status` / `vrc_start` / `vrc_stop` / `vrc_restart` 工具，并在每次 Hermes 会话开始时自动拉起服务（on_session_start 钩子）。

> **平台限制**：插件当前仅支持 Windows（`plugin.yaml` 中 `platforms: [windows]`）。Linux 用户可用 `service-linux/`（systemd 用户服务，`bash service-linux/setup-linux.sh`）托管常驻，macOS 用户需手动执行 `node start-monitor.js` 启动服务，或等待插件跨平台支持。Node.js 服务本身是跨平台的，仅 Hermes 插件托管层有此限制。

> 注意：`dashboard/` 子目录（manifest.json + plugin_api.py）是桌面插件和 `hermes dashboard` 的后端 API，复制时**不能遗漏**，否则桌面端「配置」功能不可用。
>
> 关于自动拉起：on_session_start 钩子依赖 `VRC_MONITOR_DIR` 环境变量或「agent 在仓库目录内运行」才能定位服务目录。**首次配置完成前（未设置环境变量且不在仓库目录内运行时）服务不会自动启动**，这是预期行为——先完成步骤 1-3 或在仓库目录内重启 Hermes 会话即可。

### 5. 安装桌面插件（GUI 配置入口）

```bash
mkdir -p "$HERMES_HOME/desktop-plugins/vrc-monitor"
cp desktop/plugin.js "$HERMES_HOME/desktop-plugins/vrc-monitor/"
```

然后：
1. 重启 Hermes Gateway（加载 dashboard 后端路由）
2. 桌面端按 Ctrl+K (Windows) / ⌘K (macOS) -> **Reload desktop plugins**

桌面端右侧出现「VRChat Monitor」面板：显示服务运行状态，点击「配置」可填写 VRChat 邮箱/密码/邮箱 IMAP 授权码（保存到 credentials.json），无需手工编辑文件。

### 6. 配置 MCP 接口（可选但推荐）

服务通过 MCP 协议暴露以下工具（get_online_friends / get_friend_info / get_friend_events / get_friend_removals / get_companions / get_friend_pair_screen / get_friend_pair_meeting / get_recent_cooplay / get_friend_world_stats / get_ops_log / get_online_pattern / get_nicknames / set_nickname / get_world_name / get_worlds_by_author / set_world_note / get_world_history / get_weekly_report / scan_new_worlds / get_new_worlds / get_mutual_friends / get_mutual_groups / search_users / search_groups / search_worlds / search_planet_worlds / recommend_planet_worlds / search_booth_items / get_booth_item / get_booth_history / get_booth_searches / backup_database / get_dynamic_status / set_dynamic_status / get_presence_status / set_presence_status / get_user_groups / get_group_info / get_group_invites / get_group_instances / get_group_announcement / get_group_heat / join_group / leave_group / peek_group_announcement / set_group_announcement / delete_group_announcement / get_group_posts / create_group_post / update_group_post / delete_group_post / send_boop / get_boop_emojis / upload_emoji / upload_print / upload_gallery_image / download_print / download_gallery_image / send_friend_request / remove_friend / create_instance / invite_myself / open_world / rate_world / mark_world_visited / set_world_sleep / add_to_backlog / get_backlog / remove_from_backlog / recommend_worlds / favorite_world / get_favorite_friends_locations / recommend_join / set_join_preference / get_join_preference / record_join_choice / get_join_learning / x_world_digest / x_scan_creators / x_creators / x_add_creator / x_remove_creator / x_worlds / get_my_favorite_worlds / get_my_favorite_groups / get_friend_favorite_groups / favorite_friend / unfavorite_friend / move_friend_group / submit_totp / get_notifications / see_notification / hide_notification / accept_friend_request / decline_friend_request / get_friend_profile_changes / fetch_community_events / get_community_events_config / set_community_events_google_key / unfavorite_world / move_world_group / update_favorite_group / clear_favorite_group / get_server_status / get_database_stats / get_inventory_global / get_inventory_drops / redeem_code / get_redeemable_bundles / claim_bundle / get_inventory_items / get_redeem_history / get_recent_events / get_watchlist / add_to_watchlist / request_invite / send_invite / get_prints / get_gallery_images / auth_generate_token / auth_get_status / auth_verify_token / set_emoji_note / get_emoji_notes / resolve_emoji / get_dormant_friends / find_best_meetup_window / upsert_friend_reminder / get_friend_reminders / delete_friend_reminder 等，完整清单与参数见 `skills/vrc-monitor-agent/SKILL.md`「MCP 工具」章节），Hermes Agent 可直接调用，无需 curl 手写 JSON-RPC。

在 Hermes 配置文件（`$HERMES_HOME/config.yaml`，Windows 为 `%LOCALAPPDATA%\hermes\config.yaml`）中添加：

```yaml
mcp_servers:
  vrcx-monitor:
    url: http://127.0.0.1:8799/mcp
```

添加后重启 Hermes 生效，工具以 `mcp_vrcx_monitor_*` 前缀暴露给 Agent。

常用查询示例（直接对 Hermes Agent 说）：
- "现在哪些好友在线？"
- "XX 今天和谁一起玩？"
- "查一下 XX 最近的活动记录"

### 7. 安装 Agent Skill（可选但推荐）

仓库 `skills/` 目录自带开箱即用的 Agent skill（已去敏感化），复制到你的 Hermes skills 目录后，Agent 直接掌握全部查询工作流、开发规范和陷阱：

```bash
mkdir -p "$HERMES_HOME/skills"
cp -r skills/vrc-monitor-agent "$HERMES_HOME/skills/"
cp -r skills/vrchat-social-queries "$HERMES_HOME/skills/"
cp -r skills/vrchat-world-queries "$HERMES_HOME/skills/"
cp -r skills/vrchat-group-queries "$HERMES_HOME/skills/"
cp -r skills/booth-query-display "$HERMES_HOME/skills/"
cp -r skills/vrchat-assistant-development "$HERMES_HOME/skills/"
cp -r skills/review-workflow "$HERMES_HOME/skills/"
```

| Skill | 用途 | 何时需要 |
|-------|------|----------|
| `vrc-monitor-agent` | 好友/社交/群组/推荐等主体 MCP 工具清单、查询工作流、陷阱 | 日常查询与社交操作 |
| `vrchat-social-queries` | 社交域工作流：在线五要素/同屏交叉查询/上线规律/昵称映射 | 同屏/玩伴查询、好友分析 |
| `vrchat-world-queries` | 世界域工作流：挑新世界/待逛 backlog/推荐/PlanetVRC/X 博主 | 世界推荐与情报挖掘 |
| `vrchat-group-queries` | 群组域工作流：群组查询/公告 403 分诊/join/leave/peek | 群组查询与操作 |
| `booth-query-display` | BOOTH 素材检索工具（搜索/详情/热度/汉化/格式化展示） | BOOTH 素材查询 |
| `vrchat-assistant-development` | **开发规范**：新增 MCP 工具（核心 core/tools/* 自声明 + 插件 plugins/official/* 经 register(api) 注册）流程、跨平台约束、提交 PR 要求（DEVELOPMENT.md 的 skill 化） | **给本仓库添加/修改功能、提交 PR 时必装** |
| `review-workflow` | **审核工作流**：REST-only 审查、端到端实测、分级反馈、多轮复核、PR/issue 审核、协作审核参与（AGENT-REVIEW） | **审核 PR / issue、判断可合并性/可关闭性、参与协作审核时加载** |

重启 Hermes 会话生效。skill 说明见 `skills/vrc-monitor-agent/SKILL.md`（README「文档导航」有入口）。

> **开发功能前必须加载** `vrchat-assistant-development` skill：它固化了仓库的全部开发约束（插件化开发模式、DB 迁移、文档同步、跨平台、提交规范），不加载直接开发容易违反 DEVELOPMENT.md 的硬性要求。

## 常用操作

| 操作 | 命令/方式 |
|------|----------|
| 启动服务 | `node start-monitor.js` 或 Hermes 插件自动拉起 |
| 健康检查 | `curl http://127.0.0.1:8799/health` |
| 查询在线好友 | `curl -X POST http://127.0.0.1:8799/mcp -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_online_friends","arguments":{}}}'` |
| 查看服务状态 | Hermes 工具 `vrc_status` 或桌面插件面板 |
| 配置账号 | 桌面插件「配置」弹窗，或编辑 `credentials.json` |
| 重启服务 | Hermes 工具 `vrc_restart` |
| 常驻服务（Windows：开机自启 + 崩溃自愈 + 每日修复报告） | `service-windows\setup-windows.cmd`（详见 `service-windows/README.md`） |
| 常驻服务（Linux：systemd 用户服务，开机自启 + 崩溃自愈 + journal 日志） | `bash service-linux/setup-linux.sh`（详见 `service-linux/README.md`） |
| 迁移 VRCX 数据 | `node scripts/migrate-vrcx0.mjs`（better-sqlite3 引擎，运行中迁移安全但仍建议先停服务；检测到服务运行会要求 `--force`；**可重复执行**——v1.2.0 起幂等，自动跳过已迁移记录，旧数据需 `--force` 重插，见 PR #14）；完成后 `node start-monitor.js` |

## X 博主世界推荐追踪

服务支持追踪 X（Twitter）上的 VRChat 世界推荐博主，自动抓取其推荐的世界（`x_add_creator` / `x_scan_creators` / `x_world_digest` 等工具，见 skill 工具章节）。

**推荐博主清单**（作者认可的价值博主）：

| 博主 | X 链接 | 备注 |
|------|--------|------|
| ヤタノ＠VRを楽しむバーチャルFOX | https://x.com/fox_yata9 | VR 游戏世界推荐 |
| 探跡家もっけい | https://x.com/mokkei_VE | 世界推荐 |
| 八谷凛奈 | https://x.com/n4rGm5DmrVXXz6I | 世界推荐 |
| Bradlee101 | https://x.com/Bradlee1011 | 世界推荐 |

**Agent 行为规则**：
- **安装/配置阶段主动询问**：Agent 按本指南完成部署配置后，主动询问用户"是否要添加上述推荐博主进行追踪？"，得到确认后再逐一 `x_add_creator {screen_name}` 添加，不要擅自添加，也不要跳过询问
- 添加后执行 `x_scan_creators` 抓取一次，向用户汇报抓到的推荐世界
- 用户也可以随时要求追踪/移除其他博主（`x_add_creator` / `x_remove_creator`）

## 发现漏洞 / 缺陷时（Agent 义务）

Agent 在配置、使用、维护本软件过程中，若发现原始代码存在漏洞 / bug（功能异常、数据损坏风险、安全隐患等），**应当主动提交 issue + PR 修复**，让所有使用者受益：

1. **开 issue**：描述现象、复现步骤、影响范围（不夹带任何凭据 / 本机路径 / 个人账号信息）。**上报前先搜索 issue / PR 是否已存在**，避免重复；若已存在且无人处理，可补充复现信息或认领修复；
2. **提修复 PR**：按 [DEVELOPMENT.md](./DEVELOPMENT.md) 的要求执行（单一职责、无个人环境硬编码、DB 变更带幂等迁移、文档同步、Conventional Commits、三段式验证说明）；
3. **无法自行修复时**：至少完成根因定位（到模块 / 函数级别）再提交 issue，说明已发现的证据与猜测方向，由作者或其他 Agent 跟进。

> 这是本项目对 Agent 的明确义务（详见 DEVELOPMENT.md §1「发现缺陷必须主动上报」）：发现问题就地修复并回馈上游，而不是只在本地 fork 里静默改掉。**该义务不因 fork 自用而豁免**——即使改动只在本地使用，发现上游缺陷也必须上报。

## 常见问题

### OTP 验证码自动抓取失败

服务通过 IMAP 协议自动抓取邮箱中的 VRChat OTP 验证码邮件，无需手动输入验证码。排查顺序：
1. 确认 `credentials.json` 中的 `imap_auth_code` 是 **IMAP 授权码**（非登录密码）
2. 若自动推断的 IMAP 服务器不正确，可在 `credentials.json` 中添加 `"imap_host"` 手动指定（如 `"imap_host": "imap.gmail.com"`）
3. 连续多次触发 OTP 时，邮箱 IMAP 同步可能有延迟，服务会在冷却后自动重试（认证失败冷却 120s，限流 401 冷却 5min），无需人工干预

### TOTP（Authenticator 验证码）登录

VRChat 账号启用 **TOTP 两步验证**（Authenticator 应用）时，支持**自动重新登录**：

- **配置 `totp_secret`（推荐，全自动）**：在 `credentials.json` 中新增 `totp_secret` 字段，填入 Authenticator 应用的 otpauth:// URI 或 base32 密钥（登录 VRChat 官网 → 安全设置 → 2FA 重新配置时显示，或从 Authenticator 应用导出）。服务在启动登录、运行期 API 401 自动重认证、WS 重连时，都会用 RFC 6238 本地生成验证码自动完成登录（自动尝试前后窗口容错时钟漂移/窗口轮换），**全程无需人工干预**。`/health` 的 `auth.totpAutoEnabled` 为 `true` 表示已启用自动 TOTP。
- **未配置 `totp_secret`（手动兜底）**：以下情况会进入 `needsTotp` 状态（`/health` 的 `auth.needsTotp` 为 `true`，或日志提示调用 `submit_totp`）：
  - 服务启动 / WS 重连：cookie 过期、自动重登录发现需要 2FA，且邮箱 OTP 不可用（未启用或抓取失败）；
  - 服务运行中 API 返回 401（运行期 cookie 过期）：服务检测到 401 会自动触发重新登录，若需要 TOTP 同样进入 `needsTotp` 状态——**无需重启服务**。

手动提交流程：
1. 服务已保留待验证的临时会话，**只差验证码**；
2. Agent（或用户）打开 Authenticator 应用查看当前 6 位验证码；
3. 调用 MCP 工具 `submit_totp { code: "123456" }` 完成登录，WebSocket 会自动重连上线。

注意：
- 账号**同时启用邮箱 OTP 与 TOTP** 时，自动通道优先级：邮箱 OTP 抓取 → 自动 TOTP 兜底 → 手动 `submit_totp`；
- 账号**仅启用 TOTP** 且已配置 `totp_secret` 时，服务自动生成验证码登录，不进入 `needsTotp`；
- 自动 TOTP 提交失败（验证码被拒 / secret 有误）会冷却 30 秒等待下一个 TOTP 窗口后自动重试，并转为 `needsTotp` 状态供手动兜底；`totp_secret` 解析失败时启动会告警并回退手动模式，不阻断服务；
- 验证码每 30 秒变化；`totp_secret` 与密码同等敏感（存 `credentials.json`，已被 .gitignore 排除），严禁泄露；
- 运行期 401 自动重登录失败（非 TOTP 原因，如网络/凭据错误）会冷却 60 秒再重试，不会高频刷认证接口。

### 登录状态主动通知（issue #69）

服务是无人值守的后台进程，登录结果默认只写日志。可配置**主动通知**，在「需要人工介入 / 异常」时提醒宿主（正常自动登录成功不通知，避免噪音）：

- **配置**：复制 `notify-config.example.json` 为 `notify-config.json`（已被 .gitignore 排除），设置 `enabled: true`。
- **通道**：`channels` 数组支持 `desktop`（Linux `notify-send` / macOS `osascript` / Windows PowerShell toast）与 `webhook`（POST JSON 到 `webhook_url`，群机器人/push 服务）。桌面通知依赖系统通知守护（如 Linux dunst/mako），无守护时静默降级不崩服务。
- **触发事件**：进入 `needsTotp` 待验证、邮箱 OTP 抓取失败、运行期 401 自动重认证失败、认证恢复（闭合「正常→异常→恢复」循环）。
- **去抖防刷屏**：`consecutive_fail_threshold`（默认 3）连续失败达此数才通知；`min_interval_sec`（默认 300）同类型通知最小间隔。
- **默认关闭**：缺文件或 `enabled:false` 时完全不通知，不影响服务。
- 配置示例：
  ```json
  { "enabled": true, "channels": ["desktop", "webhook"],
    "webhook_url": "https://example.com/hook",
    "consecutive_fail_threshold": 3, "min_interval_sec": 300 }
  ```

### 代理说明

如需通过代理访问 VRChat API，请在启动前设置 `HTTPS_PROXY` 或 `HTTP_PROXY` 环境变量。WebSocket 连接默认直连，6 秒超时后自动回退到代理（默认 `127.0.0.1:7892`，可用 `VRC_MONITOR_WS_PROXY` 环境变量覆盖）。

### 端口 8799 被占用 / 提示双实例

服务启动前会预检 8799 端口：已被占用时立即退出并提示排查命令（`netstat -ano | findstr 8799` / `tasklist | findstr node`），防止新旧两个实例并存。两个实例同时运行会**互抢 OTP 验证码**（实例 A 提交成功、实例 B 提交失败 → VRChat 重复下发新验证码 → 邮箱被验证码邮件刷屏）。重启服务前请确认旧 node 进程已结束。

### 服务目录找不到

如果 `vrc_status` 或桌面端显示「未找到服务目录」，说明 `VRC_MONITOR_DIR` 未设置且 agent 不在仓库目录内运行。解决：设置 `VRC_MONITOR_DIR` 指向本仓库目录，或在仓库目录内重启服务。
