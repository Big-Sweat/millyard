/* End-to-end checks of the interface in a real browser:  node tests/app/run.js [name ...]   Prints ok / FAIL lines. */
const L = require('./lib'), fs = require('fs'), path = require('path'), only = process.argv.slice(2);
let bad = 0; const ok = (c, name, info) => { if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + info)); };
const cube = (() => { // a 20 mm cube as ASCII STL
  const V = [[0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0], [0, 0, 20], [20, 0, 20], [20, 20, 20], [0, 20, 20]], Q = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  return 'solid cube\n' + Q.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]]).map((t) => 'facet normal 0 0 0\nouter loop\n' + t.map((i) => 'vertex ' + V[i].join(' ')).join('\n') + '\nendloop\nendfacet').join('\n') + '\nendsolid cube\n';
})();
const drop = (page, name, text) => page.evaluate(([n, t]) => { const d = new DataTransfer(); d.items.add(new File([t], n)); window.dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); }, [name, text]);
const solved = (page, i = 0) => page.waitForFunction((k) => { const a = TR.app.doc.analyses[k]; return a && ['solved', 'failed'].includes(TR.app.status(a.id)) && !TR.app.job; }, i, { timeout: 90000 });

const T = {
  async first(s) {
    const p = await s.page({}), t = Date.now(); await solved(p); await p.waitForFunction(() => { const q = TR.analyze.stage.shown(); return q && q.f; });
    ok(true, 'first visit shows a solved example', ((Date.now() - t) / 1000).toFixed(1) + ' s'); const d = await p.evaluate(() => TR.app.rpc('summary', { id: TR.app.doc.analyses[0].id })); ok(d.reactions.ok, 'reactions balance the loads', (d.reactions.gap * 100).toFixed(3) + '% off');
    /* change an input: results go stale, undo brings them back */
    await p.evaluate(() => TR.analyze.select(TR.app.doc.analyses[0].loads[1].id)); await p.waitForSelector('.p-details [data-k=mag] input'); await p.fill('.p-details [data-k=mag] input', '0.5 kip'); await p.press('.p-details [data-k=mag] input', 'Enter');
    ok(await p.evaluate(() => TR.app.status(TR.app.doc.analyses[0].id) === 'stale' && Math.abs(TR.app.doc.analyses[0].loads[1].mag - 2224.11) < 0.1), 'typed units are read and results go out of date'); await p.evaluate(() => TR.app.undo()); ok(await p.evaluate(() => TR.app.status(TR.app.doc.analyses[0].id) === 'solved'), 'undo makes them current again'); return p;
  },
  async files(s) {
    const p = await s.page({ empty: 1 }); await solved(p); await p.evaluate(() => { TR.analyze.files.fresh.call = 0; TR.app.load(TR.schema.newDoc('t')); });
    await drop(p, 'cube.stl', cube); await p.waitForSelector('.dlg .primary'); await p.click('.dlg .primary'); await p.waitForFunction(() => TR.app.geom() && TR.app.geom().parts.length === 1); ok(await p.evaluate(() => Math.abs(TR.app.geom().parts[0].vol - 8e-6) < 1e-10 && TR.app.geom().parts[0].faces.length === 6), 'dropped STL becomes a part with six faces');
    const ch = p.waitForEvent('filechooser'); await p.evaluate(() => TR.analyze.files.open()); const step = path.join(__dirname, '..', '..', 'samples', 'lug-pin.step'); const f = fs.existsSync(step) ? step : null; if (f) { await (await ch).setFiles(f); await p.waitForFunction(() => TR.app.geom() && TR.app.geom().parts.length > 1, null, { timeout: 60000 }); ok(true, 'STEP file opens through the picker', await p.evaluate(() => TR.app.geom().parts.map((q) => q.faces.length + ' faces').join(', '))); ok(await p.evaluate(async () => (await TR.analyze.findContacts()) > 0), 'its touching parts are found'); await p.evaluate(() => { const A = TR.analyze; A.addAnalysis('static'); }); }
    const text = await p.evaluate(() => TR.analyze.files.text()); await p.evaluate(() => TR.app.load(TR.schema.newDoc('empty'))); await drop(p, 'saved.cribwork', text); await p.waitForFunction(() => TR.app.geom() && TR.app.geom().parts.length >= 1); ok(true, 'saved project opens again', (text.length / 1024).toFixed(0) + ' kB');
    await drop(p, 'junk.xyz', 'hello'); await p.waitForSelector('.toast.bad'); ok(true, 'an unknown file is refused politely', await p.evaluate(() => document.querySelector('.toast.bad').textContent.slice(0, 90))); return p;
  },
  async contacts(s) {
    const p = await s.page({ empty: 1 }); await solved(p); const n = await p.evaluate(async () => { const app = TR.app, d = TR.examples.find((e) => e.id === 'bolt').make(); d.connections = []; app.load(d); await app.build(); const k = await TR.analyze.findContacts(); return [k, app.doc.connections.map((c) => c.name + ' ' + app.scopeText(c.a) + '/' + app.scopeText(c.b)), await TR.analyze.findContacts()]; });
    ok(n[0] === 3 && n[2] === 0, 'three contacts found on the bolted joint, none twice', n[1].join('; ')); return p;
  },
  async studies(s) {
    const p = await s.page({ empty: 1 }); await solved(p); await p.evaluate(() => { TR.app.load(TR.examples.find((e) => e.id === 'rotor').make()); TR.analyze.select(TR.app.doc.analyses[0].id); }); await p.evaluate(() => TR.app.build());
    const before = await p.evaluate(() => JSON.stringify(TR.app.doc.parts)); await p.evaluate(() => TR.analyze.paramStudy()); await p.click('.dlg .foot .primary'); await p.waitForFunction(() => /Done|Stopped|Row \d+:/.test(document.querySelector('.dlg').textContent), null, { timeout: 90000 });
    const v = await p.evaluate(() => [...document.querySelectorAll('.dlg tbody tr')].map((r) => [...r.querySelectorAll('td')].slice(0, 2).map((c) => (c.querySelector('input') || {}).value || c.textContent).join('→'))); ok(v.length === 5 && v.every((x) => /→\d/.test(x)), 'parameter study fills its table', v.join('  ')); ok((await p.evaluate(() => JSON.stringify(TR.app.doc.parts))) === before, 'and puts the project back'); await L.shot(p, 'study'); await p.keyboard.press('Escape');
    await p.evaluate(() => TR.analyze.meshStudy()); await p.click('.dlg .foot .primary'); await p.waitForFunction(() => /Start again/.test(document.querySelector('.dlg .foot').textContent), null, { timeout: 120000 }); ok(await p.evaluate(() => document.querySelectorAll('.dlg tbody tr').length > 1), 'mesh study refines and charts', await p.evaluate(() => document.querySelector('.dlg .body > p').textContent)); await L.shot(p, 'meshstudy'); return p;
  },
  async report(s) {
    const p = await s.page({}); await solved(p); const r = await p.evaluate(async () => { const t = await TR.analyze.buildReport(); return { n: t.length, img: (t.match(/<img /g) || []).length, svg: (t.match(/<svg/g) || []).length, h: (t.match(/<h2>[^<]*/g) || []).join() , t }; }); fs.writeFileSync(path.join(L.shots, 'report.html'), r.t); ok(r.img >= 5 && r.svg >= 1, 'report has its pictures and charts', r.img + ' pictures, ' + r.svg + ' charts, ' + (r.n / 1e6).toFixed(1) + ' MB' + r.h); return p;
  },
  async stop(s) {
    const p = await s.page({ empty: 1 }); await solved(p); await p.evaluate(() => { TR.app.load(TR.examples.find((e) => e.id === 'bolt').make()); TR.analyze.solve(TR.app.doc.analyses[0].id); }); await p.waitForFunction(() => TR.app.job && TR.app.job.kind === 'solve', null, { timeout: 60000 }); await p.waitForTimeout(800); const t = Date.now(); await p.evaluate(() => TR.app.cancel()); await p.waitForFunction(() => !TR.app.job); ok(Date.now() - t < 4000, 'a running solve stops', Date.now() - t + ' ms');
    await p.evaluate(() => { TR.app.load(TR.examples.find((e) => e.id === 'arm').make()); TR.analyze.solve(TR.app.doc.analyses[0].id); }); await solved(p); ok(await p.evaluate(() => TR.app.status(TR.app.doc.analyses[0].id) === 'solved'), 'and the next one runs'); return p;
  },
  async spaces(s) {
    const p = await s.page({ empty: 1 }); await solved(p); const n = await p.evaluate(() => { const a = document.querySelectorAll('.spacesw button').length; TR.app.workspace({ id: 'test', label: 'Test', hint: '', mount(el, app) { el.append(app.ui.empty('Hello')); }, unmount() { window.gone = 1; } }); return a; }); await p.waitForTimeout(200); ok((await p.locator('.spacesw button').count()) === n + 1, 'a workspace shows up when it registers'); await p.click('.spacesw button:last-child'); ok(await p.locator('#ws-test .empty').count() === 1, 'and mounts'); await p.click('.spacesw button:first-child'); ok(await p.evaluate(() => window.gone === 1 && !document.getElementById('ws-test')), 'and unmounts'); return p;
  },
  async looks(s) {
    for (const [w, h, dark] of [[720, 900, 0], [720, 900, 1], [400, 800, 0], [400, 800, 1]]) { const p = await s.page({ w, h, dark, touch: w < 500 }); await solved(p); await p.waitForFunction(() => { const q = TR.analyze.stage.shown(); return q && q.f; }); await L.shot(p, 'look-' + w + (dark ? '-dark' : '')); const over = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('.stagebar,#top')].some((e) => e.scrollWidth > e.clientWidth + 1)); ok(!over, 'nothing overflows at ' + w + (dark ? ' dark' : '')); if (w === 400) { await p.click('.tabsbar [data-d=details]'); await L.shot(p, 'look-400-settings' + (dark ? '-dark' : '')); } ok(!p.errors.length, 'no console errors', p.errors[0]); await p.context().close(); }
  }
};
(async () => {
  const s = await L.start(); try { for (const k of only.length ? only : Object.keys(T)) { const p = await T[k](s).catch((e) => { ok(false, k, String(e.message).split('\n')[0]); }); if (p) { ok(!p.errors.length, 'no console errors in ' + k, p.errors.length ? p.errors[0].slice(0, 400) : undefined); await p.context().close(); } } } finally { await s.stop(); }
  process.exit(bad ? 1 : 0);
})();
