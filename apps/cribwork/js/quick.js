/* Cribwork Quick engine: feature list in, live answer out. The heavy work is src/quick.c compiled to js/quick-wasm.js.

   Model (kept in doc.quick)
     { v:1, mat:materialId, study:'strength'|'heat'|'shake', features:[Feature], marks:[Mark], gravity:null|[x,y,z] (m/s2), lighten:null|asset key }
     Feature = { id, type, name, op:'add'|'cut'|'keep', at:[x,y,z], rot:[rx,ry,rz], p:{sizes}, blend, round, off }
     Mark    = { id, kind, faces:[key], spot:null|{c:[x,y,z], r}, ...values, off }       see TR.quick.markDefs
     Face key = 'featureId:copy:sub:face'   (copy 0 is the feature itself, others come from patterns; sub separates the pieces of one feature, such as a counterbore)

   TR.quick.ready()                                     compiles the solver
   TR.quick.solve({model, mat, level, surf?}, ctx)      level 0 rough, 1 normal, 2 fine. Returns the surface with results at its points; see `solve`
   TR.quick.surface(model, {tris})                      surface only, no solve
   TR.quick.toPart(model, {tris, assets})               {src, place, asset, faces:{key:number}} for a normal Cribwork part (needs TR.geom)
   TR.quick.fromPart(part, materialId)                  a Quick model that starts from an existing part
   Also registered as worker commands quick.solve, quick.surface, quick.pack. No DOM here. */
(function () {
  'use strict';
  const TR = globalThis.TR, Q = (TR.quick = TR.quick || {});
  const { add, sub, mul, dot, cross, len, unit } = TR.v3;
  const PI = Math.PI;

  /* ================================================ what can be made ================================================ */
  const L = (k, label, d, o) => Object.assign({ k, label, t: 'num', q: 'length', d }, o || {});
  const N = (k, label, d, o) => Object.assign({ k, label, t: 'int', d }, o || {});
  /* faces: local number -> what dragging it does. grow: outward drag of 1 changes the size by `by` and moves the origin by `shift` (local) */
  const F = (name, k, by, shift) => ({ name, k, by, shift });
  Q.defs = {
    block: { label: 'Block', aka: 'box cube cuboid', fields: [L('x', 'Length', 0.06), L('y', 'Width', 0.04), L('z', 'Height', 0.02)], rounds: true,
      faces: [F('left side', 'x', 1, [-0.5, 0, 0]), F('right side', 'x', 1, [0.5, 0, 0]), F('front side', 'y', 1, [0, -0.5, 0]), F('back side', 'y', 1, [0, 0.5, 0]), F('underside', 'z', 1, [0, 0, -1]), F('top', 'z', 1, [0, 0, 0])] },
    cyl: { label: 'Cylinder', aka: 'rod shaft pin round', fields: [L('r', 'Radius', 0.012), L('h', 'Height', 0.04)], rounds: true, faces: [F('bottom', 'h', 1, [0, 0, -1]), F('top', 'h', 1, [0, 0, 0]), F('side', 'r', 1)] },
    tube: { label: 'Tube', aka: 'pipe ring sleeve', fields: [L('r', 'Outer radius', 0.02), L('ri', 'Inner radius', 0.015), L('h', 'Height', 0.05)], faces: [F('bottom', 'h', 1, [0, 0, -1]), F('top', 'h', 1, [0, 0, 0]), F('outside', 'r', 1), F('bore', 'ri', -1)] },
    cone: { label: 'Cone', aka: 'taper frustum', fields: [L('r1', 'Bottom radius', 0.02), L('r2', 'Top radius', 0.01, { zero: true }), L('h', 'Height', 0.03)], rounds: true, faces: [F('bottom', 'h', 1, [0, 0, -1]), F('top', 'h', 1, [0, 0, 0]), F('side', 'r1', 1)] },
    sphere: { label: 'Ball', aka: 'sphere dome', fields: [L('r', 'Radius', 0.015)], faces: [F('surface', 'r', 1)] },
    wedge: { label: 'Wedge', aka: 'ramp gusset triangle prism', fields: [L('x', 'Length', 0.04), L('y', 'Width', 0.03), L('z', 'Height', 0.03), L('t', 'Length at the top', 0, { zero: true })], faces: [F('front side', 'y', 1, [0, -0.5, 0]), F('back side', 'y', 1, [0, 0.5, 0]), F('underside', 'z', 1, [0, 0, -1]), F('slope', 'x', 1, [0, 0, 0]), F('top', 'z', 1, [0, 0, 0]), F('back', 'x', 1, [-1, 0, 0])] },
    rib: { label: 'Rib', aka: 'gusset web stiffener', fields: [L('x', 'Reach', 0.03), L('z', 'Height', 0.03), L('t', 'Thickness', 0.004)], faces: [F('front side', 't', 1, [0, 0, 0]), F('back side', 't', 1, [0, 0, 0]), F('underside', 'z', 1, [0, 0, -1]), F('slope', 'x', 1, [0, 0, 0]), F('back', 'x', 1, [-1, 0, 0])] },
    extrude: { label: 'Sketch', aka: 'extrude profile polygon draw outline', fields: [{ k: 'pts', label: 'Outline', t: 'table', d: [[0, 0], [0.05, 0], [0.05, 0.015], [0.015, 0.015], [0.015, 0.05], [0, 0.05]], cols: [['X', 'length'], ['Y', 'length']] }, L('h', 'Height', 0.01)], rounds: true, faces: [F('bottom', 'h', 1, [0, 0, -1]), F('top', 'h', 1, [0, 0, 0])] },
    slot: { label: 'Slot', aka: 'obround oval', fields: [L('l', 'Length between centres', 0.02), L('r', 'End radius', 0.005), L('h', 'Height', 0.01)], rounds: true, faces: [F('bottom', 'h', 1, [0, 0, -1]), F('top', 'h', 1, [0, 0, 0]), F('side', 'r', 1)] },
    hole: { label: 'Hole', aka: 'drill bore counterbore', cutOnly: true, fields: [L('r', 'Radius', 0.004), L('h', 'Depth', 0, { zero: true, tip: '0 goes all the way through.' }), L('cr', 'Counterbore radius', 0, { zero: true }), L('ch', 'Counterbore depth', 0, { zero: true, show: (o) => o.cr > 0 })], faces: [F('bottom', 'h', 1, [0, 0, 0]), F('mouth', null), F('wall', 'r', 1)] },
    shell: { label: 'Hollow out', aka: 'shell wall thickness', op: true, fields: [L('t', 'Wall', 0.003), { k: 'open', label: 'Open at', t: 'opt', d: 0, opts: [[0, 'Closed'], [6, 'Top'], [5, 'Bottom'], [2, 'Right (+X)'], [1, 'Left (-X)'], [4, 'Back (+Y)'], [3, 'Front (-Y)']] }] },
    pattern: { label: 'Copies', aka: 'pattern array mirror repeat', op: true, fields: [
      { k: 'of', label: 'Copy', t: 'ref', d: null, of: 'features' }, { k: 'kind', label: 'Arrange', t: 'opt', d: 'line', opts: [['line', 'In a line'], ['ring', 'In a ring'], ['mirror', 'Mirrored']] },
      N('n', 'How many in all', 3, { min: 2, max: 60, show: (o) => o.kind !== 'mirror' }), { k: 'step', label: 'Spacing', t: 'vec', q: 'length', d: [0.02, 0, 0], show: (o) => o.kind === 'line' },
      { k: 'axis', label: 'Turn about', t: 'opt', d: 'z', opts: [['x', 'X'], ['y', 'Y'], ['z', 'Z']], show: (o) => o.kind === 'ring' }, { k: 'c', label: 'Centre', t: 'vec', q: 'length', d: [0, 0, 0], show: (o) => o.kind !== 'line' },
      { k: 'span', label: 'Over', t: 'num', q: 'angle', d: 2 * PI, show: (o) => o.kind === 'ring' }, { k: 'plane', label: 'Mirror across', t: 'opt', d: 'x', opts: [['x', 'Plane facing X'], ['y', 'Plane facing Y'], ['z', 'Plane facing Z']], show: (o) => o.kind === 'mirror' }] },
    solid: { label: 'Imported part', hidden: true, fields: [{ k: 'scale', label: 'Scale', t: 'num', q: 'none', d: 1 }], faces: [] },
    layout: { label: 'Lightened shape', hidden: true, fields: [{ k: 'cut', label: 'Keep above', t: 'num', q: 'none', d: 0.5 }], faces: [] }
  };
  Q.markDefs = {
    held: { label: 'Held here', study: ['strength', 'shake'], group: 'support', fields: [] },
    slide: { label: 'Can only slide', study: ['strength', 'shake'], group: 'support', fields: [] },
    force: { label: 'Force', study: ['strength'], group: 'load', fields: [{ k: 'F', label: 'Force', t: 'vec', q: 'force', d: [0, 0, -500] }] },
    pressure: { label: 'Pressure', study: ['strength'], group: 'load', fields: [{ k: 'P', label: 'Pressure', t: 'num', q: 'pressure', d: 1e6 }] },
    twist: { label: 'Twist', study: ['strength'], group: 'load', fields: [{ k: 'M', label: 'Moment', t: 'vec', q: 'moment', d: [0, 0, 5] }] },
    temp: { label: 'Kept at', study: ['heat'], group: 'support', fields: [{ k: 'T', label: 'Temperature', t: 'num', q: 'temp', d: 353.15 }] },
    air: { label: 'Cooled by air or liquid', study: ['heat'], group: 'support', fields: [{ k: 'h', label: 'Film coefficient', t: 'num', q: 'filmCoef', d: 25 }, { k: 'T', label: 'Surroundings', t: 'num', q: 'temp', d: 295.15 }] },
    heat: { label: 'Heat in', study: ['heat'], group: 'load', fields: [{ k: 'W', label: 'Heat', t: 'num', q: 'heatFlow', d: 20 }] }
  };
  const copy = (o) => JSON.parse(JSON.stringify(o));
  Q.newFeature = function (type, over) {
    const d = Q.defs[type], p = {}; for (const f of d.fields) p[f.k] = copy(f.d);
    return Object.assign({ id: TR.uid('q'), type, name: d.label, op: d.cutOnly ? 'cut' : 'add', at: [0, 0, 0], rot: [0, 0, 0], p: Object.assign(p, over && over.p), blend: 0, round: 0, off: false }, over ? { ...over, p: Object.assign(p, over.p) } : {});
  };
  Q.newMark = function (kind, faces, over) { const o = { id: TR.uid('k'), kind, faces: faces || [], spot: null, off: false }; for (const f of Q.markDefs[kind].fields) o[f.k] = copy(f.d); return Object.assign(o, over || {}); };
  Q.newModel = () => ({ v: 1, mat: 'steel', study: 'strength', features: [], marks: [], gravity: null });

  /* ================================================ rotations and placement ================================================ */
  const mm3 = (A, B) => { const C = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]; return C; };
  const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const frame = (f) => ({ R: TR.rot(...f.rot), t: f.at });
  /* Euler angles that give rotation matrix R (same convention as TR.rot) */
  Q.euler = function (R) { const sy = -R[6]; if (Math.abs(sy) < 0.999999) return [Math.atan2(R[7], R[8]), Math.asin(sy), Math.atan2(R[3], R[0])]; return [0, sy > 0 ? PI / 2 : -PI / 2, Math.atan2(-R[1], R[4])]; };
  /* a rotation that takes local z to n */
  Q.faceRot = function (n) { n = unit(n); const x = Math.abs(n[2]) > 0.999 ? [1, 0, 0] : unit(cross([0, 0, 1], n)), y = cross(n, x); return Q.euler([x[0], y[0], n[0], x[1], y[1], n[1], x[2], y[2], n[2]]); };
  function axisRot(a, t) { const c = Math.cos(t), s = Math.sin(t); return a === 'x' ? [1, 0, 0, 0, c, -s, 0, s, c] : a === 'y' ? [c, 0, s, 0, 1, 0, -s, 0, c] : [c, -s, 0, s, c, 0, 0, 0, 1]; }
  /* where the copies of a pattern go: maps p -> R p + t (R may mirror) */
  function copies(p) {
    const out = [];
    if (p.kind === 'line') for (let i = 1; i < p.n; i++) out.push({ R: I3, t: mul(p.step, i) });
    else if (p.kind === 'ring') { const full = Math.abs(Math.abs(p.span) - 2 * PI) < 1e-6, d = p.span / (full ? p.n : Math.max(1, p.n - 1)); for (let i = 1; i < p.n; i++) { const R = axisRot(p.axis, d * i); out.push({ R, t: sub(p.c, TR.mv(R, p.c)) }); } }
    else { const k = 'xyz'.indexOf(p.plane), R = I3.slice(); R[4 * k] = -1; const t = [0, 0, 0]; t[k] = 2 * p.c[k]; out.push({ R, t }); }
    return out;
  }

  /* ================================================ feature list -> primitives ================================================ */
  /* each primitive: { type, op, blend, round, q (numbers), R, t (local -> world), poly?, fid, inst, sub, ext(local half extents or points for the bounding box) } */
  const T = { box: 0, cone: 1, sphere: 2, poly: 3, mesh: 4, grid: 5, shell: 6, slot: 7 }, OP = { add: 0, cut: 1, keep: 2 };
  function primsOf(f, far) {
    const p = f.p, { R, t } = frame(f), out = [], at = (l) => add(t, TR.mv(R, l)), c = Math.max(0, f.round || 0);
    const put = (type, q, l, o) => out.push(Object.assign({ type, op: OP[f.op] || 0, blend: f.blend || 0, round: 0, q, R, t: at(l), sub: out.length }, o));
    const conic = (r1, r2, h, l, bore, o) => { /* rounding: shrink the outline by c, the core grows it back */
      const cc = Math.min(c, h / 2.01, Math.max(r1, r2) / 1.01), s = Math.hypot(h, r1 - r2) / h, k = (r1 - r2) / h, rr = (z) => Math.max(0, r1 - k * z - cc * s);
      put(T.cone, [cc ? rr(cc) : r1, cc ? rr(h - cc) : r2, h / 2 - cc, bore || 0], add(l, [0, 0, h / 2]), Object.assign({ round: cc, ext: { cyl: [Math.max(r1, r2), h / 2] } }, o)); };
    const prism = (pts, h, l, o) => { const cc = Math.min(c, h / 2.01); put(T.poly, [h / 2 - cc], add(l, [0, 0, h / 2]), Object.assign({ poly: pts, round: cc, ext: { pts: pts.flatMap((a) => [[a[0], a[1], -h / 2], [a[0], a[1], h / 2]]) } }, o)); };
    switch (f.type) {
      case 'block': { const cc = Math.min(c, p.x / 2.01, p.y / 2.01, p.z / 2.01); put(T.box, [p.x / 2 - cc, p.y / 2 - cc, p.z / 2 - cc], [0, 0, p.z / 2], { round: cc, ext: { box: [p.x / 2, p.y / 2, p.z / 2] } }); break; }
      case 'cyl': conic(p.r, p.r, p.h, [0, 0, 0]); break;
      case 'tube': conic(p.r, p.r, p.h, [0, 0, 0], p.ri); break;
      case 'cone': conic(p.r1, p.r2, p.h, [0, 0, 0]); break;
      case 'sphere': put(T.sphere, [p.r, p.ri || 0], [0, 0, 0], { ext: { ball: p.r } }); break;
      case 'wedge': case 'rib': { /* outline in x,z pushed along y: local frame of the prism has its z along -y */
        const w = f.type === 'rib' ? p.t : p.y, tp = Math.min(p.x, f.type === 'rib' ? 0 : p.t || 0), pts = [[0, 0], [p.x, 0], [tp, p.z], [0, p.z]]; if (tp <= 1e-9) pts.splice(2, 1);
        out.push({ type: T.poly, op: OP[f.op] || 0, blend: f.blend || 0, round: 0, q: [w / 2], R: mm3(R, [1, 0, 0, 0, 0, -1, 0, 1, 0]), t: at([0, 0, 0]), poly: pts, sub: 0, ext: { pts: pts.flatMap((a) => [[a[0], a[1], -w / 2], [a[0], a[1], w / 2]]) }, remap: tp <= 1e-9 && f.type !== 'rib' ? [1, 0, 2, 3, 5] : [1, 0, 2, 3, 4, 5] }); break; }
      case 'extrude': { let pts = p.pts.filter((a, i) => { const b = p.pts[(i + 1) % p.pts.length]; return Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9; }); if (pts.length < 3) TR.fail('This sketch needs at least three corners.'); prism(pts, p.h, [0, 0, 0]); break; }
      case 'slot': { const cc = Math.min(c, p.h / 2.01, p.r / 1.01); put(T.slot, [p.h / 2 - cc, p.l / 2, p.r], [0, 0, p.h / 2], { round: cc, ext: { box: [p.l / 2 + p.r, p.r, p.h / 2] } }); break; }
      case 'hole': { const d = p.h > 0 ? p.h : far, up = p.h > 0 ? Math.max(p.r, 0.02 * far) : far; put(T.cone, [p.r, p.r, (d + up) / 2, 0], [0, 0, (up - d) / 2], { op: 1, ext: null }); if (p.cr > p.r && p.ch > 0) put(T.cone, [p.cr, p.cr, (p.ch + up) / 2, 0], [0, 0, (up - p.ch) / 2], { op: 1, ext: null }); break; }
      case 'solid': put(T.mesh, [], [0, 0, 0], { mesh: f.p.asset, scale: p.scale || 1, ext: { mesh: true } }); break;
      case 'layout': put(T.grid, [], [0, 0, 0], { grid: f.p.asset, cut: p.cut, op: 2, ext: null }); break;
    }
    return out;
  }
  /* bounding box of a primitive in world axes */
  function boxOf(pr, assets) {
    const e = pr.ext, R = pr.R, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; if (!e) return null;
    const pt = (l) => { const w = add(pr.t, TR.mv(R, l)); for (let i = 0; i < 3; i++) { if (w[i] < lo[i]) lo[i] = w[i]; if (w[i] > hi[i]) hi[i] = w[i]; } };
    if (e.pts) e.pts.forEach(pt);
    else if (e.mesh) { const V = assets[pr.mesh].V, s = pr.scale; for (let i = 0; i < V.length; i += 3) pt([V[i] * s, V[i + 1] * s, V[i + 2] * s]); }
    else for (let i = 0; i < 3; i++) { const h = e.box ? Math.abs(R[3 * i]) * e.box[0] + Math.abs(R[3 * i + 1]) * e.box[1] + Math.abs(R[3 * i + 2]) * e.box[2] : e.ball ? e.ball : Math.abs(R[3 * i + 2]) * e.cyl[1] + e.cyl[0] * Math.sqrt(Math.max(0, 1 - R[3 * i + 2] ** 2)); lo[i] = pr.t[i] - h; hi[i] = pr.t[i] + h; }
    return [...lo, ...hi];
  }
  Q.compile = function (model, assets) {
    assets = assets || {};
    const act = model.features.filter((f) => !f.off), prims = [], by = {}; let bb = null;
    /* size first, so through holes know how far to go */
    let far = 0; for (const f of act) if (f.type !== 'hole' && f.type !== 'pattern' && f.type !== 'shell' && f.type !== 'layout') { for (const pr of primsOf(f, 1)) { const b = boxOf(pr, assets); if (b) far = Math.max(far, Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2])); } }
    far = (far || 0.1) * 1.5;
    const push = (list, f, inst) => { for (const pr of list) { pr.fid = f.id; pr.inst = inst; prims.push(pr); if (pr.type === T.shell) continue; const b = boxOf(pr, assets); if (!b) continue; if (pr.op === 0) bb = bb ? bb.map((v, i) => (i < 3 ? Math.min(v, b[i]) : Math.max(v, b[i]))) : b; else if (pr.op === 2 && bb) bb = bb.map((v, i) => (i < 3 ? Math.max(v, b[i]) : Math.min(v, b[i]))); } };
    for (const f of act) {
      if (f.type === 'shell') { if (bb) { const o = +f.p.open || 0, a = (o - 1) >> 1; push([{ type: T.shell, op: 0, blend: 0, round: 0, open: o, q: [f.p.t, o ? (o - 1 & 1 ? bb[3 + a] : bb[a]) : 0], R: I3, t: [0, 0, 0], sub: 0 }], f, 0); } }
      else if (f.type === 'pattern') { const src = by[f.p.of]; if (src) { let inst = by[f.p.of].n; for (const c of copies(f.p)) { const list = primsOf(src.f, far).map((pr) => { let R = mm3(c.R, pr.R); const t = add(c.t, TR.mv(c.R, pr.t)), o = Object.assign({}, pr, { R, t }); return o; }); push(list, src.f, inst++); } src.n = inst; } }
      else { push(primsOf(f, far), f, 0); by[f.id] = { f, n: 1 }; }
    }
    if (!bb || !(bb[3] > bb[0] && bb[4] > bb[1] && bb[5] > bb[2])) return { prims, bbox: null };
    return { prims, bbox: bb };
  };

  /* ================================================ the WASM side ================================================ */
  let X = null, loading = null, buf = null, onAll = false; // onAll: X is the desktop app's engine, the same solver on all cores
  Q.ready = function () {
    const all = !!TR.native && TR.la.backend === 'native';
    if (X && all === onAll) return Promise.resolve(Q);
    if (all !== onAll) { X = null; loading = null; onAll = all; }
    return (loading = loading || (async () => {
      if (all) { X = TR.native.quick(); Q.x = X; return Q; }
      const b64 = TR.quickWasm; if (!b64) TR.fail('The quick solver is missing from this copy of Cribwork.');
      let by; if (typeof Buffer !== 'undefined') by = Buffer.from(b64, 'base64'); else { const s = atob(b64); by = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) by[i] = s.charCodeAt(i); }
      const m = await WebAssembly.instantiate(by, {}); X = m.instance.exports; Q.x = X; return Q;
    })().catch((e) => { loading = null; if (e.plain) throw e; TR.fail('This browser can’t run the quick solver.', 'It needs WebAssembly with SIMD. A current version of Chrome, Edge, Firefox or Safari has it.'); }));
  };
  const F32 = (p, n) => new Float32Array(X.memory.buffer, p >>> 0, n), I32 = (p, n) => new Int32Array(X.memory.buffer, p >>> 0, n), U8 = (p, n) => new Uint8Array(X.memory.buffer, p >>> 0, n), F64 = (p, n) => new Float64Array(X.memory.buffer, p >>> 0, n);
  const putF = (a) => { const p = X.q_alloc(a.length * 4 || 4) >>> 0; F32(p, a.length).set(a); return p; }, putI = (a) => { const p = X.q_alloc(a.length * 4 || 4) >>> 0; I32(p, a.length).set(a); return p; };
  /* runs fn with everything it allocated released afterwards; running out of memory becomes a plain message */
  async function guarded(fn) {
    const m = X.q_mark();
    try { return await fn(); }
    catch (e) { if (e instanceof WebAssembly.RuntimeError) { const o = X.q_oom(); X = null; loading = null; await Q.ready(); if (o) TR.fail('This needs more memory than the ' + (TR.native ? 'quick solver can use' : 'browser allows') + '.', 'Pick a rougher level, or make the part simpler.'); throw e; } throw e; }
    finally { if (X) X.q_rewind(m); }
  }
  /* one calculation at a time: they share the memory */
  let line = Promise.resolve();
  const inLine = (fn) => { const p = line.then(fn, fn); line = p.catch(() => {}); return p; };

  /* grid axes: longest side of the part along the grid's x, others follow cyclically so nothing is mirrored */
  function axesFor(bb) { const d = [bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]], a = d[0] >= d[1] * 0.999 && d[0] >= d[2] * 0.999 ? 0 : d[1] >= d[2] ? 1 : 2; return [a, (a + 1) % 3, (a + 2) % 3]; }
  function writePrims(prims, ax, assets) {
    const n = prims.length, p = X.q_alloc(n * 144) >>> 0, cache = new Map();
    prims.forEach((pr, i) => {
      let data = 0, cnt = 0, d2 = 0, d3 = 0, scale = 1; const q = pr.q.slice();
      if (pr.poly) { data = putF(pr.poly.flat()); cnt = pr.poly.length; }
      if (pr.mesh != null) { const key = pr.mesh; let m = cache.get(key); if (!m) { const b = meshTree(assets[key]); m = { a: putNodes(b.nodes), b: putF(b.tri), c: putI(b.face) }; cache.set(key, m); } data = m.a; d2 = m.b; d3 = m.c; scale = pr.scale || 1; }
      if (pr.grid != null) { const g = assets[pr.grid]; data = putF(g.v); cnt = g.n[0]; d2 = g.n[1]; d3 = g.n[2]; q.push(g.o[0], g.o[1], g.o[2], g.h, pr.cut); scale = -g.h * 2; }
      const f = F32(p + 144 * i, 36), k = I32(p + 144 * i, 36); f.fill(0);
      k[0] = pr.type; k[1] = pr.op; k[2] = data; k[3] = cnt; f[4] = pr.blend; f[5] = pr.round; f[6] = scale; f[7] = pr.open || 0;
      /* world -> local is the transpose; its columns are then put in grid order */
      const R = pr.R, t = pr.t; for (let r = 0; r < 3; r++) { for (let c = 0; c < 3; c++) f[8 + 4 * r + c] = R[3 * ax[c] + r]; f[8 + 4 * r + 3] = -(R[r] * t[0] + R[3 + r] * t[1] + R[6 + r] * t[2]); }
      for (let j = 0; j < 8; j++) f[20 + j] = q[j] || 0;
      k[28] = d2; k[29] = d3;
      if (pr.type === T.shell && pr.open) { /* the opening is given in part axes, which are the shell's local axes */ }
    });
    X.q_prims(p, n);
  }
  function putNodes(b) { const p = X.q_alloc(b.f.length * 4) >>> 0; F32(p, b.f.length).set(b.f); const k = I32(p, b.f.length); for (let i = 0; i < b.i.length; i += 2) { k[4 * i + 3] = b.i[i]; k[4 * i + 7] = b.i[i + 1]; } return p; }

  /* bounding volume tree and sign normals for a closed triangle skin {V, T, TF} ; kept on the asset */
  const trees = new WeakMap();
  function meshTree(a) {
    if (!a) TR.fail('The imported part behind this shape is missing.', 'Open it in Quick again.');
    let t = trees.get(a); if (t) return t;
    const { V, T: Tr, TF } = a, nt = Tr.length / 3, fn = new Float64Array(3 * nt), vn = new Float64Array(V.length), en = new Map(), nv = V.length / 3;
    const P = (v) => [V[3 * v], V[3 * v + 1], V[3 * v + 2]];
    for (let k = 0; k < nt; k++) {
      const c = [Tr[3 * k], Tr[3 * k + 1], Tr[3 * k + 2]], p = c.map(P), n = unit(cross(sub(p[1], p[0]), sub(p[2], p[0]))); for (let i = 0; i < 3; i++) fn[3 * k + i] = n[i];
      for (let i = 0; i < 3; i++) { const u = unit(sub(p[(i + 1) % 3], p[i])), w = unit(sub(p[(i + 2) % 3], p[i])), an = Math.acos(Math.max(-1, Math.min(1, dot(u, w)))); for (let d = 0; d < 3; d++) vn[3 * c[i] + d] += an * n[d]; const x = c[i], y = c[(i + 1) % 3], key = x < y ? x * nv + y : y * nv + x, e = en.get(key); if (e) for (let d = 0; d < 3; d++) e[d] += n[d]; else en.set(key, n.slice()); }
    }
    /* median split on the longest side of the centroid box */
    const ord = Int32Array.from({ length: nt }, (_, i) => i), cen = new Float32Array(3 * nt); for (let k = 0; k < nt; k++) for (let d = 0; d < 3; d++) cen[3 * k + d] = (V[3 * Tr[3 * k] + d] + V[3 * Tr[3 * k + 1] + d] + V[3 * Tr[3 * k + 2] + d]) / 3;
    const nf = [], ni = [];
    const build = (a0, b0) => {
      const id = ni.length / 2, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], cl = [Infinity, Infinity, Infinity], ch = [-Infinity, -Infinity, -Infinity];
      for (let i = a0; i < b0; i++) { const k = ord[i]; for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) { const v = V[3 * Tr[3 * k + c] + d]; if (v < lo[d]) lo[d] = v; if (v > hi[d]) hi[d] = v; } for (let d = 0; d < 3; d++) { const v = cen[3 * k + d]; if (v < cl[d]) cl[d] = v; if (v > ch[d]) ch[d] = v; } }
      nf.push(...lo.map((v) => v - Math.abs(v) * 1e-7), 0, ...hi.map((v) => v + Math.abs(v) * 1e-7), 0); ni.push(0, 0);
      if (b0 - a0 <= 4) { ni[2 * id] = a0; ni[2 * id + 1] = a0 - b0; return id; }
      const s = [0, 1, 2].sort((p, q) => ch[q] - cl[q] - (ch[p] - cl[p]))[0], sl = Array.from(ord.subarray(a0, b0)).sort((p, q) => cen[3 * p + s] - cen[3 * q + s]); ord.set(sl, a0); const m = (a0 + b0) >> 1;
      const l = build(a0, m), r = build(m, b0); ni[2 * id] = l; ni[2 * id + 1] = r; return id;
    };
    build(0, nt);
    const tri = new Float32Array(30 * nt), face = new Int32Array(nt);
    for (let i = 0; i < nt; i++) {
      const k = ord[i], o = 30 * i; face[i] = TF ? TF[k] : 0; for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) tri[o + 3 * c + d] = V[3 * Tr[3 * k + c] + d];
      const put = (at, n) => { const l = Math.hypot(n[0], n[1], n[2]) || 1; for (let d = 0; d < 3; d++) tri[o + at + d] = n[d] / l; };
      put(9, fn.subarray(3 * k, 3 * k + 3)); for (let c = 0; c < 3; c++) { const v = Tr[3 * k + c], w = Tr[3 * k + (c + 1) % 3]; put(12 + 3 * c, vn.subarray(3 * v, 3 * v + 3)); put(21 + 3 * c, en.get(v < w ? v * nv + w : w * nv + v)); }
    }
    trees.set(a, (t = { nodes: { f: Float32Array.from(nf), i: Int32Array.from(ni) }, tri, face })); return t;
  }

  /* ================================================ surface ================================================ */
  const keyOf = (pr, face) => pr.fid + ':' + pr.inst + ':' + pr.sub + ':' + (face >= 0x4000 ? 'f' : pr.remap ? pr.remap[face] : face);
  /* triangles of the current primitives. `tris` is how many to aim for ; est = {vol, area} from an earlier pass */
  function buildSurface(cm, ax, tris, hMin) {
    const b = cm.bbox, lo = ax.map((a) => b[a]), hi = ax.map((a) => b[a + 3]), d = lo.map((v, i) => hi[i] - v);
    const run = (h) => { const n = d.map((v) => Math.max(1, Math.ceil(v / h - 1e-6)) + 1), hh = d.map((v, i) => v / (n[i] - 1)); /* faces of the box fall between grid lines, never on them */ X.q_surf(n[0], n[1], n[2], lo[0] - 0.487 * hh[0], lo[1] - 0.4871 * hh[1], lo[2] - 0.4869 * hh[2], hh[0], hh[1], hh[2]); return h; };
    let area = cm.area, vol = cm.vol;
    if (!area) { const m = X.q_mark(); run(Math.max(Math.max(...d) / 48, Math.cbrt((d[0] * d[1] * d[2]) / 4e5))); area = X.q_surfArea(); vol = X.q_surfVol(); X.q_rewind(m); if (!(area > 0)) { area = 2 * (d[0] * d[1] + d[1] * d[2] + d[0] * d[2]); } }
    const cap = Math.cbrt((d[0] * d[1] * d[2]) / 9e6); let h = Math.max(Math.sqrt((2.1 * area) / tris), cap, hMin || 0); h = Math.min(h, Math.max(cap, Math.min(...d) / 2.5));
    run(h); return h;
  }
  /* copies the surface out of WASM, back in part axes */
  function takeSurface(cm, ax) {
    const nv = X.q_surfN(0), nt = X.q_surfN(1), nl = X.q_surfN(2), g = F32(X.q_surfPtr(0), 3 * nv), V = new Float32Array(3 * nv), cn = F32(X.q_surfPtr(3), 9 * nt), CN = new Float32Array(9 * nt), id = I32(X.q_surfPtr(2), nt);
    for (let i = 0; i < nv; i++) for (let a = 0; a < 3; a++) V[3 * i + ax[a]] = g[3 * i + a];
    for (let i = 0; i < 3 * nt; i++) for (let a = 0; a < 3; a++) CN[3 * i + ax[a]] = cn[3 * i + a];
    const map = new Map(), faces = [], TF = new Int32Array(nt), lut = new Map();
    for (let t = 0; t < nt; t++) { const c = id[t]; let f = map.get(c); if (f === undefined) { const pr = cm.prims[c >> 16] || cm.prims[0], key = keyOf(pr, c & 0xffff); f = lut.get(key); if (f === undefined) { f = faces.length; faces.push({ key, fid: pr.fid, face: key.endsWith(':f') ? 'f' : +key.split(':')[3], cut: pr.op === 1 }); lut.set(key, f); } map.set(c, f); } TF[t] = f; }
    const Tt = Uint32Array.from(I32(X.q_surfPtr(1), 3 * nt)), sharp = Uint8Array.from(U8(X.q_surfPtr(4), nv)), lines = Uint32Array.from(I32(X.q_surfPtr(6), 2 * nl));
    /* face facts for picking and handles */
    for (const f of faces) { f.area = 0; f.c = [0, 0, 0]; f.n = [0, 0, 0]; f.box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; }
    for (let t = 0; t < nt; t++) { const f = faces[TF[t]], a = 3 * Tt[3 * t], b = 3 * Tt[3 * t + 1], c = 3 * Tt[3 * t + 2], ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], wx = V[c] - V[a], wy = V[c + 1] - V[a + 1], wz = V[c + 2] - V[a + 2], nx = (uy * wz - uz * wy) / 2, ny = (uz * wx - ux * wz) / 2, nz = (ux * wy - uy * wx) / 2, s = Math.hypot(nx, ny, nz); f.area += s; f.n[0] += nx; f.n[1] += ny; f.n[2] += nz; for (let d = 0; d < 3; d++) { f.c[d] += (s * (V[a + d] + V[b + d] + V[c + d])) / 3; for (const q of [a, b, c]) { const v = V[q + d]; if (v < f.box[d]) f.box[d] = v; if (v > f.box[3 + d]) f.box[3 + d] = v; } } }
    for (const f of faces) { f.c = mul(f.c, 1 / (f.area || 1)); const l = Math.hypot(...f.n); f.flat = l > 0.9995 * f.area; f.n = l > 0 ? mul(f.n, 1 / l) : f.n; }
    return { V, T: Tt, TF, CN, sharp, lines, faces, vol: X.q_surfVol(), area: X.q_surfArea(), bbox: boxOfPts(V) };
  }
  function boxOfPts(V) { const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; for (let i = 0; i < V.length; i += 3) for (let d = 0; d < 3; d++) { const v = V[i + d]; if (v < b[d]) b[d] = v; if (v > b[d + 3]) b[d + 3] = v; } return b; }

  Q.surface = (model, o, ctx) => inLine(async () => { await Q.ready(); o = o || {}; return guarded(async () => {
    const assets = (ctx && ctx.assets) || o.assets || {}, cm = Q.compile(model, assets); if (!cm.bbox) return null; const ax = axesFor(cm.bbox); writePrims(cm.prims, ax, assets); buildSurface(cm, ax, o.tris || 30000); const s = takeSurface(cm, ax); return s.T.length ? s : null; }); });
  /* distance, normal and face key at points (part axes) */
  Q.probe = (model, pts, o) => inLine(async () => { await Q.ready(); return guarded(async () => { const assets = (o && o.assets) || {}, cm = Q.compile(model, assets); if (!cm.bbox) return null; writePrims(cm.prims, [0, 1, 2], assets); const n = pts.length / 3, p = putF(pts), d = X.q_alloc(4 * n), g = X.q_alloc(12 * n), k = X.q_alloc(4 * n); X.q_eval(p, n, d, g, k); const id = I32(k, n); return { d: Float32Array.from(F32(d, n)), n: Float32Array.from(F32(g, 3 * n)), key: Array.from(id, (c) => (c < 0 ? null : keyOf(cm.prims[c >> 16], c & 0xffff))) }; }); });

  /* ================================================ solving ================================================ */
  const LEVEL = [ /* cells = cells that hold material, tris = triangles of the skin */
    { name: 'rough', cells: 24000, grid: 4e5, tris: 16000, tol: 7e-4, deg: 2 },
    { name: 'normal', cells: 380000, grid: 5e6, tris: 70000, tol: 2e-4, deg: 2 },
    { name: 'fine', cells: 1200000, grid: 1.4e7, tris: 160000, tol: 1e-4, deg: 2 } ];
  Q.levels = LEVEL;
  /* cells per side: whole box covered exactly, sizes as even as possible, counts divisible by 4 where that costs little */
  function gridFor(d, vol, area, lv, cellsWanted) {
    const want = cellsWanted || lv.cells; let lo = 1e-9, hi = Math.max(...d);
    for (let i = 0; i < 60; i++) { const h = Math.sqrt(lo * hi); (vol / h ** 3 + (0.55 * area) / h ** 2 > want || (d[0] * d[1] * d[2]) / h ** 3 > lv.grid ? (lo = h) : (hi = h)); }
    let h = hi; const n = d.map((v) => { let k = v / h; k = k < 2.5 ? Math.max(2, Math.min(3, Math.ceil((v * 1.8) / h))) : k; const m = k > 11 ? 4 : k > 4 ? 2 : 1; return Math.max(1, Math.round(k / m) * m); });
    n[0] = Math.min(n[0], 2040); return n;
  }
  const nearly = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1e-30);
  let prev = {}; // last answers by study, for a head start

  Q.solve = (job, ctx) => inLine(() => solveNow(job, ctx));
  async function solveNow(job, ctx) {
    await Q.ready(); ctx = ctx || { assets: {}, progress() {}, async tick() {} };
    return guarded(async () => {
      const t0 = now(), model = job.model, study = model.study || 'strength', lv = Object.assign({}, LEVEL[job.level || 0], job.tune), mat = job.mat, assets = Object.assign({}, ctx.assets, job.assets);
      const cm = Q.compile(model, assets); if (!cm.bbox) return { empty: true, say: 'Add a shape to start.' };
      const ax = axesFor(cm.bbox); writePrims(cm.prims, ax, assets);
      const times = {}; let tm = now(); const lap = (k) => { const t = now(); times[k] = (times[k] || 0) + t - tm; tm = t; };
      buildSurface(cm, ax, lv.tris); const surf = takeSurface(cm, ax); lap('surface');
      if (!surf.T.length) return { empty: true, say: 'Nothing is left of the shape. A cut removes all of it.' };
      const res = { study, level: job.level || 0, surf, vol: surf.vol, area: surf.area, mass: surf.vol * num(mat.rho), say: null, times };
      const E = num(mat.E), nu = Math.min(0.49, Math.max(0, num(mat.nu)));
      const marks = model.marks.filter((m) => !m.off && Q.markDefs[m.kind].study.includes(study)), keyIdx = new Map(surf.faces.map((f, i) => [f.key, i]));
      for (const m of marks) if (m.faces.length && !m.faces.some((k) => keyIdx.has(k))) (res.lost = res.lost || []).push(m.id);
      const live = marks.filter((m) => m.faces.some((k) => keyIdx.has(k)));
      const sup = live.filter((m) => Q.markDefs[m.kind].group === 'support'), loads = live.filter((m) => Q.markDefs[m.kind].group === 'load');
      if (study === 'strength') { if (!sup.length) res.say = 'Nothing is holding this part yet. Click a face, then choose Held here.'; else if (!loads.length && !model.gravity) res.say = 'Nothing is pushing on this part yet. Click a face, then choose Force.'; else if (free(surf, sup, keyIdx)) res.say = 'The part can still move: ' + free(surf, sup, keyIdx) + ' Hold one more face.'; }
      if (study === 'heat') { if (!sup.length) res.say = 'Choose a face that is kept at a temperature or cooled, so the heat has somewhere to go.'; else if (!loads.length && !sup.some((m) => m.T !== sup[0].T)) res.say = 'Everything is at one temperature. Add heat to a face, or a second temperature.'; }
      if (res.say) { res.time = now() - t0; return res; }
      /* the solver grid sits exactly on the part's own box */
      const nc = study === 'heat' ? 1 : 3, bb = surf.bbox, lo = ax.map((a) => bb[a]), d = ax.map((a) => bb[a + 3] - bb[a]);
      const n = gridFor(d, surf.vol, surf.area, lv, study === 'shake' ? Math.min(lv.cells, job.level > 1 ? 400000 : 90000) : 0), h = d.map((v, i) => v / n[i]), h0 = h[0];
      const cells = X.q_grid(n[0], n[1], n[2], lo[0], lo[1], lo[2], h[0], h[1], h[2], nu, nc); lap('cells'); res.cells = cells; res.grid = n; res.h = Math.max(...h);
      await ctx.tick();
      const all = [...sup, ...loads], bc = conditions(all, surf, keyIdx, ax, h0, nc, E, num(mat.k) || 1); lap('marks');
      if (study === 'shake') { const r = await shake(res, surf, mat, h0, ax, ctx, job, sup, lap); r.time = now() - t0; return r; }
      const levels = X.q_build(0, lv.deg, 1300); lap('matrices'); await ctx.tick();
      /* loads */
      const rho = num(mat.rho), G = model.gravity && nc === 3 ? ax.map((a) => (model.gravity[a] * rho * h0) / E) : [0, 0, 0];
      const fm = X.q_load(G[0], G[1], G[2], 0, 0, 0, 0, 0, 0, 1); if (!(fm > 0)) { res.say = 'The loads add up to nothing.'; res.time = now() - t0; return res; }
      X.q_scaleLoad(1 / fm);
      /* from the coarsest grid that is worth it up to the finest; the second finest gives the error estimate */
      const nv = surf.V.length / 3, pts = X.q_surfPtr(0), rank = X.q_surfPtr(4), vn = X.q_surfPtr(5), uS = X.q_alloc(4 * nc * nv) >>> 0, sS = nc === 3 ? X.q_alloc(24 * nv) >>> 0 : 0, u1 = X.q_alloc(4 * nc * nv) >>> 0, s1 = nc === 3 ? X.q_alloc(24 * nv) >>> 0 : 0, tr = nc === 3 ? bc.traction(1 / fm) : 0;
      let top = levels - 1; const want = job.level ? 3 : 2; top = Math.min(top, want); const its = [], key = study + ':' + (job.warmKey || '');
      const w = prev[key], warm = job.warm !== false && w && w.nc === nc && w.ax === ax.join() ;
      for (let l = top; l >= 0; l--) {
        if (l === 0 && warm && job.level === 0) { const m = X.q_mark(), p = putF(w.u); X.q_warm(0, p, w.n[0], w.n[1], w.n[2]); X.q_rewind(m); }
        else if (l < top) X.q_up(l + 1);
        const useWarm = l < top || (l === 0 && warm);
        const tol = (nc === 1 ? 0.01 : 1) * (l ? (l === 1 ? Math.min(1e-3, lv.tol * 3) : 3e-3) : lv.tol); /* heat: kept temperatures make the right side huge next to the flow, so ask for more */ let r = X.q_cgStart(l, useWarm ? 1 : 0), guard = 0; const r0 = r;
        while (r > tol && guard++ < 60) { const before = r; r = X.q_cgRun(l ? 6 : 2, tol); if (r < 0) break; ctx.progress({ phase: 'solve', pct: Math.min(0.95, 0.2 + 0.7 * (l ? 0.2 : Math.log(r0 / r) / Math.log(r0 / tol))) }); await ctx.tick(); if (guard > 25 && r > before * 0.98) break; }
        its.unshift(X.q_cgIts()); X.q_cgEnd(); if (r < 0 || !(r <= Math.max(0.05, tol))) { res.say = 'This setup didn’t settle. Check that every piece of the part is connected and held.'; res.its = its; res.time = now() - t0; return res; }
        if (l === 1 && levels > 1 && lv.tol) { X.q_sample(1, 0, pts, nv, rank, vn, tr, u1, s1); res.coarse = true; }
        lap(l ? 'coarse' : 'solve');
      }
      X.q_sample(0, 0, pts, nv, rank, vn, tr, uS, sS); lap('stress');
      if (job.points && nc === 3) { /* values at any points inside the material, in part axes */
        const np = job.points.length / 3, g = new Float32Array(3 * np); for (let i = 0; i < np; i++) for (let a = 0; a < 3; a++) g[3 * i + a] = job.points[3 * i + ax[a]];
        const p = putF(g), u = X.q_alloc(12 * np) >>> 0, s = X.q_alloc(24 * np) >>> 0; X.q_sample(0, 0, p, np, 0, 0, 0, u, s); const uu = F32(u, 3 * np), ss = F32(s, 6 * np), U = new Float32Array(3 * np), S = new Float32Array(6 * np), sh = [[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [2, 0]], at = (a, b) => (a === b ? a : a + b === 1 ? 3 : a + b === 3 ? 4 : 5);
        for (let i = 0; i < np; i++) { for (let a = 0; a < 3; a++) U[3 * i + ax[a]] = uu[3 * i + a] * h0 * fm; for (let k = 0; k < 6; k++) S[6 * i + at(ax[sh[k][0]], ax[sh[k][1]])] = ss[6 * i + k] * E * fm; }
        res.points = { u: U, sig: S };
      }
      res.its = its; res.levels = levels;
      /* keep the answer for next time */
      if (job.keep !== false) { const M = (n[0] + 1) * (n[1] + 1) * (n[2] + 1), m = X.q_mark(), p = X.q_alloc(4 * nc * M); X.q_dump(0, X.q_ptr(0, 0), p); prev[key] = { nc, n, ax: ax.join(), u: Float32Array.from(F32(p, nc * M)) }; X.q_rewind(m); }
      const A = F32(uS, nc * nv), B = res.coarse ? F32(u1, nc * nv) : null;
      if (nc === 1) heatResult(res, surf, A, B, fm, bc, ax, h0, h, num(mat.k) || 1, sup, all, pts, nv);
      else {
        const U = new Float32Array(3 * nv), su = h0 * fm, ss = E * fm, S = F32(sS, 6 * nv), S1 = B ? F32(s1, 6 * nv) : null; let um = 0, du = 0;
        for (let i = 0; i < nv; i++) { let q = 0, q1 = 0; for (let a = 0; a < 3; a++) { const v = A[3 * i + a] * su; U[3 * i + ax[a]] = v; q += v * v; if (B) q1 += (B[3 * i + a] * su) ** 2; } if (q > um) { um = q; res.uAt = i; } if (q1 > du) du = q1; }
        um = Math.sqrt(um); du = Math.sqrt(du); res.u = U; res.umax = um; res.work = X.q_work(0) * fm * fm * E * h0 ** 3; res.work1 = B ? X.q_work(1) * fm * fm * E * h0 ** 3 : 0;
        const eq = new Float32Array(nv), p1 = new Float32Array(nv), p3 = new Float32Array(nv), diff = new Float32Array(nv), pr = [0, 0, 0];
        for (let i = 0; i < nv; i++) { eq[i] = vm(S, 6 * i) * ss; princ(S, 6 * i, pr); p1[i] = pr[0] * ss; p3[i] = pr[2] * ss; if (S1) diff[i] = Math.abs(vm(S1, 6 * i) * ss - eq[i]); }
        res.eq = eq; res.p1 = p1; res.p3 = p3; if (job.tensor) res.sig = Float32Array.from(S, (v) => v * ss), res.ax = ax;
        strength(res, surf, mat, diff, B ? du : 0, bc, h);
        const rp = X.q_alloc(48) >>> 0; res.react = {}; sup.forEach((m, i) => { X.q_reaction(i, rp); const o = F64(rp, 6), s = fm * E * h0 * h0, F0 = [0, 0, 0]; for (let a = 0; a < 3; a++) F0[ax[a]] = o[a] * s; res.react[m.id] = F0; });
      }
      lap('report'); res.time = now() - t0; return res;
    });
  }
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const num = (v) => (v && v.tab ? v.tab[0][1] : +v || 0);
  const vm = (S, o) => { const a = S[o], b = S[o + 1], c = S[o + 2]; return Math.sqrt(Math.max(0, 0.5 * ((a - b) ** 2 + (b - c) ** 2 + (c - a) ** 2) + 3 * (S[o + 3] ** 2 + S[o + 4] ** 2 + S[o + 5] ** 2))); };
  function princ(S, o, out) { const a = S[o], b = S[o + 1], c = S[o + 2], d = S[o + 3], e = S[o + 4], f = S[o + 5], m = (a + b + c) / 3, p = Math.sqrt(((a - m) ** 2 + (b - m) ** 2 + (c - m) ** 2 + 2 * (d * d + e * e + f * f)) / 6); if (!(p > 0)) { out[0] = out[1] = out[2] = m; return; } const A = (a - m) / p, B = (b - m) / p, C = (c - m) / p, D = d / p, G = e / p, H = f / p, r = Math.max(-1, Math.min(1, (A * (B * C - G * G) - D * (D * C - G * H) + H * (D * G - B * H)) / 2)), t = Math.acos(r) / 3; out[0] = m + 2 * p * Math.cos(t); out[2] = m + 2 * p * Math.cos(t + (2 * PI) / 3); out[1] = 3 * m - out[0] - out[2]; }

  /* can the part still move as a rigid body? returns words or '' */
  function free(surf, sup, keyIdx) {
    const { V, T: Tr, TF } = surf, c = [0, 1, 2].map((i) => (surf.bbox[i] + surf.bbox[i + 3]) / 2), R = Math.max(...[0, 1, 2].map((i) => surf.bbox[i + 3] - surf.bbox[i])) / 2, M = Array.from({ length: 6 }, () => new Float64Array(6)); let A = 0;
    const kind = new Int8Array(surf.faces.length), spot = []; for (const m of sup) for (const k of m.faces) { const i = keyIdx.get(k); if (i !== undefined) { kind[i] |= m.kind === 'slide' ? 1 : 2; spot[i] = m.spot; } }
    for (let t = 0; t < TF.length; t++) { const k = kind[TF[t]]; if (!k) continue; const a = 3 * Tr[3 * t], b = 3 * Tr[3 * t + 1], d = 3 * Tr[3 * t + 2], p = [0, 1, 2].map((i) => (V[a + i] + V[b + i] + V[d + i]) / 3), s = spot[TF[t]]; if (s && len(sub(p, s.c)) > s.r * 1.2) continue; const q = mul(sub(p, c), 1 / R), nn = cross([V[b] - V[a], V[b + 1] - V[a + 1], V[b + 2] - V[a + 2]], [V[d] - V[a], V[d + 1] - V[a + 1], V[d + 2] - V[a + 2]]), ar = len(nn); if (!(ar > 0)) continue; A += ar; const rows = k & 2 ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]] : [mul(nn, 1 / ar)]; for (const e of rows) { const w = [...e, ...cross(q, e)]; for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) M[i][j] += ar * w[i] * w[j]; } }
    if (!(A > 0)) return ''; const { val, vec } = eigSym(M.map((r) => Array.from(r, (v) => v / A))); let b = 0; for (let i = 1; i < 6; i++) if (val[i] < val[b]) b = i; if (val[b] > 1e-6) return '';
    const v = vec.map((r) => r[b]), tr = Math.hypot(v[0], v[1], v[2]), ro = Math.hypot(v[3], v[4], v[5]); const nm = (x) => { const k = [0, 1, 2].sort((p, q) => Math.abs(x[q]) - Math.abs(x[p]))[0]; return Math.abs(x[k]) > 0.9 * Math.hypot(...x) ? 'XYZ'[k] : null; };
    if (tr > ro) { const a = nm(v.slice(0, 3)); return a ? 'it can slide along ' + a + '.' : 'it can slide.'; } const a = nm(v.slice(3)); return a ? 'it can turn about ' + a + '.' : 'it can turn.';
  }
  function eigSym(A) { const n = A.length, V = A.map((_, i) => A.map((__, j) => (i === j ? 1 : 0))); for (let s = 0; s < 40; s++) { let off = 0; for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) off += A[i][j] ** 2; if (off < 1e-24) break; for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) { if (Math.abs(A[p][q]) < 1e-300) continue; const th = (A[q][q] - A[p][p]) / (2 * A[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), z = t * c; for (let k = 0; k < n; k++) { const x = A[k][p], y = A[k][q]; A[k][p] = c * x - z * y; A[k][q] = z * x + c * y; } for (let k = 0; k < n; k++) { const x = A[p][k], y = A[q][k]; A[p][k] = c * x - z * y; A[q][k] = z * x + c * y; } for (let k = 0; k < n; k++) { const x = V[k][p], y = V[k][q]; V[k][p] = c * x - z * y; V[k][q] = z * x + c * y; } } } return { val: A.map((r, i) => r[i]), vec: V }; }

  /* writes the marks as surface conditions. Supports come first, in the order given */
  let HOLD = 40; const KEEP = 100; // how much stiffer than one cell a support is; heat needs less, and a softer one leaves the heat flow readable
  function conditions(list, surf, keyIdx, ax, h0, nc, E, kc) {
    const nb = Math.max(1, list.length), W = X.q_bcSize(), p = X.q_alloc(nb * W * 4) >>> 0; F32(p, nb * W).fill(0);
    const of = surf.faces.map(() => []); list.forEach((m, i) => { for (const k of m.faces) { const f = keyIdx.get(k); if (f !== undefined && !of[f].includes(i)) of[f].push(i); } if (m.spot) { const f = F32(p + 4 * W * i, W); for (let a = 0; a < 3; a++) f[1 + a] = m.spot.c[ax[a]]; f[4] = m.spot.r; } });
    let np = 0; const TF = surf.TF; for (let t = 0; t < TF.length; t++) np += of[TF[t]].length;
    const pr = X.q_alloc(8 * np + 8) >>> 0, a = I32(pr, 2 * np); let c = 0; for (let t = 0; t < TF.length; t++) for (const i of of[TF[t]]) { a[c++] = t; a[c++] = i; }
    const st = X.q_alloc(104 * nb) >>> 0; F64(st, 13 * nb).fill(0); const ns = X.q_samples(p, nb, pr, np, 0.6 * h0, st), S = Float64Array.from(F64(st, 13 * nb));
    const info = list.map((m, i) => {
      const o = 13 * i, A = S[o], cen = [S[o + 1] / A, S[o + 2] / A, S[o + 3] / A], f = F32(p + 4 * W * i, W), k = I32(p + 4 * W * i, W); let t0 = [0, 0, 0], w = [0, 0, 0], pn = 0;
      if (nc === 3) {
        if (m.kind === 'held') { k[0] = 2; f[15] = HOLD; f[16] = f[17] = f[18] = 1; }
        else if (m.kind === 'slide') { k[0] = 4; f[15] = HOLD; }
        else if (A > 0) {
          k[0] = 1;
          if (m.kind === 'force') t0 = ax.map((q) => m.F[q] / A / E);
          if (m.kind === 'pressure') pn = m.P / E;
          if (m.kind === 'twist') { /* shear that grows with the distance from the middle of the face: moment = J w */
            const c2 = (x, y, q) => S[o + q] - A * cen[x] * cen[y], xx = c2(0, 0, 4), yy = c2(1, 1, 5), zz = c2(2, 2, 6), xy = c2(0, 1, 7), yz = c2(1, 2, 8), zx = c2(2, 0, 9);
            w = solve3([yy + zz, -xy, -zx, -xy, xx + zz, -yz, -zx, -yz, xx + yy], ax.map((q) => m.M[q] / E)); }
          for (let q = 0; q < 3; q++) { f[5 + q] = t0[q]; f[8 + q] = w[q]; f[11 + q] = cen[q]; } f[14] = pn;
        }
      } else { const b = (h0 * (m.h || 0)) / kc;
        if (m.kind === 'temp') { k[0] = 2; f[15] = KEEP; f[16] = 1; f[19] = m.T - 295.15; } else if (m.kind === 'air') { k[0] = 2; f[15] = b; f[16] = 1; f[19] = m.T - 295.15; } else if (m.kind === 'heat' && A > 0) { k[0] = 1; f[5] = (m.W / A) * (h0 / kc); } }
      return { A, cen, t0, w, pn, kind: m.kind };
    });
    return {
      info, ns, of,
      /* known surface load per vertex direction, scaled ; vertices on a support are left alone */
      traction(s) {
        const nv = surf.V.length / 3, tp = X.q_alloc(36 * nv) >>> 0, out = F32(tp, 9 * nv).fill(0), rank = U8(X.q_surfPtr(4), nv), VN = F32(X.q_surfPtr(5), 9 * nv), G = F32(X.q_surfPtr(0), 3 * nv), CN = F32(X.q_surfPtr(3), 9 * TF.length), Tr = surf.T;
        for (let t = 0; t < TF.length; t++) { const l = of[TF[t]]; if (!l.length) continue; for (let c = 0; c < 3; c++) { const v = Tr[3 * t + c]; let b = 0; const nx = CN[9 * t + 3 * c], ny = CN[9 * t + 3 * c + 1], nz = CN[9 * t + 3 * c + 2]; for (let q = 1; q < rank[v]; q++) { const o = 9 * v; if (VN[o + 3 * q] * nx + VN[o + 3 * q + 1] * ny + VN[o + 3 * q + 2] * nz > VN[o + 3 * b] * nx + VN[o + 3 * b + 1] * ny + VN[o + 3 * b + 2] * nz) b = q; }
          let T0 = [0, 0, 0], hold = false; for (const i of l) { const f = info[i]; if (f.kind === 'held' || f.kind === 'slide') { hold = true; continue; } const m = list[i]; if (m.spot) { hold = true; continue; } const r = [G[3 * v] - f.cen[0], G[3 * v + 1] - f.cen[1], G[3 * v + 2] - f.cen[2]], x = cross(f.w, r); T0 = [T0[0] + f.t0[0] + x[0] - f.pn * nx, T0[1] + f.t0[1] + x[1] - f.pn * ny, T0[2] + f.t0[2] + x[2] - f.pn * nz]; }
          for (let d = 0; d < 3; d++) out[9 * v + 3 * b + d] = hold ? NaN : T0[d] * s; } }
        /* directions with an unknown load: drop them from the list used for the correction */
        for (let v = 0; v < nv; v++) { let k = 0; for (let q = 0; q < rank[v]; q++) { const o = 9 * v; if (out[o + 3 * q] !== out[o + 3 * q]) continue; if (k !== q) for (let d = 0; d < 3; d++) { out[o + 3 * k + d] = out[o + 3 * q + d]; VN[o + 3 * k + d] = VN[o + 3 * q + d]; } k++; } rank[v] = k; }
        return tp;
      }
    };
  }
  function solve3(A, b) { const d = A[0] * (A[4] * A[8] - A[5] * A[7]) - A[1] * (A[3] * A[8] - A[5] * A[6]) + A[2] * (A[3] * A[7] - A[4] * A[6]); if (!d) return [0, 0, 0]; const c = (i) => { const M = A.slice(); for (let r = 0; r < 3; r++) M[3 * r + i] = b[r]; return (M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6])) / d; }; return [c(0), c(1), c(2)]; }

  /* headline numbers. Stress beside a support edge or in a sharp inside corner has no finite value, so it is reported apart:
     the headline is the largest stress outside those spots, and the note says where the rest is */
  function strength(res, surf, mat, diff, u1, bc, h) {
    const eq = res.eq, nv = eq.length, { T: Tr, TF, V, CN } = surf, hold = new Uint8Array(nv), H = Math.max(...h);
    const isSup = surf.faces.map((_, f) => bc.of[f].some((i) => bc.info[i].kind === 'held' || bc.info[i].kind === 'slide'));
    /* concave sharp edges: neighbours across the edge rise above the face */
    const tri = new Int32Array(nv).fill(-1), nx = new Float32Array(3 * nv), bad = [];
    for (let t = 0; t < TF.length; t++) { const s = isSup[TF[t]]; for (let c = 0; c < 3; c++) { const v = Tr[3 * t + c]; if (s) hold[v] |= 1; else hold[v] |= 2; if (surf.sharp[v] > 1) { const a = 3 * Tr[3 * t], b = 3 * Tr[3 * t + 1], d = 3 * Tr[3 * t + 2]; for (let q = 0; q < 3; q++) nx[3 * v + q] += (V[a + q] + V[b + q] + V[d + q]) / 3 - V[3 * v + q]; if (tri[v] < 0) tri[v] = t; else { const t2 = tri[v]; if (TF[t] !== TF[t2] && CN[9 * t] * CN[9 * t2] + CN[9 * t + 1] * CN[9 * t2 + 1] + CN[9 * t + 2] * CN[9 * t2 + 2] < 0.75) { const g = [(V[a] + V[b] + V[d]) / 3 - V[3 * v], (V[a + 1] + V[b + 1] + V[d + 1]) / 3 - V[3 * v + 1], (V[a + 2] + V[b + 2] + V[d + 2]) / 3 - V[3 * v + 2]]; if (g[0] * CN[9 * t2] + g[1] * CN[9 * t2 + 1] + g[2] * CN[9 * t2 + 2] > 0.15 * len(g)) bad[v] = 1; } } } } }
    const marks = []; for (let v = 0; v < nv; v++) if (hold[v] === 3 || bad[v]) marks.push(v);
    /* spread the exclusion about 1.6 cells through a small hash grid */
    const R = 1.7 * H, near = new Uint8Array(nv); if (marks.length) { const cell = new Map(), k = (x, y, z) => x * 73856093 ^ y * 19349663 ^ z * 83492791; for (const v of marks) { const q = k(Math.floor(V[3 * v] / R), Math.floor(V[3 * v + 1] / R), Math.floor(V[3 * v + 2] / R)); let l = cell.get(q); if (!l) cell.set(q, (l = [])); l.push(v); }
      for (let v = 0; v < nv; v++) { const x = Math.floor(V[3 * v] / R), y = Math.floor(V[3 * v + 1] / R), z = Math.floor(V[3 * v + 2] / R); out: for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) { const l = cell.get(k(x + a, y + b, z + c)); if (l) for (const w of l) if ((V[3 * v] - V[3 * w]) ** 2 + (V[3 * v + 1] - V[3 * w + 1]) ** 2 + (V[3 * v + 2] - V[3 * w + 2]) ** 2 < R * R) { near[v] = 1; break out; } } } }
    let m = -1, a = -1, d = 0, m1 = 0; const sig = res.eq, coarse = (v) => sig[v];
    for (let v = 0; v < nv; v++) { if (a < 0 || eq[v] > eq[a]) a = v; if (!near[v] && !(hold[v] === 1) && (m < 0 || eq[v] > eq[m])) m = v; }
    if (m < 0) m = a; res.smaxAt = m; res.smax = eq[m]; res.peakAt = a; res.peak = eq[a];
    /* scatter of the coarse answer around the hot spot */
    { let s = 0, n = 0; const r2 = (3 * H) ** 2; for (let v = 0; v < nv; v++) { const q = (V[3 * v] - V[3 * m]) ** 2 + (V[3 * v + 1] - V[3 * m + 1]) ** 2 + (V[3 * v + 2] - V[3 * m + 2]) ** 2; if (q < r2 && eq[v] > 0.8 * eq[m] && !near[v]) { s += diff[v]; n++; if (diff[v] > d) d = diff[v]; } } m1 = n ? s / n : 0; }
    const Sy = num(mat.Sy), Su = num(mat.Su), Suc = num(mat.Suc) || num(mat.Syc) || Su; res.brittle = !(Sy > 0) && Su > 0; res.limit = Sy > 0 ? Sy : Su || 0;
    let sf = Infinity; if (Sy > 0) sf = res.smax > 0 ? Sy / res.smax : Infinity; else if (Su > 0) { let w = -1, b = 0; for (let v = 0; v < nv; v++) if (!near[v]) { const q = Math.max(res.p1[v], 0) / Su + Math.max(-res.p3[v], 0) / Suc; if (q > b) { b = q; w = v; } } sf = b > 0 ? 1 / b : Infinity; res.sfAt = w; }
    res.sf = sf;
    /* error bars: difference between this grid and the one twice as coarse. Halving the cells roughly halves the stress error and cuts the movement error to a third */
    if (res.coarse) { res.errS = Math.max(m1, 0.6 * d) / Math.max(res.smax, 1e-30); res.errU = Math.abs(res.umax - u1) / 2 / Math.max(res.umax, 1e-30); res.errMap = diff; }
    res.sharp = res.peak > 1.15 * res.smax ? { at: a, held: hold[a] & 1 || !bad[a], v: res.peak } : null; res.near = near;
  }

  function heatResult(res, surf, A, B, fm, bc, ax, h0, h, k, sup, all, pts, nv) {
    const T0 = 295.15, Tn = new Float32Array(nv); let lo = Infinity, hi = -Infinity, dm = 0; for (let i = 0; i < nv; i++) { const v = (Tn[i] = A[i] * fm + T0); if (v < lo) { lo = v; res.TminAt = i; } if (v > hi) { hi = v; res.TmaxAt = i; } if (B) dm = Math.max(dm, Math.abs(B[i] - A[i]) * fm); }
    res.Tn = Tn; res.Tmin = lo; res.Tmax = hi; if (B) res.errT = dm / 2;
    const q = X.q_alloc(12 * nv) >>> 0; X.q_flux(0, pts, nv, q); const f = F32(q, 3 * nv), fl = new Float32Array(nv), s = (fm * k) / h0; let m = 0; for (let i = 0; i < nv; i++) { fl[i] = Math.hypot(f[3 * i], f[3 * i + 1], f[3 * i + 2]) * s; if (fl[i] > m) m = fl[i]; } res.flux = fl; res.fluxMax = m;
    const rp = X.q_alloc(48) >>> 0; res.react = {}; let out = 0; sup.forEach((c, i) => { /* targets are unscaled in the conditions while the answer is scaled, so finish the sum here */
      const F0 = scaledReaction(i, rp, fm); res.react[c.id] = F0 * k * h0; out += Math.max(0, -F0 * k * h0); }); res.heatOut = out;
  }
  function scaledReaction(i, rp, fm) { X.q_scaleX(fm); X.q_reaction(i, rp); const v = F64(rp, 6)[0]; X.q_scaleX(1 / fm); return v; }

  /* ================================================ vibration ================================================ */
  async function shake(res, surf, mat, h0, ax, ctx, job, sup, lap) {
    const E = num(mat.E), rho = num(mat.rho), want = job.modes || 6, held = sup.length > 0 && !free(surf, sup, new Map(surf.faces.map((f, i) => [f.key, i])));
    /* a loose part has six motions without deformation; a small multiple of the mass keeps the solver happy and is taken off again */
    const L3 = Math.max(...[0, 1, 2].map((i) => surf.bbox[i + 3] - surf.bbox[i])) / h0, t = surf.vol / surf.area / h0, sh = held ? 0 : 25 * (t / (L3 * L3)) ** 2;
    const levels = X.q_build(sh, 2, 1300); lap('matrices'); const m = Math.min(16, want + (held ? 3 : 8)), need = want + (held ? 0 : 6); let top = Math.min(levels - 2, 2); if (top < 0) top = 0;
    let keep = null, r = 1, c1 = null; const its = [];
    for (let l = top; l >= 0; l--) {
      const src = l < top ? X.q_evVec(0) >>> 0 : 0; if (l === 0 && top > 0) c1 = Array.from({ length: need }, (_, k) => X.q_evLam(k) - sh);
      X.q_evStart(l, m); if (src) X.q_evUp(l + 1, src, m); else X.q_evSeed(0, 0);
      const tol = l ? 0.02 : 0.006; let g = 0; for (;;) { r = X.q_evRun(l ? 4 : 1, need, tol); ctx.progress({ phase: 'solve', pct: Math.min(0.95, (top - l + g / 12) / (top + 1)) }); await ctx.tick(); if (!(r > tol) || ++g > (l ? 12 : 25)) break; }
      its.unshift(X.q_evIts());
    }
    lap('solve'); res.its = its; res.held = held;
    const nv = surf.V.length / 3, pts = X.q_surfPtr(0), u = X.q_alloc(12 * nv) >>> 0, w0 = Math.sqrt(E / rho) / h0; res.modes = [];
    for (let k = 0; k < need; k++) { const lam = X.q_evLam(k) - sh, f = (Math.sqrt(Math.max(0, lam)) * w0) / (2 * PI); if (!held && k < 6) { res.rigid = Math.max(res.rigid || 0, f); continue; } X.q_sample(0, X.q_evVec(k), pts, nv, 0, X.q_surfPtr(5), 0, u, 0); const A = F32(u, 3 * nv), U = new Float32Array(3 * nv); let mx = 0; for (let i = 0; i < nv; i++) { let q = 0; for (let a = 0; a < 3; a++) { U[3 * i + ax[a]] = A[3 * i + a]; q += A[3 * i + a] ** 2; } if (q > mx) mx = q; } mx = 1 / Math.sqrt(mx || 1); for (let i = 0; i < U.length; i++) U[i] *= mx; res.modes.push({ f, u: U, err: c1 ? Math.abs(Math.sqrt(Math.max(0, c1[k])) / Math.sqrt(Math.max(lam, 1e-30)) - 1) / 2 : 0 }); }
    lap('report'); void keep; return res;
  }

  /* ================================================ to Analyze and back ================================================ */
  /* the true surface behind a face of a primitive, in part axes ; null when it isn't a plane or a cylinder */
  function trueFace(pr, face) {
    const { R, t } = pr, w = (l) => add(t, TR.mv(R, l)), v = (l) => TR.mv(R, l), s = pr.op === 1 ? -1 : 1, plane = (n, l) => ({ type: 'plane', n: unit(mul(v(n), s)), o: w(l) });
    if (face >= 0x4000 || pr.round) return null;
    if (pr.type === T.box) { const a = face >> 1, g = face & 1 ? 1 : -1, n = [0, 0, 0]; n[a] = g; return plane(n, mul(n, pr.q[a])); }
    if (pr.type === T.cone) { if (face < 2) return plane([0, 0, face ? 1 : -1], [0, 0, face ? pr.q[2] : -pr.q[2]]); if (face === 2 && nearly(pr.q[0], pr.q[1])) return { type: 'cylinder', o: t, d: v([0, 0, 1]), r: pr.q[0] }; if (face === 3) return { type: 'cylinder', o: t, d: v([0, 0, 1]), r: pr.q[3] }; return null; }
    if (pr.type === T.poly) { if (face < 2) return plane([0, 0, face ? 1 : -1], [0, 0, face ? pr.q[0] : -pr.q[0]]); const n = pr.poly.length, a = pr.poly[(face - 2) % n], b = pr.poly[(face - 1) % n]; let ar = 0; for (let i = 0; i < n; i++) { const x = pr.poly[i], y = pr.poly[(i + 1) % n]; ar += x[0] * y[1] - x[1] * y[0]; } const g = ar > 0 ? 1 : -1; return plane([g * (b[1] - a[1]), -g * (b[0] - a[0]), 0], [a[0], a[1], 0]); }
    return null;
  }
  const onto = (g, p) => { if (g.type === 'plane') return sub(p, mul(g.n, dot(sub(p, g.o), g.n))); const e = sub(p, g.o), h = dot(e, g.d), q = sub(e, mul(g.d, h)), l = len(q) || 1; return add(g.o, add(mul(g.d, h), mul(q, g.r / l))); };
  /* puts a skin vertex exactly on every true surface it belongs to */
  function snap(p, gs) {
    if (gs.length === 2) { const c = gs.find((g) => g.type === 'cylinder'), f = gs.find((g) => g.type === 'plane'); if (c && f && Math.abs(dot(c.d, f.n)) < 1e-6 && Math.abs(Math.abs(dot(sub(c.o, f.o), f.n)) - c.r) < 1e-5 * c.r) { const o = onto(f, c.o); return add(o, mul(c.d, dot(sub(p, o), c.d))); } }
    let q = p; for (let i = 0; i < 60; i++) { const b = q; for (const g of gs) q = onto(g, q); if (len(sub(q, b)) < 1e-12) break; } return q;
  }
  Q.exactShape = function (model) { /* a model that is one of the built-in shapes, or a flat outline with round holes through it */
    const fs = model.features.filter((f) => !f.off); if (!fs.length || fs.some((f) => f.round || f.blend || ['shell', 'solid', 'layout', 'slot', 'wedge', 'rib'].includes(f.type))) return null;
    const f = fs[0], R = TR.rot(...f.rot), p = f.p, at = (l) => add(f.at, TR.mv(R, l)), shape = (shape, p2, l, faces) => ({ src: { type: 'shape', shape, p: p2 }, place: { t: at(l), r: f.rot.slice() }, faces: Object.fromEntries(faces.map((q, i) => [f.id + ':0:0:' + i, q])) });
    if (f.op !== 'add') return null;
    if (fs.length === 1) {
      if (f.type === 'block') return shape('box', { x: p.x, y: p.y, z: p.z }, [-p.x / 2, -p.y / 2, 0], [0, 1, 2, 3, 4, 5]); if (f.type === 'cyl') return shape('cyl', { r: p.r, h: p.h }, [0, 0, 0], [0, 1, 2]); if (f.type === 'tube') return shape('tube', { ro: p.r, ri: p.ri, h: p.h }, [0, 0, 0], [0, 1, 2, 3]);
      if (f.type === 'cone' && p.r1 > 0 && p.r2 > 0) return shape('cone', { r1: p.r1, r2: p.r2, h: p.h }, [0, 0, 0], [0, 2, 1]); if (f.type === 'sphere') return shape('sphere', { r: p.r, ri: p.ri || 0 }, [0, 0, 0], [0, 1]);
      if (f.type === 'extrude') return shape('extrude', { pts: copy(p.pts), holes: null, h: p.h }, [0, 0, 0], [0, 1, ...p.pts.map((_, i) => i + 2)]); return null;
    }
    if (f.type !== 'block' && f.type !== 'extrude') return null;
    const cm = Q.compile(model, {}), pts = f.type === 'block' ? [[-p.x / 2, -p.y / 2], [p.x / 2, -p.y / 2], [p.x / 2, p.y / 2], [-p.x / 2, p.y / 2]] : copy(p.pts), h = f.type === 'block' ? p.z : p.h, holes = [], z = TR.mv(R, [0, 0, 1]), Ri = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
    const out = shape('extrude', { pts, holes, h }, [0, 0, 0], f.type === 'block' ? [5, 3, 2, 4, 0, 1] : [0, 1, ...pts.map((_, i) => i + 2)]);
    for (const pr of cm.prims.slice(1)) {
      if (pr.op !== 1 || pr.type !== T.cone || !nearly(pr.q[0], pr.q[1]) || pr.q[3]) return null; const d = TR.mv(pr.R, [0, 0, 1]); if (Math.abs(dot(d, z)) < 1 - 1e-9) return null;
      const c = TR.mv(Ri, sub(pr.t, f.at)), r = pr.q[0]; if (c[2] - pr.q[2] > 1e-9 || c[2] + pr.q[2] < h - 1e-9) return null;
      for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length], e = [b[0] - a[0], b[1] - a[1]], k = Math.max(0, Math.min(1, ((c[0] - a[0]) * e[0] + (c[1] - a[1]) * e[1]) / (e[0] ** 2 + e[1] ** 2))); if (Math.hypot(c[0] - a[0] - k * e[0], c[1] - a[1] - k * e[1]) < r * 1.02) return null; }
      let inside = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) if (pts[i][1] > c[1] !== pts[j][1] > c[1] && c[0] < ((pts[j][0] - pts[i][0]) * (c[1] - pts[i][1])) / (pts[j][1] - pts[i][1]) + pts[i][0]) inside = !inside; if (!inside) return null;
      if (holes.some((q) => Math.hypot(q[0] - c[0], q[1] - c[1]) < q[2] + r)) return null; out.faces[pr.fid + ':' + pr.inst + ':' + pr.sub + ':2'] = 2 + pts.length + holes.length; holes.push([c[0], c[1], r]);
    }
    return out;
  };
  /* -> { src, place, asset:{key,data}|null, faces:{faceKey: number in the part} } */
  Q.toPart = async function (model, o, ctx) {
    const ex = Q.exactShape(model); if (ex) return ex; o = o || {}; const assets = Object.assign({}, ctx && ctx.assets, o.assets);
    const cm = Q.compile(model, assets), s = await Q.surface(model, { tris: o.tris || 14000, assets }); if (!s) TR.fail('There is no shape to send.'); if (!TR.geom || !TR.geom.assemble) TR.fail('The geometry tools aren’t loaded, so this shape can’t be sent.');
    const nt = s.TF.length, nv = s.V.length / 3, Tr = s.T, V = Float64Array.from(s.V), TF = Int32Array.from(s.TF), geo = s.faces.map((f) => { const [fid, inst, sb, fc] = f.key.split(':'), pr = cm.prims.find((q) => q.fid === fid && q.inst === +inst && q.sub === +sb); if (!pr || fc === 'f') return null; return trueFace(pr, pr.remap ? pr.remap.indexOf(+fc) : +fc); });
    /* neighbours lying in one plane become one face */
    const en = new Map(), par = s.faces.map((_, i) => i), root = (i) => { while (par[i] !== i) i = par[i]; return i; }, D = Math.max(...[0, 1, 2].map((i) => s.bbox[i + 3] - s.bbox[i]));
    for (let t = 0; t < nt; t++) for (let c = 0; c < 3; c++) { const a = Tr[3 * t + c], b = Tr[3 * t + ((c + 1) % 3)], k = a < b ? a * nv + b : b * nv + a, u = en.get(k); if (u === undefined) { en.set(k, t); continue; } const p = TF[u], q = TF[t], g = geo[p], h = geo[q]; if (p === q || !g || !h || g.type !== h.type || root(p) === root(q)) continue; if (g.type === 'plane' ? dot(g.n, h.n) > 1 - 1e-9 && Math.abs(dot(sub(g.o, h.o), g.n)) < 1e-7 * D : nearly(g.r, h.r) && Math.abs(dot(g.d, h.d)) > 1 - 1e-9 && len(cross(sub(g.o, h.o), g.d)) < 1e-7 * D) par[root(q)] = root(p); }
    for (let t = 0; t < nt; t++) TF[t] = root(TF[t]);
    /* fillets: one face per connected strip */
    const seen = new Uint8Array(nt), nb = new Map(); for (let t = 0; t < nt; t++) for (let c = 0; c < 3; c++) { const a = Tr[3 * t + c], b = Tr[3 * t + ((c + 1) % 3)], k = a < b ? a * nv + b : b * nv + a, l = nb.get(k); if (l) l.push(t); else nb.set(k, [t]); }
    let nf = geo.length; const extra = new Map(); for (let t = 0; t < nt; t++) { if (seen[t] || s.faces[TF[t]].face !== 'f') continue; const f0 = TF[t], id = extra.has(f0) ? nf++ : f0, st = [t]; if (!extra.has(f0)) extra.set(f0, []); extra.get(f0).push(id); seen[t] = 1; const got = []; while (st.length) { const q = st.pop(); got.push(q); for (let c = 0; c < 3; c++) { const a = Tr[3 * q + c], b = Tr[3 * q + ((c + 1) % 3)]; for (const w of nb.get(a < b ? a * nv + b : b * nv + a)) if (!seen[w] && TF[w] === f0 && s.faces[s.TF[w]].face === 'f') { seen[w] = 1; st.push(w); } } } for (const q of got) TF[q] = id; const g = stripFit(got, s, V, Tr); geo[id] = g; }
    const of = Array.from({ length: nv }, () => []); for (let t = 0; t < nt; t++) for (let c = 0; c < 3; c++) { const l = of[Tr[3 * t + c]]; if (!l.includes(TF[t])) l.push(TF[t]); }
    const lim = 0.5 * s.area ** 0.5 / nt ** 0.5 * 2; for (let v = 0; v < nv; v++) { const gs = of[v].map((f) => geo[f]).filter(Boolean); if (!gs.length) continue; const p = [V[3 * v], V[3 * v + 1], V[3 * v + 2]], q = snap(p, gs); if (len(sub(p, q)) < lim) for (let d = 0; d < 3; d++) V[3 * v + d] = q[d]; }
    /* close the numbering up */
    const ren = new Map(); for (let t = 0; t < nt; t++) { if (!ren.has(TF[t])) ren.set(TF[t], ren.size); TF[t] = ren.get(TF[t]); }
    const g = TR.geom.assemble(V, Tr, TF, { name: 'Quick shape' }), faces = {}; s.faces.forEach((f, i) => { const r = root(i); faces[f.key] = ren.get(r); if (extra.has(r) && extra.get(r).length > 1) faces[f.key] = extra.get(r).map((q) => ren.get(q)); });
    return { src: { type: 'file', asset: null, body: 0 }, place: { t: [0, 0, 0], r: [0, 0, 0] }, asset: { name: o.name || 'Quick shape', bodies: [g] }, faces, check: TR.geom.check(g) };
  };
  /* a straight fillet strip: axis from the shading normals, then centre and radius */
  function stripFit(tris, s, V, Tr) {
    const N = []; for (const t of tris) for (let c = 0; c < 3; c++) N.push([s.CN[9 * t + 3 * c], s.CN[9 * t + 3 * c + 1], s.CN[9 * t + 3 * c + 2]]);
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; for (const n of N) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[i][j] += n[i] * n[j]; const { val, vec } = eigSym(M); let b = 0; for (let i = 1; i < 3; i++) if (val[i] < val[b]) b = i; if (val[b] > 1e-6 * N.length) return null;
    const d = vec.map((r) => r[b]), x = TR.v3.perp(d), y = cross(d, x); let sx = 0, sy = 0, n = 0; const A = [0, 0, 0, 0, 0, 0, 0, 0, 0], B = [0, 0, 0], P = []; for (const t of tris) for (let c = 0; c < 3; c++) { const v = Tr[3 * t + c], p = [V[3 * v], V[3 * v + 1], V[3 * v + 2]]; P.push([dot(p, x), dot(p, y)]); sx += dot(p, x); sy += dot(p, y); n++; } sx /= n; sy /= n;
    for (const q of P) { const u = [q[0] - sx, q[1] - sy, 1], w = u[0] ** 2 + u[1] ** 2; for (let i = 0; i < 3; i++) { B[i] += u[i] * w; for (let j = 0; j < 3; j++) A[3 * i + j] += u[i] * u[j]; } } const k = solve3(A, B), cx = k[0] / 2, cy = k[1] / 2, r = Math.sqrt(k[2] + cx * cx + cy * cy); if (!(r > 0)) return null;
    let e = 0; for (const q of P) e = Math.max(e, Math.abs(Math.hypot(q[0] - sx - cx, q[1] - sy - cy) - r)); if (e > 0.02 * r) return null; const o = add(add(mul(x, sx + cx), mul(y, sy + cy)), [0, 0, 0]); return { type: 'cylinder', o, d, r };
  }
  /* start a Quick model from a part of the project. gpart = the built geometry in world position (used when the shape isn't one Quick can edit) */
  Q.fromPart = function (part, matId) {
    const m = Q.newModel(), s = part.src, p = s.p || {}, R = TR.rot(...part.place.r), w = (l) => add(part.place.t, TR.mv(R, l)), rot = part.place.r.slice(), F1 = (type, l, sizes) => m.features.push(Q.newFeature(type, { name: part.name || Q.defs[type].label, at: w(l), rot, p: sizes })); m.mat = matId || part.mat;
    if (s.type === 'shape') switch (s.shape) {
      case 'box': F1('block', [p.x / 2, p.y / 2, 0], { x: p.x, y: p.y, z: p.z }); return m;
      case 'cyl': F1('cyl', [0, 0, 0], { r: p.r, h: p.h }); return m;
      case 'tube': case 'disk': F1('tube', [0, 0, 0], { r: p.ro, ri: p.ri, h: p.h || p.t }); return m;
      case 'cone': F1('cone', [0, 0, 0], { r1: p.r1, r2: p.r2, h: p.h }); return m;
      case 'sphere': F1('sphere', [0, 0, 0], { r: p.r, ri: p.ri || 0 }); return m;
      case 'plateHole': F1('block', [p.x / 2, p.y / 2, 0], { x: p.x, y: p.y, z: p.z }); m.features.push(Q.newFeature('hole', { at: w([p.x / 2, p.y / 2, p.z]), rot, p: { r: p.r } })); return m;
      case 'extrude': F1('extrude', [0, 0, 0], { pts: copy(p.pts), h: p.h }); for (const q of p.holes || []) m.features.push(Q.newFeature('hole', { at: w([q[0], q[1], p.h]), rot, p: { r: q[2] } })); return m;
      case 'bracket': { const y = p.w / 2; F1('block', [p.a / 2, y, 0], { x: p.a, y: p.w, z: p.t }); m.features.push(Q.newFeature('block', { at: w([p.t / 2, y, 0]), rot, p: { x: p.t, y: p.w, z: p.b }, blend: p.rf })); if (!p.nh) return m; m.features.length = 0; break; }
    }
    m.features.push(Q.newFeature('solid', { name: part.name || 'Imported part', p: { asset: 'part:' + part.id, scale: 1 } })); return m;
  };

  Q._test = { hold(v) { HOLD = v; }, F32, F64, I32, U8, get X() { return X; }, putF, gridFor, axesFor, guarded, meshTree };

  /* ================================================ worker commands ================================================ */
  const bufs = (o) => { const s = new Set(); const walk = (v) => { if (!v || typeof v !== 'object') return; if (ArrayBuffer.isView(v)) s.add(v.buffer); else for (const k in v) walk(v[k]); }; walk(o); return [...s]; };
  Q.buffers = bufs;
  const jobs = (TR.jobs = TR.jobs || {});
  const wrap = (fn) => async (args, ctx) => { const out = await fn(args, ctx); return { out, transfer: bufs(out) }; };
  jobs['quick.solve'] = wrap((a, ctx) => Q.solve(a.job, ctx));
  jobs['quick.pack'] = async (a, ctx) => ({ out: await Q.toPart(a.model, a.o, ctx) });
  jobs['quick.surface'] = wrap((a, ctx) => Q.surface(a.model, a.o, ctx));

  /* a worker of its own, so live answers never wait for a long run in Analyze. The page starts it with a few importScripts and this call.
     in: {id, cmd, args} | {cancel:id} | {asset:key, data} ; out: {id, prog} then {id, out} or {id, err:{text, hint, cancelled}} */
  Q.serve = function (self) {
    const assets = {}, stop = new Set(), ch = new MessageChannel(); let wake = []; ch.port1.onmessage = () => { const w = wake; wake = []; for (const f of w) f(); };
    const breathe = () => new Promise((r) => { wake.push(r); ch.port2.postMessage(0); });
    self.onmessage = async (e) => {
      const m = e.data; if (m.cancel) { stop.add(m.cancel); return; } if (m.asset) { assets[m.asset] = m.data; return; }
      const check = () => { if (stop.has(m.id)) { const er = Error('Stopped.'); er.cancelled = true; throw er; } };
      try { check(); const r = await jobs[m.cmd](m.args, { assets, progress(p) { self.postMessage({ id: m.id, prog: p }); }, async tick() { await breathe(); check(); } }); self.postMessage({ id: m.id, out: r.out }, r.transfer || []); }
      catch (er) { if (!er.plain && !er.cancelled) console.error(er); self.postMessage({ id: m.id, err: { text: er.plain ? er.message : 'The quick solver hit a problem with this shape.', hint: er.hint, cancelled: !!er.cancelled } }); }
      stop.delete(m.id);
    };
    self.postMessage({ up: true });
  };
})();
