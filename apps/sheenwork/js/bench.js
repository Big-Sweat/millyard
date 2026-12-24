/* Checks of the full-wave solver, and of both solvers on the public benchmark shapes. Added to the list in checks.js.
   A full-wave check names a case. The case is solved once by every processor thread together, and its echo areas are handed to each check that wants them. */
(function () {
  'use strict';
  const SW = globalThis.SW, { mie, shapes, mesh, ray, checks } = SW, PI = Math.PI, IN = 0.0254, cases = (SW.cases = {});
  /* angles are azimuths in degrees in the XY plane; look: degrees printed in the source -> azimuth here */
  const flat = (a) => [PI / 2, (a * PI) / 180], add = (id, make, f, az, o) => (cases[id] = { make, f, az, tx: az.map(flat), asks: az.map((a, i) => [i, flat(a)]), ...o });
  const db = SW.dB, step = (a, b, d) => Array.from({ length: Math.round((b - a) / d) + 1 }, (_, i) => a + i * d);

  /* 7. small and middling spheres, exactly known */
  const G7 = 'Full-wave solver against the exact sphere', ball = () => shapes.sphere(1, 40), EX = 'Sheenwork’s exact series, checked above';
  for (const x of [0.1, 0.5, 1, 2.744, 4.493, 6]) {
    const id = 'S' + x; add(id, ball, (x * SW.c0) / 2 / PI, [0, 30, 75]);
    checks.push({ id: 'MOM-' + x, group: G7, wave: id, title: 'Echo back to the radar, ka ' + x, source: EX, unit: 'πa²', run(got) { let v = 0, e = -1; const t = mie.back(x); for (const s of got) for (const q of [s[0], s[1]]) if (Math.abs(db(q / PI / t)) > e) { e = Math.abs(db(q / PI / t)); v = q / PI; } return { value: v, target: t, note: 'The worse of HH and VV, from three sides.' + (x === 2.744 || x === 4.493 ? ' At this size a solver using only one of the two field equations can fail.' : '') }; } });
  }
  { const az = step(0, 180, 10); add('SB3', ball, (3 * SW.c0) / 2 / PI, [0], { asks: az.map((a) => [0, flat(a)]) }); for (const p of [0, 1]) checks.push({ id: 'MOM-BI-' + 'HV'[p], group: G7, wave: 'SB3', curve: true, title: 'Separate receiver all the way round, ka 3, ' + ['HH', 'VV'][p], source: EX, unit: 'dB over πa²', run: (got) => ({ points: az.map((a, i) => ({ x: a, target: db(mie.bistatic(3, ((180 - a) * PI) / 180)[1 - p]), value: db(got[i][p] / PI) })) }) }); }

  /* 8. shapes with measured echoes */
  const G8 = 'Full-wave solver on the public benchmark shapes', WOO = 'Shapes: A. C. Woo et al., IEEE Antennas Propag. Mag. 35(1), 1993, pp. 84–89', EM = 'https://www.emcos.com/wp-content/uploads/2014/03/Application_Note_RCS_Benchmark_Simple_Shapes.pdf';
  const ACES = 'Measured points as plotted by G. Carvajal et al., ACES Journal 24(5), 2009, ', AL = 'https://journals.riverpublishers.com/index.php/ACES/article/download/15991/13007/48311';
  const AUS = 'Austin RCS Benchmark Suite, problem IIIA, University of Texas at Austin', UL = 'https://github.com/UTAustinCEMGroup/AustinCEMBenchmarks', KEL = 'J. T. Kelley et al., IEEE Antennas Propag. Mag., Feb. 2020';
  const curve = (o, pts, get) => checks.push({ curve: true, unit: 'dBsm', ...o, run: (got) => ({ points: pts.map(([a, t], i) => ({ x: a, target: t, value: get(got, a, i) })) }) });
  const T20 = step(0, 180, 20), points = {
    /* read from the marks in the paper's own drawing, which sit on half decibels.  The missing one is hidden behind another mark. */
    ogive: ['Ogive, 10 in, 1.18 GHz', 'fig. 5', 1.18e9, shapes.ogive, (a) => a, [-42, -27, -17, -20, -15, -15, -20, -17, -27, -42], [-42, -45, -39, -24, -18, -18, -24, -39, -45, -42]],
    ogive2: ['Double ogive, 7.5 in, 1.57 GHz', 'fig. 6', 1.57e9, shapes.ogive2, (a) => a, [null, -29, -23, -38, -16, -19, -18.5, -17.5, -26.5, -33], [-32, -32, -34, -25, -18, -17.5, -23.5, -35, -33.5, -33]],
    cone: ['Cone-sphere, 27 in, 869 MHz', 'fig. 7. Angles there run from the round end, though its text says the point', 0.869e9, shapes.conesphere, (a) => 180 - a, [-16.5, -9, -5, -18, -15, -5, -18.5, -33.5, -19, -17.5], [-16.5, -17, -17.5, -18, -11, -11.5, -27, -17.5, -17.5, -17.5]] };
  for (const [id, [title, fig, f, make, turn, H, V]] of Object.entries(points)) { add(id, make, f, T20.map(turn)); [H, V].forEach((v, p) => curve({ id: 'MOM-' + id.toUpperCase() + '-' + 'HV'[p], group: G8, wave: id, title: title + ', ' + ['HH', 'VV'][p], source: ACES + fig + '. ' + WOO, link: AL }, T20.map((a, i) => [a, v[i]]).filter((q) => q[1] !== null), (got, a) => db(got[T20.indexOf(a)][p]))); }
  /* almond, every 5 degrees from the tip.  r: the university's own full-wave answer on a 0.6 mm mesh.  m: measured at Rye Canyon.  From the suite's data files, rounded to 0.1 dB
     Copyright 2023 The University of Texas at Austin; license in vendor/austin-rcs-benchmarks-LICENSE.txt */
  const A5 = step(0, 180, 5), almond = {
    '3.5rH': [-28.1, -28.1, -27.8, -27.4, -27.1, -27.7, -30, -34.9, -34.4, -30.4, -27.6, -25.3, -24.2, -22.9, -20.8, -19.8, -20.9, -23.3, -21, -20.4, -25.4, -21.9, -22, -27.6, -20.7, -22.7, -49.3, -25, -26.7, -35.2, -22.8, -19.8, -20.3, -23, -27.8, -31.4, -31.3],
    '3.5rV': [-40.2, -40.3, -40.7, -41.5, -42.3, -41.5, -39.3, -38.8, -43.2, -43.3, -34.9, -34.8, -41.5, -29.6, -25.6, -26, -28.8, -31.4, -31.7, -30.9, -31.3, -28.1, -26, -29, -40.4, -33, -32.3, -37, -39.3, -36.8, -37.3, -39.6, -41.6, -41.7, -41.1, -40.7, -40.6],
    '3.5mH': [-29.3, -29.2, -28.8, -28.4, -28.1, -28.8, -31.5, -35.7, -34, -30.4, -27.8, -26.7, -25.8, -24.3, -21.6, -20.5, -21.4, -24.1, -21.8, -21.4, -27.3, -23, -23.4, -28.3, -21.5, -23.3, -52.2, -25.4, -26.7, -36.9, -24.5, -21.2, -21.5, -24.4, -29.3, -33.6, -33.6],
    '3.5mV': [-41.1, -41.2, -41.7, -42.5, -42.9, -41.7, -39.9, -40.5, -46.9, -40.1, -34.9, -37, -38.9, -29, -26.3, -27.4, -30, -32.1, -32.3, -31.9, -32.1, -28.4, -26.9, -30.7, -40.6, -32.9, -32.7, -37.1, -38.6, -37, -37.8, -40.2, -42.2, -42.3, -41.8, -41.4, -41.4],
    '5.125rH': [-30.3, -30.3, -30.4, -30.8, -32.3, -35.4, -36.9, -34.8, -33.7, -36.1, -37.7, -27.7, -24.1, -22.1, -21, -21.9, -23.6, -21, -22.8, -22.1, -23.3, -22.2, -25, -22.7, -33.4, -23.9, -38.2, -22.8, -27.2, -30.6, -27.1, -36.6, -24.9, -22.9, -25.6, -31.7, -35.9],
    '5.125rV': [-42, -42.2, -42.5, -42.4, -41.5, -41.7, -45.8, -43.4, -41.9, -45.9, -36, -48, -30.7, -30.6, -28, -24.5, -26, -27.4, -28.1, -28, -26.3, -26, -29.2, -33.6, -28.9, -38.5, -32.7, -36.9, -36.8, -36.7, -39.6, -38.7, -38.5, -39.8, -41, -41.5, -41.6],
    '5.125mH': [-31.5, -31.4, -31.3, -31.9, -33.6, -36.6, -36.7, -35.7, -35.1, -39, -35.9, -27.9, -25.1, -23.3, -21.8, -23, -24.5, -21.4, -23.8, -22.9, -25.8, -23.1, -26.5, -23.2, -34.7, -24.4, -38, -23.1, -27.6, -31.8, -27.5, -34.5, -26.5, -24.7, -27.5, -33.6, -37.9],
    '5.125mV': [-43.1, -43, -42.9, -42.7, -42, -42.7, -47.5, -44.2, -43.5, -45.3, -37.3, -51.6, -31.3, -32.4, -28.3, -25.4, -27.1, -27.9, -28.9, -29.5, -27.5, -26.8, -29.3, -35.3, -29.2, -36.8, -32.6, -36.1, -37.2, -36.6, -39.8, -39.8, -39.4, -40.7, -41.9, -42.4, -42.4],
    '7rH': [-34.5, -34.6, -34.8, -35.1, -35.9, -38.8, -44.7, -39.6, -36.7, -47.2, -33.8, -29.3, -26.3, -22, -21.1, -23.4, -21.7, -23.2, -21.4, -23.4, -22.8, -22.7, -25.6, -28.9, -25.3, -25.2, -32.3, -26.5, -26.8, -33.8, -26.5, -33.3, -28.8, -24.2, -26.6, -32.9, -32.2],
    '7rV': [-42.5, -42.8, -43.9, -45.7, -45.4, -46.1, -48.9, -43.6, -45.6, -42.2, -39.1, -45.1, -30.8, -30.4, -25.6, -28.2, -25.4, -24.4, -24.5, -24.8, -25.7, -30.5, -28.3, -30.7, -29.6, -37.1, -32.5, -36.6, -36.3, -37.3, -38, -39.1, -38.6, -39.9, -40.7, -40.6, -40.5],
    '7mH': [-34.5, -34.6, -34.8, -35.7, -36.4, -39.8, -43.5, -39.8, -38.7, -48.2, -33.4, -30.5, -26.4, -22.5, -21.9, -24.2, -22.4, -23.9, -21.6, -23.5, -24.5, -23.9, -25.9, -29.3, -26, -24.8, -32, -27.1, -27, -32.1, -28.3, -33.6, -30, -24.8, -27, -32.8, -33.7],
    '7mV': [-42.4, -42.9, -43.8, -45.3, -44.5, -45.6, -51.4, -44.2, -47.3, -44.2, -39.3, -45, -32.1, -29.7, -26, -27.9, -25.2, -24.1, -24.8, -24.6, -26.1, -30.3, -28.6, -29.3, -28.8, -34.2, -31.4, -35.9, -34.7, -37.7, -38, -40.1, -39, -40.2, -41.6, -41.7, -41.9],
    '10.25rH': [-39.2, -39.4, -39.9, -40.8, -43.6, -46.1, -42.1, -58.4, -41.7, -46.6, -35.8, -32.1, -25.7, -22.7, -23.3, -22.5, -23.7, -22.5, -22.1, -22.3, -23, -23.7, -24.2, -26.4, -28.1, -30.5, -32.1, -29.1, -28.4, -26.3, -32.2, -32.5, -30.3, -43.1, -29.1, -30.5, -37.1],
    '10.25rV': [-50.2, -50.6, -50.6, -51, -52.5, -47.3, -47.5, -51, -47.9, -43.2, -40.1, -36, -31.3, -28.1, -27.4, -25.1, -26.9, -25.5, -25, -26, -27.9, -26.2, -30.7, -28.7, -28.9, -31, -33.5, -35.6, -37.1, -37.3, -37.2, -38.5, -38.6, -39.5, -39, -39.2, -39.4],
    '10.25mH': [-39.2, -39.8, -41, -42.4, -46.7, -46, -44.3, -54.8, -41.6, -46.1, -37.1, -33.4, -26.6, -23.4, -24, -23.3, -24.8, -23.9, -23.2, -23.3, -24.3, -26, -26.7, -27.7, -29.7, -29.3, -32, -29.3, -28.7, -28.7, -34.1, -31.2, -33.2, -39.1, -32.6, -33.9, -37.9],
    '10.25mV': [-49.8, -51.4, -49.2, -49.8, -52.4, -50.5, -49, -51.6, -48.2, -44.9, -41.2, -38.8, -32.2, -29.8, -28.2, -25.6, -27.1, -25.4, -24.9, -25.4, -28.1, -27.2, -31, -27.9, -29.4, -30.3, -32.8, -35.3, -36.5, -37.2, -37.9, -39.2, -39.1, -40.6, -40.1, -40.1, -39.2] };
  const nut = () => shapes.almond(9.936 * IN), who = { r: ['fine full-wave answer', AUS + ', ARCHIE-AIM code'], m: ['measurements', KEL + ', data in the ' + AUS] };
  for (const f of [3.5, 5.125, 7]) { add('almond' + f, nut, f * 1e9, A5); for (const w of ['r', 'm']) [0, 1].forEach((p) => curve({ id: `MOM-ALMOND-${f}-${w === 'r' ? 'REF' : 'MEAS'}-${'HV'[p]}`, group: G8, wave: 'almond' + f, title: `NASA almond, ${f} GHz, ${['HH', 'VV'][p]}, against the ${who[w][0]}`, source: who[w][1], link: UL }, A5.map((a, i) => [a, almond[f + w + 'HV'[p]][i]]), (got, a, i) => db(got[i][p]))); }
  /* the plate the ray solver gets wrong, solved in full */
  { const L = SW.c0 / 1e10; add('plate', () => shapes.plate(2 * L, 6 * L), 1e10, step(0, 180, 10).map((a) => a - 90)); for (const [id, p] of [['PLATE-SOFT', 1], ['PLATE-HARD-FRONT', 0], ['PLATE-HARD-EDGE', 0]]) { const c = checks.find((q) => q.id === id), t = c.points.filter((q) => id !== 'PLATE-HARD-EDGE' || (q[0] > 0 && q[0] < 180)); curve({ id: 'MOM-' + id, group: G8, wave: 'plate', title: c.title + (id === 'PLATE-HARD-EDGE' ? '. Exactly edge-on (0° and 180°) is left out: a plate with no thickness echoes nothing there' : ''), source: c.source, link: c.link }, t, (got, a) => db(got[Math.round(a / 10)][p])); } }

  /* 9. the ray solver on the same shape, at the highest frequency there is data for and at the lowest */
  const G9 = 'Ray solver on the NASA almond'; let M = null;
  for (const f of [10.25, 3.5]) [0, 1].forEach((p) => checks.push({ curve: true, unit: 'dBsm', id: `RAY-ALMOND-${f}-${'HV'[p]}`, group: G9, title: `NASA almond, ${f} GHz, ${['HH', 'VV'][p]}, against the fine full-wave answer`, source: who.r[1], link: UL, run() { M = M || mesh.prepare(nut()); return { points: A5.map((a, i) => ({ x: a, target: almond[f + 'r' + 'HV'[p]][i], value: db(ray.mono(M, f * 1e9, SW.look(...flat(a)))[p]) })) }; } }));
})();
