/* Rillwork: linear solves on the graphics card. Does nothing without the desktop program or its addon.
   Every answer is checked in double precision before it is used; whatever goes wrong, the processor solves the same system instead. */
(function () {
  'use strict';
  const root = typeof self !== 'undefined' ? self : globalThis,
    MR = root.MR,
    host = root.MRHOST;
  if (!MR || !MR.AMG || !host || !host.addons || !host.require || MR.gpu) return;
  const say = text => {
      console.warn('Graphics card: ' + text); // the log file
      if (typeof postMessage === 'function' && typeof document === 'undefined') postMessage({ ev: 'log', text: 'Graphics card: ' + text }); // the console of the page
    },
    now = () => performance.now();
  let api;
  try {
    api = host.require(host.addons.replace(/[\\/]*$/, '/') + 'millrace-gpu.node');
    if (typeof api.list !== 'function') throw Error('this program does not offer Node-API');
  } catch (e) {
    say('its addon could not be loaded, so everything runs on the processor (' + String(e.message).split('\n')[0] + ').');
    return;
  }
  const conf = (MR.parallel = Object.assign({ threads: 0, gpu: 'auto', devices: [] }, MR.parallel)),
    test = host.gpuTest || {}; // for our own checks: {cpu, nofp64, split, strict, lib, force}

  /* ---------- devices ---------- */
  let devs = null, // every device found; null: not looked yet
    active = [], // numbers of the devices in use
    chosen = null; // what use() asked for; null: the settings decide
  const look = () => {
    if (devs) return devs;
    let r;
    try {
      r = api.list({ ...test, threads: conf.threads || Math.min(8, Math.max(1, (host.cores || 4) >> 1)) });
    } catch (e) {
      r = e.message;
    }
    devs = typeof r === 'string' ? [] : r;
    if (typeof r === 'string') say(r + '. Everything runs on the processor.');
    return devs;
  };
  const drop = (i, why) => {
    if (!devs[i].failed) {
      const left = devs.some((d, k) => k !== i && !d.failed && !(chosen || conf.devices || []).some(id => id !== devs[i].id && id !== d.id));
      say(devs[i].name + ': ' + why + '. The run goes on with ' + (left && !test.alone ? 'what is left.' : 'the processor.'));
    }
    devs[i].failed = why;
    settled = false; // another card may take over
  };
  /* A box of nx * ny * nz cells, thin ones at the bottom. drift: flow along x, so that the matrix is not symmetric */
  const bounds = new Float64Array(4),
    sample = (nx, ny, nz, drift) => {
      const n = nx * ny * nz,
        ia = new Int32Array(n + 1),
        ja = new Int32Array(6 * n),
        a = new Float64Array(6 * n),
        d = new Float64Array(n),
        b = new Float64Array(n),
        h = Float64Array.from({ length: ny }, (_, j) => 0.02 * Math.pow(50, j / ny));
      let q = 0;
      for (let k = 0, c = 0; k < nz; k++)
        for (let j = 0; j < ny; j++)
          for (let i = 0; i < nx; i++, c++) {
            const add = (e, g) => ((ja[q] = e), (a[q++] = -g), (d[c] += g));
            if (k) add(c - nx * ny, h[j]);
            if (j) add(c - nx, 2 / (h[j] + h[j - 1]));
            if (i) add(c - 1, h[j] * (1 + drift));
            if (i < nx - 1) add(c + 1, h[j]);
            if (j < ny - 1) add(c + nx, 2 / (h[j] + h[j + 1]));
            if (k < nz - 1) add(c + nx * ny, h[j]);
            if (!i) d[c] += h[j] * (2 + drift);
            ia[c + 1] = q;
            b[c] = h[j] * (Math.sin((7 * i) / nx + (3 * k) / nz) + (((c * 7919) % 1013) / 1013 - 0.5));
          }
      return { n, ia, ja: ja.slice(0, q), a: a.slice(0, q), d, b };
    };
  const solveSample = (i, M, sym, its) => {
    const h = api.system(i, M.n, M.ja.length),
      o = new Float64Array(10),
      x = new Float64Array(M.n);
    const e = api.hierarchy(h, M.ia, M.ja, M.a, false, o) || api.solve(h, M.ia, M.ja, M.a, M.d, x, M.b, 1e-12, its, sym, o);
    return { h, e, o, x };
  };
  /* Before a device is used it solves systems whose progress is known. A driver that compiles the kernels wrongly shows here, not in someone's results */
  const PROOF = [
    [0, true, 6, 6.37e-4],
    [3, false, 6, 7.01e-7],
  ];
  const prove = i => {
    for (const [drift, sym, its, known] of PROOF) {
      const M = sample(20, 18, 8, drift),
        r = (drift && M.d.forEach((v, c) => (M.d[c] = 1.15 * v)), solveSample(i, M, sym, its));
      api.release(r.h);
      if (test.show) console.log('proof', drift, r.e, r.o[1]);
      // the call reports "did not converge" on purpose: the goal is out of reach in so few steps
      if (r.e && r.e !== -1002) return api.why(r.e);
      if (!(r.o[1] > 0 && r.o[1] < 2.5 * known)) return 'it solves a test system too slowly or wrongly (residual ' + r.o[1].toExponential(1) + ')';
    }
    const M = sample(20, 18, 8, 3),
      h = api.system(i, M.n, M.ja.length),
      o = new Float64Array(10),
      X = [0, 1, 2].map(() => new Float64Array(M.n)),
      B = [1, 2, 3].map(k => M.b.map((v, c) => v * k + (c % k)));
    for (let c = 0; c < M.n; c++) M.d[c] *= 1.4;
    const e = api.hierarchy(h, M.ia, M.ja, M.a, true, o) || api.relax(h, M.ia, M.ja, M.a, M.d, 3, ...X, ...B, 1e-4, 40, true, 0, bounds, o);
    api.release(h);
    if (test.show) console.log('proof sweeps', e, o[0], o[1]);
    return e ? api.why(e) : o[0] > 16 ? 'its block sweeps do not work as they should' : '';
  };
  const ready = i => {
    const d = devs[i];
    if (d.failed) return false;
    if (d.ready) return true;
    let e = '';
    try {
      e = api.open(i);
      if (e) e = 'its kernels could not be built (' + e.trim() + ')';
      else if ((e = prove(i))) e = 'it failed the self-test (' + e + ')';
    } catch (x) {
      e = x.message;
    }
    if (e) drop(i, e);
    return (d.ready = !e);
  };
  // milliseconds for one solve of a system of about 100,000 cells; the first run warms up
  let yard = null;
  const measure = i => {
    const d = devs[i];
    if (d.ms) return d.ms;
    yard = yard || sample(64, 40, 40, 0);
    const o = new Float64Array(10);
    try {
      const h = api.system(i, yard.n, yard.ja.length);
      let e = api.hierarchy(h, yard.ia, yard.ja, yard.a, false, o),
        best = Infinity;
      for (let k = 0; k < 4 && !e; k++) {
        const t = now();
        e = api.solve(h, yard.ia, yard.ja, yard.a, yard.d, new Float64Array(yard.n), yard.b, 0.05, 40, true, o);
        if (k) best = Math.min(best, now() - t);
      }
      api.release(h);
      if (e) drop(i, api.why(e));
      return (d.ms = e ? Infinity : best);
    } catch (x) {
      drop(i, x.message);
      return Infinity;
    }
  };
  let settled = false; // the choice of devices is made and holds until something changes
  const pick = () => {
    if (settled) return active;
    active = [];
    if (chosen ? chosen.length : conf.gpu !== 'off') {
      const want = chosen || conf.devices || [];
      let list = [...look().keys()].filter(i => !want.length || want.includes(devs[i].id)).filter(ready);
      if (list.length > 1) list = list.filter(i => measure(i) < Infinity).sort((a, b) => measure(a) - measure(b));
      active = list.slice(0, 1);
    }
    settled = true;
    return active;
  };

  /* ---------- card or processor? ----------
     Each kind of system on each mesh size is tried on both, and the faster one keeps it for the rest of the session. */
  const FEWEST = 8000, // below this the start of the kernels alone costs more than the solve
    trials = new Map();
  let forced = false; // speed test: every solve above the size limit goes to the card, whatever the trials said
  const trial = (kind, n, nnz) => {
    const key = kind + ' ' + n + ' ' + nnz + ' ' + active.join();
    let t = trials.get(key);
    if (!t) trials.set(key, (t = { card: [], cpu: [], best: test.force ? 'card' : '' }));
    return t;
  };
  const turn = t => {
    if (forced) return 'card';
    if (t.best) return t.best;
    const a = t.card.slice(1), // the first one includes the preparation
      b = t.cpu.slice(1),
      least = v => Math.min(...v);
    if (a.length && t.cpu.length) {
      if (t.cpu[0] > 6 * least(a) || (b.length > 1 && a.length > 1 && least(b) > least(a))) return (t.best = 'card');
      if (least(a) > t.cpu[0] || (b.length > 1 && a.length > 1)) return (t.best = 'cpu');
    }
    return t.card.length < 2 ? 'card' : t.cpu.length <= t.card.length - 2 || a.length > 1 ? 'cpu' : 'card';
  };

  /* ---------- solving on the card ---------- */
  const out = new Float64Array(10),
    LOST = [-4, -6, -1000], // not enough memory
    MISS = [-1001, -1002, -1003]; // no usable answer
  /* Systems on the card. Those of a mesh that was replaced go as soon as solves of another size have taken over, and the longest unused ones when
     memory runs short; whoever still needs one gets it built again. */
  let live = [],
    turnNo = 0;
  const free = (O, g) => {
    api.release(g.h);
    live = live.filter(e => e.g !== g);
    if (O && O.gpu === g) O.gpu = null;
  };
  const tidy = short => {
    let n = 0;
    for (const e of live.slice()) {
      const O = e.O.deref();
      if (O && O.gpu === e.g && turnNo - e.used < (short ? 1 : 400)) continue;
      free(O, e.g);
      n++;
    }
    return n;
  };
  // runs f(state) for a solver object with its state on the present device; false: x is unchanged and the processor has to do it
  const attempt = (O, n, nnz, f) => {
    const dev = pick()[0];
    if (dev === undefined || O.cpuOnly) return false;
    let g = O.gpu,
      e = 0;
    if (g && g.dev !== dev) {
      free(O, g);
      g = null;
    }
    for (let round = 0; ; round++) {
      try {
        if (!g) {
          if (!round) tidy(false);
          g = O.gpu = { dev, h: api.system(dev, n, nnz), built: false, first: 0 };
          live.push({ g, O: new WeakRef(O), used: 0 });
        }
        live.find(q => q.g === g).used = ++turnNo;
        e = f(g);
      } catch (x) {
        drop(dev, x.message);
        e = 1;
      }
      if (!e) {
        O.last = { it: out[0], residual: out[1], ms: out[2] + out[3] + out[4] + out[5], parts: Array.from(out), on: devs[dev].name };
        O.misses = 0;
        return true;
      }
      if (O.gpu) free(O, O.gpu);
      g = null;
      if (round || !LOST.includes(e) || !tidy(true)) break; // short of memory: once more with everything else gone
    }
    if (e === 1) return false;
    const why = api.why(e);
    if (LOST.includes(e)) {
      say(`${devs[dev].name}: ${why} for a system of ${n} cells, which stays on the processor.`);
      O.cpuOnly = true;
    } else if (!MISS.includes(e)) drop(dev, why);
    else if ((O.misses = (O.misses || 0) + 1) === 3) {
      say(`${devs[dev].name} did not get one of the equations solved (${why}). The processor takes it over.`);
      O.cpuOnly = true;
    }
    return false;
  };
  let paused = false; // while the speed test times the processor
  const usable = n => !paused && (test.force || n >= FEWEST) && (chosen || conf.gpu !== 'off') && !(settled && !active.length) && pick().length > 0;

  /* multigrid: pressure, temperature, species */
  const A = MR.AMG.prototype,
    setup0 = A.setup,
    solve0 = A.solve;
  A.setup = function (a, d, rebuild) {
    this.held = null;
    if (!this.cpuOnly && usable(this.L[0].n)) {
      this.held = { a, d, rebuild: rebuild || !this.ready, forced: !this.ready };
      this.ready = true; // set to false by the solver when the next matrix has nothing in common with this one
      return;
    }
    setup0.call(this, a, d, rebuild || !this.host);
    this.host = true;
  };
  A.solve = function (x, b, tol, max, sym) {
    const m = this.held;
    this.solved = false;
    if (!m) return solve0.call(this, x, b, tol, max, sym);
    const { n, ia, ja } = this.L[0],
      t = trial(sym ? 'even' : 'uneven', n, ja.length),
      t0 = now();
    if (turn(t) === 'card') {
      const good = attempt(this, n, ja.length, g => {
        // the hierarchy follows the matrix when it has to, or when it no longer works as well as it did
        if (!g.built || m.forced || (m.rebuild && g.its > 1.3 * g.first + 1)) {
          const e = api.hierarchy(g.h, ia, ja, m.a, false, out);
          if (e) return e;
          g.built = true;
          g.first = 0;
        }
        const e = api.solve(g.h, ia, ja, m.a, m.d, x, b, sym ? tol : 0.25 * tol, sym ? Math.ceil(1.5 * max) : 2 * max, !!sym, out);
        g.its = out[0] / Math.max(1, -Math.log10(Math.max(tol, 1e-14)));
        g.first = g.first ? Math.min(g.first, g.its) : g.its;
        return e;
      });
      this.solved = good; // the native core starts a temperature solve again when it ran out of steps, but not one that is done
      if (good) {
        this.host = false; // the levels kept for the processor are out of date
        if (!t.best) t.card.push(now() - t0);
        return this.last.it;
      }
    }
    setup0.call(this, m.a, m.d, m.rebuild || !this.host);
    this.host = true;
    this.last = null;
    this.held = null; // another go at the same matrix is the processor's as well
    const it = solve0.call(this, x, b, tol, max, sym);
    if (!t.best) t.cpu.push(now() - t0);
    return it;
  };

  /* incomplete factors: momentum, turbulence, species */
  const I = MR.ILU.prototype,
    factor0 = I.factor,
    solve1 = I.solve,
    solveAll0 = I.solveAll;
  I.factor = function (a, d) {
    this.held = null;
    if (!this.cpuOnly && usable(this.n)) {
      this.held = { a, d, fresh: true, done: false };
      return;
    }
    factor0.call(this, a, d);
  };
  const sweeps = new WeakMap(); // unknown -> how many sweeps it needed last time
  const relax = (F, X, B, tol, max, limits) => {
    bounds.set(limits ? [1, limits.lo, limits.hi, limits.least] : [0, 0, 0, 0]);
    const m = F.held,
      { n, ia, ja } = F,
      k = X.length,
      t = trial('strong' + k, n, ja.length),
      t0 = now(),
      cpu = () => {
        if (!m.done) factor0.call(F, m.a, m.d);
        m.done = true;
        F.last = null;
        if (solveAll0 && (k > 1 || limits)) solveAll0.call(F, X, B, tol, max, limits);
        else for (let i = 0; i < k; i++) solve1.call(F, X[i], B[i], tol, max);
        if (!t.best) t.cpu.push(now() - t0);
      };
    if (turn(t) !== 'card') return cpu();
    const good = attempt(F, n, ja.length, g => {
      if (!g.built) {
        const e = api.hierarchy(g.h, ia, ja, m.a, true, out);
        if (e) return e;
        g.built = m.fresh = true;
      }
      const e = api.relax(
        g.h,
        ia,
        ja,
        m.a,
        m.d,
        k,
        X[0],
        X[1] || X[0],
        X[2] || X[0],
        B[0],
        B[1] || B[0],
        B[2] || B[0],
        tol,
        60,
        m.fresh,
        sweeps.get(X[0]) || 0,
        bounds,
        out,
      );
      m.fresh = false;
      sweeps.set(X[0], out[9]);
      return e;
    });
    if (!good) return cpu();
    if (!t.best) t.card.push(now() - t0);
  };
  I.solve = function (x, b, tol, max) {
    if (this.held) relax(this, [x], [b], tol, max);
    else solve1.call(this, x, b, tol, max);
  };
  // limits belong to the native core's call: {lo, hi, least} keeps values between lo and hi times what they were and above least
  I.solveAll = function (X, B, tol, max, limits) {
    if (this.held) relax(this, X, B, tol, max, limits);
    else if (solveAll0) solveAll0.call(this, X, B, tol, max, limits);
    else X.forEach((x, i) => solve1.call(this, x, B[i], tol, max));
  };

  const change = () => {
    settled = false;
    active = [];
    trials.clear();
    wholes.clear();
  };
  /* ---------- a whole iteration on the card ----------
     Steady flow, laminar, SST or Spalart-Allmaras, at constant density or of an ideal gas, with or without temperature. The fields stay on the card; reading one of them in JavaScript
     brings them all back first. Whatever is not covered runs on the processor for the whole iteration, never half and half. */
  const S0 = MR.Solver && MR.Solver.prototype,
    iterate0 = S0 && S0.iterate,
    CELL = ['u', 'v', 'w', 'p', 'k', 'e', 'nt', 'mut'],
    FACE = ['md', 'uf', 'ubar'],
    EDGE = ['ub', 'vb', 'wb', 'pb', 'kb', 'eb', 'ntb', 'mw', 'ws', 'utau', 'ys', 'yp'],
    // read and written by the card only when temperature or a gas is computed there
    MORE = ['T', 'rho', 'mu', 'DU', 'Tb', 'rhob', 'mub', 'gamb', 'fix', 'q'],
    ALL = [...CELL, ...FACE, ...EDGE, 'gr', ...MORE],
    KNOWN = new Set(['material-models', 'turbulence-models', 'thermal', 'species', 'boundaries', 'particles']), // add-ons without an "active" question that are looked at below
    READS = new Set(['field', 'init', 'save', 'load']); // hooks that leave an iteration as it is
  const flowOut = new Float64Array(32);
  const flowLeast = test.least || 20000, // cells
    wholes = new Map(), // which side does a whole iteration faster, by device, size and model
    noted = new WeakMap();
  let flows = [], // fields and matrices on the card, with the solver they belong to
    ranWhole = false; // the last iteration was a whole one on the card
  /* temperature on its way, gas, viscosity that follows temperature, the wall treatment of the thermal add-on (only for convection to the outside), and
     whether any of it needs the kernels with density and viscosity of each cell */
  const traits = S => {
    const s = S.s_,
      comp = !!S.comp,
      heat = comp || !!s.models.energy,
      suth = s.material.muModel === 'sutherland',
      t = S.tx,
      tx =
        !!t &&
        !S.solid &&
        !t.rad &&
        !(S.m.pairs && S.m.pairs.length) &&
        !S.zb.some(b => b.type === 'wall' && ((+b.eext > 0 && b.thermal !== 'temp') || b.thermal === 'coupled'));
    return { comp, heat, suth, tx, vary: heat || suth || S.kind.includes(4) };
  };
  const plainSst = S => S.s_.models.prodLimit !== 'kato-launder'; // its two-layer option is for k-epsilon only
  /* why this case cannot run on the card, or '' */
  const uncovered = S => {
    const s = S.s_,
      me = s.methods,
      M = s.material,
      m = S.m,
      model = s.models.visc;
    const { comp, suth, tx, vary } = traits(S);
    if (S.tr) return 'transient flow';
    if (vary && !api.flowHeatPut) return 'temperature or gas';
    // models.js stands in front of SST and only passes it on, unless its own wall treatment or production limiter is switched on
    if (
      !['laminar', 'sst', 'sa'].includes(model) ||
      (S.xt && !(model === 'sst' && S.xt.family === 'sst' && plainSst(S))) ||
      (model === 'sst' && !(S.sstw && S.fam === 'sst'))
    )
      return 'turbulence model';
    if (!['constant', 'ideal-gas'].includes(M.density) || (M.muModel && !['constant', 'sutherland'].includes(M.muModel)) || S.inv) return 'material';
    const P = S._mp; // property models of models.js; heat from friction alone is covered
    if (P && (P.rho || P.mu || P.cp || P.kt || P.rheo)) return 'properties that change with temperature or shear';
    if (s.models.scalar) return 'tracer';
    if (comp && !S.hasP) return 'gas in a closed volume';
    if (comp && S.grav) return 'gravity in a gas';
    if (m.axi) return 'axisymmetric';
    if (me.grad === 'gg' || me.mom === 'central' || !['simple', 'simplec'].includes(me.scheme)) return 'method';
    if (S.zsrc.some(z => z.por || z.fx || z.fy || z.fz || z.q) || (S.grav && S.rhoOp !== M.rho)) return 'source terms';
    if (S.tx && !tx) return 'solids, radiation or joined walls';
    for (const k of [
      'ale',
      'jf',
      'ji',
      'vi',
      'vf',
      'msrc',
      'spin',
      'y0',
      'outSplit',
      'rgh',
      'solid',
      'sp',
      'dpm',
      'wind',
      'muf',
      'gf',
      'rhoVar',
      'varRho',
      'vofWall',
    ])
      if (S[k]) return 'add-on (' + k + ')';
    if (s.particles && s.particles.on) return 'particles';
    for (const [i, x] of MR.ext.entries())
      if (x.active ? x.active(S) : !KNOWN.has(x.id || x.name) && Object.keys(x).some(k => typeof x[k] === 'function' && !READS.has(k)))
        return 'add-on (' + (x.id || x.name || i) + ')';
    if (S.kind.some(k => k === 5 || (k === 6 && !comp))) return 'boundary type';
    if (vary && S.inlAny)
      for (const [q, o] of S.inl.entries())
        if (o && o.vals && (comp || suth || !['velocity-inlet', 'wall'].includes(S.zb[q].type))) return 'boundary values from a table';
    for (const b of S.zb) {
      if (
        b.type === 'mass-flow-inlet' ||
        ((vary ? /inlet|outlet|far/ : /outlet/).test(b.type) && b.turbBy && b.turbBy !== 'ratio' && b.turbBy !== 'mr')
      )
        return 'boundary type';
      for (const k in b)
        if (typeof b[k] === 'string' && /[-+*/^(]|\bt\b|\biter\b/.test(b[k]) && /(^|[^a-z])(t|iter)([^a-z(]|$)/i.test(b[k]))
          return 'boundary that changes with time';
    }
    const gr = S.card ? S.card.own.gr : S.gr; // looking at S.gr itself would bring every field home
    if (!S.have || !gr.p || !gr.u || (model !== 'laminar' && !S.wd) || (model === 'sst' && !(S.wth && S.wthFor === S.wd))) return 'not started';
    if (model === 'sst' && !(MR.core && MR.core.nearWall)) return 'wall table missing';
    const h = S0.hold1;
    if (h.call({ local: true, thr: [0.1] }, 0, 0.5, 1) !== 0.2 || h.call({ local: true, thr: [0] }, 0, 0.5, 1) !== 0.03)
      return 'pace constants changed';
    return '';
  };
  /* functions of solver.js that the kernels stand for: a change in one of them turns this off until the kernels follow */
  const PRINTS = {
    iterate: 'l5hmi',
    grad: 'uwfauq',
    limit: '132aeyx',
    pbx: 'e9ghcg',
    pressureForce: '1qw76tp',
    through: '19tyu6f',
    hold1: 'k3smop',
    resid3: 'o0cs9o',
    faceU: 'fkb8b5',
    keepU: '1dksct8',
    flux: '1s3o3e5',
    outCoef: '1pcvi3r',
    pcorr: '1mm10ac',
    wallUpdate: '1rdom3b',
    applyBC: 'f1ntyc',
    wallVisc: 'lv6r88',
    sstWall: '1uh1nfl',
    omFace: 'vsrczk',
    strain: 'nwwft5',
    vort: 'xo5uxy',
    scalar: '1sdihmu',
    turbulence: 'hczktv',
    eddy: '6mpydf',
    inletU: 'xmq7bj',
    env: '1w5h9fl',
    along: '1nrqzwa',
    converged: 'yb8oli',
    energy: '172kett',
    props: '1ep2v04',
    gamma: '1mccsf3',
    sonicLimit: 'axx9rb',
    totalState: '1sfeeqv',
    totalPressureFace: '1e3fk1p',
    lid: '1esp0ep',
    bound: '12f3vtq',
  };
  const WALLS = { prepare: '1t8ox8e', solve: 'ndjkyb', walls: '46etm0' }; // the thermal add-on's
  const print = f => {
    let h = 0x811c9dc5;
    for (const c of f.toString().replace(/\s+/g, '')) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    return h.toString(36);
  };
  const FN =
    'iterate grad limit pbx pressureForce through hold1 resid3 faceU keepU flux outCoef pcorr wallUpdate applyBC wallVisc sstWall omFace strain vort scalar turbulence eddy inletU env along converged energy props gamma sonicLimit totalState totalPressureFace lid bound'.split(
      ' ',
    );
  // taken now, before the add-ons load: some of them put their own function in front of one of these. The native core knows what stood there before it
  const found = {};
  if (S0) {
    const core = MR.core && MR.core.prints ? MR.core.prints() : {};
    for (const k of FN) found[k] = core[k] || (S0[k] ? print(S0[k]) : 'missing');
  }
  const changed = S => [...FN.filter(k => PRINTS[k] !== found[k]), ...(S.tx ? Object.keys(WALLS).filter(k => WALLS[k] !== print(S.tx[k])) : [])];

  const twoSided = S => {
    const n = S.m.nc,
      nb = S.nb,
      sa = S.fam === 'sa';
    const z = (k, len) => S[k] || (S[k] = new Float64Array(len));
    z('RX', n);
    return {
      cell: [S.u, S.v, S.w, S.p, S.k, sa ? S.nt : S.e, S.mut],
      bnd: [S.ub, S.vb, S.wb, S.pb, S.kb, sa ? S.ntb : S.eb, z('mw', nb), z('ws', nb), z('utau', nb), z('ys', nb)],
    };
  };
  const constants = S => {
    const s = S.s_,
      me = s.methods,
      ct = s.controls,
      m = S.m,
      nb = S.nb,
      M = s.material,
      sa = S.fam === 'sa',
      { comp, heat, suth, tx, vary } = traits(S),
      con = me.scheme === 'simplec' && !S.shock,
      alp = con ? 1 : ct.p,
      C = new Float64Array(44),
      Q = new Float64Array(4 * nb),
      X = vary ? new Float64Array(8 * nb) : null;
    let u0 = 0,
      out = 0;
    for (let i = 0; i < nb; i++) if (S.kind[i] < 2) u0 = Math.max(u0, Math.hypot(S.ub[i], S.vb[i], S.wb[i]));
    m.zones.forEach((z, q) => {
      const b = S.zb[q],
        E = S.ex[q];
      for (let f = z.start; f < z.start + z.count; f++) {
        const i = f - m.nInt;
        const kd = S.kind[i];
        if (vary) {
          const e = S.env(f);
          if (kd === 0 && heat) {
            const how = b.thermal === 'temp' ? 1 : tx && b.thermal === 'convection' ? 2 : 0;
            X[3 * nb + i] = how;
            if (how === 1 && tx) X[i] = E.T(e);
            else if (how === 2) {
              X[nb + i] = E.h(e);
              X[2 * nb + i] = E.Tinf(e);
            }
          } else if (kd === 2 || kd === 4 || kd === 6) X[i] = E.T(e);
          if (kd === 1) (X[4 * nb + i] = S.ub[i]), (X[5 * nb + i] = S.vb[i]), (X[6 * nb + i] = S.wb[i]);
          else if (kd === 6) {
            const d = [E.dx(e), E.dy(e), S.two ? 0 : E.dz(e)],
              U = (E.M(e) * Math.sqrt(S.gamma() * S.R * E.T(e))) / (Math.hypot(...d) || 1);
            d.forEach((v, k) => (X[(4 + k) * nb + i] = U * v));
          }
        }
        if (kd === 2 || (vary && (kd === 1 || kd === 4 || kd === 6))) {
          const e = S.env(f),
            mr = E.mr ? E.mr(e) : 10;
          if (kd === 2 || kd === 4) out = 1;
          if (kd !== 1) Q[i] = kd === 4 ? E.p0(e) : E.p(e);
          Q[nb + i] = (E.TI ? E.TI(e) : 5) / 100;
          Q[2 * nb + i] = mr;
          if (sa) {
            // nut / nu that gives the viscosity ratio mr
            let a = 0,
              c = mr + 10;
            for (let k = 0; k < 80; k++) {
              const x = (a + c) / 2;
              x ** 4 / (x ** 3 + 357.911) > mr ? (c = x) : (a = x);
            }
            Q[2 * nb + i] = (a + c) / 2;
          }
        }
        Q[3 * nb + i] = b.slip === 'slip' ? 1 : 0;
      }
    });
    C.set([comp ? 1 : M.rho, M.mu, ct.u, alp, S.lim ? S.limTol : 0, me.mom === 'first' ? 0 : 1, con ? 1 : 0, me.pace !== 'uniform' ? 1 : 0]);
    C.set(
      [
        u0,
        S.turb || comp || suth ? 1 : 0,
        ct.mut,
        S.mutCap || (sa ? 1e6 : 1e5),
        S.hasP ? -1 : S.ref0 || 0,
        ct.k,
        S.have ? 1 : 0,
        me.turb === 'first' ? 0 : 1,
        sa ? ct.k : ct.e,
        out,
        S.Uref || 0,
      ],
      8,
    );
    if (vary) {
      const f = x => (x ? 1 : 0);
      C.set(
        [f(comp), M.cp, S.R, s.general.pop, S.gamma(), M.kt / M.cp, M.Prt, ct.T, ct.rho, f(me.energy !== 'first'), f(suth), f(heat), f(S.shock)],
        20,
      );
      C.set(
        [
          f(comp || suth),
          comp ? (alp * (1 - ct.u)) / ct.u / 2 : 0,
          f(!comp && s.models.heating) + f(S._mp && S._mp.heat),
          f(tx),
          M.kt,
          S.limTol,
          f(S.turb),
        ],
        33,
      );
      const L = comp ? S.lid() : null; // highest speed and lowest temperature
      if (L) C.set([L.u, L.T], 40);
    }
    return { C, Q, X };
  };
  /* makes reads of the fields on this solver bring them back from the card */
  const guard = S => {
    if (S.card) return S.card;
    const G = { h: null, stale: false, own: {}, tried: '', off: '', since: 0, n: 0, denied: 0, best: Infinity, at: 0 };
    for (const k of ALL) {
      const more = MORE.includes(k);
      G.own[k] = S[k];
      Object.defineProperty(S, k, {
        configurable: true,
        enumerable: true,
        get() {
          if (G.stale && (G.vary || !more)) pull(S);
          return G.own[k];
        },
        set(v) {
          if (G.stale && (G.vary || !more)) pull(S);
          G.fresh = false;
          G.own[k] = v;
        },
      });
    }
    Object.defineProperty(S, 'card', { value: G, enumerable: false, configurable: true });
    return G;
  };
  const warmth = S => {
    // the arrays of a case with temperature or a gas, in the order of the engine; "what is given" is kept in bytes here
    const G = S.card;
    G.given = G.given || new Float64Array(S.nb);
    G.idle = G.idle || new Float64Array(S.nb);
    return { cell: [S.T, S.rho, S.mu, S.DU], bnd: [S.Tb, S.rhob, S.mub, S.gamb, G.idle, G.given] };
  };
  const pull = S => {
    const G = S.card,
      t0 = now();
    G.pulls = (G.pulls || 0) + 1;
    G.stale = false;
    const L = twoSided(S),
      m = S.m,
      share = G.share,
      gr = S.gr,
      grads = [gr.u, gr.v, S.two ? null : gr.w, S.shock ? gr.pl || (gr.pl = new Float64Array(3 * m.nc)) : gr.p];
    let e = api.flowGet(G.h, L.cell, [S.md, share], L.bnd, grads);
    if (!e && G.vary) {
      const H = warmth(S);
      e = api.flowHeatGet(G.h, H.cell, H.bnd, S.gr.T || null, S.rf);
      if (!e) S.fix.set(G.given);
    }
    if (e) {
      G.lost = e;
      say('the fields could not be read back (' + api.why(e) + '). The run goes on from iteration ' + G.since + '.');
      S.iter = G.since;
      return;
    }
    const r = S.s_.material.rho,
      { md, uf, ubar } = S;
    if (G.vary) for (let f = m.nInt; f < m.nf; f++) S.rf[f] = S.rhob[f - m.nInt];
    for (let f = 0; f < m.nf; f++) {
      uf[f] = md[f] / (G.vary ? S.rf[f] : r);
      ubar[f] = uf[f] - share[f];
    }
    if (S.yp)
      for (let f = m.nInt; f < m.nf; f++)
        if (S.kind[f - m.nInt] === 0) {
          const c = m.owner[f];
          S.yp[f - m.nInt] = ((S.Sm[f] / S.gD[f]) * S.utau[f - m.nInt] * (G.vary ? S.rho[c] : r)) / (G.vary ? S.mu[c] : S.s_.material.mu);
        }
    if (S.shock) S.grad('p', S.p, S.pb);
    if (G.vary && S.tx) {
      // what the thermal add-on keeps of its walls
      const { Tw, q } = S.tx,
        cp = S.s_.material.cp;
      for (let i = 0; i < S.nb; i++)
        if (S.kind[i] === 0) {
          const f = i + m.nInt;
          Tw[i] = S.Tb[i];
          S.q[i] = q[i] = (cp * S.gamb[i] * S.gD[f] * (Tw[i] - S.T[m.owner[f]] - S.along(S.gr.T, f, m.owner[f]))) / (S.Sm[f] || 1e-300);
        }
    }
    G.fresh = false; // JavaScript may write to what it was given
    G.since = S.iter;
    G.home = (G.home || 0) + now() - t0;
  };
  const push = S => {
    const G = S.card,
      L = twoSided(S),
      m = S.m,
      { md, uf, ubar } = S;
    G.share = G.share || new Float64Array(m.nf);
    for (let f = 0; f < m.nf; f++) G.share[f] = uf[f] - ubar[f];
    const { C, Q, X } = constants(S);
    let e = api.flowPut(G.h, C, Q, [...L.cell, S.shock ? S.gr.pl || null : S.gr.p], [md, G.share], L.bnd);
    if (!e && G.vary) {
      const H = warmth(S);
      G.given.set(S.fix);
      H.bnd[4] = S.q;
      if (S.tx) {
        // heat given at the wall; what the add-on writes into S.q is the heat that passes
        H.bnd[4] = Float64Array.from(S.q);
        m.zones.forEach((z, q) => {
          if (S.zb[q].type === 'wall' && S.zb[q].thermal === 'flux')
            for (let f = z.start; f < z.start + z.count; f++) H.bnd[4][f - m.nInt] = S.ex[q].q(S.env(f));
        });
      }
      e = api.flowHeatPut(G.h, X, H.cell, H.bnd, S.gr.T || null);
    }
    if (!e) {
      G.fresh = true;
      G.since = S.iter;
      G.pace = S.s_.methods.pace;
    }
    return e;
  };
  const build = (S, dev) => {
    const m = S.m,
      g = S.g,
      model = { laminar: 0, sst: 1, sa: 2 }[S.s_.models.visc],
      { comp, heat, vary } = traits(S);
    S.card.vary = vary;
    return api.flowNew(
      dev,
      {
        ...{
          n: m.nc,
          nInt: m.nInt,
          nf: m.nf,
          model,
          two: +S.two,
          vary: +vary,
          heat: +heat,
          comp: +comp,
          shock: +!!S.shock,
          owner: m.owner,
          neigh: m.neigh,
          ia: S.ia,
          ja: S.ja,
          pO: S.pO,
          pN: S.pN,
        },
        ...{
          rPx: S.rPx,
          rPy: S.rPy,
          rPz: S.rPz,
          rNx: S.rNx,
          rNy: S.rNy,
          rNz: S.rNz,
          Sx: g.Sx,
          Sy: g.Sy,
          Sz: g.Sz,
          Sm: S.Sm,
          gD: S.gD,
          fw: S.fw,
          sk: S.sk,
        },
        ...{ M: S.M, V: g.V, half: S.half, wd: S.wd, wth: S.wth, skf: S.skf, kinds: Uint8Array.from(S.kind) },
      },
      model === 1 ? MR.core.nearWall : null,
    );
  };
  const residuals = (S, o) => {
    const s = Math.max(o[3], 1e-30),
      res = { u: o[0] / s, v: o[1] / s };
    if (!S.two) res.w = o[2] / s;
    let ref = o[5];
    if (!ref) {
      const { nInt } = S.m;
      if (!S.card.area) {
        S.card.area = 0;
        for (let f = 0; f < nInt; f++) S.card.area += S.Sm[f];
      }
      ref = 0.05 * o[10] * S.s_.material.rho * S.card.area;
    }
    res.cont = o[4] / Math.max(ref, 1e-30);
    if (S.fam === 'sa') res.nut = o[6] / Math.max(o[7], 1e-30);
    else if (S.fam === 'sst') {
      res.omega = o[6] / Math.max(o[7], 1e-30);
      res.k = o[8] / Math.max(o[9], 1e-30);
    }
    if (S.card.vary && traits(S).heat) res.T = o[17] / Math.max(o[18], 1e-30);
    return res;
  };
  const leave = (S, why, quiet) => {
    const G = S.card;
    if (!quiet) say(why + '. This case runs on the processor.');
    if (G.stale) pull(S);
    if (G.h && typeof G.h !== 'number') {
      api.flowDrop(G.h);
      flows = flows.filter(q => q.h !== G.h);
    }
    G.h = null;
    G.off = why;
  };
  /* after a failure: the fields on the card, unless it gave wrong numbers. Then the run goes back to those of the last time they were here. */
  const rescue = (S, e) => {
    const G = S.card;
    G.stale = false;
    if (!(S.iter > G.since)) return;
    if (!MISS.includes(e)) return pull(S);
    say('its numbers cannot be trusted any more, so the run goes on from iteration ' + G.since + '.');
    S.iter = G.since;
  };
  /* memory of solvers that are gone; short: also that of others that still exist, whose fields come home first */
  const sweep = (short, but) => {
    for (const q of flows.slice()) {
      const S = q.S.deref();
      if (!S) {
        api.flowDrop(q.h);
        flows = flows.filter(o => o !== q);
      } else if (short && S !== but) leave(S, '', true);
    }
  };
  /* Where the flow runs along a far field, it goes neither in nor out: the sign of a speed of 1e-6 m/s on the card or 1e-13 on the processor decides whether the
     turbulence set outside applies there, and the two may well decide differently. Cells beside such faces, and a few around them, say nothing about turbulence.
     Returns null when there are none, or too many to leave out. */
  const undecided = S => {
    const m = S.m,
      { ia, ja } = S,
      cf = 1e-4 * Math.sqrt(S.gamma() * S.R * 300),
      out = new Uint8Array(m.nc);
    let edge = [],
      n = 0;
    for (let i = 0; i < S.nb; i++) {
      const f = i + m.nInt,
        c = m.owner[f];
      if (S.kind[i] !== 6 || out[c]) continue;
      const un = (G => G.u[c] * S.g.Sx[f] + G.v[c] * S.g.Sy[f] + G.w[c] * S.g.Sz[f])(S.card.own) / (S.Sm[f] || 1e-300);
      if (Math.abs(un) < cf) edge.push(c), (out[c] = 1), n++;
    }
    if (!n) return null;
    for (let ring = 0; ring < 5; ring++) {
      const next = [];
      for (const c of edge) for (let k = ia[c]; k < ia[c + 1]; k++) if (!out[ja[k]]) next.push(ja[k]), (out[ja[k]] = 1), n++;
      edge = next;
    }
    return n < m.nc / 4 ? out : null;
  };
  // what x leaves of the equation that stands in the solver's matrix, and the size of its terms
  const rest = (S, x, b) => {
    const { diag, a, ia, ja } = S;
    let r = 0,
      t = 0;
    for (let c = 0; c < x.length; c++) {
      let q = b[c] - diag[c] * x[c];
      for (let k = ia[c]; k < ia[c + 1]; k++) q -= a[k] * x[ja[k]];
      r += q * q;
      t += (diag[c] * x[c]) ** 2;
    }
    return [Math.sqrt(r), Math.sqrt(t)];
  };
  /* same state, one iteration on each side: the card is used only when both agree */
  const compare = S => {
    const G = S.card,
      keep = {};
    for (const k of ALL) if (k !== 'gr' && G.own[k]) keep[k] = Float64Array.from(G.own[k]);
    // the first boundary values of an iteration use the last gradients
    const slopes = {},
      walls = S.tx ? [S.tx.Tw.slice(), S.tx.q.slice()] : null;
    for (const k of ['p', 'pl', 'T']) if (G.own.gr[k]) slopes[k] = Float64Array.from(G.own.gr[k]);
    let e = push(S) || api.flowStep(G.h, S.iter % 10 === 0, 1e-5, flowOut);
    if (e) return api.why(e);
    if (test.show)
      console.log('compare solves: pressure', flowOut[11], flowOut[12].toExponential(1), 'temperature', flowOut[19], flowOut[20].toExponential(1));
    const mine = residuals(S, flowOut),
      it = S.iter;
    G.stale = true;
    pull(S);
    const card = {};
    for (const k of ['u', 'v', 'w', 'p', 'k', 'e', 'nt', 'mut', 'md', ...(G.vary ? ['T', 'rho', 'mu'] : [])])
      if (G.own[k]) card[k] = Float64Array.from(G.own[k]);
    for (const k in keep) G.own[k].set(keep[k]);
    for (const k in slopes) G.own.gr[k].set(slopes[k]);
    if (walls) S.tx.Tw.set(walls[0]), S.tx.q.set(walls[1]);
    S.iter = it;
    // the processor's half, with its solves as exact as the card's
    if (G.vary && !S.tx) S.amgT = S.amgT || new MR.AMG(S.m.nc, S.ia, S.ja);
    const many = [S.amg, S.amgT, S.tx && S.tx.amg].filter(Boolean),
      stiff = S.stiff,
      ilu = S.ilu || (S.ilu = new MR.ILU(S.m.nc, S.ia, S.ja)),
      relaxed = ilu && ilu.solve,
      all = ilu && ilu.solveAll;
    const far = [];
    let res;
    paused = S.stiff = true;
    try {
      for (const A of many) {
        const solve = A.solve;
        A.solve = (x, b, tol, max, sym) => {
          if (A !== S.amg && card.T) {
            /* The processor does not always get its temperature equation solved: one gas run stood at 6% of the residual after 400 steps. So the card's answer is
               put into the processor's equation. When it satisfies that, both sides go on with it; comparing two solutions would say less, because slow, closed
               eddies hardly settle their temperature in one iteration. When it does not (a gas that had to be held within 0.7 and 1.4 of its last
               temperature, or a mistake), the processor solves on from there and the comparison of the temperatures decides. */
            const r0 = rest(S, x, b),
              r1 = rest(S, card.T, b);
            if (test.show)
              console.log('compare temperature equation: before', r0[0].toExponential(1), 'with the answer of the card', r1[0].toExponential(1));
            if (r1[0] < 0.01 * r0[0] + 3e-7 * r0[1]) return void x.set(card.T);
            if (r1[0] < r0[0]) x.set(card.T);
          }
          return solve.call(A, x, b, 1e-7, 200, sym);
        };
      }
      if (ilu) {
        ilu.solve = (x, b) => relaxed.call(ilu, x, b, 1e-7, 60);
        if (all) ilu.solveAll = (X, B, t, k, l) => all.call(ilu, X, B, 1e-7, 60, l);
      }
      res = iterate0.call(S);
    } finally {
      paused = false;
      S.stiff = stiff;
      for (const A of many) delete A.solve;
      if (ilu) {
        delete ilu.solve;
        delete ilu.solveAll;
      }
    }
    const skip = S.turb && S.kind.includes(6) ? undecided(S) : null;
    let speed = 0;
    for (const k of ['u', 'v', 'w']) for (const v of G.own[k]) speed = Math.max(speed, Math.abs(v));
    for (const k in card) {
      let d = 0,
        s = 0;
      // one pressure correction turns the rounding of the fluxes into a little of the pressure on stretched meshes: up to 6e-6 on the software
      // devices, 1.4e-5 on an RTX 5070 Ti; the converged pressure is not touched by it
      const least = k === 'p' ? 4e-7 : 1e-8,
        a = card[k],
        b = G.own[k],
        c = keep[k],
        aside = skip && (k === 'k' || k === 'e' || k === 'nt' || k === 'mut');
      for (let i = 0; i < a.length; i++) {
        if (aside && skip[i]) continue;
        d += (a[i] - b[i]) ** 2;
        s += (b[i] - c[i]) ** 2 + least * b[i] ** 2;
      }
      if (k === 'u' || k === 'v' || k === 'w') s += 1e-10 * a.length * speed ** 2;
      const q = Math.sqrt(d / Math.max(s, 1e-300));
      if (test.show) console.log('compare', k, q.toExponential(1));
      if (!(q < 0.03)) far.push(k + ' ' + q.toPrecision(2));
    }
    // residuals of a nearly finished run are rounding on the card: up to 2e-7 was seen, in continuity 3e-6
    for (const k in mine)
      if (
        !(skip && (k === 'k' || k === 'omega' || k === 'nut')) &&
        Math.abs(mine[k] - res[k]) > 0.1 * Math.abs(res[k]) + (k === 'cont' ? 5e-6 : 5e-7)
      )
        far.push('residual ' + k + ' ' + mine[k].toExponential(2) + ' / ' + res[k].toExponential(2));
    if (test.show) console.log('compare residuals', JSON.stringify(mine), JSON.stringify(res));
    G.fresh = false;
    return far.length ? 'an iteration there differs from the same one on the processor (' + far.join(', ') + ')' : '';
  };
  if (S0)
    for (const k of ['set', 'initialize', 'restore', 'advance']) {
      const f = S0[k];
      if (f)
        S0[k] = function (...a) {
          // new settings or fields: everything comes home, and the card starts again with its check
          const G = this.card;
          if (G && (k !== 'advance' || G.h)) {
            leave(this, '', true);
            Object.assign(G, { off: '', fresh: false, denied: 0, best: Infinity });
          }
          return f.apply(this, a);
        };
    }
  /* Forces on walls are asked for after every iteration by a drag or lift report. Only the boundary values travel for them: the same function as always
     runs on a stand-in for the solver that holds those values, while the fields stay on the card. */
  const forces0 = S0 && S0.forces;
  if (forces0)
    S0.forces = function (names) {
      const G = this.card,
        m = this.m,
        nb = this.nb;
      if (!G || !G.stale || !G.h || m.axi || !api.flowWalls) return forces0.call(this, names);
      const t0 = now(),
        W =
          G.walls ||
          (G.walls = { b: Array.from({ length: 8 }, () => new Float64Array(nb)), c: [0, 1, 2].map(() => new Float64Array(m.nc)), S: null });
      if (api.flowWalls(G.h, W.b)) return forces0.call(this, names); // reading the fields then says what is wrong
      for (let i = 0; i < nb; i++) {
        const c = m.owner[m.nInt + i];
        for (let x = 0; x < 3; x++) W.c[x][c] = W.b[1 + x][i];
      }
      if (!W.S) {
        const own = { grad: () => null, pbx: f => W.b[0][f - m.nInt], p: null, pb: null, mw: W.b[7] };
        ['u', 'v', 'w'].forEach((k, x) => ((own[k] = W.c[x]), (own[k + 'b'] = W.b[4 + x])));
        W.S = Object.create(this, Object.fromEntries(Object.entries(own).map(([k, value]) => [k, { value }])));
      }
      G.home = (G.home || 0) + now() - t0;
      return forces0.call(W.S, names);
    };
  if (iterate0)
    S0.iterate = function () {
      const n = this.m.nc;
      if (!api.flowNew || paused || (conf.gpu === 'off' && !chosen) || !(test.force || n >= flowLeast) || test.solvesOnly) return iterate0.call(this);
      const old = this.card;
      ranWhole = false;
      if (old && (old.off || old.lost)) return iterate0.call(this);
      const why = uncovered(this);
      if (why || !usable(n)) {
        if (old && old.h && why !== 'not started') leave(this, why, true), (old.off = '');
        if (why && why !== 'not started' && noted.get(this) !== why && usable(n)) {
          noted.set(this, why);
          say('only linear solves can use it in this case, the other steps run on the processor (not covered yet: ' + why + ').');
        }
        return iterate0.call(this);
      }
      const dev = active[0],
        { comp, heat } = traits(this),
        key = [dev, n, this.s_.models.visc, comp ? 'gas' : heat ? 'heat' : ''].join(' ').trim(),
        free = forced || test.force; // no comparison of speed
      /* A close decision is looked at once more after 150 iterations: at the start of a run both sides can be several times slower than later (4 times on a
         laptop with an RTX 5070 Ti, processor and card alike). Until then the memory on the card is kept. */
      if (!free && old && old.h && old.again) {
        if (this.iter >= old.again) {
          old.again = 0;
          old.first = wholes.get(key);
          wholes.delete(key);
          old.card = [];
          old.cpu = [];
        } else if (wholes.get(key) === 'cpu') {
          if (old.stale) pull(this);
          old.fresh = false;
          return iterate0.call(this);
        }
      }
      if (!free && wholes.get(key) === 'cpu') {
        if (old && old.h) leave(this, '', true);
        return iterate0.call(this);
      }
      const G = guard(this),
        began = now();
      if (!G.h || G.dev !== dev) {
        if (G.h) leave(this, '', true);
        G.off = '';
        const gone = changed(this);
        if (gone.length) {
          G.off = 'changed';
          say('the solver changed (' + gone.join(', ') + '), so whole iterations stay on the processor until the card follows.');
          return iterate0.call(this);
        }
        sweep(false);
        let h = build(this, dev);
        if (LOST.includes(h)) {
          sweep(true, this);
          tidy(true);
          h = build(this, dev);
        }
        if (typeof h === 'number') {
          leave(this, devs[dev].name + ': ' + api.why(h));
          return iterate0.call(this);
        }
        G.h = h;
        G.dev = dev;
        G.card = [];
        G.cpu = [];
        G.again = 0;
        G.first = '';
        flows.push({ h, S: new WeakRef(this) });
        const bad = compare(this);
        if (bad && !test.anyway) leave(this, bad);
        return this.last; // the processor has done this iteration
      }
      if (!free && !wholes.has(key) && G.card.length >= 6) {
        // the same on the processor, a few times: whoever is faster keeps the case
        const r = iterate0.call(this);
        G.fresh = false;
        G.cpu.push(now() - began);
        if (G.cpu.length < 5) return r;
        const a = G.card.slice(2).sort((x, y) => x - y)[(G.card.length - 2) >> 1],
          b = Math.min(...G.cpu.slice(2)),
          best = a < b ? 'card' : 'cpu',
          ms = x => x.toPrecision(3) + ' ms';
        wholes.set(key, best);
        if (best !== G.first)
          say(
            `${G.first ? 'after a second look, ' : ''}a whole iteration of ${n} cells takes ${ms(a)} on ${devs[dev].name} and ${ms(b)} on the processor, so ` +
              (best === 'card' ? 'the card does them.' : 'the processor does them.'),
          );
        if (!G.first && a < 2.5 * b && b < 2.5 * a) G.again = this.iter + 150;
        else if (best === 'cpu') leave(this, '', true);
        return r;
      }
      if (G.fresh && G.pace !== this.s_.methods.pace) {
        // the run switches to steadier steps by itself, without set()
        if (G.stale) pull(this);
        G.fresh = false;
      }
      // a sound copy at home every 250 iterations: that is as far as a run goes back when the card starts to return nonsense
      if (G.fresh && G.stale && this.iter - G.since >= 250) {
        const last = G.since;
        pull(this);
        if (G.lost) return iterate0.call(this);
        G.fresh = this.iter > last; // nobody has touched what came home
      }
      let e = G.fresh ? 0 : push(this);
      if (!e) e = api.flowStep(G.h, this.iter % 10 === 0, 0.05, flowOut);
      const res = e ? null : residuals(this, flowOut);
      if (!e && !(Object.values(res).every(isFinite) && flowOut[10] <= 1e7)) e = -1003;
      if (e) {
        const text = devs[dev].name + ': ' + api.why(e);
        rescue(this, e);
        leave(this, text);
        return iterate0.call(this);
      }
      G.stale = true;
      G.n++;
      ranWhole = true;
      if (G.card.length < 6) {
        G.card.push(now() - began + (G.home || 0)); // with the time it took to bring fields home since the last one
        G.home = 0;
      }
      if (G.vary) {
        const g = this.g,
          at = flowOut[22];
        this.held = flowOut[21] > 0 ? { n: flowOut[21], x: g.cx[at], y: g.cy[at], z: g.cz[at] } : null;
      }
      this.Uref = flowOut[10];
      this.pit = flowOut[11];
      this.iter++;
      this.last = res;
      // what counts as finished is decided in double precision, by an iteration on the processor
      const c = this.s_.conv,
        far = Math.max(
          res.cont / c.cont,
          Math.max(res.u, res.v, res.w || 0) / c.u,
          Math.max(res.k || 0, res.omega || 0, res.nut || 0) / c.turb,
          (res.T || 0) / (c.T || Infinity),
        );
      if (!(far > 0.9 * G.best)) {
        G.best = far;
        G.at = this.iter;
      } else if (c.on && far > 1 && this.iter - G.at > 150 && res.cont < 1e-5 && res.u < 1e-7) {
        // asked for more digits than single-precision sums can give
        leave(this, 'finished on the processor', true);
        say('its precision is used up at this point, so the processor takes the solution to the limits that were set.');
        return res;
      }
      if (G.denied < 3 && this.converged(res)) {
        const r = iterate0.call(this);
        if (!this.converged(r)) G.denied++;
        return r;
      }
      return res;
    };

  /* ---------- speed test: one row for each card, on the cases and with the timing of the native core ---------- */
  const engines = (MR.speedEngines = MR.speedEngines || []);
  const addEngines = () => {
    for (const d of look())
      if (!d.failed && !d.row) {
        d.row = true;
        let before = null;
        engines.push({
          // says what really ran: the whole iteration, or only the solves when the case is not covered or did not pass its check
          get what() {
            return (ranWhole ? 'Whole iteration on ' : 'Linear solves on ') + d.name;
          },
          on() {
            before = chosen;
            paused = false;
            forced = true;
            MR.gpu.use([d.id]);
            ranWhole = !!api.flowNew;
            if (!active.length) throw Error(d.failed || 'not available');
          },
          // after the timing: '' when the card really did the work, otherwise why not
          idle: () =>
            d.failed ? String(d.failed) : !active.length ? 'switched off' : !ranWhole && !live.length ? 'the mesh does not fit on it' : '',
          off() {
            paused = true;
            forced = false;
            // what this card held goes back at once: a card without memory of its own keeps it in the computer's, where the next size needs it
            for (const q of flows.slice()) {
              const S = q.S.deref();
              if (S && S.card) {
                leave(S, '', true);
                Object.assign(S.card, { off: '', fresh: false, denied: 0, best: Infinity });
              } else api.flowDrop(q.h);
            }
            flows = [];
            for (const e of live.slice()) free(e.O.deref(), e.g);
            MR.gpu.use(before);
          },
        });
      }
  };
  const speed0 = MR.speedTest;
  if (speed0)
    MR.speedTest = async function (...a) {
      addEngines();
      paused = true;
      try {
        return await speed0.apply(this, a);
      } finally {
        paused = false;
        change();
        pick(); // or the page would list no card in use until the next solve
      }
    };

  MR.gpu = {
    api,
    trials,
    systems: () => live.length,
    flows: () => flows.length,
    // bytes that the whole iteration of this solver holds on the card
    bytes: S => (S.card && S.card.h && api.flowBytes ? api.flowBytes(S.card.h) : 0),
    wholes: () => Object.fromEntries(wholes),
    // why whole iterations of this solver do not run on the card, or ''
    uncovered: S => uncovered(S) || (S.card && S.card.off) || '',
    info: () => ({
      devices: look().map(({ id, name, vendor, type, memory, fp64, units, unified, driver, failed }) => ({
        id,
        name,
        vendor,
        type,
        memory,
        fp64,
        units,
        unified,
        driver,
        failed,
      })),
      active: (paused ? active : pick()).map(i => devs[i].id), // settled here if no solve has done it yet
    }),
    // ids: devices to use; [] turns the card off; nothing: back to the settings
    use(ids) {
      chosen = ids ? ids.slice() : null;
      change();
      return pick().map(i => devs[i].id);
    },
  };
})();
