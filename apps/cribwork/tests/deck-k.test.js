/* Keyword decks: read, mesh and run. node tests/deck-k.test.js */
const TR = require('./load'); let bad = 0; const ok = (n, c, x) => { if (!c) bad++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${x != null ? ': ' + x : ''}`); };
const p = (v, w) => String(v).padStart(w), row = (a) => a.map((v) => p(v, 10)).join('');
/* a steel block (tonne, mm, s) thrown at a wall, over a shell plate that is held at its edge, with the same model in comma format */
function deck(comma) {
  const L = ['$ a comment', '*KEYWORD', '*TITLE', 'Block and plate'], card = (a) => (comma ? a.join(', ') : row(a)), el = (a) => (comma ? a.join(',') : a.map((v) => p(v, 8)).join('')), nd = (a) => (comma ? a.join(',') : p(a[0], 8) + a.slice(1).map((v) => p(v, 16)).join(''));
  const N = [], E = [], Q = []; for (let k = 0; k <= 4; k++) for (let j = 0; j <= 2; j++) for (let i = 0; i <= 2; i++) N.push([1 + i + 3 * j + 9 * k, i * 5, j * 5, k * 5 + 0.1]);
  const id = (i, j, k) => 1 + i + 3 * j + 9 * k; for (let k = 0; k < 4; k++) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) E.push([E.length + 1, 1, id(i, j, k), id(i + 1, j, k), id(i + 1, j + 1, k), id(i, j + 1, k), id(i, j, k + 1), id(i + 1, j, k + 1), id(i + 1, j + 1, k + 1), id(i, j + 1, k + 1)]);
  for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) N.push([101 + i + 5 * j, 40 + i * 5, j * 5, 0]); for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) Q.push([201 + i + 4 * j, 2, 101 + i + 5 * j, 102 + i + 5 * j, 107 + i + 5 * j, 106 + i + 5 * j]);
  L.push('*NODE', ...N.map(nd), '*ELEMENT_SOLID', ...E.map(el), '*ELEMENT_SHELL', ...Q.map(el));
  L.push('*PART', 'Block', card([1, 1, 1]), 'Plate', card([2, 2, 2]), '*SECTION_SOLID', card([1, 1]), '*SECTION_SHELL', card([2, 2, 0.833, 5]), card([1.5, 1.5, 1.5, 1.5]));
  L.push('*MAT_PIECEWISE_LINEAR_PLASTICITY_TITLE', 'Mild steel', card([1, '7.85E-9', '2.07E5', 0.3, 250, 0, 0.6]), card([40.4, 5, 9]), '', '', '*MAT_003', card([2, '2.7E-9', '6.9E4', 0.33, 276, 500, 1]), card([0, 0, 0]));
  L.push('*DEFINE_CURVE', card([9]), ...[[0, 250], [0.1, 380], [1, 600]].map((r) => (comma ? r.join(',') : r.map((v) => p(v, 20)).join(''))), '*SET_NODE_LIST', card([5]), card([101, 106, 111, 116, 121]), '*BOUNDARY_SPC_SET', card([5, 0, 1, 1, 1, 1, 1, 1]));
  L.push('*INITIAL_VELOCITY_GENERATION', card([1, 2, 0, 0, 0, -50000]), card([0, 0, 0, 0, 0, 1]), '*RIGIDWALL_PLANAR', card([0, 0]), card([0, 0, 0, 0, 0, 1, 0.2]), '*CONTACT_AUTOMATIC_SINGLE_SURFACE', card([0, 0, 5]), card([0.15]), card([0]), '*CONTROL_TERMINATION', card(['2.0E-5']), '*LOAD_THERMAL_CONSTANT', card([1]), '*INCLUDE', 'other.k', '*END');
  return L.join('\n');
}
(async () => {
  for (const comma of [false, true]) {
    const r = await TR.deckK.read(deck(comma), { name: 'block.k' }), d = r.doc, m = d.materials[0], kinds = d.analyses[0].loads.map((l) => l.kind).sort().join(), t = comma ? 'commas' : 'fixed columns';
    ok(`${t}: parts and elements`, d.parts.length === 2 && r.summary.elements === 32, `${d.parts.length} parts, ${r.summary.elements} elements`); ok('   units worked out', r.units === 'tonne-mm-s', r.units);
    ok('   steel in SI', Math.abs(m.rho - 7850) < 1 && Math.abs(m.E / 2.07e11 - 1) < 1e-6 && m.plastic === 'multi' && m.curve.length === 3 && Math.abs(m.curve[1][1] - 3.8e8) < 1 && m.rate === 'cs' && Math.abs(m.csC - 40.4) < 1e-9, `${m.rho.toFixed(0)} kg/m3, ${(m.E / 1e9).toFixed(0)} GPa`);
    ok('   loads', kinds === 'fixed,initVel,rigidWall', kinds); ok('   shell thickness', Math.abs(d.parts[1].thick - 0.0015) < 1e-9); ok('   end time and friction', Math.abs(d.analyses[0].set.tEnd - 2e-5) < 1e-12 && d.analyses[0].set.mu === 0.15);
    ok('   says what it left out', r.issues.some((i) => /LOAD_THERMAL/.test(i.text)) && r.warnings.some((w) => /other\.k/.test(w)));
    const c = TR.testCtx({ assets: r.assets }), g = await TR.geom.build(d, r.assets), me = await TR.mesh.build(d, g, () => {}, c), q = await TR.solvers.explicit(d, g, me, d.analyses[0], c), b = q.impact.parts[0];
    ok('   runs: block starts at 50 m/s and is slowed by the wall', Math.abs(b.v0[2] + 50) < 1e-9 && b.v1[2] > -45, `${b.v0[2].toFixed(1)} to ${b.v1[2].toFixed(1)} m/s`); ok('   energy balance', Math.abs(q.impact.balance) < 0.01, q.impact.balance.toExponential(1));
  }
  const io = await TR.io.read('block.k', new TextEncoder().encode(deck(false)), {}); ok('opens through the file reader', io.format === 'k' && io.doc.parts.length === 2);
  console.log(bad ? bad + ' failed' : 'all passed'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL', e.message, e.hint || '', (e.stack || '').split('\n').slice(1, 4).join(' ')); process.exit(1); });
