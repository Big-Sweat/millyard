/* Small models built in Cribwork and written out the way a front end exports them to its solver: nodes in one block, one block of
   elements per body, extra elements over the loaded faces, contact as surface pairs, pilot nodes for remote points, tables for loads.
   node tests/decks/make.js    writes the .dat files next to this one; tests/deck-apdl.test.js reads them back and compares the answers.
   answers.json holds what Cribwork gets for the same model built directly, on the same mesh.
   Every case gives { doc, assets, write(mesh, geom) -> text }. */
const TR = globalThis.TR || require('../load'), fs = require('fs'), path = require('path'), S = TR.schema;
const w = (v, n) => String(v).padStart(n), e9 = (v) => { const [m, e] = v.toExponential(9).split('e'); return (m + 'E' + e[0] + e.slice(1).padStart(3, '0')).padStart(20); };
const G = (v) => String(+v.toPrecision(12)), head = (t, n) => '/com,*********** ' + t + (n ? ' "' + n + '"' : '') + ' ***********';

/* a deck in millimetres, newtons and tonnes, or in inches and pounds */
class Out {
  constructor(title, mesh, geom, doc, o) {
    o = o || {}; Object.assign(this, { mesh, geom, doc, L: o.in ? 0.0254 : 1e-3, F: o.in ? 4.4482216152605 : 1, nt: 0, ne: 0, nn: mesh.nn, lines: [], swap: new Map(), kind: o.heat ? { tet10: 291, tet4: 278, hex20: 279, hex8: 278 } : { tet10: 187, tet4: 285, hex20: 186, hex8: 185, shl4: 181, shl3: 181 } });
    this.put('/batch', '*DIM,_wb_scratch_dir,string,248', "_wb_scratch_dir(1) = 'C:\\Temp\\'", '/title,' + title, '/com,--- Data in consistent ' + (o.in ? 'BIN' : 'NMM') + ' units.', '/units,' + (o.in ? 'BIN' : 'MPA'), '/nopr', '/wb,file,start', '/prep7', 'SHPP,OFF,,NOWARN', '/nolist', 'etcon,set');
  }
  put(...l) { this.lines.push(...l); return this; }
  nodes(extra) { const X = this.mesh.X, all = (extra || []).slice(), n = this.mesh.nn + all.length; this.put(head('Nodes for the whole assembly'), 'nblock,3,,' + n, '(1i9,3e20.9e3)'); for (let i = 0; i < this.mesh.nn; i++) this.lines.push(w(i + 1, 9) + e9(X[3 * i] / this.L) + e9(X[3 * i + 1] / this.L) + e9(X[3 * i + 2] / this.L)); for (const p of all) this.lines.push(w(++this.nn, 9) + p.map((v) => e9(v / this.L)).join('')); this.put('-1', '/wb,elem,start'); return this; }
  type(num) { this.put('et,' + ++this.nt + ',' + num); return this.nt; }
  rows(list, ty, mat, o) { // compact element blocks
    const most = Math.max(...list.map((l) => l.length)); this.put('eblock,' + most + ',,,' + list.length, '(15i9)');
    for (const l of list) { const v = [++this.ne, ty, (o && o.real) || ty, mat, (o && o.esys) || 0, ...l]; for (let i = 0; i < v.length; i += 15) this.lines.push(v.slice(i, i + 15).map((x) => w(x, 9)).join('')); } this.put('-1'); return this;
  }
  body(part, name, mat, conv) { // conv(type, nodes) may rewrite the element
    const k = (this.nb = (this.nb || 0) + 1); this.put(head('Elements for Body ' + k, name)); const ty = [];
    for (const b of this.mesh.blocks.filter((q) => q.part === part)) { const E = TR.ET[b.type], t = this.type(this.kind[b.type]), l = []; ty.push(t); for (let e = 0; e < b.ne; e++) { const n = Array.from(b.conn.subarray(e * E.npe, (e + 1) * E.npe), (i) => i + 1); l.push(conv ? conv(b.type, n, e) : n); } this.rows(l, t, mat); } return ty;
  }
  facets(scope) { const p = TR.mesh.pick(this.doc, this.geom, this.mesh, scope), o = []; for (const g of p.facets) { const m = g.conn.length / g.n; for (let e = 0; e < g.n; e++) { const c = Array.from(g.conn.subarray(e * m, (e + 1) * m), (i) => i + 1); o.push(m === 6 ? [c[0], c[1], c[2], c[2], c[3], c[4], c[2], c[5]] : m === 3 ? [c[0], c[1], c[2], c[2]] : c); } } return o; }
  set(name, scope) { const n = Array.from(TR.mesh.pick(this.doc, this.geom, this.mesh, scope).nodes, (i) => i + 1); this.put('CMBLOCK,' + name + ',NODE,' + w(n.length, 8), '(8i10)'); for (let i = 0; i < n.length; i += 8) this.lines.push(n.slice(i, i + 8).map((x) => w(x, 10)).join('')); return this; }
  table(name, v, t) { t = t || [0, 1]; this.put('*DIM,' + name + ',TABLE,' + t.length + ',1,1,TIME,', '! Time values', '*TAXIS,' + name + '(1),1,' + t.map(G).join(',') + ',', '! Load values'); v.forEach((x, i) => this.put(name + '(' + (i + 1) + ',1,1) = ' + G(x) + ',')); return '%' + name + '%'; }
  materials(m) { this.put('csys,0', 'toffst,' + (this.F > 2 ? 459.67 : 273.15) + ',  ! Temperature offset from absolute zero', head('Set Reference Temperature'), 'tref,' + (this.F > 2 ? '71.6' : '22.'), '/wb,mat,start', head('Send Materials')); m.forEach((q, i) => { for (const k in q) if (!Array.isArray(q[k])) this.put('MP,' + k + ',' + (i + 1) + ',' + G(q[k]) + ',\t! unit'); else this.put(...q[k].map((x) => x.replace('#', i + 1))); this.put('MP,RSVX,' + (i + 1) + ',0.00017,', 'MP,MURX,' + (i + 1) + ',10000,'); }); return this.put('/wb,mat,end'); }
  /* contact on one pair of scopes, both ways of writing being the same */
  contact(name, a, b, keys, real, mu) {
    const c = ++this.nt, t = ++this.nt; this.put(head('Create Contact', name), '/com,             Real Constant Set For Above Contact Is ' + t + ' & ' + c, '*set,tid,' + t, '*set,cid,' + c, 'r,tid', 'r,cid', 'et,tid,170', 'et,cid,174'); for (const k in keys) this.put('keyo,cid,' + k + ',' + keys[k]); for (const k in real) this.put('rmod,tid,' + k + ',' + G(real[k]), 'rmod,cid,' + k + ',' + G(real[k])); if (mu) this.put('MP,MU,cid,' + mu);
    this.rows(this.facets(a), c, c, { real: c }); this.rows(this.facets(b), t, c, { real: c }); return this;
  }
  remote(name, scope, node, soft) { const c = ++this.nt, t = ++this.nt; this.put(head('Construct Remote Point', name), '*set,tid,' + t, '*set,cid,' + c, 'et,cid,174', 'et,tid,170', 'keyo,tid,2,1', 'keyo,tid,4,111111', 'keyo,cid,12,5', 'keyo,cid,4,' + (soft ? 1 : 2), 'keyo,cid,2,2'); this.rows(this.facets(scope), c, c, { real: c }); this.put('*set,_npilot,' + node, '_npilot20=_npilot', 'type,tid', 'mat ,cid', 'real,cid', 'tshape,pilo', 'en,' + ++this.ne + ',_npilot', 'tshape'); return this; }
  surf(title, name, scope, num, keys) { const t = this.type(num); this.lines.pop(); this.put(head(title, name), 'et,' + t + ',' + num); for (const k in keys || {}) this.put('keyop,' + t + ',' + k + ',' + keys[k]); this.rows(this.facets(scope), t, t, { real: t, esys: 0 }); return t; }
  solve(lines) { return this.put('/com,************************* SOLUTION ********', 'fini', '/solu', 'cntr,print,1', 'nldi,cont,iter', 'rescontrol,define,last,last,,dele', ...lines, 'outres,erase', 'outres,all,none', 'outres,nsol,all', '/nopr', 'solve', '/wb,file,end', 'save', 'finish'); }
  text() { return this.lines.join('\r\n') + '\r\n'; }
}
const steel = { DENS: 7.85e-9, ALPX: 1.2e-5, C: 4.34e8, KXX: 60.5, EX: 2e5, NUXY: 0.3 }, alu = { DENS: 2.77e-9, ALPX: 2.3e-5, C: 8.75e8, KXX: 148, EX: 71000, NUXY: 0.33 };
const setMat = (m, q) => Object.assign(m, { rho: q.DENS * 1e12, E: q.EX * 1e6, nu: q.NUXY, alpha: q.ALPX, k: q.KXX, cp: q.C * 1e-6, Tref: 295.15 });
const start = (size, order) => { const d = S.newDoc('Case'); setMat(d.materials[0], steel); d.mesh.size = size; d.mesh.order = order || 'quadratic'; return d; };
const part = (d, shape, p, t, r, o) => { const q = S.newPart(S.shape[shape].kind, { type: 'shape', shape, p }, Object.assign({ mat: d.materials[0].id }, o)); q.place = { t: t || [0, 0, 0], r: r || [0, 0, 0] }; d.parts.push(q); return q; };
const face = (p, ...f) => ({ kind: 'face', items: f.map((i) => [p.id, i]) });
/* the flat face of a part that lies furthest along a direction, or the round one with a given radius */
const find = (d, p, test) => TR.geom.build(d, {}).parts.find((g) => g.id === p.id).faces.filter(test).map((f) => f.id), top = (d, p, n) => { const g = TR.geom.build(d, {}).parts.find((q) => q.id === p.id); let b = null, m = -1e9; for (const f of g.faces) if (f.type === 'plane' && TR.v3.dot(f.n, n) > 0.999) { const h = TR.v3.dot(f.c, n); if (h > m) { m = h; b = f.id; } } return b; };

const C = {
  /* one bracket: bolted leg fixed, a force and a pressure on the other, its own weight; tables for the loads */
  bracket() {
    const d = start(0.008), p = part(d, 'bracket', { a: 0.06, b: 0.06, w: 0.04, t: 0.006, rf: 0.006, rh: 0.0045, nh: 2 }), a = S.newAnalysis('static'); d.analyses.push(a); const up = top(d, p, [0, 0, 1]), side = top(d, p, [-1, 0, 0]), low = top(d, p, [0, 0, -1]);
    a.loads.push(S.newLoad('fixed', { scope: face(p, low) }), S.newLoad('force', { scope: face(p, up), by: 'comp', x: 250, y: 0, z: -400 }), S.newLoad('pressure', { scope: face(p, side), p: 2e5 }), S.newLoad('gravity', { dir: [0, 0, -1] }));
    return { doc: d, write(mesh, geom) {
      const o = new Out('case--Static Structural (A5)', mesh, geom, d).nodes(); o.body(p.id, 'Bracket \\ left', 1); o.materials([steel]); o.set('TOP_FACE', face(p, up)); o.put('/com,*********** Fixed Supports ***********'); o.set('_FIXEDSU', face(p, low)); o.put('cmsel,s,_FIXEDSU', 'd,all,all', 'nsel,all');
      let A = 0; const X = mesh.X, tri = (i, j, k) => TR.v3.len(TR.v3.cross([0, 1, 2].map((c) => X[3 * j + c] - X[3 * i + c]), [0, 1, 2].map((c) => X[3 * k + c] - X[3 * i + c]))) / 2; for (const f of o.facets(face(p, up))) A += tri(f[0] - 1, f[1] - 1, f[2] - 1) * 1e6;
      const f = o.surf('Define Force Using Surface Effect Elements', 'Pull', face(p, up), 154, { 2: 1, 4: 0, 7: 1 }), q = o.surf('Define Pressure Using Surface Effect Elements', 'Wind', face(p, side), 154, {}), t1 = o.table('_loadvari20x', [0, 250 / A]), t3 = o.table('_loadvari20z', [0, -400 / A]), t2 = o.table('_loadvari21', [0, 0.2]);
      o.solve(['antype,0', 'nlgeom,off', 'acel,0.,0.,9806.6', 'esel,s,type,,' + f, 'sfe,all,1,pres,1,' + t1, 'sfe,all,3,pres,1,' + t3, 'esel,s,type,,' + q, 'sfe,all,1,pres,1,' + t2, 'esel,all', 'nsub,1,1,1', 'time,1.', 'stabilize,off']); return o.text(); } };
  },
  /* two blocks of different material, bonded; a remote force and a point mass through pilot nodes, held by a remote displacement */
  bonded() {
    const d = start(0.01); d.materials.push(setMat(Object.assign(S.defaults(S.material), { id: 'alu', name: 'Alu' }), alu)); const a = part(d, 'box', { x: 0.06, y: 0.03, z: 0.02 }), b = part(d, 'box', { x: 0.05, y: 0.03, z: 0.02 }, [0.06, 0, 0], null, { mat: 'alu' }), an = S.newAnalysis('static'); d.analyses.push(an); d.mesh.locals.push(S.newMeshLocal('size', { scope: { kind: 'body', items: [[b.id, 0]] }, size: 0.007 }));
    const l = top(d, a, [-1, 0, 0]), ra = top(d, a, [1, 0, 0]), lb = top(d, b, [-1, 0, 0]), rb = top(d, b, [1, 0, 0]), tb = top(d, b, [0, 0, 1]), at = [0.15, 0.015, 0.03], at2 = [0.085, 0.015, 0.05], at0 = [0, 0.015, 0.01];
    d.connections.push(S.newConnection('contact', { a: face(a, ra), b: face(b, lb), type: 'bonded', form: 'mpc' }), S.newConnection('pointMass', { a: face(b, tb), m: 2, at: at2, behave: 'rigid' }));
    an.loads.push(S.newLoad('remoteDisp', { scope: face(a, l), at: at0, behave: 'rigid', ux: 0, uy: 0, uz: 0, rx: 0, ry: 0, rz: 0 }), S.newLoad('remoteForce', { scope: face(b, rb), at, by: 'comp', x: 0, y: 300, z: -500 }), S.newLoad('accel', { by: 'comp', x: 0, y: 0, z: 30 }));
    return { doc: d, write(mesh, geom) {
      const n = mesh.nn, o = new Out('case--Static Structural (B5)', mesh, geom, d).nodes([at0, at, at2]); o.body(a.id, 'Base', 1); o.body(b.id, 'Arm', 2); o.materials([steel, alu]); o.contact('Bonded - Base To Arm', face(a, ra), face(b, lb), { 12: 5, 2: 2, 9: 1, 5: 0 }, { 3: 10, 6: 0 });
      o.remote('Remote Displacement', face(a, l), n + 1, false); o.remote('Remote Force', face(b, rb), n + 2, true); o.remote('Point Mass', face(b, tb), n + 3, false); const m = o.type(21); o.put('r,' + m + ',0.002,0.002,0.002,0,0,0', 'type,' + m, 'real,' + m, 'en,' + ++o.ne + ',' + (n + 3));
      o.put('/com,*********** Define Remote Displacement ***********'); for (const q of ['ux', 'uy', 'uz', 'rotx', 'roty', 'rotz']) o.put('d,' + (n + 1) + ',' + q + ',0'); o.solve(['antype,0', 'acel,0,0,30000', 'f,' + (n + 2) + ',fy,' + o.table('_loadvari31y', [0, 300]), 'f,' + (n + 2) + ',fz,' + o.table('_loadvari31z', [0, -500]), 'nsub,1,1,1', 'time,1.']); return o.text(); } };
  },
  /* two plates clamped by a bolt that is cut for its preload; friction between the plates, then a pull in a second step */
  bolted() {
    const d = start(0.01), t = 0.01, P = { x: 0.04, y: 0.04, z: t, r: 0.0055 }, a = part(d, 'plateHole', P), b = part(d, 'plateHole', P, [0, 0, t]), k = part(d, 'bolt', { d: 0.01, l: 2 * t + 0.01, af: 0.016, hh: 0.006, nut: true }), g0 = TR.geom.build(d, {}), ga = g0.parts[0], gb = g0.parts[2], hole = ga.faces.find((f) => f.type === 'cylinder'), sh = gb.faces.filter((f) => f.type === 'cylinder').sort((x, y) => x.r - y.r)[0];
    /* put the bolt in the hole, its shank along Z through both plates */
    const zs = (gb.faces.filter((f) => f.type === 'plane' && Math.abs(f.n[2]) > 0.99).map((f) => [f.c[2], f.n[2], f.id])).sort((x, y) => x[0] - y[0]), under = zs.filter((q) => q[1] > 0)[0], over = zs.filter((q) => q[1] < 0).pop(); k.place.t = [hole.axis.o[0] - sh.axis.o[0], hole.axis.o[1] - sh.axis.o[1], -under[0]];
    const an = S.newAnalysis('static'); d.analyses.push(an); Object.assign(an.set, { steps: 2, endTimes: [[1], [2]], sub0: 1, subMin: 1, subMax: 20 });
    const la = top(d, a, [0, 0, -1]), ta = top(d, a, [0, 0, 1]), lb = top(d, b, [0, 0, -1]), tb = top(d, b, [0, 0, 1]), fa = top(d, a, [-1, 0, 0]), fb = top(d, b, [1, 0, 0]);
    d.connections.push(S.newConnection('contact', { a: face(a, ta), b: face(b, lb), type: 'frictional', mu: 0.3 }), S.newConnection('contact', { a: face(k, under[2]), b: face(a, la), type: 'bonded' }), S.newConnection('contact', { a: face(k, over[2]), b: face(b, tb), type: 'bonded' }));
    an.loads.push(S.newLoad('fixed', { scope: face(a, fa) }), S.newLoad('bolt', { scope: face(k, sh.id), F: 8000, lock: true }), S.newLoad('force', { scope: face(b, fb), by: 'comp', x: { tab: [[0, 0], [1, 0], [2, 1200]] }, y: 0, z: 0 }));
    return { doc: d, bolt: k.id, faces: { la, ta, lb, tb, fa, fb }, write(mesh, geom) {
      /* the shank is cut between two layers of elements: their shared nodes get twins */
      const zc = t + 1e-7, blocks = mesh.blocks.filter((q) => q.part === k.id), up = new Set(), dn = new Set(), above = new Map(), r2 = (sh.r * 1.02) ** 2, ox = hole.axis.o[0], oy = hole.axis.o[1]; const inShank = new Map();
      for (const q of blocks) { const E = TR.ET[q.type]; for (let e = 0; e < q.ne; e++) { let x = 0, y = 0, z = 0; for (let i = 0; i < E.nc; i++) { const n = 3 * q.conn[e * E.npe + i]; x += mesh.X[n] / E.nc; y += mesh.X[n + 1] / E.nc; z += mesh.X[n + 2] / E.nc; } const s = z > zc; inShank.set(q.type + e, s); for (let i = 0; i < E.npe; i++) (s ? up : dn).add(q.conn[e * E.npe + i]); } } void r2; void ox; void oy;
      const cut = [...up].filter((i) => dn.has(i)); cut.forEach((i, j) => above.set(i + 1, mesh.nn + 2 + j)); const pt = (i) => [mesh.X[3 * i], mesh.X[3 * i + 1], mesh.X[3 * i + 2]], o = new Out('case--Static Structural (C5)', mesh, geom, d).nodes([[ox, oy, t], ...cut.map(pt)]);
      o.body(a.id, 'Lower plate', 1); o.body(b.id, 'Upper plate', 1); o.body(k.id, 'Bolt', 1, (type, n, e) => (inShank.get(type + e) ? n.map((i) => above.get(i) || i) : n)); o.materials([steel]);
      const k0 = o.facets; o.facets = function (s) { const l = k0.call(this, s); return s.items[0][0] === k.id && s.items[0][1] === over[2] ? l.map((q) => q.map((i) => above.get(i) || i)) : l; };
      o.contact('Frictional - Plates', face(a, ta), face(b, lb), { 12: 0, 2: 0, 9: 0, 10: 2 }, { 3: 1, 6: 0 }, 0.3); o.contact('Bonded - Head', face(k, under[2]), face(a, la), { 12: 5, 2: 0, 9: 1 }, { 3: 1 }); o.contact('Bonded - Nut', face(k, over[2]), face(b, tb), { 12: 5, 2: 0, 9: 1 }, { 3: 1 });
      const pt1 = o.type(179); o.lines.pop(); o.put(head('Create Bolt Pretension', 'Bolt Pretension'), 'et,' + pt1 + ',179', 'sectype,' + pt1 + ',pretension,_BOLT1', 'secdata,' + (mesh.nn + 1) + ',0.,0.,1.'); o.rows(cut.map((i) => [i + 1, above.get(i + 1), mesh.nn + 1]), pt1, 1, { real: pt1 });
      o.put(head('Fixed Supports')); o.set('_FIXEDSU', face(a, fa)); o.put('cmsel,s,_FIXEDSU', 'd,all,all', 'nsel,all'); const s1 = o.surf('Define Force Using Surface Effect Elements', 'Shear pull', face(b, fb), 154, { 2: 1 }), tv = o.table('_loadvari44x', [0, 0, 1200 / (40 * t * 1e3)], [0, 1, 2]);
      o.put('sload,' + pt1 + ',PL01,LOCK,FORC,8000,1,2', '/solu', 'antype,0', 'nlgeom,off', 'autots,on', 'esel,s,type,,' + s1, 'sfe,all,1,pres,1,' + tv, 'esel,all', '/com,******************* SOLVE FOR LS 1 OF 2 ****************', 'nsub,1,20,1', 'time,1.', 'outres,all,all', 'solve', '/com,******************* SOLVE FOR LS 2 OF 2 ****************', 'nsub,1,20,1', 'time,2.', 'solve', 'finish'); return o.text(); } };
  },
  /* a portal of I-beams under a line load and a clamped plate of quadratic shells under pressure, in inches and pounds */
  frame() {
    const d = start(0.05, 'linear'), i = 0.0254; d.units = 'in'; const q = { EX: 29e6, NUXY: 0.3, DENS: 7.35e-4, ALPX: 6.5e-6, KXX: 8, C: 40 }; Object.assign(d.materials[0], { E: 29e6 * 4.4482216152605 / i / i, nu: 0.3, rho: 7.35e-4 * 4.4482216152605 / i ** 4, alpha: 6.5e-6 * 1.8, Tref: 295.15 });
    const f = part(d, 'frame', { nodes: [[0, 0, 0], [0, 0, 100 * i], [150 * i, 0, 100 * i], [150 * i, 0, 0]], members: [[1, 2], [2, 3], [3, 4]] }, null, null, { sec: 'I', dims: [[4 * i], [8 * i], [0.25 * i], [0.4 * i]], up: [0, 1, 0] }), s = part(d, 'sheet', { x: 20 * i, y: 10 * i, r: 0 }, [0, 40 * i, 0], null, { thick: 0.25 * i }); d.mesh.locals.push(S.newMeshLocal('size', { scope: { kind: 'body', items: [[f.id, 0]] }, size: 10 * i }), S.newMeshLocal('size', { scope: { kind: 'body', items: [[s.id, 0]] }, size: 1.25 * i }));
    const an = S.newAnalysis('static'); d.analyses.push(an); const g = TR.geom.build(d, {}), gf = g.parts[0], gs = g.parts[1], at = (e, p) => TR.v3.len(TR.v3.sub(e.p, p.map((v) => v * i))) < 1e-9, foot = gf.verts.filter((v) => Math.abs(v.p[2]) < 1e-9).map((v) => [f.id, v.id]), beam = gf.edges.find((e) => Math.abs(e.P[2] - 100 * i) < 1e-9 && Math.abs(e.P[5] - 100 * i) < 1e-9).id, corner = gf.verts.find((v) => at(v, [0, 0, 100])).id, end = gs.edges.find((e) => Math.abs(e.P[0]) < 1e-9 && Math.abs(e.P[e.P.length - 3]) < 1e-9).id;
    an.loads.push(S.newLoad('fixed', { scope: { kind: 'vertex', items: foot } }), S.newLoad('force', { scope: { kind: 'vertex', items: [[f.id, corner]] }, by: 'comp', x: 500 * 4.4482216152605, y: 0, z: 0 }), S.newLoad('linePressure', { scope: { kind: 'edge', items: [[f.id, beam]] }, by: 'vector', mag: (20 * 4.4482216152605) / i, dir: [0, 0, -1] }), S.newLoad('fixed', { name: 'Clamp', scope: { kind: 'edge', items: [[s.id, end]] } }), S.newLoad('pressure', { scope: face(s, 0), p: (2 * 4.4482216152605) / i / i }));
    return { doc: d, frame: f.id, sheet: s.id, write(mesh, geom) {
      /* the direct mesh is linear; the deck has the plate with half as many quadratic shells and the beams with midside nodes, on the same nodes */
      const X = mesh.X, sb = mesh.blocks.find((q) => q.part === s.id), fb = mesh.blocks.find((q) => q.part === f.id), key = (x, y) => Math.round((x / i) * 1e4) + ',' + Math.round((y / i - 40) * 1e4), at2 = new Map(); for (const n of mesh.partNodes[s.id]) at2.set(key(X[3 * n], X[3 * n + 1]), n); const xs = [...new Set([...at2.keys()].map((k) => +k.split(',')[0]))].sort((x, y) => x - y), ys = [...new Set([...at2.keys()].map((k) => +k.split(',')[1]))].sort((x, y) => x - y), nd = (a, b) => at2.get(xs[a] + ',' + ys[b]) + 1; void sb;
      const o = new Out('case--Static Structural (D5)', mesh, geom, d, { in: true }), up = Array.from({ length: fb.ne }, (_, e) => { const n = 3 * fb.conn[2 * e]; return [X[n], X[n + 1] + 1, X[n + 2]]; }); o.nodes(up); const quads = []; for (let b = 0; b + 2 < ys.length; b += 2) for (let a = 0; a + 2 < xs.length; a += 2) quads.push([nd(a, b), nd(a + 2, b), nd(a + 2, b + 2), nd(a, b + 2), nd(a + 1, b), nd(a + 2, b + 1), nd(a + 1, b + 2), nd(a, b + 1)]);
      o.put(head('Elements for Body 1', 'Portal')); const bt = o.type(188), ls = []; for (let e = 0; e < fb.ne; e++) ls.push([fb.conn[2 * e] + 1, fb.conn[2 * e + 1] + 1, mesh.nn + 1 + e]); o.put('sectype,' + bt + ',BEAM,I', 'secdata,4,4,8,0.4,0.4,0.25'); o.rows(ls, bt, 1); const e1 = o.ne;
      o.put(head('Elements for Body 2', 'Plate')); const st = o.type(281); o.put('sectype,' + st + ',shell', 'secdata,0.25,1', 'secoff,mid'); o.rows(quads, st, 1); o.materials([q]); o.set('_FEET', { kind: 'vertex', items: foot }); o.set('_CLAMP', { kind: 'edge', items: [[s.id, end]] });
      o.put('cmsel,s,_FEET', 'd,all,all', 'cmsel,s,_CLAMP', 'd,all,ux,0', 'd,all,uy,0', 'd,all,uz,0', 'd,all,rotx,0', 'd,all,roty,0', 'd,all,rotz,0', 'nsel,all'); const cn = mesh.points[f.id + ':' + corner] + 1; o.put('f,' + cn + ',fx,500', 'esel,s,type,,' + st, 'sfe,all,2,pres,1,2', 'esel,all'); const lb = ls.map((l, e) => [l, e]).filter(([l]) => l.slice(0, 2).every((n) => Math.abs(X[3 * n - 1] - 100 * i) < 1e-9)); for (const [l, e] of lb) { void l; o.put('sfbeam,' + (e1 - ls.length + e + 1) + ',2,pres,-20'); } o.solve(['antype,0', 'nsub,1,1,1', 'time,1.']); return o.text(); } };
  },
  /* natural frequencies of a stretched bar with a mass at its end, the stretch being a first solution in the same file */
  modal() {
    const d = start(0.01), p = part(d, 'box', { x: 0.3, y: 0.02, z: 0.01 }), a = S.newAnalysis('static'), m = S.newAnalysis('modal', { from: a.id }); d.analyses.push(a, m); m.set.nModes = 4; const l = top(d, p, [-1, 0, 0]), r = top(d, p, [1, 0, 0]);
    d.connections.push(S.newConnection('pointMass', { a: face(p, r), m: 0.5, behave: 'rigid' })); a.loads.push(S.newLoad('fixed', { scope: face(p, l) }), S.newLoad('pressure', { scope: face(p, r), p: -1e8 })); m.loads.push(S.newLoad('fixed', { scope: face(p, l) }));
    return { doc: d, write(mesh, geom) { const o = new Out('case--Modal (E5)', mesh, geom, d).nodes([[0.3, 0.01, 0.005]]); o.body(p.id, 'Bar', 1); o.materials([steel]); o.remote('Point Mass', face(p, r), mesh.nn + 1, false); const t = o.type(21); o.put('r,' + t + ',0.0005,0.0005,0.0005', 'type,' + t, 'real,' + t, 'en,' + ++o.ne + ',' + (mesh.nn + 1)); o.set('_FIXEDSU', face(p, l)); o.put('cmsel,s,_FIXEDSU', 'd,all,all', 'nsel,all'); const s = o.surf('Define Pressure Using Surface Effect Elements', 'Stretch', face(p, r), 154, {});
      o.put('/solu', 'antype,0', 'esel,s,type,,' + s, 'sfe,all,1,pres,1,-100', 'esel,all', 'rescontrol,linear', 'time,1.', 'solve', 'finish', '/solu', 'antype,,restart,,,perturb', 'perturb,modal,,,parkeep', 'solve,elform', 'modopt,lanb,4', 'mxpand,4,,,yes', 'solve', 'finish'); return o.text(); } };
  },
  /* a wall hot on one side with air on the other, then the stress its temperatures cause */
  heat() { return hot(true); }, warp() { return hot(false); }
};
function hot(first) {
  const d = start(0.008), p = part(d, 'box', { x: 0.08, y: 0.04, z: 0.016 }), a = S.newAnalysis('thermal'), b = S.newAnalysis('static', { from: a.id }); d.analyses.push(a, b); const l = top(d, p, [-1, 0, 0]), r = top(d, p, [1, 0, 0]), u = top(d, p, [0, 0, 1]);
  a.loads.push(S.newLoad('temp', { scope: face(p, l), T: 473.15 }), S.newLoad('convection', { scope: face(p, r, u), h: 250, T: 303.15 }), S.newLoad('heatFlux', { scope: face(p, top(d, p, [0, 1, 0])), q: 5000 })); b.loads.push(S.newLoad('fixed', { scope: face(p, l) }));
  return { doc: d, write(mesh, geom, results) {
    const o = new Out('case--' + (first ? 'Steady-State Thermal (F5)' : 'Static Structural (G5)'), mesh, geom, d, { heat: first }).nodes(); o.body(p.id, 'Wall', 1); o.materials([steel]);
    if (first) { o.set('_TEMP1', face(p, l)); const c = o.surf('Create Convection', 'Convection', face(p, r, u), 152, { 8: 2 }), q = o.surf('Create Heat Flux', 'Heat Flux', face(p, top(d, p, [0, 1, 0])), 152, { 8: 1 }), tv = o.table('_loadvari60', [200, 200]); o.solve(['antype,0', 'cmsel,s,_TEMP1', 'd,all,temp,' + tv, 'nsel,all', 'esel,s,type,,' + c, 'sfe,all,1,conv,1,0.25', 'sfe,all,1,conv,2,30.', 'esel,s,type,,' + q, 'sfe,all,1,hflux,1,5', 'esel,all', 'bfunif,temp,22.', 'autots,on', 'nsub,1,10,1', 'time,1.']); return o.text(); }
    o.set('_FIXEDSU', face(p, l)); o.put('cmsel,s,_FIXEDSU', 'd,all,all', 'nsel,all', head('Imported Body Temperature')); const T = results[a.id].sets.slice(-1)[0].T; for (let i = 0; i < mesh.nn; i++) o.lines.push('bf,' + (i + 1) + ',temp,' + (T[i] - 273.15).toFixed(5)); o.solve(['antype,0', 'nsub,1,1,1', 'time,1.']); return o.text(); } };
}
/* the numbers worth comparing: largest movement and stress, reactions, frequencies, temperatures */
const answer = (doc, g, m, a, r) => { const s = r.sets[r.sets.length - 1], o = { type: a.type }; if (a.type === 'modal') o.freq = r.sets.map((q) => q.freq); else if (a.type === 'thermal') { o.Tmin = Math.min(...s.T); o.Tmax = Math.max(...s.T); o.Q = Object.values(s.react).map((q) => q.Q).sort((x, y) => x - y); } else { o.u = TR.post.field(doc, g, m, r, 'u.sum', { set: r.sets.length - 1 }).max; o.vm = TR.post.field(doc, g, m, r, 's.vm', { set: r.sets.length - 1 }).max; o.F = a.loads.filter((l) => S.load[l.kind].group === 'Supports').map((l) => s.react[l.id].F); } return o; };
module.exports = { cases: C, answer, Out, face, part, start, steel, top };
if (require.main === module) (async () => {
  const file = path.join(__dirname, 'answers.json'), all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
  for (const k of Object.keys(C)) { if (process.argv[2] && process.argv[2] !== k) continue; const c = C[k](), h = TR.script.host({ doc: c.doc, assets: {} }), g = TR.geom.build(c.doc, {}), m = await h.mesh(), res = {}; all[k] = []; for (const a of c.doc.analyses) { const r = (res[a.id] = await h.solve(a.id)); all[k].push(answer(c.doc, g, m, a, r)); } const t = c.write(m, g, res); fs.writeFileSync(path.join(__dirname, k + '.dat'), t); console.log(k + '.dat', m.nn + ' nodes', (t.length / 1024).toFixed(0) + ' kB'); }
  fs.writeFileSync(file, JSON.stringify(all, null, 1));
})();
