'use strict';

// 事实卡与召回名单 —— 全部由程序算，AI 只负责把结果写成话术。
// "LLM 是解释器，CPU 是会计"：这里的每一个数都是 SQL 算出来的，不是模型猜的。

const DAY_MS = 86400000;

// ⭐ v0.11.4：「今天」的日界按店里那台机器的时区算（见 lib/time.js）。
const time = require('./time');

// ⭐⭐ 常点：这位顾客"常点什么"。
//
//   v0 的形态（作者 2026-11-09 定）：**不建菜目表、不做多选 UI** ——
//   直接从「已经有的那一条备注」里数。店员记一笔时写下这次点了什么（可跳过），
//   同一个词出现两次以上才算「常点」。
//
//   为什么这么省：① 零新表、零迁移、零新 UI ② 店员那一步本来就有
//   （记一笔时那个备注框）③ 真正新的只有「数出来 ＋ 显示出来」这两步。
//
//   ⛔ 不做的：模糊归并（"鸡饭" 和 "鸡饭饭" 是两项）、纠错 UI、
//   一次到店记多道菜的结构化多选、全店常点清单、售罄标记
//   （F7 的其余部分仍然不做）。
const USUAL_SCAN_LIMIT = 30;   // 只看最近 30 次到店
const USUAL_MIN_COUNT = 2;     // 出现一次不算「常点」
const USUAL_MIN_LEN = 2;       // 一两个字的不算「常点」（那是备注，不是常点）

function normalizeNote(s) {
  return String(s == null ? '' : s)
    .replace(/　/g, ' ')   // 全角空格
    .replace(/\s+/g, ' ')      // 连续空白折叠成一个
    .trim()
    .toLowerCase();            // 英文大小写折叠
}

/** 这位顾客的「常点」（原文），没有就 null。 */
function topUsualNote(db, customerId) {
  const rows = db.prepare(
    "SELECT note FROM visits WHERE customer_id = ? AND note IS NOT NULL AND trim(note) <> '' ORDER BY visited_at DESC LIMIT ?"
  ).all(customerId, USUAL_SCAN_LIMIT);

  const buckets = new Map();
  for (const r of rows) {
    const key = normalizeNote(r.note);
    if (!key) continue;
    if (key.length < USUAL_MIN_LEN) continue;
    // ⛔ 长得像号码 / 订单号的词一律排除 —— 备注是自由文本，店员有可能把号码写进去，
    //    而这张卡是要交给 AI 的：卡里不能带出手机号（§3.1g.1 最要紧的那条）。
    if (/\d{6,}/.test(key)) continue;
    const b = buckets.get(key);
    // 显示用的原文取第一次 —— rows 是倒序，第一次就是最近那次。
    if (b) { b.count += 1; continue; }
    buckets.set(key, { count: 1, display: String(r.note).trim() });
  }

  let best = null;
  for (const b of buckets.values()) {
    if (b.count < USUAL_MIN_COUNT) continue;
    // 同频时保留先遇到的（先遇到 ＝ 最近出现）
    if (!best || b.count > best.count) best = b;
  }
  return best ? best.display : null;
}

/**
 * ⭐ 事实卡：name / visits / last_seen / usual / days_away。没有手机号、没有金额、没有标签。
 *
 *   ⚠ `regular`（是不是老客）是频次的判断，⛔ 不进给 AI 的那张卡
 *   （§3.1g.1：给了它就会写出不同口气的话，而我们⛔ 不做差异化话术）。
 *   要给 AI 的用 factCard(f) —— 它只出那五个键。
 */
function customerFacts(db, customerId) {
  const c = db.prepare(
    'SELECT id, member_token, short_code, display_name, phone, emails, contact_consent, consent_at, created_at ' +
    'FROM customers WHERE id = ?'
  ).get(customerId);
  if (!c) return null;

  const agg = db.prepare(
    'SELECT COUNT(*) AS n, MAX(visited_at) AS last_seen FROM visits WHERE customer_id = ?'
  ).get(customerId);

  const visits = Number(agg.n || 0);
  const lastSeen = agg.last_seen || null;
  const daysAway = lastSeen
    ? Math.floor((Date.now() - new Date(lastSeen).getTime()) / DAY_MS)
    : null;

  return {
    id: c.id,
    memberToken: c.member_token,
    shortCode: c.short_code,
    name: c.display_name || '',
    phone: c.phone || null,
    // ⭐ 邮箱（可以有多个，逗号分隔）。**不是识别键，是联系方式。**
    //   ⛔ 不进 factCard —— 跟 phone 一样，事实卡只给「认出他、说出他关心什么」要用的东西。
    emails: c.emails || null,
    consent: Number(c.contact_consent) === 1,
    consentAt: c.consent_at,
    createdAt: c.created_at,
    visits,
    lastSeen,
    daysAway,
    // ⭐ 常点什么 —— v0 从「已经有的那一条备注」里数出来的（出现 ≥2 次才算）。
    usual: topUsualNote(db, customerId),
    // ⭐ 是不是老客 —— 频次的判断，不是价值的判断。⛔ 不进给 AI 的那张卡。
    regular: visits >= 4,
  };
}

/**
 * ⭐ 给 AI 的那张卡 —— 只有这五个键。
 * phone / regular / memberToken / shortCode 一律不进。
 */
function factCard(f) {
  if (!f) return null;
  return {
    name: f.name,
    visits: f.visits,
    last_seen: f.lastSeen,
    usual: f.usual,
    days_away: f.daysAway,
  };
}

/**
 * 召回名单：确定性筛选。
 * 规则：来过至少一次、并且距今天数 >= 阈值。
 * 从未到店的人不在名单里 —— 他们还没来过，不是「好久没来」。
 */
function recallList(db, days) {
  const rows = db.prepare(
    `SELECT c.id,
            c.display_name,
            c.short_code,
            c.phone,
            c.emails,
            c.contact_consent,
            c.pi_username,
            COUNT(v.id)      AS visits,
            MAX(v.visited_at) AS last_seen
       FROM customers c
       LEFT JOIN visits v ON v.customer_id = c.id
      GROUP BY c.id
      HAVING COUNT(v.id) >= 1
      ORDER BY COALESCE(MAX(v.visited_at), c.created_at) ASC`
  ).all();

  const out = [];
  // ⭐ 联系方式（手机／邮箱／社交账号，各可多个）—— 从 contacts 表整份拿。
  //   小店的名单规模不大，一次全取回来在内存里分组，比 JOIN/GROUP_CONCAT 简单得多。
  const allContacts = db.prepare('SELECT customer_id, kind, value FROM customer_contacts').all();
  const byCustomer = new Map();
  for (const c of allContacts) {
    if (!byCustomer.has(c.customer_id)) byCustomer.set(c.customer_id, []);
    byCustomer.get(c.customer_id).push({ kind: c.kind, value: c.value });
  }
  for (const r of rows) {
    const lastSeen = r.last_seen || null;
    if (!lastSeen) continue;
    const daysAway = Math.floor((Date.now() - new Date(lastSeen).getTime()) / DAY_MS);
    if (daysAway < days) continue;

    // ⭐ 只看**没过期**的那条：被顶掉的旧召回不算「已联系但还没回来」。
    const lastRecall = db.prepare(
      'SELECT id, contacted_at, returned_visit_id FROM recalls WHERE customer_id = ? AND expired_at IS NULL ' +
      'ORDER BY created_at DESC, id DESC LIMIT 1'
    ).get(r.id);

    out.push({
      id: r.id,
      name: r.display_name || '',
      shortCode: r.short_code,
      phone: r.phone || null,
      // ⭐ 邮箱（可以有多个，逗号分隔）—— 召回名单上要给店主看的那一个联系方式。
      emails: r.emails || null,
      // ⭐ 全部联系方式（手机／邮箱／社交账号）—— 召回时店主要能挑一个用得上的。
      contacts: byCustomer.get(r.id) || [],
      consent: Number(r.contact_consent) === 1,
      // ⭐ 2026-11-20：Pi 用户名（顾客自报，我们不核实，只当线索）。
      //   给召回名单上的「在 Pi 里找他」那一行用 —— ⛔ 不进 factCard，不给 AI，不写进话术。
      piUsername: r.pi_username || null,
      visits: Number(r.visits || 0),
      lastSeen,
      daysAway,
      // ⭐ 这是"是不是老客"（频次判断），⛔ 不进给 AI 的卡。
      //    叫 regular，别叫 usual —— `usual` 现在是"常点什么"，两个名字不能混。
      regular: Number(r.visits || 0) >= 4,
      lastRecallId: lastRecall ? lastRecall.id : null,
      contactedAt: lastRecall ? lastRecall.contacted_at : null,
      returnedVisitId: lastRecall ? lastRecall.returned_visit_id : null,
    });
  }
  return out;
}

/**
 * 把召回的「闭合／过期」状态按新口径重算一遍。
 *
 * ⚠️ 旧口径的雷（P1 第 8 条）：闭合时取的是 `ORDER BY created_at ASC LIMIT 1`
 *    —— **最早**那条未闭合的召回。一个人连着两个月没来会被召回两次，
 *    他回来时闭合的是最早那条，**最近那条永远挂着** →
 *    ① 他已经回来过了，名单上却还显示「已联系但还没回来」，店主会重复联系他；
 *    ② F11 的「召回了 N / 回来 M」口径失真（召回 2 次回来 1 次，算成 1/2 不是 1/1）。
 *
 * ⭐ 新口径：**一次回来只闭合一条** —— 闭合「这次到店之前创建的、还活着的那几条里最新的那条」，
 *    更早那些还没闭合的被这一次回来顶掉，标记为过期（expired_at），不再算「还没回来」。
 *
 * 幂等：可以反复跑，结果一样。
 */
function recomputeRecallStates(db) {
  const stamp = new Date().toISOString();
  const ids = db.prepare('SELECT DISTINCT customer_id AS cid FROM recalls').all();
  for (const row of ids) {
    const cid = row.cid;
    const recalls = db.prepare(
      'SELECT id, created_at, expired_at FROM recalls WHERE customer_id = ? ORDER BY created_at ASC, id ASC'
    ).all(cid);
    const visits = db.prepare(
      'SELECT id, visited_at FROM visits WHERE customer_id = ? ORDER BY visited_at ASC, id ASC'
    ).all(cid);

    const state = recalls.map((r) => ({
      id: r.id, created_at: r.created_at, closed: false, expired: false, visitId: null,
      prevExpiredAt: r.expired_at || null,
    }));

    // 按时间顺序走这位顾客的每一次到店。
    for (const v of visits) {
      // 这次到店之前创建的、还活着（没闭合也没过期）的召回
      const alive = state.filter((r) => !r.closed && !r.expired && r.created_at < v.visited_at);
      if (!alive.length) continue;
      const newest = alive[alive.length - 1];
      newest.closed = true;
      newest.visitId = v.id;
      // 更早的那些，被这一次回来顶掉了 —— 标记过期，不再出现在「还没回来」里
      for (const r of alive.slice(0, -1)) r.expired = true;
    }

    const upd = db.prepare('UPDATE recalls SET returned_visit_id = ?, expired_at = ? WHERE id = ?');
    for (const r of state) {
      // ⭐ 过期时间只在**第一次**被顶掉的时候写下来，重算不刷新它 ——
      //   这样重算是幂等的（跑两遍结果完全一样），也保住了"什么时候被顶掉的"这个事实。
      const expiredStamp = r.expired ? (r.prevExpiredAt || stamp) : null;
      upd.run(r.closed ? r.visitId : null, expiredStamp, r.id);
    }
  }
}

/**
 * 今天有多少次到店。
 * ⭐ v0.11.4：「今天」按**店里那台机器的时区**算（不是容器的 UTC）——
 *   否则东八区的店在晚上 8 点到店的客人不算今天。
 */
function visitsToday(db, tz) {
  const start = time.dayStartUtc(tz, 0);
  const row = db.prepare('SELECT COUNT(*) AS n FROM visits WHERE visited_at >= ?').get(start.toISOString());
  return Number(row.n || 0);
}

/** 顾客总数。 */
function customerCount(db) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n || 0);
}

module.exports = { customerFacts, factCard, topUsualNote, recallList, visitsToday, customerCount, recomputeRecallStates, DAY_MS };
