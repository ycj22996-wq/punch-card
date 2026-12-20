'use strict';

const MAX_BODY = 256 * 1024;

// ⭐⭐ 时区探测用的那一行 JS 的 sha256 —— CSP 用哈希放行它。
//   为什么要它：v0.11.4 起页面里有**唯一一行** JS（读浏览器时区 → 写 cookie），
//   别的什么都还是纯 HTML ＋ CSS。
//   ⭐ 用**哈希**而不是 'unsafe-inline'：CSP 只放行这一行的**精确字节**，
//   别的内联脚本照样被拦（'unsafe-inline' 会把门全打开）。
//   ⚠️ 那行 JS 的内容一个字都不能改 —— 改了哈希就对不上，浏览器会静默拦掉它。
const { TZ_SCRIPT_SHA256 } = require('./time');
// ⭐⭐ 一键复制那一行 JS 的 sha256（v0.13.2）—— 同样用哈希放行，不开 'unsafe-inline'。
const { COPY_SCRIPT_SHA256 } = require('./copy');
// ⭐⭐ 撒花那一行 JS 的 sha256（v0.17.0）—— 同样用哈希放行，不开 'unsafe-inline'。
const { CELEBRATE_SCRIPT_SHA256 } = require('./celebrate');
// ⭐⭐ v0.33.0：记忆翻牌那一行 JS 的 sha256 —— 同样用哈希放行，不开 'unsafe-inline'。
//   ⭐ 那一行**不认识任何具体数据**（卡面文字都在 data 属性里）⇒ 哈希永远一样。
const { GAME_SCRIPT_SHA256 } = require('./minigame');
// ⭐⭐ v0.36.0：反应速度那一行 JS 的 sha256 —— 同样用哈希放行。
//   ⭐ 那一行**不认识任何具体数据**（文案/上下限都在 data 属性里）⇒ 哈希永远一样。
const { REACTION_SCRIPT_SHA256 } = require('./reaction');

/* ================================================================
   ⭐⭐⭐ v0.21.0：公网挂载路径适配（作者 2026-11-29「按项目方最新消息执行功能更新」）
   ================================================================
   背景 —— 全部来自对正在跑的网关镜像的实测，不是推测：

   ① SoloHost 的网关把 app 挂在 https://<host>/apps/<slug>/ 下，
      转发给 app 时**把这段前缀剥掉了**（server.mjs:293-294）：
        upstreamPath = (slash < 0 ? '/' : rest.slice(slash)) + (url.search ?? '')
      ⇒ app 收到的是 /join、/staff …，而浏览器看到的地址是 /apps/<slug>/join。
   ② 网关**不转发任何前缀信息**（只加 x-forwarded-for / -proto / -host），
      ⇒ app **无法知道自己被挂在哪个前缀下**。
   ③ 于是页面上每一个绝对路径链接（href="/join"）在公网入口上都会 404。

   ⭐⭐ 本次的解法（不猜、不配、不依赖平台）：
     **把站内绝对路径换成相对路径。**
     app 看到的路径与浏览器看到的路径只差**一段固定前缀**，
     所以两边的「相对关系」完全一样 ——
       app 里   /m/TOKEN → /privacy   要往上一级   ⇒ ".."
       浏览器里 /apps/slug/m/TOKEN → /apps/slug/privacy 也要往上一级 ⇒ 还是 ".."
     ⇒ 同一个相对路径在两种情况下都指向正确的地方，**app 不需要知道前缀**。

   ⛔ 只在**经网关**的请求上换算：直连（店里局域网、本机 localhost:18080、
      离线单机）**一个字节都不改** ⇒ 本地模式行为/页面字节/已有断言全部原样。
   ⛔ 不用 <base> 标签：CSP 里 base-uri 是 'none'，要放行就得削弱它 —— 不值得。
   ⛔ 不用「整页字符串重写」：会改到内联脚本的字节 ⇒ CSP 的 sha256 对不上 ⇒ 页面瘫。
      所以**只改属性值**，<script>…</script> 整段原样跳过。
   ================================================================ */

/** 这次请求是不是从 SoloHost 网关进来的？
 *  网关转发时会加 x-forwarded-host（并把 host 改写成内网地址）；
 *  直连（店里局域网 / 本机）不会有这个头。
 */
function isGatewayReq(req) {
  return !!req.headers['x-forwarded-host'];
}

/**
 * ⭐⭐ v0.21.0：把一个站内绝对路径换算成「相对当前页」的相对路径。
 *
 * 这里的「相对」是按 app 自己看到的路径算的（不含网关加的那段前缀），
 * 但因为前缀对当前页和目标页是**同样的一段**，所以算出来的相对路径
 * 在浏览器那一边指向的正好是「同一个目标」+ 前缀 ⇒ 两边都对。
 *
 * @param {string} fromPath app 看到的当前路径（如 /m/TOKEN）
 * @param {string} toPath   app 看到的目标路径（如 /privacy）
 * @returns {string} 相对路径（如 ../privacy）
 */
function relPath(fromPath, toPath) {
  const fromSegs = String(fromPath || '/').split('/').filter(Boolean);
  const toSegs = String(toPath || '/').split('/').filter(Boolean);
  // 当前页的「目录」＝ 去掉最后一段（最后一段是页面本身）。
  const dirSegs = fromSegs.slice(0, Math.max(0, fromSegs.length - 1));
  let c = 0;
  while (c < dirSegs.length && c < toSegs.length && dirSegs[c] === toSegs[c]) c++;
  const up = dirSegs.length - c;
  const tail = toSegs.slice(c);
  let out = '';
  for (let i = 0; i < up; i++) out += '../';
  if (!tail.length) return out || './';
  return out + tail.join('/');
}

/** 把 Location 里的路径部分换算成相对路径（查询串原样保留）。 */
function relLocation(fromPath, loc) {
  const s = String(loc == null ? '' : loc);
  if (!s.startsWith('/') || s.startsWith('//')) return s;   // 绝对 URL ⇒ 不动
  const qi = s.indexOf('?');
  const path = qi < 0 ? s : s.slice(0, qi);
  const query = qi < 0 ? '' : s.slice(qi);
  return relPath(fromPath, path) + query;
}

// 只改这三个属性，且值必须是「以单个 / 开头的站内路径」。
const ABS_ATTR_DQ = /\b(href|action|src)\s*=\s*"(\/[^"]*)"/g;
const ABS_ATTR_SQ = /\b(href|action|src)\s*=\s*'(\/[^']*)'/g;
// <script>…</script> 整段跳过 —— 里面的字节一个都不能动（CSP 靠 sha256 放行）。
const SCRIPT_BLOCK = /<script\b[^>]*>[\s\S]*?<\/script>/gi;

function relAttrsIn(chunk, fromPath) {
  const fix = (m0, attr, value) => {
    if (value.startsWith('//')) return m0;              // //host ⇒ 外链，别动
    return attr + '="' + relLocation(fromPath, value) + '"';
  };
  let out = chunk.replace(ABS_ATTR_DQ, fix);
  out = out.replace(ABS_ATTR_SQ, (m0, attr, value) => {
    if (value.startsWith('//')) return m0;
    return attr + "='" + relLocation(fromPath, value) + "'";
  });
  return out;
}

/**
 * ⭐ v0.21.0：把页面里的站内绝对路径换算成相对路径（**只在经网关时**）。
 * 直连时原样返回 ⇒ 本地/离线模式一个字节都不变。
 */
function relHtml(fromPath, html) {
  const s = String(html == null ? '' : html);
  let out = '';
  let last = 0;
  let m;
  SCRIPT_BLOCK.lastIndex = 0;
  while ((m = SCRIPT_BLOCK.exec(s)) !== null) {
    out += relAttrsIn(s.slice(last, m.index), fromPath);
    out += m[0];                                  // 脚本整段原样
    last = m.index + m[0].length;
  }
  out += relAttrsIn(s.slice(last), fromPath);
  return out;
}

/* ================================================================
   ⭐⭐⭐ v0.28.0：经网关时，站内链接改成「前缀绝对路径」
   ================================================================
   为什么 —— 这是**实测出来的真缺陷**，不是推测：

     相对路径有个前提：浏览器看到的那个网址**末尾带斜杠**。
     可公网门面网址是 https://<host>/apps/<slug> —— **不带**末尾斜杠
     （平台给的就是这个形态；app 自己认出来的 public_base 也是这个形态）。
     而相对链接是按「当前页的目录」算的：
       页面 .../apps/<slug>     → 相对 "join" 解析成 .../apps/join          ❌ 404
       页面 .../apps/<slug>/    → 相对 "join" 解析成 .../apps/<slug>/join  ✅
     ⇒ **同一个门面，网址末尾差一个斜杠，「入会」按钮就是 404。**
     （实测 2026-12-15：GET https://vikemat5963b.solohost.net/apps/join ⇒ HTTP 404）

   修法（不猜、不配、不依赖平台改行为）：
     app 其实**知道**自己的公网前缀 —— public_base = ${proto}://${host}/apps/${appSlug}
     （见 server.js 的 publicBaseFromCtx），而且它**自己打过一次**
     <public_base>/privacy 拿到 200 才写 public_base_verified=1
     ⇒ 这个前缀是**被证实过**的，不是猜的。
     ⇒ 经网关时，站内链接直接写成 /apps/<slug>/xxx —— **从根路径起算**，
        跟浏览器地址栏长什么样**完全无关** ⇒ 末尾有没有斜杠都不影响。

   ⛔ 闸门：只有 public_base_verified=1 才用；没自检过（刚装上、还没探通）
     ⇒ 退回 v0.21.0 的相对路径（一字不变）。
   ⛔ 直连（店里局域网／本机／离线）⇒ 一个字节都不动。
   ⛔ <script> 整段跳过 —— 里面的字节一个都不能改（CSP 靠 sha256 放行）。
   ================================================================ */

/** 把站内绝对路径加上公网前缀（查询串原样保留）。 */
function absLocation(loc, prefix) {
  const s = String(loc == null ? '' : loc);
  if (!s.startsWith('/') || s.startsWith('//')) return s;   // 绝对 URL ⇒ 不动
  return String(prefix || '') + s;
}

function absAttrsIn(chunk, prefix) {
  const fix = (m0, attr, value) => {
    if (value.startsWith('//')) return m0;              // //host ⇒ 外链，别动
    return attr + '="' + absLocation(value, prefix) + '"';
  };
  let out = chunk.replace(ABS_ATTR_DQ, fix);
  out = out.replace(ABS_ATTR_SQ, (m0, attr, value) => {
    if (value.startsWith('//')) return m0;
    return attr + "='" + absLocation(value, prefix) + "'";
  });
  return out;
}

/** ⭐⭐ v0.28.0：把页面里的站内绝对路径换算成「前缀绝对路径」（**只在经网关时**）。 */
function absHtml(html, prefix) {
  const s = String(html == null ? '' : html);
  let out = '';
  let last = 0;
  let m;
  SCRIPT_BLOCK.lastIndex = 0;
  while ((m = SCRIPT_BLOCK.exec(s)) !== null) {
    out += absAttrsIn(s.slice(last, m.index), prefix);
    out += m[0];                                  // 脚本整段原样
    last = m.index + m[0].length;
  }
  out += absAttrsIn(s.slice(last), prefix);
  return out;
}

function parseCookies(header) {
  const out = Object.create(null);
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

function readBody(req, max) {
  // ⭐ 某些端点要收比默认更大的请求体（店主上传收款码图片）。
  //   默认上限不变 —— 它是这条局域网端口上唯一的体积闸门，不能为了一个上传口就整体放开。
  const limit = Number.isFinite(max) && max > 0 ? max : MAX_BODY;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * 解析 multipart/form-data（浏览器上传文件用的那种）。
 *
 * ⭐ 只取我们需要的东西：普通字段 + 每个文件字段的**字节**、文件名、内容类型。
 * ⛔ 文件名**只用来读、不用来存** —— 我们不往磁盘写店主传的文件，
 *    所以不存在路径穿越这一类问题。
 * @returns {{fields: object, files: object}|null}
 */
function parseMultipart(buf, contentType) {
  const ct = String(contentType || '');
  if (!/multipart\/form-data/i.test(ct)) return null;
  const bm = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
  if (!bm) return null;
  const boundary = String(bm[1] || bm[2] || '').trim();
  if (!boundary) return null;

  const sep = Buffer.from('--' + boundary, 'latin1');
  const fields = Object.create(null);
  const files = Object.create(null);

  let pos = buf.indexOf(sep);
  while (pos >= 0) {
    const start = pos + sep.length;
    // 结束标记 "--boundary--"
    if (buf.slice(start, start + 2).toString('latin1') === '--') break;

    let head = start;
    if (buf.slice(head, head + 2).toString('latin1') === '\r\n') head += 2;

    const headerEnd = buf.indexOf('\r\n\r\n', head, 'latin1');
    if (headerEnd < 0) break;
    const headerText = buf.slice(head, headerEnd).toString('utf8');

    const bodyStart = headerEnd + 4;
    const next = buf.indexOf(sep, bodyStart);
    if (next < 0) break;
    let bodyEnd = next;
    if (buf.slice(bodyEnd - 2, bodyEnd).toString('latin1') === '\r\n') bodyEnd -= 2;

    const nameM = /name="([^"]*)"/i.exec(headerText);
    const fileM = /filename="([^"]*)"/i.exec(headerText);
    const typeM = /content-type:\s*([^\r\n;]+)/i.exec(headerText);
    if (nameM) {
      const name = nameM[1];
      if (fileM) {
        files[name] = {
          filename: fileM[1] || '',
          contentType: typeM ? String(typeM[1]).trim().toLowerCase() : '',
          data: buf.slice(bodyStart, bodyEnd),
        };
      } else {
        fields[name] = buf.slice(bodyStart, bodyEnd).toString('utf8');
      }
    }
    pos = next;
  }
  return { fields, files };
}

function parseBody(buf, contentType) {
  const ct = String(contentType || '');
  if (ct.includes('application/json')) {
    if (!buf.length) return Object.create(null);
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : Object.create(null);
  }
  const params = new URLSearchParams(buf.toString('utf8'));
  const out = Object.create(null);
  for (const [k, v] of params) out[k] = v;
  return out;
}

function compile(pattern) {
  const keys = [];
  const source = pattern.replace(/:[A-Za-z0-9_]+/g, (m) => {
    keys.push(m.slice(1));
    return '([^/]+)';
  });
  return { rx: new RegExp('^' + source + '$'), keys };
}

function createRouter() {
  const routes = [];

  function add(method, pattern, handler, opts) {
    const { rx, keys } = compile(pattern);
    routes.push({ method, rx, keys, handler, maxBody: (opts && opts.maxBody) || 0 });
  }

  return {
    get: (p, h) => add('GET', p, h),
    // ⭐ opts.maxBody：这个端点允许的请求体上限（0 ＝ 用默认的）。
    post: (p, h, opts) => add('POST', p, h, opts),
    routes,
  };
}

function match(router, method, pathname) {
  for (const r of router.routes) {
    if (r.method !== method) continue;
    const m = r.rx.exec(pathname);
    if (!m) continue;
    const params = Object.create(null);
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    return { handler: r.handler, params, maxBody: r.maxBody };
  }
  return null;
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  // ⭐ script-src 只放行**五行**内联脚本的 sha256 —— 不是 'unsafe-inline'。
  //   ① 时区探测那一行（v0.11.4）② 一键复制那一行（v0.13.2）③ 撒花只撒一次那一行（v0.17.0）
  //   ④ 记忆翻牌那一行（v0.33.0）⑤ 反应速度那一行（v0.36.0）。
  //   五行各自一个哈希条目，改动其中一行不影响另一行。
  'Content-Security-Policy':
    "default-src 'none'; "
    + `script-src 'sha256-${TZ_SCRIPT_SHA256}' 'sha256-${COPY_SCRIPT_SHA256}' 'sha256-${CELEBRATE_SCRIPT_SHA256}' 'sha256-${GAME_SCRIPT_SHA256}' 'sha256-${REACTION_SCRIPT_SHA256}'; `
    + "style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'",
};

function send(res, status, headers, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function makeContext(req, res, url, opts) {
  // ⭐⭐ v0.21.0：这一次请求是不是从网关进来的（决定要不要换算相对路径）。
  const gateway = isGatewayReq(req);
  // ⭐⭐ v0.28.0：经网关 ＋ 本 app 已经**自检过**自己的公网入口
  //   ⇒ 站内链接用「前缀绝对路径」（跟浏览器地址栏末尾有没有斜杠无关）。
  //   没自检过 ⇒ publicPrefix 为空 ⇒ 退回 v0.21.0 的相对路径。
  const publicPrefix = (gateway && opts && opts.publicPrefix) ? String(opts.publicPrefix) : '';
  const ctx = {
    req,
    res,
    url,
    method: req.method,
    params: Object.create(null),
    query: url.searchParams,
    body: Object.create(null),
    // ⭐ 只有 multipart 上传才会有东西：{ 字段名: { filename, contentType, data } }
    files: Object.create(null),
    cookies: parseCookies(req.headers.cookie),
    // ⭐⭐ v0.21.0：经网关 = true ⇒ 站内链接/跳转换算成相对路径（公网挂载路径适配）。
    gateway,
    html(str, status = 200) {
      const body = gateway
        ? (publicPrefix ? absHtml(str, publicPrefix) : relHtml(url.pathname, str))
        : str;
      send(res, status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body);
    },
    json(obj, status = 200) {
      send(res, status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        JSON.stringify(obj));
    },
    text(str, status = 200) {
      send(res, status, { 'Content-Type': 'text/plain; charset=utf-8' }, str);
    },
    // ⭐ 二进制出口（店主传的那张收款码图片）。
    //   只认调用方给的 MIME；⛔ 不做内容嗅探、不猜类型。
    blob(buf, mime) {
      send(res, 200, {
        'Content-Type': String(mime || 'application/octet-stream'),
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
      }, buf);
    },
    redirect(loc, status = 302) {
      // ⭐⭐ v0.21.0：经网关时 Location 也要带上前缀 ⇒ 换成相对路径（与页面里的链接同一套算法）。
      // ⭐⭐ v0.28.0：已自检过 ⇒ 用「前缀绝对路径」（末尾斜杠无关）；没自检过 ⇒ 仍旧相对路径。
      const target = gateway
        ? (publicPrefix ? absLocation(loc, publicPrefix) : relLocation(url.pathname, loc))
        : loc;
      send(res, status, { Location: target, 'Cache-Control': 'no-store' }, '');
    },
    setCookie(name, value, opts = {}) {
      const bits = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax', 'HttpOnly'];
      if (opts.maxAge) bits.push(`Max-Age=${opts.maxAge}`);
      if (opts.secure) bits.push('Secure');
      const prev = res.getHeader('Set-Cookie');
      const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
      list.push(bits.join('; '));
      res.setHeader('Set-Cookie', list);
    },
    clearCookie(name) {
      const prev = res.getHeader('Set-Cookie');
      const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
      list.push(`${name}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly`);
      res.setHeader('Set-Cookie', list);
    },
  };
  return ctx;
}

/** 从请求头还原这个实例对外的基地址（局域网 IP 或 Pi 分配的远端域名都靠它）。 */
function baseUrl(ctx) {
  const proto = String(ctx.req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
  // ⭐⭐ v0.21.0：经网关时 host 头被网关改成了**内网地址**（代理上游），
  //   直接用它会得到 "https://172.18.0.5:8970" 这种没人打得开的地址。
  //   网关同时会给出 x-forwarded-host（公网那个域名）⇒ 有它就用它。
  //   直连（局域网 / 本机）没有这个头 ⇒ 行为一个字不变。
  const host = String(ctx.req.headers['x-forwarded-host'] || ctx.req.headers.host || 'localhost');
  return `${proto}://${host}`;
}

/** 只接受站内相对路径，防开放重定向。 */
function safeNext(raw) {
  const v = String(raw || '');
  if (!v.startsWith('/')) return null;
  if (v.startsWith('//')) return null;
  if (v.includes('\\') || v.includes('\r') || v.includes('\n')) return null;
  return v;
}

module.exports = {
  createRouter, match, makeContext, readBody, parseBody, parseMultipart, parseCookies, baseUrl, safeNext, MAX_BODY,
  // ⭐⭐ v0.21.0：公网挂载路径适配。
  // ⭐⭐ v0.28.0：前缀绝对路径（已自检过公网入口时用）。
  isGatewayReq, relPath, relLocation, relHtml, absLocation, absHtml,
};
