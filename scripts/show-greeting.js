'use strict';
// 打印店员首页的问候块（人工看一眼语气对不对）
const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8970';

(async () => {
  const login = await fetch(BASE + '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ pin: process.env.SMOKE_PIN || '1234' }),
    redirect: 'manual',
  });
  const raw = login.headers.getSetCookie ? login.headers.getSetCookie() : [];
  const cookie = raw.map((c) => (/^([^=]+)=([^;]*)/.exec(c) || [])[0]).filter(Boolean).join('; ');
  const page = await fetch(BASE + '/staff', { headers: { Cookie: cookie } });
  const html = await page.text();
  const m = /<div class="card greet">([\s\S]*?)<\/div>/.exec(html);
  if (!m) { console.log('（没找到问候块）'); return; }
  console.log('—— 问候块原文 ——');
  console.log(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  console.log('');
  console.log('—— 它在页面第几个 card ——');
  const cards = html.match(/<div class="card[^"]*"/g) || [];
  cards.slice(0, 4).forEach((c, i) => console.log(`  ${i + 1}. ${c}`));
})();
