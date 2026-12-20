'use strict';
// ⭐⭐⭐ v0.21.0 专项验收（作者 2026-11-29：「改完之后顺手盯住这三件事」）。
//
//   docker exec punchcard-dev node /app/scripts/v0210-check.js
//
// ⛔⭐ 留档说明（2026-12-15）：本脚本是 **v0.21.0 那一版**的专项留档，**不在七格验收链里**
//   （七格只跑 scripts/smoke.js ＋ scripts/fav-smoke.js）。
//   v0.28.0 起，经网关时站内链接从「相对路径」改成了「前缀绝对路径」
//   （/apps/<slug>/xxx）—— 起因是公网门面网址**不带末尾斜杠** ⇒ 相对链接会 404（实测）。
//   ⇒ 下面那几条「链接是相对的」断言反映的是**旧行为**，当前行为由
//      scripts/smoke.js 的**第 64 节**守住（新旧两种都有断言，版本闸区分）。
// 盯的就是那三件事，外加两条边界：
//   ① 普通扫码填表入会（免登录，不卡登录墙）
//   ② 带 Pi 账号显示并补填资料入会
//   ③ 输错 PIN 多次触发锁定（而且**PIN 对上了照样进**）
//   ④ 公网入口只放行顾客侧；店员后台/设置/导出/API 一律关掉
//   ⑤ 本地/离线模式**一个字节都没变**（这是最容易误伤的地方）
//
// ⭐ 跑完记得重启容器：`docker restart punchcard-dev`
//    （③ 会把失败计数打到上限，留在那儿会让后面手动试登录一直吃 429）
const path = require('node:path');

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8970';
const PIN = process.env.SMOKE_PIN || '123456';
const DATA_DIR = process.env.PUNCHCARD_DATA_DIR || '/data';

// ⭐ 模拟「经网关进来的请求」：网关会加这三个头，并把 host 改写成内网地址。
const GW = {
  'x-forwarded-host': 'shop.example.test',
  'x-forwarded-proto': 'https',
  host: '172.18.0.5:8970',
};

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function section(t) { console.log(`\n--- ${t} ---`); }

async function req(p, opts = {}) {
  const res = await fetch(BASE + p, { redirect: 'manual', ...opts });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
}
function form(obj, extraHeaders) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(extraHeaders || {}) },
    body: new URLSearchParams(obj).toString(),
  };
}
function pickCookie(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const hit = raw.map((c) => c.split(';')[0]).find((c) => c.startsWith('pc_session='));
  return hit ? hit.split('=')[1] : '';
}
/** 把浏览器会做的「相对地址解析」算一遍（RFC 3986：基准＝请求 URL 的路径）。 */
function resolveRelative(basePath, ref) {
  const baseSegs = String(basePath).split('/').filter(Boolean);
  const dir = baseSegs.slice(0, Math.max(0, baseSegs.length - 1));   // 基准目录
  const segs = dir.slice();
  for (const s of String(ref).split('?')[0].split('/').filter(Boolean)) {
    if (s === '.') continue;
    if (s === '..') { segs.pop(); continue; }
    segs.push(s);
  }
  return '/' + segs.join('/');
}
/** 页面里所有站内链接（相对或绝对）—— 用来检查「有没有漏网的绝对路径」。 */
function internalLinks(html) {
  const out = [];
  const re = /\b(?:href|action|src)\s*=\s*"([^"]*)"/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const v = m[1];
    if (!v || v.startsWith('#') || v.startsWith('http') || v.startsWith('mailto:')
      || v.startsWith('tel:') || v.startsWith('data:') || v.startsWith('//')) continue;
    out.push(v);
  }
  return out;
}

(async () => {
  /* ============ ① 普通扫码填表入会（免登录，不卡登录墙） ============ */
  section('① 普通扫码填表入会（经网关，零登录）');
  const joinGW = await req('/join', { headers: GW });
  ok('入会页免登录直接打开（200）', joinGW.status === 200, String(joinGW.status));
  ok('入会页有填表表单', joinGW.text.includes('name="display_name"') && joinGW.text.includes('name="phone"'));
  ok('入会页有"同意被联系"的勾', joinGW.text.includes('name="contact_consent"'));
  const gwLinks = internalLinks(joinGW.text);
  const absoluteLeft = gwLinks.filter((v) => v.startsWith('/'));
  ok('⭐ 入会页里没有漏网的站内绝对路径（网关模式下全部相对）',
    absoluteLeft.length === 0, absoluteLeft.join(' | '));
  ok('⭐ 表单目标是相对路径（网关剥前缀后照样能提交）',
    /action="join"/.test(joinGW.text), (joinGW.text.match(/action="[^"]*"/g) || []).join(' '));

  const phone = '+1555' + String(Date.now()).slice(-6);
  const joinPost = await req('/join', form({ display_name: 'GW Joiner', phone, contact_consent: '1' }, GW));
  ok('⭐ 免登录提交入会成功（302 去会员页）', joinPost.status === 302, String(joinPost.status));
  const loc = joinPost.location || '';
  ok('⭐ 跳转地址是相对路径', loc && !loc.startsWith('/') && !loc.startsWith('http'), loc);
  const resolved = resolveRelative('/apps/csh99cmbs-punchcard/join', loc);
  ok('⭐ 相对地址在公网前缀下解析到正确的会员页',
    /^\/apps\/csh99cmbs-punchcard\/m\/[A-Za-z0-9_-]+$/.test(resolved), resolved);
  const tokM = /(?:^|\/)m\/([A-Za-z0-9_-]+)/.exec(loc);
  const createdToken = tokM ? tokM[1] : '';
  const memberGW = await req(resolved.replace('/apps/csh99cmbs-punchcard', ''), { headers: GW });
  ok('会员页在网关模式下打得开（200）', memberGW.status === 200, String(memberGW.status));
  ok('⭐ 会员页上的站内链接也都是相对的',
    internalLinks(memberGW.text).filter((v) => v.startsWith('/')).length === 0,
    internalLinks(memberGW.text).filter((v) => v.startsWith('/')).join(' | '));
  // ⭐⭐ 深页面（/m/<token>）的相对链接也必须解析回前缀底下 —— 这一条最容易错。
  const memberLinks = internalLinks(memberGW.text);
  const resolvedLinks = memberLinks.map((v) => resolveRelative(resolved, v));
  const offPrefix = resolvedLinks.filter((v) => !v.startsWith('/apps/csh99cmbs-punchcard/'));
  ok('⭐⭐ 会员页上每个站内链接解析后都还在公网前缀底下',
    offPrefix.length === 0, offPrefix.join(' | '));

  /* ============ ② 带 Pi 账号显示并补填资料入会 ============ */
  section('② Pi 身份：只认服务端验证过的');
  // ⭐ v0.21.1 起：**前端自己传的头一律不信**（网关原样转发客户端的头 ⇒ 客户端能伪造）。
  const joinPi = await req('/join', { headers: { ...GW, 'x-pi-username': 'alice.pitest' } });
  ok('⭐⭐⭐ 伪造的 x-pi-username 头 ⇒ 页面上**不显示**任何 Pi 账号',
    !joinPi.text.includes('alice.pitest'));
  ok('⭐⭐⭐ 伪造的头也不会被预填进表单',
    !/id="pi_username"[^>]*value="alice\.pitest"/.test(joinPi.text));
  ok('⭐ 顾客**自己填** Pi 用户名的入口照旧在（选填，在折叠里）',
    joinGW.text.includes('name="pi_username"'));
  ok('⭐⭐ 没带 Pi 账号时，普通填表流程一点没少',
    joinGW.text.includes('name="display_name"') && joinGW.text.includes('name="phone"')
    && joinGW.text.includes('name="contact_consent"'));
  ok('⭐⭐ 没带 Pi 账号时，页面上不出现 Pi 账号卡',
    !joinGW.text.includes('alice.pitest'));
  // ⭐ 验签通过那条路在 scripts/v0211-identity-check.js 里单独测（要带密钥的实例）。

  const phone2 = '+1556' + String(Date.now()).slice(-6);
  const joinPost2 = await req('/join', form({
    display_name: 'Pi Joiner', phone: phone2, contact_consent: '1', pi_username: 'bob.pitest',
  }, GW));
  ok('⭐ 带 Pi 账号的入会提交成功', joinPost2.status === 302, String(joinPost2.status));
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(DATA_DIR + '/punchcard.db');
  const row = db.prepare('SELECT pi_username FROM customers WHERE phone = ?').get(phone2);
  db.close();
  ok('⭐⭐ 顾客自报的 Pi 用户名存下来了', !!row && row.pi_username === 'bob.pitest',
    row ? String(row.pi_username) : 'no row');

  /* ============ ④ 公网入口的边界 ============ */
  section('④ 公网入口只放行顾客侧');
  for (const p of ['/staff', '/login', '/setup', '/healthz', '/api/v1/contract', '/card.vcf.404']) {
    const r = await req(p, { headers: GW });
    ok(`⭐ 公网上 ${p} 拿不到（404）`, r.status === 404, String(r.status));
  }
  for (const p of ['/', '/join', '/privacy']) {
    const r = await req(p, { headers: GW });
    ok(`公网上的顾客页 ${p} 照常打开（200）`, r.status === 200, String(r.status));
  }
  const homeGW = await req('/', { headers: GW });
  ok('⭐ 公网首页上不摆店员入口（点了必然 404，不给顾客死路）',
    !/href="[^"]*login"/.test(homeGW.text), (homeGW.text.match(/href="[^"]*login"/g) || []).join(' '));
  const homeLocal = await req('/');
  ok('⭐⭐ 本机/局域网那条路上店员入口照旧在（店主进自己后台的路没断）',
    /href="\/login"/.test(homeLocal.text));
  const staffLocal = await req('/staff');
  ok('⭐⭐ 本机/局域网那条路完全不受影响（店员页照旧能到）',
    staffLocal.status === 302 || staffLocal.status === 200, String(staffLocal.status));

  /* ============ ⑤ 本地模式一个字节都没变 ============ */
  section('⑤ 本地/离线模式零影响');
  const joinLocal = await req('/join');
  ok('⭐ 本地模式下站内链接仍然是原来的绝对路径',
    joinLocal.text.includes('href="/privacy"'), '（相对路径化只对经网关的请求生效）');
  ok('⭐ 本地模式下没有多出 Pi 身份那张卡',
    !joinLocal.text.includes('alice.pitest'));
  ok('⭐ 本地模式下 Pi 用户名输入框仍然在（选填）',
    joinLocal.text.includes('name="pi_username"'));

  /* ============ ③ 输错 PIN 多次触发锁定（持久化 / 组合计数 / 恢复） ============ */
  section('③ 输错 PIN 多次触发锁定');
  const { DatabaseSync: DS3 } = require('node:sqlite');
  const readLock = () => {
    const d = new DS3(DATA_DIR + '/punchcard.db');
    let raw = '';
    try { raw = String(d.prepare("SELECT value FROM settings WHERE key = 'pinlock'").get()?.value || ''); } catch (e) {}
    d.close();
    try { const s = JSON.parse(raw); return Array.isArray(s.f) ? s.f.length : 0; } catch (e) { return 0; }
  };

  // ① 先用正确 PIN 登录一次 ⇒ 失败记录清零（这也是店主自己的恢复通道）。
  const warm = await req('/login', form({ pin: PIN }));
  ok('⭐ 先用正确 PIN 登录一次（顺带把失败记录复位）', warm.status === 302, String(warm.status));
  ok('⭐ 登录成功后失败记录已清空（恢复机制生效）', readLock() === 0, String(readLock()));

  // ② 连着猜（**同一个 cookie** ⇒ 服务端签发的会话标识一直是同一个）⇒ 标识上限先到。
  let jar = '';
  let last = null;
  for (let i = 1; i <= 15; i++) {
    last = await req('/login', form({ pin: '000000' }, jar ? { cookie: jar } : {}));
    const sc = last.headers.getSetCookie ? last.headers.getSetCookie() : [];
    const hit = sc.map((c) => c.split(';')[0]).find((c) => c.startsWith('pc_try='));
    if (hit) jar = hit;
    if (last.status === 429) break;
  }
  ok('⭐⭐ 连续输错 PIN 会触发锁定（429）', last.status === 429, String(last.status));
  ok('⭐⭐ 失败计数是**服务端持久化**的（写进库里了，不是只在内存里）',
    readLock() > 0, 'settings.pinlock 条数=' + readLock());

  // ③ ⭐ 换 cookie 也不能无限试：每次都换一个新 cookie ⇒ 靠**来源上限 + 总闸**兜住。
  let allowed = 0;
  let blockedAt = 0;
  for (let i = 1; i <= 15; i++) {
    const r = await req('/login', form({ pin: '000000' }));   // 故意不带 cookie
    if (r.status === 429) { blockedAt = i; break; }
    if (r.status === 401) allowed++;
  }
  ok('⭐⭐⭐ 换 cookie 换身份也不能无限试（有上限挡住了）', blockedAt > 0, `第 ${blockedAt} 次被挡`);
  ok('⭐⭐⭐ 换 cookie 能多试的次数很少（≤ 12）', allowed <= 12, `多试了 ${allowed} 次`);

  // ④ ⭐ 恢复：PIN 对上了照样放行（别把店主锁在门外），而且登录成功就把计数清掉。
  const right = await req('/login', form({ pin: PIN }));
  ok('⭐⭐⭐ 锁定期间 PIN 对上了照样放行（别把店主锁在门外）',
    right.status === 302 && /staff/.test(right.location || ''), `${right.status} ${right.location || ''}`);
  ok('⭐⭐⭐ 登录成功后失败记录复位（店主一次登录就解开）', readLock() === 0, String(readLock()));
  const staffAfter = await req('/staff', { headers: { cookie: 'pc_session=' + pickCookie(right) } });
  ok('⭐⭐⭐⭐ 本地店员后台照常进得去（没被一起锁死）',
    staffAfter.status === 200 || staffAfter.status === 302, String(staffAfter.status));

  const fs = require('node:fs');
  const auditFile = DATA_DIR + '/logs/pin-audit.log';
  let audit = '';
  try { audit = fs.readFileSync(auditFile, 'utf8'); } catch (e) { audit = ''; }
  ok('⭐⭐ 失败计数写进了审计日志（店主能回答"有没有人在打我后台"）',
    audit.includes('id=') && audit.split('\n').filter(Boolean).length > 0,
    audit.split('\n').filter(Boolean).slice(-1)[0] || '(no file)');
  ok('⭐⭐ 审计日志里带上了请求来源与整条 XFF 链（可用来定真实客户端 IP）',
    /src=/.test(audit) && /xff=/.test(audit));

  /* ============ ⑥ Pi 点对点：只在记账层留一个标识 ============ */
  section('⑥ Pi 点对点互付（只在记账层留标识，不碰钱）');
  const login = await req('/login', form({ pin: PIN }));
  const sess = pickCookie(login);
  ok('店员能登录（拿到 session）', !!sess, String(login.status));
  const auth = { cookie: 'pc_session=' + sess };
  const db2 = new DatabaseSync(DATA_DIR + '/punchcard.db');
  const crow = db2.prepare('SELECT id FROM customers WHERE phone = ?').get(phone);
  db2.close();
  ok('刚才那位顾客在库里', !!crow);
  const visitPost = await req('/staff/visit', form({
    customer_id: String(crow.id), note: 'latte', pi_p2p: '1',
  }, auth));
  ok('⭐ 店员能记一次到店并勾上 Pi 互付', visitPost.status === 302, String(visitPost.status));
  const prof = await req('/staff/c/' + crow.id, { headers: auth });
  ok('⭐⭐ 档案页上这次到店带着 Pi 互付的标识', prof.text.includes('[Pi P2P]'));
  ok('⭐⭐ 店员自己写的备注还在', prof.text.includes('latte'));
  ok('⭐⭐⭐ Pi 互付只多了一个勾，没有多出任何金额/价格输入框',
    !/name="(amount|price|total|fee|usd|pi_amount)"/i.test(prof.text));
  const memberAgain = await req('/m/' + createdToken, { headers: GW });
  ok('⭐⭐⭐ 顾客那一页看不到这个标识（它是店里的记账备注）',
    memberAgain.status === 200 && !memberAgain.text.includes('[Pi P2P]'), String(memberAgain.status));
  const csv = await req('/staff/export.csv', { headers: auth });
  ok('⭐⭐ Pi 互付这个标识不进 CSV 导出（导出是给外部用的，五键冻结）',
    !csv.text.includes('[Pi P2P]'));

  console.log(`\n========== ${pass} PASS / ${fail} FAIL ==========`);
  if (fail) { console.log('失败的：'); failures.forEach((f) => console.log('  - ' + f)); }
  console.log('提醒：失败计数是**持久化**的（重启不清零）⇒ 跑完请用正确 PIN 登录一次复位（脚本已经做了）。');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('v0210-check 崩了: ' + String(e && e.stack || e)); process.exit(2); });
