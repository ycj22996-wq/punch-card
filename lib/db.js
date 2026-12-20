'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
// ⭐⭐ v0.37.0（B1）：模块目录（只读它的 active()，**不改它**）—— 老店兼容数据要按
//   「现在真正在用的模块」登记，⛔ 不在这里维护第二份硬编码清单。
const modules = require('./modules');

const SCHEMA_VERSION = 13;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS customers (
  id             INTEGER PRIMARY KEY,
  member_token   TEXT    NOT NULL UNIQUE,
  short_code     TEXT    NOT NULL UNIQUE,
  phone          TEXT    UNIQUE,
  -- ⭐ 邮箱：**可以有多个**，用逗号分隔（老外的习惯：一个人两个邮箱、一家人共用一个）。
  --   ⛔ 不设 UNIQUE —— 共用邮箱是常事，设了唯一就会把一家人挡在门外。
  --   ⭐ 邮箱不是「他是谁」的识别键（那是姓名＋手机号／Pi 用户名），是「怎么联系他」。
  emails         TEXT,
  display_name   TEXT,
  pi_username    TEXT,
  contact_consent INTEGER NOT NULL DEFAULT 0,
  consent_at     TEXT,
  -- ⭐⭐ v0.13.3（schema 9）：店主的**私人备注**（只有店员看得到，顾客那一页永远没有）。
  --   欧美 POS 的 customer profile 里最核心的软信息：「不吃辣」「带孩子」「大客户」。
  --   ⛔ 不进事实卡、不进机器可读契约、不进 CSV 导出 —— 它只在店里用。
  staff_note     TEXT,
  -- ⭐⭐ v0.13.3：生日，**只记月和日**（MM-DD），不记出生年 ⇒ 数据最小（GDPR 最小化）。
  --   可选；顾客自己愿意给才有。
  birthday       TEXT,
  -- ⭐⭐ v0.19.0：顾客**所在街区**（他愿意说才说）—— 只是一带／附近的地标，⛔ 不是详细地址。
  --   ⭐ 海外 POS 的 customer profile 里最常见的分段字段（ZIP／neighborhood），
  --     对小店最实际的用处：店主知道「他住学校那边」⇒ 召回、办活动都知道找谁。
  --   ⛔ 不进事实卡（那五个键是冻结的契约）／不进机器可读卡／不进 CSV 导出。
  area           TEXT,
  -- ⭐⭐ v0.22.0（schema 11）：**三档会员**（作者 2026-12-13 定：金牌会员／π会员／π钻石会员）。
  --   'gold' ＝ 默认档（谁入会都是）｜'pi' ＝ 有 Pi 用户名（顾客自报，店主要能改）
  --   ｜'diamond' ＝ 顾客用 Pi 支持过这家店（店主自己标）。
  --   ⛔ 只店员可见：顾客页只显示他**自己那一档**，不列三档阶梯，也不写任何好处。
  --   ⛔ 不进事实卡、不进机器可读契约 punchcard.factcard.v1、不进 CSV 导出。
  member_kind    TEXT    NOT NULL DEFAULT 'gold',
  -- ⭐ 什么时候定的这一档（店员改过就更新）。
  member_kind_at TEXT,
  -- ⭐⭐ 店主的「店里的待遇」（忙时先招呼、节日有惊喜……）—— **只店员可见**。
  --   ⛔ 顾客页永远看不到它；⛔ app 不碰钱、不代收、不核销。
  member_perk    TEXT,
  created_at     TEXT    NOT NULL,
  CHECK (phone IS NULL OR phone <> '')
);
-- ⛔ pi_username 的索引不在这里建：老库里还没这列，
--    CREATE INDEX 会先于 ALTER 报 "no such column"。
--    索引统一在 migrate() 里补列之后建。

CREATE TABLE IF NOT EXISTS visits (
  id             INTEGER PRIMARY KEY,
  customer_id    INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  visited_at     TEXT    NOT NULL,
  note           TEXT,
  created_by     TEXT,
  client_event_id TEXT   UNIQUE,
  created_at     TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_visits_customer ON visits(customer_id, visited_at DESC);

CREATE TABLE IF NOT EXISTS recalls (
  id             INTEGER PRIMARY KEY,
  customer_id    INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_at     TEXT    NOT NULL,
  contacted_at   TEXT,
  returned_visit_id INTEGER REFERENCES visits(id),
  -- ⭐ 一条召回现在有三种状态：
  --    还没闭合        → returned_visit_id 空 ＋ expired_at 空
  --    已经回来闭合了  → returned_visit_id 有值
  --    被更新的一次「回来」顶掉了 → expired_at 有值（不再算「还没回来」）
  expired_at     TEXT,
  message_template_snapshot TEXT
);
CREATE INDEX IF NOT EXISTS idx_recalls_customer ON recalls(customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ⭐⭐ 联系方式表（v6）：手机 / 邮箱 / 社交账号，**每条一行**。
--   作者 2026-11-21：「输入多个联系方式，手机、邮箱、社交账号都行，顾客自己选择。」
--   ⭐ 为什么单独一张表（而不是 customers 上加两列）：
--     手机号要能填**多个**，而 customers.phone 上有 UNIQUE 约束 —— 加列解决不了。
--   ⭐ kind：phone / email / social。value：给店主看的原样。norm：拿来比的。
--   ⛔ 邮箱、社交账号**不参与判重**（一家人共用是常事）⇒ 不能给它们加唯一约束。
CREATE TABLE IF NOT EXISTS customer_contacts (
  id          INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL,
  value       TEXT    NOT NULL,
  norm        TEXT    NOT NULL,
  created_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contacts_customer ON customer_contacts(customer_id);
-- ⭐ 一个手机号只能属于一个会员（部分唯一索引：只管 kind='phone'）。
CREATE UNIQUE INDEX IF NOT EXISTS ux_contacts_phone ON customer_contacts(norm) WHERE kind = 'phone';

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  label      TEXT
);

-- ⭐⭐ 导出留痕（v7）：每次把名单导出出去都记一笔。
--   作者 2026-11-22：「每次导出会员联络信息都需要有记录，
--   导出的文件里要有时间戳和不要拿去泄露需承担法律后果的水印告知。」
--   ⛔ 这里**不存导出的内容** —— 内容才是敏感的东西（手机号、邮箱…）。
--     只存元数据：什么时候、什么格式、几个人、带没带联系方式、文件名。
--     ⇒ 留痕本身不会变成第二个「名单泄露源」。
--   ⭐ append-only：只往里加，不改不删（谁删过记录，本身就是问题）。
CREATE TABLE IF NOT EXISTS export_log (
  id           INTEGER PRIMARY KEY,
  created_at   TEXT    NOT NULL,
  format       TEXT    NOT NULL,
  rows         INTEGER NOT NULL DEFAULT 0,
  with_contact INTEGER NOT NULL DEFAULT 0,
  with_note    INTEGER NOT NULL DEFAULT 0,
  with_code    INTEGER NOT NULL DEFAULT 0,
  filename     TEXT,
  notice       TEXT
);
CREATE INDEX IF NOT EXISTS idx_export_log_created ON export_log(created_at DESC);

-- ⭐⭐ 预约（v8，作者 2026-11-24）：顾客约一个时间来店，店主在店里看到这份待办。
--   起因：欧美小店（餐馆、barber、nail salon）习惯是**打电话约**，不是在线下单。
--   ⛔ 不碰钱：没有定金、没有价格、没有付款入口（预约不是订单）。
--   ⛔ 不出网：不发短信/邮件/WhatsApp —— 预约只是店里的一份待办，店主自己联系。
--   ⭐ booking_date 是**店里那天的墙上日期**（YYYY-MM-DD），不是 UTC 瞬间 ——
--     「约 25 号晚上 7 点」说的是店里的钟。（跟 time.js 那套时区口径一致。）
--   ⭐ phone 是**顾客自己留的**联系电话 —— 店主要能打回去，预约才成立。
--   ⭐ 外键 ON DELETE CASCADE：顾客自己删记录时，预约一起没（不留孤儿数据）。
CREATE TABLE IF NOT EXISTS bookings (
  id           INTEGER PRIMARY KEY,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  booking_date TEXT    NOT NULL,
  booking_time TEXT,
  party_size   INTEGER,
  phone        TEXT    NOT NULL,
  note         TEXT,
  status       TEXT    NOT NULL DEFAULT 'requested',
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bookings_date ON bookings(booking_date, booking_time);
CREATE INDEX IF NOT EXISTS idx_bookings_customer ON bookings(customer_id, booking_date DESC);

-- ⭐⭐⭐ 游戏成绩（v12，作者 2026-12-15 17:1x「给游戏记成绩，周榜按成绩排」）。
--   ① game='memory'（记忆翻牌）⇒ score ＝ **步数**，越少越好；一周取最好那一局。
--   ② game='quiz'（今天一题）  ⇒ score ＝ 1（答对）/ 0（答错）；不进周榜。
--   ⭐ client_event_id 是 UNIQUE ⇒ 同一次提交重发也只记一条（幂等）。
--   ⭐ 外键 ON DELETE CASCADE ⇒ 顾客自己删记录时，成绩一起没（不留孤儿数据）。
--   ⛔ 不碰钱、不做积分、不发奖 —— 只是一个数；给什么是店主自己的安排。
CREATE TABLE IF NOT EXISTS game_scores (
  id              INTEGER PRIMARY KEY,
  customer_id     INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  game            TEXT    NOT NULL,
  score           INTEGER NOT NULL,
  pairs           INTEGER,
  played_at       TEXT    NOT NULL,
  client_event_id TEXT    UNIQUE,
  created_at      TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scores_customer ON game_scores(customer_id, played_at DESC);
CREATE INDEX IF NOT EXISTS idx_scores_board ON game_scores(game, played_at);

-- ⭐⭐ B3（v0.39.0）：经营场景表 ＋ 经营画像表。
--   ⛔ **纯加法**：两张新表，不动任何已有表、不改任何已有列的语义。
--   ⭐ role / status 用 CHECK 约束在**数据库层**硬约束取值域
--     （⛔ 不靠开发约定；设计稿 §5.3 ＋《B3-实施方案与范围约束》v0.2.1 §2.3）。
--   ⭐ 主场景唯一靠部分唯一索引（只保证「至多一个」；「恰好一个」由验收断言保证）。
--   ⚠️ **schema_version 不因此推进**（原因见 migrate() 末尾那段长注释）。
--   ⭐ template_version ＝ 这一行「当时应用的是模板第几版」（2026-12-17 返修补列）。
--     ⛔ 不靠它做约束，只做留痕：模板升级后，店铺仍能说出自己停在第几版。
CREATE TABLE IF NOT EXISTS merchant_scenarios (
  scope_id     TEXT NOT NULL DEFAULT 'default',
  scenario_key TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('primary', 'secondary')),
  status       TEXT NOT NULL CHECK (status IN ('active', 'removed')),
  chosen_at    TEXT NOT NULL,
  removed_at   TEXT,
  template_version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (scope_id, scenario_key, chosen_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_scenarios_one_primary
  ON merchant_scenarios(scope_id) WHERE role='primary' AND status='active';
CREATE TABLE IF NOT EXISTS merchant_profile_dim (
  scope_id     TEXT PRIMARY KEY DEFAULT 'default',
  customer_mix TEXT,
  visit_rhythm TEXT,
  ticket_band  TEXT,
  updated_at   TEXT
);

-- ⭐⭐ D1：福利领取闭环（作者 2026-12-19 授权开发；设计稿 v0.8 §5.2、实施方案 V1.7 §3.1）
--   · 只加表、加索引、加约束 —— ⛔ 不改任何既有表结构、⛔ 不推进 SCHEMA_VERSION（仍 13）。
--     依据：CREATE ... IF NOT EXISTS 幂等且每次启动无条件执行；只加表不改列 ⇒ 旧镜像可读新库。
--   · 四种状态分别约束 + 代记原因一致性（COALESCE 消除三值逻辑、trim 指定空白字符集）
--     —— 这两处是第 0 步隔离环境实测后修正的写法（PASS=67 / FAIL=0）。
--   · 同一顾客同一时间最多一条 arranged：靠**部分唯一索引**在数据库层保证（并发安全），
--     ⛔ 不靠「先查再插」。
CREATE TABLE IF NOT EXISTS perk_claims (
  id            INTEGER PRIMARY KEY,
  customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  perk_title    TEXT NOT NULL,
  perk_note     TEXT,
  source_page   TEXT NOT NULL,
  status        TEXT NOT NULL,
  arranged_by   TEXT,
  arranged_at   TEXT NOT NULL,
  claimed_by    TEXT,
  claimed_at    TEXT,
  proxy_reason  TEXT,
  declined_at   TEXT,
  withdrawn_at  TEXT,
  withdrawn_by  TEXT,
  created_at    TEXT NOT NULL,

  -- ① 取值范围
  CHECK (status       IN ('arranged','claimed','declined','withdrawn')),
  CHECK (source_page  IN ('give','earned','rank')),
  CHECK (claimed_by IS NULL OR claimed_by IN ('customer','staff_proxy')),

  -- ② 长度上限（数据库层，不靠应用层）；trim 必须指定空白字符集，否则纯制表/换行会漏过
  CHECK (length(perk_title) <= 100),
  CHECK (length(trim(perk_title, char(9)||char(10)||char(11)||char(12)||char(13)||' ')) >= 1),
  CHECK (perk_note    IS NULL OR length(perk_note)    <= 200),
  CHECK (proxy_reason IS NULL OR length(proxy_reason) <= 50),

  -- ③ 四种状态分别约束：哪些字段必须为空、哪些必须存在
  CHECK (status != 'arranged' OR
         (claimed_by IS NULL AND claimed_at IS NULL AND proxy_reason IS NULL
          AND declined_at IS NULL AND withdrawn_at IS NULL AND withdrawn_by IS NULL)),
  CHECK (status != 'claimed' OR
         (claimed_by IS NOT NULL AND claimed_at IS NOT NULL
          AND declined_at IS NULL AND withdrawn_at IS NULL AND withdrawn_by IS NULL)),
  CHECK (status != 'declined' OR
         (declined_at IS NOT NULL AND claimed_by IS NULL AND claimed_at IS NULL
          AND proxy_reason IS NULL AND withdrawn_at IS NULL AND withdrawn_by IS NULL)),
  CHECK (status != 'withdrawn' OR
         (withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL
          AND claimed_by IS NULL AND claimed_at IS NULL AND proxy_reason IS NULL
          AND declined_at IS NULL)),

  -- ④ 代记原因一致性（NULL-safe + 指定空白字符集；三选一）
  CHECK (
    (COALESCE(claimed_by, '') = ''            AND proxy_reason IS NULL)
    OR (COALESCE(claimed_by, '') = 'customer'    AND proxy_reason IS NULL)
    OR (COALESCE(claimed_by, '') = 'staff_proxy' AND proxy_reason IS NOT NULL
        AND length(trim(proxy_reason, char(9)||char(10)||char(11)||char(12)||char(13)||' ')) > 0)
  )
);
CREATE INDEX IF NOT EXISTS idx_perk_claims_customer ON perk_claims(customer_id);
CREATE INDEX IF NOT EXISTS idx_perk_claims_status   ON perk_claims(status);

-- ⑤ 同一顾客同一时间最多一条 arranged（数据库级并发保障）
CREATE UNIQUE INDEX IF NOT EXISTS idx_perk_claims_one_arranged
  ON perk_claims(customer_id) WHERE status = 'arranged';
`;

function nowIso() {
  return new Date().toISOString();
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
}

function migrate(db) {
  db.exec(SCHEMA);
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('schema_version');
  let cur = row ? Number(row.value) : 0;

  // v1 → v2：加 pi_username 列。已有的库不动别的。
  if (cur === 0) cur = 1;
  if (cur < 2) {
    const cols = tableColumns(db, 'customers');
    if (!cols.includes('pi_username')) {
      db.exec('ALTER TABLE customers ADD COLUMN pi_username TEXT');
    }
    cur = 2;
  }
  // 索引在补列之后建，新库老库都成立。
  db.exec('CREATE INDEX IF NOT EXISTS idx_customers_pi ON customers(pi_username)');

  // v2 → v3：加 expired_at 列，并把旧召回按新口径重算一遍。
  //   ⭐ 为什么要重算：旧口径闭合的是**最早**那条未闭合的召回。
  //     一个人连着两个月没来会被召回两次，他回来时闭合的是最早那条，
  //     最近那条永远挂着 → 店主以为他还没回来，会重复联系他；
  //     而且 F11 的「召回了 N / 回来 M」口径失真。
  //   ⭐ 为什么必须重算而不是只改新逻辑：免费期攒的数已经在库里了，
  //     不重算的话新旧两段数不能放一起（那才是真正误导人的）。
  if (cur < 3) {
    const rcols = tableColumns(db, 'recalls');
    if (!rcols.includes('expired_at')) {
      db.exec('ALTER TABLE recalls ADD COLUMN expired_at TEXT');
    }
    try {
      require('./recall').recomputeRecallStates(db);
    } catch (e) {
      // 重算失败不能挡启动 —— 数据还在，只是口径暂时是旧的。
      console.error('[db] 召回口径重算失败：', e && e.message);
    }
    cur = 3;
  }

  // v3 → v4：清掉旧口径写进备注的「扫码到店」。
  //   ⭐ 为什么：v0.7.0–v0.8.0 扫码到店那一条，备注被写死成「扫码到店」/
  //     "Scanned at the counter"。而「常点」是从备注里数词频算出来的
  //     （recall.js 的 topUsualNote）⇒ 扫过两次的顾客，常点就变成了「扫码到店」。
  //   v0.9.0 起扫码那条不再带备注，这里把历史遗留的清空 ——
  //   这些不是顾客的偏好，是旧程序写的。
  if (cur < 4) {
    try {
      const r = db.prepare('UPDATE visits SET note = NULL WHERE note = ? OR note = ?')
        .run('扫码到店', 'Scanned at the counter');
      if (r.changes > 0) console.log('[db] 清掉旧口径的扫码备注 ' + r.changes + ' 条');
    } catch (e) {
      // 清不掉不能挡启动 —— 只是老数据里的常点可能不准，不影响主功能。
      console.error('[db] 清理旧扫码备注失败：', e && e.message);
    }
    cur = 4;
  }

  // v4 → v5：加 emails 列（可以有多个，逗号分隔）。
  //   ⭐ 为什么加：老外（尤其欧美、东南亚小店）留邮箱当联系方式是常态，
  //     而 email 跟手机号的角色不同 —— 手机号是「他是谁」的识别键，
  //     email 是「怎么联系他 / 给他发东西」的通道。
  //   ⛔ 不做唯一约束、不做新表：一家共用一个邮箱是常事，设唯一会把人挡在门外。
  if (cur < 5) {
    const cols = tableColumns(db, 'customers');
    if (!cols.includes('emails')) {
      db.exec('ALTER TABLE customers ADD COLUMN emails TEXT');
    }
    cur = 5;
  }

  // v5 → v6：联系方式拆成一张表 customer_contacts（手机 / 邮箱 / 社交账号，各可多个）。
  //   作者 2026-11-21：顾客自己选择填什么，三样都能填多个。
  //   ⭐ 为什么必须搬：手机号能填多个以后，customers.phone 那个 UNIQUE 列放不下
  //     （第二个手机号没地方存）。所以联系方式要一张独立的表。
  //   ⭐ 搬的时候顺带把老数据规范化：phone 存成带 + 的纯号码，email 存成小写。
  //   ⛔ 搬不动的（理论上不会有 —— 老库的 phone 本身就是 UNIQUE）就跳过，
  //     不能因为一条老数据挡住了整个启动。
  if (cur < 6) {
    const contacts = require('./contacts');
    const rows = db.prepare(
      'SELECT id, phone, emails FROM customers ' +
      "WHERE phone IS NOT NULL OR (emails IS NOT NULL AND emails <> '')"
    ).all();
    const ins = db.prepare(
      'INSERT OR IGNORE INTO customer_contacts (customer_id, kind, value, norm, created_at) VALUES (?, ?, ?, ?, ?)'
    );
    const now = nowIso();
    let moved = 0;
    let skipped = 0;
    for (const r of rows) {
      const items = [];
      const p = contacts.normPhone(r.phone);
      // ⭐ 手机号的 **norm 是纯数字**（带不带 + 是同一个人）；value 保留原样（带 +）。
      if (p.length >= 6) items.push({ kind: 'phone', value: String(r.phone).trim(), norm: p });
      for (const e of String(r.emails || '').split(',')) {
        const n = contacts.normEmail(e);
        if (n) items.push({ kind: 'email', value: n, norm: n });
      }
      for (const it of items) {
        try {
          ins.run(r.id, it.kind, it.value, it.norm, now);
          moved++;
        } catch (e) {
          skipped++;
        }
      }
    }
    if (moved) console.log('[db] 联系方式搬进新表：' + moved + ' 条' + (skipped ? '（跳过 ' + skipped + ' 条冲突）' : ''));
    cur = 6;
  }

  // v6 → v7：加导出留痕表（export_log）。
  //   ⭐ 表已经由上面的 db.exec(SCHEMA) 建好了（CREATE TABLE IF NOT EXISTS），
  //     这里只把版本号推上去 —— 没有任何老数据要搬。
  if (cur < 7) {
    cur = 7;
  }

  // v7 → v8：加预约表（bookings）。
  //   ⭐ 同上：表已经由上面的 db.exec(SCHEMA) 建好了，这里只推版本号。
  //   ⭐ 老库升级过来是**空的 bookings 表** —— 老店没有预约记录，这很正常，
  //     不需要（也不该）给老数据编造预约。
  if (cur < 8) {
    cur = 8;
  }

  // v8 → v9：给顾客加两列 —— **店主的私人备注** ＋ **生日（只记月日）**。
  //   ⭐ 老店这两列都是空的：老店没有私人备注，也没人填过生日 ——
  //     **不编造**。空就是空。
  if (cur < 9) {
    const cols9 = tableColumns(db, 'customers');
    if (!cols9.includes('staff_note')) {
      db.exec('ALTER TABLE customers ADD COLUMN staff_note TEXT');
    }
    if (!cols9.includes('birthday')) {
      db.exec('ALTER TABLE customers ADD COLUMN birthday TEXT');
    }
    cur = 9;
  }

  // v9 → v10：给顾客加一列 —— **所在街区**（顾客自己愿意说才说）。
  //   ⭐ 老店这一列都是空的：没人填过 ⇒ **不编造**。空就是空。
  if (cur < 10) {
    const cols10 = tableColumns(db, 'customers');
    if (!cols10.includes('area')) {
      db.exec('ALTER TABLE customers ADD COLUMN area TEXT');
    }
    cur = 10;
  }

  // v10 → v11：三档会员（作者 2026-12-13）。
  //   ⭐ 加列，不动老数据：老顾客一律是默认档（'gold'）。
  //   ⭐ 补一次回填：**报了 Pi 用户名的老顾客**给 'pi'（规则：有 Pi 用户名 ⇒ π会员），
  //      店员随时能改回去。
  if (cur < 11) {
    const cols11 = tableColumns(db, 'customers');
    if (!cols11.includes('member_kind')) {
      db.exec("ALTER TABLE customers ADD COLUMN member_kind TEXT NOT NULL DEFAULT 'gold'");
    }
    if (!cols11.includes('member_kind_at')) {
      db.exec('ALTER TABLE customers ADD COLUMN member_kind_at TEXT');
    }
    if (!cols11.includes('member_perk')) {
      db.exec('ALTER TABLE customers ADD COLUMN member_perk TEXT');
    }
    try {
      db.exec("UPDATE customers SET member_kind = 'pi' WHERE member_kind = 'gold' AND pi_username IS NOT NULL AND TRIM(pi_username) <> ''");
    } catch (e) {
      // 回填失败不许挡住开店（这一列是后来加的，不影响主流程）。
    }
    cur = 11;
  }

  // v11 → v12：游戏成绩表（game_scores）。
  //   ⭐ 同上：表已经由上面的 db.exec(SCHEMA) 建好了（CREATE TABLE IF NOT EXISTS），
  //     这里只把版本号推上去 —— 没有任何老数据要搬。
  //   ⭐ 老店这一周没有成绩 ⇒ 榜是空的（**不编造**成绩，也不自动补一条）。
  if (cur < 12) {
    cur = 12;
  }

  // v12 → v13：多行业初始化的三张表（作者 2026-12-16 批准 B1）。
  //
  //   ⭐⭐ 只加表：不动任何一张老表，不读也不写老业务表。
  //   ⭐⭐ 建表 ＋ 老店兼容数据放在**同一个事务**里 ⇒ 中途失败三张表都不留半成品。
  //   ⭐⭐ 兼容数据一律 INSERT OR IGNORE ⇒ 重复迁移**只补缺失记录、不覆盖已有值**
  //      （将来店主走过向导后再跑迁移，也不会被改回 unspecified）。
  //   ⛔ B1 不改任何页面：本版**没有任何代码读这三张表**。
  //   ⛔ scope_id 只是**预留标识**（恒为 'default'）：本版没有多门店、没有数据隔离，
  //      也没有任何查询按它过滤。
  if (cur < 13) {
    const EMPTY_CONFIG = '{"values":{},"customized":[]}';
    const STEPS = ['industry', 'template', 'modules', 'settings', 'workbench'];
    const now13 = nowIso();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
CREATE TABLE IF NOT EXISTS merchant_profile (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  scope_id            TEXT    NOT NULL DEFAULT 'default',
  industry            TEXT    NOT NULL DEFAULT 'unspecified',
  template_version    INTEGER NOT NULL DEFAULT 0,
  chosen_at           TEXT,
  template_applied_at TEXT
);
CREATE TABLE IF NOT EXISTS merchant_modules (
  module_id  TEXT    NOT NULL,
  scope_id   TEXT    NOT NULL DEFAULT 'default',
  enabled    INTEGER NOT NULL DEFAULT 1,
  config     TEXT    NOT NULL DEFAULT '{"values":{},"customized":[]}',
  enabled_at TEXT,
  PRIMARY KEY (module_id, scope_id)
);
CREATE TABLE IF NOT EXISTS init_progress (
  step     TEXT NOT NULL,
  scope_id TEXT NOT NULL DEFAULT 'default',
  done_at  TEXT,
  PRIMARY KEY (step, scope_id)
);`);
      db.prepare(
        'INSERT OR IGNORE INTO merchant_profile ' +
        '(id, scope_id, industry, template_version, chosen_at, template_applied_at) ' +
        "VALUES (1, 'default', 'unspecified', 0, NULL, NULL)"
      ).run();
      const insMod = db.prepare(
        'INSERT OR IGNORE INTO merchant_modules (module_id, scope_id, enabled, config, enabled_at) ' +
        "VALUES (?, 'default', 1, ?, ?)"
      );
      for (const m of modules.active()) insMod.run(m.id, EMPTY_CONFIG, now13);
      const insStep = db.prepare(
        "INSERT OR IGNORE INTO init_progress (step, scope_id, done_at) VALUES (?, 'default', ?)"
      );
      for (const s of STEPS) insStep.run(s, now13);
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* 已经回滚了 */ }
      throw e;
    }
    cur = 13;
  }

  // ⭐⭐⭐ B3 的加法迁移（v0.39.0 · 2026-12-17）
  //
  //   ⚠️⚠️⚠️ **这里刻意不推进 settings.schema_version** —— 这是实施时发现的一个设计缺口，
  //   写在这里是为了让下一个人别"顺手把它改成 14"：
  //
  //   · 为什么不能推进：`scripts/smoke.js` 里有**四条老断言钉死 schema_version === '13'**
  //     （§50 / §61 / §74 / §75），而纪律⑥ ＋《B3-实施方案与范围约束》§1.2 明写
  //     「⛔ 不改 smoke.js 的任何一条老断言」⇒ 一推进版本号，这四条必红。
  //   · 为什么也不能在 db.js 末尾放宽那个严格版本检查：旧代码（回滚目标）里那段检查
  //     原样存在，我们放宽了自己的也没用 —— **旧代码自己**读新库照样抛"版本不匹配" ⇒ 回滚断路。
  //   · 所以 B3 走**表/列级幂等**的加法路线：
  //     两张新表在上面 SCHEMA 里（CREATE TABLE IF NOT EXISTS，每次 open 都跑 ⇒ 幂等）；
  //     两列在这里用「列在不在」判定（不靠版本号）⇒
  //       ① 老断言四条全绿（schema_version 仍是 '13'）；
  //       ② 旧代码读新库照样能启动 ⇒ **「回滚零动作」成立**；
  //       ③ 迁移幂等（跑两次结果一致）。
  //   ⛔ 代价：settings.schema_version 不再精确反映"库里有哪些表"（/healthz 报 13）。
  //     这是**有意为之**，不是漏做。
  {
    const cols14 = tableColumns(db, 'merchant_profile');
    if (!cols14.includes('category')) {
      db.exec("ALTER TABLE merchant_profile ADD COLUMN category TEXT NOT NULL DEFAULT ''");
    }
    if (!cols14.includes('business_type')) {
      db.exec("ALTER TABLE merchant_profile ADD COLUMN business_type TEXT NOT NULL DEFAULT ''");
    }
  }

  // ⭐⭐ B3 返修（2026-12-17）：merchant_scenarios 补 template_version 列。
  //
  //   · 为什么要补：compareScene() 必须能说出「店铺当时应用的是模板第几版」。
  //     没有这一列，模板一升级，店铺会被伪装成最新版 ⇒ B4 的版本提示永远看不到落后。
  //   · ⛔ 不能只改上面 SCHEMA 的建表语句：实施当天已经建过 B3 表的库没有这一列，
  //     CREATE TABLE IF NOT EXISTS 不会补 ⇒ 必须在这里按「列在不在」幂等补列。
  //   · DEFAULT 1 的依据：补列这一刻六个模板全是 v1，历史行应用的就是 v1。
  //   · ⛔ 同样不推进 schema_version（理由见上面那段长注释）。
  {
    const colsScn = tableColumns(db, 'merchant_scenarios');
    if (!colsScn.includes('template_version')) {
      db.exec('ALTER TABLE merchant_scenarios ADD COLUMN template_version INTEGER NOT NULL DEFAULT 1');
    }
  }

  if (cur !== SCHEMA_VERSION) {
    throw new Error(`schema 版本不匹配：数据库是 ${cur}，代码期望 ${SCHEMA_VERSION}`);
  }
  db.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run('schema_version', String(SCHEMA_VERSION), nowIso());
}

/* ---------------------------------------------- 顾客档案的两个字段（schema 9） */

// ⭐ 店主私人备注的上限（跟到店备注一样长）。
const MAX_STAFF_NOTE_LEN = 200;
// ⭐ 所在街区的上限（schema 10）—— 一带／地标，60 字足够。
const MAX_AREA_LEN = 60;

/**
 * 生日归一化：只记**月和日**，不记出生年。
 *
 * ⭐⭐ 为什么只记月日（数据最小化）：
 *   用途只有「这周谁生日」⇒ 月和日就够；出生年对顾客没有价值、对我们是多余的个人信息。
 *   顾客随时可以让店主清掉它。
 *
 * @param {*} raw 店主填的（'3-14' / '03-14' / '3/14' / '03/14'）
 * @returns {string} 'MM-DD'；填不了就返回空串
 */
function normalizeBirthday(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const m = /^(\d{1,2})\s*[-/.]\s*(\d{1,2})$/.exec(s);
  if (!m) return '';
  const mo = Number(m[1]);
  const d = Number(m[2]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

/**
 * 所在街区归一化（schema 10）。
 *
 * ⭐ 只到"一带／附近地标"这一层：⛔ **不是详细地址**（详细地址是另一类敏感数据，
 *   那个 app 不收、隐私政策里也不许承诺）。
 *   ⭐ 空格压成一个、去掉首尾 ⇒ 店主写"学校 那边"和"学校那边"能并成同一组
 *   （店面数据页按街区分组时用得上）。
 *
 * @param {*} raw 顾客自己写的（或店里替顾客记下的）
 * @returns {string} 归一化后的文本；空 ⇒ 返回空串
 */
function normalizeArea(raw) {
  const s = String(raw == null ? '' : raw)
    .replace(/[　]/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_AREA_LEN);
  return s;
}

/* ---------------------------------------------- 三档会员（schema 11） */

// ⭐ 三档：'gold'（默认，谁入会都是）／'pi'（有 Pi 用户名）／'diamond'（支持过这家店）。
// ⛔ 只认这三个值；别的（空的、拼错的、老的）一律当 'gold' —— 不猜、不报错、不让店主看到乱值。
const MEMBER_KINDS = ['gold', 'pi', 'diamond'];
// ⭐⭐ 店主的「店里的待遇」上限（跟给顾客的留言一个量级）。
const MAX_MEMBER_PERK_LEN = 100;

/**
 * 归一化档位：认得的三档原样返回，其余一律 'gold'。
 * ⭐ 为什么要这么"好说话"：档位是店员随手点的，一个空值不该让页面炸掉。
 */
function normalizeMemberKind(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  return MEMBER_KINDS.includes(s) ? s : 'gold';
}

/** 归一化「店里的待遇」：纯文本，最多 MAX_MEMBER_PERK_LEN 个字。 */
function normalizeMemberPerk(raw) {
  return String(raw == null ? '' : raw).trim().slice(0, MAX_MEMBER_PERK_LEN);
}

function open(config) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  if (config.backupEnabled) fs.mkdirSync(config.backupDir, { recursive: true });

  const file = path.join(config.dataDir, 'punchcard.db');
  const db = new DatabaseSync(file);

  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');

  migrate(db);
  return db;
}

function getSetting(db, key, dflt = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : dflt;
}

function setSetting(db, key, value) {
  db.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(key, String(value), nowIso());
}

module.exports = {
  open, getSetting, setSetting, nowIso, SCHEMA_VERSION,
  MAX_STAFF_NOTE_LEN, MAX_AREA_LEN, normalizeBirthday, normalizeArea,
  // ⭐⭐ 三档会员（schema 11）：'gold'（默认）／'pi'（有 Pi 用户名）／'diamond'（支持过店）
  MEMBER_KINDS, MAX_MEMBER_PERK_LEN, normalizeMemberKind, normalizeMemberPerk,
};
