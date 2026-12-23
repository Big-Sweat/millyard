/* Cribwork statics: linear and nonlinear static structural analysis.

   TR.solvers.static(doc, geom, mesh, analysis, ctx) -> Result
   Linear models are factorised once and solved for every load step. Anything that changes with the answer (large deflection, yielding, rubber,
   opening and sliding contact, one-way springs) goes through Newton-Raphson with substeps that shrink when it struggles and grow when it doesn't.

   TR.statics.Model    the nonlinear state of a system: internal forces, tangent, element history, contact. Usable by other solvers:
     m = new TR.statics.Model(sys)
     m.start(t0)                         history at rest
     m.step(t, ramp)                     new target: loads, supports and temperatures at time t
     m.eval(u, {K:true}) -> bool         fills m.r (reduced out-of-balance force), m.A (tangent, when asked), m.ref (force scale). false = cut the step
     m.solve(r) -> dq                    direct, iterative, or GMRES when friction makes the tangent unsymmetric
     m.commit(u) / m.revert()            accept or drop the step
     m.full(u) -> {fint, fext}           on all dofs, for reactions
   TR.statics.Solver   picks a direct or iterative method from the size of the matrix */
(function () {
  'use strict';
  const TR = globalThis.TR, FE = TR.fe, V = TR.v3, ST = (TR.statics = {});
  const now = () => (globalThis.performance ? performance.now() : Date.now()) / 1000;
  const norm = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s); };
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const amax = (a) => { let s = 0; for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > s) s = v; } return s; };

  /* ================================================================ choosing and running the equation solver */
  const LIMIT = { bytes: 1.3e9, flops: 1.2e12 }; // beyond this a direct factor is too big or too slow for a browser tab
  /* the desktop engine has all cores and the computer's memory to work with, so there a direct factor stays the better choice for longer */
  const limits = () => (TR.la.backend === 'native' ? { bytes: 0.55 * TR.la.maxBytes, flops: 1.2e12 * Math.min(12, 3 * TR.la.threads()), hard: TR.la.maxBytes, spare: 0.7 * TR.la.maxBytes } : { bytes: LIMIT.bytes, flops: LIMIT.flops, hard: 2.6e9, spare: 2.2e9 });
  class Solver {
    constructor(want, log) { this.want = want || 'auto'; this.log = log; this.F = null; this.P = null; this.iters = 0; this.nnz = 0; }
    pick(A) {
      if (A.P === this.P) return; if (this.F) { this.F.free(); this.F = null; } this.P = A.P; const lim = limits(); this.nnz = A.P.nnz;
      this.direct = this.want === 'direct' || (this.want !== 'iterative' && (A.P.n < 60000 || TR.la.fits(A.P, lim)));
      if (this.want === 'direct' && this.est.bytes > lim.hard) TR.fail(`The direct solver would need about ${(this.est.bytes / 1e9).toFixed(1)} GB for this model.`, 'Use the iterative solver, a coarser mesh, or linear elements.');
      this.method = this.direct ? 'direct (sparse)' : 'iterative (conjugate gradients)';
    }
    /* what a direct factor of this matrix takes. Worked out when it is asked for, because it needs the full ordering (kept with the pattern) */
    get est() { return TR.la.estimate(this.P); }
    /* set and solve with the graphics card in front: it is asked first, and whatever it can't or shouldn't do goes the usual way. sys names the node behind each equation. */
    async load(A, sys, o) {
      this.A = A; this.sys = sys; if (A.P !== this.P) this.quick = this.want === 'auto' && TR.pace.iterates({ n: A.P.n, nz: A.P.nnz, turning: TR.gpu ? TR.gpu.map(sys).turning : 0 }); if (TR.gpu && !this.card) this.card = new TR.gpu.Card(this.want, (t) => (sys.warn ? sys.warn(t) : this.log && this.log.push(t)));
      if (this.card && (await this.card.take(A, TR.gpu.map(sys)))) { this.nnz = A.P.nnz; this.direct = false; this.method = 'graphics card (multigrid conjugate gradients)'; return this; } if (this.method && this.method[0] === 'g') this.P = null; return this.set(A, o);
    }
    async run(b, o) {
      if (this.card && this.card.on) { const n0 = this.card.iters, x = await this.card.solve(b, Object.assign({ tol: 1e-8 }, o)); this.iters += this.card.iters - n0; if (x) return x; if (this.card.odd) this.quick = false; this.P = null; this.set(this.A); } return this.solve(b, o);
    }
    /* which node every equation belongs to: with it the grouped preconditioners carry turning as well as shifting, which halves the iterations */
    where(n) { const m = this.sys && TR.gpu && TR.gpu.map(this.sys); return m && m.nodes.length === n ? { nodes: m.nodes, dirs: m.dirs, coords: m.coords } : null; }
    set(A, o) { const t = now(); if (!this.quick) this.pick(A); else if (A.P !== this.P) { if (this.F) this.F.free(); this.F = null; this.P = A.P; this.nnz = A.P.nnz; this.direct = false; this.method = 'iterative (conjugate gradients)'; } // no need to work out what a factor would cost
      this.A = A; this.turns = 0; if (this.direct) { this.pc = null; if (this.F) this.F.refactor(A); else { this.F = TR.la.factor(A, o); this.took = now() - t; } } return this; }
    /* Automatic tries the iterative solver first on large solids (js/pace.js). It is left for the usual choice when it settles slowly, when friction needs many solves at once, or when one matrix serves many loads */
    settle(why) { this.quick = false; this.P = null; this.set(this.A); if (this.direct) this.slow = why; }
    told() { return TR.pace.told(this.want, this.card, this.direct, this.slow); }
    solve(b, o) {
      o = o || {}; const n = b.length; if (this.quick && (o.anti || ++this.turns > 8)) this.settle(o.anti ? 'friction needs many solves of the same equations' : 'many loads share the same equations');
      if (o.anti) { // unsymmetric tangent: the symmetric half makes a very good preconditioner
        const A = this.A, mul = (x, y) => { TR.la.mul(A, x, y); o.anti(x, y); return y; };
        const pre = this.direct ? (r, z) => { z.set(this.F.solve(r)); } : (r, z) => { z.set(TR.la.pcg(A, r, { tol: 1e-3, maxIter: 400, ...this.where(r.length) }).x); };
        let R = TR.la.gmres(mul, b, { tol: o.tol || 1e-8, maxIter: 80, precond: pre, restart: 40 }); if (!R.ok && R.res > 1e-3) R = TR.la.bicgstab(mul, b, { tol: 1e-6, maxIter: 80, precond: pre, x0: R.x }); this.iters += R.iters; if (R.ok || R.res < 1e-2) return R.x; // else fall back on the symmetric half
      }
      if (this.direct) { if (!this.took) return this.F.solve(b); const t = now(), x = this.F.solve(b); TR.pace.direct(this.A, this.took, now() - t); this.took = 0; return x; }
      if (!n || !norm(b)) return new Float64Array(n);
      let R = TR.pace.pcg(this.A, b, { tol: o.tol || 1e-8, precond: 'ic', x0: o.x0, onIter: o.onIter, hurry: this.quick, ...this.where(n) }); this.iters += R.iters; if (R.ok) return R.x;
      if (R.gave) { this.settle('the iterative one was slow to settle on this model'); return this.solve(b, Object.assign({}, o, { x0: R.res < 1 ? R.x : undefined })); }
      R = TR.la.pcg(this.A, b, { tol: o.tol || 1e-8, precond: 'amg', x0: R.res < 1 ? R.x : undefined, onIter: o.onIter, ...this.where(n) }); this.iters += R.iters; if (R.ok || R.res < 1e-6) return R.x;
      if (this.est.bytes < limits().spare) { if (this.log) this.log.push(`The iterative solver stalled at ${R.res.toExponential(1)}, so the direct solver took over.`); this.direct = true; this.quick = false; this.method = 'direct (sparse)'; this.set(this.A); return this.F.solve(b); }
      TR.fail(`The iterative solver stopped at a relative error of ${R.res.toExponential(1)}.`, 'Badly shaped elements, very thin parts or a part that is barely held slow it down. Refine the mesh there or switch to the direct solver.');
    }
    free() { if (this.F) this.F.free(); this.F = null; if (this.card) this.card.free(); }
  }
  ST.Solver = Solver;

  /* ================================================================ shared pieces of a result */
  const isSup = (l) => TR.schema.load[l.kind] && TR.schema.load[l.kind].group === 'Supports';
  function reactions(sys, resid, u) {
    const out = {}; for (const id in sys.owners) { const O = sys.owners[id]; if (O.beam) { const m = 12, ue = new Float64Array(m); [O.A, O.B].forEach((n, k) => { for (let c = 0; c < 6; c++) ue[6 * k + c] = u[sys.off[n] + c]; }); const f = TR.el.beamForces ? TR.el.beamForces('beam2', O.xe, ue, O.mat, O.o) : null; out[id] = { F: [0, 0, 0], M: [0, 0, 0], beam: f }; continue; } const r = sys.reaction(id, resid, u); out[id] = { F: r.F, M: r.M, c: r.c }; if (r.N != null) out[id].N = r.N; }
    return out;
  }
  /* sum of applied forces against the sum of what the supports push back with */
  function balance(sys, fext, react, inner) {
    const A = [0, 0, 0], R = [0, 0, 0], axi = sys.blocks.length > 0 && sys.blocks.every((b) => b.o ? b.o.flat === 'axi' : b.flat === 'axi'); let scale = 0;
    for (let i = 0; i < sys.nx; i++) { const k = Math.min(3, sys.nd[i]); if (k < 2) continue; for (let c = 0; c < k; c++) { const v = fext[sys.off[i] + c]; if (c === 0 && axi) continue; A[c] += v; scale += Math.abs(v); } } if (axi) for (const id in react) if (react[id].F) react[id].F[0] = 0; // around the whole circle, sideways forces cancel
    const hold = (F) => { scale += V.len(F) * 1e3; for (let c = 0; c < 3; c++) R[c] += F[c]; }; // a held model without loads is measured against its own reactions
    for (const l of FE.live(sys.analysis.loads)) if (isSup(l) && react[l.id]) hold(react[l.id].F);
    for (const c of FE.live(sys.doc.connections)) if (c.ground && react[c.id]) hold(react[c.id].F);
    const top = Math.max(V.len(A), V.len(R), 1e-3 * scale, 1e-9 * (inner || 0), 1e-30); return { applied: A, reaction: R, scale, error: V.len(V.add(A, R)) / top };
  }
  ST.reactions = reactions; ST.balance = balance;
  const offsets = (mesh) => { const o = new Map(); let k = 0; for (const b of mesh.blocks) { o.set(b.e0, k); k += b.ne * TR.ET[b.type].npe; } o.total = k; return o; };
  /* stress at element nodes, from the linear law or from the stored history */
  function stresses(sys, u, hist, T) {
    const at = offsets(sys.mesh), n = at.total, shell = sys.blocks.some((b) => b.E.shell), out = { sig: new Float64Array(6 * n), eps: new Float64Array(6 * n), epeq: null }; if (shell) for (const k of ['sigBot', 'epsBot', 'sigMid', 'epsMid']) out[k] = new Float64Array(6 * n);
    if (hist && sys.blocks.some((b) => plastic(b.mat))) out.epeq = new Float64Array(n);
    let un = null; // movement three numbers a node, for the blocks the desktop engine does whole
    sys.blocks.forEach((b, bi) => {
      if (b.rigid) return; const s0 = 6 * at.get(b.e0), s1 = s0 + 6 * b.ne * b.npe, Q = hist && hist[bi] ? FE.packedNL(b, T, sys.large) : null, P = hist && hist[bi] || T ? null : FE.packed(b, null, 'S');
      if (Q && TR.native.elemNlStress(Q, sys.X, b.conn, b.dofs, u, hist[bi], T ? Model.prototype.nodeT.call({ T, sys }) : null, out.sig.subarray(s0, s1), out.eps.subarray(s0, s1), out.epeq ? out.epeq.subarray(s0 / 6, s1 / 6) : null) < 0) return;
      if (P) { if (!un) { un = new Float64Array(3 * sys.nx); for (let i = 0; i < sys.nx; i++) for (let k = 0; k < Math.min(3, sys.nd[i]); k++) un[3 * i + k] = u[sys.off[i] + k]; } const e = TR.native.elemStress(P, sys.X, b.conn, un, out.sig.subarray(s0, s1), out.eps.subarray(s0, s1)); if (e >= 0) FE.folded(sys, b, e); return; }
      const N = b.npe, xe = new Float64Array(3 * N), ue = new Float64Array(b.m), Te = new Float64Array(N), s = new Float64Array(6 * N), e6 = new Float64Array(6 * N), ep = new Float64Array(N), H = hist && hist[bi], ns = H ? H.length / b.ne : 0, o0 = at.get(b.e0);
      for (let e = 0; e < b.ne; e++) {
        FE.gather(sys.X, b, e, xe); for (let i = 0; i < b.m; i++) ue[i] = u[b.dofs[e * b.m + i]]; const o = sys.elemO(b, e, T); if (T) { for (let i = 0; i < N; i++) { const q = b.conn[e * N + i]; Te[i] = T[q < sys.nn ? q : sys.twinOf(q)]; } o.Te = Te; o.Tref = b.Tref; } else o.Te = undefined; o.large = sys.large;
        for (const [layer, A, B] of b.E.shell ? [[1, 'sig', 'eps'], [0, 'sigMid', 'epsMid'], [-1, 'sigBot', 'epsBot']] : [[0, 'sig', 'eps']]) {
          o.layer = layer; if (H) TR.el.stressNL(b.type, xe, ue, H.subarray(e * ns, e * ns + ns), b.mat, o, s, e6, ep); else TR.el.stress(b.type, xe, ue, b.mat, o, s, e6);
          out[A].set(s, 6 * (o0 + e * N)); out[B].set(e6, 6 * (o0 + e * N)); if (H && out.epeq) for (let i = 0; i < N; i++) out.epeq[o0 + e * N + i] = Math.max(out.epeq[o0 + e * N + i], ep[i]);
        }
      }
      b.o.Te = undefined; b.o.layer = undefined; b.o.large = undefined;
    });
    return out;
  }
  ST.stresses = stresses;
  const plastic = (m) => m.plastic && m.plastic !== 'none' && !hyper(m), hyper = (m) => m.hyper && m.hyper !== 'none';
  const tdep = (m) => ['E', 'nu', 'alpha'].some((k) => m[k] && typeof m[k] === 'object');
  const say = (t) => `${+t.toPrecision(4)} s`;
  function whereIs(sys, eqs) { // equation numbers -> part names
    const s = new Set(); for (let d = 0; d < sys.nf && s.size < 4; d++) if (eqs.has(sys.eqOf[d])) { const p = sys.partIdxX[sys.dofNode[d]]; if (p >= 0) s.add(sys.doc.parts.find((q) => q.id === sys.partList[p]).name); } return [...s];
  }

  /* ================================================================ entry */
  TR.solvers.static = async function (doc, geom, mesh, analysis, ctx) {
    ctx = Object.assign({ progress() {}, async tick() {}, results: {} }, ctx); const t0 = now(); if (TR.la.ready) await TR.la.ready();
    ctx.progress({ phase: 'setup', pct: 0.02, text: 'Setting up the equations' }); await ctx.tick();
    const sys = FE.build(doc, geom, mesh, analysis, ctx), why = [];
    if (sys.large) why.push('large deflection'); if (sys.contacts.some((c) => !c.keep && !c.ground)) why.push('contact that can open or slide'); if (sys.contacts.some((c) => c.ground)) why.push('a compression only support'); if (sys.springs.some((s) => s.kind !== 'both')) why.push('one-way springs');
    if (sys.blocks.some((b) => !b.rigid && plastic(b.mat))) why.push('plasticity'); if (sys.blocks.some((b) => !b.rigid && hyper(b.mat))) why.push('hyperelastic material');
    if (why.length && analysis.set.inertiaRelief) sys.warn('Inertia relief works with linear models only; it was applied to the undeformed shape.');
    const res = why.length ? await nonlinear(sys, ctx, why) : await linear(sys, ctx);
    res.stats.time = now() - t0; res.warnings = [...new Set([...mesh.warnings || [], ...sys.warnings])]; res.log = [...sys.log, ...res.log]; res.analysis = analysis.id; res.type = 'static'; return res;
  };

  /* ================================================================ linear */
  async function linear(sys, ctx) {
    const a = sys.analysis, set = a.set, ends = FE.endTimes(a), log = [], S = new Solver(set.solver, log), res = { ok: true, sets: [], log, stats: {} }, timedLoads = FE.live(a.loads).some((l) => Object.values(l).some((v) => FE.timed(v)));
    FE.requireHeld(sys);
    const reK = sys.hasTemp && sys.tempVaries && sys.blocks.some((b) => tdep(b.mat)); let A = null, u = null, worst = 0, energy = {}, bal = null;
    const nsub = timedLoads && set.sub0 > 1 ? Math.min(100, set.sub0) : 1;
    for (let k = 0; k < ends.length; k++) for (let j = 1; j <= nsub; j++) {
      const ta = k ? ends[k - 1] : 0, t = ta + ((ends[k] - ta) * j) / nsub, ramp = k ? 1 : (t - 0) / ends[0];
      if (k === 1 && j === 1 && sys.bolts.length && sys.lockBolts(u)) { A = null; log.push('Bolts were locked at the length they had after step 1.'); }
      if (!A || reK) {
        ctx.progress({ phase: 'matrix', pct: 0.1, text: `Building ${sys.n.toLocaleString('en-US')} equations` }); await ctx.tick();
        A = sys.Kmat({ t }); ctx.progress({ phase: 'factor', pct: 0.35, text: 'Preparing the equation solver' }); await ctx.tick(); await S.load(A, sys, { onProgress: (p) => ctx.progress({ phase: 'factor', pct: 0.35 + 0.35 * p }) });
      }
      const full = sys.loadFull(t, { ramp }), g = sys.g(t, { ramp }); if (sys.relief) relieve(sys, full, res);
      const rhsF = Float64Array.from(full); let gmax = 0; if (g.any) { const kg = sys.Kmul(g); for (let i = 0; i < rhsF.length; i++) rhsF[i] -= kg[i]; gmax = amax(g); }
      const b = sys.reduce(rhsF); const q = await S.run(b, { onIter: iterTalk(ctx), tick: ctx.tick });
      u = sys.addT(q, Float64Array.from(g)); await ctx.tick();
      const ku = sys.Kmul(u), resid = new Float64Array(sys.nf); for (let i = 0; i < resid.length; i++) resid[i] = ku[i] - full[i];
      if (sys.weakVal) for (let d = 0; d < sys.off[sys.nn]; d++) { const e = sys.eqOf[d]; if (e >= 0 && d - sys.off[sys.dofNode[d]] < 3) resid[d] += sys.weakVal * q[e]; }
      const rn = norm(sys.reduce(resid)) / Math.max(norm(b), norm(sys.reduce(full)), 1e-300); worst = Math.max(worst, norm(b) ? rn : 0);
      if (!isFinite(rn) || rn > 1e-2) { const bad = S.F && S.F.tiny && S.F.tiny.length ? whereIs(sys, new Set(S.F.tiny)) : []; TR.fail(`The equations couldn’t be solved: ${bad.length ? `“${bad.join('”, “')}” is not held firmly enough` : 'part of the model can move without resistance'}.`, 'Check that every part has a support or is joined to one, and that beams and shells can’t spin about their own axis.'); }
      const sp = sys.split(u), react = reactions(sys, resid, u); bal = balance(sys, sys.relief ? full : sys.loadFull(t, { ramp, mech: true }), react, norm(ku)); const R = { label: ends.length * nsub > 1 ? say(t) : say(t), t, u: sp.u, rot: sp.rot, react, contact: {} };
      if (sys.hasTemp) R.T = Float64Array.from(sys.temp(t, ramp));
      for (const C of sys.linContacts) { C.linState(u); R.contact[C.id] = C.result(); }
      if (sys.bolts.length) Object.assign(R, stresses(sys, u, null, sys.hasTemp ? sys.temp(t, ramp) : null)); // the cut shank can't be read back from nodal displacements
      if (sys.bolts.length) R.bolts = boltState(sys, u, react);
      energy = { strain: 0.5 * dot(u, ku), work: 0.5 * dot(u, full) + 0.5 * dot(resid, u) }; if (sys.weakVal) { let e = 0, f = 0; for (let d = 0; d < sys.off[sys.nn]; d++) { const k1 = sys.eqOf[d]; if (k1 >= 0 && d - sys.off[sys.dofNode[d]] < 3) { e += 0.5 * sys.weakVal * u[d] * u[d]; f += Math.abs(sys.weakVal * u[d]); } } energy.weak = e; const app = V.len(bal.applied); if (f > 0.01 * Math.max(app, 1e-3 * (bal.scale || 0), 1e-30) && app > 0) sys.warn('Weak springs carry a noticeable part of the load. The model isn’t held properly, so check its supports.'); }
      res.sets.push(R); ctx.progress({ phase: 'steps', pct: 0.75 + (0.2 * (k * nsub + j)) / (ends.length * nsub), text: `Load at ${say(t)}` }); void gmax;
    }
    const big = amax(res.sets[res.sets.length - 1].u), size = bbox(sys); if (big > 0.1 * size) sys.warn(`Deformation is ${(100 * big / size).toFixed(0)}% of the size of the model. Turn on large deflection for a trustworthy answer.`);
    Object.assign(res.stats, { eqs: sys.n, nnz: S.nnz, method: S.method, iters: S.iters, energy, balance: bal, residual: worst }, S.told()); S.free(); return res;
  }
  const iterTalk = (ctx) => { const h = []; return (it, r) => { if (it % 20 === 0) { h.push([it, r]); ctx.progress({ phase: 'iterate', pct: 0.6, text: `Iteration ${it}, error ${r.toExponential(1)}`, series: { residual: h } }); } }; };
  const bbox = (sys) => { const lo = [1e99, 1e99, 1e99], hi = [-1e99, -1e99, -1e99]; for (let i = 0; i < sys.nn; i++) if (sys.nd[i]) for (let k = 0; k < 3; k++) { const v = sys.X[3 * i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1; };
  function boltState(sys, u, react) { const o = {}; for (const B of sys.bolts) o[B.l.id] = { name: B.name, preload: react[B.l.id] ? react[B.l.id].N : null, adjustment: u[sys.off[B.node]] }; return o; }
  /* balance the load with rigid-body acceleration: f <- f - M R (R'MR)^-1 R'f */
  function relieve(sys, f, res) {
    const R = sys.relief; if (!R.MR) { R.MR = R.modes.map((v) => sys.Mmul(v)); const k = R.modes.length; R.G = new Float64Array(k * k); for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) R.G[i * k + j] = dot(R.modes[i], R.MR[j]); }
    const k = R.modes.length, c = FE.solveDense(R.G, R.modes.map((v) => dot(v, f)), k); if (!c) TR.fail('Inertia relief needs mass.', 'Give the materials a density.'); for (let j = 0; j < k; j++) for (let i = 0; i < f.length; i++) f[i] -= c[j] * R.MR[j][i];
    const acc = [0, 0, 0]; let m = 0; const ex = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((d) => sys.influence(d)); const total = new Float64Array(sys.nf); for (let j = 0; j < k; j++) for (let i = 0; i < f.length; i++) total[i] += c[j] * R.MR[j][i]; m = dot(ex[0], sys.Mmul(ex[0])) || 1; for (let d = 0; d < 3; d++) acc[d] = dot(ex[d], total) / m; res.stats.inertiaRelief = { accel: acc, mass: m };
  }

  /* ================================================================ nonlinear state */
  class Model {
    constructor(sys, o) {
      this.sys = sys; this.o = o || {}; const a = sys.analysis.set || {}; this.S = new Solver(a.solver, sys.log); this.nlb = sys.blocks.map((b) => !b.rigid && (sys.large || plastic(b.mat) || hyper(b.mat))); this.isNL = (b) => this.nlb[sys.blocks.indexOf(b)];
      this.h0 = sys.blocks.map((b, i) => (this.nlb[i] ? new Float64Array(b.ne * TR.el.ns(b.type, b.o)) : null)); this.h1 = this.h0.map((h) => h && new Float64Array(h.length));
      sys.blocks.forEach((b, i) => { const h = this.h0[i]; if (!h) return; const n = h.length / b.ne; for (let e = 0; e < b.ne; e++) TR.el.init(b.type, b.mat, h.subarray(e * n, e * n + n)); });
      this.linAny = this.nlb.some((v, i) => !v && !sys.blocks[i].rigid) || sys.extras.some((x) => x.K && !(x.nl)) || sys.linContacts.length > 0; this.tdep = sys.hasTemp && sys.tempVaries !== false && sys.blocks.some((b, i) => !this.nlb[i] && tdep(b.mat));
      this.weak = 0; this.stab = 0; this.u0 = new Float64Array(sys.nf); this.anti = [];
    }
    start() { this.t = 0; for (const C of this.sys.contacts) { C.begin(); C.update(this.u0); C.commit(); } }
    skip(b) { return this.isNL(b); }
    /* loads and prescribed motion at time t */
    step(t, ramp, dt) {
      const sys = this.sys; this.t = t; this.ramp = ramp; this.dt = dt || 1; this.b = sys.rhs(t, ramp); sys.g(t, { ramp }); // checks for conflicting supports once
      this.T = sys.hasTemp ? Float64Array.from(sys.temp(t, ramp)) : null; this.fext = sys.loadFull(t, { ramp, nl: true, follow: false, skipThermal: (b) => this.isNL(b) });
      if (this.linAny && !sys.large && (!this.A0 || this.tdep || this.ver !== sys.version)) this.A0 = null;
    }
    base() { // stiffness that doesn't change during the run
      const sys = this.sys; if (this.A0 && this.A0.P === sys.P && !sys.large) return this.A0; return (this.A0 = sys.Kmat({ t: this.t, nl: true, skip: (b) => this.isNL(b), noWeak: true }));
    }
    /* follow turning links and moving contact; the pattern grows when new neighbours meet */
    place(u) { const sys = this.sys; let grew = false; if (sys.large && sys.hasNL && sys.relinearize(u)) grew = true; for (const C of sys.contacts) if (C.update(u)) grew = true; if (grew) sys.newPattern(); return grew; }
    /* out-of-balance force (and tangent) at u */
    eval(u, o) {
      const sys = this.sys, want = !!(o && o.K), large = sys.large; this.place(u); const asm = sys.assembler(), A0 = want || !large ? this.base() : null, f = new Float64Array(sys.nf), fc = new Float64Array(sys.nf); let A = null, ok = true;
      const miss = sys.eqResidual(this.b, u), gd = sys.fromRhs(miss), push = want && gd.any && amax(gd) > 0 ? gd : null; this.gd = gd; const kg = push ? new Float64Array(sys.nf) : null;
      if (want) { A = this.A && this.A.P === A0.P && this.A !== A0 ? this.A : TR.la.matrix(A0.P); A.a.set(A0.a); this.A = A; } this.anti = [];
      const times = (Ke, d, o1, m) => { for (let i = 0; i < m; i++) { const p = d[o1 + i]; if (p < 0) continue; let s = 0; for (let j = 0; j < m; j++) { const q = d[o1 + j]; if (q >= 0) s += Ke[i * m + j] * push[q]; } kg[p] += s; } };
      const touches = (d, o1, m) => { for (let i = 0; i < m; i++) if (d[o1 + i] >= 0 && push[d[o1 + i]]) return true; return false; };
      for (let k = 0; k < asm.sets.length && ok; k++) {
        const s = asm.sets[k];
        if (s.block) {
          const bi = sys.blocks.indexOf(s.block), b = s.block; if (!this.nlb[bi]) continue; const all = FE.packedNL(b, this.T, large);
          if (all) { // the desktop engine takes the whole block; only the tangents of elements with constrained nodes are made here, by the loop below
            const e = TR.native.elemNl(all, sys.X, b.conn, b.dofs, u, this.h0[bi], this.h1[bi], this.nodeT(), f, ...(want ? [A.P.blocks[k].eq, A.P.ptr, A.P.idx, A.a, push, kg] : [])); if (e >= 0) { ok = false; this.badElem = [b, e]; break; } if (!want || !asm.sup[k]) continue;
          }
          const N = b.npe, m = b.m, xe = new Float64Array(3 * N), ue = new Float64Array(m), Te = new Float64Array(N), fe = new Float64Array(m), Ke = want ? new Float64Array(m * m) : null, ns = this.h0[bi].length / b.ne, T = this.T, big = large;
          for (let e = 0; e < b.ne; e++) {
            if (all && !asm.sup[k][e]) continue;
            FE.gather(sys.X, b, e, xe); for (let i = 0; i < m; i++) ue[i] = u[b.dofs[e * m + i]]; const eo = sys.elemO(b, e, T); eo.large = big; if (T) { for (let i = 0; i < N; i++) { const q = b.conn[e * N + i]; Te[i] = T[q < sys.nn ? q : sys.twinOf(q)]; } eo.Te = Te; eo.Tref = b.Tref; } else eo.Te = undefined;
            if (TR.el.nl(b.type, xe, ue, this.h0[bi].subarray(e * ns, e * ns + ns), this.h1[bi].subarray(e * ns, e * ns + ns), b.mat, eo, fe, Ke) === false) { ok = false; this.badElem = [b, e]; break; }
            if (all) { asm.add(A, k, e, Ke, 1); continue; }
            for (let i = 0; i < m; i++) f[b.dofs[e * m + i]] += fe[i]; if (want) { asm.add(A, k, e, Ke, 1); if (push && touches(b.dofs, e * m, m)) times(Ke, b.dofs, e * m, m); }
          }
          b.o.Te = undefined; b.o.large = undefined;
        } else if (s.press) this.press(asm, A, k, s, u, f, want, push ? times : null);
        else if (s.extras) s.extras.forEach((x, e) => { if (!x.nl) return; if (x.S) this.spring(asm, A, k, e, x, u, f, want, push ? times : null); else if (x.tag === 'beam') this.beam(asm, A, k, e, x, u, f, want, push ? times : null); });
      }
      if (!ok) return false;
      this.changes = 0; this.closed = 0;
      for (const C of sys.contacts) { const first = asm.sets.findIndex((s) => s.C === C && s.live); const r = C.eval(u, this.u0, { K: want, ramp: this.ramp, prime: this.prime }, (si, e, fe, Ke, Ka, set) => { const d = set.dofs, m = set.m, o1 = e * m; for (let i = 0; i < m; i++) if (d[o1 + i] >= 0) fc[d[o1 + i]] += fe[i]; if (Ke) { asm.add(A, first + si, e, Ke, 1); if (push && touches(d, o1, m)) times(Ke, d, o1, m); if (Ka) this.anti.push(d.subarray(o1, o1 + m), Ka.slice()); } }); this.changes += r.changes; this.closed += r.closed; }
      if (want) asm.flush(A);
      /* linear part */
      const ex = this.fext, fo = large ? sys.loadFull(this.t, { ramp: this.ramp, nl: true, follow: true, u, mech: true }) : null; let lin;
      if (large) { const kl = sys.Kmul(u, { nl: true, skip: () => true }); for (let i = 0; i < f.length; i++) f[i] += kl[i]; if (push) { const kq = sys.Kmul(push, { nl: true, skip: () => true }); for (let i = 0; i < f.length; i++) kg[i] += kq[i]; } }
      else if (this.linAny) { lin = TR.la.mul(this.base(), sys.pickFree(u), new Float64Array(sys.n)); const g = sys.g(this.t, { ramp: this.ramp }), key = this.t + '|' + this.ramp; if (g.any || push) { const g1 = Float64Array.from(g); if (push) { /* u misses the supports by push: use what u really is there */ for (let i = 0; i < g1.length; i++) g1[i] -= push[i]; } if (push || this._kgKey !== key) { this._kg = sys.reduce(sys.Kmul(g1, { nl: true, skip: (b) => this.isNL(b) })); this._kgKey = push ? null : key; } for (let i = 0; i < sys.n; i++) lin[i] += this._kg[i]; if (push) { const kq = sys.Kmul(push, { nl: true, skip: (b) => this.isNL(b) }); for (let i = 0; i < kg.length; i++) kg[i] += kq[i]; } } }
      const net = new Float64Array(sys.nf); for (let i = 0; i < net.length; i++) net[i] = ex[i] - f[i] - fc[i] + (fo ? fo[i] : 0); let pin = 0; for (const R of sys.rows) pin += net[R.s] ** 2; // forces met by supports set the scale when nothing is pushed
      const r = sys.reduce(net); if (lin) for (let i = 0; i < r.length; i++) r[i] -= lin[i]; this.fc = fc; this.fnl = f; this.fo = fo;
      if (!this.wk && this.weak && want) { const d = A.diag ? A.diag() : sys.diag(A); let s = 0, c = 0; for (const v of d) if (v > 0) { s += v; c++; } this.wk = (this.weak * s) / Math.max(1, c); }
      if (!this.sd && this.stab && want) { this.sd = Float64Array.from(A.diag ? A.diag() : sys.diag(A), (v) => Math.max(0, v) * this.stab * 1e-3); }
      if (this.wk || this.sd) { const q = sys.pickFree(u), q0 = sys.pickFree(this.u0), cs = this.sd ? 1 / this.dt : 0, trans = this.transEq(); this.stabF = this.sd ? new Float64Array(sys.n) : null; for (let i = 0; i < sys.n; i++) { let k = 0; if (this.wk && trans[i]) { k += this.wk; r[i] -= this.wk * q[i]; } if (this.sd) { const c = this.sd[i] * cs; k += c; const v = c * (q[i] - q0[i]); r[i] -= v; this.stabF[i] = v; } if (want && k) A.addDiag(i, k); } }
      this.r = r; this.ref = Math.max(norm(sys.reduce(fo ? add(ex, fo) : ex)), lin ? norm(lin) : 0, lin && this._kg ? norm(this._kg) : 0, Math.sqrt(pin), norm(sys.reduce(fc)));
      if (push) { this.rhs = Float64Array.from(r); const k1 = sys.reduce(kg); for (let i = 0; i < r.length; i++) this.rhs[i] -= k1[i]; } else this.rhs = r;
      this.miss = push ? amax(gd) : 0; for (let i = 0; i < r.length; i++) if (!isFinite(r[i])) return false; return true;
    }
    /* temperature at every node, copies at a bolt's cut included; null without heat */
    nodeT() { const T = this.T, sys = this.sys; if (!T) return null; const o = new Float64Array(sys.nx); for (let i = 0; i < o.length; i++) o[i] = T[i < sys.nn ? i : sys.twinOf(i)]; return o; }
    transEq() { const sys = this.sys; if (this._tr && this._trV === sys.version) return this._tr; const t = new Uint8Array(sys.n); for (let d = 0; d < sys.off[sys.nn]; d++) { const e = sys.eqOf[d]; if (e >= 0 && d - sys.off[sys.dofNode[d]] < 3) t[e] = 1; } this._tr = t; this._trV = sys.version; return t; }
    press(asm, A, k, s, u, f, want, times) {
      const sys = this.sys, n = s.n, m = s.m, T = FE.ftable[s.type], x = new Float64Array(3 * n), X0 = sys.X, fe = new Float64Array(m), Ke = want ? new Float64Array(m * m) : null, line = s.type[0] === 'l';
      for (let e = 0; e < s.ne; e++) {
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const d = s.dofs[e * m + 3 * i + c]; x[3 * i + c] = X0[3 * s.conn[e * n + i] + c] + (d >= 0 ? u[d] : 0); } fe.fill(0); if (Ke) Ke.fill(0); let sg = 1; if (line) { const t = [X0[3 * s.conn[e * n + 1]] - X0[3 * s.conn[e * n]], X0[3 * s.conn[e * n + 1] + 1] - X0[3 * s.conn[e * n] + 1], 0], o = s.edge.side(e, V.unit(t)); sg = t[1] * o[0] - t[0] * o[1] >= 0 ? 1 : -1; }
        for (let g = 0; g < T.ng; g++) {
          const a = [0, 0, 0], b = [0, 0, 0], xr = [0, 0, 0]; let rad = 0; for (let i = 0; i < n; i++) { const dr = T.D[g * 2 * n + 2 * i], ds = T.D[g * 2 * n + 2 * i + 1], N = T.N[g * n + i]; rad += N * x[3 * i]; for (let c = 0; c < 3; c++) { a[c] += dr * x[3 * i + c]; b[c] += ds * x[3 * i + c]; xr[c] += N * X0[3 * s.conn[e * n + i] + c]; } }
          if (line) { b[0] = b[1] = 0; b[2] = sg; } // a x z points out of the part
          let w = T.w[g] * s.press.press.p(this.t, this.ramp, null, xr); if (line) w *= s.edge.th * (s.edge.axi ? 2 * Math.PI * rad : 1); const N3 = V.cross(a, b);
          for (let i = 0; i < n; i++) { const c = w * T.N[g * n + i]; for (let d = 0; d < 3; d++) fe[3 * i + d] += c * N3[d]; if (Ke) for (let j = 0; j < n; j++) { const dr = T.D[g * 2 * n + 2 * j], ds = line ? 0 : T.D[g * 2 * n + 2 * j + 1], v = [ds * a[0] - dr * b[0], ds * a[1] - dr * b[1], ds * a[2] - dr * b[2]], S = [0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0]; for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) { const z = 0.5 * c * S[3 * p + q]; Ke[(3 * i + p) * m + 3 * j + q] += z; Ke[(3 * j + q) * m + 3 * i + p] += z; } } } // symmetric half: exact for closed or held surfaces
        }
        for (let i = 0; i < m; i++) { const d = s.dofs[e * m + i]; if (d >= 0) f[d] += fe[i]; } if (Ke) { asm.add(A, k, e, Ke, 1); if (times) times(Ke, s.dofs, e * m, m); }
      }
    }
    spring(asm, A, k, e, x, u, f, want, times) {
      const S = x.S, sys = this.sys, q = sys.springForce(S, u, this.ramp), m = x.dofs.length, g = m === 3 ? q.e : [...q.e, -q.e[0], -q.e[1], -q.e[2]]; for (let i = 0; i < m; i++) if (x.dofs[i] >= 0) f[x.dofs[i]] += q.F * g[i]; if (!want) return;
      const K = new Float64Array(m * m), t = sys.large && q.F ? q.F / (S.Lc || 1) : 0, kk = q.k || S.k * 1e-8; for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) K[i * m + j] = (kk - t) * g[i] * g[j] + (i % 3 === j % 3 ? (i < 3 === j < 3 ? t : -t) : 0); asm.add(A, k, e, K, 1); if (times) times(K, x.dofs, 0, m);
    }
    beam(asm, A, k, e, x, u, f, want, times) {
      const ue = new Float64Array(12); for (let i = 0; i < 12; i++) ue[i] = u[x.dofs[i]]; const n = TR.el.ns('beam2'), fe = new Float64Array(12), Ke = want ? new Float64Array(144) : null; if (!x.h) { x.h = new Float64Array(n); TR.el.init('beam2', x.mat, x.h); x.h1 = new Float64Array(n); }
      TR.el.nl('beam2', x.xe, ue, x.h, x.h1, x.mat, Object.assign({}, x.o, { large: true }), fe, Ke); for (let i = 0; i < 12; i++) f[x.dofs[i]] += fe[i]; if (want) { asm.add(A, k, e, Ke, 1); if (times) times(Ke, x.dofs, 0, 12); }
    }
    /* the same with the graphics card allowed. Friction makes the tangent unsymmetric, and that stays on the processor. */
    async run(b, o) { if (this.anti.length) return this.solve(b, o); await this.S.load(this.A, this.sys); return this.S.run(b, o); }
    solve(b, o) {
      const sys = this.sys, L = this.anti; this.S.set(this.A); let anti = null;
      if (L.length) { const xf = new Float64Array(sys.nf), yf = new Float64Array(sys.nf); anti = (x, y) => { xf.fill(0); yf.fill(0); sys.addT(x, xf); for (let q = 0; q < L.length; q += 2) { const d = L[q], K = L[q + 1], m = d.length; for (let i = 0; i < m; i++) if (d[i] >= 0) { let s = 0; for (let j = 0; j < m; j++) if (d[j] >= 0) s += K[i * m + j] * xf[d[j]]; yf[d[i]] += s; } } const r = sys.reduce(yf); for (let i = 0; i < r.length; i++) y[i] += r[i]; }; }
      return this.S.solve(b, Object.assign({ anti }, o));
    }
    commit(u) { this.u0 = Float64Array.from(u); for (let i = 0; i < this.h0.length; i++) if (this.h0[i]) { const t = this.h0[i]; this.h0[i] = this.h1[i]; this.h1[i] = t; } for (const x of this.sys.extras) if (x.h) x.h.set(x.h1); for (const C of this.sys.contacts) C.commit(); }
    revert() { for (const C of this.sys.contacts) C.revert(); }
    full(u) { // call right after eval(u)
      const sys = this.sys, fint = new Float64Array(sys.nf), fext = this.fo ? add(this.fext, this.fo) : Float64Array.from(this.fext), kl = sys.large || !this.linAny ? null : sys.Kmul(u, { nl: true, skip: (b) => this.isNL(b) }); for (let i = 0; i < fint.length; i++) fint[i] = this.fnl[i] + this.fc[i] + (kl ? kl[i] : 0); return { fint, fext, kl };
    }
    free() { this.S.free(); }
  }
  const add = (a, b) => { const o = Float64Array.from(a); for (let i = 0; i < o.length; i++) o[i] += b[i]; return o; };
  ST.Model = Model;

  /* ================================================================ Newton-Raphson over the load history */
  async function nonlinear(sys, ctx, why) {
    const a = sys.analysis, set = a.set, ends = FE.endTimes(a), log = [`Solved step by step because of ${why.join(', ')}.`], M = new Model(sys), res = { ok: true, sets: [], log, stats: {}, conv: { force: [], forceTol: [], disp: [], dispTol: [], time: [] } }, cv = res.conv, tolF = +set.tolF || 0.005, tolU = +set.tolU || 0.01, maxIt = Math.max(3, set.maxIt || 26), tEnd = ends[ends.length - 1];
    /* parts that only contact holds: tiny springs keep the equations solvable until contact takes over */
    if (sys.weakK) M.weak = sys.weakK;
    else if (sys.free.length && !sys.relief) { if (!sys.contacts.length) FE.requireHeld(sys); const gone = sys.freeWithContact; M.weak = gone.length ? 1e-7 : 1e-9; if (gone.length) sys.warn(`${FE.sayFree(sys, gone)} with nothing but tiny springs to hold ${gone.length > 1 ? 'them' : 'it'}. Add a support if that isn’t meant.`); else log.push('Parts held only by contact got tiny springs so they can’t drift while contact forms.'); }
    M.stab = +set.stabil || 0; M.start();
    let u = new Float64Array(sys.nf), t = 0, total = 0, sub = 0, cuts = 0, stop = null, eStrain = 0, eStab = 0, eFric = 0, prevF = null, bytes = 0, lastBal = null, lastMsg = '', refTop = 0;
    const fixed = set.autoSub === false, size = bbox(sys);
    outer: for (let k = 0; k < ends.length; k++) {
      const ta = k ? ends[k - 1] : 0, span = ends[k] - ta, n0 = Math.max(1, set.sub0 || 1, fixed ? 1 : set.subMin || 1), nMax = Math.max(n0, set.subMax || 100), dtMax = fixed ? span / n0 : span / Math.max(1, set.subMin || 1), dtMin = fixed ? span / n0 : span / (nMax * 10); let dt = span / n0, used = 0;
      if (k === 1 && sys.lockBolts(u)) { log.push('Bolts were locked at the length they had after step 1.'); M.A0 = null; }
      while (t < ends[k] - 1e-9 * span) {
        if (t + dt > ends[k] - 1e-6 * span) dt = ends[k] - t; else if (t + 2 * dt > ends[k] && t + dt < ends[k]) dt = Math.min(dt, (ends[k] - t) / 2 + 1e-12 * span);
        const t1 = t + dt, ramp = k ? 1 : t1 / ends[0]; M.step(t1, ramp, dt / span); let uu = Float64Array.from(u), it = 0, good = false, r0 = 0, best = Infinity, worse = 0, aug = 0, du = 0, e0 = 0, refIt = 0, bad = ''; const dSub = new Float64Array(sys.nf);
        M.prime = !!M.weak && !sub; const begun = M.eval(uu, { K: true }); M.prime = false; if (!begun) { bad = 'an element turned inside out'; } else for (it = 1; it <= maxIt; it++) {
          await ctx.tick(); total++; let dq; try { dq = await M.run(M.rhs, { tick: ctx.tick }); } catch (e) { if (e.cancelled) throw e; bad = e.message; break; }
          if (!dq || !isFinite(dq[0]) || !isFinite(norm(dq))) { bad = 'the equations became singular'; break; }
          const step = sys.addT(dq, Float64Array.from(M.gd)); e0 = Math.abs(dot(dq, M.rhs)); const first = it === 1, r1 = norm(M.r);
          if (amax(step) > 50 * size) { bad = 'part of the model flew off'; break; }
          /* take the step, shortening it when it overshoots */
          refIt = Math.max(refIt, M.ref); let s = 1, ok = false; const trial = new Float64Array(sys.nf);
          for (let c = 0; c < 6; c++) { for (let i = 0; i < trial.length; i++) trial[i] = uu[i] + s * step[i]; ok = M.eval(trial, { K: true }); if (ok) break; s *= first && M.miss ? 0.5 : 0.4; }
          if (!ok) { bad = 'an element turned inside out'; break; }
          let e1 = dot(dq, M.r);
          if (set.lineSearch !== false && !first && s === 1 && Math.abs(e1) > 0.7 * e0 && norm(M.r) > 1.0 * r1) { // energy along the step should drop to nearly zero
            let sa = 0, ea = e0, sb = 1, eb = e1, sBest = 1, eBest = Math.abs(e1); for (let c = 0; c < 4 && eBest > 0.5 * e0; c++) { let sn = ea * eb < 0 ? sa + ((sb - sa) * ea) / (ea - eb) : sb * 0.5; sn = Math.max(0.1, Math.min(0.95, sn)); for (let i = 0; i < trial.length; i++) trial[i] = uu[i] + sn * step[i]; if (!M.eval(trial, {})) break; const en = dot(dq, M.r); if (Math.abs(en) < eBest) { eBest = Math.abs(en); sBest = sn; } if (en * ea > 0) { sa = sn; ea = en; } else { sb = sn; eb = en; } if (sn <= 0.1) break; }
            s = sBest; for (let i = 0; i < trial.length; i++) trial[i] = uu[i] + s * step[i]; if (!M.eval(trial, { K: true })) { bad = 'an element turned inside out'; break; }
          }
          uu = trial; for (let i = 0; i < dSub.length; i++) dSub[i] += s * step[i]; du = s * transMax(sys, step); const uAll = Math.max(transMax(sys, dSub), 1e-14 * size), rn = norm(M.r), ref = Math.max(M.ref, 0.05 * refTop, 1e-6 * refIt, 1e-300); // coming back to zero load is judged against the largest load so far, and a stress-free turn against the forces met on the way
          cv.force.push([total, rn]); cv.forceTol.push([total, tolF * ref]); cv.disp.push([total, du]); cv.dispTol.push([total, tolU * uAll]); cv.time.push([total, t1]);
          if (total % 2 === 1 || total < 6) ctx.progress({ phase: 'solve', pct: 0.05 + (0.9 * (t + 0.3 * dt)) / tEnd, text: `Load at ${say(t1)}, substep ${sub + 1}, iteration ${it}${sys.contacts.length ? `, ${M.closed} points in contact` : ''}`, series: { force: cv.force, forceTol: cv.forceTol, disp: cv.disp, dispTol: cv.dispTol } });
          const small = rn <= tolF * ref, tiny = rn <= 1e-4 * tolF * ref, still = du <= tolU * uAll, exact = du <= 1e-10 * uAll && it > 2, calm = M.changes <= Math.floor(0.002 * M.closed);
          if (((small && (still || tiny)) || exact) && ((calm && M.miss <= 1e-9 * size) || ref <= 1e-290)) {
            let more = false; if (aug < 6) for (const C of sys.contacts) if (C.c.form !== 'penalty' && C.augment(2e-3 * C.S.h)) more = true; if (more) { aug++; if (!M.eval(uu, { K: true })) { bad = 'contact pressure update failed'; break; } r0 = 0; best = Infinity; continue; } good = true; break;
          }
          if (!r0) r0 = rn; if (rn < 0.9 * best) { best = rn; worse = 0; } else worse++; if (it > 8 && worse > 8 && !M.changes) { bad = 'the forces stopped getting closer to balance'; break; } if (rn > 1e6 * Math.max(r0, ref)) { bad = 'the forces ran away'; break; }
        }
        if (!good) {
          M.revert(); lastMsg = bad || `the forces were not in balance after ${maxIt} iterations`; cuts++; M.A = null; const next = dt * (it <= 2 ? 0.25 : 0.4);
          if (fixed || next < dtMin || used >= nMax * 2) { stop = { t, target: ends[k], why: lastMsg }; break outer; }
          log.push(`At ${say(t1)}: ${lastMsg}. Trying a smaller step.`); dt = next; for (const C of sys.contacts) C.update(u); continue;
        }
        /* accepted */
        const F = M.full(uu), resid = new Float64Array(sys.nf); for (let i = 0; i < resid.length; i++) resid[i] = F.fint[i] - F.fext[i];
        if (M.wk) { const q = sys.pickFree(uu), tr = M.transEq(); let c = 0; for (let i = 0; i < q.length; i++) if (tr[i]) c += Math.abs(M.wk * q[i]); M.wkF = c; }
        const el = F.kl ? add(M.fnl, F.kl) : M.fnl, old = prevF || new Float64Array(sys.nf); for (let i = 0; i < el.length; i++) eStrain += 0.5 * (el[i] + old[i]) * (uu[i] - u[i]); prevF = Float64Array.from(el);
        if (M.stabF) { const q1 = sys.pickFree(uu), q0 = sys.pickFree(u); for (let i = 0; i < q1.length; i++) eStab += M.stabF[i] * (q1[i] - q0[i]); }
        for (const C of sys.contacts) for (const p of C.P) if (p.st === 2 && p.ds) eFric += V.len(p.t) * p.ds * p.w;
        const react = reactions(sys, resid, uu); lastBal = balance(sys, sys.loadFull(t1, { ramp, mech: true, u: sys.large ? uu : undefined, nl: sys.large }), react, norm(M.fnl)); if (sys.large) addPressure(sys, M, uu, lastBal, react);
        refTop = Math.max(refTop, M.ref); M.commit(uu); u = uu; t = t1; sub++; used++; const sp = sys.split(u), R = { label: say(t), t, u: sp.u, rot: sp.rot, react, contact: {}, end: Math.abs(t - ends[k]) < 1e-9 * span };
        if (M.nlb.some((v) => v) || sys.bolts.length) { const h = M.nlb.some((v) => v) ? M.h0.map((q) => q) : null; Object.assign(R, stresses(sys, u, h, M.T)); } if (M.T) R.T = Float64Array.from(M.T);
        for (const C of [...sys.contacts, ...sys.linContacts]) { if (!sys.contacts.includes(C)) C.linState(u); if (C.ground) { R.contact[C.id] = C.result(); continue; } R.contact[C.id] = C.result(); } if (sys.bolts.length) R.bolts = boltState(sys, u, react);
        res.sets.push(R); bytes += R.sig ? 16 * R.sig.length : 0; bytes += 8 * R.u.length; if (bytes > 3.5e8 && res.sets.length > 6) { const keep = res.sets.filter((q, i) => q.end || i % 2 === 0 || i === res.sets.length - 1); bytes *= keep.length / res.sets.length; res.sets = keep; }
        if (!fixed) { if (it <= 5 && aug < 2) dt = Math.min(dtMax, dt * 2); else if (it <= 9) dt = Math.min(dtMax, dt * 1.3); else if (it > 16) dt *= 0.7; }
        if (used > nMax * 3) { stop = { t, target: ends[k], why: `it used more than ${nMax * 3} substeps` }; break outer; }
      }
    }
    if (stop) {
      res.ok = false; res.stopped = stop; const pct = (100 * (stop.t - (ends.filter((e) => e <= stop.t + 1e-12).pop() || 0))) / ((ends.find((e) => e > stop.t + 1e-12) || tEnd) - (ends.filter((e) => e <= stop.t + 1e-12).pop() || 0));
      const tip = /inside out/.test(stop.why) ? 'Refine the mesh where it deforms most, or apply the load in more substeps.' : sys.contacts.length ? 'Check that parts touch at the start, lower the contact stiffness factor, or allow more substeps.' : why.includes('plasticity') ? 'The part may have yielded right through: the load can be more than it can carry. Look at the last solved step.' : 'The structure may have buckled or reached its limit load. Look at the last solved step, allow more substeps, or add a little stabilization.';
      if (!res.sets.length) TR.fail(`The solution didn’t get past the first bit of load: ${stop.why}.`, tip);
      sys.warn(`Stopped at ${pct.toFixed(0)}% of the load ${ends.length > 1 ? `in step ${ends.findIndex((e) => e > stop.t + 1e-12) + 1} ` : ''}(time ${say(stop.t)}): ${stop.why}. Results up to there are kept. ${tip}`);
    }
    if (M.wkF && lastBal) { const app = V.len(lastBal.applied); if (M.wkF > 0.02 * app && app > 0) sys.warn('Tiny helper springs carry a noticeable part of the load. A part isn’t held properly, so check supports and contact.'); }
    if (eStab && eStab > 0.05 * Math.abs(eStrain)) sys.warn(`Stabilization absorbed ${((100 * eStab) / (Math.abs(eStrain) || 1)).toFixed(0)}% of the strain energy. Lower it and compare.`);
    if (!sys.large) { const big = amax(res.sets[res.sets.length - 1].u); if (big > 0.1 * size) sys.warn(`Deformation is ${((100 * big) / size).toFixed(0)}% of the size of the model. Turn on large deflection for a trustworthy answer.`); }
    Object.assign(res.stats, { eqs: sys.n, nnz: M.S.nnz, method: `Newton-Raphson, ${M.S.method}`, iters: total, substeps: sub, cuts, energy: { strain: eStrain, stabil: eStab, friction: eFric }, balance: lastBal, weakForce: M.wkF || 0 }, M.S.told()); M.free(); return res;
  }
  /* pressure that turned with the surface counts as applied load */
  function addPressure(sys, M, u, bal, react) {
    const asm = sys.assembler(), f = new Float64Array(sys.nf); asm.sets.forEach((s, k) => { if (s.press) M.press(asm, null, k, s, u, f, false, null); }); for (let i = 0; i < sys.nx; i++) for (let c = 0; c < Math.min(3, sys.nd[i]); c++) if (sys.nd[i] > 1) bal.applied[c] -= f[sys.off[i] + c];
    void react; bal.error = V.len(V.add(bal.applied, bal.reaction)) / Math.max(V.len(bal.applied), V.len(bal.reaction), 1e-30);
  }
  function transMax(sys, v) { let m = 0; for (let i = 0; i < sys.nx; i++) { const k = sys.nd[i], d = sys.off[i]; if (k < 2) continue; for (let c = 0; c < Math.min(3, k); c++) { const x = Math.abs(v[d + c]); if (x > m) m = x; } } return m; }
})();
