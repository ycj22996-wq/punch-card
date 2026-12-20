'use strict';
const http = require('node:http');
const https = require('node:https');
// ⭐⭐ v0.21.1：PIN 的失败计数与锁定（持久化 + 会话标识 + 来源 + 总闸 + 恢复）。
const pinlock = require('./lib/pinlock');

const config = require('./lib/config');
const dbmod = require('./lib/db');
const auth = require('./lib/auth');
const backup = require('./lib/backup');
const { createRouter, match, makeContext, readBody, parseBody, parseMultipart, safeNext, isGatewayReq } = require('./lib/http');
const { translator } = require('./lib/i18n');
const { layout, esc, shopBlock, ownerNotice, setTheme, themeName } = require('./lib/view');
const registerPublic = require('./lib/routes-public');
const registerStaff = require('./lib/routes-staff');
// ⭐ 机器可读出口（只读 JSON，给店主的脚本 / 跑在他自己机器上的 AI）—— §3.1g.5 出口②
const registerApi = require('./lib/api');
const shopfront = require('./lib/shopfront');
const ownership = require('./lib/ownership');

// ⭐ 属主必须在开库之前定下来。
//   先把 /data 改成店主的属主，再降权，最后才开库 ——
//   顺序反了的话，punchcard.db-wal / -shm 还是 root 属主。
//   任何一步失败都只告警（见 lib/ownership.js），app 照常起。
const ownershipResult = ownership.apply(config);

const db = dbmod.open(config);
const t = translator(config);

// ⭐ 界面语言可以运行时换（店主在设置页点一下就生效，不用重启容器）。
//   优先级：**店里存过的 > 安装时选的（PUNCHCARD_LOCALE）**。
//   ⛔ 只认已发布的语言（英语／简体中文）—— 印尼语那份没人校对过，不拿它当"验证过的文案"用出去。
const savedLocale = dbmod.getSetting(db, 'locale', '');
if (savedLocale) {
  config.locale = savedLocale;
  t.setLang(savedLocale, config.market);
  process.stdout.write(`[punchcard] 界面语言来自店里设置: ${savedLocale}\n`);
}

// ⭐⭐ 界面风格也可以运行时换（店主在设置页点一下就生效，不用重启容器）。
//   优先级：**店里存过的 > 安装时给的（PUNCHCARD_THEME）> 默认 base（现在的样子）**。
//   ⛔ base ＝ 现在线上这一版，一个字节都不变 ⇒ 没选过的店跟以前一模一样。
const savedTheme = dbmod.getSetting(db, 'ui_theme', '');
const theme = setTheme(savedTheme || process.env.PUNCHCARD_THEME || 'base');
if (theme !== 'base') {
  process.stdout.write(`[punchcard] 界面风格: ${theme}\n`);
}

// ⭐⭐⭐ v0.21.4（作者 2026-12-02 拍板）：**开发方 Pi 地址由 app 包下发，店主改不了**。
//   ⛔ v0.21.3 以前它是 settings 表里一个店员后台的输入框：店主改成自己的地址，
//      订阅费就进了店主的口袋。
//   ⭐ 现在显示的一律是包里那一个（lib/config.js 的 devPiAddress）；
//      这里顺手把店里手填过的旧值**覆盖掉**，免得库里还留着"这是我们店收订阅费"
//      的地址在那儿（那张地址是开发方的，不是店的 —— 留着只会误导）。
if (config.devPiAddress) {
  const oldAddr = String(dbmod.getSetting(db, shopfront.KEY_PI_ADDR, '') || '').trim();
  if (oldAddr && oldAddr !== config.devPiAddress) {
    dbmod.setSetting(db, shopfront.KEY_PI_ADDR, config.devPiAddress);
    process.stdout.write('[punchcard] 开发方 Pi 地址已由 app 包覆盖（店里手填过的旧地址作废）\n');
  }
}
const router = createRouter();

// 自动备份：启动时补一次，之后按间隔跑。⛔ 只写本地文件，不出网。
backup.start(db, config);

const SESSION_HOURS = 12;

/* ---------------------------------------------- 登录失败限速与锁定（v0.21.1） */
// ⭐⭐⭐ 为什么必须有这一段（2026-11-22 用 Claude-BugHunter 的 hunt-brute-force 查出来的）：
//   店员 PIN 是数字，而**发布端口绑在 0.0.0.0:18080**（店内局域网）——
//   顾客的手机就在同一个 Wi-Fi 上 ⇒ 任何顾客都能打 /login。
//   没有限速，一段脚本几十分钟就能把 PIN 猜出来 ⇒ 拿到**全店顾客**的
//   姓名／手机号／邮箱／社交账号 ＋ 到店记录 ＋ 整库导出。
//   这份名单是店主唯一的资产、⛔ 没有第二个副本 —— 被猜出来＝全没了。
//
// ⭐⭐ v0.21.1：整段搬进了 **lib/pinlock.js**（安全约束第 2 条、第 4 条）。
//   ① **服务端持久化**：失败记录写在数据库的 settings 里（零新表、零迁移）⇒ 重启还在。
//   ② **会话标识**：服务端签发的、带 HMAC 签名的尝试 id（HttpOnly cookie）
//      ⇒ 客户端**造不出**合法的 ⇒ 换 cookie 换不出一个"新身份"。
//      （它只作辅助 —— 真正的底座是来源计数与总闸。）
//   ③ **可信代理的来源信息**：直连用 socket 地址（内核给的）；经网关才读 X-Forwarded-For。
//   ④ **总闸**：所有来源加起来也有上限 ⇒ 就算标识与来源都被绕开，猜测速率仍然有界。
//   ⑤ **恢复**：**PIN 对上了永远放行**（锁定只挡猜错的）；**登录成功就把失败记录清掉**
//      ⇒ 店主成功登录一次，状态就复位了 —— 这是给店主的安全恢复通道，不需要任何额外操作。
//
// ⭐⭐ **本地/局域网那条路一点没变**：店主的正确 PIN 永远进得去，
//    失败计数只挡"乱猜"，不挡"记得自己 PIN 的人"。

/* ---------------------------------------------------------------- helpers */

function isSetup() {
  return !!dbmod.getSetting(db, 'pin_hash');
}

function currentSession(ctx) {
  const token = ctx.cookies.pc_session;
  if (!token) return null;
  const row = db.prepare('SELECT token, expires_at FROM sessions WHERE token = ?').get(token);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    ctx.clearCookie('pc_session');
    return null;
  }
  return { token: row.token };
}

function requireStaff(ctx) {
  return currentSession(ctx);
}

function shopName() {
  return dbmod.getSetting(db, 'store_name', config.storeName || '') || '';
}

/**
 * 店主自己写的那两段（欢迎词 + 小店介绍）—— 顾客第一屏显示。
 * ⭐ 存在 settings 表里，跟着店走（换机器、重装都还在），⛔ 不在 .env 里。
 */
function shopInfo() {
  return {
    shop: shopName(),
    welcome: dbmod.getSetting(db, 'welcome_message', ''),
    intro: dbmod.getSetting(db, 'shop_intro', ''),
  };
}

/* ----------------------------------------------------------------- routes */

// 健康检查：容器 healthcheck 打这里。数据在不在、schema 对不对，一并报出来。
router.get('/healthz', (ctx) => {
  let customers = null;
  let visits = null;
  try {
    customers = db.prepare('SELECT COUNT(*) AS n FROM customers').get().n;
    visits = db.prepare('SELECT COUNT(*) AS n FROM visits').get().n;
  } catch (e) {
    ctx.json({ ok: false, error: String(e && e.message) }, 500);
    return;
  }
  ctx.json({
    ok: true,
    service: 'punchcard',
    schema: dbmod.SCHEMA_VERSION,
    locale: t.locale,
    market: config.market,
    setup: isSetup(),
    pi_enabled: config.piEnabled,
    // 只报「有没有绑上」，不报用户名本身 —— healthz 是公开端点。
    pi_store_bound: config.piEnabled && !!config.piUsername,
    record_amounts: config.recordAmounts,
    backup_enabled: config.backupEnabled,
    customers,
    visits,
  });
});

// 首页：顾客和店员共用一屏，两个入口。
//
// ⭐ 2026-11-09 重新排版（作者看了说「下面太空了」）：
//   1) 店名摆出来 —— 顾客扫进来第一眼得知道这是哪家店；
//   2) 「入会」变成唯一的主行动（整行实心大按钮），店员入口降级成最底下的小字链接
//      —— 原来两个按钮平级并排，顾客会点错，店员也会点错；
//   3) 下面补「店主自己写的那两段」（欢迎词 + 小店介绍）—— 空白用它填。
router.get('/', (ctx) => {
  if (!isSetup()) { ctx.redirect('/setup'); return; }
  const info = shopInfo();
  // ⭐⭐ v0.26.0（作者 2026-12-14 23:0x 定的路线 **C**）：**统一入口页**长在**现有**的 `/` 上。
  //   ⛔ **不新增路由** —— 公网网关只放行固定那几条顾客路由，新路径会直接 404。
  //   ⛔ **不造 pi:// 深链、不伪造包名/证书指纹/App ID** ⇒ 只给官方下载链接，让顾客自己用 Pi Browser 打开。
  //   ⛔ 纯 HTML（零脚本）⇒ 顾客页那条「零脚本」承诺不动。
  //   ⛔ 不写「用 Pi 登录换好处」；这里只陈述「Pi 用户可以留个 Pi 用户名」（事实）。
  //   ⛔ Pi 层关着时（config.piEnabled = false）⇒ 整块不出现（「拔掉就要真的拔掉」）。
  //   ⭐ 判据与 v0.24.0 同一套：服务端看 User-Agent 里有没有 pibrowser（照抄 Pi 门户自己的口径）。
  const homeFromPi = !!config.piEnabled && /pibrowser/i.test(
    String((ctx.req && ctx.req.headers && ctx.req.headers['user-agent']) || '')
  );
  const piBrowserCard = config.piEnabled ? (
    '<div class="card">'
    + '  <h2>' + esc(homeFromPi ? t.home_pi_in_title : t.home_pi_browser_title) + '</h2>'
    + '  <p class="hint">' + esc(homeFromPi ? t.home_pi_in_body : t.home_pi_browser_body) + '</p>'
    + (homeFromPi ? '' : '  <p class="hint"><a href="https://minepi.com/pi-browser/" rel="noopener noreferrer" target="_blank">' + esc(t.home_pi_browser_link) + '</a></p>')
    + '</div>'
  ) : '';
  // ⭐⭐ v0.27.0（作者 2026-12-15 00:0x：「顾客入口两个入会通道」）：**第二个通道 —— 有 Pi 用户名的人**。
  //   ⛔ 不做成第二个大按钮：主行动永远只有一个（2026-11-09 作者自己定的排版纪律）。
  //   ⛔ 只说「被认出来」——⛔ 不写好处/折扣/换；⛔ Pi 层关着 ⇒ 整块不出现（「拔掉就要真的拔掉」）。
  const piChannelCard = config.piEnabled ? (
    '<div class="card">'
    + '  <h2>' + esc(t.home_pi_channel_title) + '</h2>'
    + '  <p class="hint">' + esc(t.home_pi_channel_body) + '</p>'
    + '  <p class="hint"><a href="/join?pi=1">' + esc(t.home_pi_channel_btn) + '</a></p>'
    + '</div>'
  ) : '';
  const body = [
    // ⭐⭐ 店主自己写的那句福利文案 —— 顾客扫码进来**第一眼**就看到（作者 2026-11-21）。
    shopfront.promoBlock(t, db, dbmod),
    shopBlock(t, info, { name: true, text: false }),
    '<div class="card">',
    '  <a class="big" href="/join">' + esc(t.join_title) + '</a>',
    '  <p class="hint" style="margin-top:.8rem">' + esc(t.join_intro) + '</p>',
    '</div>',
    // ⭐⭐ v0.27.0：**两个入会通道**（普通 ＋ 有 Pi 用户名的）—— 入口上就摆出来。
    piChannelCard,
    // ⭐⭐ v0.26.0：Pi Browser 指引卡（排在主行动「入会」之后 —— 主行动永远第一）。
    piBrowserCard,
    shopBlock(t, info, { name: false }),
    // ⭐ 店主自己的社交账号/链接 —— 顾客第一屏就能看到「这家店怎么找你」。
    shopfront.shopSocialsBlock(t, db, dbmod),
    // ⭐⭐ v0.21.0：公网上（经网关）**不摆店员入口** ——
    //   经网关时店员侧整个关着（见上面 PUBLIC_PATHS），摆一个点过去必然 404 的链接
    //   ＝ 给顾客一条死路（这一版之前，首页上就有一个这样的死链）。
    //   ⭐ 直连（店里本机／局域网）照旧摆着 —— 那是店主进自己后台的路。
    '<p class="foot">'
    + (ctx.gateway ? '' : '<a href="/login">' + esc(t.login_title) + '</a> &middot; ')
    + '<a href="/privacy">' + esc(t.privacy_link) + '</a>'
    // ⭐⭐ v0.35.1（2026-12-15 发版尾段的公网回读抓到的）：**首页页脚也要有「使用条款」** ——
    //   条款页 v0.35.0 就有、也是公开可开的，但**从店面第一屏走不到**（只有入会页／会员页／隐私政策页有那个链接）
    //   ⇒ 顾客想看条款，得先猜到隐私政策那一页去。⛔ 不加新路由，只加一个链接。
    + ' &middot; <a href="/terms">' + esc(t.terms_link) + '</a></p>'
  ].join('\n');
  ctx.html(layout(t, { title: t.app_name, body }));
});

// 一次性设置：店名 + 店员 PIN。
router.get('/setup', (ctx) => {
  if (isSetup()) { ctx.redirect('/'); return; }
  const body = `
<div class="card">
  <h1>${esc(t.setup_title)}</h1>
  <p class="hint">${esc(t.setup_intro)}</p>
</div>
${ownerNotice(t)}
<form method="post" action="/setup" class="card">
  <div class="field">
    <label for="shop_name">${esc(t.shop_name)}</label>
    <input id="shop_name" name="shop_name" type="text" value="${esc(config.storeName || '')}" placeholder="${esc(t.shop_name_ph)}" required>
  </div>
  <div class="field">
    <label for="pin">${esc(t.pin)}</label>
    <input id="pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" minlength="6" maxlength="8" placeholder="${esc(t.pin_ph)}" required>
    <p class="hint">${esc(t.pin_hint)}</p>
  </div>
  <div class="field">
    <label for="pin2">${esc(t.pin2)}</label>
    <input id="pin2" name="pin2" type="password" inputmode="numeric" pattern="[0-9]*" minlength="6" maxlength="8" required>
  </div>
  <button type="submit">${esc(t.setup_submit)}</button>
</form>`;
  ctx.html(layout(t, { title: t.setup_title, body }));
});

router.post('/setup', (ctx) => {
  if (isSetup()) { ctx.redirect('/'); return; }
  const name = String(ctx.body.shop_name || '').trim().slice(0, 80);
  const pin = String(ctx.body.pin || '').trim();
  const pin2 = String(ctx.body.pin2 || '').trim();

  const error = (msg) => {
    ctx.html(layout(t, {
      title: t.setup_title,
      body: `<div class="card"><div class="err">${esc(msg)}</div></div>
        <p class="foot"><a href="/setup">${esc(t.common_back)}</a></p>`,
    }), 400);
  };

  if (!name) return error(t.shop_name + ' — ' + t.common_none);
  // ⭐ v0.12.2：最少 6 位 —— 4 位 PIN 在店内局域网里是能猜的（顾客就在同一个 Wi-Fi 上）。
  if (!/^[0-9]{6,8}$/.test(pin)) return error(t.pin + ' — ' + t.pin_ph);
  if (pin !== pin2) return error(t.pin2);

  const now = dbmod.nowIso();
  dbmod.setSetting(db, 'store_name', name);
  dbmod.setSetting(db, 'pin_hash', auth.hashPin(pin));
  dbmod.setSetting(db, 'recall_days', '30');
  dbmod.setSetting(db, 'setup_at', now);

  ctx.redirect('/login');
});

// 店员登录
router.get('/login', (ctx) => {
  if (!isSetup()) { ctx.redirect('/setup'); return; }
  const next = safeNext(ctx.query.get('next')) || '';
  const body = `
<div class="card">
  <h1>${esc(t.login_title)}</h1>
  <p class="hint">${esc(t.login_intro)}</p>
</div>
<form method="post" action="/login" class="card">
  ${next ? `<input type="hidden" name="next" value="${esc(next)}">` : ''}
  <div class="field">
    <label for="pin">${esc(t.pin)}</label>
    <input id="pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" required autofocus>
  </div>
  <button type="submit">${esc(t.login_submit)}</button>
</form>`;
  ctx.html(layout(t, { title: t.login_title, body }));
});

router.post('/login', (ctx) => {
  if (!isSetup()) { ctx.redirect('/setup'); return; }
  const pin = String(ctx.body.pin || '').trim();
  const hash = dbmod.getSetting(db, 'pin_hash', '');
  // ⭐⭐ v0.12.2 / v0.21.1：先把 PIN 验了，再看是不是被限速了。
  //   ⭐⭐ **PIN 对上了照样放行** —— ⛔ 别把店主自己锁在门外
  //   （手一抖连错十次，不该换来十五分钟进不去自己的名单）。
  const okPin = auth.verifyPin(pin, hash);
  // ⭐⭐ v0.21.1：会话标识（服务端签名的，客户端伪造不了）＋ 来源信息。
  //   ⭐ 这两样只是**辅助维度** —— 真正的底座是 pinlock 里的**持久化计数与总闸**。
  const att = pinlock.attemptId(ctx, config.dataDir);
  const src = pinlock.sourceKey(ctx);
  if (!okPin) {
    // 错一次记一次（持久化在数据库的 settings 里 ⇒ 重启还在）。
    const c = pinlock.recordFailure(db, dbmod, att.id, src);
    pinlock.audit(ctx, config.dataDir, att.id, src, c);
    // 三道闸：同一个标识 / 同一个来源 / 全店总闸 —— 任意一道到顶就回 429。
    const locked = c.perId >= pinlock.MAX_PER_ID
      || c.perSource >= pinlock.MAX_PER_SOURCE
      || c.global >= pinlock.MAX_GLOBAL;
    if (locked) {
      // 这台设备先歇一会儿 —— 一段脚本几十分钟就能把 PIN 猜出来。
      ctx.html(layout(t, {
        title: t.login_locked_title,
        body: `<div class="card"><div class="err">${esc(t.login_locked_body)}</div></div>
          <p class="foot"><a href="/">${esc(t.common_back)}</a></p>`,
      }), 429);
      return;
    }
    const next = safeNext(ctx.body.next) || '';
    ctx.html(layout(t, {
      title: t.login_title,
      body: `<div class="card"><div class="err">${esc(t.login_wrong)}</div></div>
        <form method="post" action="/login" class="card">
          ${next ? `<input type="hidden" name="next" value="${esc(next)}">` : ''}
          <div class="field"><label for="pin">${esc(t.pin)}</label>
          <input id="pin" name="pin" type="password" inputmode="numeric" required autofocus></div>
          <button type="submit">${esc(t.login_submit)}</button>
        </form>`,
    }), 401);
    return;
  }
  // ⭐⭐ v0.21.1：**登录成功 ⇒ 把失败记录清掉** —— 店主的恢复通道。
  //   （正确 PIN 永远进得去；进来一次，锁定状态就复位了。）
  pinlock.clearFailures(db, dbmod);
  const token = auth.newToken();
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_HOURS * 3600 * 1000);
  db.prepare('INSERT INTO sessions (token, created_at, expires_at, label) VALUES (?, ?, ?, ?)')
    .run(token, now.toISOString(), expires.toISOString(), 'staff');
  ctx.setCookie('pc_session', token, { maxAge: SESSION_HOURS * 3600 });
  ctx.redirect(safeNext(ctx.body.next) || '/staff');
});

router.post('/logout', (ctx) => {
  const s = currentSession(ctx);
  if (s) db.prepare('DELETE FROM sessions WHERE token = ?').run(s.token);
  ctx.clearCookie('pc_session');
  ctx.redirect('/');
});

/* ------------------------------------------------------- 业务路由模块 */

const deps = { db, config, t, dbmod, auth, isSetup, currentSession, requireStaff, shopName, shopInfo };
registerPublic.register(router, deps);
registerStaff.register(router, deps);
registerApi.register(router, deps);

/* ------------------------------------------------------------------
   ⭐⭐⭐ v0.21.0：公网入口的边界 —— **经网关进来的请求只放行顾客侧**。
   ------------------------------------------------------------------
   依据（全部是对正在跑的网关镜像 v2.0.0 取证得来的，不是推测）：

   ① 网关**硬切断 cookie**（proxy.mjs）：请求进来的 cookie 被删掉，
      app 回的 Set-Cookie 也被删掉。
      ⇒ 走公网时店主的登录态**根本建不起来**（PIN 输对了也拿不到 session）。
      ⇒ 公网上的「店员后台」不是一个"能用但有风险"的页面，是一个**用不了**的页面。
   ② 既然用不了，就没有理由把它挂在公网上 ⇒ 一律关掉（404）。
   ③ 好处很实在：店主的**顾客名单、导出、设置、机器可读 API** 一个都不会出现在公网上；
      公网上唯一的入口是顾客页（入会／会员码／隐私政策）。
   ④ 店员只走**店里本机／局域网**那条路（http://<本机>:18080）—— cookie 在那里是通的。
      （另外 /healthz 也不放行：它会报顾客数与到店数，那是店主的数据，不该公开。）

   ⭐ 这就是「公开入口」的准确含义：**顾客不用登录就能进** —— 仅此而已。
      ⛔ 对外**不写**「已接入 PiNet」：PiNet 是主网 Pi App 的机制，我们走的是 SoloHost 的公开入口。
   ------------------------------------------------------------------ */
const PUBLIC_PATHS = [
  /^\/$/,
  /^\/join$/,
  /^\/join\/recover$/,
  /^\/m\/[^/]+$/,
  /^\/m\/[^/]+\/area$/,
  // ⭐⭐ v0.32.0：顾客自己记一次到店（打卡）—— 跟 pi-name / area 一个级别（只认会员 token）。
  //   ⛔ 漏了这条 ⇒ 经网关时这一屏 404（v0.31.0 就栽在这一条上）。
  /^\/m\/[^/]+\/checkin$/,
  // ⭐⭐ v0.33.0：会员页上「今天一题」那个 POST —— 顾客侧的路，跟 checkin 一个级别。
  //   ⛔ 漏了这条 ⇒ 经网关时答完题一点就 404（v0.31.0 就栽在这一条上）。
  /^\/m\/[^/]+\/quiz$/,
  // ⭐⭐ v0.34.0：会员页上「记忆翻牌玩完记成绩」那个 POST —— 顾客侧的路，跟 quiz 一个级别。
  //   ⛔ 漏了这条 ⇒ 经网关时玩完一点就 404（v0.31.0 就栽在这一类上）。
  /^\/m\/[^/]+\/score$/,
  /^\/m\/[^/]+\/booking$/,
  /^\/m\/[^/]+\/nocontact$/,
  /^\/m\/[^/]+\/delete$/,
  // ⭐⭐ v0.31.1：会员页上顾客**自己报 Pi 名字**那个 POST —— 顾客侧的路，跟 area/nocontact 同一类。
  //   ⛔ 忘了登记 ⇒ 经网关时点一下就 404（v0.31.0 就栽在这儿，公网回读抓到的）。
  /^\/m\/[^/]+\/pi-name$/,
  // ⭐⭐ D1：会员页上「我的福利」那两个 POST（顾客自己说收下 / 这次先不要）—— 顾客侧的路，跟 checkin / quiz 一个级别。
  //   ⛔ 漏了这条 ⇒ 经网关时顾客点一下就 404（v0.31.0 就栽在这一类上）。
  /^\/m\/[^/]+\/perk\/confirm$/,
  /^\/m\/[^/]+\/perk\/decline$/,
  /^\/privacy$/,
  // ⭐⭐ v0.35.0：服务条款页 —— 商店页上那个「Terms of service」指向它。
  //   ⛔ 漏了这条 ⇒ 经网关时这一屏 404（v0.31.0 就栽在这一类上）。
  /^\/terms$/,
  /^\/pi-note$/,
  // ⭐⭐ v0.31.1：Pi 科普屏（知识库那一屏）—— 顾客侧可公开看。
  //   ⛔ 忘了登记 ⇒ 经网关时 404（v0.31.0 就栽在这儿，公网回读抓到的）。
  /^\/pi-about$/,
  /^\/shop-payment-code$/,
  /^\/card\.vcf$/,
];

function isPublicPath(p) {
  return PUBLIC_PATHS.some((re) => re.test(p));
}

/* ------------------------------------------------------------------
   ⭐ v0.21.3 的「公网可播的演示片 /demo.mp4」已按作者 2026-11-30 的要求**整个撤掉**：
   评委看 demo 视频走 YouTube 就行，app 不再挂片子。
   （当时那一版的结论留在这里备查：YouTube 对**未登录**会话会偶发
     「请登录，以便我们确认你不是聊天机器人」的墙，且国内网络根本到不了 YouTube；
     片子也**不是 faststart**、隧道实测只有 33KB/s ⇒ 自建镜像并不比 YouTube 好走。
     真要再做这一块，先解决「小体积 + faststart + 带宽」三件事，别直接搬片子。）
   ------------------------------------------------------------------ */

/* ------------------------------------------------------------------
   ⭐ v0.21.2：可选的「网关那边到底发了什么头」诊断（**默认关**）。
   ------------------------------------------------------------------
   为什么要有它：会员册要支持「带 Pi 账号的访客在入会页自动显示账号」，
   但**平台今天不透传任何 Pi 身份头** ⇒ 我们只能靠**实测**知道
   「Pi 浏览器打开这个页面时，到底往 app 发了什么」。
   （网关把客户端的原始头原样转发 ⇒ 浏览器发的都会到达 app。）

   ⭐ 打开方式：容器环境变量 `PUNCHCARD_DEBUG_HEADERS=1`。
   ⛔ 记什么：**头名 + 每个头的长度**；另外把「看起来像用户名的」那几个头
      的**值**单独打出来（x-pi-user / x-pi-username / x-pi-account），
      以及 `x-pi-identity` 解开后的用户名（只解 payload，不打签名）。
   ⛔ **绝不记** cookie 的值、Authorization 的值、签名的值 ⇒ 只记它们的名字与长度。
   ⭐ 这个开关默认关 ⇒ 正式装机不会产生任何这类日志。
   ------------------------------------------------------------------ */
const DEBUG_VALUE_HEADERS = ['x-pi-user', 'x-pi-username', 'x-pi-account'];

function maskLen(v) {
  return '<' + String(v == null ? '' : v).length + '>';
}

function debugHeaders(ctx, url) {
  const h = ctx.req.headers || {};
  const names = Object.keys(h).sort();
  const lens = names.map((n) => n + '=' + maskLen(h[n]));
  const shown = [];
  for (const n of DEBUG_VALUE_HEADERS) {
    if (h[n]) shown.push(n + '="' + String(h[n]).slice(0, 64) + '"');
  }
  // x-pi-identity 是个 base64url 的 {u,exp} ⇒ 只把里面的用户名解出来（不打签名）。
  if (h['x-pi-identity']) {
    try {
      const p = JSON.parse(Buffer.from(String(h['x-pi-identity']), 'base64url').toString('utf8'));
      if (p && p.u) shown.push('x-pi-identity.username="' + String(p.u).slice(0, 64) + '"');
      if (p && p.exp) shown.push('x-pi-identity.exp=' + String(p.exp));
    } catch (e) { shown.push('x-pi-identity=<解不开>'); }
  }
  const cookieNames = String(h.cookie || '').split(';').map((s) => s.trim().split('=')[0]).filter(Boolean);
  process.stderr.write('[debug-headers] ' + ctx.req.method + ' ' + url.pathname
    + ' headerNames=[' + names.join(',') + ']'
    + ' headerLens=[' + lens.join(' ') + ']'
    + ' shown=[' + shown.join(' ') + ']'
    + ' cookieNames=[' + cookieNames.join(',') + ']'
    + '\n');
}

/* ------------------------------------------------------------------
   ⭐⭐ v0.21.6（作者 2026-12-01）：**本店公网顾客入口 —— app 自己认出来**。
   ------------------------------------------------------------------
   起因：店主问「设置里怎么不显示公网地址」。
   以前只有 join_url（店内局域网）那个手填框 ⇒ 柜台二维码指向局域网地址，
   顾客只有站在店里 Wi-Fi 上才打得开。

   ⭐ 实测依据（2026-12-01，在这台机器上抓的真实请求头）：
     经网关的请求里 app 能看到 `x-forwarded-host`（= 本节点公网域名）与
     `x-forwarded-proto`（= https），
     但**网关把 /apps/<slug> 前缀剥掉了、而且没有任何头带原始路径**
     ⇒ 公网地址 = https://<x-forwarded-host>/apps/<本 app 的 slug>，
        而 slug 是**所有安装者都一样**的常量（见 lib/config.js 的 appSlug）。
   ⇒ 所以：**只要有一次经网关的请求**（顾客扫码 / 任何公网访问），app 就知道自己的公网入口，
     不用店主抄地址。

   ⭐ 自检：认出来之后，后台打一次**自己的公网隐私政策页**（GET /privacy）
     —— 不带任何顾客数据、不带任何凭据 ⇒ 通了才算数（public_base_verified=1）。
     万一平台改了 slug 形式，自检过不了 ⇒ 设置页就不显示它 ⇒ 不会给店主一个打不开的地址。
   ⛔ 私网/直连请求（店里那台机器自己）**不触发**这套逻辑 ⇒ 不给局域网地址乱拼公网。
   ------------------------------------------------------------------ */
const PUBLIC_BASE_KEY = 'public_base';
const PUBLIC_BASE_VERIFIED_KEY = 'public_base_verified';
let verifyingPublicBase = '';

function publicBaseFromCtx(ctx) {
  const h = (ctx.req && ctx.req.headers) || {};
  const host = String(h['x-forwarded-host'] || '').trim();
  if (!host || !config.appSlug) return '';
  const proto = String(h['x-forwarded-proto'] || 'https').split(',')[0].trim() || 'https';
  return `${proto}://${host}/apps/${config.appSlug}`;
}

function verifyPublicBase(base) {
  let u;
  try { u = new URL(`${base}/privacy`); } catch (e) { return; }
  try {
    const req = https.request({
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname,
      method: 'GET',
      timeout: 8000,
    }, (res) => {
      res.resume();
      try { dbmod.setSetting(db, PUBLIC_BASE_VERIFIED_KEY, res.statusCode === 200 ? '1' : '0'); } catch (e) { /* ignore */ }
    });
    req.on('error', () => { try { dbmod.setSetting(db, PUBLIC_BASE_VERIFIED_KEY, '0'); } catch (e) { /* ignore */ } });
    req.on('timeout', () => { req.destroy(); try { dbmod.setSetting(db, PUBLIC_BASE_VERIFIED_KEY, '0'); } catch (e) { /* ignore */ } });
    req.end();
  } catch (e) { /* ignore */ }
}

function rememberPublicBase(ctx) {
  const base = publicBaseFromCtx(ctx);
  if (!base) return;
  let stored = '';
  try { stored = String(dbmod.getSetting(db, PUBLIC_BASE_KEY, '') || ''); } catch (e) { return; }
  if (stored === base) return;
  try {
    dbmod.setSetting(db, PUBLIC_BASE_KEY, base);
    dbmod.setSetting(db, PUBLIC_BASE_VERIFIED_KEY, '');
  } catch (e) { return; }
  if (verifyingPublicBase === base) return;
  verifyingPublicBase = base;
  setTimeout(() => verifyPublicBase(base), 50);
}

/**
 * ⭐⭐ v0.28.0：**公网前缀** —— 已自检过才给。
 *
 * public_base = https://<host>/apps/<slug>，其中 `/apps/<slug>` 这一段就是前缀。
 * ⭐ public_base_verified=1 的含义是：app 真的 GET 过 <public_base>/privacy 并拿到 200
 *   ⇒ 这个前缀是**被证实过的**（不是猜的、不是照抄文档的）。
 * ⇒ 经网关时，站内链接可以写成 /apps/<slug>/xxx —— 从根路径起算，
 *   跟浏览器地址栏末尾有没有斜杠**完全无关**。
 *
 * ⛔ 没自检过（刚装上、还没探通）⇒ 返回 '' ⇒ 退回 v0.21.0 的相对路径。
 * ⛔ 直连（局域网／本机／离线）⇒ 根本不调这个函数 ⇒ 一个字节都不动。
 */
function publicPrefixFromSettings() {
  try {
    const verified = String(dbmod.getSetting(db, PUBLIC_BASE_VERIFIED_KEY, '') || '').trim();
    if (verified !== '1') return '';
    const base = String(dbmod.getSetting(db, PUBLIC_BASE_KEY, '') || '').trim();
    if (!base) return '';
    const u = new URL(base);
    const p = String(u.pathname || '').replace(/\/+$/, '');
    return p && p !== '/' ? p : '';
  } catch (e) {
    return '';
  }
}

/* ----------------------------------------------------------------- server */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  // ⭐⭐ v0.28.0：经网关时算一次**公网前缀**（只读 settings，很便宜）；直连不算 ⇒ 一个字节都不动。
  //   没自检过（public_base_verified != 1）⇒ 空串 ⇒ 退回 v0.21.0 的相对路径。
  const publicPrefix = isGatewayReq(req) ? publicPrefixFromSettings() : '';
  const ctx = makeContext(req, res, url, { publicPrefix });

  try {
    // ⭐⭐ v0.21.6：经网关的请求里带着本节点的公网域名 ⇒ app 顺手把自己的
    //   公网顾客入口认出来（店主不用手抄地址）。⛔ 私网/直连不触发。
    if (ctx.gateway) rememberPublicBase(ctx);
    // ⭐ v0.21.2：诊断开关（默认关）—— 只在经网关的请求上打一行"浏览器到底发了什么头"。
    if (ctx.gateway && process.env.PUNCHCARD_DEBUG_HEADERS === '1') debugHeaders(ctx, url);
    // ⭐⭐ v0.21.0：经网关 ⇒ 只放行顾客侧（店员后台／设置／导出／API 一律关掉）。
    //   ⭐ 直连（局域网／本机）**不受影响** —— 店员照旧用本机那条路。
    if (ctx.gateway && !isPublicPath(url.pathname)) {
      ctx.html(layout(t, { title: t.app_name, body: '<div class="card">404</div>' }), 404);
      return;
    }
    // ⭐ 先匹配路由、再读请求体 —— 因为**每个端点的请求体上限不一样**
    //   （店主上传收款码图片的那个口要放得大一点）。
    const hit = match(router, req.method, url.pathname);
    if (!hit) {
      ctx.html(layout(t, { title: t.app_name, body: '<div class="card">404</div>' }), 404);
      return;
    }
    ctx.params = hit.params;

    if (req.method === 'POST') {
      const buf = await readBody(req, hit.maxBody);
      const ct = String(req.headers['content-type'] || '');
      // ⭐ 上传文件走 multipart：普通字段和文件字段分开拿。
      //    ⛔ 文件**不落盘** —— 字节直接进数据库，所以不存在路径穿越。
      if (/multipart\/form-data/i.test(ct)) {
        const mp = parseMultipart(buf, ct);
        ctx.body = mp ? mp.fields : Object.create(null);
        ctx.files = mp ? mp.files : Object.create(null);
      } else {
        ctx.body = parseBody(buf, ct);
        ctx.files = Object.create(null);
      }
    }

    await hit.handler(ctx);
  } catch (err) {
    const msg = String((err && err.message) || err);
    process.stderr.write(`[error] ${req.method} ${url.pathname}: ${msg}\n`);
    if (!res.headersSent) {
      ctx.html(layout(t, { title: t.app_name, body: `<div class="card"><div class="err">${esc(msg)}</div></div>` }), 500);
    } else {
      res.end();
    }
  }
});

server.listen(config.port, config.listenAddr, () => {
  const addr = `${config.listenAddr}:${config.port}`;
  process.stdout.write(`[punchcard] listening on ${addr}\n`);
  process.stdout.write(`[punchcard] data dir: ${config.dataDir}\n`);
  process.stdout.write(`[punchcard] locale: ${config.locale} market: ${config.market}\n`);
  process.stdout.write(`[punchcard] pi_enabled: ${config.piEnabled}  record_amounts: ${config.recordAmounts}\n`);
  process.stdout.write(`[punchcard] pi_store_bound: ${config.piEnabled && !!config.piUsername}\n`);
  process.stdout.write(`[punchcard] backup: ${config.backupEnabled ? config.backupDir : 'off'}\n`);
  process.stdout.write(`[punchcard] data owner: uid=${config.uid} gid=${config.gid} ` +
    `${ownershipResult.dropped ? '(已降权)' : ownershipResult.applied ? '(属主已改，未降权)' : '(未改)'}\n`);
});

function shutdown(sig) {
  process.stdout.write(`[punchcard] ${sig}, closing\n`);
  server.close(() => {
    try { db.close(); } catch {}
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
