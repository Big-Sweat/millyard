/* Quick solver against textbook answers, at each level. Plain Node: node tests/quick.test.js [fine] */
const TR = require('./load'), Q = TR.quick, steel = TR.schema.library[0], E = steel.E, nu = steel.nu;
let bad = 0; const pct = (v) => (100 * v).toFixed(2) + '%';
const ok = (name, got, want, tol, more) => { const e = got / want - 1, good = Math.abs(e) <= tol; if (!good) bad++; console.log((good ? 'ok   ' : 'FAIL ') + name + ': ' + (+got).toPrecision(5) + ' vs ' + (+want).toPrecision(5) + ' (' + pct(e) + ', allowed ' + pct(tol) + ')' + (more ? '  ' + more : '')); };
const that = (name, good, more) => { if (!good) bad++; console.log((good ? 'ok   ' : 'FAIL ') + name + (more ? '  ' + more : '')); };
const info = (r) => '[' + r.cells + ' cells, iterations ' + (r.its || []).join('/') + ', ' + Math.round(r.time) + ' ms]';
const F = Q.newFeature, M = Q.newMark, model = (features, marks, o) => Object.assign(Q.newModel(), { features, marks }, o);
const run = (m, level, o) => Q.solve(Object.assign({ model: m, mat: steel, level, warm: false }, o));
const names = ['rough', 'normal', 'fine'], levels = process.argv[2] === 'fine' ? [0, 1, 2] : [0, 1];
(async () => {
  await Q.ready();
  { const s = await Q.surface(model([F('block', { id: 'a', p: { x: 0.06, y: 0.04, z: 0.02 } }), F('hole', { id: 'h', at: [0, 0, 0.02], p: { r: 0.008 } })]), { tris: 30000 });
    ok('volume of a drilled block', s.vol, 0.06 * 0.04 * 0.02 - Math.PI * 0.008 ** 2 * 0.02, 0.002);
    const use = new Map(); for (let t = 0; t < s.T.length; t += 3) for (let c = 0; c < 3; c++) { const a = s.T[t + c], b = s.T[t + ((c + 1) % 3)], k = a < b ? a + ',' + b : b + ',' + a; use.set(k, (use.get(k) || 0) + (a < b ? 1 : -1) + 100); }
    that('its skin is closed and consistently turned', [...use.values()].every((v) => v === 200)); that('its faces are told apart', s.faces.length === 7, s.faces.length + ' faces'); }
  const L = 0.1, w = 0.02, t = 0.01, I = (w * t ** 3) / 12, P = 100, dT = (P * L ** 3) / (3 * E * I) + (1.2 * P * L * 2 * (1 + nu)) / (E * w * t);
  for (const lv of levels) for (const tilt of [0, 1]) {
    const rot = tilt ? [0.3, 0.4, 0.5] : [0, 0, 0], R = TR.rot(...rot), r = await run(model([F('block', { id: 'b', p: { x: L, y: w, z: t }, rot })], [M('held', ['b:0:0:0']), M('force', ['b:0:0:1'], { F: TR.mv(R, [0, 0, -P]) })]), lv, { points: TR.mv(R, [0, 0, 0.0095]) });
    const S = r.points.sig, n = [R[0], R[3], R[6]], sx = n[0] * n[0] * S[0] + n[1] * n[1] * S[1] + n[2] * n[2] * S[2] + 2 * (n[0] * n[1] * S[3] + n[1] * n[2] * S[4] + n[2] * n[0] * S[5]), tag = names[lv] + (tilt ? ' tilted' : '');
    ok('cantilever movement, ' + tag, r.umax, dT, 0.03, info(r)); ok('cantilever bending stress mid-span, ' + tag, sx, (P * (L / 2) * 0.0045) / I, 0.02);
    const re = Object.values(r.react)[0]; ok('support force, ' + tag, Math.hypot(...re), P, 0.02);
  }
  for (const [rr, lv, tol] of [[0.01, 0, 0.14], ...levels.slice(1).map((l) => [0.01, l, 0.04])]) {
    const H = 0.1, r = await run(model([F('block', { id: 'b', p: { x: 0.2, y: H, z: 0.01 } }), F('hole', { id: 'h', at: [0, 0, 0.01], p: { r: rr } })], [M('held', ['b:0:0:0']), M('force', ['b:0:0:1'], { F: [1e5, 0, 0] })]), lv);
    const d = (2 * rr) / H, Kt = (3 - 3.14 * d + 3.667 * d * d - 1.527 * d ** 3) / (1 - d); let k = 0; for (let i = 0; i < r.eq.length; i++) if (Math.hypot(r.surf.V[3 * i], r.surf.V[3 * i + 1]) < rr * 1.02) k = Math.max(k, r.eq[i]);
    ok('hole stress factor on gross stress (d/W 0.2), ' + names[lv], k / 1e8, Kt, tol, 'headline ' + (r.smax / 1e8).toFixed(2) + ', own error estimate ' + pct(r.errS) + ' ' + info(r)); that('hole: estimate covers the error, ' + names[lv], r.errS >= 0.6 * Math.abs(k / 1e8 / Kt - 1));
  }
  for (const lv of levels) {
    const a = 0.02, b = 0.04, p = 5e7, r = await run(model([F('tube', { id: 'c', p: { r: b, ri: a, h: 0.03 } }), F('block', { id: 'q', op: 'keep', at: [0.025, 0.025, -0.01], p: { x: 0.05, y: 0.05, z: 0.05 } })], [M('slide', ['c:0:0:0', 'q:0:0:0', 'q:0:0:2']), M('pressure', ['c:0:0:3'], { P: p })]), lv);
    const s = (p * a * a) / (b * b - a * a), hoop = s * (1 + (b * b) / (a * a)), vm = Math.sqrt(hoop * hoop + p * p + hoop * p); let v = 0, u = 0, n = 0; for (let i = 0; i < r.eq.length; i++) { const x = r.surf.V[3 * i], y = r.surf.V[3 * i + 1], z = r.surf.V[3 * i + 2], q = Math.hypot(x, y); if (Math.abs(q - a) > 1e-4 || x < 0.003 || y < 0.003 || z < 0.005 || z > 0.025) continue; v += r.eq[i]; u += (r.u[3 * i] * x + r.u[3 * i + 1] * y) / q; n++; }
    ok('thick cylinder bore stress, ' + names[lv], v / n, vm, 0.025, info(r)); ok('thick cylinder bore movement, ' + names[lv], u / n, (a / E) * (hoop + nu * p), 0.005);
  }
  for (const lv of levels) { const r = await run(model([F('block', { id: 'b', p: { x: 0.05, y: 0.04, z: 0.01 } })], [M('temp', ['b:0:0:4'], { T: 400 }), M('air', ['b:0:0:5'], { h: 500, T: 300 })], { study: 'heat' }), lv), q = 100 / (0.01 / steel.k + 1 / 500); ok('wall: cool side above its surroundings, ' + names[lv], r.Tmin - 300, q / 500, 0.002, info(r)); ok('wall: heat leaving, ' + names[lv], r.heatOut, q * 0.002, 0.005); }
  for (const lv of levels) for (const held of [1, 0]) { const l = 0.2, r = await run(model([F('block', { id: 'b', p: { x: l, y: 0.02, z: 0.01 } })], held ? [M('held', ['b:0:0:0'])] : [], { study: 'shake' }), lv), c = Math.sqrt((E / steel.rho) * (1e-4 / 12)) / (2 * Math.PI * l * l); ok((held ? 'cantilever' : 'loose bar') + ' first frequency, ' + names[lv], r.modes[0].f, (held ? 3.516 : 22.37) * c, 0.012, info(r)); }
  { /* iterations against grid size, plain and awkward */
    const br = () => model([F('block', { id: 'a', p: { x: 0.08, y: 0.05, z: 0.008 } }), F('block', { id: 'b', at: [-0.036, 0, 0], p: { x: 0.008, y: 0.05, z: 0.06 }, blend: 0.006 }), F('hole', { id: 'h', at: [-0.032, 0, 0.045], rot: [0, Math.PI / 2, 0], p: { r: 0.006 } })], [M('held', ['h:0:0:2']), M('force', ['a:0:0:1'], { F: [0, 0, -300] })]); const its = [];
    for (const cells of [8000, 40000, 200000]) { const r = await run(br(), 1, { tune: { cells, tris: 12000 } }); its.push(r.its[0]); } that('multigrid iterations stay flat from 8k to 200k cells (bracket)', its[2] <= its[0] * 1.4 + 2, its.join(' / ')); }
  { const r = await run(model([F('block', { id: 'b' })], [M('force', ['b:0:0:1'])]), 0); that('a loose part is explained', /holding/.test(r.say || ''), r.say); const r2 = await run(model([F('block', { id: 'b' })], [M('slide', ['b:0:0:4']), M('force', ['b:0:0:1'])]), 0); that('a sliding part is explained', /slide|turn/.test(r2.say || ''), r2.say); }
  if (TR.geom && TR.mesh && TR.mesh.build && TR.solve) { /* the same filleted bracket, handed to the full solver */
    const S = TR.schema, m = model([F('block', { id: 'a', p: { x: 0.08, y: 0.05, z: 0.008 } }), F('block', { id: 'b', at: [-0.036, 0, 0], p: { x: 0.008, y: 0.05, z: 0.06 }, blend: 0.006 }), F('hole', { id: 'h', at: [-0.032, 0, 0.045], rot: [0, Math.PI / 2, 0], p: { r: 0.006 } }), F('cyl', { id: 'c', at: [0.02, 0, 0.008], p: { r: 0.008, h: 0.01 } })], [M('held', ['h:0:0:2']), M('force', ['c:0:0:1'], { F: [0, 0, -300] })]);
    const o = await Q.toPart(m, {}), doc = S.newDoc('t'), assets = { q: o.asset }; doc.parts = [S.newPart('solid', o.src, { id: 'p', mat: 'steel', place: o.place })]; doc.parts[0].src.asset = 'q';
    that('hand-off skin is closed, with planes and cylinders found', o.check.watertight && o.asset.bodies[0].faces.filter((f) => f.type === 'cylinder').length >= 2, o.asset.bodies[0].faces.map((f) => f.type).join(' '));
    const a = S.newAnalysis('static'), on = (k) => ({ kind: 'face', items: [].concat(o.faces[k]).map((i) => ['p', i]) }); a.loads = [S.newLoad('fixed', { scope: on('h:0:0:2') }), S.newLoad('force', { scope: on('c:0:0:1'), by: 'comp', x: 0, y: 0, z: -300 })]; doc.analyses = [a];
    const geom = await TR.geom.build(doc, assets), mesh = await TR.mesh.build(doc, geom, () => {}, TR.testCtx()), r = await TR.solve(doc, geom, mesh, a.id, TR.testCtx({ assets })), u = r.sets[0].u; let um = 0; for (let i = 0; i < u.length; i += 3) um = Math.max(um, Math.hypot(u[i], u[i + 1], u[i + 2]));
    for (const lv of levels) { const q = await run(m, lv); ok('filleted bracket movement against the full solver, ' + names[lv], q.umax, um, 0.02, 'own estimate ' + pct(q.errU) + ' ' + info(q)); } }
  if (bad) { console.log(bad + ' failed'); process.exit(1); } console.log('all good');
})().catch((e) => { console.error(e); process.exit(1); });
