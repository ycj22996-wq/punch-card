'use strict';
// demo-restore.js —— 把演示数据撤掉，把设置放回原样。
//
// 跑在容器里：
//   docker cp demo-restore.js <容器>:/tmp/demo-restore.js
//   docker exec <容器> node /tmp/demo-restore.js
//
// 它做三件事：
//   1) 删掉演示数据（顾客 / 到店 / 召回，只删清单里那几位）
//   2) 把店名、召回阈值、欢迎词、小店介绍放回原值（清单里存着原值）
//   3) 删掉清单本身
//
// ⚠️ 如果当初跑 seed 时用了 DEMO_RESET=1（整库清过），那份清掉的数据回不来 ——
//    脚本会明说，并且提示你只能从 tgz 备份恢复。
//
// 最后一行打印 RESTORE_RESULT {json}。

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.PUNCHCARD_DATA_DIR || '/data';
const DB_PATH = path.join(DATA_DIR, 'punchcard.db');
const MANIFEST = path.join(DATA_DIR, 'demo-seed-manifest.json');

let db;
try {
  db = new DatabaseSync(DB_PATH);
} catch (e) {
  console.error('RESTORE_ERROR 打开数据库失败：' + (e && e.message));
  console.log('RESTORE_RESULT ' + JSON.stringify({ ok: false, error: String(e && e.message) }));
  process.exit(1);
}
db.exec('PRAGMA busy_timeout = 5000');
db.exec('PRAGMA foreign_keys = ON');

if (!fs.existsSync(MANIFEST)) {
  console.log('没有清单（' + MANIFEST + '）—— 这台机器上没有演示数据，或者已经被恢复过了。');
  console.log('RESTORE_RESULT ' + JSON.stringify({ ok: true, nothing_to_restore: true }));
  process.exit(0);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
console.log('找到清单：');
console.log('  灌数据时间：' + manifest.seeded_at);
console.log('  目标：' + manifest.base + '（容器 ' + manifest.target_container + '）');
console.log('  演示店名：' + manifest.shop);
console.log('  演示顾客 id：' + (manifest.demo_customer_ids || []).join(', '));

const ids = (manifest.demo_customer_ids || []).filter(Boolean);
let removedCustomers = 0;
if (ids.length) {
  const ph = ids.map(() => '?').join(',');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM recalls WHERE customer_id IN (' + ph + ')').run(...ids);
    db.prepare('DELETE FROM visits WHERE customer_id IN (' + ph + ')').run(...ids);
    const r = db.prepare('DELETE FROM customers WHERE id IN (' + ph + ')').run(...ids);
    removedCustomers = Number(r.changes || 0);
    db.prepare("DELETE FROM settings WHERE key = 'demo_seed_customer_ids'").run();
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (e2) { /* ignore */ }
    console.error('RESTORE_ERROR 删除失败，已回滚：' + (e && e.message));
    console.log('RESTORE_RESULT ' + JSON.stringify({ ok: false, error: String(e && e.message) }));
    process.exit(1);
  }
}
console.log('删掉 ' + removedCustomers + ' 位演示顾客（连带他们的到店和召回记录）。');

// ── 设置复原 ──────────────────────────────────────────────
const orig = manifest.original_settings || {};
const restored = [];
const restoreOne = (k, v) => {
  if (v === null || v === undefined) {
    db.prepare('DELETE FROM settings WHERE key = ?').run(k);
    restored.push(k + '=（删掉）');
    return;
  }
  db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(k, String(v), new Date().toISOString());
  restored.push(k + '=' + String(v));
};
if (manifest.reset_used) {
  console.log('');
  console.log('⚠️ 当初是用 DEMO_RESET=1 跑的 —— 整库被清空过，那份被清掉的数据回不来。');
  console.log('   店名/阈值这些原值也没了（清单里的 original_settings 是空的）。');
  console.log('   要回到清空之前，只能从 tgz 备份恢复：');
  console.log('     docker cp <容器>:/data/punchcard.db ./punchcard.db   # 或解包 tgz');
  console.log('   如果这台本来就是测试实例 —— 那就无所谓，清空正是你要的。');
} else {
  restoreOne('store_name', orig.store_name);
  restoreOne('recall_days', orig.recall_days);
  restoreOne('welcome_message', orig.welcome_message);
  restoreOne('shop_intro', orig.shop_intro);
  console.log('设置复原：' + restored.join('　'));
}

try { db.prepare("DELETE FROM settings WHERE key = 'demo_seed_customer_ids'").run(); } catch (e) { /* ignore */ }
try { db.close(); } catch (e) { /* ignore */ }
try { fs.rmSync(MANIFEST, { force: true }); console.log('清单已删：' + MANIFEST); } catch (e) { /* ignore */ }

// ── 验一遍 ────────────────────────────────────────────────
const db2 = new DatabaseSync(DB_PATH);
db2.exec('PRAGMA busy_timeout = 5000');
const left = Number(db2.prepare("SELECT COUNT(*) AS n FROM customers WHERE id IN (" + (ids.length ? ids.map(() => '?').join(',') : 'NULL') + ")").get(...ids).n);
const total = Number(db2.prepare('SELECT COUNT(*) AS n FROM customers').get().n);
const nameRow = db2.prepare("SELECT value FROM settings WHERE key = 'store_name'").get();
db2.close();

const ok = left === 0;
console.log('');
console.log('  演示顾客残留：' + left + ' 位');
console.log('  库里现在一共：' + total + ' 位顾客');
console.log('  店名现在：' + (nameRow ? nameRow.value : '（空）'));
console.log('');
console.log(ok
  ? '结论：演示数据已经撤掉了。'
  : '结论：还有残留 —— 别急着走，把上面的数字看一下。');
console.log('RESTORE_RESULT ' + JSON.stringify({ ok, left, total, reset_used: !!manifest.reset_used, restored }));
process.exit(ok ? 0 : 1);
