'use strict';

// 局域网判定 —— 「顾客走店内 WiFi」这条路的判据。
//
// ⭐ 只看一件事：Host 是不是一个 IP。
//    官方远程通道过来的请求，Host 是 solohost 的域名（vikemat5963b.solohost.net）；
//    店里用 IP 直接访问的，Host 是 192.168.x.x 这样的 IP。
//    两条路不会混，所以这个判据很干净。
//
// ⭐ 为什么顾客必须走局域网（作者 2026-11-11 拍板）：
//    官方远程通道要 Pi 账号（Pi Browser + 登录）—— 普通顾客没有，也不可能有。
//    所以柜台那张入会二维码必须指向店里的局域网地址，不能指向官方地址。

function isLanHost(host) {
  const h = String(host || '').trim().replace(/:\d+$/, '');
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h);
}

/**
 * ⭐⭐ v0.21.0：取一个地址里的主机名（带协议头也行，没有也行）。
 *   「店里局域网那个地址」判断要用它 —— 店主填的 join_url 可能是
 *   http://192.168.1.10:18080，也可能是 https://xxx.solohost.net。
 */
function hostOfUrl(u) {
  const s = String(u || '').trim();
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(s);
  const hostPart = m ? m[1] : s.split(/[/?#]/)[0];
  return String(hostPart || '').replace(/:\d+$/, '').replace(/^\[/, '').replace(/\]$/, '');
}

/** 这个地址是不是「店里局域网」那个（IP 直连）？ */
function isLanUrl(u) {
  return isLanHost(hostOfUrl(u));
}

module.exports = { isLanHost, hostOfUrl, isLanUrl };