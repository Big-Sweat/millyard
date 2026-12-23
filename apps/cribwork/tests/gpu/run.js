/* The graphics-card solver in headless Chromium, on its software adapter (slow, but the same shaders). Run: node tests/gpu/run.js [quick|full|<jobs as json>]
   Needs Playwright; set PLAYWRIGHT to its folder if it isn't on the usual path. */
const http = require('http'), fs = require('fs'), path = require('path'), root = path.join(__dirname, '..', '..');
const { chromium } = require(process.env.PLAYWRIGHT || '/opt/npm-tools/node_modules/playwright');
const page = async (fn) => {
  const s = http.createServer((q, r) => { const p = path.normalize(path.join(root, q.url.split('?')[0])); if (q.url === '/') return r.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>t</title>'); fs.readFile(p, (e, d) => (e || !p.startsWith(root) ? r.writeHead(404).end() : r.writeHead(200, { 'Content-Type': 'text/javascript' }).end(d))); }).listen(0, '127.0.0.1'); await new Promise((r) => s.on('listening', r));
  const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--no-sandbox'] });
  try { const p = await b.newPage(); if (process.env.LOUD) p.on('console', (m) => console.log('  [page]', m.text().slice(0, 600))); await p.goto(`http://localhost:${s.address().port}/`); await p.evaluate(() => { self.W = new Worker('/tests/gpu/worker.js'); self.ask = (...a) => new Promise((r, j) => { W.onmessage = (e) => (e.data.err ? j(Error(e.data.err)) : r(e.data.out)); W.onerror = (e) => j(Error(e.message)); W.postMessage(a); }); }); return await fn((...a) => p.evaluate((a) => self.ask(...a), a)); } finally { await b.close(); s.close(); }
};
module.exports = page; if (require.main !== module) return;
let bad = 0; const yes = (name, ok, more) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${more}`); };
page(async (ask) => {
  const arg = process.argv[2] || 'quick'; if (arg[0] === '[') { for (const j of JSON.parse(arg)) console.log(JSON.stringify(await ask(...j))); return; }
  const i = await ask('info'); yes('adapter', i.ok, `${i.vendor} ${i.name}, software ${i.software}, ${(i.maxBinding / 1e6).toFixed(0)} MB per binding`); if (!i.ok) return;
  const one = async (name, k, o, most, tol = 1e-9, off = 1e-7) => { const r = await ask('linear', name, k, o, true); yes(`${name}${o.limit ? ', cut into small buffers' : ''}`, r.ok && r.its <= most && r.res2 <= tol && r.err <= off, `${r.n} equations, ${r.its} iterations, residual ${r.res2.toExponential(1)}, ${r.err.toExponential(1)} off the direct solver, ${r.bytes.toFixed(0)} bytes per equation, ${r.time.toFixed(1)} s`); };
  const big = arg === 'full', k = big ? 1.6 : 0.8;
  await one('tet10 block', k, {}, 26); await one('hex20 block', k, {}, 46); await one('hex8 block', k, { limit: 2e6 }, 20); await one('stiff and soft, 1000 to 1', k, {}, 28); await one('heat, tet10', k, {}, 28);
  await one('tet10 block', 0.8, { tol: 1e-10 }, 30, 1e-10); await one('slender beam', big ? 1.6 : 1, {}, 160, 1e-5); await one('thin plate, tet10', big ? 1.6 : 0.7, {}, 130, 1e-5); await one('flattened elements', 0.6, {}, 700, 1e-4, 1e-6); // held to the rounding of 64-bit numbers, which is all a part this slender allows
  for (const [w, off] of [['linear', 1e-8], ['large', 1e-6], ['yield', 1e-6], ['heat', 1e-8], ['warming', 1e-8], ['topo', 1e-4]]) { if (!big && w === 'warming') continue; const r = await ask('solve', w); yes(`whole analysis, ${w}`, r.off < off && /card/.test(r.gpu.method) && !/card/.test(r.direct.method), `${r.gpu.method}, ${r.off.toExponential(1)} off the direct solver`); }
  const l = await ask('loss'); yes('card lost between solves', l.before && !l.after && /processor took over/.test(l.said[0]) && l.again, l.said.join(' ')); const d = await ask('odd'); yes('indefinite matrix is left to the processor', !d.answered, 'not answered');
})
  .then(() => process.exit(bad ? 1 : 0)).catch((e) => { console.error('FAIL', e.message); process.exit(1); });
