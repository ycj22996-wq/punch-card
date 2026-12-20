'use strict';

/**
 * 隐私政策（公开页 /privacy 的正文）。
 *
 * ⭐ 为什么放在独立的模块里，而不是塞进 i18n 语言包：
 *   这是**一整篇有法律含义的文档**，不是一句 UI 文案 —— 改它要能一眼看出改了什么，
 *   所以每个语言一整块，单独一个文件，比在语言包里埋几十个键好读、好审。
 *   （语言包里只留 `privacy_title` / `privacy_link` 两个键。）
 *
 * ⚠️ 写这份东西的三条纪律：
 *   ① **只写代码里真的发生的事** —— app 零出网、零账号、零消息发送、
 *      金额默认不记录（config.recordAmounts 默认 false）、事实卡不放联系方式。
 *      哪一天代码变了，这篇也得跟着改。
 *   ② **不替顾客承诺，也不替店主背书** —— 不写「绝对安全」「永不泄露」这种话。
 *   ③ **禁词**：不出现「Pi 支付 / pay with pi / pi price / redeem / 兑换 / 领取到账 / 权益到账」
 *      这类字样（自检脚本 ④ 会扫）。
 *
 * `{shop}` 是占位符 —— 渲染时替换成店名（店名取自 settings，不是用户输入拼接）。
 * 店名为空时回落成「本店 / this shop」。
 */

const en = `
<div class="card">
  <h1>Privacy</h1>
  <p class="hint">Membership Book &middot; updated 15 December 2026</p>
  <p>This page comes from <b>{shop}</b>'s own copy of Membership Book. The shop decides what to record and who to get back in touch with. Membership Book is only the software: it runs on the shop's device, and it never receives, uploads or shares what the shop records.</p>
</div>

<div class="card">
  <h2>What the shop may record</h2>
  <ul class="paylist">
    <li>A name, if you choose to give one.</li>
    <li>Contact details you choose to give: a phone number, an email address, a social account, or several of each. All of them are optional.</li>
    <li>A Pi username, if you choose to type one. It stays on this device and is never sent to Pi. We do not check it - the shop only keeps it as a name so it can recognise you.</li>
    <li>Whether you agreed to be contacted, and the date you joined.</li>
    <li>Each visit: when it happened, plus an optional note the shop writes for itself.</li>
    <li>A private note the shop writes about you. Staff can read it; it is not shown on your own page, and it is not part of any export.</li>
    <li>Your birthday, month and day only, if you want to give it. The year is never stored.</li>
    <li>The area or a nearby landmark you choose to tell the shop - for example "near the school gate". You write it yourself, and you can change it or remove it at any time. The shop can write it down for you if you ask. A full address is never asked for.</li>
    <li>How many times you have come, whether the shop has tried to reach you, and whether you came back.</li>
    <li>Your score in the shop's little games: how many moves it took you, and when you played. Nothing else about the game is kept, and you can play again as often as you like.</li>
    <li>A membership code, so the shop can find your record at the counter.</li>
  </ul>
  <p class="hint">The shop's notes stay notes - the app does not turn them into a score, a tag or a group.</p>
  <p class="hint">Purchase amounts are not recorded unless the shop explicitly turns that on.</p>
</div>

<div class="card">
  <h2>Where it is kept</h2>
  <p>Everything stays on the shop's own device, in a local database file with local backup copies. There is no central database and nothing is uploaded. The app makes no network requests of its own.</p>
  <p class="hint">If the shop runs Membership Book through a Pi app gateway, that gateway only forwards requests to the shop's device. The records themselves stay on the shop's device.</p>
</div>

<div class="card">
  <h2>What Membership Book never does</h2>
  <ul class="paylist">
    <li>It never sends a message for the shop. WhatsApp, SMS or email is sent by the shop, from the shop's own account, when the shop decides to.</li>
    <li>It does not create accounts or passwords for you. Customers do not sign in.</li>
    <li>It does not advertise, does not track you across the web, does not analyse your behaviour, and does not share your information with anyone else. It does not sell it either.</li>
    <li>It does not tag or profile you, and it never asks for a photo or an identity document. The one thing a game keeps is your score.</li>
    <li>Your information never reaches Pi, and the app never asks you to pay anything.</li>
  </ul>
</div>

<div class="card">
  <h2>Your details and your consent</h2>
  <p>Contact details are optional, and they are not the price of being a customer. They only appear in the shop's list of people to get back in touch with when you tick <i>"I agree this shop may contact me"</i>. If you leave it unticked, the shop cannot use those details to contact you, and everything else works the same way.</p>
  <p>You can ask the shop to show you what it holds, to correct it, or to delete it. You can also do it yourself: the page that shows your membership code has "Please do not contact me" and "Please delete my record" - you do not have to wait for the shop to do it for you. The shop can export and delete records at any time.</p>
  <p class="hint">The same page has a box for the area or a nearby landmark you want the shop to know. Type it, or clear it - either way you are the one deciding. It never goes beyond an area; a full address is never asked for.</p>
  <p>And if you ask for your record to be deleted, that is final: even if the shop later restores an older backup, you are not put back into the list.</p>
</div>
{{PI_SECTION}}
<div class="card">
  <h2>Children</h2>
  <p>Membership Book is not aimed at children. Each shop is responsible for the people it enrols.</p>
</div>

<div class="card">
  <h2>How long it is kept</h2>
  <p>Until the shop deletes it. Nothing travels anywhere, so the record goes away when the shop deletes it, or when the shop's copy of the app and its data are removed. If the shop later restores an older backup file, records that were deleted can come back - but never a record you asked to have deleted.</p>
</div>

<div class="card">
  <h2>Questions</h2>
  <p>About anything this shop has recorded, ask the shop &mdash; it is the one holding your information. About the software itself, contact the publisher of Membership Book (Pi app: csh99cmbs/punchcard).</p>
</div>
`;

const zh = `
<div class="card">
  <h1>隐私政策</h1>
  <p class="hint">会员册 &middot; 更新于 2026 年 12 月 15 日</p>
  <p>这一页由 <b>{shop}</b> 自己那一份会员册提供。记什么、联系谁，都由这家店自己决定。会员册只是软件：它跑在店主的设备上，店里的记录它不接收、不上传、也不转发给任何人。</p>
</div>

<div class="card">
  <h2>这家店可能会记什么</h2>
  <ul class="paylist">
    <li>一个名字 —— 你愿意给才有。</li>
    <li>你自己提供的联系方式：手机号、邮箱、社交账号，每样都可以多个，也都可以不填。</li>
    <li>一个你在 Pi 上用的用户名 —— 你愿意填才有。它留在这台设备上，不会发到 Pi 那边；我们也不核实，只当一个能认出你的名字存着。</li>
    <li>你是否同意被联系，以及你入会的时间。</li>
    <li>每次到店：什么时候来的，外加店主自己写的一条备注（可以不写）。</li>
    <li>店主给你写的一条私人备注 —— 店员看得到，你自己那一页看不到，导出里也没有。</li>
    <li>你的生日 —— 只记月和日，不记出生年；你愿意给才有。</li>
    <li>你愿意告诉店里的那一带或者附近地标 —— 比如「学校东门那边」。由你自己写，随时能改、也能清掉；店里的人听你说，也可以替你记上。详细地址我们不会问。</li>
    <li>你来了几次、店主有没有试过联系你、你有没有回来。</li>
    <li>你在店里的小游戏里玩出来的成绩 —— 用了多少步、什么时候玩的。游戏那边只留这一个数，你想玩多少次都行。</li>
    <li>一个会员码 —— 店主在柜台扫一下就能找到你的记录。</li>
  </ul>
  <p class="hint">店主写的备注只是备注 —— app 不会拿它给你打分、贴标签、归类。</p>
  <p class="hint">消费金额默认不记；只有店主自己明确打开才会记。</p>
</div>

<div class="card">
  <h2>存在哪儿</h2>
  <p>所有数据都留在店主自己的设备上：一个本地数据库文件，加上同样在本地的备份。没有中央服务器，也没有任何上传。app 自己不发任何网络请求。</p>
  <p class="hint">如果这家店是通过 Pi 的 app 网关运行会员册的，那个网关只负责把请求转到店主的设备上 —— 记录本身仍然只在店主的设备里。</p>
</div>

<div class="card">
  <h2>会员册从不做的事</h2>
  <ul class="paylist">
    <li>它不替店主发消息。WhatsApp、短信、邮件都是店主用自己的账号、想发才发。</li>
    <li>它不给顾客建账号、不设密码。顾客不需要注册、不需要登录。</li>
    <li>它不做广告，不跨站追踪你，不分析你的行为，也不把你的信息分享给任何人，更不卖。</li>
    <li>它不贴标签、不做画像，也不要照片、不要证件。游戏那边只留一个成绩。</li>
    <li>你的信息不会进到 Pi 那边，app 也从不让你付钱。</li>
  </ul>
</div>

<div class="card">
  <h2>你的联系方式与你的同意</h2>
  <p>联系方式是选填的，填它不是「当顾客的代价」。只有你勾了「我同意这家店联系我」，它才会出现在店主的「该联系谁」名单里。不勾，店主就不能用这些联系方式联系你 —— 其它一切照旧。</p>
  <p>你可以随时问店主：他存了你什么、让他改、或者让他删掉。这些你自己就能做：打开你那张会员码的页面，上面有「请不要联系我」和「请把我的记录删掉」，不用等店主替你操作。店主也能随时导出或删除记录。</p>
  <p class="hint">同一页上还有一个框：你愿意让店里知道你住在哪一带就写上去，不愿意就清掉。填什么、留不留都由你决定；最多到「哪一带」，详细地址我们不会问。</p>
  <p>而且，你要求删掉的记录就是删掉了 —— 就算这家店之后把一份旧备份恢复回来，也不会把你重新加回名单里。</p>
</div>
{{PI_SECTION}}
<div class="card">
  <h2>未成年人</h2>
  <p>会员册不是给未成年人用的。每家店要对自己登记的人负责。</p>
</div>

<div class="card">
  <h2>保存多久</h2>
  <p>店主删掉为止。因为数据哪儿也不去，所以店主一删就没了 —— 或者店主的 app 和数据被清掉，也就没了。如果这家店之后把一份旧备份恢复回来，之前删掉的记录可能会回来 —— 但你自己要求删掉的，永远不会回来。</p>
</div>

<div class="card">
  <h2>有问题找谁</h2>
  <p>想知道这家店记了你什么，找这家店 —— 你的信息在它手里。想知道软件本身的事，找会员册的发布方（Pi app：csh99cmbs/punchcard）。</p>
</div>
`;


/* ⭐ Pi 身份层关掉时这一整节不出现（routes-public.js 按 config.piEnabled 选边）。
   「拔掉就要真的拔掉」—— Pi 关着的时候，说「app 里可能会出现一个很小的 Pi 标记」是假的。 */
const PI_SECTION_EN = `
<div class="card">
  <h2>Pi</h2>
  <p>The shop owner may subscribe to Membership Book with Pi. That is between the shop and the publisher of the app; none of your information is part of it, and customers are never asked to pay anything. The app may show a small Pi mark and a short note that this shop supports Pi.</p>
</div>
`;

const PI_SECTION_ZH = `
<div class="card">
  <h2>关于 Pi</h2>
  <p>店主可以用 Pi 订阅会员册。那是店主和 app 发布方之间的事，<b>不涉及你的任何信息</b>，也从来不向顾客收钱。app 里可能会出现一个很小的 Pi 标记，和一句「本店支持 Pi」。</p>
</div>
`;

module.exports = { en, zh, piSection: { en: PI_SECTION_EN, zh: PI_SECTION_ZH } };
