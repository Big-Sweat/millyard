/* Cribwork speed test: times the solver engines this computer has on two block models, for Help > Speed test.

   rows = await TR.speedTest(progress, { mid:[nx,ny,nz], large:[...], tests:['direct','iterative','modes'] })
     progress({ pct, text }) is called between steps; it may return a promise, and it may throw to stop.
     row = { model:'mid'|'large', size:[nx,ny,nz], eqs, test:'direct'|'iterative'|'modes', label, engine:'wasm'|'native'|'gpu', name, threads, seconds, speedup, ok, note }
     speedup is against one core with the browser engine on the same row's model and test (null when that was not run).
     ok = the answer agrees with the first engine's.
   Engines: one core WebAssembly always, all cores when TR.native is there, the graphics card when TR.gpu is there. */
(function () {
  'use strict';
  const TR = (globalThis.TR = globalThis.TR || {}), now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;

  /* stiffness of an 8-node brick with sides h, steel */
  function brick(h, E, nu) {
    const K = new Float64Array(576), g = 1 / Math.sqrt(3), la = (E * nu) / ((1 + nu) * (1 - 2 * nu)), mu = E / (2 * (1 + nu)), s = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];
    for (const p of s) {
      const x = p.map((v) => v * g), d = s.map((n) => [0, 1, 2].map((a) => { let v = n[a] / 8; for (let b = 0; b < 3; b++) if (b !== a) v *= 1 + n[b] * x[b]; return (v * 2) / h; })), w = (h / 2) ** 3;
      for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { const dot = d[i][0] * d[j][0] + d[i][1] * d[j][1] + d[i][2] * d[j][2]; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) K[(3 * i + a) * 24 + 3 * j + b] += w * (la * d[i][a] * d[j][b] + mu * d[i][b] * d[j][a] + (a === b ? mu * dot : 0)); }
    }
    return K;
  }
  /* a block of nx*ny*nz bricks, one end held, the other pulled down: { K, M, b, n, at: node, direction and position of the equations } */
  function block(nx, ny, nz, o) {
    const mx = nx + 1, my = ny + 1, h = 0.01, id = (i, j, k) => i + mx * (j + my * k), nn = mx * my * (nz + 1), held = !(o && o.free), eqOf = new Int32Array(3 * nn), ne = nx * ny * nz, eq = new Int32Array(24 * ne), ke = brick(h, 2.1e11, 0.3);
    let n = 0;
    for (let i = 0; i < nn; i++) for (let a = 0; a < 3; a++) eqOf[3 * i + a] = held && i % mx === 0 ? -1 : n++;
    for (let k = 0, e = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, e++) [id(i, j, k), id(i + 1, j, k), id(i + 1, j + 1, k), id(i, j + 1, k), id(i, j, k + 1), id(i + 1, j, k + 1), id(i + 1, j + 1, k + 1), id(i, j + 1, k + 1)].forEach((q, c) => { for (let a = 0; a < 3; a++) eq[24 * e + 3 * c + a] = eqOf[3 * q + a]; });
    const P = TR.la.pattern(n, [{ ne, m: 24, eq }]), K = TR.la.matrix(P), M = new Float64Array(n), b = new Float64Array(n), m = (7850 * h ** 3) / 8;
    for (let e = 0; e < ne; e++) { K.addElem(0, e, ke, 1); for (let q = 0; q < 24; q++) if (eq[24 * e + q] >= 0) M[eq[24 * e + q]] += m; }
    for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) b[eqOf[3 * id(nx, j, k) + 2]] = -10;
    const nodes = new Int32Array(n), dirs = new Uint8Array(n), coords = new Float64Array(3 * nn);
    for (let i = 0; i < 3 * nn; i++) if (eqOf[i] >= 0) { nodes[eqOf[i]] = (i / 3) | 0; dirs[eqOf[i]] = i % 3; }
    for (let i = 0; i < nn; i++) { coords[3 * i] = (i % mx) * h; coords[3 * i + 1] = (((i / mx) | 0) % my) * h; coords[3 * i + 2] = ((i / (mx * my)) | 0) * h; }
    return { K, M, b, n, at: { nodes, dirs, coords } };
  }
  TR.speedBlock = block;

  const LABEL = { direct: 'Direct solver, one load', iterative: 'Iterative solver, one load', modes: 'First six natural frequencies' };
  TR.speedTest = async function (progress, o) {
    o = Object.assign({ mid: [40, 16, 16], large: [80, 26, 26], tests: ['direct', 'iterative', 'modes'] }, o);
    const la = TR.la, before = la.backend, tell = async (pct, text) => { if (progress) await progress({ pct, text }); await new Promise((r) => setTimeout(r, 0)); }, rows = [];
    la.use('wasm'); await la.ready();
    const engines = [{ id: 'wasm', name: 'One core, browser engine' }];
    if (TR.native) engines.push({ id: 'native', name: 'All cores, desktop engine' });
    if (TR.gpu) engines.push({ id: 'gpu', name: 'Graphics card' });
    if (o.engines) for (let i = engines.length - 1; i >= 0; i--) if (!o.engines.includes(engines[i].id)) engines.splice(i, 1);
    const models = ['mid', 'large'].filter((k) => o[k]), total = models.length * o.tests.length * engines.length;
    let done = 0;
    try {
      for (const model of models) {
        await tell(done / total, 'Building the ' + (model === 'mid' ? 'medium' : 'large') + ' block');
        const B = block(...o[model]);
        TR.la.symbolic(B.K.P); // the ordering is the same for every engine, so it is left out of the times
        for (const test of o.tests) {
          let ref = null, base = null;
          for (const e of engines) {
            const row = { model, size: o[model], eqs: B.n, test, label: LABEL[test], engine: e.id, name: e.name, threads: 1, seconds: null, speedup: null, ok: false, note: '' };
            await tell(done++ / total, LABEL[test] + ', ' + B.n.toLocaleString('en-US') + ' equations: ' + e.name.toLowerCase());
            try {
              let ans = null;
              const t = now();
              if (e.id === 'gpu') { if (test !== 'iterative' || typeof TR.gpu.pcg !== 'function') { continue; } const r = await TR.gpu.pcg(B.K, B.b, { tol: 1e-8, ...B.at }); if (!r || !r.x) continue; ans = r.x; }
              else {
                la.use(e.id); row.threads = la.threads();
                if (test === 'direct') { const F = la.factor(B.K); ans = F.solve(B.b); F.free(); }
                else if (test === 'iterative') ans = la.pcg(B.K, B.b, { tol: 1e-8, ...B.at }).x;
                else ans = la.eigs({ K: B.K, M: B.M, n: 6, check: false }).vals;
              }
              row.seconds = now() - t;
              if (!ref) { ref = ans; row.ok = true; if (e.id === 'wasm') base = row.seconds; } else { let d = 0, s = 0; for (let i = 0; i < ref.length; i++) { d += (ans[i] - ref[i]) ** 2; s += ref[i] ** 2; } row.ok = Math.sqrt(d / s) < (test === 'iterative' ? 1e-4 : 1e-6); }
              if (base) row.speedup = base / row.seconds;
            } catch (x) { if (x && x.cancelled) throw x; row.note = String((x && x.message) || x); }
            rows.push(row);
          }
        }
      }
    } finally { la.use(before === 'js' ? 'js' : before); }
    await tell(1, 'Done');
    return rows;
  };
})();
