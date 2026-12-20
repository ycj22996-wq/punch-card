'use strict';

// ⭐⭐⭐ v0.21.1（2026-11-29，安全约束第 1 条）：Pi 身份**只认服务端验证过的**。
//
// ── 上一版（v0.21.0）的问题 ──
//  那一版是直接读请求头里的 `x-pi-username` 之类 ⇒ **等于信客户端**。
//  ⛔ 证据：网关把客户端的原始请求头**原样转发**给 app
//     （proxy.mjs 的 buildHeaders：只改 host、加三个 x-forwarded-*，其余照抄）
//     ⇒ 任何访客都能自己发一个 `x-pi-username: 别人`。
//  ⇒ 页面上那句「这是你的 Pi 账号」就是假的 ⇒ 顾客被骗，店主也拿着假名字去找人。
//
// ── 这一版：只有带签名的断言才算数 ──
//  · 断言：`x-pi-identity` ＝ base64url(JSON {u: 用户名, exp: 到期秒}）
//  · 签名：`x-pi-signature` ＝ HMAC-SHA256(服务端密钥, 身份头原文)
//  · 密钥：**只在服务端**（环境变量 PUNCHCARD_PI_IDENTITY_SECRET），
//    ⛔ 永不下发给浏览器 ⇒ 客户端造不出合法签名。
//  ⇒ 伪造的头一律当成「没有 Pi 身份」⇒ 页面上什么都不显示。
//  ⇒ ⭐ **没有配置密钥 ⇒ 一律不信**（fail-closed）：宁可不显示，也不显示一个假的。
//
// ⚠️ 现状（2026-11-29 实测）：平台（SoloHost 网关）**今天不下发任何 Pi 身份头**
//    （网关镜像全仓 grep `x-pi-` / `pi_username` 无命中），也没有签名密钥
//    ⇒ 这条路径现在**永远不触发** ⇒ 入会页上不会出现 Pi 账号卡。
//    ⭐ 这不是 bug，是「没有可验证的来源就不显示」的正确表现。
//    ⭐ 顾客**自己填** Pi 用户名那条路仍然是通的，并且明确标成「顾客自报、我们不核实」。

const crypto = require('node:crypto');

const IDENTITY_HEADER = 'x-pi-identity';
const SIGNATURE_HEADER = 'x-pi-signature';

function hmacHex(key, text) {
  return crypto.createHmac('sha256', key).update(String(text)).digest('hex');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length || !x.length) return false;
  return crypto.timingSafeEqual(x, y);
}

/**
 * 取这次请求里**服务端验证过**的 Pi 账号。
 * @param {object} req  请求对象（只看两个头）
 * @param {string} secret 服务端持有的密钥（⛔ 绝不下发给浏览器；空 ⇒ 一律不信）
 * @returns {{username:string, expiresAt:number}|null}
 */
function verifiedPiUser(req, secret) {
  if (!secret) return null;                                  // ⭐ fail-closed
  const h = (req && req.headers) || {};
  const raw = h[IDENTITY_HEADER];
  const sig = h[SIGNATURE_HEADER];
  if (!raw || !sig) return null;
  if (!safeEqual(hmacHex(secret, raw), String(sig))) return null;   // ⛔ 伪造的一律当没有
  let payload = null;
  try {
    payload = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const u = String((payload && payload.u) || '').trim();
  if (!u || u.length > 64) return null;
  const exp = Number((payload && payload.exp) || 0);
  if (exp && Date.now() > exp * 1000) return null;           // 过期的不认
  return { username: u.slice(0, 64), expiresAt: exp || 0 };
}

module.exports = { verifiedPiUser, IDENTITY_HEADER, SIGNATURE_HEADER };
