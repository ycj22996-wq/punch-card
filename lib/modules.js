'use strict';

/**
 * ⭐⭐⭐ 模块目录（阶段 1a · 2026-12-16 作者拍板）
 *
 * 背景：三份新文档要求「统一平台底座 + 业务模块」，并写明
 *   「模块必须声明依赖关系、权限范围、数据范围、配置项、启停行为和迁移策略」。
 *   作者 2026-12-16 拍板：**六条红线只留模块基础，后续看情形再完善**；
 *   并且「至少要在后台能显示这几个预留的模块，显示目前暂未开发」。
 *
 * ⛔ 这份文件**只声明、不执行**：
 *   · 不改任何现有行为（没有开关、没有拦截、没有路由变化）；
 *   · 不加表、不改 schema、不碰 settings；
 *   · 后台那一页只读展示，没有 POST、没有启停按钮。
 *   ⇒ 「关闭模块只停入口、不删历史数据」这条规矩现在**没有实现**，只是先占好位置。
 *
 * ⭐ 状态只有两种：
 *   active  ＝ 现在就在用（代码已存在，别重写）
 *   planned ＝ 预留位，**暂未开发**（没有任何实现；⛔ 不许在任何地方把它说成已实现）
 *
 * ⭐ 字段含义（照文档 A.4）：
 *   dependsOn   依赖哪些模块（没有依赖就写空数组）
 *   scope       权限范围：谁能看到/操作（staff 店员端 / customer 顾客端）
 *   data        数据范围：它读写哪些表
 *   configKeys  配置项：它认 settings 里的哪些键
 *   onDisable   启停行为：关掉之后应该怎样（现在全部未实现）
 *   migration   迁移策略：启用它要不要动数据库
 *
 * ⭐⭐⭐ 作者 2026-12-16 定的六条纪律（写给以后每一个动这块的人）：
 *   ① **不许把「一个 PIN ＝ 全部权限」写死在业务逻辑里** —— 授权判断要收敛到一个入口，
 *      将来换角色模型时只改那一处，不要每条路由各写各的。
 *   ② **不许把数据永久绑成「单店全局」** —— ⚠️ 下面 configKeys 引用的都是**现在**的
 *      全局 settings 键；多店改造时这些键必须能按门店拆开，别让它们永远是全店一份。
 *   ③ **不许把会员注册方式写死成一种** —— 远程自助入会与「到店现场验证」将来是**并存**
 *      的两条通道（商户自己选），不是谁替换谁。
 *   ④ **行业模板不许直接改公共底座** —— 模板只能给「默认启用哪些模块 ＋ 默认文案 ＋
 *      初始化问哪几个问题」，底座的表结构和行为它一个都不能改。
 *   ⑤ **关掉模块不许丢历史数据** —— 关闭只停入口和新业务操作，数据一律留着。
 *   ⑥ **不许为了预留未来功能而破坏现有回归断言** —— 新增只能做加法：
 *      新断言另起一节并带版本闸，老断言一条都不许改、不许删、不许放宽。
 *   ⑦ **零出网 / CSP / 网关限制是现行有效约束** —— 预留「公开网站」「内容中心」这类模块，
 *      ⛔ 不等于可以顺手松开 CSP、往网关放行名单里加路径、或者让进程出网。
 *      这三样要动，必须作者另行拍板；预留阶段一个字节都不许动。
 */

const STATUS = { ACTIVE: 'active', PLANNED: 'planned' };

const MODULES = [
  /* ───────────────────────── 已经在用的（active）───────────────────────── */
  {
    id: 'membership',
    status: STATUS.ACTIVE,
    titleKey: 'mod_membership_title',
    descKey: 'mod_membership_desc',
    dependsOn: [],
    scope: { staff: true, customer: true },
    data: ['customers', 'visits', 'customer_contacts'],
    configKeys: ['member_name', 'perk_default', 'welcome_message'],
    onDisable: '停入口与新业务操作，历史数据保留（未实现）',
    migration: '现有 schema 12，无迁移',
  },
  {
    id: 'recall',
    status: STATUS.ACTIVE,
    titleKey: 'mod_recall_title',
    descKey: 'mod_recall_desc',
    dependsOn: ['membership'],
    scope: { staff: true, customer: false },
    data: ['recalls'],
    configKeys: ['recall_days'],
    onDisable: '停入口与新业务操作，历史数据保留（未实现）',
    migration: '现有 schema 12，无迁移',
  },
  {
    id: 'booking',
    status: STATUS.ACTIVE,
    titleKey: 'mod_booking_title',
    descKey: 'mod_booking_desc',
    dependsOn: ['membership'],
    scope: { staff: true, customer: true },
    data: ['bookings'],
    configKeys: ['booking_enabled', 'booking_phone', 'booking_note'],
    onDisable: '停入口与新业务操作，历史数据保留（未实现）',
    migration: '现有 schema 12，无迁移',
  },
  {
    id: 'games',
    status: STATUS.ACTIVE,
    titleKey: 'mod_games_title',
    descKey: 'mod_games_desc',
    dependsOn: ['membership'],
    scope: { staff: true, customer: true },
    data: ['game_scores'],
    configKeys: ['rankboard', 'rank_reward'],
    onDisable: '停入口与新业务操作，历史数据保留（未实现）',
    migration: '现有 schema 12，无迁移',
  },
  {
    id: 'insight',
    status: STATUS.ACTIVE,
    titleKey: 'mod_insight_title',
    descKey: 'mod_insight_desc',
    dependsOn: ['membership'],
    scope: { staff: true, customer: false },
    data: ['customers', 'visits', 'recalls'],
    configKeys: ['promo_since', 'promo_strength'],
    onDisable: '停入口，历史数据保留（未实现）',
    migration: '只读，无迁移',
  },
  {
    id: 'export_backup',
    status: STATUS.ACTIVE,
    titleKey: 'mod_export_title',
    descKey: 'mod_export_desc',
    dependsOn: [],
    scope: { staff: true, customer: false },
    data: ['export_log'],
    configKeys: ['export_phone', 'export_note', 'export_code'],
    onDisable: '停入口，历史导出记录保留（未实现）',
    migration: '现有 schema 12，无迁移',
  },
  {
    id: 'nfc',
    status: STATUS.ACTIVE,
    titleKey: 'mod_nfc_title',
    descKey: 'mod_nfc_desc',
    dependsOn: ['membership'],
    scope: { staff: true, customer: false },
    data: [],
    configKeys: [],
    onDisable: '停写标签的入口（未实现）',
    migration: '无（标签里只是一条店员端链接）',
  },
  {
    id: 'pi_identity',
    status: STATUS.ACTIVE,
    titleKey: 'mod_pi_title',
    descKey: 'mod_pi_desc',
    dependsOn: ['membership'],
    scope: { staff: true, customer: true },
    data: ['customers'],
    configKeys: ['pi_mark'],
    onDisable: '整条 Pi 路径不出现（已实现：PUNCHCARD_PI_ENABLED=false）',
    migration: '无（可插拔，拔掉后核心流程 100% 可用）',
  },

  /* ───────────────────── 预留位（planned · 暂未开发）───────────────────── */
  {
    id: 'on_site_enroll',
    status: STATUS.PLANNED,
    titleKey: 'mod_onsite_title',
    descKey: 'mod_onsite_desc',
    dependsOn: ['membership', 'nfc'],
    scope: { staff: true, customer: true },
    data: ['customers'],
    configKeys: [],
    onDisable: '停入口，历史数据保留',
    migration: '待定：需要新的短时一次性凭证存法（先审计再定）',
  },
  {
    id: 'stored_value',
    status: STATUS.PLANNED,
    titleKey: 'mod_value_title',
    descKey: 'mod_value_desc',
    dependsOn: ['membership'],
    scope: { staff: true, customer: true },
    data: [],
    configKeys: [],
    onDisable: '停入口，历史数据保留',
    migration: '待定：需要新表（先审计再定）',
  },
  {
    id: 'roles',
    status: STATUS.PLANNED,
    titleKey: 'mod_roles_title',
    descKey: 'mod_roles_desc',
    dependsOn: [],
    scope: { staff: true, customer: false },
    data: ['sessions'],
    configKeys: ['pin_hash', 'staff_names'],
    onDisable: '停入口，历史数据保留',
    migration: '待定：角色表 + 每条路由标注（先审计再定）',
  },
  {
    id: 'multi_store',
    status: STATUS.PLANNED,
    titleKey: 'mod_store_title',
    descKey: 'mod_store_desc',
    dependsOn: ['roles'],
    scope: { staff: true, customer: false },
    data: ['customers', 'visits', 'recalls', 'customer_contacts', 'bookings', 'game_scores', 'export_log', 'sessions'],
    configKeys: [],
    onDisable: '停入口，历史数据保留',
    migration: '待定：9 张表加 store_id + settings 拆分（先审计再定）',
  },
  {
    id: 'public_site',
    status: STATUS.PLANNED,
    titleKey: 'mod_site_title',
    descKey: 'mod_site_desc',
    dependsOn: [],
    scope: { staff: true, customer: true },
    data: [],
    configKeys: ['join_url', 'public_base'],
    onDisable: '停入口，历史数据保留',
    migration: '待定：新增公开路由 + 放行名单（先审计再定）',
    guardrail: '⛔ 预留阶段不许动网关放行名单、不许动 CSP、不许出网 —— 要动先问作者',
  },
  {
    id: 'content',
    status: STATUS.PLANNED,
    titleKey: 'mod_content_title',
    descKey: 'mod_content_desc',
    dependsOn: ['public_site'],
    scope: { staff: true, customer: true },
    data: [],
    configKeys: [],
    onDisable: '停入口，历史内容保留',
    migration: '待定：媒体存哪、CSP 怎么开（先审计再定）',
    guardrail: '⛔ 预留阶段不许开 img-src/media-src、不许加静态服务、不许出网 —— 要动先问作者',
  },
];

function all() {
  return MODULES.slice();
}

function byId(id) {
  return MODULES.find((m) => m.id === String(id)) || null;
}

function active() {
  return MODULES.filter((m) => m.status === STATUS.ACTIVE);
}

function planned() {
  return MODULES.filter((m) => m.status === STATUS.PLANNED);
}

module.exports = { MODULES, STATUS, all, byId, active, planned };
