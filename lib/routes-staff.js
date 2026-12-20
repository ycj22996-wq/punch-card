'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const recall = require('./recall');
const template = require('./template');
const qr = require('./qr');
const auth = require('./auth');
const backup = require('./backup');
const { greeting } = require('./greeting');
const { baseUrl, safeNext } = require('./http');
const { isLanHost } = require('./lan');
const { layout, esc, ownerNotice, CSS_SWITCH, setTheme, themeName } = require('./view');
// ⭐ P1-4~P1-7（顾客页那几块店主自己定的东西：π 标识／收款码／积点／留言）。
const shopfront = require('./shopfront');
// ⭐ 手机号规范化跟顾客侧共用同一个函数 —— 店员输的号必须跟顾客存的号
//   用同一套规则对上（顾客侧存的是"只留数字"的那一份）。
const { createCustomer } = require('./routes-public');
const contacts = require('./contacts');
// ⭐⭐ 导出留痕（作者 2026-11-22）：每次导出记一笔，文件顶部带一行事实陈述（店名＋时间＋人数）。
const exportlog = require('./exportlog');
// ⭐⭐ v0.11.4：店里那台机器的时区（浏览器自动探测 → cookie）。
//   ⛔ 不是环境变量、不是数据库里的设置项 —— 探不到就按 UTC，不会更糟。
const time = require('./time');
// ⭐⭐ v0.12.0：导入现有名单（解析在这个文件里，碰库在下面那个路由）。
const csvimport = require('./csvimport');
// ⭐⭐ v0.12.0：店员名单 + 「现在是谁在操作」（⛔ 不搞第二个 PIN、不做权限）。
const stafflist = require('./stafflist');
// ⭐⭐ v0.18.0：NFC 卡（店主买空白标签 → 把链接写进去 → 店员碰一下就认人）。
const nfcard = require('./nfcard');
// ⭐⭐ v0.32.0：「这一周」的到店次数（lib/week.js）—— 一周的打卡签到任务按它算。
const week = require('./week');
// ⭐⭐ v0.35.0：「这个月」三个数 ＋ 可截图成果卡的数据（lib/monthly.js）。
//   ⛔ 只读库、只算数：不碰钱、不判权限、不发请求、不出网、不加表。
const monthly = require('./monthly');

// ⭐⭐ v0.21.3（2026-12-02）：柜台那张二维码的**打印样式**。
//   打印／存 PDF 时**只留这一张卡片**（标题＋二维码＋说明＋地址），
//   后台的导航、退出按钮、其它卡片一律不打印 ——
//   为什么：这张卡是**打印出来贴柜台**的，整页一起打出来没法贴。
//   ⛔ 只影响打印（@media print），屏幕上什么都不变。
//   ⚠️ 手法是经典的 visibility：先把全页藏掉，再把这一块显出来。
const QR_PRINT_CSS = `
@media print {
  html, body { background: #fff !important; }
  body * { visibility: hidden !important; }
  .qr-print-root, .qr-print-root * { visibility: visible !important; }
  .qr-print-root { position: absolute !important; left: 0 !important; top: 0 !important; width: 100% !important; padding: 8mm 0 !important; }
  .qr-print-root .card { border: none !important; box-shadow: none !important; padding: 0 !important; background: #fff !important; }
  .qr-print-root .qr svg { width: 88mm !important; height: auto !important; }
  .qr-print-root .hint { color: #000 !important; }
}`;
// ⭐⭐ v0.13.0：预约（顾客约时间来店 → 店里的这份待办）。
const booking = require('./booking');
// ⭐⭐ v0.14.0：每客周期（「快该来了」）—— 按这位客人自己的到店节奏算，
//   而不是所有人共用一条固定阈值。⛔ 只加一层，不改召回名单的口径。
const cycle = require('./cycle');
// ⭐⭐ v0.16.0（B 档）：订阅锁 —— 到期后店员端只读、顾客页保留。
//   判据是**本地到期日**，Pi 层关掉的安装也照样生效（作者 2026-11-26 拍板）。
const subscription = require('./subscription');
// ⭐⭐ v0.18.0：店面数据（回头率／召回转化率／活动前后客流 ＋ 店主自己填的字段）。
//   ⛔ 只算数、只读库 —— 不发请求、不引外链（app 仍然零出网）。
const insights = require('./insights');
// ⭐⭐ v0.34.0：游戏成绩（周榜按成绩排 —— 作者 2026-12-15 17:1x）。
const scores = require('./scores');
// ⭐⭐ v0.36.1：模块目录（只声明不执行 —— 作者 2026-12-16：六条红线只留模块基础，
//   后续看情形再完善；后台至少要能显示这几个预留模块、标明暂未开发）。
const modules = require('./modules');

// ⭐⭐ v0.13.6：三个可切换的界面风格（作者 2026-11-24：「这几版都留着吧，
//   在后台做个主体切换的功能，用户自己选择喜欢的 UI 界面」）。
//   ⛔ **白名单**：只有这三个名字，别的一律当 base —— 不许把任意字符串拼进 CSS。
//   ⭐ base ＝ 现在的样子（默认）⇒ 没选过的店跟以前一模一样。
const UI_THEMES = [
  { id: 'base', labelKey: 'staff_ui_base' },
  { id: 'apple', labelKey: 'staff_ui_apple' },
  { id: 'warm', labelKey: 'staff_ui_warm' },
];

// 店员侧。全部需要店员会话。
//
// 这一层的规则：
//   - 所有数都是 SQL 算的，页面只是把它们显示出来。
//   - 话术由模板生成，店主自己复制、自己发。app 不发任何消息。
//   - ⛔ 未勾「同意被联系」的人，不生成话术 —— 只在名单上显示，并明确标出来。
//   - ⛔ Pi 层关掉的时候，Pi 相关的东西整个不出现：不是隐藏，是不加载。

/**
 * ⭐⭐ CSV **公式注入**防护（v0.12.0 顺手补的）。
 *
 *   顾客自己填的姓名、社交账号是真的会以 `=`、`+`、`-`、`@` 开头
 *   （"=1+1"、"-cmd"、"@someone"…）。导出的 CSV 在 Excel / Google Sheets 里
 *   一打开，这种格子会被**当成公式执行** —— 名单流出去一次，
 *   就等于在别人的电脑里塞了一段可执行的东西。
 *   ⭐ 防护：这种格子前面加一个单引号，表格就把它当纯文本。
 *   ⭐ 这是行业标准做法（OWASP CSV Injection）；正常格子的内容一个字都不变。
 */
const FORMULA_HEAD = /^[=+\-@\t\r]/;

/**
 * ⭐⭐ v0.13.3（schema 9）：顾客档案里店主自己那两样 —— **私人备注 ＋ 生日**。
 * ⭐⭐ v0.19.0（schema 10）：再加上**所在街区**（顾客自己填的；店员也能替他改）。
 *
 * ⛔ 私人备注**只店员可见**：顾客那一页没有、事实卡那块没有、
 *    机器可读契约没有、CSV 导出也没有 —— 它只在店里用。
 */
function customerProfile(db, id) {
  const r = db.prepare('SELECT staff_note, birthday, area, member_kind, member_perk FROM customers WHERE id = ?').get(id);
  return {
    staffNote: String((r && r.staff_note) || ''),
    birthday: String((r && r.birthday) || ''),
    area: String((r && r.area) || ''),
    // ⭐⭐ 三档会员（schema 11）：档位 ＋ 店主的「店里的待遇」（后者只有店员看得到）。
    memberKind: String((r && r.member_kind) || 'gold'),
    memberPerk: String((r && r.member_perk) || ''),
  };
}

/**
 * 熟客那四行（事实卡上就是这四行）。
 * ⭐ 店员搜到人时**直接给** —— 以前要点一次「事实卡」才看得到。
 */
function factRows(t, facts, tz) {
  if (!facts) return '';
  return `
  <div class="kv"><span>${esc(t.staff_visits)}</span><b>${facts.visits}</b></div>
  <div class="kv"><span>${esc(t.staff_last_seen)}</span><b>${facts.lastSeen ? time.fmtDate(facts.lastSeen, tz) : t.common_none}</b></div>
  <div class="kv"><span>${esc(t.staff_days_away)}</span><b>${facts.daysAway === null ? t.common_none : facts.daysAway}</b></div>
  <div class="kv"><span>${esc(t.staff_favorite)}</span><b>${esc(facts.usual || t.common_none)}</b></div>`;
}

/**
 * ⭐⭐ v0.16.0：订阅状态那一行（设置页／只读页／角标都用它）。
 * ⭐ 用函数式 replace —— 免得日期里出现 `$&` 之类被当成替换模式。
 */
function subStatusText(t, st) {
  if (!st || st.mode === 'none') return t.staff_sub_status_none;
  const d = String(st.until || '');
  if (st.mode === 'expired') return t.staff_sub_status_expired.replace('{date}', () => d);
  if (st.mode === 'today') return t.staff_sub_status_today.replace('{date}', () => d);
  return t.staff_sub_status_active.replace('{date}', () => d);
}

function csvCell(v, sep) {
  let s = v === null || v === undefined ? '' : String(v);
  const sepChar = sep || ',';
  // ⛔ 公式注入：先加前缀，再决定要不要加引号。
  if (FORMULA_HEAD.test(s)) s = "'" + s;
  // ⛔ 格里只要出现**列分隔符**、引号、换行，就必须加引号。
  //   分号版（欧洲 Excel）的列分隔符是 ';' ⇒ 格里带 ';' 也要加引号。
  if (/["\n\r]/.test(s) || s.includes(sepChar)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/**
 * ⭐⭐ 三种导出格式，按「老外的习惯」分的。
 *
 *   comma：逗号分隔 —— 美国／加拿大／Google Sheets 默认
 *   semi ：分号分隔 —— **德国／法国／西班牙／意大利等欧洲 Excel 的默认**
 *          （那边逗号是小数点，所以 CSV 得分号才列得开）
 *   tsv  ：制表符 —— 贴进任何表格 app（微信里那些表格小程序、飞书、Google Sheets）
 *
 * ⭐ 格子里放多个值时（手机号、邮箱、社交账号）用**另一个**分隔符：
 *   格子里的分隔符不能跟这一份文件的列分隔符撞上，
 *   不然 Excel 导入时会把一格拆成两列，后面整行错位。
 */
const DIALECTS = {
  comma: { sep: ',', inner: '; ' },
  semi: { sep: ';', inner: ', ' },
  tsv: { sep: '\t', inner: '; ' },
};

// ⭐⭐ v0.21.0：Pi 点对点互付的标记 —— **只落在记账层（到店记录的备注）**。
// ⛔ 绝不碰钱：不托管、不代收、不自动扣款、不记金额、不生成任何收款指令。
// ⭐ 它只是「这一次是店主和顾客私下约好用 Pi 付」的一行备注 —— 店员自己看得懂。
const PI_P2P_MARK = '[Pi P2P]';

/** 把店员写的备注 + 「这次是 Pi 互付」这个勾，合成要写进 visits.note 的那一行。 */
function piP2pNote(rawNote, flag) {
  const base = String(rawNote || '').trim().slice(0, 200);
  const on = flag === '1' || flag === 'on' || flag === 'true';
  if (!on) return base;
  if (base.includes(PI_P2P_MARK)) return base;
  return ((base ? base + ' ' : '') + PI_P2P_MARK).slice(0, 220);
}

function register(router, deps) {
  const { db, config, t, dbmod, requireStaff, shopName } = deps;

  // ⭐⭐ v0.16.0：订阅到期后的**只读页**（整站一份口径）。
  //   ⛔ 顾客那边不受影响 —— 公开路由（/join、/m/:token …）一个字都没改。
  const lockPage = (ctx) => {
    const st = subscription.state(db, dbmod);
    const body = `
<div class="card">
  <h2>${esc(t.staff_lock_title)}</h2>
  <div class="err">${esc(t.staff_lock_body)}</div>
  <p class="hint">${esc(subStatusText(t, st))}</p>
</div>
<div class="card">
  <a class="big" href="/staff/subscription">${esc(t.staff_sub_deep_link)}</a>
  <a class="big" style="margin-top:.6rem" href="/staff">${esc(t.staff_title)}</a>
</div>`;
    ctx.html(layout(t, { title: t.staff_lock_title, body, staff: true }), 403);
  };

  // ⭐⭐ v0.16.0（B 档）：到期后**挡住哪些动作**。
  //
  //   ⛔ 公开路由（/join、/m/:token …）**一个都不在里面** —— 顾客那边照常。
  //   ⭐ 能看、能导：所有 GET 都放行（顾客档案页、召回名单、预约、导出 CSV、备份…）。
  //   ⛔ 挡住的：录入新顾客、记到店、改顾客资料／联系方式、删人、导入名单、标记已联系、
  //      改预约状态、从备份还原（还原＝改台账）。
  const WRITE_POSTS = new Set([
    '/staff/enroll', '/staff/import', '/staff/visit', '/staff/checkin',
    '/staff/customer-profile', '/staff/pi', '/staff/recall/contact',
    '/staff/bookings/status', '/staff/restore',
    // ⭐⭐ D1：福利三条写路径 —— 登记后订阅到期时它们才跟其它写操作一起被锁。
    '/staff/perk/arrange', '/staff/perk/proxy-claim', '/staff/perk/withdraw',
  ]);
  // 录入表单那两页（GET）也挡住 —— 否则店员看见一个表单，点了才发现不让写。
  const WRITE_GETS = new Set(['/staff/enroll', '/staff/import']);
  const isWritePath = (method, pathname) => {
    if (method === 'POST') {
      if (WRITE_POSTS.has(pathname)) return true;
      if (/^\/staff\/c\/\d+\/delete$/.test(pathname)) return true;
      if (/^\/staff\/contacts\/\d+$/.test(pathname)) return true;
      return false;
    }
    if (method === 'GET') {
      if (WRITE_GETS.has(pathname)) return true;
      if (/^\/staff\/c\/\d+\/delete$/.test(pathname)) return true;
      return false;
    }
    return false;
  };

  const guard = (handler) => async (ctx) => {
    if (!requireStaff(ctx)) {
      // 记住要去哪（店员先扫码、后登录的场景），只带站内相对路径。
      const next = encodeURIComponent(ctx.url.pathname + ctx.url.search);
      ctx.redirect(`/login?next=${next}`);
      return;
    }
    // ⭐⭐ v0.16.0（B 档）：订阅到期 ⇒ 店员端**只读**。
    //   能看、能导；**不能录入新顾客、不能记到店**。
    //   ⭐ 判据是本地到期日 ⇒ Pi 层关掉的安装到期后同样被锁。
    if (subscription.state(db, dbmod).locked
        && isWritePath(ctx.req.method, ctx.url.pathname)) {
      lockPage(ctx);
      return;
    }
    await handler(ctx);
  };

  const recallDays = () => Number(dbmod.getSetting(db, 'recall_days', '30') || 30);
  // ⭐⭐ v0.30.0：店里给熟客的话 —— **写一次、全店通用**。
  //   （以前 member_perk 是逐顾客写：写十个人写十遍，柜台前用不起来。）
  const perkDefault = () => String(dbmod.getSetting(db, 'perk_default', '') || '');
  // ⭐⭐ v0.33.0：周排行榜给前三名的那句话（店主自己写，写一次全店通用）。
  const rankReward = () => String(dbmod.getSetting(db, 'rank_reward', '') || '');
  // ⭐⭐ v0.33.0：要不要让顾客看到**自己**的名次（默认开；关了顾客页就不显示名次）。
  const rankBoardOn = () => String(dbmod.getSetting(db, 'rankboard', '1')) !== '0';

  /* ------------------------------------------------------- 店员首页 */

  router.get('/staff', guard((ctx) => {
    const q = String(ctx.query.get('q') || '').trim();
    const days = recallDays();
    const list = recall.recallList(db, days);
    // ⭐⭐ v0.14.0 + v0.15.0：按每客自己的节奏算，比固定阈值早一步。
    //   due     ＝「快该来了」：差不多该来了。
    //   slowing ＝「慢了」：按他自己的节奏早该来了，但还没到全局阈值 ⇒ 正在悄悄流失。
    //   ⛔ 三层互斥：召回名单（缺席 ≥ recall_days）／slowing／due 永不相交。
    //   ⛔ 这两层都不含任何联系方式。
    const tiers = cycle.rhythmTiers(db, { recallDays: days });
    const due = tiers.due;
    const slowing = tiers.slowing;
    // ⭐ v0.11.4：这一页上的时间（今天来了几位、昨天有几位）按店里那台机器的时区算。
    const tz = time.tzFromCookies(ctx.cookies);
    // ⭐⭐ v0.16.0：订阅到期 ⇒ 首页第一眼就说清楚（并且把「记一次到店」收起来）。
    const sub = subscription.state(db, dbmod);
    const lockBanner = sub.locked ? `
<div class="card">
  <div class="err">${esc(t.staff_lock_banner)}</div>
  <p style="margin-top:.8rem"><a class="big" href="/staff/subscription">${esc(t.staff_sub_deep_link)}</a></p>
</div>` : '';

    let results = [];
    if (q) {
      const like = `%${q}%`;
      const digits = q.replace(/[^0-9]/g, '');
      // ⭐⭐ 搜名字的时候 digits 是空的 —— 以前拼出来的是 `%%`，**匹配所有手机号**，
      //   于是「搜一个人名」会把全店会员都列出来。老外按名字找人，第一个就撞上这个。
      //   ⛔ 数字太少就不拿它当手机号搜：至少 3 位才有意义。
      const params = [like];
      let phoneCond = '';
      if (digits.length >= 3) {
        phoneCond = "OR (phone IS NOT NULL AND REPLACE(phone, '+', '') LIKE ?)";
        params.push(`%${digits}%`);
      }
      // ⭐ 邮箱也能搜（老外留邮箱的多）。⛔ 不做唯一匹配 —— 一家人可能共用一个邮箱。
      const emailCond = 'OR (emails IS NOT NULL AND emails LIKE ? COLLATE NOCASE)';
      params.push(like, like);
      // Pi 关掉的时候，Pi 用户名这一列根本不参与搜索 —— 拔掉就要真的拔掉。
      let piCond = '';
      if (config.piEnabled) {
        piCond = 'OR (pi_username IS NOT NULL AND pi_username LIKE ? COLLATE NOCASE)';
        params.push(like);
      }
      // ⭐ 社交账号也能搜（WhatsApp / Telegram / @handle …）。
      //   contacts 表是联系方式的**唯一真相来源**，这里直接问它。
      const contactCond = 'OR EXISTS (SELECT 1 FROM customer_contacts ct WHERE ct.customer_id = customers.id AND ct.value LIKE ? COLLATE NOCASE)';
      params.push(like);
      // ⭐⭐ v0.24.0：π 标记要显示「这个人报过一个 Pi 用户名」⇒ 搜索结果里也得把这一列查出来。
      //   ⛔ Pi 关掉的时候**连查都不查**（和上面 piCond 一个口径：拔掉就要真的拔掉）。
      const piSel = config.piEnabled ? ', pi_username' : '';
      results = db.prepare(
        `SELECT id, display_name, short_code, phone, emails, contact_consent${piSel},
                (SELECT ct.value FROM customer_contacts ct
                  WHERE ct.customer_id = customers.id ORDER BY ct.id LIMIT 1) AS first_contact
           FROM customers
          WHERE short_code LIKE ? COLLATE NOCASE
             ${phoneCond}
             OR (display_name IS NOT NULL AND display_name LIKE ? COLLATE NOCASE)
             ${emailCond}
             ${piCond}
             ${contactCond}
          ORDER BY created_at DESC
          LIMIT 50`
      ).all(...params);
    }

    const searchBlock = q
      ? (results.length
        ? `<div class="card">
             <h2>${esc(t.staff_customers)}</h2>
             ${results.map((r) => `
               <div class="kv">
                 <span>${esc(r.display_name || r.first_contact || r.phone || r.emails || t.common_none)}${
                   // ⭐⭐ v0.24.0：π 标记。⛔ 和召回名单同一条规矩 —— **没勾「同意被联系」就不出现**：
                   //   这个标记等于告诉店员「可以在 Pi 上找到他」⇒ 那是一条联系路径，
                   //   跟 Pi 用户名用同一个闸（已发布语义：smoke 第 14 节守着）。
                   config.piEnabled && r.contact_consent && r.pi_username ? shopfront.piBadge(t) : ''}</span>
                 <b><a href="/staff/c/${r.id}">${esc(r.short_code)}</a>
                   ${sub.locked ? '' : `<form class="inline" method="post" action="/staff/checkin">
                     <input type="hidden" name="customer_id" value="${r.id}">
                     <input type="hidden" name="q" value="${esc(q)}">
                     <button class="mini" type="submit">${esc(t.staff_record_visit)}</button>
                   </form>`}
                 </b>
               </div>`).join('')}
           </div>`
        : `<div class="card"><div class="err">${esc(t.staff_search_none)}</div></div>`)
      : '';

    // 问候：店主端的第一句话。⛔ 只在他自己打开页面时显示 —— 不推送、不出网。
    // ⭐ 先算后写：last_seen_at 得用"上次"的值算"好久没来"，写完就来不及了。
    const g = greeting(db, dbmod, config, shopName(), list.length, tz);
    dbmod.setSetting(db, 'last_seen_at', new Date().toISOString());

    // ⭐⭐ P0-4：删除成功后的提示 —— 一次性，跟着 ?deleted=1 出现。
    const deletedNotice = ctx.query.get('deleted')
      ? `<div class="card"><div class="ok">${esc(t.staff_delete_done)}</div></div>`
      : '';

    // ⭐ 极简（2026-11-21）：搜到人点一下「记一次到店」之后，回列表时给一句确认 ——
    //   记了没记上，店员一眼就知道（省得再点进档案页去数次数）。
    const checkedId = Number(ctx.query.get('checked') || 0);
    let checkedNotice = '';
    if (checkedId) {
      const ck = db.prepare('SELECT display_name FROM customers WHERE id = ?').get(checkedId);
      if (ck) {
        const ckMsg = String(t.staff_checked_ok).replace('{name}', () => ck.display_name || t.common_none);
        checkedNotice = `<div class="card"><div class="ok">${esc(ckMsg)}</div></div>`;
      }
    }

    // ⭐⭐ v0.12.0：「现在是谁在操作」。
    //   ⭐ 店里配了店员名单才出现；**没配就整块不渲染** ——
    //     一家只有一个人看店的店，永远看不到这一块（不占位、不写「（没写）」）。
    //   ⛔ 这不是登录、不是权限：只是往记录里写一个名字。
    const staffNames = stafflist.list(db, dbmod);
    const whoNow = stafflist.current(ctx, db, dbmod);
    const whoBlock = staffNames.length ? `
<div class="card">
  <h2>${esc(t.staff_who_title)}</h2>
  <p class="hint">${esc(t.staff_who_hint)}</p>
  <form method="post" action="/staff/who">
    <div class="field">
      <label for="staff_name">${esc(t.staff_who_title)}</label>
      <select id="staff_name" name="staff_name">
        <option value="">${esc(t.staff_who_none)}</option>
        ${staffNames.map((n) => `<option value="${esc(n)}"${n === whoNow ? ' selected' : ''}>${esc(n)}</option>`).join('')}
      </select>
    </div>
    <input type="hidden" name="next" value="${esc('/staff' + (ctx.url.search || ''))}">
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>` : '';

    // ⭐⭐ v0.14.0：「今天该做的 N 件事」。
    //   ⛔ 只在店主自己打开页面时出现 —— 不推送、不出网。
    //   ⛔ 只列「店里本来就要做的事」，不替他决定做什么，也不替他联系谁。
    //   ⛔ 没有事就不出现 —— 一张空的待办卡比没有卡更糟。
    const bookingEnabled = shopfront.bookingEnabled(db, dbmod);
    const pendingBookings = bookingEnabled ? booking.pendingCount(db) : 0;
    const todoItems = [];
    if (due.length) todoItems.push({ label: t.staff_todo_due, count: due.length, href: '/staff/upcoming' });
    // ⭐⭐ v0.15.0：「节奏慢下来的老客」—— 同一张卡里多一行，链到同一页。
    if (slowing.length) todoItems.push({ label: t.staff_todo_slowing, count: slowing.length, href: '/staff/upcoming' });
    if (list.length) todoItems.push({ label: t.staff_recall_count, count: list.length, href: '/staff/recall' });
    if (pendingBookings) todoItems.push({ label: t.staff_bookings_pending, count: pendingBookings, href: '/staff/bookings' });
    const todoBlock = todoItems.length ? `
<div class="card">
  <h2>${esc(t.staff_todo_title)}</h2>
  ${todoItems.map((i) => `<div class="kv"><a href="${esc(i.href)}">${esc(i.label)}</a><b>${i.count}</b></div>`).join('')}
</div>` : '';

    const body = `
<div class="card greet">
  <p class="greet-line">${esc(g.line)}</p>
  ${g.waitingLine ? `<p class="greet-more">${esc(g.waitingLine)}</p>` : ''}
</div>

${lockBanner}
${deletedNotice}
${checkedNotice}
${whoBlock}

<div class="card">
  <div class="kv"><span>${esc(t.staff_today)}</span><b>${recall.visitsToday(db, tz)}</b></div>
  <div class="kv"><span>${esc(t.staff_customers)}</span><b>${recall.customerCount(db)}</b></div>
  <div class="kv"><span>${esc(t.staff_recall_count)}</span><b>${list.length}</b></div>
  ${bookingEnabled ? `<div class="kv"><span>${esc(t.staff_bookings_pending)}</span><b>${pendingBookings}</b></div>` : ''}
</div>

${todoBlock}

<form method="get" action="/staff" class="card">
  <div class="field">
    <label for="q">${esc(t.staff_customers)}</label>
    <input id="q" name="q" type="text" value="${esc(q)}" placeholder="${esc(t.staff_search_ph)}">
    <p class="hint">${esc(t.staff_checkin_hint)}</p>
  </div>
  <button type="submit">${esc(t.common_save)}</button>
</form>

${searchBlock}

<div class="card">
  <a class="big" href="/staff/recall">${esc(t.staff_recall)} (${list.length})</a>
  <!-- ⭐⭐ v0.30.0：「今天可以给」—— 谁该打招呼 ＋ 给他什么，一块儿。
       ⛔ 只放一个入口，不放数字 —— 这一屏不给店员加压。 -->
  <a class="big" style="margin-top:.6rem" href="/staff/give">${esc(t.staff_give_title)}</a>
  <!-- ⭐⭐ v0.32.0：「攒够了的人」—— 这一周到店次数够了的人，到店当面给。
       ⛔ 同样只放一个入口，不放数字 —— 这一屏不给店员加压。 -->
  <a class="big" style="margin-top:.6rem" href="/staff/earned">${esc(t.staff_earned_title)}</a>
  <!-- ⭐⭐ v0.33.0：周排行榜 —— 这一周到店次数的名次，前三名来店里当面安排。
       ⛔ 同样只放一个入口，不放数字 —— 这一屏不给店员加压。 -->
  <a class="big" style="margin-top:.6rem" href="/staff/rank">${esc(t.rank_title)}</a>
  ${shopfront.bookingEnabled(db, dbmod) ? `<a class="big" style="margin-top:.6rem" href="/staff/bookings">${esc(t.staff_bookings_title)} (${booking.pendingCount(db)})</a>` : ''}
  <a class="big" style="margin-top:.6rem" href="/staff/enroll">${esc(t.staff_enroll_title)}</a>
  <a class="big" style="margin-top:.6rem" href="/staff/find">${esc(t.staff_find_title)}</a>
  <details class="more">
    <summary>${esc(t.staff_more_actions)}</summary>
    <div class="actions" style="margin-top:.7rem">
      <a href="/staff/export.lines">${esc(t.export_lines)}</a>
      <a href="/staff/export.csv">${esc(t.export_csv)}</a>
      <a href="/staff/export.csv?sep=semi">${esc(t.export_eu)}</a>
      <a href="/staff/export.table">${esc(t.export_copy)}</a>
      <a href="/staff/export.db">${esc(t.export_db)}</a>
      <a href="/staff/export-log">${esc(t.export_log_link)}</a>
    </div>
    <div class="actions" style="margin-top:.6rem">
      <a href="/staff/settings">${esc(t.staff_settings)}</a>
    </div>
    <!-- ⭐⭐ v0.18.0：店面数据页的入口。
         ⛔ **放在这个折叠着的「更多操作」里** —— 店员首页的首屏一个像素都不变
           （F17：不做 KPI 施压 ⇒ 这些数不进每天必看的那一屏）。 -->
    <div class="actions" style="margin-top:.6rem">
      <a href="/staff/insights">${esc(t.staff_insights_link)}</a>
    </div>
    <!-- ⭐⭐ v0.35.0：「这个月」三个数 ＋ 可截图成果卡的入口。
         ⛔ 同样只放在这个折叠着的「更多操作」里 —— 店员首页首屏一个像素都不变
           （F17：不做 KPI 施压 ⇒ 这些数不进每天必看的那一屏）。 -->
    <div class="actions" style="margin-top:.6rem">
      <a href="/staff/month">${esc(t.month_link)}</a>
    </div>
    <!-- ⭐⭐ v0.36.1：模块目录（预留模块标「暂未开发」）。
         ⛔ 同样只放在这个折叠着的「更多操作」里 —— 店员首页首屏一个像素都不变。 -->
    <div class="actions" style="margin-top:.6rem">
      <a href="/staff/modules">${esc(t.mod_link)}</a>
    </div>
  </details>
</div>`;

    ctx.html(layout(t, { title: t.staff_title, body, staff: true }));
  }));

  // ⭐⭐ v0.12.0：换「现在是谁在操作」。
  //   ⛔ 这**不是**登录、不是账号、不是权限 —— 只是一个标签。
  //     谁能删人、谁能导名单，还是那一个店员 PIN 说了算。
  //   ⛔ 不在名单里的名字一律不认（cookie 是用户可控的，
  //     随便写个名字进来就等于往记录里塞脏东西，还会顶掉真实的记录人）。
  router.post('/staff/who', guard((ctx) => {
    const name = String(ctx.body.staff_name || '').trim().slice(0, stafflist.MAX_LEN);
    const names = stafflist.list(db, dbmod);
    stafflist.setCurrent(ctx, names.includes(name) ? name : '');
    ctx.redirect(safeNext(ctx.body.next) || '/staff');
  }));

  /* ------------------------------------------ 快该来了 ＋ 慢了（每客节奏） */

  // ⭐⭐ 这一页是「按每位客人自己的到店节奏算」的那两层：
  //
  // ⛔ 它和召回名单是两回事，别把它们混成一件事：
  //   召回名单 =「好久没来」（缺席 >= recall_days）—— 照旧照列，一个字没改。
  //   这一页   = 缺席还没到全局阈值、但按他自己的节奏已经该来的那批人。
  //
  // ⭐⭐ v0.15.0：这一页分成两档（互斥，不重叠）：
  //   「快该来了」= 差不多该来了（0.8c <= 缺席 < 1.5c）。
  //   「慢了」   = 节奏断了（缺席 >= 1.5c）：按他自己的频率早该来了，
  //                但还没缺席到 recall_days ⇒ 正在悄悄流失，召回名单看不见他。
  //
  // ⛔ 这一页不显示任何联系方式（手机／邮箱／社交一律不出现）——
  //   泄露面＝零。店主想联系谁，去召回名单或顾客档案页（那里的口径没动）。
  // ⛔ 这一页不生成话术、不建召回记录 —— 只读。
  // ⛔ 个性化只发生在「选谁」，不发生在「说什么」。

  router.get('/staff/upcoming', guard((ctx) => {
    const days = recallDays();
    const tiers = cycle.rhythmTiers(db, { recallDays: days, limit: 100 });
    const cell = (r) => String(t.staff_upcoming_cell)
      .replace('{days}', () => String(r.daysAway))
      .replace('{cycle}', () => String(Math.round(r.cycleDays)));
    const slowCell = (r) => String(t.staff_upcoming_slowing_cell)
      .replace('{days}', () => String(r.daysAway))
      .replace('{cycle}', () => String(Math.round(r.cycleDays)));
    const row = (r, text) => `
<div class="card">
  <div class="kv"><span><a href="/staff/c/${r.id}">${esc(r.name || t.common_none)}</a></span><b>${esc(text)}</b></div>
</div>`;
    const slowHint = String(t.staff_upcoming_slowing_hint).replace('{days}', () => String(days));
    const body = `
<div class="card">
  <h2>${esc(t.staff_upcoming_title)}</h2>
  <p class="hint">${esc(t.staff_upcoming_hint)}</p>
</div>
${tiers.due.length ? tiers.due.map((r) => row(r, cell(r))).join('') : `<div class="card"><p class="hint">${esc(t.staff_upcoming_empty)}</p></div>`}
${tiers.slowing.length ? `
<div class="card">
  <h2>${esc(t.staff_upcoming_slowing_title)}</h2>
  <p class="hint">${esc(slowHint)}</p>
</div>
${tiers.slowing.map((r) => row(r, slowCell(r))).join('')}` : ''}
<p class="foot"><a href="/staff">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.staff_upcoming_title, body, staff: true }));
  }));

  /* ------------------------------------------------- 找回会员码（店员侧） */

  // 顾客说"我是会员"，但会员码丢了 —— 换手机、码没存住、扫不出来了。
  // 店员按顾客报的手机号找到人，把会员码给他。
  //
  // ⛔ 这一页必须有店员会话（guard）—— 没 PIN 进不来。
  // ⛔ **找回只走店员**：顾客侧没有对应的自助入口（见 routes-public.js 里
  //    /join/recover 的注释）—— 自助找回 ＝ 拿别人的手机号就能查到会员码 ＝ 撞库口子。
  // ⛔ 二维码里只有随机会员 token，没有手机号、姓名、备注。
  //
  // ⭐ 给顾客扫的那个二维码指向**顾客自己的会员页**（/m/<token>）——
  //   他一扫，码就回到他自己手机上了；不用店员手抄。
  router.get('/staff/find', guard((ctx) => {
    // ⭐ 一个输入框就够了 —— 顾客报哪个就输哪个（手机 / 邮箱 / 社交账号）。
    //   老外的习惯不是「先选类型再填」，是「我报什么你查什么」。
    const raw = String(
      ctx.query.get('q') || ctx.query.get('phone') || ctx.query.get('email') || ctx.query.get('social') || ''
    ).trim();
    const asked = ctx.query.has('q') || ctx.query.has('phone') || ctx.query.has('email') || ctx.query.has('social');

    // ⭐⭐ v0.18.0：搜索框里粘进来一条**会员链接** ⇒ 直接跳那位顾客。
    //   （键盘模式的 NFC 读卡器会把卡里的链接敲进这个框；手动粘贴也一样。）
    //   ⛔ 只认本店自己的两条路（/staff/by-code/ 与 /staff/by-token/）⇒ 别的链接照常当普通搜索词。
    const linkHit = /\/(staff\/by-code|staff\/by-token)\/([A-Za-z0-9_-]{4,64})(?![A-Za-z0-9_-])/i.exec(raw);
    if (linkHit) {
      ctx.redirect(`/${linkHit[1]}/${encodeURIComponent(linkHit[2])}`);
      return;
    }

    // ⭐ 三种规范化各试一遍，任一命中就是这个人（contacts.js 里的唯一口径）。
    let found = null;
    if (raw) {
      const cid = contacts.findCustomerByContact(db, raw);
      if (cid) {
        found = db.prepare(
          'SELECT id, member_token, short_code, display_name FROM customers WHERE id = ?'
        ).get(cid);
      }
    }

    const resultBlock = (() => {
      if (!asked) return '';
      if (!raw) return `<div class="card"><div class="err">${esc(t.staff_find_empty)}</div></div>`;
      if (!found) return `<div class="card"><div class="err">${esc(t.staff_find_none)}</div></div>`;
      const memberUrl = `${baseUrl(ctx)}/m/${encodeURIComponent(found.member_token)}`;
      // ⭐⭐ v0.13.3：搜到人 ⇒ **熟客事实直接给**（来过几次 / 上次来 / 几天没来 / 常点），
      //   再加上店主自己的私人备注和生日 —— 以前这些要点一次「事实卡」才看得到。
      //   ⛔ 仍然没有手机号、邮箱、社交账号（事实卡那块一直以来的硬规矩）。
      const facts = recall.customerFacts(db, found.id);
      const prof = customerProfile(db, found.id);
      const tzf = time.tzFromCookies(ctx.cookies);
      return `
<div class="card">
  <div class="kv"><span>${esc(t.staff_name)}</span><b>${esc(found.display_name || t.common_none)}</b></div>
${factRows(t, facts, tzf)}
  ${prof.birthday ? `<div class="kv"><span>${esc(t.staff_birthday)}</span><b>${esc(prof.birthday)}</b></div>` : ''}
  ${prof.staffNote ? `<div class="kv"><span>${esc(t.staff_profile_note)}</span><b>${esc(prof.staffNote)}</b></div>` : ''}
  <h2>${esc(t.member_code)}</h2>
  <div class="code">${esc(found.short_code)}</div>
  <p class="hint">${esc(t.staff_find_show_hint)}</p>
  ${qr.block(memberUrl, t.staff_find_qr_hint)}
  <p class="hint">${esc(memberUrl)}</p>
  <div class="actions" style="margin-top:.8rem">
    <a href="/staff/c/${found.id}">${esc(t.staff_open_profile)}</a>
  </div>
</div>`;
    })();

    const body = `
<div class="card">
  <h2>${esc(t.staff_find_title)}</h2>
  <form method="get" action="/staff/find">
    <div class="field">
      <label for="q">${esc(t.staff_find_ph)}</label>
      <input id="q" name="q" type="text" autocomplete="off"
             value="${esc(raw)}" placeholder="${esc(t.staff_find_ph_ph)}">
      <p class="hint">${esc(t.staff_find_hint)}</p>
    </div>
    <button type="submit">${esc(t.staff_find_title)}</button>
  </form>
</div>
${resultBlock}
<p class="foot"><a href="/staff">${esc(t.common_back)}</a></p>`;

    ctx.html(layout(t, { title: t.staff_find_title, body, staff: true }));
  }));

  /* --------------------------------------------------- 顾客档案 / 事实卡 */

  router.get('/staff/c/:id', guard((ctx) => {
    const facts = recall.customerFacts(db, Number(ctx.params.id));
    // ⭐ v0.11.4：事实卡上的「最后到店」按店里那台机器的时区折算。
    const tz = time.tzFromCookies(ctx.cookies);
    if (!facts) {
      ctx.html(layout(t, { title: t.staff_title, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const history = db.prepare(
      'SELECT id, visited_at, note, created_by FROM visits WHERE customer_id = ? ORDER BY visited_at DESC LIMIT 30'
    ).all(facts.id);

    // Pi 层关掉的时候，这一整块不存在 —— 不是藏起来，是根本没去查。
    let piBlock = '';
    // ⭐⭐ v0.24.0：piName 提到外层来 —— 事实卡上那个名字旁边要挂 π 标记。
    let piName = '';
    if (config.piEnabled) {
      const row = db.prepare('SELECT pi_username FROM customers WHERE id = ?').get(facts.id);
      piName = (row && row.pi_username) || '';
      piBlock = `
<div class="card">
  <h2>${esc(t.staff_pi_username)}</h2>
  <p class="hint">${esc(t.staff_pi_username_note)}</p>
  <div class="kv"><span>${esc(t.staff_pi_username)}</span><b>${esc(piName || t.common_none)}</b></div>
  <form method="post" action="/staff/pi" style="margin-top:.7rem">
    <input type="hidden" name="customer_id" value="${facts.id}">
    <div class="field">
      <input id="pi_username" name="pi_username" type="text" maxlength="64"
             value="${esc(piName)}" placeholder="${esc(t.staff_pi_username_ph)}">
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>`;
    }

    // ⭐⭐ v0.9.1（作者 2026-11-11 拍板，方案 A）：扫码落点页是「一句话页」。
    //   扫码已经把这次到店记上了，这一页上**只有一个动作** —— 补写他这次点了什么。
    //   按钮带 visit_id ⇒ 提交走 UPDATE 那一条，**不再新增一条到店**。
    //   （旧写法：扫码记一条，再点「记一次到店」又一条 ⇒ 一次真实到店记成两次，
    //     事实卡的「来过 N 次」和召回名单的次数全翻倍。）
    //   ⭐ v0.9.1 再挪一次位置：**动作排在最上面**，Pi 用户名卡片沉到下面 ——
    //     店员扫完码，屏幕第一个看到的就是输入框和按钮，不用往下找。
    const scanVisitId = Number(ctx.query.get('v') || 0);
    const scanVisit = scanVisitId
      ? db.prepare('SELECT id, note FROM visits WHERE id = ? AND customer_id = ?').get(scanVisitId, facts.id)
      : null;

    const factCard = `
<div class="card">
  <h2>${esc(t.staff_factcard)}</h2>
  <p class="hint">${esc(t.factcard_note)}</p>
  <div class="kv"><span>${esc(t.staff_name)}</span><b>${esc(facts.name || t.common_none)}${
    // ⭐⭐ v0.24.0：π 标记 —— 这个人报过一个 Pi 用户名。
    //   ⭐ 档案页本来就把 Pi 用户名给店主看（勾不勾同意都看得到）⇒ 标记跟着同一口径走。
    piName ? shopfront.piBadge(t) : ''}</b></div>
  <div class="kv"><span>${esc(t.staff_visits)}</span><b>${facts.visits}</b></div>
  <div class="kv"><span>${esc(t.staff_last_seen)}</span><b>${facts.lastSeen ? time.fmtDate(facts.lastSeen, tz) : t.common_none}</b></div>
  <div class="kv"><span>${esc(t.staff_days_away)}</span><b>${facts.daysAway === null ? t.common_none : facts.daysAway}</b></div>
  <div class="kv"><span>${esc(t.staff_favorite)}</span><b>${esc(facts.usual || t.common_none)}</b></div>
  <p class="hint" style="margin-top:.7rem"><a href="/staff/contacts/${facts.id}">${esc(t.staff_contacts_edit)}</a> · <a href="/staff/c/${facts.id}/nfc">${esc(t.staff_nfc_btn)}</a></p>
</div>`;

    // ⭐⭐ v0.13.3（schema 9）：店主自己那两样 —— **私人备注 ＋ 生日**，单独一张卡。
    //
    // ⛔⛔ **不放进事实卡那块**：那块是冻结的契约（一个字节都不动），
    //    机器可读版 `punchcard.factcard.v1` 也是那五个键 —— 动它就是动契约。
    // ⛔ 私人备注**顾客看不到**（顾客那一页里根本没有它）。
    const prof = customerProfile(db, facts.id);
    const bdayErr = ctx.query.get('err') === 'bday';
    const stampRow = (() => {
      const camp = shopfront.pointsCampaign(db, dbmod);
      if (!camp) return '';
      const n = Number((db.prepare('SELECT COUNT(*) n FROM visits WHERE customer_id = ?')
        .get(facts.id) || {}).n || 0);
      return `<div class="kv"><span>${esc(t.staff_stamps)}</span><b>${n} / ${camp.target}</b></div>`;
    })();
    // ⭐⭐ 三档会员（schema 11）：档位 ＋ 店主的「店里的待遇」。**只有店员看得到。**
    const kind = dbmod.normalizeMemberKind(prof.memberKind);
    const profileCard = `
<div class="card">
  <h2>${esc(t.staff_profile_title)}</h2>
  <p class="hint">${esc(t.staff_profile_hint)}</p>
  ${stampRow}
  <form method="post" action="/staff/customer-profile">
    <input type="hidden" name="customer_id" value="${facts.id}">
    <div class="field">
      <label for="member_kind">${esc(t.staff_kind_label)}</label>
      <select id="member_kind" name="member_kind">
        <option value="gold"${kind === 'gold' ? ' selected' : ''}>${esc(t.staff_kind_gold)}</option>
        <option value="pi"${kind === 'pi' ? ' selected' : ''}>${esc(t.staff_kind_pi)}</option>
        <option value="diamond"${kind === 'diamond' ? ' selected' : ''}>${esc(t.staff_kind_diamond)}</option>
      </select>
      <p class="hint">${esc(t.staff_kind_hint)}</p>
    </div>
    <div class="field">
      <label for="member_perk">${esc(t.staff_perk_title)}</label>
      <textarea id="member_perk" name="member_perk" rows="2" maxlength="${dbmod.MAX_MEMBER_PERK_LEN}"
                placeholder="${esc(t.staff_perk_ph)}">${esc(prof.memberPerk)}</textarea>
      <p class="hint">${esc(t.staff_perk_hint)}</p>
      <!-- ⭐⭐ v0.25.0（作者 2026-12-14 20:0x 拍板「AB 都要」）：**A 那一半**——
           顾客页已经写明「先锋专属福利和折扣」，这个框就是那份福利的**内容**。
           ⛔ 顾客页看不到这段文字（顾客页只承诺「有」）；具体给什么，店主在店里当面给。 -->
      ${piName ? `<p class="hint">${esc(t.staff_perk_pi_hint)}</p>` : ''}
    </div>
    <div class="field">
      <label for="staff_note">${esc(t.staff_profile_note)}</label>
      <textarea id="staff_note" name="staff_note" rows="2" maxlength="${dbmod.MAX_STAFF_NOTE_LEN}"
                placeholder="${esc(t.staff_profile_note_ph)}">${esc(prof.staffNote)}</textarea>
    </div>
    <div class="field">
      <label for="birthday">${esc(t.staff_profile_birthday)}</label>
      <input id="birthday" name="birthday" type="text" maxlength="5" inputmode="numeric"
             value="${esc(prof.birthday)}" placeholder="${esc(t.staff_profile_birthday_ph)}">
      ${bdayErr ? `<p class="hint" style="color:#8a201a">${esc(t.staff_profile_bad_birthday)}</p>` : ''}
    </div>
    <div class="field">
      <label for="area">${esc(t.staff_profile_area)}</label>
      <input id="area" name="area" type="text" maxlength="${dbmod.MAX_AREA_LEN}"
             value="${esc(prof.area)}" placeholder="${esc(t.staff_profile_area_ph)}">
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>`;

    const historyCard = `
<div class="card">
  <h2>${esc(t.staff_history)}</h2>
  ${history.length
    ? history.map((h) => {
      // ⭐⭐ v0.12.0：这一条是谁记的。
      //   ⭐ 只有**真名字**才显示 —— 老记录全是 'staff'，那不是一个人的名字，
      //     显示出来只是噪音。新的记录才有名字。
      const by = stafflist.display(h.created_by, t);
      const when = time.fmtDateTime(h.visited_at, tz);
      return `<div class="kv"><span>${esc(by ? when + ' · ' + by : when)}</span><b>${esc(h.note || t.common_none)}</b></div>`;
    }).join('')
    : `<p class="hint">${esc(t.staff_none_yet)}</p>`}
</div>`;

    // 一句话页：标题直接用顾客的名字 —— 店员不用往下滚就知道在写谁。
    const noteForm = scanVisit ? `
<form method="post" action="/staff/visit" class="card">
  <h2>${esc(facts.name || t.common_none)}</h2>
  <p class="hint">${esc(t.staff_note_fill_hint)}</p>
  <input type="hidden" name="customer_id" value="${facts.id}">
  <input type="hidden" name="visit_id" value="${scanVisit.id}">
  <div class="field">
    <label for="note">${esc(t.staff_note_fill_title)}</label>
    <input id="note" name="note" type="text" maxlength="200"
           value="${esc(scanVisit.note || '')}" placeholder="${esc(t.staff_note_ph)}">
  </div>
  <button type="submit">${esc(t.staff_note_save)}</button>
  <p class="foot"><a href="/staff/c/${facts.id}">${esc(t.staff_another_visit)}</a></p>
</form>` : `
<form method="post" action="/staff/visit" class="card">
  <input type="hidden" name="customer_id" value="${facts.id}">
  <div class="field">
    <label for="note">${esc(t.staff_note)}</label>
    <input id="note" name="note" type="text" maxlength="200" placeholder="${esc(t.staff_note_ph)}">
  </div>
  <!-- ⭐⭐ v0.21.0：Pi 点对点互付 —— **只在记账层留一个标识**。
       ⛔ 不做资金托管、不做自动扣款、不记金额、不生成任何收款指令 ——
          这只是"这一次是店主和顾客私下约好用 Pi 付"的备注。
       ⭐ 放在备注框**下面**，主按钮还是"记一次到店"（柜台那一下不变）。 -->
  <div class="check">
    <input id="pi_p2p" name="pi_p2p" type="checkbox" value="1">
    <label for="pi_p2p" style="margin:0">${esc(t.staff_pi_p2p)}<br><span class="hint">${esc(t.staff_pi_p2p_hint)}</span></label>
  </div>
  <button type="submit">${esc(t.staff_record_visit)}</button>
</form>`;

    // ⭐⭐⭐ P0-4（2026-11-13）：删除入口。
    //   ⛔ 放在页面**最下面**、做成一个普通链接 —— 不是一键删除的按钮。
    //   ⛔ 真删要再走一个确认页 ＋ 再输一次 PIN。
    const deleteLink = `
<p class="foot"><a href="/staff/c/${facts.id}/delete">${esc(t.staff_delete_link)}</a></p>`;

    // ⭐ 一句话页：**动作在最上面**；正常档案页：事实卡在最上面（那是这个页面的重点）。
    const body = scanVisit
      ? `${noteForm}\n${factCard}\n${profileCard}\n${piBlock}\n${historyCard}\n${deleteLink}\n<p class="foot"><a href="/staff">${esc(t.common_back)}</a></p>`
      : `${factCard}\n${profileCard}\n${piBlock}\n${noteForm}\n${historyCard}\n${deleteLink}\n<p class="foot"><a href="/staff">${esc(t.common_back)}</a></p>`;

    ctx.html(layout(t, { title: t.staff_factcard, body, staff: true }));
  }));

  /* ------------------------------------------- NFC 卡（v0.18.0，作者 2026-11-27） */

  // ⭐⭐ 店主买一张空白 NFC 贴纸/卡（NTAG，十几二十块）⇒ 把这一页上那条链接写进去
  //   ⇒ 顾客把卡带到店里 ⇒ 店员碰一下就认出他是谁，并且记一次到店。
  //
  // ⭐ 链接指向**本店地址**（设置里那个「顾客用的本店地址」）—— 与柜台那张二维码同一处，
  //   所以店里那台机器一定打得开（⛔ 不指向官方托管地址：那是另一个库）。
  // ⭐ 卡上只写：店名、顾客名、6 位短码 —— 不写手机号、不写金额、不写折扣。
  // ⛔ 纯店员端：顾客页、隐私页一个字不动；不碰钱。
  router.get('/staff/c/:id/nfc', guard((ctx) => {
    const facts = recall.customerFacts(db, Number(ctx.params.id));
    if (!facts) {
      ctx.html(layout(t, { title: t.staff_title, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const configured = String(dbmod.getSetting(db, 'join_url', '') || '').trim().replace(/\/+$/, '');
    const shopBase = configured || baseUrl(ctx);
    const url = nfcard.payload(shopBase, facts.shortCode);
    const body = nfcard.block(t, {
      shopName: shopName(),
      name: facts.name,
      shortCode: facts.shortCode,
      url,
    }) + `<p class="foot"><a href="/staff/c/${facts.id}">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.staff_nfc_title, body, staff: true }));
  }));

  /* ---------------------------- 店主的私人备注 ＋ 生日（v0.13.3，schema 9） */

  // ⭐⭐ 这两个字段**只店员可见** —— 顾客页、事实卡那块、机器可读契约、CSV 导出里都没有。
  //
  // ⭐ 生日**只存月和日**（MM-DD），不存出生年 ⇒ 数据最小。
  //   填了但填不出来（"3月"、"下周二"）⇒ **不静默丢掉**：报错让店主改。
  router.post('/staff/customer-profile', guard((ctx) => {
    const id = Number(ctx.body.customer_id);
    if (!Number.isInteger(id) || id <= 0) { ctx.redirect('/staff'); return; }
    const c = db.prepare('SELECT id FROM customers WHERE id = ?').get(id);
    if (!c) { ctx.redirect('/staff'); return; }
    const rawBday = String(ctx.body.birthday || '').trim();
    const bday = dbmod.normalizeBirthday(rawBday);
    if (rawBday && !bday) { ctx.redirect('/staff/c/' + id + '?err=bday'); return; }
    const note = String(ctx.body.staff_note || '').trim().slice(0, dbmod.MAX_STAFF_NOTE_LEN);
    // ⭐⭐ v0.19.0：所在街区 —— 店员听顾客说一句就能替他记下（顾客自己也能填）。
    //   ⛔ 只到街区／地标，不收详细地址；清空 = 不留（存 NULL，跟"没填过"分得清）。
    //   ⭐ 表单里根本没这个字段 ⇒ **不动**他已有的值（不能顺手清掉）。
    const hasArea = !!(ctx.body && ctx.body.area !== undefined && ctx.body.area !== null);
    const area = hasArea ? dbmod.normalizeArea(ctx.body.area) : '';
    // ⭐⭐ 三档会员（schema 11）：档位 ＋ 店主的「店里的待遇」。**带字段才写**（同 area）。
    //   ⛔ 「店里的待遇」只店员可见：顾客页永远不显示它，app 也不碰钱。
    const hasKind = !!(ctx.body && ctx.body.member_kind !== undefined && ctx.body.member_kind !== null);
    const kind = hasKind ? dbmod.normalizeMemberKind(ctx.body.member_kind) : '';
    const hasPerk = !!(ctx.body && ctx.body.member_perk !== undefined && ctx.body.member_perk !== null);
    const perk = hasPerk ? dbmod.normalizeMemberPerk(ctx.body.member_perk) : '';

    const sets = ['staff_note = ?', 'birthday = ?'];
    const vals = [note, bday];
    if (hasArea) { sets.push('area = ?'); vals.push(area || null); }
    if (hasKind) { sets.push('member_kind = ?', 'member_kind_at = ?'); vals.push(kind, dbmod.nowIso()); }
    if (hasPerk) { sets.push('member_perk = ?'); vals.push(perk || null); }
    vals.push(id);
    db.prepare(`UPDATE customers SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    ctx.redirect('/staff/c/' + id);
  }));

  /* ------------------------------- 给已有会员补联系方式（作者 2026-11-21 要的） */

  // ⭐⭐ 为什么单独一页，而不是直接做在事实卡上：
  //   事实卡有一条硬规矩 —— **上面不出现手机号、邮箱、社交账号**（它要能截图、能给 AI 看）。
  //   所以事实卡上只留一个**入口链接**，内容都在这一页。
  //
  // ⭐ 改法是「**编辑式**」：三个框里**预填**现有的联系方式，保存即覆盖。
  //   ⇒ 补新的：把新的加到框里（逗号分开）；删掉一个：从框里去掉那一条。
  //   一个表单两件事，不用再做一套「追加/删除」按钮。
  // ⭐ 「同意被联系」也放在这一页 —— 店员替顾客记了联系方式，
  //   顾客又没勾同意的话，召回名单上就永远不显示它（那这个记录等于没记）。

  const contactPage = (c, list, msg) => {
    const byKind = (k) => list.filter((x) => x.kind === k).map((x) => x.value).join(', ');
    return `
<div class="card">
  <h2>${esc(c.display_name || t.common_none)}</h2>
  <p class="hint">${esc(t.staff_contacts_hint)}</p>
  ${msg ? `<div class="${msg.ok ? 'ok' : 'err'}">${esc(msg.text)}</div>` : ''}
</div>
<form method="post" action="/staff/contacts/${c.id}" class="card">
  <div class="field">
    <label for="phone">${esc(t.join_phone)}</label>
    <input id="phone" name="phone" type="tel" inputmode="tel" maxlength="400"
           value="${esc(byKind('phone'))}" placeholder="${esc(t.join_phone_ph)}">
    <p class="hint">${esc(t.join_phone_hint)}</p>
  </div>
  <div class="field">
    <label for="emails">${esc(t.join_email)}</label>
    <input id="emails" name="emails" type="text" inputmode="email" maxlength="600"
           value="${esc(byKind('email'))}" placeholder="${esc(t.join_email_ph)}">
    <p class="hint">${esc(t.join_email_hint)}</p>
  </div>
  <div class="field">
    <label for="social">${esc(t.join_social)}</label>
    <input id="social" name="social" type="text" maxlength="600"
           value="${esc(byKind('social'))}" placeholder="${esc(t.join_social_ph)}">
    <p class="hint">${esc(t.join_social_hint)}</p>
  </div>
  <div class="check">
    <input id="contact_consent" name="contact_consent" type="checkbox" value="1"
           ${Number(c.contact_consent) === 1 ? 'checked' : ''}>
    <label for="contact_consent" style="margin:0">${esc(t.join_consent)}<br><span class="hint">${esc(t.staff_contacts_consent_hint)}</span></label>
  </div>
  <button type="submit">${esc(t.common_save)}</button>
</form>
<p class="foot"><a href="/staff/c/${c.id}">${esc(t.common_back)}</a></p>`;
  };

  router.get('/staff/contacts/:id', guard((ctx) => {
    const id = Number(ctx.params.id);
    const c = db.prepare(
      'SELECT id, display_name, short_code, contact_consent FROM customers WHERE id = ?'
    ).get(id);
    if (!c) {
      ctx.html(layout(t, { title: t.staff_contacts_title, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const list = contacts.listContacts(db, id);
    const err = ctx.query.get('err');
    const ok = ctx.query.get('ok');
    const msg = err === 'phone_used'
      ? { ok: false, text: t.staff_contacts_phone_used }
      : (ok === '1' ? { ok: true, text: t.staff_contacts_saved } : null);
    const body = contactPage(c, list, msg);
    ctx.html(layout(t, { title: t.staff_contacts_title, body, staff: true }));
  }));

  router.post('/staff/contacts/:id', guard((ctx) => {
    const id = Number(ctx.params.id);
    const c = db.prepare('SELECT id FROM customers WHERE id = ?').get(id);
    if (!c) {
      ctx.html(layout(t, { title: t.staff_contacts_title, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const raw = {
      phone: ctx.body.phone,
      email: ctx.body.emails || ctx.body.email,
      social: ctx.body.social || ctx.body.socials,
    };
    // ⛔ 手机号已经在**别的**会员那儿 ⇒ 不许存（一个号码只能一个人）。
    //   （本店自己的号码不算冲突 —— 存回去还是他。）
    for (const it of contacts.parseAll(raw)) {
      if (it.kind !== 'phone') continue;
      const used = contacts.phoneInUse(db, it.norm);
      if (used && used !== id) {
        ctx.redirect(`/staff/contacts/${id}?err=phone_used`);
        return;
      }
    }
    contacts.saveContacts(db, dbmod, id, raw);
    // ⭐ 同意被联系：店员在这儿勾/取消（记了联系方式却没勾同意 ⇒ 召回名单上永远不显示）。
    //   这一页只有一个表单 ⇒ 复选框没勾＝**明确取消**，所以每次都写回去。
    const on = ctx.body.contact_consent === '1' || ctx.body.contact_consent === 'on';
    db.prepare('UPDATE customers SET contact_consent = ?, consent_at = ? WHERE id = ?')
      .run(on ? 1 : 0, on ? dbmod.nowIso() : null, id);
    ctx.redirect('/staff/contacts/' + id + '?ok=1');
  }));

  /* ------------------------------------- 删除一位顾客（P0-4，2026-11-13） */

  // ⭐⭐⭐ 为什么要有这个口子：
  //   「数据在店主手里、顾客的资料可以被删掉」是早就定下的原则，但代码里一直
  //   **只有导出、没有删除** —— 顾客要求删、店主答应了，做不到。
  //   ⭐⭐⭐ 所以这不是一个新功能，是补上一个早该有的口子。
  //
  // ⛔ 形态：店员代删 ＋ 再输一次 PIN。
  //   ⛔ 不做顾客自助删除 —— 顾客不注册、不登录 ⇒ 无法证明自己是谁 ⇒ 不能给自助入口。
  //   ⛔ GET 永远不删 —— 确认页只展示警告，删除动作只在 POST 里发生。
  //   ⛔ 不做「误触即删」的一键按钮 —— 入口是页面最下面一个普通链接。
  //
  // ⭐ 为什么顾客自助删除做不了、也不该做：
  //   能自助证明身份，就要有账号/登录 ⇒ 直接撞上「顾客不注册不登录」那条红线。

  router.get('/staff/c/:id/delete', guard((ctx) => {
    const id = Number(ctx.params.id);
    const facts = recall.customerFacts(db, id);
    if (!facts) {
      ctx.html(layout(t, { title: t.staff_title, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const body = `
<div class="card">
  <h1>${esc(t.staff_delete_title)}</h1>
  <div class="kv"><span>${esc(t.staff_name)}</span><b>${esc(facts.name || t.common_none)}</b></div>
  <div class="kv"><span>${esc(t.staff_visits)}</span><b>${facts.visits}</b></div>
  <p class="hint">${esc(t.staff_delete_warn)}</p>
  <p class="hint">${esc(t.staff_delete_backup_note)}</p>
</div>
<form method="post" action="/staff/c/${id}/delete" class="card">
  <div class="field">
    <label for="pin">${esc(t.pin)}</label>
    <input id="pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" required autofocus>
  </div>
  <button type="submit">${esc(t.staff_delete_confirm)}</button>
</form>
<p class="foot"><a href="/staff/c/${id}">${esc(t.staff_delete_cancel)}</a></p>`;
    ctx.html(layout(t, { title: t.staff_delete_title, body, staff: true }));
  }));

  router.post('/staff/c/:id/delete', guard((ctx) => {
    const id = Number(ctx.params.id);
    const pin = String(ctx.body.pin || '').trim();

    const c = db.prepare('SELECT id, display_name FROM customers WHERE id = ?').get(id);
    if (!c) { ctx.redirect('/staff'); return; }

    // ⛔ PIN 不对 ⇒ 什么都不删，一行都不动。
    const hash = dbmod.getSetting(db, 'pin_hash', '');
    if (!deps.auth.verifyPin(pin, hash)) {
      ctx.html(layout(t, {
        title: t.staff_delete_title,
        body: `<div class="card"><div class="err">${esc(t.staff_delete_pin_wrong)}</div></div>
               <p class="foot"><a href="/staff/c/${id}">${esc(t.staff_delete_cancel)}</a></p>`,
      }), 401);
      return;
    }

    // ⭐ 删之前先给现状留一份备份 —— 删错了还能还回去（跟 /staff/restore 一个道理）。
    if (config.backupEnabled) {
      try {
        backup.runBackup(db, config.backupDir, config.backupKeep);
      } catch (e) {
        process.stderr.write(`[punchcard] 删除前备份失败: ${e && e.message}\n`);
      }
    }

    // ⭐⭐ 级联清理：visits / recalls 的外键都是 ON DELETE CASCADE（lib/db.js），
    //   而且 PRAGMA foreign_keys = ON 在开库时就设上了 ⇒ 一次 DELETE 全带走。
    //   ⛔ 不手动删子表 —— 手动删反而会漏（而且会跟外键打架）。
    db.prepare('DELETE FROM customers WHERE id = ?').run(id);
    process.stdout.write(
      `[punchcard] 已删除顾客 #${id}（${c.display_name || '?'}），连带到店/召回记录一起清了\n`
    );
    ctx.redirect('/staff?deleted=1');
  }));

  /* --------------------------------------------------------- 记一次到店 */

  // ⭐ 记一次到店。**所有**到店都走这里 —— 店员手动记的、店员代登记时顺手记的，
  //   口径必须一致，所以抽成函数给两处共用。
  //
  // ⭐⭐ v0.12.0：created_by 写**当前店员**（店员在首页选好的那个名字）。
  //   没选 ⇒ 还是老样子写 'staff'（跟 v0.11.4 以前一样，老数据也是这个值）。
  //   ⛔ 这个名字**只是标签**，不决定任何权限 —— 谁能删人还是那一个 PIN 说了算。
  const recordVisit = (ctx, customerId, note) => {
    const now = dbmod.nowIso();
    const info = db.prepare(
      'INSERT INTO visits (customer_id, visited_at, note, created_by, client_event_id, created_at) ' +
      'VALUES (?, ?, ?, ?, NULL, ?)'
    ).run(customerId, now, note || null, stafflist.createdBy(ctx, db, dbmod), now);
    const visitId = Number(info.lastInsertRowid);

    // 闭环：这次到店如果能对上「已联系但还没回来」的那条召回，就把关联写上。
    // ⭐ 取**最近**那条（不是最早那条）：一个人连着两个月没来会被召回两次，
    //   旧写法闭合的是最早那条 → 最近那条永远挂着 → 店主以为他还没回来，会重复联系他。
    //   口径是「一次回来只闭合一条」：更早那些还没闭合的，被这一次回来顶掉，标记为过期。
    const open = db.prepare(
      'SELECT id FROM recalls WHERE customer_id = ? AND contacted_at IS NOT NULL ' +
      'AND returned_visit_id IS NULL AND expired_at IS NULL ' +
      'ORDER BY created_at DESC, id DESC LIMIT 1'
    ).get(customerId);
    if (open) {
      db.prepare('UPDATE recalls SET returned_visit_id = ? WHERE id = ?').run(visitId, open.id);
      // 更早那些还没闭合的，被这次回来顶掉了 —— 不再算「还没回来」，也不再被以后的到店闭合
      db.prepare(
        'UPDATE recalls SET expired_at = ? WHERE customer_id = ? AND contacted_at IS NOT NULL ' +
        'AND returned_visit_id IS NULL AND expired_at IS NULL AND id <> ?'
      ).run(dbmod.nowIso(), customerId, open.id);
    }
    return visitId;
  };

  router.post('/staff/visit', guard((ctx) => {
    const customerId = Number(ctx.body.customer_id);
    // ⭐⭐ v0.21.0：Pi 点对点互付 —— 只在**备注**里留一个标记。
    //   ⛔ 不做资金托管、不做自动扣款、不记金额、不生成任何收款指令。
    //   ⭐ 标记是一段纯文本，混在店员自己写的备注后面 ⇒ 店员看得懂、顾客那边看不到。
    const note = piP2pNote(ctx.body.note, ctx.body.pi_p2p);
    const c = db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId);
    if (!c) { ctx.redirect('/staff'); return; }

    // ⭐⭐ v0.9.0：带 visit_id ⇒ **补写那一条到店的备注**，不新增到店。
    //   扫码已经把这次到店记上了；店员在这一页写「炒饭」是补在**同一条**上。
    //   （旧写法两条路都 INSERT ⇒ 一次真实到店记成两次，
    //     事实卡的「来过 N 次」、召回名单的次数全翻倍。）
    const visitId = Number(ctx.body.visit_id || 0);
    if (visitId) {
      const upd = db.prepare('UPDATE visits SET note = ? WHERE id = ? AND customer_id = ?')
        .run(note || null, visitId, customerId);
      // changes > 0 才算补上了；id 不属于这个顾客（或已被删）⇒ 落到下面的新增路径，
      // 不静默吞掉店员的一次操作。
      if (upd.changes > 0) {
        // 留在「一句话页」上：这一页只有补写动作，不会有人误点成「再来一次」。
        ctx.redirect(`/staff/c/${customerId}?v=${visitId}`);
        return;
      }
    }

    recordVisit(ctx, customerId, note);

    ctx.redirect(`/staff/c/${customerId}`);
  }));

  // 柜台一键到店（极简 2026-11-21）。
  //
  // ⭐ **动作出现在它被需要的地方** —— 不堆在首页，也不必先点进档案页。
  //   店员搜到人以后点这一下就记上；记完回到刚才的搜索列表（可以接着记下一个）。
  // ⛔ 这一下不带备注 —— 它只回答「他来了」；「点了什么」在事实卡上补写。
  router.post('/staff/checkin', guard((ctx) => {
    const customerId = Number(ctx.body.customer_id);
    const q = String(ctx.body.q || '').trim().slice(0, 80);
    const c = db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId);
    if (!c) { ctx.redirect('/staff'); return; }
    recordVisit(ctx, customerId, '');
    const qs = [];
    if (q) qs.push('q=' + encodeURIComponent(q));
    qs.push('checked=' + customerId);
    ctx.redirect('/staff?' + qs.join('&'));
  }));


  /* ------------------------------------------- Pi 用户名（店员代顾客录入） */

  // 顾客自己说的 Pi 用户名。我们不验证，只记下来当线索用。
  // ⛔ Pi 层关掉的时候这条路由什么都不写 —— 拔掉就要真的拔掉。
  router.post('/staff/pi', guard((ctx) => {
    const customerId = Number(ctx.body.customer_id);
    const c = db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId);
    if (c && config.piEnabled) {
      const raw = String(ctx.body.pi_username || '').trim().slice(0, 64);
      // ⭐⭐ 三档会员（schema 11）：**报了 Pi 用户名 ⇒ π会员**（跟自助入会那一步同一套规则）。
      //   ⛔ 清空用户名**不自动降级**（店员可能故意留着这一档）⇒ 要降由店员在档案页手动改。
      db.prepare('UPDATE customers SET pi_username = ? WHERE id = ?').run(raw === '' ? null : raw, customerId);
      if (raw !== '') {
        db.prepare("UPDATE customers SET member_kind = 'pi', member_kind_at = ? WHERE id = ? AND member_kind = 'gold'")
          .run(dbmod.nowIso(), customerId);
      }
    }
    ctx.redirect(`/staff/c/${customerId}`);
  }));

  /* ------------------------------- 店员代顾客登记（顾客不掏手机的那种） */

  // ⭐ 为什么要有这个（作者 2026-11-11 拍板）：
  //   顾客端只走店内局域网 —— 官方远程通道要 Pi 账号，普通顾客进不来。
  //   所以顾客用流量的时候，扫柜台那张码是打不开的。
  //   这条路由是兜底：**店员用自己的手机替顾客登记**，顾客不用掏任何东西。
  //
  // ⭐ 一次提交做两件事：建会员 + 记第一次到店。
  //   只建会员不记到店的话，这个人在名单上永远是「没来过」，
  //   店员下次还是认不出他是不是老客 —— 那这个功能等于没有。
  //
  // ⛔ 「同意被联系」默认不勾：替顾客登记时他本人不在场。
  //   要勾，店员得当面问过他。
  router.get('/staff/enroll', guard((ctx) => {
    const body = `
<div class="card">
  <h2>${esc(t.staff_enroll_title)}</h2>
  <p class="hint">${esc(t.staff_enroll_hint)}</p>
  <form method="post" action="/staff/enroll">
    <div class="field">
      <label for="display_name">${esc(t.join_name)}</label>
      <input id="display_name" name="display_name" type="text" maxlength="80"
             placeholder="${esc(t.join_name_ph)}" autocomplete="off">
    </div>
    <div class="field">
      <label for="phone">${esc(t.join_phone)}</label>
      <input id="phone" name="phone" type="tel" inputmode="tel" maxlength="200"
             placeholder="${esc(t.join_phone_ph)}" autocomplete="off">
      <p class="hint">${esc(t.join_phone_hint)}</p>
    </div>
    <div class="field">
      <label for="emails">${esc(t.join_email)}</label>
      <input id="emails" name="emails" type="text" inputmode="email" maxlength="300"
             placeholder="${esc(t.join_email_ph)}" autocomplete="off">
      <p class="hint">${esc(t.join_email_hint)}</p>
    </div>
    <div class="field">
      <label for="social">${esc(t.join_social)}</label>
      <input id="social" name="social" type="text" maxlength="300"
             placeholder="${esc(t.join_social_ph)}" autocomplete="off">
      <p class="hint">${esc(t.join_social_hint)}</p>
    </div>
    <div class="check">
      <input id="contact_consent" name="contact_consent" type="checkbox" value="1">
      <label for="contact_consent" style="margin:0">${esc(t.join_consent)}<br><span class="hint">${esc(t.staff_enroll_consent_hint)}</span></label>
    </div>
    <button type="submit">${esc(t.staff_enroll_do)}</button>
  </form>
</div>
<p class="foot"><a href="/staff">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.staff_enroll_title, body, staff: true }));
  }));

  router.post('/staff/enroll', guard((ctx) => {
    const name = String(ctx.body.display_name || '').trim().slice(0, 80);
    // ⭐ 联系方式三样都能填、都能填多个 —— 跟顾客自助入会同一套口径。
    const raw = {
      phone: ctx.body.phone,
      email: ctx.body.emails || ctx.body.email,
      social: ctx.body.social || ctx.body.socials,
    };
    const items = contacts.parseAll(raw);
    const consent = ctx.body.contact_consent === '1' || ctx.body.contact_consent === 'on';
    // ⛔ 姓名和联系方式一个都没有 ⇒ 不建人（避免店员手滑点出一个空会员）。
    if (!name && !items.length) { ctx.redirect('/staff/enroll'); return; }

    // ⭐ 手机号已经在册 ⇒ 他已经是会员了，**别建第二个**：直接进他的档案并记一次到店。
    //   重复判定按**纯数字**比 —— 带不带 + 是同一个人（老外习惯写 +1 415…）。
    //   ⛔ 邮箱、社交账号**不用于判重复** —— 一家人共用一个邮箱/主页是常事，两个都是会员。
    for (const it of items) {
      if (it.kind !== 'phone') continue;
      const dupId = contacts.phoneInUse(db, it.norm);
      if (dupId) {
        recordVisit(ctx, dupId, String(ctx.body.note || '').trim().slice(0, 200));
        ctx.redirect(`/staff/c/${dupId}`);
        return;
      }
    }

    const created = createCustomer(db, dbmod, auth, {
      name, consent,
      phone: raw.phone, email: raw.email, social: raw.social,
    });
    recordVisit(ctx, created.id, '');
    ctx.redirect(`/staff/c/${created.id}`);
  }));

  /* --------------------------------------------------------- 召回名单 */

  router.get('/staff/recall', guard((ctx) => {
    const days = recallDays();
    const list = recall.recallList(db, days);
    const shop = deps.shopName();

    const body = `
<div class="card">
  <div class="kv"><span>${esc(t.recall_days)}</span><b>${days}</b></div>
  <p class="hint">${esc(t.recall_copy_hint)}</p>
</div>

${list.length ? list.map((r) => {
  const f = recall.customerFacts(db, r.id);
  const msg = f && f.consent ? template.render(t.lang, f, shop) : '';
  // ⭐⭐⭐ B1 展示兜底：姓名 → 联系方式 → 短码。
  //   顾客有权不给名字（只填手机号也是合法入会），但这一行如果写成「-」，
  //   店员根本认不出这是谁 —— 这一行就白列了。
  //   ⭐ 降级只改**显示**，不改数据；短码在右边一直在，所以最后一道兜底永远有东西可认。
  const contactList = r.contacts || [];
  const firstContact = contactList.length ? contactList[0].value : (r.phone || r.emails || '');
  const who = r.name || firstContact || t.common_none;
  return `
<div class="card">
  <div class="kv"><span>${esc(who)}${
    // ⭐⭐ v0.24.0：π 标记（作者 2026-12-14 19:4x：「会员册后台会有 pi 的图标做标记」）。
    //   ⛔ 和下面那一行 Pi 用户名**同一个闸**：Pi 层关着 / 没勾「同意被联系」/ 没报过用户名 ⇒ 都不出现。
    //   ⛔ 标记只表示「他报过一个 Pi 用户名」，**不表示已核验** —— 下面那句「我们不核实」仍然有效。
    (config.piEnabled && r.consent && r.piUsername) ? shopfront.piBadge(t) : ''}</span><b><a href="/staff/c/${r.id}">${esc(r.shortCode)}</a></b></div>
  <div class="kv"><span>${esc(t.staff_visits)}</span><b>${r.visits}</b></div>
  <div class="kv"><span>${esc(t.staff_days_away)}</span><b>${r.daysAway}</b></div>
  ${f && f.usual ? `<div class="kv"><span>${esc(t.staff_favorite)}</span><b>${esc(f.usual)}</b></div>` : ''}
  ${r.consent && contactList.length
    // ⭐ 邮箱、社交账号也只给「同意被联系」的人看 —— 跟 Pi 用户名一条规矩：
    //   没勾同意的人，这里**不出现任何联系入口**。
    ? `<div class="kv"><span>${esc(t.staff_contact)}</span><b>${esc(contactList.map((c) => c.value).join(', '))}</b></div>`
    : ''}
  ${config.piEnabled && r.consent && r.piUsername
    // ⭐ 2026-11-20：Pi Chat / Staked DM 是官方已有的一对一通道，这里只告诉店主「人在哪」。
    //   三个条件缺一不可：① Pi 层关着就不出现 ② 没勾「同意被联系」就不给任何联系入口
    //   ③ 没有 Pi 用户名就不显示。⛔ 只指路，不做差别待遇、不改话术、不替他发消息。
    // ⭐⭐ 2026-12-14：补一句「我们不核实」—— 档案页早就写着这一句，召回名单却漏了，
    //   店员看一个光秃秃的用户名容易当成已验证身份。
    //   ⭐ 复用档案页同一句（staff_pi_username_note）⇒ 不新增文案、不动语言包。
    ? `<div class="kv"><span>${esc(t.recall_find_on_pi)}</span><b>${esc(r.piUsername)}</b></div>
       <p class="hint">${esc(t.recall_find_on_pi_hint)}</p>
       <p class="hint">${esc(t.staff_pi_username_note)}</p>`
    : ''}
  <div class="kv"><span>${esc(t.recall_mark)}</span><b>${r.contactedAt ? esc(t.recall_contacted) : esc(t.recall_not_contacted)}</b></div>
  ${msg
    ? `<p class="hint">${esc(t.recall_message)}</p>
       <textarea readonly rows="3" style="width:100%;padding:.6rem;border:1px solid #cfc8bd;border-radius:10px;font:inherit;font-size:.92rem">${esc(msg)}</textarea>`
    : `<p class="hint">${esc(t.staff_no_consent)}</p>`}
  ${r.contactedAt
    ? ''
    : `<form method="post" action="/staff/recall/contact" style="margin-top:.7rem">
         <input type="hidden" name="customer_id" value="${r.id}">
         <input type="hidden" name="message" value="${esc(msg)}">
         <button type="submit">${esc(t.recall_mark)}</button>
       </form>`}
</div>`;
}).join('') : `<div class="card"><div class="ok">${esc(t.recall_empty)}</div></div>`}

<p class="foot"><a href="/staff">${esc(t.common_back)}</a></p>`;

    ctx.html(layout(t, { title: t.recall_title, body, staff: true }));
  }));

  // 店主点「已联系」→ 记一条召回，并记住当时的话术快照。
  router.post('/staff/recall/contact', guard((ctx) => {
    const customerId = Number(ctx.body.customer_id);
    const msg = String(ctx.body.message || '').slice(0, 500);
    const c = db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId);
    if (c) {
      const now = dbmod.nowIso();
      db.prepare(
        'INSERT INTO recalls (customer_id, created_at, contacted_at, returned_visit_id, message_template_snapshot) ' +
        'VALUES (?, ?, ?, NULL, ?)'
      ).run(customerId, now, now, msg || null);
    }
    ctx.redirect('/staff/recall');
  }));

  /* ---------------------------------------- 「今天可以给」（v0.30.0） */

  // ⭐⭐ v0.30.0：把「今天该联系谁」和「给他什么」放到**同一块**。
  //
  //   之前：召回名单／快该来了／慢了 这三层各自只回答**谁**；
  //         「店里怎么对他」写在每个顾客的档案里（member_perk），
  //         店员要么逐个点进档案看，要么自己记着 —— 柜台前用不起来。
  //   现在：这一块把三层里的人**聚到一屏**，每行直接给一句能念的话 ＋ 一键复制。
  //
  // ⛔ 这一版的红线（跟前面几版一致，一条都不破）：
  //   ① **只列同意被联系的人** —— 这块卡就是「今天该联系谁」，没勾同意的人不进来。
  //   ② 顾客页**永远看不到**这段话（perk_default / member_perk 都不出顾客端）。
  //   ③ **不碰钱**：这里没有任何金额、折扣计算、支付入口。
  //   ④ Pi 用户名只在 **Pi 层开着 ＋ 他报了用户名** 时出现（沿用旧闸）。
  //      ⛔ 自报就是自报，不当核验；⛔ 那句话**不自动拼进要复制的那句里**（不替店员说话）。
  /* ------------------------------------------------ 福利领取闭环（D1） */

  // ⭐⭐ D1（作者 2026-12-19 授权开发；设计稿 v0.8 §5.2／§7.2、实施方案 V1.7 §3.3）
  //   三条店员写路径：发起领取 / 代记 / 撤回安排。
  //   ⛔ 并发安全只靠**部分唯一索引**与**条件更新**；SELECT 只用于展示与友好提示，不作并发保证。
  //   ⛔ 不做删除接口、不做改写接口；终态不可再改 —— 要再给一次 ⇒ 新建一条 arranged。
  //   ⛔ 不新增第二套权限（沿用现有单一店员 PIN）；店员标签沿用 visits.created_by 的现行取值路径。

  // 会员页四条 smoke 断言的**并集**（子串、大小写敏感 —— 断言正则无 i 标志）。
  //   ⚠️ 这是现有测试约束的副作用，**不是经营规则**：⛔ 不得据此向店主作任何合规解释，
  //   ⛔ 也不得把并集之外的任何词加进来（尤其不得套用《上架清单》§4.2 —— 那张表只管商店页 description）。
  const PERK_BLOCKED = ['兑换', '领取', '权益', '到账', '核销', 'redeem', 'claim', 'collect your'];
  const perkBlockedWord = (s) => PERK_BLOCKED.find((w) => String(s == null ? '' : s).includes(w)) || '';
  // ⭐ 归一化只做 trim —— ⛔ 不截断、不改写店主原文（超长直接拒绝并说明）。
  const perkText = (raw) => String(raw == null ? '' : raw).trim();
  // ⭐ 店员留空时取默认福利文字（商户配置的值，同样按上面那组技术性禁词校验最终快照）。
  const perkDefaultFor = (sourcePage, customerId) => {
    const own = String((db.prepare('SELECT member_perk FROM customers WHERE id = ?').get(customerId) || {}).member_perk || '').trim();
    if (sourcePage === 'earned') {
      const camp = shopfront.pointsCampaign(db, dbmod);
      return String((camp && camp.reward) || '').trim() || own || perkDefault().trim();
    }
    if (sourcePage === 'rank') return own || rankReward().trim();
    return own || perkDefault().trim();
  };
  const perkBackTo = (sourcePage) => {
    const p = String(sourcePage || '');
    if (p === 'earned') return '/staff/earned';
    if (p === 'rank') return '/staff/rank';
    return '/staff/give';
  };
  const perkErrPage = (ctx, msg, status) => {
    ctx.html(layout(t, {
      title: t.staff_perk_title,
      body: `<div class="card"><div class="err">${esc(msg)}</div>
  <p class="foot"><a href="/staff/give">${esc(t.staff_give_title)}</a> &middot; <a href="/staff">${esc(t.common_back)}</a></p></div>`,
      staff: true,
    }), status || 400);
  };
  const perkRowId = (raw) => {
    const n = Number.parseInt(String(raw == null ? '' : raw), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  // 三页共用的行内状态：每行右端的状态徽标 + 三个按钮。
  const perkStatusLabel = (r) => {
    if (r.status === 'arranged') return t.staff_perk_st_arranged;
    if (r.status === 'claimed') return r.claimed_by === 'staff_proxy' ? t.staff_perk_st_proxy : t.staff_perk_st_claimed;
    if (r.status === 'declined') return t.staff_perk_st_declined;
    return t.staff_perk_st_withdrawn;
  };
  const perkStateMap = () => {
    const map = new Map();
    const rows = db.prepare(
      'SELECT id, customer_id, status, claimed_by, proxy_reason, arranged_at, claimed_at, declined_at, withdrawn_at '
      + 'FROM perk_claims ORDER BY id DESC'
    ).all();
    for (const r of rows) {
      const cid = Number(r.customer_id);
      let s = map.get(cid);
      if (!s) { s = { latest: r, pending: null }; map.set(cid, s); }
      if (!s.pending && r.status === 'arranged') s.pending = r;
    }
    return map;
  };
  const perkRowHtml = (st, customerId, sourcePage, defaultTitle) => {
    const pending = st && st.pending ? st.pending : null;
    const latest = st && st.latest ? st.latest : null;
    const badge = latest
      ? `<div class="kv"><span>${esc(t.staff_perk_state)}</span><b>${esc(perkStatusLabel(latest))}</b></div>`
      : '';
    if (!pending) {
      return `${badge}
  <form method="post" action="/staff/perk/arrange">
    <input type="hidden" name="customer_id" value="${Number(customerId)}">
    <input type="hidden" name="source_page" value="${esc(sourcePage)}">
    <div class="field">
      <label for="perk_title_${Number(customerId)}">${esc(t.staff_perk_title_label)}</label>
      <input id="perk_title_${Number(customerId)}" name="perk_title" type="text" maxlength="100"
             value="${esc(defaultTitle || '')}" placeholder="${esc(t.staff_perk_title_ph)}">
    </div>
    <div class="field">
      <label for="perk_note_${Number(customerId)}">${esc(t.staff_perk_note_label)}</label>
      <input id="perk_note_${Number(customerId)}" name="perk_note" type="text" maxlength="200"
             placeholder="${esc(t.staff_perk_note_ph)}">
    </div>
    <button type="submit" class="mini">${esc(latest ? t.staff_perk_arrange_again : t.staff_perk_arrange)}</button>
  </form>`;
    }
    return `${badge}
  <form method="post" action="/staff/perk/proxy-claim">
    <input type="hidden" name="claim_id" value="${Number(pending.id)}">
    <input type="hidden" name="source_page" value="${esc(sourcePage)}">
    <div class="field">
      <label for="perk_reason_${Number(pending.id)}">${esc(t.staff_perk_reason_label)}</label>
      <input id="perk_reason_${Number(pending.id)}" name="proxy_reason" type="text" maxlength="50" required
             placeholder="${esc(t.staff_perk_reason_ph)}">
    </div>
    <button type="submit" class="mini">${esc(t.staff_perk_proxy)}</button>
  </form>
  <form method="post" action="/staff/perk/withdraw">
    <input type="hidden" name="claim_id" value="${Number(pending.id)}">
    <input type="hidden" name="source_page" value="${esc(sourcePage)}">
    <button type="submit" class="ghost">${esc(t.staff_perk_withdraw)}</button>
  </form>`;
  };

  // ① 发起领取 —— 前置验证的是**顾客存在**，⛔ 不要求任何福利记录存在。
  //    并发由部分唯一索引处理；捕获唯一冲突 ⇒ 明确提示，⛔ 不抛 500、不写库。
  router.post('/staff/perk/arrange', guard((ctx) => {
    const customerId = perkRowId(ctx.body.customer_id);
    if (!customerId) { perkErrPage(ctx, t.staff_perk_err_customer, 400); return; }
    const c = db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId);
    if (!c) { perkErrPage(ctx, t.staff_perk_err_customer, 400); return; }
    const sourcePage = ['give', 'earned', 'rank'].includes(String(ctx.body.source_page || ''))
      ? String(ctx.body.source_page) : 'give';
    let title = perkText(ctx.body.perk_title);
    let fromDefault = false;
    if (!title) { title = perkDefaultFor(sourcePage, customerId); fromDefault = true; }
    if (!title) { perkErrPage(ctx, t.staff_perk_err_empty, 400); return; }
    if (title.length > 100) { perkErrPage(ctx, t.staff_perk_err_long, 400); return; }
    const hitTitle = perkBlockedWord(title);
    if (hitTitle) {
      const base = String(t.staff_perk_err_blocked).replace('{w}', () => hitTitle);
      perkErrPage(ctx, fromDefault ? `${base} ${t.staff_perk_err_default_hint}` : base, 400);
      return;
    }
    const note = perkText(ctx.body.perk_note);
    if (note.length > 200) { perkErrPage(ctx, t.staff_perk_err_note_long, 400); return; }
    const hitNote = perkBlockedWord(note);
    if (hitNote) { perkErrPage(ctx, String(t.staff_perk_err_blocked).replace('{w}', () => hitNote), 400); return; }
    const now = dbmod.nowIso();
    try {
      db.prepare(
        'INSERT INTO perk_claims (customer_id, perk_title, perk_note, source_page, status, arranged_by, arranged_at, created_at) '
        + "VALUES (?, ?, ?, ?, 'arranged', ?, ?, ?)"
      ).run(customerId, title, note || null, sourcePage, stafflist.createdBy(ctx, db, dbmod), now, now);
    } catch (e) {
      const msg = String((e && e.message) || '');
      if (/UNIQUE|constraint/i.test(msg)) { perkErrPage(ctx, t.staff_perk_err_dup, 409); return; }
      throw e;
    }
    ctx.redirect(perkBackTo(sourcePage));
  }));

  // ② 代记 —— 原因必填（trim 后非空、≤50 字）；条件更新，0 行 ⇒ 静默无操作、不写时间字段。
  router.post('/staff/perk/proxy-claim', guard((ctx) => {
    const rowId = perkRowId(ctx.body.claim_id);
    if (!rowId) { perkErrPage(ctx, t.staff_perk_err_record, 400); return; }
    const reason = perkText(ctx.body.proxy_reason);
    if (!reason) { perkErrPage(ctx, t.staff_perk_err_reason, 400); return; }
    if (reason.length > 50) { perkErrPage(ctx, t.staff_perk_err_reason_long, 400); return; }
    // ⭐ 这条 SELECT 只为给出友好提示（记录根本不存在时明确拒绝）；并发安全仍由下面的条件更新承担。
    const row = db.prepare('SELECT id FROM perk_claims WHERE id = ?').get(rowId);
    if (!row) { perkErrPage(ctx, t.staff_perk_err_record, 400); return; }
    db.prepare(
      "UPDATE perk_claims SET status = 'claimed', claimed_by = 'staff_proxy', claimed_at = ?, proxy_reason = ? "
      + "WHERE id = ? AND status = 'arranged'"
    ).run(dbmod.nowIso(), reason, rowId);
    ctx.redirect(perkBackTo(ctx.body.source_page));
  }));

  // ③ 撤回安排 —— 条件更新；重复撤回／终态撤回 ⇒ 0 行、不写 withdrawn_at、不报错。
  router.post('/staff/perk/withdraw', guard((ctx) => {
    const rowId = perkRowId(ctx.body.claim_id);
    if (!rowId) { perkErrPage(ctx, t.staff_perk_err_record, 400); return; }
    const row = db.prepare('SELECT id FROM perk_claims WHERE id = ?').get(rowId);
    if (!row) { perkErrPage(ctx, t.staff_perk_err_record, 400); return; }
    db.prepare(
      "UPDATE perk_claims SET status = 'withdrawn', withdrawn_at = ?, withdrawn_by = ? "
      + "WHERE id = ? AND status = 'arranged'"
    ).run(dbmod.nowIso(), stafflist.createdBy(ctx, db, dbmod), rowId);
    ctx.redirect(perkBackTo(ctx.body.source_page));
  }));

  router.get('/staff/give', guard((ctx) => {
    const days = recallDays();
    const tiers = cycle.rhythmTiers(db, { recallDays: days });
    const recallRows = recall.recallList(db, days);

    // ⭐ 一条查询取全这块面板要用的字段。
    //   ⛔ pi_username 只在 Pi 层开着的时候才查 —— 拔掉就要真的拔掉（跟 /staff 搜索一个口径）。
    const piSel = config.piEnabled ? ', pi_username' : '';
    const rows = db.prepare(
      'SELECT id, display_name, short_code, phone, emails, contact_consent, member_kind, member_perk' +
      piSel + ' FROM customers'
    ).all();
    const byId = new Map();
    for (const r of rows) byId.set(Number(r.id), r);

    const defaultLine = perkDefault().trim();
    const perkMap = perkStateMap();

    const items = [];
    const seen = new Set();
    const add = (r, whyText) => {
      if (!r || seen.has(r.id)) return;
      const c = byId.get(Number(r.id));
      if (!c) return;
      // ⛔ 只列**同意被联系**的人。
      if (Number(c.contact_consent) !== 1) return;
      seen.add(r.id);
      const own = String(c.member_perk || '').trim();
      items.push({
        id: c.id,
        who: c.display_name || c.phone || c.emails || c.short_code || t.common_none,
        shortCode: c.short_code,
        daysAway: Number(r.daysAway || 0),
        why: whyText,
        // ⭐ 优先**这位顾客自己那一句**；没有就用店里那句通用的。
        give: own || defaultLine,
        isPi: config.piEnabled && !!c.pi_username,
        piName: c.pi_username || '',
      });
    };
    for (const r of recallRows) add(r, t.staff_recall);
    for (const r of tiers.slowing) add(r, t.staff_todo_slowing);
    for (const r of tiers.due) add(r, t.staff_todo_due);
    // ⭐ 排序：**最久没来的排前面**（最该先打招呼的先看见）。
    items.sort((a, b) => b.daysAway - a.daysAway);

    const body = `
<div class="card">
  <p class="hint">${esc(t.staff_give_hint)}</p>
</div>
${items.length ? items.map((it) => `
<div class="card">
  <div class="kv"><span>${esc(it.who)}</span><b><a href="/staff/c/${it.id}">${esc(it.shortCode)}</a></b></div>
  <div class="kv"><span>${esc(t.staff_days_away)}</span><b>${it.daysAway}</b></div>
  <p class="hint">${esc(it.why)}</p>
  <div class="kv"><span>${esc(t.staff_give_line)}</span><b>${esc(it.give || t.staff_give_none)}</b></div>
  ${it.isPi ? `<p class="hint">${esc(t.staff_give_pi)}: ${esc(it.piName)}</p>` : ''}
  ${it.give
    ? `<p style="margin-top:.7rem"><button type="button" class="mini" data-copy="${esc(it.give)}" data-copied="${esc(t.contact_copied)}">${esc(t.staff_give_copy)}</button></p>`
    : ''}
  ${perkRowHtml(perkMap.get(Number(it.id)), it.id, 'give', it.give)}
</div>`).join('') : `<div class="card"><div class="ok">${esc(t.staff_give_empty)}</div></div>`}
<p class="foot"><a href="/staff/settings">${esc(t.staff_settings)}</a> · <a href="/staff">${esc(t.common_back)}</a></p>`;

    ctx.html(layout(t, { title: t.staff_give_title, body, staff: true }));
  }));

  /* --------------------------------- 「攒够了的人」（v0.32.0） */

  // ⭐⭐ v0.32.0（作者 2026-12-15 15:0x「一周的打卡签到任务」）：
  //   这一周到店次数**够了**的人 —— 店员该把店里安排好的东西当面给他。
  //
  // ⛔ 这一版的红线（跟前面几版一致）：
  //   ① **顾客页永远看不到**这一屏（要店员 PIN，路由在店员侧）。
  //   ② **不碰钱**：没有金额、没有折扣计算、没有支付入口 ——
  //      "给什么"就是店主自己写的那句话（跟 v0.30.0「今天可以给」同一个口径）。
  //   ③ **这不是"联系名单"** —— 这是"到店当面给"的名单
  //      ⇒ 不要求勾同意被联系（把人分两堆会让店员在柜台前拿错名单）。
  //   ④ **不替店员说话**：只显示店主自己写的那句"送什么"，不自动拼话。
  //   ⑤ ⭐ 窗口天然就是一周：计数按周算（店里时区，周一起）⇒ 每周一重新开始。
  router.get('/staff/earned', guard((ctx) => {
    const tz = time.tzFromCookies(ctx.cookies);
    const c = shopfront.pointsCampaign(db, dbmod);
    const head = `
<div class="card">
  <h2>${esc(t.staff_earned_title)}</h2>
  <p class="hint">${esc(t.staff_earned_hint)}</p>
</div>`;
    if (!c) {
      const bodyOff = `${head}
<div class="card"><p class="hint">${esc(t.staff_earned_none)}</p></div>
<p class="foot"><a href="/staff/settings">${esc(t.staff_settings)}</a> &middot; <a href="/staff">${esc(t.common_back)}</a></p>`;
      ctx.html(layout(t, { title: t.staff_earned_title, body: bodyOff, staff: true }));
      return;
    }
    // ⭐ 差几天：把两个日期都按店里时区折算成"天"，再相减（跨月、跨年都对）。
    const dayDiff = (iso) => {
      const a = time.fmtDate(iso, tz);
      const b = time.fmtDate(new Date(), tz);
      if (!a || !b) return 0;
      const d = Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
      return d > 0 ? d : 0;
    };
    const rows = db.prepare('SELECT id, display_name, short_code, phone, emails FROM customers').all();
    const items = [];
    for (const r of rows) {
      const wk = week.visitsInWeek(db, r.id, tz);
      if (wk.n < c.target) continue;
      const at = week.nthVisitAt(db, r.id, c.target, tz);
      const selfN = Number((db.prepare(
        "SELECT COUNT(*) n FROM visits WHERE customer_id = ? AND created_by = 'self'"
      ).get(r.id) || {}).n || 0);
      items.push({
        id: r.id,
        who: r.display_name || r.phone || r.emails || r.short_code || t.common_none,
        shortCode: r.short_code,
        n: wk.n,
        days: dayDiff(at),
        self: selfN > 0,
      });
    }
    // ⭐ 排序：**攒够得早的先给**（等最久的先看见）。
    items.sort((a, b) => b.days - a.days);
    const give = c.reward || '';
    const perkMap = perkStateMap();
    const body = `${head}
${items.length ? items.map((it) => `
<div class="card">
  <div class="kv"><span>${esc(it.who)}</span><b><a href="/staff/c/${it.id}">${esc(it.shortCode)}</a></b></div>
  <div class="kv"><span>${esc(t.staff_earned_visits)}</span><b>${it.n}</b></div>
  <p class="hint">${esc(String(t.staff_earned_when).replace('{d}', () => String(it.days)))}</p>
  ${it.self ? `<p class="hint">${esc(t.staff_earned_self)}</p>` : ''}
  <div class="kv"><span>${esc(t.staff_earned_give)}</span><b>${esc(give || t.staff_earned_no_reward)}</b></div>
  ${give ? `<p style="margin-top:.7rem"><button type="button" class="mini" data-copy="${esc(give)}" data-copied="${esc(t.contact_copied)}">${esc(t.staff_give_copy)}</button></p>` : ''}
  ${perkRowHtml(perkMap.get(Number(it.id)), it.id, 'earned', give)}
</div>`).join('') : `<div class="card"><div class="ok">${esc(t.staff_earned_empty)}</div></div>`}
<p class="foot"><a href="/staff/settings">${esc(t.staff_settings)}</a> &middot; <a href="/staff">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.staff_earned_title, body, staff: true }));
  }));

  /* --------------------------------- 周排行榜（v0.33.0） */

  // ⭐⭐ v0.33.0（作者 2026-12-15 16:0x「周排行榜的活动，前三来店里消费有奖励」）：
  //   这一周到店次数的排名 —— **店主自己**看的那一份。
  //
  // ⛔ 这一版的红线：
  //   ① **顾客页永远看不到别人** —— 这一屏只有店员能看（要 PIN）。
  //   ② **不碰钱**：没有金额、没有折扣计算、没有支付入口 ——「给什么」是店主自己写的那句话。
  //   ③ **不替店员说话**：只显示店主写的那句（某位顾客自己那一句优先），不自动拼话。
  //   ④ ⭐ 排名窗口天然是一周（店里时区，周一起）⇒ 每周一自动重新开始。
  router.get('/staff/rank', guard((ctx) => {
    const tz = time.tzFromCookies(ctx.cookies);
    // ⭐⭐ v0.34.0：周榜改成**成绩榜**（作者 2026-12-15 17:1x「给游戏记成绩，周榜按成绩排」）。
    //   按这一周**最好一局**的步数排（越少越靠前）。
    const list = scores.scoreRank(db, tz, 'week', 20);
    const shopGive = rankReward().trim();
    const perkMap = perkStateMap();
    const piSel = config.piEnabled ? ', pi_username' : '';
    const rows = list.map((it) => {
      const c = db.prepare(
        'SELECT id, display_name, short_code, phone, emails, member_perk' + piSel + ' FROM customers WHERE id = ?'
      ).get(it.id);
      const own = String((c && c.member_perk) || '').trim();
      return {
        id: it.id,
        who: it.who || (c && c.short_code) || '',
        shortCode: it.shortCode,
        best: it.best,
        plays: it.plays,
        visits: it.visits,
        last: it.last,
        give: own || shopGive,
        isPi: config.piEnabled && !!(c && c.pi_username),
        piName: (c && c.pi_username) || '',
      };
    });
    // ⭐ 竞赛式名次：成绩一样 ⇒ 名次一样（1,1,3）。榜按步数从小到大排，
    //   所以只有遇到**更小**的成绩才换名次。
    // ⭐⭐ v0.36.0：**这里原来写反了** —— 榜是**从小到大**排的，
    //   `rows[i].best < prevBest` 永远不成立 ⇒ 每个人都成「第一名」、
    //   而且「前三名」标记会贴给榜上**所有人**（多于三个就不对了）。
    //   正确写法：分数**变了**才换名次（一样 ⇒ 同一个名次）。
    let place70 = 1;
    let prevBest70 = null;
    for (let i = 0; i < rows.length; i++) {
      if (prevBest70 !== null && rows[i].best !== prevBest70) place70 = i + 1;
      prevBest70 = rows[i].best;
      rows[i].place = place70;
      rows[i].top = place70 <= 3;
    }
    // ⭐⭐ v0.36.0：反应速度**独立榜**（落盘方案 D1）——
    //   两张榜的单位不一样（步 vs 毫秒）⇒ 混在一张表里没法看 ⇒ 单独一段。
    //   ⛔ 这一段**不发奖、不显示店主写的那句**（D6：不参与「前三 ⇒ 来店有安排」）。
    //   ⛔ 顾客之间互相看不到（这一屏只有店员能看，要 PIN）。
    const rxList = scores.scoreRank(db, tz, 'week', 20, scores.GAME_REACTION);
    const rxRows = rxList.map((it) => {
      const c = db.prepare(
        'SELECT id, display_name, short_code, phone, emails' + piSel + ' FROM customers WHERE id = ?'
      ).get(it.id);
      return {
        id: it.id,
        who: it.who || (c && c.short_code) || '',
        shortCode: it.shortCode,
        best: it.best,
        plays: it.plays,
        visits: it.visits,
        last: it.last,
        isPi: config.piEnabled && !!(c && c.pi_username),
        piName: (c && c.pi_username) || '',
      };
    });
    // 竞赛式名次（同上：成绩一样 ⇒ 名次一样）。
    let rxPlace = 1;
    let rxPrev = null;
    for (let i = 0; i < rxRows.length; i++) {
      if (rxPrev !== null && rxRows[i].best !== rxPrev) rxPlace = i + 1;
      rxPrev = rxRows[i].best;
      rxRows[i].place = rxPlace;
      rxRows[i].top = rxPlace <= 3;
    }
    const rxBlock = `
<div class="card">
  <h2>${esc(t.rank_react_title)}</h2>
  <p class="hint">${esc(t.rank_react_hint)}</p>
</div>
${rxRows.length ? rxRows.map((it) => `
<div class="card">
  <div class="kv"><span>${esc(String(t.rank_n).replace('{n}', () => String(it.place)))}</span><b><a href="/staff/c/${it.id}">${esc(it.shortCode)}</a></b></div>
  <div class="kv"><span>${esc(it.who)}</span><b>${esc(String(t.rank_react_value).replace('{n}', () => String(it.best)))}</b></div>
  <p class="hint">${esc(t.rank_plays)} ${it.plays} &middot; ${esc(t.rank_visits)} ${it.visits} &middot; ${esc(t.rank_last)} ${esc(time.fmtDate(it.last, tz))}</p>
  ${it.top ? `<div class="ok">${esc(t.rank_react_top)}</div>` : ''}
  ${it.isPi ? `<p class="hint">${esc(t.staff_give_pi)}: ${esc(it.piName)}</p>` : ''}
</div>`).join('') : `<div class="card"><div class="ok">${esc(t.rank_react_empty)}</div></div>`}`;

    const body = `
<div class="card">
  <h2>${esc(t.rank_title)}</h2>
  <p class="hint">${esc(t.rank_hint)}</p>
  ${shopGive ? `<div class="kv"><span>${esc(t.rank_reward_label)}</span><b>${esc(shopGive)}</b></div>` : ''}
</div>
${rows.length ? rows.map((it) => `
<div class="card">
  <div class="kv"><span>${esc(String(t.rank_n).replace('{n}', () => String(it.place)))}</span><b><a href="/staff/c/${it.id}">${esc(it.shortCode)}</a></b></div>
  <div class="kv"><span>${esc(it.who)}</span><b>${esc(String(t.rank_score_value).replace('{n}', () => String(it.best)))}</b></div>
  <p class="hint">${esc(t.rank_score)} &middot; ${esc(t.rank_plays)} ${it.plays} &middot; ${esc(t.rank_visits)} ${it.visits} &middot; ${esc(t.rank_last)} ${esc(time.fmtDate(it.last, tz))}</p>
  ${it.top ? `<div class="ok">${esc(t.rank_top_badge)}</div>
  ${it.give ? `<div class="kv"><span>${esc(t.staff_give_line)}</span><b>${esc(it.give)}</b></div>
  <p style="margin-top:.7rem"><button type="button" class="mini" data-copy="${esc(it.give)}" data-copied="${esc(t.contact_copied)}">${esc(t.staff_give_copy)}</button></p>` : ''}` : ''}
  ${it.isPi ? `<p class="hint">${esc(t.staff_give_pi)}: ${esc(it.piName)}</p>` : ''}
  ${perkRowHtml(perkMap.get(Number(it.id)), it.id, 'rank', it.give)}
</div>`).join('') : `<div class="card"><div class="ok">${esc(t.rank_empty)}</div></div>`}
${rxBlock}
<p class="foot"><a href="/staff/settings">${esc(t.staff_settings)}</a> &middot; <a href="/staff">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.rank_title, body, staff: true }));
  }));

  /* --------------------------------------------- 预约（v0.13.0，作者 2026-11-24） */

  // 店里的预约待办。
  //
  // ⭐ 这是**店主自己要看的那份名单** —— 顾客在他的会员页上约了一个时间，
  //   这里就多一行。店里的人自己打电话、自己确认、自己改状态。
  // ⛔ app 不发短信、不发邮件、不发 WhatsApp、不推通知 —— 店主自己来看。
  // ⛔ 不碰钱：预约不是订单，这里不显示任何价格。
  router.get('/staff/bookings', guard((ctx) => {
    const list = booking.listAll(db);
    const tz = time.tzFromCookies(ctx.cookies);
    const today = time.fmtDate(new Date(), tz);

    const rows = list.map((b) => {
      const who = b.display_name || b.cphone || b.short_code || t.common_none;
      const when = b.booking_time ? `${b.booking_date} ${b.booking_time}` : b.booking_date;
      const st = t['booking_status_' + b.status] || b.status;
      // ⭐ 状态按钮按当前状态给：**只给能往下走的那个**。
      //   requested → 确认／取消；confirmed → 标记已到店；done / cancelled → 不再给按钮。
      let btns = '';
      if (b.status === 'requested') {
        btns = `
    <form class="inline" method="post" action="/staff/bookings/status">
      <input type="hidden" name="id" value="${b.id}">
      <input type="hidden" name="status" value="confirmed">
      <button class="mini" type="submit">${esc(t.staff_booking_confirm)}</button>
    </form>
    <form class="inline" method="post" action="/staff/bookings/status">
      <input type="hidden" name="id" value="${b.id}">
      <input type="hidden" name="status" value="cancelled">
      <button class="mini" type="submit">${esc(t.staff_booking_cancel)}</button>
    </form>`;
      } else if (b.status === 'confirmed') {
        btns = `
    <form class="inline" method="post" action="/staff/bookings/status">
      <input type="hidden" name="id" value="${b.id}">
      <input type="hidden" name="status" value="done">
      <button class="mini" type="submit">${esc(t.staff_booking_done)}</button>
    </form>`;
      }
      return `
<div class="card">
  <div class="kv"><span>${esc(who)}</span><b><a href="/staff/c/${b.customer_id}">${esc(when)}</a></b></div>
  <div class="kv"><span>${esc(t.staff_booking_status)}</span><b>${esc(st)}</b></div>
  <div class="kv"><span>${esc(t.staff_booking_phone)}</span><b>${esc(b.phone)}</b></div>
  ${b.party_size ? `<div class="kv"><span>${esc(t.staff_booking_people)}</span><b>${b.party_size}</b></div>` : ''}
  ${b.note ? `<p class="hint">${esc(b.note)}</p>` : ''}
  ${btns}
</div>`;
    }).join('');

    const body = `
<div class="card">
  <p class="hint">${esc(t.staff_bookings_hint)}</p>
</div>
${rows || `<div class="card"><div class="ok">${esc(t.staff_bookings_none)}</div></div>`}
<p class="foot"><a href="/staff">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.staff_bookings_title, body, staff: true }));
  }));

  // 店主改一条预约的状态。
  // ⛔ 只认白名单里的四个状态（booking.setStatus 里挡着）——
  //    不接受任意字符串往库里写。
  router.post('/staff/bookings/status', guard((ctx) => {
    const id = Number(ctx.body.id);
    const ok = Number.isFinite(id) && booking.setStatus(db, dbmod, id, ctx.body.status);
    ctx.redirect(ok ? '/staff/bookings' : '/staff/bookings');
  }));

  /* ------------------------------------------- 扫码入口（店员用系统相机扫） */

  // 店员扫顾客手机上的二维码 → 浏览器打开这个地址 → 登录后直接进那个顾客的档案。
  // ⛔ token 是高熵随机的，猜不出来；⛔ 这一步也要店员 PIN。
  //
  // ⭐ 2026-11-11（作者拍板，选项 B）：**扫到店就记一次到店。**
  //   理由：到店这件事只有店员在场才能确认 —— 顾客扫码入会只证明他愿意入会，
  //   不证明他买了东西（他可能只是看了眼菜单就走了）。而店员扫了顾客的码，
  //   就说明这个人此刻就站在面前。
  //
  //   这条同时补上了自助入会的缺口：顾客自助入会后 visits = 0，
  //   而召回名单要求 COUNT(visits) >= 1（recall.js 的 HAVING）
  //   ⇒ 店员不记一次，他对召回系统就是隐形的。
  //   （店员代登记那条本来就会顺手记一次 —— 现在两条入口口径一致了。）
  //
  // ⚠️ 去重：同一次到店可能被扫两遍（扫码歪了重扫、浏览器后退再进）。
  //   两分钟内同一个顾客只记一次 —— 店里没人能两分钟来两次。
  const SCAN_VISIT_DEDUPE_MS = 2 * 60 * 1000;

  // ⭐ 扫码／碰卡到店：**记一次到店**，两分钟内同一个人只记一次。
  //   （扫码那条路与 NFC 卡那条路共用它 —— 两条路做的事必须一模一样。）
  const recordScanVisit = (ctx, customerId) => {
    const lastVisit = db.prepare(
      'SELECT id, visited_at FROM visits WHERE customer_id = ? ORDER BY visited_at DESC, id DESC LIMIT 1'
    ).get(customerId);
    const justNow = !!lastVisit &&
      (Date.now() - new Date(lastVisit.visited_at).getTime()) < SCAN_VISIT_DEDUPE_MS;
    // ⭐⭐ v0.9.0：**这条到店不带备注**，不再写死「扫码到店」。
    //   ① 「常点」是从备注里数词频的（recall.js 的 topUsualNote）——
    //      写死的备注扫够两次，就会变成这位顾客的「常点」，事实卡上写着「常点：扫码到店」；
    //   ② 顾客点了什么只有店员知道 —— 扫码这件事本身不是顾客的消费偏好。
    return justNow ? Number(lastVisit.id) : recordVisit(ctx, customerId, null);
  };

  router.get('/staff/by-token/:token', guard((ctx) => {
    const c = db.prepare('SELECT id FROM customers WHERE member_token = ?').get(ctx.params.token);
    if (!c) {
      ctx.html(layout(t, { title: t.staff_title, body: '<div class="card">404</div>' }), 404);
      return;
    }

    // 落点带上 v= ⇒ 那一页是「一句话页」：这次到店已经记上了，店员只补一句偏好。
    const visitId = recordScanVisit(ctx, c.id);
    ctx.redirect(`/staff/c/${c.id}?v=${visitId}`);

  }));

  // ⭐⭐ v0.18.0：NFC 卡碰一下走的就是这条 —— 载荷里是**6 位短码**，不是 token。
  //   · ⛔ 店员没登录打不开 ⇒ 卡不是凭证（丢了也看不出是谁）。
  //   · 记一次到店 ⇒ 跟扫码一模一样（同一个 recordScanVisit）。
  //   · ⭐ 短码大写化再查 —— 读卡器有时会发小写。
  router.get('/staff/by-code/:code', guard((ctx) => {
    const code = String(ctx.params.code || '').trim().toUpperCase();
    const c = code
      ? db.prepare('SELECT id FROM customers WHERE UPPER(short_code) = ?').get(code)
      : null;
    if (!c) {
      ctx.html(layout(t, { title: t.staff_title, body: '<div class="card">404</div>' }), 404);
      return;
    }
    const visitId = recordScanVisit(ctx, c.id);
    ctx.redirect(`/staff/c/${c.id}?v=${visitId}`);
  }));

  // 贴在柜台的「入会二维码」：店主在这个页面截图打印。
  //
  // ⭐⭐ v0.21.4（作者 2026-11-30）改过一次口径：
  //   柜台这张码现在指向 **顾客入口地址**（customer_entry_url）——
  //   一般就是这家店的**公网地址**（顾客在哪都能扫开，不用连本店 WiFi、不用登录）。
  //   ⚠️ 2026-11-11 当时拍板「柜台这张码必须指店内局域网地址」，理由是
  //      「官方远程通道要 Pi 账号（Pi Browser + 登录），普通顾客进不来」。
  //      **那个前提已经不成立了** —— 顾客侧公网入口不需要 Pi 账号、不需要登录
  //      （实测 /join 直接 200）⇒ 柜台码指公网地址对顾客更友好。
  //   ⛔ 「店员扫码认人」那个码**仍然**必须指局域网地址（店员后台在公网是 404）
  //      ⇒ 那条走 join_url，不动。
  //   没填顾客入口地址 ⇒ 退回店内地址（跟以前一样）。
  router.get('/staff/qr', guard((ctx) => {
    // ⭐⭐ v0.21.6：柜台这张码优先指向**公网地址** ——
    //   店主手填的 → app 自动认出来的（public_base）→ 店内地址（跟以前一样）。
    // ⭐⭐ v0.21.3（2026-12-02）：补齐柜台这张码真正缺的两件事 ——
    //   ① **明说这张码指向哪里**（手填的／已自检的公网／还没自检的公网／店内地址）。
    //      为什么：顾客扫了打不开，**只有店主在店里能看见** —— 页面必须一眼说清指哪儿，
    //      免得贴出去一张坏码还不知道为什么坏。
    //   ② **能直接打印**（@media print 只留这一张卡片）——
    //      为什么：柜台那张卡是打印出来贴柜台的；整个后台界面一起打出来没法贴。
    const entry = String(dbmod.getSetting(db, 'customer_entry_url', '') || '').trim().replace(/\/+$/, '');
    const auto = String(dbmod.getSetting(db, 'public_base', '') || '').trim().replace(/\/+$/, '');
    // ⭐ 认出来 ≠ 自检通过（public_base_verified=1 才算自己打过一次 /privacy 拿到 200）
    const autoOk = String(dbmod.getSetting(db, 'public_base_verified', '') || '').trim() === '1';
    const configured = String(dbmod.getSetting(db, 'join_url', '') || '').trim().replace(/\/+$/, '');
    const joinUrl = `${entry || auto || configured || baseUrl(ctx)}/join`;
    // 这张码现在指向哪一类地址（决定下面那句说明怎么写）
    const which = entry ? 'manual'
      : (auto ? (autoOk ? 'public_ok' : 'public_unchecked') : 'shop');
    const whereText = String(t[`staff_qr_target_${which}`] || '');
    const body = `
<div class="qr-print-root">
<div class="card">
  <h2>${esc(t.staff_qr_title)}</h2>
  ${qr.block(joinUrl, t.staff_qr_hint, { cellSize: 8, label: t.staff_qr_card_label })}
  <p class="hint">${esc(t.staff_qr_where)}: <b>${esc(whereText)}</b></p>
  <p class="hint"><code>${esc(joinUrl)}</code>
    <button type="button" class="mini" data-copy="${esc(joinUrl)}" data-copied="${esc(t.contact_copied)}">${esc(t.staff_qr_copy)}</button></p>
  ${which === 'shop' ? `<p class="hint">${esc(t.staff_qr_target_shop_hint)}</p>` : ''}
  ${entry || auto || configured ? '' : `<div class="err">${esc(t.staff_qr_notset)}</div>`}
  <p class="hint">${esc(t.staff_qr_print)}</p>
</div>
</div>
<p class="foot"><a href="/staff/settings">${esc(t.staff_lan_title)}</a> · <a href="/staff">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.staff_qr_title, body, staff: true, extraCss: QR_PRINT_CSS }));
  }));

  /* ------------------------------------------------- 导入现有名单（v0.12.0） */

  // ⭐⭐ 作者 2026-11-22：「缺的行业功能，能补的先补上。」
  //   店主手上已经有一份名单（微信、Excel、纸质本）—— 没有导入就得一个一个重录，
  //   那这条产品线没人愿意用第二次。
  //
  // ⭐ 两种进法：**贴一段**（主形态，从微信里复制最方便）/ **传一个文件**。
  //
  // ⭐⭐⭐ 三条口径（跟 lib/csvimport.js 里写死的一致）：
  //   ① 只导**身份与联系方式** —— 姓名、手机号、邮箱、社交账号、同意被联系。
  //   ② ⛔ **不导历史** —— 到店次数、备注、常点一律不导（常点是算出来的，导了就是假的）。
  //   ③ **只有手机号判重**；已经在册的号码 ⇒ **跳过、不覆盖**
  //      （保护店主已有的到店次数和常点）。
  //
  // ⛔ 导入**不记到店** —— 导进来的人就是「在册、还没来过」：
  //    次数、最后到店、常点都会是空的。这一点必须说清楚，不能让人以为历史也搬过来了。

  router.get('/staff/import', guard((ctx) => {
    // 结果提示：走 query，不存状态（刷新一次就没了）。
    const flash = (() => {
      if (ctx.query.get('ok') === '1') {
        const n = Number(ctx.query.get('n') || 0);
        const d = Number(ctx.query.get('d') || 0);
        const e = Number(ctx.query.get('e') || 0);
        const text = String(t.staff_import_done)
          .replace('{n}', () => String(n))
          .replace('{d}', () => String(d))
          .replace('{e}', () => String(e));
        return `<div class="card"><div class="ok">${esc(text)}</div></div>`;
      }
      if (ctx.query.get('err') === 'empty') {
        return `<div class="card"><div class="err">${esc(t.staff_import_empty)}</div></div>`;
      }
      return '';
    })();

    const consentBox = (id) => `
    <div class="check">
      <input id="${esc(id)}" name="${esc(id)}" type="checkbox" value="1">
      <label for="${esc(id)}" style="margin:0">${esc(t.staff_import_consent_all)}<br><span class="hint">${esc(t.staff_import_consent_all_hint)}</span></label>
    </div>`;

    const body = `
${flash}
<div class="card">
  <h2>${esc(t.staff_import_title)}</h2>
  <p class="hint">${esc(t.staff_import_hint)}</p>
  <p class="hint">${esc(t.staff_import_format)}</p>
  <form method="post" action="/staff/import">
    <div class="field">
      <label for="import_text">${esc(t.staff_import_paste_label)}</label>
      <textarea id="import_text" name="import_text" rows="10"
                placeholder="${esc(t.staff_import_paste_ph)}"></textarea>
    </div>
    ${consentBox('import_all_consent')}
    <button type="submit">${esc(t.staff_import_do)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.staff_import_file_title)}</h2>
  <p class="hint">${esc(t.staff_import_file_hint)}</p>
  <form method="post" action="/staff/import" enctype="multipart/form-data">
    <div class="field">
      <input id="import_file" name="import_file" type="file" accept=".csv,.tsv,.txt,text/csv,text/plain">
    </div>
    ${consentBox('import_all_consent_file')}
    <button type="submit">${esc(t.staff_import_file_do)}</button>
  </form>
</div>

<p class="foot"><a href="/staff/settings">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.staff_import_title, body, staff: true }));
  }));

  router.post('/staff/import', guard((ctx) => {
    // ⭐ 两种进法：贴的、传的。**传的文件优先**（文件里已经有内容就别再贴一遍）。
    let text = String(ctx.body.import_text || '');
    const file = ctx.files && ctx.files.import_file;
    if (file && file.data && file.data.length) {
      try {
        text = file.data.toString('utf8');
      } catch (e) {
        text = '';
      }
    }
    const parsed = csvimport.read(text);
    if (!parsed.people.length) {
      ctx.redirect('/staff/import?err=empty');
      return;
    }

    // ⭐ 批量写库之前先备份一次 —— 导错了还能还原（跟删人前备份一个道理）。
    if (config.backupEnabled) {
      try {
        backup.runBackup(db, config.backupDir, config.backupKeep);
      } catch (e) {
        process.stderr.write(`[punchcard] 导入前备份失败: ${e && e.message}\n`);
      }
    }

    // ⭐ 两个表单（贴的 / 传文件的）各有自己的复选框 ⇒ 两个字段名都认。
    const consentRaw = ctx.body.import_all_consent || ctx.body.import_all_consent_file;
    const allConsent = consentRaw === '1' || consentRaw === 'on';
    let made = 0;
    let dup = 0;
    let empty = 0;
    for (const p of parsed.people) {
      const raw = { phone: p.phone, email: p.email, social: p.social };
      const items = contacts.parseAll(raw);
      // ⭐⭐ 判重只用**手机号** —— 邮箱、社交账号不判重（一家人共用是常事）。
      let isDup = false;
      for (const it of items) {
        if (it.kind !== 'phone') continue;
        if (contacts.phoneInUse(db, it.norm)) { isDup = true; break; }
      }
      // ⭐ 号码已经在册 ⇒ **跳过、不覆盖**（保护店主已有的到店次数和常点）。
      if (isDup) { dup++; continue; }
      // 姓名和联系方式一个都没有 ⇒ 这行不算人。
      if (!p.name && !items.length) { empty++; continue; }
      // ⭐ 同意被联系：这一行自己写了就按它写；没写 ⇒ 看店主勾没勾「全部标成同意」。
      const consent = p.consent === null ? allConsent : p.consent;
      createCustomer(db, dbmod, auth, {
        name: p.name, consent,
        phone: raw.phone, email: raw.email, social: raw.social,
      });
      made++;
    }
    process.stdout.write(
      `[punchcard] 导入名单：进来 ${made}，跳过（在册号码）${dup}，空行 ${empty}\n`
    );
    ctx.redirect(`/staff/import?ok=1&n=${made}&d=${dup}&e=${empty}`);
  }), { maxBody: 2 * 1024 * 1024 });

  /* ------------------------------------------------------- 设置（店主自己定） */

  router.get('/staff/settings', guard((ctx) => {
    // ⭐ v0.11.4：备份时间按店里那台机器的时区显示（文件名还是机器真相，不改）。
    const tz = time.tzFromCookies(ctx.cookies);
    const last = config.backupEnabled ? backup.lastBackup(config.backupDir) : null;
    const lastText = last
      ? time.fmtDateTime(new Date(last.mtime), tz)
      : t.backup_none;

    // 还原结果提示。走 query 参数，不存状态 —— 刷新一次就没了。
    const flash = (() => {
      if (ctx.query.get('ok') === 'restored') {
        const perkMissing = ctx.query.get('perk') === 'missing';
        return `<div class="card"><div class="ok">${esc(t.restore_done)}</div>${perkMissing ? `<div class="err">${esc(t.restore_perk_missing)}</div>` : ''}</div>`;
      }
      if (ctx.query.get('err') === 'pin') return `<div class="card"><div class="err">${esc(t.restore_wrong_pin)}</div></div>`;
      if (ctx.query.get('err') === 'off') return `<div class="card"><div class="err">${esc(t.restore_off)}</div></div>`;
      if (ctx.query.get('err') === 'restore') return `<div class="card"><div class="err">${esc(t.restore_failed)}</div></div>`;
      // ⭐ P1-5 收款码上传的结果。
      if (ctx.query.get('ok') === 'qr') return `<div class="card"><div class="ok">${esc(t.staff_qrpay_present)}</div></div>`;
      if (ctx.query.get('ok') === 'qr_cleared') return `<div class="card"><div class="ok">${esc(t.staff_qrpay_none)}</div></div>`;
      if (ctx.query.get('err') === 'qr_big') return `<div class="card"><div class="err">${esc(t.staff_qrpay_too_big)}</div></div>`;
      if (ctx.query.get('err') === 'qr_type') return `<div class="card"><div class="err">${esc(t.staff_qrpay_bad_type)}</div></div>`;
      if (ctx.query.get('err') === 'qr_none') return `<div class="card"><div class="err">${esc(t.staff_qrpay_no_file)}</div></div>`;
      if (ctx.query.get('err') === 'note_cut') return `<div class="card"><div class="err">${esc(t.staff_note_cut)}</div></div>`;
      return '';
    })();

    // 备份列表 + 还原入口。还原是破坏性动作：必须再输一次 PIN。
    const backups = config.backupEnabled ? backup.listBackups(config.backupDir) : [];
    const restoreBlock = backups.length
      ? backups.map((b) => {
        const when = time.fmtDateTime(new Date(b.mtime), tz);
        const fieldId = 'pin_' + b.name.replace(/[^A-Za-z0-9]/g, '_');
        return `
  <div class="kv"><span>${esc(when)}</span><b>${esc(b.name)}</b></div>
  <form method="post" action="/staff/restore" style="margin:.4rem 0 1rem">
    <input type="hidden" name="name" value="${esc(b.name)}">
    <div class="field">
      <label for="${esc(fieldId)}">${esc(t.restore_pin_confirm)}</label>
      <input id="${esc(fieldId)}" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" placeholder="${esc(t.pin_ph)}" required>
    </div>
    <button class="ghost" type="submit">${esc(t.restore_do)}</button>
  </form>`;
      }).join('')
      : `<p class="hint">${esc(t.restore_none)}</p>`;

    // ⭐ 店主自己写的那两段（作者 2026-11-09）：顾客第一屏显示。留空就不显示。
    const welcomeValue = dbmod.getSetting(db, 'welcome_message', '');
    const introValue = dbmod.getSetting(db, 'shop_intro', '');
    // ⭐ 店主自己的社交账号/链接（作者 2026-11-21）：一行一条，顾客页上能看到。
    const socialsValue = shopfront.shopSocials(db, dbmod).join('\n');
    // ⭐⭐ 顾客第一屏的福利文案（作者 2026-11-21）：后台自己改，顾客扫码进来第一眼就看到。
    //   这里显示的是**当前生效的那句**（没存过就是默认那句）⇒ 店主打开就看得见现在长什么样。
    const promoValue = shopfront.promoText(db, dbmod, t);
    // ⭐ 店名当前值（作者 2026-11-11 要的改名功能）。
    const storeNameValue = deps.shopName() || '';
    // ⭐ 顾客扫码入口用的「本店地址」（作者 2026-11-11 拍板）。
    const joinUrlValue = String(dbmod.getSetting(db, 'join_url', '') || '').trim();
    // ⭐⭐ v0.21.4（作者 2026-11-30）：**顾客入口地址** —— 柜台那张二维码指向它。
    //   ⭐ 为什么必须跟 join_url 分开存：
    //     · join_url 兼着「店员扫码认人」那个码 —— 那个码**必须**指向店内局域网地址
    //       （店员后台在公网是 404，店员手机不连本店 WiFi 就打不开）。
    //     · 柜台给顾客那张码要指向**顾客在哪都能打开**的地址（公网入口）。
    //   填了它 ⇒ 柜台那张码指向公网地址；没填 ⇒ 退回店内地址（跟以前一样）。
    const entryUrlValue = String(dbmod.getSetting(db, 'customer_entry_url', '') || '').trim();
    const entryJoinUrl = entryUrlValue ? `${entryUrlValue.replace(/\/+$/, '')}/join` : '';
    // ⭐⭐ v0.21.6（作者 2026-12-01）：**app 自己认出来的公网入口**（经网关的请求里学到）
    //   ＋ 它有没有自检通过（后台打了一次自己的公网 /privacy 看 200）。
    const publicBase = String(dbmod.getSetting(db, 'public_base', '') || '').trim();
    const publicBaseVerified = String(dbmod.getSetting(db, 'public_base_verified', '') || '').trim() === '1';
    // ⭐ 柜台那张码指向哪个地址：**店主手填的优先**，没填就用自动认出来的公网地址
    //   （都拿不到才退回店内地址 —— 跟以前一样）。
    const counterBase = (entryUrlValue || publicBase).replace(/\/+$/, '');
    const counterJoinUrl = counterBase ? `${counterBase}/join` : '';
    // ── P1-4~P1-7 的几组值（订阅／收款码／积点／留言）──
    //   ⭐⭐ v0.16.0：订阅的**价格／Pi 地址／付款指引**搬到了 π 图标后面的那一页
    //      （作者：「藏深一点、不直接显示，用户点一下 pi 的图标才出现」）。
    //      这一页只留「订阅状态」那一行 —— **不露价格、不露地址**。
    const qrHas = !!shopfront.paymentQr(db, dbmod);
    const pointsTargetValue = String(dbmod.getSetting(db, shopfront.KEY_POINTS_N, '') || '');
    const pointsRewardValue = String(dbmod.getSetting(db, shopfront.KEY_POINTS_REWARD, '') || '');
    const noteValue = shopfront.shopNote(db, dbmod);
    // ⭐ 导出里放什么 —— 店主自己勾的三个开关（手机号／备注／会员码）。
    const exportOpts = shopfront.exportOptions(db, dbmod);
    // ⭐⭐ v0.13.0：预约的三样设置（开不开／店主自己的预约电话／给顾客的说明）。
    const bookingOn = shopfront.bookingEnabled(db, dbmod);
    const bookingPhoneValue = shopfront.bookingPhone(db, dbmod);
    const bookingNoteValue = shopfront.bookingNote(db, dbmod);
    // ⭐⭐ v0.13.2：会员名称（店主给自己那套会员体系起的名字）。留空 ＝ 用店名。
    const memberNameValue = shopfront.memberName(db, dbmod);
    // 这次访问用的是哪个地址？是不是局域网地址（官方那条路不该给顾客用）。
    const currentBase = baseUrl(ctx);
    // ⭐⭐ v0.21.0：经网关时 host 头是**内网地址**（网关改写过的），
    //   拿它判断会误判成"局域网" ⇒ 有公网那个头就用公网那个。
    const currentIsLan = isLanHost(String(ctx.req.headers['x-forwarded-host'] || ctx.req.headers.host || ''));

    // ⭐⭐ v0.13.6：界面风格选择器（作者 2026-11-24：店主自己挑喜欢的 UI）。
    //   三个缩略图是**纯 CSS 画的**（零出网、零图像额度）—— 每张图就是那一版真样子。
    const curTheme = themeName();
    const themeBoxes = UI_THEMES.map((o) => `
    <form method="post" action="/staff/ui-theme">
      <input type="hidden" name="theme" value="${esc(o.id)}">
      <button type="submit" class="uibtn ${curTheme === o.id ? 'uibtn-cur' : ''}">
        <span class="uisw uisw-${esc(o.id)}"><span class="c"></span><span class="k"></span><span class="f"></span></span>
        <span class="uilabel">${esc(t[o.labelKey])}</span>
      </button>
    </form>`).join('\n');

    // ⭐⭐⭐ 设置页的顺序 ＝ **一步一步设置**的顺序（作者 2026-11-29 定）：
    //   ① 这台机器绑的 Pi 账号（Pi 层关着时，这块整个不出现）
    //   ② ⭐ **行业选择 —— 位置预留**（等真店数据出来再写，届时就插在这一行下面；
    //      ⛔ **不能放进上面 `${config.piEnabled ? … : ''}` 那个模板块里** ——
    //      Pi 关掉的安装也必须看得到它，违反「Pi 关掉时其他功能一切照常」）
    //   ③ 店名（＋欢迎词、店介绍）
    //   ④ 社交账号／链接（顾客怎么找到你）
    //   ⑤ 预约联系电话（顾客怎么找你）
    //   后面才是：会员名称、本店地址、召回阈值、订阅、收款码、积点、店内备注、界面语言、备份、导出。
    const body = `
${flash}
<p class="hint">${esc(t.settings_setup_hint)}</p>

${config.piEnabled ? `
<div class="card">
  <h2>${esc(t.staff_pi_store)}</h2>
  <div class="kv"><span>${esc(t.staff_pi_store)}</span><b>${esc(config.piUsername || t.staff_pi_store_none)}</b></div>
</div>
` : ''}

<div class="card">
  <h2>${esc(t.shop_info_title)}</h2>
  <p class="hint">${esc(t.shop_info_hint)}</p>
  <form method="post" action="/staff/settings">
    <div class="field">
      <label for="store_name">${esc(t.shop_name)}</label>
      <input id="store_name" name="store_name" type="text" maxlength="80"
             value="${esc(storeNameValue)}" placeholder="${esc(t.shop_name_ph)}">
    </div>
    <div class="field">
      <label for="welcome_message">${esc(t.shop_welcome)}</label>
      <input id="welcome_message" name="welcome_message" type="text" maxlength="200"
             value="${esc(welcomeValue)}" placeholder="${esc(t.shop_welcome_ph)}">
    </div>
    <div class="field">
      <label for="shop_intro">${esc(t.shop_intro)}</label>
      <textarea id="shop_intro" name="shop_intro" rows="3" maxlength="600"
                placeholder="${esc(t.shop_intro_ph)}">${esc(introValue)}</textarea>
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.shop_social_title_setting)}</h2>
  <p class="hint">${esc(t.shop_social_hint)}</p>
  <form method="post" action="/staff/settings">
    <div class="field">
      <label for="shop_socials">${esc(t.shop_social_label)}</label>
      <textarea id="shop_socials" name="shop_socials" rows="4" maxlength="2000"
                placeholder="${esc(t.shop_social_ph)}">${esc(socialsValue)}</textarea>
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.official_links_title)}</h2>
  <p class="hint">${esc(t.staff_official_links_hint)}</p>
  <form method="post" action="/staff/settings">
    <input type="hidden" name="official_links_set" value="1">
    <div class="check">
      <input id="official_links" name="official_links" type="checkbox" value="1" ${String(dbmod.getSetting(db, 'official_links', '1')) === '1' ? 'checked' : ''}>
      <label for="official_links" style="margin:0">${esc(t.staff_official_links_label)}</label>
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.booking_setting_title)}</h2>
  <p class="hint">${esc(t.booking_setting_hint)}</p>
  <form method="post" action="/staff/settings">
    <input type="hidden" name="booking_set" value="1">
    <div class="check">
      <input id="booking_enabled" name="booking_enabled" type="checkbox" value="1" ${bookingOn ? 'checked' : ''}>
      <label for="booking_enabled" style="margin:0">${esc(t.booking_setting_enable)}</label>
    </div>
    <div class="field">
      <label for="booking_phone">${esc(t.booking_setting_phone)}</label>
      <input id="booking_phone" name="booking_phone" type="tel" inputmode="tel" maxlength="40"
             value="${esc(bookingPhoneValue)}" placeholder="${esc(t.booking_setting_phone_ph)}">
      <p class="hint">${esc(t.booking_setting_phone_hint)}</p>
    </div>
    <div class="field">
      <label for="booking_note">${esc(t.booking_setting_note)}</label>
      <textarea id="booking_note" name="booking_note" rows="2" maxlength="200"
                placeholder="${esc(t.booking_setting_note_ph)}">${esc(bookingNoteValue)}</textarea>
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.promo_title_setting)}</h2>
  <p class="hint">${esc(t.promo_hint_setting)}</p>
  <form method="post" action="/staff/settings">
    <div class="field">
      <label for="promo_text">${esc(t.promo_label)}</label>
      <textarea id="promo_text" name="promo_text" rows="3" maxlength="300"
                placeholder="${esc(t.promo_default)}">${esc(promoValue)}</textarea>
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.member_name_title)}</h2>
  <p class="hint">${esc(t.member_name_hint)}</p>
  <form method="post" action="/staff/settings">
    <input type="hidden" name="member_name_set" value="1">
    <div class="field">
      <label for="member_name">${esc(t.member_name_label)}</label>
      <input id="member_name" name="member_name" type="text" maxlength="60"
             value="${esc(memberNameValue)}" placeholder="${esc(t.member_name_ph)}">
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.staff_entry_title)}</h2>
  <p class="hint">${esc(t.staff_entry_hint)}</p>
  ${publicBase ? `
  <p class="hint">${esc(t.staff_auto_entry_detected)}: <code>${esc(publicBase)}</code><br>
    ${publicBaseVerified ? esc(t.staff_auto_entry_verified) : esc(t.staff_auto_entry_unverified)}</p>` : `
  <p class="hint">${esc(t.staff_auto_entry_none)}</p>`}
  <form method="post" action="/staff/settings">
    <div class="field">
      <label for="customer_entry_url">${esc(t.staff_entry_label)}</label>
      <input id="customer_entry_url" name="customer_entry_url" type="text" maxlength="200"
             value="${esc(entryUrlValue)}" placeholder="https://...">
      ${counterJoinUrl ? `<p class="hint">${esc(t.staff_entry_join)}: <code>${esc(counterJoinUrl)}</code></p>` : ''}
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
  ${counterJoinUrl ? `
  ${qr.block(counterJoinUrl, t.staff_qr_hint, { cellSize: 8, label: t.staff_qr_card_label })}
  <p class="foot"><a href="/staff/qr">${esc(t.staff_qr_title)}</a></p>` : `
  <div class="err">${esc(t.staff_entry_notset)}</div>`}
</div>

<div class="card">
  <h2>${esc(t.staff_lan_title)}</h2>
  <p class="hint">${esc(t.staff_lan_hint)}</p>
  <form method="post" action="/staff/settings">
    <div class="field">
      <label for="join_url">${esc(t.staff_lan_label)}</label>
      <input id="join_url" name="join_url" type="text" maxlength="200"
             value="${esc(joinUrlValue)}" placeholder="http://192.168.1.10:18080">
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
  ${currentIsLan ? `
  <p class="hint">${esc(t.staff_lan_label)}: <code>${esc(currentBase)}</code></p>
  <form method="post" action="/staff/settings">
    <input type="hidden" name="join_url" value="${esc(currentBase)}">
    <button type="submit" class="ghost">${esc(t.staff_lan_use_current)}</button>
  </form>` : ''}
</div>

<div class="card">
  <h2>${esc(t.recall_days)}</h2>
  <form method="post" action="/staff/settings">
    <div class="field">
      <input id="recall_days" name="recall_days" type="number" min="0" max="365"
             value="${recallDays()}" inputmode="numeric">
      <p class="hint">${esc(t.recall_days)}</p>
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<!-- ⭐⭐ v0.30.0：店里给熟客的话 —— **写一次，全店通用**。
     店员端那块「今天可以给」每行显示的，默认就是这一句；
     某位顾客自己那一句（member_perk）写在顾客档案里，优先于它。 -->
<div class="card">
  <h2>${esc(t.staff_perk_default_label)}</h2>
  <form method="post" action="/staff/settings">
    <div class="field">
      <textarea id="perk_default" name="perk_default" rows="2" maxlength="300"
                placeholder="${esc(t.staff_perk_default_ph)}">${esc(perkDefault())}</textarea>
      <p class="hint">${esc(t.staff_perk_default_hint)}</p>
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<!-- ⭐⭐ v0.33.0：周排行榜（作者 2026-12-15 16:0x「周排行榜的活动，前三来店里消费有奖励」）。
     ① 给前三名什么 —— 店主自己写，写一次全店通用（某位顾客自己那一句优先于它）。
     ② 要不要让顾客看到**自己**的名次（默认开）。
     ⛔ 顾客那一页**永远不显示别人** —— 只显示他自己那一条。 -->
<div class="card">
  <h2>${esc(t.rank_title)}</h2>
  <form method="post" action="/staff/settings">
    <div class="field">
      <label for="rank_reward">${esc(t.rank_reward_label)}</label>
      <textarea id="rank_reward" name="rank_reward" rows="2" maxlength="200"
                placeholder="${esc(t.rank_reward_ph)}">${esc(rankReward())}</textarea>
      <p class="hint">${esc(t.rank_reward_hint)}</p>
    </div>
    <input type="hidden" name="rankboard_set" value="1">
    <div class="check">
      <input id="rankboard" name="rankboard" type="checkbox" value="1" ${rankBoardOn() ? 'checked' : ''}>
      <label for="rankboard" style="margin:0">${esc(t.staff_rank_switch)}</label>
    </div>
    <p class="hint">${esc(t.staff_rank_switch_hint)}</p>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
  <p class="hint" style="margin-top:.7rem"><a href="/staff/rank">${esc(t.rank_title)}</a></p>
</div>

<div class="card">
  <h2>${esc(t.staff_sub_title)}</h2>
  <div class="kv"><span>${esc(t.staff_sub_status)}</span><b>${esc(subStatusText(t, subscription.state(db, dbmod)))}</b></div>
  <p class="hint">${esc(t.staff_sub_status_hint)}</p>
  ${config.piEnabled
    ? shopfront.piGlyphLink(t, '/staff/subscription', t.staff_sub_deep_link)
    : `<p style="margin-top:.8rem"><a href="/staff/subscription">${esc(t.staff_sub_deep_link)}</a></p>`}
  <p class="hint">${esc(t.staff_sub_deep_hint)}</p>
</div>

<div class="card">
  <h2>${esc(t.staff_qrpay_title)}</h2>
  <p class="hint">${esc(t.staff_qrpay_hint)}</p>
  ${qrHas ? `
  <p class="qr"><img src="/shop-payment-code" alt="${esc(t.staff_qrpay_title)}"></p>
  <div class="ok">${esc(t.staff_qrpay_present)}</div>` : `
  <p class="hint">${esc(t.staff_qrpay_none)}</p>`}
  <form method="post" action="/staff/payment-qr" enctype="multipart/form-data" style="margin-top:.7rem">
    <div class="field">
      <input id="payment_qr" name="payment_qr" type="file" accept="image/png,image/jpeg">
    </div>
    <button type="submit">${esc(t.staff_qrpay_upload)}</button>
  </form>
  ${qrHas ? `
  <form method="post" action="/staff/payment-qr" style="margin-top:.5rem">
    <input type="hidden" name="remove" value="1">
    <button class="ghost" type="submit">${esc(t.staff_qrpay_clear)}</button>
  </form>` : ''}
</div>

<div class="card">
  <h2>${esc(t.staff_points_title)}</h2>
  <p class="hint">${esc(t.staff_points_hint)}</p>
  <form method="post" action="/staff/settings">
    <div class="field">
      <label for="points_target">${esc(t.staff_points_target)}</label>
      <input id="points_target" name="points_target" type="number" min="1" max="${shopfront.MAX_POINTS_TARGET}"
             value="${esc(pointsTargetValue)}" inputmode="numeric">
    </div>
    <div class="field">
      <label for="points_reward">${esc(t.staff_points_reward)}</label>
      <input id="points_reward" name="points_reward" type="text" maxlength="40"
             value="${esc(pointsRewardValue)}" placeholder="${esc(t.staff_points_reward_ph)}">
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
  <p class="hint" style="margin-top:.6rem">${esc(t.staff_points_off)}</p>
</div>

<div class="card">
  <h2>${esc(t.staff_note_title)}</h2>
  <p class="hint">${esc(t.staff_note_hint)}</p>
  <form method="post" action="/staff/settings">
    <div class="field">
      <label for="shop_note">${esc(t.staff_note_label)}</label>
      <textarea id="shop_note" name="shop_note" rows="3" maxlength="100"
                placeholder="${esc(t.staff_note_ph)}">${esc(noteValue)}</textarea>
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.staff_lang)}</h2>
  <p class="hint">${esc(t.staff_lang_hint)}</p>
  <div class="btnrow" style="margin-top:.7rem">
    <form method="post" action="/staff/language" style="flex:1">
      <input type="hidden" name="lang" value="en">
      <button class="${t.lang === 'en' ? '' : 'ghost'}" type="submit">${esc(t.lang_en)}</button>
    </form>
    <form method="post" action="/staff/language" style="flex:1">
      <input type="hidden" name="lang" value="zh-CN">
      <button class="${t.lang === 'zh' ? '' : 'ghost'}" type="submit">${esc(t.lang_zh)}</button>
    </form>
  </div>
</div>

<div class="card">
  <h2>${esc(t.backup_title)}</h2>
  <div class="kv"><span>${esc(t.backup_last)}</span><b>${esc(lastText)}</b></div>
  <form method="post" action="/staff/backup" style="margin-top:.7rem">
    <button type="submit">${esc(t.backup_now)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.restore_title)}</h2>
  <p class="hint">${esc(t.restore_hint)}</p>
  ${restoreBlock}
</div>

<div class="card">
  <h2>${esc(t.staff_export_opts_title)}</h2>
  <p class="hint">${esc(t.staff_export_opts_hint)}</p>
  <form method="post" action="/staff/settings">
    <input type="hidden" name="export_set" value="1">
    <div class="check">
      <input id="export_phone" name="export_phone" type="checkbox" value="1" ${exportOpts.phone ? 'checked' : ''}>
      <label for="export_phone" style="margin:0">${esc(t.staff_export_contact)}</label>
    </div>
    <div class="check">
      <input id="export_note" name="export_note" type="checkbox" value="1" ${exportOpts.note ? 'checked' : ''}>
      <label for="export_note" style="margin:0">${esc(t.staff_export_note)}</label>
    </div>
    <div class="check">
      <input id="export_code" name="export_code" type="checkbox" value="1" ${exportOpts.code ? 'checked' : ''}>
      <label for="export_code" style="margin:0">${esc(t.staff_export_code)}</label>
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.staff_export)}</h2>
  <p class="hint">${esc(t.export_db_hint)}</p>
  <div class="actions">
    <a href="/staff/export.csv">${esc(t.export_csv)}</a>
    <a href="/staff/export.csv?sep=semi">${esc(t.export_eu)}</a>
    <a href="/staff/export.table">${esc(t.export_copy)}</a>
    <a href="/staff/export.lines">${esc(t.export_lines)}</a>
    <a href="/staff/export.db">${esc(t.export_db)}</a>
    <a href="/staff/export-log">${esc(t.export_log_link)}</a>
  </div>
  <p class="hint" style="margin-top:.6rem">${esc(t.export_copy_hint)}</p>
  <p class="hint">${esc(t.export_phone_hint)}</p>
  <p class="hint">${esc(t.export_eu_hint)}</p>
</div>

<div class="card">
  <h2>${esc(t.staff_names_title)}</h2>
  <p class="hint">${esc(t.staff_names_hint)}</p>
  <form method="post" action="/staff/settings">
    <div class="field">
      <label for="staff_names">${esc(t.staff_names_label)}</label>
      <textarea id="staff_names" name="staff_names" rows="3" maxlength="800"
                placeholder="${esc(t.staff_names_ph)}">${esc(stafflist.list(db, dbmod).join('\n'))}</textarea>
    </div>
    <button type="submit">${esc(t.common_save)}</button>
  </form>
</div>

<div class="card">
  <h2>${esc(t.staff_import_title)}</h2>
  <p class="hint">${esc(t.staff_import_hint)}</p>
  <a class="big" href="/staff/import">${esc(t.staff_import_link)}</a>
</div>

<div class="card">
  <a class="big" href="/staff/owner-notice">${esc(t.staff_notice_link)}</a>
</div>

<div class="card">
  <h2>${esc(t.staff_ui_title)}</h2>
  <p class="hint">${esc(t.staff_ui_hint)}</p>
  <div class="uiboxes">
${themeBoxes}
  </div>
</div>

<p class="foot"><a href="/staff">${esc(t.common_back)}</a></p>`;

    ctx.html(layout(t, { title: t.staff_title, body, staff: true, extraCss: CSS_SWITCH }));
  }));

  // ⭐ 店主须知（作者 2026-11-22 要的）：装完工具的第一屏看一次（/setup），
  //   之后在设置页随时回看 —— 告知只能看一次等于没告知。
  //   同一份正文走 view.ownerNotice()，两处不会漂。
  router.get('/staff/owner-notice', guard((ctx) => {
    const body = [
      ownerNotice(t),
      '<p class="foot"><a href="/staff/settings">' + esc(t.staff_settings) + '</a></p>',
    ].join('\n');
    ctx.html(layout(t, { title: t.staff_notice_link, body, staff: true }));
  }));

  /* ------------------------------------------- 店面数据（v0.18.0） */

  //   ⭐⭐ 为什么单独一页、**不进店员首页**：
  //     《应用规格》F17 的纪律 —— **不做 KPI 施压**：安静那天绕开数字，
  //     不出现 0／空／冷清。⇒ 这些数不进每天必看的首屏，店主想看时自己点开。
  //     ⭐ 入口塞在首页**折叠着的**「更多操作」里 ⇒ 首屏一个像素都不变，
  //       已经录好的 EN 成片与八张截图都不用重拍。
  //
  //   三个数：回头率／召回转化率（F11 那两个数）／活动前后客流对照。
  //   两个他自己填的：活动开始日／活动力度 —— 全在 settings 表里，零新表。
  //   ⛔ 活动前后那段**只摆两个数，不断言因果**（F13 的老规矩：给的是过去，不做预测）。
  //
  //   ⭐⭐ v0.19.0：第三样换掉了 —— 不再是店主填「本店位置」，
  //     改成**顾客自己填他住在哪一带**（作者 2026-11-28 拍板）。
  //     这一页只做**分组统计**：谁说过就并成一组，没说过的不进任何一组。
  router.get('/staff/insights', guard((ctx) => {
    const tz = time.tzFromCookies(ctx.cookies);
    const rep = insights.repeatRate(db);
    const conv = insights.recallConversion(db);
    const sinceRaw = String(dbmod.getSetting(db, 'promo_since', '') || '');
    const strengthRaw = String(dbmod.getSetting(db, 'promo_strength', '') || '');
    const promiseN = String(dbmod.getSetting(db, 'points_target', '') || '');
    const cmp = insights.promoCompare(db, tz, sinceRaw);
    // ⭐⭐ v0.19.0：街区分组（顾客自己填的）—— 只摆"谁说过"，不摆地图、不推断距离。
    const ag = insights.areaGroups(db);

    const fill = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));

    const repeatLine = rep.total
      ? fill(t.ins_repeat_value, { back: rep.back, total: rep.total, pct: rep.pct })
      : '';
    const convLine = conv.total
      ? fill(t.ins_recall_value, { back: conv.back, total: conv.total, pct: conv.pct })
      : '';

    // ⭐ 力度还没填 ⇒ 告诉他「现在承诺的满 N 次」可以先当代理（F18 那句「先拿它顶着」的用法）。
    const strengthHint = strengthRaw
      ? t.ins_strength_set
      : (promiseN ? fill(t.ins_strength_proxy, { n: promiseN }) : t.ins_strength_hint);

    let promoBlock;
    if (!cmp) {
      promoBlock = `<p class="hint">${esc(t.ins_promo_none)}</p>`;
    } else if (cmp.future) {
      promoBlock = `<p class="hint">${esc(t.ins_promo_future)}</p>`;
    } else if (cmp.beforeTotal === 0 && cmp.afterTotal === 0) {
      promoBlock = `<p class="hint">${esc(t.ins_promo_norec)}</p>`;
    } else {
      const dayTxt = fill(t.ins_days, { n: cmp.days });
      promoBlock = `
  <div class="kv"><span>${esc(t.ins_promo_before)} (${esc(dayTxt)})</span><b>${esc(fill(t.ins_promo_avg, { n: cmp.beforeAvg }))}</b></div>
  <div class="kv"><span>${esc(t.ins_promo_after)} (${esc(dayTxt)})</span><b>${esc(fill(t.ins_promo_avg, { n: cmp.afterAvg }))}</b></div>`;
    }

    // ⭐⭐ v0.19.0：顾客住在哪一带（**顾客自己填的**）。
    //   ⛔ 空 = 没说 ⇒ 不进任何一组（也不推断、不猜）。
    const whereBlock = `
<div class="card">
  <h2>${esc(t.ins_where_title)}</h2>
  <p class="hint">${esc(t.ins_where_hint)}</p>
  ${ag.groups.length
    ? ag.groups.map((g) => `<div class="kv"><span>${esc(g.area)}</span><b>${esc(fill(t.ins_where_row, { n: g.count }))}</b></div>`).join('\n')
    : `<p class="hint">${esc(t.ins_where_none)}</p>`}
  ${ag.none > 0 ? `<div class="kv"><span>${esc(t.ins_where_unsaid)}</span><b>${esc(fill(t.ins_where_row, { n: ag.none }))}</b></div>` : ''}
</div>`;

    const body = `
<div class="card">
  <h2>${esc(t.staff_insights_title)}</h2>
  <p class="hint">${esc(t.staff_insights_hint)}</p>
</div>

<div class="card">
  <p class="hint">${esc(t.ins_repeat_hint)}</p>
  ${repeatLine
    ? `<div class="kv"><span>${esc(t.ins_repeat_title)}</span><b>${esc(repeatLine)}</b></div>`
    : `<p class="hint">${esc(t.ins_repeat_none)}</p>`}
</div>

<div class="card">
  <p class="hint">${esc(t.ins_recall_hint)}</p>
  ${convLine
    ? `<div class="kv"><span>${esc(t.ins_recall_title)}</span><b>${esc(convLine)}</b></div>`
    : `<p class="hint">${esc(t.ins_recall_none)}</p>`}
</div>

<div class="card">
  <h2>${esc(t.ins_promo_title)}</h2>
  <p class="hint">${esc(t.ins_promo_hint)}</p>
  ${promoBlock}
</div>

${whereBlock}

<form method="post" action="/staff/insights" class="card">
  <div class="field">
    <label for="promo_since">${esc(t.ins_promo_since)}</label>
    <input id="promo_since" name="promo_since" type="date" value="${esc(sinceRaw)}">
  </div>
  <div class="field">
    <label for="promo_strength">${esc(t.ins_strength_title)}</label>
    <input id="promo_strength" name="promo_strength" type="number" min="0" max="10000" step="1" value="${esc(strengthRaw)}" placeholder="${esc(t.ins_strength_ph)}">
    <p class="hint">${esc(strengthHint)}</p>
  </div>
  <button type="submit">${esc(t.ins_save)}</button>
</form>

<p class="foot"><a href="/staff">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.staff_insights_title, body, staff: true }));
  }));

  router.post('/staff/insights', guard((ctx) => {
    // 活动开始日：只认 YYYY-MM-DD（⛔ 认不出来就不写 —— 别存一堆乱字符串进去）。
    const since = String(ctx.body.promo_since == null ? '' : ctx.body.promo_since).trim();
    if (since === '') dbmod.setSetting(db, 'promo_since', '');
    else if (/^\d{4}-\d{2}-\d{2}$/.test(since)) dbmod.setSetting(db, 'promo_since', since);

    // 力度：一个大白话数字（0～10000）；不是数就当没填（⛔ 不猜、不替他补）。
    const strengthRaw = String(ctx.body.promo_strength == null ? '' : ctx.body.promo_strength).trim();
    const n = Number(strengthRaw);
    if (strengthRaw !== '' && Number.isFinite(n) && n >= 0 && n <= 10000) {
      dbmod.setSetting(db, 'promo_strength', String(Math.round(n)));
    } else {
      dbmod.setSetting(db, 'promo_strength', '');
    }

    // ⭐⭐ v0.19.0：店主填的「本店位置」**整条撤掉了** —— 街区改成**顾客自己填**。
    //   老库里可能还留着这个设置值 ⇒ 这里清一次（清空 = 不用了），别留脏数据。
    dbmod.setSetting(db, 'shop_area', '');

    ctx.redirect('/staff/insights');
  }));

  // ==========================================================
  // ⭐⭐⭐ v0.35.0：「这个月」三个数 ＋ 可截图成果卡
  // ==========================================================
  //
  // ⭐ 为什么是**两个**路由：
  //   `/staff/month`      —— 店主看数的那一页（三个数 ＋ 上月对比 ＋ 卡片 ＋ 单独打开的入口）
  //   `/staff/month/card` —— **只有那张卡**的一页（干净的、可以直接截图拿出去）
  //   ⭐ 成果卡是拿来"跟同行说'我这店这个月回头率 40%'"的 ⇒ 截图里不该有导航、按钮和别的卡片。
  //
  // ⛔ F17（不做 KPI 施压）：这一页**不在店员首页首屏** ⇒ 入口只放在折叠着的「更多操作」里。
  // ⛔ 钱、三档会员、Pi 权益一个字都不出现在这一页。
  // ⛔ 这些数只反映**店里记下来的**到店 —— app 自己不替店主记（F13：给的是过去，不做预测）。
  // ⛔ 没有熟客时**不摆 0%**，只给一句引导（安静的那天不出现冷清的数字）。
  // ⭐ 三个数的口径写在 lib/monthly.js 顶上（熟客/这个月回来/回头率，各是什么）。
  //
  // ⭐ 样式是**纯 CSS**（卡面全是 DOM 文本）⇒ 零图像额度、不出网、不引第三方脚本。
  //   ⭐ 不用颜色变量（主题会换）⇒ 只用 opacity 表现层次，任何主题下都读得清。
  const MONTH_CARD_CSS = `
.mcard{text-align:center;padding:1.4rem 1rem}
.mcard-shop{font-weight:700;font-size:1.02rem;margin:0 0 .25rem}
.mcard-label{opacity:.7;font-size:.92rem;margin:0}
.mcard-pct{font-size:3.3rem;font-weight:700;line-height:1.08;margin:.3rem 0 .1rem}
.mcard-sub{font-size:1rem;margin:0}
.mcard-month{opacity:.65;font-size:.88rem;margin:.55rem 0 0}
.mcard-foot{opacity:.6;font-size:.8rem;margin:.7rem 0 0;border-top:1px solid #e3ded6;padding-top:.5rem}
`;

  // 成果卡本身（两页共用）—— ⭐ 没有熟客时返回空串（不摆一张空卡）。
  const monthCardHtml = (t, d, shop) => {
    if (d.empty) return '';
    const sub = t.month_card_sub
      .replace('{back}', () => String(d.back))
      .replace('{regulars}', () => String(d.regulars));
    return `
<div class="card mcard">
  <p class="mcard-shop">${esc(shop)}</p>
  <p class="mcard-label">${esc(t.month_card_label)}</p>
  <p class="mcard-pct">${esc(String(d.pct))}%</p>
  <p class="mcard-sub">${esc(sub)}</p>
  <p class="mcard-month">${esc(d.label)}</p>
  <p class="mcard-foot">${esc(t.month_card_foot)}</p>
</div>`;
  };

  const monthShopName = () => String(dbmod.getSetting(db, 'store_name', '') || '').trim();

  router.get('/staff/month', guard((ctx) => {
    const tz = time.tzFromCookies(ctx.cookies);
    const d = monthly.monthly(db, tz, t.lang);
    const shop = monthShopName() || t.app_name;
    const card = monthCardHtml(t, d, shop);
    let body;
    if (d.empty) {
      // ⭐ 没有熟客 ⇒ 只给一句引导，**不摆 0 / 0%**（F17）。
      body = `
<div class="card">
  <h1>${esc(t.month_title)}</h1>
  <p class="hint">${esc(t.month_hint)}</p>
  <p>${esc(d.noVisits ? t.month_novisits : t.month_empty)}</p>
</div>`;
    } else {
      const prevLine = d.prevPct === null ? '' : `<p class="hint">${esc(t.month_prev
        .replace('{pct}', () => String(d.prevPct))
        .replace('{back}', () => String(d.prevBack))
        .replace('{regulars}', () => String(d.regulars)))}</p>`;
      body = `
<div class="card">
  <h1>${esc(t.month_title)}</h1>
  <p class="hint">${esc(t.month_hint)}</p>
</div>
${card}
<p class="foot"><a href="/staff/month/card">${esc(t.month_card_open)}</a></p>
<div class="card">
  <div class="kv"><span>${esc(t.month_k_regulars)}</span><b>${esc(String(d.regulars))}</b></div>
  <div class="kv"><span>${esc(t.month_k_back)}</span><b>${esc(String(d.back))}</b></div>
  <div class="kv"><span>${esc(t.month_k_pct)}</span><b>${esc(String(d.pct))}%</b></div>
  ${prevLine}
</div>`;
    }
    ctx.html(layout(t, { title: t.month_title, body, staff: true, extraCss: MONTH_CARD_CSS }));
  }));

  // ⭐⭐ 只放那张卡的一页 —— 店主可以直接截这一屏拿出去。
  //   ⛔ 仍然要 PIN（guard）：这些是**这家店的数**，不是公开页。
  //   ⛔ 这一页不放退出按钮、不放导航 ⇒ 截出来的图干净。
  router.get('/staff/month/card', guard((ctx) => {
    const tz = time.tzFromCookies(ctx.cookies);
    const d = monthly.monthly(db, tz, t.lang);
    const shop = monthShopName() || t.app_name;
    const card = monthCardHtml(t, d, shop);
    const body = (card || `<div class="card"><p>${esc(d.noVisits ? t.month_novisits : t.month_empty)}</p></div>`)
      + `<p class="foot"><a href="/staff/month">${esc(t.month_title)}</a></p>`;
    ctx.html(layout(t, { title: t.month_card_title.replace('{shop}', () => shop), body, extraCss: MONTH_CARD_CSS }));
  }));

  router.post('/staff/settings', guard((ctx) => {
    const n = Number.parseInt(String(ctx.body.recall_days || ''), 10);
    if (Number.isFinite(n) && n >= 0 && n <= 365) {
      dbmod.setSetting(db, 'recall_days', String(n));
    }
    // ⭐ 店主自己写的那两段（作者 2026-11-09）：存进 settings 表，跟着店走。
    //   ⛔ 存空串就是「不显示」—— 页面不会冒出「（没写）」这种空话。
    // ⭐ 店名（作者 2026-11-11 要的）：以前只能在 setup 填一次，填错就永远改不了。
    //   ⛔ 空值不写：这页有好几个表单都 POST 到 /staff/settings，
    //      其他表单不带 store_name，不能让它把店名抹掉。
    const rawStoreName = String(ctx.body.store_name || '').trim().slice(0, 80);
    if (rawStoreName) dbmod.setSetting(db, 'store_name', rawStoreName);
    // ⭐ 只在这个表单真的带了这两个字段时才写（作者 2026-11-11 发现的一个坑）：
    //    以前是「只要 POST 到 /staff/settings 就写」—— 于是「只改召回天数」的那个表单
    //    会把店主写的欢迎词和小店介绍当场抹掉。带字段才写，才对。
    if ('welcome_message' in ctx.body) {
      dbmod.setSetting(db, 'welcome_message', String(ctx.body.welcome_message || '').trim().slice(0, 200));
    }
    if ('shop_intro' in ctx.body) {
      dbmod.setSetting(db, 'shop_intro', String(ctx.body.shop_intro || '').trim().slice(0, 600));
    }
    // ⭐⭐ v0.30.0：店里给熟客的话（写一次，全店通用）。
    //   ⛔ 同样「**带字段才写**」—— 这页好几个表单都 POST 到 /staff/settings，
    //      不带这个字段的表单不能把它抹掉。
    if ('perk_default' in ctx.body) {
      dbmod.setSetting(db, 'perk_default', String(ctx.body.perk_default || '').trim().slice(0, 300));
    }
    // ⭐⭐ v0.33.0：周排行榜 —— 给前三名的那句话 ＋ 要不要让顾客看到自己的名次。
    //   ⭐ 同样「**带字段才写**」—— 这一页好几个表单都 POST 到 /staff/settings，
    //     不带这个字段的表单不能把它抹掉。
    if ('rank_reward' in ctx.body) {
      dbmod.setSetting(db, 'rank_reward', String(ctx.body.rank_reward || '').trim().slice(0, 200));
    }
    if ('rankboard_set' in ctx.body) {
      dbmod.setSetting(db, 'rankboard', ctx.body.rankboard === '1' ? '1' : '0');
    }
    // ⭐ 店主自己的社交账号/链接（作者 2026-11-21）。一行一条，最多 10 条。
    //   ⛔ 只存纯文本：页面上转义后显示；链接只认 http/https/tel/mailto（shopfront 里过滤）。
    if ('shop_socials' in ctx.body) {
      const lines = String(ctx.body.shop_socials || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, shopfront.MAX_SHOP_SOCIALS)
        .map((s) => s.slice(0, shopfront.MAX_SHOP_SOCIAL_LEN));
      dbmod.setSetting(db, shopfront.KEY_SHOP_SOCIALS, lines.join('\n'));
    }
    // ⭐⭐ v0.22.0：顾客页最底下那几行「关于会员册这个软件」—— **店主可一键关掉**。
    //   ⭐ 勾选框没勾 = 提交时 body 里没有这个字段 ⇒ 这里存 '0'（关掉）。
    //   ⛔ 带标记字段才写 —— 这一页好几个表单都 POST 到 /staff/settings。
    if ('official_links_set' in ctx.body) {
      dbmod.setSetting(db, 'official_links', ctx.body.official_links ? '1' : '0');
    }
    // ⭐⭐ v0.12.0：店员名单（一行一个名字）。
    //   ⛔ 带字段才写 —— 这一页好几个表单都 POST 到 /staff/settings，别把它们顺手抹掉。
    //   ⭐ 名单是空的 ⇒ 整个「谁在操作」那块就不出现（一家只有一个人看店的店看不到它）。
    if ('staff_names' in ctx.body) {
      stafflist.save(db, dbmod, ctx.body.staff_names);
    }
    // ⭐⭐ 顾客第一屏的福利文案（作者 2026-11-21：「这个话术可以在后台自行配置…
    //   要让顾客扫码进界面第一眼就能看到」）。
    //   ⭐ 带字段才写 —— 这一页好几个表单都 POST 到 /staff/settings，别的表单不带它，
    //     不能让它们顺手把店主写的这句抹掉。
    //   ⭐ 写空 = 整块不显示（店主能自己关掉）。
    if ('promo_text' in ctx.body) {
      dbmod.setSetting(db, shopfront.KEY_PROMO, String(ctx.body.promo_text || '').trim().slice(0, shopfront.MAX_PROMO_LEN));
    }
    // ⭐ 顾客扫码入口的「本店地址」（作者 2026-11-11 拍板）。
    //    ⛔ 只认 http:// / https:// 开头、不含空白和引号的 —— 它会被拼进二维码和页面。
    //    ⛔ 空 = 回到自动（用当前访问地址）；这个表单没带这个字段 = 不动它。
    if ('join_url' in ctx.body) {
      const rawJoinUrl = String(ctx.body.join_url || '').trim().replace(/\/+$/, '').slice(0, 200);
      if (!rawJoinUrl) dbmod.setSetting(db, 'join_url', '');
      else if (/^https?:\/\/[^\s"'<>\\]{4,190}$/i.test(rawJoinUrl)) dbmod.setSetting(db, 'join_url', rawJoinUrl);
    }
    // ⭐ v0.21.4（作者 2026-11-30）：**顾客入口地址** —— 柜台那张二维码指向它。
    //   ⛔ 跟 join_url 分开存：join_url 还得给「店员扫码认人」那个码用（必须局域网）。
    //   ⛔ 校验跟 join_url 同一套：只认 http/https、不含空白与引号（它会被拼进二维码和页面）。
    if ('customer_entry_url' in ctx.body) {
      const rawEntryUrl = String(ctx.body.customer_entry_url || '').trim().replace(/\/+$/, '').slice(0, 200);
      if (!rawEntryUrl) dbmod.setSetting(db, 'customer_entry_url', '');
      else if (/^https?:\/\/[^\s"'<>\\]{4,190}$/i.test(rawEntryUrl)) dbmod.setSetting(db, 'customer_entry_url', rawEntryUrl);
    }

    // ⭐⭐⭐ P1-4~P1-7（2026-11-13 修改单）：这一页上新添的几组设置。
    //   ⛔ 一律「**带字段才写**」—— 这一页有好几个表单都 POST 到 /staff/settings，
    //      别的表单不带这些字段，不能让它们把这些设置顺手抹掉。
    //   ⛔ 改地址不用重出镜像 —— 它只是 settings 表里的一个值。
    // ── P1-4 订阅 ──
    //   ⭐⭐ v0.16.0：订阅的三格（π 标识开关／开发者 Pi 地址／到期日）**搬走了** ——
    //      现在在 /staff/subscription（π 图标后面那一页）自己 POST 自己。
    //      ⛔ 这里**不再写**这三个字段 —— 一个地方写，才不会两处打架。
    // ── P1-6 积点 ──
    //   ⭐ 「满 N 次」留空 = 关闭活动；「送什么」是店主自己写的一句话（顾客页原样显示）。
    if ('points_target' in ctx.body || 'points_reward' in ctx.body) {
      const rawTarget = String(ctx.body.points_target || '').trim();
      const reward = String(ctx.body.points_reward || '').trim().slice(0, 40);
      if (!rawTarget) {
        dbmod.setSetting(db, shopfront.KEY_POINTS_N, '');
        dbmod.setSetting(db, shopfront.KEY_POINTS_REWARD, '');
      } else {
        const n = Number.parseInt(rawTarget, 10);
        if (Number.isFinite(n) && n >= 1 && n <= shopfront.MAX_POINTS_TARGET) {
          dbmod.setSetting(db, shopfront.KEY_POINTS_N, String(n));
          dbmod.setSetting(db, shopfront.KEY_POINTS_REWARD, reward);
        }
      }
    }
    // ── P1-7 留言 ──
    //   ⭐ 纯文本：存进去之前截到 100 字；⛔ 不存 HTML、不存链接（页面上一律按纯文本转义显示）。
    let noteCut = false;
    if ('shop_note' in ctx.body) {
      const raw = String(ctx.body.shop_note || '').trim();
      const cut = raw.slice(0, 100);
      noteCut = cut.length < raw.length;
      dbmod.setSetting(db, shopfront.KEY_NOTE, cut);
    }
    // ── 导出里放什么（作者 2026-11-21：这是店主自己的事，app 只给他开关）──
    //   ⭐ 开关用「隐藏标记字段 + 复选框」：没勾选时复选框压根不会提交，
    //      光看字段在不在分不出「没改」和「关掉了」。
    //   ⛔ 别在别的表单里顺手写这三个 —— 这一页有好几个表单都 POST 到 /staff/settings。
    if ('export_set' in ctx.body) {
      dbmod.setSetting(db, shopfront.KEY_EXPORT_PHONE, ctx.body.export_phone === '1' ? '1' : '0');
      dbmod.setSetting(db, shopfront.KEY_EXPORT_NOTE, ctx.body.export_note === '1' ? '1' : '0');
      dbmod.setSetting(db, shopfront.KEY_EXPORT_CODE, ctx.body.export_code === '1' ? '1' : '0');
    }
    // ── v0.13.0 预约 ──
    //   ⭐ 带字段才写（这一页好几个表单都 POST 到 /staff/settings）。
    //   ⭐ 开关用「隐藏标记字段 + 复选框」：没勾选时复选框压根不会提交，
    //     光看字段在不在分不出「没改」和「关掉了」。
    //   ⭐ 预约电话是**店主自己的**电话 —— 它会出现在顾客页上（顾客打给他），
    //     所以只收纯文本（页面上一律转义显示），⛔ 不存 HTML、不塞链接。
    //   ⭐ 电话里带不带 + 都行 —— 它是给人看的，不是用来判重的。
    if ('booking_set' in ctx.body) {
      dbmod.setSetting(db, shopfront.KEY_BOOKING_ENABLED, ctx.body.booking_enabled === '1' ? '1' : '0');
      const rawPhone = String(ctx.body.booking_phone || '').trim().slice(0, shopfront.MAX_BOOKING_PHONE_LEN);
      dbmod.setSetting(db, shopfront.KEY_BOOKING_PHONE, rawPhone);
      dbmod.setSetting(db, shopfront.KEY_BOOKING_NOTE,
        String(ctx.body.booking_note || '').trim().slice(0, shopfront.MAX_BOOKING_NOTE_LEN));
    }
    // ⭐⭐ v0.13.2：会员名称。**带字段才写**（同一套规矩）——
    //   别的表单提交时不带 member_name_set，就绝不会把这里清掉。
    //   填空 ＝ 收回名字（顾客那边就退回用店名）。
    if ('member_name_set' in ctx.body) {
      dbmod.setSetting(db, shopfront.KEY_MEMBER_NAME,
        String(ctx.body.member_name || '').trim().slice(0, shopfront.MAX_MEMBER_NAME_LEN));
    }
    ctx.redirect(noteCut ? '/staff/settings?err=note_cut' : '/staff/settings');
  }));

  /* ------------------------- v0.16.0：订阅与付款（藏在 π 图标后面那一页） */

  // ⭐⭐⭐ 作者 2026-11-26：「现在改成 pi 付款可以显示，只是藏的深一点、不直接显示，
  //   还需要用户点一下 pi 的图标才出现。」
  //
  //   ⛔ 这一页**只在店员后台** —— 顾客页一个字都没改（/pi-note 还是那句「本店支持 Pi」）。
  //   ⛔ Pi 层关掉的安装：价格／Pi 地址／那个 π 图标**整个不出现** —— 拔掉就要真的拔掉；
  //      只剩「订阅有效至」这一行（那是**业务**状态，不是 Pi 功能）。
  //   ⭐ 到期后这一页照样能进 —— 它就是续费的入口（店员端只读，但到期日能改）。
  router.get('/staff/subscription', guard((ctx) => {
    const st = subscription.state(db, dbmod);
    const amount = st.amount;
    // ⭐ 填了具体数量，价格那行就显示真数字；没填还是原来那句「X Pi」。
    const priceText = amount ? t.staff_sub_price.replace('X Pi', () => amount) : t.staff_sub_price;
    const addrValue = shopfront.piAddress(db, dbmod);
    const body = `
<div class="card">
  <h2>${esc(t.staff_sub_title)}</h2>
  <div class="kv"><span>${esc(t.staff_sub_status)}</span><b>${esc(subStatusText(t, st))}</b></div>
  <p class="hint">${esc(t.staff_sub_status_hint)}</p>
</div>
${config.piEnabled ? `
<div class="card">
  <h2>${esc(t.staff_sub_price_label)}</h2>
  <div class="kv"><span>${esc(t.staff_sub_price_label)}</span><b>${esc(priceText)}</b></div>
  <p class="hint">${esc(t.staff_sub_price_hint)}</p>
  <h2 style="margin-top:1.1rem">${esc(t.staff_sub_steps)}</h2>
  <ol>
    <li>${esc(t.staff_sub_step1)}</li>
    <li>${esc(t.staff_sub_step2)}</li>
  </ol>
  <p class="hint">${esc(t.staff_sub_manual)}</p>
</div>` : ''}
<form method="post" action="/staff/subscription" class="card">
  ${config.piEnabled ? `
  <input type="hidden" name="pi_mark_set" value="1">
  <div class="check">
    <input id="pi_mark" name="pi_mark" type="checkbox" value="1" ${shopfront.piMarkEnabled(db, dbmod, config) ? 'checked' : ''}>
    <label for="pi_mark" style="margin:0">${esc(t.staff_sub_mark)}</label>
  </div>
  <div class="field">
    <label for="pi_dev_address">${esc(t.staff_sub_address)}</label>
    <div class="readonly" id="pi_dev_address">${esc(addrValue) || '-'}</div>
    <p class="hint">${esc(t.staff_sub_address_hint)}</p>
    ${addrValue ? shopfront.copyButton(t, addrValue) : ''}
  </div>
  <div class="field">
    <label for="pi_sub_amount">${esc(t.staff_sub_amount)}</label>
    <input id="pi_sub_amount" name="pi_sub_amount" type="text" maxlength="20" inputmode="numeric"
           value="${esc(amount)}" placeholder="${esc(t.staff_sub_amount_ph)}">
    <p class="hint">${esc(t.staff_sub_amount_hint)}</p>
  </div>` : ''}
  <div class="field">
    <label for="pi_sub_until">${esc(t.staff_sub_until)}</label>
    <input id="pi_sub_until" name="pi_sub_until" type="text" maxlength="20"
           value="${esc(st.until)}" placeholder="2026-12-16">
    <p class="hint">${esc(t.staff_sub_until_hint)}</p>
  </div>
  <button type="submit">${esc(t.common_save)}</button>
</form>
<p class="foot"><a href="/staff/settings">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.staff_sub_title, body, staff: true }));
  }));

  // ⭐ 到期日、Pi 数量、地址、π 标识开关 —— 全在这一页写。
  //   ⭐⭐ 这一条路由**不在到期锁的名单里** —— 它就是解锁的那条路。
  router.post('/staff/subscription', guard((ctx) => {
    // ⭐ 到期日：空 = 没设 = **不锁**；⛔ 假日期（2026-02-30）当没填。
    if ('pi_sub_until' in ctx.body) {
      const until = String(ctx.body.pi_sub_until || '').trim().slice(0, 20);
      if (!until) dbmod.setSetting(db, subscription.KEY_PI_UNTIL, '');
      else if (subscription.parseDate(until)) dbmod.setSetting(db, subscription.KEY_PI_UNTIL, until);
    }
    // ⭐ 本期应付的 Pi 数量：只认纯数字（人工填，开发者告知）。
    if ('pi_sub_amount' in ctx.body) {
      const raw = String(ctx.body.pi_sub_amount || '').trim().slice(0, 20);
      dbmod.setSetting(db, subscription.KEY_PI_AMOUNT, /^\d{1,20}$/.test(raw) ? raw : '');
    }
    // ⛔ Pi 层关掉时，下面那两格**不写** —— 拔掉就要真的拔掉。
    if (config.piEnabled) {
      // ⭐ 开关用「隐藏标记字段 + 复选框」：没勾选时复选框压根不会提交，
      //   光看字段在不在分不出「没改」和「关掉了」。
      if ('pi_mark_set' in ctx.body) {
        dbmod.setSetting(db, shopfront.KEY_PI_MARK, ctx.body.pi_mark === '1' ? '1' : '0');
      }
      // ⛔⛔⛔ v0.21.4（作者 2026-12-02 拍板）：**这里不再接受店主改开发方 Pi 地址**。
      //   以前这段是：POST 提交什么地址就写进库什么地址 ⇒ 店主把它改成自己的地址，
      //   订阅费（付给开发方的）就进了店主的口袋。
      //   现在地址**由 app 包下发**（lib/config.js 的 devPiAddress），
      //   店员端只读；就算有人伪造这个字段提交进来，也**直接不认**（什么都不写）。
      //   ⛔ 别再把写地址的路加回来。
      if ('pi_dev_address' in ctx.body) {
        process.stdout.write('[punchcard] 忽略了一次改开发方 Pi 地址的提交（地址由 app 包下发，店主改不了）\n');
      }
    }
    ctx.redirect('/staff/subscription');
  }));

  /* --------------- v0.36.1：模块目录（只读展示，预留模块标「暂未开发」） */

  // ⭐⭐ 作者 2026-12-16：「至少要在后台能显示这几个预留的模块，显示目前暂未开发」。
  //
  //   ⛔ 这一页**只读**：没有表单、没有 POST、没有开关 —— 预留模块一个都没做，
  //      不许在这里出现任何「已实现」的口吻（手册：不得把规划功能描述为已实现）。
  //   ⛔ 不碰 settings、不加表、不改任何现有行为 —— 只是把 lib/modules.js 那份
  //      声明念出来给人看。
  //   ⭐ GET 路由 ⇒ 订阅到期后照样能看（到期只挡写操作，见上面的 isWritePath）。
  router.get('/staff/modules', guard((ctx) => {
    const label = (k) => String(t[k] === undefined ? k : t[k]);
    const item = (m) => {
      const planned = m.status === modules.STATUS.PLANNED;
      return `
<div class="field">
  <div class="kv"><span>${esc(label(m.titleKey))}</span><b>${planned ? esc(t.mod_badge_planned) : ''}</b></div>
  <p class="hint">${esc(label(m.descKey))}</p>
</div>`;
    };
    const body = `
<div class="card">
  <h2>${esc(t.mod_title)}</h2>
  <p class="hint">${esc(t.mod_hint)}</p>
</div>
<div class="card">
  <h2>${esc(t.mod_active_title)}</h2>
  ${modules.active().map(item).join('')}
</div>
<div class="card">
  <h2>${esc(t.mod_planned_title)}</h2>
  ${modules.planned().map(item).join('')}
</div>
<p class="foot"><a href="/staff">${esc(t.common_back)}</a></p>`;
    ctx.html(layout(t, { title: t.mod_title, body, staff: true }));
  }));

  /* ------------------------------------------- P1-5：店主自己的收款码图片 */

  // ⭐⭐ 只做两件事：**原样存**、**原样显示**。
  //   ⛔ 不生成二维码、不解析图片内容、不判断币种、不 OCR、不加金额、不对账。
  //   ⛔ 不落盘 —— 字节直接进数据库，所以没有路径穿越、没有残留文件。
  //   ⭐ 这张码是**店主自己的**（法币也行、Pi 也行）—— 工具不规定、不推荐、不干预。
  //   ⭐ 替换上传：再传一张就换掉了，顾客页立刻是新的（响应都是 no-store，不留缓存）。
  router.post('/staff/payment-qr', guard((ctx) => {
    if (String(ctx.body.remove || '') === '1') {
      dbmod.setSetting(db, shopfront.KEY_PAY_QR, '');
      process.stdout.write('[punchcard] 店主删掉了收款码图片\n');
      ctx.redirect('/staff/settings?ok=qr_cleared');
      return;
    }
    const f = ctx.files && ctx.files.payment_qr;
    if (!f || !f.data || !f.data.length) {
      ctx.redirect('/staff/settings?err=qr_none');
      return;
    }
    if (f.data.length > shopfront.MAX_QR_BYTES) {
      ctx.redirect('/staff/settings?err=qr_big');
      return;
    }
    if (!shopfront.QR_TYPES.includes(f.contentType)) {
      ctx.redirect('/staff/settings?err=qr_type');
      return;
    }
    const dataUrl = `data:${f.contentType};base64,${f.data.toString('base64')}`;
    dbmod.setSetting(db, shopfront.KEY_PAY_QR, dataUrl);
    process.stdout.write(`[punchcard] 店主换了收款码图片（${f.contentType}，${f.data.length} 字节）\n`);
    ctx.redirect('/staff/settings?ok=qr');
  }), { maxBody: 3 * 1024 * 1024 });

  /* ------------------------------------------------------- 换界面语言 */

  // ⭐ 换语言（作者 2026-11-09：装的时候选错了也能改）。
  //   存进 settings —— 这个值跟着店走，不在 .env 里；换机器、重装都还在。
  //   ⛔ 只认两个：en / zh-CN。别的值一律当 en。
  //   ⭐ 立刻生效：不用重启容器，刷新页面就是新的语言。
  //   ⭐ 顾客页面用的是同一个文案对象 —— 所以顾客页面跟着店主一起变。
  router.post('/staff/language', guard((ctx) => {
    const want = String(ctx.body.lang || '').trim().toLowerCase();
    const lang = want.startsWith('zh') ? 'zh-CN' : 'en';
    dbmod.setSetting(db, 'locale', lang);
    config.locale = lang;
    t.setLang(lang, config.market);
    process.stdout.write(`[punchcard] 界面语言改为: ${lang}\n`);
    ctx.redirect('/staff/settings');
  }));

  /* ------------------------------------------------------- 换界面风格 */

  // ⭐⭐ 换界面风格（作者 2026-11-24：「这几版都留着吧，在后台做个主体切换的功能，
  //   用户自己选择喜欢的 UI 界面」）。
  //   存在 settings 表里（跟着店走，换机器、重装都还在）—— 不用重启容器，刷新就是新的。
  //   ⛔ 只认白名单里的三个：base / apple / warm。别的值一律当 base
  //      （不许把任意字符串拼进 CSS —— 那是样式注入的口子）。
  //   ⭐ 顾客页面跟着一起换（跟换界面语言一个道理）—— 店主挑的是自己店里的样子。
  router.post('/staff/ui-theme', guard((ctx) => {
    const want = String(ctx.body.theme || '').trim().toLowerCase();
    const name = UI_THEMES.some((o) => o.id === want) ? want : 'base';
    dbmod.setSetting(db, 'ui_theme', name);
    setTheme(name);
    process.stdout.write(`[punchcard] 界面风格改为: ${name}\n`);
    ctx.redirect('/staff/settings');
  }));


  /* ------------------------------------------------------------ 立刻备份 */

  router.post('/staff/backup', guard((ctx) => {
    if (config.backupEnabled) {
      try {
        backup.runBackup(db, config.backupDir, config.backupKeep);
      } catch (e) {
        process.stderr.write(`[punchcard] 备份失败: ${e && e.message}\n`);
      }
    }
    ctx.redirect('/staff/settings');
  }));

  /* ---------------------------------------------------------- 从备份恢复 */

  // 破坏性动作，所以要多一道 PIN。⛔ 不会自动触发 —— 只有店主点了才动。
  // ⛔ 恢复的是数据，不是权限：settings（含 PIN 哈希）和 sessions 一律不动。
  // ⛔ 还原之前先把「现在」备份一份 —— 还原错了还能退回去。
  router.post('/staff/restore', guard((ctx) => {
    const name = String(ctx.body.name || '');
    const pin = String(ctx.body.pin || '').trim();

    const hash = dbmod.getSetting(db, 'pin_hash', '');
    if (!deps.auth.verifyPin(pin, hash)) {
      ctx.redirect('/staff/settings?err=pin');
      return;
    }
    if (!config.backupEnabled) {
      ctx.redirect('/staff/settings?err=off');
      return;
    }

    try {
      // 先给现状留一份（还原错了可以再还回去）。
      backup.runBackup(db, config.backupDir, config.backupKeep);
      const counts = backup.restoreFromBackup(db, config.backupDir, name);
      process.stdout.write(
        `[punchcard] 已从备份恢复: ${name} 顾客=${counts.customers} 到店=${counts.visits} 召回=${counts.recalls} 福利=${counts.perk_claims}\n`
      );
      const perkMissing = Array.isArray(counts.missingTables) && counts.missingTables.includes('perk_claims');
      ctx.redirect('/staff/settings?ok=restored' + (perkMissing ? '&perk=missing' : ''));
    } catch (e) {
      process.stderr.write(`[punchcard] 恢复失败: ${e && e.message}\n`);
      ctx.redirect('/staff/settings?err=restore');
    }
  }));

  /* --------------------------------------------------------- 导出 CSV */

  // ⭐⭐ 导出：一份「能拿走的名单」—— **放什么由店主自己勾**（作者 2026-11-21：「这个就是店主的事情了」）。
  //
  //   为什么要重写：v0 那份 CSV 只有 id/short_code/name/phone/visits/last_seen ——
  //   对店主来说「这张表能拿去干什么」其实是空的。补上「他关心什么」「多久没来」，
  //   这张表才真的能贴进手机里的表格小程序，当跟进清单用。
  //
  //   ⭐ 表头随界面语言走 —— 这张表是给人看的。
  //   ⛔ 手机号、备注默认**不导出**（店主在设置里勾了才有）。
  const EXPORT_DAY_MS = 86400000;

  /** 导出列。顺序固定，勾选决定多出哪几列。 */
  function exportColumns(t, opts, inner, tz) {
    const cols = [
      { head: t.export_col_name, get: (r) => r.name },
      { head: t.staff_visits, get: (r) => r.visits },
      // ⭐⭐ 日期只到天（YYYY-MM-DD）：老外的表格里要能直接排序、筛日期；
      //   以前那个 `2026-11-11T12:52:38.065Z` 是机器串，还会被时区带偏一天。
      //   ⭐ v0.11.4：按**店里那台机器的时区**折算（不是 UTC）。
      { head: t.export_col_last_seen, get: (r) => contacts.fmtDate(r.last_seen, tz) },
      { head: t.export_col_days_away, get: (r) => r.days_away },
      { head: t.export_col_created, get: (r) => contacts.fmtDate(r.created_at, tz) },
      { head: t.export_col_consent, get: (r) => r.consent },
    ];
    if (opts.code) cols.splice(1, 0, { head: t.member_code, get: (r) => r.short_code });
    // ⭐ 手机号、邮箱、社交账号**共用同一个开关**（店主要联系方式就一起要）。
    //   三种各占一列、格里用 inner 分隔 —— 一行一个顾客，贴进表格正好是一行。
    //   ⭐ 手机号导出成**人写的带空格的样子**（contacts.fmtPhone），
    //   否则 Excel 会把 11 位手机号当成数字、显示成 1.38E+10。
    if (opts.phone) {
      cols.push({
        head: t.export_col_phone,
        get: (r) => r.phones.map((p) => contacts.fmtPhone(p.value, p.norm)).join(inner),
      });
      cols.push({ head: t.export_col_email, get: (r) => r.emails.join(inner) });
      cols.push({ head: t.export_col_social, get: (r) => r.socials.join(inner) });
    }
    if (opts.note) {
      cols.push({ head: t.export_col_usual, get: (r) => r.usual });
      cols.push({ head: t.export_col_last_note, get: (r) => r.last_note });
    }
    // ⭐⭐ v0.12.0：最后加一列「这条到店是谁记的」。
    //   ⭐ 放在**最后** —— 中间插一列会打乱「姓名 / 次数 / 最后到店」那个阅读顺序。
    //   ⭐ 老记录里的 'staff' 显示成「店员 / Staff」（不是一个真人的名字）。
    cols.push({ head: t.export_col_by, get: (r) => stafflist.display(r.by, t) });
    return cols;
  }

  /** 最近一次非空备注（原文）。 */
  function lastNoteOf(db, customerId) {
    const row = db.prepare(
      "SELECT note FROM visits WHERE customer_id = ? AND note IS NOT NULL AND trim(note) <> '' " +
      'ORDER BY visited_at DESC, id DESC LIMIT 1'
    ).get(customerId);
    return row ? String(row.note).trim() : '';
  }

  /** 导出用的行。**没勾的列连查都不查**。 */
  function exportRows(db, opts) {
    const rows = db.prepare(
      `SELECT c.id, c.short_code, c.display_name, c.phone, c.emails, c.contact_consent, c.created_at,
              COUNT(v.id) AS visits, MAX(v.visited_at) AS last_seen,
              (SELECT v2.created_by FROM visits v2
                WHERE v2.customer_id = c.id ORDER BY v2.visited_at DESC, v2.id DESC LIMIT 1) AS last_by
         FROM customers c
         LEFT JOIN visits v ON v.customer_id = c.id
        GROUP BY c.id
        ORDER BY c.id`
    ).all();

    // ⭐ 联系方式从 contacts 表整份拿（真相来源），按类型分列。
    const all = db.prepare('SELECT customer_id, kind, value, norm FROM customer_contacts').all();
    const byCustomer = new Map();
    for (const c of all) {
      if (!byCustomer.has(c.customer_id)) byCustomer.set(c.customer_id, []);
      byCustomer.get(c.customer_id).push(c);
    }

    return rows.map((r) => {
      const lastSeen = r.last_seen || null;
      const cs = byCustomer.get(r.id) || [];
      const pick = (kind) => cs.filter((c) => c.kind === kind);
      return {
        short_code: r.short_code || '',
        name: r.display_name || '',
        // 兜底：contacts 表里没有就退回镜像列（老库刚搬完时可能有这种行）。
        phones: cs.length ? pick('phone') : (r.phone ? [{ value: r.phone, norm: r.phone }] : []),
        emails: cs.length ? pick('email').map((c) => c.value) : (r.emails ? String(r.emails).split(',') : []),
        socials: pick('social').map((c) => c.value),
        consent: Number(r.contact_consent) === 1 ? 'yes' : 'no',
        created_at: r.created_at || '',
        visits: Number(r.visits || 0),
        last_seen: lastSeen || '',
        days_away: lastSeen
          ? Math.floor((Date.now() - new Date(lastSeen).getTime()) / EXPORT_DAY_MS)
          : '',
        // ⭐ 「他常点什么」跟事实卡用的是同一套算法（出现 ≥2 次才算）——
        //    这里不另发明一套，免得两张卡说的话不一样。
        usual: opts.note ? (recall.topUsualNote(db, r.id) || '') : '',
        last_note: opts.note ? lastNoteOf(db, r.id) : '',
        // ⭐⭐ v0.12.0：最近一次到店是谁记的（老记录是 'staff'，显示时再翻译）。
        by: r.last_by || '',
      };
    });
  }

  /** TSV 单元格：制表符和换行会撕开列，换成空格。 */
  function tsvCell(v) {
    let s = String(v === null || v === undefined ? '' : v)
      .replace(/[\t\r\n]+/g, ' ')
      .trim();
    // ⭐⭐ 公式注入：TSV 贴进表格软件（飞书 / 腾讯文档 / Sheets）一样会被当公式。
    if (FORMULA_HEAD.test(s)) s = "'" + s;
    return s;
  }

  router.get('/staff/export.csv', guard((ctx) => {
    // ⭐⭐ 两种方言，同一份数据：
    //   默认逗号 —— 美国／加拿大／Google Sheets
    //   sep=semi 分号 —— **欧洲 Excel**（德法西意…那边逗号是小数点，CSV 得分号才列得开）
    const eu = ctx.query.get('sep') === 'semi';
    const d = eu ? DIALECTS.semi : DIALECTS.comma;
    // ⭐ v0.11.4：水印时刻、文件名、日期列 —— 全部按**店里那台机器的时区**。
    const tz = time.tzFromCookies(ctx.cookies);
    const opts = shopfront.exportOptions(db, dbmod);
    const cols = exportColumns(t, opts, d.inner, tz);
    const rows = exportRows(db, opts);

    // ⭐⭐ 顶部一行**事实陈述**（作者 2026-11-22）：谁、什么时候、多少人 —— 可归因才有用。
    //   「带了联系方式」和「没带联系方式」说的不是同一句话 ——
    //   说了没带却写「含联络信息」是假话，出了事反而站不住。
    const ts = exportlog.stamp(new Date(), tz);
    const notice = exportlog.noticeLines(t, { ts, shop: shopName(), opts, n: rows.length });

    const lines = notice.map((s) => csvCell(s, d.sep));
    lines.push(cols.map((c) => csvCell(c.head, d.sep)).join(d.sep));
    for (const r of rows) {
      lines.push(cols.map((c) => csvCell(c.get(r), d.sep)).join(d.sep));
    }

    // ⭐ 文件名带**日期和时间**（老外的习惯：一眼看出这是哪天的名单；
    //   带上时分是为了同一天导两次还能分清是哪一份）。
    const filename = `customers-${exportlog.fileStamp(new Date(), tz)}${eu ? '-eu' : ''}.csv`;

    // ⭐⭐ 留痕：写在**把文件发出去之前** —— 整库导出那份快照里也会带上这条记录。
    exportlog.record(db, {
      created_at: new Date().toISOString(),
      format: eu ? 'csv-eu' : 'csv',
      rows: rows.length,
      with_contact: exportlog.hasContact(opts),
      with_note: !!opts.note,
      with_code: !!opts.code,
      filename,
      notice: notice.join('\n'),
    });

    ctx.res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    });
    // ⭐ UTF-8 BOM：Excel 打开中文/带 emoji 的店名不会乱码。
    ctx.res.end('﻿' + lines.join('\r\n') + '\r\n');
  }));

  /* --------------------------------------- 复制成表格（贴进手机里的表格小程序） */

  // ⭐ 这条是给「微信里那些表格小程序」准备的最短路径：
  //   导出成 TSV → 店主长按复制 → 粘贴进腾讯文档/飞书表格之类的小程序 → 自动分列。
  //
  //   ⛔ 不写 JS：app 的 CSP 是 `default-src 'none'`，一个脚本都跑不了
  //    （所以没有「一键复制」按钮）。给一个能全选的文本框，店主自己长按复制。
  //   ⭐ TSV 而不是 CSV：粘贴是纯文本，不会把 11 位手机号变成 1.37E+10。
  router.get('/staff/export.table', guard((ctx) => {
    const tz = time.tzFromCookies(ctx.cookies);
    const opts = shopfront.exportOptions(db, dbmod);
    const cols = exportColumns(t, opts, DIALECTS.tsv.inner, tz);
    const rows = exportRows(db, opts);
    // ⭐⭐ 顶部那一行事实陈述（作者 2026-11-22）——
    //   店主长按全选复制时，这一行**跟着一起走**。
    const ts = exportlog.stamp(new Date(), tz);
    const notice = exportlog.noticeLines(t, { ts, shop: shopName(), opts, n: rows.length });
    const tsv = notice
      .map((s) => tsvCell(s))
      .concat([cols.map((c) => tsvCell(c.head)).join('\t')])
      .concat(rows.map((r) => cols.map((c) => tsvCell(c.get(r))).join('\t')))
      .join('\n');

    exportlog.record(db, {
      created_at: new Date().toISOString(),
      format: 'table',
      rows: rows.length,
      with_contact: exportlog.hasContact(opts),
      with_note: !!opts.note,
      with_code: !!opts.code,
      filename: '',
      notice: notice.join('\n'),
    });

    const body = `
<div class="card">
  <h2>${esc(t.export_copy_page_title)}</h2>
  <p class="hint">${esc(t.export_copy_page_hint)}</p>
  <div class="field">
    <textarea rows="12" readonly aria-label="${esc(t.export_copy_page_title)}">${esc(tsv)}</textarea>
  </div>
  <p class="hint">${esc(t.export_copy_hint)}</p>
</div>
<p class="foot"><a href="/staff/settings">${esc(t.common_back)}</a></p>`;

    ctx.html(layout(t, { title: t.staff_export, body, staff: true }));
  }));

  /* ------------------------- 复制成清单（一行一人：照着这行去联系他） */

  // ⭐⭐ 给「一个人的跟进本」准备的形态（作者 2026-11-21：那 5 个人现在记在微信里）。
  //    一人一行、写成一句人话 —— 店主长按复制，直接粘进微信 / WhatsApp / 备忘录，
  //    照着这一行去联系他。表格（export.table）是给「要分列」的场景用的，这个是给「要照着发」的。
  //
  //   ⛔ 不写 JS：app 的 CSP 是 `default-src 'none'`，一个脚本都跑不了
  //    （所以没有「一键复制」按钮）。给一个能全选的文本框，店主自己长按复制。
  //   ⭐ 放什么由店主自己勾（跟 CSV 同一套开关：联系方式 / 备注 / 会员码）。
  //   ⭐ 没勾「同意被联系」的人，行尾会标出来 —— 别去打扰没答应过的人。
  router.get('/staff/export.lines', guard((ctx) => {
    const tz = time.tzFromCookies(ctx.cookies);
    const opts = shopfront.exportOptions(db, dbmod);
    const rows = exportRows(db, opts);
    const sep = String(t.export_lines_sep || ': ');
    const lines = [];
    for (const r of rows) {
      const bits = [];
      if (r.name) bits.push(r.name);
      if (opts.code && r.short_code) bits.push(`${t.member_code}${sep}${r.short_code}`);
      if (opts.phone) {
        for (const p of r.phones) {
          bits.push(`${t.export_col_phone}${sep}${contacts.fmtPhone(p.value, p.norm)}`);
        }
        for (const e of r.emails) bits.push(`${t.export_col_email}${sep}${e}`);
        for (const s of r.socials) bits.push(`${t.export_col_social}${sep}${s}`);
      }
      if (r.days_away !== '' && r.days_away !== null && r.days_away !== undefined) {
        bits.push(String(t.export_lines_days).replace('{n}', () => String(r.days_away)));
      }
      if (opts.note) {
        if (r.usual) bits.push(String(t.export_lines_usual).replace('{v}', () => r.usual));
        else if (r.last_note) bits.push(String(t.export_lines_note).replace('{v}', () => r.last_note));
      }
      if (r.consent !== 'yes') bits.push(String(t.export_lines_no_consent));
      lines.push(bits.join(' · '));
    }

    // ⭐⭐ 顶部那一行事实陈述（作者 2026-11-22）——
    //   清单是最容易被粘到微信／WhatsApp 里的那种，这一行跟着走才有意义。
    const ts = exportlog.stamp(new Date(), tz);
    const notice = exportlog.noticeLines(t, { ts, shop: shopName(), opts, n: rows.length });
    const out = notice.concat(lines).join('\n');

    exportlog.record(db, {
      created_at: new Date().toISOString(),
      format: 'lines',
      rows: rows.length,
      with_contact: exportlog.hasContact(opts),
      with_note: !!opts.note,
      with_code: !!opts.code,
      filename: '',
      notice: notice.join('\n'),
    });

    const body = `
<div class="card">
  <h2>${esc(t.export_lines_page_title)}</h2>
  <p class="hint">${esc(t.export_lines_page_hint)}</p>
  <div class="field">
    <textarea rows="12" readonly aria-label="${esc(t.export_lines_page_title)}">${esc(out)}</textarea>
  </div>
</div>
<p class="foot"><a href="/staff/settings">${esc(t.common_back)}</a></p>`;

    ctx.html(layout(t, { title: t.staff_export, body, staff: true }));
  }));

  /* ------------------------------------------------------ 导出整个库 */

  // 一份完整的库，店主自己留着 —— 这是「数据能带走」最直接的那个动作。
  // ⛔ 只有店员 PIN 能下载。⛔ 下载的是原件，包含手机号和同意记录。
  router.get('/staff/export.db', guard((ctx) => {
    const tz = time.tzFromCookies(ctx.cookies);
    // ⭐⭐ 留痕写在**快照之前** —— 这样导出的那份文件里就带着这次导出的记录
    //   （那一行事实陈述都在里面）。整库导出**一定**含联络信息（它是整个库），
    //   所以这里用「含联络信息」那版，不看店主勾了什么。
    const ts = exportlog.stamp(new Date(), tz);
    const n = db.prepare('SELECT COUNT(*) c FROM customers').get();
    const notice = exportlog.noticeLines(t, {
      ts, shop: shopName(), opts: { phone: true }, n: Number(n && n.c ? n.c : 0),
    });
    const filename = `punchcard-backup-${exportlog.fileStamp(new Date(), tz)}.db`;
    exportlog.record(db, {
      created_at: new Date().toISOString(),
      format: 'db',
      rows: Number(n && n.c ? n.c : 0),
      with_contact: 1,
      with_note: 1,
      with_code: 1,
      filename,
      notice: notice.join('\n'),
    });

    const tmp = path.join(os.tmpdir(), `punchcard-export-${Date.now()}.db`);
    try {
      backup.exportSnapshot(db, tmp);
      const data = fs.readFileSync(tmp);
      ctx.res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      });
      ctx.res.end(data);
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* 临时文件删不掉就算了 */ }
    }
  }));

  /* ------------------------------------------------------ 导出记录 */

  // ⭐⭐ 每次导出都记一笔（作者 2026-11-22：「每次导出会员联络信息都需要有记录」）。
  //   店主在这儿能看到：什么时候导的、什么格式、几个人、带没带联系方式、文件叫什么。
  // ⛔ 这页只显示**元数据** —— 导出的内容不留在 app 里（留痕不该变成第二个泄露源）。
  // ⛔ 不登录看不到（整个店员端都要 PIN）。
  router.get('/staff/export-log', guard((ctx) => {
    const tz = time.tzFromCookies(ctx.cookies);
    const rows = exportlog.list(db, 100);
    const fmtLabel = (f) => {
      if (f === 'csv') return String(t.export_csv || '');
      if (f === 'csv-eu') return String(t.export_eu || '');
      if (f === 'table') return String(t.export_copy || '');
      if (f === 'lines') return String(t.export_lines || '');
      if (f === 'db') return String(t.export_db || '');
      return String(f || '');
    };
    const items = rows.map((r) => `
<div class="card">
  <div class="kv"><span>${esc(t.export_log_time)}</span><b>${esc(exportlog.stamp(new Date(r.created_at), tz))}</b></div>
  <div class="kv"><span>${esc(t.export_log_what)}</span><b>${esc(fmtLabel(r.format))}</b></div>
  <div class="kv"><span>${esc(t.export_log_customers)}</span><b>${esc(String(r.rows))}</b></div>
  <div class="kv"><span>${esc(t.export_log_content)}</span><b>${esc(Number(r.with_contact) ? t.export_log_with_contact : t.export_log_no_contact)}</b></div>
  ${r.filename ? `<div class="kv"><span>${esc(t.export_log_file)}</span><b>${esc(String(r.filename))}</b></div>` : ''}
</div>`).join('\n');

    // ⭐⭐⭐ 责任链的**起点**（作者 2026-11-22：「把责任链闭成
    //   Pi 账号 → 店名 → 秒级时间 → 文件名 → 人数」）：
    //   这台机器属于哪个 Pi 账号 —— **归属展示**是官方契约明确允许的
    //   （pi_username 的正当用途就是 attribution/display，不是身份、不是权限）。
    //   ⛔ **Pi 层关掉时这一行整个不存在** —— 页面一个字都不提 Pi（Pi 层可拔除）。
    //   ⭐ 标签复用设置页那一个键（staff_pi_store），不新增 i18n 键。
    const ownerRow = (config.piEnabled && config.piUsername)
      ? `<div class="kv"><span>${esc(t.staff_pi_store)}</span><b>${esc(config.piUsername)}</b></div>`
      : '';

    const body = `
<div class="card">
  <h2>${esc(t.export_log_title)}</h2>
  <p class="hint">${esc(t.export_log_hint)}</p>
  ${ownerRow}
</div>
${items || `<div class="card"><p class="hint">${esc(t.export_log_empty)}</p></div>`}
<p class="foot"><a href="/staff/settings">${esc(t.common_back)}</a></p>`;

    ctx.html(layout(t, { title: t.export_log_title, body, staff: true }));
  }));
}

module.exports = { register, csvCell };
