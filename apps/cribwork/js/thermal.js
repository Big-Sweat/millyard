/* Cribwork heat solver: steady and transient conduction with convection, radiation to ambient, heat sources and contact conductance.
   One temperature unknown per node. Newton on the heat residual, everything in kelvin.

   Residual at a node (heat in positive):  R = Q(loads) + Q(convection, radiation at T) - K(T) T - C(T) dT/dt
   Newton matrix: K + dQ/dT terms + a0 C. Prescribed nodes keep their row in the pattern as an identity row, so the pattern
   (and its fill-reducing ordering) never changes when a temperature support switches or moves with time. */
(function () {
  'use strict';
  const TR = globalThis.TR, TH = (TR.thermal = {});
  TR.solvers = TR.solvers || {};

  /* ---------- facet shapes and quadrature (surfaces and edges) ---------- */
  const g2 = 1 / Math.sqrt(3), g3 = Math.sqrt(0.6);
  const RULE = {
    line2: [[-g2, 0, 1], [g2, 0, 1]],
    line3: [[-g3, 0, 5 / 9], [0, 0, 8 / 9], [g3, 0, 5 / 9]],
    tri3: [[1 / 6, 1 / 6, 1 / 6], [2 / 3, 1 / 6, 1 / 6], [1 / 6, 2 / 3, 1 / 6]],
    tri6: (() => { // 6 points, exact to degree 4
      const a = 0.44594849091596489, b = 0.09157621350977073, wa = 0.22338158967801147 / 2, wb = 0.10995174365532187 / 2;
      return [[a, a, wa], [1 - 2 * a, a, wa], [a, 1 - 2 * a, wa], [b, b, wb], [1 - 2 * b, b, wb], [b, 1 - 2 * b, wb]];
    })(),
    quad4: [[-g2, -g2, 1], [g2, -g2, 1], [g2, g2, 1], [-g2, g2, 1]],
    quad8: (() => { const o = [], p = [-g3, 0, g3], w = [5 / 9, 8 / 9, 5 / 9]; for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) o.push([p[i], p[j], w[i] * w[j]]); return o; })()
  };
  const NPF = { line2: 2, line3: 3, tri3: 3, tri6: 6, quad4: 4, quad8: 8 };
  /* shape functions N and their two parametric derivatives; lines ignore s */
  function facetShape(type, r, s, N, a, b) {
    switch (type) {
      case 'line2': N[0] = (1 - r) / 2; N[1] = (1 + r) / 2; a[0] = -0.5; a[1] = 0.5; b[0] = b[1] = 0; return;
      case 'line3': N[0] = (r * (r - 1)) / 2; N[1] = (r * (r + 1)) / 2; N[2] = 1 - r * r; a[0] = r - 0.5; a[1] = r + 0.5; a[2] = -2 * r; b[0] = b[1] = b[2] = 0; return;
      case 'tri3': N[0] = 1 - r - s; N[1] = r; N[2] = s; a[0] = -1; a[1] = 1; a[2] = 0; b[0] = -1; b[1] = 0; b[2] = 1; return;
      case 'tri6': {
        const t = 1 - r - s;
        N[0] = t * (2 * t - 1); N[1] = r * (2 * r - 1); N[2] = s * (2 * s - 1); N[3] = 4 * r * t; N[4] = 4 * r * s; N[5] = 4 * s * t;
        a[0] = 1 - 4 * t; a[1] = 4 * r - 1; a[2] = 0; a[3] = 4 * (t - r); a[4] = 4 * s; a[5] = -4 * s;
        b[0] = 1 - 4 * t; b[1] = 0; b[2] = 4 * s - 1; b[3] = -4 * r; b[4] = 4 * r; b[5] = 4 * (t - s); return;
      }
      case 'quad4': {
        const R = [-1, 1, 1, -1], S = [-1, -1, 1, 1];
        for (let i = 0; i < 4; i++) { N[i] = ((1 + R[i] * r) * (1 + S[i] * s)) / 4; a[i] = (R[i] * (1 + S[i] * s)) / 4; b[i] = (S[i] * (1 + R[i] * r)) / 4; }
        return;
      }
      case 'quad8': {
        const R = [-1, 1, 1, -1], S = [-1, -1, 1, 1];
        for (let i = 0; i < 4; i++) {
          const p = R[i] * r, q = S[i] * s;
          N[i] = ((1 + p) * (1 + q) * (p + q - 1)) / 4;
          a[i] = (R[i] * (1 + q) * (2 * p + q)) / 4;
          b[i] = (S[i] * (1 + p) * (2 * q + p)) / 4;
        }
        N[4] = ((1 - r * r) * (1 - s)) / 2; N[6] = ((1 - r * r) * (1 + s)) / 2; N[5] = ((1 + r) * (1 - s * s)) / 2; N[7] = ((1 - r) * (1 - s * s)) / 2;
        a[4] = -r * (1 - s); a[6] = -r * (1 + s); a[5] = (1 - s * s) / 2; a[7] = -(1 - s * s) / 2;
        b[4] = -(1 - r * r) / 2; b[6] = (1 - r * r) / 2; b[5] = -s * (1 + r); b[7] = -s * (1 - r); return;
      }
    }
  }
  TH.facetShape = facetShape;

  /* Quadrature data of a list of facets: shape values per point, weights dA and positions.
     fac(node) multiplies the length of a 2D edge (thickness, or 2 pi r when axisymmetric). */
  function quadSet(type, n, conn, X, fac) {
    const rule = RULE[type], ng = rule.length, m = NPF[type], line = type[0] === 'l';
    const N = new Float64Array(ng * m), dA = new Float64Array(n * ng), xg = new Float64Array(3 * n * ng), s = new Float64Array(8), a = new Float64Array(8), b = new Float64Array(8), Da = [], Db = [];
    rule.forEach(([r, q], g) => { facetShape(type, r, q, s, a, b); N.set(s.subarray(0, m), g * m); Da.push(a.slice(0, m)); Db.push(b.slice(0, m)); });
    for (let e = 0; e < n; e++) for (let g = 0; g < ng; g++) {
      let ux = 0, uy = 0, uz = 0, vx = 0, vy = 0, vz = 0, x = 0, y = 0, z = 0, f = 0;
      for (let i = 0; i < m; i++) {
        const q = 3 * conn[e * m + i], h = N[g * m + i];
        ux += Da[g][i] * X[q]; uy += Da[g][i] * X[q + 1]; uz += Da[g][i] * X[q + 2];
        vx += Db[g][i] * X[q]; vy += Db[g][i] * X[q + 1]; vz += Db[g][i] * X[q + 2];
        x += h * X[q]; y += h * X[q + 1]; z += h * X[q + 2];
        if (fac) f += h * fac(q / 3);
      }
      const J = line ? Math.hypot(ux, uy, uz) : Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      const k = e * ng + g;
      dA[k] = rule[g][2] * J * (fac ? f : 1); xg[3 * k] = x; xg[3 * k + 1] = y; xg[3 * k + 2] = z;
    }
    return { type, n, m, ng, N, dA, xg, conn };
  }

  /* ---------- closest point on a set of facets, for contact conductance ---------- */
  function targetSearch(sets, X) {
    let lo = [1e300, 1e300, 1e300], hi = [-1e300, -1e300, -1e300], h = 0, cnt = 0;
    const box = [];
    for (const s of sets) for (let e = 0; e < s.n; e++) {
      const b = [1e300, 1e300, 1e300, -1e300, -1e300, -1e300];
      for (let i = 0; i < s.m; i++) for (let d = 0; d < 3; d++) { const v = X[3 * s.conn[e * s.m + i] + d]; if (v < b[d]) b[d] = v; if (v > b[3 + d]) b[3 + d] = v; }
      for (let d = 0; d < 3; d++) { lo[d] = Math.min(lo[d], b[d]); hi[d] = Math.max(hi[d], b[3 + d]); }
      h += Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]); cnt++;
      box.push({ s, e, b });
    }
    h = h / Math.max(cnt, 1) || 1;
    const cells = new Map(), key = (i, j, k) => (i + 4096) + 8192 * ((j + 4096) + 8192 * (k + 4096)), cl = (v) => Math.max(-4000, Math.min(4000, Math.floor(v)));
    const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const c = Math.max(h, span / 3000);
    box.forEach((q, n) => {
      for (let i = cl((q.b[0] - lo[0]) / c); i <= cl((q.b[3] - lo[0]) / c); i++) for (let j = cl((q.b[1] - lo[1]) / c); j <= cl((q.b[4] - lo[1]) / c); j++) for (let k = cl((q.b[2] - lo[2]) / c); k <= cl((q.b[5] - lo[2]) / c); k++) {
        const w = key(i, j, k); let l = cells.get(w); if (!l) cells.set(w, (l = [])); l.push(n);
      }
    });
    const N = new Float64Array(8), a = new Float64Array(8), b = new Float64Array(8);
    /* project p on one facet: Gauss-Newton on (r,s), clamped to the facet */
    function onFacet(s, e, p) {
      const line = s.type[0] === 'l', tri = s.type[0] === 't';
      let r = tri ? 1 / 3 : 0, q = tri ? 1 / 3 : 0, d = 0;
      for (let it = 0; it < 12; it++) {
        facetShape(s.type, r, q, N, a, b);
        let ex = p[0], ey = p[1], ez = p[2], ux = 0, uy = 0, uz = 0, vx = 0, vy = 0, vz = 0;
        for (let i = 0; i < s.m; i++) { const w = 3 * s.conn[e * s.m + i]; ex -= N[i] * X[w]; ey -= N[i] * X[w + 1]; ez -= N[i] * X[w + 2]; ux += a[i] * X[w]; uy += a[i] * X[w + 1]; uz += a[i] * X[w + 2]; vx += b[i] * X[w]; vy += b[i] * X[w + 1]; vz += b[i] * X[w + 2]; }
        d = Math.hypot(ex, ey, ez);
        const uu = ux * ux + uy * uy + uz * uz, vv = vx * vx + vy * vy + vz * vz, uv = ux * vx + uy * vy + uz * vz, ue = ux * ex + uy * ey + uz * ez, ve = vx * ex + vy * ey + vz * ez;
        let dr, ds;
        if (line) { dr = ue / uu; ds = 0; } else { const D = uu * vv - uv * uv || 1e-300; dr = (ue * vv - ve * uv) / D; ds = (ve * uu - ue * uv) / D; }
        let r1 = r + dr, q1 = q + ds;
        if (tri) {
          if (r1 < 0 || q1 < 0 || r1 + q1 > 1) { // clamp to the closest edge in the facet's own metric
            const best = [Infinity, 0, 0], tryE = (r0, q0, ar, aq) => { // point r0+t*ar
              const n2 = ar * ar * uu + 2 * ar * aq * uv + aq * aq * vv, dt = ((r1 - r0) * (ar * uu + aq * uv) + (q1 - q0) * (ar * uv + aq * vv)) / n2, t = Math.max(0, Math.min(1, dt)), rr = r0 + t * ar, qq = q0 + t * aq, a1 = r1 - rr, b1 = q1 - qq, m = a1 * a1 * uu + 2 * a1 * b1 * uv + b1 * b1 * vv;
              if (m < best[0]) { best[0] = m; best[1] = rr; best[2] = qq; }
            };
            tryE(0, 0, 1, 0); tryE(0, 0, 0, 1); tryE(1, 0, -1, 1);
            r1 = best[1]; q1 = best[2];
          }
        } else { r1 = Math.max(-1, Math.min(1, r1)); q1 = line ? 0 : Math.max(-1, Math.min(1, q1)); }
        const mv = Math.abs(r1 - r) + Math.abs(q1 - q);
        r = r1; q = q1;
        if (mv < 1e-9) break;
      }
      facetShape(s.type, r, q, N, a, b);
      let ex = p[0], ey = p[1], ez = p[2];
      for (let i = 0; i < s.m; i++) { const w = 3 * s.conn[e * s.m + i]; ex -= N[i] * X[w]; ey -= N[i] * X[w + 1]; ez -= N[i] * X[w + 2]; }
      return Math.hypot(ex, ey, ez);
    }
    return function (p, reach) {
      const seen = new Set(); let best = null, dist = reach * (1 + 1e-9) + 1e-300;
      const i0 = cl((p[0] - reach - lo[0]) / c), i1 = cl((p[0] + reach - lo[0]) / c), j0 = cl((p[1] - reach - lo[1]) / c), j1 = cl((p[1] + reach - lo[1]) / c), k0 = cl((p[2] - reach - lo[2]) / c), k1 = cl((p[2] + reach - lo[2]) / c);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) for (const n of cells.get(key(i, j, k)) || []) {
        if (seen.has(n)) continue; seen.add(n);
        const q = box[n], g = q.b;
        const gap = Math.hypot(Math.max(g[0] - p[0], 0, p[0] - g[3]), Math.max(g[1] - p[1], 0, p[1] - g[4]), Math.max(g[2] - p[2], 0, p[2] - g[5]));
        if (gap > dist) continue;
        const d = onFacet(q.s, q.e, p);
        if (d < dist) { dist = d; best = { s: q.s, e: q.e, d, N: N.slice(0, q.s.m) }; }
      }
      return best;
    };
  }

  /* ---------- the model: matrices, loads, pairs ---------- */
  const num = (v) => typeof v === 'number';
  const usesTemp = (v) => !!(v && v.fn != null && /\btemp\b/.test(v.fn));
  const usesTime = (v) => !!(v && (v.tab || (v.fn != null && /\b(t|time)\b/.test(v.fn))));
  /* integral of a property table from 0 K, exact for straight lines between rows: gives an enthalpy-true specific heat over a step */
  function tabIntegral(tab, T) {
    let s = 0;
    if (T <= tab[0][0]) return tab[0][1] * (T - tab[0][0]);
    for (let i = 1; i < tab.length; i++) {
      const [t0, v0] = tab[i - 1], [t1, v1] = tab[i];
      if (T <= t1) { const v = t1 > t0 ? v0 + ((v1 - v0) * (T - t0)) / (t1 - t0) : v1; return s + ((v0 + v) / 2) * (T - t0); }
      s += ((v0 + v1) / 2) * (t1 - t0);
    }
    return s + tab[tab.length - 1][1] * (T - tab[tab.length - 1][0]);
  }

  function build(doc, geom, mesh, an) {
    const X = mesh.X, nn = mesh.nn, W = [], parts = {};
    const mats = Object.fromEntries(doc.materials.map((m) => [m.id, m]));
    const nodePart = new Int32Array(nn).fill(-1), blocks = [];
    let mu = 0, diag = 0;
    { const lo = [1e300, 1e300, 1e300], hi = [-1e300, -1e300, -1e300]; for (let i = 0; i < nn; i++) for (let d = 0; d < 3; d++) { lo[d] = Math.min(lo[d], X[3 * i + d]); hi[d] = Math.max(hi[d], X[3 * i + d]); } diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]); }
    mesh.blocks.forEach((b) => {
      const part = doc.parts.find((p) => p.id === b.part) || { id: b.part, name: b.part };
      if (!parts[b.part]) parts[b.part] = { i: Object.keys(parts).length, part };
      const pi = parts[b.part].i, E = TR.ET[b.type], mat = mats[part.mat] || doc.materials[0];
      if (!mat) TR.fail('The part “' + (part.name || b.part) + '” has no material.', 'Pick a material for it in the part’s settings.');
      const kv = num(mat.k) ? mat.k : mat.k && mat.k.tab ? Math.min(...mat.k.tab.map((r) => r[1])) : 0;
      if (!(kv > 0)) TR.fail('The material “' + mat.name + '” has no thermal conductivity.', 'Give it a conductivity above zero.');
      mu = Math.max(mu, kv);
      for (let i = 0; i < b.conn.length; i++) nodePart[b.conn[i]] = pi;
      const flat = b.flat || null, th = part.thick || 1, o = { th, off: 0, flat, T: an.set.t0, sec: E.beam && TR.mat.section ? TR.mat.section(part) : null, up: part.up };
      parts[b.part].flat = flat; parts[b.part].shell = !!E.shell; parts[b.part].th = th; parts[b.part].beam = !!E.beam; parts[b.part].mat = mat;
      blocks.push({ type: b.type, npe: E.npe, ne: b.ne, conn: b.conn, mat, o, part, kT: !num(mat.k), cT: !num(mat.cp), lump: E.order === 1 });
    });
    const plist = Object.values(parts);

    /* multiplier that turns an edge of a 2D or shell part into an area */
    const edgeFac = (q) => { const p = plist[nodePart[q]]; if (!p) return 0; if (p.flat === 'axi') return 2 * Math.PI * X[3 * q]; if (p.flat === 'pstrain') return 1; if (p.flat || p.shell) return p.th; return 0; };
    const setsOf = (pick, how) => {
      const out = [];
      for (const g of pick.facets || []) out.push(quadSet(g.type, g.n, g.conn, X, null));
      if (how !== 'facesOnly') for (const l of pick.lines || []) out.push(quadSet(l.npl === 3 ? 'line3' : 'line2', l.n, l.conn, X, how === 'length' ? null : edgeFac));
      return out;
    };
    const area = (sets) => sets.reduce((s, q) => s + q.dA.reduce((a, b) => a + b, 0), 0);

    /* loads */
    const loads = [], insul = new Set();
    for (const l of an.loads) if (!l.off && l.kind === 'insulated' && l.scope && l.scope.kind === 'face') for (const [p, i] of l.scope.items) insul.add(p + ':' + i);
    for (const l of an.loads) {
      if (l.off || l.kind === 'insulated') continue;
      let sc = l.scope;
      if (!sc) { W.push('“' + l.name + '” has nothing picked, so it was left out.'); continue; }
      if (insul.size && sc.kind === 'face' && ['convection', 'radiation', 'heatFlux'].includes(l.kind)) { const items = sc.items.filter(([p, i]) => !insul.has(p + ':' + i)); if (items.length < sc.items.length) { W.push('“' + l.name + '” was left off the faces marked as insulated.'); sc = { kind: 'face', items }; if (!items.length) continue; } }
      const pick = TR.mesh.pick(doc, geom, mesh, sc), q = { l, kind: l.kind, id: l.id };
      if (!pick.nodes.length) { W.push('“' + l.name + '” doesn’t touch any part of the mesh, so it was left out.'); continue; }
      const at = (pt) => [X[3 * pt], X[3 * pt + 1], X[3 * pt + 2]];
      if (l.kind === 'temp') { q.nodes = pick.nodes; q.at = at; }
      else if (l.kind === 'convection' || l.kind === 'radiation' || l.kind === 'heatFlux') {
        q.sets = setsOf(pick);
        q.area = area(q.sets);
        if (!(q.area > 0)) { W.push('“' + l.name + '” is on an edge with no area, so it does nothing.'); continue; }
      } else if (l.kind === 'heatFlow') {
        if (pick.elems) q.body = bodyOf(pick.elems);
        else if (pick.facets.length || pick.lines.length) { q.sets = setsOf(pick, 'length'); q.area = area(q.sets); }
        else q.nodes = pick.nodes;
      } else if (l.kind === 'heatGen') { if (!pick.elems) { W.push('“' + l.name + '” needs a body.'); continue; } q.body = bodyOf(pick.elems); }
      else continue;
      loads.push(q);
    }
    function bodyOf(elems) { // element list split by block
      const by = blocks.map(() => []), e0 = mesh.blocks.map((b) => b.e0);
      for (const e of elems) for (let b = blocks.length - 1; b >= 0; b--) if (e >= e0[b]) { by[b].push(e - e0[b]); break; }
      return by;
    }

    /* contact conductance: quadrature points of the contact side matched to the closest target facet */
    const pairs = [], links = []; // links: [partA, partB]
    for (const c of doc.connections || []) {
      if (c.off) continue;
      if (c.kind === 'beamConn') { // a rod conducts along its length
        const a = c.a && TR.mesh.pick(doc, geom, mesh, c.a), b = c.b && TR.mesh.pick(doc, geom, mesh, c.b), m = mats[c.mat] || doc.materials[0];
        if (!a || !b || !a.nodes.length || !b.nodes.length) continue;
        const cen = (p) => { const s = [0, 0, 0]; for (const q of p.nodes) for (let d = 0; d < 3; d++) s[d] += X[3 * q + d] / p.nodes.length; return s; };
        const L = TR.v3.len(TR.v3.sub(cen(a), cen(b))) || diag * 1e-3, G = (TR.mat.at(m, an.set.t0).k * Math.PI * c.r * c.r) / L;
        rodLink(a.nodes, b.nodes, G);
        links.push([nodePart[a.nodes[0]], nodePart[b.nodes[0]]]);
        continue;
      }
      if (c.kind !== 'contact' || !c.a || !c.b || (TR.contact && TR.contact.thermalPairs)) continue;
      const pa = TR.mesh.pick(doc, geom, mesh, c.a), pb = TR.mesh.pick(doc, geom, mesh, c.b);
      if (!pa.nodes.length || !pb.nodes.length) continue;
      let sa = setsOf(pa, 'length'), sb = setsOf(pb, 'length');
      /* integrate over the side with real area: a face beats an edge */
      const dimA = pa.facets.length ? 2 : pa.lines.length ? 1 : 0, dimB = pb.facets.length ? 2 : pb.lines.length ? 1 : 0;
      let src = pa, dst = sb;
      if (dimB > 0 && (dimA > dimB || !dimB)) { src = pb; dst = sa; }
      if (!dst.length) { W.push('“' + c.name + '” needs a face or an edge on one side to conduct heat.'); continue; }
      const hEl = Math.max(...pa.parts.concat(pb.parts).map((p) => (mesh.h && mesh.h[p]) || diag / 20));
      const tight = c.type === 'bonded' || c.type === 'nosep';
      const reach = c.pinball > 0 ? c.pinball : tight ? 0.5 * hEl : 0.05 * hEl;
      const hc = c.tcc > 0 ? c.tcc : (1e4 * mu) / diag, find = targetSearch(dst, X);
      let hits = 0, all = 0;
      const srcSets = src === pa ? setsOf(pa) : setsOf(pb);
      for (const s of srcSets) for (let e = 0; e < s.n; e++) for (let g = 0; g < s.ng; g++) {
        const k = e * s.ng + g; let w = s.dA[k]; if (!(w > 0)) continue; all++;
        const f = find([s.xg[3 * k], s.xg[3 * k + 1], s.xg[3 * k + 2]], reach);
        if (!f) continue; hits++;
        const nodes = new Int32Array(s.m + f.s.m), v = new Float64Array(s.m + f.s.m);
        for (let i = 0; i < s.m; i++) { nodes[i] = s.conn[e * s.m + i]; v[i] = s.N[g * s.m + i]; }
        for (let i = 0; i < f.s.m; i++) { nodes[s.m + i] = f.s.conn[f.e * f.s.m + i]; v[s.m + i] = -f.N[i]; }
        pairs.push({ nodes, v, G: w * hc, c: c.id });
      }
      if (!hits) W.push('“' + c.name + '”: the two sides are too far apart, so no heat crosses there.');
      else links.push([nodePart[pa.nodes[0]], nodePart[pb.nodes[0]]]);
    }
    function rodLink(a, b, G) { // equal share of each end, one conductance between the two averages
      const n = a.length + b.length, cap = 60, pa = a.length > cap ? a.filter((_, i) => i % Math.ceil(a.length / cap) === 0) : a, pb = b.length > cap ? b.filter((_, i) => i % Math.ceil(b.length / cap) === 0) : b;
      const nodes = new Int32Array(pa.length + pb.length), v = new Float64Array(nodes.length);
      pa.forEach((q, i) => { nodes[i] = q; v[i] = 1 / pa.length; }); pb.forEach((q, i) => { nodes[pa.length + i] = q; v[pa.length + i] = -1 / pb.length; });
      pairs.push({ nodes, v, G, c: 'rod' }); return n;
    }

    /* pattern: conduction blocks, then pairs grouped by node count */
    const elemEq = blocks.map((b) => ({ ne: b.ne, m: b.npe, eq: b.conn }));
    const byM = new Map();
    for (const p of pairs) { let g = byM.get(p.nodes.length); if (!g) byM.set(p.nodes.length, (g = [])); g.push(p); }
    const pairSets = [];
    /* the contact module matches surfaces by clipped overlap areas, which is better than points: use it when it is loaded */
    if (TR.contact && TR.contact.thermalPairs) for (const g of TR.contact.thermalPairs(doc, geom, mesh, { warnings: W })) {
      pairSets.push({ m: g.m, ne: g.ne, K: g.K, b: elemEq.length }); elemEq.push({ ne: g.ne, m: g.m, eq: g.conn });
      const seen = new Set(); for (let e = 0; e < g.ne; e++) { const a = nodePart[g.conn[e * g.m]], b = nodePart[g.conn[e * g.m + g.m - 1]], k = a + ',' + b; if (!seen.has(k)) { seen.add(k); links.push([a, b]); } }
    }
    for (const [m, list] of byM) { const eq = new Int32Array(m * list.length); list.forEach((p, i) => eq.set(p.nodes, i * m)); pairSets.push({ m, list, b: elemEq.length }); elemEq.push({ ne: list.length, m, eq }); }
    /* boundary facets get their own scatter maps so convection never needs the owning element */
    for (const q of loads) if (q.kind === 'convection' || q.kind === 'radiation') for (const s of q.sets) { s.b = elemEq.length; elemEq.push({ ne: s.n, m: s.m, eq: s.conn }); }
    const P = TR.la.pattern(nn, elemEq);

    const nonlin = blocks.some((b) => b.kT || b.cT) || loads.some((q) => q.kind === 'radiation' || ['h', 'T', 'q', 'g', 'mag'].some((k) => usesTemp(q.l[k])));
    const hTime = loads.some((q) => q.kind === 'convection' && usesTime(q.l.h));
    return { doc, mesh, X, nn, an, blocks, plist, nodePart, loads, pairs, pairSets, links, P, nonlin, hTime, W, diag, mu };
  }

  /* a component of parts joined by conduction with nothing that sets its temperature has no steady answer */
  function checkAnchored(H) {
    const n = H.plist.length, up = Array.from({ length: n }, (_, i) => i), root = (i) => (up[i] === i ? i : (up[i] = root(up[i])));
    for (const [a, b] of H.links) if (a >= 0 && b >= 0) up[root(a)] = root(b);
    const ok = new Set();
    for (const q of H.loads) {
      if (q.kind === 'temp') for (const i of q.nodes) ok.add(root(H.nodePart[i]));
      if (q.kind === 'convection' || q.kind === 'radiation') for (const s of q.sets) for (const i of s.conn) ok.add(root(H.nodePart[i]));
    }
    for (let i = 0; i < n; i++) if (!ok.has(root(i))) TR.fail('Nothing sets the temperature of “' + (H.plist[i].part.name || H.plist[i].part.id) + '”.', 'Add a temperature, convection or radiation to it, or connect it to a part that has one. For heating with no way out, use a transient thermal analysis.');
  }

  /* ---------- assembly ---------- */
  const xeOf = (X, conn, e, m, xe) => { for (let i = 0; i < m; i++) { const q = 3 * conn[e * m + i]; xe[3 * i] = X[q]; xe[3 * i + 1] = X[q + 1]; xe[3 * i + 2] = X[q + 2]; } };
  function conduction(H, A, T) {
    A.zero();
    H.blocks.forEach((b, bi) => {
      const m = b.npe, Ke = new Float64Array(m * m), xe = new Float64Array(3 * m), Te = new Float64Array(m), o = b.o;
      for (let e = 0; e < b.ne; e++) {
        xeOf(H.X, b.conn, e, m, xe);
        if (b.kT) { let s = 0; for (let i = 0; i < m; i++) s += Te[i] = T[b.conn[e * m + i]]; o.T = s / m; o.Te = Te; }
        TR.el.KT(b.type, xe, b.mat, o, Ke); A.addElem(bi, e, Ke, 1);
      }
      o.Te = null;
    });
    for (const g of H.pairSets) { const m = g.m, Ke = new Float64Array(m * m); if (g.K) { for (let e = 0; e < g.ne; e++) A.addElem(g.b, e, g.K.subarray(e * m * m, (e + 1) * m * m), 1); continue; } g.list.forEach((p, e) => { for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) Ke[i * m + j] = p.G * p.v[i] * p.v[j]; A.addElem(g.b, e, Ke, 1); }); }
  }
  const UNIT = { id: '_unit', name: 'unit', rho: 1, cp: 1, k: 1, E: 1, nu: 0, alpha: 0 };
  /* T1: temperatures now, T0: at the start of the step. Specific heat that varies is averaged over the step (true enthalpy change). */
  function capacity(H, A, T1, T0) {
    A.zero();
    H.blocks.forEach((b, bi) => {
      const m = b.npe, Ce = new Float64Array(m * m), xe = new Float64Array(3 * m), rho = b.mat.rho, tab = b.cT && b.mat.cp && b.mat.cp.tab;
      if (!(rho > 0)) TR.fail('The material “' + b.mat.name + '” has no density.', 'A transient run needs density and specific heat.');
      for (let e = 0; e < b.ne; e++) {
        xeOf(H.X, b.conn, e, m, xe);
        TR.el.CT(b.type, xe, UNIT, b.o, Ce);
        let cp = b.mat.cp;
        if (b.cT) {
          let a = 0, c = 0; for (let i = 0; i < m; i++) { a += T1[b.conn[e * m + i]] / m; c += T0[b.conn[e * m + i]] / m; }
          cp = tab ? (Math.abs(a - c) > 1e-3 ? (tabIntegral(tab, a) - tabIntegral(tab, c)) / (a - c) : TR.tab(tab, (a + c) / 2)) : TR.val(b.mat.cp, 0, 0, 0, 0, 0, (a + c) / 2);
        }
        /* linear elements: row-sum lumping, so a sudden surface change can't push temperatures outside their physical range */
        if (b.lump) for (let i = 0; i < m; i++) { let s = 0; for (let j = 0; j < m; j++) { s += Ce[i * m + j]; Ce[i * m + j] = 0; } Ce[i * m + i] = s; }
        A.addElem(bi, e, Ce, rho * cp);
      }
    });
  }
  /* heat in from loads at time t with surface temperatures T. B gets the tangent -dQ/dT when given. tot[id] = total per load */
  function sources(H, t, T, Q, B, tot) {
    Q.fill(0); if (B) B.zero();
    const X = H.X, nn = H.nn;
    for (const q of H.loads) {
      const l = q.l; let sum = 0;
      if (q.kind === 'temp') continue;
      if (q.kind === 'convection' || q.kind === 'radiation') {
        const rad = q.kind === 'radiation', tT = usesTemp(l.h) || usesTemp(l.T), hc = num(l.h) ? l.h : null, Tc = num(l.T) ? l.T : null, es = TR.sigmaSB * (l.eps || 0);
        for (const s of q.sets) {
          const m = s.m, Ke = new Float64Array(m * m);
          for (let e = 0; e < s.n; e++) {
            Ke.fill(0);
            for (let g = 0; g < s.ng; g++) {
              const k = e * s.ng + g, w = s.dA[k], x = s.xg[3 * k], y = s.xg[3 * k + 1], z = s.xg[3 * k + 2];
              let Ts = 0; for (let i = 0; i < m; i++) Ts += s.N[g * m + i] * T[s.conn[e * m + i]];
              const Ta = Tc !== null ? Tc : TR.val(l.T, t, x, y, z, null, Ts);
              let f, d;
              if (rad) { const Tp = Math.max(Ts, 0); f = es * (Ta ** 4 - Tp ** 4); d = 4 * es * Tp ** 3; }
              else {
                d = hc !== null ? hc : TR.val(l.h, t, x, y, z, null, Ts); f = d * (Ta - Ts);
                if (tT) { const dT = 1e-3 * (1 + Math.abs(Ts)), h2 = TR.val(l.h, t, x, y, z, null, Ts + dT), Ta2 = TR.val(l.T, t, x, y, z, null, Ts + dT), dd = -(h2 * (Ta2 - Ts - dT) - f) / dT; if (dd > 0.2 * d) d = dd; }
              }
              sum += w * f;
              for (let i = 0; i < m; i++) { const Ni = w * s.N[g * m + i]; Q[s.conn[e * m + i]] += Ni * f; if (B) for (let j = 0; j < m; j++) Ke[i * m + j] += Ni * d * s.N[g * m + j]; }
            }
            if (B) B.addElem(s.b, e, Ke, 1);
          }
        }
      } else if (q.kind === 'heatFlux' || (q.kind === 'heatFlow' && q.sets)) {
        const v = q.kind === 'heatFlux' ? l.q : l.Q !== undefined ? l.Q : l.mag, c = num(v) ? v : null, over = q.kind === 'heatFlow' ? 1 / q.area : 1;
        for (const s of q.sets) for (let e = 0; e < s.n; e++) for (let g = 0; g < s.ng; g++) {
          const k = e * s.ng + g; let Ts = 0;
          if (c === null) for (let i = 0; i < s.m; i++) Ts += s.N[g * s.m + i] * T[s.conn[e * s.m + i]];
          const f = over * s.dA[k] * (c !== null ? c : TR.val(v, t, s.xg[3 * k], s.xg[3 * k + 1], s.xg[3 * k + 2], null, Ts));
          sum += f; for (let i = 0; i < s.m; i++) Q[s.conn[e * s.m + i]] += f * s.N[g * s.m + i];
        }
      } else if (q.nodes) { // heat flow at points
        const v = l.Q !== undefined ? l.Q : l.mag;
        for (const i of q.nodes) { const f = TR.val(v, t, X[3 * i], X[3 * i + 1], X[3 * i + 2], null, T[i]) / q.nodes.length; Q[i] += f; sum += f; }
      } else if (q.body) {
        const flow = q.kind === 'heatFlow', v = flow ? (l.Q !== undefined ? l.Q : l.mag) : l.g;
        if (!q.vec || !num(v)) { // consistent nodal heat = (integral of N N^T) times nodal values
          q.vec = new Float64Array(nn); let vol = 0;
          H.blocks.forEach((b, bi) => {
            const m = b.npe, Ce = new Float64Array(m * m), xe = new Float64Array(3 * m), ge = new Float64Array(m);
            for (const e of q.body[bi]) {
              xeOf(X, b.conn, e, m, xe); TR.el.CT(b.type, xe, UNIT, b.o, Ce);
              for (let i = 0; i < m; i++) { const n = b.conn[e * m + i]; ge[i] = TR.val(v, t, X[3 * n], X[3 * n + 1], X[3 * n + 2], null, T[n]); }
              for (let i = 0; i < m; i++) { let s = 0; for (let j = 0; j < m; j++) { s += Ce[i * m + j] * ge[j]; vol += Ce[i * m + j]; } q.vec[b.conn[e * m + i]] += s; }
            }
          });
          if (flow) for (let i = 0; i < nn; i++) q.vec[i] /= vol || 1;
        }
        for (let i = 0; i < nn; i++) { Q[i] += q.vec[i]; sum += q.vec[i]; }
      }
      if (tot) tot[q.id] = sum;
    }
  }

  /* prescribed nodes at time t: fills T and marks owner (load index + 1) */
  function prescribe(H, t, T, own) {
    own.fill(0);
    H.loads.forEach((q, k) => { if (q.kind === 'temp') for (const i of q.nodes) { own[i] = k + 1; T[i] = TR.val(q.l.T, t, H.X[3 * i], H.X[3 * i + 1], H.X[3 * i + 2]); } });
    for (let i = 0; i < H.nn; i++) if (H.nodePart[i] < 0) own[i] = -1; // stray nodes
  }

  /* copy of A with identity rows at prescribed nodes */
  function constrain(H, A, own, out) {
    const { ptr, idx, n } = H.P; out = out || A.clone(); if (out !== A) out.a.set(A.a);
    for (let c = 0; c < n; c++) for (let k = ptr[c]; k < ptr[c + 1]; k++) { const r = idx[k]; if (own[c] || own[r]) out.a[k] = r === c ? 1 : 0; }
    return out;
  }

  /* linear solver with a kept factorization */
  function Solver(H, ctx) {
    const s = H.an.set.solver || 'auto'; let F = null, As = null, iter = s === 'iterative', own = null; const card = TR.gpu ? new TR.gpu.Card(s, (t) => H.W.push(t)) : null;
    const pick = () => { if (picked) return; picked = true; if (s !== 'auto' && s !== 'gpu') return; const est = TR.la.estimate ? TR.la.estimate(H.P) : null, bytes = est && (est.bytes || est.mem || (est.nnzL || est.nnz || 0) * 8); iter = bytes ? bytes > 1.6e9 : H.nn > 250000; }; let picked = false;
    return {
      get method() { return card && (card.on || card.used) ? 'graphics card' : iter ? 'iterative' : 'direct'; }, its: 0, facts: 0,
      async set(A, o) {
        As = constrain(H, A, o, As); own = o; if (card && (await card.take(As, { scalar: true, coords: H.X }))) { this.facts++; return; }
        this.own();
        await ctx.tick();
      },
      own() { // on the processor
        pick(); if (!iter) { F = F && F.refactor ? F.refactor(As) || F : TR.la.factor(As, { order: 'auto' }); this.facts++; }
      },
      async solve(r) {
        for (let i = 0; i < r.length; i++) if (own[i]) r[i] = 0;
        if (card && card.on) { const n0 = card.iters, x = await card.solve(r, { tol: 1e-10, tick: ctx.tick }); this.its += card.iters - n0; if (x) return x; this.own(); }
        if (!iter) return F.solve(r);
        const q = TR.la.pcg(As, r, { tol: 1e-10, maxIter: 5000, precond: 'ic' });
        this.its += q.iters || 0;
        if (!q.ok) TR.fail('The equation solver did not reach its tolerance.', 'Try the direct solver, or a mesh with better shaped elements.');
        return q.x;
      },
      free() { if (F && F.free) F.free(); if (card) card.free(); }
    };
  }

  /* temperature-averaged nodal heat flux, W/m2, volume weighted between the elements that meet at a node */
  TH.flux = function (doc, mesh, T) {
    const nn = mesh.nn, q = new Float64Array(3 * nn), w = new Float64Array(nn), X = mesh.X;
    for (const b of mesh.blocks) {
      const part = doc.parts.find((p) => p.id === b.part) || {}, mat = doc.materials.find((m) => m.id === part.mat) || doc.materials[0], E = TR.ET[b.type], m = E.npe;
      const o = { th: part.thick || 1, flat: b.flat || null, sec: E.beam && TR.mat.section ? TR.mat.section(part) : null, up: part.up, off: 0 }, xe = new Float64Array(3 * m), Te = new Float64Array(m), fe = new Float64Array(3 * m);
      for (let e = 0; e < b.ne; e++) {
        xeOf(X, b.conn, e, m, xe); let s = 0; for (let i = 0; i < m; i++) s += Te[i] = T[b.conn[e * m + i]]; o.T = s / m;
        TR.el.flux(b.type, xe, Te, mat, o, fe); const v = Math.abs(TR.el.vol(b.type, xe, o)) || 1e-30;
        for (let i = 0; i < m; i++) { const n = b.conn[e * m + i]; w[n] += v; for (let d = 0; d < 3; d++) q[3 * n + d] += v * fe[3 * i + d]; }
      }
    }
    for (let i = 0; i < nn; i++) if (w[i]) for (let d = 0; d < 3; d++) q[3 * i + d] /= w[i];
    return q;
  };

  const range = (T) => { let a = Infinity, b = -Infinity; for (const v of T) { if (v < a) a = v; if (v > b) b = v; } return [a, b]; };
  const norm = (v, own) => { let s = 0; for (let i = 0; i < v.length; i++) if (!own || !own[i]) s += v[i] * v[i]; return Math.sqrt(s); };

  /* one Newton solve at time t.
     mode: null (steady) or { a0, rate(T,out): dT/dt, theta, F0: old heat imbalance vector, T0 } */
  async function newton(H, st, t, T, step, ctx, conv, maxIt, tol) {
    const nn = H.nn, { Kc, C, B, J, Q, own, sol } = st, KT = new Float64Array(nn), rate = new Float64Array(nn), CR = new Float64Array(nn), r = new Float64Array(nn), th = step ? step.theta : 1, tot = {};
    let it = 0, ok = false, dT0 = 0, last = Infinity, slow = 0, resid = 0;
    for (; it < maxIt; it++) {
      if (it === 0 ? !st.kReady || H.blocks.some((b) => b.kT) : H.blocks.some((b) => b.kT)) { conduction(H, Kc, T); st.kReady = true; st.jKey = null; }
      if (step && (!st.cReady || H.blocks.some((b) => b.cT))) { capacity(H, C, T, step.T0); st.cReady = true; st.jKey = null; }
      const needB = H.nonlin || H.hTime || !st.bReady;
      sources(H, t, T, Q, needB ? B : null, tot); st.bReady = true; if (needB) st.jKey = null;
      TR.la.mul(Kc, T, KT);
      if (step) { step.rate(T, rate); TR.la.mul(C, rate, CR); }
      let ref = 0;
      for (let i = 0; i < nn; i++) { const f = Q[i] - KT[i], c = step ? CR[i] : 0; r[i] = th * f + (step && th < 1 ? (1 - th) * step.F0[i] : 0) - c; ref += KT[i] * KT[i] * 0 + Q[i] * Q[i] + c * c; }
      /* heat scale: boundary and source terms plus heat through prescribed nodes */
      for (let i = 0; i < nn; i++) if (own[i] > 0) ref += r[i] * r[i];
      ref = Math.sqrt(ref); resid = norm(r, own);
      conv.heat.push(ref > 0 ? resid / ref : 0);
      if (it > 0 && !H.nonlin) { ok = true; break; }
      const [lo, hi] = range(T), span = Math.max(hi - lo, 1);
      if (it > 0 && last < tol * span && (resid <= Math.max(10 * tol, 1e-6) * ref || last < 1e-9 * span)) { ok = true; break; }
      const key = step ? step.a0 + ',' + th : 'steady';
      if (st.jKey !== key || st.ownKey !== own.key) {
        J.a.set(Kc.a); J.axpy(1, B); if (step) { if (th !== 1) for (let k = 0; k < J.a.length; k++) J.a[k] *= th; J.axpy(step.a0, C); }
        await sol.set(J, own); st.jKey = key; st.ownKey = own.key;
      }
      const d = await sol.solve(r); let mx = 0, s = 1;
      for (let i = 0; i < nn; i++) mx = Math.max(mx, Math.abs(d[i]));
      if (!isFinite(mx)) TR.fail('The heat solution broke down.', 'Check that every part has a conductivity and that nothing is left without a temperature reference.');
      /* radiation is steep: never let one step more than double or halve an absolute temperature */
      if (H.nonlin) for (let i = 0; i < nn; i++) { const lim = Math.max(T[i], 30); if (d[i] > 2 * lim) s = Math.min(s, (2 * lim) / d[i]); else if (d[i] < -0.6 * lim) s = Math.min(s, (-0.6 * lim) / d[i]); }
      /* a table with a steep slope can make the iteration ping-pong; back off when the change stops shrinking */
      if (it > 2 && mx > 0.9 * last) slow++; if (slow > 2) s *= 0.5;
      for (let i = 0; i < nn; i++) T[i] += s * d[i];
      last = s * mx; if (it === 0) dT0 = last; conv.dT.push(last);
      await ctx.tick();
    }
    /* heat through prescribed nodes, from the residual there */
    const react = {}; H.loads.forEach((q) => (react[q.id] = { Q: q.kind === 'temp' ? 0 : tot[q.id] || 0 }));
    const stored = step ? CR.reduce((a, b) => a + b, 0) : 0; let fixed = 0;
    if (step && th < 1) { for (let i = 0; i < nn; i++) if (own[i] > 0) { react[H.loads[own[i] - 1].id].Q -= r[i]; fixed -= r[i]; } }
    else for (let i = 0; i < nn; i++) if (own[i] > 0) { react[H.loads[own[i] - 1].id].Q -= r[i]; fixed -= r[i]; }
    let qin = 0, qout = 0; for (const k in react) react[k].Q > 0 ? (qin += react[k].Q) : (qout -= react[k].Q);
    return { ok, it: Math.max(it, 1), react, balance: { in: qin, out: qout, stored, error: qin - qout - stored }, dT0, resid };
  }

  function start(H, ctx) {
    const st = { Kc: TR.la.matrix(H.P), C: TR.la.matrix(H.P), B: TR.la.matrix(H.P), J: TR.la.matrix(H.P), Q: new Float64Array(H.nn), own: new Int32Array(H.nn), sol: Solver(H, ctx) };
    st.own.key = 0; return st;
  }
  const time = () => (globalThis.performance ? performance.now() : Date.now()) / 1000;
  const finish = (H, an, sets, extra, t0, st, conv) => {
    const err = Math.abs(extra.balance.error), big = Math.max(extra.balance.in, extra.balance.out, Math.abs(extra.balance.stored), 1e-30);
    if (err > 0.01 * big) H.W.push('Heat in and heat out differ by ' + ((100 * err) / big).toFixed(1) + ' percent. Tighten the tolerance or refine the mesh.');
    const last = sets[sets.length - 1]; last.q = TH.flux(H.doc, H.mesh, last.T);
    st.sol.free();
    return { analysis: an.id, type: an.type, ok: extra.ok, sets, warnings: H.W, log: extra.log, stats: { eqs: H.nn, nnz: H.P.idx.length, method: st.sol.method, iters: extra.iters, factors: st.sol.facts, time: time() - t0, balance: extra.balance }, conv };
  };

  /* ---------- steady state ---------- */
  TR.solvers.thermal = async function (doc, geom, mesh, an, ctx) {
    const t0 = time(); await TR.la.ready();
    ctx.progress({ phase: 'Setting up', pct: 0.02, text: 'Building the heat equations' });
    const H = build(doc, geom, mesh, an); checkAnchored(H);
    const st = start(H, ctx), T = new Float64Array(H.nn).fill(an.set.t0 || 295.15), conv = { heat: [], dT: [] };
    prescribe(H, 1, T, st.own);
    ctx.progress({ phase: 'Solving', pct: 0.2, text: H.nn + ' unknowns, ' + st.sol.method });
    const r = await newton(H, st, 1, T, null, ctx, conv, H.nonlin ? Math.max(2, an.set.maxIt || 50) : 2, an.set.tol || 1e-4);
    if (!r.ok) H.W.push('The temperatures were still changing by ' + conv.dT[conv.dT.length - 1].toPrecision(3) + ' °C when the iteration limit was reached.');
    const [lo, hi] = range(T), log = [H.nn + ' unknowns, ' + st.sol.method + ' solver, ' + r.it + ' iterations', 'Heat in ' + r.balance.in.toPrecision(6) + ' W, heat out ' + r.balance.out.toPrecision(6) + ' W', 'Temperature ' + (lo - 273.15).toFixed(3) + ' to ' + (hi - 273.15).toFixed(3) + ' °C'];
    ctx.progress({ phase: 'Done', pct: 1, text: log[2] });
    return finish(H, an, [{ label: 'Steady state', t: 1, T, react: r.react, u: null }], { ok: r.ok, iters: r.it, balance: r.balance, log }, t0, st, conv);
  };

  /* ---------- transient ----------
     set.scheme: 'auto' (second-order backward differences, starts with backward Euler), 'be', or 'cn' with set.theta 0.5..1
     (0.5 is plain Crank-Nicolson, larger adds damping; default 0.55). */
  TR.solvers.thermalT = async function (doc, geom, mesh, an, ctx) {
    const t0 = time(); await TR.la.ready();
    ctx.progress({ phase: 'Setting up', pct: 0.01, text: 'Building the heat equations' });
    const s = an.set, H = build(doc, geom, mesh, an), nn = H.nn, st = start(H, ctx), conv = { heat: [], dT: [], dt: [] };
    const scheme = s.scheme || 'auto', theta = scheme === 'cn' ? Math.min(1, Math.max(0.5, s.theta || 0.55)) : 1;
    const T = new Float64Array(nn).fill(s.t0 || 295.15), tEnd = s.tEnd;
    if (!(tEnd > 0)) TR.fail('The end time must be above zero.', 'Set it in the analysis settings.');
    const from = an.from && ctx.results && ctx.results[an.from];
    if (from && from.sets && from.sets.length && from.sets[from.sets.length - 1].T && from.sets[from.sets.length - 1].T.length === nn) T.set(from.sets[from.sets.length - 1].T);
    const Tinit = T.slice();
    /* land on every row of a load table: that is where slopes jump */
    const marks = new Set([tEnd]);
    for (const q of H.loads) for (const k of ['T', 'h', 'q', 'Q', 'mag', 'g']) if (q.l[k] && q.l[k].tab) for (const [a] of q.l[k].tab) if (a > 1e-12 * tEnd && a < tEnd * (1 - 1e-9)) marks.add(a);
    const stops = [...marks].sort((a, b) => a - b);
    const dt0 = Math.min(s.dt > 0 ? s.dt : tEnd / 50, tEnd), dtMax = s.autoDt ? Math.max(dt0, s.dtMax > 0 ? s.dtMax : tEnd / 10) : dt0, dtMin = dt0 * 1e-4, errT = s.errT || 5e-4;
    prescribe(H, 0, T, st.own);
    const sets = [{ label: '0 s', t: 0, T: T.slice(), react: {}, u: null }], hot = [[0, range(T)[1]]], cold = [[0, range(T)[0]]];
    let t = 0, dt = dt0, si = 0, hist = [{ t: 0, T: T.slice() }], iters = 0, steps = 0, cuts = 0, res = null, eStored = 0, eIn = 0, netOld = null, F0 = null, every = 1;
    const fresh = () => { // heat imbalance right after a jump, for Crank-Nicolson
      if (theta === 1) return null;
      if (!st.kReady) { conduction(H, st.Kc, T); st.kReady = true; }
      sources(H, t + 1e-9 * dt, T, st.Q, null, null); const y = new Float64Array(nn); TR.la.mul(st.Kc, T, y); for (let i = 0; i < nn; i++) y[i] = st.Q[i] - y[i]; return y;
    };
    F0 = fresh();
    while (t < tEnd * (1 - 1e-10)) {
      const stop = stops[si]; let h = dt, hit = false;
      if (t + h >= stop - 1e-9 * dt) { h = stop - t; hit = true; } else if (s.autoDt && t + 2 * h > stop && t + h < stop) h = (stop - t) / 2;
      const t1 = hit ? stop : t + h, n = hist.length, A0 = hist[n - 1], A1 = hist[n - 2], A2 = hist[n - 3];
      const bdf = scheme === 'auto' && A1, h1 = A1 ? A0.t - A1.t : 0;
      let c0, c1, c2 = 0;
      if (bdf) { const w = h / h1; c0 = (1 + 2 * w) / ((1 + w) * h); c1 = -(1 + w) / h; c2 = (w * w) / ((1 + w) * h); } else { c0 = 1 / h; c1 = -1 / h; }
      const rate = (Tn, out) => { const a = A0.T, b = bdf ? A1.T : null; for (let i = 0; i < nn; i++) out[i] = c0 * Tn[i] + c1 * a[i] + (b ? c2 * b[i] : 0); };
      /* start from the extrapolated temperatures; the gap to the solution also measures the time error */
      const Tn = new Float64Array(nn), pred = new Float64Array(nn);
      for (let i = 0; i < nn; i++) {
        if (bdf && A2) { const a = A0.t, b = A1.t, c = A2.t; pred[i] = (A0.T[i] * (t1 - b) * (t1 - c)) / ((a - b) * (a - c)) + (A1.T[i] * (t1 - a) * (t1 - c)) / ((b - a) * (b - c)) + (A2.T[i] * (t1 - a) * (t1 - b)) / ((c - a) * (c - b)); }
        else pred[i] = A1 ? A0.T[i] + ((A0.T[i] - A1.T[i]) * h) / h1 : A0.T[i];
        Tn[i] = pred[i];
      }
      prescribe(H, t1, Tn, st.own);
      const r = await newton(H, st, t1, Tn, { a0: c0, rate, theta, F0, T0: A0.T }, ctx, conv, H.nonlin ? Math.max(3, s.maxIt || 20) : 2, s.tol || 1e-4);
      iters += r.it;
      if (!r.ok && h > dtMin && s.autoDt) { dt = h / 4; cuts++; if (cuts > 60) TR.fail('The time step had to be cut too many times.', 'Use a shorter first time step, or a coarser load change.'); continue; }
      if (!r.ok) H.W.push('The step to ' + t1.toPrecision(4) + ' s did not settle fully.');
      /* time error, relative to the temperature range seen so far */
      let grow = 2;
      if (s.autoDt) {
        let e = 0; const [lo, hi] = range(Tn), [l0, h0] = range(Tinit), span = Math.max(Math.max(hi, h0) - Math.min(lo, l0), 1);
        if (A1) {
          for (let i = 0; i < nn; i++) { const d = Tn[i] - pred[i]; e += d * d; }
          e = Math.sqrt(e / nn) / span;
          let ord = 2;
          if (bdf && A2) { const h2 = A1.t - A2.t, cb = (h * h * (h + h1) * (h + h1)) / (6 * (2 * h + h1)), cp = (h * (h + h1) * (h + h1 + h2)) / 6; e *= cb / (cb + cp); ord = 3; }
          else if (theta < 1) e *= 0.25; else e /= 2 + h1 / h;
          grow = e > 0 ? 0.85 * Math.pow(errT / e, 1 / ord) : 2;
          if (e > 4 * errT && h > dtMin && h > dt0 * 1e-3) { dt = Math.max(dtMin, h * Math.max(0.2, grow)); cuts++; continue; }
        } else grow = 1;
      }
      /* accept */
      const jump = hit && t1 < tEnd;
      t = t1; steps++; res = r; T.set(Tn); hist.push({ t, T: Tn }); if (hist.length > 3) hist.shift();
      if (jump) hist = [hist[hist.length - 1]]; // restart after a kink in a load table
      if (hit) si++;
      if (theta < 1) { if (jump) F0 = fresh(); else { sources(H, t, T, st.Q, null, null); const y = new Float64Array(nn); TR.la.mul(st.Kc, T, y); for (let i = 0; i < nn; i++) y[i] = st.Q[i] - y[i]; F0 = y; } }
      /* energy ledger: true change of stored heat, against heat in by the trapezoid rule */
      { const d = new Float64Array(nn), y = new Float64Array(nn); for (let i = 0; i < nn; i++) d[i] = Tn[i] - A0.T[i]; TR.la.mul(st.C, d, y); for (const v of y) eStored += v; }
      const net = r.balance.in - r.balance.out; eIn += (netOld === null ? net : (net + netOld) / 2) * h; netOld = jump ? null : net;
      conv.dt.push([t, h]);
      const [lo, hi] = range(T); hot.push([t, hi]); cold.push([t, lo]);
      if (steps % every === 0 || t >= tEnd * (1 - 1e-10)) sets.push({ label: +t.toPrecision(5) + ' s', t, T: Tn, react: r.react, u: null });
      if (sets.length > 400) { const lastS = sets.pop(); for (let k = sets.length - 1; k > 0; k--) if (k % 2) sets.splice(k, 1); sets.push(lastS); every *= 2; }
      if (s.autoDt) { if (jump) dt = dt0; else if (grow > 1.25 || grow < 0.95) dt = Math.min(dtMax, Math.max(dtMin, (hit ? Math.max(h, dt * 0.5) : h) * Math.min(2, Math.max(0.3, grow)))); }
      ctx.progress({ phase: 'Solving', pct: t / tEnd, text: 'Time ' + t.toPrecision(4) + ' s of ' + tEnd + ' s', series: { Hottest: hot, Coldest: cold } });
      await ctx.tick();
      if (steps > 100000) TR.fail('That run needs more than 100,000 time steps.', 'Raise the time step or shorten the run.');
    }
    const log = [nn + ' unknowns, ' + st.sol.method + ' solver', steps + ' time steps, ' + iters + ' iterations' + (cuts ? ', ' + cuts + ' steps redone' : ''), 'Heat stored ' + eStored.toPrecision(6) + ' J, net heat in ' + eIn.toPrecision(6) + ' J'];
    const out = finish(H, an, sets, { ok: true, iters, balance: theta < 1 ? { in: 0, out: 0, stored: 0, error: 0 } : res.balance, log }, t0, st, conv);
    out.stats.steps = steps; out.stats.energy = { stored: eStored, in: eIn }; out.curve = { hottest: hot, coldest: cold };
    return out;
  };
  TH.build = build;
})();
