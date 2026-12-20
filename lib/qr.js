'use strict';

// 二维码生成。底层是 vendored 的 qrcode-generator（MIT，见 lib/vendor-qrcode.js）。
//
// 为什么不用 npm 依赖：构建镜像时不能依赖外网（这台机器的 npm registry 很慢，
// 而且构建机未必有 registry-mirror）。vendor 进来后构建零网络、零供应链风险。
//
// ⛔ 二维码里只放 token 或 URL，绝不放手机号、姓名、备注。
// ⛔ 生成的是 inline SVG —— 不产生图片文件、不发额外请求、离线可用。

const qrcode = require('./vendor-qrcode');

/**
 * @param {string} text 二维码内容
 * @param {object} opts { cellSize, margin, dark, light }
 * @returns {string} inline SVG
 */
function svg(text, opts = {}) {
  const value = String(text || '');
  if (!value) throw new Error('qr: 空内容');

  const cellSize = Number(opts.cellSize) || 6;
  const margin = Number(opts.margin) || 2;

  // typeNumber 0 = 自动选版本；纠错等级 M（能扛 15% 污损，足够打印）
  const qr = qrcode(0, 'M');
  qr.addData(value);
  qr.make();

  const tag = qr.createSvgTag({
    cellSize,
    margin,
    scalable: true,
  });

  // 统一配色：深色用近黑，浅色透明（页面背景自己管）
  let out = String(tag)
    .replace(/fill="#ffffff"/gi, 'fill="transparent"')
    .replace(/<svg /i, '<svg role="img" ');

  // ⭐ 可选：把一行字**画进二维码图片里**（opts.label）。
  //   为什么：柜台那张卡是打印出来 / 截图贴柜台的 —— 说明文字如果只在图片外面
  //   （HTML caption），**截图只截二维码就丢了**，而截图贴柜台恰恰是最常见的做法。
  //   画进图片里就丢不了。
  //   字号按字宽自动缩（中文算 1 em，ASCII 算 0.55 em），保证不溢出。
  const label = String(opts.label || '').trim();
  if (label) {
    const { esc } = require('./view');
    const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(out);
    if (vb) {
      const w = Number(vb[1]);
      const h = Number(vb[2]);
      const band = Math.max(30, Math.round(h * 0.17));
      let em = 0;
      for (const ch of label) em += /[\u2E80-\uFFFF]/.test(ch) ? 1 : 0.55;
      const fs = Math.max(12, Math.min(Math.round(h * 0.11), Math.floor((w * 0.92) / Math.max(em, 1))));
      out = out
        .replace(/viewBox="0 0 \d+ \d+"/, `viewBox="0 0 ${w} ${h + band}"`)
        .replace('</svg>',
          `<text x="${w / 2}" y="${h + band * 0.62}" text-anchor="middle" ` +
          `font-family="system-ui,-apple-system,'Segoe UI',Roboto,'Microsoft YaHei',sans-serif" ` +
          `font-size="${fs}" fill="#1c1b19">${esc(label)}</text></svg>`);
    }
  }
  return out;
}

/** 页面里用的一个二维码块（带说明文字）。 */
function block(text, caption, opts = {}) {
  const { esc } = require('./view');
  return `<div class="qr">
  ${svg(text, opts)}
  ${caption ? `<p class="hint">${esc(caption)}</p>` : ''}
</div>`;
}

module.exports = { svg, block };
