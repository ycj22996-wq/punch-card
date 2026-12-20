'use strict';

// ⭐⭐⭐ 机器可读出口（F15 出口②，§3.1g.5）—— 给「店主的脚本」和「跑在店主自己机器上的 AI」读。
//
// ⭐ 为什么要它（作者 2026-11-23 提的方向）：
//   市面上的会员工具都假设店主会用一个网页界面；
//   未来店主的入口很可能是一个跑在自己机器上的本地 AI ——
//   那时候决定「哪个工具留下来」的不是界面好不好看，是「数据能不能被机器读」。
//   我们的数据本来就在店主的 SQLite 里、不出网、不托管 ⇒ 这件事我们天生占便宜。
//
// ⛔ 三条红线，一个都不能破：
//   ① 只读 —— 这里只有 GET，不接受任何写回（写回是 v1+，要带来源标记和审计）。
//   ② 卡里没有手机号 —— recall.factCard() 只出五个键。
//      「自主维系」那把钥匙不在我们手里，店主自己接（§3.1g.2）。
//   ③ 只给勾了「同意被联系」的人 —— 不只是不给联系方式，是整个人都不出现。
//
// ⛔ 不加 CORS：浏览器里的网页默认读不到这台机器上的台账。
//   加了 CORS，等于任何开着这个标签页的站点都能读顾客数据 ⇒ 所以不加。

const recall = require('./recall');

// ⭐⭐ 契约名 + 版本 —— 这是「冻结」的抓手：
//   v1 里这些键名和含义不许改；要改就同时给 v2，v1 至少再留一个版本周期。
//   （否则店主的脚本、他 AI 的 prompt，会在某天早上集体失效。）
const CONTRACT = 'punchcard.factcard.v1';

// ⭐ 卡本身永远只有这五个键（§3.1g.1）。动这里就是动契约 ⇒ 要升版本。
const CARD_KEYS = ['name', 'visits', 'last_seen', 'usual', 'days_away'];

/** ⭐ 只读一张事实卡 —— 五键，没有手机号、没有金额、没有筛选标签。 */
function cardOf(db, customerId) {
  const f = recall.customerFacts(db, customerId);
  return f ? recall.factCard(f) : null;
}

/**
 * ⭐ 名单：勾了「同意被联系」 ＋ 到过店的人。
 *   ⛔ 没同意的不出现。
 *   ⛔ 没到过店的不出现 —— 他还没来过，不是「好久没来」。
 */
function consentedCustomerIds(db) {
  const rows = db.prepare(
    'SELECT c.id FROM customers c ' +
    "WHERE c.contact_consent = 1 " +
    'AND EXISTS (SELECT 1 FROM visits v WHERE v.customer_id = c.id) ' +
    'ORDER BY c.id'
  ).all();
  return rows.map((r) => Number(r.id));
}

/** ⭐ 信封：契约名 ＋ 生成时间 ＋ 张数 ＋ 卡（键是本地行号）。 */
function envelope(cards) {
  return {
    contract: CONTRACT,
    generated_at: new Date().toISOString(),
    count: Object.keys(cards).length,
    cards,
  };
}

function register(router, deps) {
  const { db, requireStaff } = deps;

  // ⭐ 认证：跟店员端同一把 PIN（同一个 pc_session cookie）。
  //   本机脚本的用法：POST /login（PIN）→ 拿 cookie → 打下面这两个端点。
  //   ⛔ 不另发明一套 token —— 少一套东西就少一套要保管的东西。
  //   ⛔ 不跳 /login —— 机器拿一个 HTML 跳转没用，直接 401 + JSON。
  const guard = (handler) => async (ctx) => {
    if (!requireStaff(ctx)) {
      ctx.json({ contract: CONTRACT, error: 'sign_in_required' }, 401);
      return;
    }
    await handler(ctx);
  };

  // ⭐ 全部：一张 JSON 就能装下「这家店现在该想起谁」。
  router.get('/api/v1/fact-cards', guard(async (ctx) => {
    const cards = {};
    for (const id of consentedCustomerIds(db)) {
      const card = cardOf(db, id);
      if (card) cards[String(id)] = card;
    }
    ctx.json(envelope(cards));
  }));

  // ⭐ 单张：AI 拿到一个 local_id 之后，想看谁就看谁。
  router.get('/api/v1/fact-cards/:id', guard(async (ctx) => {
    const id = Number(ctx.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      ctx.json({ contract: CONTRACT, error: 'bad_id' }, 400);
      return;
    }
    const card = cardOf(db, id);
    if (!card) {
      ctx.json({ contract: CONTRACT, error: 'not_found' }, 404);
      return;
    }
    ctx.json({
      contract: CONTRACT,
      generated_at: new Date().toISOString(),
      local_id: String(id),
      card,
    });
  }));

  // ⭐ 契约自述：这台机器上「有哪些接口、返回什么、哪些不能碰」。
  //   —— 店主的 AI 第一件事应该是问它，而不是猜。
  router.get('/api/v1/contract', guard(async (ctx) => {
    ctx.json({
      contract: CONTRACT,
      generated_at: new Date().toISOString(),
      endpoints: [
        { method: 'GET', path: '/api/v1/fact-cards', returns: 'contract + generated_at + count + cards{<local_id>: card}' },
        { method: 'GET', path: '/api/v1/fact-cards/<local_id>', returns: 'contract + generated_at + local_id + card' },
        { method: 'GET', path: '/api/v1/contract', returns: 'this document' },
      ],
      card_keys: CARD_KEYS,
      rules: [
        'read-only: there is no write-back endpoint',
        'a card never contains phone / email / member token / short code',
        'only customers who agreed to be contacted appear at all',
        'auth: the same staff PIN session as the web UI',
        'no CORS: a web page in a browser cannot read this by default',
      ],
    });
  }));
}

module.exports = { register, CONTRACT, CARD_KEYS };
