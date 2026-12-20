'use strict';
// ⭐⭐⭐ 暖色「液态玻璃」皮肤 —— 2026-11-24 作者要："苹果那种暖色系面包那种颜色，
// 有玻璃轻微反光质感，小店要的是温馨愉快的气氛"。
//
// ⭐ 设计原则（为什么这么改）：
//   ① 颜色：奶油/面包/焦糖那一挂的暖色（#f7ece0 底 + 蜜橘光斑），
//      文字是深棕不是纯黑 —— 纯黑配暖底会显脏，深棕才显温。
//   ② 玻璃：**真的做毛玻璃**（backdrop-filter），背景就是 body 上那层暖光斑
//      ⇒ 卡片后面有东西可模糊，"反光"才立得住。
//      浏览器原生支持，**零出网、零依赖、零图像额度**（光斑是 CSS 渐变画的）。
//   ③ 反光：卡片左上到右下一道**很浅的斜向高光**（linear-gradient，透明度 0.5→0），
//      加上边框上沿一道 1px 内高光 ＝ 苹果那种"玻璃边缘在接光"的感觉。
//   ④ ⛔ 不引外部字体（同前）：零出网，中文必须靠系统字体。
//   ⑤ ⛔ 不改一个字的内容/结构：还是纯 CSS 覆盖，HTML 一个字不动。
//
// ⭐ 开关：`PUNCHCARD_THEME=warm`（默认 `base` ＝ 现在的样子，一行都不变）。

const CSS_WARM = `
/* ── ① 底子：暖奶油底 + 暖光斑（玻璃要模糊的就是这层） ───── */
body{
  background:#f7ece0;color:#43342a;
  font:16.5px/1.6 "Segoe UI",system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  -webkit-text-size-adjust:100%;
  letter-spacing:0;
}
/* 光斑层：fixed 铺满视口，四团暖光（蜜橘/奶黄/蜜桃/焦糖）。
   ⭐ 用 fixed 是为了让长页面滚动时光斑不动 —— 玻璃才有"光在动"的感觉。
   ⭐⭐ 关键是光斑要**有形状**（边缘收得快一点）—— 卡片后面有形状可模糊，
      毛玻璃才看得出来；光斑糊成一团的话，玻璃就等于没做。 */
body::before{
  content:"";position:fixed;inset:-10%;z-index:0;pointer-events:none;
  background:
    radial-gradient(26% 20% at 18% 14%, rgba(255,178,104,.92), rgba(255,178,104,0) 72%),
    radial-gradient(20% 15% at 88% 22%, rgba(255,224,150,.85), rgba(255,224,150,0) 72%),
    radial-gradient(24% 20% at 74% 76%, rgba(255,158,128,.78), rgba(255,158,128,0) 72%),
    radial-gradient(18% 14% at 4% 82%,  rgba(244,186,116,.80), rgba(244,186,116,0) 72%);
}
.wrap{max-width:30rem;margin:0 auto;padding:1.2rem 1.2rem 4rem;position:relative;z-index:1;
  padding-left:calc(1.2rem + env(safe-area-inset-left));
  padding-right:calc(1.2rem + env(safe-area-inset-right));
  padding-bottom:calc(4rem + env(safe-area-inset-bottom));}
::selection{background:rgba(207,122,52,.28)}

/* ── ② 玻璃卡片：半透 + 模糊 + 边缘高光 + 暖阴影 ─────────── */
.card{
  position:relative;overflow:hidden;
  background:rgba(255,252,246,.50);
  -webkit-backdrop-filter:blur(20px) saturate(1.75);
  backdrop-filter:blur(20px) saturate(1.75);
  border:1px solid rgba(255,255,255,.66);border-radius:18px;padding:1.05rem 1.1rem;margin:0 0 .9rem;
  box-shadow:0 14px 34px rgba(150,100,55,.14),0 2px 6px rgba(150,100,55,.07),
             inset 0 1px 0 rgba(255,255,255,.9);
}
/* ⭐ 轻微反光：左上到右下一道很浅的高光带（这就是"玻璃在接光"） */
.card::before{
  content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;
  background:linear-gradient(135deg,rgba(255,255,255,.58) 0%,rgba(255,255,255,.14) 24%,rgba(255,255,255,0) 46%);
}
.card>*{position:relative}
.brand{font-size:1.06rem;font-weight:700;color:#4a382b;margin:0 0 .2rem}
.tagline{margin:0 0 1.5rem;color:#8a7663;font-size:.94rem}
h1{font-size:1.62rem;font-weight:700;color:#3d2f24;margin:0 0 .9rem;line-height:1.25}
h2{font-size:1.08rem;font-weight:700;color:#3d2f24;margin:1.9rem 0 .7rem}
a{color:#a4551d;text-decoration:none}
hr{border:0;border-top:1px solid rgba(190,155,110,.25);margin:2rem 0}
label{display:block;font-size:.9rem;color:#7a6552;margin:0 0 .35rem}
.hint{font-size:.86rem;color:#8a7663;margin:.35rem 0 0;line-height:1.45}
.field{margin:0 0 1rem}
.field:last-child{margin-bottom:0}

/* ── ③ 输入框：半透玻璃，聚焦时一圈暖光 ─────────────────── */
input[type=text],input[type=tel],input[type=password],input[type=number],
input[type=date],input[type=time],textarea,select{
  width:100%;padding:.72rem .85rem;border:1px solid rgba(196,160,115,.5);border-radius:12px;
  font:inherit;font-size:1rem;color:#43342a;letter-spacing:0;
  background:rgba(255,255,255,.74);
  -webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);
  -webkit-appearance:none;appearance:none;
}
input[type=date],input[type=time]{min-height:3rem}
input:focus,textarea:focus,select:focus{
  outline:0;border-color:#cf7a34;box-shadow:0 0 0 4px rgba(207,122,52,.16);
}
input[type=file]{width:100%;padding:.7rem;border:1px solid rgba(196,160,115,.5);border-radius:12px;
  font:inherit;font-size:.92rem;background:rgba(255,255,255,.74);color:#43342a}
.check{display:flex;gap:.7rem;align-items:flex-start;margin:.3rem 0 1rem;font-size:.97rem;color:#43342a}
.check input{width:1.25rem;height:1.25rem;margin:.1rem 0 0;flex:0 0 auto;accent-color:#cf7a34}

/* ── ④ 按钮：主 ＝ 焦糖橘，次 ＝ 玻璃 ────────────────────── */
button{
  width:100%;min-height:3.1rem;padding:.8rem 1rem;border:0;border-radius:13px;
  background:linear-gradient(180deg,#d3762f 0%,#c2651f 100%);color:#fff;
  font-family:inherit;font-size:1.05rem;font-weight:600;line-height:1.3;cursor:pointer;
  box-shadow:0 6px 16px rgba(190,95,30,.26),inset 0 1px 0 rgba(255,255,255,.28);
  transition:filter .12s ease;
}
button:hover{filter:brightness(1.06)}
button:active{filter:brightness(.94)}
button.ghost{
  background:rgba(255,255,255,.55);color:#8a4b18;border:1px solid rgba(255,255,255,.7);
  -webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);
  box-shadow:0 4px 12px rgba(150,100,55,.10),inset 0 1px 0 rgba(255,255,255,.8);
}
button.ghost:hover{background:rgba(255,255,255,.68)}
button.ghost:active{background:rgba(255,255,255,.45)}
button.mini{
  width:auto;min-height:2.15rem;padding:.32rem .72rem;font-size:.92rem;font-weight:600;
  border-radius:10px;background:rgba(207,122,52,.13);color:#a4551d;vertical-align:middle;
  box-shadow:none;border:1px solid rgba(207,122,52,.16);
}
button.mini:hover{background:rgba(207,122,52,.2)}
button.mini:active{background:rgba(207,122,52,.26)}
.btnrow button{flex:1}

/* ── ⑤ 大按钮与动作区 ──────────────────────────────────── */
a.big{
  display:flex;align-items:center;justify-content:center;text-align:center;
  background:linear-gradient(180deg,#d3762f 0%,#c2651f 100%);color:#fff;border-radius:14px;
  padding:.95rem 1rem;font-family:inherit;font-size:1.05rem;font-weight:600;line-height:1.3;
  min-height:3.1rem;text-decoration:none;
  box-shadow:0 8px 20px rgba(190,95,30,.26),inset 0 1px 0 rgba(255,255,255,.28);
}
a.big:hover{filter:brightness(1.06)}
.actions a{
  flex:1;display:flex;align-items:center;justify-content:center;text-align:center;
  background:rgba(255,255,255,.56);color:#8a4b18;border:1px solid rgba(255,255,255,.7);
  border-radius:13px;padding:.85rem 1rem;font-family:inherit;font-size:.97rem;font-weight:600;
  line-height:1.3;min-height:2.9rem;text-decoration:none;
  -webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);
  box-shadow:0 4px 12px rgba(150,100,55,.10),inset 0 1px 0 rgba(255,255,255,.75);
}
.actions a:hover{background:rgba(255,255,255,.68)}
.miniactions{display:inline-flex;gap:.4rem;margin-left:.45rem;vertical-align:middle;flex-wrap:wrap;justify-content:flex-end}
a.minilink{
  display:inline-flex;align-items:center;justify-content:center;
  padding:.4rem .75rem;font-family:inherit;font-size:.92rem;font-weight:600;line-height:1.2;
  border:1px solid rgba(255,255,255,.72);border-radius:10px;
  background:rgba(255,255,255,.56);color:#a4551d;text-decoration:none;white-space:nowrap;
  -webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);
  box-shadow:0 3px 10px rgba(150,100,55,.10),inset 0 1px 0 rgba(255,255,255,.8);
}
a.minilink:hover{background:rgba(255,255,255,.7)}
form.inline{display:inline}

/* ── ⑥ 列表行 / 会员码 / 提示条 ─────────────────────────── */
.kv{
  display:flex;justify-content:space-between;align-items:baseline;gap:1rem;
  padding:.72rem 0;border-bottom:1px solid rgba(190,155,110,.22);font-size:1rem;color:#4a382b;
}
.kv:last-child{border-bottom:0}
.kv b{font-weight:600;text-align:right;word-break:break-all;color:#3d2f24}
.code{
  font:700 2.05rem/1.15 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  letter-spacing:.1em;background:rgba(255,247,233,.82);border:1px dashed rgba(196,155,105,.6);
  border-radius:14px;padding:.9rem;text-align:center;margin:0 0 .7rem;color:#8a4b18;
}
.paylist{margin:.3rem 0 0;padding-left:1.2rem}
.paylist li{margin:.45rem 0;font-size:.98rem;color:#5a4739}
.err{background:rgba(214,99,88,.12);border:1px solid rgba(214,99,88,.32);color:#9c3025;
  border-radius:13px;padding:.75rem .9rem;font-size:.96rem;margin:0 0 .9rem}
.ok{background:rgba(133,176,112,.16);border:1px solid rgba(133,176,112,.36);color:#40692f;
  border-radius:13px;padding:.75rem .9rem;font-size:.96rem;margin:0 0 .9rem}

/* ── ⑦ 店名 / 欢迎词 / 二维码 ───────────────────────────── */
.shopname{font-size:1.6rem;font-weight:700;color:#3d2f24;margin:0 0 .7rem;line-height:1.3;text-align:center}
.shoptext{margin:0 0 .6rem;font-size:1rem;line-height:1.6;color:#5a4739;white-space:pre-wrap}
.greet{background:rgba(255,250,236,.74);border-color:rgba(255,255,255,.6)}
.greet-line{margin:0;font-size:1.05rem;line-height:1.6;color:#43342a}
.greet-more{margin:.5rem 0 0;font-size:.9rem;color:#8a7663}
.qr{text-align:center;margin:.3rem 0 .7rem}
.qr svg,.qr img{width:min(15rem,66vw);height:auto;background:#fff;border:0;border-radius:16px;padding:.8rem;
  box-shadow:0 10px 26px rgba(150,100,55,.18)}

/* ── ⑧ 折叠区 / 页脚 / 那个 π ───────────────────────────── */
details.more{margin-top:.9rem}
details.more>summary{font-size:.92rem;color:#a4551d;cursor:pointer;list-style:revert}
details.more>summary::marker{color:#d59a5f}
.foot{margin-top:2.2rem;color:#94806b;font-size:.82rem;line-height:1.5;text-align:center}
.pimark{margin:2.6rem 0 0;text-align:right;line-height:0;color:#c9b096}
.pimark a{color:#c9b096;opacity:.85}

/* ── ⑨ 兜底：浏览器不支持 backdrop-filter 时，别让字糊在花底上 ─ */
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){
  .card{background:rgba(255,250,242,.95)}
  .actions a,button.ghost,a.minilink{background:rgba(255,250,242,.95)}
  input[type=text],input[type=tel],input[type=password],input[type=number],
  input[type=date],input[type=time],textarea,select{background:#fff}
}
`;

module.exports = { CSS_WARM };
