'use strict';

/**
 * ⭐⭐⭐ v0.16.0：订阅锁（作者 2026-11-26 拍板，B 档）。
 *
 * 规则（作者原话：「到期后店员端只读、顾客页保留」）：
 *   - 店员端到期后**只读**：能看、能导；**不能录入新顾客、不能记到店**。
 *   - **顾客页完全保留**：扫码入会、会员页、预约照常 —— 公开路由一个字都没改。
 *
 * ⭐⭐⭐ 判据是**本地到期日** `pi_sub_until`，不是链上到账：
 *   - Pi 层关掉的安装（piEnabled=false）到期后**照样被锁**
 *     （作者：「不付订阅费到期，脱离 Pi 也没法用」）。
 *   - 已经付了、还在期内的安装，Pi 层关掉照常用。
 *
 * ⭐ 空值语义：**没设到期日 ＝ 还没订阅 ＝ 不锁**（v0 免费阶段）。
 *   —— 不误伤现役真机，也不把「还没开始收钱」变成「装一个锁一个」。
 *
 * ⭐ 到期日**当天仍然有效**，第二天起才锁。
 *
 * ⭐ 这个模块**只做判定**，不碰任何业务表 —— 它读的就是 settings 表里一个日期。
 */

const { KEY_PI_UNTIL } = require('./shopfront');

/** 本期应付的 Pi 数量（人工填；填了价格那行就显示具体数字）。 */
const KEY_PI_AMOUNT = 'pi_sub_amount';

/**
 * 解析 `YYYY-MM-DD`。
 * ⛔ 不是真日期（2026-02-30、2026-13-01）就当**没设** —— 不能拿一个假日期去锁人家。
 */
function parseDate(s) {
  const raw = String(s == null ? '' : s).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

/**
 * 店里那台机器的「今天」。
 * ⭐ 用**本地日期** —— 店里晚上十一点还是当天的营业日，不能按 UTC 提前锁上。
 */
function localToday(now) {
  const n = now instanceof Date ? now : new Date();
  return { y: n.getFullYear(), m: n.getMonth() + 1, d: n.getDate() };
}

/** 本期应付的 Pi 数量（没填就是空串）。 */
function amountOf(db, dbmod) {
  return String((dbmod && dbmod.getSetting(db, KEY_PI_AMOUNT, '')) || '').trim();
}

/**
 * 订阅状态。
 *
 * @returns {{mode:'none'|'active'|'today'|'expired', locked:boolean,
 *            until:string, daysLeft:(number|null), amount:string}}
 *   mode='none'    ⇒ 没设到期日（还没订阅）⇒ **不锁**
 *   mode='expired' ⇒ 到期了 ⇒ **锁**
 */
function state(db, dbmod, opts) {
  const raw = String((dbmod && dbmod.getSetting(db, KEY_PI_UNTIL, '')) || '').trim();
  const amount = amountOf(db, dbmod);
  const p = parseDate(raw);
  if (!p) {
    return { mode: 'none', locked: false, until: raw, daysLeft: null, amount };
  }
  const today = localToday(opts && opts.now);
  const endMs = Date.UTC(p.y, p.m - 1, p.d);
  const todayMs = Date.UTC(today.y, today.m - 1, today.d);
  const daysLeft = Math.round((endMs - todayMs) / 86400000);
  return {
    mode: daysLeft < 0 ? 'expired' : (daysLeft === 0 ? 'today' : 'active'),
    locked: daysLeft < 0,
    until: raw,
    daysLeft,
    amount,
  };
}

module.exports = {
  KEY_PI_UNTIL,
  KEY_PI_AMOUNT,
  parseDate,
  localToday,
  amountOf,
  state,
};
