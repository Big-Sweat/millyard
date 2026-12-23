/* The Ahmed body at 40 m/s against the wind tunnel of Graz University of Technology (Meile et al., CFD Letters 3(1), 2011).
   node tests/tunnel/car.js <25|35> [cells across = 120] [iterations = 1200] [nolegs]
   Cells across 120, 200 and 300 give about 0.43, 1.6 and 4.8 million cells. */
const MR = require('../load.js'),
  cad = MR.cad,
  [angle, cells = 120, n = 1200, bare] = process.argv.slice(2),
  legs = bare !== 'nolegs',
  MEASURED = { 25: [0.299, 0.345], 35: [0.279, 0.004] }[angle];
if (!MEASURED) throw Error('Say which rear: 25 or 35');
(async () => {
  const layers = +cells < 100 ? 4 : +cells < 160 ? 5 : +cells < 250 ? 6 : 7,
    first = { 4: 1.2e-3, 5: 8e-4, 6: 6e-4, 7: 5e-4 }[layers],
    raw = await cad.read('ahmed.stl', require('./ahmed.js')(+angle, legs)),
    part = cad.split(cad.prepare(raw, { unit: 'm', scale: 1 }), { by: 'face' });
  let t = Date.now();
  const m = cad.mesh(part, { cells: +cells, levels: 5, layers, first, ratio: 1.3, up: 2, down: 5, side: 2, floor: true, gap: legs ? 0 : 0.05 / 1.044, wake: 2, max: 2e7 });
  console.log(m.nc, 'cells in', ((Date.now() - t) / 1000).toFixed(0), 's, inside out:', MR.quality(m).bad);
  const s = MR.defaultSetup(),
    q = 0.5 * 1.2 * 40 ** 2 * 0.112;
  s.models.visc = 'sst';
  s.material.rho = 1.2;
  s.material.mu = (1.2 * 1.044 * 40) / 2.78e6;
  for (const z of m.zones) s.bc[z.name] = MR.defaultBC(z.type, z.name);
  Object.assign(s.bc.inlet, { U: 40, TI: 0.25, mr: 10 });
  const S = new MR.Solver(m, s),
    walls = m.zones.filter(z => z.type === 'wall' && z.name !== 'ground').map(z => z.name);
  t = Date.now();
  for (let i = 1; i <= +n; i++) {
    if (i === 300) S.s_.methods.pace = 'uniform'; // what the app does by itself when continuity stops falling
    const r = S.iterate();
    if (i % 100 === 0) {
      const F = S.forces(walls);
      console.log(String(i).padStart(5), 'drag', (F.x / q).toFixed(4), 'lift', (F.y / q).toFixed(4), 'continuity', r.cont.toExponential(1), ((Date.now() - t) / i).toFixed(0), 'ms a step');
    }
  }
  console.log('measured: drag', MEASURED[0], 'lift', MEASURED[1]);
  process.exit(0);
})();
