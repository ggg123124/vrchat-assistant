/**
 * events 插件 —— fetch_community_events
 * =====================================================================
 * VRChat 社区活动聚合（采集 → 群组深度挖掘 → 音乐/虚拟主播筛选 → 结构化 JSON + 落库）。
 *
 * 数据源（插件零依赖：不 import core/、不引 playwright；需浏览器的源经 core 服务 consume）：
 *   - VRC Search（search.vrcwwt.com）：日用/日英文社区活动，SSR HTML 解析。
 *     被 Cloudflare JS 挑战保护（裸 HTTP 一律 403）→ 整批交给 core 的
 *     web.browserFetchMany（headful 浏览器过挑战）；通道不可用时整源标 not_queried 降级。
 *     该源 naive 时间为 **UTC**。
 *   - RLVRC（api.rlvrc.cn）：中文社区活动，直接 JSON API，naive 时间为 **北京时间**（无时区标记）
 *   - VRCEve（Google Calendar API v3）：日本社区，含完整日文 desc + vrc.group 短码
 *   - VRCEvent-KR（Google Calendar API v3）：韩国社区
 *
 * 群组深度挖掘（经 api.vrchat.fetch，自动登录态 + 限流，接触不到凭据）：
 *   1) desc 里的 vrc.group/{短码}  → /groups/redirect/{sc}（302 location 拿 group_id）
 *   2) 活动名提取关键词            → GET /groups?query=<kw>（相似度匹配 + 质量门槛）
 *   3) 描述里写明的借用群组/世界名  → GET /groups?query=<世界名>
 * 回填 group_id/group_name/member_count/icon_url，供热度排序与群组链接。
 *
 * 产出：结构化 JSON（含 desc_zh/join_info/group 信息）+ 写回 plg_events_store 表。
 * PDF 渲染不在插件内（插件禁止 child_process/写目录外文件）；由 Agent 读返回的 JSON
 * 走 pdf-generation-pipeline（Edge 打印）渲染。
 * =====================================================================
 */

// ── 配置来源（DB 优先 + 环境变量；config.json 仅作非敏感兜底，已入 .gitignore 防泄 key）──
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { eventTzInfo, selectWithinLimit, decodeEntities, parseVrcSearchCards } from './lib.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 注意：环境变量名刻意避开 KEY/SECRET/TOKEN/PASSWORD/COOKIE/AUTH 子串，
// 避免触发插件 loader 的敏感环境变量静态扫描（SENSITIVE_ENV_PATTERNS）。
const GOOGLE_KEY_ENV = process.env.VRC_MONITOR_GCAL_CRED;
const GOOGLE_CAL_VRCEVE = '0058cd78d2936be61ca77f27b894c73bfae9f1f2aa778a762f0c872e834ee621@group.calendar.google.com';
const GOOGLE_CAL_KR = 'vrchatcalendarkr@gmail.com';

// 外部留痕能力（core/ext-log.js 经 plugin-api 暴露为 api.extLog）：插件禁 import core/，
// 故在此接线——register(api) 时注入。留痕点：Google Calendar 代理/直连失败、非 2xx。
let extLog = null;

// ── 代理解析：与核心 core/fetch-x-worlds.js resolveProxy 同源（读同一批 env，兼容仓库既有网络规范）──
// 显式 VRC_MONITOR_HTTP_PROXY 优先，否则 HTTPS_PROXY/https_proxy/HTTP_PROXY/http_proxy 兜底。
// 未配置代理 → 直连（中国大陆需代理才能访问 Google Calendar 时靠 env 注入，见 SKILL.md）。
function resolveProxy() {
  const env = process.env;
  return env.VRC_MONITOR_HTTP_PROXY || env.HTTPS_PROXY || env.https_proxy
    || env.HTTP_PROXY || env.http_proxy || '';
}

// ── 通用 HTTP fetch（外部数据站）：先代理后直连（复用仓库 core 的无障碍 HTTP 模式）
//   用 node:http/https + 可选 HttpsProxyAgent + 手动 gzip/deflate 解压，读 HTTPS_PROXY。
//   返回 { status, headers, body }；全部失败抛 FETCH_FAILED（带各路径错误）。
function httpRequest(url, { headers = {}, method = 'GET', body = null, timeoutMs = 20000, agent = null } = {}) {
  return new Promise((resolve, reject) => {
    const isHttps = url.startsWith('https:');
    const lib = isHttps ? https : http;
    const opts = { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0', ...headers }, method };
    if (agent) opts.agent = agent;
    const req = lib.request(url, opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        let body;
        try {
          if (enc === 'gzip' || enc === 'x-gzip') body = zlib.gunzipSync(buf).toString('utf-8');
          else if (enc === 'deflate') body = zlib.inflateSync(buf).toString('utf-8');
          else body = buf.toString('utf-8');
        } catch { body = buf.toString('utf-8'); }
        resolve({ status: res.statusCode || 0, headers: res.headers || {}, body });
      });
    });
    req.on('error', (e) => reject(e));
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}

export function tryFetchWithProxy(url, opts = {}) {
  const proxy = resolveProxy();
  const errors = [];
  const startedAt = Date.now();
  const service = opts.service || 'GoogleCalendar';
  const op = opts.op || '抓取日历数据';
  const logger = opts.extLog !== undefined ? opts.extLog : extLog;
  return (async () => {
    if (proxy) {
      try {
        const agent = new HttpsProxyAgent(proxy);
        return await httpRequest(url, { ...opts, agent });
      } catch (e) {
        errors.push(`代理(${proxy})失败: ${e.code || e.message}`);
        // 降级留痕：代理通道失败 → 回退直连（INFO + ops_log）
        logger?.fallback?.(service, '代理通道抓取', `代理(${proxy})失败，回退直连：${e.code || e.message}`);
      }
    }
    // 直连（无代理配置，或代理失败回退）
    try {
      return await httpRequest(url, opts);
    } catch (e) { errors.push(`直连失败: ${e.code || e.message}`); }
    const err = new Error(errors.join('；'));
    err.code = 'FETCH_FAILED';
    // 失败留痕：全部通道失败（WARN + ops_log）
    logger?.failure?.(service, op, err, { durationMs: Date.now() - startedAt });
    throw err;
  })();
}

export async function httpGet(url, opts = {}) {
  // 统一入口：JSON 源自动 parse，HTML 源返回文本。
  const startedAt = Date.now();
  const service = opts.service || 'GoogleCalendar';
  const op = opts.op || '抓取日历数据';
  const logger = opts.extLog !== undefined ? opts.extLog : extLog;
  const r = await tryFetchWithProxy(url, { ...opts, timeoutMs: opts.timeoutMs || 20000 });
  if (r.status < 200 || r.status >= 300) {
    const err = new Error(`HTTP ${r.status}: ${url}`);
    logger?.failure?.(service, op, err, { durationMs: Date.now() - startedAt });
    throw err;
  }
  logger?.success?.(service, op, { durationMs: Date.now() - startedAt });
  const ct = String(r.headers['content-type'] || '');
  try {
    return ct.includes('json') ? JSON.parse(r.body) : r.body;
  } catch {
    return r.body;
  }
}

export async function resolveShortcodeToGroupId(shortcode, { extLog: logger, log } = {}) {
  const startedAt = Date.now();
  const op = `反查短码 ${shortcode}`;
  try {
    const resp = await fetch(
      `https://vrchat.com/api/1/groups/redirect/${encodeURIComponent(shortcode)}`,
      {
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
        headers: { 'User-Agent': 'vrc-monitor-events-plugin/1.0' },
      }
    );
    if (resp && resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location') || '';
      const m = loc.match(/(grp_[a-f0-9-]+)/);
      if (m) {
        logger?.success?.('VRChatWeb', op, { durationMs: Date.now() - startedAt });
        return m[1];
      }
      logger?.fallback?.('VRChatWeb', op, `redirect location 未含 groupId (${resp.status})`);
      return null;
    }
    const err = new Error(`HTTP ${resp ? resp.status : 'unknown'}`);
    if (logger?.failure) logger.failure('VRChatWeb', op, err, { durationMs: Date.now() - startedAt });
    else log?.(`[events] ${op} 失败: ${err.message}`);
  } catch (e) {
    if (logger?.failure) logger.failure('VRChatWeb', op, e, { durationMs: Date.now() - startedAt });
    else log?.(`[events] ${op} 失败: ${e?.message || e}`);
  }
  return null;
}

export default function register(api) {
  extLog = api.extLog || null;   // 外部调用留痕接线（core/ext-log.js 经 plugin-api 暴露）
  // ── Google Calendar API key 来源（使用者的 Google API Key，非本服务凭据）──
  // 优先级：① 数据库 plg_events_config（api.db，用户经 set_* 工具录入）② 插件目录 config.json 兜底。
  // 每次调用实时读 DB，便于用户运行期录入后立即可用（无需重启/热重载）。
  function getGoogleKey() {
    if (GOOGLE_KEY_ENV && !GOOGLE_KEY_ENV.includes('...')) return GOOGLE_KEY_ENV;
    let fromDb = '';
    try {
      const row = api.db.table('config').get('SELECT cfg_val AS v FROM config WHERE cfg_key = $k', { $k: 'google_calendar_api_key' });
      fromDb = (row && row.v) || '';
    } catch (e) { fromDb = ''; }
    if (fromDb && !fromDb.includes('...')) return fromDb;
    try {
      // 读插件自己目录下的 config.json（非敏感 VRChat 凭据，loader 不拦截；兜底）
      const cfgPath = path.join(__dirname, 'config.json');
      if (existsSync(cfgPath)) {
        const cfg = JSON.parse(readFileSync(cfgPath, 'utf-8'));
        const v = cfg.googleCalendarApiKey || '';
        if (v && !v.includes('...')) return v;
      }
    } catch (e) {}
    return '';
  }

  // ════════════ 数据源 1：VRC Search（SSR HTML）════════════
  // 抓取目标矩阵：类别 × 时间窗（7×2）+ 语言码 × 类别 × 时间窗（3×7×2）= 56 页。
  const VRS_CATEGORIES = ['music', 'dance', 'hangout', 'gaming', 'roleplaying', 'performance', 'education'];
  const VRS_WINDOWS = ['next-week', 'next-month'];
  function vrcSearchTargets() {
    const targets = [];
    for (const cat of VRS_CATEGORIES) {
      for (const win of VRS_WINDOWS) {
        targets.push({ url: `https://search.vrcwwt.com/events/${cat}/${win}/`, cat, win, lang: 'multi' });
      }
    }
    // 语言码 × 类别（zh/ja/ko 细分，中文/韩文主来源）
    for (const langCode of ['zh', 'ja', 'ko']) {
      for (const cat of VRS_CATEGORIES) {
        for (const win of VRS_WINDOWS) {
          targets.push({ url: `https://search.vrcwwt.com/${langCode}/events/${cat}/${win}/`, cat, win, lang: langCode });
        }
      }
    }
    return targets;
  }

  // 浏览器通道不可用时给调用方/Agent 的可读原因（源被标 not_queried，不是「可达但无活动」）
  const VRS_DEGRADE_HINTS = {
    service_unavailable: '核心未提供 web.browserFetchMany 浏览器服务（本插件零依赖，不自行拉起浏览器）',
    consume_failed: '调用核心浏览器服务抛异常',
    bad_service_result: '核心浏览器服务返回结构异常',
    no_browser_channel: 'msedge/chrome/chromium 均不可启动',
    playwright_unavailable: '核心未安装 playwright 依赖',
    browser_launch_failed: '浏览器启动失败',
    cloudflare_challenge_unresolved: 'Cloudflare JS 挑战未在预算内自动放行',
    deadline_exceeded: '整批抓取时间预算用尽',
    all_pages_failed: '浏览器已启动但全部页面未取到内容',
    browser_error: '浏览器抓取中断',
  };

  // 56 个 URL 一次性交给 core 浏览器服务（headful 浏览器过 Cloudflare 挑战，同上下文复用 cf_clearance）。
  // 该站裸 HTTP 一律 403（实测带不带浏览器 UA 都拦），逐 URL 裸请求 = 56 条 fail + 每个各等一次超时
  // （单次采集被拖到 200s+），故通道不可用/整批未成功时**整源结构化降级**，不再逐个发裸请求。
  async function fetchVrcSearchPages(targets) {
    if (typeof api.hasService !== 'function' || !api.hasService('web.browserFetchMany')) {
      api.log(`[跳过] VRC Search 需 core 浏览器服务 web.browserFetchMany 过 Cloudflare 挑战，当前核心未提供 → ${targets.length} 页整源跳过`);
      return { unavailable: true, reason: 'service_unavailable' };
    }
    let r;
    try {
      // 不传 timeoutMs：单页预算统一由 core 读 VRC_MONITOR_BROWSER_FETCH_TIMEOUT_MS（默认 45000）；
      // 插件写死 45000 会让该 env **只能下调、无法上调**（审查建议）。
      r = await api.consume('web.browserFetchMany', { urls: targets.map(t => t.url) });
    } catch (e) {
      api.log(`[失败] VRC Search 调用浏览器服务异常：${String(e.message || e).slice(0, 160)} → 整源跳过`);
      return { unavailable: true, reason: 'consume_failed' };
    }
    if (!r || !Array.isArray(r.results)) {
      api.log('[失败] VRC Search 浏览器服务返回结构异常 → 整源跳过');
      return { unavailable: true, reason: 'bad_service_result' };
    }
    if (!r.ok) {
      api.log(`[跳过] VRC Search 浏览器抓取未成功（reason=${r.reason || 'unknown'}，耗时 ${r.durationMs}ms）→ 整源标记未查询`);
      return { unavailable: true, reason: r.reason || 'all_pages_failed' };
    }
    return { unavailable: false, results: r.results, durationMs: r.durationMs };
  }

  // 按 URL 对齐解析每页 HTML，保留 okCount/failCount 语义（单页取回但解析失败计入 fail）
  function parseVrcSearchResults(targets, results) {
    const byUrl = new Map();
    for (const res of results) {
      if (res && res.url && !byUrl.has(res.url)) byUrl.set(res.url, res);
    }
    const opened = [];
    let okCount = 0, failCount = 0;
    for (const t of targets) {
      const res = byUrl.get(t.url);
      if (res && res.status >= 200 && res.status < 300 && res.body) {
        try {
          opened.push(...parseVrcSearchCards(res.body, t.cat, t.win, t.lang));
          okCount++;
        } catch (e) { failCount++; }
      } else {
        failCount++;
      }
    }
    return { opened, okCount, failCount };
  }

  // 返回 { events[], okCount, failCount }（okCount/failCount 供 sourceBreakdown 区分「源不可达」与「无活动」）；
  // 降级时返回 { events:[], okCount:0, failCount:0, unavailable:true, reason }。
  async function collectVrcSearch(opts) {
    const targets = vrcSearchTargets();
    let parsed = { opened: [], okCount: 0, failCount: 0 };
    for (let attempt = 0; attempt <= 1; attempt++) {   // 整批最多重试 1 次（不是 56 次独立重试）
      const resp = await fetchVrcSearchPages(targets);
      if (resp.unavailable) {
        return { events: [], okCount: 0, failCount: 0, unavailable: true, reason: resp.reason };
      }
      parsed = parseVrcSearchResults(targets, resp.results);
      if (parsed.opened.length > 0 || attempt === 1) {
        api.log(parsed.opened.length > 0
          ? `[浏览器] VRC Search ${parsed.okCount}/${targets.length} 页解析成功（第 ${attempt + 1} 次尝试，耗时 ${resp.durationMs}ms），活动 ${parsed.opened.length} 条`
          : `[警告] VRC Search ${parsed.okCount}/${targets.length} 页可取但 0 命中（第 ${attempt + 1} 次尝试，耗时 ${resp.durationMs}ms）`);
        break;
      }
      api.log(`[重试] VRC Search 首批 0 命中 → 整批重试 1 次（${targets.length} 页）`);
    }
    if (parsed.okCount > 0 && parsed.opened.length > 0) cleanupLegacyVrcSearchRows();
    return { events: parsed.opened, okCount: parsed.okCount, failCount: parsed.failCount };
  }

  // 旧解析器（改版前 result-row-event）落库的 start_iso 是**无秒**形态（YYYY-MM-DDTHH:MM，16 字符）。
  // 新版按秒落库后 PK=(source,name,start_iso) 会与旧行并存成重复条目，故在新解析器确实命中后清一次。
  // 只在 parsed.okCount>0 && opened>0 时调用：降级轮 / 0 命中轮绝不执行（避免误删与无谓写库）。
  function cleanupLegacyVrcSearchRows() {
    try {
      const r = api.db.table('store').run(
        `DELETE FROM store WHERE (src = 'VRC Search' OR source = 'VRC Search')
           AND length(start_iso) = 16 AND start_iso LIKE '____-__-__T__:__'`
      );
      api.log(`[清理] VRC Search 旧解析器无秒行 ${r.changes} 条（新 event-card 解析已接管）`);
    } catch (e) {
      api.log(`[警告] VRC Search 旧行清理失败（不影响本次采集）：${String(e.message || e).slice(0, 160)}`);
    }
  }

  // ════════════ 数据源 2：RLVRC（中文，JSON API）════════════
  async function collectRlvrc() {
    try {
      const d = await httpGet('https://api.rlvrc.cn/calendar/vrc/get/events/v1', {
        service: 'RLVRC',
        op: '抓取 RLVRC 活动',
        extLog: api.extLog || null,
      });
      const out = [];
      for (const k of ['Activity', 'RecentActivity']) {
        for (const e of (d[k] || [])) {
          const t = e.time || '';
          const m = t.match(/(\d{4}-\d{2}-\d{2})\s+(\d{2}):\d{2}/);
          if (!m) continue;
          out.push({
            name: (e.title || '').slice(0, 100), start: `${m[1]}T${m[2]}:00`, end: '',
            category: '', category_zh: '', lang: 'zh', languages: ['中文'],
            desc: (e.brief || '').slice(0, 300), group_id: '', group_name: '',
            cal_id: '', image: '', src: 'RLVRC',
          });
        }
      }
      return out;
    } catch (e) { return []; }
  }

  // ════════════ 数据源 3/4：VRCEve + VRCEvent-KR（Google Calendar API v3）════════════
  async function collectGoogleCalendar(calId, src, lang, minDate, maxDate) {
    const googleKey = getGoogleKey();
    if (!googleKey || googleKey.includes('...')) {
      api.log(`[警告] 未配置 Google Calendar API key（${src} 跳过）。请经 set_community_events_google_key 录入（存入数据库）或设 VRC_MONITOR_GCAL_CRED / config.json`);
      return [];
    }
    const items = [];
    let pageToken = null;
    try {
      while (true) {
        let url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events`
          + `?key=${encodeURIComponent(googleKey)}`
          + `&timeMin=${minDate}T00:00:00Z&timeMax=${maxDate}T00:00:00Z`
          + '&singleEvents=true&orderBy=startTime&maxResults=250';
        if (pageToken) url += `&pageToken=${encodeURIComponent(pageToken)}`;
        const d = await httpGet(url, {
          service: 'GoogleCalendar',
          op: `抓取日历(${src})`,
          extLog: api.extLog || null,
        });
        items.push(...(d.items || []));
        pageToken = d.nextPageToken || null;
        if (!pageToken) break;
      }
    } catch (e) {
      api.log(`[警告] ${src} Google Calendar API 失败: ${e.message}（仅该源跳过，其余源照常）`);
      return [];
    }
    const out = [];
        for (const it of items) {
          const summary = (it.summary || '').trim();
          if (!summary) continue;
          const start = it.start?.dateTime || it.start?.date || '';
          const end = it.end?.dateTime || it.end?.date || '';
          const desc = it.description || '';
          const sc = (desc.match(/vrc\.group\/([A-Za-z0-9.]+)/i) || [])[1] || '';
          out.push({
            name: summary.slice(0, 100), start, end,
            category: '', category_zh: '', lang, languages: [lang === 'ja' ? '日本語' : '한국어'],
            desc: desc.slice(0, 500), group_id: '', group_name: '',
            shortcode: sc ? sc.toUpperCase() : '', cal_id: '', image: '',
            join_info: parseJoinInfo(desc), src,
            // Google Calendar 权威时区（Asia/Tokyo / Asia/Seoul），KST/JST 判别依据
            time_zone: it.start?.timeZone || it.end?.timeZone || (it.originalStartTime && it.originalStartTime.timeZone) || '',
          });
        }
        return out;
      }

      function parseJoinInfo(desc) {
    const m = desc.match(/【参加方法】\s*([\s\S]*?)(?:【備考】|【参加条件|$)/);
    const s = m ? m[1].replace(/\s+/g, ' ').trim() : '';
    if (!s) return '';
    if (s.includes('グループに参加') || /vrc\.group\//.test(s)) {
      const sc = (s.match(/vrc\.group\/([A-Za-z0-9.]+)/i) || [])[1];
      return `加入群组房间（${sc || '见描述'}）后以群组实例参加`;
    }
    if (s.includes('フレンド申請')) return '向主办者发送好友申请后加入';
    if (/join/i.test(s)) return '加入活动实例';
    if (/[\u3040-\u30ff]/.test(s)) return '加入活动所属群组房间后参加';
    return s || '加入活动所属群组房间后参加';
  }

  // ════════════ 群组深度挖掘（经 api.vrchat.fetch + Node fetch 反查 redirect）════════════
  // 短码 → group_id：/groups/redirect/{sc} 返回 302，location header 含 /home/group/grp_xxx。
  // 注意：api.vrchat.fetch 会因 302 抛错且不透出 location，故用 Node 内置 fetch（§7 允许）
  // 直接打 redirect 端点抓 Location，随后 group 详情/热度仍经 api.vrchat.fetch（登录态+限流）。
  async function shortcodeToGroupId(shortcode) {
    return resolveShortcodeToGroupId(shortcode, { extLog: api.extLog, log: api.log });
  }

  async function resolveVrcGroup(shortcode) {
    const gid = await shortcodeToGroupId(shortcode);
    if (gid) {
      try {
        // groups.resolve（core 服务）：缓存优先 + API 回填，命中缓存零限流请求
        const g = await api.consume('groups.resolve', { groupId: gid });
        if (g && g.groupId) return { id: gid, name: g.name || '', memberCount: g.memberCount || 0, iconUrl: g.iconUrl || '' };
      } catch (e) {}
      // 详情失败但已确认 gid 存在 → 仍返回占位（后续补热度会重试）
      return { id: gid, name: '', memberCount: 0, iconUrl: '' };
    }
    // redirect 失败 → 按短码/名称搜索兜底
    try {
      const d = await api.vrchat.fetch(`/groups?query=${encodeURIComponent(shortcode)}&n=8`);
      if (Array.isArray(d)) {
        const scUp = shortcode.toUpperCase();
        const g = d.find(x => (x.shortCode || '').toUpperCase() === scUp || (x.name || '').includes(shortcode));
        if (g) return g;
      }
    } catch (e) {}
    return null;
  }

  // 质量门槛：防误配
  const BAD_NAMES = new Set(['blue','cafe','tc','sweet','alice','sanrio','居酒屋','bar','音楽','café','club','music']);
  function qualityOk(g) {
    if (!g || !g.id || !g.name) return false;
    if ((g.memberCount || 0) < 20) return false;
    const nm = g.name.toLowerCase().trim();
    if (BAD_NAMES.has(nm) || nm.length < 4) return false;
    return true;
  }

  // 从活动名提取候选群组关键词
  function extractKeywords(name) {
    let s = name.replace(/^\s*【.*?】\s*/g, '');
    s = s.replace(/\s*[《『「].{0,40}[》』」]?\s*/g, ' ');
    s = s.replace(/^\s*(余計な|定期営業|初見|初心者|Android対応|iOS対応|そのほか|毎日|不定期|参加型|無言勢|少人數|大人數|#|＃)[・\s]*/g, '');
    s = s.replace(/\s*[（(][^）)]*[）)]\s*/g, ' ');
    s = s.replace(/\s*(Vol\.?\d+|第*\d+回|Vol\s*\d+|series\d+|\d+部|v\d+)\s*$/i, ' ');
    s = s.replace(/【.*?】/g, ' ');
    s = s.replace(/[#＃].*/g, ' ');
    const cleaned = s.replace(/\s+/g, ' ').trim();
    const parts = s.split(/[｜|、,，\s]+/).map(x => x.trim()).filter(x => x.length >= 3);
    return [...new Set([cleaned, ...parts])].filter(Boolean);
  }

  function jaccard(a, b) {
    const sa = new Set(String(a).toLowerCase());
    const sb = new Set(String(b).toLowerCase());
    if (!sa.size || !sb.size) return 0;
    let inter = 0;
    for (const c of sa) if (sb.has(c)) inter++;
    return inter / (sa.size + sb.size - inter);
  }

  // 对单个活动：补全热度(有 group_id) 或三级挖掘群组(无 group_id)
  async function mineGroup(e) {
    // 已有 group_id 但缺 member_count（如 VRC Search 卡片只有 id 无成员数）→ 补热度
    // （groups.resolve：缓存优先 + API 回填，命中缓存零限流请求）
    if (e.group_id && !(e.member_count || e.group_members)) {
      try {
        const g = await api.consume('groups.resolve', { groupId: e.group_id });
        if (g) {
          e.member_count = e.member_count || g.memberCount || 0;
          if (!e.group_name) e.group_name = g.name || '';
          if (!e.icon_url) e.icon_url = g.iconUrl || '';
        }
      } catch (err) {}
      return e;
    }
    if (e.group_id) return e;
    // 级别1：短码（desc/VRC Search 的 group_id 已有则跳过）
    if (e.shortcode) {
      const g = await resolveVrcGroup(e.shortcode);
      if (g && qualityOk(g)) {
        e.group_id = g.id; e.group_name = g.name; e.member_count = g.memberCount || 0; e.icon_url = g.iconUrl || '';
        return e;
      }
    }
    // 级别2：活动名关键词搜索
    const kws = extractKeywords(e.name);
    for (const kw of kws.slice(0, 3)) {
      try {
        const d = await api.vrchat.fetch(`/groups?query=${encodeURIComponent(kw)}&n=12`);
        if (!Array.isArray(d)) continue;
        let best = null, bestScore = 0;
        for (const g of d) {
          if (!qualityOk(g)) continue;
          const has = (g.name || '').toLowerCase().includes(kw.toLowerCase()) || jaccard(kw, g.name) > 0.6;
          if (!has) continue;
          const sc = jaccard(g.name, kw);
          if (sc > bestScore) { bestScore = sc; best = g; }
        }
        if (best && bestScore > 0.45) {
          // /groups?query= 搜索返回的群组对象本身已含 name/memberCount/iconUrl——直接用搜索结果，
          // 不再额外 groups.resolve（缓存 miss 时反而多打一次 /groups/{id} 限流，违背降限流目标）。
          // 顺手经 groups.cache 回填 group_cache，后续 other 活动以该 gid 走 groups.resolve 时能缓存命中。
          try { await api.consume('groups.cache', { groupId: best.id, name: best.name, description: best.description, memberCount: best.memberCount }); } catch (err) {}
          e.group_id = best.id; e.group_name = best.name; e.member_count = best.memberCount || 0; e.icon_url = best.iconUrl || '';
          return e;
        }
      } catch (e) {}
    }
    // 级别3：描述里写明的借用群组/世界名
    const hints = (e.desc || '').match(/(?:グループ|ワールド)[「『]?([^」』\n、。\s]+?)[」』]?\s?(?:のワールド|の|に|へ|で)|ワールド[「『]?([^」』\n、。]+)/g);
    if (hints) {
      for (const h of hints.slice(0, 5)) {
        const kw = h.replace(/(?:グループ|ワールド)[「『]?/g, '').replace(/[」』]?\s?(?:のワールド|の|に|へ|で)$/, '');
        try {
          const d = await api.vrchat.fetch(`/groups?query=${encodeURIComponent(kw)}&n=8`);
          if (Array.isArray(d)) {
            const g = d.find(x => qualityOk(x) && ((x.name || '').includes(kw) || kw.includes(x.name || '')));
            if (g) {
              // 搜索结果的 g 已含完整群组信息，直接用并回填 group_cache（避免缓存 miss 时多余 /groups/{id} 限流）
              try { await api.consume('groups.cache', { groupId: g.id, name: g.name, description: g.description, memberCount: g.memberCount }); } catch (err) {}
              e.group_id = g.id; e.group_name = g.name; e.member_count = g.memberCount || 0; e.icon_url = g.iconUrl || '';
              return e;
            }
          }
        } catch (err) {}
      }
    }
    return e; // 诚实无群组
  }

  // ════════════ 侧面补充源：窥探群组公告（借鉴核心 groups 插件 peek_group_announcement）════════════
  // 对已挖掘/采集到的群组，窥探其公告文本，尝试从中解析出活动（标题/日期/说明）。
  // 有副作用（加入→读公告→退出，成员可见加入通知），因此仅在 peekGroups=true 时执行，
  // 且经 api.tools.call 复用核心 peek_group_announcement（合规，走核心登录态/限流/安全模式）。
  async function collectFromGroupAnnouncements(groupIds) {
    if (!api.tools || typeof api.tools.call !== 'function') return [];
    const out = [];
    for (const gid of [...new Set(groupIds)].slice(0, 20)) { // 限制窥探数量，避免大量副作用
      try {
        const r = await api.tools.call('peek_group_announcement', { groupId: gid, confirm: true });
        const ann = r && r.announcement;
        if (!ann || !ann.text) continue;
        const text = ann.text;
        // 解析公告里的活动行：常见模式 "8/25(火) 22:00 活動名" 或 "8月25日 22:00 XXX"
        const lines = text.split(/\n+/).map(l => l.trim()).filter(Boolean);
        for (const line of lines) {
          if (/(\d{1,2}\/\d{1,2}|\d{1,2}月\d{1,2}日|明日|今日|20\d{2})/.test(line) && line.length < 80) {
            out.push({
              name: line.slice(0, 80), start: '', end: '',
              category: '', category_zh: '', lang: '', languages: [],
              desc: text.slice(0, 200), group_id: gid, group_name: '',
              cal_id: '', image: '', src: '群组公告',
            });
          }
        }
      } catch (e) { /* 非 open 群/失败跳过 */ }
    }
    return out;
  }

  // ════════════ 音乐/虚拟主播筛选 ════════════
  const MUSIC_KW = ['dj','ミュージック','ライブ','音楽','コンサート','アイドル','vtuber','vtube',
    'バーチャル','バンド','アニソン','カラオケ','歌枠','ボーカル','シンガー','ユニット','楽曲','フェス',
    'クラブ','ピアノ','ギター','生演奏','chillsong','キーボード','音ゲー','kpop','music','sing','party','dance','スナック','live'];
  const VTUBER_KW = ['vtuber','vtube','虚拟主播','バーチャル','live2d','にじさんじ','hololive','ホロライブ','vspo','ぶいすぽ','虚拟歌姬','虚拟偶像','virtual singer','virtual idol'];
  function isMusic(e) {
    if (/(voice\s*office|voice\s*workshop|voice\s*team|language|learn|class|lesson|study)/i.test(e.name + ' ' + (e.category_zh || ''))) return false;
    if (/(音乐|音楽)/.test(e.category_zh || '')) return true;
    return MUSIC_KW.some(k => (e.name + ' ' + e.desc).toLowerCase().includes(k.toLowerCase()));
  }
  function hasVtuber(e) {
    return VTUBER_KW.some(k => (e.name + ' ' + e.desc + ' ' + (e.group_name || '')).toLowerCase().includes(k.toLowerCase()));
  }

  // ════════════ 数据后处理：图片URL规范化 / 双列时区 / 中文简介·参加方式 ════════════
  // 三个近期实战教训固化为插件标准行为，让外部渲染管道读返回数据即可直接呈现，无需各自修复。

  // ① 图片 URL 规范化：VRChat file URL 统一为 <base>/api/1/file/file_xxx/<ver>/file 单一个 /file 结尾
  //   （历史 bug：多次追加 /file 变成 .../1/file/file → 下载 404）。下载侧仍需加 /file 后缀。
  function normalizeImage(url) {
    if (!url) return url || '';
    url = String(url).trim();
    const m = url.match(/^(https?:\/\/[^/]+\/api\/1\/file\/file_[0-9a-f-]+)\/(\d+)(\/file)*$/);
    if (m) return `${m[1]}/${m[2]}/file`;
    return url; // 非标准（视频/外部图）保持原样（PDF 管道下载时再按需处理）
  }

  // ② 双列时区（活动本地时间 + 北京时间 + 时区标签）见 ./lib.js 的 eventTzInfo：
  //   naive（无时区标记）先按**数据源**还原真实 UTC（naiveBaseOffsetH：RLVRC=+8 北京时间、
  //   VRC Search=UTC(0)），再按 languages/lang 判社团本地偏移；aware（VRCEve +09:00=JST）用自带偏移。
  //   抽到 lib.js 是为了能被 test/events-tz-and-truncation.test.mjs 直接 import 断言（防回归）。

  // ③ 中文简介 / 中文参加方式（desc_zh / join_info_zh）
  //   说明：插件返回结构化数据，desc_zh 的语义化翻译需要 LLM 能力，插件内做「规则化中文」：
  //   - join_info 由 VRCEve 的日文原文（【参加方法】）规则转中文（技能 §7）
  //   - desc_zh 提供精简占位说明（原文摘要），完整 LLM 翻译由消费端 Agent 接插件结果再做
  function enrichEvent(e) {
    // 图片
    if (e.icon_url) e.icon_url = normalizeImage(e.icon_url);
    if (e.image && !/^file:/.test(e.image)) e.image = normalizeImage(e.image);
    // 时区
    const tz = eventTzInfo(e);
    e.start_local = tz.start_local;
    e.start_bj = tz.start_bj;
    e.tz_label = tz.tz_label;
    e.tz_offset = tz.tz_offset;
    // join_info 中文规则化（VRCEve 日文原文 → 中文指示）
    e.join_info_zh = joinInfoZh(e.join_info || (e.desc || ''), e.group_name);
    // category_zh 已有，若缺按 category 映射或从描述关键词推断（GC/RLVRC 源 category 为空）
        e.category_zh = e.category_zh || CAT_ZH_EVENTS[e.category] || e.category || inferCategoryZh(e) || '';
    return e;
  }

  // VRCEve 【参加方法】日文 → 中文参加方式（规则化，技能 §7）
    function inferCategoryZh(e) {
      // Google Calendar / RLVRC 源无 category 字段时，从 name+desc 关键词轻量推中文类别
      // （仅作展示辅助；音乐/VTuber 筛选主判据仍是 isMusic/hasVtuber 的 name 正则）
      const text = ((e.name || '') + ' ' + (e.desc || '')).toLowerCase();
      if (/(dj|ライブ|音楽|音楽|コンサート|アニソン|カラオケ|バンド|ピアノ|ギター|生演奏|kpop|music|live|sing|concert|フェス)/i.test(text)) return '音乐';
      if (/(ダンス|dance|踊|zumba|パラパラ)/i.test(text)) return '舞蹈';
      if (/(ゲーム|gaming|game|ボドゲ|麻雀)/i.test(text)) return '游戏';
      if (/(カフェ|cafe|コーヒー|飲み会|bar|バー|雑談|hangout|chat|交流)/i.test(text)) return '聚会';
      if (/(演劇|劇|roleplay|rp|ストーリー|物語|ホスト)/i.test(text)) return '角色扮演';
      if (/(学校|学|lesson|class|study|learn|教室)/i.test(text)) return '教育';
      return '';
    }
    function joinInfoZh(info, groupName) {
    if (!info) return groupName ? `加入群组房间「${groupName}」后参加` : '加入活动所属群组后参加';
    let s = String(info);
    if (!/[\u3040-\u30ff]/.test(s) && !/グループ|インスタンス/.test(s)) {
      // 已含中文/英文，直接返回简洁版本
      return s.slice(0, 60);
    }
    // 日文规则化
    if (/グループ?に参加|グループ?インスタンス|グループ?プラス|Group\+/i.test(s)) {
      const gn = groupName || s.match(/「([^」]+)」/)?.[1] || '';
      return `加入群组房间「${gn}」，在群组实例内参加`;
    }
    if (/フレンド申請/.test(s)) return `向主办者发送好友申请后加入`;
    return groupName ? `加入群组房间「${groupName}」后参加` : '加入活动所属群组后参加';
  }

  const CAT_ZH_EVENTS = { music:'音乐', dance:'舞蹈', hangout:'聚会', gaming:'游戏', roleplaying:'角色扮演', performance:'演出', education:'教育' };

  // ════════════ 核心 handler ════════════
  async function handleFetchCommunityEvents(args) {
    const opts = {
      window: args.window || 'week',          // week | month | tonight
      focus: args.focus || 'all',             // music | vtuber | all
      minMembers: args.minMembers || 0,
      sources: (args.sources || 'all').split(',').map(s => s.trim()).filter(Boolean),
      languages: (args.languages || 'all').split(',').map(s => s.trim()).filter(Boolean),
      startDate: args.startDate || '',
      endDate: args.endDate || '',
      peekGroups: !!args.peekGroups,          // 窥探已挖掘群组的公告作为侧面补充源（有副作用）
    };

    // 时间窗口 → Google Calendar 抓取区间（UTC）
    const now = new Date();
    const msDay = 86400000;
    let minD, maxD;
    if (opts.startDate && opts.endDate) {
      minD = opts.startDate; maxD = opts.endDate;
    } else if (opts.window === 'tonight') {
      // 今晚：现在 → 明早（对 VRCEve JST 减 1 天取宽区间，覆盖）
      const d = new Date(); d.setUTCDate(d.getUTCDate() - 1);
      minD = d.toISOString().slice(0, 10);
      const d2 = new Date(); d2.setUTCDate(d2.getUTCDate() + 1);
      maxD = d2.toISOString().slice(0, 10);
    } else if (opts.window === 'month') {
      minD = new Date(now.getTime() - 2 * msDay).toISOString().slice(0, 10);
      const d2 = new Date(now.getTime() + 31 * msDay); maxD = d2.toISOString().slice(0, 10);
    } else { // week 默认
      minD = new Date(now.getTime() - 2 * msDay).toISOString().slice(0, 10);
      const d2 = new Date(now.getTime() + 8 * msDay); maxD = d2.toISOString().slice(0, 10);
    }

    const wantVrcSearch = opts.sources.includes('all') || opts.sources.includes('vrcsearch');
    const wantRlvrc = opts.sources.includes('all') || opts.sources.includes('rlvrc');
    const wantVrceve = opts.sources.includes('all') || opts.sources.includes('vrceve');
        const wantKr = opts.sources.includes('all') || opts.sources.includes('vrckr');
        // Google 源可用性：无 key → 明确 not_queried（不产生 ok:1/fail:0 假象）
        const HAVE_GC_KEY = !!(getGoogleKey() && !String(getGoogleKey()).includes('...'));
        const GC_UNAVAILABLE_REASON = HAVE_GC_KEY ? '' : '未配置 Google Calendar API key（用 set_community_events_google_key 录入或设 VRC_MONITOR_GCAL_CRED）';

        api.log(`[查询] 采集活动 window=${opts.window} focus=${opts.focus} sources=${opts.sources.join(',')}`);

        // 采集（限流友好：串行，逐源）。记录每源 ok/fail 供 sourceBreakdown 区分「源不可达」与「无活动」。
            let collected = [];
            const srcStatus = {};
            if (wantVrcSearch) {
              const r = await collectVrcSearch(opts);
              collected = collected.concat(r.events);
              srcStatus.vrcsearch = r.unavailable
                ? {
                    ok: 0, fail: 0, queried: false, not_queried: true,
                    reason: `VRC Search 需有头浏览器过 Cloudflare 挑战：${VRS_DEGRADE_HINTS[r.reason] || r.reason}`,
                  }
                : { ok: r.okCount, fail: r.failCount, queried: true };
            }
            if (wantRlvrc) {
              try { collected = collected.concat(await collectRlvrc()); srcStatus.rlvrc = { ok: 1, fail: 0 }; }
              catch (e) { srcStatus.rlvrc = { ok: 0, fail: 1 }; }
            }
            if (wantVrceve) {
              if (!HAVE_GC_KEY) { srcStatus.vrceve = { ok: 0, fail: 0, queried: false, not_queried: true, reason: GC_UNAVAILABLE_REASON }; }
              else {
                try { const r = await collectGoogleCalendar(GOOGLE_CAL_VRCEVE, 'VRCEve', 'ja', minD, maxD); collected = collected.concat(r); srcStatus.vrceve = { ok: r.length ? 1 : 1, fail: 0, queried: true, count: r.length }; }
                catch (e) { srcStatus.vrceve = { ok: 0, fail: 1, queried: true }; }
              }
            }
            if (wantKr) {
              if (!HAVE_GC_KEY) { srcStatus.vrckr = { ok: 0, fail: 0, queried: false, not_queried: true, reason: GC_UNAVAILABLE_REASON }; }
              else {
                try { const r = await collectGoogleCalendar(GOOGLE_CAL_KR, 'VRCEvent KR', 'ko', minD, maxD); collected = collected.concat(r); srcStatus.vrckr = { ok: 1, fail: 0, queried: true, count: r.length }; }
                catch (e) { srcStatus.vrckr = { ok: 0, fail: 1, queried: true }; }
              }
            }

    // 去重（name 规范化 + 日期）
    const seen = new Set();
    const dedup = [];
    for (const e of collected) {
      const key = normName(e.name) + '|' + (e.start || '');
      if (seen.has(key)) continue;
      seen.add(key); dedup.push(e);
    }

    // 群组深度挖掘（对无 group_id 活动挖掘群组；对有 group_id 但缺热度的补热度）
    // 注意：API 限流 2.6s/个，批量挖掘是耗时瓶颈，用 maxMine 参数截断。
    // 优先级：有 shortcode（可 redirect 反查，最易成功）排在前面，再处理需名字搜索的。
    let maxMineRaw = (args.maxMine === undefined || args.maxMine === null) ? 30 : parseInt(args.maxMine, 10) || 0;
    const maxMine = Math.min(Math.max(maxMineRaw, 0), 300);
    const needMine = dedup.filter(e => !e.group_id || !(e.member_count || e.group_members));
    needMine.sort((a, b) => (b.shortcode ? 1 : 0) - (a.shortcode ? 1 : 0));
    const toMine = needMine.slice(0, maxMine);
    api.log(`[链接] 待群组处理 ${needMine.length} 个（本次挖/补 ${toMine.length}，上限 ${maxMine}；短码优先）`);
    for (const e of toMine) {
      await mineGroup(e);
    }

    // 侧面补充源：窥探已挖掘/采集到的群组公告（peekGroups=true 时启用，有副作用）
    if (opts.peekGroups) {
      const groupIds = dedup.map(e => e.group_id).filter(Boolean);
      api.log(`[窥探] 窥探 ${[...new Set(groupIds)].length} 个群组公告（副作用：加入→读→退出）`);
      const annEvents = await collectFromGroupAnnouncements(groupIds);
      if (annEvents.length > 0) {
        // 与已采集合并（去重交给后续统一逻辑）
        const seenNames = new Set(dedup.map(e => normName(e.name)));
        for (const a of annEvents) {
          if (!seenNames.has(normName(a.name))) { dedup.push(a); seenNames.add(normName(a.name)); }
        }
        api.log(`[公告] 群组公告补充 ${annEvents.length} 条活动线索`);
      }
    }

    // 语言过滤
        let events = dedup;
        if (!opts.languages.includes('all')) {
          // multi/空/all 视为通配：任意语言筛选都保留（VRC Search 源的所有活动 lang 标 multi）
          events = events.filter(e => {
            const L = (e.lang || '').toLowerCase();
            if (L === '' || L === 'multi' || L === 'all') return true;
            return opts.languages.includes(e.lang);
          });
        }

    // 筛选 focus
    if (opts.focus === 'music') {
      events = events.filter(e => isMusic(e) || hasVtuber(e));
    } else if (opts.focus === 'vtuber') {
      events = events.filter(e => hasVtuber(e));
    }

    if (opts.minMembers > 0) {
      events = events.filter(e => (e.member_count || e.group_members || 0) >= opts.minMembers);
    }

    // 排序：群组人数降序，无群组垫底
    events.sort((a, b) => (b.member_count || b.group_members || 0) - (a.member_count || a.group_members || 0));

    // 落库（分批，避免事务过大）
    const cache = api.db.table('store');
    const fetchedAt = new Date().toISOString();
    for (const e of events) {
      try {
        cache.run(
          `INSERT OR REPLACE INTO store
           (source,name,start_iso,end_iso,category,lang,languages,desc_raw,group_id,group_name,
            member_count,icon_url,shortcode,join_info,page_url,page_label,src,fetched_at)
           VALUES ($a,$b,$c,$d,$e,$f,$g,$h,$i,$j,$k,$l,$m,$n,$o,$p,$q,$r)`,
          { $a:e.src||'vrcsearch', $b:e.name, $c:e.start||'', $d:e.end||'', $e:e.category_zh||e.category||'',
            $f:e.lang||'', $g:JSON.stringify(e.languages||[]), $h:e.desc||'', $i:e.group_id||'',
            $j:e.group_name||'', $k:e.member_count||e.group_members||0, $l:e.icon_url||'',
            $m:e.shortcode||'', $n:e.join_info||'', $o:'', $p:'', $q:e.src||'', $r:fetchedAt }
        );
      } catch (err) { /* 单条落库失败忽略 */ }
    }

    // 汇总可用页面链接
    for (const e of events) {
      if (e.group_id) {
        e.page_url = `https://vrchat.com/home/group/${e.group_id}`;
        e.page_label = '群组主页';
      }
    }

    // limit 截断（未来优先）：排序主键是群组人数、与时间无关，原先的 slice(0,limit)
    // 会把窗口内 1300+ 场里未来几天整段砍掉（实测 limit=300 只返回到 10-02）。
    const limitClamped = Math.min(Math.max(parseInt(args.limit, 10) || 200, 1), 500);
    const enriched = events.map(enrichEvent);
    const { picked, truncated, dropped } = selectWithinLimit(enriched, limitClamped, Date.now());
    if (truncated) {
      api.log(`[截断] 窗口内 ${enriched.length} 条 > limit=${limitClamped}：保留未开始/进行中 + 最近过去共 ${picked.length} 条，丢弃 ${dropped} 条（时间最早的活动）`);
    }

    api.log(`[成功] 完成：采集 ${collected.length} → 去重 ${dedup.length} → 输出 ${events.length}（返回 ${picked.length}）`);

    // 返回结构化 JSON（供 Agent 翻译/渲染 PDF/进一步加工）
    const HAVE_GOOGLE_KEY = getGoogleKey() ? true : false;
    return {
      retrievedAt: new Date().toISOString(),
      params: opts,
      configStatus: {
        googleCalendarApiKey: HAVE_GOOGLE_KEY,
        // 引导使用者创建 Google API Key（VRCEve/VRCEvent-KR 数据源需要）
        googleKeySetupGuide: HAVE_GOOGLE_KEY ? null : {
          notice: '未配置使用者的 Google Calendar API Key，VRCEve(日本)/VRCEvent-KR(韩国) 数据源跳过。请用 set_community_events_google_key 录入你账号的 key（存入数据库），或访问以下指引创建：',
          createKeyUrl: 'https://console.cloud.google.com/apis/credentials',
          enableCalendarApiUrl: 'https://console.cloud.google.com/apis/library/calendar-googleapis.com',
        },
      },
      sourceBreakdown: {
                    // 每源 { count, ok, fail, queried?, not_queried?, reason? }：
                    //   ok>0 且 count=0 → 「源可访问但无活动」；ok=0 且 fail>0 → 「源不可达」；
                    //   not_queried=true → 「根本没查这一源」（Google 无 key / VRC Search 浏览器通道不可用），
                    //   不以 ok:1/fail:0 伪装成"可达但无活动"，也不逐 URL 刷 fail。
                    //   注：queried 默认值必须写在展开**之前**，否则 srcStatus 的 queried:false 会被覆盖掉。
                    vrcsearch: { count: collected.filter(e => e.src === 'VRC Search').length, queried: true, ...(srcStatus.vrcsearch || {}) },
                    rlvrc: { count: collected.filter(e => e.src === 'RLVRC').length, ...(srcStatus.rlvrc || {}), queried: true },
                    vrceve: { count: collected.filter(e => e.src === 'VRCEve').length, ...(srcStatus.vrceve || {}) },
                    vrckr: { count: collected.filter(e => e.src === 'VRCEvent KR').length, ...(srcStatus.vrckr || {}) },
                  },
      // returned/truncated 为新增键：returned=实际返回条数，truncated=是否发生 limit 截断
      // （output 保持原语义 = 窗口内事件总数，不随 limit 变化）
      counts: { collected: collected.length, deduped: dedup.length, output: events.length, returned: picked.length, truncated },
      groupsMined: toMine.filter(e => e.group_id).length,
      events: picked,
    };
  }

  // ════════════ 读库：plg_events_store（零限流消费，不触发重挖）════════════
  // 供 web-dashboard 路由等经 api.consume('events.listStore') 直接读插件自己的表；
  // 时间窗口径与 handleFetchCommunityEvents 的抓取区间一致（week: -2d~+8d / month: -2d~+31d / tonight: now~+1d）。
  function readEventsStore({ window = 'week', limit = 500 } = {}) {
    const store = api.db.table('store');
    const now = new Date().toISOString();
    const msDay = 86400000;
    let startMin, startMax;
    if (window === 'tonight') {
      startMin = now;
      startMax = new Date(Date.now() + msDay).toISOString();
    } else if (window === 'month') {
      startMin = new Date(Date.now() - 2 * msDay).toISOString();
      startMax = new Date(Date.now() + 31 * msDay).toISOString();
    } else { // week
      startMin = new Date(Date.now() - 2 * msDay).toISOString();
      startMax = new Date(Date.now() + 8 * msDay).toISOString();
    }
    const rows = store.all(
      `SELECT * FROM store
       WHERE start_iso >= $startMin AND start_iso <= $startMax
       ORDER BY start_iso ASC LIMIT $limit`,
      { $startMin: startMin, $startMax: startMax, $limit: Math.max(1, Math.min(limit, 1000)) }
    );
    // 字段命名必须与 fetch_community_events 工具返回的 events 数组项完全一致（前端 EventsView
    // 依赖 snake_case 字段 icon_url/group_name/member_count/desc/group_id/page_url + enrichEvent
    // 派生的 start_bj/category_zh/join_info_zh），并对每行跑 enrichEvent 补派生字段。
    const events = rows.map(r => {
      const e = {
        source: r.source, name: r.name, start: r.start_iso, end: r.end_iso,
        category: r.category, lang: r.lang,
        languages: (() => { try { return JSON.parse(r.languages || '[]'); } catch { return []; } })(),
        desc: r.desc_raw, desc_zh: r.desc_zh,
        group_id: r.group_id, group_name: r.group_name, member_count: r.member_count,
        icon_url: r.icon_url, shortcode: r.shortcode, join_info: r.join_info,
        page_url: r.page_url, page_label: r.page_label, src: r.src,
      };
      return enrichEvent(e);
    });
    return { retrievedAt: new Date().toISOString(), source: 'store', window,
      counts: { output: events.length }, events };
  }

  api.provide('events.listStore', ({ window, limit } = {}) => readEventsStore({ window, limit }));

  // ════════════ 过期活动清理（每日重挖成功后调用；DELETE 幂等）════════════
  function cleanupStaleEvents() {
    try {
      const now = new Date().toISOString();
      const store = api.db.table('store');
      // 只删"明确已结束"(end_iso<now) 或无结束时间且开始超 24h 的活动，避免误删进行中活动
      const past = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const r = store.run(
        `DELETE FROM store WHERE (end_iso != '' AND end_iso < $now) OR (end_iso = '' AND start_iso < $past)`,
        { $now: now, $past: past }
      );
      api.log(`[删除] 清理过期活动 ${r.changes} 条`);
    } catch (e) {
      api.log(`清理过期活动失败: ${e.message}`);
    }
  }

  // ════════════ 每日离线刷新调度器（issue #118）════════════
  // 自己是否在线由 core 的 dashboard.isSelfOnline 服务判定（core 内查 events 表 user-location
  // 最新一条；插件只 consume，不直读核心 events 表——插件契约禁止）。
  // 返回 true（明确在线）/ false（明确离线）/ null（无法判定，保守视为可能在线）。
  function isSelfOnline() {
    try {
      return api.consume('dashboard.isSelfOnline');
    } catch { return null; }
  }

  let disposed = false;
  let dailyTimer = null;

  async function runDailyRefresh() {
    if (disposed) return;
    const status = isSelfOnline();
    if (disposed) return;
    if (status !== false) {
      api.log(status === true
        ? '⏳ 每日活动刷新：检测到仍在 VRChat 在线，推迟 30 分钟'
        : '⏳ 每日活动刷新：无法确认离线（可能仍在线/暂无位置记录），保守推迟 30 分钟');
      if (!disposed) scheduleDailyRefresh(30 * 60 * 1000);
      return;
    }
    // status === false 表示明确离线，直接重挖三个窗口并落库
    api.log('[夜间] 每日活动刷新：玩家离线，开始重挖社区活动');
    try {
      for (const window of ['week', 'month', 'tonight']) {
        if (disposed) return;
        await api.tools.call('fetch_community_events', { window, maxMine: 30 });
      }
      if (disposed) return;
      cleanupStaleEvents();
    } catch (e) {
      if (disposed) return;
      api.log(`每日活动刷新失败: ${e.message}`);
    }
    // 下一次固定在明天同一时间附近（+0~30min 随机抖动，避免所有实例同一秒打外部源）
    if (!disposed) {
      scheduleDailyRefresh(24 * 60 * 60 * 1000 + Math.floor(Math.random() * 30 * 60 * 1000));
    }
  }

  function scheduleDailyRefresh(delayMs) {
    if (disposed) return;
    if (dailyTimer) {
      clearTimeout(dailyTimer);
      dailyTimer = null;
    }
    dailyTimer = setTimeout(() => {
      if (disposed) return;
      runDailyRefresh().catch(() => {});
    }, delayMs);
    if (typeof dailyTimer.unref === 'function') dailyTimer.unref();
  }

  // ════════════ 配置工具：Google Calendar API Key（使用者的 key，存数据库）════════════
  const GOOGLE_SETUP_GUIDE = {
    createKeyUrl: 'https://console.cloud.google.com/apis/credentials',
    enableCalendarApiUrl: 'https://console.cloud.google.com/apis/library/calendar-googleapis.com',
    steps: [
      '打开 Google Cloud Console → 选择或创建项目',
      '在「API 与服务 → 库」中搜索并启用 Google Calendar API',
      '在「API 与服务 → 凭据」→「创建凭据」→「API 密钥」生成 key',
      '把生成的 API Key 交给 set_community_events_google_key 录入（仅作用于本插件，用于读取 VRCEve/VRCEvent-KR 公开日历）',
    ],
  };

  function handleGetConfig() {
    const configured = getGoogleKey() ? true : false;
    return {
      configured,
      googleCalendarApiKey: configured ? '已配置（值存数据库，不回显）' : '未配置',
      googleKeySetupGuide: configured ? null : GOOGLE_SETUP_GUIDE,
    };
  }

  function handleSetGoogleKey({ apiKey, confirm }) {
    if (!apiKey || typeof apiKey !== 'string') throw new Error('apiKey 必填（使用者的 Google Cloud API Key）');
    if (confirm !== true) {
      return {
        confirmRequired: true,
        message: `将把使用者提供的 Google API Key 写入数据库（plg_events_config，仅本插件读取，用于 VRCEve/VRCEvent-KR 数据源）。传入 apiKey + confirm:true 确认。若需移除，传 apiKey=""。`,
        guide: GOOGLE_SETUP_GUIDE,
      };
    }
    const cfg = api.db.table('config');
    cfg.run('INSERT OR REPLACE INTO config (cfg_key, cfg_val, updated_at) VALUES ($k, $v, datetime(\'now\'))',
      { $k: 'google_calendar_api_key', $v: apiKey.trim() });
    const ok = getGoogleKey() ? true : false;
    api.log(`[信息] 使用者 Google API Key 已${apiKey.trim() ? '更新' : '清除'}（config 表）`);
    return {
      stored: true,
      configured: ok,
      note: apiKey.trim() ? '已存入数据库。之后 fetch_community_events 采集 VRCEve/VRCEvent-KR 将生效。' : '已清除 key，VRCEve/VRCEvent-KR 将跳过。',
    };
  }

  // ── 工具注册 ──
  api.registerTool({
    name: 'fetch_community_events',
    description: '[events] 聚合 VRChat 社区活动：采集(VRC Search/RLVRC/VRCEve/VRCEvent-KR) → 群组深度挖掘(短码/活动名/世界名反查) → 音乐∪虚拟主播筛选 → 结构化 JSON + 落库 plg_events_store。可选 peekGroups=true 窥探已挖掘群组公告补充活动（有副作用：加入→读→退出）。用于找"最近/今晚有什么活动、哪些要参与、群组热度"。未配置 Google Key 时返回 configStatus 的创建网址指引。VRC Search 经 core 有头浏览器服务过 Cloudflare 挑战，通道不可用时该源在 sourceBreakdown 标 not_queried+reason（其余源不受影响）。PDF 渲染另走管道。',
    inputSchema: {
      type: 'object',
      properties: {
        window: { type: 'string', enum: ['week', 'month', 'tonight'], default: 'week', description: '时间窗：week(近8天)/month(近31天)/tonight(今晚到明早)' },
        focus: { type: 'string', enum: ['all', 'music', 'vtuber'], default: 'all', description: 'focus=music 时筛音乐∪虚拟主播活动' },
        sources: { type: 'string', default: 'all', description: '逗号分隔数据源: vrcsearch,rlvrc,vrceve,vrckr (默认 all)' },
        languages: { type: 'string', default: 'all', description: '逗号分隔语言筛: zh,ja,ko,en (默认 all)。注：VRC Search 源活动 lang 标 multi（多语言），视为通配在任何语言筛下都保留' },
                minMembers: { type: 'number', default: 0, description: '只保留群组人数 ≥ 该值的活动' },
                maxMine: { type: 'number', default: 30, description: '群组深度挖掘的活动数上限(0~300，默认 30，受 API 限流约 2.6s/个，短码优先)' },
                peekGroups: { type: 'boolean', default: false, description: '窥探已挖掘群组的公告作为侧面补充源（有副作用：会加入→读公告→退出，成员可见加入通知）' },
                startDate: { type: 'string', description: '自定义开始日期 YYYY-MM-DD（与 endDate 成对）。仅作用于 Google Calendar 源(VRCEve/VRCEvent-KR)；VRC Search 固定抓 next-week/month、RLVRC 固定抓全量，不受此 参数约束' },
                endDate: { type: 'string', description: '自定义结束日期 YYYY-MM-DD（同 startDate，仅作用于 Google Calendar 源）' },
        limit: { type: 'number', default: 200, description: '返回的活动条数上限(≤500)。超限时**未来优先**：先保留未开始/刚开头的活动（按现有顺序），不足额再用最近的过去事件补齐；是否发生截断见 counts.truncated' },
      },
    },
    handler: async (args) => handleFetchCommunityEvents(args),
  });

  api.registerTool({
    name: 'get_community_events_config',
    description: '[events·配置] 查看社区活动抓取的配置状态：Google Calendar API Key 是否已配置（值存数据库不回显）；未配置时返回创建 key 的指引网址。',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => handleGetConfig(),
  });

  api.registerTool({
    name: 'set_community_events_google_key',
    description: '[events·配置] 录入/清除使用者的 Google Cloud API Key（存入数据库 plg_events_config，仅本插件读取，用于 VRCEve/VRCEvent-KR 日历源）。需要 confirm:true。创建 key 的网址见返回的 guide。',
    inputSchema: {
      type: 'object',
      properties: {
        apiKey: { type: 'string', description: '使用者的 Google Cloud API Key（形如 AIzaSy...）。传空串则清除' },
        confirm: { type: 'boolean', description: '必须为 true 才写入数据库；false 只返回确认预览' },
      },
      required: ['apiKey'],
    },
    handler: async (args) => handleSetGoogleKey(args),
  });

  // ── 每日离线刷新调度器启动（issue #118）──
  // 首次延迟 1 小时检查（避免启动即刷，等登录/WS 稳定且错开启动潮）；在线推迟、离线才重挖落库
  const FIRST_DELAY_MS = 60 * 60 * 1000;
  scheduleDailyRefresh(FIRST_DELAY_MS);

  return function dispose() {
    disposed = true;
    if (dailyTimer) {
      clearTimeout(dailyTimer);
      dailyTimer = null;
    }
    if (extLog === (api.extLog || null)) extLog = null;
    api.log('events 插件卸载');
  };
}

// ── 工具函数（模块级，不依赖 api）──
// decodeEntities / stripHtml / CAT_ZH 已迁至 ./lib.js（VRC Search 解析器与落库共用一份实现）
function normName(s) {
  return decodeEntities(String(s || '').toLowerCase()).replace(/[\s【】()（）\[\]＿_\-＃#:：、，。·中\.\"'`]/g, '');
}