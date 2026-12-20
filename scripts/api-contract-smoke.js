'use strict';
// F15 出口② 专项验收 —— 机器可读出口的「契约」（作者 2026-11-23 定的方向）。
//
//   node /app/scripts/api-contract-smoke.js
//   （BASE / PIN 从环境变量拿，所以对哪个实例都能跑）
//
// ⭐ 为什么单独一个脚本、不并进 smoke.js：
//   ⛔ 并进去就要改验收条数，而「138 项全过」是对外口径（《对外叙事手册》§1.2）。
//   → 这一条自己跑、自己留档，条数单独记。
//
// ⚠️ 它会往库里写两个测试顾客 —— ⭐ 建议对着一次性容器跑，别污染真机那台。
//
// 这条要钉住的是（契约 v1，一行都不许漂）：
//   ① 契约名 = punchcard.factcard.v1
//   ② 卡永远只有五个键：name / visits / last_seen / usual / days_away
//   ③ 卡里没有手机号、没有邮箱、没有会员码、没有「是不是老客」
//   ④ 没勾「同意被联系」的人 —— 整个都不出现
//   ⑤ 只读：没有写回端点
//   ⑥ 不加 CORS：浏览器里的网页默认读不到
//   ⑦ 未登录 = 401 JSON（不是 HTML 跳转）

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8970';
const PIN = process.env.SMOKE_PIN || '1234';
const CONTRACT = 'punchcard.factcard.v1';
const CARD_KEYS = ['days_away', 'last_seen', 'name', 'usual', 'visits'];

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function section(title) { console.log(`\n--- ${title} ---`); }

async function req(path, opts = {}) {
  const res = await fetch(BASE + path, { redirect: 'manual', ...opts });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
}
function form(obj) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(obj).toString(),
  };
}
function pickCookie(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of raw) {
    const m = /^([^=]+)=([^;]*)/.exec(c);
    if (m && m[1] === 'pc_session') return `${m[1]}=${m[2]}`;
  }
  return null;
}
function jparse(res) {
  try { return JSON.parse(res.text); } catch (e) { return null; }
}
async function jget(path, cookie) {
  const res = await req(path, cookie ? { headers: { Cookie: cookie } } : {});
  return { res, json: jparse(res) };
}

(async () => {
  console.log(`Membership Book api-contract-smoke — ${BASE}`);

  section('1. 一次性设置 + 店员登录');
  const h = await req('/healthz');
  ok('GET /healthz 返回 200', h.status === 200);
  const hj = JSON.parse(h.text);
  if (!hj.setup) {
    const su = await req('/setup', form({ shop_name: 'Api Test', pin: PIN, pin2: PIN }));
    ok('POST /setup 跳转到 /login', su.status === 302 && /\/login$/.test(su.location || ''));
  } else {
    ok('这个实例已经设过 PIN（跳过 setup）', true);
  }
  const lg = await req('/login', form({ pin: PIN }));
  const cookie = pickCookie(lg);
  ok('PIN 正确，能拿到店员会话', lg.status === 302 && !!cookie);
  const authed = (o = {}) => ({ ...o, headers: { ...(o.headers || {}), Cookie: cookie } });

  section('2. 未登录 = 401 JSON（不是 HTML 跳转）');
  const anon = await jget('/api/v1/fact-cards');
  ok('没带会话 → 401', anon.res.status === 401, `实际=${anon.res.status}`);
  ok('没带会话 → Content-Type 是 JSON', /application\/json/.test(anon.res.headers.get('content-type') || ''));
  ok('没带会话 → body 是 JSON 且带 error', !!anon.json && anon.json.error === 'sign_in_required', `实际=${anon.res.text.slice(0, 120)}`);
  const anonSingle = await jget('/api/v1/fact-cards/1');
  ok('单张端点没带会话 → 也是 401', anonSingle.res.status === 401, `实际=${anonSingle.res.status}`);

  section('3. 契约自述');
  const c = await jget('/api/v1/contract', cookie);
  ok('GET /api/v1/contract → 200', c.res.status === 200, `实际=${c.res.status}`);
  ok('契约名是 ' + CONTRACT, !!c.json && c.json.contract === CONTRACT, `实际=${c.json && c.json.contract}`);
  ok('契约自述列出三个端点', !!c.json && Array.isArray(c.json.endpoints) && c.json.endpoints.length === 3);
  ok('契约里写明卡只有五个键', !!c.json && Array.isArray(c.json.card_keys) && c.json.card_keys.length === 5,
    `实际=${JSON.stringify(c.json && c.json.card_keys)}`);
  ok('契约里写明「只读」和「没有 CORS」',
    !!c.json && c.json.rules.some((r) => /read-only/.test(r)) && c.json.rules.some((r) => /CORS/.test(r)));

  section('4. 两个测试顾客：一个同意被联系、一个没有');
  const stamp = String(Date.now()).slice(-7);
  const phoneX = '081' + stamp + '1';   // 同意被联系
  const phoneY = '081' + stamp + '2';   // 不勾同意
  const jx = await req('/join', form({ display_name: 'Api X ' + stamp, phone: phoneX, contact_consent: '1' }));
  ok('顾客 X 入会成功', jx.status === 302 && /\/m\//.test(jx.location || ''));
  const jy = await req('/join', form({ display_name: 'Api Y ' + stamp, phone: phoneY }));
  ok('顾客 Y 入会成功（不勾同意）', jy.status === 302 && /\/m\//.test(jy.location || ''));

  // 用顾客自己那张会员页拿到短码，再从店员搜索页拿行号（走真实界面那条路）
  async function idByMemberPage(joinRes) {
    const memPath = new URL(joinRes.location, BASE).pathname;
    const page = await req(memPath);
    const code = (/class="code">([A-Z0-9]{6})</.exec(page.text) || [])[1] || '';
    if (!code) return null;
    const sr = await req('/staff?q=' + encodeURIComponent(code), authed({}));
    const m = /\/staff\/c\/(\d+)/.exec(sr.text || '');
    return m ? m[1] : null;
  }
  const idX = await idByMemberPage(jx);
  const idY = await idByMemberPage(jy);
  ok('能找到顾客 X 的行号', !!idX);
  ok('能找到顾客 Y 的行号', !!idY);

  for (const note of ['nasi goreng', 'nasi goreng']) {
    await req('/staff/visit', authed(form({ customer_id: idX, note })));
  }
  await req('/staff/visit', authed(form({ customer_id: idY, note: 'nasi goreng' })));
  ok('X 记了两笔到店', true);

  section('5. 名单：只有同意的人出现');
  const all = await jget('/api/v1/fact-cards', cookie);
  ok('GET /api/v1/fact-cards → 200', all.res.status === 200, `实际=${all.res.status}`);
  ok('Content-Type 是 JSON', /application\/json/.test(all.res.headers.get('content-type') || ''));
  ok('信封里有契约名', !!all.json && all.json.contract === CONTRACT);
  ok('信封里有 generated_at', !!all.json && typeof all.json.generated_at === 'string' && all.json.generated_at.length > 10);
  const cards = (all.json && all.json.cards) || {};
  ok('cards 是个对象（键是本地行号）', cards && typeof cards === 'object' && !Array.isArray(cards));
  ok('X 在名单里', Object.prototype.hasOwnProperty.call(cards, idX), `实际键=${Object.keys(cards).join(',')}`);
  ok('⭐ 没勾同意的 Y 整个都不出现', !Object.prototype.hasOwnProperty.call(cards, idY));
  ok('count 与 cards 里的张数一致', !!all.json && all.json.count === Object.keys(cards).length);

  section('6. 卡本身：永远只有五个键');
  const cardX = cards[idX] || {};
  const keys = Object.keys(cardX).sort();
  ok('⭐ X 的卡正好五个键', keys.length === 5, `实际=${keys.join(',')}`);
  ok('五个键名固定', JSON.stringify(keys) === JSON.stringify(CARD_KEYS), `实际=${JSON.stringify(keys)}`);
  ok('卡里没有手机号', !('phone' in cardX));
  ok('卡里没有邮箱', !('emails' in cardX) && !('email' in cardX));
  ok('卡里没有会员码', !('member_token' in cardX) && !('short_code' in cardX) && !('memberToken' in cardX));
  ok('卡里没有「是不是老客」', !('regular' in cardX));
  ok('卡里没有金额', !('amount' in cardX) && !('total' in cardX) && !('spend' in cardX));
  ok('⭐ 整个 JSON 里搜不到 X 的手机号', !all.res.text.includes(phoneX), `手机号=${phoneX}`);
  ok('⭐ 整个 JSON 里搜不到 Y 的手机号', !all.res.text.includes(phoneY), `手机号=${phoneY}`);
  ok('visits 是数字', typeof cardX.visits === 'number' && cardX.visits >= 2, `实际=${JSON.stringify(cardX.visits)}`);
  ok('days_away 是数字', typeof cardX.days_away === 'number', `实际=${JSON.stringify(cardX.days_away)}`);
  ok('usual 是常点那个词', cardX.usual === 'nasi goreng', `实际=${JSON.stringify(cardX.usual)}`);
  ok('last_seen 是时间戳字符串', typeof cardX.last_seen === 'string' && cardX.last_seen.length >= 10);

  section('7. 单张端点');
  const one = await jget('/api/v1/fact-cards/' + idX, cookie);
  ok('GET /api/v1/fact-cards/<id> → 200', one.res.status === 200, `实际=${one.res.status}`);
  ok('单张端点的卡与名单里那一张一致', !!one.json && JSON.stringify(one.json.card) === JSON.stringify(cardX));
  ok('单张端点也带契约名', !!one.json && one.json.contract === CONTRACT);
  ok('单张端点的 local_id 对得上', !!one.json && String(one.json.local_id) === String(idX));
  const none = await jget('/api/v1/fact-cards/999999999', cookie);
  ok('不存在的行号 → 404', none.res.status === 404, `实际=${none.res.status}`);
  const bad = await jget('/api/v1/fact-cards/abc', cookie);
  ok('行号不是数字 → 400', bad.res.status === 400, `实际=${bad.res.status}`);

  section('8. 只读 ＋ 不加 CORS');
  const post = await req('/api/v1/fact-cards', authed({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
  ok('POST 事实卡端点 → 404（没有写回这条路）', post.status === 404, `实际=${post.status}`);
  const cors = all.res.headers.get('access-control-allow-origin');
  ok('⭐ 没有 CORS 头（浏览器里的网页默认读不到）', !cors, `实际=${cors}`);
  ok('响应是 no-store', /no-store/.test(all.res.headers.get('cache-control') || ''));

  console.log(`\n=== api-contract-smoke: ${pass} PASS / ${fail} FAIL ===`);
  if (fail) {
    console.log('\n失败项：');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
})().catch((e) => { console.log('ERR ' + (e && e.stack || e)); process.exit(1); });
