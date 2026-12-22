/* Cribwork geometry: turns the parts of a document into faces, edges, corners and a closed triangle skin.

   TR.geom.build(doc, assets)            -> { parts:[GPart] } placed in world metres (GPart is described in CONTRACT.md)
   TR.geom.part(src, assets, units)      -> one GPart before placement
   TR.geom.bodies(src, assets)           -> [{ body, name, kind, color, vol }]   what a source can be split into
   TR.geom.project(g, faceId, p)         -> closest point on the true surface ; projectEdge(g, edgeId, p) for curves
   TR.geom.normal(g, faceId, p)          -> outward unit normal of the true surface at p
   TR.geom.massProps(g, density, {thick, area})
   TR.geom.tessellationFromTriangles(V, T, opts)   triangle soup -> GPart with .bodies, .watertight, .notes
   TR.geom.assemble(V, T, TF, opts)      skin with known face ids -> GPart (fits surface types, finds edges and corners)
   TR.geom.check(g)                      -> { watertight, euler, open, nonManifold, flipped }
   TR.geom.boolean(op, a, b)             op 'union'|'subtract'|'intersect' on closed parts

   Facts other modules can lean on
   - faces[i].id === i, edges[i].id === i, verts[i].id === i for every GPart.
   - Extra face fields: `sense` +1 when the outward normal points away from the axis or centre, -1 for holes and inside
     fillets. `axis.o` of a sphere is its centre. A cone has radius r at axis.o and `k` = dr/dz along axis.d.
     A torus has ring radius r and tube radius r2.
   - Edges that belong to one face only (sheet borders) have faces:[f0].
   - vi of an edge runs along P; closed edges repeat the first point in both. verts[i].vi is the index into V.

   Where the built-in shapes sit and how their faces are numbered
   box, plateHole   corner at the origin. 0 -x, 1 +x, 2 -y, 3 +y, 4 -z, 5 +z, 6 hole. Edges 0-3 bottom, 4-7 top, 8-11 upright
                    (0: y=0, 1: x=X, 2: y=Y, 3: x=0), 12 and 13 hole bottom and top.
   cyl tube disk    axis on Z from z=0. 0 bottom, 1 top, 2 outside, 3 bore
   flange           same, holes 4, 5, ... (first hole on +x)
   cone             0 bottom, 1 side, 2 top (a zero radius end has no face)
   sphere           centred on the origin. 0 outside, 1 hollow
   vessel           axis Z, straight part z=0..h. 0 inner wall, 1 outer wall, 2 inner bottom head, 3 inner top head,
                    4 outer bottom head, 5 outer top head
   bracket          legs along +x and +z, width along +y. 0 back x=0, 1 end x=a, 2 y=0, 3 y=w, 4 under z=0, 5 top z=b,
                    6 top of leg X, 7 front of leg Z, 8 inside fillet (when rf>0), then holes: leg X first, leg Z first, X second, Z second
   ibeam channel    along x from 0. 0 x=0 end, 1 x=l end, 2 under z=0, 3 top z=h, then the rest round the profile
   fin              fins run along x. 0 x=0, 1 x=X, 2 under, 3 y=0 side, 4 y=Y side, then for each fin its top, and the gaps
   extrude          0 bottom, 1 top, 2+i side from point i to i+1, then holes
   revolve          one face per outline segment that is off the axis, then start and end cut faces for a partial sweep
   bolt             axis Z, tip at z=0, shank up to l, head on top. 0 tip, 1 shank, 2 under the head, 3 head top, 4-9 head sides.
                    body 1 is the nut: 0 bottom, 1 top, 2 bore, 3-8 sides. With no body given the nut is one piece with the bolt:
                    10 shank below the nut, 11 nut bottom, 12 nut top (clamping side), 13-18 nut sides
   sheet            corner at the origin in z=0. face 0, edges 0 y=0, 1 x=X, 2 y=Y, 3 x=0, 4 hole
   sheetProfile     face 0, edge i from point i to i+1, then holes
   shellCyl         face 0, edges 0 bottom, 1 top, then 2 start and 3 end for a partial sweep
   beamLine, frame  one edge per member, one corner per point */
(function () {
  'use strict';
  const TR = globalThis.TR, G = (TR.geom = TR.geom || {});
  const { add, sub, mul, dot, cross } = TR.v3;
  /* own copies: Math.hypot is many times slower than a square root, and these run millions of times */
  const len = (a) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
  const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const perp = (n) => unit(cross(n, Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]));
  const TAU = 2 * Math.PI, NSEG = 48; // straight pieces in a full circle (7.5 degrees each)

  /* =====================================================================================
     Exact-sign 2D orientation: fast test first, exact expansion arithmetic when it is close.
     ===================================================================================== */
  const SPLIT = 134217729; // 2^27 + 1
  function twoProd(a, b, out) {
    const x = a * b, c = SPLIT * a, ah = c - (c - a), al = a - ah, d = SPLIT * b, bh = d - (d - b), bl = b - bh;
    out[1] = x; out[0] = al * bl - (x - ah * bh - al * bh - ah * bl);
  }
  /* add a double to an expansion (components in growing size) */
  function growExp(e, b) {
    let q = b; const h = [];
    for (let i = 0; i < e.length; i++) { const s = q + e[i], bv = s - q, r = q - (s - bv) + (e[i] - bv); if (r !== 0) h.push(r); q = s; }
    if (q !== 0 || !h.length) h.push(q);
    return h;
  }
  const tp = [0, 0];
  const signExp = (e) => e[e.length - 1];
  function addProd(e, a, b) { twoProd(a, b, tp); const lo = tp[0], hi = tp[1]; return growExp(growExp(e, lo), hi); }
  function orient2dExact(ax, ay, bx, by, cx, cy) {
    let e = [0];
    e = addProd(e, ax, by); e = addProd(e, -ax, cy); e = addProd(e, -cx, by);
    e = addProd(e, -ay, bx); e = addProd(e, ay, cx); e = addProd(e, cy, bx);
    return signExp(e);
  }
  /* > 0 when a, b, c turn left */
  function orient2d(ax, ay, bx, by, cx, cy) {
    const l = (ax - cx) * (by - cy), r = (ay - cy) * (bx - cx), d = l - r, e = 3.4e-16 * (Math.abs(l) + Math.abs(r));
    return d > e || -d > e ? d : orient2dExact(ax, ay, bx, by, cx, cy);
  }
  /* does d lie inside the circle through a, b, c (counter-clockwise)? Points on a common circle are everywhere in round
     parts, so anything within rounding counts as "no", which also stops endless flipping. */
  function inCircle(ax, ay, bx, by, cx, cy, dx, dy) {
    ax -= dx; ay -= dy; bx -= dx; by -= dy; cx -= dx; cy -= dy;
    const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    const t1 = bx * cy, t2 = cx * by, t3 = cx * ay, t4 = ax * cy, t5 = ax * by, t6 = bx * ay;
    const det = a2 * (t1 - t2) + b2 * (t3 - t4) + c2 * (t5 - t6);
    const mag = a2 * (Math.abs(t1) + Math.abs(t2)) + b2 * (Math.abs(t3) + Math.abs(t4)) + c2 * (Math.abs(t5) + Math.abs(t6));
    return det > 1e-11 * mag;
  }
  G.orient2d = orient2d;

  /* =====================================================================================
     Constrained Delaunay triangulation in the plane.
     cdt(P, segs) : P = flat [x,y,...], segs = flat [i,j,...] constraint edges.
     Returns { tri, inside } where inside keeps triangles enclosed by an odd number of outlines (holes drop out).
     Throws an Error with .crossing = [i,j,k,l] when two constraints cross.
     ===================================================================================== */
  G.cdt = function (P, segs, o) {
    o = o || {};
    const n = P.length / 2;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) { const x = P[2 * i], y = P[2 * i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const w = Math.max(x1 - x0, y1 - y0) || 1, mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const X = new Float64Array(n + 3), Y = new Float64Array(n + 3);
    for (let i = 0; i < n; i++) { X[i] = P[2 * i]; Y[i] = P[2 * i + 1]; }
    X[n] = mx - 60 * w; Y[n] = my - 40 * w; X[n + 1] = mx + 60 * w; Y[n + 1] = my - 40 * w; X[n + 2] = mx; Y[n + 2] = my + 70 * w;
    /* triangle t: corners v[3t..], neighbour nb[3t+i] across the edge (corner i, corner i+1), c = 1 fixed edge, 2 outline (toggles inside) */
    const v = [n, n + 1, n + 2], nb = [-1, -1, -1], c = [0, 0, 0], vt = new Int32Array(n + 3).fill(-1), same = new Int32Array(n);
    vt[n] = vt[n + 1] = vt[n + 2] = 0;
    const O = (a, b, d) => orient2d(X[a], Y[a], X[b], Y[b], X[d], Y[d]);
    const link = (t, i, u, j) => { nb[3 * t + i] = u; if (u >= 0) nb[3 * u + j] = t; };
    const edgeOf = (t, a, b) => (v[3 * t] === a && v[3 * t + 1] === b ? 0 : v[3 * t + 1] === a && v[3 * t + 2] === b ? 1 : v[3 * t + 2] === a && v[3 * t] === b ? 2 : -1);
    /* flip the edge i of t. After it t = (p, a, q'), see code; returns nothing, keeps vt, nb and c right */
    function flip(t, i) {
      const u = nb[3 * t + i], a = v[3 * t + i], b = v[3 * t + ((i + 1) % 3)], p = v[3 * t + ((i + 2) % 3)], j = edgeOf(u, b, a), q = v[3 * u + ((j + 2) % 3)];
      const tb = nb[3 * t + ((i + 1) % 3)], cb = c[3 * t + ((i + 1) % 3)], ta = nb[3 * t + ((i + 2) % 3)], ca = c[3 * t + ((i + 2) % 3)];
      const ua = nb[3 * u + ((j + 1) % 3)], da = c[3 * u + ((j + 1) % 3)], ub = nb[3 * u + ((j + 2) % 3)], db = c[3 * u + ((j + 2) % 3)];
      const jtb = tb >= 0 ? edgeOf(tb, p, b) : 0, jta = ta >= 0 ? edgeOf(ta, a, p) : 0, jua = ua >= 0 ? edgeOf(ua, q, a) : 0, jub = ub >= 0 ? edgeOf(ub, b, q) : 0;
      /* t = (p, a, q), u = (q, b, p) */
      v[3 * t] = p; v[3 * t + 1] = a; v[3 * t + 2] = q; v[3 * u] = q; v[3 * u + 1] = b; v[3 * u + 2] = p;
      link(t, 0, ta, jta); c[3 * t] = ca; link(t, 1, ua, jua); c[3 * t + 1] = da; nb[3 * t + 2] = u; c[3 * t + 2] = 0;
      link(u, 0, ub, jub); c[3 * u] = db; link(u, 1, tb, jtb); c[3 * u + 1] = cb; nb[3 * u + 2] = t; c[3 * u + 2] = 0;
      vt[a] = t; vt[p] = t; vt[q] = t; vt[b] = u;
    }
    const stack = [];
    function legalize() {
      while (stack.length) {
        const i = stack.pop(), t = stack.pop();
        const u = nb[3 * t + i];
        if (u < 0 || c[3 * t + i]) continue;
        const a = v[3 * t + i], b = v[3 * t + ((i + 1) % 3)], p = v[3 * t + ((i + 2) % 3)], j = edgeOf(u, b, a);
        if (j < 0) continue;
        const q = v[3 * u + ((j + 2) % 3)];
        if (!inCircle(X[a], Y[a], X[b], Y[b], X[p], Y[p], X[q], Y[q])) continue;
        if (O(p, a, q) <= 0 || O(q, b, p) <= 0) continue;
        flip(t, i);
        stack.push(t, 0, t, 1, u, 0, u, 1);
      }
    }
    let last = 0;
    function locate(p) {
      let t = last, guard = 0;
      for (;;) {
        let moved = false;
        const s = guard % 3;
        for (let k = 0; k < 3; k++) {
          const i = (k + s) % 3;
          if (O(v[3 * t + i], v[3 * t + ((i + 1) % 3)], p) < 0) { t = nb[3 * t + i]; moved = true; break; }
        }
        if (!moved) return t;
        if (++guard > 4 * v.length + 50) throw Error('point location failed');
      }
    }
    /* points go in along a coarse zig-zag so each search starts close to the last one */
    const ord = Array.from({ length: n }, (_, i) => i), cells = Math.max(1, Math.ceil(Math.sqrt(n / 4)));
    if (n > 30) {
      const key = new Float64Array(n);
      for (let i = 0; i < n; i++) { const r = Math.min(cells - 1, Math.floor(((Y[i] - y0) / w) * cells)), s = (X[i] - x0) / w; key[i] = r * 2 + (r & 1 ? 1 - s : s); }
      ord.sort((a, b) => key[a] - key[b]);
    }
    for (const p of ord) {
      const t = locate(p);
      last = t;
      let on = -1, dup = -1;
      for (let i = 0; i < 3; i++) { const a = v[3 * t + i]; if (X[a] === X[p] && Y[a] === Y[p]) dup = a; }
      if (dup >= 0) { same[p] = dup; continue; }
      same[p] = p;
      for (let i = 0; i < 3; i++) if (O(v[3 * t + i], v[3 * t + ((i + 1) % 3)], p) === 0) on = i;
      const A = v[3 * t], B = v[3 * t + 1], C = v[3 * t + 2];
      if (on < 0) {
        const n0 = nb[3 * t], n1 = nb[3 * t + 1], n2 = nb[3 * t + 2], j1 = n1 >= 0 ? edgeOf(n1, C, B) : 0, j2 = n2 >= 0 ? edgeOf(n2, A, C) : 0;
        const u = v.length / 3, z = u + 1;
        v.push(B, C, p, C, A, p); nb.push(-1, -1, -1, -1, -1, -1); c.push(0, 0, 0, 0, 0, 0);
        v[3 * t + 2] = p;
        nb[3 * t] = n0; link(u, 0, n1, j1); link(z, 0, n2, j2); link(t, 1, u, 2); link(u, 1, z, 2); link(z, 1, t, 2);
        vt[p] = t; vt[A] = t; vt[B] = t; vt[C] = u;
        stack.push(t, 0, u, 0, z, 0);
      } else {
        /* p sits on an edge: split both triangles at it */
        const a = v[3 * t + on], b = v[3 * t + ((on + 1) % 3)], d = v[3 * t + ((on + 2) % 3)], u = nb[3 * t + on], j = edgeOf(u, b, a), e = v[3 * u + ((j + 2) % 3)];
        const tbd = nb[3 * t + ((on + 1) % 3)], tda = nb[3 * t + ((on + 2) % 3)], uae = nb[3 * u + ((j + 1) % 3)], ueb = nb[3 * u + ((j + 2) % 3)];
        const j1 = tbd >= 0 ? edgeOf(tbd, d, b) : 0, j2 = tda >= 0 ? edgeOf(tda, a, d) : 0, j3 = uae >= 0 ? edgeOf(uae, e, a) : 0, j4 = ueb >= 0 ? edgeOf(ueb, b, e) : 0;
        const r = v.length / 3, s = r + 1;
        v[3 * t] = d; v[3 * t + 1] = a; v[3 * t + 2] = p; v[3 * u] = a; v[3 * u + 1] = e; v[3 * u + 2] = p;
        v.push(e, b, p, b, d, p); nb.push(-1, -1, -1, -1, -1, -1); c.push(0, 0, 0, 0, 0, 0);
        link(t, 0, tda, j2); link(u, 0, uae, j3); link(r, 0, ueb, j4); link(s, 0, tbd, j1);
        link(t, 1, u, 2); link(u, 1, r, 2); link(r, 1, s, 2); link(s, 1, t, 2);
        vt[p] = t; vt[a] = t; vt[d] = t; vt[e] = u; vt[b] = r;
        stack.push(t, 0, u, 0, r, 0, s, 0);
      }
      legalize();
    }
    /* ----- constraints ----- */
    /* walk the triangles round a; fn(t, i) with corner i at a; stop when it returns true */
    function around(a, fn) {
      let t = vt[a], guard = 0;
      const t0 = t;
      do {
        const i = v[3 * t] === a ? 0 : v[3 * t + 1] === a ? 1 : 2;
        if (fn(t, i)) return true;
        t = nb[3 * t + ((i + 2) % 3)];
        if (++guard > 1e6) throw Error('fan walk failed');
      } while (t !== t0 && t >= 0);
      if (t < 0) { // the fan touches the outer triangle: walk the other way too
        t = nb[3 * t0 + (v[3 * t0] === a ? 0 : v[3 * t0 + 1] === a ? 1 : 2)];
        while (t >= 0) { const i = v[3 * t] === a ? 0 : v[3 * t + 1] === a ? 1 : 2; if (fn(t, i)) return true; t = nb[3 * t + i]; }
      }
      return false;
    }
    const findEdge = (a, b) => { let r = null; around(a, (t, i) => { if (v[3 * t + ((i + 1) % 3)] === b) { r = [t, i]; return true; } if (v[3 * t + ((i + 2) % 3)] === b) { r = [t, (i + 2) % 3]; return true; } return false; }); return r; };
    function mark(t, i, flag) {
      const u = nb[3 * t + i], a = v[3 * t + i], b = v[3 * t + ((i + 1) % 3)];
      c[3 * t + i] = (c[3 * t + i] | 1) ^ flag;
      if (u >= 0) c[3 * u + edgeOf(u, b, a)] = c[3 * t + i];
    }
    function constrain(a, b, flag) {
      if (a === b) return;
      const hit = findEdge(a, b);
      if (hit) { mark(hit[0], hit[1], flag); return; }
      /* find where the segment leaves a's fan */
      let t = -1, p = -1, q = -1, via = -1;
      around(a, (s, i) => {
        const e = v[3 * s + ((i + 1) % 3)], g = v[3 * s + ((i + 2) % 3)], o1 = O(a, e, b), o2 = O(a, g, b);
        if (o1 === 0 && (X[e] - X[a]) * (X[b] - X[a]) + (Y[e] - Y[a]) * (Y[b] - Y[a]) > 0) { via = e; return true; }
        if (o1 > 0 && o2 < 0) { t = s; p = e; q = g; return true; }
        return false;
      });
      if (via >= 0) { constrain(a, via, flag); constrain(via, b, flag); return; }
      if (t < 0) throw Error('constraint start not found');
      const cut = [];
      for (;;) {
        const i = edgeOf(t, p, q);
        if (c[3 * t + i]) { const e = Error('outlines cross'); e.crossing = [a, b, p, q]; throw e; }
        cut.push([p, q]);
        t = nb[3 * t + i];
        const r = v[3 * t + ((edgeOf(t, q, p) + 2) % 3)];
        if (r === b) break;
        const s = O(a, b, r);
        if (s === 0) { constrain(a, r, flag); constrain(r, b, flag); return; }
        if (s > 0) q = r; else p = r;
      }
      /* flip crossing edges away */
      const fresh = [];
      let guard = 0;
      const lim = 50 * cut.length * cut.length + 1000;
      while (cut.length) {
        if (++guard > lim) throw Error('constraint could not be placed');
        const [e, g] = cut.shift(), [s, i] = findEdge(e, g), u = nb[3 * s + i];
        const A = v[3 * s + i], B = v[3 * s + ((i + 1) % 3)], pp = v[3 * s + ((i + 2) % 3)], qq = v[3 * u + ((edgeOf(u, B, A) + 2) % 3)];
        if (O(pp, A, qq) <= 0 || O(qq, B, pp) <= 0) { cut.push([e, g]); continue; }
        flip(s, i);
        const o1 = pp === a || pp === b ? 0 : O(a, b, pp), o2 = qq === a || qq === b ? 0 : O(a, b, qq);
        if (o1 * o2 < 0) cut.push([pp, qq]); else fresh.push([pp, qq]);
      }
      const h = findEdge(a, b);
      mark(h[0], h[1], flag);
      for (const [e, g] of fresh) { const f = findEdge(e, g); if (f) { stack.push(f[0], f[1]); legalize(); } }
    }
    const flags = o.toggle;
    for (let k = 0; k < segs.length; k += 2) constrain(same[segs[k]], same[segs[k + 1]], flags && !flags[k >> 1] ? 0 : 2);
    /* inside / outside by crossing outlines from the outer corner */
    const nt = v.length / 3, depth = new Int8Array(nt).fill(-1), queue = [vt[n]];
    depth[vt[n]] = 0;
    while (queue.length) {
      const t = queue.pop();
      for (let i = 0; i < 3; i++) { const u = nb[3 * t + i]; if (u >= 0 && depth[u] < 0) { depth[u] = c[3 * t + i] & 2 ? 1 - depth[t] : depth[t]; queue.push(u); } }
    }
    const tri = [];
    for (let t = 0; t < nt; t++) {
      if (v[3 * t] >= n || v[3 * t + 1] >= n || v[3 * t + 2] >= n) continue;
      if (o.all || depth[t] === 1) tri.push(v[3 * t], v[3 * t + 1], v[3 * t + 2]);
    }
    return { tri, same };
  };

  /* =====================================================================================
     Surface maths shared by projection, normals and exact integration
     ===================================================================================== */
  /* outward normal of the true surface (faces with a formula), or null */
  function surfNormal(f, p) {
    if (f.type === 'plane') return f.n;
    if (f.type === 'free' || !f.axis) return null;
    const s = f.sense || 1, o = f.axis.o, d = f.axis.d, q = sub(p, o);
    if (f.type === 'sphere') return mul(unit(q), s);
    const z = dot(q, d), rv = sub(q, mul(d, z)), e = len(rv) > 1e-300 ? unit(rv) : perp(d);
    if (f.type === 'cylinder') return mul(e, s);
    if (f.type === 'cone') return mul(unit(sub(e, mul(d, f.k))), s);
    return mul(unit(sub(q, mul(e, f.r))), s); // torus
  }
  /* closest point */
  function surfPoint(f, p) {
    if (f.type === 'plane') return sub(p, mul(f.n, dot(sub(p, f.c), f.n)));
    const o = f.axis.o, d = f.axis.d, q = sub(p, o);
    if (f.type === 'sphere') { const l = len(q); return l > 0 ? add(o, mul(q, f.r / l)) : add(o, mul(d, f.r)); }
    const z = dot(q, d), rv = sub(q, mul(d, z)), rho = len(rv), e = rho > 1e-300 ? mul(rv, 1 / rho) : perp(d);
    if (f.type === 'cylinder') return add(o, add(mul(d, z), mul(e, f.r)));
    if (f.type === 'cone') { // closest point on the straight side in the (rho, z) half plane
      const t = ((rho - f.r) * f.k + z) / (1 + f.k * f.k);
      return add(o, add(mul(d, t), mul(e, f.r + f.k * t)));
    }
    const a = rho - f.r, l = Math.hypot(a, z) || 1; // torus
    return add(o, add(mul(e, f.r + (f.r2 * a) / l), mul(d, (f.r2 * z) / l)));
  }
  /* Map a point of a flat triangle onto a sphere or torus together with two tangent vectors. Returns [P, dP1, dP2]. */
  function surfMap(f, p, a, b) {
    const o = f.axis.o, d = f.axis.d, q = sub(p, o);
    if (f.type === 'sphere') {
      const l = len(q), e = mul(q, 1 / l), g = (v) => mul(sub(v, mul(e, dot(v, e))), f.r / l);
      return [add(o, mul(e, f.r)), g(a), g(b)];
    }
    const z = dot(q, d), rv = sub(q, mul(d, z)), rho = len(rv), e = mul(rv, 1 / rho);
    const de = (v) => { const w = sub(v, mul(d, dot(v, d))); return mul(sub(w, mul(e, dot(w, e))), 1 / rho); };
    const cc = add(o, mul(e, f.r)), h = sub(p, cc), l = len(h), t = mul(h, 1 / l);
    const g = (v) => { const dc = mul(de(v), f.r), w = sub(v, dc); return add(dc, mul(sub(w, mul(t, dot(w, t))), f.r2 / l)); };
    return [add(cc, mul(t, f.r2)), g(a), g(b)];
  }
  /* 7-point rule, exact to degree 5 */
  const s15 = Math.sqrt(15), QA = (6 - s15) / 21, QB = (6 + s15) / 21, WA = (155 - s15) / 1200, WB = (155 + s15) / 1200;
  const Q7 = [[1 / 3, 1 / 3, 9 / 40], [QA, QA, WA], [1 - 2 * QA, QA, WA], [QA, 1 - 2 * QA, WA], [QB, QB, WB], [1 - 2 * QB, QB, WB], [QB, 1 - 2 * QB, WB]];
  const G5 = [[0.04691007703066802, 0.11846344252809454], [0.23076534494715845, 0.23931433524968324], [0.5, 0.28444444444444444], [0.7692346550528415, 0.23931433524968324], [0.9530899229693319, 0.11846344252809454]];

  /* fn(face, x, y, z, nx dA, ny dA, nz dA) over the TRUE surface: curved faces are followed exactly, and flat faces with round
     borders get the slivers between chord and arc added, so volumes match the formulas instead of the faceted shape. */
  function eachQuad(g, fn) {
    const { V, T, TF, faces } = g, nt = TF.length, round = new Map();
    for (const e of g.edges) {
      if (e.type !== 'circle' || !e.vi) continue;
      for (const fi of e.faces) {
        const f = faces[fi];
        if (f.type !== 'plane' || Math.abs(dot(f.n, e.axis)) < 0.9999) continue;
        for (let i = 0; i + 1 < e.vi.length; i++) { const a = e.vi[i], b = e.vi[i + 1]; round.set((a < b ? a + '_' + b : b + '_' + a) + ':' + fi, e); }
      }
    }
    for (let t = 0; t < nt; t++) {
      const f = faces[TF[t]], ia = T[3 * t], ib = T[3 * t + 1], ic = T[3 * t + 2];
      const a = [V[3 * ia], V[3 * ia + 1], V[3 * ia + 2]], b = [V[3 * ib] - a[0], V[3 * ib + 1] - a[1], V[3 * ib + 2] - a[2]], c = [V[3 * ic] - a[0], V[3 * ic + 1] - a[1], V[3 * ic + 2] - a[2]];
      if (f.type === 'plane' || f.type === 'free') {
        const n = cross(b, c);
        for (const [r, s, w] of Q7) fn(f, a[0] + r * b[0] + s * c[0], a[1] + r * b[1] + s * c[1], a[2] + r * b[2] + s * c[2], n[0] * w * 0.5, n[1] * w * 0.5, n[2] * w * 0.5);
        if (round.size && f.type === 'plane') {
          const id = [ia, ib, ic];
          for (let i = 0; i < 3; i++) {
            const p = id[i], q = id[(i + 1) % 3], e = round.get((p < q ? p + '_' + q : q + '_' + p) + ':' + f.id);
            if (!e) continue;
            const P = [V[3 * p], V[3 * p + 1], V[3 * p + 2]], Q = [V[3 * q], V[3 * q + 1], V[3 * q + 2]], O = e.c;
            const D = sub(Q, P), side = cross(f.n, D); // points into the triangle
            const inward = dot(side, sub(O, P)) > 0 ? 1 : -1; // centre on the material side: the arc bulges out and adds area
            const u1 = unit(sub(P, O)), ang = Math.atan2(len(cross(u1, unit(sub(Q, O)))), dot(u1, unit(sub(Q, O)))), ax = unit(cross(u1, sub(Q, O))), u2 = cross(ax, u1);
            for (const [r, wr] of G5) {
              const th = r * ang, C = Math.cos(th), S = Math.sin(th), A = add(O, add(mul(u1, e.r * C), mul(u2, e.r * S))), H = add(P, mul(D, r)), dA = mul(add(mul(u1, -S), mul(u2, C)), e.r * ang);
              const L = sub(A, H);
              for (const [s, ws] of G5) {
                const x = add(H, mul(L, s)), dr = add(mul(D, 1 - s), mul(dA, s)), cr = Math.abs(dot(cross(dr, L), f.n)) * wr * ws * inward;
                fn(f, x[0], x[1], x[2], f.n[0] * cr, f.n[1] * cr, f.n[2] * cr);
              }
            }
          }
        }
      } else if (f.type === 'sphere' || f.type === 'torus') {
        for (const [r, s, w] of Q7) {
          const m = surfMap(f, [a[0] + r * b[0] + s * c[0], a[1] + r * b[1] + s * c[1], a[2] + r * b[2] + s * c[2]], b, c), n = cross(m[1], m[2]), k = w * 0.5;
          fn(f, m[0][0], m[0][1], m[0][2], n[0] * k, n[1] * k, n[2] * k);
        }
      } else unrolled(f, [a, add(a, b), add(a, c)], fn);
    }
  }
  /* Cylinders and cones: straight lines in (angle, height), so end circles and rulings are followed exactly. */
  function unrolled(f, P, fn) {
    const o = f.axis.o, d = f.axis.d, u = perp(d), v = cross(d, u), k = f.k || 0, H = [0, 0, 0], A = [0, 0, 0];
    let tip = -1, ref = null, big = 0;
    for (let i = 0; i < 3; i++) { H[i] = dot(sub(P[i], o), d); big = Math.max(big, Math.abs(f.r + k * H[i])); }
    for (let i = 0; i < 3; i++) {
      const q = sub(P[i], o), x = dot(q, u), y = dot(q, v);
      if (k && Math.abs(f.r + k * H[i]) < 1e-6 * big) { tip = i; continue; }
      A[i] = Math.atan2(y, x);
      if (ref === null) ref = A[i]; else { while (A[i] - ref > Math.PI) A[i] -= TAU; while (A[i] - ref < -Math.PI) A[i] += TAU; }
    }
    const put = (z, th, z1, t1, z2, t2, w) => { // (z1,t1) and (z2,t2) are the two parameter tangents
      const C = Math.cos(th), S = Math.sin(th), R = f.r + k * z, e = [u[0] * C + v[0] * S, u[1] * C + v[1] * S, u[2] * C + v[2] * S], g = [v[0] * C - u[0] * S, v[1] * C - u[1] * S, v[2] * C - u[2] * S];
      const a = add(mul(add(d, mul(e, k)), z1), mul(g, R * t1)), b = add(mul(add(d, mul(e, k)), z2), mul(g, R * t2)), n = cross(a, b);
      fn(f, o[0] + d[0] * z + e[0] * R, o[1] + d[1] * z + e[1] * R, o[2] + d[2] * z + e[2] * R, n[0] * w, n[1] * w, n[2] * w);
    };
    if (tip < 0) { for (const [r, s, w] of Q7) put(H[0] + r * (H[1] - H[0]) + s * (H[2] - H[0]), A[0] + r * (A[1] - A[0]) + s * (A[2] - A[0]), H[1] - H[0], A[1] - A[0], H[2] - H[0], A[2] - A[0], w * 0.5); return; }
    const i = (tip + 1) % 3, j = (tip + 2) % 3; // triangle at the tip of a cone: treat it as a quad with one side shrunk away
    for (const [r, wr] of G5) for (const [s, ws] of G5) { const zb = H[i] + s * (H[j] - H[i]); put(H[tip] + r * (zb - H[tip]), A[i] + s * (A[j] - A[i]), zb - H[tip], 0, r * (H[j] - H[i]), A[j] - A[i], wr * ws); }
  }

  /* fills area and centroid of every face, volume, area, centroid and box of the part */
  function measure(g) {
    const fa = g.faces.map(() => [0, 0, 0, 0]);
    let vol = 0, mx = 0, my = 0, mz = 0;
    const o = g.V.length ? [g.V[0], g.V[1], g.V[2]] : [0, 0, 0]; // measuring from a corner of the part keeps round-off small
    eachQuad(g, (f, x, y, z, nx, ny, nz) => {
      const s = fa[f.id], dA = f.type === 'plane' ? nx * f.n[0] + ny * f.n[1] + nz * f.n[2] : Math.sqrt(nx * nx + ny * ny + nz * nz);
      s[0] += dA; s[1] += x * dA; s[2] += y * dA; s[3] += z * dA;
      const X = x - o[0], Y = y - o[1], Z = z - o[2];
      vol += (X * nx + Y * ny + Z * nz) / 3; mx += 0.5 * X * X * nx; my += 0.5 * Y * Y * ny; mz += 0.5 * Z * Z * nz;
    });
    let area = 0, cx = 0, cy = 0, cz = 0;
    g.faces.forEach((f, i) => { const s = fa[i], a = s[0] || 1e-300; f.area = s[0]; f.c = [s[1] / a, s[2] / a, s[3] / a]; area += s[0]; cx += s[1]; cy += s[2]; cz += s[3]; });
    g.area = area;
    if (g.kind === 'solid') { g.vol = vol; g.c = vol ? [o[0] + mx / vol, o[1] + my / vol, o[2] + mz / vol] : [cx / area, cy / area, cz / area]; }
    else if (g.kind === 'surface') { g.vol = 0; g.c = [cx / area, cy / area, cz / area]; }
    else {
      let L = 0, m = [0, 0, 0];
      for (const e of g.edges) { L += e.len; const P = e.P; for (let i = 0; i + 5 < P.length; i += 3) { const l = Math.hypot(P[i + 3] - P[i], P[i + 4] - P[i + 1], P[i + 5] - P[i + 2]); for (let k = 0; k < 3; k++) m[k] += (l * (P[i + k] + P[i + 3 + k])) / 2; } }
      g.vol = 0; g.area = 0; g.len = L; g.c = L ? mul(m, 1 / L) : [0, 0, 0];
    }
    g.bbox = bboxOf(g.V);
  }
  function bboxOf(V) {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < V.length; i += 3) for (let k = 0; k < 3; k++) { const x = V[i + k]; if (x < b[k]) b[k] = x; if (x > b[k + 3]) b[k + 3] = x; }
    return V.length ? b : [0, 0, 0, 0, 0, 0];
  }

  /* =====================================================================================
     Builder: exact outlines first (corners, straight and round edges), then faces filled from those same edge points,
     which is what makes neighbouring faces share vertices and the skin closed.
     ===================================================================================== */
  class Builder {
    constructor(kind) { this.kind = kind; this.V = []; this.T = []; this.TF = []; this.faces = []; this.edges = []; this.verts = []; }
    pt(p) { this.V.push(p[0], p[1], p[2]); return this.V.length / 3 - 1; }
    at(i) { return [this.V[3 * i], this.V[3 * i + 1], this.V[3 * i + 2]]; }
    corner(p) { const vi = this.pt(p), v = { id: this.verts.length, p: p.slice(), vi }; this.verts.push(v); return v; }
    line(a, b) { const e = { id: this.edges.length, type: 'line', vi: [a.vi, b.vi], closed: false, faces: [], c: null, axis: null, r: null, vs: [a.id, b.id] }; this.edges.push(e); return e; }
    /* arc about axis d through o, starting in direction u; closed when no corners are given */
    arc(o, d, u, r, sweep, a, b) {
      const v = cross(d, u), n = Math.max(2, Math.ceil(Math.abs(sweep) / (TAU / NSEG) - 1e-9)), vi = [];
      const P = (k) => { const t = (sweep * k) / n, C = Math.cos(t), S = Math.sin(t); return add(o, add(mul(u, r * C), mul(v, r * S))); };
      if (a) { vi.push(a.vi); for (let k = 1; k < n; k++) vi.push(this.pt(P(k))); vi.push(b.vi); }
      else { for (let k = 0; k < n; k++) vi.push(this.pt(P(k))); vi.push(vi[0]); }
      const e = { id: this.edges.length, type: 'circle', vi, closed: !a, faces: [], c: o.slice(), axis: d.slice(), r, vs: a ? [a.id, b.id] : [], sweep: Math.abs(sweep) };
      this.edges.push(e);
      return e;
    }
    face(id, type, o) { const f = Object.assign({ id, type, area: 0, c: [0, 0, 0], n: null, axis: null, r: null, sense: 1, edges: [], loops: [] }, o); this.faces.push(f); return f; }
    use(f, e) { if (!e.faces.includes(f.id)) e.faces.push(f.id); }
    tri(f, a, b, c) {
      if (a === b || b === c || c === a) return;
      const A = this.at(a), B = this.at(b), C = this.at(c), n = cross(sub(B, A), sub(C, A)), w = surfNormal(f, mul(add(A, add(B, C)), 1 / 3));
      if (w && dot(n, w) < 0) this.T.push(a, c, b); else this.T.push(a, b, c);
      this.TF.push(f.id);
    }
    /* strips between edges or rows of points of equal count */
    ruled(f, rowA, rowB) { for (let i = 0; i + 1 < rowA.length; i++) { this.tri(f, rowA[i], rowA[i + 1], rowB[i + 1]); this.tri(f, rowA[i], rowB[i + 1], rowB[i]); } }
    fan(f, row, tip) { for (let i = 0; i + 1 < row.length; i++) this.tri(f, row[i], row[i + 1], tip); }
    /* half sphere over a ring of points; every ring towards the pole loses 4 points, so triangles stay even */
    dome(f, ring, o, pole, u, r) {
      const n = ring.length - 1, m = n / 4, v = cross(pole, u), s = dot(cross(u, sub(this.at(ring[1]), o)), pole) > 0 ? 1 : -1;
      let out = ring;
      for (let k = m - 1; k >= 0; k--) {
        const row = [];
        if (k === 0) row.push(this.pt(add(o, mul(pole, r))));
        else {
          const el = (1 - k / m) * (Math.PI / 2), C = Math.cos(el) * r, S = Math.sin(el) * r;
          for (let j = 0; j < 4 * k; j++) { const t = (s * TAU * j) / (4 * k); row.push(this.pt(add(add(o, mul(pole, S)), add(mul(u, C * Math.cos(t)), mul(v, C * Math.sin(t)))))); }
          row.push(row[0]);
        }
        for (let q = 0; q < 4; q++) for (let j = 0; j <= k; j++) {
          const a = q * (k + 1) + j, b = k === 0 ? 0 : q * k + j;
          this.tri(f, out[a], out[a + 1], row[b]);
          if (j < k) this.tri(f, row[b], out[a + 1], row[b + 1]);
        }
        out = row;
      }
    }
    /* fill the flat faces from their outlines */
    fillPlanes() {
      for (const f of this.faces) {
        if (f.type !== 'plane') continue;
        const u = perp(f.n), v = cross(f.n, u), ids = [], pos = new Map(), P = [], segs = [];
        const loc = (i) => { let k = pos.get(i); if (k === undefined) { k = ids.length; pos.set(i, k); ids.push(i); const p = this.at(i); P.push(dot(p, u), dot(p, v)); } return k; };
        for (const loop of f.loops) for (const e of loop) { this.use(f, e); for (let i = 0; i + 1 < e.vi.length; i++) segs.push(loc(e.vi[i]), loc(e.vi[i + 1])); }
        const { tri } = G.cdt(P, segs);
        for (let i = 0; i < tri.length; i += 3) this.tri(f, ids[tri[i]], ids[tri[i + 1]], ids[tri[i + 2]]);
      }
    }
    /* o = origin of the profile plane, u v w = its axes and the extrusion direction (u x v = w).
       loops: { pts:[[a,b]..], arcs:{i:{c,sweep}} } polygons, the first counter-clockwise, or { circle:[a,b,r] }.
       ids: { start, end, side:(loop, i) => id } */
    prism(o, u, v, w, h, loops, ids) {
      const P = (q, z) => add(add(o, mul(w, z)), add(mul(u, q[0]), mul(v, q[1])));
      const start = this.face(ids.start, 'plane', { n: mul(w, -1) }), end = this.face(ids.end, 'plane', { n: w.slice() }), sides = [];
      loops.forEach((L, li) => {
        if (L.circle) {
          const [a, b, r] = L.circle, e0 = this.arc(P([a, b], 0), w, u, r, TAU), e1 = this.arc(P([a, b], h), w, u, r, TAU);
          const f = this.face(ids.side(li, 0), 'cylinder', { axis: { o: P([a, b], 0), d: w.slice() }, r, sense: li ? -1 : 1 });
          this.use(f, e0); this.use(f, e1); this.ruled(f, e0.vi, e1.vi);
          start.loops.push([e0]); end.loops.push([e1]); sides.push([f]);
          return;
        }
        const n = L.pts.length, bot = L.pts.map((q) => this.corner(P(q, 0))), top = L.pts.map((q) => this.corner(P(q, h)));
        const ring = (cs, z) => L.pts.map((q, i) => {
          const A = L.arcs && L.arcs[i], a = cs[i], b = cs[(i + 1) % n];
          if (!A) return this.line(a, b);
          const c = P(A.c, z), d = sub(a.p, c), r = len(d);
          return this.arc(c, A.sweep > 0 ? w : mul(w, -1), mul(d, 1 / r), r, Math.abs(A.sweep), a, b);
        });
        const e0 = ring(bot, 0), e1 = ring(top, h), up = bot.map((a, i) => this.line(a, top[i])), fs = [];
        start.loops.push(e0); end.loops.push(e1);
        for (let i = 0; i < n; i++) {
          const A = L.arcs && L.arcs[i], j = (i + 1) % n, id = ids.side(li, i);
          if (A) {
            const f = this.face(id, 'cylinder', { axis: { o: P(A.c, 0), d: w.slice() }, r: e0[i].r, sense: A.sweep > 0 ? 1 : -1 });
            for (const e of [e0[i], e1[i], up[i], up[j]]) this.use(f, e);
            this.ruled(f, e0[i].vi, e1[i].vi); fs.push(f);
          } else {
            const a = L.pts[i], b = L.pts[j], du = b[0] - a[0], dv = b[1] - a[1];
            const f = this.face(id, 'plane', { n: unit(add(mul(u, dv), mul(v, -du))) });
            f.loops.push([e0[i], up[j], e1[i], up[i]]); fs.push(f);
          }
        }
        sides.push(fs);
      });
      return { start, end, sides };
    }
    /* round hole between two flat faces that already exist */
    drill(id, fa, fb, o, d, r, depth) {
      const u = perp(d), e0 = this.arc(o, d, u, r, TAU), e1 = this.arc(add(o, mul(d, depth)), d, u, r, TAU);
      const f = this.face(id, 'cylinder', { axis: { o: o.slice(), d: d.slice() }, r, sense: -1 });
      this.use(f, e0); this.use(f, e1); this.ruled(f, e0.vi, e1.vi); fa.loops.push([e0]); fb.loops.push([e1]);
      return f;
    }
    /* outline points (radius, z), counter-clockwise with radius to the right, turned about Z */
    revolve(pts, sweep, ids) {
      const n = pts.length, full = sweep > TAU - 1e-9, Z = [0, 0, 1], X = [1, 0, 0], C = Math.cos(sweep), S = Math.sin(sweep);
      const start = [], end = [], ring = [], lineS = [], lineE = [];
      for (let i = 0; i < n; i++) {
        const [r, z] = pts[i];
        if (r === 0) { // on the axis: a corner for a tip or a cut, nothing for the middle of a flat end
          const tip = [pts[(i + 1) % n], pts[(i + n - 1) % n]].some((q) => q[0] > 0 && q[1] !== z), c = !full || tip ? this.corner([0, 0, z]) : null;
          start.push(c); end.push(c); ring.push(null); continue;
        }
        if (full) { start.push(null); end.push(null); ring.push(this.arc([0, 0, z], Z, X, r, TAU)); continue; }
        const a = this.corner([r, 0, z]), b = this.corner([r * C, r * S, z]);
        start.push(a); end.push(b); ring.push(this.arc([0, 0, z], Z, X, r, sweep, a, b));
      }
      if (!full) for (let i = 0; i < n; i++) { const j = (i + 1) % n; lineS.push(this.line(start[i], start[j])); lineE.push(pts[i][0] === 0 && pts[j][0] === 0 ? lineS[i] : this.line(end[i], end[j])); }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, [r0, z0] = pts[i], [r1, z1] = pts[j], id = ids(i);
        if (r0 === 0 && r1 === 0) continue;
        const bits = [ring[i], ring[j]].filter(Boolean), cuts = full ? [] : [lineS[i], lineE[i]];
        if (z0 === z1) {
          const f = this.face(id, 'plane', { n: [0, 0, r1 > r0 ? -1 : 1] });
          if (full) for (const e of bits) f.loops.push([e]); else f.loops.push([...bits, ...cuts]);
          continue;
        }
        const f = r0 === r1 ? this.face(id, 'cylinder', { axis: { o: [0, 0, Math.min(z0, z1)], d: Z.slice() }, r: r0, sense: z1 > z0 ? 1 : -1 })
          : this.face(id, 'cone', { axis: { o: [0, 0, z0], d: Z.slice() }, r: r0, k: (r1 - r0) / (z1 - z0), sense: z1 > z0 ? 1 : -1 });
        for (const e of [...bits, ...cuts]) this.use(f, e);
        if (ring[i] && ring[j]) this.ruled(f, ring[i].vi, ring[j].vi); else if (ring[i]) this.fan(f, ring[i].vi, start[j].vi); else this.fan(f, ring[j].vi, start[i].vi);
      }
      if (!full) { this.face(ids(n), 'plane', { n: [0, -1, 0] }).loops.push(lineS); this.face(ids(n + 1), 'plane', { n: [-S, C, 0] }).loops.push(lineE); }
    }
    done(prim) {
      this.fillPlanes();
      this.faces.sort((a, b) => a.id - b.id);
      const g = { id: null, kind: this.kind, V: Float64Array.from(this.V), T: Uint32Array.from(this.T), TF: Int32Array.from(this.TF), faces: this.faces, edges: this.edges, verts: this.verts, prim: prim || null, place: null };
      for (const f of g.faces) delete f.loops;
      finishEdges(g);
      measure(g);
      return g;
    }
  }
  /* polylines, lengths and the face -> edge lists */
  function finishEdges(g) {
    for (const f of g.faces) f.edges = [];
    for (const e of g.edges) {
      e.vi = Uint32Array.from(e.vi);
      const n = e.vi.length, P = (e.P = new Float64Array(3 * n));
      let l = 0;
      for (let i = 0; i < n; i++) { for (let k = 0; k < 3; k++) P[3 * i + k] = g.V[3 * e.vi[i] + k]; if (i) l += Math.hypot(P[3 * i] - P[3 * i - 3], P[3 * i + 1] - P[3 * i - 2], P[3 * i + 2] - P[3 * i - 1]); }
      e.len = e.type === 'circle' && e.r ? e.r * (e.closed ? TAU : e.sweep || l / e.r) : l;
      for (const f of e.faces) g.faces[f].edges.push(e.id);
    }
  }

  /* =====================================================================================
     Built-in shapes
     ===================================================================================== */
  let units = 'mm'; // for sizes quoted in messages
  const say = (v) => { const u = TR.unit('length', units); return +(v * u[1]).toPrecision(4) + ' ' + u[0]; };
  const label = (shape, k) => { const f = TR.schema.shape[shape].fields.find((q) => q.k === k); return f ? f.label : k; };
  function need(shape, p, keys) { for (const k of keys) if (!(p[k] > 0) || !isFinite(p[k])) TR.fail(label(shape, k) + ' has to be more than zero.', 'Enter a positive size.'); }
  const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1], O0 = [0, 0, 0];
  const rect = (x, y) => [[0, 0], [x, 0], [x, y], [0, y]];
  /* an outline typed in a table: clean it, check it, and report which way it runs */
  function outline(pts, what, minX) {
    pts = (pts || []).map((r) => [+r[0], +r[1]]).filter((r) => isFinite(r[0]) && isFinite(r[1]));
    if (pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) === 0) pts.pop();
    if (pts.length < 3) TR.fail('The outline needs at least three points.', 'Add rows to the outline table.');
    let size = 0, area = 0;
    for (const p of pts) size = Math.max(size, Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]));
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9 * size) TR.fail('Outline points ' + (i + 1) + ' and ' + (((i + 1) % n) + 1) + ' are in the same place.', 'Remove one of them.');
      if (minX !== undefined && a[0] < minX) TR.fail('Outline point ' + (i + 1) + ' is on the far side of the axis.', 'Keep every radius at zero or more.');
      area += a[0] * b[1] - b[0] * a[1];
    }
    const O = (a, b, c) => Math.sign(orient2d(a[0], a[1], b[0], b[1], c[0], c[1])), on = (a, b, c) => Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = pts[i], b = pts[(i + 1) % n], c = pts[j], d = pts[(j + 1) % n];
      const near = j === i + 1 || (i === 0 && j === n - 1);
      const o1 = O(a, b, c), o2 = O(a, b, d), o3 = O(c, d, a), o4 = O(c, d, b);
      let bad = false;
      if (near) { // neighbours share one point; they clash only when they fold back on each other
        const s = j === i + 1 ? b : a, p = j === i + 1 ? a : b, q = j === i + 1 ? d : c;
        bad = O(p, s, q) === 0 && (p[0] - s[0]) * (q[0] - s[0]) + (p[1] - s[1]) * (q[1] - s[1]) > 0;
      } else bad = (o1 * o2 < 0 && o3 * o4 < 0) || (o1 === 0 && on(a, b, c)) || (o2 === 0 && on(a, b, d)) || (o3 === 0 && on(c, d, a)) || (o4 === 0 && on(c, d, b));
      if (bad) TR.fail('The outline crosses itself between points ' + (i + 1) + '-' + (((i + 1) % n) + 1) + ' and ' + (j + 1) + '-' + (((j + 1) % n) + 1) + '.', 'Reorder the points so the outline goes round once.');
    }
    if (Math.abs(area) < 1e-12 * size * size) TR.fail('The outline has no area.', 'Move the points off a single line.');
    return { pts, ccw: area > 0, size };
  }
  function roundHoles(holes, pts) {
    const out = [];
    (holes || []).forEach((h, i) => {
      const [x, y, r] = h.map(Number);
      if (![x, y, r].every(isFinite) || (x === 0 && y === 0 && r === 0)) return;
      const name = 'Hole ' + (i + 1);
      if (!(r > 0)) TR.fail(name + ' needs a radius above zero.', 'Enter a radius or delete the row.');
      let inside = false, dist = Infinity;
      for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
        const [ax, ay] = pts[a], [bx, by] = pts[b];
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
        const L2 = (bx - ax) ** 2 + (by - ay) ** 2, t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / L2));
        dist = Math.min(dist, Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y));
      }
      if (!inside) TR.fail(name + ' is outside the outline.', 'Move its centre inside.');
      if (dist <= r * (1 + 1e-6)) TR.fail(name + ' breaks through the outline.', 'Make its radius less than ' + say(dist) + ' or move it inwards.');
      out.forEach((q, j) => { if (Math.hypot(q[0] - x, q[1] - y) <= (q[2] + r) * (1 + 1e-6)) TR.fail(name + ' runs into hole ' + (j + 1) + '.', 'Move them apart or make them smaller.'); });
      out.push([x, y, r]);
    });
    return out;
  }
  /* turn a clockwise outline round but remember the person's own numbering of its sides */
  function oriented(pts, ccw) { return ccw ? { pts, side: (i) => i } : { pts: pts.slice().reverse(), side: (i) => (2 * pts.length - 2 - i) % pts.length }; }
  function hexLoop(af) { const R = af / Math.sqrt(3); return Array.from({ length: 6 }, (_, i) => [R * Math.cos((i * Math.PI) / 3), R * Math.sin((i * Math.PI) / 3)]); }

  const make = {
    box(p) {
      need('box', p, ['x', 'y', 'z']);
      const B = new Builder('solid');
      B.prism(O0, X, Y, Z, p.z, [{ pts: rect(p.x, p.y) }], { start: 4, end: 5, side: (l, i) => [2, 1, 3, 0][i] });
      return B;
    },
    cyl(p) { need('cyl', p, ['r', 'h']); const B = new Builder('solid'); B.prism(O0, X, Y, Z, p.h, [{ circle: [0, 0, p.r] }], { start: 0, end: 1, side: () => 2 }); return B; },
    tube(p) { need('tube', p, ['ro', 'ri', 'h']); return ring(p.ro, p.ri, p.h); },
    disk(p) { need('disk', p, ['ro', 't']); return ring(p.ro, p.ri || 0, p.t); },
    flange(p) {
      need('flange', p, ['ro', 't']);
      const n = Math.round(p.n) || 0, ri = p.ri || 0, holes = [];
      if (n) {
        need('flange', p, ['rc', 'rb']);
        if (p.rc + p.rb >= p.ro) TR.fail('The bolt holes break through the outside edge.', 'Make the bolt circle radius less than ' + say(p.ro - p.rb) + '.');
        if (ri > 0 ? p.rc - p.rb <= ri : n > 1 && p.rc <= p.rb) TR.fail('The bolt holes run into ' + (ri > 0 ? 'the bore.' : 'each other.'), 'Make the bolt circle radius more than ' + say(ri + p.rb) + '.');
        if (n > 1 && 2 * p.rc * Math.sin(Math.PI / n) <= 2 * p.rb) TR.fail(n + ' holes of that size don’t fit on the bolt circle.', 'Use fewer or smaller holes, or a larger bolt circle.');
        for (let i = 0; i < n; i++) holes.push([p.rc * Math.cos((i * TAU) / n), p.rc * Math.sin((i * TAU) / n), p.rb]);
      }
      return ring(p.ro, ri, p.t, holes);
    },
    sphere(p) {
      need('sphere', p, ['r']);
      const ri = p.ri || 0;
      if (ri < 0) TR.fail('The hollow radius can’t be negative.', 'Use 0 for a solid ball.');
      if (ri >= p.r) TR.fail('The hollow is as big as the ball.', 'Make the hollow radius less than ' + say(p.r) + '.');
      const B = new Builder('solid');
      [[p.r, 1], ...(ri > 0 ? [[ri, -1]] : [])].forEach(([r, sense], i) => {
        const f = B.face(i, 'sphere', { axis: { o: [0, 0, 0], d: Z.slice() }, r, sense }), row = [];
        for (let k = 0; k < NSEG; k++) row.push(B.pt([r * Math.cos((TAU * k) / NSEG), r * Math.sin((TAU * k) / NSEG), 0]));
        row.push(row[0]);
        B.dome(f, row, O0, Z, X, r); B.dome(f, row, O0, [0, 0, -1], X, r);
      });
      return B;
    },
    cone(p) {
      need('cone', p, ['h']);
      const { r1, r2, h } = p;
      if (!(r1 >= 0 && r2 >= 0) || r1 + r2 === 0) TR.fail('A cone needs a radius above zero at one end at least.', 'Enter a bottom or top radius.');
      if (r1 === r2) { const B = make.cyl({ r: r1, h }); return B; }
      const B = new Builder('solid'), pts = [[0, 0]];
      if (r1 > 0) pts.push([r1, 0]);
      if (r2 > 0) pts.push([r2, h]);
      pts.push([0, h]);
      let k = 0; const map = {};
      pts.forEach((q, i) => { const w = pts[(i + 1) % pts.length]; if (q[0] || w[0]) map[i] = k++; });
      B.revolve(pts, TAU, (i) => map[i]);
      return B;
    },
    plateHole(p) {
      need('plateHole', p, ['x', 'y', 'z', 'r']);
      if (2 * p.r >= Math.min(p.x, p.y)) TR.fail('The hole is wider than the plate.', 'Make the hole radius less than ' + say(Math.min(p.x, p.y) / 2) + '.');
      const B = new Builder('solid');
      B.prism(O0, X, Y, Z, p.z, [{ pts: rect(p.x, p.y) }, { circle: [p.x / 2, p.y / 2, p.r] }], { start: 4, end: 5, side: (l, i) => (l ? 6 : [2, 1, 3, 0][i]) });
      return B;
    },
    bracket(p) {
      need('bracket', p, ['a', 'b', 'w', 't']);
      const { a, b, w, t } = p, rf = Math.max(0, p.rf || 0), nh = Math.max(0, Math.min(2, Math.round(p.nh || 0)));
      if (t >= Math.min(a, b)) TR.fail('The legs are shorter than the material is thick.', 'Make the thickness less than ' + say(Math.min(a, b)) + '.');
      if (t + rf >= Math.min(a, b)) TR.fail('The inside fillet is longer than a leg.', 'Make the fillet less than ' + say(Math.min(a, b) - t) + '.');
      if (nh) {
        need('bracket', p, ['rh']);
        const flat = Math.min(a, b) - t - rf;
        if (2 * p.rh >= flat) TR.fail('The bolt holes don’t fit on the flat part of the legs.', 'Make the hole radius less than ' + say(flat / 2) + '.');
        if (2 * p.rh * nh >= w) TR.fail('The bolt holes don’t fit across the width.', 'Make the hole radius less than ' + say(w / (2 * nh)) + ' or use fewer holes.');
      }
      const B = new Builder('solid'), pts = rf > 0 ? [[0, 0], [a, 0], [a, t], [t + rf, t], [t, t + rf], [t, b], [0, b]] : [[0, 0], [a, 0], [a, t], [t, t], [t, b], [0, b]];
      const id = rf > 0 ? [4, 1, 6, 8, 7, 5, 0] : [4, 1, 6, 7, 5, 0];
      const s = B.prism([0, w, 0], X, Z, [0, -1, 0], w, [{ pts, arcs: rf > 0 ? { 3: { c: [t + rf, t + rf], sweep: -Math.PI / 2 } } : null }], { start: 3, end: 2, side: (l, i) => id[i] }).sides[0];
      const F = (k) => s[id.indexOf(k)];
      let next = rf > 0 ? 9 : 8;
      for (let i = 0; i < nh; i++) {
        const y = (w * (i + 0.5)) / nh;
        B.drill(next++, F(4), F(6), [(t + rf + a) / 2, y, 0], Z, p.rh, t);
        B.drill(next++, F(0), F(7), [0, y, (t + rf + b) / 2], X, p.rh, t);
      }
      return B;
    },
    ibeam(p) {
      need('ibeam', p, ['l', 'w', 'h', 'tw', 'tf']);
      const { l, w, h, tw, tf } = p, a = (w - tw) / 2, b = (w + tw) / 2;
      if (2 * tf >= h) TR.fail('The two flanges are thicker than the beam is high.', 'Make the flange less than ' + say(h / 2) + '.');
      if (tw >= w) TR.fail('The web is as thick as the flange is wide.', 'Make the web less than ' + say(w) + '.');
      return section(l, [[0, 0], [w, 0], [w, tf], [b, tf], [b, h - tf], [w, h - tf], [w, h], [0, h], [0, h - tf], [a, h - tf], [a, tf], [0, tf]], [2, 4, 5, 6, 7, 8, 3, 9, 10, 11, 12, 13]);
    },
    channel(p) {
      need('channel', p, ['l', 'w', 'h', 't']);
      const { l, w, h, t } = p;
      if (2 * t >= h) TR.fail('The two flanges are thicker than the channel is high.', 'Make the thickness less than ' + say(h / 2) + '.');
      if (t >= w) TR.fail('The web is as thick as the flange is wide.', 'Make the thickness less than ' + say(w) + '.');
      return section(l, [[0, 0], [w, 0], [w, t], [t, t], [t, h - t], [w, h - t], [w, h], [0, h]], [2, 4, 5, 6, 7, 8, 3, 9]);
    },
    fin(p) {
      need('fin', p, ['x', 'y', 'b', 'h', 't']);
      const n = Math.max(1, Math.round(p.n || 1)), top = p.b + p.h;
      if (n * p.t >= p.y) TR.fail(n + ' fins of that thickness don’t fit in the width.', 'Make the fins thinner than ' + say(p.y / n) + ' or use fewer.');
      const pitch = n > 1 ? (p.y - p.t) / (n - 1) : 0, y0 = n > 1 ? 0 : (p.y - p.t) / 2;
      const pts = [[0, 0], [p.y, 0]], id = [2, 4];
      /* walk back from the far side. The outer fins stand flush with the base, so their outside is the base side itself. */
      let next = 5;
      if (n === 1) { pts.push([p.y, p.b], [y0 + p.t, p.b], [y0 + p.t, top], [y0, top], [y0, p.b], [0, p.b]); id.push(6, 7, 5, 8, 9, 3); }
      else {
        const ids = []; for (let i = 0; i < n; i++) ids.push({ top: next++, side1: 0, gap: 0, side0: 0 });
        for (let i = 0; i < n - 1; i++) { ids[i].side1 = next++; ids[i].gap = next++; ids[i + 1].side0 = next++; }
        for (let i = n - 1; i >= 0; i--) {
          const a = i * pitch, b = i === n - 1 ? p.y : a + p.t;
          pts.push([b, top], [a, top]); id.push(ids[i].top);
          if (i > 0) { pts.push([a, p.b], [(i - 1) * pitch + p.t, p.b]); id.push(ids[i].side0, ids[i - 1].gap, ids[i - 1].side1); } else id.push(3);
        }
      }
      return section(p.x, pts, id);
    },
    vessel(p) {
      need('vessel', p, ['r', 't', 'h']);
      const B = new Builder('solid'), D = [0, 0, -1];
      const wall = (r, sense, side, low, high) => {
        const e0 = B.arc(O0, Z, X, r, TAU), e1 = B.arc([0, 0, p.h], Z, X, r, TAU);
        const f = B.face(side, 'cylinder', { axis: { o: [0, 0, 0], d: Z.slice() }, r, sense });
        B.ruled(f, e0.vi, e1.vi);
        const a = B.face(low, 'sphere', { axis: { o: [0, 0, 0], d: Z.slice() }, r, sense }), b = B.face(high, 'sphere', { axis: { o: [0, 0, p.h], d: Z.slice() }, r, sense });
        B.dome(a, e0.vi, O0, D, X, r); B.dome(b, e1.vi, [0, 0, p.h], Z, X, r);
        B.use(f, e0); B.use(a, e0); B.use(f, e1); B.use(b, e1);
      };
      wall(p.r, -1, 0, 2, 3); wall(p.r + p.t, 1, 1, 4, 5);
      return B;
    },
    bolt(p, body) {
      need('bolt', p, ['d', 'l', 'af', 'hh']);
      const r = p.d / 2, R = p.af / 2, nh = 0.8 * p.d, z0 = 0.2 * p.d;
      if (R <= r) TR.fail('The head is narrower than the shank.', 'Make the width across flats more than ' + say(p.d) + '.');
      if (p.nut && p.l <= nh + z0) TR.fail('The shank is too short to carry the nut.', 'Make the shank longer than ' + say(nh + z0) + ' or leave the nut out.');
      const B = new Builder('solid'), hex = hexLoop(p.af);
      if (p.nut && body === 1) { B.prism([0, 0, z0], X, Y, Z, nh, [{ pts: hex }, { circle: [0, 0, r] }], { start: 0, end: 1, side: (l, i) => (l ? 2 : 3 + i) }); return B; }
      const fused = p.nut && body == null, zn = z0 + nh;
      const head = B.prism([0, 0, p.l], X, Y, Z, p.hh, [{ pts: hex }], { start: 2, end: 3, side: (l, i) => 4 + i });
      const tipE = B.arc(O0, Z, X, r, TAU), topE = B.arc([0, 0, p.l], Z, X, r, TAU), axis = () => ({ o: [0, 0, 0], d: Z.slice() });
      B.face(0, 'plane', { n: [0, 0, -1] }).loops.push([tipE]);
      head.start.loops.push([topE]);
      const shank = B.face(1, 'cylinder', { axis: axis(), r });
      if (!fused) { B.use(shank, tipE); B.use(shank, topE); B.ruled(shank, tipE.vi, topE.vi); return B; }
      const nut = B.prism([0, 0, z0], X, Y, Z, nh, [{ pts: hex }], { start: 11, end: 12, side: (l, i) => 13 + i });
      const e0 = B.arc([0, 0, z0], Z, X, r, TAU), e1 = B.arc([0, 0, zn], Z, X, r, TAU), tail = B.face(10, 'cylinder', { axis: axis(), r });
      nut.start.loops.push([e0]); nut.end.loops.push([e1]);
      B.use(tail, tipE); B.use(tail, e0); B.ruled(tail, tipE.vi, e0.vi);
      B.use(shank, e1); B.use(shank, topE); B.ruled(shank, e1.vi, topE.vi);
      return B;
    },
    extrude(p) {
      need('extrude', p, ['h']);
      const L = outline(p.pts), H = roundHoles(p.holes, L.pts), o = oriented(L.pts, L.ccw), B = new Builder('solid'), n = o.pts.length;
      B.prism(O0, X, Y, Z, p.h, [{ pts: o.pts }, ...H.map((c) => ({ circle: c }))], { start: 0, end: 1, side: (l, i) => (l ? 1 + n + l : 2 + o.side(i)) });
      return B;
    },
    revolve(p) {
      const L = outline(p.pts, '', 0), o = oriented(L.pts, L.ccw), B = new Builder('solid'), n = o.pts.length, deg = p.deg == null ? TAU : p.deg;
      if (!(deg > 0)) TR.fail('The sweep has to be more than zero.', 'Use 360° for a full turn.');
      if (deg > TAU + 1e-6) TR.fail('The sweep can’t be more than a full turn.', 'Use 360° or less.');
      const pts = o.pts.map((q) => [q[0] < 1e-9 * L.size ? 0 : q[0], q[1]]), off = [];
      /* number faces in the person's own order, leaving out segments on the axis */
      for (let i = 0; i < n; i++) if (pts[i][0] || pts[(i + 1) % n][0]) off.push(o.side(i));
      off.sort((a, b) => a - b);
      let touch = 0;
      for (let i = 0; i < n; i++) if (pts[i][0] === 0 && pts[(i + 1) % n][0] && pts[(i + n - 1) % n][0]) touch++;
      if (touch && off.length === n) TR.fail('The outline touches the axis at a single point.', 'Give it an edge along the axis or keep it clear of the axis.');
      B.revolve(pts, Math.min(deg, TAU), (i) => (i >= n ? off.length + i - n : off.indexOf(o.side(i))));
      return B;
    },
    sheet(p) {
      need('sheet', p, ['x', 'y']);
      const r = p.r || 0;
      if (r < 0) TR.fail('The hole radius can’t be negative.', 'Use 0 for no hole.');
      if (2 * r >= Math.min(p.x, p.y)) TR.fail('The hole is wider than the sheet.', 'Make the hole radius less than ' + say(Math.min(p.x, p.y) / 2) + '.');
      return flat(rect(p.x, p.y), r > 0 ? [[p.x / 2, p.y / 2, r]] : [], (i) => i);
    },
    sheetProfile(p) { const L = outline(p.pts), H = roundHoles(p.holes, L.pts); return flat(L.pts, H); },
    shellCyl(p) {
      need('shellCyl', p, ['r', 'h']);
      const deg = p.deg == null ? TAU : p.deg;
      if (!(deg > 0) || deg > TAU + 1e-6) TR.fail('The sweep has to be between 0 and 360°.', 'Use 360° for a full tube.');
      const B = new Builder('surface'), f = B.face(0, 'cylinder', { axis: { o: [0, 0, 0], d: Z.slice() }, r: p.r }), T = [0, 0, p.h];
      if (deg > TAU - 1e-9) { const a = B.arc(O0, Z, X, p.r, TAU), b = B.arc(T, Z, X, p.r, TAU); B.use(f, a); B.use(f, b); B.ruled(f, a.vi, b.vi); return B; }
      const C = p.r * Math.cos(deg), S = p.r * Math.sin(deg), q = [[p.r, 0, 0], [C, S, 0], [p.r, 0, p.h], [C, S, p.h]].map((c) => B.corner(c));
      const a = B.arc(O0, Z, X, p.r, deg, q[0], q[1]), b = B.arc(T, Z, X, p.r, deg, q[2], q[3]);
      for (const e of [a, b, B.line(q[0], q[2]), B.line(q[1], q[3])]) B.use(f, e);
      B.ruled(f, a.vi, b.vi);
      return B;
    },
    beamLine(p) {
      if (!(len(sub(p.b, p.a)) > 0)) TR.fail('The beam starts and ends at the same point.', 'Move one of the ends.');
      const B = new Builder('line'); B.line(B.corner(p.a), B.corner(p.b)); return B;
    },
    frame(p) {
      const B = new Builder('line'), nodes = (p.nodes || []).filter((q) => q && q.length >= 3 && q.every((v) => isFinite(v))), seen = new Set();
      if (nodes.length < 2) TR.fail('A frame needs at least two points.', 'Add rows to the points table.');
      const vs = nodes.map((q) => B.corner(q.slice(0, 3).map(Number)));
      (p.members || []).forEach((m, i) => {
        const a = vs[m[0] - 1], b = vs[m[1] - 1], name = 'Member ' + (i + 1);
        if (!a || !b) TR.fail(name + ' uses a point that isn’t in the table.', 'Use point numbers from 1 to ' + nodes.length + '.');
        if (a === b || !(len(sub(a.p, b.p)) > 0)) TR.fail(name + ' starts and ends at the same place.', 'Pick two different points.');
        const key = Math.min(a.id, b.id) + '_' + Math.max(a.id, b.id);
        if (seen.has(key)) TR.fail(name + ' repeats an earlier member.', 'Delete the extra row.');
        seen.add(key); B.line(a, b);
      });
      if (!B.edges.length) TR.fail('A frame needs at least one member.', 'Add rows to the members table.');
      return B;
    }
  };
  function ring(ro, ri, h, holes) {
    if (ri < 0) TR.fail('The inner radius can’t be negative.', 'Use 0 for no bore.');
    if (ri >= ro) TR.fail('The inner radius is as big as the outer radius.', 'Make it less than ' + say(ro) + '.');
    const B = new Builder('solid'), loops = [{ circle: [0, 0, ro] }];
    if (ri > 0) loops.push({ circle: [0, 0, ri] });
    for (const c of holes || []) loops.push({ circle: c });
    B.prism(O0, X, Y, Z, h, loops, { start: 0, end: 1, side: (l) => 2 + l });
    return B;
  }
  /* profile in the YZ plane pulled along X */
  function section(l, pts, id) { const B = new Builder('solid'); B.prism(O0, Y, Z, X, l, [{ pts }], { start: 0, end: 1, side: (q, i) => id[i] }); return B; }
  function flat(pts, holes) {
    const B = new Builder('surface'), f = B.face(0, 'plane', { n: Z.slice() }), cs = pts.map((q) => B.corner([q[0], q[1], 0]));
    f.loops.push(cs.map((c, i) => B.line(c, cs[(i + 1) % cs.length])));
    for (const [x, y, r] of holes) f.loops.push([B.arc([x, y, 0], Z, X, r, TAU)]);
    return B;
  }

  /* =====================================================================================
     From document to placed parts
     ===================================================================================== */
  const shapeCache = new Map();
  function fromShape(src) {
    const def = TR.schema.shape[src.shape];
    if (!def || !make[src.shape]) TR.fail('This project uses a shape this version doesn’t know: ' + src.shape + '.', 'Open it in a newer version.');
    const p = Object.assign(TR.schema.defaults(def), src.p), key = JSON.stringify([src.shape, p, src.body == null ? null : src.body]);
    let g = shapeCache.get(key);
    if (!g) {
      g = make[src.shape](p, src.body).done({ shape: src.shape, p });
      if (src.shape === 'bolt' && src.body === 1) g.prim = null;
      if (shapeCache.size > 200) shapeCache.clear();
      shapeCache.set(key, g);
    }
    return g;
  }
  /* several bodies as one part: ids run on from body to body */
  function merge(list) {
    if (list.length === 1) return list[0];
    const nv = list.reduce((s, g) => s + g.V.length, 0), nt = list.reduce((s, g) => s + g.TF.length, 0);
    const out = { id: null, kind: list[0].kind, V: new Float64Array(nv), T: new Uint32Array(3 * nt), TF: new Int32Array(nt), faces: [], edges: [], verts: [], prim: null, place: null };
    let v = 0, t = 0;
    for (const g of list) {
      const f0 = out.faces.length, e0 = out.edges.length, c0 = out.verts.length, n0 = v / 3;
      out.V.set(g.V, v);
      for (let i = 0; i < g.T.length; i++) out.T[3 * t + i] = g.T[i] + n0;
      for (let i = 0; i < g.TF.length; i++) out.TF[t + i] = g.TF[i] + f0;
      for (const f of g.faces) out.faces.push(Object.assign({}, f, { id: f.id + f0, edges: f.edges.map((e) => e + e0) }));
      for (const e of g.edges) out.edges.push(Object.assign({}, e, { id: e.id + e0, faces: e.faces.map((f) => f + f0), vs: e.vs.map((c) => c + c0), vi: e.vi && e.vi.map((i) => i + n0) }));
      for (const c of g.verts) out.verts.push(Object.assign({}, c, { id: c.id + c0, vi: c.vi == null ? null : c.vi + n0 }));
      v += g.V.length; t += g.TF.length;
    }
    measure(out);
    if (list.some((g) => g.closed === false)) out.closed = false;
    return out;
  }
  function bodyList(src, assets) {
    const a = assets && assets[src.asset];
    if (!a) TR.fail('The imported file for this part is missing.', 'Import it again.');
    return a.bodies.map((b) => b.geom || b);
  }
  G.part = function (src, assets, u) {
    units = u || 'mm';
    if (src.type === 'shape') return fromShape(src);
    const all = bodyList(src, assets);
    if (src.body == null) { const a = assets[src.asset]; if (!a.whole) Object.defineProperty(a, 'whole', { value: merge(all), enumerable: false, configurable: true }); return a.whole; }
    const g = all[src.body];
    if (!g) TR.fail('This part points at body ' + (src.body + 1) + ', but the file has ' + all.length + '.', 'Import the file again.');
    return g;
  };
  G.bodies = function (src, assets) {
    const row = (g, body, name, color) => ({ body, name, kind: g.kind, color: color || null, vol: g.vol, area: g.area, bbox: g.bbox });
    if (src.type === 'shape') {
      const p = Object.assign(TR.schema.defaults(TR.schema.shape[src.shape]), src.p), name = TR.schema.shape[src.shape].label;
      if (src.shape === 'bolt' && p.nut) return [row(fromShape(Object.assign({}, src, { body: 0 })), 0, 'Hex bolt'), row(fromShape(Object.assign({}, src, { body: 1 })), 1, 'Nut')];
      return [row(fromShape(src), 0, name)];
    }
    const a = assets[src.asset];
    return bodyList(src, assets).map((g, i) => row(g, i, a.bodies[i].name || a.name || 'Body ' + (i + 1), a.bodies[i].color));
  };
  /* rigid move; leaves the input alone */
  G.transform = function (g, place) {
    const t = (place && place.t) || O0, r = (place && place.r) || O0, still = !r[0] && !r[1] && !r[2], R = still ? null : TR.rot(r[0], r[1], r[2]);
    const dir = (d) => (d ? (still ? d.slice() : TR.mv(R, d)) : null), pos = (p) => (p ? add(still ? p : TR.mv(R, p), t) : null);
    const pts = (A) => {
      const o = new Float64Array(A.length);
      for (let i = 0; i < A.length; i += 3) {
        const x = A[i], y = A[i + 1], z = A[i + 2];
        if (still) { o[i] = x + t[0]; o[i + 1] = y + t[1]; o[i + 2] = z + t[2]; }
        else { o[i] = R[0] * x + R[1] * y + R[2] * z + t[0]; o[i + 1] = R[3] * x + R[4] * y + R[5] * z + t[1]; o[i + 2] = R[6] * x + R[7] * y + R[8] * z + t[2]; }
      }
      return o;
    };
    const V = pts(g.V);
    return Object.assign({}, g, {
      V, T: g.T, TF: g.TF,
      faces: g.faces.map((f) => Object.assign({}, f, { c: pos(f.c), n: dir(f.n), axis: f.axis ? { o: pos(f.axis.o), d: dir(f.axis.d) } : null, edges: f.edges.slice() })),
      edges: g.edges.map((e) => Object.assign({}, e, { P: pts(e.P), c: pos(e.c), axis: dir(e.axis) })),
      verts: g.verts.map((v) => Object.assign({}, v, { p: pos(v.p) })),
      c: pos(g.c), bbox: bboxOf(V), place: { t: t.slice(), r: r.slice() }
    });
  };
  G.build = function (doc, assets) {
    const parts = [];
    for (const p of doc.parts) {
      if (p.suppressed || p.off) continue;
      try {
        const g = G.transform(G.part(p.src, assets, doc.units), p.place);
        g.id = p.id;
        parts.push(g);
      } catch (e) {
        e.part = p.id;
        if (e.plain && !e.named) { e.named = true; e.message = p.name + ': ' + e.message; }
        throw e;
      }
    }
    return { parts };
  };

  /* =====================================================================================
     Projection, normals, mass
     ===================================================================================== */
  /* small box tree over the triangles of one free-form face */
  const trees = new WeakMap();
  function faceTree(g, id) {
    let m = trees.get(g.V); // V changes when a part is moved, T doesn't
    if (!m) trees.set(g.V, (m = new Map()));
    let tr = m.get(id);
    if (tr) return tr;
    const { V, T, TF } = g, list = [];
    for (let t = 0; t < TF.length; t++) if (TF[t] === id) list.push(t);
    const box = [], kids = [], leaf = [];
    const mid = (t, k) => V[3 * T[3 * t] + k] + V[3 * T[3 * t + 1] + k] + V[3 * T[3 * t + 2] + k];
    (function split(a) {
      const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], me = box.length;
      for (const t of a) for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) { const x = V[3 * T[3 * t + i] + k]; if (x < b[k]) b[k] = x; if (x > b[k + 3]) b[k + 3] = x; }
      box.push(b); kids.push(null); leaf.push(null);
      if (a.length <= 8) { leaf[me] = a; return me; }
      let k = 0; for (let i = 1; i < 3; i++) if (b[i + 3] - b[i] > b[k + 3] - b[k]) k = i;
      a.sort((p, q) => mid(p, k) - mid(q, k));
      const h = a.length >> 1, l = split(a.slice(0, h)), r = split(a.slice(h));
      kids[me] = [l, r];
      return me;
    })(list);
    tr = { box, kids, leaf };
    m.set(id, tr);
    return tr;
  }
  /* closest point on triangle abc to p */
  function closestOnTri(p, a, b, c) {
    const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a), d1 = dot(ab, ap), d2 = dot(ac, ap);
    if (d1 <= 0 && d2 <= 0) return a;
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return b;
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, mul(ab, d1 / (d1 - d3)));
    const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return c;
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, mul(ac, d2 / (d2 - d6)));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(b, mul(sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
    const s = 1 / (va + vb + vc);
    return add(a, add(mul(ab, vb * s), mul(ac, vc * s)));
  }
  G.closestOnTri = closestOnTri;
  function closestOnFace(g, id, p) {
    const tr = faceTree(g, id), { V, T } = g, at = (i) => [V[3 * i], V[3 * i + 1], V[3 * i + 2]];
    const far = (b) => { let s = 0; for (let k = 0; k < 3; k++) { const d = p[k] < b[k] ? b[k] - p[k] : p[k] > b[k + 3] ? p[k] - b[k + 3] : 0; s += d * d; } return s; };
    let best = Infinity, q = p, tri = -1;
    (function visit(n) {
      if (far(tr.box[n]) >= best) return;
      if (tr.leaf[n]) { for (const t of tr.leaf[n]) { const c = closestOnTri(p, at(T[3 * t]), at(T[3 * t + 1]), at(T[3 * t + 2])), d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2; if (d < best) { best = d; q = c; tri = t; } } return; }
      const [l, r] = tr.kids[n], dl = far(tr.box[l]), dr = far(tr.box[r]);
      if (dl < dr) { visit(l); visit(r); } else { visit(r); visit(l); }
    })(0);
    return { p: q, tri, d: Math.sqrt(best) };
  }
  G.closestOnFace = closestOnFace;
  G.project = function (g, faceId, p) { const f = g.faces[faceId]; return f.type === 'free' ? closestOnFace(g, faceId, p).p : surfPoint(f, p); };
  G.normal = function (g, faceId, p) {
    const f = g.faces[faceId], n = surfNormal(f, p);
    if (n) return n;
    const t = closestOnFace(g, faceId, p).tri, { V, T } = g, A = 3 * T[3 * t], B = 3 * T[3 * t + 1], C = 3 * T[3 * t + 2];
    return unit(cross([V[B] - V[A], V[B + 1] - V[A + 1], V[B + 2] - V[A + 2]], [V[C] - V[A], V[C + 1] - V[A + 1], V[C + 2] - V[A + 2]]));
  };
  G.projectEdge = function (g, edgeId, p) {
    const e = g.edges[edgeId], P = e.P, n = P.length / 3;
    if (e.type === 'circle' && e.r) {
      const q = sub(p, e.c), z = dot(q, e.axis), v = sub(q, mul(e.axis, z)), l = len(v);
      const c = l > 1e-300 ? add(e.c, mul(v, e.r / l)) : [P[0], P[1], P[2]];
      if (e.closed) return c;
      /* stay between the ends of an arc: compare with the angle span */
      const s = sub([P[0], P[1], P[2]], e.c), m = 3 * (n >> 1), h = sub([P[m], P[m + 1], P[m + 2]], e.c), d = sub(c, e.c), flip = dot(cross(s, h), e.axis) < 0 ? -1 : 1;
      const ang = (w) => { const a = Math.atan2(flip * dot(cross(s, w), e.axis), dot(s, w)); return a < -1e-9 ? a + TAU : a; };
      const last = sub([P[3 * n - 3], P[3 * n - 2], P[3 * n - 1]], e.c), end = ang(last), a = ang(d);
      if (a <= end) return c;
      return a - end < TAU - a ? [P[3 * n - 3], P[3 * n - 2], P[3 * n - 1]] : [P[0], P[1], P[2]];
    }
    let best = Infinity, out = p;
    for (let i = 0; i + 1 < n; i++) {
      const a = [P[3 * i], P[3 * i + 1], P[3 * i + 2]], d = [P[3 * i + 3] - a[0], P[3 * i + 4] - a[1], P[3 * i + 5] - a[2]], L2 = dot(d, d);
      const t = L2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), d) / L2)) : 0, q = add(a, mul(d, t)), k = sub(q, p), s = dot(k, k);
      if (s < best) { best = s; out = q; }
    }
    return out;
  };
  /* mass, centre and inertia tensor about the centre: I = [xx, yy, zz, xy, yz, xz] with products as integrals of x*y (positive) */
  G.massProps = function (g, density, o) {
    o = o || {};
    const rho = density == null ? 1 : density, c = g.c, m = [0, 0, 0, 0, 0, 0];
    let size = g.vol;
    if (g.kind === 'solid') eachQuad(g, (f, x, y, z, nx, ny, nz) => {
      x -= c[0]; y -= c[1]; z -= c[2];
      m[0] += (x * x * x * nx) / 3; m[1] += (y * y * y * ny) / 3; m[2] += (z * z * z * nz) / 3;
      m[3] += (x * x * y * nx) / 2; m[4] += (y * y * z * ny) / 2; m[5] += (z * z * x * nz) / 2;
    });
    else if (g.kind === 'surface') {
      const t = o.thick || 0; size = g.area * t;
      eachQuad(g, (f, x, y, z, nx, ny, nz) => { const a = Math.hypot(nx, ny, nz) * t * (f.type === 'plane' ? Math.sign(nx * f.n[0] + ny * f.n[1] + nz * f.n[2]) || 1 : 1); x -= c[0]; y -= c[1]; z -= c[2]; m[0] += x * x * a; m[1] += y * y * a; m[2] += z * z * a; m[3] += x * y * a; m[4] += y * z * a; m[5] += x * z * a; });
    } else {
      const A = o.area || 0; size = g.len * A;
      for (const e of g.edges) for (let i = 0; i + 5 < e.P.length; i += 3) {
        const a = sub([e.P[i], e.P[i + 1], e.P[i + 2]], c), b = sub([e.P[i + 3], e.P[i + 4], e.P[i + 5]], c), w = (A * len(sub(b, a))) / 6, s = (j, k) => w * (2 * a[j] * a[k] + 2 * b[j] * b[k] + a[j] * b[k] + b[j] * a[k]);
        m[0] += s(0, 0); m[1] += s(1, 1); m[2] += s(2, 2); m[3] += s(0, 1); m[4] += s(1, 2); m[5] += s(0, 2);
      }
    }
    const k = rho;
    return { vol: size, area: g.area, mass: size * rho, c: c.slice(), I: [k * (m[1] + m[2]), k * (m[0] + m[2]), k * (m[0] + m[1]), k * m[3], k * m[4], k * m[5]], bbox: g.bbox.slice() };
  };
  /* is the skin closed, and how many handles has it */
  G.check = function (g) {
    const { T, V } = g, nt = T.length / 3, used = new Uint8Array(V.length / 3), dir = new Map(), N = V.length / 3;
    let flipped = 0;
    for (let t = 0; t < nt; t++) for (let i = 0; i < 3; i++) { const a = T[3 * t + i], b = T[3 * t + ((i + 1) % 3)], k = a * N + b; used[a] = 1; if (dir.has(k)) flipped++; dir.set(k, (dir.get(k) || 0) + 1); }
    let open = 0, edges = 0;
    for (const k of dir.keys()) { const a = Math.floor(k / N), b = k - a * N, back = dir.has(b * N + a); if (!back) { open++; edges++; } else if (a < b) edges++; }
    let nv = 0; for (const u of used) nv += u;
    return { watertight: open === 0 && flipped === 0 && nt > 0, euler: nv - edges + nt, open, nonManifold: flipped, nv, nt };
  };

  G._ = { len, unit, perp, Builder, surfNormal, surfPoint, surfMap, measure, finishEdges, merge, eachQuad, bboxOf, growExp, twoProd, signExp };
})();

/* =====================================================================================
   Reading shape out of plain triangles: joining, cleaning, finding planes, cylinders, cones, spheres and rings,
   then edges and corners. Used for STL-like files, STEP bodies, skins of imported meshes and cut shapes.
   ===================================================================================== */
(function () {
  'use strict';
  const TR = globalThis.TR, G = TR.geom, { surfNormal, measure, finishEdges, merge, bboxOf } = G._;
  const { add, sub, mul, dot, cross } = TR.v3, { len, unit, perp } = G._;
  const nxt = (h) => (h % 3 === 2 ? h - 2 : h + 1), prv = (h) => (h % 3 === 0 ? h + 2 : h - 1);
  const pt = (V, i) => [V[3 * i], V[3 * i + 1], V[3 * i + 2]];

  /* ---------- joining equal points ---------- */
  /* map[i] = index of the point kept for i; tol = how far apart two copies may be */
  function weldMap(V, tol, only) {
    const n = V.length / 3, map = new Int32Array(n), s = Math.max(4 * tol, 1e-300), bits = Math.max(4, Math.ceil(Math.log2(n + 1)) + 1), size = 1 << bits, mask = size - 1;
    const head = new Int32Array(size).fill(-1), next = new Int32Array(n).fill(-1), t2 = tol * tol;
    const hash = (x, y, z) => { let h = Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791); h ^= h >>> 15; return h & mask; };
    const o = bboxOf(V);
    for (let i = 0; i < n; i++) {
      map[i] = i;
      if (only && !only[i]) continue;
      const x = V[3 * i], y = V[3 * i + 1], z = V[3 * i + 2], fx = (x - o[0]) / s, fy = (y - o[1]) / s, fz = (z - o[2]) / s, cx = Math.floor(fx), cy = Math.floor(fy), cz = Math.floor(fz);
      const side = (f, c) => (f - c < 0.2501 ? -1 : f - c > 0.7499 ? 1 : 0), dx = side(fx, cx), dy = side(fy, cy), dz = side(fz, cz);
      let hit = -1, best = t2;
      for (let a = 0; a < (dx ? 2 : 1); a++) for (let b = 0; b < (dy ? 2 : 1); b++) for (let c = 0; c < (dz ? 2 : 1); c++) {
        for (let j = head[hash(cx + a * dx, cy + b * dy, cz + c * dz)]; j >= 0; j = next[j]) { const d = (V[3 * j] - x) ** 2 + (V[3 * j + 1] - y) ** 2 + (V[3 * j + 2] - z) ** 2; if (d <= best) { best = d; hit = j; } }
      }
      if (hit >= 0) map[i] = hit;
      else { const h = hash(cx, cy, cz); next[i] = head[h]; head[h] = i; }
    }
    return map;
  }
  /* drop unused points; returns { V, T, back } with back[new] = old */
  function compact(V, T) {
    const n = V.length / 3, id = new Int32Array(n).fill(-1), back = [], T2 = new Uint32Array(T.length);
    for (let i = 0; i < T.length; i++) { const v = T[i]; if (id[v] < 0) { id[v] = back.length; back.push(v); } T2[i] = id[v]; }
    const V2 = new Float64Array(3 * back.length);
    for (let i = 0; i < back.length; i++) { V2[3 * i] = V[3 * back[i]]; V2[3 * i + 1] = V[3 * back[i] + 1]; V2[3 * i + 2] = V[3 * back[i] + 2]; }
    return { V: V2, T: T2, back };
  }

  /* ---------- who is next to whom ----------
     Half edge h = 3t+i runs from corner i to corner i+1 of triangle t. opp[h] = the half edge of the neighbour, -1 open,
     -2 more than two triangles on this edge (listed in `many`, one array of half edges per such edge). */
  function neighbours(T, nv) {
    const m = T.length, start = new Int32Array(nv + 1), opp = new Int32Array(m).fill(-1), many = [];
    for (let h = 0; h < m; h++) start[Math.min(T[h], T[nxt(h)]) + 1]++;
    for (let i = 0; i < nv; i++) start[i + 1] += start[i];
    const fill = start.slice(), list = new Int32Array(m);
    for (let h = 0; h < m; h++) list[fill[Math.min(T[h], T[nxt(h)])]++] = h;
    const other = (h, v) => (T[h] === v ? T[nxt(h)] : T[h]);
    for (let v = 0; v < nv; v++) {
      const a = start[v], b = start[v + 1];
      for (let i = a; i < b; i++) {
        const h = list[i];
        if (opp[h] !== -1) continue;
        const w = other(h, v);
        let k = -1, group = null;
        for (let j = i + 1; j < b; j++) { const g = list[j]; if (opp[g] === -1 && other(g, v) === w) { if (k < 0) k = g; else { if (!group) group = [h, k]; group.push(g); } } }
        if (group) { for (const g of group) opp[g] = -2; many.push(group); }
        else if (k >= 0) { opp[h] = k; opp[k] = h; }
      }
    }
    return { opp, many };
  }

  /* ---------- small numerical tools ---------- */
  /* eigenvectors of a symmetric 3x3 [xx,yy,zz,xy,yz,xz], smallest first */
  function eig3(m) {
    const a = [[m[0], m[3], m[5]], [m[3], m[1], m[4]], [m[5], m[4], m[2]]], v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let s = 0; s < 40; s++) {
      const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2;
      if (off < 1e-32 * (a[0][0] ** 2 + a[1][1] ** 2 + a[2][2] ** 2) || off === 0) break;
      for (let p = 0; p < 2; p++) for (let q = p + 1; q < 3; q++) {
        if (a[p][q] === 0) continue;
        const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s1 = t * c;
        for (let k = 0; k < 3; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s1 * y; a[k][q] = s1 * x + c * y; }
        for (let k = 0; k < 3; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s1 * y; a[q][k] = s1 * x + c * y; }
        for (let k = 0; k < 3; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s1 * y; v[k][q] = s1 * x + c * y; }
      }
    }
    return [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]).map((i) => ({ val: a[i][i], vec: [v[0][i], v[1][i], v[2][i]] }));
  }
  /* solve a small dense system in place; null when singular */
  function solveSmall(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k;
      if (!(Math.abs(A[p][i]) > 1e-300)) return null;
      if (p !== i) { [A[p], A[i]] = [A[i], A[p]]; [b[p], b[i]] = [b[i], b[p]]; }
      for (let k = i + 1; k < n; k++) { const f = A[k][i] / A[i][i]; if (f) { for (let j = i; j < n; j++) A[k][j] -= f * A[i][j]; b[k] -= f * b[i]; } }
    }
    for (let i = n - 1; i >= 0; i--) { for (let j = i + 1; j < n; j++) b[i] -= A[i][j] * b[j]; b[i] /= A[i][i]; }
    return b;
  }
  /* least squares for rows . x = rhs */
  function lsq(rows, rhs) {
    const n = rows[0].length, A = Array.from({ length: n }, () => new Array(n).fill(0)), b = new Array(n).fill(0);
    rows.forEach((r, i) => { for (let j = 0; j < n; j++) { b[j] += r[j] * rhs[i]; for (let k = 0; k < n; k++) A[j][k] += r[j] * r[k]; } });
    return solveSmall(A, b);
  }
  /* damped Gauss-Newton. f(x, out) writes m residuals; derivatives by differences */
  function descend(f, m, x, its) {
    const n = x.length, J = Array.from({ length: n }, () => new Float64Array(m)), sq = (a) => { let t = 0; for (let i = 0; i < m; i++) t += a[i] * a[i]; return t; };
    let r = new Float64Array(m), q = new Float64Array(m), lam = 1e-6;
    f(x, r);
    let s = sq(r);
    for (let it = 0; it < its; it++) {
      for (let j = 0; j < n; j++) { const y = x.slice(), h = 1e-6 * (1 + Math.abs(x[j])), c = J[j]; y[j] += h; f(y, q); for (let i = 0; i < m; i++) c[i] = (q[i] - r[i]) / h; }
      const A0 = J.map((a) => J.map((b) => { let t = 0; for (let i = 0; i < m; i++) t += a[i] * b[i]; return t; })), g = J.map((a) => { let t = 0; for (let i = 0; i < m; i++) t -= a[i] * r[i]; return t; });
      let step = 0, done = false;
      for (let tries = 0; tries < 6; tries++) {
        const d = solveSmall(A0.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lam) + 1e-14 : v))), g.slice());
        if (!d) { lam = lam * 10 + 1e-9; continue; }
        const y = x.map((v, i) => v + d[i]); f(y, q);
        const t = sq(q);
        if (t <= s || t < 1e-26) { step = Math.max(...d.map(Math.abs)); done = t > 0.9999 * s && step < 1e-9; x = y; [r, q] = [q, r]; s = t; lam *= 0.1; break; }
        lam = lam * 10 + 1e-9;
        if (tries === 5) done = true;
      }
      if (done || step < 1e-12) break;
    }
    return x;
  }
  /* residual loops over points P (flat), in a frame d u v: axis direction d + a u + b v through a point o */
  function axial(P, d, u, v, ia, base, fn, is) { // q[is], if given, slides o along d
    const m = P.length / 3;
    return (q, out) => {
      let ex = d[0] + q[ia] * u[0] + q[ia + 1] * v[0], ey = d[1] + q[ia] * u[1] + q[ia + 1] * v[1], ez = d[2] + q[ia] * u[2] + q[ia + 1] * v[2];
      const l = Math.sqrt(ex * ex + ey * ey + ez * ez); ex /= l; ey /= l; ez /= l;
      const t = is ? q[is] : 0, ox = base[0] + q[0] * u[0] + q[1] * v[0] + t * d[0], oy = base[1] + q[0] * u[1] + q[1] * v[1] + t * d[1], oz = base[2] + q[0] * u[2] + q[1] * v[2] + t * d[2];
      for (let i = 0; i < m; i++) {
        const x = P[3 * i] - ox, y = P[3 * i + 1] - oy, z = P[3 * i + 2] - oz, h = x * ex + y * ey + z * ez, w = x * x + y * y + z * z - h * h;
        out[i] = fn(w > 0 ? Math.sqrt(w) : 0, h, q);
      }
    };
  }
  /* tidy a direction: drop round-off sized components and point it along its main axis */
  function tidy(d, keep) {
    d = unit(d.map((x) => (Math.abs(x) < 3e-7 ? 0 : x)));
    if (keep) return d;
    let k = 0; for (let i = 1; i < 3; i++) if (Math.abs(d[i]) > Math.abs(d[k]) + 1e-6) k = i;
    return d[k] < 0 ? d.map((x) => (x ? -x : 0)) : d;
  }

  /* ---------- fitting ----------
     Q = list of points, N = list of [normal, weight, centre] of the little faces between them. Each fit returns a face
     description { type, axis, r, k?, r2? } or null. How good it is gets judged afterwards by `worst`. */
  function dist(f, p) {
    if (f.type === 'plane') return Math.abs(dot(sub(p, f.c), f.n));
    const q = sub(p, f.axis.o);
    if (f.type === 'sphere') return Math.abs(len(q) - f.r);
    const z = dot(q, f.axis.d), rho = len(sub(q, mul(f.axis.d, z)));
    if (f.type === 'cylinder') return Math.abs(rho - f.r);
    if (f.type === 'cone') return Math.abs(rho - Math.abs(f.r + f.k * z)) / Math.sqrt(1 + f.k * f.k);
    return Math.abs(Math.hypot(rho - f.r, z) - f.r2);
  }
  const worst = (f, Q) => { let m = 0; for (const p of Q) m = Math.max(m, dist(f, p)); return m; };
  const frame = (d) => { const u = perp(d); return [u, cross(d, u)]; };
  function centred(Q) {
    const c = [0, 0, 0]; for (const p of Q) for (let k = 0; k < 3; k++) c[k] += p[k] / Q.length;
    let s = 0; for (const p of Q) s = Math.max(s, len(sub(p, c)));
    s = s || 1;
    const P = Q.map((p) => mul(sub(p, c), 1 / s));
    return { c, s, P, F: Float64Array.from(P.flat()) };
  }
  function normalSpread(N, mean) {
    const m = [0, 0, 0], a = [0, 0, 0, 0, 0, 0]; let w = 0;
    if (mean) { for (const [n, q] of N) { w += q; for (let k = 0; k < 3; k++) m[k] += n[k] * q; } for (let k = 0; k < 3; k++) m[k] /= w; }
    for (const [n, q] of N) { const x = n[0] - m[0], y = n[1] - m[1], z = n[2] - m[2]; a[0] += q * x * x; a[1] += q * y * y; a[2] += q * z * z; a[3] += q * x * y; a[4] += q * y * z; a[5] += q * x * z; }
    return eig3(a);
  }
  function circle2(xy) { const s = lsq(xy.map(([x, y]) => [2 * x, 2 * y, 1]), xy.map(([x, y]) => x * x + y * y)); return s && s[2] + s[0] * s[0] + s[1] * s[1] > 0 ? [s[0], s[1], Math.sqrt(s[2] + s[0] * s[0] + s[1] * s[1])] : null; }
  function fitSphere(Q) {
    const { c, s, P } = centred(Q), x = lsq(P.map((p) => [2 * p[0], 2 * p[1], 2 * p[2], 1]), P.map((p) => dot(p, p)));
    if (!x) return null;
    const r2 = x[3] + x[0] ** 2 + x[1] ** 2 + x[2] ** 2;
    return r2 > 0 && r2 < 1e6 ? { type: 'sphere', axis: { o: add(c, mul(x, s)).slice(0, 3), d: [0, 0, 1] }, r: Math.sqrt(r2) * s } : null;
  }
  function fitCylinder(Q, N, d0) {
    const { c, s, P, F } = centred(Q);
    let d = d0 || normalSpread(N, false)[0].vec, [u, v] = frame(d);
    const st = circle2(P.map((p) => [dot(p, u), dot(p, v)]));
    if (!st || st[2] > 1e4) return null;
    const ax = (x) => unit(add(d, add(mul(u, x[3]), mul(v, x[4]))));
    const x = descend(axial(F, d, u, v, 3, [0, 0, 0], (rho, z, q) => rho - q[2]), P.length, [st[0], st[1], st[2], 0, 0], 12);
    const e = ax(x);
    return x[2] > 0 && x[2] < 1e4 ? { type: 'cylinder', axis: { o: add(c, mul(add(mul(u, x[0]), mul(v, x[1])), s)), d: e }, r: x[2] * s } : null;
  }
  function fitCone(Q, N, d0) {
    const { c, s, P, F } = centred(Q), d = d0 || normalSpread(N, true)[0].vec, [u, v] = frame(d);
    const st = lsq(P.map((p) => { const z = dot(p, d); return [2 * dot(p, u), 2 * dot(p, v), 1, z, z * z]; }), P.map((p) => dot(p, u) ** 2 + dot(p, v) ** 2));
    if (!st || !st.every(isFinite) || Math.hypot(st[0], st[1]) > 1e4) return null;
    const lin = lsq(P.map((p) => [1, dot(p, d)]), P.map((p) => Math.hypot(dot(p, u) - st[0], dot(p, v) - st[1])));
    if (!lin) return null;
    const ax = (x) => unit(add(d, add(mul(u, x[4]), mul(v, x[5]))));
    const x = descend(axial(F, d, u, v, 4, [0, 0, 0], (rho, z, q) => (rho - (q[2] + q[3] * z)) / Math.sqrt(1 + q[3] * q[3])), P.length, [st[0], st[1], lin[0], lin[1], 0, 0], 15);
    if (!x.every(isFinite) || Math.abs(x[3]) < 1e-3 || Math.abs(x[3]) > 200 || Math.abs(x[2]) > 1e4) return null;
    return { type: 'cone', axis: { o: add(c, mul(add(mul(u, x[0]), mul(v, x[1])), s)), d: ax(x) }, r: x[2] * s, k: x[3] };
  }
  /* any surface of revolution has all its normals crossing the axis: a linear system for the axis line */
  function turnAxis(N) {
    const c = [0, 0, 0]; let w = 0, s = 0;
    for (const [, , p] of N) { for (let k = 0; k < 3; k++) c[k] += p[k]; w++; }
    for (let k = 0; k < 3; k++) c[k] /= w;
    for (const [, , p] of N) s = Math.max(s, len(sub(p, c)));
    const A = Array.from({ length: 6 }, () => new Array(6).fill(0));
    for (const [n, , p0] of N) { const p = mul(sub(p0, c), 1 / s), m = cross(p, n), r = [m[0], m[1], m[2], n[0], n[1], n[2]]; for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) A[i][j] += r[i] * r[j]; }
    /* smallest eigenvector by inverse iteration */
    let x = [0.31, -0.52, 0.77, 0.21, 0.13, -0.41]; const tr = A.reduce((q, r, i) => q + r[i], 0);
    for (let it = 0; it < 30; it++) { const y = solveSmall(A.map((r, i) => r.map((v, j) => (i === j ? v + 1e-12 * tr : v))), x.slice()); if (!y) return null; const l = Math.hypot(...y); x = y.map((q) => q / l); }
    const d = x.slice(0, 3), m = x.slice(3), l = len(d);
    if (l < 1e-3) return null;
    const e = mul(d, 1 / l), mm = mul(m, 1 / l);
    return { o: add(c, mul(cross(e, mm), s)), d: e };
  }
  function fitTorus(Q, N, axis) {
    const h = axis || turnAxis(N);
    if (!h) return null;
    const { c, s, P, F } = centred(Q), o0 = mul(sub(h.o, c), 1 / s), [u, v] = frame(h.d);
    const st = circle2(P.map((p) => { const w = sub(p, o0), z = dot(w, h.d); return [len(sub(w, mul(h.d, z))), z]; }));
    if (!st || st[2] > 1e3 || Math.abs(st[0]) > 1e3) return null;
    const x0 = [0, 0, st[1], 0, 0, st[0], st[2]], ax = (x) => unit(add(h.d, add(mul(u, x[3]), mul(v, x[4])))), at = (x) => add(o0, add(mul(h.d, x[2]), add(mul(u, x[0]), mul(v, x[1]))));
    const x = descend(axial(F, h.d, u, v, 3, o0, (rho, z, q) => { const a = rho - q[5]; return Math.sqrt(a * a + z * z) - q[6]; }, 2), P.length, x0, 20);
    if (!x.every(isFinite) || x[5] <= 0 || x[6] <= 0 || x[5] > 1e3 || x[6] > 1e3) return null;
    return { type: 'torus', axis: { o: add(c, mul(at(x), s)), d: ax(x) }, r: x[5] * s, r2: x[6] * s };
  }
  /* final tidy-up of a fitted face: sense, axis origin at the low end, clean directions */
  function settle(f, Q, N) {
    let s = 0;
    f.sense = 1;
    for (const [n, w, c] of N) { const m = surfNormal(f, c); s += w * dot(n, m); }
    f.sense = s < 0 ? -1 : 1;
    if (f.type === 'sphere' || f.type === 'plane') return f;
    const d = tidy(f.axis.d), flip = dot(d, f.axis.d) < 0;
    f.axis = { o: f.axis.o, d };
    if (f.type === 'torus') return f;
    if (f.type === 'cone' && flip) f.k = -f.k;
    let lo = Infinity, hi = -Infinity;
    for (const p of Q) { const z = dot(sub(p, f.axis.o), d); lo = Math.min(lo, z); hi = Math.max(hi, z); }
    if (f.type === 'cone' && f.r + (f.k * (lo + hi)) / 2 < 0) { f.r = -f.r; f.k = -f.k; }
    if (f.type === 'cone') f.r = Math.max(0, f.r + f.k * lo);
    f.axis.o = add(f.axis.o, mul(d, lo));
    return f;
  }
  const thin = (a, n) => { if (a.length <= n) return a; const o = [], s = a.length / n; for (let i = 0; i < n; i++) o.push(a[Math.floor(i * s)]); return o; };

  /* ---------- splitting a skin into faces ----------
     cells: one triangle each, or `group[t]` to keep the triangles of one element side together.
     Returns { TF, fits:[face description or null per face id] } */
  function segment(V, T, o) {
    o = o || {};
    const nt = T.length / 3, nv = V.length / 3, bb = bboxOf(V), diag = Math.hypot(bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]) || 1;
    const noise = o.noise || 4e-6 * diag, sharp = Math.cos(o.angle || (35 * Math.PI) / 180), { opp } = o.nb || neighbours(T, nv);
    let cell = o.group, nc = nt;
    if (cell) { nc = 0; for (let t = 0; t < nt; t++) if (cell[t] >= nc) nc = cell[t] + 1; } else { cell = new Int32Array(nt); for (let t = 0; t < nt; t++) cell[t] = t; }
    /* triangles, normals and areas per cell */
    const cs = new Int32Array(nc + 1), ct = new Int32Array(nt), CN = new Float64Array(3 * nc), CA = new Float64Array(nc);
    for (let t = 0; t < nt; t++) cs[cell[t] + 1]++;
    for (let i = 0; i < nc; i++) cs[i + 1] += cs[i];
    { const f = cs.slice(); for (let t = 0; t < nt; t++) ct[f[cell[t]]++] = t; }
    for (let t = 0; t < nt; t++) {
      const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2], x1 = V[b] - V[a], y1 = V[b + 1] - V[a + 1], z1 = V[b + 2] - V[a + 2], x2 = V[c] - V[a], y2 = V[c + 1] - V[a + 1], z2 = V[c + 2] - V[a + 2], k = 3 * cell[t];
      CN[k] += (y1 * z2 - z1 * y2) / 2; CN[k + 1] += (z1 * x2 - x1 * z2) / 2; CN[k + 2] += (x1 * y2 - y1 * x2) / 2;
    }
    for (let i = 0; i < nc; i++) { const l = (CA[i] = Math.hypot(CN[3 * i], CN[3 * i + 1], CN[3 * i + 2])); if (l > 0) { CN[3 * i] /= l; CN[3 * i + 1] /= l; CN[3 * i + 2] /= l; } }

    /* 1. flat patches: grow from the biggest cell while corners stay on its plane */
    const order = Array.from({ length: nc }, (_, i) => i).sort((a, b) => CA[b] - CA[a]), patch = new Int32Array(nc).fill(-1), PN = [], PA = [], PT = [];
    for (const s of order) {
      if (patch[s] >= 0) continue;
      const id = PN.length, n = [CN[3 * s], CN[3 * s + 1], CN[3 * s + 2]], p0 = pt(V, T[3 * ct[cs[s]]]), d0 = dot(n, p0), q = [s], sum = [0, 0, 0], tris = [];
      patch[s] = id;
      let area = 0;
      while (q.length) {
        const c = q.pop();
        area += CA[c]; for (let k = 0; k < 3; k++) sum[k] += CA[c] * CN[3 * c + k];
        for (let j = cs[c]; j < cs[c + 1]; j++) {
          const t = ct[j]; tris.push(t);
          for (let i = 0; i < 3; i++) {
            const h = opp[3 * t + i]; if (h < 0) continue;
            const e = cell[(h / 3) | 0]; if (patch[e] >= 0) continue;
            const cos = n[0] * CN[3 * e] + n[1] * CN[3 * e + 1] + n[2] * CN[3 * e + 2];
            let off = 0, long = 0;
            for (let m = cs[e]; m < cs[e + 1]; m++) for (let r = 0; r < 3; r++) { const v = 3 * T[3 * ct[m] + r], w = 3 * T[3 * ct[m] + ((r + 1) % 3)]; off = Math.max(off, Math.abs(n[0] * V[v] + n[1] * V[v + 1] + n[2] * V[v + 2] - d0)); long = Math.max(long, Math.sqrt((V[v] - V[w]) ** 2 + (V[v + 1] - V[w + 1]) ** 2 + (V[v + 2] - V[w + 2]) ** 2)); }
            const sliver = CA[e] < noise * long; // too thin for its direction to mean anything
            if (off < noise && (cos > 0.9997 || sliver)) { patch[e] = id; q.push(e); }
          }
        }
      }
      const l = len(sum); PN.push(l > 0 ? mul(sum, 1 / l) : n); PA.push(area); PT.push(tris);
    }
    const np = PN.length, face = new Int32Array(np).fill(-1), fits = [];
    /* patch neighbours: smooth links only */
    const links = Array.from({ length: np }, () => []), dirs = Array.from({ length: np }, () => []), seen = new Set();
    for (let h = 0; h < 3 * nt; h++) {
      const g = opp[h]; if (g < h) continue;
      const a = patch[cell[(h / 3) | 0]], b = patch[cell[(g / 3) | 0]]; if (a === b) continue;
      const k = Math.min(a, b) * np + Math.max(a, b); if (seen.has(k)) continue; seen.add(k);
      if (dot(PN[a], PN[b]) > sharp || PA[a] === 0 || PA[b] === 0) { const e = unit(sub(pt(V, T[nxt(h)]), pt(V, T[h]))); links[a].push(b); links[b].push(a); dirs[a].push(e); dirs[b].push(e); }
    }
    const PV = PT.map((ts) => { const s = new Set(); for (const t of ts) { s.add(T[3 * t]); s.add(T[3 * t + 1]); s.add(T[3 * t + 2]); } return [...s]; });
    const PC = PT.map((ts) => { const c = [0, 0, 0]; let w = 0; for (const t of ts) { const a = pt(V, T[3 * t]), b = pt(V, T[3 * t + 1]), d = pt(V, T[3 * t + 2]), q = len(cross(sub(b, a), sub(d, a))) + 1e-300; w += q; for (let k = 0; k < 3; k++) c[k] += (q * (a[k] + b[k] + d[k])) / 3; } return mul(c, 1 / w); });
    const points = (ps) => { const s = new Set(); for (const p of ps) for (const v of PV[p]) s.add(v); return [...s].map((v) => pt(V, v)); };
    const normals = (ps) => ps.map((p) => [PN[p], PA[p], PC[p]]);
    /* how far off a corner may be: file round-off, or a small share of the gap between the facets and the curve */
    const slack = (f, ps) => {
      let w = 0; const s = thin(ps, 40);
      for (const p of s) { const n = PV[p].length > 40 ? 0 : PA[p]; w += n; }
      const r = f.type === 'torus' ? f.r2 : f.r || 1, a = w / s.length, step = f.type === 'cylinder' || f.type === 'cone' ? turnStep(f, s) : Math.sqrt(a);
      return Math.max(1.5 * noise, Math.min(0.06 * (step * step) / (8 * r), 0.01 * r));
    };
    const turnStep = (f, ps) => { let m = 0; for (const p of ps) { let lo = Infinity, hi = -Infinity; const n = PN[p], t = cross(f.axis.d, n); for (const v of PV[p]) { const x = dot(t, pt(V, v)); lo = Math.min(lo, x); hi = Math.max(hi, x); } m += hi - lo; } return m / ps.length; };
    const agrees = (f, p) => { const m = surfNormal(f, PC[p]); return m && Math.abs(dot(m, PN[p])) > 0.86; };
    const turned = (f, ps) => { let m = 1; const a = PN[ps[0]]; for (const p of ps) m = Math.min(m, dot(a, PN[p])); void f; return Math.acos(Math.max(-1, Math.min(1, m))); };
    const fitters = { cylinder: fitCylinder, sphere: (Q) => fitSphere(Q), cone: fitCone, torus: fitTorus };
    const least = { cylinder: [3, 6], sphere: [6, 7], cone: [4, 8], torus: [8, 12] };
    /* the whole set as one curved face */
    function tryWhole(ps, types, axis) {
      const Q = points(ps), N = normals(ps), Qs = thin(Q, 160), Ns = thin(N, 200);
      for (const t of types) {
        if (ps.length < least[t][0] || Q.length < least[t][1]) continue;
        const f = fitters[t](Qs, Ns, axis && (t === 'torus' ? axis : axis.d));
        if (!f || f.r > 30 * diag || worst(f, Q) > slack(f, ps) || !ps.every((p) => PA[p] === 0 || agrees(f, p))) continue;
        const g = fitters[t](thin(Q, 500), thin(N, 500), f.type === 'torus' ? f.axis : f.axis.d);
        return settle(g && worst(g, Q) <= worst(f, Q) ? g : f, Q, N);
      }
      return null;
    }
    const isFree = (p) => face[p] < 0;
    /* how sharply the skin bends going from patch a over its i-th link: angle over the distance between middles, measured square to the shared edge */
    const bend = (a, i) => { const b = links[a][i], w = sub(PC[b], PC[a]), e = dirs[a][i], z = dot(w, e), l2 = dot(w, w) - z * z; return Math.acos(Math.min(1, dot(PN[a], PN[b]))) / Math.sqrt(Math.max(l2, 1e-24 * diag * diag)); };
    /* Does the surface simply carry on, bending the same way, past the sides of this cylinder or cone? Then the group is a
       slice out of a ring or a free-form surface, not a face of its own. */
    function slice(f, ps) {
      if (f.type !== 'cylinder' && f.type !== 'cone') return false;
      const inn = new Set(ps); let on = 0, stopAt = 0;
      for (const p of ps) links[p].forEach((e, i) => {
        if (inn.has(e) || Math.abs(dot(dirs[p][i], f.axis.d)) < 0.7) return;
        const k = bend(p, i) * f.r;
        if (isFree(e) && PA[e] < 6 * PA[p] && PA[e] > PA[p] / 6 && k > 0.3 && k < 3.5) on++; else stopAt++;
      });
      return on > stopAt;
    }
    function grow(f, ps) {
      const tol = slack(f, ps), inn = new Set(ps), q = ps.slice(), sign = Math.sign(dot(surfNormal(f, PC[ps[0]]), PN[ps[0]])) || 1;
      while (q.length) {
        for (const e of links[q.pop()]) {
          if (inn.has(e) || !isFree(e)) continue;
          const m = surfNormal(f, PC[e]);
          if (PA[e] > 0 && sign * dot(m, PN[e]) < 0.86) continue;
          let good = true;
          for (const v of PV[e]) if (dist(f, pt(V, v)) > tol) { good = false; break; }
          if (good) { inn.add(e); q.push(e); }
        }
      }
      return [...inn];
    }
    /* connected smooth regions */
    const region = new Int32Array(np).fill(-1);
    const take = (ps, f) => { const id = fits.length; fits.push(f); for (const p of ps) face[p] = id; return id; };
    const planeOf = (p) => ({ type: 'plane', n: tidy(PN[p], true), c: PC[p] });
    const spread = (start, okLink) => { const out = [start], s = new Set(out); for (let i = 0; i < out.length; i++) for (const e of links[out[i]]) if (!s.has(e) && okLink(e)) { s.add(e); out.push(e); } return out; };
    const free = [];
    for (let s = 0; s < np; s++) {
      if (region[s] >= 0) continue;
      const ps = spread(s, (e) => region[e] < 0);
      for (const p of ps) region[p] = s;
      if (ps.length < 3 && !o.group) { for (const p of ps) take([p], planeOf(p)); continue; }
      const f = tryWhole(ps, ['cylinder', 'cone', 'sphere', 'torus']); // a single ring of facets fits a sphere as well as a cone; the cone is what people draw
      if (f) { take(ps, f); continue; }
      /* 2. pick out cylinders, spheres and cones one at a time from small starting patches */
      let budget = 1500;
      const med = ps.map((p) => PA[p]).sort((a, b) => a - b)[ps.length >> 1], tried = new Uint8Array(np);
      const seeds = ps.slice().sort((a, b) => Math.abs(Math.log((PA[a] + 1e-30) / med)) - Math.abs(Math.log((PA[b] + 1e-30) / med)));
      for (const p0 of seeds) {
        if (face[p0] >= 0 || tried[p0] || links[p0].length < 2 || !(PA[p0] > 0)) continue;
        if (--budget < 0) break;
        let best = null;
        for (const size of [3, 7, 14, 24, 40]) {
          const near = [p0], s1 = new Set(near);
          for (let i = 0; i < near.length && near.length < size; i++) for (const e of links[near[i]]) if (!s1.has(e) && isFree(e) && PA[e] < 4 * PA[p0] && PA[e] > PA[p0] / 4 && near.length < size) { s1.add(e); near.push(e); }
          if (near.length < Math.min(size, 3)) break;
          const Q = points(near), N = normals(near);
          for (const t of size === 3 ? ['cylinder'] : size < 24 ? ['cylinder', 'cone', 'sphere'] : ['cylinder', 'cone', 'sphere', 'torus']) {
            if (near.length < least[t][0] || Q.length < least[t][1]) continue;
            let f2 = fitters[t](Q, N);
            if (!f2 || f2.r > 10 * diag || worst(f2, Q) > slack(f2, near) || !near.every((p) => agrees(f2, p))) continue;
            let got = grow(f2, near);
            const Q2 = points(got), f3 = fitters[t](thin(Q2, 300), thin(normals(got), 300), t === 'torus' ? f2.axis : f2.axis.d);
            if (f3 && worst(f3, Q2) <= slack(f3, got)) { f2 = f3; got = grow(f2, got); }
            const n = got.length, sweep = turned(f2, got), good = sweep > 0.26 && n >= { cylinder: 3, cone: 4, sphere: 10, torus: 16 }[t] && !(n < 24 && slice(f2, got));
            if (good && (!best || n > best.got.length)) best = { f: f2, got };
          }
          if (best && best.got.length > 4 * size) break; // clearly found; small finds might be a slice of something larger
          if (near.length < size) break;
        }
        if (best) take(best.got, settle(best.f, points(best.got), normals(best.got)));
        else { tried[p0] = 1; if (ps.length > 3000) for (const e of links[p0]) tried[e] = 1; }
      }
      free.push(...ps.filter(isFree));
    }
    /* 3. what is left: big flats are planes, the rest rounds between known faces or free-form */
    const left = new Uint8Array(np); for (const p of free) left[p] = 1;
    const comps = [], seen2 = new Uint8Array(np);
    for (const p of free) { if (seen2[p]) continue; const c = spread(p, (e) => left[e] && !seen2[e]); for (const e of c) seen2[e] = 1; comps.push(c); }
    for (const c0 of comps) {
      let c = c0;
      if (c.length < 3 && !o.group) { for (const p of c) take([p], planeOf(p)); continue; }
      const areas = c.map((p) => PA[p]).sort((a, b) => a - b), med = areas[areas.length >> 1];
      /* a true flat bends far less towards its neighbours than they do among themselves */
      const flat = (p) => {
        if (c0.length <= 8 && PT[p].length > 1 && links[p].every((e) => dot(PN[e], PN[p]) < 0.985)) return true;
        if (PA[p] < 4 * med || !links[p].length) return false;
        let yes = 0, no = 0;
        links[p].forEach((e, i) => { let k = 0; links[e].forEach((q, j) => { if (q !== p) k = Math.max(k, bend(e, j)); }); if (bend(p, i) < 0.25 * k) yes++; else no++; });
        return yes > 2 * no;
      };
      const big = c.filter(flat); for (const p of big) { take([p], planeOf(p)); left[p] = 0; }
      c = c.filter((p) => face[p] < 0);
      const s3 = new Set();
      for (const p of c) {
        if (s3.has(p)) continue;
        const ps = spread(p, (e) => left[e] && face[e] < 0 && !s3.has(e)); for (const e of ps) s3.add(e);
        if (ps.length === 1) { take(ps, planeOf(p)); continue; }
        let f = null;
        const axes = []; // round faces next door share their axis with a fillet ring
        for (const e of ps) for (const q of links[e]) { const g = face[q] >= 0 && fits[face[q]]; if (g && g.axis && g.type !== 'sphere' && !axes.some((a) => a.o === g.axis.o)) axes.push(g.axis); }
        for (const a of axes) if ((f = tryWhole(ps, ['torus'], a))) break;
        f = f || tryWhole(ps, ['cylinder', 'cone', 'sphere', 'torus']);
        take(ps, f);
      }
    }
    /* 4. join neighbours that turned out to be the same surface */
    const same = (a, b) => {
      if (!a || !b || a.type !== b.type || a.type === 'plane') return false;
      const t = 30 * noise + 2e-3 * a.r;
      if (Math.abs(a.r - b.r) > t && a.type !== 'cone') return false;
      if (a.type === 'sphere') return len(sub(a.axis.o, b.axis.o)) < t;
      if (Math.abs(dot(a.axis.d, b.axis.d)) < 0.99995 || a.sense !== b.sense) return false;
      const w = sub(b.axis.o, a.axis.o), z = dot(w, a.axis.d);
      if (len(sub(w, mul(a.axis.d, z))) > t) return false;
      if (a.type === 'torus') return Math.abs(z) < t && Math.abs(a.r2 - b.r2) < t;
      return a.type === 'cylinder' || (Math.abs(a.k - b.k) < 5e-3 && Math.abs(a.r + a.k * z - b.r) < t);
    };
    const boss = fits.map((_, i) => i), root = (i) => { while (boss[i] !== i) i = boss[i] = boss[boss[i]]; return i; };
    for (let p = 0; p < np; p++) for (const e of links[p]) { const a = root(face[p]), b = root(face[e]); if (a !== b && same(fits[a], fits[b])) boss[Math.max(a, b)] = Math.min(a, b); }
    /* number faces in the order their first triangle appears */
    const num = new Map(), TF = new Int32Array(nt), out = [];
    for (let t = 0; t < nt; t++) { const f = root(face[patch[cell[t]]]); let k = num.get(f); if (k === undefined) { k = out.length; num.set(f, k); out.push(fits[f]); } TF[t] = k; }
    return { TF, fits: out, noise };
  }

  /* fit one known face (STEP): tolerance is tight because its corners lie on the true surface */
  function fitFace(V, T, tris, tol) {
    const s = new Set(), N = [], sum = [0, 0, 0];
    for (const t of tris) {
      const a = pt(V, T[3 * t]), b = pt(V, T[3 * t + 1]), c = pt(V, T[3 * t + 2]), n = cross(sub(b, a), sub(c, a)), l = len(n);
      s.add(T[3 * t]); s.add(T[3 * t + 1]); s.add(T[3 * t + 2]);
      if (l > 0) { N.push([mul(n, 1 / l), l / 2, mul(add(a, add(b, c)), 1 / 3)]); for (let k = 0; k < 3; k++) sum[k] += n[k]; }
    }
    const Q = [...s].map((v) => pt(V, v));
    if (!N.length) return null;
    const n = unit(sum), c = [0, 0, 0]; for (const p of Q) for (let k = 0; k < 3; k++) c[k] += p[k] / Q.length;
    /* best plane through the corners, facing the way the triangles do */
    let pl = { type: 'plane', n: tidy(n, true), c };
    if (worst(pl, Q) <= tol && N.every((q) => dot(q[0], n) > 0.9 || q[1] < tol * tol * 100)) return pl;
    if (Q.length < 6) return worst(pl, Q) <= 5 * tol ? pl : null;
    let edge = 0; for (const q of thin(N, 60)) edge += Math.sqrt(q[1]); edge /= Math.min(60, N.length);
    const Qs = thin(Q, 200), Ns = thin(N, 300);
    /* starting axes: the normals' own spread first, then the axis all normals cross */
    const ax = turnAxis(Ns);
    const tries = [() => fitCylinder(Qs, Ns), () => ax && fitCylinder(Qs, Ns, ax.d), () => fitCone(Qs, Ns), () => ax && fitCone(Qs, Ns, ax.d), () => fitSphere(Qs), () => fitTorus(Qs, Ns)];
    for (const f of tries) {
      const g = f();
      if (!g || g.r > 1e4 * Math.max(edge, tol)) continue;
      if ((g.type === 'cone' && Q.length < 7) || (g.type === 'sphere' && Q.length < 6) || (g.type === 'torus' && Q.length < 9)) continue;
      const lim = Math.max(tol, Math.min((0.02 * edge * edge) / (8 * (g.r2 || g.r)), 1e-4 * g.r));
      if (worst(g, Q) > lim) continue;
      settle(g, Q, N);
      let off = 0, all = 0; for (const [m, w, p] of N) { all += w; if (dot(m, surfNormal(g, p)) < 0.8) off += w; }
      if (off < 0.02 * all) return g;
    }
    return null;
  }

  /* ---------- edges and corners from face borders ---------- */
  function borders(V, T, TF, faces, o) {
    const nv = V.length / 3, m = T.length, { opp, many } = o.nb || neighbours(T, nv), at = new Map(), segs = [];
    const put = (h, fs) => { const a = T[h], b = T[nxt(h)], s = { a, b, key: fs.join('_'), faces: fs, used: false }; segs.push(s); for (const v of [a, b]) { let l = at.get(v); if (!l) at.set(v, (l = [])); l.push(s); } };
    for (let h = 0; h < m; h++) {
      const f = TF[(h / 3) | 0], g = opp[h];
      if (g === -1) put(h, [f]);
      else if (g >= 0 && h < g) { const k = TF[(g / 3) | 0]; if (k !== f) put(h, k < f ? [k, f] : [f, k]); }
    }
    for (const g of many) put(g[0], [...new Set(g.map((h) => TF[(h / 3) | 0]))].sort((a, b) => a - b));
    const other = (s, v) => (s.a === v ? s.b : s.a), stop = new Set();
    for (const [v, l] of at) {
      if (l.length !== 2 || l[0].key !== l[1].key) { stop.add(v); continue; }
      const p = pt(V, v), d0 = unit(sub(p, pt(V, other(l[0], v)))), d1 = unit(sub(pt(V, other(l[1], v)), p));
      if (dot(d0, d1) < 0.64) stop.add(v); // a kink of more than 50 degrees
    }
    const verts = [], vid = new Map(), corner = (v) => { let i = vid.get(v); if (i === undefined) { i = verts.length; vid.set(v, i); verts.push({ id: i, p: pt(V, v), vi: v }); } return i; };
    const edges = [];
    function walk(s, v0) {
      const vi = [v0]; let v = v0;
      for (;;) {
        s.used = true; v = other(s, v); vi.push(v);
        if (stop.has(v) || v === v0) break;
        const l = at.get(v), n = l[0] === s ? l[1] : l[0];
        if (n.used) break;
        s = n;
      }
      return vi;
    }
    const make = (vi, fs) => {
      const closed = vi[0] === vi[vi.length - 1] && !stop.has(vi[0]), e = { id: edges.length, type: 'free', vi, closed, faces: fs.slice(), c: null, axis: null, r: null, vs: closed ? [] : [corner(vi[0]), corner(vi[vi.length - 1])] };
      shapeOfEdge(V, e, faces, o.tol); edges.push(e);
    };
    for (const v of [...stop].sort((a, b) => a - b)) for (const s of at.get(v)) if (!s.used) make(walk(s, v), s.faces);
    for (const s of segs) if (!s.used) make(walk(s, s.a), s.faces);
    return { edges, verts };
  }
  function shapeOfEdge(V, e, faces, tol) {
    const P = Array.from(e.vi, (i) => pt(V, i)), n = P.length, a = P[0], b = P[n - 1], L = len(sub(b, a));
    if (!e.closed && L > 0) {
      const d = mul(sub(b, a), 1 / L); let w = 0;
      for (const p of P) { const q = sub(p, a); w = Math.max(w, len(sub(q, mul(d, dot(q, d))))); }
      if (w <= tol) { e.type = 'line'; return; }
    }
    if (n < 3 || (e.closed && n < 5)) return;
    /* plane of the curve, then a circle in it */
    const c = [0, 0, 0]; for (const p of P) for (let k = 0; k < 3; k++) c[k] += p[k] / n;
    const m = [0, 0, 0, 0, 0, 0]; for (const p of P) { const [x, y, z] = sub(p, c); m[0] += x * x; m[1] += y * y; m[2] += z * z; m[3] += x * y; m[4] += y * z; m[5] += x * z; }
    let d = eig3(m)[0].vec;
    /* a flat or round face next door knows the direction better than a short arc does */
    for (const f of e.faces) { const F = faces[f], g = F && (F.type === 'plane' ? F.n : F.axis && F.type !== 'sphere' ? F.axis.d : null); if (g && P.every((p) => Math.abs(dot(sub(p, a), g)) <= 2 * tol)) { d = g; break; } }
    const [u, v] = frame(d), s = L > 0 && !e.closed ? Math.max(L, len(sub(P[n >> 1], a))) : len(sub(P[n >> 1], a)) || 1, q = circle2(P.map((p) => [dot(sub(p, c), u) / s, dot(sub(p, c), v) / s]));
    if (!q || q[2] > 1e4) return;
    const o = add(c, mul(add(mul(u, q[0]), mul(v, q[1])), s)), r = q[2] * s;
    let step = 0; for (let i = 1; i < n; i++) step += len(sub(P[i], P[i - 1])) / (n - 1);
    const lim = Math.max(tol, Math.min((0.06 * step * step) / (8 * r), 0.01 * r));
    let w = 0; for (const p of P) { const k = sub(p, o), z = dot(k, d); w = Math.max(w, Math.abs(z), Math.abs(len(sub(k, mul(d, z))) - r)); }
    if (w > lim) return;
    if (n === 3 && !e.faces.some((f) => faces[f] && faces[f].type !== 'plane' && faces[f].type !== 'free')) return; // three points always fit a circle
    let sweep = 0; for (let i = 1; i < n; i++) sweep += 2 * Math.asin(Math.min(1, len(sub(P[i], P[i - 1])) / (2 * r)));
    e.type = 'circle'; e.c = o; e.axis = tidy(d); e.r = r; e.sweep = sweep;
  }

  /* skin with known faces -> GPart. o: { fits, kind, tol, angle, name } */
  G.assemble = function (V, T, TF, o) {
    o = o || {};
    V = V instanceof Float64Array ? V : Float64Array.from(V); T = T instanceof Uint32Array ? T : Uint32Array.from(T);
    const nt = T.length / 3, nv = V.length / 3, bb = bboxOf(V), diag = Math.hypot(bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]) || 1, tol = o.tol || 4e-6 * diag;
    const nb = neighbours(T, nv);
    let nf = 0; for (let t = 0; t < nt; t++) if (TF[t] >= nf) nf = TF[t] + 1;
    let fits = o.fits;
    if (!fits) { const by = Array.from({ length: nf }, () => []); for (let t = 0; t < nt; t++) by[TF[t]].push(t); fits = by.map((l) => (l.length ? fitFace(V, T, l, tol) : null)); }
    const faces = fits.map((f, id) => Object.assign({ id, type: 'free', area: 0, c: [0, 0, 0], n: null, axis: null, r: null, sense: 1, edges: [] }, f || {}, { id }));
    let open = 0; for (const h of nb.opp) if (h === -1) open++;
    const { edges, verts } = borders(V, T, TF, faces, { tol, nb });
    /* the tip of a cone is a corner too */
    const tipped = new Set();
    for (let t = 0; t < nt; t++) {
      const f = faces[TF[t]]; if (f.type !== 'cone' || tipped.has(f.id)) continue;
      for (let i = 0; i < 3; i++) { const v = T[3 * t + i], p = pt(V, v), z = dot(sub(p, f.axis.o), f.axis.d); if (Math.abs(f.r + f.k * z) < tol && len(sub(sub(p, f.axis.o), mul(f.axis.d, z))) < tol) { tipped.add(f.id); if (!verts.some((c) => c.vi === v)) verts.push({ id: verts.length, p, vi: v }); break; } }
    }
    const g = { id: null, kind: o.kind || (open ? 'surface' : 'solid'), V, T, TF: Int32Array.from(TF), faces, edges, verts, prim: null, place: null, closed: open === 0 };
    finishEdges(g); measure(g);
    return g;
  };
  G.segment = segment;

  /* ---------- cleaning a soup ---------- */
  function dedupe(T, nv) {
    /* drop triangles that lost a corner, exact copies, and back-to-back pairs */
    const seen = new Map(), out = [], src = [];
    let gone = 0;
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t], b = T[t + 1], c = T[t + 2];
      if (a === b || b === c || c === a) continue;
      const lo = Math.min(a, b, c), hi = Math.max(a, b, c), mid = a + b + c - lo - hi, key = (lo * nv + mid) * 64 + (hi % 64), l = seen.get(key);
      let dup = false;
      if (l) for (const q of l) { const o = [out[3 * q], out[3 * q + 1], out[3 * q + 2]].sort((x, y) => x - y); if (o[0] === lo && o[1] === mid && o[2] === hi) { dup = true; gone++; break; } }
      if (dup) continue;
      const k = src.length; if (l) l.push(k); else seen.set(key, [k]);
      out.push(a, b, c); src.push(t / 3);
    }
    return { T: Uint32Array.from(out), src, gone };
  }
  /* make neighbours agree which side is out; returns shell number per triangle */
  function orient(T, opp) {
    const nt = T.length / 3, shell = new Int32Array(nt).fill(-1);
    let n = 0, turned = 0;
    for (let s = 0; s < nt; s++) {
      if (shell[s] >= 0) continue;
      const q = [s]; shell[s] = n;
      const flip = new Set(), all = [s];
      while (q.length) {
        const t = q.pop(), ft = flip.has(t);
        for (let i = 0; i < 3; i++) {
          const h = 3 * t + i, g = opp[h]; if (g < 0) continue;
          const u = (g / 3) | 0; if (shell[u] >= 0) continue;
          shell[u] = n; all.push(u); q.push(u);
          const sameWay = T[h] === T[g]; // both run a->b: one of them is inside out
          if (sameWay !== ft) flip.add(u);
        }
      }
      /* keep the side most of the shell already had */
      const f = flip.size > all.length / 2 ? all.filter((t) => !flip.has(t)) : [...flip];
      turned += f.length;
      shellFlips.push(f);
      n++;
    }
    return { shell, n, turned };
  }
  let shellFlips = [];
  function applyFlips(T, lists) { for (const l of lists) for (const t of l) { const x = T[3 * t + 1]; T[3 * t + 1] = T[3 * t + 2]; T[3 * t + 2] = x; } }

  /* On an edge shared by four or more triangles, pair the ones with material between them, then give each fan of triangles
     its own copy of the corner. Two blocks touching along a line become two clean skins. */
  function separate(V, T, nb) {
    const { opp, many } = nb;
    if (!many.length) return { V, T, opp };
    for (const g of many) {
      const h0 = g[0], a = pt(V, T[h0]), b = pt(V, T[nxt(h0)]), d = unit(sub(b, a)), [u, v] = frame(d);
      const it = g.map((h) => { const q = sub(pt(V, T[prv(h)]), a); return { h, fwd: T[h] === T[h0], ang: Math.atan2(dot(q, v), dot(q, u)) }; }).sort((x, y) => x.ang - y.ang), n = it.length;
      /* a triangle running a->b has its material on the clockwise side when seen along the edge */
      for (let i = 0; i < n; i++) if (it[i].fwd) for (let k = 1; k < n; k++) { const j = (i - k + n * 2) % n; if (!it[j].fwd && opp[it[j].h] === -2) { opp[it[i].h] = it[j].h; opp[it[j].h] = it[i].h; break; } }
      for (const q of g) if (opp[q] === -2) opp[q] = -1;
    }
    /* fans */
    const nv = V.length / 3, T2 = T.slice(), done = new Uint8Array(T.length), first = new Uint8Array(nv), extra = [];
    for (let h = 0; h < T.length; h++) {
      if (done[h]) continue;
      const v = T[h]; let id = v;
      if (first[v]) { id = nv + extra.length / 3; extra.push(V[3 * v], V[3 * v + 1], V[3 * v + 2]); }
      first[v] = 1;
      const q = [h]; done[h] = 1;
      while (q.length) {
        const k = q.pop(); T2[k] = id;
        const o1 = opp[k], o2 = opp[prv(k)];
        if (o1 >= 0) { const w = T[o1] === v ? o1 : nxt(o1); if (!done[w]) { done[w] = 1; q.push(w); } }
        if (o2 >= 0) { const w = T[o2] === v ? o2 : nxt(o2); if (!done[w]) { done[w] = 1; q.push(w); } }
      }
    }
    const V2 = new Float64Array(V.length + extra.length); V2.set(V); V2.set(extra, V.length);
    return { V: V2, T: T2, opp };
  }
  const openCount = (opp) => { let n = 0; for (const h of opp) if (h === -1) n++; return n; };

  /* open edges that have a loose corner lying on them get split there */
  function zip(V, T, opp, tol) {
    const loose = new Set(); for (let h = 0; h < T.length; h++) if (opp[h] === -1) { loose.add(T[h]); loose.add(T[nxt(h)]); }
    if (!loose.size) return null;
    const pts = [...loose], cuts = new Map(); let any = false;
    const xs = pts.slice().sort((a, b) => V[3 * a] - V[3 * b]), X = xs.map((v) => V[3 * v]);
    const lower = (x) => { let a = 0, b = X.length; while (a < b) { const m = (a + b) >> 1; if (X[m] < x) a = m + 1; else b = m; } return a; };
    for (let h = 0; h < T.length; h++) {
      if (opp[h] !== -1) continue;
      const a = pt(V, T[h]), b = pt(V, T[nxt(h)]), d = sub(b, a), L = len(d); if (!(L > 0)) continue;
      const lo = Math.min(a[0], b[0]) - tol, hi = Math.max(a[0], b[0]) + tol, on = [];
      for (let i = lower(lo); i < xs.length && X[i] <= hi; i++) { const v = xs[i]; if (v === T[h] || v === T[nxt(h)]) continue; const q = sub(pt(V, v), a), s = dot(q, d) / (L * L); if (s * L > tol && (1 - s) * L > tol && len(sub(q, mul(d, s))) <= tol) on.push([s, v]); }
      if (on.length) { any = true; const t = (h / 3) | 0; if (!cuts.has(t)) cuts.set(t, [[], [], []]); cuts.get(t)[h % 3] = on.sort((p, q) => p[0] - q[0]).map((q) => q[1]); }
    }
    if (!any) return null;
    const out = [], src = [];
    for (let t = 0; t < T.length / 3; t++) {
      const c = cuts.get(t);
      if (!c) { out.push(T[3 * t], T[3 * t + 1], T[3 * t + 2]); src.push(t); continue; }
      const ring = []; for (let i = 0; i < 3; i++) ring.push(T[3 * t + i], ...c[i]);
      fillRing(V, ring, triNormal(V, T, t)).forEach((q) => { out.push(...q); src.push(t); });
    }
    return { T: Uint32Array.from(out), src };
  }
  const triNormal = (V, T, t) => { const a = pt(V, T[3 * t]), b = pt(V, T[3 * t + 1]), c = pt(V, T[3 * t + 2]); return cross(sub(b, a), sub(c, a)); };
  /* triangles over a closed ring of points, facing n */
  function fillRing(V, ring, n) {
    n = unit(n); const u = perp(n), v = cross(n, u), P = [], S = [], m = ring.length;
    ring.forEach((i, k) => { const p = pt(V, i); P.push(dot(p, u), dot(p, v)); S.push(k, (k + 1) % m); });
    /* points that sit on a straight side make flat ears, so ears are chosen by their worst angle */
    const left = ring.map((_, i) => i), out = [], area = (a, b, c) => (P[2 * b] - P[2 * a]) * (P[2 * c + 1] - P[2 * a + 1]) - (P[2 * b + 1] - P[2 * a + 1]) * (P[2 * c] - P[2 * a]);
    while (left.length > 2) {
      let best = -1, q = -Infinity; const k = left.length;
      for (let i = 0; i < k; i++) {
        const a = left[(i + k - 1) % k], b = left[i], c = left[(i + 1) % k], ar = area(a, b, c);
        const l = Math.max((P[2 * a] - P[2 * b]) ** 2 + (P[2 * a + 1] - P[2 * b + 1]) ** 2, (P[2 * c] - P[2 * b]) ** 2 + (P[2 * c + 1] - P[2 * b + 1]) ** 2, (P[2 * a] - P[2 * c]) ** 2 + (P[2 * a + 1] - P[2 * c + 1]) ** 2);
        let s = ar / (l || 1e-300);
        if (ar > 0) for (const p of left) if (p !== a && p !== b && p !== c && area(a, b, p) >= 0 && area(b, c, p) >= 0 && area(c, a, p) >= 0) { s = -1 + s * 1e-3; break; }
        if (s > q) { q = s; best = i; }
      }
      const a = left[(best + k - 1) % k], b = left[best], c = left[(best + 1) % k];
      out.push([ring[a], ring[b], ring[c]]); left.splice(best, 1);
    }
    return out;
  }
  function fillGaps(V, T, opp, diag, mode) {
    const from = new Map(); for (let h = 0; h < T.length; h++) if (opp[h] === -1) from.set(T[nxt(h)], T[h]); // walk against the triangles, so the patch faces the right way
    const used = new Set(), add3 = [], near = []; let n = 0;
    for (const s of from.keys()) {
      if (used.has(s)) continue;
      const ring = []; let v = s;
      while (v !== undefined && !used.has(v)) { used.add(v); ring.push(v); v = from.get(v); }
      if (v !== s || ring.length < 3) continue;
      let per = 0; const nrm = [0, 0, 0];
      for (let i = 0; i < ring.length; i++) { const a = pt(V, ring[i]), b = pt(V, ring[(i + 1) % ring.length]), c = cross(a, b); per += len(sub(a, b)); for (let k = 0; k < 3; k++) nrm[k] += c[k]; }
      if (mode !== 'all' && !(per < 0.1 * diag || (ring.length === 3 && T.length > 60))) continue;
      if (ring.length > 3000) continue;
      for (const q of fillRing(V, ring, nrm)) { add3.push(...q); near.push(s); }
      n++;
    }
    const beside = (t, F) => { const v = near[t - T.length / 3]; for (let h = 0; h < T.length; h++) if (T[h] === v && opp[h] === -1) return F[(h / 3) | 0]; return 0; }; // the patch joins the face it borders
    return n ? { T: Uint32Array.from([...T, ...add3]), n, beside } : null;
  }

  /* Triangle soup to a part. o: { tol, angle, fill:'small'|'all'|'none', split:true, TF: known face id per triangle (STEP) }
     Returns a GPart of everything with .bodies (one GPart per separate solid, voids kept with their solid),
     .watertight and .notes (plain sentences about repairs). */
  G.tessellationFromTriangles = function (V, T, o) {
    o = o || {};
    V = V instanceof Float64Array ? V : Float64Array.from(V); T = T instanceof Uint32Array ? T : Uint32Array.from(T);
    if (T.length < 3) TR.fail('There are no triangles in this file.', 'Export it again from the CAD program.');
    for (let i = 0; i < V.length; i++) if (!isFinite(V[i])) TR.fail('Some points in this file aren’t numbers.', 'Export it again from the CAD program.');
    const bb = bboxOf(V), diag = Math.hypot(bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]) || 1, tol = o.tol || 1e-6 * diag, notes = [];
    const n0 = T.length / 3, map = weldMap(V, tol);
    let d = dedupe(T.map((v) => map[v]), V.length / 3), c = compact(V, d.T), F = o.TF || null;
    const follow = (src) => { if (F) { const f = F; F = Int32Array.from(src, (t) => f[t]); } };
    V = c.V; T = c.T; follow(d.src);
    if (d.gone) notes.push(d.gone + ' repeated triangle' + (d.gone > 1 ? 's' : '') + ' removed.');
    let nb = neighbours(T, V.length / 3), open = openCount(nb.opp);
    if (open && o.fill !== 'none') {
      /* corners resting on a longer edge, then pairs of corners that nearly meet, then small missing pieces */
      const was = open;
      for (let k = 0; k < 4 && open; k++) { const z = zip(V, T, nb.opp, 10 * tol); if (!z) break; T = z.T; follow(z.src); nb = neighbours(T, V.length / 3); open = openCount(nb.opp); }
      if (open) {
        const loose = new Uint8Array(V.length / 3); let shortest = Infinity;
        for (let h = 0; h < T.length; h++) if (nb.opp[h] === -1) { loose[T[h]] = loose[T[nxt(h)]] = 1; shortest = Math.min(shortest, len(sub(pt(V, T[h]), pt(V, T[nxt(h)])))); }
        const w = weldMap(V, Math.min(1e-4 * diag, 0.3 * shortest), loose), d2 = dedupe(T.map((v) => w[v]), V.length / 3), n2 = neighbours(d2.T, V.length / 3), k = openCount(n2.opp);
        if (k < open) { T = d2.T; follow(d2.src); nb = n2; open = k; }
      }
      if (open) { orientAll(); const f = fillGaps(V, T, neighbours(T, V.length / 3).opp, diag, o.fill); if (f) { T = f.T; if (F) F = Int32Array.from({ length: T.length / 3 }, (_, t) => (t < F.length ? F[t] : f.beside(t, F))); notes.push(f.n + ' small gap' + (f.n > 1 ? 's' : '') + ' filled.'); } nb = neighbours(T, V.length / 3); open = openCount(nb.opp); }
      if (open < was && !open) notes.push('Cracks between triangles closed.');
    }
    function orientAll() { shellFlips = []; const r = orient(T, neighbours(T, V.length / 3).opp); applyFlips(T, shellFlips); return r; }
    const turned = orientAll().turned;
    nb = neighbours(T, V.length / 3);
    const sep = separate(V, T, nb); V = sep.V; T = sep.T;
    nb = neighbours(T, V.length / 3);
    shellFlips = [];
    const { shell, n: ns } = orient(T, nb.opp); applyFlips(T, shellFlips);
    if (turned) notes.push('Triangles facing the wrong way were turned round.');
    open = openCount(nb.opp);
    /* shells: volume, box, closed */
    const S = Array.from({ length: ns }, () => ({ tris: [], vol: 0, open: 0, box: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] }));
    for (let t = 0; t < T.length / 3; t++) {
      const s = S[shell[t]], a = pt(V, T[3 * t]), b = pt(V, T[3 * t + 1]), e = pt(V, T[3 * t + 2]);
      s.tris.push(t); s.vol += dot(sub(a, bb.slice(0, 3)), cross(sub(b, bb.slice(0, 3)), sub(e, bb.slice(0, 3)))) / 6;
      for (const p of [a, b, e]) for (let k = 0; k < 3; k++) { s.box[k] = Math.min(s.box[k], p[k]); s.box[k + 3] = Math.max(s.box[k + 3], p[k]); }
      for (let i = 0; i < 3; i++) if (nb.opp[3 * t + i] === -1) s.open++;
    }
    const turn = (s) => { for (const t of s.tris) { const x = T[3 * t + 1]; T[3 * t + 1] = T[3 * t + 2]; T[3 * t + 2] = x; } s.vol = -s.vol; };
    /* a closed shell inside another one is a void when it was drawn inside out, otherwise its own body */
    const closed = S.filter((s) => !s.open && Math.abs(s.vol) > 1e-15 * diag ** 3).sort((a, b) => Math.abs(b.vol) - Math.abs(a.vol)), groups = [];
    for (const s of closed) {
      let host = null;
      if (s.vol < 0) { const p = pt(V, T[3 * s.tris[0]]); for (const g of groups) if (g[0].box.every((x, k) => (k < 3 ? x <= s.box[k] + tol : x >= s.box[k] - tol)) && insideShell(V, T, g[0].tris, p)) host = g; }
      if (host) host.push(s); else { if (s.vol < 0) turn(s); groups.push([s]); }
    }
    const sheets = S.filter((s) => s.open), tiny = S.length - closed.length - sheets.length;
    if (tiny) notes.push(tiny + ' piece' + (tiny > 1 ? 's' : '') + ' with no volume left out.');
    /* pieces of one open surface that only touch at corners still belong together */
    if (sheets.length) groups.push(sheets.length > 50 || o.split === false ? sheets.reduce((a, b) => { a.tris = a.tris.concat(b.tris); a.open += b.open; return a; }) : null);
    if (sheets.length && !groups[groups.length - 1]) { groups.pop(); for (const s of sheets) groups.push([s]); } else if (sheets.length) groups[groups.length - 1] = [groups[groups.length - 1]];
    if (!groups.length) TR.fail('This file’s triangles don’t enclose or cover anything.', 'Export it again from the CAD program.');
    if (o.split === false && groups.length > 1) groups.splice(0, groups.length, groups.flat());
    const bodies = groups.map((g) => {
      const tris = g.length > 1 ? g.flatMap((s) => s.tris) : g[0].tris, t2 = new Uint32Array(3 * tris.length); tris.forEach((t, i) => { t2[3 * i] = T[3 * t]; t2[3 * i + 1] = T[3 * t + 1]; t2[3 * i + 2] = T[3 * t + 2]; });
      const k = compact(V, t2);
      if (F) { // faces already known: renumber them from 0 within the body
        const id = new Map(), tf = Int32Array.from(tris, (t) => { let q = id.get(F[t]); if (q === undefined) { q = id.size; id.set(F[t], q); } return q; }), g2 = G.assemble(k.V, k.T, tf, { tol: o.noise });
        g2.source = [...id.keys()];
        return g2;
      }
      const seg = segment(k.V, k.T, { angle: o.angle, noise: o.noise });
      return G.assemble(k.V, k.T, seg.TF, { fits: seg.fits, tol: seg.noise });
    });
    const out = bodies.length === 1 ? Object.assign({}, bodies[0]) : merge(bodies);
    out.bodies = bodies; out.watertight = open === 0; out.notes = notes; out.dropped = n0 - T.length / 3;
    if (open) notes.push('The surface has ' + open + ' open edge' + (open > 1 ? 's' : '') + ', so it can’t be treated as solid.');
    return out;
  };
  /* parity of crossings along a slanted ray */
  function insideShell(V, T, tris, p) {
    const d = unit([0.5773, 0.2113, 0.7887]); let n = 0;
    for (const t of tris) {
      const a = sub(pt(V, T[3 * t]), p), b = sub(pt(V, T[3 * t + 1]), p), c = sub(pt(V, T[3 * t + 2]), p), e1 = sub(b, a), e2 = sub(c, a), h = cross(d, e2), k = dot(e1, h);
      if (k === 0) continue;
      const s = mul(a, -1), u = dot(s, h) / k, q = cross(s, e1), v = dot(d, q) / k;
      if (u >= 0 && v >= 0 && u + v <= 1 && dot(e2, q) / k > 0) n++;
    }
    return n % 2 === 1;
  }
  G.inside = (g, p) => { if (!g.allTris) Object.defineProperty(g, 'allTris', { value: Array.from({ length: g.TF.length }, (_, i) => i), enumerable: false }); return insideShell(g.V, g.T, g.allTris, p); };
  Object.assign(G._, { weldMap, compact, neighbours, dedupe, eig3, solveSmall, lsq, fitFace, fitCylinder, fitSphere, fitCone, fitTorus, fillRing, pt, nxt, prv });
})();
