/* Rillwork scenes and animation: save views, compare results side by side, record runs, play them back and export pictures and video.
   Loaded by the page as an add-on (two outline entries under Results). When the worker loads it too, it also provides an exact recorder:
   frames are taken by the solver at the requested step or time instead of a little later by the page.
   No libraries: the GIF, ZIP, WebM and MP4 writers below are our own, written from the published format descriptions. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const M = (MR.movie = {});

  /* ========== 1. file writers (no DOM, tested in Node) ========== */

  /* ---------- ZIP, stored without compression ---------- */
  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();
  M.crc32 = b => {
    let c = -1;
    for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
    return ~c >>> 0;
  };
  // files: [{name, data: Uint8Array}] -> list of byte arrays to join (or hand to Blob)
  M.zip = (files, date = new Date()) => {
    const out = [],
      dir = [],
      day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
      time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    let at = 0;
    const put = b => (out.push(b), (at += b.length));
    for (const f of files) {
      const name = new TextEncoder().encode(f.name),
        crc = M.crc32(f.data),
        h = new DataView(new ArrayBuffer(30)),
        d = new DataView(new ArrayBuffer(46));
      h.setUint32(0, 0x04034b50, true);
      h.setUint16(4, 20, true);
      h.setUint16(6, 0x800, true); // names are UTF-8
      h.setUint16(10, time, true);
      h.setUint16(12, day, true);
      h.setUint32(14, crc, true);
      h.setUint32(18, f.data.length, true);
      h.setUint32(22, f.data.length, true);
      h.setUint16(26, name.length, true);
      d.setUint32(0, 0x02014b50, true);
      d.setUint16(4, 20, true);
      for (let i = 4; i < 30; i++) d.setUint8(i + 2, h.getUint8(i)); // the directory repeats the local header
      d.setUint32(42, at, true);
      dir.push(new Uint8Array(d.buffer), name);
      put(new Uint8Array(h.buffer));
      put(name);
      put(f.data);
    }
    const start = at;
    for (const b of dir) put(b);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, files.length, true);
    e.setUint16(10, files.length, true);
    e.setUint32(12, at - start, true);
    e.setUint32(16, start, true);
    put(new Uint8Array(e.buffer));
    return out;
  };
  M.join = parts => {
    const n = parts.reduce((s, p) => s + p.length, 0),
      out = new Uint8Array(n);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };

  /* ---------- animated GIF ---------- */
  // 255 colours chosen from a histogram by median cut, plus one index that means "same as the last frame"
  M.palette = (hist, sum, max = 255) => {
    const used = [];
    for (let i = 0; i < hist.length; i++) if (hist[i]) used.push(i);
    const col = (i, c) => sum[3 * i + c] / hist[i],
      box = list => {
        const lo = [1e9, 1e9, 1e9],
          hi = [-1, -1, -1];
        let n = 0;
        for (const i of list) {
          n += hist[i];
          for (let c = 0; c < 3; c++) {
            const v = col(i, c);
            if (v < lo[c]) lo[c] = v;
            if (v > hi[c]) hi[c] = v;
          }
        }
        // the eye notices green steps most and blue ones least
        const w = [(hi[0] - lo[0]) * 0.9, (hi[1] - lo[1]) * 1.1, (hi[2] - lo[2]) * 0.7],
          c = w[0] > w[1] ? (w[0] > w[2] ? 0 : 2) : w[1] > w[2] ? 1 : 2;
        return { list, n, c, cost: w[c] * w[c] * Math.pow(n, 0.4) };
      };
    let boxes = [box(used)];
    while (boxes.length < max) {
      let b = -1;
      for (let i = 0; i < boxes.length; i++) if (boxes[i].list.length > 1 && (b < 0 || boxes[i].cost > boxes[b].cost)) b = i;
      if (b < 0) break;
      const B = boxes[b],
        s = B.list.sort((p, q) => col(p, B.c) - col(q, B.c));
      let half = 0,
        k = 0;
      while (k < s.length - 1 && half + hist[s[k]] <= B.n / 2) half += hist[s[k++]];
      k = Math.max(1, Math.min(s.length - 1, k));
      boxes.splice(b, 1, box(s.slice(0, k)), box(s.slice(k)));
    }
    const pal = new Uint8Array(768);
    boxes.forEach((b, j) => {
      const t = [0, 0, 0];
      let n = 0;
      for (const i of b.list) {
        n += hist[i];
        for (let c = 0; c < 3; c++) t[c] += sum[3 * i + c];
      }
      for (let c = 0; c < 3; c++) pal[3 * j + c] = Math.round(t[c] / Math.max(1, n));
    });
    return { pal, n: Math.max(1, boxes.length) };
  };
  M.Gif = class {
    constructor(width, height, { loop = true } = {}) {
      this.w = width;
      this.h = height;
      this.loop = loop;
      this.hist = new Uint32Array(1 << 18);
      this.sum = new Float64Array(3 << 18);
      this.parts = [];
      this.frames = 0;
    }
    // look at a few frames first, so one set of colours serves the whole film
    learn(rgba) {
      const { hist, sum } = this;
      for (let i = 0; i < rgba.length; i += 4) {
        const r = rgba[i],
          g = rgba[i + 1],
          b = rgba[i + 2],
          k = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
        hist[k]++;
        sum[3 * k] += r;
        sum[3 * k + 1] += g;
        sum[3 * k + 2] += b;
      }
    }
    begin() {
      const { pal, n } = M.palette(this.hist, this.sum);
      this.pal = pal;
      this.n = n;
      this.look = new Int16Array(1 << 18).fill(-1);
      const h = new Uint8Array(13);
      h.set([71, 73, 70, 56, 57, 97, this.w & 255, this.w >> 8, this.h & 255, this.h >> 8, 0xf7, 0, 0]);
      this.parts.push(h, pal);
      if (this.loop) this.parts.push(Uint8Array.of(0x21, 0xff, 11, 78, 69, 84, 83, 67, 65, 80, 69, 50, 46, 48, 3, 1, 0, 0, 0));
    }
    index(k) {
      const { pal, n } = this,
        r = ((k >> 12) & 63) * 4 + 2,
        g = ((k >> 6) & 63) * 4 + 2,
        b = (k & 63) * 4 + 2;
      let best = 0,
        d = 1e9;
      for (let j = 0; j < n; j++) {
        const x = pal[3 * j] - r,
          y = pal[3 * j + 1] - g,
          z = pal[3 * j + 2] - b,
          e = x * x * 0.8 + y * y * 1.2 + z * z * 0.5;
        if (e < d) {
          d = e;
          best = j;
        }
      }
      return (this.look[k] = best);
    }
    // seconds: how long this frame stays; GIF counts in hundredths
    add(rgba, seconds) {
      if (!this.pal) {
        this.learn(rgba);
        this.begin();
      }
      const { w, h, look } = this,
        cur = new Uint8Array(w * h),
        old = this.last;
      let x0 = w,
        x1 = -1,
        y0 = h,
        y1 = -1;
      for (let i = 0, p = 0; i < cur.length; i++, p += 4) {
        const k = ((rgba[p] >> 2) << 12) | ((rgba[p + 1] >> 2) << 6) | (rgba[p + 2] >> 2),
          c = look[k] < 0 ? this.index(k) : look[k];
        cur[i] = c;
        if (!old || old[i] !== c) {
          const x = i % w,
            y = (i / w) | 0;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          y1 = y;
        }
      }
      if (x1 < 0) x0 = x1 = y0 = y1 = 0; // nothing moved: one pixel keeps the timing
      const bw = x1 - x0 + 1,
        bh = y1 - y0 + 1,
        px = new Uint8Array(bw * bh);
      for (let y = 0, q = 0; y < bh; y++)
        for (let x = 0; x < bw; x++, q++) {
          const i = (y0 + y) * w + x0 + x;
          px[q] = old && old[i] === cur[i] ? 255 : cur[i];
        }
      this.debt = (this.debt || 0) + seconds * 100;
      const wait = Math.max(2, Math.round(this.debt));
      this.debt -= wait;
      this.parts.push(Uint8Array.of(0x21, 0xf9, 4, old ? 5 : 4, wait & 255, wait >> 8, old ? 255 : 0, 0));
      this.parts.push(Uint8Array.of(0x2c, x0 & 255, x0 >> 8, y0 & 255, y0 >> 8, bw & 255, bw >> 8, bh & 255, bh >> 8, 0, 8));
      this.parts.push(M.lzw(px));
      this.last = cur;
      this.frames++;
    }
    end() {
      this.parts.push(Uint8Array.of(0x3b));
      return this.parts;
    }
  };
  // variable-width LZW for 8-bit indices, cut into the 255-byte blocks GIF wants
  M.lzw = px => {
    const HASH = 1 << 14,
      keys = new Int32Array(HASH).fill(-1),
      code = new Uint16Array(HASH);
    let out = new Uint8Array(Math.max(1024, px.length >> 1)),
      n = 1,
      block = 0,
      acc = 0,
      bits = 0,
      size = 9,
      next = 258;
    const byte = b => {
        if (n + 2 > out.length) {
          const t = new Uint8Array(out.length * 2);
          t.set(out);
          out = t;
        }
        out[n++] = b;
        if (n - block - 1 === 255) {
          out[block] = 255;
          block = n++;
        }
      },
      emit = c => {
        acc |= c << bits;
        bits += size;
        while (bits >= 8) {
          byte(acc & 255);
          acc >>>= 8;
          bits -= 8;
        }
      };
    emit(256);
    let pre = px[0];
    for (let i = 1; i < px.length; i++) {
      const c = px[i],
        key = (pre << 8) | c;
      let h = (Math.imul(key, 0x9e3779b1) >>> 18) & (HASH - 1);
      while (keys[h] !== -1 && keys[h] !== key) h = (h + 1) & (HASH - 1);
      if (keys[h] === key) {
        pre = code[h];
        continue;
      }
      emit(pre);
      if (next < 4096) {
        keys[h] = key;
        code[h] = next++;
        if (next > 1 << size && size < 12) size++;
      } else {
        emit(256);
        keys.fill(-1);
        next = 258;
        size = 9;
      }
      pre = c;
    }
    emit(pre);
    if (next === 1 << size && size < 12) size++; // the reader has added one more code by now
    emit(257);
    if (bits) byte(acc & 255);
    if (n - block - 1 > 0) {
      out[block] = n - block - 1;
      out[n++] = 0;
    } else out[block] = 0;
    return out.slice(0, n);
  };

  /* ---------- WebM (Matroska) around VP8, VP9 or AV1 packets ---------- */
  // chunks: [{data: Uint8Array, key: bool, ms: number}] in order; fps for the frame duration
  M.webm = (chunks, { width, height, fps, codec = 'V_VP9', color, seconds }) => {
    const bytes = v => {
        const b = [];
        do b.unshift(v % 256);
        while ((v = Math.floor(v / 256)) > 0);
        return Uint8Array.from(b);
      },
      f64 = v => {
        const d = new DataView(new ArrayBuffer(8));
        d.setFloat64(0, v);
        return new Uint8Array(d.buffer);
      },
      size = n => {
        let k = 1;
        while (n >= Math.pow(2, 7 * k) - 1) k++;
        const b = new Uint8Array(k);
        for (let i = k - 1, v = n; i >= 0; i--) {
          b[i] = v % 256;
          v = Math.floor(v / 256);
        }
        b[0] |= 1 << (8 - k);
        return b;
      },
      text = s => new TextEncoder().encode(s),
      el = (id, ...kids) => {
        const body = kids.flat(Infinity).map(k => (typeof k === 'number' ? bytes(k) : typeof k === 'string' ? text(k) : k));
        return [bytes(id), size(body.reduce((s, b) => s + b.length, 0)), ...body];
      },
      len = parts => parts.reduce((s, b) => s + b.length, 0),
      fixed = v => Uint8Array.of((v / 16777216) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255);
    const head = el(0x1a45dfa3, el(0x4286, 1), el(0x42f7, 1), el(0x42f2, 4), el(0x42f3, 8), el(0x4282, 'webm'), el(0x4287, 4), el(0x4285, 2));
    const last = chunks[chunks.length - 1],
      total = seconds ? seconds * 1000 : last ? last.ms + 1000 / fps : 0;
    const info = el(0x1549a966, el(0x2ad7b1, 1000000), el(0x4489, f64(total)), el(0x4d80, 'Rillwork'), el(0x5741, 'Rillwork'));
    const C = color
      ? el(0x55b0, el(0x55b1, color.matrix), el(0x55b9, color.full ? 2 : 1), el(0x55ba, color.transfer), el(0x55bb, color.primaries))
      : [];
    const tracks = el(
      0x1654ae6b,
      el(
        0xae,
        el(0xd7, 1),
        el(0x73c5, 1),
        el(0x9c, 0),
        el(0x22b59c, 'und'),
        el(0x86, codec),
        el(0x83, 1),
        el(0x23e383, Math.round(1e9 / fps)),
        el(0xe0, el(0xb0, width), el(0xba, height), C),
      ),
    );
    // a new cluster at every key frame (and at least every 30 s, which is as far as a block's clock reaches)
    const clusters = [];
    for (const c of chunks) {
      let k = clusters[clusters.length - 1];
      if (!k || c.key || c.ms - k.ms > 30000) clusters.push((k = { ms: Math.round(c.ms), blocks: [] }));
      const t = Math.round(c.ms) - k.ms;
      k.blocks.push([bytes(0xa3), size(c.data.length + 4), Uint8Array.of(0x81, (t >> 8) & 255, t & 255, c.key ? 0x80 : 0), c.data]);
    }
    const body = clusters.map(k => el(0x1f43b675, el(0xe7, k.ms), k.blocks)),
      cues = where =>
        el(
          0x1c53bb6b,
          clusters.map((k, i) => el(0xbb, el(0xb3, k.ms), el(0xb7, el(0xf7, 1), el(0xf1, fixed(where[i]))))),
        ),
      seek = at =>
        el(
          0x114d9b74,
          at.map(([id, p]) => el(0x4dbb, el(0x53ab, bytes(id)), el(0x53ac, fixed(p)))),
        );
    // positions are counted from the start of the segment's contents; fixed-width numbers keep the lengths known in advance
    const zero = clusters.map(() => 0),
      sk = len(
        seek([
          [0x1549a966, 0],
          [0x1654ae6b, 0],
          [0x1c53bb6b, 0],
        ]),
      ),
      cu = len(cues(zero)),
      p1 = sk,
      p2 = p1 + len(info),
      p3 = p2 + len(tracks);
    let at = p3 + cu;
    const where = body.map(b => {
      const p = at;
      at += len(b);
      return p;
    });
    return [
      ...head,
      ...el(
        0x18538067,
        seek([
          [0x1549a966, p1],
          [0x1654ae6b, p2],
          [0x1c53bb6b, p3],
        ]),
        info,
        tracks,
        cues(where),
        body,
      ),
    ];
  };

  /* ---------- MP4 around H.264 packets (avc format, 4-byte lengths) ---------- */
  M.mp4 = (chunks, { width, height, fps, avcC, color }) => {
    const u32 = v => [(v / 16777216) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255],
      u16 = v => [(v >> 8) & 255, v & 255],
      str = s => [...s].map(c => c.charCodeAt(0)),
      flat = a => {
        const o = [];
        for (const v of a)
          if (v instanceof Uint8Array || Array.isArray(v)) for (const w of v instanceof Uint8Array ? v : flat(v)) o.push(w);
          else o.push(v);
        return o;
      },
      box = (type, ...kids) => {
        const b = flat(kids);
        return [...u32(b.length + 8), ...str(type), ...b];
      },
      full = (type, ver, flags, ...kids) => box(type, ver, [(flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...kids);
    const scale = 90000,
      step = Math.round(scale / fps),
      n = chunks.length,
      dur = n * step,
      unity = [u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000)].flat();
    // presentation order can differ from storage order if the encoder looks ahead
    const pts = chunks.map(c => Math.round((c.ms / 1000) * scale)),
      late = Math.max(0, ...pts.map((p, i) => i * step - p)),
      shift = pts.map((p, i) => p - i * step + late),
      moved = shift.some(s => Math.abs(s) > step / 2);
    const runs = [];
    if (moved) for (const s of shift) runs.length && runs[runs.length - 1][1] === s ? runs[runs.length - 1][0]++ : runs.push([1, s]);
    const ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('iso2'), str('avc1'), str('mp41'));
    const moov = first =>
      box(
        'moov',
        full(
          'mvhd',
          0,
          0,
          u32(0),
          u32(0),
          u32(1000),
          u32(Math.round((dur / scale) * 1000)),
          u32(0x10000),
          u16(0x100),
          new Uint8Array(10),
          unity,
          new Uint8Array(24),
          u32(2),
        ),
        box(
          'trak',
          full(
            'tkhd',
            0,
            3,
            u32(0),
            u32(0),
            u32(1),
            u32(0),
            u32(Math.round((dur / scale) * 1000)),
            new Uint8Array(8),
            u16(0),
            u16(0),
            u16(0),
            u16(0),
            unity,
            u32(width * 65536),
            u32(height * 65536),
          ),
          moved && late ? box('edts', full('elst', 0, 0, u32(1), u32(Math.round((dur / scale) * 1000)), u32(late), u16(1), u16(0))) : [],
          box(
            'mdia',
            full('mdhd', 0, 0, u32(0), u32(0), u32(scale), u32(dur), u16(0x55c4), u16(0)),
            full('hdlr', 0, 0, u32(0), str('vide'), new Uint8Array(12), str('Rillwork'), 0),
            box(
              'minf',
              full('vmhd', 0, 1, new Uint8Array(8)),
              box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
              box(
                'stbl',
                full(
                  'stsd',
                  0,
                  0,
                  u32(1),
                  box(
                    'avc1',
                    new Uint8Array(6),
                    u16(1),
                    new Uint8Array(16),
                    u16(width),
                    u16(height),
                    u32(0x480000),
                    u32(0x480000),
                    u32(0),
                    u16(1),
                    new Uint8Array(32),
                    u16(0x18),
                    u16(0xffff),
                    box('avcC', avcC),
                    color ? box('colr', str('nclx'), u16(color.primaries), u16(color.transfer), u16(color.matrix), color.full ? 0x80 : 0) : [],
                  ),
                ),
                full('stts', 0, 0, u32(1), u32(n), u32(step)),
                full(
                  'stss',
                  0,
                  0,
                  u32(chunks.filter(c => c.key).length),
                  chunks.flatMap((c, i) => (c.key ? u32(i + 1) : [])),
                ),
                moved
                  ? full(
                      'ctts',
                      0,
                      0,
                      u32(runs.length),
                      runs.flatMap(r => [...u32(r[0]), ...u32(r[1])]),
                    )
                  : [],
                full('stsc', 0, 0, u32(1), u32(1), u32(n), u32(1)),
                full(
                  'stsz',
                  0,
                  0,
                  u32(0),
                  u32(n),
                  chunks.flatMap(c => u32(c.data.length)),
                ),
                full('stco', 0, 0, u32(1), u32(first)),
              ),
            ),
          ),
        ),
      );
    const size = moov(0).length,
      body = chunks.reduce((s, c) => s + c.data.length, 0);
    return [
      Uint8Array.from(ftyp),
      Uint8Array.from(moov(ftyp.length + size + 8)), // the index goes first, so a player can start before the whole file has arrived
      Uint8Array.from([...u32(body + 8), ...str('mdat')]),
      ...chunks.map(c => c.data),
    ];
  };

  /* ---------- compact storage: 16 bits a value within the frame's own range ---------- */
  M.pack = a => {
    let lo = Infinity,
      hi = -Infinity;
    for (let i = 0; i < a.length; i++) {
      const v = a[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!(lo <= hi)) lo = hi = 0;
    const q = new Uint16Array(a.length),
      k = hi > lo ? 65535 / (hi - lo) : 0;
    for (let i = 0; i < a.length; i++) q[i] = Math.round((a[i] - lo) * k);
    return { q, lo, hi };
  };
  M.unpack = (p, out) => {
    const { q, lo, hi } = p,
      a = out && out.length === q.length ? out : new Float32Array(q.length),
      k = (hi - lo) / 65535;
    for (let i = 0; i < q.length; i++) a[i] = lo + q[i] * k;
    return a;
  };

  /* ========== 2. recorder: runs beside the solver when the worker loads this file ========== */
  /* Commands (all through MR.commands):
       movie.arm {every, kind:'steps'|'time'|'iters', fields, cell, layers, now} -> {nodes, nn, frame}   start taking frames
       movie.take {} -> {frames, armed, restarted}                                                    hand over what has been taken
       movie.pace {every} , movie.off {}
     A frame: {step, iter, t, f:{<field>:{node:{q,lo,hi}, cell?, bnd?}}, pos?, L:{<layer>:{...}}, bytes}.
     In 3D only the nodes on the outside are kept (nodes lists them): the inside is never drawn. */
  let R = null;
  const due = S => {
    if (R.kind === 'time') {
      if (S.time < R.next - 1e-6 * R.every) return false;
      while (R.next <= S.time + 1e-6 * R.every) R.next += R.every;
      return true;
    }
    return (R.kind === 'iters' ? S.iter + 1 - R.from : S.step - R.from) % R.every === 0;
  };
  const pick = (a, ids) => {
    if (!ids) return a;
    const o = new Float32Array(ids.length);
    for (let i = 0; i < ids.length; i++) o[i] = a[ids[i]];
    return o;
  };
  M.outerNodes = m => {
    const on = new Uint8Array(m.nodes.length / 3),
      ids = [];
    for (let k = m.fOff[m.nInt]; k < m.fOff[m.nf]; k++) on[m.fN[k]] = 1;
    for (let i = 0; i < on.length; i++) if (on[i]) ids.push(i);
    return Uint32Array.from(ids);
  };
  const plane = (S, o, n) => {
    const X = S.m.nodes,
      L = Math.hypot(...n) || 1,
      d = new Float64Array(X.length / 3);
    for (let i = 0; i < d.length; i++) d[i] = ((X[3 * i] - o[0]) * n[0] + (X[3 * i + 1] - o[1]) * n[1] + (X[3 * i + 2] - o[2]) * n[2]) / L;
    return d;
  };
  function shoot(S, iterNow) {
    const f = {},
      nodes = {}, // node values at full precision, shared by the layers below
      at = name => nodes[name] || (nodes[name] = S.toNodes(S.field(name)));
    let bytes = 64;
    const put = a => {
      const p = M.pack(a);
      bytes += p.q.byteLength;
      return p;
    };
    for (const name of R.fields) {
      const F = S.field(name);
      nodes[name] = S.toNodes(F);
      f[name] = { node: put(pick(nodes[name], R.nodes)) };
      if (R.cell) {
        if (S.m.dim === 2) f[name].cell = put(F.c);
        f[name].bnd = put(F.b);
      }
    }
    const out = { step: S.step, iter: iterNow === undefined ? S.iter : iterNow, t: S.time, f, L: {} };
    // a mesh that moves sends its new shape with the frame
    const X = S.m.nodes;
    if (!R.x || R.x.length !== X.length) R.x = Float64Array.from(X);
    else {
      let moved = R.moved;
      for (let i = 0; !moved && i < X.length; i++) if (X[i] !== R.x[i]) moved = true;
      if (moved) {
        R.moved = true;
        const ids = R.nodes,
          n = ids ? ids.length : X.length / 3,
          p = new Float32Array(3 * n);
        for (let i = 0; i < n; i++) for (let d = 0; d < 3; d++) p[3 * i + d] = X[3 * (ids ? ids[i] : i) + d];
        out.pos = p;
        bytes += p.byteLength;
      }
    }
    for (const id in R.layers) {
      const d = R.layers[id];
      try {
        if (d.kind === 'plane' || d.kind === 'iso') {
          const N = d.kind === 'plane' ? null : at(d.field),
            c = S.cut(d.kind === 'plane' ? plane(S, d.origin, d.normal) : N.map(v => v - d.value), at(d.color || d.field));
          const same = d.kind === 'plane' && !R.moved && R.still[id] && R.still[id] === c.pos.length;
          if (!same) bytes += c.pos.byteLength;
          if (d.kind === 'plane') R.still[id] = c.pos.length;
          out.L[id] = { type: 'tris', pos: same ? null : c.pos, val: put(c.val) };
        } else if (d.kind === 'vectors') {
          if (!R.cells[id]) {
            const c = [];
            for (let i = 0; i < d.pos.length; i += 3) c.push(S.find(d.pos[i], d.pos[i + 1], d.pos[i + 2]));
            R.cells[id] = c;
          }
          const c = R.cells[id],
            vec = new Float32Array(3 * c.length),
            val = new Float32Array(c.length),
            F = S.field(d.color || d.field).c;
          c.forEach((q, i) => {
            if (q < 0) return;
            vec[3 * i] = S.u[q];
            vec[3 * i + 1] = S.v[q];
            vec[3 * i + 2] = S.w[q];
            val[i] = F[q];
          });
          bytes += vec.byteLength;
          out.L[id] = { type: 'vectors', vec, val: put(val) };
        } else if (d.kind === 'lines') {
          const r = S.trace(d.seeds, { field: d.color || d.field, both: !!d.both, max: 1500 });
          for (const l of r.lines) bytes += l.p.byteLength + l.v.byteLength + l.t.byteLength;
          out.L[id] = { type: 'lines', lines: r.lines };
        }
      } catch (e) {
        out.L[id] = null; // an empty isosurface, or a field this moment doesn't have
      }
    }
    out.bytes = bytes;
    R.buf.push(out);
    R.count++;
    return out;
  }
  if (typeof document === 'undefined') {
    MR.commands = MR.commands || {};
    Object.assign(MR.commands, {
      'movie.arm'(ctx, a) {
        const S = ctx.S;
        if (!S) throw Error('Build a mesh first.');
        R = {
          S,
          kind: a.kind === 'time' ? 'time' : a.kind === 'iters' ? 'iters' : 'steps',
          every: a.kind === 'time' ? Math.max(1e-12, +a.every) : Math.max(1, Math.round(+a.every || 1)),
          fields: (a.fields && a.fields.length ? a.fields : ['velocity-magnitude']).slice(0, 12),
          cell: !!a.cell,
          layers: a.layers || {},
          nodes: S.m.dim === 3 ? M.outerNodes(S.m) : null,
          still: {},
          cells: {},
          buf: [],
          count: 0,
        };
        R.from = R.kind === 'iters' ? S.iter : S.step;
        R.next = S.time + R.every;
        let frame = 0;
        if (a.now !== false) frame = shoot(S).bytes;
        return { nodes: R.nodes, nn: S.m.nodes.length / 3, frame, step: S.step, time: S.time };
      },
      'movie.take'() {
        if (!R) return { frames: [], armed: false };
        const r = { frames: R.buf, armed: true, restarted: !!R.restarted, error: R.error || null };
        R.buf = [];
        R.restarted = false;
        R.error = null;
        return r;
      },
      'movie.pace'(ctx, a) {
        if (!R) return false;
        R.every = R.kind === 'time' ? Math.max(1e-12, +a.every) : Math.max(1, Math.round(+a.every));
        const S = ctx.S;
        if (R.kind === 'time') R.next = S.time + R.every;
        else R.from = R.kind === 'iters' ? S.iter : S.step;
        return true;
      },
      // where the solver stands, for naming a view saved between runs
      'movie.now': ctx => (ctx.S ? { iter: ctx.S.iter, step: ctx.S.step, time: ctx.S.time } : null),
      'movie.off'() {
        const r = MR.commands['movie.take']();
        R = null;
        return { ...r, armed: false };
      },
    });
    const safe = (S, i) => {
      try {
        shoot(S, i);
      } catch (e) {
        R.error = e.message; // never let a picture stop the run
      }
    };
    (MR.ext = MR.ext || []).push({
      active: S => !!R && R.S === S,
      init(S) {
        // a new start is a new film
        R.buf = [];
        R.restarted = true;
        R.x = null;
        R.moved = false;
        R.still = {};
        R.from = R.kind === 'iters' ? S.iter : S.step;
        R.next = S.time + R.every;
        R.first = true;
      },
      step(S) {
        if (R.first && R.kind !== 'iters') {
          // the state before the first step, now that boundary values are in place
          R.first = false;
          safe({ __proto__: S, step: S.step - 1, time: S.time - S.s_.run.dt });
        }
      },
      stepped(S) {
        if (R.kind !== 'iters' && due(S)) safe(S);
      },
      after(S) {
        if (R.kind === 'iters' && !S.tr && due(S)) safe(S, S.iter + 1);
      },
    });
  }

  /* search terms, for whichever side draws the list */
  const T = (term, go, alias, field) => ({ term, go, alias: alias.split('|'), ...(field ? { field } : {}) });
  (MR.schemaExt = MR.schemaExt || []).push({
    search: [
      T('Animation', 'animation', 'solution animation|movie|video|film|animate|frames|playback|play back|time history movie'),
      T(
        'Record a run',
        'animation',
        'record|capture frames|execute commands|autosave images|calculation activities|animation sequence|frame every|save every',
      ),
      T('Export a video', 'animation', 'export movie|save video|MP4|WebM|AVI|MPEG|GIF|animated gif|video export|save animation'),
      T('Moving streamlines', 'animation', 'animate pathlines|pathline animation|flow animation|comet|moving particles|streamline animation|pulse'),
      T('Plane sweep', 'animation', 'sweep surface|moving plane|slice animation|cutting plane animation'),
      T('Turntable', 'animation', 'rotate view|spin the model|orbit animation|camera path|fly through|flythrough|key frames|keyframes'),
      T('Scenes', 'scenes', 'scene|saved views|save view|restore view|bookmarks|named view|camera position|view manager'),
      T('Compare results', 'scenes', 'side by side|split screen|two windows|case comparison|before and after|difference plot|compare cases|delta'),
      T(
        'Save a picture',
        'scenes',
        'save picture|hardcopy|screenshot|export image|PNG|image export|figure|print|high resolution|transparent background',
      ),
      T('Title and notes on pictures', 'scenes', 'annotation|annotate|caption|legend on image|watermark|date stamp'),
    ],
  });

  if (typeof document === 'undefined') return; // everything below needs a page

  /* ========== 3. pictures: redraw a view anywhere, at any size ========== */
  const FONT = '"Barlow", system-ui, sans-serif',
    LIGHT = { bg: '#ffffff', ink: '#10211f', dim: '#54655f', line: '#d5dcda', river: '#0e5a5e', spark: '#e8443a' },
    DARK = { bg: '#0d1b1e', ink: '#e6efed', dim: '#94a8a4', line: '#25393d', river: '#2f9a9c', spark: '#ff6a5c' };
  // the page's colours as the browser resolves them right now
  const tokens = () => {
    const el = document.createElement('i'),
      out = {};
    el.style.cssText = 'position:absolute;visibility:hidden';
    document.body.append(el);
    for (const k in LIGHT) {
      el.style.color = '';
      el.style.color = `var(--${k})`;
      const c = getComputedStyle(el).color;
      out[k] = getComputedStyle(document.documentElement)
        .getPropertyValue('--' + k)
        .trim()
        ? c
        : LIGHT[k];
    }
    el.remove();
    return out;
  };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  // hand the browser a turn without the delay of a timer
  const breathe = (() => {
    const c = new MessageChannel(),
      q = [];
    c.port1.onmessage = () => q.shift()();
    return () => new Promise(r => (q.push(r), c.port2.postMessage(0)));
  })();
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const units = (v, unit) => {
    const U = MR.units;
    if (U && U.show && unit)
      try {
        return U.show(v, unit);
      } catch (e) {
        /* an unknown unit is shown as it is */
      }
    return null;
  };
  const digits = (v, span) => {
    if (!Number.isFinite(v)) return '';
    const a = Math.abs(v),
      s = Math.abs(span) || a || 1;
    if (a !== 0 && (Math.max(a, s) >= 1e5 || Math.max(a, s) < 1e-3))
      return v.toExponential(2).replace('e+', 'e').replace('-', '−').replace('e-', 'e−');
    const d = clamp(2 - Math.floor(Math.log10(s)), 0, 6),
      t = v.toFixed(d);
    return (+t === 0 ? (0).toFixed(d) : t).replace('-', '−');
  };
  // numbers for a colour bar, in the units the person chose
  function ticks([lo, hi], n, log, unit) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1),
        v = log ? lo * Math.pow(hi / lo, t) : lo + t * (hi - lo),
        a = units(lo, unit),
        b = units(hi, unit),
        q = units(v, unit),
        num = x =>
          +String(x.text)
            .replace('−', '-')
            .replace(/[^\d.eE+-]/g, '');
      if (q && Number.isFinite(num(q))) {
        // rescale the span through the same conversion so all ticks share their decimals
        const A = num(a),
          B = num(b);
        out.push({ t, text: digits(log ? num(q) : A + t * (B - A), (B - A) / (log ? 1e3 : 2)), unit: q.unit });
      } else out.push({ t, text: digits(v, (hi - lo) / (log ? 1e3 : 2)), unit });
    }
    return out;
  }

  /* A look is everything needed to draw a view again later: geometry, values, options, layers and camera.
     The arrays are shared with the app, which replaces them and never writes into them. */
  const bare = L => {
    const { gpu, tree, span, base, count, step, len, top, gap, shown, ...def } = L;
    return def;
  };
  M.look = (V, about = {}) => ({
    geo: V.geo,
    field: V.field,
    opts: { ...V.fo, range: V.fo.range ? [...V.fo.range] : null },
    set: { ...V.s, zones: { ...V.s.zones } },
    layers: [...V.layers].filter(([id, L]) => L.type !== 'sketch' && !String(id).startsWith('mv-')).map(([id, L]) => [id, bare(L)]),
    camera: V.camera,
    aspect: (V.canvas.clientWidth || 16) / (V.canvas.clientHeight || 9),
    label: 'Result',
    unit: '',
    ...about,
  });

  // a viewer of our own, on a canvas in the page or on a hidden one
  class Screen {
    constructor(canvas, opts) {
      this.hidden = !canvas;
      if (!canvas) {
        this.box = document.createElement('div');
        this.box.style.cssText = 'position:fixed;left:-20000px;top:0;width:640px;height:360px;visibility:hidden;pointer-events:none';
        this.box.setAttribute('aria-hidden', 'true');
        canvas = document.createElement('canvas');
        canvas.style.cssText = 'display:block;width:100%;height:100%';
        this.box.append(canvas);
        document.body.append(this.box);
      }
      this.V = new MR.Viewer(canvas, opts);
      if (!this.V.ok) throw Error(this.V.text || 'This browser cannot draw 3D graphics here.');
      if (this.hidden) this.V.render = () => {}; // drawn only when asked
      this.ids = new Set();
    }
    colors(c) {
      this.V.theme({ bg: c.bg, ink: c.ink, grid: c.line, accent: c.spark, river: c.river });
    }
    // keep: leave the camera alone; range: a colour range that replaces the look's own
    show(look, { keep = false, range } = {}) {
      const V = this.V;
      if (this.geo !== look.geo) {
        V.setGeo(look.geo, { keepView: keep });
        this.geo = look.geo;
      }
      V.set({ ...look.set, repeat: look.set.repeat || null, clip: look.set.clip || null });
      V.setField(look.field, { ...look.opts, range: range || look.opts.range });
      const now = new Set(look.layers.map(l => l[0]));
      for (const id of this.ids) if (!now.has(id)) V.setLayer(id, null);
      for (const [id, def] of look.layers) V.setLayer(id, def);
      this.ids = now;
      this.look = look;
      if (!keep) this.aim(look.camera, look.aspect);
    }
    // the same framing in a frame of another shape: nothing that was visible gets cut off
    aim(cam, aspect, w, h) {
      const c = this.V.canvas,
        now = w && h ? w / h : (c.clientWidth || 16) / (c.clientHeight || 9);
      this.V.camera = { ...cam, h: cam.h * Math.max(1, (aspect || now) / now) };
    }
    // where the model's box lies in this view: [left, right, bottom, top] in metres from the middle
    extent(cam) {
      const V = this.V,
        H = V.canvas.clientHeight || 1,
        W = V.canvas.clientWidth || 1,
        { lo, hi } = (V.geo || this.look.geo).bounds,
        b = [Infinity, -Infinity, Infinity, -Infinity];
      V.camera = cam;
      for (let i = 0; i < 8; i++) {
        const p = V.project([i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]]),
          x = ((p.x - W / 2) / H) * cam.h,
          y = ((H / 2 - p.y) / H) * cam.h;
        b[0] = Math.min(b[0], x);
        b[1] = Math.max(b[1], x);
        b[2] = Math.min(b[2], y);
        b[3] = Math.max(b[3], y);
      }
      return b;
    }
    /* A camera that can circle the whole model without cutting it off, seen from the height and side the person chose.
       When they had zoomed in on a detail, their own framing is kept. */
    orbit(cam, aspect, now) {
      const b = this.extent(cam),
        inside = b[0] > -0.52 * cam.h * aspect && b[1] < 0.52 * cam.h * aspect && b[2] > -0.52 * cam.h && b[3] < 0.52 * cam.h;
      if (!inside) return { ...cam, h: cam.h * Math.max(1, aspect / now) };
      const { lo, hi } = this.V.geo.bounds,
        c = { ...cam, x: (lo[0] + hi[0]) / 2, y: (lo[1] + hi[1]) / 2, z: (lo[2] + hi[2]) / 2 };
      // nearer means larger, so settle the distance in a few rounds
      for (let n = 0; n < 4; n++) {
        let need = 0;
        for (let i = 0; i < 16; i++) {
          const e = this.extent({ ...c, yaw: (i * Math.PI) / 8 });
          need = Math.max(need, 2 * Math.max(-e[2], e[3]), (2 * Math.max(-e[0], e[1])) / now);
        }
        c.h *= (1.06 * need) / c.h;
      }
      return c;
    }
    // like aim, but fill the new frame with the part of the model that was in view
    snug(cam, aspect, w, h) {
      const V = this.V,
        g = V.geo,
        now = w / h;
      this.aim(cam, aspect, w, h);
      if (!g || !V._axes || Math.abs(now / (aspect || now) - 1) < 0.02) return;
      const b = this.extent(cam),
        m = 0.035 * Math.max(b[1] - b[0], b[3] - b[2]),
        a = [
          Math.max(-(cam.h * aspect) / 2, b[0] - m),
          Math.min((cam.h * aspect) / 2, b[1] + m),
          Math.max(-cam.h / 2, b[2] - m),
          Math.min(cam.h / 2, b[3] + m),
        ];
      if (!(a[1] > a[0] && a[3] > a[2])) return this.aim(cam, aspect, w, h);
      const [r, u] = V._axes(),
        cx = (a[0] + a[1]) / 2,
        cy = (a[2] + a[3]) / 2;
      V.camera = {
        ...cam,
        x: cam.x + cx * r[0] + cy * u[0],
        y: cam.y + cx * r[1] + cy * u[1],
        z: cam.z + cx * r[2] + cy * u[2],
        h: Math.max(a[3] - a[2], (a[1] - a[0]) / now),
      };
    }
    // paint w by h pixels right now; density is how thick lines and marks are drawn
    async paint(w, h, density, solid = true) {
      const V = this.V,
        c = V.canvas;
      if (this.hidden) {
        this.box.style.width = w / density + 'px';
        this.box.style.height = h / density + 'px';
      }
      if (solid && V._paint) {
        if (c.width !== w) c.width = w;
        if (c.height !== h) c.height = h;
        V._paint(null, w, h, density, true);
        return c;
      }
      return createImageBitmap(await V.snapshot(density, { bg: solid }));
    }
    close() {
      this.V.destroy();
      if (this.box) this.box.remove();
    }
  }
  M.Screen = Screen;

  /* ---------- the sheet around the picture: title, colour bar, notes, clock ---------- */
  // where everything goes on a w by h sheet; k is the size of one design pixel
  function plan(w, h, k, o) {
    const pad = Math.round(16 * k),
      top = o.title ? Math.round((o.sub ? 64 : 44) * k) : o.sub ? Math.round(36 * k) : 0,
      foot = o.notes ? Math.round(34 * k) : 0,
      side = o.bar && o.barAt !== 'below' ? Math.round(104 * k) : 0,
      low = o.bar && o.barAt === 'below' ? Math.round(58 * k) : 0;
    const plot = { x: 0, y: top, w: w - side, h: h - top - foot - low };
    return { w, h, k, pad, top, foot, side, low, plot };
  }
  // the sheet that leaves pw by ph pixels for the picture
  function around(pw, ph, k, o) {
    const p = plan(0, 0, k, o);
    return plan(pw + p.side, ph + p.top + p.foot + p.low, k, o);
  }
  const cut = (x, text, max) => {
    if (x.measureText(text).width <= max) return text;
    let n = text.length;
    while (n > 1 && x.measureText(text.slice(0, n) + '…').width > max) n--;
    return text.slice(0, n).trimEnd() + '…';
  };
  // the colours of a bar, whole pixels at a time so no seams show
  function strip(x, b, N, L, put) {
    const n = Math.round(L);
    for (let a = 0, last = -1, from = 0; a <= n; a++) {
      const i = a === n ? -2 : Math.min(N - 1, Math.floor(((a + 0.5) / n) * N));
      if (i === last) continue;
      if (last >= 0) {
        x.fillStyle = b.V.colorAt(b.map, (last + 0.5) / N);
        put(from, a - from);
      }
      last = i;
      from = a;
    }
  }
  // o: {title, sub, notes, bar: {V, range, log, bands, label, unit}, barAt, colors, clear}
  function sheet(x, P, o) {
    const { w, h, k, pad, plot } = P,
      c = o.colors;
    if (o.clear) x.clearRect(0, 0, w, h);
    else {
      x.fillStyle = c.bg;
      x.fillRect(0, 0, w, h);
    }
    x.textBaseline = 'alphabetic';
    x.textAlign = 'left';
    const room = w - 2 * pad - (o.clock ? 190 * k : 0);
    if (o.title) {
      x.fillStyle = c.ink;
      x.font = `600 ${22 * k}px ${FONT}`;
      x.fillText(cut(x, o.title, room), pad, 30 * k);
    }
    if (o.sub) {
      x.fillStyle = c.dim;
      x.font = `500 ${14 * k}px ${FONT}`;
      x.fillText(cut(x, o.sub, room), pad, (o.title ? 51 : 24) * k);
    }
    if (o.notes) {
      x.fillStyle = c.dim;
      x.font = `500 ${13 * k}px ${FONT}`;
      x.fillText(cut(x, o.notes, w - 2 * pad), pad, h - 13 * k);
    }
    if (o.bar) {
      const b = o.bar,
        N = b.bands > 0 ? b.bands : 256,
        t = ticks(b.range, b.bands > 0 && b.bands <= 8 ? b.bands + 1 : 6, b.log, b.unit),
        unit = (t[0] && t[0].unit) || b.unit || '';
      x.font = `500 ${13 * k}px ${FONT}`;
      if (o.barAt === 'below') {
        const L = Math.min(plot.w - 2 * pad, 560 * k),
          X = plot.x + (plot.w - L) / 2,
          Y = plot.y + plot.h + 12 * k,
          T = 12 * k;
        strip(x, b, N, L, (a, n) => x.fillRect(Math.round(X) + a, Math.round(Y), n, Math.round(T)));
        x.strokeStyle = c.dim;
        x.lineWidth = Math.max(1, k);
        x.textAlign = 'center';
        x.fillStyle = c.ink;
        for (const q of t) {
          const a = X + q.t * L;
          x.beginPath();
          x.moveTo(a, Y + T);
          x.lineTo(a, Y + T + 4 * k);
          x.stroke();
          x.fillText(q.text, a, Y + T + 18 * k);
        }
        if (unit) {
          x.textAlign = 'left';
          x.fillStyle = c.dim;
          x.fillText(unit, Math.min(X + L + 26 * k, plot.x + plot.w - pad - x.measureText(unit).width), Y + T);
        }
      } else {
        const L = Math.min(plot.h * 0.74, 380 * k),
          X = w - P.side + 14 * k,
          Y = plot.y + (plot.h - L) / 2 + 8 * k,
          T = 13 * k;
        strip(x, b, N, L, (a, n) => x.fillRect(Math.round(X), Math.round(Y + L) - a - n, Math.round(T), n));
        x.strokeStyle = c.dim;
        x.lineWidth = Math.max(1, k);
        x.fillStyle = c.ink;
        for (const q of t) {
          const a = Y + L - q.t * L;
          x.beginPath();
          x.moveTo(X + T, a);
          x.lineTo(X + T + 4 * k, a);
          x.stroke();
          x.fillText(q.text, X + T + 8 * k, a + 4.5 * k);
        }
        x.fillStyle = c.dim;
        if (unit) x.fillText(cut(x, unit, P.side - 16 * k), X, Y - 12 * k);
      }
    }
    x.textAlign = 'left';
  }
  // the clock in the top right corner; drawn again for every frame of a film
  function clock(x, P, text, c) {
    if (!text) return;
    const { k, w, pad, top } = P;
    x.font = `600 ${17 * k}px ${FONT}`;
    x.textBaseline = 'alphabetic';
    x.textAlign = 'right';
    const y = top ? 30 * k : 28 * k,
      b = x.measureText(text).width;
    if (!top) {
      x.fillStyle = c.bg;
      x.globalAlpha = 0.82;
      x.fillRect(w - pad - b - 8 * k, 10 * k, b + 16 * k, 26 * k);
      x.globalAlpha = 1;
    }
    x.fillStyle = c.ink;
    x.fillText(text, w - pad, y);
    x.textAlign = 'left';
  }
  M.colorsFor = way => (way === 'white' || way === 'clear' ? LIGHT : way === 'dark' ? DARK : tokens());
  const barOf = (V, look, range) => ({ V, map: V.fo.map, range: range || V.range, log: V.fo.log, bands: V.fo.bands | 0, unit: look.unit });
  const fonts = () => (document.fonts ? Promise.all([`600 20px Barlow`, `500 14px Barlow`].map(f => document.fonts.load(f).catch(() => 0))) : null);

  // one picture. o: {scale, size?: [w, h], bar, barAt, title, sub, notes, back: 'screen'|'white'|'dark'|'clear'}
  M.picture = async (look, o) => {
    await fonts();
    const S = new Screen();
    try {
      const k = o.scale || 2,
        c = M.colorsFor(o.back),
        text = { title: o.title, sub: o.sub, notes: o.notes, bar: !!o.bar && !!look.field, barAt: o.barAt };
      S.colors(c);
      const pw = Math.round((o.size ? o.size[0] : 960) * k),
        ph = Math.round((o.size ? o.size[1] : 960 / (look.aspect || 1.6)) * k),
        P = around(pw, ph, k, text);
      const top =
        MR.Viewer && S.V.gl
          ? Math.min(S.V.gl.getParameter(S.V.gl.MAX_RENDERBUFFER_SIZE), S.V.gl.getParameter(S.V.gl.MAX_VIEWPORT_DIMS)[0], 8192)
          : 4096;
      if (Math.max(P.w, P.h) > top) throw Error(`This browser can draw at most ${top} pixels across. Choose a smaller size.`);
      S.show(look);
      const pic = await S.paint(P.plot.w, P.plot.h, k, o.back !== 'clear');
      const cv = document.createElement('canvas');
      cv.width = P.w;
      cv.height = P.h;
      const x = cv.getContext('2d');
      sheet(x, P, { ...text, colors: c, clear: o.back === 'clear', bar: text.bar ? barOf(S.V, look) : null });
      // paint again: laying out the sheet may have let the browser clear the drawing buffer
      x.drawImage(o.back === 'clear' ? pic : await S.paint(P.plot.w, P.plot.h, k), P.plot.x, P.plot.y, P.plot.w, P.plot.h);
      const blob = await new Promise((d, f) =>
        cv.toBlob(b => (b ? d(b) : f(Error('The picture is too large for this browser. Choose a smaller size.'))), 'image/png'),
      );
      blob.w = P.w;
      blob.h = P.h;
      return blob;
    } finally {
      S.close();
    }
  };

  /* ========== 4. video ========== */
  const H264 = ['avc1.640028', 'avc1.4d0028', 'avc1.42002a', 'avc1.640033', 'avc1.42001f'],
    WEBM = [
      ['vp09.00.41.08', 'V_VP9'],
      ['vp09.00.31.08', 'V_VP9'],
      ['vp09.00.51.08', 'V_VP9'],
      ['vp8', 'V_VP8'],
    ];
  const rate = (w, h, fps) => Math.round(clamp(w * h * fps * 0.14, 1.2e6, 3e7));
  const config = (codec, w, h, fps) => ({
    codec,
    width: w,
    height: h,
    framerate: fps,
    bitrate: rate(w, h, fps),
    latencyMode: 'quality',
    ...(/^avc/.test(codec) ? { avc: { format: 'avc' } } : {}),
  });
  async function codecFor(kind, w, h, fps) {
    if (typeof VideoEncoder === 'undefined') return null;
    for (const c of kind === 'mp4' ? H264.map(c => [c]) : WEBM)
      try {
        const r = await VideoEncoder.isConfigSupported(config(c[0], w, h, fps));
        if (r && r.supported) return c;
      } catch (e) {
        /* this browser doesn't know the codec */
      }
    return null;
  }
  const live = kind => {
    if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return null;
    return (
      (kind === 'mp4' ? ['video/mp4;codecs=avc1.42E01E', 'video/mp4'] : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']).find(t =>
        MediaRecorder.isTypeSupported(t),
      ) || null
    );
  };
  // what this browser can really write, best first
  M.formats = async (w = 1280, h = 720, fps = 30) => {
    const out = [];
    for (const [id, label] of [
      ['mp4', 'MP4 video'],
      ['webm', 'WebM video'],
    ]) {
      const c = await codecFor(id, w, h, fps);
      if (c) out.push({ id, label, how: 'fast' });
      else if (live(id)) out.push({ id, label, how: 'live' });
    }
    out.push({ id: 'gif', label: 'Animated GIF', how: 'fast' }, { id: 'png', label: 'PNG frames (.zip)', how: 'fast' });
    return out;
  };
  const H273 = {
    primaries: { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 },
    transfer: { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13, linear: 8, pq: 16, hlg: 18 },
    matrix: { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 },
  };
  const colorOf = s =>
    s && s.matrix
      ? {
          primaries: H273.primaries[s.primaries] || 1,
          transfer: H273.transfer[s.transfer] || 1,
          matrix: H273.matrix[s.matrix] ?? 1,
          full: !!s.fullRange,
        }
      : null;

  /* frame(i) must leave picture i on the canvas (it may return a promise). job: {canvas, n, fps, kind, frame, onProgress(done, total), stop()} -> Blob */
  M.encode = async job => {
    const { canvas, n, fps, kind, frame, onProgress = () => {}, stop = () => false } = job,
      w = canvas.width,
      h = canvas.height,
      halt = () => {
        if (stop()) throw Object.assign(Error('Stopped.'), { stopped: true });
      };
    if (kind === 'gif') {
      const x = canvas.getContext('2d'),
        g = new M.Gif(w, h),
        look = Math.min(n, 8);
      for (let i = 0; i < look; i++) {
        halt();
        await frame(Math.floor((i * n) / look));
        g.learn(x.getImageData(0, 0, w, h).data);
        await breathe();
      }
      g.begin();
      for (let i = 0; i < n; i++) {
        halt();
        await frame(i);
        g.add(x.getImageData(0, 0, w, h).data, 1 / fps);
        onProgress(i + 1, n);
        await breathe();
      }
      return new Blob(g.end(), { type: 'image/gif' });
    }
    if (kind === 'png') {
      const files = [],
        wide = String(n).length;
      for (let i = 0; i < n; i++) {
        halt();
        await frame(i);
        const b = await new Promise((d, f) =>
          canvas.toBlob(b => (b ? d(b) : f(Error('A frame could not be saved. Choose a smaller size.'))), 'image/png'),
        );
        files.push({ name: `frame-${String(i + 1).padStart(Math.max(4, wide), '0')}.png`, data: new Uint8Array(await b.arrayBuffer()) });
        onProgress(i + 1, n);
      }
      return new Blob(M.zip(files), { type: 'application/zip' });
    }
    const codec = await codecFor(kind, w, h, fps);
    if (codec) {
      const chunks = [];
      let meta = null,
        fail = null;
      const enc = new VideoEncoder({
        output(c, m) {
          if (m && m.decoderConfig) meta = m.decoderConfig;
          const data = new Uint8Array(c.byteLength);
          c.copyTo(data);
          chunks.push({ data, key: c.type === 'key', ms: c.timestamp / 1000 });
        },
        error(e) {
          fail = e;
        },
      });
      enc.configure(config(codec[0], w, h, fps));
      try {
        const every = Math.max(1, Math.round(fps * 2));
        for (let i = 0; i < n; i++) {
          halt();
          if (fail) throw fail;
          await frame(i);
          const f = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
          enc.encode(f, { keyFrame: i % every === 0 });
          f.close();
          while (enc.encodeQueueSize > 6 && !fail) await wait(2);
          onProgress(i + 1, n);
          await breathe();
        }
        await enc.flush();
        if (fail) throw fail;
      } catch (e) {
        if (e.stopped) throw e;
        throw Error('This browser stopped while writing the video. Try a smaller size, or another format.');
      } finally {
        if (enc.state !== 'closed') enc.close();
      }
      const color = colorOf(meta && meta.colorSpace);
      if (kind === 'mp4') {
        const d = meta.description,
          avcC = d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
        return new Blob(M.mp4(chunks, { width: w, height: h, fps, avcC, color }), { type: 'video/mp4' });
      }
      return new Blob(M.webm(chunks, { width: w, height: h, fps, codec: codec[1], color }), { type: 'video/webm' });
    }
    // no frame-by-frame encoder: film the canvas in real time
    const type = live(kind);
    if (!type) throw Error('This browser cannot write that kind of video. Choose GIF or PNG frames.');
    await frame(0);
    const stream = canvas.captureStream(0),
      track = stream.getVideoTracks()[0],
      rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: rate(w, h, fps) }),
      bits = [],
      done = new Promise((d, f) => {
        rec.ondataavailable = e => e.data.size && bits.push(e.data);
        rec.onstop = d;
        rec.onerror = () => f(Error('This browser stopped while writing the video. Try a smaller size, or another format.'));
      });
    rec.start();
    const t0 = performance.now();
    try {
      for (let i = 0; i < n; i++) {
        halt();
        await frame(i);
        track.requestFrame ? track.requestFrame() : stream.requestFrame();
        onProgress(i + 1, n);
        await wait(Math.max(0, t0 + ((i + 1) * 1000) / fps - performance.now()));
      }
    } finally {
      rec.stop();
    }
    await done;
    return new Blob(bits, { type: type.split(';')[0] });
  };

  /* ========== 5. what the rest of the app tells us ========== */
  const viewerOf = app => (app.viewer && app.viewer.canvas ? app.viewer : M.main && M.main.ok ? M.main : null);
  // without app.viewer, remember the first viewer that is given a mesh and isn't ours
  (function watch(tries) {
    const P = MR.Viewer && MR.Viewer.prototype;
    if (!P) {
      if (tries) setTimeout(watch, 200, tries - 1);
      return;
    }
    const set = P.setGeo;
    P.setGeo = function (...a) {
      if (!M.main && !this.canvas.closest('.mv-own') && !this.canvas.closest('[aria-hidden]')) M.main = this;
      return set.apply(this, a);
    };
  })(50);
  const fieldInfo = id => {
    const f = ((MR.schema && MR.schema.fields) || []).find(f => f.id === id),
      a = M.app;
    if (f) return f;
    // a field the person wrote as an expression: the app knows its name
    if (id && a && a.fieldLabel) return { id, label: String(a.fieldLabel(id) || id), unit: (a.unitOf && a.unitOf(id)) || '' };
    return { id, label: id && id.startsWith('=') ? id.slice(1).trim() : String(id || 'Result').replace(/-/g, ' '), unit: '' };
  };
  const fieldsNow = app =>
    ((MR.schema && MR.schema.fields) || []).filter(f => {
      try {
        return !f.show || f.show(app.setup, app.geo);
      } catch (e) {
        return false;
      }
    });
  const templateOf = app => {
    const r = app.recipe || {},
      t = (MR.templates || []).find(t => t.id === r.template);
    return (app.name && app.name !== 'Untitled' && String(app.name)) || (t && t.name) || (app.geo && app.geo.name) || 'Case';
  };
  const last = { iter: 0, step: 0, time: 0 };
  // the newest sample in a progress event, whichever way it is wrapped
  const newest = e => {
    const s =
      e &&
      (Array.isArray(e.samples)
        ? e.samples[e.samples.length - 1]
        : Array.isArray(e.iter)
          ? { iter: e.iter.at(-1), step: [].concat(e.step).at(-1), time: [].concat(e.time).at(-1) }
          : e);
    return s && Number.isFinite(s.iter) ? s : null;
  };
  const isTransient = app => !!(app.setup && app.setup.general && app.setup.general.time === 'transient');
  // a moment in time, with just the decimals the time step needs
  const seconds = (t, step) => {
    let d = 0;
    const s = step > 0 ? step : Math.max(Math.abs(t), 1e-3) / 100;
    while (d < 9 && Math.abs(+s.toFixed(d) - s) > 2e-3 * s) d++;
    return d > 7 || (step > 0 && step < 1e-6) ? `${t.toExponential(3).replace('e-', 'e−')} s` : `${t.toFixed(step > 0 ? d : Math.min(d, 4))} s`;
  };
  const moment = (w, tr, dt) => (tr ? `t = ${seconds(w.time, dt)}` : w.iter ? `iteration ${w.iter.toLocaleString('en-US')}` : 'not solved yet');
  const VISC = {
    laminar: 'laminar',
    inviscid: 'inviscid',
    sa: 'Spalart-Allmaras',
    ke: 'k-epsilon',
    rng: 'RNG k-epsilon',
    sst: 'SST k-omega',
    les: 'LES',
  };
  const notesFor = app => {
    const s = app.setup || {},
      v = s.models && s.models.visc,
      opt = ((MR.schema && MR.schema.panels) || []).flatMap(p => p.fields || []).find(f => f.path === 'models.visc'),
      name = VISC[v] || ((opt && (opt.options || []).find(o => o[0] === v)) || [])[1] || v,
      n = app.geo && app.geo.nc;
    return [templateOf(app), n && `${n.toLocaleString('en-US')} cells`, name, s.material && s.material.name].filter(Boolean).join('  ·  ');
  };
  const whenOf = (app, V) => {
    const f = V && V.field;
    return f && Number.isFinite(f.iter) ? { iter: f.iter, step: f.step, time: f.time } : { ...last };
  };
  // the look on screen, with its name and moment
  const lookNow = app => {
    const V = viewerOf(app);
    if (!V || !V.geo) throw Error('Build a mesh first, so there is something to show.');
    const id = V.field && V.field.name,
      info = fieldInfo(id),
      when = whenOf(app, V);
    return M.look(V, {
      fieldId: id || null,
      label: V.field ? info.label : 'Mesh',
      unit: V.field ? info.unit || '' : '',
      when,
      transient: isTransient(app),
      case: templateOf(app),
      notes: notesFor(app),
      moment: moment(when, isTransient(app), app.setup && +app.setup.run.dt),
    });
  };

  /* ========== 6. clips: things that can be played ========== */
  /* A clip: {id, name, note, kind, look, n (pictures; 0 means smooth), seconds, loop, bytes, field?, fields?, moves?,
       apply(screen, i, opts)   i is a picture number, or a position 0..1 when n is 0
       stamp(i)                 text for the clock, or ''
       range()}                 the colour range that covers the whole clip */
  let serial = 0;
  const clip = c => ({ id: ++serial, n: 0, seconds: 4, loop: true, bytes: 0, stamp: () => '', range: () => null, note: '', ...c });

  /* ---------- a recorded run ---------- */
  class Recorded {
    constructor(look, fields, nodes, nn, tr) {
      Object.assign(this, { id: ++serial, kind: 'run', name: tr ? 'Recorded run' : 'Convergence', look, loop: true, bytes: 0 });
      this.fields = fields;
      this.field = fields[0];
      this.nodes = nodes; // in 3D: which nodes were kept
      this.nn = nn;
      this.transient = tr;
      this.frames = [];
      this.known = {}; // shape of each plane, shared by the frames that didn't change it
    }
    add(f) {
      for (const id in f.L) {
        const L = f.L[id];
        if (L && L.type === 'tris') L.pos ? (this.known[id] = L.pos) : (L.pos = this.known[id]);
      }
      this.frames.push(f);
      this.bytes += f.bytes;
    }
    // keep the whole run at half the pace when memory runs short
    thin() {
      const last = this.frames.length - 1;
      this.frames = this.frames.filter((f, i) => i % 2 === 0 || i === last);
      this.bytes = this.frames.reduce((s, f) => s + f.bytes, 0);
    }
    get n() {
      return this.frames ? this.frames.length : 0;
    }
    set n(v) {}
    get seconds() {
      return Math.max(0.05, this.n / 20);
    }
    set seconds(v) {}
    get note() {
      const a = this.frames && this.frames[0],
        b = this.frames && this.frames[this.n - 1];
      if (!a) return 'No frames yet';
      return this.transient
        ? `${this.n} frames, ${seconds(a.t, this.dt)} to ${seconds(b.t, this.dt)}`
        : `${this.n} frames, iteration ${a.iter} to ${b.iter}`;
    }
    set note(v) {}
    stamp(i) {
      const f = this.frames[clamp(Math.round(i), 0, this.n - 1)];
      return !f ? '' : this.transient ? `t = ${seconds(f.t, this.dt)}` : `Iteration ${f.iter}`;
    }
    range() {
      let lo = Infinity,
        hi = -Infinity;
      for (const f of this.frames) {
        const d = f.f[this.field];
        if (!d) continue;
        lo = Math.min(lo, d.node.lo);
        hi = Math.max(hi, d.node.hi);
      }
      return lo <= hi ? [lo, hi] : null;
    }
    spread(p, out) {
      // outside nodes back to their places in the full list
      if (!this.nodes) return M.unpack(p, out);
      const a = out || new Float32Array(this.nn),
        k = (p.hi - p.lo) / 65535;
      for (let i = 0; i < this.nodes.length; i++) a[this.nodes[i]] = p.lo + p.q[i] * k;
      return a;
    }
    apply(S, i, { range } = {}) {
      const f = this.frames[clamp(Math.round(i), 0, this.n - 1)],
        d = f && f.f[this.field];
      if (!d) return;
      const V = S.V,
        t = S.tmp && S.tmp.of === this.id ? S.tmp : (S.tmp = { of: this.id });
      if (f.pos || t.moved) {
        const g = this.look.geo,
          pos = f.pos ? (this.nodes ? Float32Array.from(g.pos) : f.pos) : g.pos;
        if (f.pos && this.nodes)
          for (let q = 0; q < this.nodes.length; q++) for (let c = 0; c < 3; c++) pos[3 * this.nodes[q] + c] = f.pos[3 * q + c];
        V.setGeo({ ...g, pos }, { keepView: true });
        S.geo = null;
        t.moved = true;
      }
      const w = { name: this.field, min: d.node.lo, max: d.node.hi };
      w.node = t.node = this.spread(d.node, t.node);
      if (d.cell) w.cell = t.cell = M.unpack(d.cell, t.cell);
      if (d.bnd) w.bnd = t.bnd = M.unpack(d.bnd, t.bnd);
      V.setField(w, { ...this.look.opts, range: range || null });
      for (const id in f.L) {
        const L = f.L[id],
          style = (this.look.layers.find(l => l[0] === id) || [])[1] || {};
        if (!L) V.setLayer(id, null);
        else if (L.type === 'tris') V.setLayer(id, { ...style, type: 'tris', pos: L.pos, val: M.unpack(L.val) });
        else if (L.type === 'vectors') V.setLayer(id, { ...style, type: 'vectors', vec: L.vec, val: M.unpack(L.val) });
        else V.setLayer(id, { ...style, type: 'lines', lines: L.lines });
        S.ids.add(id);
      }
    }
  }

  /* ---------- streaks running along streamlines ---------- */
  // part of a path between two times, with the ends cut exactly
  M.piece = (l, a, b) => {
    const t = l.t,
      n = t.length,
      P = [],
      W = [];
    if (n < 2 || b <= t[0] || a >= t[n - 1]) return null;
    a = Math.max(a, t[0]);
    b = Math.min(b, t[n - 1]);
    if (!(b > a)) return null;
    let i = 0,
      j = n - 1;
    while (j - i > 1) {
      const m = (i + j) >> 1;
      t[m] <= a ? (i = m) : (j = m);
    }
    const put = (k, u) => {
      for (let q = 0; q < 3; q++) P.push(l.p[3 * k + q] + u * (l.p[3 * k + 3 + q] - l.p[3 * k + q]));
      W.push(l.v ? l.v[k] + u * (l.v[k + 1] - l.v[k]) : 0);
    };
    put(i, (a - t[i]) / (t[i + 1] - t[i] || 1));
    for (i++; i < n - 1 && t[i] < b; i++) {
      P.push(l.p[3 * i], l.p[3 * i + 1], l.p[3 * i + 2]);
      W.push(l.v ? l.v[i] : 0);
    }
    put(i - 1, (b - t[i - 1]) / (t[i] - t[i - 1] || 1));
    return { p: Float32Array.from(P), v: Float32Array.from(W) };
  };
  /* In 3D, boundaries that wrap around the whole domain would hide what goes on inside, so they turn to glass.
     A body in the stream stays solid. */
  M.glass = (look, clear = 0.14) => {
    const g = look.geo;
    if (g.dim !== 3) return look.set;
    const zones = { ...look.set.zones },
      size = g.bounds.hi.map((v, k) => v - g.bounds.lo[k]);
    for (const z of g.zones) {
      if (zones[z.name] === false || zones[z.name] === 0) continue;
      const lo = [Infinity, Infinity, Infinity],
        hi = [-Infinity, -Infinity, -Infinity];
      for (const v of z.tri)
        for (let k = 0; k < 3; k++) {
          const x = g.pos[3 * v + k];
          if (x < lo[k]) lo[k] = x;
          if (x > hi[k]) hi[k] = x;
        }
      const wide = size.filter((s, k) => hi[k] - lo[k] > 0.9 * s).length;
      if (wide >= 2) zones[z.name] = Math.min(clear, zones[z.name] === true || zones[z.name] === undefined ? 1 : +zones[z.name]);
    }
    return { ...look.set, zones, mesh: false };
  };
  function streaks(look, lines, { pulses = 6, length = 0.4, width = 3, seconds = 2, own } = {}) {
    // forward paths only, each on its own clock; very slow stragglers don't set the pace
    const L = lines.filter(l => l.t && l.t.length > 2 && l.t[l.t.length - 1] > 0),
      ends = L.map(l => l.t[l.t.length - 1]).sort((a, b) => a - b),
      T = ends[Math.floor(0.7 * (ends.length - 1))] || 1,
      gap = T / pulses,
      base = { ...look, set: M.glass(look), layers: look.layers.filter(([id, d]) => d.type !== 'lines' && d.type !== 'vectors') };
    base.layers.push(['mv-paths', { type: 'lines', lines: L, width: 1, opacity: 0.35, ...(own ? { color: own } : {}) }]);
    if (!L.length) throw Error('There are no streamlines to follow. Choose another boundary to start from.');
    return clip({
      kind: 'streaks',
      name: 'Moving streamlines',
      note: `${L.length} paths, repeats without a jump`,
      look: base,
      seconds,
      bytes: L.reduce((s, l) => s + 5 * l.t.length * 4, 0),
      range: () => base.opts.range || (base.field ? [base.field.min, base.field.max] : null),
      apply(S, u) {
        const out = [],
          at = (u % 1) * gap;
        for (const l of L) {
          const end = Math.min(l.t[l.t.length - 1], 4 * T);
          for (let q = at; q < end + length * gap; q += gap) {
            const s = M.piece(l, q - length * gap, Math.min(q, end));
            if (s) out.push(s);
          }
        }
        S.V.setLayer('mv-streaks', { type: 'lines', lines: out, width, color: own || S.V.canvas.dataset.ink });
        S.ids.add('mv-streaks');
      },
    });
  }

  /* ---------- a plane or a value sweeping through the result ---------- */
  function sweep(look, kind, shots, { name, note, back = true, seconds = 5, stamp }) {
    const n = shots.length,
      path = back && n > 2 ? [...shots.keys(), ...[...shots.keys()].slice(1, -1).reverse()] : [...shots.keys()],
      bytes = shots.reduce(
        (s, q) => s + (q.pos ? q.pos.byteLength + q.val.byteLength : (q.lines || []).reduce((a, l) => a + l.p.byteLength * 1.7, 0)),
        0,
      );
    return clip({
      kind,
      name,
      note,
      look,
      n: path.length,
      seconds,
      bytes,
      range: () => look.opts.range || (look.field ? [look.field.min, look.field.max] : null),
      stamp: i => stamp(path[clamp(Math.round(i), 0, path.length - 1)]),
      apply(S, i) {
        const q = shots[path[clamp(Math.round(i), 0, path.length - 1)]];
        S.V.setLayer(
          'mv-sweep',
          q.lines
            ? { type: 'lines', lines: q.lines, width: 2.4, range: this.range() }
            : { type: 'tris', pos: q.pos, val: q.val, light: kind === 'iso', range: this.range() },
        );
        S.ids.add('mv-sweep');
      },
    });
  }

  /* ---------- moving the camera ---------- */
  function turn(look, { degrees = 360, seconds = 8 } = {}) {
    const full = Math.abs(degrees) >= 360,
      a = (degrees * Math.PI) / 180;
    return clip({
      kind: 'turn',
      name: full ? 'Turn around' : 'Swing',
      note: full ? 'One full turn, repeats without a jump' : `${Math.abs(degrees)}° each way`,
      look,
      seconds,
      moves: true,
      range: () => look.opts.range,
      apply(S, u, { camera, aspect } = {}) {
        const c = camera || look.camera,
          el = S.V.canvas,
          now = S.size ? S.size[0] / S.size[1] : (el.clientWidth || 16) / (el.clientHeight || 9),
          key = JSON.stringify(c) + now.toFixed(3);
        // work out a framing that holds all the way round, once per camera and shape
        if (S.orbitKey !== key) {
          S.orbitKey = key;
          S.orbitCam = S.orbit(c, (camera ? aspect : look.aspect) || now, now);
        }
        S.V.camera = { ...S.orbitCam, yaw: c.yaw + (full ? a * u : a * Math.sin(2 * Math.PI * u)) };
      },
    });
  }
  // glide through saved cameras, easing in and out of each
  M.glide = (A, B, t) => {
    const e = t * t * (3 - 2 * t),
      k = Math.log(B.h / A.h),
      m = Math.abs(k) > 1e-6 ? (Math.exp(k * e) - 1) / (Math.exp(k) - 1) : e,
      mix = (a, b, s) => a + (b - a) * s,
      dy = ((((B.yaw - A.yaw) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
    return {
      x: mix(A.x, B.x, m),
      y: mix(A.y, B.y, m),
      z: mix(A.z, B.z, m),
      h: A.h * Math.exp(k * e),
      yaw: A.yaw + dy * e,
      pitch: mix(A.pitch, B.pitch, e),
    };
  };
  function path(look, stops, { seconds = 3, round = false } = {}) {
    const S0 = round ? [...stops, stops[0]] : stops;
    return clip({
      kind: 'path',
      name: 'Camera path',
      note: stops.map(s => s.name).join(' to '),
      look,
      seconds: seconds * (S0.length - 1),
      loop: round,
      moves: true,
      range: () => look.opts.range,
      apply(S, u) {
        const q = clamp(u, 0, 1) * (S0.length - 1),
          i = Math.min(S0.length - 2, Math.floor(q));
        S.aim(M.glide(S0[i].camera, S0[i + 1].camera, q - i), S0[i].aspect, ...(S.size || []));
      },
    });
  }

  /* ========== 7. recording a run, page side ========== */
  /* The worker part takes frames at the exact step. When it isn't loaded, ask for the fields as progress events pass the mark. */
  const rec = {
    on: false,
    exact: false,
    clip: null,
    note: '',
    set: { every: 5, kind: 'steps', fields: null, layers: true, limit: 256, full: 'thin' },
    changed() {},
  };
  // which layers can follow the flow, and how the worker should remake them
  function followable(V) {
    const out = {};
    for (const [id, L] of V.layers) {
      if (L.hidden || String(id).startsWith('mv-')) continue;
      if (L.type === 'vectors' && L.pos && L.pos.length < 60000) out[id] = { kind: 'vectors', pos: Array.from(L.pos) };
      else if (L.type === 'lines' && L.lines && L.lines.length && L.lines.length <= 400 && L.lines[0].t && L.lines[0].t.length > 2) {
        const seen = new Set(),
          seeds = [];
        for (const l of L.lines) {
          const s = [l.p[0], l.p[1], l.p[2]],
            k = s.join();
          if (!seen.has(k)) seen.add(k), seeds.push(s);
        }
        out[id] = { kind: 'lines', seeds, both: seeds.length < L.lines.length };
      } else if (L.type === 'tris' && L.pos && L.pos.length) {
        const p = flat(L.pos);
        if (p) out[id] = { kind: 'plane', ...p };
        else if (Number.isFinite(L.value) && L.field) out[id] = { kind: 'iso', field: L.field, value: L.value, color: L.colorBy };
      }
    }
    return out;
  }
  // the plane a set of triangles lies in, or null when they don't
  function flat(X) {
    let best = null,
      area = 0;
    for (let i = 0; i + 8 < X.length; i += 9 * Math.max(1, Math.floor(X.length / 9 / 400))) {
      const u = [X[i + 3] - X[i], X[i + 4] - X[i + 1], X[i + 5] - X[i + 2]],
        v = [X[i + 6] - X[i], X[i + 7] - X[i + 1], X[i + 8] - X[i + 2]],
        n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
        a = Math.hypot(...n);
      if (a > area) {
        area = a;
        best = { origin: [X[i], X[i + 1], X[i + 2]], normal: n.map(q => q / a) };
      }
    }
    if (!best) return null;
    const lo = [Infinity, Infinity, Infinity],
      hi = lo.map(v => -v);
    let off = 0;
    for (let i = 0; i < X.length; i += 3) {
      let d = 0;
      for (let k = 0; k < 3; k++) {
        d += (X[i + k] - best.origin[k]) * best.normal[k];
        if (X[i + k] < lo[k]) lo[k] = X[i + k];
        if (X[i + k] > hi[k]) hi[k] = X[i + k];
      }
      off = Math.max(off, Math.abs(d));
    }
    return off < 1e-4 * Math.hypot(...hi.map((v, k) => v - lo[k])) ? best : null;
  }
  const missing = e => /no command|unknown|does not know|not know|doesn't know|unsupported|not a command/i.test((e && e.message) || e);
  async function arm(app) {
    const V = viewerOf(app),
      look = lookNow(app),
      s = rec.set,
      tr = isTransient(app),
      shown = look.fieldId || 'velocity-magnitude',
      fields = [...new Set([...(s.fields && s.fields.length ? s.fields : [shown])])],
      cell = look.opts.smooth === false,
      layers = s.layers ? followable(V) : {};
    for (const id in layers) if (!layers[id].field) layers[id].field = shown;
    // layers that can't follow the flow would show a frozen moment, so leave them out of the film
    look.layers = look.layers.filter(([id, d]) => layers[id] || (d.type === 'points' && !d.val));
    const every = Math.max(tr && s.kind === 'time' ? 1e-12 : 1, +s.every || 1);
    let nodes = null;
    rec.exact = false;
    try {
      const a = await app.call('movie.arm', { every, kind: !tr ? 'iters' : s.kind, fields, cell, layers, now: true });
      nodes = a.nodes;
      rec.exact = true;
    } catch (e) {
      if (!missing(e)) throw e;
    }
    if (!rec.exact && look.geo.dim === 3) nodes = outer(look.geo);
    const c = new Recorded(look, fields, nodes, look.geo.nn, tr);
    c.opts = { cell };
    c.dt = tr && app.setup.run ? +app.setup.run.dt : 0;
    rec.clip = c;
    rec.on = true;
    rec.every = every;
    rec.note = '';
    rec.geo = look.geo;
    rec.next = tr && s.kind === 'time' ? last.time + every : tr ? last.step + every : last.iter + every;
    if (rec.exact) await pull(app);
    else await grab(app);
    rec.changed();
    return c;
  }
  const outer = g => {
    const s = new Set();
    for (const z of g.zones) for (const v of z.tri) s.add(v);
    return Uint32Array.from([...s].sort((a, b) => a - b));
  };
  // fetch what the worker has taken so far
  let pulling = null;
  function pull(app) {
    if (!rec.on || !rec.exact) return Promise.resolve();
    return (
      pulling ||
      (pulling = app
        .call('movie.take', {})
        .then(r => {
          if (!rec.on) return;
          if (r.restarted && rec.clip.n > 1) fresh(app);
          else if (r.restarted) rec.clip.frames = [];
          take(app, r.frames);
          if (r.error) rec.note = 'Some frames were skipped: ' + r.error;
          if (!r.armed) stopRec(app, 'The mesh changed, so recording stopped.');
        })
        .catch(e => {
          rec.note = e.message;
        })
        .finally(() => {
          pulling = null;
          rec.changed();
        }))
    );
  }
  function fresh(app) {
    const o = rec.clip,
      c = new Recorded(o.look, o.fields, o.nodes, o.nn, o.transient);
    c.opts = o.opts;
    c.dt = o.dt;
    keep(o);
    rec.clip = c;
  }
  function take(app, frames) {
    for (const f of frames) rec.clip.add(f);
    const cap = rec.set.limit * 1048576;
    if (rec.clip.bytes > cap) {
      if (rec.set.full === 'stop') return stopRec(app, `Memory is full at ${rec.set.limit} MB, so recording stopped. The run carries on.`);
      rec.clip.thin();
      rec.every *= 2;
      if (rec.exact) app.call('movie.pace', { every: rec.every }).catch(() => {});
      rec.note = `Memory filled up, so every second frame was dropped. Now keeping one every ${rec.set.kind === 'time' && rec.clip.transient ? seconds(rec.every, rec.every) : rec.every + (rec.clip.transient ? ' steps' : ' iterations')}.`;
    }
  }
  // without the worker part: read the fields now
  let grabbing = false;
  async function grab(app) {
    if (grabbing || !rec.on) return;
    grabbing = true;
    const c = rec.clip,
      at = { ...last };
    try {
      const f = {},
        out = { step: at.step, iter: at.iter, t: at.time, f, L: {}, bytes: 64 };
      for (const name of c.fields) {
        const F = await app.call('field', { name });
        if (Number.isFinite(F.time)) Object.assign(out, { step: F.step, iter: F.iter, t: F.time });
        const pick = c.nodes ? Float32Array.from(c.nodes, i => F.node[i]) : F.node;
        f[name] = { node: M.pack(pick) };
        if (c.opts.cell) {
          if (c.look.geo.dim === 2) f[name].cell = M.pack(F.cell);
          f[name].bnd = M.pack(F.bnd);
        }
        for (const k in f[name]) out.bytes += f[name][k].q.byteLength;
      }
      const p = c.frames[c.n - 1];
      if (rec.on && rec.clip === c && !(p && p.step === out.step && p.iter === out.iter)) {
        if (p && (out.iter < p.iter || out.t < p.t)) fresh(app);
        take(app, [out]);
      }
    } catch (e) {
      rec.note = e.message;
    } finally {
      grabbing = false;
      rec.changed();
    }
  }
  function stopRec(app, note) {
    if (!rec.on) return;
    rec.on = false;
    if (note) rec.note = note;
    if (rec.exact) app.call('movie.off', {}).catch(() => {});
    if (rec.clip && rec.clip.n > 1) keep(rec.clip);
    rec.clip = null;
    rec.changed();
  }
  async function finish(app) {
    if (rec.on && rec.exact) await pull(app);
    stopRec(app);
  }
  // clips stay until deleted; memory in use is always shown
  const store = { clips: [], scenes: [] };
  function keep(c) {
    if (store.clips.includes(c)) return c;
    const same = store.clips.filter(q => q.name.replace(/ \d+$/, '') === c.name).length;
    if (same) c.name += ' ' + (same + 1);
    store.clips.unshift(c);
    return c;
  }

  /* ========== 8. small page helpers ========== */
  const h = (tag, props, ...kids) => {
    const e = document.createElement(tag);
    for (const k in props || {}) {
      const v = props[k];
      if (v === undefined || v === null) continue;
      if (/^aria-/.test(k)) {
        e.setAttribute(k, String(v));
        continue;
      }
      if (v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'class') e.className = v;
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected' || k === 'open') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    if (MR.named) kids = MR.named(tag, kids, props);
    e.append(...kids.flat(9).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
    return e;
  };
  // our own small drawings, 16 by 16
  const ICONS = {
    play: '<path d="M4 2.5v11l9-5.5z"/>',
    pause: '<path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z"/>',
    back: '<path d="M12.5 3v10L5.5 8zM3 3h1.8v10H3z"/>',
    next: '<path d="M3.5 3v10l7-5zM11.2 3H13v10h-1.8z"/>',
    loop: '<path fill="none" stroke="currentColor" stroke-width="1.7" d="M3.2 8.6V7.4a2.6 2.6 0 0 1 2.6-2.6h6M9.6 2.4 12 4.8 9.6 7.2M12.8 7.4v1.2a2.6 2.6 0 0 1-2.6 2.6h-6M6.4 13.6 4 11.2l2.4-2.4"/>',
    close: '<path fill="none" stroke="currentColor" stroke-width="1.8" d="m3.5 3.5 9 9m0-9-9 9"/>',
    save: '<path fill="none" stroke="currentColor" stroke-width="1.7" d="M8 2v7.4M4.8 6.4 8 9.6l3.2-3.2M2.8 11v2.4h10.4V11"/>',
    link: '<path fill="none" stroke="currentColor" stroke-width="1.7" d="M6.6 9.4a2.6 2.6 0 0 0 3.7 0l2.1-2.1a2.6 2.6 0 0 0-3.7-3.7l-.8.8M9.4 6.6a2.6 2.6 0 0 0-3.7 0L3.6 8.7a2.6 2.6 0 0 0 3.7 3.7l.8-.8"/>',
    swap: '<path fill="none" stroke="currentColor" stroke-width="1.7" d="M2.5 5.4h10M9.8 2.6l2.8 2.8-2.8 2.8M13.5 10.6h-10M6.2 7.8l-2.8 2.8 2.8 2.8"/>',
  };
  const icon = name => {
    const s = document.createElement('span');
    s.className = 'mv-i';
    s.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">${ICONS[name]}</svg>`;
    return s;
  };
  const setIcon = (b, name) => b.replaceChildren(icon(name));
  const size = b => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(b < 1e7 ? 1 : 0)} MB`);
  const slug = s =>
    String(s)
      .normalize('NFKD')
      .replace(/[^\w\s.-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .toLowerCase()
      .slice(0, 60) || 'millrace';
  const CSS = `
.mv,.mv-stage{font:500 14px/1.45 Barlow,system-ui,sans-serif;color:var(--ink,#10211f)}
.mv *,.mv-stage *{box-sizing:border-box;min-width:0}
.mv{display:grid;gap:18px;grid-template-columns:minmax(0,1fr)}
.mv section{display:grid;gap:10px;grid-template-columns:minmax(0,1fr)}
.mv h3{margin:0;font:600 15px/1.3 Barlow,system-ui,sans-serif}
.mv p{margin:0;color:var(--dim,#54655f)}
.mv p:empty{display:none}
.mv label,.mv-stage label{color:var(--ink,#10211f)}
.mv-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px 10px;align-items:end}
.mv-f{display:grid;gap:3px;align-content:end}
.mv-f>span{font:500 13px/1.3 "Barlow Semi Condensed",Barlow,system-ui,sans-serif;color:var(--dim,#54655f)}
.mv input:not([type=checkbox]):not([type=range]),.mv select,.mv-stage select,.mv-stage input[type=text]{width:100%;height:var(--h,30px);padding:0 8px;border:1px solid var(--line,#d5dcda);border-radius:5px;background:var(--field,#fff);color:inherit;font:400 14px Barlow,system-ui,sans-serif;font-variant-numeric:tabular-nums}
.mv-pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr);gap:6px}
.mv-c{display:flex;gap:8px;align-items:center;min-height:26px;cursor:pointer}
.mv input[type=checkbox],.mv-stage input[type=checkbox]{width:16px;height:16px;margin:0;accent-color:var(--river,#0e5a5e);flex:none}

.mv button,.mv-stage button{height:var(--h,30px);padding:0 12px;border:1px solid var(--line,#d5dcda);border-radius:5px;background:var(--field,#fff);color:var(--ink,#10211f);font:500 14px Barlow,system-ui,sans-serif;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap}
.mv button:hover:not(:disabled),.mv-stage button:hover:not(:disabled){border-color:var(--river,#0e5a5e)}
.mv button:disabled,.mv-stage button:disabled{opacity:.45;cursor:default}
.mv button.go,.mv-stage button.go{background:var(--river,#0e5a5e);border-color:var(--river,#0e5a5e);color:var(--river-ink,#fff);font-weight:600}
.mv button.rec{background:var(--spark,#e8443a);border-color:var(--spark,#e8443a);color:var(--spark-ink,#fff);font-weight:600}
.mv button.plain,.mv-stage button.plain{border-color:transparent;background:none;padding:0 6px}
.mv section>.mv-btns>button.plain:first-child,.mv li .mv-btns>button.plain:first-child{margin-left:-7px}
.mv button.plain:hover:not(:disabled){text-decoration:underline;border-color:transparent}
.mv :focus-visible,.mv-stage :focus-visible{outline:2px solid var(--river,#0e5a5e);outline-offset:2px}
.mv-btns{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.mv-i{display:inline-flex}
.mv-seg{display:flex;padding:2px;border:1px solid var(--line,#d5dcda);border-radius:6px;background:var(--field,#fff)}
.mv .mv-seg button{flex:1;height:calc(var(--h,30px) - 6px);padding:0 8px;border:0;border-radius:4px;background:none;color:var(--dim,#54655f)}
.mv .mv-seg button[aria-selected=true]{background:var(--river,#0e5a5e);color:var(--river-ink,#fff)}
.mv ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.mv li{display:grid;grid-template-columns:96px minmax(0,1fr);gap:4px 10px;padding:8px;border:1px solid var(--line,#d5dcda);border-radius:6px;background:var(--field,#fff)}
.mv li.text{grid-template-columns:minmax(0,1fr)}
.mv li>.pic{grid-row:span 2;height:60px;width:96px;padding:0;overflow:hidden;background:var(--bg,#fff)}
.mv li>.pic img{width:100%;height:100%;object-fit:cover;display:block}
.mv li input.name[type=text]{height:26px;padding:0 4px;margin-left:-5px;border-color:transparent;background:none;font-weight:600;text-overflow:ellipsis}
.mv li input.name[type=text]:hover{border-color:var(--line,#d5dcda)}
.mv li small,.mv-note{font-size:13px;color:var(--dim,#54655f)}
.mv li .mv-btns{grid-column:1/-1;gap:2px}
.mv li .mv-btns button{height:28px;font-size:13px}
.mv-bad{color:var(--spark,#e8443a)}
.mv-live{display:flex;gap:8px;align-items:center;font-variant-numeric:tabular-nums}
.mv-dot{width:9px;height:9px;border-radius:50%;background:var(--spark,#e8443a);flex:none}
.mv progress{width:100%;height:6px;appearance:none;border:0;border-radius:3px;overflow:hidden;background:var(--line,#d5dcda)}
.mv progress::-webkit-progress-bar{background:var(--line,#d5dcda)}
.mv progress::-webkit-progress-value{background:var(--river,#0e5a5e)}
.mv progress::-moz-progress-bar{background:var(--river,#0e5a5e)}
.mv-made img,.mv-made video{display:block;max-width:100%;max-height:220px;border:1px solid var(--line,#d5dcda);border-radius:4px;background:var(--bg,#fff)}
.mv-made{display:grid;gap:6px}
.mv details>summary{cursor:pointer;color:var(--dim,#54655f);min-height:26px;display:flex;align-items:center}
.mv details[open]>summary{margin-bottom:8px}
.mv-chips{display:flex;flex-wrap:wrap;gap:4px 14px;max-height:190px;overflow:auto}
.mv-stage{position:absolute;inset:0;z-index:30;display:flex;flex-direction:column;background:var(--bg,#fff);overflow:hidden}
.mv-head,.mv-foot{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:8px 12px;background:var(--panel,#f3f5f4)}
.mv-head{border-bottom:1px solid var(--line,#d5dcda)}
.mv-foot{border-top:1px solid var(--line,#d5dcda)}
.mv-head b{font-weight:600;font-size:15px}
.mv-head .mv-note{flex:1 1 60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mv-stage .sq{width:var(--h,30px);padding:0;flex:none}
.mv-stage button[aria-pressed=true]{border-color:var(--river,#0e5a5e);color:var(--river,#0e5a5e);box-shadow:inset 0 0 0 1px var(--river,#0e5a5e)}
.mv-panes{flex:1;display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:1px;background:var(--line,#d5dcda);min-height:0}
.mv-pane{position:relative;background:var(--bg,#fff);min-height:0;overflow:hidden}
.mv-pane canvas{position:absolute;inset:0;width:calc(100% - 90px);height:100%;display:block;touch-action:none}
.mv-pane.wide canvas{width:100%}
.mv-tag{position:absolute;left:12px;top:10px;max-width:calc(100% - 110px);pointer-events:none;background:color-mix(in srgb,var(--bg,#fff) 82%,transparent);padding:2px 6px;margin:-2px -6px;border-radius:4px}
.mv-tag b{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mv-tag span{font-size:13px;color:var(--dim,#54655f);font-variant-numeric:tabular-nums}
.mv-bar{position:absolute;right:6px;top:50%;transform:translateY(-50%);width:80px;height:min(62%,300px);pointer-events:none;font:500 13px "Barlow Semi Condensed",Barlow,system-ui,sans-serif;font-variant-numeric:tabular-nums}
.mv-bar i{position:absolute;left:0;top:0;bottom:0;width:12px;border-radius:2px}
.mv-bar span{position:absolute;left:18px;transform:translateY(-50%);background:color-mix(in srgb,var(--bg,#fff) 75%,transparent);padding:0 2px;white-space:nowrap}
.mv-bar em{position:absolute;left:0;bottom:calc(100% + 10px);font-style:normal;color:var(--dim,#54655f)}
.mv-foot input[type=range]{flex:1 1 140px;height:var(--h,30px);margin:0;accent-color:var(--river,#0e5a5e)}
.mv-clock{min-width:104px;text-align:right;font-variant-numeric:tabular-nums}
.mv-stage label.mv-c{white-space:nowrap}
.mv-stage .mv-pick{display:flex;align-items:center;gap:6px;flex:1 1 150px;max-width:300px}
.mv-stage .mv-pick select{flex:1}
.mv-stage .mv-foot select{width:auto}
.mv-stage dialog{position:absolute;inset:auto;right:12px;top:56px;margin:0;width:min(340px,calc(100% - 24px));max-height:calc(100% - 72px);overflow:auto;padding:14px;border:1px solid var(--line,#d5dcda);border-radius:8px;background:var(--panel,#f3f5f4);color:inherit;box-shadow:0 8px 28px rgb(0 0 0/.18);z-index:5}
@media (max-width:640px){.mv-panes.two{grid-auto-flow:row;grid-auto-columns:auto;grid-auto-rows:minmax(0,1fr)}.mv-head .mv-note{display:none}}
@media (pointer:coarse){.mv input:not([type=checkbox]):not([type=range]),.mv select,.mv-stage select{font-size:16px}.mv li .mv-btns button{height:40px}.mv-c{min-height:40px}.mv-foot input[type=range]{height:44px}}
`;
  const style = () => {
    if (!document.getElementById('mv-css')) document.head.append(h('style', { id: 'mv-css' }, CSS));
  };

  /* ========== 9. the stage: a player, or two results side by side, over the Graphics view ========== */
  const stage = { el: null };
  M.stageNow = () => stage;
  // colour range for one picture of a clip, following the person's choice
  const withMoment = l => [l.notes, l.moment].filter(Boolean).join('  ·  ');
  const rangeOf = (c, i) => {
    const m = c.view || {};
    if (m.range === 'hand' && m.hand && m.hand[1] > m.hand[0]) return m.hand;
    if (m.range === 'each') return null;
    return c.range();
  };
  const fieldLabel = c => {
    const f = c.field ? fieldInfo(c.field) : { label: c.look.label, unit: c.look.unit };
    return { label: f.label, unit: f.unit || '' };
  };
  function pane(own, onView) {
    const canvas = h('canvas', { class: 'mv-own', tabindex: 0, 'aria-label': 'Result. Drag to move, scroll to zoom.' }),
      tag = h('div', { class: 'mv-tag' }),
      bar = h('div', { class: 'mv-bar', 'aria-hidden': 'true' }),
      el = h('div', { class: 'mv-pane mv-own' }, canvas, tag, bar);
    own.append(el);
    const S = new Screen(canvas, { onView });
    const c = tokens();
    S.colors(c);
    canvas.dataset.ink = c.ink;
    let was = '';
    return {
      S,
      el,
      name(title, sub) {
        tag.replaceChildren(h('b', {}, title), h('span', {}, sub || ''));
      },
      bar(unit, hide) {
        const V = S.V,
          r = V.range,
          key = hide ? '' : [r, V.fo.map, V.fo.bands, V.fo.log, unit].join();
        if (key === was) return;
        was = key;
        bar.hidden = !!hide;
        el.classList.toggle('wide', !!hide);
        if (hide) return bar.replaceChildren();
        const t = ticks(r, 6, V.fo.log, unit);
        bar.replaceChildren(
          h('i', { style: `background:${V.gradient()}` }),
          ...t.map(q => h('span', { style: `top:${100 - 100 * q.t}%` }, q.text)),
          t[0].unit || unit ? h('em', {}, t[0].unit || unit) : '',
        );
      },
    };
  }
  function openStage(app, label) {
    closeStage();
    style();
    const el = h('div', { class: 'mv-stage mv-own', role: 'region', 'aria-label': label, tabindex: -1 }),
      V = viewerOf(app),
      // the whole Graphics pane, so the app's own colour bar doesn't show under ours
      host = document.getElementById('pane-graphics') || (V && V.canvas.parentElement),
      phone = document.querySelector('#phone [data-go="view"]');
    if (app.tab) app.tab('graphics');
    if (phone && phone.offsetParent) phone.click();
    if (app.stage) app.stage(el);
    else {
      if (!host) throw Error('Open the Graphics view first.');
      if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
      host.append(el);
    }
    Object.assign(stage, { el, app, panes: [], off: [], before: document.activeElement });
    // repaint in the new colours when the theme changes
    const again = () =>
      setTimeout(() => {
        const c = tokens();
        for (const p of stage.panes) {
          p.S.colors(c);
          p.S.V.canvas.dataset.ink = c.ink;
        }
        if (stage.redraw) stage.redraw();
      }, 30);
    const seen = new MutationObserver(again),
      mq = matchMedia('(prefers-color-scheme: dark)');
    seen.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    mq.addEventListener('change', again);
    stage.off.push(
      () => seen.disconnect(),
      () => mq.removeEventListener('change', again),
    );
    return el;
  }
  function closeStage() {
    if (!stage.el) return;
    const { el, app, before } = stage;
    if (stage.stop) stage.stop();
    for (const f of stage.off) f();
    for (const p of stage.panes) p.S.close();
    if (app && app.stage) app.stage(null);
    el.remove();
    Object.assign(stage, { el: null, app: null, panes: [], off: [], stop: null, redraw: null, clip: null });
    if (before && before.isConnected && before.focus) before.focus({ preventScroll: true });
    changed();
  }
  const button = (name, label, onclick, extra) =>
    h('button', { type: 'button', class: 'sq', 'aria-label': label, title: label, onclick, ...extra }, icon(name));

  /* ---------- the player ---------- */
  function play(app, c) {
    if (c.kind === 'run' && c.n < 1) return;
    const el = openStage(app, 'Animation player');
    c.view = c.view || { range: c.look.opts.range ? 'hand' : 'all', hand: c.look.opts.range };
    let u = 0,
      on = false,
      loop = c.loop,
      speed = 1,
      busy = false,
      frame = 0,
      t0 = 0;
    const reel = h('div', { class: 'mv-panes' }),
      scrub = h('input', {
        type: 'range',
        min: 0,
        max: c.n ? c.n - 1 : 1000,
        step: 1,
        value: 0,
        'aria-label': 'Position',
        oninput: () => (halt(), seek(+scrub.value / Math.max(1, c.n ? c.n - 1 : 1000))),
      }),
      text = h('span', { class: 'mv-clock' }),
      go = button('play', 'Play', () => (on ? halt() : start())),
      again = button('loop', 'Repeat', () => {
        loop = !loop;
        again.setAttribute('aria-pressed', loop);
      }),
      pace = h(
        'select',
        { 'aria-label': 'Speed', onchange: () => (speed = +pace.value) },
        ...[0.25, 0.5, 1, 2, 4].map(v => h('option', { value: v, selected: v === 1 }, v + '×')),
      ),
      note = h('span', { class: 'mv-note' }, c.note);
    again.setAttribute('aria-pressed', loop);
    const save = h('button', { type: 'button', onclick: () => popover() }, icon('save'), 'Save…');
    const pick =
      c.fields && c.fields.length > 1
        ? h(
            'label',
            { class: 'mv-pick' },
            'Showing',
            h(
              'select',
              { onchange: e => ((c.field = e.target.value), draw(), changed()) },
              ...c.fields.map(f => h('option', { value: f, selected: f === c.field }, fieldInfo(f).label)),
            ),
          )
        : null;
    el.append(
      h('div', { class: 'mv-head' }, h('b', {}, c.name), note, pick, save, button('close', 'Close the player', closeStage)),
      reel,
      h(
        'div',
        { class: 'mv-foot' },
        button('back', 'One picture back', () => step(-1)),
        go,
        button('next', 'One picture on', () => step(1)),
        scrub,
        text,
        again,
        pace,
      ),
    );
    const p = pane(reel, cam => {
      // the person moved the camera: remember it, and let a turning camera turn around the new place
      if (!busy) {
        c.view.camera = c.moves ? { ...cam, yaw: c.view.camera ? c.view.camera.yaw : c.look.camera.yaw } : cam;
        c.view.aspect = p ? p.S.V.canvas.clientWidth / p.S.V.canvas.clientHeight : 1;
      }
    });
    stage.panes.push(p);
    stage.clip = c;
    busy = true;
    p.S.show(c.look, { range: rangeOf(c, 0) });
    if (c.view.camera && !c.moves) p.S.aim(c.view.camera, c.view.aspect);
    busy = false;
    const at = () => (c.n ? Math.min(c.n - 1, Math.floor(u * c.n + 1e-9)) : u);
    function draw() {
      const i = at(),
        L = fieldLabel(c);
      busy = true;
      c.apply(p.S, i, { range: rangeOf(c, i), camera: c.view.camera, aspect: c.view.aspect });
      busy = false;
      p.S.V.render();
      p.name(L.label, templateOf(app));
      p.bar(L.unit, !p.S.V.field);
      const s = c.stamp(i);
      text.textContent = s || (c.n ? `${i + 1} of ${c.n}` : `${(u * c.seconds).toFixed(1)} s`);
      scrub.value = c.n ? i : Math.round(u * 1000);
      scrub.setAttribute('aria-valuetext', text.textContent);
    }
    // s: 0..1 along the clip, landing in the middle of a picture so rounding can't slip
    function seek(s) {
      u = c.n ? (Math.round(s * (c.n - 1)) + 0.5) / c.n : clamp(s, 0, 1);
      draw();
    }
    function step(d) {
      halt();
      if (c.n) seek(clamp(at() + d, 0, c.n - 1) / Math.max(1, c.n - 1));
      else seek(clamp(u + d / (c.seconds * 30), 0, 1));
    }
    function tick(now) {
      if (!on) return;
      u += ((Math.min(100, now - t0) / 1000) * speed) / c.seconds;
      t0 = now;
      if (u >= 1) {
        if (loop) u %= 1;
        else {
          u = c.n ? 1 - 0.5 / c.n : 1;
          draw();
          return halt();
        }
      }
      draw();
      frame = requestAnimationFrame(tick);
    }
    function start() {
      if (u >= 1 - 1 / Math.max(2, c.n || 1000)) u = 0;
      on = true;
      t0 = performance.now();
      setIcon(go, 'pause');
      go.setAttribute('aria-label', 'Pause');
      go.title = 'Pause';
      frame = requestAnimationFrame(tick);
    }
    function halt() {
      on = false;
      cancelAnimationFrame(frame);
      setIcon(go, 'play');
      go.setAttribute('aria-label', 'Play');
      go.title = 'Play';
    }
    let pop = null;
    function popover() {
      if (pop) {
        pop.remove();
        pop = null;
        el.focus({ preventScroll: true });
        return;
      }
      halt();
      pop = h(
        'dialog',
        { open: true, class: 'mv', 'aria-label': 'Save this film' },
        filmForm(app, () => c, { close: popover }),
      );
      el.append(pop);
      (pop.querySelector('select,button') || pop).focus();
    }
    el.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        return pop ? popover() : closeStage();
      }
      if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.target.tagName) && e.target !== scrub && e.key !== 'Escape') return;
      const act = {
        ' ': () => (on ? halt() : start()),
        ArrowLeft: () => step(-1),
        ArrowRight: () => step(1),
        Home: () => (halt(), seek(0)),
        End: () => (halt(), seek(1)),
      }[e.key];
      if (act) {
        e.preventDefault();
        e.stopPropagation();
        act();
      }
    });
    stage.stop = halt;
    stage.redraw = draw;
    draw();
    go.focus({ preventScroll: true });
    changed();
  }

  /* ---------- two results side by side ---------- */
  const sameMesh = (a, b) => {
    if (a.geo === b.geo) return true;
    if (a.geo.nn !== b.geo.nn || a.geo.nc !== b.geo.nc) return false;
    const p = a.geo.pos,
      q = b.geo.pos;
    for (let i = 0; i < p.length; i += 7) if (p[i] !== q[i]) return false;
    return true;
  };
  // B minus A, on a colour map centred on zero
  M.difference = (a, b) => {
    const sub = (x, y) => (x && y && x.length === y.length ? Float32Array.from(x, (v, i) => y[i] - v) : null),
      f = { name: 'difference', node: sub(a.field.node, b.field.node), cell: sub(a.field.cell, b.field.cell), bnd: sub(a.field.bnd, b.field.bnd) };
    let m = 0;
    for (const v of f.node) if (Math.abs(v) > m) m = Math.abs(v);
    f.min = -m || -1e-30;
    f.max = m || 1e-30;
    return {
      ...b,
      field: f,
      layers: [],
      opts: { ...b.opts, map: 'diverging', log: false, range: [f.min, f.max] },
      label: `Difference in ${b.label.charAt(0).toLowerCase() + b.label.slice(1)}`,
    };
  };
  function compare(app, A, B) {
    const el = openStage(app, 'Two results side by side');
    let two = [A, B],
      link = true,
      share = true,
      diff = false,
      busy = false;
    const current = { id: 0, name: 'Current view', look: null };
    const list = () => [...(viewerOf(app) && viewerOf(app).geo ? [current] : []), ...store.scenes.filter(s => s.look)];
    const reel = h('div', { class: 'mv-panes two' });
    const note = h('span', { class: 'mv-note' });
    const choose = k =>
      h(
        'label',
        { class: 'mv-pick' },
        k ? 'Right' : 'Left',
        h(
          'select',
          { onchange: e => ((two[k] = list().find(s => s.id === +e.target.value)), draw(true)) },
          ...list().map(s => h('option', { value: s.id, selected: s === two[k] }, s.name)),
        ),
      );
    const tick = (text, on, f) =>
      h('label', { class: 'mv-c' }, h('input', { type: 'checkbox', checked: on, onchange: e => f(e.target.checked) }), text);
    const dBox = tick('Difference', false, v => ((diff = v), draw(true)));
    el.append(
      h(
        'div',
        { class: 'mv-head' },
        choose(0),
        choose(1),
        button('swap', 'Swap sides', () => {
          two.reverse();
          const s = el.querySelectorAll('.mv-pick select');
          s[0].value = two[0].id;
          s[1].value = two[1].id;
          draw(true);
        }),
        note,
        h('button', { type: 'button', onclick: () => popover() }, icon('save'), 'Save picture'),
        button('close', 'Close the comparison', closeStage),
      ),
      reel,
      h(
        'div',
        { class: 'mv-foot' },
        tick('Move together', true, v => ((link = v), v && follow(0))),
        tick('Same colors', true, v => ((share = v), draw())),
        dBox,
      ),
    );
    const follow = k => {
      if (!link || busy || stage.panes.length < 2) return;
      busy = true;
      const from = stage.panes[k].S.V,
        to = stage.panes[1 - k].S.V;
      if (!!from.three === !!to.three) to.camera = from.camera;
      busy = false;
    };
    stage.panes.push(pane(reel, () => follow(0)));
    stage.panes.push(pane(reel, () => follow(1)));
    const lookOf = s => (s === current ? (current.look = current.look || lookNow(app)) : s.look);
    function views() {
      const a = lookOf(two[0]),
        b = lookOf(two[1]),
        can = a.field && b.field && a.field.node && b.field.node && a.fieldId === b.fieldId && sameMesh(a, b);
      dBox.querySelector('input').disabled = !can;
      dBox.title = can ? 'Right minus left' : 'Needs the same mesh and the same field on both sides';
      if (!can) diff = dBox.querySelector('input').checked = false;
      const R = diff ? M.difference(a, b) : b;
      let range = null;
      const one = share && !diff && a.field && b.field && a.fieldId === b.fieldId;
      if (one) {
        const r = [a, b].map(l => l.opts.range || [l.field.min, l.field.max]);
        range = [Math.min(r[0][0], r[1][0]), Math.max(r[0][1], r[1][1])];
      }
      return { a, R, range, diff };
    }
    function draw(aim) {
      const q = views();
      busy = true;
      [q.a, q.R].forEach((l, k) => {
        const p = stage.panes[k];
        // shared colours: the left side's map on both
        const both = q.range && !(k && q.diff);
        p.S.show(both && k ? { ...l, opts: q.a.opts } : l, { keep: !aim, range: both ? q.range : undefined });
        p.name(
          k && q.diff ? l.label : two[k].name,
          k && q.diff ? `${two[1].name} minus ${two[0].name}` : [l.label, l.case, l.moment].filter(Boolean).join(', '),
        );
        p.bar(l.unit, !l.field);
      });
      busy = false;
      if (aim && link) follow(0);
      note.textContent = q.a.fieldId !== q.R.fieldId && !q.diff ? 'Different fields, so each side keeps its own colors.' : '';
    }
    let pop = null;
    function popover() {
      if (pop) {
        pop.remove();
        pop = null;
        el.focus({ preventScroll: true });
        return;
      }
      pop = h(
        'dialog',
        { open: true, class: 'mv', 'aria-label': 'Save this comparison' },
        pictureForm(app, {
          name: `${two[0].name} and ${two[1].name}`,
          make: o => pairPicture(o),
          size: () => [reel.clientWidth, reel.clientHeight],
          close: popover,
          pair: true,
          title: '',
        }),
      );
      el.append(pop);
      (pop.querySelector('select,button') || pop).focus();
    }
    // both panes on one sheet
    async function pairPicture(o) {
      await fonts();
      const q = views(),
        k = o.scale,
        c = M.colorsFor(o.back),
        stack = reel.clientWidth < 640,
        w = Math.round((stack ? reel.clientWidth : reel.clientWidth / 2) * k),
        ht = Math.round((stack ? reel.clientHeight / 2 : reel.clientHeight) * k),
        looks = [q.a, q.R],
        parts = [];
      for (let i = 0; i < 2; i++) {
        const S = new Screen();
        try {
          S.colors(c);
          S.show(q.range && i ? { ...looks[i], opts: q.a.opts } : looks[i], { range: q.range || undefined });
          const V = stage.panes[i].S.V;
          S.aim(V.camera, V.canvas.clientWidth / V.canvas.clientHeight, w, ht);
          const l = looks[i],
            text = {
              title: i && q.diff ? l.label : two[i].name,
              sub: i && q.diff ? `${two[1].name} minus ${two[0].name}` : [l.label, l.moment].join('  ·  '),
              notes: o.notes ? withMoment(l) : '',
              bar: o.bar && !!l.field,
              barAt: o.barAt,
            },
            P = plan(w, ht, k, text),
            cv = h('canvas', { width: w, height: ht }),
            x = cv.getContext('2d');
          await S.paint(P.plot.w, P.plot.h, k);
          S.aim(V.camera, V.canvas.clientWidth / V.canvas.clientHeight, P.plot.w, P.plot.h);
          sheet(x, P, { ...text, colors: c, bar: text.bar ? barOf(S.V, l) : null });
          x.drawImage(await S.paint(P.plot.w, P.plot.h, k), P.plot.x, P.plot.y);
          parts.push(cv);
        } finally {
          S.close();
        }
      }
      // one title over both
      const top = o.title ? Math.round(50 * k) : 0,
        out = h('canvas', { width: stack ? w : 2 * w, height: (stack ? 2 * ht : ht) + top }),
        x = out.getContext('2d');
      x.fillStyle = c.bg;
      x.fillRect(0, 0, out.width, top);
      if (top) {
        x.fillStyle = c.ink;
        x.font = `600 ${24 * k}px ${FONT}`;
        x.fillText(cut(x, o.title, out.width - 32 * k), 16 * k, 33 * k);
      }
      x.drawImage(parts[0], 0, top);
      x.drawImage(parts[1], stack ? 0 : w, top + (stack ? ht : 0));
      x.fillStyle = c.line;
      stack ? x.fillRect(0, top + ht, w, Math.max(1, k)) : x.fillRect(w, top, Math.max(1, k), ht);
      if (top) x.fillRect(0, top - Math.max(1, k), out.width, Math.max(1, k));
      const blob = await new Promise((d, f) =>
        out.toBlob(b => (b ? d(b) : f(Error('The picture is too large for this browser. Choose a smaller size.'))), 'image/png'),
      );
      blob.w = out.width;
      blob.h = out.height;
      return blob;
    }
    el.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      pop ? popover() : closeStage();
    });
    stage.redraw = () => draw();
    draw(true);
    el.focus({ preventScroll: true });
    changed();
  }

  /* ========== 10. saving ========== */
  const F = (label, control, extra) => h('label', { class: 'mv-f', ...extra }, h('span', {}, label), control);
  const pickOne = (id, options, value, onchange) =>
    h(
      'select',
      { id, onchange: e => onchange && onchange(e.target.value) },
      ...options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t)),
    );
  const check = (id, text, on, onchange) =>
    h('label', { class: 'mv-c' }, h('input', { type: 'checkbox', id, checked: on, onchange: e => onchange && onchange(e.target.checked) }), text);
  // what the person last chose in the save forms
  const prefs = { scale: 2, bar: 'right', back: 'screen', notes: true, kind: '', dims: '1280x720', fps: 0, clock: true, repeats: 1 };
  const DIMS = [
    ['1280x720', '1280 × 720'],
    ['1920x1080', '1920 × 1080'],
    ['3840x2160', '3840 × 2160'],
    ['1080x1080', '1080 × 1080, square'],
    ['1080x1920', '1080 × 1920, upright'],
    ['640x360', '640 × 360, small'],
    ['view', 'Shape of the view'],
  ];
  // offer the file; if saving isn't possible here, show the result so it can be saved by hand
  async function deliver(app, name, blob, box) {
    let ok = false;
    try {
      // the app says so itself when saving isn't possible here; the preview below is the way out
      ok = app.save && (!app.canSave || app.canSave()) ? await app.save(name, blob, blob.type) : false;
    } catch (e) {
      ok = false;
    }
    const url = URL.createObjectURL(blob),
      what = /^video/.test(blob.type)
        ? h('video', { src: url, controls: true, playsinline: true, muted: true, 'aria-label': name })
        : /^image/.test(blob.type)
          ? h('img', { src: url, alt: name })
          : null;
    setTimeout(() => URL.revokeObjectURL(url), 600000);
    const dims = blob.w ? `, ${blob.w} × ${blob.h}` : '';
    box.replaceChildren(
      ...[
        h(
          'p',
          { role: 'status' },
          ok
            ? `Saved ${name} (${size(blob.size)}${dims}).`
            : what
              ? `${name} is ready (${size(blob.size)}${dims}) but was not saved. Try again, or right-click the preview and save it from there.`
              : `${name} is ready (${size(blob.size)}) but was not saved.`,
        ),
        what,
        ok ? null : h('div', { class: 'mv-btns' }, h('button', { type: 'button', onclick: () => deliver(app, name, blob, box) }, 'Save again')),
      ].filter(Boolean),
    );
    return ok;
  }
  const trouble = (box, e) => box.replaceChildren(h('p', { class: 'mv-bad', role: 'alert' }, e.message || String(e)));

  // options for a still picture. job: {name, title, make(o) -> Blob, size() -> [w, h], close?}
  function pictureForm(app, job) {
    const id = 'mv-p' + ++serial,
      out = h('div', { class: 'mv-made' }),
      dims = h('span', { class: 'mv-note' }),
      title = h('input', { type: 'text', id: id + 't', value: job.title || '', placeholder: 'No title', autocomplete: 'off' }),
      measure = () => {
        const [w, hh] = job.size();
        dims.textContent = `The picture itself is ${Math.round(w * prefs.scale)} × ${Math.round(hh * prefs.scale)} pixels.`;
      },
      go = h(
        'button',
        {
          type: 'button',
          class: 'go',
          onclick: async () => {
            go.disabled = true;
            out.replaceChildren(h('p', { role: 'status' }, 'Drawing…'));
            await wait(20);
            try {
              const blob = await job.make({
                scale: +prefs.scale,
                bar: prefs.bar !== 'none',
                barAt: prefs.bar,
                back: prefs.back,
                title: title.value.trim(),
                notes: prefs.notes,
              });
              await deliver(app, `${slug(title.value.trim() || job.name)}.png`, blob, out);
            } catch (e) {
              trouble(out, e);
            }
            go.disabled = false;
          },
        },
        icon('save'),
        'Save PNG',
      );
    measure();
    return h(
      'section',
      { class: 'mv-form' },
      job.close ? h('h3', {}, 'Save picture') : null,
      F('Title', title),
      h(
        'div',
        { class: 'mv-row' },
        F(
          'Size',
          pickOne(
            id + 's',
            [
              [1, '1×, screen'],
              [2, '2×, documents'],
              [4, '4×, print'],
            ],
            prefs.scale,
            v => ((prefs.scale = +v), measure()),
          ),
        ),
        F(
          'Color scale',
          pickOne(
            id + 'b',
            [
              ['right', 'On the right'],
              ['below', 'Below'],
              ['none', 'None'],
            ],
            prefs.bar,
            v => (prefs.bar = v),
          ),
        ),
        F(
          'Background',
          pickOne(
            id + 'g',
            [['screen', 'As on screen'], ['white', 'White'], ['dark', 'Dark'], ...(job.pair ? [] : [['clear', 'Transparent']])],
            prefs.back,
            v => (prefs.back = v),
          ),
        ),
        check(id + 'n', 'Case notes', prefs.notes, v => (prefs.notes = v)),
      ),
      dims,
      h('div', { class: 'mv-btns' }, go, job.close ? h('button', { type: 'button', class: 'plain', onclick: job.close }, 'Close') : null),
      out,
    );
  }

  // draw clip c as a film: o {kind, w, h, fps, title, sub, notes, bar, barAt, back, clock, repeats, seconds}
  M.film = async (app, c, o, { onProgress, stop } = {}) => {
    await fonts();
    const W = o.w,
      H = o.h,
      k = clamp(Math.min(W / 960, H / 540), 0.9, 5),
      col = M.colorsFor(o.back),
      cv = h('canvas', { width: W, height: H }),
      x = cv.getContext('2d', { alpha: false, willReadFrequently: o.kind === 'gif' }),
      text = { title: o.title, sub: o.sub, notes: o.notes, bar: o.bar && !!c.look.field, barAt: o.barAt, clock: o.clock },
      P = plan(W, H, k, text),
      S = new Screen(),
      once = c.n || Math.max(2, Math.round((o.seconds || c.seconds) * o.fps)),
      n = once * Math.max(1, o.repeats || 1),
      back = h('canvas', { width: W, height: H }),
      v = c.view || {};
    try {
      S.colors(col);
      S.V.canvas.dataset.ink = col.ink;
      S.size = [P.plot.w, P.plot.h];
      S.show(c.look, { range: rangeOf(c, 0) });
      S[c.moves ? 'aim' : 'snug'](v.camera || c.look.camera, v.camera ? v.aspect : c.look.aspect, P.plot.w, P.plot.h);
      const bx = back.getContext('2d', { alpha: false });
      let key = '';
      const frame = async j => {
        const m = j % once,
          i = c.n ? m : c.loop ? m / once : m / (once - 1),
          r = rangeOf(c, i);
        c.apply(S, i, { range: r, camera: v.camera, aspect: v.aspect });
        const now = S.V.range.join();
        if (now !== key) {
          // the colour bar only changes when each picture has its own range
          key = now;
          sheet(bx, P, { ...text, colors: col, bar: text.bar ? barOf(S.V, { unit: fieldLabel(c).unit }) : null });
        }
        const pic = await S.paint(P.plot.w, P.plot.h, k);
        x.drawImage(pic, P.plot.x, P.plot.y, P.plot.w, P.plot.h);
        x.drawImage(back, 0, 0, W, P.plot.y || 0.001, 0, 0, W, P.plot.y || 0.001);
        const low = P.plot.y + P.plot.h,
          side = P.plot.x + P.plot.w;
        if (low < H) x.drawImage(back, 0, low, W, H - low, 0, low, W, H - low);
        if (side < W) x.drawImage(back, side, P.plot.y, W - side, P.plot.h, side, P.plot.y, W - side, P.plot.h);
        if (o.clock) clock(x, P, c.stamp(i), col);
      };
      const blob = await M.encode({ canvas: cv, n, fps: o.fps, kind: o.kind, frame, onProgress, stop });
      blob.w = W;
      blob.h = H;
      return blob;
    } finally {
      S.close();
    }
  };
  let working = null; // one film at a time
  function filmForm(app, clipNow, { close } = {}) {
    const id = 'mv-v' + ++serial,
      out = h('div', { class: 'mv-made' }),
      about = h('span', { class: 'mv-note' }),
      c0 = clipNow(),
      title = h('input', { type: 'text', id: id + 't', value: c0 ? fieldLabel(c0).label : '', placeholder: 'No title', autocomplete: 'off' }),
      kind = pickOne(id + 'k', [['', 'Checking…']], '', v => ((prefs.kind = v), tell())),
      dims = pickOne(id + 'd', DIMS, prefs.dims, v => ((prefs.dims = v), tell())),
      fps = h('select', { id: id + 'f', onchange: () => ((prefs.fps = +fps.value), tell()) }),
      length = h('input', { type: 'number', id: id + 'l', min: 0.5, max: 120, step: 0.5, oninput: () => tell() }),
      reps = pickOne(
        id + 'r',
        [1, 2, 3, 5, 10].map(v => [v, v === 1 ? 'Once' : v + ' times']),
        prefs.repeats,
        v => ((prefs.repeats = +v), tell()),
      );
    const lenBox = F('Length (s)', length);
    const box = () => {
      let [w, hh] = prefs.dims === 'view' ? [1280, 0] : prefs.dims.split('x').map(Number);
      if (!hh) {
        const c = clipNow(),
          a = (c && ((c.view && c.view.camera && c.view.aspect) || c.look.aspect)) || 1.6;
        hh = 1280 / a;
        if (hh > 1280) (w = 1280 * a), (hh = 1280);
      }
      return [2 * Math.round(w / 2), 2 * Math.round(hh / 2)];
    };
    const count = () => {
      const c = clipNow(),
        f = +fps.value || 20;
      return !c ? 0 : (c.n || Math.max(2, Math.round((+length.value || c.seconds) * f))) * (+reps.value || 1);
    };
    function tell() {
      const c = clipNow();
      if (!c) return;
      lenBox.hidden = !!c.n;
      const n = count(),
        [w, hh] = box();
      about.textContent =
        `${n} pictures, ${(n / (+fps.value || 20)).toFixed(1)} s, ${w} × ${hh}.` +
        (kind.value === 'gif' && w * hh * n > 1.2e8 ? ' That is a lot for a GIF: a smaller size or a video will be far lighter.' : '');
    }
    const speeds = f => {
      const d = prefs.fps || (kind.value === 'gif' ? 15 : clipNow() && clipNow().n ? 20 : 30);
      fps.replaceChildren(...[5, 10, 15, 20, 24, 25, 30, 50, 60].map(v => h('option', { value: v, selected: v === d }, v)));
      if (f) tell();
    };
    const bar = h('progress', { max: 1, value: 0, 'aria-label': 'Progress' }),
      line = h('span', { class: 'mv-note', role: 'status' });
    const go = h(
      'button',
      {
        type: 'button',
        class: 'go',
        onclick: async () => {
          const c = clipNow();
          if (!c || working) return;
          const [w, hh] = box(),
            job = (working = { stop: false });
          go.disabled = true;
          bar.value = 0;
          line.textContent = 'Starting…';
          out.replaceChildren(
            bar,
            h('div', { class: 'mv-btns' }, line, h('button', { type: 'button', class: 'plain', onclick: () => (job.stop = true) }, 'Cancel')),
          );
          try {
            const t0 = performance.now(),
              blob = await M.film(
                app,
                c,
                {
                  kind: kind.value,
                  w,
                  h: hh,
                  fps: +fps.value,
                  seconds: +length.value,
                  repeats: +reps.value,
                  title: title.value.trim(),
                  sub: templateOf(app),
                  notes: prefs.notes ? c.look.notes : '',
                  bar: prefs.bar !== 'none',
                  barAt: prefs.bar,
                  back: prefs.back,
                  clock: prefs.clock,
                },
                {
                  stop: () => job.stop,
                  onProgress(i, n) {
                    bar.value = i / n;
                    const left = ((performance.now() - t0) / i) * (n - i);
                    line.textContent =
                      `Picture ${i} of ${n}` +
                      (i > 5 && left > 2500 ? `, about ${left < 90000 ? Math.ceil(left / 1000) + ' s' : Math.ceil(left / 60000) + ' min'} left` : '');
                  },
                },
              );
            await deliver(app, `${slug(title.value.trim() || c.name)}${kind.value === 'png' ? '-frames.zip' : '.' + kind.value}`, blob, out);
          } catch (e) {
            e.stopped ? out.replaceChildren(h('p', { role: 'status' }, 'Stopped. Nothing was saved.')) : trouble(out, e);
          }
          working = null;
          go.disabled = false;
        },
      },
      icon('save'),
      'Save film',
    );
    if (c0 && !c0.n) length.value = c0.seconds;
    M.formats().then(list => {
      const mine = list.some(f => f.id === prefs.kind) ? prefs.kind : list[0].id;
      kind.replaceChildren(
        ...list.map(f => h('option', { value: f.id, selected: f.id === mine }, f.label + (f.how === 'live' ? ', filmed in real time' : ''))),
      );
      speeds(true);
    });
    speeds();
    kind.addEventListener('change', () => speeds(true));
    tell();
    return h(
      'section',
      { class: 'mv-form' },
      close ? h('h3', {}, 'Save film') : null,
      F('Title', title),
      h(
        'div',
        { class: 'mv-row' },
        F('Format', kind),
        F('Size', dims),
        F('Pictures a second', fps),
        lenBox,
        F('Repeat', reps),
        F(
          'Color scale',
          pickOne(
            id + 'b',
            [
              ['right', 'On the right'],
              ['below', 'Below'],
              ['none', 'None'],
            ],
            prefs.bar,
            v => (prefs.bar = v),
          ),
        ),
        F(
          'Background',
          pickOne(
            id + 'g',
            [
              ['screen', 'As on screen'],
              ['white', 'White'],
              ['dark', 'Dark'],
            ],
            prefs.back === 'clear' ? 'screen' : prefs.back,
            v => (prefs.back = v),
          ),
        ),
      ),
      h(
        'div',
        { class: 'mv-btns' },
        check(id + 'c', 'Clock', prefs.clock, v => (prefs.clock = v)),
        check(id + 'n', 'Case notes', prefs.notes, v => (prefs.notes = v)),
      ),
      about,
      h('div', { class: 'mv-btns' }, go, close ? h('button', { type: 'button', class: 'plain', onclick: close }, 'Close') : null),
      out,
    );
  }

  /* ========== 11. scenes ========== */
  const KEY = 'millrace.scenes';
  const plain = v => {
    try {
      return JSON.parse(JSON.stringify(v));
    } catch (e) {
      return null;
    }
  };
  // ask the app for its display settings, if it offers them
  const viewState = app => {
    try {
      const v = app.viewState;
      return v && typeof v === 'object' && typeof v.then !== 'function' ? plain(v) : null;
    } catch (e) {
      return null;
    }
  };
  const slim = s => ({
    name: s.name,
    view: s.view,
    camera: s.camera,
    aspect: s.aspect,
    opts: s.opts,
    set: s.set,
    fieldId: s.fieldId,
    label: s.label,
    when: s.when,
    moment: s.moment,
    transient: s.transient,
    case: s.case,
    thumb: s.thumb,
  });
  M.scenes = {
    save: () => store.scenes.map(slim),
    load(list) {
      store.scenes = (Array.isArray(list) ? list : []).filter(s => s && s.name && s.camera).map(s => ({ ...s, id: ++serial, look: null }));
      changed();
    },
  };
  const persist = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(M.scenes.save().slice(0, 24)));
    } catch (e) {
      /* private window or full: scenes last until the page closes */
    }
  };
  try {
    const old = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (old) M.scenes.load(old);
  } catch (e) {
    /* nothing saved */
  }
  async function thumb(V) {
    try {
      const w = V.canvas.clientWidth || 800,
        im = await createImageBitmap(await V.snapshot(240 / w)),
        c = h('canvas', { width: 192, height: 120 }),
        k = Math.max(192 / im.width, 120 / im.height);
      c.getContext('2d').drawImage(im, (192 - im.width * k) / 2, (120 - im.height * k) / 2, im.width * k, im.height * k);
      return c.toDataURL('image/jpeg', 0.8);
    } catch (e) {
      return '';
    }
  }
  async function capture(app, s = {}) {
    const V = viewerOf(app),
      look = lookNow(app);
    look.size = [V.canvas.clientWidth || 960, V.canvas.clientHeight || 600];
    Object.assign(s, {
      look,
      view: viewState(app),
      camera: look.camera,
      aspect: look.aspect,
      opts: look.opts,
      set: { ...look.set },
      fieldId: look.fieldId,
      label: look.label,
      when: look.when,
      moment: look.moment,
      transient: look.transient,
      case: look.case,
    });
    s.thumb = await thumb(V);
    return s;
  }
  const freeName = base => {
    if (!store.scenes.some(s => s.name === base)) return base;
    let i = 2;
    while (store.scenes.some(s => s.name === base + ' ' + i)) i++;
    return base + ' ' + i;
  };
  async function showScene(app, s) {
    closeStage();
    const V = viewerOf(app);
    if (!V || !V.geo) throw Error('Build a mesh first, so there is something to show.');
    if (s.view && app.view) {
      const v = plain(s.view),
        now = app.viewState || {};
      // boundaries the scene didn't mention go back to their usual state; the person's own fields stay
      v.zones = { ...Object.fromEntries(Object.keys(now.zones || {}).map(k => [k, undefined])), ...(v.zones || {}) };
      if (now.custom) v.custom = [...now.custom, ...(v.custom || []).filter(c => !now.custom.some(q => q.expr === c.expr))];
      if (app.tab) app.tab('graphics');
      await app.view(v);
    } else {
      let f = V.field;
      if (s.fieldId && (!f || f.name !== s.fieldId)) f = await app.call('field', { name: s.fieldId });
      const known = {};
      for (const z of V.geo.zones) if (s.set.zones && z.name in s.set.zones) known[z.name] = s.set.zones[z.name];
      V.set({ ...s.set, zones: known });
      V.setField(s.fieldId ? f : null, s.opts);
    }
    if (s.camera)
      V.camera = { ...s.camera, h: s.camera.h * Math.max(1, (s.aspect || 1) / ((V.canvas.clientWidth || 1) / (V.canvas.clientHeight || 1))) };
    if (app.log) app.log(`Showing "${s.name}".`);
  }

  function scenesPanel(root, app) {
    const list = h('ul'),
      empty = h('p', {}, 'No scenes yet. Set up a view you like, then save it here.'),
      note = h('p', { role: 'status' }),
      name = h('input', {
        type: 'text',
        id: 'mv-scene-name',
        autocomplete: 'off',
        placeholder: 'Name',
        onkeydown: e => e.key === 'Enter' && add.click(),
      });
    const fail = e => {
      note.className = 'mv-bad';
      note.textContent = e.message;
    };
    const say = t => {
      note.className = '';
      note.textContent = t;
    };
    const add = h(
      'button',
      {
        type: 'button',
        class: 'go',
        onclick: async () => {
          try {
            say('');
            const s = await capture(app, { id: ++serial });
            s.name = name.value.trim() || freeName(s.label);
            store.scenes.unshift(s);
            name.value = '';
            persist();
            changed();
          } catch (e) {
            fail(e);
          }
        },
      },
      'Save view',
    );
    const a = h('select', { id: 'mv-cmp-a' }),
      b = h('select', { id: 'mv-cmp-b' }),
      side = h(
        'button',
        {
          type: 'button',
          onclick: () => {
            try {
              const find = v => (v === '0' ? null : store.scenes.find(s => s.id === +v)),
                A = find(a.value),
                B = find(b.value);
              // "current view" is captured now, so both sides stay put while the run goes on
              const now = { id: 0, name: 'Current view', look: A && B ? null : lookNow(app) };
              compare(app, A || now, B || now);
            } catch (e) {
              fail(e);
            }
          },
        },
        'Compare',
      );
    const of = h('select', { id: 'mv-pic-of', onchange: () => form() }),
      slot = h('div');
    const form = () => {
      const s = store.scenes.find(q => q.id === +of.value),
        V = viewerOf(app);
      slot.replaceChildren(
        pictureForm(app, {
          name: s ? s.name : 'picture',
          title: s ? s.name : V && V.field ? fieldInfo(V.field.name).label : '',
          size: () => (s && s.look && s.look.size ? s.look.size : V ? [V.canvas.clientWidth || 960, V.canvas.clientHeight || 600] : [960, 600]),
          make: async o => {
            const look = s ? s.look : lookNow(app);
            if (!look) throw Error('This scene was saved before the page was reloaded, so its result is gone. Show it, then choose Update.');
            const at = s ? look.size : [viewerOf(app).canvas.clientWidth || 960, viewerOf(app).canvas.clientHeight || 600];
            return M.picture(look, {
              ...o,
              size: at,
              sub: o.title === look.label ? look.case : look.label + (look.case ? '  ·  ' + look.case : ''),
              notes: o.notes ? withMoment(look) : '',
            });
          },
        }),
      );
    };
    const refresh = () => {
      const keepA = a.value,
        keepB = b.value,
        keepOf = of.value;
      empty.hidden = store.scenes.length > 0;
      list.replaceChildren(
        ...store.scenes.map(s => {
          const act = (label, f, extra) =>
            h(
              'button',
              {
                type: 'button',
                class: 'plain',
                ...extra,
                onclick: async () => {
                  try {
                    say('');
                    await f();
                  } catch (e) {
                    fail(e);
                  }
                },
              },
              label,
            );
          return h(
            'li',
            {},
            h(
              'button',
              { type: 'button', class: 'pic', 'aria-label': `Show ${s.name}`, onclick: () => showScene(app, s).catch(fail) },
              s.thumb ? h('img', { src: s.thumb, alt: '' }) : 'Show',
            ),
            h('input', {
              type: 'text',
              class: 'name',
              'aria-label': 'Scene name',
              value: s.name,
              onchange: e => {
                s.name = e.target.value.trim() || s.name;
                persist();
                changed();
              },
            }),
            h('small', {}, [s.label, s.case, s.moment].filter(Boolean).join(', ')),
            h(
              'div',
              { class: 'mv-btns' },
              act('Show', () => showScene(app, s)),
              act('Compare', () => compare(app, s, { id: 0, name: 'Current view', look: lookNow(app) }), {
                disabled: !s.look,
                title: s.look ? 'Next to the current view' : 'Its result went when the page was reloaded. Show it, then choose Update.',
              }),
              act('Update', async () => {
                await capture(app, s);
                persist();
                changed();
                say(`"${s.name}" now holds the current view and result.`);
              }),
              act('Delete', () => {
                store.scenes = store.scenes.filter(q => q !== s);
                persist();
                changed();
              }),
            ),
          );
        }),
      );
      const opts = [[0, 'Current view'], ...store.scenes.filter(s => s.look).map(s => [s.id, s.name])],
        fill = (el, v, d) => {
          el.replaceChildren(...opts.map(([i, t]) => h('option', { value: i }, t)));
          el.value = opts.some(o => String(o[0]) === v) ? v : String(d);
        };
      fill(a, keepA, (opts[1] || opts[0])[0]);
      fill(b, keepB, 0);
      fill(of, keepOf, 0);
      side.disabled = opts.length < 2;
    };
    root.append(
      h(
        'div',
        { class: 'mv' },
        h(
          'section',
          {},
          h('p', {}, 'A scene remembers the camera, field, colors and layers, together with the result on screen.'),
          h('div', { class: 'mv-row', style: 'grid-template-columns:minmax(0,1fr) auto' }, F('Name', name), add),
          note,
        ),
        h('section', {}, h('h3', {}, 'Saved scenes'), empty, list),
        h(
          'section',
          {},
          h('h3', {}, 'Side by side'),
          h('div', { class: 'mv-row' }, F('Left', a), F('Right', b)),
          h('div', { class: 'mv-btns' }, side),
        ),
        h('section', {}, h('h3', {}, 'Save a picture'), F('Of', of), slot),
      ),
    );
    refresh();
    form();
    return refresh;
  }

  /* ========== 12. animation ========== */
  const ui = {
    tab: 'run',
    kind: 'streaks',
    lines: 40,
    from: '',
    axis: 'x',
    shots: 30,
    back: true,
    degrees: 360,
    iso: '',
    lo: '',
    hi: '',
    color: '',
    round: false,
  };
  function animationPanel(root, app) {
    const top = h('section'),
      clips = h('ul'),
      none = h('p', {}, 'Nothing yet. Record a run, or make a clip from the result on screen.'),
      total = h('span', { class: 'mv-note' }),
      save = h('div');
    let live = null,
      chosen = null;
    const seg = h('div', { class: 'mv-seg', role: 'tablist', 'aria-label': 'Kind of animation' });
    const tab = (id, text) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          'aria-selected': ui.tab === id,
          onclick: () => {
            ui.tab = id;
            build();
          },
        },
        text,
      );
    const msg = h('p', { role: 'status' });
    const fail = e => {
      msg.className = 'mv-bad';
      msg.textContent = e.message;
    };

    /* record a run */
    function recordForm() {
      const tr = isTransient(app),
        s = rec.set,
        shown = (viewerOf(app) && viewerOf(app).field && viewerOf(app).field.name) || 'velocity-magnitude',
        want = new Set(s.fields || [shown]),
        all = fieldsNow(app),
        every = h('input', { type: 'number', id: 'mv-every', min: 0, step: 'any', value: s.every, oninput: e => (s.every = +e.target.value) }),
        kind = pickOne(
          'mv-kind',
          tr
            ? [
                ['steps', 'time steps'],
                ['time', 'seconds of flow'],
              ]
            : [['iters', 'iterations']],
          tr ? s.kind : 'iters',
          v => {
            if (!tr) return;
            const dt = +app.setup.run.dt || 0.01;
            s.every = v === 'time' ? +(s.every * dt).toPrecision(3) : Math.max(1, Math.round(s.every / dt));
            s.kind = v;
            every.value = s.every;
          },
        );
      const boxes = all.map(f =>
        check('mv-f-' + f.id, f.label, want.has(f.id), v => {
          v ? want.add(f.id) : want.delete(f.id);
          s.fields = want.size ? [...want] : null;
          sum.textContent = names();
        }),
      );
      const names = () => `Fields: ${[...want].map(id => fieldInfo(id).label).join(', ') || 'the one on screen'}`,
        sum = h('summary', {}, names());
      const run = (app.setup && app.setup.run) || {},
        many = h('input', { type: 'number', id: 'mv-many', min: 1, step: 1, value: (tr ? run.steps : run.iter) || 200 });
      const begin = async also => {
        try {
          msg.className = '';
          msg.textContent = '';
          if (!(+s.every > 0)) throw Error('Say how often to keep a frame: a number above zero.');
          closeStage();
          await arm(app);
          build();
          if (!also) return;
          const n = Math.max(1, Math.round(+many.value || 1)),
            r = await app.run(tr ? { steps: n, dt: run.dt, inner: run.inner } : { iters: n });
          await finish(app);
          if (r && r.why === 'error') throw Error((r.error || 'The run stopped with an error.') + ' The frames taken before that are kept.');
          build();
        } catch (e) {
          fail(e);
          build();
        }
      };
      return h(
        'section',
        {},
        tr ? null : h('p', {}, 'This case is steady, so a recording shows it settling. For motion in time, set General, Time to Transient.'),
        h('div', { class: 'mv-row' }, F('Keep a frame every', every), F('Counted in', kind)),
        h('details', {}, sum, h('div', { class: 'mv-chips' }, ...boxes)),
        check('mv-layers', 'Planes, arrows and streamlines on screen follow the flow', s.layers, v => (s.layers = v)),
        h(
          'div',
          { class: 'mv-row' },
          F(
            'Memory limit',
            pickOne(
              'mv-limit',
              [64, 128, 256, 512, 1024].map(v => [v, v < 1024 ? v + ' MB' : '1 GB']),
              s.limit,
              v => (s.limit = +v),
            ),
          ),
          F(
            'When it is full',
            pickOne(
              'mv-full',
              [
                ['thin', 'Thin it out'],
                ['stop', 'Stop recording'],
              ],
              s.full,
              v => (s.full = v),
            ),
          ),
        ),
        h(
          'div',
          { class: 'mv-row', style: 'grid-template-columns:minmax(0,1fr) auto' },
          F(tr ? 'Time steps to run' : 'Iterations to run', many),
          h('button', { type: 'button', class: 'go', onclick: () => begin(true) }, 'Record and run'),
        ),
        h('div', { class: 'mv-btns' }, h('button', { type: 'button', class: 'plain', onclick: () => begin(false) }, 'Only switch recording on')),
      );
    }
    function recording() {
      const text = h('span', {}),
        bar = h('progress', { max: 1, value: 0, 'aria-label': 'Memory used' }),
        info = h('p', {});
      live = () => {
        const c = rec.clip;
        if (!c) return;
        const f = c.frames[c.n - 1];
        text.textContent = f ? `${c.n} frame${c.n === 1 ? '' : 's'}, ${c.stamp(c.n - 1).replace(/^I/, 'i')}` : 'Waiting for the first frame';
        bar.value = c.bytes / (rec.set.limit * 1048576);
        const per = f ? c.bytes / c.n : 0;
        info.textContent =
          `${size(c.bytes)} of ${rec.set.limit} MB used` +
          (per
            ? `, about ${size(per)} a frame, room for ${Math.max(0, Math.floor((rec.set.limit * 1048576 - c.bytes) / per)).toLocaleString('en-US')} more.`
            : '.') +
          (rec.note ? ' ' + rec.note : '');
      };
      live();
      return h(
        'section',
        {},
        h('div', { class: 'mv-live' }, h('i', { class: 'mv-dot' }), h('b', {}, 'Recording'), text),
        bar,
        info,
        h('p', {}, 'Frames are kept whenever the case runs. Starting over begins a new clip.'),
        h(
          'div',
          { class: 'mv-btns' },
          h(
            'button',
            {
              type: 'button',
              class: 'rec',
              onclick: async () => {
                await finish(app);
                build();
              },
            },
            'Stop recording',
          ),
        ),
      );
    }

    /* clips from the result on screen */
    function resultForm() {
      const V = viewerOf(app),
        g = V && V.geo,
        d3 = g && g.dim === 3,
        box = h('div', { class: 'mv-row' }),
        bar = h('div'),
        have = V
          ? [...V.layers].filter(
              ([id, L]) =>
                L.type === 'lines' && !String(id).startsWith('mv-') && L.lines && L.lines.length && L.lines[0].t && L.lines[0].t.at(-1) > 0,
            )
          : [],
        zones = g ? g.zones.filter(z => !/^(wall|symmetry|axis)$/.test(z.type)) : [],
        kinds = [
          ['streaks', 'Moving streamlines'],
          ...(d3
            ? [
                ['turn', 'Turn around'],
                ['plane', 'Plane sweep'],
              ]
            : []),
          ['iso', d3 ? 'Sweep a surface of equal value' : 'Sweep a line of equal value'],
          ...(store.scenes.length > 1 ? [['path', 'Camera path through scenes']] : []),
        ];
      if (!kinds.some(k => k[0] === ui.kind)) ui.kind = 'streaks';
      const words = {
        streaks: 'Streaks travel along the streamlines at the speed of the flow. The clip repeats without a jump.',
        turn: 'The camera circles the part once.',
        plane: 'A plane slides through the domain, colored by the field on screen.',
        iso: 'The value climbs from low to high and shows where the flow takes it.',
        path: 'The camera glides from scene to scene, in the order of the list.',
      };
      const fields = fieldsNow(app).map(f => [f.id, f.label]),
        shown = (V && V.field && V.field.name) || 'velocity-magnitude';
      const lines = {
        streaks: () => [
          F(
            'Start from',
            pickOne(
              'mv-from',
              [...(have.length ? [['', 'Pathlines on Screen']] : []), ...zones.map(z => [z.name, z.name])],
              ui.from || (have.length ? '' : (zones.find(z => /inlet|far/.test(z.type)) || zones[0] || {}).name),
              v => (ui.from = v),
            ),
          ),
          F(
            'Lines',
            h('input', {
              type: 'number',
              id: 'mv-lines',
              min: 4,
              max: 200,
              step: 1,
              value: ui.lines,
              oninput: e => (ui.lines = clamp(Math.round(+e.target.value) || 40, 2, 200)),
            }),
          ),
        ],
        turn: () => [
          F(
            'Movement',
            pickOne(
              'mv-deg',
              [
                [360, 'Full turn'],
                [-360, 'Full turn, other way'],
                [30, 'Swing 30° each way'],
                [60, 'Swing 60° each way'],
              ],
              ui.degrees,
              v => (ui.degrees = +v),
            ),
          ),
        ],
        plane: () => [
          F(
            'Slide along',
            pickOne(
              'mv-axis',
              ['x', 'y', 'z'].map(a => [a, a]),
              ui.axis,
              v => (ui.axis = v),
            ),
          ),
          F(
            'Positions',
            h('input', {
              type: 'number',
              id: 'mv-shots',
              min: 4,
              max: 120,
              value: ui.shots,
              oninput: e => (ui.shots = clamp(Math.round(+e.target.value) || 30, 2, 120)),
            }),
          ),
          check('mv-back', 'There and back', ui.back, v => (ui.back = v)),
        ],
        iso: () => [
          F(
            'Field',
            pickOne('mv-iso', fields, ui.iso || shown, v => (ui.iso = v)),
          ),
          F(
            'Positions',
            h('input', {
              type: 'number',
              id: 'mv-shots',
              min: 4,
              max: 120,
              value: ui.shots,
              oninput: e => (ui.shots = clamp(Math.round(+e.target.value) || 30, 2, 120)),
            }),
          ),
          F(
            'From',
            h('input', { type: 'number', id: 'mv-lo', step: 'any', placeholder: 'Lowest', value: ui.lo, oninput: e => (ui.lo = e.target.value) }),
          ),
          F(
            'To',
            h('input', { type: 'number', id: 'mv-hi', step: 'any', placeholder: 'Highest', value: ui.hi, oninput: e => (ui.hi = e.target.value) }),
          ),
          d3
            ? F(
                'Color by',
                pickOne('mv-color', fields, ui.color || shown, v => (ui.color = v)),
              )
            : null,
          check('mv-back', 'There and back', ui.back, v => (ui.back = v)),
        ],
        path: () => [check('mv-round', 'Return to the first scene', ui.round, v => (ui.round = v))],
      };
      const say = h('p', {}, words[ui.kind]),
        fill = () => {
          say.textContent = words[ui.kind];
          box.replaceChildren(...lines[ui.kind]().filter(Boolean));
        };
      const go = h(
        'button',
        {
          type: 'button',
          class: 'go',
          onclick: async () => {
            const p = h('progress', { max: 1, value: 0, 'aria-label': 'Progress' });
            go.disabled = true;
            msg.className = '';
            msg.textContent = '';
            bar.replaceChildren(p);
            try {
              const c = await make(v => (p.value = v));
              keep(c);
              chosen = c;
              refresh();
              play(app, c);
            } catch (e) {
              fail(e);
            }
            bar.replaceChildren();
            go.disabled = false;
          },
        },
        'Make clip',
      );
      async function make(progress) {
        const look = lookNow(app);
        if (ui.kind === 'turn') return turn(look, { degrees: ui.degrees, seconds: Math.abs(ui.degrees) >= 360 ? 8 : 6 });
        if (ui.kind === 'path') return path(look, [...store.scenes].reverse(), { round: ui.round });
        if (ui.kind === 'streaks') {
          let L = [];
          if (!ui.from && have.length) for (const [, d] of have) L.push(...d.lines);
          else
            L = (
              await app.call('lines', {
                zone: ui.from || (zones.find(z => /inlet|far/.test(z.type)) || zones[0] || {}).name,
                n: ui.lines,
                field: shown,
              })
            ).lines;
          return streaks(look, L, look.field ? { own: look.geo.dim === 2 ? viewerOf(app).canvas.dataset.ink || tokens().ink : undefined } : {});
        }
        const shots = [],
          n = ui.shots;
        if (ui.kind === 'plane') {
          const d = 'xyz'.indexOf(ui.axis),
            { lo, hi } = look.geo.bounds,
            normal = [0, 1, 2].map(k => (k === d ? 1 : 0)),
            where = [];
          for (let i = 0; i < n; i++) {
            const v = lo[d] + (0.02 + (0.96 * i) / Math.max(1, n - 1)) * (hi[d] - lo[d]),
              origin = [0, 1, 2].map(k => (k === d ? v : (lo[k] + hi[k]) / 2)),
              r = await app.call('cut', { origin, normal, field: shown });
            if (r.pos.length) shots.push(r), where.push(v);
            progress((i + 1) / n);
          }
          if (!shots.length) throw Error('The planes met no cells. Try another direction.');
          const base = { ...look, layers: look.layers.filter(([, L]) => L.type !== 'tris'), set: M.glass(look) };
          return sweep(base, 'plane', shots, {
            name: 'Plane sweep',
            note: `${shots.length} positions along ${ui.axis}`,
            back: ui.back,
            seconds: ui.back ? 6 : 4,
            stamp: i =>
              `${ui.axis} = ${units(where[i], 'm') ? units(where[i], 'm').text + ' ' + units(where[i], 'm').unit : digits(where[i], hi[d] - lo[d]) + ' m'}`,
          });
        }
        const id = ui.iso || shown,
          info = fieldInfo(id),
          R = id === shown && look.field ? look.field : await app.call('field', { name: id }),
          a = ui.lo === '' ? R.min : +ui.lo,
          b = ui.hi === '' ? R.max : +ui.hi,
          vals = [];
        if (!(b > a)) throw Error('The highest value must be above the lowest one.');
        for (let i = 0; i < n; i++) {
          const v = a + ((i + 0.5) / n) * (b - a),
            r = await app.call('iso', { field: id, value: v, color: d3 ? ui.color || shown : id });
          if ((r.lines && r.lines.length) || (r.pos && r.pos.length)) shots.push(r), vals.push(v);
          progress((i + 1) / n);
        }
        if (!shots.length) throw Error(`${info.label} takes none of those values here. Widen the range.`);
        const base = { ...look, layers: look.layers.filter(([, L]) => L.type !== 'tris') };
        if (d3) {
          base.set = M.glass(look, 0.12);
          if ((ui.color || shown) !== shown) {
            base.field = await app.call('field', { name: ui.color });
            Object.assign(base, {
              fieldId: ui.color,
              label: fieldInfo(ui.color).label,
              unit: fieldInfo(ui.color).unit || '',
              opts: { ...look.opts, range: null },
            });
          }
        } else for (const s of shots) for (const l of s.lines) l.v = null; // plain ink over the contours
        const c = sweep(base, 'iso', shots, {
          name: 'Value sweep',
          note: `${info.label}, ${shots.length} values`,
          back: ui.back,
          seconds: ui.back ? 6 : 4,
          stamp: i => {
            const q = units(vals[i], info.unit);
            return `${info.label} ${q ? `${q.text} ${q.unit}` : `${digits(vals[i], (b - a) / 2)} ${info.unit || ''}`}`.trim();
          },
        });
        return c;
      }
      fill();
      return h(
        'section',
        {},
        F(
          'Animate',
          pickOne('mv-what', kinds, ui.kind, v => ((ui.kind = v), fill())),
        ),
        say,
        box,
        h('div', { class: 'mv-btns' }, go),
        bar,
      );
    }

    /* the list of clips, and saving the chosen one */
    function rangeBox(c) {
      c.view = c.view || { range: c.look.opts.range ? 'hand' : 'all', hand: c.look.opts.range };
      const v = c.view,
        redraw = () => stage.clip === c && stage.redraw && stage.redraw(),
        r = c.range() || [0, 1];
      v.hand = v.hand || r.map(x => +x.toPrecision(4));
      const num = k =>
        h('input', {
          type: 'number',
          step: 'any',
          id: `mv-r${k}`,
          value: v.hand[k],
          oninput: e => {
            v.hand = v.hand.slice();
            v.hand[k] = +e.target.value;
            redraw();
          },
        });
      const hand = h('div', { class: 'mv-row', hidden: v.range !== 'hand' }, F('Lowest', num(0)), F('Highest', num(1)));
      return [
        F(
          'Color range',
          pickOne(
            'mv-range',
            [
              ['all', 'Same for every picture'],
              ['each', 'Fitted to each picture'],
              ['hand', 'Set by hand'],
            ],
            v.range,
            x => {
              v.range = x;
              hand.hidden = x !== 'hand';
              redraw();
            },
          ),
        ),
        hand,
      ];
    }
    function refresh() {
      if (live) live();
      none.hidden = store.clips.length > 0;
      if (!store.clips.includes(chosen)) chosen = store.clips[0] || null;
      const sum = store.clips.reduce((s, c) => s + c.bytes, 0);
      total.textContent = sum > 1e6 ? `Clips hold ${size(sum)}. Delete the ones you don't need.` : '';
      clips.replaceChildren(
        ...store.clips.map(c =>
          h(
            'li',
            { class: 'text' },
            h('input', {
              type: 'text',
              class: 'name',
              'aria-label': 'Clip name',
              value: c.name,
              onchange: e => ((c.name = e.target.value.trim() || c.name), changed()),
            }),
            h('small', {}, `${c.note}${c.bytes > 1e5 ? ', ' + size(c.bytes) : ''}`),
            h(
              'div',
              { class: 'mv-btns' },
              h('button', { type: 'button', onclick: () => ((chosen = c), play(app, c)) }, icon('play'), 'Open player'),
              h(
                'button',
                {
                  type: 'button',
                  class: 'plain',
                  onclick: () => {
                    chosen = c;
                    refresh();
                    save.scrollIntoView({ block: 'nearest' });
                  },
                },
                'Save…',
              ),
              h(
                'button',
                {
                  type: 'button',
                  class: 'plain',
                  onclick: () => {
                    if (stage.clip === c) closeStage();
                    store.clips = store.clips.filter(q => q !== c);
                    changed();
                  },
                },
                'Delete',
              ),
            ),
          ),
        ),
      );
      if (save.of !== chosen) {
        save.of = chosen;
        save.replaceChildren(
          ...(chosen
            ? [
                h(
                  'section',
                  {},
                  h('h3', {}, `Save "${chosen.name}"`),
                  ...(chosen.kind === 'run' ? rangeBox(chosen) : []),
                  filmForm(app, () => chosen),
                ),
              ]
            : []),
        );
      }
    }
    function build() {
      live = null;
      seg.replaceChildren(tab('run', 'Record a run'), tab('now', 'From this result'));
      let body;
      try {
        body = ui.tab === 'run' ? (rec.on ? recording() : recordForm()) : resultForm();
      } catch (e) {
        body = h('p', {}, e.message);
      }
      top.replaceChildren(seg, body, msg);
      refresh();
    }
    root.append(h('div', { class: 'mv' }, top, h('section', {}, h('h3', {}, 'Clips'), none, clips, total), save));
    build();
    rec.changed = () => (rec.on === !!live || ui.tab !== 'run' ? refresh() : build());
    return refresh;
  }

  /* ========== 13. plugging in ========== */
  let mounted = null; // redraws whichever of the two panels is open
  function changed() {
    if (mounted) mounted();
  }
  const hooked = new WeakSet();
  function hook(app) {
    if (hooked.has(app) || !app.on) return;
    hooked.add(app);
    M.app = app;
    app.on('progress', e => {
      const s = newest(e);
      if (s) Object.assign(last, { iter: s.iter, step: s.step || 0, time: s.time || 0 });
      if (!rec.on) return;
      if (rec.exact) return pull(app);
      // no recorder in the worker: ask for the fields once the mark is passed
      const c = rec.clip,
        at = !c.transient ? last.iter : rec.set.kind === 'time' ? last.time : last.step;
      if (at < rec.next - rec.every * 1.01) rec.next = at + rec.every; // started over
      if (at >= rec.next - 1e-9) {
        while (rec.next <= at + 1e-9) rec.next += rec.every;
        grab(app);
      }
    });
    app.on('done', e => {
      if (e && Number.isFinite(e.iter)) Object.assign(last, { iter: e.iter, time: e.time || 0 });
      if (rec.on) pull(app);
      changed();
    });
    app
      .call('movie.now', {})
      .then(s => s && Object.assign(last, s))
      .catch(() => {});
    app.on('mesh', () => {
      if (rec.on) stopRec(app, 'The mesh changed, so recording stopped.');
      Object.assign(last, { iter: 0, step: 0, time: 0 });
      changed();
    });
    app.on('setup', () => changed());
  }
  // follow the app from its start, so the iteration and time are known when a panel opens later
  (function early(tries) {
    if (MR.app) hook(MR.app);
    else if (tries) setTimeout(early, 400, tries - 1);
  })(200);
  const panel = (id, title, alias, build) => ({
    id,
    panel: { group: 'results', title, alias },
    mount(el, app) {
      style();
      hook(app);
      mounted = build(el, app);
    },
    unmount() {
      mounted = null;
      rec.changed = () => {};
    },
    ...(id === 'scenes' ? { save: M.scenes.save, load: M.scenes.load } : {}),
  });
  (MR.pageExt = MR.pageExt || []).push(
    panel(
      'scenes',
      'Scenes and pictures',
      ['saved views', 'bookmarks', 'side by side', 'compare results', 'save picture', 'screenshot', 'hardcopy'],
      scenesPanel,
    ),
    panel('animation', 'Animation', ['video', 'movie', 'solution animation', 'record', 'GIF', 'playback'], animationPanel),
  );
  Object.assign(M, {
    play,
    compare,
    closeStage,
    store,
    rec,
    arm,
    finish,
    streaks,
    sweep,
    turn,
    path,
    Recorded,
    clip,
    keep,
    lookNow,
    capture,
    showScene,
    plan,
    ticks,
    hook,
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
