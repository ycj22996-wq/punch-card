'use strict';
// Membership Book 一键验收 —— 作者不用懂测试，只要看最后那句结论。
// 用法：双击「一键验收.cmd」，或者在 PowerShell 里跑 node acceptance.js
//
// ⭐⭐⭐ 真机（Pi Desktop 装的那台）**不直接跑验收**。
//   原因：验收脚本会往库里写测试顾客、还会「从备份恢复」一次 ——
//        直接在真机上跑，等于把店主店里的真实客名单搅了。
//   做法：**照着真机克隆一个出来再跑** —— 同一个镜像、同一套环境变量、
//        一个全新的空数据目录。跑完整个克隆体删掉，真机从头到尾一个字节没动。
//   验完还会回头核一次真机的顾客数，对不上就报错。
const { execFileSync } = require('child_process');
const path = require('path');

const REAL_CONTAINER = 'pi-app-csh99cmbs-punchcard-punchcard-1';
const CLONE_NAME = 'punchcard-acceptance-clone';
const REAL_HOST = 'http://127.0.0.1:18080';

const TARGETS = [
  ['punchcard-new2-punchcard-1', '全新卷（第一次安装）'],
  ['punchcard-fresh-punchcard-1', '全新卷 + 中文'],
  ['punchcard-dev', '开发实例（源码挂载）'],
  ['punchcard-nopi', 'Pi 身份层关掉'],
  ['punchcard-zh', '中文市场包'],
  ['punchcard-verify-punchcard-1', '本地产物镜像'],
];

function docker(args) {
  try {
    // ⭐⭐ 超时从 180 秒提到 420 秒（2026-12-15 改）：smoke 现在要跑满全功能（含第 71 节）＋
    //   限速断言自己要等 61 秒 ⇒ **真机克隆体那一次会超过 3 分钟** ⇒
    //   以前会被 execFileSync 掐掉，输出被截断成空 ⇒ 验收表上那一格显示成 "0/-1"（看不懂的假红）。
    return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 420000 });
  } catch (e) {
    return (e.stdout || '') + (e.stderr || '');
  }
}

function dockerTry(args) {
  try {
    const out = execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 420000 });
    return { ok: true, out: out || '' };
  } catch (e) {
    return { ok: false, out: String((e.stdout || '') + (e.stderr || '')) };
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function running(name) {
  return docker(['ps', '--format', '{{.Names}}']).split(/\r?\n/).map((s) => s.trim()).includes(name);
}

// 中文是双宽字符，padEnd 按字符数算会把表格排歪 —— 自己算显示宽度。
function dispWidth(s) {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    const wide = (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x20000 && c <= 0x3fffd);
    w += wide ? 2 : 1;
  }
  return w;
}
function pad(s, n) {
  return s + ' '.repeat(Math.max(0, n - dispWidth(s)));
}

function runScript(container, script) {
  const out = docker(['exec', container, 'node', script]);
  const lines = out.split(/\r?\n/);
  const sum = lines.filter((l) => /PASS \/ /.test(l)).pop() || '';
  const m = sum.match(/(\d+) PASS \/ (\d+) FAIL/);
  // ⭐ 失败行的格式有两套：smoke.js 打「- 说明」，fav-smoke.js 打「FAIL  说明」。
  //   以前只认前者 ⇒ fav-smoke 失败时明细是空的，作者只看到一个数字。
  const fails = lines
    .filter((l) => /^\s+- /.test(l) || /^\s*FAIL\s+/.test(l))
    .map((l) => l.trim().replace(/^-\s*/, '').replace(/^FAIL\s+/, ''));
  if (!m) return { ok: false, pass: 0, fail: -1, fails: [out.split(/\r?\n/).slice(-6).join(' | ')] };
  return { ok: m[2] === '0', pass: Number(m[1]), fail: Number(m[2]), fails };
}

/**
 * ⭐⭐ 把**当前源码里**的验收脚本带进容器再跑（2026-11-22 加）。
 *
 *   为什么：装在真机上的旧镜像自带旧版 smoke.js，那版有两条假失败 ——
 *   页面内嵌 CSS 注释里有一句中文「…点一下就记一次到店」，跟按钮标签一模一样，
 *   断言用整串 includes 就误判成「按钮还在」。真机语言是 zh-CN ⇒ 每次必假红。
 *   （实测：旧镜像的 smoke.js 与当前源码只差这两处修正，没有别的断言差异。）
 *
 *   ⭐⭐⭐ **扩到所有实例的理由（2026-11-22 v0.11.4 时撞出来的）**：
 *   旧版 smoke.js 第 37 节（福利文案）跑完把 `settings.promo_text` 留成**空串**
 *   ⇒ **连着跑第二遍**时「显示默认那句」两条必假红（存了空 ⇒ 整块不显示）。
 *   验收一直跑在**刚重建的实例**上，所以以前从没暴露过；
 *   一旦不重建就复跑验收 ⇒ 五六个格子必假红、看着像坏了。
 *   ⇒ 统一用当前源码的脚本 ⇒ **验收可以复跑**。
 *
 *   ⛔ 只换**验收脚本**，不换 app 代码 —— 容器里跑的仍是**那个镜像**里的 app。
 */
function syncScripts(container) {
  for (const s of ['smoke.js', 'fav-smoke.js']) {
    dockerTry(['cp', path.join(__dirname, s), container + ':/app/scripts/' + s]);
  }
}

/* ------------------------------------------------------- 真机的克隆体 */

// 照着真机造一个一模一样的容器出来：同一个镜像、同一套环境变量、
// 但不挂卷（数据写在容器自己的临时层里，删容器就没了）。
function createClone() {
  const insp = dockerTry(['inspect', REAL_CONTAINER]);
  if (!insp.ok) return { ok: false, note: '真机容器没找到' };

  const image = dockerTry(['inspect', '--format', '{{.Config.Image}}', REAL_CONTAINER]).out.trim();
  const envRaw = dockerTry(['inspect', '--format', '{{json .Config.Env}}', REAL_CONTAINER]).out.trim();
  let env = [];
  try {
    env = JSON.parse(envRaw);
  } catch (e) {
    return { ok: false, note: '读不到真机的环境变量' };
  }
  if (!image) return { ok: false, note: '读不到真机的镜像' };

  // 上一次如果没跑干净，先把旧的克隆体清掉。
  dockerTry(['rm', '-f', CLONE_NAME]);

  const args = ['create', '--name', CLONE_NAME];
  for (const e of env) args.push('--env', e);
  args.push(image);
  const created = dockerTry(args);
  if (!created.ok) {
    const why = (created.out || '').trim().split(/\r?\n/).pop();
    return { ok: false, note: '造克隆体失败：' + why };
  }
  const started = dockerTry(['start', CLONE_NAME]);
  if (!started.ok) {
    dockerTry(['rm', '-f', CLONE_NAME]);
    return { ok: false, note: '克隆体起不来' };
  }
  return { ok: true, name: CLONE_NAME, image, envCount: env.length };
}

// 等它健康（跟真机一样的 healthcheck）
async function waitHealthy(name) {
  const deadline = Date.now() + 90000;
  let last = '';
  while (Date.now() < deadline) {
    const r = dockerTry(['inspect', '--format', '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}', name]);
    last = r.out.trim();
    if (last === 'healthy') return true;
    if (last === 'exited' || last === 'dead') return false;
    await sleep(1500);
  }
  return false;
}

// 真机自己的体检数据 —— 跑之前记一次，跑完再记一次，对不上就是碰了真机。
async function realMachineState() {
  try {
    const res = await fetch(REAL_HOST + '/healthz', { signal: AbortSignal.timeout(8000) });
    const j = JSON.parse(await res.text());
    return { ok: true, customers: j.customers, visits: j.visits, setup: j.setup };
  } catch (e) {
    return { ok: false, note: '连不上真机（' + (e && e.message) + '）' };
  }
}

(async () => {
  const rows = [];
  let allOk = true;

  console.log('');
  console.log('======================================================');
  console.log('  Membership Book 一键验收');
  console.log('======================================================');
  console.log('');
  console.log('  实例                       冒烟测试      常点专项');
  console.log('  ------------------------------------------------------');

  // ── 真机：先记下它现在的样子 ──────────────────────────────────
  const realBefore = await realMachineState();

  // ── 造克隆体 ────────────────────────────────────────────────
  const clone = createClone();
  let cloneHealthy = false;
  if (clone.ok) {
    cloneHealthy = await waitHealthy(clone.name);
    if (!cloneHealthy) {
      dockerTry(['rm', '-f', clone.name]);
      clone.ok = false;
      clone.note = '克隆体没健康起来';
    }
  }
  if (!clone.ok) {
    rows.push({ label: '真机（克隆体）', s: null, f: null, note: clone.note });
    allOk = false;
    console.log('  ' + pad('真机（克隆体）', 26) + '  —— ' + clone.note + ' ——');
  } else {
    // ⭐⭐ 克隆体里跑**当前源码里**的验收脚本（2026-11-22 加）。
    //   为什么：装在真机上的旧镜像自带旧版验收脚本，那版有两条假失败 ——
    //   页面内嵌 CSS 注释里有一句中文「…点一下就记一次到店」，跟按钮标签一模一样，
    //   断言用整串 includes 就误判成「按钮还在」。真机语言是 zh-CN ⇒ 每次必假红。
    //   克隆体本来就是「拿当前验收标准去验装在真机上的那一版」⇒ 把脚本带进去。
    //   （实测：旧镜像的 smoke.js 与当前源码只差这两处修正，没有别的断言差异。）
    syncScripts(clone.name);
    const s = runScript(clone.name, '/app/scripts/smoke.js');
    const f = runScript(clone.name, '/app/scripts/fav-smoke.js');
    if (!s.ok || !f.ok) allOk = false;
    rows.push({ label: '真机（克隆体）', s, f });
    const mark = (s.ok && f.ok) ? 'OK' : 'FAIL';
    console.log(
      '  ' + pad('真机（克隆体）', 26) +
      '  ' + (s.pass + '/' + s.fail).padEnd(12) +
      '  ' + (f.pass + '/' + f.fail).padEnd(12) +
      '  ' + mark
    );
    // 克隆体用完就删 —— 它那份数据（测试顾客）不留在这台机器上。
    dockerTry(['rm', '-f', clone.name]);
  }

  // ── 其余实例 ────────────────────────────────────────────────
  for (const [container, label] of TARGETS) {
    if (!running(container)) {
      rows.push({ label, s: null, f: null, note: '容器没在跑' });
      allOk = false;
      console.log('  ' + pad(label, 26) + '  —— 容器没在跑 ——');
      continue;
    }
    // ⭐⭐ 用当前源码的验收脚本（见 syncScripts 的注释：否则复跑会假红）。
    syncScripts(container);
    const s = runScript(container, '/app/scripts/smoke.js');
    const f = runScript(container, '/app/scripts/fav-smoke.js');
    if (!s.ok || !f.ok) allOk = false;
    rows.push({ label, s, f });
    const mark = (s.ok && f.ok) ? 'OK' : 'FAIL';
    console.log(
      '  ' + pad(label, 26) +
      '  ' + (s.pass + '/' + s.fail).padEnd(12) +
      '  ' + (f.pass + '/' + f.fail).padEnd(12) +
      '  ' + mark
    );
  }

  // ── 回头核真机：一个字节都不能变 ────────────────────────────
  const realAfter = await realMachineState();
  let realUntouched = true;
  let realNote = '';
  if (!realBefore.ok) {
    realNote = '（验收前连不上真机，跳过核对）';
  } else if (!realAfter.ok) {
    realUntouched = false;
    realNote = '验收后连不上真机了';
  } else if (realBefore.customers !== realAfter.customers || realBefore.visits !== realAfter.visits) {
    realUntouched = false;
    realNote = '真机的顾客数变了：' + realBefore.customers + '/' + realBefore.visits +
      ' → ' + realAfter.customers + '/' + realAfter.visits;
  } else {
    realNote = '顾客 ' + realAfter.customers + ' 人、到店 ' + realAfter.visits + ' 次（验收前后一样）';
  }
  if (!realUntouched) allOk = false;

  console.log('');
  console.log('------------------------------------------------------');

  const bad = rows.filter(r => !r.s || !r.s.ok || !r.f || !r.f.ok);
  if (bad.length === 0) {
    console.log('结论：全部通过。' + rows.length + ' 个实例，冒烟测试和常点专项都是 0 FAIL。');
    console.log('');
    console.log('真机：' + realNote);
    console.log('');
    console.log('可以发版。');
  } else {
    console.log('结论：有 ' + bad.length + ' 个实例没过。下面是失败项：');
    console.log('');
    for (const r of bad) {
      console.log('  ▸ ' + r.label);
      if (r.note) { console.log('      ' + r.note); continue; }
      if (r.s && !r.s.ok) { console.log('      冒烟测试：'); r.s.fails.forEach(x => console.log('        - ' + x)); }
      if (r.f && !r.f.ok) { console.log('      常点专项：'); r.f.fails.forEach(x => console.log('        - ' + x)); }
    }
    console.log('');
    console.log('真机：' + realNote);
  }
  console.log('');
  console.log('（冒烟测试 = 全功能逐条断言；常点专项 = 「常点」这个机制的专项测试）');
  console.log('（真机那一格跑的是克隆体：同镜像、同环境变量、空数据目录 —— 真机数据全程没被碰）');
  console.log('');
  process.exit(allOk ? 0 : 1);
})();
