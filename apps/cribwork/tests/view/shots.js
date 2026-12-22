/* node tests/view/shots.js [outdir] [dark|light] [scene ...] : saves a picture of each scene */
const { chromium } = require('/opt/npm-tools/node_modules/playwright'), path = require('path'), fs = require('fs');
(async () => {
  const [out = '/tmp/viewer/shots', theme = 'light', ...names] = process.argv.slice(2); fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--allow-file-access-from-files'] }), p = await b.newPage({ viewport: { width: 1100, height: 740 }, deviceScaleFactor: +process.env.DPR || 1 });
  p.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/ReadPixels/.test(m.text())) console.log('[page]', m.text().slice(0, 600)); }); p.on('pageerror', (e) => console.log('[error]', e.stack.slice(0, 900)));
  await p.goto('file://' + path.join(__dirname, 'index.html') + '#' + theme); await p.waitForTimeout(400);
  const list = names.length ? names : await p.evaluate(() => Object.keys(SCENES).filter((k) => k !== 'big'));
  for (const n of list) { const t = await p.evaluate((n) => { const t0 = performance.now(); scene(n); return performance.now() - t0; }, n); await p.waitForTimeout(500); await p.locator('#stage').screenshot({ path: `${out}/${n}-${theme}.png` }); console.log(n, t.toFixed(0) + ' ms setup', JSON.stringify(await p.evaluate(() => v.stats()))); }
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
