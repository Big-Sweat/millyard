/* The full-wave solver's heavy step on the graphics card, through WebGPU: A X = B, by A = P L U with row exchanges, as mom.factor and mom.back do it.

   await SW.card.ready()  -> { ok, name, buffer }            ok: false, with why, when there is no real card
   await SW.card.solve(A, X, N, sides, S, done)              A: Float32Array, N rows of N complex numbers, re im, left as it was; X: Float64Array, N rows of
       `sides`, the waves going in and the currents coming out; S: the team's counters, for stopping and progress; done: one flag for every mom.rows rows of
       A as they are filled, so copying starts before filling ends. S[9] turns 1 when X is ready.

   The matrix sits on the card in strips of columns, each one buffer, rows one after another; the waves are a last strip. For every panel of B columns:
     take the panel into its own buffer; for each column pick the largest entry, exchange two rows, and clear the column below; put the panel back;
     exchange the same rows in every strip; invert the panel's small triangle; finish the B rows of U beside it; and take L U off everything that is left.
   The waves have then been through L. The same steps from the bottom up, on that strip alone, take them through U. */
(function () {
  'use strict';
  const SW = globalThis.SW, card = (SW.card = {}), B = 128; card.rows = 48; let held = null;

  const HEAD = `struct S { N: u32, k: u32, c: u32, first: u32, wide: u32, off: u32, n: u32, rows: u32 }
@group(0) @binding(0) var<uniform> s: S;
const B = ${B}u;
fn mul(a: vec2f, b: vec2f) -> vec2f { return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
`;
  /* s: N, k first column of the panel, c its width, first and wide the strip's columns, from and n the columns to work on counted inside the strip, rows below k */
  const SMALL = HEAD + `
@group(0) @binding(1) var<uniform> col: vec4u;
@group(0) @binding(2) var<storage, read_write> A: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> P: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> U: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> T: array<vec2f>; // the triangle's inverse, then the row being used
@group(0) @binding(6) var<storage, read_write> best: array<vec2u>;
@group(0) @binding(7) var<storage, read_write> piv: array<vec2u>;
@compute @workgroup_size(16, 16) fn take(@builtin(global_invocation_id) g: vec3u) { if (g.x < s.c && g.y < s.rows) { P[g.y * B + g.x] = A[(s.k + g.y) * s.wide + s.k - s.first + g.x]; } }
@compute @workgroup_size(16, 16) fn give(@builtin(global_invocation_id) g: vec3u) { if (g.x < s.c && g.y < s.rows) { A[(s.k + g.y) * s.wide + s.k - s.first + g.x] = P[g.y * B + g.x]; } }
var<workgroup> top: atomic<u32>;
fn size(v: vec2f) -> u32 { return bitcast<u32>(dot(v, v)); } // positive numbers sort the same way as their bits
@compute @workgroup_size(256) fn peak(@builtin(global_invocation_id) g: vec3u, @builtin(workgroup_id) w: vec3u) {
  var v = 0u; if (g.x < s.rows) { v = size(P[g.x * B]); } atomicMax(&top, v); workgroupBarrier(); if (v == atomicLoad(&top) && g.x < s.rows) { best[w.x] = vec2u(v, g.x); }
}
@compute @workgroup_size(${B}) fn pick(@builtin(local_invocation_id) l: vec3u) {
  let j = col.x; var v = 0u; var p = j;
  for (var i = j / 256u; i < (s.rows + 255u) / 256u; i++) { let b = best[i]; if (b.x > v) { v = b.x; p = b.y; } }
  if (l.x == 0u) { piv[s.k + j] = vec2u(s.k + p, v); }
  if (l.x >= s.c) { return; }
  let a = P[p * B + l.x]; if (p != j) { P[p * B + l.x] = P[j * B + l.x]; P[j * B + l.x] = a; } T[B * B + l.x] = a;
}
@compute @workgroup_size(256) fn clear(@builtin(global_invocation_id) g: vec3u, @builtin(workgroup_id) w: vec3u) {
  let j = col.x; let i = g.x + (j / 256u) * 256u; var v = 0u; let on = i > j && i < s.rows;
  if (on) {
    let d = T[B * B + j]; let m = max(abs(d.x), abs(d.y)); let e = d / m; let q = vec2f(e.x, -e.y) / (dot(e, e) * m); let f = mul(P[i * B + j], q); P[i * B + j] = f;
    for (var c = j + 1u; c < s.c; c++) { let t = P[i * B + c] - mul(f, T[B * B + c]); P[i * B + c] = t; if (c == j + 1u) { v = size(t); } }
  }
  atomicMax(&top, v); workgroupBarrier(); let most = atomicLoad(&top); if (most == 0u) { if (g.x % 256u == 0u) { best[w.x + j / 256u] = vec2u(0u, j); } } else if (on && v == most) { best[w.x + j / 256u] = vec2u(v, i); }
}
@compute @workgroup_size(64) fn swap(@builtin(global_invocation_id) g: vec3u) {
  let q = g.x; if (q >= s.wide || (q + s.first >= s.k && q + s.first < s.k + s.c)) { return; }
  for (var j = 0u; j < s.c; j++) { let p = piv[s.k + j].x; if (p != s.k + j) { let a = (s.k + j) * s.wide + q; let b = p * s.wide + q; let t = A[a]; A[a] = A[b]; A[b] = t; } }
}
@compute @workgroup_size(${B}) fn turn(@builtin(local_invocation_id) l: vec3u) { // one column of the inverse of the unit lower triangle each
  let c = l.x; var y: array<vec2f, ${B}>;
  for (var i = 0u; i < B; i++) { var t = vec2f(select(0., 1., i == c), 0.); if (i > c && i < s.c) { for (var q = c; q < i; q++) { t -= mul(P[i * B + q], y[q]); } } y[i] = t; T[i * B + c] = t; }
}
@compute @workgroup_size(8, 16) fn side(@builtin(global_invocation_id) g: vec3u) { // U beside the panel, kept on its side: U[column][row]
  if (g.x >= s.n) { return; } let i = g.y; let o = s.off + g.x; var t = vec2f(); if (i < s.c) { for (var q = 0u; q <= i; q++) { t += mul(T[i * B + q], A[(s.k + q) * s.wide + o]); } } U[g.x * B + i] = t;
}
/* the way back up: the columns of U above and in one block, the inverse of its triangle, and the block's answers */
@compute @workgroup_size(16, 16) fn lift(@builtin(global_invocation_id) g: vec3u) { if (g.x < s.c && g.y < s.rows) { P[g.y * B + g.x] = A[g.y * s.wide + s.k - s.first + g.x]; } }
@compute @workgroup_size(${B}) fn flip(@builtin(local_invocation_id) l: vec3u) {
  let c = l.x; var y: array<vec2f, ${B}>;
  for (var r = 0u; r < B; r++) { let i = B - 1u - r; var t = vec2f(select(0., 1., i == c), 0.); if (i <= c && c < s.c) { for (var q = i + 1u; q <= c; q++) { t -= mul(P[(s.k + i) * B + q], y[q]); }
    let d = P[(s.k + i) * B + i]; let m = max(abs(d.x), abs(d.y)); let e = d / m; t = mul(t, vec2f(e.x, -e.y) / (dot(e, e) * m)); } else { t = vec2f(); } y[i] = t; T[i * B + c] = t; }
}
@compute @workgroup_size(8, 16) fn over(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= s.n) { return; } let i = g.y; var t = vec2f(); for (var q = i; q < s.c; q++) { t += mul(T[i * B + q], A[(s.k + q) * s.wide + g.x]); } U[g.x * B + i] = t;
}
@compute @workgroup_size(16, 16) fn keep(@builtin(global_invocation_id) g: vec3u) { if (g.x < s.n && g.y < s.c) { A[(s.k + g.y) * s.wide + s.off + g.x] = U[g.x * B + g.y]; } }
`;
  /* A -= L U in tiles of `r` rows by `c` columns, one to a thread; two complex numbers at a time */
  const big = (r, c, wx, wy) => { const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join(' '); return HEAD + `
@group(0) @binding(1) var<storage, read_write> A: array<vec4f>;
@group(0) @binding(2) var<storage, read> P: array<vec4f>;
@group(0) @binding(3) var<storage, read> U: array<vec4f>;
@compute @workgroup_size(${wx}, ${wy}) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = s.c + g.y * ${r}u; let j = g.x * ${c}u; if (i >= s.rows || j >= s.n) { return; } let a = i * B / 2u; let b = j * B / 2u;
  ${seq(r, (y) => seq(c, (x) => `var d${y}${x} = vec2f();`))}
  for (var q = 0u; q < B / 2u; q++) {
    ${seq(r, (y) => `let l${y} = P[a + ${y}u * B / 2u + q];`)}
    ${seq(c, (x) => `let u${x} = U[b + ${x}u * B / 2u + q]; let v${x} = u${x} * vec4f(1., -1., 1., -1.); let w${x} = u${x}.yxwz;`)}
    ${seq(r, (y) => seq(c, (x) => `d${y}${x} += vec2f(dot(l${y}, v${x}), dot(l${y}, w${x}));`))}
  }
  let o = ((s.k + i) * s.wide + s.off + j) / 2u; let ld = s.wide / 2u;
  ${seq(r, (y) => seq(c / 2, (x) => `A[o + ${y}u * ld + ${x}u] -= vec4f(d${y}${2 * x}, d${y}${2 * x + 1});`))}
}`; };

  const start = async () => {
    const gpu = globalThis.navigator && navigator.gpu; if (!gpu) return { ok: false, why: 'This computer has no graphics card that Sheenwork can use.' };
    const a = await gpu.requestAdapter({ powerPreference: 'high-performance' }), i = a && (a.info || {}); if (!a) return { ok: false, why: 'This computer has no graphics card that Sheenwork can use.' };
    if (i.isFallbackAdapter || a.isFallbackAdapter || /swiftshader|basic render|warp/i.test([i.description, i.device, i.architecture].join(' '))) return { ok: false, why: 'There is only a software stand-in for a graphics card here.' };
    const l = a.limits, d = await a.requestDevice({ requiredLimits: { maxBufferSize: l.maxBufferSize, maxStorageBufferBindingSize: l.maxStorageBufferBindingSize, maxComputeInvocationsPerWorkgroup: 256, maxComputeWorkgroupSizeX: 256, maxComputeWorkgroupSizeY: 256 } });
    const h = { ok: true, d, name: i.description || [i.vendor, i.architecture].filter(Boolean).join(' ') || 'Graphics card', buffer: Math.min(l.maxBufferSize, l.maxStorageBufferBindingSize), lost: false }; d.lost.then((e) => { h.lost = e.message || 'lost'; if (held && held.h === h) held = null; }); return h;
  };
  card.ready = async () => { if (held) return held.p; const me = (held = {}); me.p = start().then((h) => { me.h = h; return h; }, (e) => ({ ok: false, why: String(e.message || e) })); return me.p; };

  const pipes = async (h, shape) => {
    if (h.pipes && h.shape === shape) return h.pipes; const { d } = h, C = GPUShaderStage.COMPUTE, st = (binding, type) => ({ binding, visibility: C, buffer: { type } }), un = (binding) => ({ binding, visibility: C, buffer: { type: 'uniform', hasDynamicOffset: true } });
    const one = d.createBindGroupLayout({ entries: [un(0), un(1), ...[2, 3, 4, 5, 6, 7].map((b) => st(b, 'storage'))] }), two = d.createBindGroupLayout({ entries: [un(0), st(1, 'storage'), st(2, 'read-only-storage'), st(3, 'read-only-storage')] });
    const small = d.createShaderModule({ code: SMALL }), mm = d.createShaderModule({ code: big(...shape) }), make = (l, module, entryPoint) => d.createComputePipelineAsync({ layout: d.createPipelineLayout({ bindGroupLayouts: [l] }), compute: { module, entryPoint } }), names = ['take', 'give', 'peak', 'pick', 'clear', 'swap', 'turn', 'side', 'keep', 'lift', 'flip', 'over'];
    const all = await Promise.all([...names.map((n) => make(one, small, n)), make(two, mm, 'main')]), p = { one, two, big: all[names.length] }; names.forEach((n, i) => (p[n] = all[i])); h.shape = shape; return (h.pipes = p);
  };
  card.shape = [4, 4, 8, 4]; // rows and columns to a thread, threads across and down; the quickest of those tried

  card.bytes = (N, sides) => 8 * (N + 4) * (N + 4 + (sides || 0)) + 16 * B * (N + 4); // memory on the card
  /* seconds to factor N unknowns on an RTX 5070 Ti Laptop; others go by `pace`, measured at the start and again on every solve */
  card.work = (N) => 4.3e-13 * N ** 3 + 6.7e-9 * N ** 2;
  /* the whole solve: the processor fills the matrix while it is being copied over, whichever is slower */
  card.seconds = (N, threads, coated, pace) => card.work(N) * (pace || 1) + Math.max(8e-9, ((coated ? 3e-8 : 1.6e-8) * 22) / Math.max(1, threads)) * N ** 2 + 0.4;
  card.lose = () => { if (held && held.h && held.h.ok) held.h.d.destroy(); }; // for the tests
  card.solve = async function (A, X, N, sides, S, done, o) {
    o = o || {}; const h = await card.ready(); if (!h.ok) throw Error(h.why); const { d } = h, p = await pipes(h, o.shape || card.shape), M = 4 * Math.ceil(N / 4), R = 4 * Math.ceil(sides / 4), made = [], now = () => performance.now(), GB = GPUBufferUsage, buf = (size, usage) => { const b = d.createBuffer({ size, usage }); made.push(b); return b; };
    const stop = () => { if (h.lost) throw Error('The graphics card stopped answering.'); if (S && (Atomics.load(S, 0) || Atomics.load(S, 4))) throw Error('stopped'); }, till = async (f) => { while (!f()) { stop(); await new Promise((r) => setTimeout(r, 3)); } }, time = {}, t0 = now(), up = (a, b) => Math.ceil(a / b); d.pushErrorScope('validation'); d.pushErrorScope('out-of-memory'); let scoped = 2;
    try {
      const each = Math.min(M, Math.max(B, B * Math.floor(Math.min(o.limit || 1 << 30, h.buffer) / (8 * M * B)))), strips = [], add = (first, wide, end) => strips.push({ first, wide, end, A: buf(8 * M * wide, GB.STORAGE | GB.COPY_DST | GB.COPY_SRC) }); for (let c = 0; c < M; c += each) add(c, Math.min(each, M - c), Math.min(N, c + each)); add(M, R, M + sides);
      const last = strips.length - 1, waves = strips[last], P = buf(8 * M * B, GB.STORAGE), U = buf(8 * Math.max(each, R) * B, GB.STORAGE), T = buf(8 * B * (B + 1), GB.STORAGE), best = buf(8 * up(M, 256) + 8, GB.STORAGE), pv = buf(8 * M, GB.STORAGE | GB.COPY_SRC), us = buf(256 * (last + 2), GB.UNIFORM | GB.COPY_DST), uj = buf(256 * B, GB.UNIFORM | GB.COPY_DST);
      { const j = new Uint32Array(64 * B); for (let i = 0; i < B; i++) j[64 * i] = i; d.queue.writeBuffer(uj, 0, j); }
      for (const s of strips) { const e = (binding, buffer, size) => ({ binding, resource: size ? { buffer, size } : { buffer } }); s.one = d.createBindGroup({ layout: p.one, entries: [e(0, us, 32), e(1, uj, 16), e(2, s.A), e(3, P), e(4, U), e(5, T), e(6, best), e(7, pv)] }); s.two = d.createBindGroup({ layout: p.two, entries: [e(0, us, 32), e(1, s.A), e(2, P), e(3, U)] }); }
      scoped--; const full = await d.popErrorScope(); if (full) throw Error('There isn’t enough memory on the graphics card.');
      /* up, a slab of rows at a time */
      { const rows = Math.max(1, Math.min(N, Math.floor((1 << 26) / (8 * M)))), t = new Float32Array(2 * rows * each), per = SW.card.rows;
        for (let r = 0; r < N; r += rows) { const n = Math.min(rows, N - r); if (done) await till(() => { for (let b = Math.floor(r / per); b * per < r + n; b++) if (!Atomics.load(done, b)) return false; return true; });
          for (const s of strips) if (s !== waves) { const w = 2 * (s.end - s.first); for (let i = 0; i < n; i++) t.set(A.subarray(2 * ((r + i) * N + s.first), 2 * ((r + i) * N + s.first) + w), 2 * i * s.wide); d.queue.writeBuffer(s.A, 8 * r * s.wide, t, 0, 2 * n * s.wide); } stop(); if (done) await new Promise((f) => setTimeout(f, 0)); }
        if (S) await till(() => Atomics.load(S, 9)); const x = new Float32Array(2 * N * R); for (let i = 0; i < N; i++) for (let c = 0; c < 2 * sides; c++) x[2 * i * R + c] = X[2 * i * sides + c]; d.queue.writeBuffer(waves.A, 0, x); }
      await d.queue.onSubmittedWorkDone(); time.up = now() - t0;
      const line = []; let since = now(); const [tr, tc, wx, wy] = h.shape;
      const step = async (info, make) => { d.queue.writeBuffer(us, 0, info); const q = d.createCommandEncoder(), w = q.beginComputePass(); make((name, strip, slot, j, x, y) => { w.setPipeline(p[name]); w.setBindGroup(0, strips[strip].one, [256 * slot, 256 * j]); w.dispatchWorkgroups(x, y || 1); }, (strip, slot, n, rows) => { if (!n || !rows) return; w.setPipeline(p.big); w.setBindGroup(0, strips[strip].two, [256 * slot]); w.dispatchWorkgroups(up(n, tc * wx), up(rows, tr * wy)); }); w.end(); d.queue.submit([q.finish()]); line.push(d.queue.onSubmittedWorkDone()); if (line.length > 3) await line.shift(); stop(); };
      const holds = (k) => strips.findIndex((s) => k < s.first + s.wide);
      for (let k = 0; k < N; k += B) {
        const c = Math.min(B, N - k), rows = N - k, e = k + c, at = holds(k), info = new Uint32Array(64 * strips.length);
        strips.forEach((s, i) => { const f = Math.max(e, s.first), n = s === waves ? R : e < N ? Math.max(0, s.first + s.wide - f) : 0; info.set([N, k, c, s.first, s.wide, n ? f - s.first : 0, n, rows], 64 * i); });
        await step(info, (go, big) => {
          go('take', at, at, 0, up(c, 16), up(rows, 16)); go('peak', at, at, 0, up(rows, 256));
          for (let j = 0; j < c; j++) { go('pick', at, at, j, 1); if (j + 1 < rows) go('clear', at, at, j, up(rows, 256) - (j >> 8)); }
          go('give', at, at, 0, up(c, 16), up(rows, 16)); go('turn', at, at, 0, 1);
          strips.forEach((s, i) => { go('swap', i, i, 0, up(s.wide, 64)); const n = info[64 * i + 6]; if (!n) return; go('side', i, i, 0, up(n, 8), up(B, 16)); go('keep', i, i, 0, up(n, 16), up(c, 16)); big(i, i, n, rows - c); });
        });
        if (S) Atomics.store(S, 6, Math.round(960 * (1 - ((N - e) / N) ** 3)));
      }
      await d.queue.onSubmittedWorkDone(); time.solve = now() - since; since = now();
      for (let k = B * Math.floor((N - 1) / B); k >= 0; k -= B) {
        const c = Math.min(B, N - k), at = holds(k), s = strips[at], info = new Uint32Array(192); info.set([N, k, c, s.first, s.wide, 0, 0, k + c]); info.set([N, k, c, M, R, 0, R, k + c], 64); info.set([N, 0, 0, M, R, 0, R, k], 128);
        await step(info, (go, big) => { go('lift', at, 0, 0, up(c, 16), up(k + c, 16)); go('flip', at, 0, 0, 1); go('over', last, 1, 0, up(R, 8), up(B, 16)); go('keep', last, 1, 0, up(R, 16), up(c, 16)); big(last, 2, R, k); });
        if (S) Atomics.store(S, 6, Math.round(1000 - (40 * k) / N));
      }
      /* only the answers come back */
      const size = Math.max(8 * N, Math.min(1 << 26, 8 * N * R), 8 * R), room = buf(size, GB.MAP_READ | GB.COPY_DST), fetch = async (b, at, n) => { const q = d.createCommandEncoder(); q.copyBufferToBuffer(b, at, room, 0, n); d.queue.submit([q.finish()]); await room.mapAsync(GPUMapMode.READ, 0, n); return room.getMappedRange(0, n); };
      const v = new Uint32Array(await fetch(pv, 0, 8 * N)); for (let i = 0; i < N; i++) { const z = v[2 * i + 1]; if (!z || z >= 0x7f800000) throw Error('The equations have no single answer. Try another mesh size.'); } room.unmap();
      for (let r = 0, rows = Math.floor(size / (8 * R)); r < N; r += rows) { const n = Math.min(rows, N - r), x = new Float32Array(await fetch(waves.A, 8 * r * R, 8 * n * R)); stop(); for (let i = 0; i < n; i++) for (let c = 0; c < 2 * sides; c++) X[2 * (r + i) * sides + c] = x[2 * i * R + c]; room.unmap(); }
      time.back = now() - since; scoped--; const err = await d.popErrorScope(); if (err) throw Error(err.message); return time;
    } catch (e) { while (scoped > 0) { scoped--; const f = await d.popErrorScope().catch(() => null); if (f && !h.lost && e.message !== 'stopped') e = Error(f.message); } throw e; }
    finally { for (const b of made) b.destroy(); }
  };
})();
