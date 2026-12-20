'use strict';

// 导出留痕 ＋ 导出文件里的水印告知。
//
// 作者 2026-11-22：「还需要一个每次导出会员联络信息都需要有记录的功能
//   导出的文件里要有时间戳和不要拿去泄露需承担法律后果的水印告知」
// ⭐⭐⭐ 同日作者转述 Kimi 的意见，否掉了「恐吓式」写法：
//   **水印要写事实，不写威胁** —— 可归因（店名＋时间＋人数）才是防护，
//   「擅自泄露须承担法律责任」既拦不住人，又显得心虚。
//
// ⭐⭐ 三件事：
//   ① **每次导出记一笔**（append-only 表 export_log，schema v7）。
//   ② **文件顶部带一行事实陈述**（四个出口统一）。
//   ③ **店主能回看这些记录**（/staff/export-log）。
//
// ⛔ 这张表**不存导出的内容** —— 内容才是敏感的东西（手机号、邮箱…）。
//   这里只存元数据：什么时候、什么格式、几个人、带没带联系方式、文件名。
//   ⇒ 留痕本身不会变成第二个「名单泄露源」。
// ⛔ 不出网、不上报、不写进任何外部服务 —— 记录只留在**店里这台电脑**上，
//   跟名单待在一个地方（这点跟店主须知里写的一致：出了事是店里的事）。

const MAX_NOTICE_LEN = 500;

// ⭐⭐ v0.11.4 起，水印里的时刻必须是**店里那台机器**的钟，不是容器的 UTC。
//   （容器时区是 UTC ⇒ 东八区的店导出时差 8 小时，店主一看就说「这时间不对」——
//   而水印的真功能是**可归因**，时间不准，可信度一起赔进去。）
//   店里那台机器的时区由浏览器自动探测后写在 cookie 里（见 lib/time.js）。
const time = require('./time');

/**
 * 店里那台电脑的**本地**时间戳：YYYY-MM-DD HH:mm:ss。
 * ⭐ 用店里那个时区而不是 UTC：这是给人看的记录（出了事要看的是店里的钟），
 *   也写进导出的文件里 —— 店主和店员看的都是店里的时间。
 * @param {Date|string|number} [d] 默认现在
 * @param {string} [tz] IANA 时区名；不给或不合法就按 UTC
 */
function stamp(d, tz) {
  return time.stamp(d, tz);
}

/** 文件名用的：YYYY-MM-DD-HHmm（店里那个时区）。同一天导两次也不会撞名。 */
function fileStamp(d, tz) {
  return time.fileStamp(d, tz);
}

/**
 * 这次导出**带没带联系方式**。
 * ⭐ 手机号 / 邮箱 / 社交账号都由同一个开关管（exportOptions.phone），
 *   所以一个开关就够 —— 但记录里要分开写「带联系方式」和「带备注」，
 *   因为备注（他常点什么）也是个人信息，只是敏感程度低一档。
 */
function hasContact(opts) {
  return !!(opts && opts.phone);
}

/**
 * 文件顶部那一行：**事实陈述**，不是恐吓。
 *
 * ⭐⭐⭐ 2026-11-22 改写（作者转述 Kimi 的意见，否掉了原来那版）：
 *   原来写的是「请勿转发、泄露或外传；擅自泄露者须承担法律责任」——
 *   **恐吓不是防护**。真存心想泄的人，一行字拦不住，裁掉就完了；
 *   而且小店的 CSV 上印「法律后果」也吓不住谁，反而显得心虚。
 *   ⭐ 水印的真功能是**可归因**：文件流到外面，谁导的一目了然 ——
 *   店名 ＋ 时间 ＋ 人数。店主自己转发之前也会掂量一秒
 *   （文件上有他自己店的店名和时间戳）。
 *   ⇒ 防泄露从来不靠劝，靠的是「泄了能查出来是谁」。
 *
 * ⭐ 带不带联系方式，说的话不一样 —— 说了没带联系方式却写「含联络信息」，
 *   那就是假话，出了事反而站不住。
 *
 * ⭐ 是一行，不是两行：店名、时间、人数全在这一行里 ⇒
 *   CSV 的表头落在**第 2 行**（比之前靠前一行，Excel 导入更省事）。
 */
function noticeLines(t, opts) {
  const o = opts || {};
  const contact = hasContact(o.opts);
  const src = String((contact ? t.export_notice_contact : t.export_notice_plain) || '');
  const line = src
    .replace(/\{shop\}/g, () => String(o.shop || ''))
    .replace(/\{ts\}/g, () => String(o.ts || ''))
    .replace(/\{n\}/g, () => String(o.n == null ? 0 : o.n));
  return String(line).trim() === '' ? [] : [line];
}

/**
 * 记一笔。
 * ⛔ 写不进去**不能挡住导出本身** —— 留痕是附加的，
 *   名单该导还得导（否则一次磁盘错误就让店主导不出名单了）。
 */
function record(db, row) {
  try {
    db.prepare(
      'INSERT INTO export_log '
      + '(created_at, format, rows, with_contact, with_note, with_code, filename, notice) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      String(row.created_at || new Date().toISOString()),
      String(row.format || ''),
      Number(row.rows || 0),
      row.with_contact ? 1 : 0,
      row.with_note ? 1 : 0,
      row.with_code ? 1 : 0,
      row.filename ? String(row.filename) : null,
      String(row.notice || '').slice(0, MAX_NOTICE_LEN)
    );
  } catch (e) {
    console.error('[exportlog] 记录失败：', e && e.message);
  }
}

/** 最近的记录，新的在前。 */
function list(db, limit) {
  try {
    return db.prepare('SELECT * FROM export_log ORDER BY id DESC LIMIT ?')
      .all(Number(limit) || 50);
  } catch (e) {
    console.error('[exportlog] 读记录失败：', e && e.message);
    return [];
  }
}

module.exports = { stamp, fileStamp, hasContact, noticeLines, record, list, MAX_NOTICE_LEN };
