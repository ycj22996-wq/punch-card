'use strict';
// 清空真机上的测试数据 —— 作者不用懂技术，只要看最后那句结论。
//
// 用法：
//   node clean-real-store.js
//
// 顺序不能反：**先备份 → 再清空 → 再验一遍**。
// 清空是不可逆的，所以备份那一步不成功就直接停手，不往下走。
//
// 它动的是「Pi Desktop 装的那台真机」：
//   容器  pi-app-csh99cmbs-punchcard-punchcard-1
//   端口  127.0.0.1:18080
//   数据  docker 卷 pi-app-csh99cmbs-punchcard_punchcard-data → 容器内 /data
//
// 清完是什么状态：
//   · 顾客 0、到店 0、召回 0、店员会话 0
//   · 店名 / PIN / 欢迎词 / 小店介绍 全部复位
//   · 备份目录清空
//   · 首页会跳到 /setup —— 店主第一次打开，自己填店名和自己设的 PIN
//   ⭐ app 不用重启，下一个请求就是空店。

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const CONTAINER = process.env.PUNCHCARD_REAL_CONTAINER || 'pi-app-csh99cmbs-punchcard-punchcard-1';
const HOST = process.env.PUNCHCARD_REAL_HOST || 'http://127.0.0.1:18080';
const BACKUP_ROOT = path.resolve(__dirname, '..', '..', '_真机数据备份');
const CLEANUP_SRC = path.join(__dirname, 'cleanup-store.js');

function docker(args, timeout = 180000) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024 });
}

function dockerTry(args, timeout = 180000) {
  try {
    return { ok: true, out: docker(args, timeout) };
  } catch (e) {
    return { ok: false, out: String((e.stdout || '') + (e.stderr || '')) };
  }
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

async function get(url, opts) {
  const res = await fetch(url, { redirect: 'manual', ...opts });
  const text = await res.text();
  return { status: res.status, text, location: res.headers.get('location') };
}

function line(s) { console.log(s); }

(async () => {
  line('');
  line('======================================================');
  line('  清空真机上的测试数据');
  line('======================================================');
  line('');

  // ── 0. 先看这台机器在不在 ─────────────────────────────────────
  const exists = dockerTry(['inspect', CONTAINER]);
  if (!exists.ok) {
    line('真机容器没找到：' + CONTAINER);
    line('结论：没动任何东西（找不到要清的那台机器）。');
    process.exit(1);
  }
  const running = dockerTry(['ps', '--format', '{{.Names}}']).out.split(/\r?\n/).map((s) => s.trim()).includes(CONTAINER);
  if (!running) {
    line('真机容器现在没在跑（Pi Desktop 可能没开）。');
    line('结论：没动任何东西。');
    process.exit(1);
  }
  line('目标：' + CONTAINER + '（Pi 装的那台真机）');

  const beforeHealth = await get(HOST + '/healthz').then((r) => JSON.parse(r.text)).catch(() => null);
  if (beforeHealth) {
    line('现在这台机器里：顾客 ' + beforeHealth.customers + ' 人、到店 ' + beforeHealth.visits + ' 次' +
      (beforeHealth.setup ? '、已经设过 PIN' : '、还没设过 PIN'));
  } else {
    line('⚠️ 连不上 ' + HOST + '（可能端口或容器状态不对）。');
  }
  line('');

  // ── 1. 备份（不可逆操作之前的那一步）─────────────────────────────
  line('第 1 步：备份');
  const ts = stamp();
  const tarName = 'punchcard-data-' + ts + '.tgz';
  const tarPath = path.join(BACKUP_ROOT, tarName);

  // 先把 WAL 收进主库文件，备份出来的那份才是完整的一条库。
  const ck = dockerTry(['exec', CONTAINER, 'node', '-e',
    "const{DatabaseSync}=require('node:sqlite');" +
    "const db=new DatabaseSync((process.env.PUNCHCARD_DATA_DIR||'/data')+'/punchcard.db');" +
    "db.exec('PRAGMA busy_timeout=5000');db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close();console.log('CKPT_OK')"
  ]);
  if (!ck.ok || !/CKPT_OK/.test(ck.out)) {
    line('  （WAL 收拢没成功，备份照做，多半也没问题）');
  }

  fs.mkdirSync(BACKUP_ROOT, { recursive: true });
  const tarIn = dockerTry(['exec', CONTAINER, 'sh', '-c', 'cd /data && tar czf /tmp/' + tarName + ' .']);
  let backupOk = false;
  if (tarIn.ok) {
    const cp = dockerTry(['cp', CONTAINER + ':/tmp/' + tarName, tarPath]);
    if (cp.ok && fs.existsSync(tarPath) && fs.statSync(tarPath).size > 512) {
      // 验这个包确实是能解开的、里面确实有数据库文件 —— 不然它当不了后路。
      const list = dockerTry(['exec', CONTAINER, 'tar', '-tzf', '/tmp/' + tarName]);
      if (list.ok && /punchcard\.db/.test(list.out)) {
        backupOk = true;
      } else {
        line('  （备份包内容对不上，当作没备份成功）');
      }
    }
  }
  if (!backupOk) {
    line('  备份没成功 —— 按规矩停手，什么都不清。');
    line('结论：没动任何东西。');
    process.exit(1);
  }
  const backupSize = fs.statSync(tarPath).size;
  line('  备份好了：' + tarPath + '（' + Math.round(backupSize / 1024) + ' KB）');

  // 把容器里那份临时包删掉 —— 里面是测试数据，不能留在机器上。
  dockerTry(['exec', CONTAINER, 'node', '-e',
    "require('node:fs').rmSync('/tmp/" + tarName + "',{force:true})"]);
  line('');

  // ── 2. 清空 ───────────────────────────────────────────────────
  line('第 2 步：清空');
  const cpIn = dockerTry(['cp', CLEANUP_SRC, CONTAINER + ':/tmp/cleanup-store.js']);
  if (!cpIn.ok) {
    line('  清理脚本送不进去 —— 停手。');
    line('结论：只备份了，没清。');
    process.exit(1);
  }
  const cleanRun = dockerTry(['exec', CONTAINER, 'node', '/tmp/cleanup-store.js']);
  dockerTry(['exec', CONTAINER, 'node', '-e', "require('node:fs').rmSync('/tmp/cleanup-store.js',{force:true})"]);
  const lineM = /CLEANUP_RESULT (\{.*\})/.exec(cleanRun.out || '');
  if (!lineM) {
    line('  清理脚本没跑成功 —— 停手。');
    line('  容器里的输出：');
    (cleanRun.out || '').split(/\r?\n/).slice(-8).forEach((l) => line('    ' + l));
    line('结论：只备份了，没清。备份在 ' + tarPath);
    process.exit(1);
  }
  const res = JSON.parse(lineM[1]);
  line('  清前：顾客 ' + res.before.customers + '、到店 ' + res.before.visits + '、召回 ' + res.before.recalls + '、会话 ' + res.before.sessions);
  line('  清后：顾客 ' + res.after.customers + '、到店 ' + res.after.visits + '、召回 ' + res.after.recalls + '、会话 ' + res.after.sessions);
  line('  备份目录里删掉旧备份 ' + res.backupsRemoved + ' 个');
  line('');

  // ── 3. 验一遍 ─────────────────────────────────────────────────
  line('第 3 步：验一遍');
  const afterHealth = await get(HOST + '/healthz').then((r) => JSON.parse(r.text)).catch(() => null);
  const home = await get(HOST + '/');
  const join = await get(HOST + '/join');
  const ls = dockerTry(['exec', CONTAINER, 'ls', '-la', '/data']);
  const lsBackup = dockerTry(['exec', CONTAINER, 'ls', '-la', '/data/backups']);
  // 数备份目录里还剩几个文件（只数普通文件行，`.` 和 `..` 不算）。
  const backupFilesLeft = (lsBackup.out || '').split(/\r?\n/).filter((l) => /^-/.test(l.trim())).length;

  const checks = [
    ['顾客表清空', afterHealth && afterHealth.customers === 0],
    ['到店表清空', afterHealth && afterHealth.visits === 0],
    ['店员会话清空', res.after.sessions === 0],
    ['回到「还没设 PIN」的状态', afterHealth && afterHealth.setup === false],
    ['首页会跳到设置页', home.status === 302 && /\/setup/.test(home.location || '')],
    ['顾客页还能打开', join.status === 200],
    ['备份目录清空', backupFilesLeft === 0],
  ];
  let allOk = true;
  for (const [name, ok] of checks) {
    if (!ok) allOk = false;
    line('  ' + (ok ? 'OK   ' : '不对 ') + name);
  }
  line('');
  line('  /data 现在长这样：');
  (ls.out || '').split(/\r?\n/).filter(Boolean).forEach((l) => line('    ' + l.trim()));

  line('');
  line('------------------------------------------------------');
  if (allOk) {
    line('结论：真机已经清空了，是一台刚装好、店主还没设置的样子。');
    line('');
    line('你接下来做一件事就行：');
    line('  在 Pi 桌面里打开这个 app，它会先让你填店名和 PIN。');
    line('  填你自己的店名、自己想用的 PIN —— 这两个以后就是你的了，别人看不到。');
    line('');
    line('（备份在 ' + tarPath + '，万一要回退找我。）');
  } else {
    line('结论：清空过程里有几项没对上，数据可能不是完全干净。');
    line('备份在 ' + tarPath + '，可以回退。');
  }
  line('');
  process.exit(allOk ? 0 : 1);
})();
