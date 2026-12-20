'use strict';

// ⭐⭐ v0.12.0：店员身份（只到「谁记的」这一层）。
//
// 四样真缺口里的第三样：**一个 PIN ＝ 所有人** —— 两个人轮流看店，
// 到店记录上全是同一个「staff」，回头问「这条是谁记的」没人答得上来。
//
// ⭐⭐⭐ 但这里**不搞第二个 PIN、不做权限**（作者的极简准则）：
//   「谁在操作」只是一个**标签**，不是身份、不是账号、不是权限。
//   ⛔ 没有第二个 PIN：多一个 PIN 就多一道手续，柜台前的人会烦。
//   ⛔ 不做权限：这个标签**不决定任何事** —— 谁能删人、谁能导名单，
//      还是那一个店员 PIN。它只是让「这条到店是谁记的」有答案。
//   ⛔ 旧裁定的口径（「追到具体是哪个人需每人一个账号 ⇒ 现在不做」）
//      在这条里**仍然成立**：我们做到「记下当时是谁」，没做到「每个人一个账号」。
//
// ⭐ 名单存在 settings 表里（⛔ 不建新表 —— 这个 app 的表结构一动就是一次迁移）。
const KEY_NAMES = 'staff_names';

/** 当前店员放在 cookie 里（不是数据库）—— 换机器、换浏览器都不影响，店是店自己的。 */
const COOKIE = 'pc_staff';

/** 最多几个店员。 */
const MAX_NAMES = 20;

/** 一个名字最长。 */
const MAX_LEN = 40;

/** cookie 有效期（秒）：半年。 */
const COOKIE_MAX_AGE = 180 * 24 * 3600;

/**
 * 店员名单。
 * ⭐ 存的是 JSON 数组（settings.value 是 TEXT）。
 * @returns {string[]}
 */
function list(db, dbmod) {
  const raw = String(dbmod.getSetting(db, KEY_NAMES, '') || '');
  if (!raw.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    // 存坏了就当没有 —— 不能因为一个设置项坏了就开不了店。
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out = [];
  for (const v of parsed) {
    const s = String(v == null ? '' : v).trim().slice(0, MAX_LEN);
    if (!s) continue;
    if (out.includes(s)) continue;
    out.push(s);
    if (out.length >= MAX_NAMES) break;
  }
  return out;
}

/**
 * 把店主在设置页里写的那段（一行一个名字）存下来。
 * ⭐ 跟「店主自己的社交账号」同一个写法 —— 一个框、一行一条，app 不替人设计分类。
 * @returns {string[]} 存完之后的名单
 */
function save(db, dbmod, text) {
  const lines = String(text == null ? '' : text)
    .split(/\r?\n/)
    .map((s) => s.trim().slice(0, MAX_LEN))
    .filter(Boolean);
  const out = [];
  for (const s of lines) {
    if (out.includes(s)) continue;
    out.push(s);
    if (out.length >= MAX_NAMES) break;
  }
  dbmod.setSetting(db, KEY_NAMES, JSON.stringify(out));
  return out;
}

/**
 * 现在是谁在操作？
 * ⭐⭐ 必须是**名单里**的人 —— cookie 是用户可控的，随便写个名字进来
 *   就等于往记录里塞脏东西（而且会顶掉真实的记录人）。
 * ⭐ 名单里没有 ⇒ 当作「没选」，老样子记成 'staff'。
 */
function current(ctx, db, dbmod) {
  const raw = String((ctx.cookies && ctx.cookies[COOKIE]) || '').trim();
  if (!raw) return '';
  const names = list(db, dbmod);
  return names.includes(raw) ? raw : '';
}

/** 选中某个店员（空串 = 不记）。 */
function setCurrent(ctx, name) {
  const v = String(name == null ? '' : name).trim().slice(0, MAX_LEN);
  if (!v) ctx.clearCookie(COOKIE);
  else ctx.setCookie(COOKIE, v, { maxAge: COOKIE_MAX_AGE });
}

/**
 * 写进 visits.created_by 的那个值。
 * ⭐ 没选店员 ⇒ 'staff'（跟 v0.11.4 以前一样，老数据也是这个值）。
 */
function createdBy(ctx, db, dbmod) {
  return current(ctx, db, dbmod) || 'staff';
}

/**
 * 显示时用的名字。
 * ⭐ 老数据里的 'staff' 不是一个真人的名字 ⇒ 显示成「店员 / Staff」。
 */
function display(raw, t) {
  const v = String(raw == null ? '' : raw).trim();
  if (!v) return '';
  if (v === 'staff') return String((t && t.staff_by_default) || 'Staff');
  // ⭐⭐ v0.32.0：顾客**自己**记的那一次（created_by='self'）—— 显示成"顾客自己记的"，
  //   ⛔ 不是店员记的 ⇒ 店员在事实卡上一眼看得见（自报就是自报，不冒充店员记的）。
  if (v === 'self') return String((t && t.staff_by_self) || 'Recorded by the customer');
  return v;
}

module.exports = {
  KEY_NAMES, COOKIE, MAX_NAMES, MAX_LEN, COOKIE_MAX_AGE,
  list, save, current, setCurrent, createdBy, display,
};
