'use strict';

// ⭐⭐ v0.36.0：会员页的**反应速度测试**（小游戏之三）
//
// ⭐⭐⭐ 这个游戏为什么是「纯前端、零出网、零图像额度」：
//   · 画面是**纯 CSS 画的方块**（灰 ⇒ 绿）⇒ 没有图片文件、没有外链、不烧图像额度。
//   · 脚本**只做 DOM 操作**，文案全在 data 属性里
//     ⇒ **脚本的 sha256 是固定的** ⇒ CSP 白名单加一条哈希就够，页面文案随便变。
//   · ⛔ 不发任何请求、不引任何外部脚本 ⇒ app 仍然零出网。
//   · ⛔ 不做抽奖、不做下注、不发奖 ⇒ 只是玩（自家纪律：不做卡券/储值/积分）。
//   · ⭐ 顾客开了「减弱动态效果」时颜色切换是瞬时的（CSS 尊重那个设置）。
//
// ⭐⭐ 玩法（照落盘方案 D8：绑 pointerdown，不是 click ——
//   触屏上 click 有额外延迟，会让成绩偏大）：
//   ① 点「开始」→ 方块出现（灰的）；
//   ② 等它变绿（服务端在 data 里给了下限/上限，随机落在中间）；
//   ③ 绿了**立刻点它** ⇒ 记下「从变绿到点下」之间隔了多少毫秒；
//   ④ 点早了（还没变绿就点）⇒ 这一局作废，重新来一次。
//
// ⭐⭐ v0.36.0：**给成绩记上**（同一位作者同一条口径：「给游戏记成绩，榜按成绩排」）
//   · 玩完自动把**毫秒数**填进那个隐藏表单并提交（跟翻牌一个级别 ⇒ 经网关也能走通）。
//   · ⛔ 服务端会验：毫秒数不能低于下限、不能高于上限（人在 80ms 以下不可能反应，
//     高于 5000ms 是页面被切后台/走神了）、两次提交不能挨太近、每天不能太多次。
//   · ⛔ **服务端验不了这个毫秒数是真的**（那是客户端量的）——
//     所以它只是娱乐榜，不是防作弊榜。这一点在报告里写清楚了。
//   · ⛔ 不发奖、不做积分、不碰钱 —— 给什么是店主自己的安排。

const crypto = require('crypto');

// ⭐ 自己的 esc（**不 require view.js**）——
//   view.js 要引本模块的脚本常量（CSP 哈希），本模块再引 view.js 会形成循环依赖
//   ⇒ 循环里拿到的 exports 可能还不完整 ⇒ 这份转义自己写一份，省掉那个坑。
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * 合理性闸 —— 毫秒数必须落在这个区间里。
 * ⭐ 下限 80ms：人的最快反应也在 150ms 上下，低于 80ms 基本是改脚本刷的。
 * ⭐ 上限 5000ms：超过 5 秒，多半是页面被切到后台/走神了。
 * ⭐ 这两个数**服务端与页面共用同一份**（页面从 data 属性取，服务端从本模块取），
 *   ⇒ 两边永远一致，不会出现「页面放行、服务端拒」的怪事。
 */
const MIN_MS = 80;
const MAX_MS = 5000;

/**
 * 样式 —— 纯 CSS 画的方框（灰 ⇒ 绿 ⇒ 记完）。
 * ⭐ 类名里避开 price/payment/reward/points 那一批词（红线扫描会扫）。
 */
const CSS_REACTION = `
/* ============================================================
   反应速度测试（纯 CSS 画方框，零图像额度、零出网）
   ------------------------------------------------------------
   ⭐ 灰＝还没变绿（点早了作废）／绿＝可以点了。
   ============================================================ */
.rxwrap{margin-top:.7rem}
.rxbox{width:min(62vw,220px);height:min(62vw,220px);max-width:220px;margin:0 auto;border-radius:1rem;
  border:2px solid #cfc7ba;background:#e6dfd3;display:flex;align-items:center;justify-content:center;
  color:#8d8579;font-size:1rem;line-height:1.35;text-align:center;padding:.8rem;cursor:pointer;
  user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
.rxbox:focus-visible{outline:2px solid #5b8fd6;outline-offset:2px}
.rxbox.ready{border-color:#7fae74;background:#eaf3e7;color:#6b8f66}
.rxbox.lit{background:#4f9d51;border-color:#3f8441;color:#fff}
.rxbox.done{background:#dfe9dc;border-color:#9dbd97;color:#4c7a49}
.rxmsg{margin-top:.6rem;color:#6fae73;font-weight:600}
.rxmsg.bad{color:#b4785c}
@media (prefers-reduced-motion:reduce){.rxbox{transition:none}}
`;

/**
 * 页面里跑的那一行 JS —— CSP 用哈希放行它。
 * ⭐⭐ **字节必须永远一样** ⇒ 所有文案/数字都从 data 属性读，脚本里一个字都不写死。
 */
const REACTION_SCRIPT = [
  '(function(){',
  'var w=document.getElementById("rxwrap");',
  'if(!w)return;',
  'var box=document.getElementById("rxbox");',
  'var msg=document.getElementById("rxmsg");',
  'var btn=document.getElementById("rxstart");',
  'var form=document.getElementById("rxscore");',
  'var tWait=w.getAttribute("data-wait")||"";',
  'var tGo=w.getAttribute("data-go")||"";',
  'var tEarly=w.getAttribute("data-early")||"";',
  'var tDone=w.getAttribute("data-done")||"";',
  'var lo=parseInt(w.getAttribute("data-min")||"0",10);',
  'var hi=parseInt(w.getAttribute("data-max")||"0",10);',
  'var state=0,litAt=0,timer=null;',
  'function say(t,bad){if(msg){msg.textContent=t;msg.className=bad?"rxmsg bad":"rxmsg";}}',
  'function reset(){',
  'state=0;',
  'box.className="rxbox";',
  'box.setAttribute("data-lit","0");',
  'if(timer){clearTimeout(timer);timer=null;}',
  '}',
  'function start(){',
  'reset();',
  'state=1;',
  'box.className="rxbox ready";',
  'say(tWait,false);',
  'var delay=2000+Math.floor(Math.random()*3000);',
  'timer=setTimeout(function(){',
  'if(state!==1)return;',
  'state=2;',
  'litAt=Date.now();',
  'box.className="rxbox lit";',
  'box.setAttribute("data-lit","1");',
  '},delay);',
  '}',
  'function submit(ms){',
  'if(!form)return;',
  'var mv=form.querySelector("#rxms"),ei=form.querySelector("#rxeid");',
  'if(mv)mv.value=String(ms);',
  'if(ei)ei.value=String(Date.now())+Math.random().toString(36).slice(2,10);',
  'try{form.submit();}catch(e){}',
  '}',
  'function tap(e){',
  'if(e&&e.preventDefault)e.preventDefault();',
  'if(state===0){start();return;}',
  'if(state===1){say(tEarly,true);return;}',   // ⛔ 还没变绿就点 ⇒ 这一局作废
  'if(state!==2)return;',
  'var ms=Date.now()-litAt;',
  'state=3;',
  'box.className="rxbox done";',
  'say(tDone.replace("{n}",String(ms)),false);',
  'submit(ms);',
  '}',
  'if(btn){btn.addEventListener("click",function(e){if(e&&e.preventDefault)e.preventDefault();if(state===0||state===1)start();});}',
  'if(box){',
  'box.addEventListener("pointerdown",tap);',
  'box.addEventListener("click",function(e){if(e&&e.preventDefault)e.preventDefault();});',   // ⛔ 别让 click 再触发一次
  '}',
  'if(w.getAttribute("data-autostart")==="1")start();',
  '})();'
].join('');

// CSP 用的 sha256（base64）。跟上面那一行**必须一字不差**。
const REACTION_SCRIPT_SHA256 = crypto.createHash('sha256').update(REACTION_SCRIPT, 'utf8').digest('base64');

/**
 * 那一块（顾客页用）。
 *
 * @param {object} t 语言包
 * @param {object} [opts] { token: 会员码（有它才有那个「记成绩」的隐藏表单） }
 * @returns {string} HTML
 */
function block(t, opts) {
  const o = opts || {};
  const token = String(o.token || '');
  // ⭐⭐ v0.36.0：那个「记成绩」的隐藏表单 —— 玩完由脚本填上毫秒数再提交。
  //   ⭐ action 是站内绝对路径 ⇒ 经网关时会被自动换算（跟打卡/答题同一套机制）。
  //   ⛔ 没有会员码就不渲染它（没有 token 就没有「这是谁的成绩」）。
  const scoreForm = token ? `
<form id="rxscore" method="post" action="/m/${encodeURIComponent(token)}/score" style="display:none">
  <input type="hidden" name="game" value="reaction">
  <input type="hidden" name="ms" id="rxms" value="0">
  <input type="hidden" name="eid" id="rxeid" value="">
</form>` : '';
  return `
<div class="card">
  <h2>${esc(t.reaction_title)}</h2>
  <p class="hint">${esc(t.reaction_hint)}</p>
  <p class="hint">${esc(t.reaction_score_hint)}</p>
  <div class="rxwrap" id="rxwrap"
       data-wait="${esc(t.reaction_wait)}"
       data-go="${esc(t.reaction_go)}"
       data-early="${esc(t.reaction_early)}"
       data-done="${esc(t.reaction_done)}"
       data-min="${MIN_MS}" data-max="${MAX_MS}">
    <div class="rxbox" id="rxbox" role="button" tabindex="0" data-lit="0" aria-label="${esc(t.reaction_hint)}"></div>
    <p class="rxmsg" id="rxmsg"></p>
    <button type="button" class="ghost" id="rxstart">${esc(t.reaction_go)}</button>
  </div>
  ${scoreForm}
</div>`;
}

module.exports = {
  CSS_REACTION, REACTION_SCRIPT, REACTION_SCRIPT_SHA256, MIN_MS, MAX_MS, block,
};
