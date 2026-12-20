'use strict';

// 联系人卡片（vCard）＋ 常见平台 handle → 链接。
// 作者 2026-11-24：「顾客在看到店主的社交账号和预约服务电话后怎么才能更容易地去关注
// 和保存到自己的手机通讯录」⇒ 一键存进通讯录（vCard）＋ 一键复制（copy.js）。
//
// ⭐⭐ 这个模块**零出网**：vCard 是在本店自己的机器上现拼的一个文本文件，
//    顾客点一下，浏览器下载/打开它，手机系统弹出「添加联系人」。
//    不经过任何第三方、不调任何接口 —— app 的零出网红线一点没动。
//
// ⛔ vCard 里**只放店主自己的东西**：店名、会员名称、店主的预约电话、店主的社交账号。
//    不放价格、不放折扣、不放积点、不放任何顾客信息、不放任何内部话术。

/**
 * 平台规则 —— 按**店主自己写的那个标签**判定，**不猜**。
 *
 * ⭐⭐ 为什么必须靠标签、不能靠值猜：
 *   顾客点一下链接就跳到那个账号 —— 猜错了就是**跳到陌生人的账号**，
 *   比不跳更糟。所以只有当店主明确写了这个平台（标签）才拼链接。
 *   ⛔ 微信**不拼**：微信没有公开的「handle → 主页链接」规则，猜不出来
 *      （微信只能靠店主自己贴一条链接，或者顾客手动复制微信号）。
 */
const PLATFORM_RULES = [
  { key: 'instagram', re: /^(instagram|ins|ig|insta)(账号|帐号|主页)?$/, url: (v) => `https://instagram.com/${v}` },
  { key: 'threads', re: /^(threads)(账号|帐号|主页)?$/, url: (v) => `https://threads.net/@${v}` },
  { key: 'telegram', re: /^(telegram|tg|电报)(频道|群|账号|帐号|主页)?$/, url: (v) => `https://t.me/${v}` },
  { key: 'x', re: /^(x|twitter|推特)(账号|帐号|主页)?$/, url: (v) => `https://x.com/${v}` },
  { key: 'tiktok', re: /^(tiktok)(账号|帐号|主页)?$/, url: (v) => `https://tiktok.com/@${v}` },
  { key: 'facebook', re: /^(facebook|fb|脸书)(账号|帐号|主页)?$/, url: (v) => `https://facebook.com/${v}` },
  { key: 'youtube', re: /^(youtube|yt)(频道|账号|帐号|主页)?$/, url: (v) => `https://youtube.com/@${v}` },
  { key: 'whatsapp', re: /^(whatsapp|wa)(账号|帐号)?$/, url: (v) => `https://wa.me/${v}` },
];

/** 标签归一化：去掉空格、标点、连字符。 */
function normalizeLabel(label) {
  return String(label == null ? '' : label)
    .toLowerCase()
    .replace(/[\s_\-.·、,，:：;；/\\|!！?？()（）]+/g, '');
}

/** handle 形状：字母数字、下划线、点、连字符（1~64 位）。 */
const HANDLE_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** 裸域名形状：example.com/path —— 店主忘了写 https:// 的常见情况。 */
const DOMAIN_RE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/\S*)?$/;

/** WhatsApp 要的是号码，不是 handle。 */
const DIGITS_RE = /^\d{5,20}$/;

/**
 * 「标签 + 值」→ 一个链接（如果能确定的话）。
 *
 * @param {string} label 店主写的标题（「Instagram」「微信」「Telegram」…）
 * @param {string} value 店主写的值（handle / 号码 / 网址）
 * @returns {{href:string, platform:string}|null} 判断不出来就返回 null
 */
function deriveUrl(label, value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return null;

  // ① 已经是完整网址 —— 原样用（只认 http/https）。
  if (/^https?:\/\//i.test(raw)) return { href: raw, platform: '' };

  // ② 裸域名（漏写了 https://）—— 补上。
  if (DOMAIN_RE.test(raw) && !raw.includes('@')) {
    return { href: 'https://' + raw, platform: '' };
  }

  // ③ 按标签判定平台，再拼 handle。
  const n = normalizeLabel(label);
  if (!n) return null;
  const handle = raw.replace(/^@+/, '');
  if (!handle) return null;
  for (const rule of PLATFORM_RULES) {
    if (!rule.re.test(n)) continue;
    if (rule.key === 'whatsapp') {
      const digits = handle.replace(/[^\d]/g, '');
      if (!DIGITS_RE.test(digits)) return null;
      return { href: rule.url(digits), platform: rule.key };
    }
    if (!HANDLE_RE.test(handle)) return null;
    return { href: rule.url(handle), platform: rule.key };
  }
  // ⛔ 认不出来（微信、QQ、微博…）⇒ 不拼。宁可少一个链接，也不跳错账号。
  return null;
}

/** vCard 里的值要转义：反斜杠、分号、逗号、换行。 */
function escapeValue(v) {
  return String(v == null ? '' : v)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * 折行：一行超过 75 字节就折（续行前面加一个空格）。
 * ⭐ 按**字节**算（vCard 规范用 octet），但**不能切断一个 UTF-8 字符**。
 */
function foldLine(line) {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const out = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (bytes + b > limit) {
      out.push(cur);
      cur = '';
      bytes = 0;
      limit = 74; // 续行前面要留一个空格
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}

/**
 * 拼一张 vCard。
 *
 * @param {object} opts
 *   shop     店名（顾客存进通讯录时看到的名字）
 *   member   会员名称（店主给自己那套会员体系起的名字）
 *   phone    店主的预约电话
 *   socials  [{label, value, href, platform}]
 * @returns {string} 一份 vCard 文本（CRLF 行尾）
 */
function build(opts) {
  const o = opts || {};
  const shop = String(o.shop || '').trim();
  const member = String(o.member || '').trim();
  const phone = String(o.phone || '').trim();
  const socials = Array.isArray(o.socials) ? o.socials : [];

  const lines = [];
  lines.push('BEGIN:VCARD');
  lines.push('VERSION:3.0');
  if (shop) {
    lines.push('N:' + escapeValue(shop) + ';;;;');
    lines.push('FN:' + escapeValue(shop));
    lines.push('ORG:' + escapeValue(shop));
  }
  if (member) lines.push('TITLE:' + escapeValue(member));
  if (phone) lines.push('TEL;TYPE=WORK,VOICE:' + escapeValue(phone));

  // 备注：会员名称 ＋ 店主的社交账号（顾客照着抄就能找到店）。
  const noteParts = [];
  if (member) noteParts.push(member);
  for (const s of socials) {
    const label = String(s && s.label ? s.label : '').trim();
    const value = String(s && s.value ? s.value : '').trim();
    if (!value) continue;
    // 标签和值一样（裸网址）⇒ 只写值，不写成「网址: 网址」。
    noteParts.push(label && label !== value ? `${label}: ${value}` : value);
  }
  if (noteParts.length) lines.push('NOTE:' + escapeValue(noteParts.join(' · ')));

  // 社交账号：能定出平台的写成 X-SOCIALPROFILE（Apple 通讯录认这个字段）。
  for (const s of socials) {
    if (!s || !s.href || !s.platform) continue;
    lines.push('X-SOCIALPROFILE;TYPE=' + s.platform + ':' + escapeValue(s.href));
  }

  lines.push('END:VCARD');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

module.exports = { PLATFORM_RULES, normalizeLabel, deriveUrl, escapeValue, foldLine, build };
