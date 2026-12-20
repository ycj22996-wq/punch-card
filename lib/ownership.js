'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// 把数据目录的属主改成宿主用户，再把进程降权到那个用户。
//
// 为什么要有这个：
//   Pi Desktop 装 app 的时候会探测店主机器上的 uid / gid
//   （config_options.yml 里 fixed_values 的 detect: uid / detect: gid），
//   官方 Hermes 用的就是这一套（HERMES_UID / HERMES_GID）。
//   我们之前只在 compose 注释里写着这件事，代码里没做 ——
//   容器以 root 跑，客名单的文件属主是 root，
//   店主在 Linux 节点上拷不走自己的数据。
//
// ⛔ fail-safe 是硬要求：任何一步失败都只告警、不崩。
//    最坏情况 = 跟改之前一样（root 运行），而不是变成不可用。
//
// ⭐ 2026-10-30 实机踩出来的两个坑，改法就在下面：
//    1) **fs.chownSync(dir, uid, gid, { recursive: true }) 名不副实** ——
//       它只改目录本身，子文件一个都不改（等 2 秒再看还是没改，
//       不是异步没做完）。所以这里自己遍历。
//    2) **降权之前必须实测** —— chown 成功不等于那个 uid 真能写。
//       降权之后写不动，SQLite 会直接报 "attempt to write a readonly database"，
//       app 起不来。既然降权之后升不回来（setuid 会把 saved-uid 一起改掉，
//       能力位也会被清空），只能让一个一次性子进程先去替我们试。

function log(msg) {
  process.stdout.write(`[ownership] ${msg}\n`);
}

function targets(config) {
  const dirs = [config.dataDir];
  if (config.backupEnabled) dirs.push(config.backupDir);
  // 去重：backupDir 常常就落在 dataDir 里面。
  return [...new Set(dirs)];
}

// 探针：把 uid/gid 真的切过去，试写一次，然后回报行不行。
//
// 为什么要开子进程：父进程一旦降权就升不回来
//（setuid 会把 saved-uid 一起改掉，能力位也会被清空），
// 所以只能让一个一次性子进程去替我们试，父进程拿到结果再决定要不要降。
//
// ⭐ 探针要试两件事，缺一不可：
//   1) 目录里能不能新建文件 —— 测的是目录权限
//   2) **已经存在的数据文件能不能以写方式打开** —— 测的是文件权限
//   只测第 1 条会漏掉真实故障：2026-10-30 实机就踩到过 ——
//   Node 那个名不副实的递归 chown 只改了目录、没改 punchcard.db，
//   于是"新建探针文件"成功 → 以为可以降权 → 降权之后 SQLite 打开
//   punchcard.db 被拒 → attempt to write a readonly database，容器起不来。
function canWriteAs(uid, gid, dir) {
  const probe = path.join(dir, `.ownership-probe-${process.pid}`);
  // 已存在的普通文件（数据文件本身）——这些才是降权后要读写的东西。
  let files = [];
  try {
    files = fs.readdirSync(dir)
      .map((n) => path.join(dir, n))
      .filter((p) => {
        try { return fs.statSync(p).isFile(); } catch (e) { return false; }
      });
  } catch (e) { files = []; }

  const script = [
    "const fs=require('node:fs');",
    `const p=${JSON.stringify(probe)};`,
    `const files=${JSON.stringify(files)};`,
    'try{',
    `if(typeof process.setgroups==='function'){try{process.setgroups([${gid}]);}catch(e){}}`,
    `process.setgid(${gid});`,
    `process.setuid(${uid});`,
    'for(const f of files){const fd=fs.openSync(f,"r+");fs.closeSync(fd);}',
    "fs.writeFileSync(p,'x');",
    'fs.unlinkSync(p);',
    'process.exit(0);',
    '}catch(e){try{fs.unlinkSync(p);}catch(e2){}process.stderr.write("PROBE_ERR "+(e&&e.message));process.exit(1);}',
  ].join('');

  const r = spawnSync(process.execPath, ['-e', script], {
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 20000,
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    const why = (r.stderr || '').trim() ||
      (r.error ? `spawn 出错：${r.error.message}` : `status=${r.status} signal=${r.signal}`);
    log(`探针没通过（${dir}）：${why}`);
    return false;
  }
  return true;
}

// 自己遍历改属主。
//
// ⛔ 为什么不用 fs.chownSync(dir, uid, gid, { recursive: true })：
//    实测（Node v22，容器内）它**只改目录本身，子文件一个都不改** ——
//    chown 完立刻看是 0:0，等 2 秒再看还是 0:0，不是异步没做完的问题。
//    也就是说这个选项名不副实，官方 Hermes 的做法直接抄过来会踩同一个坑。
//    这里自己走一遍，每一层都显式 chown，改了什么一目了然。
//    符号链接不动（chown 到链接本身，不改它指向的东西）。
function chownTree(dir, uid, gid) {
  fs.chownSync(dir, uid, gid);
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return; // 目录读不了（权限/不存在）—— 上层已经 chown 过了
  }
  for (const e of entries) {
    const child = path.join(dir, e.name);
    if (e.isDirectory()) {
      try { chownTree(child, uid, gid); } catch (err) { /* 改不动的跳过 */ }
    } else if (e.isFile()) {
      try { fs.chownSync(child, uid, gid); } catch (err) { /* 改不动的跳过 */ }
    }
  }
}

function apply(config) {
  const uid = Number(config.uid);
  const gid = Number(config.gid);

  if (!Number.isInteger(uid) || !Number.isInteger(gid) || uid < 0 || gid < 0) {
    log(`uid/gid 不合法（uid=${config.uid} gid=${config.gid}）—— 保持现状`);
    return { applied: false, reason: 'bad-ids' };
  }
  // Windows 上没有 uid 这回事（process.getuid 不存在）。
  if (typeof process.getuid !== 'function') {
    log('这个平台没有 uid 概念 —— 保持现状');
    return { applied: false, reason: 'no-uid' };
  }
  // 不是 root 就没权限改属主。这不是错误 —— 开发机上就这么跑。
  if (process.getuid() !== 0) {
    log(`当前不是 root（uid=${process.getuid()}），没有权限改属主 —— 保持现状`);
    return { applied: false, reason: 'not-root' };
  }

  const dirs = targets(config);
  for (const d of dirs) {
    try {
      fs.mkdirSync(d, { recursive: true });
    } catch (e) {
      log(`建目录失败 ${d}: ${e.message}`);
    }
  }

  for (const d of dirs) {
    try {
      chownTree(d, uid, gid);
    } catch (e) {
      log(`改属主失败 ${d}: ${e.message} —— 保持 root 运行，不降权`);
      return { applied: false, reason: 'chown-failed' };
    }
  }

  // ⭐ 实测：目标 uid 到底能不能写？
  for (const d of dirs) {
    if (!canWriteAs(uid, gid, d)) {
      // 实测都写不进去 —— 属主改回去，进程留在 root，跟改之前一模一样。
      for (const dir2 of dirs) {
        try { chownTree(dir2, 0, 0); } catch (e) { /* 改不回去就算了，root 照样能读写 */ }
      }
      log(`${d} 上 uid=${uid} 写不进去 —— 属主已改回，保持 root 运行，不降权`);
      return { applied: false, reason: 'not-writable-as-uid' };
    }
  }
  log(`探针通过：uid=${uid} gid=${gid} 确实能读写数据目录`);

  // 降权。顺序不能反：setgid 必须在 setuid 之前。
  // 降权之后新建的 punchcard.db-wal / -shm 才是店主的属主，而不是 root 的。
  try {
    if (typeof process.setgroups === 'function') {
      try {
        process.setgroups([gid]);
      } catch (e) {
        log(`setgroups 失败（可忽略）：${e.message}`);
      }
    }
    process.setgid(gid);
    process.setuid(uid);
    log(`已降权：uid=${uid} gid=${gid}`);
    return { applied: true, dropped: true, uid, gid };
  } catch (e) {
    log(`降权失败：${e.message} —— 属主已改，进程仍是 root`);
    return { applied: true, dropped: false, uid, gid };
  }
}

module.exports = { apply };
