/* Rillwork shape library: ready-made, adjustable geometry on top of mesh.js.
   Load it after mesh.js. The worker calls build(); the page only reads names, texts and parameters, so there is no DOM code here.
   Every entry: { id, group, name, text, params, build(p), suggest(setup) }. suggest() fills in sensible first conditions for that shape.
   Mesh settings work the same way everywhere: "Cells across" sets the element size, "First layer" is the height of the cell on the wall
   in metres (0 means automatic), and layers are thinned on their own when two walls are close together. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const PI = Math.PI,
    RAD = PI / 180;
  const P = (k, label, val, unit, extra) => ({ k, label, val, unit: unit || '', ...extra });
  const lim = (min, max, extra) => ({ min, max, ...extra });

  /* ---------- registering a shape: every number is checked against its limits before meshing ---------- */
  const shapes = [];
  function add(id, group, name, text, params, build, suggest, more) {
    const t = { id, group, name, text, params, ...more, suggest };
    t.build = (p0, extra) => {
      const p = { ...p0 };
      for (const q of params) {
        if (q.text) p[q.k] = String(p[q.k] === undefined ? q.val : p[q.k]);
        else if (q.opts) {
          if (!q.opts.includes(p[q.k])) throw Error(q.label + ': choose ' + q.opts.join(' or ') + '.');
        } else {
          const v = +p[q.k],
            u = q.unit ? ' ' + q.unit : '';
          if (p[q.k] === '' || !isFinite(v)) throw Error(q.label + ' needs a number.');
          if (q.min !== undefined && v < q.min) throw Error(q.label + ' must be at least ' + q.min + u + '.');
          if (q.max !== undefined && v > q.max) throw Error(q.label + ' must be at most ' + q.max + u + '.');
          p[q.k] = q.int ? Math.round(v) : v;
        }
      }
      const m = build(p, extra);
      if (t.types) setTypes(m, t.types);
      m.shape = id;
      return m;
    };
    shapes.push(t);
  }
  const setTypes = (m, types) => {
    for (const z of m.zones) if (types[z.name]) z.type = types[z.name];
    return m;
  };

  /* ---------- small geometry kit ---------- */
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const spin = (p, a, c = [0, 0]) => {
    const C = Math.cos(a),
      S = Math.sin(a),
      x = p[0] - c[0],
      y = p[1] - c[1];
    return [c[0] + x * C - y * S, c[1] + x * S + y * C];
  };
  const circle = (r, n, cx = 0, cy = 0, a0 = 0) =>
    Array.from({ length: n }, (_, i) => [cx + r * Math.cos(a0 + (2 * PI * i) / n), cy + r * Math.sin(a0 + (2 * PI * i) / n)]);
  const area = p => p.reduce((s, a, i) => s + a[0] * p[(i + 1) % p.length][1] - a[1] * p[(i + 1) % p.length][0], 0) / 2;
  const join = (...arrs) => arrs.reduce((p, q) => (p.length ? p.concat(q.slice(1)) : q.slice()), []);
  const smooth = t => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  // 'seam' is the shared line between two meshes that are joined later, never a wall
  const isWall = name => name !== 'seam' && MR.guessType(name) === 'wall';

  // positions 0..L in n steps whose lengths follow size(x)
  function spread(L, n, size) {
    const N = 4000,
      I = new Float64Array(N + 1);
    for (let i = 0; i < N; i++) I[i + 1] = I[i] + L / N / size(((i + 0.5) * L) / N);
    const out = [0];
    let k = 0;
    for (let j = 1; j < n; j++) {
      const v = (I[N] * j) / n;
      while (I[k + 1] < v) k++;
      out.push((L * (k + (v - I[k]) / (I[k + 1] - I[k]))) / N);
    }
    out.push(L);
    return out;
  }
  // one grid direction from a to b: cells of size h, shrinking to ha at a and hb at b
  function seg(a, b, h, ha, hb, g = 0.2) {
    const L = b - a,
      A = Math.min(ha || h, h),
      B = Math.min(hb || h, h);
    const size = x => Math.min(h, A + g * x, B + g * (L - x));
    let I = 0;
    for (let i = 0; i < 400; i++) I += L / 400 / size(((i + 0.5) * L) / 400);
    const n = Math.max(1, Math.round(I));
    if (n > 4000) throw Error('That grid would need more than 4,000 cells in one direction. Use fewer cells across or a thicker first layer.');
    const out = spread(L, n, size).map(v => a + v);
    out[n] = b;
    return out;
  }
  // straight-sided grid with holes, with a size guard
  function grid(xs, ys, o) {
    if ((xs.length - 1) * (ys.length - 1) > 5e5) throw Error('That mesh would be over 500,000 cells. Use fewer cells across.');
    return MR.tensor(xs, ys, o);
  }

  // a closed outline made of straight runs and curves; walk it with the flow on the left
  class Outline {
    constructor(x, y) {
      this.p = [[x, y]];
      this.e = [];
    }
    line(x, y, name, h) {
      this.e.push({ name, wall: isWall(name), h });
      this.p.push([x, y]);
      return this;
    }
    // straight run whose spacing follows size(distance from its start)
    run(x, y, name, size) {
      const a = this.p[this.p.length - 1],
        L = Math.hypot(x - a[0], y - a[1]);
      let I = 0;
      for (let i = 0; i < 400; i++) I += L / 400 / size(((i + 0.5) * L) / 400);
      const s = spread(L, Math.max(1, Math.round(I)), size);
      return this.curve(
        s.slice(1).map(v => [a[0] + ((x - a[0]) * v) / L, a[1] + ((y - a[1]) * v) / L]),
        name,
      );
    }
    curve(pts, name) {
      const wall = isWall(name);
      for (const q of pts) {
        this.e.push({ name, wall, n: 1 });
        this.p.push(q);
      }
      return this;
    }
    arc(cx, cy, r, a0, a1, name, h) {
      const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) * r) / h));
      return this.curve(
        Array.from({ length: n }, (_, i) => {
          const a = a0 + ((a1 - a0) * (i + 1)) / n;
          return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
        }),
        name,
      );
    }
    /* Straight run made of a few pieces: size hb over the last lb, doubling its way up to h.
       Unlike run(), the piece at the end stays one edge, so wall layers can meet cleanly in an inside corner there. */
    ease(x, y, name, h, hb, lb) {
      const a = this.p[this.p.length - 1],
        L = Math.hypot(x - a[0], y - a[1]),
        cuts = [];
      let d = lb,
        q = hb;
      while (d < 0.8 * L && q < 0.75 * h) {
        cuts.unshift([L - d, q]);
        q *= 1.8;
        d += 2.2 * lb * (q / hb);
      }
      let z = Math.min(h, q);
      for (const [at, size] of cuts) {
        this.line(a[0] + ((x - a[0]) * at) / L, a[1] + ((y - a[1]) * at) / L, name, z);
        z = size;
      }
      return this.line(x, y, name, z);
    }
    // the same with the fine end first
    easeOut(x, y, name, h, hb, lb) {
      const a = this.p[this.p.length - 1],
        o = new Outline(x, y).ease(a[0], a[1], name, h, hb, lb);
      for (let i = o.e.length - 1; i >= 0; i--) this.line(o.p[i][0], o.p[i][1], name, o.e[i].h);
      return this;
    }
    // finished loop; the last point must have returned to the first
    loop() {
      const n = this.p.length - 1;
      if (dist(this.p[0], this.p[n]) > 1e-9 * (1 + Math.abs(this.p[0][0]) + Math.abs(this.p[0][1]))) throw Error('Outline is not closed.');
      return { pts: this.p.slice(0, n), edges: this.e };
    }
  }
  // turn a loop so the flow is on its left: outer boundaries run anticlockwise, bodies clockwise
  function facing(loop, outer) {
    if (area(loop.pts) > 0 === outer) return loop;
    const n = loop.pts.length;
    return {
      pts: loop.pts.slice().reverse(),
      edges: loop.edges
        .slice(0, n - 1)
        .reverse()
        .concat(loop.edges.slice(n - 1)),
    };
  }
  const ring = (pts, name, outer = false, wall = isWall(name)) => facing({ pts, edges: pts.map(() => ({ name, wall, n: 1 })) }, outer);
  /* The section of a body carried on past its free end. Its cells start as thin as the wall layers on the other side of the outline:
     a thick cell right beside a paper-thin one loses touch with it, and a gas then runs away there. */
  function pastEnd(pts, lay, hmax, growth) {
    if (!lay || !(lay.n > 0)) return MR.hybrid({ loops: [ring(pts, 'seam', true)], hmax, growth });
    const L = ring(pts, 'seam', true, true),
      P = L.pts,
      n = P.length,
      T = lay.ratio > 1 ? (lay.first * (lay.ratio ** lay.n - 1)) / (lay.ratio - 1) : lay.first * lay.n,
      // how far it is to the other side, looking inwards
      reach = P.map((p, i) => {
        const a = P[(i + n - 1) % n],
          b = P[(i + 1) % n],
          l = dist(a, b) || 1,
          u = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
        let d = Infinity;
        for (let k = 0; k < n; k++) {
          const q = P[k],
            r = P[(k + 1) % n];
          if (k === i || (k + 1) % n === i) continue;
          const e = [r[0] - q[0], r[1] - q[1]],
            w = [q[0] - p[0], q[1] - p[1]],
            det = u[0] * e[1] - u[1] * e[0];
          if (Math.abs(det) < 1e-300) continue;
          const s = (w[0] * e[1] - w[1] * e[0]) / det,
            t = (w[0] * u[1] - w[1] * u[0]) / det;
          if (s > 0 && t >= -1e-9 && t <= 1 + 1e-9) d = Math.min(d, s);
        }
        return Math.min(T, 0.3 * d);
      });
    for (let pass = 0; pass < 2; pass++)
      for (let q = 0; q < 2 * n; q++) {
        const i = pass ? 2 * n - 1 - q : q,
          j = pass ? i + 1 : i + n - 1;
        reach[i % n] = Math.min(reach[i % n], reach[j % n] + 0.4 * dist(P[i % n], P[j % n]));
      }
    for (const share of [1, 0.6, 0.35])
      try {
        return MR.hybrid({ loops: [{ ...L, thick: reach.map(x => (share * x) / T) }], hmax, growth, layers: lay });
      } catch (e) {
        // a shape too tight for these layers: try thinner ones, then none
      }
    return MR.hybrid({ loops: [ring(pts, 'seam', true)], hmax, growth });
  }
  // polygon with rounded corners: names[i] is the side from corner i to corner i + 1, r one radius or one per corner
  function rounded(pts, names, r, h, hArc) {
    const n = pts.length,
      cut = pts.map((p, i) => {
        const a = pts[(i + n - 1) % n],
          b = pts[(i + 1) % n],
          R = Array.isArray(r) ? r[i] : r,
          la = dist(a, p),
          lb = dist(b, p),
          u = [(a[0] - p[0]) / la, (a[1] - p[1]) / la],
          v = [(b[0] - p[0]) / lb, (b[1] - p[1]) / lb],
          th = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1])));
        if (!R || th > PI - 0.02) return [p];
        const t = Math.min(R / Math.tan(th / 2), 0.45 * la, 0.45 * lb),
          rr = t * Math.tan(th / 2),
          A = [p[0] + t * u[0], p[1] + t * u[1]],
          B = [p[0] + t * v[0], p[1] + t * v[1]],
          d = rr / Math.sin(th / 2),
          w = [u[0] + v[0], u[1] + v[1]],
          lw = Math.hypot(w[0], w[1]),
          C = [p[0] + (d * w[0]) / lw, p[1] + (d * w[1]) / lw],
          a0 = Math.atan2(A[1] - C[1], A[0] - C[0]);
        let da = Math.atan2(B[1] - C[1], B[0] - C[0]) - a0;
        while (da > PI) da -= 2 * PI;
        while (da < -PI) da += 2 * PI;
        const m = Math.max(2, Math.ceil((Math.abs(da) * rr) / (hArc || h)));
        return Array.from({ length: m + 1 }, (_, k) => [C[0] + rr * Math.cos(a0 + (da * k) / m), C[1] + rr * Math.sin(a0 + (da * k) / m)]);
      });
    const out = { pts: [], edges: [] };
    cut.forEach((c, i) => {
      const before = names[(i + n - 1) % n],
        arc = isWall(before) ? before : names[i];
      c.forEach((q, k) => {
        out.pts.push(q);
        out.edges.push(
          k < c.length - 1
            ? { name: arc, wall: isWall(arc), n: 1 }
            : { name: names[i], wall: isWall(names[i]), h: typeof h === 'function' ? h(i) : h },
        );
      });
    });
    return out;
  }
  // thin curved strip with round ends around a centre line
  function strip(line, t, m = 4) {
    const n = line.length,
      nrm = line.map((p, i) => {
        const a = line[Math.max(0, i - 1)],
          b = line[Math.min(n - 1, i + 1)],
          l = dist(a, b);
        return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
      }),
      side = s => line.map((p, i) => [p[0] + (s * t * nrm[i][0]) / 2, p[1] + (s * t * nrm[i][1]) / 2]);
    const cap = (p, a0) =>
      Array.from({ length: m - 1 }, (_, k) => [
        p[0] + (t / 2) * Math.cos(a0 - (PI * (k + 1)) / m),
        p[1] + (t / 2) * Math.sin(a0 - (PI * (k + 1)) / m),
      ]);
    const e = nrm[n - 1],
      b = nrm[0];
    return [...side(1), ...cap(line[n - 1], Math.atan2(e[1], e[0])), ...side(-1).reverse(), ...cap(line[0], Math.atan2(-b[1], -b[0]))];
  }

  // wall layers from the shared settings; room is the free distance between two facing walls
  const stack = (f, n, r) => (Math.abs(r - 1) < 1e-6 ? f * n : (f * (r ** n - 1)) / (r - 1));
  function layers(p, h, room = Infinity) {
    let n = Math.round(p.nl || 0);
    const r = p.ratio || 1.2,
      most = 0.36 * room;
    if (n < 1) return { n: 0, first: h, ratio: r };
    if (!(p.first > 0)) return { n, first: Math.min((0.6 * h) / r ** (n - 1), most / stack(1, n, r)), ratio: r };
    while (n > 0 && stack(p.first, n, r) > most) n--;
    if (!n) throw Error('The first layer is too thick for the narrowest gap. Make it thinner, or set it to 0 for automatic.');
    return { n, first: p.first, ratio: r };
  }
  const LAYERS = (nl = 5, ratio = 1.25) => [
    P('nl', 'Wall layers', nl, '', lim(0, 40, { int: 1 })),
    P('first', 'First layer (0 = automatic)', 0, 'm', lim(0, 1)),
    P('ratio', 'Layer growth', ratio, '', lim(1, 1.6)),
  ];
  const FIRST = P('first', 'First cell at walls (0 = automatic)', 0, 'm', lim(0, 1));
  // size of the cell on a wall in a straight grid
  const wallCell = (p, h, k = 0.3) => (p.first > 0 ? Math.min(p.first, h) : k * h);

  /* Let the layers on a long wall thicken where its cells get long, far from the body, so the cells above match them in size. */
  function relax(loop, lay, name, k = 0.45) {
    const T = stack(lay.first, lay.n, lay.ratio),
      n = loop.pts.length;
    if (!lay.n) return loop;
    loop.thick = loop.pts.map((p, i) => {
      let s = 0,
        c = 0;
      for (const j of [(i + n - 1) % n, i])
        if (loop.edges[j].name === name) {
          s += dist(loop.pts[j], loop.pts[(j + 1) % n]);
          c++;
        }
      return c ? Math.max(1, (k * s) / c / T) : 1;
    });
    loop.first = loop.thick.map(f => f * lay.first);
    return loop;
  }

  // join 2D meshes along shared boundaries: names in seams disappear and become interior faces
  function weld(parts, seams, o = {}) {
    const nodes = [],
      cells = [],
      which = [],
      at = new Map(),
      tags = new Map();
    const N = parts.reduce((s, m) => s + m.nodes.length / 3, 0);
    parts.forEach((m, q) => {
      const id = new Int32Array(m.nodes.length / 3).fill(-1);
      for (const z of m.zones)
        if (seams.includes(z.name))
          for (let k = 2 * z.start; k < 2 * (z.start + z.count); k++) {
            const v = m.fN[k];
            if (id[v] >= 0) continue;
            const key = m.nodes[3 * v].toPrecision(11) + ',' + m.nodes[3 * v + 1].toPrecision(11);
            if (!at.has(key)) {
              at.set(key, nodes.length);
              nodes.push([m.nodes[3 * v], m.nodes[3 * v + 1]]);
            }
            id[v] = at.get(key);
          }
      for (let v = 0; v < id.length; v++)
        if (id[v] < 0) {
          id[v] = nodes.length;
          nodes.push([m.nodes[3 * v], m.nodes[3 * v + 1]]);
        }
      for (const z of m.zones)
        if (!seams.includes(z.name))
          for (let f = z.start; f < z.start + z.count; f++) {
            const a = id[m.fN[2 * f]],
              b = id[m.fN[2 * f + 1]];
            tags.set(Math.min(a, b) * N + Math.max(a, b), z.name);
          }
      for (const c of MR.cellPolys(m)) {
        cells.push(c.map(v => id[v]));
        which.push(q);
      }
    });
    const m = MR.from2D(
      nodes,
      cells,
      (a, b) => {
        const z = tags.get(Math.min(a, b) * N + Math.max(a, b));
        if (!z) throw Error('The mesh parts do not meet along their shared line. Try a slightly different cell count.');
        return z;
      },
      { axi: o.axi, renumber: false },
    );
    if (o.zones) {
      m.cellZones = [];
      const idx = o.zones.map(z => {
        let k = m.cellZones.findIndex(q => q.name === z.name);
        if (k < 0) k = m.cellZones.push({ name: z.name, type: z.type || 'fluid' }) - 1;
        return k;
      });
      which.forEach((q, c) => (m.cellZone[c] = idx[q]));
    }
    return m;
  }
  // structured ring between two circles; eccentric circles allowed
  function annulus(r1, r2, rs, nt, names, o = {}) {
    const nr = rs.length - 1,
      nodes = [],
      cells = [],
      ex = o.shift || 0;
    for (let j = 0; j <= nr; j++)
      for (let i = 0; i < nt; i++) {
        const a = (o.a0 || 0) + (2 * PI * i) / nt,
          t = rs[j];
        nodes.push([(1 - t) * (ex + r1 * Math.cos(a)) + t * r2 * Math.cos(a), (1 - t) * r1 * Math.sin(a) + t * r2 * Math.sin(a)]);
      }
    for (let j = 0; j < nr; j++)
      for (let i = 0; i < nt; i++) {
        const k = (i + 1) % nt;
        cells.push([j * nt + i, (j + 1) * nt + i, (j + 1) * nt + k, j * nt + k]);
      }
    return MR.from2D(nodes, cells, a => (a < nt ? names[0] : names[1]));
  }

  /* Stack layers of a 2D mesh into 3D, leaving some cells out.
     keep(x, y, s, zone) decides which prisms exist; side, cut, back and front name the boundary faces. */
  function prism(m, ns, place, o = {}) {
    const nn = m.nodes.length / 3,
      nc = m.nc,
      polys = MR.cellPolys(m),
      mid = polys.map(p => {
        let x = 0,
          y = 0;
        for (const v of p) {
          x += m.nodes[3 * v] / p.length;
          y += m.nodes[3 * v + 1] / p.length;
        }
        return [x, y];
      });
    if (nc * ns > 6e5) throw Error('That mesh would have about ' + Math.round((nc * ns) / 1000) + ',000 cells. Use fewer cells across or along.');
    const id = new Int32Array(nc * ns).fill(-1),
      zoneOf = [];
    let n = 0;
    for (let s = 0; s < ns; s++)
      for (let c = 0; c < nc; c++)
        if (!o.keep || o.keep(mid[c][0], mid[c][1], s, m.cellZones[m.cellZone[c]].name)) {
          id[s * nc + c] = n++;
          zoneOf.push(o.zone ? o.zone(mid[c][0], mid[c][1], s, m.cellZone[c]) : m.cellZone[c]);
        }
    const inner = [],
      B = new Map(),
      put = (name, q, c) => (B.get(name) || B.set(name, []).get(name)).push([q, c]);
    const wall = (f, s) => {
      const a = m.fN[2 * f],
        b = m.fN[2 * f + 1];
      return [a + s * nn, b + s * nn, b + (s + 1) * nn, a + (s + 1) * nn];
    };
    const cut = o.cut || (() => 'body'),
      name = (v, ...a) => (typeof v === 'function' ? v(...a) : v);
    for (let s = 0; s < ns; s++) {
      for (let f = 0; f < m.nInt; f++) {
        const p = m.owner[f],
          q = m.neigh[f],
          a = id[s * nc + p],
          b = id[s * nc + q];
        if (a >= 0 && b >= 0) inner.push([wall(f, s), a, b]);
        else if (a >= 0 || b >= 0) {
          const g = a >= 0 ? q : p;
          put(cut(mid[g][0], mid[g][1], s, 'side'), wall(f, s), a >= 0 ? a : b);
        }
      }
      for (const z of m.zones)
        for (let f = z.start; f < z.start + z.count; f++) {
          const a = id[s * nc + m.owner[f]];
          if (a >= 0) put(o.side ? o.side(z.name, s, mid[m.owner[f]]) : z.name, wall(f, s), a);
        }
      for (let c = 0; c < nc; c++) {
        const a = id[s * nc + c],
          b = s ? id[(s - 1) * nc + c] : -2,
          q = () => polys[c].map(v => v + s * nn);
        if (b === -2) {
          if (a >= 0) put(name(o.back || 'back-side', mid[c][0], mid[c][1]), q(), a);
        } else if (a >= 0 && b >= 0) inner.push([q(), b, a]);
        else if (a >= 0 || b >= 0) put(cut(mid[c][0], mid[c][1], a >= 0 ? s - 1 : s, 'end'), q(), a >= 0 ? a : b);
        if (s === ns - 1 && a >= 0)
          put(
            name(o.front || 'front-side', mid[c][0], mid[c][1]),
            polys[c].map(v => v + ns * nn),
            a,
          );
      }
    }
    // pack, dropping unused points
    const use = new Int32Array(nn * (ns + 1)).fill(-1),
      X = [],
      fOff = [0],
      fN = [],
      owner = [],
      neigh = [],
      zones = [];
    const face = (q, a, b) => {
      for (const v of q) {
        if (use[v] < 0) {
          use[v] = X.length / 3;
          const s = Math.floor(v / nn),
            i = v - s * nn;
          X.push(...place(m.nodes[3 * i], m.nodes[3 * i + 1], s));
        }
        fN.push(use[v]);
      }
      fOff.push(fN.length);
      owner.push(a);
      neigh.push(b);
    };
    for (const [q, a, b] of inner) face(q, a, b);
    const nInt = owner.length;
    for (const [z, L] of B) {
      zones.push({ name: z, type: MR.guessType(z), start: owner.length, count: L.length });
      for (const [q, a] of L) face(q, a, -1);
    }
    return {
      dim: 3,
      nodes: Float64Array.from(X),
      fOff: Int32Array.from(fOff),
      fN: Int32Array.from(fN),
      owner: Int32Array.from(owner),
      neigh: Int32Array.from(neigh),
      nInt,
      nf: owner.length,
      nc: n,
      zones,
      cellZone: Int32Array.from(zoneOf),
      cellZones: o.cellZones || m.cellZones,
    };
  }

  /* ---------- airfoil sections ---------- */
  function spline(t, y) {
    const n = t.length,
      m = new Float64Array(n),
      c = new Float64Array(n),
      d = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const a = t[i] - t[i - 1],
        b = t[i + 1] - t[i],
        w = 2 * (a + b) - a * c[i - 1];
      c[i] = b / w;
      d[i] = (6 * ((y[i + 1] - y[i]) / b - (y[i] - y[i - 1]) / a) - a * d[i - 1]) / w;
    }
    for (let i = n - 2; i > 0; i--) m[i] = d[i] - c[i] * m[i + 1];
    let k = 0;
    return x => {
      if (x < t[k] || x > t[k + 1]) {
        let lo = 0,
          hi = n - 1;
        while (hi - lo > 1) {
          const q = (lo + hi) >> 1;
          t[q] > x ? (hi = q) : (lo = q);
        }
        k = lo;
      }
      const h = t[k + 1] - t[k],
        a = (t[k + 1] - x) / h,
        b = (x - t[k]) / h;
      return a * y[k] + b * y[k + 1] + (((a ** 3 - a) * m[k] + (b ** 3 - b) * m[k + 1]) * h * h) / 6;
    };
  }
  // thickness of the classic four- and five-digit families, half thickness at x for thickness ratio t
  const half = (x, t) => 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1015 * x ** 4);
  // camber line and slope for a four- or five-digit code
  function camber(code) {
    if (/^\d{4}$/.test(code)) {
      const m = +code[0] / 100,
        p = +code[1] / 10;
      if (!m || !p) return { t: +code.slice(2) / 100, y: () => 0, s: () => 0 };
      return {
        t: +code.slice(2) / 100,
        y: x => (x < p ? (m / p / p) * (2 * p * x - x * x) : (m / (1 - p) ** 2) * (1 - 2 * p + 2 * p * x - x * x)),
        s: x => (x < p ? ((2 * m) / p / p) * (p - x) : ((2 * m) / (1 - p) ** 2) * (p - x)),
      };
    }
    // five digits: design lift, position of the camber peak, simple or reflexed (values tabulated by Abbott and von Doenhoff)
    const plain = { 1: [0.058, 361.4], 2: [0.126, 51.64], 3: [0.2025, 15.957], 4: [0.29, 6.643], 5: [0.391, 3.23] },
      reflex = { 2: [0.13, 51.99, 0.000764], 3: [0.217, 15.793, 0.00677], 4: [0.318, 6.52, 0.0303], 5: [0.441, 3.191, 0.1355] },
      T = /^[1-6][1-5][01]\d\d$/.test(code) ? (code[2] === '0' ? plain : reflex)[code[1]] : null;
    if (!T) throw Error('Enter a four-digit code such as 2412, or a five-digit one such as 23012.');
    const [r, k0, q] = T,
      k = (k0 * +code[0]) / 2 / 6,
      e = (1 - r) ** 3;
    if (q === undefined)
      return {
        t: +code.slice(3) / 100,
        y: x => (x < r ? k * (x ** 3 - 3 * r * x * x + r * r * (3 - r) * x) : k * r ** 3 * (1 - x)),
        s: x => (x < r ? k * (3 * x * x - 6 * r * x + r * r * (3 - r)) : -k * r ** 3),
      };
    return {
      t: +code.slice(3) / 100,
      y: x => k * ((x < r ? 1 : q) * (x - r) ** 3 - q * e * x - r ** 3 * x + r ** 3),
      s: x => k * (3 * (x < r ? 1 : q) * (x - r) ** 2 - q * e - r ** 3),
    };
  }
  // outline from the trailing edge over the top to the nose and back underneath
  function fromCamber(C, y, s, t) {
    const up = [],
      lo = [];
    for (let i = 0; i <= 100; i++) {
      const x = (1 - Math.cos((PI * i) / 100)) / 2,
        h = half(x, t),
        a = Math.atan(s(x));
      up.push([x - h * Math.sin(a), y(x) + h * Math.cos(a)]);
      lo.push([x + h * Math.sin(a), y(x) - h * Math.cos(a)]);
    }
    return up.reverse().concat(lo.slice(1));
  }
  function fromCode(code) {
    const C = camber(
      String(code)
        .trim()
        .replace(/^naca\s*/i, ''),
    );
    if (C.t < 0.04 || C.t > 0.4) throw Error('The last two digits give the thickness: use 04 to 40.');
    return fromCamber(C, C.y, C.s, C.t);
  }
  // pasted coordinates: one loop from the trailing edge (Selig order), or upper and lower lists from the nose (Lednicer order)
  function fromText(text) {
    const num = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?',
      re = new RegExp('^\\s*(' + num + ')[\\s,;]+(' + num + ')\\s*$');
    let q = String(text)
      .split(/\r?\n/)
      .map(l => re.exec(l))
      .filter(Boolean)
      .map(m => [+m[1], +m[2]]);
    if (q.length < 10) throw Error('Paste at least 10 points, one x and one y on each line.');
    let split = 0;
    if (q[0][0] >= 3 && q[0][1] >= 3 && q[0].every(v => Math.abs(v - Math.round(v)) < 1e-9)) {
      split = Math.round(q[0][0]);
      q = q.slice(1);
    } else {
      const x = q.map(a => a[0]),
        lo = Math.min(...x),
        w = Math.max(...x) - lo;
      if (x[0] < lo + 0.1 * w) for (let i = 1; i < q.length; i++) if (x[i] < lo + 0.1 * w && x[i - 1] > lo + 0.8 * w) split = i;
    }
    if (split)
      q = q
        .slice(0, split)
        .reverse()
        .concat(q.slice(split + (dist(q[0], q[split] || [9, 9]) < 1e-6 ? 1 : 0)));
    q = q.filter((a, i) => !i || dist(a, q[i - 1]) > 1e-7);
    // start at the trailing edge and run over the top
    const x = q.map(a => a[0]),
      lo = Math.min(...x),
      hi = Math.max(...x),
      w = hi - lo;
    if (!(w > 0)) throw Error('Those points do not form a section.');
    if (x[0] < hi - 0.05 * w) {
      const i = x.indexOf(hi);
      q = q.slice(i).concat(q.slice(0, i));
    }
    if (area(q) < 0) q.reverse();
    const y0 = q[x.indexOf(lo) % q.length][1];
    const out = q.map(a => [(a[0] - lo) / w, (a[1] - y0) / w]);
    if (Math.abs(area(out)) < 0.005) throw Error('Those points enclose almost no area. Check their order.');
    return out;
  }
  /* Even, well-graded outline of a section: n steps per side, packed at the nose, with the trailing edge rounded to thickness te
     so wall layers can wrap around it. Returned anticlockwise. */
  function section(raw, n, te, tight = 1) {
    const S = [0];
    for (let i = 1; i < raw.length; i++) S.push(S[i - 1] + dist(raw[i], raw[i - 1]));
    const X = spline(
        S,
        raw.map(p => p[0]),
      ),
      Y = spline(
        S,
        raw.map(p => p[1]),
      ),
      L = S[S.length - 1],
      at = s => [X(s), Y(s)],
      T = [(raw[0][0] + raw[raw.length - 1][0]) / 2, (raw[0][1] + raw[raw.length - 1][1]) / 2];
    let nose = 0,
      far = 0;
    for (let i = 0; i <= 4000; i++) {
      const d = dist(at((L * i) / 4000), T);
      if (d > far) {
        far = d;
        nose = (L * i) / 4000;
      }
    }
    const pair = f => [at(f * nose), at(L - f * (L - nose))];
    let f = 0;
    while (f < 0.25 && dist(...pair(f)) < te * far) f += 0.0005;
    const [A, B] = pair(f),
      M = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2],
      rc = dist(A, B) / 2,
      b0 = Math.atan2(B[1] - M[1], B[0] - M[0]);
    const cap = [1, 2, 3].map(k => [M[0] + rc * Math.cos(b0 + (PI * k) / 4), M[1] + rc * Math.sin(b0 + (PI * k) / 4)]);
    const size = (end, tip) => s => Math.min(0.0035 * tight + 0.12 * Math.abs(s - tip), 0.009 + 0.12 * Math.abs(s - end)) * far;
    const L1 = nose - f * nose,
      L2 = (L - nose) * (1 - f);
    const up = spread(L1, n, x => size(0, L1 / far)(x / far)).map(s => at(f * nose + s)),
      dn = spread(L2, n, x => size(L2 / far, 0)(x / far)).map(s => at(nose + s));
    return up.concat(dn.slice(1), cap);
  }
  const placed = (pts, c, a, x0 = 0, y0 = 0) => pts.map(p => spin([c * (p[0] - 0.25), c * p[1]], a).map((v, i) => v + (i ? y0 : x0)));
  const gapTo = (pts, poly) => {
    let d = 1e300;
    for (const p of pts)
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i],
          b = poly[(i + 1) % poly.length],
          ux = b[0] - a[0],
          uy = b[1] - a[1],
          t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / (ux * ux + uy * uy || 1)));
        d = Math.min(d, Math.hypot(p[0] - a[0] - t * ux, p[1] - a[1] - t * uy));
      }
    return d;
  };
  const farBox = (x0, x1, y0, y1, h, names) =>
    new Outline(x0, y0).line(x1, y0, names[0], h).line(x1, y1, names[1], h).line(x0, y1, names[2], h).line(x0, y0, names[3], h).loop();

  /* ---------- starting conditions ---------- */
  const AIR = { name: 'air', rho: 1.225, mu: 1.7894e-5, cp: 1006.43, kt: 0.0242, M: 28.966 },
    WATER = { name: 'water', rho: 998.2, mu: 1.003e-3, cp: 4182, kt: 0.6 };
  const fluid = (s, f, more) => Object.assign(s.material, f, more);
  const bc = (s, name, type, v) => {
    const old = s.bc[name];
    if (!old && Object.keys(s.bc).length) return; // that boundary is not part of this version of the shape
    s.bc[name] = { ...(MR.defaultBC ? MR.defaultBC(type, name) : {}), ...(old && old.type === type ? old : {}), type, ...v };
  };
  const inlet = (s, U, v, name = 'inlet') => bc(s, name, 'velocity-inlet', { U, ...v });
  // reference values for force coefficients: per metre of depth in 2D
  const refer = (s, U, L, A = L) => Object.assign(s.ref, { U, L, A, rho: s.material.rho });
  const turbulent = (s, visc = 'sst') => {
    s.models.visc = visc;
  };

  /* ====================================================================================================
     External flow
     ==================================================================================================== */
  const EXT = 'External flow',
    INT = 'Inside flow',
    HEAT = 'Heat transfer',
    ROT = 'Rotating parts',
    D3 = '3D shapes';
  const SEC = [P('n', 'Points per side', 70, '', lim(16, 300, { int: 1 })), P('te', 'Trailing edge thickness', 0.25, '% chord', lim(0.05, 3))],
    FOIL = [
      P('nl', 'Wall layers', 18, '', lim(0, 45, { int: 1 })),
      P('first', 'First layer', 3e-4, 'chords', lim(1e-7, 0.02)),
      P('ratio', 'Layer growth', 1.22, '', lim(1, 1.5)),
    ],
    foilLayers = (p, room) => layers({ nl: p.nl, first: p.first * p.c, ratio: p.ratio }, p.c, room);
  const wake = (te, c, h) => ({ x0: te[0], x1: te[0] + 1.4 * c, y0: te[1] - 0.07 * c, y1: te[1] + 0.07 * c, h });

  add(
    'foil',
    EXT,
    'Airfoil, any section',
    'A single wing section in a wide stream, from a four- or five-digit code or from pasted coordinates.',
    [
      P('from', 'Section from', 'code', '', { opts: ['code', 'pasted points'] }),
      P('code', 'NACA code (4 or 5 digits)', '23012', '', { text: 1 }),
      P('pts', 'Points, one x y per line', '', '', { text: 1, lines: 10 }),
      P('c', 'Chord', 1, 'm', lim(1e-4, 1e3)),
      P('aoa', 'Angle of attack', 4, '°', lim(-30, 30)),
      P('R', 'Far boundary', 15, 'chords', lim(4, 100)),
      P('hmax', 'Largest element', 1.6, 'chords', lim(0.2, 10)),
      ...SEC,
      ...FOIL,
    ],
    p => {
      const c = p.c,
        s = section(p.from === 'code' ? fromCode(p.code) : fromText(p.pts), p.n, p.te / 100),
        b = placed(s, c, -p.aoa * RAD),
        R = p.R * c,
        te = b[0];
      return MR.hybrid({
        loops: [farBox(-R, 1.4 * R, -R, R, p.hmax * c, ['bottom-side', 'outlet', 'top-side', 'inlet']), ring(b, 'airfoil')],
        hmax: p.hmax * c,
        growth: 0.14,
        refine: [wake(te, c, 0.045 * c)],
        layers: foilLayers(p),
      });
    },
    s => {
      fluid(s, AIR);
      turbulent(s);
      inlet(s, 30, { TI: 1, mr: 3 });
      refer(s, 30, 1);
    },
  );

  add(
    'flap',
    EXT,
    'Wing section with flap',
    'A main wing section with a separate flap behind it, so you can see how the slot keeps the flow attached and adds lift.',
    [
      P('code', 'Main section (NACA code)', '23012', '', { text: 1 }),
      P('fcode', 'Flap section (NACA code)', '0012', '', { text: 1 }),
      P('c', 'Main chord', 1, 'm', lim(1e-4, 1e3)),
      P('cf', 'Flap chord', 0.3, 'chords', lim(0.1, 0.6)),
      P('dl', 'Flap angle', 20, '°', lim(-10, 45)),
      P('gap', 'Slot width', 0.02, 'chords', lim(0.008, 0.1)),
      P('over', 'Overlap', 0.005, 'chords', lim(-0.05, 0.05)),
      P('aoa', 'Angle of attack', 4, '°', lim(-20, 25)),
      P('R', 'Far boundary', 15, 'chords', lim(4, 100)),
      P('hmax', 'Largest element', 1.6, 'chords', lim(0.2, 10)),
      ...SEC,
      ...FOIL,
    ],
    p => {
      const c = p.c,
        a = -p.aoa * RAD,
        main = placed(section(fromCode(p.code), p.n, p.te / 100), 1, 0),
        tail = main.reduce((q, v) => (v[0] > q[0] ? v : q)),
        raw = section(fromCode(p.fcode), Math.max(16, Math.round(p.n * 0.75)), (0.8 * p.te) / 100),
        flap = raw.map(v => spin([p.cf * v[0], p.cf * v[1]], -p.dl * RAD)),
        nose = Math.min(...flap.map(v => v[0])),
        near = main.filter(v => v[0] > tail[0] - 0.12);
      const put = dy => flap.map(v => [v[0] - nose + tail[0] - p.over, v[1] + dy]);
      let lo = tail[1] - 0.5,
        hi = tail[1];
      for (let i = 0; i < 50; i++) {
        const y = (lo + hi) / 2;
        gapTo(near, put(y)) > p.gap && !put(y).some(v => v[1] > tail[1] && v[0] < tail[0]) ? (lo = y) : (hi = y);
      }
      const turn = L => L.map(v => spin([c * v[0], c * v[1]], a)),
        A = turn(main),
        B = turn(put(lo)),
        R = p.R * c,
        slot = Math.min(gapTo(A, B), gapTo(B, A));
      if (slot < 0.5 * p.gap * c) throw Error('The flap touches the main section. Increase the slot width or reduce the overlap.');
      return MR.hybrid({
        loops: [farBox(-R, 1.4 * R, -R, R, p.hmax * c, ['bottom-side', 'outlet', 'top-side', 'inlet']), ring(A, 'main-wing'), ring(B, 'flap')],
        hmax: p.hmax * c,
        growth: 0.14,
        refine: [wake(B[0], c, 0.045 * c)],
        layers: foilLayers(p, slot),
      });
    },
    s => {
      fluid(s, AIR);
      turbulent(s);
      inlet(s, 30, { TI: 1, mr: 3 });
      refer(s, 30, 1);
    },
  );

  add(
    'foil-ground',
    EXT,
    'Airfoil near the ground',
    'A wing section close to the ground, for ground effect or, turned upside down, a racing-car wing.',
    [
      P('code', 'NACA code (4 or 5 digits)', '4412', '', { text: 1 }),
      P('flip', 'Section', 'normal', '', { opts: ['normal', 'upside down'] }),
      P('c', 'Chord', 1, 'm', lim(1e-4, 1e3)),
      P('aoa', 'Angle of attack', 4, '°', lim(-20, 20)),
      P('h', 'Clearance under the section', 0.2, 'chords', lim(0.03, 5)),
      P('R', 'Far boundary', 12, 'chords', lim(4, 60)),
      P('hmax', 'Largest element', 1.4, 'chords', lim(0.2, 10)),
      ...SEC,
      ...FOIL,
    ],
    p => {
      const c = p.c,
        f = p.flip === 'normal' ? 1 : -1;
      let b = placed(section(fromCode(p.code), p.n, p.te / 100), c, -p.aoa * RAD).map(v => [v[0], f * v[1]]);
      if (f < 0) b.reverse();
      const low = Math.min(...b.map(v => v[1])),
        y0 = low - p.h * c,
        R = p.R * c,
        x0 = -R,
        x1 = 1.4 * R,
        near = Math.min(0.05, 0.3 * p.h) * c,
        size = x => Math.min(0.5 * p.hmax * c, near + 0.14 * Math.max(0, -0.35 * c - x, x - 1.1 * c));
      const out = new Outline(x0, y0).run(x1, y0, 'ground', d => size(x0 + d));
      out
        .line(x1, y0 + R, 'outlet', p.hmax * c)
        .line(x0, y0 + R, 'top-side', p.hmax * c)
        .line(x0, y0, 'inlet', p.hmax * c);
      const te = b.reduce((q, v) => (v[0] > q[0] ? v : q));
      const lay = foilLayers(p, p.h * c);
      return MR.hybrid({
        loops: [relax(out.loop(), lay, 'ground'), ring(b, 'airfoil')],
        hmax: p.hmax * c,
        growth: 0.14,
        refine: [wake(te, c, 0.045 * c)],
        layers: lay,
      });
    },
    s => {
      fluid(s, AIR);
      turbulent(s);
      inlet(s, 30, { TI: 1, mr: 3 });
      bc(s, 'ground', 'wall', { motion: 'moving', u: 30 });
      refer(s, 30, 1);
    },
  );

  add(
    'car',
    EXT,
    'Car side profile',
    'The side outline of a simple car body above a road, without wheels, for comparing roof and tail shapes.',
    [
      P('L', 'Length', 4.2, 'm', lim(0.05, 50)),
      P('H', 'Roof height', 1.4, 'm', lim(0.02, 20)),
      P('gc', 'Ground clearance', 0.2, 'm', lim(0.002, 5)),
      P('hood', 'Bonnet height', 58, '% of body', lim(30, 90)),
      P('ws', 'Windscreen angle', 32, '°', lim(15, 80)),
      P('sl', 'Rear slope', 25, '°', lim(0, 60)),
      P('sll', 'Rear slope length', 18, '% of length', lim(0, 30)),
      P('r', 'Edge rounding', 0.12, 'm', lim(0, 2)),
      P('n', 'Cells along the body', 90, '', lim(20, 400, { int: 1 })),
      P('nl', 'Wall layers', 8, '', lim(0, 30, { int: 1 })),
      P('first', 'First layer', 0.002, 'm', lim(1e-6, 0.1)),
      P('ratio', 'Layer growth', 1.25, '', lim(1, 1.5)),
    ],
    p => {
      const { L, H, gc } = p,
        b = H - gc;
      if (b < 0.1 * L) throw Error('The body is too flat. Raise the roof or lower the ground clearance.');
      const yh = gc + (b * p.hood) / 100,
        xr = L * (1 - p.sll / 100),
        yd = Math.max(H - Math.tan(p.sl * RAD) * (L - xr), gc + 0.3 * b),
        xw = 0.27 * L,
        xt = xw + (H - yh) / Math.tan(p.ws * RAD);
      if (xt > xr - 0.05 * L) throw Error('The windscreen runs into the rear slope. Use a steeper windscreen or a shorter slope.');
      const pts = [
        [0.03 * L, gc],
        [0.95 * L, gc],
        [L, gc + 0.12 * b],
        [L, yd],
        [xr, H],
        [xt, H],
        [xw, yh],
        [0.03 * L, yh - 0.12 * b],
        [0, gc + 0.42 * b],
        [0, gc + 0.12 * b],
      ];
      const keep = pts.filter((q, i) => dist(q, pts[(i + 1) % pts.length]) > 1e-6 * L),
        r = Math.min(p.r, 0.2 * b),
        h = L / p.n,
        car = facing(
          rounded(
            keep,
            keep.map(() => 'car'),
            r,
            h,
            Math.max(0.35 * h, 0.35 * r),
          ),
          false,
        ),
        far = 0.7 * L,
        x0 = -3 * L,
        x1 = 7 * L,
        near = Math.min(h, 0.35 * gc),
        out = new Outline(x0, 0).run(x1, 0, 'road', d => Math.min(0.45 * far, near + 0.15 * Math.max(0, -0.05 * L - (x0 + d), x0 + d - 1.3 * L)));
      out
        .line(x1, 4 * L, 'outlet', far)
        .line(x0, 4 * L, 'top-side', far)
        .line(x0, 0, 'inlet', far);
      const lay = layers(p, h, gc);
      return MR.hybrid({
        loops: [relax(out.loop(), lay, 'road'), car],
        hmax: far,
        growth: 0.15,
        refine: [{ x0: L, x1: 2 * L, y0: gc, y1: 0.9 * H, h: 1.8 * h }],
        layers: lay,
      });
    },
    s => {
      fluid(s, AIR);
      turbulent(s);
      inlet(s, 30, { TI: 1, mr: 10 });
      bc(s, 'road', 'wall', { motion: 'moving', u: 30 });
      refer(s, 30, 4.2, 1.2);
    },
  );

  add(
    'building',
    EXT,
    'Buildings in the wind',
    'One or two buildings standing on the ground in a cross wind, with room for the wake behind them.',
    [
      P('two', 'Buildings', 'two', '', { opts: ['one', 'two'] }),
      P('H1', 'First height', 10, 'm', lim(0.01, 1000)),
      P('W1', 'First width', 10, 'm', lim(0.01, 1000)),
      P('gap', 'Street width', 12, 'm', lim(0.01, 1000)),
      P('H2', 'Second height', 20, 'm', lim(0.01, 1000)),
      P('W2', 'Second width', 10, 'm', lim(0.01, 1000)),
      P('up', 'Upstream', 5, 'heights', lim(2, 30)),
      P('down', 'Downstream', 14, 'heights', lim(3, 60)),
      P('top', 'Above', 5, 'heights', lim(2, 30)),
      P('n', 'Cells up the lower building', 16, '', lim(4, 80, { int: 1 })),
      FIRST,
    ],
    p => {
      const two = p.two === 'two',
        H = two ? Math.max(p.H1, p.H2) : p.H1,
        low = two ? Math.min(p.H1, p.H2) : p.H1,
        h = low / p.n,
        w = wallCell(p, h, 0.35),
        far = Math.max(h, H / 2.2),
        W = two ? [p.W1, p.gap, p.W2] : [p.W1];
      let x = 0,
        xs = seg(-p.up * H, 0, far, 0, w, 0.16);
      const B = [];
      W.forEach((d, i) => {
        if (i !== 1) B.push([x, x + d, i ? p.H2 : p.H1]);
        xs = join(xs, seg(x, x + d, h, w, w));
        x += d;
      });
      const end = x + p.down * H;
      xs = join(xs, seg(x, end, far, w, 0, 0.1));
      const lv = [...new Set(B.map(b => b[2]))].sort((a, b) => a - b);
      let ys = [0],
        y = 0;
      for (const v of lv) {
        ys = join(ys, seg(y, v, h, w, w));
        y = v;
      }
      ys = join(ys, seg(y, y + p.top * H, far, w, 0, 0.16));
      const in1 = (X, Y) => B.findIndex(b => X > b[0] - 1e-9 && X < b[1] + 1e-9 && Y < b[2] + 1e-9),
        top = ys[ys.length - 1];
      return grid(xs, ys, {
        mask: (X, Y) => in1(X, Y) < 0,
        tag: (X, Y, d) =>
          d === 'v' && X < xs[0] + 1e-9
            ? 'inlet'
            : d === 'v' && X > end - 1e-9
              ? 'outlet'
              : Y > top - 1e-9
                ? 'top-side'
                : in1(X, Y) >= 0
                  ? 'building-' + (in1(X, Y) + 1)
                  : 'ground',
      });
    },
    s => {
      fluid(s, AIR);
      turbulent(s, 'ke');
      inlet(s, 5, { TI: 10, mr: 50 });
      refer(s, 5, 10);
    },
  );

  add(
    'cascade',
    EXT,
    'Turbine or compressor blade row',
    'One passage of an endless row of blades: the top and bottom repeat, so a single blade stands for the whole row.',
    [
      P('c', 'Blade width along the axis', 0.1, 'm', lim(1e-4, 100)),
      P('b1', 'Blade angle at the front', 0, '°', lim(-70, 70)),
      P('b2', 'Blade angle at the back', -60, '°', lim(-75, 75)),
      P('t', 'Thickness', 16, '% chord', lim(4, 30)),
      P('s', 'Blade spacing', 0.85, 'widths', lim(0.4, 3)),
      P('up', 'Upstream', 0.8, 'widths', lim(0.4, 5)),
      P('down', 'Downstream', 1.4, 'widths', lim(0.5, 8)),
      P('n', 'Points per side', 60, '', lim(16, 250, { int: 1 })),
      P('nl', 'Wall layers', 10, '', lim(0, 40, { int: 1 })),
      P('first', 'First layer', 5e-4, 'widths', lim(1e-7, 0.05)),
      P('ratio', 'Layer growth', 1.25, '', lim(1, 1.5)),
    ],
    p => {
      const a = Math.tan(p.b1 * RAD),
        b = Math.tan(p.b2 * RAD),
        y = x => (x < 0 ? a * x : x > 1 ? a + (b - a) / 2 + b * (x - 1) : a * x + ((b - a) * x * x) / 2),
        sl = x => a + (b - a) * x,
        len = Math.hypot(1, y(1)),
        blade = section(fromCamber(null, y, sl, (p.t / 100) * len), p.n, 0.012, 1.4),
        h = p.s / 26,
        X = [-p.up];
      // side lines follow the blade's own curve half a pitch away, at even spacing along the line
      while (X[X.length - 1] < 1 + p.down) {
        const x = X[X.length - 1],
          k = x < 0 ? a : x > 1 ? b : sl(x);
        X.push(x + h / Math.hypot(1, k));
      }
      const e = X.length - 1,
        f = (1 + p.down + p.up) / (X[e] + p.up),
        line = X.map(x => -p.up + (x + p.up) * f).map(x => [x, y(x)]),
        lo = line.map(q => [q[0], q[1] - p.s / 2]),
        hi = line.map(q => [q[0], q[1] + p.s / 2]).reverse();
      const room = 2 * Math.min(gapTo(blade, lo), gapTo(blade, hi));
      if (room < 0.05) throw Error('The blades are too close together. Increase the spacing or reduce the thickness.');
      const S = L => L.map(q => [q[0] * p.c, q[1] * p.c]),
        A = S(lo),
        B = S(hi),
        o = new Outline(...A[0])
          .curve(A.slice(1), 'periodic-low')
          .line(...B[0], 'outlet', h * p.c)
          .curve(B.slice(1), 'periodic-high')
          .line(...A[0], 'inlet', h * p.c);
      const m = MR.hybrid({
        loops: [o.loop(), ring(S(blade), 'blade')],
        hmax: h * p.c,
        growth: 0.2,
        layers: layers({ nl: p.nl, first: p.first * p.c, ratio: p.ratio }, h * p.c, room * p.c),
      });
      return MR.pairPeriodic(m, 'periodic-low', 'periodic-high');
    },
    s => {
      fluid(s, AIR);
      turbulent(s);
      bc(s, 'inlet', 'velocity-inlet', { mode: 'components', U: 40, u: 40, v: 0, TI: 4, mr: 10 });
      refer(s, 40, 0.1);
    },
  );

  /* ====================================================================================================
     Inside flow
     ==================================================================================================== */
  const AXI = P('kind', 'Type', 'round (axisymmetric)', '', { opts: ['round (axisymmetric)', 'flat (half height)'] }),
    round = p => p.kind[0] === 'r',
    ACROSS = (label, val, min = 6, max = 200) => P('n', label, val, '', lim(min, max, { int: 1 }));

  add(
    'orifice',
    INT,
    'Orifice plate',
    'A pipe with a thin holed plate across it, the classic flow meter: the pressure drop tells you the flow rate.',
    [
      AXI,
      P('D', 'Pipe diameter or height', 0.1, 'm', lim(1e-5, 100)),
      P('d', 'Hole, share of the pipe', 0.5, '', lim(0.05, 0.95)),
      P('t', 'Plate thickness', 0.05, 'diameters', lim(0.005, 2)),
      P('L1', 'Upstream', 3, 'diameters', lim(0.5, 50)),
      P('L2', 'Downstream', 10, 'diameters', lim(2, 100)),
      ACROSS('Cells from centre to wall', 30),
      FIRST,
    ],
    p => {
      const R = p.D / 2,
        r = R * p.d,
        t = p.t * p.D,
        h = R / p.n,
        w = wallCell(p, h, 0.35),
        far = 4 * h,
        x1 = -p.L1 * p.D,
        x2 = t + p.L2 * p.D,
        ax = round(p);
      return grid(join(seg(x1, 0, far, 0, w, 0.18), seg(0, t, h, w, w), seg(t, x2, far, w, 0, 0.07)), join(seg(0, r, h, 0, w), seg(r, R, h, w, w)), {
        axi: ax,
        mask: (x, y) => y < r || x < 0 || x > t,
        tag: (x, y, d) =>
          y < 1e-9 * R
            ? ax
              ? 'axis'
              : 'symmetry'
            : d === 'v' && x < x1 + 1e-9 * R
              ? 'inlet'
              : d === 'v' && x > x2 - 1e-9 * R
                ? 'outlet'
                : y > R * (1 - 1e-9)
                  ? 'wall'
                  : 'plate',
      });
    },
    s => {
      fluid(s, WATER);
      turbulent(s);
      inlet(s, 1, { TI: 5, mr: 10 });
      refer(s, 1, 0.1);
    },
  );

  add(
    'expansion',
    INT,
    'Sudden expansion or contraction',
    'A duct that changes size in one step, showing the recirculation behind the step and the pressure it costs.',
    [
      AXI,
      P('D1', 'Diameter or height before', 0.05, 'm', lim(1e-5, 100)),
      P('D2', 'Diameter or height after', 0.1, 'm', lim(1e-5, 100)),
      P('L1', 'Length before', 4, 'larger diameters', lim(0.5, 100)),
      P('L2', 'Length after', 12, 'larger diameters', lim(1, 200)),
      ACROSS('Cells from centre to larger wall', 32),
      FIRST,
    ],
    p => {
      const a = p.D1 / 2,
        b = p.D2 / 2,
        lo = Math.min(a, b),
        hi = Math.max(a, b);
      if (hi / lo < 1.02) throw Error('The two sizes are almost equal. Use the plain channel or pipe shape instead.');
      if (hi / lo > 30) throw Error('The size change is too large: keep it below 30 to 1.');
      const h = hi / p.n,
        w = wallCell(p, h, 0.35),
        x1 = -p.L1 * 2 * hi,
        x2 = p.L2 * 2 * hi,
        far = 4 * h,
        ax = round(p);
      return grid(
        join(seg(x1, 0, far, 0, w, 0.1), seg(0, x2, far, w, 0, 0.07)),
        join(seg(0, lo, Math.min(h, lo / 5), 0, Math.min(w, lo / 8)), seg(lo, hi, h, w, w)),
        {
          axi: ax,
          mask: (x, y) => y < (x < 0 ? a : b),
          tag: (x, y, d) =>
            y < 1e-9 * hi
              ? ax
                ? 'axis'
                : 'symmetry'
              : d === 'v' && x < x1 + 1e-9 * hi
                ? 'inlet'
                : d === 'v' && x > x2 - 1e-9 * hi
                  ? 'outlet'
                  : d === 'v'
                    ? 'wall-step'
                    : 'wall',
        },
      );
    },
    s => {
      fluid(s, WATER);
      turbulent(s);
      inlet(s, 1);
      refer(s, 1, 0.05);
    },
  );

  // centre line made of straight runs [length] and turns [radius, angle in degrees, + is left]
  function course(parts, x0 = 0, y0 = 0, a0 = 0) {
    const P0 = [];
    let x = x0,
      y = y0,
      a = a0,
      s = 0;
    for (const q of parts) {
      const turn = q.length > 1,
        L = turn ? q[0] * Math.abs(q[1]) * RAD : q[0];
      P0.push({ s, x, y, a, L, k: turn ? Math.sign(q[1]) / q[0] : 0 });
      if (turn) {
        const k = Math.sign(q[1]) / q[0];
        x += (Math.sin(a + k * L) - Math.sin(a)) / k;
        y -= (Math.cos(a + k * L) - Math.cos(a)) / k;
        a += k * L;
      } else {
        x += L * Math.cos(a);
        y += L * Math.sin(a);
      }
      s += L;
    }
    const at = t => {
      let i = P0.length - 1;
      while (i > 0 && P0[i].s > t + 1e-12 * s) i--;
      const q = P0[i],
        d = t - q.s,
        b = q.a + q.k * d;
      return q.k
        ? [q.x + (Math.sin(b) - Math.sin(q.a)) / q.k, q.y - (Math.cos(b) - Math.cos(q.a)) / q.k, b]
        : [q.x + d * Math.cos(q.a), q.y + d * Math.sin(q.a), q.a];
    };
    return { L: s, at };
  }
  // duct of height H along a course
  function duct(p, parts, H) {
    const C = course(parts),
      h = H / p.n,
      w = wallCell(p, h, 0.3),
      n = Math.max(4, Math.round(C.L / (1.6 * h)));
    return grid(MR.spacing(0, C.L, n), seg(-H / 2, H / 2, h, w, w), {
      map: (s, y) => {
        const [x, z, a] = C.at(s);
        return [x - y * Math.sin(a), z + y * Math.cos(a)];
      },
      tag: (s, y, d) => (d === 'v' ? (s < C.L / 2 ? 'inlet' : 'outlet') : y < 0 ? 'wall-right' : 'wall-left'),
    });
  }
  const ductStart = s => {
    fluid(s, AIR);
    turbulent(s);
    inlet(s, 5);
    refer(s, 5, 0.1);
  };
  add(
    's-duct',
    INT,
    'S-bend duct',
    'A duct that swings sideways and back again, where secondary losses and separation on the inside of each bend matter.',
    [
      P('H', 'Duct height', 0.1, 'm', lim(1e-5, 100)),
      P('R', 'Bend radius', 2, 'heights', lim(0.6, 50)),
      P('ang', 'Turn of each bend', 45, '°', lim(5, 120)),
      P('Lm', 'Straight between bends', 0.5, 'heights', lim(0, 50)),
      P('L1', 'Straight before', 2, 'heights', lim(0.2, 50)),
      P('L2', 'Straight after', 5, 'heights', lim(0.5, 100)),
      ACROSS('Cells across', 36),
      FIRST,
    ],
    p => duct(p, [[p.L1 * p.H], [p.R * p.H, p.ang], ...(p.Lm > 0 ? [[p.Lm * p.H]] : []), [p.R * p.H, -p.ang], [p.L2 * p.H]], p.H),
    ductStart,
  );
  add(
    'u-duct',
    INT,
    'U-bend duct',
    'A duct that turns back on itself, or by any angle you choose, with the inside and outside walls named separately.',
    [
      P('H', 'Duct height', 0.1, 'm', lim(1e-5, 100)),
      P('R', 'Bend radius', 1.2, 'heights', lim(0.6, 50)),
      P('ang', 'Bend angle', 180, '°', lim(5, 270)),
      P('L1', 'Straight before', 4, 'heights', lim(0.2, 50)),
      P('L2', 'Straight after', 6, 'heights', lim(0.5, 100)),
      ACROSS('Cells across', 40),
      FIRST,
    ],
    p => {
      const m = duct(p, [[p.L1 * p.H], [p.R * p.H, p.ang], [p.L2 * p.H]], p.H);
      for (const z of m.zones) z.name = { 'wall-left': 'wall-inner', 'wall-right': 'wall-outer' }[z.name] || z.name;
      return m;
    },
    ductStart,
  );

  add(
    'wye',
    INT,
    'Y-junction',
    'One duct splitting into two, for seeing how the flow divides and how much pressure each branch costs.',
    [
      P('W', 'Inlet width', 0.1, 'm', lim(1e-5, 100)),
      P('w', 'Branch width', 0.7, 'inlet widths', lim(0.2, 1.5)),
      P('ang', 'Branch angle from straight', 30, '°', lim(12, 80)),
      P('L1', 'Inlet length', 2.5, 'inlet widths', lim(0.5, 30)),
      P('L2', 'Branch length', 6, 'inlet widths', lim(1, 50)),
      P('r', 'Rounding where they split', 0.06, 'inlet widths', lim(0.005, 0.5)),
      ACROSS('Cells across the inlet', 22, 8, 120),
      ...LAYERS(6),
    ],
    p => {
      const W = p.W,
        w = p.w * W,
        a = p.ang * RAD,
        C = Math.cos(a),
        S = Math.sin(a),
        t0 = (W / 2 - (w / 2) * C) / S,
        out = [t0 * C - (w / 2) * S, W / 2],
        tip = [w / (2 * S), 0],
        L = Math.max(p.L2 * W, tip[0] + 2 * w),
        end = v => [L * C - v * (w / 2) * S, L * S + v * (w / 2) * C],
        h = W / p.n,
        x0 = Math.min(out[0], 0) - p.L1 * W,
        A = end(1),
        B = end(-1);
      const q = rounded(
        [[x0, -W / 2], [out[0], -W / 2], [A[0], -A[1]], [B[0], -B[1]], tip, B, A, out, [x0, W / 2]],
        ['wall', 'wall', 'outlet-lower', 'wall-inner', 'wall-inner', 'outlet-upper', 'wall', 'wall', 'inlet'],
        [0, 0.15 * W, 0, 0, p.r * W, 0, 0, 0.15 * W, 0],
        h,
        Math.min(0.6 * h, 0.5 * p.r * W),
      );
      return MR.hybrid({ loops: [facing(q, true)], hmax: h, growth: 0.2, layers: layers(p, h, Math.min(w, W)) });
    },
    s => {
      fluid(s, AIR);
      turbulent(s);
      inlet(s, 5);
      refer(s, 5, 0.1);
    },
  );

  add(
    'manifold',
    INT,
    'Manifold with several outlets',
    'A header feeding a row of branches from one end, for checking whether every branch gets its share.',
    [
      P('Hd', 'Header height', 0.05, 'm', lim(1e-5, 100)),
      P('nb', 'Number of branches', 5, '', lim(1, 16, { int: 1 })),
      P('w', 'Branch width', 0.4, 'header heights', lim(0.05, 2)),
      P('gap', 'Space between branches', 1, 'header heights', lim(0.1, 10)),
      P('Lb', 'Branch length', 3, 'header heights', lim(0.5, 40)),
      P('L1', 'Length before the first branch', 3, 'header heights', lim(0.5, 40)),
      P('end', 'Dead end after the last', 0.5, 'header heights', lim(0.1, 10)),
      ACROSS('Cells across the header', 24),
      FIRST,
    ],
    p => {
      const H = p.Hd,
        h = H / p.n,
        w = wallCell(p, h, 0.4),
        W = p.w * H,
        hb = Math.min(h, W / 8),
        wb = Math.min(w, 0.6 * hb),
        G1 = p.gap * H,
        B = [];
      let x = p.L1 * H,
        xs = seg(0, x, 2.5 * h, 0, wb);
      for (let i = 0; i < p.nb; i++) {
        B.push([x, x + W]);
        xs = join(xs, seg(x, x + W, hb, wb, wb));
        x += W;
        if (i < p.nb - 1) {
          xs = join(xs, seg(x, x + G1, 1.6 * h, wb, wb));
          x += G1;
        }
      }
      const X = x + p.end * H,
        lo = -p.Lb * H;
      xs = join(xs, seg(x, X, 1.6 * h, wb, w));
      const at = u => B.findIndex(b => u > b[0] - 1e-9 * H && u < b[1] + 1e-9 * H);
      return grid(xs, join(seg(lo, 0, 2.5 * h, 0, w), seg(0, H, h, w, w)), {
        mask: (u, y) => y > 0 || at(u) >= 0,
        tag: (u, y, d) => (d === 'v' && u < 1e-9 * H ? 'inlet' : d === 'h' && y < lo + 1e-9 * H ? 'outlet-' + (at(u) + 1) : 'wall'),
      });
    },
    s => {
      fluid(s, WATER);
      turbulent(s);
      inlet(s, 1);
      refer(s, 1, 0.05);
    },
  );

  add(
    'valve',
    INT,
    'Valve with a cone plug',
    'A round seat closed by a cone on the centre line. Open it a little or a lot and watch the jet around the plug.',
    [
      P('D', 'Pipe diameter', 0.05, 'm', lim(1e-5, 10)),
      P('d', 'Seat hole', 0.6, 'diameters', lim(0.2, 0.85)),
      P('t', 'Seat thickness', 0.12, 'diameters', lim(0.03, 1)),
      P('open', 'Opening (plug travel)', 0.15, 'diameters', lim(0.03, 1)),
      P('ang', 'Cone half angle', 45, '°', lim(25, 70)),
      P('L1', 'Upstream', 2, 'diameters', lim(1, 30)),
      P('L2', 'Downstream', 8, 'diameters', lim(3, 60)),
      ACROSS('Cells from centre to wall', 22, 8, 120),
      ...LAYERS(4, 1.3),
    ],
    p => {
      const D = p.D,
        R = D / 2,
        r = (p.d * D) / 2,
        t = p.t * D,
        ta = Math.tan(p.ang * RAD),
        rp = Math.min(1.18 * r, 0.5 * (r + R)),
        nose = t + p.open * D - r / ta,
        x1 = nose + rp / ta,
        x2 = x1 + 0.12 * D,
        x3 = x2 + 1.6 * rp,
        xe = Math.max(x3 + 2 * D, p.L2 * D),
        x0 = Math.min(nose, 0) - p.L1 * D,
        gap = Math.min(p.open * D * Math.sin(p.ang * RAD), R - rp),
        h = R / p.n,
        hg = Math.min(h, gap / 5),
        f = 0.12 * rp;
      const o = new Outline(x0, 0).line(nose, 0, 'axis', h);
      // plug outline with softened shoulders
      const plug = rounded(
        [
          [nose, 0],
          [x1, rp],
          [x2, rp],
          [x3, 0],
        ],
        ['plug', 'plug', 'plug', 'plug'],
        [0, f, f, 0],
        1,
        hg,
      );
      const pts = plug.pts.slice(0, -1),
        push = (a, b) => {
          const n = Math.max(1, Math.round(dist(a, b) / hg));
          o.curve(
            Array.from({ length: n }, (_, k) => [a[0] + ((b[0] - a[0]) * (k + 1)) / n, a[1] + ((b[1] - a[1]) * (k + 1)) / n]),
            'plug',
          );
        };
      pts.concat([[x3, 0]]).forEach((q, i, L) => i && push(L[i - 1], q));
      const seat = rounded(
        [
          [t, R],
          [t, r],
          [0, r],
          [0, R],
        ],
        ['seat', 'seat', 'seat', 'seat'],
        [0, 0.18 * t, 0.18 * t, 0],
        hg,
        0.5 * hg,
      );
      o.line(xe, 0, 'axis', 1.8 * h)
        .line(xe, R, 'outlet', 1.5 * h)
        .ease(t, R, 'wall', 1.8 * h, hg, 5 * hg);
      seat.pts.forEach((q, i) => i && o.line(q[0], q[1], 'seat', hg));
      o.easeOut(x0, R, 'wall', 1.8 * h, hg, 5 * hg).line(x0, 0, 'inlet', 1.2 * h);
      return MR.hybrid({ loops: [o.loop()], hmax: 1.8 * h, growth: 0.18, layers: layers(p, hg, gap), axi: true });
    },
    s => {
      fluid(s, WATER);
      turbulent(s);
      inlet(s, 0.5);
      refer(s, 0.5, 0.05);
    },
  );

  add(
    'laval',
    INT,
    'Supersonic nozzle',
    'A nozzle that narrows and then widens, sized by area ratio, for speeding gas past the speed of sound.',
    [
      AXI,
      P('rt', 'Throat radius or half height', 0.01, 'm', lim(1e-5, 10)),
      P('ae', 'Exit area ratio', 2.5, '', lim(1.02, 60)),
      P('ai', 'Inlet area ratio', 4, '', lim(1.2, 60)),
      P('th', 'Widening half angle', 12, '°', lim(2, 30)),
      P('tc', 'Narrowing half angle', 30, '°', lim(10, 60)),
      P('L0', 'Straight inlet length', 1, 'throat radii', lim(0, 20)),
      ACROSS('Cells from centre to wall', 40),
      FIRST,
    ],
    p => {
      const ax = round(p),
        R = p.rt,
        k = ax ? 0.5 : 1,
        re = R * p.ae ** k,
        ri = R * p.ai ** k,
        th = p.th * RAD,
        tc = Math.min(p.tc * RAD, Math.acos(Math.max(0, 1 - (0.45 * (ri - R)) / (1.5 * R)))),
        ru = 1.5 * R, // throat rounding before and after
        rd = Math.min(0.6 * R, (0.5 * (re - R)) / Math.max(1e-9, 1 - Math.cos(th)));
      // wall radius along the axis, throat at x = 0
      const xu = ru * Math.sin(tc),
        yu = R + ru * (1 - Math.cos(tc)),
        rf = Math.min(1.2 * R, (0.5 * (ri - yu)) / Math.max(1e-9, 1 - Math.cos(tc))),
        yf = ri - rf * (1 - Math.cos(tc)),
        xf = xu + (yf - yu) / Math.tan(tc),
        xi = xf + rf * Math.sin(tc),
        xd = rd * Math.sin(th),
        yd = R + rd * (1 - Math.cos(th)),
        xe = xd + (re - yd) / Math.tan(th),
        x0 = -(xi + p.L0 * R);
      const wall = x => {
        const u = -x;
        if (u >= xi) return ri;
        if (u > xf) return ri - rf + Math.sqrt(Math.max(0, rf * rf - (xi - u) ** 2));
        if (u > xu) return yu + (u - xu) * Math.tan(tc);
        if (u > 0) return R + ru - Math.sqrt(ru * ru - u * u);
        if (x < xd) return R + rd - Math.sqrt(rd * rd - x * x);
        return yd + (x - xd) * Math.tan(th);
      };
      const n = p.n,
        w = Math.min(0.9, wallCell(p, R / n, 0.3) / R),
        h = R / n;
      return grid(join(seg(x0, 0, 2.6 * h, 0, 1.1 * h, 0.12), seg(0, xe, 2.2 * h, 1.1 * h, 0, 0.06)), seg(0, 1, 1 / n, 0, w), {
        axi: ax,
        map: (x, y) => [x, y * wall(x)],
        tag: (x, y, d) => (d === 'v' ? (x < (x0 + xe) / 2 ? 'inlet' : 'outlet') : y < 0.5 ? (ax ? 'axis' : 'symmetry') : 'wall'),
      });
    },
    s => {
      fluid(s, AIR, { density: 'ideal-gas' });
      s.models.visc = 'inviscid';
      s.models.energy = true;
      bc(s, 'inlet', 'pressure-inlet', { p0: 300000, T: 300 });
      bc(s, 'outlet', 'pressure-outlet', { p: -60000, T: 300 });
      s.methods.scheme = 'simple';
      Object.assign(s.controls, { p: 0.2, u: 0.4, T: 0.6 });
    },
    { types: { inlet: 'pressure-inlet' } },
  );

  add(
    'ejector',
    INT,
    'Ejector (jet pump)',
    'A fast jet in the middle drags a slower stream along through a mixing tube and out of a diffuser, with no moving parts.',
    [
      P('d1', 'Jet diameter', 0.02, 'm', lim(1e-5, 10)),
      P('t', 'Jet pipe wall', 0.1, 'jet diameters', lim(0.02, 0.5)),
      P('ds', 'Suction pipe diameter', 4, 'jet diameters', lim(1.6, 20)),
      P('dm', 'Mixing tube diameter', 2.2, 'jet diameters', lim(1.4, 15)),
      P('Ls', 'Length before the jet exit', 4, 'jet diameters', lim(1, 40)),
      P('Lc', 'Narrowing length', 3, 'jet diameters', lim(0.5, 40)),
      P('Lm', 'Mixing tube length', 12, 'jet diameters', lim(1, 100)),
      P('Ld', 'Diffuser length', 12, 'jet diameters', lim(1, 100)),
      P('dd', 'Diffuser exit diameter', 3.6, 'jet diameters', lim(1.4, 20)),
      ACROSS('Cells across the jet radius', 12, 5, 60),
      FIRST,
    ],
    p => {
      const d = p.d1,
        r = d / 2,
        rw = r + p.t * d,
        Rs = (p.ds * d) / 2,
        Rm = (p.dm * d) / 2,
        Rd = (p.dd * d) / 2;
      if (Math.min(Rs, Rm) < rw + 0.12 * d) throw Error('The mixing and suction pipes must be clearly wider than the jet pipe.');
      if (Rm > Rs * 1.001) throw Error('The mixing tube must not be wider than the suction pipe.');
      const h = r / p.n,
        w = wallCell(p, h, 0.45),
        X = [-p.Ls * d, 0, p.Lc * d, (p.Lc + p.Lm) * d, (p.Lc + p.Lm + p.Ld) * d];
      const outer = x =>
        x <= 0 ? Rs : x < X[2] ? Rs + (Rm - Rs) * smooth(x / X[2]) : x < X[3] ? Rm : Rm + (Rd - Rm) * smooth((x - X[3]) / (X[4] - X[3]));
      // three bands: jet, pipe wall, suction stream; behind the pipe end they fan out in step with the outer wall
      const core = x => {
        const f = smooth(x / (4 * d)),
          k = outer(Math.max(x, 0)) / Rs;
        return 1 + f * (Math.min(1, k * 1.25) - 1);
      };
      const ys = join(seg(0, r, h, 0, w), seg(r, rw, h, w, w), seg(rw, Rs, 1.8 * h, w, w)),
        end = X[4];
      return grid(join(seg(X[0], 0, 4 * h, 0, w, 0.15), seg(0, end, 6 * h, w, 0, 0.06)), ys, {
        axi: true,
        mask: (x, y) => x > 0 || y < r || y > rw,
        map: (x, y) => {
          const c = x > 0 ? core(x) : 1;
          return [x, y <= rw ? y * c : rw * c + ((y - rw) * (outer(x) - rw * c)) / (Rs - rw)];
        },
        tag: (x, y, q) =>
          y < 1e-9 * r
            ? 'axis'
            : q === 'v' && x < X[0] + 1e-9 * d
              ? y < rw
                ? 'inlet-jet'
                : 'inlet-suction'
              : q === 'v' && x > end - 1e-9 * d
                ? 'outlet'
                : y > Rs * (1 - 1e-9)
                  ? 'wall'
                  : 'jet-pipe',
      });
    },
    s => {
      fluid(s, AIR);
      turbulent(s);
      inlet(s, 40, { TI: 3, mr: 10 }, 'inlet-jet');
      inlet(s, 3, { TI: 3, mr: 10 }, 'inlet-suction');
      refer(s, 40, 0.02);
    },
  );

  add(
    'vortex',
    INT,
    'Swirl chamber (flat)',
    'Flow enters along the edge of a round chamber, spirals inwards and leaves through the middle: the top view of a cyclone.',
    [
      P('D', 'Chamber diameter', 0.4, 'm', lim(1e-4, 100)),
      P('a', 'Inlet slot width', 0.2, 'radii', lim(0.05, 0.5)),
      P('L', 'Inlet length', 1, 'radii', lim(0.3, 10)),
      P('de', 'Exit hole diameter', 0.3, 'chamber diameters', lim(0.05, 0.7)),
      ACROSS('Cells from centre to wall', 34, 10, 150),
      ...LAYERS(6),
    ],
    p => {
      const R = p.D / 2,
        a = p.a * R,
        h = R / p.n,
        yi = R - a,
        f = Math.min(0.25 * a, 0.12 * R),
        re = p.de * R;
      if (yi < re + 0.05 * R) throw Error('The inlet slot reaches the exit hole. Make one of them smaller.');
      // the lip between slot and chamber is rounded with a small circle touching both
      const cy = yi - f,
        cx = -Math.sqrt((R + f) ** 2 - cy * cy),
        touch = Math.atan2(cy, cx),
        o = new Outline(0, R)
          .line(cx - p.L * R, R, 'wall', h)
          .line(cx - p.L * R, yi, 'inlet', Math.min(h, a / 7))
          .line(cx, yi, 'wall', h);
      o.arc(cx, cy, f, PI / 2, touch - PI, 'wall', Math.min(0.5 * h, 0.5 * f)).arc(0, 0, R, touch, PI / 2 + 2 * PI, 'wall', h);
      const q = o.loop(),
        n = Math.max(16, Math.round((2 * PI * re) / Math.min(h, re / 5)));
      return MR.hybrid({ loops: [q, ring(circle(re, n), 'outlet')], hmax: h, growth: 0.2, layers: layers(p, h, a) });
    },
    s => {
      fluid(s, AIR);
      turbulent(s);
      inlet(s, 5);
      refer(s, 5, 0.4);
    },
  );

  /* ====================================================================================================
     Heat transfer
     ==================================================================================================== */
  const METAL = P('metal', 'Metal parts', 'walls only', '', { opts: ['walls only', 'solid'] }),
    solidOn = p => p.metal === 'solid';
  // mark cells as a solid part; the heat-through-solids add-on reads the zone type
  const markSolid = (m, name, fn) => (MR.markZone(m, name, fn, 'solid'), m);
  const heated = (s, T0, extra) => {
    s.models.energy = true;
    Object.assign(s.material, { density: 'boussinesq', beta: 1 / T0, Tref: T0, ...extra });
    s.general.gravity = [0, -9.81, 0];
  };

  add(
    'heatsink',
    HEAT,
    'Finned heat sink, still air',
    'A finned metal block seen end on, warming the air around it so that it rises between the fins.',
    [
      P('nf', 'Number of fins', 6, '', lim(1, 40, { int: 1 })),
      P('tf', 'Fin thickness', 0.0015, 'm', lim(1e-6, 1)),
      P('gap', 'Space between fins', 0.008, 'm', lim(1e-6, 1)),
      P('hf', 'Fin height', 0.03, 'm', lim(1e-6, 10)),
      P('tb', 'Base thickness', 0.005, 'm', lim(1e-6, 1)),
      P('side', 'Open space at each side', 1.5, 'fin heights', lim(0.3, 10)),
      P('top', 'Open space above', 3, 'fin heights', lim(0.5, 20)),
      ACROSS('Cells between fins', 10, 4, 60),
      METAL,
    ],
    p => {
      const h = p.gap / p.n,
        w = 0.6 * h,
        W = p.nf * p.tf + (p.nf - 1) * p.gap,
        far = Math.max(h, p.hf / 6),
        F = [];
      let x = 0,
        xs = seg(-p.side * p.hf, 0, far, 0, w, 0.18);
      for (let i = 0; i < p.nf; i++) {
        F.push([x, x + p.tf]);
        xs = join(xs, seg(x, x + p.tf, Math.min(h, p.tf / 2)));
        x += p.tf;
        if (i < p.nf - 1) {
          xs = join(xs, seg(x, x + p.gap, 1.15 * h, w, w));
          x += p.gap;
        }
      }
      const X = W + p.side * p.hf,
        x0 = xs[0],
        yt = p.tb + p.hf,
        Y = yt + p.top * p.hf;
      xs = join(xs, seg(W, X, far, w, 0, 0.18));
      const ys = join(seg(0, p.tb, Math.min(2 * h, p.tb / 3), 0, w), seg(p.tb, yt, 2.2 * h, w, w), seg(yt, Y, far, w, 0, 0.12));
      const e = 1e-9 * W,
        metal = (u, y) => u > -e && u < W + e && (y < p.tb + e || (y < yt + e && F.some(f => u > f[0] - e && u < f[1] + e)));
      const m = grid(xs, ys, {
        mask: solidOn(p) ? null : (u, y) => !metal(u, y),
        tag: (u, y, d) =>
          d === 'v' && u < x0 + e
            ? 'open-left'
            : d === 'v' && u > X - e
              ? 'open-right'
              : y > Y - e
                ? 'open-top'
                : y < e
                  ? u > -e && u < W + e
                    ? 'base'
                    : 'floor'
                  : 'fins',
      });
      return solidOn(p) ? markSolid(m, 'heat-sink', c => metal(c.x, c.y)) : m;
    },
    s => {
      fluid(s, AIR);
      heated(s, 300);
      bc(s, 'fins', 'wall', { thermal: 'temp', T: 340 });
      bc(s, 'base', 'wall', { thermal: 'temp', T: 340 });
      Object.assign(s.methods, { scheme: 'simple' });
      Object.assign(s.controls, { p: 0.3, u: 0.5, T: 0.8 });
      s.ref.U = 0.1;
    },
    { types: { 'open-left': 'pressure-outlet', 'open-right': 'pressure-outlet', 'open-top': 'pressure-outlet' } },
  );

  add(
    'tubes',
    HEAT,
    'Tube bank',
    'Flow across rows of tubes, in line or staggered, as in most air coolers and boilers.',
    [
      P('kind', 'Arrangement', 'staggered', '', { opts: ['in line', 'staggered'] }),
      P('D', 'Tube diameter', 0.02, 'm', lim(1e-5, 10)),
      P('st', 'Spacing across the flow', 1.8, 'diameters', lim(1.2, 6)),
      P('sl', 'Spacing along the flow', 1.6, 'diameters', lim(1.15, 6)),
      P('rows', 'Rows', 6, '', lim(1, 20, { int: 1 })),
      P('up', 'Upstream', 2, 'diameters', lim(1, 20)),
      P('down', 'Downstream', 6, 'diameters', lim(2, 40)),
      P('n', 'Points around each tube', 56, '', lim(20, 200, { int: 4 })),
      ...LAYERS(5, 1.2),
    ],
    p => {
      const D = p.D,
        r = D / 2,
        st = p.st * D,
        sl = p.sl * D,
        N = Math.max(5, Math.round(p.n / 4)) * 4,
        stag = p.kind === 'staggered',
        h = (PI * D) / N,
        hm = Math.min(2.4 * h, st / 8),
        x0 = -p.up * D - r,
        x1 = (p.rows - 1) * sl + r + p.down * D;
      const diag = stag && p.rows > 1 ? Math.hypot(sl, st / 2) - D : Infinity,
        room = Math.min(st - D, p.rows > (stag ? 2 : 1) ? (stag ? 2 : 1) * sl - D : Infinity, diag);
      if (room < 0.08 * D) throw Error('The tubes almost touch. Increase the spacing.');
      // half tubes sit on the two side lines in every second row when staggered
      const o = new Outline(x0, -st / 2),
        half = i => stag && i % 2 === 1,
        list = Array.from({ length: p.rows }, (_, i) => i).filter(half);
      for (const i of list) o.line(i * sl - r, -st / 2, 'symmetry', hm).arc(i * sl, -st / 2, r, PI, 0, 'tube-' + (i + 1), h);
      o.line(x1, -st / 2, 'symmetry', hm).line(x1, st / 2, 'outlet', hm);
      for (const i of list.slice().reverse()) o.line(i * sl + r, st / 2, 'symmetry', hm).arc(i * sl, st / 2, r, 0, -PI, 'tube-' + (i + 1), h);
      o.line(x0, st / 2, 'symmetry', hm).line(x0, -st / 2, 'inlet', hm);
      const loops = [o.loop()];
      for (let i = 0; i < p.rows; i++) if (!half(i)) loops.push(ring(circle(r, N, i * sl, 0), 'tube-' + (i + 1)));
      return MR.hybrid({ loops, hmax: hm, growth: 0.22, layers: layers(p, h, room) });
    },
    s => {
      fluid(s, AIR);
      turbulent(s);
      s.models.energy = true;
      inlet(s, 4, { T: 300 });
      for (let i = 1; i <= 20; i++) bc(s, 'tube-' + i, 'wall', { thermal: 'temp', T: 350 });
      refer(s, 4, 0.02);
    },
  );

  add(
    'ribs',
    HEAT,
    'Ribbed channel',
    'A channel with ribs on one or both walls. The ribs stir the flow, which carries more heat away but costs pressure.',
    [
      P('H', 'Channel height', 0.02, 'm', lim(1e-5, 10)),
      P('e', 'Rib height', 0.2, 'channel heights', lim(0.02, 0.8)),
      P('w', 'Rib width', 0.2, 'channel heights', lim(0.02, 5)),
      P('pitch', 'Rib spacing', 2, 'channel heights', lim(0.1, 40)),
      P('nr', 'Ribs per wall', 5, '', lim(1, 24, { int: 1 })),
      P('both', 'Ribs on', 'one wall', '', { opts: ['one wall', 'both walls facing', 'both walls staggered'] }),
      P('L1', 'Length before', 3, 'channel heights', lim(0.5, 50)),
      P('L2', 'Length after', 6, 'channel heights', lim(1, 100)),
      ACROSS('Cells across the channel', 34, 10, 160),
      FIRST,
    ],
    p => {
      const H = p.H,
        e = p.e * H,
        w = p.w * H,
        dx = p.pitch * H,
        h = H / p.n,
        c = wallCell(p, h, 0.4),
        two = p.both[0] === 'b',
        shift = p.both.endsWith('staggered') ? dx / 2 : 0;
      if (dx < w * 1.1) throw Error('The ribs overlap. Increase the spacing or make them narrower.');
      if (two && e > 0.45 * H && !shift) throw Error('Facing ribs would block the channel. Make them lower.');
      if (shift && shift < w * 1.05) throw Error('Staggered ribs need more spacing than that.');
      const low = Array.from({ length: p.nr }, (_, i) => [p.L1 * H + i * dx, p.L1 * H + i * dx + w]),
        up = two ? low.map(b => [b[0] + shift, b[1] + shift]) : [],
        cuts = [...new Set([...low, ...up].flat().map(v => +v.toPrecision(12)))].sort((a, b) => a - b),
        end = cuts[cuts.length - 1] + p.L2 * H;
      let xs = seg(0, cuts[0], 2.5 * h, 0, c);
      for (let i = 1; i < cuts.length; i++) xs = join(xs, seg(cuts[i - 1], cuts[i], 1.8 * h, c, c));
      xs = join(xs, seg(cuts[cuts.length - 1], end, 3 * h, c, 0, 0.08));
      const yy = two ? (Math.abs(H - 2 * e) < 1e-9 * H ? [e] : [e, H - e].sort((a, b) => a - b)) : [e];
      let ys = seg(0, yy[0], h, c, c);
      for (let i = 1; i < yy.length; i++) ys = join(ys, seg(yy[i - 1], yy[i], h, c, c));
      ys = join(ys, seg(yy[yy.length - 1], H, h, c, c));
      const t = 1e-9 * H,
        on = (L, x) => L.some(b => x > b[0] - t && x < b[1] + t);
      return grid(xs, ys, {
        mask: (x, y) => !(y < e && on(low, x)) && !(y > H - e && on(up, x)),
        tag: (x, y, d) =>
          d === 'v' && x < t
            ? 'inlet'
            : d === 'v' && x > end - t
              ? 'outlet'
              : y < t
                ? 'wall-bottom'
                : y > H - t
                  ? 'wall-top'
                  : y < H / 2 && y < e + t && on(low, x)
                    ? 'ribs'
                    : 'ribs-top',
      });
    },
    s => {
      fluid(s, AIR);
      turbulent(s);
      s.models.energy = true;
      inlet(s, 8, { T: 300 });
      for (const z of ['ribs', 'wall-bottom']) bc(s, z, 'wall', { thermal: 'temp', T: 350 });
      refer(s, 8, 0.02);
    },
  );

  add(
    'room',
    HEAT,
    'Enclosure with a heat source',
    'A closed or vented box with a warm block inside, for cabinets, rooms and electronics housings.',
    [
      P('W', 'Width', 0.4, 'm', lim(1e-3, 100)),
      P('H', 'Height', 0.3, 'm', lim(1e-3, 100)),
      P('w', 'Block width', 0.25, 'of the width', lim(0.03, 0.9)),
      P('h', 'Block height', 0.3, 'of the height', lim(0.03, 0.9)),
      P('x', 'Block position from the left', 0.5, 'of the width', lim(0, 1)),
      P('y', 'Block raised by', 0, 'of the height', lim(0, 0.9)),
      P('vent', 'Vents', 'none', '', { opts: ['none', 'low in and high out'] }),
      P('a', 'Vent height', 0.12, 'of the height', lim(0.02, 0.4)),
      ACROSS('Cells across the height', 60, 16, 240),
      FIRST,
      METAL,
    ],
    p => {
      const { W, H } = p,
        w = p.w * W,
        hb = p.h * H,
        x0 = Math.min(Math.max(p.x * W - w / 2, 0), W - w),
        y0 = p.y * H,
        c0 = 1e-6 * Math.min(W, H),
        h = H / p.n,
        c = wallCell(p, h, 0.35);
      if (y0 + hb > H * 0.97) throw Error('The block reaches the ceiling. Lower it or make it shorter.');
      const clean = L => {
        const u = [...new Set(L.map(v => +v.toPrecision(12)))].sort((a, b) => a - b);
        for (let i = 1; i < u.length; i++)
          if (u[i] - u[i - 1] < 0.004 * Math.max(W, H)) throw Error('Two edges are too close together. Move the block or the vents a little.');
        return u;
      };
      const vent = p.vent !== 'none',
        a = p.a * H,
        X = clean([0, x0 < c0 ? 0 : x0, x0 + w > W - c0 ? W : x0 + w, W]),
        Y = clean([0, y0, y0 + hb, H, ...(vent ? [0.05 * H, 0.05 * H + a, 0.95 * H - a, 0.95 * H] : [])]);
      let xs = [0],
        ys = [0];
      for (let i = 1; i < X.length; i++) xs = join(xs, seg(X[i - 1], X[i], 1.3 * h, c, c));
      for (let i = 1; i < Y.length; i++)
        ys = join(
          ys,
          seg(
            Y[i - 1],
            Y[i],
            1.3 * h,
            i === 1 || Y[i - 1] === y0 || Y[i - 1] === y0 + hb ? c : 0,
            i === Y.length - 1 || Y[i] === y0 || Y[i] === +(y0 + hb).toPrecision(12) ? c : 0,
          ),
        );
      const t = 1e-7 * H,
        inB = (x, y) => x > x0 - t && x < x0 + w + t && y > y0 - t && y < y0 + hb + t,
        m = grid(xs, ys, {
          mask: solidOn(p) ? null : (x, y) => !inB(x, y),
          tag: (x, y, d) => {
            if (d === 'v' && x < t) return vent && y > 0.05 * H && y < 0.05 * H + a ? 'inlet' : 'wall-left';
            if (d === 'v' && x > W - t) return vent && y > 0.95 * H - a && y < 0.95 * H ? 'outlet' : 'wall-right';
            return y < t ? 'wall-bottom' : y > H - t ? 'wall-top' : 'block';
          },
        });
      return solidOn(p) ? markSolid(m, 'block', q => inB(q.x, q.y)) : m;
    },
    s => {
      fluid(s, AIR);
      heated(s, 300);
      bc(s, 'block', 'wall', { thermal: 'temp', T: 320 });
      for (const z of ['wall-left', 'wall-right']) bc(s, z, 'wall', { thermal: 'temp', T: 300 });
      inlet(s, 0.1, { T: 300 });
      Object.assign(s.methods, { scheme: 'simple' });
      Object.assign(s.controls, { p: 0.3, u: 0.5, T: 0.8 });
      s.ref.U = 0.1;
    },
  );

  add(
    'double-pipe',
    HEAT,
    'Double-pipe heat exchanger',
    'One pipe inside another with a metal wall between them: hot flow in the middle, cold flow around it, same or opposite direction.',
    [
      P('d1', 'Inner pipe bore', 0.02, 'm', lim(1e-5, 10)),
      P('t', 'Pipe wall', 0.0015, 'm', lim(1e-6, 1)),
      P('d2', 'Outer pipe bore', 0.035, 'm', lim(1e-5, 20)),
      P('L', 'Length', 0.6, 'm', lim(1e-4, 100)),
      P('dir', 'Flow', 'opposite directions', '', { opts: ['opposite directions', 'same direction'] }),
      ACROSS('Cells across the inner radius', 18, 6, 100),
      FIRST,
    ],
    p => {
      const r1 = p.d1 / 2,
        r2 = r1 + p.t,
        r3 = p.d2 / 2,
        L = p.L;
      if (r3 < r2 + 0.1 * r1) throw Error('The outer pipe must be clearly wider than the inner pipe and its wall.');
      const h = r1 / p.n,
        c = wallCell(p, h, 0.3),
        nx = Math.min(600, Math.max(20, Math.round(L / (4 * h)))),
        t = 1e-9 * r1,
        same = p.dir === 'same direction';
      const m = grid(MR.spacing(0, L, nx), join(seg(0, r1, h, 0, c), seg(r1, r2, Math.min(h, p.t / 3)), seg(r2, r3, h, c, c)), {
        axi: true,
        tag: (x, y, d) => {
          if (d === 'h') return y < t ? 'axis' : 'wall-outer';
          const left = x < L / 2;
          if (y < r1) return left ? 'inlet-inner' : 'outlet-inner';
          if (y < r2) return 'pipe-ends';
          return left === same ? 'inlet-outer' : 'outlet-outer';
        },
      });
      return markSolid(m, 'pipe', q => q.y > r1 && q.y < r2);
    },
    s => {
      fluid(s, WATER);
      turbulent(s);
      s.models.energy = true;
      inlet(s, 0.5, { T: 350 }, 'inlet-inner');
      inlet(s, 0.4, { T: 290 }, 'inlet-outer');
      refer(s, 0.5, 0.02);
    },
  );

  /* ====================================================================================================
     Rotating parts
     ==================================================================================================== */
  add(
    'cylinders',
    ROT,
    'Two cylinders, one inside the other',
    'The gap between two round cylinders, centred or offset, for bearings, spinning drums and heat between pipes.',
    [
      P('r1', 'Inner radius', 0.05, 'm', lim(1e-6, 100)),
      P('r2', 'Outer radius', 0.1, 'm', lim(1e-6, 100)),
      P('ex', 'Offset of the inner one', 0, 'of the gap', lim(0, 0.9)),
      P('nt', 'Cells around', 120, '', lim(16, 720, { int: 1 })),
      ACROSS('Cells across the gap', 28, 4, 200),
      P('bias', 'Wall refinement', 3, '×', lim(1, 100)),
    ],
    p => {
      if (p.r2 < p.r1 * 1.005) throw Error('The outer radius must be larger than the inner radius.');
      const g = p.r2 - p.r1;
      return annulus(p.r1, p.r2, MR.spacing(0, 1, p.n, p.bias, 'both'), p.nt, ['inner', 'outer'], { shift: p.ex * g });
    },
    s => {
      fluid(s, { name: 'oil', rho: 870, mu: 0.1, cp: 1900, kt: 0.14 });
      bc(s, 'inner', 'wall', { motion: 'rotating', omega: 2 });
      refer(s, 0.1, 0.05);
      s.controls.u = 0.8;
    },
  );

  // outer region between a seam circle and a wall made of loops, joined to an inner region that can spin
  function rotor(inner, outer, names) {
    return weld([inner, outer], ['seam'], { zones: names.map(name => ({ name })) });
  }
  add(
    'stirrer',
    ROT,
    'Stirred tank from above',
    'A paddle turning in a round tank with or without baffles. The paddle sits in its own round zone, ready to spin.',
    [
      P('T', 'Tank diameter', 0.4, 'm', lim(1e-4, 100)),
      P('D', 'Paddle diameter', 0.42, 'tank diameters', lim(0.15, 0.8)),
      P('nb', 'Blades', 4, '', lim(2, 10, { int: 1 })),
      P('tb', 'Blade thickness', 0.035, 'tank diameters', lim(0.005, 0.1)),
      P('hub', 'Hub diameter', 0.12, 'tank diameters', lim(0.02, 0.4)),
      P('nw', 'Baffles', 4, '', lim(0, 10, { int: 1 })),
      P('bw', 'Baffle width', 0.1, 'tank diameters', lim(0.02, 0.25)),
      P('Rz', 'Spinning zone diameter', 0.6, 'tank diameters', lim(0.2, 0.95)),
      ACROSS('Cells across the tank', 80, 24, 300),
      ...LAYERS(4),
    ],
    p => {
      const R = p.T / 2,
        ri = p.D * R,
        hb = (p.tb * p.T) / 2,
        rh = p.hub * R,
        rz = p.Rz * R,
        bt = Math.max(2 * hb * 0.8, 0.01 * p.T),
        rb = R - (p.nw ? p.bw * p.T : 0),
        h = p.T / p.n;
      if (rh >= ri * 0.9) throw Error('The hub is wider than the paddle. Make it smaller.');
      if (rz < ri * 1.06 || rz > rb * 0.97)
        throw Error(
          'The spinning zone must lie between the paddle tips and the baffles: between ' +
            ((ri * 1.06) / R).toFixed(2) +
            ' and ' +
            ((rb * 0.97) / R).toFixed(2) +
            ' tank diameters.',
        );
      if (hb >= rh * Math.sin(PI / p.nb) * 0.95)
        throw Error('The blades run into each other at the hub. Use fewer or thinner blades, or a larger hub.');
      const hs = Math.min(h, (rz - ri) / 3, (rb - rz) / 3),
        n = Math.round((2 * PI * rz) / hs),
        seam = circle(rz, n);
      // paddle outline
      const a0 = Math.asin(hb / rh),
        tipR = Math.sqrt(ri * ri - hb * hb),
        root = Math.sqrt(rh * rh - hb * hb),
        he = Math.min(0.7 * h, 1.2 * hb),
        o = new Outline(...spin([root, -hb], 0));
      for (let k = 0; k < p.nb; k++) {
        const a = (2 * PI * k) / p.nb,
          at = (x, y) => spin([x, y], a);
        o.line(...at(tipR, -hb), 'paddle', he)
          .line(...at(tipR, hb), 'paddle', he)
          .line(...at(root, hb), 'paddle', he);
        const b0 = a + a0,
          b1 = a + (2 * PI) / p.nb - a0,
          m = Math.max(1, Math.round((rh * (b1 - b0)) / Math.max(he, 0.35 * rh)));
        for (let q = 1; q <= m; q++) {
          const b = b0 + ((b1 - b0) * q) / m;
          o.line(q === m && k === p.nb - 1 ? root : rh * Math.cos(b), q === m && k === p.nb - 1 ? -hb : rh * Math.sin(b), 'paddle', he);
        }
      }
      const wallH = Math.max(h, 0.02 * R),
        lay = layers(p, Math.min(he, h), Math.min(2.2 * he, 1.2 * (rz - ri))),
        inner = MR.hybrid({ loops: [ring(seam, 'seam', true), facing(o.loop(), false)], hmax: h, growth: 0.2, layers: lay });
      // tank wall with baffles
      const w = new Outline(R * Math.cos(bt / 2 / R), R * Math.sin(bt / 2 / R)),
        nb = p.nw || 1,
        db = p.nw ? bt / 2 / R : 0;
      if (!p.nw) w.p[0] = [R, 0];
      for (let k = 0; k < nb; k++) {
        const a = (2 * PI * k) / nb,
          b0 = a + db,
          b1 = a + (2 * PI) / nb - db,
          m = Math.max(8, Math.round((R * (b1 - b0)) / wallH));
        const pts = Array.from({ length: m }, (_, q) => {
          const b = b0 + ((b1 - b0) * (q + 1)) / m;
          return [R * Math.cos(b), R * Math.sin(b)];
        });
        if (!p.nw) pts[m - 1] = [R, 0];
        w.curve(pts, 'tank');
        if (p.nw) {
          const e = a + (2 * PI) / nb,
            y = R * Math.sin(db),
            at = (u, v) => spin([u, v], e);
          w.line(...at(rb, -y), 'baffles', Math.min(h, bt)).line(...at(rb, y), 'baffles', Math.min(h, bt));
          w.line(...(k === nb - 1 ? w.p[0] : at(R * Math.cos(db), y)), 'baffles', Math.min(h, bt));
        }
      }
      const outer = MR.hybrid({
        loops: [w.loop(), ring(seam, 'seam')],
        hmax: h,
        growth: 0.2,
        layers: layers(p, Math.min(h, bt), Math.min(2 * wallH, 1.6 * (rb - rz))),
      });
      return rotor(inner, outer, ['paddle-zone', 'tank-zone']);
    },
    s => {
      fluid(s, WATER, { mu: 0.05 });
      s.cells['paddle-zone'] = { ...s.cells['paddle-zone'], rotating: true, omega: 6 };
      bc(s, 'paddle', 'wall', { motion: 'rotating', omega: 6 });
      refer(s, 0.5, 0.17);
    },
  );

  add(
    'blower',
    ROT,
    'Radial fan with casing',
    'Curved blades spinning inside a snail-shell casing: air comes in at the middle and leaves through the outlet duct.',
    [
      P('r2', 'Wheel outer radius', 0.1, 'm', lim(1e-3, 20)),
      P('r1', 'Wheel inner radius', 0.6, 'of the outer', lim(0.3, 0.85)),
      P('nb', 'Blades', 11, '', lim(3, 24, { int: 1 })),
      P('b1', 'Blade angle at the inside', 35, '° from tangent', lim(15, 90)),
      P('b2', 'Blade angle at the outside', 45, '° from tangent', lim(15, 90)),
      P('t', 'Blade thickness', 0.03, 'wheel radii', lim(0.008, 0.1)),
      P('grow', 'Casing growth', 0.75, 'wheel radii', lim(0.25, 2)),
      P('clear', 'Gap at the tongue', 0.15, 'wheel radii', lim(0.08, 0.5)),
      P('Lo', 'Outlet length', 2, 'wheel radii', lim(0.5, 10)),
      ACROSS('Cells across the wheel radius', 40, 15, 150),
      ...LAYERS(3),
    ],
    p => {
      const R = p.r2,
        r1 = p.r1 * R,
        t = p.t * R,
        h = R / p.n,
        rz = R * (1 + 0.45 * p.clear),
        rs = R * (1 + p.clear),
        re = rs + p.grow * R,
        r0 = 0.72 * r1,
        he = Math.min(h, 0.8 * t);
      const pitch = (2 * PI * r1) / p.nb;
      if (pitch * Math.sin(p.b1 * RAD) < 3 * t) throw Error('The blades are too crowded at the inside. Use fewer or thinner blades.');
      // blade centre line whose angle to the tangent runs evenly from b1 to b2; blades lean back against the turn
      const M = Math.max(6, Math.round((R - r1) / Math.sin(Math.min(p.b1, p.b2) * RAD) / (1.3 * he))),
        line = [];
      let a = 0;
      for (let i = 0; i <= M; i++) {
        const r = r1 + t / 2 + ((R - r1 - t) * i) / M;
        line.push([r * Math.cos(a), r * Math.sin(a)]);
        const b = (p.b1 + ((p.b2 - p.b1) * (i + 0.5)) / M) * RAD;
        a -= (R - r1 - t) / M / (r * Math.tan(b));
      }
      const shape = strip(line, t),
        n = Math.round((2 * PI * rz) / Math.min(h, 0.3 * p.clear * R)),
        seam = circle(rz, n),
        n0 = Math.max(16, Math.round((2 * PI * r0) / (1.2 * h)));
      const loops = [ring(seam, 'seam', true), ring(circle(r0, n0), 'inlet')];
      for (let k = 0; k < p.nb; k++)
        loops.push(
          ring(
            shape.map(q => spin(q, (2 * PI * k) / p.nb)),
            'blades',
          ),
        );
      const room = Math.min(pitch * Math.sin(p.b1 * RAD) - t, 1.1 * (rz - R)),
        inner = MR.hybrid({ loops, hmax: h, growth: 0.2, layers: layers(p, he, room) });
      // casing: spiral, outlet duct and a rounded tongue
      const f = 0.05 * R,
        N = Math.round((2 * PI * (rs + re)) / 2 / (1.3 * h)),
        spiral = Array.from({ length: N + 1 }, (_, i) => {
          const b = (2 * PI * i) / N,
            r = rs + ((re - rs) * i) / N;
          return i === N ? [re, 0] : [r * Math.cos(b), r * Math.sin(b)];
        }),
        o = new Outline(rs, 0)
          .curve(spiral.slice(1), 'casing')
          .line(re, p.Lo * R, 'casing', 1.3 * h)
          .line(rs + 2 * f, p.Lo * R, 'outlet', 1.3 * h)
          .line(rs + 2 * f, 0, 'casing', 1.3 * h);
      o.curve(
        [1, 2, 3, 4].map(k => (k === 4 ? [rs, 0] : [rs + f + f * Math.cos((PI * k) / 4), -f * Math.sin((PI * k) / 4)])),
        'casing',
      );
      const outer = MR.hybrid({ loops: [o.loop(), ring(seam, 'seam')], hmax: 1.4 * h, growth: 0.18, layers: layers(p, h, 2 * (rs - rz) * 0.8) });
      return rotor(inner, outer, ['wheel-zone', 'casing-zone']);
    },
    s => {
      fluid(s, AIR);
      turbulent(s, 'ke');
      bc(s, 'inlet', 'velocity-inlet', { U: 3, TI: 5, mr: 10 });
      s.cells['wheel-zone'] = { ...s.cells['wheel-zone'], rotating: true, omega: 100 };
      bc(s, 'blades', 'wall', { motion: 'rotating', omega: 100 });
      refer(s, 10, 0.1);
    },
  );

  /* ====================================================================================================
     3D shapes
     ==================================================================================================== */
  // round cross-section with wall layers
  const disc = (p, D) => {
    const h = D / p.n;
    return MR.hybrid({
      loops: [ring(circle(D / 2, Math.max(12, Math.round((PI * D) / h))), 'wall', true)],
      hmax: 1.15 * h,
      growth: 0.25,
      layers: layers(p, h, D),
    });
  };
  const along = (L, h, k = 2.2) => {
    const n = Math.max(6, Math.round(L / (k * h)));
    if (n > 3000) throw Error('That pipe is too long for this cell size. Use fewer cells across or make it shorter.');
    return n;
  };
  const PIPE = [ACROSS('Cells across', 13, 6, 60), P('step', 'Cell length along', 2.2, '× cell width', lim(0.5, 12)), ...LAYERS(4, 1.3)];
  const pipeStart = s => {
    fluid(s, WATER);
    turbulent(s, 'ke');
    inlet(s, 1);
    refer(s, 1, 0.05);
  };

  add(
    'pipe3',
    D3,
    'Straight pipe (3D)',
    'A round pipe in full 3D, for checking a setup or as a clean starting point.',
    [P('D', 'Diameter', 0.05, 'm', lim(1e-6, 100)), P('L', 'Length', 8, 'diameters', lim(0.5, 200)), ...PIPE],
    p => {
      const L = p.L * p.D,
        n = along(L, p.D / p.n, p.step);
      return prism(disc(p, p.D), n, (a, b, s) => [(L * s) / n, a, b], { back: 'inlet', front: 'outlet' });
    },
    pipeStart,
  );
  add(
    's-pipe',
    D3,
    'S-bend pipe (3D)',
    'A round pipe that bends one way and back again, long enough to see the swirling side flow that bends create.',
    [
      P('D', 'Diameter', 0.05, 'm', lim(1e-6, 100)),
      P('R', 'Bend radius', 2, 'diameters', lim(0.6, 50)),
      P('ang', 'Turn of each bend', 45, '°', lim(5, 150)),
      P('Lm', 'Straight between bends', 0.5, 'diameters', lim(0, 50)),
      P('L1', 'Straight before', 2, 'diameters', lim(0.2, 50)),
      P('L2', 'Straight after', 4, 'diameters', lim(0.5, 100)),
      ...PIPE,
    ],
    p => {
      const D = p.D,
        C = course([[p.L1 * D], [p.R * D, p.ang], ...(p.Lm > 0 ? [[p.Lm * D]] : []), [p.R * D, -p.ang], [p.L2 * D]]),
        n = along(C.L, D / p.n, p.step);
      return prism(
        disc(p, D),
        n,
        (a, b, s) => {
          const [x, y, t] = C.at((C.L * s) / n);
          return [x - a * Math.sin(t), y + a * Math.cos(t), b];
        },
        { back: 'inlet', front: 'outlet' },
      );
    },
    pipeStart,
  );
  add(
    'coil',
    D3,
    'Coiled pipe (3D)',
    'A pipe wound into a coil, as in compact heaters and coolers, where the curve keeps stirring the flow.',
    [
      P('D', 'Pipe diameter', 0.02, 'm', lim(1e-6, 10)),
      P('Dc', 'Coil diameter', 8, 'pipe diameters', lim(1.6, 200)),
      P('pitch', 'Rise per turn', 1.8, 'pipe diameters', lim(1.05, 50)),
      P('turns', 'Turns', 2, '', lim(0.1, 20)),
      ACROSS('Cells across', 11, 6, 40),
      P('step', 'Cell length along', 3.5, '× cell width', lim(0.5, 12)),
      ...LAYERS(3, 1.3),
    ],
    p => {
      const D = p.D,
        R = (p.Dc * D) / 2,
        k = (p.pitch * D) / (2 * PI),
        A = 2 * PI * p.turns,
        L = A * Math.hypot(R, k),
        n = along(L, D / p.n, p.step),
        c = R / Math.hypot(R, k),
        q = k / Math.hypot(R, k);
      if (n < 12 * p.turns) throw Error('Too few cells around each turn. Use shorter cells along the pipe.');
      return prism(
        disc(p, D),
        n,
        (a, b, s) => {
          const t = (A * s) / n,
            C = Math.cos(t),
            S = Math.sin(t);
          return [(R + a) * C + b * q * S, k * t + b * c, (R + a) * S - b * q * C];
        },
        { back: 'inlet', front: 'outlet' },
      );
    },
    s => {
      fluid(s, WATER);
      inlet(s, 0.05);
      refer(s, 0.05, 0.02);
    },
  );

  /* A pipe tee with a true round-to-round joint. The mid-plane is a straight grid in units of the pipe radius; each layer z runs from
     -1 to 1 and is bent onto the pipes, so opposite layers meet the wall. */
  const bend = (q, z) => {
    const r = Math.max(q, Math.abs(z)),
      d = Math.hypot(q, z);
    return d < 1e-12 ? 1 : 1 - r + (r * r) / d;
  };
  add(
    'tee3',
    D3,
    'Pipe tee (3D)',
    'A round pipe with a round branch at right angles; the branch can narrow after the joint.',
    [
      P('D', 'Pipe diameter', 0.05, 'm', lim(1e-6, 100)),
      P('db', 'Branch diameter', 1, 'pipe diameters', lim(0.3, 1)),
      P('L1', 'Length before the branch', 3, 'diameters', lim(1, 50)),
      P('L2', 'Length after the branch', 5, 'diameters', lim(1, 100)),
      P('Lb', 'Branch length', 4, 'diameters', lim(1.2, 50)),
      ACROSS('Cells across', 14, 6, 50),
      P('bias', 'Wall refinement', 2.5, '×', lim(1, 20)),
    ],
    p => {
      const R = p.D / 2,
        a = 2 * p.L1,
        b = 2 * p.L2,
        c = 2 * p.Lb,
        h = 2 / p.n,
        U = MR.spacing(-1, 1, p.n, p.bias, 'both'),
        xs = join(seg(-a, -1, 3 * h, 0, U[1] - U[0], 0.25), U, seg(1, b, 3 * h, U[1] - U[0], 0, 0.25)),
        ys = join(U, seg(1, c, 3 * h, U[1] - U[0], 0, 0.25)),
        flat = grid(xs, ys, {
          mask: (x, y) => y < 1 || Math.abs(x) < 1,
          tag: (x, y, d) =>
            d === 'v' && x < -a + 1e-9 ? 'inlet' : d === 'v' && x > b - 1e-9 ? 'outlet' : d === 'h' && y > c - 1e-9 ? 'outlet-branch' : 'wall',
        }),
        e = 1e-9;
      return prism(
        flat,
        p.n,
        (x, y, s) => {
          const z = U[s],
            ax = Math.abs(x),
            sg = Math.sign(x);
          if (y > 1 + e) {
            const m = bend(ax, z),
              Y = m + ((y - 1) * (c - m)) / (c - 1),
              f = 1 + (p.db - 1) * smooth((Y - 1.15) / 1.2);
            return [R * x * m * f, R * Y, R * z * m * f];
          }
          if (ax > 1 + e) {
            const m = bend(Math.abs(y), z),
              E = sg < 0 ? a : b;
            return [R * sg * (m + ((ax - 1) * (E - m)) / (E - 1)), R * y * m, R * z * m];
          }
          const m = bend(y > 0 ? Math.min(ax, y) : -y, z);
          return [R * x * m, R * y * m, R * z * m];
        },
        { back: 'wall', front: 'wall' },
      );
    },
    s => {
      pipeStart(s);
      s.controls.u = 0.6;
    },
  );

  add(
    'duct3',
    D3,
    'Rectangular duct (3D)',
    'A straight duct with four walls; corners create weak side flows that a flat model cannot show.',
    [
      P('H', 'Height', 0.1, 'm', lim(1e-6, 100)),
      P('W', 'Width', 1.5, 'heights', lim(0.1, 20)),
      P('L', 'Length', 10, 'heights', lim(0.5, 200)),
      ACROSS('Cells across the height', 16, 4, 80),
      P('bias', 'Wall refinement', 3, '×', lim(1, 100)),
      P('step', 'Cell length along', 3, '× cell height', lim(0.5, 20)),
    ],
    p => {
      const { H } = p,
        W = p.W * H,
        L = p.L * H,
        h = H / p.n,
        nz = Math.max(4, Math.round(W / h)),
        Z = MR.spacing(-W / 2, W / 2, nz, p.bias, 'both');
      return prism(
        grid(MR.spacing(0, L, along(L, h, p.step)), MR.spacing(0, H, p.n, p.bias, 'both'), {
          tag: (x, y, d) => (d === 'v' ? (x < L / 2 ? 'inlet' : 'outlet') : y < H / 2 ? 'wall-bottom' : 'wall-top'),
        }),
        nz,
        (x, y, s) => [x, y, Z[s]],
        { back: 'wall-left', front: 'wall-right' },
      );
    },
    s => {
      fluid(s, AIR);
      turbulent(s, 'ke');
      inlet(s, 5);
      refer(s, 5, 0.1);
    },
  );

  const HALF = P('half', 'Model', 'half with a mirror plane', '', { opts: ['whole', 'half with a mirror plane'] });
  add(
    'box3',
    D3,
    'Box in a wind tunnel (3D)',
    'A block on the floor or lifted off it, for a building, a container or electronics in an air stream.',
    [
      P('H', 'Box height', 1, 'm', lim(1e-5, 500)),
      P('L', 'Box length', 1, 'heights', lim(0.1, 20)),
      P('W', 'Box width', 1, 'heights', lim(0.1, 20)),
      P('gap', 'Gap under the box', 0, 'heights', lim(0, 5)),
      P('up', 'Upstream', 3.5, 'heights', lim(1, 20)),
      P('down', 'Downstream', 8, 'heights', lim(2, 50)),
      P('side', 'Beside and above', 3, 'heights', lim(1, 20)),
      HALF,
      ACROSS('Cells up the box', 12, 4, 50),
    ],
    p => {
      const H = p.H,
        L = p.L * H,
        W = p.W * H,
        g = p.gap > 0.02 ? p.gap * H : 0,
        h = H / p.n,
        c = 0.7 * h,
        far = H / 1.8,
        x0 = -p.up * H,
        x1 = L + p.down * H,
        half = p.half[0] === 'h',
        xs = join(seg(x0, 0, far, 0, c, 0.28), seg(0, L, 1.2 * h, c, c), seg(L, x1, far, c, 0, 0.16)),
        ys = join(...(g ? [seg(0, g, h, c, c)] : []), seg(g, g + H, 1.2 * h, c, c), seg(g + H, g + (1 + p.side) * H, far, c, 0, 0.28)),
        zp = join(seg(0, W / 2, 1.2 * h, 0, c), seg(W / 2, W / 2 + p.side * H, far, c, 0, 0.28)),
        zs = half
          ? zp
          : zp
              .slice(1)
              .reverse()
              .map(v => -v)
              .concat(zp),
        top = ys[ys.length - 1],
        t = 1e-9 * H;
      const m = prism(
        grid(xs, ys, { tag: (x, y, d) => (d === 'v' ? (x < x0 + t ? 'inlet' : 'outlet') : y < t ? 'ground' : 'top-side') }),
        zs.length - 1,
        (x, y, s) => [x, y, zs[s]],
        {
          keep: (x, y, s) => !(x > 0 && x < L && y > g && y < g + H && Math.abs(zs[s] + zs[s + 1]) / 2 < W / 2),
          cut: () => 'box',
          back: half ? 'symmetry' : 'side-a',
          front: 'side-b',
        },
      );
      return top > 0 ? m : null;
    },
    s => {
      fluid(s, AIR);
      turbulent(s, 'ke');
      inlet(s, 10, { TI: 5, mr: 20 });
      refer(s, 10, 1, 0.5);
    },
  );

  add(
    'cyl3',
    D3,
    'Cylinder between walls (3D)',
    'A round post across a channel. The standard sizes match a well-known 3D benchmark (Schäfer and Turek, 1996). Shorten the post to give it a free end.',
    [
      P('D', 'Post diameter', 0.1, 'm', lim(1e-5, 100)),
      P('H', 'Channel height', 4.1, 'diameters', lim(1.5, 30)),
      P('W', 'Channel width (post length)', 4.1, 'diameters', lim(0.5, 30)),
      P('yc', 'Post centre above the floor', 2, 'diameters', lim(0.7, 29)),
      P('up', 'Upstream', 5, 'diameters', lim(1.5, 30)),
      P('down', 'Downstream', 20, 'diameters', lim(4, 100)),
      P('tall', 'Post length', 1, 'of the width', lim(0.15, 1)),
      P('n', 'Points around the post', 32, '', lim(16, 160, { int: 1 })),
      P('nz', 'Cells across the width', 12, '', lim(4, 100, { int: 1 })),
      P('bias', 'Refinement at the end walls', 3, '×', lim(1, 50)),
      ...LAYERS(4, 1.3),
    ],
    p => {
      const D = p.D,
        H = p.H * D,
        W = p.W * D,
        r = D / 2,
        yc = p.yc * D,
        h = (PI * D) / p.n,
        hm = H / 11,
        free = p.tall < 0.999;
      if (yc < 0.65 * D || yc > H - 0.65 * D) throw Error('The post touches the channel wall. Move it or make the channel higher.');
      const o = new Outline(-p.up * D, -yc)
          .line(p.down * D, -yc, 'wall-bottom', hm)
          .line(p.down * D, H - yc, 'outlet', hm)
          .line(-p.up * D, H - yc, 'wall-top', hm)
          .line(-p.up * D, -yc, 'inlet', hm),
        body = circle(r, p.n),
        lay = layers(p, h, Math.min(yc, H - yc) - r),
        outer = MR.hybrid({
          loops: [o.loop(), ring(body, 'seam', false, true)],
          hmax: hm,
          growth: 0.2,
          refine: [{ x0: 0, x1: 4 * D, y0: -0.7 * D, y1: 0.7 * D, h: 0.22 * D }],
          layers: lay,
        });
      let m = outer;
      if (free)
        m = weld([outer, pastEnd(body, lay, 1.5 * h)], ['seam'], {
          zones: [{ name: 'fluid' }, { name: 'core' }],
        });
      else for (const z of m.zones) if (z.name === 'seam') Object.assign(z, { name: 'post', type: 'wall' });
      const Z = free
          ? join(
              MR.spacing(0, p.tall * W, Math.max(3, Math.round(p.nz * p.tall)), p.bias, 'both'),
              MR.spacing(p.tall * W, W, Math.max(3, Math.round(p.nz * (1 - p.tall)) + 2), p.bias, 'both'),
            )
          : MR.spacing(0, W, p.nz, p.bias, 'both'),
        tip = free ? Math.max(3, Math.round(p.nz * p.tall)) : 0;
      return prism(m, Z.length - 1, (x, y, s) => [x, y, Z[s]], {
        keep: free ? (x, y, s, z) => z !== 'core' || s >= tip : null,
        cut: () => 'post',
        back: 'wall-left',
        front: 'wall-right',
        zone: () => 0,
        cellZones: [{ name: 'fluid', type: 'fluid' }],
      });
    },
    s => {
      fluid(s, { name: 'test fluid', rho: 1, mu: 1e-3, cp: 4182, kt: 0.6 });
      inlet(s, 0.2);
      refer(s, 0.2, 0.1, 0.041);
    },
  );

  add(
    'step3',
    D3,
    'Step with side walls (3D)',
    'Flow over a downward step in a channel of finite width. The side walls bend the recirculation behind the step.',
    [
      P('S', 'Step height', 0.05, 'm', lim(1e-6, 100)),
      P('hi', 'Channel height before the step', 1, 'step heights', lim(0.2, 20)),
      P('W', 'Channel width', 8, 'step heights', lim(0.5, 100)),
      P('Li', 'Length before', 3, 'step heights', lim(0.5, 50)),
      P('Lo', 'Length after', 16, 'step heights', lim(4, 200)),
      HALF,
      ACROSS('Cells up the step', 10, 4, 60),
    ],
    p => {
      const S = p.S,
        h = S / p.n,
        c = 0.6 * h,
        Hi = p.hi * S,
        W = p.W * S,
        x0 = -p.Li * S,
        x1 = p.Lo * S,
        t = 1e-9 * S,
        half = p.half[0] === 'h',
        z0 = half ? 0 : -W / 2,
        Z = seg(z0, W / 2, 3 * h, half ? 0 : c, c, 0.25);
      return prism(
        grid(join(seg(x0, 0, 3 * h, 0, c, 0.25), seg(0, x1, 5 * h, c, 0, 0.09)), join(seg(0, S, 1.3 * h, c, c), seg(S, S + Hi, 1.3 * h, c, c)), {
          mask: (x, y) => x > 0 || y > S,
          tag: (x, y, d) => (d === 'v' ? (x < x0 + t ? 'inlet' : x > x1 - t ? 'outlet' : 'wall-step') : y > S + Hi - t ? 'wall-top' : 'wall-bottom'),
        }),
        Z.length - 1,
        (x, y, s) => [x, y, Z[s]],
        { back: half ? 'symmetry' : 'wall-left', front: 'wall-right' },
      );
    },
    s => {
      fluid(s, AIR);
      inlet(s, 0.1);
      refer(s, 0.1, 0.05);
    },
  );

  add(
    'heatsink3',
    D3,
    'Heat sink with a fan stream (3D)',
    'Air blown along the fins of a metal heat sink. The sides repeat, so a few fins stand for a wide one.',
    [
      P('nf', 'Fins in the model', 3, '', lim(1, 16, { int: 1 })),
      P('tf', 'Fin thickness', 0.0015, 'm', lim(1e-6, 1)),
      P('gap', 'Space between fins', 0.004, 'm', lim(1e-6, 1)),
      P('hf', 'Fin height', 0.02, 'm', lim(1e-6, 1)),
      P('tb', 'Base thickness', 0.003, 'm', lim(1e-6, 1)),
      P('Lf', 'Fin length', 0.05, 'm', lim(1e-6, 10)),
      P('up', 'Upstream', 0.4, 'fin lengths', lim(0.1, 10)),
      P('down', 'Downstream', 1, 'fin lengths', lim(0.2, 20)),
      P('by', 'Free space above the fins', 0.5, 'fin heights', lim(0.05, 10)),
      ACROSS('Cells between fins', 6, 3, 40),
      METAL,
    ],
    p => {
      const h = p.gap / p.n,
        c = 0.7 * h,
        Lf = p.Lf,
        far = Lf / 12,
        x0 = -p.up * Lf,
        x1 = Lf + p.down * Lf,
        y1 = p.tb + p.hf,
        y2 = y1 + p.by * p.hf,
        t = 1e-9 * Lf;
      let z = -p.gap / 2,
        Z = [z];
      const F = [];
      for (let i = 0; i < p.nf; i++) {
        Z = join(Z, seg(z, z + p.gap / 2, 1.15 * h, 0, c));
        z += p.gap / 2;
        F.push([z, z + p.tf]);
        Z = join(Z, MR.spacing(z, z + p.tf, Math.max(2, Math.round(p.tf / (1.5 * h)))));
        z += p.tf;
        Z = join(Z, seg(z, z + p.gap / 2, 1.15 * h, c, 0));
        z += p.gap / 2;
      }
      const w = 2 * h,
        flat = grid(
          join(seg(x0, 0, far, 0, w, 0.3), seg(0, Lf, far, w, w, 0.3), seg(Lf, x1, far * 1.6, w, 0, 0.2)),
          join(seg(0, p.tb, p.tb / 2), seg(p.tb, y1, p.hf / 8, c, 1.5 * c, 0.4), seg(y1, y2, p.hf / 7, 1.5 * c, 1.5 * c, 0.4)),
          { tag: (x, y, d) => (d === 'v' ? (x < x0 + t ? 'inlet' : 'outlet') : y < t ? (x > 0 && x < Lf ? 'base' : 'floor') : 'wall-top') },
        ),
        mid = s => (Z[s] + Z[s + 1]) / 2,
        metal = (x, y, s) => x > 0 && x < Lf && (y < p.tb || (y < y1 && F.some(f => mid(s) > f[0] && mid(s) < f[1])));
      const solid = solidOn(p);
      return prism(flat, Z.length - 1, (x, y, s) => [x, y, Z[s]], {
        keep: solid ? null : (x, y, s) => !metal(x, y, s),
        zone: solid ? (x, y, s) => (metal(x, y, s) ? 1 : 0) : null,
        cellZones: solid
          ? [
              { name: 'fluid', type: 'fluid' },
              { name: 'heat-sink', type: 'solid' },
            ]
          : null,
        cut: () => 'fins',
        back: 'symmetry',
        front: 'symmetry',
      });
    },
    s => {
      fluid(s, AIR);
      s.models.energy = true;
      inlet(s, 1.5, { T: 300 });
      for (const z of ['fins', 'base']) bc(s, z, 'wall', { thermal: 'temp', T: 340 });
      refer(s, 1.5, 0.05);
    },
  );

  add(
    'wing3',
    D3,
    'Tapered wing with a free tip (3D)',
    'Half a wing with a mirror plane at the root. Set taper, sweep and twist, and see the tip vortex form.',
    [
      P('code', 'Section (NACA code)', '2412', '', { text: 1 }),
      P('c', 'Chord at the root', 1, 'm', lim(1e-4, 100)),
      P('b', 'Half span', 2.5, 'root chords', lim(0.5, 12)),
      P('taper', 'Tip chord', 0.6, 'of the root', lim(0.25, 1.2)),
      P('sweep', 'Sweep', 10, '°', lim(-20, 40)),
      P('dih', 'Dihedral', 0, '°', lim(-10, 10)),
      P('twist', 'Twist at the tip', -2, '°', lim(-10, 10)),
      P('aoa', 'Angle of attack', 6, '°', lim(-15, 20)),
      P('up', 'Upstream', 4, 'chords', lim(2, 30)),
      P('down', 'Downstream', 7, 'chords', lim(3, 60)),
      P('side', 'Above, below and past the tip', 4, 'chords', lim(2, 30)),
      P('n', 'Points per side', 22, '', lim(10, 120, { int: 1 })),
      P('nz', 'Cells along the half span', 16, '', lim(6, 120, { int: 1 })),
      P('nl', 'Wall layers', 5, '', lim(0, 30, { int: 1 })),
      P('first', 'First layer', 0.003, 'chords', lim(1e-6, 0.05)),
      P('ratio', 'Layer growth', 1.35, '', lim(1, 1.6)),
    ],
    p => {
      const c = p.c,
        S = placed(section(fromCode(p.code), p.n, 0.006, 1.6), c, -p.aoa * RAD),
        A = p.up * c,
        B = p.down * c,
        E = p.side * c,
        far = E / 3,
        outer = MR.hybrid({
          loops: [farBox(-A, B, -E, E, far, ['bottom-side', 'outlet', 'top-side', 'inlet']), ring(S, 'seam', false, true)],
          hmax: far,
          growth: 0.3,
          layers: foilLayers(p),
        }),
        core = pastEnd(S, foilLayers(p), 0.08 * c, 0.5),
        m = weld([outer, core], ['seam'], { zones: [{ name: 'fluid' }, { name: 'core' }] }),
        b = p.b * c,
        dz = b / p.nz,
        Z = join(seg(0, b, 1.25 * dz, 0, 0.3 * dz, 0.25), seg(b, b + E, far, 0.3 * dz, 0, 0.35)),
        tip = Z.findIndex(z => Math.abs(z - b) < 1e-9 * b);
      return prism(
        m,
        Z.length - 1,
        (x, y, s) => {
          // the section shrinks, twists and shifts along the span; the far boundary stays put
          const f = Math.min(1, Z[s] / b),
            z = Math.min(Z[s], b),
            k = 1 + (p.taper - 1) * f,
            q = spin([x * k, y * k], p.twist * -RAD * f),
            d = Math.max(x < 0 ? -x / A : x / B, Math.abs(y) / E),
            w = 1 - smooth((d - 0.2) / 0.75);
          return [x + w * (q[0] + z * Math.tan(p.sweep * RAD) - x), y + w * (q[1] + z * Math.tan(p.dih * RAD) - y), Z[s]];
        },
        {
          keep: (x, y, s, zone) => zone !== 'core' || s >= tip,
          cut: () => 'wing',
          back: 'symmetry',
          front: 'far-side',
          zone: () => 0,
          cellZones: [{ name: 'fluid', type: 'fluid' }],
        },
      );
    },
    s => {
      fluid(s, AIR);
      turbulent(s, 'sa');
      inlet(s, 40, { TI: 1, mr: 3 });
      refer(s, 40, 1, 2);
    },
  );

  add(
    'cyclone',
    D3,
    'Cyclone separator (3D)',
    'Air enters along the wall of a round body, spins down into the cone and leaves through a pipe in the lid, throwing dust to the wall.',
    [
      P('D', 'Body diameter', 0.2, 'm', lim(1e-3, 50)),
      P('de', 'Exit pipe diameter', 0.5, 'body diameters', lim(0.2, 0.75)),
      P('S', 'Exit pipe depth', 0.6, 'body diameters', lim(0.2, 2)),
      P('a', 'Inlet height', 0.45, 'body diameters', lim(0.1, 1.5)),
      P('arc', 'Inlet width around the body', 50, '°', lim(15, 360)),
      P('h', 'Straight body height', 1.4, 'body diameters', lim(0.5, 6)),
      P('Hc', 'Cone height', 2, 'body diameters', lim(0.5, 8)),
      P('B', 'Dust outlet diameter', 0.38, 'body diameters', lim(0.1, 0.9)),
      ACROSS('Cells across the body', 24, 12, 80),
      ...LAYERS(3, 1.3),
    ],
    p => {
      const D = p.D,
        R = D / 2,
        re = p.de * R,
        t = Math.max(0.035 * R, 0.03 * re),
        h = D / p.n;
      if (p.S > p.h * 0.95) throw Error('The exit pipe must end inside the straight body.');
      if (p.a > p.S * 0.98) throw Error('The inlet should be above the end of the exit pipe. Make it lower or the pipe longer.');
      const nt = Math.max(20, Math.round((2 * PI * re) / Math.min(h, re / 3))),
        A = circle(re, nt),
        ro = re + t,
        O = circle(ro, nt),
        lay = layers(p, h, 1.6 * (R - ro)),
        in1 = MR.hybrid({ loops: [ring(A, 'seam', true)], hmax: h, growth: 0.25 }),
        wall = annulus(re, ro, [0, 1], nt, ['seam', 'seam']),
        out = MR.hybrid({
          loops: [ring(circle(R, Math.max(24, Math.round((2 * PI * R) / h))), 'wall', true), ring(O, 'seam')],
          hmax: h,
          growth: 0.25,
          layers: lay,
        });
      const m = weld([in1, wall, out], ['seam'], { zones: [{ name: 'core' }, { name: 'pipe' }, { name: 'fluid' }] });
      // heights from the lid downwards
      const k = 1.6 * h,
        Z = join(seg(0, p.a * D, k), seg(p.a * D, p.S * D, k), seg(p.S * D, p.h * D, 1.3 * k), seg(p.h * D, (p.h + p.Hc) * D, 1.5 * k)),
        depth = s => (Z[s] + Z[s + 1]) / 2,
        cone = z => (z <= p.h * D ? 1 : 1 + ((p.B - 1) * (z - p.h * D)) / (p.Hc * D)),
        top = Z[Z.length - 1],
        half = (p.arc * RAD) / 2;
      return prism(
        m,
        Z.length - 1,
        (x, y, s) => {
          const f = cone(Z[s]);
          return [x * f, top - Z[s], y * f];
        },
        {
          keep: (x, y, s, z) => z !== 'pipe' || depth(s) > p.S * D,
          cut: () => 'centre-pipe',
          side: (z, s, c) => (depth(s) < p.a * D && Math.abs(Math.atan2(c[1], c[0])) < half ? 'inlet' : 'wall'),
          back: (x, y) => (Math.hypot(x, y) < re ? 'outlet' : 'lid'),
          front: 'dust-bin',
          zone: () => 0,
          cellZones: [{ name: 'fluid', type: 'fluid' }],
        },
      );
    },
    s => {
      fluid(s, AIR);
      turbulent(s, 'ke');
      // mostly along the wall with a small part inwards
      bc(s, 'inlet', 'velocity-inlet', {
        mode: 'components',
        U: 10,
        u: '10*z/sqrt(x*x+z*z) - 2.5*x/sqrt(x*x+z*z)',
        v: 0,
        w: '-10*x/sqrt(x*x+z*z) - 2.5*z/sqrt(x*x+z*z)',
        TI: 5,
        mr: 10,
      });
      Object.assign(s.controls, { u: 0.5 });
      refer(s, 10, 0.2);
    },
  );

  /* PART5 */
  MR.templates = MR.templates || [];
  for (const t of shapes) if (!MR.templates.some(q => q.id === t.id)) MR.templates.push(t);
})(typeof globalThis !== 'undefined' ? globalThis : self);
