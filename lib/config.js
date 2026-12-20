'use strict';
const path = require('node:path');

function bool(v, dflt = false) {
  if (v === undefined || v === null || v === '') return dflt;
  return /^(1|true|yes|on)$/i.test(String(v).trim());
}

function int(v, dflt) {
  const n = Number.parseInt(String(v ?? '').trim(), 10);
  return Number.isFinite(n) ? n : dflt;
}

const env = process.env;
const dataDir = path.resolve(env.PUNCHCARD_DATA_DIR || '/data');

const config = {
  dataDir,
  port: int(env.PUNCHCARD_PORT, 8970),
  listenAddr: env.PUNCHCARD_LISTEN_ADDR || '0.0.0.0',

  // ⭐⭐ v0.21.6（作者 2026-12-01）：**本 app 在 SoloHost 上的 slug**。
  //   公网顾客入口 = https://<本节点公网域名>/apps/<slug>
  //   ⭐ 为什么必须自己知道：实测（2026-12-01）经网关进来的请求里**只有**
  //     x-forwarded-host（公网域名）与 x-forwarded-proto（https），
  //     **网关把 /apps/<slug> 前缀剥掉了、而且不转发**（没有任何头带原始路径）
  //     ⇒ app 自己算不出公网全地址，除非它知道「我是哪个 app」。
  //   ⭐ 它是**所有安装者都一样的常量**（同一个商店 app）⇒ 写死在代码里就行，
  //     不需要平台注入、也不需要店主手填。
  //   ⚠️ 万一平台将来换 slug 形式 ⇒ 设置页会先自检（打一次公网 /privacy 看 200），
  //     校验不过就不显示 ⇒ 不会给店主一个打不开的地址。
  appSlug: 'csh99cmbs-punchcard',

  storeName: (env.PUNCHCARD_STORE_NAME || '').trim(),
  // ⭐ v0 只发英语（作者 2026-10-30 定：「不用单独印尼，英语通用版就行」——
  //    这套逻辑已经能适配很多英语国家，语言切换是后面的功能）。
  //    印尼语那套文案包（PACKS.id / GREET_PACKS.id）代码里**留着不删**，
  //    只是不维护、不校对、也不发出去 —— 后面做语言切换时直接接上。
  market: (env.PUNCHCARD_MARKET || 'en').trim(),
  locale: (env.PUNCHCARD_LOCALE || 'en').trim(),

  // 仅显示用的收款方式标签。app 不碰钱、不接任何支付接口。
  collectionMethods: (env.PUNCHCARD_COLLECTION_METHODS ||
    'qr_static,cash,ewallet_manual,whatsapp_transfer,cod')
    .split(',').map((s) => s.trim()).filter(Boolean),

  // 默认不记金额 —— 这是「我们算不出营业额」的技术根据。
  recordAmounts: bool(env.PUNCHCARD_RECORD_AMOUNTS, false),

  // ⛔ 这里原来有一个 adminPin（读 PUNCHCARD_ADMIN_PIN），2026-10-30 删掉了。
  //    店员 PIN 是**在 app 内部的一次性 /setup 流程里设的**（scrypt 哈希存进
  //    DB 的 settings.pin_hash，见 lib/auth.js）。安装表单里再放一个 PIN 字段
  //    是官方契约说的"死控件"：店主填了，app 完全不受影响。
  //    源码里没人引用过它 —— 删干净，别再挂回去。

  // Pi 身份层可插拔：拔掉之后核心流程 100% 可用。
  piEnabled: bool(env.PUNCHCARD_PI_ENABLED, false),
  // 这台店机属于哪个 Pi 账号。由 Pi Desktop 自动注入
  // （config_options.yml 里 fixed_values 的 detect: pi_username），店主不用手填。
  // 只是一条引用：容器里永远不存 passphrase、不存私钥。
  piUsername: (env.PUNCHCARD_PI_USERNAME || '').trim(),
  // ⭐⭐ v0.21.1（安全约束第 1 条）：**验证访客 Pi 身份用的服务端密钥**。
  //   平台要用带签名的断言告诉 app「这个人是 Pi 用户」，签名就用这个密钥算。
  //   ⛔ 这个值**绝不下发给浏览器** ⇒ 客户端造不出合法签名 ⇒ 伪造的头一律不认。
  //   ⚠️ **留空 = 一律不信**（fail-closed）⇒ 页面上不会显示任何 Pi 账号。
  //   ⭐ 平台今天没有这个机制（网关不透传任何 Pi 身份头）⇒ 实际留空。
  piIdentitySecret: (env.PUNCHCARD_PI_IDENTITY_SECRET || '').trim(),

  // ⭐⭐⭐ v0.21.4（作者 2026-12-02 拍板）：**开发方 Pi 地址写死在这份代码里**。
  //   这是订阅费的收款地址 —— 钱是付给 **app 开发方** 的，不是付给店主的。
  //   ⛔ v0.21.3 以前它是店员后台里的一个输入框：店主可以把它改成自己的地址
  //      ⇒ 订阅费进了店主的口袋，开发方一分别收不到。
  //   ⭐ 现在它**跟着 app 包走**（这个常量在镜像里）⇒
  //      ① 每台安装拿到的都是同一个地址（同一个商店 app）；
  //      ② 店主**没有任何入口**能改它（店员端只读、POST 也不认这个字段）；
  //      ③ 不靠 .env 传 ⇒ 升级镜像就一定升级到，不依赖"配置文件有没有写对"。
  //   ⚠️ 要换收款钱包 = 改这一行 + 重新出镜像（一条路，别散在多处）。
  devPiAddress: 'GBKWSPNIE5W7Q64ZWNTMF4OJLS2H6XUASUK26DBZOWYAFGQP7X5VSOZK',

  // ⭐⭐⭐ v0.22.0（作者 2026-12-13）：**会员册官方账号** —— 顾客页最底下那三行。
  //   ⭐ 为什么有它：**顾客/店主想找「这个软件本身的事」，原来一个入口都没有**
  //     （隐私页只写了 app id）⇒ 这是补洞，不是塞广告。
  //   ⛔ 标题写「关于这个软件 / 找我们」，**不写「关注我们」** —— 前者是补洞，
  //     后者读起来像平台在别人的店里拉流量。
  //   ⛔ **不放 Pi 官方 Discord**（我们没资格代表官方拉人）。
  //   ⛔ 不放任何「关注了得好处」的钩子；⛔ 入会页不塞。
  //   ⭐ 店主可以在设置页**一键关掉**（settings.official_links，默认 '1' = 显示）。
  //   ⭐ 它跟着 app 包走（同一个商店 app ⇒ 每台安装都一样）⇒ 跟 devPiAddress 一个道理。
  officialLinks: [
    { key: 'official_links_label_x', fallback: 'Our posts on X', url: 'https://x.com/MembershipBook' },
    { key: 'official_links_label_video', fallback: 'Watch it run', url: 'https://youtu.be/A00Dc3NIy3U' },
  ],

  backupEnabled: bool(env.PUNCHCARD_BACKUP_ENABLED, true),
  backupDir: path.resolve(env.PUNCHCARD_BACKUP_DIR || path.join(dataDir, 'backups')),
  backupKeep: int(env.PUNCHCARD_BACKUP_KEEP, 7),
  backupIntervalHours: int(env.PUNCHCARD_BACKUP_INTERVAL_HOURS, 24),

  uid: int(env.PUNCHCARD_UID, 501),
  gid: int(env.PUNCHCARD_GID, 20),

  // M0 不做 AI。保留开关是为了将来 F16，不做任何实现。
  aiEnabled: bool(env.PUNCHCARD_AI_ENABLED, false),
};

module.exports = config;
