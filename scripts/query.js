'use strict';
// 开发用小工具：直接查库看真实行数。
//   docker exec punchcard-dev node /app/scripts/query.js
//   docker exec punchcard-dev node /app/scripts/query.js "select * from visits"
const { DatabaseSync } = require('node:sqlite');
const dataDir = process.env.PUNCHCARD_DATA_DIR || '/data';
const db = new DatabaseSync(dataDir + '/punchcard.db');
const sql = process.argv[2] || 'select name from sqlite_master where type="table" order by name';
try {
  const rows = db.prepare(sql).all();
  console.log(JSON.stringify(rows, null, 2));
} catch (e) {
  console.error('查询失败:', e.message);
  process.exit(1);
}
db.close();
