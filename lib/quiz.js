'use strict';

// ⭐⭐ v0.33.0：会员页的「今天一题」—— **Pi 小测验**
//   （作者 2026-12-15 15:5x：「会员册注册完成后，除了 pi 的知识板块，再加一两个轻量小游戏」）
//
// ⭐ 这一块为什么长这样：
//   · **题目全部来自我们自己那份 Pi 科普知识库**（lib/pifacts.js 的六篇）
//     ⇒ 玩一局就是读了一遍科普 ⇒ 正好是作者说的「让对 pi 的认知提升」。
//   · **纯服务端**：页面只给选项，答完 POST 回来判分 ⇒ **顾客页一个脚本都不用加**
//     （CSP 的脚本白名单不用动，零出网，零外部资源）。
//   · **每天一题**：用**店里那天的日期**做种子挑题 ⇒ 同一天永远是同一题
//     （截图能复现、验收能断言），第二天自动换一题 ⇒ 每天有一个回来的理由。
//
// ⛔ 三条纪律（跟 lib/pifacts.js 同一套）：
//   ① 题面与选项走 **i18n**（自检脚本会扫禁词）⇒ 不写金额、不写币价、不承诺收益。
//   ② 不发奖、不记分、不做积分 ⇒ **不做卡券/储值/积分**（自家纪律）。
//   ③ **Pi 层关着时整块不存在**（"拔掉就要真的拔掉"）。

// ⭐ 六道题（跟知识库那六篇一一对应）。
const QUESTION_IDS = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'];

// ⭐⭐ 正确项是**第几个选项**（1~4）。
//   ⚠️ 改题时记得同步改这里 —— 判分只看这个表。
const CORRECT = { q1: 1, q2: 3, q3: 2, q4: 2, q5: 3, q6: 2 };

/** FNV-1a：把日期字符串算成一个稳定的整数种子。 */
function hashStr(s) {
  let h = 2166136261 >>> 0;
  const str = String(s == null ? '' : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** ⭐ 稳定的洗牌（同一个种子永远同一个顺序 ⇒ 截图能复现）。 */
function shuffled(arr, seed) {
  const a = arr.slice();
  let s = seed >>> 0;
  for (let i = a.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

/**
 * 今天那一题。
 *
 * @param {object} t 语言包
 * @param {string} dateKey 店里那天的 'YYYY-MM-DD'
 * @returns {{id:string,q:string,options:Array<{text:string,correct:boolean}>,
 *            why:string,fact:string,factId:string}|null}
 */
function dailyQuestion(t, dateKey) {
  const seed = hashStr(String(dateKey || ''));
  const id = QUESTION_IDS[seed % QUESTION_IDS.length];
  const q = t['quiz_' + id + '_q'];
  if (!q) return null;
  const opts = [];
  for (let i = 1; i <= 4; i++) {
    const text = t['quiz_' + id + '_o' + i];
    if (!text) return null;
    opts.push({ text: String(text), correct: i === CORRECT[id] });
  }
  // ⭐ 选项顺序每天换（同一个种子 ⇒ 同一天同一顺序）⇒ 正确项位置不固定。
  const order = shuffled(opts.map((_, i) => i), seed);
  return {
    id,
    q: String(q),
    options: order.map((i) => opts[i]),
    why: String(t['quiz_' + id + '_why'] || ''),
    fact: String(t['quiz_' + id + '_fact'] || ''),
    factId: id.replace(/^q/, ''),
  };
}

/**
 * 判分。
 *
 * @param {object} t 语言包
 * @param {string} qid 题号（q1~q6）
 * @param {number|string} choice 顾客选的是第几个（1~4）
 * @returns {{ok:boolean, answer:string, why:string, fact:string, factId:string}|null}
 */
function grade(t, qid, choice) {
  const id = String(qid || '').trim();
  if (QUESTION_IDS.indexOf(id) < 0) return null;
  const n = Number(choice);
  if (!Number.isFinite(n) || n < 1 || n > 4) return null;
  const answerKey = 'quiz_' + id + '_o' + CORRECT[id];
  const answer = t[answerKey] ? String(t[answerKey]) : '';
  return {
    ok: n === CORRECT[id],
    answer,
    why: String(t['quiz_' + id + '_why'] || ''),
    fact: String(t['quiz_' + id + '_fact'] || ''),
    factId: id.replace(/^q/, ''),
  };
}

/**
 * 判分（按**今天那道题**判）—— 顾客只回一个选项序号，题目由服务端重新推出来。
 *
 * ⭐⭐ 为什么不信顾客回传的题号：那样等于让他自己挑一道会答对的题。
 *   这里服务端重新算今天的题和同样的选项顺序 ⇒ 他点的第几个，
 *   对应的就是页面上显示的那一个。
 *
 * @param {object} t 语言包
 * @param {string} dateKey 店里那天的 'YYYY-MM-DD'
 * @param {number|string} choice 顾客点的是第几个（1~4）
 * @returns {{ok:boolean,answer:string,why:string,fact:string,factId:string}|null}
 */
function gradeDaily(t, dateKey, choice) {
  const q = dailyQuestion(t, dateKey);
  if (!q) return null;
  const n = Number(choice);
  if (!Number.isFinite(n) || n < 1 || n > q.options.length) return null;
  const chosen = q.options[n - 1];
  const right = q.options.find((o) => o.correct);
  return {
    ok: !!chosen.correct,
    answer: right ? right.text : '',
    why: q.why,
    fact: q.fact,
    factId: q.factId,
  };
}

module.exports = {
  QUESTION_IDS, CORRECT, hashStr, shuffled, dailyQuestion, grade, gradeDaily,
};
