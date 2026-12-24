/* The exact answer for a metal sphere: the Mie series for a perfect conductor.
   With psi(x) = x j(x) and zeta(x) = x (j(x) - i y(x)):   a_n = psi'/zeta',  b_n = psi/zeta      (Bohren & Huffman 1983, ch. 4, limit of infinite index)
   Amplitudes S1 (E across the scattering plane) and S2 (E in it) follow Bohren & Huffman eq. 4.74.  sigma = 4 pi |S|^2 / k^2. */
(function () {
  'use strict';
  const SW = globalThis.SW, mie = (SW.mie = {});

  /* the series coefficients [aRe, aIm, bRe, bIm] for n = 1..N */
  mie.coefs = function (x) {
    if (!(x > 0) || !isFinite(x)) throw Error('The sphere needs a size and a frequency above zero.');
    const N = Math.ceil(x + 4.05 * Math.cbrt(x) + 10), M = N + 20 + Math.ceil(Math.sqrt(40 * N)), r = new Float64Array(M + 1);
    /* psi by the ratio psi_n / psi_{n-1}, run downward where it is stable; chi (that is -x y) upward where that is */
    for (let n = M - 1; n > 0; n--) r[n] = 1 / ((2 * n + 1) / x - r[n + 1]);
    const psi = new Float64Array(N + 1), chi = new Float64Array(N + 1), out = [new Float64Array(N + 1), new Float64Array(N + 1), new Float64Array(N + 1), new Float64Array(N + 1)];
    const s = Math.sin(x), c = Math.cos(x);
    /* start from whichever of psi_0, psi_1 is not near a zero */
    psi[0] = s; psi[1] = Math.abs(s) > 0.1 ? r[1] * s : s / x - c;
    for (let n = 2; n <= N; n++) psi[n] = r[n] * psi[n - 1];
    chi[0] = c; chi[1] = c / x + s; for (let n = 2; n <= N; n++) chi[n] = ((2 * n - 1) / x) * chi[n - 1] - chi[n - 2];
    /* zeta = psi + i chi (the e^{-iwt} wave going out is psi - i chi with this chi; magnitudes are what count, so stay with one) */
    for (let n = 1; n <= N; n++) {
      const p = psi[n], q = -chi[n], dp = psi[n - 1] - (n * p) / x, dq = -chi[n - 1] - (n * q) / x, da = dp * dp + dq * dq, db = p * p + q * q;
      out[0][n] = (dp * dp) / da; out[1][n] = (-dp * dq) / da; out[2][n] = (p * p) / db; out[3][n] = (-p * q) / db;
    }
    return { N, a: [out[0], out[1]], b: [out[2], out[3]] };
  };

  /* S1 and S2 at a scattering angle (0 = straight on, pi = back to the radar): [S1re, S1im, S2re, S2im] */
  mie.S = function (co, angle) {
    const mu = Math.cos(angle), o = [0, 0, 0, 0]; let p0 = 0, p1 = 1;
    for (let n = 1; n <= co.N; n++) {
      const tau = n * mu * p1 - (n + 1) * p0, f = (2 * n + 1) / (n * (n + 1)), ar = co.a[0][n], ai = co.a[1][n], br = co.b[0][n], bi = co.b[1][n];
      o[0] += f * (ar * p1 + br * tau); o[1] += f * (ai * p1 + bi * tau); o[2] += f * (ar * tau + br * p1); o[3] += f * (ai * tau + bi * p1);
      const p2 = ((2 * n + 1) * mu * p1 - (n + 1) * p0) / n; p0 = p1; p1 = p2;
    }
    return o;
  };

  /* Layers over a core, by the same series.  In every layer the wave is a mix of psi (regular) and zeta = psi + j chi (dying outward); the two tangential fields
     carry across each boundary, starting from the core: metal, or a solid ball of { e, ei, m, mi }.  Written for e^{+jwt}, losses as e - j ei.
     k: wavenumber, layers from the core outward { e, ei, m, mi, d }, R: outer radius.  Same shape of answer as coefs. */
  mie.layered = function (k, layers, R, core) {
    const c = SW.cx, { mul, div, add, sub, scale } = c, X = k * R, N = Math.ceil(X + 4.05 * Math.cbrt(X) + 10);
    /* psi, zeta and their slopes for one complex argument */
    const waves = (z) => {
      const M = N + 20 + Math.ceil(c.abs(z)) + Math.ceil(Math.sqrt(40 * N)), r = Array(M + 1).fill([0, 0]), iz = div([1, 0], z); for (let n = M - 1; n > 0; n--) r[n] = div([1, 0], sub(scale(iz, 2 * n + 1), r[n + 1]));
      const ep = c.exp([-z[1], z[0]]), em = c.exp([z[1], -z[0]]), sn = mul(sub(ep, em), [0, -0.5]), cs = scale(add(ep, em), 0.5), p = [sn], q = [mul(em, [0, 1])]; p[1] = c.abs(sn) > 0.1 * c.abs(cs) ? mul(r[1], sn) : sub(mul(sn, iz), cs); q[1] = mul(em, add(mul(iz, [0, 1]), [-1, 0]));
      for (let n = 2; n <= N; n++) { p[n] = mul(r[n], p[n - 1]); q[n] = sub(mul(scale(iz, 2 * n - 1), q[n - 1]), q[n - 2]); }
      const slope = (f) => f.map((v, n) => (n ? sub(f[n - 1], mul(scale(iz, n), v)) : v)); return { p, q, dp: slope(p), dq: slope(q) };
    };
    const mat = (l) => { const e = [l.e, -(l.ei || 0)], m = [l.m === undefined ? 1 : l.m, -(l.mi || 0)]; return { n: c.root(mul(e, m)), z: div(m, c.root(mul(e, m))) }; };
    let at = R - layers.reduce((a, l) => a + l.d, 0), A = [], B = []; if (!(at > 0)) throw Error('The coating is thicker than the sphere.'); // A[n]: E over H for the a waves, B[n]: E over H for the b waves; both 0 on metal
    if (core) { const { n, z } = mat(core), w = waves(scale(n, k * at)); for (let i = 1; i <= N; i++) { A[i] = mul(z, div(w.dp[i], w.p[i])); B[i] = mul(z, div(w.p[i], w.dp[i])); } } else for (let i = 1; i <= N; i++) A[i] = B[i] = [0, 0];
    for (const l of layers) {
      const { n, z } = mat(l), u = waves(scale(n, k * at)), v = waves(scale(n, k * (at + l.d))); at += l.d;
      for (let i = 1; i <= N; i++) {
        /* a: H = p + t q, E = z (p' + t q').   b: E = p + t q, H = (p' + t q') / z */
        const a = div(A[i], z), t = div(sub(u.dp[i], mul(a, u.p[i])), sub(mul(a, u.q[i]), u.dq[i])), b = div(B[i], z), s = div(sub(u.p[i], mul(b, u.dp[i])), sub(mul(b, u.dq[i]), u.q[i]));
        A[i] = mul(z, div(add(v.dp[i], mul(t, v.dq[i])), add(v.p[i], mul(t, v.q[i])))); B[i] = mul(z, div(add(v.p[i], mul(s, v.q[i])), add(v.dp[i], mul(s, v.dq[i]))));
      }
    }
    const w = waves([X, 0]), o = [0, 1, 2, 3].map(() => new Float64Array(N + 1));
    for (let i = 1; i <= N; i++) { const a = div(sub(w.dp[i], mul(A[i], w.p[i])), sub(w.dq[i], mul(A[i], w.q[i]))), b = div(sub(mul(B[i], w.dp[i]), w.p[i]), sub(mul(B[i], w.dq[i]), w.q[i])); o[0][i] = a[0]; o[1][i] = a[1]; o[2][i] = b[0]; o[3][i] = b[1]; }
    return { N, a: [o[0], o[1]], b: [o[2], o[3]] };
  };
  mie.coated = (k, layers, R) => mie.back(k * R, mie.layered(k, layers, R));
  /* light scattered and light taken out, over pi a^2, as the optics books print them */
  mie.efficiency = (x, co) => { let s = 0, e = 0; for (let n = 1; n <= co.N; n++) { const q = 2 * n + 1; s += q * (co.a[0][n] ** 2 + co.a[1][n] ** 2 + co.b[0][n] ** 2 + co.b[1][n] ** 2); e += q * (co.a[0][n] + co.b[0][n]); } return { sca: (2 * s) / (x * x), ext: (2 * e) / (x * x) }; };

  /* echo straight back to the radar, over the sphere's shadow area pi a^2.  x = ka, circumference over wavelength */
  mie.back = function (x, co) {
    co = co || mie.coefs(x); let re = 0, im = 0;
    for (let n = 1; n <= co.N; n++) { const f = (n & 1 ? -1 : 1) * (2 * n + 1); re += f * (co.a[0][n] - co.b[0][n]); im += f * (co.a[1][n] - co.b[1][n]); }
    return (re * re + im * im) / (x * x);
  };
  /* square metres, for a radius in metres and a frequency in hertz */
  mie.rcs = (radius, f, layers) => { const k = (2 * Math.PI * f) / SW.c0; return Math.PI * radius * radius * (SW.coat.on(layers) ? mie.coated(k, layers, radius) : mie.back(k * radius)); };
  /* separate transmitter and receiver, over pi a^2: [E across the plane, E in the plane] */
  mie.bistatic = (x, angle, co) => { const s = mie.S(co || mie.coefs(x), angle), g = 4 / (x * x); return [g * (s[0] * s[0] + s[1] * s[1]), g * (s[2] * s[2] + s[3] * s[3])]; };
})();
