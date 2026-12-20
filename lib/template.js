'use strict';

// 内置模板引擎（F15 的第一个消费方）。
//
// 规则：
//   1. 模板只生成文字，店主自己复制、自己发 —— app 不发送任何消息。
//   2. 事实卡里没有手机号、没有金额、没有筛选标签，所以模板里也不会有。
//   3. ⛔ 不做差异化话术：常客和普通熟客用同一套模板。
//      谁值得特殊对待，是店主的判断，不是我们的。
//   4. v0 每个语言只有一条模板。分档/个性化留给 F16（本地模型写），
//      那时规则仍然是「app 算、AI 写、店主定」。

const TEMPLATES = {
  id: 'Halo {name}, salam dari {shop}. Sudah lama tidak mampir, kami kangen. Kapan-kapan mampir lagi ya.',
  en: 'Hi {name}, greetings from {shop}. It has been a while - we miss you. Come by whenever you can.',
  zh: '{name}你好，我们来自{shop}。好久没见了，想你了。什么时候再来坐坐。',
};

// ⭐ 只用"已发布"的语言（SHIPPED_LANGS = en / zh）。
//    印尼语那份留着不删，但不校对、不发出去 —— 不拿它当"验证过的文案"用出去。
const { resolveLang } = require('./i18n');

/** 变量只有三个：顾客称呼、店名、天数。都在事实卡允许的范围内。 */
function render(lang, facts, shopName) {
  const key = resolveLang(lang, 'en');
  const template = TEMPLATES[key] || TEMPLATES.en;
  const name = (facts.name || '').trim() || (key === 'zh' ? '顾客' : 'our customer');
  const shop = (shopName || '').trim() || (key === 'zh' ? '本店' : 'our shop');
  return template
    .replace(/\{name\}/g, name)
    .replace(/\{shop\}/g, shop);
}

module.exports = { render, TEMPLATES };
