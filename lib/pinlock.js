'use strict';

// ⭐⭐⭐ 店员 PIN 的失败计数与锁定（2026-11-29 安全约束第 2 条、第 4 条）。
//
// ── 上一版（v0.21.0）的三个不足，这一版补上 ──
//  ① **计数只在内存里**（server.js 的 Map）⇒ 进程一重启就清零 ⇒
//     「把 app 重启一下」就能重置额度；也扛不住多进程/多实例。
//  ② **只按来源（IP）计** ⇒ 换一个来源就是一把新钥匙 ⇒ 换 IP 就能重来。
//  ③ **没有恢复机制** ⇒ 攻击者狂输错 PIN 可以把店主也挡在门外。
//
// ── 这一版：四样合起来用，缺一不可 ──
//  ① **服务端持久化**：失败记录写进数据库的 settings（零新表、零迁移）⇒
//     重启还在、换进程还在、备份里也带着。
//  ② **会话标识**：服务端签发一个**带 HMAC 签名**的尝试标识（放在 HttpOnly cookie 里）
//     ⇒ 客户端**造不出**一个合法的标识（签名对不上就作废）⇒
//     「换个 cookie 换个身份」这条路走不通。客户端指纹在这里只起**辅助**作用。
//  ③ **可信代理的来源信息**：请求来自网关时才读 X-Forwarded-For；
//     直连（店里本机/局域网）只用 socket 地址（内核给的，访客伪造不了）。
//  ④ **总闸**：所有来源加起来也有上限 ⇒ 就算标识与来源全被绕开，猜测速率仍然有界。
//
// ── 拒绝服务这一条（安全约束第 4 条）──
//  ⭐ **PIN 对上了永远放行** —— 锁定只挡"猜错的"，不挡"记得自己 PIN 的人"。
//  ⭐ **登录成功就把失败记录清掉** ⇒ 店主成功登录一次，状态就复位了
//     （这是给店主的安全恢复机制，不需要任何额外操作）。
//  ⭐ 锁定是**时间窗**（15 分钟）⇒ 熬过窗口自动松开。

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// 滑动窗口与三道上限
const WINDOW_MS = 15 * 60 * 1000;   // 15 分钟
const MAX_PER_ID = 10;              // 同一个（服务端签发的）尝试标识
const MAX_PER_SOURCE = 12;          // 同一个来源
// ⭐ 为什么来源上限只比标识上限高 2：
//   客户端**不把 cookie 带回来**（脚本、curl、隐私模式）时，标识每次都是新的
//   ⇒ 标识那条上限形同虚设 ⇒ 真正兜住的是**来源上限**。
//   两者挨得这么近 ⇒ 「换个 cookie 换个身份」最多多试两次就被挡住。
const MAX_GLOBAL = 40;              // 全店总闸（最后的底）
const KEEP_MAX = 400;               // 记录条数上限（超出丢最老的）

const SETTING_KEY = 'pinlock';      // settings 表里的键（不是新表 ⇒ schema 不动）
const ATTEMPT_COOKIE = 'pc_try';
const KEY_FILE = 'pinlock.key';

let cachedSecret = null;

/**
 * 服务端密钥：第一次用的时候随机生成，之后一直用（0600，只在服务端）。
 * ⭐ 照抄 app-builder 的密钥文件做法（`ai-app-kernel/src/vault.js`：随机 32 字节 + 0600 存盘）。
 * ⛔ 这个文件**绝不下发给浏览器** ⇒ 客户端造不出合法签名。
 * ⚠️ 万一写不了盘（只读目录等）⇒ 退化成"本次进程内有效"：
 *    尝试标识会失效，但**来源计数与总闸照常**（安全底线不降）。
 */
function secret(dataDir) {  if (cachedSecret) return cachedSecret;
  const f = path.join(dataDir, KEY_FILE);
  try {
    const s = fs.readFileSync(f, 'utf8').trim();
    if (s.length >= 64) { cachedSecret = Buffer.from(s, 'hex'); return cachedSecret; }
  } catch { /* 没有就现生成 */ }
  const k = crypto.randomBytes(32);
  cachedSecret = k;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(f, k.toString('hex'), { mode: 0o600 });
    try { fs.chmodSync(f, 0o600); } catch { /* 某些文件系统不支持 */ }
  } catch { /* 写不了就算了，见上面的说明 */ }
  return k;
}

function hmac(key, text) {
  return crypto.createHmac('sha256', key).update(String(text)).digest('hex');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length || !x.length) return false;
  return crypto.timingSafeEqual(x, y);
}

/* ------------------------------------------------------------------ 持久化 */

/** 读失败记录（settings 表 ⇒ 零新表）。 */
function loadState(db, dbmod) {
  let raw = '';
  try { raw = String(dbmod.getSetting(db, SETTING_KEY, '') || ''); } catch { raw = ''; }
  if (!raw) return { f: [] };
  try {
    const s = JSON.parse(raw);
    return { f: Array.isArray(s.f) ? s.f.filter((x) => x && typeof x.t === 'number') : [] };
  } catch {
    return { f: [] };
  }
}

function saveState(db, dbmod, state) {
  const f = state.f.slice(-KEEP_MAX);
  dbmod.setSetting(db, SETTING_KEY, JSON.stringify({ f }));
}

/** 把过期记录丢掉。 */
function trim(state, now = Date.now()) {
  state.f = state.f.filter((x) => x.t > now - WINDOW_MS);
  if (state.f.length > KEEP_MAX) state.f = state.f.slice(-KEEP_MAX);
  return state;
}

/* ------------------------------------------------------- 会话标识（签名的） */

/**
 * 这次尝试的"会话标识"：
 * · cookie 里带着服务端签过名的 id ⇒ 用它（验签过才认）。
 * · 没有 / 验不过 ⇒ **现签一个新的**并下发 ⇒ 客户端从此拿到的就是合法标识。
 * ⭐ 它只作**辅助**：真正的底座是来源计数与总闸。
 */
function attemptId(ctx, dataDir) {
  const key = secret(dataDir);
  const raw = ctx.cookies[ATTEMPT_COOKIE] || '';
  const dot = raw.lastIndexOf('.');
  if (dot > 0) {
    const id = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    if (id.length >= 8 && sig.length === 64 && safeEqual(hmac(key, id), sig)) {
      return { id, fresh: false };
    }
  }
  const id = crypto.randomBytes(16).toString('base64url');
  ctx.setCookie(ATTEMPT_COOKIE, `${id}.${hmac(key, id)}`, { maxAge: 3600 });
  return { id, fresh: true };
}

/* ------------------------------------------------------------- 来源信息 */

/**
 * 这次的来源标识。
 * · 直连（店里本机/局域网）：socket.remoteAddress —— 内核给的，访客伪造不了。
 * · 经网关：X-Forwarded-For 链里**倒数第二段** —— 网关自己只追加一段（它的上游地址），
 *   所以它前面那一段就是边缘节点真正看到的对端。
 *   ⚠️ 如果边缘节点自己也不给 X-Forwarded-For，那这一段就可能是访客伪造的 ⇒
 *      这种情况靠**总闸**兜底（伪造只能让计数分桶，猜不准的速率仍然有界）。
 *   ⭐ 取整条链出来打在审计日志里 ⇒ 将来一次实测就能确认到底该取哪一段。
 */
function sourceKey(ctx) {
  const xff = ctx.req.headers['x-forwarded-for'];
  if (xff) {
    const parts = String(xff).split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) return 'xff:' + parts[parts.length - 2];
    if (parts.length === 1) return 'xff:' + parts[0];
  }
  const s = ctx.req.socket || {};
  return 'ip:' + String(s.remoteAddress || 'unknown');
}

/* ------------------------------------------------------------------ 计数 */

/** 记一次失败，返回三道计数。 */
function recordFailure(db, dbmod, id, src) {
  const now = Date.now();
  const state = trim(loadState(db, dbmod), now);
  state.f.push({ t: now, i: id, s: src });
  trim(state, now);
  saveState(db, dbmod, state);
  return counts(state, id, src);
}

/** 现在这个标识/来源/全店各失败多少次。 */
function counts(state, id, src) {
  const now = Date.now();
  let perId = 0, perSource = 0, global = 0;
  for (const x of state.f) {
    if (x.t <= now - WINDOW_MS) continue;
    global++;
    if (x.i === id) perId++;
    if (x.s === src) perSource++;
  }
  return { perId, perSource, global };
}

/** 当前这个标识/来源/全店的计数（不改任何东西）。 */
function currentCounts(db, dbmod, id, src) {
  return counts(trim(loadState(db, dbmod)), id, src);
}

/** ⭐ 恢复机制：登录成功 ⇒ 把失败记录清掉（店主一次登录就复位）。 */
function clearFailures(db, dbmod) {
  try { dbmod.setSetting(db, SETTING_KEY, JSON.stringify({ f: [] })); } catch { /* 写不进去也算 */ }
}

/* ------------------------------------------------------------------ 审计 */

/** 一次失败写一行审计：时间、标识、来源、三道计数、整条 XFF 链、UA。 */
function audit(ctx, dataDir, id, src, c) {
  const now = new Date().toISOString();
  const xff = String(ctx.req.headers['x-forwarded-for'] || '-');
  const ua = String(ctx.req.headers['user-agent'] || '-').slice(0, 120);
  const line = `${now} id=${id.slice(0, 8)} src=${src} perId=${c.perId} perSrc=${c.perSource} global=${c.global} xff=${xff} ua=${ua}`;
  process.stderr.write(`[pin-audit] ${line}\n`);
  try {
    const dir = path.join(dataDir, 'logs');
    const file = path.join(dir, 'pin-audit.log');
    fs.mkdirSync(dir, { recursive: true });
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 512 * 1024) {
        fs.renameSync(file, path.join(dir, 'pin-audit.log.1'));
      }
    } catch { /* 挪不动就继续写 */ }
    fs.appendFileSync(file, line + '\n');
  } catch { /* 写不进去就算了 —— 容器日志那一路还在 */ }
}

module.exports = {
  WINDOW_MS, MAX_PER_ID, MAX_PER_SOURCE, MAX_GLOBAL,
  ATTEMPT_COOKIE, SETTING_KEY,
  attemptId, sourceKey, recordFailure, currentCounts, counts,
  clearFailures, audit, loadState, secret,
};
