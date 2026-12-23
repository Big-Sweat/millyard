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
    // the same for the last time: the store itself is let go
    end() {
      const a = this.n === this.a.length ? this.a : this.a.slice(0, this.n);
      this.a = null;
      return a;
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
        key = raw.solid[t] + ':' + s[0] + ':' + s[1] + ':' + s[2]; // two bodies may share a face: each keeps its own
      // two leaves of a wrapped skin may hang on the same points; dropping one would open it
      if (!raw.wrapped && seen.has(key)) {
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
    const many = new Map(); // all uses of the edges that more than two triangles share
    for (let u = 0; u < 3 * nt; u++) if (E.c[E.of[u]] > 2) (many.get(E.of[u]) || many.set(E.of[u], []).get(E.of[u])).push(u);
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
          let u = E.u[e],
            v = E.v[e];
          if (E.c[e] > 2) {
            // where bodies touch, go on to the triangle of the same body
            const same = many.get(e).filter(w => solid[(w / 3) | 0] === solid[t]);
            if (same.length !== 2) continue;
            [u, v] = same;
          } else if (E.c[e] !== 2) continue;
          const w = ((u / 3) | 0) === t ? v : u,
            n = (w / 3) | 0;
          if (comp[n] >= 0 || n === t) continue;
          comp[n] = id;
          flip[n] = raw.wrapped ? 0 : dir(u) !== dir(v) ? flip[t] : 1 - flip[t]; // a wrapped skin is drawn facing outward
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
    // an open patch (much of its area looks one way) keeps the direction the file gives it; only near-closed shells can be judged by their volume
    for (let e = 0; e < E.n; e++) if (E.c[e] === 1) shells[comp[(E.u[e] / 3) | 0]].open = true;
    for (const S of shells) {
      if (!S.open) continue;
      const v = [0, 0, 0];
      let all = 0;
      for (const t of S.list) {
        all += triArea(P, I, t, A);
        for (let d = 0; d < 3; d++) v[d] += A[d];
      }
      S.sheet = Math.hypot(...v) > 0.45 * all;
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
        if (!S.sheet && !raw.wrapped && S.vol < 0 !== S.cavity && Math.abs(S.vol) > 0) {
          S.list.forEach(turn);
          S.vol = -S.vol;
          flipped += S.nf ? 0 : S.list.length;
        }
      }
    // open edges, grouped into holes. The width of a hole is four times its area over its rim: a long crack is narrow, however long it is.
    let open = 0,
      multi = 0;
    const link = new Map(),
      edgeAt = new Map();
    for (let e = 0; e < E.n; e++) {
      if (E.c[e] === 1) {
        const t = 3 * ((E.u[e] / 3) | 0),
          k = [0, 1, 2].find(q => I[t + q] === E.a[e]),
          on = I[t + ((k + 1) % 3)] === E.b[e] ? [E.a[e], E.b[e]] : [E.b[e], E.a[e]];
        open++;
        for (const v of on) {
          (link.get(v) || link.set(v, []).get(v)).push(on);
          edgeAt.set(v, e);
        }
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
      const t = (E.u[edgeAt.get(s)] / 3) | 0;
      holes.push({ size: (4 * Math.hypot(...v)) / (len || 1), at: at.map(x => x / (len || 1)), sheet: !!shells[comp[t]].sheet });
    }
    // closed means that every side of every triangle is met by one that runs the other way
    let uneven = 0;
    {
      const sum = new Int32Array(E.n);
      for (let t = 0; t < nt; t++)
        for (let k = 0; k < 3; k++) {
          const a = I[3 * t + k],
            b = I[3 * t + ((k + 1) % 3)];
          // the sides of a triangle that was turned over are listed in another order
          const e = [0, 1, 2].map(q => E.of[3 * t + q]).find(e => E.a[e] === Math.min(a, b) && E.b[e] === Math.max(a, b));
          sum[e] += a < b ? 1 : -1;
        }
      for (let e = 0; e < E.n; e++) if (sum[e]) uneven++;
    }
    let ar = 0,
      volume = 0;
    for (let t = 0; t < nt; t++) ar += triArea(P, I, t, A);
    for (const S of shells) volume += S.vol;
    const b = boundsOf(P),
      size = b.hi.map((v, d) => v - b.lo[d]),
      says = [];
    says.push(`${plural(nt, 'triangle')} in ${plural(shells.length, open ? 'piece' : 'closed skin')}, ${size.map(mm).join(' × ')}.`);
    const cut = holes.filter(q => !q.sheet).sort((x, y) => y.size - x.size),
      sheets = shells.filter(S => S.sheet).length;
    if (sheets === 1 && shells.length === 1) says.push('It is an open surface without thickness: a wall with fluid on both sides.');
    else if (sheets)
      says.push(
        `${plural(sheets, 'open surface')} without thickness. Where they close a body together, it counts as solid; a sheet on its own becomes a wall with fluid on both sides.`,
      );
    let warn = '';
    if (cut.length && cut[0].size < 1e-4 * b.L) says.push('Hairline cracks between some faces were found; they do no harm.');
    else if (cut.length)
      warn = `The skin is not closed: ${plural(cut.length, 'gap')}, the widest about ${mm(cut[0].size)}. Gaps smaller than a cell are tolerated; close wider ones in CAD.`;
    if (warn) says.push(warn);
    if (!uneven) says.push('The skin is closed.');
    else if (!open) says.push('Some faces are missing or doubled where bodies meet; what counts as inside is judged from all of them together.');
    if (multi && !raw.wrapped)
      says.push(`${plural(multi, 'edge')} ${multi === 1 ? 'is' : 'are'} shared by more than two triangles, so some faces touch or overlap.`);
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
      raw: {
        name: raw.name,
        unit: raw.unit,
        pts: P0,
        tri: I,
        solid,
        solids: raw.solids,
        cadFace: cf,
        wrapped: raw.wrapped,
        clean: true,
        found: { flipped, dropped },
      },
      place: { unit, scale, rot: rot.slice() },
      gaps: holes,
      bounds: { lo: b.lo, hi: b.hi },
      report: {
        triangles: nt,
        points: np,
        shells: shells.length,
        closed: !uneven,
        openEdges: open,
        holes: cut.length,
        largestHole: cut[0] ? cut[0].size : 0,
        sheets,
        warn,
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

  /* Closes the flat openings of a skin, such as the ends of a pipe drawn as a surface only. Each opening becomes a face of its own, named opening-1,
     opening-2, ... Returns the new part; part.capped counts the openings closed and part.uncapped those that are not flat. */
  cad.cap = function (part) {
    const R = part.raw,
      P = R.pts,
      I = R.tri,
      E = edgeTable(I, P.length / 3),
      nt = I.length / 3,
      next = new Map(),
      add = [],
      whose = [],
      caps = [];
    let left = 0;
    for (let e = 0; e < E.n; e++) {
      if (E.c[e] !== 1) continue;
      const t = (E.u[e] / 3) | 0,
        k = [0, 1, 2].find(q => I[3 * t + q] === E.a[e]),
        on = I[3 * t + ((k + 1) % 3)] === E.b[e],
        [a, b] = on ? [E.a[e], E.b[e]] : [E.b[e], E.a[e]];
      (next.get(b) || next.set(b, []).get(b)).push([a, t]); // the cap runs along the rim the other way round
    }
    const at = v => [P[3 * v], P[3 * v + 1], P[3 * v + 2]],
      minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
      cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
      dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (const start of [...next.keys()]) {
      const loop = [],
        owner = (next.get(start) || [])[0];
      let v = start;
      while (next.has(v) && next.get(v).length) {
        loop.push(v);
        v = next.get(v).pop()[0];
        if (v === start) break;
      }
      if (loop.length < 3 || v !== start) continue;
      const o = at(loop[0]),
        n = [0, 0, 0];
      let rim = 0;
      loop.forEach((v, i) => {
        const a = minus(at(v), o),
          b = minus(at(loop[(i + 1) % loop.length]), o),
          c = cross(a, b);
        rim += Math.hypot(...minus(a, b));
        for (let d = 0; d < 3; d++) n[d] += c[d] / 2;
      });
      const area = Math.hypot(...n),
        width = (4 * area) / rim,
        u = n.map(x => x / (area || 1));
      if (!(width > 1e-6 * rim)) continue; // a crack, not an opening
      if (loop.some(v => Math.abs(dot(minus(at(v), o), u)) > 0.02 * width)) {
        left++;
        continue;
      }
      // cut off one corner after another
      const e1 = minus(at(loop[1]), o),
        l1 = Math.hypot(...e1) || 1,
        x = e1.map(v => v / l1),
        y = cross(u, x),
        q = loop.map(v => [dot(minus(at(v), o), x), dot(minus(at(v), o), y)]),
        L = loop.map((_, i) => i),
        turn = (a, b, c) => (q[b][0] - q[a][0]) * (q[c][1] - q[a][1]) - (q[b][1] - q[a][1]) * (q[c][0] - q[a][0]),
        first = add.length / 3;
      while (L.length > 3) {
        let best = -1,
          good = -1;
        for (let i = 0; i < L.length; i++) {
          const a = L[(i + L.length - 1) % L.length],
            b = L[i],
            c = L[(i + 1) % L.length],
            s = turn(a, b, c);
          if (s <= 0 || L.some(k => k !== a && k !== b && k !== c && turn(a, b, k) >= 0 && turn(b, c, k) >= 0 && turn(c, a, k) >= 0)) continue;
          // prefer corners that leave no thin triangle
          const side = Math.max(
            (q[a][0] - q[b][0]) ** 2 + (q[a][1] - q[b][1]) ** 2,
            (q[c][0] - q[b][0]) ** 2 + (q[c][1] - q[b][1]) ** 2,
            (q[a][0] - q[c][0]) ** 2 + (q[a][1] - q[c][1]) ** 2,
          );
          if (s / side > good) {
            good = s / side;
            best = i;
          }
        }
        if (best < 0) best = 0;
        add.push(loop[L[(best + L.length - 1) % L.length]], loop[L[best]], loop[L[(best + 1) % L.length]]);
        L.splice(best, 1);
      }
      add.push(...L.map(i => loop[i]));
      caps.push(nt + first);
      while (whose.length < add.length / 3) whose.push([R.solid[owner[1]], caps.length]);
    }
    if (!caps.length)
      throw Error(left ? 'The openings are not flat, so they cannot be closed here. Close them in CAD.' : 'There is no opening to close.');
    const cf = R.cadFace,
      top = cf ? cf.reduce((m, v) => Math.max(m, v), 0) : 0,
      raw = {
        ...R,
        tri: Int32Array.from([...I, ...add]),
        solid: Int32Array.from([...R.solid, ...whose.map(w => w[0])]),
        cadFace: cf ? Int32Array.from([...cf, ...whose.map(w => top + w[1])]) : null,
      },
      q = cad.split(cad.prepare(raw, part.place), part.how);
    // names given so far stay with their faces, found through a triangle of each
    part.faces.forEach((f, i) => {
      const g = q.faces[q.face[part.face.indexOf(i)]];
      if (f.own) Object.assign(g, { name: f.name, own: true });
      if (f.type) g.type = f.type;
    });
    caps.forEach((t, k) => Object.assign(q.faces[q.face[t]], { name: 'opening-' + (k + 1), own: true }));
    return Object.assign(q, { capped: caps.length, uncapped: left });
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
        if (part.raw.wrapped || (face[a] === face[b] && dot(a, b, e) >= cosA)) W.join(a, b);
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
    // closed: the triangles bound closed bodies, so inside and outside can be told by counting crossings
    constructor(T, closed) {
      this.closed = !!closed;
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
      this.tiny = 1e-7 * Math.max(this.box[3] - this.box[0], this.box[4] - this.box[1], this.box[5] - this.box[2]);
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
              this.pos = i;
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
    around(x, y, z) {
      const w = this.closed ? this.wound(x, y, z) : NaN;
      return w === w ? w : this.winding(x, y, z);
    }
    /* How many times the point is wound round by a closed skin, counted along a slanted ray: 1 inside, 0 outside. NaN when the ray runs through
       an edge, where the count cannot be trusted. Much quicker than winding(). */
    wound(x, y, z) {
      const { S, box, kid, st, ct, Q } = this,
        dx = 0.5377213,
        dy = 0.6140917,
        dz = 0.5777129;
      let sp = 1,
        w = 0;
      S[0] = 0;
      while (sp) {
        const n = S[--sp],
          o = 6 * n,
          t1 = Math.min((box[o + 3] - x) / dx, (box[o + 4] - y) / dy, (box[o + 5] - z) / dz);
        if (t1 < 0 || Math.max((box[o] - x) / dx, (box[o + 1] - y) / dy, (box[o + 2] - z) / dz) > t1) continue;
        if (kid[n] >= 0) {
          S[sp++] = kid[n];
          S[sp++] = kid[n] + 1;
          continue;
        }
        for (let i = 9 * st[n]; i < 9 * (st[n] + ct[n]); i += 9) {
          const ux = Q[i + 3] - Q[i],
            uy = Q[i + 4] - Q[i + 1],
            uz = Q[i + 5] - Q[i + 2],
            vx = Q[i + 6] - Q[i],
            vy = Q[i + 7] - Q[i + 1],
            vz = Q[i + 8] - Q[i + 2],
            px = dy * vz - dz * vy,
            py = dz * vx - dx * vz,
            pz = dx * vy - dy * vx,
            sx = x - Q[i],
            sy = y - Q[i + 1],
            sz = z - Q[i + 2],
            det = ux * px + uy * py + uz * pz,
            size = Math.abs(ux * vy - uy * vx) + Math.abs(uy * vz - uz * vy) + Math.abs(uz * vx - ux * vz);
          if (Math.abs(det) < 1e-9 * size) {
            // the ray runs along the triangle: only a worry when it lies in its plane
            const off = sx * (uy * vz - uz * vy) + sy * (uz * vx - ux * vz) + sz * (ux * vy - uy * vx);
            if (Math.abs(off) < 1e-9 * size * (Math.abs(sx) + Math.abs(sy) + Math.abs(sz))) return NaN;
            continue;
          }
          const a = (sx * px + sy * py + sz * pz) / det;
          if (a < -1e-7 || a > 1 + 1e-7) continue;
          const qx = sy * uz - sz * uy,
            qy = sz * ux - sx * uz,
            qz = sx * uy - sy * ux,
            b = (dx * qx + dy * qy + dz * qz) / det;
          if (b < -1e-7 || a + b > 1 + 1e-7) continue;
          const t = (vx * qx + vy * qy + vz * qz) / det;
          if (Math.abs(t) < this.tiny) return NaN; // the point lies on the skin
          if (t < 0) continue;
          if (a < 1e-7 || b < 1e-7 || a + b > 1 - 1e-7) return NaN;
          w += det > 0 ? -1 : 1; // leaving through a face that looks along the ray counts one
        }
      }
      return w;
    }
    // true when the box lo-hi overlaps the box of any triangle
    overlaps(lo, hi) {
      const { S, box, kid, st, ct, Q } = this;
      let sp = 1;
      S[0] = 0;
      while (sp) {
        const n = S[--sp],
          o = 6 * n;
        if (box[o] > hi[0] || box[o + 1] > hi[1] || box[o + 2] > hi[2] || box[o + 3] < lo[0] || box[o + 4] < lo[1] || box[o + 5] < lo[2]) continue;
        if (kid[n] >= 0) {
          S[sp++] = kid[n];
          S[sp++] = kid[n] + 1;
          continue;
        }
        for (let i = 9 * st[n]; i < 9 * (st[n] + ct[n]); i += 9) {
          let d = 0;
          while (d < 3 && Math.min(Q[i + d], Q[i + 3 + d], Q[i + 6 + d]) <= hi[d] && Math.max(Q[i + d], Q[i + 3 + d], Q[i + 6 + d]) >= lo[d]) d++;
          if (d === 3) return true;
        }
      }
      return false;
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
      if (a < -1e-9 || a > 1 + 1e-9) return -1; // a hair wider, so that nothing slips through where two triangles meet
      const qx = sy * uz - sz * uy,
        qy = sz * ux - sx * uz,
        qz = sx * uy - sy * ux,
        b = (dx * qx + dy * qy + dz * qz) / det;
      if (b < -1e-9 || a + b > 1 + 1e-9) return -1;
      const t = (vx * qx + vy * qy + vz * qz) / det;
      return t > -1e-6 && t < 1 + 1e-6 ? Math.max(0, t) : -1;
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
    finer: {}, // extra halvings of the surface size for named faces, up to 3, e.g. {'wing*': 2}
    edges: 0, // more of them, up to 2, along sharp and strongly curved edges
    half: '', // 'x', 'y' or 'z': only the half of a symmetric part above its middle plane
    max: 400000,
    snap: true,
    point: null,
  };
  const lin = (n, f) => Array.from({ length: n }, (_, i) => f(i));

  const triNormal = (Q, o) => {
    const ux = Q[o + 3] - Q[o],
      uy = Q[o + 4] - Q[o + 1],
      uz = Q[o + 5] - Q[o + 2],
      vx = Q[o + 6] - Q[o],
      vy = Q[o + 7] - Q[o + 1],
      vz = Q[o + 8] - Q[o + 2],
      a = uy * vz - uz * vy,
      b = uz * vx - ux * vz,
      c = ux * vy - uy * vx,
      l = Math.hypot(a, b, c) || 1;
    return [a / l, b / l, c / l];
  };
  /* ---------- wrapping a damaged model ----------
     Lays one sealed skin round everything that is open, overlapping or torn. The outside is flooded from far away on a grid of step `size`, keeping
     `gap`/2 away from every triangle, so it cannot enter gaps narrower than `gap` or any inside piece; the flooded space is then grown back by the
     same distance (a morphological closing). Its edge is the new skin. Walls thinner than the grid are kept by drawing the skin half a step out and
     moving it back wherever there is solid behind it. Returns a prepared part in metres. */
  cad.wrap = function (parts, o = {}) {
    parts = [].concat(parts);
    const tell = o.tell || (() => {}),
      count = parts.reduce((n, p) => n + p.tri.length / 3, 0),
      T = new Float64Array(9 * count),
      label = new Int32Array(count),
      names = [];
    let k = 0,
      t0 = 0;
    for (const p of parts) {
      if (!p.face) cad.split(p);
      for (const v of p.tri) for (let d = 0; d < 3; d++) T[k++] = p.pts[3 * v + d];
      // a model in very many pieces becomes one boundary; otherwise the names carry over
      const few = p.faces.length <= 60,
        b = names.length;
      if (few) p.faces.forEach(f => names.push([f.name, f.type, f.own]));
      else names.push([p.name, 'wall', false]);
      for (let t = 0; t < p.face.length; t++) label[t0 + t] = b + (few ? p.face[t] : 0);
      t0 += p.face.length;
    }
    const B = boundsOf(T),
      s = +o.size > 0 ? +o.size : B.L / 200,
      r = Math.max(+o.gap > 0 ? o.gap / 2 : s, s), // below one step, the flood could step over a wall
      out = 0.5 * s,
      band = r + 1.6 * s,
      pad = r + 3 * s,
      lo = B.lo.map(v => v - pad),
      n = B.hi.map((v, d) => Math.ceil((v + pad - lo[d]) / s) + 1),
      nx = n[0],
      nxy = n[0] * n[1],
      total = nxy * n[2];
    if (B.L / s < 10) throw Error('The wrap is too coarse for this part. Use a smaller wrap size.');
    if (total > (o.max || 32e6))
      throw Error(
        `That wrap size needs ${Math.round(total / 1e6)} million grid points. Use a larger one, about ${mm(s * Math.cbrt(total / 25e6))} or more.`,
      );
    tell('Measuring distances to the skin');
    const D2 = new Float32Array(total).fill(1e30),
      near = new Int32Array(total).fill(-1),
      Q = new Float64Array(9),
      st = [],
      p = [0, 0, 0],
      hit = [0, 0, 0],
      big = (8 * s) ** 2,
      len2 = (q, a, b) => (q[a] - q[b]) ** 2 + (q[a + 1] - q[b + 1]) ** 2 + (q[a + 2] - q[b + 2]) ** 2;
    for (let t = 0; t < count; t++) {
      st.push(T.slice(9 * t, 9 * t + 9));
      while (st.length) {
        const q = st.pop(),
          a = len2(q, 0, 3),
          b = len2(q, 3, 6),
          e = len2(q, 6, 0),
          m = Math.max(a, b, e);
        if (m > big) {
          const i = m === a ? 0 : m === b ? 3 : 6,
            j = (i + 3) % 9,
            l = (i + 6) % 9,
            u = q.slice(),
            v = q.slice();
          for (let d = 0; d < 3; d++) u[j + d] = v[i + d] = (q[i + d] + q[j + d]) / 2;
          st.push(u, v);
          continue;
        }
        Q.set(q);
        const N = triNormal(Q, 0),
          flat = N[0] || N[1] || N[2],
          c0 = [0, 0, 0],
          c1 = [0, 0, 0];
        for (let d = 0; d < 3; d++) {
          c0[d] = Math.max(0, Math.ceil((Math.min(Q[d], Q[3 + d], Q[6 + d]) - band - lo[d]) / s));
          c1[d] = Math.min(n[d] - 1, Math.floor((Math.max(Q[d], Q[3 + d], Q[6 + d]) + band - lo[d]) / s));
        }
        for (let z = c0[2]; z <= c1[2]; z++)
          for (let y = c0[1]; y <= c1[1]; y++) {
            let g = c0[0] + nx * y + nxy * z;
            for (let x = c0[0]; x <= c1[0]; x++, g++) {
              p[0] = lo[0] + x * s;
              p[1] = lo[1] + y * s;
              p[2] = lo[2] + z * s;
              if (flat) {
                const h = (p[0] - Q[0]) * N[0] + (p[1] - Q[1]) * N[1] + (p[2] - Q[2]) * N[2];
                if (h * h >= D2[g] || h > band || h < -band) continue;
              }
              const d = MR.nearestOnTri(p, Q, 0, hit);
              if (d < D2[g]) {
                D2[g] = d;
                near[g] = t;
              }
            }
          }
      }
    }
    // flood the outside
    tell('Finding the outside');
    const free = new Uint8Array(total),
      r2 = r * r,
      step = [1, -1, nx, -nx, nxy, -nxy],
      inside = (g, i) => {
        // may one go from g in direction i without leaving the grid?
        const a = i >> 1,
          v = a === 0 ? g % nx : a === 1 ? ((g / nx) | 0) % n[1] : (g / nxy) | 0;
        return i & 1 ? v > 0 : v < n[a] - 1;
      };
    let list = new Grow(Int32Array, 1 << 20);
    list.push(0);
    free[0] = 1;
    for (let h = 0; h < list.n; h++) {
      const g = list.a[h];
      for (let i = 0; i < 6; i++) {
        if (!inside(g, i)) continue;
        const q = g + step[i];
        if (!free[q] && D2[q] > r2) {
          free[q] = 1;
          list.push(q);
        }
      }
    }
    list = null;
    // distance from the flooded space, a little further than r
    tell('Closing gaps');
    const F = new Float32Array(total).fill(1e9),
      far = r + 2.2 * s;
    let live = [];
    for (let g = 0; g < total; g++) {
      if (free[g]) {
        F[g] = 0;
        continue;
      }
      let edge = false;
      for (let i = 0; i < 6 && !edge; i++) if (inside(g, i) && free[g + step[i]]) edge = true;
      if (edge) {
        F[g] = Math.max(0, r - Math.sqrt(D2[g]));
        live.push(g);
      }
    }
    const fixed = new Uint8Array(total);
    for (const g of live) fixed[g] = 1;
    const wait = new Uint8Array(total);
    let next = [];
    const wake = g => {
      for (let i = 0; i < 6; i++) {
        if (!inside(g, i)) continue;
        const q = g + step[i];
        if (!free[q] && !fixed[q] && !wait[q] && F[q] > F[g]) {
          wait[q] = 1;
          next.push(q);
        }
      }
    };
    for (const g of live) wake(g);
    for (let round = 0; next.length && round < 400; round++) {
      live = next;
      next = [];
      for (const g of live) wait[g] = 0;
      for (const g of live) {
        // first-order step of the distance equation from the smaller neighbour along each axis
        const v = [0, 1, 2]
          .map(a => Math.min(inside(g, 2 * a) ? F[g + step[2 * a]] : 1e9, inside(g, 2 * a + 1) ? F[g + step[2 * a + 1]] : 1e9))
          .sort((a, b) => a - b);
        let f = v[0] + s;
        if (f > v[1]) {
          f = (v[0] + v[1] + Math.sqrt(Math.max(0, 2 * s * s - (v[0] - v[1]) ** 2))) / 2;
          if (f > v[2]) {
            const m = v[0] + v[1] + v[2];
            f = (m + Math.sqrt(Math.max(0, m * m - 3 * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2 - s * s)))) / 3;
          }
        }
        if (f < F[g] - 1e-4 * s && f < far) {
          F[g] = f;
          wake(g);
        }
      }
    }
    // signed distance: negative outside. Where it agrees with the plain distance to the skin, the plain one is used, which is exact.
    const S = F;
    for (let g = 0; g < total; g++) {
      const d = Math.sqrt(D2[g]);
      if (free[g]) S[g] = -Math.min(d, 9 * s);
      else {
        const f = Math.min(F[g] - r, 2 * s);
        S[g] = Math.abs(Math.abs(f) - d) < 0.6 * s ? (f < 0 ? -d : d) : f;
      }
    }
    // skin at half a step outside: one point in every grid cell that the surface passes, one quad over every grid line it crosses
    tell('Drawing the new skin');
    const pts = new Grow(Float64Array, 1 << 18),
      at = new NumMap(1 << 17),
      tri = new Grow(Int32Array, 1 << 19),
      val = g => S[g] + out,
      corner = [0, 1, nx, nx + 1, nxy, nxy + 1, nxy + nx, nxy + nx + 1],
      sides = [
        [0, 1],
        [2, 3],
        [4, 5],
        [6, 7],
        [0, 2],
        [1, 3],
        [4, 6],
        [5, 7],
        [0, 4],
        [1, 5],
        [2, 6],
        [3, 7],
      ],
      vertex = g => {
        let v = at.get(g);
        if (v >= 0) return v;
        let x = 0,
          y = 0,
          z = 0,
          m = 0;
        for (const [a, b] of sides) {
          const u = val(g + corner[a]),
            w = val(g + corner[b]);
          if (u > 0 === w > 0) continue;
          const f = u / (u - w);
          x += (a & 1) + f * ((b & 1) - (a & 1));
          y += ((a >> 1) & 1) + f * (((b >> 1) & 1) - ((a >> 1) & 1));
          z += (a >> 2) + f * ((b >> 2) - (a >> 2));
          m++;
        }
        v = pts.n / 3;
        pts.push(lo[0] + s * ((g % nx) + x / m));
        pts.push(lo[1] + s * ((((g / nx) | 0) % n[1]) + y / m));
        pts.push(lo[2] + s * (((g / nxy) | 0) + z / m));
        at.set(g, v);
        return v;
      };
    for (let z = 1; z < n[2] - 1; z++)
      for (let y = 1; y < n[1] - 1; y++)
        for (let x = 1, g = 1 + nx * y + nxy * z; x < nx - 1; x++, g++) {
          const a = val(g) > 0;
          for (let i = 0; i < 3; i++) {
            const b = val(g + step[2 * i]) > 0;
            if (a === b) continue;
            const u = step[2 * ((i + 1) % 3)],
              w = step[2 * ((i + 2) % 3)],
              q = [vertex(g - u - w), vertex(g - w), vertex(g), vertex(g - u)];
            if (!a) q.reverse(); // look from the solid outward
            // cut each quad along its shorter diagonal
            const P = pts.a,
              l = (i, j) => (P[3 * i] - P[3 * j]) ** 2 + (P[3 * i + 1] - P[3 * j + 1]) ** 2 + (P[3 * i + 2] - P[3 * j + 2]) ** 2;
            for (const j of l(q[0], q[2]) <= l(q[1], q[3]) ? [0, 1, 2, 0, 2, 3] : [0, 1, 3, 1, 2, 3]) tri.push(q[j]);
          }
        }
    // back by half a step, except where nothing solid is left behind
    const V = pts.out(),
      I = tri.out(),
      N = new Float64Array(V.length),
      read = (x, y, z) => {
        const g = Math.round((x - lo[0]) / s) + nx * Math.round((y - lo[1]) / s) + nxy * Math.round((z - lo[2]) / s);
        return S[g];
      };
    for (let t = 0; t < I.length; t += 3) {
      const [a, b, c] = [3 * I[t], 3 * I[t + 1], 3 * I[t + 2]],
        ux = V[b] - V[a],
        uy = V[b + 1] - V[a + 1],
        uz = V[b + 2] - V[a + 2],
        vx = V[c] - V[a],
        vy = V[c + 1] - V[a + 1],
        vz = V[c + 2] - V[a + 2];
      for (const q of [a, b, c]) {
        N[q] += uy * vz - uz * vy;
        N[q + 1] += uz * vx - ux * vz;
        N[q + 2] += ux * vy - uy * vx;
      }
    }
    let thin = 0;
    for (let i = 0; i < V.length; i += 3) {
      const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1,
        a = N[i] / l,
        b = N[i + 1] / l,
        c = N[i + 2] / l,
        solid = read(V[i] - 1.3 * s * a, V[i + 1] - 1.3 * s * b, V[i + 2] - 1.3 * s * c) > 0,
        m = solid ? out : 0.15 * s;
      if (!solid) thin++;
      V[i] -= m * a;
      V[i + 1] -= m * b;
      V[i + 2] -= m * c;
    }
    // loose crumbs of a few triangles are left out
    const U = new Union(V.length / 3),
      many = new Map();
    for (let t = 0; t < I.length; t += 3) {
      U.join(I[t], I[t + 1]);
      U.join(I[t], I[t + 2]);
    }
    for (let t = 0; t < I.length; t += 3) many.set(U.find(I[t]), (many.get(U.find(I[t])) || 0) + 1);
    const keep = [],
      solid = [];
    for (let t = 0; t < I.length; t += 3) {
      if (many.get(U.find(I[t])) < 90) continue;
      keep.push(I[t], I[t + 1], I[t + 2]);
      const c = [0, 1, 2].map(d => (V[3 * I[t] + d] + V[3 * I[t + 1] + d] + V[3 * I[t + 2] + d]) / 3),
        i = c.map((v, d) => Math.round((v - lo[d]) / s)),
        w = near[i[0] + nx * i[1] + nxy * i[2]];
      solid.push(w < 0 ? 0 : label[w]);
    }
    if (!keep.length) throw Error('The wrap found nothing solid at this size. Use a smaller wrap size.');
    const raw = dropEmpty(
        rawPart(
          parts[0].file || parts[0].name,
          V,
          keep,
          solid,
          names.map(q => q[0]),
          { unit: 'm', wrapped: { size: s, gap: 2 * r }, clean: true, found: { flipped: 0, dropped: 0 } },
        ),
      ),
      w = cad.split(cad.prepare({ ...raw, pts: Float32Array.from(raw.pts) }, { unit: 'm' }), { by: 'part' });
    w.faces.forEach(f => {
      const q = names.find(q => q[0] === f.name);
      if (q) Object.assign(f, { type: q[1], own: q[2] });
    });
    w.wrapped = { size: s, gap: 2 * r, thin, grid: total };
    return w;
  };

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
      /* A file may name several pieces of one closed skin. Pieces that share an edge are one body: taken one by one they are open, and skin along
         their seams would pass for hidden inside the other piece. */
      const body = p.solids.map((_, i) => i),
        top = i => {
          while (body[i] !== i) i = body[i];
          return i;
        };
      if (body.length > 1) {
        const n = p.tri.length / 3,
          m = p.pts.length / 3,
          at = new NumMap(2 * n);
        for (let t = 0; t < n; t++)
          for (let k = 0; k < 3; k++) {
            const a = p.tri[3 * t + k],
              b = p.tri[3 * t + ((k + 1) % 3)],
              q = a < b ? a * m + b : b * m + a,
              g = at.get(q);
            if (g < 0) at.set(q, p.solid[t]);
            else if (g !== p.solid[t]) body[Math.max(top(g), top(p.solid[t]))] = Math.min(top(g), top(p.solid[t]));
          }
      }
      for (const v of p.solid) solid.push(top(v) + s0);
      p.faces.forEach((f, i) => faces.push({ name: f.name, type: f.type, flat: f.flat, normal: f.normal, center: f.center }));
      p.solids.forEach(n => bodies.push(n));
      base += p.pts.length / 3;
    }
    const nt = I.length / 3,
      T = new Float64Array(9 * nt);
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) for (let d = 0; d < 3; d++) T[9 * t + 3 * k + d] = P[3 * I[3 * t + k] + d];
    const all = new BVH(
        T,
        parts.every(p => p.report.closed),
      ),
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
      const closed = parts.flatMap(p => p.solids.map(() => p.report.closed)),
        slack = 1e-6 * B.L,
        meet = (a, b) => [0, 1, 2].every(d => a.lo[d] < b.hi[d] + slack && b.lo[d] < a.hi[d] + slack),
        near = box.map((a, i) => box.map((b, j) => (i !== j && meet(a, b) ? j : -1)).filter(j => j >= 0));
      if (near.some(n => n.length)) {
        const own = box.map((b, i) =>
            near.some(n => n.includes(i))
              ? new BVH(
                  Float64Array.from({ length: 9 * b.t.length }, (_, k) => T[9 * b.t[(k / 9) | 0] + (k % 9)]),
                  closed[i],
                )
              : null,
          ),
          keep = new Grow(Float64Array, 9 * nt),
          from = new Grow(Int32Array, nt),
          tie = (2e-6 * B.L) ** 2,
          tmp = new Float64Array(18);
        // pieces of a triangle wait on a stack, nine numbers each
        let st = new Float64Array(9 * 512);
        const c = [0, 0, 0],
          low = [0, 0, 0],
          high = [0, 0, 0],
          bounds = o => {
            for (let d = 0; d < 3; d++) {
              const x = st[o + d],
                y = st[o + 3 + d],
                z = st[o + 6 + d];
              low[d] = Math.min(x, y, z) - slack;
              high[d] = Math.max(x, y, z) + slack;
              c[d] = (x + y + z) / 3;
            }
          },
          apart = b => b.lo[0] > high[0] || b.lo[1] > high[1] || b.lo[2] > high[2] || b.hi[0] < low[0] || b.hi[1] < low[1] || b.hi[2] < low[2],
          side = (o, a, b) => (st[o + a] - st[o + b]) ** 2 + (st[o + a + 1] - st[o + b + 1]) ** 2 + (st[o + a + 2] - st[o + b + 2]) ** 2,
          fine = (0.6 * h) ** 2;
        for (let t = 0; t < nt; t++) {
          for (let k = 0; k < 9; k++) st[k] = T[9 * t + k];
          bounds(0);
          const nbs = near[solid[t]].filter(j => !apart(box[j]));
          let sp = 1;
          while (sp) {
            const o = 9 * --sp;
            bounds(o);
            let touch = null,
              hidden = false;
            for (const j of nbs) if (!apart(box[j]) && own[j].overlaps(low, high)) (touch = touch || []).push(j);
            if (touch) {
              // near another body's surface: cut across the longest side until the pieces are small
              const a = side(o, 0, 3),
                b = side(o, 3, 6),
                e = side(o, 6, 0),
                m = Math.max(a, b, e);
              if (m > fine) {
                const k = m === a ? 0 : m === b ? 3 : 6,
                  p = o + k,
                  q = o + ((k + 3) % 9),
                  r = o + ((k + 6) % 9);
                if (9 * (sp + 2) > st.length) {
                  const more = new Float64Array(2 * st.length);
                  more.set(st);
                  st = more;
                }
                for (let d = 0; d < 3; d++) {
                  const A = st[p + d],
                    Bq = st[q + d],
                    C = st[r + d],
                    M = (A + Bq) / 2;
                  tmp[d] = A;
                  tmp[3 + d] = tmp[9 + d] = M;
                  tmp[6 + d] = tmp[15 + d] = C;
                  tmp[12 + d] = Bq;
                }
                for (let k = 0; k < 18; k++) st[o + k] = tmp[k];
                sp += 2;
                continue;
              }
            }
            for (const j of nbs) {
              const b = box[j];
              // bodies that touch face to face: both skins go. Two that share a face looking the same way: one stays.
              if (touch && touch.includes(j) && own[j].nearest(c[0], c[1], c[2], tie) < tie) {
                const e = triNormal(own[j].Q, 9 * own[j].pos),
                  g = triNormal(st, o),
                  s = e[0] * g[0] + e[1] * g[1] + e[2] * g[2];
                if (s < -0.9 || (s > 0.9 && solid[t] > j)) {
                  hidden = true;
                  break;
                }
                if (s > 0.9) continue;
              }
              if (
                c[0] > b.lo[0] &&
                c[1] > b.lo[1] &&
                c[2] > b.lo[2] &&
                c[0] < b.hi[0] &&
                c[1] < b.hi[1] &&
                c[2] < b.hi[2] &&
                own[j].around(c[0], c[1], c[2]) > 0.5
              ) {
                hidden = true;
                break;
              }
            }
            if (!hidden) {
              for (let k = 0; k < 9; k++) keep.push(st[o + k]);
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
    const loose = new Uint8Array(np);
    {
      let k = 0;
      for (const p of parts) for (let i = 0; i < p.patches; i++) loose[k++] = p.raw && p.raw.wrapped ? 1 : 0;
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
      triangles: () => out,
      N,
      F,
      faceOf,
      loose,
      named: t => face[src ? src[t] : t],
      from: t => (src ? src[t] : t), // the triangle of the parts, counted through all of them, that a piece of skin came from
      faces,
      bounds: B,
      edges: segs.length ? new BVH(Float64Array.from(segs)) : null,
      pairs,
      corners: [...corner.values()].filter(c => c.f.size > 2),
      open: parts.some(p => !p.report.closed),
      overlapped: !!src,
      bodies,
    };
  }

  // the skin without some of its triangles; what is inside or outside still goes by all of them
  function without(S, off) {
    const keep = [];
    for (let t = 0; t < S.F.length; t++) if (!off[t]) keep.push(t);
    const T = new Float64Array(9 * keep.length),
      N = new Float64Array(3 * keep.length),
      { named, from } = S,
      src = S.triangles();
    keep.forEach((t, i) => {
      for (let k = 0; k < 9; k++) T[9 * i + k] = src[9 * t + k];
      for (let d = 0; d < 3; d++) N[3 * i + d] = S.N[3 * t + d];
    });
    return {
      ...S,
      skin: new BVH(T),
      N,
      F: Int32Array.from(keep, t => S.F[t]),
      named: i => named(keep[i]),
      from: i => from(keep[i]),
      triangles: () => T,
    };
  }
  /* ---------- local sizing ---------- */
  // "wing*:2, body:1" or {wing*: 2} -> [[name, halvings]]; a * stands for any letters
  cad.sizing = v => {
    const L =
      typeof v === 'string'
        ? v
            .split(/[,;]+/)
            .map(q => q.trim())
            .filter(Boolean)
            .map(q => {
              const m = /^(.*?)\s*[:=]\s*(-?[\d.]+)$/.exec(q);
              if (!m || !m[1]) throw Error(`Local sizing "${q}" needs a face and a number, such as wing*:2.`);
              return [m[1], +m[2]];
            })
        : Array.isArray(v)
          ? v.map(q => (Array.isArray(q) ? q : [q.name, q.level]))
          : Object.entries(v || {});
    return L.map(([k, n]) => [String(k), Math.max(0, Math.min(3, Math.round(+n || 0)))]);
  };
  const likeName = k => {
    const r = new RegExp(
      '^' +
        k
          .split('*')
          .map(q => q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*') +
        '$',
      'i',
    );
    return n => r.test(n);
  };
  /* Extra halvings of the surface size for every piece of skin, and the edges that get more: where the skin turns by more than about 35 degrees within
     one of its cells, at once or over a few triangles. off: pieces that lie on the border of the box, whose edges are none of the part's. */
  function levelsOf(S, parts, o, h, off) {
    const nt = S.F.length,
      lv = new Uint8Array(nt),
      name = S.faces.map(f => f.name),
      face = new Uint8Array(name.length);
    for (const [k, n] of cad.sizing(o.finer)) {
      const is = likeName(k);
      let hit = false;
      name.forEach((q, i) => {
        if (is(q)) (face[i] = n), (hit = true);
      });
      if (!hit)
        throw Error(
          `No face is called "${k}". There ${name.length === 1 ? 'is' : 'are'} ${name.slice(0, 12).join(', ')}${name.length > 12 ? ' and more' : ''}.`,
        );
    }
    for (let t = 0; t < nt; t++) lv[t] = face[S.named(t)];
    const more = Math.max(0, Math.min(2, Math.round(+o.edges || 0))),
      groups = new Map(),
      put = (n, q) => {
        if (!groups.has(n)) groups.set(n, new Grow(Float64Array, 1024));
        for (const v of q) groups.get(n).push(v);
      },
      T = S.triangles();
    for (let t = 0; t < nt; t++) if (lv[t]) put(lv[t], T.subarray(9 * t, 9 * t + 9));
    let found = 0,
      f0 = 0;
    for (const p of parts) {
      const n = p.tri.length / 3;
      if (more && !(p.raw && p.raw.wrapped)) {
        const at = new NumMap(2 * n),
          np = p.pts.length / 3,
          X = (v, d) => p.pts[3 * v + d],
          A = new Float64Array(3 * n),
          a2 = new Float64Array(n);
        for (let t = 0; t < n; t++) {
          const [a, b, c] = [p.tri[3 * t], p.tri[3 * t + 1], p.tri[3 * t + 2]],
            u = [0, 1, 2].map(d => X(b, d) - X(a, d)),
            v = [0, 1, 2].map(d => X(c, d) - X(a, d)),
            w = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
          a2[t] = Math.hypot(...w);
          for (let d = 0; d < 3; d++) A[3 * t + d] = w[d] / (a2[t] || 1);
        }
        for (let t = 0; t < n; t++)
          for (let k = 0; k < 3; k++) {
            const a = p.tri[3 * t + k],
              b = p.tri[3 * t + ((k + 1) % 3)],
              q = a < b ? a * np + b : b * np + a,
              g = at.get(q);
            if (g < 0) {
              at.set(q, t);
              continue;
            }
            const fa = p.face[t],
              fb = p.face[g];
            if (off && (off(p, t) || off(p, g))) continue;
            if (o.flow !== 'external' && [fa, fb].some(f => p.faces[f].type && p.faces[f].type !== 'wall')) continue;
            const c = A[3 * t] * A[3 * g] + A[3 * t + 1] * A[3 * g + 1] + A[3 * t + 2] * A[3 * g + 2],
              turn = Math.acos(Math.max(-1, Math.min(1, c)));
            if (turn < 0.03) continue;
            const l = Math.hypot(...[0, 1, 2].map(d => X(a, d) - X(b, d))) || 1e-300,
              wide = (a2[t] + a2[g]) / (2 * l), // how far apart the middles of the two strips are
              e = Math.max(face[f0 + fa], face[f0 + fb]),
              size = h / 2 ** e;
            if (turn < 0.6 && (turn / wide) * size < 0.6) continue;
            found++;
            put(
              e + more,
              [a, b, b].flatMap(v => [X(v, 0), X(v, 1), X(v, 2)]),
            );
          }
      }
      f0 += p.faces.length;
    }
    const L = [...groups].map(([level, g]) => ({ level, bvh: new BVH(g.out()) }));
    return { most: Math.max(0, ...L.map(g => g.level)), groups: L, lv, edges: found };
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
      log[k] = (log[k] || 0) + Math.round(t - tick);
      if (cad.trace) cad.trace('lap', k);
      tick = now();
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
      L0 = Math.max(0, Math.min(8, Math.round(ext3 ? o.levels : Math.min(o.levels, 2)))),
      sgn = o.flow === 'inside' ? -1 : 1;
    const ax = 'xyz'.indexOf(o.dir[1]),
      up = 'xyz'.indexOf(o.upAxis),
      mirror = ext3 && o.half && o.half !== 'no' ? 'xyz'.indexOf(o.half) : -1,
      middle = mirror < 0 ? 0 : Math.abs(lo0[mirror] + hi0[mirror]) < 2e-3 * Lp ? 0 : (lo0[mirror] + hi0[mirror]) / 2;
    if (mirror === ax && mirror >= 0) throw Error('A half model is cut along the flow, not across it. Choose another direction for the half.');
    if (mirror >= 0 && mirror === up && o.floor) throw Error('The middle plane and the ground cannot be the same side. Leave the ground plane out.');
    /* Skin that lies on the border of the box touches no fluid: the foot of a part that stands on the ground, or the cut of a half model.
       When that skin only closes the part there, the border is a plane of symmetry and not the ground. */
    const border = [];
    if (ext3 && o.floor && !(o.gap > 0)) border.push([up, lo0[up]]);
    if (mirror >= 0) border.push([mirror, middle]);
    let S = gather(parts, h),
      symmetric = o.floor === 'symmetry';
    const onBorder = (X, a, b, c) => border.some(([d, v]) => [a, b, c].every(q => Math.abs(X[3 * q + d] - v) < 2e-6 * Lp));
    if (border.length) {
      const T = S.triangles(),
        off = new Uint8Array(S.F.length);
      let n = 0;
      for (let t = 0; t < off.length; t++)
        if (onBorder(T, 3 * t, 3 * t + 1, 3 * t + 2)) {
          off[t] = 1;
          n++;
          const f = S.faces[S.named(t)];
          if (/^(opening|middle|sym)/i.test(f.name) || f.type === 'symmetry') symmetric = true;
        }
      if (n && n < off.length) S = without(S, off);
    }
    let uneven = false;
    if (mirror >= 0) {
      const T = S.triangles(),
        side = [0, 0];
      for (let t = 0; t < S.F.length; t++) {
        const [a, b, e] = [0, 3, 6].map(k => [T[9 * t + k], T[9 * t + k + 1], T[9 * t + k + 2]]),
          u = b.map((v, d) => v - a[d]),
          w = e.map((v, d) => v - a[d]),
          A = Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]),
          v = [a, b, e].map(q => q[mirror] - middle),
          lo = Math.min(...v),
          hi = Math.max(...v),
          up = hi <= 0 ? 0 : lo >= 0 ? 1 : hi / (hi - lo);
        side[1] += A * up;
        side[0] += A * (1 - up);
      }
      uneven = Math.abs(side[0] - side[1]) > 0.02 * (side[0] + side[1]);
    }
    if (cad.trace) cad.trace('gather ms', Math.round(now() - T0));
    const sizes = levelsOf(S, parts, o, h, border.length ? (p, t) => onBorder(p.pts, p.tri[3 * t], p.tri[3 * t + 1], p.tri[3 * t + 2]) : null),
      E = sizes.most, // how often the surface size is halved at its finest
      L = L0 + E,
      R = 1 << L,
      base = 1 << E; // the surface size, in the smallest cells
    /* A gap wider than the cells lets the fluid through. It is only a gap when nothing covers its middle: no skin close by, and a point there
       counts neither as inside a closed body nor as outside. */
    for (const p of parts)
      for (const g of p.gaps || []) {
        if (g.size < (2 * h) / 2 ** sizes.lv[(S.skin.nearest(...g.at), S.skin.at)]) continue;
        const w = S.all.winding(...g.at);
        if (w < 0.15 || w > 0.85 || Math.sqrt(S.all.nearest(...g.at)) < 0.2 * g.size) continue;
        const n = Math.floor((2 * Lp) / g.size);
        throw Error(
          `The skin of ${p.file || p.name} has a gap about ${mm(g.size)} wide near ${g.at.map(v => (Math.abs(v) < 1e-5 * Lp ? 0 : +v.toPrecision(3))).join(', ')} m, while the cells there are ${mm(h)}, so the fluid would leak through. Close it in CAD and export again` +
            (n >= 8 ? `, or use at most ${n} cells across the part.` : '.'),
        );
      }
    /* domain box, lined up with the flat ends of the part */
    if (mirror >= 0) ext[mirror] = hi0[mirror] - middle;
    const u = ext.map(e => (e / h >= 3.5 ? e / Math.round(e / h) : h) / base),
      axis = ax,
      ds = o.dir[0] === '-' ? -1 : 1,
      ua = up;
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
        if (d === mirror) {
          lo[d] = middle;
          K[d] = R * Math.ceil((mid + nb) / R);
        } else if (d === ua && o.floor) {
          na = 0;
          lo[d] = lo0[d] - o.gap * Lp;
          K[d] = R * Math.ceil((mid + nb + (o.gap * Lp) / u[d]) / R);
        } else {
          lo[d] = lo0[d] - na * u[d] - (ext[d] / u[d] >= 3.5 * base ? 0 : (mid * u[d] - ext[d]) / 2);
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
    const boxes = [];
    if (ext3 && o.wake > 0) {
      const s = Math.min(R, base << Math.round(Math.log2(Math.max(1, o.wake)))),
        a = lo0.map((v, d) => v - 0.12 * Lp),
        b = hi0.map((v, d) => v + 0.12 * Lp);
      if (ds > 0) b[axis] = hi0[axis] + Math.min(2.5, 0.7 * o.down) * Lp;
      else a[axis] = lo0[axis] - Math.min(2.5, 0.7 * o.down) * Lp;
      boxes.push({ a, b, s });
    }
    const allow = (d, least = base) => {
      let v = least + Math.max(0, d) / (nbk * hm),
        s = 1;
      while (v >= 2 && s < R) {
        v /= 2;
        s *= 2;
      }
      return s;
    };
    for (const g of sizes.groups) g.least = 1 << (E - g.level);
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
      if (d < 0 || (s > 1 && allow(d - r) < s) || (s <= base && d < 2 * r)) d = Math.sqrt(skin.nearest(x, y, z));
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
      // finer faces and edges: no piece of skin is closer than the nearest one, so most cells need no second look
      if (!cut)
        for (const g of sizes.groups)
          if (g.least < s && allow(d - r, g.least) < s && allow(Math.sqrt(g.bvh.nearest(x, y, z)) - r, g.least) < s) cut = true;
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
    // where sizes differ along the skin, cells split only to keep their neighbours company lie on it too
    if (E)
      for (let c = 0; c < tree.count; c++) {
        const s = R >> tree.lev[c];
        if (tree.kid[c] < 0 && s <= 2 * base && tree.far[c] < 2 * half * s)
          tree.far[c] = Math.sqrt(skin.nearest(pos1(0, tree.X[c] + s / 2), pos1(1, tree.Y[c] + s / 2), pos1(2, tree.Z[c] + s / 2)));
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
      wet = p => S.all.around(...p) > 0.5 === (o.flow === 'inside'),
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
        if (state[c] === 2 && (E || tree.lev[c] === L) && tree.far[c] < 0.2 * um * (R >> tree.lev[c]))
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
            s = sheets && (p[0] - q[0]) * N[t] + (p[1] - q[1]) * N[t + 1] + (p[2] - q[2]) * N[t + 2] < -1e-6 * h ? -1 : 1; // on the sheet itself: always the same side
          face.set(c, (r = [s * N[t], s * N[t + 1], s * N[t + 2]]));
        }
        return r;
      },
      agree = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const beside = c => tree.far[c] < 1.3 * half * (R >> tree.lev[c]); // one centre may lie on the sheet and the other a whole cell away
    for (const c of leaf)
      if (state[c] === 1 && beside(c))
        for (const d of [1, 3, 5]) {
          const n = tree.over(c, d);
          if (n < 0 || tree.kid[n] >= 0 || state[n] !== 1 || !beside(n) || tree.lev[n] !== tree.lev[c]) continue;
          const s = R >> tree.lev[c];
          if (tree.far[c] + tree.far[n] > 1.001 * u[d >> 1] * s) continue;
          if (agree(side(c), side(n)) > -0.25) continue;
          if (skin.hits(...mid(c), ...mid(n))) thin.add(key2(c, n));
        }
    // the same between cells of two sizes, seen from the smaller one
    if (E)
      for (const c of leaf)
        if (state[c] === 1 && beside(c))
          for (let d = 0; d < 6; d++) {
            const n = tree.over(c, d);
            if (n < 0 || tree.kid[n] >= 0 || state[n] !== 1 || tree.lev[n] >= tree.lev[c] || !beside(n)) continue;
            const a = mid(c),
              b = mid(n);
            if (tree.far[c] + tree.far[n] > 1.001 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])) continue;
            if (agree(side(c), side(n)) < -0.25 && skin.hits(...a, ...b)) thin.add(key2(c, n));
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
    /* Gaps about one cell wide between two skins, and the bottoms of sharp valleys, are closed in outside flow. A single cell with a wall on both
       sides has nothing to hold the speed across it, and the flow solver slowly blows up there. In flow inside a part they are only counted. */
    let tight = 0;
    for (const c of leaf) {
      if (state[c] !== 1 || !near(c)) continue;
      const q = toward(c),
        p = mid(c),
        l = 1.5 * um * (R >> tree.lev[c]) - q[3];
      const e = 0.1 * um; // start clear of a sheet that the centre itself lies on
      if (!skin.hits(p[0] - e * q[0], p[1] - e * q[1], p[2] - e * q[2], p[0] - l * q[0], p[1] - l * q[1], p[2] - l * q[2])) continue;
      tight++;
      if (ext3) state[c] = 2;
    }
    // smaller cells across a side stand for that side when none of them is of the same kind; one of them speaks for all
    const facing = (n, d, kind) => {
      let q = n;
      for (let i = 0; i < 8; i++)
        if (((i >> (d >> 1)) & 1) === (d & 1 ? 0 : 1)) {
          q = tree.kid[n] + i;
          if (tree.kid[q] >= 0 || state[q] === kind) return -1;
        }
      return q;
    };
    for (let it = 0; it < 6; it++) {
      let ch = 0;
      for (const c of leaf) {
        if (!near(c)) continue;
        let a = 0;
        const other = [0, 0, 0, 0, 0, 0],
          blocked = [0, 0, 0, 0, 0, 0];
        for (let d = 0; d < 6; d++) {
          let n = tree.over(c, d);
          if (n >= 0 && tree.kid[n] >= 0) n = facing(n, d, state[c]);
          if (n >= 0 && tree.kid[n] < 0 && (state[n] !== state[c] || (state[c] === 1 && walled(c, n)))) {
            a++;
            blocked[d] = 1;
            if (state[n] !== state[c]) other[d] = 1;
          }
        }
        let turn = a >= (state[c] === 1 ? 4 : it ? 6 : 5) || (ext3 && state[c] === 1 && it < 5 && [0, 2, 4].some(d => blocked[d] && blocked[d + 1]));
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
          if (E && q >= 0 && tree.kid[q] >= 0)
            for (let i = 0; i < 8; i++) if (((i >> (d >> 1)) & 1) === (d & 1 ? 0 : 1) && state[tree.kid[q] + i] === 2) w++;
        }
      }
      const N = Math.max(0, Math.round(o.layers || 0)),
        all = n + N * w;
      return { cells: all, base: n, wall: w, size: hm * base, seconds: ((now() - T0) / 1000) * (N ? 3.2 : 2.2), over: all > o.max };
    }
    /* points, faces and cells */
    tell('Building cells');
    /* A cell with a single way in carries no flow, but nothing holds the speed in it either, and a run can blow up from there. In outside flow such
       pockets are filled, one after the other where they lie behind each other. */
    const fill1 = () => {
      let list = leaf;
      while (list.length) {
        const next = [];
        for (const c of list) {
          if (state[c] !== 1 || !near(c)) continue;
          let open = 0;
          const by = [];
          for (let d = 0; d < 6; d++) {
            const q = tree.over(c, d);
            if (q >= 0 && tree.kid[q] >= 0 && facing(q, d, 1) >= 0) continue;
            if (q >= 0 && tree.kid[q] < 0 && (state[q] !== 1 || walled(c, q))) continue;
            open++;
            if (q >= 0 && tree.kid[q] < 0) by.push(q);
          }
          if (open > 1) continue;
          state[c] = 2;
          for (const q of by) next.push(q);
        }
        list = next;
      }
    };
    let M;
    for (let pass = 0; ; pass++) {
      if (ext3) fill1();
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
      // smaller cells across side d of cell c, whose node there is n
      const across = (n, d) => {
        const q = [];
        for (let i = 0; i < 8; i++) if (((i >> (d >> 1)) & 1) === (d & 1 ? 0 : 1)) q.push(tree.kid[n] + i);
        return q;
      };
      // where only some of them are solid, their corners are points of the mesh too
      if (E)
        for (const c of cells)
          for (let d = 0; d < 6; d++) {
            const n = tree.over(c, d);
            if (n < 0 || tree.kid[n] < 0) continue;
            const dry = across(n, d).filter(q => cid[q] < 0);
            if (dry.length && dry.length < 4) for (const q of dry) for (const i of FACE[d ^ 1]) node(...co(q, i));
          }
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
            const Q = across(n, d);
            // a wall of the cell's own size where nothing on the other side is fluid
            if (Q.every(q => cid[q] < 0)) face(c, d, a, -1, 7);
            else for (const q of Q) if (cid[q] < 0 || walled(c, q)) face(q, d ^ 1, a, -1, 7);
            continue;
          }
          const b = cid[n];
          if (b < 0) face(c, d, a, -1, 7);
          else if (walled(c, n)) face(c, d, a, -1, 7);
          else if (tree.lev[n] < tree.lev[c] || d & 1) face(c, d, a, b, 0);
        }
      }
      const m = {
          P: P.out(),
          fN: fN.out(),
          fO: fO.out(),
          ow: ow.out(),
          ne: ne.out(),
          kd: kd.out(),
          nc: cells.length,
          cells,
          fix: [],
          size: Float32Array.from(cells, c => hm * (R >> tree.lev[c])),
        },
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
    const cutPairs = thin.size;
    // the cells are made: what found them is let go before the memory is needed again
    for (const k of ['kid', 'lev', 'X', 'Y', 'Z', 'far']) tree[k] = null;
    for (const m of [face, out, thin]) m.clear();
    leaf.length = 0;
    M.cells = null;
    return finish(M, S, {
      o,
      u,
      lo,
      K,
      h: hm * base,
      graded: E > 0,
      uneven,
      edges: sizes.edges,
      symmetric,
      mirror,
      sgn,
      axis,
      ds,
      ua,
      ext3,
      tell,
      lap,
      log,
      extra,
      thin: cutPairs,
      tight,
      T0,
      parts,
    });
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
      // a slab scores as well as a cube on mn S / V, so its thickness counts against the size of the cell too: a flat cell between two large ones
      // makes the same trouble in the solver as a very thin layer
      return V > 0 ? Math.min((mn * S) / V, mn / (0.18 * M.size[c])) : -1;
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
    band(set, rings, fixed) {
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
          if (!set[v] && !(fixed && fixed[v])) free.push(v);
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
    refresh() {
      for (let f = 0; f < this.nf; f++) this.geom(f);
      for (let c = 0; c < this.M.nc; c++) this.center(c);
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
    push(set, D, o) {
      const T = this.begin(set, D, o);
      this.run(T);
      return T.sc;
    }
    // everything a move needs that stays the same while it is worked out
    begin(set, D, { rings = 3, tie = null, also = null, least = 0, tol = 0.12, cos = 0.22, again = false, fixed = null, even = 1.7 } = {}) {
      const { M, np, nf, ar } = this,
        { fN, fO, ne } = M,
        B = this.band(set, rings, fixed),
        s0 = new Float32Array(M.nc),
        l0 = new Float32Array(nf).fill(-2),
        a0 = new Float32Array(nf),
        p0 = new Int32Array(np + 1);
      this.P0 = M.P.slice(); // the checks look at both ends of the move
      // a cell may not get much worse than it started
      for (const c of B.cells) s0[c] = Math.min(tol, (again ? 1 : 0.6) * this.shape(c));
      for (const f of B.faces) {
        if (ne[f] >= 0) l0[f] = Math.min(cos, (again ? 1 : 0.7) * this.lean(f));
        a0[f] = 0.03 * ar[f];
        for (let k = fO[f]; k < fO[f + 1]; k++) p0[fN[k]]++;
      }
      // the faces at every point
      for (let v = 0, n = 0; v <= np; v++) p0[v] = n += p0[v];
      const pf = new Int32Array(p0[np]);
      for (const f of B.faces) for (let k = fO[f]; k < fO[f + 1]; k++) pf[--p0[fN[k]]] = f;
      return {
        ...{ set, D, B, s0, l0, a0, p0, pf, tie, also, least, again, fixed, even, reach: rings + 2 },
        P0: this.P0,
        sc: new Float32Array(np).fill(1), // how much of its move each point gets
        used: new Float32Array(np).fill(1), // the same when X was last worked out
        X: new Float64Array(3 * np),
        marked: B.pts.filter(v => set[v]),
        mark: new Uint8Array(np),
        loc: new Int32Array(np).fill(-1),
        fp: new Uint8Array(np),
        held: new Uint8Array(np),
        ff: new Uint8Array(nf),
        fc: new Uint8Array(M.nc),
        badC: new Uint8Array(M.nc),
        badF: new Uint8Array(nf),
        failC: [],
        failF: [],
        next: [], // points whose share changed since then
        trail: [], // points that moved since the last look at the mesh; all: every one of them did
        went: new Uint8Array(np),
        all: true,
        fresh: true,
        eps: 1e-6 * M.size.reduce((m, q) => Math.min(m, q), 1e300),
        rounds: 0,
      };
    }
    /* Move the marked points by D, let nearby points follow smoothly, and hold back wherever a cell would be damaged.
     tie(v, X, at) keeps a point on a plane; also(X, sc, hit, drop, changed) may name more points to hold back; `least` drops tiny leftovers to zero.
     After the first look only the points whose share changed, those that follow them, and the faces and cells there are worked out again. How the
     points follow is linear in the move, so a change is carried inward by itself and added. A second run goes on from where the last one ended. */
    run(T) {
      const { M, ar, c0, cl } = this,
        { fN, fO, ow, ne, P } = M,
        { set, D, B, sc, used, X, P0, s0, l0, a0, p0, pf, tie, also, again, fixed, even, marked, mark, loc, fp, ff, fc, badC, badF } = T,
        { ring, root, ls, l0: la, l1: lb } = B,
        np = this.np,
        rings = T.reach - 2,
        fade = r => Math.max(0, 1 - r / (rings + 1.5)),
        stop = again ? 8 : 26, // after this many rounds whatever still fails stays where it was
        floor = typeof T.least === 'number' ? () => T.least : v => T.least[v];
      const held = T.held.fill(0);
      let mk = [];
      const hit = v => {
          if (!mark[v]) mk.push(v);
          mark[v] = 1;
        },
        drop = v => {
          sc[v] = 0;
          T.next.push(v);
        },
        looks = (cells, faces) => {
          const C = T.failC.length,
            F = T.failF.length;
          for (const c of cells) {
            const b = this.shape(c) < s0[c] ? 1 : 0;
            if (b && !badC[c]) T.failC.push(c);
            badC[c] = b;
          }
          for (const f of faces) {
            const b = ar[f] < a0[f] || (ne[f] >= 0 && l0[f] > -2 && this.lean(f) < l0[f]) ? 1 : 0;
            if (b && !badF[f]) T.failF.push(f);
            badF[f] = b;
          }
          if (C) T.failC = T.failC.filter(c => badC[c]);
          if (F) T.failF = T.failF.filter(f => badF[f]);
        };
      for (let it = 0; it < 48; it++) {
        T.rounds = it + 1;
        const changed = [],
          loose = [];
        for (const v of T.next)
          if (sc[v] !== used[v] && !fp[v]) {
            fp[v] = 1;
            (set[v] ? changed : loose).push(v);
          }
        for (const v of changed) fp[v] = 0;
        for (const v of loose) fp[v] = 0;
        T.next = [];
        let dirty = changed;
        if (T.fresh || changed.length > 0.25 * marked.length) {
          dirty = null;
          T.fresh = false;
          T.all = true;
          for (const v of marked) for (let d = 0; d < 3; d++) X[3 * v + d] = sc[v] * D[3 * v + d];
          // first guess: carry the wall's movement inward, fading with distance; then smooth it
          for (const v of B.free) {
            let x = 0,
              y = 0,
              z = 0,
              n = 0;
            const r = ring[v];
            for (let k = la[v]; k < lb[v]; k++) {
              const w = ls[k];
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
            if (tie) tie(v, X, 3 * v);
          }
          for (let s = 0; s < 4; s++)
            for (const v of B.free) {
              let x = 0,
                y = 0,
                z = 0;
              const a = la[v],
                b = lb[v];
              for (let k = a; k < b; k++) {
                const w = 3 * ls[k];
                x += X[w];
                y += X[w + 1];
                z += X[w + 2];
              }
              const q = 0.5 / (b - a || 1);
              X[3 * v] = 0.5 * X[3 * v] + x * q;
              X[3 * v + 1] = 0.5 * X[3 * v + 1] + y * q;
              X[3 * v + 2] = 0.5 * X[3 * v + 2] + z * q;
              if (tie) tie(v, X, 3 * v);
            }
          for (const v of B.pts) {
            used[v] = sc[v];
            for (let d = 0; d < 3; d++) P[3 * v + d] = P0[3 * v + d] + (set[v] ? 1 : sc[v]) * X[3 * v + d];
          }
          for (const f of B.faces) this.geom(f);
          for (const c of B.cells) this.center(c);
          looks(B.cells, B.faces);
        } else if (changed.length || loose.length) {
          // the same for the change alone, over the points it reaches
          const near = [];
          let cur = changed;
          for (let r = 0; r < T.reach && cur.length; r++) {
            const nx = [];
            for (const v of cur)
              for (let k = la[v]; k < lb[v]; k++) {
                const w = ls[k];
                if (!fp[w] && !set[w] && ring[w] && ring[w] < 250 && !(fixed && fixed[w])) {
                  fp[w] = 1;
                  nx.push(w);
                }
              }
            for (const v of nx) near.push(v);
            cur = nx;
          }
          for (const v of near) fp[v] = 0;
          const key = Float64Array.from(near, v => ring[v] * np + v).sort(),
            nc = changed.length,
            n1 = nc + key.length,
            at = new Int32Array(n1),
            dX = new Float64Array(3 * n1);
          changed.forEach((v, i) => {
            at[i] = v;
            for (let d = 0; d < 3; d++) {
              const x = sc[v] * D[3 * v + d];
              dX[3 * i + d] = x - X[3 * v + d];
              X[3 * v + d] = x;
            }
          });
          for (let i = nc; i < n1; i++) at[i] = key[i - nc] % np;
          for (let i = 0; i < n1; i++) loc[at[i]] = i;
          for (let i = nc; i < n1; i++) {
            const v = at[i],
              r = ring[v];
            let x = 0,
              y = 0,
              z = 0,
              n = 0;
            for (let k = la[v]; k < lb[v]; k++) {
              const w = ls[k];
              if (ring[w] >= r) continue;
              n++;
              const j = 3 * loc[w];
              if (j < 0) continue;
              x += dX[j];
              y += dX[j + 1];
              z += dX[j + 2];
            }
            const q = n ? fade(r) / (fade(r - 1) || 1) / n : 0;
            dX[3 * i] = x * q;
            dX[3 * i + 1] = y * q;
            dX[3 * i + 2] = z * q;
            if (tie) tie(v, dX, 3 * i);
          }
          for (let s = 0; s < 4; s++)
            for (let i = nc; i < n1; i++) {
              const v = at[i],
                a = la[v],
                b = lb[v];
              let x = 0,
                y = 0,
                z = 0;
              for (let k = a; k < b; k++) {
                const j = 3 * loc[ls[k]];
                if (j < 0) continue;
                x += dX[j];
                y += dX[j + 1];
                z += dX[j + 2];
              }
              const q = 0.5 / (b - a || 1);
              dX[3 * i] = 0.5 * dX[3 * i] + x * q;
              dX[3 * i + 1] = 0.5 * dX[3 * i + 1] + y * q;
              dX[3 * i + 2] = 0.5 * dX[3 * i + 2] + z * q;
              if (tie) tie(v, dX, 3 * i);
            }
          const act = [],
            faces = [],
            cells = [],
            sides = [],
            put = (v, sure) => {
              const o = 3 * v,
                k = set[v] ? 1 : sc[v],
                x = P0[o] + k * X[o],
                y = P0[o + 1] + k * X[o + 1],
                z = P0[o + 2] + k * X[o + 2];
              if (!sure && Math.abs(x - P[o]) + Math.abs(y - P[o + 1]) + Math.abs(z - P[o + 2]) < T.eps) return;
              P[o] = x;
              P[o + 1] = y;
              P[o + 2] = z;
              act.push(v);
            };
          for (let i = 0; i < n1; i++) {
            const v = at[i];
            if (i >= nc) for (let d = 0; d < 3; d++) X[3 * v + d] += dX[3 * i + d];
            const own = sc[v] !== used[v];
            used[v] = sc[v];
            put(v, own);
          }
          for (const v of loose)
            if (loc[v] < 0) {
              used[v] = sc[v];
              put(v, true);
            }
          for (let i = 0; i < n1; i++) loc[at[i]] = -1;
          for (const v of act) {
            if (!T.went[v]) {
              T.went[v] = 1;
              T.trail.push(v);
            }
            for (let k = p0[v]; k < p0[v + 1]; k++) {
              const f = pf[k];
              if (ff[f]) continue;
              ff[f] = 1;
              faces.push(f);
              this.geom(f);
            }
          }
          for (const f of faces) {
            ff[f] = 0;
            for (const c of [ow[f], ne[f]])
              if (c >= 0 && !fc[c]) {
                fc[c] = 1;
                cells.push(c);
                this.center(c);
              }
          }
          for (const c of cells) {
            fc[c] = 0;
            for (let k = c0[c]; k < c0[c + 1]; k++)
              if (!ff[cl[k]]) {
                ff[cl[k]] = 1;
                sides.push(cl[k]);
              }
          }
          for (const f of sides) ff[f] = 0;
          looks(cells, sides);
        }
        for (const v of mk) mark[v] = 0;
        mk = [];
        let n = 0;
        const cellPts = c => {
          n++;
          for (let k = c0[c]; k < c0[c + 1]; k++)
            for (let i = fO[cl[k]]; i < fO[cl[k] + 1]; i++) {
              const v = fN[i];
              if (root[v] >= 0) hit(root[v]);
              if (it > stop) hit(v);
            }
        };
        for (const c of T.failC) cellPts(c);
        for (const f of T.failF) {
          cellPts(ow[f]);
          if (ne[f] >= 0) cellPts(ne[f]);
        }
        const n2 = also ? also(X, sc, hit, drop, dirty) || 0 : 0;
        if (cad.trace) cad.trace('step', { it, cells: n, wall: n2, changed: dirty ? dirty.length : -1 });
        n += n2;
        if (!n && !T.next.length) break;
        if (it > stop + 4)
          for (const v of mk.slice())
            for (let k = la[v]; k < lb[v]; k++)
              if (!mark[ls[k]]) {
                mark[ls[k]] = 2;
                mk.push(ls[k]);
              }
        let less = [];
        for (const v of mk) {
          if (!(sc[v] > 0)) continue;
          // gently at first; it counts how often this very point was held back, so that one which joins late is not cut down at once
          const m = set[v] ? held[v]++ : it;
          sc[v] *= it >= stop ? 0 : again ? (m < 3 ? 0.8 : 0.5) : m < 8 ? 0.9 : m < 18 ? 0.75 : 0.5;
          if (set[v] && sc[v] < floor(v)) sc[v] = 0;
          T.next.push(v);
          if (set[v] && sc[v] > 0) less.push(v);
        }
        // neighbouring wall points should not differ too much
        if (it < stop)
          for (let s = 0; s < 12 && less.length; s++) {
            const more = [];
            for (const w of less)
              for (let k = la[w]; k < lb[w]; k++) {
                const v = ls[k];
                if (set[v] && sc[v] > even * sc[w]) {
                  sc[v] = even * sc[w];
                  T.next.push(v);
                  more.push(v);
                }
              }
            less = more;
          }
      }
      for (const v of mk) mark[v] = 0;
      this.stats = { rounds: T.rounds };
    }
  }
  const typeOf = n =>
    /inlet|inflow/i.test(n) ? 'velocity-inlet' : /outlet|outflow|exit/i.test(n) ? 'pressure-outlet' : /^sym/i.test(n) ? 'symmetry' : 'wall';

  /* ---------- snapping to the real surface, wall layers, and the finished mesh ---------- */
  function finish(M, S, c) {
    const { o, h, sgn, tell, lap } = c;
    if (o.flow === 'inside') for (let f = 0; f < M.kd.length; f++) if (M.kd[f] > 0) M.kd[f] = 7;
    let mv = new Mover(M);
    const notes = [];
    lap('links');
    const planes = new Uint8Array(mv.np);
    for (let f = 0; f < mv.nf; f++) {
      const k = M.kd[f];
      if (k > 0 && k < 7) for (let i = M.fO[f]; i < M.fO[f + 1]; i++) planes[M.fN[i]] |= 1 << ((k - 1) >> 1);
    }
    let reg = null,
      fit = null;
    tell('Fitting cells to the surface');
    // where fitting still damaged a cell, that spot goes back to the stepped surface
    const check = (lean = 0.02) => faults({ dim: 3, nodes: M.P, fOff: M.fO, fN: M.fN, owner: M.ow, neigh: M.ne, nf: M.ow.length, nc: M.nc }, lean);
    reg = new Int32Array(mv.nf).fill(-1);
    for (let turn = 0, near = null; ; turn++) {
      fit = snap(M, S, mv, planes, reg, { h, sgn, move: o.snap !== false, near, off: fit && fit.off });
      const pin = new Uint8Array(mv.np);
      for (let pass = 0; fit.moved && pass < 6; pass++) {
        const bad = check();
        if (!bad.length) break;
        if (cad.trace) cad.trace('damaged by fitting', bad.length);
        const more = new Uint8Array(mv.np);
        for (const c of bad)
          for (let k = mv.c0[c]; k < mv.c0[c + 1]; k++) for (let i = M.fO[mv.cl[k]]; i < M.fO[mv.cl[k] + 1]; i++) more[M.fN[i]] = 1;
        for (let r = 0; r <= pass; r++) mv.spread(more);
        for (let v = 0; v < mv.np; v++) if (more[v]) pin[v] = 1;
        fit = fit.redo(pin);
      }
      if (cad.trace) cad.trace('fitted', { M, mv, S });
      const flat = fit.moved && turn < 3 ? squashed(M, mv) : null;
      if (!flat) break;
      // cells of which the fit left next to nothing are taken out, and the ones behind them are fitted instead
      if (cad.trace)
        cad.trace(
          'squashed',
          flat.reduce((n, q) => n + q, 0),
        );
      near = new Uint8Array(mv.np);
      for (let c = 0; c < M.nc; c++)
        if (flat[c]) for (let k = mv.c0[c]; k < mv.c0[c + 1]; k++) for (let i = M.fO[mv.cl[k]]; i < M.fO[mv.cl[k] + 1]; i++) near[M.fN[i]] = 1;
      reg = leaveOut(M, flat, reg);
      mv = new Mover(M);
      mv.spread(near);
    }
    delete fit.redo;
    delete fit.off;
    if (fit.moved) {
      const skip = new Set(),
        was = { fN: M.fN, fO: M.fO, ow: M.ow, ne: M.ne, kd: M.kd },
        before = new Set(check());
      for (let pass = 0; pass < 4; pass++) {
        const r = joinWalls(M, mv, reg, skip);
        if (!r) break;
        Object.assign(M, r.faces);
        const bad = check().filter(c => !before.has(c));
        if (!bad.length) {
          reg = r.reg;
          mv = new Mover(M);
          break;
        }
        Object.assign(M, was);
        for (const c of bad) skip.add(c);
      }
    }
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
        if (a === c.mirror && !hiSide) return ['symmetry', 'symmetry'];
        if (a === c.ua)
          return hiSide
            ? ['top-side', 'symmetry']
            : o.floor
              ? c.symmetric
                ? ['symmetry', 'symmetry']
                : ['ground', 'wall']
              : ['bottom-side', 'symmetry'];
        return hiSide ? ['side-b', 'symmetry'] : ['side-a', 'symmetry'];
      };
    for (const d of c.ext3 ? [2 * c.axis + (c.ds > 0 ? 0 : 1), 2 * c.axis + (c.ds > 0 ? 1 : 0), 0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5])
      for (let f = 0; f < mv.nf; f++)
        if (M.kd[f] === d + 1) {
          zn[f] = zone(...sideName(d));
        }
    for (let f = 0; f < mv.nf; f++)
      if (M.kd[f] === 7) {
        let k = S.faceOf[reg[f]];
        if (S.loose[reg[f]]) {
          // a wrapped skin is one smooth piece, so each wall face takes the name of the skin it lies on
          S.skin.nearest(mv.C[3 * f], mv.C[3 * f + 1], mv.C[3 * f + 2]);
          k = S.named(S.skin.at);
        }
        const F = S.faces[k] || { name: 'skin' };
        zn[f] = zone(F.name, F.type || typeOf(F.name));
      }
    const N = Math.max(0, Math.min(40, Math.round(o.layers || 0))), // about 25 reach from y+ 1 to cells of a few centimetres on an airliner
      how = {
        N,
        h,
        ratio: Math.max(1, +o.ratio || 1.2),
        thick: Math.max(0.1, Math.min(1.5, +o.thick || 0.6)),
        first: Math.max(0, +o.first || 0),
        most: 0.65, // the whole stack, in wall cells: higher ones leave more bare wall than they are worth
        h,
        graded: c.graded,
      };
    const poor = new Set(N ? check(0.18) : []);
    const L = N ? layers(M, mv, zn, types, planes, how) : null;
    let lay = null,
      mesh;
    // the whole mesh, what is known about its layers, and the wall points behind its damaged cells; in a function of its own, so that all else goes
    const whole = pass => {
      let all = L && L.build();
      const x = pack(all || { P: M.P, fN: M.fN, fO: M.fO, ow: M.ow, ne: M.ne, zn, nc: M.nc }, names, types),
        l = all && { first: all.first, share: all.share, top: all.top, quick: all.quick, joined: all.joined },
        points = all && all.points;
      all = null; // its arrays are as large as the mesh
      // steep faces count as damage too, except where the fitted cells had them before
      const g = MR.geometry(x);
      let bad = l && pass < 4 ? faults(x, 0.18, g).filter(c => !poor.has(c)) : [];
      if (!bad.length) bad = faults(x, 0.02, g);
      return [bad.length && (L || o.snap !== false) ? null : x, l, l && bad.length ? points(bad) : bad];
    };
    // wall layers are dropped locally, only where they would damage a cell
    for (let pass = 0; ; pass++) {
      let bad = [];
      if (L) {
        tell(pass ? 'Checking wall layers, round ' + pass : 'Adding wall layers');
        L.move();
        lap('layers');
        // a round changes a few spots: look there first, and at the whole mesh once they are clean
        if (pass) bad = L.look(pass < 4 ? c => !poor.has(c) : null);
      }
      if (!bad.length) {
        if (!L) tell('Finishing');
        mesh = lay = null;
        [mesh, lay, bad] = whole(pass);
      }
      lap('check');
      if (!bad.length) break;
      if (cad.trace) cad.trace('damaged cells', bad.count || bad.length);
      /* The layers go only round the cells that stay damaged; where damage keeps coming back at the edge of such a bare patch, the patch grows, and
         round a new patch the stacks get lower, so that the cells above its edge are cut less deep. */
      if (L && pass < 24) {
        lay = mesh = null;
        let near = L.wider(bad, pass > 20 ? 8 : pass > 14 ? 3 : pass > 7 ? 2 : pass > 4 ? 1 : 0);
        L.bare(near);
        // only round the patches made in this round: changing the others would bring back damage that is already gone
        if (pass > 2)
          for (const q of [0.3, 0.42, 0.54]) {
            const was = new Set(near);
            near = L.wider(near, 1);
            L.lower(
              near.filter(v => !was.has(v)),
              q,
            );
          }
        continue;
      }
      if (N) {
        const again = cad.mesh(c.parts, { ...o, layers: 0 });
        again.notes.push('There are no wall layers on this mesh: they damaged some cells, so they were left out.');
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
    if (lay && lay.quick)
      notes.push(
        `Over the larger cells the layers grow faster than asked for, up to ${lay.quick.toFixed(2)} times each, so that the last one fits the cell above it. More layers would keep the growth lower.`,
      );
    if (lay && lay.joined > 0)
      notes.push(
        `Next to sharp corners and where the layers end, 2 to 16 of them were taken together, on ${lay.joined.toFixed(1)}% of the wall. The first cell is higher there.`,
      );
    if (lay && lay.top < 0.07)
      notes.push(
        `The topmost layer is about ${Math.round(1 / lay.top)} times thinner than the cells above it, which can make a run blow up. Use more layers, a larger growth rate or a higher first layer.`,
      );
    if (c.uneven) notes.push('The two sides of the middle plane differ, so half the part does not stand for the whole. Mesh the whole part.');
    if (+o.edges > 0 && !c.edges) notes.push('No sharp or strongly curved edges were found, so no cells were made smaller there.');
    if (c.extra) notes.push(`${plural(c.extra, 'separate space')} not connected to the main flow ${c.extra === 1 ? 'was' : 'were'} left out.`);
    if (c.thin > 0.01 * M.kd.reduce((n, k) => n + (k === 7), 0))
      notes.push('Some walls are thinner than a cell; they are kept as walls with fluid on both sides.');
    const share = c.tight / (fit.points || 1e9);
    if (c.ext3 && c.tight > 20)
      notes.push('Gaps narrower than about one and a half cells were filled in. Use more cells across the part to keep them open.');
    if (!c.ext3 && share > 0.02)
      notes.push('Parts of the passage are only about one cell wide, where the flow cannot be worked out well. Use more cells across the part.');
    if (!c.ext3 && !mesh.zones.some(z => /inlet/.test(z.type)))
      notes.push('No face is named as an inlet yet. Name one face inlet and one outlet, or set them under Boundary Conditions.');
    if (L && !lay) notes.push('There are no wall layers on this mesh: they damaged some cells, so they were left out.');
    lap('order');
    mesh.notes = notes;
    mesh.fit = { ...fit, layers: lay ? { first: lay.first, share: lay.share, joined: lay.joined } : null };
    mesh.log = { ...c.log, total: Math.round(now() - c.T0) };
    mesh.surface = h;
    return mesh;
  }
  /* Cells at the wall that kept less than a twelfth of their volume when they were fitted: slivers between the skin and large neighbours, which can
     make a run blow up. Null when there are none. */
  function squashed(M, mv) {
    const out = new Uint8Array(M.nc);
    let n = 0;
    for (let c = 0; c < M.nc; c++) {
      let wall = false,
        V = 0;
      for (let k = mv.c0[c]; k < mv.c0[c + 1]; k++) {
        const f = mv.cl[k],
          s = M.ow[f] === c ? 1 : -1;
        if (M.kd[f] === 7 && M.ne[f] < 0) wall = true;
        for (let d = 0; d < 3; d++) V += s * mv.A[3 * f + d] * (mv.C[3 * f + d] - mv.cc[3 * c + d]);
      }
      if (wall && V < 0.25 * M.size[c] ** 3) n += out[c] = 1;
    }
    return n ? out : null;
  }
  // the mesh without some of its cells: their open sides become wall, still without a face of the part in `reg`
  function leaveOut(M, off, reg) {
    const { fN, fO, ow, ne, kd } = M,
      to = new Int32Array(M.nc).fill(-1),
      N = [],
      O = [0],
      W = [],
      E = [],
      K = [],
      G = [];
    let nc = 0;
    for (let c = 0; c < M.nc; c++) if (!off[c]) to[c] = nc++;
    for (let f = 0; f < ow.length; f++) {
      const a = to[ow[f]],
        b = ne[f] < 0 ? -1 : to[ne[f]];
      if (a < 0 && b < 0) continue;
      for (let k = fO[f]; k < fO[f + 1]; k++) N.push(fN[k]);
      O.push(N.length);
      W.push(a < 0 ? b : a);
      E.push(a < 0 ? -1 : b);
      const open = ne[f] >= 0 && (a < 0 || b < 0);
      K.push(open ? 7 : kd[f]);
      G.push(open ? -1 : reg[f]);
    }
    const size = M.size.filter((q, c) => !off[c]);
    Object.assign(M, {
      fN: Int32Array.from(N),
      fO: Int32Array.from(O),
      ow: Int32Array.from(W),
      ne: Int32Array.from(E),
      kd: kd.constructor.from(K),
      nc,
      size,
    });
    return Int32Array.from(G);
  }
  /* A cell that meets one smooth piece of skin with two or three of its faces gets a single wall face there: once fitted, they lie nearly in one plane,
     and slivers among them would make sliver cells in the wall layers. */
  function joinWalls(M, mv, reg, skip) {
    const { fN, fO, ow, ne, kd } = M,
      { A, ar } = mv,
      gone = new Uint8Array(mv.nf),
      made = new Map();
    // outline of a few faces: the sides they share cancel; null when what is left is not one simple loop
    const ring = L => {
      const next = new Map(),
        sides = new Set();
      for (const f of L)
        for (let k = fO[f]; k < fO[f + 1]; k++) {
          const a = fN[k],
            b = fN[k + 1 < fO[f + 1] ? k + 1 : fO[f]];
          if (!sides.delete(b * mv.np + a)) sides.add(a * mv.np + b);
        }
      for (const q of sides) {
        const a = Math.floor(q / mv.np);
        if (next.has(a)) return null;
        next.set(a, q % mv.np);
      }
      const s = next.keys().next().value,
        out = [];
      let v = s;
      do {
        if (v === undefined || out.length > next.size) return null;
        out.push(v);
        v = next.get(v);
      } while (v !== s);
      return out.length === next.size && out.length > 2 ? out : null;
    };
    for (let c = 0; c < M.nc; c++) {
      let L = null;
      for (let k = mv.c0[c]; k < mv.c0[c + 1]; k++) if (kd[mv.cl[k]] === 7 && ne[mv.cl[k]] < 0) (L = L || []).push(mv.cl[k]);
      if (!L || L.length < 2 || skip.has(c)) continue;
      while (L.length > 1) {
        L.sort((a, b) => ar[b] - ar[a]); // the largest first, so that the others go by it
        const group = [L.shift()];
        let n = [A[3 * group[0]], A[3 * group[0] + 1], A[3 * group[0] + 2]],
          loop = null;
        for (let i = 0; i < L.length; i++) {
          const g = L[i],
            l = Math.hypot(...n);
          // two faces of the part may meet smoothly inside one cell: that cell goes with the first of them
          const c = (A[3 * g] * n[0] + A[3 * g + 1] * n[1] + A[3 * g + 2] * n[2]) / (ar[g] * l || 1);
          // a small one may also have folded over while it was fitted: it lies on the skin but looks the other way, and only the outline of both is right
          if (c < (reg[g] === reg[group[0]] ? 0.7 : 0.9) && !(c < -0.7 && ar[g] < 0.35 * l)) continue;
          const q = ring([...group, g]);
          if (!q) continue;
          loop = q;
          group.push(g);
          L.splice(i, 1);
          n = n.map((v, d) => v + A[3 * g + d]);
          i = -1;
        }
        if (!loop) continue;
        made.set(group[0], loop);
        for (const g of group.slice(1)) gone[g] = 1;
      }
    }
    if (!made.size) return null;
    const N = new Grow(Int32Array, fN.length),
      O = new Grow(Int32Array, fO.length),
      keep = [];
    O.push(0);
    for (let f = 0; f < mv.nf; f++) {
      if (gone[f]) continue;
      keep.push(f);
      const q = made.get(f);
      if (q) for (const v of q) N.push(v);
      else for (let k = fO[f]; k < fO[f + 1]; k++) N.push(fN[k]);
      O.push(N.n);
    }
    return {
      faces: {
        fN: N.out(),
        fO: O.out(),
        ow: Int32Array.from(keep, f => ow[f]),
        ne: Int32Array.from(keep, f => ne[f]),
        kd: Int8Array.from(keep, f => kd[f]),
      },
      reg: Int32Array.from(keep, f => reg[f]),
    };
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
      nodes: P.end(),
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
  function faults(mesh, lean, g = MR.geometry(mesh)) {
    const { nf, nc, owner, neigh } = mesh,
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
  function snap(M, S, mv, planes, reg, { h, sgn, move, near = null, off = null }) {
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
    // the smallest cell at every wall point: h everywhere, unless some faces have finer ones
    const own = new Float64Array(wp.length).fill(1e300);
    for (const f of wf) for (let k = fO[f]; k < fO[f + 1]; k++) own[id[fN[k]]] = Math.min(own[id[fN[k]]], M.size[M.ow[f]]);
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
    // `near`: only these points are fitted, the others are in their places already, and so are the faces between them
    const wn = near ? wf.filter(f => reg[f] < 0 || fN.subarray(fO[f], fO[f + 1]).some(v => near[v])) : wf;
    const assign = () => {
      for (const f of wn) {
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
        for (const f of wn) {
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
          if (S.skin.at >= 0 && d1 < d0 + 0.6 * M.size[M.ow[f]]) {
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
      // the rim of a sheet without thickness: walls that look opposite ways meet here, and the point belongs on the free edge
      if (S.open && L.length === 1)
        for (let k = w0[i]; k < w0[i + 1] && kind[i] < 2; k++)
          for (let l = w0[i]; l < k; l++) {
            const f = wl[k],
              g = wl[l],
              dot = mv.A[3 * f] * mv.A[3 * g] + mv.A[3 * f + 1] * mv.A[3 * g + 1] + mv.A[3 * f + 2] * mv.A[3 * g + 2];
            if (dot < -0.5 * mv.ar[f] * mv.ar[g]) kind[i] = 2;
          }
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
                if (d < 1.5 * own[i] && [0, 1, 2].every(k => c.f.has(R[3 * i + k]))) want.push([d, i, c]);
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
      onEdge = (a, b, i, x, y, z) => {
        if (!S.edges) return -1;
        const pr = S.pairs,
          d = S.edges.nearest(x, y, z, 2.25 * own[i] ** 2, t => (pr[2 * t] === a && pr[2 * t + 1] === b) || (pr[2 * t] === b && pr[2 * t + 1] === a));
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
    T.set(Q);
    for (let it = 0; it < rounds; it++) {
      const w = it < rounds - 1 ? 0.65 : 0;
      for (const f of wn) {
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
        if (near && !near[wp[i]]) continue;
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
          if (onEdge(a, b, i, ...p) >= 0) {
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
            if (done && Math.hypot(p[0] - P[v], p[1] - P[v + 1], p[2] - P[v + 2]) > 1.7 * own[i]) {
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
      let shifted = 0;
      for (const [a, b, l] of pairs) {
        const i = id[a],
          j = id[b];
        if (gapOf(Q, i, j) > 0.3 * l) continue;
        const m = spot.has(i) || (kind[i] > kind[j] && !spot.has(j)) ? j : i;
        if (spot.has(m) || (near && !near[wp[m]])) continue;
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
        shifted++;
      }
      if (!shifted) break;
    }
    const crowded = (X, sc, hit) => {
      let n = 0;
      for (const [a, b, l] of pairs)
        if (gapOf(P, a, b) < 0.15 * l && (sc[a] > 0 || sc[b] > 0)) {
          hit(a);
          hit(b);
          n++;
        }
      return n;
    };
    const D = new Float64Array(3 * np),
      start = P.slice(),
      left = i => Math.hypot(Q[3 * i] - P[3 * wp[i]], Q[3 * i + 1] - P[3 * wp[i] + 1], Q[3 * i + 2] - P[3 * wp[i] + 2]);
    // move the wall points to their places; pinned ones stay where the stepped surface has them
    const go = pin => {
      if (pin) {
        P.set(start);
        mv.refresh();
        for (let i = 0; i < nw; i++) if (pin[wp[i]]) for (let d = 0; d < 3; d++) Q[3 * i + d] = P[3 * wp[i] + d];
      }
      const away = new Uint8Array(np),
        some = near ? wp.reduce((n, v) => n + near[v], 0) : nw;
      let on = 0,
        worst = 0,
        tries = 0;
      // points held back the first time get another try from the new positions, while that still helps; the ones in place stay put
      for (let pass = 0; pass < 4; pass++) {
        const set = new Uint8Array(np),
          fixed = pass ? new Uint8Array(np) : null,
          tie = (v, X, o) => {
            const m = planes[v];
            if (m) for (let d = 0; d < 3; d++) if (m & (1 << d)) X[o + d] = 0;
          };
        for (let i = 0; i < nw; i++) {
          if (near && !near[wp[i]]) continue;
          if (pass && left(i) < 0.02 * own[i]) {
            fixed[wp[i]] = 1;
            continue;
          }
          set[wp[i]] = 1;
          for (let d = 0; d < 3; d++) D[3 * wp[i] + d] = Q[3 * i + d] - P[3 * wp[i] + d];
        }
        mv.push(set, D, { rings: 3, tie, also: crowded, again: pass > 0, fixed });
        tries += mv.stats.rounds;
        const was = on;
        on = worst = 0;
        for (let i = 0; i < nw; i++) {
          const d = left(i);
          away[wp[i]] = d < 0.02 * own[i] && !(pin && pin[wp[i]]) ? 0 : 1;
          if (near && !near[wp[i]]) away[wp[i]] = off[wp[i]];
          if (!away[wp[i]]) on++;
          worst = Math.max(worst, d / own[i]);
        }
        if (cad.trace) cad.trace('on the surface', (100 * on) / nw);
        if (on > nw - 0.002 * some || (pass && on - was < 0.005 * some)) break;
      }
      assign();
      return { moved: true, pct: (100 * on) / nw, worst, points: nw, rounds: tries, off: away, redo: go };
    };
    return go(null);
  }
  /* Wall layers: made once, then worked out in rounds that go on from each other.
     move() works out how far every wall point can go; look() checks the cells round what moved since the last check; build() makes the whole mesh;
     bare() and lower() take the layers away, or make them lower, at some wall points. */
  function layers(M, mv, zn, types, planes, { N, ratio, thick, first: h1, most, h, graded }) {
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
    const tie = (v, X, o) => {
      const L = slide.get(v);
      if (L)
        for (const e of L) {
          const d = X[o] * e[0] + X[o + 1] * e[1] + X[o + 2] * e[2];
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
    const pile = r => (Math.abs(r - 1) < 1e-6 ? N : (r ** N - 1) / (r - 1)), // the whole stack in first layers
      part0 = (r, k) => (k >= N ? 1 : Math.abs(r - 1) < 1e-6 ? k / N : (r ** k - 1) / (r ** N - 1)),
      share0 = Array.from({ length: N + 1 }, (_, k) => part0(ratio, k)),
      /* Where cells differ in size along the wall, the first layer keeps its height in metres: a stack that has to be lower than asked for grows more
         slowly instead, a higher one faster. Elsewhere all stacks grow alike. The stacks come from a table, from no growth at all to 2.5 times a layer.
         With very thin first layers the faster growth sets in bit by bit: were the first few layers thicker on one side of a cell than on the other,
         their centres would shift sideways by more than their height. */
      TAB = 600,
      grow = graded && h1 ? new Float32Array(np) : null,
      late = h1 < 0.003 * h ? 2 : 1,
      tab = grow ? new Float64Array((TAB + 1) * (N + 1)) : null, // share of the stack below each level
      high = new Float64Array(TAB + 1), // the whole stack in first layers
      fast = new Float64Array(TAB + 1), // growth of its last layer
      frac = grow
        ? (v, k) => {
            const i = Math.min(TAB - 1, Math.floor(grow[v])),
              t = grow[v] - i,
              o = i * (N + 1) + k;
            return (1 - t) * tab[o] + t * tab[o + N + 1];
          }
        : (v, k) => share0[k];
    if (grow)
      for (let i = 0; i <= TAB; i++) {
        const lo = -Math.log(ratio),
          e = lo + ((Math.log(2.5 / ratio) - lo) * i) / TAB,
          p = e > 0 ? late : 1,
          up = k => Math.exp(k * Math.log(ratio) + (e * k ** p) / Math.max(1, N - 1) ** (p - 1)),
          o = i * (N + 1);
        for (let k = 0; k < N; k++) tab[o + k + 1] = tab[o + k] + up(k);
        high[i] = tab[o + N];
        fast[i] = N > 1 ? up(N - 1) / up(N - 2) : 1;
        for (let k = 1; k <= N; k++) tab[o + k] /= high[i];
      }
    /* No layers on slivers of wall. The thin cells on one touch a large neighbour through next to nothing, yet the solver's least-squares slopes
       count them as much as any other neighbour; their pressure then drives the large cell, and the run blows up from there. */
    for (const f of wf) {
      let round = 0;
      const n = fO[f + 1] - fO[f],
        s = M.size[ow[f]];
      for (let k = 0; k < n; k++) {
        const a = 3 * fN[fO[f] + k],
          b = 3 * fN[fO[f] + ((k + 1) % n)];
        round += Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]);
      }
      if (ar[f] < 0.15 * s * s || 4 * ar[f] < 0.35 * s * round) for (let k = fO[f]; k < fO[f + 1]; k++) touch[fN[k]] = 1;
    }
    const D = new Float64Array(3 * np),
      all = h1 * pile(ratio), // whole thickness when the first height is given
      want = new Float64Array(np),
      span = new Float32Array(np), // the size a stack is measured by, over how far the point leans
      tilt = new Float32Array(np);
    let quick = ratio, // the fastest growth used, and the thinnest top layer over the cell above it, where the growth asked for would not do
      low = 1;
    for (const [v, L] of at) {
      if (touch[v]) continue;
      let n = [0, 0, 0],
        s = 0,
        sum = 0;
      for (const f of L) {
        for (let d = 0; d < 3; d++) n[d] -= A[3 * f + d] / ar[f];
        s += ar[f] * Math.min(Math.sqrt(ar[f]), M.size[ow[f]]);
        sum += ar[f];
      }
      s /= sum; // mostly the size of the larger faces: one small face among them must not pinch the layer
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
      const S1 = slide.get(v);
      if (S1) {
        for (const e of S1) {
          const d = n[0] * e[0] + n[1] * e[1] + n[2] * e[2];
          n = n.map((x, i) => x - d * e[i]);
        }
        n = unit(n);
      }
      const [m] = least();
      span[v] = s / Math.max(m, 0.5);
      want[v] = m > 0.18 ? Math.min(h1 ? all / Math.max(m, 0.5) : thick * span[v], most * span[v]) : 0;
      tilt[v] = Math.max(m, 0.5);
      // over large cells a stack made for small ones ends far below their size, and a run blows up there: it grows faster instead, at most twofold
      if (grow && N > 1 && want[v] > 0 && h1 * ratio ** (N - 1) < 0.09 * s) {
        const r = Math.min(2, ((0.09 * s) / h1) ** (1 / (N - 1)));
        if (r > ratio) want[v] = Math.min(Math.max(want[v], (h1 * pile(r)) / tilt[v]), most * span[v]);
        if (r >= 2 && h1 * r ** (N - 1) < 0.05 * s) low = Math.min(low, (h1 * r ** (N - 1)) / s);
      }
      for (let d = 0; d < 3; d++) D[3 * v + d] = n[d];
    }
    // from small cells to large ones the stacks get higher bit by bit, not at once
    if (graded) {
      let L = [...at.keys()].filter(v => want[v] > 0);
      for (let it = 0; it < 60 && L.length; it++) {
        const more = new Set();
        for (const v of L)
          for (const f of at.get(v)) {
            const n = fO[f + 1] - fO[f],
              k = fN.subarray(fO[f], fO[f + 1]).indexOf(v);
            for (const w of [fN[fO[f] + ((k + 1) % n)], fN[fO[f] + ((k + n - 1) % n)]]) {
              if (!(want[w] > 0)) continue;
              const top = want[v] * tilt[v] + 0.2 * Math.hypot(P[3 * v] - P[3 * w], P[3 * v + 1] - P[3 * w + 1], P[3 * v + 2] - P[3 * w + 2]);
              if (want[w] * tilt[w] > 1.001 * top) {
                want[w] = top / tilt[w];
                more.add(w);
              }
            }
          }
        L = [...more];
      }
    }
    for (const v of at.keys()) {
      if (grow && want[v] > 0) {
        const t = (want[v] * tilt[v]) / h1; // the stack there, in first layers
        let a = 0,
          b = TAB;
        while (b - a > 1) {
          const m = (a + b) >> 1;
          if (high[m] < t) a = m;
          else b = m;
        }
        // between two rows the stack is mixed by shares: this keeps the first layer at its height
        const q = Math.max(0, Math.min(1, (1 / t - 1 / high[a]) / (1 / high[b] - 1 / high[a])));
        grow[v] = a + q;
        quick = Math.max(quick, (1 - q) * fast[a] + q * fast[b]);
      }
      for (let d = 0; d < 3; d++) D[3 * v + d] *= want[v];
    }
    if (cad.trace)
      cad.trace('layer points', {
        all: at.size,
        touching: [...at.keys()].filter(v => touch[v]).length,
        moving: [...at.keys()].filter(v => want[v] > 0).length,
      });
    const asked = (Math.min(h1 ? all / h : thick, most) || 0) * (1 - share0[N - 1]); // the topmost layer as asked for, in surface cells
    /* A wall face's layer must not fold over. Where only some of its points move, the layer thins out to nothing.
       The first and last cell on each face are measured the way the solver does it: every side has to look away from the middle. */
    const poly3 = new Float64Array(3 * 64),
      side = new Float64Array(6 * 66),
      moves = v => want[v] > 0,
      // the part of the stack on a face between two of its levels, when it has q of its height
      stands = (f, X, l0, l1, q) => {
        const a = fO[f],
          n = fO[f + 1] - a,
          B = mv.P0;
        let m = 0,
          thickness = 0;
        const put = (i, v, l) => {
          const t = q * frac(v, l);
          poly3[3 * i] = B[3 * v] + t * X[3 * v];
          poly3[3 * i + 1] = B[3 * v + 1] + t * X[3 * v + 1];
          poly3[3 * i + 2] = B[3 * v + 2] + t * X[3 * v + 2];
        };
        for (let i = 0; i < n; i++) put(i, fN[a + i], l0);
        measure(poly3, n, side, 6 * m++);
        for (let i = 0; i < n; i++) put(i, fN[a + n - 1 - i], l1);
        measure(poly3, n, side, 6 * m++);
        for (let i = 0; i < n; i++) {
          const v = fN[a + i],
            w = fN[a + ((i + 1) % n)],
            lv = Math.abs(X[3 * v]) + Math.abs(X[3 * v + 1]) + Math.abs(X[3 * v + 2]) > 0,
            lw = Math.abs(X[3 * w]) + Math.abs(X[3 * w + 1]) + Math.abs(X[3 * w + 2]) > 0;
          thickness += Math.hypot(X[3 * v], X[3 * v + 1], X[3 * v + 2]) * q * (frac(v, l1) - frac(v, l0));
          if (!lv && !lw) continue;
          let c = 0;
          put(c++, v, l0);
          if (lv) put(c++, v, l1);
          put(c++, w, l1);
          if (lw) put(c++, w, l0);
          measure(poly3, c, side, 6 * m++);
        }
        thickness /= n;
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
        // MR.geometry measures very thin cells in another way: their middle is halfway between the two large sides
        if (thickness < 0.05 * Math.sqrt(ar[f])) {
          x = (side[3] + side[9]) / 2;
          y = (side[4] + side[10]) / 2;
          z = (side[5] + side[11]) / 2;
        }
        for (let i = 0; i < m; i++) {
          const o = 6 * i,
            S = Math.sqrt(side[o] ** 2 + side[o + 1] ** 2 + side[o + 2] ** 2),
            d = (side[o] * (side[o + 3] - x) + side[o + 1] * (side[o + 4] - y) + side[o + 2] * (side[o + 5] - z)) / S;
          if (!(d > (i < 2 ? 0.03 * thickness : Math.min(wide, 2 * thickness)))) return false;
        }
        return true;
      };
    let first1 = true,
      later = false,
      weak = []; // wall faces whose layer cannot stand as it is
    const isWeak = new Uint8Array(nf),
      flag = new Uint8Array(nf),
      facesAt = pts => {
        const L = [];
        for (const v of pts)
          for (const f of at.get(v) || [])
            if (!flag[f]) {
              flag[f] = 1;
              L.push(f);
            }
        for (const f of L) flag[f] = 0;
        return L;
      },
      slight = v => Math.min(0.07 * M.size[ow[at.get(v)[0]]], graded ? 0.5 * want[v] * (1 - frac(v, N - 1)) : 0.5 * asked * M.size[ow[at.get(v)[0]]]);
    const also = (X, sc, hit, drop, changed) => {
      let n = 0;
      /* A point whose layer has shrunk to a fifth of what was wanted gets none. Nor does one whose topmost layer would be far thinner than the cell
         above it. Across such a jump the pressure of the thin cell and the speed of the big one drive each other up, and the run blows up: seen at
         0.03 of a cell, not at 0.06. */
      for (const v of changed || at.keys()) if (sc[v] > 0 && ((later && sc[v] < 0.2) || sc[v] * want[v] * (1 - frac(v, N - 1)) < slight(v))) drop(v);
      const hopeless = []; // no thickness would do here: leave the layer out at once instead of thinning everything around it
      for (const f of changed ? facesAt(changed) : wf) {
        const n0 = fO[f + 1] - fO[f],
          wn = this0[f];
        let a = 0,
          bad = false;
        for (let k = fO[f]; k < fO[f + 1]; k++) if (moves(fN[k]) && sc[fN[k]] > 0) a++;
        if (a) {
          if (A[3 * f] * wn[0] + A[3 * f + 1] * wn[1] + A[3 * f + 2] * wn[2] < 0.5 * ar[f]) bad = true;
          else {
            for (let k = fO[f]; k < fO[f + 1]; k++) {
              const v = fN[k],
                o = 3 * v,
                l = Math.hypot(X[o], X[o + 1], X[o + 2]);
              if (l > 0 && -(X[o] * wn[0] + X[o + 1] * wn[1] + X[o + 2] * wn[2]) < 0.12 * l) bad = true;
            }
            const fine = q => a < n0 || (stands(f, X, 0, 1, q) && (N < 2 || stands(f, X, N - 1, N, q)));
            if (!bad) bad = !fine(1);
            if (bad && first1 && !fine(0.3)) hopeless.push(f);
          }
        }
        if (bad && !isWeak[f]) weak.push(f);
        isWeak[f] = bad ? 1 : 0;
      }
      first1 = false;
      weak = weak.filter(f => isWeak[f]);
      for (const f of weak) {
        n++;
        for (let k = fO[f]; k < fO[f + 1]; k++) hit(fN[k]);
      }
      for (const f of hopeless) for (let k = fO[f]; k < fO[f + 1]; k++) drop(fN[k]);
      return n;
    };
    const this0 = {};
    for (const f of wf) this0[f] = [A[3 * f] / ar[f], A[3 * f + 1] / ar[f], A[3 * f + 2] / ar[f]];
    const T = mv.begin(set, D, { rings: 4, tie, also, least: 0.22, tol: 0.14, cos: 0.24, even: 1.3 }),
      { sc, P0, trail, went, p0, pf } = T,
      live = v => want[v] > 0 && sc[v] > 0,
      base = new Int32Array(np).fill(-1),
      stackOf = new Int32Array(nf).fill(-1),
      part = new Uint8Array(nf),
      by = new Uint8Array(nf).fill(1), // so many layers together make one cell of the stack on this face
      key = (a, b) => (a < b ? a * np + b : b * np + a);
    const move = () => {
      if (later) {
        // from here on a point that loses more than half of what it has left gets nothing
        if (typeof T.least === 'number') T.least = new Float32Array(np);
        for (const v of T.marked) T.least[v] = Math.max(0.2, 0.4 * sc[v]);
      }
      mv.run(T);
      later = true;
    };
    const clear = () => {
      if (T.all) went.fill(0);
      else for (const v of trail) went[v] = 0;
      trail.length = 0;
      T.all = false;
    };
    // the cells round everything that moved since the last look: 2 for those to judge, 1 for those that only complete them
    const { c0, cl } = mv,
      state = new Uint8Array(M.nc);
    const around = () => {
      const core = [],
        cells = [],
        faces = [],
        take = (L, c, k) => {
          if (c < 0 || state[c]) return;
          state[c] = k;
          L.push(c);
        };
      for (const v of trail) for (let k = p0[v]; k < p0[v + 1]; k++) take(core, ow[pf[k]], 2), take(core, ne[pf[k]], 2);
      for (let i = 0, n = core.length; i < n; i++)
        for (let k = c0[core[i]]; k < c0[core[i] + 1]; k++) take(core, ow[cl[k]], 2), take(core, ne[cl[k]], 2);
      for (const c of core) {
        cells.push(c);
        for (let k = c0[c]; k < c0[c + 1]; k++) {
          take(cells, ow[cl[k]], 1), take(cells, ne[cl[k]], 1);
          for (let i = fO[cl[k]]; i < fO[cl[k] + 1]; i++)
            for (let j = p0[fN[i]]; j < p0[fN[i] + 1]; j++) take(cells, ow[pf[j]], 1), take(cells, ne[pf[j]], 1);
        }
      }
      for (const c of cells)
        for (let k = c0[c]; k < c0[c + 1]; k++)
          if (!flag[cl[k]]) {
            flag[cl[k]] = 1;
            faces.push(cl[k]);
          }
      for (const f of faces) flag[f] = 0;
      return { cells, faces };
    };
    const loc = T.loc; // free again whenever the mover is not at work
    // wall edges where the wall turns by more than about 35 degrees
    const turns = [];
    if (N > 8 && late > 1) {
      const by1 = new NumMap(wf.length * 3);
      for (const f of wf)
        for (let k = fO[f]; k < fO[f + 1]; k++) {
          const a = fN[k],
            b = fN[k + 1 < fO[f + 1] ? k + 1 : fO[f]],
            g = by1.get(key(a, b));
          if (g < 0) by1.set(key(a, b), f);
          else if (this0[f][0] * this0[g][0] + this0[f][1] * this0[g][1] + this0[f][2] * this0[g][2] < 0.82) turns.push([f, g, a, b]);
        }
    }
    /* new points and cells between the old wall and the moved one, for the whole mesh or for some of its faces */
    const build = some => {
      const wall = some ? some.filter(f => isW[f]) : wf,
        pts = [],
        own = [],
        size = some ? 8 * some.length + 64 : nf + (3 * N + 1) * wf.length + 64;
      let lift = 0,
        tall = 0;
      if (!some) {
        for (const v of at.keys()) if (live(v)) lift++;
        for (const f of wf) tall += fO[f + 1] - fO[f];
      }
      const Pn = new Grow(Float64Array, some ? 12 * some.length + 64 : P.length + 3 * N * lift);
      if (!some) for (const x of P) Pn.push(x);
      // a point of the mesh before the layers, by its number in the new one
      const id = some
        ? v => {
            if (loc[v] < 0) {
              loc[v] = Pn.n / 3;
              own.push(v);
              for (let d = 0; d < 3; d++) Pn.push(P[3 * v + d]);
            }
            return loc[v];
          }
        : v => v;
      let first = 0,
        cnt = 0;
      const rise = v => {
        if (base[v] >= 0 || !live(v)) return;
        base[v] = Pn.n / 3;
        pts.push(v);
        for (let k = 0; k < N; k++) for (let d = 0; d < 3; d++) Pn.push(P0[3 * v + d] + frac(v, k) * (P[3 * v + d] - P0[3 * v + d]));
        first += frac(v, 1) * Math.hypot(P[3 * v] - P0[3 * v], P[3 * v + 1] - P0[3 * v + 1], P[3 * v + 2] - P0[3 * v + 2]);
        cnt++;
      };
      if (some) for (const f of wall) for (let k = fO[f]; k < fO[f + 1]; k++) rise(fN[k]);
      else for (const v of at.keys()) rise(v);
      if (!cnt && !some) return null;
      const pt = (v, k) => (k === N || base[v] < 0 ? id(v) : base[v] + k),
        FN = new Grow(Int32Array, some ? 4 * size : fN.length + 3 * N * tall + 1024),
        FO = new Grow(Int32Array, size),
        O = new Grow(Int32Array, size),
        E = new Grow(Int32Array, size),
        Z = new Grow(Int32Array, size);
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
      /* A face lifted at all its points carries N cells. Where only some are lifted the layers stop: the space under the lifted corners goes to the cell
       above, which then also borders the sides of the stacks beside it. No wedges or slivers are left, which the flow solver would fail on. */
      const faceOf = [];
      let ns = 0,
        area = 0,
        joined = 0,
        covered = 0;
      for (const f of wall) {
        area += ar[f];
        let a = 0;
        for (let k = fO[f]; k < fO[f + 1]; k++) if (base[fN[k]] >= 0) a++;
        if (!a) continue;
        if (a < fO[f + 1] - fO[f]) {
          part[f] = 1;
          continue;
        }
        stackOf[f] = 0;
        covered += ar[f];
      }
      /* Many thin layers must not stop all at once: the large cell at the end of the stacks would touch dozens of very thin ones, and the run blows up
         there. It does so too where the wall turns sharply: seen from a very thin cell, its neighbour round the corner lies above it instead of beside
         it, and the slopes across the layer come out wrong. The four stacks next to such places take layers together, most of them in the nearest.
         The local look does without this. */
      if (!some && N > 8 && late > 1) {
        let L = [];
        for (const f of wall) if (part[f]) for (let k = fO[f]; k < fO[f + 1]; k++) L.push(fN[k]);
        for (const [f, g, a, b] of turns) if (stackOf[f] >= 0 || stackOf[g] >= 0) L.push(a, b);
        const seen = new Uint8Array(np),
          seenF = new Uint8Array(nf);
        for (const v of L) seen[v] = 1;
        for (const q of [16, 8, 4, 2]) {
          const more = [];
          for (const f of facesAt(L)) {
            if (stackOf[f] < 0 || seenF[f]) continue;
            seenF[f] = 1;
            // no more of them than make a twelfth of the size of the cell, or its first layer would be higher than it has to be
            let w = q;
            const v = fN[fO[f]],
              tall = want[v] * sc[v];
            while (w > 1 && frac(v, Math.min(w, N)) * tall > (0.085 * Math.sqrt(ar[f]) * q) / 16) w /= 2;
            by[f] = w;
            if (w > 1) joined += ar[f];
            for (let k = fO[f]; k < fO[f + 1]; k++)
              if (!seen[fN[k]]) {
                seen[fN[k]] = 1;
                more.push(fN[k]);
              }
          }
          L = more;
        }
      }
      for (const f of wall)
        if (stackOf[f] >= 0) {
          stackOf[f] = ns;
          ns += Math.ceil(N / by[f]);
          while (faceOf.length < ns) faceOf.push(f);
        }
      const done = () => {
        for (const v of pts) base[v] = -1;
        for (const v of own) loc[v] = -1;
        for (const f of wall) {
          stackOf[f] = -1;
          part[f] = 0;
          by[f] = 1;
        }
      };
      if (!ns && !some) {
        done();
        return null;
      }
      const cell = (f, k) => (part[f] ? ow[f] : M.nc + stackOf[f] + Math.floor(k / by[f])),
        rim = new Map(),
        count = some ? some.length : nf;
      for (let i = 0; i < count; i++) {
        const f = some ? some[i] : i;
        if (ne[f] < 0 && !isW[f])
          for (let k = fO[f]; k < fO[f + 1]; k++) {
            const a = fN[k],
              b = fN[k + 1 < fO[f + 1] ? k + 1 : fO[f]];
            if (base[a] >= 0 || base[b] >= 0) rim.set(key(a, b), zn[f]);
          }
      }
      // the upright faces over a wall edge, between two stacks or between a stack and a boundary (g < 0)
      const upright = (f, g, a, b, z) => {
        const one = part[f] && (g < 0 || part[g]),
          step = one ? N : Math.min(part[f] ? N : by[f], g < 0 || part[g] ? N : by[g]);
        if (one && g >= 0 && (ow[f] === ow[g] || drawn.has(key(a, b)))) return;
        for (let k = 0; k < N; k += step) {
          const top = Math.min(N, k + step);
          poly([pt(a, k), pt(a, top), pt(b, top), pt(b, k)], cell(f, k), g < 0 ? -1 : cell(g, k), z);
        }
      };
      /* Two neighbouring cells that both reach down to the wall keep one common face: it is drawn down to the wall, instead of a second small face
       below it. down: face -> the wall edges it is drawn down to. */
      const down = new Map(),
        twin = new Map(),
        drawn = new Set();
      for (const f of wall) {
        if (!part[f]) continue;
        for (let k = fO[f]; k < fO[f + 1]; k++) {
          const a = fN[k],
            b = fN[k + 1 < fO[f + 1] ? k + 1 : fO[f]],
            q = key(a, b),
            g = twin.get(q);
          if (base[a] < 0 && base[b] < 0) continue;
          if (g === undefined) {
            twin.set(q, f);
            continue;
          }
          if (ow[f] === ow[g]) continue;
          for (let i = mv.c0[ow[f]]; i < mv.c0[ow[f] + 1]; i++) {
            const e = mv.cl[i];
            if (ne[e] < 0 || (ow[e] !== ow[g] && ne[e] !== ow[g])) continue;
            const n = fO[e + 1] - fO[e];
            for (let j = 0; j < n; j++) {
              const c = fN[fO[e] + j],
                d = fN[fO[e] + ((j + 1) % n)];
              if ((c === a && d === b) || (c === b && d === a)) {
                (down.get(e) || down.set(e, new Set()).get(e)).add(q);
                drawn.add(q);
              }
            }
          }
        }
      }
      const open = new Map();
      for (let i = 0; i < count; i++) {
        const f = some ? some[i] : i,
          stack = stackOf[f] >= 0,
          L = down.size && !stack && !part[f] ? down.get(f) : null;
        if (!stack && !part[f] && !L) {
          // the common case: a face the layers leave as it is
          for (let k = fO[f]; k < fO[f + 1]; k++) FN.push(id(fN[k]));
          FO.push(FN.n);
          O.push(ow[f]);
          E.push(ne[f]);
          Z.push(zn[f]);
          continue;
        }
        let vs = Array.from(fN.subarray(fO[f], fO[f + 1]));
        if (L) {
          vs = vs.flatMap((a, i) => {
            const b = vs[(i + 1) % vs.length];
            if (!L.has(key(a, b))) return [id(a)];
            // along a drawn-down edge the outline goes a, foot of a, foot of b, b
            return [id(a), ...(base[a] >= 0 ? [pt(a, 0)] : []), ...(base[b] >= 0 ? [pt(b, 0)] : [])];
          });
          // two such edges in a row share a foot: going up from it and straight down again is left out
          if (L.size > 1)
            for (let i = 0; i < vs.length && vs.length > 4; ) {
              const n = vs.length;
              if (vs[i] !== vs[(i + 2) % n]) i++;
              else {
                const y = (i + 1) % n,
                  z = (i + 2) % n;
                vs = vs.filter((_, k) => k !== y && k !== z);
                i = 0;
              }
            }
          poly(vs, ow[f], ne[f], zn[f]);
          continue;
        }
        if (stack) {
          poly(vs.map(id), ow[f], cell(f, N - 1), -1);
          const rv = vs.slice().reverse();
          for (let k = by[f]; k < N; k += by[f])
            poly(
              rv.map(v => pt(v, k)),
              cell(f, k - 1),
              cell(f, k),
              -1,
            );
        }
        poly(
          vs.map(v => pt(v, 0)),
          cell(f, 0),
          -1,
          zn[f],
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
          upright(f, g[0], a, b, -1);
        });
      }
      for (const [q, [f, a, b]] of open) upright(f, -1, a, b, rim.has(q) ? rim.get(q) : zn[f]);
      done();
      if (!some) clear();
      return {
        P: Pn.end(),
        fN: FN.end(),
        fO: FO.end(),
        ow: O.end(),
        ne: E.end(),
        zn: Z.end(),
        nc: M.nc + ns,
        first: first / cnt,
        top: grow ? low : asked,
        quick: quick > ratio * 1.02 ? quick : 0,
        share: (100 * covered) / area,
        joined: (100 * joined) / area,
        // wall points behind damaged cells, so their layers can be dropped
        points(cells) {
          const out = [];
          for (const c of cells)
            if (c >= M.nc) for (let f = faceOf[c - M.nc], k = fO[f]; k < fO[f + 1]; k++) out.push(fN[k]);
            else for (let k = c0[c]; k < c0[c + 1]; k++) for (let i = fO[cl[k]]; i < fO[cl[k] + 1]; i++) if (set[fN[i]]) out.push(fN[i]);
          out.count = cells.length;
          return out;
        },
        home: c => ow[faceOf[c - M.nc]],
      };
    };
    // wall points behind the damaged cells round what moved; nothing when all of it moved, or when no cell there is damaged
    const look = keep => {
      if (T.all) return [];
      const { cells, faces } = around(),
        m = build(faces),
        real = [],
        num = new Map(),
        to = c => {
          if (c < 0) return -1;
          let i = num.get(c);
          if (i === undefined) {
            num.set(c, (i = real.length));
            real.push(c);
          }
          return i;
        },
        owner = m.ow.map(to),
        neigh = m.ne.map(to),
        judged = i => state[real[i] < M.nc ? real[i] : m.home(real[i])] === 2,
        mesh = { dim: 3, nodes: m.P, fOff: m.fO, fN: m.fN, owner, neigh, nf: owner.length, nc: real.length };
      const g = MR.geometry(mesh);
      let bad = keep
        ? faults(mesh, 0.18, g)
            .filter(judged)
            .map(i => real[i])
            .filter(keep)
        : [];
      if (!bad.length)
        bad = faults(mesh, 0.02, g)
          .filter(judged)
          .map(i => real[i]);
      for (const c of cells) state[c] = 0;
      clear();
      if (cad.trace) cad.trace('looked', { cells: real.length, bad: bad.length });
      return bad.length ? m.points(bad) : bad;
    };
    const wider = (pts, rings) => {
      const on = new Set(pts);
      let L = [...on];
      for (let r = 0; r < rings; r++) {
        const more = [];
        for (const f of facesAt(L))
          for (let k = fO[f]; k < fO[f + 1]; k++)
            if (!on.has(fN[k])) {
              on.add(fN[k]);
              more.push(fN[k]);
            }
        L = more;
      }
      return [...on];
    };
    const least = (v, x) => {
      if (sc[v] > x) {
        sc[v] = x;
        T.next.push(v);
      }
    };
    return {
      move,
      look,
      build: () => build(null),
      wider,
      bare: pts => {
        for (const v of pts) least(v, 0);
      },
      lower: (pts, q) => {
        for (const v of pts) if (want[v] > 0) least(v, (Math.max(q, Math.min(most, 0.1 / (1 - frac(v, N - 1)))) * span[v]) / want[v]);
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
    wrapped: p.raw.wrapped || null,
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
        wrapped: o.wrapped || undefined,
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
  // in the worker: a way to tell the page which step is going on
  const saying = () => (typeof importScripts === 'function' && typeof postMessage === 'function' ? text => postMessage({ ev: 'cad', text }) : null);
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
      o = {
        flow: p.flow,
        dir: p.dir,
        upAxis: p.upAxis,
        floor: p.floor === 'symmetry' ? 'symmetry' : p.floor === 'yes' || p.floor === true,
        max: 1000 * (num(p.max) || 300),
      };
    for (const k of ['cells', 'size', 'levels', 'nb', 'up', 'down', 'side', 'gap', 'wake', 'layers', 'ratio', 'thick', 'first', 'edges'])
      if (p[k] !== undefined) o[k] = num(p[k]);
    if (p.finer)
      o.finer = cad
        .sizing(p.finer)
        .map(q => q.join(':'))
        .join(',');
    if (/^[xyz]$/.test(p.half || '') && p.flow === 'external') o.half = p.half;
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
      {
        k: 'finer',
        label: 'Local sizing',
        val: '',
        text: 1,
        help: 'Faces with smaller cells, and how often their size is halved, up to 3 times: wing*:2, tail:1. A * stands for any letters.',
      },
      {
        k: 'edges',
        label: 'Cells along edges',
        val: '0',
        opts: [
          ['0', 'As on the faces'],
          ['1', 'Half that size'],
          ['2', 'A quarter of that size'],
        ],
        help: 'Smaller cells along sharp edges and wherever the skin curves strongly within one cell, such as the front and rear edge of a wing.',
      },
      { k: 'layers', label: 'Wall layers', val: 3, help: 'Thin cells along the walls, also called inflation or prism layers.' },
      { k: 'thick', label: 'Total layer thickness', val: 0.5, unit: 'cells', show: p => wall(p) && !(+p.first > 0) },
      { k: 'ratio', label: 'Layer growth rate', val: 1.25, show: wall },
      { k: 'first', label: 'First layer height', val: 0, unit: 'm', show: wall, help: 'Leave at 0 to use the total thickness instead.' },
      { k: 'up', label: 'Domain upstream', val: 3, unit: 'lengths', show: out },
      { k: 'down', label: 'Domain downstream', val: 6, unit: 'lengths', show: out },
      { k: 'side', label: 'Domain to each side', val: 3, unit: 'lengths', show: out },
      { k: 'dir', label: 'Flow direction', val: '+x', opts: ['+x', '-x', '+y', '-y', '+z', '-z'], show: p => p.flow !== 'inside' },
      { k: 'upAxis', label: 'Up direction', val: 'y', opts: ['y', 'z', 'x'], show: out },
      {
        k: 'floor',
        label: 'Plane under the part',
        val: 'no',
        opts: [
          ['no', 'None'],
          ['yes', 'Ground'],
          ['symmetry', 'Symmetry plane of a half model'],
        ],
        show: out,
        help: 'It lies at the lowest point in the up direction. For a part that is already cut in half, set the up direction away from the cut and choose the symmetry plane.',
      },
      { k: 'gap', label: 'Gap above the ground', val: 0, unit: 'lengths', show: p => out(p) && p.floor === 'yes' },
      {
        k: 'half',
        label: 'Mesh one half only',
        val: 'no',
        opts: [
          ['no', 'No, the whole part'],
          ['x', 'Cut across x'],
          ['y', 'Cut across y'],
          ['z', 'Cut across z'],
        ],
        show: out,
        help: 'For a part that is the same on both sides, in flow that is too: half the cells for the same answer. Forces are those on the half that is meshed.',
      },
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
      // in the worker, say which step is going on
      const tell = saying();
      return cad.mesh(parts, { ...optionsOf(p), ...(tell ? { tell } : {}) });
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
      wrapped: p.raw.wrapped || null,
      canUnwrap: !!p.before,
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
    'cad.open': async (_, { name, data, raw, unit, by, angle, fresh }) => {
      const p = cad.split(cad.prepare(raw || (await cad.read(name, data)), { unit }), { by, angle });
      // an assembly with very many faces starts with one name per body
      if (!by && ((p.solids.length > 1 && p.faces.length > 40) || p.faces.length > 400)) cad.split(p, { by: 'part', angle });
      return keepPart(p, fresh);
    },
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
    // close the flat openings of a skin; each becomes a face
    'cad.cap': (_, { part: id }) => {
      const q = cad.cap(get([id])[0]);
      store.set(id, q);
      return { ...card(id), capped: q.capped, uncapped: q.uncapped };
    },
    // one sealed skin round all open parts; undo brings them back
    'cad.wrap': (_, { size, gap, undo }) => {
      if (undo) {
        const p = get()[0];
        if (!p.before) throw Error('This part was not wrapped here. Open the file again for the original.');
        store.clear();
        cad.last = [];
        return p.before.map(q => keepPart(q));
      }
      const before = get();
      const w = cad.wrap(before, { size, gap, tell: saying() || undefined });
      return [keepPart(Object.assign(w, { before }), true)];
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
        const L = make ? [cad.make(make)] : get(ids),
          o = { ...optionsOf(params), count: true };
        if (o.size || !(o.cells > 240)) return cad.mesh(L, o);
        const [a, b] = [120, 240].map(cells => cad.mesh(L, { ...o, cells, max: 1e9 })),
          k = o.cells / 240,
          grow = q => {
            // halving the cells gives four times as many on the surface and eight times as many in the space round it: a = S / 4 + V / 8, b = S + V
            const space = Math.max(0, 2 * b[q] - 8 * a[q]);
            return Math.round((b[q] - space) * k ** 2 + space * k ** 3);
          },
          base = grow('base'),
          wall = Math.round(b.wall * k ** 2),
          cells = base + Math.max(0, Math.round(o.layers || 0)) * wall;
        return { cells, base, wall, size: b.size / k, seconds: b.seconds * (cells / b.cells), over: cells > o.max };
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
        'Wrap a damaged model',
        'shrink wrap|wrap|wrapper|surface wrapper|fault tolerant|seal|dirty geometry|faulty STL|repair STL|game model|3D print model',
        '#wrap',
      ),
      T(
        'Check a part for gaps',
        'watertight|leak|free edges|free faces|multi connected edges|geometry repair|clean up geometry|wrap|shrink wrap|holes',
        '#part',
      ),
      T('Cell count estimate', 'how many cells|mesh size|mesh count', '#cells'),
      T(
        'Local sizing',
        'face sizing|face size|local refinement|surface refinement|edge sizing|edge refinement|finer faces|leading edge|trailing edge|curvature',
        '#sizing',
      ),
      T('Half model', 'symmetry plane|half body|half car|half aircraft|semi-span|mirror plane', '#region'),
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
          s.models.visc = 'ke';
          if (s.bc.inlet) Object.assign(s.bc.inlet, { U: 1, TI: 5, mr: 10 });
          Object.assign(s.ref, { rho: 998, U: 1, A: 0.00196, L: 0.05 });
          s.run.iter = 200;
        },
        view: { field: 'velocity-magnitude', map: 'current' },
      },
    ],
  });
  Object.assign(cad, { Grow, NumMap, Union, slug, boundsOf, edgeTable, triArea, uniq, now, plural });
})(typeof globalThis !== 'undefined' ? globalThis : self);
