'use strict';
// 清空一家店的数据 —— 把库复位成「刚装好、店主还没 setup」的样子。
//
// 用法（在这个脚本所在的容器里跑）：
//   docker cp cleanup-store.js <容器>:/tmp/cleanup-store.js
//   docker exec <容器> node /tmp/cleanup-store.js
//
// 做什么：
//   1) 顾客 / 到店 / 召回 / 会话 —— 全删
//   2) 店主自己填过的设置（店名、PIN 哈希、欢迎词、小店介绍、召回阈值、界面语言）—— 全复位
//   3) 备份目录里的旧备份 —— 全删（那些备份里装的也是测试数据）
//   4) schema_version —— 留着。那是程序自己的版本号，不是店里的东西。
//
// 不动数据库文件本身（不删库、不重建），所以正在跑的 app 不用重启，
// 下一个请求就能看到空店。
//
// 跑完会在最后一行打印：CLEANUP_RESULT {json} —— 宿主脚本读这一行拿结果。

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dataDir = process.env.PUNCHCARD_DATA_DIR || '/data';
const backupDir = process.env.PUNCHCARD_BACKUP_DIR || path.join(dataDir, 'backups');
const dbPath = path.join(dataDir, 'punchcard.db');

// 要复位的设置项。schema_version 不在里面 —— 它不是店里的东西。
const RESET_KEYS = [
  'store_name',
  'pin_hash',
  'setup_at',
  'welcome_message',
  'shop_intro',
  'recall_days',
  'locale',
];

function counts(db) {
  const one = (t) => {
    try {
      return Number(db.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n);
    } catch (e) {
      return -1;
    }
  };
  return {
    customers: one('customers'),
    visits: one('visits'),
    recalls: one('recalls'),
    sessions: one('sessions'),
  };
}

function settingsSnapshot(db) {
  try {
    return db.prepare('SELECT key FROM settings ORDER BY key').all().map((r) => r.key);
  } catch (e) {
    return [];
  }
}

let db;
try {
  db = new DatabaseSync(dbPath);
} catch (e) {
  console.error('CLEANUP_ERROR 打开数据库失败：' + (e && e.message));
  process.exit(1);
}

db.exec('PRAGMA busy_timeout = 5000');
// 外键打开：删顾客时，到店和召回跟着一起走。
// （visits/recalls 都指向 customers，ON DELETE CASCADE）
db.exec('PRAGMA foreign_keys = ON');

const before = counts(db);
const settingsBefore = settingsSnapshot(db);

db.exec('BEGIN IMMEDIATE');
try {
  db.prepare('DELETE FROM recalls').run();
  db.prepare('DELETE FROM visits').run();
  db.prepare('DELETE FROM customers').run();
  db.prepare('DELETE FROM sessions').run();
  for (const k of RESET_KEYS) {
    db.prepare('DELETE FROM settings WHERE key = ?').run(k);
  }
  db.exec('COMMIT');
} catch (e) {
  try { db.exec('ROLLBACK'); } catch (e2) { /* 回滚不了就算了，下面会报 */ }
  console.error('CLEANUP_ERROR 清空失败，已回滚：' + (e && e.message));
  process.exit(1);
}

// 收一收体积（删掉的行还占着文件里的页）。
// 失败不算错 —— 数据已经清干净了，这只是让文件小一点。
let vacuumed = false;
try {
  db.exec('VACUUM');
  vacuumed = true;
} catch (e) {
  console.log('（体积没收拢，不影响数据已清空）');
}

// 备份目录里的旧备份 —— 里面装的也是测试数据，一并清掉。
let backupsRemoved = 0;
try {
  for (const name of fs.readdirSync(backupDir)) {
    const p = path.join(backupDir, name);
    try {
      fs.rmSync(p, { recursive: true, force: true });
      backupsRemoved++;
    } catch (e) { /* 删不掉的先留着 */ }
  }
} catch (e) { /* 目录没有就算了 */ }

const after = counts(db);
const settingsAfter = settingsSnapshot(db);

try { db.close(); } catch (e) { /* 忽略 */ }

console.log('CLEANUP_RESULT ' + JSON.stringify({
  before,
  after,
  backupsRemoved,
  vacuumed,
  settingsBefore,
  settingsAfter,
  resetKeys: RESET_KEYS,
}));
