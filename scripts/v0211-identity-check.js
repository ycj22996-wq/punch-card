'use strict';
// ⭐⭐ v0.21.1 专项：Pi 身份的「**服务端验证**」（安全约束第 1 条）。
//
// 跑法（在这个实例的容器里）：
//   docker exec -e SMOKE_BASE=http://127.0.0.1:8970 punchcard-v21 node /app/scripts/v0211-identity-check.js
//
// ⭐ 这个实例必须带 PUNCHCARD_PI_IDENTITY_SECRET 才跑得通（没有密钥 ⇒ 一律不信）。
// 钉的是**行为**：
//   ① 访客自己伪造 x-pi-username ⇒ **不显示**（不能信前端传值）。
//   ② 访客伪造 x-pi-identity + 错签名 ⇒ **不显示**。
//   ③ 签名正确且未过期 ⇒ **显示并预填**（这条路是通的）。
//   ④ 签名正确但已过期 ⇒ **不显示**。
//   ⑤ 完全没有 Pi 身份 ⇒ 普通填表流程一点没少。
const crypto = require('node:crypto');

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8970';
const SECRET = process.env.PUNCHCARD_PI_IDENTITY_SECRET || '';
const PIN = process.env.SMOKE_PIN || '123456';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; fails.push(name + (detail ? ' — ' + detail : '')); console.log('FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
function section(t) { console.log('\n--- ' + t + ' ---'); }

async function req(p, opts = {}) {
  const res = await fetch(BASE + p, { redirect: 'manual', ...opts });
  const text = await res.text();
  return { status: res.status, text, location: res.headers.get('location') };
}
function form(obj, headers) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(headers || {}) },
    body: new URLSearchParams(obj).toString(),
  };
}
function hmacHex(secret, text) {
  return crypto.createHmac('sha256', secret).update(String(text)).digest('hex');
}
function signedIdentity(user, ttlSeconds) {
  const payload = Buffer.from(JSON.stringify({
    u: user,
    exp: Math.floor(Date.now() / 1000) + (ttlSeconds === undefined ? 600 : ttlSeconds),
  }), 'utf8').toString('base64url');
  return { identity: payload, signature: hmacHex(SECRET, payload) };
}

(async () => {
  if (!SECRET) {
    console.error('[FAIL] 这个实例没设 PUNCHCARD_PI_IDENTITY_SECRET ⇒ 没法测验证路径');
    process.exit(2);
  }

  // 一次性设置（这个实例是全新的）。
  const setup = await req('/setup');
  if (setup.status === 200 && setup.text.includes('name="shop_name"')) {
    const s = await req('/setup', form({ shop_name: 'Corner Cafe', pin: PIN, pin2: PIN }));
    ok('新实例完成一次性设置', s.status === 302, String(s.status));
  } else {
    ok('实例已经设置过（跳过）', true);
  }

  section('① 前端传值一律不信');
  const forged1 = await req('/join', { headers: { 'x-pi-username': 'attacker.pifake' } });
  ok('⭐⭐⭐ 只发一个 x-pi-username 头 ⇒ 页面上不显示任何 Pi 账号',
    !forged1.text.includes('attacker.pifake'));
  const forged2 = await req('/join', { headers: { 'x-pi-username': 'attacker.pifake', 'x-pi-account': 'attacker.pifake2' } });
  ok('⭐⭐⭐ 换别的头名也一样不信',
    !forged2.text.includes('attacker.pifake') && !forged2.text.includes('attacker.pifake2'));

  const bad = signedIdentity('mallory.pifake');
  const forged3 = await req('/join', { headers: { 'x-pi-identity': bad.identity, 'x-pi-signature': 'dead' + 'beef'.repeat(16) } });
  ok('⭐⭐⭐ 伪造的身份断言（签名不对）⇒ 不显示',
    !forged3.text.includes('mallory.pifake'));

  section('② 服务端验过签的才显示');
  const good = signedIdentity('alice.verified');
  const okPage = await req('/join', { headers: { 'x-pi-identity': good.identity, 'x-pi-signature': good.signature } });
  ok('⭐⭐ 签名正确的断言 ⇒ 页面显示这个 Pi 账号',
    okPage.text.includes('alice.verified'),
    (okPage.text.match(/<h2>[^<]*<\/h2>/g) || []).join(' '));
  ok('⭐⭐ 签名正确的断言 ⇒ 表单里预填好了（顾客可以改）',
    /id="pi_username"[^>]*value="alice\.verified"/.test(okPage.text),
    (okPage.text.match(/<input[^>]*pi_username[^>]*>/) || [''])[0]);

  const expired = signedIdentity('bob.expired', -60);
  const expPage = await req('/join', { headers: { 'x-pi-identity': expired.identity, 'x-pi-signature': expired.signature } });
  ok('⭐⭐ 签名对但已过期 ⇒ 不显示',
    !expPage.text.includes('bob.expired'));

  section('③ 没有 Pi 身份时，普通填表流程完整可用');
  const plain = await req('/join');
  ok('⭐⭐⭐ 入会表单完整（姓名/电话/同意被联系）',
    plain.text.includes('name="display_name"') && plain.text.includes('name="phone"')
    && plain.text.includes('name="contact_consent"'));
  ok('⭐⭐⭐ 没有 Pi 身份时页面上不出现 Pi 账号卡',
    !plain.text.includes('alice.verified') && !plain.text.includes('attacker.pifake'));

  section('④ 顾客自报 Pi 用户名照旧能用（明确标成不核实）');
  const phone = '+1666' + String(Date.now()).slice(-6);
  const p1 = await req('/join', form({
    display_name: 'Self Declared', phone, contact_consent: '1', pi_username: 'self.reported',
  }));
  ok('⭐ 自报 Pi 用户名的入会提交成功', p1.status === 302, String(p1.status));
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync((process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db');
  const row = db.prepare('SELECT pi_username FROM customers WHERE phone = ?').get(phone);
  db.close();
  ok('⭐⭐ 自报的 Pi 用户名存下来了', !!row && row.pi_username === 'self.reported',
    row ? String(row.pi_username) : 'no row');

  console.log(`\n========== ${pass} PASS / ${fail} FAIL ==========`);
  if (fail) fails.forEach((f) => console.log('  - ' + f));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('崩了: ' + String(e && e.stack || e)); process.exit(2); });
