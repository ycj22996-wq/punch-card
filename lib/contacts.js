'use strict';

// ⭐ v0.11.4：日期折算统一走 lib/time.js（按店里那台机器的时区，不是 UTC）。
const time = require('./time');

/**
 * 联系方式的统一口径。
 *
 * ⭐⭐ 作者 2026-11-21：「输入多个联系方式，手机、邮箱、社交账号都行，顾客自己选择。」
 *
 *   三样东西都能填、都能填多个：
 *     phone  —— 手机号（带国际 + 区号）
 *     email  —— 邮箱
 *     social —— 社交账号（WhatsApp / Telegram / Instagram / @handle …）
 *
 * ⭐ 角色：**联系方式是「怎么联系他 / 给他发东西」的通道，不是「他是谁」的识别键**
 *   （识别键＝姓名 ＋ 手机号／Pi 用户名）。
 *   ⇒ 邮箱、社交账号**一律不用于判重复**（一家人共用一个邮箱、一个主页是常事，
 *     设了唯一就把人挡在门外）。
 *   ⇒ 只有**手机号**参与判重：一个号码在册 ⇒ 是同一个人。
 *
 * ⛔ 这个文件是**唯一**的出入口。手机号、邮箱、社交账号三样都要能填多个、能查、
 *   能导出、能找回 —— 各写一份必然漂（同一个号在顾客页算一种、在召回名单算另一种）。
 */

/** 三种类型，顺序固定（导出列、召回名单的显示顺序都按它来）。 */
const KINDS = ['phone', 'email', 'social'];

/** 每种类型最多收几条 —— 再多就不是「一个人的联系方式」了。 */
const MAX_PER_KIND = 5;

/* ------------------------------------------------------------ 规范化 */

/**
 * 手机号的**比对键**：纯数字（**不带 +**）。
 *
 * ⭐ 为什么不带 +：同一个号，顾客可能写 "+1 415 555 0132"、也可能写 "14155550101"
 *   —— 那是**同一个人**。比对键必须两边一样，所以只留数字。
 *   （显示的时候再把 + 加回去，见 phoneDisplay。）
 */
function normPhone(raw) {
  return String(raw || '').replace(/[^0-9]/g, '');
}

/** 手机号的纯数字形式 —— 拿来比重复。**带不带 + 是同一个人。 */
function phoneDigits(phone) {
  return String(phone || '').replace(/[^0-9]/g, '');
}

/**
 * 手机号的**显示/存库形式**：数字 ＋（顾客自己写了 + 就带上 +）。
 * ⭐ 比对键（norm）是纯数字，这个才是给人看的、也是镜像列里存的那个。
 */
function phoneDisplay(item) {
  const digits = String((item && item.norm) || '').replace(/[^0-9]/g, '');
  if (!digits) return null;
  const plus = String((item && item.value) || '').trim().startsWith('+') ? '+' : '';
  return plus + digits;
}

/** 邮箱：统一小写。Google Workspace / Microsoft 365 的邮箱大小写不敏感。 */
function normEmail(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s.length > 100) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return '';   // 得像个邮箱
  return s;
}

/**
 * 社交账号：小写、去掉开头的 @、去掉空格。
 * ⭐ 不做平台判定 —— 顾客写 `@maria`、`maria_t`、`wa.me/maria` 都是他的账号，
 *   app 不替店主设计分类（「往最简收」）。
 */
function normSocial(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '').replace(/^@+/, '');
  if (!s || s.length > 100) return '';
  return s;
}

/* ------------------------------------------------------------ 解析 */

/**
 * 把一栏输入拆成若干条。
 * ⭐ 手机号**不能按空格拆** —— 「+1 415 555 0132」是一个号，
 *   按空格拆就变成三个号了。所以手机只按逗号/分号拆。
 */
function splitList(raw, kind) {
  const s = String(raw || '');
  const parts = kind === 'phone' ? s.split(/[,;]+/) : s.split(/[,;\s]+/);
  return parts.map((x) => x.trim()).filter(Boolean);
}

/** 规范化一栏输入 → [{ kind, value, norm }]。不像的、重复的、超过上限的丢掉。 */
function parseField(kind, raw) {
  const out = [];
  for (const part of splitList(raw, kind)) {
    let value = '';
    let norm = '';
    if (kind === 'phone') {
      norm = normPhone(part);
      // ⛔ 少于 6 位数字的不算手机号（以前 normPhone 自己判，现在判在这儿）。
      if (norm.length < 6) continue;
      // ⭐ 手机号的 **value 保留顾客自己写的样子**（"+1 415-555-0101"），
      //   norm 才是纯数字（"+1 415-555-0101" 和 "14155550101" 是同一个号）。
      //   为什么要留原样：导出到表格时，人写的带空格的号码**不会被当成数字**
      //   （"13815643594" 在 Excel 里会变成 1.38E+10，复制出去就废了）。
      value = part.trim().slice(0, 100);
    } else if (kind === 'email') {
      norm = normEmail(part);
      value = norm;
    } else {
      norm = normSocial(part);
      value = part.trim();                // 社交账号原样留着（店主爱怎么写就怎么写）
      if (!value) continue;
    }
    if (!norm) continue;
    if (out.some((c) => c.norm === norm)) continue;
    out.push({ kind, value, norm });
    if (out.length >= MAX_PER_KIND) break;
  }
  return out;
}

/** 三栏一起解析 → [{ kind, value, norm }]。 */
function parseAll(fields) {
  const out = [];
  for (const kind of KINDS) out.push(...parseField(kind, fields ? fields[kind] : ''));
  return out;
}

/* ------------------------------------------------------------ 读写 */

/** 一个人身上的全部联系方式。 */
function listContacts(db, customerId) {
  return db.prepare(
    'SELECT kind, value, norm FROM customer_contacts WHERE customer_id = ? ORDER BY id'
  ).all(customerId);
}

/**
 * 把一个人的联系方式整份写进去（先清后写）。
 *
 * ⭐ 同步两条「镜像列」：customers.phone（第一个手机号）、customers.emails（邮箱串）。
 *   镜像列是**给旧代码路径兜底**的（万一还有一处没改到，不会显示成空白）。
 *   两者都在这里写 ⇒ 不会漂。
 * ⭐ 整段包在一个事务里：手机号有唯一约束（contacts 上是部分唯一索引），
 *   写一半失败会留下半份数据。
 */
function saveContacts(db, dbmod, customerId, fields) {
  const items = parseAll(fields);
  const now = dbmod.nowIso();
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM customer_contacts WHERE customer_id = ?').run(customerId);
    const ins = db.prepare(
      'INSERT INTO customer_contacts (customer_id, kind, value, norm, created_at) VALUES (?, ?, ?, ?, ?)'
    );
    for (const it of items) ins.run(customerId, it.kind, it.value, it.norm, now);

    const firstPhone = items.find((c) => c.kind === 'phone');
    const allEmails = items.filter((c) => c.kind === 'email').map((c) => c.value);
    db.prepare('UPDATE customers SET phone = ?, emails = ? WHERE id = ?').run(
      firstPhone ? phoneDisplay(firstPhone) : null,
      allEmails.length ? allEmails.join(',') : null,
      customerId
    );
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* 已经开始回滚就算了 */ }
    throw e;
  }
  return items;
}

/**
 * 顾客报了哪个联系方式就查哪个 —— 三种规范化各试一遍，任一命中就是这个人。
 * ⭐ 不问是手机还是邮箱：老外的习惯是「报哪个就输哪个」。
 * ⭐ 顾客可能报了一串（逗号/分号分开）—— 每一段都试，取第一个命中的。
 */
function findCustomerByContact(db, raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const parts = s.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
  for (const part of parts) {
    const tries = [
      // ⭐ 手机号按**纯数字**比：顾客写 "+1 415 555 0132" 还是 "14155550101"，
      //   那是同一个人。SQL 里也按纯数字比（老行的 norm 可能还带着 +）。
      { kind: 'phone', norm: normPhone(part), digits: normPhone(part) },
      { kind: 'email', norm: normEmail(part) },
      { kind: 'social', norm: normSocial(part) },
    ].filter((t) => t.norm);
    for (const t of tries) {
      const row = t.digits
        ? db.prepare(
          "SELECT customer_id FROM customer_contacts WHERE kind = 'phone' AND REPLACE(norm, '+', '') = ? LIMIT 1"
        ).get(t.digits)
        : db.prepare(
          'SELECT customer_id FROM customer_contacts WHERE kind = ? AND norm = ? LIMIT 1'
        ).get(t.kind, t.norm);
      if (row) return Number(row.customer_id);
    }
  }
  // ⛔ 兜底：v6 之前的老备份里没有 contacts 行，只在 customers 的镜像列上。
  const digits = phoneDigits(s);
  if (digits.length >= 6) {
    const old = db.prepare(
      "SELECT id FROM customers WHERE REPLACE(phone, '+', '') = ? LIMIT 1"
    ).get(digits);
    if (old) return Number(old.id);
  }
  const oldMail = db.prepare(
    'SELECT id FROM customers WHERE emails IS NOT NULL AND emails LIKE ? COLLATE NOCASE LIMIT 1'
  ).get(`%${s}%`);
  return oldMail ? Number(oldMail.id) : null;
}

/** 这个号码是不是已经在册（只查手机号 —— 邮箱/社交账号不判重）。 */
function phoneInUse(db, norm) {
  const digits = phoneDigits(norm);
  if (!digits) return null;
  // ⭐ 按**纯数字**比：带不带 + 是同一个人。
  const row = db.prepare(
    "SELECT customer_id FROM customer_contacts WHERE kind = 'phone' AND REPLACE(norm, '+', '') = ? LIMIT 1"
  ).get(digits);
  if (row) return Number(row.customer_id);
  // 兜底：老库里可能还有没搬进 contacts 的（v6 之前建的库）
  const old = db.prepare(
    "SELECT id FROM customers WHERE REPLACE(phone, '+', '') = ? LIMIT 1"
  ).get(digits);
  return old ? Number(old.id) : null;
}

/** 按类型取一组值（逗号串）—— 导出列、召回名单都用它。 */
function valuesByKind(items, kind) {
  return items.filter((c) => c.kind === kind).map((c) => c.value);
}

/* ------------------------------------------------------------ 导出用的样子 */

/** 剩下的数字按常见写法分组（国际号码）。猜不出来就返回空。 */
function groupInternational(rest) {
  const n = rest.length;
  if (n === 10) return `${rest.slice(0, 3)} ${rest.slice(3, 6)} ${rest.slice(6)}`;  // 美/加 3-3-4
  if (n === 9) return `${rest.slice(0, 3)} ${rest.slice(3, 6)} ${rest.slice(6)}`;   // 3-3-3
  if (n === 8) return `${rest.slice(0, 4)} ${rest.slice(4)}`;                       // 4-4（英国等）
  if (n === 7) return `${rest.slice(0, 3)} ${rest.slice(3)}`;                       // 3-4
  return '';
}

/** 从右往左每三位一组。 */
function groupFromRight(d) {
  const out = [];
  for (let i = d.length; i > 0; i -= 3) out.unshift(d.slice(Math.max(0, i - 3), i));
  return out.join(' ');
}

/**
 * ⭐⭐ 导出用的手机号样子 —— **人写的、带空格的**。
 *
 * 为什么：表格（Excel / Google Sheets）看到一串纯数字会**当成数字**，
 *   13815643594 就变成 1.38E+10 —— 看着还在，复制出去就废了。
 *   带一个空格就不会被当成数字（而空格本来就是号码里该有的东西）。
 *
 * 规则：
 *   ① 顾客自己写的带空格（"+1 415 555 0101"）⇒ **原样用**（最准）。
 *   ② 没带空格 ⇒ 按常见写法分组补空格：
 *      · 中国手机号（11 位、开头 1）⇒ 3-4-4（"138 1564 3594"）
 *      · 带 + 的 ⇒ 猜国别码（先试 1 位），剩下的按 3-3-4 / 3-3-3 / 4-4 分组
 *      · 其它 ⇒ 从右往左每三位一组
 */
function fmtPhone(original, norm) {
  const raw = String(original || '').trim();
  if (raw && /\s/.test(raw)) return raw;
  const source = String(norm || raw);
  const digits = source.replace(/[^0-9]/g, '');
  if (!digits) return raw;
  const plus = (raw || source).startsWith('+') ? '+' : '';
  if (!plus && digits.length === 11 && digits[0] === '1') {
    return `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7)}`;
  }
  if (plus) {
    for (const cc of [1, 2, 3]) {
      const rest = digits.slice(cc);
      const g = groupInternational(rest);
      if (g) return `+${digits.slice(0, cc)} ${g}`;
    }
  }
  return plus + groupFromRight(digits);
}

/**
 * 导出用的日期 —— 只到天（YYYY-MM-DD）。
 * ⭐ v0.11.4 起按**店里那台机器的时区**折算（不是 UTC）：
 *   晚上 8 点以后到店的客人，日期不能被算到前一天去。
 *   不给 tz 时按 UTC（跟修之前一致）。
 */
function fmtDate(iso, tz) {
  return time.fmtDate(iso, tz);
}

module.exports = {
  KINDS,
  MAX_PER_KIND,
  normPhone,
  phoneDigits,
  phoneDisplay,
  normEmail,
  normSocial,
  splitList,
  parseField,
  parseAll,
  listContacts,
  saveContacts,
  findCustomerByContact,
  phoneInUse,
  valuesByKind,
  fmtPhone,
  fmtDate,
};
