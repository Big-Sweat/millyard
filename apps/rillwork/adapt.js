/* Rillwork mesh adaption
   Splits cells where the solution needs more detail, merges them back where it doesn't, and carries the running solution across.
   It works on the face-based mesh of mesh.js: a cell beside a split neighbour simply gains faces.

   - A tree keeps every cell that was ever split. The leaves are the cells of the current mesh, the roots are the original cells.
   - Faces are recognised by their corner nodes. A face split from either side is split for both, so the two sides always match.
   - Neighbours differ by one split at most (2:1).
   - Original boundary points define a smooth curve or surface; new points on it, and in the thin cells stacked on it, follow that shape.
   Pieces: triangle 4, quad 4 (or 2 across a wall layer), polygon with n sides n quads; hex 8 (or 2), prism 8 (or 2), tetrahedron 8,
   pyramid 10, any other polyhedron one piece per corner. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const PAIR = 67108864; // 2^26: packs two node numbers into one exact integer
  const [TRI, QUAD, PGON, HEX, PRISM, PYR, TET, POLY] = [0, 1, 2, 3, 4, 5, 6, 7];
  // corner lists of the faces of each solid shape; hex corners sit at (0|1, 0|1, 0|1) in the order below
  const FACES = [];
  FACES[HEX] = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7]
  ];
  FACES[PRISM] = [
    [0, 2, 1],
    [3, 4, 5],
    [0, 1, 4, 3],
    [1, 2, 5, 4],
    [2, 0, 3, 5]
  ];
  FACES[PYR] = [
    [0, 3, 2, 1],
    [0, 1, 4],
    [1, 2, 4],
    [2, 3, 4],
    [3, 0, 4]
  ];
  FACES[TET] = [
    [0, 2, 1],
    [0, 1, 3],
    [1, 2, 3],
    [2, 0, 3]
  ];
  const HEXAT = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [1, 1, 1],
    [0, 1, 1]
  ];
  // for each hex face: the axis along its first edge (0-1) and along its second edge (1-2)
  const HEXDIR = FACES[HEX].map(f => [0, 1].map(e => [0, 1, 2].find(d => HEXAT[f[e]][d] !== HEXAT[f[e + 1]][d])));

  /* ---------- hash map from three integers to one ---------- */
  class KeyMap {
    constructor(cap = 4096) {
      this.alloc(cap);
    }
    alloc(cap) {
      this.mask = cap - 1;
      this.k = new Int32Array(3 * cap);
      this.v = new Int32Array(cap).fill(-1);
      this.n = 0;
    }
    slot(a, b, c) {
      const { k, v, mask } = this;
      let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35);
      h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
      let i = (h ^ (h >>> 13)) & mask;
      while (v[i] >= 0 && (k[3 * i] !== a || k[3 * i + 1] !== b || k[3 * i + 2] !== c)) i = (i + 1) & mask;
      return i;
    }
    get(a, b, c) {
      return this.v[this.slot(a, b, c)];
    }
    set(a, b, c, val) {
      let i = this.slot(a, b, c);
      if (this.v[i] < 0 && ++this.n > 0.55 * (this.mask + 1)) {
        const { k, v } = this;
        this.alloc(2 * (this.mask + 1));
        for (let j = 0; j < v.length; j++) if (v[j] >= 0) this.set(k[3 * j], k[3 * j + 1], k[3 * j + 2], v[j]);
        i = this.slot(a, b, c);
        this.n++;
      }
      this.k[3 * i] = a;
      this.k[3 * i + 1] = b;
      this.k[3 * i + 2] = c;
      this.v[i] = val;
    }
  }
  // key of a face: its two nodes in 2D, its three lowest corner nodes in 3D; left in ka, kb, kc
  let ka = 0,
    kb = 0,
    kc = 0;
  function key(c) {
    if (c.length === 2) {
      if (c[0] < c[1]) ((ka = c[0]), (kb = c[1]));
      else ((ka = c[1]), (kb = c[0]));
      kc = -1;
      return;
    }
    let a = 0x7fffffff,
      b = a,
      d = a;
    for (let i = 0; i < c.length; i++) {
      const v = c[i];
      if (v < a) {
        d = b;
        b = a;
        a = v;
      } else if (v < b) {
        d = b;
        b = v;
      } else if (v < d) d = v;
    }
    ka = a;
    kb = b;
    kc = d;
  }
  const pair = (a, b) => (a < b ? a * PAIR + b : b * PAIR + a);
  const unit = v => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  /* ---------- the tree ---------- */
  class Tree {
    constructor(m) {
      this.dim = m.dim;
      this.stamp = 0;
      this.mids = new Map(); // edge -> node at its middle
      this.curve = new Map(); // edge -> [{p, q, w}]: surface normals at its lower and higher node, and a weight
      this.ct = []; // cell: shape
      this.cv = []; // corner nodes
      this.cw = []; // corner lists of the faces, for POLY
      this.cp = []; // parent
      this.ck = []; // pieces while split
      this.sk = []; // pieces of the last split, kept so they can be reused
      this.sh = []; // how it was last split
      this.cl = []; // number of splits above
      this.cz = []; // cell zone
      this.cr = []; // original cell
      this.cc = []; // centre node of a polygon or polyhedron
      this.F = { map: new KeyMap(), c: [], k0: [], k1: [], q0: [], q1: [], on0: [], on1: [], up: [], tag: [], twin: [], ctr: [] };
      this.fixed = []; // faces that were already split in the original mesh
      this.red = true; // triangles split into 4 triangles (true) or 3 quads (false)
      this.skipped = 0;
      this.build(m);
    }
    /* nodes */
    node(x, y, z) {
      if (3 * this.nX + 3 > this.X.length) {
        const X = new Float64Array(2 * this.X.length + 300),
          L = new Uint8Array(X.length / 3);
        X.set(this.X);
        L.set(this.live);
        this.X = X;
        this.live = L;
      }
      const i = this.nX++;
      this.X[3 * i] = x;
      this.X[3 * i + 1] = y;
      this.X[3 * i + 2] = z;
      return i;
    }
    // how far the surface bulges from the straight edge a-b at its middle
    bulge(a, b) {
      const C = this.curve.get(pair(a, b)),
        o = [0, 0, 0];
      if (!C || this.flat) return o;
      const X = this.X,
        lo = 3 * Math.min(a, b),
        hi = 3 * Math.max(a, b),
        d = [X[hi] - X[lo], X[hi + 1] - X[lo + 1], X[hi + 2] - X[lo + 2]];
      for (const { p, q, w } of C) {
        const s = (-w * dot(d, p)) / 8,
          t = (w * dot(d, q)) / 8;
        for (let k = 0; k < 3; k++) o[k] += s * p[k] + t * q[k];
      }
      return o;
    }
    mid(a, b) {
      const K = pair(a, b);
      let m = this.mids.get(K);
      if (m !== undefined && this.live[m]) return m;
      const fresh = m === undefined;
      if (fresh) {
        m = this.node(0, 0, 0);
        this.mids.set(K, m);
      }
      const o = this.bulge(a, b),
        X = this.X;
      for (let k = 0; k < 3; k++) X[3 * m + k] = 0.5 * (X[3 * a + k] + X[3 * b + k]) + o[k];
      this.live[m] = 1;
      const C = fresh && this.curve.get(K);
      if (C) {
        const lo = Math.min(a, b),
          hi = Math.max(a, b),
          put = (u, v, nu, nv, w) => {
            const E = pair(u, v),
              e = u < v ? { p: nu, q: nv, w } : { p: nv, q: nu, w };
            (this.curve.get(E) || this.curve.set(E, []).get(E)).push(e);
          };
        for (const { p, q, w } of C) {
          const n = unit([p[0] + q[0], p[1] + q[1], p[2] + q[2]]);
          put(lo, m, p, n, w);
          put(m, hi, n, q, w);
        }
      }
      return m;
    }
    // middle of a quad; both lines through it share the node
    centre(a, b, c, d) {
      const ab = this.mid(a, b),
        bc = this.mid(b, c),
        cd = this.mid(c, d),
        da = this.mid(d, a),
        K0 = pair(ab, cd),
        K1 = pair(bc, da);
      let f = this.mids.get(K0);
      if (f === undefined) f = this.mids.get(K1);
      if (f !== undefined && this.live[f] && this.mids.has(K0) && this.mids.has(K1)) return f;
      const fresh = f === undefined;
      if (fresh) f = this.node(0, 0, 0);
      this.mids.set(K0, f);
      this.mids.set(K1, f);
      const X = this.X;
      if (!this.live[f])
        for (let k = 0; k < 3; k++)
          X[3 * f + k] = 0.5 * (X[3 * ab + k] + X[3 * bc + k] + X[3 * cd + k] + X[3 * da + k]) - 0.25 * (X[3 * a + k] + X[3 * b + k] + X[3 * c + k] + X[3 * d + k]);
      this.live[f] = 1;
      if (fresh && this.curve.size) {
        // the line from ab to cd runs alongside bc and ad, and takes half its shape from each
        const line = (u, v, e1, e2) => {
          const L = [];
          for (const [s, t] of [e1, e2]) {
            const C = this.curve.get(pair(s, t));
            if (C) for (const { p, q, w } of C) L.push(s < t ? { p, q, w: w / 2 } : { p: q, q: p, w: w / 2 });
          }
          if (!L.length) return;
          const M = [];
          for (const e of L) {
            const o = M.find(x => dot(x.p, e.p) > 0.5 && dot(x.q, e.q) > 0.5);
            if (!o) M.push(e);
            else {
              const s = o.w + e.w;
              o.p = unit(o.p.map((x, k) => o.w * x + e.w * e.p[k]));
              o.q = unit(o.q.map((x, k) => o.w * x + e.w * e.q[k]));
              o.w = s;
            }
          }
          this.curve.set(
            pair(u, v),
            u < v ? M : M.map(({ p, q, w }) => ({ p: q, q: p, w }))
          );
        };
        line(ab, cd, [b, c], [a, d]);
        line(da, bc, [a, b], [d, c]);
      }
      return f;
    }
    average(list, m) {
      const X = this.X;
      if (m === undefined || m < 0) m = this.node(0, 0, 0);
      for (let k = 0; k < 3; k++) {
        let s = 0;
        for (const v of list) s += X[3 * v + k];
        X[3 * m + k] = s / list.length;
      }
      this.live[m] = 1;
      return m;
    }
    /* cells */
    cell(type, v, parent, zone, root, faces) {
      const t = this.ct.length;
      this.ct.push(type);
      this.cv.push(v);
      this.cw.push(faces || null);
      this.cp.push(parent);
      this.ck.push(null);
      this.sk.push(null);
      this.sh.push(-1);
      this.cl.push(parent < 0 ? 0 : this.cl[parent] + 1);
      this.cz.push(zone);
      this.cr.push(root);
      this.cc.push(-1);
      return t;
    }
    // corner lists of the faces of a cell
    faces(t) {
      const v = this.cv[t],
        y = this.ct[t];
      if (y <= PGON) return v.map((a, i) => [a, v[(i + 1) % v.length]]);
      if (y === POLY) return this.cw[t];
      return FACES[y].map(f => f.map(i => v[i]));
    }
    /* faces that are split or carry a boundary name */
    find(c) {
      key(c);
      return this.F.map.get(ka, kb, kc);
    }
    face(c) {
      key(c);
      const F = this.F;
      let id = F.map.get(ka, kb, kc);
      if (id < 0) {
        id = F.c.length;
        F.map.set(ka, kb, kc, id);
        F.c.push(c);
        F.k0.push(null);
        F.k1.push(null);
        F.q0.push(null);
        F.q1.push(null);
        F.on0.push(0);
        F.on1.push(0);
        F.up.push(null);
        F.tag.push(null);
        F.twin.push(-1);
        F.ctr.push(-1);
      }
      return id;
    }
    // direction dir (0: halves edges 0-1 and 2-3, 1: halves edges 1-2 and 3-0) of corners c, seen in the stored corner order s
    turn(s, c, dir) {
      const i = s.indexOf(c[0]),
        j = s.indexOf(c[1]),
        lo = Math.min(i, j),
        hi = Math.max(i, j);
      return (lo === 0 && hi === 1) || (lo === 2 && hi === 3) ? dir : 1 - dir;
    }
    // corner lists of the pieces of a face; also creates or refreshes the nodes they need
    pieces(id, dir) {
      const F = this.F,
        c = F.c[id],
        n = c.length;
      if (n === 2) {
        const m = this.mid(c[0], c[1]);
        return [
          [c[0], m],
          [m, c[1]]
        ];
      }
      if (n === 4) {
        const [a, b, e, d] = c;
        this.centre(a, b, e, d);
        const ab = this.mid(a, b),
          be = this.mid(b, e),
          ed = this.mid(e, d),
          da = this.mid(d, a);
        return dir
          ? [
              [a, b, be, da],
              [da, be, e, d]
            ]
          : [
              [a, ab, ed, d],
              [ab, b, e, ed]
            ];
      }
      if (n === 3 && this.red) {
        const [a, b, e] = c,
          ab = this.mid(a, b),
          be = this.mid(b, e),
          ea = this.mid(e, a);
        return [
          [a, ab, ea],
          [ab, b, be],
          [ea, be, e],
          [ab, be, ea]
        ];
      }
      const f = this.faceCentre(id),
        M = c.map((a, i) => this.mid(a, c[(i + 1) % n]));
      return c.map((a, i) => [a, M[i], f, M[(i + n - 1) % n]]);
    }
    faceCentre(id) {
      const F = this.F,
        c = F.c[id];
      if (c.length === 4) return this.centre(...c);
      if (F.ctr[id] < 0 || !this.live[F.ctr[id]])
        F.ctr[id] = this.average(
          c.map((a, i) => this.mid(a, c[(i + 1) % c.length])),
          F.ctr[id]
        );
      return F.ctr[id];
    }
    on(id, dir) {
      return (dir ? this.F.on1 : this.F.on0)[id] === this.stamp;
    }
    // split a face for both of its sides
    halve(id, dir) {
      const F = this.F;
      if (this.on(id, dir)) return;
      (dir ? F.on1 : F.on0)[id] = this.stamp;
      const L = this.pieces(id, dir),
        KK = dir ? F.k1 : F.k0,
        QQ = dir ? F.q1 : F.q0;
      if (!KK[id]) {
        KK[id] = L.map(c => {
          const k = this.face(c);
          if (!F.up[k]) F.up[k] = [id];
          else if (!F.up[k].includes(id)) F.up[k].push(id);
          if (F.tag[id] && !F.tag[k]) F.tag[k] = F.tag[id];
          return k;
        });
        QQ[id] = KK[id].map((k, i) => (L[i].length === 4 ? this.turn(F.c[k], L[i], 0) : 0));
      }
      const K = KK[id],
        w = F.twin[id];
      if (w >= 0) {
        // the other side of a periodic pair splits the same way
        this.halve(w, dir);
        const K2 = (dir ? F.k1 : F.k0)[w],
          T = F.tag[id].per ? F.tag[id] : F.tag[w];
        if (K2)
          K.forEach((k, i) => {
            F.twin[k] = K2[i];
            F.twin[K2[i]] = k;
            const A = T.side ? K2[i] : k,
              B = T.side ? k : K2[i];
            F.c[A].forEach((n, j) => {
              this.img[T.p].set(n, F.c[B][j]);
              this.inv[T.p].set(F.c[B][j], n);
            });
          });
      }
      if (F.c[id].length === 4 && this.on(id, 0) && this.on(id, 1)) {
        // split both ways: each half is split the other way too, so all routes end at the same four quarters
        F.k0[id].forEach((k, i) => this.halve(k, 1 - F.q0[id][i]));
        F.k1[id].forEach((k, i) => this.halve(k, F.q1[id][i]));
      }
    }
    halveAs(c, dir) {
      const id = this.face(c);
      this.halve(id, c.length === 4 ? this.turn(this.F.c[id], c, dir) : 0);
    }
    // how many times in a row a face has been split along dir
    depth(id, dir) {
      const F = this.F,
        a = this.on(id, dir),
        b = !a && F.c[id].length === 4 && this.on(id, 1 - dir);
      if (!a && !b) return 0;
      const K = (a ? dir : 1 - dir) ? F.k1[id] : F.k0[id],
        Q = (a ? dir : 1 - dir) ? F.q1[id] : F.q0[id];
      let s = 0;
      for (let i = 0; i < K.length; i++) {
        const c = F.c[K[i]].length;
        s = Math.max(s, c === 4 ? (F.c[id].length === 4 ? this.depth(K[i], Q[i] ? 1 - dir : dir) : Math.max(this.depth(K[i], 0), this.depth(K[i], 1))) : this.depth(K[i], 0));
      }
      return s + (a ? 1 : 0);
    }
    /* splitting: how = 0 for all directions, 1..3 for halves along one axis (quad: 1 along edge 0-1, 2 along 1-2; prism: 3 along its axis,
       1 for its triangles only) */
    canSplit(t) {
      if (this.ct[t] !== POLY) return true;
      return !this.cw[t].whole && !(this.red && this.cw[t].some(f => f.length === 3));
    }
    fix(t, how) {
      const y = this.ct[t];
      if (how && !(y === QUAD && how <= 2) && !(y === HEX && how <= 3) && !(y === PRISM && how !== 2)) return 0;
      return how;
    }
    // tell the faces of cell t that it is split
    announce(t, how) {
      const y = this.ct[t],
        v = this.cv[t];
      if (y === QUAD && how) {
        const o = how - 1;
        this.halveAs([v[o], v[o + 1]], 0);
        this.halveAs([v[o + 2], v[(o + 3) % 4]], 0);
        return;
      }
      const L = this.faces(t);
      if (y === HEX && how) {
        L.forEach((c, i) => {
          if (HEXDIR[i][0] === how - 1) this.halveAs(c, 0);
          else if (HEXDIR[i][1] === how - 1) this.halveAs(c, 1);
        });
        return;
      }
      if (y === PRISM && how) {
        for (let i = 2; i < 5; i++) this.halveAs(L[i], how === 3 ? 1 : 0);
        if (how === 1) for (let i = 0; i < 2; i++) this.halveAs(L[i], 0);
        return;
      }
      for (const c of L) {
        this.halveAs(c, 0);
        if (c.length === 4) this.halveAs(c, 1);
      }
    }
    // shapes and corners of the pieces of a cell
    cut(t, how) {
      const v = this.cv[t],
        n = v.length,
        mid = (i, j) => this.mid(v[i], v[j]);
      switch (this.ct[t]) {
        case TRI: {
          const a = mid(0, 1),
            b = mid(1, 2),
            c = mid(2, 0);
          return [
            [TRI, [v[0], a, c]],
            [TRI, [a, v[1], b]],
            [TRI, [c, b, v[2]]],
            [TRI, [a, b, c]]
          ];
        }
        case QUAD: {
          const c = this.centre(...v),
            a = mid(0, 1),
            b = mid(1, 2),
            d = mid(2, 3),
            e = mid(3, 0);
          if (how === 1)
            return [
              [QUAD, [v[0], a, d, v[3]]],
              [QUAD, [a, v[1], v[2], d]]
            ];
          if (how === 2)
            return [
              [QUAD, [v[0], v[1], b, e]],
              [QUAD, [e, b, v[2], v[3]]]
            ];
          return [
            [QUAD, [v[0], a, c, e]],
            [QUAD, [a, v[1], b, c]],
            [QUAD, [c, b, v[2], d]],
            [QUAD, [e, c, d, v[3]]]
          ];
        }
        case PGON: {
          const M = v.map((_, i) => mid(i, (i + 1) % n));
          this.cc[t] = this.centroid(v, this.cc[t]);
          return v.map((a, i) => [QUAD, [a, M[i], this.cc[t], M[(i + n - 1) % n]]]);
        }
        case HEX: {
          // the 27 points of the cell, at (0..2, 0..2, 0..2)
          const N = new Array(27),
            at = (i, j, k) => 9 * k + 3 * j + i;
          HEXAT.forEach(([i, j, k], q) => (N[at(2 * i, 2 * j, 2 * k)] = v[q]));
          for (let q = 0; q < 8; q++)
            for (let r = q + 1; r < 8; r++) {
              const A = HEXAT[q],
                B = HEXAT[r];
              if (Math.abs(A[0] - B[0]) + Math.abs(A[1] - B[1]) + Math.abs(A[2] - B[2]) === 1) N[at(A[0] + B[0], A[1] + B[1], A[2] + B[2])] = mid(q, r);
            }
          const fc = FACES[HEX].map(f => {
            const s = [0, 0, 0];
            for (const q of f) for (let d = 0; d < 3; d++) s[d] += HEXAT[q][d] / 2;
            return (N[at(...s)] = this.centre(v[f[0]], v[f[1]], v[f[2]], v[f[3]]));
          });
          if (how === 0) {
            const L = [
              [fc[0], fc[1]],
              [fc[2], fc[4]],
              [fc[3], fc[5]]
            ].map(([a, b]) => pair(a, b));
            let c = L.map(K => this.mids.get(K)).find(x => x !== undefined);
            if (c === undefined || !this.live[c]) c = this.average(fc, c);
            for (const K of L) this.mids.set(K, c);
            N[13] = c;
          }
          const span = d => (how === 0 || how === d + 1 ? [0, 1] : [0]),
            st = d => (how === 0 || how === d + 1 ? 1 : 2),
            out = [];
          for (const k of span(2))
            for (const j of span(1)) for (const i of span(0)) out.push([HEX, HEXAT.map(([a, b, c]) => N[at((i + a) * st(0), (j + b) * st(1), (k + c) * st(2))])]);
          return out;
        }
        case PRISM: {
          const u = how === 1 ? [] : [mid(0, 3), mid(1, 4), mid(2, 5)];
          if (how === 3)
            return [
              [PRISM, [v[0], v[1], v[2], u[0], u[1], u[2]]],
              [PRISM, [u[0], u[1], u[2], v[3], v[4], v[5]]]
            ];
          const b = [mid(0, 1), mid(1, 2), mid(2, 0)],
            e = [mid(3, 4), mid(4, 5), mid(5, 3)],
            lay = (V, M) => [
              [V[0], M[0], M[2]],
              [M[0], V[1], M[1]],
              [M[2], M[1], V[2]],
              [M[0], M[1], M[2]]
            ],
            A = lay(v.slice(0, 3), b),
            C = lay(v.slice(3), e);
          if (how === 1) return A.map((x, i) => [PRISM, x.concat(C[i])]);
          const s = [this.centre(v[0], v[1], v[4], v[3]), this.centre(v[1], v[2], v[5], v[4]), this.centre(v[2], v[0], v[3], v[5])],
            B = lay(u, s);
          return A.map((x, i) => [PRISM, x.concat(B[i])]).concat(B.map((x, i) => [PRISM, x.concat(C[i])]));
        }
        case TET: {
          const a = mid(0, 1),
            b = mid(0, 2),
            c = mid(0, 3),
            d = mid(1, 2),
            e = mid(1, 3),
            f = mid(2, 3),
            X = this.X,
            len = (p, q) => (X[3 * p] - X[3 * q]) ** 2 + (X[3 * p + 1] - X[3 * q + 1]) ** 2 + (X[3 * p + 2] - X[3 * q + 2]) ** 2,
            // the inner octahedron is cut around its shortest diagonal
            [p, q, R] = [
              [a, f, [b, c, e, d]],
              [b, e, [a, c, f, d]],
              [c, d, [a, b, f, e]]
            ].sort((x, y) => len(x[0], x[1]) - len(y[0], y[1]))[0];
          return [
            [TET, [v[0], a, b, c]],
            [TET, [v[1], a, d, e]],
            [TET, [v[2], b, d, f]],
            [TET, [v[3], c, e, f]],
            ...R.map((r, i) => [TET, [p, q, r, R[(i + 1) % 4]]])
          ];
        }
        case PYR: {
          const f = this.centre(v[0], v[1], v[2], v[3]),
            b = [mid(0, 1), mid(1, 2), mid(2, 3), mid(3, 0)],
            a = [mid(0, 4), mid(1, 4), mid(2, 4), mid(3, 4)];
          return [
            [PYR, [v[0], b[0], f, b[3], a[0]]],
            [PYR, [b[0], v[1], b[1], f, a[1]]],
            [PYR, [f, b[1], v[2], b[2], a[2]]],
            [PYR, [b[3], f, b[2], v[3], a[3]]],
            [PYR, [a[0], a[1], a[2], a[3], v[4]]],
            [PYR, [a[3], a[2], a[1], a[0], f]],
            [TET, [b[0], a[0], a[1], f]],
            [TET, [b[1], a[1], a[2], f]],
            [TET, [b[2], a[2], a[3], f]],
            [TET, [b[3], a[3], a[0], f]]
          ];
        }
      }
      return this.cutPoly(t);
    }
    // any polyhedron: one piece around each corner, bounded by edge middles, face centres and the cell centre
    cutPoly(t) {
      const L = this.cw[t],
        ctr = L.map(c => this.faceCentre(this.face(c))),
        at = new Map();
      this.cc[t] = this.average(ctr, this.cc[t]);
      const cc = this.cc[t];
      L.forEach((c, i) =>
        c.forEach((v, j) => {
          const n = c.length;
          (at.get(v) || at.set(v, []).get(v)).push({ f: i, a: c[(j + 1) % n], b: c[(j + n - 1) % n] });
        })
      );
      return this.cv[t].map(v => {
        const I = at.get(v),
          E = new Map();
        for (const { f, a, b } of I) for (const w of [a, b]) (E.get(w) || E.set(w, []).get(w)).push(f);
        if (I.length === 3) {
          const [w1, w2, w3] = [...E.keys()],
            f = (p, q) => ctr[E.get(p).find(x => E.get(q).includes(x))],
            m = w => this.mid(v, w);
          return [HEX, [v, m(w1), f(w1, w2), m(w2), m(w3), f(w3, w1), cc, f(w2, w3)]];
        }
        const out = I.map(({ f, a, b }) => [v, this.mid(v, a), ctr[f], this.mid(v, b)]);
        for (const [w, [f, g]] of E) out.push([this.mid(v, w), ctr[f], cc, ctr[g]]);
        return [POLY, [...new Set(out.flat())], out];
      });
    }
    centroid(v, m) {
      const X = this.X,
        o = 3 * v[0];
      let A = 0,
        x = 0,
        y = 0;
      for (let i = 1; i + 1 < v.length; i++) {
        const a = 3 * v[i],
          b = 3 * v[i + 1],
          s = (X[a] - X[o]) * (X[b + 1] - X[o + 1]) - (X[a + 1] - X[o + 1]) * (X[b] - X[o]);
        A += s;
        x += (s * (X[o] + X[a] + X[b])) / 3;
        y += (s * (X[o + 1] + X[a + 1] + X[b + 1])) / 3;
      }
      if (m < 0) m = this.node(0, 0, 0);
      X[3 * m] = x / A;
      X[3 * m + 1] = y / A;
      X[3 * m + 2] = 0;
      this.live[m] = 1;
      return m;
    }
    split(t, how) {
      if (this.ck[t] || !this.canSplit(t)) return false;
      how = this.fix(t, how);
      const L = this.cut(t, how);
      if (this.sk[t] && this.sh[t] === how) L.forEach(([, v], i) => (this.cv[this.sk[t][i]] = v));
      else this.sk[t] = L.map(([y, v, f]) => this.cell(y, v, t, this.cz[t], this.cr[t], f));
      this.sh[t] = how;
      this.ck[t] = this.sk[t];
      for (const k of this.ck[t]) this.cz[k] = this.cz[t];
      this.announce(t, how);
      return true;
    }

    /* ---------- reading a mesh ---------- */
    build(m) {
      const { nf, nInt, nc, fOff, fN, owner, neigh, dim } = m,
        nn = m.nodes.length / 3;
      this.X = new Float64Array(Math.max(6 * nn, 3000));
      this.X.set(m.nodes);
      this.live = new Uint8Array(this.X.length / 3).fill(1, 0, nn);
      this.nX = nn;
      const X = this.X;
      // is b just a point on the way from a to c?
      const straight = (a, b, c, tol) => {
        const u = [0, 1, 2].map(d => X[3 * b + d] - X[3 * a + d]),
          v = [0, 1, 2].map(d => X[3 * c + d] - X[3 * b + d]),
          x = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
        return dot(u, v) > 0 && x < tol * Math.hypot(...u) * Math.hypot(...v);
      };
      // points hidden along an edge become its middle, quarter points and so on
      const chain = (L, asFace) => {
        if (L.length < 3) return;
        const a = L[0],
          c = L[L.length - 1],
          len = q => Math.abs(Math.hypot(X[3 * q] - X[3 * a], X[3 * q + 1] - X[3 * a + 1], X[3 * q + 2] - X[3 * a + 2]) - Math.hypot(X[3 * q] - X[3 * c], X[3 * q + 1] - X[3 * c + 1], X[3 * q + 2] - X[3 * c + 2]));
        let b = 1;
        for (let i = 2; i < L.length - 1; i++) if (len(L[i]) < len(L[b])) b = i;
        if (!this.mids.has(pair(a, c))) {
          this.mids.set(pair(a, c), L[b]);
          if (asFace) this.fixed.push([[a, c], 0]);
        }
        chain(L.slice(0, b + 1), asFace);
        chain(L.slice(b), asFace);
      };
      const corners = (p, tol, asFace) => {
        const n = p.length,
          keep = p.map((b, i) => !straight(p[(i + n - 1) % n], b, p[(i + 1) % n], tol)),
          k = keep.filter(x => x).length;
        if (k < 3 || k === n) return p;
        const s = keep.indexOf(true),
          q = p.slice(s).concat(p.slice(0, s)),
          K = keep.slice(s).concat(keep.slice(0, s)),
          out = [];
        let run = null;
        for (let i = 0; i <= n; i++) {
          const v = q[i % n];
          if (i === n || K[i]) {
            if (run && run.length > 1) chain(run.concat([v]), asFace);
            run = [v];
            if (i < n) out.push(v);
          } else run.push(v);
        }
        return out;
      };
      // faces of each cell
      const off = new Int32Array(nc + 1);
      for (let f = 0; f < nf; f++) {
        off[owner[f] + 1]++;
        if (f < nInt) off[neigh[f] + 1]++;
      }
      for (let c = 0; c < nc; c++) off[c + 1] += off[c];
      const cf = new Int32Array(off[nc]),
        pos = off.slice();
      for (let f = 0; f < nf; f++) {
        cf[pos[owner[f]]++] = f;
        if (f < nInt) cf[pos[neigh[f]]++] = f;
      }
      const loop = f => Array.from(fN.subarray(fOff[f], fOff[f + 1]));
      // periodic faces: find the matching points on the far side among the other faces of the far cell
      this.img = [];
      this.inv = [];
      this.per = (m.per || []).map(p => ({ T: p.T.slice() }));
      const pairOf = new Int32Array(nInt).fill(-1);
      (m.per || []).forEach((p, i) => {
        for (let f = p.start; f < p.start + p.count; f++) pairOf[f] = i;
      });
      (m.per || []).forEach((p, i) => {
        const A = new Map(),
          B = new Map(),
          near = new Map();
        this.img.push(A);
        this.inv.push(B);
        for (let f = p.start; f < p.start + p.count; f++) {
          const c = neigh[f],
            pool = new Set();
          for (let k = off[c]; k < off[c + 1]; k++) if (cf[k] !== f && !(pairOf[cf[k]] >= 0 && neigh[cf[k]] === c)) for (const v of loop(cf[k])) pool.add(v);
          for (const a of loop(f)) {
            let best = near.has(a) ? near.get(a) : 1e300,
              b = A.get(a);
            for (const v of pool) {
              const d = (X[3 * v] - X[3 * a] - p.T[0]) ** 2 + (X[3 * v + 1] - X[3 * a + 1] - p.T[1]) ** 2 + (X[3 * v + 2] - X[3 * a + 2] - p.T[2]) ** 2;
              if (d < best) {
                best = d;
                b = v;
              }
            }
            near.set(a, best);
            A.set(a, b);
          }
        }
        for (const [a, b] of A) B.set(b, a);
      });
      const loopB = f => loop(f).map(v => this.img[pairOf[f]].get(v)), // as the far cell sees it
        seen = (f, c) => (f < nInt && pairOf[f] >= 0 && neigh[f] === c ? loopB(f) : loop(f)),
        fc = new Array(nf),
        fcB = new Map();
      // cells
      if (dim === 2) {
        for (let f = 0; f < nf; f++) fc[f] = loop(f);
        for (let c = 0; c < nc; c++) {
          let p = ring2(Array.from(cf.subarray(off[c], off[c + 1]), f => seen(f, c)));
          let A = 0;
          for (let i = 0; i < p.length; i++) {
            const a = 3 * p[i],
              b = 3 * p[(i + 1) % p.length];
            A += X[a] * X[b + 1] - X[a + 1] * X[b];
          }
          if (A < 0) p.reverse();
          if (p.length > 4) p = corners(p, 0.087, true);
          this.cell(p.length === 3 ? TRI : p.length === 4 ? QUAD : PGON, p, -1, m.cellZone[c], c);
        }
      } else {
        for (let f = 0; f < nf; f++) {
          const p = loop(f);
          fc[f] = p.length > 3 ? corners(p, 0.02, false) : p;
          if (f < nInt && pairOf[f] >= 0)
            fcB.set(
              f,
              fc[f].map(v => this.img[pairOf[f]].get(v))
            );
        }
        let std = 0;
        const odd = [];
        for (let c = 0; c < nc; c++) {
          const L = [];
          for (let k = off[c]; k < off[c + 1]; k++) L.push(cf[k] < nInt && neigh[cf[k]] === c && fcB.has(cf[k]) ? fcB.get(cf[k]) : fc[cf[k]]);
          const [y, v] = shape(L);
          this.cell(y, v, -1, m.cellZone[c], c, y === POLY ? L : null);
          if (y === POLY) odd.push(c);
          else if (y !== HEX) std++;
        }
        // triangles can be split one way only in the whole mesh
        this.red = std > 0 || !odd.length;
        for (const c of odd) {
          const E = new Map();
          for (const f of this.cw[c]) f.forEach((a, i) => E.set(pair(a, f[(i + 1) % f.length]), (E.get(pair(a, f[(i + 1) % f.length])) || 0) + 1));
          if ([...E.values()].some(n => n !== 2)) this.cw[c].whole = true; // edges don't pair up: leave this cell alone
          if (!this.canSplit(c)) this.skipped++;
        }
      }
      // names on the outside, and links between periodic sides
      const F = this.F;
      m.zones.forEach((z, i) => {
        for (let f = z.start; f < z.start + z.count; f++) {
          const id = this.face(fc[f]),
            tag = { z: i, c: owner[f] };
          F.tag[id] = F.tag[id] ? { two: [F.tag[id], tag] } : tag;
        }
      });
      for (let f = 0; f < nInt; f++)
        if (pairOf[f] >= 0) {
          const p = pairOf[f],
            a = this.face(fc[f]),
            b = this.face(dim === 2 ? loopB(f) : fcB.get(f));
          F.tag[a] = { per: true, p, side: 0 };
          F.tag[b] = { per: true, p, side: 1 };
          F.twin[a] = b;
          F.twin[b] = a;
        }
      this.nRoot = nc;
      this.leaf = Int32Array.from({ length: nc }, (_, c) => c);
      this.idx = Int32Array.from(this.leaf);
      this.hash = new KeyMap(1 << Math.ceil(Math.log2(2 * nf + 16)));
      for (let f = 0; f < nf; f++) {
        key(fc[f]);
        if (this.hash.get(ka, kb, kc) < 0) this.hash.set(ka, kb, kc, f);
      }
      this.n2m = null; // tree node -> mesh node; null while they are the same
      this.mesh = m;
      this.zones = m.zones.map(z => ({ ...z }));
      this.shapeWalls(m, fc, cf, off);
      this.refresh();
    }
    /* Smooth shape of curved boundaries, from the normals at their points. Thin cells stacked on a curved wall get a share of the
       same bulge, fading out over ten times its height, so a new wall point never pokes through the cell above it. */
    shapeWalls(m, fc, cf, off) {
      const g = MR.geometry(m),
        { nInt, nf, dim } = m,
        X = this.X,
        N = f => unit([g.Sx[f], g.Sy[f], g.Sz[f]]),
        S = f => Math.hypot(g.Sx[f], g.Sy[f], g.Sz[f]),
        at = new Map(),
        edges = new Map(),
        zone = new Int32Array(nf - nInt);
      m.zones.forEach((z, i) => zone.fill(i, z.start - nInt, z.start - nInt + z.count));
      const nor = [];
      for (let f = nInt; f < nf; f++) {
        nor.push(N(f));
        const c = fc[f];
        for (const v of c) (at.get(v) || at.set(v, []).get(v)).push(f);
        if (dim === 3)
          c.forEach((a, i) => {
            const K = pair(a, c[(i + 1) % c.length]);
            (edges.get(K) || edges.set(K, []).get(K)).push(f);
          });
      }
      const put = (a, b, L) => {
        const d = Math.hypot(X[3 * a] - X[3 * b], X[3 * a + 1] - X[3 * b + 1], X[3 * a + 2] - X[3 * b + 2]);
        const K = pair(a, b);
        this.curve.set(K, a < b ? L : L.map(({ p, q, w }) => ({ p: q, q: p, w })));
        const h = Math.hypot(...this.bulge(a, b));
        if (h < 1e-7 * d || h > 0.3 * d) this.curve.delete(K);
        return h;
      };
      const curved = new Set();
      if (dim === 2) {
        // turning angle at a point; a real corner turns much more than the points beside it, a coarsely drawn curve does not
        const turn = v => {
          const L = at.get(v);
          return L.length === 2 && zone[L[0] - nInt] === zone[L[1] - nInt] ? Math.acos(Math.min(1, dot(nor[L[0] - nInt], nor[L[1] - nInt]))) : 0;
        };
        const smooth = v => {
          const L = at.get(v);
          if (L.length !== 2 || zone[L[0] - nInt] !== zone[L[1] - nInt]) return null;
          const [e, f] = L,
            p = nor[e - nInt],
            q = nor[f - nInt],
            t = turn(v),
            far = Math.max(...L.map(h => turn(fc[h][0] === v ? fc[h][1] : fc[h][0])));
          if (t > 0.64 || t > 3 * far + 0.01) return null;
          return unit(p.map((x, k) => x * S(f) + q[k] * S(e)));
        };
        for (let f = nInt; f < nf; f++) {
          const [a, b] = fc[f],
            n = nor[f - nInt],
            flip = v => {
              const s = 2 * dot(n, v);
              return n.map((x, k) => s * x - v[k]);
            };
          let p = smooth(a),
            q = smooth(b);
          if (!p && !q) continue;
          p = p || flip(q);
          q = q || flip(p);
          put(a, b, [{ p, q, w: 1 }]);
          if (this.curve.has(pair(a, b))) curved.add(f);
        }
      } else {
        const node = (v, z, ref) => {
          let s = [0, 0, 0];
          for (const f of at.get(v)) if (zone[f - nInt] === z && dot(nor[f - nInt], ref) > 0.77) s = s.map((x, k) => x + nor[f - nInt][k] / Math.sqrt(S(f)));
          return unit(s);
        };
        const fold = new Map(), // angle between the two faces at an edge
          most = new Float64Array(nf - nInt), // largest and second largest fold around each face
          next = new Float64Array(nf - nInt);
        for (const [K, L] of edges)
          if (L.length === 2 && zone[L[0] - nInt] === zone[L[1] - nInt]) {
            const t = Math.acos(Math.min(1, dot(nor[L[0] - nInt], nor[L[1] - nInt])));
            fold.set(K, t);
            for (const f of L) {
              const i = f - nInt;
              if (t > most[i]) {
                next[i] = most[i];
                most[i] = t;
              } else if (t > next[i]) next[i] = t;
            }
          }
        const crease = (K, L) => {
          const t = fold.get(K);
          if (t === undefined || t > 0.69) return true;
          return t > 3 * Math.max(...L.map(f => (most[f - nInt] === t ? next[f - nInt] : most[f - nInt]))) + 0.01;
        };
        for (const [K, L] of edges) {
          const a = Math.floor(K / PAIR),
            b = K % PAIR,
            z = L.map(f => zone[f - nInt]);
          let C;
          if (!crease(K, L)) {
            const ref = unit(nor[L[0] - nInt].map((x, k) => x + nor[L[1] - nInt][k]));
            C = [{ p: node(a, z[0], ref), q: node(b, z[0], ref), w: 1 }];
          } else C = L.map((f, i) => ({ p: node(a, z[i], nor[f - nInt]), q: node(b, z[i], nor[f - nInt]), w: 1 }));
          put(a, b, C);
          if (this.curve.has(K)) for (const f of L) curved.add(f);
        }
      }
      // carry the shape up through the thin cells above each curved face
      for (const f0 of curved) {
        const base = fc[f0];
        let c = m.owner[f0],
          cur = base,
          dist = 0,
          h0 = 0,
          f = f0;
        const E = base.length === 2 ? [[0, 1]] : base.map((_, i) => [i, (i + 1) % base.length]);
        for (const [i, j] of E) h0 = Math.max(h0, Math.hypot(...this.bulge(base[i], base[j])));
        for (let n = 0; n < 200; n++) {
          const up = this.above(c, cur);
          if (!up) break;
          let d = 0;
          up.forEach((v, i) => (d += Math.hypot(X[3 * v] - X[3 * cur[i]], X[3 * v + 1] - X[3 * cur[i] + 1], X[3 * v + 2] - X[3 * cur[i] + 2]) / up.length));
          dist += d;
          const w = 1 - dist / (10 * h0);
          if (w <= 0) break;
          for (const [i, j] of E) {
            const C = this.curve.get(pair(base[i], base[j]));
            if (!C || this.curve.has(pair(up[i], up[j]))) continue;
            const L = C.map(({ p, q, w: s }) => (base[i] < base[j] ? { p, q, w: w * s } : { p: q, q: p, w: w * s })); // p at i, q at j
            this.curve.set(pair(up[i], up[j]), up[i] < up[j] ? L : L.map(({ p, q, w: s }) => ({ p: q, q: p, w: s })));
          }
          key(up);
          const g2 = this.hash.get(ka, kb, kc);
          if (g2 < 0 || g2 >= nInt || g2 === f) break;
          f = g2;
          c = m.owner[g2] === c ? m.neigh[g2] : m.owner[g2];
          cur = up;
        }
      }
    }
    // corners across the cell from a face, in matching order, for cells that have such a side
    above(t, c) {
      const v = this.cv[t],
        y = this.ct[t],
        i = c.map(x => v.indexOf(x));
      if (i.includes(-1)) return null;
      if (y === QUAD) return [v[(i[0] + ((i[1] - i[0] + 4) % 4 === 1 ? 3 : 1)) % 4], v[(i[1] + ((i[1] - i[0] + 4) % 4 === 1 ? 1 : 3)) % 4]];
      if (y === HEX) {
        const d = [0, 1, 2].find(d => i.every(q => HEXAT[q][d] === HEXAT[i[0]][d]));
        return i.map(q => v[HEXAT.findIndex(p => p.every((x, k) => (k === d ? x !== HEXAT[q][k] : x === HEXAT[q][k])))]);
      }
      if (y === PRISM && i.length === 3) return i.map(q => v[(q + 3) % 6]);
      return null;
    }
    // rebuild the record of which faces are split from the cells that are split now
    refresh() {
      this.stamp++;
      for (const [c, d] of this.fixed) this.halveAs(c, d);
      for (let t = 0; t < this.ck.length; t++) if (this.ck[t]) this.announce(t, this.sh[t]);
    }

    /* ---------- changing the mesh ---------- */
    // pick up anything done to the mesh since: moved or scaled points, renamed cell zones
    sync() {
      const m = this.mesh,
        X = this.X,
        n2m = this.n2m,
        n = n2m ? n2m.length : m.nodes.length / 3;
      this.live.fill(0);
      for (let i = 0; i < n; i++) {
        const j = n2m ? n2m[i] : i;
        if (j < 0) continue;
        this.live[i] = 1;
        X[3 * i] = m.nodes[3 * j];
        X[3 * i + 1] = m.nodes[3 * j + 1];
        X[3 * i + 2] = m.nodes[3 * j + 2];
      }
      for (let c = 0; c < m.nc; c++) this.cz[this.leaf[c]] = m.cellZone[c];
      if (!this.adj) {
        const { nc, nInt, owner, neigh } = m,
          ia = new Int32Array(nc + 1);
        for (let f = 0; f < nInt; f++) {
          ia[owner[f] + 1]++;
          ia[neigh[f] + 1]++;
        }
        for (let c = 0; c < nc; c++) ia[c + 1] += ia[c];
        const ja = new Int32Array(ia[nc]),
          q = ia.slice();
        for (let f = 0; f < nInt; f++) {
          ja[q[owner[f]]++] = neigh[f];
          ja[q[neigh[f]]++] = owner[f];
        }
        this.adj = { ia, ja };
      }
    }
    isLeaf(t) {
      return !this.ck[t] && (this.cp[t] < 0 || !!this.ck[this.cp[t]]);
    }
    /* Does cell t have to be split to suit its neighbours? Yes if a neighbour is more than one split finer, and yes along a side whose
       split point sits on a curve that bulges far into this thin cell. Returns how to split it, or -1. */
    lagging(t, directional) {
      const F = this.F,
        y = this.ct[t],
        v = this.cv[t],
        L = this.faces(t);
      let deep = 0, // one bit per axis
        bent = 0;
      for (let i = 0; i < L.length; i++) {
        const c = L[i],
          id = this.find(c);
        if (id < 0 || (!this.on(id, 0) && !this.on(id, 1))) continue;
        for (let d = 0; d < (c.length === 4 ? 2 : 1); d++) {
          const D = c.length === 4 ? this.turn(F.c[id], c, d) : 0,
            ax = y === QUAD ? 1 << i % 2 : y === HEX ? 1 << HEXDIR[i][d] : y === PRISM ? (i > 1 && d === 1 ? 4 : 1) : 8;
          if (this.depth(id, D) > 1) deep |= ax;
          else if (this.curve.size && ax < 8 && this.on(id, D)) {
            let h = 0;
            for (let e = d; e < c.length; e += c.length === 4 ? 2 : 1) {
              const a = c[e],
                b = c[(e + 1) % c.length];
              if (this.curve.has(pair(a, b))) h = Math.max(h, Math.hypot(...this.bulge(a, b)));
            }
            if (h > 0 && h > 0.15 * this.height(v, c)) bent |= ax;
          }
        }
      }
      if (deep && (!directional || deep & 8)) return 0;
      const ax = deep | bent;
      if (!ax) return -1;
      if (y === QUAD) return ax === 3 ? 0 : ax;
      if (y === PRISM) return ax === 5 ? 0 : ax === 1 ? 1 : 3;
      return ax === 7 ? 0 : ax & 1 ? 1 : ax & 2 ? 2 : 3; // two axes: one now, the other when the pieces are looked at
    }
    // distance from the middle of side c of a cell to the middle of its other corners
    height(v, c) {
      const X = this.X,
        a = [0, 0, 0],
        b = [0, 0, 0],
        n = v.length - c.length;
      for (const q of v) {
        const s = c.includes(q);
        for (let k = 0; k < 3; k++) (s ? a : b)[k] += X[3 * q + k] / (s ? c.length : n);
      }
      return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    }
    /* Apply a request per mesh cell: -1 may be merged with its siblings, 0 leave alone, 1 + how to split (how as in split()).
       Then split or keep more cells until neighbours differ by one split at most. Returns the cell count; undo() takes it all back. */
    change(ops, directional) {
      const { leaf, idx, adj } = this,
        from = new Map(), // new piece -> mesh cell it came from
        merged = new Set(),
        splits = [],
        ask = new Map();
      for (let c = 0; c < leaf.length; c++) if (ops[c] < 0 && this.cp[leaf[c]] >= 0) ask.set(this.cp[leaf[c]], (ask.get(this.cp[leaf[c]]) || 0) + 1);
      for (const [p, n] of ask) {
        const K = this.ck[p];
        if (n !== K.length || K.some(k => this.cz[k] !== this.cz[K[0]])) continue;
        this.cz[p] = this.cz[K[0]];
        this.ck[p] = null;
        merged.add(p);
      }
      this.refresh();
      let count = leaf.length;
      for (const p of merged) count -= this.sk[p].length - 1;
      const Q = [...merged],
        leaves = t => (this.ck[t] ? this.ck[t].flatMap(leaves) : [t]),
        touch = c => {
          Q.push(...leaves(leaf[c]));
          for (let k = adj.ia[c]; k < adj.ia[c + 1]; k++) {
            const t = leaf[adj.ja[k]],
              p = this.cp[t];
            if (p >= 0 && merged.has(p)) Q.push(p);
            else Q.push(...leaves(t));
          }
        },
        cut = (t, how) => {
          if (!this.split(t, how)) return;
          const c = from.has(t) ? from.get(t) : idx[t];
          for (const k of this.ck[t]) {
            from.set(k, c);
            Q.push(k);
          }
          splits.push(t);
          count += this.ck[t].length - 1;
          touch(c);
        };
      for (let c = 0; c < leaf.length; c++) if (ops[c] > 0 && this.isLeaf(leaf[c])) cut(leaf[c], ops[c] - 1);
      while (Q.length) {
        const t = Q.pop();
        if (!this.isLeaf(t)) continue;
        const how = this.lagging(t, directional);
        if (how < 0) continue;
        if (merged.has(t)) {
          merged.delete(t);
          this.ck[t] = this.sk[t];
          this.announce(t, this.sh[t]);
          count += this.ck[t].length - 1;
          for (const k of this.ck[t]) {
            Q.push(k);
            touch(idx[k]);
          }
        } else cut(t, how);
      }
      this.last = { merged, splits };
      return count;
    }
    // forget every split at once
    reset() {
      const all = [];
      for (let t = 0; t < this.ck.length; t++)
        if (this.ck[t]) {
          this.ck[t] = null;
          all.push(t);
        }
      this.refresh();
      this.last = { merged: new Set(all), splits: [] };
      return this.nRoot;
    }
    undo() {
      const { merged, splits } = this.last;
      for (let i = splits.length - 1; i >= 0; i--) this.ck[splits[i]] = null;
      for (const p of merged) this.ck[p] = this.sk[p];
    }
    // build the mesh of the current leaves; the result knows where each cell and face came from
    make() {
      const { F, dim, mesh: M } = this,
        leaves = [],
        walk = t => {
          if (this.ck[t]) for (const k of this.ck[t]) walk(k);
          else leaves.push(t);
        };
      for (let c = 0; c < this.nRoot; c++) walk(c);
      const n = leaves.length,
        hash = new KeyMap(1 << Math.ceil(Math.log2(M.nf * 2.5 * Math.max(1, n / M.nc) + 64))),
        own = [],
        nei = [],
        cs = [],
        kind = []; // -1 inside, -2 - p periodic pair p, otherwise the boundary zone
      let i = 0,
        root = 0;
      const visit = c => {
        key(c);
        const a = ka,
          b = kb,
          d = kc,
          id = F.map.get(a, b, d);
        let z = -1;
        if (id >= 0) {
          const K = this.on(id, 0) ? F.k0[id] : this.on(id, 1) ? F.k1[id] : null;
          if (K) {
            for (const k of K) visit(F.c[k]);
            return;
          }
          const t = F.tag[id];
          if (t && t.per) {
            z = -2 - t.p;
            if (t.side) c = c.map(v => this.inv[t.p].get(v));
          } else if (t) z = t.two ? t.two.find(q => q.c === root).z : t.z;
        }
        if (z >= 0) {
          own.push(i);
          nei.push(-1);
          cs.push(c);
          kind.push(z);
          return;
        }
        if (z < -1) key(c);
        else ((ka = a), (kb = b), (kc = d));
        const q = hash.get(ka, kb, kc);
        if (q < 0) {
          hash.set(ka, kb, kc, own.length);
          own.push(i);
          nei.push(-1);
          cs.push(c);
          kind.push(z);
        } else if (nei[q] < 0) nei[q] = i;
        else throw Error('Mesh adaption lost track of a face. The mesh was left as it was.');
      };
      for (i = 0; i < n; i++) {
        root = this.cr[leaves[i]];
        for (const c of this.faces(leaves[i])) visit(c);
      }
      const nf = own.length;
      for (let f = 0; f < nf; f++) if (kind[f] < 0 && nei[f] < 0) throw Error('Mesh adaption left a gap between cells. The mesh was left as it was.');
      // cell order: breadth first from the first boundary, so neighbours sit close together in memory
      const order = bandwidth(n, own, nei, kind.indexOf(0) >= 0 ? own[kind.indexOf(0)] : 0),
        nz = this.zones.length,
        np = this.per.length,
        bins = Array.from({ length: 1 + np + nz }, () => []);
      for (let f = 0; f < nf; f++) bins[kind[f] === -1 ? 0 : kind[f] < -1 ? -1 - kind[f] : 1 + np + kind[f]].push(f);
      const perm = bins.flat(),
        X = this.X,
        used = new Uint8Array(this.nX);
      for (const c of cs) for (const v of c) used[v] = 1;
      // outward from the owner, and in 3D with every point that hangs on an edge
      const centre = t => {
          const v = this.cv[t],
            s = [0, 0, 0];
          for (const q of v) for (let k = 0; k < 3; k++) s[k] += X[3 * q + k] / v.length;
          return s;
        },
        along = (a, b, out) => {
          const m = this.mids.get(pair(a, b));
          if (m === undefined || !used[m]) return;
          along(a, m, out);
          out.push(m);
          along(m, b, out);
        },
        n2m = new Int32Array(this.nX).fill(-1),
        list = [],
        off = new Int32Array(nf + 1),
        nodes = [];
      let nn = 0;
      for (let q = 0; q < nf; q++) {
        const f = perm[q],
          o = centre(leaves[own[f]]);
        let c = cs[f],
          out;
        if (dim === 2) {
          const [a, b] = c,
            s = (X[3 * b + 1] - X[3 * a + 1]) * (0.5 * (X[3 * a] + X[3 * b]) - o[0]) - (X[3 * b] - X[3 * a]) * (0.5 * (X[3 * a + 1] + X[3 * b + 1]) - o[1]);
          out = s < 0 ? [b, a] : c;
        } else {
          const nv = c.length,
            P = v => [X[3 * v], X[3 * v + 1], X[3 * v + 2]],
            A = P(c[0]);
          let N = [0, 0, 0];
          for (let j = 1; j + 1 < nv; j++) {
            const B = P(c[j]).map((x, k) => x - A[k]),
              D = P(c[j + 1]).map((x, k) => x - A[k]);
            N = [N[0] + B[1] * D[2] - B[2] * D[1], N[1] + B[2] * D[0] - B[0] * D[2], N[2] + B[0] * D[1] - B[1] * D[0]];
          }
          if (N[0] * (A[0] - o[0]) + N[1] * (A[1] - o[1]) + N[2] * (A[2] - o[2]) < 0) c = c.slice().reverse();
          out = [];
          for (let j = 0; j < nv; j++) {
            out.push(c[j]);
            along(c[j], c[(j + 1) % nv], out);
          }
        }
        for (const v of out) {
          if (n2m[v] < 0) {
            n2m[v] = nn++;
            nodes.push(X[3 * v], X[3 * v + 1], X[3 * v + 2]);
          }
          list.push(n2m[v]);
        }
        off[q + 1] = list.length;
      }
      const nInt = bins.slice(0, 1 + np).reduce((s, b) => s + b.length, 0),
        mesh = {
          dim,
          nodes: Float64Array.from(nodes),
          fOff: off,
          fN: Int32Array.from(list),
          owner: Int32Array.from(perm, f => order[own[f]]),
          neigh: Int32Array.from(perm, f => (nei[f] < 0 ? -1 : order[nei[f]])),
          nInt,
          nf,
          nc: n,
          zones: [],
          cellZone: new Int32Array(n),
          cellZones: M.cellZones.map(z => ({ ...z }))
        };
      for (const k in M) if (!(k in mesh) && k !== 'adapt' && k !== 'per' && !ArrayBuffer.isView(M[k]) && !Array.isArray(M[k])) mesh[k] = M[k];
      let at = nInt;
      this.zones.forEach((z, q) => {
        const now = M.zones.find(x => x.name === z.name) || z;
        mesh.zones.push({ ...now, start: at, count: bins[1 + np + q].length });
        at += bins[1 + np + q].length;
      });
      if (np) {
        let st = bins[0].length;
        mesh.per = this.per.map((p, q) => {
          const r = { start: st, count: bins[1 + q].length, T: ((M.per || [])[q] || p).T.slice() };
          st += r.count;
          return r;
        });
      }
      const leaf = new Int32Array(n),
        idx = new Int32Array(this.ct.length).fill(-1);
      leaves.forEach((t, q) => {
        leaf[order[q]] = t;
        idx[t] = order[q];
        mesh.cellZone[order[q]] = this.cz[t];
      });
      // where everything came from
      const map = this.trace(leaf, perm, cs, kind);
      const nh = new KeyMap(1 << Math.ceil(Math.log2(2 * nf + 16)));
      for (let q = 0; q < nf; q++) {
        key(cs[perm[q]]);
        if (nh.get(ka, kb, kc) < 0) nh.set(ka, kb, kc, q);
      }
      Object.assign(this, { leaf, idx, n2m, hash: nh, mesh, adj: null, map });
      mesh.adapt = this;
      return mesh;
    }
    /* For every new cell and face, the old ones it replaces.
       cell[c]: old cell (same place or the one it was cut from), or -1 with the list of old cells in parts.get(c).
       face[f]: old face it is, or is a piece of, or -1; joined.get(f): old faces it was merged from. */
    trace(leaf, perm, cs, kind) {
      const { F, hash, idx: old } = this,
        n = leaf.length,
        cell = new Int32Array(n),
        parts = new Map(),
        was = t => (t < old.length ? old[t] : -1),
        below = t => {
          const out = [];
          for (const k of this.sk[t] || []) {
            if (was(k) >= 0) out.push(was(k));
            else out.push(...below(k));
          }
          return out;
        };
      for (let c = 0; c < n; c++) {
        let t = leaf[c];
        while (t >= 0 && was(t) < 0) t = this.cp[t];
        cell[c] = t >= 0 ? was(t) : -1;
        if (t < 0) parts.set(c, below(leaf[c]));
      }
      const face = new Int32Array(perm.length),
        joined = new Map(),
        look = c => (key(c), hash.get(ka, kb, kc)),
        up = id => {
          for (const p of F.up[id] || []) {
            const f = look(F.c[p]);
            if (f >= 0) return f;
            const g = up(p);
            if (g >= 0) return g;
          }
          return -1;
        },
        down = id => {
          let best = null;
          for (const K of [F.k0[id], F.k1[id]]) {
            if (!K) continue;
            const L = [];
            let ok = true;
            for (const k of K) {
              const f = look(F.c[k]),
                S = f >= 0 ? [f] : down(k);
              if (!S) {
                ok = false;
                break;
              }
              L.push(...S);
            }
            if (ok && (!best || L.length > best.length)) best = L;
          }
          return best;
        };
      for (let q = 0; q < perm.length; q++) {
        const c = cs[perm[q]];
        let f = look(c);
        if (f < 0) {
          const id = this.find(c);
          if (id >= 0) {
            f = up(id);
            if (f < 0) {
              const L = down(id);
              if (L) joined.set(q, L);
            }
          }
        }
        face[q] = f;
      }
      return { cell, parts, face, joined };
    }
  }
  // breadth-first cell order (Cuthill-McKee); returns old index -> new index
  function bandwidth(n, own, nei, seed) {
    const ia = new Int32Array(n + 1);
    for (let f = 0; f < own.length; f++)
      if (nei[f] >= 0) {
        ia[own[f] + 1]++;
        ia[nei[f] + 1]++;
      }
    for (let c = 0; c < n; c++) ia[c + 1] += ia[c];
    const ja = new Int32Array(ia[n]),
      q = ia.slice();
    for (let f = 0; f < own.length; f++)
      if (nei[f] >= 0) {
        ja[q[own[f]]++] = nei[f];
        ja[q[nei[f]]++] = own[f];
      }
    const id = new Int32Array(n).fill(-1),
      Q = new Int32Array(n);
    let head = 0,
      tail = 0;
    for (let s = -1; s < n; s++) {
      const c0 = s < 0 ? seed : s;
      if (id[c0] >= 0) continue;
      id[c0] = tail;
      Q[tail++] = c0;
      while (head < tail) {
        const c = Q[head++];
        for (let k = ia[c]; k < ia[c + 1]; k++)
          if (id[ja[k]] < 0) {
            id[ja[k]] = tail;
            Q[tail++] = ja[k];
          }
      }
    }
    return id;
  }
  // corner loop of a 2D cell from its edges
  function ring2(E) {
    const nx = new Map();
    for (const [a, b] of E) {
      (nx.get(a) || nx.set(a, []).get(a)).push(b);
      (nx.get(b) || nx.set(b, []).get(b)).push(a);
    }
    const out = [E[0][0]];
    let prev = -1,
      cur = E[0][0];
    for (let k = 1; k < E.length; k++) {
      const n = nx.get(cur),
        go = n[0] !== prev ? n[0] : n[1];
      prev = cur;
      cur = go;
      out.push(cur);
    }
    return out;
  }
  // recognise a solid cell from the corner lists of its faces, and put its corners in standard order
  function shape(L) {
    const quads = L.filter(f => f.length === 4),
      tris = L.filter(f => f.length === 3),
      nx = new Map();
    for (const f of L) f.forEach((a, i) => (nx.get(a) || nx.set(a, new Set()).get(a)).add(f[(i + 1) % f.length]).add(f[(i + f.length - 1) % f.length]));
    const V = [...nx.keys()],
      up = f => f.map(a => [...nx.get(a)].filter(b => !f.includes(b))),
      ok = u => u.every(x => x.length === 1) && new Set(u.flat()).size === u.length;
    if (quads.length + tris.length === L.length) {
      if (quads.length === 6 && !tris.length && V.length === 8) {
        const u = up(quads[0]);
        if (ok(u)) return [HEX, quads[0].concat(u.flat())];
      }
      if (quads.length === 3 && tris.length === 2 && V.length === 6) {
        const u = up(tris[0]);
        if (ok(u)) return [PRISM, tris[0].concat(u.flat())];
      }
      if (quads.length === 1 && tris.length === 4 && V.length === 5) return [PYR, quads[0].concat(V.filter(v => !quads[0].includes(v)))];
      if (!quads.length && tris.length === 4 && V.length === 4) return [TET, tris[0].concat(V.filter(v => !tris[0].includes(v)))];
    }
    return [POLY, V];
  }

  /* ---------- carrying a solution to the new mesh ----------
     Cut cells take the old value plus its slope, shifted so that the pieces together hold exactly what the old cell held.
     Merged cells take the mean of the old ones. Mass, momentum and heat are the quantities kept, so those use density as a weight.
     Fluxes through a cut face are shared out by area; new faces inside a cut cell get the flux that keeps every piece in balance. */
  // what the solver works out for itself again
  const REDO = new Set(
    'm g gr s_ mat a ap ia ja cf cfl pO pN M pS pV amg amgT ilu ub vb wb zero diag dp wd bu bv bw bb pc DU DC Su Sp Sr sx sy sz du dv dw gam md uf rf rP rN rPx rPy rPz rNx rNy rNz dx dy dz gD fw Sm ubar obar kind bz fix zb ex zsrc box polys old old2 mean q2 tgb sgb pin Gk cn hist moni last'.split(' ')
  );
  ['ub', 'vb', 'wb'].forEach(k => REDO.delete(k));
  const isF = v => v instanceof Float64Array || v instanceof Float32Array;
  // visit every array of the given length kept on an object, also one or two levels down
  function arraysOf(o, len, fn, path = [], depth = 0) {
    for (const k of Object.keys(o)) {
      if (!depth && REDO.has(k)) continue;
      const v = o[k];
      if (isF(v)) {
        if (v.length === len) fn(path.concat(k), v);
      } else if (depth < 3 && v && typeof v === 'object' && !ArrayBuffer.isView(v) && !(v instanceof Map) && !(v instanceof Set) && !(v instanceof MR.AMG) && !(Array.isArray(v) && v.length > 64)) arraysOf(v, len, fn, path.concat(k), depth + 1);
    }
  }
  const reach = (o, path) => path.reduce((x, k) => (x == null ? x : x[k]), o);
  function place(o, path, v) {
    const p = reach(o, path.slice(0, -1)),
      k = path[path.length - 1];
    if (!p) return;
    if (isF(p[k]) && p[k].length === v.length) p[k].set(v);
    else p[k] = v;
  }

  // everything about how cells and faces of mesh B (new) relate to those of solver A (old)
  function relation(A, m, g) {
    const { cell, parts, face, joined } = m.adapt.map,
      kids = new Map(),
      nc = m.nc,
      n0 = new Int32Array(A.m.nc);
    for (let c = 0; c < nc; c++) if (cell[c] >= 0) n0[cell[c]]++;
    for (let c = 0; c < nc; c++) if (cell[c] >= 0 && n0[cell[c]] > 1) (kids.get(cell[c]) || kids.set(cell[c], []).get(cell[c])).push(c);
    return { cell, parts, face, joined, kids, V: g.V };
  }
  /* one cell array across. w: weight per new cell; w0: weight per old cell; G: slope or null */
  function carry(R, A, g, phi, G, w, w0) {
    const { cell, parts, kids } = R,
      out = new Float64Array(cell.length),
      g0 = A.g;
    for (let c = 0; c < cell.length; c++) {
      const p = cell[c];
      if (p >= 0) out[c] = phi[p];
    }
    if (G)
      for (const [p, L] of kids) {
        let s = 0,
          W = 0;
        for (const c of L) {
          out[c] = phi[p] + G[3 * p] * (g.cx[c] - g0.cx[p]) + G[3 * p + 1] * (g.cy[c] - g0.cy[p]) + G[3 * p + 2] * (g.cz[c] - g0.cz[p]);
          s += w[c] * out[c];
          W += w[c];
        }
        const e = phi[p] - s / W;
        for (const c of L) out[c] += e;
      }
    for (const [c, L] of parts) {
      let s = 0,
        W = 0;
      for (const p of L) {
        s += w0[p] * phi[p];
        W += w0[p];
      }
      out[c] = s / W;
    }
    return out;
  }
  // a flux through every face; faces that did not exist come back as NaN
  function carryFlux(R, S0, S1, a0) {
    const { face, joined } = R,
      n = face.length,
      out = new Float64Array(n).fill(NaN),
      sum = new Float64Array(a0.length),
      rat = new Float64Array(n),
      dotS = (q, f) => S1[0][q] * S0[0][f] + S1[1][q] * S0[1][f] + S1[2][q] * S0[2][f];
    for (let q = 0; q < n; q++) {
      const f = face[q];
      if (f < 0 || f >= a0.length) continue;
      const L = S0[0][f] ** 2 + S0[1][f] ** 2 + S0[2][f] ** 2;
      rat[q] = L > 0 ? dotS(q, f) / L : 0;
      sum[f] += Math.abs(rat[q]);
    }
    for (let q = 0; q < n; q++) {
      const f = face[q];
      if (f >= 0 && f < a0.length) out[q] = sum[f] > 0 ? (a0[f] * rat[q]) / sum[f] : 0;
    }
    for (const [q, L] of joined) {
      if (L.some(f => f >= a0.length)) continue;
      out[q] = L.reduce((s, f) => s + (dotS(q, f) >= 0 ? a0[f] : -a0[f]), 0);
    }
    return out;
  }
  /* New faces lie inside cut cells. Start from the interpolated velocity, then add the smallest correction that leaves every
     piece with its fair share of whatever imbalance the old cell had. */
  function settle(R, m, S, md) {
    const { cell, kids, V } = R,
      inside = new Map();
    for (let q = 0; q < m.nInt; q++) {
      const p = cell[m.owner[q]];
      if (Number.isNaN(md[q])) {
        const P = m.owner[q],
          N = m.neigh[q],
          a = S.fw[q],
          b = 1 - a,
          r = a * S.rho[P] + b * S.rho[N];
        md[q] = r * ((a * S.u[P] + b * S.u[N]) * S.g.Sx[q] + (a * S.v[P] + b * S.v[N]) * S.g.Sy[q] + (a * S.w[P] + b * S.w[N]) * S.g.Sz[q]);
        (inside.get(p) || inside.set(p, []).get(p)).push(q);
      }
    }
    const net = new Float64Array(m.nc);
    for (let q = 0; q < m.nf; q++) {
      if (Number.isNaN(md[q])) md[q] = 0;
      net[m.owner[q]] += md[q];
      if (q < m.nInt) net[m.neigh[q]] -= md[q];
    }
    for (const [p, F] of inside) {
      const L = kids.get(p);
      if (!L) continue;
      const n = L.length,
        at = new Map(L.map((c, i) => [c, i])),
        r = new Float64Array(n),
        x = new Float64Array(n),
        d = new Float64Array(n),
        y = new Float64Array(n),
        E = [];
      let tot = 0,
        W = 0;
      for (const c of L) {
        tot += net[c];
        W += V[c];
      }
      L.forEach((c, i) => (r[i] = (tot * V[c]) / W - net[c]));
      for (const q of F) {
        const i = at.get(m.owner[q]),
          j = at.get(m.neigh[q]);
        if (i !== undefined && j !== undefined) E.push([i, j, S.gD[q], q]);
      }
      // conjugate gradients on a handful of unknowns: sum over faces of k (x_i - x_j) = r_i
      d.set(r);
      let rr = r.reduce((s, v) => s + v * v, 0);
      const stop = 1e-28 * rr + 1e-300;
      for (let it = 0; it < 3 * n && rr > stop; it++) {
        y.fill(0);
        for (const [i, j, k] of E) {
          const t = k * (d[i] - d[j]);
          y[i] += t;
          y[j] -= t;
        }
        let dy = 0;
        for (let i = 0; i < n; i++) dy += d[i] * y[i];
        if (!(dy > 0)) break;
        const al = rr / dy;
        let nn = 0;
        for (let i = 0; i < n; i++) {
          x[i] += al * d[i];
          r[i] -= al * y[i];
          nn += r[i] * r[i];
        }
        for (let i = 0; i < n; i++) d[i] = r[i] + (nn / rr) * d[i];
        rr = nn;
      }
      for (const [i, j, k, q] of E) md[q] += k * (x[i] - x[j]);
    }
    return md;
  }

  /* Move a running solver onto the mesh m that its tree just made. The solver object stays the same one, so whoever holds it
     carries on; its arrays are new. */
  function moveSolver(S, m) {
    const nc0 = S.m.nc,
      nb0 = S.nb,
      nInt0 = S.m.nInt,
      P = MR.Solver.prototype,
      potential = P.potential;
    let N;
    P.potential = () => {}; // the start-up guess would be thrown away
    try {
      N = new MR.Solver(m, S.s_);
    } finally {
      P.potential = potential;
    }
    const g = N.g,
      R = relation(S, m, g),
      comp = S.comp,
      V0 = S.g.V;
    // boundary value to go with a cell array: the solver's own, or the value of the cell beside it
    const edge = (name, phi, src) => {
      const b = src && src[name + 'b'];
      if (isF(b) && b.length === nb0) return b;
      const o = new Float64Array(nb0);
      for (let i = 0; i < nb0; i++) o[i] = phi[S.m.owner[i + nInt0]];
      return o;
    };
    const FREE = new Set(['u', 'v', 'w', 'p', 'T', 'rho']),
      slope = (name, phi, b) => S.grad('_ad', phi, b, FREE.has(name) ? comp : 2),
      BY_MASS = new Set(['u', 'v', 'w', 'T', 'k', 'e', 'nt', 's']);
    // density first: it weighs the rest
    const rho = carry(R, S, g, S.rho, slope('rho', S.rho, S.rhob), g.V, V0),
      mass = rho.map((r, c) => r * g.V[c]),
      mass0 = S.rho.map((r, c) => r * V0[c]);
    const jobs = [],
      face = [];
    arraysOf(S, nc0, (path, phi) => {
      const name = path[path.length - 1],
        top = path.length === 1;
      if (top && name === 'rho') return;
      const byMass = top && (BY_MASS.has(name) || /^Y_/.test(name));
      jobs.push([path, carry(R, S, g, phi, slope(top ? name : '', phi, edge(name, phi, reach(S, path.slice(0, -1)))), byMass ? mass : g.V, byMass ? mass0 : V0)]);
    });
    if (nb0 !== nc0)
      arraysOf(S, nb0, (path, a) => {
        if (path.length === 1 && /^(yp|utau|q|mw|gamb|rhob|mub)$/.test(path[0]) === false && !/b$/.test(path[0])) return;
        const out = new Float64Array(m.nf - m.nInt);
        for (let q = m.nInt; q < m.nf; q++) {
          const f = R.face[q],
            J = R.joined.get(q);
          if (f >= nInt0) out[q - m.nInt] = a[f - nInt0];
          else if (J) {
            let s = 0,
              A = 0;
            for (const h of J)
              if (h >= nInt0) {
                s += S.Sm[h] * a[h - nInt0];
                A += S.Sm[h];
              }
            out[q - m.nInt] = A ? s / A : 0;
          }
        }
        face.push([path, out]);
      });
    // earlier time levels and running averages
    const levels = {};
    for (const k of ['old', 'old2', 'mean']) {
      const o = S[k];
      if (!o) {
        levels[k] = o;
        continue;
      }
      const L = (levels[k] = {}),
        r0 = o.rho || S.rho,
        r1 = o.rho ? carry(R, S, g, o.rho, slope('rho', o.rho, S.rhob), g.V, V0) : rho,
        w = r1.map((r, c) => r * g.V[c]),
        w0 = r0.map((r, c) => r * V0[c]);
      for (const f of Object.keys(o)) {
        const a = o[f];
        if (f === 'rho') L.rho = r1;
        else if (isF(a) && a.length === nc0) L[f] = carry(R, S, g, a, slope(f, a, edge(f, a, S)), BY_MASS.has(f) || /^Y_/.test(f) ? w : g.V, BY_MASS.has(f) || /^Y_/.test(f) ? w0 : V0);
        else if (!isF(a)) L[f] = a;
      }
    }
    const S0 = [S.g.Sx, S.g.Sy, S.g.Sz],
      S1 = [g.Sx, g.Sy, g.Sz],
      flux = carryFlux(R, S0, S1, S.md),
      ufOld = {};
    for (const k of ['old', 'old2']) if (S[k] && S[k].uf) ufOld[k] = carryFlux(R, S0, S1, S[k].uf);
    // hand over
    const keep = {
      time: S.time, iter: S.iter, step: S.step, hist: S.hist, rhoOp: S.rhoOp, rhoAuto: S.rhoAuto, have: S.have, box: S.box, stiff: N.stiff,
      levels: S.levels, dtNow: S.dtNow, dtWas: S.dtWas, mass0: S.mass0, Uref: S.Uref
    };
    for (const k of Object.keys(S)) if (!(k in N) && (REDO.has(k) || (S[k] && typeof S[k] === 'object'))) delete S[k];
    Object.assign(S, N);
    for (const [path, v] of jobs) place(S, path, v);
    for (const [path, v] of face) place(S, path, v);
    S.rho.set(rho);
    Object.assign(S, levels, keep);
    if (!S.box) delete S.box;
    const r = S.rho.slice();
    S.props(1, true);
    if (comp) S.rho.set(r);
    settle(R, m, S, flux);
    S.md.set(flux);
    S.applyBC();
    const nInt = m.nInt;
    const nf = m.nf;
    if (!S.ubar || S.ubar.length !== nf) S.ubar = new Float64Array(nf);
    if (S.uf.length !== nf) S.uf = new Float64Array(nf);
    // plain interpolated face flux on the new mesh; on the boundary, the flux of the cell velocity
    const bar = (o, q) => {
      const c = m.owner[q];
      if (q >= nInt) return o.u[c] * g.Sx[q] + o.v[c] * g.Sy[q] + o.w[c] * g.Sz[q];
      const n = m.neigh[q],
        a = S.fw[q],
        b = 1 - a;
      return (a * o.u[c] + b * o.u[n]) * g.Sx[q] + (a * o.v[c] + b * o.v[n]) * g.Sy[q] + (a * o.w[c] + b * o.w[n]) * g.Sz[q];
    };
    for (let q = 0; q < nf; q++) {
      S.rf[q] = q < nInt ? S.fw[q] * S.rho[m.owner[q]] + (1 - S.fw[q]) * S.rho[m.neigh[q]] : S.rhob[q - nInt];
      S.ubar[q] = bar(S, q);
      S.uf[q] = q < nInt ? S.md[q] / S.rf[q] : S.ubar[q];
    }
    for (const k of ['old', 'old2'])
      if (S[k]) {
        const L = new Float64Array(nf),
          B = new Float64Array(nf);
        for (let q = 0; q < nf; q++) {
          B[q] = bar(S[k], q);
          L[q] = q >= nInt || !ufOld[k] || Number.isNaN(ufOld[k][q]) ? B[q] : ufOld[k][q];
        }
        S[k].uf = L;
        S[k].ubar = B;
      }
    S.inited = true;
    for (const x of MR.ext || []) if (x.remeshed && (!x.active || x.active(S))) x.remeshed(S, R);
    return R;
  }

  MR.AdaptTree = Tree;
  Object.assign(Tree, { KeyMap, TRI, QUAD, PGON, HEX, PRISM, PYR, TET, POLY });
  Object.assign(Tree, { moveSolver, arraysOf });

  /* ================= commands for the app =================
     options: by        what asks for smaller cells: gradient, curvature, value, yplus, region, boundary
              field     the quantity (gradient, curvature, value); lo, hi its range (value)
              share     percent of the cells to split, those with the largest change; merge: percent to merge back, those with the smallest
              limit     y+ above which wall cells are split; expr a condition on x, y, z; zone and layers for cells beside a boundary
              level     how often a cell may be split; most the largest number of cells */
  const OPTIONS = { by: 'gradient', field: 'velocity-magnitude', share: 10, merge: 0, limit: 5, expr: '', zone: '', layers: 2, level: 2, most: 100000 };
  MR.adaptDefaults = () => ({ ...OPTIONS });
  const num = (v, d) => (v === '' || v === undefined || v === null || !isFinite(+v) ? d : +v);
  function wishes(ctx, o) {
    const S = ctx.S,
      m = S ? S.m : ctx.mesh;
    if (!m) throw Error('Build a mesh first.');
    if (m.pairs && m.pairs.length) throw Error('Mesh adaption does not work with solid parts yet.');
    if (S && S.ale) throw Error('Mesh adaption does not work while the mesh moves. Switch the dynamic mesh off first.');
    const { nc, nInt, nf, owner, neigh } = m,
      v = new Float64Array(nc),
      by = o.by;
    let ranked = false;
    if (by === 'region' || by === 'boundary') {
      if (by === 'region') {
        if (!String(o.expr).trim()) throw Error('Say where to split cells, for example x > 0.2 && x < 0.5.');
        const E = MR.expr(o.expr),
          g = S ? S.g : MR.geometry(m);
        for (let c = 0; c < nc; c++) v[c] = E({ x: g.cx[c], y: g.cy[c], z: g.cz[c], t: 0 }) ? 1 : 0;
      } else {
        const z = m.zones.find(z => z.name === o.zone);
        if (!z) throw Error('Choose the boundary whose cells should be split.');
        for (let f = z.start; f < z.start + z.count; f++) v[owner[f]] = 1;
        for (let k = 1; k < Math.max(1, num(o.layers, 2)); k++) {
          const w = v.slice();
          for (let f = 0; f < nInt; f++) if (w[owner[f]] || w[neigh[f]]) v[owner[f]] = v[neigh[f]] = 1;
        }
      }
    } else {
      if (!S || !S.inited || !S.iter) throw Error('Run the case first. The solution shows where smaller cells are needed.');
      if (by === 'yplus') {
        const lim = Math.max(num(o.limit, 5), 1e-9);
        if (!S.turb) throw Error('Wall y+ needs a turbulence model.');
        for (let f = nInt; f < nf; f++) if (S.kind[f - nInt] === MR.KIND.wall && S.yp[f - nInt] > lim) v[owner[f]] = 1;
      } else {
        const F = S.field(o.field).c;
        if (by === 'value') {
          const lo = num(o.lo, -Infinity),
            hi = num(o.hi, Infinity);
          for (let c = 0; c < nc; c++) v[c] = F[c] >= lo && F[c] <= hi ? 1 : 0;
        } else {
          ranked = true;
          for (let f = 0; f < nInt; f++) {
            const P = owner[f],
              N = neigh[f],
              d = F[N] - F[P];
            if (by === 'curvature') {
              v[P] += d;
              v[N] -= d;
            } else {
              v[P] = Math.max(v[P], Math.abs(d));
              v[N] = Math.max(v[N], Math.abs(d));
            }
          }
          if (by === 'curvature') for (let c = 0; c < nc; c++) v[c] = Math.abs(v[c]);
        }
      }
    }
    const T = m.adapt || new Tree(m);
    T.sync();
    const ops = new Int8Array(nc),
      deep = c => T.cl[T.leaf[c]],
      level = Math.max(1, Math.min(6, Math.round(num(o.level, 2))));
    let split = 0,
      merge = 0;
    if (ranked) {
      const rank = Array.from({ length: nc }, (_, c) => c).sort((a, b) => v[b] - v[a]),
        want = Math.round((nc * Math.min(100, Math.max(0, num(o.share, 10)))) / 100),
        back = Math.round((nc * Math.min(100, Math.max(0, num(o.merge, 0)))) / 100);
      for (let i = 0; i < want && i < nc; i++) if (v[rank[i]] > 0 && deep(rank[i]) < level) (ops[rank[i]] = 1), split++;
      for (let i = nc - 1; i >= nc - back && i >= 0; i--) if (!ops[rank[i]] && deep(rank[i]) > 0) (ops[rank[i]] = -1), merge++;
    } else for (let c = 0; c < nc; c++) if (v[c] && deep(c) < level) (ops[c] = 1), split++;
    const more = m.dim === 2 ? 3 : 7;
    return { S, m, T, ops, split, merge, nc, after: nc + more * split - Math.floor((merge * more) / (more + 1)) };
  }
  Object.assign((MR.commands = MR.commands || {}), {
    'adapt.mark'(ctx, o = {}) {
      const w = wishes(ctx, { ...OPTIONS, ...o });
      return { cells: w.nc, split: w.split, merge: w.merge, after: w.after };
    },
    'adapt.run'(ctx, o = {}) {
      o = { ...OPTIONS, ...o };
      const w = wishes(ctx, o),
        most = Math.max(100, num(o.most, 100000));
      if (!w.split && !w.merge) return { cells: w.nc, before: w.nc, split: 0, merge: 0 };
      if (w.after > most) throw Error('That would make about ' + w.after.toLocaleString('en-US') + ' cells, more than the limit of ' + most.toLocaleString('en-US') + '. Split fewer cells or raise the limit.');
      w.T.change(w.ops, false);
      const m = w.T.make();
      if (w.S && w.S.inited) {
        moveSolver(w.S, m);
        ctx.setMesh(m, { state: w.S.state() });
      } else ctx.setMesh(m, {});
      return { cells: m.nc, before: w.nc, split: w.split, merge: w.merge };
    },
  });

  /* ================= on the page (the worker stops here) ================= */
  if (typeof document === 'undefined') return;
  const ui = { box: null, app: null, o: MR.adaptDefaults(), note: '', bad: '', busy: false, rounds: 3, its: 100 };
  const WHY = [
    ['gradient', 'Gradient'],
    ['curvature', 'Curvature'],
    ['value', 'Value Range'],
    ['yplus', 'Wall y+'],
    ['region', 'Region'],
    ['boundary', 'Boundary'],
  ];
  function fieldsNow() {
    const s = ui.app.setup;
    return MR.schema.fields.filter(f => {
      if (f.wall || /coordinate|volume$|^y-plus|^wall-|skin|heat-flux/.test(f.id)) return false;
      try {
        return !f.show || f.show(s, ui.app.geo);
      } catch (e) {
        return false;
      }
    });
  }
  async function go(what) {
    const { app } = ui,
      say = n => n.toLocaleString('en-US');
    ui.busy = true;
    ui.bad = ui.note = '';
    paint();
    try {
      if (what === 'mark') {
        const r = await app.call('adapt.mark', ui.o);
        ui.note = r.split || r.merge ? `${say(r.split)} cells would be split${r.merge ? ` and ${say(r.merge)} merged` : ''}: from ${say(r.cells)} to about ${say(r.after)}.` : 'No cell meets this criterion.';
      } else {
        const N = what === 'auto' ? Math.max(1, Math.round(num(ui.rounds, 3))) : 1;
        for (let k = 0; k < N; k++) {
          const r = await app.call('adapt.run', ui.o);
          ui.note = r.split || r.merge ? `The mesh went from ${say(r.before)} to ${say(r.cells)} cells. The solution was carried over.` : 'No cell meets this criterion, so the mesh is unchanged.';
          app.log('Mesh adaption: ' + ui.note, 'ok');
          paint();
          if (what !== 'auto') break;
          const d = await app.run({ iters: Math.max(1, Math.round(num(ui.its, 100))) });
          if (d && d.why !== 'finished' && d.why !== 'converged') break;
        }
      }
    } catch (e) {
      ui.bad = e.message;
    }
    ui.busy = false;
    paint();
  }
  function paint() {
    const { box, app, o } = ui;
    if (!box || !app || !app.setup || !app.geo) return;
    const { h } = app,
      row = (id, label, ctl, help) => h('div.row', {}, h('label', { for: id }, label), h('div.ctl', {}, ctl), ...(help ? [h('div.help', {}, help)] : [])),
      menu = (id, list, now, f) => {
        const s = h('select.in', { id, onchange: e => (f(e.target.value), paint()) }, ...list.map(q => h('option', { value: q[0] }, q[1])));
        s.value = now;
        return s;
      },
      box1 = (id, k, extra) => h('input.in', { id, value: String(o[k] ?? ''), autocomplete: 'off', spellcheck: 'false', onchange: e => ((o[k] = e.target.value.trim()), (ui.note = '')), ...extra }),
      steady = app.setup.general.time !== 'transient',
      ranked = o.by === 'gradient' || o.by === 'curvature',
      F = fieldsNow(),
      Z = app.geo.zones;
    if (!F.some(f => f.id === o.field) && F.length) o.field = F[0].id;
    if (!Z.some(z => z.name === o.zone) && Z.length) o.zone = (Z.find(z => z.type === 'wall') || Z[0]).name;
    const kids = [
      h('p.lead', {}, 'Splits cells where the solution needs finer ones and keeps the solution while doing so. Cells that were split can be merged back.'),
      row('ad-by', 'Refinement Criterion', menu('ad-by', WHY, o.by, v => ((o.by = v), (ui.note = '')))),
    ];
    if (ranked || o.by === 'value') kids.push(row('ad-f', 'Field', menu('ad-f', F.map(f => [f.id, f.label]), o.field, v => (o.field = v)))); // prettier-ignore
    if (ranked)
      kids.push(
        row('ad-s', 'Cells to Refine, %', box1('ad-s', 'share'), 'The share of all cells to split: those with the largest change to their neighbors.'),
        row('ad-m', 'Cells to Coarsen, %', box1('ad-m', 'merge'), 'Merges back earlier splits where the change is smallest.'),
      );
    if (o.by === 'value') kids.push(row('ad-lo', 'Minimum', box1('ad-lo', 'lo')), row('ad-hi', 'Maximum', box1('ad-hi', 'hi'), 'In SI units. Leave one empty for no limit.'));
    if (o.by === 'yplus') kids.push(row('ad-y', 'Maximum Allowed y+', box1('ad-y', 'limit'), 'Wall cells above this are split.'));
    if (o.by === 'region') kids.push(row('ad-x', 'Cells Where', box1('ad-x', 'expr', { placeholder: 'x > 0.2 && x < 0.5' }), 'A condition on x, y and z of the cell centers, in meters.'));
    if (o.by === 'boundary') kids.push(row('ad-z', 'Boundary', menu('ad-z', Z.map(z => [z.name, z.name]), o.zone, v => (o.zone = v))), row('ad-n', 'Cell Layers', box1('ad-n', 'layers'))); // prettier-ignore
    kids.push(
      row('ad-l', 'Maximum Refinement Level', box1('ad-l', 'level'), 'How often one cell may be split. Each split halves its size.'),
      row('ad-c', 'Maximum Number of Cells', box1('ad-c', 'most')),
      h('p.note', {}, app.geo.nc.toLocaleString('en-US') + ' cells now.'),
      h('div.btns', {}, h('button.btn.main', { type: 'button', disabled: ui.busy || app.running, onclick: () => go('adapt') }, 'Adapt'), h('button.btn', { type: 'button', disabled: ui.busy || app.running, onclick: () => go('mark') }, 'Mark')),
    );
    if (ui.bad) kids.push(h('p.issue', { role: 'alert' }, ui.bad));
    else if (ui.note) kids.push(h('p.note', { role: 'status' }, ui.note));
    if (steady && !['region', 'boundary'].includes(o.by))
      kids.push(
        h('h3', {}, 'Automatic Adaption'),
        row('ad-r', 'Number of Rounds', h('input.in', { id: 'ad-r', value: String(ui.rounds), onchange: e => (ui.rounds = e.target.value) })),
        row('ad-i', 'Iterations After Each', h('input.in', { id: 'ad-i', value: String(ui.its), onchange: e => (ui.its = e.target.value) })),
        h('div.btns', {}, h('button.btn', { type: 'button', disabled: ui.busy || app.running, onclick: () => go('auto') }, 'Adapt and Calculate')),
      );
    box.replaceChildren(...kids);
  }
  (MR.pageExt = MR.pageExt || []).push({
    id: 'adapt',
    panel: { group: 'mesh', title: 'Mesh adaption', alias: ['adapt', 'adaptive mesh refinement', 'AMR', 'adaptive refinement', 'gradient adaption', 'y+ adaption', 'refine mesh', 'coarsen', 'mark cells', 'region adaption', 'boundary adaption', 'isovalue adaption'] },
    mount(el, app) {
      ui.app = app;
      ui.box = el;
      paint();
    },
    unmount() {
      ui.box = null;
    },
  });
  (function join(k) {
    const app = MR.app;
    if (!app) return k < 600 ? setTimeout(join, 100, k + 1) : undefined;
    ui.app = app;
    for (const e of ['done', 'mesh', 'setup']) app.on(e, paint);
  })(0);
})(typeof globalThis !== 'undefined' ? globalThis : self);
