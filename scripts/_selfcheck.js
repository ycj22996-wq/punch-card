/**
 * 自检：① 所有 .js 语法过一遍  ② 页面里用到的 t.xxx 键在发布语言包（en/zh）里都得有。
 * ⛔ 键缺失不会崩，但页面会显示 "undefined" —— 所以这里当失败处理。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const { PACKS, SHIPPED_LANGS } = require(path.join(ROOT, 'lib', 'i18n.js'));

// ── ① 语法 ──
const jsFiles = [];
for (const dir of ['lib', 'scripts']) {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) continue;
  for (const f of fs.readdirSync(full)) {
    if (f.endsWith('.js')) jsFiles.push(path.join(full, f));
  }
}
let syntaxBad = 0;
for (const f of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (e) {
    syntaxBad++;
    console.error(`[SYNTAX] ${path.relative(ROOT, f)}\n${String(e.stderr || e.message).slice(0, 600)}`);
  }
}
console.log(syntaxBad === 0 ? `[OK] 语法：${jsFiles.length} 个文件全过` : `[FAIL] 语法 ${syntaxBad} 个文件挂`);

// ── ② i18n 键 ──
const routeFiles = jsFiles.filter((f) => /routes[-_].*\.js$/.test(f) || /recall\.js$/.test(f) || /view\.js$/.test(f));
const used = new Set();
for (const f of routeFiles) {
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(/\bt\.([a-zA-Z0-9_]+)/g)) used.add(m[1]);
}
// 手工补几个动态取键的（t['xxx'] 形式）
for (const f of routeFiles) {
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(/\bt\[['"]([a-zA-Z0-9_]+)['"]\]/g)) used.add(m[1]);
}
const skip = new Set(['lang', 'locale', 'market', 'setLang']);
let keyBad = 0;
for (const lang of SHIPPED_LANGS) {
  const pack = PACKS[lang];
  for (const k of [...used].sort()) {
    if (skip.has(k)) continue;
    if (pack[k] === undefined) {
      keyBad++;
      console.error(`[KEY] ${lang} 缺 "${k}"`);
    }
  }
}
console.log(keyBad === 0 ? `[OK] i18n：${used.size} 个键在 en/zh 里都齐` : `[FAIL] i18n 缺 ${keyBad} 个键`);

// ── ③ 两个发布语言包键数一致（少一个就是漏翻）──
const enN = Object.keys(PACKS.en).length;
const zhN = Object.keys(PACKS.zh).length;
const onlyEn = Object.keys(PACKS.en).filter((k) => PACKS.zh[k] === undefined);
const onlyZh = Object.keys(PACKS.zh).filter((k) => PACKS.en[k] === undefined);
if (onlyEn.length || onlyZh.length) {
  keyBad++;
  console.error(`[KEY] en 独有: ${onlyEn.join(',') || '无'}`);
  console.error(`[KEY] zh 独有: ${onlyZh.join(',') || '无'}`);
} else {
  console.log(`[OK] en/zh 键数一致：${enN}`);
}

// ── ④ 危险字：**只扫文案值**（键名不算 —— staff_points_reward 只是个键，
//    它显示出来的话是「送什么 / What the shop gives」，合规）。
//    禁止的是「Pi 支付」「兑换」「领取到账」这类顾客端承诺。
const banned = ['pi payment', 'pay with pi', 'pi price', 'redeem', '兑换', '领取到账', '权益到账'];
const hits = [];
for (const lang of SHIPPED_LANGS) {
  for (const [k, v] of Object.entries(PACKS[lang])) {
    if (typeof v !== 'string') continue;
    const low = v.toLowerCase();
    for (const b of banned) if (low.includes(b.toLowerCase())) hits.push(`${lang}.${k}:${b}`);
  }
}
if (hits.length) { keyBad++; console.error(`[FAIL] 文案里有禁用词: ${hits.join(', ')}`); }
else console.log('[OK] 文案里没有 Pi 支付/兑换/领取类字样');

// ── ⑤ 隐私政策正文也扫一遍（它不在语言包里，单独放一个模块）──
try {
  const priv = require(path.join(ROOT, 'lib', 'privacy.js'));
  const pHits = [];
  for (const [lang, body] of Object.entries(priv)) {
    const low = String(body).toLowerCase();
    for (const b of banned) if (low.includes(b.toLowerCase())) pHits.push(`${lang}:${b}`);
  }
  if (pHits.length) { keyBad++; console.error(`[FAIL] 隐私政策里有禁用词: ${pHits.join(', ')}`); }
  else console.log(`[OK] 隐私政策没有禁用词（${Object.keys(priv).join('/')}）`);
} catch (e) {
  keyBad++;
  console.error(`[FAIL] 隐私政策模块读不出来: ${String(e && e.message)}`);
}

process.exit(syntaxBad + keyBad === 0 ? 0 : 1);
