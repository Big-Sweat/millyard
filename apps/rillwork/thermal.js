/* Rillwork thermal add-on
   1. Solid parts: heat conducted through solids joined to the fluid, solved with it in one matrix.
   2. Rotating zones: steady moving reference frame, absolute velocities.
   3. Radiation: P-1 model inside the fluid, plus radiation from outer walls to the surroundings.
   Loaded by the worker (does the work) and by the page (needs only the settings lists at the end). No DOM code here. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  MR.ext = MR.ext || [];
  MR.bcText = Object.assign(MR.bcText || {}, { frame: 1 }); // boundary settings that are choices, not formulas
  const SIGMA = 5.670374419e-8; // W/m2 K4
  const WALL = 0;
  const num = (v, d) => (v === undefined || v === '' || !isFinite(+v) ? d : +v);
  const isSolid = (m, q) => !!m.cellZones[q] && m.cellZones[q].type === 'solid';

  /* ================= 1. mesh: solids and joined faces =================
     A mesh is kept in one of two forms.
     Joined: fluid and solid cells meet at ordinary interior faces (easy to sweep, mark, export).
     Split:  each fluid-solid face becomes two wall faces that know each other: zones `x-interface` (fluid side) and
             `x-interface-back` (solid side), listed in m.pairs with matching order. The flow sees walls; heat crosses them. */
  function pack(nodes, fl, ow, ne, nInt, nc, zones, cellZone, cellZones, dim) {
    const nf = fl.length,
      fOff = new Int32Array(nf + 1);
    let t = 0;
    for (let f = 0; f < nf; f++) fOff[f + 1] = t += fl[f].length;
    const fN = new Int32Array(t);
    t = 0;
    for (const a of fl) for (const v of a) fN[t++] = v;
    return { dim, nodes, fOff, fN, owner: Int32Array.from(ow), neigh: Int32Array.from(ne), nInt, nf, nc, zones, cellZone, cellZones };
  }
  const nodesOf = (m, f) => Array.from(m.fN.subarray(m.fOff[f], m.fOff[f + 1]));
  // named groups of interior faces (a fan's place in an imported mesh) keep their faces when others leave the list
  function renameInner(m, moving) {
    if (!m.interiorZones) return;
    const to = new Int32Array(m.nInt);
    let k = 0;
    for (let f = 0; f < m.nInt; f++) to[f] = moving.has(f) ? -1 : k++;
    m.interiorZones = m.interiorZones.map(z => ({ ...z, faces: z.faces.map(f => to[f]).filter(f => f >= 0) })).filter(z => z.faces.length);
  }

  function split(m) {
    const cz = m.cellZone,
      wallOf = new Map(),
      groups = new Map(),
      moving = new Set();
    (m.thin || []).forEach((t, k) => {
      if (!t.auto) for (let f = t.start; f < t.start + t.count; f++) wallOf.set(f, k);
    });
    const periodic = f => (m.per || []).some(p => f >= p.start && f < p.start + p.count);
    for (let f = 0; f < m.nInt; f++) {
      const a = cz[m.owner[f]],
        b = cz[m.neigh[f]],
        sa = isSolid(m, a),
        sb = isSolid(m, b);
      let key;
      if (wallOf.has(f)) key = 'w' + wallOf.get(f);
      else if (a !== b && (sa || sb) && !periodic(f)) key = 0;
      else continue;
      const flip = (sa && !sb) || (sa === sb && a > b), // the fluid side comes first
        i = flip ? b : a,
        j = flip ? a : b;
      if (key === 0) key = i + '_' + j;
      if (!groups.has(key)) groups.set(key, { i, j, thin: wallOf.has(f) ? m.thin[wallOf.get(f)].name : null, faces: [] });
      groups.get(key).faces.push([f, flip]);
      moving.add(f);
    }
    // an edge that lies partly on a solid is divided, so that inlets and outlets only cover fluid
    const FLOW = /inlet|outlet|outflow|far-field/,
      edges = [];
    let cutEdge = false;
    for (const z of m.zones) {
      const part = new Map();
      if (!/symmetry|axis|interface/.test(z.type))
        for (let f = z.start; f < z.start + z.count; f++) {
          const q = cz[m.owner[f]],
            k = isSolid(m, q) ? q : -1;
          (part.get(k) || part.set(k, []).get(k)).push(f);
        }
      const all = () => Array.from({ length: z.count }, (_, k) => z.start + k);
      if (part.size < 2) {
        const dry = part.size && !part.has(-1) && FLOW.test(z.type);
        if (dry) cutEdge = true;
        edges.push({ zone: dry ? { ...z, type: 'wall', type0: z.type } : { ...z }, faces: all() });
      } else if (!part.has(-1)) edges.push({ zone: { ...z, type: 'wall', type0: z.type }, faces: all() });
      else {
        cutEdge = true;
        edges.push({ zone: { ...z }, faces: part.get(-1) });
        for (const [q, faces] of part)
          if (q >= 0) edges.push({ zone: { name: z.name + '-' + m.cellZones[q].name, type: 'wall', from: z.name }, faces });
      }
    }
    if (!groups.size && !cutEdge) {
      if (m.thin) delete m.thin;
      return m;
    }
    const list = [...groups.values()],
      used = new Set(edges.map(e => e.zone.name)),
      name = n => {
        let k = n,
          q = 2;
        while (used.has(k) || used.has(k + '-back')) k = n + '-' + q++;
        used.add(k);
        used.add(k + '-back');
        return k;
      },
      Z = q => m.cellZones[q].name;
    for (const g of list) {
      const others = list.filter(h => !h.thin && h.j === g.j && !isSolid(m, h.i)).length;
      g.name = name(g.thin || (isSolid(m, g.i) ? Z(g.i) + '-' + Z(g.j) + '-contact' : (others > 1 ? Z(g.j) + '-' + Z(g.i) : Z(g.j)) + '-interface'));
    }
    const fl = [],
      ow = [],
      ne = [],
      per = (m.per || []).map(p => ({ ...p }));
    for (let f = 0; f < m.nInt; f++) {
      per.forEach((p, k) => {
        if (m.per[k].start === f) p.start = fl.length;
      });
      if (moving.has(f)) continue;
      fl.push(nodesOf(m, f));
      ow.push(m.owner[f]);
      ne.push(m.neigh[f]);
    }
    const nInt = fl.length,
      zones = [];
    renameInner(m, moving);
    for (const e of edges) {
      zones.push({ ...e.zone, start: fl.length, count: e.faces.length });
      for (const f of e.faces) {
        fl.push(nodesOf(m, f));
        ow.push(m.owner[f]);
        ne.push(-1);
      }
    }
    const pairs = [];
    for (const g of list) {
      for (const back of [false, true]) {
        zones.push({ name: g.name + (back ? '-back' : ''), type: back ? 'interface-back' : 'interface', start: fl.length, count: g.faces.length });
        for (const [f, flip] of g.faces) {
          fl.push(nodesOf(m, f));
          ow.push(back !== flip ? m.neigh[f] : m.owner[f]);
          ne.push(-1);
        }
      }
      pairs.push({ a: g.name, b: g.name + '-back', auto: !g.thin });
    }
    Object.assign(m, pack(m.nodes, fl, ow, ne, nInt, m.nc, zones, m.cellZone, m.cellZones, m.dim), { pairs });
    if (!pairs.length) delete m.pairs;
    if (m.per) m.per = per;
    delete m.thin;
    return m;
  }
  function join(m) {
    if ((!m.pairs || !m.pairs.length) && !m.zones.some(z => z.from || z.type0)) return m;
    const fl = [],
      ow = [],
      ne = [],
      thin = [],
      zones = [],
      z = n => m.zones.find(q => q.name === n),
      pairs = m.pairs || [],
      gone = new Set(pairs.flatMap(p => [p.a, p.b]));
    for (let f = 0; f < m.nInt; f++) {
      fl.push(nodesOf(m, f));
      ow.push(m.owner[f]);
      ne.push(m.neigh[f]);
    }
    for (const p of pairs) {
      const a = z(p.a),
        b = z(p.b);
      thin.push({ name: p.a, start: fl.length, count: a.count, auto: p.auto });
      for (let k = 0; k < a.count; k++) {
        fl.push(nodesOf(m, a.start + k));
        ow.push(m.owner[a.start + k]);
        ne.push(m.owner[b.start + k]);
      }
    }
    const nInt = fl.length;
    for (const q of m.zones) {
      if (gone.has(q.name) || (q.from && z(q.from))) continue;
      const st = fl.length;
      for (const e of [q, ...m.zones.filter(k => k.from === q.name)])
        for (let f = e.start; f < e.start + e.count; f++) {
          fl.push(nodesOf(m, f));
          ow.push(m.owner[f]);
          ne.push(-1);
        }
      zones.push({ name: q.name, type: q.type0 || q.type, start: st, count: fl.length - st });
    }
    Object.assign(m, pack(m.nodes, fl, ow, ne, nInt, m.nc, zones, m.cellZone, m.cellZones, m.dim));
    if (thin.length) m.thin = thin;
    delete m.pairs;
    return m;
  }

  // join two meshes along boundary zones whose faces match; the shared faces become interior faces
  function weld(A, B, za, zb) {
    const a = A.zones.find(z => z.name === za),
      b = B.zones.find(z => z.name === zb),
      na = A.nodes.length / 3,
      nb = B.nodes.length / 3;
    if (!a || !b || a.count !== b.count) throw Error('Those two meshes do not share a matching edge.');
    let small = 1e300; // shortest edge on the shared boundary sets the matching tolerance
    for (let f = a.start; f < a.start + a.count; f++) {
      const v = nodesOf(A, f);
      v.forEach((p, i) => {
        const q = v[(i + 1) % v.length];
        small = Math.min(
          small,
          Math.hypot(A.nodes[3 * p] - A.nodes[3 * q], A.nodes[3 * p + 1] - A.nodes[3 * q + 1], A.nodes[3 * p + 2] - A.nodes[3 * q + 2]),
        );
      });
    }
    const tol = 1e-3 * small,
      key = (x, y, z) => Math.round(x / tol / 4) + ',' + Math.round(y / tol / 4) + ',' + Math.round(z / tol / 4),
      at = new Map(),
      near = (X, v) => {
        for (let i = -1; i <= 1; i++)
          for (let j = -1; j <= 1; j++)
            for (let k = -1; k <= 1; k++) {
              const h = at.get(key(X[3 * v] + i * 4 * tol, X[3 * v + 1] + j * 4 * tol, X[3 * v + 2] + k * 4 * tol));
              if (
                h !== undefined &&
                Math.hypot(A.nodes[3 * h] - X[3 * v], A.nodes[3 * h + 1] - X[3 * v + 1], A.nodes[3 * h + 2] - X[3 * v + 2]) < 4 * tol
              )
                return h;
            }
        throw Error('Those two meshes do not share a matching edge.');
      };
    for (let f = a.start; f < a.start + a.count; f++)
      for (const v of nodesOf(A, f)) at.set(key(A.nodes[3 * v], A.nodes[3 * v + 1], A.nodes[3 * v + 2]), v);
    const id = new Int32Array(nb).fill(-1);
    for (let f = b.start; f < b.start + b.count; f++) for (const v of nodesOf(B, f)) if (id[v] < 0) id[v] = near(B.nodes, v);
    const nodes = Array.from(A.nodes);
    for (let v = 0; v < nb; v++)
      if (id[v] < 0) {
        id[v] = nodes.length / 3;
        nodes.push(B.nodes[3 * v], B.nodes[3 * v + 1], B.nodes[3 * v + 2]);
      }
    const nB = f => nodesOf(B, f).map(v => id[v]),
      fk = n =>
        n
          .slice()
          .sort((p, q) => p - q)
          .join(),
      other = new Map();
    for (let f = b.start; f < b.start + b.count; f++) other.set(fk(nB(f)), B.owner[f] + A.nc);
    const fl = [],
      ow = [],
      ne = [];
    for (let f = 0; f < A.nInt; f++) {
      fl.push(nodesOf(A, f));
      ow.push(A.owner[f]);
      ne.push(A.neigh[f]);
    }
    for (let f = 0; f < B.nInt; f++) {
      fl.push(nB(f));
      ow.push(B.owner[f] + A.nc);
      ne.push(B.neigh[f] + A.nc);
    }
    for (let f = a.start; f < a.start + a.count; f++) {
      const n = nodesOf(A, f),
        c = other.get(fk(n));
      if (c === undefined) throw Error('Those two meshes do not share a matching edge.');
      fl.push(n);
      ow.push(A.owner[f]);
      ne.push(c);
    }
    const nInt = fl.length,
      zones = [];
    for (const [M, skip, off, get] of [
      [A, a, 0, f => nodesOf(A, f)],
      [B, b, A.nc, nB],
    ])
      for (const z of M.zones) {
        if (z === skip) continue;
        zones.push({ ...z, start: fl.length });
        for (let f = z.start; f < z.start + z.count; f++) {
          fl.push(get(f));
          ow.push(M.owner[f] + off);
          ne.push(-1);
        }
      }
    // one entry per zone name: faces of same-named zones are gathered together
    const byName = new Map(),
      order = [];
    for (const z of zones) {
      if (!byName.has(z.name)) byName.set(z.name, { ...z, parts: [] });
      byName.get(z.name).parts.push([z.start, z.count]);
    }
    const zz = [];
    let at2 = nInt;
    for (const z of byName.values()) {
      const n = z.parts.reduce((s, p) => s + p[1], 0);
      for (const [s, c] of z.parts) for (let f = s; f < s + c; f++) order.push(f);
      zz.push({ name: z.name, type: z.type, start: at2, count: n });
      at2 += n;
    }
    const pick = L => L.slice(0, nInt).concat(order.map(f => L[f])),
      cellZones = A.cellZones.map(z => ({ ...z })),
      map = B.cellZones.map(z => {
        let q = cellZones.findIndex(c => c.name === z.name);
        if (q < 0) q = cellZones.push({ ...z }) - 1;
        return q;
      }),
      cz = new Int32Array(A.nc + B.nc);
    cz.set(A.cellZone);
    for (let c = 0; c < B.nc; c++) cz[A.nc + c] = map[B.cellZone[c]];
    const m = pack(Float64Array.from(nodes), pick(fl), pick(ow), pick(ne), nInt, A.nc + B.nc, zz, cz, cellZones, A.dim);
    m.axi = A.axi;
    return MR.renumber ? MR.renumber(m) : m;
  }

  // closed outline of a boundary zone in a 2D mesh, counter-clockwise
  function outline(m, zone) {
    const z = m.zones.find(q => q.name === zone);
    if (!z || m.dim !== 2) throw Error('There is no closed outline called "' + zone + '".');
    const nx = new Map(),
      add = (a, b) => (nx.get(a) || nx.set(a, []).get(a)).push(b);
    for (let f = z.start; f < z.start + z.count; f++) {
      const [a, b] = nodesOf(m, f);
      add(a, b);
      add(b, a);
    }
    if ([...nx.values()].some(v => v.length !== 2)) throw Error('The edge "' + zone + '" does not close on itself, so it has no inside.');
    const start = nx.keys().next().value,
      loop = [start];
    let prev = -1,
      cur = start;
    for (;;) {
      const [p, q] = nx.get(cur),
        go = p !== prev ? p : q;
      prev = cur;
      cur = go;
      if (cur === start || loop.length > z.count) break;
      loop.push(cur);
    }
    if (loop.length !== z.count) throw Error('The edge "' + zone + '" is made of several loops. Give each body its own name.');
    const pts = loop.map(v => [m.nodes[3 * v], m.nodes[3 * v + 1]]);
    return MR.area(pts) < 0 ? pts.reverse() : pts;
  }
  // mesh the inside of a hole and join it on, as a solid (or another fluid zone)
  function fillBody(m, zone, o = {}) {
    const pts = outline(m, zone),
      h = pts.reduce((s, p, i) => s + Math.hypot(p[0] - pts[(i + 1) % pts.length][0], p[1] - pts[(i + 1) % pts.length][1]), 0) / pts.length,
      inner = MR.hybrid({ loops: [{ pts, edges: pts.map(() => ({ name: '_join', wall: false, n: 1 })) }], hmax: o.h || 1.6 * h, growth: 0.25 });
    inner.cellZones = [{ name: o.name || zone, type: o.type || 'solid' }];
    return weld(m, inner, zone, '_join');
  }
  function setZoneType(m, zone, type) {
    const z = m.cellZones.find(q => q.name === zone);
    if (!z) throw Error('There is no cell zone called "' + zone + '".');
    join(m);
    z.type = type;
    return split(m);
  }

  if (MR.build) {
    const build0 = MR.build,
      mark0 = MR.markZone,
      per0 = MR.pairPeriodic,
      read0 = MR.readMSH,
      write0 = MR.writeMSH;
    MR.build = (id, params, extra) => split(build0(id, params, extra));
    MR.markZone = (m, name, fn, type) => {
      join(m);
      try {
        const n = mark0(m, name, fn, type),
          z = m.cellZones.find(q => q.name === name);
        if (type) z.type = type;
        // a zone that lost all its cells is dropped from the list of names but keeps its number
        return n;
      } finally {
        split(m);
      }
    };
    MR.pairPeriodic = (m, a, b) => {
      const j = join(m),
        r = per0(j, a, b);
      // interior faces keep their numbers when two boundaries are paired
      for (const k of ['thin', 'interiorZones', 'notes']) if (j[k]) r[k] = j[k];
      return split(r);
    };
    MR.readMSH = text => split(read0(text));
    MR.writeMSH = (m, types) => {
      join(m);
      try {
        return write0(m, types);
      } finally {
        split(m);
      }
    };
  }
  Object.assign(MR, { splitSolids: split, joinSolids: join, weld, fillBody, setZoneType });
  // called for every new mesh: a zone may just have become solid or fluid, so the shared faces are sorted out again
  const prep0 = MR.prepareMesh;
  MR.prepareMesh = (m, setup) => {
    const r = (prep0 && prep0(m, setup)) || m;
    return r.cellZones && (r.pairs || r.thin || r.cellZones.some(z => z.type === 'solid')) ? split(join(r)) : r;
  };

  /* ================= ready-made geometry that uses solids and rotating zones ================= */
  const P = (k, label, val, unit, extra) => ({ k, label, val, unit, ...extra });
  // name the cells by where they are; zones = [[name, type, inside(x, y)]...], the first one takes the rest
  function regions(m, zones) {
    const g = MR.geometry(m);
    m.cellZones = zones.map(([name, type]) => ({ name, type }));
    for (let c = 0; c < m.nc; c++) {
      m.cellZone[c] = 0;
      zones.forEach((z, q) => {
        if (q && z[2](g.cx[c], g.cy[c])) m.cellZone[c] = q;
      });
    }
    return m;
  }
  const cat = (...a) => a.reduce((p, q) => (p.length ? p.concat(q.slice(1)) : q.slice()), []);
  const circle = (r, n) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]);
  const templates = [
    {
      id: 'metal-blocks', // `heatsink` and `stirrer` belong to the shapes add-on
      name: 'Solid blocks on a base plate',
      params: [
        P('H', 'Duct height', 0.02, 'm'),
        P('n', 'Number of blocks', 4),
        P('bh', 'Block height', 0.008, 'm'),
        P('bw', 'Block width', 0.008, 'm'),
        P('gap', 'Gap', 0.012, 'm'),
        P('tb', 'Plate thickness', 0.003, 'm'),
        P('Li', 'Inlet length', 0.03, 'm'),
        P('Lo', 'Outlet length', 0.08, 'm'),
        P('d', 'Cell size', 0.0008, 'm'),
      ],
      build(p) {
        const sp = MR.spacing,
          B = [];
        let xs = sp(0, p.Li, p.Li / p.d / 1.4, 2, 'end'),
          x = p.Li;
        for (let i = 0; i < p.n; i++) {
          B.push([x, x + p.bw]);
          xs = cat(xs, sp(x, x + p.bw, p.bw / p.d, 2, 'both'));
          x += p.bw;
          if (i < p.n - 1) {
            xs = cat(xs, sp(x, x + p.gap, p.gap / p.d, 2, 'both'));
            x += p.gap;
          }
        }
        const X = x + p.Lo;
        xs = cat(xs, sp(x, X, p.Lo / p.d / 1.8, 3, 'start'));
        const ys = cat(sp(-p.tb, 0, Math.max(3, p.tb / p.d)), sp(0, p.bh, p.bh / p.d, 2, 'both'), sp(p.bh, p.H, (p.H - p.bh) / p.d, 2, 'both')),
          m = MR.tensor(xs, ys, {
            tag: (x, y, d) => (d === 'v' ? (y < 0 ? 'plate-ends' : x < X / 2 ? 'inlet' : 'outlet') : y < 0 ? 'plate-bottom' : 'wall-top'),
          });
        return regions(m, [
          ['air', 'fluid'],
          ['metal', 'solid', (x, y) => y < 0 || (y < p.bh && B.some(b => x > b[0] && x < b[1]))],
        ]);
      },
    },
    {
      id: 'thickpipe',
      name: 'Pipe or channel with a thick wall',
      params: [
        P('kind', 'Type', 'pipe (axisymmetric)', '', { opts: ['pipe (axisymmetric)', 'channel, upper half'] }),
        P('L', 'Length', 0.5, 'm'),
        P('R', 'Inner radius or half height', 0.01, 'm'),
        P('t', 'Wall thickness', 0.004, 'm'),
        P('nx', 'Cells along', 100),
        P('ny', 'Cells across the flow', 24),
        P('nt', 'Cells through the wall', 8),
        P('bias', 'Wall refinement', 5, '×'),
      ],
      build(p) {
        const ax = p.kind !== 'channel, upper half',
          m = MR.tensor(MR.spacing(0, p.L, p.nx), cat(MR.spacing(0, p.R, p.ny, p.bias, 'end'), MR.spacing(p.R, p.R + p.t, p.nt)), {
            axi: ax,
            tag: (x, y, d) =>
              d === 'v' ? (y > p.R ? 'pipe-ends' : x < p.L / 2 ? 'inlet' : 'outlet') : y < p.R / 2 ? (ax ? 'axis' : 'symmetry') : 'outer-wall',
          });
        return regions(m, [
          ['fluid', 'fluid'],
          ['pipe', 'solid', (x, y) => y > p.R],
        ]);
      },
    },
    {
      id: 'annulus',
      name: 'Ring between two cylinders',
      params: [
        P('r1', 'Inner radius', 0.05, 'm'),
        P('r2', 'Outer radius', 0.1, 'm'),
        P('nr', 'Cells across the gap', 32),
        P('nth', 'Cells around', 96),
        P('bias', 'Wall refinement', 3, '×'),
        P('rz', 'Radius of a separate inner zone (0 = none)', 0, 'm'),
      ],
      build(p) {
        const rz = p.rz > p.r1 && p.rz < p.r2 ? p.rz : 0,
          k = rz ? Math.max(2, Math.round((p.nr * (rz - p.r1)) / (p.r2 - p.r1))) : 0,
          rs = rz
            ? cat(MR.spacing(p.r1, rz, k, p.bias, 'start'), MR.spacing(rz, p.r2, p.nr - k, p.bias, 'end'))
            : MR.spacing(p.r1, p.r2, p.nr, p.bias, 'both'),
          n = Math.round(p.nth),
          nodes = [],
          cells = [];
        for (const r of rs) nodes.push(...circle(r, n));
        for (let j = 0; j + 1 < rs.length; j++)
          for (let i = 0; i < n; i++) {
            const q = (i + 1) % n;
            cells.push([j * n + i, (j + 1) * n + i, (j + 1) * n + q, j * n + q]);
          }
        const m = MR.from2D(nodes, cells, a => (a < n ? 'inner' : 'outer'));
        return rz
          ? regions(m, [
              ['outer-zone', 'fluid'],
              ['inner-zone', 'fluid', (x, y) => Math.hypot(x, y) < rz],
            ])
          : m;
      },
    },
    {
      id: 'stirrer-plain',
      name: 'Stirrer in a round tank, simple',
      params: [
        P('R', 'Tank radius', 0.1, 'm'),
        P('rt', 'Paddle tip radius', 0.045, 'm'),
        P('w', 'Paddle thickness', 0.01, 'm'),
        P('blades', 'Paddle shape', 'two blades', '', { opts: ['two blades', 'four blades'] }),
        P('rz', 'Rotating zone radius', 0.065, 'm'),
        P('nb', 'Baffles on the tank', 4),
        P('bl', 'Baffle length', 0.015, 'm'),
        P('bt', 'Baffle thickness', 0.004, 'm'),
        P('h', 'Element size', 0.0035, 'm'),
        P('nl', 'Wall layers', 4),
        P('first', 'First layer', 0.0004, 'm'),
        P('ratio', 'Layer growth', 1.3),
      ],
      build(p) {
        if (!(p.rt < p.rz * 0.97 && p.rz < (p.R - (p.nb ? p.bl : 0)) * 0.97))
          throw Error('The rotating zone must fit between the paddle tips and the baffles.');
        const layers = { n: p.nl, first: p.first, ratio: p.ratio },
          n = Math.max(24, Math.round((2 * Math.PI * p.rz) / p.h)),
          ring = circle(p.rz, n),
          a = p.w / 2,
          t = p.rt,
          poly =
            p.blades === 'four blades'
              ? [[t, -a], [t, a], [a, a], [a, t], [-a, t], [-a, a], [-t, a], [-t, -a], [-a, -a], [-a, -t], [a, -t], [a, -a]] // prettier-ignore
              : [[t, -a], [t, a], [-t, a], [-t, -a]], // prettier-ignore
          open = pts => pts.map(() => ({ name: '_ring', wall: false, n: 1 })),
          wall = (pts, name, h) => ({ pts, edges: pts.map(() => ({ name, wall: true, h })) });
        const rotor = MR.hybrid({
          loops: [{ pts: ring, edges: open(ring) }, wall(poly.slice().reverse(), 'paddle', p.h * 0.6)],
          hmax: p.h,
          growth: 0.2,
          layers,
        });
        // tank wall with baffles, counter-clockwise
        const tank = [],
          nb = Math.round(p.nb),
          N = Math.max(48, Math.round((2 * Math.PI * p.R) / p.h));
        if (!nb) tank.push(...circle(p.R, N));
        else
          for (let b = 0; b < nb; b++) {
            const c = (2 * Math.PI * (b + 0.5)) / nb,
              half = Math.asin(p.bt / 2 / p.R),
              next = c + (2 * Math.PI) / nb,
              rot = (x, y) => [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)],
              m = Math.max(4, Math.round(N / nb)),
              ri = p.R - p.bl;
            tank.push([p.R * Math.cos(c - half), p.R * Math.sin(c - half)], rot(ri, -p.bt / 2), rot(ri, p.bt / 2));
            for (let i = 0; i < m; i++) {
              const t = c + half + ((next - half - c - half) * i) / m;
              tank.push([p.R * Math.cos(t), p.R * Math.sin(t)]);
            }
          }
        const back = ring.slice().reverse(),
          outer = MR.hybrid({ loops: [wall(tank, 'tank', p.h * 0.8), { pts: back, edges: open(back) }], hmax: p.h * 1.3, growth: 0.2, layers });
        rotor.cellZones = [{ name: 'rotor', type: 'fluid' }];
        outer.cellZones = [{ name: 'tank', type: 'fluid' }];
        return weld(outer, rotor, '_ring', '_ring');
      },
    },
  ];
  MR.thermalTemplates = templates;
  if (MR.templates) {
    for (const t of templates) if (!MR.templates.some(q => q.id === t.id)) MR.templates.push(t);
    // bodies in the built-in shapes and in sketches can be solid material instead of a hole
    for (const id of ['cylinder', 'airfoil']) {
      const t = MR.templates.find(q => q.id === id);
      if (!t || t.params.some(q => q.k === 'inside')) continue;
      const build = t.build;
      t.params.push(P('inside', 'Inside the body', 'nothing', '', { opts: ['nothing', 'solid material'] }));
      t.build = (p, x) => {
        let m = build(p, x);
        if (p.inside === 'solid material') for (const z of m.zones.filter(z => /^(body|airfoil)/.test(z.name)).map(z => z.name)) m = fillBody(m, z);
        return m;
      };
    }
    const sk = MR.templates.find(q => q.id === 'sketch');
    if (sk && !sk.solids) {
      const build = sk.build;
      sk.solids = true; // a body with solid:true is filled with material
      sk.build = (p, s) => {
        let m = build(p, s);
        ((s && s.bodies) || []).forEach((b, i) => {
          if (b.solid) m = fillBody(m, b.name || 'body-' + (i + 1));
        });
        return m;
      };
    }
  }

  /* ================= boundary types for joined faces ================= */
  if (MR.KIND) MR.KIND.interface = MR.KIND['interface-back'] = WALL;
  if (MR.defaultBC) {
    const bc0 = MR.defaultBC;
    MR.defaultBC = (type, name) => {
      if (type !== 'interface' && type !== 'interface-back') return bc0(type, name);
      const w = { ...bc0('wall', name), type, thermal: 'coupled' };
      return type === 'interface' ? { ...w, R: 0 } : w;
    };
  }

  /* ================= 2. temperature with solids, implicit walls and radiation =================
     Everything is divided by the fluid's cp, as in the main solver, so a solid's conductivity and heat capacity are scaled by it.
     Each wall face has a wall node joined to its cell by the conductance K. The node can also exchange heat with a reservoir at Te
     through H (outside convection, outside radiation, radiation from the gas) and receive a source Q. For joined faces the two wall
     nodes are linked directly or through a contact resistance. Eliminating the wall nodes gives terms that go straight into the matrix. */
  class Thermal {
    constructor(S) {
      const m = S.m,
        nb = S.nb,
        F = n => new Float64Array(n);
      this.S = S;
      this.Tw = F(nb).fill(300);
      this.q = F(nb); // heat into the domain, W/m2 (conduction and radiation)
      this.qr = F(nb); // the radiation part of it
      for (const k of ['D', 'B', 'K', 'H', 'Te', 'Q', 'off', 'L', 'Hr']) this[k] = F(nb);
      this.mode = new Uint8Array(nb); // 1 flux, convection; 2 fixed temperature; 3 joined
      this.rc = F(m.nc);
      this.twin = new Int32Array(nb).fill(-1);
      // matrix structure with the extra links across joined faces
      const front = [],
        back = [];
      for (const p of m.pairs || []) {
        const a = m.zones.find(z => z.name === p.a),
          b = m.zones.find(z => z.name === p.b);
        for (let k = 0; k < a.count; k++) {
          front.push(a.start + k - m.nInt);
          back.push(b.start + k - m.nInt);
        }
      }
      this.front = Int32Array.from(front);
      this.back = Int32Array.from(back);
      this.W = F(6 * front.length);
      if (front.length) {
        const { nc, nInt, owner } = m,
          ia = S.ia,
          ja = S.ja,
          extra = new Int32Array(nc);
        for (const L of [front, back]) for (const i of L) extra[owner[i + nInt]]++;
        const ia2 = new Int32Array(nc + 1);
        for (let c = 0; c < nc; c++) ia2[c + 1] = ia2[c] + ia[c + 1] - ia[c] + extra[c];
        const ja2 = new Int32Array(ia2[nc]),
          map = new Int32Array(ja.length),
          at = ia2.slice(0, nc),
          pos = new Int32Array(nb).fill(-1);
        for (let c = 0; c < nc; c++)
          for (let k = ia[c]; k < ia[c + 1]; k++) {
            map[k] = at[c];
            ja2[at[c]++] = ja[k];
          }
        front.forEach((i, k) => {
          const j = back[k],
            a = owner[i + nInt],
            b = owner[j + nInt];
          pos[i] = at[a];
          ja2[at[a]++] = b;
          pos[j] = at[b];
          ja2[at[b]++] = a;
        });
        this.ext = { ia: ia2, ja: ja2, map, pos, a: F(ja2.length) };
      } else this.ext = { ia: S.ia, ja: S.ja };
      this.amg = new MR.AMG(m.nc, this.ext.ia, this.ext.ja);
    }
    configure() {
      const S = this.S,
        m = S.m,
        st = S.s_,
        zi = new Map(m.zones.map((z, i) => [z.name, i]));
      // solid properties may depend on position and temperature
      this.zone = m.cellZones.map(z => {
        if (z.type !== 'solid') return null;
        const c = { ...MR.solidDefaults, ...(st.cells[z.name] || {}) },
          val = k => MR.expr(c[k] === '' || c[k] === undefined ? MR.solidDefaults[k] : c[k]);
        return { kt: val('kt'), rho: val('rho'), cp: val('cp') };
      });
      this.twin.fill(-1);
      let n = 0;
      for (const p of m.pairs || []) {
        const a = zi.get(p.a),
          b = zi.get(p.b),
          A = m.zones[a],
          B = m.zones[b],
          on = S.zb[a].thermal === 'coupled' && S.zb[b].thermal === 'coupled';
        for (let k = 0; k < A.count; k++, n++)
          if (on) {
            this.twin[A.start + k - m.nInt] = B.start + k - m.nInt;
            this.twin[B.start + k - m.nInt] = A.start + k - m.nInt;
          }
      }
      const r = st.thermal || {};
      this.rad = r.rad === 'p1' && !S.inv ? { a: Math.max(num(r.a, 0.2), 1e-4), s: Math.max(num(r.scat, 0), 0), C: num(r.aniso, 0) } : null;
      if (this.rad && !this.G) {
        this.G = new Float64Array(m.nc).fill(-1);
        this.Gb = new Float64Array(S.nb);
      }
    }
    // fills gam, rc and the wall terms; runs just before the temperature equation is assembled
    prepare(Su, Sp) {
      const S = this.S,
        m = S.m,
        g = S.g,
        { nInt, owner, nc, cellZone } = m,
        cp = S.s_.material.cp,
        sol = S.solid,
        T = S.T,
        gr = S.gr.T,
        { K, H, Te, Q, D, B, off, mode, Tw, twin, rc, Hr } = this;
      rc.set(S.rho);
      if (sol)
        for (let c = 0; c < nc; c++)
          if (sol[c]) {
            const Z = this.zone[cellZone[c]],
              e = { x: g.cx[c], y: g.cy[c], z: g.cz[c], t: S.time, T: T[c] };
            S.gam[c] = Z.kt(e) / cp;
            rc[c] = (Z.rho(e) * Z.cp(e)) / cp;
          }
      if (this.rad) this.radiate(Su, Sp);
      m.zones.forEach((z, q) => {
        const b = S.zb[q],
          E = S.ex[q];
        if (MR.KIND[b.type] !== WALL) return;
        const ext = +b.eext > 0 && b.thermal !== 'temp';
        for (let f = z.start; f < z.start + z.count; f++) {
          const i = f - nInt,
            c = owner[f],
            A = S.Sm[f] || 1e-300,
            solid = sol && sol[c],
            e = S.env(f),
            r3 = 3 * c;
          K[i] = (solid ? S.gam[c] : S.gamb[i]) * S.gD[f];
          // the cell value is carried sideways to the foot of the wall normal
          off[i] = gr ? gr[r3] * (S.rPx[f] - S.dx[f]) + gr[r3 + 1] * (S.rPy[f] - S.dy[f]) + gr[r3 + 2] * (S.rPz[f] - S.dz[f]) : 0;
          let h = 0,
            t = 0,
            s = 0;
          e.T = Tw[i];
          mode[i] = 1;
          if (twin[i] >= 0) {
            mode[i] = 3;
            if (E.q) s = (E.q(e) * A) / cp;
          } else if (b.thermal === 'temp') {
            mode[i] = 2;
            t = E.T(e);
          } else if (b.thermal === 'convection') {
            h = (E.h(e) * A) / cp;
            t = E.Tinf(e);
          } else if (b.thermal !== 'coupled') s = (E.q(e) * A) / cp;
          if (ext && mode[i] === 1) {
            const Ts = E.Tsur ? E.Tsur(e) : 300,
              hr = (E.eext(e) * SIGMA * (Ts * Ts + Tw[i] * Tw[i]) * (Ts + Tw[i]) * A) / cp;
            t = (h * t + hr * Ts) / (h + hr);
            h += hr;
          }
          Hr[i] = 0;
          if (this.rad && !solid) {
            // net emission of this wall into the gas, linear about the present wall temperature
            const be = this.beta(i, f, b),
              w3 = Tw[i] ** 3,
              hr = (16 * be * SIGMA * w3 * A) / cp;
            Hr[i] = be;
            if (mode[i] !== 2) {
              const tr = (12 * SIGMA * w3 * Tw[i] + this.G[c]) / (16 * SIGMA * w3);
              t = (h * t + hr * tr) / (h + hr || 1);
              h += hr;
            }
          }
          H[i] = h;
          Te[i] = t;
          Q[i] = s;
          if (mode[i] === 2) {
            D[i] = K[i];
            B[i] = K[i] * (t - off[i]);
          } else if (mode[i] === 1) {
            if (h === 0) {
              D[i] = 0;
              B[i] = s;
            } else {
              D[i] = (K[i] * h) / (K[i] + h);
              B[i] = (K[i] * (h * (t - off[i]) + s)) / (K[i] + h);
            }
          }
        }
      });
      const { front, back, W, L } = this;
      for (let k = 0; k < front.length; k++) {
        const i = front[k],
          j = back[k];
        if (twin[i] < 0) {
          L[i] = L[j] = 0;
          continue;
        }
        const E = S.ex[S.bz[i]],
          R = E.R ? E.R(S.env(i + nInt)) : 0,
          Ka = K[i],
          Kb = K[j],
          ra = H[i] * Te[i] + Q[i],
          rb = H[j] * Te[j] + Q[j],
          w = 6 * k;
        if (!(R > 0)) {
          const s = 1 / (Ka + Kb + H[i] + H[j]);
          W[w] = W[w + 3] = Ka * s;
          W[w + 1] = W[w + 4] = Kb * s;
          W[w + 2] = W[w + 5] = (ra + rb) * s;
        } else {
          const C = (S.Sm[i + nInt] || 1e-300) / (R * cp),
            p = Ka + H[i] + C,
            r = Kb + H[j] + C,
            s = 1 / (p * r - C * C);
          W[w] = Ka * r * s;
          W[w + 1] = C * Kb * s;
          W[w + 2] = (ra * r + C * rb) * s;
          W[w + 3] = C * Ka * s;
          W[w + 4] = Kb * p * s;
          W[w + 5] = (rb * p + C * ra) * s;
        }
        D[i] = Ka * (1 - W[w]);
        B[i] = Ka * (W[w + 2] + (W[w] - 1) * off[i] + W[w + 1] * off[j]);
        L[i] = -Ka * W[w + 1];
        D[j] = Kb * (1 - W[w + 4]);
        B[j] = Kb * (W[w + 5] + (W[w + 4] - 1) * off[j] + W[w + 3] * off[i]);
        L[j] = -Kb * W[w + 3];
      }
    }
    // called by the main solver in place of its own residual and linear solve
    solve(S, al, lo) {
      const { nc } = S.m,
        x = this.ext,
        { ia, ja } = x,
        d = S.diag,
        b = S.bb,
        T = S.T;
      let a = S.a;
      if (x.map) {
        a = x.a;
        for (let k = 0; k < x.map.length; k++) a[x.map[k]] = S.a[k];
        for (const list of [this.front, this.back]) for (const i of list) a[x.pos[i]] = this.L[i];
      }
      let r = 0,
        s = 0;
      for (let i = 0; i < nc; i++) {
        let q = b[i] - d[i] * T[i];
        for (let k = ia[i]; k < ia[i + 1]; k++) q -= a[k] * T[ja[k]];
        r += Math.abs(q);
        s += Math.abs(d[i] * T[i]);
      }
      if (al !== 1)
        for (let i = 0; i < nc; i++) {
          const D = d[i] * (1 + S.hold1(i, al, d[i]));
          b[i] += (D - d[i]) * T[i];
          d[i] = D;
        }
      this.amg.setup(a, d, !this.amg.ready || S.iter % 40 === 0);
      this.its = this.amg.solve(T, b, 0.005, 25, false);
      if (lo > -1e299) for (let i = 0; i < nc; i++) if (!(T[i] > lo)) T[i] = lo;
      this.walls();
      return r / Math.max(s, 1e-30);
    }
    // wall temperatures and heat flows that go with the present cell temperatures
    walls() {
      const S = this.S,
        { nInt, nf, owner } = S.m,
        cp = S.s_.material.cp,
        T = S.T,
        { K, H, Te, Q, off, mode, Tw, q, qr, W, front, back, Hr } = this;
      for (let k = 0; k < front.length; k++) {
        const i = front[k],
          j = back[k],
          w = 6 * k;
        if (this.twin[i] < 0) continue;
        const a = T[owner[i + nInt]] + off[i],
          b = T[owner[j + nInt]] + off[j];
        Tw[i] = W[w] * a + W[w + 1] * b + W[w + 2];
        Tw[j] = W[w + 3] * a + W[w + 4] * b + W[w + 5];
      }
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt;
        if (S.kind[i] !== WALL) continue;
        const c = owner[f],
          t = T[c] + off[i];
        if (mode[i] === 1) Tw[i] = K[i] + H[i] > 0 ? (K[i] * t + H[i] * Te[i] + Q[i]) / (K[i] + H[i]) : T[c];
        else if (mode[i] === 2) Tw[i] = Te[i];
        const A = S.Sm[f] || 1e-300;
        q[i] = K[i] > 0 ? (cp * K[i] * (Tw[i] - t)) / A : (cp * Q[i]) / A;
        if (this.rad && Hr[i]) {
          qr[i] = Hr[i] * (4 * SIGMA * Tw[i] ** 4 - this.G[c]);
          q[i] += qr[i];
        }
      }
    }
    /* ---------- 3. P-1 radiation ----------
       div(Gamma grad G) = a (G - 4 sigma T^4),  Gamma = 1 / (3 (a + s) - C s),  Marshak condition at walls of emissivity e:
       heat leaving the gas at a wall = e / (2 (2 - e)) (G - 4 sigma Tw^4). Openings count as black at their own temperature. */
    beta(i, f, b) {
      const S = this.S,
        e = b && b.emis !== undefined && b.emis !== '' ? Math.min(1, Math.max(0, S.ex[S.bz[i]].emis(S.env(f)))) : 1,
        be = e / (2 * (2 - e)),
        ka = (this.Gam * S.gD[f]) / (S.Sm[f] || 1e-300);
      return be > 0 ? (ka * be) / (ka + be) : 0;
    }
    radiate(Su, Sp) {
      const S = this.S,
        m = S.m,
        g = S.g,
        { nc, nInt, nf, owner, neigh } = m,
        { a: ab, s: sc, C } = this.rad,
        sol = S.solid,
        T = S.T,
        X =
          this.P ||
          (this.P = { a: new Float64Array(S.ja.length), d: new Float64Array(nc), b: new Float64Array(nc), amg: new MR.AMG(nc, S.ia, S.ja) }),
        cp = S.s_.material.cp,
        Gam = (this.Gam = 1 / (3 * (ab + sc) - C * sc));
      if (this.G[0] < 0) for (let c = 0; c < nc; c++) this.G[c] = sol && sol[c] ? 0 : 4 * SIGMA * T[c] ** 4;
      const gG = S.gr.G;
      X.d.fill(0);
      X.b.fill(0);
      for (let f = 0; f < nInt; f++) {
        const P = owner[f],
          N = neigh[f],
          k = Gam * S.gD[f];
        X.a[S.pO[f]] = X.a[S.pN[f]] = -k;
        X.d[P] += k;
        X.d[N] += k;
        if (gG) {
          const x = S.fw[f],
            y = 1 - x,
            p = 3 * P,
            n = 3 * N,
            z =
              Gam *
              ((x * gG[p] + y * gG[n]) * (g.Sx[f] - S.gD[f] * S.dx[f]) +
                (x * gG[p + 1] + y * gG[n + 1]) * (g.Sy[f] - S.gD[f] * S.dy[f]) +
                (x * gG[p + 2] + y * gG[n + 2]) * (g.Sz[f] - S.gD[f] * S.dz[f]));
          X.b[P] += z;
          X.b[N] -= z;
        }
      }
      const SYM = MR.KIND.symmetry;
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          c = owner[f];
        if (S.kind[i] === SYM || (sol && sol[c])) continue;
        const wall = S.kind[i] === WALL,
          be = this.beta(i, f, wall ? S.zb[S.bz[i]] : null) * S.Sm[f];
        X.d[c] += be;
        X.b[c] += be * 4 * SIGMA * (wall ? this.Tw[i] : S.Tb[i]) ** 4;
      }
      for (let c = 0; c < nc; c++) {
        X.d[c] += ab * g.V[c];
        if (!sol || !sol[c]) X.b[c] += ab * 4 * SIGMA * T[c] ** 4 * g.V[c];
      }
      X.amg.setup(X.a, X.d, !X.amg.ready || S.iter % 60 === 0);
      X.amg.solve(this.G, X.b, 0.01, 15, true);
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          c = owner[f];
        if (S.kind[i] === SYM || (sol && sol[c])) this.Gb[i] = this.G[c];
        else {
          const wall = S.kind[i] === WALL,
            k = (Gam * S.gD[f]) / (S.Sm[f] || 1e-300),
            be = this.beta(i, f, wall ? S.zb[S.bz[i]] : null);
          this.Gb[i] = this.G[c] + (be / k) * (4 * SIGMA * (wall ? this.Tw[i] : S.Tb[i]) ** 4 - this.G[c]);
        }
      }
      S.grad('G', this.G, this.Gb);
      for (let c = 0; c < nc; c++) {
        if (sol && sol[c]) continue;
        const t3 = SIGMA * T[c] ** 3;
        Su[c] += (ab * (this.G[c] + 12 * t3 * T[c])) / cp;
        Sp[c] += (16 * ab * t3) / cp;
      }
    }
  }
  /* ================= rotating zones: steady moving reference frame =================
     Absolute velocities are kept everywhere. Inside a zone turning at w, transport uses the flux relative to the zone,
     S.md = rho (u - w x r) . S, and momentum gains the source -rho w x u. Walls inside turn with the zone unless frame is 'lab'. */
  class Spin {
    constructor(w, o) {
      this.w = w;
      this.o = o;
      this.at = this.at.bind(this);
    }
    at(x, y, z) {
      const [a, b, c] = this.w,
        X = x - this.o[0],
        Y = y - this.o[1],
        Z = z - this.o[2];
      return [b * Z - c * Y, c * X - a * Z, a * Y - b * X];
    }
  }
  function setSpin(S) {
    const m = S.m,
      g = S.g,
      st = S.s_;
    S.spin = null;
    S.spinData = null;
    const z = m.cellZones.map(q => {
      const c = st.cells[q.name];
      if (!c || !(Math.abs(+c.omega) > 0)) return null;
      const om = +c.omega,
        o = [num(c.ox, 0), num(c.oy, 0), num(c.oz, 0)];
      if (S.two) return new Spin([0, 0, om], o);
      const a = [num(c.ax, 0), num(c.ay, 0), num(c.az, 1)],
        l = Math.hypot(...a) || 1;
      return new Spin(
        a.map(v => (om * v) / l),
        o,
      );
    });
    if (!z.some(q => q)) return;
    if (m.axi) throw Error('A rotating zone needs a plane 2D or a 3D mesh. Swirl in axisymmetric cases is not available.');
    S.spin = z;
    const { nInt, nf, owner, neigh, cellZone } = m,
      dot = (s, f) => {
        const v = s.at(g.fx[f], g.fy[f], g.fz[f]);
        return v[0] * g.Sx[f] + v[1] * g.Sy[f] + v[2] * g.Sz[f];
      },
      speed = (s, f) => Math.hypot(...s.at(g.fx[f], g.fy[f], g.fz[f])) * S.Sm[f];
    const inF = [],
      inG = [],
      mix = [],
      edge = [];
    let vmax = 0,
      rough = 0,
      all = 0;
    for (let f = 0; f < nInt; f++) {
      const a = z[cellZone[owner[f]]],
        b = z[cellZone[neigh[f]]];
      if (!a && !b) continue;
      vmax = Math.max(vmax, speed(a || b, f) / (S.Sm[f] || 1e-300));
      if (a === b) {
        inF.push(f);
        inG.push(dot(a, f));
      } else {
        const p = a ? dot(a, f) : 0,
          n = b ? dot(b, f) : 0;
        rough += Math.abs(p) + Math.abs(n);
        all += (a ? speed(a, f) : 0) + (b ? speed(b, f) : 0);
        if (Math.abs(p) + Math.abs(n) > 1e-9 * ((a ? speed(a, f) : 0) + (b ? speed(b, f) : 0))) mix.push([f, p, n]);
      }
    }
    for (let f = nInt; f < nf; f++) {
      const s = z[cellZone[owner[f]]];
      if (!s) continue;
      vmax = Math.max(vmax, speed(s, f) / (S.Sm[f] || 1e-300));
      const k = S.kind[f - nInt],
        turns = k === MR.KIND.symmetry || (k === WALL && S.zb[S.bz[f - nInt]].frame !== 'lab'),
        q = dot(s, f);
      if (!turns && Math.abs(q) > 1e-9 * speed(s, f)) edge.push([f, q]);
    }
    S.spinData = { f: Int32Array.from(inF), g: Float64Array.from(inG), mix, edge, vmax, rough: all ? rough / all : 0 };
  }

  /* Shear on a turning wall. Solid-body rotation carries no stress, so the speed that shears the fluid at the cell centre is
     u - w x r taken at that centre, not at the wall. lag() is the difference between the two, along the wall. */
  function turning(S) {
    const m = S.m,
      list = [];
    m.zones.forEach((z, q) => {
      const b = S.zb[q];
      if (MR.KIND[b.type] !== WALL || b.slip === 'slip') return;
      for (let f = z.start; f < z.start + z.count; f++) {
        const s = S.spin && S.spin[m.cellZone[m.owner[f]]];
        if (b.motion === 'rotating' || (s && b.motion === 'fixed' && b.frame !== 'lab')) list.push(f);
      }
    });
    return list;
  }
  function lag(S, f) {
    const m = S.m,
      g = S.g,
      i = f - m.nInt,
      q = S.bz[i],
      b = S.zb[q];
    let w;
    if (b.motion === 'rotating') {
      const o = S.ex[q].omega(S.env(f));
      w = S.two ? [0, 0, o] : [o, 0, 0];
    } else w = S.spin[m.cellZone[m.owner[f]]].w;
    const A = S.Sm[f] || 1e-300,
      n = [g.Sx[f] / A, g.Sy[f] / A, g.Sz[f] / A],
      x = -S.rPx[f],
      y = -S.rPy[f],
      z = -S.rPz[f],
      v = [w[1] * z - w[2] * y, w[2] * x - w[0] * z, w[0] * y - w[1] * x],
      vn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
    return v.map((t, k) => t - vn * n[k]);
  }

  MR.solidDefaults = { kt: 237, rho: 2702, cp: 903 }; // aluminium at 300 K
  MR.Thermal = Thermal;

  /* ================= 4. hooks into the solver ================= */
  MR.ext.push({
    id: 'thermal',
    set(S) {
      const m = S.m,
        st = S.s_,
        any = m.cellZones.some(z => z.type === 'solid');
      S.solid = null;
      S.ref0 = 0;
      if (any) {
        S.solid = new Uint8Array(m.nc);
        S.nFluid = 0;
        S.ref0 = -1;
        for (let c = 0; c < m.nc; c++)
          if (isSolid(m, m.cellZone[c])) S.solid[c] = 1;
          else {
            S.nFluid++;
            if (S.ref0 < 0) S.ref0 = c;
          }
        S.ref0 = Math.max(0, S.ref0);
        S.nFluid = Math.max(1, S.nFluid);
        m.zones.forEach((z, q) => {
          const K = MR.KIND[S.zb[q].type];
          if (K === WALL || K === MR.KIND.symmetry) return;
          for (let f = z.start; f < z.start + z.count; f++)
            if (S.solid[m.owner[f]])
              throw Error(
                '"' +
                  z.name +
                  '" lies on the solid "' +
                  m.cellZones[m.cellZone[m.owner[f]]].name +
                  '", so it can only be a wall or a symmetry plane.',
              );
        });
      }
      const more =
          any ||
          (m.pairs && m.pairs.length > 0) ||
          (st.thermal && st.thermal.rad === 'p1') ||
          S.zb.some(b => MR.KIND[b.type] === WALL && +b.eext > 0 && b.thermal !== 'temp'),
        // gas mixtures solve a temperature equation of their own, which knows plain walls only; the main solver looks after convection there
        gases = !!(st.species && st.species.on),
        need = st.models.energy && !gases && (more || S.zb.some(b => MR.KIND[b.type] === WALL && b.thermal === 'convection'));
      S.txStop = gases && st.models.energy && more ? 'Gas mixtures do not work together with solid parts or radiation yet. Switch one of them off.' : null;
      S.tx = need ? S.txKeep || (S.txKeep = new Thermal(S)) : null;
      if (S.tx) S.tx.configure();
      setSpin(S);
      // in a closed vessel hardly anything flows through a cell, and holding cells against that alone lets a stirred tank swing for ever
      if (S.spin && !S.kind.some(k => k !== WALL && k !== MR.KIND.symmetry)) st.methods.pace = 'uniform';
      S.turnWalls = turning(S);
    },
    before(S) {
      if (S.txStop) throw Error(S.txStop);
    },
    // inside a rotating zone the stored mass flux is the one relative to the zone
    flux(S) {
      const d = S.spinData;
      if (d) for (let k = 0; k < d.f.length; k++) S.md[d.f[k]] -= S.rf[d.f[k]] * d.g[k];
    },
    // where the edge of the zone is not perfectly round, the two sides see slightly different fluxes
    pressure(S, b) {
      const d = S.spinData;
      if (!d) return;
      for (const [f, p, n] of d.mix) {
        b[S.m.owner[f]] += S.rf[f] * p;
        b[S.m.neigh[f]] -= S.rf[f] * n;
      }
      for (const [f, q] of d.edge) b[S.m.owner[f]] += S.rhob[f - S.m.nInt] * q;
    },
    reset(S) {
      if (!S.txKeep) return;
      S.txKeep.Tw.fill(300);
      for (const k of ['q', 'qr', 'D', 'B', 'K', 'H', 'Te', 'Q', 'off', 'L', 'Hr', 'rc']) S.txKeep[k].fill(0);
    },
    init(S) {
      const m = S.m;
      if (S.spinData && S.turb && !S.zb.some(b => /inlet|far/.test(b.type))) {
        // nothing flows in, so scale the first turbulence guess on the speed of the rotor
        const U = 0.5 * S.spinData.vmax,
          k = 1.5 * (0.05 * U) ** 2,
          nu = S.mu[0] / S.rho[0];
        S.k.fill(k);
        S.e.fill(S.fam === 'sst' ? k / (nu * 10) : (0.09 * k * k) / (nu * 10));
        S.applyBC();
      }
      if (S.solid) {
        let r = 0;
        for (let c = 0; c < m.nc; c++)
          if (S.solid[c]) S.u[c] = S.v[c] = S.w[c] = S.p[c] = S.mut[c] = 0;
          else r += S.rho[c] / S.nFluid;
        S.rhoOp = r;
        m.cellZones.forEach((z, q) => {
          const c0 = S.s_.cells[z.name];
          if (z.type !== 'solid' || !c0 || c0.T0 === undefined || c0.T0 === '') return;
          const E = MR.expr(c0.T0);
          for (let c = 0; c < m.nc; c++) if (m.cellZone[c] === q) S.T[c] = E({ x: S.g.cx[c], y: S.g.cy[c], z: S.g.cz[c], t: 0 });
        });
        S.applyBC();
        S.flux(true);
      }
      if (S.tx) {
        const { nInt, nf, owner } = m,
          tx = S.tx;
        for (let f = nInt; f < nf; f++) tx.Tw[f - nInt] = S.T[owner[f]];
        if (tx.G) tx.G.fill(-1);
        tx.prepare(new Float64Array(m.nc), new Float64Array(m.nc));
        tx.walls();
        S.applyBC();
      }
    },
    momentum(S, d, bu, bv, bw) {
      const s = S.solid;
      if (S.turnWalls.length && (S.turb || S.comp || S.s_.material.muModel !== 'constant'))
        // the equations carry the full stress in these cases, so the turning walls must too
        for (const f of S.turnWalls) {
          const i = f - S.m.nInt,
            c = S.m.owner[f],
            D = S.mw[i] * S.gD[f],
            v = lag(S, f);
          bu[c] += D * v[0];
          bv[c] += D * v[1];
          bw[c] += D * v[2];
        }
      if (S.spin) {
        const { u, v, w, rho } = S,
          V = S.g.V,
          cz = S.m.cellZone;
        for (let c = 0; c < cz.length; c++) {
          const q = S.spin[cz[c]];
          if (!q) continue;
          const [a, b, e] = q.w,
            r = rho[c] * V[c];
          bu[c] -= r * (b * w[c] - e * v[c]);
          bv[c] -= r * (e * u[c] - a * w[c]);
          bw[c] -= r * (a * v[c] - b * u[c]);
        }
        for (const [f, p, n] of S.spinData.mix) {
          const P = S.m.owner[f],
            N = S.m.neigh[f],
            x = S.fw[f],
            r = S.rf[f];
          for (const [B, q] of [
            [bu, u],
            [bv, v],
            [bw, w],
          ]) {
            const m = x * q[P] + (1 - x) * q[N];
            B[P] += r * p * (m - q[P]);
            B[N] -= r * n * (m - q[N]);
          }
        }
      }
      if (s) for (let c = 0; c < s.length; c++) if (s[c]) bu[c] = bv[c] = bw[c] = 0; // nothing pushes a solid
    },
    energy(S, Su, Sp) {
      if (S.spin && S.comp) {
        // work done by pressure on the turning frame
        const cp = S.s_.material.cp,
          G = S.gr.p,
          g = S.g,
          cz = S.m.cellZone;
        for (let c = 0; c < cz.length; c++) {
          const q = S.spin[cz[c]];
          if (!q) continue;
          const v = q.at(g.cx[c], g.cy[c], g.cz[c]);
          Su[c] -= (v[0] * G[3 * c] + v[1] * G[3 * c + 1] + v[2] * G[3 * c + 2]) / cp;
        }
      }
      if (S.tx) S.tx.prepare(Su, Sp);
    },
    after(S) {
      const d = S.spinData;
      if (d) for (let k = 0; k < d.f.length; k++) S.uf[d.f[k]] += d.g[k]; // the face speed kept for the next iteration is absolute
      const s = S.solid;
      if (s) for (let c = 0; c < s.length; c++) if (s[c]) S.p[c] = 0;
    },
    field(S, name, set) {
      const tx = S.tx;
      if (name === 'relative-velocity-magnitude') {
        const g = S.g,
          { nInt, cellZone } = S.m,
          rel = (c, x, y, z, a, b, e) => {
            const s = S.spin && S.spin[cellZone[c]],
              v = s ? s.at(x, y, z) : [0, 0, 0];
            return Math.hypot(a - v[0], b - v[1], e - v[2]);
          };
        return set(
          c => rel(c, g.cx[c], g.cy[c], g.cz[c], S.u[c], S.v[c], S.w[c]),
          (i, c) => rel(c, g.fx[i + nInt], g.fy[i + nInt], g.fz[i + nInt], S.ub[i], S.vb[i], S.wb[i]),
        );
      }
      if (name === 'incident-radiation')
        return tx && tx.rad
          ? set(
              c => tx.G[c],
              i => tx.Gb[i],
            )
          : set(() => 0);
      if (name === 'radiation-temperature')
        return tx && tx.rad
          ? set(
              c => (Math.max(tx.G[c], 0) / 4 / SIGMA) ** 0.25,
              i => (Math.max(tx.Gb[i], 0) / 4 / SIGMA) ** 0.25,
            )
          : set(
              c => S.T[c],
              i => S.Tb[i],
            );
      if (name === 'radiative-heat-flux')
        return set(
          () => 0,
          i => (tx && S.kind[i] === WALL ? tx.qr[i] : 0),
        );
      if (name === 'heat-transfer-coefficient') {
        const F = S.field('wall-heat-flux').b,
          T0 = num(S.s_.ref.T, 300);
        return set(
          () => 0,
          i => (S.kind[i] === WALL && Math.abs(S.Tb[i] - T0) > 1e-9 ? F[i] / (S.Tb[i] - T0) : 0),
        );
      }
    },
  });
  if (MR.Solver) {
    const P = MR.Solver.prototype,
      field0 = P.field,
      nodes0 = P.toNodes,
      vol0 = P.vol,
      flux0 = P.fluxes,
      force0 = P.forces,
      restore0 = P.restore,
      thermal = /temperature|heat|radiation|coordinate|volume|density|^=/;
    // flow quantities mean nothing inside a solid: say so, so the picture can leave solids blank
    P.field = function (name) {
      const F = field0.call(this, name);
      if ((name === 'wall-shear-stress' || name === 'skin-friction-coefficient') && this.turnWalls && this.turnWalls.length) {
        const R = this.s_.ref,
          k = name === 'wall-shear-stress' ? 1 : 1 / (0.5 * R.rho * R.U * R.U || 1);
        for (const f of this.turnWalls) {
          const i = f - this.m.nInt,
            c = this.m.owner[f],
            A = this.Sm[f] || 1e-300,
            v = lag(this, f),
            n = [this.g.Sx[f] / A, this.g.Sy[f] / A, this.g.Sz[f] / A],
            d = [this.u[c] - this.ub[i] - v[0], this.v[c] - this.vb[i] - v[1], this.w[c] - this.wb[i] - v[2]],
            t = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
          F.b[i] = (k * this.mw[i] * this.gD[f] * Math.hypot(d[0] - t * n[0], d[1] - t * n[1], d[2] - t * n[2])) / A;
        }
      }
      if (this.solid) {
        F.solidless = !thermal.test(name);
        if (name === 'density' && this.tx)
          for (let c = 0; c < F.c.length; c++)
            if (this.solid[c])
              F.c[c] = this.tx.zone[this.m.cellZone[c]].rho({ x: this.g.cx[c], y: this.g.cy[c], z: this.g.cz[c], t: this.time, T: this.T[c] });
      }
      return F;
    };
    P.toNodes = function (F) {
      if (F.solidless && this.m.pairs) {
        const m = this.m,
          b = F.b.slice();
        for (const p of m.pairs) {
          const a = m.zones.find(z => z.name === p.a),
            q = m.zones.find(z => z.name === p.b);
          if (this.solid[m.owner[q.start]] && !this.solid[m.owner[a.start]])
            for (let k = 0; k < a.count; k++) b[q.start + k - m.nInt] = b[a.start + k - m.nInt];
        }
        F = { ...F, b };
      }
      return nodes0.call(this, F);
    };
    P.forces = function (names) {
      const o = force0.call(this, names),
        m = this.m,
        g = this.g,
        R = this.s_.ref;
      if (!this.turnWalls || !this.turnWalls.length || m.axi) return o;
      for (const f of this.turnWalls) {
        const i = f - m.nInt;
        if (!names.includes(m.zones[this.bz[i]].name)) continue;
        const D = -this.mw[i] * this.gD[f],
          [a, b, c] = lag(this, f).map(v => v * D),
          X = g.fx[f] - R.cx,
          Y = g.fy[f] - R.cy,
          Z = g.fz[f] - R.cz;
        o.vx += a;
        o.vy += b;
        o.vz += c;
        o.x += a;
        o.y += b;
        o.z += c;
        o.mx += Y * c - Z * b;
        o.my += Z * a - X * c;
        o.mz += X * b - Y * a;
      }
      return o;
    };
    // heat balance: count what openings radiate (the main solver counts what conducts through inlets)
    P.fluxes = function () {
      const R = flux0.call(this),
        tx = this.tx;
      if (!tx || !tx.rad) return R;
      const m = this.m,
        K = MR.KIND;
      m.zones.forEach((z, q) => {
        const k = K[this.zb[q].type];
        if (k === WALL || k === K.symmetry) return;
        for (let f = z.start; f < z.start + z.count; f++) {
          const i = f - m.nInt;
          R[q].heat += tx.beta(i, f, null) * this.Sm[f] * (4 * SIGMA * this.Tb[i] ** 4 - tx.G[m.owner[f]]);
        }
      });
      return R;
    };
    // optional third argument: only the cells of one cell zone
    P.vol = function (field, how, zone) {
      if (!zone) return vol0.call(this, field, how);
      const q = this.m.cellZones.findIndex(z => z.name === zone),
        F = this.field(field).c,
        V = this.g.V;
      let s = 0,
        W = 0,
        lo = 1e300,
        hi = -1e300;
      for (let c = 0; c < F.length; c++)
        if (this.m.cellZone[c] === q) {
          s += F[c] * V[c];
          W += V[c];
          if (F[c] < lo) lo = F[c];
          if (F[c] > hi) hi = F[c];
        }
      return how === 'integral' ? s : how === 'min' ? lo : how === 'max' ? hi : s / (W || 1);
    };
    P.restore = function (o) {
      restore0.call(this, o);
      if (this.tx) {
        const { nInt, nf, owner, nc } = this.m;
        for (let f = nInt; f < nf; f++) this.tx.Tw[f - nInt] = this.T[owner[f]];
        this.tx.prepare(new Float64Array(nc), new Float64Array(nc));
        this.tx.walls();
        this.applyBC();
      }
    };
  }

  /* ================= settings on screen ================= */
  const F = (path, label, type, extra) => ({ path, label, type, ...extra }),
    energy = s => !!s.models.energy || s.material.density === 'ideal-gas',
    d3 = (s, l, g) => !!g && g.dim === 3,
    p1 = s => energy(s) && !!s.thermal && s.thermal.rad === 'p1',
    turns = s => Object.values(s.cells || {}).some(c => c && Math.abs(+c.omega) > 0),
    // is the cell zone whose settings are l a solid?
    solid = (s, l, g) => {
      const name = Object.keys(s.cells || {}).find(k => s.cells[k] === l),
        z = g && (g.cellZones || []).find(q => q.name === name);
      return !!z && z.type === 'solid';
    },
    fluid = (s, l, g) => !solid(s, l, g),
    is = (...how) => (s, l) => energy(s) && how.includes(l.thermal || 'coupled'),
    T = (term, go, alias, field) => ({ term, go, alias: alias.split('|'), ...(field ? { field } : {}) }),
    K = MR.solidDefaults,
    solids = () => (MR.materials || []).filter(q => q.kind === 'solid' && q.kt > 0), // the library arrives after this file
    solidList = F('mat', 'Material', 'select', {
      def: 'al',
      help: 'Fills in the values below. They can be changed afterwards.',
      show: solid,
      apply: (l, id) => {
        const q = solids().find(q => q.id === id);
        if (q) for (const k of ['kt', 'rho', 'cp']) if (q[k] !== undefined) l[k] = q[k];
      },
    }),
    coupled = side => [
      F('', 'Thermal', 'heading'),
      F('', side ? 'The solid side of a wall between a solid and a fluid.' : 'A wall between a solid and a fluid. Coupled means heat passes through it.', 'note'),
      F('thermal', 'Thermal conditions', 'select', { options: [['coupled', 'Coupled'], ['flux', 'Heat flux'], ['temp', 'Temperature'], ['convection', 'Convection']], show: energy }), // prettier-ignore
      ...(side
        ? []
        : [
            F('R', 'Contact resistance', 'expr', { unit: 'm²·K/W', def: 0, help: 'Zero means perfect contact.', show: is('coupled') }),
            F('q', 'Heat generation at the wall', 'expr', { unit: 'W/m²', def: 0, help: 'Released in the wall itself, for example by a thin heater.', show: is('coupled') }),
          ]),
      F('q', 'Heat flux', 'expr', { unit: 'W/m²', help: 'Into this side. 0 is insulated.', show: is('flux') }),
      F('T', 'Temperature', 'expr', { unit: 'K', show: is('temp') }),
      F('h', 'Heat transfer coefficient', 'expr', { unit: 'W/m²·K', show: is('convection') }),
      F('Tinf', 'Free stream temperature', 'expr', { unit: 'K', show: is('convection') }),
      ...(side ? [] : [F('emis', 'Internal emissivity', 'expr', { def: 1, min: 0, max: 1, show: p1 })]),
    ];
  Object.defineProperty(solidList, 'options', { enumerable: true, get: () => [...solids().map(q => [q.id, q.name]), ['own', 'My own values']] });
  (MR.schemaExt = MR.schemaExt || []).push({
    id: 'thermal',
    panels: [
      {
        id: 'radiation',
        group: 'setup',
        title: 'Radiation',
        alias: ['thermal radiation', 'P1', 'P-1', 'absorbing gas', 'emissivity'],
        fields: [
          F('', 'Turn on the energy equation under Models first.', 'note', { show: s => !energy(s) }),
          F('thermal.rad', 'Model', 'select', { def: '', options: [['', 'Off'], ['p1', 'P1']], show: energy }), // prettier-ignore
          F('thermal.a', 'Absorption coefficient', 'number', { unit: '1/m', def: 0.2, min: 0, help: 'How strongly the gas absorbs and gives off radiation.', show: p1 }),
          F('thermal.scat', 'Scattering coefficient', 'number', { unit: '1/m', def: 0, min: 0, show: p1 }),
          F('thermal.aniso', 'Forward scattering factor', 'number', { def: 0, min: -1, max: 1, help: '-1 is all backward, 0 is even, 1 is all forward.', show: s => p1(s) && +s.thermal.scat > 0 }),
          F('', 'P1 suits smoky or large gas volumes, where the absorption coefficient times the size of the space is about 1 or more. Through clear air it reads too high. Inlets and outlets count as black at their own temperature.', 'note', { show: p1 }), // prettier-ignore
        ],
      },
    ],
    cellTypes: [['fluid', 'Fluid'], ['solid', 'Solid']], // prettier-ignore
    cell: [
      F('', 'Solid Material', 'heading', { show: solid }),
      solidList,
      F('kt', 'Thermal conductivity', 'expr', { unit: 'W/m·K', def: K.kt, help: 'A number, or a formula in T, x, y and z.', show: solid }),
      F('rho', 'Density', 'expr', { unit: 'kg/m³', def: K.rho, help: 'Only matters while temperatures change with time.', show: solid }),
      F('cp', 'Specific heat Cp', 'expr', { unit: 'J/kg·K', def: K.cp, show: solid }),
      F('T0', 'Initial temperature', 'expr', { unit: 'K', opt: 1, help: 'Leave empty to start with the rest of the domain.', show: solid }),
      F('', 'Frame Motion', 'heading', { show: fluid }),
      F('omega', 'Rotational velocity', 'number', { unit: 'rad/s', opt: 1, alias: ['moving reference frame', 'MRF'], help: 'The flow in this zone is solved in a frame that turns with it. Counter-clockwise is positive in 2D. Walls inside turn along.', show: fluid }), // prettier-ignore
      ...['x', 'y', 'z'].map(q => F('o' + q, 'Rotation-axis origin ' + q, 'number', { unit: 'm', def: 0, show: (s, l, g) => fluid(s, l, g) && Math.abs(+(l || {}).omega) > 0 && (q !== 'z' || d3(s, l, g)) })), // prettier-ignore
      ...['x', 'y', 'z'].map(q => F('a' + q, 'Rotation-axis direction ' + q, 'number', { def: q === 'z' ? 1 : 0, show: (s, l, g) => d3(s, l, g) && fluid(s, l, g) && Math.abs(+(l || {}).omega) > 0 })), // prettier-ignore
    ],
    bcTypes: [['interface', 'Coupled Wall'], ['interface-back', 'Coupled Wall, Solid Side']], // prettier-ignore
    bc: {
      interface: coupled(false),
      'interface-back': coupled(true),
      wall: [
        F('', 'Radiation', 'heading', { show: energy }),
        F('emis', 'Internal emissivity', 'expr', { def: 1, min: 0, max: 1, show: p1 }),
        F('eext', 'External emissivity', 'expr', { def: 0, min: 0, max: 1, help: 'Above 0, the outside of this wall also radiates to its surroundings.', show: (s, l) => energy(s) && l.thermal !== 'temp' }),
        F('Tsur', 'External radiation temperature', 'expr', { unit: 'K', def: 300, show: (s, l) => energy(s) && l.thermal !== 'temp' && !(+l.eext === 0 || l.eext === undefined || l.eext === '') }),
        F('', 'Rotating Zone', 'heading', { show: turns }),
        F('frame', 'Stationary relative to', 'select', { def: 'zone', options: [['zone', 'Adjacent Cell Zone'], ['lab', 'Absolute']], help: 'Only matters for a wall that touches a rotating zone. A casing that stands still is Absolute.', show: (s, l) => turns(s) && (l.motion || 'fixed') === 'fixed' }), // prettier-ignore
      ],
    },
    results: [
      { id: 'relative-velocity-magnitude', label: 'Relative Velocity Magnitude', unit: 'm/s', group: 'Velocity', show: turns },
      { id: 'incident-radiation', label: 'Incident Radiation', unit: 'W/m²', group: 'Radiation', show: p1 },
      { id: 'radiation-temperature', label: 'Radiation Temperature', unit: 'K', group: 'Radiation', show: p1 },
      { id: 'radiative-heat-flux', label: 'Radiation Heat Flux', unit: 'W/m²', group: 'Wall Values', wall: true, show: p1 },
    ],
    search: [
      T('Radiation', 'radiation', 'thermal radiation|P-1|P1|absorption coefficient|emissivity|radiative heat transfer|participating medium'),
      T('Conjugate Heat Transfer', 'cells', 'CHT|solid heat conduction|solid zone|heat sink|fin|solid part|conduction in solids'),
      T('Coupled Wall', 'bcs', 'wall between solid and fluid|two-sided wall|wall-shadow|shadow wall|contact resistance|interface wall'),
      T('Moving Reference Frame', 'cells', 'MRF|rotating zone|frame motion|multiple reference frame|rotor|impeller|stirrer|propeller|frozen rotor'),
      T('External Radiation', 'bcs', 'radiation to surroundings|external emissivity|wall radiation outside'),
    ],
    limits: {
      remove: ['solids', 'radiation', 'rotation'],
      add: [
        { id: 'radiation-p1', text: 'Radiation other than P1: no view factors between surfaces, no beams, no sun.' },
        { id: 'swirl-axi', text: 'Rotating zones and swirl in axisymmetric cases. Use a 3D mesh.' },
      ],
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
