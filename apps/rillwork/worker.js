/* Rillwork engine worker: owns the mesh and the solver, answers the page's requests while it runs.
   The page joins the engine files and this one, in that order, and starts the result as one worker. Protocol: SPEC.md. */
(function () {
  'use strict';
  const MR = globalThis.MR;
  let mesh = null, // current mesh
    S = null, // current solver
    setup = null, // last settings received
    geoDirty = true, // the mesh changed since the solver was built
    lastSTL = null, // triangles of the last STL, so tunnel settings can change without sending it again
    recipe = null, // how the mesh was made, for add-on commands that rebuild it
    run = null; // {stop:false} while a run is going
  const now = () => performance.now();
  // hand control back to the message queue between batches, without the 4 ms clamp of setTimeout
  const pause = (() => {
    const c = new MessageChannel(),
      q = [];
    c.port1.onmessage = () => q.shift()();
    return () => new Promise(r => (q.push(r), c.port2.postMessage(0)));
  })();
  const need = (v, msg) => {
    if (!v) throw Error(msg);
    return v;
  };
  const solver = () => need(S, 'Build a mesh first.');
  const f32 = a => (a instanceof Float32Array ? a : Float32Array.from(a));

  /* ---------- geometry for the viewer ---------- */
  function geo(name) {
    const m = mesh,
      nn = m.nodes.length / 3,
      lo = [1e300, 1e300, 1e300],
      hi = [-1e300, -1e300, -1e300];
    for (let i = 0; i < m.nodes.length; i++) {
      const d = i % 3,
        v = m.nodes[i];
      if (v < lo[d]) lo[d] = v;
      if (v > hi[d]) hi[d] = v;
    }
    const zones = m.zones.map(z => {
      const tri = [],
        triFace = [],
        edge = [],
        seen = new Set();
      for (let f = z.start; f < z.start + z.count; f++) {
        const a = m.fOff[f],
          n = m.fOff[f + 1] - a;
        if (m.dim === 2) edge.push(m.fN[a], m.fN[a + 1]);
        else {
          for (let k = 1; k + 1 < n; k++) {
            tri.push(m.fN[a], m.fN[a + k], m.fN[a + k + 1]);
            triFace.push(f - m.nInt);
          }
          for (let k = 0; k < n; k++) {
            const p = m.fN[a + k],
              q = m.fN[a + ((k + 1) % n)],
              key = p < q ? p * nn + q : q * nn + p;
            if (!seen.has(key)) {
              seen.add(key);
              edge.push(p, q);
            }
          }
        }
      }
      return { name: z.name, type: z.type, start: z.start - m.nInt, count: z.count, tri: Uint32Array.from(tri), triFace: Uint32Array.from(triFace), edge: Uint32Array.from(edge) };
    });
    let domain = null;
    if (m.dim === 2) {
      const polys = MR.cellPolys(m),
        tri = [],
        triCell = [];
      polys.forEach((p, c) => {
        for (let k = 1; k + 1 < p.length; k++) {
          tri.push(p[0], p[k], p[k + 1]);
          triCell.push(c);
        }
      });
      domain = { tri: Uint32Array.from(tri), triCell: Uint32Array.from(triCell), edge: Uint32Array.from(m.fN) };
    }
    const quality = MR.quality(m),
      { orth, skew } = shape(m, MR.geometry(m)),
      least = (a, f) => a.reduce((x, y) => f(x, y), a[0]);
    Object.assign(quality, { orth: least(orth, Math.min), skew: least(skew, Math.max) });
    const cells = m.cellZones.map(z => ({ name: z.name, type: z.type, cells: 0 }));
    for (let c = 0; c < m.nc; c++) cells[m.cellZone[c]].cells++;
    return {
      dim: m.dim,
      nn,
      nc: m.nc,
      nb: m.nf - m.nInt,
      pos: Float32Array.from(m.nodes),
      bounds: { lo, hi },
      zones,
      domain,
      cellZones: cells,
      quality,
      axi: !!m.axi,
      periodic: (m.per || []).length,
      name: name || ''
    };
  }
  /* ---------- how well shaped the cells are, the way most mesh reports put it ----------
     orth: 1 is perfect, 0 the worst. skew: 0 is perfect, 1 the worst, from the corner angles of the cell (2D) or of its faces (3D) */
  function shape(m, g) {
    if (m.shapes) return m.shapes;
    const orth = new Float64Array(m.nc).fill(1),
      skew = new Float64Array(m.nc),
      X = m.nodes,
      corner = (P, c) => {
        const n = P.length,
          e = (180 * (n - 2)) / n;
        for (let i = 0; i < n; i++) {
          const o = 3 * P[i],
            a = 3 * P[(i + n - 1) % n],
            b = 3 * P[(i + 1) % n],
            u = [X[a] - X[o], X[a + 1] - X[o + 1], X[a + 2] - X[o + 2]],
            v = [X[b] - X[o], X[b + 1] - X[o + 1], X[b + 2] - X[o + 2]],
            t = (Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v) || 1)))) * 180) / Math.PI,
            s = Math.max((t - e) / (180 - e), (e - t) / e);
          for (const q of c) if (q >= 0 && s > skew[q]) skew[q] = s;
        }
      };
    for (let f = 0; f < m.nf; f++) {
      const c = m.owner[f],
        n = m.neigh[f],
        S = Math.hypot(g.Sx[f], g.Sy[f], g.Sz[f]) || 1e-300,
        T = g.shift && n >= 0 ? g.shift(f) : [0, 0, 0],
        at = (x, y, z) => Math.abs(x * g.Sx[f] + y * g.Sy[f] + z * g.Sz[f]) / (S * (Math.hypot(x, y, z) || 1e-300)),
        put = (q, v) => v < orth[q] && (orth[q] = v);
      put(c, at(g.fx[f] - g.cx[c], g.fy[f] - g.cy[c], g.fz[f] - g.cz[c]));
      if (n >= 0) {
        const v = at(g.cx[n] - T[0] - g.cx[c], g.cy[n] - T[1] - g.cy[c], g.cz[n] - T[2] - g.cz[c]);
        put(c, v);
        put(n, Math.min(v, at(g.fx[f] + T[0] - g.cx[n], g.fy[f] + T[1] - g.cy[n], g.fz[f] + T[2] - g.cz[n])));
      }
      if (m.dim === 3) corner(m.fN.subarray(m.fOff[f], m.fOff[f + 1]), [c, n]);
    }
    if (m.dim === 2) MR.cellPolys(m).forEach((P, c) => corner(P, [c]));
    Object.defineProperty(m, 'shapes', { value: { orth, skew }, configurable: true }); // not copied or saved with the mesh
    return m.shapes;
  }
  // lines of equal stream function are streamlines; the difference between two of them is the mass flow between them
  function streamFunction(S) {
    const m = S.m,
      X = m.nodes,
      N = X.length / 3,
      count = new Int32Array(N + 1);
    for (const n of m.fN) count[n + 1]++;
    for (let i = 0; i < N; i++) count[i + 1] += count[i];
    const list = new Int32Array(m.fN.length),
      fill = count.slice(),
      psi = new Float64Array(N).fill(NaN);
    for (let f = 0; f < m.nf; f++) for (let k = 0; k < 2; k++) list[fill[m.fN[2 * f + k]]++] = f;
    let low = m.fN[0];
    for (const n of m.fN) if (X[3 * n + 1] < X[3 * low + 1]) low = n;
    psi[low] = 0;
    const todo = [low];
    while (todo.length) {
      const a = todo.pop();
      for (let k = count[a]; k < count[a + 1]; k++) {
        const f = list[k],
          b = m.fN[2 * f] === a ? m.fN[2 * f + 1] : m.fN[2 * f];
        if (psi[b] === psi[b]) continue;
        const dx = X[3 * b] - X[3 * a],
          dy = X[3 * b + 1] - X[3 * a + 1];
        psi[b] = psi[a] + (S.md[f] * Math.sign(S.g.Sx[f] * dy - S.g.Sy[f] * dx)) / (m.axi ? 2 * Math.PI : 1);
        todo.push(b);
      }
    }
    const c = new Float64Array(m.nc),
      w = new Float64Array(m.nc),
      mid = f => (psi[m.fN[2 * f]] + psi[m.fN[2 * f + 1]]) / 2;
    for (let f = 0; f < m.nf; f++) for (const q of [m.owner[f], m.neigh[f]]) if (q >= 0) ((c[q] += mid(f)), w[q]++);
    return [q => c[q] / w[q], i => mid(i + m.nInt)];
  }
  MR.ext.push({
    id: 'extras',
    field(S, name, set) {
      const at = v => set(c => v[c], i => v[S.m.owner[i + S.m.nInt]]);
      if (name === 'dynamic-pressure')
        return set(
          c => 0.5 * S.rho[c] * (S.u[c] ** 2 + S.v[c] ** 2 + S.w[c] ** 2),
          i => 0.5 * S.rhob[i] * (S.ub[i] ** 2 + S.vb[i] ** 2 + S.wb[i] ** 2)
        );
      if (name === 'orthogonal-quality') return at(shape(S.m, MR.geometry(S.m)).orth);
      if (name === 'skewness') return at(shape(S.m, MR.geometry(S.m)).skew);
      if (name === 'stream-function' && S.m.dim === 2) return set(...streamFunction(S));
    }
  });

  const geoBuffers = g => {
    const t = [g.pos.buffer];
    for (const z of g.zones) t.push(z.tri.buffer, z.triFace.buffer, z.edge.buffer);
    if (g.domain) t.push(g.domain.tri.buffer, g.domain.triCell.buffer, g.domain.edge.buffer);
    return t;
  };
  /* The last result, kept when its mesh is replaced, so that the next run can start from it: a fine mesh settles much sooner from the answer of a
     coarse one. Single precision and cell centres only, 52 bytes a cell. */
  let past = null;
  const PAST = ['u', 'v', 'w', 'p', 'T', 'k', 'e', 'nt', 's', 'mut'];
  function keepPast() {
    if (!S || !(S.iter > 20)) return;
    const { nc } = S.m;
    let top = 0;
    for (let c = 0; c < nc; c++) top += Math.abs(S.u[c]) + Math.abs(S.v[c]) + Math.abs(S.w[c]) + Math.abs(S.p[c]);
    if (!(top < 1e9 * nc)) return; // a run that blew up is nothing to start from
    const f4 = a => Float32Array.from(a),
      f = {};
    for (const k of PAST) f[k] = f4(S[k]);
    past = { dim: S.m.dim, axi: !!S.m.axi, fam: S.turb ? S.fam : '', at: [f4(S.g.cx), f4(S.g.cy), f4(S.g.cz)], f };
  }
  const span = at =>
    at.map(X => {
      let lo = Infinity,
        hi = -Infinity;
      for (const x of X) ((lo = Math.min(lo, x)), (hi = Math.max(hi, x)));
      return [lo, hi];
    });
  /* Nearest of many points: a k-d tree in one array of numbers, the middle of every stretch being its dividing point. Returns (x, y, z, guess) => index */
  function nearest(at) {
    const n = at[0].length,
      id = new Int32Array(n),
      cut = new Uint8Array(n),
      todo = [0, n - 1];
    for (let i = 0; i < n; i++) id[i] = i;
    while (todo.length) {
      const hi = todo.pop(),
        lo = todo.pop();
      if (hi - lo < 8) continue;
      let d = 0,
        wide = -1;
      for (let k = 0; k < 3; k++) {
        let a = Infinity,
          b = -Infinity;
        for (let i = lo; i <= hi; i += 1 + ((hi - lo) >> 7)) {
          const x = at[k][id[i]];
          if (x < a) a = x;
          if (x > b) b = x;
        }
        if (b - a > wide) ((wide = b - a), (d = k));
      }
      const X = at[d],
        mid = (lo + hi) >> 1;
      for (let l = lo, r = hi; l < r; ) {
        const v = X[id[mid]];
        let i = l,
          j = r;
        while (i <= j) {
          while (X[id[i]] < v) i++;
          while (X[id[j]] > v) j--;
          if (i <= j) {
            const t = id[i];
            id[i++] = id[j];
            id[j--] = t;
          }
        }
        if (j < mid) l = i;
        if (mid < i) r = j;
      }
      cut[mid] = d;
      todo.push(lo, mid - 1, mid + 1, hi);
    }
    const st = new Float64Array(3 * 128);
    return (x, y, z, guess = 0) => {
      const p = [x, y, z],
        far = i => (at[0][i] - x) ** 2 + (at[1][i] - y) ** 2 + (at[2][i] - z) ** 2;
      let best = guess,
        b = far(guess),
        m = 0;
      st[0] = 0;
      st[1] = n - 1;
      st[2] = 0;
      m = 3;
      while (m) {
        const off = st[--m],
          hi = st[--m],
          lo = st[--m];
        if (off >= b || lo > hi) continue;
        if (hi - lo < 8) {
          for (let i = lo; i <= hi; i++) {
            const d = far(id[i]);
            if (d < b) ((b = d), (best = id[i]));
          }
          continue;
        }
        const mid = (lo + hi) >> 1,
          d = far(id[mid]),
          s = p[cut[mid]] - at[cut[mid]][id[mid]];
        if (d < b) ((b = d), (best = id[mid]));
        const other = s < 0 ? [mid + 1, hi] : [lo, mid - 1],
          near = s < 0 ? [lo, mid - 1] : [mid + 1, hi];
        st[m++] = other[0];
        st[m++] = other[1];
        st[m++] = s * s;
        st[m++] = near[0];
        st[m++] = near[1];
        st[m++] = 0;
      }
      return best;
    };
  }
  // why the last result cannot be used here, or '' once it is in place
  function startFromPast() {
    if (!past) return 'There is no earlier result to start from yet';
    const { g, m } = S;
    if (past.dim !== m.dim || past.axi !== !!m.axi) return 'The last result has another number of dimensions';
    const A = span(past.at),
      B = span([g.cx, g.cy, g.cz]),
      L = Math.max(...B.map(([a, b]) => b - a));
    if (A.some(([a, b], k) => Math.abs(a - B[k][0]) > 0.1 * L || Math.abs(b - B[k][1]) > 0.1 * L)) return 'The last result belongs to a space of another size';
    const find = nearest(past.at),
      from = new Int32Array(m.nc);
    for (let i = 0, c = 0; i < m.nc; i++) from[i] = c = find(g.cx[i], g.cy[i], g.cz[i], c);
    const turb = S.turb && past.fam === S.fam;
    for (const k of PAST) {
      if (!turb && /^(k|e|nt|mut)$/.test(k)) continue;
      if (k === 'T' && !S.s_.models.energy) continue;
      const a = S[k],
        b = past.f[k];
      for (let i = 0; i < m.nc; i++) a[i] = b[from[i]];
    }
    S.props(1, true);
    S.applyBC();
    S.flux(true);
    S.have = false;
    S.saveOld(true);
    return '';
  }

  // every path that changes the mesh ends here
  function changed(m, name) {
    keepPast();
    mesh = MR.prepareMesh ? MR.prepareMesh(m, setup) || m : m;
    S = null;
    geoDirty = true;
    if (run) run.stop = true;
    const g = geo(name);
    // what the reader of a mesh file skipped, guessed or turned into something else: told once
    if (m.notes && m.notes.length) g.notes = m.notes.map(String);
    delete m.notes;
    delete mesh.notes;
    if (g.quality.bad) g.warning = g.quality.bad + ' cells are inside out. Change the mesh settings before solving.';
    return [g, geoBuffers(g)];
  }

  // swap in a new mesh and carry the solution over: from a given state, or cell by cell from where each new cell sits in the old mesh
  function setMesh(m, o = {}) {
    const old = S,
      s = setup;
    const [g] = changed(m, o.name);
    if (s) {
      setup = s;
      applySetup(s);
      boxes();
      if (o.state) S.restore(o.state);
      else if (o.keep && old) transfer(old, S);
    }
    postMessage({ ev: 'mesh', geo: g, keep: !!(o.keep || o.state), iter: S ? S.iter : 0, time: S ? S.time : 0 });
    return g;
  }
  function transfer(A, B) {
    const n = B.m.nc,
      from = new Int32Array(n),
      names = ['u', 'v', 'w', 'p', 'T', 'k', 'e', 'nt', 's', 'mut'];
    let c = 0;
    for (let i = 0; i < n; i++) {
      let q = A.locate(B.g.cx[i], B.g.cy[i], B.g.cz[i], c);
      if (q < 0) q = A.find(B.g.cx[i], B.g.cy[i], B.g.cz[i]);
      if (q < 0) {
        let d = 1e300;
        for (let k = 0; k < A.m.nc; k++) {
          const e = (A.g.cx[k] - B.g.cx[i]) ** 2 + (A.g.cy[k] - B.g.cy[i]) ** 2 + (A.g.cz[k] - B.g.cz[i]) ** 2;
          if (e < d) ((d = e), (q = k));
        }
      }
      from[i] = c = q;
    }
    for (const k of names) {
      const G = A.grad('_t', A[k], A[k + 'b'] || new Float64Array(A.nb).map((_, i) => A[k][A.m.owner[i + A.m.nInt]]), 2);
      for (let i = 0; i < n; i++) {
        const q = from[i];
        B[k][i] = A[k][q] + G[3 * q] * (B.g.cx[i] - A.g.cx[q]) + G[3 * q + 1] * (B.g.cy[i] - A.g.cy[q]) + G[3 * q + 2] * (B.g.cz[i] - A.g.cz[q]);
      }
    }
    B.time = A.time;
    B.iter = A.iter;
    B.step = A.step;
    B.gasThen = A.gasThen;
    B.props(1, true);
    B.applyBC();
    B.flux(true);
    B.have = false;
    B.saveOld(true);
  }
  const boxes = () => {
    if (S && !S.box) {
      const q = MR.quality(mesh);
      S.box = { lo: q.lo, hi: q.hi };
    }
  };

  /* ---------- settings ---------- */
  const FAMILY = v => (MR.turb && MR.turb[v] ? MR.turb[v].family : v);
  function applySetup(s) {
    need(mesh, 'Build a mesh first.');
    const old = setup;
    setup = s;
    if (!S || geoDirty) {
      S = new MR.Solver(mesh, s);
      geoDirty = false;
      cache.clear();
      return { fresh: true, warning: S.warn || null };
    }
    const a = FAMILY(old.models.visc),
      b = FAMILY(s.models.visc),
      wasSteady = old.general.time !== 'transient';
    S.set(s);
    cache.clear();
    if (a !== b) seedTurbulence();
    if (s.general.time === 'transient' && wasSteady) {
      S.step = 0;
      S.saveOld(true);
    }
    // the one change worth a question: the solution was computed with another density law. Taking the change back clears it
    return { fresh: false, stale: S.iter > 0 && S.gasThen !== undefined && S.gasThen !== isGas() };
  }
  const isGas = () => setup.material.density === 'ideal-gas';
  let unpatch = null; // the variable that was patched last, as it was before
  function patched(key) {
    S.props(1, true);
    S.applyBC();
    if (/^[uvw]$/.test(key)) S.flux(true);
    S.have = false;
    S.saveOld(true);
  }
  // carry on from a solution with another density law: density, face fluxes and what buoyancy is measured from follow the new one
  function newGas() {
    S.props(1, true);
    S.applyBC();
    S.flux(true);
    S.have = false;
    const g = S.g.V;
    let m = 0;
    for (let c = 0; c < S.m.nc; c++) m += S.rho[c];
    S.rhoAuto = m / S.m.nc;
    S.rhoOp = +setup.general.rhoOp > 0 ? +setup.general.rhoOp : S.rhoAuto;
    // a closed vessel keeps the mass it holds now
    S.mass0 = 0;
    if (isGas() && S.m.zones.every(z => !z.count || /wall|symmetry|axis|inter|periodic/.test((setup.bc[z.name] || {}).type || 'wall'))) for (let c = 0; c < S.m.nc; c++) S.mass0 += S.rho[c] * g[c];
    S.saveOld(true);
  }
  // switching turbulence model keeps the flow and gives the new equations a sensible start
  function seedTurbulence() {
    const fam = S.fam || setup.models.visc;
    if (!S.turb || fam === 'les') {
      if (!S.turb) S.mut.fill(0);
      S.applyBC();
      return;
    }
    let U = 0,
      TI = 5,
      mr = 10;
    for (let c = 0; c < S.m.nc; c++) U = Math.max(U, Math.hypot(S.u[c], S.v[c], S.w[c]));
    for (const z of S.m.zones) {
      const b = setup.bc[z.name];
      if (b && b.TI !== undefined && /inlet|far/.test(b.type)) {
        TI = +b.TI || TI;
        mr = +b.mr || mr;
        break;
      }
    }
    const k = Math.max(1.5 * ((0.6 * U * TI) / 100) ** 2, 1e-10);
    for (let c = 0; c < S.m.nc; c++) {
      const nu = S.mu[c] / S.rho[c];
      S.k[c] = k;
      S.e[c] = fam === 'sst' ? k / (nu * mr) : (0.09 * k * k) / (nu * mr);
      S.nt[c] = nu * (mr + 4);
    }
    S.eddy(1);
    S.applyBC();
  }

  /* ---------- monitors ---------- */
  const cache = new Map(); // point monitors remember their cell
  function monitor(m) {
    const R = setup.ref,
      q = 0.5 * R.rho * R.U * R.U;
    if (m.kind === 'force' || m.kind === 'coef' || m.kind === 'moment') {
      const zones = (m.zones || []).filter(z => mesh.zones.some(q => q.name === z));
      if (!zones.length) return NaN;
      const F = S.forces(zones);
      if (m.kind === 'moment') return F['m' + (m.axis || 'z')] / (q * R.A * R.L || 1);
      const dir = m.dir && m.dir !== 'custom' ? { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], ...MR.forceWays(R, mesh.dim, m.angle) }[m.dir] : m.vec || [1, 0, 0],
        f = F.x * dir[0] + F.y * dir[1] + F.z * dir[2];
      return m.kind === 'coef' ? f / (q * R.A || 1) : f;
    }
    if (m.kind === 'surface') return over(m, m.field, m.how || 'area');
    if (m.kind === 'volume') return volume(m.field, m.how || 'mean', m.cells);
    if (m.kind === 'flow' || m.kind === 'vflow') return over(m, null, m.kind);
    if (m.kind === 'point') {
      const p = (m.point || [0, 0, 0]).map(Number),
        key = p.join();
      let c = cache.get(key);
      if (c === undefined) cache.set(key, (c = S.find(...p)));
      if (c < 0) return NaN;
      const F = S.field(m.field),
        G = S.grad('_l', F.c, F.b),
        g = S.g;
      return F.c[c] + G[3 * c] * (p[0] - g.cx[c]) + G[3 * c + 1] * (p[1] - g.cy[c]) + G[3 * c + 2] * (p[2] - g.cz[c]);
    }
    return NaN;
  }
  /* ---------- averages and sums over a boundary, a plane, an iso-surface, a line or a point ----------
     at: {zone} or {surf: {plane:{origin, normal}} | {iso:{field, value}} | {line:{a, b}} | {point:[x, y, z]}}
     how: area (average), mass (average by mass flow), min, max, integral, flow (kg/s, positive into the domain through a boundary), vflow (the same in m³/s), size (m²) */
  function over(at, name, how) {
    if (at.surf) return overCut(at.surf, name, how);
    const z = need(
      mesh.zones.find(q => q.name === at.zone),
      'There is no boundary called "' + at.zone + '".'
    );
    if (how === 'flow' || how === 'vflow' || how === 'size') {
      let s = 0;
      for (let f = z.start; f < z.start + z.count; f++) s += how === 'size' ? S.Sm[f] : how === 'flow' ? -S.md[f] : -S.md[f] / (S.rhob[f - S.m.nInt] || 1);
      return s;
    }
    return S.surf(at.zone, name, how);
  }
  const EDGE = ['ub', 'vb', 'wb', 'pb', 'Tb', 'sb', 'rhob']; // values on boundary faces, saved so that forces read the same after reopening
  const nodal = name => S.toNodes(S.field(name));
  function overCut(q, name, how) {
    const byMass = /^(mass|flow|vflow)$/.test(how),
      rho = how === 'vflow' ? null : 'density'; // a volume flow leaves the density out
    const len = v => Math.hypot(...v);
    let W = 0,
      sum = 0,
      lo = 1e300,
      hi = -1e300,
      flow = 0,
      size = 0;
    const add = (v, area, mass) => {
      const w = how === 'mass' ? Math.abs(mass) : area;
      sum += v * w;
      W += w;
      size += area;
      flow += mass;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    };
    if (q.point) {
      const r = S.probe(+q.point[0], +q.point[1], +q.point[2] || 0, [name || 'pressure']);
      return r ? r[name || 'pressure'] : NaN;
    }
    if (q.line) {
      const a = q.line.a.map(Number),
        b = q.line.b.map(Number),
        n = 400,
        get = f => new Map(S.line(a, b, n, f)),
        F = get(name || 'pressure'),
        d = b.map((v, i) => v - a[i]),
        L = len(d) || 1,
        [r, u, v] = byMass ? [rho, 'x-velocity', 'y-velocity'].map(f => (f ? get(f) : null)) : [];
      let last = null;
      for (const [s, val] of F) {
        const ds = last === null ? 0 : s - last;
        last = s;
        add(val, ds, u ? ((r ? r.get(s) : 1) * (u.get(s) * d[1] - v.get(s) * d[0]) * ds) / L : 0);
      }
    } else {
      need(S.m.dim === 3, 'Planes and iso-surfaces need a 3D mesh. In 2D, use a line.');
      let sd;
      if (q.plane) {
        const X = S.m.nodes,
          { origin: o, normal: nv } = q.plane,
          L = len(nv) || 1;
        sd = new Float64Array(X.length / 3);
        for (let i = 0; i < sd.length; i++) sd[i] = ((X[3 * i] - o[0]) * nv[0] + (X[3 * i + 1] - o[1]) * nv[1] + (X[3 * i + 2] - o[2]) * nv[2]) / L;
      } else sd = Float64Array.from(nodal(q.iso.field), v => v - q.iso.value);
      const F = S.cut(sd, nodal(name || 'pressure')),
        M = byMass ? [rho, 'x-velocity', 'y-velocity', 'z-velocity'].map(f => (f ? S.cut(sd, nodal(f)).val : null)) : null,
        P = F.pos;
      for (let t = 0, k = 0; t < P.length; t += 9, k += 3) {
        const e = [P[t + 3] - P[t], P[t + 4] - P[t + 1], P[t + 5] - P[t + 2]],
          g = [P[t + 6] - P[t], P[t + 7] - P[t + 1], P[t + 8] - P[t + 2]],
          c = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]],
          m3 = i => (M[i] ? M[i][k] + M[i][k + 1] + M[i][k + 2] : 3);
        // count every piece the same way round: along the plane's direction, or outward in value for an iso-surface
        const way = q.plane ? Math.sign(c[0] * q.plane.normal[0] + c[1] * q.plane.normal[1] + c[2] * q.plane.normal[2]) || 1 : 1;
        add((F.val[k] + F.val[k + 1] + F.val[k + 2]) / 3, len(c) / 2, M ? (way * (m3(0) / 3) * (m3(1) * c[0] + m3(2) * c[1] + m3(3) * c[2])) / 6 : 0);
      }
    }
    if (!(lo <= hi)) return NaN;
    return how === 'integral' ? sum : how === 'min' ? lo : how === 'max' ? hi : how === 'flow' || how === 'vflow' ? flow : how === 'size' ? size : sum / (W || 1);
  }
  // over all cells, or one cell zone. how: mean, mass (average by mass), min, max, integral, size (m³)
  function volume(name, how, zone) {
    const m = S.m,
      V = S.g.V,
      F = how === 'size' ? null : S.field(name).c,
      z = zone ? m.cellZones.findIndex(q => q.name === zone) : -1;
    if (zone) need(z >= 0, 'There is no cell zone called "' + zone + '".');
    let s = 0,
      W = 0,
      lo = 1e300,
      hi = -1e300;
    for (let c = 0; c < m.nc; c++) {
      if (z >= 0 && m.cellZone[c] !== z) continue;
      const w = how === 'mass' ? V[c] * S.rho[c] : V[c],
        v = F ? F[c] : 1;
      s += v * w;
      W += w;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return how === 'integral' || how === 'size' ? s : how === 'min' ? lo : how === 'max' ? hi : s / (W || 1);
  }

  function sample(res) {
    const mon = {};
    for (const m of setup.monitors || [])
      if (m.on !== false)
        try {
          mon[m.id] = monitor(m);
        } catch (e) {
          mon[m.id] = NaN;
        }
    return { iter: S.iter, step: S.step, time: S.time, res: { ...res }, mon };
  }

  /* ---------- running ---------- */
  async function go(o) {
    solver();
    if (run) throw Error('A run is already going.');
    const job = (run = { stop: false }),
      tr = setup.general.time === 'transient',
      buf = [];
    if (o.dt) S.s_.run.dt = setup.run.dt = +o.dt;
    if (S.gasThen !== undefined && S.gasThen !== isGas()) newGas();
    S.gasThen = isGas();
    S.wantMean = !!setup.run.mean;
    const total = Math.max(1, Math.round(tr ? o.steps || setup.run.steps : o.iters || setup.run.iter)),
      inner = Math.max(1, Math.round(o.inner || setup.run.inner));
    // steps that follow the flow: grow or shrink so that the Courant number stays near its target
    const free = tr && setup.run.advance === 'adaptive',
      target = +setup.run.cfl > 0 ? +setup.run.cfl : 2;
    let dt = free && S.step > 0 && S.dtNow > 0 ? S.dtNow : +setup.run.dt;
    // a steady run may also end when every report has stood still for a while
    const watch = !tr && setup.conv.reports ? { n: Math.max(10, Math.round(+setup.conv.window || 100)), tol: (+setup.conv.within || 0.1) / 100, seen: new Map() } : null,
      settled = mon => {
        let all = Object.keys(mon).length > 0;
        // a lift that settles at zero never stands still measured against itself, so drag and lift are measured against the larger of them too
        const pair = (setup.monitors || []).filter(m => m.kind === 'coef').map(m => m.id),
          most = Math.max(0, ...pair.map(k => Math.abs(mon[k]) || 0));
        for (const k in mon) {
          const L = watch.seen.get(k) || [];
          watch.seen.set(k, L);
          L.push(mon[k]);
          if (L.length > watch.n) L.shift();
          let lo = Infinity,
            hi = -Infinity;
          for (const v of L) ((lo = Math.min(lo, v)), (hi = Math.max(hi, v)));
          if (L.length < watch.n || !(hi - lo <= watch.tol * Math.max(Math.abs(hi), Math.abs(lo), pair.includes(k) ? most / 10 : 0))) all = false;
        }
        return all;
      };
    /* The light hold on wall layers (through() in solver.js) settles most runs several times faster, but some separated flows end up circling with it.
       When continuity has not fallen for 150 iterations, the run goes on with the usual hold. The answer is the same either way. */
    const trail = [];
    if (S.eased) S.s_.methods.pace = 'uniform';
    const ease = r => {
      trail.push(r.cont);
      if (S.eased) return void (S.s_.methods.pace = 'uniform'); // settings changed during the run start from a fresh copy
      const k = trail.length,
        low = (a, b) => {
          let q = Infinity;
          for (let i = a; i < b; i++) if (trail[i] < q) q = trail[i];
          return q;
        };
      if (k < 300 || k % 25 || !(r.cont > (+setup.conv.cont || 1e-4))) return;
      if (low(k - 150, k) > 0.6 * low(k - 300, k - 150)) {
        S.eased = true;
        S.s_.methods.pace = 'uniform';
        postMessage({ ev: 'log', text: 'Continuity has stopped falling, so the run goes on with steadier steps.' });
      }
    };
    let by = '',
      n = 0,
      last = now(),
      spent = 0,
      iters = 0,
      why = 'finished',
      error = null;
    const flush = () => {
      if (!buf.length) return;
      postMessage({ ev: 'progress', samples: buf.splice(0), n, total, transient: tr, ms: iters ? spent / iters : 0, courant: tr ? S.courant() : null });
      last = now();
    };
    try {
      while (n < total) {
        const t0 = now();
        do {
          const i0 = S.iter,
            t = now();
          if (free) S.s_.run.dt = dt;
          const r = tr ? S.advance(inner) : S.iterate();
          if (free) dt = Math.min(+setup.run.dtMax || Infinity, Math.max(+setup.run.dtMin || 0, dt * Math.min(1.2, Math.max(0.5, target / (S.courant() || 1e-30)))));
          iters += S.iter - i0;
          spent += now() - t;
          n++;
          buf.push(sample(r));
          if (!tr && S.converged(r)) {
            why = 'converged';
            break;
          }
          if (!tr) ease(r);
          if (watch && settled(buf[buf.length - 1].mon)) {
            why = 'converged';
            by = 'reports';
            break;
          }
        } while (n < total && !job.stop && now() - t0 < 30);
        if (now() - last > 90 || n >= total || why === 'converged') flush();
        if (why === 'converged') break;
        await pause();
        if (job.stop) {
          why = 'stopped';
          break;
        }
      }
    } catch (e) {
      why = 'error';
      error = plain(e);
    }
    flush();
    run = null;
    if (S && S.turb && S.mut && !error) {
      const top = 0.99 * (S.mutCap || (S.fam === 'sa' ? 1e6 : 1e5)),
        N = S.m.nc;
      let held = 0;
      for (let c = 0; c < N; c++) if (S.mut[c] > top * S.mu[c]) held++;
      if (held)
        postMessage({
          ev: 'log',
          text:
            'Turbulent viscosity limited to viscosity ratio of ' +
            (top / 0.99).toExponential(1) +
            ' in ' +
            held.toLocaleString('en-US') +
            (held === 1 ? ' cell' : ' cells') +
            (held > 0.01 * N ? ' (' + Math.round((100 * held) / N) + '%). Raise the limit under Solution Controls if those cells matter.' : '.'),
        });
    }
    if (S && S.held && S.held.n > 0) {
      // a gas can't be faster than its total temperature allows: the solver holds cells there and says where
      const { n: k, x, y, z } = S.held,
        at = (S.m.dim === 3 ? [x, y, z] : [x, y]).map(v => +v.toPrecision(4)).join(', ');
      postMessage({
        ev: 'log',
        kind: 'warn',
        text: `Speed or temperature is held at its limit in ${k.toLocaleString('en-US')} ${k === 1 ? 'cell' : 'cells'}, the worst near (${at}) m. No gas can go past it, so don't trust the flow there: look at the mesh around that point.`,
      });
    }
    postMessage({ ev: 'done', why, by, error, n, total, transient: tr, iter: S ? S.iter : 0, time: S ? S.time : 0, ms: iters ? spent / iters : 0 });
    return { why, error };
  }
  const plain = e => {
    const s = (e && e.message) || String(e);
    if (/Array buffer allocation|out of memory|Invalid typed array length/i.test(s)) return 'This mesh needs more memory than the browser allows. Use fewer cells.';
    if (/is not a function|undefined|null|not iterable|Cannot (read|set) prop/i.test(s) && !/[.]$/.test(s)) return 'Something went wrong inside the engine: ' + s + '.';
    return s;
  };

  /* ---------- fields ---------- */
  function field(name) {
    const F = solver().field(name);
    let lo = 1e300,
      hi = -1e300;
    // boundary-only quantities (y+, wall shear) are zero inside; rank them by the walls alone
    const wall = /^(y-plus|wall-shear-stress|skin-friction|wall-heat-flux)/.test(name),
      skip = c => S.solid && S.solid[c] && /velocity|pressure|vorticity|strain|mach|turbul|viscosity|dissipation/.test(name);
    if (!wall)
      for (let c = 0; c < F.c.length; c++) {
        const v = F.c[c];
        if (skip(c)) continue;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    for (let i = 0; i < F.b.length; i++) {
      const v = F.b[i];
      if (wall && S.kind[i] !== 0) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!(lo <= hi)) lo = hi = 0;
    return { F, lo, hi };
  }
  // stratified sample of cells: one per bin, so arrows are even whatever the mesh does
  function sampleCells(n, box, plane) {
    const g = S.g,
      m = S.m,
      nc = m.nc,
      lo = box ? box.lo : S.box.lo,
      hi = box ? box.hi : S.box.hi;
    let d = [0, 1],
      ok = null,
      proj = null;
    if (m.dim === 3 && plane) {
      const o = plane.origin,
        L = Math.hypot(...plane.normal) || 1,
        nv = plane.normal.map(v => v / L),
        ax = Math.abs(nv[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0],
        e1 = [nv[1] * ax[2] - nv[2] * ax[1], nv[2] * ax[0] - nv[0] * ax[2], nv[0] * ax[1] - nv[1] * ax[0]],
        l1 = Math.hypot(...e1),
        a = e1.map(v => v / l1),
        b = [nv[1] * a[2] - nv[2] * a[1], nv[2] * a[0] - nv[0] * a[2], nv[0] * a[1] - nv[1] * a[0]];
      ok = c => Math.abs((g.cx[c] - o[0]) * nv[0] + (g.cy[c] - o[1]) * nv[1] + (g.cz[c] - o[2]) * nv[2]) < 0.75 * Math.cbrt(g.V[c]);
      proj = c => {
        const x = g.cx[c] - o[0],
          y = g.cy[c] - o[1],
          z = g.cz[c] - o[2];
        return [x * a[0] + y * a[1] + z * a[2], x * b[0] + y * b[1] + z * b[2], 0];
      };
    } else if (m.dim === 3) d = [0, 1, 2];
    const P = proj || (c => [g.cx[c], g.cy[c], g.cz[c]]);
    let mn = lo.slice(),
      mx = hi.slice();
    if (proj) {
      mn = [1e300, 1e300, 0];
      mx = [-1e300, -1e300, 0];
      for (let c = 0; c < nc; c++)
        if (ok(c)) {
          const p = P(c);
          for (let k = 0; k < 2; k++) {
            mn[k] = Math.min(mn[k], p[k]);
            mx[k] = Math.max(mx[k], p[k]);
          }
        }
    }
    const ext = d.map(k => Math.max(mx[k] - mn[k], 1e-12)),
      vol = ext.reduce((a, b) => a * b, 1),
      h = Math.pow(vol / n, 1 / d.length),
      dims = ext.map(e => Math.max(1, Math.round(e / h))),
      best = new Map();
    for (let c = 0; c < nc; c++) {
      if (ok && !ok(c)) continue;
      const p = P(c);
      let key = 0,
        q = 0,
        out = false;
      d.forEach((k, i) => {
        const t = ((p[k] - mn[k]) / ext[i]) * dims[i],
          b = Math.min(dims[i] - 1, Math.floor(t));
        if (t < 0 || t > dims[i]) out = true;
        key = key * dims[i] + b;
        q += (t - b - 0.5) ** 2;
      });
      if (out) continue;
      const e = best.get(key);
      if (!e || q < e[1]) best.set(key, [c, q]);
    }
    return { cells: [...best.values()].map(e => e[0]), h };
  }
  // straight-line pieces of a constant-value line across a 2D mesh
  function isolines(name, value) {
    const F = S.field(name),
      N = S.toNodes(F),
      polys = S.polys || (S.polys = MR.cellPolys(S.m)),
      X = S.m.nodes,
      lines = [];
    for (const p of polys)
      for (let k = 1; k + 1 < p.length; k++) {
        const t = [p[0], p[k], p[k + 1]],
          q = [];
        for (let e = 0; e < 3; e++) {
          const a = t[e],
            b = t[(e + 1) % 3];
          if (N[a] >= value === N[b] >= value) continue;
          const s = (value - N[a]) / (N[b] - N[a]);
          q.push(X[3 * a] + s * (X[3 * b] - X[3 * a]), X[3 * a + 1] + s * (X[3 * b + 1] - X[3 * a + 1]), 0);
        }
        if (q.length === 6) lines.push({ p: Float32Array.from(q), v: Float32Array.of(value, value), t: Float32Array.of(0, 0) });
      }
    // chain the pieces so ribbons are smooth
    const key = (x, y) => Math.round(x * 1e7) + ',' + Math.round(y * 1e7),
      ends = new Map(),
      used = new Uint8Array(lines.length),
      out = [];
    lines.forEach((l, i) => {
      for (const e of [0, 3]) {
        const k = key(l.p[e], l.p[e + 1]);
        (ends.get(k) || ends.set(k, []).get(k)).push(i);
      }
    });
    lines.forEach((l, i) => {
      if (used[i]) return;
      used[i] = 1;
      let chain = [
        [l.p[0], l.p[1]],
        [l.p[3], l.p[4]]
      ];
      for (let side = 0; side < 2; side++) {
        for (;;) {
          const e = chain[chain.length - 1],
            nx = (ends.get(key(e[0], e[1])) || []).find(j => !used[j]);
          if (nx === undefined) break;
          used[nx] = 1;
          const q = lines[nx].p,
            same = key(q[0], q[1]) === key(e[0], e[1]);
          chain.push(same ? [q[3], q[4]] : [q[0], q[1]]);
        }
        chain.reverse();
      }
      const P = new Float32Array(3 * chain.length);
      chain.forEach((c, j) => ((P[3 * j] = c[0]), (P[3 * j + 1] = c[1])));
      out.push({ p: P, v: new Float32Array(chain.length).fill(value), t: new Float32Array(chain.length) });
    });
    return out;
  }
  // faces of a boundary in walking order (2D), so a plot traces the outline instead of jumping
  function walk(z) {
    const m = S.m,
      list = [];
    for (let f = z.start; f < z.start + z.count; f++) list.push(f);
    if (m.dim !== 2) return list;
    const at = new Map();
    for (const f of list) for (const n of [m.fN[2 * f], m.fN[2 * f + 1]]) (at.get(n) || at.set(n, []).get(n)).push(f);
    const used = new Set(),
      out = [];
    const starts = list.filter(f => [m.fN[2 * f], m.fN[2 * f + 1]].some(n => at.get(n).length === 1)).concat(list);
    for (const s of starts) {
      if (used.has(s)) continue;
      let f = s,
        n = at.get(m.fN[2 * s]).length === 1 ? m.fN[2 * s] : at.get(m.fN[2 * s + 1]).length === 1 ? m.fN[2 * s + 1] : m.fN[2 * s];
      while (f !== undefined && !used.has(f)) {
        used.add(f);
        out.push(f);
        n = m.fN[2 * f] === n ? m.fN[2 * f + 1] : m.fN[2 * f];
        f = at.get(n).find(q => !used.has(q));
      }
    }
    return out;
  }
  const linesOut = r => [r, r.lines.flatMap(l => [l.p.buffer, l.v.buffer, l.t.buffer])];

  /* ---------- commands ---------- */
  const cmds = {
    ping: () => 'ready',
    'mesh.build'({ template, params, extra }) {
      const t = MR.templates.find(t => t.id === template);
      need(t, 'There is no shape called "' + template + '".');
      if (t.stl) {
        if (extra instanceof ArrayBuffer) lastSTL = MR.readSTL(extra);
        extra = need(lastSTL, 'Choose an STL file first.');
      }
      const r = changed(MR.build(template, params || {}, extra), t.name);
      recipe = { template, params: params || {}, extra: t.stl ? null : extra };
      return r;
    },
    async 'mesh.import'({ kind, name, data, params }) {
      // an add-on can take over a file type: MR.importers.<extension> = (data, params, name) => mesh
      recipe = { import: name || kind };
      if (MR.importers && MR.importers[kind]) return changed(await MR.importers[kind](data, params || {}, name), name);
      if (kind === 'msh') return changed(MR.readMSH(typeof data === 'string' ? data : new TextDecoder('latin1').decode(data)), name);
      if (kind === 'stl') {
        lastSTL = MR.readSTL(data);
        return changed(MR.build('stl', params || {}, lastSTL), name);
      }
      throw Error('Rillwork cannot read .' + kind + ' files yet.');
    },
    'mesh.export': () => cmds.export({ id: 'msh' }),
    // writers live in MR.exporters: {label, ext, kind, make(ctx, options)}
    async export({ id, options }) {
      const x = need(MR.exporters && MR.exporters[id], 'There is no export called "' + id + '".');
      need(mesh, 'Build a mesh first.');
      if (x.kind === 'results') solver();
      const r = await x.make(ctx(), options || {});
      return r instanceof ArrayBuffer ? [r, [r]] : ArrayBuffer.isView(r) ? [r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength), []] : r;
    },
    'mesh.mark'({ name, expr, type }) {
      need(mesh, 'Build a mesh first.');
      const n = MR.markZone(mesh, name, MR.expr(expr), type || 'fluid');
      const r = changed(mesh);
      r[0].marked = n;
      return r;
    },
    // make a cell zone fluid or solid; an add-on that knows solids sorts out the faces in MR.prepareMesh
    'mesh.zonetype'({ name, type }) {
      const z = need(
        need(mesh, 'Build a mesh first.').cellZones.find(q => q.name === name),
        'There is no cell zone called "' + name + '".'
      );
      z.type = type;
      return changed(mesh);
    },
    // planar or axisymmetric: the same 2D mesh, taken as a slice or as half a section through something round
    'mesh.space'({ axi }) {
      const m = need(mesh, 'Build a mesh first.'),
        X = m.nodes;
      need(m.dim === 2, 'Only a 2D mesh can be axisymmetric.');
      let lo = 1e300,
        hi = -1e300;
      for (let i = 1; i < X.length; i += 3) ((lo = Math.min(lo, X[i])), (hi = Math.max(hi, X[i])));
      const tol = 1e-6 * (hi - lo),
        flat = [];
      if (axi) {
        need(lo > -tol, `The axis lies along y = 0, with the whole mesh above it. This mesh reaches down to y = ${+lo.toPrecision(3)} m.`);
        for (let i = 1; i < X.length; i += 3) if (Math.abs(X[i]) < tol) X[i] = 0;
        for (const z of m.zones) {
          let on = z.count > 0;
          for (let f = z.start; on && f < z.start + z.count; f++) for (let q = m.fOff[f]; q < m.fOff[f + 1]; q++) if (X[3 * m.fN[q] + 1] !== 0) on = false;
          if (on) flat.push(z.name);
        }
      }
      m.axi = !!axi;
      const r = changed(m);
      r[0].flat = flat; // boundaries that lie on the axis
      return r;
    },
    'mesh.periodic'({ a, b }) {
      return changed(MR.pairPeriodic(need(mesh, 'Build a mesh first.'), a, b));
    },
    'mesh.scale'({ k }) {
      need(mesh, 'Build a mesh first.');
      need(+k > 0, 'The scale must be a positive number.');
      for (let i = 0; i < mesh.nodes.length; i++) mesh.nodes[i] *= +k;
      for (const p of mesh.per || []) p.T = p.T.map(v => v * k);
      return changed(mesh);
    },
    // raw mesh in and out, for case files that hold an imported mesh
    'mesh.dump'() {
      const m = need(mesh, 'Build a mesh first.');
      return { dim: m.dim, axi: !!m.axi, nInt: m.nInt, nf: m.nf, nc: m.nc, zones: m.zones, cellZones: m.cellZones, per: m.per || null, pairs: m.pairs || null, inner: (m.interiorZones || []).map(z => ({ ...z, faces: Array.from(z.faces) })), nodes: m.nodes.slice(), fOff: m.fOff.slice(), fN: m.fN.slice(), owner: m.owner.slice(), neigh: m.neigh.slice(), cellZone: m.cellZone.slice() };
    },
    'mesh.load'({ mesh: m, name }) {
      const { inner, pairs, ...rest } = m;
      return changed({ ...rest, per: m.per || undefined, ...(pairs ? { pairs } : {}), ...(inner && inner.length ? { interiorZones: inner } : {}) }, name);
    },
    setup({ setup: s }) {
      const r = applySetup(s);
      boxes();
      return r;
    },
    init({ options }) {
      const o = { mode: 'hybrid', ...(options || {}) };
      if (run) throw Error('Stop the run before starting over.');
      if (o.mode === 'previous') {
        solver().initialize({ ...o, mode: past ? 'inlet' : 'hybrid' });
        const why = startFromPast();
        if (why && past) S.initialize({ mode: 'hybrid' });
        S.gasThen = isGas();
        unpatch = null;
        cache.clear();
        return { iter: S.iter, time: S.time, note: why && why + ', so this run starts from a hybrid initialization.' };
      }
      const saved = o.mode === 'saved' && MR.starts && MR.starts[o.start];
      solver().initialize(saved || o.mode !== 'saved' ? { ...o, mode: saved ? 'hybrid' : o.mode } : { mode: 'hybrid' });
      if (saved) MR.startFrom(S, o.start);
      S.gasThen = isGas();
      unpatch = null;
      cache.clear();
      return { iter: S.iter, time: S.time };
    },
    // answered at once; the 'done' event says how it ended
    run(o) {
      go(o).catch(e => postMessage({ ev: 'done', why: 'error', error: plain(e), n: 0, total: 0 }));
      return true;
    },
    stop() {
      if (run) run.stop = true;
      return !!run;
    },
    // change one variable in part of the flow and keep everything else as it is. value: number or formula; cells: zone name; where: condition
    patch({ field: k, value, cells, where }) {
      if (run) throw Error('Stop the run before patching.');
      solver();
      const key = need({ pressure: 'p', 'x-velocity': 'u', 'y-velocity': 'v', 'z-velocity': 'w', temperature: 'T', tracer: 's', k: 'k', e: 'e', nt: 'nt' }[k], 'There is no variable "' + k + '" to patch.'),
        m = S.m,
        g = S.g,
        E = MR.expr(value),
        W = where ? MR.expr(where) : null,
        z = cells ? m.cellZones.findIndex(q => q.name === cells) : -1;
      if (cells) need(z >= 0, 'There is no cell zone called "' + cells + '".');
      let n = 0;
      unpatch = { S, key, was: S[key].slice(), iter: S.iter };
      for (let c = 0; c < m.nc; c++) {
        if (z >= 0 && m.cellZone[c] !== z) continue;
        const at = { x: g.cx[c], y: g.cy[c], z: g.cz[c], t: S.time, u: S.u[c], v: S.v[c], w: S.w[c], p: S.p[c], T: S.T[c] };
        if (W && !W(at)) continue;
        S[key][c] = E(at);
        n++;
      }
      patched(key);
      return { cells: n };
    },
    // take the last patch back, as long as nothing was calculated since
    unpatch() {
      const p = unpatch;
      unpatch = null;
      if (!p || p.S !== S || p.iter !== S.iter || run) return false;
      S[p.key].set(p.was);
      patched(p.key);
      return true;
    },
    // everything needed to carry on exactly, including the earlier time levels and the running averages
    state() {
      const o = solver().state(),
        copy = q => Object.fromEntries(Object.entries(q).map(([k, v]) => [k, ArrayBuffer.isView(v) ? v.slice() : v]));
      if (S.step > 0 && S.old && setup.general.time === 'transient') o.old = copy(S.old);
      if (S.mean) o.mean = copy(S.mean);
      o.gas = S.gasThen;
      o.edge = copy(Object.fromEntries(EDGE.filter(k => S[k]).map(k => [k, S[k]])));
      return o;
    },
    restore({ state }) {
      solver().restore(state);
      const same = q => q && Object.keys(q).every(k => !ArrayBuffer.isView(q[k]) || (S[k] && S[k].length === q[k].length));
      if (same(state.old)) {
        for (const k in state.old) if (S.old[k]) S.old[k].set(state.old[k]);
      }
      if (state.mean && same(state.mean)) S.mean = Object.fromEntries(Object.entries(state.mean).map(([k, v]) => [k, ArrayBuffer.isView(v) ? Float64Array.from(v) : v]));
      if (same(state.edge)) for (const k in state.edge) S[k].set(state.edge[k]);
      S.gasThen = state.gas === undefined ? isGas() : state.gas;
      unpatch = null;
      cache.clear();
      return { iter: S.iter, time: S.time };
    },
    // what a boundary's own conditions amount to: averages of the values now set on its faces
    'bc.values'({ zone }) {
      solver();
      const b = setup.bc[zone] || {},
        o = {};
      if (S.inited) S.applyBC();
      for (const [k, f] of [['u', 'x-velocity'], ['v', 'y-velocity'], ['w', 'z-velocity'], ['p', 'pressure'], ['T', 'temperature'], ['s', 'tracer'], ['U', 'velocity-magnitude'], ['rho', 'density'], ['mu', 'viscosity']])
        try {
          o[k] = S.surf(zone, f, 'area');
        } catch (e) {
          /* not solved for in this case */
        }
      if (/velocity-inlet|mass-flow/.test(b.type)) o.p = 0; // such a boundary does not set the pressure
      for (const k of ['TI', 'mr']) if (isFinite(+b[k])) o[k] = +b[k];
      return o;
    },
    field({ name }) {
      const { F, lo, hi } = field(name),
        node = f32(S.toNodes(F)),
        cell = f32(F.c),
        bnd = f32(F.b);
      return [{ name, node, cell, bnd, min: lo, max: hi, time: S.time, step: S.step, iter: S.iter }, [node.buffer, cell.buffer, bnd.buffer]];
    },
    vectors({ n, field: name, plane, box }) {
      const { cells, h } = sampleCells(Math.max(10, Math.min(20000, n || 600)), box, plane),
        F = solver().field(name || 'velocity-magnitude').c,
        k = cells.length,
        pos = new Float32Array(3 * k),
        vec = new Float32Array(3 * k),
        val = new Float32Array(k);
      cells.forEach((c, i) => {
        pos.set([S.g.cx[c], S.g.cy[c], S.g.cz[c]], 3 * i);
        vec.set([S.u[c], S.v[c], S.w[c]], 3 * i);
        val[i] = F[c];
      });
      return [{ pos, vec, val, spacing: h }, [pos.buffer, vec.buffer, val.buffer]];
    },
    cut({ origin, normal, field: name }) {
      const F = solver().toNodes(S.field(name)),
        X = S.m.nodes,
        L = Math.hypot(...normal) || 1,
        sd = new Float64Array(X.length / 3);
      need(S.m.dim === 3, 'Planes need a 3D mesh. In 2D the whole flow is already in view.');
      for (let i = 0; i < sd.length; i++) sd[i] = ((X[3 * i] - origin[0]) * normal[0] + (X[3 * i + 1] - origin[1]) * normal[1] + (X[3 * i + 2] - origin[2]) * normal[2]) / L;
      const r = S.cut(sd, F);
      return [r, [r.pos.buffer, r.val.buffer]];
    },
    iso({ field: name, value, color }) {
      if (solver().m.dim === 2) return linesOut({ lines: isolines(name, +value), fates: {} });
      const N = S.toNodes(S.field(name)),
        C = S.toNodes(S.field(color || name)),
        r = S.cut(
          N.map(v => v - value),
          C
        );
      return [r, [r.pos.buffer, r.val.buffer]];
    },
    lines({ seeds, zone, line, point, n = 30, field: name, both, particle, max }) {
      solver();
      const m = S.m,
        g = S.g;
      let P = seeds || [];
      if (zone) {
        const z = need(
            m.zones.find(q => q.name === zone),
            'There is no boundary called "' + zone + '".'
          ),
          F = walk(z),
          k = Math.min(n, F.length);
        for (let i = 0; i < k; i++) {
          const f = F[Math.min(F.length - 1, Math.floor(((i + 0.5) * F.length) / k))],
            c = m.owner[f],
            t = 0.02;
          P.push([g.fx[f] + t * (g.cx[c] - g.fx[f]), g.fy[f] + t * (g.cy[c] - g.fy[f]), g.fz[f] + t * (g.cz[c] - g.fz[f])]);
        }
      } else if (line) for (let i = 0; i < n; i++) P.push([0, 1, 2].map(d => +line.a[d] + ((i + 0.5) / n) * (line.b[d] - line.a[d])));
      else if (point) {
        // a small rake around the point, across the local flow
        const c = S.find(...point),
          h = c >= 0 ? 1.5 * Math.pow(S.pV[c], 1 / m.dim) : 0,
          k = Math.min(n, 9);
        for (let i = 0; i < k; i++) {
          const s = (i - (k - 1) / 2) * h,
            U = c >= 0 ? [S.u[c], S.v[c]] : [1, 0],
            L = Math.hypot(...U) || 1;
          P.push([point[0] - (s * U[1]) / L, point[1] + (s * U[0]) / L, point[2]]);
        }
      }
      if (!P.length) throw Error('There is nowhere to start the lines from.');
      const r = S.trace(P, { field: name, both: !!both, max: max || 4000, particle: particle && particle.d > 0 ? { d: +particle.d, rho: +particle.rho, v: particle.v } : null });
      return linesOut(r);
    },
    'plot.line'({ a, b, n = 200, field: name }) {
      return solver()
        .line(a.map(Number), b.map(Number), Math.max(2, Math.min(5000, n)), name)
        .map(p => [p[0], p[1]]);
    },
    'plot.zone'({ zone, field: name, axis = 'x' }) {
      const z = need(
          solver().m.zones.find(q => q.name === zone),
          'There is no boundary called "' + zone + '".'
        ),
        F = S.field(name),
        g = S.g;
      let s = 0,
        px,
        py,
        pz;
      const pts = walk(z).map(f => {
        const x = g.fx[f],
          y = g.fy[f],
          w = g.fz[f];
        if (px !== undefined) s += Math.hypot(x - px, y - py, w - pz);
        [px, py, pz] = [x, y, w];
        return [axis === 'arc' ? s : axis === 'y' ? y : axis === 'z' ? w : x, F.b[f - S.m.nInt]];
      });
      return pts;
    },
    'report.forces'({ zones }) {
      return solver().forces(zones);
    },
    'report.flux': () => solver().fluxes(),
    'report.surface': ({ zone, surf, field: name, how }) => (solver(), over({ zone, surf }, name, how || 'area')),
    'report.volume': ({ field: name, how, cells }) => (solver(), volume(name, how || 'mean', cells)),
    probe({ x, y, z, fields }) {
      const r = solver().probe(+x, +y, +z || 0, fields);
      // reading between cells can step a little below zero where a result cannot
      for (const k in r || {}) if (r[k] < 0 && /magnitude|kinetic-energy|dissipation|viscosity|wall-distance|y-plus|density|dynamic-pressure/.test(k)) r[k] = 0;
      return r;
    },
    quality: () => MR.quality(need(mesh, 'Build a mesh first.')),
    courant: () => solver().courant(),
    info: () => (S ? { iter: S.iter, step: S.step, time: S.time, running: !!run } : null)
  };
  // what an add-on command sees
  const ctx = () => ({ S, mesh, setup, recipe, setMesh, emit: (e, t) => postMessage(e, t || []), busy: () => !!run });

  globalThis.onmessage = async e => {
    const { id, cmd, args: apart, ...flat } = e.data,
      args = apart || flat;
    try {
      const own = Object.prototype.hasOwnProperty.call(cmds, cmd) && cmds[cmd],
        add = !own && MR.commands && MR.commands[cmd];
      if (!own && !add) throw Error('Unknown request "' + cmd + '".');
      let r = own ? await own(args) : await add(ctx(), args),
        t = [];
      if (Array.isArray(r) && r.length === 2 && Array.isArray(r[1]) && r[1].every(b => b instanceof ArrayBuffer) && !Array.isArray(r[0])) [r, t] = r;
      postMessage({ id, ok: true, result: r }, [...new Set(t)]);
    } catch (err) {
      postMessage({ id, ok: false, error: plain(err) });
    }
  };
  postMessage({ ev: 'ready' });
})();
