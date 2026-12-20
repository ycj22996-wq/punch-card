'use strict';

const { TZ_SCRIPT } = require('./time');
// ⭐⭐ 一键复制那一行 JS（v0.13.2）—— CSP 用它自己的 sha256 放行。
const { COPY_SCRIPT } = require('./copy');
// ⭐⭐ 撒花那一行 JS（v0.17.0）—— 同样用 sha256 放行。
//   它只在「顾客页出现撒花」时才做事（别的页面上没有那块，直接走）。
const { CSS_CELEBRATE, CELEBRATE_SCRIPT } = require('./celebrate');
// ⭐⭐ v0.33.0：记忆翻牌那一行 JS（只出现在会员页）—— CSP 同样用 sha256 放行它。
const { GAME_SCRIPT } = require('./minigame');
// ⭐⭐ v0.36.0：反应速度那一行 JS（只出现在会员页）—— CSP 同样用 sha256 放行它。
const { REACTION_SCRIPT } = require('./reaction');
// ⭐⭐⭐ 界面风格（作者 2026-11-24：「这几版都留着吧，在后台做个主体切换的功能，
//   用户自己选择喜欢的 UI 界面」）。
//   base ＝ 现在的样子（**默认，一个字节都不变**）／apple ＝ 冷灰 iOS 风／warm ＝ 暖色液态玻璃风。
//   ⭐ 换皮只是**追加一层 CSS 覆盖**，HTML 结构一个字不动 ⇒ 不碰功能、不碰数据。
//   ⭐ 顾客页也跟着换（跟换界面语言一个道理）—— 店主挑的是自己店里的样子。
//   ⭐ 店主的选择存在 settings 表里（跟着店走，重装还在），不用重启容器就生效。
const { CSS_APPLE } = require('./theme-apple');
const { CSS_WARM } = require('./theme-warm');
const THEMES = { base: '', apple: CSS_APPLE, warm: CSS_WARM };
let currentTheme = 'base';
/** ⛔ 只认白名单里的三个名字 —— 别的值一律当 base（不许把任意字符串拼进 CSS）。 */
function setTheme(name) {
  const k = String(name || '').trim().toLowerCase();
  currentTheme = Object.prototype.hasOwnProperty.call(THEMES, k) ? k : 'base';
  return currentTheme;
}
const themeName = () => currentTheme;

// ⭐ 风格选择器用的三个缩略图（纯 CSS 画的小界面 —— 零出网、零图像额度）。
//   ⭐ 只在设置页那一张卡里出现（由设置页通过 extraCss 传进来）⇒ 别的页面一个字节都不多。
const CSS_SWITCH = `
.uiboxes{display:flex;gap:.55rem;margin-top:.8rem}
.uiboxes form{flex:1;min-width:0}
.uibtn{display:block;width:100%;padding:.5rem .4rem .55rem;border:2px solid transparent;border-radius:14px;
  background:transparent;color:inherit;box-shadow:none;font-family:inherit;cursor:pointer;line-height:1.3}
.uibtn:hover{background:rgba(255,255,255,.5);filter:none}
.uibtn:active{background:rgba(255,255,255,.35);filter:none}
.uibtn-cur{border-color:rgba(207,122,52,.5);background:rgba(255,255,255,.55)}
.uilabel{display:block;font-size:.86rem;font-weight:600;margin-top:.45rem}
.uisw{display:block;position:relative;height:74px;border-radius:11px;overflow:hidden;border:1px solid rgba(0,0,0,.10)}
.uisw .c{position:absolute;left:7px;right:7px;top:7px;height:34px;border-radius:6px}
.uisw .k{position:absolute;left:7px;top:48px;width:54%;height:15px;border-radius:8px}
.uisw .f{position:absolute;left:7px;right:7px;top:48px;height:15px;border-radius:8px;opacity:.4}
.uisw-base{background:#f6f4f0}
.uisw-base .c{background:#fff;border:1px solid #e3ded6}
.uisw-base .k{background:#2b2a27}
.uisw-base .f{background:#f6f4f0;border:1px solid #cfc8bd}
.uisw-apple{background:#f2f2f7}
.uisw-apple .c{background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.06)}
.uisw-apple .k{background:#007aff}
.uisw-apple .f{background:#fff;border:1px solid #e5e5ea}
.uisw-warm{background:#f7ece0}
.uisw-warm::before{content:"";position:absolute;inset:0;
  background:radial-gradient(60% 50% at 20% 8%,rgba(255,178,104,.9),rgba(255,178,104,0) 70%),
             radial-gradient(50% 45% at 92% 28%,rgba(255,224,150,.8),rgba(255,224,150,0) 70%)}
.uisw-warm .c{background:rgba(255,252,246,.5);border:1px solid rgba(255,255,255,.72);
  -webkit-backdrop-filter:blur(6px) saturate(1.7);backdrop-filter:blur(6px) saturate(1.7);
  box-shadow:0 4px 12px rgba(150,100,55,.18)}
.uisw-warm .k{background:linear-gradient(180deg,#d3762f,#c2651f)}
.uisw-warm .f{background:rgba(255,255,255,.75);border:1px solid rgba(196,160,115,.5)}
`;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ⭐⭐ v0.18①：撒花那段样式**只在会员页**。
//   拆成三块拼：CSS_BASE（通用）＋ CSS_CELEBRATE（只有会员页才拼进去）＋ CSS_TOUCH（触屏适配）。
//   ⭐ 会员页拼出来的字节跟 v0.17.0 **一模一样**（撒花那块还在原来的位置）⇒ 一个像素都不变。
//   ⭐ 不拼撒花那块的页面（入会页／隐私页／店员端）＝ **跟 v0.16.2 逐字节一致**。
const CSS_BASE = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#f6f4f0;color:#1c1b19;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%}
.wrap{max-width:34rem;margin:0 auto;padding:1.1rem 1.1rem 3rem}
.brand{font-weight:700;letter-spacing:.02em;font-size:1.05rem;margin:0 0 .15rem}
.tagline{margin:0 0 1.4rem;color:#6b6660;font-size:.92rem}
h1{font-size:1.35rem;margin:0 0 .6rem}
h2{font-size:1.05rem;margin:1.6rem 0 .6rem}
.card{background:#fff;border:1px solid #e3ded6;border-radius:14px;padding:1rem 1.05rem;margin:0 0 .9rem}
label{display:block;font-size:.88rem;color:#55504a;margin:0 0 .3rem}
input[type=text],input[type=tel],input[type=password],input[type=number],input[type=date],input[type=time]{width:100%;padding:.7rem .8rem;border:1px solid #cfc8bd;border-radius:10px;font-size:1rem;background:#fff;color:inherit}
input:focus{outline:2px solid #8a7f6d;outline-offset:1px}
/* ⭐ v0.21.4：只读的值 —— 开发方 Pi 地址（由 app 包下发，店主改不了）。
   看着像个输入框，但它**不是**输入框：改不了、也提交不上去。 */
.readonly{padding:.7rem .8rem;border:1px dashed #cfc8bd;border-radius:10px;background:#f6f4f0;font-size:.95rem;line-height:1.45;color:#2b2a27;word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.field{margin:0 0 .9rem}
.hint{font-size:.82rem;color:#7a746c;margin:.3rem 0 0}
.check{display:flex;gap:.6rem;align-items:flex-start;margin:.2rem 0 .9rem;font-size:.94rem}
.check input{width:1.15rem;height:1.15rem;margin:.15rem 0 0;flex:0 0 auto}
button{width:100%;padding:.8rem 1rem;border:0;border-radius:11px;background:#2b2a27;color:#fff;font-size:1rem;font-weight:600;cursor:pointer}
button.ghost{background:#fff;color:#2b2a27;border:1px solid #cfc8bd}
/* 小按钮：用在列表行里（搜到人以后点一下就记一次到店）—— 不占满整行。 */
button.mini{width:auto;padding:.22rem .55rem;font-size:.78rem;border-radius:8px;vertical-align:middle;font-weight:600}
/* 顾客页上的一排小动作（复制电话 / 保存到通讯录）—— 跟着内容走，不占满整行。 */
.miniactions{display:inline-flex;gap:.35rem;margin-left:.45rem;vertical-align:middle;flex-wrap:wrap;justify-content:flex-end}
a.minilink{display:inline-block;padding:.22rem .55rem;font-size:.78rem;border-radius:8px;border:1px solid #cfc8bd;background:#fff;color:#2b2a27;text-decoration:none;font-weight:600;white-space:nowrap}
form.inline{display:inline}
/* 折叠区：导出/设置这种偶尔才用的，收到最底下，默认不展开。 */
details.more{margin-top:.8rem}
details.more>summary{font-size:.82rem;color:#7a746c;cursor:pointer;list-style:revert}
.btnrow{display:flex;gap:.6rem}
.btnrow button{flex:1}
a{color:#2b2a27}
hr{border:0;border-top:1px solid #e3ded6;margin:1.6rem 0}
.err{background:#fdeceb;border:1px solid #e7b6b2;color:#8a201a;border-radius:10px;padding:.6rem .75rem;font-size:.92rem;margin:0 0 .9rem}
.ok{background:#e9f5ec;border:1px solid #a9d4b5;color:#1d5c2c;border-radius:10px;padding:.6rem .75rem;font-size:.92rem;margin:0 0 .9rem}
.kv{display:flex;justify-content:space-between;gap:1rem;padding:.42rem 0;border-bottom:1px solid #eee9e1;font-size:.93rem}
.kv:last-child{border-bottom:0}
.kv b{font-weight:600;text-align:right;word-break:break-all}
.code{font:700 1.6rem/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.14em;background:#f6f4f0;border:1px dashed #cfc8bd;border-radius:12px;padding:.9rem;text-align:center;margin:0 0 .7rem}
/* ⭐⭐ 三档会员徽章（schema 11）：顾客页上他自己那一档。
   ⛔ 刻意做成**安静的标签**，不是 VIP 牌 —— 三档都不给任何好处，只是一句「这家店怎么记你」。 */
.tier{font-weight:700;font-size:1.32rem;letter-spacing:.01em;padding:.15rem 0 .3rem;color:#8a4b18}
.paylist{margin:.3rem 0 0;padding-left:1.15rem}
.paylist li{margin:.3rem 0;font-size:.95rem}
.greet{background:#fffdf6;border-color:#e6dcc4}
.greet-line{margin:0;font-size:1.03rem;line-height:1.6}
.greet-more{margin:.45rem 0 0;font-size:.88rem;color:#7a746c}
.qr{text-align:center;margin:.2rem 0 .6rem}
.qr svg{width:min(15rem,70vw);height:auto;background:#fff;border:1px solid #e3ded6;border-radius:12px;padding:.5rem}
/* 店主自己传的那张收款码 —— 原样显示，不缩放变形、不叠字。 */
.qr img{width:auto;max-width:min(15rem,70vw);height:auto;background:#fff;border:1px solid #e3ded6;border-radius:12px;padding:.5rem}
/* 藏深的 π 标识：极小、极淡、贴最底下 —— "不仔细看不会注意"。
   ⭐ 它是**纯 CSS/SVG 画的会动的 π**（作者 2026-11-16 拍板：不花图像生成额度）。
      三条线一笔一笔画出来，画完慢慢呼吸 —— 不用图片文件，所以不出网、不占体积。 */
.pimark{margin:2.4rem 0 0;text-align:right;line-height:0;color:#bdb7ae}
.pimark a{color:#bdb7ae;text-decoration:none;display:inline-block;opacity:.8;transition:opacity .25s ease}
.pimark a:focus-visible{opacity:1;outline:2px solid #bdb7ae;outline-offset:4px;border-radius:4px}
.pimark svg{display:block;width:26px;height:26px;overflow:visible}
.pimark path{fill:none;stroke:currentColor;stroke-width:3.4;stroke-linecap:round;stroke-dasharray:64;stroke-dashoffset:64;animation:pi-draw 4.2s cubic-bezier(.45,0,.25,1) infinite}
.pimark .pi-bar{animation-delay:.15s}
.pimark .pi-leg-l{animation-delay:.45s}
.pimark .pi-leg-r{animation-delay:.65s}
@keyframes pi-draw{0%{stroke-dashoffset:64;opacity:.15}32%{stroke-dashoffset:0;opacity:.95}72%{stroke-dashoffset:0;opacity:.8}100%{stroke-dashoffset:64;opacity:.15}}
@media (prefers-reduced-motion:reduce){.pimark path{animation:none;stroke-dashoffset:0;opacity:.85}}
/* ⭐⭐ v0.24.0：店员端的 π 标记 —— 顾客报过 Pi 用户名 ⇒ 一眼看到。
   ⭐ 和顾客页那个 .pimark 是两回事：那个是会动的、藏在最底下、给顾客看；
   这个是**静态的、安静的**、给店员看的（店里那个人到底是不是 Pi 用户）。 */
.pibadge{display:inline-block;vertical-align:-2px;margin-left:.35rem;color:#8a4b18}
.pibadge svg{width:18px;height:16px;overflow:visible}
.pibadge path{fill:none;stroke:currentColor;stroke-width:4.2;stroke-linecap:round}
input[type=file]{width:100%;padding:.55rem .6rem;border:1px solid #cfc8bd;border-radius:10px;font:inherit;font-size:.92rem;background:#fff;color:inherit}
.actions{display:flex;gap:.6rem;margin-top:.4rem}
.actions a{flex:1;text-align:center;text-decoration:none;padding:.7rem 1rem;border:1px solid #cfc8bd;border-radius:11px;background:#fff;font-size:.95rem;font-weight:600}
.foot{margin-top:2rem;color:#8b857d;font-size:.78rem;line-height:1.5}
textarea{width:100%;padding:.7rem .8rem;border:1px solid #cfc8bd;border-radius:10px;font:inherit;font-size:1rem;background:#fff;color:inherit;resize:vertical}
select{width:100%;padding:.7rem .8rem;border:1px solid #cfc8bd;border-radius:10px;font:inherit;font-size:1rem;background:#fff;color:inherit}
/* ⭐⭐ v0.29.0（作者 2026-12-15 10:4x：「店铺名字的显示应该是居中对称」）：
   店名这一行**居中** —— 门面看起来像块招牌，不是左上角吊着一行字。
   ⛔ 只动店名这一行；欢迎词／小店介绍照旧左对齐（读者更好读）。 */
.shopname{font-size:1.3rem;font-weight:700;margin:0 0 .8rem;line-height:1.35;text-align:center}
a.big{display:block;text-align:center;text-decoration:none;padding:.85rem 1rem;border-radius:12px;background:#2b2a27;color:#fff;font-size:1.05rem;font-weight:600}
.shoptext{margin:0 0 .55rem;font-size:.95rem;line-height:1.6;white-space:pre-wrap}
.shoptext:last-child{margin-bottom:0}

`;

/**
 * ⭐⭐ 触屏适配那一段（单独成块：通用 CSS 里不再夹着撒花那套样式）。
 *   ⛔ 里面的红线（不许出现 price/payment/reward/points 等字样）一个字都不能加。
 */
const CSS_TOUCH = `/* ============================================================
   ⭐⭐ 触屏适配（作者 2026-11-24 要求：会员册要能在触屏显示器上操作）
   ------------------------------------------------------------
   判据用 **any-pointer:coarse**（不是 hover:none）：
     · 手机 / 平板                      → 成立
     · 柜台 USB 触屏 ＋ 鼠标（最常见）   → 成立 ← 这就是"触屏显示器"
     · 普通桌面电脑（没接触屏）          → 不成立 ⇒ 页面像素级不变
   ⭐ 所以桌面浏览器看到的还是老样子 —— 已发布的 EN 成片、en-0x 截图、
     商店页一个像素都不受影响；只有真正用手指点的设备才拿到下面这些调整。
   ============================================================ */

/* ① hover 效果只给"真的有鼠标"的设备。
      ⛔ 触屏点完之后 hover 状态会**粘住**（按钮一直保持高亮，看着像坏了）。 */
@media (hover:hover){
  button:hover{background:#1b1a18}
  a.big:hover{background:#1b1a18}
  .pimark a:hover{opacity:1}
}

/* ② 触屏：按下去要有反馈（手指点下去不松手时看不到变化，会以为没点到）。 */
@media (any-pointer:coarse){
  button:active{background:#1b1a18}
  button.ghost:active{background:#efeae3}
  a.big:active{background:#1b1a18}
  a.minilink:active{background:#efeae3}
  summary:active{color:#2b2a27}
}

/* ③ 触屏：把"能点的地方"做到手指够得着（≥48px）。
      ⭐ 之前 mini 小按钮只有约 26px —— 柜台触屏上点错＝**给错人记一次到店**，
        事实卡的「来过 N 次」直接翻倍。这是这次触屏适配的第一优先级。 */
@media (any-pointer:coarse){
  button{min-height:48px}
  button.mini{min-height:48px;padding:.55rem .9rem;font-size:.86rem;border-radius:10px}
  a.minilink{min-height:48px;padding:.55rem .9rem;font-size:.86rem;border-radius:10px;display:inline-flex;align-items:center;justify-content:center}
  .actions a{min-height:48px;display:flex;align-items:center;justify-content:center}
  details.more>summary{min-height:48px;padding:.3rem 0}
  .check input{width:1.6rem;height:1.6rem;margin:.05rem 0 0}
  input[type=text],input[type=tel],input[type=password],input[type=number],input[type=date],input[type=time],textarea,select{min-height:48px}
  .code{font-size:1.9rem;letter-spacing:.16em}
  .qr svg,.qr img{width:min(18rem,64vw)}
}

/* ④ 触屏：长按不要弹"选择/复制"菜单；双击不要有延迟（点一下就该响应）。 */
@media (any-pointer:coarse){
  button,a,summary,label{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
  button,a.big,a.minilink,summary{touch-action:manipulation}
}

/* ⑤ 柜台触屏显示器（横向大屏）：别再是一根窄条 —— 放宽、放大。 */
@media (any-pointer:coarse) and (min-width:900px){
  .wrap{max-width:58rem;padding:1.6rem 1.8rem 4rem}
  body{font-size:18px}
  h1{font-size:1.6rem}
  h2{font-size:1.2rem}
  .card{padding:1.25rem 1.35rem;border-radius:16px}
  .code{font-size:2.2rem}
  .qr svg,.qr img{width:min(22rem,46vw)}
}
`;

/**
 * ⭐ 通用 CSS ＝ CSS_BASE ＋ CSS_TOUCH（**不含撒花**）。
 *   撒花那段只有会员页才拼进去（见 layout 的 celebrate 选项）。
 */
const CSS = CSS_BASE + CSS_TOUCH;

function layout(t, opts) {
  const { title, body, staff = false, extraCss = '', celebrate = false, game = false, reaction = false } = opts;
  // ⭐⭐ 页面里**五行** JS：
  //   ① v0.11.4：读浏览器的时区，写进 cookie。
  //      服务端按这个 cookie 显示所有时间（导出水印、文件名、最后到店…）。
  //      ⛔ 它不发任何请求、不引任何外链 —— app 仍然零出网。
  //      ⛔ 没有它也能用（兜底 UTC）—— 关掉 JS，页面照常工作。
  //      ⚠️ 内容一字都不能改（CSP 用 sha256 白名单放行它）。
  //   ② v0.13.2：一键复制（点「复制」把电话/微信号放进剪贴板）。
  //      ⛔ 同样不发请求、不引外链。⛔ 没有它，复制按钮点了没反应，其余照常。
  //      ⚠️ 内容一字都不能改（CSP 用 sha256 白名单放行它）。
  //   ③ v0.17.0：撒花只撒一次（达成店主福利次数那一页）。
  //      ⛔ 别的页面上没有撒花那块 ⇒ 它直接走，什么都不做。
  //      ⚠️ 内容一字都不能改（CSP 用 sha256 白名单放行它）。
  //   ④ v0.33.0：记忆翻牌（会员页那块游戏；opts.game = true 时才带）。
  //      ⛔ 只做 DOM 操作：卡面文字、总数、结束语都在 data 属性里 ⇒ **脚本字节永远一样**
  //         ⇒ sha256 永远一样 ⇒ 页面内容随便变都不用改白名单。
  //      ⛔ 不发请求、不读 cookie、不存任何东西。
  //      ⚠️ 内容一字都不能改（CSP 用 sha256 白名单放行它）。
  //   ⑤ v0.36.0：反应速度（会员页那块游戏；opts.reaction = true 时才带）。
  //      ⛔ 同样只做 DOM 操作 ＋ 提交那个隐藏表单（记成绩）⇒ 仍然零出网。
  //      ⚠️ 内容一字都不能改（CSP 用 sha256 白名单放行它）。
  // ⭐⭐ v0.18①：这行脚本和它的样式**只出现在会员页**（opts.celebrate = true）。
  //   入会页／隐私页／店员端一个字都不带 ⇒ 那几页跟 v0.16.2 逐字节一致。
  return `<!doctype html>
<html lang="${esc(t.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>${esc(title || t.app_name)}</title>
<style>${celebrate ? CSS_BASE + CSS_CELEBRATE + '\n\n' + CSS_TOUCH : CSS}${THEMES[currentTheme] || ''}${extraCss || ''}</style>
<script>${TZ_SCRIPT}</script>
</head>
<body>
<div class="wrap">
<p class="brand">${esc(t.app_name)}</p>
<p class="tagline">${esc(t.tagline)}</p>
${body}
${staff ? `<hr><form method="post" action="/logout"><button class="ghost" type="submit">${esc(t.logout)}</button></form>` : ''}
</div>
${celebrate ? `<script>${CELEBRATE_SCRIPT}</script>\n` : ''}${game ? `<script>${GAME_SCRIPT}</script>\n` : ''}${reaction ? `<script>${REACTION_SCRIPT}</script>\n` : ''}<script>${COPY_SCRIPT}</script>
</body>
</html>`;
}

/**
 * 店主自己写的那两段（欢迎词 + 小店介绍）—— 顾客第一屏显示。
 * ⭐ 纯函数：数据由调用方取好传进来，view.js 不碰数据库。
 * ⭐ 留空的字段整段不显示 —— 宁可少一行，也不显示「（没写）」那种空话。
 * @param {object} opts { name: 显不显示店名, text: 显不显示欢迎词/介绍 }
 */
function shopBlock(t, info, opts) {
  const o = opts || {};
  const shop = String((info && info.shop) || '').trim();
  const welcome = String((info && info.welcome) || '').trim();
  const intro = String((info && info.intro) || '').trim();
  const parts = [];
  if (o.name !== false && shop) parts.push('<p class="shopname">' + esc(shop) + '</p>');
  if (o.text !== false) {
    if (welcome) parts.push('<p class="shoptext">' + esc(welcome) + '</p>');
    if (intro) parts.push('<p class="shoptext">' + esc(intro) + '</p>');
  }
  if (!parts.length) return '';
  return '<div class="card">\n  ' + parts.join('\n  ') + '\n</div>';
}

/**
 * ⭐⭐ 店主须知（作者 2026-11-22 要的）。
 *
 * 为什么要有这一屏：自托管 = 顾客名单落在**店主自己那台机器**上，
 * 没人替店主擦屁股。所以「这份名单谁负责」必须在**装完工具、还没开始记顾客**的时候讲清楚。
 * 落点：/setup（装完后的第一屏，一次性）＋ /staff/owner-notice（设置页随时回看）。
 *
 * ⛔ 写这三条的纪律（同 lib/privacy.js）：
 *   ① **只写代码里真的发生的事** —— app 零出网；店员端能看联系方式；
 *      导出默认不带联系方式（设置页勾了才带），带出来是明文；只有勾了
 *      「同意被联系」的顾客才会进召回名单。哪一天代码变了，这段也得跟着改。
 *   ② **不替顾客承诺，也不替店主背书** —— 不写「绝对安全」「永不泄露」。
 *   ③ 文案放**语言包**里（不在这个文件硬写）⇒ 自检脚本的禁词扫描扫得到它。
 *
 * @param {object} t 翻译函数/对象
 */
function ownerNotice(t) {
  return `
<div class="card">
  <h2>${esc(t.setup_notice_title)}</h2>
  <p class="hint">${esc(t.setup_notice_sub)}</p>
  <ul class="paylist">
    <li>${esc(t.setup_notice_1)}</li>
    <li>${esc(t.setup_notice_2)}</li>
    <li>${esc(t.setup_notice_3)}</li>
  </ul>
  <p class="hint">${esc(t.setup_notice_foot)}</p>
</div>`;
}

module.exports = { layout, esc, CSS, CSS_SWITCH, shopBlock, ownerNotice, setTheme, themeName };
