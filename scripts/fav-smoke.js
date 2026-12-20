'use strict';
// F19 专项验收 —— 「常点」这条（作者 2026-11-09 定：v0 从已有的到店备注里数出来）。
//
//   docker exec punchcard-dev node /app/scripts/fav-smoke.js
//   （BASE / PIN 从环境变量拿，所以对哪个实例都能跑）
//
// ⭐ 为什么单独一个脚本、不并进 smoke.js：
//   ⛔ 并进去就要改验收条数，而「138 项全过」是对外口径（《对外叙事手册》§1.2），
//      改它要动十几处口径 —— 收益只是让回归脚本更全，不值。
//   → 这一条自己跑、自己留档，条数单独记。
//
// ⚠️ 它会往库里写四个测试顾客 —— ⭐ 建议对着一次性容器跑，别污染真机那台。
//
// 这条要钉住的是：
//   ① 同一个词出现 ≥2 次才算「常点」（出现一次不算）
//   ② 大小写 / 全角空格 / 前后空白 折叠后能对上
//   ③ 显示的是最近那次写的原文
//   ④ 「老客」和「常点」是两回事，标签不能混（v0.11.0 极简后：事实卡上干脆没有「老客」这一行）
//   ⑤ 给 AI 的那张卡只有五个键 —— 没有手机号、没有「是不是老客」

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8970';
// ⭐⭐ v0.12.2 起新装实例的 PIN 最少 6 位（4 位在店内局域网里是能猜的）⇒ 默认跟 smoke.js 对齐。
//   ⛔ 2026-11-26 更正：这里原来还写着 '1234' ⇒ 登录失败 → 拿不到会话 → 后面整条都崩
//      （"能定位到顾客 A 的档案" 拿不到 id → 事实卡读成 null → Object.keys(null) 抛错）。
const PIN = process.env.SMOKE_PIN || '123456';

// ⭐ 界面标签从当前实例正在用的语言包里取，不写死任何一种语言。
//
// ⭐⭐⭐ 2026-11-09 更正：以前这里读的是容器环境变量 PUNCHCARD_LOCALE。
//   但 F20 的优先级是「店里存过的（settings.locale）> 安装时选的（.env）」——
//   两者可以不一致，不一致时标签和页面就整批对不上（常点那几条全挂）。
//   改成：**以 app 自报的运行时语言为准**（/healthz 里的 locale）。
const { PACKS, resolveLang } = require('/app/lib/i18n.js');
let LANG = resolveLang(process.env.PUNCHCARD_LOCALE, process.env.PUNCHCARD_MARKET);
let T = PACKS[LANG] || PACKS.en;

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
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

// 从事实卡页读某一行「标签 → 值」。用字符串找，不拼正则。
function kv(pageText, label) {
  const needle = label + '</span><b>';
  const at = pageText.indexOf(needle);
  if (at < 0) return null;
  const m = /^([^<]*)/.exec(pageText.slice(at + needle.length));
  return m ? m[1] : null;
}

(async () => {
  console.log(`Membership Book fav-smoke — ${BASE} — lang=${LANG}`);

  section('1. 一次性设置 + 店员登录');
  const h = await req('/healthz');
  ok('GET /healthz 返回 200', h.status === 200);
  const hj = JSON.parse(h.text);

  // ⭐⭐ 标签以 app 自报的运行时语言为准，不是容器环境变量。
  {
    const runtimeLang = resolveLang(hj.locale, hj.market);
    if (runtimeLang !== LANG) {
      LANG = runtimeLang;
      T = PACKS[runtimeLang] || PACKS.en;
      console.log('（标签改用 app 自报的运行时语言：' + hj.locale + ' → ' + runtimeLang + '）');
    }
  }

  if (!hj.setup) {
    const su = await req('/setup', form({ shop_name: 'Warung Uji', pin: PIN, pin2: PIN }));
    ok('POST /setup 跳转到 /login', su.status === 302 && /\/login$/.test(su.location || ''));
  } else {
    ok('这个实例已经设过 PIN（跳过 setup）', true);
  }
  const lg = await req('/login', form({ pin: PIN }));
  const cookie = pickCookie(lg);
  ok('PIN 正确，能拿到店员会话', lg.status === 302 && !!cookie);
  const authed = (o) => ({ ...o, headers: { ...(o.headers || {}), Cookie: cookie } });

  section('2. 顾客 A：同一个词写了 3 次 → 算常点');
  const stamp = String(Date.now()).slice(-7);
  const phoneA = '081' + stamp + '1';
  const jA = await req('/join', form({ display_name: 'Fav A', phone: phoneA, contact_consent: '1' }));
  ok('顾客 A 入会成功', jA.status === 302 && /\/m\//.test(jA.location || ''));
  const memA = new URL(jA.location, BASE).pathname;
  const pageA = await req(memA);
  const codeA = (/class="code">([A-Z0-9]{6})</.exec(pageA.text) || [])[1] || '';
  const srA = await req('/staff?q=' + encodeURIComponent(codeA), authed({}));
  const idA = (/\/staff\/c\/(\d+)/.exec(srA.text) || [])[1];
  ok('能定位到顾客 A 的档案', !!idA);

  for (const note of ['nasi goreng', 'nasi goreng', 'balik lagi', 'nasi goreng']) {
    const v = await req('/staff/visit', authed(form({ customer_id: idA, note })));
    ok(`记一笔到店（note=${note}）`, v.status === 302);
  }

  const fcA = await req('/staff/c/' + idA, authed({}));
  ok('A 的事实卡页可访问', fcA.status === 200);
  const usualA = kv(fcA.text, T.staff_favorite);
  ok('A 的「常点」显示 nasi goreng', usualA === 'nasi goreng', `实际=${JSON.stringify(usualA)}`);
  const regA = kv(fcA.text, T.staff_usual);
  // ⚠ v0.11.0 极简（2026-11-21）：事实卡上**没有**「老客」这一行了 ——
  //   卡上只剩 名字/次数/上次/几天没来/常点 五行，页面上还写着
  //   「只有四件事。没有手机号、没有金额、没有标签。」（Four facts only. No labels.）
  //   「老客」是频次判断（标签），常点才是事实 —— 「两个标签不能混」这条规矩没变，
  //   只是改成用「卡上根本不出现老客」来钉，而不是用「老客 = yes」来钉。
  const fcHeadA = fcA.text.indexOf('<h2>' + T.staff_factcard + '</h2>');
  const fcBlockA = fcHeadA >= 0 ? fcA.text.slice(fcHeadA) : '';
  const fcEndA = fcBlockA.indexOf('<h2>', 10);
  const fcFactsA = fcEndA > 0 ? fcBlockA.slice(0, fcEndA) : fcBlockA;
  ok('A 的事实卡上没有「老客」这一行（极简：只有五件事；老客是频次判断，常点才是事实）',
    fcHeadA >= 0 && !fcFactsA.includes(T.staff_usual), `实际=${JSON.stringify(kv(fcFactsA, T.staff_usual))}`);
  ok('A 的事实卡页不含手机号', !fcA.text.includes(phoneA));

  section('3. 顾客 B：两个不同的词各写 1 次 → 不算常点');
  const phoneB = '081' + stamp + '2';
  const jB = await req('/join', form({ display_name: 'Fav B', phone: phoneB, contact_consent: '1' }));
  ok('顾客 B 入会成功', jB.status === 302);
  const memB = new URL(jB.location, BASE).pathname;
  const pageB = await req(memB);
  const codeB = (/class="code">([A-Z0-9]{6})</.exec(pageB.text) || [])[1] || '';
  const srB = await req('/staff?q=' + encodeURIComponent(codeB), authed({}));
  const idB = (/\/staff\/c\/(\d+)/.exec(srB.text) || [])[1];
  for (const note of ['sate', 'bakso']) {
    const v = await req('/staff/visit', authed(form({ customer_id: idB, note })));
    ok(`B 记一笔（note=${note}）`, v.status === 302);
  }
  const fcB = await req('/staff/c/' + idB, authed({}));
  const usualB = kv(fcB.text, T.staff_favorite);
  ok('B 的「常点」是空的（出现一次不算常点）', usualB === T.common_none, `实际=${JSON.stringify(usualB)}`);

  section('4. 顾客 C：一次没来 → 「常点」是空的');
  const phoneC = '081' + stamp + '3';
  const jC = await req('/join', form({ display_name: 'Fav C', phone: phoneC, contact_consent: '1' }));
  ok('顾客 C 入会成功', jC.status === 302);
  const memC = new URL(jC.location, BASE).pathname;
  const pageC = await req(memC);
  const codeC = (/class="code">([A-Z0-9]{6})</.exec(pageC.text) || [])[1] || '';
  const srC = await req('/staff?q=' + encodeURIComponent(codeC), authed({}));
  const idC = (/\/staff\/c\/(\d+)/.exec(srC.text) || [])[1];
  const fcC = await req('/staff/c/' + idC, authed({}));
  const usualC = kv(fcC.text, T.staff_favorite);
  ok('C 的「常点」是空的', usualC === T.common_none, `实际=${JSON.stringify(usualC)}`);

  section('5. 顾客 D：大小写 / 前后空格 / 全角空格 折叠后能对上');
  const phoneD = '081' + stamp + '4';
  const jD = await req('/join', form({ display_name: 'Fav D', phone: phoneD, contact_consent: '1' }));
  ok('顾客 D 入会成功', jD.status === 302);
  const memD = new URL(jD.location, BASE).pathname;
  const pageD = await req(memD);
  const codeD = (/class="code">([A-Z0-9]{6})</.exec(pageD.text) || [])[1] || '';
  const srD = await req('/staff?q=' + encodeURIComponent(codeD), authed({}));
  const idD = (/\/staff\/c\/(\d+)/.exec(srD.text) || [])[1];
  for (const note of ['nasi goreng', 'nasi goreng', '  Nasi Goreng  ']) {
    const v = await req('/staff/visit', authed(form({ customer_id: idD, note })));
    ok(`D 记一笔（note=${JSON.stringify(note)}）`, v.status === 302);
  }
  const fcD = await req('/staff/c/' + idD, authed({}));
  const usualD = kv(fcD.text, T.staff_favorite);
  ok('D 的「常点」显示最近那次写的原文（Nasi Goreng）', usualD === 'Nasi Goreng', `实际=${JSON.stringify(usualD)}`);

  section('5b. 顾客 E：备注里写的是号码 → 不进常点（这张卡是要交给 AI 的）');
  const phoneE = '081' + stamp + '5';
  const jE = await req('/join', form({ display_name: 'Fav E', phone: phoneE, contact_consent: '1' }));
  ok('顾客 E 入会成功', jE.status === 302);
  const memE = new URL(jE.location, BASE).pathname;
  const pageE = await req(memE);
  const codeE = (/class="code">([A-Z0-9]{6})</.exec(pageE.text) || [])[1] || '';
  const srE = await req('/staff?q=' + encodeURIComponent(codeE), authed({}));
  const idE = (/\/staff\/c\/(\d+)/.exec(srE.text) || [])[1];
  for (const note of ['081234567890', '081234567890']) {
    const v = await req('/staff/visit', authed(form({ customer_id: idE, note })));
    ok(`E 记一笔（note=${note}）`, v.status === 302);
  }
  const fcE = await req('/staff/c/' + idE, authed({}));
  const usualE = kv(fcE.text, T.staff_favorite);
  ok('E 的「常点」是空的（号码不算常点，更不能进卡）', usualE === T.common_none, `实际=${JSON.stringify(usualE)}`);

  section('5c. 顾客 F：只写了一个字 → 不算常点');
  const phoneF = '081' + stamp + '6';
  const jF = await req('/join', form({ display_name: 'Fav F', phone: phoneF, contact_consent: '1' }));
  ok('顾客 F 入会成功', jF.status === 302);
  const memF = new URL(jF.location, BASE).pathname;
  const pageF = await req(memF);
  const codeF = (/class="code">([A-Z0-9]{6})</.exec(pageF.text) || [])[1] || '';
  const srF = await req('/staff?q=' + encodeURIComponent(codeF), authed({}));
  const idF = (/\/staff\/c\/(\d+)/.exec(srF.text) || [])[1];
  for (const note of ['x', 'x']) {
    const v = await req('/staff/visit', authed(form({ customer_id: idF, note })));
    ok(`F 记一笔（note=${note}）`, v.status === 302);
  }
  const fcF = await req('/staff/c/' + idF, authed({}));
  const usualF = kv(fcF.text, T.staff_favorite);
  ok('F 的「常点」是空的（一两个字不算常点）', usualF === T.common_none, `实际=${JSON.stringify(usualF)}`);

  section('6. 给 AI 的那张卡：只有五个键');
  const { DatabaseSync } = require('node:sqlite');
  const recall = require('/app/lib/recall.js');
  const dataDir = process.env.PUNCHCARD_DATA_DIR || '/data';
  const sdb = new DatabaseSync(dataDir + '/punchcard.db');
  const factsA = recall.customerFacts(sdb, Number(idA));
  const card = recall.factCard(factsA);
  const keys = Object.keys(card);
  ok('卡里正好五个键', keys.length === 5, `实际=${keys.join(',')}`);
  ok('卡里没有手机号', !('phone' in card));
  ok('卡里没有「是不是老客」（那是筛选，不是事实）', !('regular' in card));
  ok('卡的 usual 是常点（字符串），不是布尔', typeof card.usual === 'string' && card.usual === 'nasi goreng', `实际=${JSON.stringify(card.usual)}`);
  ok('卡的 visits / days_away 还在', typeof card.visits === 'number' && typeof card.days_away === 'number');
  const factsE = recall.customerFacts(sdb, Number(idE));
  const cardE = recall.factCard(factsE);
  ok('写进备注的号码没有变成常点，也没有进卡', cardE.usual === null, `实际=${JSON.stringify(cardE.usual)}`);
  sdb.close();

  console.log(`\n=== fav-smoke: ${pass} PASS / ${fail} FAIL ===`);
  if (fail) {
    for (const f of failures) console.log('  ✗ ' + f);
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => {
  console.error('fav-smoke crashed:', e && e.stack ? e.stack : e);
  process.exit(2);
});
