'use strict';

// ⭐⭐ v0.33.0：会员页的**记忆翻牌**（小游戏之二）
//   （作者 2026-12-15 15:5x：「再加一两个轻量小游戏」）
//
// ⭐⭐ 这个游戏为什么是「纯前端、零出网、零图像额度」：
//   · 卡面是**文字**（知识库里的小问答）⇒ 没有图片文件、没有外链、不烧图像额度。
//   · ⭐ 脚本**只做 DOM 操作**，数据全在 data 属性里
//     ⇒ **脚本的 sha256 是固定的** ⇒ CSP 白名单加一条哈希就够，页面数据随便变。
//   · ⛔ 不发任何请求、不引任何外部脚本 ⇒ app 仍然零出网。
//   · ⛔ 不做抽奖、不做下注、不发奖 ⇒ 只是玩（自家纪律：不做卡券/储值/积分）。
//   · ⭐ 顾客开了「减弱动态效果」时翻牌是瞬时的（CSS 尊重那个设置）。
//
// ⭐⭐ v0.34.0（作者 2026-12-15 17:1x）：**游戏归核心功能** ——
//   这一块**不再挂在 Pi 身份层下**：没有 Pi 的普通顾客照样能玩，
//   Pi 层关掉时游戏**照旧在**（Pi 只管"被认出来"，游戏是店自己的东西）。
//
// ⭐⭐ v0.34.0：**给游戏记成绩**（同一位作者同一句话：「给游戏记成绩，周榜按成绩排」）
//   · 玩完自动把**步数**记上去（页面里那个隐藏表单 ⇒ 一次普通 POST，
//     跟打卡、答题一个级别 ⇒ 经网关也能走通）。
//   · ⛔ 服务端会验：步数不能低于对数、不能离谱、两次提交不能挨太近、每天不能太多次。
//   · ⛔ 不发奖、不做积分、不碰钱 —— 给什么是店主自己的安排。

const crypto = require('crypto');

// ⭐ 自己的 esc（**不 require view.js**）——
//   view.js 要引本模块的脚本常量（CSP 哈希），本模块再引 view.js 会形成循环依赖
//   ⇒ 循环里拿到的 exports 可能还不完整 ⇒ 这份转义自己写一份，省掉那个坑。
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** ⭐ 六对卡面（跟知识库那六篇对得上）。 */
const PAIR_COUNT = 6;

/**
 * 样式 —— 纯 CSS 画的卡面（3D 翻面）。
 * ⭐ 类名里避开 price/payment/reward/points 那一批词（触屏适配那后面有红线扫描）。
 */
const CSS_GAME = `
/* ============================================================
   记忆翻牌（纯 CSS 画卡面，零图像额度、零出网）
   ------------------------------------------------------------
   ⭐ 卡面是文字；翻面用 3D 旋转；配对成功的牌淡下去。
   ⭐ 顾客开「减弱动态效果」时不做过渡（瞬时翻面）。
   ============================================================ */
.mgwrap{display:grid;grid-template-columns:repeat(3,1fr);gap:.5rem;margin-top:.7rem}
@media (min-width:520px){.mgwrap{grid-template-columns:repeat(4,1fr)}}
.mgcard{position:relative;min-height:4.2rem;padding:0;border:1px solid #d9d3c8;border-radius:.6rem;
  background:#efe9df;color:transparent;cursor:pointer;transform-style:preserve-3d;transition:transform .3s ease}
.mgcard:focus-visible{outline:2px solid #5b8fd6;outline-offset:2px}
.mgcard .mgfront,.mgcard .mgback{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
  padding:.35rem;border-radius:.55rem;backface-visibility:hidden;text-align:center;line-height:1.25;font-size:.92rem}
.mgcard .mgfront{background:#efe9df;color:#8d8579;font-size:1.15rem}
.mgcard .mgback{background:#fff;color:#1c1b19;transform:rotateY(180deg)}
.mgcard.on{transform:rotateY(180deg)}
.mgcard.matched{opacity:.42}
.mgmsg{margin-top:.6rem;color:#6fae73;font-weight:600}
@media (prefers-reduced-motion:reduce){.mgcard{transition:none}}
`;

/**
 * 页面里跑的那一行 JS —— CSP 用哈希放行它。
 *
 * ⭐⭐ 它**不认识任何具体数据**：卡面文字、总数、结束语都在 DOM 的 data 属性里
 *   ⇒ 脚本的字节永远一样 ⇒ sha256 永远一样 ⇒ 页面内容随便变都不用改白名单。
 *
 * ⭐⭐ v0.34.0：玩完以后它把**步数**填进那个隐藏表单并提交（记成绩）。
 *   · 用的是**普通表单 POST**（不是 fetch）⇒ 不用改 CSP 的 connect-src，
 *     而且经网关时表单 action 会被自动换算成带前缀的地址（跟打卡/答题同一套）。
 *   · 提交前留 1.2 秒 ⇒ 那句「全部配对完成，用了 N 步」先让顾客看见。
 *   · 幂等串在**顾客自己的浏览器**里生成（不联网、不取随机源服务）。
 *
 * ⛔ 不发请求到外面、不读 cookie、不存任何东西。
 */
const GAME_SCRIPT = [
  '(function(){',
  'var g=document.getElementById("mgame");',
  'if(!g)return;',
  'var cards=g.querySelectorAll(".mgcard");',
  'var msg=document.getElementById("mgamemsg");',
  'var tpl=g.getAttribute("data-done")||"";',
  'var form=document.getElementById("mgscore");',
  'var open=[],moves=0,done=0,total=parseInt(g.getAttribute("data-total")||"0",10);',
  'function say(t){if(msg)msg.textContent=t;}',
  'function close(a,b){a.classList.remove("on");b.classList.remove("on");open=[];}',
  'function score(){',
  'if(!form)return;',
  'var mv=form.querySelector("#mgmoves"),ei=form.querySelector("#mgeid");',
  'if(mv)mv.value=String(moves);',
  'if(ei)ei.value=String(Date.now())+Math.random().toString(36).slice(2,10);',
  'try{form.submit();}catch(e){}',
  '}',
  'Array.prototype.forEach.call(cards,function(c){',
  'c.addEventListener("click",function(){',
  'if(c.classList.contains("matched")||c.classList.contains("on"))return;',
  'c.classList.add("on");open.push(c);',
  'if(open.length===2){',
  'moves++;',
  'var a=open[0],b=open[1];',
  'if(a.getAttribute("data-p")===b.getAttribute("data-p")){',
  'a.classList.add("matched");b.classList.add("matched");open=[];done++;',
  'if(done>=total){say(tpl.replace("{n}",String(moves)));setTimeout(score,1200);}',
  '}else{setTimeout(function(){close(a,b);},700);}',
  '}}});',
  '});'
].join('');

// CSP 用的 sha256（base64）。跟上面那一行**必须一字不差**。
const GAME_SCRIPT_SHA256 = crypto.createHash('sha256').update(GAME_SCRIPT, 'utf8').digest('base64');

/**
 * 卡面文字（从 i18n 取）：`game_p1_q` / `game_p1_a` … `game_p6_q` / `game_p6_a`。
 * ⛔ 取不到就少一对（不占位、不写「（无）」）—— 跟这个 app 其余地方的规矩一样。
 */
function pairFaces(t) {
  const out = [];
  for (let i = 1; i <= PAIR_COUNT; i++) {
    const q = t['game_p' + i + '_q'];
    const a = t['game_p' + i + '_a'];
    if (!q || !a) continue;
    out.push({ p: i, q: String(q), a: String(a) });
  }
  return out;
}

/** FNV-1a：把日期字符串算成一个稳定的整数种子（同一天 ⇒ 同一顺序）。 */
function hashStr(s) {
  let h = 2166136261 >>> 0;
  const str = String(s == null ? '' : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * 服务端自己算：这一局有几对卡（**不信页面回传的那个**）。
 * @returns {number} 对数（语言包里缺一题就少一对 ⇒ 0）
 */
function pairCount(t) {
  return pairFaces(t).length;
}

/**
 * 那一块（顾客页用）。
 *
 * @param {object} t 语言包
 * @param {object} [opts] { dateKey: 店里那天的 'YYYY-MM-DD'（决定卡面顺序）,
 *                          token: 会员码（有它才有那个「记成绩」的隐藏表单） }
 * @returns {string} HTML（空串＝不渲染）
 */
function block(t, opts) {
  const pairs = pairFaces(t);
  if (!pairs.length) return '';
  // ⭐ 洗牌：卡面顺序用**当天日期**做种子 ⇒ 同一天同一顺序（截图能复现），第二天换一次。
  const seed = hashStr(String((opts && opts.dateKey) || ''));
  const cards = [];
  for (const p of pairs) {
    cards.push({ p: p.p, face: p.q });
    cards.push({ p: p.p, face: p.a });
  }
  let s = seed >>> 0;
  for (let i = cards.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    const tmp = cards[i];
    cards[i] = cards[j];
    cards[j] = tmp;
  }
  const html = cards.map((c) => (
    `<button type="button" class="mgcard" data-p="${c.p}" data-face="${esc(c.face)}">`
    + '<span class="mgfront" aria-hidden="true">?</span>'
    + `<span class="mgback">${esc(c.face)}</span>`
    + '</button>'
  )).join('');
  // ⭐⭐ v0.34.0：那个「记成绩」的隐藏表单 —— 玩完由脚本填上步数再提交。
  //   ⭐ action 是站内绝对路径 ⇒ 经网关时会被自动换算（跟打卡/答题同一套机制）。
  //   ⛔ 没有会员码就不渲染它（没有 token 就没有"这是谁的成绩"）。
  const token = String((opts && opts.token) || '');
  const scoreForm = token ? `
<form id="mgscore" method="post" action="/m/${encodeURIComponent(token)}/score" style="display:none">
  <input type="hidden" name="game" value="memory">
  <input type="hidden" name="pairs" value="${pairs.length}">
  <input type="hidden" name="moves" id="mgmoves" value="0">
  <input type="hidden" name="eid" id="mgeid" value="">
</form>` : '';
  return `
<div class="card">
  <h2>${esc(t.game_title)}</h2>
  <p class="hint">${esc(t.game_hint)}</p>
  <p class="hint">${esc(t.game_score_hint)}</p>
  <div class="mgwrap" id="mgame" data-total="${pairs.length}" data-done="${esc(t.game_done)}">${html}</div>
  <p class="mgmsg" id="mgamemsg"></p>
  ${scoreForm}
</div>`;
}

module.exports = {
  CSS_GAME, GAME_SCRIPT, GAME_SCRIPT_SHA256, PAIR_COUNT, pairFaces, pairCount, block,
};
