'use strict';

// 店主端每天的第一句。
//
// ⭐ 它为什么排在加法队列最前面：
//   1. 它是**唯一一件"AI 用错了也不会造成后果"的功能** —— 不打扰任何顾客、
//      不泄露、不花钱、不会做错任何决策。写错了最多尴尬一下。
//      所以它是 F16 最安全的起点：先让 AI 写不会造成后果的话，再让它写会造成后果的话。
//   2. 它是"信任层"的第一块砖 —— app 从"一个记东西的地方"变成"一个会在意他干活的地方"。
//
// ⛔ 三条不能破的（抄在这里，免得改代码时忘掉）：
//   1. 只在店主自己打开页面时显示 —— ⛔ 不推送、不出网。
//   2. 只能说"记下来的"，不能说"实际发生的" —— 店主没用 app 记 ≠ 没人来。
//   3. ⛔ 不做 KPI 施压 —— 安静那天绕开数字，说的是"您还是照常开门了"；
//      不出现 0 / 空 / 冷清这种词。
//
// 零新表：昨天到店数、老客回来数、名单在等的人数，全是 SQL 算的。
// 只多 1 个 settings 键（last_seen_at），用来判断"好久没来" —— 那是个派生值，不是新数据。

const { GREET_PACKS, resolveLang } = require('./i18n');
// ⭐ v0.11.4：「昨天」按**店里那台机器的时区**算日界 ——
//   容器是 UTC，东八区的店在傍晚记的到店会被算到「昨天」去。
const time = require('./time');

const DAY_MS = 86400000;

/**
 * 「昨天」那一天的区间（按店里那个时区）。
 * ⭐ 没给 tz 就按 UTC（跟修之前一致，不会更糟）。
 */
function dayRange(tz, daysBack) {
  return time.dayRange(tz, daysBack);
}

/**
 * 昨天（店里那个时区）的三个数。
 *   visits   —— 记了几笔到店
 *   customers—— 几位顾客（按人算，不是按笔）
 *   back     —— 几位老客回来了（累计到过店 ≥ 2 次、且昨天来过）
 */
function yesterdayStats(db, tz) {
  const { from, to } = dayRange(tz, 1);
  const row = db.prepare(
    'SELECT COUNT(*) AS visits, COUNT(DISTINCT customer_id) AS customers ' +
    'FROM visits WHERE visited_at >= ? AND visited_at < ?'
  ).get(from, to);
  const back = db.prepare(
    'SELECT COUNT(DISTINCT v.customer_id) AS n FROM visits v ' +
    'WHERE v.visited_at >= ? AND v.visited_at < ? ' +
    'AND (SELECT COUNT(*) FROM visits x WHERE x.customer_id = v.customer_id) >= 2'
  ).get(from, to);
  return {
    visits: Number(row.visits || 0),
    customers: Number(row.customers || 0),
    back: Number(back.n || 0),
  };
}

/** 距上次打开店员页几天。null = 从没打开过。 */
function daysSinceOpen(db, dbmod) {
  const raw = dbmod.getSetting(db, 'last_seen_at', '');
  if (!raw) return null;
  const t = new Date(raw).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.floor((Date.now() - t) / DAY_MS);
}

/** 今天第几天 —— 用来轮换文案，每天一句、三天不重样。 */
function dayIndex() {
  return Math.floor(Date.now() / DAY_MS);
}

/**
 * 状态机。顺序有讲究：
 *   first  —— 还没有任何顾客记录（刚开始用）
 *   away   —— 至少 3 天没打开店员页。
 *              ⛔ 这种情况昨天必然也没记录（记录只能从店员页进来），所以要排在 quiet 前面 ——
 *              "好久没见你" 比 "昨天没人来" 更该先说。
 *   quiet  —— 昨天一条都没记。⚠️ 说的是"还没记录"，不是"没人来"。
 *   back   —— 昨天有记录，而且有老客回来了（最暖的一种）
 *   normal —— 昨天有记录，但来的都是第一次来的
 */
function pickState(db, dbmod, totalCustomers, tz) {
  if (totalCustomers === 0) return 'first';
  const gap = daysSinceOpen(db, dbmod);
  if (gap !== null && gap >= 3) return 'away';
  const y = yesterdayStats(db, tz);
  if (y.customers === 0) return 'quiet';
  if (y.back >= 1) return 'back';
  return 'normal';
}

function fill(text, vars) {
  return String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
}

/**
 * 算出今天显示的那句话。
 * 返回 { state, line, waitingLine }。
 *   line        —— 第一句：问候
 *   waitingLine —— 第二句：只在名单上确实有人在等时才出现（把"该联系谁"引出来）
 */
function greeting(db, dbmod, config, shopName, waiting, tz) {
  const total = Number(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n || 0);
  const state = pickState(db, dbmod, total, tz);
  const y = yesterdayStats(db, tz);
  const gap = daysSinceOpen(db, dbmod);

  // ⭐ 问候跟着界面语言走，但**只跟着"已发布"的语言走**（SHIPPED_LANGS = en / zh）。
  //   印尼语那份没人校对过，不拿它当"验证过的文案"用出去 → 不在名单里就回英语。
  const lang = resolveLang(config.locale, config.market);
  const pack = GREET_PACKS[lang] || GREET_PACKS.en;
  const variants = pack[state] || pack.normal;
  const line = fill(variants[dayIndex() % variants.length], {
    shop: (shopName || '').trim() || (lang === 'zh' ? '本店' : 'our shop'),
    n: String(y.customers),
    r: String(y.back),
    d: String(gap === null ? 0 : gap),
  });

  // ⛔ 第二句只说"在名单上"，不说"该找谁" —— 找谁是店主的判断，不是我们的。
  // 没人等的时候整句都不出现，不提。
  // ⭐ 也不带数：下面那张数字卡紧接着就把"还有几个"说清楚了，挨着再报一遍是重复。
  const waitingLine = waiting > 0 && pack.waiting ? pack.waiting : '';

  return { state, line, waitingLine };
}

module.exports = { greeting, pickState, yesterdayStats, daysSinceOpen, DAY_MS };
