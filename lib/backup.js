'use strict';

// 自动备份。
//
// 用 SQLite 自带的 VACUUM INTO 生成一份一致的快照 —— 它会把 WAL 里还没合并的
// 事务一起收进去，所以备份出来的那份是完整可读的。
//
// ⛔ 只写本地文件，不上传、不联网。备份目标可插拔（PUNCHCARD_BACKUP_DIR），
//    指向哪儿都行；⛔ 不做云端热备份 —— 那是另一条线上的东西。
// ⛔ 备份和主库在同一个数据卷里：它防的是「误操作写坏」和「误删单条记录」，
//    不是「硬盘坏了」。要防硬盘坏，得由店主自己把文件拷走。

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const deleted = require('./deleted');

const PREFIX = 'punchcard-';

// 恢复只碰业务数据。
// ⛔ 不还原 settings（pin_hash / store_name / recall_days / setup_at 都保持现状）
//    —— 「恢复数据，不恢复权限」：一份旧备份不该把店主的 PIN 换回去。
// ⛔ 不动 sessions —— 店员正在用的会话不能被一次恢复踢掉，
//    也不该把历史会话带回来。
// ⭐⭐ customer_contacts 也在里面（v6 新增）：联系方式**就是数据**。
//   漏了它 ⇒ 还原一次，顾客的联系方式全没了（而顾客行还在，看起来还挺正常）。
//   ⛔ 顺序：contacts 放在最后 —— 它外键指向 customers，得等顾客行先还原回去。
// ⭐⭐ D1：perk_claims 放在 customers 之后（外键指向 customers，带 ON DELETE CASCADE）。
//   · 新备份（含这张表）⇒ 福利记录完整回来；墓碑顾客的福利记录随顾客一起跳过。
//   · 旧备份（没有这张表）⇒ 源表列数为 0 ⇒ rows=[] ⇒ 不插入、不报错，恢复 0 条；
//     DELETE 仍会执行（这是「回到那个时间点」的正确语义）⇒ 恢复结果页必须明确提示店主。
const RESTORE_TABLES = ['customers', 'perk_claims', 'visits', 'recalls', 'customer_contacts'];

function stamp(now = new Date()) {
  return now.toISOString().replace(/[:.]/g, '-');
}

function listBackups(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.startsWith(PREFIX) || !name.endsWith('.db')) continue;
    const p = path.join(dir, name);
    try {
      const st = fs.statSync(p);
      out.push({ name, path: p, size: st.size, mtime: st.mtimeMs });
    } catch { /* 文件刚好被删了，跳过 */ }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

/** 只保留最近 keep 份，返回被删掉的文件名。 */
function prune(dir, keep) {
  if (!keep || keep < 1) return [];
  const all = listBackups(dir);
  const dropped = all.slice(keep);
  for (const f of dropped) {
    try { fs.unlinkSync(f.path); } catch { /* 删不掉就算了 */ }
  }
  return dropped.map((f) => f.name);
}

/**
 * 做一次备份。目标文件名带时间戳，撞了就加序号。
 * 返回 { path, name, size }。
 */
function runBackup(db, dir, keep = 7) {
  fs.mkdirSync(dir, { recursive: true });
  const base = stamp();
  let dest = path.join(dir, `${PREFIX}${base}.db`);
  let n = 1;
  while (fs.existsSync(dest)) {
    dest = path.join(dir, `${PREFIX}${base}-${n}.db`);
    n += 1;
    if (n > 100) throw new Error('备份文件名冲突');
  }
  db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  prune(dir, keep);
  const st = fs.statSync(dest);
  return { path: dest, name: path.basename(dest), size: st.size };
}

/** 导出一份快照到指定路径（用于「把整个库拿走」）。 */
function exportSnapshot(db, dest) {
  db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  return dest;
}

function lastBackup(dir) {
  const all = listBackups(dir);
  return all.length ? all[0] : null;
}

/**
 * 从一份备份把业务数据整体还原回来。
 *
 * 语义是「回到那个时间点」：备份里有的写回去，备份里没有的删掉。
 * ⛔ 不是合并 —— 合并会留下「恢复了一半」的中间状态，店主分不清。
 *
 * 全程一个事务：中途出错整体回滚，绝不留下半还原的库。
 * ⛔ 只写本地文件，不联网。⛔ 不碰 settings 和 sessions。
 *
 * 返回 { customers, visits, recalls } —— 各表还原进去的行数。
 */
function restoreFromBackup(db, dir, name) {
  const safe = String(name || '');
  if (!/^punchcard-[A-Za-z0-9._-]+\.db$/.test(safe)) {
    throw new Error('备份文件名不合法');
  }
  const src = path.join(dir, safe);
  if (!fs.existsSync(src)) throw new Error('备份文件不存在');

  let backup;
  try {
    backup = new DatabaseSync(src, { readOnly: true });
  } catch {
    backup = new DatabaseSync(src);
  }

  try {
    const probe = backup.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='customers'"
    ).get();
    if (!probe) throw new Error('这个文件不是 会员册的备份');

    const counts = {};
    // ⭐⭐ D1：记下「备份里根本没有这张表」—— 恢复结果页靠它提示店主
    //   「该备份不含福利历史」（旧备份没有 perk_claims 表时，恢复 0 条不是"本来就没有"，是"这份备份里没有"）。
    const missingTables = [];

    // ⭐⭐ v0.16.1：顾客自己要求删掉的人，**不跟着备份回来**。
    //
    //   恢复的语义是「回到那个时间点」：备份里有的写回去。
    //   · 店员删的人回来是**好事**（删错了还能还回去）。
    //   · 但顾客自己按过「请把我的记录删掉」—— 那是**对人的承诺**。
    //     把他带回来 = app 自己把答应删掉的东西又塞回名单。
    //   ⇒ 靠墓碑（settings 里的 deleted_by_request）认人。
    //   ⛔ 墓碑存在 settings 里，而恢复**不碰 settings** ⇒ 不会被一次恢复抹掉。
    const tombs = new Set(deleted.list(db));
    const skipIds = new Set();

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const table of RESTORE_TABLES) {
        const srcCols = backup.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
        const liveCols = db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
        const use = liveCols.filter((c) => srcCols.includes(c));
        let rows = srcCols.length ? backup.prepare(`SELECT * FROM ${table}`).all() : [];
        if (!srcCols.length) missingTables.push(table);

        // ⭐ 墓碑里的人跳过 —— 连他的到店 / 召回 / 联系方式一起跳过。
        //   （子表的外键指向 customers；顾客行不写回去，子表还写 ⇒ 外键报错 ⇒ 整个恢复回滚。）
        if (table === 'customers') {
          const keep = [];
          for (const row of rows) {
            const tok = String(row.member_token || '');
            if (tok && tombs.has(tok)) {
              if (row.id !== null && row.id !== undefined) skipIds.add(Number(row.id));
              continue;
            }
            keep.push(row);
          }
          rows = keep;
        } else if (skipIds.size > 0) {
          rows = rows.filter((row) => !skipIds.has(Number(row.customer_id)));
        }

        db.exec(`DELETE FROM ${table}`);
        if (use.length && rows.length) {
          const ph = use.map(() => '?').join(', ');
          const stmt = db.prepare(`INSERT INTO ${table} (${use.join(', ')}) VALUES (${ph})`);
          for (const row of rows) {
            stmt.run(...use.map((c) => (row[c] === undefined ? null : row[c])));
          }
        }
        counts[table] = rows.length;
      }
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* 回滚失败就算了，但不能往上抛错盖掉原错误 */ }
      throw e;
    }
    return Object.assign({}, counts, { missingTables });
  } finally {
    try { backup.close(); } catch { /* 关不掉就算了 */ }
  }
}

/**
 * 起定时器：启动时先补一次（距上次不到间隔就不补），之后按间隔跑。
 * 定时器 unref —— 它不该拖住进程退出。
 */
function start(db, config) {
  if (!config.backupEnabled) return null;
  const intervalMs = Math.max(1, config.backupIntervalHours) * 3600 * 1000;

  const tick = () => {
    try {
      const last = lastBackup(config.backupDir);
      const age = last ? Date.now() - last.mtime : Infinity;
      if (age >= intervalMs) {
        const r = runBackup(db, config.backupDir, config.backupKeep);
        process.stdout.write(`[punchcard] 备份完成: ${r.name} (${r.size} 字节)\n`);
      }
    } catch (e) {
      process.stderr.write(`[punchcard] 备份失败: ${e && e.message}\n`);
    }
  };

  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return timer;
}

module.exports = { listBackups, prune, runBackup, exportSnapshot, lastBackup, restoreFromBackup, start, RESTORE_TABLES };
