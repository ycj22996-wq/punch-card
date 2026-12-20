'use strict';
// ===================================================================
// v0.35.0：「这个月」三个数 ＋ 可截图成果卡的数据
// ===================================================================
//
// ⭐⭐ 为什么单独一个模块、为什么不进店员首页：
//   《应用规格》F17 的纪律 —— **不做 KPI 施压**：安静那天绕开数字，
//   不在每天必看的首屏摆 0／空／冷清。⇒ 这一页**只给入口**，不给压力：
//   店员首页「更多操作」里一个链接，店主想看时自己点开。
//
// ⭐⭐⭐ 三个数的口径（**一次说清；不许出现两份"回头率"**）：
//
//   ① 熟客 (regulars) ＝ 累计到店 **≥2 次**的顾客（**终身**口径）。
//   ② 这个月回来 (back) ＝ 熟客里，**这个月**（店里那个时区）到过店的。
//   ③ 回头率 (pct) ＝ back ÷ regulars（**本月留存**口径）。
//
// ⭐⭐ 为什么第 ③ 项**不是**「来过≥2次的人数 ÷ 所有顾客」（那是终身回头率，
//   店里已有 `/staff/insights` 那一页）：
//   终身回头率回答的是"我这家店的回头客多不多"，**不回答"我这个月留住人没有"**。
//   项目方的评分维度里要的是 engagement / **retention** / community traction
//   ⇒ 要看的是**这个月**。所以这两页是**两个不同的数、两种不同的问法**，
//   页面上也**用不同的名字**（insights 那页叫「回来过的顾客」，
//   这一页叫「这个月回头率」）—— ⛔ 不让它们共用一个名字。
//
// ⭐ 熟客集合是**终身**的，本月与上月**用同一个分母** ⇒ 两个数可以直接比。
// ⭐ 全部时间边界都走 `lib/time.js` 的 Intl（店里那个时区，夏令时归它管）。
//
// ⛔ 这个模块只读库、只算数：不碰钱、不判权限、不发请求、不出网。
// ⛔ **不加表、不改 schema** —— 三个数都是现成表查出来的。

const time = require('./time');
const weekmod = require('./week');

/**
 * 「这个月」的三个数 ＋ 上月同口径 ＋ 卡片要用的月份标签。
 *
 * @param {object} db
 * @param {string} tz 店里那个时区
 * @param {string} lang 界面语言（'zh' 用中文月份名，其余用英文）
 * @param {*} [now] 现在（不传＝当前时刻；测试用）
 * @returns {{
 *   year:number, month:number, prevYear:number, prevMonth:number,
 *   regulars:number, back:number, prevBack:number, visits:number,
 *   pct:number|null, prevPct:number|null,
 *   empty:boolean, noVisits:boolean,
 *   label:string, prevLabel:string
 * }}
 */
function monthly(db, tz, lang, now) {
  const p = time.parts(now === undefined || now === null ? new Date() : now, tz);
  const y = Number(p.year);
  const m = Number(p.month);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;

  const cur = weekmod.monthRangeFor(tz, y, m);
  const prev = weekmod.monthRangeFor(tz, py, pm);

  // ① 每个顾客的**累计**到店次数（终身口径，不受时间范围影响）。
  const rows = db.prepare(
    'SELECT customer_id, COUNT(*) AS n FROM visits GROUP BY customer_id'
  ).all();

  // ② 熟客集合：来过不止一次的那批。
  const regulars = new Set();
  for (const r of rows) {
    if (Number(r && r.n ? r.n : 0) >= 2) regulars.add(r.customer_id);
  }

  // ③ 这批熟客里，在某个区间内到过店的**去重人数**。
  const backIn = (from, to) => {
    const rr = db.prepare(
      'SELECT customer_id FROM visits WHERE visited_at >= ? AND visited_at < ?'
    ).all(from, to);
    const set = new Set();
    for (const r of rr) {
      if (regulars.has(r.customer_id)) set.add(r.customer_id);
    }
    return set.size;
  };

  const back = backIn(cur.from, cur.to);
  const prevBack = backIn(prev.from, prev.to);

  // ④ 本月到店总次数 —— 卡片上「可复核」用（回头率的分母来自熟客，次数来自笔数）。
  const vrow = db.prepare(
    'SELECT COUNT(*) AS n FROM visits WHERE visited_at >= ? AND visited_at < ?'
  ).get(cur.from, cur.to);
  const visits = Number(vrow && vrow.n ? vrow.n : 0);

  const regularsN = regulars.size;

  return {
    year: y,
    month: m,
    prevYear: py,
    prevMonth: pm,
    regulars: regularsN,
    back,
    prevBack,
    visits,
    // ⭐ 分母为 0 时**不摆 0%** —— 没有熟客就没有比例可言（F17）。
    pct: regularsN ? Math.round((back * 100) / regularsN) : null,
    prevPct: regularsN ? Math.round((prevBack * 100) / regularsN) : null,
    // ⭐ 没有熟客 ⇒ 这一页只给引导，不摆三个数（避免首屏冷清）。
    empty: regularsN === 0,
    // ⭐ 一次到店都没记过 ⇒ 那是"还没开始用"，跟"还没有熟客"是两回事。
    noVisits: rows.length === 0,
    label: monthLabel(lang, y, m),
    prevLabel: monthLabel(lang, py, pm),
  };
}

/**
 * 月份标签（英文 "December 2026" ／ 中文 "2026年12月"）。
 * ⭐ 走 Intl —— 不在语言包里塞 12 个月份名（少 24 个键，也少一处要同步的翻译）。
 * ⭐ 用 UTC 中午那个日期做格式化 ⇒ 不会因为时区差一天而变成上个月。
 */
function monthLabel(lang, y, m) {
  const d = new Date(Date.UTC(Number(y), Number(m) - 1, 15, 12));
  const loc = String(lang || '').toLowerCase().indexOf('zh') === 0 ? 'zh-CN' : 'en-US';
  try {
    return new Intl.DateTimeFormat(loc, {
      year: 'numeric', month: 'long', timeZone: 'UTC',
    }).format(d);
  } catch (e) {
    return `${y}-${String(m).padStart(2, '0')}`;
  }
}

module.exports = { monthly, monthLabel };
