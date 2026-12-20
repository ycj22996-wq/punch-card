'use strict';

/**
 * B3 · 场景变更层（v0.39.0 · 2026-12-17）
 *
 * 依据：《B3-产品与架构设计》v0.7 §6（四种动作 ＋ 历史数据保护 ＋ 老店补填）
 *      ＋《B3-实施方案与范围约束》v0.2.1 §四第 1/4/7 条（compareScene 三条写死、status 取值、只走 applyScenarioChange）。
 *
 * ⛔ 本文件**不改任何既有模块的行为**：`industry.js` / `moduleconfig.js` / `modules.js` 一个字节都不动。
 *    只**调用**它们的既有函数（`checkDependencyClosure` / `setModuleConfig` / `classifyShop`）。
 * ⛔ 不实现任何 UI 入口（入口归 B4）。
 * ⛔ 不碰 AI、不碰多店、不碰角色模型、不碰零出网/CSP/网关。
 *
 * ⭐ 四条贯穿规则（设计稿 §6.1）：
 *   ① 场景变更走本文件的 `applyScenarioChange()`，⛔ **绝不复用 `applyTemplate` 的"首次减法"路径**。
 *   ② ⛔ 完整清空永远不在 B3。
 *   ③ 迁移一律加法（老代码忽略新表新列 ⇒ 回滚零动作）。
 *   ④ **模块集合只加不减** ⇒ 场景回滚 ≠ 模块回滚。
 *
 * ⭐ 历史数据保护：四个动作**一律不动任何历史表**
 *   （customers / visits / customer_contacts / recalls / bookings / game_scores / export_log / sessions）。
 */

const modules = require('./modules');
const scenetpl = require('./scenetpl');
const moduleconfig = require('./moduleconfig');
const dbmod = require('./db');

const SCOPE = 'default';

/**
 * ⭐ 副场景上限（设计稿 §4.1 拍板：表结构**不设死约束**，上限只是业务规则）。
 * · 2026-12-17 返修：这条规则此前**没有执行**（连加 3 个副场景全部成功），
 *   现在在 `addSecondary()` 的同一事务里强制。
 */
const MAX_SECONDARIES = 2;

function err(code, msg) {
  const e = new Error(`${code}: ${msg}`);
  e.code = code;
  return e;
}

/* ───────────────────────── 只读：场景现状 ───────────────────────── */

/** 当前 active 的主场景行（没有就是没有 —— ⛔ 不猜、不回退 industry）。 */
function activePrimary(db) {
  return db.prepare(
    "SELECT scenario_key, chosen_at, template_version FROM merchant_scenarios " +
    "WHERE scope_id = ? AND role = 'primary' AND status = 'active'"
  ).get(SCOPE);
}

/** 当前 active 的副场景行。 */
function activeSecondaries(db) {
  return db.prepare(
    "SELECT scenario_key, chosen_at, template_version FROM merchant_scenarios " +
    "WHERE scope_id = ? AND role = 'secondary' AND status = 'active' ORDER BY chosen_at"
  ).all(SCOPE);
}

/** 全部场景历史行（含 removed）—— 留痕只读。 */
function readScenarios(db) {
  return db.prepare(
    'SELECT scenario_key, role, status, chosen_at, removed_at, template_version FROM merchant_scenarios ' +
    'WHERE scope_id = ? ORDER BY chosen_at'
  ).all(SCOPE);
}

/**
 * ⭐⭐⭐ `compareScene()` —— 写死三条（必答清单第 1 条，Kimi 核对硬要求）：
 *
 *   ① **只从 `merchant_scenarios` 读取当前 `active` 的主场景**；
 *   ② **没有主场景就明确返回「未选场景」** —— ⛔ **不得偷偷回退到 `industry` 去猜**；
 *   ③ **不与 compareTemplate 互相转发**，避免版本来源纠缠。
 *
 * ⛔ `compareTemplate` 是 B2 已验收资产，**一个字都不改**；本函数也**绝不调用它**。
 *
 * ⭐⭐ 2026-12-17 返修：**版本比较是真的**（此前 current/latest 都直接取模板版本，
 *   模板一升级，店铺会被伪装成最新版 ⇒ B4 的版本提示永远看不到落后）。
 *   · `current` ＝ **场景行里记录的"当时应用的是第几版"**（`template_version` 列）
 *   · `latest`  ＝ **当前模板的版本**
 *   · `behind`  ＝ `current < latest`
 *   · ⛔ 店铺的 current **不会被模板升级覆盖** —— 只有店主明确动作
 *     （换主场景 / 重新初始化）才会把它推到最新版。
 */
function compareScene(db) {
  // ① 只读 merchant_scenarios
  const row = activePrimary(db);
  if (!row) {
    // ② 明确返回「未选场景」；⛔ 不回退 industry
    return { scenario: null, label: '未选场景', code: null, current: 0, latest: null, behind: false, state: 'no_scene' };
  }
  const tpl = scenetpl.byId(row.scenario_key);
  if (!tpl) {
    console.error(`[scenechange] 未知场景键，不猜：${row.scenario_key}`);
    return { scenario: row.scenario_key, label: '未知场景', code: null, current: 0, latest: null, behind: false, state: 'unknown_scene' };
  }
  // ③ 不与 compareTemplate 互相转发
  const latest = tpl.version;
  const applied = Number(row.template_version);
  if (!Number.isInteger(applied) || applied < 1) {
    // ⛔ 行里没有可信的"已应用版本" ⇒ 明确说不知道，**不冒充最新**
    return {
      scenario: tpl.id, label: tpl.label, code: tpl.code,
      current: null, latest, behind: false, state: 'version_unknown',
    };
  }
  return {
    scenario: tpl.id, label: tpl.label, code: tpl.code,
    current: applied, latest, behind: applied < latest, state: 'ok',
  };
}

/**
 * ⭐ 店主的店铺状态（**B3 自己的业务态**，⛔ 不改 `classifyShop` 的四态判定）。
 * · `initialized_no_scene` ＝ 已初始化但没选场景（老店待补填）。
 */
function shopSceneState(db) {
  const base = moduleconfig.classifyShop(db);   // ⛔ 只读调用
  const primary = activePrimary(db);
  const secondaries = activeSecondaries(db);
  const prof = db.prepare('SELECT category, business_type FROM merchant_profile WHERE id = 1').get();
  const hasCategory = !!(prof && String(prof.category || '').trim() !== '');
  const hasBusinessType = !!(prof && String(prof.business_type || '').trim() !== '');
  const scene = (base === 'initialized' && !primary)
    ? 'initialized_no_scene'
    : (primary ? 'has_primary' : base);
  return {
    base, scene, hasCategory, hasBusinessType,
    scenarioKey: primary ? primary.scenario_key : null,
    secondaries: secondaries.map((r) => String(r.scenario_key)),
  };
}

/**
 * ⭐ 「这个场景曾经带来过哪些模块」的提示用（设计稿 §7.2 回滚提示）。
 * ⛔ 回滚**不自动关任何模块** —— 这里只是告诉店主"当初这个场景带来了这些"。
 */
function describeSceneModules(scenarioKey) {
  const tpl = scenetpl.byId(scenarioKey);
  if (!tpl) return { scenarioKey: String(scenarioKey), label: '未知场景', modules: [], optional: [] };
  return {
    scenarioKey: tpl.id, label: tpl.label, code: tpl.code,
    modules: tpl.modules.slice(), optional: tpl.optional.slice(),
  };
}

/* ───────────────────────── 答案校验 ───────────────────────── */

/** 校验一个初始化答案（choice 型必须在选项里）。 */
function validateSceneAnswer(sceneKey, questionId, value) {
  const tpl = scenetpl.byId(sceneKey);
  if (!tpl) return { ok: false, error: 'E_UNKNOWN_SCENARIO' };
  const qq = (tpl.questions || []).find((x) => x.id === questionId);
  if (!qq) return { ok: false, error: 'E_UNKNOWN_QUESTION' };
  const raw = (value === null || value === undefined) ? '' : String(value).trim();
  if (!raw) {
    if (qq.required) return { ok: false, error: 'E_REQUIRED_EMPTY' };
    return { ok: true, value: '', empty: true };
  }
  if (qq.type === 'choice') {
    const opts = (qq.options || []).map((o) => String(o.value));
    if (!opts.includes(raw)) return { ok: false, error: 'E_ANSWER_INVALID' };
  }
  return { ok: true, value: raw, empty: false };
}

/* ───────────────────────── 写入（内部） ───────────────────────── */

/** 生成一个在同一 (scope, scenario_key) 下不重复的 chosen_at。 */
function uniqueStamp(db, scenarioKey) {
  let t = Date.now();
  for (;;) {
    const iso = new Date(t).toISOString();
    const row = db.prepare(
      'SELECT 1 FROM merchant_scenarios WHERE scope_id = ? AND scenario_key = ? AND chosen_at = ?'
    ).get(SCOPE, scenarioKey, iso);
    if (!row) return iso;
    t += 1;
  }
}

/** 校验「店主选的 optional 确实属于这个场景」。 */
function validateOptional(tpl, optional) {
  const sel = Array.isArray(optional) ? optional.map(String) : [];
  for (const id of sel) {
    if (!tpl.optional.map(String).includes(id)) {
      throw err('E_SELECTION_INVALID', `${id} 不属于场景 ${tpl.id} 的可选清单`);
    }
  }
  return sel;
}

/**
 * ⭐ 模块并集（**只加不减**）。
 * · 集合 ＝ 主/副场景默认 ∪ 店主选的可选 ∪ 店主手动开过的
 * · ⛔ **不关任何模块**（已开的永远开着 —— 只加不减）
 * · 依赖闭合用 B2 现成的 `checkDependencyClosure`（开与关都查）
 */
function enableUnionModules(db, sceneKeys, optionalMap) {
  const want = new Set();
  for (const k of sceneKeys) {
    const tpl = scenetpl.byId(k);
    for (const m of tpl.modules) want.add(m);
    for (const m of (optionalMap[k] || [])) want.add(m);
  }
  const rows = db.prepare('SELECT module_id, enabled FROM merchant_modules WHERE scope_id = ?').all(SCOPE);
  const enabledSet = new Set(rows.filter((r) => Number(r.enabled) === 1).map((r) => String(r.module_id)));
  const after = new Set([...enabledSet, ...want]);

  const closure = moduleconfig.checkDependencyClosure(after);
  if (!closure.ok) throw err('E_DEPENDENCY_NOT_CLOSED', `依赖不闭合：${closure.missing.join(', ')}`);

  const newlyEnabled = [];
  for (const id of want) {
    const row = rows.find((r) => String(r.module_id) === id);
    if (!row) throw err('E_MODULE_ROW_MISSING', `merchant_modules 缺行：${id}`);
    if (Number(row.enabled) !== 1) {
      db.prepare('UPDATE merchant_modules SET enabled = 1 WHERE module_id = ? AND scope_id = ?')
        .run(id, SCOPE);
      newlyEnabled.push(id);
    }
  }
  return { newlyEnabled, enabledSet: after };
}

/**
 * ⭐ 路径 B：模板默认文案 → 模块 `config`。
 * ⛔ 只对**本次新启用**的模块写（已有模块的 config 一个字节都不动）。
 * ⭐ 「店主 customized 优先」由 B2 的 `setModuleConfig(source='template')` 保证（⛔ 不覆盖店主改过的）。
 * ⚠️ 当前六个场景的 `copy` 都是空的（设计稿没给文案出处，⛔ 不自造）⇒ 实际不写任何东西。
 */
function writeSceneCopy(db, sceneKey, newlyEnabled) {
  const tpl = scenetpl.byId(sceneKey);
  const touched = [];
  for (const id of newlyEnabled) {
    const bag = (tpl.copy && tpl.copy[id]) || null;
    if (!bag || typeof bag !== 'object') continue;
    let wrote = false;
    for (const [k, v] of Object.entries(bag)) {
      moduleconfig.setModuleConfig(db, id, k, v, 'template');
      wrote = true;
    }
    if (wrote) touched.push(id);
  }
  return touched;
}

/**
 * ⭐ 路径 A：初始化答案 → `settings` 现有键。
 * ⛔ **绝不写模块 `config`**（那就是两处真相）。
 * ⛔ **只填空位**：settings 里已有值的一律不覆盖
 *   （设计稿 §3.3「⛔ 模板不得覆盖店主手改过的值」—— settings 没有 customized 标记，
 *    所以「已有值 ＝ 店主自己定过」是唯一可靠的判据）。
 * ⭐ 自动填初值：`recall_days`（S4 ＝ 服务周期 ⇒ 不自动填，得店主答）。
 */
function writeSceneAnswers(db, sceneKey, enabledSet, answers) {
  const tpl = scenetpl.byId(sceneKey);
  if (!tpl) throw err('E_UNKNOWN_SCENARIO', `未知场景 ${sceneKey}`);
  const given = (answers && typeof answers === 'object') ? answers : {};
  const questions = scenetpl.collectQuestions(tpl, enabledSet);
  const written = [];
  const skipped = [];
  const autofilled = [];

  for (const qq of questions) {
    const key = qq.key;
    const cur = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    const has = !!(cur && String(cur.value).trim() !== '');

    let value = given[key];
    let auto = false;
    if (value === undefined || value === null || String(value).trim() === '') {
      if (qq.autofill) { value = String(qq.autofill); auto = true; }
      else { skipped.push(`${key}:未答`); continue; }
    }
    if (qq.type === 'choice') {
      const opts = (qq.options || []).map((o) => String(o.value));
      if (!opts.includes(String(value))) {
        throw err('E_ANSWER_INVALID', `问题 ${qq.id} 的答案 ${value} 不在选项里`);
      }
    }
    // ⭐ 只填空位
    if (has) { skipped.push(`${key}:已有值不覆盖`); continue; }

    dbmod.setSetting(db, key, value);
    written.push(key);
    if (auto) autofilled.push(key);
  }
  return { written, skipped, autofilled };
}

/* ───────────────────────── 四个动作 ───────────────────────── */

/**
 * ⭐ 动作一：换主场景（老店首次选择走同一条路径 —— "首次并集"）。
 *
 * ⭐⭐ **同一事务里两步**（设计稿 §6 + 实施方案 §2.3）：
 *   ① 原主场景 `active → removed`（写 removed_at）
 *   ② 新主场景写入 `active primary`（写 chosen_at）
 * ⇒ 中间态（两个 active primary / 零个）**落不了库**：
 *   事务保证整体回滚 ＋ 部分唯一索引排除第二个 ＋ 失败即回滚。
 * ⭐ 测试只提供证据，不是保证本身。
 */
function switchPrimaryInner(db, payload) {
  const p = payload || {};
  const tpl = scenetpl.byId(p.scenarioKey);
  if (!tpl) throw err('E_UNKNOWN_SCENARIO', `未知场景 ${p.scenarioKey}`);
  const sel = validateOptional(tpl, p.optional);

  // ⭐ 这一层**不开事务** —— 事务由 switchPrimary / backfillShop 在外层统一管。
  //   （嵌套 BEGIN 会让 SQLite 直接报错：cannot start a transaction within a transaction）
  {
    const now = dbmod.nowIso();
    const prev = activePrimary(db);
    const summary = {
      action: 'switch_primary', scenarioKey: tpl.id,
      from: prev ? String(prev.scenario_key) : null,
      templateVersion: tpl.version,   // ⭐ 记下"这次应用的是模板第几版"
      modulesEnabled: [], configTouched: [], settingsWritten: [], settingsSkipped: [],
    };

    // ① 原主场景 → removed
    if (prev) {
      db.prepare(
        "UPDATE merchant_scenarios SET status = 'removed', removed_at = ? " +
        "WHERE scope_id = ? AND role = 'primary' AND status = 'active'"
      ).run(now, SCOPE);
    }

    // ② 新主场景写入
    const stamp = uniqueStamp(db, tpl.id);
    db.prepare(
      'INSERT INTO merchant_scenarios (scope_id, scenario_key, role, status, chosen_at, removed_at, template_version) ' +
      "VALUES (?, ?, 'primary', 'active', ?, NULL, ?)"
    ).run(SCOPE, tpl.id, stamp, tpl.version);

    // ③ 模块并集（只加不减）
    const mod = enableUnionModules(db, [tpl.id], { [tpl.id]: sel });
    summary.modulesEnabled = mod.newlyEnabled;
    summary.enabledSet = [...mod.enabledSet];

    // ④ 路径 B：模板默认文案（当前为空 ⇒ 实际不写）
    summary.configTouched = writeSceneCopy(db, tpl.id, mod.newlyEnabled);

    // ⑤ 路径 A：初始化答案 → settings（只填空位）
    const ans = writeSceneAnswers(db, tpl.id, mod.enabledSet, p.answers);
    summary.settingsWritten = ans.written;
    summary.settingsSkipped = ans.skipped;
    summary.settingsAutofilled = ans.autofilled;

    return summary;
  }
}

/**
 * ⭐ 动作一（对外）：换主场景 —— **同一事务里两步**（① 原主场景 `removed` ② 新主场景 `active`）。
 * ⭐ 事务在这里统一开/关：任何一步失败 ⇒ 整体回滚 ⇒ 中间态落不了库。
 */
function switchPrimary(db, payload) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const summary = switchPrimaryInner(db, payload);
    db.exec('COMMIT');
    return summary;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* 已经回滚了 */ }
    throw e;
  }
}

/**
 * ⭐ 动作二：加副场景。
 * · 场景表加一行；模块并集**只加不减**；⛔ 副场景不覆盖主场景的同模块配置。
 * · ⛔ 不动历史数据、不动已有模块的 config。
 *
 * ⭐⭐ 2026-12-17 返修：加了两道**业务闸**（都在同一事务里，被拒 ⇒ 整体回滚 ⇒ 库状态不变）：
 *   ① **主场景不得同时是副场景**（作者 2026-12-17 拍板）—— 不增加任何能力，只增加状态歧义；
 *   ② **副场景最多 `MAX_SECONDARIES` 个**（设计稿 §4.1：表结构不设死约束，上限是业务规则；
 *      此前**没有执行**，连加 3 个全部成功）。
 */
function addSecondary(db, payload) {
  const p = payload || {};
  const tpl = scenetpl.byId(p.scenarioKey);
  if (!tpl) throw err('E_UNKNOWN_SCENARIO', `未知场景 ${p.scenarioKey}`);
  const sel = validateOptional(tpl, p.optional);

  db.exec('BEGIN IMMEDIATE');
  try {
    const now = dbmod.nowIso();
    const exists = db.prepare(
      "SELECT 1 FROM merchant_scenarios WHERE scope_id = ? AND scenario_key = ? AND role = 'secondary' AND status = 'active'"
    ).get(SCOPE, tpl.id);
    if (exists) throw err('E_SCENE_DUPLICATE', `副场景 ${tpl.id} 已经在册`);

    // ⭐ 闸①：当前主场景不得再被加成副场景（作者 2026-12-17 拍板）
    const prim = activePrimary(db);
    if (prim && String(prim.scenario_key) === tpl.id) {
      throw err('E_SCENE_IS_PRIMARY', `当前主场景就是 ${tpl.id}，不能再加成副场景`);
    }

    // ⭐ 闸②：副场景最多两个（数的是**当前在册**的 active 副场景）
    const cnt = Number(db.prepare(
      "SELECT COUNT(*) c FROM merchant_scenarios WHERE scope_id = ? AND role = 'secondary' AND status = 'active'"
    ).get(SCOPE).c);
    if (cnt >= MAX_SECONDARIES) {
      throw err('E_SECONDARY_LIMIT', `副场景最多 ${MAX_SECONDARIES} 个（当前已有 ${cnt} 个）`);
    }

    const summary = {
      action: 'add_secondary', scenarioKey: tpl.id,
      templateVersion: tpl.version,
      modulesEnabled: [], configTouched: [], settingsWritten: [], settingsSkipped: [],
    };

    const stamp = uniqueStamp(db, tpl.id);
    db.prepare(
      'INSERT INTO merchant_scenarios (scope_id, scenario_key, role, status, chosen_at, removed_at, template_version) ' +
      "VALUES (?, ?, 'secondary', 'active', ?, NULL, ?)"
    ).run(SCOPE, tpl.id, stamp, tpl.version);

    const mod = enableUnionModules(db, [tpl.id], { [tpl.id]: sel });
    summary.modulesEnabled = mod.newlyEnabled;
    summary.enabledSet = [...mod.enabledSet];

    summary.configTouched = writeSceneCopy(db, tpl.id, mod.newlyEnabled);

    const ans = writeSceneAnswers(db, tpl.id, mod.enabledSet, p.answers);
    summary.settingsWritten = ans.written;
    summary.settingsSkipped = ans.skipped;

    db.exec('COMMIT');
    return summary;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* 已经回滚了 */ }
    throw e;
  }
}

/**
 * ⭐ 动作三：删副场景。
 * · **只删场景，⛔ 不动模块**（那模块可能店主自己在用、或另一个副场景也要）。
 * · 该行 `status → removed`，写 `removed_at`；⛔ 不删行（天然留痕、可回滚）。
 */
function removeSecondary(db, payload) {
  const p = payload || {};
  const key = String(p.scenarioKey || '');
  if (!key) throw err('E_SCENE_KEY', '缺 scenarioKey');

  db.exec('BEGIN IMMEDIATE');
  try {
    const now = dbmod.nowIso();
    const row = db.prepare(
      "SELECT scenario_key FROM merchant_scenarios WHERE scope_id = ? AND scenario_key = ? AND role = 'secondary' AND status = 'active'"
    ).get(SCOPE, key);
    if (!row) throw err('E_SCENE_NOT_FOUND', `没有在册的副场景：${key}`);

    db.prepare(
      "UPDATE merchant_scenarios SET status = 'removed', removed_at = ? " +
      "WHERE scope_id = ? AND scenario_key = ? AND role = 'secondary' AND status = 'active'"
    ).run(now, SCOPE, key);

    // ⭐ 回滚提示用：这个场景曾经带来过哪些模块（⛔ 不自动关任何模块）
    const hint = describeSceneModules(key);

    db.exec('COMMIT');
    return { action: 'remove_secondary', scenarioKey: key, modulesHint: hint, modulesEnabled: [], modulesDisabled: [] };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* 已经回滚了 */ }
    throw e;
  }
}

/**
 * ⭐ 动作四：重新初始化。
 * · ⛔ **不重跑整条初始化**；只重置**未被 customized 标记**的模板默认值
 *   （语义＝"回到模板默认，但保留你改过的"）。
 * · ⛔ 不动 `settings`（settings 没有 customized 标记；"只填空位"语义下没有可重置的默认值）。
 * · ⛔ 不动模块 enabled、不清空任何历史表。
 *
 * ⭐⭐ 2026-12-17 返修两处：
 *   ① **未知场景键必须给明确业务错误**（`E_UNKNOWN_SCENARIO`）——
 *      此前先读 `tpl.id` 再判空 ⇒ 抛普通 `TypeError: Cannot read properties of null`，
 *      把可预期的数据异常变成不明确的程序异常。
 *   ② **重新初始化 ＝ 店主明确"按最新模板再来一次"** ⇒ 把场景行的已应用版本推到当前模板版本
 *      （否则 B4 的"有新版"提示永远消不掉）。
 */
function reinitScene(db) {
  const primary = activePrimary(db);
  if (!primary) throw err('E_NO_PRIMARY_SCENE', '还没有主场景，没什么可重新初始化');
  const tpl = scenetpl.byId(primary.scenario_key);
  // ⭐ 先判 tpl：⛔ 不许让 null 往下走到 tpl.id 变成 TypeError
  if (!tpl) {
    throw err('E_UNKNOWN_SCENARIO', `库里的主场景键「${primary.scenario_key}」不在模板里（模板被删或键写错了）`);
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const applied = Number(primary.template_version);
    const summary = {
      action: 'reinit', scenarioKey: tpl.id, configTouched: [], settingsWritten: [],
      versionFrom: (Number.isInteger(applied) && applied >= 1) ? applied : null,
      versionTo: tpl.version,
    };
    for (const id of tpl.modules) {
      const bag = (tpl.copy && tpl.copy[id]) || null;
      if (!bag || typeof bag !== 'object') continue;
      for (const [k, v] of Object.entries(bag)) {
        moduleconfig.setModuleConfig(db, id, k, v, 'template');  // customized 优先 ⇒ 店主改过的保留
      }
      summary.configTouched.push(id);
    }

    // ⭐ 已应用版本推到当前模板版本（⭐ 只动这一列，⛔ 不动 status / chosen_at）
    db.prepare(
      "UPDATE merchant_scenarios SET template_version = ? " +
      "WHERE scope_id = ? AND role = 'primary' AND status = 'active'"
    ).run(tpl.version, SCOPE);

    // 🔶 只读提示（本轮返修新增，**作者未逐字拍板，可删**）：
    //   reinit ⛔ 不动 settings（已定纪律），所以"最新版模板要问、但店里还没值"的题不会被自动补。
    //   这里只把它们**列出来**给 B4 提示店主，⛔ 一个字节都不写。
    const enRows = db.prepare('SELECT module_id FROM merchant_modules WHERE scope_id = ? AND enabled = 1').all(SCOPE);
    const en = new Set(enRows.map((r) => String(r.module_id)));
    summary.unansweredQuestions = scenetpl.collectQuestions(tpl, en)
      .filter((qq) => {
        const cur = db.prepare('SELECT value FROM settings WHERE key = ?').get(qq.key);
        return !(cur && String(cur.value).trim() !== '');
      })
      .map((qq) => qq.key);

    db.exec('COMMIT');
    return summary;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* 已经回滚了 */ }
    throw e;
  }
}

/**
 * ⭐⭐ 场景变更统一入口。四个动作共用它。
 * @param {object} db
 * @param {'switch_primary'|'add_secondary'|'remove_secondary'|'reinit'} action
 * @param {object} payload
 */
function applyScenarioChange(db, action, payload) {
  switch (action) {
    case 'switch_primary': return switchPrimary(db, payload);
    case 'add_secondary': return addSecondary(db, payload);
    case 'remove_secondary': return removeSecondary(db, payload);
    case 'reinit': return reinitScene(db, payload);
    default: throw err('E_SCENE_ACTION', `未知动作 ${action}`);
  }
}

/* ───────────────────────── 老店补填 ───────────────────────── */

/** 行业大类八个键（设计稿 §5.1，作者 2026-12-17 拍板）。 */
const CATEGORY_KEYS = [
  'food_service', 'drinks', 'bakery', 'retail',
  'beauty_service', 'repair_service', 'daily_service', 'other',
];

/**
 * ⭐⭐⭐ 老店补填（**一次性流程**，设计稿 §6.3）。
 *
 * ⛔⛔ **绝不走 `applyTemplate`** —— 补填**只能走 `applyScenarioChange`** 的"首次并集"路径。
 *    （2026-12-17 更正注释：老店在 `classifyShop` 眼里是 **`initialized`**，⛔ 不是 `legacy`。
 *     `applyTemplate` 拒绝它的**真实**原因是两条：
 *       ① 场景键根本不是行业 id ⇒ `applyTemplate` 直接不认；
 *       ② 已初始化的店不许换行业（老店 `industry='food'`）⇒ 传别的行业也会被拒。
 *     见 scene-smoke.js §9 的两条断言。）
 * ⛔ 补填**不动历史数据、不动已有模块、不重置配置**。
 */
function backfillShop(db, payload) {
  const p = payload || {};
  const category = String(p.category || '').trim();
  const businessType = String(p.businessType || '').trim();
  if (!CATEGORY_KEYS.includes(category)) {
    throw err('E_CATEGORY_INVALID', `行业大类必须是八个键之一：${CATEGORY_KEYS.join(' / ')}`);
  }
  if (!businessType) throw err('E_BUSINESS_TYPE_EMPTY', '具体经营类型不能为空（可手填）');
  if (!p.scenarioKey) throw err('E_SCENE_KEY', '补填必须选主场景');

  const state = shopSceneState(db);
  if (state.base !== 'initialized') {
    throw err('E_SHOP_NOT_BACKFILLABLE', `只有已初始化的店能补填（当前 ${state.base}）`);
  }
  if (state.scene === 'has_primary') {
    throw err('E_SCENE_ALREADY_SET', '这家店已经有主场景了，走换主场景而不是补填');
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const summary = {
      action: 'backfill', category, businessType,
      categoryWritten: false, businessTypeWritten: false,
      modulesEnabled: [], configTouched: [], settingsWritten: [],
    };

    // 补大类 / 具体经营类型（只填空位，不覆盖）
    const prof = db.prepare('SELECT category, business_type FROM merchant_profile WHERE id = 1').get();
    if (!prof || !String(prof.category || '').trim()) {
      db.prepare("UPDATE merchant_profile SET category = ? WHERE id = 1").run(category);
      summary.categoryWritten = true;
    }
    if (!prof || !String(prof.business_type || '').trim()) {
      db.prepare("UPDATE merchant_profile SET business_type = ? WHERE id = 1").run(businessType);
      summary.businessTypeWritten = true;
    }

    // ⭐ 走「首次并集」路径（= switch_primary，当前没有主场景 ⇒ 不做 removed 那一步）
    const inner = switchPrimaryInner(db, {
      scenarioKey: p.scenarioKey, optional: p.optional || [], answers: p.answers || {},
    });
    summary.modulesEnabled = inner.modulesEnabled;
    summary.configTouched = inner.configTouched;
    summary.settingsWritten = inner.settingsWritten;
    summary.scenarioKey = inner.scenarioKey;

    db.exec('COMMIT');
    return summary;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* 已经回滚了 */ }
    throw e;
  }
}

module.exports = {
  SCOPE, CATEGORY_KEYS, MAX_SECONDARIES,
  compareScene, applyScenarioChange, backfillShop, shopSceneState,
  writeSceneAnswers, validateSceneAnswer, describeSceneModules,
  readScenarios, activePrimary, activeSecondaries,
  // 供测试与将来 B4 复用
  enableUnionModules, writeSceneCopy,
};
