/* One of several solver workers. The page sends { id, fn, a } and gets { id, r } or { id, error } back. A message with id 0 gets no answer. */
importScripts('base.js', 'fast-wasm.js', 'fast.js', 'coat.js', 'mie.js', 'shapes.js', 'po.js', 'mesh.js', 'solve.js', 'remesh.js', 'mom.js', 'map.js', 'io.js', 'checks.js', 'bench.js', 'coats.js');
(function () {
  'use strict';
  const SW = globalThis.SW, look = (a) => SW.look(a[0], a[1]); let model = null;
  /* typed arrays moved to shared memory where the browser allows it, so every worker reads one copy */
  const share = (o) => { if (typeof SharedArrayBuffer === 'undefined' || !globalThis.crossOriginIsolated) return o; const go = (v) => { if (ArrayBuffer.isView(v)) { const s = new v.constructor(new SharedArrayBuffer(v.byteLength)); s.set(v); return s; } if (v && typeof v === 'object' && !Array.isArray(v)) { const r = {}; for (const k in v) r[k] = go(v[k]); return r; } return v; }; return go(o); };
  /* full-wave meshes this worker has already read, by name */
  const kept = new Map(), ready = (q) => { let g = kept.get(q.name); if (!g) { if (kept.size > 2) kept.delete(kept.keys().next().value); kept.set(q.name, (g = SW.mom.ready(q.mesh, q.closed))); } return g; };
  const recut = (M, lam, per) => { const h = SW.meshSize(M, lam, per), mesh = share(SW.remesh(M, h)), fc = SW.shapes.facets(mesh); let L = 0; for (let t = 0; t < fc.n; t++) for (let c = 0; c < 3; c++) { const a = 9 * t + 3 * c, b = 9 * t + 3 * ((c + 1) % 3); L += Math.hypot(fc.V[a] - fc.V[b], fc.V[a + 1] - fc.V[b + 1], fc.V[a + 2] - fc.V[b + 2]); } return { mesh, closed: M.closed, N: SW.mom.basis(mesh).N, n: fc.n, side: L / 3 / fc.n, longest: fc.longest, V: share({ V: Float32Array.from(fc.V) }).V, lo: M.lo, size: M.size }; };
  const jobs = {
    recut: ({ lam, per }) => recut(model, lam, per),
    recase({ id }) { const c = SW.cases[id]; return recut(SW.mesh.prepare(c.make()), SW.c0 / c.f, c.per); },
    /* one member of a team; every member gets the same call with its own rank */
    wave({ q, rank }) { const g = ready(q), at = (a) => look(a); SW.mom.run(g, { k: q.k, tx: q.tx.map(at), asks: q.asks.map(([i, r]) => [i, at(r)]), room: q.room, S: q.S, layers: q.layers, part: q.part }, rank); return q.room.size > 1 ? 1 : { X: q.room.X, out: q.room.out }; },
    waveMap: ({ q, tx, rx, k, pol, col, layers }) => { const g = ready(q); return SW.map({ fc: g.fc, lo: q.lo, size: q.size }, look(tx), look(rx), k, pol, { g, col }, layers); },
    model(m) { model = m; },
    async open({ name, bytes, sag }) { return SW.io.read(name, bytes, sag); },
    prepare: ({ P, T, scale }) => { if (scale && scale !== 1) P = P.map((v) => v * scale); return share(SW.mesh.prepare({ P, T })); },
    /* items: [{ tx: [theta, phi], to: [{ k, rx }] }]  ->  four echo areas per receiver, HH VV HV VH, in square metres */
    solve: ({ items, o }) => items.map((q) => SW.ray.solve(model, look(q.tx), q.to.map((t) => ({ k: t.k, rx: look(t.rx) })), o).map(SW.ray.sigma)),
    mie: ({ R, fs, layers }) => fs.map((f) => SW.mie.rcs(R, f, layers)),
    map: ({ tx, rx, k, pol, layers }) => SW.map(model, look(tx), look(rx), k, pol, null, layers),
    check: ({ id, got }) => SW.runCheck(SW.checks.find((c) => c.id === id), got)
  };
  onmessage = async (e) => { const { id, fn, a } = e.data; try { const r = await jobs[fn](a); if (id) postMessage({ id, r }); } catch (x) { if (id) postMessage({ id, error: String((x && x.message) || x) }); } };
})();
