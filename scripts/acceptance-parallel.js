'use strict';
// ⭐ 七实例验收的**可复跑**版本（2026-11-22 加）。
//
//   跟 app/scripts/acceptance.js 一样的事（七个实例各跑 smoke.js ＋ fav-smoke.js，
//   再回头核一次真机的顾客数），差别只有两点：
//   ① 每个实例都先 `docker cp` **当前源码**的验收脚本进去再跑
//      （⛔ 只换脚本，不换容器里的 app 代码 —— 验的仍是那个镜像的 app）；
//   ② 跑完把七行的表一起打出来，方便对照。
//
// ⚠️ 其实**不是并行的**（execFileSync 是同步的）—— 只是名字这么叫。
//    想真并行得改成 execFile 异步版；没必要，先跑通要紧。
const { execFileSync } = require('child_process');
const path = require('path');

const HERE = __dirname;
const REAL_CONTAINER = 'pi-app-csh99cmbs-punchcard-punchcard-1';
const CLONE_NAME = 'punchcard-parallel-clone';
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
    return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 600000 });
  } catch (e) {
    return (e.stdout || '') + (e.stderr || '');
  }
}

function runScript(container, script) {
  const out = docker(['exec', container, 'node', script]);
  const lines = out.split(/\r?\n/);
  const sum = lines.filter((l) => /PASS \/ /.test(l)).pop() || '';
  const m = sum.match(/(\d+) PASS \/ (\d+) FAIL/);
  const fails = lines
    .filter((l) => /^\s+- /.test(l) || /^\s*FAIL\s+/.test(l))
    .map((l) => l.trim().replace(/^-\s*/, '').replace(/^FAIL\s+/, ''));
  if (!m) return { ok: false, pass: 0, fail: -1, fails: [out.split(/\r?\n/).slice(-8).join(' | ')] };
  return { ok: m[2] === '0', pass: Number(m[1]), fail: Number(m[2]), fails };
}

function syncScripts(container) {
  for (const s of ['smoke.js', 'fav-smoke.js']) {
    docker(['cp', path.join(HERE, s), container + ':/app/scripts/' + s]);
  }
}

function running(name) {
  return docker(['ps', '--format', '{{.Names}}']).split(/\r?\n/).map((s) => s.trim()).includes(name);
}

function createClone() {
  docker(['rm', '-f', CLONE_NAME]);
  const image = docker(['inspect', '--format', '{{.Config.Image}}', REAL_CONTAINER]).trim();
  const envRaw = docker(['inspect', '--format', '{{json .Config.Env}}', REAL_CONTAINER]).trim();
  let env = [];
  try { env = JSON.parse(envRaw); } catch (e) { return null; }
  const args = ['create', '--name', CLONE_NAME];
  for (const e of env) args.push('--env', e);
  args.push(image);
  docker(args);
  docker(['start', CLONE_NAME]);
  return CLONE_NAME;
}

function one(container, label) {
  if (!running(container)) return { label, s: { ok: false, pass: 0, fail: -1, fails: ['容器没在跑'] }, f: { ok: false, pass: 0, fail: -1, fails: [] } };
  syncScripts(container);
  return { label, s: runScript(container, '/app/scripts/smoke.js'), f: runScript(container, '/app/scripts/fav-smoke.js') };
}

(async () => {
  const before = JSON.parse(docker(['exec', REAL_CONTAINER, 'node', '-e',
    "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('/data/punchcard.db');console.log(JSON.stringify({c:d.prepare('SELECT COUNT(*) n FROM customers').get().n,v:d.prepare('SELECT COUNT(*) n FROM visits').get().n}));"]).trim() || '{}');

  const clone = createClone();
  const jobs = TARGETS.map(([c, l]) => () => one(c, l));
  if (clone) jobs.unshift(() => one(clone, '真机（克隆体）'));

  const results = await Promise.all(jobs.map((fn) => {
    try { return fn(); } catch (e) { return { label: '?', s: { ok: false, pass: 0, fail: -1, fails: [String(e && e.message)] }, f: { ok: false, pass: 0, fail: -1, fails: [] } }; }
  }));

  if (clone) docker(['rm', '-f', CLONE_NAME]);

  console.log('');
  console.log('  实例                       冒烟测试      常点专项');
  console.log('  ------------------------------------------------------');
  let allOk = true;
  for (const r of results) {
    const ok = r.s.ok && r.f.ok;
    if (!ok) allOk = false;
    console.log('  ' + r.label.padEnd(26) + '  ' + (r.s.pass + '/' + r.s.fail).padEnd(12)
      + '  ' + (r.f.pass + '/' + r.f.fail).padEnd(12) + '  ' + (ok ? 'OK' : 'FAIL'));
    if (!ok) {
      (r.s.fails || []).forEach((x) => console.log('        冒烟 - ' + x));
      (r.f.fails || []).forEach((x) => console.log('        常点 - ' + x));
    }
  }
  const after = JSON.parse(docker(['exec', REAL_CONTAINER, 'node', '-e',
    "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('/data/punchcard.db');console.log(JSON.stringify({c:d.prepare('SELECT COUNT(*) n FROM customers').get().n,v:d.prepare('SELECT COUNT(*) n FROM visits').get().n}));"]).trim() || '{}');
  console.log('');
  console.log('真机：验收前 ' + JSON.stringify(before) + ' → 验收后 ' + JSON.stringify(after)
    + (before.c === after.c && before.v === after.v ? '（一样，没被碰）' : '（⚠️ 变了！）'));
  console.log('');
  console.log(allOk ? '结论：全部通过。' : '结论：有失败项。');
  process.exit(allOk ? 0 : 1);
})();
