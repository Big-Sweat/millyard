/* geometry: every built-in shape against its formula, closed skins, Euler number, projection, messages */
const fs = require('fs'), path = require('path'), vm = require('vm');
/* only what this module stands on, so work in progress elsewhere can't stop these tests */
for (const f of ['base', 'schema', 'geom', 'step', 'io', 'deck-k', 'deck-apdl']) { const p = path.join(__dirname, '..', 'js', f + '.js'); if (fs.existsSync(p)) try { vm.runInThisContext(fs.readFileSync(p, 'utf8'), { filename: p }); } catch (e) { if (['geom', 'step', 'io', 'base', 'schema'].includes(f)) throw e; console.log('note: ' + f + '.js is not loadable right now: ' + e.message); } }
const TR = globalThis.TR, G = TR.geom, S = TR.schema, PI = Math.PI;
let bad = 0;
const ok = (c, name, info) => { if (!c) { bad++; process.exitCode = 1; } console.log((c ? 'ok   ' : 'FAIL ') + name + (info ? '  ' + info : '')); };
const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-30);
const part = (shape, p, body) => G.build({ units: 'mm', parts: [S.newPart(S.shape[shape].kind, { type: 'shape', shape, p: p || {}, body }, { id: 'a', name: shape })] }, {}).parts[0];
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
/* explode a part into loose float32 triangles in random order, some of them turned over */
function soup(g, o) {
  o = o || {};
  const nt = g.TF.length, ord = Array.from({ length: nt }, (_, i) => i), V = [], T = [];
  for (let i = nt - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [ord[i], ord[j]] = [ord[j], ord[i]]; }
  for (const t of ord) { if (o.drop && o.drop(t)) continue; const ids = [g.T[3 * t], g.T[3 * t + 1], g.T[3 * t + 2]]; if (o.flip && rnd() < o.flip) ids.reverse(); for (const i of ids) { T.push(V.length / 3); for (let k = 0; k < 3; k++) V.push(Math.fround(g.V[3 * i + k] + (o.shift ? o.shift[k] : 0)) + (o.jit ? (rnd() - 0.5) * o.jit : 0)); } }
  return [V, T];
}
const kinds = (g) => { const c = {}; for (const f of g.faces) c[f.type] = (c[f.type] || 0) + 1; return Object.keys(c).sort().map((k) => k + ' ' + c[k]).join(', '); };
module.exports = { ok, rel, soup, kinds, part, TR, fs, path };
if (require.main === module) main();
function main() {
const def = (shape) => S.defaults(S.shape[shape]);

/* [shape, params, volume, area, euler (2 per shell minus 2 per handle), faces, edges, verts] */
const hexA = (af) => (Math.sqrt(3) / 2) * af * af, hexP = (af) => (6 * af) / Math.sqrt(3);
const cases = [];
const C = (shape, p, vol, area, euler, nf, ne, nv, body) => cases.push({ shape, p: Object.assign(def(shape), p), vol, area, euler, nf, ne, nv, body });
let d;
C('box', {}, 0.1 * 0.02 * 0.01, 2 * (0.1 * 0.02 + 0.1 * 0.01 + 0.02 * 0.01), 2, 6, 12, 8);
C('cyl', {}, PI * 1e-4 * 0.05, 2 * PI * 1e-4 + 2 * PI * 0.01 * 0.05, 2, 3, 2, 0);
C('tube', {}, PI * (4e-4 - 2.25e-4) * 0.06, 2 * PI * (4e-4 - 2.25e-4) + 2 * PI * 0.035 * 0.06, 0, 4, 4, 0);
C('sphere', {}, (4 / 3) * PI * 8e-6, 4 * PI * 4e-4, 2, 1, 0, 0);
C('sphere', { ri: 0.012 }, (4 / 3) * PI * (8e-6 - 0.012 ** 3), 4 * PI * (4e-4 + 0.012 ** 2), 4, 2, 0, 0);
C('cone', {}, ((PI * 0.04) / 3) * (4e-4 + 2e-4 + 1e-4), PI * 5e-4 + PI * 0.03 * Math.hypot(0.01, 0.04), 2, 3, 2, 0);
C('cone', { r2: 0 }, ((PI * 0.04) / 3) * 4e-4, PI * 4e-4 + PI * 0.02 * Math.hypot(0.02, 0.04), 2, 2, 1, 1);
C('cone', { r1: 0 }, ((PI * 0.04) / 3) * 1e-4, PI * 1e-4 + PI * 0.01 * Math.hypot(0.01, 0.04), 2, 2, 1, 1);
C('plateHole', {}, (0.2 * 0.1 - PI * 1e-4) * 0.01, 2 * (0.02 - PI * 1e-4) + 0.6 * 0.01 + 2 * PI * 0.01 * 0.01, 0, 7, 14, 8);
d = def('bracket');
{ const A = d.a * d.t + (d.b - d.t) * d.t + d.rf * d.rf * (1 - PI / 4), per = d.a + d.t + (d.a - d.t - d.rf) + (PI / 2) * d.rf + (d.b - d.t - d.rf) + d.t + d.b, hv = PI * d.rh ** 2 * d.t;
  C('bracket', {}, A * d.w - 4 * hv, 2 * A + per * d.w - 8 * PI * d.rh ** 2 + 4 * 2 * PI * d.rh * d.t, -6, 13, 29, 14);
  C('bracket', { nh: 1, rf: 0 }, (d.a * d.t + (d.b - d.t) * d.t) * d.w - 2 * hv, null, -2, 10, 22, 12); }
d = def('ibeam'); { const A = 2 * d.w * d.tf + (d.h - 2 * d.tf) * d.tw, per = 4 * d.w + 2 * d.h - 2 * d.tw; C('ibeam', {}, A * d.l, 2 * A + per * d.l, 2, 14, 36, 24); }
d = def('channel'); { const A = 2 * d.w * d.t + (d.h - 2 * d.t) * d.t, per = 4 * d.w + 2 * d.h - 2 * d.t; C('channel', {}, A * d.l, 2 * A + per * d.l, 2, 10, 24, 16); }
d = def('vessel'); { const o = d.r + d.t, v = (r) => (4 / 3) * PI * r ** 3 + PI * r * r * d.h, a = (r) => 4 * PI * r * r + 2 * PI * r * d.h; C('vessel', {}, v(o) - v(d.r), a(o) + a(d.r), 4, 6, 4, 0); }
d = def('bolt'); { const r = d.d / 2, sv = PI * r * r * d.l, hv = hexA(d.af) * d.hh, nh = 0.8 * d.d, nv = (hexA(d.af) - PI * r * r) * nh;
  C('bolt', { nut: false }, sv + hv, 2 * hexA(d.af) + hexP(d.af) * d.hh + 2 * PI * r * d.l, 2, 10, 20, 12);
  C('bolt', {}, sv + hv, null, 2, 10, 20, 12, 0); C('bolt', {}, nv, 2 * (hexA(d.af) - PI * r * r) + hexP(d.af) * nh + 2 * PI * r * nh, 0, 9, 20, 12, 1); C('bolt', {}, sv + hv + nv, null, 2, 19, 40, 24); }
d = def('flange'); C('flange', {}, (PI * (d.ro ** 2 - d.ri ** 2) - 6 * PI * d.rb ** 2) * d.t, null, 2 - 2 * 7, 10, 16, 0);
C('flange', { ri: 0, n: 4 }, (PI * d.ro ** 2 - 4 * PI * d.rb ** 2) * d.t, null, 2 - 8, 7, 10, 0);
d = def('disk'); C('disk', {}, PI * (d.ro ** 2 - d.ri ** 2) * d.t, null, 0, 4, 4, 0);
d = def('fin'); C('fin', {}, (d.y * d.b + 8 * d.t * d.h) * d.x, 2 * (d.y * d.b + 8 * d.t * d.h) + (2 * d.y + 2 * d.b + 16 * d.h) * d.x, 2, 2 + 3 + 8 + 7 * 3, 32 * 3, 64);
C('fin', { n: 1 }, (d.y * d.b + d.t * d.h) * d.x, null, 2, 10, 24, 16);
C('extrude', {}, (0.05 * 0.02 + 0.02 * 0.03) * 0.01, null, 2, 8, 18, 12);
C('extrude', { pts: [[0, 0], [0, 0.05], [0.05, 0.05], [0.05, 0]], holes: [[0.01, 0.01, 0.003], [0.03, 0.03, 0.01]] }, (0.0025 - PI * (9e-6 + 1e-4)) * 0.01, null, -2, 8, 16, 8);
{ const A = 0.03 * 0.01 + 0.01 * 0.03, m = 0.03 * 0.01 * 0.035 + 0.01 * 0.03 * 0.025; C('revolve', {}, 2 * PI * m, null, 0, 6, 6, 0); C('revolve', { deg: 1.7 }, 1.7 * m, null, 2, 8, 18, 12); C('revolve', { deg: PI, pts: [[0, 0], [0.02, 0], [0.01, 0.03], [0, 0.03]] }, ((PI * 0.03) / 6) * (4e-4 + 2e-4 + 1e-4), null, 2, 5, 9, 6); void A; }
C('sheet', {}, 0, 0.02, 1, 1, 4, 4); C('sheet', { r: 0.02 }, 0, 0.02 - PI * 4e-4, 0, 1, 5, 4);
C('sheetProfile', { holes: [[0.02, 0.02, 0.005]] }, 0, 0.005 - PI * 25e-6, 0, 1, 5, 4);
C('shellCyl', {}, 0, 2 * PI * 0.1 * 0.3, 0, 1, 2, 0); C('shellCyl', { deg: 1 }, 0, 0.03, 1, 1, 4, 4);

for (const c of cases) {
  const g = part(c.shape, c.p, c.body), k = G.check(g), solid = g.kind === 'solid';
  const ids = g.faces.every((f, i) => f.id === i) && g.edges.every((e, i) => e.id === i) && g.verts.every((v, i) => v.id === i);
  const ev = solid ? rel(g.vol, c.vol) : 0, ea = c.area == null ? 0 : rel(g.area, c.area);
  const edgesOk = g.edges.every((e) => e.faces.length === (solid ? 2 : 1)) && g.verts.every((v) => Math.hypot(...[0, 1, 2].map((q) => g.V[3 * v.vi + q] - v.p[q])) < 1e-15);
  let off = 0; // vertices of each face must sit on its surface
  for (let t = 0; t < g.TF.length; t++) for (let i = 0; i < 3; i++) { const n = g.T[3 * t + i], p = [g.V[3 * n], g.V[3 * n + 1], g.V[3 * n + 2]], q = G.project(g, g.TF[t], p); off = Math.max(off, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])); }
  const good = (solid ? k.watertight : k.nonManifold === 0) && k.euler === c.euler && ev < 1e-7 && ea < 1e-7 && ids && edgesOk && off < 1e-12 && g.faces.length === c.nf && g.edges.length === c.ne && g.verts.length === c.nv;
  ok(good, c.shape.padEnd(12) + (c.body != null ? ' body ' + c.body : ''), 'vol ' + g.vol.toExponential(6) + ' err ' + ev.toExponential(1) + ' area err ' + ea.toExponential(1) + ' euler ' + k.euler + '/' + c.euler + ' open ' + k.open + ' F' + g.faces.length + '/' + c.nf + ' E' + g.edges.length + '/' + c.ne + ' V' + g.verts.length + '/' + c.nv + ' tris ' + g.TF.length + ' off ' + off.toExponential(1));
}

/* ---------- triangle soup back to faces ---------- */
for (const c of cases) {
  const g = part(c.shape, c.p, c.body);
  const [V, T] = soup(g, { flip: 0.3, shift: [0.013, -0.02, 0.1] }), t0 = performance.now(), r = G.tessellationFromTriangles(V, T), ms = performance.now() - t0;
  if (c.shape === 'revolve' && c.nf === 5) continue; // its two cut faces lie in one plane, so triangles alone can't tell them apart
  const want = kinds(g), got = kinds(r), rr = (q) => q.faces.filter((f) => f.r != null).map((f) => f.r + 0.1).sort((a, b) => a - b), A = rr(g), B = rr(r), er = A.length === B.length ? Math.max(0, ...A.map((x, i) => rel(B[i], x))) : 1;
  ok(want === got && er < 1e-4 && (g.kind !== 'solid' || (r.watertight && rel(r.vol, c.vol) < 1e-4)) && r.faces.length === g.faces.length && r.edges.length === g.edges.length && r.verts.length === g.verts.length, 'soup ' + c.shape.padEnd(12), got + (got === want ? '' : ' WANT ' + want) + ' | E' + r.edges.length + '/' + g.edges.length + ' V' + r.verts.length + '/' + g.verts.length + ' radius err ' + er.toExponential(1) + ' vol err ' + (g.vol ? rel(r.vol, c.vol).toExponential(1) : '-') + ' ' + ms.toFixed(0) + ' ms ' + r.notes.join(' '));
}
}
