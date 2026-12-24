/* Every accuracy check, run live by the app's Checks page and by tests/verify/run.js.
   check: { id, group, title, source, link, unit, run() -> { value, target, note? } }        errors are in dB, and per cent for the exact series
   Verdicts:  exact series against print: pass within 0.1 %, or 0.05 dB where the print is in dB.   Solver: pass within 0.5 dB, close within 1 dB, otherwise MISS.
   Curves read off a printed plot: the rms error over all points, pass within 1 dB, close within 2 dB. Misses stay in the list. */
(function () {
  'use strict';
  const SW = globalThis.SW, { mie, po } = SW, list = (SW.checks = []);
  const BHARTIA = 'P. Bhartia, Scattering by Imperfectly Conducting Bodies, PhD thesis, University of Manitoba, 1973, table 2.1, “Exact” column', BL = 'https://mspace.lib.umanitoba.ca/server/api/core/bitstreams/4e03ab79-65d9-424c-a8ff-e9af58cf5fc3/content';
  const WIS = 'W. J. Wiscombe, answers stored in the MIEV0 test program MVTstNew.f (method: NCAR/TN-140+STR, 1979), perfectly conducting case', WL = 'https://github.com/cfinch/Mie_scattering/blob/master/Wiscombe/MVTstNew.f';
  const x3 = (v) => String(+v.toPrecision(3));

  /* 1. the exact answer itself, against numbers in print */
  const G1 = 'Exact series against published values';
  for (const [x, t] of [[4.19, 0.638626], [5, 1.16884], [10, 0.92923]]) list.push({ id: 'MIE-B' + x, group: G1, exact: true, title: 'Echo back to the radar, ka ' + x, source: BHARTIA, link: BL, unit: 'πa²', run: () => ({ value: mie.back(x), target: t }) });
  const amp = (x, re, im) => (4 * (re * re + im * im)) / (x * x);
  list.push({ id: 'MIE-W0.099', group: G1, exact: true, title: 'Echo back to the radar, ka 0.099', source: WIS, link: WL, unit: 'πa²', run: () => ({ value: mie.back(0.099), target: amp(0.099, 4.773735e-7, 1.454155e-3), note: 'The published value comes from a small-sphere approximation.' }) });
  list.push({ id: 'MIE-W0.101', group: G1, exact: true, title: 'Echo back to the radar, ka 0.101', source: WIS, link: WL, unit: 'πa²', run: () => ({ value: mie.back(0.101), target: amp(0.101, 5.372092e-7, 1.543993e-3) }) });
  list.push({ id: 'MIE-W100', group: G1, exact: true, title: 'Echo back to the radar, ka 100', source: WIS, link: WL, unit: 'πa²', run: () => ({ value: mie.back(100), target: amp(100, -43.52508, -24.55873) }) });
  const S100 = [[0, 5020.256, -17.46518, 5020.256, -17.46518], [30, 53.52638, -11.23588, -33.53061, -7.285853], [60, -26.21449, -42.90513, 21.71234, 44.12456], [90, -2.489003, 49.97035, 3.504192, -49.91006], [120, -20.45134, 45.63103, 20.5579, -45.54104], [150, -49.9932, 0.8991646, 50.00835, -0.8611726]];
  for (const [d, a, b, c, e] of S100) for (const p of [0, 1]) if (d || !p) list.push({ id: 'MIE-W100-' + d + 'HV'[p], group: G1, exact: true, title: `Separate receiver, ka 100, ${d}° from straight on` + (d ? p ? ', E in the plane' : ', E across the plane' : ''), source: WIS, link: WL, unit: 'πa²', run: () => ({ value: mie.bistatic(100, (d * Math.PI) / 180)[p], target: p ? amp(100, c, e) : amp(100, a, b) }) });

  /* 2. the solver against the exact answer: the worst error anywhere in a band of sizes, not at hand-picked points */
  const G2 = 'Sphere: physical optics against the exact series', L = SW.look(Math.PI / 2, 0), solve = (x) => { const fc = po.sphereMesh(1, po.sphereCut(x)), F = po.field(fc, x, L, L); return [po.sigma(F.HH) / Math.PI, po.sigma(F.VV) / Math.PI]; };
  for (const [a, b] of [[0.1, 1], [1, 3], [3, 10], [10, 30], [30, 100], [100, 200]]) list.push({
    id: `PO-${a}-${b}`, group: G2, title: `Worst echo error for ka ${a} to ${b}`, source: 'Sheenwork’s exact series, checked above', unit: 'πa²', run() {
      const n = Math.max(40, Math.ceil((b - a) / 0.3)); let w = null, sum = 0;
      for (let i = 0; i <= n; i++) { const x = b / a > 5 ? a * Math.pow(b / a, i / n) : a + ((b - a) * i) / n, t = mie.back(x); for (const v of solve(x)) { const e = Math.abs(SW.dB(v / t)); sum += e * e; if (!w || e > w.e) w = { e, x, v, t }; } }
      return { value: w.v, target: w.t, note: `Worst at ka ${x3(w.x)}, of ${n + 1} sizes in HH and VV. Typical (rms) error ${Math.sqrt(sum / (2 * n + 2)).toFixed(2)} dB.` + (a < 10 ? ' Waves creep around a sphere this small, and physical optics leaves them out. The full-wave solver is for these.' : '') };
    }
  });

  /* 3. the mesh and the summation against the same theory done by calculus */
  const G3 = 'Solver mesh against physical optics by calculus';
  for (const x of [1, 10, 100, 200]) list.push({ id: 'MESH-' + x, group: G3, title: 'Round sphere without a mesh, ka ' + x, source: 'Closed form of the physical optics integral over a hemisphere, worked out for this app', unit: 'πa²', run: () => ({ value: solve(x)[1], target: po.sphere(x) }) });

  /* ---- shapes with edges and bounces ---- */
  const { ray, mesh, shapes } = SW, PI = Math.PI, mono = (M, f, th, ph) => ray.mono(M, f, SW.look((th * PI) / 180, (ph * PI) / 180)), lam = 0.03, f0 = SW.c0 / lam;
  const SAND = 'A. W. Doerry, Reflectors for SAR Performance Testing, second edition, Sandia National Laboratories, SAND2014-0882', SL = 'https://www.osti.gov/servlets/purl/1204079', CYL = 'Cylinder formulas after Knott, Shaeffer & Tuley, as printed in arXiv:1005.5337', CL = 'https://arxiv.org/pdf/1005.5337';
  const G4 = 'Ray solver against printed formulas for large shapes', big = (id, title, source, link, make, th, ph, want) => { for (const p of [0, 1]) list.push({ id: id + '-' + ['HH', 'VV'][p], group: G4, title: title + ', ' + ['HH', 'VV'][p], source, link, unit: 'm²', run: () => ({ value: mono(mesh.prepare(make()), f0, th, ph)[p], target: want }) }); };
  big('PLATE', 'Flat plate 10 by 10 wavelengths, face on', SAND + ', eq. A2', SL, () => shapes.plate(10 * lam, 10 * lam), 90, 0, 4 * PI * 1e4 * lam * lam);
  big('CYL-SIDE', 'Cylinder 5 wavelengths in radius, 15 long, side on', CYL, CL, () => shapes.cylinder(5 * lam, 15 * lam, 240), 90, 0, 2 * PI * 5 * 225 * lam * lam);
  big('CYL-END', 'The same cylinder, end on', CYL, CL, () => shapes.cylinder(5 * lam, 15 * lam, 240), 0, 0, 4 * PI ** 3 * 625 * lam * lam);
  const diag = (Math.acos(1 / Math.sqrt(3)) * 180) / PI;
  big('TRI', 'Three-sided corner, triangular, 20 wavelengths, into the corner', SAND + ', eq. A7', SL, () => shapes.trihedral(20 * lam, 'triangle'), diag, 45, ((4 * PI) / 3) * 16e4 * lam * lam);
  big('TRI-SQ', 'Three-sided corner, square, 20 wavelengths, into the corner', SAND, SL, () => shapes.trihedral(20 * lam, 'square'), diag, 45, 12 * PI * 16e4 * lam * lam);

  /* endless cylinder, exact, turned into a long one:  sigma = sigma_2D * 2 L^2 / lambda */
  const G5 = 'Ray solver against the exact cylinder series', bessel = (x, N) => {
    const J = new Float64Array(N + 2), m = 2 * Math.ceil((Math.max(N, x) + 30 + 3 * Math.cbrt(x) * 4) / 2), a = new Float64Array(m + 2); a[m] = 1e-300; for (let n = m; n > 0; n--) { a[n - 1] = ((2 * n) / x) * a[n] - a[n + 1]; if (Math.abs(a[n - 1]) > 1e200) for (let i = n - 1; i <= m; i++) a[i] *= 1e-200; }
    let s = a[0]; for (let n = 2; n <= m; n += 2) s += 2 * a[n]; for (let n = 0; n <= m; n++) a[n] /= s; for (let n = 0; n <= N + 1; n++) J[n] = a[n];
    const L = Math.log(x / 2) + 0.5772156649015329, Y = new Float64Array(N + 2); let y0 = L * a[0], y1 = L * a[1] - a[0] / x; for (let i = 1; 2 * i < m; i++) { const g = i % 2 ? -1 : 1; y0 -= (2 * g * a[2 * i]) / i; y1 += (g * (a[2 * i - 1] - a[2 * i + 1])) / i; } Y[0] = (2 / PI) * y0; Y[1] = (2 / PI) * y1; for (let n = 1; n <= N; n++) Y[n + 1] = ((2 * n) / x) * Y[n] - Y[n - 1]; return { J, Y };
  };
  /* echo width over wavelength: E along the axis (VV here), or across it (HH) */
  SW.cylinder2D = (x, along) => { const N = Math.ceil(x + 4 * Math.cbrt(x) + 6), { J, Y } = bessel(x, N); let re = 0, im = 0; for (let n = 0; n <= N; n++) { let j = J[n], y = Y[n]; if (!along) { j = n ? (n / x) * J[n] - J[n + 1] : -J[1]; y = n ? (n / x) * Y[n] - Y[n + 1] : -Y[1]; } const d = j * j + y * y, g = (n ? 2 : 1) * (n % 2 ? -1 : 1); re += (g * j * j) / d; im += (g * j * y) / d; } return (2 / PI) * (re * re + im * im); };
  for (const x of [3, 10, 30]) for (const p of [0, 1]) list.push({ id: `CYL2D-${x}-${'HV'[p]}`, group: G5, title: `Side on, ka ${x}, 20 wavelengths long, ${['HH', 'VV'][p]}`, source: 'Exact series for an endless metal cylinder, times 2L²/λ. Ends are left out of the exact value', unit: 'm²', run: () => ({ value: mono(mesh.prepare(shapes.cylinder((x * lam) / 2 / PI, 20 * lam, 240)), f0, 90, 0)[p], target: SW.cylinder2D(x, p) * lam * 2 * 400 * lam }) });

  /* whole curves read off printed plots, to about half a decibel */
  const G6 = 'Ray solver against measured curves';
  const NP = 'C. A. Balanis & L. A. Polka, High-Frequency Techniques for RCS Prediction of Plate Geometries, 1991, NTRS 19910018126', NPL = 'https://ntrs.nasa.gov/api/citations/19910018126/downloads/19910018126.pdf', GB = 'C. A. Balanis & T. Griesser, Electromagnetic Backscattering by Corner Reflectors, 1986, NTRS 19870002481', GBL = 'https://ntrs.nasa.gov/api/citations/19870002481/downloads/19870002481.pdf', TB = 'C. A. Balanis & A. C. Polycarpou, report TRC-EM-CAB-9402 part II, 1994, NTRS 19940020143', TBL = 'https://ntrs.nasa.gov/api/citations/19940020143/downloads/19940020143.pdf';
  const curve = (id, title, source, link, unit, make, f, look, p, scale, pts) => list.push({ id, group: G6, curve: true, points: pts, title, source: source + '. Values read off the plot, to about 0.5 dB', link, unit, run() { const M = mesh.prepare(make()), points = pts.map(([a, t]) => ({ x: a, target: t, value: SW.dB(mono(M, f, ...look(a))[p] / scale) })); return { points }; } });
  const pick = (from, step, v) => v.map((q, i) => [from + step * i, q]), within = (a, lo, hi) => a.filter((q) => q[0] >= lo && q[0] <= hi), LP = SW.c0 / 1e10, plate = () => shapes.plate(2 * LP, 6 * LP), flat = (a) => [90, a - 90];
  const soft = pick(0, 10, [-19.9, -20.1, -20.2, -18.5, -19.7, -16, -19.5, -11.9, -5.2, 1.8, -8.2, -11.7, -19.9, -16.6, -19.5, -18.9, -20.7, -20.7, -20.4]), hard = pick(0, 10, [-44.5, -32.8, -19.9, -14.4, -15, -19.2, -24, -10.1, -8.7, 1.3, -6.3, -10.5, -22, -18.9, -15.9, -14.6, -19.3, -30.6, -44.2]);
  curve('PLATE-SOFT', 'Plate 2 by 6 wavelengths, all angles, E along the long side (VV)', NP + ', fig. 4', NPL, 'dBsm', plate, 1e10, flat, 1, 1, soft);
  curve('PLATE-HARD-FRONT', 'The same plate, within 40° of face on, E across (HH)', NP + ', fig. 5', NPL, 'dBsm', plate, 1e10, flat, 0, 1, within(hard, 50, 130));
  curve('PLATE-HARD-EDGE', 'The same plate, more than 40° from face on, E across (HH)', NP + ', fig. 5', NPL, 'dBsm', plate, 1e10, flat, 0, 1, hard.filter((q) => q[0] < 50 || q[0] > 130));
  const GF = 9.4e9, GW = (5.6088 * SW.c0) / GF, corner = (deg) => () => shapes.dihedral(GW, GW, (deg * PI) / 180), side = (a) => [90, a];
  const d90 = pick(0, 5, [13.4, 13.2, 12.3, 11.9, 9.5, 8.1, 6.3, 4, 1, 10.6, -12, -15.7, -16.6, -14.4, -22.5, -19, -17.2, -17.7, -15.7]), d98 = pick(0, 5, [-16, -12.1, -1.2, 1.8, 0.5, -0.3, 1.7, 1, 10.4, -9.6, -17.2, -21.8, -17.3, -15.5, -24, -19.3, -18.9, -20.8, -18.4]);
  curve('DIH90-IN', 'Two-sided corner, 90°, looking into it (0 to 45°), VV', GB + ', fig. 7-4', GBL, 'dBsm', corner(90), GF, side, 1, 1, within(d90, 0, 45));
  curve('DIH90-OUT', 'Two-sided corner, 90°, from the side (50 to 90°), VV', GB + ', fig. 7-4', GBL, 'dBsm', corner(90), GF, side, 1, 1, within(d90, 50, 90));
  curve('DIH98-IN', 'Two-sided corner, 98°, looking into it (0 to 45°), VV', GB + ', fig. 7-5', GBL, 'dBsm', corner(98), GF, side, 1, 1, within(d98, 0, 45));
  curve('DIH98-OUT', 'Two-sided corner, 98°, from the side (50 to 90°), VV', GB + ', fig. 7-5', GBL, 'dBsm', corner(98), GF, side, 1, 1, within(d98, 50, 90));
  curve('TRI10', 'Three-sided corner, triangular, 10 wavelengths, 20° up, VV', TB + ', fig. 8, measured', TBL, 'dB over λ²', () => shapes.trihedral(10 * lam, 'triangle'), f0, (a) => [70, a], 1, lam * lam, pick(0, 5, [40.7, 33.8, 35.5, 38.1, 40.6, 41.7, 42.9, 43.8, 44.2, 44.2, 44, 43.4, 42.5, 41.2, 40, 37.4, 34.8, 33, 40.7]));
  curve('TRI5-SQ', 'Three-sided corner, square, 5 wavelengths, 24° up, VV', TB + ', fig. 7, full-wave (FDTD) curve', TBL, 'dB over λ²', () => shapes.trihedral(5 * lam, 'square'), f0, (a) => [66, a], 1, lam * lam, pick(0, 5, [36, 32.5, 31.6, 31.5, 34.7, 36.8, 38.4, 39.7, 40.4, 40.5]));

  /* got: for a full-wave check, the echo areas its case was solved for */
  SW.runCheck = function (c, got) {
    const t = Date.now(), r = c.run(got), took = () => (Date.now() - t) / 1000;
    if (c.curve) { const e = r.points.map((q) => q.value - q.target), rms = Math.sqrt(e.reduce((a, v) => a + v * v, 0) / e.length), w = e.reduce((b, v, i) => (Math.abs(v) > Math.abs(e[b]) ? i : b), 0), q = r.points[w], mid = [...e].map(Math.abs).sort((a, b) => a - b)[e.length >> 1]; return { id: c.id, curve: true, points: r.points, rms, dB: rms, verdict: rms <= 1 ? 'pass' : rms <= 2 ? 'close' : 'MISS', note: `Half the ${e.length} points are within ${mid.toFixed(1)} dB. Worst at ${+q.x.toFixed(2)}°: ${q.value.toFixed(1)} for ${+q.target.toFixed(1)} ${c.unit}.`, seconds: took() }; }
    const dB = c.inDB ? r.value - r.target : SW.dB(r.value / r.target), pc = 100 * (r.value / r.target - 1), e = Math.abs(dB);
    return { id: c.id, value: r.value, target: r.target, dB, percent: pc, note: r.note || '', verdict: c.inDB ? (e <= 0.05 ? 'pass' : 'MISS') : c.exact ? (Math.abs(pc) <= 0.1 ? 'pass' : 'MISS') : e <= 0.5 ? 'pass' : e <= 1 ? 'close' : 'MISS', seconds: took() };
  };
})();
