/* Rillwork native core, JavaScript side: loads millrace-core.node and puts its kernels behind the names the solver and the add-ons already use.
   Does nothing without a host program (the web version), and every piece that native code does not cover runs the JavaScript it replaces. */
(function (G) {
  'use strict';
  const MR = G.MR,
    H = G.MRHOST;
  if (!MR || !MR.Solver || !H || !H.require || !H.addons || MR.core) return;
  const say = t => typeof console !== 'undefined' && console.log('Native core: ' + t);
  let N;
  try {
    N = H.require(H.addons + '/millrace-core.node');
    if (!N.pool) throw Error('the program does not offer Node-API');
    if (N.version !== '10') throw Error('millrace-core.node is version ' + N.version + ', this file needs version 10'); // see VERSION in core/napi.c
  } catch (e) {
    say('not used, the solver runs in JavaScript (' + String(e.message).split('\n')[0] + ')');
    return;
  }
  const P = MR.Solver.prototype,
    AMG = MR.AMG,
    ILU = MR.ILU,
    ask = new Float64Array(8),
    F64 = a => a instanceof Float64Array;

  /* ---------- settings ---------- */
  const par = (MR.parallel = Object.assign({ threads: 0, gpu: 'auto', devices: [] }, MR.parallel)),
    pool = (n, spin = -1) => {
      ask[0] = n;
      ask[1] = spin;
      ask[2] = -1;
      N.pool(ask);
      return { threads: ask[0], max: ask[1] };
    };
  const core = (MR.core = {
    N,
    on: true,
    krylov: 1, // coarse multigrid levels that are solved with two steps of conjugate gradients
    solvers: true, // false: JavaScript solvers under native loops, for comparisons
    version: N.version,
    isa: N.isa,
    info: () => ({ ...pool(-1), version: N.version, isa: N.isa }),
    // 0 means all; spin: microseconds a thread waits awake for more work, -1 leaves that to the pool
    setThreads(n, spin) {
      par.threads = Math.max(0, Math.round(+n || 0));
      return pool(par.threads, spin).threads;
    },
  });
  pool(par.threads || 0);

  /* ---------- fingerprints ----------
     The native loops follow solver.js line by line. If one of the functions they follow has changed since, the native version would quietly give
     different answers, so it steps aside and that piece runs in JavaScript until this file follows. core.prints() lists the present fingerprints. */
  const JS = {};
  for (const [tag, o] of [
    ['', P],
    ['amg.', AMG.prototype],
    ['AMG.', AMG],
    ['ilu.', ILU.prototype],
  ])
    for (const k of Object.getOwnPropertyNames(o)) if (typeof o[k] === 'function' && k !== 'constructor') JS[tag + k] = o[k];
  const print = f => {
    let h = 0x811c9dc5;
    for (const c of f.toString().replace(/\s+/g, '')) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    return h.toString(36);
  };
  const KNOWN = {
    'lid': '1esp0ep',
    'bound': '12f3vtq',
    'AMG.gs': 'o3qren',
    'AMG.mul': '1by51cv',
    'along': '1nrqzwa',
    'amg.setup': '9ylbrj',
    'amg.solve': '114gkdj',
    'applyBC': 'f1ntyc',
    'eddy': '6mpydf',
    'energy': '172kett',
    'env': '1w5h9fl',
    'faceU': 'fkb8b5',
    'flux': '1s3o3e5',
    'gamma': '1mccsf3',
    'grad': 'uwfauq',
    'gs3': '4xzpbb',
    'hold1': 'k3smop',
    'ilu.factor': '1du42r7',
    'ilu.solve': '1it495h',
    'inletU': 'xmq7bj',
    'iterate': 'l5hmi',
    'keepU': '1dksct8',
    'limit': '132aeyx',
    'lsq': '1mpvrcg',
    'omFace': 'vsrczk',
    'outCoef': '1pcvi3r',
    'pbx': 'e9ghcg',
    'pcorr': '1mm10ac',
    'pressureForce': '1qw76tp',
    'props': '1ep2v04',
    'resid3': 'o0cs9o',
    'saveOld': '1lv27hj',
    'scalar': '1sdihmu',
    'sonicLimit': 'axx9rb',
    'sstWall': '1uh1nfl',
    'strain': 'nwwft5',
    'through': '19tyu6f',
    'totalState': '1sfeeqv',
    'turbulence': 'hczktv',
    'vort': 'xo5uxy',
    'wallUpdate': '1rdom3b',
    'wallVisc': 'lv6r88',
  };
  const wanted = new Set();
  core.prints = () => Object.fromEntries([...wanted].sort().map(k => [k, JS[k] ? print(JS[k]) : 'missing']));
  core.stale = [];
  // put a native function in place of a JavaScript one; core.on = false brings the original back, for comparisons and speed tests
  function put(where, name, tag, uses, make) {
    const js = where[name];
    for (const k of [tag + name, ...uses]) wanted.add(k);
    const old = [tag + name, ...uses].filter(k => !JS[k] || print(JS[k]) !== KNOWN[k]);
    if (old.length) {
      core.stale.push(tag + name);
      say(tag + name + ' runs in JavaScript, because solver.js has changed: ' + old.join(', '));
      return;
    }
    const nat = make(js),
      lin = tag !== '';
    where[name] = function (...a) {
      return core.on && (!lin || core.solvers) ? nat.apply(this, a) : js.apply(this, a);
    };
  }

  /* ---------- the work split of a mesh, shared by everything that works on it ---------- */
  const plans = new WeakMap(); // matrix pattern (the ia array) -> plan
  let last = null; // the newest mesh, for patterns that extend it
  // small patterns that come without a mesh are split along their own order
  function planFor(ia, ja, n) {
    let p = plans.get(ia);
    if (!p) {
      const X = last && last.n === n ? last : {};
      p = N.plan(ia, ja, X.cx || null, X.cy || null, X.cz || null, null, null, null, null, null, Float64Array.of(n, ia[n], 0, 0, core.blocks || 0));
      plans.set(ia, p);
    }
    return p;
  }
  core.planFor = planFor;
  function meshPlan(S) {
    S.geoV = (S.geoV || 0) + 1;
    const m = S.m,
      g = S.g;
    if (!S.plan) {
      last = { n: m.nc, cx: g.cx.slice(), cy: g.cy.slice(), cz: m.dim === 3 ? g.cz.slice() : null };
      S.plan = N.plan(
        S.ia,
        S.ja,
        last.cx,
        last.cy,
        last.cz,
        S.cf,
        S.cfl,
        m.owner,
        m.neigh,
        S.gD,
        Float64Array.of(m.nc, S.ja.length, m.nf, m.nInt, core.blocks || 0),
      );
      plans.set(S.ia, S.plan);
    }
    N.geom(
      S.plan,
      S.rPx,
      S.rPy,
      S.rPz,
      S.rNx,
      S.rNy,
      S.rNz,
      g.Sx,
      g.Sy,
      g.Sz,
      S.gD,
      S.fw,
      S.sk,
      S.skf,
      S.pS[0],
      S.pS[1],
      S.dx,
      S.dy,
      S.dz,
      S.Sm,
      Float64Array.of(+S.two, +!!m.axi),
    );
  }
  // lsq() is called once the geometry is known, and again whenever the mesh has moved
  put(
    P,
    'lsq',
    '',
    [],
    js =>
      function () {
        js.call(this);
        meshPlan(this);
      },
  );

  /* ---------- multigrid ---------- */
  const one = new Float64Array(8);
  put(
    AMG.prototype,
    'setup',
    'amg.',
    [],
    () =>
      function (a, d, rebuild) {
        const f = this.L[0];
        f.a = a;
        f.d = d;
        if (!this.h) {
          this.plan = planFor(f.ia, f.ja, f.n); // kept here so that it outlives the native object that uses it
          this.h = N.amgNew(this.plan);
          this.q = new Float64Array(3);
        }
        this.q[0] = rebuild || !this.ready ? 1 : 0;
        this.q[1] = core.krylov;
        N.amgSetup(this.h, a, d, this.q);
        this.ready = true;
      },
  );
  put(
    AMG.prototype,
    'solve',
    'amg.',
    [],
    () =>
      function (x, b, tol, maxIt, sym) {
        const q = this.q;
        q[0] = tol;
        q[1] = maxIt;
        q[2] = sym ? 1 : 0;
        N.amgSolve(this.h, x, b, q);
        return q[0];
      },
  );
  put(
    AMG,
    'mul',
    'AMG.',
    [],
    js =>
      function (L, x, y) {
        if (L.n < 2000 || !F64(x) || !F64(y)) return js(L, x, y);
        one[0] = L.n;
        N.mul(L.ia, L.ja, L.a, L.d, x, y, one);
      },
  );
  put(
    AMG,
    'gs',
    'AMG.',
    [],
    js =>
      function (L, x, b, fwd) {
        const p = plans.get(L.ia);
        if (!p) return js(L, x, b, fwd);
        one[0] = one[1] = 1;
        one[2] = fwd ? 0 : 1;
        one[3] = 0;
        N.gs(p, L.a, L.d, x, null, null, b, null, null, one);
      },
  );

  /* ---------- incomplete factors ----------
     factor() only takes note of the matrix: the values are read, and the residual formed, in the first pass of the solve that follows. */
  put(ILU.prototype, 'factor', 'ilu.', [], () =>
    function (a, d) {
      this.a = a;
      this.d = d;
      this.fresh = true;
      if (!this.h) {
        this.plan = planFor(this.ia, this.ja, this.n);
        this.h = N.iluNew(this.plan);
      }
    },
  );
  /* One to three systems with the matrix last given to factor(), solved together. limits: {lo, hi, least} keeps every value between lo and hi times what
     it was and above least. gpu.js may replace this together with solve(). */
  const iq = new Float64Array(8);
  ILU.prototype.solveAll = function (X, B, tol, max, limits) {
    if (!core.on || !core.solvers || !this.h) {
      X.forEach((x, i) => {
        const was = limits && Float64Array.from(x);
        this.solve(x, B[i], tol, max);
        if (limits) keepWithin(x, was, limits);
      });
      return;
    }
    iq[0] = tol;
    iq[1] = max;
    iq[2] = X.length;
    iq[3] = this.fresh ? 1 : 0;
    iq[4] = limits ? 1 : 0;
    iq[5] = limits ? limits.lo : 0;
    iq[6] = limits ? limits.hi : 0;
    iq[7] = limits ? limits.least : -1e300;
    N.iluSolve(this.h, this.ia, this.ja, this.a, this.d, X[0], X[1] || null, X[2] || null, B[0], B[1] || null, B[2] || null, iq);
    this.fresh = false;
  };
  function keepWithin(x, was, { lo, hi, least }) {
    for (let i = 0; i < x.length; i++) {
      if (hi > 0) {
        if (!(x[i] > lo * was[i])) x[i] = lo * was[i];
        else if (x[i] > hi * was[i]) x[i] = hi * was[i];
      }
      if (least > -1e299 && !(x[i] > least)) x[i] = least;
    }
  }
  const nativeAll = ILU.prototype.solveAll;
  put(ILU.prototype, 'solve', 'ilu.', [], () =>
    function (x, b, tol, max) {
      nativeAll.call(this, [x], [b], tol, max);
    },
  );

  /* ---------- gradients ---------- */
  const gq = new Float64Array(5);
  put(
    P,
    'grad',
    '',
    [],
    js =>
      function (name, phi, phib, lim) {
        // beside fans and porous jumps the pressure has a step in it
        if (!this.plan || !F64(phi) || !F64(phib) || (this.jf && (phi === this.p || phi.jump))) return js.call(this, name, phi, phib, lim);
        const G = this.gr[name] || (this.gr[name] = new Float64Array(3 * this.m.nc));
        gq[0] = 1;
        gq[1] = this.s_.methods.grad === 'gg' ? 1 : 0;
        gq[2] = lim ? (lim === 2 ? 2 : 1) : 0;
        gq[3] = this.limTol;
        gq[4] = 0;
        N.grad(this.plan, this.M, this.pV, phi, phib, G, null, null, null, null, null, null, null, null, null, null, gq);
        return G;
      },
  );
  put(
    P,
    'limit',
    '',
    [],
    js =>
      function (g, phi, phib, strict) {
        if (!this.plan || !F64(phi) || !F64(phib)) return js.call(this, g, phi, phib, strict);
        gq[0] = 1;
        gq[1] = 0;
        gq[2] = strict ? 2 : 1;
        gq[3] = this.limTol;
        gq[4] = 1;
        N.grad(this.plan, this.M, this.pV, phi, phib, g, null, null, null, null, null, null, null, null, null, null, gq);
      },
  );

  /* ---------- calling kernels with many arrays: they say which ones they want, by name ---------- */
  const old = (S, k) => S.old && S.old[k],
    old2 = (S, k) => (S.old2 || S.old) && (S.old2 || S.old)[k],
    gone = n => () => {
      throw Error('native.js does not know the array "' + n + '"');
    };
  const FROM = {
    owner: S => S.m.owner,
    V: S => S.g.V,
    cy: S => S.g.cy,
    cz: S => S.m.cellZone,
    a: S => S.a,
    d: S => S.diag,
    b: S => S.bb,
    D: S => S.DC,
    Gp: S => S.gr.p,
    Gu: S => S.gr.u,
    Gv: S => S.gr.v,
    Gw: S => S.gr.w,
    Gpm: S => S.gr.pm,
    Grho: S => S.gr.rho,
    zt: S => traits(S).zt,
    slip: S => traits(S).slip,
    muf: S => S.muf,
    o1rho: S => old(S, 'rho'),
    o1u: S => old(S, 'u'),
    o1v: S => old(S, 'v'),
    o1w: S => old(S, 'w'),
    o1uf: S => old(S, 'uf'),
    o1ubar: S => old(S, 'ubar'),
    o2rho: S => old2(S, 'rho'),
    o2u: S => old2(S, 'u'),
    o1p: S => old(S, 'p'),
    o2p: S => old2(S, 'p'),
    qz: S => traits(S).qz,
    o2v: S => old2(S, 'v'),
    o2w: S => old2(S, 'w'),
    o2uf: S => old2(S, 'uf'),
    o2ubar: S => old2(S, 'ubar'),
    m1: S => S.ale && S.ale.m1,
    m2: S => S.ale && S.ale.m2,
    mf: S => S.ale && S.ale.mf,
    rc1: S => S.ale && S.ale.rc1,
    rc2: S => S.ale && S.ale.rc2,
    pcb: S => S.q2 || (S.q2 = new Float64Array(S.nb)),
    CDkw: S => S.sz,
    zi: S => S.edge_.zi,
    zs: S => S.edge_.zs,
    zc: S => S.edge_.zc,
    cols: S => S.edge_.cols,
    wm: S => S.ale && S.ale.wm,
    vofWall: S => S.vofWall,
    Ew: () => null,
    sstT: S => (S.sstw && !S.rgh ? nearWall : null),
    F1: S => S.f1,
  };
  // arrays that go by the same name in the solver
  for (const n of (
    'md mu mut u v w p pb pV thr pO pN kind mw ub vb wb rho T half RX DU DC rf uf ubar Sm rhob fix ap dp bb msrc solid pc M du dv dw gam Su Sp bu bv bw ' +
    'k e nt wd pin Gk cn utau y0 tgb wth omf omr omx bz s Tb kb eb ntb sb q mub gamb yp ys ws ia ja sx sy sz'
  ).split(' '))
    FROM[n] = S => S[n];
  const run = {};
  for (const k in N) {
    if (typeof N[k] !== 'function' || !N[k].arrays) continue;
    const names = N[k].arrays.trim().split(' '),
      nums = N[k].numbers.trim().split(' ').filter(Boolean),
      get = names.map(n => FROM[n] || gone(n)),
      q = new Float64Array(Math.max(nums.length, 8)),
      n = names.length,
      f = N[k];
    // x: arrays given by the caller, in place of the solver's own; v: the numbers. Returns the kernel's results, valid until its next call
    run[k] = (S, x, v) => {
      const a = new Array(n + 2);
      a[0] = S.plan;
      for (let i = 0; i < n; i++) a[i + 1] = x && names[i] in x ? x[names[i]] : get[i](S);
      for (let i = 0; i < nums.length; i++) q[i] = +v[nums[i]] || 0;
      a[n + 1] = q;
      f.apply(null, a);
      return q;
    };
  }
  core.run = run;

  // what the boundary settings and cell zones amount to; worked out again after every change of settings
  const WALL = 0,
    INLET = 1,
    POUT = 2,
    SYM = 3,
    PIN = 4,
    OUTF = 5,
    FAR = 6;
  function traits(S) {
    let t = S.nz;
    if (t && t.kind === S.kind && t.zb === S.zb && t.zsrc === S.zsrc) return t;
    const nb = S.nb,
      kind = S.kind,
      byte = f => Uint8Array.from({ length: nb }, (_, i) => (f(kind[i], i) ? 1 : 0)),
      zs = S.zsrc,
      val = E => (E && E.constant ? E.value : 0);
    t = S.nz = {
      kind,
      zb: S.zb,
      zsrc: zs,
      slip: byte((k, i) => S.zb[S.bz[i]].slip === 'slip'),
      inflow: byte(k => k === INLET || k === FAR || k === PIN),
      inwall: byte(k => k === INLET || k === FAR || k === PIN || k === WALL),
      flows: kind.some(k => k !== WALL && k !== SYM),
      hasIn: kind.some(k => k === PIN),
      open: kind.some(k => k === PIN || k === POUT),
      zt: null,
      dyn: null,
      qz: zs.some(z => z.q && z.q.constant) ? Float64Array.from(zs, z => val(z.q)) : null, // heat per volume
      heat: zs.some(z => z.q && !z.q.constant) ? zs.map(z => (z.q && !z.q.constant ? z.q : null)) : null,
    };
    if (zs.some(z => z.por || z.fx || z.fy || z.fz))
      t.zt = Float64Array.from(zs.flatMap(z => [z.por ? +z.por.perm || 0 : 0, z.por ? +z.por.C2 || 0 : 0, val(z.fx), val(z.fy), val(z.fz)]));
    // forces given as formulas are added in JavaScript
    if (zs.some(z => ['fx', 'fy', 'fz'].some(k => z[k] && !z[k].constant)))
      t.dyn = zs.map(z => ['fx', 'fy', 'fz'].map(k => (z[k] && !z[k].constant ? z[k] : null)));
    return t;
  }
  core.traits = traits;

  /* The constants of the hold (see through() and hold1() in solver.js) are private to that file: read them off by asking for values that show them. */
  const hold = (() => {
    try {
      const at = (thr, h) => P.hold1.call({ local: true, thr: [thr] }, 0, 1 / (1 + h), 1),
        S = {
          m: { nInt: 0, nf: 0, nc: 1, owner: [], neigh: [] },
          md: [],
          thr: new Float64Array(1),
          tr: false,
          s_: { methods: {} },
          turb: true,
          gr: { u: [] },
          g: { V: [1] },
          rho: [1],
          strain: () => [1],
        };
      P.through.call(S);
      return { pace: at(1e-6, 1) > at(0, 1) ? at(1e-6, 1) / 1e-6 : at(0.25, 1) / 0.25, floor: at(0, 1), turn: S.thr[0] };
    } catch (e) {
      return null;
    }
  })();
  core.hold = hold;

  /* The SST model's near-wall table is private to solver.js as well. Its three columns show in what wallVisc() and sstWall() make of a made-up wall face
     at y+ = 0.2 * 1.25^j; points between and beyond the table then have to come out as core/turb.c would have them. Null: not understood, use JavaScript. */
  const nearWall = (() => {
    try {
      const face = ys => {
        const o = {
          m: { nInt: 0, nf: 1, owner: [0] },
          nb: 1,
          g: { Sx: [1], Sy: [0], Sz: [0] },
          s_: { material: { cp: 1, kt: 1, Prt: 0.85 } },
          fam: 'sst',
          sstw: true,
          turb: true,
          inv: false,
          rgh: null,
          zb: [{}],
          bz: [0],
          kind: [WALL],
          k: [(ys / Math.pow(0.09, 0.25)) ** 2],
        };
        for (const k of ['v', 'w', 'ub', 'vb', 'wb', 'mut', 'mw', 'gamb', 'utau', 'yp', 'ys', 'ws', 'pin', 'Gk']) o[k] = [0];
        for (const k of ['Sm', 'gD', 'mu', 'rho']) o[k] = [1];
        o.u = [1e-9];
        JS.wallVisc.call(o);
        o.utau[0] = 1;
        JS.sstWall.call(o, 0, 0, 1, 1, 1);
        return [ys / o.mw[0], o.pin[0] / (ys * ys), o.Gk[0]];
      };
      const n = 44,
        t = new Float64Array(3 * n),
        L0 = Math.log(0.2),
        H = Math.log(1.25);
      for (let j = 0; j < n; j++) face(0.2 * 1.25 ** j).forEach((v, c) => (t[c * n + j] = Math.log(v)));
      const at = (c, y, lo, hi) => {
        const x = (Math.log(y) - L0) / H,
          A = t.subarray(c * n, (c + 1) * n);
        if (x <= 0) return Math.exp(A[0] + lo * x * H);
        if (x >= n - 1) return Math.exp(A[n - 1] + hi * (x - n + 1) * H);
        return Math.exp(A[x | 0] + (x - (x | 0)) * (A[(x | 0) + 1] - A[x | 0]));
      };
      for (const y of [0.05, 0.3, 1.7, 6, 11.3, 29, 77, 400, 2000, 5000, 1e5]) {
        const want = [y < 0.2 ? y : at(0, y, 1, 0.1), at(1, y, -2, -1), at(2, y, 4, -1)];
        if (face(y).some((v, c) => !(Math.abs(v / want[c] - 1) < 1e-9))) throw Error('at y+ ' + y);
      }
      return t;
    } catch (e) {
      say('near-wall table of the SST model not recognised, those walls run in JavaScript (' + e.message + ')');
      return null;
    }
  })();
  core.nearWall = nearWall;

  /* ---------- gradients of several fields at once ---------- */
  const mq = new Float64Array(5);
  // list: [phi, phib, G] for one to three fields; out: {S: strain rate, O: vorticity, X: product of the first and the last gradient}, before limiting
  function grads(S, list, lim, out = {}) {
    const a = [S.plan, S.M, S.pV];
    for (let i = 0; i < 3; i++) list[i] ? a.push(...list[i]) : a.push(null, null, null);
    mq[0] = list.length;
    mq[1] = S.s_.methods.grad === 'gg' ? 1 : 0;
    mq[2] = lim ? (lim === 2 ? 2 : 1) : 0;
    mq[3] = S.limTol;
    mq[4] = 0;
    N.grad(...a, out.S || null, out.O || null, out.X || null, S.g.cy, mq);
  }
  const slot = (S, name) => S.gr[name] || (S.gr[name] = new Float64Array(3 * S.m.nc));
  function velocityGrads(S, lim, out) {
    const L = [
      [S.u, S.ub, slot(S, 'u')],
      [S.v, S.vb, slot(S, 'v')],
    ];
    if (!S.two) L.push([S.w, S.wb, slot(S, 'w')]);
    grads(S, L, lim, out);
  }
  // the pressure and its wall values, which follow from its own gradient
  function pressureGrad(S) {
    const { p, pb, kind } = S,
      { nInt, nf } = S.m;
    if (!S.jf && !S.shock && !S.vofWall) {
      run.pcEnd(S, { pc: p, pcb: pb, G: slot(S, 'p') }, { gg: S.s_.methods.grad === 'gg' });
      return;
    }
    if (S.shock) S.grad('pl', p, pb, true);
    else S.grad('p', p, pb);
    for (let f = nInt; f < nf; f++) {
      const k = kind[f - nInt];
      if (k === WALL || k === SYM || k === INLET || k === OUTF) pb[f - nInt] = S.pbx(f);
    }
    S.grad('p', p, pb);
  }

  /* ---------- one iteration ---------- */
  put(
    P,
    'iterate',
    '',
    ['through', 'hold1', 'resid3', 'gs3', 'strain', 'pressureForce', 'pbx'],
    js =>
      function () {
        for (const x of MR.ext) if (x.iterate && (!x.active || x.active(this))) return x.iterate(this);
        if (!hold || !this.plan) return js.call(this);
        const m = this.m,
          { nc, nInt, nf, owner, neigh } = m,
          g = this.g,
          { u, v, w, md, a, diag: d, bu, bv, bw } = this,
          me = this.s_.methods,
          ct = this.s_.controls,
          M = this.s_.material,
          res = {},
          V = g.V,
          co = this.timeCoef(),
          [t0, t1, t2] = co,
          three = !this.two,
          T = traits(this);
        this.hook('before', co);
        if (this.tr || this.iter % 10 === 0 || this.comp) this.applyBC();
        pressureGrad(this);
        velocityGrads(this, this.lim);
        if (!three) slot(this, 'w');
        slot(this, 'pm');
        if (M.muModel !== 'constant') this.props(1);
        /* momentum */
        const ho = me.mom === 'first' ? 0 : me.mom === 'central' ? 2 : 1,
          full = this.turb || this.comp || M.muModel !== 'constant',
          gv = this.grav;
        if (!this.thr) this.thr = new Float64Array(nc);
        if (!this.RX) this.RX = new Float64Array(nc);
        this.local = !this.tr && me.pace !== 'uniform';
        let U2 = run.mom(this, null, {
          ho,
          full,
          comp: this.comp,
          plain: this.shock,
          press: !this.jf,
          local: this.local,
          grav: !!gv,
          gx: gv ? gv[0] : 0,
          gy: gv ? gv[1] : 0,
          gz: gv ? gv[2] : 0,
          bous: M.density === 'boussinesq',
          rb: -M.rho * M.beta,
          Tref: M.Tref,
          rhoOp: this.rhoOp,
          t0,
          t1,
          t2,
          ale: !!this.ale,
          turn: this.turb ? hold.turn : 0,
        })[0];
        if (this.jf) {
          const F = this.pressureForce(this.gr.p); // beside fans and porous jumps each side feels its own pressure
          for (let c = 0; c < nc; c++) {
            bu[c] -= F[3 * c];
            bv[c] -= F[3 * c + 1];
            bw[c] -= F[3 * c + 2];
          }
        }
        if (T.dyn)
          for (let c = 0; c < nc; c++) {
            const z = T.dyn[m.cellZone[c]];
            if (!z[0] && !z[1] && !z[2]) continue;
            const e = { x: g.cx[c], y: g.cy[c], z: g.cz[c], t: this.time, u: u[c], v: v[c], w: w[c], T: this.T[c] };
            if (z[0]) bu[c] += V[c] * z[0](e);
            if (z[1]) bv[c] += V[c] * z[1](e);
            if (z[2]) bw[c] += V[c] * z[2](e);
          }
        this.hook('momentum', d, bu, bv, bw);
        const al = ct.u,
          Uref = (this.Uref = Math.sqrt(U2)),
          con = me.scheme === 'simplec' && !this.shock; // the larger SIMPLEC steps are not stable through shocks
        const rs = run.momEnd(this, null, { Uref, al, con, local: this.local, pace: hold.pace, floor: hold.floor });
        res.u = rs[0];
        res.v = rs[1];
        if (three) res.w = rs[2];
        const L = this.ilu || (this.ilu = new ILU(nc, this.ia, this.ja));
        if (this.stiff) {
          L.factor(a, d);
          L.solveAll(three ? [u, v, w] : [u, v], three ? [bu, bv, bw] : [bu, bv], 0.05, 4);
        } else if (core.solvers) {
          one[0] = three ? 3 : 2;
          one[1] = 2;
          one[2] = 2; // forward, then backward
        one[3] = 0;
          N.gs(this.plan, a, d, u, v, three ? w : null, bu, bv, three ? bw : null, one);
        } else {
          this.gs3(true);
          this.gs3(false);
        }
        /* continuity */
        this.uprev = al;
        this.flux(false, al, t0, t1, t2);
        const Dc = this.DC;
        res.cont = this.pcorr(Dc, con || (this.tr && me.scheme === 'piso') ? 1 : ct.p, t0);
        if (me.scheme === 'piso') {
          run.piso(this, null, {}); // second corrector with neighbour velocity corrections
          this.pcorr(Dc, this.tr ? 1 : ct.p, t0);
        }
        if (!this.ufSet) run.faceVel(this, null, {});
        this.ufSet = false;
        if (this.comp) this.bound();
        this.wallUpdate();
        /* scalars */
        if (this.s_.models.energy) res.T = this.energy(t0, t1, t2);
        if (this.comp) {
          this.props(ct.rho);
          this.applyBC();
        }
        if (this.turb) this.turbulence(res, t0, t1, t2);
        if (this.s_.models.scalar) {
          run.tracer(this, null, { Dm: M.Dm, Sct: M.Sct });
          this.hook('tracer', this.Su, this.Sp);
          const gb = this.sgb || (this.sgb = new Float64Array(this.nb));
          for (let i = 0; i < this.nb; i++) gb[i] = this.gam[owner[i + nInt]];
          res.s = this.scalar(
            's',
            gb,
            i => (this.kind[i] === WALL ? this.fix[i] & 2 : this.kind[i] === INLET || this.kind[i] === FAR || this.kind[i] === PIN),
            ct.s,
            me.energy,
            t0,
            t1,
            t2,
          );
        }
        this.hook('after', res, co);
        this.iter++;
        const bad = !isFinite(res.cont) || !isFinite(res.u) || Uref > 1e7;
        this.last = res;
        if (bad)
          throw Error(
            'The solution diverged at iteration ' +
              this.iter +
              '. Lower the under-relaxation factors, start with first-order upwind, or check the mesh and boundaries.',
          );
        return res;
      },
  );

  /* ---------- face mass flux ---------- */
  put(
    P,
    'flux',
    '',
    ['faceU', 'keepU'],
    () =>
      function (init, al = 1, t0 = 0, t1 = 0, t2 = 0) {
        const m = this.m,
          { nInt, nf, owner } = m,
          g = this.g,
          { u, v, w, p, md, gD, DU, uf } = this,
          Gp = this.gr.pm,
          prv = this.ubar,
          T = traits(this),
          plain = !this.vi && !T.hasIn; // pressure inlets and vents solve for their own flow, face by face, in JavaScript
        if (this.comp) this.grad('rho', this.rho, this.rhob, true);
        let [inn, out] = run.flux(this, null, { init, have: this.have, keep: 1 - al, t0, t1, t2, comp: this.comp, bnd: plain });
        if (this.ji && !init && Gp) for (const f of this.jf) jumpFlux(this, f, al, t0, t1, t2);
        if (!plain)
          for (let f = nInt; f < nf; f++) {
            const i = f - nInt,
              k = this.kind[i],
              c = owner[f];
            this.rf[f] = this.rhob[i];
            if (k === POUT || k === PIN || (k === FAR && this.fix[i] !== 255)) {
              if (k === PIN && !init && Gp) {
                const un = this.totalPressureFace(f, DU[c], this.keepU(f, c, al, t0, t1, t2));
                this.rf[f] = this.rhob[i];
                md[f] = this.rhob[i] * un * this.Sm[f];
                continue;
              }
              let U = u[c] * g.Sx[f] + v[c] * g.Sy[f] + w[c] * g.Sz[f];
              if (!init && Gp && this.fix[i] === 2)
                U -= DU[c] * gD[f] * (this.pb[i] - p[c] - (Gp[3 * c] * this.rPx[f] + Gp[3 * c + 1] * this.rPy[f] + Gp[3 * c + 2] * this.rPz[f]));
              if (!init) U += this.keepU(f, c, al, t0, t1, t2);
              if (this.vi && this.vi[i] && !init && Gp && this.fix[i] === 2) U = this.ventU(i, f, U, DU[c] * gD[f]);
              if (init) uf[f] = prv[f] = U;
              if (this.ale) U -= this.ale.mf[f];
              md[f] = this.rhob[i] * U;
            } else if (k === OUTF) {
              md[f] = Math.max(1e-30, this.rhob[i] * (u[c] * g.Sx[f] + v[c] * g.Sy[f] + w[c] * g.Sz[f]));
              out += md[f];
            } else if (k === INLET) inn -= md[f];
          }
        if (this.msrc) for (let c = 0; c < m.nc; c++) inn += this.msrc[c];
        if (out && !this.hasP) {
          const s = inn / out;
          for (let f = nInt; f < nf; f++) if (this.kind[f - nInt] === OUTF) md[f] *= s;
        }
        if (this.outSplit) this.outSplit(inn);
        this.hook('flux', init);
      },
  );
  // one face of a fan or porous jump: the plain flux once more, now with the step in pressure
  function jumpFlux(S, f, al, t0, t1, t2) {
    const { owner, neigh } = S.m,
      { p, rho, fw, gD, DU, uf } = S,
      Gp = S.gr.pm,
      o1 = S.old,
      o2 = S.old2 || S.old,
      O = owner[f],
      Q = neigh[f],
      a = fw[f],
      b = 1 - a,
      D = a * DU[O] + b * DU[Q],
      q = 3 * O,
      r = 3 * Q;
    let U = S.faceU(f, true);
    U -=
      D *
      gD[f] *
      (p[Q] - p[O] - ((a * Gp[q] + b * Gp[r]) * S.dx[f] + (a * Gp[q + 1] + b * Gp[r + 1]) * S.dy[f] + (a * Gp[q + 2] + b * Gp[r + 2]) * S.dz[f]));
    if (S.have) {
      U += (S.RX ? a * S.RX[O] + b * S.RX[Q] : 1 - al) * (uf[f] - S.ubar[f]);
      if (S.ale && t0) U += S.ale.past(f, 0.5 * (rho[O] * DU[O] + rho[Q] * DU[Q]), t1, t2);
      else if (t0 && o1) {
        U += 0.5 * (o1.rho[O] * DU[O] + o1.rho[Q] * DU[Q]) * t1 * (o1.uf[f] - o1.ubar[f]);
        if (t2) U += 0.5 * (o2.rho[O] * DU[O] + o2.rho[Q] * DU[Q]) * t2 * (o2.uf[f] - o2.ubar[f]);
      }
    }
    U = S.jumpU(S.ji[f], f, U, D * gD[f]);
    if (S.ale) U -= S.ale.mf[f];
    let h;
    if (S.comp) {
      const c = U >= 0 ? O : Q,
        G = S.gr.rho,
        [X, Y, Z] = U >= 0 ? [S.rPx, S.rPy, S.rPz] : [S.rNx, S.rNy, S.rNz];
      h = Math.max(0.1 * rho[c], rho[c] + G[3 * c] * X[f] + G[3 * c + 1] * Y[f] + G[3 * c + 2] * Z[f]);
    } else h = a * rho[O] + b * rho[Q];
    S.rf[f] = h;
    S.md[f] = h * U;
  }

  /* ---------- pressure correction ---------- */
  put(
    P,
    'pcorr',
    '',
    ['faceU', 'outCoef'],
    js =>
      function (D, alp, t0) {
        if (this.jf || this.vi) return js.call(this, D, alp, t0);
        const { nc } = this.m,
          { ap, dp, bb: b, pc, p } = this,
          comp = this.comp,
          G = this.s_.general,
          al = this.s_.controls.u,
          [, t1, t2] = this.timeCoef(),
          store = !comp && (this.rhoVar || this.varRho) && t0,
          sol = this.solid || null,
          T = traits(this);
        run.pcAsm(this, { D }, { alp, comp, R: this.R, damp: comp && !t0 ? (alp * (1 - al)) / al / 2 : 0, t0, t1, t2, ale: !!this.ale, store });
        this.hook('pressure', b);
        const r = run.pcMean(this, null, { cells: sol ? this.nFluid : nc, level: !this.hasP && !(comp && t0) })[0];
        this.amg.setup(ap, dp, !this.amg.ready || this.iter % 40 === 0);
        this.pit = this.amg.solve(pc, b, this.tr ? 0.01 : 0.05, 30, !comp);
        run.pcEnd(
          this,
          { D, G: slot(this, 'pc') },
          { upd: 1, gg: this.s_.methods.grad === 'gg', alp, comp, pop: G.pop, R: this.R, t0, shift: !this.hasP && !comp, ref: this.ref0 || 0 },
        );
        this.ufSet = this.s_.methods.scheme !== 'piso';
        const closed = !T.flows;
        let [ref, all] = run.pcFaces(this, { D }, { alp, R: this.R, setuf: this.ufSet, closed });
        if (comp && !t0 && !this.hasP && this.mass0 && !this.msrc) {
          // steady gas in a closed box: hold the mass it started with
          const V = this.g.V;
          let M = 0,
            C = 0;
          for (let c = 0; c < nc; c++)
            if (!sol || !sol[c]) {
              const k = V[c] / (this.R * this.T[c]);
              M += (p[c] + G.pop) * k;
              C += k;
            }
          const q = (this.mass0 - M) / C;
          for (let c = 0; c < nc; c++) p[c] += q;
        }
        this.have = true;
        if (!ref) {
          if (!closed) for (let f = 0; f < this.m.nInt; f++) all += this.rf[f] * this.Sm[f];
          ref = all * 0.05 * this.Uref;
        }
        return r / Math.max(ref, 1e-30);
      },
  );

  /* ---------- transported scalars ---------- */
  function transport(S, name, gb, held, al, scheme, t0, t1, t2, pin, lo, ready) {
    const { nc } = S.m,
      phi = S[name],
      phb = S[name + 'b'],
      pos = name === 'k' || name === 'e' || name === 'nt', // quantities that must stay positive
      tx = name === 'T' && S.tx ? S.tx : null, // thermal add-on: implicit walls, solids and joined faces
      o1 = S.old,
      o2 = S.old2 || o1,
      ale = !!S.ale,
      G = ready ? S.gr[name] : S.grad(name, phi, phb, pos || name === 's' ? 2 : S.lim);
    const r = run.scalar(
      S,
      {
        phi,
        phb,
        G,
        gf: S.gf || null, // add-ons may supply the diffusivity at each interior face
        gb,
        held,
        txD: tx ? tx.D : null,
        txB: tx ? tx.B : null,
        pin: pin || null,
        o1: o1 && o1[name],
        o2: o2 && o2[name],
        r1: ale ? S.ale.m1 : tx ? tx.rc : o1 && o1.rho,
        r2: ale ? S.ale.m2 : tx ? tx.rc : o2 && o2.rho,
      },
      { pos, ho: scheme !== 'first', t0, t1, t2, ale, al, local: S.local, pace: hold.pace, floor: hold.floor, raw: !!tx, decay: name === 'k' || name === 'e' },
    )[0];
    if (tx) return tx.solve(S, al, lo);
    const { a, diag: d, bb: b } = S,
      warm = name === 'T' && S.comp,
      // k, epsilon and omega may change by at most a factor of ten per iteration, gas temperature by less: stops start-up spikes
      limits = { lo: warm ? 0.7 : 0.1, hi: warm ? 1.4 : name === 'k' || name === 'e' ? 10 : 0, least: lo };
    if (name === 'T' || name === 's') {
      const A = S.amgT || (S.amgT = new AMG(nc, S.ia, S.ja));
      let was = null;
      if (warm) {
        was = S.hot || (S.hot = new Float64Array(nc));
        run.pins(S, { phi, pin: null, was }, {});
      }
      A.setup(a, d, !A.ready || S.iter % 40 === 0);
      let it = A.solve(phi, b, 0.02, 12, false);
      // A gas temperature is often not solved within these steps (one in 14 left more than 5% on a transonic foil, at worst 98%), which moves single cells by degrees
      // and upsets the turbulence after it. Starting again from what was reached helps nearly always.
      // Not where nothing holds the temperature, as in a closed box with insulated walls: there it would run away.
      if (name === 'T' && it >= 12 && !A.solved) {
        const { nInt, nf } = S.m;
        let tied = t0 > 0 || al < 1 || held.some(v => v);
        for (let f = nInt; f < nf && !tied; f++) tied = S.md[f] < 0;
        for (let k = 1; tied && k < 3 && it >= 12 * k; k++) it += A.solve(phi, b, 0.02, 12, false);
      }
      if (was || lo > -1e299) run.clip(S, { phi, was }, limits);
    } else if (S.stiff && S.ilu) {
      S.ilu.factor(a, d);
      S.ilu.solveAll([phi], [b], 0.02, 5, limits);
    } else if (core.solvers) {
      one[0] = 1;
      one[1] = 3;
      one[2] = 2; // forward, backward, forward
      one[3] = 1;
      one[4] = limits.lo;
      one[5] = limits.hi;
      one[6] = limits.least;
      N.gs(S.plan, a, d, phi, null, null, b, null, null, one);
    } else {
      const was = Float64Array.from(phi);
      for (let k = 0; k < 3; k++) AMG.gs(S.mat, phi, b, k % 2 === 0);
      keepWithin(phi, was, limits);
    }
    return r;
  }
  put(
    P,
    'scalar',
    '',
    ['along', 'hold1'],
    js =>
      function (name, gb, fixed, al, scheme, t0, t1, t2, pin, lo = -1e300) {
        if (!hold || !this.plan || !F64(gb)) return js.call(this, name, gb, fixed, al, scheme, t0, t1, t2, pin, lo);
        const held = this.isHeld || (this.isHeld = new Uint8Array(this.nb));
        for (let i = 0; i < this.nb; i++) held[i] = fixed(i) ? 1 : 0;
        return transport(this, name, gb, held, al, scheme, t0, t1, t2, pin, lo, false);
      },
  );
  const scalarN = P.scalar;

  /* ---------- turbulence ---------- */
  put(
    P,
    'turbulence',
    '',
    ['omFace', 'strain', 'vort', 'sstWall'],
    js =>
      function (res, t0, t1, t2) {
        if (this.xt && this.xt.step) return this.xt.step(this, res, [t0, t1, t2]);
        const vm = this.fam;
        if (!hold || this.scalar !== scalarN || (this.sstw && !this.rgh && !nearWall)) return js.call(this, res, t0, t1, t2);
        if (vm === 'les') {
          velocityGrads(this, 0);
          run.rates(this, { S: null, O: null, mutOut: this.mut, Gw: this.gr.w || null }, { dim: this.D });
          this.applyBC();
          return;
        }
        const { nc } = this.m,
          ct = this.s_.controls,
          sch = this.s_.methods.turb,
          T = traits(this),
          gb = this.tgb || (this.tgb = new Float64Array(this.nb)),
          F = n => this[n] || (this[n] = new Float64Array(nc));
        if (vm === 'sa') {
          const O = this.sy,
            X = this.sz;
          velocityGrads(this, 0, { O });
          grads(this, [[this.nt, this.ntb, slot(this, 'nt')]], 2, { X });
          run.turbSrc(this, { S: O }, { what: 5 });
          run.turbBnd(this, null, { factor: 1.5 });
          // over rough open ground (y0) larger steps make the lowest cells swing back and forth for ever
          res.nut = transport(this, 'nt', gb, T.inwall, this.y0 ? Math.min(ct.k, 0.5) : ct.k, sch, t0, t1, t2, null, 0, true);
        } else {
          const S = this.sn || (this.sn = new Float64Array(nc)),
            sst = vm === 'sst',
            rng = vm === 'rng';
          velocityGrads(this, 0, { S });
          const pin = F('pin');
          F('Gk');
          F('cn');
          run.turbWall(this, { S }, { sst });
          if (sst) {
            grads(
              this,
              [
                [this.k, this.kb, slot(this, 'k')],
                [this.e, this.eb, slot(this, 'e')],
              ],
              2,
              { X: this.sz },
            );
            run.turbSrc(this, { S }, { what: 0 });
            run.turbBnd(this, null, { factor: 1 });
            if (this.wthFor !== this.wd || !this.omf) {
              // the first time JavaScript also measures the thickness of the cells across the wall direction
              this.omFace(this.gam);
            }
            run.omega(this, null, {});
            const keep = this.gf;
            this.gf = this.omf;
            res.omega = transport(this, 'e', gb, T.inflow, ct.e, sch, t0, t1, t2, pin, 1e-12, true);
            this.gf = keep;
            run.turbSrc(this, { S }, { what: 1 });
            run.turbBnd(this, null, { factor: 1 });
            res.k = transport(this, 'k', gb, T.inflow, ct.k, sch, t0, t1, t2, null, 1e-14, true);
          } else {
            const se = rng ? 0.7194 : this.sigE || 1.3, // sigE: value that keeps a wind profile in balance
              sk = rng ? 0.7194 : 1;
            run.turbSrc(this, { S }, { what: rng ? 3 : 2, se });
            run.turbBnd(this, null, { factor: 1 });
            res.eps = transport(this, 'e', gb, T.inflow, ct.e, sch, t0, t1, t2, pin, 1e-14, false);
            run.turbSrc(this, { S }, { what: 4, sk });
            run.turbBnd(this, null, { factor: 1 });
            res.k = transport(this, 'k', gb, T.inflow, ct.k, sch, t0, t1, t2, null, 1e-14, false);
          }
          this.S_ = S;
        }
        this.eddy(ct.mut);
        this.applyBC();
      },
  );
  put(
    P,
    'eddy',
    '',
    [],
    js =>
      function (al) {
        if (!this.plan || (this.xt && this.xt.eddy)) return js.call(this, al);
        const vm = this.fam;
        run.eddy(
          this,
          { S: vm === 'sst' ? this.S_ || this.zero : null },
          { what: vm === 'sa' ? 0 : vm === 'sst' ? 1 : 2, al, cap: this.mutCap || (vm === 'sa' ? 1e6 : 1e5), cmu: vm === 'rng' ? 0.0845 : 0.09 },
        );
      },
  );

  /* ---------- temperature, properties, rates, old time levels ---------- */
  put(P, 'energy', '', ['strain'], js =>
    function (t0, t1, t2) {
      if (!hold || !this.plan || this.scalar !== scalarN) return js.call(this, t0, t1, t2);
      const { nc } = this.m,
        M = this.s_.material,
        g = this.g,
        { Su, Sp, T, kind, fix } = this,
        z = traits(this),
        cp = M.cp;
      run.energySrc(
        this,
        { Gu: this.gr.u || null, Gv: this.gr.v || null, Gw: this.gr.w || null },
        {
          cp,
          k0: this.inv ? 1e-12 : M.kt / cp,
          Prt: M.Prt,
          comp: this.comp,
          inv: this.inv,
          heating: !!this.s_.models.heating && !!this.gr.u,
          ho: this.s_.methods.mom !== 'first',
          t0,
          t1,
          t2,
        },
      );
      if (z.heat)
        for (let c = 0; c < nc; c++) {
          const q = z.heat[this.m.cellZone[c]];
          if (q) Su[c] += q({ x: g.cx[c], y: g.cy[c], z: g.cz[c], t: this.time, T: T[c] }) / cp;
        }
      this.hook('energy', Su, Sp);
      const held = this.isHeld || (this.isHeld = new Uint8Array(this.nb));
      for (let i = 0; i < this.nb; i++) {
        const k = kind[i];
        held[i] = k === WALL ? fix[i] & 1 : k === INLET || k === PIN || (k === FAR && fix[i] === 255) ? 1 : 0;
      }
      const r = transport(this, 'T', this.gamb, held, this.s_.controls.T, this.s_.methods.energy, t0, t1, t2, null, this.comp ? (this.lidOf ? this.lidOf.T : 1) : -1e300, false);
      this.applyBC();
      return r;
    },
  );
  put(P, 'bound', '', ['lid'], js =>
    function () {
      if (!this.plan) return js.call(this);
      if (this.lidOf === undefined || this.lidMoves) this.lidOf = this.lid();
      this.held = null;
      if (!this.lidOf) return;
      const [n, at] = run.bound(this, null, this.lidOf),
        g = this.g;
      if (n) this.held = { n, x: g.cx[at], y: g.cy[at], z: g.cz[at] };
    },
  );
  put(P, 'props', '', ['strain'], js =>
    function (al, force) {
      const M = this.s_.material,
        { rho } = this;
      if (!this.plan) return js.call(this, al, force);
      if (!this.comp && (force || rho[0] !== M.rho)) rho.fill(M.rho);
      const visc = this.inv ? 1 : M.muModel === 'sutherland' ? 2 : M.muModel === 'power-law' && this.gr.u ? 3 : 1;
      run.props(
        this,
        { S: visc === 3 ? this.strain() : null },
        { gas: this.comp, al, force, pop: this.s_.general.pop, R: this.R, visc, mu0: this.inv ? 1e-30 : M.mu, n: M.n },
      );
      this.hook('props', al, force);
    },
  );
  const rate = (name, key, at) =>
    put(P, name, '', [], js =>
      function () {
        if (!this.plan || !this.gr.u || !this.gr.v || !this.gr.w) return js.call(this);
        run.rates(this, { S: null, O: null, mutOut: null, wd: null, [key]: this[at] }, { dim: this.D });
        return this[at];
      },
    );
  rate('strain', 'S', 'sx');
  rate('vort', 'O', 'sy');
  put(P, 'saveOld', '', [], () =>
    function (first) {
      const o = this.old,
        n = this.old2,
        S = {},
        pairs = [];
      for (const k of ['u', 'v', 'w', 'T', 'k', 'e', 'nt', 's', 'rho', 'p', 'uf', 'ubar'])
        pairs.push(this[k], (S[k] = n ? n[k] : new Float64Array(this[k].length)));
      while (pairs.length < 26) pairs.push(null);
      N.copy(...pairs, Float64Array.of(12));
      this.old2 = first ? null : o;
      this.old = S;
    },
  );

  /* ---------- boundary values ----------
     The settings of every zone as numbers. A constant goes in zc; a formula (or anything that varies from face to face) gets a column of cols, filled in
     here and refreshed only when it depends on time or the mesh has moved. Places in the tables: see core/edge.c. */
  const U_ = 0,
    V_ = 1,
    W_ = 2,
    T_ = 3,
    S_ = 4,
    P_ = 5,
    TI_ = 6,
    MR_ = 7,
    Q_ = 8,
    H_ = 9,
    TINF_ = 10,
    UW_ = 11,
    M_ = 12;
  function edgeTable(S) {
    let t = S.edge_;
    if (!t || t.zb !== S.zb || t.ex !== S.ex || t.spin !== S.spin || t.energy !== S.s_.models.energy) t = S.edge_ = makeEdges(S);
    if (t.bad) return null;
    if (t.geo !== S.geoV || (t.live.length && (t.time !== S.time || t.iter !== S.iter))) {
      for (const c of t.geo !== S.geoV ? t.all : t.live) c.fill();
      t.geo = S.geoV;
      t.time = S.time;
      t.iter = S.iter;
    }
    return t;
  }
  function makeEdges(S) {
    const m = S.m,
      nz = m.zones.length,
      g = S.g,
      K = MR.KIND,
      en = S.s_.models.energy,
      t = { zb: S.zb, ex: S.ex, spin: S.spin, energy: en, bad: false, all: [], live: [], geo: -1 },
      zi = (t.zi = new Int32Array(8 * nz + 1)),
      zs = (t.zs = new Int32Array(16 * nz + 1).fill(-1)),
      zc = (t.zc = new Float64Array(16 * nz + 1)),
      list = [];
    const put = (z, k, E, timed) => {
      if (typeof E !== 'function') return (t.bad = true);
      if (E.constant) zc[16 * z + k] = +E.value;
      else {
        zs[16 * z + k] = list.length;
        list.push([z, E, timed]);
      }
    };
    m.zones.forEach((z, q) => {
      const b = S.zb[q],
        E = S.ex[q],
        k = K[b.type],
        i = 8 * q,
        timed = n => /\b(t|iter)\b/.test(String(b[n])),
        set = (at, n) => put(q, at, E[n], timed(n));
      zi[i] = k;
      zi[i + 1] = b.slip === 'slip' ? 1 : 0;
      zi[i + 5] = z.start;
      zi[i + 6] = z.count;
      if (k === undefined) return (t.bad = true);
      if (k === WALL) {
        if (b.motion === 'moving') {
          set(U_, 'u');
          set(V_, 'v');
          if (!S.two) set(W_, 'w');
        } else if (b.motion === 'rotating') {
          const live = ['omega', 'ox', 'oy', 'oz'].some(timed);
          if (S.two) {
            put(q, U_, e => -E.omega(e) * (e.y - E.oy(e)), live);
            put(q, V_, e => E.omega(e) * (e.x - E.ox(e)), live);
          } else {
            put(q, V_, e => -E.omega(e) * (e.z - E.oz(e)), live);
            put(q, W_, e => E.omega(e) * (e.y - E.oy(e)), live);
          }
        }
        if (S.spin && b.motion === 'fixed' && b.frame !== 'lab') {
          const at = f => {
            const p = S.spin[m.cellZone[m.owner[f]]];
            return p ? p.at(g.fx[f], g.fy[f], g.fz[f]) : [0, 0, 0];
          };
          for (const [k3, d] of [
            [U_, 0],
            [V_, 1],
            [W_, 2],
          ])
            put(q, k3, (e, f) => at(f)[d], false);
          put(
            q,
            UW_,
            (e, f) => {
              const v = at(f),
                s = S.Sm[f] || 1e-300;
              return (v[0] * S.g.Sx[f]) / s + (v[1] * S.g.Sy[f]) / s + (v[2] * S.g.Sz[f]) / s;
            },
            false,
          );
        }
        if (en && !S.tx) {
          if (b.thermal === 'temp') {
            zi[i + 2] = 1;
            set(T_, 'T');
          } else if (b.thermal === 'convection') {
            zi[i + 2] = 2;
            set(H_, 'h');
            set(TINF_, 'Tinf');
          } else set(Q_, 'q');
        }
        if (b.sbc === 'value') {
          zi[i + 3] = 1;
          set(S_, 's');
        }
        return;
      }
      if (k === SYM || k === OUTF) return;
      set(T_, 'T');
      set(S_, 's');
      if (S.turb) {
        set(TI_, 'TI');
        set(MR_, 'mr');
      }
      if (k === POUT) set(P_, 'p');
      else if (k === PIN) set(P_, 'p0');
      if (b.type === 'far-field') {
        zi[i + 4] = 4;
        set(P_, 'p');
        set(M_, 'M');
        set(U_, 'dx');
        set(V_, 'dy');
        if (!S.two) set(W_, 'dz');
      } else if (b.type === 'mass-flow-inlet') {
        zi[i + 4] = 3;
        set(U_, 'mdot');
      } else if (b.type === 'velocity-inlet') {
        if (b.mode === 'components') {
          zi[i + 4] = 1;
          set(U_, 'u');
          set(V_, 'v');
          if (!S.two) set(W_, 'w');
        } else {
          zi[i + 4] = 2;
          set(U_, 'U');
        }
      }
    });
    if (t.bad) return t;
    t.cols = list.length ? new Float64Array(list.length * S.nb) : null;
    list.forEach(([q, E, timed], s) => {
      const z = m.zones[q],
        col = {
          fill() {
            for (let f = z.start; f < z.start + z.count; f++) t.cols[s * S.nb + f - m.nInt] = +E(S.env(f), f);
          },
        };
      t.all.push(col);
      if (timed) t.live.push(col);
    });
    return t;
  }
  const inlet0 = P.inletU;
  put(P, 'applyBC', '', ['inletU', 'pbx', 'along', 'totalState', 'sonicLimit', 'gamma', 'env'], js =>
    function () {
      const t = this.plan && this.inletU === inlet0 ? edgeTable(this) : null;
      if (!t) return js.call(this);
      const M = this.s_.material,
        en = this.s_.models.energy,
        tx = en && this.tx ? this.tx : null,
        zones = this.m.zones.length,
        pop = this.s_.general.pop,
        gamma = this.gamma(),
        R = this.R,
        comp = this.comp;
      run.edgeIn(this, null, { zones, gamma, R });
      this.hook('inlet');
      run.edges(
        this,
        { Gb: (this.shock ? this.gr.pl : this.gr.p) || null, GT: this.gr.T || null, txT: tx ? tx.Tw : null, txq: tx ? tx.q : null },
        {
          zones,
          energy: en,
          inv: this.inv,
          comp,
          turb: this.turb,
          sst: this.fam === 'sst',
          pop,
          R,
          cp: M.cp,
          gamma,
          Uref: this.Uref || 0,
          nu0: M.mu / M.rho,
          have: this.have,
        },
      );
      this.hook('bc');
      run.edgeEnd(this, null, { comp, pop, R });
      this.hook('phases'); // free surface: density, viscosity and mass flux of the mixture at the boundary
      this.wallVisc();
      this.hook('boundary');
    },
  );
  put(P, 'wallVisc', '', [], js =>
    function () {
      if (!this.plan || (this.sstw && !this.rgh && !nearWall)) return js.call(this);
      if (!this.mw) this.mw = new Float64Array(this.nb);
      if (!this.ys) {
        this.ys = new Float64Array(this.nb);
        this.ws = new Float64Array(this.nb);
      }
      const M = this.s_.material,
        T = traits(this);
      let Ew = null;
      if (this.rgh && this.turb) {
        // rough walls come with their own wall constant
        const { nInt, owner } = this.m;
        Ew = this.ew || (this.ew = new Float64Array(this.nb));
        for (let i = 0; i < this.nb; i++) {
          if (this.kind[i] !== WALL || T.slip[i]) continue;
          const c = owner[i + nInt];
          Ew[i] = this.rgh(i, c, (this.Sm[i + nInt] || 1e-300) / this.gD[i + nInt], this.mu[c] / this.rho[c]);
        }
      }
      run.wallVisc(
        this,
        { Ew },
        { turb: this.turb, inv: this.inv, blend: this.fam === 'sa' || this.fam === 'les', sst: this.fam === 'sst', kt: M.kt, cp: M.cp, Prt: M.Prt },
      );
    },
  );
  put(P, 'wallUpdate', '', [], js =>
    function () {
      if (!this.plan) return js.call(this);
      run.edgeFollow(this, null, { inv: this.inv });
      if ((this.turb || traits(this).open) && !this.comp) this.applyBC();
    },
  );

  /* ---------- speed test ----------
     The same flow (SST turbulence between two walls, 3D bricks refined towards the walls) at a few sizes, a few iterations with each engine.
     Other files add engines: MR.speedEngines.push({what, on(), off()}); on() may be asynchronous, and the engine is left out when it throws. */
  MR.speedEngines = MR.speedEngines || [];
  // built straight into typed arrays, because the ordinary mesh makers need many seconds and gigabytes for a million cells
  function brick(nx, ny, nz) {
    const nc = nx * ny * nz,
      nn = (nx + 1) * (ny + 1) * (nz + 1),
      nInt = (nx - 1) * ny * nz + nx * (ny - 1) * nz + nx * ny * (nz - 1),
      nf = nInt + 2 * (ny * nz + nx * nz + nx * ny),
      nodes = new Float64Array(3 * nn),
      fN = new Int32Array(4 * nf),
      fOff = Int32Array.from({ length: nf + 1 }, (_, i) => 4 * i),
      owner = new Int32Array(nf),
      neigh = new Int32Array(nf).fill(-1),
      Y = Float64Array.from({ length: ny + 1 }, (_, j) => 0.5 + (0.5 * Math.tanh(2.6 * ((2 * j) / ny - 1))) / Math.tanh(2.6)),
      N3 = (i, j, k) => i + (nx + 1) * (j + (ny + 1) * k),
      C = (i, j, k) => i + nx * (j + ny * k);
    for (let k = 0, q = 0; k <= nz; k++)
      for (let j = 0; j <= ny; j++)
        for (let i = 0; i <= nx; i++) {
          nodes[q++] = (2 * i) / nx;
          nodes[q++] = Y[j];
          nodes[q++] = k / nz;
        }
    let f = 0;
    const face = (d, i, j, k, o, n) => {
      const q = 4 * f;
      fN[q] = N3(i, j, k);
      fN[q + 1] = d === 0 ? N3(i, j + 1, k) : N3(i + 1, j, k);
      fN[q + 2] = d === 0 ? N3(i, j + 1, k + 1) : d === 1 ? N3(i + 1, j, k + 1) : N3(i + 1, j + 1, k);
      fN[q + 3] = d === 2 ? N3(i, j + 1, k) : N3(i, j, k + 1);
      owner[f] = o;
      neigh[f++] = n;
    };
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const c = C(i, j, k);
          if (i + 1 < nx) face(0, i + 1, j, k, c, c + 1);
          if (j + 1 < ny) face(1, i, j + 1, k, c, c + nx);
          if (k + 1 < nz) face(2, i, j, k + 1, c, c + nx * ny);
        }
    const zones = [],
      zone = (name, type, fill) => {
        const start = f;
        fill();
        zones.push({ name, type, start, count: f - start });
      },
      yz = (i, at) => {
        for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) face(0, at, j, k, C(i, j, k), -1);
      },
      xz = (j, at) => {
        for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) face(1, i, at, k, C(i, j, k), -1);
      },
      xy = (k, at) => {
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) face(2, i, j, at, C(i, j, k), -1);
      };
    zone('inlet', 'velocity-inlet', () => yz(0, 0));
    zone('outlet', 'pressure-outlet', () => yz(nx - 1, nx));
    zone('wall', 'wall', () => (xz(0, 0), xz(ny - 1, ny)));
    zone('sides', 'symmetry', () => (xy(0, 0), xy(nz - 1, nz)));
    return { dim: 3, nodes, fOff, fN, owner, neigh, nInt, nf, nc, zones, cellZone: new Int32Array(nc), cellZones: [{ name: 'fluid', type: 'fluid' }] };
  }
  core.brick = brick;
  function speedCase(n) {
    const h = Math.cbrt(n / 4),
      m = brick(Math.round(2 * h), Math.round(1.6 * h), Math.max(2, Math.round(n / Math.round(2 * h) / Math.round(1.6 * h)))),
      s = MR.defaultSetup(),
      { potential, wallDist } = P;
    for (const z of m.zones) s.bc[z.name] = MR.defaultBC(z.type, z.name);
    s.models.visc = 'sst';
    s.material.rho = 1.2;
    s.material.mu = 1.8e-5;
    s.bc.inlet.U = 10;
    // the start of the flow is not what is measured, and here the distance to the wall is known
    P.potential = () => {};
    P.wallDist = function () {
      this.wd = Float64Array.from(this.g.cy, y => Math.min(y, 1 - y));
    };
    try {
      return new MR.Solver(m, s);
    } finally {
      P.potential = potential;
      P.wallDist = wallDist;
    }
  }
  /* -> [{what, cells, msPerIteration, speedup, estimated?}]. onProgress({text, done, total}) before every piece. sizes and seconds are for tests. */
  MR.speedTest = async function (onProgress = () => {}, { sizes, seconds = 2, stress = false } = {}) {
    // stress: only the fast engines, on meshes that double until the memory of this computer is used up
    sizes = sizes || (stress ? [1e6, 2e6, 4e6, 6e6, 8e6] : [50000, 300000, 1000000]);
    const was = par.threads,
      now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
      breathe = () => new Promise(r => setTimeout(r, 0)),
      tidy = S => {
        // each engine starts from its own multigrid levels
        for (const A of [S.amg, S.amgT]) if (A) ((A.ready = false), (A.L.length = 1));
      },
      engines = [
        { what: 'One core, JavaScript', js: true, on: () => (core.on = false), off: () => (core.on = true) },
        { what: 'One core, native', on: () => core.setThreads(1), off: () => core.setThreads(was) },
        { what: 'All cores', on: () => core.setThreads(was), off() {} },
        ...MR.speedEngines,
      ].slice(stress ? 2 : 0),
      rows = [],
      os = H.require('os'),
      sweep = async () => {
        // let go of the last mesh before the next is measured against what is free. In a task of its own: a solver that was
        // looked up through a weak reference stays until the task that did so is over
        await breathe();
        try {
          H.require('v8').setFlagsFromString('--expose-gc');
          H.require('vm').runInNewContext('gc')();
        } catch (e) {
          /* the engine tidies up by itself, only later */
        }
        return new Promise(r => setTimeout(r, 400)); // the arrays go back to the system beside this thread
      };
    for (const e of engines) e.slow = false;
    let mem = 32e9;
    try {
      mem = H.require('os').totalmem();
    } catch (e) {
      /* unknown: assume enough */
    }
    if (!stress) sizes = sizes.filter(n => n * 2500 < mem * 0.35); // a solver takes about 2.5 kB a cell with everything in it
    let jsRate = 0,
      done = 0;
    const total = sizes.length * engines.length;
    // each size in a call of its own: a paused function keeps everything it has named, so in one loop the last solver
    // would still be held when the free memory is measured for the next
    const size = async n => {
      onProgress({ text: 'Building ' + n.toLocaleString('en-US') + ' cells', done, total, rows });
      await breathe();
      if (stress) {
        const need = n * 2900,
          // a Mac counts memory it can hand back at once as used, so there the whole is the better measure
          free = os.platform() === 'darwin' ? mem * 0.75 - process.memoryUsage().rss : os.freemem();
        if (need > 0.97 * free) {
          rows.push({ what: `Not tried: needs about ${(need / 1e9).toFixed(0)} GB of memory, ${(free / 1e9).toFixed(0)} GB is free`, cells: n, skipped: true });
          return false;
        }
      }
      let S;
      try {
        S = speedCase(n);
        core.setThreads(was);
        for (let i = 0; i < 3; i++) S.iterate(); // past the first moments of the flow
      } catch (x) {
        if (!stress) throw x;
        rows.push({ what: 'Ran out of memory (' + x.message + ')', cells: n, skipped: true });
        return false;
      }
      const cells = S.m.nc;
      let base = 0;
      for (const e of engines) {
        if (stress && e.slow) {
          done++;
          continue; // it lost to the processor on the size before, and larger ones would only take longer
        }
        onProgress({ text: e.what + ', ' + cells.toLocaleString('en-US') + ' cells', done: done++, total });
        await breathe();
        if (e.js && jsRate * cells > 4000) {
          // minutes in JavaScript: scale up from the size before
          base = jsRate * cells;
          rows.push({ what: e.what + ' (scaled up from the smaller size)', cells, msPerIteration: base, speedup: 1, estimated: true });
          continue;
        }
        try {
          await e.on();
          tidy(S);
          S.iterate();
          const t = [],
            t0 = now();
          do {
            const a = now();
            S.iterate();
            t.push(now() - a);
          } while (t.length < 2 || (now() - t0 < 1000 * seconds && t.length < 40));
          const ms = t.sort((a, b) => a - b)[t.length >> 1];
          if (e.js) {
            base = ms;
            jsRate = ms / cells;
          }
          if (stress && !base) base = ms;
          const idle = e.idle ? e.idle() : '';
          if (idle) throw Error(idle);
          e.slow = stress && e.idle && ms > 1.2 * base;
          rows.push({ what: e.what, cells, msPerIteration: ms, speedup: base / ms, ...(stress ? { memory: process.memoryUsage().rss } : {}) });
        } catch (x) {
          if (stress) rows.push({ what: e.what + ': did not run (' + String(x.message).split('\n')[0] + ')', cells, skipped: true });
          say('speed test left out "' + e.what + '": ' + x.message);
        } finally {
          await e.off();
        }
      }
      return true;
    };
    for (const n of sizes) {
      if (stress) await sweep();
      if (!(await size(n))) break;
    }
    if (stress) await sweep();
    onProgress({ text: '', done: total, total });
    return rows;
  };

  const i = core.info();
  say(i.threads + ' of ' + i.max + ' threads, ' + i.isa);
})(typeof globalThis !== 'undefined' ? globalThis : self);
