/* Rillwork mesher: builds and reads finite-volume meshes.
   Mesh object: { dim, nodes(3n), fOff, fN, owner, neigh, nInt, nf, nc, zones[], cellZone, cellZones[] }
   Interior faces come first, then boundary faces grouped by zone. neigh = -1 on the boundary. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const PI = Math.PI;

  /* ---------- 1D spacing ---------- */
  // n intervals on [a,b]; bias = largest/smallest cell; side: 'both' | 'start' | 'end' | 'none'
  function spacing(a, b, n, bias, side) {
    n = Math.max(1, Math.round(n));
    const out = [a];
    if (!bias || bias <= 1.0001 || side === 'none' || n < 2) {
      for (let i = 1; i <= n; i++) out.push(a + ((b - a) * i) / n);
      return out;
    }
    const w = [];
    for (let i = 0; i < n; i++) {
      let s = side === 'both' ? 1 - Math.abs((2 * (i + 0.5)) / n - 1) : side === 'start' ? i / (n - 1) : 1 - i / (n - 1);
      if (side === 'both') s = (s - 1 / n) / (1 - 1 / n || 1);
      w.push(Math.pow(bias, Math.max(0, Math.min(1, s))));
    }
    const sum = w.reduce((x, y) => x + y, 0);
    let c = 0;
    for (let i = 0; i < n; i++) {
      c += w[i];
      out.push(a + ((b - a) * c) / sum);
    }
    out[n] = b;
    return out;
  }
  const join = (...arrs) => arrs.reduce((p, q) => (p.length ? p.concat(q.slice(1)) : q.slice()), []);

  /* ---------- 2D assembly from polygons ---------- */
  function from2D(nodes2, cells, tag, opts = {}) {
    const N = nodes2.length,
      nodes = new Float64Array(3 * N);
    for (let i = 0; i < N; i++) {
      nodes[3 * i] = nodes2[i][0];
      nodes[3 * i + 1] = nodes2[i][1];
    }
    const map = new Map(),
      A = [],
      B = [],
      O = [],
      M = [];
    for (let c = 0; c < cells.length; c++) {
      const p = cells[c];
      for (let k = 0; k < p.length; k++) {
        const a = p[k],
          b = p[(k + 1) % p.length];
        if (a === b) continue;
        const key = a < b ? a * N + b : b * N + a,
          f = map.get(key);
        if (f === undefined) {
          map.set(key, A.length);
          A.push(a);
          B.push(b);
          O.push(c);
          M.push(-1);
        } else {
          if (M[f] >= 0) throw Error('Mesh error: an edge is shared by three cells.');
          M[f] = c;
        }
      }
    }
    const names = [],
      byZone = {},
      order = [];
    for (let f = 0; f < A.length; f++) if (M[f] >= 0) order.push(f);
    const nInt = order.length;
    for (let f = 0; f < A.length; f++)
      if (M[f] < 0) {
        const key = A[f] < B[f] ? A[f] * N + B[f] : B[f] * N + A[f];
        const z = tag(A[f], B[f], key) || 'wall';
        if (!byZone[z]) {
          byZone[z] = [];
          names.push(z);
        }
        byZone[z].push(f);
      }
    const zones = [];
    for (const z of names) {
      zones.push({ name: z, type: guessType(z), start: order.length, count: byZone[z].length });
      for (const f of byZone[z]) order.push(f);
    }
    const nf = order.length,
      fOff = new Int32Array(nf + 1),
      fN = new Int32Array(2 * nf),
      owner = new Int32Array(nf),
      neigh = new Int32Array(nf);
    order.forEach((f, i) => {
      fOff[i + 1] = 2 * i + 2;
      fN[2 * i] = A[f];
      fN[2 * i + 1] = B[f];
      owner[i] = O[f];
      neigh[i] = M[f];
    });
    const m = {
      dim: 2,
      nodes,
      fOff,
      fN,
      owner,
      neigh,
      nInt,
      nf,
      nc: cells.length,
      zones,
      cellZone: new Int32Array(cells.length),
      cellZones: [{ name: 'fluid', type: 'fluid' }],
      axi: !!opts.axi,
    };
    return opts.renumber === false ? m : renumber(m);
  }
  function guessType(n) {
    n = n.toLowerCase();
    if (/axis/.test(n)) return 'axis';
    if (/farfield|far-field/.test(n)) return 'far-field';
    if (/inlet|inflow/.test(n)) return 'velocity-inlet';
    if (/outlet|outflow|exit/.test(n)) return 'pressure-outlet';
    if (/sym|side|front|back/.test(n)) return 'symmetry';
    return 'wall';
  }
  // Cuthill-McKee cell order: keeps neighbours close in memory
  function renumber(m) {
    const { nc, nInt, owner, neigh, nf } = m,
      cnt = new Int32Array(nc + 1);
    for (let f = 0; f < nInt; f++) {
      cnt[owner[f] + 1]++;
      cnt[neigh[f] + 1]++;
    }
    for (let c = 0; c < nc; c++) cnt[c + 1] += cnt[c];
    const adj = new Int32Array(cnt[nc]),
      pos = cnt.slice();
    for (let f = 0; f < nInt; f++) {
      adj[pos[owner[f]]++] = neigh[f];
      adj[pos[neigh[f]]++] = owner[f];
    }
    const id = new Int32Array(nc).fill(-1),
      q = new Int32Array(nc);
    let head = 0,
      tail = 0;
    const seed0 = m.zones.length ? owner[m.zones[0].start] : 0;
    for (let s = -1; s < nc; s++) {
      const c0 = s < 0 ? seed0 : s;
      if (id[c0] >= 0) continue;
      id[c0] = tail;
      q[tail++] = c0;
      while (head < tail) {
        const c = q[head++];
        for (let k = cnt[c]; k < cnt[c + 1]; k++) {
          const n = adj[k];
          if (id[n] < 0) {
            id[n] = tail;
            q[tail++] = n;
          }
        }
      }
    }
    const cz = new Int32Array(nc);
    for (let c = 0; c < nc; c++) cz[id[c]] = m.cellZone[c];
    for (let f = 0; f < nf; f++) {
      owner[f] = id[owner[f]];
      if (neigh[f] >= 0) neigh[f] = id[neigh[f]];
    }
    m.cellZone = cz;
    return m;
  }

  /* ---------- tensor grid with holes and a mapping ---------- */
  function tensor(xs, ys, { mask, map, tag, axi }) {
    const nx = xs.length - 1,
      ny = ys.length - 1,
      id = new Int32Array((nx + 1) * (ny + 1)).fill(-1),
      nodes = [],
      cells = [],
      ij = [];
    const node = (i, j) => {
      const k = j * (nx + 1) + i;
      if (id[k] < 0) {
        id[k] = nodes.length;
        nodes.push(map ? map(xs[i], ys[j]) : [xs[i], ys[j]]);
        ij.push([i, j]);
      }
      return id[k];
    };
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (mask && !mask((xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2)) continue;
        cells.push([node(i, j), node(i + 1, j), node(i + 1, j + 1), node(i, j + 1)]);
      }
    return from2D(
      nodes,
      cells,
      (a, b) => {
        const [i0, j0] = ij[a],
          [i1, j1] = ij[b];
        return tag((xs[i0] + xs[i1]) / 2, (ys[j0] + ys[j1]) / 2, i0 === i1 ? 'v' : 'h');
      },
      { axi },
    );
  }

  /* ---------- hybrid mesher: wall layers + triangles ----------
   loops: [{ pts:[[x,y]...], edges:[{name, wall, h}] , closed body? }]; domain always on the left of each edge */
  // total height of n layers that start at f and grow by r
  const layerHeight = (n, f, r) => (Math.abs(r - 1) < 1e-6 ? f * n : (f * (r ** n - 1)) / (r - 1));
  // corners that open by more than this (radians) get a fan of wall columns instead of one stretched cell
  const FAN = 1.75;
  // heights of n wall layers as fractions of the total T, starting at f and growing at whatever ratio fits
  function layerFractions(n, f, T) {
    const out = [0];
    if (!n) return out;
    const sum = r => (Math.abs(r - 1) < 1e-9 ? n : (r ** n - 1) / (r - 1));
    let a = 1,
      b = 6;
    if (f * n < T) for (let i = 0; i < 60; i++) f * sum((a + b) / 2) > T ? (b = (a + b) / 2) : (a = (a + b) / 2);
    const r = f * n < T ? (a + b) / 2 : 1,
      tot = sum(r);
    for (let k = 0, s = 0; k < n; k++) {
      s += r ** k;
      out.push(k === n - 1 ? 1 : s / tot);
    }
    return out;
  }
  /* Where a wall turns inward, neighbouring columns lean into each other and would cross. Share the turn among as many
     columns as needed so the tips stay at least 40% as far apart as the feet. Fans and columns on open edges stay put. */
  function spreadRays(V, E, nrm, rays, thick) {
    const n = V.length,
      wrap = t => Math.atan2(Math.sin(t), Math.cos(t)),
      free = rays.map((r, i) => r.length === 1 && !!E[i].wall && !!E[(i + n - 1) % n].wall),
      th = rays.map(r => Math.atan2(r[0][1], r[0][0])),
      th1 = rays.map(r => Math.atan2(r[r.length - 1][1], r[r.length - 1][0]));
    let moved = false;
    for (let it = 0; it < 600; it++) {
      let worst = 0;
      for (let q = 0; q < n; q++) {
        const i = it % 2 ? n - 1 - q : q,
          j = (i + 1) % n;
        if (!E[i].wall || (!free[i] && !free[j])) continue;
        const ds = Math.hypot(V[j][0] - V[i][0], V[j][1] - V[i][1]),
          ex = wrap(th[j] - (free[i] ? th[i] : th1[i])) - (0.6 * ds) / Math.max(thick[i], thick[j]);
        if (ex <= 1e-6) continue;
        const w = free[i] && free[j] ? 0.5 : 1;
        if (free[i]) th[i] += w * ex;
        if (free[j]) th[j] -= w * ex;
        moved = true;
        if (ex > worst) worst = ex;
      }
      if (worst < 1e-3) break;
    }
    if (!moved) return;
    for (let i = 0; i < n; i++) {
      if (!free[i]) continue;
      const a = nrm[(i + n - 1) % n],
        b = nrm[i],
        x = Math.cos(th[i]),
        y = Math.sin(th[i]),
        c = (a[0] * x + a[1] * y + b[0] * x + b[1] * y) / 2,
        l = thick[i] / Math.max(0.6, c);
      rays[i] = [[l * x, l * y]];
    }
  }
  function hybrid(spec) {
    if (MR.fine > 1) spec = { ...spec, growth: (spec.growth || 0.25) / MR.fine }; // mesh checks: see MR.build
    const { loops, hmax, growth = 0.25, refine = [], layers } = spec;
    const nodes = [],
      cells = [],
      tagMap = {},
      innerLoops = [];
    const addN = (x, y) => (nodes.push([x, y]), nodes.length - 1);
    const mark = (a, b, z) => {
      tagMap[a < b ? a + '_' + b : b + '_' + a] = z;
    };
    const nl = layers && layers.n > 0 ? Math.round(layers.n) : 0,
      r = nl ? Math.max(1, layers.ratio || 1.2) : 1;
    const T = nl ? (Math.abs(r - 1) < 1e-6 ? layers.first * nl : (layers.first * (r ** nl - 1)) / (r - 1)) : 0;
    const frac = [0];
    {
      let s = 0;
      for (let k = 0; k < nl; k++) {
        s += layers.first * r ** k;
        frac.push(s / T);
      }
    }
    for (const L of loops) {
      const V = L.pts,
        n = V.length,
        E = L.edges;
      // optional per-point data: layer thickness factor, first height, and points visited twice (a wake line)
      const thick = V.map((_, i) => T * (L.thick ? L.thick[i] : 1));
      const share = V.map((_, i) => (L.thick || L.first ? layerFractions(nl, L.first ? L.first[i] : layers.first, thick[i]) : frac));
      const wallNodes = [];
      const wallNode = i => {
        const k = L.same ? L.same[i] : i;
        return wallNodes[k] === undefined ? (wallNodes[k] = addN(V[k][0], V[k][1])) : wallNodes[k];
      };
      const nrm = V.map((p, i) => {
        const q = V[(i + 1) % n],
          dx = q[0] - p[0],
          dy = q[1] - p[1],
          l = Math.hypot(dx, dy);
        return [-dy / l, dx / l];
      });
      // offset vectors at each point: one for an ordinary corner, a fan of several around a sharp one
      const rays = V.map((p, i) => {
        const a = nrm[(i + n - 1) % n],
          b = nrm[i],
          da = E[(i + n - 1) % n].wall ? thick[i] : 0,
          db = E[i].wall ? thick[i] : 0,
          det = a[0] * b[1] - a[1] * b[0],
          dot = a[0] * b[0] + a[1] * b[1],
          turn = Math.atan2(det, dot);
        if (nl && da && db && (turn < -FAN || Math.abs(turn) > PI - 1e-6)) {
          const phi = Math.abs(turn),
            k = Math.max(3, Math.round(phi / 0.4));
          return Array.from({ length: k + 1 }, (_, j) => {
            const t = (-phi * j) / k,
              c = Math.cos(t),
              q = Math.sin(t);
            return [da * (a[0] * c - a[1] * q), da * (a[0] * q + a[1] * c)];
          });
        }
        let sx, sy;
        if (Math.abs(det) < 0.02) {
          const m = Math.max(da, db),
            l = Math.hypot(a[0] + b[0], a[1] + b[1]);
          sx = ((a[0] + b[0]) / l) * m;
          sy = ((a[1] + b[1]) / l) * m;
        } else {
          sx = (da * b[1] - db * a[1]) / det;
          sy = (a[0] * db - b[0] * da) / det;
        }
        const l = Math.hypot(sx, sy),
          lim = 1.7 * Math.max(da, db);
        if (l > lim && l > 0) {
          sx *= lim / l;
          sy *= lim / l;
        }
        return [[sx, sy]];
      });
      if (nl) spreadRays(V, E, nrm, rays, thick);
      const tip = (i, r) => [V[i][0] + r[0], V[i][1] + r[1]];
      // node columns from the wall out to the end of the layers
      const cols = V.map((p, i) => {
        const wa = E[(i + n - 1) % n].wall,
          wb = E[i].wall;
        if (!nl || (!wa && !wb)) return [[addN(p[0], p[1])]];
        return rays[i].map(r => {
          const c = share[i].map((f, k) => (k ? addN(p[0] + f * r[0], p[1] + f * r[1]) : wallNode(i)));
          if (!wa || !wb) {
            const z = wa ? E[i].name : E[(i + n - 1) % n].name;
            for (let k = 0; k < nl; k++) mark(c[k], c[k + 1], z);
          }
          return c;
        });
      });
      const inner = [];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n,
          e = E[i],
          A = V[i],
          B = V[j],
          qa = tip(i, rays[i][rays[i].length - 1]),
          qb = tip(j, rays[j][0]),
          len = Math.hypot(qb[0] - qa[0], qb[1] - qa[1]);
        const layered = e.wall && nl;
        // open edges take on the finer size of a refined region that reaches them (a wake leaving through the outlet)
        let at = null;
        if (!e.n && !layered && refine.length) {
          const K = 400,
            h = t => {
              const x = qa[0] + t * (qb[0] - qa[0]),
                y = qa[1] + t * (qb[1] - qa[1]);
              let v = e.h;
              for (const z of refine) v = Math.min(v, z.h + growth * Math.hypot(Math.max(z.x0 - x, 0, x - z.x1), Math.max(z.y0 - y, 0, y - z.y1)));
              return v;
            },
            sum = [0];
          for (let k = 0; k < K; k++) sum.push(sum[k] + len / K / h((k + 0.5) / K));
          const N = Math.max(1, Math.round(sum[K]));
          if (N > Math.round(len / e.h)) {
            at = [0];
            for (let s = 1, k = 0; s < N; s++) {
              const want = (s / N) * sum[K];
              while (sum[k + 1] < want) k++;
              at.push((k + (want - sum[k]) / (sum[k + 1] - sum[k])) / K);
            }
            at.push(1);
          }
        }
        const m = at ? at.length - 1 : e.n || Math.max(1, Math.round(len / e.h));
        // the fan at a sharp point: triangles at the tip, then quads
        let prev = cols[i][0];
        inner.push(prev[prev.length - 1]);
        for (let q = 1; q < cols[i].length; q++) {
          const cur = cols[i][q];
          cells.push([prev[0], cur[1], prev[1]]);
          for (let k = 1; k < nl; k++) cells.push([prev[k], cur[k], cur[k + 1], prev[k + 1]]);
          inner.push(cur[cur.length - 1]);
          prev = cur;
        }
        for (let s = 1; s <= m; s++) {
          let cur;
          if (s === m) cur = cols[j][0];
          else {
            const t = at ? at[s] : s / m,
              qx = qa[0] + t * (qb[0] - qa[0]),
              qy = qa[1] + t * (qb[1] - qa[1]);
            if (layered) {
              const px = A[0] + t * (B[0] - A[0]),
                py = A[1] + t * (B[1] - A[1]);
              cur = share[i].map((f0, k) => {
                const f = f0 + t * (share[j][k] - f0);
                return addN(px + f * (qx - px), py + f * (qy - py));
              });
            } else cur = [addN(qx, qy)];
          }
          if (layered) {
            for (let k = 0; k < nl; k++) cells.push([prev[k], cur[k], cur[k + 1], prev[k + 1]]);
            if (e.name) mark(prev[0], cur[0], e.name);
          } else mark(prev[prev.length - 1], cur[cur.length - 1], e.name);
          if (s < m) inner.push(cur[cur.length - 1]);
          prev = cur;
        }
      }
      innerLoops.push(inner);
    }
    // boundary of the triangle region
    const bx = [],
      by = [],
      bh = [],
      bid = [],
      segs = [];
    for (const L of innerLoops)
      L.forEach((a, i) => {
        const b = L[(i + 1) % L.length],
          z = L[(i + L.length - 1) % L.length],
          P = nodes[a],
          R = nodes[b],
          S = nodes[z];
        bx.push(P[0]);
        by.push(P[1]);
        bid.push(a);
        bh.push((Math.hypot(R[0] - P[0], R[1] - P[1]) + Math.hypot(S[0] - P[0], S[1] - P[1])) / 2);
        segs.push([a, b]);
      });
    const nb = bx.length;
    // Points along a slanted straight side are nudged outwards by a hair, for the triangulation only:
    // otherwise rounding leaves zero-area cells on that side. Sides along x or y are exact and stay untouched.
    const nudge = new Float64Array(2 * nb);
    {
      let at = 0;
      for (const L of innerLoops) {
        const n = L.length,
          flat = i => {
            const a = nodes[L[(i + n - 1) % n]],
              b = nodes[L[i % n]],
              c = nodes[L[(i + 1) % n]],
              ux = b[0] - a[0],
              uy = b[1] - a[1],
              vx = c[0] - b[0],
              vy = c[1] - b[1];
            return ux * vx + uy * vy > 0 && Math.abs(ux * vy - uy * vx) < 1e-7 * Math.hypot(ux, uy) * Math.hypot(vx, vy);
          };
        let s0 = 0;
        while (s0 < n && flat(s0)) s0++;
        for (let i = s0; i < s0 + n; ) {
          let j = i + 1;
          while (j < i + n && flat(j)) j++;
          const A = nodes[L[i % n]],
            B = nodes[L[j % n]],
            dx = B[0] - A[0],
            dy = B[1] - A[1];
          if (j > i + 1 && dx !== 0 && dy !== 0)
            for (let k = i + 1; k < j; k++) {
              const p = nodes[L[k % n]],
                t = ((p[0] - A[0]) * dx + (p[1] - A[1]) * dy) / (dx * dx + dy * dy),
                e = 4e-7 * t * (1 - t);
              nudge[2 * (at + (k % n))] = e * dy;
              nudge[2 * (at + (k % n)) + 1] = -e * dx;
            }
          i = j;
        }
        at += n;
      }
    }
    let nearest = 0;
    const size = (x, y) => {
      let h = hmax,
        dm = 1e300;
      for (let i = 0; i < nb; i++) {
        const d2 = (x - bx[i]) ** 2 + (y - by[i]) ** 2;
        if (d2 < dm) dm = d2;
        if (d2 < ((h - bh[i]) / growth) ** 2 || h > bh[i] + growth * Math.sqrt(d2)) {
          const v = bh[i] + growth * Math.sqrt(d2);
          if (v < h) h = v;
        }
      }
      for (const z of refine) {
        const dx = Math.max(z.x0 - x, 0, x - z.x1),
          dy = Math.max(z.y0 - y, 0, y - z.y1),
          v = z.h + growth * Math.hypot(dx, dy);
        if (v < h) h = v;
      }
      nearest = Math.sqrt(dm);
      return h;
    };
    const inside = (x, y) => {
      let c = false;
      for (const [a, b] of segs) {
        const P = nodes[a],
          R = nodes[b];
        if (P[1] > y !== R[1] > y && x < ((R[0] - P[0]) * (y - P[1])) / (R[1] - P[1]) + P[0]) c = !c;
      }
      return c;
    };
    let x0 = 1e300,
      x1 = -1e300,
      y0 = 1e300,
      y1 = -1e300;
    for (let i = 0; i < nb; i++) {
      x0 = Math.min(x0, bx[i]);
      x1 = Math.max(x1, bx[i]);
      y0 = Math.min(y0, by[i]);
      y1 = Math.max(y1, by[i]);
    }
    let P = [];
    const quad = (cx, cy, s, d) => {
      const h = size(cx, cy);
      if (s > 1.25 * h && d < 16) {
        const q = s / 4;
        quad(cx - q, cy - q, s / 2, d + 1);
        quad(cx + q, cy - q, s / 2, d + 1);
        quad(cx - q, cy + q, s / 2, d + 1);
        quad(cx + q, cy + q, s / 2, d + 1);
        return;
      }
      if (nearest > 0.62 * h && inside(cx, cy)) P.push([cx, cy, h]);
      if (P.length > 400000) throw Error('That mesh would exceed 400,000 cells. Increase the element size.');
    };
    const nx = Math.max(1, Math.ceil((x1 - x0) / hmax)),
      ny = Math.max(1, Math.ceil((y1 - y0) / hmax)),
      sz = Math.max((x1 - x0) / nx, (y1 - y0) / ny);
    for (let j = 0; j < Math.ceil((y1 - y0) / sz); j++)
      for (let i = 0; i < Math.ceil((x1 - x0) / sz); i++) quad(x0 + (i + 0.5) * sz, y0 + (j + 0.5) * sz, sz, 0);
    const tri = () => {
      const np = P.length,
        co = new Float64Array(2 * (nb + np));
      for (let i = 0; i < nb; i++) {
        co[2 * i] = bx[i] + nudge[2 * i];
        co[2 * i + 1] = by[i] + nudge[2 * i + 1];
      }
      for (let i = 0; i < np; i++) {
        co[2 * (nb + i)] = P[i][0];
        co[2 * (nb + i) + 1] = P[i][1];
      }
      return [new G.Delaunator(co).triangles, co];
    };
    const smooth = spec.smooth === undefined ? 24 : spec.smooth;
    let t, co;
    for (let it = 0; it < smooth; it++) {
      if (it % 3 === 0) [t, co] = tri();
      const sx = new Float64Array(P.length),
        sy = new Float64Array(P.length),
        sw = new Float64Array(P.length);
      for (let k = 0; k < t.length; k += 3) {
        const a = t[k],
          b = t[k + 1],
          c = t[k + 2];
        if (a < nb && b < nb && c < nb) continue;
        const ax = co[2 * a],
          ay = co[2 * a + 1],
          ex = co[2 * b] - ax,
          ey = co[2 * b + 1] - ay,
          fx = co[2 * c] - ax,
          fy = co[2 * c + 1] - ay;
        const gx = ax + (ex + fx) / 3,
          gy = ay + (ey + fy) / 3,
          ar = Math.abs(ex * fy - ey * fx);
        const ha = a >= nb ? P[a - nb][2] : bh[a],
          hb = b >= nb ? P[b - nb][2] : bh[b],
          hc = c >= nb ? P[c - nb][2] : bh[c],
          h = (ha + hb + hc) / 3,
          w = ar / (h * h * h);
        for (const v of [a, b, c])
          if (v >= nb) {
            sx[v - nb] += w * gx;
            sy[v - nb] += w * gy;
            sw[v - nb] += w;
          }
      }
      for (let i = 0; i < P.length; i++)
        if (sw[i] > 0) {
          const X = sx[i] / sw[i],
            Y = sy[i] / sw[i];
          P[i][0] = X;
          P[i][1] = Y;
          co[2 * (nb + i)] = X;
          co[2 * (nb + i) + 1] = Y;
        }
      if (it % 6 === 5)
        (P = P.filter(p => {
          p[2] = size(p[0], p[1]);
          return nearest > 0.5 * p[2] && inside(p[0], p[1]);
        })),
          it % 3 === 2 || ([t, co] = tri());
    }
    P = P.filter(p => {
      size(p[0], p[1]);
      return nearest > 0.45 * p[2] && inside(p[0], p[1]);
    });
    // make sure every boundary segment is an edge: drop interior points that crowd it
    P = P.filter(p => {
      for (const [a, b] of segs) {
        const A = nodes[a],
          B = nodes[b],
          mx = (A[0] + B[0]) / 2,
          my = (A[1] + B[1]) / 2,
          r2 = ((A[0] - B[0]) ** 2 + (A[1] - B[1]) ** 2) / 4;
        if ((p[0] - mx) ** 2 + (p[1] - my) ** 2 < r2 * 1.02) return false;
      }
      return true;
    });
    [t, co] = tri();
    const base = nodes.length;
    for (const p of P) nodes.push([p[0], p[1]]);
    const gid = v => (v < nb ? bid[v] : base + v - nb);
    const edges = new Set();
    for (let k = 0; k < t.length; k += 3) {
      let a = t[k],
        b = t[k + 1],
        c = t[k + 2];
      const gx = (co[2 * a] + co[2 * b] + co[2 * c]) / 3,
        gy = (co[2 * a + 1] + co[2 * b + 1] + co[2 * c + 1]) / 3;
      if (!inside(gx, gy)) continue;
      const ar = (co[2 * b] - co[2 * a]) * (co[2 * c + 1] - co[2 * a + 1]) - (co[2 * b + 1] - co[2 * a + 1]) * (co[2 * c] - co[2 * a]);
      if (Math.abs(ar) < 1e-14 * hmax * hmax) continue;
      const g = [gid(a), gid(b), gid(c)];
      if (ar < 0) g.reverse();
      cells.push(g);
      for (let q = 0; q < 3; q++) {
        const u = g[q],
          v = g[(q + 1) % 3];
        edges.add(u < v ? u + '_' + v : v + '_' + u);
      }
    }
    for (const [a, b] of segs)
      if (!edges.has(a < b ? a + '_' + b : b + '_' + a))
        throw Error('The mesher could not fit the boundary. Use a smaller element size near the walls, or thinner wall layers.');
    for (const c of cells)
      if (c.length === 4) {
        let s = 0;
        for (let k = 0; k < 4; k++) {
          const p = nodes[c[k]],
            q = nodes[c[(k + 1) % 4]];
          s += p[0] * q[1] - p[1] * q[0];
        }
        if (s <= 0) throw Error('Wall layers overlap. Use fewer layers, a smaller first height, or a finer surface.');
      }
    // drop unused nodes
    const use = new Int32Array(nodes.length).fill(-1),
      out = [];
    for (const c of cells)
      for (let k = 0; k < c.length; k++) {
        if (use[c[k]] < 0) {
          use[c[k]] = out.length;
          out.push(nodes[c[k]]);
        }
      }
    const back = [];
    use.forEach((v, i) => {
      if (v >= 0) back[v] = i;
    });
    const cc = cells.map(c => c.map(v => use[v]));
    return from2D(
      out,
      cc,
      (a, b) => {
        const p = back[a],
          q = back[b];
        return tagMap[p < q ? p + '_' + q : q + '_' + p];
      },
      { axi: spec.axi },
    );
  }

  /* ---------- sweep a 2D mesh into 3D ---------- */
  function sweep(m, ns, place, names = ['back', 'front']) {
    const nn = m.nodes.length / 3,
      nc2 = m.nc,
      nodes = new Float64Array(3 * nn * (ns + 1));
    for (let s = 0; s <= ns; s++)
      for (let i = 0; i < nn; i++) {
        const p = place(m.nodes[3 * i], m.nodes[3 * i + 1], s);
        nodes.set(p, 3 * (s * nn + i));
      }
    // polygons of the 2D cells
    const polys = cellPolys(m),
      fl = [],
      ow = [],
      ne = [];
    const pushF = (a, o, n) => {
      fl.push(a);
      ow.push(o);
      ne.push(n);
    };
    const side = (f, s) => {
      const a = m.fN[2 * f],
        b = m.fN[2 * f + 1];
      return [a + s * nn, b + s * nn, b + (s + 1) * nn, a + (s + 1) * nn];
    };
    for (let s = 0; s < ns; s++) for (let f = 0; f < m.nInt; f++) pushF(side(f, s), m.owner[f] + s * nc2, m.neigh[f] + s * nc2);
    for (let s = 1; s < ns; s++)
      for (let c = 0; c < nc2; c++)
        pushF(
          polys[c].map(v => v + s * nn),
          c + (s - 1) * nc2,
          c + s * nc2,
        );
    const nInt = fl.length,
      zones = [];
    for (const z of m.zones) {
      const st = fl.length;
      for (let s = 0; s < ns; s++) for (let k = 0; k < z.count; k++) pushF(side(z.start + k, s), m.owner[z.start + k] + s * nc2, -1);
      zones.push({ name: z.name, type: z.type, start: st, count: fl.length - st });
    }
    let st = fl.length;
    for (let c = 0; c < nc2; c++) pushF(polys[c].slice(), c, -1);
    zones.push({ name: names[0], type: guessType(names[0]), start: st, count: nc2 });
    st = fl.length;
    for (let c = 0; c < nc2; c++)
      pushF(
        polys[c].map(v => v + ns * nn),
        c + (ns - 1) * nc2,
        -1,
      );
    zones.push({ name: names[1], type: guessType(names[1]), start: st, count: nc2 });
    const cz = new Int32Array(nc2 * ns);
    for (let s = 0; s < ns; s++) cz.set(m.cellZone, s * nc2);
    return pack3(nodes, fl, ow, ne, nInt, nc2 * ns, zones, cz, m.cellZones);
  }
  function pack3(nodes, fl, ow, ne, nInt, nc, zones, cellZone, cellZones) {
    const nf = fl.length,
      fOff = new Int32Array(nf + 1);
    let t = 0;
    for (let f = 0; f < nf; f++) {
      t += fl[f].length;
      fOff[f + 1] = t;
    }
    const fN = new Int32Array(t);
    t = 0;
    for (const a of fl) for (const v of a) fN[t++] = v;
    return {
      dim: 3,
      nodes,
      fOff,
      fN,
      owner: Int32Array.from(ow),
      neigh: Int32Array.from(ne),
      nInt,
      nf,
      nc,
      zones,
      cellZone: cellZone || new Int32Array(nc),
      cellZones: cellZones || [{ name: 'fluid', type: 'fluid' }],
    };
  }
  // ordered node loop of each 2D cell
  function cellPolys(m) {
    const lists = Array.from({ length: m.nc }, () => []),
      far = new Map(); // a joined periodic face carries the points of its first side; these are the matching points of the other side
    for (const p of m.per || []) {
      const tol = 1e-3 * Math.hypot(...p.T) || 1e-12,
        grid = new Map(),
        X = m.nodes,
        key = (i, j) => i + ',' + j;
      for (let v = 0; v < X.length / 3; v++) {
        const k = key(Math.floor(X[3 * v] / tol), Math.floor(X[3 * v + 1] / tol));
        (grid.get(k) || grid.set(k, []).get(k)).push(v);
      }
      const other = v => {
        const x = X[3 * v] + p.T[0],
          y = X[3 * v + 1] + p.T[1],
          i = Math.floor(x / tol),
          j = Math.floor(y / tol);
        let best = v,
          d = Infinity;
        for (let a = -1; a < 2; a++)
          for (let b = -1; b < 2; b++)
            for (const q of grid.get(key(i + a, j + b)) || []) {
              const e = (X[3 * q] - x) ** 2 + (X[3 * q + 1] - y) ** 2;
              if (e < d) {
                d = e;
                best = q;
              }
            }
        return best;
      };
      for (let f = p.start; f < p.start + p.count; f++) far.set(f, [other(m.fN[2 * f]), other(m.fN[2 * f + 1])]);
    }
    for (let f = 0; f < m.nf; f++) {
      lists[m.owner[f]].push(f);
      if (m.neigh[f] >= 0) lists[m.neigh[f]].push(far.has(f) ? -1 - f : f);
    }
    return lists.map((L, c) => {
      const nx = new Map();
      let any = -1;
      for (const h of L) {
        const f = h < 0 ? -1 - h : h,
          e = h < 0 ? far.get(f) : null,
          a = e ? e[0] : m.fN[2 * f],
          b = e ? e[1] : m.fN[2 * f + 1];
        (nx.get(a) || nx.set(a, []).get(a)).push(b);
        (nx.get(b) || nx.set(b, []).get(b)).push(a);
        any = a;
      }
      const out = [any];
      let prev = -1,
        cur = any;
      for (let k = 1; k < L.length; k++) {
        const n = nx.get(cur),
          go = n[0] !== prev ? n[0] : n[1];
        prev = cur;
        cur = go;
        out.push(cur);
      }
      let s = 0;
      for (let k = 0; k < out.length; k++) {
        const p = out[k],
          q = out[(k + 1) % out.length];
        s += m.nodes[3 * p] * m.nodes[3 * q + 1] - m.nodes[3 * p + 1] * m.nodes[3 * q];
      }
      return s < 0 ? out.reverse() : out;
    });
  }

  /* ---------- STL in a 3D tunnel ---------- */
  function readSTL(buf) {
    const u8 = new Uint8Array(buf),
      dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let tris;
    if (u8.length > 84 && 84 + 50 * dv.getUint32(80, true) === u8.length) {
      const n = dv.getUint32(80, true);
      tris = new Float64Array(9 * n);
      for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) tris[9 * i + k] = dv.getFloat32(84 + 50 * i + 12 + 4 * k, true);
    } else {
      const s = new TextDecoder().decode(u8),
        v = [],
        re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
      let m;
      while ((m = re.exec(s))) v.push(+m[1], +m[2], +m[3]);
      if (!v.length || v.length % 9) throw Error('That STL file could not be read.');
      tris = Float64Array.from(v);
    }
    return tris;
  }
  function nearestOnTri(p, T, o, out) {
    const ax = T[o],
      ay = T[o + 1],
      az = T[o + 2],
      abx = T[o + 3] - ax,
      aby = T[o + 4] - ay,
      abz = T[o + 5] - az,
      acx = T[o + 6] - ax,
      acy = T[o + 7] - ay,
      acz = T[o + 8] - az;
    const apx = p[0] - ax,
      apy = p[1] - ay,
      apz = p[2] - az,
      d1 = abx * apx + aby * apy + abz * apz,
      d2 = acx * apx + acy * apy + acz * apz;
    let v, w;
    if (d1 <= 0 && d2 <= 0) {
      v = 0;
      w = 0;
    } else {
      const bpx = apx - abx,
        bpy = apy - aby,
        bpz = apz - abz,
        d3 = abx * bpx + aby * bpy + abz * bpz,
        d4 = acx * bpx + acy * bpy + acz * bpz;
      if (d3 >= 0 && d4 <= d3) {
        v = 1;
        w = 0;
      } else {
        const vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0) {
          v = d1 / (d1 - d3);
          w = 0;
        } else {
          const cpx = apx - acx,
            cpy = apy - acy,
            cpz = apz - acz,
            d5 = abx * cpx + aby * cpy + abz * cpz,
            d6 = acx * cpx + acy * cpy + acz * cpz;
          if (d6 >= 0 && d5 <= d6) {
            v = 0;
            w = 1;
          } else {
            const vb = d5 * d2 - d1 * d6;
            if (vb <= 0 && d2 >= 0 && d6 <= 0) {
              v = 0;
              w = d2 / (d2 - d6);
            } else {
              const va = d3 * d6 - d5 * d4;
              if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
                w = (d4 - d3) / (d4 - d3 + d5 - d6);
                v = 1 - w;
              } else {
                const q = 1 / (va + vb + vc);
                v = vb * q;
                w = vc * q;
              }
            }
          }
        }
      }
    }
    out[0] = ax + v * abx + w * acx;
    out[1] = ay + v * aby + w * acy;
    out[2] = az + v * abz + w * acz;
    return (p[0] - out[0]) ** 2 + (p[1] - out[1]) ** 2 + (p[2] - out[2]) ** 2;
  }
  // graded coordinates: uniform h over [b0,b1], growing by r out to [a0,a1]
  function graded(a0, b0, b1, a1, h, r) {
    const n = Math.max(2, Math.round((b1 - b0) / h)),
      mid = spacing(b0, b1, n);
    const grow = L => {
      if (L < 1e-9) return [0];
      const s = [0];
      let q = h,
        x = 0;
      while (x < L) {
        q *= r;
        x += q;
        s.push(x);
      }
      const k = L / x;
      return s.map(v => v * k);
    };
    return join(
      grow(b0 - a0)
        .map(v => b0 - v)
        .reverse(),
      mid,
      grow(a1 - b1).map(v => b1 + v),
    );
  }
  const low = (a, v) => {
    let l = 0,
      r = a.length;
    while (l < r) {
      const m = (l + r) >> 1;
      a[m] < v ? (l = m + 1) : (r = m);
    }
    return l;
  };
  /* Which grid cells have their centre inside a triangulated surface. Lines are cast through the centres along x, y and z and the
     majority wins, so a small hole or a stray facet does not leave a tunnel through the part.
     A line belongs to exactly one of two triangles that share an edge: the crossing test treats each edge the same from both sides. */
  function insideCells(tris, mids) {
    const n = mids.map(m => m.length),
      stride = [1, n[0], n[0] * n[1]],
      votes = new Uint8Array(n[0] * n[1] * n[2]);
    // does edge (a,b), seen in the plane of the grid lines, pass above point (Y,Z)?
    const above = (ay, az, by, bz, Y, Z) => {
      if (ay > Y === by > Y) return false;
      return ay < by ? Z < az + ((Y - ay) * (bz - az)) / (by - ay) : Z < bz + ((Y - by) * (az - bz)) / (ay - by);
    };
    for (let d = 0; d < 3; d++) {
      const a = (d + 1) % 3,
        b = (d + 2) % 3,
        A = mids[a],
        B = mids[b],
        D = mids[d],
        lines = new Map();
      for (let o = 0; o < tris.length; o += 9) {
        const y0 = tris[o + a],
          y1 = tris[o + 3 + a],
          y2 = tris[o + 6 + a],
          z0 = tris[o + b],
          z1 = tris[o + 3 + b],
          z2 = tris[o + 6 + b],
          ym = Math.max(y0, y1, y2),
          zm = Math.max(z0, z1, z2),
          det = (y1 - y0) * (z2 - z0) - (y2 - y0) * (z1 - z0);
        if (!det) continue;
        const x0 = tris[o + d],
          x1 = tris[o + 3 + d],
          x2 = tris[o + 6 + d],
          k0 = low(B, Math.min(z0, z1, z2));
        for (let j = low(A, Math.min(y0, y1, y2)); j < n[a] && A[j] <= ym; j++)
          for (let k = k0; k < n[b] && B[k] <= zm; k++) {
            const Y = A[j],
              Z = B[k];
            if (!(above(y0, z0, y1, z1, Y, Z) !== (above(y1, z1, y2, z2, Y, Z) !== above(y2, z2, y0, z0, Y, Z)))) continue;
            const v = ((Y - y0) * (z2 - z0) - (y2 - y0) * (Z - z0)) / det,
              w = ((y1 - y0) * (Z - z0) - (Y - y0) * (z1 - z0)) / det,
              x = Math.min(Math.max(x0 + v * (x1 - x0) + w * (x2 - x0), Math.min(x0, x1, x2)), Math.max(x0, x1, x2)),
              key = k * n[a] + j;
            let L = lines.get(key);
            if (!L) lines.set(key, (L = []));
            L.push([x, det > 0 ? 1 : -1]);
          }
      }
      for (const [key, L] of lines) {
        L.sort((p, q) => p[0] - q[0]);
        const j = key % n[a],
          k = (key / n[a]) | 0,
          base = j * stride[a] + k * stride[b],
          facing = L.reduce((s, h) => s + h[1], 0) === 0; // surfaces that open and close properly may overlap; otherwise count crossings
        let wind = 0;
        for (let q = 0; q + 1 < L.length; q++) {
          wind += L[q][1];
          if (facing ? wind === 0 : q % 2) continue;
          for (let i = low(D, L[q][0]); i < n[d] && D[i] < L[q + 1][0]; i++) votes[base + i * stride[d]]++;
        }
      }
    }
    const solid = new Uint8Array(votes.length);
    for (let c = 0; c < votes.length; c++) solid[c] = votes[c] > 1 ? 1 : 0;
    return solid;
  }
  function tunnelSTL(tris0, p) {
    const s = p.scale || 1,
      tris = Float64Array.from(tris0, v => v * s),
      nt = tris.length / 9;
    const lo = [1e300, 1e300, 1e300],
      hi = [-1e300, -1e300, -1e300];
    for (let i = 0; i < tris.length; i++) {
      lo[i % 3] = Math.min(lo[i % 3], tris[i]);
      hi[i % 3] = Math.max(hi[i % 3], tris[i]);
    }
    const L = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]),
      h = L / p.cells,
      pad = 2 * h;
    const ground = !!p.ground;
    const ax = graded(lo[0] - p.up * L, lo[0] - pad, hi[0] + pad + 0.4 * L, hi[0] + p.down * L, h, p.growth);
    const ay = ground
      ? graded(lo[1] - (p.gap || 0) * L, lo[1] - (p.gap || 0) * L, hi[1] + pad, hi[1] + p.side * L, h, p.growth)
      : graded(lo[1] - p.side * L, lo[1] - pad, hi[1] + pad, hi[1] + p.side * L, h, p.growth);
    const az = graded(lo[2] - p.side * L, lo[2] - pad, hi[2] + pad, hi[2] + p.side * L, h, p.growth);
    const nx = ax.length - 1,
      ny = ay.length - 1,
      nz = az.length - 1,
      tot = nx * ny * nz;
    if (tot > 1.2e6) throw Error('That mesh would have ' + Math.round(tot / 1000) + ' thousand cells. Lower the cells across the part.');
    const mid = a => a.slice(1).map((v, i) => (v + a[i]) / 2),
      mx = mid(ax),
      my = mid(ay),
      mz = mid(az);
    const solid = insideCells(tris, [mx, my, mz]);
    // keep only the fluid region connected to the inlet
    const cid = new Int32Array(tot).fill(-1),
      stack = [];
    let nc = 0;
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++) {
        const c = (k * ny + j) * nx;
        if (!solid[c] && cid[c] < 0) {
          cid[c] = 0;
          stack.push(c);
        }
      }
    while (stack.length) {
      const c = stack.pop(),
        i = c % nx,
        j = ((c / nx) | 0) % ny,
        k = (c / (nx * ny)) | 0;
      const go = d => {
        if (!solid[d] && cid[d] < 0) {
          cid[d] = 0;
          stack.push(d);
        }
      };
      if (i) go(c - 1);
      if (i < nx - 1) go(c + 1);
      if (j) go(c - nx);
      if (j < ny - 1) go(c + nx);
      if (k) go(c - nx * ny);
      if (k < nz - 1) go(c + nx * ny);
    }
    for (let c = 0; c < tot; c++) if (cid[c] === 0) cid[c] = nc++;
    if (nc === tot) throw Error('The part was not found inside the tunnel. Check that the STL is a closed solid and the scale is right.');
    const NX = nx + 1,
      NY = ny + 1,
      nid = new Int32Array(NX * NY * (nz + 1)).fill(-1),
      nodes = [];
    const nd = (i, j, k) => {
      const q = (k * NY + j) * NX + i;
      if (nid[q] < 0) {
        nid[q] = nodes.length / 3;
        nodes.push(ax[i], ay[j], az[k]);
      }
      return nid[q];
    };
    const fi = [],
      oi = [],
      ni = [],
      B = { inlet: [], outlet: [], [ground ? 'ground' : 'bottom-side']: [], 'top-side': [], 'side-a': [], 'side-b': [], [p.name || 'body']: [] },
      gn = ground ? 'ground' : 'bottom-side',
      bn = p.name || 'body';
    const at = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? -2 : cid[(k * ny + j) * nx + i]);
    for (let k = 0; k <= nz; k++)
      for (let j = 0; j <= ny; j++)
        for (let i = 0; i <= nx; i++) {
          const c = at(i, j, k);
          const put = (d, quad, zlo, zhi) => {
            if (c < 0 && d < 0) return;
            if (c === -2 && d === -2) return;
            if (c >= 0 && d >= 0) {
              fi.push(quad());
              oi.push(d);
              ni.push(c);
              return;
            }
            const cell = c >= 0 ? c : d,
              other = c >= 0 ? d : c;
            B[other === -1 ? bn : c >= 0 ? zlo : zhi].push([quad(), cell]);
          };
          if (j < ny && k < nz) put(at(i - 1, j, k), () => [nd(i, j, k), nd(i, j + 1, k), nd(i, j + 1, k + 1), nd(i, j, k + 1)], 'inlet', 'outlet');
          if (i < nx && k < nz) put(at(i, j - 1, k), () => [nd(i, j, k), nd(i, j, k + 1), nd(i + 1, j, k + 1), nd(i + 1, j, k)], gn, 'top-side');
          if (i < nx && j < ny) put(at(i, j, k - 1), () => [nd(i, j, k), nd(i + 1, j, k), nd(i + 1, j + 1, k), nd(i, j + 1, k)], 'side-a', 'side-b');
        }
    const nInt = fi.length,
      zones = [];
    for (const z in B) {
      if (!B[z].length) continue;
      zones.push({ name: z, type: z === bn || z === 'ground' ? 'wall' : guessType(z), start: fi.length, count: B[z].length });
      for (const [q, c] of B[z]) {
        fi.push(q);
        oi.push(c);
        ni.push(-1);
      }
    }
    const m = pack3(Float64Array.from(nodes), fi, oi, ni, nInt, nc, zones);
    if (p.snap !== false)
      snap(
        m,
        m.zones.find(z => z.name === bn),
        tris,
        h,
      );
    return renumber(m);
  }
  // move the staircase body nodes onto the real surface, undoing any move that damages a cell
  function snap(m, z, tris, h) {
    const X = m.nodes,
      on = new Map(),
      nt = tris.length / 9,
      grid = new Map(),
      key = (i, j, k) => i + ',' + j + ',' + k,
      H = 1.5 * h;
    for (let f = z.start; f < z.start + z.count; f++) for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++) on.set(m.fN[k], null);
    for (let t = 0; t < nt; t++) {
      const a = [],
        b = [];
      for (let d = 0; d < 3; d++) {
        const v = [tris[9 * t + d], tris[9 * t + 3 + d], tris[9 * t + 6 + d]];
        a[d] = Math.floor(Math.min(...v) / H) - 1;
        b[d] = Math.floor(Math.max(...v) / H) + 1;
      }
      for (let i = a[0]; i <= b[0]; i++)
        for (let j = a[1]; j <= b[1]; j++)
          for (let k = a[2]; k <= b[2]; k++) {
            const q = key(i, j, k);
            (grid.get(q) || grid.set(q, []).get(q)).push(t);
          }
    }
    const cells = new Map(),
      cf = new Map();
    for (let f = 0; f < m.nf; f++)
      for (const c of [m.owner[f], m.neigh[f]])
        if (c >= 0)
          for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++)
            if (on.has(m.fN[k])) {
              (cells.get(m.fN[k]) || cells.set(m.fN[k], new Set()).get(m.fN[k])).add(c);
            }
    const want = new Set();
    for (const s of cells.values()) for (const c of s) want.add(c);
    for (let f = 0; f < m.nf; f++) {
      if (want.has(m.owner[f])) (cf.get(m.owner[f]) || cf.set(m.owner[f], []).get(m.owner[f])).push([f, 1]);
      if (m.neigh[f] >= 0 && want.has(m.neigh[f])) (cf.get(m.neigh[f]) || cf.set(m.neigh[f], []).get(m.neigh[f])).push([f, -1]);
    }
    const good = c => {
      // every face pyramid must keep a healthy height
      const F = cf.get(c);
      let gx = 0,
        gy = 0,
        gz = 0,
        n = 0,
        vol = 0,
        mn = 1e300;
      const fc = [];
      for (const [f, s] of F) {
        const o = m.fOff[f];
        let x = 0,
          y = 0,
          q = 0;
        for (let k = o; k < o + 4; k++) {
          const v = 3 * m.fN[k];
          x += X[v] / 4;
          y += X[v + 1] / 4;
          q += X[v + 2] / 4;
        }
        gx += x;
        gy += y;
        gz += q;
        n++;
        fc.push([x, y, q]);
      }
      gx /= n;
      gy /= n;
      gz /= n;
      F.forEach(([f, s], i) => {
        const o = m.fOff[f],
          a = 3 * m.fN[o],
          b = 3 * m.fN[o + 1],
          c2 = 3 * m.fN[o + 2],
          d = 3 * m.fN[o + 3],
          ux = X[c2] - X[a],
          uy = X[c2 + 1] - X[a + 1],
          uz = X[c2 + 2] - X[a + 2],
          vx = X[d] - X[b],
          vy = X[d + 1] - X[b + 1],
          vz = X[d + 2] - X[b + 2];
        const v =
          (s * 0.5 * ((uy * vz - uz * vy) * (fc[i][0] - gx) + (uz * vx - ux * vz) * (fc[i][1] - gy) + (ux * vy - uy * vx) * (fc[i][2] - gz))) / 3;
        vol += v;
        mn = Math.min(mn, v);
      });
      return mn > 0.035 * vol && vol > 0;
    };
    // some faces point the other way: orient signs by the undeformed cell
    for (const [c, F] of cf) {
      let g = [0, 0, 0];
      const fc = F.map(([f]) => {
        const p = [0, 0, 0];
        for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++) for (let d = 0; d < 3; d++) p[d] += X[3 * m.fN[k] + d] / 4;
        g = g.map((v, d) => v + p[d] / F.length);
        return p;
      });
      F.forEach((e, i) => {
        const o = m.fOff[e[0]],
          a = 3 * m.fN[o],
          b = 3 * m.fN[o + 1],
          c2 = 3 * m.fN[o + 2],
          u = [0, 1, 2].map(d => X[b + d] - X[a + d]),
          v = [0, 1, 2].map(d => X[c2 + d] - X[a + d]),
          nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        e[1] = nrm.reduce((s, q, d) => s + q * (fc[i][d] - g[d]), 0) > 0 ? 1 : -1;
      });
    }
    const q = [0, 0, 0],
      tmp = [0, 0, 0];
    let moved = 0;
    for (let pass = 0; pass < 3; pass++)
      for (const v of on.keys()) {
        const p = [X[3 * v], X[3 * v + 1], X[3 * v + 2]],
          L = grid.get(key(...p.map(u => Math.floor(u / H))));
        if (!L) continue;
        let best = 1e300;
        for (const t of L) {
          const d = nearestOnTri(p, tris, 9 * t, tmp);
          if (d < best) {
            best = d;
            q[0] = tmp[0];
            q[1] = tmp[1];
            q[2] = tmp[2];
          }
        }
        if (best > 1.5 * h * h || best < 1e-16) continue;
        for (const w of [1, 0.6, 0.3]) {
          for (let d = 0; d < 3; d++) X[3 * v + d] = p[d] + w * (q[d] - p[d]);
          let ok = true;
          for (const c of cells.get(v))
            if (!good(c)) {
              ok = false;
              break;
            }
          if (ok) {
            moved++;
            break;
          }
          for (let d = 0; d < 3; d++) X[3 * v + d] = p[d];
        }
      }
    return moved;
  }

  /* ---------- Fluent-style ASCII .msh ---------- */
  const BC_IN = {
    3: 'wall',
    4: 'pressure-inlet',
    5: 'pressure-outlet',
    7: 'symmetry',
    8: 'wall',
    9: 'far-field',
    10: 'velocity-inlet',
    12: 'wall',
    14: 'wall',
    20: 'mass-flow-inlet',
    24: 'wall',
    36: 'outflow',
    37: 'axis',
  };
  const BC_OUT = {
    wall: 3,
    'pressure-inlet': 4,
    'pressure-outlet': 5,
    symmetry: 7,
    'far-field': 9,
    'velocity-inlet': 10,
    'mass-flow-inlet': 20,
    outflow: 36,
    axis: 37,
  };
  function readMSH(text) {
    if (/^\s*\$MeshFormat/.test(text))
      throw Error('This is a Gmsh file. In Gmsh, export as Fluent mesh, or save the mesh as ASCII .msh from your mesher.');
    if (/^\x89HDF/.test(text)) throw Error('This is an HDF5 mesh (.msh.h5). Save it as a legacy ASCII .msh first.');
    if (/\(\s*(20|30)1[023]\s*\(/.test(text)) throw Error('This .msh is binary. Save it again with ASCII (text) format turned on.');
    let dim = 3,
      i = 0;
    const n = text.length,
      zinfo = {},
      faceSecs = [],
      cellSecs = [];
    let nodes = null,
      nNodes = 0;
    const skipTo = p => {
      let d = 0,
        q = false;
      for (; p < n; p++) {
        const c = text.charCodeAt(p);
        if (c === 34) q = !q;
        else if (!q) {
          if (c === 40) d++;
          else if (c === 41 && --d === 0) return p + 1;
        }
      }
      return n;
    };
    while (i < n) {
      const s = text.indexOf('(', i);
      if (s < 0) break;
      const e = skipTo(s),
        m = /^\(\s*(\d+)/.exec(text.substr(s, 20));
      if (!m) {
        i = e;
        continue;
      }
      const id = +m[1];
      if (id === 2) dim = +/\(\s*2\s+(\d)/.exec(text.substr(s, 30))[1];
      else if (id === 10 || id === 12 || id === 13) {
        const h0 = text.indexOf('(', s + 1),
          h1 = text.indexOf(')', h0),
          H = text
            .slice(h0 + 1, h1)
            .trim()
            .split(/\s+/)
            .map(v => parseInt(v, 16)),
          b0 = text.indexOf('(', h1),
          body = b0 >= 0 && b0 < e - 1 ? text.slice(b0 + 1, text.lastIndexOf(')', e - 2)) : '';
        if (id === 10) {
          if (H[0] === 0) {
            nNodes = H[2];
          } else {
            if (!nodes) nodes = new Float64Array(3 * Math.max(nNodes, H[2]));
            const v = body.trim().split(/\s+/),
              nd = H[4] || dim;
            let k = 0;
            for (let q = H[1] - 1; q < H[2]; q++) {
              nodes[3 * q] = +v[k];
              nodes[3 * q + 1] = +v[k + 1];
              if (nd === 3) nodes[3 * q + 2] = +v[k + 2];
              k += nd;
            }
          }
        } else if (id === 12) {
          if (H[0] !== 0) cellSecs.push(H);
        } else if (H[0] !== 0) faceSecs.push({ H, body });
      } else if (id === 39 || id === 45) {
        const q = /\(\s*(?:39|45)\s*\(\s*(\d+)\s+(\S+)\s+([^\s)]+)/.exec(text.slice(s, s + 200));
        if (q) zinfo[+q[1]] = { type: q[2], name: q[3] };
      }
      i = e;
    }
    if (!nodes || !faceSecs.length) throw Error('No mesh found in this file. It needs ASCII node and face sections.');
    const fi = [],
      oi = [],
      ni = [],
      both = [],
      zs = [];
    const faceZones = [];
    let nc = 0;
    for (const S of faceSecs) {
      const v = S.body.trim().split(/\s+/),
        ft = S.H[4],
        cnt = S.H[2] - S.H[1] + 1,
        mixed = ft === 0 || ft === 5 || !ft,
        ls = { a: [], z: null };
      let k = 0;
      const two = S.H[3] === 2 ? null : [], // a wall with a cell on each side
        name = (zinfo[S.H[0]] || {}).name || 'zone-' + S.H[0];
      const firstInt = fi.length;
      for (let q = 0; q < cnt; q++) {
        const nn = mixed ? parseInt(v[k++], 16) : ft,
          a = [];
        for (let w = 0; w < nn; w++) a.push(parseInt(v[k++], 16) - 1);
        const c0 = parseInt(v[k++], 16) - 1,
          c1 = parseInt(v[k++], 16) - 1;
        nc = Math.max(nc, c0 + 1, c1 + 1);
        if (two && c0 >= 0 && c1 >= 0) two.push([a, c0, c1]);
        else if (c0 >= 0 && c1 >= 0) {
          fi.push(a);
          oi.push(c0);
          ni.push(c1);
        } else ls.a.push([a, Math.max(c0, c1)]);
      }
      if (ls.a.length) zs.push({ name, type: BC_IN[S.H[3]] || guessType(name), a: ls.a });
      if (two && two.length) both.push({ name, a: two });
      // remember named groups of interior faces, so a fan or filter can sit on them
      if (fi.length > firstInt) faceZones.push({ name, type: S.H[3], start: firstInt, count: fi.length - firstInt });
    }
    // two-sided walls close the list of interior faces; m.thin says where each one sits
    const thin = both.map(z => {
      const t = { name: z.name, start: fi.length, count: z.a.length };
      for (const [a, c0, c1] of z.a) {
        fi.push(a);
        oi.push(c0);
        ni.push(c1);
      }
      return t;
    });
    const nInt = fi.length,
      zones = [];
    for (const z of zs) {
      zones.push({ name: z.name, type: z.type, start: fi.length, count: z.a.length });
      for (const [a, c] of z.a) {
        fi.push(a);
        oi.push(c);
        ni.push(-1);
      }
    }
    const m = pack3(nodes, fi, oi, ni, nInt, nc, zones);
    m.dim = dim;
    if (cellSecs.length) {
      m.cellZones = [];
      cellSecs.forEach((H, q) => {
        const solid = H[3] === 17 || (zinfo[H[0]] || {}).type === 'solid';
        m.cellZones.push({ name: (zinfo[H[0]] || {}).name || (solid ? 'solid-' : 'fluid-') + H[0], type: solid ? 'solid' : 'fluid' });
        for (let c = H[1] - 1; c < H[2]; c++) m.cellZone[c] = q;
      });
    }
    if (thin.length) m.thin = thin;
    if (m.zones.some(z => z.type === 'axis')) m.axi = true;
    if (faceZones.length > 1) m.faceZones = faceZones;
    return renumber(m);
  }
  function writeMSH(m, types = {}) {
    const hx = v => v.toString(16),
      out = ['(0 "Written by Rillwork")', `(2 ${m.dim})`],
      nn = m.nodes.length / 3; // cells must be contiguous per zone
    const ord = Array.from({ length: m.nc }, (_, i) => i).sort((a, b) => m.cellZone[a] - m.cellZone[b] || a - b),
      id = new Int32Array(m.nc);
    ord.forEach((c, i) => (id[c] = i + 1));
    const g = facesOriented(m);
    out.push(`(10 (0 1 ${hx(nn)} 0 ${m.dim}))`, `(12 (0 1 ${hx(m.nc)} 0))`, `(13 (0 1 ${hx(m.nf)} 0))`, `(10 (1 1 ${hx(nn)} 1 ${m.dim})(`);
    for (let i = 0; i < nn; i++)
      out.push(m.dim === 2 ? `${m.nodes[3 * i]} ${m.nodes[3 * i + 1]}` : `${m.nodes[3 * i]} ${m.nodes[3 * i + 1]} ${m.nodes[3 * i + 2]}`);
    out.push('))');
    let s = 1,
      zid = 2;
    const nfc = new Int32Array(m.nc);
    for (let f = 0; f < m.nf; f++) {
      nfc[m.owner[f]]++;
      if (m.neigh[f] >= 0) nfc[m.neigh[f]]++;
    }
    const info = [];
    m.cellZones.forEach((z, q) => {
      const L = ord.filter(c => m.cellZone[c] === q);
      if (!L.length) return;
      out.push(
        `(12 (${hx(zid)} ${hx(s)} ${hx(s + L.length - 1)} ${z.type === 'solid' ? 11 : 1} 0)(`,
        L.map(c => (m.dim === 2 ? (nfc[c] === 3 ? 1 : nfc[c] === 4 ? 3 : 7) : nfc[c] === 6 ? 4 : nfc[c] === 4 ? 2 : nfc[c] === 5 ? 6 : 7)).join(' '),
        '))',
      );
      s += L.length;
      info.push(`(45 (${zid} ${z.type === 'solid' ? 'solid' : 'fluid'} ${z.name})())`);
      zid++;
    });
    const sec = (a, b, bc, name, ty) => {
      if (b <= a) return;
      const L = [`(13 (${hx(zid)} ${hx(a + 1)} ${hx(b)} ${hx(bc)} 0)(`];
      for (let f = a; f < b; f++) {
        let ns = Array.from(m.fN.subarray(m.fOff[f], m.fOff[f + 1]));
        if (g[f] > 0) ns.reverse();
        L.push(`${hx(ns.length)} ${ns.map(v => hx(v + 1)).join(' ')} ${hx(id[m.owner[f]])} ${m.neigh[f] >= 0 ? hx(id[m.neigh[f]]) : 0}`);
      }
      L.push('))');
      out.push(L.join('\n'));
      info.push(`(45 (${zid} ${ty} ${name})())`);
      zid++;
    };
    const thin = m.thin || []; // two-sided walls sit at the end of the interior faces
    sec(0, thin.length ? thin[0].start : m.nInt, 2, 'interior-fluid', 'interior');
    for (const t of thin) sec(t.start, t.start + t.count, 3, t.name, 'wall');
    for (const z of m.zones) {
      const t = types[z.name] || z.type;
      sec(z.start, z.start + z.count, BC_OUT[t] || 3, z.name, t);
    }
    return out.concat(info).join('\n') + '\n';
  }
  // +1 where the stored node order already points out of the owner cell
  function facesOriented(m) {
    const g = MR.geometry(m),
      s = new Int8Array(m.nf);
    for (let f = 0; f < m.nf; f++) {
      const o = m.fOff[f],
        X = m.nodes,
        a = 3 * m.fN[o],
        b = 3 * m.fN[o + 1];
      if (m.dim === 2) s[f] = (X[b + 1] - X[a + 1]) * g.Sx[f] - (X[b] - X[a]) * g.Sy[f] > 0 ? 1 : -1;
      else {
        const c = 3 * m.fN[o + 2],
          u = [0, 1, 2].map(d => X[b + d] - X[a + d]),
          v = [0, 1, 2].map(d => X[c + d] - X[a + d]);
        s[f] = (u[1] * v[2] - u[2] * v[1]) * g.Sx[f] + (u[2] * v[0] - u[0] * v[2]) * g.Sy[f] + (u[0] * v[1] - u[1] * v[0]) * g.Sz[f] > 0 ? 1 : -1;
      }
    }
    return s;
  }

  /* ---------- geometry ---------- */
  MR.geometry = function (m) {
    const { nf, nc, nodes: X, fOff, fN, owner, neigh } = m;
    const F = () => new Float64Array(nf),
      C = () => new Float64Array(nc);
    const Sx = F(),
      Sy = F(),
      Sz = F(),
      fx = F(),
      fy = F(),
      fz = F(),
      cx = C(),
      cy = C(),
      cz = C(),
      V = C(),
      gx = C(),
      gy = C(),
      gz = C(),
      cnt = C();
    const NONE = [0, 0, 0],
      shift = f => {
        if (m.per) for (const p of m.per) if (f >= p.start && f < p.start + p.count) return p.T;
        return NONE;
      };
    for (let f = 0; f < nf; f++) {
      const o = fOff[f],
        n = fOff[f + 1] - o;
      if (m.dim === 2) {
        const a = 3 * fN[o],
          b = 3 * fN[o + 1];
        Sx[f] = X[b + 1] - X[a + 1];
        Sy[f] = X[a] - X[b];
        fx[f] = (X[a] + X[b]) / 2;
        fy[f] = (X[a + 1] + X[b + 1]) / 2;
      } else {
        let x = 0,
          y = 0,
          z = 0;
        for (let k = o; k < o + n; k++) {
          const v = 3 * fN[k];
          x += X[v];
          y += X[v + 1];
          z += X[v + 2];
        }
        x /= n;
        y /= n;
        z /= n;
        let sx = 0,
          sy = 0,
          sz = 0,
          A = 0,
          ax = 0,
          ay = 0,
          az = 0;
        const T = [];
        for (let k = 0; k < n; k++) {
          const a = 3 * fN[o + k],
            b = 3 * fN[o + ((k + 1) % n)],
            ux = X[a] - x,
            uy = X[a + 1] - y,
            uz = X[a + 2] - z,
            vx = X[b] - x,
            vy = X[b + 1] - y,
            vz = X[b + 2] - z,
            nx = (uy * vz - uz * vy) / 2,
            ny = (uz * vx - ux * vz) / 2,
            nz = (ux * vy - uy * vx) / 2;
          sx += nx;
          sy += ny;
          sz += nz;
          T.push(nx, ny, nz, (x + X[a] + X[b]) / 3, (y + X[a + 1] + X[b + 1]) / 3, (z + X[a + 2] + X[b + 2]) / 3);
        }
        const S = Math.hypot(sx, sy, sz) || 1e-300;
        for (let k = 0; k < T.length; k += 6) {
          const w = (T[k] * sx + T[k + 1] * sy + T[k + 2] * sz) / S;
          A += w;
          ax += w * T[k + 3];
          ay += w * T[k + 4];
          az += w * T[k + 5];
        }
        Sx[f] = sx;
        Sy[f] = sy;
        Sz[f] = sz;
        fx[f] = ax / A;
        fy[f] = ay / A;
        fz[f] = az / A;
      }
      // in an adapted mesh a side cut into pieces must not count more than a whole one, or the centre leans out of thin cells
      const part = m.adapt ? Math.hypot(Sx[f], Sy[f], Sz[f]) : 1;
      for (let k = 0; k < 2; k++) {
        const c = k ? neigh[f] : owner[f];
        if (c < 0) continue;
        const t = k ? shift(f) : NONE; // across a periodic pair the neighbour sees this face one period away
        gx[c] += part * (fx[f] + t[0]);
        gy[c] += part * (fy[f] + t[1]);
        gz[c] += part * (fz[f] + t[2]);
        cnt[c] += part;
      }
    }
    for (let c = 0; c < nc; c++) {
      gx[c] /= cnt[c];
      gy[c] /= cnt[c];
      gz[c] /= cnt[c];
    }
    const D = m.dim;
    /* The mean of the side centres can lie outside a cell: beside the end of a stack of wall layers, where one side is cut into many small ones, and in
       very thin cells over a bent face, by many times their thickness. Both are measured from a middle that counts large sides more; the thin ones by
       the triangles of their sides too, as their own centre would be just as far off. All other cells are left as they are. */
    let thin = null;
    if (D === 3 && !m.adapt) {
      const hx = C(),
        hy = C(),
        hz = C(),
        hs = C();
      for (let f = 0; f < nf; f++) {
        const A = Math.sqrt(Sx[f] * Sx[f] + Sy[f] * Sy[f] + Sz[f] * Sz[f]);
        for (let k = 0; k < 2; k++) {
          const c = k ? neigh[f] : owner[f];
          if (c < 0) continue;
          const t = k ? shift(f) : NONE;
          hx[c] += A * (fx[f] + t[0]);
          hy[c] += A * (fy[f] + t[1]);
          hz[c] += A * (fz[f] + t[2]);
          hs[c] += A;
        }
      }
      for (let c = 0; c < nc; c++) {
        hx[c] /= hs[c];
        hy[c] /= hs[c];
        hz[c] /= hs[c];
      }
      const pairs = []; // sides between two thin cells
      let lop = null;
      for (let f = 0; f < nf; f++) {
        const A2 = Sx[f] * Sx[f] + Sy[f] * Sy[f] + Sz[f] * Sz[f];
        let flat = 0;
        for (let k = 0; k < 2; k++) {
          const c = k ? neigh[f] : owner[f];
          if (c < 0) continue;
          const t = k ? shift(f) : NONE,
            to = Sx[f] * (fx[f] + t[0] - hx[c]) + Sy[f] * (fy[f] + t[1] - hy[c]) + Sz[f] * (fz[f] + t[2] - hz[c]),
            off = Sx[f] * (gx[c] - hx[c]) + Sy[f] * (gy[c] - hy[c]) + Sz[f] * (gz[c] - hz[c]),
            far = Math.abs(to);
          // seen from the two middles this side looks opposite ways
          if ((to - off) * to < 0) (lop = lop || new Uint8Array(nc))[c] = 1;
          if (far > 0.025 * A2 ** 0.75) continue;
          flat++;
          if (Math.abs(off) > 0.2 * far) (thin = thin || new Uint8Array(nc))[c] = 1;
        }
        if (flat === 2) pairs.push(f);
      }
      // all of a stack in the same way, or the centres of two of its cells would not lie over each other
      for (let pass = 0, more = !!thin; more && pass < 100; pass++) {
        more = false;
        for (let k = 0; k < pairs.length; k++) {
          const f = pairs[pass & 1 ? pairs.length - 1 - k : k],
            a = owner[f],
            b = neigh[f];
          if (thin[a] !== thin[b]) {
            thin[a] = thin[b] = 1;
            more = true;
          }
        }
      }
      if (thin || lop)
        for (let c = 0; c < nc; c++)
          if ((thin && thin[c]) || (lop && lop[c])) {
            gx[c] = hx[c];
            gy[c] = hy[c];
            gz[c] = hz[c];
          }
    }
    for (let f = 0; f < nf; f++) {
      const c = owner[f];
      if (Sx[f] * (fx[f] - gx[c]) + Sy[f] * (fy[f] - gy[c]) + Sz[f] * (fz[f] - gz[c]) < 0) {
        Sx[f] = -Sx[f];
        Sy[f] = -Sy[f];
        Sz[f] = -Sz[f];
      }
      for (let k = 0; k < 2; k++) {
        const q = k ? neigh[f] : c;
        if (q < 0) continue;
        const s = k ? -1 : 1,
          t = k ? shift(f) : NONE,
          px = fx[f] + t[0],
          py = fy[f] + t[1],
          pz = fz[f] + t[2],
          v = (s * (Sx[f] * (px - gx[q]) + Sy[f] * (py - gy[q]) + Sz[f] * (pz - gz[q]))) / D,
          w = D / (D + 1);
        V[q] += v;
        if (thin && thin[q]) continue;
        cx[q] += v * (w * px + (1 - w) * gx[q]);
        cy[q] += v * (w * py + (1 - w) * gy[q]);
        cz[q] += v * (w * pz + (1 - w) * gz[q]);
      }
    }
    if (thin) {
      const W = C();
      for (let f = 0; f < nf; f++) {
        const i = owner[f],
          j = neigh[f],
          a = fOff[f],
          n = fOff[f + 1] - a;
        if (!thin[i] && !(j >= 0 && thin[j])) continue;
        let x = 0,
          y = 0,
          z = 0;
        for (let k = a; k < a + n; k++) {
          const v = 3 * fN[k];
          x += X[v] / n;
          y += X[v + 1] / n;
          z += X[v + 2] / n;
        }
        let turn = 0;
        for (let pass = 0; pass < 2; pass++)
          for (let k = 0; k < n; k++) {
            const p = 3 * fN[a + k],
              q = 3 * fN[a + ((k + 1) % n)],
              ux = X[p] - x,
              uy = X[p + 1] - y,
              uz = X[p + 2] - z,
              vx = X[q] - x,
              vy = X[q + 1] - y,
              vz = X[q + 2] - z,
              nx = uy * vz - uz * vy,
              ny = uz * vx - ux * vz,
              nz = ux * vy - uy * vx;
            // which way round the points are listed, against the area vector
            if (!pass) {
              turn += nx * Sx[f] + ny * Sy[f] + nz * Sz[f];
              continue;
            }
            for (let e = 0; e < 2; e++) {
              const c = e ? j : i;
              if (c < 0 || !thin[c]) continue;
              const t = e ? shift(f) : NONE,
                s = (e ? -1 : 1) * (turn < 0 ? -1 : 1),
                tx = x + (ux + vx) / 3 + t[0],
                ty = y + (uy + vy) / 3 + t[1],
                tz = z + (uz + vz) / 3 + t[2],
                v = s * (nx * (tx - gx[c]) + ny * (ty - gy[c]) + nz * (tz - gz[c]));
              W[c] += v;
              cx[c] += v * (0.75 * tx + 0.25 * gx[c]);
              cy[c] += v * (0.75 * ty + 0.25 * gy[c]);
              cz[c] += v * (0.75 * tz + 0.25 * gz[c]);
            }
          }
      }
      // the lines below divide by V
      for (let c = 0; c < nc; c++)
        if (thin[c]) {
          const q = V[c] / W[c];
          cx[c] *= q;
          cy[c] *= q;
          cz[c] *= q;
        }
    }
    let bad = 0;
    for (let c = 0; c < nc; c++) {
      if (!(V[c] > 0)) {
        bad++;
        cx[c] = gx[c];
        cy[c] = gy[c];
        cz[c] = gz[c];
        V[c] = Math.abs(V[c]) || 1e-300;
      } else {
        cx[c] /= V[c];
        cy[c] /= V[c];
        cz[c] /= V[c];
      }
    }
    return { Sx, Sy, Sz, fx, fy, fz, cx, cy, cz, V, bad, shift };
  };
  MR.quality = function (m, g = MR.geometry(m)) {
    let maxNon = 0,
      sumNon = 0,
      minV = 1e300,
      maxV = 0,
      tot = 0,
      maxAR = 0,
      maxSk = 0;
    const ar = new Float64Array(m.nc).fill(0),
      mn = new Float64Array(m.nc).fill(1e300),
      non = new Float64Array(m.nc);
    for (let f = 0; f < m.nf; f++) {
      const S = Math.hypot(g.Sx[f], g.Sy[f], g.Sz[f]),
        c = m.owner[f],
        n = m.neigh[f];
      const T = g.shift ? g.shift(f) : [0, 0, 0];
      for (const q of [c, n])
        if (q >= 0) {
          const t = q === n ? T : [0, 0, 0],
            d = Math.abs((g.fx[f] + t[0] - g.cx[q]) * g.Sx[f] + (g.fy[f] + t[1] - g.cy[q]) * g.Sy[f] + (g.fz[f] + t[2] - g.cz[q]) * g.Sz[f]) / S;
          ar[q] = Math.max(ar[q], d);
          mn[q] = Math.min(mn[q], d);
        }
      if (n < 0) continue;
      const dx = g.cx[n] - T[0] - g.cx[c],
        dy = g.cy[n] - T[1] - g.cy[c],
        dz = g.cz[n] - T[2] - g.cz[c],
        L = Math.hypot(dx, dy, dz),
        a = (Math.acos(Math.min(1, Math.max(-1, (dx * g.Sx[f] + dy * g.Sy[f] + dz * g.Sz[f]) / (L * S)))) * 180) / PI;
      maxNon = Math.max(maxNon, a);
      sumNon += a;
      non[c] = Math.max(non[c], a);
      non[n] = Math.max(non[n], a);
    }
    const hist = new Array(9).fill(0);
    for (let c = 0; c < m.nc; c++) {
      minV = Math.min(minV, g.V[c]);
      maxV = Math.max(maxV, g.V[c]);
      tot += g.V[c];
      maxAR = Math.max(maxAR, ar[c] / mn[c]);
      hist[Math.min(8, (non[c] / 10) | 0)]++;
    }
    const lo = [1e300, 1e300, 1e300],
      hi = [-1e300, -1e300, -1e300];
    for (let i = 0; i < m.nodes.length; i++) {
      const d = i % 3;
      if (m.nodes[i] < lo[d]) lo[d] = m.nodes[i];
      if (m.nodes[i] > hi[d]) hi[d] = m.nodes[i];
    }
    return {
      cells: m.nc,
      faces: m.nf,
      nodes: m.nodes.length / 3,
      maxNon,
      meanNon: sumNon / Math.max(1, m.nInt),
      minV,
      maxV,
      total: tot,
      maxAR,
      hist,
      bad: g.bad,
      lo,
      hi,
    };
  };

  /* ---------- cell zones and periodic pairs ---------- */
  MR.markZone = function (m, name, fn, type = 'fluid') {
    const g = MR.geometry(m);
    let q = m.cellZones.findIndex(z => z.name === name),
      n = 0;
    if (q < 0) {
      q = m.cellZones.length;
      m.cellZones.push({ name, type });
    }
    for (let c = 0; c < m.nc; c++)
      if (fn({ x: g.cx[c], y: g.cy[c], z: g.cz[c] })) {
        m.cellZone[c] = q;
        n++;
      }
    if (!n) {
      m.cellZones.pop();
      throw Error('No cells match that region.');
    }
    return n;
  };
  MR.pairPeriodic = function (m, a, b) {
    const g = MR.geometry(m),
      A = m.zones.find(z => z.name === a),
      B = m.zones.find(z => z.name === b);
    if (!A || !B || A.count !== B.count) throw Error('Those two boundaries do not have matching faces.');
    const mean = z => {
      const s = [0, 0, 0];
      for (let f = z.start; f < z.start + z.count; f++) {
        s[0] += g.fx[f] / z.count;
        s[1] += g.fy[f] / z.count;
        s[2] += g.fz[f] / z.count;
      }
      return s;
    };
    const ma = mean(A),
      mb = mean(B),
      T = mb.map((v, i) => v - ma[i]),
      tol = 1e-4 * Math.hypot(...T),
      map = new Map(),
      k = (x, y, z) => [x, y, z].map(v => Math.round(v / tol / 20)).join();
    const L = [];
    for (let f = B.start; f < B.start + B.count; f++) L.push(f);
    const pair = new Map();
    for (let f = A.start; f < A.start + A.count; f++) {
      const x = g.fx[f] + T[0],
        y = g.fy[f] + T[1],
        z = g.fz[f] + T[2];
      let best = -1,
        bd = 1e300;
      for (const q of L) {
        const d = (g.fx[q] - x) ** 2 + (g.fy[q] - y) ** 2 + (g.fz[q] - z) ** 2;
        if (d < bd) {
          bd = d;
          best = q;
        }
      }
      if (Math.sqrt(bd) > 100 * tol) throw Error('Those two boundaries do not line up.');
      pair.set(f, best);
    }
    const fl = [],
      ow = [],
      ne = [],
      shift = [];
    const nodesOf = f => Array.from(m.fN.subarray(m.fOff[f], m.fOff[f + 1]));
    for (let f = 0; f < m.nInt; f++) {
      fl.push(nodesOf(f));
      ow.push(m.owner[f]);
      ne.push(m.neigh[f]);
    }
    const p0 = fl.length;
    for (const [f, q] of pair) {
      fl.push(nodesOf(f));
      ow.push(m.owner[f]);
      ne.push(m.owner[q]);
    }
    const nInt = fl.length,
      zones = [];
    for (const z of m.zones) {
      if (z === A || z === B) continue;
      const st = fl.length;
      for (let f = z.start; f < z.start + z.count; f++) {
        fl.push(nodesOf(f));
        ow.push(m.owner[f]);
        ne.push(-1);
      }
      zones.push({ ...z, start: st });
    }
    const r = pack3(m.nodes, fl, ow, ne, nInt, m.nc, zones, m.cellZone, m.cellZones);
    r.dim = m.dim;
    r.axi = m.axi;
    r.per = (m.per || []).concat([{ start: p0, count: pair.size, T }]);
    return r;
  };

  /* ---------- shapes ---------- */
  // n intervals along a curve given as closely spaced points: h0 at the start, h1 at the end, growing by g to hm, all scaled to fit n
  function stations(pts, n, h0, h1, g, hm) {
    const S = [0];
    for (let i = 1; i < pts.length; i++) S.push(S[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const L = S[S.length - 1],
      h = s => Math.min(h0 + g * s, h1 + g * (L - s), hm),
      N = [0];
    for (let i = 1; i < S.length; i++) N.push(N[i - 1] + (S[i] - S[i - 1]) / h((S[i] + S[i - 1]) / 2));
    const tot = N[N.length - 1],
      out = [pts[0]];
    for (let k = 1, i = 1; k < n; k++) {
      const want = (tot * k) / n;
      while (N[i] < want) i++;
      const t = (want - N[i - 1]) / (N[i] - N[i - 1]);
      out.push([pts[i - 1][0] + t * (pts[i][0] - pts[i - 1][0]), pts[i - 1][1] + t * (pts[i][1] - pts[i - 1][1])]);
    }
    out.push(pts[pts.length - 1]);
    return out;
  }
  // NACA 4-digit section turned to the angle of attack about its quarter chord; closed, sharp tail first, then over the top to the nose and back
  function naca(code, c, aoa, n) {
    const m = +code[0] / 100,
      p = +code[1] / 10,
      t = +code.slice(2) / 100,
      up = [],
      lo = [];
    for (let i = 0; i <= 3000; i++) {
      const x = (1 - Math.cos((PI * i) / 3000)) / 2,
        yt = 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
      const yc = m === 0 || p === 0 ? 0 : x < p ? (m / p / p) * (2 * p * x - x * x) : (m / (1 - p) ** 2) * (1 - 2 * p + 2 * p * x - x * x),
        dy = m === 0 || p === 0 ? 0 : x < p ? ((2 * m) / p / p) * (p - x) : ((2 * m) / (1 - p) ** 2) * (p - x),
        th = Math.atan(dy);
      up.push([x - yt * Math.sin(th), yc + yt * Math.cos(th)]);
      lo.push([x + yt * Math.sin(th), yc - yt * Math.cos(th)]);
    }
    const r = Math.max(t * t, 0.002),
      side = q => stations(q, n, 0.1 * r, 0.004, 0.15, 0.022),
      pts = side(up).reverse().concat(side(lo).slice(1, -1)),
      a = (-aoa * PI) / 180,
      C = Math.cos(a),
      S = Math.sin(a);
    return pts.map(([x, y]) => [c * ((x - 0.25) * C - y * S), c * ((x - 0.25) * S + y * C)]);
  }
  /* Body with a sharp tail and a layered wake line behind it. pts starts at the tail. The loop runs along one side to the tail,
     down the wake and back, so the wake is an internal line with thin layers on both sides. */
  function tailedLoop(pts, name, { length, spacing: hw, turn = 0.5, first, T }) {
    const swell = Math.max(0.8, hw / T - 1); // the wake layers widen until their last cells are about as tall as they are long
    const cw = area(pts) > 0 ? [pts[0]].concat(pts.slice(1).reverse()) : pts, // now: tail, then the side reached by turning clockwise
      N = cw.length,
      tail = cw[0],
      A = cw[1],
      B = cw[N - 1],
      la = Math.hypot(A[0] - tail[0], A[1] - tail[1]),
      lb = Math.hypot(B[0] - tail[0], B[1] - tail[1]),
      dir = Math.atan2(-(A[1] - tail[1]) / la - (B[1] - tail[1]) / lb, -(A[0] - tail[0]) / la - (B[0] - tail[0]) / lb),
      W = [],
      dist = [];
    let d = (la + lb) / 2,
      s = 0,
      x = tail[0],
      y = tail[1];
    while (s < length) {
      const q = dir * Math.exp(-(s + d / 2) / (turn * length));
      x += d * Math.cos(q);
      y += d * Math.sin(q);
      s += d;
      W.push([x, y]);
      dist.push(s);
      d = Math.min(d * 1.18, hw);
    }
    const w = W.length,
      loop = cw.slice(1).concat([tail], W, W.slice(0, -1).reverse(), [tail]),
      same = loop.map((_, i) => (i < N + w ? i : N - 1 + (N + 2 * w - 1 - i))),
      far = same.map(k => (k < N ? 0 : dist[k - N])),
      edges = loop.map((_, i) => ({ name: i >= N - 1 && i < N - 1 + 2 * w ? null : name, wall: true, n: 1 }));
    return { pts: loop, edges, same, thick: far.map(v => 1 + (swell * v) / length), first: far.map(v => first + 0.004 * v), end: W[w - 1] };
  }
  const ellipse = (cx, cy, a, b, n, rot = 0) =>
    Array.from({ length: n }, (_, i) => {
      const t = (2 * PI * i) / n,
        x = a * Math.cos(t),
        y = b * Math.sin(t),
        r = (rot * PI) / 180;
      return [cx + x * Math.cos(r) - y * Math.sin(r), cy + x * Math.sin(r) + y * Math.cos(r)];
    });
  const area = p =>
    p.reduce((s, a, i) => {
      const b = p[(i + 1) % p.length];
      return s + a[0] * b[1] - a[1] * b[0];
    }, 0) / 2;
  function resample(pts, h) {
    const out = [];
    pts.forEach((a, i) => {
      const b = pts[(i + 1) % pts.length],
        n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / h));
      for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    });
    return out;
  }
  const bodyLoop = (pts, name) => {
    const p = area(pts) > 0 ? pts.slice().reverse() : pts;
    return { pts: p, edges: p.map(() => ({ name, wall: true, n: 1 })) };
  };
  const outerLoop = (pts, edges) => ({ pts, edges });
  const box = (x0, x1, y0, y1, h, names) =>
    outerLoop(
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ],
      names.map(([name, wall]) => ({ name, wall, h })),
    );

  /* ---------- templates the app offers ---------- */
  const P = (k, label, val, unit, extra) => ({ k, label, val, unit, ...extra });
  MR.templates = [
    {
      id: 'channel',
      name: 'Channel or pipe',
      params: [
        P('kind', 'Type', 'planar', '', { opts: ['planar', 'pipe (axisymmetric)'] }),
        P('L', 'Length', 1, 'm'),
        P('H', 'Height or radius', 0.1, 'm'),
        P('nx', 'Cells along', 80),
        P('ny', 'Cells across', 30),
        P('bias', 'Wall refinement', 4, '×'),
      ],
      build(p) {
        const ax = p.kind !== 'planar';
        return tensor(spacing(0, p.L, p.nx), spacing(0, p.H, p.ny, p.bias, ax ? 'end' : 'both'), {
          axi: ax,
          tag: (x, y, d) => (d === 'v' ? (x < p.L / 2 ? 'inlet' : 'outlet') : y < p.H / 2 ? (ax ? 'axis' : 'wall-bottom') : ax ? 'wall' : 'wall-top'),
        });
      },
    },
    {
      id: 'cavity',
      name: 'Closed cavity',
      params: [
        P('L', 'Width', 1, 'm'),
        P('H', 'Height', 1, 'm'),
        P('nx', 'Cells across width', 64),
        P('ny', 'Cells across height', 64),
        P('bias', 'Wall refinement', 3, '×'),
      ],
      build(p) {
        return tensor(spacing(0, p.L, p.nx, p.bias, 'both'), spacing(0, p.H, p.ny, p.bias, 'both'), {
          tag: (x, y, d) => (d === 'v' ? (x < p.L / 2 ? 'wall-left' : 'wall-right') : y < p.H / 2 ? 'wall-bottom' : 'wall-top'),
        });
      },
    },
    {
      id: 'step',
      name: 'Backward-facing step',
      params: [
        P('h', 'Inlet height', 1, 'm'),
        P('S', 'Step height', 1, 'm'),
        P('Li', 'Inlet length', 2, 'm'),
        P('Lo', 'Outlet length', 20, 'm'),
        P('n', 'Cells per step height', 20),
      ],
      build(p) {
        const d = p.S / p.n;
        return tensor(
          join(
            spacing(-p.Li, 0, p.Li / d / 1.5, 2.5, 'end').map(v => v),
            spacing(0, p.Lo, p.Lo / d / 2.6, 6, 'start'),
          ),
          join(spacing(0, p.S, p.n, 2, 'both'), spacing(p.S, p.S + p.h, Math.round(p.h / d), 2, 'both')),
          {
            mask: (x, y) => x > 0 || y > p.S,
            tag: (x, y, q) =>
              q === 'v'
                ? x < -p.Li * 0.999
                  ? 'inlet'
                  : x > p.Lo * 0.999
                    ? 'outlet'
                    : 'wall-step'
                : y > (p.S + p.h) * 0.999
                  ? 'wall-top'
                  : 'wall-bottom',
          },
        );
      },
    },
    {
      id: 'nozzle',
      name: 'Nozzle or venturi',
      params: [
        P('kind', 'Type', 'axisymmetric', '', { opts: ['axisymmetric', 'planar half'] }),
        P('r1', 'Inlet radius', 0.05, 'm'),
        P('rt', 'Throat radius', 0.025, 'm'),
        P('r2', 'Outlet radius', 0.05, 'm'),
        P('L1', 'Inlet to throat', 0.1, 'm'),
        P('L2', 'Throat to outlet', 0.2, 'm'),
        P('nx', 'Cells along', 140),
        P('ny', 'Cells across', 36),
        P('bias', 'Wall refinement', 5, '×'),
      ],
      build(p) {
        const ax = p.kind === 'axisymmetric',
          L = p.L1 + p.L2,
          s = (a, b, t) => a + ((b - a) * (1 - Math.cos(PI * t))) / 2,
          r = x => (x < p.L1 ? s(p.r1, p.rt, x / p.L1) : s(p.rt, p.r2, (x - p.L1) / p.L2));
        return tensor(spacing(0, L, p.nx), spacing(0, 1, p.ny, p.bias, 'end'), {
          axi: ax,
          map: (x, y) => [x, y * r(x)],
          tag: (x, y, d) => (d === 'v' ? (x < L / 2 ? 'inlet' : 'outlet') : y < 0.5 ? (ax ? 'axis' : 'symmetry') : 'wall'),
        });
      },
    },
    {
      id: 'cylinder',
      name: 'Bluff body in a stream',
      params: [
        P('shape', 'Shape', 'circle', '', { opts: ['circle', 'ellipse 2:1', 'square', 'diamond', 'two circles in line'] }),
        P('D', 'Size', 1, 'm'),
        P('up', 'Upstream', 10, 'sizes'),
        P('down', 'Downstream', 25, 'sizes'),
        P('side', 'Each side', 10, 'sizes'),
        P('n', 'Points around', 96),
        P('hw', 'Wake element size', 0.16, 'sizes'),
        P('hmax', 'Largest element', 1.4, 'sizes'),
        P('nl', 'Wall layers', 10),
        P('first', 'First layer', 0.012, 'sizes'),
        P('ratio', 'Layer growth', 1.2),
      ],
      build(p) {
        const D = p.D,
          sq = [
            [-0.5, -0.5],
            [0.5, -0.5],
            [0.5, 0.5],
            [-0.5, 0.5],
          ].map(v => v.map(q => q * D)),
          h = (PI * D) / p.n,
          B =
            p.shape === 'circle'
              ? [ellipse(0, 0, D / 2, D / 2, p.n)]
              : p.shape === 'ellipse 2:1'
                ? [ellipse(0, 0, D / 2, D / 4, p.n)]
                : p.shape === 'square'
                  ? [resample(sq, (4 * D) / p.n)]
                  : p.shape === 'diamond'
                    ? [
                        resample(
                          [
                            [-0.7071 * D, 0],
                            [0, -0.7071 * D],
                            [0.7071 * D, 0],
                            [0, 0.7071 * D],
                          ],
                          (4 * D) / p.n,
                        ),
                      ]
                    : [ellipse(0, 0, D / 2, D / 2, p.n), ellipse(3 * D, 0, D / 2, D / 2, p.n)];
        const xe = B.length > 1 ? 3 * D : 0;
        return hybrid({
          loops: [
            box(-p.up * D, p.down * D, -p.side * D, p.side * D, p.hmax * D, [['bottom-side'], ['outlet'], ['top-side'], ['inlet']]),
            ...B.map((b, i) => bodyLoop(b, B.length > 1 ? 'body-' + (i + 1) : 'body')),
          ],
          hmax: p.hmax * D,
          growth: 0.16,
          refine: [
            { x0: 0, x1: xe + 8 * D, y0: -1.1 * D, y1: 1.1 * D, h: p.hw * D },
            { x0: xe + 8 * D, x1: p.down * D, y0: -1.4 * D, y1: 1.4 * D, h: 1.8 * p.hw * D },
          ],
          layers: { n: p.nl, first: p.first * D, ratio: p.ratio },
        });
      },
    },
    {
      id: 'airfoil',
      name: 'Airfoil (NACA 4-digit)',
      params: [
        P('code', 'Section', '0012', '', { text: 1 }),
        P('c', 'Chord', 1, 'm'),
        P('aoa', 'Angle of attack', 4, '°'),
        P('R', 'Far boundary', 15, 'chords'),
        P('n', 'Points per side', 90),
        P('hmax', 'Largest element', 1.6, 'chords'),
        P('nl', 'Wall layers', 22),
        P('first', 'First layer', 2e-4, 'chords'),
        P('ratio', 'Layer growth', 1.22),
      ],
      build(p) {
        if (!/^\d{4}$/.test(p.code)) throw Error('Enter a four-digit section such as 0012 or 2412.');
        const c = p.c,
          R = p.R * c,
          sec = naca(String(p.code), c, p.aoa, Math.round(p.n)),
          first = p.first * c,
          nl = Math.round(p.nl),
          b =
            nl > 0
              ? tailedLoop(sec, 'airfoil', { length: c, spacing: (4.5 / p.n) * c, first, T: layerHeight(nl, first, p.ratio) })
              : bodyLoop(sec, 'airfoil'),
          [wx, wy] = b.end || sec[0];
        return hybrid({
          loops: [box(-R, 1.4 * R, -R, R, p.hmax * c, [['bottom-side'], ['outlet'], ['top-side'], ['inlet']]), b],
          hmax: p.hmax * c,
          growth: 0.13,
          refine: [{ x0: wx, x1: wx + 2 * c, y0: wy - 0.12 * c, y1: wy + 0.12 * c, h: (0.09 * c) / (p.fine || 1) }],
          layers: { n: p.nl, first: p.first * c, ratio: p.ratio },
        });
      },
    },
    {
      id: 'plate',
      name: 'Flat plate',
      params: [
        P('L', 'Plate length', 1, 'm'),
        P('up', 'Length ahead of plate', 0.2, 'm'),
        P('H', 'Domain height', 0.3, 'm'),
        P('nx', 'Cells along plate', 90),
        P('ny', 'Cells up', 60),
        P('first', 'First layer', 2e-5, 'm'),
      ],
      build(p) {
        let r = 1.001,
          f = q => (p.first * (q ** p.ny - 1)) / (q - 1) - p.H,
          a = 1.0001,
          b = 3;
        for (let i = 0; i < 90; i++) {
          r = (a + b) / 2;
          f(r) > 0 ? (b = r) : (a = r);
        }
        const ys = [0];
        for (let j = 0; j < p.ny; j++) ys.push(ys[j] + p.first * r ** j);
        ys[p.ny] = p.H;
        return tensor(join(spacing(-p.up, 0, p.nx / 4, 20, 'end'), spacing(0, p.L, p.nx, 20, 'start')), ys, {
          tag: (x, y, d) => (d === 'v' ? (x < 0 ? 'inlet' : 'outlet') : y > 0 ? 'outlet-top' : x < 0 ? 'symmetry' : 'plate'),
        });
      },
    },
    {
      id: 'tee',
      name: 'Mixing tee',
      params: [
        P('D', 'Main height', 0.1, 'm'),
        P('d', 'Branch width', 0.04, 'm'),
        P('L1', 'Length before branch', 0.3, 'm'),
        P('L2', 'Length after branch', 0.7, 'm'),
        P('Lb', 'Branch length', 0.15, 'm'),
        P('h', 'Element size', 0.006, 'm'),
        P('nl', 'Wall layers', 5),
        P('first', 'First layer', 0.0006, 'm'),
        P('ratio', 'Layer growth', 1.25),
      ],
      build(p) {
        const h = p.h,
          w = n => ({ name: n, wall: true, h }),
          o = n => ({ name: n, wall: false, h });
        return hybrid({
          loops: [
            outerLoop(
              [
                [0, 0],
                [p.L1, 0],
                [p.L1, -p.Lb],
                [p.L1 + p.d, -p.Lb],
                [p.L1 + p.d, 0],
                [p.L1 + p.d + p.L2, 0],
                [p.L1 + p.d + p.L2, p.D],
                [0, p.D],
              ],
              [w('wall'), w('wall'), o('inlet-branch'), w('wall'), w('wall'), o('outlet'), w('wall'), o('inlet-main')],
            ),
          ],
          hmax: h,
          layers: { n: p.nl, first: p.first, ratio: p.ratio },
        });
      },
    },
    {
      id: 'fins',
      name: 'Heated blocks in a duct',
      params: [
        P('H', 'Duct height', 0.02, 'm'),
        P('n', 'Number of blocks', 4),
        P('bh', 'Block height', 0.008, 'm'),
        P('bw', 'Block width', 0.008, 'm'),
        P('gap', 'Gap', 0.012, 'm'),
        P('Li', 'Inlet length', 0.03, 'm'),
        P('Lo', 'Outlet length', 0.08, 'm'),
        P('d', 'Cell size', 0.0008, 'm'),
      ],
      build(p) {
        let xs = spacing(0, p.Li, p.Li / p.d / 1.4, 2, 'end'),
          x = p.Li;
        const B = [];
        for (let i = 0; i < p.n; i++) {
          B.push([x, x + p.bw]);
          xs = join(xs, spacing(x, x + p.bw, p.bw / p.d, 2, 'both'));
          x += p.bw;
          if (i < p.n - 1) {
            xs = join(xs, spacing(x, x + p.gap, p.gap / p.d, 2, 'both'));
            x += p.gap;
          }
        }
        const X = x + p.Lo;
        xs = join(xs, spacing(x, X, p.Lo / p.d / 1.8, 3, 'start'));
        const ys = join(spacing(0, p.bh, p.bh / p.d, 2, 'both'), spacing(p.bh, p.H, (p.H - p.bh) / p.d, 2, 'both')),
          inB = x => B.some(b => x >= b[0] - 1e-12 && x <= b[1] + 1e-12);
        return tensor(xs, ys, {
          mask: (x, y) => y > p.bh || !inB(x),
          tag: (x, y, d) =>
            d === 'v' && x < 1e-9
              ? 'inlet'
              : d === 'v' && x > X * 0.99999
                ? 'outlet'
                : y > p.H * 0.99999
                  ? 'wall-top'
                  : d === 'v' || y > 1e-9
                    ? 'blocks'
                    : 'wall-bottom',
        });
      },
    },
    {
      id: 'wedge',
      name: 'Supersonic ramp',
      params: [
        P('th', 'Ramp angle', 15, '°'),
        P('L1', 'Length before ramp', 0.5, 'm'),
        P('L2', 'Ramp length', 1, 'm'),
        P('H', 'Height', 1, 'm'),
        P('nx', 'Cells along', 120),
        P('ny', 'Cells up', 80),
      ],
      build(p) {
        const L = p.L1 + p.L2,
          t = Math.tan((p.th * PI) / 180),
          g = x => Math.max(0, x - p.L1) * t,
          n1 = Math.round((p.nx * p.L1) / L);
        return tensor(join(spacing(0, p.L1, n1), spacing(p.L1, L, p.nx - n1)), spacing(0, 1, p.ny), {
          map: (x, y) => [x, g(x) + y * (p.H - g(x))],
          tag: (x, y, d) => (d === 'v' ? (x < L / 2 ? 'farfield-inlet' : 'outlet') : y > 0.5 ? 'farfield-top' : 'ramp'),
        });
      },
    },
    {
      id: 'elbow',
      name: 'Pipe bend (3D)',
      three: 1,
      params: [
        P('D', 'Pipe diameter', 0.05, 'm'),
        P('Rc', 'Bend radius', 0.1, 'm'),
        P('ang', 'Bend angle', 90, '°'),
        P('L1', 'Straight before', 0.1, 'm'),
        P('L2', 'Straight after', 0.15, 'm'),
        P('n', 'Points around', 40),
        P('ns', 'Cells along', 70),
        P('nl', 'Wall layers', 4),
        P('first', 'First layer', 0.0009, 'm'),
        P('ratio', 'Layer growth', 1.3),
      ],
      build(p) {
        const c = ellipse(0, 0, p.D / 2, p.D / 2, p.n),
          h = (PI * p.D) / p.n,
          m2 = hybrid({
            loops: [{ pts: c, edges: c.map(() => ({ name: 'wall', wall: true, n: 1 })) }],
            hmax: 1.25 * h,
            layers: { n: p.nl, first: p.first, ratio: p.ratio },
          });
        const A = (p.ang * PI) / 180,
          Lb = p.Rc * A,
          L = p.L1 + Lb + p.L2,
          ns = Math.round(p.ns);
        return sweep(
          m2,
          ns,
          (a, b, s) => {
            const q = (L * s) / ns;
            if (q <= p.L1) return [q, a, b];
            if (q <= p.L1 + Lb) {
              const t = (q - p.L1) / p.Rc;
              return [p.L1 + (p.Rc - a) * Math.sin(t), p.Rc - (p.Rc - a) * Math.cos(t), b];
            }
            const e = q - p.L1 - Lb;
            return [p.L1 + (p.Rc - a) * Math.sin(A) + e * Math.cos(A), p.Rc - (p.Rc - a) * Math.cos(A) + e * Math.sin(A), b];
          },
          ['inlet', 'outlet'],
        );
      },
    },
    {
      id: 'sketch',
      name: 'Your own sketch',
      sketch: 1,
      params: [
        P('h', 'Element size', 0.05, 'm'),
        P('hb', 'Size on bodies', 0.02, 'm'),
        P('nl', 'Wall layers', 5),
        P('first', 'First layer', 0.003, 'm'),
        P('ratio', 'Layer growth', 1.25),
      ],
      build(p, s) {
        if (!s || !s.outer || s.outer.length < 3) throw Error('Draw an outer boundary with at least three points.');
        let o = s.outer.slice(),
          n = s.names.slice();
        if (area(o) < 0) {
          o.reverse();
          n = n.slice(0, -1).reverse().concat(n.slice(-1));
        }
        return hybrid({
          loops: [
            outerLoop(
              o,
              n.map(z => ({ name: z || 'wall', wall: guessType(z || 'wall') === 'wall', h: p.h })),
            ),
            ...(s.bodies || []).map((b, i) => bodyLoop(b.curve ? b.pts : resample(b.pts, p.hb), b.name || 'body-' + (i + 1))),
          ],
          hmax: p.h,
          growth: 0.2,
          layers: { n: p.nl, first: p.first, ratio: p.ratio },
        });
      },
    },
    {
      id: 'stl',
      name: 'STL part in a wind tunnel (3D)',
      three: 1,
      stl: 1,
      params: [
        P('scale', 'Scale to metres', 0.001, '×'),
        P('cells', 'Cells across the part', 24),
        P('up', 'Upstream', 2, 'lengths'),
        P('down', 'Downstream', 4, 'lengths'),
        P('side', 'Each side', 2, 'lengths'),
        P('growth', 'Cell growth', 1.2),
        P('ground', 'Floor under part', 'no', '', { opts: ['no', 'yes'] }),
        P('gap', 'Gap above floor', 0, 'lengths'),
      ],
      build(p, tris) {
        if (!tris) throw Error('Choose an STL file first.');
        return tunnelSTL(tris, { ...p, ground: p.ground === 'yes' });
      },
    },
  ];
  MR.defaults = id => Object.fromEntries(MR.templates.find(t => t.id === id).params.map(p => [p.k, p.val]));
  MR.build = function (id, params, extra) {
    const t = MR.templates.find(t => t.id === id),
      p = { ...MR.defaults(id), ...params };
    MR.fine = p.fine || 1; // params.fine = 1.5 also shrinks the size gradients built into a shape, so a finer mesh is finer everywhere
    let m = t.build(p, extra);
    if (m.dim === 2 && !m.axi && params && params.depth > 0) {
      const n = Math.max(1, Math.round(params.nz || 8)),
        d = params.depth;
      m = sweep(m, n, (x, y, s) => [x, y, (d * s) / n], ['back-side', 'front-side']);
    }
    return m;
  };
  Object.assign(MR, {
    spacing,
    tensor,
    hybrid,
    sweep,
    readSTL,
    readMSH,
    writeMSH,
    tunnelSTL,
    naca,
    ellipse,
    cellPolys,
    guessType,
    nearestOnTri,
    area,
    from2D,
    renumber,
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
