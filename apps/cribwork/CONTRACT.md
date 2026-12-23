# Cribwork: shared contract

Cribwork is an original finite-element analysis app that runs in a browser tab. It serves people who know the leading commercial FEA package: same order of work, standard engineering terms, but **its own name, look, wording, icons and code**. Never copy another product's layout, icons, artwork, wording, documentation text or source. Don't name other products in the interface except as file formats a person can open ("Abaqus .inp") and as hidden search words.

Read `js/base.js` and `js/schema.js` first. They are the source of truth for element tables, units, load values, every object's fields, defaults, material library. Do not edit them without need; if you must, make the smallest additive change and say so in your final report.

## Ground rules
- Plain classic scripts, no build step, no bundler, no modules. Every file is an IIFE that adds to `globalThis.TR`. Same file runs in the page, in a Web Worker (`importScripts`) and in Node (`tests/load.js`). No DOM use outside the interface files.
- Readable code, sensible formatting, short comments on the why. Typed arrays in hot paths. No external libraries except what is in `vendor/`. Do not port or paste code from GPL/AGPL projects (TetGen, Gmsh, CalculiX...). Write your own from the published methods.
- SI inside. Angles in radians. Temperatures in kelvin.
- Error text a person sees is plain and says what to do: use `TR.fail(text, hint)`.
- Only write files you own. Scratch files go in `/tmp/<your-name>/`. Tests go in `tests/<yourmodule>.test.js` (plain Node, `require('./load')`, print `ok`/`FAIL` lines with numbers, exit code 1 on failure).
- The machine has 2 cores and 7 GB of RAM shared by about nine agents. Keep test runs short (<60 s each), never leave a process running, no watch modes, max one heavy process at a time.
- Commit nothing; the lead does git.
- Finish with a SHORT report (under 250 words): what works with measured numbers, what doesn't, any contract deviations. Do not paste code.

## Load order
base, schema, la-wasm, la, pace, gpu, elements, materials, fe, statics, contact, dynamics, thermal, topo, explicit-wasm, explicit, post, fatigue, geom, step, fem-asset, io, deck-k, deck-apdl, mesh-surf, mesh-tet, mesh-map, mesh, quick-wasm, quick, (worker.js loads all of those, each in a try so a missing file is only a warning) ; page: base, schema, pace, view, app files, then script, impact-ui, quick-ui, script-ui.
`tests/load.js` loads whichever of these exist, so partial states work.

## Files and owners
| owner | files |
|---|---|
| la | `src/la.c`, `js/la-wasm.js` (generated), `js/la.js` |
| elements | `js/elements.js`, `js/materials.js` |
| statics | `js/fe.js`, `js/statics.js`, `js/contact.js` |
| dynamics | `js/dynamics.js`, `js/thermal.js`, `js/topo.js` |
| post | `js/post.js`, `js/fatigue.js` |
| geometry | `js/geom.js`, `js/step.js`, `js/io.js`, `vendor/occt*` |
| mesher | `js/mesh-surf.js`, `js/mesh-tet.js`, `js/mesh-map.js`, `js/mesh.js` |
| viewer | `js/view.js` |
| interface | `index.html`, `css/app.css`, `js/worker.js`, `js/app-*.js` |
| impact | `src/explicit.c`, `js/explicit-wasm.js` (generated), `js/explicit.js`, `js/impact-ui.js`, `js/deck-k.js` |
| quick | `src/quick.c`, `js/quick-wasm.js` (generated), `js/quick.js`, `js/quick-ui.js`, `css/quick.css` |
| script | `js/script.js`, `js/script-ui.js`, `js/deck-apdl.js` |

## Data

**Doc** (JSON, what the person edits): see `S.newDoc`, `S.newPart`, `S.newAnalysis`, `S.newLoad`... `doc.parts[i].src` is `{type:'shape', shape, p:{...}}` or `{type:'file', asset, body}` (asset = key of an imported file's stored tessellation) or `{type:'mesh', asset, body}` (imported FE mesh). `place` = translation + XYZ Euler. `analysis.set` holds settings, `.loads` and `.results` arrays, `.from` the id of an earlier analysis. Objects with `off:true` are ignored. Parts with `suppressed` are left out. A `named` scope points at `doc.named[].id` whose own `scope` is a plain one.

**Geom** `TR.geom.build(doc, assets) -> { parts:[GPart] }`, placed in world metres:
```
GPart = { id, kind:'solid'|'surface'|'line',
  V:Float64Array(3nv), T:Uint32Array(3nt), TF:Int32Array(nt)     // render+mesh tessellation; TF = face id per triangle; outward, watertight and vertex-shared for solids
  faces:[{ id, type:'plane'|'cylinder'|'cone'|'sphere'|'torus'|'free', area, c:[3] centroid, n:[3]|null, axis:{o,d}|null, r:number|null, edges:[ids] }],
  edges:[{ id, type:'line'|'circle'|'free', P:Float64Array(3k) polyline (closed edges repeat the first point), closed, faces:[f0,f1], len, c:[3]|null, axis:[3]|null, r|null, vs:[v0,v1]|[] , vi:Uint32Array|null (indices into V of P when shared) }],
  verts:[{ id, p:[3] }],
  prim: {shape,p}|null, place,                                    // so the mesher can do mapped meshes of known shapes
  vol, area, c:[3], bbox:[6] }
```
Face/edge/vertex ids are small ints, stable for built-in shapes when sizes change. Exact curvature: `TR.geom.project(gpart, faceId, p) -> p'` snaps a point to the true surface (plane/cylinder/cone/sphere/torus analytic; free = closest tessellation point) and `TR.geom.projectEdge(gpart, edgeId, p)`.

**Mesh** `await TR.mesh.build(doc, geom, onProgress) -> Mesh`:
```
{ nn, X:Float64Array(3nn),
  blocks:[{ type (TR.ET key), part:partId, ne, conn:Int32Array(ne*npe), e0: first global element index, flat?:'pstress'|'pstrain'|'axi' }],
  facets: { 'partId:faceId': { type:'tri3'|'tri6'|'quad4'|'quad8'|'mixed', list:[{type, n, conn:Int32Array, elem:Int32Array(global element), side:Uint8Array}] } },   // boundary facets, nodes ordered outward; for surface parts, the elements themselves
  lines:  { 'partId:edgeId': { n, conn:Int32Array (npl nodes per segment, end end mid), npl:2|3 } },
  points: { 'partId:vertId': node },
  partNodes: { partId: Int32Array sorted },
  h: { partId: mean element size }, stats:{ nn, ne, qmin, qavg, badCount, time }, warnings:[text] }
```
Parts never share nodes; contact ties them (line parts that touch at frame points inside one part do share).

**Scopes to mesh** (in `mesh.js`): `TR.mesh.pick(doc, geom, mesh, scope) -> { nodes:Int32Array sorted unique, facets:[{type,n,conn,elem,side}], lines:[{npl,n,conn}], elems:Int32Array|null (body scopes), parts:[ids] }`. Every consumer uses this.

## Linear algebra `TR.la` (owner la)
```
await TR.la.ready()                        // compiles WASM (SIMD); falls back to JS on failure; TR.la.backend = 'wasm'|'js'
P = TR.la.pattern(n, elemEq:[{ne, m, eq:Int32Array(ne*m)}])   // eq<0 = eliminated. Lower triangle CSC/CSR incl. diagonal, sorted. P = {n, ptr:Int32Array(n+1), idx:Int32Array(nnz), slot(b): Int32Array scatter map}
A = TR.la.matrix(P)                        // {P, a:Float64Array(nnz)} ; A.zero(); A.addElem(b, e, Ke /*m*m row-major sym*/, scale=1); A.addDiag(i,v); A.add(i,j,v) (exists in pattern); A.clone(); A.axpy(s,B) same pattern
TR.la.mul(A, x, y)                         // y = A x (symmetric)
F = TR.la.factor(A, {order:'auto', onProgress})   // sparse LDL^T, fill-reducing ordering (own nested dissection / AMD), supernodal, handles indefinite with static pivoting; F.solve(b[, x]) ; F.neg = negative pivots ; F.tiny = near-zero pivots list (eq numbers) ; F.free(); F.refactor(A) reuses the symbolic part
TR.la.symbolic cached on P so repeated factors are cheap
x = TR.la.pcg(A, b, {tol:1e-8, maxIter, x0, precond:'ic'|'jacobi'|'amg', onIter}) -> {x, iters, res, ok}
TR.la.eigs({K, M, n, sigma:0, mode:'freq'|'buckle', tol, onIter}) -> {vals:Float64Array, vecs:[Float64Array], ok}   // smallest |lambda-sigma| of K x = lambda M x. freq: M SPD or semidefinite; buckle: M indefinite (geometric). Vectors M-normalised (freq) or max=1 (buckle). Rigid-body modes must come out clean as ~0.
FC = TR.la.factorC(Ar, Ai) -> { solve(br, bi) -> [xr, xi] }   // complex symmetric for full harmonic
TR.la.gmres(mulFn, b, {tol,maxIter,precond}) , TR.la.bicgstab(...)            // for unsymmetric tangents (friction)
TR.la.dense: {sym eig3, inverse, solve, jacobi eigen for small matrices}
```
Target: 100k equations of quadratic tets direct in well under 60 s in WASM; 300k by PCG. Memory cap about 2 GB; `TR.la.estimate(P)` gives factor size so callers can pick a method.

## Elements `TR.el` (owner elements)
Matrices are full row-major Float64Array. `xe` is Float64Array(3*npe). dofs per node nd: solids 3; 2D (`o.flat` set) 2 (ux,uy); shells/beams 6 (ux uy uz rx ry rz).  Stress/strain order xx yy zz xy yz xz, engineering shear.
```
TR.el.nd(type, o)
TR.el.K(type, xe, mat, o, Ke)      o = {T (mean temp), th, off, flat, sec:{A,Iy,Iz,J,ky,kz,cy,cz}, up:[3]}
TR.el.M(type, xe, mat, o, Me, lumped)
TR.el.body(type, xe, b /*3*npe nodal N/m3*/, o, fe)
TR.el.thermal(type, xe, mat, Te /*npe, K*/, Tref, o, fe)          // equivalent load of free expansion
TR.el.facet(ftype, xf, q /*3 per facet node, Pa*/, o, ff)          // ftype tri3 tri6 quad4 quad8 line2 line3 (line: per length, or times thickness / 2πr for 2D parts via o)
TR.el.press(ftype, xf /*current coords*/, p /*per node, + pushes in*/, o, ff, Kf|null)     // follower; Kf = -dff/dx
TR.el.geo(type, xe, ue, mat, o, Kg)                               // stress stiffness from the linear stress of ue; o.Te,o.Tref optional
TR.el.ns(type)                                                    // doubles of history per element (all points)
TR.el.init(type, mat, s)                                          // fills initial history
TR.el.nl(type, xe, ue, s0, s1, mat, o, fe, Ke|null) -> bool       // internal force + consistent tangent; o.large; o.Te,o.Tref; false = cut the step back
TR.el.stress(type, xe, ue, mat, o, sig, eps)                      // linear: stress and total mechanical strain at nodes, 6 per node, extrapolated from superconvergent/Gauss points. Shells: o.layer = 1 top, 0 mid, -1 bottom, in global axes
TR.el.stressNL(type, xe, ue, s, mat, o, sig, eps, epeq)           // from stored history
TR.el.beamForces(type, xe, ue, mat, o) -> {N,Vy,Vz,T,My,Mz at both ends}
TR.el.vol(type, xe, o)
TR.el.shape(type, r,s,t, N, dN) ; TR.el.locate(type, xe, p) -> {r,s,t,inside}   // for probes, slices, contact mapping
heat: TR.el.KT(type,xe,mat,o,Ke) TR.el.CT(...) TR.el.facetH(ftype,xf,h,o,Ke) TR.el.flux(type,xe,Te,mat,o,q /*3 per node*/)
TR.mat.at(mat, T) -> numbers {E,nu,alpha,k,cp,...}; TR.mat.D(mat, T, flat) -> 36 (or 3D 6x6); TR.mat.section(part) -> sec ; TR.mat.yield(mat, epeq) -> {sy,H}
```
hex8 must not lock in bending or near-incompressibility (enhanced/incompatible modes or B-bar as fits); hyperelastic and plastic near-incompressible tet10/hex8/hex20 need B-bar or mixed treatment; 6-dof shells (MITC-type) must pass patch tests and handle warped quads; drilling stiffness small.

## System `TR.fe` (owner statics)
Constraints are eliminated by transformation u = T q + g (never penalties for supports): fixed/prescribed dofs, MPCs for remote points, rigid regions, joints, bonded-MPC ties, cylindrical axes on nodes.
```
sys = TR.fe.build(doc, geom, mesh, analysis, ctx) ->
{ n (free equations), nn, off:Int32Array(nn+1) (first full dof per node), nf (full dofs, incl. pilot nodes),
  Kmat(opts) -> A            // linear stiffness incl. springs, elastic supports, bonded penalty contact, weak springs
  Mmat({lumped}) -> A  ; Cmat() -> A|null (dashpots + material damping) ; Gmat(qOrU) -> A   // stress stiffness
  load(t, {freq, only:loadId}) -> Float64Array(n) reduced load ; loadFull(t) ; loadC(freq) -> [re, im]
  g(t) , expand(q, t) -> full dof vector ; split(full) -> {u:Float64Array(3nn), rot|null}
  reduce(fullForce) -> n
  reaction(loadId, resid) -> {F:[3], M:[3] about the scope's centre}   // from full residual
  influence(dir) -> full vector of unit rigid translation, for base excitation
  eq(node, dof) , free rigid modes estimate, warnings }
```
Solver entry points all look like `async TR.solvers[type](doc, geom, mesh, analysis, ctx) -> Result`, registered by their owners. `TR.solve(doc, geom, mesh, analysisId, ctx)` (in fe.js) checks the setup, solves prerequisites from `ctx.results` and dispatches.
`ctx = { results:{analysisId:Result}, assets, progress({phase, pct 0..1, text, series?:{name:[[x,y],...]}}), async tick() (yield; throws TR.Cancelled when stopped) }`. Call `await ctx.tick()` at least every ~100 ms of light work or between heavy steps.

**Result**
```
{ analysis:id, type, ok, sets:[{ label:'1 s'|'Mode 1, 45.2 Hz'|..., t|freq|factor, u:Float64Array(3nn), rot:Float64Array(3nn)|null, v, a, ui (imaginary part, harmonic), T:Float64Array(nn), sig:Float64Array(6*sum(npe)) |null (element-nodal stress when it can't be recomputed from u: nonlinear), eps, epeq, contact:{cid:{nodes,p,gap,status,fric,slide}}, react:{loadId:{F,M}|{Q}}, dens (topo, per element) }],
  modes?:{f, part:[{dir: participation factor, eff mass, ratio}...]}, curve?:{...}, warnings:[], log:[text], stats:{eqs, nnz, method, iters, time, energy:{strain, stabil, ...}}, conv:{force:[...],disp:[...],...} }
```
Random vibration sets are 1/2/3-sigma; harmonic sets carry complex u. Sum-over-modes stress quantities (spectrum, random) are combined at the stress level and stored in `sig` or `svm`.

## Post `TR.post` (owner post)
```
TR.post.field(doc, geom, mesh, result, name, {set, scope, avg, cs, res /*the result object from the doc*/ }) ->
  { name, q, kind:'node'|'elemnode'|'elem', v:Float32Array, vec?:Float32Array(3nn), min,max, minAt:{node,x,y,z}, maxAt, low }     // v indexed by node, or by element-node in block order, or by element
TR.post.probe / reaction / history / path (with membrane, bending, peak split) / freqResponse / slice(plane) -> {pos,val,edge...} / iso(level) / vectors
TR.post.exportCSV, exportVTK ; TR.post.summary
```
field names are in `S.result[*].field` and `S.fields`.

## Viewer `TR.Viewer` (owner viewer), main thread, WebGL2, no library
```
v = new TR.Viewer(canvas, overlayDiv)
v.setTheme({bg0,bg1,ink,accent,sel,hover,edge,font})
v.setParts([{id, kind, name, color, visible, V:Float32Array, T, TF, edges:[{id,P}], verts:[{id,p}]}])
v.setMesh({X:Float32Array(3nn), groups:[{part, tri:Uint32Array(3nt) node ids, face:Int32Array(nt) face id, elem, line:Uint32Array(2nl) element edges, corner?:Uint32Array(3nt) index into elemnode values}]} | null)
v.setField({kind, v, min, max, bands:9, style:'bands'|'smooth'|'iso', map, unitScale, unitOffset, unit, title, low, digits, clip?:{lo,hi}} | null)
v.setDeform({u:Float32Array(3nn), ui?, scale, undeformed:'none'|'wire'|'ghost'} | null) ; v.play({fps, kind:'sine'|'sets', frames?}) ; v.stop()
v.mode = 'geometry'|'mesh'|'result' ; v.pickKind = 'face'|'edge'|'vertex'|'body'|'node'|'none'
v.setSelection([{part,kind,id}]) ; v.setHighlight([{items, color, label}])   // scopes of tree objects, tagged
v.setSymbols([{kind:'arrow'|'fixed'|'roller'|'moment'|'temp'|'spring'|'point'|'pin'..., at, dir, color, label}])
v.setProbes([{p, text}]) ; v.setExtremes({min:{p,text},max})
v.setSection([{o,n,flip}]|null) ; v.setCap(slice from TR.post.slice)
v.fit() v.view('iso'|'x'|'-x'|'y'|'-y'|'z'|'-z') v.toImage({w,h}) -> dataURL ; v.zoomBox
v.on('pick'|'hover'|'viewchange'|'probe'|'context', fn)   // pick -> {items, additive, p:[3], node}
```
Orbit: middle or right drag or one finger; pan: ctrl+middle, shift or two fingers; wheel zoom to cursor; left click picks, ctrl+click adds, drag with left = box or paint select. Works at 100k+ triangles at 60 fps. Looks: crisp shaded parts, feature edges, soft light, triad, scale bar, colour legend drawn in the overlay with text at 12px or more.

## Workspaces
One app, one document, four workspaces shown as a switch at the top: **Analyze** (the full tool), **Quick** (direct modelling with live approximate results), **Impact** (crash, drop, collision), **Commands** (typed commands and scripts). A workspace registers itself:
```
TR.app.workspace({ id, label, hint, mount(el, app), unmount(), onDoc?(doc) })   // el is an empty full-size area under the top bar
app = TR.app = {
  doc                      // the current document (treat as read-only)
  edit(label, fn(doc))     // one undoable change, then redraw
  assets                   // imported tessellations and meshes by key; addAsset(key, data)
  geom() mesh() results    // latest built data or null
  rpc(cmd, args, onProgress)
  run(analysisId) build() makeMesh()    // promises
  viewer                   // the shared TR.Viewer of Analyze; other workspaces may create their own on their own canvas
  go(workspaceId) , say(text, level) , fmt(value, quantity) -> 'string with unit' , parse(text, quantity) -> SI number (accepts "10 mm", "3e5 psi")
  command(text)            // runs a line through TR.script when present
  ui: { button, field(def, obj, onChange), panel, menu, dialog, table, chart }   // the shared styled controls
}
```
The interface owner ships `TR.app` and the controls first (stub fast, polish later) and lists the exact helper signatures at the top of `js/app-core.js`. Other workspace owners build against that file, use only the CSS variables and classes in `css/app.css`, and must also work when the tab is 700 px wide.

## Worker protocol (owner interface)
`TR.rpc(cmd, args) -> Promise`, transferable typed arrays, progress events by job id, cancel = flag, then terminate and rebuild the worker if it doesn't stop in 1.5 s.
