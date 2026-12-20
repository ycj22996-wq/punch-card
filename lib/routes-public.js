'use strict';

const auth = require('./auth');
const qr = require('./qr');
const { baseUrl } = require('./http');
const { layout, esc, shopBlock } = require('./view');
const { methodLabel } = require('./i18n');
// ⭐⭐ v0.31.0：Pi 科普知识库（一份内容，多处引用；⛔ 店员端没有编辑入口）。
const pifacts = require('./pifacts');
const shopfront = require('./shopfront');
const contacts = require('./contacts');
const privacy = require('./privacy');
// ⭐⭐ v0.35.0：服务条款（公开页 /terms）—— 商店页上那个「Terms of service」指向它。
const terms = require('./terms');
// ⭐⭐ v0.21.1：访客的 Pi 身份 —— **只认服务端验证过的**（见 lib/piidentity.js 的注释）。
const { verifiedPiUser } = require('./piidentity');
// ⭐⭐ v0.21.0：判断「是不是店里局域网那个地址」。
const { isLanUrl } = require('./lan');
// ⭐⭐ v0.12.0：顾客自助权（看得见自己被记了什么 ＋ 能自己提要求）。
const time = require('./time');
// ⭐⭐ v0.33.0：会员页的「我的记录」（这个月／这一周／名次）＋ 两个小游戏。
const insights = require('./insights');
const weekmod = require('./week');
const quiz = require('./quiz');
// ⭐⭐ v0.34.0：游戏**归核心功能**（不再挂在 Pi 身份层下）＋ **给游戏记成绩**。
const scores = require('./scores');
// ⭐⭐ v0.33.0：记忆翻牌的样式（纯 CSS 画卡面，零图像额度）。
const minigame = require('./minigame');
const { CSS_GAME } = minigame;
// ⭐⭐ v0.36.0：反应速度的样式（纯 CSS 画方框，零图像额度）。
const reaction = require('./reaction');
const { CSS_REACTION } = reaction;
const backup = require('./backup');
const deleted = require('./deleted');
// ⭐⭐ v0.13.0：预约（顾客约一个时间来店，店主在店里看到这份待办）。
const booking = require('./booking');
// ⭐⭐ v0.13.2：联系人卡片（顾客一键把店存进手机通讯录）。
const contactcard = require('./contactcard');

// 顾客侧：入会页 + 会员页。全是公开的，不需要店员 PIN。
// 顾客给的只有店名、联系方式（手机／邮箱／社交账号，任意几样）和「同意被联系」这一项勾选。

/** 建一个会员。顾客自助入会、店员代登记走的是同一段 ——
 *  ⭐ 口径必须一致，不能各写一份（各写一份必然漂）。
 */
function createCustomer(db, dbmod, auth, opts) {
  const name = String(opts.name || '').trim().slice(0, 80);
  const consent = !!opts.consent;
  // ⭐⭐ v0.21.0：顾客自报的 Pi 用户名（**不验证**，只当线索用）。
  //   这一列本来就存在（customers.pi_username，schema v2 就有），
  //   店员档案页也早有「Pi 用户名」那张卡 ⇒ 这里只是让**顾客自己也能填**。
  const piUsername = String(opts.piUsername || '').trim().slice(0, 64);
  const raw = { phone: opts.phone, email: opts.email, social: opts.social };
  const items = contacts.parseAll(raw);
  const phones = items.filter((c) => c.kind === 'phone');
  const emails = items.filter((c) => c.kind === 'email');
  const token = auth.newMemberToken();
  const shortCode = auth.newShortCode();
  const now = dbmod.nowIso();
  // ⭐ 镜像列：第一个手机号（**给人看的形式** —— 顾客写了 + 就带 +）
  //   ＋ 邮箱串。联系方式的**原样**在 contacts 表里（value 列），
  //   **比对键**（norm）是纯数字 —— 带不带 + 是同一个人。
  const firstPhone = phones.length ? contacts.phoneDisplay(phones[0]) : null;
  const emailStr = emails.length ? emails.map((e) => e.value).join(',') : null;
  db.prepare(
    'INSERT INTO customers (member_token, short_code, phone, emails, display_name, pi_username, '
    + 'contact_consent, consent_at, created_at, member_kind) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(token, shortCode, firstPhone, emailStr, name || null, piUsername || null,
    consent ? 1 : 0, consent ? now : null, now,
    // ⭐⭐ 三档会员（schema 11）：**报了 Pi 用户名 ⇒ π会员**（自报，店主要能改）。
    //   ⛔ 其余一律默认档 'gold' —— 顾客页只显示他自己那一档，不列三档阶梯。
    piUsername ? 'pi' : 'gold');
  const row = db.prepare('SELECT id FROM customers WHERE member_token = ?').get(token);
  const id = Number(row.id);
  // ⭐ 联系方式整份写进新表（手机／邮箱／社交，各可多个）。
  contacts.saveContacts(db, dbmod, id, raw);
  return { id, token, shortCode, phone: firstPhone, emails: emailStr, name };
}

// ⭐⭐⭐ P0-3（2026-11-13）：公开入会的最低限速。
//
// 生产端口是对店内局域网开放的（0.0.0.0:18080）—— 不限制的话，一段脚本几分钟就能
// 灌几千条垃圾会员，把店主的客名单冲烂。而这份名单是店主唯一的资产，⛔ 没有第二个副本。
//
// ⭐ 只做最低限度：单实例全局滑动窗口、内存计数、重启清零。
// ⛔ 不做按 IP 的封禁、不写进数据库、不做分布式计数 —— 那是另一档的工程量，
//    而且这台机器本来就是一个店，不是一个平台。
const JOIN_RATE_MAX = 60;          // 60 次／分钟
const JOIN_RATE_WINDOW_MS = 60 * 1000;
const joinHits = [];

/** 超限就返回 true；否则记下这一次并返回 false。 */
function joinRateExceeded(now = Date.now()) {
  while (joinHits.length && joinHits[0] <= now - JOIN_RATE_WINDOW_MS) joinHits.shift();
  if (joinHits.length >= JOIN_RATE_MAX) return true;
  joinHits.push(now);
  return false;
}

// 这家店收什么钱 —— 顾客页上显示。
// ⛔ 只是显示：app 不碰钱、不接任何支付接口、不下单、不代收。
//    选项来自安装表单的 PUNCHCARD_COLLECTION_METHODS（市场包给的这家店的子集）。
function paymentBlock(config, t) {
  const methods = Array.isArray(config.collectionMethods) ? config.collectionMethods : [];
  if (!methods.length) return '';
  const items = methods.map((m) => `<li>${esc(methodLabel(t, m))}</li>`).join('');
  return `
<div class="card">
  <h2>${esc(t.pay_title)}</h2>
  <ul class="paylist">${items}</ul>
  <p class="hint">${esc(t.pay_hint)}</p>
</div>`;
}

/**
 * ⭐⭐ v0.21.0：店员那一侧该用哪个地址（给店员扫的那个码要指向它）。
 *
 * 优先级：店主填的「本店地址」（join_url，多半是局域网那个）
 *        → 当前这次访问的地址（它本身是局域网的话）。
 * ⭐ 两个都不是局域网地址 ⇒ 返回空串：
 *   宁可不给那个码，也不要给一个店员**打不开、登不进去**的码
 *   （顾客那一屏本来就有短码，店员手输短码一样认人）。
 */
function staffBaseUrl(ctx, deps) {
  const configured = String(deps.dbmod.getSetting(deps.db, 'join_url', '') || '').trim().replace(/\/+$/, '');
  if (configured && isLanUrl(configured)) return configured;
  const cur = baseUrl(ctx);
  if (isLanUrl(cur)) return cur;
  return '';
}

function register(router, deps) {
  const { db, t, shopName } = deps;

  /* --------------------------------------- 联系人卡片（v0.13.2，作者 2026-11-24） */

  // 顾客点「保存到通讯录」时拿到的那个 .vcf。
  //
  // ⭐⭐ 零出网：这份文件是**本店自己那台机器**现拼出来的文本，不经过任何第三方。
  // ⛔ 里只有店主自己的东西：店名、会员名称、店主的预约电话、店主的社交账号。
  //    不放价格、不放折扣、不放积点、不放任何顾客信息、不放任何内部话术。
  // ⭐ 顾客不用手打：姓名和电话已经填好，备注里是会员名称。
  router.get('/card.vcf', (ctx) => {
    const shop = shopName();
    const member = shopfront.memberLabel(db, deps.dbmod, shop);
    const phone = shopfront.bookingPhone(db, deps.dbmod);
    const socials = shopfront.shopSocials(db, deps.dbmod)
      .map((line) => shopfront.socialLinkItem(line))
      .filter((it) => it && (it.isKv || (it.href && /^(https?:\/\/|tel:|mailto:)/i.test(it.text))))
      .map((it) => ({ label: it.label, value: it.text, href: it.href || '', platform: it.platform || '' }));
    const vcf = contactcard.build({ shop, member, phone, socials });
    const base = String(shop || 'contact').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'contact';
    ctx.res.writeHead(200, {
      'Content-Type': 'text/vcard; charset=utf-8',
      // ⭐ RFC 5987：文件名带中文（店名）时用 filename*，同时留一个 ASCII 兜底。
      'Content-Disposition': `attachment; filename="contact.vcf"; filename*=UTF-8''${encodeURIComponent(base)}.vcf`,
      'Cache-Control': 'no-store',
    });
    ctx.res.end(vcf);
  });

  router.get('/join', (ctx) => {
    const shop = shopName();
    // ⭐ 会员名称（v0.13.2）：店主给自己那套会员体系起的名字，没起就用店名。
    const member = shopfront.memberLabel(db, deps.dbmod, shop);
    // ⭐⭐ v0.21.1：这次访问**带没带「服务端验证过的」Pi 身份**。
    //   ⛔ 只认带签名的断言（服务端密钥验签）⇒ 访客自己发一个 x-pi-username **不算数**。
    //   ⚠️ 平台今天没有这个机制（网关不透传任何 Pi 身份头）⇒ ident 通常是 null
    //      ⇒ 页面上不会出现 Pi 账号卡（这是对的：没有可验证的来源就不显示）。
    const ident = verifiedPiUser(ctx.req, deps.config.piIdentitySecret);
    const piName = ident ? ident.username : '';
    // ⭐⭐ v0.24.0（作者 2026-12-14 19:4x 定的）：**这一页是不是「从 Pi 里进来的」**。
    //   判据＝User-Agent 里带 pibrowser —— ⭐ Pi 自己的门户就是这么判的
    //   （`navigator.userAgent.toLowerCase().includes("pibrowser")`），我们照抄那个口径，
    //   ⭐ 而且**在服务端判**（不用加 JS、动 CSP）。
    //   ⛔ 判据只是「他是从 Pi 里打开这一页」，**不等于「他有 Pi 身份」**（我们自己不核实）。
    //   ⛔ 所以这一版里**不出现任何好处／折扣** —— Pi 一变通行证就完了（峰会禁词区）。
    //   ⭐ 它给的是「情绪价值」：被这家店欢迎、被感谢、店里认得他 —— 不换任何东西。
    //   ⛔ 还要 Pi 层开着才认这条路：Pi 关了 ⇒ 整条 Pi 路径**不存在**
    //     （「拔掉就要真的拔掉」：连欢迎卡都不出现，更不会多出一个 Pi 账号框）。
    const fromPi = !!deps.config.piEnabled && /pibrowser/i.test(
      String((ctx.req && ctx.req.headers && ctx.req.headers['user-agent']) || '')
    );
    // ⭐⭐ v0.27.0（作者 2026-12-15 00:0x：「顾客入口两个入会通道」）：
    //   **普通通道**（连 Pi 都不问）＋ **Pi 通道**（专属的 Pi 身份资料界面）。
    //   · ?pi=1 ⇒ 走 Pi 那一屏；?pi=0 ⇒ 强制普通那条；不带参数 ⇒ 自动（从 Pi 里进来的 ⇒ Pi 那一屏）。
    //   ⛔ Pi 层关着 ⇒ 整条 Pi 路径不存在（?pi=1 也退回普通那条：「拔掉就要真的拔掉」）。
    //   ⛔ 两个通道都还是零脚本的纯 HTML；⛔ 不造 pi:// 深链、不写「用 Pi 换好处」。
    const piParam = String((ctx.query && ctx.query.get('pi')) || '').trim();
    const piChannel = !!deps.config.piEnabled && (
      piParam === '1' ? true : piParam === '0' ? false : fromPi
    );
    // ⭐⭐ 顾客第一屏（作者 2026-11-09 定）：先认识这家店，再登记。
    //   柜台那张「入会二维码」指向的就是这一页 —— 所以店主写的欢迎词必须在这儿也出现，
    //   只放在首页等于写了没给顾客看。
    const body = `
${shopfront.promoBlock(t, db, deps.dbmod)}
${shopBlock(t, deps.shopInfo())}
${shopfront.bookingContactBlock(t, db, deps.dbmod, { member })}
${ident ? `<div class="card">
  <h2>${esc(t.join_pi_identity_title)}</h2>
  <div class="kv"><span>${esc(t.join_pi_username)}</span><b>${esc(ident.username)}</b></div>
  <p class="hint">${esc(t.join_pi_identity_hint)}</p>
</div>` : ''}
<div class="card">
  <h1>${esc(piChannel ? t.home_pi_channel_btn : t.join_title)}</h1>
  <p class="hint">${esc(piChannel ? t.home_pi_channel_body : t.join_intro)}</p>
  ${piChannel
      ? `<p class="hint"><a href="/join?pi=0">${esc(t.join_plain_channel_link)}</a></p>`
      : (deps.config.piEnabled ? `<p class="hint"><a href="/join?pi=1">${esc(t.join_pi_channel_link)}</a></p>` : '')}
  ${!piChannel && deps.config.piEnabled
      ? `<p class="hint"><a href="/pi-about">${esc(t.pi_about_link)}</a></p>`
      : ''}
  ${shopfront.memberBlock(t, db, deps.dbmod)}
</div>
${piChannel ? `<div class="card">
  <h2>${esc(t.join_pi_welcome_title)}</h2>
  <p class="hint">${esc(t.join_pi_welcome_body)}</p>
  <!-- ⭐⭐ v0.25.0（作者 2026-12-14 20:0x 拍板「AB 都要」）：**写明**这家店给先锋留了专属福利和折扣。
       ⭐ 措辞的边界（这几条是硬约束）：
         · 福利是**这家店自己的安排**、**店员当面给** —— 不是 Pi 的机制、不是「拿 Pi 换来的」。
         · ⛔ 不写金额、币种、币价、收益；⛔ 不写「用 Pi 登录换折扣」那类话。
         · ⛔ 顾客**看不到**店主写的那份具体内容（member_perk 只在店员端）⇒ 这里只承诺「有」，
           不承诺「是什么」—— 是什么由店主在店员端写、见面给。 -->
  <p class="hint">${esc(t.join_pi_perk)}</p>
</div>` : ''}
${paymentBlock(deps.config, t)}
<form method="post" action="/join" class="card">
  <div class="field">
    <label for="display_name">${esc(t.join_name)}</label>
    <input id="display_name" name="display_name" type="text" placeholder="${esc(t.join_name_ph)}" autocomplete="name">
  </div>
  <div class="field">
    <label for="phone">${esc(t.join_phone)}</label>
    <input id="phone" name="phone" type="tel" inputmode="tel" placeholder="${esc(t.join_phone_ph)}" autocomplete="tel">
    <p class="hint">${esc(t.join_phone_hint)}</p>
  </div>
  <!-- ⭐⭐ v0.24.0：**从 Pi 里进来的顾客**，Pi 账号那一栏**提到折叠外面、并且换成明确要账号的说法**
       （作者 2026-12-14 19:4x：「提示 pi 身份层的用户填写 pi 账号」）。
       ⭐ 用的是服务端判的「从 Pi 里打开」（UA 带 pibrowser），不是「已核验的身份」——
       所以这里**只是请他填**，不声称他已经有 Pi 账号。
       ⭐ 位置＝姓名/电话之后、「更多」之前 ⇒ 他不用点开任何东西就能填。 -->
  ${piChannel ? `
  <div class="field">
    <label for="pi_username">${esc(t.join_pi_account_label)}</label>
    <input id="pi_username" name="pi_username" type="text" maxlength="64"
           value="${esc(piName)}" placeholder="${esc(t.join_pi_account_ph)}" autocomplete="off">
    <p class="hint">${esc(t.join_pi_account_hint)}</p>
  </div>` : ''}
  <!-- ⭐ 极简（2026-11-21）：邮箱和社交账号收进折叠里。
       柜台前顾客只愿意做一件事 —— 海外主流（Square Loyalty）那边也是一个手机号框；
       想给邮箱/社交账号的人点开就能给，**自主权不减**，只是不再一上来就摆三个框。 -->
  <details class="more">
    <summary>${esc(t.join_contact_more)}</summary>
    <div class="field">
      <label for="emails">${esc(t.join_email)}</label>
      <input id="emails" name="emails" type="text" inputmode="email" placeholder="${esc(t.join_email_ph)}" autocomplete="email">
      <p class="hint">${esc(t.join_email_hint)}</p>
    </div>
    <div class="field">
      <label for="social">${esc(t.join_social)}</label>
      <input id="social" name="social" type="text" placeholder="${esc(t.join_social_ph)}" autocomplete="off">
      <p class="hint">${esc(t.join_social_hint)}</p>
    </div>
    <!-- ⭐⭐ v0.21.0：Pi 用户名（顾客自填）。
         ⭐ 放在**折叠里** ⇒ 没展开时页面一个字都不多（柜台前那个表单看起来还是老样子）。
         ⛔ 只是"顾客说的名字"：我们不验证，也不拿它做任何事（不碰钱、不判权限）。
         ⚠️ 2026-12-14 端到端验证查出的问题（**本版不改**）：Pi 层关着时这个框照样出现、
            顾客填了照样入库、照样被算成 π会员档 —— 而这一条是 v0.22.0 **有断言守着**的既有语义
            （smoke.js 第 63 节），改它＝改产品语义 ⇒ 交作者裁定，不擅自动。
            ⇒ 顺带发现隐私页的「这家店可能会记什么」清单里**一直没有这一项**（两种模式都没有），
              已按 privacy.js 自己的纪律①（只写代码里真的发生的事）补上一条。
         ⭐ v0.24.0：走 Pi 那条路进来的人，这一条**不在折叠里**（见上面那一栏）。 -->
    <!-- ⭐⭐ v0.27.0：普通通道**不再有 Pi 用户名框** —— 要报 Pi 用户名，走上面那条 Pi 通道。
         （Pi 层关着时整条 Pi 路径都不存在 ⇒ 这里同样没有。）-->
  </details>
  <div class="check">
    <input id="contact_consent" name="contact_consent" type="checkbox" value="1">
    <label for="contact_consent" style="margin:0">${esc(t.join_consent)}<br><span class="hint">${esc(t.join_consent_hint)}</span></label>
  </div>
  <button type="submit">${esc(t.join_submit)}</button>
  <p class="hint" style="margin-top:.9rem"><a href="/join/recover">${esc(t.join_find_code)}</a></p>
</form>
${shopfront.shopSocialsBlock(t, db, deps.dbmod)}
${shopfront.paymentQrBlock(t, db, deps.dbmod)}
${shopfront.piMarkBlock(t, db, deps.dbmod, deps.config)}
<p class="foot"><a href="/privacy">${esc(t.privacy_link)}</a> · <a href="/terms">${esc(t.terms_link)}</a></p>`;
    ctx.html(layout(t, { title: piChannel ? t.home_pi_channel_btn : t.join_title, body }));
  });

  router.post('/join', (ctx) => {
    const name = String(ctx.body.display_name || '').trim().slice(0, 80);
    const consent = ctx.body.contact_consent === '1' || ctx.body.contact_consent === 'on';
    // ⭐ 顾客自己选择填什么：手机 / 邮箱 / 社交账号，三样都能填多个。
    const raw = {
      phone: ctx.body.phone,
      email: ctx.body.emails || ctx.body.email,
      social: ctx.body.social || ctx.body.socials,
    };
    const items = contacts.parseAll(raw);
    // ⭐⭐ v0.21.1：Pi 用户名 —— 顾客自己填；**平台若给了「服务端验证过的」身份就预填**。
    //   ⛔ 只认带签名的断言 ⇒ 访客自己发一个 x-pi-username **不算数**（见 lib/piidentity.js）。
    //   ⭐ 顾客自报的那个与店员手工填的完全同权：**不核实、只当线索**。
    const piIdent = verifiedPiUser(ctx.req, deps.config.piIdentitySecret);
    // ⭐ 2026-12-14：这一行**本来就不看 piEnabled**（Pi 层关着时顾客填了照样存、照样算 π会员档）。
    //   实测过：那是 v0.22.0 **有断言守着**的既有语义（smoke.js 第 63 节「报了 Pi 用户名 ⇒ π会员」
    //   在 Pi 关着的实例上也跑）⇒ 改它＝改产品语义（顾客页上「你在这家店的位置」那一档会变），
    //   ⛔ 不擅自改 ⇒ 交作者裁定。可选口径见《项目方口径包》§69。
    const piUsername = String(ctx.body.pi_username || (piIdent ? piIdent.username : '')).trim().slice(0, 64);

    // ⭐⭐⭐ P0-3 ①：姓名、联系方式**至少要有一项**。
    //   全空的顾客，店员端**认不出他是谁** —— 档案页上是一行空白，
    //   事实卡、召回名单、常点全都没法用。这种会员进了名单等于没进。
    //   ⭐ **联系方式都可以不填**（顾客有权不给）—— 填了姓名就行。
    //   ⛔ 店员代登记（/staff/enroll）本来就已经拒绝空表单，两边口径一致。
    if (!name && !items.length) {
      ctx.html(layout(t, {
        title: t.join_need_title,
        body: `<div class="card">
                 <h1>${esc(t.join_need_title)}</h1>
                 <p class="hint">${esc(t.join_need_body)}</p>
                 <div class="ok">${esc(t.join_need_staff)}</div>
               </div>
               <p class="foot"><a href="/join">${esc(t.common_back)}</a></p>`,
      }), 400);
      return;
    }

    // ⭐⭐ P0-3 ②：限速放在建档之前 —— 超限的请求连库都不碰。
    //   ⭐⭐ 超限的顾客看到的是「请让店员帮你登记」，不是一句冷冰冰的 429 ——
    //   这正是对外文案里那条兜底路径（不愿连店内 Wi-Fi 的顾客，由店员手动录入）。
    if (joinRateExceeded()) {
      ctx.html(layout(t, {
        title: t.join_busy_title,
        body: `<div class="card">
                 <h1>${esc(t.join_busy_title)}</h1>
                 <p class="hint">${esc(t.join_busy_body)}</p>
                 <div class="ok">${esc(t.join_busy_staff)}</div>
               </div>
               <p class="foot"><a href="/join">${esc(t.common_back)}</a></p>`,
      }), 429);
      return;
    }

    // ⭐ 判重：**只查手机号** —— 一个号码在册就说明是同一个人。
    //   比重复用**纯数字**：同一个号带不带 + 是同一个人（老外习惯写 +1 415…）。
    //   ⛔ 邮箱、社交账号**一律不判重** —— 一家人共用一个邮箱/主页是常事，
    //     拿它当唯一键会把一家人挡在门外（这是作者的明确定位：邮箱/社交是联系方式，不是身份）。
    for (const it of items) {
      if (it.kind !== 'phone') continue;
      if (contacts.phoneInUse(db, it.norm)) {
        // ⭐ 加法队列序 3：这一页原来写的是「手机号 — 没有匹配的」，
        //   那是"查无此人"的话，可这里的情况恰恰相反 —— **他就是本店会员**。
        //   顾客扫到已有手机号却看到"没找到"，当场就走了（当场丢客）。
        //   现在告诉他"你已经是本店会员了"，并指他去店员那儿拿回会员码。
        // ⛔ 这一页**不给会员码、不给任何会员信息** —— 找回只走店员。
        ctx.html(layout(t, {
          title: t.join_already_title,
          body: `<div class="card">
                   <h1>${esc(t.join_already_title)}</h1>
                   <div class="ok">${esc(t.join_already_body)}</div>
                   <p class="hint">${esc(t.join_already_hint)}</p>
                   <div class="actions" style="margin-top:.9rem">
                     <a href="/join/recover">${esc(t.join_find_code)}</a>
                   </div>
                 </div>
                 <p class="foot"><a href="/join">${esc(t.common_back)}</a></p>`,
        }), 409);
        return;
      }
    }

    const created = createCustomer(db, deps.dbmod, auth, {
      name, consent, piUsername,
      phone: raw.phone, email: raw.email, social: raw.social,
    });

    ctx.redirect(`/m/${encodeURIComponent(created.token)}`);
  });

  // 「找回我的会员码」—— 顾客点进来之后看到的是**指路**，不是功能。
  //
  // ⛔⛔ 这一页永远不给会员码，也不查库、不收任何输入。
  //   顾客自助找回 ＝ 一个"输入手机号就返回会员码"的接口 ＝ **给撞库开一个口子**
  //   （谁拿到别人的手机号，谁就能查到别人的会员码）。这跟「顾客不注册、不登录」
  //   的红线是同一条。所以找回只有一条路：**店员**。
  //
  // ⭐ 这一页存在的意义是告诉顾客"**要带什么去找店员**"——
  //   很多时候顾客不知道要报手机号，报了姓名店员又认不准。
  router.get('/join/recover', (ctx) => {
    const shop = shopName();
    const body = `
<div class="card">
  <h1>${esc(t.join_recover_title)}</h1>
  <p class="hint">${esc(t.join_recover_body)}</p>
  ${shop ? `<div class="kv"><span>${esc(t.join_recover_shop)}</span><b>${esc(shop)}</b></div>` : ''}
</div>
<p class="foot"><a href="/join">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.join_recover_title, body }));
  });

  // 会员页：只读，只显示短码 + 给店员扫的二维码。
  // ⛔ 二维码里只有随机会员 token，没有手机号、姓名、备注。
  router.get('/m/:token', (ctx) => {
    const c = db.prepare(
      'SELECT id, member_token, short_code, display_name, contact_consent, birthday, area, member_kind, pi_username FROM customers WHERE member_token = ?'
    ).get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.join_title, body: '<div class="card">404</div>' }), 404);
      return;
    }
    // 店员扫这个码 → 打开店员入口 → 登录后直接进这个顾客的档案。
    //
    // ⭐⭐ v0.21.0：这个码是**给店员扫的**，所以它必须指向店员打得开、而且登得进去的地址。
    //   实测（2026-11-29）：经网关时 cookie 是**断的**（app 的 Set-Cookie 到不了浏览器，
    //   浏览器的 cookie 也到不了 app）⇒ 店员在公网那边**根本建不起登录态** ⇒ 扫了也白扫。
    //   ⇒ 优先用「店里那个地址」（店主填的 join_url，多半是局域网地址）；
    //      一个都用不上时**不给这个码** —— 顾客那一屏本来就有短码，店员手输短码一样认人。
    const staffBase = staffBaseUrl(ctx, deps);
    const staffUrl = staffBase
      ? `${staffBase}/staff/by-token/${encodeURIComponent(c.member_token)}`
      : '';
    // ⭐ v0.11.4：这一页上的日期按**店里那台机器的时区**折算（浏览器自动探测）。
    const tz = time.tzFromCookies(ctx.cookies);

    // ⭐⭐ v0.12.0：顾客**看得见自己被记了什么** ——
    //   四样真缺口里的第二样（原来：店主能删他，顾客自己提不出要求、
    //   也看不见自己被记了什么）。
    //   ⭐ 只在真的来过的时候才显示 —— 没来过就没有「被记了什么」这回事。
    const vrow = db.prepare(
      'SELECT COUNT(*) AS n, MAX(visited_at) AS last FROM visits WHERE customer_id = ?'
    ).get(c.id);
    const vCount = Number(vrow && vrow.n ? vrow.n : 0);
    // ⭐⭐ v0.13.3（schema 9）：生日是**顾客自己给的**，所以**让顾客看得见**（v0.12.0 的老规矩：
    //   「你看得见自己被记了什么」）。⛔ **店主的私人备注永远不出现** —— 那不是关于你的，是关于店的。
    const bday = String(c.birthday || '');
    // ⭐⭐ v0.33.0：我的记录（这一周 / 这个月 / 周名次）。
    //   ⛔ **只显示他自己那一条** —— 顾客之间互相看不到别人的名字和次数（隐私）。
    //   ⭐ 名次由店主开关（settings.rankboard，默认开）⇒ 关掉就不显示名次那几行。
    const rankOn = String(deps.dbmod.getSetting(db, 'rankboard', '1')) !== '0';
    const monthN = insights.monthVisits(db, tz, c.id);
    const weekN = weekmod.visitsInWeek(db, c.id, tz).n;
    // ⭐⭐ v0.34.0：名次改成**成绩榜**的名次（按游戏成绩排，不是按到店次数排）。
    const myRankN = rankOn ? scores.myScoreRank(db, tz, c.id) : null;
    // ⭐⭐ v0.34.0：这一周他最好的一局（步数）＋ 这周答对了几道题。
    const bestN = scores.bestScore(db, tz, c.id);
    const quizN = scores.quizHits(db, tz, c.id);
    // ⭐⭐ v0.36.0：反应速度（**独立榜** ⇒ 自己那一套名次，跟翻牌那张榜不混）。
    //   ⭐ 成绩＝毫秒数，**越小越好** ⇒ 与翻牌的「步数越少越好」同方向。
    //   ⛔ **不参与**「进前三 ⇒ 来店有安排」那句话（落盘方案 D6：避免两套「前三」语义）。
    const reactBestN = scores.bestScore(db, tz, c.id, scores.GAME_REACTION);
    const reactRankN = rankOn ? scores.myScoreRank(db, tz, c.id, scores.GAME_REACTION) : null;
    // ⭐⭐ 进了**前三** ⇒ 店员来店里当面安排（作者 2026-12-15：
    //   「周排行榜的活动，前三来店里消费有奖励」）。
    //   ⛔ 顾客只看到「店主会安排点东西」—— **具体给什么写在店员端**（跟 v0.25.0 同一套口径：
    //   福利是这家店自己的安排、店员当面给，顾客页不写内容）。
    const inTop3 = !!(myRankN && myRankN <= 3);
    const recordRows = (monthN > 0 || weekN > 0 || myRankN || bestN || quizN || reactBestN || reactRankN) ? `
  <div class="kv"><span>${esc(t.record_week)}</span><b>${weekN}</b></div>
  <div class="kv"><span>${esc(t.record_month)}</span><b>${monthN}</b></div>
  ${bestN ? `<div class="kv"><span>${esc(t.record_score)}</span><b>${esc(String(t.record_score_value).replace('{n}', () => String(bestN)))}</b></div>` : ''}
  ${quizN ? `<div class="kv"><span>${esc(t.record_quiz)}</span><b>${quizN}</b></div>` : ''}
  ${myRankN ? `<div class="kv"><span>${esc(t.record_rank)}</span><b>${esc(String(t.record_rank_value).replace('{n}', () => String(myRankN)))}</b></div>` : ''}
  ${reactBestN ? `<div class="kv"><span>${esc(t.record_react)}</span><b>${esc(String(t.record_react_value).replace('{n}', () => String(reactBestN)))}</b></div>` : ''}
  ${reactRankN ? `<div class="kv"><span>${esc(t.record_react_rank)}</span><b>${esc(String(t.record_rank_value).replace('{n}', () => String(reactRankN)))}</b></div>` : ''}
  ${inTop3 ? `<p class="hint">${esc(t.record_top)}</p>` : ''}` : '';
    const statsBlock = (vCount > 0 || bday || recordRows) ? `
<div class="card">
  <h2>${esc(t.member_self_title)}</h2>
  ${vCount > 0 ? `<div class="kv"><span>${esc(t.member_self_visits)}</span><b>${vCount}</b></div>
  <div class="kv"><span>${esc(t.member_self_last)}</span><b>${esc(time.fmtDate(vrow.last, tz))}</b></div>` : ''}
  ${bday ? `<div class="kv"><span>${esc(t.member_birthday)}</span><b>${esc(bday)}</b></div>` : ''}
  ${recordRows}
</div>` : '';

    // ⭐⭐ D1：我的福利 —— 店员安排的那一份，顾客自己说「我已到店，收下这一份」或「这次先不要」。
    //   ⛔ 顾客页源码里**不许出现** claim（任意大小写）与「领取」⇒ 表名／字段名／状态值只留在 SQL 与服务端。
    //   ⛔ 只按 customer_id 查（服务端从会员 token 解析出来的 c.id），不查全表；token 无效上面已经 404。
    //   ⛔ 没有待收下、也没有历史 ⇒ **整块不渲染**（这是现有四条整页断言不因本功能变红的前提）。
    //   ⛔ 已撤回的记录不在顾客页显示（店员端仍可查）。
    const perkPending = db.prepare(
      "SELECT id, perk_title, perk_note, arranged_at FROM perk_claims WHERE customer_id = ? AND status = 'arranged' ORDER BY id DESC LIMIT 1"
    ).get(c.id);
    const perkHistory = db.prepare(
      "SELECT id, perk_title, status, claimed_at, declined_at FROM perk_claims WHERE customer_id = ? AND status IN ('claimed','declined') ORDER BY id DESC LIMIT 3"
    ).all(c.id);
    const perkBlock = (perkPending || perkHistory.length) ? `
<div class="card">
  <h2>${esc(t.member_perk_title)}</h2>
  ${perkPending ? `<p class="hint">${esc(t.member_perk_ready)}</p>
  <div class="kv"><span>${esc(perkPending.perk_title)}</span><b>${esc(time.fmtDate(perkPending.arranged_at, tz))}</b></div>
  ${perkPending.perk_note ? `<p class="hint">${esc(perkPending.perk_note)}</p>` : ''}
  <form method="post" action="/m/${encodeURIComponent(c.member_token)}/perk/confirm">
    <input type="hidden" name="perk_id" value="${Number(perkPending.id)}">
    <button type="submit">${esc(t.member_perk_take)}</button>
  </form>
  <form method="post" action="/m/${encodeURIComponent(c.member_token)}/perk/decline">
    <input type="hidden" name="perk_id" value="${Number(perkPending.id)}">
    <button class="ghost" type="submit">${esc(t.member_perk_pass)}</button>
  </form>` : ''}
  ${perkHistory.length ? `<p class="hint">${esc(t.member_perk_history)}</p>
  ${perkHistory.map((r) => `<div class="kv"><span>${esc(r.perk_title)}</span><b>${esc(r.status === 'declined' ? t.member_perk_passed : t.member_perk_taken)} &middot; ${esc(time.fmtDate(r.status === 'declined' ? r.declined_at : r.claimed_at, tz))}</b></div>`).join('')}` : ''}
</div>` : '';

    // ⭐⭐ 顾客**提得出要求**：别联系我 / 删掉我的记录。
    //   ⛔ 「别联系我」一步就好（不可逆，但只是不联系而已，店主可以再勾回来）。
    //   ⛔ 「删掉记录」走两步（先看警告页，再确认）—— 见下面的路由。
    const selfBlock = `
<div class="card">
  <h2>${esc(t.member_self_ask_title)}</h2>
  <p class="hint">${esc(t.member_self_ask_hint)}</p>
  <form method="post" action="/m/${encodeURIComponent(c.member_token)}/nocontact">
    <button class="ghost" type="submit">${esc(t.member_self_nocontact)}</button>
  </form>
  <p class="foot"><a href="/m/${encodeURIComponent(c.member_token)}/delete">${esc(t.member_self_delete_link)}</a></p>
</div>`;

    // ⭐ 「别联系我」按完之后回到这一页（会员码还在屏幕上，顾客要拿给店员看）。
    const ncBanner = ctx.query.get('nocontact') === '1'
      ? `<div class="card"><div class="ok">${esc(t.member_self_nocontact_done)}</div></div>`
      : '';

    // ⭐⭐ v0.19.0：顾客自己填的**所在街区**（他愿意说才说；⛔ 不是详细地址）。
    //   ⭐ 放在"我被记了什么"那张卡下面 —— 都是关于他自己的信息。
    //   ⭐ 店员那边也看得见、也能替他改（店里的人听他说一句就记下）。
    const myArea = String(c.area || '');
    const areaMsg = ctx.query.get('area');
    const areaBlock = `
<div class="card">
  <h2>${esc(t.member_area_title)}</h2>
  <p class="hint">${esc(t.member_area_hint)}</p>
  <form method="post" action="/m/${encodeURIComponent(c.member_token)}/area">
    <div class="field">
      <label for="area">${esc(t.member_area_title)}</label>
      <input id="area" name="area" type="text" maxlength="${deps.dbmod.MAX_AREA_LEN}"
             value="${esc(myArea)}" placeholder="${esc(t.member_area_ph)}">
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
  ${areaMsg === '1' ? `<p class="ok">${esc(t.member_area_saved)}</p>` : ''}
  ${areaMsg === '0' ? `<p class="ok">${esc(t.member_area_cleared)}</p>` : ''}
</div>`;

    // ⭐⭐ v0.31.0（作者 2026-12-15 13:3x）：顾客**自己**报 Pi 名字。
    //
    //   为什么必须有这一块（不是装饰）：
    //     v0.27.0 之后**普通通道的入会页已经没有 Pi 用户名框了**（只有 Pi 通道那一屏有）
    //     ⇒ 一个普通顾客扫码入会后，**没有任何办法自己变成 π会员**（只能店员在后台改）
    //     ⇒ 他永远看不到 π会员那一句福利提示 ⇒ 「Pi 身份会员有福利」这条路走不通。
    //   ⛔ **自报，不核实** —— 跟入会页同一套口径（顾客说是什么就是什么，店里当线索用）。
    //   ⛔ 只在 Pi 层开着时出现（"拔掉就要真的拔掉"）。
    //   ⛔ 不碰钱、不判权限、不进事实卡、不进 CSV 导出。
    //   ⭐ 福利那句用的是**已有**的 join_pi_perk（这家店给先锋留了欢迎福利和折扣，
    //     店员当面给）—— 顾客**看不到具体是什么**（member_perk 只在店员端）。
    //     ⭐ π会员在自己的档位块下面已经看到这一句了 ⇒ 这里**只给还不是π会员的人**看，
    //       同一个人不会在同一个页面上看到两遍。
    const myPiName = String(c.pi_username || '');
    const isPiMember = (c.member_kind === 'pi' || c.member_kind === 'diamond');
    const piMsg = ctx.query.get('piname');
    const piNameBlock = `
<div class="card">
  <h2>${esc(t.member_pi_name_title)}</h2>
  <p class="hint">${esc(t.join_pi_username_hint)}</p>
  ${myPiName ? `<div class="kv"><span>${esc(t.join_pi_username)}</span><b>${esc(myPiName)}</b></div>` : ''}
  <form method="post" action="/m/${encodeURIComponent(c.member_token)}/pi-name">
    <div class="field">
      <label for="pi_username">${esc(t.join_pi_username)}</label>
      <input id="pi_username" name="pi_username" type="text" maxlength="64"
             value="${esc(myPiName)}" placeholder="${esc(t.join_pi_username_ph)}" autocomplete="off">
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
  ${isPiMember ? '' : `<p class="hint">${esc(t.join_pi_perk)}</p>`}
  ${piMsg === '1' ? `<p class="ok">${esc(t.member_pi_name_saved)}</p>` : ''}
  ${piMsg === '0' ? `<p class="ok">${esc(t.member_pi_name_cleared)}</p>` : ''}
</div>`;

    // ⭐⭐ v0.32.0：顾客自己记一次到店（打卡）之后的回执。
    //   ⛔ 只在真的记上了才提示 —— 「今天已经记过了」那句由积点块自己说。
    const checkinBanner = ctx.query.get('checkin') === '1'
      ? `<div class="card"><div class="ok">${esc(t.member_checkin_done)} ${esc(t.member_checkin_selfnote)}</div></div>`
      : '';

    // ⭐⭐ v0.33.0：两个小游戏（今天一题 ＋ 记忆翻牌）。
    //   ⭐ 答完的反馈：POST 回来带 ?quiz=<选项> ⇒ 服务端按**店里那天的日期**重新推今天的题再判一次
    //     ⇒ 同一天同一题同一顺序 ⇒ 结果是确定的。
    // ⭐⭐ v0.34.0（作者 2026-12-15 17:1x：「游戏归核心功能」）：
    //   · **不再受 Pi 身份层门控** —— 普通顾客（没有 Pi 的）照样能玩，
    //     Pi 层关掉时游戏**照旧在**（Pi 只管"被认出来"，游戏是这家店自己的东西）。
    //   · **不再藏在「更多」折叠里** —— 它是核心功能，不是一个 Pi 彩蛋。
    //   · 玩完**自动记成绩**（那个隐藏表单）⇒ 周榜按成绩排。
    const dateKey = time.fmtDate(new Date(), tz);
    const quizChoice = Number(ctx.query.get('quiz') || 0);
    const quizResult = (quizChoice >= 1 && quizChoice <= 4)
      ? quiz.gradeDaily(t, dateKey, quizChoice)
      : null;
    // ⭐ v0.34.0：成绩记上了 ⇒ 回一句「记下了」＋他这周最好的一局。
    const scoreMsg = ctx.query.get('score') || '';
    const scoreBanner = scoreMsg === 'ok'
      ? `<div class="card"><div class="ok">${esc(t.score_saved)}</div></div>`
      : (scoreMsg === 'bad'
        ? `<div class="card"><div class="ok">${esc(t.score_not_saved)}</div></div>`
        : '');
    const gamesBlock = `
${shopfront.quizBlock(t, {
    token: c.member_token, dateKey, result: quizResult, piEnabled: deps.config.piEnabled,
  })}
${shopfront.gameBlock(t, { dateKey, token: c.member_token })}
${shopfront.reactionBlock(t, { token: c.member_token })}`;

    const body = `
${ncBanner}
${checkinBanner}
${scoreBanner}
<div class="card">
  <h1>${esc(t.join_done_title)}</h1>
  <p class="hint">${esc(t.join_done_body)}</p>
  ${shopfront.memberBlock(t, db, deps.dbmod)}
  <div class="code">${esc(c.short_code)}</div>
  <p class="hint">${esc(t.member_code_hint)}</p>
  ${staffUrl ? qr.block(staffUrl, t.member_qr_hint) : ''}
</div>
${statsBlock}
${perkBlock}
${gamesBlock}
${shopfront.memberKindBlock(t, c.member_kind)}
${deps.config.piEnabled ? piNameBlock : ''}
${deps.config.piEnabled ? `<p class="hint"><a href="/pi-about">${esc(t.pi_about_link)}</a></p>` : ''}
${areaBlock}
${shopfront.bookingBlock(t, db, deps.dbmod, {
  tz,
  member: shopfront.memberLabel(db, deps.dbmod, shopName()),
  action: `/m/${encodeURIComponent(c.member_token)}/booking`,
  error: ctx.query.get('berr') || '',
  submitted: ctx.query.get('bok') === '1',
})}
${shopfront.bookingListBlock(t, db, deps.dbmod, c.id)}
${shopfront.pointsBlock(t, db, deps.dbmod, c.id, { token: c.member_token, tz })}
${shopfront.noteBlock(t, db, deps.dbmod)}
${selfBlock}
${shopfront.shopSocialsBlock(t, db, deps.dbmod)}
${paymentBlock(deps.config, t)}
${shopfront.paymentQrBlock(t, db, deps.dbmod)}
${shopfront.piMarkBlock(t, db, deps.dbmod, deps.config)}
${shopfront.officialLinksBlock(t, deps.config, db, deps.dbmod)}
<p class="foot"><a href="/privacy">${esc(t.privacy_link)}</a> · <a href="/terms">${esc(t.terms_link)}</a></p>`;
    // ⭐⭐ v0.34.0：游戏归核心功能 ⇒ 会员页**始终**带上翻牌那一行 JS（被 CSP 哈希放行）
    //   ＋ 它的纯 CSS 样式。
    //   ⛔ 这一行 JS 只做 DOM 操作 ＋ 提交那个隐藏表单（记成绩）⇒ 仍然零出网。
    // ⭐⭐ v0.36.0：再加反应速度那一行 JS ＋ 它的纯 CSS 样式（同样零出网）。
    ctx.html(layout(t, {
      title: t.member_code,
      body,
      celebrate: true,
      game: true,
      reaction: true,
      extraCss: CSS_GAME + CSS_REACTION,
    }));
  });

  /* ------------------------------- 顾客自己报 Pi 名字（v0.31.0） */

  // ⭐⭐ v0.31.0（作者 2026-12-15 13:3x）：会员页上顾客**自己**报 Pi 名字。
  //   ⛔ **自报，不核实** —— 跟入会页同一套口径（顾客说是什么就是什么，店里当线索用）。
  //   ⛔ 只认会员 token（短码不行 —— 短码是给人手输的，会被人拿到）。
  //   ⛔ Pi 层关着 ⇒ 这一条路**不存在**（"拔掉就要真的拔掉"）。
  //   ⛔ 不碰钱、不判权限、不进事实卡、不进 CSV 导出。
  //   ⭐ 规则跟店员端一样：报了 ⇒ 这一档变成 π会员；**清空不自动降级**（降级由店员做）。
  router.post('/m/:token/pi-name', (ctx) => {
    if (!deps.config.piEnabled) {
      ctx.text('not found', 404);
      return;
    }
    const c = db.prepare('SELECT id, member_token FROM customers WHERE member_token = ?').get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const raw = String(ctx.body.pi_username || '').trim().slice(0, 64);
    db.prepare('UPDATE customers SET pi_username = ? WHERE id = ?').run(raw === '' ? null : raw, c.id);
    if (raw !== '') {
      db.prepare("UPDATE customers SET member_kind = 'pi', member_kind_at = ? WHERE id = ? AND member_kind = 'gold'")
        .run(deps.dbmod.nowIso(), c.id);
    }
    ctx.redirect(`/m/${encodeURIComponent(c.member_token)}?piname=${raw === '' ? '0' : '1'}`);
  });

  /* ------------------------------- 顾客自己记一次到店（v0.32.0） */

  // ⭐⭐ v0.32.0（作者 2026-12-15 15:0x「一周的打卡签到任务」）：**顾客自己**记一次到店。
  //   为什么必须有这一块：以前到店次数**只有店员能记** ⇒ 顾客攒不了次数
  //     ⇒「这一周来够 N 次 → 店主给福利」这条机制**转不起来**（顾客没有回来的理由）。
  //   ⛔ **一天最多一次**（按店里时区算）—— 一天刷一次，攒不了假次数。
  //   ⛔ 只认会员 token（短码不行 —— 短码是给人手输的，会被人拿到）。
  //   ⛔ **自报就是自报**：写 created_by='self' ⇒ 店员那边一眼看得出这条是顾客自己记的。
  //   ⛔ 不碰钱、不判权限、不改会员档位、不进事实卡的冻结五键、不进 CSV 导出。
  //   ⛔ 幂等：client_event_id = 'self:<会员码>:<店里今天>'（那一列是 UNIQUE）
  //     ⇒ 刷新页面、连点两下都只记一次。
  router.post('/m/:token/checkin', (ctx) => {
    const c = db.prepare('SELECT id, member_token FROM customers WHERE member_token = ?').get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const tz = time.tzFromCookies(ctx.cookies);
    const today = time.fmtDate(new Date(), tz);
    const key = 'self:' + c.member_token + ':' + today;
    const dup = db.prepare('SELECT COUNT(*) n FROM visits WHERE customer_id = ? AND client_event_id = ?')
      .get(c.id, key);
    if (Number(dup && dup.n ? dup.n : 0) > 0) {
      ctx.redirect(`/m/${encodeURIComponent(c.member_token)}?checkin=already`);
      return;
    }
    const now = deps.dbmod.nowIso();
    // ⭐ INSERT OR IGNORE —— client_event_id 是 UNIQUE，连点两下不会炸。
    db.prepare(
      'INSERT OR IGNORE INTO visits (customer_id, visited_at, note, created_by, client_event_id, created_at) '
      + 'VALUES (?, ?, ?, ?, ?, ?)'
    ).run(c.id, now, null, 'self', key, now);
    ctx.redirect(`/m/${encodeURIComponent(c.member_token)}?checkin=1`);
  });

  /* ------------------------------- 今天一题（v0.33.0） */

  // ⭐⭐ v0.33.0（作者 2026-12-15 15:5x：「注册完成后，除了 pi 的知识板块，再加一两个轻量小游戏」）：
  //   会员页上的「今天一题」—— **纯服务端判分**（顾客页一个脚本都不用加）。
  //
  // ⭐ 顾客只回一个**选项序号**；题目由服务端按**店里那天的日期**重新推出来
  //   ⇒ 他点的第几个，对应的就是页面上显示的那一个（不许自己挑一道会答对的题）。
  // ⛔ 只认会员 token。
  // ⭐⭐ v0.34.0（作者 2026-12-15 17:1x「游戏归核心功能」）：
  //   **Pi 层关着时这一条路照样存在** —— 游戏是店自己的东西，不挂在 Pi 身份层下。
  // ⭐⭐ v0.34.0：答了**记一次成绩**（答对 1／答错 0；一天一次，服务端判分，不信顾客回传的）。
  router.post('/m/:token/quiz', (ctx) => {
    const c = db.prepare('SELECT id, member_token FROM customers WHERE member_token = ?').get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const choice = Number(ctx.body.choice || 0);
    if (!(choice >= 1 && choice <= 4)) {
      ctx.redirect(`/m/${encodeURIComponent(c.member_token)}`);
      return;
    }
    // ⭐⭐ v0.34.0：记一次成绩（幂等键＝日期 ⇒ 一天只记一次；先答错后答对会保留更好的那次）。
    try {
      const tz = time.tzFromCookies(ctx.cookies);
      const dKey = time.fmtDate(new Date(), tz);
      const res = quiz.gradeDaily(t, dKey, choice);
      if (res) {
        scores.save(db, deps.dbmod, {
          customerId: c.id,
          game: scores.GAME_QUIZ,
          score: res.ok ? 1 : 0,
          eid: 'q' + dKey,
          tz,
          better: true,
        });
      }
    } catch (e) {
      // 记成绩失败不许挡住答题本身（他答了，总得让他看到答案）。
      process.stderr.write('[punchcard] 记答题成绩失败：' + String(e && e.message) + '\n');
    }
    ctx.redirect(`/m/${encodeURIComponent(c.member_token)}?quiz=${choice}`);
  });

  /* ------------------------------- 记一次游戏成绩（v0.34.0） */

  // ⭐⭐ v0.34.0（作者 2026-12-15 17:1x：「给游戏记成绩，周榜按成绩排」）：
  //   记忆翻牌玩完 ⇒ 页面把**步数**交上来 ⇒ 这里记一条。
  //
  // ⭐⭐ 三道服务端校验（**不信顾客回传的数**）：
  //   ① 对数必须等于**服务端自己算出来的**那一对数（页面回传的对数不作数）；
  //   ② 步数不能低于对数（一对牌至少翻一次）、不能离谱；
  //   ③ 两次提交至少隔 3 秒、每天最多 30 次（见 lib/scores.js）。
  // ⛔ 不发奖、不做积分、不碰钱 —— 给什么是店主自己的安排。
  // ⛔ 只认会员 token（短码不行 —— 短码是给人手输的，会被人拿到）。
  // ⛔ 顾客之间互相看不到对方的成绩（顾客页只显示他自己那一条）。
  router.post('/m/:token/score', (ctx) => {
    const c = db.prepare('SELECT id, member_token FROM customers WHERE member_token = ?').get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const back = `/m/${encodeURIComponent(c.member_token)}`;
    const game = String(ctx.body.game || '');
    const tz = time.tzFromCookies(ctx.cookies);

    // ⭐⭐ v0.36.0：反应速度（毫秒数）—— 另一条校验路。
    //   ⚠️⚠️ **服务端验不了这个毫秒数是真的**（那是客户端量的）⇒ 这道闸只挡离谱值。
    //   ⭐ 上下限与页面共用同一份（lib/reaction.js 的 MIN_MS / MAX_MS）⇒ 两边永远一致。
    if (game === scores.GAME_REACTION) {
      const ms = Number(ctx.body.ms || 0);
      if (!scores.msLooksReal(ms, reaction.MIN_MS, reaction.MAX_MS)) {
        ctx.redirect(back + '?score=bad');
        return;
      }
      const r = scores.save(db, deps.dbmod, {
        customerId: c.id,
        game: scores.GAME_REACTION,
        score: Math.round(ms),
        pairs: 0,
        eid: String(ctx.body.eid || ''),
        tz,
      });
      ctx.redirect(back + '?score=' + (r.ok ? 'ok' : 'bad'));
      return;
    }

    if (game !== scores.GAME_MEMORY) {
      ctx.redirect(back + '?score=bad');
      return;
    }
    // ⭐ 对数用**服务端自己算的**（语言包里有几对就是几对）⇒ 页面回传的那个只用来对照。
    const expect = minigame.pairCount(t);
    const pairs = Number(ctx.body.pairs || 0);
    const moves = Number(ctx.body.moves || 0);
    if (!expect || pairs !== expect || !scores.movesLookReal(moves, expect)) {
      ctx.redirect(back + '?score=bad');
      return;
    }
    const r = scores.save(db, deps.dbmod, {
      customerId: c.id,
      game: scores.GAME_MEMORY,
      score: moves,
      pairs: expect,
      eid: String(ctx.body.eid || ''),
      tz,
    });
    ctx.redirect(back + '?score=' + (r.ok ? 'ok' : 'bad'));
  });

  /* ------------------------------- 所在街区（v0.19.0，作者 2026-11-28 拍板） */

  // ⭐⭐⭐ 口径：**顾客自己填**他愿意说的一带／附近地标（不是店主的"本店位置"）。
  //   ⛔ 不收详细地址 —— 只要到"一带／附近地标"这一层。
  //   ⛔ 只有会员 token 能改 —— 短码不行（短码是给人手输的，会被人拿到）。
  //   ⛔ 随时可以改、可以清空 —— 清空 = 不留。
  //   ⛔ 不进事实卡、不进机器可读卡、不进 CSV 导出（那五键是冻结契约）。
  router.post('/m/:token/area', (ctx) => {
    const c = db.prepare('SELECT id, member_token FROM customers WHERE member_token = ?').get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    // 归一化：全角空格→半角、换行→空格、连续空格→一个、最多 60 字。
    const area = deps.dbmod.normalizeArea(ctx.body.area == null ? '' : ctx.body.area);
    if (area) {
      db.prepare('UPDATE customers SET area = ? WHERE id = ?').run(area, c.id);
      process.stdout.write(`[punchcard] 顾客 #${c.id} 自己填了所在街区\n`);
    } else {
      // 空 = 顾客不想留 ⇒ 存 NULL（不是空串，这样"没填过"和"填了又清了"分得清）。
      db.prepare('UPDATE customers SET area = NULL WHERE id = ?').run(c.id);
      process.stdout.write(`[punchcard] 顾客 #${c.id} 自己清掉了所在街区\n`);
    }
    ctx.redirect(`/m/${encodeURIComponent(c.member_token)}?area=${area ? '1' : '0'}`);
  });

  /* ------------------------------- 我的福利：顾客自己说收下 / 这次先不要（D1） */

  // ⭐⭐ D1：这两条**只做条件更新** —— 受影响 0 行就静默无操作：
  //   不报错、不重复计数、不刷新任何时间字段、数据库完全不变（连「这条记录存不存在」都不泄露）。
  //   ⛔ 不做「先 SELECT 判断再 UPDATE」（竞态）。
  //   ⛔ customer_id 一律由服务端从会员 token 解析，**绝不取 body**；短码不能用于任何写操作。
  //   ⛔ 不写 visits、不改召回状态；⛔ 不做定位／时间窗／核销码 —— 这一下只是他自述「我已到店并收下」。
  const perkCustomer = (ctx) => db.prepare(
    'SELECT id, member_token FROM customers WHERE member_token = ?'
  ).get(ctx.params.token);
  const perkRowId = (ctx) => {
    const n = Number.parseInt(String((ctx.body && ctx.body.perk_id) || ''), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  router.post('/m/:token/perk/confirm', (ctx) => {
    const c = perkCustomer(ctx);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const rowId = perkRowId(ctx);
    if (rowId) {
      db.prepare(
        "UPDATE perk_claims SET status = 'claimed', claimed_by = 'customer', claimed_at = ? "
        + "WHERE id = ? AND customer_id = ? AND status = 'arranged'"
      ).run(deps.dbmod.nowIso(), rowId, c.id);
    }
    ctx.redirect(`/m/${encodeURIComponent(c.member_token)}`);
  });

  router.post('/m/:token/perk/decline', (ctx) => {
    const c = perkCustomer(ctx);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const rowId = perkRowId(ctx);
    if (rowId) {
      // ⛔ 谢绝只写 declined_at —— 不写确认人、不写确认时间（数据库 CHECK 也会拦）。
      db.prepare(
        "UPDATE perk_claims SET status = 'declined', declined_at = ? "
        + "WHERE id = ? AND customer_id = ? AND status = 'arranged'"
      ).run(deps.dbmod.nowIso(), rowId, c.id);
    }
    ctx.redirect(`/m/${encodeURIComponent(c.member_token)}`);
  });

  /* ------------------------------------------- 预约（v0.13.0，作者 2026-11-24） */

  // 顾客提交一条预约。
  //
  // ⭐ 为什么要「会员 token 才知道是谁」：预约是**给这家店**的，
  //   不记在谁名下就等于没记 —— 店主根本不知道这条预约是谁提的。
  //   会员 token 就是"我知道我是谁"的那份证据（18 字节随机），
  //   跟顾客自助删记录用的是同一套口径（短码不能用来删，短码也能用来约）。
  //
  // ⛔ 不发短信、不发邮件、不发 WhatsApp —— app 不出网。
  // ⛔ 不碰钱：没有定金、没有价格、没有付款入口。
  // ⛔ 不自动确认：写进去的状态是 requested，确认是店主的动作。
  router.post('/m/:token/booking', (ctx) => {
    const c = db.prepare('SELECT id, member_token FROM customers WHERE member_token = ?').get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const back = `/m/${encodeURIComponent(c.member_token)}`;

    // ⭐ 店主没开预约 ⇒ 这一页不接。
    if (!shopfront.bookingEnabled(db, deps.dbmod)) {
      ctx.redirect(back + '?berr=off');
      return;
    }
    // 最低限速：预约接口会写库，不限速的话一段脚本就能把店主的待办冲烂。
    if (booking.rateExceeded()) {
      ctx.redirect(back + '?berr=busy');
      return;
    }
    const tz = time.tzFromCookies(ctx.cookies);
    const v = booking.validate({
      date: ctx.body.date,
      time: ctx.body.time,
      party_size: ctx.body.party_size,
      phone: ctx.body.phone,
      note: ctx.body.note,
    }, tz);
    if (!v.ok) {
      ctx.redirect(back + '?berr=' + encodeURIComponent(v.code));
      return;
    }
    const id = booking.create(db, deps.dbmod, c.id, v.value);
    process.stdout.write(
      `[punchcard] 顾客 #${c.id} 提交预约 #${id}：${v.value.date}`
      + (v.value.time ? ' ' + v.value.time : '')
      + `（${v.value.partySize || 1} 人）\n`
    );
    ctx.redirect(back + '?bok=1');
  });

  /* ------------------------------------- 顾客自己提要求（v0.12.0，作者 2026-11-22） */

  // ⭐⭐⭐ 为什么现在能做顾客自助（以前明写「做不了」）：
  //   以前没有这个口子，是因为**没法证明顾客是谁** —— 要证明就要账号/登录，
  //   而「顾客不注册、不登录」是这条产品线的红线。
  //   ⭐ 现在多了一块证据：**会员 token**。它是 18 个随机字节（base64url），
  //     顾客入会之后只出现在**他自己**的手机上（会员页 + 给店员扫的那个码）。
  //   ⛔ 短码**不能**用来删 —— 短码是给人手输的（6 位字母数字），
  //     顾客拿到别人的短码就能删别人的记录。短码只给店员用。
  //
  // ⛔ GET 永远不删 —— 确认页只展示「要删掉什么」，删除动作只在 POST 里发生。
  // ⛔ 不做「误触即删」的一键按钮 —— 入口是页面最下面一个普通链接。

  // 顾客说「别联系我」。
  router.post('/m/:token/nocontact', (ctx) => {
    // ⭐ v0.12.1 修：这里**必须**把 member_token 一起取出来 —— 下面重定向要用它。
    //   （v0.12.0 只 SELECT 了 id ⇒ c.member_token 是 undefined ⇒ 顾客按完按钮
    //     被弹到 /m/undefined，一个 404 死页。侧效果生效了，但人看不到回话。）
    const c = db.prepare('SELECT id, member_token FROM customers WHERE member_token = ?').get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    // ⭐ 只是把「同意被联系」关掉 —— 记录一条都不删。
    //   ⭐ 关掉之后召回名单上仍然有他，但**不会给他生成话术**（那边是总闸）。
    db.prepare('UPDATE customers SET contact_consent = 0, consent_at = NULL WHERE id = ?').run(c.id);
    process.stdout.write(`[punchcard] 顾客 #${c.id} 自己关了「同意被联系」\n`);
    ctx.redirect(`/m/${encodeURIComponent(c.member_token)}?nocontact=1`);
  });

  // 顾客说「把我的记录删掉」—— 第一步：确认页（只展示，不删）。
  router.get('/m/:token/delete', (ctx) => {
    // ⭐ v0.12.1 修：member_token 必须一起取 —— 下面表单的 action 和返回链接都用它。
    //   （v0.12.0 只 SELECT 了 id ⇒ 确认页上的按钮指向 /m/undefined/delete
    //     ⇒ 顾客点「删掉」只会看到一个 404，**自助删除在界面上根本走不通**。）
    const c = db.prepare('SELECT id, member_token, display_name FROM customers WHERE member_token = ?').get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const tz = time.tzFromCookies(ctx.cookies);
    const vrow = db.prepare(
      'SELECT COUNT(*) AS n, MAX(visited_at) AS last FROM visits WHERE customer_id = ?'
    ).get(c.id);
    const body = `
<div class="card">
  <h1>${esc(t.member_self_delete_title)}</h1>
  <div class="kv"><span>${esc(t.staff_name)}</span><b>${esc(c.display_name || t.common_none)}</b></div>
  <div class="kv"><span>${esc(t.staff_visits)}</span><b>${Number(vrow && vrow.n ? vrow.n : 0)}</b></div>
  <div class="kv"><span>${esc(t.member_self_last)}</span><b>${esc(vrow && vrow.last ? time.fmtDate(vrow.last, tz) : t.common_none)}</b></div>
  <p class="hint">${esc(t.member_self_delete_warn)}</p>
</div>
<form method="post" action="/m/${encodeURIComponent(c.member_token)}/delete" class="card">
  <button type="submit">${esc(t.member_self_delete_do)}</button>
</form>
<p class="foot"><a href="/m/${encodeURIComponent(c.member_token)}">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.member_self_delete_title, body }));
  });

  // 第二步：真的删。
  router.post('/m/:token/delete', (ctx) => {
    const c = db.prepare('SELECT id, member_token, display_name FROM customers WHERE member_token = ?').get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.member_code, body: '<div class="card">404</div>' }), 404);
      return;
    }
    // ⭐ 删之前先给现状留一份备份 —— 跟店员端删人一个道理（删错了还能还回去）。
    const cfg = deps.config || {};
    if (cfg.backupEnabled) {
      try {
        backup.runBackup(db, cfg.backupDir, cfg.backupKeep);
      } catch (e) {
        process.stderr.write(`[punchcard] 顾客自助删除前备份失败: ${e && e.message}\n`);
      }
    }
    // ⭐⭐ v0.16.1：留一个墓碑 —— 顾客自己要求删掉的，**日后从备份恢复时不带回来**。
    //   （店员删的不留：删错了还能还回去，删之前那份备份就是为此留的。）
    //   ⛔ 墓碑记的是会员 token，不是手机号：顾客重新入会会拿到新 token ⇒ 不会被误伤。
    deleted.add(db, c.member_token);

    // ⭐⭐ 级联清理：visits / recalls / customer_contacts 的外键都是 ON DELETE CASCADE
    //   （lib/db.js），⛔ 不手动删子表（手动删反而会漏、还会跟外键打架）。
    db.prepare('DELETE FROM customers WHERE id = ?').run(c.id);
    process.stdout.write(
      `[punchcard] 顾客自己要求删记录：#${c.id}（${c.display_name || '?'}），连带到店/召回/联系方式一起清了\n`
    );
    const body = `
<div class="card">
  <h1>${esc(t.member_self_delete_done)}</h1>
  <p class="hint">${esc(t.member_self_delete_done_hint)}</p>
</div>`;
    ctx.html(layout(t, { title: t.member_self_delete_done, body }));
  });

  // 隐私政策（公开页）。
  //
  // ⭐⭐ 为什么它必须自带在 app 里，而不是只写一份文档挂在别处：
  //   会员册是**每家店自己装自己跑**的 —— 每家店的实例都带着这一页，
  //   页面上的店名是那家店自己的设置，读者（顾客）看到的是"这家店的政策"，
  //   而不是"某个开发者的政策"。店主换机器、重装，政策也跟着走。
  // ⛔ 公开页**不读顾客数据** —— 只读店名（settings 里那一行）。
  router.get('/privacy', (ctx) => {
    // ⭐ 语言跟着界面走：中文界面给中文，英文界面给英文（印尼语界面目前回英文）。
    const lang = t.lang === 'zh' ? 'zh' : 'en';
    const fallback = lang === 'zh' ? '本店' : 'this shop';
    const shop = String(shopName() || '').trim() || fallback;
    // ⭐ 用函数式 replace —— 店名里带 $& 之类也不会被当成替换模式。
    // ⭐ Pi 身份层关掉的时候，「关于 Pi」那一节整节不出现 —— 拔掉就要真的拔掉。
    const piSection = deps.config.piEnabled ? privacy.piSection[lang] : '';
    const body = privacy[lang].replace(/\{shop\}/g, () => esc(shop)).replace(/\{\{PI_SECTION\}\}/g, () => piSection);
    // ⭐⭐ 底部给一条「返回」（作者 2026-11-24：「隐私政策点开 你貌似漏了返回或者关闭的按钮」）。
    //   ⭐ 这一页是**唯一一条一个链接都没有**的公开页 ⇒ 顾客在手机上只能靠浏览器的返回键，
    //     在柜台触屏上（没有浏览器按键）就等于**死胡同**。
    //   ⭐ 指向 `/`（本店首页：店名 ＋ 入会按钮 ＋ 店主的欢迎词）——
    //     从入会页点进来的能回到店面，从会员页点进来的也能回到店面。
    //   ⛔ 不用 history.back()：CSP 只放行两行内联脚本（时区 ＋ 复制），加第三行要重算哈希；
    //     而且触屏一体机上"后退"可能直接退出整个 app。**一个普通链接最稳。**
    const bodyWithFoot = body
      + `<p class="foot"><a href="/">${esc(t.common_back)}</a>`
      + ` · <a href="/terms">${esc(t.terms_link)}</a></p>`;
    ctx.html(layout(t, { title: t.privacy_title, body: bodyWithFoot }));
  });

  // ⭐⭐ v0.35.0：服务条款页（公开页 /terms）。
  //
  // ⭐ 为什么要有这一页：**商店页上那个「Terms of service」需要一条真实可开的网址**
  //   （Pi Developer Portal 的 terms_of_service_url 一直是空的 ⇒ 这一版把它补上）。
  // ⭐ 正文在 lib/terms.js（独立模块，理由同 lib/privacy.js：一整篇有法律含义的文档
  //   不该埋进语言包里 —— 改它要能一眼看出改了什么）。
  // ⛔ 公开页**不读顾客数据** —— 只读店名（settings 里那一行）。
  // ⛔ Pi 身份层关掉时，「关于 Pi」那一节整节不出现 —— 拔掉就要真的拔掉。
  // ⛔ 不写金额／币种／币价；⛔ 不写「用 Pi 登录有额外好处」；⛔ 不宣称第一／唯一／最好。
  router.get('/terms', (ctx) => {
    const lang = t.lang === 'zh' ? 'zh' : 'en';
    const fallback = lang === 'zh' ? '本店' : 'this shop';
    const shop = String(shopName() || '').trim() || fallback;
    const piSection = deps.config.piEnabled ? terms.piSection[lang] : '';
    const body = terms[lang]
      .replace(/\{shop\}/g, () => esc(shop))
      .replace(/\{\{PI_SECTION\}\}/g, () => piSection);
    // ⭐ 底部两条路：「回店里」和「隐私政策」—— 服务条款和隐私政策本来就是一对。
    const bodyWithFoot = body
      + `<p class="foot"><a href="/">${esc(t.common_back)}</a>`
      + ` · <a href="/privacy">${esc(t.privacy_link)}</a></p>`;
    ctx.html(layout(t, { title: t.terms_title, body: bodyWithFoot }));
  });

  // 藏深的 π 说明页（P1-4）。
  //
  // ⭐⭐⭐ 这一页**只有一句话**：「本店支持 Pi」（作者 2026-11-16 拍板 —— 先只留这一句，
  //   看后续项目方的技术支持怎么样）。
  //   ⛔ 不写价格、不写开发者的 Pi 地址、**不写任何 Pi 收款信息**（地址／收款码／转账指引）、
  //     不引导下载、不承诺收益。
  //   ⛔ 顾客不是付款方 —— 露了价格会被误解成"顾客要付 $5"。
  router.get('/pi-note', (ctx) => {
    // ⛔ Pi 层关掉的安装上没有这一页 —— 它写的是「本店支持 Pi」，
    //   Pi 关着的时候那句话是假的。**拔掉就要真的拔掉。**
    if (!deps.config.piEnabled) {
      ctx.text('not found', 404);
      return;
    }
    const body = `
<div class="card">
  <h1>${esc(t.pi_note_title)}</h1>
  <p class="hint">${esc(t.pi_note_body)}</p>
</div>
<p class="foot"><a href="/">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.pi_note_title, body }));
  });

  // ⭐⭐ v0.31.0：**Pi 科普屏**（知识库那一屏）。
  //
  //   ⭐ 内容来自知识库：settings.pi_facts（JSON），没有就用文案包里的内置默认
  //     ⇒ **改内容不用发版**（改真机里那一条就行）。
  //   ⛔ Pi 层关掉的安装上没有这一页（"拔掉就要真的拔掉"）。
  //   ⛔ 不引任何外链、不引第三方脚本 ⇒ 这一屏仍然是零出网的。
  //   ⛔ 不写金额、不写币价、不写涨幅、不预测、不宣称第一/唯一。
  //   ⭐ 收尾那一句「还有什么想了解的？下次来店里，可以问问老板。」
  //     —— 把线上知识和线下商户连起来（作者拿来的 GPT 建议）。
  router.get('/pi-about', (ctx) => {
    if (!deps.config.piEnabled) {
      ctx.text('not found', 404);
      return;
    }
    const stored = pifacts.readStored(db, deps.dbmod);
    const items = pifacts.facts(t, t.lang, stored);
    const body = `
<div class="card">
  <h1>${esc(t.pi_about_title)}</h1>
  <p class="hint">${esc(t.pi_about_intro)}</p>
</div>
${items.map((f) => `<div class="card">
  <h2>${esc(f.title)}</h2>
  <p>${esc(f.body)}</p>
</div>`).join('\n')}
<div class="card">
  <p>${esc(t.pi_about_closing)}</p>
  <p class="hint"><a href="/join?pi=1">${esc(t.pi_about_join)}</a></p>
  <p class="foot"><a href="/">${esc(t.pi_about_back)}</a></p>
</div>`;
    ctx.html(layout(t, { title: t.pi_about_title, body }));
  });

  // 店主传的那张收款码图片（P1-5）。
  //
  // ⭐ 工具只把原图**原样吐出来**：不缩放、不叠字、不加金额、不解析内容。
  // ⛔ 这里没有二维码生成、没有金额参数、没有支付状态 —— 就一个图片出口。
  router.get('/shop-payment-code', (ctx) => {
    const dataUrl = shopfront.paymentQr(db, deps.dbmod);
    const m = dataUrl ? /^data:([^;]+);base64,([\s\S]*)$/.exec(dataUrl) : null;
    const mime = m ? (m[1] === 'image/jpg' ? 'image/jpeg' : m[1]) : '';
    if (!m || !shopfront.QR_TYPES.includes(mime)) {
      ctx.text('not found', 404);
      return;
    }
    const buf = Buffer.from(m[2], 'base64');
    ctx.blob(buf, mime);
  });
}

// ⭐ 联系方式的规范化/存取全在 contacts.js（唯一出入口）—— 这里只导出建人和注册。
module.exports = { register, createCustomer };
