'use strict';
// 网络探针：测容器/宿主到若干目标的连通性，并对比 IPv4 优先 / 默认顺序。
//   docker run --rm -v <app>:/app --entrypoint node <img> /app/scripts/net-probe.js <url> ...
//   ORDER=ipv4first / ipv6first 控制解析顺序
const dns = require('node:dns');
const order = process.env.ORDER || 'default';
if (order !== 'default') dns.setDefaultResultOrder(order);

const targets = process.argv.slice(2);
if (!targets.length) targets.push('https://registry-1.docker.io/v2/');

(async () => {
  console.log(`order=${order}`);
  for (const url of targets) {
    const t0 = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(9000) });
      console.log(`  ${url}  HTTP ${res.status}  ${Date.now() - t0}ms`);
      try { await res.arrayBuffer(); } catch {}
    } catch (e) {
      const c = e && e.cause ? (e.cause.code || e.cause.message) : '';
      console.log(`  ${url}  FAIL ${Date.now() - t0}ms  ${e.message} ${c}`);
    }
  }
})();
