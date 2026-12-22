/* files: every reader on small hand-made files, and round trips */
require('./load');
const { ok, rel, soup, kinds, part, TR, fs, path } = require('./geom.test.js'), M = require('./samples');
const G = TR.geom, S = TR.schema, IO = TR.io, PI = Math.PI, enc = (s) => new TextEncoder().encode(s);
const mk = (shape, p) => ({ doc: Object.assign(S.newDoc('t'), { parts: [S.newPart(S.shape[shape].kind, { type: 'shape', shape, p: p || {} }, { id: 'a', name: shape })] }) });
const BOSS = { vol: 4.447376621880037e-05, area: 0.01404634938006841 };
const throws = async (f) => { try { await f(); return null; } catch (e) { return e; } };
(async () => {
  /* ---- triangles ---- */
  const { doc } = mk('plateHole'), geom = G.build(doc, {}), g = geom.parts[0];
  for (const ascii of [false, true]) {
    const b = IO.writeSTL(doc, geom, null, null, null, { ascii }), u8 = typeof b === 'string' ? enc(b) : b;
    const r = await IO.read('plate.stl', u8), q = r.asset.bodies[0].geom;
    ok(IO.sniff('x.bin', u8) === 'stl' && r.parts.length === 1 && r.parts[0].kind === 'solid' && rel(q.vol, g.vol) < 1e-5 && kinds(q) === kinds(g), 'STL ' + (ascii ? 'text' : 'binary') + ' round trip', u8.length + ' bytes, ' + kinds(q) + ', vol err ' + rel(q.vol, g.vol).toExponential(1) + ' | ' + r.warnings.join(' '));
  }
  { const r = await IO.read('plate.stl', IO.stl(g.V, g.T, { unit: 'in' }), { unit: 'in' }); ok(rel(r.asset.bodies[0].geom.vol, g.vol) < 1e-5, 'STL in inches'); }
  { /* OBJ: quads, a pentagon prism, negative indices, comments, two objects */
    const obj = '# test\no Cube\nv 0 0 0\nv 10 0 0\nv 10 10 0\nv 0 10 0\nv 0 0 10\nv 10 0 10\nv 10 10 10\nv 0 10 10\nf 4 3 2 1\nf 5//1 6//1 7//1 8//1\nf 1/1 2/2 6/3 5/4\nf 2 3 7 6\nf 3 4 8 7\nf 4 1 5 8\no Tet\nv 20 0 0\nv 30 0 0\nv 20 10 0\nv 20 0 10\nf -4 -2 -3\nf -4 -3 -1\nf -3 -2 -1\nf -2 -4 -1\n';
    const r = await IO.read('two.obj', enc(obj)), [a, b] = r.asset.bodies;
    ok(r.parts.length === 2 && r.parts[0].name === 'Cube' && r.parts[1].name === 'Tet' && rel(a.geom.vol, 1e-6) < 1e-9 && rel(b.geom.vol, 1e-6 / 6) < 1e-9 && a.geom.faces.length === 6, 'OBJ two objects', 'vols ' + a.geom.vol + ' ' + b.geom.vol); }
  { /* PLY, text and both binary orders */
    const V = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10], F = [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
    const head = (f) => 'ply\nformat ' + f + ' 1.0\ncomment x\nelement vertex 8\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nelement face 6\nproperty list uchar int vertex_indices\nend_header\n';
    let txt = head('ascii'); for (let i = 0; i < 8; i++) txt += V.slice(3 * i, 3 * i + 3).join(' ') + ' 255\n'; for (const f of F) txt += '4 ' + f.join(' ') + '\n';
    const files = [enc(txt)];
    for (const le of [true, false]) { const h = enc(head(le ? 'binary_little_endian' : 'binary_big_endian')), b = new Uint8Array(h.length + 8 * 13 + 6 * 17), dv = new DataView(b.buffer); b.set(h); let p = h.length; for (let i = 0; i < 8; i++) { for (let k = 0; k < 3; k++, p += 4) dv.setFloat32(p, V[3 * i + k], le); b[p++] = 1; } for (const f of F) { b[p++] = 4; for (const v of f) { dv.setInt32(p, v, le); p += 4; } } files.push(b); }
    for (const [i, f] of files.entries()) { const r = await IO.read('c.ply', f); ok(rel(r.asset.bodies[0].geom.vol, 1e-6) < 1e-9, 'PLY ' + ['text', 'little endian', 'big endian'][i]); } }
  { /* 3MF: unit, component with a transform, colour, deflated entry */
    const cube = '<vertices>' + [0, 1, 2, 3, 4, 5, 6, 7].map((i) => '<vertex x="' + ((i >> 0) & 1) + '" y="' + ((i >> 1) & 1) + '" z="' + ((i >> 2) & 1) + '"/>').join('') + '</vertices><triangles>' + [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]].map((t) => '<triangle v1="' + t[0] + '" v2="' + t[1] + '" v3="' + t[2] + '"/>').join('') + '</triangles>';
    const xml = '<?xml version="1.0"?><model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><basematerials id="5"><base name="r" displaycolor="#FF8000FF"/></basematerials><object id="1" name="Block &amp; co" type="model" pid="5" pindex="0"><mesh>' + cube + '</mesh></object><object id="2" type="model"><components><component objectid="1" transform="2 0 0 0 1 0 0 0 1 5 0 0"/></components></object></resources><build><item objectid="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 3"/></build></model>';
    const zip = await makeZip([['3D/3dmodel.model', enc(xml)], ['[Content_Types].xml', enc('<Types/>')]]), r = await IO.read('x.3mf', zip), v = r.asset.bodies.map((b) => b.geom.vol / 0.0254 ** 3), bb = r.asset.bodies[1].geom.bbox.map((x) => +(x / 0.0254).toFixed(6));
    ok(IO.sniff('a.zip', zip) === '3mf' && v.length === 2 && rel(v[0], 1) < 1e-9 && rel(v[1], 2) < 1e-9 && r.asset.bodies[0].color === '#ff8000' && String(bb) === '5,0,3,7,1,4' && /Block & co/.test(r.parts[0].name), '3MF parts, unit, transform, colour', 'vols ' + v + ' box ' + bb); }

  /* ---- projects ---- */
  { const stl = await IO.read('plate.stl', IO.writeSTL(doc, geom)), d2 = S.newDoc('saved'), a = { k1: stl.asset, unused: { big: new Float64Array(10) } }; d2.parts.push(S.newPart('solid', { type: 'file', asset: 'k1', body: 0 }, { id: 'q' })); d2.analyses.push(S.newAnalysis('static', { loads: [S.newLoad('fixed')] }));
    const text = IO.saveProject(d2, a), back = IO.loadProject(text), g1 = G.build(d2, a).parts[0], g2 = G.build(back.doc, back.assets).parts[0], r = await IO.read('p.trestle', enc(text));
    ok(JSON.stringify(back.doc) === JSON.stringify(d2) && !back.assets.unused && Buffer.compare(Buffer.from(g1.V.buffer), Buffer.from(g2.V.buffer)) === 0 && g2.T instanceof Uint32Array && g2.faces.length === 7 && r.doc.parts.length === 1, 'project save and load', text.length + ' characters');
    const e = await throws(() => IO.loadProject('{"trestle":9,"doc":{}}')), e2 = await throws(() => IO.read('x.trestle', enc('{"trestle":1,"doc":{"app":"trestle","name":"old","parts":[{"kind":"solid","name":"b","src":{"type":"shape","shape":"box","p":{}}}],"analyses":[{"id":"a","type":"static"}]}}')).then((q) => { if (q.doc.analyses[0].set.tolF !== 0.005 || !q.doc.parts[0].id || q.doc.mesh.order !== 'quadratic') throw Error('not filled'); }));
    ok(e && e.plain && /newer/.test(e.message) && !e2, 'project from a newer version is refused, gaps in an old one are filled', e2 ? e2.message : ''); }

  { const b = IO.write3MF(doc, geom), r = await IO.read('p.3mf', b), q = r.asset.bodies[0]; ok(rel(q.geom.vol, g.vol) < 1e-5 && kinds(q.geom) === kinds(g) && q.name === 'plateHole' && r.warnings.length === 0, '3MF round trip', b.length + ' bytes, vol err ' + rel(q.geom.vol, g.vol).toExponential(1)); fs.mkdirSync('/tmp/geometry', { recursive: true }); fs.writeFileSync('/tmp/geometry/out.3mf', b); }

  /* ---- STEP, end to end, with the real reader ---- */
  { const vend = path.join(__dirname, '..', 'vendor'), smp = path.join(__dirname, '..', 'samples'), factory = require(path.join(vend, 'occt-import-js.js'));
    const wasm = fs.readFileSync(path.join(vend, 'occt-import-js.wasm')), text = path.join(vend, 'occt-import-js.wasm.js'), js = fs.existsSync(text) ? fs.readFileSync(text) : Buffer.from('x = "' + wasm.toString('base64') + '"'), t0 = performance.now();
    const u = await TR.step.unpack(js), u2 = await TR.step.unpack(JSON.stringify({ data: Buffer.from(wasm).toString('base64') }));
    ok(Buffer.compare(Buffer.from(u), wasm) === 0 && Buffer.compare(Buffer.from(u2), wasm) === 0, 'CAD reader bytes from the .js copy and from JSON equal the .wasm', js.length + ' instead of ' + wasm.length + ' bytes, ' + (performance.now() - t0).toFixed(0) + ' ms');
    await TR.step.load(async () => js, { factory });
    /* volumes and areas from the CAD kernel that made the files: the plate has holes, counterbores, a ring fillet, chamfers and rounded corners */
    const t1 = performance.now(), r = await IO.read('boss-plate.step', fs.readFileSync(path.join(smp, 'boss-plate.step'))), q = r.asset.bodies[0].geom, k = G.check(q), ms = performance.now() - t1;
    const radii = [...new Set(q.faces.filter((f) => f.type === 'cylinder').map((f) => (f.r * 1000).toFixed(3) * f.sense))].sort((a, b) => a - b).join(' '), tor = q.faces.find((f) => f.type === 'torus');
    ok(k.watertight && k.euler === -8 && kinds(q) === 'cone 2, cylinder 14, plane 11, torus 1' && radii === '-8 -5.5 -3.3 8 14' && rel(tor.r, 0.018) < 1e-6 && rel(tor.r2, 0.004) < 1e-6 && rel(q.vol, BOSS.vol) < 1e-4 && rel(q.area, BOSS.area) < 1e-4, 'STEP plate with holes and fillets', kinds(q) + ' | radii mm ' + radii + ' fillet ' + (tor.r2 * 1e3).toFixed(4) + ' | vol err ' + rel(q.vol, BOSS.vol).toExponential(1) + ' area err ' + rel(q.area, BOSS.area).toExponential(1) + ' euler ' + k.euler + ' ' + q.TF.length + ' tris ' + ms.toFixed(0) + ' ms');
    const a = await IO.read('lug-pin.stp', fs.readFileSync(path.join(smp, 'lug-pin.step'))), [lug, pin] = a.asset.bodies;
    ok(a.parts.map((p) => p.name).join() === 'Lug,Pin' && lug.color === '#3366cc' && pin.color === '#cc4c19' && rel(pin.geom.vol, PI * 0.01 ** 2 * 0.024) < 1e-9 && rel(lug.geom.vol, 1.5769911184307755e-5) < 1e-9, 'STEP assembly names, colours, volumes', a.parts.map((p) => p.name).join() + ' ' + lug.color + ' ' + pin.color);
    const e = await throws(() => IO.read('bad.step', enc('ISO-10303-21;\nHEADER;\nnonsense'))); ok(e && e.plain, 'damaged STEP gives a plain message', e && e.message); }

  /* ---- decks and meshes ---- */
  const sum = (d, a) => d.parts.map((p) => a[p.src.asset].bodies[p.src.body]).reduce((s, b) => s + b.vol, 0), named = (d, n) => d.named.find((q) => q.name.toLowerCase() === n.toLowerCase());
  const loadsOf = (d, i) => d.analyses[i || 0].loads.map((l) => l.kind).join();
  { const inp = `*Heading
** made by hand
*Part, name=Block
*Node
1, 0., 0., 0.
2, 10., 0., 0.
3, 10., 10., 0.
4, 0., 10., 0.
5, 0., 0., 10.
6, 10., 0., 10.
7, 10., 10., 10.
8, 0., 10., 10.
*Element, type=C3D8R, elset=all
1, 1, 2, 3, 4, 5, 6,
7, 8
*Nset, nset=low, generate
1, 4, 1
*Elset, elset=_top_S2, internal
1
*Surface, type=ELEMENT, name=top
_top_S2, S2
*Solid Section, elset=all, material=Steel
,
*End Part
*Assembly, name=A
*Instance, name=B-1, part=Block
*End Instance
*Instance, name=B-2, part=Block
0., 0., 10.
0., 0., 10., 0., 0., 11., 90.
*End Instance
*Nset, nset=grip, instance=B-1
1, 2, 3, 4
*Surface, type=ELEMENT, name=under
B-2.all, S1
*Tie, name=glue
under, B-1.top
*End Assembly
*Material, name=Steel
*Density
7.85e-9,
*Elastic
210000., 0.3
*Expansion
1.2e-5,
*Plastic
250., 0.
300., 0.05
400., 0.2
*Boundary
grip, ENCASTRE
*Step, name=Press, nlgeom=YES
*Static
0.1, 1.
*Cload
B-2.low, 1, 2.5
*Dsload
B-2.top, P, 3.
*Dload
, GRAV, 9810., 0., 0., -1.
*Output, field, variable=PRESELECT
*End Step
*Step, name=Modes
*Frequency
8, ,
*End Step
`; const r = await IO.read('two-blocks.inp', enc(inp)), d = r.doc, m = d.materials[0], bb = r.assets[d.parts[1].src.asset].bodies[1].bbox.map((x) => +(x * 1000).toFixed(6)), L = d.analyses[0].loads, f = L.find((l) => l.kind === 'force'), p = L.find((l) => l.kind === 'pressure');
    ok(r.format === 'abaqus' && d.parts.length === 2 && rel(sum(d, r.assets), 2e-6) < 1e-9 && String(bb) === '-10,0,10,0,10,20', 'Abaqus parts, instances, moves', 'second block at ' + bb + ' mm');
    ok(m.E === 210000e6 && rel(m.rho, 7850) < 1e-9 && m.plastic === 'multi' && m.Sy === 250e6 && m.curve[2][0] === 0.2 && m.curve[2][1] === 400e6, 'Abaqus material in SI', 'E ' + m.E + ' rho ' + m.rho);
    ok(d.analyses.length === 2 && d.analyses[0].set.large && loadsOf(d) === 'fixed,force,pressure,gravity' && f.x === 10 && p.p === 3e6 && p.scope.kind === 'face' && f.scope.kind === 'face' && d.analyses[1].type === 'modal' && d.analyses[1].set.nModes === 8 && loadsOf(d, 1) === 'fixed', 'Abaqus steps, supports and loads', loadsOf(d) + ' | ' + loadsOf(d, 1) + ' | force ' + f.x + ' N, pressure ' + p.p + ' Pa');
    ok(named(d, 'grip') && named(d, 'B-1 top') && d.connections.length === 1 && d.connections[0].type === 'bonded' && d.connections[0].a.items[0][0] === d.parts[0].id, 'Abaqus sets and tie', d.named.map((n) => n.name + ':' + n.scope.kind).join(', ') + ' | ' + r.warnings.join(' ')); }
  { const pad16 = (x) => String(x).padStart(16), card = (c) => { let t = String(c[0]).padEnd(8); c.slice(1).forEach((x, i) => { if (i && i % 8 === 0) t += '+\n+       '; t += String(x).padStart(8); }); return t + '\n'; };
    const bdf = `SOL 101
CEND
SUBCASE 1
  LABEL = Push
  SPC = 1
  LOAD = 9
SUBCASE 2
  LABEL = Weight
  SPC = 1
  LOAD = 5
BEGIN BULK
$HMNAME PROP       1"Lower"  4
${[['GRID', 1, '', '0.', '0.', '0.']].map(card).join('')}GRID,2,,1.+1,0.,0.
GRID*   ${pad16(3)}${pad16('')}${pad16('10.0')}${pad16('1.0+1')}
*       ${pad16('0.')}
GRID,4,,0.,10.,0.
${[['GRID', 5, '', '0.', '0.', '10.'], ['GRID', 6, '', '10.', '0.', '10.'], ['GRID', 7, '', '10.', '10.', '10.'], ['GRID', 8, '', '0.', '10.', '10.'], ['GRID', 9, '', '20.', '0.', '0.'], ['GRID', 10, '', '20.', '10.', '0.'],
  ['CHEXA', 1, 1, 1, 2, 3, 4, 5, 6, 7, 8], ['CQUAD4', 2, 2, 2, 9, 10, 3], ['CBAR', 3, 3, 9, 10, '0.', '0.', '1.'], ['PSOLID', 1, 1], ['PSHELL', 2, 1, '2.', 1, '', 1], ['PBARL', 3, 1, '', 'BAR', '', '', '', '', '4.', '6.'], ['MAT1', 1, '2.05+5', '', '.29', '7.8-9', '1.2-5'],
  ['SPC1', 1, 123456, 1, 'THRU', 4], ['FORCE', 2, 5, '', '2.', '1.', '0.', '0.'], ['FORCE', 2, 6, '', '2.', '1.', '0.', '0.']].map(card).join('')}FORCE,2,7,0,1.,2.,0.,0.
FORCE,2,8,0,2.,1.,0.,0.
${[['PLOAD4', 3, 1, '5.', '', '', '', 5, 7], ['PLOAD4', 3, 2, '1.'], ['LOAD', 9, '2.', '1.', 2, '1.', 3], ['GRAV', 5, '', 9806.65, '0.', '0.', '-1.']].map(card).join('')}ENDDATA
`; const r = await IO.read('hand.bdf', enc(bdf)), d = r.doc, L = d.analyses[0].loads, f = L.find((l) => l.kind === 'force'), ps = L.filter((l) => l.kind === 'pressure'), by = (k) => d.parts.find((p) => p.kind === k);
    ok(r.format === 'nastran' && d.parts.length === 3 && by('solid').name === 'Lower' && rel(sum(d, r.assets), 1e-6) < 1e-9 && rel(by('surface').thick, 0.002) < 1e-12 && by('line').sec === 'rect' && rel(by('line').dims[1][0], 0.006) < 1e-12 && d.materials[0].E === 2.05e11 && rel(d.materials[0].rho, 7800) < 1e-9, 'Nastran small, large and free fields', d.parts.map((p) => p.name + ' ' + p.kind).join(', '));
    const top = ps.find((l) => l.p > 0), g1 = r.assets[d.parts[0].src.asset].bodies[by('solid').src.body], n = top && g1.faces[top.scope.items[0][1]].n;
    ok(d.analyses.map((a) => a.name).join() === 'Push,Weight' && rel(f.x, 16) < 1e-9 && f.scope.kind === 'face' && top.p === 10e6 && n[2] === 1 && ps.find((l) => l.p < 0).p === -2e6 && loadsOf(d, 1).endsWith('gravity'), 'Nastran cases, combined loads, pressure side', loadsOf(d) + ' | ' + loadsOf(d, 1) + ' | force ' + f.x + ' top normal ' + n + ' | ' + r.warnings.join(' ')); }
  { const msh22 = '$MeshFormat\n2.2 0 8\n$EndMeshFormat\n$PhysicalNames\n2\n2 7 "wall"\n3 1 "body"\n$EndPhysicalNames\n$Nodes\n4\n1 0 0 0\n2 1 0 0\n3 0 1 0\n4 0 0 1\n$EndNodes\n$Elements\n3\n1 15 2 9 1 1\n2 2 2 7 1 1 3 2\n3 4 2 1 1 1 2 3 4\n$EndElements\n';
    const msh41 = '$MeshFormat\n4.1 0 8\n$EndMeshFormat\n$PhysicalNames\n2\n2 7 "wall"\n3 1 "body"\n$EndPhysicalNames\n$Entities\n0 0 1 1\n5 0 0 0 1 1 0 1 7 0\n1 0 0 0 1 1 1 1 1 1 5\n$EndEntities\n$Nodes\n2 4 1 4\n2 5 0 3\n1\n2\n3\n0 0 0\n1 0 0\n0 1 0\n3 1 0 1\n4\n0 0 1\n$EndNodes\n$Elements\n2 2 1 2\n2 5 2 1\n1 1 3 2\n3 1 4 1\n2 1 2 3 4\n$EndElements\n';
    for (const [v, t] of [['2.2', msh22], ['4.1', msh41]]) { const r = await IO.read('t.msh', enc(t)), q = named(r.doc, 'wall'), b = r.assets[r.doc.parts[0].src.asset].bodies[0]; ok(r.format === 'gmsh' && r.doc.parts[0].name === 'body' && rel(b.vol, 1 / 6) < 1e-9 && q.scope.kind === 'face' && b.faces[q.scope.items[0][1]].n[2] === -1, 'Gmsh ' + v + ' with named groups', 'vol ' + b.vol + ', ' + r.warnings.join(' ')); } }
  { const v = '# vtk DataFile Version 3.0\nt\nASCII\nDATASET UNSTRUCTURED_GRID\nPOINTS 8 float\n0 0 0 1 0 0 1 1 0 0 1 0\n0 0 1 1 0 1 1 1 1 0 1 1\nCELLS 1 9\n8 0 1 2 3 4 5 6 7\nCELL_TYPES 1\n12\n', r = await IO.read('c.vtk', enc(v)); ok(r.format === 'vtk' && r.parts.length === 1 && r.parts[0].type === 'mesh', 'VTK opens as a part', r.parts[0].kind + ' vol ' + r.asset.bodies[0].vol); ok(rel(r.asset.bodies[0].vol, 1) < 1e-9 && r.asset.bodies[0].fem.blocks[0].type === 'hex8', 'VTK hexahedron kept as an element'); }

  /* write, read back, compare. A cantilever of every solid kind with a force, a pressure and gravity */
  for (const type of ['hex8', 'hex20', 'tet4', 'tet10', 'wedge6', 'wedge15']) {
    const mesh = M.box('b', type, [4, 2, 2], [0.1, 0.02, 0.01]), d = M.doc(['b']), sc = (i) => ({ kind: 'face', items: [['b', i]] }); d.parts[0].name = 'Bar'; d.named.push({ id: 'n1', name: 'tip', scope: sc(1) }); d.parts.forEach((p) => (p.kind = 'solid'));
    d.analyses.push(S.newAnalysis('static', { name: 'Bend', loads: [S.newLoad('fixed', { scope: sc(0) }), S.newLoad('force', { scope: sc(1), by: 'comp', x: 0, y: 30, z: -100 }), S.newLoad('pressure', { scope: sc(5), p: 2e5 }), S.newLoad('gravity')] }));
    const gm = { parts: [Object.assign(part('box', { x: 0.1, y: 0.02, z: 0.01 }), { id: 'b' })] }, got = [];
    for (const [ext, fn] of [['inp', IO.writeInp], ['bdf', IO.writeBdf]]) {
      const text = fn(d, gm, mesh, null, null, {}), r = await IO.read('x.' + ext, enc(text)), b = r.assets[r.doc.parts[0].src.asset].bodies[0], L = r.doc.analyses[0].loads, F = L.filter((l) => l.kind === 'force'), P = L.find((l) => l.kind === 'pressure'), fx = F.reduce((s, l) => [s[0] + l.x, s[1] + l.y, s[2] + l.z], [0, 0, 0]);
      const good = rel(b.vol, 2e-5) < 1e-5 && b.fem.nn === mesh.nn && b.fem.blocks[0].type === type && b.fem.blocks[0].ne === mesh.blocks[0].ne && b.faces.length === 6 && Math.abs(fx[1] - 30) < 1e-3 && Math.abs(fx[2] + 100) < 1e-3 && L.some((l) => l.kind === 'fixed' && l.scope.kind === 'face' && l.scope.items.length === 1) && rel(P.p, 2e5) < 1e-6 && b.faces[P.scope.items[0][1]].n[2] === 1 && L.some((l) => l.kind === 'gravity') && rel(r.doc.materials[0].E, 2e11) < 1e-6 && rel(r.doc.materials[0].rho, 7850) < 1e-5;
      got.push(good); if (!good) console.log('   ', ext, type, 'vol', b.vol, 'nn', b.fem.nn, mesh.nn, b.fem.blocks.map((q) => q.type + q.ne), 'faces', b.faces.length, 'F', fx, 'P', P && P.p, L.map((l) => l.kind + ':' + (l.scope ? l.scope.kind + l.scope.items.length : '')).join(), r.doc.materials[0].E, r.doc.materials[0].rho, r.warnings.join(' '));
    }
    ok(got.every(Boolean), 'write and read back .inp and .bdf, ' + type, mesh.nn + ' nodes');
  }
  { const e = await throws(() => IO.read('photo.jpg', new Uint8Array([255, 216, 255, 224, 1, 2]))); ok(e && e.plain, 'unknown file gives a plain message', e && e.message); }
  console.log(process.exitCode ? 'some checks failed' : 'all good');
})().catch((e) => { console.log('FAIL ' + (e.stack || e)); process.exitCode = 1; });

async function makeZip(files) {
  const zlib = require('zlib'), out = [], dir = []; let at = 0;
  for (const [n, d] of files) { const c = zlib.deflateRawSync(d), h = Buffer.alloc(30), nm = Buffer.from(n), crc = zlib.crc32 ? zlib.crc32(d) : 0; h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc, 14); h.writeUInt32LE(c.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(nm.length, 26); out.push(h, nm, c);
    const e = Buffer.alloc(46); e.writeUInt32LE(0x02014b50, 0); e.writeUInt16LE(20, 6); e.writeUInt16LE(8, 10); e.writeUInt32LE(crc, 16); e.writeUInt32LE(c.length, 20); e.writeUInt32LE(d.length, 24); e.writeUInt16LE(nm.length, 28); e.writeUInt32LE(at, 42); dir.push(e, nm); at += 30 + nm.length + c.length; }
  const cd = Buffer.concat(dir), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...out, cd, end]));
}
