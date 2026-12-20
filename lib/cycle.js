'use strict';

// ⭐⭐ v0.14.0：每客周期 —— 「快该来了」。
//
// 参照物：字节豆包的个人助理「小豆」（2026-11-24 邀请制公测）里的猫粮案例 ——
//   它记住「上次买 11-20、每次吃 3 天、约 12 天一袋」，据此推算余量并主动提醒。
//   会员册做的是同一件事，只是对象换成店里的客人：
//   **记住这位客人自己多久来一次**，据此判断「快该来了」，
//   而不是所有人共用一条 30 天的线。
//
// ⭐ 为什么值得做（作者 2026-11-25：「适合会员册缺的就抄过来」）：
//   召回名单现在是**一条固定阈值**（recall_days，默认 30 天）——
//   一周来三次的老客和一季度来一次的老客被同一条线切开，
//   于是「早该来的」和「早不该来的」混在同一张名单里。
//   每客周期把这层分开：**个性化只发生在「选谁」，不发生在「说什么」。**
//
// ⛔ 三条不能破的（抄在这里，免得以后改代码时忘掉）：
//   1. ⛔ **不改召回名单的口径** —— 缺席 ≥ recall_days 的人照旧照列。
//      本模块只**追加**一层更早、更细的；两层互不重叠（这一层的人 days_away < recall_days）。
//   2. ⛔ **话术一个字不改** —— 该联系谁、说什么，是店主的判断。
//   3. ⛔ **这一层不显示任何联系方式**（手机／邮箱／社交）—— 零泄露面。
//      事实卡契约（punchcard.factcard.v1 那五个键）也不动。
//
// 零新表、零迁移：全部从 visits 表算出来。

const DAY_MS = 86400000;

// 只看最近这么多段间隔 —— 越久远的习惯越不算数。
const MAX_INTERVALS = 6;
// ⭐ 至少要有几段间隔才敢下结论：2 段间隔 = 3 次到店，才谈得上「周期」。
const MIN_INTERVALS = 2;
// 最短周期（天）：低于这个值算噪声（连着两天来过，不叫「一周来一次」）。
const MIN_CYCLE_DAYS = 2;
// 最长周期（天）：超过这个就不算「周期」了（一年来一次的人不该出现在「快该来了」里）。
const MAX_CYCLE_DAYS = 180;
// ⭐ 提前量：离预计到店日还差这一段以内，就提醒。
//   0.8 ⇒ 周期 10 天的人，第 8 天开始出现在这一页。
const SOON_RATIO = 0.8;
// ⭐⭐ v0.15.0：流失预警的阈值 —— 缺席超过自己节奏的这个倍数，就判「慢了」。
//   1.5 ⇒ 每 7 天来一次的人，缺席满 11 天（1.5×7=10.5）就算「节奏断了」。
//
//   ⭐ 为什么是 1.5 而不是 1.0：刚过预计到店日（d≈c）的人，很可能只是这周有事；
//   到 1.5 倍才值得开口问一句。
//   ⭐ 为什么这一层有意义：全局阈值是 recall_days（默认 30 天），
//   **一周来三次的老客要缺席 30 天才出现在召回名单上** —— 那些人在这 30 天里
//   「按自己的节奏早就该来了」，却是**整个名单里看不见的一批人**。
//   这一层就是专门把他们挑出来的那一层。
const OVERDUE_RATIO = 1.5;

/** 中位数（偶数个取中间两个的平均）。 */
function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** 这位顾客的到店时间（升序）。 */
function visitTimes(db, customerId) {
  return db.prepare(
    'SELECT visited_at FROM visits WHERE customer_id = ? ORDER BY visited_at ASC, id ASC'
  ).all(customerId).map((r) => r.visited_at);
}

/** 一次把所有顾客的到店时间按人分组（避免 N+1 查询）。 */
function allVisitTimes(db) {
  const rows = db.prepare(
    'SELECT customer_id, visited_at FROM visits ORDER BY customer_id ASC, visited_at ASC, id ASC'
  ).all();
  const byCustomer = new Map();
  for (const r of rows) {
    if (!byCustomer.has(r.customer_id)) byCustomer.set(r.customer_id, []);
    byCustomer.get(r.customer_id).push(r.visited_at);
  }
  return byCustomer;
}

/** 相邻两次到店之间的间隔（天）。 */
function intervalsDays(times) {
  const out = [];
  for (let i = 1; i < times.length; i++) {
    const a = new Date(times[i - 1]).getTime();
    const b = new Date(times[i]).getTime();
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const d = (b - a) / DAY_MS;
    if (d > 0) out.push(d);
  }
  return out;
}

/**
 * ⭐ 用**中位数**，不用平均数 —— 一次隔了两个月的到店会把平均数拉长，
 *    而「通常多久来一次」该由**中间那段**说了算。
 * ⛔ 历史不够（不足 2 段间隔）⇒ null（不猜）。
 */
function cycleFromTimes(times) {
  if (!times || times.length < MIN_INTERVALS + 1) return null;
  const iv = intervalsDays(times).slice(-MAX_INTERVALS);
  if (iv.length < MIN_INTERVALS) return null;
  const med = median(iv);
  if (!(med >= MIN_CYCLE_DAYS && med <= MAX_CYCLE_DAYS)) return null;
  return {
    cycleDays: Math.round(med * 10) / 10,
    samples: iv.length,
    visits: times.length,
    lastSeen: times[times.length - 1] || null,
  };
}

/** 这位顾客的周期（天）；历史不够 ⇒ null。 */
function cycleOf(db, customerId) {
  return cycleFromTimes(visitTimes(db, customerId));
}

/**
 * 快该来了：按他自己的周期算，离预计到店日不远的人。
 *
 * ⛔ 只取**还没进召回名单**的人（days_away < recallDays）——
 *    两层不重叠：召回名单是「好久没来」，这一层是「快该来了」。
 *
 * @param {object} db
 * @param {object} [opts]
 * @param {number} [opts.recallDays] 召回阈值（天），默认 30
 * @param {number} [opts.limit]      最多返回几个，默认 50
 * @param {number} [opts.now]        当前时间（毫秒），测试用
 */
function dueSoon(db, opts = {}) {
  const tiers = rhythmTiers(db, opts);
  return tiers.due;
}

/**
 * ⭐⭐ v0.15.0：节奏分档 —— 把「快该来了」这一层再分成两档。
 *
 *   due（快该来了）：0.8c ≤ d < 1.5c  ⇒ 差不多该来了
 *   slowing（慢了）  ：d ≥ 1.5c 且 d < R ⇒ 他的节奏断了，正在悄悄流失
 *   召回名单         ：d ≥ R            ⇒ 口径一个字没改
 *
 * ⛔ 三层**互斥**，永不重叠：
 *   due 的上界（1.5c）就是 slowing 的下界；slowing 的上界（R）是召回名单的下界。
 *   同一个人在任何时刻只可能出现在一层里。
 *
 * ⛔ 历史不够（不足 3 次到店）⇒ 两档都不进（**不猜**）。
 * ⛔ 不改召回名单的口径：d ≥ R 的人照旧照列，这里一层都不碰。
 * ⛔ 仍然不显示任何联系方式、仍然只读、仍然不生成话术。
 *
 * @returns {{due: Array, slowing: Array}}
 */
function rhythmTiers(db, opts = {}) {
  const recallDays = Number(opts.recallDays || 30);
  const limit = Number(opts.limit || 50);
  const now = opts.now ? Number(opts.now) : Date.now();

  const rows = db.prepare(
    `SELECT c.id, c.display_name, c.short_code,
            COUNT(v.id) AS visits, MAX(v.visited_at) AS last_seen
       FROM customers c JOIN visits v ON v.customer_id = c.id
      GROUP BY c.id
      HAVING COUNT(v.id) >= 1
      ORDER BY MAX(v.visited_at) ASC`
  ).all();

  const byCustomer = allVisitTimes(db);
  const due = [];
  const slowing = [];
  for (const r of rows) {
    const last = r.last_seen;
    if (!last) continue;
    const daysAway = Math.floor((now - new Date(last).getTime()) / DAY_MS);
    // 已经在召回名单上的不重复出现（两层不重叠）。
    if (daysAway >= recallDays) continue;
    const cyc = cycleFromTimes(byCustomer.get(r.id) || []);
    if (!cyc) continue;                          // ⛔ 历史不够 ⇒ 不猜
    const trigger = Math.max(MIN_CYCLE_DAYS, Math.floor(cyc.cycleDays * SOON_RATIO));
    if (daysAway < trigger) continue;           // 还早
    const row = {
      id: r.id,
      name: r.display_name || '',
      shortCode: r.short_code,
      visits: Number(r.visits || 0),
      lastSeen: last,
      daysAway,
      cycleDays: cyc.cycleDays,
      samples: cyc.samples,
      dueAt: new Date(new Date(last).getTime() + cyc.cycleDays * DAY_MS).toISOString(),
      // ⭐ 超了多少倍自己的节奏（给店主看「为什么该找他」的那个数）。
      ratio: cyc.cycleDays > 0 ? Math.round((daysAway / cyc.cycleDays) * 10) / 10 : null,
    };
    // ⭐ 分档：超过自己节奏 1.5 倍 ⇒ 「慢了」；否则是「快该来了」。
    if (daysAway >= OVERDUE_RATIO * cyc.cycleDays) slowing.push(row);
    else due.push(row);
  }
  // ⭐ 排序：**超期最多的排前面**（最该联系的先看见），其次是离开天数多的。
  const byOverdue = (a, b) => (b.daysAway - b.cycleDays) - (a.daysAway - a.cycleDays) || b.daysAway - a.daysAway;
  due.sort(byOverdue);
  slowing.sort(byOverdue);
  return { due: due.slice(0, limit), slowing: slowing.slice(0, limit) };
}

module.exports = {
  cycleOf, cycleFromTimes, dueSoon, rhythmTiers, median, intervalsDays, visitTimes, allVisitTimes,
  DAY_MS, MAX_INTERVALS, MIN_INTERVALS, MIN_CYCLE_DAYS, MAX_CYCLE_DAYS, SOON_RATIO, OVERDUE_RATIO,
};
