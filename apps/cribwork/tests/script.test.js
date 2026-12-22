/* The command language: reading, units, control flow, selections, errors, settings, solving, and writing a project back as a script. */
const TR = require('./load'), S = TR.schema, T = TR.script;
let bad = 0, n = 0;
const ok = (name, c, info) => { n++; if (!c) { bad++; console.log('FAIL ' + name + '  ' + (info || '')); } else if (process.argv.includes('-v')) console.log('ok   ' + name); };
const near = (a, b, t) => Math.abs(a - b) <= (t || 1e-9) * Math.max(Math.abs(b), 1e-300);
async function run(src, h, o) { const lines = []; const r = await T.run(src, h || T.host(), Object.assign({ onLine: (i) => { if (i.kind !== 'progress') lines.push(i); } }, o)); return Object.assign(r, { lines, text: lines.map((l) => l.text).join('\n') }); }
async function fails(name, src, want, h) { try { await run(src, h); ok(name, false, 'no error'); } catch (e) { const s = e.line + ':' + e.col + ' ' + e.message + ' ' + e.hint; ok(name, want.every((w) => (typeof w === 'string' ? s.includes(w) : w.test(s))), s); if (!e.plain) console.log(e.stack); } }
const BAR = 'units mm\npart bar = block 100mm 20mm 10mm\n';
const section = (t) => console.log('-- ' + t);
(async () => {
  section('units and sums');
  for (const [e, v] of [['10mm', 0.01], ['3 in', 0.0762], ['12N/mm^2', 12e6], ['7.85g/cm^3', 7850], ['9.81m/s^2', 9.81], ['2g', 2 * TR.g0], ['1200rpm', 125.66370614], ['20degC', 293.15], ['212°F', 373.15], ['80degC - 20degC', 60], ['12e-6/degC', 12e-6], ['5cm2', 5e-4], ['25W/m^2/K', 25], ['30deg', Math.PI / 6], ['5%', 0.05], ['1.5e3psi', 1500 * 6894.757293168361], ['4kN/(20mm*10mm)', 2e7], ['2^3^2', 512], ['-2^2', -4], ['10mm*3 + 1cm', 0.04], ['sqrt(16mm^2)', 0.004], ['sin(30deg)', 0.5], ['mod(7, 3)', 1], ['max(3mm, 1cm, 2mm)', 0.01], ['sum([1, 2, 3])', 6], ['[1, 2, 3][-1]', 3], ['spread(0, 1, 5)[2]', 0.25], ['number(5in, "mm")', 127], ['round(12.3mm, 0.5mm)', 0.0125], ['lookup([[0mm, 1], [10mm, 5]], 5mm)', 3], ['size([3mm, 4mm, 0mm])', 0.005], ['100lbf', 444.82216152605], ['1Btu', 1055.05585262], ['2N*m', 2], ['3 N·mm', 0.003]]) { const r = await run('v = ' + e); ok('value ' + e, near(+r.vars.v, v, 1e-8), 'got ' + +r.vars.v); }
  ok('a letter used as a name is not a unit', +(await run('m = 3\nv = [2, m]\nw = v[2]')).vars.w === 3);
  ok('a bare number takes the project unit', near((await run('units in\npart b = block 1 2 3\nv = b.x')).vars.v.v, 0.0254));
  ok('text with values', (await run('x = 12.3456mm\nprint "h = {x:3}, {x in in:2}, {{ok}}"')).text === 'h = 12.3 mm, 0.49 in, {ok}');
  ok('lists add up piece by piece', JSON.stringify((await run('v = [1, 2] * 2 + [1, 1]')).vars.v) === '[3,5]');

  section('flow');
  ok('if, else if, else', (await run('for x in [1, 5, 9]\nif x < 3\nprint "a"\nelse if x < 7\nprint "b"\nelse\nprint "c"\nend\nend')).text === 'a\nb\nc');
  ok('one-line if', (await run('x = 5\nif x > 3 then print "big" else print "small"')).text === 'big');
  ok('for with units and step', JSON.stringify((await run('l = []\nfor h = 5mm to 20mm step 5mm\nl += h\nend\nn = count(l)\nv = number(l[4], "mm")')).vars.v) === '20');
  ok('while, break, skip', (await run('i = 0\nwhile on\ni += 1\nif i = 2 then skip\nif i > 4 then break\nprint i\nend')).text === '1\n3\n4');
  ok('repeat', +(await run('i = 0\nrepeat 7\ni += 1\nend')).vars.i === 7);
  ok('functions: defaults, names, recursion, locals', (await run('x = 1\nfunction f(a, b = 2)\nx = a * b\nreturn x\nend\nfunction fact(n)\nif n <= 1 then return 1\nreturn n * fact(n - 1)\nend\nprint f(3), f(3, b=5), fact(6), x')).text === '6  15  720  1');
  ok('function as a command, global', (await run('t = 0\nfunction bump(by_, k = 1)\nglobal t\nt += by_ * k\nend\nbump 3\nbump 2 k=10\nprint t')).text === '23');
  ok('include', (await run('include "lib"\nprint twice(4)', T.host({ scripts: { lib: 'function twice(a)\nreturn 2 * a\nend' } }))).text === '8');
  ok('comments, continued lines, semicolons', (await run('a = [1, # one\n 2,\n 3]; b = 1 +\n 2\nprint count(a), b // end')).text === '3  3');
  const ac = new AbortController(); setTimeout(() => ac.abort(), 60); let stopped = false; try { await run('while on\nx = 1\nend', null, { signal: ac.signal }); } catch (e) { stopped = !!e.cancelled; } ok('stop', stopped);

  section('mistakes');
  await fails('misspelt command', 'units mm\nfoce bar.x+ 1N', ['2:1 ', 'foce', 'Did you mean “force”']);
  await fails('misspelt name', BAR + 'v = bbar.x', ['3:5 ', 'bbar', 'Did you mean “bar”']);
  await fails('misspelt setting', BAR + 'fix bar.x- \nanalysis s1 = static lrge=on', ['4:', 'lrge', 'Did you mean “large”']);
  await fails('misspelt choice', BAR + 'mesh order=quadratc', ['3:12 ', 'Did you mean “quadratic”']);
  await fails('unit mix', 'v = 5mm + 3N', ['1:5 ', 'add a length and a force']);
  await fails('missing unit', 'v = 5mm + 3', ['3 has no unit']);
  await fails('unknown unit', 'v = 5 * 3furlongs', ['1:10 ', 'isn’t a unit']);
  await fails('wrong kind of quantity', BAR + 'force bar.x+ 20MPa', ['3:14 ', '20 MPa is a stress']);
  await fails('wrong geometry', BAR + 'pressure edges of bar.x+ 1MPa', ['Pressure goes on faces', 'edges']);
  await fails('empty selection', BAR + 'fix faces of bar where radius = 3mm', ['3:5 ', 'Nothing matches']);
  await fails('open block', 'for i = 1 to 3\nprint i', ['1:1 ', '“for” has no matching “end”']);
  await fails('stray end', 'x = 1\nend', ['2:1 ']);
  await fails('open quote', 'print "abc', ['1:7 ', 'closing quote']);
  await fails('no result yet', BAR + 'analysis s1 = static\nfix bar.x-\nprint max(stress)', ['5:', 'hasn’t been solved', '“solve”']);
  await fails('wrong analysis', BAR + 'analysis m = modal\nforce bar.x+ 5N', ['Force can’t be used in “m”']);
  await fails('assert', 'x = 3\nassert x < 2, "too big"', ['2:8 ', 'too big', 'It is 3']);
  await fails('mass is not weight', BAR + 'force bar.x+ 5lb', ['“lbf”']);
  ok('all mistakes at once for the editor', T.check('part = \nfoo 1\nx = (3\ny = 2').length >= 2 && !T.check(BAR + 'fix bar.x-\nprint "ok"').length, T.check('part = \nfoo 1\nx = (3\ny = 2').map((e) => e.line + e.message).join('|'));
  ok('console knows when more is coming', T.needsMore('for i = 1 to 3') && T.needsMore('x = [1,') && !T.needsMore('x = 1') && !T.needsMore('for i = 1 to 2\nprint i\nend'));

  section('selections');
  const G = T.host(), gs = T.session(G); await gs.run('units mm\npart bar = block 100mm 20mm 10mm at 0 0 5mm\npart plate = plateHole 200mm 100mm 10mm 8mm at 0 200mm 0\npart sh = sheet 50mm 40mm at 0 500mm 0\npart bm = beam [0, 0, 0] [1m, 0, 0] at 0 800mm 0');
  const sel = async (e) => { await gs.run('_s = ' + e); const v = gs.globals.get('_s'); return v instanceof T.Sel ? v.items.map((i) => i[1]).sort((a, b) => a - b).join() : v; };
  for (const [e, w] of [['bar.x+', '1'], ['bar.top', '5'], ['bar.x- + bar.x+', '0,1'], ['faces of bar - bar.x- - bar.x+', '2,3,4,5'], ['faces of bar & bar.z+', '5'], ['faces of bar where normal = +z', '5'], ['faces of bar where area > 15cm^2', '4,5'], ['faces of bar where z = 15mm', '5'], ['faces of bar by area last 2', '4,5'], ['faces of bar where not (normal = up or normal = down)', '0,1,2,3'], ['faces of plate where hole', '6'], ['faces of plate where radius = 8mm', '6'], ['plate.holes', '6'], ['edges of bar.x+', '1,5,9,10'], ['edges of bar where type = line and length = 100mm', '0,2,4,6'], ['edges of plate where radius < 1cm', '12,13'], ['corners of bar.x+ & corners of bar.z+', '5,6'], ['bar.face(3)', '3'], ['bar.face([50mm, 10mm, 20mm])', '5'], ['sh.x+', '1'], ['bm.end', '1'], ['bm.x-', '0'], ['nearest(edges of bar, [0, 0, 5mm])', null], ['faces of edges of bar.x+ where normal = +x', '1']]) { const v = await sel(e); ok('select ' + e, w == null ? v.split(',').length === 1 : v === w, 'got ' + v); }
  ok('count by body', +(await run('n = count(faces where part = bar)', G)).vars.n === 6);
  ok('area, length, centre', (await run('print area(bar.z+), length(edges of bar.x+), center(bar), radius(plate.hole), distance(bar.x-, bar.x+)', G)).text === '2000 mm²  60 mm  (50, 10, 10) mm  8 mm  100 mm', (await run('print area(bar.z+), length(edges of bar.x+), center(bar), radius(plate.hole), distance(bar.x-, bar.x+)', G)).text);

  section('help, examples, completion, colours');
  for (const c of T.commands()) ok('example parses: ' + c.use, !T.check(c.use).length, T.check(c.use).map((e) => e.message).join());
  for (const t of T.topics()) { const h = T.help(t.name); ok('help ' + t.name, h && T.helpText(t.name).length > 20); if (h && h.example) ok('help example ' + t.name, !T.check(h.example.join('\n')).length, T.check(h.example.join('\n')).map((e) => e.line + ' ' + e.message).join()); }
  const at = (s) => { const c = T.complete(s, s.length, G.doc); return c ? c.items.map((i) => i.text) : []; };
  ok('completes commands', at('fo').slice(0, 2).includes('force')); ok('completes sides and sizes', at('fix bar.').includes('x-') && at('v = bar.').includes('y')); ok('completes materials', at('material al').includes('al6061')); ok('completes choices', at('mesh order=').includes('quadratic')); ok('completes shapes', at('part p = ').includes('block')); ok('completes settings', at('analysis s = static ').includes('large=')); ok('completes units', at('v = 5M').includes('MPa'));
  const src = 'force bar.x+ 500N down # pull\nprint "a {x} b"', tk = T.tokens(src); ok('colours cover the words', tk.map((t) => t.c).join() === 'cmd,name,op,side,num,unit,name,com,cmd,str,name,str', tk.map((t) => t.c + ':' + src.slice(t.s, t.e)).join(' '));

  section('every object of the schema survives being written as a script');
  const d = S.newDoc('Round trip "x" {y}'); d.units = 'mm';
  const wild = (f, i, box) => { switch (f.t) { case 'num': return f.free ? (i % 2 ? null : 0.00123) : f.min != null || f.max != null ? Math.min(f.max == null ? 1e9 : f.max, Math.max(f.min == null ? -1e9 : f.min, 0.37)) : f.load && i % 3 === 1 ? { fn: '1e6*sin(2*pi*x)' } : f.load && i % 3 === 2 ? { tab: [[0, 1], [1, 2.5]] } : f.tdep && i % 2 ? { tab: [[293.15, 1.5], [400, 2.5]] } : f.q === 'temp' ? 311.7 : 0.0171; case 'int': return Math.min(f.max || 1e9, (f.min || 0) + 3); case 'bool': return !f.d; case 'opt': return Array.isArray(f.opts) ? f.opts[i % f.opts.length][0] : f.opts === 'sets' ? ['last', 'max', 2][i % 3] : 'u.x'; case 'vec': return f.dir ? [0, 0.6, 0.8] : [0.001, 0.002, -0.003]; case 'table': return f.one ? [f.cols.map((c, k) => 0.5 + k)] : [f.cols.map((c, k) => 0.5 + k), f.cols.map((c, k) => 0.9 + k)]; case 'text': return f.k === 'expr' ? 'sx+sy' : 'Some name'; } return undefined; };
  const fill = (o, fields, i, ctx) => { fields.forEach((f, k) => { if (f.k === 'name' || f.k === 'cs') return; const v = wild(f, i + k); if (v !== undefined) o[f.k] = v; }); for (const f of fields) if (f.show && !f.show(o, ctx)) o[f.k] = S.defaults({ fields: [f] })[f.k]; return o; };
  let id = 0; const mk = (o) => Object.assign(o, { id: 'q' + id++ });
  for (const k in S.shape) { const p = mk(S.newPart(S.shape[k].kind, { type: 'shape', shape: k, p: S.defaults(S.shape[k]) }, { name: 'Part ' + k })); for (const f of S.shape[k].fields) if (f.t === 'num' && f.d) p.src.p[f.k] = f.d * (f.q === 'angle' ? 0.9 : 1.017); p.place = { t: [0.3 * id, 0.01, 0], r: id % 3 ? [0, 0, 0] : [0.1, 0, 0.2] }; if (p.kind === 'surface') p.thick = 0.0031; if (p.kind === 'line') { p.sec = 'rect'; p.dims = [[0.02], [0.03]]; } d.parts.push(p); }
  const [box, plate] = [d.parts[0], d.parts.find((p) => p.src.shape === 'plateHole')], shp = d.parts.find((p) => p.kind === 'surface');
  d.materials.push(JSON.parse(JSON.stringify(S.library[4])), mk(fill(Object.assign(S.defaults(S.material), { name: 'My mat' }), S.material.fields.filter((f) => f.t !== 'color'), 1))); box.mat = d.materials[2].id; plate.mat = 'al6061';
  d.coords.push(mk(Object.assign(S.defaults(S.coord), { name: 'Turned axes', type: 'cyl', o: [0.01, 0, 0], x: [0, 1, 0] })));
  d.named.push(mk({ name: 'Bolt holes', scope: { kind: 'face', items: [[plate.id, 6]] } }), mk({ name: 'ends', scope: { kind: 'face', items: [[box.id, 0], [box.id, 1]] } }));
  const sc = (al, i) => { const k = al.split(' ')[i % al.split(' ').length]; return i % 5 === 4 && al.includes('face') ? { kind: 'named', id: d.named[0].id } : k === 'body' ? { kind: 'body', items: [[box.id, 0], [plate.id, 0]] } : { kind: k, items: [[box.id, 2], [plate.id, 3]] }; };
  let i = 0; for (const k in S.connection) { const o = fill(S.newConnection(k), S.connection[k].fields, i++, null); o.name = 'Con ' + k; for (const f of S.connection[k].fields) if (f.t === 'scope') o[f.k] = f.k === 'a' && o.ground ? null : sc(f.allow, i++); if (k === 'beamConn') o.mat = 'al6061'; d.connections.push(mk(o)); }
  for (const k of ['size', 'method', 'refine']) { const o = fill(S.newMeshLocal(k), S.meshLocal[k].fields, i++, null); o.scope = sc(S.meshLocal[k].fields[0].allow, i++); d.mesh.locals.push(mk(o)); }
  Object.assign(d.mesh, { size: 0.0043, order: 'linear', growth: 1.31, capture: false });
  for (const t in S.analysis) { const a = mk(S.newAnalysis(t, { name: 'An ' + t })); fill(a.set, S.analysis[t].fields, i++, a.set); if (a.set.steps) { a.set.steps = 2; a.set.endTimes = [[1], [2.5]]; } if (t === 'modal') a.from = d.analyses[0].id; if (t === 'buckling') a.from = d.analyses[0].id;
    for (const k in S.load) if (S.load[k].on.includes(t)) { const o = fill(S.newLoad(k), S.load[k].fields, i++, a); o.name = k + ' on ' + t; for (const f of S.load[k].fields) if (f.t === 'scope') o[f.k] = f.d && i % 2 ? { kind: 'all' } : sc(k === 'pressure' ? 'face' : f.allow, i++); if ('cs' in o && i % 2) o.cs = d.coords[0].id; a.loads.push(mk(o)); }
    for (const k in S.result) if (S.result[k].on.includes(t)) { const o = fill(S.newResult(k), S.result[k].fields, i++, a); o.name = k + ' of ' + t; for (const f of S.result[k].fields) { if (f.t === 'scope') o[f.k] = f.d && i % 2 ? { kind: 'all' } : sc(f.allow, i++); if (f.k === 'load') o.load = (a.loads[0] || {}).id || null; if (f.k === 'contact') o.contact = d.connections[0].id; } a.results.push(mk(o)); }
    d.analyses.push(a); }
  const canon = (doc) => { const names = new Map(), walk = (o) => { if (o && typeof o === 'object') { if (o.id && o.name) names.set(o.id, 'NAME:' + o.name); Object.values(o).forEach(walk); } }; walk(doc); const num = (v) => (typeof v === 'number' ? +v.toPrecision(9) || 0 : v); const go = (o, k) => { if (typeof o === 'string') return names.get(o) || o; if (Array.isArray(o)) return o.map((x) => go(x)); if (o && typeof o === 'object') { const q = {}; Object.keys(o).sort().forEach((x) => { if (x === 'color') return; const v = go(o[x], x); if (v !== undefined && v !== null) q[x] = v; }); if (q.kind && Array.isArray(q.items)) q.items = q.items.map(String).sort(); return q; } void k; return num(o); }; return go(doc); };
  const compare = (a, b, path, out) => { if (out.length > 12) return; if (a && typeof a === 'object' && b && typeof b === 'object') { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) compare(a[k], b[k], path + '.' + k, out); } else if (typeof a === 'number' && typeof b === 'number' ? !near(a, b, 1e-8) && Math.abs(a - b) > 1e-15 : a !== b) out.push(path + ': ' + JSON.stringify(a) + ' -> ' + JSON.stringify(b)); };
  for (const u of ['mm', 'in', 'm']) {
    d.units = u; const g = TR.geom.build(d, {}), script = T.fromDoc(d, { geom: g }), h = T.host(); if (process.argv.includes('-s')) console.log(script);
    try { await run(script, h); const out = []; compare(canon(d), canon(h.doc), '', out); ok('round trip in ' + u + ' (' + script.split('\n').length + ' lines)', !out.length, '\n   ' + out.join('\n   ')); } catch (e) { ok('round trip in ' + u, false, e.line + ':' + e.col + ' ' + e.message + ' ' + e.hint + '\n   ' + script.split('\n')[e.line - 1] + (e.plain ? '' : e.stack)); }
  }

  section('clicks as commands');
  const A = T.host(); await run(BAR + 'analysis s1 = static\nfix f1 = bar.x-\nforce pull = bar.x+ 500N down', A); const B = JSON.parse(JSON.stringify(A.doc)); B.parts[0].src.p.z = 0.012; B.parts[0].mat = 'al6061'; B.materials.push(JSON.parse(JSON.stringify(S.library[4]))); B.analyses[0].set.large = true; B.analyses[0].loads[1].mag = 800; B.analyses[0].loads.push(S.newLoad('pressure', { p: 2e6, scope: { kind: 'face', items: [[B.parts[0].id, 5]] } })); B.analyses[0].results.push(S.newResult('vonMises')); B.mesh.size = 0.004;
  const df = T.diff(A.doc, B, { geom: TR.geom.build(B, {}) }); await run(df.join('\n'), A); const out = []; compare(canon(B), canon(A.doc), '', out); ok('replaying the difference gives the same project', !out.length, df.join(' | ') + '\n   ' + out.join('\n   '));

  section('solving');
  const R = await run(BAR + 'mesh size 5mm\ntable t = "Height", "Sag", "By hand"\nfor h in [8mm, 10mm]\nbar.z = h\nanalysis s1 = static\nfix bar.x-\nforce bar.x+ 50N down\nsolve\nadd h, -min(deformation.z), 50N * (100mm)^3 / (3 * 200GPa * 20mm * h^3 / 12) to t\nend\nprint t\nchart t\nr = reaction()\np = stress.x at [50mm, 10mm, 10mm]');
  const t = R.vars.t; for (const row of t.rows) ok('sweep: ' + (row[0].v * 1e3) + ' mm high', near(row[1].v, row[2].v, 0.02), row[1].v + ' vs ' + row[2].v); ok('reaction balances', near(+R.vars.r[2], 50, 1e-6)); ok('stress at a point', near(R.vars.p.v, (50 * 0.05 * 0.005) / ((0.02 * 0.01 ** 3) / 12), 0.01), R.vars.p.v); ok('table and chart come out', R.lines.some((l) => l.kind === 'table') && R.lines.some((l) => l.kind === 'chart'));
  section('samples');
  require('vm').runInThisContext(require('fs').readFileSync(require('path').join(__dirname, '../js/script-ui.js'), 'utf8'));
  for (const q of TR.scriptSamples) { const l = T.check(q.src); ok('sample parses: ' + q.name, !l.length, l.map((e) => e.where + ' ' + e.message).join(' | ')); }
  for (const q of TR.scriptSamples) if (process.argv.includes('--samples') || /Column|Heat|Drop|Bolted/.test(q.name)) { try { const r = await run(q.src); ok('sample runs: ' + q.name, r.lines.some((l) => l.kind === 'result') && !r.lines.some((l) => l.kind === 'warn'), r.lines.filter((l) => l.kind === 'warn').map((l) => l.text).join(' | ')); } catch (e) { ok('sample runs: ' + q.name, false, e.where + ' ' + e.message); } }
  console.log(bad ? bad + ' of ' + n + ' failed' : 'all ' + n + ' ok'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL', e.where || '', e.message, e.hint || '', e.stack); process.exit(1); });
