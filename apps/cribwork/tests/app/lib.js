/* A small static server and a headless Chromium for the interface tests. */
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const root = path.join(__dirname, '..', '..'), TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json' };
const EMPTY = new Set(); // files other workspaces will add; an empty answer keeps the console clean until then
exports.shots = process.env.SHOTS || '/tmp/app';
exports.start = async function (opt = {}) {
  const missing = [], server = http.createServer((q, r) => {
    const p = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/$/, '/index.html')), ext = path.extname(p);
    fs.readFile(p, (e, b) => { if (e && opt.stand && opt.stand[q.url]) { r.writeHead(200, { 'content-type': TYPES[ext] }); r.end(opt.stand[q.url]); } else if (e) { missing.push(q.url); if (opt.fill !== false && ['.js', '.css'].includes(ext)) { EMPTY.add(q.url); r.writeHead(200, { 'content-type': TYPES[ext] }); r.end(''); } else { r.writeHead(404); r.end(); } } else { r.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'no-store' }); r.end(b); } });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port + '/', browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  return {
    url, browser, missing,
    async page(o = {}) {
      const ctx = await browser.newContext({ viewport: { width: o.w || 1440, height: o.h || 900 }, colorScheme: o.dark ? 'dark' : 'light', hasTouch: !!o.touch }), page = await ctx.newPage(); page.errors = [];
      page.on('pageerror', (e) => page.errors.push('page: ' + e.message + '\n' + (e.stack || '').split('\n').slice(1, 4).join('\n')));
      page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) page.errors.push('console: ' + m.text().slice(0, 600)); else if (process.env.LOUD) console.log('[' + m.type() + ']', m.text().slice(0, 500)); });
      if (!o.welcome) await page.addInitScript(() => { try { localStorage.setItem('cribwork.welcomed', 'true'); } catch (e) {} }); // the first-start question has its own test
      if (o.empty) await page.addInitScript(() => { try { localStorage.setItem('cribwork.noExample', 'true'); } catch (e) {} });
      await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => (process.env.FONTS ? r.continue() : r.abort()));
      await page.goto(url + (o.path || 'index.html')); await page.waitForFunction(() => window.TR && TR.app && TR.app.ws); return page;
    },
    async stop() { await browser.close(); server.close(); }
  };
};
exports.shot = async (page, name) => { await page.waitForTimeout(350); await page.screenshot({ path: path.join(exports.shots, name + '.png') }); };
