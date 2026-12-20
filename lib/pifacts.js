'use strict';

// ⭐⭐⭐ v0.31.0：**Pi 科普知识库**（作者 2026-12-15 13:2x：「科普板块做成知识库，
//   不用店主去更新」）。
//
// 这一份内容的位置：
//   · **一份内容、多处引用** —— 入会页那个「这是什么」入口、会员页、科普屏都读它。
//   · ⛔ **店员端没有编辑入口** —— 作者原话「不用店主去更新」⇒ 店主既不用管，也改不了。
//   · ⭐ **改内容不用发版** —— 真机上的内容存在 settings 表的 `pi_facts`（JSON），
//     改那一条就行（不用推镜像、不用 Pi Desktop Update app、不用等评审）。
//   · ⭐ **内置兜底** —— 读不到／形状不对／新装的店 ⇒ 用文案包里的默认那份
//     （i18n 的 pi_fact_* 键 ⇒ 自检脚本的禁词扫描扫得到它）。
//
// ⛔ 三条纪律（跟 lib/privacy.js 同一套，不另立一套）：
//   ① **只写真的会发生的事** —— 可核验的 Pi 身份还没上线，就不能写成已经能跨店认人。
//   ② **不替顾客承诺，也不替 Pi 承诺** —— 不写金额、不写币价、不写涨幅、不预测行情。
//   ③ **不把福利跟 Pi 身份绑在一起** —— 福利是这家店自己的安排，店员当面给。

// ⭐ 顺序固定（顾客页上从上到下就是这么读的）。
// ⭐ 六篇的结构照作者拿来的 GPT 建议（第一篇 Pi 是什么 / 第二篇 Pi 上有什么 /
//   第三篇 Pi 和日常有什么关系 / 第四篇 怎么了解怎么参与 / 第五篇 账号安全 /
//   第六篇 Pi 是不是能赚钱）—— 但**每一篇的正文都按本项目的红线重写过**，
//   不是照抄：⛔ 不引导下载、⛔ 不承诺收益、⛔ 不写币价、⛔ 不宣称第一/唯一。
const FACT_IDS = ['what', 'can', 'daily', 'how', 'safety', 'earn'];

// ⭐ settings 表里的键名（改内容时只动这一个键）。
const KEY_FACTS = 'pi_facts';

/**
 * 读 settings 里那份覆盖内容。
 * ⛔ 读不到／不是 JSON／不是对象 ⇒ 一律当没有（退回内置默认），**不报错、不影响开店**。
 *
 * @returns {object|null} { [lang]: { [id]: {title, body} } }
 */
function readStored(db, dbmod) {
  let raw = null;
  try {
    raw = dbmod.getSetting(db, KEY_FACTS, null);
  } catch (e) {
    return null;
  }
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  let obj = null;
  try {
    obj = JSON.parse(String(raw));
  } catch (e) {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  return obj;
}

/**
 * 取一条。
 * ⭐ 覆盖层里那条**不完整**（缺标题或缺正文）⇒ 当它没有 ⇒ 退回内置默认那一对。
 * ⛔ 白名单以外的 id 一律不认（知识库只认上面那六条）。
 *
 * @param {object} t  语言包（translator，带全部键）
 * @param {string} id  六条里的一条
 * @param {string} lang 'en' / 'zh'
 * @param {object|null} stored  readStored 的结果
 * @returns {{id:string,title:string,body:string}|null}
 */
function entry(t, id, lang, stored) {
  const block = (stored && typeof stored === 'object' && stored[lang] && typeof stored[lang] === 'object')
    ? stored[lang]
    : null;
  const item = (block && block[id] && typeof block[id] === 'object') ? block[id] : null;
  const title = item && typeof item.title === 'string' ? item.title.trim() : '';
  const body = item && typeof item.body === 'string' ? item.body.trim() : '';
  if (title && body) return { id, title, body };
  const dt = t['pi_fact_' + id + '_title'];
  const db = t['pi_fact_' + id + '_body'];
  if (dt && db) return { id, title: String(dt), body: String(db) };
  return null;
}

/**
 * 全部六条（顺序固定）。
 * ⭐ 少一条就少渲染一条（不占位、不写「（无）」）—— 跟这个 app 其余地方的规矩一样。
 */
function facts(t, lang, stored) {
  const out = [];
  for (const id of FACT_IDS) {
    const it = entry(t, id, lang, stored);
    if (it) out.push(it);
  }
  return out;
}

module.exports = { FACT_IDS, KEY_FACTS, readStored, entry, facts };
