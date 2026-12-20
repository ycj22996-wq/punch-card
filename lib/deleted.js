'use strict';

// ⭐⭐ v0.16.1：顾客自己要求删记录之后，留一个「墓碑」。
//
// 为什么需要它：备份恢复的语义是「回到那个时间点」—— 备份里有的写回去。
//   · 店员删掉的人被带回来是**好事**（删错了还能还回去，删之前留的那份备份就是为此）。
//   · 但顾客自己按了「请把我的记录删掉」—— 那是一句**对人的承诺**，不是一次误操作。
//     把他带回来 = 这个 app 自己把答应删掉的东西又塞回了名单。
// ⇒ 店员删的不留墓碑（店主的错，可以反悔），顾客自助删的留。
//
// ⭐ 存在 settings 表里（⛔ 不建新表 —— 这个 app 的表结构一动就是一次迁移）。
//   settings **不参与恢复**（备份恢复不还原 settings）⇒ 墓碑不会被一次恢复抹掉。
// ⭐ 记的是**会员 token**（不是手机号）：顾客重新入会会拿到新 token ⇒ 不会被误伤，
//   而且 token 本身不携带个人信息。
//
// ⛔ 这里自己读写 settings（不经过 dbmod）：备份恢复那条路上没有 dbmod，
//    而"恢复时要不要跳过这个人"必须在最底层就能判断。

const KEY = 'deleted_by_request';

/** 最多留多少条墓碑（超了从最旧的开始丢）。 */
const MAX = 500;

/**
 * 现在有哪些墓碑。
 * @returns {string[]}
 */
function list(db) {
  let raw = '';
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY);
    raw = row ? String(row.value || '') : '';
  } catch (e) {
    return [];
  }
  if (!raw.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    // 存坏了就当没有 —— 不能因为一个设置项坏了就开不了店。
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out = [];
  for (const v of parsed) {
    const s = String(v == null ? '' : v).trim();
    if (!s || out.includes(s)) continue;
    out.push(s);
  }
  return out;
}

/**
 * 顾客自己要求删记录时留墓碑。
 * @returns {string[]} 存完之后的墓碑清单
 */
function add(db, token) {
  const t = String(token == null ? '' : token).trim();
  if (!t) return list(db);
  const cur = list(db);
  if (!cur.includes(t)) cur.push(t);
  const keep = cur.slice(-MAX);
  try {
    db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    ).run(KEY, JSON.stringify(keep), new Date().toISOString());
  } catch (e) {
    process.stderr.write(`[punchcard] 写墓碑失败: ${e && e.message}\n`);
  }
  return keep;
}

/** 这个会员 token 是不是顾客自己要删掉的？ */
function has(db, token) {
  const t = String(token == null ? '' : token).trim();
  if (!t) return false;
  return list(db).includes(t);
}

module.exports = { KEY, MAX, list, add, has };
