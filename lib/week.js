'use strict';

// ⭐⭐ v0.32.0：「一周的打卡签到任务」—— 这一周怎么算。
//
// ⭐ 一周按**店里那个时区**算，周一 00:00 起（下周一 00:00 结束，左闭右开）。
//   为什么要按店里时区：东八区的店在周日晚上 8 点到店的客人，
//   落到 UTC 里是周一凌晨 ⇒ 会被算进"下一周"，那一周就永远差一次。
//   （时间算法全部走 lib/time.js 的 Intl —— 夏令时、半个钟的时区都归它管。）
//
// ⭐⭐ 为什么是"周"而不是"累计"（作者 2026-12-15 15:0x 拍板）：
//   累计到店 N 次是**一次性**的里程碑 ⇒ 达成以后顾客就没有回来的理由了。
//   每周一轮 ⇒ 每周都有一个重新开始的理由 ⇒ 这才叫"留住普通用户"。
//
// ⛔ 这个模块只算时间、只读库：不碰钱、不判权限、不发请求、不出网。

const time = require('./time');

/**
 * 本周的时间区间（ISO 字符串，左闭右开）。
 * @param {string} tz 店里那个时区
 * @param {*} [now] 现在（不传＝当前时刻）
 * @returns {{from:string,to:string}}
 */
function weekRange(tz, now) {
  const p = time.parts(now === undefined || now === null ? new Date() : now, tz);
  const y = Number(p.year);
  const m = Number(p.month);
  const d = Number(p.day);
  // ⭐ 把"店里那天的日历日期"当成 UTC 日期来算星期几 ⇒ 得到的就是那天的星期。
  const base = new Date(Date.UTC(y, m - 1, d));
  const dow = base.getUTCDay();          // 0=周日
  const back = (dow + 6) % 7;            // 周一=0 ⇒ 往回退几天到本周一
  const mon = new Date(base);
  mon.setUTCDate(base.getUTCDate() - back);
  const next = new Date(mon);
  next.setUTCDate(mon.getUTCDate() + 7);
  // ⭐ 两头都用 localMidnight ⇒ 夏令时切换那一周仍然是整整 7 天。
  const from = time.localMidnight(tz, mon.getUTCFullYear(), mon.getUTCMonth() + 1, mon.getUTCDate());
  const to = time.localMidnight(tz, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

/**
 * 某个人**这一周**来了几次（本周区间内的到店记录）。
 * @returns {{n:number, from:string, to:string}}
 */
function visitsInWeek(db, customerId, tz, now) {
  const r = weekRange(tz, now);
  const row = db.prepare(
    'SELECT COUNT(*) n FROM visits WHERE customer_id = ? AND visited_at >= ? AND visited_at < ?'
  ).get(customerId, r.from, r.to);
  return { n: Number(row && row.n ? row.n : 0), from: r.from, to: r.to };
}

/**
 * 本周第 n 次到店是什么时候（ISO 字符串；没有就空串）。
 * ⭐ 店员端用它告诉店主"这个人什么时候攒够的"（几天前）。
 */
function nthVisitAt(db, customerId, n, tz, now) {
  const r = weekRange(tz, now);
  const row = db.prepare(
    'SELECT visited_at FROM visits WHERE customer_id = ? AND visited_at >= ? AND visited_at < ? '
    + 'ORDER BY visited_at ASC, id ASC LIMIT 1 OFFSET ?'
  ).get(customerId, r.from, r.to, Math.max(0, Number(n || 1) - 1));
  return row ? String(row.visited_at || '') : '';
}

/**
 * 本月的时间区间（ISO 字符串，左闭右开）—— 店里的时区，1 号 00:00 起。
 * ⭐ 用来算「这个月来了几次」—— 排行榜和「我的记录」都按它算。
 */
function monthRange(tz, now) {
  const p = time.parts(now === undefined || now === null ? new Date() : now, tz);
  return monthRangeFor(tz, Number(p.year), Number(p.month));
}

/**
 * ⭐⭐ v0.35.0：指定年月的区间（ISO，左闭右开）—— 店里那个时区，当月 1 号 00:00 起。
 *
 * 为什么单独抽出来：`monthRange` 只给"这个月"，而 v0.35.0 的「这个月」视图
 * 要跟**上个月**比 ⇒ 需要能指定"哪一个月"。（两边都用 `time.localMidnight`
 * ⇒ 夏令时切换那个月仍然是整整一个月。）
 *
 * @param {string} tz 店里那个时区
 * @param {number} y 年（如 2026）
 * @param {number} m 月（1–12）
 * @returns {{from:string,to:string}}
 */
function monthRangeFor(tz, y, m) {
  const yy = Number(y);
  const mm = Number(m);
  const from = time.localMidnight(tz, yy, mm, 1);
  const ny = mm === 12 ? yy + 1 : yy;
  const nm = mm === 12 ? 1 : mm + 1;
  const to = time.localMidnight(tz, ny, nm, 1);
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

module.exports = { weekRange, visitsInWeek, nthVisitAt, monthRange, monthRangeFor };
