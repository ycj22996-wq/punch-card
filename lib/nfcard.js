'use strict';

// ===================================================================
// NFC 卡（v0.18.0，作者 2026-11-27：「会员册支持NFC功能 店主自己买个空的NFC 行不行」）
// ===================================================================
//
// ⭐⭐ **纯店员端的东西**：顾客页一个字不动、隐私页一个字不动、不碰钱。
//
// ⭐ 干的事就一件：**把「店员入口链接」写进一张空白 NFC 标签**（NTAG 贴纸/卡片）。
//   顾客把卡带到店里 ⇒ 店员的设备碰一下 ⇒ 直接认出他是谁，并且记一次到店。
//
// ⭐⭐ 为什么这条走得通（查证过的平台事实，2026-11-27）：
//   · 顾客**手机被读**（当卡出示）—— 网页做不到；iPhone 第三方 App 也基本不行
//     （卡模拟锁在 Apple Wallet）⇒ 所以不做「顾客装个 app」。
//   · 但 **iPhone XS+ 的后台 NFC 读取是系统功能**（不要求 https、不用装 app）：
//     标签里放一个 URI 记录 ⇒ 系统弹通知 ⇒ 店员点一下 ⇒ 浏览器直接打开那个链接 ⭐
//   · 安卓这边：任意免费读卡 App 读到 URI 记录都会直接问「打开链接」：
//     键盘模式的 USB 读卡器（几十块）会把链接敲进搜索框 ⇒ 店员零学习成本。
//
// ⭐⭐ 载荷为什么是「店员入口链接」而不是会员 token：
//   ① 链接能被手机直接打开（token 得先查库）；
//   ② **店员没登录就打不开** ⇒ 卡丢了也看不出是谁（⛔ 卡不是凭证）。
//   ③ 载荷里只有 6 位短码 ⇒ 卡上不写手机号、不写姓名、不写金额。
//
// ⛔ 写卡这一步不在这儿做：Web NFC 写标签只有 Android Chrome 有、而且必须 https，
//   店里局域网地址是 http ⇒ 写卡走「安卓手机 + 任意写卡 App 扫下面那个二维码」。
// ===================================================================

const { esc } = require('./view');
const qr = require('./qr');

/**
 * 卡上要写进去的那条链接。
 * @param {string} shopBase 本店地址（设置里那个「顾客用的本店地址」）
 * @param {string} shortCode 6 位会员短码
 * @returns {string} 空串＝地址或短码缺了
 */
function payload(shopBase, shortCode) {
  const base = String(shopBase || '').trim().replace(/\/+$/, '');
  const code = String(shortCode || '').trim();
  if (!base || !code) return '';
  return `${base}/staff/by-code/${encodeURIComponent(code)}`;
}

/**
 * 店员端那一页：两块。
 *   ① 「写卡」块 —— 给店主看的：怎么把链接写进空白标签（＋写卡用的二维码）。
 *   ② 「卡面」块 —— 交给顾客的：店名、顾客名、6 位码（照着手写就行，不用打印机）。
 *
 * @param {object} t 翻译表
 * @param {object} o { shopName, name, shortCode, url }
 */
function block(t, o) {
  const opts = o || {};
  const shopName = String(opts.shopName || '').trim();
  const name = String(opts.name || '').trim();
  const shortCode = String(opts.shortCode || '').trim();
  const url = String(opts.url || '').trim();

  const writeBlock = `
<div class="card">
  <h2>${esc(t.staff_nfc_write_title)}</h2>
  <ol class="paylist">
    <li>${esc(t.staff_nfc_step1)}</li>
    <li>${esc(t.staff_nfc_step2)}</li>
    <li>${esc(t.staff_nfc_step3)}</li>
  </ol>
  <div class="kv"><span>${esc(t.staff_nfc_payload_label)}</span><b>${esc(url)}</b></div>
  ${url ? qr.block(url, t.staff_nfc_write_qr_hint, { cellSize: 8 }) : ''}
</div>`;

  const faceBlock = `
<div class="card">
  <h2>${esc(t.staff_nfc_face_title)}</h2>
  <p class="hint">${esc(t.staff_nfc_face_hint)}</p>
  <div class="kv"><span>${esc(t.staff_name)}</span><b>${esc(shopName)}</b></div>
  <div class="kv"><span>${esc(t.staff_nfc_member)}</span><b>${esc(name)}</b></div>
  <div class="code">${esc(shortCode)}</div>
</div>`;

  const introBlock = `
<div class="card">
  <h2>${esc(t.staff_nfc_title)}</h2>
  <p class="hint">${esc(t.staff_nfc_hint)}</p>
</div>`;

  return introBlock + writeBlock + faceBlock;
}

module.exports = { payload, block };
