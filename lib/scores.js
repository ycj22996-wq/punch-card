'use strict';

// ⭐⭐⭐ v0.34.0：**给游戏记成绩**（作者 2026-12-15 17:1x：「给游戏记成绩，周榜按成绩排」）
//
// ⭐ 这个模块只做三件事：**记一条成绩**、**不让人刷分**、**算出这一周的成绩**。
//   它不碰钱、不发奖、不判权限、不出网 —— 资方（店主）自己决定给什么。
//
// ⭐⭐ 「成绩」是什么：
//   · 记忆翻牌 ⇒ **步数**（翻了几次才把六对全配上）。⭐ 步数越少越好，
//     所以榜上按步数**从小到大**排。同一顾客一周里玩好几局 ⇒ **取最好那一局**。
//   · 今天一题 ⇒ **答对没有**（1 / 0）。它不进周榜（每天一题，比高低不公平），
//     只在顾客自己的「我的记录」里显示他这周答对了几题。
//
// ⭐⭐⭐ 防刷分（三道闸，跟稿子里「不能完全信任客户端自报分数」那条对上）：
//   ① **幂等**：每一次提交带一个只有他自己知道的随机串 ⇒ 同一次提交重发也只记一条。
//   ② **间隔**：同一顾客两次提交至少隔 MIN_GAP_MS —— 六对牌最少六步，
//      正常最快也要三四秒 ⇒ 不到三秒的连续提交一律不记。
//   ③ **每日上限**：同一顾客同一游戏一天最多 MAX_PER_DAY 次 ⇒ 刷不出"一晚上一万分"。
//   ④ **步数合理性**（在 routes-public.js 里查）：步数不能低于对数、不能离谱。
//
// ⛔ 这个模块只读写本地库，不发任何请求、不引任何外链 ⇒ app 仍然零出网。

const time = require('./time');
const weekmod = require('./week');

/**
 * 三个游戏的标识。
 * ⭐⭐ v0.36.0：加了「反应速度」⇒ 同一张表里按 game 分开算，榜也分开排。
 */
const GAME_MEMORY = 'memory';
const GAME_QUIZ = 'quiz';
const GAME_REACTION = 'reaction';

// ⭐⭐ 防刷分的三个数（宁可宽一点，也别把正常玩法挡在外面）。
const MIN_GAP_MS = 3000;      // 两次提交至少隔 3 秒
const MAX_PER_DAY = 30;       // 同一顾客同一游戏一天最多 30 次
const MAX_MOVES_FACTOR = 5;   // 步数上限 ＝ 对数 × 5（6 对 ⇒ 最多 30 步）

/**
 * 记一条成绩。
 *
 * ⭐ 三道闸的顺序是**有讲究的**：幂等在最前面 —— 同一次提交重发时，
 *   不管间隔过没过、次数够不够，都不该再写一条（否则刷新一下就多一条分）。
 *
 * @param {object} db
 * @param {object} dbmod
 * @param {object} opts {
 *   customerId: number,        // 谁
 *   game: 'memory' | 'quiz',   // 哪个游戏
 *   score: number,             // 步数（memory）／1|0（quiz）
 *   pairs: number,             // 对数（memory 用；别的游戏给 0）
 *   eid: string,               // 幂等串（客户端给的随机串；quiz 用日期）
 *   tz: string,                // 店里那个时区
 *   better: boolean,           // 同一天重复提交时，**保留更好**的那次（答错后改答对）
 * }
 * @returns {{ok:boolean, code:string, id?:number}}
 *   code: 'saved' | 'dup' | 'gap' | 'daily' | 'bad'
 */
function save(db, dbmod, opts) {
  const o = opts || {};
  const cid = Number(o.customerId || 0);
  const game = String(o.game || '');
  const score = Number(o.score);
  const eid = String(o.eid == null ? '' : o.eid).trim().slice(0, 64);
  const tz = String(o.tz || time.TZ_FALLBACK);
  const now = o.now ? new Date(o.now) : new Date();

  if (!cid || (game !== GAME_MEMORY && game !== GAME_QUIZ && game !== GAME_REACTION)) return { ok: false, code: 'bad' };
  if (!Number.isFinite(score)) return { ok: false, code: 'bad' };
  if (!eid) return { ok: false, code: 'bad' };

  // ⭐ 幂等键里用**会员编号**（不是会员码）—— 会员码是公开在页面上的，
  //   幂等键不用它，省得有人拿别人的会员码撞库。
  const key = 'game:' + cid + ':' + game + ':' + eid;

  // ① 幂等：同一次提交重发 ⇒ 只记一条。
  const dup = db.prepare('SELECT id, score FROM game_scores WHERE client_event_id = ?').get(key);
  if (dup) {
    // ⭐ 同一天先答错后答对 ⇒ 保留**更好**的那次（第一次不能把第二次压住）。
    if (o.better && Number(score) > Number(dup.score || 0)) {
      db.prepare('UPDATE game_scores SET score = ? WHERE id = ?').run(Math.round(score), Number(dup.id));
    }
    return { ok: true, code: 'dup', id: Number(dup.id) };
  }

  // ② 间隔：两次提交至少隔 MIN_GAP_MS。
  const last = db.prepare(
    'SELECT played_at FROM game_scores WHERE customer_id = ? AND game = ? ORDER BY played_at DESC, id DESC LIMIT 1'
  ).get(cid, game);
  if (last && last.played_at) {
    const gap = now.getTime() - Date.parse(String(last.played_at));
    if (Number.isFinite(gap) && gap >= 0 && gap < MIN_GAP_MS) return { ok: false, code: 'gap' };
  }

  // ③ 每日上限（按店里那个时区的"今天"算）。
  const dr = time.dayRange(tz, 0, now);
  const cnt = db.prepare(
    'SELECT COUNT(*) n FROM game_scores WHERE customer_id = ? AND game = ? AND played_at >= ? AND played_at < ?'
  ).get(cid, game, dr.from, dr.to);
  if (Number(cnt && cnt.n ? cnt.n : 0) >= MAX_PER_DAY) return { ok: false, code: 'daily' };

  // 写进去。
  const iso = now.toISOString();
  const pairs = Number(o.pairs || 0);
  db.prepare(
    'INSERT INTO game_scores (customer_id, game, score, pairs, played_at, client_event_id, created_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(cid, game, Math.round(score), pairs > 0 ? Math.round(pairs) : null, iso, key, iso);
  return { ok: true, code: 'saved' };
}

/**
 * 步数合不合理（**服务端**自己算对数，不信页面回传的那个）。
 *
 * @param {number} moves  顾客回传的步数
 * @param {number} pairs  服务端算出来的对数
 * @returns {boolean}
 */
function movesLookReal(moves, pairs) {
  const n = Number(moves);
  const p = Number(pairs);
  if (!Number.isInteger(n) || !Number.isInteger(p) || p < 1) return false;
  if (n < p) return false;                          // 少于对数 ⇒ 不可能
  if (n > p * MAX_MOVES_FACTOR) return false;       // 离谱 ⇒ 不记
  return true;
}

/**
 * ⭐⭐ v0.36.0：毫秒数**合理性**（反应速度用）。
 *
 *   ⚠️⚠️ **服务端验不了这个毫秒数是真的** —— 那是客户端量的。
 *      所以这道闸只能挡住「离谱值」（<80ms 人做不到；>5000ms 是页面被切后台/走神），
 *      **挡不住改脚本刷分**。它就是一道娱乐榜的合理性闸，不是防作弊闸。
 *
 * @param {number} ms 顾客回传的毫秒数
 * @param {number} min 下限
 * @param {number} max 上限
 * @returns {boolean}
 */
function msLooksReal(ms, min, max) {
  const n = Number(ms);
  const lo = Number(min);
  const hi = Number(max);
  if (!Number.isFinite(n)) return false;
  if (!Number.isInteger(n)) return false;
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return false;
  return n >= lo && n <= hi;
}

/**
 * 这一周的成绩榜（按**最好成绩**排；越小越靠前）。
 *
 * ⭐⭐ 为什么榜是「成绩榜」而不是「到店次数榜」（作者 2026-12-15 17:1x 拍板）：
 *   周榜要给「前三名来店里消费有奖励」—— 奖励得给一个**看得见的本事**，
 *   而不是"来得勤"（那只是店员的记录，不是顾客自己挣来的）。
 *   ⭐ 到店次数仍然显示在同一行里（店主要知道谁常来），但**排序看的是成绩**。
 *
 * ⭐⭐ v0.36.0：加 `game` 参数（默认 'memory' ⇒ 现有调用一行不改）。
 *   ⭐ 三个游戏的「越小越好」方向一致（步数少、毫秒少）⇒ 排序逻辑共用。
 *
 * @param {string} tz 店里那个时区
 * @param {string} period 'week'（周榜）/ 'month'（月榜）
 * @param {number} limit 最多几个
 * @param {string} [game] 哪个游戏（默认 'memory'）
 * @returns {Array<{id,who,shortCode,best,plays,visits,last}>}
 */
function scoreRank(db, tz, period, limit, game) {
  const g = String(game || GAME_MEMORY);
  const r = period === 'month' ? weekmod.monthRange(tz) : weekmod.weekRange(tz);
  const rows = db.prepare(
    'SELECT c.id, c.display_name, c.short_code, c.phone, c.emails, '
    + 'MIN(g.score) AS best, COUNT(g.id) AS plays, MAX(g.played_at) AS last, '
    + '(SELECT COUNT(*) FROM visits v WHERE v.customer_id = c.id AND v.visited_at >= ? AND v.visited_at < ?) AS visits '
    + 'FROM game_scores g JOIN customers c ON c.id = g.customer_id '
    + 'WHERE g.game = ? AND g.played_at >= ? AND g.played_at < ? '
    + 'GROUP BY c.id ORDER BY best ASC, plays ASC, last DESC, c.id ASC LIMIT ?'
  ).all(r.from, r.to, g, r.from, r.to, Math.max(1, Number(limit || 20)));
  return rows.map((row) => ({
    id: Number(row.id),
    who: String(row.display_name || row.phone || row.emails || row.short_code || ''),
    shortCode: String(row.short_code || ''),
    best: Number(row.best) || 0,
    plays: Number(row.plays) || 0,
    visits: Number(row.visits) || 0,
    last: String(row.last || ''),
  }));
}

/**
 * 某个人这一周的**最好成绩**。没有成绩 ⇒ null。
 * ⭐⭐ v0.36.0：加 `game` 参数（默认 'memory'）。
 */
function bestScore(db, tz, customerId, game) {
  const cid = Number(customerId || 0);
  if (!cid) return null;
  const g = String(game || GAME_MEMORY);
  const r = weekmod.weekRange(tz);
  const row = db.prepare(
    'SELECT MIN(score) s FROM game_scores WHERE customer_id = ? AND game = ? '
    + 'AND played_at >= ? AND played_at < ?'
  ).get(cid, g, r.from, r.to);
  const s = row && row.s != null ? Number(row.s) : 0;
  return s > 0 ? s : null;
}

/**
 * 某个人这一周在**成绩榜**上的名次（竞赛式：成绩一样 ⇒ 名次一样）。
 * 这一周没玩过 ⇒ null（不显示名次，也不显示"第 0 名"）。
 * ⭐⭐ v0.36.0：加 `game` 参数（默认 'memory'）。
 */
function myScoreRank(db, tz, customerId, game) {
  const cid = Number(customerId || 0);
  if (!cid) return null;
  const g = String(game || GAME_MEMORY);
  const mine = bestScore(db, tz, cid, g);
  if (!mine) return null;
  const r = weekmod.weekRange(tz);
  const better = db.prepare(
    'SELECT COUNT(*) c FROM (SELECT customer_id, MIN(score) AS best FROM game_scores '
    + 'WHERE game = ? AND played_at >= ? AND played_at < ? GROUP BY customer_id) '
    + 'WHERE best < ?'
  ).get(g, r.from, r.to, mine);
  return (Number(better && better.c ? better.c : 0) || 0) + 1;
}

/**
 * 某个人这一周**答对了几道题**（今天一题）。没答对过就是 0。
 */
function quizHits(db, tz, customerId) {
  const cid = Number(customerId || 0);
  if (!cid) return 0;
  const r = weekmod.weekRange(tz);
  const row = db.prepare(
    "SELECT COUNT(*) n FROM game_scores WHERE customer_id = ? AND game = 'quiz' AND score = 1 "
    + 'AND played_at >= ? AND played_at < ?'
  ).get(cid, r.from, r.to);
  return Number(row && row.n ? row.n : 0);
}

module.exports = {
  GAME_MEMORY, GAME_QUIZ, GAME_REACTION,
  MIN_GAP_MS, MAX_PER_DAY, MAX_MOVES_FACTOR,
  save, movesLookReal, msLooksReal, scoreRank, bestScore, myScoreRank, quizHits,
};
