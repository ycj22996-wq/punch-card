'use strict';
// ===================================================================
// v0.18.0：店主的「店面数据」—— 几个数 ＋ 几个他自己填的字段
// v0.19.0：第三样换掉 —— 街区改成**顾客自己填**，不再是店主填"本店位置"
// ===================================================================
//
// ⭐⭐ 为什么单独一页、**不进店员首页**：
//   《应用规格》F17 的纪律 —— **不做 KPI 施压**：安静那天绕开数字，
//   不出现 0／空／冷清。⇒ 这些数不进每天必看的首屏，店主想看时自己点开。
//   ⭐ 入口塞在店员首页**折叠着的**「更多操作」里 ⇒ 首屏一个像素都不变，
//     已经录好的 EN 成片和八张截图都不用重拍。
//
// ⭐ 三个数：
//   ① 回头率：来过 ≥2 次的顾客 ÷ **有过到店记录的**顾客（分母只算来过的 ——
//      建了档却从没来过的人，不该进分母）。
//   ② 召回转化率（＝《应用规格》F11 的那两个数）：召回了 N 次，回来 M 位。
//      ⭐ 分母只算**已闭合＋已过期**的召回；还在等的不算（他还没到时候）。
//   ③ 活动前后客流：店主填一个起始日期 ⇒ 两段时间的日均客流摆在一起。
//      ⛔ 只摆两个数，**不断言因果**（F13 的老规矩：给的是过去，不做预测）。
//
// ⭐ 两个他自己填的（都在 settings 表里 ⇒ 跟着店走，**零新表**）：
//   promo_since     活动开始日（YYYY-MM-DD，按店里那个时区）
//   promo_strength  活动力度（一个数；没填就先拿「承诺次数 N」当代理）
//
// ⭐⭐ v0.19.0（作者 2026-11-28 拍板）：第三样**换掉了** ——
//   不再是店主填「本店位置」，改成**顾客自己填他住在哪一带**。
//   ⇒ 顾客侧多了一个字段 ⇒ 隐私政策那页（商店页上的公开承诺）必须如实写上（已同步）。
//   ⇒ 店员侧**能看见**、也能替他改（店里的人听他说一句就记下）。
//   ⛔ 只到「一带／附近地标」这一层 —— 不收详细地址。
//   ⛔ 不进事实卡（冻结契约五键）／不进机器可读卡／不进 CSV 导出。
//
// ⛔ 这个模块只读库、只算数：不发请求、不引外链 —— app 仍然零出网。

const time = require('./time');
// ⭐ v0.33.0：本周/本月的到店次数区间（会员排行与「我的记录」按它算）。
const weekmod = require('./week');

const DAY_MS = 86400000;
// ⭐ 对照窗口最长 90 天 —— 再长就没有可比性了（季节、天气、淡旺季都会进来）。
const MAX_WINDOW_DAYS = 90;

/**
 * ① 回头率。
 * @returns {{total:number, back:number, pct:number|null}}
 *   total = 有过到店记录的顾客数；back = 其中来过 ≥2 次的；pct = 百分比（没有记录时 null）
 */
function repeatRate(db) {
  const row = db.prepare(
    'SELECT COUNT(*) AS total, '
    + 'COALESCE(SUM(CASE WHEN n >= 2 THEN 1 ELSE 0 END), 0) AS back '
    + 'FROM (SELECT customer_id, COUNT(*) AS n FROM visits GROUP BY customer_id)'
  ).get();
  const total = Number(row && row.total ? row.total : 0);
  const back = Number(row && row.back ? row.back : 0);
  return { total, back, pct: total ? Math.round((back * 100) / total) : null };
}

/**
 * ② 召回转化率（F11 的两个数）。
 * ⭐ 分母只算**已经有结果**的召回：回来了（closed）或被更新的一次顶掉了（expired）。
 *   还在等的（closed=NULL 且 expired_at=NULL）不算 —— 他还没到时候。
 * @returns {{total:number, back:number, pct:number|null}}
 */
function recallConversion(db) {
  const row = db.prepare(
    'SELECT COUNT(*) AS total, '
    + 'COALESCE(SUM(CASE WHEN returned_visit_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS back '
    + 'FROM recalls WHERE returned_visit_id IS NOT NULL OR expired_at IS NOT NULL'
  ).get();
  const total = Number(row && row.total ? row.total : 0);
  const back = Number(row && row.back ? row.back : 0);
  return { total, back, pct: total ? Math.round((back * 100) / total) : null };
}

/**
 * ③ 活动前后的日均客流对照。
 *
 * ⭐ 客流 ＝ 那天**记到的**不同顾客数（不是到店笔数）—— 一个客人来三次算一位。
 *   ⛔ 它只反映「店里记下来的」，不反映真实客流（店主没记的＝没发生）。
 * ⭐ 前后两段**一样长**（都是起始日往后的天数）⇒ 两边可比。
 * ⭐ 起始日在将来 ⇒ 返回 {future:true}（页面只提示，不给数）。
 *
 * @param {string} tz 店里那个时区
 * @param {string} sinceDate 'YYYY-MM-DD'
 */
function promoCompare(db, tz, sinceDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(sinceDate == null ? '' : sinceDate).trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;

  // ⭐ localMidnight 给的是**时间戳（毫秒）**，不是 Date。
  const startTs = Number(time.localMidnight(tz, y, mo, d));
  if (!Number.isFinite(startTs)) return null;

  const todayStart = time.dayStartUtc(tz, 0);
  let afterDays = Math.round((todayStart.getTime() - startTs) / DAY_MS) + 1;
  if (afterDays < 1) return { future: true, since: `${y}-${m[2]}-${m[3]}` };
  if (afterDays > MAX_WINDOW_DAYS) afterDays = MAX_WINDOW_DAYS;

  const sinceKey = `${y}-${m[2]}-${m[3]}`;
  const beforeStart = new Date(startTs - afterDays * DAY_MS);
  const now = new Date();

  const rows = db.prepare(
    'SELECT customer_id, visited_at FROM visits WHERE visited_at >= ? AND visited_at < ?'
  ).all(beforeStart.toISOString(), now.toISOString());

  // 按**店里那个时区**的日子分桶（容器是 UTC，东八区晚上记的那笔不能算到前一天）。
  const perDay = new Map();
  for (const r of rows) {
    const day = time.fmtDate(r.visited_at, tz);
    if (!day) continue;
    let set = perDay.get(day);
    if (!set) { set = new Set(); perDay.set(day, set); }
    set.add(r.customer_id);
  }

  let beforeSum = 0;
  let afterSum = 0;
  for (const [day, set] of perDay) {
    if (day < sinceKey) beforeSum += set.size;
    else afterSum += set.size;
  }

  const round1 = (n) => Math.round(n * 10) / 10;
  return {
    future: false,
    since: sinceKey,
    days: afterDays,
    beforeTotal: beforeSum,
    afterTotal: afterSum,
    beforeAvg: round1(beforeSum / afterDays),
    afterAvg: round1(afterSum / afterDays),
  };
}

/**
 * ④ 顾客住在哪一带（v0.19.0：街区是**顾客自己填的**）。
 *
 * ⭐ 只统计**顾客自己说过**的 —— 空 = 没说（不是"住在无名区"）。
 * ⭐ 归一化在写入时已经做过（db.normalizeArea：全角空格→半角、换行→空格、
 *   连续空格→一个、最多 60 字）⇒ 这里按字面分组，写得一样才并成一组。
 * ⛔ 不做任何地理推断：不猜、不画地图、不排序"离店远近"。
 *
 * @returns {{groups:Array<{area:string,count:number}>, filled:number, none:number, total:number}}
 */
function areaGroups(db) {
  const rows = db.prepare(
    "SELECT area, COUNT(*) AS n FROM customers "
    + "WHERE area IS NOT NULL AND TRIM(area) <> '' "
    + 'GROUP BY area ORDER BY n DESC, area ASC'
  ).all();
  const groups = rows.map((r) => ({ area: String(r.area), count: Number(r.n) || 0 }));
  const all = Number((db.prepare('SELECT COUNT(*) AS n FROM customers').get() || {}).n || 0);
  const filled = groups.reduce((s, g) => s + g.count, 0);
  return { groups, filled, none: Math.max(0, all - filled), total: all };
}

/**
 * ④ 会员排行 —— ⭐⭐ **v0.34.0 起这里不再有「按到店次数排」的榜了**。
 *
 *   作者 2026-12-15 17:1x 拍板：「给游戏记成绩，周榜按成绩排」
 *   ⇒ 周榜改成**成绩榜**（按记忆翻牌的步数排），代码在 lib/scores.js：
 *      scoreRank() / myScoreRank() / bestScore() / quizHits()。
 *   ⭐ 到店次数仍然显示在同一行里（店主要知道谁常来），但**排序看的是成绩**。
 *   ⛔ 「谁来得最勤」这件事仍然看得到：店员端的「召回名单」（/staff/recall）管这个。
 */

/**
 * ⑤ 某人**这个月**来了几次（顾客的「我的记录」用）。
 */
function monthVisits(db, tz, customerId) {
  const cid = Number(customerId || 0);
  if (!cid) return 0;
  const r = weekmod.monthRange(tz);
  const row = db.prepare(
    'SELECT COUNT(*) n FROM visits WHERE customer_id = ? AND visited_at >= ? AND visited_at < ?'
  ).get(cid, r.from, r.to);
  return Number(row && row.n ? row.n : 0);
}

module.exports = {
  repeatRate, recallConversion, promoCompare, areaGroups, monthVisits, MAX_WINDOW_DAYS,
};
