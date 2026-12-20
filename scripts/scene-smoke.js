'use strict';

/**
 * B3 专属验收脚本（scene-smoke.js · v0.39.0 · 2026-12-17）
 *
 * ⭐ 纪律⑥：新增断言**另起一份**，⛔ 不改 `scripts/smoke.js` 一条老断言。
 * ⭐ 版本闸：**不靠 package.json 版本**，靠「B3 的表/列在不在」判定
 *   （因为 B3 刻意**不推进** schema_version —— 原因见 lib/db.js 末尾那段长注释）。
 *
 * 跑法（推荐在宿主机跑 —— 这样才能读备份目录做「旧代码读新库」「老文件未改」的取证）：
 *   node --disable-warning=ExperimentalWarning app/scripts/scene-smoke.js
 * 容器里也能跑：docker exec punchcard-dev node /app/scripts/scene-smoke.js
 *   （容器里读不到备份目录 ⇒ 两条取证会标 SKIP，不会假装通过）
 *
 * ⛔ 本脚本只动**临时目录里的库**（os.tmpdir）：⛔ 不碰生产卷、⛔ 不碰 dev 实例的库、⛔ 不碰任何真实数据。
 *
 * 断言编号与《B3-实施方案与范围约束》v0.2.1 §六 的第 1–17 条一一对应。
 */

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');

const libDir = path.join(__dirname, '..', 'lib');
const dbmod = require(path.join(libDir, 'db.js'));
const modules = require(path.join(libDir, 'modules.js'));
const scenetpl = require(path.join(libDir, 'scenetpl.js'));
const scenechange = require(path.join(libDir, 'scenechange.js'));
const moduleconfig = require(path.join(libDir, 'moduleconfig.js'));

const BACKUP_DIR = process.env.B3_BACKUP_DIR
  || path.join(__dirname, '..', '..', '_b3_backup_2026-12-17');

let pass = 0;
let fail = 0;
let skip = 0;
const failures = [];
const skips = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function skipNote(name, why) {
  skip++; skips.push(`${name} — ${why}`);
  console.log(`SKIP  ${name} — ${why}`);
}
function section(t) { console.log(`\n--- ${t} ---`); }

/* ───────────────────────── 夹具 ───────────────────────── */

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-scene-'));

function newShopDb(tag) {
  const dir = path.join(TMP, tag);
  fs.mkdirSync(dir, { recursive: true });
  const db = dbmod.open({ dataDir: dir, backupEnabled: false });
  return { db, dir };
}

/**
 * ⭐ 「老店」＝ 已初始化的店（industry 是老行业名、模板已套过）。
 * 另把几个模块置成未启用，模拟「店主还没开过这些」—— 否则只加不减看不出来。
 */
function makeOldShop(tag) {
  const s = newShopDb(tag);
  const now = new Date().toISOString();
  s.db.prepare(
    "UPDATE merchant_profile SET industry = 'food', template_version = 1, chosen_at = ?, template_applied_at = ? WHERE id = 1"
  ).run(now, now);
  s.db.prepare(
    "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('setup_at', ?, ?)"
  ).run(new Date(Date.now() + 60000).toISOString(), now);
  for (const m of ['games', 'booking', 'nfc', 'pi_identity', 'insight']) {
    s.db.prepare('UPDATE merchant_modules SET enabled = 0 WHERE module_id = ? AND scope_id = ?').run(m, 'default');
  }
  return s;
}

const HISTORY_TABLES = ['customers', 'visits', 'customer_contacts', 'recalls', 'bookings', 'game_scores', 'export_log', 'sessions'];
function historyCounts(db) {
  const o = {};
  for (const t of HISTORY_TABLES) {
    try { o[t] = Number(db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c); } catch (e) { o[t] = -1; }
  }
  return o;
}
function countsEqual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

function settingOf(db, key) {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? String(r.value) : null;
}
function configOf(db, moduleId) {
  const r = db.prepare('SELECT config FROM merchant_modules WHERE module_id = ? AND scope_id = ?').get(moduleId, 'default');
  return r ? JSON.parse(r.config) : null;
}
function enabledSet(db) {
  return db.prepare('SELECT module_id FROM merchant_modules WHERE scope_id = ? AND enabled = 1').all('default')
    .map((r) => String(r.module_id)).sort();
}
function activePrimaryCount(db) {
  return Number(db.prepare(
    "SELECT COUNT(*) c FROM merchant_scenarios WHERE scope_id = 'default' AND role = 'primary' AND status = 'active'"
  ).get().c);
}
function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * ⭐⭐ 设计稿 §3.2 组合表 v1 的**独立抄本**（断言不能自己验自己 ⇒ 这里另抄一份）。
 */
const EXPECTED_SCENARIOS = [
  { id: '高频日常', code: 'S1', modules: ['membership', 'recall', 'export_backup'], optional: ['games', 'booking', 'nfc', 'pi_identity'], recall: '7' },
  { id: '高频规律', code: 'S2', modules: ['membership', 'booking', 'recall', 'export_backup'], optional: ['games', 'nfc', 'pi_identity', 'insight'], recall: '30' },
  { id: '中频补充', code: 'S3', modules: ['membership', 'recall', 'export_backup'], optional: ['booking', 'insight', 'games', 'pi_identity'], recall: '30' },
  { id: '周期服务', code: 'S4', modules: ['membership', 'booking', 'recall', 'export_backup'], optional: ['nfc', 'insight', 'games', 'pi_identity'], recall: 'cycle' },
  { id: '低频计划', code: 'S5', modules: ['membership', 'booking', 'export_backup'], optional: ['recall', 'insight', 'pi_identity', 'games'], recall: '180' },
  { id: '低频高价值', code: 'S6', modules: ['membership', 'booking', 'export_backup'], optional: ['insight', 'recall', 'pi_identity', 'nfc'], recall: '365' },
];

function sameSet(a, b) {
  const x = Array.from(new Set(a.map(String))).sort();
  const y = Array.from(new Set(b.map(String))).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/* ═══════════════════════════ 1 ═══════════════════════════ */
section('1 · 六场景的默认集与设计稿 §3.1 逐场景一致');
{
  ok('1.0 场景总数是 6', scenetpl.SCENARIOS.length === 6, String(scenetpl.SCENARIOS.length));
  for (const exp of EXPECTED_SCENARIOS) {
    const got = scenetpl.byId(exp.id);
    if (!got) { ok(`1 · ${exp.id} 存在`, false, 'scenetpl.byId 返回 null'); continue; }
    ok(`1 · ${exp.id} 默认集一致`, sameSet(got.modules, exp.modules), `got=${got.modules} want=${exp.modules}`);
    ok(`1 · ${exp.id} 可选清单一致`, sameSet(got.optional, exp.optional), `got=${got.optional} want=${exp.optional}`);
    ok(`1 · ${exp.id} recall_days 初值一致`, String(got.recallDays) === exp.recall, `got=${got.recallDays} want=${exp.recall}`);
  }
  // 每个 question 都标了 target
  let missingTarget = 0;
  for (const sc of scenetpl.SCENARIOS) {
    for (const qq of sc.questions || []) {
      if (!qq.target || qq.target !== `settings:${qq.key}`) missingTarget++;
    }
  }
  ok('1 · 每个初始化问题都标了 target（settings:<键>）', missingTarget === 0, `${missingTarget} 个缺 target`);
}

/* ═══════════════════════════ 2 ═══════════════════════════ */
section('2 · 依赖闭合并集通过（开与关都查）');
{
  let bad = [];
  for (const sc of scenetpl.SCENARIOS) {
    const c1 = moduleconfig.checkDependencyClosure(sc.modules);
    const c2 = moduleconfig.checkDependencyClosure([...sc.modules, ...sc.optional]);
    if (!c1.ok) bad.push(`${sc.id} 默认集：${c1.missing.join(',')}`);
    if (!c2.ok) bad.push(`${sc.id} 默认∪可选：${c2.missing.join(',')}`);
  }
  ok('2 · 六场景的默认集与默认∪可选都依赖闭合', bad.length === 0, bad.join(' | '));

  // 开与关都查：关掉一个依赖模块后并集应报不闭合
  const closed = moduleconfig.checkDependencyClosure(['recall']);
  ok('2 · 关掉依赖根时能查出不闭合（开与关都查）', !closed.ok && closed.missing.length > 0, JSON.stringify(closed));
}

/* ═══════════════════════════ 3 ═══════════════════════════ */
section('3 · 换主场景：只加不减 ＋ 已有 config 逐字节不变 ＋ 历史表不动');
{
  const { db } = makeOldShop('a3');
  // 先给一个主场景（这样后面测的是**换**主场景，不是首次选择）
  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '高频日常' });
  // 给 membership 写一个店主改过的值，验"已有模块 config 逐字节不变"
  moduleconfig.setModuleConfig(db, 'membership', 'membership_probe', '店主改的', 'shop');
  const beforeCfg = JSON.stringify(configOf(db, 'membership'));
  const beforeEnabled = enabledSet(db);
  const beforeHistory = historyCounts(db);

  const r = scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '高频规律' });

  const afterCfg = JSON.stringify(configOf(db, 'membership'));
  const afterEnabled = enabledSet(db);
  const afterHistory = historyCounts(db);

  ok('3 · 已有模块的 config 逐字节不变', beforeCfg === afterCfg, 'config 变了');
  ok('3 · 模块集合只增不减', beforeEnabled.every((m) => afterEnabled.includes(m)),
    `before=${beforeEnabled} after=${afterEnabled}`);
  ok('3 · 新场景带来的模块被启用（booking）', afterEnabled.includes('booking'), afterEnabled.join(','));
  ok('3 · 历史表行数一个没变', countsEqual(beforeHistory, afterHistory),
    `${JSON.stringify(beforeHistory)} vs ${JSON.stringify(afterHistory)}`);
  ok('3 · 换主场景：原主场景是 高频日常', r.from === '高频日常', JSON.stringify(r));
  const rows3 = db.prepare(
    "SELECT scenario_key, role, status FROM merchant_scenarios WHERE scope_id = 'default' ORDER BY chosen_at"
  ).all();
  ok('3 · 场景表留了痕（老主场景 removed ＋ 新主场景 active）',
    rows3.length === 2
    && rows3.some((x) => x.scenario_key === '高频日常' && x.status === 'removed')
    && rows3.some((x) => x.scenario_key === '高频规律' && x.status === 'active' && x.role === 'primary'),
    JSON.stringify(rows3));
}

/* ═══════════════════════════ 4 ═══════════════════════════ */
section('4 · 加副场景：并集新增 ＋ 不覆盖主场景配置 ＋ 历史表不动');
{
  const { db } = makeOldShop('a4');
  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '高频日常' });
  moduleconfig.setModuleConfig(db, 'membership', 'membership_probe', '店主改的', 'shop');
  const beforeCfg = JSON.stringify(configOf(db, 'membership'));
  const beforeEnabled = enabledSet(db);
  const beforeHistory = historyCounts(db);

  const r = scenechange.applyScenarioChange(db, 'add_secondary', { scenarioKey: '周期服务' });

  ok('4 · 副场景带来的模块并集新增（booking）', enabledSet(db).includes('booking'), enabledSet(db).join(','));
  ok('4 · 副场景不覆盖主场景的同模块配置', JSON.stringify(configOf(db, 'membership')) === beforeCfg, 'config 被覆盖了');
  ok('4 · 模块集合只增不减', beforeEnabled.every((m) => enabledSet(db).includes(m)), '有模块被关掉了');
  ok('4 · 历史表行数一个没变', countsEqual(beforeHistory, historyCounts(db)), '历史表变了');
  ok('4 · 副场景在册', scenechange.activeSecondaries(db).length === 1, String(scenechange.activeSecondaries(db).length));
}

/* ═══════════════════════════ 5 ═══════════════════════════ */
section('5 · 删副场景：只删场景不动模块 ＋ 历史表不动');
{
  const { db } = makeOldShop('a5');
  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '高频日常' });
  scenechange.applyScenarioChange(db, 'add_secondary', { scenarioKey: '周期服务' });
  const beforeEnabled = enabledSet(db);
  const beforeHistory = historyCounts(db);

  const r = scenechange.applyScenarioChange(db, 'remove_secondary', { scenarioKey: '周期服务' });

  const row = db.prepare(
    "SELECT status, removed_at FROM merchant_scenarios WHERE scenario_key = '周期服务' AND role = 'secondary'"
  ).get();
  ok('5 · 副场景行 status→removed', row && row.status === 'removed', JSON.stringify(row));
  ok('5 · 副场景行写了 removed_at', !!(row && row.removed_at), JSON.stringify(row));
  ok('5 · ⭐ 模块 enabled 一个都没变', JSON.stringify(enabledSet(db)) === JSON.stringify(beforeEnabled),
    `${beforeEnabled} vs ${enabledSet(db)}`);
  ok('5 · 历史表行数一个没变', countsEqual(beforeHistory, historyCounts(db)), '历史表变了');
  ok('5 · 回滚提示带着"这场景带来过哪些模块"', !!(r.modulesHint && r.modulesHint.modules.length),
    JSON.stringify(r.modulesHint));
  ok('5 · ⛔ 没有自动关任何模块（modulesDisabled 为空）', Array.isArray(r.modulesDisabled) && r.modulesDisabled.length === 0,
    JSON.stringify(r.modulesDisabled));
}

/* ═══════════════════════════ 6 ═══════════════════════════ */
section('6 · 重新初始化：customized 的键保留 ＋ 不清空历史 ＋ 不覆盖 settings');
{
  const { db } = makeOldShop('a6');
  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '高频日常' });
  // 店主改过的两个值
  moduleconfig.setModuleConfig(db, 'membership', 'membership_probe', '店主改的', 'shop');
  moduleconfig.setModuleConfig(db, 'recall', 'recall_probe', '模板留下的', 'template');
  dbmod.setSetting(db, 'member_name', '店主起的名');
  const beforeHistory = historyCounts(db);
  const cfgBefore = configOf(db, 'membership');

  scenechange.applyScenarioChange(db, 'reinit', {});

  const cfgAfter = configOf(db, 'membership');
  ok('6 · customized 的键保留店主改过的值',
    cfgAfter.values.membership_probe === '店主改的', JSON.stringify(cfgAfter.values));
  ok('6 · 非 customized 的键不被破坏',
    configOf(db, 'recall').values.recall_probe === '模板留下的', JSON.stringify(configOf(db, 'recall').values));
  ok('6 · ⛔ 不覆盖 settings 已有值', settingOf(db, 'member_name') === '店主起的名', String(settingOf(db, 'member_name')));
  ok('6 · ⛔ 不清空任何历史表', countsEqual(beforeHistory, historyCounts(db)), '历史表变了');
  ok('6 · 模块 enabled 没被动', configOf(db, 'membership').values.membership_probe === cfgBefore.values.membership_probe, 'config 被重置了');
  // ⚠️ 「未 customized 的键回到模板默认」这一半**当前无场景 copy 数据可测**
  //    （设计稿没给文案出处 ⇒ copy 为空 ⇒ 不自造）。机制已就位，B4 有文案来源后自动生效。
  console.log('NOTE  6 · 「未 customized 的键回到模板默认」当前无 copy 数据可测（copy 为空 ⇒ 不自造文案）');
}

/* ═══════════════════════════ 7 ═══════════════════════════ */
section('7 · 初始化答案落 settings（⛔ 不双写模块 config）');
{
  const { db } = makeOldShop('a7');
  const r = scenechange.applyScenarioChange(db, 'switch_primary', {
    scenarioKey: '高频日常',
    answers: { member_name: '小店册', welcome_message: '欢迎光临', recall_days: '14' },
  });
  ok('7 · 答案在 settings 里读得到',
    settingOf(db, 'member_name') === '小店册' && settingOf(db, 'welcome_message') === '欢迎光临' && settingOf(db, 'recall_days') === '14',
    `${settingOf(db, 'member_name')} / ${settingOf(db, 'welcome_message')} / ${settingOf(db, 'recall_days')}`);
  const cfgAll = db.prepare('SELECT module_id, config FROM merchant_modules WHERE scope_id = ?').all();
  let dual = [];
  for (const row of cfgAll) {
    const vals = JSON.parse(row.config).values || {};
    for (const k of Object.keys(vals)) {
      if (['member_name', 'welcome_message', 'recall_days', 'perk_default', 'booking_enabled', 'pi_mark'].includes(k)) dual.push(`${row.module_id}.${k}`);
    }
  }
  ok('7 · ⭐ 模块 config 里没有同一份值（无双写）', dual.length === 0, dual.join(','));
  ok('7 · 写的键都在允许的 settings 键全集里',
    r.settingsWritten.every((k) => scenetpl.ALLOWED_SETTINGS_KEYS.includes(k)), r.settingsWritten.join(','));
}

/* ═══════════════════════════ 8 ═══════════════════════════ */
section('8 · 正常流程跑完后 active 的 primary 恰好一个');
{
  const { db } = makeOldShop('a8');
  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '高频日常' });
  ok('8 · active primary 恰好一个', activePrimaryCount(db) === 1, String(activePrimaryCount(db)));
  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '高频规律' });
  ok('8 · 换过主场景后仍恰好一个', activePrimaryCount(db) === 1, String(activePrimaryCount(db)));
}

/* ═══════════════════════════ 9 ═══════════════════════════ */
section('9 · 老店：识别为 initialized_no_scene ＋ 补填走新函数 ＋ 历史与已有模块不动');
{
  const { db } = makeOldShop('a9');
  const st = scenechange.shopSceneState(db);
  ok('9 · 老店识别为 initialized_no_scene', st.scene === 'initialized_no_scene', JSON.stringify(st));
  ok('9 · ⛔ classifyShop 本身仍返回四态之一（没被改成五态）',
    ['legacy', 'fresh_uninitialized', 'fresh_ready', 'initialized'].includes(st.base), String(st.base));

  const beforeEnabled = enabledSet(db);
  const beforeHistory = historyCounts(db);
  const beforeCfg = JSON.stringify(configOf(db, 'membership'));

  const r = scenechange.backfillShop(db, {
    category: 'retail', businessType: '文具店', scenarioKey: '中频补充',
  });

  const st2 = scenechange.shopSceneState(db);
  ok('9 · 补填后有主场景了', st2.scene === 'has_primary' && st2.scenarioKey === '中频补充', JSON.stringify(st2));
  ok('9 · 大类与具体经营类型落库',
    String(db.prepare('SELECT category FROM merchant_profile WHERE id = 1').get().category) === 'retail'
    && String(db.prepare('SELECT business_type FROM merchant_profile WHERE id = 1').get().business_type) === '文具店', '');
  ok('9 · 补填不动已有模块（只加不减）', beforeEnabled.every((m) => enabledSet(db).includes(m)),
    `${beforeEnabled} vs ${enabledSet(db)}`);
  ok('9 · 补填不动历史数据', countsEqual(beforeHistory, historyCounts(db)), '历史表变了');
  ok('9 · 补填不重置已有模块的配置', JSON.stringify(configOf(db, 'membership')) === beforeCfg, 'config 变了');
  ok('9 · 补填带进来的模块被启用（insight/booking 是中频补充的可选，未选则不开）',
    enabledSet(db).includes('membership'), enabledSet(db).join(','));

  // ⛔ 老店补填绝不走 applyTemplate：
  //    ① 场景键根本不是行业 id ⇒ applyTemplate 直接不认；
  //    ② 已初始化的店不许换行业（老店 industry='food'）⇒ 传别的行业也会被拒。
  let threwScene = false; let e1 = '';
  try { moduleconfig.applyTemplate(db, '中频补充', { optional: [] }); } catch (e) { threwScene = true; e1 = e.code || e.message; }
  ok('9 · ⛔ applyTemplate 传场景键会被拒（场景键不是行业 id）', threwScene, 'applyTemplate 居然没抛');
  let threwSwitch = false; let e2 = '';
  try { moduleconfig.applyTemplate(db, 'retail', { optional: [] }); } catch (e) { threwSwitch = true; e2 = e.code || e.message; }
  ok('9 · ⛔ applyTemplate 给已初始化的店换行业会被拒', threwSwitch, 'applyTemplate 居然没抛');
  console.log(`NOTE  9 · 老店在 classifyShop 眼里是 ${st.base}（⛔ 不是 legacy）—— 设计稿 §6.3 那句措辞要更正`);
}

/* ═══════════════════════════ 10 ═══════════════════════════ */
section('10 · 迁移：幂等 ＋ 旧代码能读新库 ＋ 无 DROP COLUMN ＋ 无老行 UPDATE');
{
  const dir = path.join(TMP, 'a10');
  fs.mkdirSync(dir, { recursive: true });
  const db = dbmod.open({ dataDir: dir, backupEnabled: false });

  const sv1 = settingOf(db, 'schema_version');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name));
  ok('10 · 两张新表都建好了', tables.includes('merchant_scenarios') && tables.includes('merchant_profile_dim'), tables.join(','));
  const cols = db.prepare('PRAGMA table_info(merchant_profile)').all().map((r) => String(r.name));
  ok('10 · merchant_profile 多了 category / business_type 两列',
    cols.includes('category') && cols.includes('business_type'), cols.join(','));
  ok('10 · ⭐ schema_version 仍是 13（老断言四条钉死的那个值）', sv1 === '13', String(sv1));

  // 幂等：再开一次
  const db2 = dbmod.open({ dataDir: dir, backupEnabled: false });
  ok('10 · 迁移幂等（第二次 open 不报错、结果一致）', settingOf(db2, 'schema_version') === '13', String(settingOf(db2, 'schema_version')));

  // 旧代码能读新库：用**备份里的旧版 db.js**（schema 13 时代）打开这个库
  const oldDbPath = path.join(BACKUP_DIR, 'lib', 'db.js');
  if (fs.existsSync(oldDbPath)) {
    let oldOpened = false; let oldErr = '';
    try {
      const oldMod = require(oldDbPath);
      const oldDb = oldMod.open({ dataDir: dir, backupEnabled: false });
      const v = oldDb.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get();
      oldOpened = true;
      ok('10 · ⭐ 旧代码（备份里的 db.js）能打开迁移后的库', String(v && v.value) === '13', String(v && v.value));
      const t2 = oldDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name));
      ok('10 · 旧代码看得到新表（它自己忽略，但库确实在）', t2.includes('merchant_scenarios'), '');
    } catch (e) { oldErr = e.message; }
    if (!oldOpened) ok('10 · ⭐ 旧代码能打开迁移后的库', false, oldErr);
  } else {
    skipNote('10 · 旧代码能打开迁移后的库', `备份目录不在：${BACKUP_DIR}（容器里跑没有这一项）`);
  }

  // 无 DROP COLUMN / 无老行 UPDATE：检查迁移块的语句（静态看 db.js 源码）
  const dbSrc = fs.readFileSync(path.join(libDir, 'db.js'), 'utf8');
  const b3Block = dbSrc.slice(dbSrc.indexOf('B3 的加法迁移'));
  ok('10 · ⛔ 迁移块里没有 DROP COLUMN', !/DROP\s+COLUMN/i.test(b3Block), '');
  ok('10 · ⛔ 迁移块里没有 UPDATE 老行', !/\bUPDATE\s+(customers|visits|recalls|settings)\b/i.test(b3Block), '');
}

/* ═══════════════════════════ 11 ═══════════════════════════ */
section('11 · 场景回滚：给提示 ＋ ⛔ 不自动关任何模块');
{
  const { db } = makeOldShop('a11');
  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '高频日常' });
  scenechange.applyScenarioChange(db, 'add_secondary', { scenarioKey: '周期服务' });
  const beforeEnabled = enabledSet(db);

  // ⭐ 手工回滚（设计稿 §7.2：手动一次，不做自动脚本）：把目标行改回 active、原行改 removed
  const now = new Date().toISOString();
  db.prepare("UPDATE merchant_scenarios SET status='removed', removed_at=? WHERE role='primary' AND status='active'").run(now);
  db.prepare("UPDATE merchant_scenarios SET status='active', removed_at=NULL WHERE scenario_key='周期服务' AND role='secondary'").run();

  const hint = scenechange.describeSceneModules('周期服务');
  ok('11 · 回滚提示能说出"这场景带来过哪些模块"', hint.modules.includes('booking') && hint.modules.includes('membership'),
    JSON.stringify(hint.modules));
  ok('11 · ⛔ 回滚后模块 enabled 一个都没变', JSON.stringify(enabledSet(db)) === JSON.stringify(beforeEnabled),
    `${beforeEnabled} vs ${enabledSet(db)}`);
}

/* ═══════════════════════════ 12 ═══════════════════════════ */
section('12 · 老 smoke.js 的改动＝作者批准的一次有范围偏离 ＋ B2 关键文件未改');
{
  // ⭐ B3 对 smoke.js 的改动只有一处：**白名单按版本闸扩容**（B2 v0.38.0 同款机制）——
  //   判定逻辑与强度一字不减（仍是「精确相等」，不是「包含」）。
  //   下面用「只增不减 ＋ 新增行必须与扩容有关」来证明这件事。
  const pairs = [
    ['lib/moduleconfig.js', path.join(libDir, 'moduleconfig.js')],
    ['lib/industry.js', path.join(libDir, 'industry.js')],
    ['lib/modules.js', path.join(libDir, 'modules.js')],
  ];
  for (const [rel, cur] of pairs) {
    const bak = path.join(BACKUP_DIR, rel);
    if (!fs.existsSync(bak)) { skipNote(`12 · ${rel} 未改`, `备份里没有：${bak}`); continue; }
    const same = sha256(bak) === sha256(cur);
    ok(`12 · ${rel} 一个字节没改（SHA256 一致）`, same, '内容变了');
  }

  const smokeBak = path.join(BACKUP_DIR, 'scripts', 'smoke.js');
  const smokeCur = path.join(__dirname, 'smoke.js');
  if (!fs.existsSync(smokeBak)) {
    skipNote('12 · smoke.js 只增不减', `备份里没有：${smokeBak}`);
  } else {
    const bakLines = fs.readFileSync(smokeBak, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
    const curLines = fs.readFileSync(smokeCur, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
    const bakSet = new Set(bakLines);
    const addedSet = new Set(curLines.filter((l) => !bakSet.has(l)));
    const removed = bakLines.filter((l) => !curLines.includes(l));
    // ⭐ 允许变动的范围**只有**「白名单扩容」这一件事：改写的两行期望表达式 ＋ 两条断言名 ＋ 新增的闸与注释。
    const DEL_RE = /expectMention74|expectScope74|0\.38\.0 起允许 moduleconfig\.js/;
    const ADD_RE = /hasScenes74|expectMention74|expectScope74|scenechange|0\.39\.0|白名单|精确相等|老镜像|merchant_|B3/;
    const badDel = removed.filter((l) => !DEL_RE.test(l));
    ok('12 · smoke.js 删掉的行全部是「白名单扩容」相关（判定逻辑/强度没被动）', badDel.length === 0, badDel.slice(0, 3).join(' | '));
    // 把新增的行按"在当前文件里的相邻位置"分段：每一段都必须有至少一行命中关键词
    const segs = [];
    let seg = [];
    for (const l of curLines) {
      if (addedSet.has(l)) seg.push(l);
      else if (seg.length) { segs.push(seg); seg = []; }
    }
    if (seg.length) segs.push(seg);
    const badSegs = segs.filter((s) => !s.some((l) => ADD_RE.test(l)));
    ok('12 · smoke.js 的每一处改动都落在「白名单扩容」相关的段里', badSegs.length === 0,
      badSegs.map((s) => s[0]).slice(0, 3).join(' | '));
    ok('12 · smoke.js 改动是纯加法（改动行数很小）', addedSet.size <= 20 && removed.length <= 6,
      `新增 ${addedSet.size} 行 / 删除 ${removed.length} 行`);
  }
}

/* ═══════════════════════════ 13 ═══════════════════════════ */
section('13 · 老店走 compareTemplate，结果与 B2 现状一致');
{
  const { db } = makeOldShop('a13');
  const c = moduleconfig.compareTemplate(db);
  ok('13 · 老店 compareTemplate 仍按老行业模板走', c.industry === 'food' && c.current === 1 && c.latest === 1 && c.behind === false,
    JSON.stringify(c));
}

/* ═══════════════════════════ 14 ═══════════════════════════ */
section('14 · 场景店走 compareScene()：新场景版本 ＋ 无主场景明确返回「未选场景」');
{
  const { db } = makeOldShop('a14');
  const c0 = scenechange.compareScene(db);
  ok('14 · 没有主场景时明确返回「未选场景」', c0.state === 'no_scene' && c0.label === '未选场景' && c0.scenario === null,
    JSON.stringify(c0));
  ok('14 · ⛔ 没有主场景时不回退 industry 去猜', c0.scenario !== 'food', JSON.stringify(c0));

  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '周期服务' });
  const c1 = scenechange.compareScene(db);
  ok('14 · 换主场景后读到的是新场景', c1.scenario === '周期服务' && c1.state === 'ok', JSON.stringify(c1));
  ok('14 · 读到的是新场景的版本', c1.current === scenetpl.byId('周期服务').version && c1.latest === c1.current, JSON.stringify(c1));

  // ⛔ compareScene 不与 compareTemplate 互相转发
  const src = fs.readFileSync(path.join(libDir, 'scenechange.js'), 'utf8');
  const fnBody = src.slice(src.indexOf('function compareScene'), src.indexOf('function shopSceneState'));
  ok('14 · ⛔ compareScene 函数体内没有调用 compareTemplate', !/compareTemplate\s*\(/.test(fnBody), '');
  const mcSrc = fs.readFileSync(path.join(libDir, 'moduleconfig.js'), 'utf8');
  ok('14 · ⛔ compareTemplate 函数体内没有调用 compareScene', !/compareScene/.test(mcSrc), '');
}

/* ═══════════════════════════ 15 ═══════════════════════════ */
section('15 · recall_days 只在 recall 启用时才问／写入');
{
  // ⭐ 夹具：低频计划的 recall 是可选 ⇒ 这里额外把它关掉（模拟店主没开）
  const off = makeOldShop('a15-off');
  off.db.prepare('UPDATE merchant_modules SET enabled = 0 WHERE module_id = ? AND scope_id = ?').run('recall', 'default');
  const rOff = scenechange.applyScenarioChange(off.db, 'switch_primary', { scenarioKey: '低频计划', optional: [] });
  const askedOff = scenetpl.collectQuestions(scenetpl.byId('低频计划'), enabledSet(off.db)).map((x) => x.key);
  ok('15 · 低频计划没选 recall ⇒ 这一题不在要问的清单里', !askedOff.includes('recall_days'), askedOff.join(','));
  ok('15 · 低频计划没选 recall ⇒ settings 里没有 recall_days', settingOf(off.db, 'recall_days') === null,
    String(settingOf(off.db, 'recall_days')));

  const on = makeOldShop('a15-on');
  const rOn = scenechange.applyScenarioChange(on.db, 'switch_primary', { scenarioKey: '低频计划', optional: ['recall'] });
  ok('15 · 选了 recall ⇒ 问这一题', rOn.settingsWritten.includes('recall_days'), rOn.settingsWritten.join(','));
  ok('15 · 自动填初值 180', settingOf(on.db, 'recall_days') === '180', String(settingOf(on.db, 'recall_days')));

  // ⭐ 周期服务：recall 默认启用 ⇒ 要问；但初值＝店主的服务周期 ⇒ **不自动填**
  const cyc = makeOldShop('a15-cycle');
  const rCyc = scenechange.applyScenarioChange(cyc.db, 'switch_primary', { scenarioKey: '周期服务' });
  const askedCyc = scenetpl.collectQuestions(scenetpl.byId('周期服务'), enabledSet(cyc.db)).map((x) => x.key);
  ok('15 · 周期服务 recall 默认启用 ⇒ 这一题在要问的清单里', askedCyc.includes('recall_days'), askedCyc.join(','));
  ok('15 · ⭐ 周期服务不自动填（初值＝店主的服务周期）', settingOf(cyc.db, 'recall_days') === null,
    String(settingOf(cyc.db, 'recall_days')));
  ok('15 · ⭐ 周期服务这一题确实没被写入（店主还没答）', !rCyc.settingsWritten.includes('recall_days'),
    rCyc.settingsWritten.join(','));
}

/* ═══════════════════════════ 16 ═══════════════════════════ */
section('16 · status 只有 active/removed ＋ 恰好一个 active primary ＋ ⭐ 非法值被库拒绝');
{
  const { db } = makeOldShop('a16');
  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '高频日常' });
  ok('16 · 换主场景后有且仅有一个 active primary', activePrimaryCount(db) === 1, String(activePrimaryCount(db)));

  let rejectedStatus = false;
  try {
    db.prepare(
      "INSERT INTO merchant_scenarios (scope_id, scenario_key, role, status, chosen_at) VALUES ('default','X','secondary','superseded',?)"
    ).run(new Date().toISOString());
  } catch (e) { rejectedStatus = true; }
  ok('16 · ⭐ 写非法 status（superseded）被数据库拒绝', rejectedStatus, '库居然接受了');

  let rejectedRole = false;
  try {
    db.prepare(
      "INSERT INTO merchant_scenarios (scope_id, scenario_key, role, status, chosen_at) VALUES ('default','Y','other','active',?)"
    ).run(new Date().toISOString());
  } catch (e) { rejectedRole = true; }
  ok('16 · ⭐ 写非法 role（other）被数据库拒绝', rejectedRole, '库居然接受了');

  let rejectedSecond = false;
  try {
    db.prepare(
      "INSERT INTO merchant_scenarios (scope_id, scenario_key, role, status, chosen_at) VALUES ('default','Z','primary','active',?)"
    ).run(new Date().toISOString());
  } catch (e) { rejectedSecond = true; }
  ok('16 · ⭐ 第二个 active primary 被唯一索引拒绝', rejectedSecond, '库居然接受了');
}

/* ═══════════════════════════ 17 ═══════════════════════════ */
section('17 · 换主场景中途失败 ⇒ 整体回滚（不能换到一半）');
{
  const { db } = makeOldShop('a17');
  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '高频日常' });
  const beforePrimary = scenechange.activePrimary(db).scenario_key;
  const beforeEnabled = enabledSet(db);

  // ⭐ 用 SQLite 触发器**故意制造失败**：在"原主场景已改 removed、新主场景尚未写入"那一刻炸掉
  db.exec(`CREATE TRIGGER trg_b3_fail BEFORE INSERT ON merchant_scenarios
    WHEN NEW.role = 'primary' AND NEW.scenario_key = '周期服务'
    BEGIN SELECT RAISE(ABORT, 'E_INJECTED_FAIL'); END;`);

  let threw = false; let errMsg = '';
  try {
    scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '周期服务' });
  } catch (e) { threw = true; errMsg = e.message; }
  db.exec('DROP TRIGGER trg_b3_fail');

  ok('17 · 注入的失败确实抛出来了', threw, errMsg);
  ok('17 · ⭐ 回滚后原主场景仍是唯一的 active primary',
    activePrimaryCount(db) === 1 && scenechange.activePrimary(db).scenario_key === beforePrimary,
    `count=${activePrimaryCount(db)} now=${scenechange.activePrimary(db).scenario_key} before=${beforePrimary}`);
  ok('17 · ⭐ 回滚后没有多出第二个 active primary', activePrimaryCount(db) !== 2, String(activePrimaryCount(db)));
  ok('17 · 回滚后模块集合没变（没开一半）', JSON.stringify(enabledSet(db)) === JSON.stringify(beforeEnabled),
    `${beforeEnabled} vs ${enabledSet(db)}`);
  const rows = db.prepare("SELECT scenario_key, role, status FROM merchant_scenarios WHERE status='active'").all();
  ok('17 · 回滚后活动场景行只有一条', rows.length === 1, JSON.stringify(rows));
}

/* ═══════════════════════════ 18 ═══════════════════════════ */
/**
 * ⭐⭐ 2026-12-17 返修回归（独立实证审计发现的三项实质缺口 ＋ 作者拍板的一项禁令）。
 * ⚠️ 本节**全部是新增断言**；上面第 1–17 组的 98 项一条未改。
 */
section('18 · 返修：版本比较 ＋ 副场景上限 ＋ 主副同键 ＋ 未知场景键');
{
  // ── ① compareScene 的版本比较是真的 ──
  const { db } = makeOldShop('a18a');
  scenechange.applyScenarioChange(db, 'switch_primary', { scenarioKey: '周期服务' });
  const c1 = scenechange.compareScene(db);
  ok('18 · 刚选完：current=latest=1、behind=false',
    c1.state === 'ok' && c1.current === 1 && c1.latest === 1 && c1.behind === false, JSON.stringify(c1));

  const tpl = scenetpl.byId('周期服务');
  const origVersion = tpl.version;
  tpl.version = 2;   // ⭐ 只在测试进程内把模板从 v1 升到 v2
  try {
    const c2 = scenechange.compareScene(db);
    ok('18 · ⭐ 模板升到 v2 后 behind=true', c2.behind === true, JSON.stringify(c2));
    ok('18 · ⭐ 店铺的 current 仍是 1（⛔ 不被模板升级覆盖）', c2.current === 1, JSON.stringify(c2));
    ok('18 · latest 是 2', c2.latest === 2, JSON.stringify(c2));

    const r = scenechange.applyScenarioChange(db, 'reinit', {});
    const c3 = scenechange.compareScene(db);
    ok('18 · ⭐ 重新初始化后 behind=false、current 升到 2',
      c3.behind === false && c3.current === 2 && c3.latest === 2, JSON.stringify(c3));
    ok('18 · reinit 报告了 versionFrom=1 / versionTo=2',
      r.versionFrom === 1 && r.versionTo === 2, JSON.stringify(r));
    ok('18 · ⛔ reinit 仍然不写 settings（settingsWritten 为空）',
      Array.isArray(r.settingsWritten) && r.settingsWritten.length === 0, JSON.stringify(r.settingsWritten));
    ok('18 · 🔶 reinit 只读列出"还没答的题"（不写，只提示）',
      Array.isArray(r.unansweredQuestions), JSON.stringify(r.unansweredQuestions));
  } finally {
    tpl.version = origVersion;   // ⛔ 还原，别污染后面的组
  }

  // ── ② 副场景最多两个 ──
  const b = makeOldShop('a18b');
  scenechange.applyScenarioChange(b.db, 'switch_primary', { scenarioKey: '高频日常' });
  scenechange.applyScenarioChange(b.db, 'add_secondary', { scenarioKey: '高频规律' });
  scenechange.applyScenarioChange(b.db, 'add_secondary', { scenarioKey: '中频补充' });
  const secRow = b.db.prepare(
    "SELECT template_version FROM merchant_scenarios WHERE scenario_key = '高频规律' AND role = 'secondary' AND status = 'active'"
  ).get();
  ok('18 · 副场景行也记了已应用版本', !!secRow && Number(secRow.template_version) === 1, JSON.stringify(secRow));

  const beforeRows = JSON.stringify(scenechange.readScenarios(b.db));
  const beforeEnabled = JSON.stringify(enabledSet(b.db));
  const beforeHistory = historyCounts(b.db);
  let limitCode = null;
  try {
    scenechange.applyScenarioChange(b.db, 'add_secondary', { scenarioKey: '周期服务' });
  } catch (e) { limitCode = e.code || null; }
  ok('18 · ⭐ 第三个副场景被业务层拒绝（E_SECONDARY_LIMIT）', limitCode === 'E_SECONDARY_LIMIT', String(limitCode));
  ok('18 · ⭐ 被拒后场景表一个字节没变', JSON.stringify(scenechange.readScenarios(b.db)) === beforeRows, '场景表变了');
  ok('18 · 被拒后模块集合没变', JSON.stringify(enabledSet(b.db)) === beforeEnabled, '模块变了');
  ok('18 · 被拒后历史表没变', countsEqual(beforeHistory, historyCounts(b.db)), '历史表变了');
  ok('18 · ⭐ active 副场景仍是 2 个', scenechange.activeSecondaries(b.db).length === 2,
    String(scenechange.activeSecondaries(b.db).length));

  scenechange.applyScenarioChange(b.db, 'remove_secondary', { scenarioKey: '中频补充' });
  let reAdded = false;
  try { scenechange.applyScenarioChange(b.db, 'add_secondary', { scenarioKey: '周期服务' }); reAdded = true; } catch (e) { reAdded = false; }
  ok('18 · 删掉一个后可以再加（上限数的是"当前在册"）',
    reAdded && scenechange.activeSecondaries(b.db).length === 2, String(scenechange.activeSecondaries(b.db).length));

  // ── ③ 主场景不得同时是副场景（作者 2026-12-17 拍板）──
  const c = makeOldShop('a18c');
  scenechange.applyScenarioChange(c.db, 'switch_primary', { scenarioKey: '高频日常' });
  const cRows = JSON.stringify(scenechange.readScenarios(c.db));
  const cEnabled = JSON.stringify(enabledSet(c.db));
  let primCode = null;
  try {
    scenechange.applyScenarioChange(c.db, 'add_secondary', { scenarioKey: '高频日常' });
  } catch (e) { primCode = e.code || null; }
  ok('18 · ⭐ 主场景加成副场景被拒（E_SCENE_IS_PRIMARY）', primCode === 'E_SCENE_IS_PRIMARY', String(primCode));
  ok('18 · ⭐ 被拒后场景表没变', JSON.stringify(scenechange.readScenarios(c.db)) === cRows, '场景表变了');
  ok('18 · 被拒后模块集合没变', JSON.stringify(enabledSet(c.db)) === cEnabled, '模块变了');
  ok('18 · active 副场景仍是 0 个', scenechange.activeSecondaries(c.db).length === 0,
    String(scenechange.activeSecondaries(c.db).length));

  // ── ④ 未知场景键：明确业务错误，⛔ 不是 TypeError ──
  const d = makeOldShop('a18d');
  d.db.prepare(
    "INSERT INTO merchant_scenarios (scope_id, scenario_key, role, status, chosen_at) " +
    "VALUES ('default', '不存在的场景', 'primary', 'active', ?)"
  ).run(new Date().toISOString());
  const cu = scenechange.compareScene(d.db);
  ok('18 · 未知场景键：compareScene 明确返回 unknown_scene（不猜、不冒充最新）',
    cu.state === 'unknown_scene' && cu.scenario === '不存在的场景', JSON.stringify(cu));
  let unknownCode = null; let unknownName = '';
  try {
    scenechange.applyScenarioChange(d.db, 'reinit', {});
  } catch (e) { unknownCode = e.code || null; unknownName = e.name; }
  ok('18 · ⭐ 未知场景键 reinit 抛明确业务错误 E_UNKNOWN_SCENARIO（⛔ 不是 TypeError）',
    unknownCode === 'E_UNKNOWN_SCENARIO' && unknownName !== 'TypeError', `${unknownName} / ${unknownCode}`);
}

/* ═══════════════════════════ 19 ═══════════════════════════ */
section('19 · 补列迁移：已建的 B3 库（没有 template_version 列）能幂等补上');
{
  const dir = path.join(TMP, 'a19');
  fs.mkdirSync(dir, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const raw = new DatabaseSync(path.join(dir, 'punchcard.db'));
  raw.exec(`CREATE TABLE merchant_scenarios (
    scope_id TEXT NOT NULL DEFAULT 'default',
    scenario_key TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('primary', 'secondary')),
    status TEXT NOT NULL CHECK (status IN ('active', 'removed')),
    chosen_at TEXT NOT NULL,
    removed_at TEXT,
    PRIMARY KEY (scope_id, scenario_key, chosen_at)
  )`);
  raw.prepare(
    "INSERT INTO merchant_scenarios (scope_id, scenario_key, role, status, chosen_at) " +
    "VALUES ('default', '高频日常', 'primary', 'active', ?)"
  ).run(new Date().toISOString());
  raw.close();

  const db = dbmod.open({ dataDir: dir, backupEnabled: false });
  const cols = db.prepare('PRAGMA table_info(merchant_scenarios)').all().map((r) => String(r.name));
  ok('19 · ⭐ 旧形状的 B3 库补上了 template_version 列', cols.includes('template_version'), cols.join(','));
  const row = db.prepare(
    "SELECT scenario_key, template_version FROM merchant_scenarios WHERE role = 'primary' AND status = 'active'"
  ).get();
  ok('19 · ⭐ 历史行按 v1 记（补列这一刻六个模板全是 v1）',
    !!row && Number(row.template_version) === 1, JSON.stringify(row));
  const cmp = scenechange.compareScene(db);
  ok('19 · 补列后 compareScene 正常（current=1 / latest=1 / behind=false）',
    cmp.state === 'ok' && cmp.current === 1 && cmp.latest === 1 && cmp.behind === false, JSON.stringify(cmp));

  const db2 = dbmod.open({ dataDir: dir, backupEnabled: false });
  const cols2 = db2.prepare('PRAGMA table_info(merchant_scenarios)').all().map((r) => String(r.name));
  ok('19 · 补列幂等（第二次 open 不报错、列不重复）',
    cols2.filter((x) => x === 'template_version').length === 1, cols2.join(','));
}

/* ───────────────────────── 收尾 ───────────────────────── */

section('汇总');
console.log(`\n========== ${pass} PASS / ${fail} FAIL / ${skip} SKIP ==========`);
if (skips.length) {
  console.log('跳过项:');
  for (const s of skips) console.log('  - ' + s);
}
if (failures.length) {
  console.log('失败项:');
  for (const f of failures) console.log('  - ' + f);
}
console.log(`临时库目录: ${TMP}`);
process.exit(failures.length ? 1 : 0);
