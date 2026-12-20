'use strict';

const crypto = require('crypto');

// ⭐ 一键复制（作者 2026-11-24：顾客看到电话/微信号之后，怎么更容易存下来）。
//
// ⭐⭐ 为什么必须是**第二行**内联 JS，而不是一个外部 js 文件：
//   CSP 是 `default-src 'none'; script-src 'sha256-<时区那行>'` ——
//   **没有任何 'self'**，所以外部脚本文件根本加载不了。
//   ⇒ 只能再加一行内联脚本，并把它自己的 sha256 也放进 script-src。
//   （时区那行一个字都没动 —— 它的哈希是单独一个条目，不受影响。）
//
// ⛔ 这一行**不发任何请求、不引任何外链** —— app 仍然零出网。
// ⛔ 关掉 JS 也能用：复制按钮变成一个普通按钮（点了没反应），其余照常。
//
// ⚠️ 这一行的内容**一个字都不能改** —— 改了哈希就对不上，浏览器会静默拦掉它。
//    （表现是「复制按钮点了没反应」，不报错，很难查。）

const COPY_SCRIPT = [
  'document.addEventListener("click",function(e){',
  'var el=e.target;',
  'var b=(el&&el.closest)?el.closest("[data-copy]"):null;',
  'if(!b)return;',
  'var v=b.getAttribute("data-copy")||"";',
  'var old=b.textContent;',
  'var ok=function(){b.textContent=b.getAttribute("data-copied")||old;',
  'setTimeout(function(){b.textContent=old;},1500);};',
  'var fb=function(){',
  'var ta=document.createElement("textarea");',
  'ta.value=v;ta.setAttribute("readonly","");',
  'ta.style.position="fixed";ta.style.left="0";ta.style.top="0";ta.style.opacity="0";',
  'document.body.appendChild(ta);',
  'try{ta.focus();ta.select();ta.setSelectionRange(0,v.length);}catch(err){}',
  'var done=false;',
  'try{done=document.execCommand("copy");}catch(err){}',
  'document.body.removeChild(ta);',
  'if(done)ok();',
  '};',
  'if(navigator.clipboard&&navigator.clipboard.writeText){',
  'navigator.clipboard.writeText(v).then(ok,fb);',
  '}else{fb();}',
  '});',
].join('');

// CSP 用的 sha256（base64）。跟上面那行**必须一字不差**。
const COPY_SCRIPT_SHA256 = crypto.createHash('sha256').update(COPY_SCRIPT, 'utf8').digest('base64');

module.exports = { COPY_SCRIPT, COPY_SCRIPT_SHA256 };
