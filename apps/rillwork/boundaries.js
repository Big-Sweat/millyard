/* Rillwork boundary add-on.
   Inside the flow: thin fans, filters and radiators placed on interior faces.
   At its edges: vents, fans, outlets with a set mass flow, swirl, wind and pulsing inlets, profiles from columns of numbers.
   On walls: sand-grain roughness and open-terrain roughness length.
   No page code here: the worker runs the physics, the page only reads the schema at the end. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const KAPPA = 0.4187,
    E_WALL = 9.793,
    CMU = 0.09,
    C4 = Math.pow(CMU, 0.25);
  const filled = v => v !== undefined && v !== null && String(v).trim() !== '';
  const num = (v, d = 0) => (filled(v) && isFinite(+v) ? +v : d);

  /* ================= columns of numbers ================= */
  const ALIAS = {
    x: ['x', 'xcoord', 'x-coordinate', 'x_coordinate'],
    y: ['y', 'ycoord', 'y-coordinate', 'y_coordinate', 'height'],
    z: ['z', 'zcoord', 'z-coordinate', 'z_coordinate'],
    r: ['r', 'radius', 'radial'],
    U: ['speed', 'velocity', 'velocity-magnitude', 'umag', 'vmag', 'normal-velocity'],
    u: ['u', 'x-velocity', 'vx', 'ux'],
    v: ['v', 'y-velocity', 'vy', 'uy'],
    w: ['w', 'z-velocity', 'vz', 'uz'],
    T: ['t', 'temp', 'temperature'],
    p: ['p', 'pressure', 'static-pressure', 'gauge-pressure'],
    k: ['k', 'tke', 'turbulent-kinetic-energy', 'turb-kinetic-energy'],
    e: ['epsilon', 'eps', 'e', 'turbulent-dissipation', 'turb-diss-rate'],
    omega: ['omega', 'specific-dissipation', 'specific-diss-rate'],
    TI: ['ti', 'intensity', 'turbulence-intensity'],
    s: ['s', 'tracer', 'scalar'],
    q: ['q', 'heat-flux', 'flux'],
    h: ['h', 'htc', 'heat-transfer-coefficient'],
  };
  // text -> {cols:[names], rows:[[numbers]]}; the first line may name the columns
  MR.readColumns = function (text) {
    const raw = String(text),
      lines = raw
        .split(/\r?\n/.test(raw.trim()) ? /\r?\n/ : /;/) // typed on one line, rows are parted by semicolons
        .map(l => l.replace(/(#|\/\/|%).*$/, '').trim())
        .filter(Boolean),
      cut = l =>
        l
          .split(/[,;\t]+|\s+/)
          .map(v => v.trim())
          .filter(v => v !== '');
    if (!lines.length) throw Error('There are no numbers in this profile.');
    let cols = null,
      at = 0;
    if (cut(lines[0].replace(/\([^)]*\)|\[[^\]]*\]/g, '')).some(v => !isFinite(+v))) {
      at = 1;
      cols = cut(lines[0].replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/"/g, '')).map(raw => {
        // one-letter names keep their case (u is a component, U is the speed); longer names do not
        if (raw === 'U' || raw === 'V') return 'U';
        const n = raw.toLowerCase();
        for (const key in ALIAS) if (ALIAS[key].includes(n)) return key;
        return raw;
      });
    }
    const rows = lines.slice(at).map((l, i) => {
      const r = cut(l).map(Number);
      if (r.some(v => !isFinite(v))) throw Error('Line ' + (i + at + 1) + ' of the profile has something that is not a number.');
      return r;
    });
    if (!rows.length) throw Error('The profile has a heading but no rows of numbers.');
    const n = rows[0].length;
    if (rows.some(r => r.length !== n)) throw Error('Every row of the profile needs the same number of columns.');
    if (!cols) {
      if (n !== 2) throw Error('Name the columns on the first line, for example: y, U, T.');
      cols = ['pos', 'U'];
    }
    if (cols.length !== n) throw Error('The profile names ' + cols.length + ' columns but each row has ' + n + '.');
    if (!cols.some(c => ['x', 'y', 'z', 'r', 'pos'].includes(c))) throw Error('The profile needs at least one position column: x, y, z or r.');
    return { cols, rows };
  };
  // returns (point, column) => value
  MR.columnInterpolator = function (tab, zoneInfo = {}) {
    const { cols, rows } = tab,
      pc = ['x', 'y', 'z', 'r', 'pos'].filter(c => cols.includes(c)),
      ix = pc.map(c => cols.indexOf(c)),
      line = (key, col) => {
        // one position: straight-line interpolation, end values held
        const L = rows.map(r => [key(r), r[col]]).sort((a, b) => a[0] - b[0]);
        return t => {
          if (t <= L[0][0]) return L[0][1];
          const n = L.length;
          if (t >= L[n - 1][0]) return L[n - 1][1];
          let a = 0,
            b = n - 1;
          while (b - a > 1) {
            const m = (a + b) >> 1;
            L[m][0] <= t ? (a = m) : (b = m);
          }
          const d = L[b][0] - L[a][0];
          return d > 0 ? L[a][1] + ((t - L[a][0]) / d) * (L[b][1] - L[a][1]) : L[b][1];
        };
      },
      cache = {};
    if (pc.length === 1) {
      const c0 = zoneInfo.centre || [0, 0, 0],
        pos = q => (pc[0] === 'pos' ? q[zoneInfo.axis || 0] : pc[0] === 'r' ? Math.hypot(q[0] - c0[0], q[1] - c0[1], q[2] - c0[2]) : q['xyz'.indexOf(pc[0])]);
      return (q, name) => (cache[name] || (cache[name] = line(r => r[ix[0]], cols.indexOf(name))))(pos(q));
    }
    const P = rows.map(r => ['x', 'y', 'z'].map(c => (cols.includes(c) ? r[cols.indexOf(c)] : 0))),
      n = P.length,
      o = [0, 1, 2].map(d => P.reduce((s, p) => s + p[d], 0) / n);
    // principal directions of the points, by power iteration on their spread
    const C = [0, 1, 2].map(i => [0, 1, 2].map(j => P.reduce((s, p) => s + (p[i] - o[i]) * (p[j] - o[j]), 0) / n)),
      eig = B => {
        let v = [0.61, 0.52, 0.59];
        for (let k = 0; k < 200; k++) {
          const w = B.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]),
            l = Math.hypot(...w);
          if (l < 1e-300) return [v, 0];
          v = w.map(q => q / l);
        }
        const w = B.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
        return [v, v[0] * w[0] + v[1] * w[1] + v[2] * w[2]];
      },
      [e1, l1] = eig(C),
      [e2, l2] = eig(C.map((r, i) => r.map((q, j) => q - l1 * e1[i] * e1[j]))),
      dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
      rel = q => [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
    if (l2 < 1e-6 * l1 || n < 3) {
      const key = new Map(rows.map((r, i) => [r, dot(rel(P[i]), e1)]));
      return (q, name) => (cache[name] || (cache[name] = line(r => key.get(r), cols.indexOf(name))))(dot(rel(q), e1));
    }
    const uv = P.map(p => [dot(rel(p), e1), dot(rel(p), e2)]),
      tri = G.Delaunator ? new G.Delaunator(Float64Array.from(uv.flat())).triangles : [];
    let last = 0;
    const weights = q => {
      const x = dot(rel(q), e1),
        y = dot(rel(q), e2);
      for (let s = 0; s < tri.length; s += 3) {
        const t = (last + s) % tri.length,
          [a, b, c] = [uv[tri[t]], uv[tri[t + 1]], uv[tri[t + 2]]],
          D = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        if (Math.abs(D) < 1e-300) continue;
        const g = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / D,
          h = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / D;
        if (g >= -1e-9 && h >= -1e-9 && g + h <= 1 + 1e-9) {
          last = t;
          return [
            [tri[t], 1 - g - h],
            [tri[t + 1], g],
            [tri[t + 2], h],
          ];
        }
      }
      // outside the points: the nearest one
      let bi = 0,
        bd = 1e300;
      uv.forEach((p, i) => {
        const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
        if (d < bd) {
          bd = d;
          bi = i;
        }
      });
      return [[bi, 1]];
    };
    return (q, name) => {
      const j = cols.indexOf(name);
      return weights(q).reduce((s, [i, w]) => s + w * rows[i][j], 0);
    };
  };

  /* ================= fan curves ================= */
  // {curve:'constant'|'poly'|'table', dp, c0..c3, table, per:'speed'|'flow'} -> (speed, area, env) => [pressure rise, slope against speed]
  MR.fanCurve = function (d) {
    const kind = d.curve || 'constant';
    if (kind === 'table') {
      const L = String(d.table || '')
        .split(/[\n;]+/)
        .map(l => (l.match(/-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) || []).map(Number))
        .filter(r => r.length >= 2)
        .map(r => [r[0], r[1]])
        .sort((a, b) => a[0] - b[0]);
      if (L.length < 2) throw Error('The fan curve needs at least two rows: flow or speed, then pressure.');
      return w => {
        const n = L.length;
        if (w <= L[0][0]) return [L[0][1], 0];
        let i = 0;
        while (i < n - 2 && w > L[i + 1][0]) i++; // past the last point the last slope carries on
        const s = (L[i + 1][1] - L[i][1]) / (L[i + 1][0] - L[i][0]);
        return [L[i][1] + s * (w - L[i][0]), s];
      };
    }
    if (kind === 'poly') {
      const c = [num(d.c0), num(d.c1), num(d.c2), num(d.c3)],
        hi = filled(d.vmax) ? +d.vmax : Infinity;
      return w => {
        if (w <= 0) return [c[0], 0];
        const x = Math.min(w, hi);
        return [c[0] + x * (c[1] + x * (c[2] + x * c[3])), w < hi ? c[1] + x * (2 * c[2] + x * 3 * c[3]) : 0];
      };
    }
    const E = MR.expr(filled(d.dp) ? d.dp : 0);
    return (w, e) => [E(e), 0];
  };

  /* ================= fans, filters and radiators on interior faces ================= */
  // chosen faces with their sign: +1 where the owner cell lies upstream of the device
  function pickFaces(S, d) {
    const m = S.m,
      g = S.g,
      per = f => (m.per || []).some(p => f >= p.start && f < p.start + p.count),
      at = (x, y, z) => ({ x, y, z, t: 0, r: Math.hypot(y, z) }),
      within = filled(d.within) ? MR.expr(d.within) : null,
      faces = [],
      sgn = [],
      [Sx, Sy, Sz] = S.pS,
      ok = f => !within || within(at(g.fx[f], g.fy[f], g.fz[f]));
    if (d.pick === 'zone') {
      const Z = m.interiorZones || (m.faceZones || []).map(q => ({ name: q.name, faces: Array.from({ length: q.count }, (_, i) => q.start + i) })),
        z = Z.find(q => q.name === d.zone);
      if (!z) throw Error('"' + (d.name || 'The device') + '" needs an interior face zone called "' + d.zone + '", but this mesh has ' + (Z.map(q => q.name).join(', ') || 'none') + '.');
      for (const f of z.faces) if (ok(f)) faces.push(f);
    } else {
      if (!filled(d.where)) throw Error('Say where "' + (d.name || 'the device') + '" sits, for example x < 0.5.');
      const E = MR.expr(d.where);
      if (d.pick === 'faces') {
        for (let f = 0; f < m.nInt; f++) if (!per(f) && E(at(g.fx[f], g.fy[f], g.fz[f])) && ok(f)) faces.push(f);
      } else {
        const inn = new Uint8Array(m.nc);
        for (let c = 0; c < m.nc; c++) inn[c] = E(at(g.cx[c], g.cy[c], g.cz[c])) ? 1 : 0;
        smoothRegion(S, inn, per);
        for (let f = 0; f < m.nInt; f++)
          if (inn[m.owner[f]] !== inn[m.neigh[f]] && !per(f) && ok(f)) {
            faces.push(f);
            sgn.push(inn[m.owner[f]] ? 1 : -1);
          }
      }
    }
    if (!faces.length) throw Error('No cell faces match the place given for "' + (d.name || 'the device') + '".');
    if (!sgn.length) {
      // no upstream side given: line every face up with the asked direction, or with the first face
      const v = [num(d.dx), num(d.dy), num(d.dz)],
        r = Math.hypot(...v) > 0 ? v : [Sx[faces[0]], Sy[faces[0]], Sz[faces[0]]];
      for (const f of faces) sgn.push(Sx[f] * r[0] + Sy[f] * r[1] + Sz[f] * r[2] >= 0 ? 1 : -1);
    }
    if (d.flip) for (let i = 0; i < sgn.length; i++) sgn[i] = -sgn[i];
    return [faces, sgn];
  }
  // On triangles and other unaligned cells the edge of a region is ragged. Trade single cells across it while that makes it smaller.
  function smoothRegion(S, inn, per) {
    const m = S.m,
      { cf, cfl } = S;
    for (let pass = 0; pass < 6; pass++) {
      let moved = 0;
      for (let c = 0; c < m.nc; c++) {
        let cut = 0,
          keep = 0;
        for (let k = cf[c]; k < cf[c + 1]; k++) {
          const f = cfl[k];
          if (f >= m.nInt || per(f)) continue;
          const o = m.owner[f] === c ? m.neigh[f] : m.owner[f];
          if (inn[o] === inn[c]) keep += S.Sm[f];
          else cut += S.Sm[f];
        }
        if (cut > 1.2 * keep && cut > 0) {
          inn[c] = 1 - inn[c];
          moved++;
        }
      }
      if (!moved) break;
    }
  }
  const jumpKey = d => JSON.stringify([d.pick, d.where, d.within, d.zone, d.flip, d.dx, d.dy, d.dz]);

  function buildJumps(S) {
    const list = Object.values(S.s_.jumps || {}).filter(d => d && (d.on === undefined || d.on));
    if (!list.length) {
      S.jf = S.ji = null;
      S.jumps = [];
      return;
    }
    const old = S.jumps || [],
      Z = list.map((d, q) => {
        const key = jumpKey(d),
          was = old.find(z => z.key === key);
        let geo = was && was.geo;
        if (!geo) {
          const [faces, sgn] = pickFaces(S, d),
            [X, Y, W] = S.pS,
            n = [0, 0, 0];
          let tot = 0;
          faces.forEach((f, i) => {
            n[0] += sgn[i] * X[f];
            n[1] += sgn[i] * Y[f];
            n[2] += sgn[i] * W[f];
            tot += Math.hypot(X[f], Y[f], W[f]);
          });
          const l = Math.hypot(...n),
            dir = l > 0 ? n.map(v => v / l) : [1, 0, 0],
            g = S.g,
            cc = [0, 0, 0],
            size = Math.pow(tot / faces.length, S.two ? 1 : 0.5);
          faces.forEach(f => {
            const s = Math.hypot(X[f], Y[f], W[f]) / tot;
            cc[0] += g.fx[f] * s;
            cc[1] += g.fy[f] * s;
            cc[2] += g.fz[f] * s;
          });
          // Flat within about a cell: then speed is measured along the device's axis, even where the faces zigzag.
          // Otherwise (a curved or closed surface) it is measured square to each face.
          let off = 0;
          for (const f of faces) off = Math.max(off, Math.abs((g.fx[f] - cc[0]) * dir[0] + (g.fy[f] - cc[1]) * dir[1] + (g.fz[f] - cc[2]) * dir[2]));
          const flat = l > 0.3 * tot && off < 1.6 * size,
            Se = Float64Array.from(faces, (f, i) => {
              const s = S.Sm[f],
                p = (sgn[i] * (X[f] * dir[0] + Y[f] * dir[1] + W[f] * dir[2])) / (Math.hypot(X[f], Y[f], W[f]) || 1e-300);
              return flat ? s * p : s;
            });
          geo = { faces: Int32Array.from(faces), sgn: Float64Array.from(sgn), Se, dir, flat, centre: cc, area: Se.reduce((a, b) => a + b, 0) };
          // A few faces may lie nearly along the flow. They can't measure its speed, so they take their neighbours'.
          if (flat) {
            const steep = [...faces.keys()].filter(i => Se[i] < 0.35 * S.Sm[faces[i]]),
              lost = new Set(steep);
            if (steep.length) {
              geo.nb = [];
              for (const i of steep) {
                const near = faces
                  .map((h, k) => [Math.hypot(g.fx[h] - g.fx[faces[i]], g.fy[h] - g.fy[faces[i]], g.fz[h] - g.fz[faces[i]]), k])
                  .filter(q => !lost.has(q[1]))
                  .sort((a, b) => a[0] - b[0])
                  .slice(0, S.two ? 2 : 4)
                  .map(q => q[1]);
                if (!near.length) throw Error('"' + (d.name || 'The device') + '" lies along the mesh lines rather than across them. Check its position.');
                geo.nb[i] = near;
              }
            }
          }
        }
        const kind = d.kind || 'fan',
          z = {
            key,
            geo,
            d,
            kind,
            name: d.name || (kind === 'fan' ? 'Fan ' : kind === 'radiator' ? 'Radiator ' : 'Filter ') + (q + 1),
            avg: kind === 'fan' && (d.avg === undefined || !!d.avg),
            flow: d.per === 'flow',
            curve: kind === 'fan' ? MR.fanCurve(d) : null,
            swirl: kind === 'fan' && !S.two && filled(d.swirl) && String(d.swirl) !== '0' ? MR.expr(d.swirl) : null,
            wm: was ? was.wm : 0,
            w: was ? was.w : new Float64Array(geo.faces.length), // speed along the device axis at each face
            q: was ? was.q : new Float64Array(geo.faces.length), // volume flux along the axis at each face
            dp: 0,
          };
        if (kind !== 'fan') {
          const perm = num(d.perm),
            t = num(d.thick, 1);
          if (perm < 0 || t < 0 || num(d.C2) < 0 || num(d.K) < 0) throw Error('Resistance values of "' + z.name + '" cannot be negative.');
          z.visc = perm > 0 ? t / perm : 0;
          z.quad = 0.5 * (num(d.C2) * t + num(d.K));
        }
        if (kind === 'radiator') {
          z.h = MR.expr(filled(d.h) ? d.h : 0);
          z.Te = MR.expr(filled(d.Text) ? d.Text : 300);
        }
        return z;
      }),
      n = Z.reduce((s, z) => s + z.geo.faces.length, 0);
    S.jumps = Z;
    S.jf = new Int32Array(n);
    S.jz = new Int16Array(n);
    S.jl = new Int32Array(n);
    S.jp = new Float64Array(n); // pressure step from owner to neighbour
    S.jk = new Float64Array(n); // how fast the step falls as the face flux rises
    S.jc = new Float64Array(n); // change of the step in the current pressure correction
    S.ji = new Int32Array(S.m.nInt).fill(-1);
    let j = 0;
    Z.forEach((z, q) =>
      z.geo.faces.forEach((f, i) => {
        if (S.ji[f] >= 0) throw Error('"' + z.name + '" and "' + Z[S.jz[S.ji[f]]].name + '" share the same cell faces. Move one of them by a cell.');
        S.jf[j] = f;
        S.jz[j] = q;
        S.jl[j] = i;
        S.ji[f] = j++;
      }),
    );
    refreshJumps(S);
    if (S.pc && !S.jf) S.pc.jump = 0;
  }
  const faceEnv = (S, f, w) => ({ x: S.g.fx[f], y: S.g.fy[f], z: S.g.fz[f], t: S.time, U: w });
  // pressure rise along the device axis and its slope, at speed w
  function law(S, z, i, w) {
    if (z.kind === 'fan') {
      if (z.avg) return [z.P + z.dP * (w - z.w[i]), z.dP];
      const a = z.flow ? z.geo.area : 1,
        [P, s] = z.curve(w * a, faceEnv(S, z.geo.faces[i], w));
      return [P, Math.min(s * a, 0)];
    }
    const f = z.geo.faces[i],
      o = S.m.owner[f],
      n = S.m.neigh[f],
      r = S.rf[f] || 0.5 * (S.rho[o] + S.rho[n]),
      a = z.visc * 0.5 * (S.mu[o] + S.mu[n]),
      b = z.quad * r;
    return [-(a * w + b * Math.abs(w) * w), -(a + 2 * b * Math.abs(w))];
  }
  function refreshFans(S) {
    for (const z of S.jumps)
      if (z.avg) {
        const a = z.flow ? z.geo.area : 1,
          [P, s] = z.curve(z.wm * a, { x: z.geo.centre[0], y: z.geo.centre[1], z: z.geo.centre[2], t: S.time, U: z.wm });
        z.P = P;
        z.dP = Math.min(s * a, 0);
      }
  }
  function refreshJumps(S) {
    refreshFans(S);
    for (let j = 0; j < S.jf.length; j++) {
      const z = S.jumps[S.jz[j]],
        i = S.jl[j],
        [P, s] = law(S, z, i, z.w[i]);
      S.jp[j] = z.geo.sgn[i] * P;
      S.jk[j] = -s / (z.geo.nb && z.geo.nb[i] ? S.Sm[S.jf[j]] : z.geo.Se[i]);
    }
  }

  const methods = {
    // face flux through a device: solves flux = A + DG * step(flux), so stiff resistances stay stable
    jumpU(j, f, A, DG) {
      const z = this.jumps[this.jz[j]],
        i = this.jl[j],
        s = z.geo.sgn[i];
      if (z.geo.nb && z.geo.nb[i]) {
        // a face lying along the flow: hold its step near its neighbours' and resist quick changes through it
        const [P, dp] = law(this, z, i, z.w[i]),
          k = -dp / this.Sm[f],
          U0 = s * z.q[i],
          U = (A + DG * (s * P + k * U0)) / (1 + DG * k);
        this.jp[j] = s * P - k * (U - U0);
        this.jk[j] = k;
        return U;
      }
      const Se = z.geo.Se[i];
      let U = s * z.w[i] * Se,
        P = 0,
        k = 0;
      for (let n = 0; n < 25; n++) {
        const [p, dp] = law(this, z, i, (s * U) / Se),
          F = U - A - DG * s * p,
          dU = F / (1 - (DG * dp) / Se);
        P = p;
        k = -dp / Se;
        U -= dU;
        if (Math.abs(dU) < 1e-12 * (Math.abs(U) + 1e-9 * Se)) break;
      }
      [P, k] = law(this, z, i, (s * U) / Se);
      this.jp[j] = s * P;
      this.jk[j] = -k / Se;
      return U;
    },
    // the pressure correction feels the device's resistance too
    jumpMat(D, a, d) {
      const { owner, neigh } = this.m;
      for (let j = 0; j < this.jf.length; j++) {
        const f = this.jf[j],
          P = owner[f],
          N = neigh[f],
          DG = (this.fw[f] * D[P] + (1 - this.fw[f]) * D[N]) * this.gD[f],
          G0 = this.rf[f] * DG,
          x = G0 - G0 / (1 + DG * this.jk[j]);
        a[this.pO[f]] += x;
        a[this.pN[f]] += x;
        d[P] -= x;
        d[N] -= x;
      }
    },
    // the step's own share of a pressure correction; the step moves with the pressure so the two stay in balance
    jumpPc(D, pc, relax) {
      const { owner, neigh } = this.m;
      for (let j = 0; j < this.jf.length; j++) {
        const f = this.jf[j],
          P = owner[f],
          N = neigh[f],
          q = (this.fw[f] * D[P] + (1 - this.fw[f]) * D[N]) * this.gD[f] * this.jk[j];
        this.jc[j] = ((pc[N] - pc[P]) * q) / (1 + q);
        this.jp[j] += relax * this.jc[j];
      }
      pc.jump = 1;
    },
    // the shared face pressure is a mean of both sides; move each side's half of the step back to where it belongs
    jumpForce(F, weighted) {
      const { owner, neigh, axi } = this.m,
        { Sx, Sy, Sz } = this.g,
        Py = this.pS[1];
      for (let j = 0; j < this.jf.length; j++) {
        const f = this.jf[j],
          P = 3 * owner[f],
          N = 3 * neigh[f],
          a = weighted ? this.fw[f] : 0.5,
          y = axi ? Py[f] : Sy[f],
          p = (1 - a) * this.jp[j],
          n = a * this.jp[j];
        F[P] -= p * Sx[f];
        F[P + 1] -= p * y;
        F[P + 2] -= p * Sz[f];
        F[N] -= n * Sx[f];
        F[N + 1] -= n * y;
        F[N + 2] -= n * Sz[f];
      }
    },
    // gradients next to a device use the pressure field with the step taken out
    jumpGrad(G, phi, gg) {
      const { owner, neigh } = this.m,
        { dx, dy, dz, fw } = this,
        [X, Y, Z] = this.pS,
        step = phi === this.pc ? this.jc : this.jp,
        scale = phi === this.pc ? 1 : phi.jump || 1;
      for (let j = 0; j < this.jf.length; j++) {
        const f = this.jf[j],
          P = 3 * owner[f],
          N = 3 * neigh[f],
          J = step[j] * scale;
        if (gg) {
          const a = -(1 - fw[f]) * J,
            b = fw[f] * J;
          G[P] += a * X[f];
          G[P + 1] += a * Y[f];
          G[P + 2] += a * Z[f];
          G[N] -= b * X[f];
          G[N + 1] -= b * Y[f];
          G[N + 2] -= b * Z[f];
        } else {
          const w = -J / (dx[f] ** 2 + dy[f] ** 2 + dz[f] ** 2);
          for (const c of [P, N]) {
            G[c] += w * dx[f];
            G[c + 1] += w * dy[f];
            G[c + 2] += w * dz[f];
          }
        }
      }
    },
    /* ---------- openings whose pressure depends on their own flow ---------- */
    // U was found with the old pressure offset; redo it with the offset that belongs to the new flow
    ventU(i, f, U, DG) {
      const z = this.vents[this.vi[i] - 1],
        S = this.Sm[f] || 1e-300,
        A = U + DG * this.vo[i];
      let o = 0,
        k = 0;
      for (let n = 0; n < 25; n++) {
        [o, k] = z.off(U / S, i, f);
        const dU = (U - A + DG * o) / (1 + (DG * k) / S);
        U -= dU;
        if (Math.abs(dU) < 1e-12 * (Math.abs(U) + 1e-9 * S)) break;
      }
      [o, k] = z.off(U / S, i, f);
      this.pb[i] += o - this.vo[i];
      this.vo[i] = o;
      this.vs[i] = k / S;
      return U;
    },
    ventMat(D, d) {
      const { nInt, owner } = this.m;
      for (const z of this.vents)
        for (let f = z.start; f < z.end; f++) {
          const i = f - nInt;
          if (this.fix[i] === 2) d[owner[f]] -= this.ventDrop(D, f, i);
        }
    },
    ventDrop(D, f, i) {
      const DG = D[this.m.owner[f]] * this.gD[f],
        G0 = this.rhob[i] * DG;
      return G0 - G0 / (1 + DG * this.vs[i]);
    },
    ventPc(D, pc, pcb) {
      for (const z of this.vents)
        for (let f = z.start; f < z.end; f++) {
          const i = f - this.m.nInt,
            c = this.m.owner[f],
            q = D[c] * this.gD[f] * this.vs[i];
          if (this.fix[i] === 2) pcb[i] = (pc[c] * q) / (1 + q);
        }
    },
    ventMd(D, pc) {
      for (const z of this.vents)
        for (let f = z.start; f < z.end; f++) {
          const i = f - this.m.nInt;
          if (this.fix[i] === 2) this.md[f] -= this.ventDrop(D, f, i) * pc[this.m.owner[f]];
        }
    },
  };
  if (MR.Solver) Object.assign(MR.Solver.prototype, methods);

  function buildVents(S) {
    const m = S.m,
      T = [];
    m.zones.forEach((z, q) => {
      const b = S.zb[q];
      if (!/^(inlet|outlet)-(vent|fan)$/.test(b.type)) return;
      const inlet = /^inlet/.test(b.type),
        fan = /fan$/.test(b.type),
        K = fan ? 0 : num(b.K),
        curve = fan ? MR.fanCurve(b) : null,
        avg = b.avg === undefined || !!b.avg;
      if (K < 0) throw Error('The loss coefficient on "' + z.name + '" cannot be negative.');
      let A = 0;
      for (let f = z.start; f < z.start + z.count; f++) A += S.Sm[f];
      const t = { name: z.name, inlet, fan, start: z.start, end: z.start + z.count, area: A, wm: 0, per: b.per === 'flow' ? A : 1 };
      // offset added to the outside pressure, and its slope, against the outward speed w
      t.off = (w, i, f) => {
        const r = S.rhob[i] || S.rho[m.owner[f]],
          dyn = 0.5 * r * w * w;
        let o = 0,
          k = 0;
        if (inlet && w < 0) {
          o -= dyn; // the outside air is at rest: pressure turns into speed
          k -= r * w;
        }
        if (K) {
          o += Math.sign(w) * K * dyn;
          k += K * r * Math.abs(w);
        }
        if (fan) {
          // the fan drives air inwards at an inlet, outwards at an outlet
          const s = inlet ? 1 : -1,
            v = -s * w, // speed in the fan's own direction
            e = { x: S.g.fx[f], y: S.g.fy[f], z: S.g.fz[f], t: S.time };
          let P, dP;
          if (avg) {
            [P, dP] = curve(t.wm * t.per, e);
            dP = Math.min(dP * t.per, 0);
            P += dP * (v - S.vw[i]);
          } else {
            [P, dP] = curve(v * t.per, e);
            dP = Math.min(dP * t.per, 0);
          }
          o += s * P;
          k += -dP;
        }
        return [o, k];
      };
      T.push(t);
    });
    S.vents = T;
    S.vi = null;
    if (!T.length) return;
    S.vi = new Uint8Array(S.nb);
    T.forEach((t, q) => {
      for (let f = t.start; f < t.end; f++) S.vi[f - m.nInt] = q + 1;
    });
    if (!S.vo) {
      S.vo = new Float64Array(S.nb);
      S.vs = new Float64Array(S.nb);
      S.vw = new Float64Array(S.nb);
    }
  }
  function refreshVents(S) {
    const m = S.m;
    for (const t of S.vents) {
      let q = 0;
      for (let f = t.start; f < t.end; f++) {
        const i = f - m.nInt,
          w = S.md[f] / ((S.rhob[i] || S.rho[m.owner[f]]) * (S.Sm[f] || 1e-300)),
          v = t.inlet ? -w : w;
        S.vw[i] = v;
        q += v * S.Sm[f];
      }
      t.wm = q / t.area;
      for (let f = t.start; f < t.end; f++) {
        const i = f - m.nInt;
        if (S.fix[i] !== 2) {
          S.vo[i] = S.vs[i] = 0;
          continue;
        }
        const [o, k] = t.off(t.inlet ? -S.vw[i] : S.vw[i], i, f);
        S.pb[i] += o;
        S.vo[i] = o;
        S.vs[i] = k / (S.Sm[f] || 1e-300);
      }
    }
  }

  /* ================= outlets with a set mass flow ================= */
  function buildOutlets(S) {
    S.outSplit = null;
    const m = S.m,
      set = [],
      free = [];
    m.zones.forEach((z, q) => {
      const b = S.zb[q];
      if (b.type === 'mass-flow-outlet') set.push({ z, E: S.ex[q] });
      else if (b.type === 'outflow') free.push({ z, w: num(b.weight, 1) });
    });
    const weighted = free.length > 1 && free.some(o => o.w !== 1);
    if (!set.length && !weighted) return;
    const scale = (z, want) => {
      const md = S.md;
      let s = 0,
        A = 0;
      for (let f = z.start; f < z.start + z.count; f++) {
        s += md[f];
        A += S.Sm[f];
      }
      const uniform = !(s > 1e-9 * Math.abs(want)); // nothing moves yet: spread it evenly
      for (let f = z.start; f < z.start + z.count; f++) md[f] = uniform ? (want * S.Sm[f]) / A : (md[f] * want) / s;
    };
    S.outSplit = inn => {
      let T = 0;
      for (const o of set) {
        const want = o.E.mdot(S.env(o.z.start));
        if (!(want >= 0)) throw Error('The mass flow on "' + o.z.name + '" must be zero or more. To let fluid in, use a mass flow inlet.');
        scale(o.z, want);
        T += want;
      }
      if (S.hasP) return;
      if (free.length) {
        if (T > inn * (1 + 1e-9)) throw Error('The outlets are set to remove ' + T.toPrecision(4) + ' kg/s but only ' + inn.toPrecision(4) + ' kg/s comes in.');
        const W = weighted ? free.reduce((s, o) => s + o.w, 0) : 0;
        let tot = 0;
        if (!weighted) for (const o of free) for (let f = o.z.start; f < o.z.start + o.z.count; f++) tot += S.md[f];
        for (const o of free) {
          let own = 0;
          if (!weighted) for (let f = o.z.start; f < o.z.start + o.z.count; f++) own += S.md[f];
          scale(o.z, (inn - T) * (weighted ? o.w / W : own / (tot || 1)));
        }
      } else if (Math.abs(T - inn) > 1e-6 * Math.max(T, inn) && !(S.comp && S.tr))
        throw Error(
          'The inlets bring in ' + inn.toPrecision(5) + ' kg/s but the outlets are set to remove ' + T.toPrecision(5) + ' kg/s. Make them match, or set one opening by pressure instead.',
        );
    };
  }

  /* ================= rough walls ================= */
  // Shift of the log law for sand-grain roughness (Cebeci and Bradshaw fit to Nikuradse's data): returns exp(kappa * shift)
  // Cs = 0.33 matches the fully rough sand-grain law (about 30 y/ks inside the logarithm) and Colebrook's pipe friction.
  MR.roughnessFactor = function (kp, Cs = 0.33) {
    if (!(kp > 2.25)) return 1;
    if (kp >= 90) return 1 + Cs * kp;
    return Math.pow((kp - 2.25) / 87.75 + Cs * kp, Math.sin(0.4258 * (Math.log(kp) - 0.811)));
  };
  function buildRough(S) {
    const m = S.m;
    let any = false,
      open = false;
    const R = S.zb.map(b => {
      if (b.type !== 'wall' || b.slip === 'slip') return null;
      const z0 = b.rough === 'terrain' ? num(b.z0) : 0,
        ks = b.rough === 'sand' ? num(b.ks) : 0;
      if (z0 < 0 || ks < 0) throw Error('Roughness cannot be negative.');
      if (!z0 && !ks) return null;
      any = true;
      if (z0) open = true;
      return { z0, ks, Cs: num(b.Cs, 0.33) };
    });
    S.rgh = S.y0 = S.kplus = null;
    if (!any || !S.turb) return;
    S.kplus = new Float64Array(S.nb);
    if (open) {
      S.y0 = new Float64Array(S.nb);
      for (let i = 0; i < S.nb; i++) if (R[S.bz[i]] && R[S.bz[i]].z0) S.y0[i] = R[S.bz[i]].z0;
    }
    const kfam = S.fam === 'ke' || S.fam === 'rng' || S.fam === 'sst';
    S.rgh = (i, c, y, nu) => {
      const r = R[S.bz[i]];
      if (!r) return E_WALL;
      const us = Math.max(kfam ? C4 * Math.sqrt(Math.max(S.k[c], 0)) : S.utau[i], 1e-12),
        yp = (y * us) / nu;
      let E;
      if (r.z0) E = (y + r.z0) / r.z0 / (S.fam === 'ke' || S.fam === 'rng' ? Math.max(yp, 11.225) : yp);
      else {
        const kp = (S.kplus[i] = (r.ks * us) / nu);
        if (kp <= 2.25) return E_WALL;
        E = Math.max(E_WALL / MR.roughnessFactor(kp, r.Cs), 1.6 / Math.max(yp, 1e-9));
      }
      if (kfam) return E;
      // SA and LES use one blended curve for the whole wall layer. Its buffer-layer terms belong to smooth walls,
      // so hand back the constant that makes the curve pass through the rough-wall log law at this height.
      const up = Math.log(Math.max(E * yp, 1.05)) / KAPPA,
        q = Math.min(KAPPA * up, 50),
        den = Math.exp(q) - 1 - q - (q * q) / 2 - (q * q * q) / 6;
      return yp > up * 1.0001 && den > 1e-12 ? den / (yp - up) : E_WALL;
    };
  }

  /* ================= inlets: swirl, wind, pulses and profiles ================= */
  function zoneInfo(S, z) {
    const g = S.g,
      c = [0, 0, 0],
      n = [0, 0, 0],
      lo = [1e300, 1e300, 1e300],
      hi = [-1e300, -1e300, -1e300],
      m = S.m;
    let A = 0;
    for (let f = z.start; f < z.start + z.count; f++) {
      const s = Math.hypot(S.pS[0][f], S.pS[1][f], S.pS[2][f]);
      A += s;
      [g.fx[f], g.fy[f], g.fz[f]].forEach((v, d) => (c[d] += v * s));
      [S.pS[0][f], S.pS[1][f], S.pS[2][f]].forEach((v, d) => (n[d] += v));
      for (let k = m.fOff[f]; k < m.fOff[f + 1]; k++)
        for (let d = 0; d < 3; d++) {
          const v = m.nodes[3 * m.fN[k] + d];
          if (v < lo[d]) lo[d] = v;
          if (v > hi[d]) hi[d] = v;
        }
    }
    const l = Math.hypot(...n) || 1,
      ext = hi.map((v, d) => v - lo[d]);
    return { centre: c.map(v => v / A), inward: n.map(v => -v / l), lo, hi, axis: ext.indexOf(Math.max(...ext)) };
  }
  // neutral surface-layer profile of Richards and Hoxey: speed, k and dissipation in balance over open ground
  MR.windProfile = function ({ Uref, zref, z0 }) {
    const us = (KAPPA * Uref) / Math.log((zref + z0) / z0);
    return {
      us,
      U: h => (us / KAPPA) * Math.log((Math.max(h, 0) + z0) / z0),
      k: () => (us * us) / Math.sqrt(CMU),
      eps: h => us ** 3 / (KAPPA * (Math.max(h, 0) + z0)),
      nut: h => KAPPA * us * (Math.max(h, 0) + z0),
    };
  };
  function buildInlets(S) {
    const m = S.m;
    S.sigE = 0;
    S.mutCap = 0;
    S.wind = null;
    S.inl = m.zones.map((z, q) => {
      const b = S.zb[q],
        o = {};
      if (filled(b.data) && (b.type === 'velocity-inlet' ? !b.mode || b.mode === 'data' || b.mode === 'normal' : b.useData === undefined || b.useData)) {
        const tab = MR.readColumns(b.data),
          info = zoneInfo(S, z),
          at = MR.columnInterpolator(tab, info);
        o.vals = {};
        for (const name of tab.cols)
          if (!['x', 'y', 'z', 'r', 'pos'].includes(name) && ALIAS[name])
            o.vals[name] = Float64Array.from({ length: z.count }, (_, k) => at([S.g.fx[z.start + k], S.g.fy[z.start + k], S.g.fz[z.start + k]], name));
      }
      if (b.type === 'velocity-inlet' && b.mode === 'wind') {
        const up = 'xyz'.indexOf(b.up || (S.two ? 'y' : 'z')),
          info = zoneInfo(S, z);
        let lowest = 1e300;
        for (let i = up; i < m.nodes.length; i += 3) lowest = Math.min(lowest, m.nodes[i]);
        const P = MR.windProfile({ Uref: num(b.Uref, 10), zref: num(b.zref, 10), z0: Math.max(num(b.z0, 0.03), 1e-9) }),
          ground = filled(b.ground) ? +b.ground : lowest;
        let v = [num(b.wx), num(b.wy), num(b.wz)];
        if (!(Math.hypot(...v) > 0)) {
          v = info.inward.slice();
          v[up] = 0;
        }
        const l = Math.hypot(...v);
        if (!(l > 0)) throw Error('Give the wind a direction on "' + z.name + '".');
        o.wind = S.wind = { P, up, ground, dir: v.map(q => q / l) };
        // eddy viscosity in open air is far above the usual ceiling: allow a few times the profile's own largest value
        let top = -1e300;
        for (let i = up; i < m.nodes.length; i += 3) top = Math.max(top, m.nodes[i]);
        S.mutCap = Math.max(S.mutCap, 1e5, (4 * P.nut(top - ground) * S.s_.material.rho) / S.s_.material.mu);
        if (S.fam === 'ke') S.sigE = KAPPA ** 2 / ((1.92 - 1.44) * Math.sqrt(CMU));
      }
      if (b.type === 'velocity-inlet' && b.mode === 'swirl') {
        if (S.two) throw Error('Swirl needs a 3D mesh. In 2D the flow has no way to turn about its axis.');
        const info = zoneInfo(S, z);
        o.swirl = { E: MR.expr(filled(b.Ut) ? b.Ut : 0), c: [0, 1, 2].map(d => (filled(b['a' + 'xyz'[d]]) ? +b['a' + 'xyz'[d]] : info.centre[d])), n: info.inward };
      }
      const A = num(b.pulseA) / 100,
        f = num(b.pulseF);
      if (A && f && /inlet/.test(b.type)) o.pulse = () => (S.tr ? 1 + A * Math.sin(2 * Math.PI * f * S.time + (num(b.pulseP) * Math.PI) / 180) : 1);
      return Object.keys(o).length ? o : null;
    });
    S.inlAny = S.inl.some(Boolean);
  }
  function inletHook(S) {
    if (!S.inlAny) return;
    const m = S.m,
      g = S.g;
    m.zones.forEach((z, q) => {
      const o = S.inl[q];
      if (!o || !/inlet/.test(S.zb[q].type)) return;
      const V = o.vals,
        e = o.pulse ? o.pulse() : 1;
      for (let f = z.start; f < z.start + z.count; f++) {
        const i = f - m.nInt,
          k = f - z.start,
          s = S.Sm[f] || 1e-300;
        if (o.wind) {
          const U = o.wind.P.U([g.fx[f], g.fy[f], g.fz[f]][o.wind.up] - o.wind.ground);
          S.ub[i] = U * o.wind.dir[0];
          S.vb[i] = U * o.wind.dir[1];
          S.wb[i] = S.two ? 0 : U * o.wind.dir[2];
        }
        if (o.swirl) {
          const { c, n } = o.swirl,
            d = [g.fx[f] - c[0], g.fy[f] - c[1], g.fz[f] - c[2]],
            a = d[0] * n[0] + d[1] * n[1] + d[2] * n[2],
            r = [d[0] - a * n[0], d[1] - a * n[1], d[2] - a * n[2]],
            R = Math.hypot(...r);
          if (R > 0) {
            const v = o.swirl.E({ ...S.env(f), r: R }) / R;
            S.ub[i] += v * (n[1] * r[2] - n[2] * r[1]);
            S.vb[i] += v * (n[2] * r[0] - n[0] * r[2]);
            S.wb[i] += v * (n[0] * r[1] - n[1] * r[0]);
          }
        }
        if (V && S.zb[q].type === 'velocity-inlet') {
          if (V.u || V.v || V.w) {
            S.ub[i] = V.u ? V.u[k] : 0;
            S.vb[i] = V.v ? V.v[k] : 0;
            S.wb[i] = V.w && !S.two ? V.w[k] : 0;
          } else if (V.U) {
            S.ub[i] = (-V.U[k] * g.Sx[f]) / s;
            S.vb[i] = (-V.U[k] * g.Sy[f]) / s;
            S.wb[i] = (-V.U[k] * g.Sz[f]) / s;
          }
        }
        if (e !== 1) {
          S.ub[i] *= e;
          S.vb[i] *= e;
          S.wb[i] *= e;
        }
      }
    });
  }
  function bcHook(S) {
    if (S.vi) refreshVents(S);
    if (!S.inlAny) return;
    const m = S.m,
      M = S.s_.material,
      en = S.s_.models.energy,
      om = S.fam === 'sst';
    m.zones.forEach((z, q) => {
      const o = S.inl[q];
      if (!o) return;
      const b = S.zb[q],
        V = o.vals;
      for (let f = z.start; f < z.start + z.count; f++) {
        const i = f - m.nInt,
          k = f - z.start,
          c = m.owner[f];
        if (o.wind && S.turb) {
          const h = [S.g.fx[f], S.g.fy[f], S.g.fz[f]][o.wind.up] - o.wind.ground,
            P = o.wind.P;
          S.kb[i] = P.k();
          S.eb[i] = om ? P.eps(h) / (CMU * P.k()) : P.eps(h);
          S.ntb[i] = P.nut(h);
        }
        if (!V) continue;
        if (b.type === 'wall') {
          if (en && V.T && b.thermal === 'temp') S.Tb[i] = V.T[k];
          if (en && V.q && b.thermal === 'flux') {
            const Gw = (S.gamb[i] * M.cp * S.gD[f]) / (S.Sm[f] || 1e-300);
            S.q[i] = V.q[k];
            S.Tb[i] = S.T[c] + (Gw > 0 ? V.q[k] / Gw : 0);
          }
          continue;
        }
        const inflow = S.kind[i] === 1 || S.md[f] < 0;
        if (V.p && S.fix[i] === 2) S.pb[i] = V.p[k] + (S.vi && S.vi[i] ? S.vo[i] : 0);
        if (!inflow) continue;
        if (V.T) S.Tb[i] = V.T[k];
        if (V.s) S.sb[i] = V.s[k];
        if (S.turb) {
          if (V.TI) S.kb[i] = Math.max(1.5 * (S.ub[i] ** 2 + S.vb[i] ** 2 + S.wb[i] ** 2) * (V.TI[k] / 100) ** 2, 1e-14);
          if (V.k) S.kb[i] = Math.max(V.k[k], 1e-14);
          if (V.e) S.eb[i] = om ? V.e[k] / (CMU * S.kb[i]) : V.e[k];
          else if (V.omega) S.eb[i] = om ? V.omega[k] : V.omega[k] * CMU * S.kb[i];
          else if (V.k || V.TI) {
            const nu = S.mub[i] / S.rhob[i] || M.mu / M.rho,
              mr = S.ex[q].mr ? S.ex[q].mr(S.env(f)) : 10;
            S.eb[i] = om ? S.kb[i] / (nu * mr) : (CMU * S.kb[i] ** 2) / (nu * mr);
          }
        }
      }
    });
  }

  // Flow that is set moving by a fan or an open end starts from rest, where the first push would fling it far too fast.
  // Give every cell at least the inertia it would have at the speed the driving pressure can produce. It only resists change, so the
  // steady answer is untouched, and it fades after the first iterations so that slow corners are free to settle.
  function drivingSpeed(S) {
    let lo = 0,
      hi = 0,
      fan = 0;
    const see = p => {
      if (isFinite(p)) {
        lo = Math.min(lo, p);
        hi = Math.max(hi, p);
      }
    };
    S.m.zones.forEach((z, q) => {
      const b = S.zb[q],
        e = S.env(z.start);
      if (['pressure-outlet', 'inlet-vent', 'outlet-vent', 'inlet-fan', 'outlet-fan'].includes(b.type)) see(S.ex[q].p(e));
      if (b.type === 'pressure-inlet') see(S.ex[q].p0(e));
      if (/-fan$/.test(b.type)) fan += Math.abs(MR.fanCurve(b)(0, e)[0]);
    });
    for (const z of S.jumps) if (z.curve) fan += Math.abs(z.curve(0, { x: 0, y: 0, z: 0, t: S.time, U: 0 })[0]);
    return Math.sqrt((2 * (hi - lo + fan)) / S.rho[0]);
  }
  // the velocity the momentum equation really carries across a face from its upstream cell
  function carriedVelocity(S, f, up) {
    const how = S.s_.methods.mom,
      out = [S.u[up], S.v[up], S.w[up]];
    if (how === 'first') return out;
    const own = up === S.m.owner[f],
      r = own ? [S.rPx[f], S.rPy[f], S.rPz[f]] : [S.rNx[f], S.rNy[f], S.rNz[f]],
      a = S.fw[f],
      P = S.m.owner[f],
      N = S.m.neigh[f];
    return out.map((v, k) => {
      const G = S.gr['uvw'[k]],
        q = S['uvw'[k]],
        h = G ? G[3 * up] * r[0] + G[3 * up + 1] * r[1] + G[3 * up + 2] * r[2] : 0;
      return how === 'central' ? v + 0.9 * (a * q[P] + (1 - a) * q[N] - v) + 0.1 * h : v + h;
    });
  }
  function startUp(S, d, bu, bv, bw) {
    const Us = drivingSpeed(S) * Math.max(0.02, Math.pow(0.95, Math.max(0, S.iter - 20))),
      V = S.g.V;
    if (!(Us > 0)) return;
    for (let c = 0; c < S.m.nc; c++) {
      const x = (S.rho[c] * V[c] * Us) / Math.pow(S.pV[c], 1 / S.D) - d[c];
      if (x > 0) {
        d[c] += x;
        bu[c] += x * S.u[c];
        bv[c] += x * S.v[c];
        bw[c] += x * S.w[c];
      }
    }
  }

  /* ================= hooks into the solver ================= */
  const NEW = {
    'mass-flow-outlet': () => ({ mdot: 1 }),
    'inlet-vent': () => ({ p: 0, K: 1, T: 300, s: 0, TI: 5, mr: 10 }),
    'outlet-vent': () => ({ p: 0, K: 1, T: 300, s: 0, TI: 5, mr: 10 }),
    'inlet-fan': () => ({ p: 0, curve: 'constant', dp: 50, c0: 50, c1: 0, c2: 0, c3: 0, table: '0 50\n5 0', per: 'speed', avg: true, T: 300, s: 0, TI: 5, mr: 10 }),
    'outlet-fan': () => ({ p: 0, curve: 'constant', dp: 50, c0: 50, c1: 0, c2: 0, c3: 0, table: '0 50\n5 0', per: 'speed', avg: true, T: 300, s: 0, TI: 5, mr: 10 }),
  };
  MR.bcText = Object.assign(MR.bcText || {}, { curve: 1, table: 1, per: 1, avg: 1, data: 1, useData: 1, up: 1, rough: 1, ground: 1, dataName: 1 });
  if (MR.KIND) Object.assign(MR.KIND, { 'mass-flow-outlet': 5, 'inlet-vent': 2, 'outlet-vent': 2, 'inlet-fan': 2, 'outlet-fan': 2 });
  if (!MR.defaultBC || !MR.defaultBC.vents) {
    const base = MR.defaultBC;
    MR.defaultBC = (type, name) => (NEW[type] ? { type, ...NEW[type]() } : base ? base(type, name) : undefined);
    MR.defaultBC.vents = true;
  }

  (MR.ext = MR.ext || []).push({
    id: 'boundaries',
    set(S) {
      buildJumps(S);
      buildVents(S);
      buildOutlets(S);
      buildRough(S);
      buildInlets(S);
    },
    init(S) {
      for (const z of S.jumps || []) {
        z.w.fill(0);
        z.q.fill(0);
        z.wm = 0;
      }
      if (S.jf) refreshJumps(S);
      if (S.wind && S.turb && S.fam !== 'les') {
        // start the turbulence from the same balance the wind arrives with
        const { P, up, ground } = S.wind,
          h = [S.g.cx, S.g.cy, S.g.cz][up];
        for (let c = 0; c < S.m.nc; c++) {
          const y = Math.max(h[c] - ground, 0);
          S.k[c] = P.k();
          S.e[c] = S.fam === 'sst' ? P.eps(y) / (CMU * P.k()) : P.eps(y);
          S.nt[c] = P.nut(y);
        }
        S.eddy(1);
        S.applyBC();
      }
      // flow that starts from rest needs a sense of scale for its turbulence
      if (S.turb && S.fam !== 'les' && (S.jf || S.vi)) {
        let dp = 0;
        for (const z of S.jumps) if (z.kind === 'fan') dp = Math.max(dp, Math.abs(z.avg ? z.P : S.jp[0]));
        for (const t of S.vents) dp = Math.max(dp, ...Array.from(S.vo.subarray(t.start - S.m.nInt, t.end - S.m.nInt), Math.abs));
        let U2 = 0;
        for (let c = 0; c < S.m.nc; c++) U2 = Math.max(U2, S.u[c] ** 2 + S.v[c] ** 2 + S.w[c] ** 2);
        const V2 = dp / S.rho[0];
        if (V2 > U2) {
          const nu = S.mu[0] / S.rho[0],
            k = 1.5 * V2 * 0.05 ** 2;
          S.k.fill(k);
          S.e.fill(S.fam === 'sst' ? k / (10 * nu) : (CMU * k * k) / (10 * nu));
          S.nt.fill(12 * nu);
          S.eddy(1);
        }
      }
    },
    inlet: inletHook,
    bc: bcHook,
    before(S) {
      if (S.jf) refreshFans(S);
    },
    momentum(S, d, bu, bv, bw) {
      if (!S.tr && (S.jf || S.vi)) startUp(S, d, bu, bv, bw);
      if (!S.jf) return;
      for (const z of S.jumps) {
        if (!z.swirl) continue;
        const { faces, sgn, dir: n, centre: c } = z.geo;
        faces.forEach((f, i) => {
          const along = sgn[i] * S.md[f],
            dn = S.md[f] >= 0 ? S.m.neigh[f] : S.m.owner[f],
            up = S.md[f] >= 0 ? S.m.owner[f] : S.m.neigh[f];
          if (along <= 0) return;
          const v = [S.g.fx[f] - c[0], S.g.fy[f] - c[1], S.g.fz[f] - c[2]],
            a = v[0] * n[0] + v[1] * n[1] + v[2] * n[2],
            r = v.map((q, k) => q - a * n[k]),
            R = Math.hypot(...r);
          if (!(R > 0)) return;
          const t = [(n[1] * r[2] - n[2] * r[1]) / R, (n[2] * r[0] - n[0] * r[2]) / R, (n[0] * r[1] - n[1] * r[0]) / R],
            carried = carriedVelocity(S, f, up),
            now = carried[0] * t[0] + carried[1] * t[1] + carried[2] * t[2],
            F = along * (z.swirl({ ...faceEnv(S, f, z.w[i]), r: R }) - now); // the blades give the air the spin it lacks
          bu[dn] += F * t[0];
          bv[dn] += F * t[1];
          bw[dn] += F * t[2];
          z.torque = (z.torque || 0) + F * R;
        });
      }
    },
    energy(S, Su) {
      if (!S.jf) return;
      const cp = S.s_.material.cp;
      for (const z of S.jumps) {
        const { faces, sgn, Se } = z.geo;
        if (z.kind === 'radiator')
          // heat goes to the air at the temperature it leaves with: q = h (Tcore - Tout), Tout = Tin + q / (mass flux cp)
          faces.forEach((f, i) => {
            const fwd = S.md[f] >= 0,
              c = fwd ? S.m.neigh[f] : S.m.owner[f],
              up = fwd ? S.m.owner[f] : S.m.neigh[f],
              g = S.gr.T,
              r = fwd ? [S.rPx[f], S.rPy[f], S.rPz[f]] : [S.rNx[f], S.rNy[f], S.rNz[f]],
              Tin = S.T[up] + (g && S.s_.methods.energy !== 'first' ? g[3 * up] * r[0] + g[3 * up + 1] * r[1] + g[3 * up + 2] * r[2] : 0), // as carried across the face
              e = faceEnv(S, f, Math.abs(z.w[i])),
              mcp = Math.abs(S.md[f]) * cp,
              hA = z.h(e) * Math.abs(Se[i]);
            if (mcp > 0) Su[c] += ((z.Te(e) - Tin) * hA) / (1 + hA / mcp) / cp / S.g.V[c];
          });
        else if (z.kind === 'fan' && S.comp)
          faces.forEach((f, i) => {
            const c = S.md[f] >= 0 ? S.m.neigh[f] : S.m.owner[f];
            Su[c] += (sgn[i] * S.jp[S.ji[f]] * z.w[i] * Se[i]) / cp / S.g.V[c]; // shaft work
          });
      }
    },
    after(S) {
      if (!S.jf) return;
      for (const z of S.jumps) {
        const { faces, sgn, Se, area } = z.geo;
        let q = 0,
          p = 0;
        faces.forEach((f, i) => {
          z.q[i] = sgn[i] * S.uf[f];
          q += z.q[i];
        });
        faces.forEach((f, i) => {
          if (!z.geo.nb || !z.geo.nb[i]) z.w[i] = z.q[i] / Se[i];
        });
        if (z.geo.nb) z.geo.nb.forEach((L, i) => (z.w[i] = L.reduce((s, k) => s + z.w[k], 0) / L.length));
        z.wm = q / area;
        z.torqueLast = z.torque || 0;
        z.torque = 0;
        faces.forEach((f, i) => (p += sgn[i] * S.jp[S.ji[f]] * Se[i]));
        z.dp = p / area;
      }
    },
    field(S, name, set) {
      if (name === 'devices') {
        const mark = new Float64Array(S.m.nc);
        (S.jumps || []).forEach((z, q) => z.geo.faces.forEach(f => (mark[S.m.owner[f]] = mark[S.m.neigh[f]] = q + 1)));
        return set(c => mark[c]);
      }
      if (name === 'roughness-plus') return set(() => 0, i => (S.kplus ? S.kplus[i] : 0));
    },
  });

  /* ================= worker commands ================= */
  MR.deviceReport = function (S) {
    const out = (S.jumps || []).map(z => {
      let m = 0;
      z.geo.faces.forEach((f, i) => (m += z.geo.sgn[i] * S.md[f]));
      return { name: z.name, kind: z.kind, area: z.geo.area, speed: z.wm, flow: z.wm * z.geo.area, mdot: m, rise: z.dp, power: z.dp * z.wm * z.geo.area, torque: z.torqueLast || 0 };
    });
    for (const t of S.vents || []) {
      let m = 0,
        p = 0;
      for (let f = t.start; f < t.end; f++) {
        m += S.md[f];
        p += S.pb[f - S.m.nInt] * S.Sm[f];
      }
      const o = { name: t.name, kind: (t.inlet ? 'inlet ' : 'outlet ') + (t.fan ? 'fan' : 'vent'), area: t.area, speed: t.wm, flow: t.wm * t.area, mdot: t.inlet ? -m : m, inside: p / t.area };
      if (t.fan) {
        const b = S.zb[S.bz[t.start - S.m.nInt]],
          e = S.env(t.start);
        o.rise = MR.fanCurve(b)(t.wm * t.per, e)[0];
        o.power = o.rise * o.flow;
      }
      out.push(o);
    }
    return out;
  };
  // plain-language warnings about these settings on this mesh
  MR.boundaryNotes = function (S) {
    const out = [];
    S.m.zones.forEach((z, q) => {
      const b = S.zb[q];
      if (b.type === 'wall' && b.rough === 'sand' && num(b.ks) > 0) {
        if (!S.turb) out.push('"' + z.name + '" is rough, but roughness only matters in turbulent flow.');
        let n = 0;
        for (let f = z.start; f < z.start + z.count; f++) if (S.Sm[f] / S.gD[f] < 0.5 * num(b.ks)) n++;
        if (n) out.push('On "' + z.name + '", ' + n + ' of ' + z.count + ' wall cells are thinner than the roughness. Use a first cell at least twice as tall as the roughness height.');
      }
    });
    for (const z of S.jumps || []) if (!z.geo.flat) out.push('"' + z.name + '" lies on a curved or closed surface, so speed is measured square to each face.');
    return out;
  };
  MR.commands = Object.assign(MR.commands || {}, {
    'devices.report': ctx => (ctx.S ? MR.deviceReport(ctx.S) : []),
    'boundaries.notes': ctx => (ctx.S ? MR.boundaryNotes(ctx.S) : []),
    // faces of each device as line segments (2D) or outlines (3D), for drawing
    'devices.outline': ctx =>
      (ctx.S && ctx.S.jumps ? ctx.S.jumps : []).map(z => {
        const m = ctx.S.m,
          pos = [];
        z.geo.faces.forEach(f => {
          const a = m.fOff[f],
            n = m.fOff[f + 1] - a;
          for (let k = 0; k < (n === 2 ? 1 : n); k++) for (const v of [m.fN[a + k], m.fN[a + ((k + 1) % n)]]) pos.push(m.nodes[3 * v], m.nodes[3 * v + 1], m.nodes[3 * v + 2]);
        });
        return { name: z.name, kind: z.kind, dir: z.geo.dir, centre: z.geo.centre, pos: Float32Array.from(pos) };
      }),
    'profile.check': (ctx, a) => {
      const t = MR.readColumns(a.text);
      return { cols: t.cols, rows: t.rows.length };
    },
  });

  /* ================= a box with a grille, heated boards and an exhaust fan ================= */
  const pieces = (stops, d) => {
    // even cells of about size d between the given stops
    const L = [...new Set(stops.map(v => +v.toPrecision(12)))].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.3 * d);
    return L.slice(1).reduce((o, v, i) => o.concat(MR.spacing(L[i], v, Math.max(2, Math.round((v - L[i]) / d))).slice(1)), [L[0]]);
  };
  const FANBOX = {
    id: 'fanbox',
    name: 'Fan-cooled box',
    group: 'Heat',
    text: 'An enclosure with an opening low on one side, one high on the other, and boards standing between them.',
    params: [
      { k: 'W', label: 'Width', val: 0.4, unit: 'm' },
      { k: 'H', label: 'Height', val: 0.2, unit: 'm' },
      { k: 'open', label: 'Opening height', val: 0.05, unit: 'm' },
      { k: 'edge', label: 'Opening to floor or lid', val: 0.02, unit: 'm' },
      { k: 'n', label: 'Number of boards', val: 3 },
      { k: 'bw', label: 'Board thickness', val: 0.012, unit: 'm' },
      { k: 'bh', label: 'Board height', val: 0.11, unit: 'm' },
      { k: 'd', label: 'Cell size', val: 0.004, unit: 'm' },
    ],
    build(p) {
      const n = Math.max(0, Math.round(p.n)),
        gap = (p.W - n * p.bw) / (n + 1);
      if (!(gap > 2 * p.d)) throw Error('The boards do not fit across the box. Use fewer or thinner boards, or a wider box.');
      if (p.bh >= p.H - 2 * p.d || p.edge + p.open > p.H) throw Error('The boards or openings are taller than the box.');
      const B = Array.from({ length: n }, (_, i) => [gap + i * (gap + p.bw), gap + i * (gap + p.bw) + p.bw]),
        xs = pieces([0, p.W, ...B.flat()], p.d),
        ys = pieces([0, p.edge, p.edge + p.open, p.bh, p.H - p.edge - p.open, p.H - p.edge, p.H].filter(v => v >= 0 && v <= p.H), p.d),
        solid = (x, y) => y < p.bh && B.some(b => x > b[0] && x < b[1]),
        e = 1e-6 * p.W;
      return MR.tensor(xs, ys, {
        mask: (x, y) => !solid(x, y),
        tag: (x, y, dir) => {
          if (dir === 'v' && x < e) return y > p.edge && y < p.edge + p.open ? 'inlet' : 'case';
          if (dir === 'v' && x > p.W - e) return y > p.H - p.edge - p.open && y < p.H - p.edge ? 'outlet' : 'case';
          return (dir === 'v' && x > e) || (y > e && y < p.H - e) ? 'boards' : 'case';
        },
      });
    },
  };

  /* ================= what appears on screen ================= */
  const F = (path, label, type, extra) => ({ path, label, type, ...extra }),
    turb = s => !['laminar', 'inviscid'].includes(s.models.visc),
    energy = s => s.models.energy || s.material.density === 'ideal-gas',
    tr = s => s.general.time === 'transient',
    d3 = (s, l, g) => !!g && g.dim === 3,
    SLOTS = ['1', '2', '3', '4'],
    slot = () => ({
      on: false,
      name: '',
      kind: 'fan',
      pick: 'between',
      where: 'x < 0.5',
      within: '',
      zone: '',
      flip: false,
      curve: 'constant',
      dp: 50,
      c0: 50,
      c1: 0,
      c2: 0,
      c3: 0,
      table: '0 50; 5 0',
      per: 'speed',
      avg: true,
      swirl: '',
      K: 2,
      perm: 0,
      thick: 0.01,
      C2: 0,
      h: 200,
      Text: 350,
    });
  if (MR.defaultSetup && !MR.defaultSetup.devices) {
    const base = MR.defaultSetup;
    MR.defaultSetup = () => ({ ...base(), jumps: Object.fromEntries(SLOTS.map(k => [k, slot()])) });
    MR.defaultSetup.devices = true;
  }
  const curveFields = (at, show) => {
    const is = (s, l, v) => show(s, l) && (at(s, l).curve || 'constant') === v,
      p = (k, label, type, extra) => [k, label, type, extra];
    return [
      p('curve', 'Fan curve', 'select', { options: [['constant', 'Constant pressure rise'], ['table', 'Table of points'], ['poly', 'Polynomial in speed']], show }),
      p('dp', 'Pressure rise', 'expr', { unit: 'Pa', show: (s, l) => is(s, l, 'constant') }),
      p('per', 'Table runs against', 'select', { options: [['speed', 'Air speed, m/s'], ['flow', 'Volume flow, m³/s']], help: 'Fan data sheets usually give flow. In 2D the flow is per metre of depth.', show: (s, l) => is(s, l, 'table') }),
      p('table', 'Points', 'text', { rows: 5, help: 'Speed or flow, then pressure in Pa. One pair per line, or part pairs with semicolons: 0 60; 2 45; 4 0', show: (s, l) => is(s, l, 'table') }),
      p('c0', 'Rise at no flow, c0', 'number', { unit: 'Pa', show: (s, l) => is(s, l, 'poly') }),
      p('c1', 'c1 × speed', 'number', { show: (s, l) => is(s, l, 'poly') }),
      p('c2', 'c2 × speed²', 'number', { show: (s, l) => is(s, l, 'poly') }),
      p('c3', 'c3 × speed³', 'number', { show: (s, l) => is(s, l, 'poly') }),
      p('avg', 'Use the average speed', 'bool', { def: true, help: 'One pressure rise for the whole fan. Turn off to let it vary across the face.', show: (s, l) => show(s, l) && (at(s, l).curve || 'constant') !== 'constant' }),
    ];
  };
  const deviceFields = SLOTS.flatMap((k, i) => {
    const at = s => (s.jumps && s.jumps[k]) || {},
      on = s => !!at(s).on,
      is = (...v) => s => on(s) && v.includes(at(s).kind),
      J = (key, label, type, extra) => F('jumps.' + k + '.' + key, label, type, extra);
    return [
      F('', 'Device ' + k, 'heading', { show: s => !i || on(s) || (s.jumps && s.jumps[SLOTS[i - 1]] && s.jumps[SLOTS[i - 1]].on) }),
      J('on', 'Use device ' + k, 'bool', { show: s => !i || on(s) || (s.jumps && s.jumps[SLOTS[i - 1]] && s.jumps[SLOTS[i - 1]].on) }),
      J('kind', 'Kind', 'select', { options: [['fan', 'Fan'], ['filter', 'Filter, screen or grille'], ['radiator', 'Radiator']], show: on }),
      J('name', 'Name', 'text', { opt: 1, show: on }),
      J('pick', 'Placed', 'select', { options: [['between', 'Where a region ends'], ['faces', 'On faces that match'], ['zone', 'On a named face zone']], show: on }),
      J('where', 'Region', 'expr', { help: 'True on the upstream side. x < 0.5 puts it at x = 0.5, pushing toward larger x.', show: s => on(s) && (at(s).pick || 'between') === 'between' }),
      J('where', 'Faces where', 'expr', { help: 'Tested at the middle of each cell face. Example: abs(x - 0.5) < 0.001', show: s => on(s) && at(s).pick === 'faces' }),
      J('zone', 'Face zone', 'text', { help: 'An interior zone from an imported mesh.', show: s => on(s) && at(s).pick === 'zone' }),
      J('within', 'Only where', 'expr', { opt: 1, help: 'Optional. Limits its size, for example y < 0.1.', show: on }),
      J('flip', 'Reverse its direction', 'bool', { show: s => on(s) && at(s).kind === 'fan' }),
      ...curveFields(at, is('fan')).map(([key, label, type, x]) => J(key, label, type, x)),
      J('swirl', 'Spin given to the air', 'text', { unit: 'm/s', opt: 1, help: 'Speed around the axis, which may use the radius r, such as 20*r.', show: (s, l, g) => is('fan')(s) && d3(s, l, g) }),
      J('K', 'Loss coefficient', 'number', { min: 0, help: 'Pressure lost as a multiple of ½ρU².', show: is('filter', 'radiator') }),
      J('perm', 'Permeability', 'number', { unit: 'm²', min: 0, help: '0 leaves viscous resistance out.', show: is('filter', 'radiator') }),
      J('thick', 'Thickness', 'number', { unit: 'm', min: 0, show: is('filter', 'radiator') }),
      J('C2', 'Inertial resistance', 'number', { unit: '1/m', min: 0, help: 'Per metre of thickness.', show: is('filter', 'radiator') }),
      J('h', 'Heat transfer coefficient', 'expr', { unit: 'W/m²·K', help: 'Based on the face area of the core.', show: s => is('radiator')(s) && energy(s) }),
      J('Text', 'Core temperature', 'expr', { unit: 'K', show: s => is('radiator')(s) && energy(s) }),
      F('', 'Turn on the energy equation under Models for the radiator to warm the air.', 'note', { show: s => is('radiator')(s) && !energy(s) }),
    ];
  });
  const inT = F('T', 'Temperature', 'expr', { unit: 'K', show: energy }),
    inS = F('s', 'Tracer', 'expr', { help: 'From 0 to 1.', show: s => s.models.scalar }),
    inTI = F('TI', 'Turbulence intensity', 'expr', { unit: '%', show: turb }),
    inMr = F('mr', 'Turbulent viscosity ratio', 'expr', { show: turb }),
    back = f => ({ ...f, label: 'Returning ' + f.label.toLowerCase() }),
    fanBC = curveFields((s, l) => l || {}, () => true).map(([key, label, type, x]) => F(key, label, type, x)),
    columns = (what, show) =>
      F('data', 'Columns of numbers', 'text', { rows: 7, opt: 1, help: 'First line names the columns, then one row per point. ' + what + ' On one line, part rows with semicolons.', show }),
    pulse = [
      F('pulseA', 'Pulse size', 'number', { unit: '%', opt: 1, min: 0, help: 'Swing above and below the set value. 0 is steady.', show: tr }),
      F('pulseF', 'Pulses per second', 'number', { unit: 'Hz', opt: 1, min: 0, show: (s, l) => tr(s) && +l.pulseA > 0 }),
    ],
    isWind = (s, l) => l.mode === 'wind',
    isSwirl = (s, l) => l.mode === 'swirl';
  const BC = {
    'velocity-inlet': [
      F('Uref', 'Wind speed', 'number', { unit: 'm/s', def: 10, show: isWind }),
      F('zref', 'Measured at height', 'number', { unit: 'm', def: 10, min: 0, show: isWind }),
      F('z0', 'Roughness length', 'number', { unit: 'm', def: 0.03, min: 0, help: 'Open sea 0.0002, grass 0.03, farmland 0.1, suburbs 0.5, city 1 or more.', show: isWind }),
      F('up', 'Height runs along', 'select', { options: [['y', 'y'], ['z', 'z'], ['x', 'x']], def: 'y', show: isWind }),
      F('wx', 'Wind direction x', 'number', { opt: 1, help: 'Leave all three empty to blow straight in. A lid above open ground needs the direction.', show: isWind }),
      F('wy', 'Wind direction y', 'number', { opt: 1, show: isWind }),
      F('wz', 'Wind direction z', 'number', { opt: 1, show: (s, l, g) => isWind(s, l) && d3(s, l, g) }),
      F('', 'Speed, k and dissipation arrive in balance, so the wind keeps its shape over open ground. Give the ground the same roughness length, and set the top as a second inlet with the same wind.', 'note', { show: isWind }),
      F('Ut', 'Speed around the axis', 'text', { unit: 'm/s', help: 'May use the distance from the axis, r. Example: 20*r', show: isSwirl }),
      F('ax', 'Axis point x', 'number', { unit: 'm', opt: 1, show: isSwirl }),
      F('ay', 'Axis point y', 'number', { unit: 'm', opt: 1, show: isSwirl }),
      F('az', 'Axis point z', 'number', { unit: 'm', opt: 1, help: 'Leave empty to use the middle of the inlet.', show: isSwirl }),
      F('', 'Swirl needs a 3D mesh.', 'note', { show: (s, l, g) => isSwirl(s, l) && !d3(s, l, g) }),
      columns('Example heading: y, speed, temperature. It knows x y z r, speed, u v w, temperature, k, epsilon, omega, intensity and tracer.', (s, l) => l.mode === 'data'),
      ...pulse,
    ],
    'mass-flow-inlet': pulse,
    'pressure-outlet': [columns('Example heading: y, pressure, temperature.')],
    'mass-flow-outlet': [
      F('mdot', 'Mass flow out', 'expr', { unit: 'kg/s', min: 0, help: 'In 2D, per metre of depth. For axisymmetric cases, the whole circle.' }),
      F('', 'Pressure settles to whatever it takes. At least one other opening must be free to make up the balance.', 'note'),
    ],
    outflow: [F('weight', 'Share of the flow', 'number', { min: 0, help: 'With several outflow boundaries, each takes its share of the total. All 1 leaves the split to the flow.' })],
    'inlet-vent': [
      F('p', 'Outside pressure', 'expr', { unit: 'Pa', help: 'Of the still air outside, above the operating pressure.' }),
      F('K', 'Loss coefficient', 'number', { min: 0, help: 'Pressure lost in the opening as a multiple of ½ρU². A clear opening is 0, a coarse grille about 2.' }),
      inT,
      inS,
      inTI,
      inMr,
    ],
    'outlet-vent': [
      F('p', 'Outside pressure', 'expr', { unit: 'Pa' }),
      F('K', 'Loss coefficient', 'number', { min: 0, help: 'Pressure lost in the opening as a multiple of ½ρU².' }),
      back(inT),
      back(inS),
      back(inTI),
      back(inMr),
    ],
    'inlet-fan': [F('p', 'Outside pressure', 'expr', { unit: 'Pa', help: 'Of the still air the fan draws from.' }), ...fanBC, inT, inS, inTI, inMr],
    'outlet-fan': [F('p', 'Outside pressure', 'expr', { unit: 'Pa' }), ...fanBC, back(inT), back(inS), back(inTI), back(inMr)],
    wall: [
      F('rough', 'Roughness', 'select', { options: [['', 'Smooth'], ['sand', 'Sand-grain height'], ['terrain', 'Open ground, by roughness length']], def: '', show: (s, l) => turb(s) && l.slip !== 'slip' }),
      F('ks', 'Roughness height', 'number', { unit: 'm', def: 0, min: 0, help: 'Commercial steel 0.000045, cast iron 0.00026, concrete 0.0003 to 0.003. Keep the first cell at least twice this tall.', show: (s, l) => turb(s) && l.slip !== 'slip' && l.rough === 'sand' }),
      F('Cs', 'Roughness constant', 'number', { def: 0.33, min: 0.1, max: 1, help: '0.33 matches pipe-friction data here. Other programs often start at 0.5, which reads 10 to 15% higher.', show: (s, l) => turb(s) && l.slip !== 'slip' && l.rough === 'sand' }),
      F('z0', 'Roughness length', 'number', { unit: 'm', def: 0.03, min: 0, help: 'Use the same value as the wind inlet.', show: (s, l) => turb(s) && l.slip !== 'slip' && l.rough === 'terrain' }),
      columns('Example heading: x, temperature or x, heat-flux. Replaces the single value above.', (s, l) => energy(s) && (l.thermal === 'temp' || l.thermal === 'flux')),
    ],
  };
  // the velocity inlet's own choices grow by three, and its plain speed box steps aside when they replace it
  function growInlet() {
    const L = MR.schema && MR.schema.bc && MR.schema.bc['velocity-inlet'];
    if (!L || L.grown) return;
    L.grown = true;
    const mode = L.find(f => f.path === 'mode'),
      U = L.find(f => f.path === 'U');
    if (mode) for (const o of [['swirl', 'Speed, with swirl'], ['wind', 'Wind over open ground'], ['data', 'Columns of numbers']]) if (!mode.options.some(q => q[0] === o[0])) mode.options.push(o);
    if (U) {
      const was = U.show;
      U.show = (s, l, g) => l.mode !== 'wind' && l.mode !== 'data' && (!was || was(s, l, g));
    }
  }
  const T = (term, go, alias, field, note) => ({ term, go, alias: alias.split('|'), field, note });
  (MR.schemaExt = MR.schemaExt || []).push({
    panels: [
      {
        id: 'devices',
        group: 'setup',
        title: 'Fans and filters',
        alias: ['fan', 'porous jump', 'radiator', 'filter', 'screen', 'pressure jump', 'internal fan'],
        note: 'Thin devices inside the flow. Each sits on cell faces and changes the pressure across them in one clean step.',
        fields: deviceFields,
      },
    ],
    get bc() {
      growInlet();
      return BC;
    },
    bcTypes: [
      ['mass-flow-outlet', 'Mass flow outlet'],
      ['inlet-vent', 'Inlet vent'],
      ['outlet-vent', 'Outlet vent'],
      ['inlet-fan', 'Inlet fan'],
      ['outlet-fan', 'Outlet fan'],
    ],
    results: [
      { id: 'devices', label: 'Where fans and filters sit', unit: '', group: 'Setup', show: s => SLOTS.some(k => s.jumps && s.jumps[k] && s.jumps[k].on) },
      { id: 'roughness-plus', label: 'Roughness height ks+', unit: '', group: 'Walls', show: s => turb(s) && Object.values(s.bc).some(b => b.rough === 'sand') },
    ],
    templates: [FANBOX],
    search: [
      T('Fan inside the flow', 'devices', 'fan|internal fan|fan boundary|fan zone|pressure jump fan|axial fan|blower', 'jumps.1.on'),
      T('Fan curve', 'devices', 'performance curve|fan performance|pressure-flow curve|operating point', 'jumps.1.curve', 'For a fan inside the flow. Fans at an opening have the same settings under Boundary Conditions.'),
      T('Exhaust fan', 'bcs', 'outlet fan|extract fan|extractor|exhaust-fan', 'type:outlet-fan', 'Change an outlet’s type to Outlet fan.'),
      T('Intake fan', 'bcs', 'inlet fan|supply fan|intake-fan', 'type:inlet-fan', 'Change an inlet’s type to Inlet fan.'),
      T('Intake vent', 'bcs', 'inlet vent|intake-vent|grille|louvre|loss coefficient', 'type:inlet-vent', 'Change an inlet’s type to Inlet vent and set its loss coefficient.'),
      T('Exhaust vent', 'bcs', 'outlet vent|exhaust-vent|outlet-vent|discharge loss', 'type:outlet-vent', 'Change an outlet’s type to Outlet vent and set its loss coefficient.'),
      T('Porous jump', 'devices', 'porous-jump|thin porous|baffle|perforated plate|pressure jump|filter|screen|mesh screen|gauze', 'jumps.1.kind', 'Choose Filter, screen or grille.'),
      T('Radiator', 'devices', 'heat exchanger|heat exchanger model|radiator|NTU|heater core', 'jumps.1.kind', 'Choose Radiator: a filter that also heats or cools the air.'),
      T('Target mass flow', 'bcs', 'mass flow outlet|mass-flow-outlet|target mass flow rate|flow split|outlet flow rate', 'type:mass-flow-outlet', 'Change an outlet’s type to Mass flow outlet.'),
      T('Flow rate weighting', 'bcs', 'outflow weighting|flow split ratio', 'weight@outflow'),
      T('Wall roughness', 'bcs', 'roughness height|sand grain|rough wall|roughness constant|ks|surface finish|colebrook|moody', 'rough@wall', 'Shown on walls when a turbulence model is on.'),
      T('Wind profile', 'bcs', 'ABL|atmospheric boundary layer|log law inlet|logarithmic profile|wind engineering|roughness length|z0|terrain|power law inlet', 'mode@velocity-inlet', 'Set a velocity inlet by Wind over open ground.'),
      T('Swirl', 'bcs', 'axisymmetric swirl|swirling flow|tangential velocity|swirl inlet|rotating inlet', 'mode@velocity-inlet', 'Set a velocity inlet by Speed, with swirl. It needs a 3D mesh.'),
      T('Profile', 'bcs', 'boundary profile|inlet profile|profile file|read profile|csv profile|tabulated inlet|interpolated data|measured data', 'mode@velocity-inlet', 'Set a velocity inlet by Columns of numbers.'),
      T('Pulsating flow', 'bcs', 'pulse|pulsatile|oscillating inlet|sinusoidal inlet|time-varying inlet', 'pulseA@velocity-inlet', 'Shown on inlets in transient runs.'),
    ],
    examples: [
      {
        id: 'fanbox',
        title: 'Fan-cooled box',
        text: 'An exhaust fan pulls air in through a grille and past three hot boards. The flow settles where the fan curve meets the resistance.',
        template: 'fanbox',
        params: {},
        setup(s) {
          Object.assign(s.material, { name: 'Air, 27 °C', rho: 1.1614, mu: 1.846e-5, cp: 1007, kt: 0.0263, M: 28.966, beta: 3.33e-3 });
          s.models.visc = 'ke';
          s.models.energy = true;
          s.bc.inlet = { ...MR.defaultBC('inlet-vent'), K: 2.5, T: 300 };
          s.bc.outlet = { ...MR.defaultBC('outlet-fan'), curve: 'table', per: 'speed', table: '0 40; 2 32; 4 18; 5.5 0', T: 300 };
          Object.assign(s.bc.boards, { thermal: 'flux', q: 400 });
          Object.assign(s.ref, { rho: 1.1614, U: 2, A: 0.05, L: 0.05 });
          s.run.iter = 600;
          s.monitors = [{ id: 'hot', name: 'Hottest board surface', kind: 'surface', zone: 'boards', field: 'temperature', how: 'max' }];
        },
        view: { field: 'temperature', map: 'thermal', lines: { zone: 'inlet', n: 14 } },
      },
      {
        id: 'ductfan',
        title: 'Fan, filter and heater in a duct',
        text: 'Three thin devices in a row. Plot pressure along the middle to see each one as a clean step.',
        template: 'channel',
        params: { L: 2, H: 0.3, nx: 100, ny: 24, bias: 4 },
        setup(s) {
          Object.assign(s.material, { name: 'Air, 27 °C', rho: 1.1614, mu: 1.846e-5, cp: 1007, kt: 0.0263, M: 28.966, beta: 3.33e-3 });
          s.models.visc = 'ke';
          s.models.energy = true;
          s.bc.inlet = { ...MR.defaultBC('inlet-vent'), K: 0, T: 290 };
          s.bc.outlet = MR.defaultBC('pressure-outlet');
          const J = Object.fromEntries(SLOTS.map(k => [k, slot()]));
          Object.assign(J[1], { on: true, name: 'Fan', kind: 'fan', where: 'x < 0.5', curve: 'poly', c0: 80, c1: -4, c2: -1 });
          Object.assign(J[2], { on: true, name: 'Filter', kind: 'filter', where: 'x < 1', K: 5 });
          Object.assign(J[3], { on: true, name: 'Heater', kind: 'radiator', where: 'x < 1.5', K: 2, h: 900, Text: 360 });
          s.jumps = J;
          Object.assign(s.ref, { rho: 1.1614, U: 4, A: 0.3, L: 0.3 });
          s.run.iter = 400;
        },
        view: { field: 'pressure', map: 'current', plot: { a: [0.01, 0.15, 0], b: [1.99, 0.15, 0], field: 'pressure' } },
      },
    ],
    limits: { remove: ['roughness'] },
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
