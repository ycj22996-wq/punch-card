'use strict';

// 顾客页上那几块「店主自己定」的东西（P1-4~P1-7，2026-11-13 修改单）。
//
// ⭐⭐⭐ 这个文件只做两件事：**读店主设的**，**把该藏的藏起来**。
//
// ⛔ 不碰钱：不生成码、不解析码、不算金额、不接任何支付接口、不对账。
// ⛔ 不出网：这里没有任何一处会去请求外部地址。
// ⛔ 顾客页**不出现价格、不出现开发者的 Pi 地址** —— 顾客不是付款方，
//    露了会被误解成"顾客要付 $5"。价格和地址只在店员后台那一节。

const { esc } = require('./view');
const contactcard = require('./contactcard');
// ⭐ v0.17.0：达成店主福利次数那一页的撒花（纯 CSS，见 lib/celebrate.js）。
const celebrate = require('./celebrate');
// ⭐ v0.21.4：开发方 Pi 地址来自 app 包（lib/config.js 的 devPiAddress）。
const config = require('./config');
// ⭐⭐ v0.32.0：「这一周」的到店次数（lib/week.js）—— 一周的打卡签到任务按它算。
const weekMod = require('./week');
// ⭐ v0.32.0：店里那个时区的"今天"（打卡一天一次靠它判）。
const time = require('./time');
// ⭐⭐ v0.33.0：会员页的两个小游戏（今天一题 ＋ 记忆翻牌）。
const quiz = require('./quiz');
const minigame = require('./minigame');
// ⭐⭐ v0.36.0：第三个小游戏（反应速度测试）。
const reaction = require('./reaction');

const KEY_PI_MARK = 'pi_mark';
const KEY_PI_ADDR = 'pi_dev_address';
const KEY_PI_UNTIL = 'pi_sub_until';
const KEY_PAY_QR = 'payment_qr';
const KEY_POINTS_N = 'points_target';
const KEY_POINTS_REWARD = 'points_reward';
const KEY_NOTE = 'shop_note';

// ⭐⭐ 店主自己的社交账号/链接（作者 2026-11-21：「会员册里合适的位置可以容许店主
//   放自己的社交账号或者链接」）。
//   ⭐ 一行一条，店主想写几条写几条 —— app 不替店主设计分类（「往最简收」）：
//     WhatsApp: +1 415 555 0132
//     Instagram: @theshop
//     https://maps.app.goo.gl/xxxx
//   ⛔ 顾客页上**只指路**：不替他发消息、不给差别待遇、不代下单。
const KEY_SHOP_SOCIALS = 'shop_socials';
const MAX_SHOP_SOCIALS = 10;
const MAX_SHOP_SOCIAL_LEN = 200;

// ⭐⭐ 顾客第一屏的福利文案（作者 2026-11-21：「这个话术可以在后台自行配置…
//   要让顾客扫码进界面第一眼就能看到」）。
//   ⭐ 店主自己写、后台随时改；**没写过 ⇒ 显示默认那句**（跟界面语言走）。
//   ⭐ **写空 ⇒ 整块不显示**（店主可以自己关掉）。
//   ⛔ 只是给顾客看的一句话：app 不发消息、不兑现承诺、不碰钱、不碰积分。
const KEY_PROMO = 'promo_text';
const MAX_PROMO_LEN = 300;

// ⭐ 导出里放什么 —— **店主自己勾**（作者 2026-11-21：「这个就是店主的事情了」）。
//   导出是「拿走的文件」，所以放什么、不放什么由店主决定，app 不替他定。
//   ⭐ 默认保守：手机号、备注默认**关**；会员码不是个人信息（码里不含手机号），默认**开**。
const KEY_EXPORT_PHONE = 'export_phone';
const KEY_EXPORT_NOTE = 'export_note';
const KEY_EXPORT_CODE = 'export_code';

// ⭐⭐ 预约（作者 2026-11-24：「匹配欧美小店店主的习惯…店主能在后台添加自己店里的
//   预约电话，或者给顾客提供预约服务的联系电话」）。
//   ⭐ 三个值都是**店主自己定**的，跟 app 的其它设置一个套路：填了才显示。
//   ⭐ 预约电话是**店主自己的**电话 —— 它要出现在顾客页上（顾客打给他），
//     跟顾客的联系方式完全是两回事，别混。
//   ⛔ 顾客页上只**指路**（tel: 链接）：app 不替他打电话、不发消息、不代约。
const KEY_BOOKING_ENABLED = 'booking_enabled';
const KEY_BOOKING_PHONE = 'booking_phone';
const KEY_BOOKING_NOTE = 'booking_note';
const MAX_BOOKING_PHONE_LEN = 40;
const MAX_BOOKING_NOTE_LEN = 200;

// ⭐⭐ 会员名称（作者 2026-11-24：「什么店自己的会员名称 都需要保存」）。
//   店可以给自己的会员体系起个名字（「旺财会员」「烧烤兄弟会」）——
//   它出现在三个地方：入会页、会员页、顾客存进手机通讯录时的那句备注。
//   ⭐ 留空 ＝ 用店名（不是「没名字」—— 备注里总要有个东西）。
//   ⛔ 只是个名字：不带价格、不带折扣、不带积点、不带任何承诺。
const KEY_MEMBER_NAME = 'member_name';
const MAX_MEMBER_NAME_LEN = 60;

// 收款码图片上限 2MB（修改单："限制大小，如 ≤2MB"）。
const MAX_QR_BYTES = 2 * 1024 * 1024;
// ⛔ 只认这两种类型。app 不解析内容，但它也不该替店主打开来路不明的文件。
const QR_TYPES = ['image/png', 'image/jpeg'];
// 积点目标上限（修改单："数字，建议上限 99"）。
const MAX_POINTS_TARGET = 99;

/**
 * π 标识默认是开的（"圈内人自发现"）；店主可以在后台整个关掉，关掉后不留占位。
 *
 * ⭐⭐⭐ 但前提是 **Pi 层开着**。Pi 关掉的安装上：
 *   - 那个 π 标识不该出现（Pi 层不存在的东西不该露痕迹）；
 *   - `/pi-note` 那页写的是「本店支持 Pi」—— Pi 关着时这句是**假话**。
 *   ⇒ 拔掉就要真的拔掉（本项目一贯口径）。
 */
function piMarkEnabled(db, dbmod, config) {
  if (!config || !config.piEnabled) return false;
  return dbmod.getSetting(db, KEY_PI_MARK, '1') !== '0';
}

/** 店主传的收款码（data URL）。没传就是空串。 */
function paymentQr(db, dbmod) {
  return String(dbmod.getSetting(db, KEY_PAY_QR, '') || '');
}

/** 店主的留言。空就是空。 */
function shopNote(db, dbmod) {
  return String(dbmod.getSetting(db, KEY_NOTE, '') || '').trim();
}

/** 开发方 Pi 地址（只在店员后台用，⛔ 绝不进顾客页）。
 *
 *  ⭐⭐ v0.21.4（作者 2026-12-02 拍板）：地址**来自 app 包**，店主改不了。
 *    以前这里读的是 settings 表里一个**店主能编辑**的字段 —— 店主把它改成自己的
 *    地址，订阅费就进了店主的口袋。现在显示的一律是包里那一个；
 *    店里手填过的旧值会在 app 启动时被覆盖（见 server.js）。
 *    ⛔ 写的那条路（POST /staff/subscription 里的 pi_dev_address）已经删掉了。
 */
function piAddress(db, dbmod) {
  return String(config.devPiAddress || '').trim();
}

/** 订阅到期日（人工续期用的一个日期字符串）。 */
function piUntil(db, dbmod) {
  return String(dbmod.getSetting(db, KEY_PI_UNTIL, '') || '').trim();
}

/**
 * 积点活动：**「满 N 次」是必须的，N 留空就是关闭。**
 *
 * ⭐ 「送什么」是店主自己写的一句话 —— **顾客页原样显示**（作者 2026-11-16 拍板）。
 *   店主没写就退回原来那句含糊的「获店主心意」。
 *   所以送什么留空也照样能开活动。
 */
function pointsCampaign(db, dbmod) {
  const raw = String(dbmod.getSetting(db, KEY_POINTS_N, '') || '').trim();
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1 || n > MAX_POINTS_TARGET) return null;
  const reward = String(dbmod.getSetting(db, KEY_POINTS_REWARD, '') || '').trim().slice(0, 40);
  return { target: n, reward };
}

/**
 * ⭐ 导出里放什么 —— 店主自己勾的三个开关。
 *
 *   phone：手机号；note：备注（他常点什么／关心什么）；code：会员码。
 *   ⭐ 默认保守：手机号关、备注关；会员码**开**（会员码里不含手机号，见 member_code_hint）。
 *
 *   ⭐ 为什么由店主定（作者 2026-11-21）：导出是「拿走的文件」——
 *   拿走去哪儿、放多少进去，是店主自己的事，app 不替他决定，也不替他保守。
 */
function exportOptions(db, dbmod) {
  return {
    phone: dbmod.getSetting(db, KEY_EXPORT_PHONE, '0') === '1',
    note: dbmod.getSetting(db, KEY_EXPORT_NOTE, '0') === '1',
    code: dbmod.getSetting(db, KEY_EXPORT_CODE, '1') === '1',
  };
}

/* -------------------------------------------------------------- 预约 */

/** 店主开没开预约。没开 ⇒ 顾客页上整块不出现。 */
function bookingEnabled(db, dbmod) {
  return dbmod.getSetting(db, KEY_BOOKING_ENABLED, '0') === '1';
}

/** 店主自己的预约电话（顾客页上可点 tel:）。 */
function bookingPhone(db, dbmod) {
  return String(dbmod.getSetting(db, KEY_BOOKING_PHONE, '') || '').trim().slice(0, MAX_BOOKING_PHONE_LEN);
}

/** 店主给顾客的预约说明（一句话，比如「周日休息，六人以上请先打电话」）。 */
function bookingNote(db, dbmod) {
  return String(dbmod.getSetting(db, KEY_BOOKING_NOTE, '') || '').trim().slice(0, MAX_BOOKING_NOTE_LEN);
}

/* ------------------------------------------------- 会员名称 ＋ 顾客侧小动作 */

/** 店主给自己那套会员体系起的名字（「旺财会员」）。没起 ＝ 空串。 */
function memberName(db, dbmod) {
  return String(dbmod.getSetting(db, KEY_MEMBER_NAME, '') || '').trim().slice(0, MAX_MEMBER_NAME_LEN);
}

/**
 * 顾客要看到、也要存进手机通讯录备注里的那个名字。
 * ⭐ 店主没起名 ＝ 用店名 —— 备注里总得有个东西，不能空着。
 */
function memberLabel(db, dbmod, shopName) {
  const own = memberName(db, dbmod);
  if (own) return own;
  return String(shopName == null ? '' : shopName).trim().slice(0, MAX_MEMBER_NAME_LEN);
}

/** 会员名称那一行（入会页 / 会员页）。店主没起名 ⇒ 整行不渲染。 */
function memberBlock(t, db, dbmod) {
  const name = memberName(db, dbmod);
  if (!name) return '';
  return `<div class="kv"><span>${esc(t.member_name_label)}</span><b>${esc(name)}</b></div>`;
}

/**
 * 一键复制按钮（v0.13.2）。
 * ⭐ 靠 `lib/copy.js` 那一行 JS（CSP 哈希放行）。⛔ 不发请求、不引外链。
 * ⛔ 没有 JS 时它就是个普通按钮（点了没反应），页面其余部分照常。
 */
function copyButton(t, text) {
  const v = String(text == null ? '' : text).trim();
  if (!v) return '';
  return `<button type="button" class="mini" data-copy="${esc(v)}"`
    + ` data-copied="${esc(t.contact_copied)}">${esc(t.contact_copy)}</button>`;
}

/**
 * 预约电话那一行 ＋ 那排小动作（v0.13.2）。
 *
 * ⭐⭐ 三个东西，都是**指路**，不是代办：
 *   ① tel: 链接 —— 点一下就拨号（手机自带）。
 *   ② 「复制」—— 把号码放进剪贴板，顾客自己粘去任何地方。
 *   ③ 「保存到通讯录」—— 下一个 .vcf（本店机器现拼，**零出网**），
 *      手机系统弹「添加联系人」，姓名和电话已经填好，备注里是会员名称。
 *
 * @param {string} member 会员名称（没起名就传店名）—— 写进说明和 vCard 备注里。
 */
function phoneRow(t, phone, member) {
  if (!phone) return '';
  const m = String(member || '').trim();
  const hint = (m && t.contact_save_card_hint)
    ? `<p class="hint">${esc(String(t.contact_save_card_hint).replace('{name}', m))}</p>`
    : '';
  return `<div class="kv"><span>${esc(t.booking_shop_phone)}</span><b>`
    + `<a href="tel:${esc(phone.replace(/[^\d+]/g, ''))}">${esc(phone)}</a>`
    + `<span class="miniactions">`
    + copyButton(t, phone)
    + `<a class="minilink" href="/card.vcf">${esc(t.contact_save_card)}</a>`
    + `</span></b></div>` + hint;
}

/**
 * 顾客页上的「预约来店」那一块。
 *
 * ⭐ 里面有三样东西，**缺一样都不渲染**（宁少勿空）：
 *   ① 店主自己的预约电话（tel: 链接）
 *   ② 店主写的一句说明
 *   ③ 预约表单（日期／时间／人数／联系电话／备注）
 *
 * ⛔ 表单只把东西写进**这家店自己的库里**。没有邮件、没有短信、没有 WhatsApp、
 *    没有第三方预约服务 —— 店里的待办是店主自己看、自己打电话。
 * ⛔ 表单里**没有价格、没有定金、没有付款**。预约不是订单。
 *
 * @param {object} opts { tz, error, customerId, bookings, submitted }
 */
function bookingBlock(t, db, dbmod, opts) {
  const o = opts || {};
  if (!bookingEnabled(db, dbmod)) return '';
  const booking = require('./booking');
  const w = booking.window(o.tz || 'UTC');
  const phone = bookingPhone(db, dbmod);
  const note = bookingNote(db, dbmod);
  // ⭐ 错误提示按**键**取（booking_err_date / _past / _phone …），取不到就不显示。
  const errKey = o.error ? 'booking_err_' + o.error : '';
  const errText = errKey && t[errKey] ? String(t[errKey]) : '';

  const shopPhone = phoneRow(t, phone, (o && o.member) || '');

  const done = o.submitted
    ? `<div class="ok">${esc(t.booking_sent_done)}</div>`
    : '';

  return `
<div class="card">
  <h2>${esc(t.booking_title)}</h2>
  <p class="hint">${esc(t.booking_intro)}</p>
  ${shopPhone}
  ${note ? `<p class="shoptext">${esc(note)}</p>` : ''}
  ${done}
  ${errText ? `<div class="err">${esc(errText)}</div>` : ''}
  <form method="post" action="${esc(o.action || '/booking')}" style="margin-top:.8rem">
    <div class="field">
      <label for="b_date">${esc(t.booking_date)}</label>
      <input id="b_date" name="date" type="date" required
             min="${esc(w.today)}" max="${esc(w.max)}">
    </div>
    <div class="field">
      <label for="b_time">${esc(t.booking_time)}</label>
      <input id="b_time" name="time" type="time" placeholder="${esc(t.booking_time_ph)}">
      <p class="hint">${esc(t.booking_time_hint)}</p>
    </div>
    <div class="field">
      <label for="b_party">${esc(t.booking_party)}</label>
      <input id="b_party" name="party_size" type="number" min="1" max="50" inputmode="numeric">
    </div>
    <div class="field">
      <label for="b_phone">${esc(t.booking_phone)}</label>
      <input id="b_phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" required
             placeholder="${esc(t.booking_phone_ph)}">
      <p class="hint">${esc(t.booking_phone_hint)}</p>
    </div>
    <div class="field">
      <label for="b_note">${esc(t.booking_note)}</label>
      <textarea id="b_note" name="note" rows="2" maxlength="200"></textarea>
      <p class="hint">${esc(t.booking_note_hint)}</p>
    </div>
    <button type="submit">${esc(t.booking_submit)}</button>
  </form>
</div>`;
}

/**
 * 入会页上的「打电话预约」那一块（v0.13.1）。
 *
 * ⭐⭐ 为什么单独一块、不是把 bookingBlock 整个搬过来：
 *   入会页是**还没入会**的顾客看的 —— 他没有会员 token，**提不了在线预约**
 *   （预约要靠 token 才知道给谁记）。但他完全可能只想打个电话问一句
 *   「今晚六点还有位吗」「周日开不开门」。
 *   ⇒ 入会页只给**店主的预约电话 ＋ 店主写的那句说明**，**没有表单**。
 *   （店主自己的社交账号块也是这么做的：入会页和会员页都显示。）
 *
 * ⛔ 不显示价格、不显示定金、不显示任何订单入口 —— 预约不是订单。
 * ⛔ 这块**只给店主的联系方式**，不放顾客自己的任何东西。
 */
function bookingContactBlock(t, db, dbmod, opts) {
  if (!bookingEnabled(db, dbmod)) return '';
  const phone = bookingPhone(db, dbmod);
  const note = bookingNote(db, dbmod);
  const o = opts || {};
  // 店主开了预约但一个电话都没填 ⇒ 不渲染半截（宁少勿空）。
  if (!phone && !note) return '';
  const shopPhone = phoneRow(t, phone, o.member || '');
  return `
<div class="card">
  <h2>${esc(t.booking_call_title)}</h2>
  ${shopPhone}
  ${note ? `<p class="shoptext">${esc(note)}</p>` : ''}
</div>`;
}

/**
 * 顾客自己那几条预约（会员页上）。
 * ⭐ 没有预约就整段不渲染（不占位、不写「（无）」）。
 */
function bookingListBlock(t, db, dbmod, customerId) {
  const booking = require('./booking');
  const list = booking.listForCustomer(db, customerId);
  if (!list.length) return '';
  const rows = list.map((b) => {
    const when = b.booking_time ? `${b.booking_date} ${b.booking_time}` : b.booking_date;
    const st = t['booking_status_' + b.status] || b.status;
    const people = b.party_size ? ` · ${b.party_size}` : '';
    return `<div class="kv"><span>${esc(when)}${esc(people)}</span><b>${esc(st)}</b></div>`;
  }).join('\n');
  return `
<div class="card">
  <h2>${esc(t.booking_your_list)}</h2>
  ${rows}
</div>`;
}

/* ------------------------------------------------------------ 顾客页那几块 */

/**
 * ⭐⭐ 三档会员徽章（schema 11，作者 2026-12-13）。
 *
 * ⭐ 只显示**他自己那一档** ＋ 一句话。
 * ⛔ 不列三档阶梯（顾客不做比较）｜⛔ 不写任何好处｜⛔ 不提钱｜⛔ 不显示店主的「店里的待遇」。
 * ⛔ 不进事实卡、不进机器可读契约、不进 CSV 导出 —— 这一段只在顾客自己的那一页。
 */
function memberKindBlock(t, kind) {
  const k = String(kind || '').trim();
  const label = k === 'pi' ? t.member_kind_pi : k === 'diamond' ? t.member_kind_diamond : t.member_kind_gold;
  const line = k === 'pi' ? t.member_kind_line_pi : k === 'diamond' ? t.member_kind_line_diamond : t.member_kind_line_gold;
  // ⭐⭐ v0.31.0（作者 2026-12-15 13:3x：「pi 身份的会员会有更多福利，详情可以咨询老板」）：
  //   **π会员**多一句「这家店给先锋留了欢迎福利和折扣 —— 店员见到你会跟你讲」。
  //   ⭐ 用的就是**已有**的那句（join_pi_perk，v0.25.0 作者亲口拍板的口径）⇒ 零新增文案。
  //   ⛔ 顾客**看不到具体是什么**（member_perk 只在店员端）——「是什么」店员当面讲。
  //   ⛔ 福利是**这家店自己的安排**、店员当面给 —— 不是 Pi 的机制、不是拿 Pi 换来的。
  //   ⛔ 普通会员不显示这一句（他还不是先锋）。
  const perk = (k === 'pi' || k === 'diamond')
    ? `  <p class="hint">${esc(t.join_pi_perk)}</p>\n`
    : '';
  return `
<div class="card">
  <h2>${esc(t.member_kind_title)}</h2>
  <p class="tier">${esc(label)}</p>
  <p class="hint">${esc(line)}</p>
${perk}</div>`;
}

/**
 * ⭐ 顾客页最底部：**关于「会员册这个软件本身」的入口**（店主可一键关掉）。
 *
 * ⭐ 这是**补洞**：顾客/店主想找「这个软件本身的事」，原来一个入口都没有。
 * ⛔ 标题不写「关注我们」（那读起来像平台在别人的店里拉流量）。
 * ⛔ 链接只有我们自己的地方；⛔ 不带任何「关注了得好处」的钩子。
 */
function officialLinksBlock(t, config, db, dbmod) {
  if (String(dbmod.getSetting(db, 'official_links', '1')) !== '1') return '';
  const links = Array.isArray(config && config.officialLinks) ? config.officialLinks : [];
  if (!links.length) return '';
  const items = links.map((l) => {
    const label = t[l.key] || l.fallback || l.url;
    return `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a></li>`;
  }).join('');
  return `
<div class="card">
  <h2>${esc(t.official_links_title)}</h2>
  <ul class="paylist">${items}</ul>
  <p class="hint">${esc(t.official_links_hint)}</p>
</div>`;
}
/** 收款码展示位。店主没传图就**整段不渲染**（不留空框）。 */
function paymentQrBlock(t, db, dbmod) {
  if (!paymentQr(db, dbmod)) return '';
  return `
<div class="card">
  <h2>${esc(t.pay_qr_label)}</h2>
  <p class="qr"><img src="/shop-payment-code" alt="${esc(t.pay_qr_label)}"></p>
</div>`;
}

/**
 * 到店积点进度。
 * ⭐ 次数用现有 visits 表算 —— **不新增数据表、不改现有计数字段**。
 * ⭐ 顾客被删了，到店记录跟着级联删掉 ⇒ 不会留孤儿积点。
 * ⭐⭐ 「送什么」是**店主自己写的**（例：签到打卡、送一份小吃）——
 *    顾客页**原样显示店主那句话**（作者 2026-11-16 拍板）。
 *    店主没写就退回原来那句含糊的「获店主心意」。
 *
 * ⭐⭐⭐ v0.32.0（作者 2026-12-15 15:0x 拍板「一周的打卡签到任务」）：
 *    进度按**这一周**算（店里时区，周一起，见 lib/week.js）。
 *    ⭐ 累计次数仍然看得到 —— 在「我被记了什么」那张卡里（那里是"你被记了什么"的事实），
 *      两处口径不同但讲的是两件事，不是两套说法。
 *
 * ⭐⭐ v0.17.0（作者 2026-11-27）：**恰好达成那一次**（这一周到店次数正好等于店主设的次数）
 *    ⇒ 撒花（纯 CSS 画的，零图像额度、零出网；顾客开了「减弱动态效果」就不撒）。
 *    ⛔ 再记一次到店就过了那个点 ⇒ 之后打开这一页不再撒。
 *    ⛔ 撒花只在**顾客页**；入会页（/join）与隐私页（/privacy）一个字都不动。
 *
 * @param {object} [opts] { token: 会员码（只用来算「只撒一次」的本地标记），
 *                           tz: 店里那个时区（算这一周、算今天） }
 */
function pointsBlock(t, db, dbmod, customerId, opts) {
  const c = pointsCampaign(db, dbmod);
  if (!c || !customerId) return '';
  const token = String((opts && opts.token) || '');
  const tz = String((opts && opts.tz) || '');
  // ⭐⭐⭐ v0.32.0（作者 2026-12-15 15:0x 拍板「一周的打卡签到任务」）：
  //   进度按**这一周**算（店里时区，周一起）—— 不再是"一共来过几次"。
  //   ⭐ 为什么：累计到店 N 次是**一次性**里程碑，达成以后顾客就没有回来的理由；
  //     每周一轮 ⇒ 每周都有一个重新开始的理由。
  //   ⛔ 累计次数仍然看得到 —— 在「我被记了什么」那张卡里（那里是"你被记了什么"的事实）。
  const week = weekMod.visitsInWeek(db, customerId, tz);
  const visits = week.n;

  // ⭐⭐ v0.32.0：顾客**自己**记一次到店（打卡）—— 以前到店次数只有店员能记，
  //   顾客攒不了次数 ⇒ 这条机制转不起来（顾客没有回来的理由）。
  //   ⛔ 一天最多一次（按店里时区算）⇒ 一天刷一次，攒不了假次数。
  //   ⛔ 只认会员 token（短码不行 —— 短码是给人手输的，会被人拿到）。
  //   ⛔ **自报就是自报**：写 created_by='self' ⇒ 店员那边一眼看得出这条是顾客自己记的。
  //   ⛔ 不碰钱、不判权限、不改会员档位、不进事实卡的冻结五键。
  const today = tz ? time.fmtDate(new Date(), tz) : '';
  const selfKey = token && today ? 'self:' + token + ':' + today : '';
  const selfToday = selfKey
    ? Number((db.prepare('SELECT COUNT(*) n FROM visits WHERE customer_id = ? AND client_event_id = ?')
      .get(customerId, selfKey) || {}).n || 0) > 0
    : false;
  const checkinHtml = token && !selfToday
    ? `
<form method="post" action="/m/${encodeURIComponent(token)}/checkin">
  <button type="submit">${esc(t.member_checkin_btn)}</button>
  <p class="hint">${esc(t.member_checkin_hint)}</p>
</form>`
    : (selfToday ? `<p class="hint">${esc(t.member_checkin_today)}</p>` : '');

  if (visits >= c.target) {
    const done = c.reward
      ? String(t.member_points_done_named).replace('{r}', () => c.reward)
      : String(t.member_points_done);
    const card = `
<div class="card">
  <h2>${esc(t.staff_points_title)}</h2>
  <div class="ok">${esc(done)}</div>
  ${checkinHtml}
</div>`;
    // ⭐⭐ 撒花 —— 只在「这一周正好达成」那一页。
    if (visits === c.target) {
      return celebrate.burst({ token, target: c.target }) + card;
    }
    return card;
  }
  // ⭐ 用函数式 replace —— 店主写的内容里可能有 $& / $1，那会被当成替换模式。
  const text = (c.reward ? String(t.member_points_progress_named) : String(t.member_points_progress))
    .replace('{x}', () => String(visits))
    .replace('{n}', () => String(c.target - visits))
    .replace('{r}', () => c.reward);
  return `
<div class="card">
  <h2>${esc(t.staff_points_title)}</h2>
  <p class="hint">${esc(text)}</p>
  ${checkinHtml}
</div>`;
}

/** 店主留言。留空就**整段不渲染**（不占位、不显示"（没写）"）。 */
function noteBlock(t, db, dbmod) {
  const note = shopNote(db, dbmod);
  if (!note) return '';
  return `
<div class="card">
  <p class="shoptext">${esc(note)}</p>
</div>`;
}

/* ------------------------------------------------------ 店主自己的社交账号/链接 */

/** 店主填的社交账号/链接。一行一条。 */
function shopSocials(db, dbmod) {
  const raw = String(dbmod.getSetting(db, KEY_SHOP_SOCIALS, '') || '');
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    if (out.length >= MAX_SHOP_SOCIALS) break;
    out.push(s.slice(0, MAX_SHOP_SOCIAL_LEN));
  }
  return out;
}

/**
 * 把一行拆成「标题 + 值 +（能定出来的）链接」。
 *
 * ⭐⭐ v0.13.2：多了一种来源 —— **标签 + handle**。
 *   店主写「Instagram: @theshop」，以前只能显示成纯文本（顾客得手抄），
 *   现在能按**标签**认出平台、拼出可点的链接。
 *   ⛔ 只按标签认，**不靠值猜** —— 猜错就是顾客点到了陌生人的账号。
 *   ⛔ 微信/QQ/微博认不出来 ⇒ 保持纯文本（只给「复制」按钮，让顾客自己粘）。
 *
 * @returns {{href:?string, label:string, text:string, platform:string, copy:string, isKv:boolean}}
 */
function socialLinkItem(line) {
  const raw = String(line == null ? '' : line).trim();

  // ① 行里本来就有 http/https/tel/mailto。
  const m = /(https?:\/\/[^\s]+|tel:[^\s]+|mailto:[^\s]+)/i.exec(raw);
  if (m && /^(https?:\/\/|tel:|mailto:)/i.test(m[1])) {
    const href = m[1];
    const before = raw.slice(0, m.index).replace(/[:：\-–—\s]+$/, '');
    const after = raw.slice(m.index + href.length).trim();
    return { href, label: before || raw, text: after || href, platform: '', copy: after || href, isKv: false };
  }

  // ② 「标签：值」—— 店主写的那种（微信：abc123 / Instagram: @shop）。
  const kv = /^([^：:]{1,20})[：:]\s*(\S.*)$/.exec(raw);
  if (kv) {
    const label = kv[1].trim();
    const value = kv[2].trim();
    const d = contactcard.deriveUrl(label, value);
    return {
      href: d ? d.href : null,
      label,
      text: value,
      platform: d ? d.platform : '',
      copy: value,
      isKv: true,
    };
  }

  // ③ 一整句话，或者一个裸域名（漏写了 https://）。
  const d = contactcard.deriveUrl('', raw);
  if (d) return { href: d.href, label: raw, text: raw, platform: d.platform, copy: raw, isKv: false };
  return { href: null, label: raw, text: raw, platform: '', copy: raw, isKv: false };
}

/** 店主的社交账号/链接 —— 顾客页上的「这家店怎么找你」。店主没写就**整段不渲染**。 */
function shopSocialsBlock(t, db, dbmod) {
  const list = shopSocials(db, dbmod);
  if (!list.length) return '';
  const rows = list.map((line) => {
    const it = socialLinkItem(line);
    if (!it.href) {
      // ⭐ 没有链接的行有两种写法，分开渲染（作者 2026-11-21）：
      //   「标签：值」（微信：138xxxx）⇒ 跟上面一样一行 kv，标签就取店主自己写的那个；
      //   一整句话（「关注上面的账号，给店主看，可以领一份小福利。」）
      //     ⇒ 单独一段小字 —— 那是店主写给顾客的话，不是「账号：值」。
      if (it.isKv) {
        return `<div class="kv"><span>${esc(it.label)}</span><b>${esc(it.text)}`
          + `<span class="miniactions">${copyButton(t, it.copy)}</span></b></div>`;
      }
      return `<p class="hint">${esc(line)}</p>`;
    }
    return `<div class="kv"><span>${esc(it.label)}</span>`
      + `<b><a href="${esc(it.href)}" rel="noopener noreferrer nofollow" target="_blank">${esc(it.text)}</a>`
      + `<span class="miniactions">${copyButton(t, it.copy)}</span></b></div>`;
  }).join('\n');
  return `
<div class="card">
  <h2>${esc(t.shop_social_title)}</h2>
  ${rows}
</div>`;
}

/**
 * 店主自己写的「福利文案」—— 顾客扫码进来的**第一眼**（页面最上面那块）。
 *
 * ⭐ 店主在后台随时改（作者 2026-11-21：「这个话术可以在后台自行配置…
 *   要让顾客扫码进界面第一眼就能看到」）。
 * ⭐ 没写过 ⇒ 用默认那句（跟界面语言走）；**写了空 ⇒ 整块不显示**（店主能自己关掉）。
 *   ⭐ 用 getSetting 的 null 默认值区分「没写过」和「写了空」——
 *      存了 '' 就是真的想关掉，不能跟「还没写」混为一谈。
 * ⛔ 只是显示一句话：app 不发消息、不兑现承诺、不碰钱、不碰积分。
 */
function promoText(db, dbmod, t) {
  const stored = dbmod.getSetting(db, KEY_PROMO, null);
  const raw = (stored === null || stored === undefined)
    ? String((t && t.promo_default) || '')
    : String(stored);
  return raw.trim().slice(0, MAX_PROMO_LEN);
}

/** 顾客第一屏最上面那块。没有内容就整段不渲染（不留空标题）。 */
function promoBlock(t, db, dbmod) {
  const text = promoText(db, dbmod, t);
  if (!text) return '';
  return `
<div class="card">
  <p>${esc(text)}</p>
</div>`;
}

/**
 * 藏深的 π 标识。
 *
 * ⭐ 极小、极淡、放在最底下 —— "不仔细看不会注意"。
 * ⭐ 它是**纯 SVG 画的会动的 π**（作者 2026-11-16 拍板）—— 三条线自己一笔一笔画出来，
 *   画完慢慢呼吸。**不引用任何图片文件** ⇒ 不出网、不占体积、不花图像生成额度。
 * ⛔ 点了它的那一页**只有一句话**：不写价格、不写 Pi 地址、不引导下载、不承诺收益。
 */
function piMarkBlock(t, db, dbmod, config) {
  if (!piMarkEnabled(db, dbmod, config)) return '';
  return piGlyphLink(t, '/pi-note', t.pi_mark_alt);
}

/**
 * π 图标链接（**不依赖 pi_mark 开关**）。
 *
 * ⭐ v0.16.0：设置页那个「点一下 π 才出现」的入口用的就是它
 *   （作者：「藏深一点、不直接显示，用户点一下 pi 的图标才出现」）。
 * ⭐ 复用同一套 class（.pimark / .pimark-svg）⇒ 动画、淡色、键盘聚焦全都现成的，
 *   **零新增 CSS、零图像额度**。
 */
function piGlyphLink(t, href, label) {
  const h = esc(href);
  const l = esc(label);
  return `<p class="pimark"><a href="${h}" title="${l}" aria-label="${l}">`
    + `<svg class="pimark-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 34" width="26" height="26" aria-hidden="true" focusable="false">`
    + `<path class="pi-bar" d="M4 6 H36"/>`
    + `<path class="pi-leg-l" d="M13.5 6 L9 30"/>`
    + `<path class="pi-leg-r" d="M26.5 6 L31 30"/>`
    + `</svg></a></p>`;
}

/**
 * ⭐ v0.24.0：店员端的 π 标记（这位顾客报过一个 Pi 用户名 ⇒ 一眼看到）。
 *
 *   ⭐ 纯 SVG（复用 .pimark 那三条线的样子，**静态、不动画**）⇒ 零新增图像、零出网。
 *   ⛔ 它只表示「他报过一个 Pi 用户名」，**不表示已核验** —— 档案页那句「我们不核实」仍然有效。
 *   ⭐ 顾客页那个 .pimark 是会动的、藏在最底下（给顾客看）；这个是安静的、给店员看。
 *   ⭐ 悬停出来的那句话＝档案页已经在说的那句（staff_pi_username_note）⇒ 不新增文案。
 */
function piBadge(t, label) {
  const tip = esc(label || (t && t.staff_pi_username_note) || 'Pi');
  const aria = esc((t && t.staff_pi_username) || 'Pi');
  return `<span class="pibadge" title="${tip}" aria-label="${aria}">`
    + `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 34" width="18" height="16" aria-hidden="true" focusable="false">`
    + `<path class="pi-bar" d="M4 6 H36"/>`
    + `<path class="pi-leg-l" d="M13.5 6 L9 30"/>`
    + `<path class="pi-leg-r" d="M26.5 6 L31 30"/>`
    + `</svg></span>`;
}

/**
 * ⭐⭐ v0.33.0：会员页的「今天一题」（Pi 小测验）。
 *
 * ⭐ 纯服务端：页面给选项，POST 回来判分 ⇒ 顾客页**一个脚本都不用加**。
 * ⛔ 不发奖、不做积分（自家纪律）—— 只是玩。
 * ⛔ 题面与选项走 i18n（自检脚本扫禁词）⇒ 不写金额、不写币价、不承诺收益。
 *
 * ⭐⭐ v0.34.0：**游戏归核心功能** —— 这一块不再挂在 Pi 身份层下。
 *   答题结果里那个「去『某篇』看看」的链接，**只有 Pi 层开着时才给**
 *   （Pi 关着时 /pi-about 那一页根本不存在 ⇒ 给链接＝给一条死路）。
 *
 * @param {object} opts { token, dateKey, result, piEnabled }
 */
function quizBlock(t, opts) {
  const o = opts || {};
  const q = quiz.dailyQuestion(t, String(o.dateKey || ''));
  if (!q) return '';
  const token = String(o.token || '');
  const options = q.options.map((opt, i) => `
  <label class="check" style="display:block;margin:.35rem 0">
    <input type="radio" name="choice" value="${i + 1}" style="margin-right:.5rem">
    <span>${esc(opt.text)}</span>
  </label>`).join('');
  const res = o.result || null;
  let resultHtml = '';
  if (res) {
    const head = res.ok
      ? String(t.quiz_ok)
      : String(t.quiz_bad).replace('{a}', () => String(res.answer || ''));
    // ⭐ Pi 层关着 ⇒ 不给那个链接（那一页不存在），只留事实本身。
    const factLine = o.piEnabled
      ? `<p class="hint"><a href="/pi-about">${esc(String(t.quiz_fact).replace('{f}', () => String(res.fact || '')))}</a></p>`
      : '';
    resultHtml = `
  <div class="ok">${esc(head)}</div>
  <p class="hint">${esc(String(t.quiz_why).replace('{w}', () => String(res.why || '')))}</p>
  ${factLine}`;
  }
  return `
<div class="card">
  <h2>${esc(t.quiz_title)}</h2>
  <p class="hint">${esc(t.quiz_hint)}</p>
  <p><b>${esc(q.q)}</b></p>
  <form method="post" action="/m/${encodeURIComponent(token)}/quiz">
    ${options}
    <button type="submit">${esc(t.quiz_submit)}</button>
  </form>
  ${resultHtml}
</div>`;
}

/**
 * ⭐⭐ v0.33.0：会员页的**记忆翻牌**（小游戏之二）。
 * ⭐ 纯 CSS 画卡面 ＋ 一行被 CSP 哈希放行的 JS ⇒ 零图像额度、零出网。
 * ⭐⭐ v0.34.0：token 传进来 ⇒ 页面上多那个「记成绩」的隐藏表单。
 */
function gameBlock(t, opts) {
  const o = opts || {};
  return minigame.block(t, {
    dateKey: String(o.dateKey || ''),
    token: String(o.token || ''),
  });
}

/**
 * ⭐⭐ v0.36.0：会员页的**反应速度测试**（小游戏之三）。
 * ⭐ 纯 CSS 画方块 ＋ 一行被 CSP 哈希放行的 JS ⇒ 零图像额度、零出网。
 * ⭐⭐ token 传进来 ⇒ 页面上多那个「记成绩」的隐藏表单（毫秒数）。
 * ⭐⭐ 成绩＝毫秒数，**越小越好** ⇒ 跟翻牌的「步数越少越好」同方向，榜可以共用排序。
 */
function reactionBlock(t, opts) {
  const o = opts || {};
  return reaction.block(t, {
    token: String(o.token || ''),
  });
}

module.exports = {
  KEY_PI_MARK, KEY_PI_ADDR, KEY_PI_UNTIL, KEY_PAY_QR,
  KEY_POINTS_N, KEY_POINTS_REWARD, KEY_NOTE, KEY_SHOP_SOCIALS, KEY_PROMO,
  KEY_EXPORT_PHONE, KEY_EXPORT_NOTE, KEY_EXPORT_CODE,
  KEY_BOOKING_ENABLED, KEY_BOOKING_PHONE, KEY_BOOKING_NOTE,
  KEY_MEMBER_NAME, MAX_MEMBER_NAME_LEN,
  MAX_QR_BYTES, QR_TYPES, MAX_POINTS_TARGET,
  MAX_SHOP_SOCIALS, MAX_SHOP_SOCIAL_LEN, MAX_PROMO_LEN,
  MAX_BOOKING_PHONE_LEN, MAX_BOOKING_NOTE_LEN,
  piMarkEnabled, paymentQr, shopNote, piAddress, piUntil, pointsCampaign,
  exportOptions, shopSocials, promoText,
  bookingEnabled, bookingPhone, bookingNote,
  memberName, memberLabel, memberBlock, copyButton, phoneRow, socialLinkItem,
  paymentQrBlock, pointsBlock, noteBlock, piMarkBlock, piGlyphLink, piBadge, shopSocialsBlock, promoBlock,
  quizBlock, gameBlock, reactionBlock,
  memberKindBlock, officialLinksBlock,
  bookingBlock, bookingListBlock, bookingContactBlock,
};
