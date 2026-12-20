'use strict';
// demo-seed-back.js —— 把一台实例摆成「店主端问候落在 back 状态」的演示态。
//
// 跑在容器里：
//   docker cp demo-seed-back.js <容器>:/tmp/demo-seed-back.js
//   docker exec -e DEMO_BASE=http://127.0.0.1:8970 -e DEMO_PIN=1234 <容器> node /tmp/demo-seed-back.js
//
// ⭐ 它是**幂等**的：每次跑都先删掉自己上次建的演示顾客，再重建。
//   所以「录制当天早上跑一次」就是全部步骤 —— 因为 back 状态取决于"昨天"，
//   隔天再跑，昨天就变了，状态会掉到 quiet/normal。
//
// 它做的七件事：
//   1) 可选清库（DEMO_RESET=1）：把整库清成空店，再重新 setup（店名 + PIN）
//   2) 删掉自己上次建的演示顾客（只删自己的，不碰别的）
//   3) 设置：店名、召回阈值 30 天
//   4) 用真实接口建 7 位顾客、记 17 次到店
//   5) 用 SQL 把到店日期挪到该在的位置（昨天 / 14 / 21 / 30 / 38 / 40 / 47 / 52 天前）
//   6) 给一位顾客记「已联系」的召回，给两位顾客记 Pi 用户名（一位在事实卡上，一位在召回名单上）
//   7) 自检：问候必须落在 back 状态（英文原文含 "regulars came back yesterday"），
//      不落在就不算成功 —— 宁可报错，也不要拿着坏数据去录。
//
// 最后一行打印 SEED_RESULT {json} —— 宿主脚本读这一行拿结果。

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const BASE = process.env.DEMO_BASE || 'http://127.0.0.1:8970';
const PIN = process.env.DEMO_PIN || '1234';
// ⭐ 2026-11-20：店名改「会员册 / Membership Book」（作者拍板）。
//   为什么不是真店名：视频是公开参赛材料，会露出真实小店；用中性名最安全。
//   为什么不是文具店：作者 2026-11-20 明确「不是文具店，还是餐饮行业的小店」—— 演示数据保持餐饮口径。
const SHOP = process.env.DEMO_SHOP || 'Membership Book';
const DATA_DIR = process.env.PUNCHCARD_DATA_DIR || '/data';
const DB_PATH = path.join(DATA_DIR, 'punchcard.db');
const MANIFEST = path.join(DATA_DIR, 'demo-seed-manifest.json');
const RESET = String(process.env.DEMO_RESET || '') === '1';
const THRESHOLD = Number(process.env.DEMO_THRESHOLD || 30);
const TARGET = process.env.DEMO_TARGET_CONTAINER || '(未声明)';
// ⭐ 只允许在"演示实例"上清库。真机（Pi Desktop 装的那台）误清是不可逆的。
const WIPE_ALLOWLIST = ['punchcard-verify-punchcard-1'];

let step = 0;
const say = (m) => console.log(m);
const head = (m) => { step += 1; console.log('\n' + '='.repeat(72) + `\n 步骤 ${step}｜${m}\n` + '='.repeat(72)); };
const fail = (m) => { console.error('\n❌ ' + m); console.log('SEED_RESULT ' + JSON.stringify({ ok: false, error: String(m) })); process.exit(1); };

async function req(p, opts = {}) {
  const res = await fetch(BASE + p, { redirect: 'manual', ...opts });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
}
function form(obj) {
  return { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(obj).toString() };
}
function pickCookie(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of raw) {
    const m = /^([^=]+)=([^;]*)/.exec(c);
    if (m && m[1] === 'pc_session') return `${m[1]}=${m[2]}`;
  }
  return null;
}
const daysAgoIso = (n) => new Date(Date.now() - n * 86400000).toISOString();

// 把"这次建的演示顾客 id"记进 settings —— 下次跑的时候靠它先删掉再重建。
function db3SetDemoIds(csv) {
  try {
    const d = new DatabaseSync(DB_PATH);
    d.exec('PRAGMA busy_timeout = 5000');
    d.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run('demo_seed_customer_ids', csv, new Date().toISOString());
    d.close();
  } catch (e) { /* 记不上也不影响，manifest 里还有一份 */ }
}

// ───────────────────────────────────────────────────────────── 演示数据设计
//
// 状态判定（app/lib/greeting.js 的 pickState）：
//   first  = 一个顾客都没有
//   away   = 距上次打开店员页 ≥ 3 天      ← 优先级最高，会盖掉 back
//   quiet  = 昨天一条都没记
//   back   = 昨天有人来，且其中有人累计到过店 ≥ 2 次
//   normal = 昨天有人来，但全是第一次来的
//
// 所以要 back，必须同时满足：
//   ① 顾客总数 > 0                      ② last_seen_at 在 3 天内
//   ③ 昨天有顾客到店                    ④ 昨天来的那批里有人累计 ≥ 2 次
//
// 另外为了拍出完整的样子，还要：
//   ⑤ 召回名单非空（≥ 阈值 30 天没来）  → 才有第二句 "Some of your regulars are still on the list."
//   ⑥ 至少一位顾客有「常点」            → 才有 "Usually orders — cheeseburger"
//   ⑦ 一位「已联系」、一位「没同意被联系」→ 名单上两种状态都出现
const PLAN = [
  // name,              phone,       consent, [到店: 几天前, 备注]
  // ⭐ 2026-11-20：作者定「西方的餐饮小店，餐品也是西式」⇒ 餐品全换西式。
  //   顾客名字本来就是西语系，不动。
  { name: 'Sam Whitfield', phone: '1990001001', consent: 1, visits: [[12, 'cheeseburger'], [9, 'cheeseburger'], [5, 'pasta'], [2, 'cheeseburger'], [1, 'cheeseburger']] },
  { name: 'Maria Gomez',    phone: '1990001002', consent: 1, visits: [[7, 'sandwich'], [3, 'sandwich'], [1, 'sandwich']] },
  { name: 'Tom Baker',      phone: '1990001003', consent: 0, visits: [[5, 'coffee'], [1, 'tea']] },
  { name: 'Aisha Khan',     phone: '1990001004', consent: 1, visits: [[47, 'pasta'], [40, 'fish and chips'], [30, 'fish and chips']] },
  { name: 'Kenji Sato',     phone: '1990001005', consent: 1, visits: [[52, 'pie']] },
  { name: 'Priya Nair',     phone: '1990001006', consent: 0, visits: [[38, 'salad']] },
  { name: 'Lena Ortiz',     phone: '1990001007', consent: 1, visits: [[35, 'latte'], [21, 'latte']] },
];
// 昨天到店的：Sam / Maria / Tom ⇒ customers=3，三个人累计都 ≥2 次 ⇒ back=3
// ⇒ 问候那句会是 "3 regulars came back yesterday."
const CONTACTED_NAME = 'Kenji Sato';   // 名单上显示「已联系」
const PI_NAME = 'Sam Whitfield';      // 这位带 Pi 用户名（Pi 层开着的实例才有）
// ⭐ 2026-11-20：S5 要拍「召回名单里那一行 Pi 用户名」⇒ 名单上得真有一位带 Pi 用户名的顾客。
//   Sam 昨天来过，不在名单（阈值 30 天）⇒ 另给名单上的 Aisha 一个。
const PI_RECALL_NAME = 'Aisha Khan';
const PI_RECALL_USER = 'aisha.khan';

(async () => {
  console.log('Membership Book — 演示数据（back 状态）');
  console.log('目标：' + BASE + '　容器：' + TARGET + '　店名：' + SHOP);

  /* ───────────────────────────────── 0. 环境自检 */
  head('环境自检');
  const hj0 = await req('/healthz');
  if (hj0.status !== 200) fail('健康检查不通：' + hj0.status);
  const h0 = JSON.parse(hj0.text);
  say('  schema v' + h0.schema + '　界面语言 ' + h0.locale + '　Pi 层 ' + (h0.pi_enabled ? '开着' : '关着'));
  say('  机器上的 Pi 账号：' + (h0.pi_store_bound ? '有' : '没有（这台不是 Pi 节点）'));
  say('  现在库里：顾客 ' + h0.customers + ' 位、到店 ' + h0.visits + ' 次');
  if (RESET) {
    if (!WIPE_ALLOWLIST.includes(TARGET) && process.env.DEMO_FORCE !== '1') {
      fail('DEMO_RESET=1 只能用在演示实例上。当前容器「' + TARGET + '」不在白名单里。要强行清就加 DEMO_FORCE=1。');
    }
    say('  ⚠️ 本轮会清空整库（' + TARGET + '）');
  }

  /* ───────────────────────────────── 1. 清库 + setup（可选） */
  if (RESET) {
    head('清空整库 → 重新 setup');
    let db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA foreign_keys = ON');
    const before = Number(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM recalls').run();
      db.prepare('DELETE FROM visits').run();
      db.prepare('DELETE FROM customers').run();
      db.prepare('DELETE FROM sessions').run();
      for (const k of ['store_name', 'pin_hash', 'setup_at', 'welcome_message', 'shop_intro', 'recall_days', 'locale']) {
        db.prepare('DELETE FROM settings WHERE key = ?').run(k);
      }
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (e2) { /* ignore */ }
      fail('清库失败，已回滚：' + (e && e.message));
    }
    try { db.exec('VACUUM'); } catch (e) { /* ignore */ }
    db.close();
    say('  清掉了 ' + before + ' 位顾客（settings 只复位店主自己填过的那几项，schema_version 留着）');

    const su = await req('/setup', form({ shop_name: SHOP, pin: PIN, pin2: PIN }));
    if (su.status !== 302) fail('setup 失败（返回 ' + su.status + '）—— 店名或 PIN 不被接受');
    say('  已 setup：店名「' + SHOP + '」，PIN ' + PIN);
  }

  /* ───────────────────────────────── 2. 登录 */
  head('店员登录');
  const lg = await req('/login', form({ pin: PIN }));
  if (lg.status !== 302) fail('PIN 不对？登录返回 ' + lg.status);
  const cookie = pickCookie(lg);
  if (!cookie) fail('没拿到会话 cookie');
  const auth = { headers: { Cookie: cookie } };
  const authed = (o = {}) => ({ ...o, headers: { ...(o.headers || {}), Cookie: cookie } });
  say('  已登录。');

  /* ───────────────────────────────── 3. 删掉自己上次建的演示数据 */
  head('清掉上次建的演示顾客（只删自己的）');
  let db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  let prevIds = [];
  try {
    const raw = db.prepare("SELECT value FROM settings WHERE key = 'demo_seed_customer_ids'").get();
    if (raw && raw.value) prevIds = String(raw.value).split(',').filter(Boolean).map(Number).filter(Boolean);
  } catch (e) { /* settings 表没有这行 */ }
  // 清单文件也在（settings 被清过的时候只剩它）
  try {
    if (fs.existsSync(MANIFEST)) {
      const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
      const ids2 = (m.demo_customer_ids || []).map(Number).filter(Boolean);
      for (const i of ids2) if (!prevIds.includes(i)) prevIds.push(i);
    }
  } catch (e) { /* 清单坏了就当没有 */ }
  let removed = 0;
  if (prevIds.length) {
    const ph = prevIds.map(() => '?').join(',');
    db.prepare('DELETE FROM recalls WHERE customer_id IN (' + ph + ')').run(...prevIds);
    db.prepare('DELETE FROM visits WHERE customer_id IN (' + ph + ')').run(...prevIds);
    db.prepare('DELETE FROM customers WHERE id IN (' + ph + ')').run(...prevIds);
    removed = prevIds.length;
  }
  db.prepare("DELETE FROM settings WHERE key = 'demo_seed_customer_ids'").run();
  db.close();
  say('  删掉 ' + removed + ' 位上次的演示顾客（别的顾客一个没碰）');

  /* ───────────────────────────────── 4. 设置 */
  head('设置：店名 / 召回阈值');
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000');
  // ⭐ 先把原值记下来 —— 恢复脚本靠它把设置放回去。
  const readSetting = (k) => {
    try { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k); return r ? r.value : null; } catch (e) { return null; }
  };
  const ORIGINAL = { store_name: readSetting('store_name'), recall_days: readSetting('recall_days'), welcome_message: readSetting('welcome_message'), shop_intro: readSetting('shop_intro'), join_url: readSetting('join_url') };
  const setSetting = (k, v) => {
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(k, String(v), new Date().toISOString());
  };
  setSetting('store_name', SHOP);
  setSetting('recall_days', String(THRESHOLD));
  // ⭐ 2026-11-20：顾客扫码入口的「本店地址」——录制时顾客手机要能真的扫进来，
  //   所以必须是这台机器的局域网地址（不是 127.0.0.1）。可用 DEMO_JOIN_URL 覆盖。
  const JOIN_URL = process.env.DEMO_JOIN_URL || 'http://192.168.3.17:8972';
  setSetting('join_url', JOIN_URL);
  const envShop = String(process.env.PUNCHCARD_STORE_NAME || '').trim();
  if (envShop && envShop !== SHOP) {
    say('  ⚠️ 这个实例的店名来自环境变量 PUNCHCARD_STORE_NAME=「' + envShop + '」');
    say('     ⚠️ 环境变量优先于设置表 —— 画面上会显示「' + envShop + '」，不是「' + SHOP + '」。');
    say('     想要「' + SHOP + '」就得起实例时带上 PUNCHCARD_STORE_NAME。');
  }
  db.close();
  say('  店名设置 = ' + SHOP + '　召回阈值 = ' + THRESHOLD + ' 天　顾客扫码地址 = ' + JOIN_URL);

  /* ───────────────────────────────── 5. 建顾客 + 记到店（走真实接口） */
  head('建顾客、记到店（走真实接口，数据形态和产品自己产生的一模一样）');
  const ids = {};
  for (const p of PLAN) {
    const jn = await req('/join', form({ display_name: p.name, phone: p.phone, contact_consent: String(p.consent) }));
    if (jn.status !== 302) fail('入会失败（' + p.name + '）：' + jn.status);
    const found = await req('/staff?q=' + encodeURIComponent(p.phone), auth);
    const idM = /\/staff\/c\/(\d+)/.exec(found.text);
    if (!idM) fail('搜不到 ' + p.name + ' —— 短码/手机号那一路没走通');
    ids[p.name] = Number(idM[1]);
    for (const [, note] of p.visits) {
      const v = await req('/staff/visit', authed(form({ customer_id: String(ids[p.name]), note })));
      if (v.status !== 302) fail('记到店失败（' + p.name + '）：' + v.status);
    }
    say('  ' + p.name.padEnd(16) + ' id=' + String(ids[p.name]).padEnd(4) + ' 到店 ' + p.visits.length + ' 次' + (p.consent ? '' : '　（没同意被联系）'));
  }

  /* ───────────────────────────────── 6. 把日期挪到该在的位置 */
  head('把到店日期挪到该在的位置（app 里没有"改日期"这个按钮，这只是把演示的钟拨回去）');
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000');
  let moved = 0;
  for (const p of PLAN) {
    const rows = db.prepare('SELECT id FROM visits WHERE customer_id = ? ORDER BY id ASC').all(ids[p.name]);
    if (rows.length !== p.visits.length) fail(p.name + ' 的到店条数对不上（' + rows.length + ' vs ' + p.visits.length + '）');
    p.visits.forEach((v, i) => {
      const at = daysAgoIso(v[0]);
      db.prepare('UPDATE visits SET visited_at = ?, created_at = ?, created_by = ? WHERE id = ?').run(at, at, 'demo-seed', rows[i].id);
      moved += 1;
    });
  }
  db.close();
  say('  挪了 ' + moved + ' 次到店的日期');

  /* ───────────────────────────────── 7. 名单上的两种状态 */
  head('名单状态：一位「已联系」，一位「没同意被联系」');
  const rl0 = await req('/staff/recall', auth);
  const msgM0 = /<textarea readonly[^>]*>([\s\S]*?)<\/textarea>/.exec(rl0.text);
  const readyText = msgM0 ? msgM0[1].trim() : '';
  if (!readyText) fail('召回名单上没生成现成的话 —— 这一条不是 AI 写的，是本地模板，生成不出来说明出问题了');
  const cidK = ids[CONTACTED_NAME];
  const mc = await req('/staff/recall/contact', authed(form({ customer_id: String(cidK), message: readyText })));
  if (mc.status !== 302) fail('标记已联系失败：' + mc.status);
  say('  ' + CONTACTED_NAME + ' 记成「已联系」');
  say('  ⭐ 话术是本地模板生成的，不依赖 AI：' + readyText.replace(/\s+/g, ' ').slice(0, 70) + '…');

  /* ───────────────────────────────── 8. Pi 用户名 */
  head('Pi 层');
  if (h0.pi_enabled) {
    const pr = await req('/staff/pi', authed(form({ customer_id: String(ids[PI_NAME]), pi_username: 'sam.whitfield' })));
    say(pr.status === 302 ? '  给 ' + PI_NAME + ' 记了一个 Pi 用户名（画面上会出现在事实卡里）' : '  ⚠️ 写 Pi 用户名返回 ' + pr.status + '（这一镜就拍不了）');
    // ⭐ 名单上那一位（否则召回名单里不会出现那一行，S5 拍不到）
    const pr2 = await req('/staff/pi', authed(form({ customer_id: String(ids[PI_RECALL_NAME]), pi_username: PI_RECALL_USER })));
    say(pr2.status === 302 ? '  给 ' + PI_RECALL_NAME + ' 也记了一个 Pi 用户名（她在召回名单上）' : '  ⚠️ 写 Pi 用户名返回 ' + pr2.status + '（S5 名单那一行拍不到）');
  } else {
    say('  Pi 层是关的 —— 这一镜拍不到「Pi 用户名」，但 S5 那句照讲（Pi 在哪、不在哪）。');
  }

  /* ───────────────────────────────── 9. last_seen_at（别让 away 盖掉 back） */
  head('把「上次打开店员页」设成现在');
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run('last_seen_at', new Date().toISOString(), new Date().toISOString());
  db.close();
  say('  设好了。away（≥3 天没打开）优先级最高，不设这条就可能拍成 away。');

  /* ───────────────────────────────── 10. 自检 */
  head('自检：状态不对就不算成功');
  const staff = await req('/staff', auth);
  const greetM = /<div class="card greet">([\s\S]*?)<\/div>/.exec(staff.text);
  const greetText = greetM ? greetM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (!greetText) fail('店主端首页没找到问候块');
  say('  问候原文：' + greetText);

  const checks = [];
  const ck = (name, ok, extra) => { checks.push({ name, ok: !!ok, extra: extra || '' }); if (!ok) say('  ✗ ' + name + (extra ? '　' + extra : '')); };
  // ① back 的三条英文文案都含这一段 —— 这就是 back 的指纹
  ck('问候落在 back 状态', /regulars came back yesterday/i.test(greetText), greetText);
  // ② 昨天的三个数
  const yq = db2stat();
  function db2stat() {
    const d2 = new DatabaseSync(DB_PATH);
    d2.exec('PRAGMA busy_timeout = 5000');
    const from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - 1);
    const to = new Date(); to.setHours(0, 0, 0, 0);
    const r = d2.prepare('SELECT COUNT(DISTINCT customer_id) AS n FROM visits WHERE visited_at >= ? AND visited_at < ?').get(from.toISOString(), to.toISOString());
    const b = d2.prepare('SELECT COUNT(DISTINCT v.customer_id) AS n FROM visits v WHERE v.visited_at >= ? AND v.visited_at < ? AND (SELECT COUNT(*) FROM visits x WHERE x.customer_id = v.customer_id) >= 2').get(from.toISOString(), to.toISOString());
    const total = d2.prepare('SELECT COUNT(*) AS n FROM customers').get().n;
    d2.close();
    return { yesterdayCustomers: Number(r.n), back: Number(b.n), total: Number(total) };
  }
  ck('昨天有顾客到店', yq.yesterdayCustomers >= 1, 'yesterdayCustomers=' + yq.yesterdayCustomers);
  ck('其中有人累计到过店 ≥2 次', yq.back >= 1, 'back=' + yq.back);
  ck('顾客总数 > 0', yq.total > 0, 'customers=' + yq.total);
  ck('问候第二句在（名单上有人等）', /still on the list/i.test(greetText), '');

  const rl = await req('/staff/recall', auth);
  ck('召回名单上有 Aisha Khan', rl.text.includes('Aisha Khan'));
  ck('召回名单上有 Kenji Sato', rl.text.includes('Kenji Sato'));
  ck('召回名单上有 Priya Nair', rl.text.includes('Priya Nair'));
  ck('名单上有「已联系」标记', /Contacted/i.test(rl.text));
  ck('名单上有「没同意被联系」的提示', /Has not agreed to be contacted/i.test(rl.text));
  // ⭐ 2026-11-20：S5 要拍的那一行。Pi 层关着就没有这一行，不算失败。
  if (h0.pi_enabled) {
    ck('名单上有「在 Pi 里找他」那一行（S5 要拍）',
      /Find on Pi/i.test(rl.text) && rl.text.includes(PI_RECALL_USER));
  }

  const fc = await req('/staff/c/' + ids['Sam Whitfield'], auth);
  ck('Sam 的事实卡上有「Usually orders」', /Usually orders/i.test(fc.text));
  ck('Sam 的常点是 cheeseburger', /cheeseburger/i.test(fc.text));
  ck('事实卡上没有手机号', !fc.text.includes('1990001001'));

  // ⭐ 2026-11-20：顾客手机要真的扫得进来 ⇒ 店里的「本店地址」必须是局域网地址。
  const setPage = await req('/staff/settings', auth);
  ck('顾客扫码地址已设为局域网地址（' + JOIN_URL + '）', setPage.text.includes(JOIN_URL));
  const daysM = /Days since<\/span><b>(\d+)<\/b>/.exec(fc.text);
  ck('Sam 的「Days since」= 1', daysM && Number(daysM[1]) === 1, daysM ? daysM[1] : '没抓到');

  const failed = checks.filter((c) => !c.ok);
  if (failed.length) fail('自检没过 ' + failed.length + ' 项 —— 别录，先修数据');
  say('  ✓ 全部 ' + checks.length + ' 项自检通过');

  /* ───────────────────────────────── 11. 清单 + 记录路径 */
  const manifest = {
    seeded_at: new Date().toISOString(),
    base: BASE, target_container: TARGET, shop: SHOP, threshold: THRESHOLD,
    reset_used: RESET,
    original_settings: ORIGINAL,
    demo_customer_ids: Object.values(ids),
    demo_phones: PLAN.map((p) => p.phone),
  };
  db3SetDemoIds(Object.values(ids).join(','));
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2), 'utf8');
  say('  写了清单：' + MANIFEST);

  console.log('\n' + '#'.repeat(72));
  console.log('#  录制路径 —— 照着录');
  console.log('#'.repeat(72));
  console.log(`
────────────────────────────────────────────────────────────────────────
【S1 开场 · 20 秒】
  打开：${BASE}/staff　（用 PIN ${PIN} 登录）
  画面：首屏那句问候 —— "${greetText}"
────────────────────────────────────────────────────────────────────────
【S2 它是什么 · 25 秒】
  打开：${BASE}/staff
  画面：顾客名单 → 点 Sam Whitfield 进事实卡
  画面：事实卡（Name / Visits / Last seen / Days since / Usually orders）
────────────────────────────────────────────────────────────────────────
【S3 核心机制 · 30 秒】
  打开：${BASE}/staff/c/${ids['Sam Whitfield']}
  画面：Sam 的事实卡上「Usually orders — cheeseburger」
  ⛔ 别真去点「Record visit」保存 —— 多一次到店，Days since 和 Visits 就变了，
     S2 那张卡和 S3 这张卡就对不上了。点开表单看一眼就关掉即可。
     （想看"记一笔"的画面，就在 Lena Ortiz 那张卡上做，她不在 S2 的画面里）
────────────────────────────────────────────────────────────────────────
【S4 我们不替你发 · 30 秒】
  打开：${BASE}/staff/recall
  画面：三个人（Aisha 47 天 / Kenji 52 天已联系 / Priya 38 天没同意被联系）
  画面：现成的话 + 「Mark as contacted」
────────────────────────────────────────────────────────────────────────
【S5 Pi 在哪 · 35 秒】
  画面：手机 Pi Browser 里打开已上架的 app（作者账号已登录 Pi）——
        https://vikemat5963b.solohost.net/csh99cmbs/punchcard
        ⚠️ 这个地址对没登录的人返回 401「Sign in required.」⇒ 录屏时别停在登录页，
           要么用 Pi Browser（已登录），要么这一镜不拍地址栏。
  画面：事实卡上的 Pi username（Sam 那张）
  画面：召回名单里 Aisha 那一行「Find on Pi — aisha.khan」
  ⚠️ 这台实例上 Pi 账号绑定 = ${h0.pi_store_bound ? '有' : '没有'}，按实际情况改台词
────────────────────────────────────────────────────────────────────────
【S6 自托管 · 30 秒】
  画面：地址栏 ${JOIN_URL}（本机局域网地址）→ 界面 → 容器视图快切
────────────────────────────────────────────────────────────────────────
【顾客页（手机竖屏）】
  顾客自己那一页：${JOIN_URL}/join
  ⭐ 手机要和这台电脑在同一个 Wi-Fi（店里那个），扫店员端「Shop address」那张码就能进。
  ⛔ 别在录屏里敲 127.0.0.1 —— 手机打不开。
────────────────────────────────────────────────────────────────────────
【总时长】约 3 分 10 秒（含操作）。口播 392 词 ≈ 2 分 40 秒。
【重录】重跑一次 seed 就行 —— 它会先删掉自己建的，再重建，状态自动摆好。
【录完】跑 demo-restore.js 删掉演示数据；或直接 docker compose -p punchcard-verify down -v。
`);
  console.log('SEED_RESULT ' + JSON.stringify({ ok: true, greet: greetText, ids, checks: checks.length, reset: RESET }));
})().catch((e) => {
  console.error('演示种子脚本崩了:', e && e.stack ? e.stack : e);
  console.log('SEED_RESULT ' + JSON.stringify({ ok: false, error: String(e && e.message || e) }));
  process.exit(1);
});
