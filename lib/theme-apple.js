'use strict';
// ⭐⭐ 苹果（iOS）风格皮肤 —— 2026-11-24 作者要"来一版苹果 UI 风格"。
//
// ⭐ 设计原则（为什么这么改，而不是照抄某家）：
//   ① 拿走 iOS 的**排版与留白**：大标题、17px 正文、细分隔线、圆角卡片、大量留白；
//   ② 拿走 iOS 的**控件形态**：主按钮＝系统蓝填充，次级＝浅灰/淡蓝填充，发散链接＝蓝色文字；
//   ③ 但**不做毛玻璃**：app 的 CSP 是 default-src 'none'（零出网），页面上也没有内容压在卡片下面
//      ⇒ backdrop-filter 根本看不见东西，只白费性能。
//   ④ ⛔ **不引外部字体**（同样因为零出网）：字体栈用系统字体，Mac/iPad 上是真 SF，
//      Windows 上回落到 Segoe UI，观感依然干净。
//
// ⭐ 这一层只是**追加在基础 CSS 后面的一串覆盖** ⇒ HTML 结构一个字不用动。
// ⭐ 开关：`PUNCHCARD_THEME=apple`（默认 `base` ＝ 现在的样子，一行都不变）。

const CSS_APPLE = `
/* ── ① 底子：字体、颜色、留白 ───────────────────────────── */
body{
  background:#f2f2f7;color:#1c1c1e;
  font:17px/1.47 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  -webkit-text-size-adjust:100%;
  letter-spacing:-0.01em;
}
.wrap{max-width:30rem;margin:0 auto;padding:1.25rem 1.25rem 4rem;
  padding-left:calc(1.25rem + env(safe-area-inset-left));
  padding-right:calc(1.25rem + env(safe-area-inset-right));
  padding-bottom:calc(4rem + env(safe-area-inset-bottom));}
.brand{font-size:1.05rem;font-weight:600;letter-spacing:-0.01em;color:#1c1c1e;margin:0 0 .2rem}
.tagline{margin:0 0 1.5rem;color:#8e8e93;font-size:.94rem;letter-spacing:0}
h1{font-size:1.75rem;font-weight:700;letter-spacing:-0.025em;margin:0 0 .9rem;color:#1c1c1e}
h2{font-size:1.06rem;font-weight:600;letter-spacing:-0.015em;margin:1.9rem 0 .7rem;color:#1c1c1e}
a{color:#007aff;text-decoration:none}
hr{border:0;border-top:1px solid #c6c6c8;margin:2rem 0}

/* ── ② 卡片：白底、圆角、几乎不用边框 ─────────────────── */
.card{
  background:#fff;border:0;border-radius:16px;padding:1.05rem 1.1rem;margin:0 0 .8rem;
  box-shadow:0 1px 3px rgba(0,0,0,.05),0 1px 2px rgba(0,0,0,.03);
}
label{display:block;font-size:.9rem;color:#6e6e73;margin:0 0 .35rem;letter-spacing:0}
.hint{font-size:.86rem;color:#8e8e93;margin:.35rem 0 0;line-height:1.4}
.field{margin:0 0 1rem}
.field:last-child{margin-bottom:0}

/* ── ③ 输入框：iOS 的填充框 ─────────────────────────── */
input[type=text],input[type=tel],input[type=password],input[type=number],
input[type=date],input[type=time],textarea,select{
  width:100%;padding:.72rem .85rem;border:1px solid #e5e5ea;border-radius:12px;
  font:inherit;font-size:1rem;background:#fff;color:#1c1c1e;letter-spacing:-0.01em;
  -webkit-appearance:none;appearance:none;
}
input[type=date],input[type=time]{min-height:3rem}
input:focus,textarea:focus,select:focus{
  outline:0;border-color:#007aff;box-shadow:0 0 0 4px rgba(0,122,255,.16);
}
input[type=file]{width:100%;padding:.7rem;border:1px solid #e5e5ea;border-radius:12px;
  font:inherit;font-size:.92rem;background:#fff;color:#1c1c1e}
.check{display:flex;gap:.7rem;align-items:flex-start;margin:.3rem 0 1rem;font-size:.97rem;color:#1c1c1e}
.check input{width:1.25rem;height:1.25rem;margin:.1rem 0 0;flex:0 0 auto;accent-color:#007aff}

/* ── ④ 按钮：主 ＝ 系统蓝，次 ＝ 淡色填充 ─────────────── */
button{
  width:100%;min-height:3.1rem;padding:.8rem 1rem;border:0;border-radius:12px;
  background:#007aff;color:#fff;font-family:inherit;font-size:1.06rem;font-weight:600;line-height:1.3;
  letter-spacing:-0.01em;cursor:pointer;box-shadow:none;
  transition:background .12s ease;
}
button:hover{background:#0a84ff}
button:active{background:#0062cc}
button.ghost{background:rgba(120,120,128,.12);color:#007aff}
button.ghost:hover{background:rgba(120,120,128,.2)}
button.ghost:active{background:rgba(120,120,128,.28)}
button.mini{
  width:auto;min-height:2.15rem;padding:.32rem .7rem;font-size:.92rem;font-weight:600;
  border-radius:10px;background:rgba(0,122,255,.12);color:#007aff;vertical-align:middle;
}
button.mini:hover{background:rgba(0,122,255,.2)}
button.mini:active{background:rgba(0,122,255,.28)}
.btnrow button{flex:1}

/* ── ⑤ 大按钮：首页那三个入口 ─────────────────────────── */
a.big{
  display:flex;align-items:center;justify-content:center;
  background:#007aff;color:#fff;border-radius:14px;padding:.95rem 1rem;
  font-family:inherit;font-size:1.06rem;font-weight:600;line-height:1.3;letter-spacing:-0.01em;
  min-height:3.1rem;text-align:center;text-decoration:none;
}
a.big:hover{background:#0a84ff}
.actions a{
  flex:1;display:flex;align-items:center;justify-content:center;
  background:rgba(0,122,255,.1);color:#007aff;border:0;border-radius:12px;
  padding:.85rem 1rem;font-family:inherit;font-size:.97rem;font-weight:600;line-height:1.3;min-height:2.9rem;text-decoration:none;
}
.actions a:hover{background:rgba(0,122,255,.18)}
.miniactions{display:inline-flex;gap:.4rem;margin-left:.4rem;vertical-align:middle;flex-wrap:wrap;justify-content:flex-end}
a.minilink{
  display:inline-flex;align-items:center;justify-content:center;
  padding:.4rem .75rem;font-family:inherit;font-size:.92rem;font-weight:600;line-height:1.2;
  border:0;border-radius:10px;background:rgba(0,122,255,.1);color:#007aff;
  text-decoration:none;white-space:nowrap;
}
a.minilink:hover{background:rgba(0,122,255,.2)}
form.inline{display:inline}

/* ── ⑥ 列表行（事实卡那几行） ─────────────────────────── */
.kv{
  display:flex;justify-content:space-between;align-items:baseline;gap:1rem;
  padding:.72rem 0;border-bottom:1px solid #e5e5ea;font-size:1rem;color:#1c1c1e;
}
.kv:last-child{border-bottom:0}
.kv b{font-weight:600;text-align:right;word-break:break-all;color:#1c1c1e}
.code{
  font:700 2.1rem/1.15 -apple-system,BlinkMacSystemFont,"SF Pro Display",ui-monospace,monospace;
  letter-spacing:.1em;background:transparent;border:0;padding:.9rem 0 .7rem;text-align:center;color:#007aff;
}
.paylist{margin:.3rem 0 0;padding-left:1.2rem}
.paylist li{margin:.45rem 0;font-size:.98rem;color:#3a3a3c}
.err{background:rgba(255,59,48,.1);border:0;color:#d70015;border-radius:12px;padding:.75rem .9rem;font-size:.96rem;margin:0 0 .9rem}
.ok{background:rgba(52,199,89,.12);border:0;color:#248a3d;border-radius:12px;padding:.75rem .9rem;font-size:.96rem;margin:0 0 .9rem}

/* ── ⑦ 页面上的店名／欢迎词 ───────────────────────────── */
.shopname{font-size:1.65rem;font-weight:700;letter-spacing:-0.025em;margin:0 0 .7rem;color:#1c1c1e;text-align:center}
.shoptext{margin:0 0 .6rem;font-size:1rem;line-height:1.55;color:#3a3a3c;white-space:pre-wrap}
.greet{background:#fffdf6;box-shadow:0 1px 3px rgba(0,0,0,.05)}
.greet-line{margin:0;font-size:1.05rem;line-height:1.55;color:#1c1c1e}
.greet-more{margin:.5rem 0 0;font-size:.9rem;color:#8e8e93}

/* ── ⑧ 二维码 ─────────────────────────────────────────── */
.qr{text-align:center;margin:.3rem 0 .7rem}
.qr svg,.qr img{width:min(15rem,66vw);height:auto;background:#fff;border:0;border-radius:16px;padding:.8rem;
  box-shadow:0 1px 3px rgba(0,0,0,.06)}

/* ── ⑨ 折叠区与页脚 ───────────────────────────────────── */
details.more{margin-top:.9rem}
details.more>summary{font-size:.92rem;color:#007aff;cursor:pointer;list-style:revert;letter-spacing:0}
.foot{margin-top:2.2rem;color:#8e8e93;font-size:.82rem;line-height:1.5;text-align:center}

/* ── ⑩ 那个藏深的 π（保持很淡，但改成 iOS 的细线） ─────── */
.pimark{margin:2.6rem 0 0;text-align:right;line-height:0;color:#c7c7cc}
.pimark a{color:#c7c7cc;opacity:.85}
.pimark svg{width:24px;height:24px}
.pimark path{stroke-width:3}
`;

module.exports = { CSS_APPLE };
