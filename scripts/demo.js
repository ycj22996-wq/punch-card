'use strict';
// 演示脚本 —— 一次跑完，把演示状态摆好，并把照着念的路径打出来。
//
//   docker exec -e DEMO_BASE=http://127.0.0.1:8970 punchcard-dev node /app/scripts/demo.js
//
// 它做三件事：
//   1. 摆状态：建一个样例顾客，把他的一次到店挪到 45 天前 —— 于是他自然出现在召回名单里。
//      ⭐ 挪日期是"把钟拨回去"，不是产品功能：app 里没有"改日期"这个按钮。
//   2. 自检：每一步都验一遍，状态不对就直接报错，不会让你拿着坏数据去录。
//   3. 打路径：把真实短码、真实链接、每一步念什么，依次打印出来。
//
// ⭐ 同一个脚本在 Pi 层开着和关着时都能跑完 —— 演示不依赖 Pi。
// ⭐ 每跑一次换一个手机号，所以可以反复重录，不会撞号。

const BASE = process.env.DEMO_BASE || 'http://127.0.0.1:8970';
const PIN = process.env.DEMO_PIN || '1234';
const DAYS_AGO = Number(process.env.DEMO_DAYS_AGO || 45);
const THRESHOLD = Number(process.env.DEMO_THRESHOLD || 30);
const SHOP = process.env.DEMO_SHOP || 'Membership Book';   // ⭐ 2026-11-20：会员册（原来写的是印尼店名）

let step = 0;
const say = (m) => console.log(m);
const head = (m) => { step += 1; console.log(`\n${'='.repeat(74)}\n 步骤 ${step}｜${m}\n${'='.repeat(74)}`); };
const fail = (m) => { console.error('\n❌ ' + m); process.exit(1); };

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

(async () => {
  console.log('Membership Book — 演示脚本');
  console.log('目标地址: ' + BASE);
  console.log('样例顾客: ' + SHOP);

  /* ---------------------------------------------------------- 0. 环境自检 */
  head('环境自检');
  const h = await req('/healthz');
  if (h.status !== 200) fail('健康检查不通：' + h.status);
  const hj = JSON.parse(h.text);
  say('  数据库 schema v' + hj.schema);
  say('  Pi 层：' + (hj.pi_enabled ? '开着' : '关着'));
  say('  已有顾客 ' + hj.customers + ' 位，到店 ' + hj.visits + ' 次');
  if (hj.pi_enabled) {
    say('  ⭐ 这次是 Pi 层开着跑的。同一个脚本在 Pi 关着的实例上也能跑完 —— 那才是要录的那一遍。');
  } else {
    say('  ⭐ Pi 层关着 —— 核心流程一点没少。这正是要录的那一遍。');
  }
  if (!hj.backup_enabled) say('  ⚠️ 备份是关的，设置页不会出现备份/还原那两块。');

  /* ------------------------------------------------------------ 1. 登录 */
  head('店员登录');
  const lg = await req('/login', form({ pin: PIN }));
  if (lg.status !== 302) fail('PIN 不对？登录返回 ' + lg.status);
  const cookie = pickCookie(lg);
  if (!cookie) fail('没拿到会话 cookie');
  const auth = { headers: { Cookie: cookie } };
  const authed = (opts = {}) => ({ ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
  say('  已登录。PIN ' + PIN + '，会话到手。');

  /* ------------------------------------------------- 2. 阈值固定成 30 天 */
  head('把召回阈值设成 ' + THRESHOLD + ' 天（店主自己定的规矩）');
  await req('/staff/settings', authed(form({ recall_days: String(THRESHOLD) })));
  const sp = await req('/staff/settings', auth);
  if (!sp.text.includes(String(THRESHOLD))) fail('阈值没设上');
  say('  设好了。店里规矩：超过 ' + THRESHOLD + ' 天没来的，算「该问候一下」。');

  /* -------------------------------------------------------- 3. 建顾客 */
  head('顾客入会（走真实接口）');
  const phone = '081' + String(Date.now()).slice(-9);
  const jn = await req('/join', form({ display_name: 'Budi Santoso', phone, contact_consent: '1' }));
  if (jn.status !== 302) fail('入会失败：' + jn.status);
  const memberPath = new URL(jn.location, BASE).pathname;
  const memberPage = await req(memberPath);
  const codeM = /class="code">([A-Z0-9]{6})</.exec(memberPage.text);
  if (!codeM) fail('会员页没抓到短码');
  const code = codeM[1];
  const memberUrl = BASE + memberPath;
  say('  顾客：Budi Santoso，手机 ' + phone);
  say('  短码：' + code);
  say('  会员页：' + memberUrl);
  if (memberPage.text.includes(phone)) fail('会员页竟然出现了手机号 —— 不能拿去录');

  /* ------------------- 3b. 顾客换了手机：再扫一次 → 他看到的不是「没找到」 */
  head('顾客手机丢了/换了：他再扫一次同一个手机号');
  const dup = await req('/join', form({ display_name: 'Budi Santoso', phone, contact_consent: '1' }));
  if (dup.status !== 409) fail('同一个手机号再扫不是 409，而是 ' + dup.status);
  const alreadyM = /<div class="ok">([^<]+)<\/div>/.exec(dup.text);
  if (!alreadyM) fail('409 页没抓到那句「你已经是本店会员了」');
  say('  顾客又扫了一次柜台那个码，页面回他的是：');
  say('    「' + alreadyM[1] + '」');
  say('  念：他不是新客人 —— 他本来就是本店会员，只是码丢了。');
  say('  ⭐ 这里最要紧的是：**他看到的不是"没找到"**。写"没找到"等于把人推走 —— 他本来就在名单上。');
  say('  ⭐ 找回只走店员。顾客那一页不给码，也不让他自助查 ——');
  say('    那样等于「谁的手机号都能查会员码」，是个撞库口子。');

  head('店员按他报的手机号，把会员码找回来');
  const fr = await req('/staff/find?phone=' + encodeURIComponent(phone), auth);
  const frCodeM = /class="code">([A-Z0-9]{6})</.exec(fr.text);
  if (!frCodeM) fail('店员按手机号没找回会员码');
  if (frCodeM[1] !== code) fail('找回的码跟原来那个不一样');
  const frLinkM = /\/m\/([A-Za-z0-9_-]+)/.exec(fr.text);
  if (!frLinkM) fail('找回页没给出会员链接');
  say('  店员按顾客报的手机号找到他：' + frCodeM[1]);
  say('  ⭐ 找回页给的二维码指向**顾客自己那一页** —— 他一扫，码就回到他手机上了：');
  say('    ' + BASE + '/m/' + frLinkM[1]);
  const back = await req('/m/' + frLinkM[1]);
  const backCodeM = /class="code">([A-Z0-9]{6})</.exec(back.text);
  if (!backCodeM || backCodeM[1] !== code) fail('顾客用找回链接打开，看到的不是同一个码');
  say('  ✓ 顾客用那个链接打开，看到的还是同一个会员码 ' + code);
  say('  念：不用手抄六位码 —— 给他扫一下就行。');

  /* ------------------------------------------------------ 4. 找到他 */
  head('店员按短码找到人');
  const sr = await req('/staff?q=' + encodeURIComponent(code), auth);
  const idM = /\/staff\/c\/(\d+)/.exec(sr.text);
  if (!idM) fail('搜不到这位顾客');
  const cid = Number(idM[1]);
  say('  顾客 id = ' + cid);

  /* ------------------------------------------ 5. 把一次到店挪到 45 天前 */
  head('把一次到店挪到 ' + DAYS_AGO + ' 天前（把钟拨回去）');
  const { DatabaseSync } = require('node:sqlite');
  const dataDir = process.env.PUNCHCARD_DATA_DIR || '/data';
  const sdb = new DatabaseSync(dataDir + '/punchcard.db');
  const past = new Date(Date.now() - DAYS_AGO * 86400000).toISOString();
  sdb.prepare(
    'INSERT INTO visits (customer_id, visited_at, note, created_by, client_event_id, created_at) ' +
    'VALUES (?, ?, ?, ?, NULL, ?)'
  ).run(cid, past, 'nasi goreng', 'staff', past);
  sdb.close();
  say('  他来过一趟，是 ' + DAYS_AGO + ' 天前的事。');
  say('  ⭐ app 里没有「改日期」这个按钮 —— 这一步只是把演示的钟拨回去，不是什么功能。');

  /* ------------------------------------------------------- 6. 自检 */
  head('自检：这位客人现在应该在召回名单里');
  const rl = await req('/staff/recall', auth);
  if (!rl.text.includes(code)) fail('召回名单里没有他 —— 演示数据不对，别录');
  const msgM = /<textarea readonly[^>]*>([\s\S]*?)<\/textarea>/.exec(rl.text);
  const TPL_MARK = { en: 'greetings from', zh: '你好，我们来自' };
  const demoLang = (process.env.PUNCHCARD_LOCALE || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  const hasMsg = !!msgM && msgM[1].includes(TPL_MARK[demoLang] || '');
  if (!hasMsg) fail('名单里没有生成话术');
  say('  ✓ 他在召回名单里');
  say('  ✓ 话术已经生成好了');
  say('  ✓ 手机号没出现在会员页上');

  const fc = await req('/staff/c/' + cid, auth);
  // 按标签取值，别按顺序猜 —— 页面上第一个数字是「来访次数」，不是「多少天没来」。
  const daysM = /Hari sejak datang<\/span><b>(\d+)<\/b>/.exec(fc.text)
            || /Days since<\/span><b>(\d+)<\/b>/.exec(fc.text);
  const visitsM = /Kumlah kunjungan<\/span><b>(\d+)<\/b>/.exec(fc.text)
               || /Visits<\/span><b>(\d+)<\/b>/.exec(fc.text);
  const daysAway = daysM ? Number(daysM[1]) : null;
  if (daysAway !== DAYS_AGO) {
    fail('事实卡上「多少天没来」= ' + daysAway + '，应该是 ' + DAYS_AGO + ' —— 状态不对，别录');
  }
  say('  ✓ 事实卡上「多少天没来」= ' + daysAway + '（来访次数 ' + (visitsM ? visitsM[1] : '?') + '）');

  /* --------------------------------------------------- 7. 打出演示路径 */
  console.log('\n\n' + '#'.repeat(74));
  console.log('#  演示路径 —— 照着念');
  console.log('#'.repeat(74));

  console.log(`
──────────────────────────────────────────────────────────────────────
【开场 · 15 秒】
  念：这家小店要记住的不是收钱，是「谁来过、多久没来」。
  念：现在这些东西在微信聊天记录里、店员脑子里、或者一张纸上。
  念：这个东西是店主自己电脑上的一个小程序，客名单就在他自己手里。
──────────────────────────────────────────────────────────────────────

【画面 1 · 顾客手机 · 20 秒】
  打开：${memberUrl}
  画面：一张会员卡，一个 6 位短码 ${code}，下面一个二维码。
  念：顾客自己领一个会员码。这个码里没有手机号 —— 它只是一个记号。
  念：${SHOP} 的名字在下面。

【画面 2 · 店员手机 · 30 秒】
  打开：${BASE}/login
  操作：输入 PIN ${PIN} → 回车
  然后打开：${BASE}/staff?q=${code}
  画面：搜到 Budi Santoso，点他的短码进档案。
  画面：事实卡 —— 来过 1 次、${DAYS_AGO} 天前来的、没同意被联系就明说没同意。
  念：店员扫一下这个码，就知道这是谁、上次什么时候来的。
  念：注意这张卡上没有金额。我们不算营业额，也不接任何收款。

【画面 3 · 召回名单 · 40 秒】
  打开：${BASE}/staff/recall
  画面：名单上排着 Budi Santoso，${DAYS_AGO} 天没来，下面一句现成的话。
  念：超过店主定的天数没来的，系统挑出来，话也写好了。
  念：但是发不发、发给谁，店主自己决定 —— 我们不发任何消息。

【画面 4 · 标记已联系 · 15 秒】
  操作：在名单上点「标记已联系」。
  念：店主说他联系过了，系统就记一笔。话是我们写的，发是人发的。

【画面 5 · 顾客回来了 · 30 秒】
  打开：${BASE}/staff/c/${cid}
  操作：在「记一次到店」里写一句（比如 nasi goreng），点提交。
  画面：档案上「来访次数」变成 2。
  念：他回来了。档案上就是两次 —— 我们没有多问任何东西。

【画面 6 · 数据在店里手里 · 40 秒】
  打开：${BASE}/staff/settings
  画面：备份区（能立刻备一份）、恢复区（能退回去）、导出区。
  念：数据在店里这台机器上。坏了能退回去，也能整个拿走。
  念：这是店主的东西，不是我们的。

【收尾 · 15 秒】
  念：Pi 只是可选的一个插头。拔掉它，上面这些一步都不少。
  念：现在这工具只做一件事：让店主记得住自己的回头客。
──────────────────────────────────────────────────────────────────────

【总时长】约 4 分 30 秒（含操作）。
【重录】再跑一次这个脚本就行 —— 每次换一个手机号，不会撞号，
         状态自动重摆（${DAYS_AGO} 天前那次到店、阈值 ${THRESHOLD} 天、召回名单已就位）。
【录屏用哪个实例】
  用上架镜像形态的那一个（端口 8972），跑的就是要发布的那份代码。
  想彻底干净：docker compose -f compose.verify.yml -p punchcard-verify down -v && up -d
【Pi 关着也能录】
  另开一个 Pi 关着的实例，跑同一个脚本，路径一个字都不用改。
──────────────────────────────────────────────────────────────────────
`);
  console.log('DONE');
})().catch((e) => {
  console.error('演示脚本崩了:', e && e.stack ? e.stack : e);
  process.exit(1);
});
