'use strict';

/**
 * 服务条款（公开页 /terms 的正文）。
 *
 * ⭐ 为什么放在独立的模块里，而不是塞进 i18n 语言包：
 *   这是**一整篇有法律含义的文档**，不是一句 UI 文案 —— 改它要能一眼看出改了什么
 *   （理由同 lib/privacy.js）。
 *
 * ⚠️ 写这份东西的三条纪律：
 *   ① **只写代码里真的发生的事** —— app 零出网、零账号、零消息发送、
 *      **完全不碰钱**（app 内没有任何收付、计价、兑换、券的逻辑）、
 *      数据只在店主自己那台设备上。
 *   ② **不替顾客承诺，也不替店主背书** —— 条款是"边界"，不是"保证"。
 *   ③ **禁词**（《上架清单》§4.2 权威表）：这一页是**公开页**、会被评委读到
 *      ⇒ 不出现 payment / pay / cash / coin / menu / ordering / earn / rewards /
 *      points / cart / checkout / cloud / hosted / first / the only / the best /
 *      commission / referral / affiliate / approved / compliant / licensed …
 *      中文同样避开「金额／币价／推广／返佣／佣金／第一／唯一／最好／保证／稳赚」。
 *      ⭐ 说"app 不碰钱"时用 **money** 这个词，不用 pay/payment。
 *
 * `{shop}` 是占位符 —— 渲染时替换成店名（取自 settings，不是用户输入拼接）。
 * 店名为空时回落成「本店 / this shop」。
 * `{{PI_SECTION}}` —— Pi 身份层关着时整节不出现（"拔掉就要真的拔掉"）。
 */

const en = `
<div class="card">
  <h1>Terms of use</h1>
  <p class="hint">Membership Book &middot; updated 15 December 2026</p>
  <p>This page comes from <b>{shop}</b>'s own copy of Membership Book. The shop runs the software on its own device and decides what it records. Membership Book is only the software - it is not a separate service that the shop signs you up with, and it does not hold anything about you anywhere else.</p>
</div>

<div class="card">
  <h2>What you agree to</h2>
  <ul class="paylist">
    <li>You may use the shop's copy of Membership Book to join its customer book, to have your visits recorded, and to play the small games on your own page.</li>
    <li>You may ask the shop what it holds about you, ask it to change it, or ask it to delete it. You can also change or delete your own record yourself on the page that shows your membership code.</li>
    <li>What the shop records, and what it says to you, is the shop's own doing. The software only keeps what the shop gives it.</li>
    <li>The shop may change these terms by updating its copy of the app. The date at the top of this page tells you when that copy was written.</li>
  </ul>
</div>

<div class="card">
  <h2>What Membership Book is not</h2>
  <ul class="paylist">
    <li>It is not a place where money changes hands. The app never handles money, never holds money, and never asks you for any.</li>
    <li>It does not create accounts or passwords for you. Customers do not sign in, and there is no profile to sign into.</li>
    <li>It does not send anything on the shop's behalf. Messages go out from the shop, from the shop's own account, when the shop decides to.</li>
    <li>It does not decide what the shop records, does not judge you, and does not share what the shop records with anyone else.</li>
    <li>It does not give legal, financial or medical advice, and it is not a place to leave a document.</li>
  </ul>
</div>

<div class="card">
  <h2>Your own record</h2>
  <p>Your record belongs to you as much as to the shop. You can see it, ask for it to be changed, and ask for it to be removed. Removing it is final: if the shop later restores an older backup file, a record you asked to have removed does not come back.</p>
  <p class="hint">The shop's page about privacy has the details on what may be recorded and how to remove it.</p>
</div>

<div class="card">
  <h2>Provided as it is</h2>
  <p>The software is provided as it is, without warranty of any kind. The shop is responsible for how it is used and for what it tells you; the publisher of the software is responsible for the software itself.</p>
</div>
{{PI_SECTION}}
<div class="card">
  <h2>Questions</h2>
  <p>About anything this shop has recorded, ask the shop &mdash; it is the one holding your information. About the software itself, contact the publisher of Membership Book (Pi app: csh99cmbs/punchcard).</p>
</div>
`;

const zh = `
<div class="card">
  <h1>使用条款</h1>
  <p class="hint">会员册 &middot; 更新于 2026 年 12 月 15 日</p>
  <p>这一页由 <b>{shop}</b> 自己那一份会员册提供。这家店把软件装在自己的设备上跑，记什么由这家店自己决定。会员册只是软件 —— 它不是一家要你注册的公司，你的东西也不会在别处再存一份。</p>
</div>

<div class="card">
  <h2>你同意的事</h2>
  <ul class="paylist">
    <li>你可以用这家店的会员册加入它的顾客册、让店里记下你的到店、也可以在你自己那一页玩小游戏。</li>
    <li>你可以问这家店存了你什么、让它改、或者让它删掉。改和删你自己也能做 —— 就在显示你会员码的那一页上。</li>
    <li>店里记什么、对顾客说什么，是这家店自己的做法。软件只是把它给的东西存下来。</li>
    <li>这家店更新自己的那一份 app 时，这一页也可能跟着变。页面顶上的日期就是那一版的日期。</li>
  </ul>
</div>

<div class="card">
  <h2>会员册不是什么</h2>
  <ul class="paylist">
    <li>它不是钱经过的地方。app 从不碰钱、从不替你存钱，也从不向你要任何东西。</li>
    <li>它不给顾客建账号、不设密码。顾客不用登录，也没有账号可登。</li>
    <li>它不替店主发任何东西。消息是店主用自己的账号、自己决定要发时才发出去的。</li>
    <li>它不替店主决定记什么，不评判你，也不把店里记的东西分享给任何人。</li>
    <li>它不提供法律、财务或医疗方面的建议，也不是放文件的地方。</li>
  </ul>
</div>

<div class="card">
  <h2>你自己的记录</h2>
  <p>你的记录既属于你，也属于这家店。你可以看、可以要求改、可以要求删。删掉就是删掉了 —— 就算这家店之后把一份旧备份恢复回来，你自己要求删掉的记录也不会回来。</p>
  <p class="hint">这家店的隐私政策那一页写了可能会记什么、以及怎么把它去掉。</p>
</div>

<div class="card">
  <h2>按现状提供</h2>
  <p>软件按现状提供，不带任何形式的担保。店怎么用、店里对顾客说什么，由这家店负责；软件本身由它的发布方负责。</p>
</div>
{{PI_SECTION}}
<div class="card">
  <h2>有问题找谁</h2>
  <p>想知道这家店记了你什么，找这家店 —— 你的信息在它手里。想知道软件本身的事，找会员册的发布方（Pi app：csh99cmbs/punchcard）。</p>
</div>
`;

/* ⭐ Pi 身份层关掉时这一整节不出现（routes-public.js 按 config.piEnabled 选边）。
   跟隐私政策那一页同一把闸 —— 拔掉就要真的拔掉。 */
const PI_SECTION_EN = `
<div class="card">
  <h2>Pi</h2>
  <p>The shop owner may subscribe to Membership Book with Pi. That is between the shop and the publisher of the app; none of your information is part of it, and no money is involved. The app may show a small Pi mark and a short note that this shop supports Pi.</p>
</div>
`;

const PI_SECTION_ZH = `
<div class="card">
  <h2>关于 Pi</h2>
  <p>店主可以用 Pi 订阅会员册。那是店主和 app 发布方之间的事，<b>不涉及你的任何信息</b>，也不跟钱有关。app 里可能会出现一个很小的 Pi 标记，和一句「本店支持 Pi」。</p>
</div>
`;

module.exports = { en, zh, piSection: { en: PI_SECTION_EN, zh: PI_SECTION_ZH } };
