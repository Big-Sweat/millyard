/* Rillwork moving mesh: bodies that move while the mesh around them follows, in transient runs.

   Method. Arbitrary Lagrangian-Eulerian finite volumes. Every step the nodes move from their old to their new places in straight
   lines; each face sweeps a volume that is computed exactly, and the flux that crosses a face is measured relative to the face.
   Cell volumes, swept volumes and the time scheme then agree to rounding (the space conservation law), so a uniform flow stays
   uniform however the mesh moves.

   Settings
     setup.motion = {on, mode:'morph'|'whole', rigid, sub}
     setup.bc.<wall>.move = {kind:'none'|'path'|'free'|'shape'|'with'|'slide', ...}   (see DEFAULT_MOVE)
   Solver hook-up: solver.js asks S.ale (an instance of Moving) for mesh fluxes, old cell masses and wall velocities. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const WALL = 0,
    SYM = 3,
    RAD = Math.PI / 180;
  const F64 = n => new Float64Array(n);

  const DEFAULT_MOVE = {
    kind: 'none',
    follow: 'auto', // how the mesh around it gives way: 'layers' keeps the wall layers intact, 'even' squeezes all cells alike
    x: '0', // displacement in metres against time, for 'path' (and for the held directions of 'free')
    y: '0',
    z: '0',
    angle: '0', // degrees, counter-clockwise about the axis
    px: 0, // the point it turns about
    py: 0,
    pz: 0,
    axis: 'z',
    with: '', // name of the wall it moves together with
    dx: '0', // 'shape': displacement of each surface point as a function of x, y, z, t
    dy: '0',
    dz: '0',
    freeX: false, // 'free': which directions answer to the fluid
    freeY: true,
    freeR: false,
    mass: 1, // kg (per metre of depth in 2D)
    inertia: 1, // kg m2 about the pivot
    kx: 0, // springs N/m, dampers N s/m, torsion N m/rad
    ky: 0,
    kr: 0,
    cx: 0,
    cy: 0,
    cr: 0,
    fx: 0, // steady outside load, such as weight
    fy: 0,
    mr: 0,
    x0: 0, // starting offset (m, degrees) and speed (m/s, rad/s)
    y0: 0,
    a0: 0,
    vx0: 0,
    vy0: 0,
    w0: 0,
    release: 0, // held still until this time
  };
  const DEFAULT_MOTION = { on: false, mode: 'morph', rigid: 0.9, sub: 5 };
  MR.motionDefaults = { move: DEFAULT_MOVE, motion: DEFAULT_MOTION };

  /* ---------- small helpers ---------- */
  // nearest-point search over a cloud of points: a k-d tree on typed arrays
  class Near {
    constructor(pts) {
      this.p = pts;
      const n = pts.length / 3;
      this.id = Int32Array.from({ length: n }, (_, i) => i);
      this.ax = new Uint8Array(n);
      if (n) this.split(0, n);
    }
    split(a, b) {
      if (b - a < 2) return;
      const { p, id } = this,
        lo = [1e300, 1e300, 1e300],
        hi = [-1e300, -1e300, -1e300];
      for (let i = a; i < b; i++)
        for (let d = 0; d < 3; d++) {
          const v = p[3 * id[i] + d];
          if (v < lo[d]) lo[d] = v;
          if (v > hi[d]) hi[d] = v;
        }
      let d = 0;
      if (hi[1] - lo[1] > hi[d] - lo[d]) d = 1;
      if (hi[2] - lo[2] > hi[d] - lo[d]) d = 2;
      const m = (a + b) >> 1,
        part = id.slice(a, b).sort((i, j) => p[3 * i + d] - p[3 * j + d]);
      id.set(part, a);
      this.ax[m] = d;
      this.split(a, m);
      this.split(m + 1, b);
    }
    // index of the nearest point; its squared distance is left in this.d2
    find(x, y, z) {
      const { p, id, ax } = this,
        q = [x, y, z];
      let best = 1e300,
        at = -1;
      const go = (a, b) => {
        if (a >= b) return;
        const m = (a + b) >> 1,
          i = id[m],
          d2 = (p[3 * i] - x) ** 2 + (p[3 * i + 1] - y) ** 2 + (p[3 * i + 2] - z) ** 2;
        if (d2 < best) {
          best = d2;
          at = i;
        }
        if (b - a < 2) return;
        const s = q[ax[m]] - p[3 * i + ax[m]];
        if (s < 0) {
          go(a, m);
          if (s * s < best) go(m + 1, b);
        } else {
          go(m + 1, b);
          if (s * s < best) go(a, m);
        }
      };
      go(0, id.length);
      this.d2 = best;
      return at;
    }
  }
  // distance from each node to a set of boundary faces, and the nearest point on them
  function surfaceDistance(m, X, faces, want) {
    const nn = X.length / 3,
      dist = F64(nn).fill(1e300),
      at = want ? F64(3 * nn) : null;
    if (!faces.length) return { dist, at };
    if (m.dim === 2) {
      const ns = faces.length,
        ax = F64(ns),
        ay = F64(ns),
        ex = F64(ns),
        ey = F64(ns),
        l2 = F64(ns);
      faces.forEach((f, k) => {
        const a = 3 * m.fN[m.fOff[f]],
          b = 3 * m.fN[m.fOff[f] + 1];
        ax[k] = X[a];
        ay[k] = X[a + 1];
        ex[k] = X[b] - X[a];
        ey[k] = X[b + 1] - X[a + 1];
        l2[k] = ex[k] ** 2 + ey[k] ** 2 || 1e-300;
      });
      for (let n = 0; n < nn; n++) {
        const x = X[3 * n],
          y = X[3 * n + 1];
        let best = 1e300,
          bx = 0,
          by = 0;
        for (let k = 0; k < ns; k++) {
          let t = ((x - ax[k]) * ex[k] + (y - ay[k]) * ey[k]) / l2[k];
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = ax[k] + t * ex[k],
            qy = ay[k] + t * ey[k],
            d = (x - qx) ** 2 + (y - qy) ** 2;
          if (d < best) {
            best = d;
            bx = qx;
            by = qy;
          }
        }
        dist[n] = Math.sqrt(best);
        if (at) {
          at[3 * n] = bx;
          at[3 * n + 1] = by;
        }
      }
    } else {
      const ids = new Set();
      for (const f of faces) for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++) ids.add(m.fN[k]);
      const list = [...ids],
        P = F64(3 * list.length);
      list.forEach((n, i) => P.set(X.subarray(3 * n, 3 * n + 3), 3 * i));
      const T = new Near(P);
      for (let n = 0; n < nn; n++) {
        const i = T.find(X[3 * n], X[3 * n + 1], X[3 * n + 2]);
        dist[n] = Math.sqrt(T.d2);
        if (at) for (let d = 0; d < 3; d++) at[3 * n + d] = P[3 * i + d];
      }
    }
    return { dist, at };
  }
  // turn (x, y, z) by angle a about a coordinate axis through p
  function turn(ax, a, x, y, z, p) {
    const c = Math.cos(a),
      s = Math.sin(a),
      X = x - p[0],
      Y = y - p[1],
      Z = z - p[2];
    if (ax === 'x') return [x, p[1] + c * Y - s * Z, p[2] + s * Y + c * Z];
    if (ax === 'y') return [p[0] + c * X + s * Z, y, p[2] - s * X + c * Z];
    return [p[0] + c * X - s * Y, p[1] + s * X + c * Y, z];
  }

  /* ---------- the moving mesh ---------- */
  class Moving {
    constructor(S) {
      const m = S.m,
        nInt = m.nInt;
      if (m.per && m.per.length) throw Error('A mesh with paired periodic boundaries cannot move yet. Undo the pairing, or keep the mesh still.');
      this.S = S;
      this.X0 = m.nodes0 || (m.nodes0 = m.nodes.slice()); // the mesh as it was built
      this.mf = F64(m.nf); // mesh volume flux through each face, m3/s, outward from its owner
      this.dv = F64(m.nf); // volume swept by each face in this step ...
      this.dv1 = F64(m.nf); // ... and in the one before
      this.m1 = F64(m.nc); // cell mass one and two steps back
      this.m2 = F64(m.nc);
      this.V1 = F64(m.nc);
      this.V2 = F64(m.nc);
      this.rc1 = F64(nInt); // Rhie-Chow part of the old face velocities, per unit area
      this.rc2 = F64(nInt);
      this.wm = F64(3 * S.nb); // velocity of the wall material
      this.X1 = m.nodes.slice(); // node positions one and two steps back
      this.X2 = m.nodes.slice();
      this.orient();
      this.hist = [];
      this.k = 0;
      this.plan();
    }
    // +1 where the node order of a face already points out of its owner
    orient() {
      const { m, g } = this.S,
        X = m.nodes,
        o = (this.ori = new Int8Array(m.nf));
      for (let f = 0; f < m.nf; f++) {
        const N = this.areaVec(X, f);
        o[f] = N[0] * g.Sx[f] + N[1] * g.Sy[f] + N[2] * g.Sz[f] >= 0 ? 1 : -1;
        // faces on the axis of an axisymmetric mesh have no area: their sign does not matter
      }
    }
    areaVec(X, f) {
      const m = this.S.m,
        a = m.fOff[f],
        n = m.fOff[f + 1] - a;
      if (m.dim === 2) {
        const p = 3 * m.fN[a],
          q = 3 * m.fN[a + 1];
        return [X[q + 1] - X[p + 1], X[p] - X[q], 0];
      }
      const N = [0, 0, 0];
      for (let k = 1; k + 1 < n; k++) {
        const p = 3 * m.fN[a],
          q = 3 * m.fN[a + k],
          r = 3 * m.fN[a + k + 1],
          ux = X[q] - X[p],
          uy = X[q + 1] - X[p + 1],
          uz = X[q + 2] - X[p + 2],
          vx = X[r] - X[p],
          vy = X[r + 1] - X[p + 1],
          vz = X[r + 2] - X[p + 2];
        N[0] += (uy * vz - uz * vy) / 2;
        N[1] += (uz * vx - ux * vz) / 2;
        N[2] += (ux * vy - uy * vx) / 2;
      }
      return N;
    }
    /* Work out who moves: which walls belong to which body, which boundaries stay put, which ones the mesh may slide along,
       and how strongly every node follows each body. */
    plan() {
      const S = this.S,
        m = S.m,
        X = this.X0,
        nn = X.length / 3,
        cfg = { ...DEFAULT_MOTION, ...(S.s_.motion || {}) };
      this.cfg = cfg;
      this.whole = cfg.mode === 'whole';
      const moves = m.zones.map((z, i) => ({ ...DEFAULT_MOVE, ...((S.zb[i].type === 'wall' && S.zb[i].move) || {}) }));
      const owner = m.zones.map(() => -1),
        bodies = (this.bodies = []);
      m.zones.forEach((z, i) => {
        const v = moves[i];
        if (!['path', 'free', 'shape'].includes(v.kind)) return;
        owner[i] = bodies.length;
        bodies.push(this.body(z.name, v));
      });
      m.zones.forEach((z, i) => {
        if (moves[i].kind !== 'with') return;
        const j = m.zones.findIndex(q => q.name === moves[i].with);
        if (j < 0 || owner[j] < 0) throw Error('"' + z.name + '" is set to move with "' + moves[i].with + '", but that wall does not move.');
        owner[i] = owner[j];
        bodies[owner[j]].zones.push(z.name);
      });
      this.owner = owner;
      if (!bodies.length && !this.displace)
        throw Error('The mesh is set to move, but no wall has a motion. Open a wall under Boundary Conditions and give it one.');
      if (this.whole && bodies.length > 1) throw Error('Moving the whole mesh works with one body. Choose "Stretch the mesh" for several bodies.');
      if (this.whole && bodies.some(b => b.kind === 'shape')) throw Error('A wall that changes shape needs "Stretch the mesh".');
      if (this.whole) {
        const z = m.zones.find((z, i) => ['pressure-inlet', 'mass-flow-inlet', 'outflow'].includes(S.zb[i].type));
        if (z) throw Error('"' + z.name + '" cannot travel with the mesh. When the whole mesh moves, the outer boundaries need to be velocity inlets, far field or pressure outlets.');
      }
      // nodes of each zone, and what each node must do
      const zn = m.zones.map(z => {
          const s = new Set();
          for (let k = m.fOff[z.start]; k < m.fOff[z.start + z.count]; k++) s.add(m.fN[k]);
          return s;
        }),
        bn = (this.bn = new Int16Array(nn).fill(-1));
      m.zones.forEach((z, i) => {
        if (owner[i] >= 0) for (const n of zn[i]) bn[n] = owner[i];
      });
      // a boundary that touches a moving wall has to let the mesh slide along it
      const slides = (this.slides = m.zones.map((z, i) => {
        if (owner[i] >= 0) return false;
        if (moves[i].kind === 'slide') return true;
        for (const n of zn[i]) if (bn[n] >= 0) return true;
        return false;
      }));
      const fixed = (this.fixed = new Uint8Array(nn));
      m.zones.forEach((z, i) => {
        if (owner[i] < 0 && !slides[i]) for (const n of zn[i]) if (bn[n] < 0) fixed[n] = 1;
      });
      // sliding boundaries: remember their normal, or their outline if they are curved
      this.rails = [];
      m.zones.forEach((z, i) => {
        if (!slides[i]) return;
        let N = [0, 0, 0],
          A = 0;
        const g = S.g,
          fs = [];
        for (let f = z.start; f < z.start + z.count; f++) {
          const a = this.areaVec(X, f),
            s = Math.hypot(...a);
          if (!s) continue;
          const o = this.ori[f] || 1;
          for (let d = 0; d < 3; d++) N[d] += a[d] * o;
          A += s;
          fs.push(f);
        }
        const L = Math.hypot(...N),
          flat = L > A * (1 - 1e-7);
        if (!flat && m.dim === 3)
          throw Error('The mesh would have to slide along "' + z.name + '", which is curved. In 3D that works on flat boundaries only.');
        const nodes = [...zn[i]].filter(n => !fixed[n]);
        this.rails.push({ name: z.name, flat, n: N.map(v => v / (L || 1)), nodes, faces: fs });
      });
      // how strongly each node follows each body: 1 on it, 0 on everything else that stays put or moves differently
      this.w = [];
      this.near = [];
      const facesOf = test => {
        const a = [];
        m.zones.forEach((z, i) => {
          if (test(i)) for (let f = z.start; f < z.start + z.count; f++) a.push(f);
        });
        return a;
      };
      if (!this.whole)
        bodies.forEach((b, q) => {
          const own = surfaceDistance(
              m,
              X,
              facesOf(i => owner[i] === q),
              b.kind === 'shape',
            ),
            rest = surfaceDistance(
              m,
              X,
              facesOf(i => (owner[i] >= 0 && owner[i] !== q) || (owner[i] < 0 && !slides[i])),
            ),
            w = F64(nn),
            N = [0, 0, 0];
          let A = 0;
          for (const f of facesOf(i => owner[i] === q)) {
            const a = this.areaVec(X, f);
            for (let d = 0; d < 3; d++) N[d] += a[d] * this.ori[f];
            A += Math.hypot(...a);
          }
          b.even = b.follow === 'even' || (b.follow !== 'layers' && Math.hypot(...N) > 0.2 * A);
          const hi = Math.min(0.99, Math.max(0.3, +cfg.rigid || 0.9)),
            lo = 0.02;
          for (let n = 0; n < nn; n++) {
            if (bn[n] === q) w[n] = 1;
            else if (bn[n] >= 0 || fixed[n]) w[n] = 0;
            else {
              const D = rest.dist[n],
                d = own.dist[n],
                s = D > 1e299 ? 1 : D / (D + d),
                t = Math.max(0, Math.min(1, (s - lo) / (hi - lo)));
              // around a closed body the wall layers ride along unchanged; ahead of a piston the cells squeeze evenly
              w[n] = b.even ? s : t * t * (3 - 2 * t);
            }
          }
          this.w.push(w);
          this.near.push(own.at);
        });
      this.sig = Moving.signature(S);
      // reference volumes, for the distortion check
      this.Vr = this.volumes(X);
    }
    static signature(S) {
      return JSON.stringify([S.s_.motion, S.m.zones.map((z, i) => [z.name, S.zb[i].type, S.zb[i].move])]);
    }
    body(name, v) {
      const E = {};
      for (const k of ['x', 'y', 'z', 'angle', 'dx', 'dy', 'dz', 'fx', 'fy', 'mr']) E[k] = MR.expr(v[k] === '' || v[k] === undefined ? 0 : v[k]);
      const num = k => {
        const x = +v[k];
        if (!isFinite(x)) throw Error('"' + v[k] + '" is not a number (motion of "' + name + '").');
        return x;
      };
      const b = {
        name,
        zones: [name],
        kind: v.kind,
        follow: v.follow,
        E,
        p: [num('px'), num('py'), num('pz')],
        axis: this.S.two ? 'z' : v.axis || 'z',
        T: [0, 0, 0],
        a: 0,
        V: [0, 0, 0],
        W: 0,
        F: null,
      };
      if (v.kind === 'free') {
        const D = (b.dof = []);
        if (v.freeX) D.push({ k: 'x', i: 0, m: num('mass'), c: num('cx'), s: num('kx'), f: E.fx, q: num('x0'), v: num('vx0') });
        if (v.freeY && !this.S.m.axi) D.push({ k: 'y', i: 1, m: num('mass'), c: num('cy'), s: num('ky'), f: E.fy, q: num('y0'), v: num('vy0') });
        if (v.freeR && !this.S.m.axi)
          D.push({ k: 'r', i: 2, m: num('inertia'), c: num('cr'), s: num('kr'), f: E.mr, q: num('a0') * RAD, v: num('w0') });
        if (!D.length) throw Error('"' + name + '" moves freely, but no direction is switched on.');
        for (const d of D) {
          if (!(d.m > 0)) throw Error('"' + name + '" needs a mass (and inertia, if it turns) greater than zero.');
          d.a = 0;
          d.q0 = d.q;
          d.v0 = d.v;
          d.a0 = 0;
          d.a00 = 0;
        }
        b.release = num('release');
        b.J = null; // how the fluid answers an acceleration; learned as the run goes
      }
      return b;
    }
    // place a body at time t
    pose(b, t) {
      const e = { t, x: b.p[0], y: b.p[1], z: b.p[2] };
      if (b.kind === 'shape') return;
      b.T = [b.E.x(e), b.E.y(e), this.S.two ? 0 : b.E.z(e)];
      b.a = b.E.angle(e) * RAD;
      if (b.dof)
        for (const d of b.dof) {
          if (d.k === 'r') b.a += d.q;
          else b.T[d.i] += d.q;
        }
    }
    // node positions for the present poses
    targets(t, out) {
      const X = this.X0,
        nn = X.length / 3,
        m = this.S.m;
      if (this.displace) return this.displace(X, t, out);
      out.set(X);
      this.bodies.forEach((b, q) => {
        const w = this.w[q],
          still = b.kind !== 'shape' && !b.T[0] && !b.T[1] && !b.T[2] && !b.a;
        if (still) return;
        const at = this.near[q],
          e = { t, x: 0, y: 0, z: 0 };
        for (let n = 0; n < nn; n++) {
          const f = this.whole ? 1 : w[n];
          if (!f) continue;
          const i = 3 * n,
            x = X[i],
            y = X[i + 1],
            z = X[i + 2];
          if (b.kind === 'shape') {
            e.x = at[i];
            e.y = at[i + 1];
            e.z = at[i + 2];
            out[i] += f * b.E.dx(e);
            out[i + 1] += f * b.E.dy(e);
            if (m.dim === 3) out[i + 2] += f * b.E.dz(e);
          } else {
            const r = b.a ? turn(b.axis, f * b.a, x, y, z, b.p) : [x, y, z];
            out[i] += r[0] - x + f * b.T[0];
            out[i + 1] += r[1] - y + f * b.T[1];
            out[i + 2] += r[2] - z + f * b.T[2];
          }
        }
      });
      if (!this.whole) for (const r of this.rails) this.keepOn(r, out);
      return out;
    }
    // hold the nodes of a sliding boundary on that boundary
    keepOn(r, P) {
      const X = this.X0,
        m = this.S.m;
      for (const n of r.nodes) {
        const i = 3 * n;
        if (r.flat) {
          const s = (P[i] - X[i]) * r.n[0] + (P[i + 1] - X[i + 1]) * r.n[1] + (P[i + 2] - X[i + 2]) * r.n[2];
          if (this.bn[n] >= 0) {
            if (Math.abs(s) > 1e-6 * (Math.hypot(P[i] - X[i], P[i + 1] - X[i + 1], P[i + 2] - X[i + 2]) + 1e-9) && Math.abs(s) > 1e-9)
              throw Error(
                '"' +
                  this.bodies[this.bn[n]].name +
                  '" would leave "' +
                  r.name +
                  '", the boundary it touches. Move it along that boundary only, or leave a gap between them.',
              );
            continue;
          }
          for (let d = 0; d < 3; d++) P[i + d] -= s * r.n[d];
        } else {
          if (this.bn[n] >= 0) continue;
          let best = 1e300,
            bx = P[i],
            by = P[i + 1];
          for (const f of r.faces) {
            const a = 3 * m.fN[m.fOff[f]],
              b = 3 * m.fN[m.fOff[f] + 1],
              ex = X[b] - X[a],
              ey = X[b + 1] - X[a + 1],
              t = Math.max(0, Math.min(1, ((P[i] - X[a]) * ex + (P[i + 1] - X[a + 1]) * ey) / (ex * ex + ey * ey || 1e-300))),
              qx = X[a] + t * ex,
              qy = X[a + 1] + t * ey,
              d = (P[i] - qx) ** 2 + (P[i + 1] - qy) ** 2;
            if (d < best) {
              best = d;
              bx = qx;
              by = qy;
            }
          }
          P[i] = bx;
          P[i + 1] = by;
        }
      }
    }
    /* Exact volumes. In 3D a face is split into triangles about the mean of its corners, both here and in the swept volumes,
       so that the two always add up. */
    volumes(X) {
      const m = this.S.m,
        V = F64(m.nc),
        cx = F64(3 * m.nc),
        cn = F64(m.nc);
      for (let f = 0; f < m.nf; f++)
        for (const c of [m.owner[f], m.neigh[f]])
          if (c >= 0)
            for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++) {
              for (let d = 0; d < 3; d++) cx[3 * c + d] += X[3 * m.fN[k] + d];
              cn[c]++;
            }
      for (let c = 0; c < m.nc; c++) for (let d = 0; d < 3; d++) cx[3 * c + d] /= cn[c];
      for (let f = 0; f < m.nf; f++) {
        const a = m.fOff[f],
          n = m.fOff[f + 1] - a,
          o = this.ori[f];
        for (let side = 0; side < 2; side++) {
          const c = side ? m.neigh[f] : m.owner[f];
          if (c < 0) continue;
          const s = side ? -o : o,
            q = 3 * c;
          if (m.dim === 2) {
            const p = 3 * m.fN[a],
              r = 3 * m.fN[a + 1],
              Nx = X[r + 1] - X[p + 1],
              Ny = X[p] - X[r];
            if (m.axi) {
              // half of pi r^2 dx, taken over the edge exactly (Simpson)
              const y0 = X[p + 1],
                y1 = X[r + 1],
                ym = (y0 + y1) / 2;
              V[c] += (s * -((X[r] - X[p]) * Math.PI * (y0 * y0 + 4 * ym * ym + y1 * y1))) / 6;
            } else V[c] += (s * (Nx * ((X[p] + X[r]) / 2 - cx[q]) + Ny * ((X[p + 1] + X[r + 1]) / 2 - cx[q + 1]))) / 2;
          } else {
            let mx = 0,
              my = 0,
              mz = 0;
            for (let k = a; k < a + n; k++) {
              const v = 3 * m.fN[k];
              mx += X[v];
              my += X[v + 1];
              mz += X[v + 2];
            }
            mx = mx / n - cx[q];
            my = my / n - cx[q + 1];
            mz = mz / n - cx[q + 2];
            for (let k = 0; k < n; k++) {
              const v = 3 * m.fN[a + k],
                w = 3 * m.fN[a + ((k + 1) % n)],
                ax = X[v] - cx[q],
                ay = X[v + 1] - cx[q + 1],
                az = X[v + 2] - cx[q + 2],
                bx = X[w] - cx[q],
                by = X[w + 1] - cx[q + 1],
                bz = X[w + 2] - cx[q + 2];
              V[c] += (s * (mx * (ay * bz - az * by) + my * (az * bx - ax * bz) + mz * (ax * by - ay * bx))) / 6;
            }
          }
        }
      }
      return V;
    }
    // volume swept by every face while its nodes go straight from A to B
    sweep(A, B, out) {
      const m = this.S.m,
        ga = 0.5 - Math.sqrt(3) / 6,
        gb = 0.5 + Math.sqrt(3) / 6;
      for (let f = 0; f < m.nf; f++) {
        const a = m.fOff[f],
          n = m.fOff[f + 1] - a;
        let v = 0;
        if (m.dim === 2) {
          const p = 3 * m.fN[a],
            q = 3 * m.fN[a + 1],
            px = B[p] - A[p],
            py = B[p + 1] - A[p + 1],
            qx = B[q] - A[q],
            qy = B[q + 1] - A[q + 1],
            N0x = A[q + 1] - A[p + 1],
            N0y = A[p] - A[q],
            N1x = B[q + 1] - B[p + 1],
            N1y = B[p] - B[q];
          if (m.axi)
            for (const t of [ga, gb])
              for (const s of [ga, gb]) {
                const r = (1 - s) * (A[p + 1] + t * py) + s * (A[q + 1] + t * qy),
                  dx = (1 - s) * px + s * qx,
                  dy = (1 - s) * py + s * qy;
                v += (2 * Math.PI * r * (dx * ((1 - t) * N0x + t * N1x) + dy * ((1 - t) * N0y + t * N1y))) / 4;
              }
          else v = ((px + qx) * (N0x + N1x) + (py + qy) * (N0y + N1y)) / 4;
        } else {
          let ax = 0,
            ay = 0,
            az = 0,
            bx = 0,
            by = 0,
            bz = 0,
            moved = false;
          for (let k = a; k < a + n; k++) {
            const i = 3 * m.fN[k];
            ax += A[i] / n;
            ay += A[i + 1] / n;
            az += A[i + 2] / n;
            bx += B[i] / n;
            by += B[i + 1] / n;
            bz += B[i + 2] / n;
            if (A[i] !== B[i] || A[i + 1] !== B[i + 1] || A[i + 2] !== B[i + 2]) moved = true;
          }
          if (moved)
            for (let k = 0; k < n; k++) {
              const i = 3 * m.fN[a + k],
                j = 3 * m.fN[a + ((k + 1) % n)],
                dx = (bx - ax + B[i] - A[i] + B[j] - A[j]) / 3,
                dy = (by - ay + B[i + 1] - A[i + 1] + B[j + 1] - A[j + 1]) / 3,
                dz = (bz - az + B[i + 2] - A[i + 2] + B[j + 2] - A[j + 2]) / 3;
              // the area vector is quadratic in time, so Simpson's rule is exact
              for (let s = 0; s < 3; s++) {
                const t = s / 2,
                  wt = s === 1 ? 4 / 12 : 1 / 12,
                  cx = ax + t * (bx - ax),
                  cy = ay + t * (by - ay),
                  cz = az + t * (bz - az),
                  ux = A[i] + t * (B[i] - A[i]) - cx,
                  uy = A[i + 1] + t * (B[i + 1] - A[i + 1]) - cy,
                  uz = A[i + 2] + t * (B[i + 2] - A[i + 2]) - cz,
                  wx = A[j] + t * (B[j] - A[j]) - cx,
                  wy = A[j + 1] + t * (B[j + 1] - A[j + 1]) - cy,
                  wz = A[j + 2] + t * (B[j + 2] - A[j + 2]) - cz;
                v += wt * (dx * (uy * wz - uz * wy) + dy * (uz * wx - ux * wz) + dz * (ux * wy - uy * wx));
              }
            }
        }
        out[f] = v * this.ori[f];
      }
    }
    // give the solver the geometry that belongs to the present node positions
    regeom() {
      const S = this.S,
        m = S.m;
      S.g = MR.geometry(m);
      if (S.g.bad) this.tooFar(S.g.bad + ' cells turned inside out');
      S.geom();
      S.g.V.set(this.volumes(m.nodes));
      S.lsq();
      if (S.turb && !this.whole) {
        S.wd = null;
        S.wallDist();
      }
      if (S.box && this.whole) {
        // the frame that the worker samples arrows in travels with the mesh
        const X = m.nodes,
          lo = [1e300, 1e300, 1e300],
          hi = [-1e300, -1e300, -1e300];
        for (let i = 0; i < X.length; i++) {
          const d = i % 3;
          if (X[i] < lo[d]) lo[d] = X[i];
          if (X[i] > hi[d]) hi[d] = X[i];
        }
        S.box = { lo, hi };
      }
      S.nodesVersion = (S.nodesVersion || 0) + 1;
    }
    tooFar(why) {
      const S = this.S;
      throw Error(
        'The mesh became too distorted at t = ' +
          +S.time.toPrecision(4) +
          ' s (' +
          why +
          '). Use a smaller motion, more room between the body and the other walls, fewer or thicker wall layers, or move the whole mesh.',
      );
    }
    check() {
      const S = this.S,
        { m, g, dx, dy, dz } = S,
        [X, Y, Z] = S.pS,
        Vr = this.Vr;
      let v = 1e300,
        cs = 1;
      if (!this.whole) {
        for (let c = 0; c < m.nc; c++) {
          const q = g.V[c] / Vr[c];
          if (q < v) v = q;
        }
        for (let f = 0; f < m.nInt; f++) {
          const a = dx[f],
            b = dy[f],
            c = dz[f],
            x = X[f],
            y = Y[f],
            z = Z[f],
            q = (a * x + b * y + c * z) / (Math.sqrt((a * a + b * b + c * c) * (x * x + y * y + z * z)) || 1e-300);
          if (q < cs) cs = q;
        }
        if (v < 0.01) this.tooFar('one cell shrank to ' + (100 * v).toPrecision(2) + '% of its size');
        if (cs < 0.03) this.tooFar('two cells slid almost edge-on to each other');
      } else v = 1;
      this.worst = { volume: v, angle: (Math.acos(Math.min(1, Math.max(-1, cs))) * 180) / Math.PI };
    }
    /* ---------- what solver.js asks for ---------- */
    // add the wall's own motion to the velocity the fluid sees there
    wall(i, nx, ny, nz, U, V, W, slip) {
      const q = 3 * i,
        a = this.wm[q],
        b = this.wm[q + 1],
        c = this.wm[q + 2];
      if (!a && !b && !c) return [U, V, W];
      if (slip) {
        const n = a * nx + b * ny + c * nz;
        return [U + n * nx, V + n * ny, W + n * nz];
      }
      return [U + a, V + b, W + c];
    }
    // old-time part of the Rhie-Chow face velocity, carried over in terms of velocity rather than flux
    past(f, c, t1, t2) {
      return c * (t1 * this.rc1[f] + t2 * this.rc2[f]) * this.S.Sm[f];
    }
    /* ---------- stepping ---------- */
    rest() {
      // no motion yet: start the clocks of the mesh at its present place
      const S = this.S,
        m = S.m;
      this.X1.set(m.nodes);
      this.X2.set(m.nodes);
      this.dv.fill(0);
      this.dv1.fill(0);
      this.mf.fill(0);
      this.wm.fill(0);
      this.rc1.fill(0);
      this.rc2.fill(0);
      for (let c = 0; c < m.nc; c++) {
        this.V1[c] = this.V2[c] = S.g.V[c];
        this.m1[c] = this.m2[c] = S.rho[c] * S.g.V[c];
      }
    }
    start() {
      // put the mesh where it belongs at the present time
      const S = this.S,
        t = S.time;
      for (const b of this.bodies) this.pose(b, t);
      this.targets(t, S.m.nodes);
      this.regeom();
      this.check();
      this.rest();
      S.applyBC();
      this.note();
    }
    step() {
      const S = this.S,
        m = S.m,
        g = S.g,
        { owner, neigh } = m;
      // file away the state at the end of the last step, measured on the mesh as it was then
      [this.rc1, this.rc2] = [this.rc2, this.rc1];
      const o = S.old;
      for (let f = 0; f < m.nInt; f++) {
        this.rc1[f] = S.have || S.step > 1 ? (o.uf[f] - o.ubar[f]) / (S.Sm[f] || 1e-300) : 0;
      }
      [this.m1, this.m2] = [this.m2, this.m1];
      [this.V1, this.V2] = [this.V2, this.V1];
      for (let c = 0; c < m.nc; c++) {
        this.V1[c] = g.V[c];
        this.m1[c] = S.rho[c] * g.V[c];
      }
      [this.dv, this.dv1] = [this.dv1, this.dv];
      [this.X1, this.X2] = [this.X2, this.X1];
      this.X1.set(m.nodes);
      this.k = 0;
      let free = false;
      for (const b of this.bodies)
        if (b.dof) {
          b.live = S.time > b.release;
          if (b.live) free = true;
          this.predict(b);
        }
      this.settled = !free;
      S.hold = free;
      this.place();
    }
    // move the nodes to the poses of this step and bring everything that depends on them up to date
    place() {
      const S = this.S,
        m = S.m,
        [t0, t1, t2] = S.timeCoef(),
        was = this.was || (this.was = F64(m.nf));
      was.set(this.mf);
      for (const b of this.bodies) this.pose(b, S.time);
      this.targets(S.time, m.nodes);
      this.regeom();
      this.check();
      this.sweep(this.X1, m.nodes, this.dv);
      const { mf, dv, dv1 } = this;
      for (let f = 0; f < m.nf; f++) mf[f] = t0 * dv[f] + t2 * dv1[f];
      // wall material velocity from the same time formula
      const X = m.nodes,
        { X1, X2, wm } = this;
      m.zones.forEach((z, q) => {
        const rides = this.owner[q] >= 0 || (this.whole && S.zb[q].type === 'wall') || (this.displace && S.zb[q].type === 'wall');
        for (let f = z.start; f < z.start + z.count; f++) {
          const i = 3 * (f - m.nInt),
            a = m.fOff[f],
            n = m.fOff[f + 1] - a;
          wm[i] = wm[i + 1] = wm[i + 2] = 0;
          if (rides)
            for (let k = a; k < a + n; k++) {
              const v = 3 * m.fN[k];
              for (let d = 0; d < 3; d++) wm[i + d] += (t0 * X[v + d] - t1 * X1[v + d] - t2 * X2[v + d]) / n;
            }
          else if (S.kind[f - m.nInt] === SYM && Math.abs(mf[f]) > 1e-9 * (S.Sm[f] * (S.Uref || 1)) + 1e-14)
            throw Error(
              '"' +
                z.name +
                '" is a symmetry plane and cannot move across itself. Use velocity inlets and pressure outlets on the outer boundaries when the whole mesh moves.',
            );
        }
      });
      // carry the latest fluxes over to the new faces
      for (let f = 0; f < m.nInt; f++) S.md[f] = S.rf[f] * (S.uf[f] - mf[f]);
      for (let f = m.nInt; f < m.nf; f++)
        if (S.kind[f - m.nInt] !== WALL && S.kind[f - m.nInt] !== SYM) S.md[f] -= S.rhob[f - m.nInt] * (mf[f] - was[f]);
    }
    /* ---------- freely moving bodies ---------- */
    predict(b) {
      const h = this.S.s_.run.dt;
      for (const d of b.dof) {
        d.q0 = d.q;
        d.v0 = d.v;
        d.a00 = d.a0;
        d.a0 = d.a;
        d.a = b.live ? 2 * d.a0 - d.a00 : 0;
        if (!b.live) d.v = d.v0;
        this.integrate(d, h, b.live);
      }
    }
    // Newmark, average acceleration
    integrate(d, h, live) {
      if (!live) {
        d.q = d.q0;
        d.v = d.v0;
        return;
      }
      d.v = d.v0 + (h / 2) * (d.a0 + d.a);
      d.q = d.q0 + h * d.v0 + ((h * h) / 4) * (d.a0 + d.a);
    }
    load(b) {
      // fluid force on the body and moment about its (moving) pivot
      const S = this.S,
        R = S.s_.ref,
        keep = [R.cx, R.cy, R.cz];
      R.cx = b.p[0] + b.T[0];
      R.cy = b.p[1] + b.T[1];
      R.cz = b.p[2] + b.T[2];
      const F = S.forces(b.zones);
      [R.cx, R.cy, R.cz] = keep;
      b.F = F;
      return F;
    }
    // solve the body's equation of motion together with the flow: a quasi-Newton search on its acceleration
    couple(b) {
      const S = this.S,
        h = S.s_.run.dt,
        F = this.load(b),
        D = b.dof,
        n = D.length,
        r = D.map(d => {
          const f = d.k === 'x' ? F.x : d.k === 'y' ? F.y : F['m' + b.axis];
          return (f + d.f({ t: S.time }) - d.c * d.v - d.s * d.q) / d.m - d.a;
        });
      let scale = 0,
        worst = 0;
      D.forEach((d, i) => {
        d.top = Math.max((d.top || 0) * 0.995, Math.abs(d.a), Math.abs(r[i] + d.a) * 0.1, 1e-12);
        worst = Math.max(worst, Math.abs(r[i]) / d.top);
      });
      b.res = worst;
      if (worst < 2e-3) return true;
      if (!b.J) {
        // first guess: the fluid resists like the mass it would take to fill the body
        const ma = this.S.rho[0] * this.bulk(b);
        b.J = D.map((d, i) => D.map((_, j) => (i === j ? -(1 + (d.k === 'r' ? 0 : ma / d.m) + (d.c * h) / 2 / d.m + (d.s * h * h) / 4 / d.m) : 0)));
      } else if (b.da) {
        const dr = r.map((v, i) => v - b.r[i]),
          s2 = b.da.reduce((s, v) => s + v * v, 0);
        if (s2 > 1e-300)
          for (let i = 0; i < n; i++) {
            const e = dr[i] - b.J[i].reduce((s, v, j) => s + v * b.da[j], 0);
            for (let j = 0; j < n; j++) b.J[i][j] += (e * b.da[j]) / s2;
            if (b.J[i][i] > -0.5) b.J[i][i] = -1; // the fluid never pushes a body to accelerate more
          }
      }
      const da = solve(
        b.J,
        r.map(v => -v),
      );
      D.forEach((d, i) => {
        d.a += da[i];
        this.integrate(d, h, true);
      });
      b.da = da;
      b.r = r;
      return false;
    }
    // volume of the body itself
    bulk(b) {
      const m = this.S.m;
      let A = 0;
      m.zones.forEach((z, q) => {
        if (this.bodies[this.owner[q]] !== b) return;
        for (let f = z.start; f < z.start + z.count; f++)
          A += (this.S.g.fx[f] * this.S.pS[0][f] + this.S.g.fy[f] * this.S.pS[1][f] + this.S.g.fz[f] * this.S.pS[2][f]) / m.dim;
      });
      return Math.abs(A);
    }
    before() {
      if (this.settled || !this.S.step) return;
      if (this.k && this.k % Math.max(2, Math.round(+this.cfg.sub || 5)) === 0) {
        let all = true;
        for (const b of this.bodies)
          if (b.dof && b.live) {
            if (!this.couple(b)) all = false;
          }
        if (all) {
          this.settled = true;
          this.S.hold = false;
        } else {
          this.place();
          this.S.applyBC();
        }
      }
      this.k++;
    }
    stepped() {
      this.S.hold = false;
      for (const b of this.bodies) {
        if (!b.dof || !b.live) this.load(b);
        if (b.dof) {
          b.da = null;
          b.V = [0, 0, 0];
          for (const d of b.dof) d.k === 'r' ? (b.W = d.v) : (b.V[d.i] = d.v);
        }
      }
      this.note();
    }
    note() {
      const S = this.S;
      this.hist.push([
        S.time,
        ...this.bodies.flatMap(b => [
          b.T[0],
          b.T[1],
          b.T[2],
          b.a / RAD,
          b.F ? b.F.x : 0,
          b.F ? b.F.y : 0,
          b.F ? b.F.z : 0,
          b.F ? b.F['m' + b.axis] : 0,
        ]),
      ]);
      if (this.hist.length > 200000) this.hist = this.hist.filter((_, i) => i % 2);
    }
    // work done by the moving faces, in place of the fixed-volume terms solver.js has already added
    energy(Su) {
      const S = this.S;
      if (!S.comp) return;
      const m = S.m,
        V = S.g.V,
        [t0, t1, t2] = S.timeCoef();
      if (!t0) return;
      const a = S.old,
        b = S.old2 || a,
        cp = S.s_.material.cp,
        { u, v, w, p, rho } = S,
        W = this.tmp || (this.tmp = F64(m.nc));
      W.fill(0);
      for (let f = 0; f < m.nInt; f++) {
        const P = m.owner[f],
          N = m.neigh[f],
          q = (S.fw[f] * p[P] + (1 - S.fw[f]) * p[N]) * this.mf[f];
        W[P] -= q;
        W[N] += q;
      }
      for (let f = m.nInt; f < m.nf; f++) W[m.owner[f]] -= S.pb[f - m.nInt] * this.mf[f];
      for (let c = 0; c < m.nc; c++) {
        const K = 0.5 * (u[c] ** 2 + v[c] ** 2 + w[c] ** 2),
          K1 = 0.5 * (a.u[c] ** 2 + a.v[c] ** 2 + a.w[c] ** 2),
          K2 = 0.5 * (b.u[c] ** 2 + b.v[c] ** 2 + b.w[c] ** 2);
        let s = t1 * a.p[c] * (1 - this.V1[c] / V[c]) + t2 * b.p[c] * (1 - this.V2[c] / V[c]) + W[c] / V[c];
        s += rho[c] * (t0 * K - t1 * K1 - t2 * K2) - (t1 * this.m1[c] * (K - K1) + t2 * this.m2[c] * (K - K2)) / V[c];
        Su[c] += s / cp;
      }
    }
  }
  // small dense solve with pivoting
  function solve(A, b) {
    const n = b.length,
      M = A.map((r, i) => [...r, b[i]]);
    for (let i = 0; i < n; i++) {
      let p = i;
      for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
      [M[i], M[p]] = [M[p], M[i]];
      for (let k = i + 1; k < n; k++) {
        const q = M[k][i] / M[i][i];
        for (let j = i; j <= n; j++) M[k][j] -= q * M[i][j];
      }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let s = M[i][n];
      for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
      x[i] = s / M[i][i];
    }
    return x;
  }

  /* ---------- hook-up ---------- */
  const on = S => !!(S.s_.motion && S.s_.motion.on && S.tr);
  (MR.ext = MR.ext || []).push({
    id: 'motion',
    active: S => on(S) || !!S.ale,
    set(S) {
      if (!S.inited) return;
      if (!on(S)) {
        S.ale = null;
        S.hold = false;
        return;
      }
      if (S.ale && S.ale.sig === Moving.signature(S)) return;
      const old = S.ale;
      S.ale = new Moving(S);
      if (old && old.displace) S.ale.displace = old.displace;
      S.ale.rest();
      if (old) S.ale.hist = old.hist.length && old.bodies.length === S.ale.bodies.length ? old.hist : [];
    },
    init(S) {
      S.ale = null;
      S.hold = false;
      if (!on(S)) return;
      S.ale = new Moving(S);
      S.ale.start();
    },
    step: S => S.ale && S.ale.step(),
    before: S => S.ale && S.step && S.ale.before(),
    stepped: S => S.ale && S.ale.stepped(),
    energy: (S, Su) => S.ale && S.ale.energy(Su),
    field(S, name, set) {
      if (!S.ale) return;
      const A = S.ale;
      if (name === 'cell-size-change') return set(c => S.g.V[c] / A.Vr[c]);
      const d = ['x-displacement', 'y-displacement', 'z-displacement'].indexOf(name);
      if (d >= 0) {
        // how far the mesh has moved: averaged over a wall, the travel of that body
        const m = S.m,
          mean = f => {
            let s = 0;
            for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++) s += m.nodes[3 * m.fN[k] + d] - A.X0[3 * m.fN[k] + d];
            return s / (m.fOff[f + 1] - m.fOff[f]);
          },
          W = F64(m.nc),
          n = F64(m.nc);
        for (let f = 0; f < m.nf; f++)
          for (const c of [m.owner[f], m.neigh[f]])
            if (c >= 0) {
              W[c] += mean(f);
              n[c]++;
            }
        return set(
          c => W[c] / n[c],
          i => mean(i + m.nInt),
        );
      }
      if (name === 'mesh-velocity') {
        const m = S.m,
          W = F64(m.nc),
          n = F64(m.nc);
        for (let f = 0; f < m.nf; f++)
          for (const c of [m.owner[f], m.neigh[f]])
            if (c >= 0) {
              W[c] = Math.max(W[c], Math.abs(A.mf[f]) / (S.Sm[f] || 1e-300));
              n[c]++;
            }
        return set(
          c => W[c],
          i => Math.hypot(A.wm[3 * i], A.wm[3 * i + 1], A.wm[3 * i + 2]),
        );
      }
    },
  });
  MR.Moving = Moving;
  if (MR.Solver) {
    const P = MR.Solver.prototype,
      { initialize, state, restore } = P;
    // a fresh start always begins from the mesh as it was built
    P.initialize = function (o) {
      const X0 = this.m.nodes0;
      this.ale = null;
      this.hold = false;
      if (X0 && X0.some((v, i) => v !== this.m.nodes[i])) {
        this.m.nodes.set(X0);
        this.g = MR.geometry(this.m);
        this.geom();
        this.lsq();
        if (this.wd) {
          this.wd = null;
          this.wallDist();
        }
        this.nodesVersion = (this.nodesVersion || 0) + 1;
      }
      return initialize.call(this, o);
    };
    P.state = function () {
      const o = state.call(this),
        A = this.ale;
      if (this.m.nodes0) o.nodes = this.m.nodes.slice();
      if (A) o.motion = { bodies: A.bodies.map(b => ({ dof: b.dof ? b.dof.map(d => [d.q, d.v, d.a]) : null })), hist: A.hist.slice(-20000) };
      return o;
    };
    P.restore = function (o) {
      if (o.nodes && o.nodes.length === this.m.nodes.length) {
        this.m.nodes0 = this.m.nodes0 || this.m.nodes.slice();
        this.m.nodes.set(o.nodes);
        this.g = MR.geometry(this.m);
        this.geom();
        this.lsq();
        if (this.wd) {
          this.wd = null;
          this.wallDist();
        }
        this.nodesVersion = (this.nodesVersion || 0) + 1;
      }
      restore.call(this, o);
      if (on(this)) {
        this.ale = new Moving(this);
        if (o.motion) {
          this.ale.bodies.forEach((b, i) => {
            const s = o.motion.bodies[i];
            if (b.dof && s && s.dof) b.dof.forEach((d, k) => s.dof[k] && ([d.q, d.v, d.a] = s.dof[k]));
            this.ale.pose(b, this.time);
          });
          this.ale.hist = (o.motion.hist || []).slice();
        }
        this.ale.rest();
        this.applyBC();
      }
    };
  }

  /* ---------- extra requests the page can make ---------- */
  const listing = A =>
    A.bodies.map(b => ({
      name: b.name,
      kind: b.kind,
      x: b.T[0],
      y: b.T[1],
      z: b.T[2],
      angle: b.a / RAD,
      vx: b.V[0],
      vy: b.V[1],
      spin: b.W,
      force: b.F ? [b.F.x, b.F.y, b.F.z] : null,
      moment: b.F ? b.F['m' + b.axis] : null,
    }));
  Object.assign((MR.commands = MR.commands || {}), {
    // where every moving body is now, and how hard the mesh is being pulled
    'motion.state': ({ S }) => (S && S.ale ? { time: S.time, bodies: listing(S.ale), worst: S.ale.worst } : { bodies: [] }),
    // the whole record: one row per time step, eight numbers per body
    'motion.history': ({ S }) =>
      S && S.ale
        ? { bodies: S.ale.bodies.map(b => b.name), columns: ['x', 'y', 'z', 'angle', 'Fx', 'Fy', 'Fz', 'moment'], rows: S.ale.hist }
        : { bodies: [], columns: [], rows: [] },
    // node positions of the present frame, for the viewer
    'motion.nodes': ({ mesh, S }) => ({ version: (S && S.nodesVersion) || 0, pos: Float32Array.from(mesh.nodes) }),
    /* Try a motion without solving: runs the paths from time 0 to `until`, reports the worst cells, and returns the mesh at `at`.
       Freely moving bodies stay at their starting offset, since their path is not known beforehand. */
    'motion.preview': ({ S }, { until = 1, frames = 40, at } = {}) => {
      if (!S) throw Error('Build a mesh first.');
      if (!(S.s_.motion && S.s_.motion.on)) throw Error('Switch the moving mesh on first.');
      const m = S.m,
        keep = m.nodes.slice(),
        X0 = m.nodes0 || (m.nodes0 = m.nodes.slice()),
        g0 = S.g;
      m.nodes.set(X0);
      S.g = MR.geometry(m);
      const A = new Moving(S),
        X = X0.slice(),
        out = { volume: 1, angle: 0, time: 0, ok: true };
      const look = t => {
        for (const b of A.bodies) A.pose(b, t);
        A.targets(t, X);
        const V = A.volumes(X);
        let v = 1e300;
        for (let c = 0; c < m.nc; c++) v = Math.min(v, V[c] / A.Vr[c]);
        return v;
      };
      try {
        for (let i = 0; i <= frames; i++) {
          const t = (until * i) / frames,
            v = look(t);
          if (v < out.volume) Object.assign(out, { volume: v, time: t });
        }
        out.ok = out.volume > 0.01;
        look(at === undefined ? out.time : +at);
        out.pos = Float32Array.from(X);
      } finally {
        m.nodes.set(keep);
        S.g = g0;
      }
      return out;
    },
  });

  /* ---------- how it appears on screen ---------- */
  const F = (path, label, type, extra) => ({ path, label, type, ...extra }),
    moving = s => !!(s.motion && s.motion.on),
    kind = l => (l.move && l.move.kind) || 'none',
    is =
      (...k) =>
      (s, l) =>
        moving(s) && k.includes(kind(l)),
    d3 = g => !!g && g.dim === 3,
    free = k => (s, l) => moving(s) && kind(l) === 'free' && (k === 'freeY' ? l.move.freeY !== false : !!l.move[k]);
  (MR.schemaExt = MR.schemaExt || []).push({
    panels: [
      {
        id: 'motion',
        group: 'setup',
        title: 'Moving mesh',
        alias: ['dynamic mesh', 'moving body', 'fluid-structure', 'six degrees of freedom'],
        note: 'For bodies that change place while the flow runs: wings that pitch, bars on springs, pistons. Switch it on, then open the wall that moves under Boundary Conditions and give it a motion.',
        fields: [
          F('motion.on', 'Let the mesh move', 'bool', { def: false }),
          F('', 'This needs a transient run. Set Time to Transient under General.', 'note', {
            show: s => moving(s) && s.general.time !== 'transient',
          }),
          F('motion.mode', 'How the mesh follows', 'select', {
            def: 'morph',
            options: [
              ['morph', 'Stretch around the body'],
              ['whole', 'Move all of it with the body'],
            ],
            help: 'Stretching keeps the outer boundaries in place and suits most cases. Moving all of it allows any travel, but the outer boundaries travel too, so make them velocity inlets and pressure outlets.',
            show: moving,
          }),
          F('motion.rigid', 'Undisturbed zone', 'number', {
            def: 0.9,
            min: 0.3,
            max: 0.99,
            step: 0.05,
            help: 'Closer to 1 spreads the stretching right up to the body. Lower values keep a thicker layer around it unchanged.',
            show: s => moving(s) && s.motion.mode !== 'whole',
          }),
          F('motion.sub', 'Iterations between force checks', 'number', {
            def: 5,
            min: 2,
            max: 50,
            step: 1,
            help: 'For bodies that move freely. Each time step repeats until the forces and the motion agree.',
            show: moving,
          }),
          F('', 'Bodies may not touch another wall, and one mesh cannot slide over another. Leave a gap that always stays open.', 'note', {
            show: moving,
          }),
        ],
      },
    ],
    bc: {
      wall: [
        F('', 'Body motion', 'heading', { show: moving }),
        F('move.kind', 'This wall', 'select', {
          def: 'none',
          options: [
            ['none', 'Stays put'],
            ['path', 'Follows a path'],
            ['free', 'Moves freely'],
            ['shape', 'Changes shape'],
            ['with', 'Moves with another wall'],
            ['slide', 'Lets the mesh slide along it'],
          ],
          show: moving,
        }),
        F('move.x', 'Travel in x', 'expr', {
          def: '0',
          unit: 'm',
          help: 'Distance from the starting place, against time t. Example: 0.1*sin(2*pi*t)',
          show: is('path'),
        }),
        F('move.y', 'Travel in y', 'expr', { def: '0', unit: 'm', show: is('path') }),
        F('move.z', 'Travel in z', 'expr', { def: '0', unit: 'm', show: (s, l, g) => is('path')(s, l) && d3(g) }),
        F('move.angle', 'Turn', 'expr', { def: '0', unit: '°', help: 'Counter-clockwise, against time t.', show: is('path') }),
        F('move.dx', 'Shape change in x', 'expr', {
          def: '0',
          unit: 'm',
          help: 'How far each point of the surface shifts. May use x, y, z and t.',
          show: is('shape'),
        }),
        F('move.dy', 'Shape change in y', 'expr', { def: '0', unit: 'm', show: is('shape') }),
        F('move.dz', 'Shape change in z', 'expr', { def: '0', unit: 'm', show: (s, l, g) => is('shape')(s, l) && d3(g) }),
        F('move.with', 'Moves with', 'text', { def: '', help: 'Name of the other wall.', show: is('with') }),
        F('move.freeX', 'Free in x', 'bool', { def: false, show: is('free') }),
        F('move.freeY', 'Free in y', 'bool', { def: true, show: is('free') }),
        F('move.freeR', 'Free to turn', 'bool', { def: false, show: is('free') }),
        F('move.mass', 'Mass', 'number', { def: 1, unit: 'kg', min: 1e-12, help: 'In 2D, per metre of depth.', show: is('free') }),
        F('move.inertia', 'Moment of inertia', 'number', {
          def: 1,
          unit: 'kg·m²',
          min: 1e-12,
          help: 'About the pivot. In 2D, per metre of depth.',
          show: free('freeR'),
        }),
        F('move.kx', 'Spring in x', 'number', { def: 0, unit: 'N/m', show: free('freeX') }),
        F('move.cx', 'Damping in x', 'number', { def: 0, unit: 'N·s/m', show: free('freeX') }),
        F('move.fx', 'Steady load in x', 'expr', { def: 0, unit: 'N', show: free('freeX') }),
        F('move.ky', 'Spring in y', 'number', { def: 0, unit: 'N/m', show: free('freeY') }),
        F('move.cy', 'Damping in y', 'number', { def: 0, unit: 'N·s/m', show: free('freeY') }),
        F('move.fy', 'Steady load in y', 'expr', {
          def: 0,
          unit: 'N',
          help: 'Weight goes here, less the weight of the fluid it displaces.',
          show: free('freeY'),
        }),
        F('move.kr', 'Torsion spring', 'number', { def: 0, unit: 'N·m/rad', show: free('freeR') }),
        F('move.cr', 'Torsion damping', 'number', { def: 0, unit: 'N·m·s/rad', show: free('freeR') }),
        F('move.x0', 'Starts at x offset', 'number', { def: 0, unit: 'm', show: free('freeX') }),
        F('move.y0', 'Starts at y offset', 'number', { def: 0, unit: 'm', show: free('freeY') }),
        F('move.a0', 'Starts at angle', 'number', { def: 0, unit: '°', show: free('freeR') }),
        F('move.release', 'Held until', 'number', {
          def: 0,
          unit: 's',
          min: 0,
          help: 'Lets the flow settle before the body is let go.',
          show: is('free'),
        }),
        F('move.px', 'Pivot x', 'number', { def: 0, unit: 'm', show: is('path', 'free') }),
        F('move.py', 'Pivot y', 'number', { def: 0, unit: 'm', show: is('path', 'free') }),
        F('move.pz', 'Pivot z', 'number', { def: 0, unit: 'm', show: (s, l, g) => is('path', 'free')(s, l) && d3(g) }),
        F('move.axis', 'Turns about', 'select', {
          def: 'z',
          options: [
            ['x', 'x axis'],
            ['y', 'y axis'],
            ['z', 'z axis'],
          ],
          show: (s, l, g) => is('path', 'free')(s, l) && d3(g),
        }),
      ],
    },
    results: [
      { id: 'mesh-velocity', label: 'Mesh speed', unit: 'm/s', group: 'Moving mesh', show: moving },
      { id: 'x-displacement', label: 'Travel in x', unit: 'm', group: 'Moving mesh', show: moving },
      { id: 'y-displacement', label: 'Travel in y', unit: 'm', group: 'Moving mesh', show: moving },
      { id: 'cell-size-change', label: 'Cell size against start', unit: '', group: 'Moving mesh', show: moving },
    ],
    search: [
      {
        term: 'Moving mesh',
        go: 'motion',
        alias: [
          'dynamic mesh',
          'moving boundary',
          'moving body',
          'deforming mesh',
          'ALE',
          'mesh motion',
          'remeshing',
          'spring smoothing',
          'diffusion smoothing',
          'smoothing',
        ],
      },
      {
        term: 'Body on a spring',
        go: 'motion',
        alias: [
          'six DOF',
          '6DOF',
          'rigid body',
          'fluid-structure interaction',
          'FSI',
          'vortex-induced vibration',
          'VIV',
          'flutter',
          'galloping',
          'added mass',
        ],
      },
      {
        term: 'Pitching or flapping wing',
        go: 'motion',
        alias: ['pitching airfoil', 'heaving', 'plunging', 'dynamic stall', 'flapping', 'oscillating body'],
      },
      { term: 'Piston', go: 'motion', alias: ['in-cylinder', 'compression stroke', 'layering', 'cylinder head', 'valve lift', 'pump'] },
      {
        term: 'Overset mesh',
        go: 'motion',
        alias: ['chimera', 'overlapping mesh', 'overlapping grid'],
        note: 'Overlapping meshes are not available. A stretching mesh covers bodies that move without touching anything.',
      },
    ],
    examples: [
      {
        id: 'pitching',
        title: 'Pitching wing section',
        text: 'A NACA 0012 rocks 12 degrees either way in a slow stream, rolling up a vortex at the nose on each stroke. The mesh stretches to follow it.',
        template: 'airfoil',
        params: { code: '0012', aoa: 0, R: 8, n: 44, hmax: 1.4, nl: 9, first: 0.004, ratio: 1.28 },
        setup(s) {
          s.general.time = 'transient';
          Object.assign(s.material, { name: 'Scaled for Re 1000', rho: 1, mu: 0.001 });
          s.methods.scheme = 'piso';
          Object.assign(s.controls, { u: 0.9 });
          Object.assign(s.conv, { cont: 2e-3 });
          Object.assign(s.run, { dt: 0.02, steps: 400, inner: 6 });
          Object.assign(s.ref, { rho: 1, U: 1, A: 1, L: 1 });
          s.motion = { on: true, mode: 'morph', rigid: 0.9, sub: 5 };
          s.bc.airfoil.move = { kind: 'path', angle: '12*sin(2*pi*0.4*t)', px: 0, py: 0 };
          s.monitors = [
            { id: 'lift', name: 'Lift coefficient', kind: 'coef', dir: 'lift', angle: 0, zones: ['airfoil'] },
            { id: 'drag', name: 'Drag coefficient', kind: 'coef', dir: 'drag', angle: 0, zones: ['airfoil'] },
          ];
        },
        view: { field: 'vorticity', map: 'diverging', range: [-12, 12], zoom: { lo: [-0.6, -0.8], hi: [3, 0.8] } },
      },
    ],
    limits: {
      add: [{ id: 'overset', text: 'Overlapping (overset) meshes, sliding interfaces between moving meshes, and bodies that touch a wall' }],
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
