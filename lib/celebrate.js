'use strict';

// ===================================================================
// 达成店主福利次数时的撒花（作者 2026-11-27：「到了后会有动画庆祝的功能」）
// ===================================================================
//
// ⭐⭐ **纯 CSS 画的** —— 没有图片文件、没有外链、没有请求、不出网。
//   ⭐ 不烧图像生成额度（作者定的规矩：会动的图默认用 CSS/SVG 画）。
//
// ⭐⭐ **只在「到店次数恰好等于店主设的次数」那一页出现** ——
//   记完那一次就过了点，之后再打开不再撒（不是每次到店都撒）。
//
// ⭐⭐ **顾客开了「减弱动态效果」时整块不出现** ——
//   内容（达成那句话）照旧在页面上，只是不动。
//
// ⭐ 「只撒一次」用**顾客自己手机上的一个本地标记**实现：
//   键 = sha256(会员码|次数) 的前 16 位 ⇒ 不可反推会员码。
//   ⛔ 这个标记**只在顾客自己的浏览器里**（localStorage），
//      店里的机器不存、服务端不存、别的顾客看不到 ⇒ 隐私口径不用改。
//   ⛔ 万一浏览器不让用 localStorage（隐私模式），撒花照旧播，只是不去重。
//
// ===================================================================

const crypto = require('crypto');

/**
 * 撒花的样式 —— 追加在全局 CSS 里（跟那个会呼吸的 π 标识一个做法）。
 *
 * ⛔ 触屏适配那一段之后有红线扫描（不许出现 price/payment/reward/points 等字样），
 *    所以这段放在**触屏适配之前**，并且类名里也不出现那些词。
 */
const CSS_CELEBRATE = `
/* ============================================================
   达成店主福利次数时的撒花（纯 CSS，零图像额度、零出网）
   ------------------------------------------------------------
   ⭐ 只在「到店次数**恰好**等于店主设的次数」那一页出现。
   ⭐ 顾客开了「减弱动态效果」时整块不出现 —— 内容还在。
   ============================================================ */
.mbcel{position:fixed;inset:0;margin:0;padding:0;overflow:hidden;pointer-events:none;z-index:60}
.mbcel i{position:absolute;top:-18px;left:var(--x,50%);width:7px;height:12px;border-radius:2px;background:var(--c,#e2574c);opacity:0;
  animation:mbcel-fall var(--t,2.8s) cubic-bezier(.32,.62,.42,1) var(--d,0s) forwards}
.mbcel i.round{width:8px;height:8px;border-radius:50%}
.mbcel b{position:absolute;left:var(--x,50%);top:var(--y,38%);width:9px;height:9px;border-radius:50%;background:var(--c,#f0a94c);opacity:0;
  animation:mbcel-burst var(--t,1.2s) cubic-bezier(.2,.7,.3,1) var(--d,0s) forwards}
.mbcel i.ring{top:var(--y,38%);left:var(--x,50%);width:120px;height:120px;margin:-60px 0 0 -60px;background:none;border-radius:50%;
  border:2px solid rgba(226,87,76,.5);animation:mbcel-ring 1.5s cubic-bezier(.2,.7,.3,1) forwards}
@keyframes mbcel-fall{
  0%{opacity:0;transform:translate3d(0,-24px,0) rotate(0deg)}
  10%{opacity:1}
  72%{opacity:1}
  100%{opacity:0;transform:translate3d(var(--dx,0px),102vh,0) rotate(var(--r,300deg))}}
@keyframes mbcel-burst{
  0%{opacity:0;transform:translate(-50%,-50%) scale(.3)}
  25%{opacity:1}
  100%{opacity:0;transform:translate(calc(-50% + var(--dx,0px)),calc(-50% + var(--dy,0px))) scale(1)}}
@keyframes mbcel-ring{
  0%{opacity:.7;transform:scale(.2)}
  100%{opacity:0;transform:scale(2.1)}}
@media (prefers-reduced-motion:reduce){.mbcel{display:none}}
`;

/**
 * 页面里跑的那**一行** JS —— CSP 用哈希放行它（跟时区那行、复制那行一个做法）。
 *
 * 它只做三件事：
 *   ① 找到撒花那块（找不到就直接走 —— 别的页面没有这块，不会有副作用）；
 *   ② 这个顾客这个次数已经撒过 ⇒ 把那块删掉（不重播）；
 *   ③ 撒完 4.2 秒把那块删掉（不留残影，也不挡着页面）。
 *
 * ⛔ 不发任何请求、不引任何外链 ⇒ app 仍然**零出网**。
 * ⛔ 没有它也能看：撒花照旧播，只是每次打开都播一遍。
 */
const CELEBRATE_SCRIPT = [
  '(function(){',
  'var b=document.getElementById("mbcel");',
  'if(!b)return;',
  'var k=b.getAttribute("data-k");',
  'if(k){var s=false;try{s=localStorage.getItem(k)!=null;}catch(e){}',
  'if(s){b.parentNode.removeChild(b);return;}',
  'try{localStorage.setItem(k,"1");}catch(e){}}',
  'setTimeout(function(){if(b&&b.parentNode)b.parentNode.removeChild(b);},4200);',
  '})();'
].join('');

// CSP 用的 sha256（base64）。跟上面那一行**必须一字不差**。
const CELEBRATE_SCRIPT_SHA256 = crypto.createHash('sha256').update(CELEBRATE_SCRIPT, 'utf8').digest('base64');

/**
 * 落下来的纸片。
 * ⭐ 位置/延迟/颜色都是**写死的** —— 每次打开长得一样（不随机 ⇒ 截图能复现、验收能断言）。
 * x=横向位置%　delay=延迟秒　dur=落一遍几秒　c=颜色　dx=横向飘移　rot=转多少度　round=是不是圆片
 */
const RIBBONS = [
  [3, 0.00, 2.90, '#e2574c', 26, 340, 0],
  [7, 0.35, 3.30, '#f0a94c', -18, 420, 1],
  [11, 0.12, 2.60, '#5b8fd6', 34, 260, 0],
  [16, 0.55, 3.50, '#6fae73', -26, 480, 0],
  [20, 0.22, 2.75, '#b07fd0', 16, 300, 1],
  [24, 0.68, 3.10, '#f2d06b', -32, 380, 0],
  [28, 0.05, 2.95, '#e2574c', 22, 240, 0],
  [32, 0.42, 3.40, '#f0a94c', -20, 460, 0],
  [36, 0.18, 2.55, '#5b8fd6', 30, 320, 1],
  [40, 0.75, 3.25, '#6fae73', -14, 280, 0],
  [44, 0.28, 2.85, '#b07fd0', 28, 400, 0],
  [48, 0.08, 3.05, '#f2d06b', -24, 360, 0],
  [52, 0.48, 2.65, '#e2574c', 18, 440, 1],
  [56, 0.15, 3.35, '#f0a94c', -30, 300, 0],
  [60, 0.62, 2.70, '#5b8fd6', 26, 400, 0],
  [64, 0.32, 3.15, '#6fae73', -18, 260, 0],
  [68, 0.02, 2.90, '#b07fd0', 32, 380, 1],
  [72, 0.58, 3.45, '#f2d06b', -22, 320, 0],
  [76, 0.25, 2.60, '#e2574c', 20, 460, 0],
  [80, 0.85, 3.00, '#f0a94c', -28, 280, 0],
  [84, 0.10, 3.30, '#5b8fd6', 24, 420, 1],
  [88, 0.45, 2.75, '#6fae73', -16, 340, 0],
  [92, 0.20, 3.20, '#b07fd0', 30, 240, 0],
  [96, 0.70, 2.60, '#f2d06b', -20, 400, 0],
  [50, 0.90, 3.60, '#e2574c', 0, 300, 0],
  [15, 1.00, 3.80, '#f0a94c', 12, 360, 0],
  [65, 1.10, 3.90, '#6fae73', -12, 300, 0],
];

/**
 * 从中间炸开的那一圈小点。
 * dx/dy=从中心往外飞多远（像素）　delay=晚几秒炸　dur=炸一遍几秒　c=颜色
 */
const BURSTS = [
  [-70, -46, 0.02, 1.05, '#f0a94c'],
  [66, -52, 0.06, 1.15, '#e2574c'],
  [-88, 4, 0.10, 1.25, '#5b8fd6'],
  [92, 10, 0.14, 1.10, '#6fae73'],
  [-40, -78, 0.18, 1.30, '#b07fd0'],
  [46, -84, 0.22, 1.20, '#f2d06b'],
  [-108, 44, 0.26, 1.35, '#f0a94c'],
  [112, 38, 0.30, 1.15, '#e2574c'],
  [-24, -96, 0.34, 1.40, '#5b8fd6'],
  [30, -100, 0.38, 1.25, '#6fae73'],
  [-120, -6, 0.42, 1.20, '#b07fd0'],
  [118, -2, 0.46, 1.30, '#f2d06b'],
];

/**
 * 「只撒一次」的本地标记键。
 * ⭐ 用 sha256 而不是会员码本身 —— localStorage 里不留能直接用的会员码。
 */
function celebrationKey(token, target) {
  const t = String(token || '').trim();
  const n = Number(target);
  if (!t || !Number.isFinite(n)) return '';
  return 'mb_cel_v1_' + crypto.createHash('sha256').update(t + '|' + n, 'utf8').digest('hex').slice(0, 16);
}

/**
 * 撒花那一块（顾客页用）。
 *
 * @param {object} opts { token: 会员码（用来算去重标记，可以不给）, target: 店主设的次数 }
 * @returns {string} HTML（空串＝不撒）
 */
function burst(opts) {
  const o = opts || {};
  const key = celebrationKey(o.token, o.target);
  const ribbons = RIBBONS.map((r) => `<i class="${r[6] ? 'round' : ''}" style="--x:${r[0]}%;--t:${r[2]}s;--d:${r[1]}s;--c:${r[3]};--dx:${r[4]}px;--r:${r[5]}deg"></i>`).join('');
  const bursts = BURSTS.map((b) => `<b style="--x:50%;--y:38%;--dx:${b[0]}px;--dy:${b[1]}px;--t:${b[3]}s;--d:${b[2]}s;--c:${b[4]}"></b>`).join('');
  return `<div class="mbcel" id="mbcel"${key ? ` data-k="${key}"` : ''} aria-hidden="true">`
    + `<i class="ring" style="--x:50%;--y:38%"></i>`
    + ribbons + bursts
    + `</div>`;
}

module.exports = { CSS_CELEBRATE, CELEBRATE_SCRIPT, CELEBRATE_SCRIPT_SHA256, celebrationKey, burst };
