'use strict';

// 店里那台机器的**本地时区**。
//
// ⭐⭐⭐ 为什么需要这个文件（作者 2026-11-22 拍板的缺陷）：
//   app 跑在容器里，容器的时区是 **UTC**（Linux 容器默认）⇒
//   导出文件水印里的时刻、文件名里的时分、「最后到店」的日期，
//   全部比店里的钟**差一个时差**（东八区差 8 小时）。
//   店主自己看那份导出，第一反应是「这时间不对」——
//   而水印的真功能是**可归因**（谁、什么时候），时间不准，可信度一起赔进去。
//
// ⭐ 修法（作者在三个方案里自己拍的板）：**浏览器自动探测**。
//   页面里跑**一行** JS，把浏览器的时区写进一个 cookie；
//   服务端每次请求读那个 cookie，按它显示所有时间。
//   ⇒ 点「下载」的那个浏览器在哪个时区，导出的文件就是哪个时区的钟。
//   ⛔ 不加设置项下拉、⛔ 不改表、⛔ 不额外发请求、⛔ 不出网。
//   ⛔ 探不到（老浏览器／JS 被禁）⇒ 兜底 **UTC**（跟修之前的行为一样，不会更糟）。
//
// ⭐ 存储层**一律不动**（db.js 的 nowIso、visits.visited_at、customers.created_at…）——
//   那是机器真相。只改**给人看的这一层**。

const crypto = require('node:crypto');

// cookie 名。跟已有的 pc_session 一套命名。
const TZ_COOKIE = 'pc_tz';

// 探不到时区的兜底。跟修之前一样（容器是 UTC）。
const TZ_FALLBACK = 'UTC';

// IANA 时区名的形状：Area/Location，可能有多段（America/Argentina/Buenos_Aires）。
const TZ_SHAPE = /^[A-Za-z0-9_+-]{1,64}(?:\/[A-Za-z0-9_+-]{1,64})*$/;

/**
 * ⭐ 页面里跑的那**一行** JS：读浏览器的时区，写进 cookie。
 *
 * ⚠️⚠️ **内容一个字都不能改** —— CSP 用 sha256 白名单放行它
 *   （见 TZ_SCRIPT_SHA256、http.js 的 SECURITY_HEADERS）。
 *   改了就跑不起来（浏览器会拦，报 CSP 违规），而且**不报错**，
 *   表现是「时区又变回 UTC 了」，很难查。
 *
 * ⛔ 这一行里没有任何网络请求、没有任何外链 —— app 仍然**零出网**。
 * ⛔ 不用 try/catch 之外的花招；老浏览器没有 Intl 时就 catch 掉，
 *   cookie 不写 ⇒ 服务端兜底 UTC。
 */
const TZ_SCRIPT = 'try{document.cookie="' + TZ_COOKIE
  + '="+encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone||"")'
  + ';path=/;max-age=31536000;samesite=lax"}catch(e){}';

// CSP 用的 sha256（base64）。跟上面那行**必须一字不差**。
const TZ_SCRIPT_SHA256 = crypto.createHash('sha256').update(TZ_SCRIPT, 'utf8').digest('base64');

/**
 * 把一个时区名校验成「Intl 认的时区」。
 *
 * ⛔ **必须校验**：时区值来自 cookie（是用户可控的），
 *   拿一个乱七八糟的字符串去喂 Intl.DateTimeFormat 会抛 RangeError ⇒ 500。
 *   校验不过就当没有 ⇒ 兜底 UTC。
 *
 * @returns {string} 合法的 IANA 时区名；不合法返回 ''（空串＝没有）
 */
function normalizeTz(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 64) return '';
  // UTC 的几种写法统一成 UTC。
  if (s === 'UTC' || s === 'GMT' || s === 'Z' || s === 'Etc/UTC' || s === 'Etc/GMT') return 'UTC';
  if (!TZ_SHAPE.test(s)) return '';
  try {
    // 真正的判据：Intl 认不认这个时区（认 ⇒ 不抛）。
    new Intl.DateTimeFormat('en-US', { timeZone: s });
  } catch (e) {
    return '';
  }
  return s;
}

/** 拿到一个**一定能用**的时区：合法的用它，不合法的/没有的用 UTC。 */
function tzOf(raw) {
  return normalizeTz(raw) || TZ_FALLBACK;
}

/**
 * 从请求里取店里那台机器的时区。
 * ⭐ 读的是浏览器自动探测写下的那个 cookie —— **不读环境变量、不读数据库**。
 */
function tzFromCookies(cookies) {
  if (!cookies) return TZ_FALLBACK;
  return tzOf(cookies[TZ_COOKIE]);
}

/** 各种形态 → Date。认不出来返回 null。 */
function toDate(v) {
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v : null;
  if (typeof v === 'number') {
    const d = new Date(v);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * 把一个瞬间拆成**那个时区里**的年月日时分秒。
 * ⭐ 全部走 Intl —— 不自己算偏移（夏令时、半个钟的时区、还有印度/尼泊尔那种 45 分钟的，
 *   自己算迟早错）。
 */
function parts(value, tz) {
  const d = toDate(value);
  if (!d) return null;
  const z = tzOf(tz);
  let dtf;
  try {
    dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone: z,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch (e) {
    return null;
  }
  const out = {};
  for (const p of dtf.formatToParts(d)) {
    if (p.type !== 'literal') out[p.type] = p.value;
  }
  if (!out.year || !out.month || !out.day) return null;
  // 极少数 ICU 会把午夜写成 24 —— 归零（h23 下不会出现，兜底而已）。
  if (out.hour === '24') out.hour = '00';
  return out;
}

/** 日期，只到天：YYYY-MM-DD。认不出来返回空串。 */
function fmtDate(value, tz) {
  const p = parts(value, tz);
  return p ? `${p.year}-${p.month}-${p.day}` : '';
}

/** 日期 + 时分：YYYY-MM-DD HH:mm。 */
function fmtDateTime(value, tz) {
  const p = parts(value, tz);
  return p ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}` : '';
}

/** 秒级时间戳（人看的）：YYYY-MM-DD HH:mm:ss。不传时间就用现在。 */
function stamp(value, tz) {
  const p = parts(value === undefined || value === null ? new Date() : value, tz);
  return p ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}` : '';
}

/** 文件名用的：YYYY-MM-DD-HHmm。不传时间就用现在。 */
function fileStamp(value, tz) {
  const p = parts(value === undefined || value === null ? new Date() : value, tz);
  return p ? `${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}` : '';
}

/**
 * 那个时区在某一刻的 UTC 偏移（毫秒）。
 * 做法：把那一刻在**那个时区**的墙上钟读出来，当成 UTC 读一遍，再跟真实 UTC 比。
 */
function offsetMs(tz, date) {
  const d = new Date(Math.floor(date.getTime() / 1000) * 1000);
  const p = parts(d, tz);
  if (!p) return 0;
  const asUtc = Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    Number(p.hour), Number(p.minute), Number(p.second)
  );
  return asUtc - d.getTime();
}

/**
 * 「那个时区里 y-m-d 的零点」对应的 UTC 瞬间。
 * ⭐ 用迭代解（偏移依赖答案本身）—— 两三下就收敛。
 */
function localMidnight(tz, y, m, d) {
  const target = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  let ts = target;
  for (let i = 0; i < 4; i++) {
    const next = target - offsetMs(tz, new Date(ts));
    if (next === ts) break;
    ts = next;
  }
  return ts;
}

/**
 * 店里那个时区的「今天零点」（UTC 瞬间）。
 * daysBack = 1 ⇒ 昨天零点；0 ⇒ 今天零点。
 * ⭐ 用来算「昨天来了几位」——**日界必须按店里的时区**，
 *   否则东八区的店在晚上 8 点到店的客人会被算到「昨天」。
 */
function dayStartUtc(tz, daysBack, now) {
  const n = toDate(now) || new Date();
  const p = parts(n, tz);
  const base = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)));
  base.setUTCDate(base.getUTCDate() - (Number(daysBack) || 0));
  return new Date(localMidnight(tz, base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate()));
}

/**
 * 店里那个时区里「某一天」的时间区间（ISO 字符串，左闭右开）。
 * daysBack = 1 ⇒ 昨天；0 ⇒ 今天。
 */
function dayRange(tz, daysBack, now) {
  const from = dayStartUtc(tz, daysBack, now);
  const to = dayStartUtc(tz, (Number(daysBack) || 0) - 1, now);
  return { from: from.toISOString(), to: to.toISOString() };
}

module.exports = {
  TZ_COOKIE,
  TZ_FALLBACK,
  TZ_SCRIPT,
  TZ_SCRIPT_SHA256,
  normalizeTz,
  tzOf,
  tzFromCookies,
  toDate,
  parts,
  fmtDate,
  fmtDateTime,
  stamp,
  fileStamp,
  dayStartUtc,
  dayRange,
  // ⭐ v0.18.0：店面数据页要按「店里的某一天」算区间（活动开始日）⇒ 用得上它。
  //   ⭐ 注意：localMidnight 返回的是**时间戳（毫秒）**，不是 Date。
  localMidnight,
};
