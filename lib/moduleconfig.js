'use strict';

/**
 * B2 模板机制的库层函数（v0.38.0）
 *
 * 范围：校验 / 判定 / 写入 / 套用 / 比较 / 答案校验 / 受约束的启用开关。
 * ⛔ 不改任何页面、⛔ 不提供任何入口、⛔ 不新增表、⛔ 不升 schema。
 * ⛔ 调用方（B3 / B4）不得绕过这里的函数直接改三张表。
 *
 * 纪律：
 *   ① 老店与任何判不准的异常状态 ⇒ 一律 legacy，禁止套用。
 *   ② 已初始化的商户 ⇒ 不许切换行业。
 *   ③ 商户自定义优先：customized 里的键，模板默认值不覆盖。
 *   ④ 废弃键（values 有、当前模板没有）⇒ 保留不动、不阻塞、不算有效配置。
 *   ⑤ config 解析失败 ⇒ 抛错、拒绝写入、保留原始；日志不含原始内容。
 *   ⑥ 任何写入路径都 ⛔ 不动 merchant_modules.enabled_at。
 */

const crypto = require('node:crypto');
const modules = require('./modules');
const industry = require('./industry');
const dbmod = require('./db');

const SCOPE = 'default';
const STEPS = ['industry', 'template', 'modules', 'settings', 'workbench'];

function err(code, msg) {
  const e = new Error(`${code}: ${msg}`);
  e.code = code;
  return e;
}

/** 损坏日志：只记 module_id、错误类型、长度、摘要前 8 位；⛔ 绝不记原始内容。 */
function logCorrupt(moduleId, raw, cause) {
  const sha8 = crypto.createHash('sha256').update(String(raw), 'utf8').digest('hex').slice(0, 8);
  const type = cause && cause.name ? cause.name : 'Error';
  console.error(`[moduleconfig] config 损坏：module=${moduleId} type=${type} len=${String(raw).length} sha8=${sha8}`);
}

/* ───────────────────────── 依赖闭合（纯函数） ───────────────────────── */

/**
 * 启用集合里每个模块的 dependsOn 都必须在集合里。
 * @param {Iterable<string>} enabledIds
 * @param {(id:string)=>object|null} depResolver 默认用 modules.byId；测试可传假 resolver
 */
function checkDependencyClosure(enabledIds, depResolver = modules.byId) {
  const set = new Set(Array.from(enabledIds, (x) => String(x)));
  const missing = [];
  for (const id of set) {
    const m = depResolver(id);
    if (!m) { missing.push(`${id}（未知模块）`); continue; }
    for (const dep of (m.dependsOn || [])) {
      if (!set.has(String(dep))) missing.push(`${id} → ${dep}`);
    }
  }
  return { ok: missing.length === 0, missing };
}

/* ───────────────────────── 判定（只读） ───────────────────────── */

/**
 * 四态判定。读取失败 ⇒ 抛错（调用方拿不到结果，套用不会发生）。
 * 缺失 / 无法解析 / 互相矛盾 ⇒ 一律 legacy。
 */
function classifyShop(db) {
  // 读取失败不捕获：表缺失或 SQL 报错直接抛出去
  const profs = db.prepare(
    'SELECT industry, template_version, chosen_at, template_applied_at FROM merchant_profile'
  ).all();
  if (profs.length !== 1) return 'legacy';
  const p = profs[0];

  const ind = String(p.industry == null ? '' : p.industry);
  const ver = Number(p.template_version);
  const chosenAt = p.chosen_at == null ? null : String(p.chosen_at);
  const appliedAt = p.template_applied_at == null ? null : String(p.template_applied_at);

  // profile 自洽性：只有两种合法形态
  const profileInitial = ind === 'unspecified' && ver === 0 && chosenAt === null && appliedAt === null;
  const profileInitialized = industry.INDUSTRY_IDS.includes(ind)
    && Number.isInteger(ver) && ver >= 1 && chosenAt !== null && appliedAt !== null;
  if (!profileInitial && !profileInitialized) return 'legacy'; // 未知行业 / 字段矛盾

  // init_progress 结构
  const steps = db.prepare('SELECT step, done_at FROM init_progress WHERE scope_id = ?').all(SCOPE);
  if (steps.length === 0) return 'legacy';
  if (steps.length !== STEPS.length) return 'legacy';
  const stepNames = steps.map((r) => String(r.step)).sort();
  if (JSON.stringify(stepNames) !== JSON.stringify(STEPS.slice().sort())) return 'legacy';

  const times = [];
  for (const r of steps) {
    const raw = r.done_at == null ? '' : String(r.done_at).trim();
    if (!raw) return 'legacy';
    const t = Date.parse(raw);
    if (!Number.isFinite(t)) return 'legacy';
    times.push(t);
  }
  const earliest = Math.min(...times);

  // setup_at
  const srow = db.prepare("SELECT value FROM settings WHERE key = 'setup_at'").get();
  const setupRaw = srow && srow.value != null ? String(srow.value).trim() : '';
  if (!setupRaw) return 'fresh_uninitialized';
  const setupAt = Date.parse(setupRaw);
  if (!Number.isFinite(setupAt)) return 'legacy';

  if (setupAt < earliest) return 'legacy';
  if (setupAt === earliest) return 'legacy';
  return profileInitial ? 'fresh_ready' : 'initialized';
}

/* ───────────────────────── config 读写 ───────────────────────── */

function readConfigRow(db, moduleId) {
  const row = db.prepare(
    'SELECT config FROM merchant_modules WHERE module_id = ? AND scope_id = ?'
  ).get(moduleId, SCOPE);
  if (!row) throw err('E_MODULE_ROW_MISSING', `merchant_modules 缺行：${moduleId}`);
  return row;
}

/** 解析 config；解析失败或结构不对 ⇒ 抛 E_CONFIG_CORRUPT（⛔ 不写、⛔ 不重建）。 */
function readConfig(db, moduleId) {
  const row = readConfigRow(db, moduleId);
  const raw = row.config == null ? '' : String(row.config);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    logCorrupt(moduleId, raw, e);
    throw err('E_CONFIG_CORRUPT', `config 无法解析：${moduleId}`);
  }
  const shapeOk = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    && parsed.values && typeof parsed.values === 'object' && !Array.isArray(parsed.values)
    && Array.isArray(parsed.customized);
  if (!shapeOk) {
    logCorrupt(moduleId, raw, new Error('结构不是 {values:{},customized:[]}'));
    throw err('E_CONFIG_CORRUPT', `config 结构不对：${moduleId}`);
  }
  return { raw, cfg: { values: { ...parsed.values }, customized: parsed.customized.map(String) } };
}

function writeConfig(db, moduleId, out, rawBefore) {
  const text = JSON.stringify(out);
  if (text === rawBefore) return false; // 幂等：内容没变就不写
  db.prepare('UPDATE merchant_modules SET config = ? WHERE module_id = ? AND scope_id = ?')
    .run(text, moduleId, SCOPE);
  return true;
}

/**
 * 写一个模板键。
 * - 空值（null / undefined / 空白串）⇒ 删除键（values 与 customized 同时移除）。
 * - source='shop' ⇒ 进 customized；source='template' ⇒ 不进。
 * - source='template' 且键已在 customized ⇒ **不覆盖**（商户自定义优先）。
 */
function setModuleConfig(db, moduleId, key, value, source) {
  const m = modules.byId(moduleId);
  if (!m) throw err('E_UNKNOWN_MODULE', `未知模块 ${moduleId}`);
  if (m.status !== 'active') throw err('E_MODULE_NOT_ACTIVE', `不许写入预留模块 ${moduleId}`);
  if (typeof key !== 'string' || !key) throw err('E_KEY', 'key 必须是非空字符串');
  if (source !== 'template' && source !== 'shop') {
    throw err('E_SOURCE', "source 只能是 'template' / 'shop'");
  }

  const { raw, cfg } = readConfig(db, moduleId);
  const values = { ...cfg.values };
  const cust = new Set(cfg.customized);

  const isEmpty = value === null || value === undefined
    || (typeof value === 'string' && value.trim() === '');

  if (isEmpty) {
    delete values[key];
    cust.delete(key);
  } else {
    if (source === 'template' && cust.has(key)) {
      return { values, customized: [...cust] }; // 商户自定义优先，⛔ 不覆盖
    }
    values[key] = typeof value === 'string' ? value : String(value);
    if (source === 'shop') cust.add(key);
  }

  const out = { values, customized: [...cust] };
  writeConfig(db, moduleId, out, raw);
  return out;
}

/* ───────────────────────── 答案校验（纯函数） ───────────────────────── */

function validateAnswer(templateId, questionId, value) {
  const tpl = industry.byId(templateId);
  if (!tpl) return { ok: false, error: 'E_UNKNOWN_TEMPLATE' };
  const q = (tpl.questions || []).find((x) => x.id === questionId);
  if (!q) return { ok: false, error: 'E_UNKNOWN_QUESTION' };

  const raw = (value === null || value === undefined) ? '' : String(value).trim();
  if (!raw) {
    if (q.required) return { ok: false, error: 'E_REQUIRED_EMPTY' };
    return { ok: true, value: '', empty: true };
  }
  if (q.type === 'choice') {
    const opts = (q.options || []).map((o) => String(o.value));
    if (!opts.includes(raw)) return { ok: false, error: 'E_ANSWER_INVALID' };
  }
  return { ok: true, value: raw, empty: false };
}

/* ───────────────────────── 套用 ───────────────────────── */

function applyTemplate(db, industryId, selection = { optional: [] }) {
  const tpl = industry.byId(industryId);
  if (!tpl) throw err('E_UNKNOWN_INDUSTRY', `未知行业 ${industryId}`);

  const state = classifyShop(db);
  if (state === 'legacy' || state === 'fresh_uninitialized') {
    throw err('E_SHOP_NOT_INITIALIZABLE', `当前店铺状态 ${state} 禁止套用模板`);
  }

  const prof = db.prepare(
    'SELECT industry, template_version FROM merchant_profile'
  ).get();
  const curIndustry = String(prof.industry);
  const curVersion = Number(prof.template_version);

  if (state === 'initialized' && curIndustry !== tpl.id) {
    throw err('E_INDUSTRY_SWITCH_NOT_ALLOWED', `已初始化商户不许切换行业：${curIndustry} → ${tpl.id}`);
  }
  const mode = state === 'initialized' ? 'upgrade' : 'first';

  const sel = (selection && Array.isArray(selection.optional)) ? selection.optional.map(String) : [];
  for (const id of sel) {
    if (!tpl.optional.map(String).includes(id)) {
      throw err('E_SELECTION_INVALID', `${id} 不属于模板 ${tpl.id} 的 optional`);
    }
  }

  const enabledSet = new Set([...tpl.modules.map(String), ...sel]);
  const closure = checkDependencyClosure(enabledSet);
  if (!closure.ok) throw err('E_DEPENDENCY_NOT_CLOSED', `依赖不闭合：${closure.missing.join(', ')}`);

  // 模板涉及的模块必须有行（⛔ 不自动 INSERT）
  const rowStmt = db.prepare('SELECT enabled FROM merchant_modules WHERE module_id = ? AND scope_id = ?');
  for (const id of [...tpl.modules.map(String), ...tpl.optional.map(String)]) {
    if (!rowStmt.get(id, SCOPE)) throw err('E_MODULE_ROW_MISSING', `merchant_modules 缺行：${id}`);
  }

  const summary = {
    mode, industry: tpl.id, version: tpl.version,
    enabled: [], configTouched: [], keysWritten: [], orphansCleaned: [], enabledChanged: [],
  };

  db.exec('BEGIN IMMEDIATE');
  try {
    if (mode === 'first') {
      // 减法：所有行按启用集合重写（未列入模板 ⇒ 0）
      const rows = db.prepare('SELECT module_id, enabled FROM merchant_modules WHERE scope_id = ?').all(SCOPE);
      const upd = db.prepare('UPDATE merchant_modules SET enabled = ? WHERE module_id = ? AND scope_id = ?');
      for (const r of rows) {
        const want = enabledSet.has(String(r.module_id)) ? 1 : 0;
        if (Number(r.enabled) !== want) {
          upd.run(want, r.module_id, SCOPE);
          summary.enabledChanged.push(String(r.module_id));
        }
      }
      summary.enabled = [...enabledSet];
    } else {
      const cur = db.prepare('SELECT module_id FROM merchant_modules WHERE scope_id = ? AND enabled = 1').all(SCOPE);
      summary.enabled = cur.map((r) => String(r.module_id));
    }

    // 逐键套用 copy：首次＝启用集合；升级＝模板涉及的模块里当前 enabled=1 的
    const targets = mode === 'first'
      ? [...enabledSet]
      : [...tpl.modules.map(String), ...tpl.optional.map(String)]
        .filter((id) => { const r = rowStmt.get(id, SCOPE); return r && Number(r.enabled) === 1; });

    for (const id of targets) {
      const { raw, cfg } = readConfig(db, id); // 损坏 ⇒ 抛错 ⇒ 整体回滚
      const cust = new Set(cfg.customized);
      const values = { ...cfg.values };

      // 孤儿键自愈：customized 指向 values 里不存在的键 ⇒ 清掉键名
      for (const k of [...cust]) {
        if (!Object.prototype.hasOwnProperty.call(values, k)) {
          cust.delete(k);
          summary.orphansCleaned.push(`${id}.${k}`);
        }
      }

      const bag = (tpl.copy && tpl.copy[id]) || null;
      if (bag && typeof bag === 'object') {
        for (const [k, v] of Object.entries(bag)) {
          if (cust.has(k)) continue; // 商户自定义优先，⛔ 不覆盖
          values[k] = typeof v === 'string' ? v : String(v);
          summary.keysWritten.push(`${id}.${k}`);
        }
      }

      // 废弃键（values 有、当前模板没有）⇒ 不动
      if (writeConfig(db, id, { values, customized: [...cust] }, raw)) {
        summary.configTouched.push(id);
      }
    }

    // merchant_profile：只写该写的
    const now = dbmod.nowIso();
    if (mode === 'first') {
      db.prepare(
        'UPDATE merchant_profile SET industry = ?, template_version = ?, chosen_at = ?, template_applied_at = ? WHERE id = 1'
      ).run(tpl.id, tpl.version, now, now);
      summary.profileWritten = true;
    } else if (curVersion !== tpl.version || curIndustry !== tpl.id) {
      db.prepare(
        'UPDATE merchant_profile SET industry = ?, template_version = ?, template_applied_at = ? WHERE id = 1'
      ).run(tpl.id, tpl.version, now);
      summary.profileWritten = true;
    } else {
      summary.profileWritten = false; // 幂等：一个字节都不写
    }

    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* 已经回滚了 */ }
    throw e;
  }
  return summary;
}

/* ───────────────────────── 比较（只读） ───────────────────────── */

/**
 * 行业与 current 只读 merchant_profile；latest 读模板定义；
 * 是否 legacy 由 classifyShop 判定（它会间接读 settings / init_progress）。
 * ⛔ 函数体内不直接读那三处。legacy ⇒ behind=false。
 */
function compareTemplate(db) {
  const state = classifyShop(db);
  const prof = db.prepare('SELECT industry, template_version FROM merchant_profile').get();
  const ind = String(prof.industry);
  const current = Number(prof.template_version);
  const tpl = industry.byId(ind);

  if (state === 'legacy') return { industry: ind, current, latest: tpl ? tpl.version : null, behind: false };
  if (ind === 'unspecified') return { industry: ind, current, latest: null, behind: false };
  if (!tpl) {
    console.error(`[moduleconfig] 未知行业，compareTemplate 不猜：${ind}`);
    return { industry: ind, current, latest: null, behind: false };
  }
  return { industry: ind, current, latest: tpl.version, behind: current < tpl.version };
}

/* ───────────────────────── 受约束的启用开关 ───────────────────────── */

/**
 * 只改 enabled。⛔ 不写 config、⛔ 不动 enabled_at、⛔ 不动历史数据表。
 * 改完之后启用集合必须依赖闭合（开启与关闭都查），⛔ 不自动开启依赖。
 * ⛔ 不许启用 planned 模块；缺行报错。
 * ⛔ B2 不提供任何入口 —— 调用方必须先拿到商户的明确选择。
 */
function setModuleEnabled(db, moduleId, enabled) {
  const m = modules.byId(moduleId);
  if (!m) throw err('E_UNKNOWN_MODULE', `未知模块 ${moduleId}`);
  if (m.status !== 'active') throw err('E_MODULE_NOT_ACTIVE', `不许启用预留模块 ${moduleId}`);

  const row = db.prepare('SELECT enabled FROM merchant_modules WHERE module_id = ? AND scope_id = ?')
    .get(moduleId, SCOPE);
  if (!row) throw err('E_MODULE_ROW_MISSING', `merchant_modules 缺行：${moduleId}`);

  const want = enabled ? 1 : 0;
  const rows = db.prepare('SELECT module_id, enabled FROM merchant_modules WHERE scope_id = ?').all(SCOPE);
  const after = new Set(rows.filter((r) => Number(r.enabled) === 1).map((r) => String(r.module_id)));
  if (want === 1) after.add(String(moduleId)); else after.delete(String(moduleId));

  const closure = checkDependencyClosure(after);
  if (!closure.ok) throw err('E_DEPENDENCY_NOT_CLOSED', `依赖不闭合：${closure.missing.join(', ')}`);

  if (Number(row.enabled) !== want) {
    db.prepare('UPDATE merchant_modules SET enabled = ? WHERE module_id = ? AND scope_id = ?')
      .run(want, moduleId, SCOPE);
  }
  return { moduleId: String(moduleId), enabled: want };
}

module.exports = {
  checkDependencyClosure, classifyShop, setModuleConfig, applyTemplate,
  compareTemplate, validateAnswer, setModuleEnabled,
};
