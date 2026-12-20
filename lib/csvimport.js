'use strict';

// ⭐⭐ v0.12.0：导入现有名单。
//
// 作者 2026-11-22：「缺的行业功能，能补的先补上。」—— 这是四样真缺口里的第一样：
//   店主换一个新 app，最头疼的是**手上已经有一份名单**（微信、Excel、纸质本）。
//   没有导入，就得一个一个重新录 —— 那这条产品线没人愿意用第二次。
//
// ⭐ 这个文件只做**解析**：把一段贴过来的文字变成一行行的人。
//   碰库的事在 routes-staff.js（那边管判重、备份、留痕、提示文案）。
//
// ⭐⭐⭐ 口径（三条，写死在这儿，别处另来一套）：
//   ① 只导**身份与联系方式**：姓名、手机号、邮箱、社交账号、同意被联系。
//   ② ⛔ **不导历史** —— 到店次数、备注、常点一律不导。
//      常点是**算出来的**（从备注里数词频），导进来就是假的；
//      备注挂在到店记录上，导了就等于凭空造一次到店。
//   ③ **只有手机号判重** —— 邮箱、社交账号不判重（一家人共用是常事）。
//      已经在册的手机号 ⇒ **跳过、不覆盖**（保护店主已有的到店次数和常点）。
//
// ⭐ 表头中英文都认；认不出就按位置猜（姓名、手机号、邮箱、社交账号）。
// ⭐ 零依赖：CSV 解析自己写 —— 这个 app 不装任何运行时依赖。

/** 一次最多导多少行 —— 防手滑把一整本通讯录贴进来。 */
const MAX_ROWS = 5000;

/** 单个字段最长（导入进来的东西都要显示在页面上，截一下）。 */
const MAX_FIELD = 200;

/* ------------------------------------------------------------------ 表头词表 */

// ⭐ 表头**中英文都认** —— 老外导出的表是英文，店主自己做的表多半是中文。
//   词表按「种类」分组；一个表头先精确匹配，再看中文词的包含匹配
//   （「顾客姓名(必填)」这种带后缀的精确匹配不上，但「姓名」在里头）。
const ALIASES = {
  phone: [
    'phone', 'phonenumber', 'mobile', 'mobilenumber', 'tel', 'telephone', 'cell', 'cellphone', 'contactnumber',
    '手机', '手机号', '手机号码', '电话', '电话号码', '联系电话', '联系号码', '号码',
  ],
  email: [
    'email', 'emailaddress', 'mail', 'mailaddress',
    '邮箱', '电子邮箱', '电子邮件', '邮件', '电邮',
  ],
  social: [
    'social', 'socialaccount', 'socialmedia', 'wechat', 'weixin', 'whatsapp', 'telegram',
    'instagram', 'facebook', 'handle', 'messenger',
    '社交', '社交账号', '社交账户', '社交媒体', '微信', '微信号', '微信账号', '公众号', '其他联系方式',
  ],
  consent: [
    'consent', 'consented', 'agreed', 'agree', 'optin', 'optinin', 'permission', 'allowed',
    'maycontact', 'maybecontacted', 'contactallowed',
    '同意', '同意被联系', '已同意', '允许联系', '可以联系', '可否联系', '允许', '已授权',
  ],
  name: [
    'name', 'fullname', 'customername', 'membername', 'nickname', 'customer', 'member', 'person',
    '姓名', '名字', '顾客', '顾客姓名', '客户', '客户姓名', '会员', '会员姓名', '昵称', '联系人', '人名',
  ],
};

// ⭐⭐ 历史数据（到店次数、备注…）的表头 —— 认出来，但**一律不导**。
//   认出来是为了能告诉店主「这几列我们没导」，而不是悄悄丢掉。
const HISTORY_ALIASES = {
  visits: [
    'visits', 'visit', 'visitcount', 'numberofvisits', 'count', 'times',
    '到店', '到店次数', '到店次數', '来访', '来访次数', '次数',
  ],
  last: [
    'lastvisit', 'lastseen', 'lastvisitdate',
    '最后到店', '上次到店', '最近到店', '最后到访',
  ],
  created: [
    'joinedon', 'joined', 'created', 'createdat', 'signup', 'firstseen',
    '入会日期', '入会时间', '加入时间', '注册时间', '创建日期',
  ],
  note: [
    'note', 'notes', 'lastnote', 'usuallywants', 'usual', 'usualorder', 'preference', 'order',
    '备注', '常点', '最近一次备注', '偏好', '口味', '喜欢',
  ],
};

// ⭐ 判「中文词」的依据：**只有中文别名才允许包含匹配**。
//   英文词一旦允许包含匹配，我们自己导出文件顶部那行水印
//   （"… Contains 8 customer records."）就会被当成表头 —— 那是灾难。
const CJK = /[\u4e00-\u9fff]/;

/** 表头归一化：去空白、下划线、连字符、括号、标点。 */
function normHeader(h) {
  return String(h == null ? '' : h)
    .toLowerCase()
    .replace(/[\s_\-()（）\[\]:：.、,，/\\"'’]+/g, '');
}

/** 这个表头是哪一类？认不出就返回空串。 */
function kindOfHeader(h) {
  const n = normHeader(h);
  if (!n) return '';
  // 精确匹配
  for (const kind of ['phone', 'email', 'social', 'consent', 'name']) {
    for (const a of ALIASES[kind]) {
      if (n === normHeader(a)) return kind;
    }
  }
  // 包含匹配：**只对中文别名**（见上面的 CJK 说明）
  for (const kind of ['phone', 'email', 'social', 'consent', 'name']) {
    for (const a of ALIASES[kind]) {
      if (!CJK.test(a)) continue;
      const an = normHeader(a);
      if (an.length >= 2 && n.includes(an)) return kind;
    }
  }
  return '';
}

/** 这个表头是不是「历史数据」那一类（认出来但不导）。 */
function historyOfHeader(h) {
  const n = normHeader(h);
  if (!n) return '';
  for (const kind of ['visits', 'last', 'created', 'note']) {
    for (const a of HISTORY_ALIASES[kind]) {
      if (n === normHeader(a)) return kind;
    }
  }
  for (const kind of ['visits', 'last', 'created', 'note']) {
    for (const a of HISTORY_ALIASES[kind]) {
      if (!CJK.test(a)) continue;
      const an = normHeader(a);
      if (an.length >= 2 && n.includes(an)) return kind;
    }
  }
  return '';
}

/* ------------------------------------------------------------------ 解析 */

/**
 * CSV / TSV 解析：引号里的分隔符不算分隔符，引号里的换行也不算行尾。
 * ⭐ 自己写 —— 这个 app 零运行时依赖。
 */
function splitRows(text, sep) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cur += '"'; i++; }
        else q = false;
      } else cur += ch;
      continue;
    }
    if (ch === '"') { q = true; continue; }
    if (ch === sep) { row.push(cur); cur = ''; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; continue; }
    cur += ch;
  }
  if (cur.length || row.length) { row.push(cur); rows.push(row); }
  return rows.map((r) => r.map((c) => String(c).trim()));
}

/** 没有分隔符时：一行一个人。能从行里分出「姓名 + 手机号」就分出来。 */
function splitLines(text) {
  return String(text || '').replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      // 整行就是一个号码
      if (/^\+?\d[\d\s\-()]{5,}$/.test(line)) return ['', line];
      // 「姓名 + 号码」：姓名里可以有空格，号码那头允许逗号分号（多个号码）
      const m = /^(.*?)[\s,，、;；]+(\+?\d[\d\s\-(),，;；]{5,})$/.exec(line);
      if (m && m[1].trim()) return [m[1].trim(), m[2].trim()];
      return [line];
    });
}

/** 用哪种分隔符？按「平均每行几格」最高的那个来。 */
function detectSep(text) {
  const head = String(text || '').slice(0, 20000);
  let best = ',';
  let bestScore = 0;
  for (const sep of [',', '\t', ';']) {
    const rows = splitRows(head, sep).filter((r) => r.some((c) => c !== ''));
    if (!rows.length) continue;
    const avg = rows.reduce((n, r) => n + r.length, 0) / rows.length;
    if (avg > bestScore) { bestScore = avg; best = sep; }
  }
  return { sep: best, score: bestScore };
}

/**
 * 找表头行。
 * ⭐ 我们自己的导出文件顶部有一行「事实陈述」⇒ 表头**不在第 0 行**，
 *   所以要按内容找，不能假定第一行就是表头。
 */
function findHeader(rows) {
  const limit = Math.min(rows.length, 30);
  for (let i = 0; i < limit; i++) {
    const kinds = rows[i].map(kindOfHeader);
    const hits = kinds.filter(Boolean).length;
    // ⭐ 至少两列认出来才算表头 —— 只认出一列可能只是正文里的一句话
    //   （我们自己导出的那行水印里就有「顾客」两个字）。
    if (hits >= 2) return { index: i, kinds };
    // 只认出一列、但这一行不止一格 ⇒ 也算表头（「姓名,备注」这种）。
    if (hits === 1 && rows[i].length >= 2) return { index: i, kinds };
  }
  return null;
}

/* --------------------------------------------------------------- 同意的取值 */

const CONSENT_YES = new Set(['y', 'yes', 'true', '1', 't', '是', '同意', '已同意', '允许', '可以', 'ok', '✓', '√', '✔']);
const CONSENT_NO = new Set(['n', 'no', 'false', '0', 'f', '否', '不同意', '不允许', '×', '✗']);

/**
 * 「同意被联系」那一列的值。
 * @returns {true|false|null} null = 这一列没写 ⇒ 由调用方决定（默认不勾）
 */
function consentValue(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s) return null;
  if (CONSENT_YES.has(s)) return true;
  if (CONSENT_NO.has(s)) return false;
  return null;
}

/* ------------------------------------------------------------------ 主入口 */

/**
 * 把一段文字变成一行行的人。
 *
 * @param {string} text 店主贴进来 / 上传的那段东西
 * @returns {{people: Array, hadHeader: boolean, ignored: string[], totalRows: number}}
 *   people 里每一项：{ name, phone, email, social, consent }
 *   ignored：认出来但**故意不导**的列（历史数据）
 */
function read(text) {
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const empty = { people: [], hadHeader: false, ignored: [], totalRows: 0 };
  if (!raw.trim()) return empty;

  const { sep, score } = detectSep(raw);

  // ── 一行一个人（微信里复制出来的名单最常见的样子）──
  if (score < 1.5) {
    const rows = splitLines(raw).slice(0, MAX_ROWS);
    const people = [];
    for (const r of rows) {
      const p = personFromCells(r, { name: 0, phone: 1 });
      if (p) people.push(p);
    }
    return { people, hadHeader: false, ignored: [], totalRows: rows.length };
  }

  // ── 有分隔符：CSV / TSV ──
  const rows = splitRows(raw, sep).filter((r) => r.some((c) => c !== ''));
  const head = findHeader(rows);
  const ignored = [];
  let map;
  let dataRows;

  if (head) {
    map = {};
    head.kinds.forEach((k, i) => {
      // ⭐ 同一类只认**第一列**（后面再出现的同名列不重复导）。
      if (k && map[k] === undefined) map[k] = i;
    });
    // 认出来但故意不导的列：记下来，好告诉店主「这几列我们没导」。
    rows[head.index].forEach((cell) => {
      if (historyOfHeader(cell) && !ignored.includes(cell)) ignored.push(cell);
    });
    dataRows = rows.slice(head.index + 1);
  } else {
    // 认不出表头 ⇒ 按位置猜：姓名、手机号、邮箱、社交账号。
    map = { name: 0, phone: 1, email: 2, social: 3 };
    dataRows = rows;
  }

  const people = [];
  for (let i = 0; i < dataRows.length && people.length < MAX_ROWS; i++) {
    const p = personFromCells(dataRows[i], map);
    if (p) people.push(p);
  }
  return { people, hadHeader: !!head, ignored, totalRows: dataRows.length };
}

/** 一行 → 一个人。姓名和联系方式一个都没有 ⇒ 这行不算人（空行/表尾）。 */
function personFromCells(cells, map) {
  const get = (kind) => {
    const i = map[kind];
    if (i === undefined) return '';
    return String(cells[i] == null ? '' : cells[i]).trim().slice(0, MAX_FIELD);
  };
  const name = get('name');
  const phone = get('phone');
  const email = get('email');
  const social = get('social');
  if (!name && !phone && !email && !social) return null;
  return {
    name,
    phone,
    email,
    social,
    consent: consentValue(get('consent')),
  };
}

module.exports = {
  read,
  detectSep,
  findHeader,
  kindOfHeader,
  historyOfHeader,
  consentValue,
  splitRows,
  splitLines,
  normHeader,
  MAX_ROWS,
  MAX_FIELD,
};
