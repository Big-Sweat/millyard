/* Decks written for this test, read, solved, and compared with hand solutions. */
const TR = require('./load');
let bad = 0;
const ok = (name, c, info) => { if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + name + (info ? '  ' + info : '')); };
const close = (name, got, want, tol) => ok(name, Math.abs(got - want) <= tol * Math.abs(want || 1), 'got ' + (+got).toPrecision(6) + ', by hand ' + (+want).toPrecision(6) + ' (' + ((100 * (got - want)) / (want || 1)).toFixed(3) + ' %)');
async function solve(deck, o) {
  const r = TR.deckApdl.read(deck, Object.assign({ name: 'test' }, o)), h = TR.script.host({ doc: r.doc, assets: r.assets }), out = {};
  for (const a of r.doc.analyses) out[a.type + (out[a.type] ? Object.keys(out).length : '')] = await h.solve(a.id);
  const s = TR.script.session(h), ask = async (e) => { let v; await s.run('_v = ' + e); v = s.globals.get('_v'); return v; };
  return { r, h, out, ask, num: async (e) => { const v = await ask(e); return Array.isArray(v) ? v.map(Number) : +v; } };
}
const list = (r, level) => r.issues.filter((i) => i.level === level);
const only = process.argv[2];
const T = {
  /* three bars pinned at the top, meeting at a loaded node (forces from equilibrium and compatibility) */
  async truss() {
    const { r, num } = await solve(`/TITLE, Three-bar truss
/PREP7
ET,1,180
MP,EX,1,30E6
MP,PRXY,1,0.3
A1=1.5  ! area
R,1,A1
L0=120
N,1,-L0,0
N,2,0,0
N,3,L0,0
N,4,0,-L0
E,1,4
*REPEAT,3,1,0
FINISH
/SOLU
ANTYPE,STATIC
D,1,ALL,0,,3
D,4,UZ,0
F,4,FY,-20000
F,4,FX,10000
SOLVE
/POST1
PRNSOL,U
PRRSOL
*GET,U4,NODE,4,U,Y`);
    const s = 1 / Math.sqrt(2), EA = 30e6 * 1.5, L = 120, kv = EA / L + (2 * (EA / (L / s))) * s * s, kh = 2 * (EA / (L / s)) * s * s;
    close('truss: deflection down [in]', (await num('deformation.y at [0in, -120in, 0in]')) / 0.0254, -20000 / kv, 1e-4);
    close('truss: deflection across [in]', (await num('deformation.x at [0in, -120in, 0in]')) / 0.0254, 10000 / kh, 1e-4);
    ok('truss: nothing skipped', !list(r, 'skipped').length, list(r, 'skipped').map((i) => i.text + ': ' + i.why).join(' | '));
    ok('truss: *GET became a script line', /u4 =", deformation\.y at \[0, -120in, 0\]/.test(r.script), '');
  },
  /* cantilever of 2D beams made with FILL and EGEN, end force plus a line load */
  async beam() {
    const { r, num } = await solve(`/PREP7
/UNITS,MPA
ET,1,BEAM3
B=10
H=20
R,1,B*H,B*H**3/12,H
MP,EX,1,200000
MP,NUXY,1,0.3
N,1,0,0
N,11,1000,0
FILL,1,11
E,1,2
EGEN,10,1,1
/SOLU
D,1,ALL
F,11,FY,-100
SFBEAM,ALL,1,PRES,0.2
SOLVE`);
    const I = (10 * 20 ** 3) / 12, E = 2e5, L = 1000, shear = (100 * L + (0.2 * L * L) / 2) / ((5 / 6) * 200 * (E / 2.6));
    close('beam: tip deflection [mm]', 1e3 * (await num('min(deformation.y)')), -((100 * L ** 3) / (3 * E * I) + (0.2 * L ** 4) / (8 * E * I) + shear), 2e-3);
    ok('beam: section kept as 10 x 20', JSON.stringify(r.doc.parts[0].dims.map((d) => +(d[0] * 1e3).toFixed(6))) === '[10,20]');
    ok('beam: nothing skipped', !list(r, 'skipped').length, list(r, 'skipped').map((i) => i.why).join(' | '));
  },
  /* plane stress strip in tension with symmetry, nodes made in loops */
  async plate() {
    const { r, num, h } = await solve(`/PREP7
ET,1,PLANE182
KEYOPT,1,3,3
R,1,5
MP,EX,1,70000
MP,PRXY,1,0.33
NX=8 $ NY=4
*DO,J,0,NY
  *DO,I,0,NX
    N,1+I+J*100,I*10,J*10
  *ENDDO
*ENDDO
E,1,2,102,101
EGEN,NX,1,1
EGEN,NY,100,1,NX
/SOLU
NSEL,S,LOC,X,0
D,ALL,UX,0
NSEL,R,LOC,Y,0
D,ALL,UY,0
NSEL,S,LOC,X,80
SF,ALL,PRES,-100
ALLSEL
SOLVE
/POST1
PLNSOL,S,X`);
    close('plate: stress [MPa]', (await num('max(stress.x)')) / 1e6, 100, 1e-6);
    close('plate: stretch [mm]', 1e3 * (await num('max(deformation.x)')), (100 * 80) / 70000, 1e-6);
    ok('plate: 32 quads, 5 mm thick', (await h.mesh()).blocks[0].ne === 32 && Math.abs(r.doc.parts[0].thick - 0.005) < 1e-12);
    ok('plate: pressure sits on an edge', r.doc.analyses[0].loads.some((l) => l.kind === 'pressure' && l.scope.kind === 'edge'));
  },
  /* solid bar in fixed-column blocks: axial pull shared by the end nodes, then end shear by SFE on the top */
  async solid() {
    const nx = 10, ny = 2, nz = 2, id = (i, j, k) => 1 + i + (nx + 1) * (j + (ny + 1) * k), w = (v, n) => String(v).padStart(n), f = (v) => v.toExponential(13).replace(/e([+-])(\d)$/, 'E$10$2').padStart(21);
    let nb = 'NBLOCK,6,SOLID\n(3i9,6e21.13e3)\n', eb = 'EBLOCK,19,SOLID,40\n(19i9)\n', ne = 0;
    for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) nb += w(id(i, j, k), 9) + w(0, 9) + w(0, 9) + f(i * 0.01) + f(j * 0.005) + f(k * 0.005) + '\n';
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) eb += [1, 1, 1, 1, 0, 0, 0, 0, 8, 0, ++ne, id(i, j, k), id(i + 1, j, k), id(i + 1, j + 1, k), id(i, j + 1, k), id(i, j, k + 1), id(i + 1, j, k + 1), id(i + 1, j + 1, k + 1), id(i, j + 1, k + 1)].map((v) => w(v, 9)).join('') + '\n';
    const deck = `/PREP7\nET,1,185\nMP,EX,1,2E11\nMP,PRXY,1,0\nMP,DENS,1,7800\n${nb}N,R5.3,LOC,       -1,\n${eb}        -1\nCMBLOCK,ENDX,NODE,2\n(8i10)\n${w(id(nx, 0, 0), 10)}${w(id(nx, ny, 0), 10)}\n`;
    const { r, num } = await solve(`${deck}/SOLU\nNSEL,S,LOC,X,0\nD,ALL,ALL\nNSEL,S,LOC,X,0.1\n*GET,NC,NODE,,COUNT\nF,ALL,FX,9000/NC\nALLSEL\nESEL,S,CENT,Z,0.005,0.01\nSFE,ALL,6,PRES,,2E5\nALLSEL\nSOLVE\n`);
    /* equal nodal forces are uneven near the end, so the stretch is taken between two sections away from it */
    close('solid: stretch over 40 mm [m]', (await num('deformation.x at [60mm, 5mm, 5mm]')) - (await num('deformation.x at [20mm, 5mm, 5mm]')), (9000 * 0.04) / (2e11 * 1e-4), 5e-3); close('solid: end force carried [N]', (await num('reaction()'))[0], -9000, 1e-6);
    const I = 1e-2 ** 4 / 12, q = 2e5 * 0.01; close('solid: bending down [m]', await num('deformation.z at [0.1m, 5mm, 5mm]'), -((q * 0.1 ** 4) / (8 * 2e11 * I) + (q * 0.01) / 2 / ((5 / 6) * 1e-4 * 1e11)), 2e-2);
    ok('solid: 40 bricks, one part', r.summary.elements === 40 && r.doc.parts.length === 1 && r.doc.units === 'm'); ok('solid: nothing skipped', !list(r, 'skipped').length, list(r, 'skipped').map((i) => i.text + i.why).join(' | '));
  },
  /* first bending modes of a clamped steel strip built from a BLOCK */
  async modal() {
    const { out, r } = await solve(`/PREP7
ET,1,186
MP,EX,1,2.0E11
MP,PRXY,1,0.3
MP,DENS,1,7850
BLOCK,0,0.5,0,0.03,0,0.01
ESIZE,0.01
VMESH,ALL
/SOLU
ANTYPE,MODAL
MODOPT,LANB,4
DA,6,ALL
SOLVE
FINISH
/POST1
SET,LIST`);
    const w = (E, I, m, L, b) => (b * b * Math.sqrt((E * I) / m)) / (2 * Math.PI * L * L), A = 0.03 * 0.01, m = 7850 * A, f = out.modal.sets.map((s) => s.freq);
    close('modal: 1st bending [Hz]', f[0], w(2e11, (0.03 * 0.01 ** 3) / 12, m, 0.5, 1.8751), 8e-3);
    close('modal: 1st sideways [Hz]', f[1], w(2e11, (0.01 * 0.03 ** 3) / 12, m, 0.5, 1.8751), 1.2e-2);
    ok('modal: part is an editable block', r.doc.parts[0].src.shape === 'box' && r.doc.analyses[0].loads[0].kind === 'fixed' && r.doc.analyses[0].loads[0].scope.items[0][1] === 0);
  },
  /* wall with a fixed temperature on one side and air on the other, then the stress it causes */
  async thermal() {
    const { num, r } = await solve(`/PREP7
ET,1,70
MP,KXX,1,40
MP,EX,1,2E11
MP,PRXY,1,0.3
MP,ALPX,1,1.2E-5
BLOCK,0,0.2,0,0.05,0,0.05
ESIZE,0.0125
VMESH,1
/SOLU
ANTYPE,STATIC
NSEL,S,LOC,X,0
D,ALL,TEMP,100
NSEL,S,LOC,X,0.2
SF,ALL,CONV,200,20
ALLSEL
SOLVE
FINISH
/PREP7
ETCHG,TTS
/SOLU
ANTYPE,STATIC
TREF,20
LDREAD,TEMP,,,,,'job',RTH
NSEL,S,LOC,X,0
D,ALL,UX,0
NSEL,R,LOC,Y,0
D,ALL,UY,0
NSEL,S,LOC,X,0
NSEL,R,LOC,Z,0
D,ALL,UZ,0
ALLSEL
SOLVE
/POST1
PRNSOL,TEMP`);
    const q = (100 - 20) / (0.2 / 40 + 1 / 200), T2 = 20 + q / 200;
    close('thermal: far side [°C]', (await num('temperature at [0.2m, 25mm, 25mm]')) - 273.15, T2, 1e-4);
    ok('thermal: two analyses, linked', r.doc.analyses.length === 2 && r.doc.analyses[1].from === r.doc.analyses[0].id);
    close('thermal: free growth [m]', await num('deformation.x at [0.2m, 0m, 0m]'), 1.2e-5 * 0.2 * ((100 + T2) / 2 - 20), 1e-2); // the held face stays flat, which bends this a little
  },
  /* thick cylinder under inside pressure, quarter ring by booleans, plane strain */
  async ring() {
    const { num, r } = await solve(`/PREP7
/UNITS,MPA
ET,1,PLANE183,,,2
MP,EX,1,2E5
MP,PRXY,1,0.3
PCIRC,50,100,0,90
ESIZE,5
AMESH,ALL
/SOLU
CSYS,1
NSEL,S,LOC,Y,0
D,ALL,UY,0
NSEL,S,LOC,Y,90
D,ALL,UX,0
NSEL,S,LOC,X,50
SF,ALL,PRES,60
ALLSEL
SOLVE`);
    const u = (((1.3 * 60 * 50 * 50) / (2e5 * (100 ** 2 - 50 ** 2))) * ((1 - 0.6) * 50 ** 2 + 100 ** 2)) / 50;
    close('ring: bore growth [mm]', 1e3 * (await num('deformation.x at [50mm, 0mm, 0mm]')), u, 3e-3); close('ring: hoop stress at the bore [MPa]', (await num('stress.y at [50mm, 0mm, 0mm]')) / 1e6, (60 * (100 ** 2 + 50 ** 2)) / (100 ** 2 - 50 ** 2), 2e-2);
    ok('ring: nothing skipped', !list(r, 'skipped').length, list(r, 'skipped').map((i) => i.text + i.why).join(' | '));
  },
  /* plate with a hole by ASBA: far stress times about three */
  async hole() {
    const { num, r } = await solve(`/PREP7
ET,1,183
KEYOPT,1,3,3
R,1,1
MP,EX,1,2.1E5
MP,PRXY,1,0.3
RECTNG,0,100,0,100
PCIRC,5
ASBA,1,2
ESIZE,4
LSEL,S,RADIUS,,5
LESIZE,ALL,1
LSEL,ALL
AMESH,ALL
/SOLU
DL,1,,SYMM
NSEL,S,LOC,X,0
D,ALL,UX,0
NSEL,S,LOC,Y,0
D,ALL,UY,0
ALLSEL
SFL,2,PRES,-10
SOLVE`, {});
    close('hole: peak stress [MPa]', (await num('max(stress.x)')) / 1e6, 30.2, 5e-2); ok('hole: one flat profile', r.doc.parts.length === 1 && r.doc.parts[0].src.shape === 'sheetProfile');
  },
  /* two materials on one mesh share their nodes; a drilled block goes past yield in two load steps */
  async parts() {
    const a = await solve(`/prep7\net,1,185\nmp,ex,1,2e11\nmp,ex,2,7e10\nmp,prxy,1,0\nmp,prxy,2,0\nn,1\nngen,3,1,1,,,1\nngen,2,10,1,3,1,,1\nngen,2,100,1,13,1,,,1\nmat,1\ne,1,2,12,11,101,102,112,111\nmat,2\ne,2,3,13,12,102,103,113,112\n/solu\nnsel,s,loc,x,0\nd,all,all\nnsel,s,loc,x,2\nsf,all,pres,-1e6\nallsel\nsolve`);
    close('parts: two materials in a row [m]', await a.num('deformation.x at [2m, 0.5m, 0.5m]'), 1e6 / 2e11 + 1e6 / 7e10, 1e-6);
    const b = await solve(`/prep7\net,1,187\nmp,ex,1,2e5\nmp,prxy,1,.3\ntb,biso,1\ntbdata,1,250,2000\nblc4,0,0,60,30,10\ncyl4,15,15,5,,,,10\nvsbv,1,2\nesize,6\nmshape,1,3d\nvmesh,all\n/solu\nnlgeom,on\nasel,s,loc,x,0\nda,all,all\nasel,s,loc,x,60\nsfa,all,1,pres,-50\nallsel\ntime,1\nnsubst,5\nsolve\nasel,s,loc,x,60\nsfa,all,1,pres,-120\nallsel\ntime,2\nsolve\n/post1\nplnsol,nl,epeq`);
    ok('parts: drilled block stays a profile, two steps in one analysis', b.r.doc.parts[0].src.shape === 'extrude' && b.r.doc.analyses.length === 1 && b.r.doc.analyses[0].set.steps === 2); close('parts: support carries the pull [N]', -(await b.num('reaction()'))[0], 120 * 300, 2e-2); ok('parts: it yields at the hole', (await b.num('max(plastic)')) > 1e-3 && (await b.num('max(plastic at 1s)')) < 1e-6);
  },
  /* a project written as a deck and read again gives the same answers */
  async write() {
    const go = async (name, src, e) => { const h = TR.script.host(), s = TR.script.session(h); await s.run('units mm\n' + src + '\nsolve\n_a = ' + e); const text = await TR.deckApdl.write(h.doc, await h.build(), await h.mesh(), null, null, {}), q = await solve(text); close('write: ' + name, await q.num(e), +s.globals.get('_a'), 1e-3); ok('write: ' + name + ' reads back whole', !list(q.r, 'skipped').length && !/Not written/.test(text), list(q.r, 'skipped').map((i) => i.text.slice(0, 40) + ' ' + i.why).slice(0, 3).join(' | ')); };
    await go('bracket, force and pressure', 'part b = bracket material=al6061\nmesh size 8mm\nanalysis s = static\nfix b.x-\nforce b.x+ 200N down\npressure b.z+ 1MPa', 'max(deformation)');
    await go('bricks with weight', 'part b = block 80mm 20mm 20mm\nmesh 10mm method=hex order=linear\nanalysis s = static\nfrictionless b.x-\nfrictionless b.y-\nfrictionless b.z-\ngravity +x', 'max(deformation.x) * 1e6');
    await go('shell and beam sections', 'part b = beam [0, 0, 0] [500mm, 0, 0] sec=I dims=[40mm, 60mm, 3mm, 4mm]\nmesh 50mm\nanalysis s = static\nfix b.start\nforce b.end 300N down', 'max(deformation)');
    await go('shell plate', 'part b = sheet 200mm 100mm thick=3mm\nmesh 20mm\nanalysis s = static\nfix b.x-\npressure b.face(0) 1kPa', 'max(deformation)');
    await go('heat', 'part b = block 80mm 20mm 20mm\nmesh 10mm\nanalysis s = thermal\ntemperature b.x- 90degC\nconvection b.x+ 300W/m^2/K 20degC', 'min(temperature)');
    await go('buckling', 'part b = beam [0, 0, 0] [0, 0, 600mm] sec=rect dims=[20mm, 8mm] up=+y\nmesh 30mm\nanalysis s = static\nfix b.start\nforce b.end 100N down\nsolve\nanalysis g = buckling from s', 'multiplier(1)');
  },
  /* what can't be used is listed, never dropped */
  /* ---------- models exported with their mesh ---------- */
  /* the same model built directly in Cribwork gave decks/answers.json; the deck has to give the same */
  async exported() {
    const M = require('./decks/make'), fs = require('fs'), path = require('path'), want = JSON.parse(fs.readFileSync(path.join(__dirname, 'decks', 'answers.json')));
    const has = { bracket: [1, 0, 0, 1, 3], bonded: [2, 1, 0, 1, 2], bolted: [3, 3, 1, 1, 1], frame: [2, 0, 0, 2, 3], modal: [1, 0, 0, 1, 1], heat: [1, 0, 0, 0, 3], warp: [1, 0, 0, 1, 1] };
    for (const k in has) {
      const r = TR.deckApdl.read(new Uint8Array(fs.readFileSync(path.join(__dirname, 'decks', k + '.dat'))), { name: k + '.dat' }), h = TR.script.host({ doc: r.doc, assets: r.assets }), g = TR.geom.build(r.doc, r.assets), m = await h.mesh(), s = r.summary, got = [s.parts, s.contacts, s.bolts, s.supports, s.loads];
      ok(k + ': bodies, contacts, bolts, supports, loads', got.join() === has[k].join() && !s.skipped, r.warnings[0]);
      for (const a of r.doc.analyses) {
        const x = M.answer(r.doc, g, m, a, await h.solve(a.id)), w = want[k].find((q) => q.type === a.type), tol = k === 'warp' ? 2e-3 : 1e-7; let worst = 0, what = '';
        for (const q in x) { if (q === 'type' || (k === 'warp' && q === 'F')) continue; const p = [x[q]].flat(2), y = [w[q]].flat(2), size = Math.max(...y.map(Math.abs)); p.forEach((v, i) => { const e = Math.abs(v - y[i]) / size; if (!(e <= worst)) { worst = e; what = q; } }); }
        ok(k + ': ' + a.type + ' like the direct model', worst <= tol, 'largest difference ' + (100 * worst).toExponential(1) + ' %' + (what ? ' in ' + what : ''));
      }
    }
  },
  async pieces() {
    const Q = require('./decks/small'), open = (k) => { const r = TR.deckApdl.read(Q[k](), { name: k }); r.all = r.doc.analyses.flatMap((a) => a.loads); r.kind = (n) => r.all.filter((l) => l.kind === n); return r; }, near = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)), run = async (r, i) => { const x = await TR.script.host({ doc: r.doc, assets: r.assets }).solve(r.doc.analyses[i || 0].id); return x.sets[x.sets.length - 1]; };
    let r = open('cyl'); ok('turned axes: cylindrical, frictionless and moving supports', r.kind('cylSup').length === 1 && r.kind('frictionless').length === 1 && r.kind('disp').length === 1 && near(r.kind('disp')[0].uz.tab[2][1], 5e-5)); ok('steps: two, with the second spin only in the second', r.doc.analyses[0].set.steps === 2 && r.kind('rotvel').length === 2 && JSON.stringify(r.kind('rotvel')[1].w.tab) === '[[0,0],[1,0],[2,100]]');
    r = open('joints'); { const c = (k) => r.doc.connections.filter((x) => x.kind === k), s = c('spring'); ok('joint: revolute about the turned Z', c('joint').length === 1 && c('joint')[0].type === 'revolute' && Math.abs(c('joint')[0].axis[1]) > 0.999); ok('springs: stiffness, preload, tension only', near(s[0].k, 1e6) && near(s[0].preload, 250) && s[0].ground && near(s[1].k, 5e5) && s[1].works === 'tension'); ok('point mass on its remote point', near(c('pointMass')[0].m, 3) && near(c('pointMass')[0].Iz, 3e-3) && near(c('pointMass')[0].at[2], 0.03)); ok('rigid spider carries force and moment', r.kind('remoteForce')[0].behave === 'rigid' && near(r.kind('moment')[0].z, 2)); }
    r = open('surf'); { const s = await run(r), up = r.kind('pressure').find((l) => l.p.fn && /x/.test(l.p.fn)), F = Object.entries(s.react).filter(([i]) => (r.all.find((l) => l.id === i) || {}).kind === 'disp').map(([, v]) => v.F); ok('surface loads: taper, water, slanted force, vector pressure, bed', near(r.kind('elasticSup')[0].k / 1e10, 1.25) && near(TR.val(up.p, 0, 0.03, 0, 0), 4e6) && near(r.kind('force')[0].x, 800) && r.kind('pressure').some((l) => l.dirBy === 'vector' && l.p === 3e6)); void F; ok('surface loads: solves with large deflection', r.doc.analyses[0].set.large && s.label.startsWith('1')); }
    r = open('comp'); ok('compression only support from a fixed rigid target; unknown lines listed first', r.kind('compOnly').length === 1 && r.kind('gravity').length === 1 && r.issues.filter((i) => i.level === 'skipped').length === 3 && r.issues[0].rank >= r.issues[1].rank, r.warnings[0]);
    r = open('mat'); { const m = r.doc.materials; ok('materials: bilinear, multilinear, four rubbers, tables, orthotropic, damping', m[0].Et === 1.45e9 && m[1].curve.length === 3 && m[2].hyper === 'neo' && near(m[2].E, 4.5e6) && m[3].hyper === 'mr2' && m[4].hyper === 'yeoh' && m[4].hc[2][0] === 2000 && m[5].hyper === 'ogden1' && m[6].E.tab.length === 3 && m[6].zetaM === 0.02 && m[7].ortho[0][6] === 2e9); ok('materials: creep is reported with its line', r.issues.some((i) => i.level === 'skipped' && /CREE/.test(i.why) && i.line > 0)); }
    r = open('cdb'); { const s = await run(r); ok('archive: names, layers, values on a second line', r.doc.parts[0].name === 'HOUSING' && near(r.doc.parts[1].thick, 0.002) && r.doc.named.length >= 2 && near(r.kind('pressure')[0].p, 1e5) && near(r.doc.materials[0].E, 7e10)); const F = s.react[r.kind('fixed')[0].id].F; ok('archive: reactions balance', Math.abs(F[0] + 150) < 1e-5 && Math.abs(F[2] - 20) < 1e-5, F.map((v) => v.toFixed(3)).join()); }
    r = open('heat'); ok('heat: time table, radiation with room node, heat source', r.doc.analyses[0].type === 'thermalT' && r.kind('radiation')[0].eps === 0.7 && near(r.kind('radiation')[0].T, 298.15) && near(r.kind('convection')[0].h.tab[2][1], 300) && near(r.kind('heatGen')[0].g, 2000));
    r = open('dyn'); { const a = r.doc.analyses; ok('sequence: static, buckling, modal, harmonic, transient', a.map((x) => x.type).join() === 'static,buckling,modal,harmonic,transient' && a[1].from === a[0].id); const f = a[3].loads.find((l) => l.kind === 'force'); ok('harmonic: size and phase from two parts', Math.abs(f.z - 20) < 1e-3 && Math.abs(f.phase - Math.PI / 3) < 1e-4 && a[3].set.zeta === 0.03 && a[3].set.f1 === 500); }
    r = open('flat'); { const c = r.doc.connections[0]; ok('plane parts: thickness, frictional contact on edges, offset', r.doc.parts.every((p) => p.flat === 'pstress' && near(p.thick, 0.002)) && c.type === 'frictional' && c.mu === 0.25 && c.a.kind === 'edge' && near(c.offBy, 5e-5)); }
    r = open('shell'); { const s = await run(r), F = s.react[r.kind('fixed')[0].id].F; ok('shell: pressure from the far side, edge load, edge weld, remote force', Math.abs(F[1] + 240) < 1e-6 && Math.abs(F[2] + 12) < 1e-6 && r.doc.connections[0].type === 'bonded', F.map((v) => v.toFixed(3)).join()); }
    r = open('ps'); { const s = await run(r); ok('pretension commands: 5 kN on the shank', near(r.kind('bolt')[0].F, 5000) && s.bolts != null && Math.abs(Math.abs(s.react[r.kind('bolt')[0].id].F[2]) - 5000) < 1e-3); }
    r = open('rig'); { const s = await run(r); ok('rigid region and load spreader; equations between nodes are reported', Math.abs(s.react[r.kind('remoteDisp')[0].id].F[1] + 50) < 1e-6 && r.issues.some((i) => /equations/.test(i.why) && i.count === 2)); }
    r = open('cp'); { const s = await run(r); ok('coupled pairs at one place carry the pull through', Math.abs(s.react[r.kind('fixed')[0].id].F[0] + 1000) < 1e-6); }
    r = open('pair'); { const h = TR.script.host({ doc: r.doc, assets: r.assets }); await h.solve(r.doc.analyses[0].id); const s = (await h.solve(r.doc.analyses[1].id)).sets[0]; ok('heat, then stress from it in one file', r.doc.analyses[1].from === r.doc.analyses[0].id && Math.abs(Math.max(...s.T) - 393.15) < 1e-6); }
    let e = null; try { TR.deckApdl.read('/solu\nantype,,restart,,,perturb\nperturb,modal\nsolve,elform\nmodopt,lanb,6\nsolve\nnblock,3', {}); } catch (x) { e = x; } ok('a file that only carries on says so', e && e.plain && /carries on/.test(e.message));
  },
  async size() { const u = require('./decks/big')(12), t = Date.now(), r = await TR.io.readers.apdl('big.dat', u, {}), s = (Date.now() - t) / 1000; ok('size: ' + (u.length / 1e6).toFixed(1) + ' MB opens quickly', s < 8 && r.summary.contacts === 1 && r.summary.nodes === u.nodes, s.toFixed(2) + ' s'); },
  async issues() {
    const r = TR.deckApdl.read(`/PREP7\nET,1,185\nET,2,117\nMP,EX,1,2E11\nMP,MURX,1,1\nTB,CREEP,1\nBLOCK,0,1,0,1,0,1\nVMESH,ALL\nCP,1,UX,ALL\nFOOBAR,1,2\nN,1,1/0*,0\n*IF,UNKNOWN,EQ,1,THEN\nK,99\n*ENDIF\n/VIEW,1,1,1,1\nEPLOT\n/SOLU\nNSEL,S,LOC,X,0\nD,ALL,ALL\nSOLVE\n`, {});
    const lines = r.issues.filter((i) => i.level === 'skipped').map((i) => i.line); ok('issues: lines 3 5 6 9 10 11 listed with reasons', [3, 5, 6, 9, 10, 11].every((l) => lines.includes(l)) && r.issues.every((i) => i.why.length > 8), 'listed ' + lines.join(' '));
    ok('issues: pictures are not reported', !r.issues.some((i) => /EPLOT|VIEW/.test(i.text)));
    ok('sniff: deck yes, Abaqus no', TR.deckApdl.sniff('/PREP7\nET,1,185\nN,1,0,0\n') && !TR.deckApdl.sniff('*HEADING\n*NODE\n1, 0, 0\n'));
    const s = TR.deckApdl.session(); s.line('/PREP7'); const a = s.line('*DO,I,1,3'), b = s.line('N,I,I'), c = s.line('*ENDDO'); ok('session: a loop waits for its end', a.more && b.more && c.out.join() === '3 nodes', c.out.join());
  }
};
(async () => { for (const k in T) { if (only && k !== only) continue; const t = Date.now(); try { await T[k](); } catch (e) { bad++; console.log('FAIL ' + k + ': ' + e.message + ' ' + (e.hint || '') + (e.plain ? '' : '\n' + (e.stack || ''))); } console.log('     ' + k + ' ' + (Date.now() - t) + ' ms'); } console.log(bad ? bad + ' failed' : 'all ok'); process.exit(bad ? 1 : 0); })();
