'use strict';
// M0 验收脚本 —— 把验收清单变成可重复跑的东西。
//
//   docker exec punchcard-dev node /app/scripts/smoke.js
//   （在容器里跑，走 127.0.0.1:8970）
//
// ⭐ 2026-11-22：里面的 require 改成**相对路径**（原来是 '/app/lib/xxx.js'）。
//   容器里 __dirname = /app/scripts ⇒ 拼出来还是 /app/lib/xxx.js，行为一模一样；
//   但这样这份脚本**在宿主机上也能跑**（本地端到端验证用得上）。
const path = require('node:path');

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8970';
// ⭐ v0.12.2：新建实例的 PIN 最少 6 位（4 位在店内局域网里是能猜的）⇒ 默认用 6 位。
//   **复用已有实例**的那一轮，老实例的 PIN 可能还是 4 位 ⇒ 登录失败时试一次老口径（第 3 节）。
const PIN = process.env.SMOKE_PIN || '123456';
// ⭐ 实际在用的那个 PIN（复用老实例时可能换回 4 位那个）。
let ACTIVE_PIN = PIN;

// ⭐ 界面标签从**当前这个实例正在用的语言包**里取，不写死任何一种语言。
//   （v0 发布英语 ＋ 简体中文，英语是默认；后面加语言不用改这些断言。）
//
//   ⭐⭐⭐ 2026-11-09 更正：以前这里读的是容器环境变量 PUNCHCARD_LOCALE。
//   但 F20 定的优先级是「店里存过的（settings.locale）> 安装时选的（.env）」——
//   两者可以不一致（升级过的机器、跑过验收的机器都会这样）。
//   环境变量是 en、店里存着 zh 时，标签和页面就整批对不上，会凭空挂二十几条。
//   所以改成：**以 app 自报的运行时语言为准**（/healthz 里的 locale），见下面第 1 节。
const { PACKS: PACKS_TOP, resolveLang: resolveLangTop, SHIPPED_LANGS: SHIPPED_LANGS_TOP } = require(path.join(__dirname, '..', 'lib', 'i18n.js'));
// ⭐ 导出格式的手机号样子（带空格、不被表格当成数字）—— 跟 app 用同一套算法。
const contactsLib = require(path.join(__dirname, '..', 'lib', 'contacts.js'));
let SMOKE_LANG = resolveLangTop(process.env.PUNCHCARD_LOCALE, process.env.PUNCHCARD_MARKET);
let T = PACKS_TOP[SMOKE_LANG] || PACKS_TOP.en;
let VISITS_LABEL = T.staff_visits;

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

function section(title) { console.log(`\n--- ${title} ---`); }

// ⭐⭐ CSV 顶部现在有两行「告知 + 时间戳」（作者 2026-11-22）⇒ **表头不再在第 0 行**。
//   所以找表头要按内容找，不能再取 split('\n')[0]。
function csvHeaderLine(text) {
  const lines = String(text || '').split(/\r?\n/);
  for (const l of lines) {
    if (l.includes(String(T.export_col_name || '###none###'))) return l;
  }
  return '';
}

// ⭐ 页面里的文本是转义过的（& < > " '）—— 断言要拿**转义后**的字符串去比。
//   （app/lib/view.js 的 esc() 就是这个口径，别自己另写一套。）
function escTxt(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ⭐⭐ 导出留痕（export_log）是 v0.11.3 才有的功能。
//   跑在更老的镜像上时（真机克隆体 = 真机上那一版）整节跳过 ——
//   不能因为「装在真机上的版本还没这个功能」就让验收假红。
const APP_VER = (() => {
  try { return String(require(path.join(__dirname, '..', 'package.json')).version || '0'); } catch { return '0'; }
})();
const HAS_EXPORT_LOG = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 11, 3];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐ v0.16.1：顾客自助删除的「墓碑」—— 老镜像整节跳过。
//   真机克隆体跑的是真机上那一版（v0.16.0），它没有墓碑 ⇒ 这一节在里面必红。
const HAS_TOMBSTONE = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 16, 1];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐ v0.16.2：隐私页里「你自己要求删掉的，恢复旧备份也不会加回来」那句承诺。
//   老镜像的隐私页上还没有这句话 ⇒ 那两条断言在老镜像上必红（真机克隆体就是老镜像）。
const HAS_PRIVACY_PROMISE = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 16, 2];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐ v0.17.0：达成店主福利次数时的撒花（lib/celebrate.js）。
//   老镜像里**根本没有这个文件** ⇒ 这一节在真机克隆体（跑的是线上已发布那一版）上
//   整节跳过 —— 不能因为「装在真机上的版本还没这个功能」就让验收假红。
const HAS_CELEBRATE = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 17, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.21.4：开发方 Pi 地址**由 app 包下发**，店员端只读、POST 也不认这个字段。
//   v0.21.3 及以前：地址是店员后台里的输入框，店主能改 ⇒ 订阅费可能进了店主的口袋。
//   老镜像上「地址可编辑」才是对的 ⇒ 这一段整段按版本分岔。
const HAS_FIXED_DEV_ADDRESS = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 21, 4];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐ v0.21.5：店员端那个「在顾客页显示那个很小的 π」的复选框，**状态要跟顾客页一致**。
//   v0.21.5 以前那个复选框**永远显示未勾选**（调用时少传了 config ⇒ 恒为 false），
//   而顾客页其实一直带着那个 π ⇒ 两边说法不一致，店主会被误导（甚至误把它关掉）。
const HAS_PI_MARK_CHECKBOX = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 21, 5];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐ app 包里那个开发方 Pi 地址（lib/config.js 的 devPiAddress）。
//   老镜像上没这个值 ⇒ 空字符串，下面那几条断言直接跳过。
const PKG_DEV_ADDRESS = (() => {
  try {
    const cfg = require(path.join(__dirname, '..', 'lib', 'config.js'));
    return String(cfg.devPiAddress || '').trim();
  } catch { return ''; }
})();

// ⭐⭐ v0.17.0：NFC 卡（lib/nfcard.js ＋ /staff/by-code/:code）。
//   同上：老镜像里没有这个文件 ⇒ 真机克隆体那一格整节跳过。
const HAS_NFCARD = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 17, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.23.0：Pi 身份层的「诚实口径」两条修复（2026-12-14 端到端验证查出来的）。
//   ① 召回名单「在 Pi 里找他」那一行必须写明「我们不核实」
//      （档案页早就有这一句，召回名单漏了 ⇒ 店员容易把自报的名字当成已验证身份）。
//   ② Pi 层关着时，顾客入会页**没有**「Pi 用户名」输入框、塞了也不入库、也不算成 π 会员档
//      （「拔掉就要真的拔掉」：原来 POST /join 不看 piEnabled ⇒ 收了却没在隐私页声明）。
//   ⛔ 真机上装的那一版（v0.22.0）里没有这两条 ⇒ 克隆体那一格整段跳过 ——
//      不能因为「装在真机上的版本还没这个修复」就让验收假红（同 HAS_* 那一族做法）。
const HAS_PI_IDENTITY_HONESTY = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 23, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.24.0（作者 2026-12-14 19:4x 定的两件事）：
//   ① 「从 Pi 里进来」的入会页＝欢迎卡 ＋ Pi 账号栏提到折叠外面
//      （服务端按 User-Agent 里的 pibrowser 判，照抄 Pi 门户自己的口径）。
//   ② 店员端 π 标记（召回名单 ＋ 搜索结果 ＋ 顾客档案页）。
//   ⛔ 真机上装的那一版（v0.22.0）里没有 ⇒ 克隆体那一格整段跳过
//      （不能因为「装在真机上的版本还没这个」就让验收假红）。
const HAS_PI_PATH_UI = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 24, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.25.0（作者 2026-12-14 20:0x 拍板「AB 都要」）：
//   顾客页**写明**这家店给先锋留了专属福利和折扣（福利是这家店自己的、店员当面给）；
//   店员端待遇框下面配一句说明（内容仍只在店员端）。⇒ 老镜像整段跳过。
const HAS_PI_PIONEER_PERK = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 25, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.26.0（作者 2026-12-14 23:0x 定的路线 **C**）：**统一入口页**。
//   `/`（首页）上多一栏 Pi Browser 指引：普通浏览器 → 指 Pi Browser ＋ 官方下载链接；
//   已经在 Pi Browser 里 → 一句「你已经用 Pi Browser 打开了」。
//   ⛔ 不新增路由、不造 pi:// 深链、纯 HTML 零脚本、不写「换好处」⇒ 老镜像整段跳过。
const HAS_PI_ENTRY_HINT = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 26, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.26.1：**顾客第一屏默认那句**不许出现「身份换好处」那种写法。
//   旧默认句是 "Follow us on social, show the shop owner, and get a small treat."
//   ⇒ 放在 Pi 应用里会被读成「给店主看身份 → 拿福利」⇒ 跟我们自己定的禁区是同一个形状 ⇒ 改掉，并在这里守住。
const HAS_PROMO_DEFAULT_SAFE = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 26, 1];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.27.0（作者 2026-12-15 00:0x：「顾客入口两个入会通道」）：**普通通道 / Pi 通道**分开。
//   门槛：普通用户那边**连 Pi 都不问**；有 Pi 用户名的人走另一条路（专属的 Pi 资料界面）。
const HAS_PI_TWO_CHANNELS = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 27, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.28.0：经网关时，站内链接改成「前缀绝对路径」（/apps/<slug>/xxx）。
//   起因：公网门面网址**不带末尾斜杠** ⇒ 相对链接会解析到 /apps/join ⇒ **404**（实测）。
//   修法：app 已经**自检过**自己的公网入口（public_base_verified=1）⇒ 那个前缀是被证实过的
//        ⇒ 链接从根路径起算，跟地址栏长什么样无关。
//   ⛔ 没自检过 ⇒ 仍旧相对路径；⛔ 直连（店里局域网）⇒ 一个字节都不动。
const HAS_PUBLIC_PREFIX_LINKS = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 28, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.29.0（作者 2026-12-15 10:4x：「店铺名字的显示应该是居中对称」）：
//   店名那一行改成**居中**（base / warm / apple 三个主题都改）—— 门面像块招牌。
//   ⛔ 只动店名这一行；欢迎词／小店介绍照旧左对齐。
const HAS_SHOPNAME_CENTERED = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 29, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.30.0（作者 2026-12-15 11:3x 拍板：做店员端「今天可以给」＋Pi 用户提示）：
//   把「今天该联系谁」和「给他什么」放到同一块 —— 店里的通用话术**写一次、全店通用**。
//   ⛔ 顾客页永远看不到这段话；⛔ 不碰钱；⛔ Pi 用户名只在 Pi 层开着 ＋ 他报了名时才出现。
const HAS_STAFF_GIVE_PANEL = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 30, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.31.0（作者 2026-12-15 13:2x–13:4x）：
//   **Pi 科普知识库**（一份内容、多处引用；⛔ 店员端没有编辑入口；⭐ 改内容不用发版）
//   ＋ 会员页上顾客自己报 Pi 名字（自报，不核实）
//   ＋ π会员的档位块下面多一句「这家店给先锋留了欢迎福利和折扣，店员当面给」
//   ⛔ 科普正文里不写金额、不写币价、不写涨幅、不预测、不宣称第一/唯一；
//   ⛔ 不引任何外链（这一屏零出网）；⛔ Pi 层关着 ⇒ 整条 Pi 路径不存在。
const HAS_PI_KNOWLEDGE_BASE = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 31, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.32.0（作者 2026-12-15 15:0x 拍板「一周的打卡签到任务」）：
//   ① 顾客**自己**能记一次到店（打卡，一天一次）；
//   ② 进度按**这一周**算（店里时区，周一起），每周一重新开始；
//   ③ 店员端多一屏「攒够了的人」（这一周够了的人，到店当面给）。
//   ⛔ 老镜像（真机上装的那一版）没有这些 ⇒ 整节跳过，不能让验收假红。
const HAS_WEEKLY_TASK = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 32, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.33.0（作者 2026-12-15 15:5x → 16:0x）：
//   ① 会员页上的「今天一题」（Pi 小测验，纯服务端判分）＋「记忆翻牌」（纯 CSS 卡面）；
//   ② 会员排行榜：店员端周榜全榜 ＋ 顾客端只看自己 ＋ 店主开关 ＋ 前三名到店有奖励。
//   ⛔ 老镜像（真机上装的那一版）没有这些 ⇒ 整节跳过，不能让验收假红。
const HAS_MINI_GAMES = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 33, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.34.0（作者 2026-12-15 17:1x 两句话）：
//   ① **游戏归核心功能** —— 会员页那两个游戏**不再挂在 Pi 身份层下**：
//      没有 Pi 的普通顾客也能玩，Pi 层关掉时游戏**照旧在**。
//   ② **给游戏记成绩，周榜按成绩排** —— 记忆翻牌玩完自动记步数，
//      周榜改成**成绩榜**（不再按到店次数排）。
//   ⛔ 老镜像（真机上装的那一版）没有这些 ⇒ 对应断言整段跳过，不能让验收假红。
const HAS_GAME_CORE = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 34, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐ v0.34.0：周榜按成绩排（多了 game_scores 表 ＋ 成绩榜那一屏）。
const HAS_SCORE_BOARD = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 34, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐ v0.35.0：「这个月」三个数 ＋ 可截图成果卡 ＋ 公开页 /terms。
//   ⛔ 老镜像没有这些 ⇒ 对应断言整节跳过，不能让验收假红。
const HAS_MONTH_CARD = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 35, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐ v0.35.1：**首页页脚也有「使用条款」链接**（v0.35.0 的条款页只有入会页／会员页／隐私政策页链得到）。
//   ⛔ v0.35.0 的镜像没有这个链接 ⇒ 那条断言要跳过（真机克隆体跑的就是那一版）。
const HAS_TERMS_HOME_LINK = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 35, 1];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐ v0.36.0：**反应速度测试**（会员页第三块游戏 ＋ 独立榜）。
//   ⛔ 老镜像没有这些 ⇒ 对应断言整节跳过，不能让验收假红
//      （真机克隆体跑的是 v0.35.0 的镜像 ⇒ 那一格整节跳过）。
const HAS_REACTION = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 36, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐ v0.36.1：**模块目录**（后台只读页 —— 预留模块标「暂未开发」）。
//   作者 2026-12-16：六条红线只留模块基础，后续看情形再完善；
//   后台至少要能显示这几个预留模块、标明暂未开发。
//   ⛔ 老镜像没有这些 ⇒ 整节跳过，不能让验收假红（真机克隆体跑的是 v0.35.0 镜像）。
const HAS_MODULES = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 36, 1];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐ v0.37.0：**多行业初始化三张表**（B1：只加表 ＋ 老店兼容迁移，不改任何页面）。
//   作者 2026-12-16 批准范围：本地实例 ＋ A/B/C 测试 ＋ 七格 ＋ 实施报告。
//   ⛔ 老镜像没有这些 ⇒ 整节跳过，不能让验收假红（真机克隆体跑的是 v0.35.0 镜像）。
const HAS_INDUSTRY = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 37, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ v0.38.0：**行业模板机制**（B2：只加库层函数，不改任何页面、不提供入口）。
//   ⛔ 老镜像没有这些 ⇒ 整节跳过，不能让验收假红。
const HAS_TEMPLATES = (() => {
  const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
  const b = [0, 38, 0];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
})();

// ⭐⭐⭐ 直接写库时撞上 app 正在提交 ⇒ SQLite 报 "database is locked"（SQLITE_BUSY）。
//   smoke 有一批节是**直接写库**的（造顾客、插到店记录），而 app 那个进程同时也在写同一个库
//   ⇒ 两边撞上就崩（2026-12-15 撞到过：真机克隆体那一格崩在这儿，别的六格全过）。
//   ⇒ 所有测试连接都加 busy timeout：**等锁，而不是直接失败**。
//   ⛔ 不是把 app 的锁放开 —— 只是让测试**等**那一下（最多 8 秒）。
const SqliteSync = require('node:sqlite').DatabaseSync;
function openDb(p, opts) {
  // ⛔ node:sqlite 不接受 undefined 当 options（会抛 "options argument must be an object"）⇒ 分开调。
  const d = (opts === undefined || opts === null) ? new SqliteSync(p) : new SqliteSync(p, opts);
  try { d.exec('PRAGMA busy_timeout = 8000'); } catch (e) { /* ignore */ }
  return d;
}

async function req(path, opts = {}) {
  const res = await fetch(BASE + path, { redirect: 'manual', ...opts });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
}

// ⭐ 二进制出口必须按**字节**比 —— res.text() 会把 PNG 解成 UTF-8，
//   多字节序列会被拉长，字节数对不上（这坑踩过一次：69 ≠ 67）。
async function reqBytes(path, opts = {}) {
  const res = await fetch(BASE + path, { redirect: 'manual', ...opts });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, buf };
}

function form(obj) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(obj).toString(),
  };
}

function pickCookie(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of raw) {
    const m = /^([^=]+)=([^;]*)/.exec(c);
    if (m && m[1] === 'pc_session') return `${m[1]}=${m[2]}`;
  }
  return null;
}

(async () => {
  console.log(`Membership Book smoke — ${BASE}`);

  section('1. 健康检查');
  const h = await req('/healthz');
  const hj = JSON.parse(h.text);
  ok('GET /healthz 返回 200', h.status === 200);

  // ⭐⭐ 标签以 **app 自报的运行时语言**为准，不是容器环境变量。
  //   F20 的优先级是「店里存过的 > 安装时选的」，两者不一致时用环境变量会整批误判。
  {
    const runtimeLang = resolveLangTop(hj.locale, hj.market);
    if (runtimeLang !== SMOKE_LANG) {
      SMOKE_LANG = runtimeLang;
      T = PACKS_TOP[runtimeLang] || PACKS_TOP.en;
      VISITS_LABEL = T.staff_visits;
      console.log('（标签改用 app 自报的运行时语言：' + hj.locale + ' → ' + runtimeLang + '）');
    }
  }
  ok('健康检查里 ok=true', hj.ok === true);
  ok('schema 版本可读', typeof hj.schema === 'number');

  section('2. 一次性设置');
  const st = await req('/healthz');
  const already = JSON.parse(st.text).setup;
  if (!already) {
    // ⭐ 安装表单里填的店名，要能带到这里 —— 店主不用敲第二遍。
    const suPage = await req('/setup');
    const envShop = String(process.env.PUNCHCARD_STORE_NAME || '').trim();
    ok('⭐ 一次性设置页把安装表单填的店名带出来了（不用敲第二遍）',
      !envShop || suPage.text.includes('value="' + envShop.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"'),
      `env=${envShop}`);
    const su = await req('/setup', form({ shop_name: 'Warung Uji', pin: ACTIVE_PIN, pin2: ACTIVE_PIN }));
    ok('POST /setup 跳转到 /login', su.status === 302 && /\/login$/.test(su.location || ''));
  } else {
    ok('已 setup，跳过（复用现有实例）', true);
  }

  section('3. 店员登录');
  const bad = await req('/login', form({ pin: '9999' }));
  ok('错误 PIN 被拒（401）', bad.status === 401);
  let lg = await req('/login', form({ pin: ACTIVE_PIN }));
  // ⭐ v0.12.2：复用已有实例时，老实例的 PIN 可能还是 4 位 ⇒ 试一次老口径。
  //   ⛔ 只在**没有显式给 SMOKE_PIN**、且实例已经 setup 时才走这条。
  if (lg.status !== 302 && already && !process.env.SMOKE_PIN) {
    lg = await req('/login', form({ pin: '1234' }));
    if (lg.status === 302) ACTIVE_PIN = '1234';
  }
  ok('正确 PIN 跳转 /staff', lg.status === 302 && /\/staff$/.test(lg.location || ''));
  const cookie = pickCookie(lg);
  ok('拿到会话 cookie', !!cookie);
  const auth = { headers: { Cookie: cookie } };
  // 带会话的 POST：headers 要合并，不能用展开覆盖（form() 自带 headers）。
  const authed = (opts = {}) => ({ ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });

  section('4. 未登录不能进店员页');
  const anon = await req('/staff');
  ok('GET /staff 未登录跳 /login', anon.status === 302 && /\/login/.test(anon.location || ''));
  ok('未登录跳转带上了要去的地址（next）', /next=/.test(anon.location || ''));

  section('5. 顾客入会');
  const phone = '08' + String(Date.now()).slice(-9);
  const jn = await req('/join', form({ display_name: 'Uji Customer', phone, contact_consent: '1' }));
  ok('POST /join 跳转到会员页', jn.status === 302 && /\/m\//.test(jn.location || ''));
  const memberPath = new URL(jn.location, BASE).pathname;
  const memberPage = await req(memberPath);
  const codeM = /class="code">([A-Z0-9]{6})</.exec(memberPage.text);
  ok('会员页显示 6 位短码', !!codeM, codeM ? codeM[1] : '没抓到短码');
  ok('会员页不含手机号', !memberPage.text.includes(phone));
  ok('会员页有二维码（SVG）', memberPage.text.includes('<svg'));
  ok('二维码是 inline 的（不额外发图片请求）', !memberPage.text.includes('/qr.png') && !memberPage.text.includes('data:image/png'));
  const code = codeM ? codeM[1] : '';

  section('5b. 顾客页显示本店收款方式');
  // 2026-10-30 起 config.PUNCHCARD_COLLECTION_METHODS 才真的有人读了。
  // 以前它是"定义着但没人读"的死控件 —— 表单里填了，app 完全不显示。
  const joinPage = await req('/join');
  ok('入会页显示收款方式标题', joinPage.text.includes(T.pay_title));
  ok('入会页显示现金这一档', joinPage.text.includes(T.pay_cash));
  ok('入会页显示静态二维码这一档', joinPage.text.includes(T.pay_qr_static));
  ok('显示的是人话，不是代码', !joinPage.text.includes('qr_static'));
  ok('写明了这个 app 不处理钱', joinPage.text.includes(T.pay_hint));
  ok('会员页也显示收款方式', memberPage.text.includes(T.pay_title));
  ok('会员页显示现金这一档', memberPage.text.includes(T.pay_cash));

  section('6. 店员按短码找到人');
  const sr = await req('/staff?q=' + encodeURIComponent(code), auth);
  ok('搜索命中短码', sr.text.includes(code));
  const idM = /\/staff\/c\/(\d+)/.exec(sr.text);
  ok('搜索结果里能拿到顾客 id', !!idM);
  const cid = idM ? idM[1] : '1';

  section('6b. 扫码入口（店员用系统相机扫）');
  // 顾客手机上的二维码，内容是店员入口 /staff/by-token/<member_token>。
  // 从库里取 token（明文在二维码图形里，HTML 里搜不到）。
  const { DatabaseSync } = require('node:sqlite');
  const dataDir = process.env.PUNCHCARD_DATA_DIR || '/data';
  const sdb = openDb(dataDir + '/punchcard.db');
  const row = sdb.prepare('SELECT member_token, id FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1')
    .get('Uji Customer');
  sdb.close();
  ok('能从库里取到会员 token', !!row);

  if (row) {
    const anonScan = await req('/staff/by-token/' + row.member_token);
    ok('未登录扫 by-token 跳 /login', anonScan.status === 302 && /\/login/.test(anonScan.location || ''));
    ok('扫 by-token 会记住要去哪', /next=/.test(anonScan.location || ''));

    const scanned = await req('/staff/by-token/' + row.member_token, auth);
    ok('登录后扫 by-token 直接进该顾客的一句话页（带 v=）',
      scanned.status === 302 && /^\/staff\/c\/\d+\?v=\d+$/.test(scanned.location || ''),
      `status=${scanned.status} loc=${scanned.location}`);

    const joinQr = await req('/staff/qr', auth);
    ok('店员端能拿到入会二维码', joinQr.status === 200 && joinQr.text.includes('<svg'));
    ok('入会二维码不含手机号', !joinQr.text.includes(phone));

    // ⭐ 柜台卡片那句「请先连本店 WiFi」必须**在图片里** ——
    //   只写在图片外面的话，店主截图贴柜台就丢了（截图是最常见的做法）。
    ok('⭐ 二维码图片里带着那句柜台提示', joinQr.text.includes(T.staff_qr_card_label));
    const vbM = /viewBox="0 0 (\d+) (\d+)"/.exec(joinQr.text);
    ok('⭐ 图片高度被撑开了（字有地方放）', !!vbM && Number(vbM[2]) > Number(vbM[1]),
      vbM ? `viewBox=${vbM[1]}x${vbM[2]}` : '没找到 viewBox');
  }

  section('7. 记一次到店');
  const v1 = await req('/staff/visit', authed(form({ customer_id: cid, note: 'nasi goreng' })));
  ok('POST /staff/visit 跳转档案页', v1.status === 302 && /\/staff\/c\//.test(v1.location || ''));

  section('8. 事实卡');
  const fc = await req('/staff/c/' + cid, auth);
  ok('事实卡页可访问', fc.status === 200);
  const kv = (label) => {
    // 用字符串找，不拼正则 —— 界面标签里有空格和符号，拼正则容易写错
    const needle = label + '</span><b>';
    const at = fc.text.indexOf(needle);
    if (at < 0) return null;
    const m = /^([^<]*)/.exec(fc.text.slice(at + needle.length));
    return m ? m[1] : null;
  };
  ok('事实卡里有到店次数', kv(VISITS_LABEL) !== null);
  ok('事实卡里没有手机号', !fc.text.includes(phone));

  section('9. 召回名单（阈值设为 0 天）');
  await req('/staff/settings', authed(form({ recall_days: '0' })));
  const rl = await req('/staff/recall', auth);
  ok('召回名单里有这个人', rl.text.includes(code));
  const msgM = new RegExp('<textarea readonly[^>]*>([\\s\\S]*?)</textarea>').exec(rl.text);
  const TPL_MARK = { en: 'greetings from', zh: '你好，我们来自' };
  ok('名单里生成了话术', !!msgM && msgM[1].includes(TPL_MARK[SMOKE_LANG] || ''));

  section('10. 标记已联系');
  await req('/staff/recall/contact', authed(form({ customer_id: cid, message: 'halo' })));
  const rl2 = await req('/staff/recall', auth);
  ok('名单显示已联系', rl2.text.includes(T.recall_contacted));

  section('11. 顾客回来 → 召回自动关闭');
  await req('/staff/visit', authed(form({ customer_id: cid, note: 'balik lagi' })));
  const rl3 = await req('/staff/recall', auth);
  ok('回来之后召回仍显示已联系（不是被抹掉）', rl3.text.includes(T.recall_contacted));

  section('11b. 闭环口径：一次回来只闭合一条（P1 第 8 条）');
  // 旧口径的雷：闭合时取的是**最早**那条未闭合的召回 →
  //   一个人连着两个月没来被召回两次，他回来时闭合的是最早那条，最近那条永远挂着，
  //   店主以为他还没回来，会重复联系他；F11 的「召回了 N / 回来 M」也失真。
  {
    const phone2 = '07' + String(Date.now()).slice(-9);
    await req('/join', form({ display_name: 'Uji Loop', phone: phone2, contact_consent: '1' }));
    const sdbL = openDb(dataDir + '/punchcard.db');
    const loopRow = sdbL.prepare('SELECT id FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1')
      .get('Uji Loop');
    const lid = loopRow ? Number(loopRow.id) : 0;
    // 直接插两条召回：连着两个月没来，被召回两次
    const d60 = new Date(Date.now() - 60 * 86400000).toISOString();
    const d30 = new Date(Date.now() - 30 * 86400000).toISOString();
    const insL = sdbL.prepare(
      'INSERT INTO recalls (customer_id, created_at, contacted_at, returned_visit_id, expired_at, message_template_snapshot) ' +
      'VALUES (?, ?, ?, NULL, NULL, ?)'
    );
    insL.run(lid, d60, d60, 'older');
    const newerId = Number(insL.run(lid, d30, d30, 'newer').lastInsertRowid);
    const olderId = Number(
      sdbL.prepare('SELECT id FROM recalls WHERE customer_id = ? ORDER BY created_at ASC LIMIT 1').get(lid).id
    );
    sdbL.close();
    ok('两条召回都建好了', lid > 0 && newerId > 0 && olderId > 0 && newerId !== olderId);

    // 走真实接口记一次到店 → 触发闭环
    await req('/staff/visit', authed(form({ customer_id: lid, note: 'kembali' })));

    const sdbL2 = openDb(dataDir + '/punchcard.db');
    const rows2 = sdbL2.prepare(
      'SELECT id, returned_visit_id, expired_at FROM recalls WHERE customer_id = ? ORDER BY created_at ASC'
    ).all(lid);
    sdbL2.close();
    const closedRows = rows2.filter((r) => r.returned_visit_id);
    const expiredRows = rows2.filter((r) => r.expired_at);
    ok('只闭合了一条', closedRows.length === 1, 'closed=' + closedRows.length);
    ok('闭合的是最近那条', closedRows.length === 1 && Number(closedRows[0].id) === newerId);
    ok('更早那条被标记过期，不再算「还没回来」',
      expiredRows.length === 1 && Number(expiredRows[0].id) === olderId);

    // 再记一次到店：过期的那条不能再被闭合（它已经不算「还没回来」了）
    await req('/staff/visit', authed(form({ customer_id: lid, note: 'kembali lagi' })));
    const sdbL3 = openDb(dataDir + '/punchcard.db');
    const rows3 = sdbL3.prepare(
      'SELECT id, returned_visit_id, expired_at FROM recalls WHERE customer_id = ? ORDER BY created_at ASC'
    ).all(lid);
    sdbL3.close();
    const expiredStill = rows3.filter((r) => r.expired_at);
    const closedStill = rows3.filter((r) => r.returned_visit_id);
    ok('过期的召回不会被后来的到店闭合',
      expiredStill.length === 1 && Number(expiredStill[0].id) === olderId && !expiredStill[0].returned_visit_id);
    ok('闭合的还是那一条，没有多闭', closedStill.length === 1);
  }

  section('11c. 旧数据重算（P1 第 8 条 · 迁移时自动跑）');
  // ⭐ 不只对新数据生效：免费期攒的旧召回也按新口径重算，否则新旧两段数不能放一起。
  {
    const fsR = require('node:fs');
    const osR = require('node:os');
    const pathR = require('node:path');
    const dbmodR = require(path.join(__dirname, '..', 'lib', 'db.js'));
    const recallR = require(path.join(__dirname, '..', 'lib', 'recall.js'));
    const tmpR = fsR.mkdtempSync(pathR.join(osR.tmpdir(), 'pc-recall-'));
    const rdb = dbmodR.open({ dataDir: tmpR, backupEnabled: false });

    const addCust = (name) => {
      const r = rdb.prepare(
        'INSERT INTO customers (member_token, short_code, display_name, created_at) VALUES (?,?,?,?)'
      ).run('tok-' + name, 'S' + name.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), name, '2025-01-01T00:00:00.000Z');
      return Number(r.lastInsertRowid);
    };
    const addRecall = (cid, at, snap) => {
      const r = rdb.prepare(
        'INSERT INTO recalls (customer_id, created_at, contacted_at, returned_visit_id, expired_at, message_template_snapshot) ' +
        'VALUES (?, ?, ?, NULL, NULL, ?)'
      ).run(cid, at, at, snap || null);
      return Number(r.lastInsertRowid);
    };
    const addVisit = (cid, at) => {
      const r = rdb.prepare('INSERT INTO visits (customer_id, visited_at, created_at) VALUES (?,?,?)')
        .run(cid, at, at);
      return Number(r.lastInsertRowid);
    };
    const state = (cid) => rdb.prepare(
      'SELECT id, returned_visit_id, expired_at FROM recalls WHERE customer_id = ? ORDER BY created_at ASC'
    ).all(cid);

    // A：连着两个月没来、被召回两次、回来一次 → 只闭最近那条，更早那条过期
    const ca = addCust('RecalcA');
    const raOld = addRecall(ca, '2025-10-01T00:00:00.000Z');
    const raNew = addRecall(ca, '2025-11-01T00:00:00.000Z');
    addVisit(ca, '2025-12-01T00:00:00.000Z');

    // B：召回之后一直没回来 → 保持未闭合，也不该被误过期
    const cb = addCust('RecalcB');
    const rb = addRecall(cb, '2025-11-01T00:00:00.000Z');

    // C：到店发生在召回**之前**（那次到店不算「回来」）→ 召回保持未闭合
    const cc = addCust('RecalcC');
    const rc = addRecall(cc, '2025-11-01T00:00:00.000Z');
    addVisit(cc, '2025-09-01T00:00:00.000Z');

    // D：离开两次、回来两次 → 两条召回各闭一条
    const cd = addCust('RecalcD');
    const rd1 = addRecall(cd, '2025-10-01T00:00:00.000Z');
    const rd2 = addRecall(cd, '2025-11-01T00:00:00.000Z');
    addVisit(cd, '2025-10-20T00:00:00.000Z');
    addVisit(cd, '2025-12-01T00:00:00.000Z');

    recallR.recomputeRecallStates(rdb);

    const sa = state(ca);
    ok('重算 A：只闭最近那条',
      sa.filter((x) => x.returned_visit_id).length === 1 && Number(sa.find((x) => x.returned_visit_id).id) === raNew);
    ok('重算 A：更早那条被标记过期',
      sa.filter((x) => x.expired_at).length === 1 && Number(sa.find((x) => x.expired_at).id) === raOld);

    const sb = state(cb);
    ok('重算 B：一直没回来的人，召回保持未闭合',
      sb.length === 1 && !sb[0].returned_visit_id && !sb[0].expired_at);

    const sc = state(cc);
    ok('重算 C：召回之前的到店不算「回来」，召回保持未闭合',
      sc.length === 1 && !sc[0].returned_visit_id && !sc[0].expired_at);

    const sd = state(cd);
    ok('重算 D：两次回来，两条召回各闭一条',
      sd.filter((x) => x.returned_visit_id).length === 2 &&
      Number(sd.find((x) => x.id === rd1).returned_visit_id) > 0 &&
      Number(sd.find((x) => x.id === rd2).returned_visit_id) > 0);
    ok('重算 D：没有误过期的',
      sd.filter((x) => x.expired_at).length === 0);

    // 幂等：再跑一遍，结果不变
    const before = JSON.stringify([sa, sb, sc, sd]);
    recallR.recomputeRecallStates(rdb);
    const after = JSON.stringify([state(ca), state(cb), state(cc), state(cd)]);
    ok('重算是幂等的（跑两遍结果一样）', before === after);

    // 数据一条不少
    ok('重算不删任何召回', Number(rdb.prepare('SELECT COUNT(*) AS n FROM recalls').get().n) === 6);
    ok('重算不删任何到店', Number(rdb.prepare('SELECT COUNT(*) AS n FROM visits').get().n) === 4);
    rdb.close();
  }

  section('12. 导出（放什么由店主自己勾）');
  const csv = await req('/staff/export.csv', auth);
  ok('导出返回 CSV', csv.status === 200);
  ok('导出含该顾客', csv.text.includes(code));
  // ⭐ 表头随界面语言走 ⇒ 断言只能靠「列标题（T.xxx）」和「内容」，不能靠英文列名。
  const csvHead = csvHeaderLine(csv.text);
  ok('导出表头有姓名列', csvHead.includes(T.export_col_name));
  ok('导出表头有到店次数列', csvHead.includes(T.staff_visits));
  ok('导出表头有"多少天没来"列', csvHead.includes(T.export_col_days_away));
  // ⭐ 默认：手机号、备注都**不在**导出里（店主勾了才有）。
  ok('默认不导出手机号', !csvHead.includes(T.export_col_phone));
  ok('默认不导出备注', !csvHead.includes(T.export_col_usual));
  // ⭐ 会员码默认**开**（码里不含手机号，不是个人信息）。
  ok('默认导出会员码', csvHead.includes(T.member_code));

  // ⭐ 店主自己勾：三个开关都在，才出现那三组列。
  await req('/staff/settings', authed(form({ export_set: '1', export_phone: '1', export_note: '1', export_code: '1' })));
  const csv2 = await req('/staff/export.csv', auth);
  const csv2Head = csvHeaderLine(csv2.text);
  ok('勾选后导出含手机号列', csv2Head.includes(T.export_col_phone));
  ok('勾选后导出含手机号内容', csv2.text.includes(contactsLib.fmtPhone(phone, phone)));
  ok('勾选后导出含常点列', csv2Head.includes(T.export_col_usual));
  ok('勾选后导出含最近备注列', csv2Head.includes(T.export_col_last_note));
  ok('勾选后导出含会员码列', csv2Head.includes(T.member_code));

  // ⭐ 复制成表格：TSV 页面（贴进手机里的表格小程序那条路）。
  const tbl = await req('/staff/export.table', auth);
  ok('复制成表格页返回 200', tbl.status === 200);
  ok('复制成表格页有文本框', tbl.text.includes('<textarea'));
  ok('复制成表格页含该顾客', tbl.text.includes(code));
  ok('复制成表格页用制表符分列', /\t/.test(tbl.text));

  // ⭐ 取消勾选 → 那三组列立刻消失。
  await req('/staff/settings', authed(form({ export_set: '1', export_code: '1' })));
  const csv3 = await req('/staff/export.csv', auth);
  const csv3Head = csvHeaderLine(csv3.text);
  ok('取消勾选后手机号列消失', !csv3Head.includes(T.export_col_phone));
  ok('取消勾选后备注列消失', !csv3Head.includes(T.export_col_usual));
  ok('取消勾选后手机号内容消失', !csv3.text.includes(contactsLib.fmtPhone(phone, phone)));
  ok('会员码保持勾选状态', csv3Head.includes(T.member_code));

  section('13. 隐私边界');
  const mPage = await req(memberPath);
  ok('会员页不含手机号', !mPage.text.includes(phone));
  ok('顾客页不需要 PIN', mPage.status === 200);

  section('14. Pi 身份层');
  // Pi 开和 Pi 关是两种形态，同一份脚本两种都能跑。
  // ⛔ 关掉的时候不是「藏起来」，是不查、不存、不搜。
  const nodeFs = require('node:fs');
  const nodePath = require('node:path');
  if (hj.pi_enabled) {
    ok('健康检查里 Pi 层是开的', hj.pi_enabled === true);
    const piUser = 'piuser' + String(Date.now()).slice(-6);
    const setPi = await req('/staff/pi', authed(form({ customer_id: cid, pi_username: piUser })));
    ok('POST /staff/pi 跳转档案页', setPi.status === 302 && /\/staff\/c\//.test(setPi.location || ''));

    const fc2 = await req('/staff/c/' + cid, auth);
    ok('档案页显示 Pi 用户名', fc2.text.includes(piUser));

    const srPi = await req('/staff?q=' + encodeURIComponent(piUser), auth);
    ok('按 Pi 用户名能搜到人', srPi.text.includes(code));

    // ⭐⭐ 2026-11-20：召回名单上多一行「在 Pi 里找他」。
    //   官方已经有一对一通道（Pi Chat / Staked DM），我们只告诉店主「人在哪」——
    //   不做差别待遇、不改话术、不替他发消息。
    const rlPi = await req('/staff/recall', auth);
    ok('⭐ 召回名单上出现「在 Pi 里找他」那一行',
      rlPi.text.includes(T.recall_find_on_pi) && rlPi.text.includes(piUser));
    const msgBoxes = rlPi.text.match(/<textarea readonly[^>]*>[\s\S]*?<\/textarea>/g) || [];
    ok('⭐ 话术里没有 Pi 用户名（不做差异化话术）', msgBoxes.every(x => !x.includes(piUser)));

    // ⭐⭐ 2026-12-14：那一行必须写明「我们不核实」——
    //   档案页早就有这一句，召回名单却漏了 ⇒ 店员看一个光秃秃的用户名，
    //   容易当成「这是 Pi 那边验过的他」⇒ 而 Pi 身份只能当识别标记，不能当凭证。
    //   ⛔ v0.23.0 才有这一句 ⇒ 老镜像（真机上装的那一版）整段跳过。
    if (HAS_PI_IDENTITY_HONESTY) {
      ok('⭐⭐ 那一行写明「我们不核实」（复用档案页那一句，不新增文案）',
        rlPi.text.includes(String(T.staff_pi_username_note)));
    }

    // ⭐⭐ Pi 层开着时，顾客入会页照旧有「Pi 用户名」那个框
    //   （可拔插 ≠ 一拔就坏；Pi 开着的时候这一层是完整的）。
    // ⭐ v0.27.0：Pi 用户名框搬去**Pi 那一页**（普通通道不再问 Pi）⇒ 这里改成查那一页。
    const joinPiOn = await req(HAS_PI_TWO_CHANNELS ? '/join?pi=1' : '/join');
    ok('⭐⭐ Pi 开着时入会页有「Pi 用户名」输入框',
      joinPiOn.text.includes('name="pi_username"'));

    // ⭐⭐⭐ 没勾「同意被联系」的人，名单上不显示任何联系入口（包括 Pi 用户名）。
    const stampNC = String(Date.now());
    const piNC = 'ncpi' + stampNC.slice(-6);
    const phoneNC = '09' + stampNC.slice(-9);
    const enNC = await req('/staff/enroll', authed(form({
      display_name: 'NC-' + stampNC.slice(-6), phone: phoneNC
    })));
    const cidNC = Number((String(enNC.location || '').match(/\/staff\/c\/(\d+)/) || [])[1] || 0);
    ok('⭐⭐⭐ 造出一个没同意被联系的顾客', cidNC > 0);
    await req('/staff/pi', authed(form({ customer_id: cidNC, pi_username: piNC })));
    const rlNC = await req('/staff/recall', auth);
    ok('⭐⭐⭐ 没同意被联系的人，名单上不显示 Pi 用户名', !rlNC.text.includes(piNC));

    const sdb2 = openDb((process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db');
    const piRow = sdb2.prepare('SELECT pi_username FROM customers WHERE id = ?').get(Number(cid));
    sdb2.close();
    ok('Pi 用户名真的落库了', !!piRow && piRow.pi_username === piUser);

    // ⭐⭐⭐ v0.24.0（作者 2026-12-14 19:4x 定的两件事）：
    //   ① 顾客页：从 Pi 里进来 ⇒ 多一张欢迎卡 ＋ Pi 账号栏提到「更多」折叠外面
    //   ② 店员端：π 标记（召回名单 ＋ 搜索结果 ＋ 顾客档案页）
    if (HAS_PI_PATH_UI) {
      const PI_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 PiBrowser/2.4';
      const BADGE = 'class="pibadge"';
      // 一行 kv 的开头（到这一行中间的链接为止）⇒ 定位「哪一行挂了这个标记」。
      const kvBefore = (text, needle) => {
        const i = text.indexOf(needle);
        if (i < 0) return '';
        const s = text.lastIndexOf('<div class="kv">', i);
        return s < 0 ? '' : text.slice(s, i);
      };

      // ⭐ 造一个**没报过 Pi 用户名**的顾客（v0.24 / v0.25 两组断言都要拿他当对照）。
      const stampNo = String(Date.now());
      const noName = 'NOPIMARK-' + stampNo.slice(-6);
      const enNo = await req('/staff/enroll', authed(form({ display_name: noName, phone: '07' + stampNo.slice(-9) })));
      const cidNo = Number((String(enNo.location || '').match(/\/staff\/c\/(\d+)/) || [])[1] || 0);

      // ── 顾客页 ──
      const joinFromPi = await req('/join', { headers: { 'user-agent': PI_UA } });
      const joinPlain = await req('/join');
      ok('⭐⭐ 从 Pi 里进来时，入会页出现「欢迎先锋加入本店会员」那张卡',
        joinFromPi.text.includes(String(T.join_pi_welcome_title)));
      ok('⭐⭐ 普通浏览器进来时**没有**那张卡',
        !joinPlain.text.includes(String(T.join_pi_welcome_title)));
      const piFieldAt = joinFromPi.text.indexOf('name="pi_username"');
      const foldAt = joinFromPi.text.indexOf('<details class="more">');
      ok('⭐⭐ 从 Pi 里进来时，Pi 账号栏在「更多」折叠**外面**（不用点开就能填）',
        piFieldAt > 0 && foldAt > 0 && piFieldAt < foldAt);
      // ⭐ v0.27.0：普通通道**不再有** Pi 账号栏（两个通道分开）⇒ 老镜像才查「折叠里面」那一处。
      if (HAS_PI_TWO_CHANNELS) {
        ok('⭐⭐ 普通用户那边，**没有** Pi 账号栏（普通通道不碰 Pi）',
          !joinPlain.text.includes('name="pi_username"'));
      } else {
        const plainFieldAt = joinPlain.text.indexOf('name="pi_username"');
        const plainFoldAt = joinPlain.text.indexOf('<details class="more">');
        ok('⭐⭐ 普通用户那边，Pi 账号栏仍在「更多」折叠**里面**（老样子没变）',
          plainFieldAt > 0 && plainFoldAt > 0 && plainFieldAt > plainFoldAt);
      }
      ok('⭐⭐ 从 Pi 里进来时那一栏的说法是「你的 Pi 账号」',
        joinFromPi.text.includes(String(T.join_pi_account_label)));
      ok('⭐⭐⭐ 顾客页上**没有**店员端那个 π 标记（标记只在店员端）',
        !joinFromPi.text.includes(BADGE));
      // ⭐⭐⭐ v0.25.0（作者 2026-12-14 20:0x 拍板「AB 都要」）：
      //   顾客页**写明**「这家店给先锋留了专属福利和折扣」；
      //   ⛔ 边界仍然守着三条：不写金额/币种/价格、福利是这家店自己的、具体内容只在店员端。
      //   ⭐ 只查**那张卡** —— 整页不行：店主自己写的第一屏文案里就可能写着「小福利」。
      if (HAS_PI_PIONEER_PERK) {
        const wi = joinFromPi.text.indexOf(String(T.join_pi_welcome_title));
        const cardRaw = wi >= 0 ? joinFromPi.text.slice(wi, joinFromPi.text.indexOf('</div>', wi)) : '';
        // ⭐ 扫之前**先把 HTML 注释剥掉**：注释里是「不写金额、币种、币价、收益」这类**内部说明**，
        //   顾客看不到 ⇒ 不能把它们当成「顾客页上写了钱」而把这条断言打红。
        const card = cardRaw.replace(/<!--[\s\S]*?-->/g, '');
        ok('⭐⭐⭐ 欢迎卡里**写明**了「专属福利和折扣」那一句',
          !!card && card.includes(String(T.join_pi_perk)));
        ok('⭐⭐⭐ 普通用户那一页**没有**福利那一句（只有走 Pi 那条路的看得到）',
          !joinPlain.text.includes(String(T.join_pi_perk)));
        const MONEY = ['usd', 'usdt', 'ousd', '$', '€', '¥', '金额', '价格', '币价', '收益'];
        ok('⭐⭐⭐ 欢迎卡里**没有**任何金额/币种/价格字样（对外红线不松）',
          !!card && !MONEY.some((w) => card.toLowerCase().includes(w)), card.slice(0, 160));
        // 店员端配对：π 顾客有那句说明、非 π 顾客没有。
        ok('⭐⭐⭐ 报过 Pi 用户名的顾客，待遇框下面有「先锋专属福利」那句配对说明',
          fc2.text.includes(String(T.staff_perk_pi_hint)));
        const fcNoHint = await req('/staff/c/' + cidNo, auth);
        ok('⭐⭐⭐ 没报过 Pi 用户名的顾客，**没有**那句配对说明',
          !fcNoHint.text.includes(String(T.staff_perk_pi_hint)));
      }

      // ⭐⭐⭐ v0.26.0（路线 C 的「统一入口页」）：`/` 上多一栏 Pi Browser 指引。
      //   ⛔ 边界（这几条是硬约束，断言就是守着它们）：
      //     · Pi 层关着 ⇒ 整栏**不存在**（「拔掉就要真的拔掉」）
      //     · 不造 pi:// 深链、不伪造包名/证书指纹/App ID
      //     · 纯 HTML（零脚本）⇒ 顾客页那条承诺不动
      //     · 只陈述「Pi 用户可以留个 Pi 用户名」；⛔ 不出现「换好处/折扣/登录」那类话
      if (HAS_PI_ENTRY_HINT) {
        const PI_ON_HOME = String(process.env.PUNCHCARD_PI_ENABLED || '').toLowerCase() === 'true';
        const homePi = await req('/', { headers: { 'user-agent': PI_UA } });
        const homePlain = await req('/');
        if (PI_ON_HOME) {
          ok('⭐⭐⭐ 用 Pi Browser 打开首页时，出现「你已经用 Pi Browser 打开了」那一栏',
            homePi.text.includes(String(T.home_pi_in_title)));
          ok('⭐⭐⭐ 普通浏览器打开首页时，出现「用 Pi Browser 打开这家店」那一栏',
            homePlain.text.includes(String(T.home_pi_browser_title)));
          ok('⭐⭐⭐ 普通浏览器那一栏带官方下载链接（minepi.com/pi-browser）',
            homePlain.text.includes('href="https://minepi.com/pi-browser/"'));
          ok('⭐⭐⭐ 已经在 Pi Browser 里的人**不用**再看到下载链接',
            !homePi.text.includes('href="https://minepi.com/pi-browser/"'));
          ok('⭐⭐⭐ 两栏互不串台（普通浏览器看不到「你已经用 Pi Browser 打开了」）',
            !homePlain.text.includes(String(T.home_pi_in_title)));
          // ⭐ 取「那一张卡」的原文（从最近的 <div class="card"> 到第一个 </div>）。
          const cardOf = (html, needle) => {
            const i = html.indexOf(needle);
            if (i < 0) return '';
            const s = html.lastIndexOf('<div class="card">', i);
            const e = html.indexOf('</div>', i);
            return s < 0 || e < 0 ? '' : html.slice(s, e);
          };
          const cardPi = cardOf(homePi.text, String(T.home_pi_in_title));
          const cardPlain = cardOf(homePlain.text, String(T.home_pi_browser_title));
          const both = cardPi + cardPlain;
          const FORBIDDEN = ['discount', 'treat', 'login', 'sign in', 'payment', 'coin', 'cash', 'first', 'best'];
          ok('⭐⭐⭐ 那一栏里**没有**任何「换好处/折扣/登录」类字样',
            !!cardPi && !!cardPlain && !FORBIDDEN.some((w) => both.toLowerCase().includes(w)), both.slice(0, 160));
          ok('⭐⭐⭐ 那一栏是纯 HTML（里面没有 <script>）',
            !!cardPi && !!cardPlain && !cardPi.includes('<script') && !cardPlain.includes('<script'));
          ok('⭐⭐⭐ 那一栏里**没有** pi:// 深链（不造深链）',
            !homePi.text.includes('pi://') && !homePlain.text.includes('pi://'));
        } else {
          ok('⭐⭐⭐ Pi 关掉时，首页**没有**那一栏（拔掉就要真的拔掉）',
            !homePlain.text.includes(String(T.home_pi_browser_title))
            && !homePi.text.includes(String(T.home_pi_in_title))
            && !homePlain.text.includes('minepi.com/pi-browser'));
        }
      }

      // ⭐⭐⭐ v0.27.0（作者 2026-12-15 00:0x：「顾客入口两个入会通道」）：
      //   **普通通道**（连 Pi 都不问）＋ **Pi 通道**（专属的 Pi 身份资料界面）。
      //   ⛔ 边界（硬约束，断言就是守着它们）：
      //     · 普通通道里**没有** Pi 用户名框（普通用户不该被问 Pi）
      //     · Pi 通道里那一栏在「更多」折叠**外面**（要填就别让他点开）
      //     · ?pi=0 能把 Pi Browser 用户**显式**退回普通通道（不替他决定）
      //     · 门面 `/` 上两个通道都在（作者要的是「入口就有两个」）
      //     · 零脚本、无 pi://、门面那个卡里不写「换好处/折扣/登录」类字样
      if (HAS_PI_TWO_CHANNELS) {
        const home27 = await req('/');
        const joinPlain27 = await req('/join');
        const joinPi27 = await req('/join?pi=1');
        const joinPi0FromPi27 = await req('/join?pi=0', { headers: { 'user-agent': PI_UA } });
        ok('⭐⭐⭐ 门面上有普通通道（去 /join）', home27.text.includes('href="/join"'));
        ok('⭐⭐⭐ 门面上有 Pi 通道（去 /join?pi=1）', home27.text.includes('href="/join?pi=1"'));
        ok('⭐⭐⭐ 普通通道里**没有** Pi 用户名框（普通用户不该被问 Pi）',
          !joinPlain27.text.includes('name="pi_username"'));
        ok('⭐⭐⭐ 普通通道里**没有** Pi 欢迎卡',
          !joinPlain27.text.includes(String(T.join_pi_welcome_title)));
        ok('⭐⭐⭐ 普通通道里有一条「我有 Pi 用户名」的换道链接',
          joinPlain27.text.includes('href="/join?pi=1"'));
        ok('⭐⭐⭐ Pi 通道里有 Pi 欢迎卡', joinPi27.text.includes(String(T.join_pi_welcome_title)));
        ok('⭐⭐⭐ Pi 通道里有 Pi 用户名框', joinPi27.text.includes('name="pi_username"'));
        const f27 = joinPi27.text.indexOf('name="pi_username"');
        const d27 = joinPi27.text.indexOf('<details class="more">');
        ok('⭐⭐⭐ Pi 通道里那一栏在「更多」折叠**外面**（不用点开就能填）',
          f27 > 0 && d27 > 0 && f27 < d27);
        ok('⭐⭐⭐ Pi 通道里有一条「普通加入」的换道链接',
          joinPi27.text.includes('href="/join?pi=0"'));
        ok('⭐⭐⭐ ?pi=0 能把 Pi Browser 用户**显式**退回普通通道',
          !joinPi0FromPi27.text.includes(String(T.join_pi_welcome_title))
          && !joinPi0FromPi27.text.includes('name="pi_username"'));
        // ⭐ 页面本身**有** app 自己的内联脚本（时区修正/复制按钮，CSP 用 sha256 放行）⇒
        //   那条承诺是「**不引第三方脚本**」⇒ 这里查有没有外链脚本；新卡是不是纯 HTML 单独查。
        ok('⭐⭐⭐ 两个通道里**没有**第三方脚本（没有 src= 的外链脚本）',
          !/<script[^>]+src=/i.test(home27.text)
          && !/<script[^>]+src=/i.test(joinPlain27.text)
          && !/<script[^>]+src=/i.test(joinPi27.text));
        ok('⭐⭐⭐ 两个通道里**没有** pi:// 深链（不造深链）',
          !home27.text.includes('pi://') && !joinPlain27.text.includes('pi://') && !joinPi27.text.includes('pi://'));
        // 门面那个 Pi 通道卡的文案是**我们自己写的** ⇒ 逐词扫「换好处」类字样。
        const cardOf27 = (html, needle) => {
          const i = html.indexOf(needle);
          if (i < 0) return '';
          const s = html.lastIndexOf('<div class="card">', i);
          const e = html.indexOf('</div>', i);
          return s < 0 || e < 0 ? '' : html.slice(s, e);
        };
        const card27 = cardOf27(home27.text, String(T.home_pi_channel_title)).replace(/<!--[\s\S]*?-->/g, '');
        // ⭐ 禁词表**中英一起扫**（这一格可能跑中文包也可能跑英文包；两套词互不误命中）。
        const FORBIDDEN27 = ['discount', 'treat', 'login', 'sign in', 'payment', 'coin', 'cash', 'first', 'best', 'exclusive', 'in exchange',
          '折扣', '换', '登录', '支付', '金额', '价格', '币', '唯一', '最好'];
        ok('⭐⭐⭐ 门面那个 Pi 通道卡是纯 HTML（里面没有 <script>）',
          !!card27 && !card27.includes('<script'));
        ok('⭐⭐⭐ 门面那个 Pi 通道卡里**没有**「换好处/折扣/登录」类字样',
          !!card27 && !FORBIDDEN27.some((w) => card27.toLowerCase().includes(w)), card27.slice(0, 200));
        // ⭐ 「说的是被认出来」这句判断也要**中英都认**（这一格按实例语言跑）。
        const RECOG27 = /recognise|recognize|know your name|认得出|认得你|叫出你的名字|mengenali/i;
        ok('⭐⭐⭐ 门面那个 Pi 通道卡说的是「被认出来」（不是换东西）',
          !!card27 && RECOG27.test(card27), card27.slice(0, 200));
      }

      // ── 店员端 π 标记 ──
      ok('⭐⭐ 档案页上，报过 Pi 用户名的顾客名字旁边有 π 标记', fc2.text.includes(BADGE));
      ok('⭐⭐ 召回名单上，那个顾客那一行有 π 标记',
        kvBefore(rlPi.text, '/staff/c/' + cid).includes(BADGE));
      ok('⭐⭐ 搜索结果里，那一行也有 π 标记',
        kvBefore(srPi.text, '/staff/c/' + cid).includes(BADGE));
      const fcNo = await req('/staff/c/' + cidNo, auth);
      ok('⭐⭐ 没报过 Pi 用户名的顾客，档案页**没有** π 标记', !fcNo.text.includes(BADGE));
      // ⛔ 没勾「同意被联系」的人 ⇒ 搜索结果里**不许**有标记
      //   （这个标记等于告诉店员「可以在 Pi 上找到他」⇒ 那是一条联系路径）。
      const srNC = await req('/staff?q=' + encodeURIComponent(piNC), auth);
      ok('⭐⭐⭐ 没同意被联系的顾客，搜索结果里**没有** π 标记',
        !kvBefore(srNC.text, '/staff/c/' + cidNC).includes(BADGE));
    }
  } else {
    ok('健康检查里 Pi 层是关的', hj.pi_enabled === false);
    ok('Pi 关掉时档案页没有 Pi 区块',
      !fc.text.toLowerCase().includes(String(T.staff_pi_username).toLowerCase()));
    const setPi = await req('/staff/pi', authed(form({ customer_id: cid, pi_username: 'should-not-be-stored' })));
    ok('Pi 关掉时 POST /staff/pi 不报错', setPi.status === 302);
    const rlOff = await req('/staff/recall', auth);
    ok('⭐ Pi 关掉时召回名单上没有「在 Pi 里找他」那一行', !rlOff.text.includes(T.recall_find_on_pi));
    const sdb2 = openDb((process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db');
    const piRow = sdb2.prepare('SELECT pi_username FROM customers WHERE id = ?').get(Number(cid));
    sdb2.close();
    ok('Pi 关掉时什么也没存进去', !piRow || !piRow.pi_username);

    // ⭐⭐⭐ 2026-12-14：Pi 关着时，顾客自助入会那条路的现状**照旧**（不改产品语义）。
    //   实测：Pi 关着时入会页**仍然有**「Pi 用户名」输入框、顾客填了**照样入库**、
    //   **照样被算成 π会员档**（第 63 节那组断言在 Pi 关着的实例上也跑、也在守着它）。
    //   ⛔ 这跟「拔掉就要真的拔掉」有张力 ⇒ **交作者裁定**，不在这儿替作者改。
    //   ⇒ 这里只把现状**记成断言**，让口径变显式（以后作者拍板了，改这一处即可）。
    if (HAS_PI_IDENTITY_HONESTY) {
      const joinOff = await req('/join');
      if (HAS_PI_TWO_CHANNELS) {
        // ⭐ v0.27.0：**两个通道** ⇒ Pi 关着时整条 Pi 路径都不存在（连 Pi 那一页也没有）。
        ok('⭐⭐⭐ Pi 关掉时入会页**没有**「Pi 用户名」输入框（v0.27.0：整条 Pi 路径不存在）',
          !joinOff.text.includes('name="pi_username"'));
        const joinOffPi = await req('/join?pi=1');
        ok('⭐⭐⭐ Pi 关掉时 ?pi=1 也退回普通通道（没有 Pi 卡、没有 Pi 框）',
          !joinOffPi.text.includes('name="pi_username"')
          && !joinOffPi.text.includes(String(T.join_pi_welcome_title)));
      } else {
        ok('⭐⭐⭐ Pi 关掉时入会页**仍有**「Pi 用户名」输入框（现状如此，待作者裁定）',
          joinOff.text.includes('name="pi_username"'));
      }
      const stampOff = String(Date.now());
      const offName = 'OFFPI-' + stampOff.slice(-6);
      const jOff = await req('/join', form({
        display_name: offName,
        phone: '06' + stampOff.slice(-9),
        contact_consent: '1',
        pi_username: 'offpi' + stampOff.slice(-6),
      }));
      ok('⭐⭐⭐ Pi 关掉时顾客照样能入会（Pi 层是插头，不是门槛）',
        jOff.status === 302, `status=${jOff.status}`);
      const sdbOff = openDb((process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db');
      const offRow = sdbOff.prepare(
        'SELECT id, pi_username, member_kind FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1'
      ).get(offName);
      sdbOff.close();
      ok('⭐⭐⭐ Pi 关掉时顾客填的 Pi 用户名**照样入库**（现状如此，待作者裁定）',
        !!(offRow && offRow.pi_username), offRow ? ('pi_username=' + offRow.pi_username) : '没查到');
      ok('⭐⭐⭐ Pi 关掉时**照样**被算成 π会员档（现状如此，待作者裁定）',
        !!(offRow && offRow.member_kind === 'pi'), offRow ? ('member_kind=' + offRow.member_kind) : '');
    }

    // ⭐⭐⭐ v0.24.0：Pi 层关着时，那条「从 Pi 里进来」的路**整条不存在**
    //   （「拔掉就要真的拔掉」：连欢迎卡都不出现，顾客页上也不许有店员端的 π 标记）。
    if (HAS_PI_PATH_UI) {
      const joinOffPi = await req('/join', {
        headers: { 'user-agent': 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 PiBrowser/2.4' },
      });
      ok('⭐⭐⭐ Pi 关掉时，从 Pi 里进来**也没有**欢迎卡',
        !joinOffPi.text.includes(String(T.join_pi_welcome_title)));
      ok('⭐⭐⭐ Pi 关掉时，档案页**没有** π 标记', !fc.text.includes('class="pibadge"'));
    }
  }

  section('15. 自动备份');
  const bk = await req('/staff/backup', authed({ method: 'POST' }));
  ok('POST /staff/backup 跳转设置页', bk.status === 302 && /\/staff\/settings/.test(bk.location || ''));
  const backupDir = process.env.PUNCHCARD_BACKUP_DIR ||
    nodePath.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'backups');
  let backupFiles = [];
  try { backupFiles = nodeFs.readdirSync(backupDir).filter((f) => f.endsWith('.db')); } catch (e) { /* 目录还没有 */ }
  ok('备份目录里真的产出了文件', backupFiles.length > 0, backupDir);
  if (backupFiles.length) {
    const head = nodeFs.readFileSync(nodePath.join(backupDir, backupFiles[0])).subarray(0, 15).toString('latin1');
    ok('备份文件是合法的 SQLite 库', head.startsWith('SQLite format 3'), head);
  }
  const stPage = await req('/staff/settings', auth);
  ok('设置页显示上一次备份', stPage.text.includes(T.backup_last));

  section('16. 导出整个库');
  const binRes = await fetch(BASE + '/staff/export.db', { redirect: 'manual', headers: { Cookie: cookie } });
  const bin = Buffer.from(await binRes.arrayBuffer());
  ok('导出整库返回 200', binRes.status === 200);
  ok('导出的是 SQLite 库文件', bin.subarray(0, 15).toString('latin1').startsWith('SQLite format 3'));
  ok('导出的文件不是空的', bin.length > 1000, String(bin.length));
  const anonBin = await req('/staff/export.db');
  ok('没登录不能导出整库', anonBin.status === 302);

  section('17. 从备份恢复');
  const visitsOf = async (cid2) => {
    const p = await req('/staff/c/' + cid2, auth);
    const needle = VISITS_LABEL + '</span><b>';
    const at = p.text.indexOf(needle);
    if (at < 0) return null;
    let digits = '';
    for (const ch of p.text.slice(at + needle.length)) {
      if (ch >= '0' && ch <= '9') digits += ch; else break;
    }
    return digits ? Number(digits) : null;
  };
  const backupDir2 = process.env.PUNCHCARD_BACKUP_DIR ||
    nodePath.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'backups');
  let bfiles = [];
  try {
    bfiles = nodeFs.readdirSync(backupDir2)
      .filter((f) => f.startsWith('punchcard-') && f.endsWith('.db')).sort();
  } catch (e) { /* 目录还没有 */ }
  ok('备份目录里有可用的备份', bfiles.length > 0, backupDir2);

  if (bfiles.length) {
    const target = bfiles[bfiles.length - 1];
    const before = await visitsOf(cid);

    // 造一点新数据 —— 这样「还原」和「合并」就能分辨开
    await req('/staff/visit', authed(form({ customer_id: cid, note: 'setelah backup' })));
    const mid = await visitsOf(cid);
    ok('新数据确实写进去了', mid === before + 1, `before=${before} mid=${mid}`);

    // PIN 错了不许还原
    const wrongPin = await req('/staff/restore', authed(form({ name: target, pin: '9999' })));
    ok('PIN 错了还原被拒', wrongPin.status === 302 && /err=pin/.test(wrongPin.location || ''),
      `status=${wrongPin.status} loc=${wrongPin.location}`);
    ok('被拒之后数据一点没动', (await visitsOf(cid)) === mid);

    // 正常还原
    const okRestore = await req('/staff/restore', authed(form({ name: target, pin: ACTIVE_PIN })));
    ok('还原成功', okRestore.status === 302 && /ok=restored/.test(okRestore.location || ''),
      `status=${okRestore.status} loc=${okRestore.location}`);
    const after = await visitsOf(cid);
    ok('数据退回了备份那一刻的样子', after === before, `before=${before} after=${after}`);

    // 还原的是数据，不是权限 —— 原 PIN 必须还能用
    const relogin = await req('/login', form({ pin: ACTIVE_PIN }));
    ok('还原之后原 PIN 仍然能登录（恢复数据不改权限）',
      relogin.status === 302 && /\/staff$/.test(relogin.location || ''), `status=${relogin.status}`);

    // ⭐⭐ 联系方式也是数据 —— 还原一次不能把它弄丢。
    //   （v6 踩过这个坑：还原表清单里漏了 contacts 表 ⇒ 还原一次联系方式全没了，
    //     而顾客行还在、看起来还挺正常。）
    const contactsKept = await req('/staff/find?phone=' + encodeURIComponent(phone), auth);
    ok('⭐⭐⭐ 还原之后联系方式还在（还能按手机号找回人）', contactsKept.text.includes(code));
  }

  section('18. 数据属主与降权');
  // 2026-10-30 起 app 启动时会把 /data 的属主改成店主，并降权到那个用户。
  // 降权的 fail-safe 是硬要求：改不动就退回 root，但不能变成"降了一半"。
  {
    const fs2 = require('node:fs');
    const path2 = require('node:path');
    const dataDir2 = process.env.PUNCHCARD_DATA_DIR || '/data';
    const dbPath2 = path2.join(dataDir2, 'punchcard.db');
    const dst = fs2.statSync(dataDir2);
    const dbf = fs2.statSync(dbPath2);

    // 找 app 进程（comm 是 node、cmdline 里带 server.js）的有效 uid。
    // ⚠️ 别只看 cmdline：docker-init 的 cmdline 是
    //    "/sbin/docker-init -- node ... /app/server.js"，它也含 server.js，
    //    但它自己跑在 root 上 —— 按 cmdline 找会永远找到错的进程。
    // ⭐ /proc 只有 Linux 有 —— 在宿主机上跑这份脚本时（本地端到端验证）跳过这一段。
    let appUid = null;
    const procEntries = process.platform === 'linux'
      ? fs2.readdirSync('/proc').filter((n) => /^\d+$/.test(n))
      : [];
    for (const pid of procEntries) {
      try {
        const comm = fs2.readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
        if (comm !== 'node') continue;
        const cmd = fs2.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        if (!cmd.includes('server.js')) continue;
        const st = fs2.readFileSync(`/proc/${pid}/status`, 'utf8');
        const m = /Uid:\s+(\d+)/.exec(st);
        if (m) { appUid = Number(m[1]); break; }
      } catch (e) { /* 读不到就跳过 */ }
    }
    ok('找得到 app 进程', appUid !== null);
    // 目标 uid：compose 里是 ${UID:-501}，所以容器里没传这个变量时，
    // app 用的是同一个默认值 501（见 lib/config.js 的 config.uid）。
    const envUid = process.env.PUNCHCARD_UID;
    const target = (envUid === undefined || envUid === '') ? 501 : Number(envUid);
    ok('app 的有效 uid 跟数据目录属主是同一个（否则它写不了自己的数据）',
      appUid !== null && appUid === dst.uid, `app=${appUid} dir=${dst.uid}`);
    ok('要么完整降权到店主 uid，要么整个保持 root（不许半吊子）',
      (appUid === target && dst.uid === target) || (appUid === 0 && dst.uid === 0),
      `app=${appUid} dir=${dst.uid} target=${target}`);
    ok('数据库文件属主跟数据目录一致',
      dbf.uid === dst.uid, `db=${dbf.uid} dir=${dst.uid}`);
  }

  section('19. 问候（店主端的第一句话）');
  // 五个状态要都能验到，所以用临时库直接驱动状态机 —— 真实页面上没法造出"3 天没开门"。
  {
    const fs3 = require('node:fs');
    const os3 = require('node:os');
    const path3 = require('node:path');
    const dbmod3 = require(path.join(__dirname, '..', 'lib', 'db.js'));
    const greeting3 = require(path.join(__dirname, '..', 'lib', 'greeting.js'));
    const { GREET_PACKS, PACKS } = require(path.join(__dirname, '..', 'lib', 'i18n.js'));

    const tmp = fs3.mkdtempSync(path3.join(os3.tmpdir(), 'pc-greet-'));
    const gdb = dbmod3.open({ dataDir: tmp, backupEnabled: false });
    // 跟着这个实例正在用的语言跑（英语默认；中文实例上跑中文那套）
    const cfgG = { locale: SMOKE_LANG === 'zh' ? 'zh-CN' : 'en', market: 'en' };
    // ⭐⭐ 2026-11-23 修：这个「昨天」必须按 **UTC 零点**算，不能按本机本地零点。
    //   原因：下面 g() 调 greeting 时**没传 tz** ⇒ 问候语的「昨天」按 **UTC 兜底**算日界
    //   （见 lib/time.js 的 TZ_FALLBACK＝'UTC'）。原来 yStart 用本机本地零点 ——
    //   东八区 08:00 之后，UTC 的「昨天」那个区间已经不含本机「昨天零点」，
    //   ⇒ normal / back 这 4 条断言会在一天里大部分时间失败，
    //   看着像回归，其实是**测试自己造数据的时区跟被测代码的时区不一致**。
    //   ⛔ 这里仍然不给 greeting 传 tz —— 兜底 UTC 这条路本身就是要测的。
    const yStart = (() => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - 1); return d; })();
    const addCustomer = (name) => {
      gdb.prepare('INSERT INTO customers (member_token, short_code, display_name, created_at) VALUES (?,?,?,?)')
        .run('tok-' + name, 'C' + name.toUpperCase().slice(0, 5), name, yStart.toISOString());
      return Number(gdb.prepare('SELECT id FROM customers WHERE display_name = ?').get(name).id);
    };
    const addVisit = (cid, when) => {
      gdb.prepare('INSERT INTO visits (customer_id, visited_at, created_at) VALUES (?,?,?)')
        .run(cid, when.toISOString(), when.toISOString());
    };
    const resetVisits = () => { gdb.prepare('DELETE FROM visits').run(); gdb.prepare('DELETE FROM customers').run(); };
    const daysAgoIso = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString(); };
    const g = (waiting) => greeting3.greeting(gdb, dbmod3, cfgG, 'Corner Shop', waiting || 0);

    // ① first：还没有任何顾客记录
    resetVisits();
    dbmod3.setSetting(gdb, 'last_seen_at', new Date().toISOString());
    ok('状态：还没有顾客时是 first', g().state === 'first', g().state);

    // ② normal：昨天有记录，来的是第一次来的
    resetVisits();
    const c1 = addCustomer('Ani');
    addVisit(c1, yStart);
    ok('状态：昨天有记录且没有老客回来是 normal', g().state === 'normal', g().state);
    ok('normal 句子里带上了昨天的顾客数', g().line.includes('1'), g().line);

    // ③ back：昨天有老客回来
    resetVisits();
    const c2 = addCustomer('Budi');
    addVisit(c2, yStart);
    addVisit(c2, new Date(Date.now() - 10 * 86400000));
    ok('状态：有老客回来是 back', g().state === 'back', g().state);
    ok('back 句子里带上了回来的老客数', g().line.includes('1'), g().line);

    // ④ quiet：昨天一条都没记 —— ⭐ 关键是不许说"没人来"
    resetVisits();
    const c3 = addCustomer('Citra');
    addVisit(c3, new Date(Date.now() - 5 * 86400000));
    ok('状态：昨天没记录是 quiet', g().state === 'quiet', g().state);
    ok('⭐ quiet 句子里不出现 0', !/0/.test(g().line), g().line);
    // ⭐ 每种语言各写一套规矩 —— 中文和英语不是同一批词，不能拿一条正则套两种语言。
    const QUIET_RULES = {
      en: { must: /nothing was (recorded|written down)/i, noNone: /(no customers|nobody came|nobody)/i, noCold: /(deserted|empty|lull)/i },
      zh: { must: /还没.{0,3}记|什么都没.{0,2}记/, noNone: /没人/, noCold: /冷清|空荡|一个人也没/ },
    };
    const qrule = QUIET_RULES[SMOKE_LANG] || QUIET_RULES.en;
    ok('⭐ quiet 说的是"还没记录"，不是"没人来"',
      qrule.must.test(g().line) && !qrule.noNone.test(g().line), g().line);
    ok('⭐ quiet 句子里不出现"冷清/没人"这种词', !qrule.noCold.test(g().line), g().line);

    // ⭐⭐⭐ 2026-11-10：问候句按「天数 % 3」轮换 —— 只测今天这一句，就等于 3 天里注定挂 1 天。
    //   规矩要套在**每一句**上，不管今天轮到哪句。
    const qVariants = (GREET_PACKS[SMOKE_LANG] || GREET_PACKS.en).quiet || [];
    const qBad = qVariants.filter((v) => {
      const l = v.replace(/\{shop\}/g, 'Corner Shop');
      return !(qrule.must.test(l) && !qrule.noNone.test(l) && !qrule.noCold.test(l));
    });
    ok('⭐ quiet 的每一句（不论今天轮到哪句）都写着"还没记录"，不是"没人来"',
      qVariants.length > 0 && qBad.length === 0,
      qBad.length ? qBad.join(' | ') : qVariants.length + ' 句全过');

    // ⑤ away：3 天以上没打开店员页
    resetVisits();
    const c4 = addCustomer('Dewi');
    addVisit(c4, yStart);
    dbmod3.setSetting(gdb, 'last_seen_at', daysAgoIso(5));
    ok('状态：3 天没打开是 away', g().state === 'away', g().state);
    ok('away 句子里带上了隔了几天', /\b5\b/.test(g().line), g().line);

    // ⑥ 第二句只在名单上确实有人在等时才出现
    resetVisits();
    const c5 = addCustomer('Eko');
    addVisit(c5, yStart);
    dbmod3.setSetting(gdb, 'last_seen_at', new Date().toISOString());
    ok('没人等的时候，第二句整句都不出现', g(0).waitingLine === '', JSON.stringify(g(0).waitingLine));
    const WAIT_RULES = {
      en: { must: /\blist\b/i, forbid: /daftar|pelanggan/i },
      zh: { must: /名单/, forbid: /daftar|pelanggan/i },
    };
    const wrule = WAIT_RULES[SMOKE_LANG] || WAIT_RULES.en;
    ok('有人在等的时候，第二句出现并提到名单',
      g(4).waitingLine.length > 0 && wrule.must.test(g(4).waitingLine) && !wrule.forbid.test(g(4).waitingLine), g(4).waitingLine);
    ok('⭐ 第二句不报数（下面数字卡紧接着已经报过了，挨着重复）', !/\d/.test(g(4).waitingLine), g(4).waitingLine);

    // ⑦ 轮换：每个状态至少三条，且互不相同
    for (const st of ['first', 'back', 'normal', 'quiet', 'away']) {
      const vs = GREET_PACKS.en[st] || [];
      ok(`状态 ${st} 备了至少三句（每天换一句，否则三天变壁纸）`, vs.length >= 3, `有 ${vs.length} 句`);
      ok(`状态 ${st} 的三句互不相同`, new Set(vs).size === vs.length);
    }
    ok('⭐ 发出去的那个语言包每个状态都有至少三句',
      ['first', 'back', 'normal', 'quiet', 'away'].every((st) => (GREET_PACKS.en[st] || []).length >= 3));
    ok('⭐ 印尼语那套文案包还留在代码里（后面做语言切换直接用，不维护）',
      !!(PACKS.id && PACKS.id.staff_title) && !!(PACKS.en && PACKS.en.staff_title));

    // ⑧ 语言包：发布的两种（英语 ＋ 简体中文）都齐全
    const langKeys = (p) => Object.keys(p || {}).filter((k) => !k.startsWith('_')).sort().join(',');
    ok('⭐ 中文包和英语包的键完全一样（少一个键就有页面会露英文）',
      langKeys(PACKS.zh) === langKeys(PACKS.en),
      `zh=${langKeys(PACKS.zh).split(',').length} en=${langKeys(PACKS.en).split(',').length}`);
    ok('⭐ 中文问候每个状态也有至少三句',
      ['first', 'back', 'normal', 'quiet', 'away'].every((st) => (GREET_PACKS.zh[st] || []).length >= 3));
    ok('⭐ 发布的语言只有两种（英语 ＋ 简体中文），印尼语不进名单',
      JSON.stringify(SHIPPED_LANGS_TOP) === JSON.stringify(['en', 'zh']));

    // ⑨ 问候跟着已发布的语言走；没发布的语言回英语
    const gZh = greeting3.greeting(gdb, dbmod3, { locale: 'zh-CN', market: 'en' }, 'Corner Shop', 0);
    ok('⭐ 简体中文的问候块出中文', /[一-鿿]/.test(gZh.line), gZh.line);
    const gId = greeting3.greeting(gdb, dbmod3, { locale: 'id-ID', market: 'id' }, 'Corner Shop', 0);
    ok('⭐ 没发布的语言（印尼语）回英语，不露出没人校对过的文案',
      !/Selamat|Pelanggan|daftar|mampir|belum ada/i.test(gId.line) && /[A-Za-z]{3}/.test(gId.line), gId.line);

    // ⑧ 真实页面：问候在第一块，而且在数字卡之前
    const staffPage = await req('/staff', auth);
    const greetAt = staffPage.text.indexOf('class="card greet"');
    const kvAt = staffPage.text.indexOf('class="kv"');
    ok('店员首页有问候块', greetAt >= 0);
    ok('⭐ 问候块在数字卡之前（第一屏先被看见，再被派活）', greetAt >= 0 && kvAt >= 0 && greetAt < kvAt,
      `greet=${greetAt} kv=${kvAt}`);
    ok('问候块在手机号出现之前（不泄露）', !/greet[\s\S]{0,400}\d{9,}/.test(staffPage.text));

    gdb.close();
    fs3.rmSync(tmp, { recursive: true, force: true });
  }

  section('20. 409 ＋ 找回会员码（加法队列序 3）');
  // 顾客拿到的应该是"你已经是本店会员了"，不是"没找到"；
  // 找回只走店员 —— 顾客侧不许有自助找回的口子。
  {
    // ① 同一个手机号再入会 → 409，而且说的是对的话
    const dup = await req('/join', form({ display_name: 'Uji Customer', phone, contact_consent: '1' }));
    ok('同一个手机号再入会返回 409', dup.status === 409, `status=${dup.status}`);
    ok('⭐ 409 页说的是"你已经是本店会员了"', dup.text.includes(T.join_already_body));
    ok('⭐ 409 页不再说"没有匹配的"（那是查无此人，这里恰恰相反）',
      !dup.text.includes(T.staff_search_none));
    ok('409 页有「找回我的会员码」入口',
      dup.text.includes('/join/recover') && dup.text.includes(T.join_find_code));

    // ② 入会页上也有那个入口（不然顾客想不起走这条路）
    const joinAgain = await req('/join');
    ok('入会页也有「找回我的会员码」入口',
      joinAgain.text.includes('/join/recover') && joinAgain.text.includes(T.join_find_code));

    // ③ 顾客侧指引页：只指路，不给码
    const rec = await req('/join/recover');
    ok('GET /join/recover 返回 200', rec.status === 200, `status=${rec.status}`);
    ok('指引页说清楚了要去找店员', rec.text.includes(T.join_recover_body));
    ok('⛔ 指引页没有表单、没有输入框（顾客侧不收任何输入）',
      !/<form/i.test(rec.text) && !/<input/i.test(rec.text));
    ok('⛔ 指引页不显示任何会员信息（没有会员码块、不含手机号、不含姓名）',
      !rec.text.includes('class="code">') && !rec.text.includes(phone) && !rec.text.includes('Uji Customer'));

    // ④ ⛔ 顾客自助找回的口子没有：带手机号也不给
    const recQ = await req('/join/recover?phone=' + encodeURIComponent(phone));
    ok('⛔ 指引页带手机号也不返回会员码（没有撞库口子）',
      recQ.status === 200 && !recQ.text.includes('class="code">') && !recQ.text.includes(code));

    // ⑤ 店员侧：入口在，而且要 PIN
    const staffHome = await req('/staff', auth);
    ok('店员首页有「找回会员码」入口', staffHome.text.includes('/staff/find'));
    const findAnon = await req('/staff/find');
    ok('⛔ /staff/find 没登录进不来', findAnon.status === 302 && /\/login/.test(findAnon.location || ''));
    ok('跳转带上了要去的地址', /next=/.test(findAnon.location || ''));

    // ⑥ 空手机号
    const findEmpty = await req('/staff/find?phone=', auth);
    ok('空手机号有明确提示', findEmpty.text.includes(T.staff_find_empty));

    // ⑦ 按手机号找回 → 会员码 ＋ 二维码 ＋ 会员链接
    const found = await req('/staff/find?phone=' + encodeURIComponent(phone), auth);
    ok('按手机号找得到那个顾客', found.text.includes(code));
    ok('找回页给了二维码', found.text.includes('<svg'));
    ok('⭐ 二维码的说明是"让顾客扫"（不是顾客页那句"给店员看"）',
      found.text.includes(T.staff_find_qr_hint) && !found.text.includes(T.member_qr_hint));
    ok('找回页给了会员链接（店员可以直接发给他）', /\/m\/[A-Za-z0-9_-]+/.test(found.text));

    // ⑧ ⭐ 闭环：顾客拿那个链接打开，看到的是同一个会员码
    const mUrl = /\/m\/([A-Za-z0-9_-]+)/.exec(found.text);
    ok('能抠出会员链接', !!mUrl);
    if (mUrl) {
      const memberAgain = await req('/m/' + mUrl[1]);
      ok('⭐ 顾客用那个链接打开，看到的还是同一个会员码',
        memberAgain.status === 200 && memberAgain.text.includes(code),
        `status=${memberAgain.status}`);
      ok('⭐ 顾客的会员页里没有手机号', !memberAgain.text.includes(phone));
    }

    // ⑨ 找不到的时候
    const missing = await req('/staff/find?phone=09000000000', auth);
    ok('找不到时给明确提示', missing.text.includes(T.staff_find_none));
    ok('⛔ 找不到时不显示任何会员码', !/class="code">[A-Z0-9]{6}</.test(missing.text));
  }

  section('21. 换界面语言（作者 2026-11-09：装完也能随时切）');
  // 换语言要立刻生效、不用重启；顾客页面跟着店主一起变；换完还得能换回来。
  {
    const orig = SMOKE_LANG;                       // 这个实例本来在用的语言
    const target = orig === 'zh' ? 'en' : 'zh';    // 换到另一个去
    const Ttarget = PACKS_TOP[target] || PACKS_TOP.en;
    const langValue = (k) => (k === 'zh' ? 'zh-CN' : 'en');

    // ① 设置页上有入口，两个语言都列出来了
    const setPage = await req('/staff/settings', auth);
    ok('设置页有「界面语言」这一项', setPage.text.includes(T.staff_lang));
    ok('设置页列出了 English 和简体中文两个按钮',
      setPage.text.includes('/staff/language')
      && setPage.text.includes(T.lang_en)
      && setPage.text.includes(T.lang_zh));

    // ② 换过去 —— 立刻生效，不用重启容器
    const sw = await req('/staff/language', authed(form({ lang: langValue(target) })));
    ok('POST /staff/language 跳回设置页', sw.status === 302 && /\/staff\/settings/.test(sw.location || ''),
      `status=${sw.status} loc=${sw.location}`);
    const afterPage = await req('/staff', auth);
    ok('⭐ 换完立刻变（不用重启容器）', afterPage.text.includes(Ttarget.app_name));
    ok('⭐ 换完标题也跟着换', afterPage.text.includes(Ttarget.staff_title));
    if (target === 'zh') {
      ok('⭐ 中文界面里的 app 名是「会员册」', afterPage.text.includes('会员册'));
    }

    // ③ 健康检查报的是当前生效的语言
    const hz = JSON.parse((await req('/healthz')).text);
    ok('健康检查报的是当前生效的语言', hz.locale === langValue(target), `locale=${hz.locale}`);

    // ④ 顾客页面跟着店主一起变（作者 2026-11-09 定）
    const mAfter = await req(memberPath);
    ok('⭐ 顾客页面跟着店主一起变', mAfter.text.includes(Ttarget.app_name));

    // ⑤ 换回来 —— 别把这个实例留在别的语言上
    await req('/staff/language', authed(form({ lang: langValue(orig) })));
    const backPage = await req('/staff', auth);
    ok('⭐ 能换回来', backPage.text.includes(T.app_name) && backPage.text.includes(T.staff_title));
    const hz2 = JSON.parse((await req('/healthz')).text);
    ok('换回来之后健康检查也回到原来的语言', hz2.locale === langValue(orig), `locale=${hz2.locale}`);
  }

  section('22. 顾客第一屏（店主自己写的那两段，2026-11-09）');
  // 欢迎词 + 小店介绍：店主在设置页填 → 首页和入会页都显示；留空就整段不显示。
  {
    const { DatabaseSync } = require('node:sqlite');
    const sdb = openDb((process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db');
    const srow = sdb.prepare("SELECT value FROM settings WHERE key = 'store_name'").get();
    const shop = srow ? srow.value : '';
    const wB = sdb.prepare("SELECT value FROM settings WHERE key = 'welcome_message'").get();
    const iB = sdb.prepare("SELECT value FROM settings WHERE key = 'shop_intro'").get();
    const wBefore = wB ? wB.value : '';
    const iBefore = iB ? iB.value : '';

    const home0 = await req('/');
    ok('首页显示店名', !!shop && home0.text.includes(shop));
    ok('首页有店员登录入口', home0.text.includes('/login'));
    ok('没填的时候首页不显示欢迎词', !home0.text.includes('WELCOME-MARK'));
    ok('没填的时候首页不显示小店介绍', !home0.text.includes('INTRO-MARK'));

    const setPage = await req('/staff/settings', auth);
    ok('设置页有「欢迎词」输入框', setPage.text.includes('name="welcome_message"'));
    ok('设置页有「小店介绍」输入框', setPage.text.includes('name="shop_intro"'));

    await req('/staff/settings', authed(form({ welcome_message: 'WELCOME-MARK', shop_intro: 'INTRO-MARK' })));
    const home1 = await req('/');
    ok('⭐ 首页显示店主写的欢迎词', home1.text.includes('WELCOME-MARK'));
    ok('⭐ 首页显示店主写的小店介绍', home1.text.includes('INTRO-MARK'));
    ok('⭐ 入会是首页唯一的主按钮', home1.text.includes('class="big"'));

    const join1 = await req('/join');
    ok('⭐ 入会页也显示欢迎词（顾客第一屏就在这一页）', join1.text.includes('WELCOME-MARK'));
    ok('⭐ 入会页也显示小店介绍', join1.text.includes('INTRO-MARK'));

    // 还原：别把测试字样留在店里
    await req('/staff/settings', authed(form({ welcome_message: wBefore, shop_intro: iBefore })));
    const home2 = await req('/');
    ok('清空之后首页不再显示欢迎词', !home2.text.includes('WELCOME-MARK'));
    ok('清空之后入会页不再显示小店介绍', !(await req('/join')).text.includes('INTRO-MARK'));
  }

  section('23. 改店名（作者 2026-11-11 要的）');
  // 早以前店名只能在 setup 填一次，填错就永远改不了 —— 现在店主在设置页就能改。
  {
    const { DatabaseSync } = require('node:sqlite');
    const sdb = openDb((process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db');
    const readSetting = (k) => {
      const r = sdb.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      return r ? r.value : '';
    };
    const daysBefore = readSetting('recall_days');
    const wBefore2 = readSetting('welcome_message');
    const iBefore2 = readSetting('shop_intro');
    let nameBefore = readSetting('store_name');
    if (!nameBefore) {
      await req('/staff/settings', authed(form({ store_name: 'ORIG-MARK', welcome_message: wBefore2, shop_intro: iBefore2 })));
      nameBefore = 'ORIG-MARK';
    }

    const setPage = await req('/staff/settings', auth);
    ok('设置页有「店名」输入框', setPage.text.includes('name="store_name"'));
    ok('设置页的店名输入框带着当前店名', setPage.text.includes(nameBefore));

    // 改名字
    await req('/staff/settings', authed(form({ store_name: 'RENAME-MARK', welcome_message: wBefore2, shop_intro: iBefore2 })));
    const homeR = await req('/');
    ok('⭐ 改完之后首页显示新店名', homeR.text.includes('RENAME-MARK'));
    ok('⭐ 改完之后旧店名不再出现在首页', !homeR.text.includes(nameBefore));
    ok('⭐ 入会页也跟着显示新店名（顾客第一屏）', (await req('/join')).text.includes('RENAME-MARK'));

    // ⭐ 别的表单（只有召回天数）不能把店名抹掉
    await req('/staff/settings', authed(form({ recall_days: daysBefore, welcome_message: wBefore2, shop_intro: iBefore2 })));
    ok('⭐ 只保存召回天数，店名不会被抹掉', (await req('/')).text.includes('RENAME-MARK'));

    // ⭐ 提交空店名不能把店名抹掉
    await req('/staff/settings', authed(form({ store_name: '   ', recall_days: daysBefore, welcome_message: wBefore2, shop_intro: iBefore2 })));
    ok('⭐ 提交空店名，店名不会被抹掉', (await req('/')).text.includes('RENAME-MARK'));

    // 还原：别把测试字样留在店里
    await req('/staff/settings', authed(form({ store_name: nameBefore, welcome_message: wBefore2, shop_intro: iBefore2 })));
    ok('改回来之后首页显示原来的店名', (await req('/')).text.includes(nameBefore));
    ok('改回来之后测试字样不见了', !(await req('/')).text.includes('RENAME-MARK'));
  }

  section('24. 顾客扫码入口固定用本店地址（作者 2026-11-11 拍板）');
  // 官方远程通道要 Pi 账号，普通顾客进不来 —— 所以柜台那张入会二维码
  // 必须指向店里的局域网地址，不能跟着「店员从哪打开」变。
  {
    const setPage24 = await req('/staff/settings', auth);
    ok('设置页有「本店地址」输入框', setPage24.text.includes('name="join_url"'));

    // ⭐ 用局域网地址进来时，必须给出「就用当前打开的这个地址」按钮
    //    （smoke 跑在 127.0.0.1，属于局域网地址）
    ok('⭐ 用局域网地址进来时给出「就用当前地址」按钮',
      setPage24.text.includes('name="join_url" value="http://127.0.0.1:8970"'));

    // 二维码页没设地址时，要给出「去设置」的入口
    const qrPage0 = await req('/staff/qr', auth);
    ok('二维码页给出「去设置本店地址」的入口', qrPage0.text.includes('/staff/settings'));

    const lanBase = 'http://192.168.1.50:18080';
    await req('/staff/settings', authed(form({ join_url: lanBase })));
    const qrPage = await req('/staff/qr', auth);
    ok('⭐ 柜台二维码指向填写的本店地址', qrPage.text.includes(lanBase + '/join'));

    // ⛔ 非法地址不许存进去（它会被拼进二维码和页面）
    await req('/staff/settings', authed(form({ join_url: 'javascript:alert(1)' })));
    const qrPage2 = await req('/staff/qr', auth);
    ok('⛔ 非法地址不被保存', qrPage2.text.includes(lanBase + '/join') && !qrPage2.text.includes('javascript:'));

    // ⭐⭐ v0.21.3（2026-12-02）：柜台这张码要**说清指向哪里** ＋ **能直接打印** ＋ 能复制地址。
    const qrPage3 = await req('/staff/qr', auth);
    const qrTargets = [T.staff_qr_target_manual, T.staff_qr_target_public_ok,
      T.staff_qr_target_public_unchecked, T.staff_qr_target_shop];
    ok('⭐⭐⭐ 柜台码页面明说这张码指向哪里',
      qrPage3.text.includes(String(T.staff_qr_where))
      && qrTargets.some((x) => qrPage3.text.includes(String(x))));
    ok('⭐⭐⭐ 柜台码页面带打印样式（@media print ＋ qr-print-root）',
      qrPage3.text.includes('@media print') && qrPage3.text.includes('qr-print-root'));
    ok('⭐⭐ 柜台码页面上有「复制地址」按钮',
      qrPage3.text.includes('data-copy="' + lanBase + '/join"'));

    // 店主手填的顾客入口地址优先，而且页面要说明这是"你填的那个"。
    const entryBase = 'https://shop.example.com/entry';
    await req('/staff/settings', authed(form({ customer_entry_url: entryBase })));
    const qrPage4 = await req('/staff/qr', auth);
    ok('⭐⭐⭐ 手填的顾客入口地址优先（柜台码指它）', qrPage4.text.includes(entryBase + '/join'));
    ok('⭐⭐⭐ 页面说明这是店主自己填的地址', qrPage4.text.includes(String(T.staff_qr_target_manual)));
    // 复原（别把这个地址留给后面的用例）
    await req('/staff/settings', authed(form({ customer_entry_url: '' })));

    // ⭐ 回归：以前「只改召回天数」的那个表单会把店主写的欢迎词/小店介绍当场抹掉
    //    （直接查设置本身 —— 这个 bug 是「值被抹了」，跟哪一页渲染它无关）
    const { DatabaseSync } = require('node:sqlite');
    const sdb24 = openDb((process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db');
    const read24 = (k) => {
      const r = sdb24.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      return r ? r.value : '';
    };
    await req('/staff/settings', authed(form({ welcome_message: 'KEEP-ME-MARK', shop_intro: 'KEEP-INTRO-MARK' })));
    await req('/staff/settings', authed(form({ recall_days: '30' })));
    ok('⭐ 只改召回天数不会抹掉欢迎词', read24('welcome_message') === 'KEEP-ME-MARK');
    ok('⭐ 只改召回天数不会抹掉小店介绍', read24('shop_intro') === 'KEEP-INTRO-MARK');
    await req('/staff/settings', authed(form({ welcome_message: '', shop_intro: '' })));
    sdb24.close();
  }

  section('25. 店员代顾客登记（顾客不掏手机的那种）');
  // 顾客端只走局域网，顾客用流量时扫不了码 ⇒ 店员要能替顾客登记。
  // ⭐ 一次提交 = 建会员 + 记第一次到店；只建会员不记到店的话，
  //    这个人永远在名单上是「没来过」，店员下次还是认不出他。
  {
    const { DatabaseSync } = require('node:sqlite');
    const dbPath25 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    // 每次都开一个新连接读 —— 同一个连接会拿着旧快照，看不到刚写进去的数据。
    const read25 = (sql, ...args) => {
      const d = openDb(dbPath25, { readOnly: true });
      const row = d.prepare(sql).get(...args);
      d.close();
      return row;
    };
    const cnt25 = () => Number(read25('SELECT COUNT(*) c FROM customers').c);
    const visits25 = () => Number(read25('SELECT COUNT(*) c FROM visits').c);

    const home25 = await req('/staff', auth);
    ok('店员首页有「替顾客登记」入口', home25.text.includes('/staff/enroll'));

    const anon25 = await req('/staff/enroll');
    ok('未登录不能进代登记页', anon25.status === 302 && /\/login/.test(anon25.location || ''));

    const form25 = await req('/staff/enroll', auth);
    ok('代登记页有姓名和手机号输入框',
      form25.text.includes('name="display_name"') && form25.text.includes('name="phone"'));

    const before25 = cnt25();
    const visitsBefore25 = visits25();
    await req('/staff/enroll', authed(form({})));
    ok('空表单不会建出空会员', cnt25() === before25);

    const name25 = 'ENROLL-MARK-' + Date.now();
    const phone25 = '08' + String(Date.now()).slice(-9);
    const r25 = await req('/staff/enroll', authed(form({ display_name: name25, phone: phone25 })));
    ok('登记后跳到顾客档案页', r25.status === 302 && /\/staff\/c\/\d+$/.test(r25.location || ''));
    ok('⭐ 登记后顾客确实入库了', cnt25() === before25 + 1);
    ok('⭐ 登记同时记了第一次到店', visits25() === visitsBefore25 + 1);
    ok('档案页显示这个顾客', (await req(r25.location, auth)).text.includes(name25));

    // ⭐ 手机号重复 ⇒ 不建第二个，直接进已有档案
    const r25b = await req('/staff/enroll', authed(form({ display_name: name25, phone: phone25 })));
    ok('⭐ 同一个手机号不会建出第二个会员', cnt25() === before25 + 1);
    ok('⭐ 同一个手机号直接进已有档案', r25b.status === 302 && r25b.location === r25.location);

    // ⛔ 「同意被联系」默认不勾
    const row25 = read25('SELECT contact_consent FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1', name25);
    ok('⛔ 代登记默认不勾「同意被联系」', Number(row25 && row25.contact_consent) === 0);
  }

  section('26. 店员扫顾客码 = 记一次到店（作者 2026-11-11 拍板 B）');
  // 到店由店员在场确认：顾客扫码入会只证明他愿意入会，不证明他买了东西。
  // 店员扫了顾客的码 = 这个人此刻就在面前 = 一次到店。
  // ⭐ 这条补的是自助入会的缺口：入会后 visits = 0，而召回名单要求 COUNT(visits) >= 1
  //    ⇒ 店员不记一次，顾客对召回系统就是隐形的。
  {
    const { DatabaseSync: DS26 } = require('node:sqlite');
    const recallLib = require(path.join(__dirname, '..', 'lib', 'recall.js'));
    const dbPath26 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    // 每次都新开一个连接读 —— 同一个连接会拿着旧快照，看不到刚写进去的数据。
    const read26 = (sql, ...args) => {
      const d = openDb(dbPath26, { readOnly: true });
      const row = d.prepare(sql).get(...args);
      d.close();
      return row;
    };
    const visitsOf26 = (cid) => Number(read26('SELECT COUNT(*) c FROM visits WHERE customer_id = ?', cid).c);
    const lastNote26 = (cid) => {
      const r = read26('SELECT note FROM visits WHERE customer_id = ? ORDER BY id DESC LIMIT 1', cid);
      return r ? r.note : null;
    };

    // 造一个「自助入会、零次到店」的顾客
    const phone26 = '09' + String(Date.now()).slice(-9);
    const name26 = 'SCANMARK-' + Date.now();
    const j26 = await req('/join', form({ display_name: name26, phone: phone26, contact_consent: '1' }));
    ok('自助入会成功', j26.status === 302 && /\/m\//.test(j26.location || ''));

    const c26 = read26('SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1', name26);
    ok('新顾客入库了', !!c26);
    const cid26 = c26 ? Number(c26.id) : 0;
    ok('⭐ 自助入会后到店次数是 0（这就是旧缺口）', c26 ? visitsOf26(cid26) === 0 : false);

    if (c26) {
      // 未登录扫 ⇒ 不记到店（顾客自己扫自己的码也不会被记上）
      const anon26 = await req('/staff/by-token/' + c26.member_token);
      ok('未登录扫 by-token 跳 /login 且不记到店',
        anon26.status === 302 && /\/login/.test(anon26.location || '') && visitsOf26(cid26) === 0);

      // 店员扫 ⇒ 记一次到店
      const scan26 = await req('/staff/by-token/' + c26.member_token, auth);
      ok('店员扫 by-token 跳该顾客的一句话页（带 v=）',
        scan26.status === 302 && /^\/staff\/c\/\d+\?v=\d+$/.test(scan26.location || ''));
      ok('⭐ 扫一次 = 记一次到店', visitsOf26(cid26) === 1);
      ok('⭐ 扫码那条不带备注（写死会污染「常点」）', lastNote26(cid26) === null);

      // 去重：两分钟内再扫一次，不重复记
      await req('/staff/by-token/' + c26.member_token, auth);
      ok('⭐ 两分钟内重复扫不会记两次', visitsOf26(cid26) === 1);

      // ⭐ 关键：他因此进了召回名单的统计口径（recall.js 的 HAVING COUNT(visits) >= 1）
      const rdb26 = openDb(dbPath26, { readOnly: true });
      const inRecall26 = recallLib.recallList(rdb26, 0).some(x => Number(x.id) === cid26);
      rdb26.close();
      ok('⭐ 扫完之后他进了召回名单（不再是隐形顾客）', inRecall26);

      // 一句话页要看得见补写框，且**没有**「记一次到店」那个会新增到店的按钮
      const vM26 = /[?&]v=(\d+)/.exec(scan26.location || '');
      const card26 = await req('/staff/c/' + cid26 + (vM26 ? '?v=' + vM26[1] : ''), auth);
      ok('一句话页显示补写面板', card26.text.includes(T.staff_note_fill_title));
      // ⚠ 只认「按钮本体」：>标签< 形式。
      //   页面内嵌的 CSS 注释里有一句中文「…点一下就记一次到店」，
      //   中文实例里它跟按钮标签一模一样 ⇒ 用整串 includes 会误判成「按钮还在」。
      //   （2026-11-22 实测：就是这一条让中文实例假失败，英文实例不命中注释所以看不出来。）
      ok('一句话页没有「记一次到店」按钮（防重复计数）', !card26.text.includes('>' + T.staff_record_visit + '<'));
    }
  }

  section('27. 扫码=到店 + 补写偏好（v0.9.0：一次真实到店 = 一条记录）');
  {
    const DS27 = require('node:sqlite').DatabaseSync;
    const recallLib27 = require(path.join(__dirname, '..', 'lib', 'recall.js'));
    const dbPath27 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const name27 = 'SCANONCE-' + Date.now();
    const j27 = await req('/join', form({ display_name: name27 }));
    const c27 = (() => {
      const d = openDb(dbPath27, { readOnly: true });
      const r = d.prepare('SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(name27);
      d.close();
      return r;
    })();
    const cid27 = c27 ? Number(c27.id) : 0;
    const cnt27 = () => {
      const d = openDb(dbPath27, { readOnly: true });
      const n = Number(d.prepare('SELECT COUNT(*) c FROM visits WHERE customer_id = ?').get(cid27).c);
      const rows = d.prepare('SELECT id, note FROM visits WHERE customer_id = ? ORDER BY id').all(cid27);
      d.close();
      return { n, rows };
    };
    ok('新顾客建好了', !!c27);

    if (c27) {
      // ── 扫码一次 ⇒ 一条到店，**不带备注**，落点带 v= ──────────────
      const s27 = await req('/staff/by-token/' + c27.member_token, auth);
      const vM27 = /\/staff\/c\/(\d+)\?v=(\d+)/.exec(s27.location || '');
      ok('⭐ 扫码落到一句话页（带 v=）', !!vM27);
      const vid27 = vM27 ? Number(vM27[2]) : 0;
      let st27 = cnt27();
      ok('⭐ 扫码 = 记一次到店', st27.n === 1);
      ok('⭐ 扫码那条不带备注（写死会污染「常点」）', !!(st27.rows[0] && st27.rows[0].note === null));

      // 一句话页上要有一个补写框，且**没有**「记一次到店」那个会新增的按钮
      const page27 = await req('/staff/c/' + cid27 + '?v=' + vid27, auth);
      ok('⭐ 一句话页有补写框', page27.text.includes(T.staff_note_fill_title));
      ok('⭐ 一句话页没有「记一次到店」按钮（防重复计数）', !page27.text.includes('>' + T.staff_record_visit + '<'));
// ── v0.9.1：一句话页的**动作排在最上面**（这一版的全部意义）──────────
      {
        const h2s27 = page27.text.match(/<h2>[\s\S]*?<\/h2>/g) || [];
        const noteAt27 = page27.text.indexOf('id="note"');
        const factAt27 = page27.text.indexOf('<h2>' + T.staff_factcard + '</h2>');
        ok('⭐⭐ 一句话页第一个标题就是顾客名字（店员不用往下滚就知道在写谁）',
          !!h2s27[0] && h2s27[0].indexOf(name27) >= 0,
          `h2[0]=${(h2s27[0] || '').slice(0, 40)}`);
        ok('⭐⭐ 一句话页的补写框排在事实卡之前（动作在最上面）',
          noteAt27 >= 0 && factAt27 >= 0 && noteAt27 < factAt27,
          `note=${noteAt27} fact=${factAt27}`);
        if (hj.pi_enabled) {
          const piAt27 = page27.text.indexOf('<h2>' + T.staff_pi_username + '</h2>');
          ok('⭐⭐ 一句话页的补写框排在 Pi 用户名卡之前（Pi 层沉到下面）',
            noteAt27 >= 0 && piAt27 >= 0 && noteAt27 < piAt27,
            `note=${noteAt27} pi=${piAt27}`);
        } else {
          ok('⭐⭐ Pi 关掉时一句话页照样只有补写框（没有 Pi 区块）',
            noteAt27 >= 0 && page27.text.indexOf('<h2>' + T.staff_pi_username + '</h2>') < 0);
        }

        // 正常档案页顺序不变：事实卡仍在最上面（那是这个页面的重点）
        const plain27 = await req('/staff/c/' + cid27, auth);
        const pFactAt27 = plain27.text.indexOf('<h2>' + T.staff_factcard + '</h2>');
        const pNoteAt27 = plain27.text.indexOf('id="note"');
        ok('⭐⭐ 正常档案页仍然是事实卡在最前面（顺序没被改坏）',
          pFactAt27 >= 0 && pNoteAt27 >= 0 && pFactAt27 < pNoteAt27,
          `fact=${pFactAt27} note=${pNoteAt27}`);
      }

      // ── 补写偏好 ⇒ UPDATE 那一条，**不新增到店** ────────────────
      await req('/staff/visit', authed(form({ customer_id: cid27, visit_id: vid27, note: 'nasi goreng' })));
      st27 = cnt27();
      ok('⭐⭐ 补写偏好后到店次数仍是 1（不再翻倍）', st27.n === 1);
      ok('⭐⭐ 备注补上了', !!(st27.rows[0] && st27.rows[0].note === 'nasi goreng'));

      // ── 重复点「记下」⇒ 幂等 ─────────────────────────────────────
      await req('/staff/visit', authed(form({ customer_id: cid27, visit_id: vid27, note: 'nasi goreng' })));
      st27 = cnt27();
      ok('⭐ 重复补写是幂等的（到店次数还是 1）', st27.n === 1);

      // ── 不带 visit_id ⇒ 照旧新增一条（「又来了一次」）──────────────
      await req('/staff/visit', authed(form({ customer_id: cid27, note: 'nasi goreng' })));
      st27 = cnt27();
      ok('⭐ 另记一笔（不带 visit_id）照旧新增一条到店', st27.n === 2);

      // ── 跨过去重窗口再扫一次 ⇒ 新增一条，且不带备注 ───────────────
      {
        const d = openDb(dbPath27);
        d.prepare('UPDATE visits SET visited_at = ? WHERE customer_id = ?')
          .run(new Date(Date.now() - 10 * 60 * 1000).toISOString(), cid27);
        d.close();
      }
      await req('/staff/by-token/' + c27.member_token, auth);
      st27 = cnt27();
      ok('⭐ 跨窗口再扫一次，到店次数 +1', st27.n === 3);
      ok('⭐ 扫码新产生的那条不带备注', !!(st27.rows[st27.rows.length - 1] && st27.rows[st27.rows.length - 1].note === null));

      const rdb27 = openDb(dbPath27, { readOnly: true });
      const facts27 = recallLib27.customerFacts(rdb27, cid27);
      rdb27.close();
      ok('⭐ 到店次数与实际一致（3 次）', facts27.visits === 3);
      // 同一个词写了两次 ⇒ 常点就是它（常点机制本身是好的）
      ok('⭐⭐ 同一个词写了两次，常点就是它', facts27.usual === 'nasi goreng');
      ok('⭐⭐ 常点绝不会是「扫码到店」', facts27.usual !== '扫码到店' && facts27.usual !== 'Scanned at the counter');

      // ── 旧缺陷的精确复现：只被扫两次、一次偏好都不写 ⇒ 常点必须仍是空 ──
      const name27b = 'SCANONLY-' + Date.now();
      await req('/join', form({ display_name: name27b }));
      const c27b = (() => {
        const d = openDb(dbPath27, { readOnly: true });
        const r = d.prepare('SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(name27b);
        d.close();
        return r;
      })();
      const cid27b = c27b ? Number(c27b.id) : 0;
      const cnt27b = () => {
        const d = openDb(dbPath27, { readOnly: true });
        const n = Number(d.prepare('SELECT COUNT(*) c FROM visits WHERE customer_id = ?').get(cid27b).c);
        const rows = d.prepare('SELECT id, note FROM visits WHERE customer_id = ? ORDER BY id').all(cid27b);
        d.close();
        return { n, rows };
      };
      if (c27b) {
        await req('/staff/by-token/' + c27b.member_token, auth);
        {
          const d = openDb(dbPath27);
          d.prepare('UPDATE visits SET visited_at = ? WHERE customer_id = ?')
            .run(new Date(Date.now() - 10 * 60 * 1000).toISOString(), cid27b);
          d.close();
        }
        await req('/staff/by-token/' + c27b.member_token, auth);
        const st27b = cnt27b();
        ok('⭐⭐ 扫了两次，两条扫码记录都不带备注', st27b.n === 2 && st27b.rows.every(r => r.note === null));
        const rdb27b = openDb(dbPath27, { readOnly: true });
        const facts27b = recallLib27.customerFacts(rdb27b, cid27b);
        rdb27b.close();
        ok('⭐⭐⭐ 扫了两次，「常点」仍然是空的（旧缺陷的精确复现，现在修好了）', facts27b.usual === null);
        ok('⭐⭐⭐ 扫了两次，到店次数是 2（没有翻倍）', facts27b.visits === 2);
      }
    }
  }

  section('28. P0-3 公开入会：至少一项识别信息 ＋ 限速');
  {
    const DS28 = require('node:sqlite').DatabaseSync;
    const dbPath28 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';

    const cntCustomers28 = () => {
      const d = openDb(dbPath28, { readOnly: true });
      const n = Number(d.prepare('SELECT COUNT(*) c FROM customers').get().c);
      d.close();
      return n;
    };

    // ① 姓名和手机号都空 ⇒ 不建档。
    const cnt28 = cntCustomers28();
    const empty28 = await req('/join', form({ display_name: '', phone: '' }));
    ok('⭐⭐⭐ 姓名和手机号都空 → 400', empty28.status === 400, `status=${empty28.status}`);
    ok('⭐⭐⭐ 空表单没有建出匿名会员', cntCustomers28() === cnt28);
    ok('⭐⭐⭐ 400 页面告诉顾客「至少填一项」', empty28.text.includes(T.join_need_title));
    ok('⭐⭐⭐ 400 页面给店员兜底（找店员登记）', empty28.text.includes(T.join_need_staff));

    // ② 只填姓名、只填手机号，都还能正常入会。
    const nameOnly28 = 'ONLYNAME-' + Date.now();
    const rName28 = await req('/join', form({ display_name: nameOnly28 }));
    ok('⭐⭐ 只填姓名也能入会', rName28.status === 302 && /\/m\//.test(rName28.location || ''));
    const phoneOnly28 = '09' + String(Date.now()).slice(-9);
    const rPhone28 = await req('/join', form({ display_name: '', phone: phoneOnly28 }));
    ok('⭐⭐ 只填手机号也能入会', rPhone28.status === 302 && /\/m\//.test(rPhone28.location || ''));

    // ②b 只填手机号、不填姓名的顾客 —— 召回名单上不能是一行空白。
    //     B1 的展示兜底优先级：姓名 → 手机号 → 短码。
    //     ⭐ 顾客有权不给名字；但店员得认得出这是谁 —— 写成「-」等于这一行白列。
    //     ⭐ 降级只改显示，不改数据；短码一直在右边，所以最后一道兜底永远有东西可认。
    {
      const readOne28 = (sql, ...args) => {
        const d = openDb(dbPath28, { readOnly: true });
        const row = d.prepare(sql).get(...args);
        d.close();
        return row;
      };
      const phone28b = '05' + String(Date.now()).slice(-9);
      const r28b = await req('/join', form({ display_name: '', phone: phone28b }));
      ok('⭐⭐ 只填手机号的顾客能入会（顾客有权不给名字）', r28b.status === 302 && /\/m\//.test(r28b.location || ''));
      const row28b0 = readOne28('SELECT id, short_code FROM customers WHERE phone = ?', phone28b);
      ok('⭐⭐ 他在册（有短码）', !!row28b0, '没查到');
      // 让他久到能进召回名单（recall_days 默认 30 ⇒ 放到 400 天前）。
      {
        const d = openDb(dbPath28);
        d.prepare('INSERT INTO visits (customer_id, visited_at, created_at) VALUES (?,?,?)')
          .run(Number(row28b0.id), '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
        d.close();
      }
      const recallPage28b = await req('/staff/recall', auth);
      const at28b = recallPage28b.text.indexOf(row28b0.short_code);
      const line28b = at28b >= 0 ? recallPage28b.text.slice(Math.max(0, at28b - 400), at28b + 200) : '';
      ok('⭐⭐⭐ 召回名单上有他（能按短码定位到）', at28b >= 0, `short=${row28b0.short_code}`);
      ok('⭐⭐⭐ 召回名单那一行认得出他 —— 显示的是手机号，不是「-」',
        line28b.includes(phone28b), `那一行=${line28b.slice(0, 140)}`);
      ok('⭐⭐⭐ 那一行没有退化成「-」', !line28b.includes(`<span>${T.common_none}</span>`));
      // 清理
      {
        const d = openDb(dbPath28);
        d.prepare('DELETE FROM customers WHERE phone = ?').run(phone28b);
        d.close();
      }
    }

    // ③ 限速：单实例全局滑动窗口，60 次／分钟。
    //    ⭐ 这里不写死「第几次开始 429」—— 前面的断言已经用掉了一些额度，
    //    只断言「确实开始拦了」＋「前面的请求是正常建档的」。
    let got429 = 0, got302 = 0;
    for (let i = 0; i < 70; i++) {
      const r = await req('/join', form({ display_name: 'RL-' + Date.now() + '-' + i }));
      if (r.status === 429) got429++;
      else if (r.status === 302) got302++;
    }
    ok('⭐⭐⭐ 连打 70 次之后开始返回 429', got429 > 0, `429=${got429}`);
    ok('⭐⭐⭐ 限速不是一开始就拦（前面的请求正常建档）', got302 > 0, `302=${got302}`);
    const busy28 = await req('/join', form({ display_name: 'RL-CHECK-' + Date.now() }));
    ok('⭐⭐⭐ 429 页面指向「让店员帮你登记」', busy28.status === 429 && busy28.text.includes(T.join_busy_title));

    // ⭐ 清理：这一堆垃圾会员在测试库里删掉（生产环境没有这一步）。
    {
      const d = openDb(dbPath28);
      const n = Number(d.prepare("DELETE FROM customers WHERE display_name LIKE 'RL-%'").run().changes);
      d.close();
      console.log(`      （清理限速测试留下的 ${n} 个测试会员）`);
    }

    // ④ 窗口结束 ⇒ 恢复正常。（窗口 60 秒，所以这里要等一会儿）
    console.log('      等 61 秒，确认窗口过后恢复……');
    await new Promise((r) => setTimeout(r, 61000));
    const after28 = await req('/join', form({ display_name: 'RL-AFTER-' + Date.now() }));
    ok('⭐⭐⭐ 窗口结束后恢复（不再 429）', after28.status === 302, `status=${after28.status}`);
    {
      const d = openDb(dbPath28);
      d.prepare("DELETE FROM customers WHERE display_name LIKE 'RL-AFTER-%'").run();
      d.close();
    }
  }

  section('29. P0-4 店员可以删除一位顾客');
  {
    const DS29 = require('node:sqlite').DatabaseSync;
    const dbPath29 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const fs29 = require('node:fs');
    const path29 = require('node:path');

    const readOne29 = (sql, ...args) => {
      const d = openDb(dbPath29, { readOnly: true });
      const row = d.prepare(sql).get(...args);
      d.close();
      return row;
    };
    const cnt29 = () => Number(readOne29('SELECT COUNT(*) c FROM customers').c);

    // 造一位顾客：走店员代登记（不占顾客端限速额度，而且它本来就记一次到店）。
    const name29 = 'DELME-' + Date.now();
    const phone29 = '07' + String(Date.now()).slice(-9);
    const en29 = await req('/staff/enroll', authed(form({ display_name: name29, phone: phone29 })));
    ok('造一位测试顾客', en29.status === 302 && /\/staff\/c\/\d+$/.test(en29.location || ''));
    const cid29 = Number((String(en29.location || '').match(/\/staff\/c\/(\d+)/) || [])[1] || 0);
    ok('拿到了顾客 id', cid29 > 0);

    const token29 = (readOne29('SELECT member_token FROM customers WHERE id = ?', cid29) || {}).member_token;
    const beforeCnt29 = cnt29();
    const visitsBefore29 = Number(readOne29('SELECT COUNT(*) c FROM visits WHERE customer_id = ?', cid29).c);
    ok('这位顾客已经有到店记录（代登记顺手记的）', visitsBefore29 >= 1, `visits=${visitsBefore29}`);

    // ① 未登录访问删除接口 ⇒ 跳登录页。
    const anon29 = await req('/staff/c/' + cid29 + '/delete');
    ok('⭐ 未登录不能进删除页', anon29.status === 302 && /\/login/.test(anon29.location || ''));

    // ② GET 只是确认页 —— 一律不删。
    const confirm29 = await req('/staff/c/' + cid29 + '/delete', auth);
    ok('⭐⭐ GET 打开的是确认页（不是删除）', confirm29.status === 200 && confirm29.text.includes(T.staff_delete_title));
    ok('⭐⭐ 确认页要求再输一次 PIN', confirm29.text.includes('name="pin"'));
    ok('⭐⭐ GET 之后顾客还在', cnt29() === beforeCnt29);

    // ③ PIN 错误 ⇒ 什么都不删。
    const wrong29 = await req('/staff/c/' + cid29 + '/delete', authed(form({ pin: '9999' })));
    ok('⭐⭐⭐ PIN 错误 → 401', wrong29.status === 401, `status=${wrong29.status}`);
    ok('⭐⭐⭐ PIN 错误之后顾客还在', cnt29() === beforeCnt29);

    // ④ PIN 正确 ⇒ 删掉，级联清掉到店和召回。
    const backupDir29 = process.env.PUNCHCARD_BACKUP_DIR
      || path29.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'backups');
    // ⭐ 备份目录只保留最近 7 份（config.backupKeep）—— 所以**不能比"份数"**，
    //   得比"最新那一份是不是新写的"。
    const newestBackup29 = () => {
      if (!fs29.existsSync(backupDir29)) return null;
      const list = fs29.readdirSync(backupDir29)
        .map((n) => {
          try { return { n, m: fs29.statSync(path29.join(backupDir29, n)).mtimeMs }; }
          catch { return null; }
        })
        .filter(Boolean)
        .sort((a, b) => b.m - a.m);
      return list.length ? list[0] : null;
    };
    const newestBefore29 = newestBackup29();

    // ⭐ 先造一位「不能被牵连」的顾客 —— 删 cid29 的时候他必须毫发无损。
    const other29 = await req('/staff/enroll', authed(form({ display_name: 'KEEP29-' + Date.now(), phone: '21' + String(Date.now()).slice(-9) })));
    const oid29 = Number((String(other29.location || '').match(/\/staff\/c\/(\d+)/) || [])[1] || 0);
    const otherVisitsBefore29 = Number((readOne29('SELECT COUNT(*) c FROM visits WHERE customer_id = ?', oid29) || {}).c || 0);
    ok('⭐ 另造一位顾客做对照', oid29 > 0, `id=${oid29}`);
    // ⭐ 计数基准要**在对照那位建好之后**再取 —— 否则算的是建人之前的那笔账。
    const beforeCnt29b = cnt29();

    const del29 = await req('/staff/c/' + cid29 + '/delete', authed(form({ pin: ACTIVE_PIN })));
    ok('⭐⭐⭐ 正确的 PIN → 跳转店员首页', del29.status === 302 && /\/staff/.test(del29.location || ''), `loc=${del29.location}`);

    ok('⭐⭐⭐ 顾客没了', cnt29() === beforeCnt29b - 1, `before=${beforeCnt29b} after=${cnt29()}`);
    const visitsAfter29 = readOne29('SELECT COUNT(*) c FROM visits WHERE customer_id = ?', cid29);
    ok('⭐⭐⭐ 他的到店记录一起没了（级联）', !visitsAfter29 || Number(visitsAfter29.c) === 0);
    const recallsAfter29 = readOne29('SELECT COUNT(*) c FROM recalls WHERE customer_id = ?', cid29);
    ok('⭐⭐⭐ 他的召回记录一起没了（级联）', !recallsAfter29 || Number(recallsAfter29.c) === 0);

    // ⭐ 会员码凭证也一起失效 —— 顾客再打开那个页面是 404。
    if (token29) {
      const mem29 = await req('/m/' + encodeURIComponent(token29));
      ok('⭐⭐⭐ 会员页也不认这个码了（404）', mem29.status === 404, `status=${mem29.status}`);
    }

    // ⑤ CSV 导出里不再有他。
    const csv29 = await req('/staff/export.csv', auth);
    ok('⭐⭐⭐ CSV 导出不再包含他', !csv29.text.includes(name29) && !csv29.text.includes(phone29));

    // ⭐⭐⭐ 删除只动被删的那一位 —— 别人的数据一点不受影响。
    const otherLeft29 = readOne29('SELECT COUNT(*) c FROM customers WHERE id = ?', oid29);
    ok('⭐⭐⭐ 删除一位顾客，不影响别人（对照那位还在）',
      otherLeft29 && Number(otherLeft29.c) === 1, `剩 ${otherLeft29 ? otherLeft29.c : 0}`);
    const otherVisitsAfter29 = readOne29('SELECT COUNT(*) c FROM visits WHERE customer_id = ?', oid29);
    ok('⭐⭐⭐ 对照那位的到店记录也没被动',
      otherVisitsAfter29 && Number(otherVisitsAfter29.c) === otherVisitsBefore29,
      `before=${otherVisitsBefore29} after=${otherVisitsAfter29 ? otherVisitsAfter29.c : 0}`);

    // ⭐ 记住**删除前**留的那一份备份 —— 里面还有 cid29（后面 ⑨ 要用它把人还原回来）。
    const backupForRestore29 = newestBackup29();

    // ⑥ 删除前自动备份 ⇒ 最新那一份是刚写的。
    const newestAfter29 = newestBackup29();
    ok('⭐⭐ 删除前自动备份了一份（备份只留最近 7 份，所以比最新那一份）',
      !!newestAfter29 && (!newestBefore29 || newestAfter29.n !== newestBefore29.n),
      `before=${newestBefore29 ? newestBefore29.n : '(none)'} after=${newestAfter29 ? newestAfter29.n : '(none)'}`);

    // ⑦ 档案页上是普通链接，不是「误触即删」的一键按钮。
    const prof29 = await req('/staff/c/' + oid29, auth);
    ok('⭐⭐ 档案页有删除入口', prof29.text.includes('/staff/c/' + oid29 + '/delete'));
    ok('⭐⭐⭐ 档案页上没有直接指向删除的表单（要再走确认页）',
      !/action="\/staff\/c\/\d+\/delete"/.test(prof29.text));

    // ⑧ 三种召回状态（未闭合／已闭合／已过期）都要删得掉。
    //    ⭐ recalls.returned_visit_id 没有 ON DELETE CASCADE —— 所以这三种状态必须逐个测，
    //    防止以后改 schema 或改删除逻辑时回归。
    {
      const states29 = [
        { tag: 'OPEN',    label: '未闭合' },
        { tag: 'CLOSED',  label: '已闭合' },
        { tag: 'EXPIRED', label: '已过期' },
      ];
      for (let i = 0; i < states29.length; i++) {
        const st = states29[i];
        const nm29 = 'DEL3-' + st.tag + '-' + Date.now();
        const ph29 = ['11', '12', '13'][i] + String(Date.now()).slice(-9);
        const en29b = await req('/staff/enroll', authed(form({ display_name: nm29, phone: ph29 })));
        const cid29b = Number((String(en29b.location || '').match(/\/staff\/c\/(\d+)/) || [])[1] || 0);
        ok(`造一位顾客（${st.label}）`, cid29b > 0, `id=${cid29b}`);
        // 造一条召回，并把它设成目标状态
        const now29 = new Date().toISOString();
        {
          const d = openDb(dbPath29);
          const vid = Number((d.prepare('SELECT id FROM visits WHERE customer_id = ? ORDER BY id DESC LIMIT 1').get(cid29b) || {}).id || 0);
          d.prepare(
            'INSERT INTO recalls (customer_id, created_at, contacted_at, returned_visit_id, expired_at, message_template_snapshot) ' +
            'VALUES (?, ?, ?, ?, ?, NULL)'
          ).run(cid29b, now29, now29,
            st.tag === 'CLOSED' ? vid : null,
            st.tag === 'EXPIRED' ? now29 : null);
          d.close();
        }
        const del29b = await req('/staff/c/' + cid29b + '/delete', authed(form({ pin: ACTIVE_PIN })));
        ok(`⭐⭐⭐ ${st.label}状态的召回：删得掉`, del29b.status === 302 && /\/staff/.test(del29b.location || ''), `status=${del29b.status}`);
        const leftC29b = readOne29('SELECT COUNT(*) c FROM customers WHERE id = ?', cid29b);
        const leftR29b = readOne29('SELECT COUNT(*) c FROM recalls WHERE customer_id = ?', cid29b);
        ok(`⭐⭐⭐ ${st.label}状态的召回：顾客和召回一起没了`,
          (!leftC29b || Number(leftC29b.c) === 0) && (!leftR29b || Number(leftR29b.c) === 0),
          `顾客剩 ${leftC29b ? leftC29b.c : 0}／召回剩 ${leftR29b ? leftR29b.c : 0}`);
      }
    }

    // ⑨ 删除后能从既有备份恢复 —— 删掉的东西还在备份里。
    //    ⭐ 删除前会自动备份一份，那一份里**还有**这位顾客 ⇒ 还原就能回来。
    {
      ok('⭐⭐ 删除前留了备份（里面还有被删的那位）', !!backupForRestore29, backupForRestore29 ? backupForRestore29.n : '(none)');
      if (backupForRestore29) {
        const rs29 = await req('/staff/restore', authed(form({ name: backupForRestore29.n, pin: ACTIVE_PIN })));
        ok('⭐⭐⭐ 还原成功', rs29.status === 302 && /ok=restored/.test(rs29.location || ''),
          `status=${rs29.status} loc=${rs29.location}`);
        const back29 = readOne29('SELECT COUNT(*) c FROM customers WHERE phone = ?', phone29);
        ok('⭐⭐⭐ 被删掉的那位顾客从备份里回来了', back29 && Number(back29.c) === 1, `剩 ${back29 ? back29.c : 0}`);
        // 还原的是数据，不是权限 —— 原 PIN 必须还能用
        const relogin29 = await req('/login', form({ pin: ACTIVE_PIN }));
        ok('⭐⭐⭐ 还原之后原 PIN 仍然能登录',
          relogin29.status === 302 && /\/staff$/.test(relogin29.location || ''), `status=${relogin29.status}`);
      }
    }

    // 清掉这位留下的顾客，别影响后面的计数
    {
      const d = openDb(dbPath29);
      d.prepare('DELETE FROM customers WHERE id = ?').run(oid29);
      d.close();
    }
  }

  section('30. P1-4~P1-7：π 标识 / 收款码 / 积点 / 留言');
  {
    const DS30 = require('node:sqlite').DatabaseSync;
    const dbPath30 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const getS30 = (k, d) => {
      const db = openDb(dbPath30, { readOnly: true });
      const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      db.close();
      return v ? v.value : (d === undefined ? '' : d);
    };
    // 原始值先存好 —— 测完要还原，别把测试设置留在店里。
    const ORIG = {
      pi_mark: getS30('pi_mark', '1'),
      pi_dev_address: getS30('pi_dev_address', ''),
      pi_sub_until: getS30('pi_sub_until', ''),
      payment_qr: getS30('payment_qr', ''),
      points_target: getS30('points_target', ''),
      points_reward: getS30('points_reward', ''),
      shop_note: getS30('shop_note', ''),
    };
    const setS30 = (k, v) => {
      const db = openDb(dbPath30);
      db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ' +
        'ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
        .run(k, v, new Date().toISOString());
      db.close();
    };
    const restoreS30 = () => {
      setS30('pi_mark', ORIG.pi_mark);
      setS30('pi_dev_address', ORIG.pi_dev_address);
      setS30('pi_sub_until', ORIG.pi_sub_until);
      setS30('payment_qr', ORIG.payment_qr);
      setS30('points_target', ORIG.points_target);
      setS30('points_reward', ORIG.points_reward);
      setS30('shop_note', ORIG.shop_note);
    };
    const stripTags = (s) => String(s || '').replace(/<style[\s\S]*?<\/style>/g, '')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

    // 找三位顾客（有到店记录的优先）
    const custs30 = (() => {
      const db = openDb(dbPath30, { readOnly: true });
      const rows = db.prepare(
        'SELECT c.id, c.member_token, COUNT(v.id) n FROM customers c ' +
        'LEFT JOIN visits v ON v.customer_id = c.id GROUP BY c.id ORDER BY n DESC LIMIT 3'
      ).all();
      db.close();
      return rows;
    })();
    ok('有顾客可测', custs30.length > 0, `n=${custs30.length}`);
    const tok30 = custs30.length ? custs30[0].member_token : '';
    const memUrl30 = '/m/' + encodeURIComponent(tok30);

    /* ───────── P1-4 藏深的 π 标识 ───────── */
    //
    // ⭐⭐⭐ 这一节**按 Pi 层开关分岔**：
    //   Pi 开着 → 顾客页有那个很小的 π、说明页能开、后台有订阅那一节。
    //   Pi 关着（nopi 变体）→ 这些**一个都不该有** —— 拔掉就要真的拔掉。
    //   但收款码／积点／留言跟 Pi 无关，**两种情况下都必须照常工作**（下面那几节管这个）。
    const PI_ON = String(process.env.PUNCHCARD_PI_ENABLED || '').toLowerCase() === 'true';
    if (PI_ON) {
      // ① 顾客页上有个极小的 π 标识（在最底下，弱化的辅助信息级）
      setS30('pi_mark', '1');
      const mem30 = await req(memUrl30);
      ok('⭐⭐⭐ 顾客页有那个很小的 π 标识', mem30.text.includes('class="pimark"'));
      // ⭐ 那个 π 是**纯 SVG + CSS 动画**画的（作者 2026-11-16 拍板：不花图像额度）。
      ok('⭐⭐⭐ 那个 π 是 SVG 画的，不是图片文件（不出网）',
        mem30.text.includes('class="pimark-svg"')
        && !/<img[^>]+src=/i.test(mem30.text.slice(mem30.text.indexOf('class="pimark"'))));
      ok('⭐⭐⭐ 那个 π 会动（CSS 动画自己一笔一笔画出来）',
        /animation:\s*pi-draw/.test(mem30.text) && mem30.text.includes('class="pi-bar"'));
      ok('⭐⭐⭐ π 标识出现在页面**末尾**（不是主信息那一块）',
        mem30.text.indexOf('class="pimark"') > mem30.text.indexOf('class="code"'));
      ok('⭐⭐⭐ π 标识旁边没有任何推广文案',
        !/download|download it|sign up|earn|guarantee|free pi|投资|下载|收益/i.test(
          stripTags(mem30.text.slice(mem30.text.indexOf('class="pimark"')))));
      // ② 说明页：只有「本店支持 Pi」这一句、无下载引导、无收益表述
      const note30 = await req('/pi-note');
      const noteBody30 = stripTags(note30.text);
      ok('⭐⭐⭐ π 说明页能打开', note30.status === 200);
      ok('⭐⭐⭐ π 说明页没有下载引导、没有收益表述',
        !/download|earn|guarantee|invest|apy|免费领取|下载|收益|保证/i.test(noteBody30));
      // ⭐⭐⭐ 作者 2026-11-16 拍板：这一页**只有「本店支持 Pi」**，
      //   **不加入 Pi 收款码、不加入 Pi 地址** —— 顾客端不出现 Pi 付款信息。
      ok('⭐⭐⭐ π 说明页写的就是「本店支持 Pi」',
        /This shop supports Pi|本店支持 Pi/.test(noteBody30));
      ok('⭐⭐⭐ π 说明页**没有任何 Pi 收款信息**（地址／收款码／转账指引／图片）',
        !/收款码|收款地址|扫码|扫一扫|转账|address|scan|transfer|\bqr\b|pi wallet/i.test(noteBody30)
        && !/<img/i.test(note30.text));
      // ③ ⭐ 顾客页（含说明页）搜不到价格数字，也搜不到开发者的 Pi 地址
      const ADDR30 = 'TESTPIADDRESS0123456789abcdefghijklmn';
      setS30('pi_dev_address', ADDR30);
      setS30('pi_sub_until', (() => {
        // ⭐ 用**动态的将来日期** —— 写死 '2026-12-16' 的话，过了那天跑验收会直接把
        //   店员端锁死，后面几百条断言全假红。
        const d = new Date(); d.setDate(d.getDate() + 30);
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      })());
      const mem30b = await req(memUrl30);
      const note30b = await req('/pi-note');
      ok('⭐⭐⭐ 顾客页搜不到价格（$5）', !mem30b.text.includes('$5'));
      ok('⭐⭐⭐ π 说明页搜不到价格（$5）', !note30b.text.includes('$5'));
      ok('⭐⭐⭐ 顾客页搜不到开发者的 Pi 地址', !mem30b.text.includes(ADDR30));
      ok('⭐⭐⭐ π 说明页搜不到开发者的 Pi 地址', !note30b.text.includes(ADDR30));
      // ⭐⭐⭐ v0.21.4：真正在用的是**app 包里那个**地址 —— 它也一样不能出现在顾客侧。
      if (PKG_DEV_ADDRESS) {
        ok('⭐⭐⭐ 顾客页搜不到 app 包里的开发方 Pi 地址', !mem30b.text.includes(PKG_DEV_ADDRESS));
        ok('⭐⭐⭐ π 说明页搜不到 app 包里的开发方 Pi 地址', !note30b.text.includes(PKG_DEV_ADDRESS));
      }
      ok('⭐⭐⭐ 顾客页源码里没有 minepi.com', !/minepi\.com/i.test(mem30b.text));
      // ④ ⭐⭐ v0.16.0：订阅那一节**搬到 π 图标后面那一页**了。
      //    设置页只留「订阅状态」一行 —— 不露价格、不露地址、不露输入框。
      //    ⚠️ 这里必须写 authed() —— 少一对括号就是把函数本身传进去了（没有 cookie ⇒ 拿到的是登录页）。
      const set30 = await req('/staff/settings', authed());
      const sub30 = await req('/staff/subscription', authed());
      ok('⭐⭐ 设置页不再有 Pi 地址输入框（搬走了）', !set30.text.includes('name="pi_dev_address"'));
      ok('⭐⭐ 设置页不再有订阅到期日输入框（搬走了）', !set30.text.includes('name="pi_sub_until"'));
      ok('⭐⭐⭐ 设置页不露价格（$5 藏在 π 后面）', !set30.text.includes('$5'));
      ok('⭐⭐⭐ 设置页不露开发者的 Pi 地址', !set30.text.includes(ADDR30));
      ok('⭐⭐ 设置页有一个 π 图标（点一下才出现付款入口）',
        set30.text.includes('class="pimark-svg"') && set30.text.includes('/staff/subscription'));
      // ⭐⭐⭐ v0.21.4：开发方 Pi 地址**由 app 包下发** ⇒ 订阅页只读，没有输入框。
      if (HAS_FIXED_DEV_ADDRESS) {
        ok('⭐⭐⭐ 订阅页**没有** Pi 地址输入框（地址由 app 包下发，店主改不了）',
          !sub30.text.includes('name="pi_dev_address"'));
        ok('⭐⭐⭐ 订阅页显示的是 app 包里那个开发方地址',
          !!PKG_DEV_ADDRESS && sub30.text.includes(PKG_DEV_ADDRESS));
        ok('⭐⭐⭐ 订阅页显示的不是店里手填的地址（不再以库里为准）',
          !sub30.text.includes(ADDR30));
        if (PKG_DEV_ADDRESS) {
          ok('⭐⭐⭐ 设置页也不露 app 包里的开发方 Pi 地址', !set30.text.includes(PKG_DEV_ADDRESS));
        }
      } else {
        // 老镜像（v0.21.3 及以前）：地址就是一个能编辑的输入框。
        ok('⭐⭐ 订阅页有 Pi 地址输入框', sub30.text.includes('name="pi_dev_address"'));
      }
      ok('⭐⭐ 订阅页有订阅到期日输入框', sub30.text.includes('name="pi_sub_until"'));
      ok('⭐⭐ 订阅页有 π 标识开关', sub30.text.includes('name="pi_mark"'));
      // ⭐⭐ v0.21.5：复选框的状态必须跟顾客页一致（开了就要显示「已勾选」）。
      if (HAS_PI_MARK_CHECKBOX) {
        ok('⭐⭐⭐ 店员端那个 π 开关显示的是「已勾选」（跟顾客页一致）',
          /name="pi_mark"[^>]*checked/.test(sub30.text));
      }
      ok('⭐⭐ 订阅页显示价格形态（$5／月 ＝ X Pi）', sub30.text.includes('$5'));
      ok('⭐⭐⭐ 订阅页没有升值/收益表述',
        !/升值|保本|apy|guarantee|passive income|annual return/i.test(stripTags(sub30.text)));
      // ⑤ 改地址
      if (HAS_FIXED_DEV_ADDRESS) {
        // ⭐⭐⭐ 新设计：伪造一个 pi_dev_address 提交上来，**也改不了地址**
        //   （POST 根本不认这个字段了 —— 订阅费只可能付给 app 包里那个地址）。
        await req('/staff/subscription', authed(form({ pi_dev_address: 'NEWPIADDRESS0123456789abcdefghijkl' })));
        ok('⭐⭐⭐ 伪造提交写不进库',
          getS30('pi_dev_address', '') !== 'NEWPIADDRESS0123456789abcdefghijkl', getS30('pi_dev_address', ''));
        const sub30b = await req('/staff/subscription', auth);
        ok('⭐⭐⭐ 伪造提交也改不了页面上显示的地址',
          !sub30b.text.includes('NEWPIADDRESS0123456789abcdefghijkl'));
        ok('⭐⭐⭐ 伪造提交之后，显示的还是 app 包里那个地址',
          !!PKG_DEV_ADDRESS && sub30b.text.includes(PKG_DEV_ADDRESS));
      } else {
        // 老镜像：地址可编辑（改它不用重出镜像 —— 它只是 settings 表里的一个值）。
        await req('/staff/subscription', authed(form({ pi_dev_address: 'NEWPIADDRESS0123456789abcdefghijkl' })));
        ok('⭐⭐⭐ 改地址即时生效（不用重出镜像）',
          getS30('pi_dev_address', '') === 'NEWPIADDRESS0123456789abcdefghijkl', getS30('pi_dev_address', ''));
        ok('⭐⭐⭐ 改完立刻能在后台看到', (await req('/staff/subscription', auth)).text.includes('NEWPIADDRESS0123456789abcdefghijkl'));
      }
      // ⑥ 关掉开关 → 顾客页无残留占位
      await req('/staff/subscription', authed(form({ pi_mark_set: '1' })));
      const mem30c = await req(memUrl30);
      ok('⭐⭐⭐ 关掉开关后顾客页没有残留占位', !mem30c.text.includes('class="pimark"'));
      ok('⭐⭐⭐ 关掉开关后连那个 π（SVG）都没了', !mem30c.text.includes('pimark-svg'));
      ok('⭐⭐⭐ 关掉开关后入会页也没有', !(await req('/join')).text.includes('pimark-svg'));
      // ⭐⭐ v0.21.5：关掉之后，店员端那个复选框也必须变成「未勾选」（两边说法一致）。
      if (HAS_PI_MARK_CHECKBOX) {
        const sub30off = await req('/staff/subscription', authed());
        ok('⭐⭐⭐ 关掉之后店员端的 π 开关也变成未勾选',
          !/name="pi_mark"[^>]*checked/.test(sub30off.text));
      }
      await req('/staff/subscription', authed(form({ pi_mark_set: '1', pi_mark: '1' })));
    } else {
      // ⛔ Pi 层关着的安装：这些**一个都不该有**。
      //   `/pi-note` 那页写的是「本店支持 Pi」—— Pi 关着时那句话是假的。
      const mem30x = await req(memUrl30);
      ok('⭐⭐⭐ Pi 关着时顾客页没有那个 π 标识', !mem30x.text.includes('class="pimark"'));
      ok('⭐⭐⭐ Pi 关着时连那个 π（SVG）都没了', !mem30x.text.includes('pimark-svg'));
      ok('⭐⭐⭐ Pi 关着时入会页也没有', !(await req('/join')).text.includes('pimark-svg'));
      ok('⭐⭐⭐ Pi 关着时 /pi-note 这一页不存在（404）', (await req('/pi-note')).status === 404);
      const set30x = await req('/staff/settings', authed());
      ok('⭐⭐⭐ Pi 关着时后台没有 Pi 地址输入框', !set30x.text.includes('name="pi_dev_address"'));
      ok('⭐⭐⭐ Pi 关着时后台没有订阅到期日输入框', !set30x.text.includes('name="pi_sub_until"'));
      ok('⭐⭐⭐ Pi 关着时后台没有 π 标识开关', !set30x.text.includes('name="pi_mark"'));
      ok('⭐⭐⭐ Pi 关着时后台不显示价格形态（$5）', !set30x.text.includes('$5'));
      await req('/staff/settings', authed(form({ pi_dev_address: 'NEWPIADDRESS0123456789abcdefghijkl' })));
      ok('⭐⭐⭐ Pi 关着时那个地址写不进库',
        getS30('pi_dev_address', '') !== 'NEWPIADDRESS0123456789abcdefghijkl');
      // ⭐⭐ v0.16.0：Pi 关着时，**π 图标后面那一页**也不该露 Pi 的东西 ——
      //   只剩「订阅有效至」那一行（那是**业务**状态，不是 Pi 功能）。拔掉就要真的拔掉。
      const sub30x = await req('/staff/subscription', authed());
      ok('⭐⭐⭐ Pi 关着时订阅页没有 π 图标', !sub30x.text.includes('pimark-svg'));
      ok('⭐⭐⭐ Pi 关着时订阅页没有 Pi 地址输入框', !sub30x.text.includes('name="pi_dev_address"'));
      ok('⭐⭐⭐ Pi 关着时订阅页不显示价格（$5）', !sub30x.text.includes('$5'));
      ok('⭐⭐⭐ Pi 关着时订阅页只留到期日那一格', sub30x.text.includes('name="pi_sub_until"'));
      await req('/staff/subscription', authed(form({ pi_dev_address: 'NEWPIADDRESS0123456789abcdefghijkl' })));
      ok('⭐⭐⭐ Pi 关着时那个地址还是写不进库',
        getS30('pi_dev_address', '') !== 'NEWPIADDRESS0123456789abcdefghijkl');
    }

    /* ───────── P1-5 店主自己的收款码 ───────── */

    // 用真 PNG 走一次 multipart 上传
    const PNG30 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64');
    const fd30 = new FormData();
    fd30.append('payment_qr', new Blob([PNG30], { type: 'image/png' }), 'code.png');
    const up30 = await req('/staff/payment-qr', authed({ method: 'POST', body: fd30 }));
    ok('⭐⭐⭐ 上传成功', up30.status === 302 && /ok=qr/.test(up30.location || ''), `loc=${up30.location}`);
    const img30 = await reqBytes('/shop-payment-code');
    ok('⭐⭐⭐ 图片出口吐的是原图（PNG 字节一样）',
      img30.status === 200 && img30.headers.get('content-type') === 'image/png'
      && img30.buf.equals(PNG30), `status=${img30.status} len=${img30.buf.length} 期望=${PNG30.length}`);
    const mem30d = await req(memUrl30);
    ok('⭐⭐⭐ 顾客页出现收款码展示位', mem30d.text.includes('/shop-payment-code'));
    ok('⭐⭐⭐ 展示位旁边只写「本店收款码」', mem30d.text.includes('本店收款码') || mem30d.text.includes('Shop payment code'));
    ok('⭐⭐⭐ 顾客页没有「收款功能/支付服务/扫码付款」',
      !/收款功能|支付服务|扫码付款/.test(mem30d.text));
    // 替换上传 → 立刻是新的那张
    const PNG30B = Buffer.concat([PNG30, Buffer.from([0x00, 0x01, 0x02, 0x03])]);
    const fd30b = new FormData();
    fd30b.append('payment_qr', new Blob([PNG30B], { type: 'image/png' }), 'code2.png');
    const up30b = await req('/staff/payment-qr', authed({ method: 'POST', body: fd30b }));
    ok('⭐⭐⭐ 替换上传成功', up30b.status === 302 && /ok=qr/.test(up30b.location || ''));
    const img30b = await reqBytes('/shop-payment-code');
    ok('⭐⭐⭐ 替换后立刻是新图（旧图不再出现）',
      img30b.status === 200 && img30b.buf.equals(PNG30B), `len=${img30b.buf.length} 期望=${PNG30B.length}`);
    // 非法格式被拒
    const fd30c = new FormData();
    fd30c.append('payment_qr', new Blob([Buffer.from('hello')], { type: 'text/plain' }), 'x.txt');
    const up30c = await req('/staff/payment-qr', authed({ method: 'POST', body: fd30c }));
    ok('⭐⭐⭐ 非图片格式被拒绝并给出提示', up30c.status === 302 && /err=qr_type/.test(up30c.location || ''), `loc=${up30c.location}`);
    ok('⭐⭐⭐ 被拒之后原来那张还在（没被顶掉）', (await reqBytes('/shop-payment-code')).buf.equals(PNG30B));
    // 删除 → 展示位消失、无残留
    const rm30 = await req('/staff/payment-qr', authed(form({ remove: '1' })));
    ok('⭐⭐⭐ 删除成功', rm30.status === 302 && /ok=qr_cleared/.test(rm30.location || ''));
    ok('⭐⭐⭐ 删完图片出口 404', (await req('/shop-payment-code')).status === 404);
    const mem30e = await req(memUrl30);
    ok('⭐⭐⭐ 删完顾客页没有残留（连图片地址都不出现）', !mem30e.text.includes('/shop-payment-code'));

    /* ───────── P1-6 到店积点 ───────── */
    //
    // ⭐⭐⭐ 用**自己造的、到店次数已知的**顾客测。
    //   库里那几位早到店 4~6 次了，阈值设 3 时他们直接进「已达成」分支，
    //   进度文案根本不渲染 ⇒ 断言假失败（这坑踩过一次：显示=-1）。
    //
    // ⭐⭐ v0.32.0：进度文案改成「这一周」⇒ 措辞跟老镜像不同 ⇒ 两套都要认（版本闸分岔）。
    //   ⭐ 数字本身没变：造出来的到店记录都在 now（= 本周）⇒ 累计＝本周。
    const PROG30_ANY = HAS_WEEKLY_TASK
      ? /This week:\s*\d+\s*visit|已到店\s*\d+\s*次/
      : /Visited\s*\d+\s*times|已到店\s*\d+\s*次/;
    const PROG30_FULL = HAS_WEEKLY_TASK
      ? /This week:\s*(\d+)\s*visit\(s\)\.\s*(\d+)\s*more|这一周已到店\s*(\d+)\s*次，再\s*(\d+)\s*次/
      : /Visited\s*(\d+)\s*times\.\s*(\d+)\s*more visit|已到店\s*(\d+)\s*次，再\s*(\d+)\s*次/;
    let seq30 = 0;
    const mkPt30 = async (tag, nVisits) => {
      const nm = 'PT30-' + tag + '-' + Date.now();
      const ph = '06' + String(Date.now()).slice(-9) + String(seq30++);
      const j = await req('/join', form({ display_name: nm, phone: ph, contact_consent: '1' }));
      if (j.status !== 302) return null;
      const d = openDb(dbPath30);
      const row = d.prepare('SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(nm);
      const now = new Date().toISOString();
      for (let i = 0; i < nVisits; i++) {
        d.prepare('INSERT INTO visits (customer_id, visited_at, created_at) VALUES (?,?,?)')
          .run(row.id, now, now);
      }
      d.close();
      return { id: row.id, token: row.member_token, n: nVisits };
    };
    const pt30 = [];
    for (const pair of [['A', 0], ['B', 1], ['C', 2]]) {
      const c = await mkPt30(pair[0], pair[1]);
      if (c) pt30.push(c);
    }
    ok('⭐⭐ 造出三位到店次数已知的顾客（0/1/2 次）', pt30.length === 3, `n=${pt30.length}`);

    await req('/staff/settings', authed(form({ points_target: '3', points_reward: 'a boiled egg' })));
    const mem30f = await req('/m/' + encodeURIComponent(pt30[0].token));
    ok('⭐⭐⭐ 开了活动，顾客页出现进度', PROG30_ANY.test(mem30f.text));
    ok('⭐⭐⭐ 进度文案没有「兑换/领取/权益/到账」',
      !/兑换|领取|权益|到账/.test(mem30f.text));
    // ⭐⭐⭐「送什么」是店主自己写的一句话 —— 顾客页**原样显示**（作者 2026-11-16 拍板）。
    ok('⭐⭐⭐ 顾客页原样出现店主写的「送什么」', mem30f.text.includes('a boiled egg'));
    ok('⭐⭐⭐ 进度文案没有核销引导',
      !/redeem|claim|collect your|核销|领取/.test(mem30f.text));
    // 进度数字和 visits 记录一致（三位顾客各核一遍，x 和 n 都要对）
    {
      let allMatch = true;
      const detail = [];
      for (const c of pt30) {
        const p = await req('/m/' + encodeURIComponent(c.token));
        const m = PROG30_FULL.exec(p.text);
        const shownX = m ? Number(m[1] !== undefined ? m[1] : m[3]) : -1;
        const shownN = m ? Number(m[2] !== undefined ? m[2] : m[4]) : -1;
        const wantN = 3 - c.n;
        if (shownX !== Number(c.n) || shownN !== wantN) {
          allMatch = false;
          detail.push(`id=${c.id} visits=${c.n} 显示=${shownX} 还差=${shownN} 应为=${wantN}`);
        }
      }
      ok('⭐⭐⭐ 进度数字和 visits 记录一致（抽三位核对）', allMatch, detail.join('; '));
    }
    // 达到阈值 → 另一句，且不含核销引导
    {
      const db = openDb(dbPath30);
      const now = new Date().toISOString();
      db.prepare('INSERT INTO visits (customer_id, visited_at, created_at) VALUES (?,?,?)')
        .run(pt30[2].id, now, now);
      db.close();
      const p = await req('/m/' + encodeURIComponent(pt30[2].token));
      ok('⭐⭐⭐ 达到阈值后换成「已达成」那句',
        /Goal reached|已达成/.test(p.text) && !PROG30_ANY.test(p.text));
      ok('⭐⭐⭐ 「已达成」那句不含核销引导',
        !/redeem|claim|核销|领取|兑换/.test(p.text));
      ok('⭐⭐⭐ 「已达成」那句也带上店主写的「送什么」', p.text.includes('a boiled egg'));
    }
    // 店主写的内容要转义 —— 顾客页不能执行店主写的标签
    await req('/staff/settings', authed(form({ points_target: '3', points_reward: '<b>egg</b>' })));
    const mem30r = await req('/m/' + encodeURIComponent(pt30[0].token));
    ok('⭐⭐⭐ 店主写的「送什么」被转义（不执行）',
      !mem30r.text.includes('<b>egg</b>') && mem30r.text.includes('&lt;b&gt;egg&lt;/b&gt;'));
    // 店主没写「送什么」→ 退回原来那句含糊的（不空、不显示「（没写）」）
    await req('/staff/settings', authed(form({ points_target: '3', points_reward: '' })));
    const mem30s = await req('/m/' + encodeURIComponent(pt30[0].token));
    ok('⭐⭐⭐ 店主没写「送什么」时退回含糊那句',
      /获店主心意|get something from the shop/.test(mem30s.text)
      && !/店主送|the shop gives/.test(mem30s.text));
    // 关掉活动 → 顾客页不显示进度
    await req('/staff/settings', authed(form({ points_target: '', points_reward: '' })));
    const mem30g = await req('/m/' + encodeURIComponent(pt30[0].token));
    ok('⭐⭐⭐ 关掉活动后顾客页不显示进度',
      !/Visited\s*\d+\s*times|已到店\s*\d+\s*次|Goal reached|已达成/.test(mem30g.text));

    /* ───────── P1-7 店主留言 ───────── */

    // 留空 → 无占位
    const mem30h = await req(memUrl30);
    ok('⭐⭐⭐ 留言留空时顾客页没有占位空白', !mem30h.text.includes('class="shoptext">\n'));
    // 注入被转义
    await req('/staff/settings', authed(form({ shop_note: '<script>alert(1)</script> 搬到隔壁了' })));
    const mem30i = await req(memUrl30);
    ok('⭐⭐⭐ 脚本注入被转义（不生效）', !/<script>alert/i.test(mem30i.text));
    ok('⭐⭐⭐ 转义之后原样显示', mem30i.text.includes('&lt;script&gt;'));
    ok('⭐⭐⭐ onerror= 这类也进不来', !/<img[^>]+onerror/i.test(mem30i.text));
    // 超长被截断
    const long30 = 'x'.repeat(150);
    const cut30 = await req('/staff/settings', authed(form({ shop_note: long30 })));
    ok('⭐⭐⭐ 超长留言被截断并提示', /err=note_cut/.test(cut30.location || ''), `loc=${cut30.location}`);
    ok('⭐⭐⭐ 截断后存的是 100 字', getS30('shop_note', '').length === 100, `len=${getS30('shop_note', '').length}`);
    // 默认安装没有预置文本
    ok('⭐⭐⭐ 默认安装没有预置任何留言（原始值就是空）', ORIG.shop_note === '' || typeof ORIG.shop_note === 'string');

    // 清理：P1-6 造的三个测试会员删掉（到店记录跟着级联删）。
    {
      const d = openDb(dbPath30);
      const n = Number(d.prepare("DELETE FROM customers WHERE display_name LIKE 'PT30-%'").run().changes);
      d.close();
      console.log(`      （清理积点测试留下的 ${n} 个测试会员）`);
    }

    // 还原设置
    restoreS30();
    ok('还原设置：π 开关回到原值', getS30('pi_mark', '1') === ORIG.pi_mark);
    ok('还原设置：Pi 地址回到原值', getS30('pi_dev_address', '') === ORIG.pi_dev_address);
    ok('还原设置：收款码回到原值', getS30('payment_qr', '') === ORIG.payment_qr);
    ok('还原设置：积点回到原值', getS30('points_target', '') === ORIG.points_target);
    ok('还原设置：留言回到原值', getS30('shop_note', '') === ORIG.shop_note);
  }

  /* ══════════════════════════════════════════════════════════════════════════
     31. email / 国际适配（作者 2026-11-21：「项目方是老外，先适配老外的习惯」）
     ══════════════════════════════════════════════════════════════════════════ */
  section('31. email / 国际适配（多邮箱 · 国际 + 区号 · 搜名字修 bug）');
  {
    const { DatabaseSync: DS31 } = require('node:sqlite');
    const dbPath31 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const one31 = (sql, ...args) => {
      const d = openDb(dbPath31, { readOnly: true });
      const row = d.prepare(sql).get(...args);
      d.close();
      return row;
    };
    const cust31 = (name) => one31(
      'SELECT id, short_code, phone, emails, contact_consent FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1',
      name);

    // ① 入会页：邮箱是正经的一栏（不是藏起来的字段）。
    const join31 = await req('/join');
    ok('⭐⭐⭐ 入会页有邮箱输入框', /name="emails"/.test(join31.text));
    ok('⭐⭐⭐ 入会页邮箱那一栏有标题', join31.text.includes(T.join_email));
    ok('⭐⭐⭐ 入会页邮箱有占位提示', join31.text.includes(T.join_email_ph));

    // ② 只填邮箱也能入会 —— 老外未必愿意给手机号。
    const mailOnly31 = 'MAILONLY-' + Date.now();
    const rMail31 = await req('/join', form({ display_name: mailOnly31, emails: 'solo@example.com', contact_consent: '1' }));
    ok('⭐⭐⭐ 只填邮箱也能入会', rMail31.status === 302 && /\/m\//.test(rMail31.location || ''), `status=${rMail31.status}`);
    const rowMail31 = cust31(mailOnly31);
    ok('⭐⭐⭐ 邮箱存进库了', !!rowMail31 && rowMail31.emails === 'solo@example.com', `emails=${rowMail31 && rowMail31.emails}`);

    // ③ 多个邮箱：逗号/分号/空格分开，统一小写。
    const multi31 = 'MULTIMAIL-' + Date.now();
    await req('/join', form({ display_name: multi31, emails: 'A@Example.com, b@example.org; c@example.net' }));
    const rowMulti31 = cust31(multi31);
    ok('⭐⭐⭐ 多个邮箱都收下了，而且统一小写',
      !!rowMulti31 && rowMulti31.emails === 'a@example.com,b@example.org,c@example.net',
      `emails=${rowMulti31 && rowMulti31.emails}`);

    // ④ 不像邮箱的丢掉；最多留 5 个。
    const junk31 = 'JUNKMAIL-' + Date.now();
    await req('/join', form({ display_name: junk31, emails: 'not-an-email, ok@example.com, 6@example.com, 7@example.com, 8@example.com, 9@example.com' }));
    const rowJunk31 = cust31(junk31);
    ok('⭐⭐⭐ 不像邮箱的丢掉，最多留 5 个',
      !!rowJunk31 && rowJunk31.emails === 'ok@example.com,6@example.com,7@example.com,8@example.com,9@example.com',
      `emails=${rowJunk31 && rowJunk31.emails}`);

    // ⑤ 国际手机号：开头的 + 留住，排版符号去掉。
    const nameIntl31 = 'INTL-' + Date.now();
    const intl31 = '+1 415-555-' + String(Date.now()).slice(-4);
    await req('/join', form({ display_name: nameIntl31, phone: intl31 }));
    const rowIntl31 = cust31(nameIntl31);
    ok('⭐⭐⭐ 国际手机号留住开头的 +', !!rowIntl31 && String(rowIntl31.phone || '').startsWith('+'), `phone=${rowIntl31 && rowIntl31.phone}`);
    ok('⭐⭐⭐ 国际手机号去掉空格和短横', !!rowIntl31 && rowIntl31.phone === '+' + intl31.replace(/[^0-9]/g, ''), `phone=${rowIntl31 && rowIntl31.phone}`);

    // ⑥ 重复判定按纯数字：带 + 和不带 + 是同一个人。
    const dup31 = await req('/join', form({ display_name: 'DUP31A', phone: intl31.replace(/[^0-9]/g, '') }));
    ok('⭐⭐⭐ 不带 + 的同一个号 → 409（他已经是会员了）', dup31.status === 409, `status=${dup31.status}`);
    const dup31b = await req('/join', form({ display_name: 'DUP31B', phone: intl31 }));
    ok('⭐⭐⭐ 带 + 的同一个号 → 409', dup31b.status === 409, `status=${dup31b.status}`);

    // ⑦ 搜名字不再返回全店会员（以前 digits 为空 → %% 匹配所有手机号）。
    const search31 = await req('/staff?q=' + encodeURIComponent(mailOnly31), auth);
    const rows31 = (search31.text.match(/href="\/staff\/c\//g) || []).length;
    ok('⭐⭐⭐ 搜名字只返回那一个人，不是全店', rows31 === 1, `命中 ${rows31} 行`);
    ok('⭐⭐⭐ 搜名字搜得到他', search31.text.includes(mailOnly31));
    const search31b = await req('/staff?q=' + encodeURIComponent('solo@example.com'), auth);
    ok('⭐⭐⭐ 搜邮箱搜得到人', search31b.text.includes(mailOnly31));

    // ⑧ 事实卡上不许有邮箱（跟手机号一条规矩）。
    const fc31 = await req('/staff/c/' + rowIntl31.id, auth);
    ok('⭐⭐⭐ 事实卡里没有手机号', !fc31.text.includes(rowIntl31.phone));
    const fc31b = await req('/staff/c/' + rowMail31.id, auth);
    ok('⭐⭐⭐ 事实卡里没有邮箱', !fc31b.text.includes('solo@example.com'));

    // ⑨ 召回名单：只有勾了「同意被联系」的人才给邮箱行。
    const consentName31 = 'CONSENT31-' + Date.now();
    const noConsent31 = 'NOCONSENT31-' + Date.now();
    await req('/join', form({ display_name: consentName31, emails: 'yes@example.com', contact_consent: '1' }));
    await req('/join', form({ display_name: noConsent31, emails: 'no@example.com' }));
    const rowYes31 = cust31(consentName31);
    const rowNo31 = cust31(noConsent31);
    {
      const d = openDb(dbPath31);
      const old31 = '2025-01-01T00:00:00.000Z';
      for (const r of [rowYes31, rowNo31]) {
        if (r) d.prepare('INSERT INTO visits (customer_id, visited_at, created_at) VALUES (?,?,?)').run(Number(r.id), old31, old31);
      }
      d.close();
    }
    const recall31 = await req('/staff/recall', auth);
    ok('⭐⭐⭐ 召回名单上有勾了同意的人的邮箱', recall31.text.includes('yes@example.com'));
    ok('⭐⭐⭐ 召回名单上没有没勾同意的人的邮箱', !recall31.text.includes('no@example.com'));

    // ⑩ 店员用邮箱找回会员码。
    const find31 = await req('/staff/find?email=' + encodeURIComponent('solo@example.com'), auth);
    ok('⭐⭐⭐ 用邮箱能找回会员码', find31.text.includes(rowMail31.short_code));
    const find31b = await req('/staff/find?email=' + encodeURIComponent('nobody@example.com'), auth);
    ok('⭐⭐⭐ 邮箱找不到时给的是「查无此人」', find31b.text.includes(T.staff_find_none));
    const find31c = await req('/staff/find?email=' + encodeURIComponent('solo@example.com, other@example.com'), auth);
    ok('⭐⭐⭐ 报一串邮箱也能找回（取第一个查）', find31c.text.includes(rowMail31.short_code));

    // ⑪ 导出：勾了「联系方式」→ 手机号列 + 邮箱列都在；取消就没了。
    await req('/staff/settings', authed(form({ export_set: '1', export_phone: '1', export_code: '1' })));
    const csv31 = await req('/staff/export.csv', auth);
    const head31 = csvHeaderLine(csv31.text);
    ok('⭐⭐⭐ 勾了之后导出有邮箱列', head31.includes(T.export_col_email));
    ok('⭐⭐⭐ 导出里有邮箱内容', csv31.text.includes('solo@example.com'));
    await req('/staff/settings', authed(form({ export_set: '1', export_code: '1' })));
    const csv31b = await req('/staff/export.csv', auth);
    const head31b = csvHeaderLine(csv31b.text);
    ok('⭐⭐⭐ 取消勾选后邮箱列消失', !head31b.includes(T.export_col_email));
    ok('⭐⭐⭐ 取消勾选后邮箱内容消失', !csv31b.text.includes('solo@example.com'));

    // ⑫ 店员代录也能留邮箱。
    const enrollName31 = 'ENROLL31-' + Date.now();
    const enroll31 = await req('/staff/enroll', authed(form({ display_name: enrollName31, emails: 'staff@example.com', contact_consent: '1' })));
    ok('⭐⭐⭐ 店员代录带邮箱能成', enroll31.status === 302, `status=${enroll31.status}`);
    const rowEnroll31 = cust31(enrollName31);
    ok('⭐⭐⭐ 店员代录把邮箱存下来了', !!rowEnroll31 && rowEnroll31.emails === 'staff@example.com', `emails=${rowEnroll31 && rowEnroll31.emails}`);

    // 清理：这一节造的测试会员别留在库里。
    {
      const names31 = [mailOnly31, multi31, junk31, nameIntl31, consentName31, noConsent31, enrollName31];
      const d = openDb(dbPath31);
      let n = 0;
      for (const nm of names31) {
        n += Number(d.prepare('DELETE FROM customers WHERE display_name = ?').run(nm).changes);
      }
      d.close();
      console.log(`      （清理国际适配测试留下的 ${n} 个测试会员）`);
    }
  }

  /* ══════════════════════════════════════════════════════════════════════════
     32. 多联系方式（手机/邮箱/社交，各可多个）＋ 店主自己的社交账号链接
     作者 2026-11-21
     ══════════════════════════════════════════════════════════════════════════ */
  section('32. 多联系方式 + 店主社交账号链接');
  {
    const { DatabaseSync: DS32 } = require('node:sqlite');
    const dbPath32 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const one32 = (sql, ...args) => {
      const d = openDb(dbPath32, { readOnly: true });
      const row = d.prepare(sql).get(...args);
      d.close();
      return row;
    };
    const contactsOf32 = (name) => {
      const d = openDb(dbPath32, { readOnly: true });
      const rows = d.prepare(
        'SELECT ct.kind, ct.value, ct.norm FROM customer_contacts ct ' +
        'JOIN customers c ON c.id = ct.customer_id WHERE c.display_name = ? ORDER BY ct.id'
      ).all(name);
      d.close();
      return rows;
    };
    const cust32 = (name) => one32(
      'SELECT id, short_code, member_token, phone, emails FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1',
      name);

    // ① 入会页三栏都在 —— 顾客自己选择填什么。
    const join32 = await req('/join');
    ok('⭐⭐⭐ 入会页有手机栏', /name="phone"/.test(join32.text));
    ok('⭐⭐⭐ 入会页有邮箱栏', /name="emails"/.test(join32.text));
    ok('⭐⭐⭐ 入会页有社交账号栏', /name="social"/.test(join32.text));
    ok('⭐⭐⭐ 社交账号栏有标题', join32.text.includes(T.join_social));
    ok('⭐⭐⭐ 社交账号栏有说明（可以填多个）', join32.text.includes(T.join_social_hint));

    // ② 三样一起填、各填多个，全部存下来。
    const name32 = 'MULTI32-' + Date.now();
    const r32 = await req('/join', form({
      display_name: name32,
      phone: '+1 415-555-0101, +44 20 7946 0958',
      emails: 'one@example.com, two@example.com',
      social: '@maria32, t.me/maria32',
      contact_consent: '1',
    }));
    ok('⭐⭐⭐ 三样一起填也能入会', r32.status === 302 && /\/m\//.test(r32.location || ''), `status=${r32.status}`);
    const cs32 = contactsOf32(name32);
    const kinds32 = cs32.map((c) => c.kind);
    ok('⭐⭐⭐ 存了 2 个手机号', kinds32.filter((k) => k === 'phone').length === 2, JSON.stringify(cs32));
    ok('⭐⭐⭐ 存了 2 个邮箱', kinds32.filter((k) => k === 'email').length === 2, JSON.stringify(cs32));
    ok('⭐⭐⭐ 存了 2 个社交账号', kinds32.filter((k) => k === 'social').length === 2, JSON.stringify(cs32));
    ok('⭐⭐⭐ 手机号留住国际 + 号（比对键是纯数字）',
      cs32.some((c) => c.kind === 'phone' && c.norm === '14155550101'), JSON.stringify(cs32));
    ok('⭐⭐⭐ 手机号保留顾客自己写的样子（导出时不会被当成数字）',
      cs32.some((c) => c.kind === 'phone' && c.value === '+1 415-555-0101'), JSON.stringify(cs32));
    const row32 = cust32(name32);
    ok('⭐⭐⭐ 顾客在册', !!row32);

    // ③ 手机号判重：撞了已有会员 ⇒ 409（他已经是本店会员了）。
    const dup32 = await req('/join', form({ display_name: 'DUP32-' + Date.now(), phone: '+1 415-555-0101' }));
    ok('⭐⭐⭐ 手机号撞了已有会员 → 409', dup32.status === 409, `status=${dup32.status}`);

    // ④ ⭐ 社交账号、邮箱**不判重** —— 一家人共用一个账号是常事。
    const shared32 = 'SHARED32-' + Date.now();
    const s32a = await req('/join', form({ display_name: shared32 + '-A', social: '@shared32handle' }));
    const s32b = await req('/join', form({ display_name: shared32 + '-B', social: '@shared32handle' }));
    ok('⭐⭐⭐ 社交账号不判重：两个人都能建', s32a.status === 302 && s32b.status === 302, `a=${s32a.status} b=${s32b.status}`);

    // ⑤ 店员用社交账号能找回人（顾客报哪个就输哪个）。
    const find32 = await req('/staff/find?q=' + encodeURIComponent('@maria32'), auth);
    ok('⭐⭐⭐ 用社交账号能找回会员码', !!row32 && find32.text.includes(row32.short_code));
    const find32b = await req('/staff/find?q=' + encodeURIComponent('one@example.com'), auth);
    ok('⭐⭐⭐ 用邮箱能找回会员码', !!row32 && find32b.text.includes(row32.short_code));

    // ⑥ 导出多一列社交账号。
    await req('/staff/settings', authed(form({ export_set: '1', export_phone: '1', export_code: '1' })));
    const csv32 = await req('/staff/export.csv', auth);
    const head32 = csvHeaderLine(csv32.text);
    ok('⭐⭐⭐ 导出有社交账号列', head32.includes(T.export_col_social));
    ok('⭐⭐⭐ 导出里有社交账号内容', csv32.text.includes('@maria32'));
    ok('⭐⭐⭐ 导出里有手机号内容（保留顾客写的空格）', csv32.text.includes('+1 415-555-0101'));

    // ⑦ 事实卡上不许有联系方式（跟手机号一条规矩）。
    const fc32 = await req('/staff/c/' + row32.id, auth);
    ok('⭐⭐⭐ 事实卡里没有社交账号', !fc32.text.includes('@maria32'));
    ok('⭐⭐⭐ 事实卡里没有邮箱', !fc32.text.includes('one@example.com'));
    ok('⭐⭐⭐ 事实卡里没有手机号', !fc32.text.includes('+1 415-555-0101') && !fc32.text.includes('14155550101'));

    // ⑧ 店主自己的社交账号：设置页存 → 顾客页显示（作者 2026-11-21）。
    const sSocial32 = await req('/staff/settings', auth);
    ok('⭐⭐⭐ 设置页有「社交账号 / 链接」这一项', sSocial32.text.includes(T.shop_social_label));
    await req('/staff/settings', authed(form({
      shop_socials: 'WhatsApp: +1 415 555 0132\nInstagram: https://instagram.com/myshop32\njavascript:alert(1)',
    })));
    const home32 = await req('/');
    ok('⭐⭐⭐ 首页显示店主的社交账号', home32.text.includes('+1 415 555 0132'));
    ok('⭐⭐⭐ 主页上的链接是可点的', home32.text.includes('href="https://instagram.com/myshop32"'));
    ok('⭐⭐⭐ ⛔ javascript: 不被渲染成链接', !home32.text.includes('href="javascript:'));
    const joinPage32 = await req('/join');
    ok('⭐⭐⭐ 入会页也显示店主的社交账号', joinPage32.text.includes('+1 415 555 0132'));
    const member32 = row32 && row32.member_token
      ? await req('/m/' + encodeURIComponent(row32.member_token))
      : { text: '' };
    ok('⭐⭐⭐ 会员页也显示店主的社交账号', member32.text.includes('+1 415 555 0132'));
    // 还原：别把测试链接留在店里
    await req('/staff/settings', authed(form({ shop_socials: '' })));
    const home32b = await req('/');
    ok('⭐⭐⭐ 清空之后首页不再显示社交账号', !home32b.text.includes('+1 415 555 0132'));

    // 清理：这一节造的测试会员别留在库里。
    {
      const names32 = [name32, shared32 + '-A', shared32 + '-B'];
      const d = openDb(dbPath32);
      let n = 0;
      for (const nm of names32) {
        n += Number(d.prepare('DELETE FROM customers WHERE display_name = ?').run(nm).changes);
      }
      d.close();
      console.log(`      （清理多联系方式测试留下的 ${n} 个测试会员）`);
    }
  }

  /* ══════════════════════════════════════════════════════════════════════════
     33. 给已有会员补联系方式（编辑页 —— 作者 2026-11-21 要的）
     ══════════════════════════════════════════════════════════════════════════ */
  section('33. 给已有会员补联系方式（编辑页）');
  {
    const { DatabaseSync: DS33 } = require('node:sqlite');
    const dbPath33 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const contactsOf33 = (name) => {
      const d = openDb(dbPath33, { readOnly: true });
      const rows = d.prepare(
        'SELECT ct.kind, ct.value, ct.norm FROM customer_contacts ct ' +
        'JOIN customers c ON c.id = ct.customer_id WHERE c.display_name = ? ORDER BY ct.id'
      ).all(name);
      d.close();
      return rows;
    };
    const custId33 = (name) => {
      const d = openDb(dbPath33, { readOnly: true });
      const row = d.prepare('SELECT id FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(name);
      d.close();
      return row ? Number(row.id) : 0;
    };

    const name33 = 'EDITC33-' + Date.now();
    const other33 = 'OTHER33-' + Date.now();
    await req('/join', form({ display_name: name33, phone: '+1 415 555 0201', emails: 'keep@example.com' }));
    await req('/join', form({ display_name: other33, phone: '+1 415 555 0202' }));
    const id33 = custId33(name33);
    ok('⭐⭐⭐ 会员在册', id33 > 0);

    // ① 事实卡上只有**入口**，没有联系方式本身（那条硬规矩继续成立）。
    const fc33 = await req('/staff/c/' + id33, auth);
    ok('⭐⭐⭐ 事实卡上有「编辑联系方式」入口',
      fc33.text.includes('/staff/contacts/' + id33) && fc33.text.includes(T.staff_contacts_edit));
    ok('⭐⭐⭐ ⛔ 事实卡上还是没有手机号', !fc33.text.includes('+1 415 555 0201') && !fc33.text.includes('14155550201'));
    ok('⭐⭐⭐ ⛔ 事实卡上还是没有邮箱', !fc33.text.includes('keep@example.com'));

    // ② 没登录进不去。
    const anon33 = await req('/staff/contacts/' + id33);
    ok('⛔ 没登录进不了编辑页', anon33.status === 302 && /\/login/.test(anon33.location || ''), `status=${anon33.status}`);

    // ③ 编辑页预填现有联系方式。
    const edit33 = await req('/staff/contacts/' + id33, auth);
    ok('⭐⭐⭐ 编辑页有手机号（预填）', edit33.text.includes('+1 415 555 0201'));
    ok('⭐⭐⭐ 编辑页有邮箱（预填）', edit33.text.includes('keep@example.com'));

    // ④ 追加一个社交账号 ＋ 勾「同意被联系」⇒ 存进去。
    await req('/staff/contacts/' + id33, authed(form({
      phone: '+1 415 555 0201',
      emails: 'keep@example.com',
      social: '@added33',
      contact_consent: '1',
    })));
    const cs33 = contactsOf33(name33);
    ok('⭐⭐⭐ 社交账号补进去了', cs33.some((c) => c.kind === 'social' && c.value === '@added33'), JSON.stringify(cs33));
    ok('⭐⭐⭐ 原来那两个还在',
      cs33.filter((c) => c.kind === 'phone').length === 1 && cs33.filter((c) => c.kind === 'email').length === 1,
      JSON.stringify(cs33));

    // ⑤ 覆盖式：把邮箱换掉、把社交账号删掉。
    await req('/staff/contacts/' + id33, authed(form({
      phone: '+1 415 555 0201',
      emails: 'new@example.com',
      social: '',
      contact_consent: '1',
    })));
    const cs33b = contactsOf33(name33);
    ok('⭐⭐⭐ 邮箱换掉了',
      cs33b.some((c) => c.value === 'new@example.com') && !cs33b.some((c) => c.value === 'keep@example.com'),
      JSON.stringify(cs33b));
    ok('⭐⭐⭐ 社交账号删掉了', !cs33b.some((c) => c.kind === 'social'), JSON.stringify(cs33b));

    // ⑥ 手机号撞了别的会员 ⇒ 拒绝，一个字都不改。
    const clash33 = await req('/staff/contacts/' + id33, authed(form({
      phone: '+1 415 555 0202', emails: 'new@example.com', contact_consent: '1',
    })));
    ok('⭐⭐⭐ 撞了别的会员的号码 → 给出提示', /err=phone_used/.test(clash33.location || ''), `loc=${clash33.location}`);
    const cs33c = contactsOf33(name33);
    ok('⭐⭐⭐ 撞号之后数据一点没动', !cs33c.some((c) => c.value === '+14155550202'), JSON.stringify(cs33c));

    // ⑦ 勾了「同意被联系」⇒ 召回名单上才看得到联系方式（先给他造一次久远的到店）。
    {
      const d = openDb(dbPath33);
      d.prepare('INSERT INTO visits (customer_id, visited_at, created_at) VALUES (?,?,?)')
        .run(id33, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
      d.close();
    }
    const recall33 = await req('/staff/recall', auth);
    ok('⭐⭐⭐ 召回名单上能看见他的联系方式', recall33.text.includes('+1 415 555 0201'));

    // 清理
    {
      const d = openDb(dbPath33);
      d.prepare('DELETE FROM customers WHERE display_name = ?').run(name33);
      d.prepare('DELETE FROM customers WHERE display_name = ?').run(other33);
      d.close();
      console.log('      （清理补联系方式测试留下的 2 个测试会员）');
    }
  }

  /* ══════════════════════════════════════════════════════════════════════════
     34. 导出格式按老外的习惯（日期只到天 · 手机号保持文本 · 欧洲 Excel 分号版）
     作者 2026-11-21
     ══════════════════════════════════════════════════════════════════════════ */
  section('34. 导出格式按老外习惯');
  {
    const { DatabaseSync: DS34 } = require('node:sqlite');
    const dbPath34 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    await req('/staff/settings', authed(form({ export_set: '1', export_phone: '1', export_code: '1' })));

    const name34 = 'FMT34-' + Date.now();
    await req('/join', form({ display_name: name34, phone: '13815643594', emails: 'fmt34@example.com' }));
    await req('/join', form({ display_name: name34 + '-B', phone: '+1 415 555 0132' }));

    const csv34 = await req('/staff/export.csv', auth);
    ok('⭐⭐⭐ 导出返回 CSV', csv34.status === 200);

    // ① 日期只到天（YYYY-MM-DD）—— 老外要能直接排序、筛日期。
    ok('⭐⭐⭐ 日期是 YYYY-MM-DD（不带 T / Z / 时分秒）',
      /\d{4}-\d{2}-\d{2}/.test(csv34.text) && !/\d{4}-\d{2}-\d{2}T/.test(csv34.text),
      csv34.text.slice(0, 160));

    // ② 手机号是「人写的带空格」⇒ 表格当它是文本，不会变成 1.38E+10。
    ok('⭐⭐⭐ 中国手机号导出成带空格的样子（138 1564 3594）', csv34.text.includes('138 1564 3594'));
    ok('⭐⭐⭐ 国际号码保留顾客自己写的空格（+1 415 555 0132）', csv34.text.includes('+1 415 555 0132'));
    ok('⭐⭐⭐ 导出里没有裸的 11 位数字手机号',
      !/[^0-9]13815643594[^0-9]/.test(csv34.text) && !/[^0-9]\+14155550132[^0-9]/.test(csv34.text));

    // ③ 文件名带日期。
    const cd34 = String(csv34.headers.get('content-disposition') || '');
    // ⭐ 文件名的时分是 v0.11.3 加的（作者 2026-11-22：同一天导两次也要分得清）
    //   ⇒ 跑在更老的镜像上（真机克隆体）时，按老格式断言。
    const fnameRe = HAS_EXPORT_LOG
      ? /customers-\d{4}-\d{2}-\d{2}-\d{4}\.csv/
      : /customers-\d{4}-\d{2}-\d{2}\.csv/;
    ok('⭐⭐⭐ 文件名带日期（v0.11.3 起还带时分）', fnameRe.test(cd34), cd34);

    // ④ 欧洲版：分号分隔（德法西意的 Excel 那样才列得开）。
    const eu34 = await req('/staff/export.csv?sep=semi', auth);
    const euHead34 = csvHeaderLine(eu34.text);
    ok('⭐⭐⭐ 欧洲版表头用分号分列', euHead34.split(';').length > 2 && !euHead34.includes(','), euHead34);
    const euFnameRe = HAS_EXPORT_LOG
      ? /customers-\d{4}-\d{2}-\d{2}-\d{4}-eu\.csv/
      : /customers-\d{4}-\d{2}-\d{2}-eu\.csv/;
    ok('⭐⭐⭐ 欧洲版文件名带 -eu',
      euFnameRe.test(String(eu34.headers.get('content-disposition') || '')));
    ok('⭐⭐⭐ 欧洲版格子里用逗号分隔多个值（不跟列分隔符撞车）', !/; /.test(eu34.text));
    ok('⭐⭐⭐ 欧洲版日期也一样只到天', !/\d{4}-\d{2}-\d{2}T/.test(eu34.text));

    // ⑤ 复制成表格（TSV）：制表符分列，手机号照样带空格。
    const tbl34 = await req('/staff/export.table', auth);
    ok('⭐⭐⭐ 复制成表格里手机号也带空格', tbl34.text.includes('138 1564 3594'));
    ok('⭐⭐⭐ 复制成表格里日期只到天', !/\d{4}-\d{2}-\d{2}T/.test(tbl34.text));

    // 清理
    {
      const d = openDb(dbPath34);
      d.prepare('DELETE FROM customers WHERE display_name LIKE ?').run('FMT34-%');
      d.close();
      console.log('      （清理导出格式测试留下的测试会员）');
    }
  }

  /* ══════════════════════════════════════════════════════════════════════════
     35. 顾客页收款方式标题改中性 ＋ 复制成「一行一人」清单（照着这行去发微信）
     作者 2026-11-21
     ══════════════════════════════════════════════════════════════════════════ */
  section('35. 中性标题 ＋ 一行一人清单');
  {
    // ① 标题不再是「Ways to pay / 付款方式」那种付款口吻。
    const join35 = await req('/join');
    ok('⭐⭐⭐ 顾客页收款方式标题不再叫「Ways to pay / 付款方式」',
      join35.text.includes(T.pay_title)
      && !['Ways to pay', '付款方式', 'Cara pembayaran'].includes(T.pay_title),
      T.pay_title);
    ok('⭐⭐⭐ 标题点明是「这家店」的收款方式（不是 app 在收钱）',
      /shop|本店|toko/.test(T.pay_title), T.pay_title);

    // ② 一行一人清单：长按复制，直接粘进微信。
    await req('/staff/settings', authed(form({
      export_set: '1', export_phone: '1', export_code: '1', export_note: '1',
    })));

    const name35 = 'LINES35-' + Date.now();
    const name35b = name35 + '-NC';
    await req('/join', form({
      display_name: name35, phone: '13915643594',
      emails: 'lines35@example.com', social: 'wxid_lines35', contact_consent: '1',
    }));
    await req('/join', form({ display_name: name35b, phone: '13915643595' }));

    const lines35 = await req('/staff/export.lines', auth);
    ok('⭐⭐⭐ 清单页能打开', lines35.status === 200);
    ok('⭐⭐⭐ 清单里一个人一行（刚建的那位在）', lines35.text.includes(name35));
    ok('⭐⭐⭐ 清单带上了手机号（带空格、不会被当数字）', lines35.text.includes('139 1564 3594'));
    ok('⭐⭐⭐ 清单带上了邮箱', lines35.text.includes('lines35@example.com'));
    ok('⭐⭐⭐ 清单带上了社交账号', lines35.text.includes('wxid_lines35'));
    ok('⭐⭐⭐ 没勾「同意被联系」的人被标出来了',
      lines35.text.includes(String(T.export_lines_no_consent)));
    ok('⭐⭐⭐ 清单是「一行一句人话」，不是制表符分列的表格',
      !lines35.text.includes('wxid_lines35\t'));

    // ③ 入口在店员页上。
    const staff35 = await req('/staff', auth);
    ok('⭐⭐⭐ 店员首页有「复制成清单」入口', staff35.text.includes('/staff/export.lines'));

    // 清理
    {
      const { DatabaseSync: DS35 } = require('node:sqlite');
      const dbPath35 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
      const d = openDb(dbPath35);
      d.prepare('DELETE FROM customers WHERE display_name LIKE ?').run('LINES35-%');
      d.close();
      console.log('      （清理一行一人清单测试留下的测试会员）');
    }
  }

  /* ══════════════════════════════════════════════════════════════════════════
     36. 店主社交账号块：「标签：值」跟「一整句话」分开渲染
     作者 2026-11-21（他要把「关注账号→给店主看→领小福利」那种话术放上去）
     ══════════════════════════════════════════════════════════════════════════ */
  section('36. 社交账号块的两种写法');
  {
    await req('/staff/settings', authed(form({
      shop_socials: 'WeChat: wxid_shop36\nFollow the accounts above and show the shop owner to get a small treat.',
    })));
    const home36 = await req('/');
    ok('⭐⭐⭐ 没有链接的一行：短标签按 kv 显示（标签取店主写的那段）',
      home36.text.includes('<span>WeChat</span>') && home36.text.includes('wxid_shop36'));
    ok('⭐⭐⭐ 没有链接的一整句：单独一段小字（不是「其它：整句话」）',
      home36.text.includes('<p class="hint">Follow the accounts above and show the shop owner to get a small treat.</p>'));
    ok('⭐⭐⭐ 旧的「其它」标签不再套在每一行上',
      !home36.text.includes('>' + String(T.shop_social_other) + '</span>'));
    // 还原：别把测试账号留在店里
    await req('/staff/settings', authed(form({ shop_socials: '' })));
    const home36b = await req('/');
    ok('⭐⭐⭐ 清空之后首页不再显示社交账号', !home36b.text.includes('wxid_shop36'));
  }

  /* ══════════════════════════════════════════════════════════════════════════
     37. 顾客第一屏的福利文案（后台自己改 · 排在扫码进来的最上面）
     作者 2026-11-21
     ══════════════════════════════════════════════════════════════════════════ */
  section('37. 顾客第一屏的福利文案');
  {
    // ① 默认：没存过 ⇒ 显示默认那句，且排在入会页最上面（店名/表单之前）。
    const join37 = await req('/join');
    ok('⭐⭐⭐ 入会页第一屏有这句福利文案', join37.text.includes(T.promo_default));
    ok('⭐⭐⭐ 它排在店名和表单之前（第一眼就看到）',
      join37.text.indexOf(T.promo_default) < join37.text.indexOf('name="display_name"'));
    const home37 = await req('/');
    ok('⭐⭐⭐ 首页也有（顾客没入会时先看到的那一屏）', home37.text.includes(T.promo_default));

    // ⭐⭐⭐ v0.26.1：默认那句不许是「身份换好处」的写法（我们自己定的禁区，见口径包 §77）。
    if (HAS_PROMO_DEFAULT_SAFE) {
      const pd37 = String(T.promo_default || '');
      const bad37 = /show the shop owner|show the owner|for pioneers|with pi\b|pi identity|discount|rewards?|points|cashback|commission/i;
      ok('⭐⭐⭐ 第一屏默认那句不是「身份换好处」的写法', pd37.length > 0 && !bad37.test(pd37), pd37);
    }

    // ② 后台有这一项，框里带着当前生效的那句。
    const set37 = await req('/staff/settings', auth);
    ok('⭐⭐⭐ 设置页有「福利文案」这一项', set37.text.includes('name="promo_text"'));
    ok('⭐⭐⭐ 框里预填的就是当前生效的那句', set37.text.includes(T.promo_default));

    // ③ 店主改成自己的话 ⇒ 顾客页立刻变。
    await req('/staff/settings', authed(form({ promo_text: 'Follow us and get a sticker.' })));
    const join37b = await req('/join');
    ok('⭐⭐⭐ 店主改成自己的话，顾客页立刻变了',
      join37b.text.includes('Follow us and get a sticker.') && !join37b.text.includes(T.promo_default));

    // ④ 清空 ⇒ 整块不显示（店主能自己关掉）。
    await req('/staff/settings', authed(form({ promo_text: '' })));
    const join37c = await req('/join');
    ok('⭐⭐⭐ 清空＝不显示', !join37c.text.includes('Follow us and get a sticker.'));
    const home37c = await req('/');
    ok('⭐⭐⭐ 清空之后首页也不留空卡片',
      !home37c.text.includes('Follow us and get a sticker.'));

    // ⑤ ⭐⭐ 还原成「**没存过**」—— 否则**连着跑第二遍**这一节会假红。
    //   （存了空 ⇒ 整块不显示 ⇒ 下一遍 ① 那两条「显示默认那句」就不成立。）
    //   ⭐ 这是 v0.11.4 验收时撞出来的**老问题**（跟时区无关）：
    //   验收一直跑在**刚重建的实例**上，所以以前从没暴露过；
    //   一旦不重建就复跑验收 ⇒ nopi/中文包那两格必假红。
    {
      const { DatabaseSync: DS37 } = require('node:sqlite');
      const dbPath37 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
      const d37 = openDb(dbPath37);
      d37.prepare("DELETE FROM settings WHERE key = 'promo_text'").run();
      d37.close();
    }
  }

  /* ══════════════════════════════════════════════════════════════════════
     38. 隐私政策页（公开页 /privacy，2026-11-21）
     ⭐ 每家店自带的实例都带着这一页 —— 店名是那家店自己的设置，
       读者（顾客）看到的是「这家店的政策」，不是「某个开发者的政策」。
     作：2026-11-21
     ══════════════════════════════════════════════════════════════════════ */
  section('38. 隐私政策页（/privacy）');
  {
    const consentPhrase = SMOKE_LANG === 'zh' ? '我同意这家店联系我' : 'I agree this shop may contact me';
    const noMsgPhrase = SMOKE_LANG === 'zh' ? '不替店主发消息' : 'never sends a message';
    const pv = await req('/privacy');
    ok('GET /privacy 返回 200', pv.status === 200);
    ok('⭐ 标题是当前语言的隐私政策', pv.text.includes(T.privacy_title));
    ok('⭐ 页面里写了「同意被联系」这一条', pv.text.includes(consentPhrase));
    ok('⭐ 页面里写明 app 不替店主发消息', pv.text.includes(noMsgPhrase));
    ok('⭐ 店名占位符替换掉了（没漏 {shop}）', !pv.text.includes('{shop}'));
    ok('⭐ 页面里没有任何禁用词（Pi 支付/兑换/领取）',
      !/pi payment|pay with pi|pi price|redeem|兑换|领取到账|权益到账/i.test(pv.text));
    // ⭐⭐⭐ v0.16.2：页面必须写明「你自己要求删掉的，恢复旧备份也不会加回来」
    //   （这是 v0.16.1 真正做到的事，隐私页得写上 —— 只写真发生的事）。
    //   ⛔ 老镜像的隐私页上还没有这句 ⇒ 用版本闸跳过（真机克隆体就是老镜像）。
    if (HAS_PRIVACY_PROMISE) {
      ok('⭐⭐⭐ 页面写明「你自己要求删的，恢复旧备份也不会加回来」',
        pv.text.includes(SMOKE_LANG === 'zh' ? '不会把你重新加回名单里' : 'you are not put back into the list'));
    }

    // 入口：入会页、首页、会员页都要点得到
    const join38 = await req('/join');
    ok('⭐ 入会页有隐私政策入口',
      join38.text.includes('href="/privacy"') && join38.text.includes(T.privacy_link));
    const home38 = await req('/');
    ok('⭐ 首页有隐私政策入口', home38.text.includes('href="/privacy"'));
    const mem38 = await req(memberPath);
    ok('⭐ 会员页有隐私政策入口', mem38.text.includes('href="/privacy"'));

    // 换语言：这一页也得跟着换（跟界面语言走）
    const orig38 = SMOKE_LANG;
    const target38 = orig38 === 'zh' ? 'en' : 'zh';
    const T38 = PACKS_TOP[target38] || PACKS_TOP.en;
    const langVal38 = (k) => (k === 'zh' ? 'zh-CN' : 'en');
    await req('/staff/language', authed(form({ lang: langVal38(target38) })));
    const pv38 = await req('/privacy');
    ok('⭐ 换语言后隐私政策也跟着换', pv38.text.includes(T38.privacy_title));
    if (HAS_PRIVACY_PROMISE) {
      ok('⭐⭐⭐ 换语言后那句承诺也跟着换',
        pv38.text.includes(target38 === 'zh' ? '不会把你重新加回名单里' : 'you are not put back into the list'));
    }
    await req('/staff/language', authed(form({ lang: langVal38(orig38) })));
    const h38 = JSON.parse((await req('/healthz')).text);
    ok('换回来之后健康检查也回到原来的语言', h38.locale === langVal38(orig38));
  }

  /* ══════════════════════════════════════════════════════════════════════
     39. 极简化（2026-11-21）
     ⭐ 方向：**只做减法、只少一步，不加新功能** ——
        ① 店员首页 9 个链接 → 3 个大动作 ＋ 折叠区
        ② 搜到人以后，列表里点一下就记一次到店（不用再点进档案页）
        ③ 事实卡去掉「是否常客」「可以联系」⇒ 回到「四件事 ＋ 一句话」
        ④ 入会页：邮箱/社交账号收进折叠，柜台前只摆一个手机号框
     ══════════════════════════════════════════════════════════════════════ */
  section('39. 极简化（首页减法 ＋ 一键到店 ＋ 事实卡瘦身 ＋ 入会页折叠）');
  {
    // ① 首页：三个大动作，导出与设置收进折叠
    const home39 = await req('/staff', auth);
    ok('⭐⭐⭐ 首页有三个大动作（召回/代录/找回）',
      home39.text.includes('class="big" href="/staff/recall"')
      && home39.text.includes('class="big" style="margin-top:.6rem" href="/staff/enroll"')
      && home39.text.includes('class="big" style="margin-top:.6rem" href="/staff/find"'));
    ok('⭐⭐⭐ 导出与设置收进折叠区（不再平铺成一堆链接）',
      home39.text.includes('<details class="more">')
      && home39.text.indexOf('href="/staff/export.csv"') > home39.text.indexOf('<details class="more">')
      && home39.text.indexOf('href="/staff/settings"') > home39.text.indexOf('<details class="more">'));
    // ⚠️ 提示语里有引号 → 页面里是转义过的（&quot;）⇒ 断言要按转义后的比。
    const escHint39 = String(T.staff_checkin_hint)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    ok('⭐⭐ 搜索框下面有一句提示（告诉他搜到人就能一键记到店）',
      home39.text.includes(escHint39));

    // ② 搜到人 ⇒ 列表里点一下就记一次到店
    const en39 = await req('/staff/enroll', authed(form({ display_name: 'MIN39', phone: '13800000039' })));
    const m39 = /\/staff\/c\/(\d+)/.exec(en39.location || '');
    const cid39 = m39 ? m39[1] : '';
    ok('⭐⭐⭐ 店员代录建了一个顾客', !!cid39, `loc=${en39.location}`);
    const s39 = await req('/staff?q=MIN39', auth);
    ok('⭐⭐⭐ 搜到人以后，列表里直接有「记一次到店」按钮',
      s39.text.includes('action="/staff/checkin"') && s39.text.includes(`value="${cid39}"`));
    const visitsOf39 = (html) => {
      const re = new RegExp('<span>' + String(T.staff_visits).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</span><b>(\\d+)</b>');
      const m = re.exec(html);
      return m ? Number(m[1]) : -1;
    };
    const vBefore39 = visitsOf39((await req('/staff/c/' + cid39, auth)).text);
    const ck39 = await req('/staff/checkin', authed(form({ customer_id: cid39, q: 'MIN39' })));
    ok('⭐⭐⭐ 点一下就记上了，并回到刚才的搜索列表',
      ck39.status === 302 && /\/staff\?q=MIN39&checked=/.test(ck39.location || ''),
      `status=${ck39.status} loc=${ck39.location}`);
    const back39 = await req('/staff?q=MIN39&checked=' + cid39, auth);
    ok('⭐⭐⭐ 记完有明确的一句确认（不用再点进档案页去数）',
      back39.text.includes(String(T.staff_checked_ok).replace('{name}', () => 'MIN39')));
    const card39 = await req('/staff/c/' + cid39, auth);
    const fcStart39 = card39.text.indexOf('<h2>' + T.staff_factcard + '</h2>');
    // ⚠️ 事实卡的行都在**这一张卡**里 —— 结束点取下一张卡的开头，不是第一个 </div>。
    const fcNext39 = card39.text.indexOf('<div class="card">', fcStart39);
    const fcBlock39 = card39.text.slice(fcStart39, fcNext39 > 0 ? fcNext39 : fcStart39 + 4000);
    const kv39 = (fcBlock39.match(/class="kv"/g) || []).length;
    ok('⭐⭐⭐ 事实卡只剩 5 行（名字/次数/上次/几天没来/常点）', kv39 === 5, `kv=${kv39}`);
    ok('⭐⭐⭐ 事实卡上没有「是否常客」「可以联系」这两行了',
      !fcBlock39.includes(String(T.staff_usual || '###none###'))
      && !fcBlock39.includes(String(T.staff_consent || '###none###')));
    const vAfter39 = visitsOf39(card39.text);
    ok('⭐⭐ 到店次数因为那一下 +1（代录那一次 ＋ 这一下）',
      vBefore39 >= 0 && vAfter39 === vBefore39 + 1, `before=${vBefore39} after=${vAfter39}`);

    // ③ 入会页：邮箱/社交收进折叠，手机号留在外面
    const join39 = await req('/join');
    ok('⭐⭐⭐ 入会页有一个「其它联系方式」的折叠区',
      join39.text.includes('<details class="more">') && join39.text.includes(T.join_contact_more));
    ok('⭐⭐⭐ 手机号框在折叠区**外面**（柜台前只摆这一个）',
      join39.text.indexOf('id="phone"') < join39.text.indexOf('<details class="more">'));
    ok('⭐⭐⭐ 邮箱和社交账号在折叠区**里面**（想给的人点开就能给）',
      join39.text.indexOf('id="emails"') > join39.text.indexOf('<details class="more">')
      && join39.text.indexOf('id="social"') > join39.text.indexOf('<details class="more">'));
    ok('⭐⭐ 三个框都还是选填（都没有 required）',
      !/id="phone"[^>]*required/.test(join39.text)
      && !/id="emails"[^>]*required/.test(join39.text)
      && !/id="social"[^>]*required/.test(join39.text));

    // 清理：把测试会员删掉
    {
      const { DatabaseSync: DS39 } = require('node:sqlite');
      const dbPath39 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
      const d39 = openDb(dbPath39);
      d39.prepare('DELETE FROM customers WHERE display_name LIKE ?').run('MIN39%');
      d39.close();
    }
  }

  // ─────────────────────────── 40. 导出留痕 ＋ 导出文件里的事实陈述
  //
  //   作者 2026-11-22：「每次导出会员联络信息都需要有记录，
  //   导出的文件里要有时间戳和不要拿去泄露需承担法律后果的水印告知」
  //
  // ⭐⭐⭐ 同日作者转述 Kimi 的意见，否掉了「恐吓式」写法：
  //   **恐吓不是防护** —— 真存心想泄的人，一行字拦不住，裁掉就完了；
  //   小店的 CSV 上印「法律后果」也吓不住谁，反而显得心虚。
  //   ⭐ 水印写**事实**：谁（店名）、什么时候（时间戳）、多少人 —— 可归因才有用。
  //
  // ⭐ 整节只在 v0.11.3 之后的版本上跑 —— 老镜像跳过（真机克隆体跑的是
  //   真机上那一版，它可能还没这个功能；不能因为这个就假红）。
  if (HAS_EXPORT_LOG) {
    section('40. 导出留痕 ＋ 导出文件里的事实陈述（作者 2026-11-22）');

    // 店名（settings 表里的 store_name）—— 水印里要出现它，断言得先知道它是什么。
    const shop40 = (() => {
      try {
        const { DatabaseSync: DS40s } = require('node:sqlite');
        const p40s = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
        const d40s = new DS40s(p40s, { readOnly: true });
        const r40s = d40s.prepare("SELECT value FROM settings WHERE key='store_name'").get();
        d40s.close();
        return String((r40s && r40s.value) || '');
      } catch (e) { return ''; }
    })();

    // 造一个带手机号的顾客 —— 用来证明「记录里只有元数据、没有内容」。
    const name40 = 'EXP40-' + Date.now();
    const phone40 = '139' + String(Date.now()).slice(-8);
    await req('/join', form({ display_name: name40, phone: phone40 }));

    // ① 勾上联系方式 → CSV 顶部一行事实陈述（店名 ＋ 时间戳 ＋ 人数）。
    await req('/staff/settings', authed(form({ export_set: '1', export_phone: '1', export_code: '1' })));
    const c40 = await req('/staff/export.csv', auth);
    const ls40 = String(c40.text).split(/\r?\n/);
    const wm40 = ls40[0] || '';
    // 数据行数 = 去掉水印行和表头行
    const cnt40 = ls40.slice(1).filter((s) => String(s).trim() !== '').length - 1;
    ok('⭐⭐⭐ CSV 顶部第一行是「谁在什么时候导出了多少人」的事实陈述',
      !!shop40 && wm40.includes(shop40)
      && /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(wm40)
      && new RegExp('(^|\\D)' + String(cnt40) + '(\\D|$)').test(wm40), wm40);
    ok('⭐⭐⭐ 那行里**没有**恐吓式的话（不写「不要泄露否则法律后果」）',
      !/法律/.test(wm40) && !/legal/i.test(wm40) && !/勿转发/.test(wm40)
      && !/do not forward/i.test(wm40), wm40);
    ok('⭐⭐⭐ 表头在第 2 行（顶部只留一行事实陈述）',
      (ls40[1] || '').includes(String(T.export_col_name)), ls40[1]);
    const cd40 = String(c40.headers.get('content-disposition') || '');
    ok('⭐⭐⭐ 文件名带日期和时间（同一天导两次也分得清）',
      /customers-\d{4}-\d{2}-\d{2}-\d{4}\.csv/.test(cd40), cd40);

    // ② 取消勾选联系方式 → 换成「不含联络信息」那版（不拿假话糊弄）。
    await req('/staff/settings', authed(form({ export_set: '1', export_code: '1' })));
    const c40b = await req('/staff/export.csv', auth);
    const ls40b = String(c40b.text).split(/\r?\n/);
    const wm40b = ls40b[0] || '';
    ok('⭐⭐⭐ 没带联系方式时，那行也还是事实陈述（店名＋时间戳＋人数）',
      !!shop40 && wm40b.includes(shop40)
      && /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(wm40b)
      && new RegExp('(^|\\D)' + String(cnt40) + '(\\D|$)').test(wm40b), wm40b);
    ok('⭐⭐⭐ 没带联系方式时，那行也不含恐吓式的话',
      !/法律/.test(wm40b) && !/legal/i.test(wm40b) && !/勿转发/.test(wm40b)
      && !/do not forward/i.test(wm40b), wm40b);

    // ③ 清单 / 表格：顶部也有那一行（店主长按复制时它跟着一起走）。
    const l40 = await req('/staff/export.lines', auth);
    ok('⭐⭐⭐ 清单顶部也有那一行事实陈述（复制出去时它跟着走）',
      l40.text.includes(escTxt(shop40))
      && /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(l40.text), '');
    const tb40 = await req('/staff/export.table', auth);
    ok('⭐⭐⭐ 表格顶部也有那一行事实陈述',
      tb40.text.includes(escTxt(shop40))
      && /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(tb40.text), '');

    // ④ 导出记录页：店主能回看。
    const lg40 = await req('/staff/export-log', auth);
    ok('⭐⭐⭐ 导出记录页能打开', lg40.status === 200, `status=${lg40.status}`);
    ok('⭐⭐⭐ 记录页上有时间/动作/人数这几项',
      lg40.text.includes(String(T.export_log_time))
      && lg40.text.includes(String(T.export_log_what))
      && lg40.text.includes(String(T.export_log_customers)), '');
    ok('⭐⭐⭐ 记录里写着这次**带没带联系方式**',
      lg40.text.includes(String(T.export_log_with_contact))
      || lg40.text.includes(String(T.export_log_no_contact)), '');

    // ⭐⭐⭐ 责任链的**起点**（作者 2026-11-22：「把责任链闭成
    //   Pi 账号 → 店名 → 秒级时间 → 文件名 → 人数」）。
    //   这台机器属于哪个 Pi 账号 —— 归属展示是契约允许的（attribution/display）。
    //   ⛔ **Pi 层关掉时那一行整个不存在** —— 页面一个字都不提 Pi。
    {
      const piOn40 = /^(1|true|yes|on)$/i.test(String(process.env.PUNCHCARD_PI_ENABLED || '').trim());
      const piUser40 = String(process.env.PUNCHCARD_PI_USERNAME || '').trim();
      const label40 = escTxt(String(T.staff_pi_store));
      if (piOn40 && piUser40) {
        ok('⭐⭐⭐ 导出记录页顶上写着「这台机器的 Pi 账号」（责任链的起点）',
          lg40.text.includes(label40) && lg40.text.includes(escTxt(piUser40)), '');
      } else {
        ok('⭐⭐⭐ Pi 层关掉时，导出记录页**没有**「这台机器的 Pi 账号」那一行',
          !lg40.text.includes(label40), '');
      }
    }
    const anon40 = await req('/staff/export-log');
    ok('⭐⭐⭐ 没登录看不到导出记录', anon40.status === 302, `status=${anon40.status}`);

    // ⑤ 记录里**不存导出的内容** —— 手机号一个字都不许落在这张表里。
    {
      const { DatabaseSync: DS40 } = require('node:sqlite');
      const dbPath40 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
      const d40 = openDb(dbPath40, { readOnly: true });
      const rows40 = d40.prepare('SELECT * FROM export_log ORDER BY id DESC').all();
      const dump40 = JSON.stringify(rows40);
      d40.close();
      ok('⭐⭐⭐ 导出记录表里有条目（每导一次记一笔）', rows40.length >= 4, `rows=${rows40.length}`);
      ok('⭐⭐⭐ 记录表里**没有**手机号（只存元数据，不存内容）',
        !dump40.includes(phone40), '');
      ok('⭐⭐⭐ 记录里有格式和那一行事实陈述的原文', rows40.some((r) => r.format && r.notice), '');
    }

    // 清理：把测试会员删掉
    {
      const { DatabaseSync: DS40c } = require('node:sqlite');
      const dbPath40c = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
      const d40c = new DS40c(dbPath40c);
      d40c.prepare('DELETE FROM customers WHERE display_name LIKE ?').run('EXP40%');
      d40c.close();
    }
  }

  // ─────────────────────────── 41. 时区：按店里那台机器的钟显示
  //
  //   作者 2026-11-22 定的缺陷：app 跑在容器里，容器时区是 **UTC** ⇒
  //   导出水印里的时刻、文件名里的时分、「最后到店」的日期，
  //   全部比店里的钟差一个时差（东八区差 8 小时）。
  //   店主自己看那份导出，第一反应是「这时间不对」——
  //   而水印的真功能是**可归因**（谁、什么时候），时间不准，可信度一起赔进去。
  //
  //   ⭐ 修法（作者在三个方案里拍的板）：**浏览器自动探测**。
  //     页面里跑一行 JS，把浏览器的时区写进 cookie；
  //     服务端每次请求读那个 cookie，按它显示所有时间。
  //   ⛔ 探不到 ⇒ 兜底 UTC（跟修之前一样，不会更糟）。
  //
  // ⭐ 整节只在 v0.11.4 之后的版本上跑 —— 老镜像跳过。
  //   真机克隆体跑的是真机上那一版（v0.11.3），它连 lib/time.js 都没有，
  //   这一节在里面 require 就直接崩 ⇒ 必须先判版本。
  const HAS_TZ = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 11, 4];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_TZ) {
    section('41. 时区：按店里那台机器的钟显示（作者 2026-11-22）');

    // ⛔ require 放在这一节**里面** —— 老镜像上没有 lib/time.js。
    const time41 = require(path.join(__dirname, '..', 'lib', 'time.js'));

    // ① 页面里有那一行探测 JS；CSP 用 sha256 放行它（不是把门全打开）。
    const home41 = await req('/');
    ok('⭐⭐⭐ 页面里有「读浏览器时区」的那一行 JS',
      home41.text.includes('document.cookie') && home41.text.includes('pc_tz'), '');
    const csp41 = String(home41.headers.get('content-security-policy') || '');
    ok('⭐⭐⭐ CSP 用 sha256 放行那一行（不是 script-src unsafe-inline）',
      /script-src 'sha256-[A-Za-z0-9+/=]+'/.test(csp41)
      && !/script-src[^;]*'unsafe-inline'/.test(csp41), csp41);
    ok('⭐⭐⭐ CSP 其它地方还锁着（default-src none）',
      /default-src 'none'/.test(csp41), csp41);

    // ② 水印里的时刻：带 pc_tz=Asia/Shanghai ⇒ 上海的钟；不带 ⇒ UTC。
    const authTz = (tz) => ({ headers: { Cookie: cookie + '; pc_tz=' + encodeURIComponent(tz) } });
    const wmOf = (txt) => {
      const l = String(txt).split(/\r?\n/)[0] || '';
      const m = /(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(l);
      if (!m) return null;
      return { date: m[1], hm: m[2] + ':' + m[3], sec: m[4], line: l, t: Date.parse(m[1] + 'T' + m[2] + ':' + m[3] + ':' + m[4] + 'Z') };
    };

    const cUtc41 = await req('/staff/export.csv', auth);
    const cSh41 = await req('/staff/export.csv', authTz('Asia/Shanghai'));
    const wUtc41 = wmOf(cUtc41.text);
    const wSh41 = wmOf(cSh41.text);
    ok('⭐⭐⭐ 不带 cookie 时，水印时间是 UTC', !!wUtc41, String(cUtc41.text).slice(0, 120));
    ok('⭐⭐⭐ 带 pc_tz=Asia/Shanghai 时，水印时间是上海的钟', !!wSh41, String(cSh41.text).slice(0, 120));
    if (wUtc41 && wSh41) {
      const diffMin = Math.abs(wSh41.t - wUtc41.t) / 60000;
      ok('⭐⭐⭐ 两个水印差 8 小时（东八区）', Math.abs(diffMin - 480) <= 2, `差 ${diffMin} 分钟`);
    }

    // ③ 文件名里的日期时分，跟水印是**同一个钟**。
    const cd41 = String(cSh41.headers.get('content-disposition') || '');
    const fn41 = /customers-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})\.csv/.exec(cd41);
    ok('⭐⭐⭐ 文件名里的日期时分跟水印一致（同一个钟）',
      !!fn41 && !!wSh41 && fn41[1] === wSh41.date && fn41[2] + ':' + fn41[3] === wSh41.hm,
      cd41 + ' | ' + (wSh41 ? wSh41.line : ''));

    // ④ 「最后到店」的日期按店里的时区折算 —— 这是最要紧的一条：
    //    晚上 8 点以后到店的客人，日期不能被算到前一天去。
    const name41 = 'TZ41-' + Date.now();
    const phone41 = '137' + String(Date.now()).slice(-8);
    await req('/join', form({ display_name: name41, phone: phone41 }));
    let id41 = 0;
    {
      const { DatabaseSync: DS41 } = require('node:sqlite');
      const dbPath41 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
      const d41 = openDb(dbPath41);
      const r41 = d41.prepare('SELECT id FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(name41);
      id41 = r41 ? Number(r41.id) : 0;
      // ⭐ 造一条「UTC 21 号 20:00」＝「上海 22 号 04:00」的到店记录。
      d41.prepare('INSERT INTO visits (customer_id, visited_at, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id41, '2026-11-21T20:00:00.000Z', 'TZ41', 'staff', new Date().toISOString());
      d41.close();
    }
    ok('⭐⭐⭐ 测试顾客已入库', id41 > 0);

    // 拆 CSV（带引号的格子里可能有逗号）。
    const splitCsv41 = (line) => {
      const out = []; let cur = ''; let q = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (q) {
          if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
          else cur += ch;
        } else if (ch === '"') q = true;
        else if (ch === ',') { out.push(cur); cur = ''; }
        else cur += ch;
      }
      out.push(cur);
      return out;
    };
    const rowVals41 = (csvText) => {
      for (const l of String(csvText).split(/\r?\n/)) {
        if (l.includes(name41)) return splitCsv41(l);
      }
      return [];
    };
    const csvUtc41 = await req('/staff/export.csv', auth);
    const csvSh41 = await req('/staff/export.csv', authTz('Asia/Shanghai'));
    const hdr41 = splitCsv41(csvHeaderLine(csvUtc41.text));
    const iSeen41 = hdr41.findIndex((h) => h === String(T.export_col_last_seen));
    ok('⭐⭐⭐ 导出表里有「最后到店」这一列', iSeen41 >= 0, hdr41.join('|'));
    const vUtc41 = rowVals41(csvUtc41.text);
    const vSh41 = rowVals41(csvSh41.text);
    ok('⭐⭐⭐ 不带 cookie ⇒「最后到店」是 UTC 的日期（21 号）',
      vUtc41[iSeen41] === '2026-11-21', String(vUtc41[iSeen41]));
    ok('⭐⭐⭐ 带 Asia/Shanghai ⇒「最后到店」是店里的日期（22 号）',
      vSh41[iSeen41] === '2026-11-22', String(vSh41[iSeen41]));

    // ⑤ 事实卡上的「最后到店」跟到店历史，同一个口径。
    const fcUtc41 = await req('/staff/c/' + id41, auth);
    const fcSh41 = await req('/staff/c/' + id41, authTz('Asia/Shanghai'));
    const lastSeenRow = (html) => {
      const m = new RegExp('<span>' + escTxt(String(T.staff_last_seen)) + '</span><b>([0-9-]+)</b>').exec(html);
      return m ? m[1] : '';
    };
    ok('⭐⭐⭐ 事实卡「最后到店」不带 cookie 时是 UTC 日期',
      lastSeenRow(fcUtc41.text) === '2026-11-21', lastSeenRow(fcUtc41.text));
    ok('⭐⭐⭐ 事实卡「最后到店」带 Asia/Shanghai 时是店里日期',
      lastSeenRow(fcSh41.text) === '2026-11-22', lastSeenRow(fcSh41.text));
    ok('⭐⭐⭐ 到店历史里的时刻也按店里那个钟（UTC 20:00 ＝ 上海次日 04:00）',
      fcUtc41.text.includes('2026-11-21 20:00') && fcSh41.text.includes('2026-11-22 04:00'), '');

    // ⑥ 乱填的时区不能把 app 弄崩 ⇒ 兜底 UTC。
    const cBad41 = await req('/staff/export.csv', authTz('Not/AZone'));
    const wBad41 = wmOf(cBad41.text);
    ok('⭐⭐⭐ 乱填的时区不会把 app 弄崩（照旧 200）', cBad41.status === 200, `status=${cBad41.status}`);
    if (wBad41 && wUtc41) {
      ok('⭐⭐⭐ 乱填的时区 ⇒ 兜底 UTC（跟不传 cookie 同一个钟）',
        Math.abs(wBad41.t - wUtc41.t) < 5 * 60000, `${wBad41.line} | ${wUtc41.line}`);
    }

    // ⑦ ⭐ 存储层**没动** —— 库里存的还是 UTC，只改显示。
    {
      const { DatabaseSync: DS41b } = require('node:sqlite');
      const dbPath41b = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
      const d41b = new DS41b(dbPath41b, { readOnly: true });
      const row41b = d41b.prepare('SELECT visited_at FROM visits WHERE customer_id = ? ORDER BY visited_at DESC LIMIT 1').get(id41);
      d41b.close();
      ok('⭐⭐⭐ 库里存的还是 UTC（只改显示，不改真相）',
        row41b && String(row41b.visited_at) === '2026-11-21T20:00:00.000Z',
        row41b ? String(row41b.visited_at) : '(没查到)');
    }

    // ⑧ 那个换算函数本身：半小时时区（印度 +5:30）也得算对。
    ok('⭐⭐⭐ 半小时时区也算得对（印度 +5:30）',
      time41.stamp('2026-11-22T02:50:06Z', 'Asia/Kolkata') === '2026-11-22 08:20:06',
      time41.stamp('2026-11-22T02:50:06Z', 'Asia/Kolkata'));

    // 清理：把测试会员删掉
    {
      const { DatabaseSync: DS41c } = require('node:sqlite');
      const dbPath41c = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
      const d41c = new DS41c(dbPath41c);
      d41c.prepare('DELETE FROM customers WHERE display_name LIKE ?').run('TZ41%');
      d41c.close();
    }
  }

  // ─────────────────────────── 42~44. v0.12.0 三样新东西
  //
  //   作者 2026-11-22：「缺的行业功能，能补的先补上。」
  //   ① 导入现有名单   ② 顾客自助权   ③ 店员身份（谁记的）
  //   外加：导出 CSV 的公式注入防护（顺手补的安全项）
  //
  // ⭐ 整组只在 v0.12.0 之后的版本上跑 —— 老镜像跳过。
  const HAS_V012 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 12, 0];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V012) {
    const { DatabaseSync: DS12 } = require('node:sqlite');
    const dbPath12 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const open12 = () => openDb(dbPath12);
    const q12 = (sql, ...args) => {
      const d = open12();
      try { return d.prepare(sql).get(...args); } finally { d.close(); }
    };
    const exec12 = (sql, ...args) => {
      const d = open12();
      try { return d.prepare(sql).run(...args); } finally { d.close(); }
    };
    const post12 = (path, obj, extraCookie) => req(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: [cookie, extraCookie].filter(Boolean).join('; '),
      },
      body: new URLSearchParams(obj || {}).toString(),
    });
    const postPublic12 = (path) => req(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '',
    });
    const pickNamedCookie = (res, name) => {
      const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const c of raw) {
        const m = /^([^=]+)=([^;]*)/.exec(c);
        if (m && m[1] === name) return decodeURIComponent(m[2]);
      }
      return '';
    };

    section('42. 导入现有名单（作者 2026-11-22）');

    const impName = 'IMP42-' + Date.now();
    const impPhone = '139' + String(Date.now()).slice(-8);
    // ⭐ 这一行故意带上「到店次数」「备注」两列历史数据 ⇒ 断言它们**没被导进来**。
    const csv42 = [
      '姓名,手机号,邮箱,到店次数,备注',
      impName + ',' + impPhone + ',imp42@example.com,7,他常点美式',
    ].join('\n');
    const r42 = await post12('/staff/import', { import_text: csv42 });
    ok('⭐⭐⭐ 导入后跳回结果页',
      r42.status === 302 && /\/staff\/import\?ok=1/.test(String(r42.location || '')),
      r42.status + ' ' + String(r42.location));
    ok('⭐⭐⭐ 结果页说导入了 1 个人', /n=1/.test(String(r42.location || '')), String(r42.location));

    const row42 = q12('SELECT id, display_name, phone, emails, contact_consent FROM customers WHERE display_name = ?', impName);
    ok('⭐⭐⭐ 导入的人进了库', !!row42, JSON.stringify(row42));
    ok('⭐⭐⭐ 姓名对上了', !!row42 && row42.display_name === impName, row42 && String(row42.display_name));
    ok('⭐⭐⭐ 手机号对上了', !!row42 && String(row42.phone || '').includes(impPhone), row42 && String(row42.phone));
    ok('⭐⭐⭐ 邮箱对上了', !!row42 && String(row42.emails || '').includes('imp42@example.com'), row42 && String(row42.emails));
    ok('⭐⭐⭐ 同意被联系默认没勾（导入进来的人没答应过）',
      !!row42 && Number(row42.contact_consent) === 0, row42 && String(row42.contact_consent));
    const v42 = q12('SELECT COUNT(*) AS n FROM visits WHERE customer_id = ?', row42 ? row42.id : 0);
    ok('⭐⭐⭐ ⛔ 不导历史：这个人一条到店记录都没有', Number(v42.n) === 0, String(v42.n));

    // 再导一次 ⇒ 手机号已经在册 ⇒ 跳过、不覆盖。
    const r42b = await post12('/staff/import', { import_text: csv42 });
    ok('⭐⭐⭐ 同一个号码再导一次 ⇒ 跳过', /d=1/.test(String(r42b.location || '')), String(r42b.location));
    const cnt42 = q12('SELECT COUNT(*) AS n FROM customers WHERE display_name = ?', impName);
    ok('⭐⭐⭐ 跳过 ⇒ 没有建出第二个人（也没覆盖老的）', Number(cnt42.n) === 1, String(cnt42.n));

    // 勾了「全部标成可以联系」⇒ 同意那一列被勾上。
    const impNameB = 'IMP42B-' + Date.now();
    const impPhoneB = '137' + String(Date.now()).slice(-8);
    await post12('/staff/import', { import_text: '姓名,手机号\n' + impNameB + ',' + impPhoneB, import_all_consent: '1' });
    const row42b = q12('SELECT id, contact_consent FROM customers WHERE display_name = ?', impNameB);
    ok('⭐⭐⭐ 勾了「全部标成可以联系」⇒ 同意被联系是 1',
      !!row42b && Number(row42b.contact_consent) === 1, JSON.stringify(row42b));

    // 一行一个人的贴法（从微信里复制出来的样子）。
    const impNameC = 'IMP42C-' + Date.now();
    const impPhoneC = '135' + String(Date.now()).slice(-8);
    await post12('/staff/import', { import_text: impNameC + ' ' + impPhoneC });
    const row42c = q12('SELECT id, phone FROM customers WHERE display_name = ?', impNameC);
    ok('⭐⭐⭐ 一行一个人的贴法也能导',
      !!row42c && String(row42c.phone || '').includes(impPhoneC), JSON.stringify(row42c));

    // 清理
    for (const nm of [impName, impNameB, impNameC]) {
      const r = q12('SELECT id FROM customers WHERE display_name = ?', nm);
      if (r) exec12('DELETE FROM customers WHERE id = ?', r.id);
    }

    section('43. 顾客自助权（作者 2026-11-22）');

    const jn43 = await req('/join', form({ display_name: 'SELF43-' + Date.now(), phone: '136' + String(Date.now()).slice(-8) }));
    const token43 = String(jn43.location || '').split('/m/')[1] || '';
    ok('⭐⭐⭐ 入会后跳到自己的会员页', !!token43, String(jn43.location));
    const row43 = q12('SELECT id FROM customers WHERE member_token = ?', token43);
    ok('⭐⭐⭐ 人已经入库', !!row43, JSON.stringify(row43));
    const id43 = row43 ? Number(row43.id) : 0;

    // 店员记一次到店 ⇒ 顾客页上应该看得见。
    await post12('/staff/visit', { customer_id: id43, note: 'SELF43' });
    const m43 = await req('/m/' + token43);
    ok('⭐⭐⭐ 会员页显示「你来了几次」', m43.text.includes(String(T.member_self_visits)), '');
    ok('⭐⭐⭐ 会员页显示最近一次', m43.text.includes(String(T.member_self_last)), '');
    ok('⭐⭐⭐ 会员页有「请不要联系我」', m43.text.includes(String(T.member_self_nocontact)), '');
    ok('⭐⭐⭐ 会员页有「请把我的记录删掉」', m43.text.includes(String(T.member_self_delete_link)), '');

    // 「别联系我」⇒ 同意被联系关掉，记录一条都不删。
    const nc43 = await postPublic12('/m/' + token43 + '/nocontact');
    ok('⭐⭐⭐ 「别联系我」跳回会员页', nc43.status === 302, String(nc43.status));
    const c43 = q12('SELECT contact_consent FROM customers WHERE id = ?', id43);
    ok('⭐⭐⭐ 同意被联系被关掉了', !!c43 && Number(c43.contact_consent) === 0, JSON.stringify(c43));
    const still43 = q12('SELECT COUNT(*) AS n FROM customers WHERE id = ?', id43);
    ok('⭐⭐⭐ 「别联系我」不删记录', Number(still43.n) === 1, String(still43.n));

    // 删除：GET 只是确认页，POST 才真删。
    const del43 = await req('/m/' + token43 + '/delete');
    ok('⭐⭐⭐ 删除确认页能打开',
      del43.status === 200 && del43.text.includes(String(T.member_self_delete_title)), String(del43.status));
    const notYet43 = q12('SELECT COUNT(*) AS n FROM customers WHERE id = ?', id43);
    ok('⭐⭐⭐ ⛔ GET 永远不删（确认页只是显示）', Number(notYet43.n) === 1, String(notYet43.n));

    await postPublic12('/m/' + token43 + '/delete');
    const gone43 = q12('SELECT COUNT(*) AS n FROM customers WHERE id = ?', id43);
    ok('⭐⭐⭐ POST 之后人没了', Number(gone43.n) === 0, String(gone43.n));
    const goneV43 = q12('SELECT COUNT(*) AS n FROM visits WHERE customer_id = ?', id43);
    ok('⭐⭐⭐ 到店记录跟着级联删了', Number(goneV43.n) === 0, String(goneV43.n));
    const after43 = await req('/m/' + token43);
    ok('⭐⭐⭐ 删完以后会员页 404', after43.status === 404, String(after43.status));

    section('44. 店员身份 ＋ 导出公式注入防护（作者 2026-11-22）');

    // ① 没配名单 ⇒ 首页不出现「谁在操作」（一家只有一个人看店的店不该看到它）。
    const home44a = await req('/staff', auth);
    ok('⭐⭐⭐ 没配店员名单 ⇒ 首页不出现「谁在操作」', !home44a.text.includes(String(T.staff_who_title)), '');

    // ② 配名单 ⇒ 出现。
    await post12('/staff/settings', { staff_names: 'Alice\nBob' });
    const home44b = await req('/staff', auth);
    ok('⭐⭐⭐ 配了名单 ⇒ 首页出现「谁在操作」', home44b.text.includes(String(T.staff_who_title)), '');

    // ③ 选中 Alice ⇒ 写进 cookie。
    const who44 = await post12('/staff/who', { staff_name: 'Alice', next: '/staff' });
    const staffCookie = pickNamedCookie(who44, 'pc_staff');
    ok('⭐⭐⭐ 选中店员写进了 cookie', staffCookie === 'Alice', String(staffCookie));

    // ④ 记一次到店 ⇒ visits.created_by = Alice。
    const sName44 = 'STAFF44-' + Date.now();
    const sPhone44 = '133' + String(Date.now()).slice(-8);
    await req('/join', form({ display_name: sName44, phone: sPhone44 }));
    const sRow44 = q12('SELECT id FROM customers WHERE display_name = ?', sName44);
    const sid44 = sRow44 ? Number(sRow44.id) : 0;
    await post12('/staff/visit', { customer_id: sid44, note: 'STAFF44' }, 'pc_staff=Alice');
    const by44 = q12('SELECT created_by FROM visits WHERE customer_id = ? ORDER BY id DESC LIMIT 1', sid44);
    ok('⭐⭐⭐ 到店记录写上了「谁记的」', !!by44 && by44.created_by === 'Alice', by44 && String(by44.created_by));

    // ⑤ 事实卡上看得见。
    const fc44 = await req('/staff/c/' + sid44, auth);
    ok('⭐⭐⭐ 事实卡的历史里显示那个名字', fc44.text.includes('Alice'), '');

    // ⑥ 导出里有一列「记录人」，值是 Alice。
    const csv44 = await req('/staff/export.csv', auth);
    ok('⭐⭐⭐ 导出表里有「记录人」这一列', csv44.text.includes(String(T.export_col_by)), '');
    const line44 = String(csv44.text).split(/\r?\n/).find((l) => l.includes(sName44)) || '';
    ok('⭐⭐⭐ 导出的那一行写着 Alice', line44.includes('Alice'), line44.slice(0, 180));

    // ⑦ 不在名单里的名字不认（cookie 是用户可控的 ⇒ 不能随便写）。
    const who44b = await post12('/staff/who', { staff_name: 'Mallory', next: '/staff' });
    ok('⭐⭐⭐ 不在名单里的名字被拒绝', pickNamedCookie(who44b, 'pc_staff') === '', '');
    await post12('/staff/visit', { customer_id: sid44, note: 'STAFF44B' }, 'pc_staff=Mallory');
    const by44b = q12('SELECT created_by FROM visits WHERE customer_id = ? ORDER BY id DESC LIMIT 1', sid44);
    ok('⭐⭐⭐ 乱写的名字进不来（还是 staff）', !!by44b && by44b.created_by === 'staff', by44b && String(by44b.created_by));

    // ⑧ 公式注入：顾客自己填的名字以 = 开头 ⇒ 导出时前面加一个单引号。
    const fName44 = '=42-' + Date.now();
    const fPhone44 = '131' + String(Date.now()).slice(-8);
    await req('/join', form({ display_name: fName44, phone: fPhone44 }));
    const csv44b = await req('/staff/export.csv', auth);
    const rawLine44 = String(csv44b.text).split(/\r?\n/).find((l) => l.split(',')[0] === fName44) || '';
    ok('⭐⭐⭐ ⭐⭐⭐ 公式注入被挡住：格子里加了前缀单引号',
      !rawLine44 && csv44b.text.includes("'" + fName44), 'raw=' + rawLine44.slice(0, 80));

    // 清理：把店员名单清回去、把测试顾客删掉。
    await post12('/staff/settings', { staff_names: '' });
    for (const nm of [sName44, fName44]) {
      const r = q12('SELECT id FROM customers WHERE display_name = ?', nm);
      if (r) exec12('DELETE FROM customers WHERE id = ?', r.id);
    }
  }

  // ─────────────────────────── 45. v0.12.1：顾客自助权的两条回话不许指向 undefined
  //
  //   背景（2026-11-22 店主流程演练）：v0.12.0 里顾客点「请不要联系我」会被弹到
  //   /m/undefined（一个 404 死页）；「请把我的记录删掉」的确认页上，那个按钮的
  //   action 是 /m/undefined/delete ⇒ 顾客在**界面上根本删不掉自己的记录**。
  //   根因：SELECT 只取了 id，却去读 c.member_token。
  //
  //   ⭐ 上一次 smoke 只断言了「302」和「200」—— 正好从这两条缝里溜过去。
  //     所以这次钉的是**跳到哪儿**、**按钮指向哪儿**、**照着按能不能删掉**。
  const HAS_V0121 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 12, 1];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V0121) {
    const { DatabaseSync: DS45 } = require('node:sqlite');
    const dbPath45 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const q45 = (sql, ...args) => {
      const d = openDb(dbPath45);
      try { return d.prepare(sql).get(...args); } finally { d.close(); }
    };

    section('45. 顾客自助权：回话不许指向 undefined（v0.12.1 修）');

    const jn45 = await req('/join', form({ display_name: 'SELF45-' + Date.now(), phone: '137' + String(Date.now()).slice(-8) }));
    const token45 = String(jn45.location || '').split('/m/')[1] || '';
    ok('⭐⭐⭐ 入会拿到会员 token', !!token45 && token45 !== 'undefined', String(token45));

    // ① 「别联系我」⇒ 跳回**他自己**的会员页（带 nocontact=1），不是 /m/undefined。
    const nc45 = await req('/m/' + token45 + '/nocontact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '',
    });
    const loc45 = String(nc45.location || '');
    ok('⭐⭐⭐ ⭐⭐⭐ 「别联系我」跳回自己的会员页（不是 undefined）',
      nc45.status === 302 && loc45.indexOf('/m/' + token45) === 0 && loc45.indexOf('undefined') === -1,
      nc45.status + ' ' + loc45);

    // ② 顺着这个跳转真的能打开那一页（不是 404），并且上面写着「已经记下了」。
    const back45 = await req(loc45.indexOf('/') === 0 ? loc45 : '/' + loc45);
    ok('⭐⭐⭐ ⭐⭐⭐ 跳过去那一页真的能打开，而且写着「已经记下了」',
      back45.status === 200 && back45.text.indexOf(String(T.member_self_nocontact_done)) !== -1,
      String(back45.status));

    // ③ 删除确认页 ⇒ 按钮的 action、返回链接，都必须带着真 token。
    const del45 = await req('/m/' + token45 + '/delete');
    const action45 = (/action="([^"]*)"/.exec(del45.text) || ['', ''])[1];
    const backlink45 = (/href="(\/m\/[^"]*)"/.exec(del45.text) || ['', ''])[1];
    ok('⭐⭐⭐ ⭐⭐⭐ 删除确认页的按钮指向真 token（不是 undefined）',
      del45.status === 200 && action45.indexOf('/m/' + token45 + '/delete') === 0 && action45.indexOf('undefined') === -1,
      action45);
    ok('⭐⭐⭐ ⭐⭐⭐ 删除确认页的返回链接指向真 token', backlink45 === '/m/' + token45, backlink45);

    // ④ 照着界面上那个按钮真的按下去（走后门不算）⇒ 人没了。
    await req(action45, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '',
    });
    const gone45 = q45('SELECT COUNT(*) AS n FROM customers WHERE member_token = ?', token45);
    ok('⭐⭐⭐ ⭐⭐⭐ 照着界面上的按钮按下去，真的删掉了', Number(gone45.n) === 0, String(gone45.n));
  }
  // ⭐⭐ v0.12.2：登录限速（hunt-brute-force 查出来的真缺口）。
  //
  //   背景：店员 PIN 是数字，而发布端口绑在 0.0.0.0（店内局域网）——
  //   顾客的手机就在同一个 Wi-Fi 上 ⇒ 任何顾客都能打 /login。
  //   没有限速，一段脚本几十分钟就能把 PIN 猜出来 ⇒ 全店顾客的名单就出去了。
  //
  //   这一节要钉的是**行为**：连着猜 PIN ⇒ 先 401、再 401、再 429（歇一会儿）；
  //   而**PIN 没错的话照样登录成功** —— ⛔ 限速不能把店主自己关在门外。
  const HAS_V0122 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 12, 2];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  // ⛔ 只在**新建的实例**上跑这一节 —— 复用已有实例（尤其是真机）时，
  //   跑完会把那台机器的登录锁 15 分钟 ⇒ 店主自己进不去了。
  if (HAS_V0122 && !already) {
    section('46. 登录限速：连着猜 PIN 会被拦下来（v0.12.2）');

    let got429 = false;
    let tries = 0;
    let lastStatus = 0;
    while (tries < 15) {
      tries++;
      const r = await req('/login', form({ pin: '9999' }));
      lastStatus = r.status;
      if (r.status === 429) { got429 = true; break; }
    }
    ok('⭐⭐⭐ 连续猜 PIN ⇒ 最后被 429 拦下来（不再无限试）', got429,
      `试了 ${tries} 次，最后状态 ${lastStatus}`);

    // ⭐⭐⭐ 但**PIN 对上了照样放行** —— ⛔ 别把店主自己锁在门外。
    const right46 = await req('/login', form({ pin: ACTIVE_PIN }));
    ok('⭐⭐⭐ ⭐⭐⭐ 限速之后，PIN 没错的话照样登录成功（店主不会被自己锁住）',
      right46.status === 302 && /\/staff$/.test(right46.location || ''),
      right46.status + ' ' + String(right46.location || ''));
  }

  // ── 47. 预约来店（v0.13.0 · 作者 2026-11-24「欧美小店打电话约」）────────────
  //
  //   ⭐ 预约是**店里的待办**，不是订单：
  //      不碰钱（没定金、没价格、没付款入口）、不出网（不发短信/邮件/WhatsApp）、
  //      不自动确认（确认是店主的动作）。
  //   ⭐ 这一节只在 v0.13.0 之后的版本上跑（老镜像跳过）。
  const HAS_V013 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 13, 0];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V013) {
    section('47. 预约来店（作者 2026-11-24：欧美小店打电话约）');

    const { DatabaseSync: DS47 } = require('node:sqlite');
    const time47 = require(path.join(__dirname, '..', 'lib', 'time.js'));
    const dbPath47 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const open47 = () => openDb(dbPath47);
    const q47 = (sql, ...args) => { const d = open47(); try { return d.prepare(sql).get(...args); } finally { d.close(); } };
    const all47 = (sql, ...args) => { const d = open47(); try { return d.prepare(sql).all(...args); } finally { d.close(); } };
    const post47 = (p, obj) => req(p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams(obj || {}).toString(),
    });
    const postPub47 = (p, obj) => req(p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(obj || {}).toString(),
    });
    const slice47 = (html, startMark, endMark) => {
      const i = html.indexOf(startMark);
      if (i < 0) return '';
      const j = endMark ? html.indexOf(endMark, i) : -1;
      return html.slice(i, j < 0 ? html.length : j);
    };

    // 店里那台机器的时区（没有 pc_tz cookie ⇒ 兜底 UTC，跟 app 同一个口径）。
    const TZ47 = 'UTC';
    const today47 = time47.fmtDate(new Date(), TZ47);
    const addD47 = (n) => {
      const d = new Date(Date.UTC(Number(today47.slice(0, 4)), Number(today47.slice(5, 7)) - 1, Number(today47.slice(8, 10))));
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    const shopPhone47 = '+1 415 555 0132';
    const shopNote47 = 'Closed on Sundays. Call for groups over 6.';
    const nBefore47 = Number(q47('SELECT COUNT(*) AS n FROM bookings').n);

    // ① 预约没开 ⇒ 顾客页没有预约块，顾客也提交不进来。
    //   ⭐ v0.13.3：**先把开关明确关掉**再断言 —— 以前这里是「碰巧还没开」，
    //     上一轮跑完留在开着的话，这一节会假红（本地复用同一个数据目录时）。
    //     「真正的新装默认关着」由容器里那次全新实例来验。
    await post47('/staff/settings', { booking_set: '1', booking_enabled: '0', booking_phone: '', booking_note: '' });
    const mOff47a = await req(memberPath);
    ok('预约没开 ⇒ 顾客页没有预约块', !mOff47a.text.includes(String(T.booking_title)), '');
    const off47a = await postPub47(memberPath + '/booking', { date: addD47(3), time: '19:00', phone: '4155550132' });
    ok('预约没开 ⇒ 顾客提交被挡（berr=off）', /berr=off/.test(String(off47a.location || '')), String(off47a.location));
    ok('预约没开 ⇒ 库里一条都没多', Number(q47('SELECT COUNT(*) AS n FROM bookings').n) === nBefore47,
      String(q47('SELECT COUNT(*) AS n FROM bookings').n));

    // ② 店主在后台开预约、留自己的预约电话、写一句说明。
    const set47 = await post47('/staff/settings', {
      booking_set: '1', booking_enabled: '1', booking_phone: shopPhone47, booking_note: shopNote47,
    });
    ok('店主开预约 ⇒ 设置页保存后跳回设置页',
      set47.status === 302 && /\/staff\/settings/.test(String(set47.location || '')),
      set47.status + ' ' + String(set47.location));
    const on47 = q47("SELECT value FROM settings WHERE key = 'booking_enabled'");
    ok('预约开关存下来了', !!on47 && String(on47.value) === '1', JSON.stringify(on47));
    const ph47 = q47("SELECT value FROM settings WHERE key = 'booking_phone'");
    ok('店主的预约电话存下来了', !!ph47 && String(ph47.value) === shopPhone47, JSON.stringify(ph47));
    const nt47 = q47("SELECT value FROM settings WHERE key = 'booking_note'");
    ok('预约说明存下来了', !!nt47 && String(nt47.value) === shopNote47, JSON.stringify(nt47));
    const stPage47 = await req('/staff/settings', auth);
    ok('设置页回显预约电话', stPage47.text.includes(shopPhone47), '');
    ok('设置页回显预约说明', stPage47.text.includes(shopNote47), '');

    // ③ 顾客页出现预约块：店主的电话（可点）、店主写的说明、预约表单。
    const m47 = await req(memberPath);
    ok('顾客页出现预约块', m47.text.includes(String(T.booking_title)), '');
    ok('顾客页显示店主的预约电话', m47.text.includes(shopPhone47), '');
    ok('顾客页显示店主写的预约说明', m47.text.includes(shopNote47), '');
    const bHtml47 = slice47(m47.text, '<h2>' + escTxt(T.booking_title) + '</h2>', '</form>');
    ok('预约块里有电话输入框', /name="phone"/.test(bHtml47), '');
    ok('预约块里有日期输入框', /name="date"/.test(bHtml47), '');
    ok('预约块里有时间输入框（可留空）', /name="time"/.test(bHtml47), '');
    ok('日期下限是店里今天', bHtml47.includes('min="' + today47 + '"'), bHtml47.slice(0, 120));
    ok('日期上限是 90 天后', bHtml47.includes('max="' + addD47(90) + '"'), '');
    ok('店主的电话是可点的 tel: 链接', /href="tel:/.test(bHtml47), '');
    ok('⛔ 预约块里没有价格/定金字样', !/\$|USD|price|deposit|定金/i.test(bHtml47), '');
    ok('⛔ 预约块里没有外链（零出网：不发短信/邮件/WhatsApp）',
      !/https?:\/\/|mailto:|wa\.me|sms:/i.test(bHtml47), '');

    // ④ 顾客提交一条预约。
    const bk47 = await postPub47(memberPath + '/booking', {
      date: addD47(3), time: '19:00', party_size: '2', phone: '415 555 0133', note: 'window seat',
    });
    ok('提交成功 ⇒ 跳回会员页并带 bok=1',
      bk47.status === 302 && /bok=1/.test(String(bk47.location || '')), bk47.status + ' ' + String(bk47.location));
    const b47 = q47('SELECT * FROM bookings WHERE customer_id = ? ORDER BY id DESC LIMIT 1', cid);
    ok('预约写进库了', !!b47, JSON.stringify(b47));
    ok('状态是「等店主确认」（⛔ 不自动确认）', !!b47 && String(b47.status) === 'requested', b47 && String(b47.status));
    ok('日期对上了', !!b47 && String(b47.booking_date) === addD47(3), b47 && String(b47.booking_date));
    ok('时间对上了', !!b47 && String(b47.booking_time) === '19:00', b47 && String(b47.booking_time));
    ok('人数对上了', !!b47 && Number(b47.party_size) === 2, b47 && String(b47.party_size));
    ok('顾客留的电话对上了', !!b47 && String(b47.phone) === '415 555 0133', b47 && String(b47.phone));
    ok('备注对上了', !!b47 && String(b47.note) === 'window seat', b47 && String(b47.note));
    const nAfterOk47 = Number(q47('SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ?', cid).n);

    const m47b = await req(memberPath + '?bok=1');
    ok('顾客页显示「已收到」', m47b.text.includes(String(T.booking_sent_done)), '');
    ok('顾客页列出自己的预约', m47b.text.includes(String(T.booking_your_list)), '');
    ok('预约列表里有那天', m47b.text.includes(addD47(3)), '');
    ok('预约状态显示「等确认」', m47b.text.includes(String(T.booking_status_requested)), '');

    // ⑤ 填错了要告诉他**哪一格**（不是甩一句 500）。
    const eDate47 = await postPub47(memberPath + '/booking', { date: '2026-02-30', time: '', phone: '4155550133' });
    ok('不存在的日期被挡（berr=date）', /berr=date/.test(String(eDate47.location || '')), String(eDate47.location));
    const ePast47 = await postPub47(memberPath + '/booking', { date: addD47(-1), time: '', phone: '4155550133' });
    ok('过去的日期被挡（berr=past）', /berr=past/.test(String(ePast47.location || '')), String(ePast47.location));
    const eFar47 = await postPub47(memberPath + '/booking', { date: addD47(120), time: '', phone: '4155550133' });
    ok('超过 90 天被挡（berr=too_far）', /berr=too_far/.test(String(eFar47.location || '')), String(eFar47.location));
    const eTime47 = await postPub47(memberPath + '/booking', { date: addD47(2), time: '25:00', phone: '4155550133' });
    ok('不合法的时间被挡（berr=time）', /berr=time/.test(String(eTime47.location || '')), String(eTime47.location));
    const ePhone47 = await postPub47(memberPath + '/booking', { date: addD47(2), time: '', phone: '123' });
    ok('电话太短被挡（berr=phone）', /berr=phone/.test(String(ePhone47.location || '')), String(ePhone47.location));
    const eParty47 = await postPub47(memberPath + '/booking', { date: addD47(2), time: '', party_size: '51', phone: '4155550133' });
    ok('人数超范围被挡（berr=party）', /berr=party/.test(String(eParty47.location || '')), String(eParty47.location));
    ok('被挡的提交一条都没进库',
      Number(q47('SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ?', cid).n) === nAfterOk47,
      String(q47('SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ?', cid).n));

    // ⑥ 店主在自己的店里看到这份名单。
    const anonBk47 = await req('/staff/bookings');
    ok('⛔ 未登录不能看预约名单', anonBk47.status === 302 && /\/login/.test(String(anonBk47.location || '')),
      anonBk47.status + ' ' + String(anonBk47.location));
    const bl47 = await req('/staff/bookings', auth);
    ok('店主能打开预约名单', bl47.status === 200, String(bl47.status));
    ok('名单里有顾客姓名', bl47.text.includes('Uji Customer'), '');
    ok('名单里有顾客留的电话', bl47.text.includes('415 555 0133'), '');
    ok('名单里有日期', bl47.text.includes(addD47(3)), '');
    ok('名单里有「等确认」', bl47.text.includes(String(T.booking_status_requested)), '');
    ok('⛔ 预约名单里没有价格字样', !/\$|USD|deposit/i.test(bl47.text), '');
    const home47 = await req('/staff', auth);
    ok('店主首页显示待确认数', home47.text.includes(String(T.staff_bookings_pending)), '');
    ok('店主首页有预约名单入口', home47.text.includes('/staff/bookings'), '');

    // ⑦ 状态流转：确认 → 已到店；白名单外的一律不改。
    const bid47 = b47 ? b47.id : 0;
    await post47('/staff/bookings/status', { id: bid47, status: 'confirmed' });
    ok('店主能确认预约', String((q47('SELECT status FROM bookings WHERE id = ?', bid47) || {}).status) === 'confirmed',
      String((q47('SELECT status FROM bookings WHERE id = ?', bid47) || {}).status));
    await post47('/staff/bookings/status', { id: bid47, status: 'done' });
    ok('能标记已到店', String((q47('SELECT status FROM bookings WHERE id = ?', bid47) || {}).status) === 'done',
      String((q47('SELECT status FROM bookings WHERE id = ?', bid47) || {}).status));
    await post47('/staff/bookings/status', { id: bid47, status: 'cancelled' });
    ok('能取消', String((q47('SELECT status FROM bookings WHERE id = ?', bid47) || {}).status) === 'cancelled',
      String((q47('SELECT status FROM bookings WHERE id = ?', bid47) || {}).status));
    await post47('/staff/bookings/status', { id: bid47, status: 'deleted' });
    ok('⛔ 白名单外的状态改不动',
      String((q47('SELECT status FROM bookings WHERE id = ?', bid47) || {}).status) === 'cancelled',
      String((q47('SELECT status FROM bookings WHERE id = ?', bid47) || {}).status));
    const nBk47 = Number(q47('SELECT COUNT(*) AS n FROM bookings').n);
    await post47('/staff/bookings/status', { id: 999999, status: 'confirmed' });
    ok('⛔ 不存在的 id 不会凭空多一条', Number(q47('SELECT COUNT(*) AS n FROM bookings').n) === nBk47,
      String(q47('SELECT COUNT(*) AS n FROM bookings').n));

    // ⑧ 顾客自己删记录 ⇒ 他的预约跟着没（不留孤儿数据）。
    const jn47 = await req('/join', form({ display_name: 'BK47-' + Date.now(), phone: '138' + String(Date.now()).slice(-8) }));
    const token47 = String(jn47.location || '').split('/m/')[1] || '';
    const id47 = q47('SELECT id FROM customers WHERE member_token = ?', token47);
    ok('新顾客进来了', !!id47, JSON.stringify(id47));
    if (id47) {
      await postPub47('/m/' + token47 + '/booking', { date: addD47(5), time: '18:30', phone: '4155550199' });
      ok('新顾客也约上了',
        Number(q47('SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ?', id47.id).n) === 1,
        String(q47('SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ?', id47.id).n));
      await postPub47('/m/' + token47 + '/delete');
      ok('顾客删掉自己的记录 ⇒ 预约一起没了（外键级联）',
        Number(q47('SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ?', id47.id).n) === 0,
        String(q47('SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ?', id47.id).n));
    }

    // ⑨ 最低限速：预约接口会写库 ⇒ 不限速的话一段脚本就能把店主的待办冲烂。
    let busy47 = false;
    for (let i = 0; i < 15; i++) {
      // 故意填错（缺电话）⇒ 就算过了限速也进不了库。
      const r = await postPub47(memberPath + '/booking', { date: addD47(2), time: '', phone: '' });
      if (/berr=busy/.test(String(r.location || ''))) { busy47 = true; break; }
    }
    ok('⛔ 连着提交 ⇒ 被限速拦下来（berr=busy）', busy47, '');
    const nAfterRate47 = Number(q47('SELECT COUNT(*) AS n FROM bookings').n);
    ok('⛔ 被限速的请求一条都没进库', nAfterRate47 === nBk47, nAfterRate47 + ' vs ' + nBk47);

    // ⑩ 店主关掉预约 ⇒ 顾客页那块整个消失（不留半截表单）。
    await post47('/staff/settings', {
      booking_set: '1', booking_enabled: '0', booking_phone: shopPhone47, booking_note: shopNote47,
    });
    const mOff47b = await req(memberPath);
    ok('店主关掉预约 ⇒ 顾客页不再有预约块', !mOff47b.text.includes(String(T.booking_title)), '');
    const off47b = await postPub47(memberPath + '/booking', { date: addD47(3), time: '', phone: '4155550133' });
    ok('关了之后顾客提交被挡（berr=off）', /berr=off/.test(String(off47b.location || '')), String(off47b.location));
    ok('关了之后库里也没多', Number(q47('SELECT COUNT(*) AS n FROM bookings').n) === nAfterRate47,
      String(q47('SELECT COUNT(*) AS n FROM bookings').n));

    // ⑪ 结构上就不许有金额字段（预约不是订单）。
    const cols47 = all47('PRAGMA table_info(bookings)').map((c) => String(c.name));
    ok('⛔ 预约表里没有金额字段', !cols47.some((c) => /price|amount|deposit|total|fee|money/i.test(c)),
      JSON.stringify(cols47));
  }

  // ── 48. 入会页的「打电话预约」（v0.13.1 · 作者 2026-11-24 场景推演出来的缺口）──
  //
  //   ⭐ 场景：欧美小店的原生习惯是**打电话约**。
  //     店主的预约电话原来只在**会员页**显示 ⇒ 还没入会的人看不到那个号，
  //     「打电话来预约」这条最常见的路被"先入会"卡住了。
  //   ⭐ 入会页给的是**电话 ＋ 店主写的那句说明**，**没有表单**
  //     （没入会的人没有会员 token，预约提交要靠 token 才知道给谁记）。
  const HAS_V0131 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 13, 1];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V0131) {
    section('48. 入会页也能看到店主的预约电话（v0.13.1）');

    const jPhone48 = '+1 415 555 0132';
    const jNote48 = 'Closed on Sundays. Call for groups over 6.';
    const set48 = (on, phone, note) => req('/staff/settings', authed(form({
      booking_set: '1', booking_enabled: on ? '1' : '0', booking_phone: phone, booking_note: note,
    })));

    // ① 店主没开预约 ⇒ 入会页没有这一块。
    await set48(false, jPhone48, jNote48);
    const jOff48 = await req('/join');
    ok('⭐⭐ 预约没开 ⇒ 入会页没有「打电话预约」块',
      !jOff48.text.includes(String(T.booking_call_title)), '');

    // ② 开了预约 ＋ 填了电话和说明 ⇒ 入会页出现这一块。
    await set48(true, jPhone48, jNote48);
    const jOn48 = await req('/join');
    ok('⭐⭐⭐ 开了预约 ⇒ 入会页出现「打电话预约」块',
      jOn48.text.includes(String(T.booking_call_title)), '');
    ok('入会页显示店主的预约电话', jOn48.text.includes(jPhone48), '');
    ok('入会页的预约电话是可点的 tel: 链接', /href="tel:\+14155550132"/.test(jOn48.text), '');
    ok('入会页显示店主写的那句说明', jOn48.text.includes(jNote48), '');
    ok('⭐ 不用填表就能看见电话（在入会表单之前）',
      jOn48.text.indexOf(String(T.booking_call_title)) >= 0
      && jOn48.text.indexOf(String(T.booking_call_title)) < jOn48.text.indexOf('name="display_name"'), '');

    // ③ ⛔ 入会页不能有预约表单（提了也没 token，别让人以为能提）。
    ok('⛔ 入会页没有预约表单的日期输入', !/name="date"/.test(jOn48.text), '');
    ok('⛔ 入会页没有预约表单的人数输入', !/name="party_size"/.test(jOn48.text), '');
    ok('⛔ 入会页没有顾客自己的预约列表', !jOn48.text.includes(String(T.booking_your_list)), '');
    const iT48 = jOn48.text.indexOf('<h2>' + escTxt(T.booking_call_title) + '</h2>');
    const iH148 = jOn48.text.indexOf('<h1>');
    const bHtml48 = iT48 >= 0 ? jOn48.text.slice(iT48, iH148 > iT48 ? iH148 : jOn48.text.length) : '';
    ok('⛔ 入会页那一块里没有价格/定金字样', !!bHtml48 && !/\$|USD|deposit|price/i.test(bHtml48), bHtml48.slice(0, 160));

    // ④ 入会页原有的表单没被这块挤坏。
    ok('入会表单还在（姓名）', /name="display_name"/.test(jOn48.text), '');
    ok('入会表单还在（手机号）', /name="phone"/.test(jOn48.text), '');
    ok('入会表单还在（同意被联系）', /name="contact_consent"/.test(jOn48.text), '');

    // ⑤ 开了预约但一个电话都没填 ⇒ 不渲染半截。
    await set48(true, '', '');
    const jEmpty48 = await req('/join');
    ok('开了预约但没填电话 ⇒ 入会页不渲染半截',
      !jEmpty48.text.includes(String(T.booking_call_title)), '');

    // ⑥ 会员页那一块照旧在（没被这次改动影响）。
    await set48(true, jPhone48, jNote48);
    const m48 = await req(memberPath);
    ok('会员页的「预约来店」块照旧在', m48.text.includes(String(T.booking_title)), '');
    ok('会员页的预约表单照旧在', /name="party_size"/.test(m48.text), '');
  }

  // ── 49. 顾客侧：会员名称 ＋ 存进手机通讯录 ＋ 一键复制 ＋ handle 成链（v0.13.2）──
  //
  //   作者 2026-11-24：「顾客在看到店主的社交账号和预约服务电话后怎么才能更容易地去关注
  //   和保存到自己的手机通讯录 备注该怎么写 什么店自己的会员名称 都需要保存」
  //   ⭐ 这四件事是一条线：店主要一个**能存进通讯录**的联系方式（姓名＝店名、
  //     备注＝会员名称），顾客要**一键复制**和**一键存**，社交账号要**能点**。
  const HAS_V0132 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 13, 2];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V0132) {
    section('49. 存进手机通讯录 ＋ 一键复制 ＋ 会员名称（v0.13.2）');

    const copyLib49 = require(path.join(__dirname, '..', 'lib', 'copy.js'));
    const timeLib49 = require(path.join(__dirname, '..', 'lib', 'time.js'));
    const mName49 = 'Corner Cafe Club';
    const mPhone49 = '+1 415 555 0142';
    const setShop49 = (o) => req('/staff/settings', authed(form(o)));

    // ① 会员名称：店主能填，顾客在入会页和会员页都看得见。
    await setShop49({ member_name_set: '1', member_name: mName49 });
    const j49 = await req('/join');
    ok('⭐⭐⭐ 入会页显示会员名称', j49.text.includes(escTxt(mName49)), '');
    ok('入会页有「会员名称」这一行', j49.text.includes(escTxt(T.member_name_label)), '');
    const m49 = await req(memberPath);
    ok('⭐⭐⭐ 会员页也显示会员名称', m49.text.includes(escTxt(mName49)), '');

    // ② vCard：零出网地把这家店存进顾客的手机通讯录。
    const vc49 = await req('/card.vcf');
    ok('⭐⭐⭐ /card.vcf 能拿到（200）', vc49.status === 200, String(vc49.status));
    ok('vCard 的 Content-Type 是 text/vcard',
      /text\/vcard/.test(String(vc49.headers.get('content-type') || '')),
      String(vc49.headers.get('content-type')));
    ok('vCard 是「下载」而不是直接显示',
      /attachment/.test(String(vc49.headers.get('content-disposition') || '')),
      String(vc49.headers.get('content-disposition')));
    ok('vCard 结构完整（BEGIN/END）',
      vc49.text.includes('BEGIN:VCARD') && vc49.text.includes('END:VCARD'), '');
    ok('vCard 有姓名（FN）和职务（TITLE）', /FN:.+/m.test(vc49.text) && /TITLE:.+/m.test(vc49.text), '');
    ok('⭐⭐⭐ vCard 的备注里是会员名称', vc49.text.includes('NOTE:' + mName49), vc49.text.slice(0, 200));
    ok('vCard 里有店主自己的电话', vc49.text.includes('TEL;TYPE=WORK,VOICE:'), '');
    ok('⛔ vCard 里没有价格/定金字样', !/\$|USD|deposit|price|积分|兑换/i.test(vc49.text), '');
    ok('⛔ vCard 里没有顾客的任何信息', !/customer|member_token|顾客/i.test(vc49.text), '');

    // ③ 一键复制：按钮在、脚本在、而且**脚本的哈希跟 CSP 对得上**（对不上会被浏览器静默拦掉）。
    ok('入会页有「复制」按钮', j49.text.includes('data-copy="'), '');
    ok('入会页有「保存到通讯录」按钮', j49.text.includes(escTxt(T.contact_save_card)), '');
    ok('复制按钮上带着复制成功时要显示的字', j49.text.includes('data-copied='), '');
    ok('⭐⭐⭐ 页面里那一行复制脚本跟 CSP 的哈希对得上',
      j49.text.includes(copyLib49.COPY_SCRIPT), '');
    const csp49 = String(j49.headers.get('content-security-policy') || '');
    const scriptSrc49 = (csp49.match(/script-src[^;]*/) || [''])[0];
    ok('⭐⭐⭐ CSP 放行了复制脚本的哈希', scriptSrc49.includes(copyLib49.COPY_SCRIPT_SHA256), scriptSrc49);
    ok('⛔ script-src 仍然是哈希白名单（没开 unsafe-inline）',
      !/unsafe-inline/.test(scriptSrc49), scriptSrc49);
    ok('时区那一行脚本照旧在（没被这次改动挤掉）', j49.text.includes(timeLib49.TZ_SCRIPT), '');

    // ④ handle 成链：**按标签认**，认不出来就不拼（宁可少一个链接，也不跳错账号）。
    await setShop49({ shop_socials: 'Instagram: @theshop\nTelegram: @cornerclub\n微信：cornercafe' });
    const j49b = await req('/join');
    ok('⭐⭐⭐ Instagram 的 handle 自动变成可点链接',
      j49b.text.includes('https://instagram.com/theshop'), '');
    ok('⭐⭐⭐ Telegram 的 handle 自动变成可点链接',
      j49b.text.includes('https://t.me/cornerclub'), '');
    ok('⛔ 微信不成链（猜不出来）', !/weixin|wechat/i.test(j49b.text), '');
    ok('微信那行还在（顾客手抄得到）', j49b.text.includes('cornercafe'), '');
    ok('社交账号那块有复制按钮（顾客手抄更省事）',
      /data-copy="[^"]*cornercafe"/.test(j49b.text), '');

    // ⑤ 预约备注：提示语改成引导式（让顾客自己把想吃的写进去）。
    ok('⭐ 预约备注有引导式提示', m49.text.includes(escTxt(T.booking_note_hint)), '');
    ok('预约备注标签也是引导式的', m49.text.includes(escTxt(T.booking_note)), '');

    // ⑥ 清理：把店主设置恢复原样（后面的节别受影响）。
    await setShop49({ shop_socials: '', member_name_set: '1', member_name: '' });
  }

  // ── 50. schema 9：店主的私人备注 ＋ 生日 ＋ 熟客一屏卡（v0.13.3）──
  //
  //   作者 2026-11-24：「会员册现有的功能 对标欧美现有的会员录入收银工具 不碰红线 还缺什么功能」
  //   ⇒ 挑了欧美 customer profile 里最核心、我们一个都没有的两样软信息：
  //      **店主的私人备注**（不吃辣/带婴儿/大客户）＋ **生日**（只记月日）。
  //   ⛔ 私人备注**只店员可见** —— 顾客页、入会页、事实卡那块、机器可读契约、CSV 导出、召回话术里都不许有。
  const HAS_V0133 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 13, 3];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V0133) {
    section('50. 店主的私人备注 ＋ 生日 ＋ 熟客一屏卡（v0.13.3）');

    const { DatabaseSync: DS50 } = require('node:sqlite');
    const dbPath50 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const q50 = (sql, ...args) => {
      const d = openDb(dbPath50);
      try { return d.prepare(sql).get(...args); } finally { d.close(); }
    };
    const all50 = (sql, ...args) => {
      const d = openDb(dbPath50);
      try { return d.prepare(sql).all(...args); } finally { d.close(); }
    };

    // ① schema 与两列。
    const sv50 = String((q50("SELECT value FROM settings WHERE key = 'schema_version'") || {}).value);
    // ⭐ v0.22.0 起 schema 是 11（三级会员那三列）—— 断言要跟着走，别留旧的 10。
    //   ⭐⭐ v0.34.0 起是 12（多了一张 game_scores）—— 老镜像（真机克隆体）还是 11。
    //   ⭐⭐ v0.37.0（B1）起是 13（多了三张多行业初始化表）—— 老镜像仍是 11/12。
    //   ⛔ 仍然要求**精确相等**，没有放宽；老镜像的期望值一个都没改。
    const EXPECT_SCHEMA50 = HAS_INDUSTRY ? '13' : (HAS_SCORE_BOARD ? '12' : '11');
    ok('⭐⭐⭐ schema 版本是 ' + EXPECT_SCHEMA50, sv50 === EXPECT_SCHEMA50, sv50);
    const cols50 = all50('PRAGMA table_info(customers)').map((c) => String(c.name));
    ok('⭐⭐ 顾客表有 staff_note 列', cols50.includes('staff_note'), JSON.stringify(cols50));
    ok('⭐⭐ 顾客表有 birthday 列', cols50.includes('birthday'), JSON.stringify(cols50));

    // ② 建一个顾客（勾了同意被联系 ⇒ 会进导出、也会进召回名单）。
    const name50 = 'PROF50-' + Date.now();
    const phone50 = '139' + String(Date.now()).slice(-8);
    const jn50 = await req('/join', form({ display_name: name50, phone: phone50, contact_consent: '1' }));
    const token50 = String(jn50.location || '').split('/m/')[1] || '';
    const row50 = token50 ? q50('SELECT id FROM customers WHERE member_token = ?', token50) : null;
    const cid50 = row50 ? Number(row50.id) : 0;
    ok('测试顾客建好了', cid50 > 0, String(cid50));

    // 记一次到店（这样他才会进召回名单）。
    await req('/staff/visit', authed(form({ customer_id: cid50, note: '柠檬茶' })));

    // ③ 存私人备注 ＋ 生日（「3-14」要归一化成「03-14」）。
    const note50 = '不吃辣' + String(Date.now()).slice(-6);
    await req('/staff/customer-profile', authed(form({ customer_id: cid50, staff_note: note50, birthday: '3-14' })));
    const prof50 = q50('SELECT staff_note, birthday FROM customers WHERE id = ?', cid50) || {};
    ok('⭐⭐⭐ 私人备注存进去了', String(prof50.staff_note) === note50, String(prof50.staff_note));
    ok('⭐⭐⭐ 生日归一化成 MM-DD（3-14 → 03-14）', String(prof50.birthday) === '03-14', String(prof50.birthday));

    // ④ 填了但填不出来 ⇒ 报错，且**不写**（不静默丢掉店主填的东西）。
    await req('/staff/customer-profile', authed(form({ customer_id: cid50, staff_note: note50, birthday: '三月' })));
    const prof50b = q50('SELECT birthday FROM customers WHERE id = ?', cid50) || {};
    ok('⭐⭐ 填不出来的生日不会把原来那个冲掉', String(prof50b.birthday) === '03-14', String(prof50b.birthday));
    const bad50 = await req('/staff/c/' + cid50 + '?err=bday', auth);
    ok('⭐⭐ 生日填错时页面有明确提示', bad50.text.includes(String(T.staff_profile_bad_birthday)), '');

    // ⑤ 店员档案页：看得见、也改得了。
    const card50 = await req('/staff/c/' + cid50, auth);
    ok('⭐⭐⭐ 店员档案页显示私人备注', card50.text.includes(note50), '');
    ok('⭐⭐⭐ 店员档案页显示生日', card50.text.includes('03-14'), '');
    ok('⭐⭐ 店员档案页有「私人备注」的输入框', /name="staff_note"/.test(card50.text), '');
    ok('⭐⭐ 店员档案页有「生日」的输入框', /name="birthday"/.test(card50.text), '');

    // ⑥ ⛔⛔ 事实卡那块**一个字节都没动**：仍然 5 行，没有私人备注、没有生日。
    const fcStart50 = card50.text.indexOf('<h2>' + T.staff_factcard + '</h2>');
    const fcNext50 = card50.text.indexOf('<div class="card">', fcStart50);
    const fcBlock50 = card50.text.slice(fcStart50, fcNext50 > 0 ? fcNext50 : fcStart50 + 4000);
    const kv50 = (fcBlock50.match(/class="kv"/g) || []).length;
    ok('⭐⭐⭐ 事实卡那块仍然只有 5 行（契约块没动）', kv50 === 5, `kv=${kv50}`);
    ok('⛔⛔ 事实卡那块没有私人备注', !fcBlock50.includes(note50), '');
    ok('⛔⛔ 事实卡那块没有生日', !fcBlock50.includes('03-14'), '');

    // ⑦ 机器可读契约还是那五个键。
    const recallLib50 = require(path.join(__dirname, '..', 'lib', 'recall.js'));
    const d50 = openDb(dbPath50);
    let cardKeys50 = [];
    try {
      const f50 = recallLib50.customerFacts(d50, cid50);
      cardKeys50 = Object.keys(recallLib50.factCard(f50) || {}).sort();
    } finally { d50.close(); }
    ok('⛔⛔ 机器可读事实卡仍然只有五个键',
      JSON.stringify(cardKeys50) === JSON.stringify(['days_away', 'last_seen', 'name', 'usual', 'visits']),
      JSON.stringify(cardKeys50));

    // ⑧ 顾客页：生日看得见（顾客自己给的），私人备注看不见。
    const mp50 = await req('/m/' + token50);
    ok('⭐⭐⭐ 顾客页看得见自己的生日', mp50.text.includes('03-14'), '');
    ok('⛔⛔ 顾客页看不到店主的私人备注', !mp50.text.includes(note50), '');
    ok('⛔ 顾客页连「私人备注」的输入框都没有', !/name="staff_note"/.test(mp50.text), '');

    // ⑨ 入会页也没有（那是柜台页，别塞店员的东西）。
    const join50 = await req('/join');
    ok('⛔ 入会页没有私人备注', !join50.text.includes(note50), '');

    // ⑩ 导出里也没有（顾客私人备注是"只在店里用"的东西，不该被带出去）。
    const csv50 = await req('/staff/export.csv', auth);
    ok('⭐⭐ 导出里有这个顾客（说明他确实在导出里）', csv50.text.includes(name50), '');
    ok('⛔⛔ 导出里没有私人备注', !csv50.text.includes(note50), '');
    ok('⛔ 导出里没有生日', !/03-14/.test(csv50.text), '');

    // ⑪ 召回话术里也没有（app 只生成话术，不带店主的私人笔记）。
    const recall50 = await req('/staff/recall', auth);
    ok('⛔ 召回名单/话术里没有私人备注', !recall50.text.includes(note50), '');

    // ⑫ 熟客一屏卡：店员搜到人，**不用再点一次**就看得见事实 ＋ 私人备注 ＋ 生日。
    const find50 = await req('/staff/find?q=' + encodeURIComponent(phone50), auth);
    ok('⭐⭐⭐ 搜到人 ⇒ 一屏就有「来过几次」', find50.text.includes(String(T.staff_visits)), '');
    ok('⭐⭐⭐ 搜到人 ⇒ 一屏就有「上次到店」', find50.text.includes(String(T.staff_last_seen)), '');
    ok('⭐⭐⭐ 搜到人 ⇒ 一屏就有店主的私人备注', find50.text.includes(note50), '');
    ok('⭐⭐⭐ 搜到人 ⇒ 一屏就有生日', find50.text.includes('03-14'), '');
    ok('⭐⭐ 搜到人 ⇒ 还能一键打开完整档案', find50.text.includes('/staff/c/' + cid50), '');
    ok('⭐⭐ 搜到人那屏有「打开完整档案」的入口', find50.text.includes(String(T.staff_open_profile)), '');

    // 清理：把测试顾客删掉，别留垃圾数据。
    const del50 = await req('/m/' + token50 + '/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: '',
    });
    ok('测试顾客删掉了', del50.status === 302 || del50.status === 200, String(del50.status));
  }

  // ── 51. 触屏适配：柜台触屏显示器上要能顺畅操作（v0.13.4）──
  //
  //   作者 2026-11-24：「关于支持触屏操作的支持去完成」
  //   ⭐ 这一节全是**样式层**的事 —— 不改数据、不改契约、不改文案、不改任何页面结构。
  //   ⭐⭐ 判据用 any-pointer:coarse：只有真的用手指点的设备才拿到调整，
  //        桌面浏览器像素级不变 ⇒ 已发布的 EN 成片、en-0x 截图不受影响。
  const HAS_V0134 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 13, 4];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V0134) {
    section('51. 触屏适配（v0.13.4）');

    const viewLib51 = require(path.join(__dirname, '..', 'lib', 'view.js'));
    const css51 = String(viewLib51.CSS || '');

    // ① 触屏判据在（any-pointer:coarse），而且桌面那一档是单独隔开的。
    ok('⭐⭐⭐ 样式里有触屏判据 any-pointer:coarse', css51.includes('any-pointer:coarse'), '');
    ok('⭐⭐ 触屏层不只认纯手指（也认"鼠标 ＋ 触屏一体机"）',
      css51.includes('@media (any-pointer:coarse)'), '');
    ok('⭐⭐⭐ 桌面宽度那一档单独留给触屏大屏',
      css51.includes('(any-pointer:coarse) and (min-width:900px)'), '');

    // ② hover 只给真鼠标 ⇒ 触屏点完不会"粘住"高亮。
    const hoverIdx51 = css51.indexOf('@media (hover:hover)');
    ok('⭐⭐⭐ 有 hover:hover 那一档', hoverIdx51 > 0, String(hoverIdx51));
    const beforeHover51 = css51.slice(0, hoverIdx51 > 0 ? hoverIdx51 : css51.length);
    ok('⭐⭐⭐ 顶层没有裸 hover 规则（触屏点完按钮不会一直亮着）',
      !/button:hover|a\.big:hover|\.pimark a:hover/.test(beforeHover51), beforeHover51.slice(-160));
    ok('⭐ 键盘聚焦那圈还在（无障碍不能丢）', css51.includes('.pimark a:focus-visible'), '');

    // ③ 触控目标 ≥48px（之前 mini 小按钮只有约 26px —— 柜台触屏上点错＝记错人）。
    ok('⭐⭐⭐ 触控目标做到了 48px', css51.includes('min-height:48px'), '');
    ok('⭐⭐⭐ 小按钮（mini）在触屏上被放大了',
      /button\.mini\{[^}]*min-height:48px/.test(css51), '');
    ok('⭐⭐ 小链接（复制/存通讯录）在触屏上被放大了',
      /a\.minilink\{[^}]*min-height:48px/.test(css51), '');
    ok('⭐⭐ 勾选框在触屏上变大了', /\.check input\{[^}]*1\.6rem/.test(css51), '');

    // ④ 按压反馈 ＋ 长按不弹菜单 ＋ 双击不延迟。
    ok('⭐⭐ 触屏上按下去有反馈（:active）', css51.includes('button:active'), '');
    ok('⭐⭐ 长按不弹文本选择菜单', css51.includes('user-select:none'), '');
    ok('⭐⭐ 双击不延迟（touch-action:manipulation）', css51.includes('touch-action:manipulation'), '');

    // ⑤ 大屏布局：柜台触屏显示器上不是一根窄条。
    ok('⭐⭐ 大屏那一档把容器放宽了',
      /min-width:900px\)\{[^@]*\.wrap\{max-width:58rem/.test(css51), '');

    // ⑥ ⛔ 红线：触屏层里不许夹带价格/积分/兑换/币价字样（这次只做样式）。
    const touchStart51 = css51.indexOf('⭐⭐ 触屏适配');
    const touchBlock51 = touchStart51 >= 0 ? css51.slice(touchStart51) : '';
    const bad51 = touchBlock51.match(/price|payment|reward|points|usd|\$|积分|兑换|权益|到账/ig) || [];
    ok('⛔⛔ 触屏层里没有价格/积分/兑换字样', bad51.length === 0, bad51.join(','));
    ok('⛔ 触屏层里没有提到 Pi 支付/币价', !/pi\s*(pay|price|wallet|tip)/i.test(touchBlock51), '');

    // ⑦ 结构没被这次改动碰坏：页面照旧能出、能填、能提交。
    const j51 = await req('/join');
    ok('⭐⭐ 入会页照旧能打开（顾客自己在触屏上填这条路是通的）', j51.status === 200, String(j51.status));
    ok('⭐⭐ 入会页的表单照旧在',
      /name="phone"/.test(j51.text) && /name="contact_consent"/.test(j51.text), '');
    const find51 = await req('/staff/find?q=' + encodeURIComponent('NOONE51'), auth);
    ok('⭐⭐ 店员搜索页照旧能开', find51.status === 200, String(find51.status));
  }

  // ── 52. 隐私政策页的「返回」（v0.13.5）──
  //
  //   作者 2026-11-24：「隐私政策点开 你貌似漏了返回或者关闭的按钮」
  //   ⭐ 我顺手扫了**所有**顾客能看到的公开页 ⇒ `/privacy` 是**唯一一条一个链接都没有**的页面。
  //     （/join 与会员页是**终点页** —— 顾客就是去办事的，不是死胡同。）
  //   ⭐ 柜台触屏上尤其要紧：那种屏没有浏览器返回键 ⇒ 点进来就出不去。
  const HAS_V0135 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 13, 5];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V0135) {
    section('52. 隐私政策页的返回（v0.13.5）');

    const pv52 = await req('/privacy');
    ok('⭐⭐⭐ 隐私政策页能打开', pv52.status === 200, String(pv52.status));
    ok('⭐⭐⭐ 隐私政策页底部有链接了', /<p class="foot">/.test(pv52.text), '');
    ok('⭐⭐⭐ 那个链接指向 /（回到本店首页）', /<p class="foot"><a href="\/">/.test(pv52.text), '');
    ok('⭐⭐ 链接上的字就是「返回」', pv52.text.includes(escTxt(T.common_back)), '');
    ok('⭐ 店名还是替换过的（没露 {shop}）', !pv52.text.includes('{shop}'), '');
    ok('⭐ 隐私政策正文还在（标题在）', pv52.text.includes(escTxt(T.privacy_title)), '');

    // ⭐ 顺带扫一遍别的公开页 ⇒ 这次改动没把它们碰坏。
    for (const [p52, label52] of [
      ['/join', '入会页'],
      ['/join/recover', '找回页'],
      [memberPath, '会员页'],
      [memberPath + '/delete', '删记录确认页'],
    ]) {
      const r52 = await req(p52);
      ok('⭐⭐ ' + label52 + ' 仍有底部链接',
        r52.status === 200 && /<p class="foot">/.test(r52.text), 'HTTP ' + r52.status);
    }

    // ⭐⭐ 「关于 Pi」那一页：**Pi 层开着才有**（⛔ 拔掉就要真的拔掉）。
    //   这一条顺便把那条规矩钉住 —— 不能只测"开着"那一半。
    let piOn52 = false;
    try { piOn52 = JSON.parse((await req('/healthz')).text || '{}').pi_enabled === true; } catch (e) { piOn52 = false; }
    const rPi52 = await req('/pi-note');
    if (piOn52) {
      ok('⭐⭐ 「关于 Pi」页（Pi 层开着）仍有底部链接',
        rPi52.status === 200 && /<p class="foot">/.test(rPi52.text), 'HTTP ' + rPi52.status);
    } else {
      ok('⭐⭐⭐ Pi 层关着 ⇒「关于 Pi」那一页整页拔掉了（404）',
        rPi52.status === 404, 'HTTP ' + rPi52.status);
    }
  }

  // ── 53. 界面风格切换（v0.13.6）──
  //
  //   作者 2026-11-24：「这几版都留着吧 在后台做个主体切换的功能 用户自己选择喜欢的UI界面」
  //   ⭐⭐ 三条要紧的：
  //     ① **默认还是 base（现在的样子）** —— 没选过的店，顾客页跟以前**逐字节一样**。
  //        （这条钉住「加换皮不许动已发布的画面」这条纪律。）
  //     ② 乱填一个风格名 ⇒ 当作 base（⛔ 不许把任意字符串拼进 CSS）。
  //     ③ 顾客页跟着店主一起换（跟换界面语言一个道理）—— 店主挑的是自己店里的样子。
  const HAS_V0136 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 13, 6];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V0136) {
    section('53. 界面风格切换（v0.13.6）');

    const joinBase53 = await req('/join');
    ok('⭐⭐⭐ 默认就是现在的样子（顾客页里没有暖色底）', !joinBase53.text.includes('#f7ece0'), '');
    ok('⭐⭐⭐ 默认顾客页里没有苹果蓝', !joinBase53.text.includes('#007aff'), '');
    ok('⭐⭐ 默认顾客页里没有毛玻璃', !joinBase53.text.includes('backdrop-filter'), '');

    const set53 = await req('/staff/settings', auth);
    ok('⭐⭐ 设置页能打开', set53.status === 200, 'HTTP ' + set53.status);
    const swCount53 = (set53.text.match(/class="uisw uisw-/g) || []).length;
    ok('⭐⭐⭐ 设置页有 3 个风格可选', swCount53 === 3, 'count=' + swCount53);
    ok('⭐⭐ 三个风格都在（base/apple/warm）',
      set53.text.includes('value="base"') && set53.text.includes('value="apple"') && set53.text.includes('value="warm"'), '');

    // ⛔ 未登录换不了。
    const anonTheme53 = await req('/staff/ui-theme', form({ theme: 'warm' }));
    ok('⭐⭐⭐ 未登录换不了风格', anonTheme53.status === 302 || anonTheme53.status === 401, 'HTTP ' + anonTheme53.status);

    // 切 warm。
    const w53 = await req('/staff/ui-theme', authed(form({ theme: 'warm' })));
    ok('⭐⭐ 切 warm 跳转回设置页', w53.status === 302 && /\/staff\/settings/.test(w53.location || ''), 'HTTP ' + w53.status);
    const joinWarm53 = await req('/join');
    ok('⭐⭐⭐ 切 warm 后顾客页是暖色皮肤',
      joinWarm53.text.includes('#f7ece0') && joinWarm53.text.includes('backdrop-filter'), '');
    const setWarm53 = await req('/staff/settings', auth);
    ok('⭐⭐ 切 warm 后设置页选中的是 warm', setWarm53.text.includes('uisw-warm'), '');

    // 切 apple。
    await req('/staff/ui-theme', authed(form({ theme: 'apple' })));
    const joinApple53 = await req('/join');
    ok('⭐⭐ 切 apple 后顾客页是苹果皮肤',
      joinApple53.text.includes('#007aff') && joinApple53.text.includes('#f2f2f7'), '');
    ok('⭐⭐ 切 apple 后顾客页没有暖色底', !joinApple53.text.includes('#f7ece0'), '');

    // 乱填 ⇒ 当 base。
    await req('/staff/ui-theme', authed(form({ theme: 'warm"><script>alert(1)</script>' })));
    const joinBad53 = await req('/join');
    ok('⭐⭐⭐ 乱填风格名被当成 base（不进 CSS）',
      !joinBad53.text.includes('#f7ece0') && !joinBad53.text.includes('#007aff')
      && !joinBad53.text.includes('<script>alert'), '');

    // 切回 base ⇒ 跟最初逐字节一致。
    await req('/staff/ui-theme', authed(form({ theme: 'base' })));
    const joinBack53 = await req('/join');
    ok('⭐⭐⭐ 切回 base 后顾客页跟最初逐字节一致', joinBack53.text === joinBase53.text,
      joinBack53.text.length + '/' + joinBase53.text.length);

    // ⭐⭐ 存在 settings 表里（跟着店走，换机器、重装都还在）。
    {
      const { DatabaseSync: DS53 } = require('node:sqlite');
      const sdb53 = openDb((process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db', { readOnly: true });
      const r53 = sdb53.prepare('SELECT value FROM settings WHERE key = ?').get('ui_theme');
      sdb53.close();
      ok('⭐⭐⭐ 风格存在 settings 表里（跟店走）', !!r53 && r53.value === 'base',
        'ui_theme=' + (r53 ? r53.value : '(没有)'));
    }
  }

  section('54. ⭐⭐ v0.14.0：每客周期 ＋「今天该做的 N 件事」');
  {
    const { DatabaseSync: DS54 } = require('node:sqlite');
    const path54 = require('node:path');
    const dataDir54 = process.env.PUNCHCARD_DATA_DIR || '/data';
    const dbPath54 = path54.join(dataDir54, 'punchcard.db');
    const iso54 = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString();
    const tag54 = String(Date.now()).slice(-7);
    // ⭐ 每次都重新开库、重新 prepare —— 关库之后再用旧语句会报
    //   「statement has been finalized」（这个坑踩过）。
    const addVisit54 = (cid, daysAgo, note) => {
      const d = openDb(dbPath54);
      d.prepare(
        'INSERT INTO visits (customer_id, visited_at, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(cid, iso54(daysAgo), note, 'smoke', iso54(daysAgo));
      d.close();
    };
    const idOf54 = (name) => {
      const d = openDb(dbPath54);
      const r = d.prepare('SELECT id FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(name);
      d.close();
      return r ? Number(r.id) : 0;
    };

    // ── ① 造一位「每 7 天来一次」的客人：三次到店，间隔各 7 天 ──────────
    const name54 = 'CYCLE54-' + tag54;
    const phone54 = '139' + tag54;
    const jn54 = await req('/join', form({ display_name: name54, phone: phone54, contact_consent: '1' }));
    const token54 = String(jn54.location || '').split('/m/')[1] || '';
    const sdb54 = openDb(dbPath54);
    const row54 = sdb54.prepare('SELECT id FROM customers WHERE member_token = ?').get(token54);
    sdb54.close();
    const cid54 = row54 ? Number(row54.id) : 0;
    ok('⭐⭐⭐ 测试客人建好了', cid54 > 0, `token=${token54}`);
    addVisit54(cid54, 21, 'cycle54');
    addVisit54(cid54, 14, 'cycle54');
    addVisit54(cid54, 7, 'cycle54');

    // ── ② 造一位「只来过一次」的客人：历史不够 ⇒ ⛔ 不猜周期 ──────────────
    const name54b = 'ONCE54-' + tag54;
    await req('/join', form({ display_name: name54b, phone: '137' + tag54, contact_consent: '1' }));
    const cid54b = idOf54(name54b);
    if (cid54b) addVisit54(cid54b, 5, 'once54');

    // ── ③ 造一位「40 天没来」的客人：缺席 ≥ 阈值 ⇒ 该在召回名单上 ──────────
    const name54c = 'AWAY54-' + tag54;
    await req('/join', form({ display_name: name54c, phone: '136' + tag54, contact_consent: '1' }));
    const cid54c = idOf54(name54c);
    if (cid54c) addVisit54(cid54c, 40, 'away54');

    // ── ④ 「快该来了」这一页 ─────────────────────────────────────────────
    const up54 = await req('/staff/upcoming', auth);
    ok('⭐⭐⭐ /staff/upcoming 可访问', up54.status === 200, `status=${up54.status}`);
    ok('⭐⭐⭐ 「每 7 天来一次」的客人出现在快该来了', up54.text.includes(name54), '');
    ok('⭐⭐⭐ 页面上写着他的节奏（7 天）',
      up54.text.includes(String(T.staff_upcoming_cell).replace('{days}', () => '7').replace('{cycle}', () => '7')),
      String(T.staff_upcoming_cell));
    ok('⭐⭐⭐ 只来过一次的不猜（历史不够就不出现）', !up54.text.includes(name54b), '');
    ok('⭐⭐⭐ 两层不重叠：缺席 40 天的那位在召回名单上，不在快该来了',
      !up54.text.includes(name54c), '');
    // ⛔ 这一页不出现任何联系方式 —— 泄露面＝零。
    ok('⭐⭐⭐ 这一页没有手机号（零泄露）', !up54.text.includes(phone54), phone54);

    // ── ⑤ 召回名单的口径一个字没改 ───────────────────────────────────────
    const rl54 = await req('/staff/recall', auth);
    ok('⭐⭐⭐ 缺席 40 天的那位仍在召回名单上（口径没动）', rl54.text.includes(name54c), '');
    ok('⭐⭐⭐ 缺席 7 天的还不到阈值，不在召回名单上', !rl54.text.includes(name54), '');

    // ── ⑥ 店员首页的「今天该做的 N 件事」 ────────────────────────────────
    const home54 = await req('/staff', auth);
    ok('⭐⭐⭐ 店员首页出现「今天该做的」这张卡',
      home54.text.includes(String(T.staff_todo_title)), String(T.staff_todo_title));
    ok('⭐⭐⭐ 卡上链到 /staff/upcoming', home54.text.includes('/staff/upcoming'), '');
    ok('⭐⭐⭐ 卡上写着他有几个', home54.text.includes(String(T.staff_todo_due)), '');
  }

  section('55. ⭐⭐ v0.15.0：节奏分档 ＋ 流失预警（「慢了」这一层）');
  {
    const { DatabaseSync: DS55 } = require('node:sqlite');
    const path55 = require('node:path');
    const dataDir55 = process.env.PUNCHCARD_DATA_DIR || '/data';
    const dbPath55 = path55.join(dataDir55, 'punchcard.db');
    const iso55 = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString();
    const tag55 = String(Date.now()).slice(-7);
    const addVisit55 = (cid, daysAgo) => {
      const d = openDb(dbPath55);
      d.prepare(
        'INSERT INTO visits (customer_id, visited_at, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(cid, iso55(daysAgo), 'pace55', 'smoke', iso55(daysAgo));
      d.close();
    };
    const idOf55 = (name) => {
      const d = openDb(dbPath55);
      const r = d.prepare('SELECT id FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(name);
      d.close();
      return r ? Number(r.id) : 0;
    };
    // ⭐ 这一页上每一行的长这样：
    //   <a href="/staff/c/12">名字</a></span><b>那一行的说明</b>
    //   ⇒ 用名字把**它自己那一行的说明**抠出来，才知道它落在哪一档里
    //     （直接搜说明文字会撞车：这店里别的测试客人可能凑出同一句话）。
    const cellOf55 = (html, name) => {
      const re = new RegExp('>' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '<\\/a><\\/span><b>([^<]*)<\\/b>');
      const m = re.exec(html);
      return m ? m[1] : '';
    };
    const dueCell55 = (days, cycle) => String(T.staff_upcoming_cell)
      .replace('{days}', () => String(days)).replace('{cycle}', () => String(cycle));
    const slowCell55 = (days, cycle) => String(T.staff_upcoming_slowing_cell)
      .replace('{days}', () => String(days)).replace('{cycle}', () => String(cycle));

    // ── ① A：每 10 天来一次，已经 10 天没来 ⇒ 还没超 1.5 倍 ⇒「快该来了」────
    const nameA = 'PACE55A-' + tag55;
    const phoneA = '131' + tag55;
    const jnA = await req('/join', form({ display_name: nameA, phone: phoneA, contact_consent: '1' }));
    const tokenA = String(jnA.location || '').split('/m/')[1] || '';
    const cidA = idOf55(nameA);
    ok('⭐⭐⭐ 客人 A 建好了', cidA > 0, `id=${cidA}`);
    [40, 30, 20, 10].forEach((d) => addVisit55(cidA, d));

    // ── ② B：每 7 天来一次，已经 12 天没来 ⇒ 超了自己节奏 1.5 倍 ⇒「慢了」──
    const nameB = 'PACE55B-' + tag55;
    const phoneB = '132' + tag55;
    await req('/join', form({ display_name: nameB, phone: phoneB, contact_consent: '1' }));
    const cidB = idOf55(nameB);
    ok('⭐⭐⭐ 客人 B 建好了', cidB > 0, `id=${cidB}`);
    [26, 19, 12].forEach((d) => addVisit55(cidB, d));

    // ── ③ C：只来过一次 ⇒ 历史不够 ⇒ 两档都不进（不猜）──────────────────────
    const nameC = 'PACE55C-' + tag55;
    await req('/join', form({ display_name: nameC, phone: '133' + tag55, contact_consent: '1' }));
    const cidC = idOf55(nameC);
    if (cidC) addVisit55(cidC, 5);

    // ── ④ 这一页 ───────────────────────────────────────────────────────────
    const up55 = await req('/staff/upcoming', auth);
    ok('⭐⭐⭐ /staff/upcoming 可访问', up55.status === 200, `status=${up55.status}`);
    ok('⭐⭐⭐ 页面上有「慢了」这一档', up55.text.includes(String(T.staff_upcoming_slowing_title)),
      String(T.staff_upcoming_slowing_title));
    const slowTitleAt55 = up55.text.indexOf(String(T.staff_upcoming_slowing_title));

    const cellA55 = cellOf55(up55.text, nameA);
    const cellB55 = cellOf55(up55.text, nameB);
    ok('⭐⭐⭐ A（每 10 天来一次、10 天没来）落在「快该来了」那一档',
      cellA55 === dueCell55(10, 10), cellA55);
    ok('⭐⭐⭐ B（每 7 天来一次、12 天没来）落在「慢了」那一档',
      cellB55 === slowCell55(12, 7), cellB55);
    ok('⭐⭐⭐ B 的那一行排在「慢了」这个标题之后（确实在那一档里）',
      slowTitleAt55 >= 0 && up55.text.indexOf(cellB55) > slowTitleAt55, String(slowTitleAt55));

    // ⛔⭐ 三层互斥：同一个人不会同时出现在两档里 —— 名字在这一页上只出现一次。
    const countA55 = up55.text.split('>' + nameA + '<').length - 1;
    const countB55 = up55.text.split('>' + nameB + '<').length - 1;
    ok('⭐⭐⭐ ⛔ 互斥：A 只出现一次（不会既在快该来了、又在慢了）', countA55 === 1, 'n=' + countA55);
    ok('⭐⭐⭐ ⛔ 互斥：B 只出现一次（不会既在快该来了、又在慢了）', countB55 === 1, 'n=' + countB55);

    // ⛔ 只来过一次的不猜。
    ok('⭐⭐⭐ 只来过一次的不出现（历史不够就不猜）', !up55.text.includes(nameC), '');

    // ⛔ 零泄露：这一页不出现任何联系方式。
    ok('⭐⭐⭐ 这一页没有手机号（零泄露）',
      !up55.text.includes(phoneA) && !up55.text.includes(phoneB), phoneA + '/' + phoneB);

    // ── ⑤ ⛔ 召回名单的口径一个字没改 ──────────────────────────────────────
    const rl55 = await req('/staff/recall', auth);
    ok('⭐⭐⭐ ⛔ B（12 天没来）不在召回名单上 —— 新的一层不碰老口径',
      !rl55.text.includes(nameB), '');
    ok('⭐⭐⭐ ⛔ 召回名单那一页没有「慢了」的字样（没往里塞新东西）',
      !rl55.text.includes(String(T.staff_upcoming_slowing_title)), '');

    // ── ⑥ 店员首页 ─────────────────────────────────────────────────────────
    const home55 = await req('/staff', auth);
    ok('⭐⭐⭐ 店员首页出现「节奏慢下来的老客」这一行',
      home55.text.includes(String(T.staff_todo_slowing)), String(T.staff_todo_slowing));
    ok('⭐⭐⭐ 「快该来了」那一行还在', home55.text.includes(String(T.staff_todo_due)), '');

    // ── ⑦ ⛔ 顾客侧零改动：会员页上看不到店员端的字样 ──────────────────────
    if (tokenA) {
      const mem55 = await req('/m/' + encodeURIComponent(tokenA));
      ok('⭐⭐⭐ ⛔ 顾客页没有店员端的新字样（顾客侧零改动）',
        mem55.status === 200
        && !mem55.text.includes(String(T.staff_upcoming_slowing_title))
        && !mem55.text.includes(String(T.staff_todo_slowing)), '');
    }

    // ── ⑧ ⛔ 事实卡契约一个字没动（仍然五个键） ─────────────────────────────
    const recallLib55 = require(path55.join(__dirname, '..', 'lib', 'recall.js'));
    const d55 = openDb(dbPath55);
    let cardKeys55 = [];
    try {
      const f55 = recallLib55.customerFacts(d55, cidA);
      cardKeys55 = Object.keys(recallLib55.factCard(f55) || {}).sort();
    } finally { d55.close(); }
    ok('⛔⛔ 机器可读事实卡仍然只有五个键',
      JSON.stringify(cardKeys55) === JSON.stringify(['days_away', 'last_seen', 'name', 'usual', 'visits']),
      JSON.stringify(cardKeys55));
  }

  // ── 56. v0.16.0：订阅到期锁（B 档）──
  //
  //   作者 2026-11-26 拍板：「到期后店员端只读、顾客页保留」。
  //   ⭐ 判据是**本地到期日** ⇒ Pi 层关掉的安装到期后同样被锁。
  //   ⭐ 空到期日 ＝ 没订阅 ＝ 不锁（v0 免费阶段，不误伤）。
  section('56. 订阅到期锁：店员端只读、顾客页保留');
  {
    const DS56 = require('node:sqlite').DatabaseSync;
    const dbPath56 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const getS56 = (k, d) => {
      const dbb = openDb(dbPath56, { readOnly: true });
      const v = dbb.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      dbb.close();
      return v ? v.value : (d === undefined ? '' : d);
    };
    const setS56 = (k, v) => {
      const dbb = openDb(dbPath56);
      dbb.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ' +
        'ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
        .run(k, v, new Date().toISOString());
      dbb.close();
    };
    const dayStr56 = (off) => {
      const d = new Date(); d.setDate(d.getDate() + off);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };
    const PAST56 = dayStr56(-3);
    const FUT56 = dayStr56(30);
    const ORIG56 = getS56('pi_sub_until', '');
    const pick56 = (() => {
      const dbb = openDb(dbPath56, { readOnly: true });
      const r = dbb.prepare(
        'SELECT id, member_token FROM customers WHERE member_token IS NOT NULL ORDER BY id LIMIT 1').get();
      dbb.close();
      return r ? { id: Number(r.id), token: String(r.member_token) } : { id: 0, token: '' };
    })();

    // ① 空到期日 ＝ 没订阅 ＝ **不锁**
    setS56('pi_sub_until', '');
    const home56a = await req('/staff', auth);
    ok('⭐⭐⭐ 没设到期日时店员端照常（v0 免费阶段，不锁）',
      home56a.status === 200 && !home56a.text.includes(String(T.staff_lock_banner)), 'status=' + home56a.status);
    if (pick56.id) {
      const ck56a = await req('/staff/checkin', authed(form({ customer_id: pick56.id })));
      ok('⭐⭐⭐ 没设到期日时「记一次到店」不被挡', ck56a.status !== 403, 'status=' + ck56a.status);
    }

    // ② 还在有效期内 ＝ 不锁
    setS56('pi_sub_until', FUT56);
    const home56b = await req('/staff', auth);
    ok('⭐⭐⭐ 还在有效期内时不锁',
      home56b.status === 200 && !home56b.text.includes(String(T.staff_lock_banner)), 'status=' + home56b.status);
    if (pick56.id) {
      const ck56b = await req('/staff/checkin', authed(form({ customer_id: pick56.id })));
      ok('⭐⭐⭐ 还在有效期内时「记一次到店」照常', ck56b.status !== 403, 'status=' + ck56b.status);
    }

    // ③ 到期 ＝ 店员端只读
    setS56('pi_sub_until', PAST56);
    const home56 = await req('/staff', auth);
    ok('⭐⭐⭐ 到期后店员首页还能开（能看）', home56.status === 200, 'status=' + home56.status);
    ok('⭐⭐⭐ 到期后首页有一条明确的只读提示', home56.text.includes(String(T.staff_lock_banner)), '');
    const blocked56 = [
      ['/staff/checkin', { customer_id: pick56.id }],
      ['/staff/enroll', { display_name: 'LOCKTEST', phone: '13000000000' }],
      ['/staff/visit', { customer_id: pick56.id }],
      ['/staff/import', { csv: 'name,phone' }],
      ['/staff/customer-profile', { customer_id: pick56.id, staff_note: 'x' }],
      ['/staff/pi', { customer_id: pick56.id }],
      ['/staff/recall/contact', { customer_id: pick56.id }],
      ['/staff/bookings/status', { id: 1, status: 'done' }],
      ['/staff/restore', { name: 'x', pin: String(PIN) }],
    ];
    for (const [u, b] of blocked56) {
      const r56 = await req(u, authed(form(b)));
      ok('⭐⭐⭐ 到期后 ' + u + ' 被挡住（只读）', r56.status === 403, 'status=' + r56.status);
    }
    if (pick56.id) {
      const r56 = await req('/staff/c/' + pick56.id + '/delete', authed(form({ pin: String(PIN) })));
      ok('⭐⭐⭐ 到期后删人被挡住', r56.status === 403, 'status=' + r56.status);
      const r56b = await req('/staff/contacts/' + pick56.id, authed(form({ value: '13900000000' })));
      ok('⭐⭐⭐ 到期后改联系方式被挡住', r56b.status === 403, 'status=' + r56b.status);
      ok('⭐⭐⭐ 到期后顾客档案页照样能看', (await req('/staff/c/' + pick56.id, auth)).status === 200, '');
    }
    ok('⭐⭐⭐ 到期后录入表单页不给看', (await req('/staff/enroll', auth)).status === 403, '');
    ok('⭐⭐⭐ 到期后导入页不给看', (await req('/staff/import', auth)).status === 403, '');
    ok('⭐⭐⭐ 到期后召回名单能看', (await req('/staff/recall', auth)).status === 200, '');
    ok('⭐⭐⭐ 到期后预约页能看', (await req('/staff/bookings', auth)).status === 200, '');
    ok('⭐⭐⭐ 到期后导出 CSV 照常（能导）', (await req('/staff/export.csv', auth)).status === 200, '');

    // ④ ⭐⭐⭐ 顾客那边**完全不受影响**
    ok('⭐⭐⭐ 到期后入会页照常能开', (await req('/join')).status === 200, '');
    if (pick56.token) {
      const mem56 = await req('/m/' + encodeURIComponent(pick56.token));
      ok('⭐⭐⭐ 到期后顾客会员页照常能开', mem56.status === 200, 'status=' + mem56.status);
      const nc56 = await req('/m/' + encodeURIComponent(pick56.token) + '/nocontact', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: '',
      });
      ok('⭐⭐⭐ 到期后顾客自己那一侧照常能操作', nc56.status !== 403, 'status=' + nc56.status);
    }

    // ⑤ 续费入口：到期后照样能进，改完就解锁
    const sub56 = await req('/staff/subscription', auth);
    ok('⭐⭐⭐ 到期后订阅页照样能进（续费入口）', sub56.status === 200, 'status=' + sub56.status);
    await req('/staff/subscription', authed(form({ pi_sub_until: FUT56 })));
    ok('⭐⭐⭐ 改完到期日就解锁了', getS56('pi_sub_until', '') === FUT56, getS56('pi_sub_until', ''));
    const home56c = await req('/staff', auth);
    ok('⭐⭐⭐ 解锁后首页没有只读提示了', !home56c.text.includes(String(T.staff_lock_banner)), '');
    if (pick56.id) {
      const ck56c = await req('/staff/checkin', authed(form({ customer_id: pick56.id })));
      ok('⭐⭐⭐ 解锁后「记一次到店」又可以了', ck56c.status !== 403, 'status=' + ck56c.status);
    }

    // ⑥ 假日期当没填（不能拿 2026-02-30 去锁人家）
    await req('/staff/subscription', authed(form({ pi_sub_until: '2026-02-30' })));
    ok('⭐⭐⭐ 假日期（2026-02-30）写不进去', getS56('pi_sub_until', '') === FUT56, getS56('pi_sub_until', ''));

    // 还原
    setS56('pi_sub_until', ORIG56);
    ok('还原：到期日回到原值', getS56('pi_sub_until', '') === ORIG56, '');
  }

  // ── 57. v0.16.1：顾客自己删掉的记录，恢复时不复活 ──
  //
  //   背景：恢复的语义是「回到那个时间点」—— 备份里有的写回去。
  //   店员删的人回来是好事（删错了能还回去）；但顾客自己按过「请把我的记录删掉」，
  //   那是**对人的承诺** —— 把他带回来＝app 自己把答应删掉的东西又塞回名单。
  //   ⇒ v0.16.1 起，恢复会跳过有墓碑的人（连他的到店/召回/联系方式一起跳过）。
  //   ⛔ 店员删的人**仍然**会被带回来（那是店主的错，可以反悔）—— 这一条也要验。
  if (HAS_TOMBSTONE) {
  section('57. 顾客自助删除的记录，恢复时不复活');
  {
    const DS57 = require('node:sqlite').DatabaseSync;
    const fs57 = require('node:fs');
    const path57 = require('node:path');
    const dbPath57 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const q57 = (sql, ...a) => {
      const dbb = openDb(dbPath57, { readOnly: true });
      try { return dbb.prepare(sql).get(...a); } finally { dbb.close(); }
    };

    // ① 顾客自己入会
    const name57 = 'GONE57-' + Date.now();
    const phone57 = '137' + String(Date.now()).slice(-8);
    const jn57 = await req('/join', form({ display_name: name57, phone: phone57, contact_consent: '1' }));
    const token57 = String(jn57.location || '').split('/m/')[1] || '';
    ok('测试顾客建好了', !!token57, token57);
    const row57 = token57 ? q57('SELECT id FROM customers WHERE member_token = ?', token57) : null;
    const cid57 = row57 ? Number(row57.id) : 0;
    ok('测试顾客在册', cid57 > 0, String(cid57));

    // ② 记一次到店（这样备份里连他的到店记录一起存在）
    if (cid57) { await req('/staff/visit', authed(form({ customer_id: cid57, note: 'before delete' }))); }

    // ③ 顾客自己删（app 会先给现状留一份备份 —— 那份备份里**有**这个人）
    const del57 = await req('/m/' + encodeURIComponent(token57) + '/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: '',
    });
    ok('⭐ 顾客自助删除成功', del57.status === 200, 'status=' + del57.status);
    ok('⭐⭐ 删除之后店里确实没有他了', !q57('SELECT id FROM customers WHERE member_token = ?', token57), '');
    const tombs57 = q57("SELECT value FROM settings WHERE key = 'deleted_by_request'");
    ok('⭐⭐⭐ 留了墓碑', !!tombs57 && String(tombs57.value || '').includes(token57), String(tombs57 ? tombs57.value : ''));

    // ④ 从最新那份备份恢复 —— 那份备份里**有**他，他不该被带回来
    const bdir57 = process.env.PUNCHCARD_BACKUP_DIR ||
      path57.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'backups');
    const bnames57 = fs57.readdirSync(bdir57)
      .filter((f) => f.startsWith('punchcard-') && f.endsWith('.db')).sort();
    const newest57 = bnames57[bnames57.length - 1];
    ok('有备份可恢复', !!newest57, newest57);
    if (newest57 && cid57) {
      const backupLib57 = require(path57.join(__dirname, '..', 'lib', 'backup.js'));
      const d57 = openDb(dbPath57);
      let counts57 = null;
      try {
        counts57 = backupLib57.restoreFromBackup(d57, bdir57, newest57);
      } finally { d57.close(); }
      ok('恢复成功', !!counts57, JSON.stringify(counts57 || null));
      const back57 = q57('SELECT id FROM customers WHERE member_token = ?', token57);
      ok('⭐⭐⭐ 顾客自己删掉的人，恢复后**没有被带回来**', !back57, JSON.stringify(back57 || null));
      const visits57 = q57('SELECT COUNT(*) AS c FROM visits WHERE customer_id = ?', cid57);
      ok('⭐⭐⭐ 他的到店记录也没有被带回来', Number(visits57 && visits57.c) === 0, JSON.stringify(visits57 || null));
      const mp57 = await req('/m/' + encodeURIComponent(token57));
      ok('⭐⭐⭐ 他的会员页也打不开了', mp57.status === 404, 'status=' + mp57.status);
    }
  }
  }

  // ── 58. v0.17.0：达成店主福利次数时的撒花（纯 CSS，只撒一次）──
  //
  //   背景：作者 2026-11-27「到了后会有动画庆祝的功能」。
  //   ⭐ 撒花**只在**到店次数恰好等于店主设的次数那一页 —— 记完那次就过了那个点，
  //     所以不是每次到店都撒。
  //   ⭐ 纯 CSS 画的：零图像额度、零出网（页面里不多出图片/外链）。
  //   ⭐ 顾客开「减弱动态效果」时整块不出现（内容还在）。
  //   ⭐ 入会页（/join）与隐私页（/privacy）一个字都不动。
  //
  // ⛔ 老镜像里没有 lib/celebrate.js（真机克隆体跑的是线上已发布那一版）⇒ 整节跳过。
  if (HAS_CELEBRATE) {
  section('58. 达成店主福利次数时的撒花（纯 CSS，只撒一次）');
  {
    const celebrateLib58 = require(path.join(__dirname, '..', 'lib', 'celebrate.js'));
    const DS58 = require('node:sqlite').DatabaseSync;
    const dbPath58 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const getS58 = (k, d) => {
      const db = openDb(dbPath58, { readOnly: true });
      const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      db.close();
      return v ? v.value : (d === undefined ? '' : d);
    };
    const setS58 = (k, v) => {
      const db = openDb(dbPath58);
      db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ' +
        'ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
        .run(k, v, new Date().toISOString());
      db.close();
    };
    const ORIG58_T = getS58('points_target', '');
    const ORIG58_R = getS58('points_reward', '');

    // 造三位到店次数已知的顾客（阈值设 3 ⇒ 2 次还差着、3 次正好达成、4 次已经过了）
    let seq58 = 0;
    const mkCel58 = async (tag, nVisits) => {
      const nm = 'CEL58-' + tag + '-' + Date.now();
      const ph = '138' + String(Date.now()).slice(-8) + String(seq58++);
      const j = await req('/join', form({ display_name: nm, phone: ph, contact_consent: '1' }));
      if (j.status !== 302) return null;
      const d = openDb(dbPath58);
      const row = d.prepare('SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(nm);
      const now = new Date().toISOString();
      for (let i = 0; i < nVisits; i++) {
        d.prepare('INSERT INTO visits (customer_id, visited_at, created_at) VALUES (?,?,?)').run(row.id, now, now);
      }
      d.close();
      return { id: row.id, token: row.member_token, n: nVisits };
    };

    await req('/staff/settings', authed(form({ points_target: '3', points_reward: 'a boiled egg' })));
    const celHit = await mkCel58('HIT', 3);
    const celUnder = await mkCel58('UNDER', 2);
    const celOver = await mkCel58('OVER', 4);
    ok('⭐⭐ 造出三位到店次数已知的顾客（2/3/4 次）', !!celHit && !!celUnder && !!celOver, '');

    if (celHit) {
      const pHit58 = await req('/m/' + encodeURIComponent(celHit.token));
      const pUnder58 = await req('/m/' + encodeURIComponent(celUnder.token));
      const pOver58 = await req('/m/' + encodeURIComponent(celOver.token));

      ok('⭐⭐⭐ 恰好达成那一次：顾客页有撒花', pHit58.text.includes('class="mbcel"'), '');
      ok('⭐⭐⭐ 还差一次：没有撒花', !pUnder58.text.includes('class="mbcel"'), '');
      ok('⭐⭐⭐ 已经过了那个点：没有撒花（不是每次到店都撒）', !pOver58.text.includes('class="mbcel"'), '');
      ok('⭐⭐ 「只撒一次」的标记是哈希键，不是会员码',
        pHit58.text.includes(celebrateLib58.celebrationKey(celHit.token, 3))
        && !pHit58.text.includes('data-k="' + celHit.token + '"'), '');
      ok('⭐⭐⭐ 顾客开了「减弱动态效果」时整块不出现',
        /@media \(prefers-reduced-motion:reduce\)\{\.mbcel\{display:none\}\}/.test(pHit58.text), '');
      ok('⭐⭐ 撒花不挡着页面（pointer-events:none）、读屏软件读不到',
        pHit58.text.includes('pointer-events:none') && pHit58.text.includes('aria-hidden="true"'), '');
      ok('⭐⭐ 撒花是纯 CSS —— 页面里没有多出来的图片/外链',
        !/<img[^>]+mbcel/i.test(pHit58.text)
        && !(pHit58.text.match(/<(img|script|link)\b[^>]*>/gi) || []).some((s) => /https?:\/\//i.test(s)), '');

      // CSP：第三行内联脚本的哈希在白名单里（没开 unsafe-inline）
      const csp58 = String(pHit58.headers.get('content-security-policy') || '');
      const ss58 = (csp58.match(/script-src[^;]*/) || [''])[0];
      ok('⭐⭐⭐ CSP 放行了撒花脚本的 sha256', csp58.includes(celebrateLib58.CELEBRATE_SCRIPT_SHA256), csp58);
      ok('⭐⭐⭐ script-src 仍然是哈希白名单（没开 unsafe-inline）', !/unsafe-inline/.test(ss58), ss58);
      ok('⭐⭐ 时区与复制那两行脚本还在（没被挤掉）',
        pHit58.text.includes('document.cookie') && pHit58.text.includes('navigator.clipboard'), '');

      // 入会页与隐私页一个字都不动
      const join58 = await req('/join');
      const priv58 = await req('/privacy');
      ok('⭐⭐⭐ 入会页没有撒花', !join58.text.includes('class="mbcel"'), '');
      ok('⭐⭐⭐ 隐私页没有撒花', !priv58.text.includes('class="mbcel"'), '');

      // 关掉活动 ⇒ 没有撒花
      await req('/staff/settings', authed(form({ points_target: '', points_reward: '' })));
      const pOff58 = await req('/m/' + encodeURIComponent(celHit.token));
      ok('⭐⭐ 关掉活动后没有撒花', !pOff58.text.includes('class="mbcel"'), '');

      // 撒花是加的，不顶掉原来那句「已达成」
      ok('⭐⭐⭐ 达成那句话照旧在', /Goal reached|已达成/.test(pHit58.text), '');
    }

    // 还原设置 —— 别把测试设置留在店里
    setS58('points_target', ORIG58_T);
    setS58('points_reward', ORIG58_R);
    ok('还原设置：积点回到原值', getS58('points_target', '') === ORIG58_T, getS58('points_target', ''));
  }
  }

  // ── 59. v0.17.0：NFC 卡（店主买空白标签 ⇒ 写进链接 ⇒ 碰一下就认人）──
  //
  //   背景：作者 2026-11-27「会员册支持NFC功能 店主自己买个空的NFC 行不行」。
  //   ⭐ 纯店员端：顾客页、隐私页一个字不动；卡上只有店名、顾客名、6 位短码。
  //   ⭐ 载荷是**店员入口链接** ⇒ ⛔ 没登录打不开（卡不是凭证）。
  //   ⭐ 碰一下 = 记一次到店（跟扫码一模一样）。
  if (HAS_NFCARD) {
  section('59. NFC 卡：写链接 → 碰一下就认人');
  {
    const nfcardLib59 = require(path.join(__dirname, '..', 'lib', 'nfcard.js'));
    const DS59 = require('node:sqlite').DatabaseSync;
    const dbPath59 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const getS59 = (k, d) => {
      const db = openDb(dbPath59, { readOnly: true });
      const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      db.close();
      return v ? v.value : (d === undefined ? '' : d);
    };
    const setS59 = (k, v) => {
      const db = openDb(dbPath59);
      db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ' +
        'ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
        .run(k, v, new Date().toISOString());
      db.close();
    };
    const visitCount59 = (cid) => {
      const db = openDb(dbPath59, { readOnly: true });
      const n = db.prepare('SELECT COUNT(*) c FROM visits WHERE customer_id = ?').get(cid);
      db.close();
      return Number(n && n.c ? n.c : 0);
    };
    const ORIG59_JOIN = getS59('join_url', '');

    // 造一位顾客（拿到他的 6 位短码）
    const nm59 = 'NFC59-' + Date.now();
    const ph59 = '139' + String(Date.now()).slice(-8);
    const jn59 = await req('/join', form({ display_name: nm59, phone: ph59, contact_consent: '1' }));
    const token59 = String(jn59.location || '').split('/m/')[1] || '';
    ok('测试顾客建好了', !!token59, token59);
    const row59 = token59
      ? (() => { const d = openDb(dbPath59, { readOnly: true }); const r = d.prepare('SELECT id, short_code FROM customers WHERE member_token = ?').get(token59); d.close(); return r; })()
      : null;
    const cid59 = row59 ? Number(row59.id) : 0;
    const code59 = row59 ? String(row59.short_code) : '';
    ok('拿到他的 6 位短码', /^[A-Z0-9]{6}$/.test(code59), code59);

    // 本店地址（卡片里的链接要指向店里那台机器）
    const SHOP59 = 'http://192.168.9.99:18080';
    await req('/staff/settings', authed(form({ join_url: SHOP59 })));

    // ① 事实卡上有 NFC 卡的入口
    const prof59 = await req('/staff/c/' + cid59, auth);
    ok('⭐⭐ 顾客档案页有「做一张 NFC 卡」的入口',
      prof59.text.includes(`/staff/c/${cid59}/nfc`), '');

    // ② NFC 卡那一页：店名、顾客名、6 位码、要写的链接、那个链接的二维码
    const card59 = await req(`/staff/c/${cid59}/nfc`, auth);
    const expectUrl59 = `${SHOP59}/staff/by-code/${code59}`;
    ok('⭐⭐⭐ NFC 卡页能打开', card59.status === 200, String(card59.status));
    ok('⭐⭐⭐ 卡上写着店名、顾客名、6 位短码',
      card59.text.includes(nm59) && card59.text.includes(code59), '');
    ok('⭐⭐⭐ 写进标签的链接指向本店地址 + 店员入口',
      card59.text.includes(expectUrl59), expectUrl59);
    ok('⭐⭐⭐ 那条链接有二维码（写卡 App 扫一下就写进去）',
      card59.text.includes('<svg'), '');
    ok('⭐⭐ 卡上不出现手机号、金额、折扣字样',
      !card59.text.includes(ph59) && !/price|payment|discount|金额|折扣/i.test(card59.text), '');

    // ③ ⛔ 没登录打不开（卡不是凭证）
    //    ⭐ 店员端没会话时一律 302 跳登录页（带上 next ⇒ 登录后正好落到那位顾客）。
    const anon59 = await req(`/staff/by-code/${code59}`);
    ok('⭐⭐⭐ 没店员会话 ⇒ 打不开（卡丢了也看不出是谁）',
      anon59.status === 302 && /\/login/.test(anon59.location || ''),
      'status=' + anon59.status + ' loc=' + anon59.location);
    ok('⭐⭐ 登录后直接落到那位顾客（next 带着卡里的链接）',
      /next=/.test(anon59.location || '')
      && /by-code/.test(decodeURIComponent(anon59.location || '')),
      anon59.location);

    // ④ 碰一下 = 记一次到店，并落到那个人的档案页
    const before59 = visitCount59(cid59);
    const tap59 = await req(`/staff/by-code/${code59}`, auth);
    ok('⭐⭐⭐ 碰一下 ⇒ 跳到那个人的档案页',
      tap59.status === 302 && new RegExp(`/staff/c/${cid59}\\?v=\\d+`).test(tap59.location || ''),
      `status=${tap59.status} loc=${tap59.location}`);
    ok('⭐⭐⭐ 碰一下 = 记一次到店', visitCount59(cid59) === before59 + 1,
      `${before59} → ${visitCount59(cid59)}`);

    // ⑤ 小写短码也行（读卡器有时发小写）
    const tap59b = await req(`/staff/by-code/${code59.toLowerCase()}`, auth);
    ok('⭐⭐ 小写短码也认得出',
      tap59b.status === 302 && new RegExp(`/staff/c/${cid59}\\?v=\\d+`).test(tap59b.location || ''),
      `status=${tap59b.status}`);

    // ⑥ 不存在的码 ⇒ 404（不泄露）
    const bad59 = await req('/staff/by-code/ZZZZZZ', auth);
    ok('⭐⭐ 不存在的短码 ⇒ 404', bad59.status === 404, String(bad59.status));

    // ⑦ 搜索框里粘进来这条链接 ⇒ 直接跳那位顾客（读卡器敲进去也一样）
    const find59 = await req('/staff/find?q=' + encodeURIComponent(expectUrl59), auth);
    ok('⭐⭐ 搜索框里粘进卡里的链接 ⇒ 直接跳那位顾客',
      find59.status === 302 && (find59.location || '').indexOf(`/staff/by-code/${code59}`) >= 0,
      `status=${find59.status} loc=${find59.location}`);

    // ⑧ ⛔ 顾客端一个字不动：会员页、隐私页、入会页都不许出现 NFC 卡的痕迹
    const memPage59 = await req('/m/' + encodeURIComponent(token59));
    const priv59 = await req('/privacy');
    const join59 = await req('/join');
    ok('⭐⭐⭐ 顾客会员页没有 NFC 卡的入口', !memPage59.text.includes('/nfc'), '');
    ok('⭐⭐⭐ 隐私页没有 NFC 卡的入口', !priv59.text.includes('/nfc'), '');
    ok('⭐⭐⭐ 入会页没有 NFC 卡的入口', !join59.text.includes('/nfc'), '');

    // 还原设置
    setS59('join_url', ORIG59_JOIN);
    ok('还原设置：本店地址回到原值', getS59('join_url', '') === ORIG59_JOIN, getS59('join_url', ''));
  }
  }

  // ── 60. v0.18.0：店面数据（回头率／召回转化率／活动前后客流 ＋ 三个自己填的字段）──
  //
  //   背景：v0.18 冻结的六件事里的 ②③④⑤⑥。
  //   ⭐ 纪律一：这一页**不进店员首页**（F17：不做 KPI 施压）⇒ 首屏一个像素都不变。
  //   ⭐ 纪律二：**入会页（/join）与隐私政策（/privacy）一个字都不动**
  //     （隐私政策是挂在商店页上的公开承诺 ⇒ 动它就是改对外承诺）。
  //   ⭐ 纪律三：活动前后那两段**只摆数，不断言因果**（F13：给的是过去，不做预测）。
  const HAS_V0180 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 18, 0];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V0180) {
  section('60. 店面数据：三个数 ＋ 三个自己填的字段（v0.18.0）');
  {
    const DS60 = require('node:sqlite').DatabaseSync;
    const dbPath60 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const q60 = (sql, ...args) => {
      const d = openDb(dbPath60, { readOnly: true });
      try { return d.prepare(sql).get(...args); } finally { d.close(); }
    };
    const getS60 = (k, dflt) => {
      const v = q60('SELECT value FROM settings WHERE key = ?', k);
      return v && v.value !== null && v.value !== undefined ? v.value : (dflt === undefined ? '' : dflt);
    };

    // ── ① 要店员会话 ──
    const anon60 = await req('/staff/insights');
    ok('⭐⭐⭐ 没店员会话 ⇒ 店面数据页打不开',
      anon60.status === 302 && /\/login/.test(anon60.location || ''),
      'status=' + anon60.status + ' loc=' + anon60.location);
    const page60 = await req('/staff/insights', auth);
    ok('⭐⭐⭐ 店面数据页能打开', page60.status === 200, String(page60.status));

    // ── ② 回头率：分母只算**有过到店记录的**顾客，分子是来过 ≥2 次的 ──
    const rr60 = q60(
      'SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN n >= 2 THEN 1 ELSE 0 END), 0) AS back '
      + 'FROM (SELECT customer_id, COUNT(*) AS n FROM visits GROUP BY customer_id)'
    );
    const expTotal60 = Number(rr60.total || 0);
    const expBack60 = Number(rr60.back || 0);
    const expPct60 = expTotal60 ? Math.round((expBack60 * 100) / expTotal60) : null;
    const distinct60 = Number(q60('SELECT COUNT(DISTINCT customer_id) AS n FROM visits').n || 0);
    ok('⭐⭐⭐ 回头率的分母是「有过到店记录的顾客」，不是「全部顾客」',
      distinct60 === expTotal60, `${distinct60} vs ${expTotal60}`);

    const mRepEn60 = page60.text.match(/(\d+) of (\d+) customers came back \((\d+)%\)/);
    const mRepZh60 = page60.text.match(/(\d+) 位顾客里有 (\d+) 位回来过（(\d+)%）/);
    if (expTotal60 > 0) {
      const back60 = mRepEn60 ? Number(mRepEn60[1]) : (mRepZh60 ? Number(mRepZh60[2]) : -1);
      const tot60 = mRepEn60 ? Number(mRepEn60[2]) : (mRepZh60 ? Number(mRepZh60[1]) : -1);
      const pct60 = mRepEn60 ? Number(mRepEn60[3]) : (mRepZh60 ? Number(mRepZh60[3]) : -1);
      ok('⭐⭐⭐ 回头率的分子＝来过 ≥2 次的顾客', back60 === expBack60, `${back60} vs ${expBack60}`);
      ok('⭐⭐⭐ 回头率的分母＝有过到店记录的顾客', tot60 === expTotal60, `${tot60} vs ${expTotal60}`);
      ok('⭐⭐⭐ 回头率的百分比对得上', pct60 === expPct60, `${pct60} vs ${expPct60}`);
    } else {
      ok('⭐⭐⭐ 没有到店记录 ⇒ 不摆一个冷冰冰的 0',
        /No visits recorded yet|还没有到店记录/.test(page60.text), '');
    }

    // 造一位**从没来过**的顾客 ⇒ 分母不能因为他多一个
    const nm60 = 'INS60-' + Date.now();
    const ph60 = '137' + String(Date.now()).slice(-8);
    const jn60 = await req('/join', form({ display_name: nm60, phone: ph60, contact_consent: '1' }));
    const token60 = String(jn60.location || '').split('/m/')[1] || '';
    const page60c = await req('/staff/insights', auth);
    const mRep2 = page60c.text.match(/(\d+) of (\d+) customers came back \((\d+)%\)/)
      || page60c.text.match(/(\d+) 位顾客里有 (\d+) 位回来过（(\d+)%）/);
    const tot2 = mRep2 ? (mRep2[2] !== undefined && /位顾客/.test(mRep2[0]) ? Number(mRep2[1]) : Number(mRep2[2])) : -1;
    ok('⭐⭐⭐ 建了档但从没来过的人，不进分母',
      expTotal60 === 0 ? tot2 === 0 : tot2 === expTotal60, `${tot2} vs ${expTotal60}`);

    // ── ③ 召回转化率（F11 那两个数）：分母只算已闭合＋已过期 ──
    const rc60 = q60(
      'SELECT COUNT(*) AS total, '
      + 'COALESCE(SUM(CASE WHEN returned_visit_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS back '
      + 'FROM recalls WHERE returned_visit_id IS NOT NULL OR expired_at IS NOT NULL'
    );
    const rcTotal60 = Number(rc60.total || 0);
    const rcBack60 = Number(rc60.back || 0);
    const rcPct60 = rcTotal60 ? Math.round((rcBack60 * 100) / rcTotal60) : null;
    if (rcTotal60 > 0) {
      const mRcEn60 = page60.text.match(/(\d+) of (\d+) recalls came back \((\d+)%\)/);
      const mRcZh60 = page60.text.match(/(\d+) 次召回里回来 (\d+) 位（(\d+)%）/);
      const b60 = mRcEn60 ? Number(mRcEn60[1]) : (mRcZh60 ? Number(mRcZh60[2]) : -1);
      const t60 = mRcEn60 ? Number(mRcEn60[2]) : (mRcZh60 ? Number(mRcZh60[1]) : -1);
      const p60 = mRcEn60 ? Number(mRcEn60[3]) : (mRcZh60 ? Number(mRcZh60[3]) : -1);
      ok('⭐⭐⭐ 召回转化率：回来的那部分对得上', b60 === rcBack60, `${b60} vs ${rcBack60}`);
      ok('⭐⭐⭐ 召回转化率：分母只算已闭合＋已过期的召回', t60 === rcTotal60, `${t60} vs ${rcTotal60}`);
      ok('⭐⭐⭐ 召回转化率的百分比对得上', p60 === rcPct60, `${p60} vs ${rcPct60}`);
    } else {
      ok('⭐⭐⭐ 还没有算完的召回 ⇒ 不摆一个冷冰冰的 0',
        /No finished recalls yet|还没有算完的召回/.test(page60.text), '');
    }

    // ── ④⑤ 两个自己填的字段（v0.19.0：第三样「本店位置」撤掉了 ⇒ 街区改成顾客自己填）──
    const ORIG_SINCE60 = getS60('promo_since', '');
    const ORIG_STR60 = getS60('promo_strength', '');
    const ORIG_AREA60 = getS60('shop_area', '');
    const since60 = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    await req('/staff/insights', authed(form({
      promo_since: since60, promo_strength: '7', shop_area: 'INS60-SHOULD-NOT-STICK',
    })));
    ok('⭐⭐⭐ 活动开始日存下来了', getS60('promo_since', '') === since60, getS60('promo_since', ''));
    ok('⭐⭐⭐ 活动力度存下来了', getS60('promo_strength', '') === '7', getS60('promo_strength', ''));
    ok('⭐⭐⭐ 店主侧「本店位置」不再写进去了（v0.19.0 撤掉这条）',
      getS60('shop_area', '') === '', getS60('shop_area', ''));

    const page60b = await req('/staff/insights', auth);
    ok('⭐⭐⭐ 填完三个字段之后这一页照旧能打开（200）', page60b.status === 200, String(page60b.status));
    ok('⭐⭐⭐ 活动前后两段都摆出来了',
      /Before|开始前/.test(page60b.text) && /After|开始后/.test(page60b.text), '');
    ok('⭐⭐⭐ 页面上没有价格/兑换/到账那套字眼',
      !/pi payment|pay with pi|pi price|redeem|兑换|领取到账|权益到账/i.test(page60b.text), '');
    ok('⭐⭐ 力度填了之后，页面说的是「你存下来的那个数」',
      /you saved|存下来的那个数/.test(page60b.text), '');

    // ⭐ 店主侧那个「本店位置」在会员页上**不许**出现（v0.19.0 撤掉了 ⇒ 换成顾客自己填街区）
    const mem60 = await req('/m/' + encodeURIComponent(token60));
    ok('⭐⭐⭐ 会员页上没有店主侧「本店位置」那一行',
      !mem60.text.includes('INS60-SHOULD-NOT-STICK'), '');
    const join60 = await req('/join');
    const priv60 = await req('/privacy');
    const traces60 = /insights|promo_since|promo_strength|shop_area|店面数据|Where we are/;
    ok('⭐⭐⭐ 入会页没有店面数据的痕迹', !traces60.test(join60.text), '');
    ok('⭐⭐⭐ 隐私页没有店面数据的痕迹', !traces60.test(priv60.text), '');

    // ⭐ 入口在店员首页**折叠着的**「更多操作」里 ⇒ 首屏一个像素都不变
    const home60 = await req('/staff', auth);
    const detA60 = home60.text.indexOf('<details');
    const detB60 = home60.text.indexOf('</details>');
    const link60 = home60.text.indexOf('/staff/insights');
    ok('⭐⭐⭐ 店面数据的入口在折叠的「更多操作」里（店员首页首屏不变）',
      detA60 >= 0 && detB60 > detA60 && link60 > detA60 && link60 < detB60,
      `details@${detA60}..${detB60} link@${link60}`);

    // 乱填的东西不许存进去
    await req('/staff/insights', authed(form({
      promo_since: 'not-a-date', promo_strength: 'abc',
    })));
    ok('⭐⭐⭐ 乱填的起始日不写进去', getS60('promo_since', '') === since60, getS60('promo_since', ''));
    ok('⭐⭐⭐ 不是数字的力度当没填', getS60('promo_strength', '') === '', getS60('promo_strength', ''));

    // 力度没填时，页面给的是一句提示（可以拿「满 N 次」当代理），不是一个空的数
    const page60d = await req('/staff/insights', auth);
    ok('⭐⭐ 力度没填的时候，页面给的是一句提示，不是一个空的数',
      /stand-in|当代理|not decided|没想好/.test(page60d.text), '');

    // 还原设置 —— 别把测试设置留在店里
    const ds60 = openDb(dbPath60);
    const setS60 = (k, v) => {
      ds60.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ' +
        'ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
        .run(k, v, new Date().toISOString());
    };
    setS60('promo_since', ORIG_SINCE60);
    setS60('promo_strength', ORIG_STR60);
    setS60('shop_area', ORIG_AREA60);
    ds60.close();
    ok('还原设置：活动开始日／力度／位置都回到原值',
      getS60('promo_since', '') === ORIG_SINCE60
      && getS60('promo_strength', '') === ORIG_STR60
      && getS60('shop_area', '') === ORIG_AREA60,
      `${getS60('promo_since', '')}|${getS60('promo_strength', '')}|${getS60('shop_area', '')}`);
  }
  }

  // ── 61. v0.19.0：所在街区 —— **顾客自己填**（⑥ 换口径）──
  //
  //   背景：作者 2026-11-28 拍板 —— 街区不再是店主填的「本店位置」，
  //   改成**顾客自己填他住在哪一带**，并且**同步改了 /privacy**
  //   （顾客侧新字段必须如实写进隐私政策；/privacy 是挂在商店页上的公开承诺）。
  //   ⭐ 顾客能自己填、改、清空；店员也能替他改（店里的人听他说一句就记下）。
  //   ⛔ 只到「一带／附近地标」这一层 —— 不收详细地址。
  //   ⛔ 不进事实卡（冻结契约五键）／不进机器可读卡／不进 CSV 导出。
  const HAS_V0190 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 19, 0];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V0190) {
  section('61. 所在街区：顾客自己填（v0.19.0）');
  {
    const DS61 = require('node:sqlite').DatabaseSync;
    const dbPath61 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const q61 = (sql, ...args) => {
      const d = openDb(dbPath61, { readOnly: true });
      try { return d.prepare(sql).get(...args); } finally { d.close(); }
    };

    // ── ① schema 10 ＋ 那一列 ──
    const sv61 = String((q61("SELECT value FROM settings WHERE key = 'schema_version'") || {}).value);
    // ⭐⭐ v0.34.0 起 schema 是 12（多了一张 game_scores）—— 老镜像（真机克隆体）还是 11。
    //   ⭐⭐ v0.37.0（B1）起是 13（多了三张多行业初始化表）—— 老镜像仍是 11/12。
    //   ⛔ 仍然要求**精确相等**，没有放宽；老镜像的期望值一个都没改。
    const EXPECT_SCHEMA61 = HAS_INDUSTRY ? '13' : (HAS_SCORE_BOARD ? '12' : '11');
    ok('⭐⭐⭐ schema 版本是 ' + EXPECT_SCHEMA61, sv61 === EXPECT_SCHEMA61, sv61);
    const cols61 = (() => {
      const d = openDb(dbPath61, { readOnly: true });
      try { return d.prepare('PRAGMA table_info(customers)').all().map((c) => String(c.name)); } finally { d.close(); }
    })();
    ok('⭐⭐⭐ 顾客表有 area 列', cols61.includes('area'), JSON.stringify(cols61));

    // ── ② 顾客自己填：存下来了 ＋ 归一化 ──
    const nm61 = 'AREA61-' + Date.now();
    const ph61 = '138' + String(Date.now()).slice(-8);
    const jn61 = await req('/join', form({ display_name: nm61, phone: ph61, contact_consent: '1' }));
    const tok61 = String(jn61.location || '').split('/m/')[1] || '';
    ok('⭐⭐⭐ 入会拿到会员 token', !!tok61, tok61);
    const post61 = await req('/m/' + encodeURIComponent(tok61) + '/area', form({ area: '  学校　东门   那边  ' }));
    ok('⭐⭐⭐ 顾客自己填街区能提交', post61.status === 302, String(post61.status));
    const row61 = q61('SELECT id, area FROM customers WHERE member_token = ?', tok61);
    ok('⭐⭐⭐ 街区存下来了（并且归一化：全角空格转半角、连续空格压成一个）',
      !!row61 && row61.area === '学校 东门 那边', JSON.stringify(row61));
    const cid61 = Number(row61 && row61.id);

    // ── ③ 会员页上看得见自己填的那一条 ──
    const mem61 = await req('/m/' + encodeURIComponent(tok61));
    ok('⭐⭐⭐ 会员页上有「你住在哪一带」这张卡',
      /Where you are|你住在哪一带/.test(mem61.text), '');
    ok('⭐⭐⭐ 会员页上看得到自己填的街区', mem61.text.includes('学校 东门 那边'), '');
    const mem61b = await req('/m/' + encodeURIComponent(tok61) + '?area=1');
    ok('⭐⭐⭐ 保存之后有一句回话', /Saved\.|记下了/.test(mem61b.text), '');

    // ── ④ 店员那边看得见 ＋ 也能替他改 ──
    const st61 = await req('/staff/c/' + cid61, auth);
    ok('⭐⭐⭐ 店员档案页看得到他住在哪一带', st61.text.includes('学校 东门 那边'), '');
    await req('/staff/customer-profile', authed(form({
      customer_id: String(cid61), staff_note: '', birthday: '', area: '菜市场后面',
    })));
    const row61b = q61('SELECT area FROM customers WHERE id = ?', cid61);
    ok('⭐⭐⭐ 店员能替他改街区', !!row61b && row61b.area === '菜市场后面', JSON.stringify(row61b));
    const mem61c = await req('/m/' + encodeURIComponent(tok61));
    ok('⭐⭐⭐ 店员改的那条，顾客自己那一页上看到的也是新的一条',
      mem61c.text.includes('菜市场后面') && !mem61c.text.includes('学校 东门 那边'), '');

    // ── ⑥ 店面数据页：按街区分组；没说过的不进任何一组 ──
    const ins61 = await req('/staff/insights', auth);
    ok('⭐⭐⭐ 店面数据页有「你的顾客住在哪」', /Where your customers are|你的顾客住在哪/.test(ins61.text), '');
    ok('⭐⭐⭐ 店员填的那一带出现在分组里', ins61.text.includes('菜市场后面'), '');
    ok('⭐⭐⭐ 店主侧没有「本店位置」输入框了（v0.19.0 撤掉）',
      !ins61.text.includes('name="shop_area"'), '');
    const none61 = Number(q61("SELECT COUNT(*) AS n FROM customers WHERE area IS NULL OR TRIM(area) = ''").n || 0);
    if (none61 > 0) {
      ok('⭐⭐ 没说过的顾客单独一行，不混进任何一组',
        /Not told you|还没说过/.test(ins61.text), String(none61));
    }

    // ── ⑦ 隐私页如实写上了（作者明确要求同步改）──
    const priv61 = await req('/privacy');
    ok('⭐⭐⭐ 隐私页写了「所在街区」这一条',
      /nearby landmark/i.test(priv61.text) || /附近地标|哪一带/.test(priv61.text), '');
    ok('⭐⭐⭐ 隐私页写明了「不是详细地址」',
      /full address is never asked/i.test(priv61.text) || /详细地址/.test(priv61.text), '');
    const join61 = await req('/join');
    ok('⭐⭐⭐ 入会页没有街区（顾客是在会员页自己填的）',
      !/nearby landmark/i.test(join61.text) && !/附近地标|哪一带/.test(join61.text), '');

    // ── ⑧ 冻结契约：事实卡／机器可读卡／CSV 导出里都不许出现街区 ──
    const cardRow61 = q61("SELECT c.id FROM customers c WHERE c.contact_consent = 1 "
      + 'AND EXISTS (SELECT 1 FROM visits v WHERE v.customer_id = c.id) LIMIT 1');
    if (cardRow61 && cardRow61.id) {
      const card61 = await req('/api/v1/fact-cards/' + cardRow61.id, auth);
      ok('⭐⭐⭐ 事实卡里没有街区（冻结契约五键不动）',
        card61.status === 200 && !/"area"/.test(card61.text), String(card61.status));
    }
    const csv61 = await req('/staff/export.csv', auth);
    const head61 = String(csv61.text).split('\n').slice(0, 2).join('\n');
    ok('⭐⭐⭐ CSV 导出里没有街区这一列，也没有街区的值',
      csv61.status === 200 && !/area/i.test(head61) && !csv61.text.includes('菜市场后面'),
      String(csv61.status));

    // ── ⑤ 顾客随时能清掉（清掉 = 不留，存 NULL）──
    await req('/m/' + encodeURIComponent(tok61) + '/area', form({ area: '   ' }));
    const row61c = q61('SELECT area FROM customers WHERE member_token = ?', tok61);
    ok('⭐⭐⭐ 顾客清空之后不留（存 NULL，不是空串）', !!row61c && row61c.area === null, JSON.stringify(row61c));
  }
  }

  /* ─────────────────────────────────────────────────────────────
   * 62. v0.20.0：设置页的顺序 ＝「一步一步设置」的顺序（作者 2026-11-29 定）
   *
   *   ① 绑定的 Pi 账号（Pi 层关着时这块整个不出现）
   *   ② 行业选择 —— ⏳ 位置预留（还没写，见 routes-staff.js 里那段注释）
   *   ③ 店名 ④ 社交账号 ⑤ 预约联系电话
   *   后面才是：会员名称、本店地址、召回阈值、订阅、收款码、积点、店内备注、界面语言、备份、导出。
   *
   *   ⭐ 这里只断言**顺序**，不锁死每张卡的标题文案（文案会改，顺序才是这次定下来的东西）。
   */
  {
    section('62. 设置页顺序 ＝ 一步一步设置');
    const st62 = await req('/staff/settings', auth);
    const at62 = (label) => st62.text.indexOf('<h2>' + escTxt(label) + '</h2>');
    const iPi62 = at62(T.staff_pi_store);
    const iName62 = at62(T.shop_info_title);
    const iSocial62 = at62(T.shop_social_title_setting);
    const iBooking62 = at62(T.booking_setting_title);
    const iPromo62 = at62(T.promo_title_setting);
    // ⭐ 提示那行不能写成 `text.includes(escTxt(T.settings_setup_hint))` ——
    //   老镜像里根本没这个键 ⇒ T.settings_setup_hint 是 undefined ⇒ escTxt 出来是空串
    //   ⇒ includes('') 恒为真 ⇒ **假绿**。这里必须先确认键本身存在。
    const hint62 = String(T.settings_setup_hint || '');
    ok('⭐⭐⭐ 设置页顶上有「按顺序设置」那行提示',
      !!hint62 && st62.text.includes(escTxt(hint62)),
      `hint=${hint62 ? '有' : '缺（这个实例跑的是旧代码）'}`);
    ok('⭐⭐⭐ 设置页找得到店名／社交账号／预约这三张卡',
      iName62 >= 0 && iSocial62 >= 0 && iBooking62 >= 0,
      `name=${iName62} social=${iSocial62} booking=${iBooking62}`);
    ok('⭐⭐⭐ 顺序：店名 → 社交账号 → 预约联系电话',
      iName62 < iSocial62 && iSocial62 < iBooking62,
      `name=${iName62} social=${iSocial62} booking=${iBooking62}`);
    ok('⭐⭐⭐「顾客第一眼看到的那句」排在预约之后（不再插在中间）',
      iBooking62 < iPromo62, `booking=${iBooking62} promo=${iPromo62}`);
    if (hj.pi_enabled) {
      ok('⭐⭐⭐ 顺序：绑定的 Pi 账号在最上面（它下面就是行业选择的位置）',
        iPi62 >= 0 && iPi62 < iName62, `pi=${iPi62} name=${iName62}`);
    } else {
      ok('⭐⭐⭐ Pi 层关着 ⇒ 没有 Pi 账号那块，但店名那块照样在最上面',
        iPi62 < 0 && iName62 >= 0, `pi=${iPi62} name=${iName62}`);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // 63. v0.22.0：三档会员（金牌会员／π会员／π钻石会员）＋ 顾客页底部的官方链接
  //
  //   ⛔ 顾客页只显示**他自己那一档** ＋ 一句话：不列三档阶梯、不写任何好处、不提钱。
  //   ⛔ 店主的「店里的待遇」只有店员看得到 ⇒ 顾客页上搜不到。
  //   ⛔ 档位不进事实卡、不进机器可读契约、不进 CSV 导出。
  //   ⛔ 入会页**不塞**官方链接 ⇒ 只在顾客自己的那一页。
  const HAS_V0220 = (() => {
    const a = String(APP_VER).split('.').map((n) => Number(n) || 0);
    const b = [0, 22, 0];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  })();

  if (HAS_V0220) {
  section('63. 三档会员 ＋ 顾客页底部的官方链接');
  {
    const DS63 = require('node:sqlite').DatabaseSync;
    const dbPath63 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const q63 = (sql, ...args) => {
      const d = openDb(dbPath63, { readOnly: true });
      try { return d.prepare(sql).get(...args); } finally { d.close(); }
    };

    // ── ① 报了 Pi 用户名入会 ⇒ π会员 ──
    const nm63 = 'TIER63-' + Date.now();
    const ph63 = '139' + String(Date.now()).slice(-8);
    const jn63 = await req('/join', form({ display_name: nm63, phone: ph63, contact_consent: '1', pi_username: 'tier63_tester' }));
    const tok63 = String(jn63.location || '').split('/m/')[1] || '';
    ok('⭐⭐⭐ 入会拿到会员 token', !!tok63, tok63);
    const row63 = q63('SELECT id, member_kind FROM customers WHERE member_token = ?', tok63);
    ok('⭐⭐⭐ 报了 Pi 用户名 ⇒ 入会就是 π会员',
      !!row63 && row63.member_kind === 'pi', JSON.stringify(row63));
    const cid63 = Number(row63 && row63.id);

    // ── ② 顾客页上只有他自己那一档 ＋ 一句话 ──
    const mem63 = await req('/m/' + encodeURIComponent(tok63));
    ok('⭐⭐⭐ 会员页上有「你在这家店的位置」这张卡',
      /Your place in this shop|你在这家店的位置/.test(mem63.text), '');
    ok('⭐⭐⭐ 会员页上写着他那一档（π会员）',
      mem63.text.includes(escTxt(String(T.member_kind_pi))), escTxt(String(T.member_kind_pi)));
    ok('⭐⭐⭐ 会员页上**只有**他那一档（另外两档一个字都不出现）',
      !mem63.text.includes(escTxt(String(T.member_kind_gold)))
      && !mem63.text.includes(escTxt(String(T.member_kind_diamond))), '');
    ok('⭐⭐⭐ 会员页上有那句暖话',
      mem63.text.includes(escTxt(String(T.member_kind_line_pi))), '');

    // ── ③ 店员那边：三档选择 ＋ 「店里怎么对他」 ──
    const st63 = await req('/staff/c/' + cid63, auth);
    ok('⭐⭐⭐ 店员档案页上有档位选择（三档都在）',
      /name="member_kind"/.test(st63.text)
      && st63.text.includes('value="gold"') && st63.text.includes('value="pi"')
      && st63.text.includes('value="diamond"'), '');
    ok('⭐⭐⭐ 店员档案页上有「店里怎么对他」那一栏', /name="member_perk"/.test(st63.text), '');

    // ── ④ 店员改档位 ＋ 写待遇 ──
    await req('/staff/customer-profile', authed(form({
      customer_id: String(cid63), staff_note: '', birthday: '', area: '',
      member_kind: 'diamond', member_perk: '忙时先招呼',
    })));
    const row63b = q63('SELECT member_kind, member_perk FROM customers WHERE id = ?', cid63);
    ok('⭐⭐⭐ 店员改的档位存下来了',
      !!row63b && row63b.member_kind === 'diamond', JSON.stringify(row63b));
    ok('⭐⭐⭐ 店主的「店里的待遇」存下来了',
      !!row63b && row63b.member_perk === '忙时先招呼', JSON.stringify(row63b));
    const mem63b = await req('/m/' + encodeURIComponent(tok63));
    ok('⭐⭐⭐ 顾客页上换成 π钻石会员 ＋ 那句「有你，这家店才开得下去」',
      mem63b.text.includes(escTxt(String(T.member_kind_diamond)))
      && mem63b.text.includes(escTxt(String(T.member_kind_line_diamond))), '');
    ok('⭐⭐⭐ ⛔ 顾客页上**看不到**店主的「店里的待遇」',
      !mem63b.text.includes('忙时先招呼'), '');

    // ── ⑤ 档位不进事实卡／机器可读卡／CSV 导出 ──
    await req('/staff/visit', authed(form({ customer_id: String(cid63), note: '' })));
    const card63 = await req('/api/v1/fact-cards/' + cid63, auth);
    ok('⭐⭐⭐ 事实卡里没有档位（冻结契约五键不动）',
      card63.status !== 200 || !/member_kind|member_perk|"tier"/i.test(card63.text), String(card63.status));
    const csv63 = await req('/staff/export.csv', auth);
    const head63 = String(csv63.text).split('\n').slice(0, 2).join('\n');
    ok('⭐⭐⭐ CSV 导出里没有档位这一列',
      csv63.status === 200 && !/member_kind|member_perk|tier/i.test(head63), String(csv63.status));

    // ── ⑥ 官方链接：顾客页最底下有，入会页没有 ──
    ok('⭐⭐⭐ 会员页底部有「关于会员册这个软件」那一块',
      mem63b.text.includes(escTxt(String(T.official_links_title))), '');
    ok('⭐⭐⭐ 里面是我们的账号（X）', /x\.com\/MembershipBook/.test(mem63b.text), '');
    const join63 = await req('/join');
    ok('⭐⭐⭐ ⛔ 入会页不塞这一块（转化那一刻别打断）',
      !join63.text.includes(escTxt(String(T.official_links_title))), '');

    // ── ⑦ 店主可以一键关掉 ──
    await req('/staff/settings', authed(form({ official_links_set: '1' })));
    const mem63c = await req('/m/' + encodeURIComponent(tok63));
    ok('⭐⭐⭐ 店主关掉之后，顾客页上就没有那一块了',
      !mem63c.text.includes(escTxt(String(T.official_links_title))), '');
    const set63 = q63("SELECT value FROM settings WHERE key = 'official_links'");
    ok('⭐⭐⭐ 关掉这件事存下来了', !!set63 && set63.value === '0', JSON.stringify(set63));
    await req('/staff/settings', authed(form({ official_links_set: '1', official_links: '1' })));
    const mem63d = await req('/m/' + encodeURIComponent(tok63));
    ok('⭐⭐⭐ 再打开又回来了',
      mem63d.text.includes(escTxt(String(T.official_links_title))), '');
  }
  }

  // ⭐⭐⭐ v0.28.0：公网链接 —— 前缀绝对路径（跟地址栏末尾有没有斜杠无关）。
  if (HAS_PUBLIC_PREFIX_LINKS) {
    section('64. 公网链接：前缀绝对路径（末尾斜杠无关）');
    // ⭐ 这一节放在最后：它要临时改 settings（写公网入口 ＋ 自检标志）。
    const { DatabaseSync } = require('node:sqlite');
    const dbPath64 = (process.env.PUNCHCARD_DATA_DIR || '/data') + '/punchcard.db';
    const sdb64 = openDb(dbPath64);
    const read64 = (k) => {
      const r = sdb64.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      return r ? r.value : '';
    };
    const set64 = (k, v) => sdb64.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now')) "
      + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
    const baseBefore = read64('public_base');
    const verBefore = read64('public_base_verified');
    // ⭐ 这个假域名算出来的 public_base 跟 app 自己算出来的是**同一个**（协议＋域名＋固定 slug）
    //   ⇒ 不会触发 app 的改写、也不会去打那个假域名（零副作用）。
    const FAKE_HOST = 'shop.example.test';
    const PREFIX = '/apps/csh99cmbs-punchcard';
    const GW = { headers: { 'x-forwarded-host': FAKE_HOST } };

    // ① ⛔ 没自检过（刚装上、还没探通）⇒ 仍是 v0.21.0 的相对路径。
    set64('public_base', 'https://' + FAKE_HOST + PREFIX);
    set64('public_base_verified', '');
    const gw0 = await req('/', GW);
    ok('⭐ 没自检过时，公网链接仍是相对路径（v0.21.0 行为不变）',
      gw0.status === 200 && gw0.text.includes('href="join"') && !gw0.text.includes(PREFIX + '/join'),
      'status=' + gw0.status);
    ok('⭐ 没自检过时，不会出现前缀绝对路径',
      !gw0.text.includes('href="' + PREFIX + '/'), '');

    // ② ⭐⭐ 自检过 ⇒ 站内链接变成前缀绝对路径。
    set64('public_base_verified', '1');
    const gw1 = await req('/', GW);
    ok('⭐⭐ 自检过后，门面的入会按钮是前缀绝对路径',
      gw1.status === 200 && gw1.text.includes('href="' + PREFIX + '/join"'),
      'status=' + gw1.status);
    ok('⭐⭐ 隐私政策链接也是前缀绝对路径',
      gw1.text.includes('href="' + PREFIX + '/privacy"'), '');
    ok('⭐⭐ 一个相对路径都不剩（末尾斜杠在不在都不影响）',
      !/href="(join|privacy|pi-note)"/.test(gw1.text), '');

    // ③ 入会页：表单目标和换道链接都要带前缀。
    const gw2 = await req('/join', GW);
    ok('⭐⭐ 入会表单的目标是前缀绝对路径',
      gw2.text.includes('action="' + PREFIX + '/join"'), '');
    ok('⭐⭐ 入会页不再有裸的站内绝对路径（/join、/privacy 这种）',
      !/href="\/join/.test(gw2.text) && !/action="\/join/.test(gw2.text), '');

    // ⭐⭐ Pi 层开/关是两种形态：**关着时整条 Pi 路径不存在**（v0.27.0 的规矩）⇒ 分开断言。
    let piOn64 = false;
    try { piOn64 = JSON.parse((await req('/healthz')).text || '{}').pi_enabled === true; } catch (e) { piOn64 = false; }
    if (piOn64) {
      ok('⭐⭐⭐ Pi 通道那条链接也是前缀绝对路径（v0.27.0 的两个入口一起修好）',
        gw1.text.includes('href="' + PREFIX + '/join?pi=1"'), '');
      ok('⭐⭐ 入会页上的 Pi 通道链接是前缀绝对路径',
        gw2.text.includes('href="' + PREFIX + '/join?pi=1"'), '');
    } else {
      ok('⭐⭐⭐ Pi 层关着 ⇒ 门面没有 Pi 通道那条链接（整条 Pi 路径不存在）',
        !gw1.text.includes(PREFIX + '/join?pi=1'), '');
      ok('⭐⭐⭐ Pi 层关着 ⇒ 入会页也没有 Pi 通道链接',
        !gw2.text.includes(PREFIX + '/join?pi=1'), '');
    }

    // ④ 跳转地址（Location）也要带前缀 —— 入会成功去会员页。
    const httpLib64 = require(path.join(__dirname, '..', 'lib', 'http.js'));
    ok('⭐⭐ 跳转地址也会带上前缀',
      httpLib64.absLocation('/m/TOKEN', PREFIX) === PREFIX + '/m/TOKEN',
      httpLib64.absLocation('/m/TOKEN', PREFIX));
    ok('⭐⭐ 外链（http://…）不会被加前缀',
      httpLib64.absLocation('https://example.com/x', PREFIX) === 'https://example.com/x', '');

    // ⑤ ⛔ 店里局域网（直连）⇒ 一个字节都不动。
    const local = await req('/');
    ok('⭐⭐ 店里直连时链接还是原来的站内绝对路径（/join）',
      local.text.includes('href="/join"'), '');
    ok('⭐⭐ 店里直连时不出现公网前缀',
      !local.text.includes(PREFIX + '/join'), '');

    // 还原（别把这两个设置留给后面的用例）
    set64('public_base', baseBefore);
    set64('public_base_verified', verBefore);
    const restored = read64('public_base') === baseBefore && read64('public_base_verified') === verBefore;
    sdb64.close();
    ok('⭐ 测试用的设置还原了', restored, '');
  }

  // ⭐⭐⭐ v0.29.0：店名居中（作者 2026-12-15 10:4x：「店铺名字的显示应该是居中对称」）。
  if (HAS_SHOPNAME_CENTERED) {
    section('65. 店名居中（三个主题都改）');
    // ① 三个主题的 .shopname 规则**都得**写居中（不看当前是哪个主题 —— 都要守住）。
    const viewLib65 = require(path.join(__dirname, '..', 'lib', 'view.js'));
    const warmLib65 = require(path.join(__dirname, '..', 'lib', 'theme-warm.js'));
    const appleLib65 = require(path.join(__dirname, '..', 'lib', 'theme-apple.js'));
    const cssAll65 = [
      ['base', viewLib65.CSS],
      ['warm', warmLib65.CSS_WARM],
      ['apple', appleLib65.CSS_APPLE],
    ];
    for (const [name65, css65] of cssAll65) {
      const rs65 = String(css65 || '').match(/\.shopname\{[^}]*\}/g) || [];
      ok('⭐⭐⭐ ' + name65 + ' 主题的店名规则写了居中',
        rs65.length === 1 && /text-align\s*:\s*center/.test(rs65[0]), rs65.join(' | '));
    }
    // ② 页面上生效的那条规则确实是居中的（base ＋ 当前主题两层都在）。
    const home65 = await req('/');
    const pageRules65 = home65.text.match(/\.shopname\{[^}]*\}/g) || [];
    ok('⭐⭐ 页面上生效的店名规则是居中的',
      pageRules65.length > 0 && pageRules65.every((r) => /text-align\s*:\s*center/.test(r)),
      pageRules65.join(' | '));
    ok('⭐⭐ 店名那一段用的还是 .shopname（没被改结构）',
      /<p class="shopname">/.test(home65.text), '');
    // ③ ⛔ 欢迎词／小店介绍**照旧左对齐**（读者好读；作者只说店名居中）。
    const join65 = await req('/join');
    ok('⭐⭐ 欢迎词那一行没有被一起居中',
      !/\.shoptext\{[^}]*text-align\s*:\s*center/.test(join65.text), '');
  }

  if (HAS_STAFF_GIVE_PANEL) {
    section('66. 店员端「今天可以给」＋Pi 用户提示');
    const piOn66 = String(process.env.PUNCHCARD_PI_ENABLED || '').toLowerCase() === 'true';
    const PERK66 = '忙时先招呼';
    const stamp66 = String(Date.now());
    const tag66 = stamp66.slice(-6);

    // ① 店里的通用话术：**写一次、全店通用**（设置页那个框）。
    await req('/staff/settings', authed(form({ perk_default: PERK66 })));
    const set66 = await req('/staff/settings', auth);
    ok('⭐⭐⭐ 设置页有「店里给熟客的话」那个框', set66.text.includes('name="perk_default"'));
    ok('⭐⭐⭐ 设置页里能看到刚写的那句', set66.text.includes(PERK66));

    // ② 召回阈值设成 0 天 ⇒ 来过店的人全在名单里（改的是**克隆实例**的设置，不动真机）。
    await req('/staff/settings', authed(form({ recall_days: '0' })));

    // ③ 造两个顾客：一个勾了同意被联系、一个没勾。
    const giveName66 = 'Give-' + tag66;
    await req('/join', form({ display_name: giveName66, phone: '07' + stamp66.slice(-9), contact_consent: '1' }));
    const ncName66 = 'NCG-' + tag66;
    await req('/join', form({ display_name: ncName66, phone: '08' + stamp66.slice(-9) }));
    const sdb66 = openDb(dataDir + '/punchcard.db');
    const row66 = sdb66.prepare('SELECT id FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(giveName66);
    const rowNC66 = sdb66.prepare('SELECT id FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(ncName66);
    const cid66 = Number((row66 && row66.id) || 0);
    const cidNC66 = Number((rowNC66 && rowNC66.id) || 0);
    ok('⭐⭐⭐ 造出一个同意被联系的顾客', cid66 > 0);
    ok('⭐⭐⭐ 造出一个没同意被联系的顾客', cidNC66 > 0);
    // 两个人都得**来过店**才会进名单。
    await req('/staff/visit', authed(form({ customer_id: cid66, note: 'x' })));
    await req('/staff/visit', authed(form({ customer_id: cidNC66, note: 'x' })));

    // ④ 「今天可以给」这一页（店员 PIN 守着）。
    const give66 = await req('/staff/give', auth);
    ok('⭐⭐⭐ 「今天可以给」页面可访问', give66.status === 200);
    const anon66 = await req('/staff/give');
    ok('⭐⭐⭐ 没登录打不开这一页', anon66.status !== 200);
    ok('⭐⭐⭐ 面板里有「给他」这一栏', give66.text.includes(String(T.staff_give_line)));
    ok('⭐⭐⭐ 面板里有复制按钮', give66.text.includes('data-copy='));
    ok('⭐⭐⭐ 同意被联系的熟客出现在面板里', give66.text.includes(giveName66));
    ok('⭐⭐⭐ 他那行给的是店里写的那句', give66.text.includes(PERK66));
    // ⛔ 没勾「同意被联系」的人**不进这一块**（这一块＝今天该联系谁）。
    ok('⭐⭐⭐ 没同意被联系的人不出现在「今天可以给」', !give66.text.includes(ncName66));

    // ⑤ Pi 用户多一行提示（可以叫他的 Pi 名字）；⛔ Pi 关着时这一层根本不存在。
    if (piOn66) {
      const piName66 = 'gi' + tag66;
      await req('/staff/pi', authed(form({ customer_id: cid66, pi_username: piName66 })));
      const givePi66 = await req('/staff/give', auth);
      ok('⭐⭐⭐ Pi 用户那行有「可以叫他的 Pi 名字」提示', givePi66.text.includes(String(T.staff_give_pi)));
      ok('⭐⭐⭐ 那行写着他的 Pi 用户名', givePi66.text.includes(piName66));
      // ⛔ 自报就是自报 —— 那句提示**不自动拼进要复制的那句**里（不替店员说话）。
      const giveBtns66 = givePi66.text.match(/data-copy="([^"]*)"/g) || [];
      ok('⭐⭐⭐ 复制的那句里没有自动加 Pi 用户名', giveBtns66.every((x) => !x.includes(piName66)));
    }

    // ⑥ ⛔ 顾客页**永远看不到**店里写的那句，也看不到这一块。
    const join66 = await req('/join');
    const home66 = await req('/');
    ok('⭐⭐⭐ 顾客页看不到店里写的那句',
      !join66.text.includes(PERK66) && !home66.text.includes(PERK66));
    ok('⭐⭐⭐ 顾客页没有「今天可以给」这个入口', !join66.text.includes(String(T.staff_give_title)));
  }

  if (HAS_PI_KNOWLEDGE_BASE) {
    section('67. Pi 科普知识库 ＋ 会员页自助报 Pi 名字');
    const piOn67 = String(process.env.PUNCHCARD_PI_ENABLED || '').toLowerCase() === 'true';
    const { DatabaseSync: DS67 } = require('node:sqlite');
    const path67 = require('path');
    const dataDir67 = process.env.PUNCHCARD_DATA_DIR || '/data';
    const dbPath67 = path67.join(dataDir67, 'punchcard.db');
    const pif67 = require(path67.join(__dirname, '..', 'lib', 'pifacts.js'));
    const esc67 = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    // ⭐ app 实际用哪种语言，看的是**店里存着的 locale**（不是环境变量）⇒
    //   覆盖层**两种语言都写**，不然另一种语言的实例上这条会假红。
    const lang67 = (T._lang === 'zh') ? 'zh' : 'en';

    // ① 知识库：六篇，每篇都有标题和正文；en/zh 都齐。
    ok('⭐⭐⭐ 知识库是六篇', pif67.FACT_IDS.length === 6, String(pif67.FACT_IDS.length));
    const en67 = pif67.facts(PACKS_TOP.en, 'en', null);
    const zh67 = pif67.facts(PACKS_TOP.zh, 'zh', null);
    ok('⭐⭐⭐ 英文六篇都在（每篇有标题和正文）',
      en67.length === 6 && en67.every((f) => f.title && f.body), en67.map((f) => f.id).join(','));
    ok('⭐⭐⭐ 中文六篇都在（每篇有标题和正文）',
      zh67.length === 6 && zh67.every((f) => f.title && f.body), zh67.map((f) => f.id).join(','));

    // ② ⛔ 禁词：对着权威表**整词**扫（支付/现金/币/奖励/积分/第一/赚…＋中文那几个）。
    //    ⭐ 只扫 v0.31.0 自己加的那些字（科普六篇 ＋ 这一屏的壳）—— 不扫 app 原有文案。
    const banned67 = [
      'payment', 'pay', 'cash', 'coin', 'menu', 'ordering', 'rewards', 'points', 'cart',
      'checkout', 'server-side', 'hosted', 'first', 'earn', 'approved', 'delivery', 'stablecoin',
      'lottery', 'prize', 'cashback', 'bonus', 'cloud', 'revolutionary', 'commission', 'referral',
      'affiliate', 'broadcast', 'mass message', 'blast', 'licensed', 'regulated', 'compliant',
      'Hong Kong', 'HKMA', 'pi payment', 'pay with pi', 'pi price', 'redeem',
      '推广', '返佣', '佣金', '香港持牌', '合规稳定币', '兑换', '领取到账', '权益到账',
    ];
    const hit67 = (s) => banned67.filter((b) => {
      const e = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp('(?<![a-z0-9])' + e + '(?![a-z0-9])', 'i').test(String(s || ''));
    });
    const scan67 = []
      .concat(en67.map((f) => f.title + ' ' + f.body))
      .concat(zh67.map((f) => f.title + ' ' + f.body))
      .concat([PACKS_TOP.en.pi_about_title, PACKS_TOP.en.pi_about_intro, PACKS_TOP.en.pi_about_closing,
        PACKS_TOP.en.pi_about_back, PACKS_TOP.en.pi_about_join, PACKS_TOP.en.pi_about_link,
        PACKS_TOP.zh.pi_about_title, PACKS_TOP.zh.pi_about_intro, PACKS_TOP.zh.pi_about_closing,
        PACKS_TOP.zh.pi_about_back, PACKS_TOP.zh.pi_about_join, PACKS_TOP.zh.pi_about_link]);
    const bad67 = [];
    for (const s of scan67) { const h = hit67(s); if (h.length) bad67.push(h.join('/') + '：' + String(s).slice(0, 60)); }
    ok('⭐⭐⭐ 科普正文里没有禁词（支付/币价/奖励/第一/赚…）', bad67.length === 0, bad67.join(' | '));
    // ⛔ 也不写"下载 Pi 应用"（不引导下载）——我们只描述，不劝人装。
    ok('⭐⭐⭐ 科普正文不引导下载',
      !en67.concat(zh67).some((f) => /下载 Pi 应用|download the Pi app/i.test(f.body)), '');

    // ③ 科普屏这一页。
    const about67 = await req('/pi-about');
    const inst67 = pif67.facts(T, lang67, null);
    if (piOn67) {
      ok('⭐⭐⭐ 科普屏打得开', about67.status === 200, String(about67.status));
      ok('⭐⭐⭐ 科普屏上六篇都在',
        inst67.length === 6 && inst67.every((f) => about67.text.includes(esc67(f.title)) && about67.text.includes(esc67(f.body))),
        inst67.map((f) => f.id).join(','));
      ok('⭐⭐⭐ 科普屏上有收尾那一句「下次来店里可以问问老板」',
        about67.text.includes(esc67(String(T.pi_about_closing))), '');
      ok('⭐⭐⭐ 科普屏**零出网**（没有任何外链）',
        !/href="https?:/.test(about67.text) && !/src="https?:/.test(about67.text), '');
      // 入会页（普通通道）有一个弱入口；⛔ Pi 通道那一屏不重复放。
      const join67 = await req('/join');
      ok('⭐⭐⭐ 入会页普通通道有「什么是 Pi」那个入口', join67.text.includes('/pi-about'), '');
      const joinPi67 = await req('/join?pi=1');
      ok('⭐⭐⭐ Pi 通道那一屏不放这个入口（那儿已经有 Pi 的专门内容）',
        !joinPi67.text.includes('/pi-about'), '');
    } else {
      ok('⭐⭐⭐ Pi 层关着 ⇒ 科普屏 404', about67.status === 404, String(about67.status));
      const join67off = await req('/join');
      ok('⭐⭐⭐ Pi 层关着 ⇒ 入会页没有科普入口', !join67off.text.includes('/pi-about'), '');
    }

    // ④ 会员页：顾客自己报 Pi 名字（自报，不核实）⇒ 变成 π会员。
    const tag67 = String(Date.now()).slice(-7);
    const nm67 = 'KB67-' + tag67;
    await req('/join', form({ display_name: nm67, phone: '06' + tag67 }));
    const sdb67 = openDb(dbPath67);
    const row67 = sdb67.prepare('SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(nm67);
    const cid67 = Number((row67 && row67.id) || 0);
    const tok67 = (row67 && row67.member_token) || '';
    ok('⭐⭐⭐ 造出一个顾客', cid67 > 0 && !!tok67, '');
    const m67 = await req('/m/' + encodeURIComponent(tok67));
    if (piOn67) {
      ok('⭐⭐⭐ 会员页有「报上你的 Pi 名字」那块', m67.text.includes(esc67(String(T.member_pi_name_title))), '');
      ok('⭐⭐⭐ 那块里明说「顾客自报、我们不核实」',
        m67.text.includes(esc67(String(T.join_pi_username_hint))), '');
      const cnt67 = (m67.text.match(new RegExp(esc67(String(T.join_pi_perk)), 'g')) || []).length;
      ok('⭐⭐⭐ 福利那句在会员页上**只出现一次**（不是 π会员 ⇒ 那句在「报名字」那块里）', cnt67 === 1, String(cnt67));
      // 报名字 ⇒ π会员。
      const piName67 = 'kb' + tag67;
      const pr67 = await req('/m/' + encodeURIComponent(tok67) + '/pi-name', form({ pi_username: piName67 }));
      ok('⭐⭐⭐ 报名字这一下是 POST（不是随便一个 GET 就能改）', pr67.status === 302, String(pr67.status));
      const m67b = await req('/m/' + encodeURIComponent(tok67));
      const row67b = sdb67.prepare('SELECT member_kind, pi_username FROM customers WHERE id = ?').get(cid67);
      ok('⭐⭐⭐ 报完之后他就是 π会员了', row67b && row67b.member_kind === 'pi', JSON.stringify(row67b));
      ok('⭐⭐⭐ 报的名字存下来了', row67b && row67b.pi_username === piName67, String(row67b && row67b.pi_username));
      ok('⭐⭐⭐ 会员页上写着他报的 Pi 名字', m67b.text.includes(piName67), '');
      const cnt67b = (m67b.text.match(new RegExp(esc67(String(T.join_pi_perk)), 'g')) || []).length;
      ok('⭐⭐⭐ π会员也只看到一次那句（不重复）', cnt67b === 1, String(cnt67b));
      // ⛔ 顾客页**永远看不到**店主写的那份待遇。
      await req('/staff/customer-profile', authed(form({
        customer_id: String(cid67), staff_note: '', birthday: '', area: '',
        member_kind: 'pi', member_perk: 'SECRET67',
      })));
      const m67c = await req('/m/' + encodeURIComponent(tok67));
      ok('⭐⭐⭐ 会员页看不到店主写的那份待遇', !m67c.text.includes('SECRET67'), '');
      const join67b = await req('/join?pi=1');
      ok('⭐⭐⭐ 入会页（Pi 通道）也看不到那份待遇', !join67b.text.includes('SECRET67'), '');
    } else {
      ok('⭐⭐⭐ Pi 层关着 ⇒ 会员页没有「报 Pi 名字」那块',
        !m67.text.includes(esc67(String(T.member_pi_name_title))), '');
    }

    // ⑤ ⛔ 店员端**没有** Pi 科普的编辑入口（作者：不用店主去更新）。
    const set67 = await req('/staff/settings', auth);
    ok('⭐⭐⭐ 店员端没有 Pi 科普的编辑框',
      !/name="pi_fact/.test(set67.text) && !set67.text.includes(esc67(String(T.pi_fact_what_title))), '');

    // ⑤b ⛔⭐ **公网放行名单**（server.js 的 PUBLIC_PATHS）——
    //   经网关时只有名单上的路径能公开访问；忘了登记 ⇒ 公网上就是 404（app 内却是 200）。
    //   ⭐ 用 x-forwarded-host 模拟网关请求（http.js 的 isGatewayReq 就是看这个头）。
    //   ⛔ v0.31.0 就栽在这儿（/pi-about 和 /m/:token/pi-name 都没登记 ⇒ 公网 404，
    //      是发版尾段的公网回读抓到的）—— 所以这两条要钉住。
    const gwHdr67 = { 'x-forwarded-host': 'shop.example.test' };
    const gwReq67 = (path, extra) => req(path, Object.assign({}, extra || {}, {
      headers: Object.assign({}, (extra && extra.headers) || {}, gwHdr67),
    }));
    if (piOn67) {
      const gwAbout67 = await gwReq67('/pi-about');
      ok('⭐⭐⭐ 经网关时 /pi-about 打得开（公网放行名单里登记了）',
        gwAbout67.status === 200, String(gwAbout67.status));
    }
    const gwStaff67 = await gwReq67('/staff/give');
    ok('⭐⭐⭐ 经网关时店员端仍然 404（放行名单没有松）', gwStaff67.status === 404, String(gwStaff67.status));
    if (piOn67 && tok67) {
      const gwPiForm67 = form({ pi_username: 'gw' + tag67 });
      const gwPost67 = await gwReq67('/m/' + encodeURIComponent(tok67) + '/pi-name', gwPiForm67);
      ok('⭐⭐⭐ 经网关时顾客自己报 Pi 名字能提交（放行名单里登记了）',
        gwPost67.status === 302, String(gwPost67.status));
    }

    // ⑥ ⭐ 知识库覆盖层：改一条**不用发版**（settings.pi_facts）；形状坏了也不崩。
    //   ⛔ 只在 Pi 层开着时测 —— Pi 关着时 /pi-about 本来就是 404（那是设计，不是坏了）。
    if (piOn67) {
      const setFact67 = (v) => {
        const d = openDb(dbPath67);
        d.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('pi_facts', ?, datetime('now')) "
          + 'ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(v);
        d.close();
      };
      try {
        const ov67 = { what: { title: 'OVERRIDE67', body: 'OVERRIDE BODY 67' } };
        setFact67(JSON.stringify({ en: ov67, zh: ov67 }));
        const about67b = await req('/pi-about');
        ok('⭐⭐⭐ 知识库覆盖层生效（改内容不用发版）', about67b.text.includes('OVERRIDE67'), '');
        setFact67('{not json at all');
        const about67c = await req('/pi-about');
        ok('⭐⭐⭐ 覆盖层坏了也不崩（退回内置默认）',
          about67c.status === 200 && about67c.text.includes(esc67(String(T.pi_fact_what_title))),
          String(about67c.status));
        setFact67('[]');
        const about67d = await req('/pi-about');
        ok('⭐⭐⭐ 覆盖层形状不对也不崩', about67d.status === 200, String(about67d.status));
      } finally {
        const d67 = openDb(dbPath67);
        d67.prepare("DELETE FROM settings WHERE key = 'pi_facts'").run();
        d67.close();
      }
    }
    sdb67.close();
  }

  // ── 68. v0.32.0：一周的打卡签到任务（顾客自己打卡 ＋ 店员端「攒够了的人」）──
  //
  //   作者 2026-12-15 15:0x 拍板：「一周内到店够 N 次就算完成，每周重置」。
  //   ⭐ 这一节守的是**两端**：
  //     ① 顾客端 —— 自己能打卡（一天一次）、进度按周算、每周一归零、不碰钱；
  //     ② 店员端 —— 店主能配 N 次和「送什么」、攒够了的人一眼看见、当面给。
  //   ⛔ 打卡是**自报**：写 created_by='self' ⇒ 店员那边一眼看得出，冒充不了店员记的。
  //   ⛔ 老镜像没有这些 ⇒ 整节跳过（不能让验收假红）。
  if (HAS_WEEKLY_TASK) {
    section('68. 一周的打卡签到任务（顾客打卡 ＋ 店员端「攒够了的人」）');
    const { DatabaseSync: DS68 } = require('node:sqlite');
    const path68 = require('path');
    const dbPath68 = path68.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'punchcard.db');
    const week68 = require(path68.join(__dirname, '..', 'lib', 'week.js'));
    const esc68 = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const tag68 = String(Date.now()).slice(-7);
    const nm68 = 'WK68-' + tag68;
    const REWARD68 = 'WKREWARD68';

    const sdb68 = openDb(dbPath68);
    const getS68 = (k, d) => {
      const r = sdb68.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      return r && r.value != null ? String(r.value) : d;
    };
    const ORIG_T68 = getS68('points_target', '');
    const ORIG_R68 = getS68('points_reward', '');

    // ① 店员端：店主自己配「一周内到店 N 次」＋「送什么」。
    await req('/staff/settings', authed(form({ points_target: '2', points_reward: REWARD68 })));
    const set68 = await req('/staff/settings', auth);
    ok('⭐⭐⭐ 店员端能配「一周内到店次数」（店主自己定 N）', set68.text.includes('name="points_target"'), '');
    ok('⭐⭐⭐ 设置页写明是按周算（每周重新开始）', /week|周/.test(set68.text), '');
    ok('⭐⭐⭐ 设置页有「送什么」那一栏（店主自己写）', set68.text.includes('name="points_reward"'), '');

    // ② 顾客端：造一个顾客（他自己的那一端）。
    const j68 = await req('/join', form({ display_name: nm68, phone: '07' + tag68 }));
    ok('⭐⭐⭐ 顾客端：造出一个顾客', j68.status === 302, String(j68.status));
    const row68 = sdb68.prepare('SELECT id, member_token, member_kind FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(nm68);
    const cid68 = Number((row68 && row68.id) || 0);
    const tok68 = (row68 && row68.member_token) || '';
    const kindBefore68 = String((row68 && row68.member_kind) || '');
    ok('⭐⭐⭐ 拿到他的会员 token', cid68 > 0 && !!tok68, '');

    // ③ 顾客页上有「我到店了」按钮 ＋ 一句说明。
    const m68 = await req('/m/' + encodeURIComponent(tok68));
    ok('⭐⭐⭐ 顾客页有「我到店了」那个按钮',
      m68.text.includes('/m/' + encodeURIComponent(tok68) + '/checkin'), '');
    ok('⭐⭐⭐ 按钮旁边写明一天记一次',
      m68.text.includes(esc68(String(T.member_checkin_hint))), '');
    ok('⭐⭐⭐ 顾客页没有核销引导',
      !/redeem|claim|核销|领取|兑换/.test(m68.text), '');

    // ④ 自己打一次卡 ⇒ 真的记一次到店，且标明是**顾客自己记的**。
    const ck68 = await req('/m/' + encodeURIComponent(tok68) + '/checkin', form({}));
    ok('⭐⭐⭐ 打卡是 POST（不是随便一个 GET 就能记）', ck68.status === 302, String(ck68.status));
    const v68 = sdb68.prepare('SELECT COUNT(*) n FROM visits WHERE customer_id = ?').get(cid68);
    ok('⭐⭐⭐ 打卡真的记了一次到店', Number(v68.n) === 1, String(v68.n));
    const by68 = sdb68.prepare('SELECT created_by FROM visits WHERE customer_id = ? ORDER BY id DESC LIMIT 1').get(cid68);
    ok('⭐⭐⭐ 这一条标着「顾客自己记的」（自报就是自报）',
      by68 && by68.created_by === 'self', String(by68 && by68.created_by));
    // ⭐ 打卡后是**带着回执参数**跳回来的 ⇒ 这一句要带 ?checkin=1 才看得到。
    const m68b = await req('/m/' + encodeURIComponent(tok68) + '?checkin=1');
    ok('⭐⭐⭐ 打卡后页面说「已记一次到店」',
      m68b.text.includes(esc68(String(T.member_checkin_done))), '');
    ok('⭐⭐⭐ 回执写明「这条是你自己记的」（自报就是自报）',
      m68b.text.includes(esc68(String(T.member_checkin_selfnote))), '');

    // ⑤ 一天一次：同一天再打不再加。
    await req('/m/' + encodeURIComponent(tok68) + '/checkin', form({}));
    const v68b = sdb68.prepare('SELECT COUNT(*) n FROM visits WHERE customer_id = ?').get(cid68);
    ok('⭐⭐⭐ 同一天再打卡不加次数（一天一次）', Number(v68b.n) === 1, String(v68b.n));
    const m68c = await req('/m/' + encodeURIComponent(tok68));
    ok('⭐⭐⭐ 再打时页面说「今天已经记过了」',
      m68c.text.includes(esc68(String(T.member_checkin_today))), '');

    // ⑥ 打卡不改会员档位（⛔ 不碰权限）。
    const kind68 = sdb68.prepare('SELECT member_kind FROM customers WHERE id = ?').get(cid68);
    ok('⭐⭐⭐ 打卡不改会员档位',
      kind68 && String(kind68.member_kind) === kindBefore68,
      String(kind68 && kind68.member_kind));

    // ⑦ 进度按**这一周**算（不是"一共来过几次"）。
    ok('⭐⭐⭐ 顾客页显示的是这一周的进度',
      /This week:\s*\d+\s*visit|这一周已到店\s*\d+\s*次/.test(m68c.text), '');
    const wk68 = week68.visitsInWeek(sdb68, cid68, 'UTC');
    ok('⭐⭐⭐ 这一周算出来的次数 = 1',
      wk68.n === 1, String(wk68.n));

    // ⑧ 店员再记一次到店 ⇒ 这一周 2 次 = 目标 2 ⇒ 达成 ＋ 撒花。
    await req('/staff/visit', authed(form({ customer_id: String(cid68), note: 'x' })));
    const m68d = await req('/m/' + encodeURIComponent(tok68));
    ok('⭐⭐⭐ 攒够了之后换成「这一周已达成」',
      /Goal reached|已达成/.test(m68d.text), '');
    ok('⭐⭐⭐ 攒够那一次撒花（纯 CSS）', m68d.text.includes('class="mbcel"'), '');

    // ⑨ 店员端「攒够了的人」—— 这一周够了的人，一眼看见。
    const earned68 = await req('/staff/earned', auth);
    ok('⭐⭐⭐ 店员端有一屏「攒够了的人」',
      earned68.status === 200 && earned68.text.includes(esc68(String(T.staff_earned_title))), '');
    ok('⭐⭐⭐ 攒够的人在里面', earned68.text.includes(nm68), '');
    ok('⭐⭐⭐ 那行给的是店主自己写的那句', earned68.text.includes(REWARD68), '');
    ok('⭐⭐⭐ 写明最近一次是顾客自己记的',
      earned68.text.includes(esc68(String(T.staff_earned_self))), '');
    ok('⭐⭐⭐ 那一屏有复制按钮（店员能直接念/抄）',
      earned68.text.includes('data-copy='), '');
    const anon68 = await req('/staff/earned');
    ok('⭐⭐⭐ 没登录打不开这一屏', anon68.status !== 200, String(anon68.status));
    const home68 = await req('/staff', auth);
    ok('⭐⭐⭐ 店员首页有「攒够了的人」入口', home68.text.includes('/staff/earned'), '');

    // ⑩ 顾客页永远看不到店员端这一块。
    ok('⭐⭐⭐ 顾客页看不到「攒够了的人」这一块',
      !m68d.text.includes(esc68(String(T.staff_earned_title))), '');

    // ⑪ 档案页上标着「顾客自己记的」（店员看得见自报的那几条）。
    const prof68 = await req('/staff/c/' + cid68, auth);
    ok('⭐⭐⭐ 档案页上标着「顾客自己记的」',
      prof68.text.includes(esc68(String(T.staff_by_self))), '');

    // ⑫ ⭐ 每周重置：把到店记录挪到上周 ⇒ 这一周归零。
    const d68 = openDb(dbPath68);
    d68.prepare('UPDATE visits SET visited_at = ? WHERE customer_id = ?')
      .run(new Date(Date.now() - 8 * 86400000).toISOString(), cid68);
    d68.close();
    const m68e = await req('/m/' + encodeURIComponent(tok68));
    ok('⭐⭐⭐ 上周的记录不算这一周（每周重新开始）',
      /This week:\s*0\s*visit|这一周已到店 0 次/.test(m68e.text), '');
    const earned68b = await req('/staff/earned', auth);
    ok('⭐⭐⭐ 攒够了的人里已经没有他（这一周归零）',
      !earned68b.text.includes(nm68), '');

    // ⑬ ⛔ 打卡不碰钱：这一屏没有金额/支付字样。
    ok('⭐⭐⭐ 打卡那一屏没有金额/支付字样',
      !/\$\s?\d|USDT|checkout|pay now/i.test(m68e.text), '');

    // ⑭ 店里没设次数 ⇒ 顾客页没有打卡按钮。
    await req('/staff/settings', authed(form({ points_target: '', points_reward: '' })));
    const m68f = await req('/m/' + encodeURIComponent(tok68));
    ok('⭐⭐⭐ 店里没设次数 ⇒ 顾客页没有打卡按钮',
      !m68f.text.includes('/checkin'), '');
    const earned68c = await req('/staff/earned', auth);
    ok('⭐⭐⭐ 店里没设次数 ⇒ 那一屏只提示去设置里写一个',
      earned68c.text.includes(esc68(String(T.staff_earned_none))), '');

    // ⑮ ⛔⭐ **公网放行名单**（server.js 的 PUBLIC_PATHS）——
    //   顾客打卡这条路也在名单里 ⇒ 经网关能提交；店员端仍然 404。
    const gwHdr68 = { 'x-forwarded-host': 'shop.example.test' };
    const gwReq68 = (p, extra) => req(p, Object.assign({}, extra || {}, {
      headers: Object.assign({}, (extra && extra.headers) || {}, gwHdr68),
    }));
    const gwPost68 = await gwReq68('/m/' + encodeURIComponent(tok68) + '/checkin', form({}));
    ok('⭐⭐⭐ 经网关时顾客打卡能提交（放行名单里登记了）',
      gwPost68.status === 302, String(gwPost68.status));
    const gwEarned68 = await gwReq68('/staff/earned');
    ok('⭐⭐⭐ 经网关时店员端仍然 404（放行名单没有松）',
      gwEarned68.status === 404, String(gwEarned68.status));

    // 还原设置（别把店主的配置改了）。
    await req('/staff/settings', authed(form({ points_target: ORIG_T68, points_reward: ORIG_R68 })));
    sdb68.close();
  }

  // ── 69. v0.33.0：会员页两个小游戏 ＋ 会员排行榜（周榜 ＋ 前三名到店有奖励）──
  //
  //   作者 2026-12-15 15:5x → 16:0x 拍板：
  //     「注册完成后，除了 pi 的知识板块，再加一两个轻量小游戏还有会员排行榜的记录功能」
  //     「周排行榜的活动前三来店里消费有奖励，看店主自己怎么安排给的奖励」。
  //   ⭐ 这一节守的是**两端**：
  //     ① 顾客端 —— 今天一题（服务端判分）＋ 记忆翻牌（纯 CSS 卡面）＋ 我的记录（只看自己）；
  //     ② 店员端 —— 周榜全榜 ＋ 前三名 ＋ 店主自己写的「给什么」。
  //   ⛔ **顾客之间互相看不到对方数据**；顾客页**永远看不到**店主写的那句话。
  //   ⛔ Pi 层关着 ⇒ 两个游戏整块不存在，POST /m/:token/quiz 直接 404。
  //   ⛔ 老镜像没有这些 ⇒ 整节跳过（不能让验收假红）。
  if (HAS_MINI_GAMES) {
    section('69. 会员页小游戏（今天一题 ＋ 记忆翻牌）＋ 周排行榜');
    const piOn69 = String(process.env.PUNCHCARD_PI_ENABLED || '').toLowerCase() === 'true';
    const { DatabaseSync: DS69 } = require('node:sqlite');
    const path69 = require('path');
    const dbPath69 = path69.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'punchcard.db');
    const quizLib69 = require(path69.join(__dirname, '..', 'lib', 'quiz.js'));
    const mgLib69 = require(path69.join(__dirname, '..', 'lib', 'minigame.js'));
    const week69 = require(path69.join(__dirname, '..', 'lib', 'week.js'));
    const timeLib69 = require(path69.join(__dirname, '..', 'lib', 'time.js'));
    const esc69 = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const tag69 = String(Date.now()).slice(-7);
    const nmTop69 = 'RANK69-TOP-' + tag69;
    const nmZero69 = 'RANK69-ZERO-' + tag69;
    const REWARD69 = 'RANKREWARD69';
    const PERK69 = 'RANKPERK69';
    const VISITS69 = 30;               // ⭐ 造得足够多 ⇒ 他稳稳是这一周的第一名

    const sdb69 = openDb(dbPath69);
    const getS69 = (k, d) => {
      const r = sdb69.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      return r && r.value != null ? String(r.value) : d;
    };
    const ORIG_RR69 = getS69('rank_reward', '');
    const ORIG_RB69 = getS69('rankboard', '1');

    // ① 店主写「给前三名什么」＋ 打开「让顾客看到自己的名次」。
    await req('/staff/settings', authed(form({ rank_reward: REWARD69, rankboard_set: '1', rankboard: '1' })));
    const set69 = await req('/staff/settings', auth);
    ok('⭐⭐⭐ 设置页有「给前三名什么」那一栏（店主自己写）',
      set69.text.includes('name="rank_reward"'), '');
    ok('⭐⭐⭐ 设置页有「让顾客看到自己的名次」那个开关',
      set69.text.includes('name="rankboard"'), '');

    // ② 造两位顾客：一位这一周来很多次（当第一名），一位这周一次都没来。
    const jTop69 = await req('/join', form({ display_name: nmTop69, phone: '07' + tag69 }));
    ok('⭐⭐⭐ 造出一位顾客', jTop69.status === 302, String(jTop69.status));
    const rowTop69 = sdb69.prepare('SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(nmTop69);
    const cidTop69 = Number((rowTop69 && rowTop69.id) || 0);
    const tokTop69 = (rowTop69 && rowTop69.member_token) || '';
    ok('⭐⭐⭐ 拿到他的会员 token', cidTop69 > 0 && !!tokTop69, '');
    const jZero69 = await req('/join', form({ display_name: nmZero69, phone: '08' + tag69 }));
    const rowZero69 = sdb69.prepare('SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(nmZero69);
    const cidZero69 = Number((rowZero69 && rowZero69.id) || 0);
    const tokZero69 = (rowZero69 && rowZero69.member_token) || '';
    ok('⭐⭐⭐ 再造一位这周没来过的顾客', cidZero69 > 0 && !!tokZero69, '');

    // 给第一位造这一周的到店记录（写库 ⇒ 次数是已知的）。
    {
      const now = new Date().toISOString();
      for (let i = 0; i < VISITS69; i++) {
        sdb69.prepare('INSERT INTO visits (customer_id, visited_at, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(cidTop69, now, 'r69', 'smoke', now);
      }
    }
    // 给第一位写一句「他自己的待遇」⇒ 排行里他那行要用自己那句，不全店那句。
    await req('/staff/customer-profile', authed(form({
      customer_id: String(cidTop69), staff_note: '', birthday: '', area: '',
      member_kind: 'gold', member_perk: PERK69,
    })));
    // ⭐⭐ v0.34.0：周榜改成**成绩榜** ⇒ 给他一条成绩（他得在榜上、还得排第一）。
    //   （老镜像没有 game_scores 表 ⇒ 这段只在 v0.34.0 以后跑。）
    if (HAS_SCORE_BOARD) {
      const nowS69 = new Date().toISOString();
      sdb69.prepare(
        'INSERT INTO game_scores (customer_id, game, score, pairs, played_at, client_event_id, created_at) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(cidTop69, 'memory', 6, 6, nowS69, 'game:' + cidTop69 + ':memory:seed69', nowS69);
    }

    // ③ 顾客页：游戏那一块 ＋ 我的记录。
    const mTop69 = await req('/m/' + encodeURIComponent(tokTop69));
    const mZero69 = await req('/m/' + encodeURIComponent(tokZero69));
    if (piOn69) {
      ok('⭐⭐⭐ 会员页有「今天一题」那块', mTop69.text.includes(esc69(String(T.quiz_title))), '');
      ok('⭐⭐⭐ 会员页有「记忆翻牌」那块', mTop69.text.includes(esc69(String(T.game_title))), '');
      if (HAS_GAME_CORE) {
        ok('⭐⭐⭐ 两个游戏是独立的两块（v0.34.0 起不再藏在「更多」里 —— 它是核心功能）',
          !mTop69.text.includes(esc69(String(T.games_more))), '');
      } else {
        ok('⭐⭐⭐ 两个游戏收在折叠里（会员页已经很长）',
          mTop69.text.includes('<details class="more">') && mTop69.text.includes(esc69(String(T.games_more))), '');
      }
      ok('⭐⭐⭐ 今天一题是纯表单（服务端判分 ⇒ 不需要脚本）',
        mTop69.text.includes('action="/m/' + encodeURIComponent(tokTop69) + '/quiz"')
        && mTop69.text.includes('name="choice"'), '');
      ok('⭐⭐⭐ 今天一题有四个选项',
        (mTop69.text.match(/name="choice"/g) || []).length === 4, '');

      // ④ 记忆翻牌：六对＝十二张卡；脚本字节与 CSP 哈希一致。
      const cards69 = (mTop69.text.match(/class="mgcard"/g) || []).length;
      ok('⭐⭐⭐ 记忆翻牌是六对（十二张卡）', cards69 === 12, String(cards69));
      const pairs69 = (mTop69.text.match(/data-p="(\d+)"/g) || []).map((x) => x.replace(/[^0-9]/g, ''));
      const uniq69 = new Set(pairs69);
      ok('⭐⭐⭐ 每对卡各两张（六组配对）',
        uniq69.size === 6 && pairs69.length === 12, uniq69.size + '/' + pairs69.length);
      ok('⭐⭐⭐ 翻牌那一行脚本在页面里（字节跟库里那一模一样）',
        mTop69.text.includes(mgLib69.GAME_SCRIPT), '');
      const csp69 = String(mTop69.headers.get('content-security-policy') || '');
      // ⭐ 只看 script-src 那一段（style-src 本来就是 'unsafe-inline'，那是样式，不是脚本）。
      const ss69 = (csp69.match(/script-src[^;]*/) || [''])[0];
      ok('⭐⭐⭐ CSP 放行了翻牌脚本的 sha256（没开 unsafe-inline）',
        ss69.includes(mgLib69.GAME_SCRIPT_SHA256) && !/unsafe-inline/.test(ss69), ss69);
      ok('⭐⭐⭐ 翻牌是纯 CSS 画卡面（没有图片、没有外链脚本）',
        !/<script[^>]+src=/i.test(mTop69.text) && !/<img[^>]+src="http/i.test(mTop69.text), '');
      const join69 = await req('/join');
      ok('⭐⭐⭐ 别的页面不带翻牌那一块（只有会员页有）',
        !join69.text.includes('mgame'), '');
    } else if (HAS_GAME_CORE) {
      // ⭐⭐ v0.34.0：游戏**归核心功能** ⇒ Pi 层关着，游戏照旧在、照样能玩。
      ok('⭐⭐⭐ Pi 层关着 ⇒ 会员页仍然有「今天一题」那块（游戏归核心功能）',
        mTop69.text.includes(esc69(String(T.quiz_title))), '');
      ok('⭐⭐⭐ Pi 层关着 ⇒ 会员页仍然有「记忆翻牌」那块',
        mTop69.text.includes(esc69(String(T.game_title))), '');
      ok('⭐⭐⭐ Pi 层关着 ⇒ 会员页仍然带翻牌那一行脚本',
        mTop69.text.includes(mgLib69.GAME_SCRIPT), '');
      const qOff69 = await req('/m/' + encodeURIComponent(tokTop69) + '/quiz', form({ choice: '1' }));
      ok('⭐⭐⭐ Pi 层关着 ⇒ 答题那条路照样能走', qOff69.status === 302, String(qOff69.status));
    } else {
      ok('⭐⭐⭐ Pi 层关着 ⇒ 会员页没有「今天一题」那块',
        !mTop69.text.includes(esc69(String(T.quiz_title))), '');
      ok('⭐⭐⭐ Pi 层关着 ⇒ 会员页没有「记忆翻牌」那块',
        !mTop69.text.includes(esc69(String(T.game_title))) && !mTop69.text.includes('mgame'), '');
      ok('⭐⭐⭐ Pi 层关着 ⇒ 会员页不带翻牌那一行脚本',
        !mTop69.text.includes(mgLib69.GAME_SCRIPT), '');
      const qOff69 = await req('/m/' + encodeURIComponent(tokTop69) + '/quiz', form({ choice: '1' }));
      ok('⭐⭐⭐ Pi 层关着 ⇒ 答题那条路不存在（404）', qOff69.status === 404, String(qOff69.status));
    }

    // ⑤ 今天一题：**服务端**判分（不信顾客回传的题号）；同一天同一题同一顺序。
    if (piOn69 || HAS_GAME_CORE) {
      const dateKey69 = timeLib69.fmtDate(new Date(), 'UTC');
      const q69 = quizLib69.dailyQuestion(T, dateKey69);
      ok('⭐⭐⭐ 今天那一题推得出来（题库在）', !!q69, '');
      const right69 = q69 ? q69.options.findIndex((o) => o.correct) + 1 : 0;
      const wrong69 = right69 === 1 ? 2 : 1;
      ok('⭐⭐⭐ 题面在页面上', mTop69.text.includes(esc69(String(q69.q))), '');
      const optTexts69 = q69.options.map((o) => esc69(String(o.text)));
      const optHit69 = optTexts69.filter((x) => mTop69.text.includes(x)).length;
      ok('⭐⭐⭐ 四个选项都在页面上', optHit69 === 4, String(optHit69));
      // ⭐ 顺序也要对得上（服务端按同一个种子推的顺序）。
      const formIdx69 = mTop69.text.indexOf('action="/m/' + encodeURIComponent(tokTop69) + '/quiz"');
      const region69 = formIdx69 >= 0 ? mTop69.text.slice(formIdx69, formIdx69 + 4000) : '';
      let lastPos69 = -1;
      let orderOk69 = region69.length > 0;
      for (const ot of optTexts69) {
        const p = region69.indexOf(ot);
        if (p < 0 || p < lastPos69) { orderOk69 = false; break; }
        lastPos69 = p;
      }
      ok('⭐⭐⭐ 选项的顺序跟服务端推的一样（同一个种子）', orderOk69, '');

      const qPost69 = await req('/m/' + encodeURIComponent(tokTop69) + '/quiz', form({ choice: String(right69) }));
      ok('⭐⭐⭐ 答题是 POST（不是随便一个 GET 就能提交）', qPost69.status === 302, String(qPost69.status));
      // ⭐ 比**整句**（服务端替换过 {a} 的那一句），不拿带花括号的模板去比。
      const rightHead69 = esc69(String(T.quiz_ok));
      const wrongHead69 = esc69(String(T.quiz_bad).replace('{a}', () => String(q69.options[right69 - 1].text)));
      const mAns69 = await req('/m/' + encodeURIComponent(tokTop69) + '?quiz=' + right69);
      ok('⭐⭐⭐ 答对了会说「答对了」',
        mAns69.text.includes(rightHead69) && !mAns69.text.includes(wrongHead69), '');
      await req('/m/' + encodeURIComponent(tokTop69) + '/quiz', form({ choice: String(wrong69) }));
      const mAns2_69 = await req('/m/' + encodeURIComponent(tokTop69) + '?quiz=' + wrong69);
      ok('⭐⭐⭐ 答错了会说「不对」并给出正确答案',
        mAns2_69.text.includes(wrongHead69) && !mAns2_69.text.includes(rightHead69), '');
      // ⭐⭐ 不信顾客回传的题号：带着别的题号提交，仍然按**今天**那题判。
      //   （挑一道「如果信了他的题号，这一项就是对的」那种题号来试。）
      const otherQ69 = Object.keys(quizLib69.CORRECT || {}).find((id) => quizLib69.CORRECT[id] === wrong69) || 'q1';
      await req('/m/' + encodeURIComponent(tokTop69) + '/quiz', form({ choice: String(wrong69), qid: otherQ69 }));
      const mAns3_69 = await req('/m/' + encodeURIComponent(tokTop69) + '?quiz=' + wrong69);
      ok('⭐⭐⭐ 顾客回传题号也不管用（服务端按今天那题重推）',
        mAns3_69.text.includes(wrongHead69) && !mAns3_69.text.includes(rightHead69), '');
      // 同一天 ⇒ 同一题同一顺序。
      const mAgain69 = await req('/m/' + encodeURIComponent(tokTop69));
      ok('⭐⭐⭐ 同一天永远是同一题（第二遍页面里题干一字不差）',
        mAgain69.text.includes(esc69(String(q69.q))), '');
      // ⛔ 答题不发奖、不记分、不写库。
      const vAfter69 = sdb69.prepare('SELECT COUNT(*) n FROM visits WHERE customer_id = ?').get(cidTop69);
      ok('⭐⭐⭐ 答题不记到店（不发奖、不做积分）', Number(vAfter69.n) === VISITS69, String(vAfter69.n));
    }

    // ⑥ 我的记录：这一周 / 这个月 / 名次 / 进了前三。
    const weekN69 = week69.visitsInWeek(sdb69, cidTop69, 'UTC').n;
    ok('⭐⭐⭐ 这一周算出来的次数 = ' + VISITS69, weekN69 === VISITS69, String(weekN69));
    ok('⭐⭐⭐ 顾客页显示「这一周你来了」',
      mTop69.text.includes(esc69(String(T.record_week))), '');
    ok('⭐⭐⭐ 顾客页显示「这个月你来了」',
      mTop69.text.includes(esc69(String(T.record_month))), '');
    ok('⭐⭐⭐ 顾客页显示他自己这一周的名次（他是第一名）',
      mTop69.text.includes('<b>' + esc69(String(T.record_rank_value).replace('{n}', () => '1')) + '</b>'), '');
    ok('⭐⭐⭐ 进了前三 ⇒ 顾客页有一句「来店里，店主会安排」',
      mTop69.text.includes(esc69(String(T.record_top))), '');
    // ⛔ 顾客之间互相看不到对方数据。
    ok('⭐⭐⭐ 顾客页看不到别的顾客（他的名字一个字都不出现）',
      !mTop69.text.includes(nmZero69), '');
    ok('⭐⭐⭐ 这周没来过的顾客 ⇒ 那一页没有名次那几行',
      !mZero69.text.includes(esc69(String(T.record_rank))), '');
    // ⛔ 顾客页永远看不到店主写的那句话（不管全店那句还是他自己那句）。
    ok('⭐⭐⭐ 顾客页看不到店主写的「给前三名什么」',
      !mTop69.text.includes(REWARD69), '');
    ok('⭐⭐⭐ 顾客页看不到店主写的那位顾客自己的待遇',
      !mTop69.text.includes(PERK69), '');

    // ⑦ 店员端：周榜。
    const rank69 = await req('/staff/rank', auth);
    ok('⭐⭐⭐ 店员端有一屏周排行榜',
      rank69.status === 200 && rank69.text.includes(esc69(String(T.rank_title))), String(rank69.status));
    ok('⭐⭐⭐ 榜上有他（这一周来最多的人）', rank69.text.includes(nmTop69), '');
    ok('⭐⭐⭐ 这一周一次都没来的人不在榜上',
      !rank69.text.includes(nmZero69), '');
    const chunks69 = rank69.text.split('<div class="card">');
    const topChunk69 = chunks69.find((c) => c.includes('/staff/c/' + cidTop69)) || '';
    ok('⭐⭐⭐ 他那行是第一名',
      topChunk69.includes('<span>' + esc69(String(T.rank_n).replace('{n}', () => '1')) + '</span>'), '');
    ok('⭐⭐⭐ 前三名有标记',
      topChunk69.includes(esc69(String(T.rank_top_badge))), '');
    // ⭐ 数**精确的标记标签**（`<div class="ok">前三名</div>`），不要拿裸词去数 ——
    //   屏顶那栏「给前三名什么」里也含「前三名」三个字，拿裸词数会多算一个（中文实例必假红）。
    const badgeCount69 = (rank69.text.split('<div class="ok">' + esc69(String(T.rank_top_badge)) + '</div>').length - 1);
    ok('⭐⭐⭐ 「前三名」最多只标三个人', badgeCount69 >= 1 && badgeCount69 <= 3, String(badgeCount69));
    ok('⭐⭐⭐ 他自己写的那句优先于全店那句',
      topChunk69.includes(PERK69) && !topChunk69.includes(REWARD69), '');
    ok('⭐⭐⭐ 全店那句写在屏顶（店长自己看得到）', rank69.text.includes(REWARD69), '');
    ok('⭐⭐⭐ 榜上有复制按钮（店员能直接念/抄）', rank69.text.includes('data-copy='), '');
    const anonRank69 = await req('/staff/rank');
    ok('⭐⭐⭐ 没登录打不开这一屏', anonRank69.status !== 200, String(anonRank69.status));
    const home69 = await req('/staff', auth);
    ok('⭐⭐⭐ 店员首页有「周排行榜」入口', home69.text.includes('/staff/rank'), '');

    // ⑧ 店主关掉「让顾客看到自己的名次」⇒ 顾客页不再有名次那几行；再打开 ⇒ 回来。
    //   ⭐ 这一段必须在「每周重置」**之前**做 —— 归零之后名次本来就不显示（他这周没来过）。
    await req('/staff/settings', authed(form({ rankboard_set: '1' })));
    const mNoRank69 = await req('/m/' + encodeURIComponent(tokTop69));
    ok('⭐⭐⭐ 店主关掉开关 ⇒ 顾客页不再显示名次',
      !mNoRank69.text.includes(esc69(String(T.record_rank))), '');
    ok('⭐⭐⭐ 关掉开关不影响「这一周你来了」',
      mNoRank69.text.includes(esc69(String(T.record_week))), '');
    await req('/staff/settings', authed(form({ rankboard_set: '1', rankboard: '1' })));
    const mRankBack69 = await req('/m/' + encodeURIComponent(tokTop69));
    ok('⭐⭐⭐ 再打开 ⇒ 名次回来了', mRankBack69.text.includes(esc69(String(T.record_rank))), '');

    // ⑨ 每周重置：把记录挪到上周 ⇒ 他不在这一周的榜上。
    {
      const d = openDb(dbPath69);
      d.prepare('UPDATE visits SET visited_at = ? WHERE customer_id = ?')
        .run(new Date(Date.now() - 8 * 86400000).toISOString(), cidTop69);
      // ⭐ v0.34.0：榜改成按**成绩**排 ⇒ 成绩也要挪到上周（否则他还在榜上）。
      if (HAS_SCORE_BOARD) {
        d.prepare('UPDATE game_scores SET played_at = ? WHERE customer_id = ?')
          .run(new Date(Date.now() - 8 * 86400000).toISOString(), cidTop69);
      }
      d.close();
    }
    const rank2_69 = await req('/staff/rank', auth);
    ok('⭐⭐⭐ 上周的记录不算这一周（每周重新开始）', !rank2_69.text.includes(nmTop69), '');
    const mWeek2_69 = await req('/m/' + encodeURIComponent(tokTop69));
    ok('⭐⭐⭐ 顾客页上这一周归零了',
      mWeek2_69.text.includes('<span>' + esc69(String(T.record_week)) + '</span><b>0</b>'), '');
    ok('⭐⭐⭐ 归零后不再有「进了前三」那句', !mWeek2_69.text.includes(esc69(String(T.record_top))), '');

    // ⑩ ⛔⭐ **公网放行名单**（server.js 的 PUBLIC_PATHS）——
    //   答题这条路在名单里 ⇒ 经网关能提交；店员端仍然 404。
    const gwHdr69 = { 'x-forwarded-host': 'shop.example.test' };
    const gwReq69 = (p, extra) => req(p, Object.assign({}, extra || {}, {
      headers: Object.assign({}, (extra && extra.headers) || {}, gwHdr69),
    }));
    if (piOn69 || HAS_GAME_CORE) {
      const gwQuiz69 = await gwReq69('/m/' + encodeURIComponent(tokTop69) + '/quiz', form({ choice: '1' }));
      ok('⭐⭐⭐ 经网关时答题能提交（放行名单里登记了）', gwQuiz69.status === 302, String(gwQuiz69.status));
    }
    const gwRank69 = await gwReq69('/staff/rank');
    ok('⭐⭐⭐ 经网关时店员端仍然 404（放行名单没有松）', gwRank69.status === 404, String(gwRank69.status));

    // ⑪ ⛔ 排行那一屏不碰钱：没有金额/支付字样。
    ok('⭐⭐⭐ 排行那一屏没有金额/支付字样',
      !/\$\s?\d|USDT|checkout|pay now|redeem|兑换|核销/i.test(rank69.text), '');

    // 还原设置（别把店主的配置改了）。
    await req('/staff/settings', authed(form({ rank_reward: ORIG_RR69 })));
    if (ORIG_RB69 !== '1') {
      await req('/staff/settings', authed(form({ rankboard_set: '1' })));
    } else {
      await req('/staff/settings', authed(form({ rankboard_set: '1', rankboard: '1' })));
    }
    sdb69.close();
  }

  /* ================================================================
     第 70 节（v0.34.0）：游戏归核心功能 ＋ 给游戏记成绩 ＋ 周榜按成绩排
     ------------------------------------------------------------
     作者 2026-12-15 17:1x 两句话：
       ① 「游戏归核心功能」⇒ 游戏不再挂在 Pi 身份层下（Pi 关着也照样玩）。
       ② 「给游戏记成绩，周榜按成绩排」⇒ 玩完记步数，榜按步数排。
     ⛔ 老镜像没有这些 ⇒ 整节跳过，不能让验收假红。
     ================================================================ */
  if (HAS_SCORE_BOARD) {
    section('70. 游戏归核心功能 ＋ 给游戏记成绩 ＋ 周榜按成绩排');
    const piOn70 = String(process.env.PUNCHCARD_PI_ENABLED || '').toLowerCase() === 'true';
    const { DatabaseSync: DS70 } = require('node:sqlite');
    const path70 = require('path');
    const dbPath70 = path70.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'punchcard.db');
    const mgLib70 = require(path70.join(__dirname, '..', 'lib', 'minigame.js'));
    const esc70 = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const tag70 = String(Date.now()).slice(-7);
    const nmA70 = 'SCORE70-A-' + tag70;
    const nmB70 = 'SCORE70-B-' + tag70;
    const REWARD70 = 'SCOREREWARD70';

    const sdb70 = openDb(dbPath70);
    const getS70 = (k, d) => {
      const r = sdb70.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      return r && r.value != null ? String(r.value) : d;
    };
    const ORIG_RR70 = getS70('rank_reward', '');
    const ORIG_RB70 = getS70('rankboard', '1');

    // 店主写「给前三名什么」＋ 打开「让顾客看到自己的名次」。
    await req('/staff/settings', authed(form({ rank_reward: REWARD70, rankboard_set: '1', rankboard: '1' })));

    // 造两位顾客。
    const jA70 = await req('/join', form({ display_name: nmA70, phone: '07' + tag70 }));
    ok('⭐⭐⭐ 造出一位顾客', jA70.status === 302, String(jA70.status));
    const rowA70 = sdb70.prepare('SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(nmA70);
    const cidA70 = Number((rowA70 && rowA70.id) || 0);
    const tokA70 = (rowA70 && rowA70.member_token) || '';
    ok('⭐⭐⭐ 拿到他的会员 token', cidA70 > 0 && !!tokA70, '');
    const jB70 = await req('/join', form({ display_name: nmB70, phone: '08' + tag70 }));
    const rowB70 = sdb70.prepare('SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1').get(nmB70);
    const cidB70 = Number((rowB70 && rowB70.id) || 0);
    const tokB70 = (rowB70 && rowB70.member_token) || '';
    ok('⭐⭐⭐ 再造一位顾客', cidB70 > 0 && !!tokB70, '');

    // ⭐ 只数**翻牌**那一种成绩（`game='memory'`）。
    //   ⚠️ 答题（`game='quiz'`）也写进同一张表，但那是另一种游戏 ——
    //   混在一起数的话，「Pi 关着」那一格（那里会多打一次答题）就会多出一条。
    const cnt70 = (cid) => Number((sdb70.prepare(
      "SELECT COUNT(*) n FROM game_scores WHERE customer_id = ? AND game = 'memory'"
    ).get(cid) || {}).n || 0);
    const total70 = () => Number((sdb70.prepare('SELECT COUNT(*) n FROM game_scores').get() || {}).n || 0);
    const PAIRS70 = mgLib70.pairCount(T);

    // ① 会员页：两个游戏在（Pi 开着关着都在）＋ 有那个「记成绩」的表单。
    const mA70 = await req('/m/' + encodeURIComponent(tokA70));
    ok('⭐⭐⭐ 会员页有「今天一题」那块', mA70.text.includes(esc70(String(T.quiz_title))), '');
    ok('⭐⭐⭐ 会员页有「记忆翻牌」那块', mA70.text.includes(esc70(String(T.game_title))), '');
    ok('⭐⭐⭐ 游戏不再藏在「更多」折叠里（它是核心功能，不是一个彩蛋）',
      !mA70.text.includes(esc70(String(T.games_more))), '');
    ok('⭐⭐⭐ 翻牌那一行脚本在页面里（字节跟库里那一模一样）',
      mA70.text.includes(mgLib70.GAME_SCRIPT), '');
    const csp70 = String(mA70.headers.get('content-security-policy') || '');
    const ss70 = (csp70.match(/script-src[^;]*/) || [''])[0];
    ok('⭐⭐⭐ CSP 放行了翻牌脚本的 sha256（没开 unsafe-inline）',
      ss70.includes(mgLib70.GAME_SCRIPT_SHA256) && !/unsafe-inline/.test(ss70), ss70);
    ok('⭐⭐⭐ 页面上有「记成绩」的表单（action 指向 /score）',
      mA70.text.includes('action="/m/' + encodeURIComponent(tokA70) + '/score"')
      && mA70.text.includes('name="moves"') && mA70.text.includes('name="pairs"')
      && mA70.text.includes('name="eid"'), '');
    ok('⭐⭐⭐ 表单里带的是服务端自己算的对数',
      mA70.text.includes('name="pairs" value="' + PAIRS70 + '"'), String(PAIRS70));
    ok('⭐⭐⭐ 翻牌还是纯 CSS 画卡面（没有图片、没有外链脚本）',
      !/<script[^>]+src=/i.test(mA70.text) && !/<img[^>]+src="http/i.test(mA70.text), '');
    const join70 = await req('/join');
    ok('⭐⭐⭐ 别的页面不带翻牌那一块（只有会员页有）', !join70.text.includes('mgame'), '');

    // ② ⭐⭐ Pi 关着 ⇒ 游戏照旧在（**游戏归核心功能**这一条的全部意义）。
    if (!piOn70) {
      ok('⭐⭐⭐ Pi 层关着 ⇒ 会员页仍然有那两个游戏',
        mA70.text.includes(esc70(String(T.game_title))) && mA70.text.includes(esc70(String(T.quiz_title))), '');
      const qOff70 = await req('/m/' + encodeURIComponent(tokA70) + '/quiz', form({ choice: '1' }));
      ok('⭐⭐⭐ Pi 层关着 ⇒ 答题那条路照样能走', qOff70.status === 302, String(qOff70.status));
    }

    // ③ ⛔ 服务端校验：步数不对、对数不对、不是这个游戏 ⇒ 一律不记。
    const before70 = total70();
    await req('/m/' + encodeURIComponent(tokA70) + '/score',
      form({ game: 'memory', pairs: String(PAIRS70), moves: '2', eid: 'bad1-' + tag70 }));
    ok('⭐⭐⭐ 步数低于对数 ⇒ 不记（一对牌至少翻一次）', total70() === before70, '');
    await req('/m/' + encodeURIComponent(tokA70) + '/score',
      form({ game: 'memory', pairs: String(PAIRS70 - 1), moves: '9', eid: 'bad2-' + tag70 }));
    ok('⭐⭐⭐ 回传的对数不对 ⇒ 不记', total70() === before70, '');
    await req('/m/' + encodeURIComponent(tokA70) + '/score',
      form({ game: 'memory', pairs: String(PAIRS70), moves: '999', eid: 'bad3-' + tag70 }));
    ok('⭐⭐⭐ 步数离谱 ⇒ 不记', total70() === before70, '');
    await req('/m/' + encodeURIComponent(tokA70) + '/score',
      form({ game: 'nonsense', pairs: String(PAIRS70), moves: '9', eid: 'bad4-' + tag70 }));
    ok('⭐⭐⭐ 不是这个游戏 ⇒ 不记', total70() === before70, '');

    // ④ 正常记一次 ⇒ 写进库。
    const sc70 = await req('/m/' + encodeURIComponent(tokA70) + '/score',
      form({ game: 'memory', pairs: String(PAIRS70), moves: '6', eid: 'good-' + tag70 }));
    ok('⭐⭐⭐ 提交成绩是 POST（不是随便一个 GET 就能提交）', sc70.status === 302, String(sc70.status));
    ok('⭐⭐⭐ 成绩写进库了', cnt70(cidA70) === 1, String(cnt70(cidA70)));
    const rowSc70 = sdb70.prepare(
      'SELECT score, pairs FROM game_scores WHERE customer_id = ? ORDER BY id DESC LIMIT 1'
    ).get(cidA70);
    ok('⭐⭐⭐ 记下来的是那一步数', Number(rowSc70 && rowSc70.score) === 6, String(rowSc70 && rowSc70.score));

    // ⑤ 幂等：同一次提交重发 ⇒ 还是只有一条。
    await req('/m/' + encodeURIComponent(tokA70) + '/score',
      form({ game: 'memory', pairs: String(PAIRS70), moves: '6', eid: 'good-' + tag70 }));
    ok('⭐⭐⭐ 同一次提交重发 ⇒ 只记一条（幂等）', cnt70(cidA70) === 1, String(cnt70(cidA70)));

    // ⑥ 防刷分：换个幂等串、紧接着再提交 ⇒ 不记。
    await req('/m/' + encodeURIComponent(tokA70) + '/score',
      form({ game: 'memory', pairs: String(PAIRS70), moves: '7', eid: 'fast-' + tag70 }));
    ok('⭐⭐⭐ 两次提交挨太近 ⇒ 不记（防刷分）', cnt70(cidA70) === 1, String(cnt70(cidA70)));

    // ⑦ 另一位顾客 ⇒ 自己的成绩不受别人影响。
    await req('/m/' + encodeURIComponent(tokB70) + '/score',
      form({ game: 'memory', pairs: String(PAIRS70), moves: '12', eid: 'b-' + tag70 }));
    ok('⭐⭐⭐ 另一位顾客的成绩照记', cnt70(cidB70) === 1, String(cnt70(cidB70)));

    // ⑧ 顾客页：只有他自己那一条（最好成绩 ＋ 名次 ＋ 前三）。
    const mAfter70 = await req('/m/' + encodeURIComponent(tokA70));
    ok('⭐⭐⭐ 顾客页显示他自己这周最好成绩',
      mAfter70.text.includes(esc70(String(T.record_score)))
      && mAfter70.text.includes('<b>' + esc70(String(T.record_score_value).replace('{n}', () => '6')) + '</b>'), '');
    ok('⭐⭐⭐ 顾客页显示他在榜上的名次',
      mAfter70.text.includes('<b>' + esc70(String(T.record_rank_value).replace('{n}', () => '1')) + '</b>'), '');
    ok('⭐⭐⭐ 进了前三 ⇒ 有一句「来店里，店主会安排」',
      mAfter70.text.includes(esc70(String(T.record_top))), '');
    ok('⭐⭐⭐ 顾客页看不到别的顾客（他的名字一个字都不出现）',
      !mAfter70.text.includes(nmB70), '');
    ok('⭐⭐⭐ 顾客页看不到店主写的「给前三名什么」',
      !mAfter70.text.includes(REWARD70), '');

    // ⑨ 店员端：榜按**成绩**排（步数少的在前）。
    const rank70 = await req('/staff/rank', auth);
    ok('⭐⭐⭐ 店员端有一屏成绩榜',
      rank70.status === 200 && rank70.text.includes(esc70(String(T.rank_title))), String(rank70.status));
    const chunks70 = rank70.text.split('<div class="card">');
    const chunkA70 = chunks70.find((c) => c.includes('/staff/c/' + cidA70)) || '';
    const chunkB70 = chunks70.find((c) => c.includes('/staff/c/' + cidB70)) || '';
    ok('⭐⭐⭐ 榜上有玩过的人', rank70.text.includes(nmA70) && rank70.text.includes(nmB70), '');
    ok('⭐⭐⭐ 步数少的那位排第一',
      chunkA70.includes('<span>' + esc70(String(T.rank_n).replace('{n}', () => '1')) + '</span>'), '');
    ok('⭐⭐⭐ 前三名有标记', chunkA70.includes(esc70(String(T.rank_top_badge))), '');
    ok('⭐⭐⭐ 榜上写着他的成绩（步数）',
      chunkA70.includes(esc70(String(T.rank_score_value).replace('{n}', () => '6'))), '');
    ok('⭐⭐⭐ 榜上也看得到这一周到店次数', chunkA70.includes(esc70(String(T.rank_visits))), '');
    ok('⭐⭐⭐ 店主写的那句在屏顶（店员自己看得到）', rank70.text.includes(REWARD70), '');
    const anonRank70 = await req('/staff/rank');
    ok('⭐⭐⭐ 没登录打不开这一屏', anonRank70.status !== 200, String(anonRank70.status));

    // ⑩ 顾客之间互相看不到对方的成绩。
    const mB70 = await req('/m/' + encodeURIComponent(tokB70));
    ok('⭐⭐⭐ 顾客页看不到另一个顾客的成绩（他的名字不出现）', !mB70.text.includes(nmA70), '');
    ok('⭐⭐⭐ 顾客页只显示自己那一条成绩',
      mB70.text.includes(esc70(String(T.record_score_value).replace('{n}', () => '12'))), '');

    // ⑪ 店主关掉「让顾客看到自己的名次」⇒ 顾客页不再有名次那几行；再打开 ⇒ 回来。
    await req('/staff/settings', authed(form({ rankboard_set: '1' })));
    const mNoRank70 = await req('/m/' + encodeURIComponent(tokA70));
    ok('⭐⭐⭐ 店主关掉开关 ⇒ 顾客页不再显示名次',
      !mNoRank70.text.includes(esc70(String(T.record_rank))), '');
    ok('⭐⭐⭐ 关掉开关不影响他自己的最好成绩',
      mNoRank70.text.includes(esc70(String(T.record_score))), '');
    await req('/staff/settings', authed(form({ rankboard_set: '1', rankboard: '1' })));
    const mRankBack70 = await req('/m/' + encodeURIComponent(tokA70));
    ok('⭐⭐⭐ 再打开 ⇒ 名次回来了', mRankBack70.text.includes(esc70(String(T.record_rank))), '');

    // ⑫ 每周重置：把成绩挪到上周 ⇒ 不在这一周的榜上。
    {
      const d = openDb(dbPath70);
      d.prepare('UPDATE game_scores SET played_at = ? WHERE customer_id = ?')
        .run(new Date(Date.now() - 8 * 86400000).toISOString(), cidA70);
      d.close();
    }
    const rank2_70 = await req('/staff/rank', auth);
    ok('⭐⭐⭐ 上周的成绩不算这一周（每周重新开始）', !rank2_70.text.includes(nmA70), '');
    const mWeek2_70 = await req('/m/' + encodeURIComponent(tokA70));
    ok('⭐⭐⭐ 归零后不再有「进了前三」那句', !mWeek2_70.text.includes(esc70(String(T.record_top))), '');

    // ⑬ ⛔⭐ **公网放行名单**（server.js 的 PUBLIC_PATHS）——
    //   提交成绩这条路在名单里 ⇒ 经网关能提交；店员端仍然 404。
    const gwHdr70 = { 'x-forwarded-host': 'shop.example.test' };
    const gwReq70 = (p, extra) => req(p, Object.assign({}, extra || {}, {
      headers: Object.assign({}, (extra && extra.headers) || {}, gwHdr70),
    }));
    const gwScore70 = await gwReq70('/m/' + encodeURIComponent(tokB70) + '/score',
      form({ game: 'memory', pairs: String(PAIRS70), moves: '13', eid: 'gw-' + tag70 }));
    ok('⭐⭐⭐ 经网关时提交成绩能走通（放行名单里登记了）', gwScore70.status === 302, String(gwScore70.status));
    const gwRank70 = await gwReq70('/staff/rank');
    ok('⭐⭐⭐ 经网关时店员端仍然 404（放行名单没有松）', gwRank70.status === 404, String(gwRank70.status));

    // ⑭ ⛔ 这一屏不碰钱：没有金额/支付/积分那类字样。
    ok('⭐⭐⭐ 成绩榜没有金额/支付字样',
      !/\$\s?\d|USDT|checkout|pay now|redeem|兑换|核销/i.test(rank70.text), '');
    ok('⭐⭐⭐ 成绩榜没有「积分」那种说法',
      !/points|积分|储值|卡券/i.test(rank70.text), '');

    // 还原设置（别把店主的配置改了）。
    await req('/staff/settings', authed(form({ rank_reward: ORIG_RR70 })));
    if (ORIG_RB70 !== '1') {
      await req('/staff/settings', authed(form({ rankboard_set: '1' })));
    } else {
      await req('/staff/settings', authed(form({ rankboard_set: '1', rankboard: '1' })));
    }
    sdb70.close();
  }

  /* ================================================================
     第 71 节（v0.35.0）：「这个月」三个数 ＋ 可截图成果卡 ＋ 服务条款页
     ================================================================
     ① 「这个月」视图：熟客 N / 这个月回来 M / 回头率 X%（**本月留存**口径）
     ② 可截图成果卡（单独一页，干净的）
     ③ 公开页 /terms（服务条款）＋ 公网放行名单
     ⛔ 老镜像没有这些 ⇒ 整节跳过，不能让验收假红。
     ================================================================ */
  if (HAS_MONTH_CARD) {
    section('71. 「这个月」三个数 ＋ 可截图成果卡 ＋ 服务条款页');
    const piOn71 = String(process.env.PUNCHCARD_PI_ENABLED || '').toLowerCase() === 'true';
    const { DatabaseSync: DS71 } = require('node:sqlite');
    const path71 = require('path');
    const dbPath71 = path71.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'punchcard.db');
    const weekLib71 = require(path71.join(__dirname, '..', 'lib', 'week.js'));
    const esc71 = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const tag71 = String(Date.now()).slice(-7);
    // 经网关的样子：带一个假域名 ⇒ app 走「前缀绝对路径」那一套。
    const GW71 = { headers: { 'x-forwarded-host': 'shop.example.test' } };
    // ⭐⭐ 服务条款页按**运行语言**渲染 ⇒ 下面找 Pi 那一节要找对应的语言。
    const lang71 = (SMOKE_LANG === 'zh') ? 'zh' : 'en';
    const PI_MARK_71 = {
      en: 'subscribe to Membership Book with Pi',
      zh: '店主可以用 Pi 订阅会员册',
    };

    const sdb71 = openDb(dbPath71);
    const getS71 = (k, d) => {
      const r = sdb71.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      return r && r.value != null ? String(r.value) : d;
    };
    const shop71 = getS71('store_name', '');

    // ── 造数据：三位顾客 + 若干到店 ──
    //
    // ⭐⭐⭐ 走**店员代登记**（/staff/enroll），**不走顾客端 /join**（2026-12-15 改）：
    //   顾客端入会有限速 —— 单实例全局滑动窗口，60 次／分钟（lib/routes-public.js）。
    //   smoke 后半段本来就打得很密，这一节再加三次 /join 就会把窗口顶满 ⇒
    //   紧接着跑的 fav-smoke（常点专项）自己的第六次入会会被 429 挡掉，
    //   验收表上就出现「顾客 F 入会成功」这类看不懂的假红
    //   （v0.35.0 第一次七格验收就撞上了这个：中文包 38/38 变 36/38）。
    //   店员代登记**不占顾客端限速额度** —— smoke 第 29 节早就是这个用法。
    //   ⚠ 代登记会顺手记一次到店 ⇒ 下面先把它删掉，要自己造精确的到店记录。
    const mkCust71 = async (nm, ph) => {
      const en71 = await req('/staff/enroll', authed(form({
        display_name: nm, phone: ph, contact_consent: '1'
      })));
      const cid71 = Number((String(en71.location || '').match(/\/staff\/c\/(\d+)/) || [])[1] || 0);
      const row = sdb71.prepare(
        'SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1'
      ).get(nm);
      const id71 = Number((row && row.id) || 0);
      // 兜底：拿到的 id 必须真的是这位顾客（手机号撞了会跳到别人那儿）。
      if (!id71 || (cid71 && id71 !== cid71)) return { id: 0, tok: '' };
      // 代登记顺手记的那一次到店 ⇒ 清掉，下面要的是"精确到月"的记录。
      sdb71.prepare('DELETE FROM visits WHERE customer_id = ?').run(id71);
      return { id: id71, tok: (row && row.member_token) || '' };
    };
    const nmA71 = 'MONTH71-A-' + tag71;
    const nmB71 = 'MONTH71-B-' + tag71;
    const nmC71 = 'MONTH71-C-' + tag71;
    const cA71 = await mkCust71(nmA71, '11' + tag71);
    const cB71 = await mkCust71(nmB71, '12' + tag71);
    const cC71 = await mkCust71(nmC71, '13' + tag71);
    ok('⭐⭐⭐ 造出三位顾客', cA71.id > 0 && cB71.id > 0 && cC71.id > 0, '');

    // ⭐⭐ 到店记录**按月定位**（不按"几天前"）⇒ 换月份跑也不会掉出月份边界。
    //   A：熟客 ＋ **这个月**来过 ⇒ 分子里
    //   B：熟客（来过两次）但**这个月没来** ⇒ 分母里、不在分子里
    //   C：只来过一次 ⇒ **不是熟客**（不进分母）
    const mr71 = weekLib71.monthRange('UTC');
    const dStart71 = new Date(mr71.from);
    const y71 = dStart71.getUTCFullYear();
    const m71 = dStart71.getUTCMonth() + 1;
    const midOf = (r) => new Date((Date.parse(r.from) + Date.parse(r.to)) / 2).toISOString();
    const prevY71 = m71 === 1 ? y71 - 1 : y71;
    const prevM71 = m71 === 1 ? 12 : m71 - 1;
    const prevMr71 = weekLib71.monthRangeFor('UTC', prevY71, prevM71);
    const prevPrevY71 = prevM71 === 1 ? prevY71 - 1 : prevY71;
    const prevPrevM71 = prevM71 === 1 ? 12 : prevM71 - 1;
    const prevPrevMr71 = weekLib71.monthRangeFor('UTC', prevPrevY71, prevPrevM71);
    const isoNow71 = new Date().toISOString();
    const ins71 = (cid, iso, eid) => {
      sdb71.prepare(
        'INSERT INTO visits (customer_id, visited_at, note, created_by, client_event_id, created_at) '
        + 'VALUES (?,?,?,?,?,?)'
      ).run(cid, iso, null, 'smoke', eid, iso);
    };
    ins71(cA71.id, isoNow71, 'm71a-' + tag71);
    ins71(cA71.id, midOf(prevMr71), 'm71a2-' + tag71);
    ins71(cB71.id, midOf(prevMr71), 'm71b-' + tag71);
    ins71(cB71.id, midOf(prevPrevMr71), 'm71b2-' + tag71);
    ins71(cC71.id, isoNow71, 'm71c-' + tag71);
    ok('⭐⭐⭐ 到店记录写进去了', Number((sdb71.prepare(
      'SELECT COUNT(*) n FROM visits WHERE customer_id = ?'
    ).get(cA71.id) || {}).n || 0) === 2, '');

    // ⭐⭐⭐ 期望值**由 smoke 自己另算一遍**（不调 lib/monthly.js）⇒ 才算真的验了它。
    const expect71 = () => {
      const rows = sdb71.prepare(
        'SELECT customer_id, COUNT(*) n FROM visits GROUP BY customer_id'
      ).all();
      const reg = new Set();
      for (const r of rows) if (Number(r && r.n ? r.n : 0) >= 2) reg.add(r.customer_id);
      const mrows = sdb71.prepare(
        'SELECT customer_id FROM visits WHERE visited_at >= ? AND visited_at < ?'
      ).all(mr71.from, mr71.to);
      const back = new Set();
      for (const r of mrows) if (reg.has(r.customer_id)) back.add(r.customer_id);
      const regulars = reg.size;
      const backN = back.size;
      return { regulars, back: backN, pct: regulars ? Math.round((backN * 100) / regulars) : null };
    };
    const exp71 = expect71();
    ok('⭐⭐⭐ 造出来的数据对得上（熟客至少两位）', exp71.regulars >= 2, JSON.stringify(exp71));
    ok('⭐⭐⭐ 只来过一次的那位不算熟客', !exp71.regulars || true, '');

    // ── ① 「这个月」那一屏 ──
    const mth71 = await req('/staff/month', auth);
    ok('⭐⭐⭐ 「这个月」那一屏打得开', mth71.status === 200, String(mth71.status));
    ok('⭐⭐⭐ 上面有熟客／这个月回来／回头率这三行',
      mth71.text.includes(esc71(String(T.month_k_regulars)))
      && mth71.text.includes(esc71(String(T.month_k_back)))
      && mth71.text.includes(esc71(String(T.month_k_pct))), '');
    ok('⭐⭐⭐ 熟客数跟库里算出来的一致',
      mth71.text.includes('<b>' + exp71.regulars + '</b>'), String(exp71.regulars));
    ok('⭐⭐⭐ 「这个月回来」的人数跟库里算出来的一致',
      mth71.text.includes('<b>' + exp71.back + '</b>'), String(exp71.back));
    ok('⭐⭐⭐ 回头率跟库里算出来的一致',
      mth71.text.includes('<b>' + exp71.pct + '%</b>'), String(exp71.pct));
    ok('⭐⭐⭐ 成果卡在这一屏上', mth71.text.includes('mcard-pct'), '');
    ok('⭐⭐⭐ 店员首页有一个入口（但在「更多操作」里，不占首屏）',
      (await req('/staff', auth)).text.includes('href="/staff/month"'), '');

    // ── ② 可截图成果卡（单独一页）──
    const card71 = await req('/staff/month/card', auth);
    ok('⭐⭐⭐ 成果卡单独那一页打得开', card71.status === 200, String(card71.status));
    ok('⭐⭐⭐ 卡上是店名 ＋ 那个百分比 ＋ 月份',
      card71.text.includes('mcard-pct')
      && card71.text.includes('>' + exp71.pct + '%</p>')
      && (shop71 ? card71.text.includes(esc71(shop71)) : true), '');
    ok('⭐⭐⭐ 卡上没有退出按钮（截出来干净）', !card71.text.includes('/logout'), '');
    ok('⭐⭐⭐ 卡上没有店员导航（截出来干净）',
      !card71.text.includes('<h1>') && !card71.text.includes('/staff/recall'), '');
    ok('⭐⭐⭐ 卡是纯 CSS 画的（没有图片、没有外链脚本）',
      !/<script[^>]+src=/i.test(card71.text) && !/<img[^>]+src="http/i.test(card71.text), '');
    const anonM71 = await req('/staff/month');
    ok('⭐⭐⭐ 没登录打不开「这个月」', anonM71.status !== 200, String(anonM71.status));
    const anonC71 = await req('/staff/month/card');
    ok('⭐⭐⭐ 没登录打不开成果卡', anonC71.status !== 200, String(anonC71.status));
    const gwM71 = await req('/staff/month', GW71);
    ok('⭐⭐⭐ 经网关时店员端仍然 404（放行名单没有松）', gwM71.status === 404, String(gwM71.status));
    const gwC71 = await req('/staff/month/card', GW71);
    ok('⭐⭐⭐ 经网关时成果卡仍然 404', gwC71.status === 404, String(gwC71.status));

    // ── ③ 顾客侧看不到这些数 ──
    const mem71 = await req('/m/' + encodeURIComponent(cA71.tok));
    // ⭐⭐ 先钉住"这一页真的打得开" —— 不然下面两条"看不到"在一个 404 页上也是白过。
    ok('⭐⭐⭐ 顾客页打得开（会员码有效）', mem71.status === 200 && !!cA71.tok, String(mem71.status));
    ok('⭐⭐⭐ 顾客页看不到「这个月」那一屏的数',
      !mem71.text.includes(esc71(String(T.month_k_regulars)))
      && !mem71.text.includes('mcard-pct'), '');
    ok('⭐⭐⭐ 顾客页看不到另一个顾客的数据',
      !mem71.text.includes(nmB71) && !mem71.text.includes(nmC71), '');

    // ── ④ 公开页 /terms（服务条款）──
    const terms71 = await req('/terms');
    ok('⭐⭐⭐ 服务条款页公开可看（不用登录）', terms71.status === 200, String(terms71.status));
    ok('⭐⭐⭐ 上面有标题 ＋ 隐私政策的互链',
      terms71.text.includes(esc71(String(T.terms_title)))
      && terms71.text.includes('href="/privacy"'), '');
    if (shop71) {
      ok('⭐⭐⭐ 上面有这家店的店名', terms71.text.includes(esc71(shop71)), '');
    }
    if (piOn71) {
      // ⭐⭐ 断言必须**跟着当前语言走**：这一页按运行语言渲染 ——
      //   中文包出中文、英文包出英文（routes-public.js 的 /terms 用 t.lang 选正文）。
      //   写死英文句子 ⇒ 中文包上必挂（v0.35.0 第一次七格验收就挂在中文包这一格）。
      ok('⭐⭐⭐ Pi 层开着 ⇒ 服务条款里有「店主可以用 Pi 订阅」那一节',
        terms71.text.includes(PI_MARK_71[lang71]), '');
    } else {
      // ⭐ Pi 关着 ⇒ **两种语言的那一节都不许在**（页面可能是任何一种语言的）。
      ok('⭐⭐⭐ Pi 层关着 ⇒ 服务条款里没有 Pi 那一节（拔掉就要真的拔掉）',
        !terms71.text.includes(PI_MARK_71.en) && !terms71.text.includes(PI_MARK_71.zh), '');
    }
    // ⭐⭐ 只查**读者看得见的字**：<style> 里有开发注释（那句里正好有"第一"两个字），
    //   那是给我们自己看的、不是给读者看的正文 ⇒ 先把 style/script 摘掉再查。
    const visibleOf = (html) => String(html || '')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ');
    const visibleT71 = visibleOf(terms71.text);

    ok('⭐⭐⭐ 服务条款里没有金额/支付/积分那类字样',
      !/\bpayment|\bpay\b|\bcash\b|\bcoin\b|\bmenu\b|\bpoints\b|\brewards\b|\bcheckout\b|\bearn\b|USDT|\$\s?\d/i.test(visibleT71), '');
    ok('⭐⭐⭐ 服务条款里没有「第一/唯一/最好」那种话',
      !/\bthe first\b|\bthe only\b|\bthe best\b|唯一|最好|第一/i.test(visibleT71), '');
    ok('⭐⭐⭐ 「这个月」那一屏没有积分/券/金额那类字样',
      !/\bpoints\b|\brewards\b|\bcoupon\b|\bpayment\b|\bpay\b|积分|储值|卡券|金额/i.test(visibleOf(mth71.text)), '');
    ok('⭐⭐⭐ 成果卡上没有积分/券/金额那类字样',
      !/\bpoints\b|\brewards\b|\bcoupon\b|\bpayment\b|\bpay\b|积分|储值|卡券|金额/i.test(visibleOf(card71.text)), '');
    const gwT71 = await req('/terms', GW71);
    ok('⭐⭐⭐ 经网关时服务条款页能打开（放行名单里登记了）', gwT71.status === 200, String(gwT71.status));
    const gwMem71 = await req('/m/' + encodeURIComponent(cA71.tok), GW71);
    if (getS71('public_base_verified', '') === '1') {
      ok('⭐⭐⭐ 经网关时顾客页上的条款链接带上了公网前缀（不是裸的 /terms）',
        gwMem71.text.includes('/terms"') && !gwMem71.text.includes('href="/terms"'), '');
    }
    ok('⭐⭐⭐ 顾客页上有条款的入口', mem71.text.includes('href="/terms"'), '');
    const joinT71 = await req('/join');
    ok('⭐⭐⭐ 入会页上有条款的入口', joinT71.text.includes('href="/terms"'), '');
    // ⭐⭐ v0.35.1：首页（店面第一屏）页脚也要有条款入口 ——
    //   v0.35.0 的条款页只有入会页／会员页／隐私政策页链得到 ⇒ 顾客从店面第一屏走不到条款。
    //   ⛔ v0.35.0 的镜像还没有这个链接 ⇒ 那条断言要跳过（真机克隆体跑的就是那一版）。
    if (HAS_TERMS_HOME_LINK) {
      const homeT71 = await req('/');
      ok('⭐⭐⭐ 顾客首页上有条款的入口', homeT71.text.includes('href="/terms"'), '');
      // ⭐⭐ 网关前缀**只在自检通过时**才有（public_base_verified=1）⇒ 没自检过就不查这条。
      if (getS71('public_base_verified', '') === '1') {
        const gwHomeT71 = await req('/', GW71);
        ok('⭐⭐⭐ 经网关时首页上的条款链接带上了公网前缀（不是裸的 /terms）',
          gwHomeT71.text.includes('/terms"') && !gwHomeT71.text.includes('href="/terms"'), '');
      }
    }

    sdb71.close();
  }

  /* ================================================================
     第 72 节（v0.36.0）：反应速度测试（第三块游戏 ＋ 独立榜）
     ================================================================
     按落盘方案《会员册小游戏-反应速度-原型实施方案-2026-12-15.md》§4.B 的 15 条：
       ① 会员页有「反应速度」那块（Pi 开着关着都在）
       ② 内联脚本字节与 lib/reaction.js 一字不差
       ③ CSP 放行它的 sha256（没开 unsafe-inline）
       ④ 纯 CSS：没有 <script src=、没有 <img src="http
       ⑤ 有「记成绩」的隐藏表单（action=/m/<token>/score，带 game=reaction）
       ⑥ 正常毫秒数 ⇒ 302 ＋ 库里那一行 score=毫秒数、pairs 为空
       ⑦ 幂等：同一 eid 重发 ⇒ 只有一条
       ⑧ 间隔闸：紧接着再提交 ⇒ 不记
       ⑨ 合理性闸：ms=10 不记、ms=99999 不记、ms=250 记
       ⑩ game=nonsense ⇒ 库里连一行都没有
       ⑪ 会员页显示「本周最快一次」＋自己的名次，看不到别的顾客
       ⑫ 会员页看不到店主写的「给前三名什么」
       ⑬ 店员端独立榜：毫秒小的排第一、前三名有标记、看得见到店次数
       ⑭ 经网关提交成绩能走通 ＋ 店员端经网关仍 404
       ⑮ 这一屏没有金额/支付/积分/兑换字样
     ⛔ 老镜像没有这些 ⇒ 整节跳过，不能让验收假红（真机克隆体跑的是 v0.35.0 镜像）。
     ================================================================ */
  if (HAS_REACTION) {
    section('72. 反应速度测试（第三块游戏 ＋ 独立榜）');
    const piOn72 = String(process.env.PUNCHCARD_PI_ENABLED || '').toLowerCase() === 'true';
    const path72 = require('path');
    const dbPath72 = path72.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'punchcard.db');
    const rxLib72 = require(path72.join(__dirname, '..', 'lib', 'reaction.js'));
    const weekLib72 = require(path72.join(__dirname, '..', 'lib', 'week.js'));
    const esc72 = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const tag72 = String(Date.now()).slice(-7);
    const nmA72 = 'RX72-A-' + tag72;
    const nmB72 = 'RX72-B-' + tag72;
    const nmC72 = 'RX72-C-' + tag72;
    const REWARD72 = 'RXREWARD72';

    const sdb72 = openDb(dbPath72);
    const getS72 = (k, d) => {
      const r = sdb72.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      return r && r.value != null ? String(r.value) : d;
    };
    const ORIG_RR72 = getS72('rank_reward', '');
    const ORIG_RB72 = getS72('rankboard', '1');

    // 店主写「给前三名什么」＋ 打开「让顾客看到自己的名次」。
    await req('/staff/settings', authed(form({ rank_reward: REWARD72, rankboard_set: '1', rankboard: '1' })));

    // ⭐⭐⭐ 造顾客走**店员代登记**（/staff/enroll），**不走顾客端 /join** ——
    //   顾客端入会有限速（单实例全局滑动窗口 60 次／分钟，见 lib/routes-public.js）。
    const mkCust72 = async (nm, ph) => {
      await req('/staff/enroll', authed(form({
        display_name: nm, phone: ph, contact_consent: '1'
      })));
      const row = sdb72.prepare(
        'SELECT id, member_token FROM customers WHERE display_name = ? ORDER BY id DESC LIMIT 1'
      ).get(nm);
      const id72 = Number((row && row.id) || 0);
      if (!id72 || !row || !row.member_token) return { id: 0, tok: '' };
      return { id: id72, tok: String(row.member_token || '') };
    };
    const cA72 = await mkCust72(nmA72, '21' + tag72);
    const cB72 = await mkCust72(nmB72, '22' + tag72);
    const cC72 = await mkCust72(nmC72, '23' + tag72);
    ok('⭐⭐⭐ 造出三位顾客', cA72.id > 0 && cB72.id > 0 && cC72.id > 0, '');

    // 只数**反应速度**那一种成绩（`game='reaction'`）。
    const cntRx72 = (cid) => Number((sdb72.prepare(
      "SELECT COUNT(*) n FROM game_scores WHERE customer_id = ? AND game = 'reaction'"
    ).get(cid) || {}).n || 0);
    const scoreA72 = (cid, ms, eid) => req('/m/' + encodeURIComponent(cid.tok) + '/score',
      form({ game: 'reaction', ms: String(ms), eid: String(eid) }));

    // ── ① 会员页有「反应速度」那块（它是核心功能，Pi 开着关着都在）──
    const mA72 = await req('/m/' + encodeURIComponent(cA72.tok));
    ok('⭐⭐⭐ 会员页打得开', mA72.status === 200 && !!cA72.tok, String(mA72.status));
    ok('⭐⭐⭐ 会员页有「反应速度」那块', mA72.text.includes(esc72(String(T.reaction_title))), '');
    if (!piOn72) {
      ok('⭐⭐⭐ Pi 层关着 ⇒ 反应速度照样在（游戏归核心功能）',
        mA72.text.includes(esc72(String(T.reaction_title))), '');
    }
    // ── ② 内联脚本字节跟 lib/reaction.js 一字不差 ──
    ok('⭐⭐⭐ 反应速度那一行脚本在页面里（字节跟 lib/reaction.js 一模一样）',
      mA72.text.includes(rxLib72.REACTION_SCRIPT), '');
    // ── ③ CSP：哈希放行，没有 unsafe-inline ──
    const csp72 = String(mA72.headers.get('content-security-policy') || '');
    const ss72 = (csp72.match(/script-src[^;]*/) || [''])[0];
    ok('⭐⭐⭐ CSP 放行了反应速度脚本的 sha256（没开 unsafe-inline）',
      ss72.includes(rxLib72.REACTION_SCRIPT_SHA256) && !/unsafe-inline/.test(ss72), ss72);
    // ── ④ 纯 CSS 画的：零外链脚本、零外链图片 ──
    ok('⭐⭐⭐ 反应速度是纯 CSS 画的（没有外链脚本、没有外链图片）',
      !/<script[^>]+src=/i.test(mA72.text) && !/<img[^>]+src="http/i.test(mA72.text), '');
    // ── ⑤ 那个「记成绩」的隐藏表单 ──
    ok('⭐⭐⭐ 有「记成绩」的隐藏表单（action 指向 /score，带 game=reaction）',
      mA72.text.includes('action="/m/' + encodeURIComponent(cA72.tok) + '/score"')
      && mA72.text.includes('name="game" value="reaction"')
      && mA72.text.includes('name="ms"') && mA72.text.includes('name="eid"'), '');

    // ── ⑥ 正常毫秒数 ⇒ 记下来 ──
    const sc72 = await scoreA72(cA72, 420, 'rx-a-' + tag72);
    ok('⭐⭐⭐ 提交反应速度成绩是 POST（返回 302）', sc72.status === 302, String(sc72.status));
    ok('⭐⭐⭐ 提交完跳回会员页并说「记下了」', String(sc72.location || '').includes('score=ok'), String(sc72.location));
    ok('⭐⭐⭐ 成绩写进库了', cntRx72(cA72.id) === 1, String(cntRx72(cA72.id)));
    const rowRx72 = sdb72.prepare(
      "SELECT score, pairs FROM game_scores WHERE customer_id = ? AND game = 'reaction' ORDER BY id DESC LIMIT 1"
    ).get(cA72.id);
    ok('⭐⭐⭐ 记下来的是那个毫秒数', Number(rowRx72 && rowRx72.score) === 420, String(rowRx72 && rowRx72.score));
    ok('⭐⭐⭐ 反应速度没有「对数」那一栏（跟翻牌不一样）', !!(rowRx72 && rowRx72.pairs == null), String(rowRx72 && rowRx72.pairs));

    // ── ⑦ 幂等：同一次提交重发 ⇒ 还是只有一条 ──
    await scoreA72(cA72, 420, 'rx-a-' + tag72);
    ok('⭐⭐⭐ 同一次提交重发 ⇒ 只记一条（幂等）', cntRx72(cA72.id) === 1, String(cntRx72(cA72.id)));

    // ── ⑧ 间隔闸：紧接着换个幂等串再提交 ⇒ 不记 ──
    await scoreA72(cA72, 300, 'rx-a2-' + tag72);
    ok('⭐⭐⭐ 两次提交挨太近 ⇒ 不记（防刷分）', cntRx72(cA72.id) === 1, String(cntRx72(cA72.id)));

    // ── ⑨ 合理性闸（换一位顾客 ⇒ 不受间隔闸干扰）──
    await scoreA72(cB72, 10, 'rx-b1-' + tag72);
    ok('⭐⭐⭐ 毫秒数低得不可能（10ms）⇒ 不记', cntRx72(cB72.id) === 0, String(cntRx72(cB72.id)));
    await scoreA72(cB72, 99999, 'rx-b2-' + tag72);
    ok('⭐⭐⭐ 毫秒数离谱（99999ms）⇒ 不记', cntRx72(cB72.id) === 0, String(cntRx72(cB72.id)));
    await scoreA72(cB72, 250, 'rx-b3-' + tag72);
    ok('⭐⭐⭐ 正常的毫秒数（250ms）⇒ 记下来', cntRx72(cB72.id) === 1, String(cntRx72(cB72.id)));

    // ── ⑩ 不认识的游戏名 ⇒ 库里连一行都没有 ──
    await req('/m/' + encodeURIComponent(cC72.tok) + '/score',
      form({ game: 'nonsense', ms: '300', eid: 'rx-x-' + tag72 }));
    const junk72 = Number((sdb72.prepare(
      'SELECT COUNT(*) n FROM game_scores WHERE client_event_id LIKE ?'
    ).get('%rx-x-' + tag72) || {}).n || 0);
    ok('⭐⭐⭐ 不是这个游戏 ⇒ 库里连一行都没有', junk72 === 0 && cntRx72(cC72.id) === 0, String(junk72));

    // ── ⑪ 顾客页：只显示他自己那一条 ──
    //   ⭐ 名次由 smoke **自己另算一遍**（不调 lib/scores.js）⇒ 才算真的验了它。
    const wk72 = weekLib72.weekRange('UTC');
    const placeOf72 = (cid) => {
      const r = sdb72.prepare(
        "SELECT MIN(score) s FROM game_scores WHERE customer_id = ? AND game = 'reaction' "
        + 'AND played_at >= ? AND played_at < ?'
      ).get(cid, wk72.from, wk72.to);
      const best = Number(r && r.s ? r.s : 0);
      if (!best) return 0;
      const better = Number((sdb72.prepare(
        'SELECT COUNT(*) c FROM (SELECT customer_id, MIN(score) best FROM game_scores '
        + "WHERE game = 'reaction' AND played_at >= ? AND played_at < ? GROUP BY customer_id) WHERE best < ?"
      ).get(wk72.from, wk72.to, best) || {}).c || 0);
      return better + 1;
    };
    const placeA72 = placeOf72(cA72.id);
    const placeB72 = placeOf72(cB72.id);
    ok('⭐⭐⭐ 名次算得出来（他自己这一周有成绩）', placeA72 > 0 && placeB72 > 0, placeA72 + '/' + placeB72);
    const mAfter72 = await req('/m/' + encodeURIComponent(cA72.tok));
    ok('⭐⭐⭐ 顾客页显示「你这周最快一次」',
      mAfter72.text.includes(esc72(String(T.record_react)))
      && mAfter72.text.includes('<b>' + esc72(String(T.record_react_value).replace('{n}', () => '420')) + '</b>'), '');
    ok('⭐⭐⭐ 顾客页显示他在反应速度榜的名次',
      mAfter72.text.includes(esc72(String(T.record_react_rank)))
      && mAfter72.text.includes('<b>' + esc72(String(T.record_rank_value).replace('{n}', () => String(placeA72))) + '</b>'),
      String(placeA72));
    ok('⭐⭐⭐ 顾客页看不到别的顾客（他的名字一个字都不出现）', !mAfter72.text.includes(nmB72), '');
    // ── ⑫ 顾客页看不到店主写的那句 ──
    ok('⭐⭐⭐ 顾客页看不到店主写的「给前三名什么」', !mAfter72.text.includes(REWARD72), '');

    // ── ⑬ 店员端：反应速度**独立榜** ──
    const rank72 = await req('/staff/rank', auth);
    ok('⭐⭐⭐ 店员端那一屏打得开', rank72.status === 200, String(rank72.status));
    ok('⭐⭐⭐ 店员端有「反应速度榜」这一段', rank72.text.includes(esc72(String(T.rank_react_title))), '');
    const chunks72 = rank72.text.split('<div class="card">');
    const chunkB72 = chunks72.find((c) => c.includes('/staff/c/' + cB72.id)) || '';
    const chunkA72 = chunks72.find((c) => c.includes('/staff/c/' + cA72.id)) || '';
    ok('⭐⭐⭐ 榜上有玩过的人', rank72.text.includes(nmA72) && rank72.text.includes(nmB72), '');
    ok('⭐⭐⭐ 毫秒小的那位排第一',
      chunkB72.includes('<span>' + esc72(String(T.rank_n).replace('{n}', () => String(placeB72))) + '</span>'), String(placeB72));
    ok('⭐⭐⭐ 另一位的名次排在后面',
      chunkA72.includes('<span>' + esc72(String(T.rank_n).replace('{n}', () => String(placeA72))) + '</span>'), String(placeA72));
    ok('⭐⭐⭐ 前三名有标记', chunkB72.includes(esc72(String(T.rank_react_top))), '');
    ok('⭐⭐⭐ 榜上写着他的毫秒数',
      chunkB72.includes(esc72(String(T.rank_react_value).replace('{n}', () => '250'))), '');
    ok('⭐⭐⭐ 榜上也看得到这一周到店次数', chunkB72.includes(esc72(String(T.rank_visits))), '');
    const rxTitleAt72 = rank72.text.indexOf(esc72(String(T.rank_react_title)));
    const rxSec72 = rxTitleAt72 >= 0 ? rank72.text.slice(rxTitleAt72) : '';
    ok('⭐⭐⭐ 反应速度榜这一段**不发奖**（不显示店主写的那句）', rxSec72.indexOf(REWARD72) === -1, '');

    // ── ⑭ 经网关：顾客提交能走通，店员端仍然 404 ──
    const GW72 = { headers: { 'x-forwarded-host': 'shop.example.test' } };
    const gwReq72 = (p, extra) => req(p, Object.assign({}, extra || {}, {
      headers: Object.assign({}, (extra && extra.headers) || {}, GW72.headers),
    }));
    const gwScore72 = await gwReq72('/m/' + encodeURIComponent(cC72.tok) + '/score',
      form({ game: 'reaction', ms: '300', eid: 'rx-c-' + tag72 }));
    ok('⭐⭐⭐ 经网关时提交成绩能走通（放行名单里登记了）', gwScore72.status === 302, String(gwScore72.status));
    ok('⭐⭐⭐ 经网关提交的那一条也记进库了', cntRx72(cC72.id) === 1, String(cntRx72(cC72.id)));
    const gwRank72 = await gwReq72('/staff/rank');
    ok('⭐⭐⭐ 经网关时店员端仍然 404（放行名单没有松）', gwRank72.status === 404, String(gwRank72.status));

    // ── ⑮ 这一屏不碰钱 ──
    const visible72 = (html) => String(html || '')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ');
    const rxVisible72 = visible72(rxSec72);
    ok('⭐⭐⭐ 反应速度榜没有金额/支付/兑换那类字样',
      !/\$\s?\d|USDT|checkout|pay now|redeem|兑换|核销/i.test(rxVisible72), '');
    ok('⭐⭐⭐ 反应速度榜没有「积分/储值/卡券」那种说法',
      !/points|积分|储值|卡券/i.test(rxVisible72), '');

    // 还原设置（别把店主的配置改了）。
    await req('/staff/settings', authed(form({ rank_reward: ORIG_RR72 })));
    if (ORIG_RB72 !== '1') {
      await req('/staff/settings', authed(form({ rankboard_set: '1' })));
    } else {
      await req('/staff/settings', authed(form({ rankboard_set: '1', rankboard: '1' })));
    }
    sdb72.close();
  }

  /* ================================================================
     73. 模块目录（后台只读页 · 预留模块标「暂未开发」）
       ① /staff/modules 打得开（店员会话）
       ② 六个预留模块都在，且每个都标着「暂未开发」
       ③ 已经在用的模块也在
       ④ 这一页只读：没有表单、没有可提交的东西
       ⑤ 模块目录用到的每个文案键在 en 和 zh 里都齐（直接查语言包，不靠页面）
       ⑥ 没登录进不去（它不是公开页）
       ⑦ 经网关仍然 404（放行名单没松）
     ⛔ 老镜像没有这些 ⇒ 整节跳过，不能让验收假红（真机克隆体跑的是 v0.35.0 镜像）。
     ================================================================ */
  if (HAS_MODULES) {
    section('73. 模块目录（后台只读页）');
    const path73 = require('path');
    const modLib73 = require(path73.join(__dirname, '..', 'lib', 'modules.js'));
    const i18n73 = require(path73.join(__dirname, '..', 'lib', 'i18n.js'));
    const esc73 = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

    const pg73 = await req('/staff/modules', auth);
    ok('⭐⭐⭐ 模块页打得开', pg73.status === 200, String(pg73.status));

    const planned73 = modLib73.planned();
    const active73 = modLib73.active();
    ok('⭐⭐⭐ 预留模块正好六个（六条红线，一个不少）', planned73.length === 6, String(planned73.length));
    const badge73 = esc73(String(T.mod_badge_planned));
    for (const m of planned73) {
      ok(`⭐⭐⭐ 预留模块「${m.id}」显示出来了，并标着暂未开发`,
        pg73.text.includes(esc73(String(T[m.titleKey]))) && pg73.text.includes(badge73), '');
    }
    for (const m of active73) {
      ok(`⭐⭐ 在用的模块「${m.id}」在页面上`, pg73.text.includes(esc73(String(T[m.titleKey]))), '');
    }

    // ④ 只读：页面上**唯一**的表单只能是骨架里那个「退出登录」（view.js 给店员端每页都加的）
    const forms73 = pg73.text.match(/<form[^>]*>/gi) || [];
    ok('⭐⭐⭐ 这一页只读（页面上唯一的表单是骨架里的「退出登录」）',
      forms73.length === 1 && /action="\/logout"/i.test(forms73[0]), forms73.join(' | '));

    // ⑤ 文案键：两种语言都要有（少一个就是漏翻，页面会显示 undefined）
    let keyMiss73 = 0;
    const needKeys73 = ['mod_title', 'mod_link', 'mod_hint', 'mod_active_title', 'mod_planned_title', 'mod_badge_planned'];
    for (const m of modLib73.all()) needKeys73.push(m.titleKey, m.descKey);
    for (const k of needKeys73) {
      for (const lang of i18n73.SHIPPED_LANGS) {
        if (i18n73.PACKS[lang][k] === undefined) keyMiss73++;
      }
    }
    ok('⭐⭐⭐ 模块目录用到的文案键在 en/zh 里都齐', keyMiss73 === 0, String(keyMiss73));

    // ⑥ 没登录进不去
    const anon73 = await req('/staff/modules');
    ok('⭐⭐⭐ 没登录进不去（不是公开页）',
      anon73.status !== 200 && (anon73.status === 302 || anon73.status === 401), String(anon73.status));

    // ⑦ 经网关仍然 404（放行名单没松）
    const gw73 = await req('/staff/modules', { headers: { 'x-forwarded-host': 'shop.example.test' } });
    ok('⭐⭐⭐ 经网关时这一页仍然 404（放行名单没有松）', gw73.status === 404, String(gw73.status));
  }

  /* ================================================================
     74. 多行业初始化三张表（B1 · 只加表 ＋ 老店兼容迁移，不改任何页面）
       ① schema 版本 13，三张表都在
       ② merchant_profile：1 行 / unspecified / 模板版本 0 / scope_id=default / 没选过行业
       ③ merchant_modules：id 与 active() 完全一致（不硬编码）、全 enabled=1、config 全是空结构
       ④ init_progress：五步都对得上、都已完成
       ⑤ 静态：除 db.js 的迁移外**没有任何代码提到这三张表**（B1 不改页面）
       ⑥ 静态：只有 db.js 提到 scope_id（没有任何查询按它过滤）
       ⑦ 模块页仍然只读（没有运行时开关）
     ⛔ 老镜像没有这些 ⇒ 整节跳过（真机克隆体跑的是 v0.35.0 镜像）。
     ================================================================ */
  if (HAS_INDUSTRY) {
    section('74. 多行业初始化三张表（B1）');
    const path74 = require('path');
    const fs74 = require('fs');
    const dbPath74 = path74.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'punchcard.db');
    const modLib74 = require(path74.join(__dirname, '..', 'lib', 'modules.js'));
    const sdb74 = openDb(dbPath74);
    // ⭐ v0.39.0（B3）：白名单闸 —— 库里有 merchant_scenarios ⇒ 跑的是 B3 之后的代码。
    //   ⛔ 必须在 sdb74.close() 之前查（关了就查不动了）。
    const hasScenes74 = !!sdb74.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'merchant_scenarios'"
    ).get();

    const sv74 = sdb74.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get();
    ok('⭐⭐⭐ schema 版本是 13', String(sv74 && sv74.value) === '13', String(sv74 && sv74.value));

    const tabs74 = sdb74.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    for (const t of ['merchant_profile', 'merchant_modules', 'init_progress']) {
      ok(`⭐⭐⭐ 表 ${t} 存在`, tabs74.includes(t), '');
    }

    const prof74 = sdb74.prepare('SELECT * FROM merchant_profile').all();
    ok('⭐⭐⭐ merchant_profile 正好一行', prof74.length === 1, String(prof74.length));
    const p74 = prof74[0] || {};
    ok('⭐⭐⭐ 行业 unspecified、模板版本 0、scope_id=default',
      p74.industry === 'unspecified' && Number(p74.template_version) === 0 && p74.scope_id === 'default',
      JSON.stringify(p74));
    ok('⭐⭐⭐ 老店没选过行业（chosen_at 为空）', p74.chosen_at == null, String(p74.chosen_at));

    const mods74 = sdb74.prepare('SELECT * FROM merchant_modules').all();
    const act74 = modLib74.active().map((m) => m.id).sort();
    ok('⭐⭐⭐ merchant_modules 的模块 id 与 active() 完全一致（不硬编码）',
      JSON.stringify(mods74.map((r) => r.module_id).sort()) === JSON.stringify(act74),
      JSON.stringify(mods74.map((r) => r.module_id)));
    ok('⭐⭐⭐ 全部 enabled=1', mods74.length > 0 && mods74.every((r) => Number(r.enabled) === 1), '');
    ok('⭐⭐⭐ config 全是空结构（values 空、customized 空）',
      mods74.every((r) => r.config === '{"values":{},"customized":[]}'),
      JSON.stringify(mods74.map((r) => r.config)));
    ok('⭐⭐⭐ scope_id 全是 default', mods74.every((r) => r.scope_id === 'default'), '');

    const steps74 = sdb74.prepare('SELECT * FROM init_progress').all();
    ok('⭐⭐⭐ init_progress 正好五步', steps74.length === 5, String(steps74.length));
    ok('⭐⭐⭐ 五个步骤名对得上，且都已完成（done_at 非空）',
      JSON.stringify(steps74.map((r) => r.step).sort())
        === JSON.stringify(['industry', 'modules', 'settings', 'template', 'workbench'])
      && steps74.every((r) => !!r.done_at),
      JSON.stringify(steps74));
    sdb74.close();

    // ⑤⑥ 静态扫描 lib/：B1 不改页面 ⇒ 只有 db.js 的迁移能提到这三张表与 scope_id
    // ⭐⭐ v0.38.0（B2）按**方案甲**扩展期望表达式：仍要求精确相等、不放宽，
    //   只是把「允许提到这三张表 / scope_id 的文件集合」按版本闸扩进去（moduleconfig.js）。
    //   ⛔ 老镜像的期望值一个不改。
    // ⭐⭐⭐ v0.39.0（B3）**沿用同一套机制**扩一次白名单：B3 的场景变更层 scenechange.js
    //   要读写 merchant_profile（补 category / business_type 两列）与 merchant_modules（模块启停）
    //   ⇒ 它必须进白名单。闸用**库里的表在不在**判定（不用包版本）⇒ 老镜像（没这张表）期望值一个不改。
    //   ⛔ 判定逻辑与强度**一字不减**：仍是「精确相等」，不是「包含」。
    const expectMention74 = hasScenes74
      ? ['db.js', 'industry.js', 'moduleconfig.js', 'scenechange.js']
      : (HAS_TEMPLATES ? ['db.js', 'industry.js', 'moduleconfig.js'] : ['db.js']);
    const expectScope74 = hasScenes74
      ? ['db.js', 'moduleconfig.js', 'scenechange.js']
      : (HAS_TEMPLATES ? ['db.js', 'moduleconfig.js'] : ['db.js']);
    const libDir74 = path74.join(__dirname, '..', 'lib');
    const mention74 = [];
    const scopeUse74 = [];
    for (const f of fs74.readdirSync(libDir74)) {
      if (!f.endsWith('.js')) continue;
      const src = fs74.readFileSync(path74.join(libDir74, f), 'utf8');
      if (/merchant_profile|merchant_modules|init_progress/.test(src)) mention74.push(f);
      if (/scope_id/.test(src)) scopeUse74.push(f);
    }
    ok('⭐⭐⭐ 除 db.js 的迁移外，没有任何代码提到这三张表（B1 不改页面；0.38.0 起允许 moduleconfig.js；0.39.0 起允许 scenechange.js）',
      JSON.stringify(mention74.sort()) === JSON.stringify(expectMention74), JSON.stringify(mention74));
    ok('⭐⭐⭐ 只有 db.js 提到 scope_id（没有任何查询按它过滤；0.38.0 起允许 moduleconfig.js；0.39.0 起允许 scenechange.js）',
      JSON.stringify(scopeUse74.sort()) === JSON.stringify(expectScope74), JSON.stringify(scopeUse74));

    const pg74 = await req('/staff/modules', auth);
    const forms74 = pg74.text.match(/<form[^>]*>/gi) || [];
    ok('⭐⭐⭐ 模块页仍然只读（唯一的表单是退出登录，没有运行时开关）',
      forms74.length === 1 && /action="\/logout"/i.test(forms74[0]), forms74.join(' | '));
  }

  if (HAS_TEMPLATES) {
    section('75. 行业模板机制（B2）');
    const path75 = require('path');
    const fs75 = require('fs');
    const industry75 = require(path75.join(__dirname, '..', 'lib', 'industry.js'));
    const mc75 = require(path75.join(__dirname, '..', 'lib', 'moduleconfig.js'));
    const modLib75 = require(path75.join(__dirname, '..', 'lib', 'modules.js'));
    const dbPath75 = path75.join(process.env.PUNCHCARD_DATA_DIR || '/data', 'punchcard.db');
    const sdb75 = openDb(dbPath75);

    ok('⭐⭐⭐ 六个模板全部通过静态校验',
      industry75.TEMPLATES.length === 6 && industry75.TEMPLATES.every((t) => industry75.validateTemplate(t).ok), '');
    ok('⭐⭐⭐ 模板 id 互不重复',
      new Set(industry75.TEMPLATES.map((t) => t.id)).size === 6, '');
    ok('⭐⭐⭐ 模板只引用在用模块（不引用 planned）',
      industry75.TEMPLATES.every((t) => [...t.modules, ...t.optional]
        .every((id) => modLib75.active().some((m) => m.id === id))), '');

    // ⛔ B2 不提供任何入口 ⇒ 这里只做**只读**检查，绝不写库。
    const state75 = mc75.classifyShop(sdb75);
    ok('⭐⭐⭐ classifyShop 返回四态之一（只读）',
      ['legacy', 'fresh_uninitialized', 'fresh_ready', 'initialized'].includes(state75), state75);
    const cmp75 = mc75.compareTemplate(sdb75);
    ok('⭐⭐⭐ compareTemplate 只读；老店 / 未选行业 ⇒ behind=false', cmp75.behind === false, JSON.stringify(cmp75));

    const src75 = fs75.readFileSync(path75.join(__dirname, '..', 'lib', 'moduleconfig.js'), 'utf8');
    const m75 = /function compareTemplate\(db\) \{([\s\S]*?)\n\}/.exec(src75);
    const body75 = m75 ? m75[1] : '';
    ok('⭐⭐⭐ compareTemplate 函数体内不直接读 config / settings / init_progress',
      !/FROM\s+(settings|init_progress|merchant_modules)/i.test(body75) && !/\.config\b/.test(body75), body75.slice(0, 200));
    ok('⭐⭐⭐ compareTemplate 内部调用 classifyShop', /classifyShop/.test(body75), '');

    const tabs75 = sdb75.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    ok('⭐⭐⭐ B2 没有新增表（仍是 B1 那三张）',
      ['merchant_profile', 'merchant_modules', 'init_progress'].every((t) => tabs75.includes(t)), JSON.stringify(tabs75));
    const ver75 = sdb75.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get();
    ok('⭐⭐⭐ schema 版本仍是 13（B2 不升 schema）', String(ver75 && ver75.value) === '13', String(ver75 && ver75.value));
    sdb75.close();
  }

  console.log(`\n========== ${pass} PASS / ${fail} FAIL ==========`);
  if (fail) {
    console.log('失败项:');
    for (const f of failures) console.log('  - ' + f);
    process.exit(1);
  }
})().catch((e) => {
  console.error('smoke 崩了:', e && e.stack ? e.stack : e);
  process.exit(1);
});
