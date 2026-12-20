'use strict';

/**
 * B3 · 六经营场景模板（v0.39.0 · 2026-12-17）
 *
 * 依据：《B3-产品与架构设计-2026-12-17.md》v0.7 §3（组合表 v1 ＋ 默认集推导规则 R1–R4）
 *      ＋《B3-实施方案与范围约束-2026-12-17.md》v0.2.1 §3.1（逐键映射表）。
 *
 * ⛔ 本文件**只声明**，不执行任何行为：不写库、不改页面、不改任何既有模块、不改任何既有函数。
 * ⭐ 模板**只配三样**（照 `industry.js` 的老规矩）：模块组合、默认文案(copy)、初始化问题(questions)。
 * ⛔ 不做行业专属字段 / 流程 / 页面；⛔ 不引入新表（表在 db.js）。
 *
 * ─────────────────────────────────────────────────────────────
 * ⭐ 场景键（模板键）＝ 作者 2026-12-16 23:31 拍板的取值域，**逐字使用**：
 *      高频日常／高频规律／中频补充／周期服务／低频计划／低频高价值。
 *   · ⛔ 现有六个行业 id（food/cafe/…）**不作模板键**。
 *   · ⛔ **不自造英文 slug 当键** —— 取值域是拍板定的，改键名会让已落库的
 *     `merchant_scenarios.scenario_key` 与拍板记录对不上。
 *   · `code` 字段用设计稿里的 S1–S6 标号，**只作日志与调试用，不入库**。
 * ─────────────────────────────────────────────────────────────
 *
 * ⚠️⚠️ **实施时发现的设计缺口（记录在此，别顺手改掉）**：
 *   「schema 13 → 14」这一步如果推进 `settings.schema_version`，
 *   `scripts/smoke.js` 里有**四条老断言钉死 schema_version === '13'**
 *   （§50 / §61 / §74 / §75），而纪律⑥ ＋《实施方案》§1.2 明写
 *   「⛔ 不改 smoke.js 的任何一条老断言」⇒ 一推进版本号这四条必红。
 *   ⇒ 因此 B3 走**表/列级幂等**的加法路线（见 db.js 的迁移块），
 *     `schema_version` 保持 '13'，老断言全绿 ＋ 旧代码读新库照样能启动（回滚零动作）。
 */

const modules = require('./modules');

/**
 * ⭐ 初始化问题**唯一允许**用的 settings 键全集（设计稿 §3.3）。
 * ⛔ 不许造新 settings 键（那会让模板答案落成死键：没有页面读它）。
 */
const ALLOWED_SETTINGS_KEYS = [
  'member_name', 'welcome_message', 'perk_default',
  'recall_days',
  'booking_enabled', 'booking_phone', 'booking_note',
  'rankboard', 'rank_reward',
  'promo_since', 'promo_strength',
  'export_phone', 'export_note', 'export_code',
  'pi_mark',
];

/**
 * ⛔ 这三个键是**导出时**的确认机制（手机号／验证码／告知），**不在初始化里问**
 *   （《实施方案》§3.1 路径 A 表最后一行）。
 */
const EXPORT_ONLY_KEYS = ['export_phone', 'export_note', 'export_code'];

const YES_NO = [
  { value: 'yes', label: '要' },
  { value: 'no', label: '不要' },
];

/**
 * ⭐ 一个初始化问题。
 * @param {string} id            问题 id（场景内唯一；B4 用它做锚点）
 * @param {string} moduleId      归属模块
 * @param {string} key           ⭐ 落到哪个 settings 现有键
 * @param {string} label         问题文案（🔶 描述性文字，作者未逐字拍板）
 * @param {object} [opt]
 * @param {'text'|'choice'} [opt.type='text']
 * @param {Array}  [opt.options] choice 型问题的选项
 * @param {string} [opt.whenModule] ⭐ 该模块在**最终启用集合**里才问这一题
 * @param {boolean}[opt.required=false]
 */
function q(id, moduleId, key, label, opt) {
  const o = opt || {};
  return {
    id,
    moduleId,
    key,
    target: `settings:${key}`,   // ⭐ 路径 A：初始化答案落 settings 现有键（⛔ 绝不双写模块 config）
    type: o.type || 'text',
    label,
    options: o.type === 'choice' ? (o.options || YES_NO) : null,
    whenModule: o.whenModule || null,
    required: o.required === true,
  };
}

/**
 * ⭐ 问题目录（六场景共用）。**每个问题都标了 target**（《实施方案》§3.1 实施落点）。
 * ⭐ `whenModule` ＝ 该模块在最终启用集合里才问 ⇒ 「哪些题被跳过」是数据决定的，不是硬编码。
 */
const QUESTION_CATALOG = [
  q('q_member_name', 'membership', 'member_name', '这本册子叫什么名字？'),
  q('q_welcome_message', 'membership', 'welcome_message', '顾客入会时看到什么欢迎语？'),
  q('q_perk_default', 'membership', 'perk_default', '默认给顾客的权益是什么？'),

  // ⭐ 只在 recall 启用时才问（v0.6 澄清）：S5/S6 的 recall 是可选模块 ⇒ 店主没选就不问。
  q('q_recall_days', 'recall', 'recall_days', '多久没来算该回访一次？', { whenModule: 'recall' }),

  q('q_booking_enabled', 'booking', 'booking_enabled', '要不要开预约？', { type: 'choice', whenModule: 'booking' }),
  q('q_booking_phone', 'booking', 'booking_phone', '预约用哪个电话接？', { whenModule: 'booking' }),
  q('q_booking_note', 'booking', 'booking_note', '预约要跟顾客说什么？', { whenModule: 'booking' }),

  q('q_rankboard', 'games', 'rankboard', '要不要排行榜？', { type: 'choice', whenModule: 'games' }),
  q('q_rank_reward', 'games', 'rank_reward', '榜单奖励写什么？', { whenModule: 'games' }),

  q('q_promo_since', 'insight', 'promo_since', '促销从哪天开始？', { whenModule: 'insight' }),
  q('q_promo_strength', 'insight', 'promo_strength', '力度多大？', { whenModule: 'insight' }),

  q('q_pi_mark', 'pi_identity', 'pi_mark', '顾客侧要不要显示 Pi 标记？', { type: 'choice', whenModule: 'pi_identity' }),
];

/**
 * ⭐⭐ 六场景模板（组合表 v1 · 作者 2026-12-17 拍板）。
 *
 * 默认集由设计稿 §3.1 的 R1–R4 四条规则推导（**不是**各场景各写一遍）：
 *   R1 membership   全部场景默认
 *   R2 export_backup 全部场景默认
 *   R3 recall       除两个低频场景（S5/S6）外默认
 *   R4 booking      除高频日常(S1)/中频补充(S3)外默认
 */
const SCENARIOS = [
  {
    id: '高频日常', code: 'S1', label: '高频日常',
    hint: '一周来 ≥2 次，单次消费低（便利店 / 快餐 / 早餐）',
    version: 1,
    modules: ['membership', 'recall', 'export_backup'],
    optional: ['games', 'booking', 'nfc', 'pi_identity'],
    copy: {},                 // ⭐ 路径 B：模块级默认说法。⛔ 当前为空（见下面长注释）
    recallDays: '7',
  },
  {
    id: '高频规律', code: 'S2', label: '高频规律',
    hint: '固定周期来，要定档期（理发 / 美甲 / 健身）',
    version: 1,
    modules: ['membership', 'booking', 'recall', 'export_backup'],
    optional: ['games', 'nfc', 'pi_identity', 'insight'],
    copy: {},
    recallDays: '30',
  },
  {
    id: '中频补充', code: 'S3', label: '中频补充',
    hint: '一月 1–2 次，顺路买（文具 / 烘焙 / 花店）',
    version: 1,
    modules: ['membership', 'recall', 'export_backup'],
    optional: ['booking', 'insight', 'games', 'pi_identity'],
    copy: {},
    recallDays: '30',
  },
  {
    id: '周期服务', code: 'S4', label: '周期服务',
    hint: '按固定周期来，记录挂设备（汽修 / 洗车 / 疫苗 / 租赁）',
    version: 1,
    modules: ['membership', 'booking', 'recall', 'export_backup'],
    optional: ['nfc', 'insight', 'games', 'pi_identity'],
    copy: {},
    // ⭐ ＝店主的实际服务周期 ⇒ **不自动填**，得店主回答这一题。
    recallDays: 'cycle',
  },
  {
    id: '低频计划', code: 'S5', label: '低频计划',
    hint: '一年几次，有明确档期（摄影 / 婚庆 / 装修 / 旅游）',
    version: 1,
    modules: ['membership', 'booking', 'export_backup'],
    optional: ['recall', 'insight', 'pi_identity', 'games'],
    copy: {},
    recallDays: '180',
  },
  {
    id: '低频高价值', code: 'S6', label: '低频高价值',
    hint: '一年 1–2 次但客单高，要完整档案（汽车 / 珠宝 / 家具 / 医美）',
    version: 1,
    modules: ['membership', 'booking', 'export_backup'],
    optional: ['insight', 'recall', 'pi_identity', 'nfc'],
    copy: {},
    recallDays: '365',
  },
];

/**
 * ⚠️ **为什么 `copy` 全是空的**（别当成漏做）：
 *   · 路径 B 的作用是「模块级默认说法」（会给顾客看的消息模板）。
 *   · ⛔ **设计稿没给这些文案的出处** —— 自造一份就是自造产品内容
 *     （比自造专有名词更糟：顾客看得见）。
 *   · ⭐ 机制照建：scenetpl 支持 copy、校验覆盖它、场景变更时按「店主 customized 优先」写它。
 *     等 B4 有了文案来源，**只改本文件的数据**，逻辑一行不用动。
 *   · ⭐ 因此验收第 6 条「重新初始化 → 未 customized 的键回到模板默认」当前**无数据可测**，
 *     改用机制断言（见 scene-smoke.js）—— 这一点会写进第③份报告，不含糊过去。
 */

/** 场景键全集。 */
const SCENARIO_IDS = SCENARIOS.map((s) => s.id);

function byId(id) {
  return SCENARIOS.find((s) => s.id === String(id)) || null;
}

/**
 * ⭐ 该场景在给定启用集合下**要问哪些题**。
 * @param {object} scene 场景模板
 * @param {Iterable<string>} enabledSet 最终启用集合（模块 id）
 */
function collectQuestions(scene, enabledSet) {
  if (!scene) return [];
  const en = new Set(Array.from(enabledSet || [], (x) => String(x)));
  return (scene.questions || []).filter((qq) => {
    if (!qq.whenModule) return true;
    return en.has(String(qq.whenModule));
  });
}

/* ───────────────────────── 静态校验 ───────────────────────── */

/**
 * 场景模板静态校验。**不抛错**，收集全部错误后返回。
 * 校验项（《实施方案》§2.1 指定五条 ＋ 实施时补的三条机器化规则）：
 *   ① 只引用 active 模块（⛔ 不许 planned）
 *   ② 依赖闭合（默认集 ＋ 默认∪可选）
 *   ③ copy 键前缀必须是 `${mid}_`
 *   ④ copy 键不与该模块的 settings 键同名（⛔ 不造第二处真相）
 *   ⑤ question id / 键 不重复
 *   ⑥ question 的 target 键必须在允许键全集里，且 ⛔ 不是导出专用键
 *   ⑦ question 的 whenModule 必须在本场景的 modules∪optional 里
 *   ＋（机器化）games 必须只在 optional（作者拍板：全部场景仅可选）
 *   ＋（机器化）默认集必须符合设计稿 §3.1 的 R1–R4
 */
function validateScenario(scene) {
  const errors = [];
  const E = (code, msg) => errors.push(`${code}: ${msg}`);

  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
    E('E_SCENE_SHAPE', '场景必须是对象');
    return { ok: false, errors };
  }
  if (typeof scene.id !== 'string' || !scene.id) E('E_SCENE_ID', '场景必须有 id');
  if (typeof scene.label !== 'string' || !scene.label) E('E_SCENE_LABEL', '场景必须有 label');
  if (!Number.isInteger(scene.version) || scene.version < 1) E('E_SCENE_VERSION', 'version 必须是 ≥1 的整数');

  if (!Array.isArray(scene.modules)) E('E_SCENE_SHAPE', 'modules 必须是数组');
  if (!Array.isArray(scene.optional)) E('E_SCENE_SHAPE', 'optional 必须是数组');
  const mods = Array.isArray(scene.modules) ? scene.modules.map(String) : [];
  const opts = Array.isArray(scene.optional) ? scene.optional.map(String) : [];

  // ① 只引用 active
  const activeIds = new Set(modules.active().map((m) => m.id));
  const plannedIds = new Set(modules.planned().map((m) => m.id));
  for (const id of [...mods, ...opts]) {
    if (plannedIds.has(id)) E('E_SCENE_PLANNED', `不许引用预留模块 ${id}`);
    else if (!activeIds.has(id)) E('E_SCENE_UNKNOWN_MODULE', `未知模块 ${id}`);
  }

  // ② 依赖闭合：默认集 与 默认∪可选
  for (const [label, set] of [['默认集', mods], ['默认∪可选', [...new Set([...mods, ...opts])]]]) {
    for (const id of set) {
      const m = modules.byId(id);
      if (!m) continue;
      for (const dep of m.dependsOn || []) {
        if (!set.includes(String(dep))) E('E_SCENE_DEP', `${label} 里 ${id} 依赖 ${dep}，但 ${dep} 不在集合里`);
      }
    }
  }

  // ③ ④ copy
  const copyKeys = new Set();
  if (scene.copy !== undefined && (scene.copy === null || typeof scene.copy !== 'object' || Array.isArray(scene.copy))) {
    E('E_SCENE_SHAPE', 'copy 必须是对象');
  }
  const copy = (scene.copy && typeof scene.copy === 'object' && !Array.isArray(scene.copy)) ? scene.copy : {};
  for (const [mid, bag] of Object.entries(copy)) {
    if (!mods.includes(mid) && !opts.includes(mid)) {
      E('E_SCENE_COPY_MODULE', `copy 指向未启用的模块 ${mid}`);
    }
    const m = modules.byId(mid);
    if (!bag || typeof bag !== 'object' || Array.isArray(bag)) {
      E('E_SCENE_SHAPE', `copy.${mid} 必须是对象`);
      continue;
    }
    for (const k of Object.keys(bag)) {
      copyKeys.add(k);
      if (!k.startsWith(`${mid}_`)) E('E_SCENE_KEY_PREFIX', `模板键 ${k} 必须以 ${mid}_ 开头`);
      if (m && (m.configKeys || []).includes(k)) {
        E('E_SCENE_KEY_SETTINGS', `模板键 ${k} 与 ${mid} 的 settings 键同名（⛔ 不造第二处真相）`);
      }
    }
  }

  // ⑤⑥⑦ questions
  const qIds = new Set();
  const qKeys = new Set();
  const questions = Array.isArray(scene.questions) ? scene.questions : [];
  for (const qq of questions) {
    if (!qq || typeof qq !== 'object' || Array.isArray(qq)) {
      E('E_SCENE_SHAPE', '问题必须是对象');
      continue;
    }
    if (typeof qq.id !== 'string' || !qq.id) E('E_SCENE_Q_ID', '问题必须有 id');
    else if (qIds.has(qq.id)) E('E_SCENE_Q_DUP', `问题 id 重复：${qq.id}`);
    else qIds.add(qq.id);

    const mid = String(qq.moduleId == null ? '' : qq.moduleId);
    if (!mods.includes(mid) && !opts.includes(mid)) {
      E('E_SCENE_Q_MODULE', `问题 ${qq.id} 指向未启用的模块 ${mid}`);
    }

    if (typeof qq.key !== 'string' || !qq.key) {
      E('E_SCENE_Q_KEY', `问题 ${qq.id} 缺 key`);
    } else {
      if (qKeys.has(qq.key)) E('E_SCENE_Q_KEY_DUP', `问题键重复：${qq.key}`);
      qKeys.add(qq.key);
      // ⑥ target 键必须在允许键全集，且 ⛔ 不是导出专用键
      if (!ALLOWED_SETTINGS_KEYS.includes(qq.key)) {
        E('E_SCENE_Q_KEY_ALLOWED', `问题 ${qq.id} 的键 ${qq.key} 不在允许的 settings 键全集里`);
      }
      if (EXPORT_ONLY_KEYS.includes(qq.key)) {
        E('E_SCENE_Q_KEY_EXPORT', `⛔ ${qq.key} 是导出确认机制，不许在初始化里问`);
      }
      // ⭐ target 必须显式写成 settings:<key>（《实施方案》§3.1 实施落点）
      if (qq.target !== `settings:${qq.key}`) {
        E('E_SCENE_Q_TARGET', `问题 ${qq.id} 的 target 必须是 settings:${qq.key}`);
      }
      // ⭐ 路径 A 的键**就是** settings 键（同名是应该的）⇒ 「不同名」那条只管 copy。
      //    真正的防双写检查在写入侧：writeSceneAnswers 只写 settings、⛔ 绝不写模块 config。
    }

    if (qq.type !== 'text' && qq.type !== 'choice') {
      E('E_SCENE_Q_TYPE', `问题 ${qq.id} 的 type 只能是 text / choice`);
    }
    if (qq.type === 'choice') {
      const os = Array.isArray(qq.options) ? qq.options : [];
      if (os.length === 0) E('E_SCENE_Q_OPTIONS', `choice 问题 ${qq.id} 必须有非空 options`);
      const seen = new Set();
      for (const o of os) {
        if (!o || typeof o !== 'object' || typeof o.value !== 'string' || !o.value) {
          E('E_SCENE_Q_OPTIONS', `choice 问题 ${qq.id} 的选项必须带非空 value`);
        } else if (seen.has(o.value)) {
          E('E_SCENE_Q_OPTIONS', `choice 问题 ${qq.id} 的 value 重复：${o.value}`);
        } else {
          seen.add(o.value);
        }
      }
    }

    // ⑦ whenModule 必须在本场景可用集合里
    if (qq.whenModule) {
      const wm = String(qq.whenModule);
      if (!mods.includes(wm) && !opts.includes(wm)) {
        E('E_SCENE_Q_WHEN', `问题 ${qq.id} 的 whenModule ${wm} 不在本场景的 modules∪optional 里`);
      }
    }

    // ⑧ copy 键 ∩ question 键 = ∅（两者都写进同一个地方，不许撞）
    if (copyKeys.has(qq.key)) E('E_SCENE_KEY_CLASH', `键 ${qq.key} 同时出现在 copy 和 questions`);
  }

  // ＋（机器化）games 不许进默认集 —— 作者 2026-12-17 拍板「games 全部场景**仅可选**」
  //   ⓘ 注意：「仅可选」＝**出现时**只能进 optional，⛔ 不是每个场景都必须列它
  //     （设计稿 §3.2 的 S6 推荐可选清单里本来就没有 games）。
  if (mods.includes('games')) E('E_SCENE_GAMES_DEFAULT', 'games 全部场景仅可选，不许进默认集');

  // ＋（机器化）默认集必须符合设计稿 §3.1 的 R1–R4
  const lowFreq = scene.id === '低频计划' || scene.id === '低频高价值';
  const noBooking = scene.id === '高频日常' || scene.id === '中频补充';
  if (!mods.includes('membership')) E('E_SCENE_R1', 'R1：membership 必须全部场景默认');
  if (!mods.includes('export_backup')) E('E_SCENE_R2', 'R2：export_backup 必须全部场景默认');
  if (lowFreq) {
    if (mods.includes('recall')) E('E_SCENE_R3', 'R3：两个低频场景的 recall 只能是可选');
  } else if (!mods.includes('recall')) {
    E('E_SCENE_R3', 'R3：除两个低频场景外 recall 必须默认');
  }
  if (noBooking) {
    if (mods.includes('booking')) E('E_SCENE_R4', 'R4：高频日常/中频补充的 booking 只能是可选');
  } else if (!mods.includes('booking')) {
    E('E_SCENE_R4', 'R4：除高频日常/中频补充外 booking 必须默认');
  }

  return { ok: errors.length === 0, errors };
}

/* ───────────── 装配：把问题目录按场景过滤出来，并挂上 recall_days 初值 ───────────── */

(function assemble() {
  for (const scene of SCENARIOS) {
    const available = new Set([...scene.modules, ...scene.optional]);
    scene.questions = QUESTION_CATALOG
      .filter((qq) => !qq.whenModule || available.has(String(qq.whenModule)))
      .map((qq) => {
        const one = Object.assign({}, qq);
        // ⭐ recall_days 的自动填初值来自本场景（S4 ＝ 服务周期 ⇒ 不自动填）
        if (one.key === 'recall_days') {
          one.autofill = (scene.recallDays === 'cycle') ? null : String(scene.recallDays);
          one.autofillNote = (scene.recallDays === 'cycle')
            ? '＝店主的服务周期，系统不自动填'
            : `自动填初值 ${scene.recallDays} 天，店主可改`;
        }
        return one;
      });
  }
})();

/* ── 加载时整体校验：不过就报错（与 industry.js 同款纪律） ── */
(function validateAllAtLoad() {
  const errs = [];
  const seen = new Set();
  for (const scene of SCENARIOS) {
    const r = validateScenario(scene);
    if (!r.ok) for (const e of r.errors) errs.push(`[${scene && scene.id}] ${e}`);
    if (scene && seen.has(scene.id)) errs.push(`[${scene.id}] 场景 id 重复`);
    if (scene) seen.add(scene.id);
  }
  if (errs.length) {
    throw new Error('scenetpl.js 场景静态校验失败：\n' + errs.join('\n'));
  }
})();

module.exports = {
  SCENARIOS, SCENARIO_IDS, byId, collectQuestions,
  validateScenario, ALLOWED_SETTINGS_KEYS, EXPORT_ONLY_KEYS,
};
