/* Rillwork CAD: reads parts, checks and repairs them, splits the skin into named faces, and meshes the flow around or inside them.
   Cells come from an octree refined toward the surface. Boundary points are then moved onto the real surface and wall layers are added.
   No DOM code: this file runs in the worker and, for light work, on the page. Lengths are metres once a part has been prepared. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const cad = (MR.cad = MR.cad || {});
  const now = () => (G.performance && performance.now ? performance.now() : Date.now());

  /* ---------- small containers ---------- */
  class Grow {
    constructor(T = Int32Array, cap = 1024) {
      this.T = T;
      this.a = new T(cap);
      this.n = 0;
    }
    push(v) {
      if (this.n === this.a.length) {
        const b = new this.T(this.a.length * 2);
        b.set(this.a);
        this.a = b;
      }
      this.a[this.n] = v;
      return this.n++;
    }
    out() {
      return this.a.slice(0, this.n);
    }
  }
  // whole number (up to 2^53) -> integer, open addressing
  class NumMap {
    constructor(cap = 1024) {
      let n = 64;
      while (n < cap * 1.7) n *= 2;
      this.init(n);
    }
    init(n) {
      this.mask = n - 1;
      this.k = new Float64Array(n).fill(-1);
      this.v = new Int32Array(n);
      this.size = 0;
    }
    slot(x) {
      let h = Math.imul((x >>> 0) ^ Math.imul((x / 4294967296) | 0, 0x9e3779b1), 0x85ebca6b);
      h ^= h >>> 13;
      h = Math.imul(h, 0xc2b2ae35);
      h ^= h >>> 16;
      const { k, mask } = this;
      let i = h & mask;
      while (k[i] !== -1 && k[i] !== x) i = (i + 1) & mask;
      return i;
    }
    get(x) {
      const i = this.slot(x);
      return this.k[i] === x ? this.v[i] : -1;
    }
    set(x, v) {
      let i = this.slot(x);
      if (this.k[i] !== x) {
        if (this.size * 10 > this.mask * 7) {
          const { k, v: w } = this;
          this.init((this.mask + 1) * 2);
          for (let j = 0; j < k.length; j++)
            if (k[j] !== -1) {
              const q = this.slot(k[j]);
              this.k[q] = k[j];
              this.v[q] = w[j];
              this.size++;
            }
          i = this.slot(x);
        }
        this.k[i] = x;
        this.size++;
      }
      this.v[i] = v;
    }
  }
  const slug = s =>
    String(s || '')
      .trim()
      .replace(/\.[A-Za-z0-9]{2,5}$/, '')
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
      .slice(0, 40);
  const plural = (n, w) => n.toLocaleString('en-US') + ' ' + w + (n === 1 ? '' : 's');
  const UNITS = { m: 1, cm: 0.01, mm: 0.001, um: 1e-6, in: 0.0254, ft: 0.3048 };
  cad.units = UNITS;

  /* ---------- reading files ----------
   A raw part is {name, pts:Float64Array, tri:Int32Array, solid:Int32Array (per triangle), solids:[names], unit?, cadFace?} */
  function rawPart(name, pts, tri, solid, solids, extra) {
    return { name, pts: Float64Array.from(pts), tri: Int32Array.from(tri), solid: Int32Array.from(solid), solids, ...extra };
  }
  function readSTL(u8, name) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength),
      n = u8.length >= 84 ? dv.getUint32(80, true) : 0;
    const head = new TextDecoder().decode(u8.subarray(0, 600)),
      looksText = /^\s*solid/i.test(head) && /facet|endsolid/i.test(head);
    if (n > 0 && (84 + 50 * n === u8.length || (!looksText && 84 + 50 * n <= u8.length))) {
      const pts = new Float64Array(9 * n);
      for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) pts[9 * i + k] = dv.getFloat32(96 + 50 * i + 4 * k, true);
      return rawPart(
        name,
        pts,
        Int32Array.from({ length: 3 * n }, (_, i) => i),
        new Int32Array(n),
        [slug(name) || 'part'],
      );
    }
    const text = new TextDecoder().decode(u8),
      pts = new Grow(Float64Array, 65536),
      solid = new Grow(Int32Array, 8192),
      solids = [];
    const re = /\b(endsolid|solid)\b[ \t]*([^\r\n]*)|vertex\s+([-+.\dEe]+)\s+([-+.\dEe]+)\s+([-+.\dEe]+)/g;
    let m,
      cur = -1;
    while ((m = re.exec(text))) {
      if (m[1] === 'solid') {
        cur = solids.length;
        solids.push(slug(m[2]) || (cur ? 'part-' + (cur + 1) : slug(name) || 'part'));
      } else if (!m[1]) {
        if (cur < 0) {
          cur = 0;
          solids.push(slug(name) || 'part');
        }
        pts.push(+m[3]);
        pts.push(+m[4]);
        pts.push(+m[5]);
        if (pts.n % 9 === 0) solid.push(cur);
      }
    }
    if (!pts.n || pts.n % 9) throw Error('That STL file could not be read. Export it again as binary STL.');
    return rawPart(
      name,
      pts.out(),
      Int32Array.from({ length: pts.n / 3 }, (_, i) => i),
      solid.out(),
      uniq(solids),
    );
  }
  function uniq(names) {
    const seen = {};
    return names.map(n => {
      if (!seen[n]) {
        seen[n] = 1;
        return n;
      }
      let k = 2;
      while (seen[n + '-' + k]) k++;
      seen[n + '-' + k] = 1;
      return n + '-' + k;
    });
  }
  function readOBJ(u8, name) {
    const pts = new Grow(Float64Array, 65536),
      tri = new Grow(Int32Array, 65536),
      solid = new Grow(Int32Array, 8192),
      solids = [],
      by = {};
    let cur = -1;
    const use = s => {
      if (by[s] === undefined) {
        by[s] = solids.length;
        solids.push(s);
      }
      cur = by[s];
    };
    for (const line of new TextDecoder().decode(u8).split('\n')) {
      const t = line.trim().split(/\s+/);
      if (t[0] === 'v') {
        pts.push(+t[1]);
        pts.push(+t[2]);
        pts.push(+t[3]);
      } else if (t[0] === 'o' || t[0] === 'g') use(slug(t.slice(1).join(' ')) || 'part-' + (solids.length + 1));
      else if (t[0] === 'f') {
        if (cur < 0) use(slug(name) || 'part');
        const v = t.slice(1).map(q => {
          const i = parseInt(q, 10);
          return i < 0 ? pts.n / 3 + i : i - 1;
        });
        for (let k = 1; k + 1 < v.length; k++) {
          tri.push(v[0]);
          tri.push(v[k]);
          tri.push(v[k + 1]);
          solid.push(cur);
        }
      }
    }
    if (!tri.n) throw Error('No faces were found in that OBJ file.');
    return dropEmpty(rawPart(name, pts.out(), tri.out(), solid.out(), solids));
  }
  function dropEmpty(p) {
    const used = p.solids.map(() => -1),
      names = [];
    for (const s of p.solid) if (used[s] < 0) used[s] = 1;
    let k = 0;
    p.solids.forEach((n, i) => {
      if (used[i] > 0) {
        used[i] = k++;
        names.push(n);
      }
    });
    for (let i = 0; i < p.solid.length; i++) p.solid[i] = used[p.solid[i]];
    p.solids = uniq(names);
    return p;
  }
  // zip reader for 3MF: central directory, stored or deflated entries
  async function unzip(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let e = u8.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw Error('That 3MF file is damaged.');
    const out = {};
    let p = dv.getUint32(e + 16, true);
    const n = dv.getUint16(e + 10, true);
    for (let i = 0; i < n; i++) {
      const method = dv.getUint16(p + 10, true),
        size = dv.getUint32(p + 20, true),
        nl = dv.getUint16(p + 28, true),
        xl = dv.getUint16(p + 30, true),
        cl = dv.getUint16(p + 32, true),
        at = dv.getUint32(p + 42, true),
        nm = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
      const st = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true),
        raw = u8.subarray(st, st + size);
      out[nm] = async () =>
        method === 0
          ? raw
          : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      p += 46 + nl + xl + cl;
    }
    return out;
  }
  async function read3MF(u8, name) {
    const z = await unzip(u8),
      key = Object.keys(z).find(k => /3dmodel\.model$/i.test(k));
    if (!key) throw Error('No model was found inside that 3MF file.');
    const xml = new TextDecoder().decode(await z[key]()),
      unit = { micron: 'um', millimeter: 'mm', centimeter: 'cm', inch: 'in', foot: 'ft', meter: 'm' }[
        (/<model[^>]*\bunit="(\w+)"/.exec(xml) || [])[1] || 'millimeter'
      ];
    const at = (s, k) => (new RegExp('\\b' + k + '="([^"]*)"').exec(s) || [])[1],
      objs = {};
    let m;
    const reO = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
    while ((m = reO.exec(xml))) {
      const v = [],
        t = [],
        c = [];
      let q;
      const rv = /<vertex\b([^>]*)\/?>/g,
        rt = /<triangle\b([^>]*)\/?>/g,
        rc = /<component\b([^>]*)\/?>/g;
      while ((q = rv.exec(m[2]))) v.push(+at(q[1], 'x'), +at(q[1], 'y'), +at(q[1], 'z'));
      while ((q = rt.exec(m[2]))) t.push(+at(q[1], 'v1'), +at(q[1], 'v2'), +at(q[1], 'v3'));
      while ((q = rc.exec(m[2]))) c.push([at(q[1], 'objectid'), at(q[1], 'transform')]);
      objs[at(m[1], 'id')] = { name: at(m[1], 'name'), v, t, c };
    }
    const I = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      T = s => (s ? s.trim().split(/\s+/).map(Number) : I),
      mul = (a, b) => {
        const r = [];
        for (let i = 0; i < 4; i++)
          for (let j = 0; j < 3; j++) r.push(a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j] + (i === 3 ? b[9 + j] : 0));
        return r;
      };
    const pts = [],
      tri = [],
      solid = [],
      solids = [];
    const put = (id, M) => {
      const o = objs[id];
      if (!o) return;
      if (o.t.length) {
        const b = pts.length / 3;
        for (let i = 0; i < o.v.length; i += 3)
          for (let j = 0; j < 3; j++) pts.push(o.v[i] * M[j] + o.v[i + 1] * M[3 + j] + o.v[i + 2] * M[6 + j] + M[9 + j]);
        for (const k of o.t) tri.push(b + k);
        for (let i = 0; i < o.t.length / 3; i++) solid.push(solids.length);
        solids.push(slug(o.name) || 'part-' + (solids.length + 1));
      }
      for (const [i, t] of o.c) put(i, mul(T(t), M));
    };
    const reI = /<item\b([^>]*)\/?>/g;
    while ((m = reI.exec(xml))) put(at(m[1], 'objectid'), T(at(m[1], 'transform')));
    if (!tri.length) throw Error('That 3MF file has no triangles in it.');
    return rawPart(name, pts, tri, solid, uniq(solids), { unit });
  }
  cad.formats = ['stl', 'obj', '3mf', 'step', 'stp', 'iges', 'igs', 'brep'];
  cad.isStep = name => /\.(step|stp|iges|igs|brep|brp)$/i.test(name);
  // STL, OBJ and 3MF bytes to a raw part. STEP and IGES go through cad.readStep.
  cad.read = async function (name, data) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (/\.obj$/i.test(name)) return readOBJ(u8, name);
    if (/\.3mf$/i.test(name)) return read3MF(u8, name);
    if (cad.isStep(name)) throw Error('STEP and IGES files need the STEP reader.');
    if (/\.(sldprt|sldasm|f3d|ipt|catpart|prt|x_t|dwg)$/i.test(name))
      throw Error('That is a native CAD file. Export it as STEP or STL and open that instead.');
    return readSTL(u8, name);
  };

  /* ---------- checking and repair ---------- */
  function weld(P, I, tol) {
    const n = P.length / 3,
      id = new Int32Array(n),
      c = 4 * tol,
      out = new Grow(Float64Array, Math.max(64, n));
    let sz = 64;
    while (sz < n * 1.5) sz *= 2;
    const head = new Int32Array(sz).fill(-1),
      next = new Grow(Int32Array, Math.max(64, n >> 1)),
      H = (i, j, k) => {
        let h = Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791);
        h ^= h >>> 15;
        return h & (sz - 1);
      };
    for (let q = 0; q < n; q++) {
      const x = P[3 * q],
        y = P[3 * q + 1],
        z = P[3 * q + 2],
        i0 = Math.floor(x / c - 0.5),
        j0 = Math.floor(y / c - 0.5),
        k0 = Math.floor(z / c - 0.5);
      let hit = -1;
      for (let i = i0; i < i0 + 2 && hit < 0; i++)
        for (let j = j0; j < j0 + 2 && hit < 0; j++)
          for (let k = k0; k < k0 + 2 && hit < 0; k++)
            for (let e = head[H(i, j, k)]; e >= 0; e = next.a[e]) {
              const a = out.a;
              if ((a[3 * e] - x) ** 2 + (a[3 * e + 1] - y) ** 2 + (a[3 * e + 2] - z) ** 2 <= tol * tol) {
                hit = e;
                break;
              }
            }
      if (hit < 0) {
        hit = out.n / 3;
        out.push(x);
        out.push(y);
        out.push(z);
        const h = H(Math.floor(x / c), Math.floor(y / c), Math.floor(z / c));
        next.push(head[h]);
        head[h] = hit;
      }
      id[q] = hit;
    }
    return { pts: out.out(), tri: Int32Array.from(I, v => id[v]) };
  }
  // a length in words
  const mm = v => {
    const q = +(v / UNITS.mm).toPrecision(4);
    return q >= 1000 ? +v.toPrecision(4) + ' m' : q + ' mm';
  };
  function boundsOf(P) {
    const lo = [1e300, 1e300, 1e300],
      hi = [-1e300, -1e300, -1e300];
    for (let i = 0; i < P.length; i += 3)
      for (let d = 0; d < 3; d++) {
        const v = P[i + d];
        if (v < lo[d]) lo[d] = v;
        if (v > hi[d]) hi[d] = v;
      }
    return { lo, hi, L: Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) };
  }
  // edge table: for each undirected edge its two ends, the first two uses (3*triangle + corner), and how many triangles share it
  function edgeTable(I, np) {
    const nt = I.length / 3,
      map = new NumMap(nt * 1.6),
      a = new Grow(Int32Array, nt * 2),
      b = new Grow(Int32Array, nt * 2),
      u = new Grow(Int32Array, nt * 2),
      v = new Grow(Int32Array, nt * 2),
      c = new Grow(Int32Array, nt * 2),
      of = new Int32Array(3 * nt);
    for (let t = 0; t < nt; t++)
      for (let k = 0; k < 3; k++) {
        const p = I[3 * t + k],
          q = I[3 * t + ((k + 1) % 3)],
          key = p < q ? p * np + q : q * np + p;
        let e = map.get(key);
        if (e < 0) {
          e = a.n;
          map.set(key, e);
          a.push(Math.min(p, q));
          b.push(Math.max(p, q));
          u.push(3 * t + k);
          v.push(-1);
          c.push(1);
        } else {
          if (c.a[e] === 1) v.a[e] = 3 * t + k;
          c.a[e]++;
        }
        of[3 * t + k] = e;
      }
    return { n: a.n, a: a.a, b: b.a, u: u.a, v: v.a, c: c.a, of };
  }
  const triArea = (P, I, t, o) => {
    const a = 3 * I[3 * t],
      b = 3 * I[3 * t + 1],
      c = 3 * I[3 * t + 2],
      ux = P[b] - P[a],
      uy = P[b + 1] - P[a + 1],
      uz = P[b + 2] - P[a + 2],
      vx = P[c] - P[a],
      vy = P[c + 1] - P[a + 1],
      vz = P[c + 2] - P[a + 2];
    o[0] = (uy * vz - uz * vy) / 2;
    o[1] = (uz * vx - ux * vz) / 2;
    o[2] = (ux * vy - uy * vx) / 2;
    return Math.hypot(o[0], o[1], o[2]);
  };
  const solidAngle = (P, I, t, x, y, z) => {
    const a = 3 * I[3 * t],
      b = 3 * I[3 * t + 1],
      c = 3 * I[3 * t + 2];
    return angleOf(P[a] - x, P[a + 1] - y, P[a + 2] - z, P[b] - x, P[b + 1] - y, P[b + 2] - z, P[c] - x, P[c + 1] - y, P[c + 2] - z);
  };
  function angleOf(ax, ay, az, bx, by, bz, cx, cy, cz) {
    // signed solid angle of a triangle seen from the origin
    const A = Math.sqrt(ax * ax + ay * ay + az * az),
      B = Math.sqrt(bx * bx + by * by + bz * bz),
      C = Math.sqrt(cx * cx + cy * cy + cz * cz),
      det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    return 2 * Math.atan2(det, A * B * C + (ax * bx + ay * by + az * bz) * C + (bx * cx + by * cy + bz * cz) * A + (cx * ax + cy * ay + cz * az) * B);
  }
  const STILL = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  /* Weld, drop empty triangles, make every shell face the same way (outward), place in metres, and describe what was found.
     o = {unit, scale, rot}: file unit, an extra factor, and a 3 by 3 turning matrix (rows first). The cleaned part in file units stays in part.raw,
     so it can be placed again, packed into a case file and rebuilt with the same result. */
  cad.prepare = function (raw, o = {}) {
    const unit = o.unit || raw.unit || 'mm',
      scale = o.scale === undefined || o.scale === '' ? 1 : +o.scale,
      rot = o.rot || STILL,
      k = UNITS[unit] * scale;
    if (!UNITS[unit]) throw Error('Unknown unit "' + unit + '". Use m, cm, mm, in or ft.');
    if (!(scale > 0) || !isFinite(scale)) throw Error('The scale must be a positive number.');
    for (const v of raw.pts) if (!isFinite(v)) throw Error('The part has points that are not numbers. Export it again.');
    // single precision, as in the usual files: a part read back from a case then gives exactly the same mesh
    const W = raw.clean ? raw : weld(raw.pts, raw.tri, 1e-7 * (boundsOf(raw.pts).L || 1)),
      P0 = raw.clean ? raw.pts : Float32Array.from(W.pts),
      P = new Float64Array(P0.length);
    for (let i = 0; i < P.length; i += 3)
      for (let d = 0; d < 3; d++) P[i + d] = k * (rot[3 * d] * P0[i] + rot[3 * d + 1] * P0[i + 1] + rot[3 * d + 2] * P0[i + 2]);
    const B = boundsOf(P),
      np = P.length / 3,
      A = [0, 0, 0],
      keep = [];
    let nt0 = raw.tri.length / 3,
      dropped = 0;
    const seen = new Set();
    for (let t = 0; t < nt0; t++) {
      const a = W.tri[3 * t],
        b = W.tri[3 * t + 1],
        c = W.tri[3 * t + 2];
      if (a === b || b === c || a === c || triArea(P, W.tri, t, A) < 1e-18 * B.L * B.L) {
        dropped++;
        continue;
      }
      const s = [a, b, c].sort((x, y) => x - y),
        key = s[0] * np * 1.0 + s[1] + ':' + s[2];
      if (seen.has(key)) {
        dropped++;
        continue;
      }
      seen.add(key);
      keep.push(t);
    }
    if (!keep.length) throw Error('That file has no usable triangles.');
    const nt = keep.length,
      I = new Int32Array(3 * nt),
      solid = new Int32Array(nt),
      cf = raw.cadFace ? new Int32Array(nt) : null;
    keep.forEach((t, i) => {
      I[3 * i] = W.tri[3 * t];
      I[3 * i + 1] = W.tri[3 * t + 1];
      I[3 * i + 2] = W.tri[3 * t + 2];
      solid[i] = raw.solid[t];
      if (cf) cf[i] = raw.cadFace[t];
    });
    const E = edgeTable(I, np),
      dir = u => (I[u] < I[3 * ((u / 3) | 0) + (((u % 3) + 1) % 3)] ? 1 : 0);
    // walk each shell across its two-sided edges and flip triangles that disagree
    const comp = new Int32Array(nt).fill(-1),
      flip = new Uint8Array(nt),
      shells = [];
    let flipped = raw.found ? raw.found.flipped : 0;
    if (raw.found) dropped = raw.found.dropped;
    for (let s = 0; s < nt; s++) {
      if (comp[s] >= 0) continue;
      const id = shells.length,
        list = [s];
      comp[s] = id;
      let nf = 0;
      for (let h = 0; h < list.length; h++) {
        const t = list[h];
        for (let q = 0; q < 3; q++) {
          const e = E.of[3 * t + q];
          if (E.c[e] !== 2) continue;
          const u = E.u[e],
            v = E.v[e],
            w = ((u / 3) | 0) === t ? v : u,
            n = (w / 3) | 0;
          if (comp[n] >= 0 || n === t) continue;
          comp[n] = id;
          flip[n] = dir(u) !== dir(v) ? flip[t] : 1 - flip[t];
          nf += flip[n];
          list.push(n);
        }
      }
      if (nf * 2 > list.length) {
        for (const t of list) flip[t] = 1 - flip[t];
        nf = list.length - nf;
      }
      shells.push({ list, nf });
    }
    const turn = t => {
      const v = I[3 * t + 1];
      I[3 * t + 1] = I[3 * t + 2];
      I[3 * t + 2] = v;
    };
    for (let t = 0; t < nt; t++)
      if (flip[t]) {
        turn(t);
        flipped++;
      }
    const vol = L => {
      let v = 0;
      for (const t of L) {
        const a = 3 * I[3 * t],
          b = 3 * I[3 * t + 1],
          c = 3 * I[3 * t + 2];
        v +=
          ((P[a] - B.lo[0]) * ((P[b + 1] - B.lo[1]) * (P[c + 2] - B.lo[2]) - (P[b + 2] - B.lo[2]) * (P[c + 1] - B.lo[1])) +
            (P[a + 1] - B.lo[1]) * ((P[b + 2] - B.lo[2]) * (P[c] - B.lo[0]) - (P[b] - B.lo[0]) * (P[c + 2] - B.lo[2])) +
            (P[a + 2] - B.lo[2]) * ((P[b] - B.lo[0]) * (P[c + 1] - B.lo[1]) - (P[b + 1] - B.lo[1]) * (P[c] - B.lo[0]))) /
          6;
      }
      return v;
    };
    for (const S of shells) {
      S.vol = vol(S.list);
      const lo = [1e300, 1e300, 1e300],
        hi = [-1e300, -1e300, -1e300];
      for (const t of S.list)
        for (let q = 0; q < 3; q++)
          for (let d = 0; d < 3; d++) {
            const v = P[3 * I[3 * t + q] + d];
            if (v < lo[d]) lo[d] = v;
            if (v > hi[d]) hi[d] = v;
          }
      S.lo = lo;
      S.hi = hi;
      S.solid = solid[S.list[0]];
    }
    // outermost shells must face outward; a shell inside another one of the same solid is a cavity and must face inward
    if (shells.length < 400)
      for (const S of shells) {
        const a = 3 * I[3 * S.list[0]],
          x = P[a],
          y = P[a + 1],
          z = P[a + 2];
        let depth = 0;
        for (const Q of shells) {
          if (
            Q === S ||
            Q.solid !== S.solid ||
            x < Q.lo[0] ||
            y < Q.lo[1] ||
            z < Q.lo[2] ||
            x > Q.hi[0] ||
            y > Q.hi[1] ||
            z > Q.hi[2] ||
            Math.abs(Q.vol) <= Math.abs(S.vol)
          )
            continue;
          let w = 0;
          for (const t of Q.list) w += solidAngle(P, I, t, x, y, z);
          if (Math.abs(w) > 2 * Math.PI) depth++;
        }
        S.cavity = depth % 2 === 1;
        if (S.vol < 0 !== S.cavity && Math.abs(S.vol) > 0) {
          S.list.forEach(turn);
          S.vol = -S.vol;
          flipped += S.nf ? 0 : S.list.length;
        }
      }
    // open edges, grouped into holes. The width of a hole is four times its area over its rim: a long crack is narrow, however long it is.
    let open = 0,
      multi = 0;
    const link = new Map();
    for (let e = 0; e < E.n; e++) {
      if (E.c[e] === 1) {
        const t = 3 * ((E.u[e] / 3) | 0),
          k = [0, 1, 2].find(q => I[t + q] === E.a[e]),
          on = I[t + ((k + 1) % 3)] === E.b[e] ? [E.a[e], E.b[e]] : [E.b[e], E.a[e]];
        open++;
        for (const v of on) (link.get(v) || link.set(v, []).get(v)).push(on);
      } else if (E.c[e] > 2) multi++;
    }
    const holes = [],
      done = new Set();
    for (const s of link.keys()) {
      if (done.has(s)) continue;
      const st = [s],
        rim = new Set(),
        at = [0, 0, 0],
        v = [0, 0, 0];
      let len = 0;
      done.add(s);
      while (st.length)
        for (const e of link.get(st.pop())) {
          rim.add(e);
          for (const q of e)
            if (!done.has(q)) {
              done.add(q);
              st.push(q);
            }
        }
      for (const [i, j] of rim) {
        const a = [0, 1, 2].map(d => P[3 * i + d] - P[3 * s + d]),
          c = [0, 1, 2].map(d => P[3 * j + d] - P[3 * s + d]),
          l = Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]);
        len += l;
        v[0] += (a[1] * c[2] - a[2] * c[1]) / 2;
        v[1] += (a[2] * c[0] - a[0] * c[2]) / 2;
        v[2] += (a[0] * c[1] - a[1] * c[0]) / 2;
        for (let d = 0; d < 3; d++) at[d] += l * (P[3 * s + d] + (a[d] + c[d]) / 2);
      }
      holes.push({ size: (4 * Math.hypot(...v)) / (len || 1), at: at.map(x => x / (len || 1)) });
    }
    let ar = 0,
      volume = 0;
    for (let t = 0; t < nt; t++) ar += triArea(P, I, t, A);
    for (const S of shells) volume += S.vol;
    const b = boundsOf(P),
      size = b.hi.map((v, d) => v - b.lo[d]),
      says = [];
    says.push(
      `${plural(nt, 'triangle')} in ${plural(shells.length, 'closed skin'.replace('closed ', open ? '' : 'closed '))}, ${size.map(mm).join(' × ')}.`,
    );
    if (open) {
      holes.sort((x, y) => y.size - x.size);
      says.push(
        `The skin is not closed: ${plural(holes.length, 'gap')}, ` +
          (holes[0].size < 1e-4 * b.L
            ? 'only hairline cracks, which do no harm.'
            : `the widest about ${mm(holes[0].size)}. Gaps smaller than a cell are tolerated; close wider ones in CAD.`),
      );
    } else says.push('The skin is closed.');
    if (multi) says.push(`${plural(multi, 'edge')} ${multi === 1 ? 'is' : 'are'} shared by more than two triangles, so some faces touch or overlap.`);
    if (flipped) says.push(`${plural(flipped, 'triangle')} faced the wrong way and ${flipped === 1 ? 'was' : 'were'} turned over.`);
    if (dropped) says.push(`${plural(dropped, 'empty or repeated triangle')} ${dropped === 1 ? 'was' : 'were'} removed.`);
    if (b.L > 200 || b.L < 1e-4) says.push(`The part is ${mm(b.L)} long. If that looks wrong, change the file units.`);
    return {
      name: slug(raw.name) || 'part',
      file: raw.name,
      unit,
      pts: P,
      tri: I,
      solid,
      solids: raw.solids,
      cadFace: cf,
      raw: { name: raw.name, unit: raw.unit, pts: P0, tri: I, solid, solids: raw.solids, cadFace: cf, clean: true, found: { flipped, dropped } },
      place: { unit, scale, rot: rot.slice() },
      gaps: holes,
      bounds: { lo: b.lo, hi: b.hi },
      report: {
        triangles: nt,
        points: np,
        shells: shells.length,
        closed: !open,
        openEdges: open,
        holes: holes.length,
        largestHole: holes[0] ? holes[0].size : 0,
        sharedEdges: multi,
        flipped,
        dropped,
        area: ar,
        volume,
        size,
        says,
      },
    };
  };

  /* ---------- splitting the skin into faces ---------- */
  class Union {
    constructor(n) {
      this.p = Int32Array.from({ length: n }, (_, i) => i);
    }
    find(i) {
      const p = this.p;
      while (p[i] !== i) {
        p[i] = p[p[i]];
        i = p[i];
      }
      return i;
    }
    join(a, b) {
      a = this.find(a);
      b = this.find(b);
      if (a !== b) this.p[Math.max(a, b)] = Math.min(a, b);
    }
  }
  /* Adds face (Int32Array per triangle) and faces [{name, area, flat, center, normal, count}] to a prepared part, plus the sharp edges between faces.
   by: 'face' splits at edges sharper than `angle` degrees and pulls out flat areas; 'part' gives one face per named solid; 'cad' keeps the CAD faces of a STEP file. */
  cad.split = function (part, o = {}) {
    const by = o.by || 'face',
      { pts: P, tri: I, solid } = part,
      nt = I.length / 3,
      np = P.length / 3,
      E = edgeTable(I, np),
      N = new Float64Array(3 * nt),
      Ar = new Float64Array(nt),
      A = [0, 0, 0],
      cosA = Math.cos(((o.angle || 30) * Math.PI) / 180);
    let tot = 0;
    for (let t = 0; t < nt; t++) {
      const a = (Ar[t] = triArea(P, I, t, A));
      tot += a;
      for (let d = 0; d < 3; d++) N[3 * t + d] = A[d] / (a || 1);
    }
    const U = new Union(nt),
      pair = e => [(E.u[e] / 3) | 0, (E.v[e] / 3) | 0],
      far = P.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    // slivers have no usable direction, so each one goes with the neighbour across its longest side
    const mate = new Map();
    for (let t = 0; t < nt; t++) {
      let l = 0,
        q = 0;
      for (let k = 0; k < 3; k++) {
        const a = 3 * I[3 * t + k],
          b = 3 * I[3 * t + ((k + 1) % 3)],
          d = Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]);
        if (d > l) {
          l = d;
          q = k;
        }
      }
      if (2 * Ar[t] < 2e-6 * far * l) mate.set(t, E.of[3 * t + q]);
    }
    const dot = (a, b, e) => {
      if (mate.size && (mate.has(a) || mate.has(b))) return mate.get(a) === e || mate.get(b) === e ? 1 : -1;
      return N[3 * a] * N[3 * b] + N[3 * a + 1] * N[3 * b + 1] + N[3 * a + 2] * N[3 * b + 2];
    };
    if (by === 'part') {
      const first = {};
      for (let t = 0; t < nt; t++) {
        const s = solid[t];
        if (first[s] === undefined) first[s] = t;
        else U.join(first[s], t);
      }
    } else if (by === 'cad' && part.cadFace) {
      const first = {};
      for (let t = 0; t < nt; t++) {
        const s = part.cadFace[t];
        if (first[s] === undefined) first[s] = t;
        else U.join(first[s], t);
      }
    } else {
      // flat patches first, then join everything smooth that is not a flat patch standing out from its neighbours
      const F = new Union(nt),
        smooth = [];
      for (let e = 0; e < E.n; e++) {
        if (E.c[e] !== 2) continue;
        const [a, b] = pair(e);
        if (solid[a] !== solid[b]) continue;
        const c = dot(a, b, e);
        if (c > 0.999996) F.join(a, b);
        if (c > cosA) smooth.push(e);
      }
      const pa = new Float64Array(nt),
        nbA = new Map();
      for (let t = 0; t < nt; t++) pa[F.find(t)] += Ar[t];
      for (const e of smooth) {
        const [a, b] = pair(e),
          x = F.find(a),
          y = F.find(b);
        if (x === y) continue;
        for (const [i, j] of [
          [x, y],
          [y, x],
        ])
          (nbA.get(i) || nbA.set(i, new Map()).get(i)).set(j, pa[j]);
      }
      const flat = new Uint8Array(nt);
      for (const [i, m] of nbA) {
        let s = 0;
        for (const v of m.values()) s += v;
        if (pa[i] > 0.004 * tot && pa[i] > (3.5 * s) / m.size) flat[i] = 1;
      }
      for (const e of smooth) {
        const [a, b] = pair(e),
          x = F.find(a),
          y = F.find(b);
        if (x === y || (!flat[x] && !flat[y])) U.join(a, b);
      }
      for (let t = 0; t < nt; t++) U.join(t, F.find(t));
    }
    const id = new Map(),
      face = new Int32Array(nt),
      faces = [];
    for (let t = 0; t < nt; t++) {
      const r = U.find(t);
      let k = id.get(r);
      if (k === undefined) {
        id.set(r, (k = faces.length));
        faces.push({ area: 0, center: [0, 0, 0], normal: [0, 0, 0], count: 0, solid: solid[t] });
      }
      face[t] = k;
      const f = faces[k];
      f.area += Ar[t];
      f.count++;
      for (let d = 0; d < 3; d++) {
        f.normal[d] += Ar[t] * N[3 * t + d];
        f.center[d] += (Ar[t] * (P[3 * I[3 * t] + d] + P[3 * I[3 * t + 1] + d] + P[3 * I[3 * t + 2] + d])) / 3;
      }
    }
    for (const f of faces) {
      const l = Math.hypot(...f.normal);
      f.flat = l > 0.9999 * f.area;
      f.normal = f.normal.map(v => v / (l || 1));
      f.center = f.center.map(v => v / (f.area || 1));
    }
    nameFaces(part, faces);
    part.face = face;
    part.faces = faces;
    // patches: the pieces of skin between sharp edges, used to keep edges crisp when cells are fitted (a named face can hold several)
    const W = new Union(nt);
    for (let e = 0; e < E.n; e++)
      if (E.c[e] === 2) {
        const [a, b] = pair(e);
        if (face[a] === face[b] && dot(a, b, e) >= cosA) W.join(a, b);
      }
    const pid = new Map(),
      patch = new Int32Array(nt);
    for (let t = 0; t < nt; t++) {
      const r = W.find(t);
      let k = pid.get(r);
      if (k === undefined) pid.set(r, (k = pid.size));
      patch[t] = k;
    }
    part.patch = patch;
    part.patches = pid.size;
    const seg = [];
    for (let e = 0; e < E.n; e++) {
      const a = (E.u[e] / 3) | 0,
        b = E.v[e] < 0 ? -1 : (E.v[e] / 3) | 0;
      if (E.c[e] !== 2 || patch[a] !== patch[b]) seg.push([E.a[e], E.b[e], patch[a], b < 0 ? -1 : patch[b], face[a]]);
    }
    part.sharp = Int32Array.from(seg.flat());
    part.how = { by, angle: o.angle || 30 };
    return part;
  };
  function nameFaces(part, faces) {
    const many = part.solids.length > 1,
      per = {},
      box = part.solids.map(() => ({ lo: [1e300, 1e300, 1e300], hi: [-1e300, -1e300, -1e300] }));
    part.solid.forEach((q, t) => {
      for (let k = 0; k < 3; k++)
        for (let d = 0; d < 3; d++) {
          const v = part.pts[3 * part.tri[3 * t + k] + d];
          if (v < box[q].lo[d]) box[q].lo[d] = v;
          if (v > box[q].hi[d]) box[q].hi[d] = v;
        }
    });
    faces.forEach(f => (per[f.solid] = (per[f.solid] || 0) + 1));
    const made = [];
    for (const f of faces) {
      const s = part.solids[f.solid],
        { lo, hi } = box[f.solid],
        L = Math.max(...hi.map((v, d) => v - lo[d]));
      let n;
      if (per[f.solid] === 1) n = s;
      else {
        n = 'skin';
        if (f.flat) {
          const a = f.normal.findIndex(v => Math.abs(v) > 0.9995);
          n = 'flat';
          if (a >= 0) {
            const top = f.normal[a] > 0;
            if (Math.abs(f.center[a] - (top ? hi : lo)[a]) < 0.002 * L) n = 'xyz'[a] + (top ? '-max' : '-min');
          }
        }
        if (many) n = s + '-' + n;
      }
      made.push(n);
    }
    const cnt = {};
    made.forEach(n => (cnt[n] = (cnt[n] || 0) + 1));
    const order = faces.map((_, i) => i).sort((a, b) => faces[b].area - faces[a].area),
      k = {};
    for (const i of order) {
      const n = made[i];
      k[n] = (k[n] || 0) + 1;
      faces[i].name = cnt[n] > 1 ? n + '-' + k[n] : n;
    }
  }
  // the part itself in the viewer's Geo format, one zone per face name, so faces can be picked and named before meshing
  cad.preview = function (parts) {
    parts = [].concat(parts);
    const pos = [],
      zones = [],
      by = new Map();
    let base = 0,
      nb = 0;
    for (const p of parts) {
      for (const v of p.pts) pos.push(v);
      for (let t = 0; t < p.face.length; t++) {
        const n = p.faces[p.face[t]].name;
        let z = by.get(n);
        if (!z) by.set(n, (z = { name: n, type: p.faces[p.face[t]].type || typeOf(n), t: [], e: [] }));
        z.t.push(p.tri[3 * t] + base, p.tri[3 * t + 1] + base, p.tri[3 * t + 2] + base);
      }
      for (let i = 0; i < p.sharp.length; i += 5) {
        const z = by.get(p.faces[p.sharp[i + 4]].name);
        z.e.push(p.sharp[i] + base, p.sharp[i + 1] + base);
      }
      base += p.pts.length / 3;
    }
    for (const z of by.values()) {
      const n = z.t.length / 3;
      zones.push({
        name: z.name,
        type: z.type,
        start: nb,
        count: n,
        tri: Uint32Array.from(z.t),
        triFace: Uint32Array.from({ length: n }, (_, i) => nb + i),
        edge: Uint32Array.from(z.e),
      });
      nb += n;
    }
    return {
      dim: 3,
      preview: true,
      nn: base,
      nc: 0,
      nb,
      pos: Float32Array.from(pos),
      bounds: (({ lo, hi }) => ({ lo, hi }))(boundsOf(pos)),
      zones,
      domain: null,
      cellZones: [],
      quality: null,
      axi: false,
      name: parts.map(p => p.name).join(' + '),
    };
  };

  /* ---------- triangle tree: nearest point, crossings, and inside test ---------- */
  class BVH {
    constructor(T) {
      const n = T.length / 9,
        idx = Int32Array.from({ length: n }, (_, i) => i),
        C = new Float64Array(3 * n);
      for (let t = 0; t < n; t++) for (let d = 0; d < 3; d++) C[3 * t + d] = (T[9 * t + d] + T[9 * t + 3 + d] + T[9 * t + 6 + d]) / 3;
      const max = Math.max(4, 2 * n + 2),
        box = new Float64Array(6 * max),
        kid = new Int32Array(max).fill(-1),
        st = new Int32Array(max),
        ct = new Int32Array(max);
      let nn = 1;
      st[0] = 0;
      ct[0] = n;
      const stack = [0];
      while (stack.length) {
        const q = stack.pop(),
          a = st[q],
          b = a + ct[q],
          o = 6 * q;
        let x0 = 1e300,
          y0 = 1e300,
          z0 = 1e300,
          x1 = -1e300,
          y1 = -1e300,
          z1 = -1e300,
          cx0 = 1e300,
          cy0 = 1e300,
          cz0 = 1e300,
          cx1 = -1e300,
          cy1 = -1e300,
          cz1 = -1e300;
        for (let i = a; i < b; i++) {
          const t = 9 * idx[i],
            c = 3 * idx[i];
          for (let k = 0; k < 9; k += 3) {
            const x = T[t + k],
              y = T[t + k + 1],
              z = T[t + k + 2];
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
            if (z < z0) z0 = z;
            if (z > z1) z1 = z;
          }
          const x = C[c],
            y = C[c + 1],
            z = C[c + 2];
          if (x < cx0) cx0 = x;
          if (x > cx1) cx1 = x;
          if (y < cy0) cy0 = y;
          if (y > cy1) cy1 = y;
          if (z < cz0) cz0 = z;
          if (z > cz1) cz1 = z;
        }
        box[o] = x0;
        box[o + 1] = y0;
        box[o + 2] = z0;
        box[o + 3] = x1;
        box[o + 4] = y1;
        box[o + 5] = z1;
        if (b - a <= 4) continue;
        const ex = cx1 - cx0,
          ey = cy1 - cy0,
          ez = cz1 - cz0,
          ax = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2,
          mid = ax === 0 ? (cx0 + cx1) / 2 : ax === 1 ? (cy0 + cy1) / 2 : (cz0 + cz1) / 2;
        if (!(Math.max(ex, ey, ez) > 0)) continue;
        let i = a,
          j = b - 1;
        while (i <= j) {
          while (i <= j && C[3 * idx[i] + ax] < mid) i++;
          while (i <= j && C[3 * idx[j] + ax] >= mid) j--;
          if (i < j) {
            const t = idx[i];
            idx[i] = idx[j];
            idx[j] = t;
          }
        }
        if (i === a || i === b) i = (a + b) >> 1;
        kid[q] = nn;
        st[nn] = a;
        ct[nn] = i - a;
        st[nn + 1] = i;
        ct[nn + 1] = b - i;
        stack.push(nn, nn + 1);
        nn += 2;
      }
      this.n = n;
      this.nn = nn;
      this.box = box.slice(0, 6 * nn);
      this.kid = kid.slice(0, nn);
      this.st = st.slice(0, nn);
      this.ct = ct.slice(0, nn);
      this.idx = idx;
      const Q = (this.Q = new Float64Array(9 * n));
      for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) Q[9 * i + k] = T[9 * idx[i] + k];
      this.S = new Int32Array(256);
      this.D = new Float64Array(256);
      this.o = [0, 0, 0];
      this.p = [0, 0, 0];
      this.q = [0, 0, 0];
      this.at = -1;
    }
    gap(n, x, y, z) {
      const b = this.box,
        o = 6 * n,
        dx = x < b[o] ? b[o] - x : x > b[o + 3] ? x - b[o + 3] : 0,
        dy = y < b[o + 1] ? b[o + 1] - y : y > b[o + 4] ? y - b[o + 4] : 0,
        dz = z < b[o + 2] ? b[o + 2] - z : z > b[o + 5] ? z - b[o + 5] : 0;
      return dx * dx + dy * dy + dz * dz;
    }
    // squared distance to the nearest triangle accepted by ok(id); the triangle is in .at and the point in .q
    nearest(x, y, z, best = 1e300, ok = null) {
      const { S, D, kid, st, ct, Q, idx, o, p, q } = this;
      let sp = 1;
      S[0] = 0;
      D[0] = this.gap(0, x, y, z);
      this.at = -1;
      p[0] = x;
      p[1] = y;
      p[2] = z;
      while (sp) {
        const n = S[--sp];
        if (D[sp] >= best) continue;
        const k = kid[n];
        if (k < 0) {
          for (let i = st[n]; i < st[n] + ct[n]; i++) {
            if (ok && !ok(idx[i])) continue;
            const d = MR.nearestOnTri(p, Q, 9 * i, o);
            if (d < best) {
              best = d;
              this.at = idx[i];
              q[0] = o[0];
              q[1] = o[1];
              q[2] = o[2];
            }
          }
        } else {
          const a = this.gap(k, x, y, z),
            b = this.gap(k + 1, x, y, z);
          if (a < b) {
            S[sp] = k + 1;
            D[sp++] = b;
            S[sp] = k;
            D[sp++] = a;
          } else {
            S[sp] = k;
            D[sp++] = a;
            S[sp] = k + 1;
            D[sp++] = b;
          }
        }
      }
      return best;
    }
    // true when the segment a-b passes through any triangle
    hits(ax, ay, az, bx, by, bz) {
      const { S, box, kid, st, ct, Q } = this,
        dx = bx - ax,
        dy = by - ay,
        dz = bz - az;
      let sp = 1;
      S[0] = 0;
      while (sp) {
        const n = S[--sp],
          o = 6 * n;
        let t0 = 0,
          t1 = 1;
        for (let d = 0; d < 3; d++) {
          const a = d === 0 ? ax : d === 1 ? ay : az,
            v = d === 0 ? dx : d === 1 ? dy : dz,
            l = box[o + d],
            h = box[o + 3 + d];
          if (Math.abs(v) < 1e-300) {
            if (a < l || a > h) {
              t1 = -1;
              break;
            }
          } else {
            let u = (l - a) / v,
              w = (h - a) / v;
            if (u > w) {
              const s = u;
              u = w;
              w = s;
            }
            if (u > t0) t0 = u;
            if (w < t1) t1 = w;
          }
        }
        if (t0 > t1) continue;
        const k = kid[n];
        if (k >= 0) {
          S[sp++] = k;
          S[sp++] = k + 1;
          continue;
        }
        for (let i = 9 * st[n]; i < 9 * (st[n] + ct[n]); i += 9) if (this.ray(i, ax, ay, az, dx, dy, dz) >= 0) return true;
      }
      return false;
    }
    ray(i, ax, ay, az, dx, dy, dz) {
      const Q = this.Q,
        x0 = Q[i],
        y0 = Q[i + 1],
        z0 = Q[i + 2],
        ux = Q[i + 3] - x0,
        uy = Q[i + 4] - y0,
        uz = Q[i + 5] - z0,
        vx = Q[i + 6] - x0,
        vy = Q[i + 7] - y0,
        vz = Q[i + 8] - z0,
        px = dy * vz - dz * vy,
        py = dz * vx - dx * vz,
        pz = dx * vy - dy * vx,
        det = ux * px + uy * py + uz * pz;
      if (Math.abs(det) < 1e-300) return -1;
      const sx = ax - x0,
        sy = ay - y0,
        sz = az - z0,
        a = (sx * px + sy * py + sz * pz) / det;
      if (a < 0 || a > 1) return -1;
      const qx = sy * uz - sz * uy,
        qy = sz * ux - sx * uz,
        qz = sx * uy - sy * ux,
        b = (dx * qx + dy * qy + dz * qz) / det;
      if (b < 0 || a + b > 1) return -1;
      const t = (vx * qx + vy * qy + vz * qz) / det;
      return t >= 0 && t <= 1 ? t : -1;
    }
    // winding number: 1 inside a closed outward-facing skin, 0 outside; tolerates small gaps. Far groups of triangles are lumped together.
    moments() {
      const { nn, kid, st, ct, Q, box } = this,
        M = (this.M = new Float64Array(7 * nn));
      for (let n = nn - 1; n >= 0; n--) {
        const o = 7 * n;
        if (kid[n] < 0) {
          let ar = 0;
          for (let i = 9 * st[n]; i < 9 * (st[n] + ct[n]); i += 9) {
            const ux = Q[i + 3] - Q[i],
              uy = Q[i + 4] - Q[i + 1],
              uz = Q[i + 5] - Q[i + 2],
              vx = Q[i + 6] - Q[i],
              vy = Q[i + 7] - Q[i + 1],
              vz = Q[i + 8] - Q[i + 2],
              a = (uy * vz - uz * vy) / 2,
              b = (uz * vx - ux * vz) / 2,
              c = (ux * vy - uy * vx) / 2,
              s = Math.hypot(a, b, c);
            M[o] += a;
            M[o + 1] += b;
            M[o + 2] += c;
            ar += s;
            for (let d = 0; d < 3; d++) M[o + 3 + d] += (s * (Q[i + d] + Q[i + 3 + d] + Q[i + 6 + d])) / 3;
          }
          M[o + 6] = ar;
        } else for (const k of [kid[n], kid[n] + 1]) for (let d = 0; d < 7; d++) M[o + d] += M[7 * k + d];
      }
      const R = (this.R = new Float64Array(nn));
      for (let n = 0; n < nn; n++) {
        const o = 7 * n,
          a = M[o + 6] || 1e-300,
          b = 6 * n;
        let r = 0;
        for (let d = 0; d < 3; d++) {
          const c = (M[o + 3 + d] = M[o + 3 + d] / a);
          r += Math.max(c - box[b + d], box[b + 3 + d] - c) ** 2;
        }
        R[n] = r;
      }
    }
    winding(x, y, z) {
      if (!this.M) this.moments();
      const { S, kid, st, ct, Q, M, R } = this;
      let sp = 1,
        w = 0;
      S[0] = 0;
      while (sp) {
        const n = S[--sp],
          o = 7 * n,
          dx = M[o + 3] - x,
          dy = M[o + 4] - y,
          dz = M[o + 5] - z,
          r2 = dx * dx + dy * dy + dz * dz;
        if (r2 > 5.3 * R[n]) {
          w += (M[o] * dx + M[o + 1] * dy + M[o + 2] * dz) / (r2 * Math.sqrt(r2));
          continue;
        }
        const k = kid[n];
        if (k >= 0) {
          S[sp++] = k;
          S[sp++] = k + 1;
          continue;
        }
        for (let i = 9 * st[n]; i < 9 * (st[n] + ct[n]); i += 9)
          w += angleOf(Q[i] - x, Q[i + 1] - y, Q[i + 2] - z, Q[i + 3] - x, Q[i + 4] - y, Q[i + 5] - z, Q[i + 6] - x, Q[i + 7] - y, Q[i + 8] - z);
      }
      return w / (4 * Math.PI);
    }
  }
  cad.BVH = BVH;

  /* ---------- octree ----------
   Works in whole units of the finest cell. K = domain size in units, L = number of halvings from the largest cell to the finest. */
  class Tree {
    constructor(K, L) {
      this.K = K;
      this.L = L;
      this.R = 1 << L;
      this.n = K.map(k => Math.ceil(k / this.R));
      const nr = this.n[0] * this.n[1] * this.n[2];
      this.cap = Math.max(4096, nr * 2);
      this.count = nr;
      this.kid = new Int32Array(this.cap).fill(-1);
      this.lev = new Uint8Array(this.cap);
      this.X = new Int32Array(this.cap);
      this.Y = new Int32Array(this.cap);
      this.Z = new Int32Array(this.cap);
      this.far = new Float32Array(this.cap);
      for (let k = 0, c = 0; k < this.n[2]; k++)
        for (let j = 0; j < this.n[1]; j++)
          for (let i = 0; i < this.n[0]; i++, c++) {
            this.X[c] = i << L;
            this.Y[c] = j << L;
            this.Z[c] = k << L;
          }
    }
    split(c) {
      if (this.count + 8 > this.cap) {
        this.cap *= 2;
        for (const f of ['kid', 'lev', 'X', 'Y', 'Z', 'far']) {
          const o = this[f],
            b = new o.constructor(this.cap);
          if (f === 'kid') b.fill(-1);
          b.set(o);
          this[f] = b;
        }
      }
      const k = this.count,
        l = this.lev[c] + 1,
        h = this.R >> l;
      this.kid[c] = k;
      this.count += 8;
      for (let i = 0; i < 8; i++) {
        this.lev[k + i] = l;
        this.X[k + i] = this.X[c] + (i & 1 ? h : 0);
        this.Y[k + i] = this.Y[c] + (i & 2 ? h : 0);
        this.Z[k + i] = this.Z[c] + (i & 4 ? h : 0);
      }
      return k;
    }
    // the leaf holding unit x,y,z (or its ancestor at level max); -1 outside the domain
    at(x, y, z, max = 99) {
      const { K, L, n, kid } = this;
      if (x < 0 || y < 0 || z < 0 || x >= K[0] || y >= K[1] || z >= K[2]) return -1;
      let c = (x >> L) + n[0] * ((y >> L) + n[1] * (z >> L)),
        l = 0;
      while (l < max && kid[c] >= 0) {
        const b = L - 1 - l;
        c = kid[c] + ((x >> b) & 1) + 2 * ((y >> b) & 1) + 4 * ((z >> b) & 1);
        l++;
      }
      return c;
    }
    // node across face d (0..5 = -x +x -y +y -z +z) at the same level or coarser; -1 outside
    over(c, d) {
      const s = this.R >> this.lev[c],
        x = this.X[c],
        y = this.Y[c],
        z = this.Z[c];
      return this.at(
        d === 0 ? x - 1 : d === 1 ? x + s : x,
        d === 2 ? y - 1 : d === 3 ? y + s : y,
        d === 4 ? z - 1 : d === 5 ? z + s : z,
        this.lev[c],
      );
    }
    // call f for every leaf touching face d of leaf c
    each(c, d, f) {
      const n = this.over(c, d);
      if (n < 0) return;
      if (this.kid[n] < 0) {
        f(n);
        return;
      }
      const st = [n];
      while (st.length) {
        const q = st.pop();
        if (this.kid[q] < 0) {
          f(q);
          continue;
        }
        for (let i = 0; i < 8; i++) if (((i >> (d >> 1)) & 1) === (d & 1 ? 0 : 1)) st.push(this.kid[q] + i);
      }
    }
  }
  const FACE = [
    [0, 4, 6, 2],
    [1, 3, 7, 5],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 2, 3, 1],
    [4, 5, 7, 6],
  ]; // cube corners of each face, facing outward
  const SIDE = ['x-min', 'x-max', 'y-min', 'y-max', 'z-min', 'z-max'];

  /* ---------- options ---------- */
  cad.options = {
    flow: 'external', // 'external' around the part, 'inside' when the part is the fluid itself, 'hollow' for the space inside a hollow part around `point`
    cells: 24, // cells across the longest side of the part, on its surface
    size: 0, // or the surface cell size in metres
    levels: 4, // how many times the largest cell is halved to reach the surface size
    nb: 3, // cells of each size before the next larger one starts
    up: 3,
    down: 6,
    side: 3, // distances around the part, in part lengths
    dir: '+x',
    upAxis: 'y',
    floor: false,
    gap: 0,
    wake: 0, // size of cells in the wake, in surface cells (0 = no wake region)
    layers: 0,
    ratio: 1.25,
    first: 0, // height of the first layer in metres; 0 uses thick
    thick: 0.6, // wall layers: how many, growth, total thickness in surface cells
    finer: {}, // extra halvings for named faces, e.g. {wing: 1}
    max: 400000,
    snap: true,
    point: null,
  };
  const lin = (n, f) => Array.from({ length: n }, (_, i) => f(i));

  /* Join prepared parts into one skin. Where closed solids overlap, the hidden pieces of skin are left out of the outer surface. */
  function gather(parts, h) {
    const P = [],
      I = [],
      face = [],
      patch = [],
      solid = [],
      faces = [],
      bodies = [];
    let base = 0,
      np = 0;
    for (const p of parts) {
      if (!p.face) cad.split(p);
      const f0 = faces.length,
        s0 = bodies.length;
      for (const v of p.pts) P.push(v);
      for (const v of p.tri) I.push(v + base);
      for (const v of p.face) face.push(v + f0);
      for (const v of p.patch) patch.push(v + np);
      np += p.patches;
      for (const v of p.solid) solid.push(v + s0);
      p.faces.forEach((f, i) => faces.push({ name: f.name, type: f.type, flat: f.flat, normal: f.normal, center: f.center }));
      p.solids.forEach(n => bodies.push(n));
      base += p.pts.length / 3;
    }
    const nt = I.length / 3,
      T = new Float64Array(9 * nt);
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) for (let d = 0; d < 3; d++) T[9 * t + 3 * k + d] = P[3 * I[3 * t + k] + d];
    const all = new BVH(T),
      B = boundsOf(T);
    let out = T,
      src = null;
    if (bodies.length > 1) {
      const box = bodies.map(() => ({ lo: [1e300, 1e300, 1e300], hi: [-1e300, -1e300, -1e300], t: [] }));
      for (let t = 0; t < nt; t++) {
        const b = box[solid[t]];
        b.t.push(t);
        for (let k = 0; k < 9; k++) {
          const v = T[9 * t + k];
          if (v < b.lo[k % 3]) b.lo[k % 3] = v;
          if (v > b.hi[k % 3]) b.hi[k % 3] = v;
        }
      }
      const meet = (a, b) => [0, 1, 2].every(d => a.lo[d] < b.hi[d] && b.lo[d] < a.hi[d]),
        near = box.map((a, i) => box.map((b, j) => (i !== j && meet(a, b) ? j : -1)).filter(j => j >= 0));
      if (near.some(n => n.length)) {
        const own = box.map((b, i) =>
            near.some(n => n.includes(i))
              ? new BVH(Float64Array.from({ length: 9 * b.t.length }, (_, k) => T[9 * b.t[(k / 9) | 0] + (k % 9)]))
              : null,
          ),
          keep = new Grow(Float64Array, 9 * nt),
          from = new Grow(Int32Array, nt);
        for (let t = 0; t < nt; t++) {
          const nbs = near[solid[t]],
            st = [T.slice(9 * t, 9 * t + 9)];
          while (st.length) {
            const q = st.pop(),
              c = [0, 1, 2].map(d => (q[d] + q[3 + d] + q[6 + d]) / 3),
              r2 = Math.max(...[0, 3, 6].map(k => (q[k] - c[0]) ** 2 + (q[k + 1] - c[1]) ** 2 + (q[k + 2] - c[2]) ** 2)),
              r = Math.sqrt(r2);
            let hidden = false,
              mixed = false;
            for (const j of nbs) {
              const b = box[j];
              if ([0, 1, 2].some(d => c[d] + r < b.lo[d] || c[d] - r > b.hi[d])) continue;
              own[j].nearest(c[0], c[1], c[2], r2);
              if (own[j].at >= 0) {
                mixed = true;
                break;
              }
            }
            let k = 0,
              m = -1;
            for (let i = 0; i < 9; i += 3) {
              const l = Math.hypot(q[i] - q[(i + 3) % 9], q[i + 1] - q[((i + 3) % 9) + 1], q[i + 2] - q[((i + 3) % 9) + 2]);
              if (l > m) {
                m = l;
                k = i;
              }
            }
            if (mixed && m > 0.6 * h) {
              const A = [q[k], q[k + 1], q[k + 2]],
                n1 = (k + 3) % 9,
                n2 = (k + 6) % 9,
                Bq = [q[n1], q[n1 + 1], q[n1 + 2]],
                C = [q[n2], q[n2 + 1], q[n2 + 2]],
                M = A.map((v, d) => (v + Bq[d]) / 2);
              st.push([...A, ...M, ...C], [...M, ...Bq, ...C]);
              continue;
            } // cut across the longest side near the other solid's surface
            for (const j of nbs) {
              const b = box[j];
              if ([0, 1, 2].every(d => c[d] > b.lo[d] && c[d] < b.hi[d]) && own[j].winding(...c) > 0.5) {
                hidden = true;
                break;
              }
            }
            if (!hidden) {
              for (const v of q) keep.push(v);
              from.push(t);
            }
          }
        }
        out = keep.out();
        src = from.out();
      }
    }
    const n = out.length / 9,
      N = new Float64Array(3 * n),
      F = new Int32Array(n);
    for (let t = 0; t < n; t++) {
      const o = 9 * t,
        ux = out[o + 3] - out[o],
        uy = out[o + 4] - out[o + 1],
        uz = out[o + 5] - out[o + 2],
        vx = out[o + 6] - out[o],
        vy = out[o + 7] - out[o + 1],
        vz = out[o + 8] - out[o + 2],
        a = uy * vz - uz * vy,
        b = uz * vx - ux * vz,
        c = ux * vy - uy * vx,
        l = Math.hypot(a, b, c) || 1;
      N[3 * t] = a / l;
      N[3 * t + 1] = b / l;
      N[3 * t + 2] = c / l;
      F[t] = patch[src ? src[t] : t];
    }
    const faceOf = new Int32Array(np);
    patch.forEach((k, t) => (faceOf[k] = face[t]));
    // sharp edges between faces, for snapping
    const segs = [],
      pairs = [],
      corner = new Map();
    let b0 = 0,
      f0 = 0;
    for (const p of parts) {
      for (let i = 0; i < p.sharp.length; i += 5) {
        const a = p.sharp[i],
          b = p.sharp[i + 1],
          x = p.sharp[i + 2] + f0,
          y = p.sharp[i + 3] < 0 ? -1 : p.sharp[i + 3] + f0;
        segs.push(...[a, b, b].flatMap(v => [p.pts[3 * v], p.pts[3 * v + 1], p.pts[3 * v + 2]]));
        pairs.push(x, y);
        for (const v of [a, b]) {
          const c = corner.get(v + b0) || corner.set(v + b0, { p: [p.pts[3 * v], p.pts[3 * v + 1], p.pts[3 * v + 2]], f: new Set() }).get(v + b0);
          c.f.add(x);
          if (y >= 0) c.f.add(y);
        }
      }
      b0 += p.pts.length / 3;
      f0 += p.patches;
    }
    return {
      all,
      skin: src ? new BVH(out) : all,
      N,
      F,
      faceOf,
      faces,
      bounds: B,
      edges: segs.length ? new BVH(Float64Array.from(segs)) : null,
      pairs,
      corners: [...corner.values()].filter(c => c.f.size > 2),
      overlapped: !!src,
      bodies,
    };
  }

  /* ---------- the mesher ---------- */
  cad.mesh = function (parts, opt = {}) {
    parts = [].concat(parts);
    const o = { ...cad.options, ...opt },
      tell = o.tell || (() => {}),
      T0 = now(),
      log = {};
    let tick = T0;
    const lap = k => {
      const t = now();
      log[k] = Math.round(t - tick);
      tick = t;
    };
    const pb = parts.map(p => p.bounds),
      lo0 = [0, 1, 2].map(d => Math.min(...pb.map(b => b.lo[d]))),
      hi0 = [0, 1, 2].map(d => Math.max(...pb.map(b => b.hi[d]))),
      ext = hi0.map((v, d) => v - lo0[d]),
      Lp = Math.max(...ext),
      h = o.size > 0 ? +o.size : Lp / o.cells;
    if (!(h > 0)) throw Error('Set the number of cells across the part to at least 4.');
    if (Lp / h < 4) throw Error('That is fewer than 4 cells across the part. Use more cells.');
    const ext3 = o.flow === 'external',
      L = Math.max(0, Math.min(8, Math.round(ext3 ? o.levels : Math.min(o.levels, 2)))),
      R = 1 << L,
      S = gather(parts, h),
      tg = cad.trace && cad.trace('gather ms', Math.round(now() - T0)),
      sgn = o.flow === 'inside' ? -1 : 1;
    /* A gap wider than the cells lets the fluid through. It is only a gap when nothing covers its middle: no skin close by, and a point there
       counts neither as inside a closed body nor as outside. */
    for (const p of parts)
      for (const g of p.gaps || []) {
        if (g.size < 2 * h) continue;
        const w = S.all.winding(...g.at);
        if (w < 0.15 || w > 0.85 || Math.sqrt(S.all.nearest(...g.at)) < 0.2 * g.size) continue;
        const n = Math.floor((2 * Lp) / g.size);
        throw Error(
          `The skin of ${p.file || p.name} has a gap about ${mm(g.size)} wide near ${g.at.map(v => +v.toPrecision(3)).join(', ')} m, while the cells there are ${mm(h)}, so the fluid would leak through. Close it in CAD and export again` +
            (n >= 8 ? `, or use at most ${n} cells across the part.` : '.'),
        );
      }
    /* domain box, lined up with the flat ends of the part */
    const u = ext.map(e => (e / h >= 3.5 ? e / Math.round(e / h) : h)),
      axis = 'xyz'.indexOf(o.dir[1]),
      ds = o.dir[0] === '-' ? -1 : 1,
      ua = 'xyz'.indexOf(o.upAxis);
    let lo, K;
    if (ext3) {
      if (axis === ua) throw Error('The flow direction and the up direction must be different.');
      lo = [];
      K = [];
      for (let d = 0; d < 3; d++) {
        let a = d === axis ? (ds > 0 ? o.up : o.down) : o.side,
          b = d === axis ? (ds > 0 ? o.down : o.up) : o.side,
          na = R * Math.max(1, Math.ceil((a * Lp) / (u[d] * R))),
          nb = R * Math.max(1, Math.ceil((b * Lp) / (u[d] * R)));
        const mid = Math.max(1, Math.round(ext[d] / u[d]));
        if (d === ua && o.floor) {
          na = 0;
          lo[d] = lo0[d] - o.gap * Lp;
          K[d] = R * Math.ceil((mid + nb + (o.gap * Lp) / u[d]) / R);
        } else {
          lo[d] = lo0[d] - na * u[d] - (ext[d] / u[d] >= 3.5 ? 0 : (mid * u[d] - ext[d]) / 2);
          K[d] = R * Math.ceil((na + mid + nb) / R);
        }
      }
    } else {
      lo = lo0.slice();
      K = ext.map((e, d) => Math.max(1, Math.round(e / u[d])));
      lo = lo.map((v, d) => v - (K[d] * u[d] - ext[d]) / 2);
    }
    const hm = Math.max(...u),
      nbk = Math.max(1.5, o.nb),
      roots = K.map(k => Math.ceil(k / R));
    if (roots[0] * roots[1] * roots[2] > 3e6) throw Error('The box is too fine for its size. Use more cell sizes, or a smaller box.');
    const tree = new Tree(K, L),
      half = 0.5 * Math.hypot(...u),
      pos1 = (d, v) => lo[d] + u[d] * v;
    /* wanted size: grows with distance from the skin */
    const levelOf = Object.entries(o.finer || {}).filter(([, v]) => +v > 0),
      zones = [];
    if (levelOf.length) throw Error('Extra refinement on named faces is not available yet.');
    const boxes = [];
    if (ext3 && o.wake > 0) {
      const s = Math.min(R, 1 << Math.round(Math.log2(Math.max(1, o.wake)))),
        a = lo0.map((v, d) => v - 0.12 * Lp),
        b = hi0.map((v, d) => v + 0.12 * Lp);
      if (ds > 0) b[axis] = hi0[axis] + Math.min(2.5, 0.7 * o.down) * Lp;
      else a[axis] = lo0[axis] - Math.min(2.5, 0.7 * o.down) * Lp;
      boxes.push({ a, b, s });
    }
    const allow = d => {
      let v = 1 + Math.max(0, d) / (nbk * hm),
        s = 1;
      while (v >= 2 && s < R) {
        v /= 2;
        s *= 2;
      }
      return s;
    };
    tell('Refining cells near the part');
    const limit = o.max * 1.6,
      stack = [];
    for (let c = 0; c < tree.count; c++) stack.push(c);
    tree.far.fill(-1);
    const skin = S.skin;
    while (stack.length) {
      const c = stack.pop(),
        s = R >> tree.lev[c],
        x = pos1(0, tree.X[c] + s / 2),
        y = pos1(1, tree.Y[c] + s / 2),
        z = pos1(2, tree.Z[c] + s / 2),
        r = half * s;
      if (tree.X[c] >= K[0] || tree.Y[c] >= K[1] || tree.Z[c] >= K[2]) continue;
      let d = tree.far[c]; // a lower bound handed down by the parent; look up the true distance only when it matters
      if (d < 0 || (s > 1 && allow(d - r) < s) || (s === 1 && d < 2 * r)) d = Math.sqrt(skin.nearest(x, y, z));
      tree.far[c] = d;
      if (s === 1) continue;
      let cut = allow(d - r) < s || tree.X[c] + s > K[0] || tree.Y[c] + s > K[1] || tree.Z[c] + s > K[2];
      if (!cut)
        for (const b of boxes)
          if (
            s > b.s &&
            Math.abs(x - (b.a[0] + b.b[0]) / 2) < (b.b[0] - b.a[0] + s * u[0]) / 2 &&
            Math.abs(y - (b.a[1] + b.b[1]) / 2) < (b.b[1] - b.a[1] + s * u[1]) / 2 &&
            Math.abs(z - (b.a[2] + b.b[2]) / 2) < (b.b[2] - b.a[2] + s * u[2]) / 2
          )
            cut = true;
      if (cut) {
        const k = tree.split(c);
        for (let i = 0; i < 8; i++) {
          tree.far[k + i] = Math.max(-1, d - r / 2 - 1e-9 * Lp);
          stack.push(k + i);
        }
        if (tree.count > limit * 1.3)
          throw Error(
            `That mesh would pass ${Math.round(o.max / 1000)} thousand cells. Use fewer cells across the part, a smaller box, or raise the limit.`,
          );
      }
    }
    lap('refine');
    if (cad.trace) cad.trace('tree', tree.count);
    /* neighbours may differ by one size only, across faces, edges and corners */
    {
      const q = [];
      for (let c = 0; c < tree.count; c++) if (tree.kid[c] < 0 && tree.lev[c] > 1) q.push(c);
      while (q.length) {
        const c = q.pop();
        if (tree.kid[c] >= 0) continue;
        const s = R >> tree.lev[c],
          x = tree.X[c],
          y = tree.Y[c],
          z = tree.Z[c];
        for (let i = -1; i < 2; i++)
          for (let j = -1; j < 2; j++)
            for (let k = -1; k < 2; k++) {
              if (!i && !j && !k) continue;
              for (;;) {
                const n = tree.at(i < 0 ? x - 1 : i ? x + s : x, j < 0 ? y - 1 : j ? y + s : y, k < 0 ? z - 1 : k ? z + s : z);
                if (n < 0 || tree.lev[n] >= tree.lev[c] - 1) break;
                const m = tree.split(n),
                  r = half * (R >> tree.lev[n]);
                for (let e = 0; e < 8; e++) {
                  tree.far[m + e] = Math.max(0, tree.far[n] - r / 2);
                  if (tree.lev[m + e] > 1) q.push(m + e);
                }
              }
            }
      }
    }
    lap('balance');
    /* fluid or not */
    tell('Finding the fluid');
    const nT = tree.count,
      state = new Int8Array(nT),
      leaf = [];
    for (let c = 0; c < nT; c++) if (tree.kid[c] < 0 && tree.X[c] < K[0] && tree.Y[c] < K[1] && tree.Z[c] < K[2]) leaf.push(c);
    const mid = c => {
        const s = (R >> tree.lev[c]) / 2;
        return [pos1(0, tree.X[c] + s), pos1(1, tree.Y[c] + s), pos1(2, tree.Z[c] + s)];
      },
      wet = p => S.all.winding(...p) > 0.5 === (o.flow === 'inside'),
      near = c => tree.far[c] < 1.02 * half * (R >> tree.lev[c]);
    for (const c of leaf) {
      if (state[c]) continue;
      const w = wet(mid(c)) ? 1 : 2;
      state[c] = w;
      if (near(c)) continue;
      const st = [c];
      while (st.length) {
        const q = st.pop();
        for (let d = 0; d < 6; d++)
          tree.each(q, d, n => {
            if (!state[n] && !near(n)) {
              state[n] = w;
              st.push(n);
            }
          });
      }
    }
    // a skin thinner than a cell can pass between two fluid cells: such faces become walls on both sides
    const thin = new Set(),
      key2 = (a, b) => (a < b ? a * nT + b : b * nT + a),
      walled = (a, b, d) => {
        if (!thin.size) return false;
        return thin.has(key2(a, b));
      };
    // (a cell centre that happens to fall inside such a sheet counts as fluid on its nearer side)
    {
      const flip = [],
        um = Math.min(...u);
      for (const c of leaf)
        if (state[c] === 2 && tree.lev[c] === L && tree.far[c] < 0.2 * um)
          for (const d of [0, 2, 4]) {
            const a = tree.over(c, d),
              b = tree.over(c, d + 1);
            if (a >= 0 && b >= 0 && tree.kid[a] < 0 && tree.kid[b] < 0 && state[a] === 1 && state[b] === 1) {
              flip.push(c);
              break;
            }
          }
      for (const c of flip) state[c] = 1;
    }
    // the test: the line between the two centres crosses the skin, and the skin lies on opposite sides of them. Every such pair is cut, so a thin
    // sheet has no holes, whether it is a closed body or a single surface without thickness.
    const face = new Map(),
      N = S.N,
      sheets = ext3 && parts.some(p => !p.report.closed),
      // the way the skin nearest to a cell centre faces; for an open sheet, the side of it that the centre is on
      side = c => {
        let r = face.get(c);
        if (r === undefined) {
          const p = mid(c);
          skin.nearest(...p);
          const t = 3 * skin.at,
            q = skin.q,
            s = sheets && (p[0] - q[0]) * N[t] + (p[1] - q[1]) * N[t + 1] + (p[2] - q[2]) * N[t + 2] < 0 ? -1 : 1;
          face.set(c, (r = [s * N[t], s * N[t + 1], s * N[t + 2]]));
        }
        return r;
      },
      agree = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (const c of leaf)
      if (state[c] === 1 && near(c))
        for (const d of [1, 3, 5]) {
          const n = tree.over(c, d);
          if (n < 0 || tree.kid[n] >= 0 || state[n] !== 1 || !near(n) || tree.lev[n] !== tree.lev[c]) continue;
          const s = R >> tree.lev[c];
          if (tree.far[c] + tree.far[n] > 1.001 * u[d >> 1] * s) continue;
          if (agree(side(c), side(n)) > -0.25) continue;
          if (skin.hits(...mid(c), ...mid(n))) thin.add(key2(c, n));
        }
    /* Drop single-cell bumps, dead-end pockets, and grooves and ridges one cell wide on a smooth surface: once fitted to the surface, their cells
       would be squashed flat. The skin on both sides of such a cell faces the same way; across a real slot or rib it faces opposite ways. */
    const um = Math.min(...u),
      out = new Map(),
      // where the skin lies as seen from a cell centre, and how far away
      toward = c => {
        let r = out.get(c);
        if (r === undefined) {
          const p = mid(c),
            d = Math.sqrt(skin.nearest(...p)),
            q = skin.q,
            t = 3 * skin.at,
            k = state[c] === 1 && o.flow !== 'inside' ? -1 : 1;
          r = d > 0.03 * um ? [(q[0] - p[0]) / d, (q[1] - p[1]) / d, (q[2] - p[2]) / d, d] : [k * N[t], k * N[t + 1], k * N[t + 2], d];
          out.set(c, r);
        }
        return r;
      };
    for (let it = 0; it < 6; it++) {
      let ch = 0;
      for (const c of leaf) {
        if (!near(c)) continue;
        let a = 0;
        const other = [0, 0, 0, 0, 0, 0];
        for (let d = 0; d < 6; d++) {
          const n = tree.over(c, d);
          if (n >= 0 && tree.kid[n] < 0 && (state[n] !== state[c] || (state[c] === 1 && walled(c, n)))) {
            a++;
            if (state[n] !== state[c]) other[d] = 1;
          }
        }
        let turn = a >= (state[c] === 1 ? 4 : it ? 6 : 5);
        const s = um * (R >> tree.lev[c]);
        if (!turn && a === 3 && tree.far[c] < 0.35 * s)
          for (const d of [0, 2, 4]) {
            if (!other[d] || !other[d + 1]) continue;
            const p = toward(tree.over(c, d)),
              q = toward(tree.over(c, d + 1));
            if (p[3] < 0.8 * s && q[3] < 0.8 * s && agree(p, q) > 0.5) turn = true;
          }
        if (turn) {
          state[c] = state[c] === 1 ? 2 : 1;
          ch++;
        }
      }
      if (!ch) break;
    }
    // keep one connected region: the outside, the largest inside, or the space around the given point
    const region = new Int32Array(nT).fill(-1),
      vols = [];
    let keep = -1;
    const fill = c0 => {
      const id = vols.length;
      let v = 0;
      const st = [c0];
      region[c0] = id;
      while (st.length) {
        const c = st.pop();
        v += (R >> tree.lev[c]) ** 3;
        for (let d = 0; d < 6; d++)
          tree.each(c, d, n => {
            if (state[n] === 1 && region[n] < 0 && !walled(c, n)) {
              region[n] = id;
              st.push(n);
            }
          });
      }
      vols.push(v);
      return id;
    };
    if (o.flow === 'hollow' && !o.point) {
      // no point given: the largest space that is mostly bounded by the part itself
      const side = [],
        skinned = [];
      for (const c of leaf) if (state[c] === 1 && region[c] < 0) fill(c);
      for (const c of leaf) {
        if (state[c] !== 1) continue;
        const r = region[c],
          s = (R >> tree.lev[c]) ** 2;
        for (let d = 0; d < 6; d++) {
          const n = tree.over(c, d);
          if (n < 0) side[r] = (side[r] || 0) + s;
          else if (tree.kid[n] >= 0 || state[n] !== 1 || walled(c, n)) skinned[r] = (skinned[r] || 0) + s;
        }
      }
      vols.forEach((v, i) => {
        if (v > 8 && (side[i] || 0) < 0.4 * ((side[i] || 0) + (skinned[i] || 0)) && (keep < 0 || v > vols[keep])) keep = i;
      });
      if (keep < 0)
        throw Error(
          'No enclosed space was found inside the part. Its openings must be flat and lie at the ends of the part; otherwise export the fluid volume itself and choose "The part itself".',
        );
    } else if (o.flow === 'hollow') {
      const p = o.point.map((v, d) => Math.floor((v - lo[d]) / u[d]));
      let c = tree.at(...p);
      if (c >= 0 && state[c] !== 1) {
        const q = [0, 1, 2, 3, 4, 5].map(d => tree.over(c, d)).find(n => n >= 0 && tree.kid[n] < 0 && state[n] === 1);
        if (q !== undefined) c = q;
      }
      if (c < 0 || state[c] !== 1) throw Error('That point is not in an open space inside the part. Pick a point in the empty space.');
      keep = fill(c);
      const cn = [
        [0, 0, 0],
        [K[0] - 1, 0, 0],
        [0, K[1] - 1, 0],
        [K[0] - 1, K[1] - 1, 0],
        [0, 0, K[2] - 1],
        [K[0] - 1, 0, K[2] - 1],
        [0, K[1] - 1, K[2] - 1],
        [K[0] - 1, K[1] - 1, K[2] - 1],
      ].filter(q => {
        const a = tree.at(...q);
        return a >= 0 && region[a] === keep;
      }).length;
      if (cn)
        throw Error(
          'The space around that point is open to the outside somewhere other than flat ends at the edge of the part. Close the other openings in CAD, or export the fluid volume itself and choose "the part is the fluid".',
        );
    } else {
      for (const c of leaf) if (state[c] === 1 && region[c] < 0) fill(c);
      vols.forEach((v, i) => {
        if (keep < 0 || v > vols[keep]) keep = i;
      });
    }
    if (keep < 0)
      throw Error(ext3 ? 'No open space was found around the part.' : 'No fluid space was found inside the part. Check that the skin is closed.');
    const extra = o.flow === 'hollow' ? 0 : vols.reduce((s, v, i) => s + (i !== keep && v > 30 ? 1 : 0), 0);
    for (const c of leaf) if (state[c] === 1 && region[c] !== keep) state[c] = 2;
    if (ext3 && !thin.size && !leaf.some(c => state[c] === 2))
      throw Error('The part is smaller than the cells around it. Use more cells across the part.');
    lap('classify');
    if (o.count) {
      let n = 0,
        w = 0;
      for (const c of leaf) {
        if (state[c] !== 1) continue;
        n++;
        for (let d = 0; d < 6; d++) {
          const q = tree.over(c, d);
          if (q < 0 ? !ext3 && o.flow === 'inside' : tree.kid[q] < 0 && (state[q] !== 1 || walled(c, q))) w++;
        }
      }
      const N = Math.max(0, Math.round(o.layers || 0)),
        all = n + N * w;
      return { cells: all, base: n, wall: w, size: hm, seconds: ((now() - T0) / 1000) * (N ? 3.2 : 2.2), over: all > o.max };
    }
    /* points, faces and cells */
    tell('Building cells');
    let M;
    for (let pass = 0; ; pass++) {
      M = build();
      if (!M.fix.length || pass > 7) break;
      for (const c of M.fix) state[c] = 2;
    }
    function build() {
      const NX = K[0] + 1,
        NY = K[1] + 1,
        cid = new Int32Array(nT).fill(-1),
        cells = [];
      for (const c of leaf)
        if (state[c] === 1) {
          cid[c] = cells.length;
          cells.push(c);
        }
      if (cells.length > o.max)
        throw Error(
          `That mesh has ${Math.round(cells.length / 1000)} thousand cells, over the limit of ${Math.round(o.max / 1000)} thousand. Use fewer cells across the part, or raise the limit.`,
        );
      const map = new NumMap(cells.length * 1.4),
        P = new Grow(Float64Array, cells.length * 4),
        key = (x, y, z) => x + NX * (y + NY * z),
        node = (x, y, z) => {
          const k = key(x, y, z);
          let v = map.get(k);
          if (v < 0) {
            v = P.n / 3;
            map.set(k, v);
            P.push(pos1(0, x));
            P.push(pos1(1, y));
            P.push(pos1(2, z));
          }
          return v;
        };
      const co = (c, i) => {
        const s = R >> tree.lev[c];
        return [tree.X[c] + (i & 1 ? s : 0), tree.Y[c] + (i & 2 ? s : 0), tree.Z[c] + (i & 4 ? s : 0)];
      };
      for (const c of cells) for (let i = 0; i < 8; i++) node(...co(c, i));
      const fN = new Grow(Int32Array, cells.length * 14),
        fO = new Grow(Int32Array, cells.length * 4),
        ow = new Grow(Int32Array, cells.length * 4),
        ne = new Grow(Int32Array, cells.length * 4),
        kd = new Grow(Int8Array, cells.length * 4);
      fO.push(0);
      const face = (q, d, a, b, kind) => {
        const F = FACE[d];
        for (let i = 0; i < 4; i++) {
          const A = co(q, F[i]),
            Bq = co(q, F[(i + 1) % 4]);
          fN.push(map.get(key(...A)));
          const mx = A[0] + Bq[0],
            my = A[1] + Bq[1],
            mz = A[2] + Bq[2];
          if (!(mx & 1) && !(my & 1) && !(mz & 1)) {
            const m = map.get(key(mx / 2, my / 2, mz / 2));
            if (m >= 0) fN.push(m);
          }
        }
        fO.push(fN.n);
        ow.push(a);
        ne.push(b);
        kd.push(kind);
      };
      for (const c of cells) {
        const a = cid[c];
        for (let d = 0; d < 6; d++) {
          const n = tree.over(c, d);
          if (n < 0) {
            face(c, d, a, -1, d + 1);
            continue;
          }
          if (tree.kid[n] >= 0) {
            for (let i = 0; i < 8; i++)
              if (((i >> (d >> 1)) & 1) === (d & 1 ? 0 : 1)) {
                const q = tree.kid[n] + i;
                if (cid[q] < 0) face(q, d ^ 1, a, -1, 7);
              }
            continue;
          }
          const b = cid[n];
          if (b < 0) face(c, d, a, -1, 7);
          else if (walled(c, n)) face(c, d, a, -1, 7);
          else if (tree.lev[n] < tree.lev[c] || d & 1) face(c, d, a, b, 0);
        }
      }
      const m = { P: P.out(), fN: fN.out(), fO: fO.out(), ow: ow.out(), ne: ne.out(), kd: kd.out(), nc: cells.length, cells, fix: [] },
        np = m.P.length / 3;
      // an edge shared by four wall faces pinches the fluid: fill one of the two cells
      const em = new NumMap(4096),
        ec = new Grow(Int8Array, 4096),
        eo = new Grow(Int32Array, 4096);
      for (let f = 0; f < m.kd.length; f++)
        if (m.kd[f] === 7)
          for (let i = m.fO[f]; i < m.fO[f + 1]; i++) {
            const a = m.fN[i],
              b = m.fN[i + 1 < m.fO[f + 1] ? i + 1 : m.fO[f]],
              k = a < b ? a * np + b : b * np + a;
            let e = em.get(k);
            if (e < 0) {
              em.set(k, ec.push(1));
              eo.push(m.ow[f]);
            } else if (++ec.a[e] > 2 && eo.a[e] !== m.ow[f] && !thin.size) m.fix.push(cells[m.ow[f]]);
          }
      return m;
    }
    lap('cells');
    split4(M);
    const mesh = finish(M, S, { o, u, lo, K, h: hm, sgn, axis, ds, ua, ext3, tell, lap, log, extra, thin: thin.size, T0, parts });
    return mesh;
  };

  /* Where the fluid touches itself only at a point or an edge, give each side its own copy of the point, so both can move freely. */
  function split4(M) {
    const { fN, fO, ow, ne, kd } = M,
      np = M.P.length / 3,
      on = new Uint8Array(np),
      nf = kd.length;
    for (let f = 0; f < nf; f++) if (kd[f] === 7) for (let i = fO[f]; i < fO[f + 1]; i++) on[fN[i]] = 1;
    const cnt = new Int32Array(np + 1);
    for (let f = 0; f < nf; f++) for (let i = fO[f]; i < fO[f + 1]; i++) if (on[fN[i]]) cnt[fN[i] + 1]++;
    for (let v = 0; v < np; v++) cnt[v + 1] += cnt[v];
    const list = new Int32Array(cnt[np]),
      p = cnt.slice();
    for (let f = 0; f < nf; f++) for (let i = fO[f]; i < fO[f + 1]; i++) if (on[fN[i]]) list[p[fN[i]]++] = f;
    const add = [];
    let nn = np,
      made = 0;
    for (let v = 0; v < np; v++) {
      if (!on[v]) continue;
      const cs = [],
        g = [];
      const id = c => {
          let i = cs.indexOf(c);
          if (i < 0) {
            i = cs.length;
            cs.push(c);
            g.push(i);
          }
          return i;
        },
        root = i => {
          while (g[i] !== i) i = g[i];
          return i;
        };
      for (let k = cnt[v]; k < cnt[v + 1]; k++) {
        const f = list[k],
          a = id(ow[f]);
        if (ne[f] >= 0) {
          const b = root(id(ne[f])),
            r = root(a);
          if (r !== b) g[Math.max(r, b)] = Math.min(r, b);
        }
      }
      const rs = [...new Set(g.map((_, i) => root(i)))];
      if (rs.length < 2) continue;
      const nid = { [rs[0]]: v };
      for (const r of rs.slice(1)) {
        nid[r] = nn++;
        add.push(M.P[3 * v], M.P[3 * v + 1], M.P[3 * v + 2]);
        made++;
      }
      for (let k = cnt[v]; k < cnt[v + 1]; k++) {
        const f = list[k],
          w = nid[root(cs.indexOf(ow[f]))];
        if (w !== v) for (let i = fO[f]; i < fO[f + 1]; i++) if (fN[i] === v) fN[i] = w;
      }
    }
    if (made) {
      const P = new Float64Array(3 * nn);
      P.set(M.P);
      P.set(add, 3 * np);
      M.P = P;
    }
    M.copies = made;
  }
  /* ---------- moving points without breaking cells ---------- */
  class Mover {
    constructor(M) {
      this.M = M;
      const { fN, fO, ow, ne, kd, nc } = M,
        nf = (this.nf = kd.length);
      this.np = M.P.length / 3;
      const c0 = (this.c0 = new Int32Array(nc + 1));
      for (let f = 0; f < nf; f++) {
        c0[ow[f] + 1]++;
        if (ne[f] >= 0) c0[ne[f] + 1]++;
      }
      for (let c = 0; c < nc; c++) c0[c + 1] += c0[c];
      const p = c0.slice(),
        cl = (this.cl = new Int32Array(c0[nc]));
      for (let f = 0; f < nf; f++) {
        cl[p[ow[f]]++] = f;
        if (ne[f] >= 0) cl[p[ne[f]]++] = f;
      }
      this.C = new Float64Array(3 * nf);
      this.A = new Float64Array(3 * nf);
      this.ar = new Float64Array(nf);
      this.cc = new Float64Array(3 * nc);
      for (let f = 0; f < nf; f++) this.geom(f);
      for (let c = 0; c < nc; c++) this.center(c);
      // list the points of every face so that it looks out of its first cell
      for (let f = 0; f < nf; f++) {
        const o = 3 * ow[f],
          q = 3 * f;
        if (
          this.A[q] * (this.C[q] - this.cc[o]) + this.A[q + 1] * (this.C[q + 1] - this.cc[o + 1]) + this.A[q + 2] * (this.C[q + 2] - this.cc[o + 2]) <
          0
        ) {
          fN.subarray(fO[f], fO[f + 1]).reverse();
          for (let d = 0; d < 3; d++) this.A[q + d] = -this.A[q + d];
        }
      }
    }
    geom(f) {
      // area vector, area and centroid
      const { fN, fO, P } = this.M,
        a = fO[f],
        n = fO[f + 1] - a;
      let x = 0,
        y = 0,
        z = 0;
      for (let k = a; k < a + n; k++) {
        const v = 3 * fN[k];
        x += P[v];
        y += P[v + 1];
        z += P[v + 2];
      }
      x /= n;
      y /= n;
      z /= n;
      let sx = 0,
        sy = 0,
        sz = 0,
        w = 0,
        cx = 0,
        cy = 0,
        cz = 0,
        p = 3 * fN[a + n - 1];
      for (let k = a; k < a + n; k++) {
        const v = 3 * fN[k],
          ux = P[p] - x,
          uy = P[p + 1] - y,
          uz = P[p + 2] - z,
          vx = P[v] - x,
          vy = P[v + 1] - y,
          vz = P[v + 2] - z,
          i = uy * vz - uz * vy,
          j = uz * vx - ux * vz,
          l = ux * vy - uy * vx,
          r = Math.sqrt(i * i + j * j + l * l);
        sx += i;
        sy += j;
        sz += l;
        w += r;
        cx += r * (ux + vx);
        cy += r * (uy + vy);
        cz += r * (uz + vz);
        p = v;
      }
      const q = 3 * f,
        t = w > 0 ? 1 / (3 * w) : 0;
      this.C[q] = x + cx * t;
      this.C[q + 1] = y + cy * t;
      this.C[q + 2] = z + cz * t;
      this.A[q] = sx / 2;
      this.A[q + 1] = sy / 2;
      this.A[q + 2] = sz / 2;
      this.ar[f] = Math.sqrt(sx * sx + sy * sy + sz * sz) / 2;
    }
    center(c) {
      const { cl, c0, C, ar, cc } = this;
      let x = 0,
        y = 0,
        z = 0,
        w = 0;
      for (let k = c0[c]; k < c0[c + 1]; k++) {
        const f = cl[k],
          a = ar[f];
        w += a;
        x += a * C[3 * f];
        y += a * C[3 * f + 1];
        z += a * C[3 * f + 2];
      }
      cc[3 * c] = x / w;
      cc[3 * c + 1] = y / w;
      cc[3 * c + 2] = z / w;
    }
    // shape of a cell: smallest distance from its centre to a face, over the average one; 1 for a cube, below 0 when folded
    shape(c) {
      const { cl, c0, C, A, ar, cc, M } = this,
        x = cc[3 * c],
        y = cc[3 * c + 1],
        z = cc[3 * c + 2];
      let V = 0,
        S = 0,
        mn = 1e300;
      for (let k = c0[c]; k < c0[c + 1]; k++) {
        const f = cl[k],
          q = 3 * f,
          s = M.ow[f] === c ? 1 : -1;
        const v = s * (A[q] * (C[q] - x) + A[q + 1] * (C[q + 1] - y) + A[q + 2] * (C[q + 2] - z));
        V += v;
        S += ar[f];
        const hgt = v / (ar[f] + 1e-300);
        if (ar[f] > 0 && hgt < mn) mn = hgt;
      }
      return V > 0 ? (mn * S) / V : -1;
    }
    lean(f) {
      const { cc, A, ar, M } = this,
        a = 3 * M.ow[f],
        e = 3 * M.ne[f],
        q = 3 * f,
        x = cc[e] - cc[a],
        y = cc[e + 1] - cc[a + 1],
        z = cc[e + 2] - cc[a + 2];
      return (A[q] * x + A[q + 1] * y + A[q + 2] * z) / (ar[f] * Math.sqrt(x * x + y * y + z * z) + 1e-300);
    }
    // points within `rings` cells of the marked ones, with their links, and every face and cell they touch
    band(set, rings) {
      const { M, np, nf, cl, c0 } = this,
        { fN, fO, ow, ne } = M,
        on = Uint8Array.from(set),
        cell = new Uint8Array(M.nc);
      for (let r = 0; r <= rings; r++) {
        const add = [];
        for (let f = 0; f < nf; f++) {
          let hit = 0;
          for (let k = fO[f]; k < fO[f + 1]; k++)
            if (on[fN[k]]) {
              hit = 1;
              break;
            }
          if (hit) {
            if (!cell[ow[f]]) {
              cell[ow[f]] = 1;
              add.push(ow[f]);
            }
            if (ne[f] >= 0 && !cell[ne[f]]) {
              cell[ne[f]] = 1;
              add.push(ne[f]);
            }
          }
        }
        if (r < rings) for (const c of add) for (let k = c0[c]; k < c0[c + 1]; k++) for (let i = fO[cl[k]]; i < fO[cl[k] + 1]; i++) on[fN[i]] = 1;
      }
      const faces = [],
        cells = [],
        pts = [],
        free = [];
      for (let c = 0; c < M.nc; c++) if (cell[c]) cells.push(c);
      for (let v = 0; v < np; v++)
        if (on[v]) {
          pts.push(v);
          if (!set[v]) free.push(v);
        }
      const cnt = new Int32Array(np + 1);
      for (let f = 0; f < nf; f++) {
        let hit = 0;
        for (let k = fO[f]; k < fO[f + 1]; k++)
          if (on[fN[k]]) {
            hit = 1;
            break;
          }
        if (!hit) continue;
        faces.push(f);
        for (let k = fO[f]; k < fO[f + 1]; k++) if (on[fN[k]]) cnt[fN[k] + 1] += 2;
      }
      for (let v = 0; v < np; v++) cnt[v + 1] += cnt[v];
      const ls = new Int32Array(cnt[np]),
        end = cnt.slice(0, np);
      const put = (a, b) => {
        for (let k = cnt[a]; k < end[a]; k++) if (ls[k] === b) return;
        ls[end[a]++] = b;
      };
      for (const f of faces) {
        const a = fO[f],
          n = fO[f + 1] - a;
        for (let k = 0; k < n; k++) {
          const v = fN[a + k],
            w = fN[a + ((k + 1) % n)];
          if (on[v]) put(v, w);
          if (on[w]) put(w, v);
        }
      }
      const ring = new Uint8Array(np).fill(255),
        root = new Int32Array(np).fill(-1);
      let cur = pts.filter(v => set[v]);
      for (const v of cur) {
        ring[v] = 0;
        root[v] = v;
      }
      for (let r = 1; cur.length && r < 250; r++) {
        const nx = [];
        for (const v of cur)
          for (let k = cnt[v]; k < end[v]; k++) {
            const w = ls[k];
            if (on[w] && ring[w] === 255) {
              ring[w] = r;
              root[w] = root[v];
              nx.push(w);
            }
          }
        cur = nx;
      }
      free.sort((a, b) => ring[a] - ring[b]);
      return { faces, cells, pts, free, l0: cnt, l1: end, ls, ring, root };
    }
    // put the points of the last push back where they were
    undo() {
      this.M.P.set(this.P0);
      for (const f of this.B.faces) this.geom(f);
      for (const c of this.B.cells) this.center(c);
    }
    // widen a set of points by one ring of boundary faces
    spread(set) {
      const { fN, fO, ne } = this.M,
        add = [];
      for (let f = 0; f < this.nf; f++) {
        if (ne[f] >= 0) continue;
        let hit = false;
        for (let k = fO[f]; k < fO[f + 1]; k++) if (set[fN[k]]) hit = true;
        if (hit) for (let k = fO[f]; k < fO[f + 1]; k++) add.push(fN[k]);
      }
      for (const v of add) set[v] = 1;
    }
    /* Move the marked points by D, let nearby points follow smoothly, and hold back wherever a cell would be damaged.
     tie(v, X) keeps a point on a plane; also(X, sc) may name more points to hold back; `least` drops tiny leftovers to zero. Returns the share of D each point got. */
    push(set, D, { rings = 3, tie = null, also = null, least = 0, tol = (cad.tune || {}).tol || 0.12, cos = (cad.tune || {}).cos || 0.22 } = {}) {
      const { M, C, A, ar, cc } = this,
        P0 = M.P.slice(),
        P = M.P,
        B = this.band(set, rings),
        sc = new Float32Array(this.np).fill(1),
        X = new Float64Array(3 * this.np),
        mark = new Uint8Array(this.np),
        marked = B.pts.filter(v => set[v]),
        stats = { rounds: 0 },
        { ring, root } = B,
        fade = r => Math.max(0, 1 - r / (rings + 1.5));
      // a cell may not get much worse than it started
      const s0 = Float32Array.from(B.cells, c => Math.min(tol, 0.6 * this.shape(c))),
        l0 = Float32Array.from(B.faces, f => (M.ne[f] < 0 ? -1 : Math.min(cos, 0.7 * this.lean(f)))),
        a0 = Float64Array.from(B.faces, f => 0.03 * ar[f]);
      for (let it = 0; it < 48; it++) {
        stats.rounds = it + 1;
        for (const v of marked) for (let d = 0; d < 3; d++) X[3 * v + d] = sc[v] * D[3 * v + d];
        // first guess: carry the wall's movement inward, fading with distance; then smooth it
        for (const v of B.free) {
          let x = 0,
            y = 0,
            z = 0,
            n = 0;
          const r = ring[v];
          for (let k = B.l0[v]; k < B.l1[v]; k++) {
            const w = B.ls[k];
            if (ring[w] < r) {
              x += X[3 * w];
              y += X[3 * w + 1];
              z += X[3 * w + 2];
              n++;
            }
          }
          const q = n ? fade(r) / (fade(r - 1) || 1) / n : 0;
          X[3 * v] = x * q;
          X[3 * v + 1] = y * q;
          X[3 * v + 2] = z * q;
          if (tie) tie(v, X);
        }
        for (let s = 0; s < 4; s++)
          for (const v of B.free) {
            let x = 0,
              y = 0,
              z = 0;
            const a = B.l0[v],
              b = B.l1[v];
            for (let k = a; k < b; k++) {
              const w = 3 * B.ls[k];
              x += X[w];
              y += X[w + 1];
              z += X[w + 2];
            }
            const q = 0.5 / (b - a || 1);
            X[3 * v] = 0.5 * X[3 * v] + x * q;
            X[3 * v + 1] = 0.5 * X[3 * v + 1] + y * q;
            X[3 * v + 2] = 0.5 * X[3 * v + 2] + z * q;
            if (tie) tie(v, X);
          }
        for (const v of B.pts) for (let d = 0; d < 3; d++) P[3 * v + d] = P0[3 * v + d] + (set[v] ? 1 : sc[v]) * X[3 * v + d];
        for (const f of B.faces) this.geom(f);
        for (const c of B.cells) this.center(c);
        mark.fill(0);
        let n = 0;
        const cellPts = c => {
          n++;
          for (let k = this.c0[c]; k < this.c0[c + 1]; k++)
            for (let i = M.fO[this.cl[k]]; i < M.fO[this.cl[k] + 1]; i++) {
              const v = M.fN[i],
                r = root[v];
              if (r >= 0) mark[r] = 1;
              if (it > 26) mark[v] = 1;
            }
        };
        for (let i = 0; i < B.cells.length; i++) if (this.shape(B.cells[i]) < s0[i]) cellPts(B.cells[i]);
        for (let i = 0; i < B.faces.length; i++) {
          const f = B.faces[i];
          if (ar[f] < a0[i] || (M.ne[f] >= 0 && this.lean(f) < l0[i])) {
            cellPts(M.ow[f]);
            if (M.ne[f] >= 0) cellPts(M.ne[f]);
          }
        }
        const n1 = n,
          n2 = also ? also(X, sc, mark) || 0 : 0;
        n += n2;
        if (cad.trace && it % 3 === 0)
          cad.trace('round ' + it, { cells: n1, wall: n2, held: marked.filter(v => sc[v] < 1).length, dropped: marked.filter(v => !sc[v]).length });
        if (!n) break;
        stats.held = n;
        if (it > 30) for (const v of B.pts) if (mark[v] === 1) for (let k = B.l0[v]; k < B.l1[v]; k++) if (!mark[B.ls[k]]) mark[B.ls[k]] = 2;
        const k = it < 8 ? 0.9 : it < 18 ? 0.75 : it < 26 ? 0.5 : 0;
        for (const v of B.pts)
          if (mark[v]) {
            sc[v] *= k;
            if (set[v] && sc[v] < least) sc[v] = 0;
          }
        // neighbouring wall points should not differ too much
        if (it < 26)
          for (let s = 0; s < 2; s++)
            for (const v of marked)
              if (sc[v] > 0)
                for (let k = B.l0[v]; k < B.l1[v]; k++) {
                  const w = B.ls[k];
                  if (set[w] && sc[w] > 0 && sc[v] > 1.7 * sc[w]) sc[v] = 1.7 * sc[w];
                }
      }
      this.P0 = P0;
      this.X = X;
      this.B = B;
      this.stats = stats;
      return sc;
    }
  }
  const typeOf = n =>
    /inlet|inflow/i.test(n) ? 'velocity-inlet' : /outlet|outflow|exit/i.test(n) ? 'pressure-outlet' : /^sym/i.test(n) ? 'symmetry' : 'wall';

  /* ---------- snapping to the real surface, wall layers, and the finished mesh ---------- */
  function finish(M, S, c) {
    const { o, h, sgn, tell, lap } = c;
    if (o.flow === 'inside') for (let f = 0; f < M.kd.length; f++) if (M.kd[f] > 0) M.kd[f] = 7;
    const mv = new Mover(M),
      notes = [];
    lap('links');
    const planes = new Uint8Array(mv.np);
    for (let f = 0; f < mv.nf; f++) {
      const k = M.kd[f];
      if (k > 0 && k < 7) for (let i = M.fO[f]; i < M.fO[f + 1]; i++) planes[M.fN[i]] |= 1 << ((k - 1) >> 1);
    }
    const reg = new Int32Array(mv.nf).fill(-1);
    let fit = null;
    tell('Fitting cells to the surface');
    fit = snap(M, S, mv, planes, reg, { h, sgn, move: o.snap !== false });
    lap('snap');
    /* zones: box sides, then the named faces of the part */
    const names = [],
      types = [],
      idx = {},
      zone = (n, t) => {
        if (idx[n] === undefined) {
          idx[n] = names.length;
          names.push(n);
          types.push(t);
        }
        return idx[n];
      },
      zn = new Int32Array(mv.nf).fill(-1),
      sideName = d => {
        if (!c.ext3) return ['opening-' + SIDE[d], d >> 1 === c.axis && (d & 1) === (c.ds > 0 ? 0 : 1) ? 'velocity-inlet' : 'pressure-outlet'];
        const a = d >> 1,
          hiSide = d & 1;
        if (a === c.axis) return (hiSide === 1) === c.ds > 0 ? ['outlet', 'pressure-outlet'] : ['inlet', 'velocity-inlet'];
        if (a === c.ua) return hiSide ? ['top-side', 'symmetry'] : o.floor ? ['ground', 'wall'] : ['bottom-side', 'symmetry'];
        return hiSide ? ['side-b', 'symmetry'] : ['side-a', 'symmetry'];
      };
    for (const d of c.ext3 ? [2 * c.axis + (c.ds > 0 ? 0 : 1), 2 * c.axis + (c.ds > 0 ? 1 : 0), 0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5])
      for (let f = 0; f < mv.nf; f++)
        if (M.kd[f] === d + 1) {
          zn[f] = zone(...sideName(d));
        }
    for (let f = 0; f < mv.nf; f++)
      if (M.kd[f] === 7) {
        const F = S.faces[S.faceOf[reg[f]]] || { name: 'skin' };
        zn[f] = zone(F.name, F.type || typeOf(F.name));
      }
    const N = Math.max(0, Math.min(12, Math.round(o.layers || 0))),
      how = {
        N,
        ratio: Math.max(1, +o.ratio || 1.2),
        thick: Math.max(0.1, Math.min(1.5, +o.thick || 0.6)),
        first: Math.max(0, +o.first || 0),
        skip: null,
        share: null,
      };
    let lay = null,
      mesh;
    // wall layers are dropped locally, only where they would damage a cell
    for (let pass = 0; ; pass++) {
      let out = { P: M.P, fN: M.fN, fO: M.fO, ow: M.ow, ne: M.ne, zn, nc: M.nc };
      if (N) {
        if (!pass) tell('Adding wall layers');
        lay = layers(M, mv, zn, types, planes, how);
        if (lay) out = lay;
        lap('layers');
      }
      if (!pass) tell('Finishing');
      mesh = pack(out, names, types);
      const bad = faults(mesh, lay ? (pass < 5 ? 0.18 : 0.05) : 0.02);
      lap('check');
      if (!bad.length) break;
      if (cad.trace) cad.trace('damaged cells', bad.length);
      if (lay && pass < 7) {
        how.skip = how.skip || new Uint8Array(mv.np);
        const more = new Uint8Array(mv.np);
        for (const c of bad) for (const v of lay.points(c)) more[v] = 1;
        if (pass > 1) mv.spread(more);
        for (let v = 0; v < mv.np; v++) if (more[v]) how.skip[v] = 1;
        how.share = lay.kept;
        mv.undo();
        continue;
      }
      if (N) {
        const again = cad.mesh(c.parts, { ...o, layers: 0 });
        again.notes.push('Wall layers were left out because they damaged some cells.');
        return again;
      }
      if (o.snap === false) break;
      const again = cad.mesh(c.parts, { ...o, layers: 0, snap: false });
      again.notes.push('The surface was left stepped because fitting it damaged some cells.');
      return again;
    }
    if (MR.renumber) MR.renumber(mesh);
    if (fit.moved) notes.push(`${fit.pct.toFixed(1)}% of surface points sit on the real surface.`);
    if (lay)
      notes.push(
        `${plural(N, 'wall layer')} on ${lay.share.toFixed(1)}% of the wall, first cell about ${+(lay.first * 1000).toPrecision(3)} mm high.`,
      );
    if (c.extra) notes.push(`${plural(c.extra, 'separate space')} not connected to the main flow ${c.extra === 1 ? 'was' : 'were'} left out.`);
    if (c.thin > 0.01 * M.kd.reduce((n, k) => n + (k === 7), 0))
      notes.push('Some walls are thinner than a cell; they are kept as walls with fluid on both sides.');
    if (!c.ext3 && !mesh.zones.some(z => /inlet/.test(z.type)))
      notes.push('No face is named as an inlet yet. Name one face inlet and one outlet, or set them under Boundaries.');
    lap('order');
    mesh.notes = notes;
    mesh.fit = { ...fit, layers: lay ? { first: lay.first, share: lay.share } : null };
    mesh.log = { ...c.log, total: Math.round(now() - c.T0) };
    mesh.surface = h;
    return mesh;
  }
  // interior faces first, then one block per zone
  function pack(out, names, types) {
    const nf = out.ow.length,
      ord = new Int32Array(nf),
      cnt = new Int32Array(names.length + 2);
    for (let f = 0; f < nf; f++) cnt[out.zn[f] + 2]++;
    for (let i = 0; i < names.length + 1; i++) cnt[i + 1] += cnt[i];
    const at = cnt.slice();
    for (let f = 0; f < nf; f++) ord[at[out.zn[f] + 1]++] = f;
    const fOff = new Int32Array(nf + 1),
      fN = new Int32Array(out.fN.length),
      owner = new Int32Array(nf),
      neigh = new Int32Array(nf),
      use = new Int32Array(out.P.length / 3).fill(-1),
      P = new Grow(Float64Array, out.P.length);
    let q = 0;
    for (let i = 0; i < nf; i++) {
      const f = ord[i];
      for (let k = out.fO[f]; k < out.fO[f + 1]; k++) {
        const v = out.fN[k];
        if (use[v] < 0) {
          use[v] = P.n / 3;
          P.push(out.P[3 * v]);
          P.push(out.P[3 * v + 1]);
          P.push(out.P[3 * v + 2]);
        }
        fN[q++] = use[v];
      }
      fOff[i + 1] = q;
      owner[i] = out.ow[f];
      neigh[i] = out.ne[f];
    }
    return {
      dim: 3,
      nodes: P.out(),
      fOff,
      fN,
      owner,
      neigh,
      nInt: cnt[1],
      nf,
      nc: out.nc,
      zones: names.map((n, i) => ({ name: n, type: types[i], start: cnt[i + 1], count: cnt[i + 2] - cnt[i + 1] })).filter(z => z.count),
      cellZone: new Int32Array(out.nc),
      cellZones: [{ name: 'fluid', type: 'fluid' }],
    };
  }
  // cells that are inside out, not closed, or have a face that looks the wrong way, as the solver will see them
  function faults(mesh, lean) {
    const { nf, nc, owner, neigh } = mesh,
      g = MR.geometry(mesh),
      s = new Float64Array(3 * nc),
      a = new Float64Array(nc),
      V = new Float64Array(nc),
      bad = new Uint8Array(nc);
    for (let f = 0; f < nf; f++) {
      const x = g.Sx[f],
        y = g.Sy[f],
        z = g.Sz[f],
        A = Math.sqrt(x * x + y * y + z * z),
        i = owner[f],
        j = neigh[f],
        v = (x * g.fx[f] + y * g.fy[f] + z * g.fz[f]) / 3;
      if (!(A > 0)) {
        bad[i] = 1;
        if (j >= 0) bad[j] = 1;
        continue;
      }
      a[i] += A;
      V[i] += v;
      s[3 * i] += x;
      s[3 * i + 1] += y;
      s[3 * i + 2] += z;
      if (j < 0) continue;
      a[j] += A;
      V[j] -= v;
      s[3 * j] -= x;
      s[3 * j + 1] -= y;
      s[3 * j + 2] -= z;
      // the line between the two centres has to pass through the face the right way
      const dx = g.cx[j] - g.cx[i],
        dy = g.cy[j] - g.cy[i],
        dz = g.cz[j] - g.cz[i];
      if (!(x * dx + y * dy + z * dz > lean * A * Math.sqrt(dx * dx + dy * dy + dz * dz))) bad[i] = bad[j] = 1;
    }
    const out = [];
    for (let c = 0; c < nc; c++)
      if (bad[c] || !(V[c] > 0) || !((Math.abs(s[3 * c]) + Math.abs(s[3 * c + 1]) + Math.abs(s[3 * c + 2])) / a[c] < 1e-9)) out.push(c);
    return out;
  }
  // area vector and centre of a polygon given as x, y, z, x, y, z, ..., measured the way MR.geometry does it
  function measure(Q, n, out, o) {
    let x = 0,
      y = 0,
      z = 0,
      sx = 0,
      sy = 0,
      sz = 0;
    for (let i = 0; i < 3 * n; i += 3) {
      x += Q[i];
      y += Q[i + 1];
      z += Q[i + 2];
    }
    x /= n;
    y /= n;
    z /= n;
    for (let i = 0; i < n; i++) {
      const a = 3 * i,
        b = 3 * ((i + 1) % n),
        ux = Q[a] - x,
        uy = Q[a + 1] - y,
        uz = Q[a + 2] - z,
        vx = Q[b] - x,
        vy = Q[b + 1] - y,
        vz = Q[b + 2] - z;
      sx += (uy * vz - uz * vy) / 2;
      sy += (uz * vx - ux * vz) / 2;
      sz += (ux * vy - uy * vx) / 2;
    }
    const S = Math.sqrt(sx * sx + sy * sy + sz * sz) || 1e-300;
    let A = 0,
      ax = 0,
      ay = 0,
      az = 0;
    for (let i = 0; i < n; i++) {
      const a = 3 * i,
        b = 3 * ((i + 1) % n),
        ux = Q[a] - x,
        uy = Q[a + 1] - y,
        uz = Q[a + 2] - z,
        vx = Q[b] - x,
        vy = Q[b + 1] - y,
        vz = Q[b + 2] - z,
        w = ((uy * vz - uz * vy) * sx + (uz * vx - ux * vz) * sy + (ux * vy - uy * vx) * sz) / (2 * S);
      A += w;
      ax += (w * (ux + vx)) / 3;
      ay += (w * (uy + vy)) / 3;
      az += (w * (uz + vz)) / 3;
    }
    out[o] = sx;
    out[o + 1] = sy;
    out[o + 2] = sz;
    out[o + 3] = x + ax / A;
    out[o + 4] = y + ay / A;
    out[o + 5] = z + az / A;
  }
  function snap(M, S, mv, planes, reg, { h, sgn, move }) {
    const { P, fN, fO, kd } = M,
      { np, nf } = mv,
      wf = [],
      id = new Int32Array(np).fill(-1),
      wp = [],
      q = S.skin.q,
      F = S.F,
      N = S.N;
    for (let f = 0; f < nf; f++)
      if (kd[f] === 7) {
        wf.push(f);
        for (let k = fO[f]; k < fO[f + 1]; k++)
          if (id[fN[k]] < 0) {
            id[fN[k]] = wp.length;
            wp.push(fN[k]);
          }
      }
    const nw = wp.length,
      lim = 3 * h,
      facing = f => {
        const a = 3 * f,
          x = mv.A[a] * sgn,
          y = mv.A[a + 1] * sgn,
          z = mv.A[a + 2] * sgn,
          l = -0.08 * mv.ar[f];
        return t => N[3 * t] * x + N[3 * t + 1] * y + N[3 * t + 2] * z < l;
      };
    const assign = () => {
      for (const f of wf) {
        const x = mv.C[3 * f],
          y = mv.C[3 * f + 1],
          z = mv.C[3 * f + 2];
        S.skin.nearest(x, y, z, lim * lim, facing(f));
        if (S.skin.at < 0) S.skin.nearest(x, y, z);
        reg[f] = F[S.skin.at];
      }
    };
    assign();
    if (!move) return { moved: false };
    // straighten the line between patches: a face goes with most of its neighbours when that patch is just as close
    {
      const em = new NumMap(wf.length * 3),
        nb = new Map();
      for (const f of wf)
        for (let k = fO[f]; k < fO[f + 1]; k++) {
          const a = fN[k],
            b = fN[k + 1 < fO[f + 1] ? k + 1 : fO[f]],
            key = a < b ? a * np + b : b * np + a,
            g = em.get(key);
          if (g < 0) em.set(key, f);
          else if (g !== f) {
            (nb.get(f) || nb.set(f, []).get(f)).push(g);
            (nb.get(g) || nb.set(g, []).get(g)).push(f);
          }
        }
      for (let pass = 0; pass < 4; pass++) {
        let ch = 0;
        for (const f of wf) {
          const L = nb.get(f);
          if (!L || L.every(g => reg[g] === reg[f])) continue;
          const cn = new Map();
          for (const g of L) cn.set(reg[g], (cn.get(reg[g]) || 0) + 1);
          const own = cn.get(reg[f]) || 0;
          let best = -1,
            m = own;
          for (const [r, n] of cn)
            if (n > m) {
              m = n;
              best = r;
            }
          if (best < 0) continue;
          const x = mv.C[3 * f],
            y = mv.C[3 * f + 1],
            z = mv.C[3 * f + 2],
            d0 = Math.sqrt(S.skin.nearest(x, y, z)),
            d1 = Math.sqrt(S.skin.nearest(x, y, z, lim * lim, t => F[t] === best));
          if (S.skin.at >= 0 && d1 < d0 + 0.6 * h) {
            reg[f] = best;
            ch++;
          }
        }
        if (!ch) break;
      }
    }
    // which faces of the part meet at each wall point
    const w0 = new Int32Array(nw + 1);
    for (const f of wf) for (let k = fO[f]; k < fO[f + 1]; k++) w0[id[fN[k]] + 1]++;
    for (let i = 0; i < nw; i++) w0[i + 1] += w0[i];
    const wl = new Int32Array(w0[nw]),
      e0 = w0.slice();
    for (const f of wf) for (let k = fO[f]; k < fO[f + 1]; k++) wl[e0[id[fN[k]]]++] = f;
    const kind = new Uint8Array(nw),
      R = new Int32Array(3 * nw).fill(-1),
      Q = new Float64Array(3 * nw),
      T = new Float64Array(3 * nw),
      n1 = [0, 0, 0];
    for (let i = 0; i < nw; i++) {
      const v = 3 * wp[i];
      Q[3 * i] = P[v];
      Q[3 * i + 1] = P[v + 1];
      Q[3 * i + 2] = P[v + 2];
      const cn = new Map();
      for (let k = w0[i]; k < w0[i + 1]; k++) cn.set(reg[wl[k]], (cn.get(reg[wl[k]]) || 0) + 1);
      const L = [...cn].sort((a, b) => b[1] - a[1]);
      kind[i] = Math.min(3, L.length);
      for (let k = 0; k < Math.min(3, L.length); k++) R[3 * i + k] = L[k][0];
    }
    // corners go to the closest wall point that touches all their faces
    const spot = new Map();
    if (S.corners.length) {
      const cell = new Map(),
        key = (x, y, z) => x + ',' + y + ',' + z,
        H = 1.6 * h;
      S.corners.forEach(c => {
        const k = key(...c.p.map(v => Math.floor(v / H)));
        (cell.get(k) || cell.set(k, []).get(k)).push(c);
      });
      const want = [];
      for (let i = 0; i < nw; i++) {
        if (kind[i] < 3) continue;
        const p = [Q[3 * i], Q[3 * i + 1], Q[3 * i + 2]],
          g = p.map(v => Math.floor(v / H));
        for (let a = -1; a < 2; a++)
          for (let b = -1; b < 2; b++)
            for (let e = -1; e < 2; e++)
              for (const c of cell.get(key(g[0] + a, g[1] + b, g[2] + e)) || []) {
                const d = Math.hypot(c.p[0] - p[0], c.p[1] - p[1], c.p[2] - p[2]);
                if (d < 1.5 * h && [0, 1, 2].every(k => c.f.has(R[3 * i + k]))) want.push([d, i, c]);
              }
      }
      want.sort((a, b) => a[0] - b[0]);
      const used = new Set();
      for (const [, i, c] of want)
        if (!spot.has(i) && !used.has(c)) {
          spot.set(i, c);
          used.add(c);
        }
    }
    const near2 = (r, x, y, z, i) => {
        const ok = t => F[t] === r;
        let d = S.skin.nearest(x, y, z, lim * lim, ok);
        return S.skin.at >= 0 ? d : -1;
      },
      onEdge = (a, b, x, y, z) => {
        if (!S.edges) return -1;
        const pr = S.pairs,
          d = S.edges.nearest(x, y, z, 2.25 * h * h, t => (pr[2 * t] === a && pr[2 * t + 1] === b) || (pr[2 * t] === b && pr[2 * t + 1] === a));
        return S.edges.at >= 0 ? d : -1;
      };
    const links = new Map();
    for (const f of wf) {
      const a = fO[f],
        n = fO[f + 1] - a;
      for (let k = 0; k < n; k++) {
        const i = id[fN[a + k]],
          j = id[fN[a + ((k + 1) % n)]];
        if (kind[i] > 1 && kind[j] > 1) {
          (links.get(i) || links.set(i, new Set()).get(i)).add(j);
          (links.get(j) || links.set(j, new Set()).get(j)).add(i);
        }
      }
    }
    const FC = new Float64Array(3 * nf),
      rounds = 7;
    for (let it = 0; it < rounds; it++) {
      const w = it < rounds - 1 ? 0.65 : 0;
      for (const f of wf) {
        let x = 0,
          y = 0,
          z = 0;
        const n = fO[f + 1] - fO[f];
        for (let k = fO[f]; k < fO[f + 1]; k++) {
          const i = 3 * id[fN[k]];
          x += Q[i];
          y += Q[i + 1];
          z += Q[i + 2];
        }
        FC[3 * f] = x / n;
        FC[3 * f + 1] = y / n;
        FC[3 * f + 2] = z / n;
      }
      for (let i = 0; i < nw; i++) {
        const o = 3 * i,
          v = 3 * wp[i],
          pl = planes[wp[i]],
          a = R[o],
          b = R[o + 1],
          keepPlane = p => {
            for (let d = 0; d < 3; d++) if (pl & (1 << d)) p[d] = P[v + d];
            return p;
          };
        let p = [Q[o], Q[o + 1], Q[o + 2]],
          done = false;
        const c = spot.get(i);
        if (c) {
          T.set(c.p, o);
          continue;
        }
        if (kind[i] > 1) {
          const near = [...(links.get(i) || [])].filter(
            j => (R[3 * j] === a || R[3 * j + 1] === a || R[3 * j + 2] === a) && (R[3 * j] === b || R[3 * j + 1] === b || R[3 * j + 2] === b),
          );
          if (w && near.length === 2) for (let d = 0; d < 3; d++) p[d] += w * ((Q[3 * near[0] + d] + Q[3 * near[1] + d]) / 2 - p[d]);
          if (onEdge(a, b, ...p) >= 0) {
            p = S.edges.q.slice();
            done = true;
          } else {
            for (let r = 0; r < 10; r++) {
              for (const z of [a, b])
                if (near2(z, ...p) >= 0) {
                  p = [q[0], q[1], q[2]];
                  done = true;
                }
              keepPlane(p);
            }
            if (done && Math.hypot(p[0] - P[v], p[1] - P[v + 1], p[2] - P[v + 2]) > 1.7 * h) {
              done = false;
              p = [Q[o], Q[o + 1], Q[o + 2]];
            }
          }
        }
        if (!done) {
          if (w) {
            let x = 0,
              y = 0,
              z = 0;
            const n = w0[i + 1] - w0[i];
            for (let k = w0[i]; k < w0[i + 1]; k++) {
              const f = 3 * wl[k];
              x += FC[f];
              y += FC[f + 1];
              z += FC[f + 2];
            }
            p[0] += w * (x / n - p[0]);
            p[1] += w * (y / n - p[1]);
            p[2] += w * (z / n - p[2]);
          }
          keepPlane(p);
          for (let r = 0; r < (pl ? 5 : 1); r++) {
            if (near2(a, ...p) < 0) {
              S.skin.nearest(...p);
            }
            p = keepPlane([q[0], q[1], q[2]]);
          }
        }
        T.set(keepPlane(p), o);
      }
      Q.set(T);
    }
    // neighbours on the wall must not land on the same spot: move the freer one toward the middle of its faces, and hold back what is left
    const pairs = [],
      gapOf = (X, i, j) => Math.hypot(X[3 * i] - X[3 * j], X[3 * i + 1] - X[3 * j + 1], X[3 * i + 2] - X[3 * j + 2]);
    for (const f of wf)
      for (let k = fO[f]; k < fO[f + 1]; k++) {
        const a = fN[k],
          b = fN[k + 1 < fO[f + 1] ? k + 1 : fO[f]];
        if (a < b) pairs.push([a, b, gapOf(P, a, b)]);
      }
    for (let pass = 0; pass < 4; pass++) {
      let near = 0;
      for (const [a, b, l] of pairs) {
        const i = id[a],
          j = id[b];
        if (gapOf(Q, i, j) > 0.3 * l) continue;
        const m = spot.has(i) || (kind[i] > kind[j] && !spot.has(j)) ? j : i;
        if (spot.has(m)) continue;
        const p = [0, 0, 0],
          n = w0[m + 1] - w0[m],
          pl = planes[wp[m]];
        for (let k = w0[m]; k < w0[m + 1]; k++) {
          const f = wl[k],
            c = fO[f + 1] - fO[f];
          for (let e = fO[f]; e < fO[f + 1]; e++) for (let d = 0; d < 3; d++) p[d] += Q[3 * id[fN[e]] + d] / (c * n);
        }
        if (near2(R[3 * m], ...p) >= 0) for (let d = 0; d < 3; d++) p[d] = q[d];
        for (let d = 0; d < 3; d++) Q[3 * m + d] = pl & (1 << d) ? P[3 * wp[m] + d] : p[d];
        near++;
      }
      if (!near) break;
    }
    const crowded = (X, sc, mark) => {
      let n = 0;
      for (const [a, b, l] of pairs)
        if (gapOf(P, a, b) < 0.15 * l && (sc[a] > 0 || sc[b] > 0)) {
          mark[a] = mark[b] = 1;
          n++;
        }
      return n;
    };
    const set = new Uint8Array(np),
      D = new Float64Array(3 * np);
    for (let i = 0; i < nw; i++) {
      const v = 3 * wp[i];
      set[wp[i]] = 1;
      for (let d = 0; d < 3; d++) D[v + d] = Q[3 * i + d] - P[v + d];
    }
    const tie = (v, X) => {
        const m = planes[v];
        if (m) for (let d = 0; d < 3; d++) if (m & (1 << d)) X[3 * v + d] = 0;
      },
      sc = mv.push(set, D, { rings: 3, tie, also: crowded });
    let on = 0,
      worst = 0;
    for (const v of wp) {
      const d = Math.hypot(D[3 * v], D[3 * v + 1], D[3 * v + 2]) * (1 - sc[v]);
      if (d < 0.02 * h) on++;
      worst = Math.max(worst, d / h);
    }
    assign();
    return { moved: true, pct: (100 * on) / nw, worst, points: nw, rounds: mv.stats.rounds };
  }
  function layers(M, mv, zn, types, planes, { N, ratio, thick, first: h1, skip, share }) {
    const { P, fN, fO, ow, ne } = M,
      { np, nf, A, ar } = mv,
      wf = [],
      isW = new Uint8Array(nf);
    for (let f = 0; f < nf; f++)
      if (zn[f] >= 0 && M.kd[f] === 7 && types[zn[f]] === 'wall') {
        wf.push(f);
        isW[f] = 1;
      }
    if (!wf.length) return null;
    const set = new Uint8Array(np);
    for (const f of wf) for (let k = fO[f]; k < fO[f + 1]; k++) set[fN[k]] = 1;
    const at = new Map();
    for (const f of wf)
      for (let k = fO[f]; k < fO[f + 1]; k++) {
        const v = fN[k];
        (at.get(v) || at.set(v, []).get(v)).push(f);
      }
    // points on other boundaries slide along them
    const slide = new Map();
    for (let f = 0; f < nf; f++) {
      if (ne[f] >= 0 || isW[f]) continue;
      const n = [A[3 * f] / ar[f], A[3 * f + 1] / ar[f], A[3 * f + 2] / ar[f]];
      for (let k = fO[f]; k < fO[f + 1]; k++) {
        const v = fN[k],
          L = slide.get(v) || slide.set(v, []).get(v);
        let m = n.slice();
        for (const e of L) {
          const d = m[0] * e[0] + m[1] * e[1] + m[2] * e[2];
          m = m.map((x, i) => x - d * e[i]);
        }
        const l = Math.hypot(...m);
        if (l > 0.25 && L.length < 3) L.push(m.map(x => x / l));
      }
    }
    const tie = (v, X) => {
      const L = slide.get(v);
      if (L)
        for (const e of L) {
          const o = 3 * v,
            d = X[o] * e[0] + X[o + 1] * e[1] + X[o + 2] * e[2];
          X[o] -= d * e[0];
          X[o + 1] -= d * e[1];
          X[o + 2] -= d * e[2];
        }
    };
    const ec = new NumMap(wf.length * 3),
      touch = new Uint8Array(np);
    for (const f of wf)
      for (let k = fO[f]; k < fO[f + 1]; k++) {
        const a = fN[k],
          b = fN[k + 1 < fO[f + 1] ? k + 1 : fO[f]],
          q = a < b ? a * np + b : b * np + a,
          n = ec.get(q);
        ec.set(q, n < 0 ? 1 : n + 1);
        if (n > 1) touch[a] = touch[b] = 1;
      }
    for (const [v, L] of at) {
      if (L.length < 2 || touch[v]) continue;
      const g = L.map((_, i) => i),
        root = i => {
          while (g[i] !== i) i = g[i];
          return i;
        },
        ends = L.map(f => {
          const n = fO[f + 1] - fO[f],
            k = Array.from({ length: n }, (_, i) => fN[fO[f] + i]).indexOf(v);
          return [fN[fO[f] + ((k + 1) % n)], fN[fO[f] + ((k + n - 1) % n)]];
        });
      for (let i = 0; i < L.length; i++)
        for (let j = 0; j < i; j++) if (ends[i].some(e => ends[j].includes(e))) g[Math.max(root(i), root(j))] = Math.min(root(i), root(j));
      if (L.some((_, i) => root(i) !== root(0)) && !slide.has(v)) touch[v] = 1;
    }
    const D = new Float64Array(3 * np),
      all = h1 * (Math.abs(ratio - 1) < 1e-6 ? N : (ratio ** N - 1) / (ratio - 1)), // whole thickness when the first height is given
      want = new Float64Array(np);
    for (const [v, L] of at) {
      if (touch[v]) continue;
      let n = [0, 0, 0],
        s = 0;
      for (const f of L) {
        for (let d = 0; d < 3; d++) n[d] -= A[3 * f + d] / ar[f];
        s += Math.sqrt(ar[f]) / L.length;
      }
      const unit = a => {
        const l = Math.hypot(...a) || 1;
        return a.map(x => x / l);
      };
      n = unit(n);
      const least = () => {
        let m = 2,
          w = L[0];
        for (const f of L) {
          const c = -(n[0] * A[3 * f] + n[1] * A[3 * f + 1] + n[2] * A[3 * f + 2]) / ar[f];
          if (c < m) {
            m = c;
            w = f;
          }
        }
        return [m, w];
      };
      for (let i = 0; i < 6; i++) {
        const [m, f] = least();
        if (m > 0.95) break;
        n = unit(n.map((x, d) => x - (0.35 * A[3 * f + d]) / ar[f]));
      }
      tie(0, [0, 0, 0]);
      const S1 = slide.get(v);
      if (S1) {
        for (const e of S1) {
          const d = n[0] * e[0] + n[1] * e[1] + n[2] * e[2];
          n = n.map((x, i) => x - d * e[i]);
        }
        n = unit(n);
      }
      const [m] = least();
      want[v] = m > 0.18 && !(skip && skip[v]) ? ((h1 ? Math.min(all, 1.2 * s) : thick * s) / Math.max(m, 0.5)) * (share ? share[v] : 1) : 0;
      for (let d = 0; d < 3; d++) D[3 * v + d] = want[v] * n[d];
    }
    if (cad.trace)
      cad.trace('layer points', {
        all: at.size,
        touching: [...at.keys()].filter(v => touch[v]).length,
        moving: [...at.keys()].filter(v => want[v] > 0).length,
      });
    const frac = [0];
    for (let k = 1; k <= N; k++) frac.push(Math.abs(ratio - 1) < 1e-6 ? k / N : (ratio ** k - 1) / (ratio ** N - 1));
    /* A wall face's layer must not fold over. Where only some of its points move, the layer thins out to nothing.
       The first and last cell on each face are measured the way the solver does it: every side has to look away from the middle. */
    const poly3 = new Float64Array(3 * 64),
      side = new Float64Array(6 * 66),
      moves = v => want[v] > 0,
      stands = (f, X, k0, k1) => {
        const a = fO[f],
          n = fO[f + 1] - a,
          B = mv.P0;
        let m = 0,
          thickness = 0;
        const put = (i, v, t) => {
          poly3[3 * i] = B[3 * v] + t * X[3 * v];
          poly3[3 * i + 1] = B[3 * v + 1] + t * X[3 * v + 1];
          poly3[3 * i + 2] = B[3 * v + 2] + t * X[3 * v + 2];
        };
        for (let i = 0; i < n; i++) put(i, fN[a + i], k0);
        measure(poly3, n, side, 6 * m++);
        for (let i = 0; i < n; i++) put(i, fN[a + n - 1 - i], k1);
        measure(poly3, n, side, 6 * m++);
        for (let i = 0; i < n; i++) {
          const v = fN[a + i],
            w = fN[a + ((i + 1) % n)],
            lv = Math.abs(X[3 * v]) + Math.abs(X[3 * v + 1]) + Math.abs(X[3 * v + 2]) > 0,
            lw = Math.abs(X[3 * w]) + Math.abs(X[3 * w + 1]) + Math.abs(X[3 * w + 2]) > 0;
          thickness += Math.hypot(X[3 * v], X[3 * v + 1], X[3 * v + 2]);
          if (!lv && !lw) continue;
          let q = 0;
          put(q++, v, k0);
          if (lv) put(q++, v, k1);
          put(q++, w, k1);
          if (lw) put(q++, w, k0);
          measure(poly3, q, side, 6 * m++);
        }
        thickness *= (k1 - k0) / n;
        let x = 0,
          y = 0,
          z = 0;
        for (let i = 0; i < m; i++) {
          x += side[6 * i + 3];
          y += side[6 * i + 4];
          z += side[6 * i + 5];
        }
        x /= m;
        y /= m;
        z /= m;
        const wide = 0.04 * Math.sqrt(ar[f]);
        for (let i = 0; i < m; i++) {
          const o = 6 * i,
            S = Math.sqrt(side[o] ** 2 + side[o + 1] ** 2 + side[o + 2] ** 2),
            d = (side[o] * (side[o + 3] - x) + side[o + 1] * (side[o + 4] - y) + side[o + 2] * (side[o + 5] - z)) / S;
          if (!(d > (i < 2 ? 0.03 * thickness : Math.min(wide, 2 * thickness)))) return false;
        }
        return true;
      },
      seen = new Float64Array(nf).fill(-1),
      was = new Uint8Array(nf);
    let first1 = true;
    const also = (X, sc, mark) => {
      let n = 0;
      const hopeless = []; // no thickness would do here: leave the layer out at once instead of thinning everything around it
      for (const f of wf) {
        let a = 0,
          sig = 0;
        for (let k = fO[f], i = 1; k < fO[f + 1]; k++, i++)
          if (moves(fN[k]) && sc[fN[k]] > 0) {
            a++;
            sig += i * sc[fN[k]];
          }
        if (!a) continue;
        let bad = false;
        const wn = this0[f];
        if (A[3 * f] * wn[0] + A[3 * f + 1] * wn[1] + A[3 * f + 2] * wn[2] < 0.5 * ar[f]) bad = true;
        else if (sig === seen[f]) bad = !!was[f];
        else {
          for (let k = fO[f]; k < fO[f + 1]; k++) {
            const v = fN[k],
              o = 3 * v,
              l = Math.hypot(X[o], X[o + 1], X[o + 2]);
            if (l > 0 && -(X[o] * wn[0] + X[o + 1] * wn[1] + X[o + 2] * wn[2]) < 0.12 * l) bad = true;
          }
          if (!bad) bad = !stands(f, X, 0, frac[1]) || (N > 1 && !stands(f, X, frac[N - 1], 1));
          if (bad && first1 && (!stands(f, X, 0, 0.3 * frac[1]) || (N > 1 && !stands(f, X, 0.3 * frac[N - 1], 0.3)))) hopeless.push(f);
          seen[f] = sig;
          was[f] = bad ? 1 : 0;
        }
        if (bad) {
          n++;
          for (let k = fO[f]; k < fO[f + 1]; k++) mark[fN[k]] = 1;
        }
      }
      first1 = false;
      for (const f of hopeless) for (let k = fO[f]; k < fO[f + 1]; k++) sc[fN[k]] = 0;
      return n;
    };
    const this0 = {};
    for (const f of wf) this0[f] = [A[3 * f] / ar[f], A[3 * f + 1] / ar[f], A[3 * f + 2] / ar[f]];
    const sc = mv.push(set, D, { rings: 4, tie, also, least: share ? 0.4 : 0.22, tol: 0.25, cos: 0.24 }),
      P0 = mv.P0,
      live = v => want[v] > 0 && sc[v] > 0;
    /* new points and cells between the old wall and the moved one */
    const base = new Int32Array(np).fill(-1),
      Pn = new Grow(Float64Array, P.length + 64);
    for (const x of P) Pn.push(x);
    let first = 0,
      cnt = 0;
    for (const v of at.keys())
      if (live(v)) {
        base[v] = Pn.n / 3;
        for (let k = 0; k < N; k++) for (let d = 0; d < 3; d++) Pn.push(P0[3 * v + d] + frac[k] * (P[3 * v + d] - P0[3 * v + d]));
        first += frac[1] * Math.hypot(P[3 * v] - P0[3 * v], P[3 * v + 1] - P0[3 * v + 1], P[3 * v + 2] - P0[3 * v + 2]);
        cnt++;
      }
    if (!cnt) return null;
    const pt = (v, k) => (k === N || base[v] < 0 ? v : base[v] + k),
      FN = new Grow(Int32Array, fN.length * 2),
      FO = new Grow(Int32Array, nf * 2),
      O = new Grow(Int32Array, nf * 2),
      E = new Grow(Int32Array, nf * 2),
      Z = new Grow(Int32Array, nf * 2);
    FO.push(0);
    const poly = (vs, a, b, z) => {
      const u = vs.filter((v, i) => v !== vs[(i + 1) % vs.length]);
      if (u.length < 3) return;
      for (const v of u) FN.push(v);
      FO.push(FN.n);
      O.push(a);
      E.push(b);
      Z.push(z);
    };
    const stackOf = new Int32Array(nf).fill(-1),
      faceOf = [];
    let ns = 0,
      area = 0,
      covered = 0;
    for (const f of wf) {
      area += ar[f];
      let a = 0;
      for (let k = fO[f]; k < fO[f + 1]; k++) if (base[fN[k]] >= 0) a++;
      if (a) {
        faceOf.push(f);
        stackOf[f] = ns++;
        covered += (ar[f] * a) / (fO[f + 1] - fO[f]);
      }
    }
    const cell = (f, k) => M.nc + stackOf[f] * N + k,
      key = (a, b) => (a < b ? a * np + b : b * np + a),
      rim = new Map();
    for (let f = 0; f < nf; f++)
      if (ne[f] < 0 && !isW[f])
        for (let k = fO[f]; k < fO[f + 1]; k++) {
          const a = fN[k],
            b = fN[k + 1 < fO[f + 1] ? k + 1 : fO[f]];
          if (base[a] >= 0 || base[b] >= 0) rim.set(key(a, b), zn[f]);
        }
    const open = new Map();
    for (let f = 0; f < nf; f++) {
      const vs = Array.from(fN.subarray(fO[f], fO[f + 1]));
      if (stackOf[f] < 0) {
        poly(vs, ow[f], ne[f], zn[f]);
        continue;
      }
      poly(vs, ow[f], cell(f, N - 1), -1);
      poly(
        vs.map(v => pt(v, 0)),
        cell(f, 0),
        -1,
        zn[f],
      );
      const rv = vs.slice().reverse();
      for (let k = 1; k < N; k++)
        poly(
          rv.map(v => pt(v, k)),
          cell(f, k - 1),
          cell(f, k),
          -1,
        );
      vs.forEach((a, i) => {
        const b = vs[(i + 1) % vs.length];
        if (base[a] < 0 && base[b] < 0) return;
        const q = key(a, b),
          g = open.get(q);
        if (g === undefined) {
          open.set(q, [f, a, b]);
          return;
        }
        open.delete(q);
        for (let k = 0; k < N; k++) poly([pt(a, k), pt(a, k + 1), pt(b, k + 1), pt(b, k)], cell(f, k), cell(g[0], k), -1);
      });
    }
    for (const [q, [f, a, b]] of open) {
      const z = rim.has(q) ? rim.get(q) : zn[f];
      for (let k = 0; k < N; k++) poly([pt(a, k), pt(a, k + 1), pt(b, k + 1), pt(b, k)], cell(f, k), -1, z);
    }
    return {
      P: Pn.out(),
      fN: FN.out(),
      fO: FO.out(),
      ow: O.out(),
      ne: E.out(),
      zn: Z.out(),
      nc: M.nc + ns * N,
      first: first / cnt,
      share: (100 * covered) / area,
      kept: share ? sc.map((v, i) => v * share[i]) : sc, // how much of the wanted thickness each point got: the next pass starts there
      // wall points behind a damaged cell of the finished mesh, so their layer can be dropped
      points(c) {
        const out = [],
          take = f => {
            for (let k = fO[f]; k < fO[f + 1]; k++) out.push(fN[k]);
          };
        if (c >= M.nc) take(faceOf[((c - M.nc) / N) | 0]);
        else
          for (let k = mv.c0[c]; k < mv.c0[c + 1]; k++) {
            const f = mv.cl[k];
            for (let i = fO[f]; i < fO[f + 1]; i++) if (set[fN[i]]) out.push(fN[i]);
          }
        return out;
      },
    };
  }
  /* ---------- STEP, IGES and BREP ----------
   Read by occt-import-js (LGPL 2.1, see step/README.txt) in its own short-lived worker, started from the page only when such a file is opened.
   The library normally builds two kinds of small functions from text; many pages forbid that, so those two spots are pointed at the plain versions here. */
  const stepHelpers = `
function mrInvoker(name, types, isMethod, returns, stack, call, target, runDestructors, fail) {
  const n = types.length - 2, first = isMethod ? 1 : 2;
  return function (...args) {
    if (args.length !== n) fail('function ' + name + ' called with ' + args.length + ' arguments, expected ' + n);
    const undo = stack ? [] : null, wired = [target], sent = [];
    if (isMethod) { const me = types[1].toWireType(undo, this); wired.push(me); sent[1] = me; }
    for (let i = 0; i < n; i++) { const w = types[i + 2].toWireType(undo, args[i]); wired.push(w); sent[i + 2] = w; }
    const out = call(...wired);
    if (stack) runDestructors(undo); else for (let i = first; i < types.length; i++) if (types[i].destructorFunction !== null) types[i].destructorFunction(sent[i]);
    return returns ? types[0].fromWireType(out) : undefined;
  };
}
function mrMethod(types, ret, kind, give) {
  return function (obj, func, undo, at) {
    const args = []; let p = at; for (const t of types) { args.push(t.readValueFromPointer(p)); p += t.argPackAdvance; }
    const out = kind === 1 ? new func(...args) : kind === 0 ? func.call(obj, ...args) : func.call(...args);
    return ret.isVoid ? undefined : give(ret, undo, out);
  };
}
`;
  cad.stepFiles = ['step/occt-import-js.js', 'step/occt-import-js.wasm'];
  // source text of the reading worker, from the library's own text
  cad.stepWorker = function (lib) {
    const swap = (s, a, b) => {
      if (!s.includes(a)) throw Error('This version of the STEP reader is not supported.');
      return s.replace(a, () => b);
    };
    lib = swap(
      lib,
      'var invokerFn=newFunc(Function,args)(...closureArgs);',
      'var invokerFn=mrInvoker(humanName,argTypes,isClassMethodFunc,returns,needsDestructorStack,cppInvokerFunc,cppTargetFunc,runDestructors,throwBindingError);',
    );
    lib = swap(lib, 'var invokerFunction=newFunc(Function,params)(...args);', 'var invokerFunction=mrMethod(types,retType,kind,emval_returnValue);');
    return (
      stepHelpers +
      lib +
      `
;self.onmessage = async e => {
  try {
    const { wasm, name, data, fine } = e.data, lib = await occtimportjs({ wasmBinary: wasm, print() {}, printErr() {} });
    const read = /\\.i?ge?s$/i.test(name) ? lib.ReadIgesFile : /\\.bre?p$/i.test(name) ? lib.ReadBrepFile : lib.ReadStepFile;
    const r = read(new Uint8Array(data), { linearUnit: 'meter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: fine || 0.0004, angularDeflection: 0.15 });
    if (!r || !r.success) throw Error('That file could not be read. Export it again as STEP AP214 or AP242.');
    const meshes = r.meshes.map(m => ({ name: m.name, pos: Float64Array.from(m.attributes.position.array), index: Uint32Array.from(m.index.array), faces: (m.brep_faces || []).map(f => [f.first, f.last]) }));
    self.postMessage({ ok: true, meshes }, meshes.flatMap(m => [m.pos.buffer, m.index.buffer]));
  } catch (x) { self.postMessage({ ok: false, error: x && x.message ? x.message : String(x) }); }
};`
    );
  };
  // the reader's answer as a raw part: one solid per body, the CAD faces kept
  cad.fromStep = function (meshes, name) {
    const pts = [],
      tri = [],
      solid = [],
      cf = [],
      solids = [];
    let f0 = 0;
    for (const m of meshes) {
      if (!m.index.length) continue;
      const b = pts.length / 3,
        s = solids.length;
      for (const v of m.pos) pts.push(v);
      const of = new Int32Array(m.index.length / 3).fill(-1);
      m.faces.forEach(([a, z], i) => {
        for (let t = a; t <= z; t++) of[t] = i;
      });
      for (let t = 0; t < of.length; t++) {
        tri.push(m.index[3 * t] + b, m.index[3 * t + 1] + b, m.index[3 * t + 2] + b);
        solid.push(s);
        cf.push(f0 + Math.max(0, of[t]));
      }
      f0 += m.faces.length || 1;
      solids.push(slug(m.name) || 'body-' + (s + 1));
    }
    if (!tri.length) throw Error('That file has no solid bodies in it. Export the solids, not only sketches or curves.');
    return rawPart(name, pts, tri, solid, uniq(solids), { unit: /\.bre?p$/i.test(name) ? 'mm' : 'm', cadFace: Int32Array.from(cf) }); // BREP files carry no unit
  };
  // page side: read a STEP, IGES or BREP file. load(path) returns the bytes of one of our own files (fetch by default).
  cad.readStep = async function (name, data, { load, fine, tell } = {}) {
    load =
      load ||
      (async f => {
        const r = await fetch(f);
        if (!r.ok) throw Error('The STEP reader could not be loaded.');
        return r.arrayBuffer();
      });
    if (tell) tell('Loading the STEP reader');
    const [lib, wasm] = await Promise.all(cad.stepFiles.map(f => load(f))),
      src = cad.stepWorker(typeof lib === 'string' ? lib : new TextDecoder().decode(lib)),
      url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' })),
      w = new Worker(url);
    if (tell) tell('Reading ' + name);
    try {
      const r = await new Promise((done, fail) => {
        w.onmessage = e => done(e.data);
        w.onerror = e => fail(Error(e.message || 'The STEP reader stopped.'));
        const bytes = data instanceof Uint8Array ? data.slice().buffer : data.slice(0);
        w.postMessage({ wasm, name, data: bytes, fine }, [bytes]);
      });
      if (!r.ok) throw Error(r.error);
      return cad.fromStep(r.meshes, name);
    } finally {
      w.terminate();
      URL.revokeObjectURL(url);
    }
  };
  /* ---------- parts made in code: samples and tests ---------- */
  const PI = Math.PI,
    sheet = (nu, nv, f) => {
      const T = [];
      for (let i = 0; i < nu; i++)
        for (let j = 0; j < nv; j++) {
          const a = f(i / nu, j / nv),
            b = f((i + 1) / nu, j / nv),
            c = f((i + 1) / nu, (j + 1) / nv),
            d = f(i / nu, (j + 1) / nv);
          // corners that fall together (poles, middle of a disc) make no triangle
          const off = (p, q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) > 1e-12;
          if (off(a, b) && off(b, c)) T.push(...a, ...c, ...b);
          if (off(c, d) && off(d, a)) T.push(...a, ...d, ...c);
        }
      return T;
    };
  cad.shape = {
    ball: (r, c = [0, 0, 0], n = 64) =>
      sheet(n, n / 2, (u, v) => {
        const a = -2 * PI * u,
          b = PI * v;
        return [c[0] + r * Math.sin(b) * Math.cos(a), c[1] + r * Math.cos(b), c[2] + r * Math.sin(b) * Math.sin(a)];
      }),
    // straight round bar from p to q
    rod(p, q, r, n = 64) {
      const L = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]),
        d = q.map((v, k) => (v - p[k]) / L),
        t = Math.abs(d[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0],
        x = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      let e = x(d, t);
      const l = Math.hypot(...e);
      e = e.map(v => v / l);
      const g = x(d, e),
        at = (s, a, R) => p.map((v, k) => v + d[k] * s * L + R * (e[k] * Math.cos(a) + g[k] * Math.sin(a)));
      return [
        ...sheet(n, 1, (u, v) => at(v, -2 * PI * u, r)),
        ...sheet(n, 1, (u, v) => at(0, -2 * PI * u, r * v)),
        ...sheet(n, 1, (u, v) => at(1, 2 * PI * u, r * v)),
      ];
    },
    // closed outline [[x, radius], ...] turned about the x axis
    turned: (prof, n = 72) =>
      prof.flatMap((p, k) => {
        const q = prof[(k + 1) % prof.length];
        if (!p[1] && !q[1]) return [];
        const at = (s, i) => {
          const a = (2 * PI * i) / n;
          return [s[0], s[1] * Math.cos(a), s[1] * Math.sin(a)];
        };
        return Array.from({ length: n }, (_, i) => [
          ...(q[1] ? [...at(p, i), ...at(q, i), ...at(q, i + 1)] : []),
          ...(p[1] ? [...at(p, i), ...at(q, i + 1), ...at(p, i + 1)] : []),
        ]).flat();
      }),
    box: (a, b) => {
      const T = [],
        q = (...c) => {
          const v = c.map(i => [i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]]);
          T.push(...v[0], ...v[1], ...v[2], ...v[0], ...v[2], ...v[3]);
        };
      q(0, 4, 6, 2);
      q(1, 3, 7, 5);
      q(0, 1, 5, 4);
      q(2, 6, 7, 3);
      q(0, 2, 3, 1);
      q(4, 5, 7, 6);
      return T;
    },
  };
  cad.solid = (name, bodies, unit = 'm') => {
    const pts = [],
      solid = [],
      names = Object.keys(bodies);
    names.forEach((n, i) => {
      const T = bodies[n];
      for (const v of T) pts.push(v);
      for (let k = 0; k < T.length / 9; k++) solid.push(i);
    });
    return rawPart(
      name,
      pts,
      lin(pts.length / 3, i => i),
      solid,
      names,
      { unit },
    );
  };
  cad.samples = [
    { id: 'manifold', name: 'Manifold with three outlets', flow: 'inside' },
    { id: 'post', name: 'Round-topped post on the ground', flow: 'external' },
    { id: 'sleeve', name: 'Sleeve with a narrowing bore', flow: 'hollow' },
  ];
  cad.make = function (id) {
    const { rod, ball, turned } = cad.shape;
    let p;
    const name = (f, n, type) => {
      const q = p.faces.find(x => x.name === f);
      if (q) {
        q.name = n;
        if (type) q.type = type;
      }
    };
    if (id === 'manifold') {
      p = cad.split(
        cad.prepare(
          cad.solid('manifold', {
            main: rod([0, 0, 0], [0.36, 0, 0], 0.025, 72),
            'leg-1': rod([0.09, 0, 0], [0.09, -0.12, 0], 0.014, 56),
            'leg-2': rod([0.18, 0, 0], [0.18, -0.12, 0], 0.014, 56),
            'leg-3': rod([0.27, 0, 0], [0.27, -0.12, 0], 0.014, 56),
          }),
        ),
      );
      name('main-x-min', 'inlet');
      name('main-x-max', 'end-cap');
      for (const k of [1, 2, 3]) {
        name(`leg-${k}-y-min`, 'outlet-' + k);
        name(`leg-${k}-skin`, 'leg-' + k);
      }
      name('main-skin', 'main-pipe');
    } else if (id === 'post')
      p = cad.split(cad.prepare(cad.solid('post', { post: rod([0, 0, 0], [0, 0.8, 0], 0.09, 72), cap: ball(0.15, [0, 0.84, 0], 72) })), {
        by: 'part',
      });
    else if (id === 'sleeve') {
      const bore = lin(25, i => {
        const x = i / 24;
        return [
          0.3 * x,
          0.028 + (x < 0.45 ? 0.022 * (0.5 + 0.5 * Math.cos((PI * x) / 0.45)) : 0.016 * (0.5 - 0.5 * Math.cos((PI * (x - 0.45)) / 0.55))),
        ];
      });
      p = cad.split(cad.prepare(cad.solid('sleeve', { sleeve: turned([...bore, [0.3, 0.06], [0, 0.06]]) })));
      const inner = p.faces.filter(f => !f.flat).sort((a, b) => a.area - b.area)[0];
      if (inner) inner.name = 'bore';
    } else throw Error('There is no sample part called "' + id + '".');
    return p;
  };

  /* ---------- template, worker commands and what the app shows ---------- */
  const b64 = a => {
      const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      let s = '';
      for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768));
      return btoa(s);
    },
    unb64 = (s, T) => {
      const b = atob(s),
        u = new Uint8Array(b.length);
      for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
      return new T(u.buffer);
    },
    small = a => (a.every(v => v >= 0 && v < 65536) ? { w: 2, d: b64(Uint16Array.from(a)) } : { w: 4, d: b64(Int32Array.from(a)) }),
    big = o => Int32Array.from(unb64(o.d, o.w === 2 ? Uint16Array : Int32Array));
  // a part as plain data for a case file: the cleaned triangles in file units, how they are placed and split, and the names given to the faces
  cad.pack = p => ({
    v: 1,
    name: p.file,
    unit: p.raw.unit || null,
    place: p.place,
    how: p.how,
    found: p.raw.found,
    solids: p.solids,
    pts: b64(Float32Array.from(p.raw.pts)),
    tri: small(p.raw.tri),
    solid: p.solids.length > 1 ? small(p.raw.solid) : null,
    cadFace: p.raw.cadFace ? small(p.raw.cadFace) : null,
    faces: p.faces.map(f => [f.name, f.type || '', f.own ? 1 : 0]),
  });
  cad.unpack = function (o) {
    const tri = big(o.tri),
      raw = {
        name: o.name,
        unit: o.unit || undefined,
        pts: unb64(o.pts, Float32Array),
        tri,
        solid: o.solid ? big(o.solid) : new Int32Array(tri.length / 3),
        solids: o.solids,
        cadFace: o.cadFace ? big(o.cadFace) : null,
        clean: true,
        found: o.found,
      },
      p = cad.split(cad.prepare(raw, o.place), o.how);
    if (o.faces.length === p.faces.length)
      o.faces.forEach(([name, type, own], i) => Object.assign(p.faces[i], { name, type: type || undefined, own: !!own }));
    return p;
  };
  // the same part placed or split another way; names people gave stay with their faces
  cad.change = function (p, o) {
    const how = { by: o.by || p.how.by, angle: +o.angle || p.how.angle },
      q = cad.split(
        cad.prepare(p.raw, {
          ...p.place,
          ...(o.unit ? { unit: o.unit } : {}),
          ...(o.scale !== undefined ? { scale: o.scale } : {}),
          ...(o.rot ? { rot: o.rot } : {}),
        }),
        how,
      );
    if (how.by === p.how.by && how.angle === p.how.angle && q.faces.length === p.faces.length)
      p.faces.forEach((f, i) => {
        if (f.own) Object.assign(q.faces[i], { name: f.name, own: true });
        if (f.type) q.faces[i].type = f.type;
      });
    return q;
  };
  const store = (cad.store = new Map());
  let serial = 0;
  cad.last = [];
  const get = ids => {
    const L = (ids && ids.length ? ids : cad.last).map(i => store.get(i));
    if (!L.length || L.some(p => !p)) throw Error('No part is open. Open one under "CAD part" first.');
    return L;
  };
  const optionsOf = p => {
    const num = v => +v || 0,
      o = { flow: p.flow, dir: p.dir, upAxis: p.upAxis, floor: p.floor === 'yes' || p.floor === true, max: 1000 * (num(p.max) || 300) };
    for (const k of ['cells', 'size', 'levels', 'nb', 'up', 'down', 'side', 'gap', 'wake', 'layers', 'ratio', 'thick', 'first'])
      if (p[k] !== undefined) o[k] = num(p[k]);
    if (p.flow === 'hollow') {
      const v = (Array.isArray(p.point) ? p.point : String(p.point || '').split(/[\s,;]+/)).filter(x => x !== '').map(Number);
      if (v.length && (v.length !== 3 || v.some(x => !isFinite(x))))
        throw Error('Give the point inside the hollow space as three numbers, x, y and z, or leave it empty.');
      if (v.length) o.point = v;
    }
    return o;
  };
  cad.optionsOf = optionsOf;
  const out = p => p.flow === 'external',
    wall = p => +p.layers > 0;
  cad.template = {
    id: 'cad',
    name: 'Part from a file (3D)',
    group: 'From a file',
    three: 1,
    cad: 1,
    text: 'Flow around or inside a part from a STEP, IGES, STL, OBJ or 3MF file. Open the part and name its faces under "CAD part"; the numbers here set the cells.',
    params: [
      {
        k: 'flow',
        label: 'Flow region',
        val: 'external',
        opts: [
          ['external', 'Around the part'],
          ['inside', 'The part itself'],
          ['hollow', 'Inside a hollow part'],
        ],
        help: 'Choose "The part itself" when the file is the fluid volume, and "Inside a hollow part" when it is the solid around the fluid.',
      },
      {
        k: 'point',
        label: 'Point in the fluid',
        val: '',
        text: 1,
        unit: 'm',
        show: p => p.flow === 'hollow',
        help: 'x, y, z. Leave empty to use the largest enclosed space.',
      },
      {
        k: 'cells',
        label: 'Cells across the part',
        val: 28,
        help: 'Along its longest side, at the surface. Twice as many gives about four to eight times the cells.',
      },
      {
        k: 'levels',
        label: 'Refinement levels',
        val: 4,
        help: 'How many times the largest cell is halved to reach the surface size. Flow inside a part uses two at most.',
      },
      { k: 'nb', label: 'Cells between levels', val: 3 },
      { k: 'layers', label: 'Wall layers', val: 3, help: 'Thin cells along the walls, also called inflation or prism layers.' },
      { k: 'thick', label: 'Total layer thickness', val: 0.5, unit: 'cells', show: p => wall(p) && !(+p.first > 0) },
      { k: 'ratio', label: 'Layer growth rate', val: 1.25, show: wall },
      { k: 'first', label: 'First layer height', val: 0, unit: 'm', show: wall, help: 'Leave at 0 to use the total thickness instead.' },
      { k: 'up', label: 'Domain upstream', val: 3, unit: 'lengths', show: out },
      { k: 'down', label: 'Domain downstream', val: 6, unit: 'lengths', show: out },
      { k: 'side', label: 'Domain to each side', val: 3, unit: 'lengths', show: out },
      { k: 'dir', label: 'Flow direction', val: '+x', opts: ['+x', '-x', '+y', '-y', '+z', '-z'], show: p => p.flow !== 'inside' },
      { k: 'upAxis', label: 'Up direction', val: 'y', opts: ['y', 'z', 'x'], show: out },
      { k: 'floor', label: 'Ground plane under the part', val: 'no', opts: ['no', 'yes'], show: out },
      { k: 'gap', label: 'Gap above the ground', val: 0, unit: 'lengths', show: p => out(p) && p.floor === 'yes' },
      {
        k: 'wake',
        label: 'Wake refinement',
        val: '0',
        opts: [
          ['0', 'None'],
          ['8', 'Cells 8 times the surface size'],
          ['4', 'Cells 4 times the surface size'],
          ['2', 'Cells twice the surface size'],
        ],
        show: out,
      },
      { k: 'max', label: 'Cell limit', val: 300, unit: 'thousand' },
    ],
    // extra: {make: sample id} | {parts: [packed or prepared parts]} | {ids: [parts opened earlier]}
    build(p, extra) {
      const parts =
        extra && extra.make
          ? [cad.make(extra.make)]
          : extra && extra.parts
            ? extra.parts.map(q => (q.v ? cad.unpack(q) : q))
            : get(extra && extra.ids);
      return cad.mesh(parts, optionsOf(p));
    },
  };
  if (MR.templates && !MR.templates.some(t => t.id === 'cad')) MR.templates.push(cad.template);
  /* Marks the faces that lie wholly inside another body: they end up inside the joined skin and make no boundary. */
  cad.markHidden = function (parts) {
    const bodies = parts.reduce((n, p) => n + p.solids.length, 0),
      count = parts.reduce((n, p) => n + p.tri.length / 3, 0);
    for (const p of parts) for (const f of p.faces) f.hidden = false;
    if (bodies < 2 || count > 200000) return;
    const T = new Float64Array(9 * count);
    let k = 0;
    for (const p of parts) for (const v of p.tri) for (let d = 0; d < 3; d++) T[k++] = p.pts[3 * v + d];
    const all = new BVH(T),
      L = boundsOf(T).L,
      A = [0, 0, 0];
    for (const p of parts) {
      const tested = p.faces.map(() => 0),
        open = p.faces.map(() => 0),
        step = p.faces.map(f => Math.max(1, Math.floor(f.count / 12))),
        nth = p.faces.map(() => 0);
      for (let t = 0; t < p.face.length; t++) {
        const f = p.face[t];
        if (nth[f]++ % step[f]) continue;
        const a = triArea(p.pts, p.tri, t, A) || 1,
          c = [0, 1, 2].map(
            d => (p.pts[3 * p.tri[3 * t] + d] + p.pts[3 * p.tri[3 * t + 1] + d] + p.pts[3 * p.tri[3 * t + 2] + d]) / 3 + (1e-5 * L * A[d]) / a,
          );
        tested[f]++;
        if (all.winding(...c) < 0.5) open[f]++;
      }
      p.faces.forEach((f, i) => (f.hidden = tested[i] > 0 && !open[i]));
    }
  };
  const card = id => {
    const p = store.get(id);
    return {
      id,
      name: p.name,
      file: p.file,
      place: p.place,
      how: p.how,
      report: p.report,
      bounds: p.bounds,
      solids: p.solids,
      hasCad: !!p.cadFace,
      unitKnown: !!p.raw.unit && !/\.bre?p$/i.test(p.file || ''), // STEP, IGES and 3MF say what they are drawn in
      make: p.make || null,
      flow: p.flow || null,
      faces: p.faces.map(f => ({
        name: f.name,
        type: f.type || typeOf(f.name),
        own: !!f.own,
        area: f.area,
        flat: f.flat,
        count: f.count,
        hidden: !!f.hidden,
      })),
    };
  };
  const keepPart = (p, fresh) => {
    if (fresh) {
      store.clear();
      cad.last = [];
    }
    const id = 'part-' + ++serial;
    store.set(id, p);
    cad.last = [...cad.last, id];
    return card(id);
  };
  const cleanName = n =>
    String(n)
      .trim()
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
  MR.commands = Object.assign(MR.commands || {}, {
    // bytes of an STL, OBJ or 3MF file, or a raw part that the page read from STEP -> what was found
    'cad.open': async (_, { name, data, raw, unit, by, angle, fresh }) =>
      keepPart(cad.split(cad.prepare(raw || (await cad.read(name, data)), { unit }), { by, angle }), fresh),
    'cad.make': (_, { make, fresh }) => {
      const p = cad.make(make),
        q = cad.samples.find(x => x.id === make);
      p.faces.forEach(f => (f.own = true));
      return keepPart(Object.assign(p, { make, flow: q && q.flow }), fresh);
    },
    // parts out of a case file, back into the list
    'cad.load': (_, { parts, make }) => {
      store.clear();
      cad.last = [];
      return make ? [MR.commands['cad.make'](_, { make })] : parts.map(o => keepPart(cad.unpack(o)));
    },
    'cad.list': () => {
      cad.markHidden(cad.last.map(i => store.get(i)));
      return cad.last.map(card);
    },
    'cad.show': (_, { ids }) => {
      const g = cad.preview(get(ids));
      return [g, [g.pos.buffer, ...g.zones.flatMap(z => [z.tri.buffer, z.triFace.buffer, z.edge.buffer])]];
    },
    // {part, unit, scale, rot, by, angle}: whatever is given changes, the rest stays (a request already uses the name id for itself)
    'cad.set': (_, { part: id, ...o }) => {
      const p = get([id])[0],
        q = cad.change(p, o);
      store.set(id, Object.assign(q, { flow: p.flow }));
      return card(id);
    },
    // names: [{id, face, name, type}]; faces that share a name become one boundary
    'cad.name': (_, { names }) => {
      for (const n of names) {
        const p = get([n.id])[0],
          f = p.faces[n.face];
        if (!f) throw Error('That face is no longer there. Open the part again.');
        if (n.name !== undefined && cleanName(n.name)) Object.assign(f, { name: cleanName(n.name), own: true });
        if (n.type) f.type = n.type;
        // one boundary has one type
        for (const i of cad.last)
          for (const e of store.get(i).faces) if (e !== f && e.name === f.name && (f.type || e.type)) n.type ? (e.type = f.type) : (f.type = e.type);
        p.make = null;
      }
      return cad.last.map(card);
    },
    'cad.close': (_, { part: id }) => {
      store.delete(id);
      cad.last = cad.last.filter(i => i !== id);
      return cad.last.map(card);
    },
    // which face lies under a clicked point
    'cad.at': (_, { ids, point }) => {
      const L = ids && ids.length ? ids : cad.last,
        o = [0, 0, 0],
        T = new Float64Array(9);
      let best = 1e300,
        hit = null;
      get(L).forEach((p, k) => {
        for (let t = 0; t < p.face.length; t++) {
          for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) T[3 * c + d] = p.pts[3 * p.tri[3 * t + c] + d];
          const e = MR.nearestOnTri(point, T, 0, o);
          if (e < best) {
            best = e;
            hit = { id: L[k], face: p.face[t], name: p.faces[p.face[t]].name };
          }
        }
      });
      return hit;
    },
    'cad.estimate': (_, { ids, make, params }) => {
      try {
        return cad.mesh(make ? [cad.make(make)] : get(ids), { ...optionsOf(params), count: true });
      } catch (e) {
        return { error: e.message };
      }
    },
    // the open parts as plain data, for the recipe of a case
    'cad.pack': (_, { ids }) => ({ parts: get(ids).map(cad.pack) }),
    'cad.notes': c => (c.mesh && c.mesh.notes ? { notes: c.mesh.notes, fit: c.mesh.fit || null, size: c.mesh.surface || null } : null),
  });
  // files opened straight into a mesh, with the settings of the template; STEP and IGES need the reader that the CAD part panel starts
  const direct = async (data, params, name) =>
    cad.mesh(
      cad.split(cad.prepare(await cad.read(name, data))),
      optionsOf({ ...Object.fromEntries(cad.template.params.map(q => [q.k, q.val])), ...params }),
    );
  MR.importers = MR.importers || {};
  for (const k of ['obj', '3mf']) if (!MR.importers[k]) MR.importers[k] = direct;
  for (const k of ['step', 'stp', 'iges', 'igs', 'brep'])
    if (!MR.importers[k])
      MR.importers[k] = () => {
        throw Error('STEP and IGES files are opened under "CAD part" in the outline.');
      };
  const T = (term, alias, at) => ({ term, go: 'ext:cad', alias: alias.split('|'), at });
  (MR.schemaExt = MR.schemaExt || []).push({
    templates: [cad.template],
    limits: {
      remove: ['cad'],
      add: [
        {
          id: 'cad',
          text: 'Repairing badly broken CAD. Small gaps are fine, but a part with missing faces has to be closed in CAD first. Native files (SolidWorks, Fusion, Inventor) need exporting as STEP.',
        },
      ],
    },
    search: [
      T(
        'Open a CAD part',
        'STEP|STP|IGES|IGS|STL|OBJ|3MF|BREP|CAD|CAD import|import geometry|geometry import|SolidWorks|Fusion|Inventor|SolidCraft',
        '#part',
      ),
      T('Part units, scale and direction', 'millimetres|inches|length units|scale the part|rotate the part|orientation|reorient', '#place'),
      T(
        'Name the faces of a part',
        'named selections|named selection|surface zones|label faces|boundary names|face groups|make a face an inlet',
        '#faces',
      ),
      T('Split faces by angle', 'feature angle|separate faces|separate by angle|zone by angle', '#faces'),
      T(
        'Fluid volume of a part',
        'volume extract|fluid volume|fluid domain|internal flow|flow passage|fill|cap openings|wetted region|flow inside a part',
        '#region',
      ),
      T(
        'Domain around a part',
        'enclosure|wind tunnel|far field box|bounding box|external flow|virtual tunnel|ground plane|flow around a part',
        '#region',
      ),
      T(
        'Wall layers on a part',
        'inflation|inflation layers|prism layer|prism layers|boundary layer mesh|first layer height|first cell height|growth rate|last ratio',
        '#cells',
      ),
      T(
        'Surface cell size on a part',
        'surface mesh|surface mesh size|snapping|snap|body fitted|cut cell|cutcell|hexcore|octree|castellated|refinement levels|local sizing|minimum size',
        '#cells',
      ),
      T('Wake refinement', 'body of influence|refinement region|refinement box|wake box', '#cells'),
      T(
        'Check a part for gaps',
        'watertight|leak|free edges|free faces|multi connected edges|geometry repair|clean up geometry|wrap|shrink wrap|holes',
        '#part',
      ),
      T('Cell count estimate', 'how many cells|mesh size|mesh count', '#cells'),
    ],
    examples: [
      {
        id: 'manifold',
        title: 'Manifold feeding three outlets',
        text: 'Water enters one end of a pipe and leaves through three legs. The report shows how unevenly the flow is shared. The part is built in code, so no file is needed.',
        template: 'cad',
        params: { flow: 'inside', cells: 48, layers: 3, levels: 1 },
        extra: { make: 'manifold' },
        setup(s) {
          Object.assign(s.material, { name: 'Water', rho: 998, mu: 0.001, cp: 4182, kt: 0.6 });
          s.models.visc = 'sst';
          if (s.bc.inlet) Object.assign(s.bc.inlet, { U: 1, TI: 5, mr: 10 });
          Object.assign(s.ref, { rho: 998, U: 1, A: 0.00196, L: 0.05 });
          s.run.iter = 300;
        },
        view: { field: 'velocity-magnitude', map: 'current' },
      },
    ],
  });
  Object.assign(cad, { Grow, NumMap, Union, slug, boundsOf, edgeTable, triArea, uniq, now, plural });
})(typeof globalThis !== 'undefined' ? globalThis : self);
