/* Triangle surfaces. A mesh is { P: Float64Array xyz per corner point, T: Uint32Array three points per triangle }, wound so normals point out. */
(function () {
  'use strict';
  const SW = globalThis.SW, shapes = (SW.shapes = {});
  /* A sphere from an icosahedron, each side cut n ways: 20 n^2 nearly equal triangles with every corner on the sphere */
  shapes.sphere = function (radius, n) {
    const g = (1 + Math.sqrt(5)) / 2, V = [[-1, g, 0], [1, g, 0], [-1, -g, 0], [1, -g, 0], [0, -1, g], [0, 1, g], [0, -1, -g], [0, 1, -g], [g, 0, -1], [g, 0, 1], [-g, 0, -1], [-g, 0, 1]].map(SW.unit);
    const F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    const P = [], T = [], seen = new Map();
    const point = (f, i, j) => { // i steps toward corner 1, j toward corner 2; shared points are found by their exact makeup
      const w = [[f[0], n - i - j], [f[1], i], [f[2], j]].filter((q) => q[1]).sort((a, b) => a[0] - b[0]), key = w.join(';'); let k = seen.get(key);
      if (k === undefined) { const p = [0, 0, 0]; for (const [v, c] of w) for (let d = 0; d < 3; d++) p[d] += V[v][d] * c; const u = SW.unit(p); k = P.length / 3; P.push(u[0] * radius, u[1] * radius, u[2] * radius); seen.set(key, k); }
      return k;
    };
    for (const f of F) for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) { T.push(point(f, i, j), point(f, i + 1, j), point(f, i, j + 1)); if (i + j < n - 1) T.push(point(f, i + 1, j), point(f, i + 1, j + 1), point(f, i, j + 1)); }
    return { P: Float64Array.from(P), T: Uint32Array.from(T) };
  };
  const grow = (P, T) => ({ P: Float64Array.from(P), T: Uint32Array.from(T) }), quad = (P, T, a, b, c, d) => { const i = P.length / 3; P.push(...a, ...b, ...c, ...d); T.push(i, i + 1, i + 2, i, i + 2, i + 3); };
  /* thin rectangle in the YZ plane, facing X: w along Y, h along Z */
  shapes.plate = (w, h) => { const P = [], T = []; quad(P, T, [0, -w / 2, -h / 2], [0, w / 2, -h / 2], [0, w / 2, h / 2], [0, -w / 2, h / 2]); return grow(P, T); };
  /* solid round bar along Z with flat ends; n sides */
  shapes.cylinder = (r, h, n) => { const P = [], T = []; for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n, b = (2 * Math.PI * (i + 1)) / n, p = [r * Math.cos(a), r * Math.sin(a)], q = [r * Math.cos(b), r * Math.sin(b)]; quad(P, T, [...p, -h / 2], [...q, -h / 2], [...q, h / 2], [...p, h / 2]); const k = P.length / 3; P.push(0, 0, h / 2, ...p, h / 2, ...q, h / 2, 0, 0, -h / 2, ...q, -h / 2, ...p, -h / 2); T.push(k, k + 1, k + 2, k + 3, k + 4, k + 5); } return grow(P, T); };
  /* two thin plates meeting on Z, open toward X: each w wide and h tall, `angle` between them in radians */
  shapes.dihedral = (w, h, angle) => { const P = [], T = [], c = w * Math.cos(angle / 2), s = w * Math.sin(angle / 2); for (const q of [1, -1]) quad(P, T, [0, 0, -h / 2], [c, q * s, -h / 2], [c, q * s, h / 2], [0, 0, h / 2]); return grow(P, T); };
  /* three thin plates on the XY, YZ and ZX planes with inner edges a: square or triangular */
  shapes.trihedral = (a, kind) => { const P = [], T = [], O = [0, 0, 0], X = [a, 0, 0], Y = [0, a, 0], Z = [0, 0, a]; if (kind === 'square') { quad(P, T, O, X, [a, a, 0], Y); quad(P, T, O, Y, [0, a, a], Z); quad(P, T, O, Z, [a, 0, a], X); } else { P.push(...O, ...X, ...Y, ...Z); T.push(0, 1, 2, 0, 2, 3, 0, 3, 1); } return grow(P, T); };
  /* a closed skin over rings of points about the X axis, from one tip to the other.  ring(u, a) -> [x, y, z], u from 0 to 1 */
  const skin = (rows, n, ring) => { const P = [], T = [], at = (i, j) => (i === 0 ? 0 : i === rows ? 1 + (rows - 1) * n : 1 + (i - 1) * n + (j % n)); P.push(...ring(0, 0)); for (let i = 1; i < rows; i++) for (let j = 0; j < n; j++) P.push(...ring(i / rows, (2 * Math.PI * j) / n)); P.push(...ring(1, 0)); for (let i = 0; i < rows; i++) for (let j = 0; j < n; j++) { if (i < rows - 1) T.push(at(i, j), at(i + 1, j + 1), at(i + 1, j)); if (i) T.push(at(i, j), at(i, j + 1), at(i + 1, j + 1)); } return grow(P, T); };
  /* The public benchmark targets of Woo, Wang, Schuh & Sanders, IEEE Antennas Propag. Mag. 35(1), 1993, pp. 84-89, about the X axis with the sharp tip toward +X.
     Formulas as printed in EMCoS Application Note 12.  Three slips in that print are put right by making the halves of each shape meet:
     almond 0.193333 and 1.61115 (printed 0.13333 and 1.91115), cone slope 2.925/23.821 = tan 7 deg (printed 0.87145), and 2.5 in for the short half of the double ogive (printed 5). */
  const IN = 0.0254, half = (a, deg) => { const s = Math.sin((deg * Math.PI) / 180), c = Math.cos((deg * Math.PI) / 180); return (x) => Math.max(0, Math.sqrt(Math.max(0, 1 - ((x / a) * s) ** 2)) - c) / (1 - c); };
  shapes.almond = (d) => skin(160, 96, (u, a) => { const t = u < 0.4 ? -0.416667 * Math.cos((u / 0.4) * (Math.PI / 2)) : (0.58333 * (u - 0.4)) / 0.6, tip = t > 0, q = tip ? Math.max(0, Math.sqrt(1 - (t / 2.08335) ** 2) - 0.96) : Math.sqrt(Math.max(0, 1 - (t / 0.416667) ** 2)); return [d * t, (tip ? 4.83345 : 0.193333) * d * q * Math.cos(a), (tip ? 1.61115 : 0.064444) * d * q * Math.sin(a)]; });
  const lathe = (rows, x, r) => skin(rows, 96, (u, a) => { const q = x(u), w = r(q); return [q, w * Math.cos(a), w * Math.sin(a)]; });
  shapes.ogive = () => { const f = half(5, 22.62); return lathe(120, (u) => IN * 5 * (2 * u - 1), (x) => IN * f(x / IN)); };
  shapes.ogive2 = () => { const f = half(5, 22.62), g = half(2.5, 46.4); return lathe(150, (u) => IN * (7.5 * u - 2.5), (x) => IN * (x < 0 ? g : f)(x / IN)); };
  shapes.conesphere = () => lathe(200, (u) => IN * (u < 0.25 ? -0.359 - 2.947 * Math.cos((u / 0.25) * Math.acos(-0.359 / 2.947)) : (23.821 * (u - 0.25)) / 0.75), (x) => { x /= IN; return IN * (x < 0 ? Math.sqrt(Math.max(0, 2.947 ** 2 - (x + 0.359) ** 2)) : 2.925 * (1 - x / 23.821)); });
  /* corner coordinates, unit normal and area of every triangle, in flat arrays for the solver; longest side for the mesh check */
  shapes.facets = function (m) {
    const n = m.T.length / 3, V = new Float64Array(9 * n), N = new Float64Array(3 * n), A = new Float64Array(n); let longest = 0, area = 0, volume = 0;
    for (let t = 0; t < n; t++) {
      for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) V[9 * t + 3 * c + d] = m.P[3 * m.T[3 * t + c] + d];
      const o = 9 * t, a = [V[o + 3] - V[o], V[o + 4] - V[o + 1], V[o + 5] - V[o + 2]], b = [V[o + 6] - V[o], V[o + 7] - V[o + 1], V[o + 8] - V[o + 2]], x = SW.cross(a, b), l = Math.hypot(x[0], x[1], x[2]);
      if (l > 0) for (let d = 0; d < 3; d++) N[3 * t + d] = x[d] / l;
      A[t] = l / 2; area += l / 2; volume += (x[0] * V[o] + x[1] * V[o + 1] + x[2] * V[o + 2]) / 6; longest = Math.max(longest, Math.hypot(a[0], a[1], a[2]), Math.hypot(b[0], b[1], b[2]), Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
    return { n, V, N, A, longest, area, volume };
  };
})();
