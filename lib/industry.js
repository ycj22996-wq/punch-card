'use strict';

/**
 * B2 行业模板定义（v0.38.0）
 *
 * ⭐ 模板**只能**配三样：模块组合、默认文案、初始化问题。
 * ⛔ 不做行业专属字段 / 流程 / 页面；⛔ 不引入新表、不升 schema（保持 13）。
 *
 * ⚠️⚠️ 六行业模块组合**尚未固化**（作者 2026-12-16 第二轮拍板第 6 条：暂不固化）。
 *   因此这里先落**占位内容**：每个模板只启用依赖根 `membership`，
 *   optional / copy / questions 全空。机制与校验按设计实现，
 *   将来确认组合后**只改这个文件的数据**，不动任何逻辑。
 *   ⛔ 不要把未经确认的初稿组合写进来。
 */

const modules = require('./modules');

const TEMPLATES = [
  { id: 'food', labelKey: 'ind_food_title', version: 1, modules: ['membership'], optional: [], copy: {}, questions: [] },
  { id: 'cafe', labelKey: 'ind_cafe_title', version: 1, modules: ['membership'], optional: [], copy: {}, questions: [] },
  { id: 'retail', labelKey: 'ind_retail_title', version: 1, modules: ['membership'], optional: [], copy: {}, questions: [] },
  { id: 'beauty', labelKey: 'ind_beauty_title', version: 1, modules: ['membership'], optional: [], copy: {}, questions: [] },
  { id: 'repair', labelKey: 'ind_repair_title', version: 1, modules: ['membership'], optional: [], copy: {}, questions: [] },
  { id: 'other', labelKey: 'ind_other_title', version: 1, modules: ['membership'], optional: [], copy: {}, questions: [] },
];

/** 模板 id 全集 —— 与 merchant_profile.industry 的取值域（除 'unspecified'）一致。 */
const INDUSTRY_IDS = TEMPLATES.map((t) => t.id);

function byId(id) {
  return TEMPLATES.find((t) => t.id === String(id)) || null;
}

/**
 * 静态校验（11 条）。**不抛错**，收集全部错误后返回。
 * 加载时会整体跑一遍，不过就报错（见文件末尾）。
 */
function validateTemplate(tpl) {
  const errors = [];
  const E = (code, msg) => errors.push(`${code}: ${msg}`);

  if (!tpl || typeof tpl !== 'object' || Array.isArray(tpl)) {
    E('E_TPL_SHAPE', '模板必须是对象');
    return { ok: false, errors };
  }

  // ⑩ version
  if (!Number.isInteger(tpl.version) || tpl.version < 1) {
    E('E_TPL_VERSION', `version 必须是 ≥1 的整数（实际 ${JSON.stringify(tpl.version)}）`);
  }
  if (typeof tpl.id !== 'string' || !tpl.id) E('E_TPL_ID', '模板必须有 id');
  if (typeof tpl.labelKey !== 'string' || !tpl.labelKey) E('E_TPL_LABEL', '模板必须有 labelKey');

  if (!Array.isArray(tpl.modules)) E('E_TPL_SHAPE', 'modules 必须是数组');
  if (!Array.isArray(tpl.optional)) E('E_TPL_SHAPE', 'optional 必须是数组');
  const mods = Array.isArray(tpl.modules) ? tpl.modules.map(String) : [];
  const opts = Array.isArray(tpl.optional) ? tpl.optional.map(String) : [];

  // ① 只能引用在用模块（⛔ 不许 planned）
  const activeIds = new Set(modules.active().map((m) => m.id));
  const plannedIds = new Set(modules.planned().map((m) => m.id));
  for (const id of [...mods, ...opts]) {
    if (plannedIds.has(id)) E('E_TPL_PLANNED', `不许引用预留模块 ${id}`);
    else if (!activeIds.has(id)) E('E_TPL_UNKNOWN_MODULE', `未知模块 ${id}`);
  }

  // ② modules ∩ optional = ∅
  for (const id of mods) {
    if (opts.includes(id)) E('E_TPL_OVERLAP', `模块 ${id} 同时出现在 modules 和 optional`);
  }

  // ④ 依赖根必须在默认启用里（⛔ 不许放进 optional）
  if (!mods.includes('membership')) {
    E('E_TPL_NO_MEMBERSHIP', 'membership 必须出现在 modules（默认启用），不许放进 optional');
  }

  // ③ 默认集合依赖闭合（⛔ 不自动补齐）
  for (const id of mods) {
    const m = modules.byId(id);
    if (!m) continue;
    for (const dep of m.dependsOn || []) {
      if (!mods.includes(String(dep))) {
        E('E_TPL_DEP', `默认模块 ${id} 依赖 ${dep}，但 ${dep} 不在 modules 里`);
      }
    }
  }

  // ⑤⑥⑦ copy
  const copyKeys = new Set();
  if (tpl.copy !== undefined && (tpl.copy === null || typeof tpl.copy !== 'object' || Array.isArray(tpl.copy))) {
    E('E_TPL_SHAPE', 'copy 必须是对象');
  }
  const copy = (tpl.copy && typeof tpl.copy === 'object' && !Array.isArray(tpl.copy)) ? tpl.copy : {};
  for (const [mid, bag] of Object.entries(copy)) {
    if (!mods.includes(mid) && !opts.includes(mid)) {
      E('E_TPL_COPY_MODULE', `copy 指向未启用的模块 ${mid}`);
    }
    const m = modules.byId(mid);
    if (!bag || typeof bag !== 'object' || Array.isArray(bag)) {
      E('E_TPL_SHAPE', `copy.${mid} 必须是对象`);
      continue;
    }
    for (const k of Object.keys(bag)) {
      copyKeys.add(k);
      if (!k.startsWith(`${mid}_`)) E('E_TPL_KEY_PREFIX', `模板键 ${k} 必须以 ${mid}_ 开头`);
      if (m && (m.configKeys || []).includes(k)) {
        E('E_TPL_KEY_SETTINGS', `模板键 ${k} 与 ${mid} 的 settings 键同名（⛔ 不造第二处真相）`);
      }
    }
  }

  // ⑨ questions
  const qKeys = new Set();
  const qIds = new Set();
  if (!Array.isArray(tpl.questions)) E('E_TPL_SHAPE', 'questions 必须是数组');
  const questions = Array.isArray(tpl.questions) ? tpl.questions : [];
  for (const q of questions) {
    if (!q || typeof q !== 'object' || Array.isArray(q)) {
      E('E_TPL_SHAPE', '问题必须是对象');
      continue;
    }
    if (typeof q.id !== 'string' || !q.id) E('E_TPL_Q_ID', '问题必须有 id');
    else if (qIds.has(q.id)) E('E_TPL_Q_DUP', `问题 id 重复：${q.id}`);
    else qIds.add(q.id);

    const mid = String(q.moduleId == null ? '' : q.moduleId);
    if (!mods.includes(mid) && !opts.includes(mid)) {
      E('E_TPL_Q_MODULE', `问题 ${q.id} 指向未启用的模块 ${mid}`);
    }
    if (typeof q.key !== 'string' || !q.key) {
      E('E_TPL_Q_KEY', `问题 ${q.id} 缺 key`);
    } else {
      if (qKeys.has(q.key)) E('E_TPL_Q_KEY_DUP', `问题键重复：${q.key}`);
      qKeys.add(q.key);
      if (mid && !q.key.startsWith(`${mid}_`)) {
        E('E_TPL_KEY_PREFIX', `模板键 ${q.key} 必须以 ${mid}_ 开头`);
      }
      const m = modules.byId(mid);
      if (m && (m.configKeys || []).includes(q.key)) {
        E('E_TPL_KEY_SETTINGS', `模板键 ${q.key} 与 ${mid} 的 settings 键同名（⛔ 不造第二处真相）`);
      }
    }

    if (q.type !== 'text' && q.type !== 'choice') {
      E('E_TPL_Q_TYPE', `问题 ${q.id} 的 type 只能是 text / choice`);
    }
    if (q.type === 'choice') {
      const os = Array.isArray(q.options) ? q.options : [];
      if (os.length === 0) E('E_TPL_Q_OPTIONS', `choice 问题 ${q.id} 必须有非空 options`);
      const seen = new Set();
      for (const o of os) {
        if (!o || typeof o !== 'object' || typeof o.value !== 'string' || !o.value) {
          E('E_TPL_Q_OPTIONS', `choice 问题 ${q.id} 的选项必须带非空 value`);
        } else if (seen.has(o.value)) {
          E('E_TPL_Q_OPTIONS', `choice 问题 ${q.id} 的 value 重复：${o.value}`);
        } else {
          seen.add(o.value);
        }
      }
    }
  }

  // ⑧ copy 键 ∩ questions 键 = ∅（两者都写进同一个 config.values）
  for (const k of qKeys) {
    if (copyKeys.has(k)) E('E_TPL_KEY_CLASH', `键 ${k} 同时出现在 copy 和 questions`);
  }

  return { ok: errors.length === 0, errors };
}

/* ── 加载时整体校验：不过就报错（设计 §3.2「加载时校验，不过就报错」） ── */
(function validateAllAtLoad() {
  const errs = [];
  const seen = new Set();
  for (const t of TEMPLATES) {
    const r = validateTemplate(t);
    if (!r.ok) for (const e of r.errors) errs.push(`[${t && t.id}] ${e}`);
    if (t && seen.has(t.id)) errs.push(`[${t.id}] 模板 id 重复`);
    if (t) seen.add(t.id);
  }
  if (errs.length) {
    throw new Error('industry.js 模板静态校验失败：\n' + errs.join('\n'));
  }
})();

module.exports = { TEMPLATES, INDUSTRY_IDS, byId, validateTemplate };
