// node:sqlite 能力探针 —— K3 选型的技术前提
// 用法：docker run --rm -v <appdir>:/app --entrypoint node <img> /app/probe-sqlite.js
const out = (s) => process.stdout.write(s + "\n");

let hasFlagless = false;
let flaglessErr = "";
try {
  const { DatabaseSync } = require("node:sqlite");
  const d = new DatabaseSync(":memory:");
  d.exec("create table t(a text, b int)");
  d.prepare("insert into t values(?,?)").run("ok", 1);
  d.prepare("insert into t values(?,?)").run("two", 2);
  const rows = d.prepare("select * from t order by b").all();
  out("FLAGLESS_OK " + JSON.stringify(rows));
  hasFlagless = true;
} catch (e) {
  flaglessErr = e && e.message ? e.message : String(e);
  out("FLAGLESS_FAIL " + flaglessErr);
}

try {
  const { DatabaseSync } = require("node:sqlite");
  const d = new DatabaseSync(":memory:");
  out("REQUIRE_OK yes");
  // 能力清单
  const caps = {
    node: process.version,
    platform: process.platform,
    journal_mode: d.prepare("pragma journal_mode").get(),
    foreign_keys: d.prepare("pragma foreign_keys").get(),
    user_version: d.prepare("pragma user_version").get(),
  };
  out("CAPS " + JSON.stringify(caps));

  // WAL + 事务 + RETURNING + 唯一约束
  const p = "/tmp/probe.db";
  try { require("node:fs").rmSync(p, { force: true }); } catch {}
  const w = new DatabaseSync(p);
  w.exec("pragma journal_mode = WAL");
  w.exec("create table c(id integer primary key, phone text unique, name text)");
  w.exec("begin");
  w.prepare("insert into c(phone,name) values(?,?)").run("0812", "a");
  w.exec("commit");
  const dup = (() => {
    try { w.prepare("insert into c(phone,name) values(?,?)").run("0812", "b"); return "NO_ERROR"; }
    catch (e) { return e.message.slice(0, 60); }
  })();
  out("WAL_OK " + JSON.stringify(w.prepare("pragma journal_mode").get()) + " DUP=" + dup);
  // RETURNING
  let ret = "n/a";
  try { ret = JSON.stringify(w.prepare("insert into c(phone,name) values(?,?) returning id").get("0813", "c")); } catch (e) { ret = "ERR:" + e.message.slice(0, 40); }
  out("RETURNING " + ret);
  // 备份 API
  let bak = "n/a";
  try { w.exec("VACUUM INTO '/tmp/probe-backup.db'"); bak = "ok"; } catch (e) { bak = "ERR:" + e.message.slice(0, 50); }
  out("BACKUP_API " + bak);
  w.close();
} catch (e) {
  out("REQUIRE_FAIL " + (e && e.message ? e.message : String(e)));
}

out("SUMMARY " + JSON.stringify({ flagless: hasFlagless, flaglessErr }));
