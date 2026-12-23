/* Cribwork speed test: times the ways of solving the equations that this computer has, on blocks of a few sizes, for Project > Speed test.

   rows = await TR.speedTest(progress, { mid:[nx,ny,nz], large:[...], big: true|[...], huge: true|[...], tests:['direct','iterative','modes'], engines:['wasm','native','gpu'], software: false })
     progress({ pct, text, rows }) is called between steps, with what is finished so far; it may return a promise, and it may throw to stop.
     row = { model:'mid'|'large'|'big'|'huge', size:[nx,ny,nz], eqs, test:'direct'|'iterative'|'modes', label, engine:'wasm'|'native'|'gpu', name, threads, seconds, speedup, ok, note,
             prep, iters: for the iterative solver, seconds before the first iteration and how many there were ; skipped: seconds it would have taken, when it was left out for taking too long }
     speedup is against one core with the browser engine on the same row's model and test (null when that was not run).
     ok = the answer agrees with the first engine's.
   Engines: one core WebAssembly always, all cores when TR.native is there, the graphics card when TR.gpu is there (software: false leaves out a stand-in that is no real card).
   big (about 600,000 equations) and huge (about 1.5 million) are off unless asked for and only run the iterative solver; huge: true needs the desktop engine and 24 GB of memory.
   Every engine gets a small practice run first, so that building the card's programs isn't counted. The iterative times also go to TR.pace, which Automatic goes by. */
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
  const SIZE = { mid: [40, 16, 16], large: [80, 26, 26], big: [120, 40, 40], huge: [170, 53, 53] }, NAMED = { mid: 'medium', large: 'large', big: 'very large', huge: 'largest' }, MOST = { wasm: 30, native: 90, gpu: 90 }; // longest wait for one run on the two big blocks, seconds
  TR.speedTest = async function (progress, o) {
    o = Object.assign({ mid: SIZE.mid, large: SIZE.large, tests: ['direct', 'iterative', 'modes'] }, o);
    const la = TR.la, before = la.backend, rows = [], tell = async (pct, text) => { if (progress) await progress({ pct, text, rows: rows.slice() }); await new Promise((r) => setTimeout(r, 0)); };
    la.use('wasm'); await la.ready();
    let engines = [{ id: 'wasm', name: 'One core, browser engine' }];
    if (TR.native) engines.push({ id: 'native', name: 'All cores, desktop engine' });
    if (TR.gpu) { const i = o.software === false ? await TR.gpu.ready() : null; if (!i || (i.ok && !i.software)) engines.push({ id: 'gpu', name: 'Graphics card' }); }
    if (o.engines) engines = engines.filter((e) => o.engines.includes(e.id));
    if (o.huge === true && !(TR.native && TR.native.info().memory > 23.5e9)) o.huge = null; // a computer sold with 24 GB reports a little less
    const models = Object.keys(SIZE).filter((k) => o[k] && !(/big|huge/.test(k) && engines.length < 2)), plan = []; // with one engine there is nothing to compare
    for (const model of models) for (const test of o.tests) if (test === 'iterative' || !/big|huge/.test(model)) for (const e of engines) if (e.id !== 'gpu' || (test === 'iterative' && typeof TR.gpu.pcg === 'function')) plan.push({ model, test, e });
    const past = {}, cost = (q) => { const s = Array.isArray(o[q.model]) ? o[q.model] : SIZE[q.model]; return s[0] * s[1] * s[2] * (q.e.id !== 'wasm' ? 2 : /big|huge/.test(q.model) ? 0.1 : 8); }, all = plan.reduce((s, q) => s + cost(q), 0) || 1; let done = 0, B = null, at = '', group = '', ref = null, base = null;
    const run = async (id, test, B) => { // {seconds, threads, answer, prep, iters}
      let t = now(); if (id === 'gpu') { const r = await TR.gpu.pcg(B.K, B.b, { tol: 1e-8, ...B.at }), s = now() - t; if (!r || !r.x) return null; return { seconds: s, threads: 1, answer: r.x, iters: r.iters, r, prep: Math.max(0, Math.min(s, r.iterate > 0 ? s - r.iterate : (r.setup || 0) + (r.upload || 0) + (r.compile || 0))) }; }
      la.use(id); const threads = la.threads(); t = now(); if (test === 'direct') { const F = la.factor(B.K), answer = F.solve(B.b); F.free(); return { seconds: now() - t, threads, answer }; }
      if (test === 'iterative') { const r = TR.pace ? TR.pace.pcg(B.K, B.b, { tol: 1e-8, ...B.at, test: B.n > 20000 }) : la.pcg(B.K, B.b, { tol: 1e-8, ...B.at }); return { seconds: now() - t, threads, answer: r.x, iters: r.iters, prep: r.prep }; }
      const answer = la.eigs({ K: B.K, M: B.M, n: 6, check: false }).vals; return { seconds: now() - t, threads, answer };
    };
    try {
      if (o.tests.includes('iterative') && plan.length) { await tell(0, 'A small practice run first'); const S = block(20, 10, 10); for (const e of engines) try { await run(e.id, 'iterative', S); if (e.id === 'gpu' && TR.pace) TR.pace.warm(); } catch (x) { if (x && x.cancelled) throw x; /* the timed run says what is wrong */ } }
      for (const q of plan) {
        const { model, test, e } = q, size = Array.isArray(o[model]) ? o[model] : SIZE[model], big = /big|huge/.test(model);
        if (at !== model) { B = null; await tell(done / all, 'Building the ' + NAMED[model] + ' block'); B = block(...size); at = model; if (o.tests.some((t) => t !== 'iterative') && !big) la.symbolic(B.K.P); } // the ordering is the same for every engine, so it is left out of the times
        if (group !== model + test) { group = model + test; ref = base = null; }
        const row = { model, size, eqs: B.n, test, label: LABEL[test], engine: e.id, name: e.name, threads: e.id === 'native' && TR.native ? TR.native.threads() : 1, seconds: null, speedup: null, ok: false, note: '' };
        await tell(done / all, B.n.toLocaleString('en-US') + ' equations, ' + (test === 'iterative' ? '' : LABEL[test].toLowerCase() + ', ') + { wasm: 'one core', native: 'all cores', gpu: 'graphics card' }[e.id]); done += cost(q);
        const p = past[e.id + test], guess = big && p ? p.seconds * (B.n / p.n) ** 1.35 : 0; // iterations grow with size too
        if (guess > MOST[e.id]) { row.skipped = guess; row.note = 'Would take about ' + (guess < 90 ? Math.round(guess / 10) * 10 + ' seconds.' : Math.round(guess / 60) + ' minutes.'); rows.push(row); continue; }
        try {
          let r = await run(e.id, test, B); if (!r) continue; if (r.seconds < 1 && test === 'iterative') { const again = await run(e.id, test, B); if (again && again.seconds < r.seconds) r = again; } // short times jump about: the better of two
          row.seconds = r.seconds; row.threads = r.threads; past[e.id + test] = { seconds: r.seconds, n: B.n }; if (r.iters) { row.iters = r.iters; row.prep = r.prep; }
          if (e.id === 'gpu' && TR.pace) TR.pace.card(B.K, Object.assign({}, r.r, { time: r.seconds - r.prep, ok: r.r.ok }), { prep: r.prep, tol: 1e-8, test: 1 });
          if (!ref) { ref = r.answer; row.ok = true; if (e.id === 'wasm') base = row.seconds; } else { let d = 0, s = 0; for (let i = 0; i < ref.length; i++) { d += (r.answer[i] - ref[i]) ** 2; s += ref[i] ** 2; } row.ok = Math.sqrt(d / s) < (test === 'iterative' ? 1e-4 : 1e-6); }
          if (base) row.speedup = base / row.seconds;
        } catch (x) { if (x && x.cancelled) throw x; row.note = String((x && x.message) || x); }
        rows.push(row);
      }
    } finally { la.use(before === 'js' ? 'js' : before); }
    await tell(1, 'Done');
    return rows;
  };
})();
