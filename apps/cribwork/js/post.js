/* Cribwork results: everything between a solver's Result and what a person sees or exports.

   Every call takes (doc, geom, mesh, result, ...) in that order; geom may be null unless a scope is used.
   `o.res` is the result object from the document (scope, set, avg, cs, theory ... are read from it), and any of those can
   be given directly in `o` instead.

   field(doc, geom, mesh, result, name | res, o)
     o.set    'last' | 'first' | index | 'max' (largest over all sets; smallest for safety factor and life) | 'min' | a set's label
     o.avg    'avg' | 'raw' | 'elem'            o.cs  id of a coordinate system      o.scope  a scope value
     o.layer  shells: 'top' | 'mid' | 'bot'; default keeps top in v and bottom in bot, and extremes look at both
     o.phase  harmonic: radians; default is the amplitude (largest value over a cycle)
     o.sigma  random vibration: 1 | 2 | 3
     -> { name, label, q, kind:'node'|'elemnode'|'elem', v, bot?, vec?, min, max, minAt, maxAt, low, notes:[text], set, setLabel, setAt? }
        v is NaN where there is nothing to show (outside the scope, or a material without the strength asked for).
   skin(mesh, {doc, geom, thick, beams}) -> render mesh for viewer.setMesh. Models with only solids use the mesh nodes as they are
     (skin.map is null). Shells and beams get their own render nodes, so pass results through
       skinValues(skin, field) -> {kind, v}          and          skinDisp(skin, u, rot) -> Float32Array
   slice(mesh, {o, n}, field | nodal values | null, disp) and iso(mesh, field | nodal values, level, {disp, color, closed})
     -> { pos:Float32Array(9 per triangle), val:Float32Array(3 per triangle), edge:Float32Array(6 per segment), part, elem, seg:{pos,val} (shells) }
   fields(doc, geom, mesh, result, [names], o)   several at once; over many sets this reads each set's stress only once
   vectors(..., name | res, {n})                 arrows {p, d:[one or three lists], s, node}, spread evenly over the surface
   probe(..., {p, field})                        {v, q, at, u, node, part, inside, dist}; v is NaN off the model
   stressAt(..., node, {set, side, cs})          averaged tensor at a node
   path(..., {a, b, n, field, linear})           {s, p, v, q, lin}; lin splits stress through a wall into membrane, bending and peak
   history(..., {scope | p, field, stat})        {x, y, q, labels}
   freqResponse(..., {scope, field, comp, stat}) {f, amp, phase, re, im, peak}, or {f, psd, rms} for random vibration
   reaction(..., {load, set})  reactions(..., {set})  applied(..., t)      forces at supports, and whether they meet the loads
   energyError(...)  mass(doc, geom, mesh)  summary(doc, geom, mesh, result)  convergence(rows, {tol})
   exportCSV(doc, geom, mesh, result, name | res, {si})  exportVTK(..., {fields, format:'vtu'|'vtk'})  toSTL(surface)
   Details are in the comment above each. Arrays in a field are always the caller's own, so they may be transferred between threads. */
(function () {
  'use strict';
  const TR = globalThis.TR, post = (TR.post = TR.post || {});
  const SF_CAP = (post.SF_CAP = 15); // a safety factor above this is shown as this
  const COMP = { xx: 0, yy: 1, zz: 2, xy: 3, yz: 4, xz: 5, x: 0, y: 1, z: 2 };
  const sq = (x) => x * x;

  /* ================= tensors: xx yy zz xy yz xz ================= */
  /* principal values, largest first. Trigonometric form; when two roots nearly meet the arccosine loses digits, so the
     well-separated root is taken out with its own direction and the other two come from the 2x2 left over. */
  const N3 = new Float64Array(9);
  function prin(a, b, c, d, e, f, out) {
    const m = (a + b + c) / 3, x = a - m, y = b - m, z = c - m, off = d * d + e * e + f * f, q2 = (x * x + y * y + z * z) / 6 + off / 3;
    if (!(q2 > 1e-29 * m * m)) { out[0] = out[1] = out[2] = q2 >= 0 ? m : NaN; return out; }
    const q = Math.sqrt(q2), r = (x * y * z + 2 * d * e * f - x * e * e - y * f * f - z * d * d) / (2 * q * q2);
    if (r < 0.99999 && r > -0.99999) {
      const p = Math.acos(r) / 3, l1 = m + 2 * q * Math.cos(p), l3 = m + 2 * q * Math.cos(p + 2.0943951023931953);
      out[0] = l1; out[2] = l3; out[1] = 3 * m - l1 - l3;
      return out;
    }
    split(x, y, z, d, e, f, q, r, N3);
    out[0] = m + N3[0]; out[1] = m + N3[1]; out[2] = m + N3[2];
    return out;
  }
  /* roots of a trace-free tensor by taking out the isolated one. V (optional, 9) gets the directions, one after the other */
  const T3 = new Float64Array(3);
  function lone(x, y, z, d, e, f, l, v) { // direction of eigenvalue l: the longest cross product of two rows of A - l I
    const a = x - l, b = y - l, c = z - l;
    const ux = d * e - f * b, uy = f * d - a * e, uz = a * b - d * d; // row0 x row1 (rows: a d f | d b e | f e c)
    const vx = d * c - f * e, vy = f * f - a * c, vz = a * e - d * f; // row0 x row2
    const wx = b * c - e * e, wy = e * f - d * c, wz = d * e - b * f; // row1 x row2
    const u = ux * ux + uy * uy + uz * uz, s = vx * vx + vy * vy + vz * vz, w = wx * wx + wy * wy + wz * wz;
    if (u >= s && u >= w) { const k = 1 / Math.sqrt(u); v[0] = ux * k; v[1] = uy * k; v[2] = uz * k; }
    else if (s >= w) { const k = 1 / Math.sqrt(s); v[0] = vx * k; v[1] = vy * k; v[2] = vz * k; }
    else { const k = 1 / Math.sqrt(w); v[0] = wx * k; v[1] = wy * k; v[2] = wz * k; }
  }
  function split(x, y, z, d, e, f, q, r, out, V) {
    const top = r >= 0, l = (top ? 2 : -2) * q * Math.cos(Math.acos(Math.min(1, Math.abs(r))) / 3);
    lone(x, y, z, d, e, f, l, T3);
    const n0 = T3[0], n1 = T3[1], n2 = T3[2];
    let u0, u1, u2;
    if (Math.abs(n0) < 0.8) { const k = 1 / Math.sqrt(n1 * n1 + n2 * n2); u0 = 0; u1 = n2 * k; u2 = -n1 * k; }
    else { const k = 1 / Math.sqrt(n0 * n0 + n2 * n2); u0 = -n2 * k; u1 = 0; u2 = n0 * k; }
    const w0 = n1 * u2 - n2 * u1, w1 = n2 * u0 - n0 * u2, w2 = n0 * u1 - n1 * u0;
    const au0 = x * u0 + d * u1 + f * u2, au1 = d * u0 + y * u1 + e * u2, au2 = f * u0 + e * u1 + z * u2;
    const uu = u0 * au0 + u1 * au1 + u2 * au2, uw = w0 * au0 + w1 * au1 + w2 * au2;
    const ww = w0 * (x * w0 + d * w1 + f * w2) + w1 * (d * w0 + y * w1 + e * w2) + w2 * (f * w0 + e * w1 + z * w2);
    const h = (uu - ww) / 2, g = Math.sqrt(h * h + uw * uw), mid = (uu + ww) / 2;
    const lA = n0 * (x * n0 + d * n1 + f * n2) + n1 * (d * n0 + y * n1 + e * n2) + n2 * (f * n0 + e * n1 + z * n2);
    if (top) { out[0] = lA; out[1] = mid + g; out[2] = mid - g; } else { out[0] = mid + g; out[1] = mid - g; out[2] = lA; }
    if (V) {
      const t = 0.5 * Math.atan2(uw, h), c = Math.cos(t), s = Math.sin(t);
      const a0 = c * u0 + s * w0, a1 = c * u1 + s * w1, a2 = c * u2 + s * w2, b0 = c * w0 - s * u0, b1 = c * w1 - s * u1, b2 = c * w2 - s * u2;
      const i = top ? 0 : 6, j = top ? 3 : 0;
      V[i] = n0; V[i + 1] = n1; V[i + 2] = n2; V[j] = a0; V[j + 1] = a1; V[j + 2] = a2; V[j + 3] = b0; V[j + 4] = b1; V[j + 5] = b2;
    }
  }
  /* principal values and directions (V: three unit vectors one after the other) */
  function prinDirs(a, b, c, d, e, f, out, V) {
    const m = (a + b + c) / 3, x = a - m, y = b - m, z = c - m, q2 = (x * x + y * y + z * z) / 6 + (d * d + e * e + f * f) / 3;
    if (!(q2 > 1e-29 * m * m)) { out[0] = out[1] = out[2] = q2 >= 0 ? m : NaN; V.fill(0); V[0] = V[4] = V[8] = 1; return out; }
    const q = Math.sqrt(q2), r = (x * y * z + 2 * d * e * f - x * e * e - y * f * f - z * d * d) / (2 * q * q2);
    split(x, y, z, d, e, f, q, r, out, V);
    out[0] += m; out[1] += m; out[2] += m;
    return out;
  }
  const vm = (a, b, c, d, e, f) => Math.sqrt(0.5 * ((a - b) * (a - b) + (b - c) * (b - c) + (c - a) * (c - a)) + 3 * (d * d + e * e + f * f));
  const vmDot = (s, i, t, j) => s[i] * t[j] + s[i + 1] * t[j + 1] + s[i + 2] * t[j + 2] - 0.5 * (s[i] * (t[j + 1] + t[j + 2]) + s[i + 1] * (t[j] + t[j + 2]) + s[i + 2] * (t[j] + t[j + 1])) + 3 * (s[i + 3] * t[j + 3] + s[i + 4] * t[j + 4] + s[i + 5] * t[j + 5]);
  post.prin = (s) => Array.from(prin(s[0], s[1], s[2], s[3], s[4], s[5], [0, 0, 0]));
  post.prinDirs = (s) => { const v = [0, 0, 0], V = new Float64Array(9); prinDirs(s[0], s[1], s[2], s[3], s[4], s[5], v, V); return { v, d: [0, 3, 6].map((k) => Array.from(V.subarray(k, k + 3))) }; };
  post.vm = (s) => vm(s[0], s[1], s[2], s[3], s[4], s[5]);
  post.intensity = (s) => { const p = post.prin(s); return p[0] - p[2]; };

  /* one scalar from each of n tensors. key: component, 1 2 3 vm int shear p; strain: shears are engineering, nu(i) for the equivalent */
  function scalars(t, n, key, strain, nu, out) {
    out = out || new Float32Array(n);
    const g = strain ? 0.5 : 1, P = [0, 0, 0];
    if (key in COMP) { const c = COMP[key]; for (let i = 0, k = c; i < n; i++, k += 6) out[i] = t[k]; return out; }
    if (key === 'vm') {
      for (let i = 0, k = 0; i < n; i++, k += 6) {
        const a = t[k], b = t[k + 1], c = t[k + 2], d = t[k + 3], e = t[k + 4], f = t[k + 5], x = a - b, y = b - c, z = c - a;
        out[i] = Math.sqrt(0.5 * (x * x + y * y + z * z) + 3 * g * g * (d * d + e * e + f * f));
      }
      if (strain) for (let i = 0; i < n; i++) out[i] /= 1 + nu(i);
      return out;
    }
    if (key === 'p') { for (let i = 0, k = 0; i < n; i++, k += 6) out[i] = (t[k] + t[k + 1] + t[k + 2]) / 3; return out; }
    const which = { 1: 0, 2: 1, 3: 2 }[key], half = key === 'shear' && !strain ? 0.5 : 1;
    if (which === undefined && key !== 'int' && key !== 'shear' && key !== 'abs') TR.fail('“' + key + '” isn’t a stress or strain this can show.');
    for (let i = 0, k = 0; i < n; i++, k += 6) {
      prin(t[k], t[k + 1], t[k + 2], g * t[k + 3], g * t[k + 4], g * t[k + 5], P);
      out[i] = which !== undefined ? P[which] : key === 'abs' ? (P[0] >= -P[2] ? P[0] : P[2]) : half * (P[0] - P[2]);
    }
    return out;
  }
  post.scalars = scalars;
  /* harmonic: largest value over one cycle of re*cos - im*sin */
  function scalarsAmp(re, im, n, key, strain, nu) {
    const out = new Float32Array(n);
    if (key in COMP) { const c = COMP[key]; for (let i = 0, k = c; i < n; i++, k += 6) out[i] = Math.hypot(re[k], im[k]); return out; }
    if (key === 'vm') { // the square is a quadratic form, so its peak over the cycle has a closed form
      const a = new Float64Array(6), b = new Float64Array(6);
      for (let i = 0; i < n; i++) {
        for (let q = 0; q < 6; q++) { const g = strain && q > 2 ? 0.5 : 1; a[q] = g * re[6 * i + q]; b[q] = g * im[6 * i + q]; }
        const A = vmDot(a, 0, a, 0), B = vmDot(b, 0, b, 0), C = vmDot(a, 0, b, 0);
        out[i] = Math.sqrt((A + B) / 2 + Math.sqrt(sq((A - B) / 2) + C * C)) / (strain ? 1 + nu(i) : 1);
      }
      return out;
    }
    const t = new Float64Array(6), one = new Float32Array(1), steps = 36;
    const at = (i, w) => { const c = Math.cos(w), s = Math.sin(w); for (let q = 0; q < 6; q++) t[q] = c * re[6 * i + q] - s * im[6 * i + q]; return scalars(t, 1, key, strain, nu, one)[0]; };
    for (let i = 0; i < n; i++) { // sweep the cycle, then one parabola through the best three
      let best = -Infinity, w = 0; const h = (2 * Math.PI) / steps;
      for (let s = 0; s < steps; s++) { const v = at(i, s * h); if (v > best) { best = v; w = s * h; } }
      const l = at(i, w - h), r = at(i, w + h), den = l - 2 * best + r;
      if (den < 0) best = Math.max(best, at(i, w + (0.5 * h * (l - r)) / den));
      out[i] = best;
    }
    return out;
  }
  const mixPhase = (re, im, w) => { const c = Math.cos(w), s = Math.sin(w), o = new Float32Array(re.length); for (let i = 0; i < o.length; i++) o[i] = c * re[i] - s * im[i]; return o; };

  /* rows of L are the local axes at p */
  function axesAt(cs, p, L) {
    const R = cs.R;
    if (cs.type !== 'cyl') { L[0] = R[0]; L[1] = R[3]; L[2] = R[6]; L[3] = R[1]; L[4] = R[4]; L[5] = R[7]; L[6] = R[2]; L[7] = R[5]; L[8] = R[8]; return L; }
    const dx = p[0] - cs.o[0], dy = p[1] - cs.o[1], dz = p[2] - cs.o[2], zx = R[2], zy = R[5], zz = R[8], h = dx * zx + dy * zy + dz * zz;
    let rx = dx - h * zx, ry = dy - h * zy, rz = dz - h * zz; const r = Math.hypot(rx, ry, rz);
    if (r > 1e-12) { rx /= r; ry /= r; rz /= r; } else { rx = R[0]; ry = R[3]; rz = R[6]; }
    L[0] = rx; L[1] = ry; L[2] = rz; L[3] = zy * rz - zz * ry; L[4] = zz * rx - zx * rz; L[5] = zx * ry - zy * rx; L[6] = zx; L[7] = zy; L[8] = zz;
    return L;
  }
  function turn(L, s, i, o, j, g) { // L s L^T for one tensor; g: 0.5 turns engineering shear to tensor shear and back
    const a = s[i], b = s[i + 1], c = s[i + 2], d = g * s[i + 3], e = g * s[i + 4], f = g * s[i + 5];
    const X = (p, q) => { const x = L[3 * p], y = L[3 * p + 1], z = L[3 * p + 2], u = L[3 * q], v = L[3 * q + 1], w = L[3 * q + 2]; return u * (a * x + d * y + f * z) + v * (d * x + b * y + e * z) + w * (f * x + e * y + c * z); };
    const xx = X(0, 0), yy = X(1, 1), zz = X(2, 2), xy = X(0, 1), yz = X(1, 2), xz = X(0, 2);
    o[j] = xx; o[j + 1] = yy; o[j + 2] = zz; o[j + 3] = xy / g; o[j + 4] = yz / g; o[j + 5] = xz / g;
  }
  function turnAll(cs, t, n, pos, strain) { const o = new Float32Array(6 * n), L = new Float64Array(9), p = [0, 0, 0]; for (let i = 0; i < n; i++) { pos(i, p); axesAt(cs, p, L); turn(L, t, 6 * i, o, 6 * i, strain ? 0.5 : 1); } return o; }

  /* ================= mesh bookkeeping (kept per mesh) ================= */
  const infos = new WeakMap();
  function info(mesh) {
    let I = infos.get(mesh);
    if (I) return I;
    let nen = 0, ne = 0;
    const pids = [], blocks = mesh.blocks.map((b, i) => {
      const E = TR.ET[b.type]; let pi = pids.indexOf(b.part); if (pi < 0) { pi = pids.length; pids.push(b.part); }
      const r = { i, type: b.type, E, npe: E.npe, nc: E.nc, ne: b.ne, conn: b.conn, e0: ne, g0: b.e0 == null ? ne : b.e0, en0: nen, part: b.part, pi, flat: b.flat || (E.dim === 2 && !E.shell ? 'pstress' : null), shell: !!E.shell, beam: !!E.beam, solid: E.dim === 3 };
      nen += b.ne * E.npe; ne += b.ne; return r;
    });
    const nn = mesh.nn, own = new Int32Array(nn).fill(-1);
    /* an averaging slot is a (node, part) pair. Parts normally share no nodes, so slots are the nodes themselves */
    let slot = null, extra = null, ns = nn; const slotNode = [];
    blocks.forEach((b) => { for (let k = 0; k < b.conn.length; k++) {
      const n = b.conn[k];
      if (own[n] < 0) own[n] = b.pi;
      else if (own[n] !== b.pi) { if (!extra) { extra = new Map(); slot = new Int32Array(nen); blocks.forEach((q) => slot.set(q.conn, q.en0)); } const key = n * 4096 + b.pi; let s = extra.get(key); if (s === undefined) { s = ns++; extra.set(key, s); slotNode.push(n); } slot[b.en0 + k] = s; }
    } });
    I = { mesh, nn, X: mesh.X, blocks, nen, ne, pids, own, slot, ns, nodeOf: extra ? (s) => (s < nn ? s : slotNode[s - nn]) : (s) => s,
      partOfSlot: extra ? (() => { const a = new Int32Array(ns); a.set(own); for (const [k, s] of extra) a[s] = k % 4096; return a; })() : own,
      shells: blocks.some((b) => b.shell), beams: blocks.some((b) => b.beam) };
    infos.set(mesh, I);
    return I;
  }
  post.info = info;
  const blockOf = (I, e) => { let a = 0, b = I.blocks.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (I.blocks[m].e0 <= e) a = m; else b = m - 1; } return I.blocks[a]; };
  /* elements touching each node: rows of element-node positions */
  function touch(I) {
    if (I.adj) return I.adj;
    const ptr = new Int32Array(I.nn + 1), en = new Int32Array(I.nen);
    for (const b of I.blocks) for (let k = 0; k < b.conn.length; k++) ptr[b.conn[k] + 1]++;
    for (let i = 0; i < I.nn; i++) ptr[i + 1] += ptr[i];
    const at = ptr.slice(0, I.nn);
    for (const b of I.blocks) for (let k = 0; k < b.conn.length; k++) en[at[b.conn[k]]++] = b.en0 + k;
    return (I.adj = { ptr, en });
  }
  const enBlock = (I, en) => { let a = 0, b = I.blocks.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (I.blocks[m].en0 <= en) a = m; else b = m - 1; } return I.blocks[a]; };

  /* ================= context of one call ================= */
  const matAt = (m, T) => { const v = (x) => (x && x.tab ? TR.tab(x.tab, T) : +x || 0); return TR.mat && TR.mat.at ? TR.mat.at(m, T) : { E: v(m.E), nu: v(m.nu), alpha: v(m.alpha), k: v(m.k) }; };
  const turned = (m, part) => (TR.mat && TR.mat.forPart ? TR.mat.forPart(m, part) : m);
  function ctx(doc, geom, mesh, result) {
    if (!result || !result.sets || !result.sets.length) TR.fail('There are no results yet.', 'Solve this analysis first.');
    const I = info(mesh), byId = new Map(doc.parts.map((p) => [p.id, p])), mats = new Map(doc.materials.map((m) => [m.id, m]));
    const parts = I.pids.map((id) => {
      const part = byId.get(id) || { id, name: String(id) }, mat = turned(mats.get(part.mat) || doc.materials[0], part), Tref = part.Tref != null ? part.Tref : mat.Tref != null ? mat.Tref : 295.15;
      return { id, part, mat, Tref, nu: mat.hyper && mat.hyper !== 'none' ? 0.5 : matAt(mat, Tref).nu, rigid: part.stiffness === 'rigid' };
    });
    /* recomputed stress is kept until something it depends on changes */
    const sig = JSON.stringify([parts.map((p) => [p.id, p.mat, p.part.thick, p.part.shellOff, p.part.sec, p.part.dims, p.part.up, p.Tref, p.rigid, p.mat.rot || 0])]);
    let h = 5381; for (let i = 0; i < sig.length; i++) h = ((h * 33) ^ sig.charCodeAt(i)) | 0;
    return { doc, geom, mesh, result, I, parts, sig: h, analysis: (doc.analyses || []).find((a) => a.id === result.analysis) || null, notes: [] };
  }
  const note = (C, t) => { if (!C.notes.includes(t)) C.notes.push(t); };

  /* arrays that are dear to rebuild, oldest dropped first past the cap */
  const store = new Map(), ids = new WeakMap(); let uid = 0, held = 0;
  post.cacheBytes = 3e8;
  function keep(obj, key, make) {
    if (!ids.has(obj)) ids.set(obj, ++uid);
    const k = ids.get(obj) + '|' + key, got = store.get(k);
    if (got) { store.delete(k); store.set(k, got); return got.val; }
    const val = make(); let bytes = 0;
    for (const a of ArrayBuffer.isView(val) ? [val] : Object.values(val || {})) if (ArrayBuffer.isView(a)) bytes += a.byteLength;
    store.set(k, { val, bytes }); held += bytes;
    for (const [q, w] of store) { if (held <= post.cacheBytes || q === k) break; store.delete(q); held -= w.bytes; }
    return val;
  }
  const has = (obj, key) => ids.has(obj) && store.has(ids.get(obj) + '|' + key);
  post.clearCache = () => { store.clear(); held = 0; };

  /* which set(s) a selection means: {list:[index], fold:null|'max'|'min'} */
  function pickSets(result, sel) {
    const n = result.sets.length;
    if (sel == null || sel === '' || sel === 'last') return { list: [n - 1], fold: null };
    if (sel === 'first') return { list: [0], fold: null };
    if (sel === 'max' || sel === 'min') return n === 1 ? { list: [0], fold: null } : { list: Array.from({ length: n }, (_, i) => i), fold: sel };
    let i = typeof sel === 'number' ? sel : /^\d+$/.test(sel) ? +sel : result.sets.findIndex((s) => s.label === sel);
    if (!(i >= 0 && i < n)) TR.fail('That time or mode isn’t in the results any more.', 'Pick another one under “Display at”.');
    return { list: [Math.floor(i)], fold: null };
  }
  post.pickSets = pickSets;

  /* ================= stress and strain at element nodes ================= */
  const LAYER = { top: 1, mid: 0, bot: -1 };
  function elemOpts(C, b, layer) {
    const p = C.parts[b.pi], th = b.flat === 'pstrain' || b.flat === 'axi' ? 1 : p.part.thick || 1;
    const o = { th, off: b.shell ? p.part.shellOff || 'mid' : undefined, flat: b.flat || undefined, layer, up: p.part.up || [0, 0, 1], sec: b.beam && TR.mat && TR.mat.section ? TR.mat.section(p.part) : null, Tref: p.Tref, T: p.Tref };
    return o;
  }
  const wantHeat = (C, s) => s.T && s.u && ['static', 'transient', 'explicit'].includes(C.result.type);
  const f64 = (a) => (a instanceof Float64Array ? a : Float64Array.from(a));
  /* {sig, eps} from displacements, 6 per element node; strain only when asked, it doubles the memory. layer matters to shells only; im: the imaginary part of a harmonic set */
  function fromU(C, s, layer, im, strain) {
    if (!TR.el || !TR.el.stress) TR.fail('Stress can’t be worked out because the element library didn’t load.', 'Reload the page.');
    const I = C.I, X = I.X, u = im ? s.ui : s.u, rot = im ? s.roti : s.rot, heat = !im && wantHeat(C, s) ? s.T : null;
    if (!u) TR.fail('This result has no displacements to get stress from.');
    const sig = new Float32Array(6 * I.nen), eps = strain ? new Float32Array(6 * I.nen) : null;
    for (const b of I.blocks) {
      if (C.parts[b.pi].rigid) continue;
      if (layer !== 1 && !b.shell) continue;
      const n = b.npe, nd = b.flat ? 2 : b.shell || b.beam ? 6 : 3, xe = new Float64Array(3 * n), ue = new Float64Array(nd * n), S = new Float64Array(6 * n), E = new Float64Array(6 * n), o = elemOpts(C, b, layer), mat = C.parts[b.pi].mat;
      if (heat) o.Te = new Float64Array(n);
      if (!heat && b.solid && b.ne > 31 && TR.fe && TR.fe.crew && TR.fe.crew()) { // whole blocks at once in the desktop engine
        const P = TR.el.pack(b.type, mat, o, false, 'S'), z = 6 * b.en0, y = z + 6 * b.ne * n;
        if (P && TR.fe.crew().elemStress(P, f64(X), b.conn, f64(u), sig.subarray(z, y), eps ? eps.subarray(z, y) : null) < 0) continue;
      }
      for (let e = 0, k = 0, w = 6 * b.en0; e < b.ne; e++, k += n) {
        let Tm = 0;
        for (let a = 0; a < n; a++) {
          const q = 3 * b.conn[k + a];
          xe[3 * a] = X[q]; xe[3 * a + 1] = X[q + 1]; xe[3 * a + 2] = X[q + 2];
          if (nd === 3) { ue[3 * a] = u[q]; ue[3 * a + 1] = u[q + 1]; ue[3 * a + 2] = u[q + 2]; }
          else if (nd === 2) { ue[2 * a] = u[q]; ue[2 * a + 1] = u[q + 1]; }
          else { ue[6 * a] = u[q]; ue[6 * a + 1] = u[q + 1]; ue[6 * a + 2] = u[q + 2]; if (rot) { ue[6 * a + 3] = rot[q]; ue[6 * a + 4] = rot[q + 1]; ue[6 * a + 5] = rot[q + 2]; } }
          if (heat) Tm += o.Te[a] = heat[b.conn[k + a]];
        }
        if (heat) o.T = Tm / n;
        TR.el.stress(b.type, xe, ue, mat, o, S, E);
        for (let a = 0; a < 6 * n; a++) sig[w + a] = S[a];
        if (eps) for (let a = 0; a < 6 * n; a++) eps[w + a] = E[a];
        w += 6 * n;
      }
    }
    return eps ? { sig, eps } : { sig };
  }
  /* what: 'sig' | 'eps'. Stored values win over recomputed ones. */
  function raw(C, si, what, layer, im) {
    const s = C.result.sets[si], full = 6 * C.I.nen, tag = im ? 'i' : '';
    if (layer == null) layer = 1;
    const given = im ? (what === 'sig' ? s.sigi : s.epsi) : layer === -1 ? (what === 'sig' ? s.sigBot : s.epsBot) : layer === 0 ? (what === 'sig' ? s.sigMid : s.epsMid) : what === 'sig' ? s.sig : s.eps;
    if (given && given.length === full) return given;
    if (!im && s.sig && s.sig.length === full) { // only one layer, or no strain, was stored
      if (what === 'sig') { if (!s.svm && layer !== 1) note(C, 'This solution kept shell stress on one side only.'); return s.sig; }
      /* displacements won't do here: a part that tumbles, or a root-sum-square of modes, has no strain that can be read from them */
      note(C, s.svm ? 'Strain here is worked out from the combined stress, so it is approximate.' : s.epeq ? 'Strain here is the elastic part, worked out from the stress. Plastic strain is a result of its own.' : 'Strain here is worked out from the stress.');
      const g = layer === -1 && s.sigBot ? s.sigBot : layer === 0 && s.sigMid ? s.sigMid : s.sig; return keep(s, 'epsC' + layer + C.sig, () => strainOf(C, g));
    }
    if (!im && !s.T && C.analysis && ['static', 'transient'].includes(C.result.type) && C.analysis.loads.some((l) => l.kind === 'tempLoad' && !l.off)) note(C, 'This solution kept no temperatures, so stress from heating isn’t right here.');
    const key = tag + layer + '|' + C.sig; if (what === 'sig' && has(s, 'both' + key)) return keep(s, 'both' + key).sig;
    return what === 'sig' ? keep(s, 'sig' + key, () => fromU(C, s, layer, im)).sig : keep(s, 'both' + key, () => fromU(C, s, layer, im, true)).eps;
  }
  /* elastic compliance (6x6) of a part, engineering shear */
  function compliance(C, pi) {
    const p = C.parts[pi]; if (p.S) return p.S;
    const m = p.mat, S = new Float64Array(36);
    if (m.ortho && m.ortho[0]) { const [Ex, Ey, Ez, nxy, nyz, nxz, Gxy, Gyz, Gxz] = m.ortho[0]; S[0] = 1 / Ex; S[7] = 1 / Ey; S[14] = 1 / Ez; S[1] = S[6] = -nxy / Ex; S[8] = S[13] = -nyz / Ey; S[2] = S[12] = -nxz / Ex; S[21] = 1 / Gxy; S[28] = 1 / Gyz; S[35] = 1 / Gxz; }
    else { const { E, nu } = matAt(m, p.Tref), a = 1 / E, b = -nu / E, g = (2 * (1 + nu)) / E; S.set([a, b, b, 0, 0, 0, b, a, b, 0, 0, 0, b, b, a]); S[21] = S[28] = S[35] = g; }
    if (m.rot && m.ortho && m.ortho[0]) { // S = M' S M, M = global stress to part axes
      const R = m.rot, P = [[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [0, 2]], M = new Float64Array(36), Q = new Float64Array(36), O = new Float64Array(36);
      for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) { const [a, b] = P[i], [c, d] = P[j]; M[6 * i + j] = R[3 * c + a] * R[3 * d + b] + (c === d ? 0 : R[3 * d + a] * R[3 * c + b]); }
      for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) for (let k = 0; k < 6; k++) Q[6 * i + j] += S[6 * i + k] * M[6 * k + j];
      for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) for (let k = 0; k < 6; k++) O[6 * i + j] += M[6 * k + i] * Q[6 * k + j];
      O.full = true; return (p.S = O);
    }
    return (p.S = S);
  }
  const energyDot = (S, a, i, b, j) => {
    if (S.full) { let v = 0; for (let p = 0; p < 6; p++) for (let q = 0; q < 6; q++) v += a[i + p] * S[6 * p + q] * b[j + q]; return v; }
    const x = b[j], y = b[j + 1], z = b[j + 2];
    return a[i] * (S[0] * x + S[1] * y + S[2] * z) + a[i + 1] * (S[1] * x + S[7] * y + S[8] * z) + a[i + 2] * (S[2] * x + S[8] * y + S[14] * z) + S[21] * a[i + 3] * b[j + 3] + S[28] * a[i + 4] * b[j + 4] + S[35] * a[i + 5] * b[j + 5];
  };
  function strainOf(C, sig) {
    const o = new Float32Array(sig.length);
    for (const b of C.I.blocks) { const S = compliance(C, b.pi); for (let k = 6 * b.en0, z = k + 6 * b.ne * b.npe; k < z; k += 6) { if (S.full) { for (let p = 0; p < 6; p++) { let v = 0; for (let q = 0; q < 6; q++) v += S[6 * p + q] * sig[k + q]; o[k + p] = v; } continue; } const x = sig[k], y = sig[k + 1], w = sig[k + 2]; o[k] = S[0] * x + S[1] * y + S[2] * w; o[k + 1] = S[1] * x + S[7] * y + S[8] * w; o[k + 2] = S[2] * x + S[8] * y + S[14] * w; o[k + 3] = S[21] * sig[k + 3]; o[k + 4] = S[28] * sig[k + 4]; o[k + 5] = S[35] * sig[k + 5]; } }
    return o;
  }

  /* ================= averaging: 'slot' = node within a part, 'en' = element node, 'elem' = element ================= */
  /* mean over the elements of one part that meet at a node; m numbers per point. only: block filter */
  function average(I, a, m, only, alive) {
    const o = new Float64Array(m * I.ns), cnt = new Uint16Array(I.ns);
    for (const b of I.blocks) {
      if (only && !only(b)) continue;
      const idx = I.slot ? I.slot.subarray(b.en0, b.en0 + b.conn.length) : b.conn;
      if (alive) { // elements that have failed and been removed take no part
        for (let e = 0, k = 0; e < b.ne; e++) { if (!alive[b.e0 + e]) { k += b.npe; continue; } for (let c = 0; c < b.npe; c++, k++) { const s = idx[k], r = m * (b.en0 + k); for (let q = 0; q < m; q++) o[m * s + q] += a[r + q]; cnt[s]++; } }
      } else if (m === 6) for (let k = 0, r = 6 * b.en0; k < idx.length; k++, r += 6) { const s = idx[k], w = 6 * s; o[w] += a[r]; o[w + 1] += a[r + 1]; o[w + 2] += a[r + 2]; o[w + 3] += a[r + 3]; o[w + 4] += a[r + 4]; o[w + 5] += a[r + 5]; cnt[s]++; }
      else for (let k = 0, r = m * b.en0; k < idx.length; k++) { const s = idx[k]; for (let q = 0; q < m; q++) o[m * s + q] += a[r++]; cnt[s]++; }
    }
    for (let s = 0, k = 0; s < I.ns; s++) { const c = cnt[s]; if (c === 1) k += m; else if (c) { const d = 1 / c; for (let q = 0; q < m; q++) o[k++] *= d; } else for (let q = 0; q < m; q++) o[k++] = NaN; }
    return o;
  }
  function elemMean(I, a, m, only) {
    const o = new Float32Array(m * I.ne);
    for (const b of I.blocks) for (let e = 0, r = m * b.en0; e < b.ne; e++) {
      const w = m * (b.e0 + e);
      if (only && !only(b)) { for (let q = 0; q < m; q++) o[w + q] = NaN; r += m * b.npe; continue; }
      for (let q = 0; q < m; q++) { let s = 0; for (let k = 0; k < b.npe; k++) s += a[r + k * m + q]; o[w + q] = s / b.npe; }
      r += m * b.npe;
    }
    return o;
  }
  const isShell = (b) => b.shell;
  /* per element 1 or 0 when a solution removed elements, else null */
  const aliveOf = (s) => { const a = s.alive; if (!a) return null; for (let i = 0; i < a.length; i++) if (!a[i]) return a; return null; };
  /* tensor at a site, kept */
  function tensor(C, si, what, site, layer, im) {
    const s = C.result.sets[si], r = () => raw(C, si, what, layer, im), only = layer !== 1 && layer != null ? isShell : null;
    if (site === 'en') {
      if (!only) return r();
      const a = r(), o = new Float32Array(a.length).fill(NaN); for (const b of C.I.blocks) if (b.shell) { const z = 6 * b.en0; o.set(a.subarray(z, z + 6 * b.ne * b.npe), z); } return o;
    }
    const key = [site, what, layer, im ? 1 : 0, C.sig].join('|');
    return keep(s, key, () => (site === 'elem' ? elemMean(C.I, r(), 6, only) : Float32Array.from(average(C.I, r(), 6, only, aliveOf(s)))));
  }
  const count = (I, site) => (site === 'slot' ? I.ns : site === 'en' ? I.nen : I.ne);
  function partAt(I, site) { // part index of the i-th value
    if (site === 'slot') return (i) => I.partOfSlot[i];
    if (I.blocks.length === 1 || I.pids.length === 1) return () => 0;
    const key = 'part_' + site;
    if (!I[key]) { const a = (I[key] = new Uint16Array(count(I, site))); for (const b of I.blocks) site === 'en' ? a.fill(b.pi, b.en0, b.en0 + b.ne * b.npe) : a.fill(b.pi, b.e0, b.e0 + b.ne); }
    const a = I[key]; return (i) => a[i];
  }
  function posAt(I, site) { // position of the i-th value
    const X = I.X, nd = (n, p) => { p[0] = X[3 * n]; p[1] = X[3 * n + 1]; p[2] = X[3 * n + 2]; return p; };
    if (site === 'slot') return (i, p) => nd(I.nodeOf(i), p);
    if (site === 'en') return (i, p) => { const b = enBlock(I, i); return nd(b.conn[i - b.en0], p); };
    return (i, p) => { const b = blockOf(I, i), k = (i - b.e0) * b.npe; p[0] = p[1] = p[2] = 0; for (let a = 0; a < b.nc; a++) { const n = 3 * b.conn[k + a]; p[0] += X[n] / b.nc; p[1] += X[n + 1] / b.nc; p[2] += X[n + 2] / b.nc; } return p; };
  }
  /* element-node scalars (plastic strain, stored equivalent stress) or nodal ones, brought to a site */
  function toSite(C, a, site, alive) {
    const I = C.I;
    if (a.length === I.nn && I.nn !== I.nen) { // nodal
      if (site === 'slot') { if (!I.slot) return Float32Array.from(a); const o = new Float32Array(I.ns); for (let i = 0; i < I.ns; i++) o[i] = a[I.nodeOf(i)]; return o; }
      const o = new Float32Array(I.nen); for (const b of I.blocks) for (let k = 0; k < b.conn.length; k++) o[b.en0 + k] = a[b.conn[k]];
      return site === 'en' ? o : elemMean(I, o, 1);
    }
    if (a.length === I.nen) return site === 'en' ? Float32Array.from(a) : site === 'elem' ? elemMean(I, a, 1) : Float32Array.from(average(I, a, 1, null, alive));
    if (a.length === I.ne) { const o = new Float32Array(I.nen); for (const b of I.blocks) for (let e = 0; e < b.ne; e++) o.fill(a[b.e0 + e], b.en0 + e * b.npe, b.en0 + (e + 1) * b.npe); return site === 'elem' ? Float32Array.from(a) : site === 'en' ? o : Float32Array.from(average(I, o, 1, null, alive)); }
    TR.fail('A stored result doesn’t match the mesh.', 'Solve again.');
  }

  /* ================= named values ================= */
  const SITE = { avg: 'slot', raw: 'en', elem: 'elem' };
  const nuAt = (C, site) => { const p = partAt(C.I, site); return (i) => C.parts[p(i)].nu; };
  const csOf = (C, id) => (id && id !== 'global' ? (typeof id === 'object' ? id : TR.csys(C.doc, id)) : null);
  /* the same work for both faces of shells: v is the top (and everything that isn't a shell), bot the bottom */
  function layers(C, o, fn) {
    if (!C.I.shells) return { v: fn(1) };
    const want = o.layer ? LAYER[o.layer] : null, v = fn(1);
    if (want === 1) return { v };
    const b = fn(want == null ? -1 : want);
    if (want == null) return { v, bot: b };
    const p = partAt(C.I, v.length === C.I.ns ? 'slot' : v.length === C.I.nen ? 'en' : 'elem'), shell = new Set(C.I.blocks.filter(isShell).map((q) => q.pi));
    for (let i = 0; i < v.length; i++) if (shell.has(p(i))) v[i] = b[i];
    return { v };
  }
  const harmonic = (C, si) => !!C.result.sets[si].ui;
  /* the real tensor to use for derived values: at the asked phase for harmonic sets */
  function tensorNow(C, si, what, site, layer, o) {
    const re = tensor(C, si, what, site, layer);
    return harmonic(C, si) ? mixPhase(re, tensor(C, si, what, site, layer, true), o.phase || 0) : re;
  }
  function tensorScalar(C, si, what, key, site, layer, o) {
    const I = C.I, n = count(I, site), s = C.result.sets[si], strain = what === 'eps', nu = strain ? nuAt(C, site) : null;
    /* combined over modes (random, spectrum): the solver has already combined the equivalent stress itself */
    if (key === 'vm' && s.svm) {
      const v = toSite(C, s.svm, site, aliveOf(s)); if (!strain) return v;
      const p = partAt(I, site), E = C.parts.map((q) => matAt(q.mat, q.Tref).E); for (let i = 0; i < v.length; i++) v[i] /= E[p(i)]; return v;
    }
    if (strain && key === 'vm' && s.epeq && s.epeq.length && !s.ui) { // equivalent total strain = elastic part + accumulated plastic part
      const v = scalars(tensor(C, si, 'sig', site, layer), n, 'vm'), p = toSite(C, s.epeq, site, aliveOf(s)), at = partAt(I, site), E = C.parts.map((q) => (q.mat.hyper && q.mat.hyper !== 'none' ? 0 : matAt(q.mat, q.Tref).E));
      const h = E.includes(0) ? scalars(tensor(C, si, 'eps', site, layer), n, 'vm', true, nu) : null;
      for (let i = 0; i < n; i++) { const e = E[at(i)]; v[i] = e ? v[i] / e + p[i] : h[i]; }
      return v;
    }
    let re = tensor(C, si, what, site, layer), im = s.ui ? tensor(C, si, what, site, layer, true) : null;
    const cs = csOf(C, o.cs);
    if (cs && key in COMP) { const pos = posAt(I, site); re = turnAll(cs, re, n, pos, strain); if (im) im = turnAll(cs, im, n, pos, strain); }
    if (im && o.phase == null) return scalarsAmp(re, im, n, key, strain, nu);
    return scalars(im ? mixPhase(re, im, o.phase) : re, n, key, strain, nu);
  }
  /* displacement, velocity, acceleration: [re, im|null] */
  function motion(C, si, k) {
    const s = C.result.sets[si], what = { u: 'displacement', v: 'velocity', a: 'acceleration' }[k];
    if (s[k]) return [s[k], s[k + 'i'] || null];
    if (k !== 'u' && s.u && s.ui && s.freq != null) { // harmonic: v = i w u, a = -w^2 u
      return keep(s, 'har' + k, () => {
        const w = 2 * Math.PI * s.freq, n = s.u.length, A = new Float64Array(n), B = new Float64Array(n);
        if (k === 'v') for (let i = 0; i < n; i++) { A[i] = -w * s.ui[i]; B[i] = w * s.u[i]; } else for (let i = 0; i < n; i++) { A[i] = -w * w * s.u[i]; B[i] = -w * w * s.ui[i]; }
        return [A, B];
      });
    }
    TR.fail('This result has no ' + what + '.', k === 'u' ? null : 'Velocity and acceleration come from transient, impact and harmonic runs.');
  }
  function motionScalar(C, si, k, key, o) {
    const I = C.I, n = I.nn, [re, im] = motion(C, si, k), out = new Float32Array(n), amp = im && o.phase == null, c = im && !amp ? Math.cos(o.phase) : 1, s = im && !amp ? Math.sin(o.phase) : 0;
    if (key === 'sum') {
      if (amp) for (let i = 0, j = 0; i < n; i++, j += 3) {
        const A = sq(re[j]) + sq(re[j + 1]) + sq(re[j + 2]), B = sq(im[j]) + sq(im[j + 1]) + sq(im[j + 2]), D = re[j] * im[j] + re[j + 1] * im[j + 1] + re[j + 2] * im[j + 2];
        out[i] = Math.sqrt((A + B) / 2 + Math.sqrt(sq((A - B) / 2) + D * D));
      } else if (im) for (let i = 0, j = 0; i < n; i++, j += 3) out[i] = Math.hypot(c * re[j] - s * im[j], c * re[j + 1] - s * im[j + 1], c * re[j + 2] - s * im[j + 2]);
      else for (let i = 0, j = 0; i < n; i++, j += 3) out[i] = Math.sqrt(re[j] * re[j] + re[j + 1] * re[j + 1] + re[j + 2] * re[j + 2]);
      return out;
    }
    const q = COMP[key]; if (!(q < 3)) TR.fail('“' + key + '” isn’t a direction this can show.');
    const cs = csOf(C, o.cs), L = new Float64Array(9), p = [0, 0, 0], X = I.X;
    let l0 = q === 0 ? 1 : 0, l1 = q === 1 ? 1 : 0, l2 = q === 2 ? 1 : 0;
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      if (cs) { p[0] = X[j]; p[1] = X[j + 1]; p[2] = X[j + 2]; axesAt(cs, p, L); l0 = L[3 * q]; l1 = L[3 * q + 1]; l2 = L[3 * q + 2]; }
      const a = l0 * re[j] + l1 * re[j + 1] + l2 * re[j + 2];
      if (!im) out[i] = a; else { const b = l0 * im[j] + l1 * im[j + 1] + l2 * im[j + 2]; out[i] = amp ? Math.hypot(a, b) : c * a - s * b; }
    }
    return out;
  }
  const f32 = (a) => (a instanceof Float32Array ? a : Float32Array.from(a));

  /* heat flux, 3 per element node */
  function fluxRaw(C, si) {
    const s = C.result.sets[si], I = C.I;
    if (!s.T) TR.fail('This result has no temperatures.');
    return keep(s, 'flux' + C.sig, () => {
      const out = new Float32Array(3 * I.nen);
      for (const b of I.blocks) {
        const n = b.npe, xe = new Float64Array(3 * n), Te = new Float64Array(n), q = new Float64Array(3 * n), o = elemOpts(C, b, 0), mat = C.parts[b.pi].mat;
        for (let e = 0, k = 0, w = 3 * b.en0; e < b.ne; e++, k += n) {
          let m = 0;
          for (let a = 0; a < n; a++) { const i = b.conn[k + a]; xe[3 * a] = I.X[3 * i]; xe[3 * a + 1] = I.X[3 * i + 1]; xe[3 * a + 2] = I.X[3 * i + 2]; m += Te[a] = s.T[i]; }
          o.T = m / n; TR.el.flux(b.type, xe, Te, mat, o, q);
          for (let a = 0; a < 3 * n; a++) out[w++] = q[a];
        }
      }
      return out;
    });
  }
  function fluxField(C, si, key, o) {
    const s = C.result.sets[si], I = C.I;
    let q; // 3 per slot
    if (TR.el && TR.el.flux) q = keep(s, 'fluxA' + C.sig, () => Float32Array.from(average(I, fluxRaw(C, si), 3)));
    else if (s.q && s.q.length === 3 * I.nn && !I.slot) q = s.q; else TR.fail('Heat flux isn’t available for this result.');
    const n = q.length / 3, v = new Float32Array(n), cs = csOf(C, o.cs);
    if (key === 'sum' || key === 'vec') for (let i = 0; i < n; i++) v[i] = Math.hypot(q[3 * i], q[3 * i + 1], q[3 * i + 2]);
    else {
      const c = COMP[key], L = new Float64Array(9), p = [0, 0, 0], pos = posAt(I, 'slot'); if (!(c < 3)) TR.fail('“' + key + '” isn’t a direction this can show.');
      for (let i = 0; i < n; i++) if (cs) { axesAt(cs, pos(i, p), L); v[i] = L[3 * c] * q[3 * i] + L[3 * c + 1] * q[3 * i + 1] + L[3 * c + 2] * q[3 * i + 2]; } else v[i] = q[3 * i + c];
    }
    return { site: 'slot', v, vec: f32(q.subarray(0, 3 * I.nn)), q: 'heatFlux' };
  }

  /* safety factor from one tensor. st, sc: tensile and compressive strength */
  const THEORY = { vm: 1, tresca: 1, mohr: 1, max: 1 };
  function safety(t, n, theory, st, sc, cap) {
    const v = new Float32Array(n), P = [0, 0, 0];
    for (let i = 0, k = 0; i < n; i++, k += 6) {
      const S = st(i); if (!(S > 0)) { v[i] = NaN; continue; }
      let use; // share of the strength that is used up
      if (theory === 'vm') use = vm(t[k], t[k + 1], t[k + 2], t[k + 3], t[k + 4], t[k + 5]) / S;
      else {
        prin(t[k], t[k + 1], t[k + 2], t[k + 3], t[k + 4], t[k + 5], P);
        use = theory === 'tresca' ? (P[0] - P[2]) / S : theory === 'max' ? P[0] / S : Math.max(P[0], 0) / S + Math.max(-P[2], 0) / sc(i);
      }
      v[i] = use !== use ? NaN : use * cap > 1 ? 1 / use : cap;
    }
    return v;
  }
  post.safetyOf = (s, theory, st, sc) => safety(s, 1, theory, () => st, () => sc || st, 1e30)[0]; // one tensor, no upper limit
  /* strengths per part; names the materials that lack one */
  function strengths(C, against) {
    const word = against === 'ult' ? 'ultimate strength' : 'yield strength', miss = [];
    const st = C.parts.map((p) => { const v = +(against === 'ult' ? p.mat.Su : p.mat.Sy) || 0; if (!(v > 0) && !p.rigid && !miss.includes(p.mat.name)) miss.push(p.mat.name); return p.rigid ? 0 : v; });
    const sc = C.parts.map((p, i) => +(against === 'ult' ? p.mat.Suc : p.mat.Syc) || st[i]);
    if (!st.some((v) => v > 0)) TR.fail('“' + miss.join('”, “') + '” has no ' + word + ', so there is nothing to compare with.', against === 'ult' ? 'Enter an ultimate strength for the material.' : 'Compare with the ultimate strength, or enter a yield strength for the material.');
    if (miss.length) note(C, '“' + miss.join('”, “') + '” has no ' + word + ' and is left blank.');
    return { st, sc };
  }

  /* energy in the difference between the averaged and the element's own stress (Zienkiewicz and Zhu), joules per element */
  function energyError(C, si) {
    const I = C.I, S = C.result.sets[si], X = I.X;
    if (S.ui || S.svm) TR.fail('Structural error needs a static result.');
    return keep(S, 'zz' + C.sig, () => {
      const err = new Float32Array(I.ne), str = new Float32Array(I.ne);
      const layersOf = I.shells ? [1, -1] : [1], R = layersOf.map((l) => raw(C, si, 'sig', l)), A = layersOf.map((l) => tensor(C, si, 'sig', 'slot', l));
      let E = 0, U = 0;
      for (const b of I.blocks) {
        if (b.beam || C.parts[b.pi].rigid) continue;
        const D = compliance(C, b.pi), base = CORNER[b.type], T = template(base), np = T.np, m = T.k, d = new Float64Array(6 * np), s = new Float64Array(6 * np), xe = new Float64Array(3 * np), th = C.parts[b.pi].part.thick || 1;
        /* integral of <f, f> over a simplex with linear f: size/((k)(k+1)) (sum <fi,fi> + <sum f, sum f>), k = corners */
        const sum = new Float64Array(6), quad = (f, g, t) => { sum.fill(0); let q = 0; for (let a = 0; a < m; a++) { const w = 6 * T.cells[t + a]; q += energyDot(D, f, w, f, w); for (let c = 0; c < 6; c++) sum[c] += f[w + c]; } return (g * (q + energyDot(D, sum, 0, sum, 0))) / (m * (m + 1)); };
        for (let e = 0; e < b.ne; e++) {
          const k = e * b.npe, g = b.e0 + e; let ei = 0, ui = 0;
          for (let a = 0; a < b.nc; a++) { const n = 3 * b.conn[k + a]; xe[3 * a] = X[n]; xe[3 * a + 1] = X[n + 1]; xe[3 * a + 2] = X[n + 2]; }
          T.fill(xe, 3);
          for (let l = 0; l < R.length; l++) {
            if (l && !b.shell) break;
            const r = R[l], av = A[l], w = b.shell ? 0.5 : 1; // both faces of a shell count half
            for (let a = 0; a < b.nc; a++) { const q = 6 * (b.en0 + k + a), p = 6 * (I.slot ? I.slot[b.en0 + k + a] : b.conn[k + a]); for (let c = 0; c < 6; c++) { s[6 * a + c] = av[p + c]; d[6 * a + c] = av[p + c] - r[q + c]; } }
            T.fill(d, 6); T.fill(s, 6);
            for (let t = 0; t < T.cells.length; t += m) { let v = simplex(xe, T.cells, t, m) * w; if (m === 3) v *= b.flat === 'axi' ? 2 * Math.PI * (xe[3 * T.cells[t]] + xe[3 * T.cells[t + 1]] + xe[3 * T.cells[t + 2]]) / 3 : b.flat === 'pstrain' ? 1 : th; ei += quad(d, v, t); ui += quad(s, v, t); }
          }
          err[g] = ei / 2; str[g] = ui / 2; E += ei / 2; U += ui / 2;
        }
      }
      return { err, str, error: E, energy: U, percent: 100 * Math.sqrt(E / (E + U || 1)) };
    });
  }
  /* overall error of a solution: {error J, energy J, percent of the energy norm} */
  post.energyError = (doc, geom, mesh, result, o) => { const C = ctx(doc, geom, mesh, result), r = energyError(C, pickSets(result, (o || {}).set).list[0]); return { error: r.error, energy: r.energy, percent: r.percent }; };

  /* beam end forces and shell forces per length, two per beam element / one per shell node */
  const BF = { axial: ['N', 'force'], shearY: ['Vy', 'force'], shearZ: ['Vz', 'force'], torsion: ['T', 'moment'], momentY: ['My', 'moment'], momentZ: ['Mz', 'moment'], combined: [null, 'stress'] };
  function beamField(C, si, show) {
    const I = C.I, s = C.result.sets[si], v = new Float32Array(I.nen).fill(NaN), d = BF[show];
    if (!d) TR.fail('“' + show + '” isn’t a beam result.');
    if (!I.beams && !I.shells) TR.fail('This model has no beams or shells.', 'Use stress results for solid parts.');
    let q = d[1];
    for (const b of I.blocks) if (b.beam) {
      const xe = new Float64Array(6), ue = new Float64Array(12), o = elemOpts(C, b, 0), mat = C.parts[b.pi].mat, sec = o.sec || {};
      if (wantHeat(C, s)) o.Te = new Float64Array(2);
      for (let e = 0; e < b.ne; e++) {
        for (let a = 0; a < 2; a++) { const n = b.conn[2 * e + a]; for (let c = 0; c < 3; c++) { xe[3 * a + c] = I.X[3 * n + c]; ue[6 * a + c] = s.u[3 * n + c]; ue[6 * a + 3 + c] = s.rot ? s.rot[3 * n + c] : 0; } if (o.Te) o.Te[a] = s.T[n]; }
        const F = s.beam && s.beam[b.e0 + e] ? s.beam[b.e0 + e] : TR.el.beamForces(b.type, xe, ue, mat, o), g = (key, a) => (F[key] && F[key].length ? F[key][a] : F[a] ? F[a][key] : F[key + (a + 1)] !== undefined ? F[key + (a + 1)] : F[key]) || 0;
        for (let a = 0; a < 2; a++) v[b.en0 + 2 * e + a] = d[0] ? g(d[0], a) : combinedStress(g('N', a), g('My', a), g('Mz', a), sec);
      }
    } else if (b.shell && !I.beams) { // membrane and bending from the two faces: N = t (top+bottom)/2, M = t^2 (top-bottom)/12, in axes that follow global X
      const T = raw(C, si, 'sig', 1), B = raw(C, si, 'sig', -1), th = C.parts[b.pi].part.thick || 1, L = new Float64Array(9), a6 = new Float64Array(6), t6 = new Float64Array(6), b6 = new Float64Array(6);
      q = show === 'combined' ? 'stress' : /^mom|^tor/.test(show) ? 'force' : 'linePressure';
      for (let e = 0; e < b.ne; e++) {
        shellAxes(I.X, b.conn, e * b.npe, b.nc, L);
        for (let a = 0; a < b.npe; a++) {
          const w = 6 * (b.en0 + e * b.npe + a); turn(L, T, w, t6, 0, 1); turn(L, B, w, b6, 0, 1);
          for (let c = 0; c < 6; c++) a6[c] = (t6[c] + b6[c]) / 2;
          const m = (c) => (th * th * (t6[c] - b6[c])) / 12;
          v[b.en0 + e * b.npe + a] = show === 'axial' ? th * a6[0] : show === 'shearY' ? th * a6[3] : show === 'shearZ' ? th * a6[1] : show === 'torsion' ? m(3) : show === 'momentY' ? m(0) : show === 'momentZ' ? m(1) : Math.max(vm(...t6), vm(...b6));
        }
      }
      note(C, 'Shell forces are per length along the shell’s own axes: axial = N along local x, shear Y = in-plane shear flow, shear Z = N along local y, torsion = twisting moment, moments Y and Z = bending along local x and y.');
    }
    return { site: 'en', v, q };
  }
  const combinedStress = (N, My, Mz, s) => { const a = N / (s.A || 1), b = Math.abs(My) * ((s.cz || 0) / (s.Iy || 1)) + Math.abs(Mz) * ((s.cy || 0) / (s.Iz || 1)); return a >= 0 ? a + b : a - b; };
  function shellNormal(X, conn, k, nc, n) {
    const p = (a, c) => X[3 * conn[k + a] + c], a = 0, b = 1, c = nc === 4 ? 2 : 2, d = nc === 4 ? 3 : 0;
    /* cross product of the diagonals for four corners, of two sides for three */
    const u = nc === 4 ? [p(c, 0) - p(a, 0), p(c, 1) - p(a, 1), p(c, 2) - p(a, 2)] : [p(b, 0) - p(a, 0), p(b, 1) - p(a, 1), p(b, 2) - p(a, 2)];
    const w = nc === 4 ? [p(d, 0) - p(b, 0), p(d, 1) - p(b, 1), p(d, 2) - p(b, 2)] : [p(c, 0) - p(a, 0), p(c, 1) - p(a, 1), p(c, 2) - p(a, 2)];
    n[0] = u[1] * w[2] - u[2] * w[1]; n[1] = u[2] * w[0] - u[0] * w[2]; n[2] = u[0] * w[1] - u[1] * w[0];
    const l = Math.hypot(n[0], n[1], n[2]) || 1; n[0] /= l; n[1] /= l; n[2] /= l; return n;
  }
  function shellAxes(X, conn, k, nc, L) {
    const n = shellNormal(X, conn, k, nc, [0, 0, 0]), g = Math.abs(n[0]) < 0.95 ? [1, 0, 0] : [0, 1, 0], d = TR.v3.dot(g, n), x = TR.v3.unit([g[0] - d * n[0], g[1] - d * n[1], g[2] - d * n[2]]), y = TR.v3.cross(n, x);
    L[0] = x[0]; L[1] = x[1]; L[2] = x[2]; L[3] = y[0]; L[4] = y[1]; L[5] = y[2]; L[6] = n[0]; L[7] = n[1]; L[8] = n[2];
  }

  /* contact results live on the nodes of the contact side only */
  function contactField(C, si, show, o) {
    const s = C.result.sets[si], v = new Float32Array(C.I.nn).fill(NaN), all = s.contact || {}, want = o.contact && o.contact !== 'all' ? [o.contact] : Object.keys(all);
    const key = { pressure: 'p', status: 'status', gap: 'gap', penetration: 'gap', friction: 'fric', slide: 'slide' }[show];
    if (!key) TR.fail('“' + show + '” isn’t a contact result.');
    let any = false;
    for (const id of want) {
      const c = all[id]; if (!c || !c.nodes || !c[key]) continue; any = true;
      const m = c[key].length / c.nodes.length;
      for (let k = 0; k < c.nodes.length; k++) {
        let x = m > 1 ? Math.hypot(...c[key].subarray(m * k, m * k + m)) : c[key][k]; if (show === 'penetration') x = Math.max(0, -x); if (show === 'gap') x = Math.max(0, x);
        const n = c.nodes[k], was = v[n]; if (was !== was || (show === 'gap' ? x < was : Math.abs(x) > Math.abs(was))) v[n] = x;
      }
    }
    if (!any) TR.fail(o.contact && o.contact !== 'all' ? 'That contact has no results.' : 'There are no contact results.', 'Bonded parts that are joined exactly have none. Check that the contact is part of this analysis.');
    return { site: 'node', v, q: { pressure: 'pressure', friction: 'pressure', status: 'none' }[show] || 'length', cats: show === 'status' ? ['Open', 'Near', 'Sliding', 'Sticking'] : undefined };
  }

  /* names a formula can use -> how to get them at a site */
  const VARS = {
    ux: ['u', 'x'], uy: ['u', 'y'], uz: ['u', 'z'], usum: ['u', 'sum'], vx: ['v', 'x'], vy: ['v', 'y'], vz: ['v', 'z'], ax: ['a', 'x'], ay: ['a', 'y'], az: ['a', 'z'],
    sx: ['sig', 'xx'], sy: ['sig', 'yy'], sz: ['sig', 'zz'], sxy: ['sig', 'xy'], syz: ['sig', 'yz'], sxz: ['sig', 'xz'], s1: ['sig', '1'], s2: ['sig', '2'], s3: ['sig', '3'], seqv: ['sig', 'vm'], sint: ['sig', 'int'],
    ex: ['eps', 'xx'], ey: ['eps', 'yy'], ez: ['eps', 'zz'], exy: ['eps', 'xy'], eyz: ['eps', 'yz'], exz: ['eps', 'xz'], e1: ['eps', '1'], e2: ['eps', '2'], e3: ['eps', '3'], eeqv: ['eps', 'vm'], epeq: ['ep'], qx: ['q', 'x'], qy: ['q', 'y'], qz: ['q', 'z'], qsum: ['q', 'sum'], T: ['T']
  };
  function custom(C, src, si, o) {
    const s = C.result.sets[si], site = 'slot', I = C.I, n = I.ns, names = Object.keys(VARS);
    if (!String(src).trim()) TR.fail('The formula is empty.', 'For example sqrt(sx^2 + 3*sxy^2).');
    /* people type SX or SEQV as often as sx: only T is told apart from t */
    const text = String(src).replace(/[A-Za-z_]\w*/g, (w) => (w === 'T' || w === 't' ? w : VARS[w.toLowerCase()] ? w.toLowerCase() : /^(pi|e|x|y|z|time|temp|freq)$/i.test(w) ? w.toLowerCase() : w));
    const used = names.filter((w) => new RegExp('\\b' + w + '\\b').test(text));
    let fn; try { fn = TR.compileFn(text, names); fn(0, 0, 0, 0, 0, 0, ...names.map(() => 0)); } catch (e) { TR.fail(e.plain || !(e instanceof SyntaxError) ? e.message : 'That formula isn’t complete.', 'It can use ux uy uz usum, sx sy sz sxy syz sxz, s1 s2 s3 seqv, ex ey ez, epeq, T, x y z and time.'); }
    const run = (layer) => {
      const cols = used.map((w) => {
        const [k, c] = VARS[w];
        if (k === 'sig' || k === 'eps') return tensorScalar(C, si, k, c, site, layer, o);
        if (k === 'ep') return s.epeq ? toSite(C, s.epeq, site) : new Float32Array(n);
        if (k === 'T') { if (!s.T) TR.fail('This result has no temperatures.', 'Take T out of the formula.'); return toSite(C, s.T, site); }
        if (k === 'q') return fluxField(C, si, c, o).v;
        return toSite(C, motionScalar(C, si, k, c, o), site);
      });
      const at = names.map((w) => used.indexOf(w)), args = new Array(names.length).fill(0), v = new Float32Array(n), p = [0, 0, 0], pos = posAt(I, site), t = s.t || 0, f = s.freq || 0;
      for (let i = 0; i < n; i++) { pos(i, p); for (let k = 0; k < at.length; k++) if (at[k] >= 0) args[k] = cols[at[k]][i]; v[i] = fn(p[0], p[1], p[2], t, f, s.T ? s.T[I.nodeOf(i)] : 0, ...args); }
      return v;
    };
    const tens = used.some((w) => VARS[w][0] === 'sig' || VARS[w][0] === 'eps');
    return Object.assign({ site, q: 'none' }, tens ? layers(C, o, run) : { v: run(1) });
  }

  const QTY = { u: 'length', v: 'velocity', a: 'accel', s: 'stress', e: 'strain' };
  /* values of one name for one set, before scope and extremes */
  function evaluate(C, name, si, o) {
    const I = C.I, s = C.result.sets[si], site = SITE[o.avg] || 'slot';
    if (name[0] === '=') return custom(C, name.slice(1), si, o);
    const [head, a, b] = name.split('.');
    if (head === 'u' || head === 'v' || head === 'a') {
      const [re, im] = motion(C, si, head), key = a === 'vec' || !a ? 'sum' : a, r = { site: 'node', v: motionScalar(C, si, head, key, o), q: QTY[head], vec: f32(re) };
      if (im) r.veci = f32(im);
      return r;
    }
    if (head === 's' || head === 'e') {
      const what = head === 's' ? 'sig' : 'eps'; if (['modal', 'buckling'].includes(C.result.type)) note(C, 'A mode shape has no real size, so only the pattern of stress and strain means anything.'); if (s.svm && !(a in COMP) && a !== 'vm') note(C, 'Taken from combined components, which have lost their signs. The equivalent stress is combined properly.');
      if (a === 'vec') return Object.assign(principalVectors(C, si, what, o), { q: QTY[head] });
      return Object.assign({ site, q: QTY[head] }, layers(C, o, (l) => tensorScalar(C, si, what, a, site, l, o)));
    }
    if (head === 'ep') { if (s.epeq && s.epeq.length) return { site, v: toSite(C, s.epeq, site, aliveOf(s)), q: 'strain' }; note(C, 'No material in this solution yields, so plastic strain is zero.'); return { site: 'node', v: new Float32Array(I.nn), q: 'strain' }; }
    if (head === 'eth') {
      const v = new Float32Array(I.ns); if (!s.T) note(C, 'No temperature change was applied.');
      else for (let i = 0; i < I.ns; i++) { const p = C.parts[I.partOfSlot[i]]; if (!p) continue; const T = s.T[I.nodeOf(i)], al = typeof p.mat.alpha === 'number' ? p.mat.alpha : matAt(p.mat, T).alpha; v[i] = al * (T - p.Tref); }
      return { site: 'slot', v, q: 'strain' };
    }
    if (head === 'w') {
      const n = count(I, site), p = partAt(I, site);
      return Object.assign({ site, q: 'energyDensity' }, layers(C, o, (l) => {
        const S = tensorNow(C, si, 'sig', site, l, o), v = new Float32Array(n);
        /* after yielding, half stress times total strain would count plastic work; the stress alone gives the stored part */
        if (s.epeq && s.epeq.length) { const D = C.parts.map((_, i) => compliance(C, i)); for (let i = 0; i < n; i++) v[i] = 0.5 * energyDot(D[p(i)], S, 6 * i, S, 6 * i); }
        else { const E = tensorNow(C, si, 'eps', site, l, o); for (let i = 0, k = 0; i < n; i++, k += 6) v[i] = 0.5 * (S[k] * E[k] + S[k + 1] * E[k + 1] + S[k + 2] * E[k + 2] + S[k + 3] * E[k + 3] + S[k + 4] * E[k + 4] + S[k + 5] * E[k + 5]); }
        return v;
      }));
    }
    if (head === 'err') { const r = energyError(C, si); note(C, 'Estimated error of the whole solution: ' + r.percent.toPrecision(3) + '% in energy.'); return { site: 'elem', v: r.err.slice(), q: 'energy', percent: r.percent }; }
    if (head === 'sf') {
      if (!THEORY[a]) TR.fail('“' + a + '” isn’t a safety factor theory.');
      const { st, sc } = strengths(C, b || 'yield'), n = count(I, site), p = partAt(I, site);
      return Object.assign({ site, q: 'none', low: true }, layers(C, o, (l) => safety(tensorNow(C, si, 'sig', site, l, o), n, a, (i) => st[p(i)], (i) => sc[p(i)], o.cap || SF_CAP)));
    }
    if (head === 'fat') {
      if (!TR.fatigue) TR.fail('The fatigue part of the app didn’t load.', 'Reload the page.');
      const p = partAt(I, site), n = count(I, site), low = a === 'life' || a === 'safety', opt = Object.assign({}, o, { show: a });
      const plan = TR.fatigue.plan(C.parts.filter((q) => !q.rigid).map((q) => q.mat), opt); plan.notes.forEach((t) => note(C, t));
      const matOf = (i) => (C.parts[p(i)].rigid ? null : C.parts[p(i)].mat), time = o.loading === 'sets' && a !== 'biax';
      if (time && C.result.sets.length < 2) TR.fail('This result has only one time, so there is no history to count.', 'Pick another loading.');
      const r = layers(C, o, (l) => (time ? plan.fieldSets(C.result.sets.map((_, k) => tensorNow(C, k, 'sig', site, l, o)), n, matOf) : plan.field(tensorNow(C, si, 'sig', site, l, o), n, matOf)));
      return Object.assign({ site, q: { life: 'cycles', alt: 'stress' }[a] || 'none', low, infinite: a === 'life' ? plan.infinite : undefined }, r);
    }
    if (head === 'c') return contactField(C, si, a || 'pressure', o);
    if (head === 'b') return beamField(C, si, a);
    if (head === 'rho') { const d = s.dens || C.result.dens; if (!d) TR.fail('There is no material layout in this result.'); return o.avg === 'avg' ? { site: 'slot', v: toSite(C, d, 'slot'), q: 'none' } : { site: 'elem', v: Float32Array.from(d), q: 'none' }; }
    if (head === 'T') { if (!s.T) TR.fail('This result has no temperatures.'); return { site: 'node', v: Float32Array.from(s.T), q: 'temp' }; }
    if (head === 'q') return fluxField(C, si, a || 'sum', o);
    TR.fail('“' + name + '” isn’t a result this can show.');
  }
  /* the three principal stresses as arrows: prin.d[k] is value times direction, at every slot */
  function principalVectors(C, si, what, o) {
    const I = C.I, n = I.ns, r = layers(C, { layer: o.layer || 'top' }, (l) => tensorNow(C, si, what, 'slot', l, o)), t = r.v, P = [0, 0, 0], V = new Float64Array(9), v = new Float32Array(n), d = [0, 1, 2].map(() => new Float32Array(3 * n)), s = [0, 1, 2].map(() => new Float32Array(n)), g = what === 'eps' ? 0.5 : 1;
    for (let i = 0, k = 0; i < n; i++, k += 6) {
      prinDirs(t[k], t[k + 1], t[k + 2], g * t[k + 3], g * t[k + 4], g * t[k + 5], P, V);
      v[i] = P[0] >= -P[2] ? P[0] : P[2];
      for (let q = 0; q < 3; q++) { s[q][i] = P[q]; for (let c = 0; c < 3; c++) d[q][3 * i + c] = P[q] * V[3 * q + c]; }
    }
    return { site: 'slot', v, prin: { s, d }, vec: d[0].subarray(0, 3 * I.nn) };
  }

  /* ================= field ================= */
  const TITLES = { u: { sum: 'Total deformation', vec: 'Displacement', x: 'Deformation X', y: 'Deformation Y', z: 'Deformation Z' }, v: 'Velocity', a: 'Acceleration', s: { vm: 'Equivalent stress', 1: 'Maximum principal stress', 2: 'Middle principal stress', 3: 'Minimum principal stress', int: 'Stress intensity', shear: 'Maximum shear stress', vec: 'Principal stress', p: 'Mean stress' }, e: { vm: 'Equivalent strain', 1: 'Maximum principal strain', 2: 'Middle principal strain', 3: 'Minimum principal strain' }, ep: 'Equivalent plastic strain', eth: 'Thermal strain', w: 'Strain energy density', err: 'Structural error', sf: 'Safety factor', fat: { life: 'Life', damage: 'Damage', safety: 'Fatigue safety factor', biax: 'Biaxiality', alt: 'Equivalent alternating stress' }, c: { pressure: 'Contact pressure', status: 'Contact status', gap: 'Contact gap', penetration: 'Contact penetration', friction: 'Friction stress', slide: 'Sliding distance' }, b: { axial: 'Axial force', shearY: 'Shear force Y', shearZ: 'Shear force Z', torsion: 'Torsion', momentY: 'Bending moment Y', momentZ: 'Bending moment Z', combined: 'Combined stress' }, rho: 'Material layout', T: 'Temperature', q: { sum: 'Total heat flux', vec: 'Heat flux', x: 'Heat flux X', y: 'Heat flux Y', z: 'Heat flux Z' } };
  function title(name) {
    if (name[0] === '=') return name.slice(1);
    const [h, a] = name.split('.'), t = TITLES[h];
    if (typeof t === 'string') return t;
    if (t && t[a]) return t[a];
    const c = String(a || '').toUpperCase();
    return h === 's' ? (c[0] === c[1] ? 'Normal stress ' + c[0] : 'Shear stress ' + c) : h === 'e' ? (c[0] === c[1] ? 'Normal strain ' + c[0] : 'Shear strain ' + c) : name;
  }
  post.title = title;
  /* the field name behind a result object of the document */
  const nameOf = (r) => { const d = TR.schema.result[r.kind || r.type]; return d && d.field ? d.field(r) : r.field && /[.]|^T$/.test(r.field) ? r.field : r.field || 'u.sum'; };
  post.nameOf = nameOf;
  function merge(name, o) {
    o = o || {}; const res = name && typeof name === 'object' ? name : o.res; const O = {};
    for (const src of [res, o]) if (src) for (const k in src) if (src[k] !== undefined && k !== 'res') O[k] = src[k];
    return [name && typeof name === 'object' ? nameOf(name) : name || (res && nameOf(res)), O];
  }

  post.field = function (doc, geom, mesh, result, what, opts) {
    const [name, o] = merge(what, opts), C = ctx(doc, geom, mesh, result), I = C.I;
    let sel = o.set, scale = 1;
    if (o.sigma && result.type === 'random') { const i = result.sets.findIndex((s) => s.factor === +o.sigma); if (i >= 0) sel = i; else { sel = 0; scale = o.sigma / (result.sets[0].factor || 1); } }
    const P = pickSets(result, sel), f = P.fold ? sweep(C, [name], P, o)[0] : evaluate(C, name, P.list[0], o); if (f.error) throw f.error;
    if (!P.fold) blankDead(I, f, aliveOf(result.sets[P.list[0]]));
    return finish(C, name, f, P, o, scale);
  };
  /* largest over the sets, place by place, and when. Several names at once share the stress of each set, which is the costly part.
     A name that can't be shown comes back as {error} */
  function sweep(C, names, P, o) {
    const out = names.map(() => null);
    for (const k of P.list) names.forEach((name, j) => {
      const f = out[j]; if (f && f.error) return; let g;
      try { g = evaluate(C, name, k, o); } catch (e) { if (!e.plain) throw e; if (P.list.length > 1 && k === P.list[0]) return; out[j] = { error: e }; return; } // the starting state may lack stress
      blankDead(C.I, g, aliveOf(C.result.sets[k]));
      if (!f) { delete g.vec; delete g.veci; delete g.prin; g.setAt = new Uint16Array(g.v.length).fill(k); out[j] = g; return; }
      const less = P.fold === 'min' || f.low, take = (a, b, at) => { for (let i = 0; i < b.length; i++) if (less ? b[i] < a[i] : b[i] > a[i]) { a[i] = b[i]; if (at) at[i] = k; } else if (a[i] !== a[i] && b[i] === b[i]) { a[i] = b[i]; if (at) at[i] = k; } };
      take(f.v, g.v, f.setAt); if (f.bot) take(f.bot, g.bot);
    });
    return out;
  }
  function blankDead(I, f, alive) {
    if (!alive) return; const on = f.site === 'node' ? new Uint8Array(I.nn) : null;
    for (const b of I.blocks) for (let e = 0; e < b.ne; e++) { const a = alive[b.e0 + e]; if (f.site === 'elem') { if (!a) f.v[b.e0 + e] = NaN; } else if (f.site === 'en') { if (!a) f.v.fill(NaN, b.en0 + e * b.npe, b.en0 + (e + 1) * b.npe); } else if (on && a) for (let k = e * b.npe; k < (e + 1) * b.npe; k++) on[b.conn[k]] = 1; }
    if (on) for (let i = 0; i < I.nn; i++) if (!on[i]) f.v[i] = NaN;
  }
  function finish(C, name, f, P, o, scale) {
    const I = C.I, result = C.result;
    if (scale !== 1) for (const a of [f.v, f.bot, f.vec]) if (a) for (let i = 0; i < a.length; i++) a[i] *= scale;
    /* values by (node, part) go to element nodes when parts share nodes */
    if (f.site === 'slot' && I.slot) { const w = (a) => { const r = new Float32Array(I.nen); for (let i = 0; i < I.nen; i++) r[i] = a[I.slot[i]]; return r; }; f.v = w(f.v); if (f.bot) f.bot = w(f.bot); f.site = 'en'; }
    const out = { name, label: title(name), q: o.q || f.q, kind: { slot: 'node', node: 'node', en: 'elemnode', elem: 'elem' }[f.site], v: f.v, low: !!f.low, notes: C.notes, set: P.fold || P.list[0], setLabel: P.fold ? (f.low || P.fold === 'min' ? 'Smallest over all' : 'Largest over all') : result.sets[P.list[0]].label };
    for (const k of ['bot', 'vec', 'veci', 'prin', 'setAt', 'percent', 'infinite', 'cats']) if (f[k] !== undefined) out[k] = f[k];
    /* the worker hands these arrays over to the page for good, so none may be a solver's or a cached one */
    for (const k of ['vec', 'veci']) if (out[k] && !f.prin) out[k] = Float32Array.from(out[k]);
    if (o.scope && o.scope.kind !== 'all') limit(C, out, o.scope);
    extremes(I, out);
    return out;
  }
  /* several names with the same options: [field | null when it can't be shown] */
  post.fields = function (doc, geom, mesh, result, names, o) {
    o = o || {}; const C = ctx(doc, geom, mesh, result), P = pickSets(result, o.set); if (!P.fold) return names.map((n) => { try { return post.field(doc, geom, mesh, result, n, o); } catch (e) { if (!e.plain) throw e; return null; } });
    return sweep(C, names, P, o).map((f, i) => (!f || f.error ? null : finish(C, names[i], f, P, o, 1)));
  };
  /* blank everything outside a scope */
  function limit(C, f, scope) {
    const I = C.I, p = TR.mesh.pick(C.doc, C.geom, C.mesh, scope), node = new Uint8Array(I.nn), blank = (i) => { f.v[i] = NaN; if (f.bot) f.bot[i] = NaN; };
    for (let i = 0; i < p.nodes.length; i++) node[p.nodes[i]] = 1;
    if (!p.nodes.length) TR.fail('Nothing is left of what this result is shown on.', 'Pick the geometry again.');
    if (f.kind === 'node') { for (let i = 0; i < I.nn; i++) if (!node[i]) blank(i); return; }
    let elem = null;
    const g2e = (g) => { let a = 0, b = I.blocks.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (I.blocks[m].g0 <= g) a = m; else b = m - 1; } return I.blocks[a].e0 + g - I.blocks[a].g0; };
    if (p.elems) { elem = new Uint8Array(I.ne); for (const g of p.elems) elem[g2e(g)] = 1; }
    else if (p.facets && p.facets.length) { elem = new Uint8Array(I.ne); for (const l of p.facets) for (const g of l.elem) elem[g2e(g)] = 1; }
    for (const b of I.blocks) for (let e = 0; e < b.ne; e++) {
      const on = !elem || elem[b.e0 + e]; let any = 0;
      for (let a = 0; a < b.npe; a++) { const hit = on && node[b.conn[e * b.npe + a]]; any |= hit ? 1 : 0; if (f.kind === 'elemnode' && !hit) blank(b.en0 + e * b.npe + a); }
      if (f.kind === 'elem' && !any) blank(b.e0 + e);
    }
  }
  function extremes(I, f) {
    let lo = Infinity, hi = -Infinity, il = -1, ih = -1, sl = 0, sh = 0;
    for (const [a, side] of f.bot ? [[f.v, 0], [f.bot, 1]] : [[f.v, 0]]) for (let i = 0; i < a.length; i++) { const x = a[i]; if (x < lo) { lo = x; il = i; sl = side; } if (x > hi) { hi = x; ih = i; sh = side; } }
    const at = (i, side) => {
      if (i < 0) return null;
      const p = [0, 0, 0], site = { node: 'node', elemnode: 'en', elem: 'elem' }[f.kind]; let node = i, r = {};
      if (site === 'en') { const b = enBlock(I, i); node = b.conn[i - b.en0]; r.elem = b.e0 + Math.floor((i - b.en0) / b.npe); }
      if (site === 'elem') { posAt(I, 'elem')(i, p); node = null; r.elem = i; } else { p[0] = I.X[3 * node]; p[1] = I.X[3 * node + 1]; p[2] = I.X[3 * node + 2]; }
      const pi = node != null ? I.own[node] : blockOf(I, i).pi;
      return Object.assign(r, { node, x: p[0], y: p[1], z: p[2], part: I.pids[pi] }, side ? { side: 'bottom' } : {}, f.setAt && !side ? { set: f.setAt[i] } : {});
    };
    f.min = il < 0 ? NaN : lo; f.max = ih < 0 ? NaN : hi; f.minAt = at(il, sl); f.maxAt = at(ih, sh);
    return f;
  }
  /* arrows for a vector or principal-stress result, thinned to about `n` evenly picked nodes: {p, d:[...], s:[...]} */
  post.vectors = function (doc, geom, mesh, result, what, opts) {
    const o = Object.assign({ n: 2000 }, opts), f = post.field(doc, geom, mesh, result, what, o), nn = mesh.nn, sets = f.prin ? f.prin.d : [f.vec]; if (!sets[0]) TR.fail('This result has no direction to draw.');
    /* one node per cell of a grid keeps the arrows spread out instead of bunched where the mesh is fine */
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; const X = mesh.X;
    for (let i = 0; i < nn; i++) for (let c = 0; c < 3; c++) { const x = X[3 * i + c]; if (x < lo[c]) lo[c] = x; if (x > hi[c]) hi[c] = x; }
    const d = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1, on = post.surfaceNodes(mesh), seen = new Set(), pick = [], h = d / Math.max(4, Math.sqrt(o.n / 2));
    for (let i = 0; i < nn; i++) { if (f.kind === 'node' && f.v[i] !== f.v[i]) continue; if (!o.inside && !on[i]) continue; const k = [0, 1, 2].map((c) => Math.floor((X[3 * i + c] - lo[c]) / h)).join(); if (!seen.has(k)) { seen.add(k); pick.push(i); } }
    const p = new Float32Array(3 * pick.length), dir = sets.map(() => new Float32Array(3 * pick.length)), s = sets.map(() => new Float32Array(pick.length));
    pick.forEach((n, i) => { for (let c = 0; c < 3; c++) { p[3 * i + c] = X[3 * n + c]; sets.forEach((v, q) => (dir[q][3 * i + c] = v[3 * n + c])); } sets.forEach((v, q) => (s[q][i] = f.prin ? f.prin.s[q][n] : Math.hypot(v[3 * n], v[3 * n + 1], v[3 * n + 2]))); });
    return { p, d: dir, s, node: Int32Array.from(pick), label: f.label, q: f.q };
  };
  /* averaged stress tensor at one node: [xx yy zz xy yz xz]. o: {set, side:'bottom', cs} */
  post.stressAt = function (doc, geom, mesh, result, node, o) {
    o = o || {}; const P = patch(mesh, [node]), R = P.result(result), C = ctx(doc, geom, P.mesh, R), p = pickSets(result, o.set), n = P.to.get(node), t = tensorNow(C, p.fold ? result.sets.length - 1 : p.list[0], 'sig', 'slot', o.side === 'bottom' ? -1 : 1, o), v = Array.from(t.subarray(6 * n, 6 * n + 6)), cs = csOf(C, o.cs);
    if (cs) { const L = new Float64Array(9); axesAt(cs, [mesh.X[3 * node], mesh.X[3 * node + 1], mesh.X[3 * node + 2]], L); turn(L, v, 0, v, 0, 1); }
    return v;
  };
  post.surfaceNodes = (mesh) => { const on = new Uint8Array(mesh.nn); let any = false; for (const k in mesh.facets) for (const g of mesh.facets[k].list) { any = true; for (const n of g.conn) on[n] = 1; } for (const b of mesh.blocks) if (TR.ET[b.type].dim < 3) { any = true; for (const n of b.conn) on[n] = 1; } if (!any) on.fill(1); return on; };

  /* ================= finding elements ================= */
  /* a uniform grid over element boxes; each cell lists the elements whose box touches it */
  function locator(mesh) {
    const I = info(mesh);
    if (I.loc) return I.loc;
    const X = I.X, box = new Float32Array(6 * I.ne), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; let span = 0;
    for (const b of I.blocks) for (let e = 0; e < b.ne; e++) {
      const w = 6 * (b.e0 + e), l = [Infinity, Infinity, Infinity], h = [-Infinity, -Infinity, -Infinity];
      for (let a = 0; a < b.npe; a++) { const n = 3 * b.conn[e * b.npe + a]; for (let c = 0; c < 3; c++) { const x = X[n + c]; if (x < l[c]) l[c] = x; if (x > h[c]) h[c] = x; } }
      const pad = 0.05 * Math.max(h[0] - l[0], h[1] - l[1], h[2] - l[2]); // curved sides can bulge past the nodes
      for (let c = 0; c < 3; c++) { box[w + c] = l[c] - pad; box[w + 3 + c] = h[c] + pad; lo[c] = Math.min(lo[c], l[c] - pad); hi[c] = Math.max(hi[c], h[c] + pad); }
      span += Math.max(h[0] - l[0], h[1] - l[1], h[2] - l[2]);
    }
    const big = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1; let h = Math.max(span / Math.max(1, I.ne), big / 400);
    const dim = (s) => [0, 1, 2].map((c) => Math.max(1, Math.ceil((hi[c] - lo[c]) / s)));
    let n = dim(h); while (n[0] * n[1] * n[2] > 4 * I.ne + 4096) { h *= 1.3; n = dim(h); }
    const cell = (x, c) => Math.max(0, Math.min(n[c] - 1, Math.floor((x - lo[c]) / h))), nc = n[0] * n[1] * n[2], ptr = new Int32Array(nc + 1);
    const each = (fn) => { for (let e = 0; e < I.ne; e++) { const w = 6 * e, a = [0, 1, 2].map((c) => cell(box[w + c], c)), z = [0, 1, 2].map((c) => cell(box[w + 3 + c], c)); for (let k = a[2]; k <= z[2]; k++) for (let j = a[1]; j <= z[1]; j++) for (let i = a[0]; i <= z[0]; i++) fn(i + n[0] * (j + n[1] * k), e); } };
    each((c) => ptr[c + 1]++); for (let i = 0; i < nc; i++) ptr[i + 1] += ptr[i];
    const at = ptr.slice(0, nc), list = new Int32Array(ptr[nc]); each((c, e) => (list[at[c]++] = e));
    return (I.loc = { I, box, lo, hi, h, n, ptr, list, cell });
  }
  const NN = new Float64Array(20), DN = new Float64Array(60);
  /* natural coordinates pulled back into the element. Conventions of TR.el.shape: tets and triangles r,s,t >= 0 with sum <= 1; hexes and quads
     -1..1; wedges a triangle in r,s and -1..1 in t; pyramids |r|,|s| <= 1-t, 0 <= t <= 1; beams -1..1 */
  function clamp(type, q) {
    let { r, s, t } = q; const c1 = (x) => Math.max(-1, Math.min(1, x)), k = type.slice(0, 3), tri = () => { r = Math.max(0, r); s = Math.max(0, s); const m = r + s; if (m > 1) { r /= m; s /= m; } };
    if (k === 'tet') { r = Math.max(0, r); s = Math.max(0, s); t = Math.max(0, t); const m = r + s + t; if (m > 1) { r /= m; s /= m; t /= m; } }
    else if (k === 'hex') { r = c1(r); s = c1(s); t = c1(t); }
    else if (k === 'wed') { tri(); t = c1(t); }
    else if (k === 'pyr') { t = Math.max(0, Math.min(1, t)); r = Math.max(t - 1, Math.min(1 - t, r)); s = Math.max(t - 1, Math.min(1 - t, s)); }
    else if (k === 'tri' || type === 'shl3') { tri(); t = 0; } else if (k === 'qua' || type === 'shl4') { r = c1(r); s = c1(s); t = 0; } else { r = c1(r); s = t = 0; }
    return [r, s, t];
  }
  const nodesOf = (I, b, e, xe) => { for (let a = 0, k = e * b.npe; a < b.npe; a++) { const n = 3 * b.conn[k + a]; xe[3 * a] = I.X[n]; xe[3 * a + 1] = I.X[n + 1]; xe[3 * a + 2] = I.X[n + 2]; } return xe; };
  /* the element at p, or the closest one: {b, e, N, inside, dist, x}. parts: limit to these part ids */
  function find(mesh, p, parts) {
    const G = locator(mesh), I = G.I, xe = new Float64Array(60); let best = null;
    const tryOne = (g) => {
      const b = blockOf(I, g), e = g - b.e0; if (parts && !parts.includes(b.part)) return false;
      nodesOf(I, b, e, xe); let q = null;
      if (b.beam) { const d = [xe[3] - xe[0], xe[4] - xe[1], xe[5] - xe[2]], l = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1; q = { r: (2 * (d[0] * (p[0] - xe[0]) + d[1] * (p[1] - xe[1]) + d[2] * (p[2] - xe[2]))) / l - 1, s: 0, t: 0 }; }
      else q = TR.el.locate(b.type, xe.subarray(0, 3 * b.npe), p);
      if (!q || q.r !== q.r) return false;
      const [r, s, t] = q.inside && b.solid ? [q.r, q.s, q.t] : clamp(b.type, q);
      if (b.beam) { NN[0] = (1 - r) / 2; NN[1] = (1 + r) / 2; } else TR.el.shape(b.type, r, s, t, NN, DN);
      const x = [0, 0, 0]; for (let a = 0; a < b.npe; a++) for (let c = 0; c < 3; c++) x[c] += NN[a] * xe[3 * a + c];
      const dist = Math.hypot(x[0] - p[0], x[1] - p[1], x[2] - p[2]), inside = b.solid ? !!q.inside : false;
      if (!best || (inside && !best.inside) || (inside === best.inside && dist < best.dist)) best = { b, e, N: Float64Array.from(NN.subarray(0, b.npe)), inside, dist, x };
      return inside;
    };
    let out = false; for (let c = 0; c < 3; c++) if (p[c] < G.lo[c] || p[c] > G.hi[c]) out = true;
    if (!out) {
      const c = G.cell(p[0], 0) + G.n[0] * (G.cell(p[1], 1) + G.n[1] * G.cell(p[2], 2));
      for (let k = G.ptr[c]; k < G.ptr[c + 1]; k++) { const g = G.list[k], w = 6 * g; if (p[0] >= G.box[w] && p[0] <= G.box[w + 3] && p[1] >= G.box[w + 1] && p[1] <= G.box[w + 4] && p[2] >= G.box[w + 2] && p[2] <= G.box[w + 5] && tryOne(g)) return best; }
    }
    /* not inside anything: the elements around the closest node, plus theirs, hold the closest point */
    const A = touch(I); let near = -1, d2 = Infinity; const X = I.X;
    for (let i = 0; i < I.nn; i++) { const x = X[3 * i] - p[0], y = X[3 * i + 1] - p[1], z = X[3 * i + 2] - p[2], d = x * x + y * y + z * z; if (d < d2 && A.ptr[i + 1] > A.ptr[i] && (!parts || parts.includes(I.pids[I.own[i]]))) { d2 = d; near = i; } }
    if (near < 0) return best;
    const seen = new Set(), ring = new Set([near]);
    for (let k = A.ptr[near]; k < A.ptr[near + 1]; k++) { const b = enBlock(I, A.en[k]), e = Math.floor((A.en[k] - b.en0) / b.npe); for (let a = 0; a < b.npe; a++) ring.add(b.conn[e * b.npe + a]); }
    for (const n of ring) for (let k = A.ptr[n]; k < A.ptr[n + 1]; k++) { const b = enBlock(I, A.en[k]), g = b.e0 + Math.floor((A.en[k] - b.en0) / b.npe); if (!seen.has(g)) { seen.add(g); if (tryOne(g)) return best; } }
    return best;
  }
  post.find = find;
  post.nearestNode = (mesh, p) => { let k = -1, m = Infinity; const X = mesh.X; for (let i = 0; i < mesh.nn; i++) { const d = sq(X[3 * i] - p[0]) + sq(X[3 * i + 1] - p[1]) + sq(X[3 * i + 2] - p[2]); if (d < m) { m = d; k = i; } } return { node: k, dist: Math.sqrt(m) }; };
  /* is a hit good enough to count as on the model? half the element's size for solids (curved faces are a little proud), the thickness for sheets and beams */
  const slack = (C, h) => { const b = h.b, X = C.I.X, k = h.e * b.npe, n = 3 * b.conn[k], m = 3 * b.conn[k + 1], l = Math.hypot(X[n] - X[m], X[n + 1] - X[m + 1], X[n + 2] - X[m + 2]); return b.solid ? 0.1 * l : 0.5 * l; };
  const sample = (f, h, bot) => { // interpolated value of a field at a hit
    const { b, e, N } = h, v = bot ? f.bot : f.v, k = e * b.npe; if (f.kind === 'elem') return v[b.e0 + e];
    let s = 0; for (let a = 0; a < b.npe; a++) if (N[a]) s += N[a] * (f.kind === 'node' ? v[b.conn[k + a]] : v[b.en0 + k + a]); return s;
  };
  const worse = (f, a, b) => (b === undefined || b !== b ? a : a !== a ? b : f.low ? Math.min(a, b) : Math.abs(b) > Math.abs(a) ? b : a);
  const sampleBoth = (f, h) => worse(f, sample(f, h), f.bot ? sample(f, h, true) : undefined);

  /* the piece of a mesh around some nodes, with results cut to match, so that a probe or a history costs only its own elements */
  function patch(mesh, nodes) {
    const I = info(mesh), A = touch(I), pick = new Map();
    for (const n of nodes) for (let k = A.ptr[n]; k < A.ptr[n + 1]; k++) { const b = enBlock(I, A.en[k]), e = Math.floor((A.en[k] - b.en0) / b.npe); let s = pick.get(b.i); if (!s) pick.set(b.i, (s = new Set())); s.add(e); }
    const to = new Map(), from = [], en = [], el = [], blocks = []; let e0 = 0;
    for (const [i, s] of [...pick].sort((a, b) => a[0] - b[0])) {
      const b = I.blocks[i], conn = new Int32Array(s.size * b.npe); let w = 0;
      for (const e of [...s].sort((a, c) => a - c)) { el.push(b.e0 + e); for (let a = 0; a < b.npe; a++) { const n = b.conn[e * b.npe + a]; let m = to.get(n); if (m === undefined) { m = from.length; to.set(n, m); from.push(n); } conn[w++] = m; en.push(b.en0 + e * b.npe + a); } }
      blocks.push(Object.assign({}, mesh.blocks[i], { ne: s.size, conn, e0 })); e0 += s.size;
    }
    const X = new Float64Array(3 * from.length); from.forEach((n, i) => { for (let c = 0; c < 3; c++) X[3 * i + c] = mesh.X[3 * n + c]; });
    const sub = { nn: from.length, X, blocks, facets: {}, lines: {}, points: {}, partNodes: {}, h: mesh.h || {}, stats: {}, warnings: [] };
    const cut = (a, m, list) => { if (!a || !a.length) return a; const o = new a.constructor(m * list.length); for (let i = 0; i < list.length; i++) for (let c = 0; c < m; c++) o[m * i + c] = a[m * list[i] + c]; return o; };
    const byNode = ['u', 'rot', 'v', 'a', 'ui', 'roti', 'vi', 'ai'], byEn = ['sig', 'eps', 'sigi', 'epsi', 'sigBot', 'epsBot', 'sigMid', 'epsMid'];
    const setOf = (s) => {
      const o = {}, lazy = (k, make) => { let v, done = false; Object.defineProperty(o, k, { enumerable: true, get() { if (!done) { v = make(s[k]); done = true; } return v; } }); }; // some solvers build stress only when it is read
      const any = (a) => (!a ? a : a.length === I.nen ? cut(a, 1, en) : a.length === I.nn ? cut(a, 1, from) : a.length === I.ne ? cut(a, 1, el) : null);
      for (const k in s) if (byNode.includes(k)) lazy(k, (a) => cut(a, 3, from)); else if (byEn.includes(k)) lazy(k, (a) => (a && a.length === 6 * I.nen ? cut(a, 6, en) : null)); else if (k === 'T') lazy(k, (a) => cut(a, 1, from)); else if (k === 'epeq' || k === 'svm') lazy(k, any); else if (k === 'dens' || k === 'alive') lazy(k, (a) => cut(a, 1, el)); else if (k === 'q') lazy(k, (a) => (a && a.length === 3 * I.nn ? cut(a, 3, from) : null)); else if (k !== 'contact' && k !== 'react') o[k] = s[k];
      return o;
    };
    return { mesh: sub, to, from, el, result: (r) => { const done = []; return Object.assign({}, r, { sets: new Proxy(r.sets, { get: (t, k) => (typeof k === 'string' && /^\d+$/.test(k) ? done[k] || (done[k] = setOf(t[k])) : k === 'findIndex' || k === 'length' ? (typeof t[k] === 'function' ? t[k].bind(t) : t[k]) : t[k]) }) }); } };
  }
  const local = (name) => !/^(c|err|rho|b)\b/.test(name); // these need the whole model

  /* evaluates a field at some nodes only. fn(f, map) gets the small field and old node -> small node */
  function around(doc, geom, mesh, result, name, o, nodes) {
    const O = Object.assign({}, o, { scope: null });
    if (!local(name) || nodes.length > mesh.nn / 4) return { f: post.field(doc, geom, mesh, result, name, O), at: (n) => n, mesh };
    const P = patch(mesh, nodes), R = P.result(result);
    return { f: post.field(doc, geom, P.mesh, R, name, O), at: (n) => P.to.get(n), mesh: P.mesh, P, R };
  }

  /* value at a point. o: {p, field, set, cs, part} -> {v, q, label, at, u, node, part, elem, inside, dist}; v is NaN when the point is off the model */
  post.probe = function (doc, geom, mesh, result, what, opts) {
    let [, o] = merge(what && what.p ? what : null, Object.assign({}, what && !what.p && typeof what === 'object' ? what : {}, opts, typeof what === 'string' ? { field: what } : {}));
    if (!o.p) TR.fail('Pick a point for the probe.');
    const h = find(mesh, o.p, o.part ? [o.part] : null), C = ctx(doc, geom, mesh, result); if (!h) TR.fail('There is no mesh to probe.');
    const b = h.b, k = h.e * b.npe, nodes = Array.from(b.conn.subarray(k, k + b.npe)), name = o.field || 'u.sum', a = around(doc, geom, mesh, result, name, o, nodes), on = h.inside || h.dist <= slack(C, h);
    const hit = a.P ? { b: null, e: 0, N: h.N } : h; let v;
    if (a.P) { const J = info(a.mesh), g = a.P.el.indexOf(b.e0 + h.e); hit.b = blockOf(J, g); hit.e = g - hit.b.e0; }
    v = on ? sampleBoth(a.f, hit) : NaN;
    let near = 0; for (let i = 1; i < b.nc; i++) if (h.N[i] > h.N[near]) near = i;
    const s = result.sets[pickSets(result, o.set).fold ? result.sets.length - 1 : pickSets(result, o.set).list[0]], u = s.u ? [0, 1, 2].map((c) => nodes.reduce((t, n, i) => t + h.N[i] * s.u[3 * n + c], 0)) : null;
    const r = { v, q: a.f.q, label: a.f.label, name, at: h.x, u, node: nodes[near], part: b.part, elem: b.e0 + h.e, inside: on, dist: h.dist, setLabel: a.f.setLabel, notes: a.f.notes };
    if (a.f.vec && on) r.vec = [0, 1, 2].map((c) => nodes.reduce((t, n, i) => t + h.N[i] * a.f.vec[3 * a.at(n) + c], 0));
    return r;
  };

  /* ================= paths ================= */
  /* o: {a, b, n, field, set, cs, linear} -> {s:[distance], p:[[x,y,z]], v:[value], q, label, part:[id|null], lin?}. v is NaN where the line leaves the model */
  post.path = function (doc, geom, mesh, result, what, opts) {
    const [, o] = merge(what && typeof what === 'object' ? what : null, opts), a = o.a, b = o.b, name = o.field || 's.vm'; if (!a || !b) TR.fail('A path needs a start and an end.');
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); if (!(len > 0)) TR.fail('The path starts and ends at the same point.', 'Move one of them.');
    let n = Math.max(2, Math.round(o.n || 49)); if (o.linear) n = Math.max(n, 21); if (o.linear && n % 2 === 0) n++; // Simpson's rule wants an even number of steps
    const C = ctx(doc, geom, mesh, result), hits = [], nodes = new Set(), p = [];
    for (let i = 0; i < n; i++) {
      const x = [0, 1, 2].map((c) => a[c] + ((b[c] - a[c]) * i) / (n - 1)), h = find(mesh, x, o.parts); p.push(x);
      hits.push(h && (h.inside || h.dist <= slack(C, h)) ? h : null); if (hits[i]) for (let k = 0; k < h.b.npe; k++) nodes.add(h.b.conn[h.e * h.b.npe + k]);
    }
    if (!nodes.size) TR.fail('The path doesn’t touch the model.', 'Check its start and end.');
    const list = [...nodes], R = around(doc, geom, mesh, result, name, o, list), J = R.P ? info(R.mesh) : C.I, where = R.P ? new Map(R.P.el.map((g, i) => [g, i])) : null;
    const move = (h) => { if (!h || !R.P) return h; const g = where.get(h.b.e0 + h.e), q = blockOf(J, g); return { b: q, e: g - q.e0, N: h.N }; }, small = hits.map(move);
    const out = { s: Float64Array.from({ length: n }, (_, i) => (len * i) / (n - 1)), p, v: Float64Array.from(small, (h) => (h ? sampleBoth(R.f, h) : NaN)), q: R.f.q, label: R.f.label, name, len, part: hits.map((h) => (h ? h.b.part : null)), setLabel: R.f.setLabel, notes: R.f.notes, gaps: hits.some((h) => !h) };
    if (o.linear) {
      const inside = hits.map((h, i) => (h ? i : -1)).filter((i) => i >= 0), whole = !out.gaps;
      if (!whole && inside.length < n - 2) TR.fail('The path leaves the wall it should cross.', 'Put its start and end on the two faces of one wall.');
      /* tensor along the path from the same averaged nodal stress the contour shows */
      const C2 = R.P ? ctx(doc, geom, R.mesh, R.R) : C, P = pickSets(result, o.set), si = P.fold ? result.sets.length - 1 : P.list[0], t = tensorNow(C2, si, 'sig', 'slot', 1, o), L = new Float64Array(9), cs = csOf(C, o.cs);
      const T = small.map((h, i) => {
        const v = new Float64Array(6), q = h || small[i ? i - 1 : 1]; if (!q) return v;
        for (let k = 0; k < q.b.npe; k++) { const e = q.e * q.b.npe + k, w = 6 * (J.slot ? J.slot[q.b.en0 + e] : q.b.conn[e]); for (let c = 0; c < 6; c++) v[c] += q.N[k] * t[w + c]; }
        if (cs) { axesAt(cs, p[i], L); turn(L, v, 0, v, 0, 1); }
        return v;
      });
      out.lin = post.linearize(len, T);
    }
    return out;
  };
  /* stress through a wall, sampled at an odd number of even steps, split into
       membrane  mean over the thickness;  bending  6/t^2 int s (t/2 - x) dx at the start, the opposite at the end;  peak  what is left.
     -> {len, membrane, bendA, bendB, mbA, mbB, peakA, peakB, totalA, totalB : {t:[6], vm, int, p:[3]}, mbMid, table:[...rows], series:{s, membrane, bending, mb, peak, total} equivalent stress along the wall} */
  post.linearize = function (len, T) {
    const n = T.length, h = 1 / (n - 1), M = new Float64Array(6), B = new Float64Array(6);
    if (n < 3 || n % 2 === 0) TR.fail('Linearizing needs an odd number of points.');
    for (let i = 0; i < n; i++) { const w = ((i === 0 || i === n - 1 ? 1 : i % 2 ? 4 : 2) * h) / 3, x = i * h; for (let c = 0; c < 6; c++) { M[c] += w * T[i][c]; B[c] += 6 * w * T[i][c] * (0.5 - x); } }
    const pack = (f) => { const t = Array.from({ length: 6 }, (_, c) => f(c)), p = post.prin(t); return { t, vm: post.vm(t), int: p[0] - p[2], p }; }, Z = n - 1;
    const r = { len, membrane: pack((c) => M[c]), bendA: pack((c) => B[c]), bendB: pack((c) => -B[c]), mbA: pack((c) => M[c] + B[c]), mbMid: pack((c) => M[c]), mbB: pack((c) => M[c] - B[c]), peakA: pack((c) => T[0][c] - M[c] - B[c]), peakB: pack((c) => T[Z][c] - M[c] + B[c]), totalA: pack((c) => T[0][c]), totalB: pack((c) => T[Z][c]) };
    const row = (g) => Float64Array.from({ length: n }, (_, i) => { const k = 1 - 2 * i * h; return post.vm(Array.from({ length: 6 }, (_, c) => g(i, c, k))); });
    r.series = { s: Float64Array.from({ length: n }, (_, i) => len * i * h), membrane: row((i, c) => M[c]), bending: row((i, c, k) => k * B[c]), mb: row((i, c, k) => M[c] + k * B[c]), peak: row((i, c, k) => T[i][c] - M[c] - k * B[c]), total: row((i, c) => T[i][c]) };
    r.table = [['Membrane', r.membrane, r.membrane], ['Bending', r.bendA, r.bendB], ['Membrane + bending', r.mbA, r.mbB], ['Peak', r.peakA, r.peakB], ['Total', r.totalA, r.totalB]].map(([label, a, b]) => ({ label, a: a.vm, b: b.vm, intA: a.int, intB: b.int }));
    return r;
  };

  /* ================= over time and frequency ================= */
  const stat = (how, f, at, nodes) => { let s = 0, n = 0, m = how === 'min' ? Infinity : -Infinity; for (const k of nodes) for (const a of f.bot ? [f.v, f.bot] : [f.v]) { const x = a[at(k)]; if (x !== x || x === undefined) continue; n++; s += x; if (how === 'min' ? x < m : x > m) m = x; } return n ? (how === 'avg' ? s / n : m) : NaN; };
  /* o: {scope | p, field, stat:'max'|'avg'|'min', cs} -> {x, y, xq, q, label, labels} over every set */
  post.history = function (doc, geom, mesh, result, what, opts) {
    const [, o] = merge(what && typeof what === 'object' ? what : null, Object.assign({}, opts, typeof what === 'string' ? { field: what } : {})), name = o.field || 'u.sum', x = [], y = [], labels = [], how = o.stat || 'max';
    ctx(doc, geom, mesh, result);
    let nodes = null, hit = null;
    if (o.p) { hit = find(mesh, o.p); nodes = Array.from(hit.b.conn.subarray(hit.e * hit.b.npe, (hit.e + 1) * hit.b.npe)); }
    else nodes = o.scope && o.scope.kind !== 'all' ? Array.from(TR.mesh.pick(doc, geom, mesh, o.scope).nodes) : Array.from({ length: mesh.nn }, (_, i) => i);
    if (!nodes.length) TR.fail('Nothing is picked for the history.', 'Pick a face, edge or point.');
    const small = local(name) && nodes.length <= mesh.nn / 4, P = small ? patch(mesh, nodes) : null, R = P ? P.result(result) : result, M = P ? P.mesh : mesh, at = P ? (n) => P.to.get(n) : (n) => n; let q = 'none', label = name; const notes = [];
    let he = null; if (hit) { const J = info(M), g = P ? P.el.indexOf(hit.b.e0 + hit.e) : hit.b.e0 + hit.e, b = blockOf(J, g); he = { b, e: g - b.e0, N: hit.N }; }
    /* stress of a big model worked out again for hundreds of times would take minutes: then only some of the sets are read */
    const N = result.sets.length, heavy = /^(s|e|sf|fat|w|=|err)/.test(name) && !result.sets[N - 1].sig ? info(M).nen * N : 0, every = o.every || Math.max(1, Math.ceil(heavy / 1.5e7)); if (every > 1) notes.push('Only every ' + every + 'th result was read.');
    result.sets.forEach((s, i) => {
      if (i % every && i !== N - 1) return;
      let f; try { f = post.field(doc, geom, M, R, name, Object.assign({}, o, { set: i, scope: null })); } catch (e) { if (i === 0 && N > 1 && e.plain) return; throw e; } // the starting state may lack velocity or stress
      q = f.q; label = f.label; for (const t of f.notes) if (!notes.includes(t)) notes.push(t); labels.push(s.label);
      x.push(s.t != null ? s.t : s.freq != null ? s.freq : s.factor != null ? s.factor : i + 1);
      let v; if (he) v = sampleBoth(f, he); else if (f.kind === 'node') v = stat(how, f, at, nodes);
      else { const J = info(M), on = new Set(nodes.map(at)), list = []; for (const b of J.blocks) if (f.kind === 'elem') { for (let e = 0; e < b.ne; e++) for (let a = 0; a < b.npe; a++) if (on.has(b.conn[e * b.npe + a])) { list.push(b.e0 + e); break; } } else for (let k = 0; k < b.conn.length; k++) if (on.has(b.conn[k])) list.push(b.en0 + k); v = stat(how, f, (n) => n, list); }
      y.push(v);
    });
    return { x, y, q, label, labels, xq: result.sets[0].t != null ? 'time' : result.sets[0].freq != null ? 'freq' : 'none', stat: how, notes };
  };

  /* o: {scope, field:'u'|'v'|'a'|'s', comp, stat:'avg'|'max', cs} -> {f, amp, phase (rad), re, im, q, label, peak:{f, amp}}.
     Random vibration instead gives the response PSD the solver stored: {f, psd, rms} */
  post.freqResponse = function (doc, geom, mesh, result, what, opts) {
    const [, o] = merge(what && typeof what === 'object' ? what : null, opts), k = String(o.field || 'u')[0], comp = o.comp || 'x', nodes = o.scope && o.scope.kind !== 'all' ? TR.mesh.pick(doc, geom, mesh, o.scope).nodes : Int32Array.from({ length: mesh.nn }, (_, i) => i);
    if (!nodes.length) TR.fail('Nothing is picked for the response.', 'Pick a face, edge or point.');
    const q = { u: 'length', v: 'velocity', a: 'accel', s: 'stress' }[k];
    if (result.type === 'random') { const fn = result.rpsd || (result.curve && result.curve.rpsd); if (typeof fn !== 'function') TR.fail('This random vibration result kept no response curve.'); return Object.assign({ q, label: 'Response PSD' }, fn.call(result, { nodes, field: k, comp, stat: o.stat || 'avg' })); }
    if (!result.sets.some((s) => s.ui)) TR.fail('A frequency response needs a harmonic result.');
    const cs = csOf(C0(doc), o.cs), c = COMP[comp], L = new Float64Array(9), out = { f: [], amp: [], phase: [], re: [], im: [], q, label: { u: 'Deformation ', v: 'Velocity ', a: 'Acceleration ', s: 'Equivalent stress' }[k] + (k === 's' ? '' : comp.toUpperCase()) };
    let P = null, R = null; if (k === 's') { P = nodes.length <= mesh.nn / 4 ? patch(mesh, nodes) : null; R = P ? P.result(result) : result; }
    result.sets.forEach((s, i) => {
      out.f.push(s.freq);
      if (k === 's') { const f = post.field(doc, geom, P ? P.mesh : mesh, R, 's.vm', { set: i }), v = stat(o.stat || 'avg', f, P ? (n) => P.to.get(n) : (n) => n, nodes); out.amp.push(v); out.re.push(v); out.im.push(0); out.phase.push(NaN); return; }
      const w = 2 * Math.PI * s.freq, ui = s.ui || new Float64Array(s.u.length); let A = 0, B = 0, m = -1;
      for (const n of nodes) {
        const j = 3 * n; let a, b; if (cs) { axesAt(cs, [mesh.X[j], mesh.X[j + 1], mesh.X[j + 2]], L); a = L[3 * c] * s.u[j] + L[3 * c + 1] * s.u[j + 1] + L[3 * c + 2] * s.u[j + 2]; b = L[3 * c] * ui[j] + L[3 * c + 1] * ui[j + 1] + L[3 * c + 2] * ui[j + 2]; } else { a = s.u[j + c]; b = ui[j + c]; }
        if (o.stat === 'max') { const h = Math.hypot(a, b); if (h > m) { m = h; A = a; B = b; } } else { A += a / nodes.length; B += b / nodes.length; }
      }
      if (k === 'v') [A, B] = [-w * B, w * A]; else if (k === 'a') { A *= -w * w; B *= -w * w; }
      out.re.push(A); out.im.push(B); out.amp.push(Math.hypot(A, B)); out.phase.push(Math.atan2(B, A));
    });
    let m = 0; out.amp.forEach((v, i) => { if (v > out.amp[m]) m = i; }); out.peak = { f: out.f[m], amp: out.amp[m] };
    return out;
  };
  const C0 = (doc) => ({ doc });

  /* ================= reactions and balance ================= */
  const loadsOf = (doc, result) => { const a = (doc.analyses || []).find((q) => q.id === result.analysis); return a ? a.loads.filter((l) => !l.off) : []; };
  /* one support: o {load, set} -> {F, M, sum, Q, q, name} */
  post.reaction = function (doc, geom, mesh, result, what, opts) {
    const [, o] = merge(what && typeof what === 'object' ? what : null, Object.assign({}, opts, typeof what === 'string' ? { load: what } : {})), i = pickSets(result, o.set), s = result.sets[i.fold ? result.sets.length - 1 : i.list[0]], r = (s.react || {})[o.load], l = loadsOf(doc, result).find((q) => q.id === o.load);
    if (!o.load) TR.fail('Pick the support to read.'); if (!r) TR.fail('“' + (l ? l.name : o.load) + '” has no reaction in this result.', 'Pick a support that was active when this was solved.');
    if (r.Q !== undefined) return { Q: r.Q, sum: r.Q, q: 'heatFlow', name: l && l.name, setLabel: s.label };
    const F = Array.from(r.F || [0, 0, 0]), M = Array.from(r.M || [0, 0, 0]), moment = o.kind === 'momentR', out = { F, M, sum: Math.hypot(...(moment ? M : F)), q: moment ? 'moment' : 'force', name: l && l.name, setLabel: s.label };
    if (r.Fi) { out.Fi = Array.from(r.Fi); out.sum = Math.sqrt(ampSq(F, out.Fi)); } if (r.Mi) { out.Mi = Array.from(r.Mi); if (moment) out.sum = Math.sqrt(ampSq(M, out.Mi)); }
    return out;
  };
  const ampSq = (a, b) => { const A = TR.v3.dot(a, a), B = TR.v3.dot(b, b), D = TR.v3.dot(a, b); return (A + B) / 2 + Math.sqrt(sq((A - B) / 2) + D * D); };
  const SUPPORTS = new Set(['fixed', 'disp', 'remoteDisp', 'frictionless', 'compOnly', 'cylSup', 'elasticSup', 'simpleSup', 'fixedRot']);
  /* all of them, and whether they add up: {rows:[{id, name, kind, F, M|Q}], total, applied, gap (share of the load left over), ok} */
  post.reactions = function (doc, geom, mesh, result, opts) {
    const i = pickSets(result, (opts || {}).set), s = result.sets[i.fold ? result.sets.length - 1 : i.list[0]], loads = loadsOf(doc, result), rows = [], heat = /^thermal/.test(result.type), total = [0, 0, 0]; let Q = 0, big = 0;
    for (const id in s.react || {}) {
      const r = s.react[id], l = loads.find((q) => q.id === id) || (doc.connections || []).find((q) => q.id === id), row = { id, name: l ? l.name : id, kind: l ? l.kind : '' };
      if (r.Q !== undefined) { row.Q = r.Q; Q += r.Q; big += Math.abs(r.Q) / 2; } else { row.F = Array.from(r.F || [0, 0, 0]); row.M = Array.from(r.M || [0, 0, 0]); if (!l || SUPPORTS.has(l.kind)) for (let c = 0; c < 3; c++) total[c] += row.F[c]; big = Math.max(big, Math.hypot(...row.F)); }
      rows.push(row);
    }
    const out = { rows, setLabel: s.label };
    if (heat) { out.total = Q; out.gap = big ? Math.abs(Q) / big : 0; out.ok = result.type === 'thermalT' || out.gap < 0.01; return out; }
    out.total = total;
    if (result.type === 'static') {
      /* the solver knows pressure that turned with the surface; for other sets it is worked out from the loads */
      const b = s === result.sets[result.sets.length - 1] && result.stats && result.stats.balance; out.applied = b && b.applied ? Array.from(b.applied) : post.applied(doc, geom, mesh, result, s.t); const d = Math.hypot(...total.map((x, c) => x + out.applied[c])), size = Math.max(Math.hypot(...out.applied), big, b && b.scale ? 1e-3 * b.scale : 0); // loads that cancel are judged against their own size
      out.gap = size > 0 ? d / size : 0; out.ok = out.gap < 0.01;
    }
    return out;
  };
  /* mass, centre of every element: 4 numbers each */
  function masses(C) {
    return keep(C.mesh, 'mass' + C.sig + JSON.stringify(C.parts.map((p) => [p.mat.rho, p.part.dims])), () => {
      const I = C.I, out = new Float64Array(4 * I.ne);
      for (const b of I.blocks) {
        const p = C.parts[b.pi], rho = p.mat.rho || 0, th = p.part.thick || 1, xe = new Float64Array(3 * 27), T = b.beam ? null : template(b.type), m = T ? T.k : 0, A = b.beam ? (TR.mat && TR.mat.section ? TR.mat.section(p.part).A : 0) : 0;
        for (let e = 0; e < b.ne; e++) {
          nodesOf(I, b, e, xe); const w = 4 * (b.e0 + e);
          if (b.beam) { out[w] = rho * A * Math.hypot(xe[3] - xe[0], xe[4] - xe[1], xe[5] - xe[2]); for (let c = 0; c < 3; c++) out[w + 1 + c] = (xe[c] + xe[3 + c]) / 2; continue; }
          T.fill(xe, 3); let V = 0, x = 0, y = 0, z = 0;
          for (let t = 0; t < T.cells.length; t += m) {
            let cx = 0, cy = 0, cz = 0; for (let a = 0; a < m; a++) { const q = 3 * T.cells[t + a]; cx += xe[q] / m; cy += xe[q + 1] / m; cz += xe[q + 2] / m; }
            const v = simplex(xe, T.cells, t, m) * (m === 4 ? 1 : b.flat === 'axi' ? 2 * Math.PI * cx : b.flat === 'pstrain' ? 1 : th); V += v; x += v * cx; y += v * cy; z += v * cz;
          }
          out[w] = rho * V; out[w + 1] = x / V; out[w + 2] = y / V; out[w + 3] = z / V;
        }
      }
      return out;
    });
  }
  /* mass and centre of the model or some parts */
  post.mass = function (doc, geom, mesh, parts) {
    const C = ctx(doc, geom, mesh, { sets: [{}] }), m = masses(C); let M = 0, x = 0, y = 0, z = 0;
    for (const b of C.I.blocks) if (!parts || parts.includes(b.part)) for (let e = 0; e < b.ne; e++) { const w = 4 * (b.e0 + e); M += m[w]; x += m[w] * m[w + 1]; y += m[w] * m[w + 2]; z += m[w] * m[w + 3]; }
    return { mass: M, c: M ? [x / M, y / M, z / M] : [0, 0, 0] };
  };
  /* total force the loads put on the model at time t, from their definitions. Remote and bearing loads count in full; bolt preload and moments add none */
  post.applied = function (doc, geom, mesh, result, t) {
    const C = ctx(doc, geom, mesh, result), an = C.analysis, F = [0, 0, 0]; if (!an) return F;
    const X = mesh.X, add = (v, k) => { for (let c = 0; c < 3; c++) F[c] += k * v[c]; }, end = result.sets[result.sets.length - 1].t || 1; if (t == null) t = end;
    /* a value that doesn't mention time ramps up over the first step of a static run, the same rule as the solver's */
    const FE = TR.fe || {}, ramp = an.type === 'static' ? Math.min(1, t / (FE.endTimes ? FE.endTimes(an)[0] : 1)) : 1, isC = (v) => (FE.timed ? !FE.timed(v) : TR.isConst(v));
    const facets = (scope, fn) => { const p = TR.mesh.pick(doc, geom, mesh, scope); for (const g of p.facets) {
      const tri = SPLIT[g.type]; if (!tri) continue; const m = g.conn.length / g.n, b = blockOf(C.I, g.elem[0]), rev = false;
      for (let i = 0; i < g.n; i++) for (let k = 0; k < tri.length; k += 3) { const a = 3 * g.conn[i * m + tri[k]], q = 3 * g.conn[i * m + tri[k + 1]], r = 3 * g.conn[i * m + tri[k + 2]], c = [0, 1, 2].map((d) => (X[a + d] + X[q + d] + X[r + d]) / 3), n = TR.v3.cross([X[q] - X[a], X[q + 1] - X[a + 1], X[q + 2] - X[a + 2]], [X[r] - X[a], X[r + 1] - X[a + 1], X[r + 2] - X[a + 2]]).map((v) => v / 2); fn(c, n, b, rev); }
    } return p; };
    const lines = (scope, fn) => { const p = TR.mesh.pick(doc, geom, mesh, scope); for (const l of p.lines) for (let i = 0; i < l.n; i++) for (let k = 0; k < l.npl - 1; k++) { const s = l.npl === 3 ? [0, 2, 1] : [0, 1], a = 3 * l.conn[i * l.npl + s[k]], b = 3 * l.conn[i * l.npl + s[k + 1]]; fn([0, 1, 2].map((d) => (X[a + d] + X[b + d]) / 2), [X[b] - X[a], X[b + 1] - X[a + 1], X[b + 2] - X[a + 2]]); } return p; };
    const vec = (l, p) => { const R = l.cs && l.cs !== 'global' ? TR.csys(doc, l.cs).R : null, k = (v) => (isC(v) ? ramp : 1), w = TR.loadVec(l, t, p); if (l.by === 'comp') { w[0] *= k(l.x); w[1] *= k(l.y); w[2] *= k(l.z); } else for (let c = 0; c < 3; c++) w[c] *= k(l.mag); return R ? TR.mv(R, w) : w; };
    const each = (scope, fn) => { const m = masses(C); let on = null; if (scope && scope.kind !== 'all') on = new Set(TR.mesh.pick(doc, geom, mesh, scope).parts); for (const b of C.I.blocks) if (!on || on.has(b.part)) for (let e = 0; e < b.ne; e++) { const w = 4 * (b.e0 + e); fn(m[w], [m[w + 1], m[w + 2], m[w + 3]]); } };
    for (const l of an.loads) {
      if (l.off) continue;
      const k = l.kind;
      if (k === 'force' || k === 'remoteForce' || k === 'bearing') add(vec(l, [0, 0, 0]), 1);
      else if (k === 'pressure' || k === 'hydro') {
        const val = (c) => { if (k === 'hydro') { const d = TR.v3.unit(l.dir), h = TR.v3.dot(TR.v3.sub(c, l.surf), d); return h > 0 ? l.rho * l.g * h * ramp : 0; } return TR.val(l.p, t, ...c) * (isC(l.p) ? ramp : 1); };
        const p = facets(l.scope, (c, n, b) => { const q = val(c); if (l.dirBy === 'vector') add(TR.v3.unit(l.dir), q * TR.v3.len(n)); else add(n, -q); });
        if (!p.facets.length && p.lines.length) lines(l.scope, (c, d) => { const own = C.parts.find((q) => q.id === p.parts[0]), th = own && own.part.flat === 'axi' ? 2 * Math.PI * c[0] : own && own.part.flat === 'pstrain' ? 1 : (own && own.part.thick) || 1; add([d[1], -d[0], 0], -val(c) * th); });
      } else if (k === 'linePressure') lines(l.scope, (c, d) => add(vec(l, c), TR.v3.len(d)));
      else if (k === 'gravity') each(null, (m) => add(TR.v3.unit(l.dir), m * TR.g0 * ramp));
      else if (k === 'accel') { const a = vec(l, [0, 0, 0]); each(null, (m) => add(a, -m)); } // an accelerating model is pushed back by its own inertia
      else if (k === 'rotvel' || k === 'rotacc') { const w = TR.val(k === 'rotvel' ? l.w : l.a, t) * (isC(k === 'rotvel' ? l.w : l.a) ? ramp : 1), d = TR.v3.unit(l.dir); each(l.scope, (m, c) => { const r = TR.v3.sub(c, l.o); if (k === 'rotvel') add(TR.v3.sub(r, TR.v3.mul(d, TR.v3.dot(r, d))), m * w * w); else add(TR.v3.cross(d, r), -m * w); }); }
    }
    return F;
  };

  /* ================= cutting elements into simplices =================
     Slices and iso surfaces are taken through small tets with linear values. Hexes, wedges and pyramids get helper points in the
     middle of the element and of their four-sided faces, so neighbours cut a shared face the same way and caps close up. */
  const CORNER = { tet4: 'tet4', tet10: 'tet4', hex8: 'hex8', hex20: 'hex8', wedge6: 'wedge6', wedge15: 'wedge6', pyr5: 'pyr5', pyr13: 'pyr5', tri3: 'tri3', tri6: 'tri3', quad4: 'quad4', quad8: 'quad4', shl3: 'tri3', shl4: 'quad4' };
  const templates = {};
  function template(type) {
    if (templates[type]) return templates[type];
    const E = TR.ET[type], n = E.npe, extra = [], add = (w) => { extra.push(w); return n + extra.length - 1; }, faceTris = [];
    const ringOf = (f) => { const c = f.length > 4 ? f.length / 2 : f.length, r = []; for (let i = 0; i < c; i++) { r.push(f[i]); if (f.length > 4) r.push(f[c + i]); } return r; };
    const middle = (f) => { const w = new Float64Array(n); if (f.length === 4) f.forEach((k) => (w[k] = 0.25)); else f.forEach((k, i) => (w[k] = i < 4 ? -0.25 : 0.5)); return add(w); };
    const fan = (f) => { const c = f.length === 6 || f.length === 3 ? -1 : middle(f), r = ringOf(f); if (c < 0) return f.length === 3 ? [f] : [[f[0], f[3], f[5]], [f[3], f[1], f[4]], [f[5], f[4], f[2]], [f[3], f[4], f[5]]]; return r.map((a, i) => [a, r[(i + 1) % r.length], c]); };
    let cells = [], mask, k = 4;
    if (E.dim === 2) {
      k = 3; const loop = Array.from({ length: n }, (_, i) => i); cells = fan(loop);
      const rim = new Set(), r = n === 3 || n === 4 ? loop : ringOf(loop); r.forEach((a, i) => { const b = r[(i + 1) % r.length]; rim.add(Math.min(a, b) * 64 + Math.max(a, b)); });
      if (n === 6) { rim.clear(); [[0, 3], [3, 1], [1, 4], [4, 2], [2, 5], [5, 0]].forEach(([a, b]) => rim.add(Math.min(a, b) * 64 + Math.max(a, b))); }
      mask = cells.map((c) => [[1, 2], [0, 2], [0, 1]].reduce((m, [a, b], i) => m | (rim.has(Math.min(c[a], c[b]) * 64 + Math.max(c[a], c[b])) ? 1 << i : 0), 0));
    } else {
      E.faces.forEach((f) => faceTris.push(fan(f)));
      if (type === 'tet4') cells = [[0, 1, 2, 3]];
      else if (type === 'tet10') cells = [[0, 4, 6, 7], [4, 1, 5, 8], [6, 5, 2, 9], [7, 8, 9, 3], [4, 9, 5, 6], [4, 9, 6, 7], [4, 9, 7, 8], [4, 9, 8, 5]];
      else {
        const w = new Float64Array(n), set = (ids, v) => ids.forEach((i) => (w[i] += v)), R = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
        if (type === 'hex8') set(R(0, 8), 1 / 8); else if (type === 'hex20') { set(R(0, 8), -1 / 4); set(R(8, 20), 1 / 4); } else if (type === 'wedge6') set(R(0, 6), 1 / 6);
        else if (type === 'wedge15') { set(R(0, 6), -2 / 9); set(R(6, 12), 2 / 9); set(R(12, 15), 1 / 3); } else if (type === 'pyr5') { set(R(0, 4), 1 / 8); set([4], 1 / 2); } else { set(R(0, 4), -1 / 8); set(R(5, 9), 1 / 8); set(R(9, 13), 1 / 4); }
        const c = add(w); for (const t of faceTris) for (const q of t) cells.push([q[0], q[2], q[1], c]);
      }
      const key = (a, b, c) => { const s = [a, b, c].sort((x, y) => x - y); return s[0] * 4096 + s[1] * 64 + s[2]; }, skinSet = new Set(faceTris.flat().map((q) => key(...q)));
      mask = cells.map((c) => [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]].reduce((m, f, i) => m | (skinSet.has(key(c[f[0]], c[f[1]], c[f[2]])) ? 1 << i : 0), 0));
    }
    /* helper points as short lists of (node, weight) */
    const lists = extra.map((w) => Array.from(w).map((v, i) => [i, v]).filter((q) => q[1]));
    const fill = (a, m) => { for (let e = 0; e < lists.length; e++) for (let c = 0; c < m; c++) { let s = 0; const l = lists[e]; for (let i = 0; i < l.length; i++) s += l[i][1] * a[m * l[i][0] + c]; a[m * (n + e) + c] = s; } };
    return (templates[type] = { type, k, np: n + extra.length, cells: Int32Array.from(cells.flat()), mask: Uint8Array.from(mask), fill, faceTris: faceTris.map((f) => Int32Array.from(f.flat())) });
  }
  post.template = template;
  function simplex(x, cells, t, m) { // volume of a tet, area of a triangle
    const a = 3 * cells[t], b = 3 * cells[t + 1], c = 3 * cells[t + 2], ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2], vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2], nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (m === 3) return Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
    const d = 3 * cells[t + 3]; return Math.abs(nx * (x[d] - x[a]) + ny * (x[d + 1] - x[a + 1]) + nz * (x[d + 2] - x[a + 2])) / 6;
  }
  class Grow { // a typed array that doubles when full
    constructor(T, n) { this.T = T; this.a = new T(n || 1024); this.n = 0; }
    room(k) { if (this.n + k > this.a.length) { const b = new this.T(Math.max(2 * this.a.length, this.n + k)); b.set(this.a.subarray(0, this.n)); this.a = b; } }
    p1(x) { this.room(1); this.a[this.n++] = x; }
    p3(x, y, z) { this.room(3); const a = this.a; a[this.n++] = x; a[this.n++] = y; a[this.n++] = z; }
    done() { return this.a.slice(0, this.n); }
  }
  const LONE = new Int8Array(16).fill(-1); for (let i = 0; i < 4; i++) { LONE[1 << i] = i; LONE[15 ^ (1 << i)] = i; }
  const REST = [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]], PAIR = {}; for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) { const r = [0, 1, 2, 3].filter((k) => k !== a && k !== b); PAIR[(1 << a) | (1 << b)] = [a, b, r[0], r[1]]; }

  /* the surface g = 0 through every element. g: one number per averaging slot (or node); P: positions; col: field or nodal array to colour by.
     face +1 turns triangles towards rising g, -1 towards falling g. solid: also return the outer skin where g >= 0 */
  function march(mesh, g, P, col, face, only, closed) {
    const I = info(mesh), pos = new Grow(Float32Array, 9000), val = new Grow(Float32Array, 3000), edge = new Grow(Float32Array, 6000), part = new Grow(Int32Array), elem = new Grow(Int32Array), sp = new Grow(Float32Array), sv = new Grow(Float32Array), byslot = g.length === I.ns && I.slot, C = colour(I, col);
    const G = new Float64Array(27), XP = new Float64Array(81), V = new Float64Array(27), Q = new Float64Array(12), W = new Float64Array(4);
    const cut = (i, j, q) => { const s = G[i] / (G[i] - G[j]), a = 3 * i, b = 3 * j; Q[3 * q] = XP[a] + s * (XP[b] - XP[a]); Q[3 * q + 1] = XP[a + 1] + s * (XP[b + 1] - XP[a + 1]); Q[3 * q + 2] = XP[a + 2] + s * (XP[b + 2] - XP[a + 2]); W[q] = V[i] + s * (V[j] - V[i]); };
    const tri = (a, b, c, hi, lo, g0, pi) => { // hi, lo: a point on each side, to turn the triangle the right way
      const ux = Q[3 * b] - Q[3 * a], uy = Q[3 * b + 1] - Q[3 * a + 1], uz = Q[3 * b + 2] - Q[3 * a + 2], vx = Q[3 * c] - Q[3 * a], vy = Q[3 * c + 1] - Q[3 * a + 1], vz = Q[3 * c + 2] - Q[3 * a + 2], nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (!(nx * nx + ny * ny + nz * nz > 0)) return;
      if ((nx * (XP[3 * hi] - XP[3 * lo]) + ny * (XP[3 * hi + 1] - XP[3 * lo + 1]) + nz * (XP[3 * hi + 2] - XP[3 * lo + 2])) * face < 0) { const t = b; b = c; c = t; }
      for (const k of [a, b, c]) pos.p3(Q[3 * k], Q[3 * k + 1], Q[3 * k + 2]); val.p3(W[a], W[b], W[c]); part.p1(pi); elem.p1(g0);
    };
    const seg = (a, b) => { edge.p3(Q[3 * a], Q[3 * a + 1], Q[3 * a + 2]); edge.p3(Q[3 * b], Q[3 * b + 1], Q[3 * b + 2]); };
    const load = (b, T, e) => { const k = e * b.npe; for (let a = 0; a < b.npe; a++) { const n = b.conn[k + a], p = 3 * n; G[a] = g[byslot ? I.slot[b.en0 + k + a] : n]; XP[3 * a] = P[p]; XP[3 * a + 1] = P[p + 1]; XP[3 * a + 2] = P[p + 2]; V[a] = C ? C(b, e, a, n) : 0; } T.fill(G, 1); T.fill(XP, 3); T.fill(V, 1); };
    for (const b of I.blocks) {
      if (b.beam || (only && !only.has(b.part))) continue;
      const T = template(b.type), c = T.cells, n = b.npe;
      for (let e = 0, k = 0; e < b.ne; e++, k += n) {
        let up = false, dn = false, bad = false; for (let a = 0; a < n; a++) { const x = g[byslot ? I.slot[b.en0 + k + a] : b.conn[k + a]]; if (x >= 0) up = true; else if (x < 0) dn = true; else bad = true; }
        if (!up || !dn || bad) continue;
        load(b, T, e);
        if (T.k === 4) for (let t = 0, q = 0; t < c.length; t += 4, q++) {
          let code = 0; for (let j = 0; j < 4; j++) if (G[c[t + j]] >= 0) code |= 1 << j;
          if (code === 0 || code === 15) continue;
          const m = T.mask[q], l = LONE[code];
          if (l >= 0) {
            const r = REST[l], a = c[t + l]; cut(a, c[t + r[0]], 0); cut(a, c[t + r[1]], 1); cut(a, c[t + r[2]], 2);
            const alone = code === 1 << l, o = c[t + r[0]]; tri(0, 1, 2, alone ? a : o, alone ? o : a, b.e0 + e, b.pi);
            if (m) { if (m & (1 << r[2])) seg(0, 1); if (m & (1 << r[0])) seg(1, 2); if (m & (1 << r[1])) seg(2, 0); }
          } else {
            const [i, j, u, v] = PAIR[code], a = c[t + i], d = c[t + j], y = c[t + u], z = c[t + v]; cut(a, y, 0); cut(a, z, 1); cut(d, z, 2); cut(d, y, 3); tri(0, 1, 2, a, y, b.e0 + e, b.pi); tri(0, 2, 3, a, y, b.e0 + e, b.pi);
            if (m) { if (m & (1 << j)) seg(0, 1); if (m & (1 << u)) seg(1, 2); if (m & (1 << i)) seg(2, 3); if (m & (1 << v)) seg(3, 0); }
          }
        } else for (let t = 0; t < c.length; t += 3) { // sheets: a line
          let code = 0; for (let j = 0; j < 3; j++) if (G[c[t + j]] >= 0) code |= 1 << j; if (code === 0 || code === 7) continue;
          const l = code === 1 || code === 6 ? 0 : code === 2 || code === 5 ? 1 : 2, a = c[t + l]; cut(a, c[t + ((l + 1) % 3)], 0); cut(a, c[t + ((l + 2) % 3)], 1);
          sp.p3(Q[0], Q[1], Q[2]); sp.p3(Q[3], Q[4], Q[5]); sv.p1(W[0]); sv.p1(W[1]);
        }
      }
    }
    if (closed) for (const key in mesh.facets) for (const L of mesh.facets[key].list) for (let f = 0; f < L.n; f++) {
      const b = blockOf(I, L.elem[f]); if (!b.solid || (only && !only.has(b.part))) continue;
      const T = template(b.type), e = L.elem[f] - b.g0; load(b, T, e); const c = T.faceTris[L.side[f]];
      for (let t = 0; t < c.length; t += 3) { // the outer face, clipped to g >= 0, keeping its direction
        const id = [c[t], c[t + 1], c[t + 2]], poly = []; if (id.some((k) => G[k] !== G[k])) continue;
        for (let k = 0; k < 3; k++) { const a = id[k], d = id[(k + 1) % 3]; if (G[a] >= 0) poly.push([XP[3 * a], XP[3 * a + 1], XP[3 * a + 2], V[a]]); if (G[a] >= 0 !== G[d] >= 0) { G[a] >= 0 ? cut(a, d, 0) : cut(d, a, 0); poly.push([Q[0], Q[1], Q[2], W[0]]); } }
        for (let k = 1; k + 1 < poly.length; k++) { for (const v of [poly[0], poly[k], poly[k + 1]]) pos.p3(v[0], v[1], v[2]); val.p3(poly[0][3], poly[k][3], poly[k + 1][3]); part.p1(b.pi); elem.p1(b.e0 + e); }
      }
    }
    return { pos: pos.done(), val: val.done(), edge: edge.done(), part: part.done(), parts: I.pids, elem: elem.done(), n: pos.n / 9, seg: { pos: sp.done(), val: sv.done() } };
  }
  const colour = (I, c) => { if (!c) return null; if (c.kind === 'elemnode') return (b, e, a) => c.v[b.en0 + e * b.npe + a]; if (c.kind === 'elem') return (b, e) => c.v[b.e0 + e]; const v = c.kind ? c.v : c; return (b, e, a, n) => v[n]; };
  const moved = (mesh, disp) => { if (!disp) return mesh.X; const d = disp.u || disp, s = disp.u ? (disp.scale == null ? 1 : disp.scale) : 1, P = new Float64Array(3 * mesh.nn); for (let i = 0; i < P.length; i++) P[i] = mesh.X[i] + s * d[i]; return P; };
  /* a flat cut. plane {o, n}; values: a field, nodal values or null; disp: nodal displacement as drawn, or {u, scale}. Triangles face along n */
  post.slice = function (mesh, plane, values, disp, o) {
    const n = TR.v3.unit(plane.n), P = moved(mesh, disp), g = new Float64Array(mesh.nn), d = TR.v3.dot(n, plane.o || [0, 0, 0]);
    for (let i = 0; i < mesh.nn; i++) g[i] = P[3 * i] * n[0] + P[3 * i + 1] * n[1] + P[3 * i + 2] * n[2] - d;
    /* nodes a hair off the plane are put on it, or a plane through a layer of nodes would leave slivers */
    const X = mesh.X; let size = 0; for (let i = 0; i < X.length; i++) size = Math.max(size, Math.abs(X[i])); for (let i = 0; i < g.length; i++) if (Math.abs(g[i]) < 1e-9 * size) g[i] = 0;
    return Object.assign(march(mesh, g, P, values, 1, o && o.parts ? new Set(o.parts) : null), { n });
  };
  /* where a value equals a level. o: {disp, color: field or nodal values to colour by, closed: also the outer skin above the level, parts} */
  post.iso = function (mesh, values, level, o) {
    o = o || {}; const I = info(mesh); let v = values && values.kind ? values.v : values;
    if (values && values.kind === 'elem') { const w = new Float32Array(I.nen); for (const b of I.blocks) for (let e = 0; e < b.ne; e++) w.fill(v[b.e0 + e], b.en0 + e * b.npe, b.en0 + (e + 1) * b.npe); v = average(I, w, 1); } else if (values && values.kind === 'elemnode') v = average(I, v, 1);
    const g = new Float64Array(v.length); for (let i = 0; i < v.length; i++) g[i] = v[i] - level;
    return march(mesh, g, moved(mesh, o.disp), o.color || (v.length === mesh.nn ? v : null), -1, o.parts ? new Set(o.parts) : null, o.closed);
  };
  /* binary STL of triangles (for an optimised layout: toSTL(iso(mesh, rho, 0.5, {closed:true}))) */
  post.toSTL = function (surf, scale, name) {
    const p = surf.pos, n = p.length / 9, k = scale || 1, b = new ArrayBuffer(84 + 50 * n), d = new DataView(b), s = (name || 'Cribwork').slice(0, 79); for (let i = 0; i < s.length; i++) d.setUint8(i, s.charCodeAt(i) & 127); d.setUint32(80, n, true);
    for (let i = 0, w = 84; i < n; i++, w += 50) { const q = 9 * i, u = [0, 1, 2].map((c) => p[q + 3 + c] - p[q + c]), v = [0, 1, 2].map((c) => p[q + 6 + c] - p[q + c]), m = TR.v3.unit(TR.v3.cross(u, v)); for (let c = 0; c < 3; c++) d.setFloat32(w + 4 * c, m[c], true); for (let c = 0; c < 9; c++) d.setFloat32(w + 12 + 4 * c, p[q + c] * k, true); }
    return b;
  };

  /* ================= the surface that gets drawn ================= */
  const SPLIT = { tri3: [0, 1, 2], tri6: [0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5], quad4: [0, 1, 2, 0, 2, 3], quad8: [0, 4, 7, 4, 1, 5, 5, 2, 6, 6, 3, 7, 4, 5, 6, 4, 6, 7] };
  const RIM = { tri3: [0, 1, 1, 2, 2, 0], tri6: [0, 3, 3, 1, 1, 4, 4, 2, 2, 5, 5, 0], quad4: [0, 1, 1, 2, 2, 3, 3, 0], quad8: [0, 4, 4, 1, 1, 5, 5, 2, 2, 6, 6, 3, 3, 7, 7, 0] };
  class Pairs { // set of node pairs with a count, open addressing: a Map this size costs several times more
    constructor(n) { let c = 16; while (c < 2 * n) c *= 2; this.k = new Float64Array(c).fill(-1); this.c = new Uint8Array(c); this.m = c - 1; this.n = 0; }
    add(a, b) { // -> how often it was seen before
      const lo = a < b ? a : b, hi = a < b ? b : a, key = lo * 134217728 + hi; let i = (Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) & this.m;
      while (this.k[i] !== key) { if (this.k[i] === -1) { this.k[i] = key; this.n++; break; } i = (i + 1) & this.m; } const c = this.c[i]; if (c < 255) this.c[i]++; return c;
    }
    count(a, b) { const lo = a < b ? a : b, hi = a < b ? b : a, key = lo * 134217728 + hi; let i = (Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) & this.m; while (this.k[i] !== key) { if (this.k[i] === -1) return 0; i = (i + 1) & this.m; } return this.c[i]; }
  }
  /* outer faces of solid blocks when a mesh came without facets: those seen once. [{type, n, conn, elem, side}] */
  function outer(I, part) {
    const seen = new Map(), P = 134217728;
    for (const b of I.blocks) if (b.solid && b.part === part) for (let e = 0; e < b.ne; e++) b.E.faces.forEach((f, s) => { const nc = f.length > 4 ? f.length / 2 : f.length, c = []; for (let a = 0; a < nc; a++) c.push(b.conn[e * b.npe + f[a]]); c.sort((x, y) => x - y); const key = c[0] * P + c[1] + '_' + c[2]; seen.has(key) ? seen.set(key, null) : seen.set(key, [b, e, s]); });
    const by = {}; for (const q of seen.values()) if (q) { const [b, e, s] = q, f = b.E.faces[s], t = TR.facetType(true, f.length), g = (by[t] = by[t] || { type: t, conn: [], elem: [], side: [] }); for (const a of f) g.conn.push(b.conn[e * b.npe + a]); g.elem.push(b.g0 + e); g.side.push(s); }
    return Object.values(by).map((g) => ({ type: g.type, n: g.elem.length, conn: Int32Array.from(g.conn), elem: Int32Array.from(g.elem), side: Uint8Array.from(g.side) }));
  }
  post.outer = (mesh, part) => outer(info(mesh), part);

  /* o: {doc (for thickness, sections), thick:false to draw shells and beams without their thickness}
     -> { X:Float32Array, nn, nr, map:Int32Array|null, arm, side, nen, ne, groups:[{part, kind, tri, face, elem, corner, line}] }
     Render nodes 0..nn-1 are the mesh nodes; more follow for shells and beams, with map (which mesh node), arm (offset from it) and side (-1 bottom). */
  post.skin = function (mesh, o) {
    o = o || {}; const I = info(mesh), X = mesh.X, nn = mesh.nn, parts = new Map((o.doc ? o.doc.parts : []).map((p) => [p.id, p])), groups = [], ex = [], emap = [], eside = []; // extra render nodes
    const node = (n, dx, dy, dz, s) => { ex.push(dx, dy, dz); emap.push(n); eside.push(s); return nn + emap.length - 1; };
    const byPart = new Map(I.pids.map((p) => [p, []])); for (const key in mesh.facets) { const c = key.lastIndexOf(':'), p = key.slice(0, c); let id = p; if (!byPart.has(id)) { id = I.pids.find((q) => String(q) === p); if (id === undefined) continue; } byPart.get(id).push([+key.slice(c + 1), mesh.facets[key].list]); }
    for (const [pid, faces] of byPart) {
      const blocks = I.blocks.filter((b) => b.part === pid), part = parts.get(pid) || {}, tri = new Grow(Uint32Array, 3000), face = new Grow(Int32Array), elem = new Grow(Int32Array), corner = new Grow(Uint32Array, 3000), line = new Grow(Uint32Array, 3000), lcorner = new Grow(Uint32Array);
      const solid = blocks.some((b) => b.solid), beam = blocks.some((b) => b.beam); let shell = false;
      if (solid) {
        let lists = faces; if (!lists.some(([, l]) => l.length)) lists = [[0, outer(I, pid)]];
        let nf = 0; for (const [, l] of lists) for (const g of l) nf += g.n; const seen = new Pairs(8 * nf + 16);
        for (const [fid, l] of lists) for (const g of l) {
          const sp = SPLIT[g.type], rim = RIM[g.type], m = g.conn.length / g.n; if (!sp) continue;
          for (let i = 0; i < g.n; i++) {
            let b = null; { let a = 0, z = I.blocks.length - 1; while (a < z) { const q = (a + z + 1) >> 1; if (I.blocks[q].g0 <= g.elem[i]) a = q; else z = q - 1; } b = I.blocks[a]; } const e = g.elem[i] - b.g0, k = e * b.npe, loc = b.solid ? b.E.faces[g.side[i]] : null, w = i * m;
            const at = (a) => { let q = loc ? loc[a] : a; if (b.conn[k + q] !== g.conn[w + a]) for (q = 0; q < b.npe - 1 && b.conn[k + q] !== g.conn[w + a]; ) q++; return b.en0 + k + q; };
            for (let t = 0; t < sp.length; t += 3) { tri.p3(g.conn[w + sp[t]], g.conn[w + sp[t + 1]], g.conn[w + sp[t + 2]]); corner.p3(at(sp[t]), at(sp[t + 1]), at(sp[t + 2])); face.p1(fid); elem.p1(b.e0 + e); }
            for (let t = 0; t < rim.length; t += 2) { const a = g.conn[w + rim[t]], c = g.conn[w + rim[t + 1]]; if (!seen.add(a, c)) { line.p1(a); line.p1(c); } }
          }
        }
      }
      const faceOf = new Int32Array(I.ne); if (!solid) for (const [fid, l] of faces) for (const g of l) if (g.elem) for (const e of g.elem) faceOf[e] = fid;
      const flat = blocks.filter((b) => b.E.dim === 2);
      if (flat.length) {
        const th = +part.thick || 0; shell = flat.some((b) => b.shell) && th > 0 && o.thick !== false;
        const edges = new Pairs(4 * flat.reduce((s, b) => s + b.ne * b.npe, 0) + 16); for (const b of flat) for (let e = 0; e < b.ne; e++) { const r = RIM[TR.facetType(true, b.npe)]; for (let t = 0; t < r.length; t += 2) edges.add(b.conn[e * b.npe + r[t]], b.conn[e * b.npe + r[t + 1]]); }
        let top = null, bot = null;
        if (shell) { // both faces, half a thickness either side of the middle; folds are mitred
          const N = new Map(), n = [0, 0, 0]; for (const b of flat) for (let e = 0; e < b.ne; e++) { shellNormal(X, b.conn, e * b.npe, b.nc, n); for (let a = 0; a < b.npe; a++) { const q = b.conn[e * b.npe + a]; let v = N.get(q); if (!v) N.set(q, (v = { n: [0, 0, 0], f: n.slice(), c: 1, all: [] })); for (let c = 0; c < 3; c++) v.n[c] += n[c]; v.all.push(n.slice()); } }
          const off = { top: -th / 2, bot: th / 2 }[part.shellOff] || 0; top = new Map(); bot = new Map();
          for (const [q, v] of N) { let u = v.n, l = Math.hypot(...u); if (l < 0.2 * v.all.length) { u = v.f; l = 1; } u = u.map((x) => x / l); let s = 0; for (const f of v.all) s += Math.abs(TR.v3.dot(f, u)); const k = 1 / Math.max(0.5, s / v.all.length), t = (off + th / 2) * k, w = (off - th / 2) * k; top.set(q, node(q, u[0] * t, u[1] * t, u[2] * t, 1)); bot.set(q, node(q, u[0] * w, u[1] * w, u[2] * w, -1)); }
        }
        const drawn = new Pairs(edges.n + 16);
        for (const b of flat) { const ft = TR.facetType(true, b.npe), sp = SPLIT[ft], rim = RIM[ft]; for (let e = 0; e < b.ne; e++) {
          const k = e * b.npe, fid = faceOf[b.e0 + e] || 0, c = (a) => b.conn[k + a], en = b.en0 + k, put = (x, y, z, i, j, l) => { tri.p3(x, y, z); corner.p3(i, j, l); face.p1(fid); elem.p1(b.e0 + e); };
          for (let t = 0; t < sp.length; t += 3) { const [x, y, z] = [sp[t], sp[t + 1], sp[t + 2]]; if (!shell) put(c(x), c(y), c(z), en + x, en + y, en + z); else { put(top.get(c(x)), top.get(c(y)), top.get(c(z)), en + x, en + y, en + z); put(bot.get(c(x)), bot.get(c(z)), bot.get(c(y)), I.nen + en + x, I.nen + en + z, I.nen + en + y); } }
          for (let t = 0; t < rim.length; t += 2) {
            const i = rim[t], j = rim[t + 1], p = c(i), q = c(j); if (!drawn.add(p, q)) { if (shell) { line.p1(top.get(p)); line.p1(top.get(q)); line.p1(bot.get(p)); line.p1(bot.get(q)); } else { line.p1(p); line.p1(q); } }
            if (shell && edges.count(p, q) === 1) { put(bot.get(p), bot.get(q), top.get(q), I.nen + en + i, I.nen + en + j, en + j); put(bot.get(p), top.get(q), top.get(p), I.nen + en + i, en + j, en + i); }
          }
        } }
      }
      if (beam) {
        const sec = o.thick !== false && part.dims && TR.mat && TR.mat.section ? TR.mat.section(part) : null, loops = sec && sec.outline && sec.outline.length ? sec.outline : null, up = part.up || [0, 0, 1], uses = new Map(), edgeId = new Map();
        for (const key in mesh.lines || {}) if (key.slice(0, key.lastIndexOf(':')) === String(pid)) { const l = mesh.lines[key], f = +key.slice(key.lastIndexOf(':') + 1); for (let i = 0; i < l.n; i++) edgeId.set(Math.min(l.conn[l.npl * i], l.conn[l.npl * i + 1]) + '_' + Math.max(l.conn[l.npl * i], l.conn[l.npl * i + 1]), f); }
        for (const b of blocks) if (b.beam) for (const n of b.conn) uses.set(n, (uses.get(n) || 0) + 1);
        const capTris = loops ? capOf(loops) : null, round = part.sec === 'circ' || part.sec === 'pipe' || part.sec === 'user' || !part.sec;
        for (const b of blocks) if (b.beam) for (let e = 0; e < b.ne; e++) {
          const p = b.conn[2 * e], q = b.conn[2 * e + 1], en = b.en0 + 2 * e, f = edgeId.get(Math.min(p, q) + '_' + Math.max(p, q)) ?? -1;
          if (!loops) { line.p1(p); line.p1(q); elem.p1(b.e0 + e); face.p1(f); lcorner.p1(en); lcorner.p1(en + 1); continue; } // no section: the viewer draws the lines as rods
          const L = beamAxes(X, p, q, up), ring = (n, l) => l.map(([y, z]) => node(n, y * L[3] + z * L[6], y * L[4] + z * L[7], y * L[5] + z * L[8], 0)), A = loops.map((l) => ring(p, l)), B = loops.map((l) => ring(q, l));
          const put = (x, y, z, i, j, k) => { tri.p3(x, y, z); corner.p3(en + i, en + j, en + k); face.p1(f); elem.p1(b.e0 + e); };
          loops.forEach((l, h) => { const m = l.length, ccw = area2(l) > 0 !== h > 0; for (let i = 0; i < m; i++) { const j = (i + 1) % m, [a, c] = ccw ? [i, j] : [j, i]; put(A[h][a], A[h][c], B[h][c], 0, 0, 1); put(A[h][a], B[h][c], B[h][a], 0, 1, 1); for (const R of [A[h], B[h]]) { line.p1(R[i]); line.p1(R[j]); } if (!round) { line.p1(A[h][i]); line.p1(B[h][i]); } } });
          const Af = A.flat(), Bf = B.flat(); if (uses.get(p) !== 2) for (let t = 0; t < capTris.length; t += 3) put(Af[capTris[t]], Af[capTris[t + 2]], Af[capTris[t + 1]], 0, 0, 0); if (uses.get(q) !== 2) for (let t = 0; t < capTris.length; t += 3) put(Bf[capTris[t]], Bf[capTris[t + 1]], Bf[capTris[t + 2]], 1, 1, 1);
        }
      }
      groups.push({ part: pid, kind: solid ? 'solid' : beam ? 'line' : 'surface', shell, beam, tri: tri.done(), face: face.done(), elem: elem.done(), corner: corner.done(), line: line.done(), lcorner: lcorner.n ? lcorner.done() : undefined });
    }
    /* groups and X may be handed to the page for good, so skinValues and skinDisp use only what stays here */
    const m = emap.length, nr = nn + m, R = new Float32Array(3 * nr); for (let i = 0; i < 3 * nn; i++) R[i] = X[i];
    const out = { X: R, nn, nr, map: null, arm: null, side: null, nen: I.nen, ne: I.ne, groups, stats: mesh.stats, warnings: mesh.warnings || [] };
    if (m) { out.map = new Int32Array(nr); out.arm = new Float32Array(3 * nr); out.side = new Int8Array(nr); for (let i = 0; i < nn; i++) out.map[i] = i; for (let i = 0; i < m; i++) { const n = emap[i]; out.map[nn + i] = n; out.side[nn + i] = eside[i]; for (let c = 0; c < 3; c++) { out.arm[3 * (nn + i) + c] = ex[3 * i + c]; R[3 * (nn + i) + c] = X[3 * n + c] + ex[3 * i + c]; } } }
    Object.defineProperty(out, 'info', { value: I, enumerable: false });
    return out;
  };
  /* rows: beam axis, y (width), z (up) */
  function beamAxes(X, p, q, up) { const x = TR.v3.unit([X[3 * q] - X[3 * p], X[3 * q + 1] - X[3 * p + 1], X[3 * q + 2] - X[3 * p + 2]]); let d = TR.v3.dot(up, x), z = [up[0] - d * x[0], up[1] - d * x[1], up[2] - d * x[2]]; if (TR.v3.len(z) < 1e-6 * (TR.v3.len(up) || 1)) z = TR.v3.perp(x); z = TR.v3.unit(z); const y = TR.v3.cross(z, x); return [...x, ...y, ...z]; }
  const area2 = (l) => l.reduce((s, p, i) => { const q = l[(i + 1) % l.length]; return s + p[0] * q[1] - p[1] * q[0]; }, 0);
  /* end cap of a section: ear clipping for one loop, a strip between two */
  function capOf(loops) {
    if (loops.length > 1) { const [a, b] = loops, n = a.length, m = b.length, t = []; if (n !== m) return []; let s = 0, best = Infinity; for (let j = 0; j < m; j++) { const d = Math.hypot(a[0][0] - b[j][0], a[0][1] - b[j][1]); if (d < best) { best = d; s = j; } } const same = area2(a) > 0 === area2(b) > 0, B = (i) => n + ((((same ? s + i : s - i) % m) + m) % m), ccw = area2(a) > 0; for (let i = 0; i < n; i++) { const j = (i + 1) % n, q = [i, j, B(j), i, B(j), B(i)]; if (!ccw) { [q[1], q[2]] = [q[2], q[1]]; [q[4], q[5]] = [q[5], q[4]]; } t.push(...q); } return t; }
    const l = loops[0], id = l.map((_, i) => i), t = []; if (area2(l) < 0) id.reverse();
    const cr = (a, b, c) => (l[b][0] - l[a][0]) * (l[c][1] - l[a][1]) - (l[b][1] - l[a][1]) * (l[c][0] - l[a][0]);
    for (let guard = 0; id.length > 3 && guard < 1000; guard++) { let cut = false; for (let i = 0; i < id.length; i++) { const a = id[(i + id.length - 1) % id.length], b = id[i], c = id[(i + 1) % id.length]; if (cr(a, b, c) <= 0) continue; if (id.some((k) => k !== a && k !== b && k !== c && cr(a, b, k) >= 0 && cr(b, c, k) >= 0 && cr(c, a, k) >= 0)) continue; t.push(a, b, c); id.splice(i, 1); cut = true; break; } if (!cut) break; }
    if (id.length === 3) t.push(...id); return t;
  }
  /* a field's values for the render nodes of a skin: {kind, v} ready for viewer.setField */
  post.skinValues = function (skin, f) {
    if (!skin.map) return { kind: f.kind, v: f.v };
    if (f.kind === 'node') { const v = new Float32Array(skin.nr); for (let i = 0; i < skin.nr; i++) { const n = skin.map[i]; v[i] = skin.side[i] < 0 && f.bot && f.bot[n] === f.bot[n] ? f.bot[n] : f.v[n]; } return { kind: 'node', v }; }
    if (f.kind === 'elemnode') { const v = new Float32Array(2 * skin.nen), b = f.bot || f.v; v.set(f.v); for (let i = 0; i < skin.nen; i++) v[skin.nen + i] = b[i] === b[i] ? b[i] : f.v[i]; return { kind: 'elemnode', v }; }
    if (!f.bot) return { kind: 'elem', v: f.v };
    /* one value per element and side: spread to corners, because an element index can't tell the sides apart */
    const v = new Float32Array(2 * skin.nen); for (const b of skin.info.blocks) for (let e = 0, k = b.en0; e < b.ne; e++) for (let a = 0; a < b.npe; a++, k++) { v[k] = f.v[b.e0 + e]; v[skin.nen + k] = f.bot[b.e0 + e]; } return { kind: 'elemnode', v };
  };
  /* displacement of every render node; offsets from the mid-surface or beam axis turn with the node */
  post.skinDisp = function (skin, u, rot) {
    if (!skin.map) return Float32Array.from(u); const o = new Float32Array(3 * skin.nr), A = skin.arm;
    for (let i = 0; i < skin.nr; i++) { const n = 3 * skin.map[i], k = 3 * i; o[k] = u[n]; o[k + 1] = u[n + 1]; o[k + 2] = u[n + 2]; if (rot && i >= skin.nn) { const a = rot[n], b = rot[n + 1], c = rot[n + 2], x = A[k], y = A[k + 1], z = A[k + 2]; o[k] += b * z - c * y; o[k + 1] += c * x - a * z; o[k + 2] += a * y - b * x; } }
    return o;
  };

  /* ================= files ================= */
  const num = (v, d) => (v === v && v !== undefined && isFinite(v) ? String(+(+v).toPrecision(d || 7)) : '');
  const cell = (v) => (typeof v === 'number' ? num(v) : v == null ? '' : /[",\n]/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
  post.csv = (head, rows) => [head, ...rows].map((r) => Array.from(r, cell).join(',')).join('\r\n') + '\r\n';
  /* one result as a table, in the project's units (o.si for SI). `what` is a field name or a result object; charts and probes export their own table */
  post.exportCSV = function (doc, geom, mesh, result, what, o) {
    o = o || {}; const sys = o.si ? 'm' : doc.units || 'mm', res = what && typeof what === 'object' ? what : null, kind = res && (res.kind || '');
    const col = (label, q) => { const u = q === 'temp' && o.si ? 'K' : TR.unit(q, sys)[0]; return label + (u ? ' (' + u + ')' : ''); }, S = (v, q) => (q === 'temp' && o.si ? v : TR.toShown(v, q, sys));
    if (kind === 'path') { const p = post.path(doc, geom, mesh, result, res, o), head = [col('Distance', 'length'), col('X', 'length'), col('Y', 'length'), col('Z', 'length'), col(p.label, p.q)], L = p.lin; if (L) head.push(...['Membrane', 'Bending', 'Membrane + bending', 'Peak', 'Total'].map((t) => col(t, 'stress'))); return post.csv(head, Array.from(p.v, (v, i) => [S(p.s[i], 'length'), ...p.p[i].map((x) => S(x, 'length')), S(v, p.q), ...(L ? ['membrane', 'bending', 'mb', 'peak', 'total'].map((k) => S(L.series[k][i], 'stress')) : [])])); }
    if (kind === 'history') { const h = post.history(doc, geom, mesh, result, res, o); return post.csv([col(h.xq === 'time' ? 'Time' : h.xq === 'freq' ? 'Frequency' : 'Set', h.xq), col(h.label, h.q)], h.x.map((x, i) => [x, S(h.y[i], h.q)])); }
    if (kind === 'freqResp') { const h = post.freqResponse(doc, geom, mesh, result, res, o); if (h.psd) return post.csv(['Frequency (Hz)', 'Response PSD'], Array.from(h.f, (x, i) => [x, h.psd[i]])); return post.csv(['Frequency (Hz)', col('Amplitude', h.q), 'Phase (°)'], h.f.map((x, i) => [x, S(h.amp[i], h.q), (h.phase[i] * 180) / Math.PI])); }
    if (kind === 'reaction' || kind === 'momentR' || kind === 'heatReaction') { const r = post.reactions(doc, geom, mesh, result, { set: res.set }); return post.csv(r.rows.some((q) => q.F) ? ['Support', ...['X', 'Y', 'Z'].map((c) => col('Force ' + c, 'force')), ...['X', 'Y', 'Z'].map((c) => col('Moment ' + c, 'moment'))] : ['Boundary', col('Heat flow', 'heatFlow')], r.rows.map((q) => (q.F ? [q.name, ...q.F.map((v) => S(v, 'force')), ...q.M.map((v) => S(v, 'moment'))] : [q.name, S(q.Q, 'heatFlow')]))); }
    if (kind === 'probe') { const p = post.probe(doc, geom, mesh, result, res); return post.csv([col('X', 'length'), col('Y', 'length'), col('Z', 'length'), col(p.label, p.q)], [[...p.at.map((x) => S(x, 'length')), S(p.v, p.q)]]); }
    const f = post.field(doc, geom, mesh, result, what || (/^thermal/.test(result.type) ? 'T' : 'u.sum'), o), I = info(mesh), pos = posAt(I, { node: 'slot', elemnode: 'en', elem: 'elem' }[f.kind]), p = [0, 0, 0], parts = I.pids.length > 1, names = new Map(doc.parts.map((q) => [q.id, q.name])), comps = f.vec && f.kind === 'node' && !/^s\./.test(f.name) && /sum|vec/.test(f.name);
    const head = [...(f.kind === 'node' ? ['Node'] : f.kind === 'elem' ? ['Element'] : ['Element', 'Node']), ...(parts ? ['Part'] : []), col('X', 'length'), col('Y', 'length'), col('Z', 'length'), col(f.label, f.q)]; if (f.bot) head.push(col(f.label + ', bottom', f.q)); if (comps) head.push(...['X', 'Y', 'Z'].map((c) => col(c + ' component', f.q)));
    const out = [head.map(cell).join(',')], el = f.kind === 'elemnode', m = f.v.length;
    for (let i = 0; i < m; i++) {
      const v = f.v[i], w = f.bot ? f.bot[i] : NaN; if (v !== v && w !== w) continue; pos(i, p); let pi, row = '';
      if (f.kind === 'node') { pi = I.own[i]; row = String(i + 1); } else if (el) { const b = enBlock(I, i); pi = b.pi; row = b.e0 + Math.floor((i - b.en0) / b.npe) + 1 + ',' + (b.conn[i - b.en0] + 1); } else { pi = blockOf(I, i).pi; row = String(i + 1); }
      if (parts) row += ',' + cell(names.get(I.pids[pi]) || I.pids[pi]); row += ',' + num(S(p[0], 'length')) + ',' + num(S(p[1], 'length')) + ',' + num(S(p[2], 'length')) + ',' + num(S(v, f.q)); if (f.bot) row += ',' + num(S(w, f.q));
      if (comps) row += ',' + num(S(f.vec[3 * i], f.q)) + ',' + num(S(f.vec[3 * i + 1], f.q)) + ',' + num(S(f.vec[3 * i + 2], f.q)); out.push(row);
    }
    return out.join('\r\n') + '\r\n';
  };
  /* VTK keeps the first triangle of a wedge facing out, this app keeps it facing in */
  const VTKORDER = { wedge6: [0, 2, 1, 3, 5, 4], wedge15: [0, 2, 1, 3, 5, 4, 8, 7, 6, 11, 10, 9, 12, 14, 13] };
  /* mesh and fields for ParaView and the like, always SI. what: a field name or result object to include besides the usual ones; o: {fields:[names], set, format:'vtu'|'vtk'} */
  post.exportVTK = function (doc, geom, mesh, result, what, o) {
    o = o || {}; const I = info(mesh), nn = mesh.nn, names = [], set = o.set, fields = [];
    if (o.fields) names.push(...o.fields);
    else if (result) { const s = result.sets[pickSets(result, set).fold ? result.sets.length - 1 : pickSets(result, set).list[0]]; if (s.u) { names.push('u.vec'); if (result.type !== 'topo') names.push('s.vm', 's.1', 's.3'); } if (s.epeq) names.push('ep.eq'); if (s.T) names.push('T'); if (/^thermal/.test(result.type)) names.push('q.vec'); if (s.dens) names.push('rho'); }
    if (what) { const n = typeof what === 'object' ? nameOf(what) : what; if (!names.includes(n)) names.push(n); }
    if (result) for (const name of names) { try { fields.push(post.field(doc, geom, mesh, result, name, Object.assign({}, what && typeof what === 'object' && nameOf(what) === name ? { res: what } : {}, { set, scope: null }))); } catch (e) { if (!e.plain || o.fields) throw e; } }
    const pd = [], cd = [], id = (f) => f.label.replace(/[^\w]+/g, '_').replace(/_$/, '') + '_' + ((TR.unit(f.q, 'm')[0] || '').replace('°C', 'K').replace('°', 'rad').replace(/[^\w/]+/g, '') || '1').replace(/\//g, '_per_');
    for (const f of fields) { if (f.kind === 'elem') cd.push([id(f), f.v, 1]); else { const v = f.kind === 'node' ? f.v : nodeMean(I, f.v), b = f.bot && (f.kind === 'node' ? f.bot : nodeMean(I, f.bot)); if (/vec$/.test(f.name) && f.vec) pd.push([id(f), f.vec, 3]); else pd.push([id(f), v, 1]); if (b) pd.push([id(f) + '_bottom', b, 1]); } }
    const pi = new Int32Array(I.ne); for (const b of I.blocks) pi.fill(b.pi, b.e0, b.e0 + b.ne); cd.push(['Part', pi, 1]);
    const line = (a, m, w) => { const L = [], n = a.length, step = (m || 1) * (w || 1); for (let i = 0; i < n; i += step) { let s = ''; for (let k = i; k < Math.min(n, i + step); k++) s += (k > i ? ' ' : '') + (Number.isInteger(a[k]) ? a[k] : a[k] === a[k] ? +a[k].toPrecision(8) : 'nan'); L.push(s); } return L.join('\n'); };
    const conn = [], types = []; for (const b of I.blocks) { const p = VTKORDER[b.type]; for (let e = 0; e < b.ne; e++) { const c = []; for (let a = 0; a < b.npe; a++) c.push(b.conn[e * b.npe + (p ? p[a] : a)]); conn.push(c); types.push(b.E.vtk); } }
    if (o.format === 'vtk') {
      const L = ['# vtk DataFile Version 3.0', (doc.name || 'Cribwork').replace(/\n/g, ' ').slice(0, 200), 'ASCII', 'DATASET UNSTRUCTURED_GRID', 'POINTS ' + nn + ' double', line(mesh.X, 3), 'CELLS ' + I.ne + ' ' + (I.nen + I.ne)]; for (const c of conn) L.push(c.length + ' ' + c.join(' ')); L.push('CELL_TYPES ' + I.ne, line(types, 1, 20));
      const put = (list) => { for (const [n, a, m] of list) { if (m === 3) L.push('VECTORS ' + n + ' double', line(a, 3)); else L.push('SCALARS ' + n + ' double 1', 'LOOKUP_TABLE default', line(a, 1, 6)); } }; if (pd.length) { L.push('POINT_DATA ' + nn); put(pd); } L.push('CELL_DATA ' + I.ne); put(cd); return L.join('\n') + '\n';
    }
    const arr = ([n, a, m]) => '<DataArray type="' + (a instanceof Int32Array ? 'Int32' : 'Float64') + '" Name="' + n + '"' + (m > 1 ? ' NumberOfComponents="' + m + '"' : '') + ' format="ascii">\n' + line(a, m, m > 1 ? 1 : 6) + '\n</DataArray>', off = []; let k = 0; for (const c of conn) off.push((k += c.length));
    return ['<?xml version="1.0"?>', '<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">', '<UnstructuredGrid>', '<Piece NumberOfPoints="' + nn + '" NumberOfCells="' + I.ne + '">', '<PointData>', ...pd.map(arr), '</PointData>', '<CellData>', ...cd.map(arr), '</CellData>', '<Points>', '<DataArray type="Float64" NumberOfComponents="3" format="ascii">', line(mesh.X, 3), '</DataArray>', '</Points>', '<Cells>', '<DataArray type="Int32" Name="connectivity" format="ascii">', conn.map((c) => c.join(' ')).join('\n'), '</DataArray>', '<DataArray type="Int32" Name="offsets" format="ascii">', line(off, 1, 12), '</DataArray>', '<DataArray type="UInt8" Name="types" format="ascii">', line(types, 1, 20), '</DataArray>', '</Cells>', '</Piece>', '</UnstructuredGrid>', '</VTKFile>', ''].join('\n');
  };
  function nodeMean(I, v) { const s = new Float32Array(I.nn), c = new Uint16Array(I.nn); for (const b of I.blocks) for (let k = 0; k < b.conn.length; k++) { const x = v[b.en0 + k]; if (x === x) { s[b.conn[k]] += x; c[b.conn[k]]++; } } for (let i = 0; i < I.nn; i++) s[i] = c[i] ? s[i] / c[i] : NaN; return s; }

  /* ================= the numbers for a report ================= */
  /* -> {type, name, ok, mesh, mass, items:[{key, label, q, v, at:{x,y,z,part,node}, set, low?}], reactions?, modes?, factors?, warnings:[text]}
     Also takes (doc, result, {geom, mesh}). o.quick leaves out anything that needs every set of a long run */
  post.summary = function (doc, a2, a3, a4, o) {
    let geom = a2, mesh = a3, result = a4; if (a2 && a2.sets) { result = a2; mesh = (a3 && a3.mesh) || result._mesh; geom = (a3 && a3.geom) || result._geom; o = a3 || {}; if (!mesh) TR.fail('The summary needs the mesh this was solved on.'); } o = o || {};
    const C = ctx(doc, geom, mesh, result), T = result.type, items = [], warn = [...(result.warnings || [])], names = new Map(doc.parts.map((p) => [p.id, p.name])), an = C.analysis, S = result.sets, last = S[S.length - 1], out = { type: T, name: an ? an.name : T, ok: result.ok !== false, mesh: { nodes: mesh.nn, elements: C.I.ne }, items, warnings: warn };
    const many = S.length > 1 && !['modal', 'buckling', 'random', 'spectrum'].includes(T) && !o.quick && S.length * C.I.nen < (last.sig ? 6e7 : 1.2e7), over = many ? 'max' : 'last';
    /* everything that looks at every set is read in one pass */
    const pre = new Map(); if (many) { const names = /^thermal/.test(T) ? ['T'] : ['u.sum', 's.vm', 'sf.vm.yield', ...(last.epeq ? ['ep.eq'] : [])], f = post.fields(doc, geom, mesh, result, names, { set: 'max' }); names.forEach((n, i) => pre.set(n, f[i])); }
    if (S.length > 1 && !many && ['static', 'transient', 'explicit', 'harmonic', 'thermalT'].includes(T)) out.note = 'Highest values are from the last result only, because reading all ' + S.length + ' would take a while.';
    const put = (key, label, name, set, pick) => {
      let f; if (set === 'max' && pre.has(name)) { f = pre.get(name); if (!f) return null; } else try { f = post.field(doc, geom, mesh, result, name, { set }); } catch (e) { if (e.plain) return null; throw e; }
      const low = pick === 'min', at = low ? f.minAt : f.maxAt, v = low ? f.min : f.max; if (!at) return null;
      const it = { key, label, q: f.q, v, at: Object.assign({}, at, { partName: names.get(at.part) }), set: at.set != null ? S[at.set].label : f.setLabel }; if (low) it.low = true; items.push(it); it.field = f; return it;
    };
    const m = (() => { try { return post.mass(doc, geom, mesh); } catch (e) { return null; } })(); if (m) { out.mass = m.mass; out.centre = m.c; }
    if (/^thermal/.test(T)) { put('tmax', 'Highest temperature', 'T', over, 'max'); put('tmin', 'Lowest temperature', 'T', many ? 'min' : 'last', 'min'); put('flux', 'Largest heat flux', 'q.sum', 'last', 'max'); out.reactions = post.reactions(doc, geom, mesh, result, {}); if (!out.reactions.ok) warn.push('Heat in and heat out differ by ' + (100 * out.reactions.gap).toFixed(1) + '%.'); }
    else if (T === 'modal' || T === 'buckling') {
      out[T === 'modal' ? 'frequencies' : 'factors'] = S.map((s) => (T === 'modal' ? s.freq : s.factor)); if (result.modes) out.modes = result.modes;
      items.push(T === 'modal' ? { key: 'f1', label: 'First frequency', q: 'freq', v: S[0].freq, set: S[0].label } : { key: 'load', label: 'Load multiplier', q: 'none', v: S[0].factor, set: S[0].label });
      if (T === 'buckling' && Math.abs(S[0].factor) < 1) warn.push('The load multiplier is below 1, so the part buckles before the full load is reached.');
      if (T === 'modal' && S.some((s) => s.freq != null && s.freq < 1e-2 * (last.freq || 1))) warn.push('Some modes are near 0 Hz. The model can move freely: check the supports and connections.');
    } else {
      const d = put('disp', 'Largest deformation', 'u.sum', over, 'max'), s = T === 'topo' ? null : put('stress', 'Highest equivalent stress', 's.vm', over, 'max');
      if (T === 'topo' && (last.dens || result.dens)) { const w = last.dens || result.dens, mm = masses(C); let a = 0, b = 0; for (let e = 0; e < C.I.ne; e++) { a += w[e] * mm[4 * e]; b += mm[4 * e]; } items.push({ key: 'kept', label: 'Material kept', q: 'percent', v: a / b }); }
      if (T === 'random' && last.factor) for (const it of items) it.label += ' (' + last.factor + ' sigma)';
      if (s && ['static', 'transient', 'explicit'].includes(T)) {
        const sf = put('safety', 'Lowest safety factor', 'sf.vm.yield', over, 'min'); let on = 'yield'; const su = sf ? null : put('safety', 'Lowest safety factor on ultimate strength', 'sf.max.ult', over, 'min'); if (su) on = 'ultimate'; const g = sf || su;
        if (g && g.v < 1) warn.push('The stress passes the ' + on + ' strength in “' + g.at.partName + '”.' + (on === 'yield' && !last.epeq ? ' The material is treated as elastic, so the real part would yield and share the load differently.' : ''));
        if (last.epeq) { const p = put('plastic', 'Largest plastic strain', 'ep.eq', over, 'max'); if (p && !(p.v > 0)) items.pop(); }
        if (last.contact && Object.keys(last.contact).length) put('contact', 'Highest contact pressure', 'c.pressure', 'last', 'max');
        if (/fixed|disp|simpleSup|cylSup|remoteDisp/.test((an && an.loads.map((l) => l.kind).join()) || '') && s.at.node != null && C.I.blocks.some((b) => b.solid && b.part === s.at.part)) for (const l of an.loads) if (!l.off && ['fixed', 'disp', 'simpleSup', 'cylSup'].includes(l.kind) && l.scope && T === 'static') { let on = false; try { on = TR.mesh.pick(doc, geom, mesh, l.scope).nodes.includes(s.at.node); } catch (e) { /* an empty scope */ } if (on) { warn.push('The highest stress is right on “' + l.name + '”. Stress at a perfectly stiff support keeps rising as the mesh gets finer, so read it a little away from there.'); break; } }
      }
      if (T === 'static') {
        try { const e = post.energyError(doc, geom, mesh, result, {}); out.energy = e.energy; out.error = e.percent; items.push({ key: 'error', label: 'Estimated mesh error', q: 'percent', v: e.percent / 100 }); if (e.percent > 15) warn.push('The estimated mesh error is ' + e.percent.toFixed(0) + '%. A finer mesh will change the stresses.'); } catch (e) { if (!e.plain) throw e; }
        out.reactions = post.reactions(doc, geom, mesh, result, {}); if (out.reactions.rows.length && !out.reactions.ok) warn.push('Reactions and applied loads differ by ' + (100 * out.reactions.gap).toFixed(1) + '%.');
        if (d && an && !an.set.large) { const X = mesh.X, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < X.length; i++) { const c = i % 3; if (X[i] < lo[c]) lo[c] = X[i]; if (X[i] > hi[c]) hi[c] = X[i]; } const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]); if (d.v > 0.05 * size) warn.push('The deformation is ' + ((100 * d.v) / size).toFixed(0) + '% of the size of the model. Turn on large deflection.'); }
      }
      if (T === 'harmonic' && d) { let b = -1, k = 0; S.forEach((q, i) => { let mx = 0; for (let j = 0; j < q.u.length; j++) { const x = sq(q.u[j]) + (q.ui ? sq(q.ui[j]) : 0); if (x > mx) mx = x; } if (mx > b) { b = mx; k = i; } }); items.push({ key: 'peak', label: 'Frequency of the largest response', q: 'freq', v: S[k].freq, set: S[k].label }); }
    }
    for (const it of items) delete it.field;
    if (result.ok === false && !warn.some((w) => /converge|finish/i.test(w))) warn.unshift('The solution didn’t finish. These numbers are from the last step that did.');
    out.warnings = [...new Set(warn)]; return out;
  };

  /* a mesh study. rows: [{h | nn | ne, v, label}] in any order; o: {tol: 0.02, dim: 3}
     -> {rows: finest last, with change (share), order, extrapolated, band (likely error of the finest, share), status, text}
     Order and limit from the last three meshes (Richardson, unequal ratios); band is the grid convergence index with a factor of 1.25. */
  post.convergence = function (rows, o) {
    o = Object.assign({ tol: 0.02, dim: 3 }, o); const R = rows.map((r) => Object.assign({}, r, { h: r.h || Math.pow(r.nn || r.ne || 1, -1 / o.dim) })).sort((a, b) => b.h - a.h), n = R.length;
    R.forEach((r, i) => (r.change = i ? (r.v - R[i - 1].v) / (Math.abs(r.v) || 1) : NaN)); const out = { rows: R, order: NaN, extrapolated: NaN, band: NaN, status: 'more', text: 'Solve on at least two mesh sizes to see whether the result settles.' }; if (n < 2) return out;
    const last = Math.abs(R[n - 1].change); out.status = last <= o.tol ? 'settled' : 'moving'; out.text = 'The last refinement changed the result by ' + (100 * last).toPrecision(2) + '%.';
    if (n >= 3) {
      const [c, m, f] = R.slice(-3), e32 = c.v - m.v, e21 = m.v - f.v, r21 = m.h / f.h, r32 = c.h / m.h, s = Math.sign(e32 / e21);
      if (e21 !== 0 && e32 !== 0 && s > 0) {
        let p = 2; for (let i = 0; i < 200; i++) { const q = Math.log((Math.pow(r21, p) - 1) / (Math.pow(r32, p) - 1)), w = Math.abs(Math.log(Math.abs(e32 / e21)) + q) / Math.log(r21); if (Math.abs(w - p) < 1e-10) { p = w; break; } p = 0.5 * (p + w); }
        out.order = p; if (p > 0.05) { out.extrapolated = f.v - e21 / (Math.pow(r21, p) - 1); out.band = Math.abs((1.25 * e21) / ((Math.pow(r21, p) - 1) * (f.v || 1))); }
        if (Math.abs(e21) >= 0.9 * Math.abs(e32) * Math.log(r21) / Math.log(r32) && last > o.tol) { out.status = 'growing'; out.text = 'The result keeps growing with every refinement. That usually means a sharp inside corner, a point load or a point support, where stress has no limit. Add a fillet or spread the load.'; out.extrapolated = out.band = NaN; }
      } else if (s < 0) out.text += ' It is swinging up and down, so the coarser meshes are too coarse to judge by.';
    }
    if (out.status === 'settled') out.text += ' That is within ' + (100 * o.tol).toPrecision(2) + '%, so this mesh is fine enough.' + (out.band === out.band ? ' Likely error: about ' + (100 * out.band).toPrecision(2) + '%.' : ''); else if (out.status === 'moving') out.text += ' Refine again.';
    return out;
  };
})();
