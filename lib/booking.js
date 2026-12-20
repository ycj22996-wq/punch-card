'use strict';

// 预约（booking）—— 顾客约一个时间来店，店主在店里看到这份名单。
//
// ⭐ 为什么做这个（作者 2026-11-24：「匹配欧美小店店主的习惯，添加上在会员册
//   展示店主的联系方式，用于顾客可以预约什么时候来店消费；店主能在后台添加
//   自己店里的预约电话，或者给顾客提供预约服务的联系电话」）：
//   欧美的小店（餐馆、barber、nail salon）习惯是**打电话约**，不是在线下单。
//   线上预约这件事本身早就不新鲜了，但那些工具都要账号、都要联网、都要按月付费，
//   而且店主的名单就落在别人服务器上 —— 这跟我们这条线正好相反。
//   ⇒ 这里做的是**最轻的一版**：顾客在自己的会员页上约一个时间，店主的待办里多一条。
//
// ⛔ 不碰钱：没有定金、没有价格、没有付款入口、不对账。
//    （预约不是订单 —— 来了才吃，那是另一件事。）
// ⛔ **零出网**：不发短信、不发邮件、不发 WhatsApp、不调任何外部接口。
//    预约只是**店里的一份待办**：顾客提交 → 店主在自己店里看到 → 店主自己联系。
// ⛔ 不替店主发消息、不替店主打电话、不推通知、不做差别待遇。
// ⛔ 不自动确认：顾客提交只是「请求」，确认是店主的动作（店主点了才算数）。
//
// ⭐ 预约电话是**店主自己的**电话（显示在顾客页上，可点 tel:）。
//    它跟顾客的联系方式是两回事 —— 顾客的联系方式只出现在顾客自己填的那条预约里。
// ⭐ 顾客提交预约 = 顾客主动请店里联系他 ⇒ 天然同意店主用这个号码打给他。
//    所以这里**不需要**另外勾「同意被联系」—— 那个勾选管的是**店主动态找人**（召回），
//    两件事各走各的闸门，混在一起会让顾客以为自己不发消息就收不到店里的电话。

const { fmtDate } = require('./time');

/** 预约状态。只有这四个 —— 别的一律不认。 */
const STATUSES = ['requested', 'confirmed', 'done', 'cancelled'];

/** 最多能约到多少天以后（防呆：不是防攻击，是防店员手滑填到 2099 年）。 */
const MAX_DAYS_AHEAD = 90;

/** 字段上限。 */
const MAX_NOTE_LEN = 200;
const MAX_PHONE_LEN = 40;
const MAX_PARTY = 50;

/** 日期形状：YYYY-MM-DD。 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 时间形状：HH:MM。 */
const TIME_RE = /^\d{2}:\d{2}$/;

// --------------------------------------------------------------- 限速
//
// ⭐ 为什么要限：生产端口是对店内局域网开放的（0.0.0.0:18080）。
//   预约接口会往库里写行 ⇒ 不限速的话，一段脚本几分钟就能塞几千条假预约，
//   店主每天要看的待办就被冲烂了（跟 P0-3 那个入会限速是同一个道理）。
// ⛔ 只做最低限速：单实例滑动窗口、内存计数、重启清零。不写库、不按 IP 封禁。
const RATE_MAX = 10;              // 10 次／分钟
const RATE_WINDOW_MS = 60 * 1000;
const hits = [];

/** 超限返回 true；否则记下这一次并返回 false。 */
function rateExceeded(now = Date.now()) {
  while (hits.length && hits[0] <= now - RATE_WINDOW_MS) hits.shift();
  if (hits.length >= RATE_MAX) return true;
  hits.push(now);
  return false;
}

// --------------------------------------------------------------- 校验

/** YYYY-MM-DD 是不是一个**真存在的日子**（2026-02-30 那种要挡掉）。 */
function isValidDate(v) {
  const s = String(v == null ? '' : v).trim();
  if (!DATE_RE.test(s)) return false;
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(5, 7));
  const d = Number(s.slice(8, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** HH:MM。留空 = 顾客不想定死时间（欧美小店常见：\" whenever you're open \"）。 */
function isValidTime(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return true;
  if (!TIME_RE.test(s)) return false;
  const h = Number(s.slice(0, 2));
  const m = Number(s.slice(3, 5));
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

/** 给 YYYY-MM-DD 加天数（纯日历算，不涉及时区）。 */
function addDays(dateStr, days) {
  const s = String(dateStr || '').trim();
  if (!DATE_RE.test(s)) return '';
  const dt = new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))));
  dt.setUTCDate(dt.getUTCDate() + (Number(days) || 0));
  return dt.toISOString().slice(0, 10);
}

/**
 * 预约日期的边界。
 *
 * ⭐ 用**店里那台机器的时区**（time.fmtDate）算今天 ——
 *   跟 v0.11.4 那套时间显示是同一个口径：晚上 11 点的预约不能算成明天。
 * @returns {{today:string, max:string}} 空串表示算不出来
 */
function window(tz, now) {
  const today = fmtDate(now === undefined ? new Date() : now, tz);
  if (!today) return { today: '', max: '' };
  return { today, max: addDays(today, MAX_DAYS_AHEAD) };
}

/**
 * 校验一次提交。
 *
 * ⭐ 返回的是**给页面的错误键**，不是给程序员看的异常 ——
 *   顾客填错的时候要告诉他**哪一格**，不是甩一句 500。
 * @returns {{ok:boolean, code?:string, value?:object}}
 */
function validate(input, tz, now) {
  const date = String(input.date == null ? '' : input.date).trim();
  const time = String(input.time == null ? '' : input.time).trim();
  const phone = String(input.phone == null ? '' : input.phone).trim().slice(0, MAX_PHONE_LEN);
  const note = String(input.note == null ? '' : input.note).trim().slice(0, MAX_NOTE_LEN);
  const partyRaw = String(input.party_size == null ? '' : input.party_size).trim();

  if (!date) return { ok: false, code: 'date' };
  if (!isValidDate(date)) return { ok: false, code: 'date' };
  if (!isValidTime(time)) return { ok: false, code: 'time' };

  const w = window(tz, now);
  if (w.today) {
    if (date < w.today) return { ok: false, code: 'past' };
    if (date > w.max) return { ok: false, code: 'too_far' };
  }

  // ⭐ 电话必填 —— 店主要能打回去，预约才成立。
  //   门槛跟 contacts.normPhone 一致：至少 6 位数字。
  const digits = phone.replace(/[^0-9]/g, '');
  if (digits.length < 6) return { ok: false, code: 'phone' };

  let party = null;
  if (partyRaw) {
    const n = Number.parseInt(partyRaw, 10);
    if (!Number.isFinite(n) || n < 1 || n > MAX_PARTY) return { ok: false, code: 'party' };
    party = n;
  }

  return { ok: true, value: { date, time: time || null, phone, note: note || null, partySize: party } };
}

// --------------------------------------------------------------- 读写

/**
 * 写一条预约。
 * ⭐ 顾客端写的：状态一律是 requested（确认是店主的动作）。
 */
function create(db, dbmod, customerId, value) {
  const now = dbmod.nowIso();
  const info = db.prepare(
    'INSERT INTO bookings (customer_id, booking_date, booking_time, party_size, phone, note, status, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(customerId, value.date, value.time, value.partySize, value.phone, value.note, 'requested', now, now);
  return Number(info.lastInsertRowid);
}

/** 顾客自己看到的那些预约。 */
function listForCustomer(db, customerId) {
  return db.prepare(
    'SELECT id, booking_date, booking_time, party_size, phone, note, status, created_at ' +
    'FROM bookings WHERE customer_id = ? ORDER BY booking_date DESC, id DESC'
  ).all(customerId);
}

/**
 * 店员看到的全部预约。
 *
 * ⭐ 排序按**店里要用的顺序**：还没到的按日子从近到远（最近的先），
 *   已经过去的沉到最底下（别让上个月的预约挡着今天的）。
 */
function listAll(db) {
  const rows = db.prepare(
    'SELECT b.id, b.customer_id, b.booking_date, b.booking_time, b.party_size, b.phone, b.note, b.status, b.created_at, ' +
    '       c.display_name, c.short_code, ' +
    '       (SELECT ct.value FROM customer_contacts ct WHERE ct.customer_id = c.id AND ct.kind = \'phone\' ORDER BY ct.id LIMIT 1) AS cphone ' +
    '  FROM bookings b JOIN customers c ON c.id = b.customer_id'
  ).all();
  const today = new Date().toISOString().slice(0, 10);
  rows.sort((a, b) => {
    const af = a.booking_date >= today;
    const bf = b.booking_date >= today;
    if (af !== bf) return af ? -1 : 1;
    if (af) {
      if (a.booking_date !== b.booking_date) return a.booking_date < b.booking_date ? -1 : 1;
      return String(a.booking_time || '99:99') < String(b.booking_time || '99:99') ? -1 : 1;
    }
    if (a.booking_date !== b.booking_date) return a.booking_date > b.booking_date ? -1 : 1;
    return Number(b.id) - Number(a.id);
  });
  return rows;
}

/** 还没确认的预约数（店主首页那一行）。 */
function pendingCount(db) {
  const row = db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE status = 'requested'").get();
  return Number(row && row.n ? row.n : 0);
}

/**
 * 改状态。
 * ⛔ 只认白名单里的四个 —— 别的值一律不改（防手滑、防注入）。
 * @returns {boolean} 改成功返回 true
 */
function setStatus(db, dbmod, id, status) {
  const s = String(status || '').trim();
  if (!STATUSES.includes(s)) return false;
  const info = db.prepare('UPDATE bookings SET status = ?, updated_at = ? WHERE id = ?')
    .run(s, dbmod.nowIso(), Number(id));
  return info.changes > 0;
}

module.exports = {
  STATUSES, MAX_DAYS_AHEAD, MAX_NOTE_LEN, MAX_PHONE_LEN, MAX_PARTY, RATE_MAX,
  isValidDate, isValidTime, addDays, window, validate,
  rateExceeded, create, listForCustomer, listAll, pendingCount, setStatus,
};
