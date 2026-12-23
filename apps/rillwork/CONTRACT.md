# How Rillwork fits together

Rillwork is an original flow-simulation program: own name, own look, own words, own code. Never copy anyone's screens, icons, logos, help text, manuals or code.
Ordinary engineering vocabulary (velocity inlet, under-relaxation, SIMPLE, k-epsilon) is fine. Physics comes from published equations, and every claim shown to the user is a number we measured.

## Files
| File | What it does | Loads in |
|---|---|---|
| mesh.js, delaunator.min.js, solver.js | templates and mesher, the solver | worker |
| native.js + core/, gpu.js + gpu/ | the processor core and the graphics card solver | worker, desktop only |
| cad.js + step/ | STEP and STL parts, flow inside and around them, wall layers | worker |
| models.js, boundaries.js, thermal.js, vof.js, species.js, particles.js, motion.js, melt.js | the add-on physics | worker (models.js also page) |
| adapt.js, shapes.js, interop.js, units.js | mesh refinement, more geometry, file formats, units | worker, page or both: see parts.json |
| schema.js | every setting, its name and its place | page and worker |
| app.js, index.html, app.css, gfx.js, cadpage.js, calculators.js, parallel.js, signals.js, movie.js, study.js, guide.js | the page and its tools, the 3D view | page |
| worker.js | runs the engine and answers the page | worker |

Format: `npx prettier --print-width 150 --single-quote --arrow-parens avoid --write <file>`. Code in shared files is guarded so that ordinary cases stay the same to the last digit.

## Setup object (see MR.defaultSetup in solver.js)
general{time,gravity[3],pop} models{visc,energy,scalar,...} material{...} cells{<cellZone>:{...}} bc{<zone>:{type,...}} methods{} controls{} ref{} conv{} run{}
visc: laminar | inviscid | sa | ke | rng | sst | les. density: constant | ideal-gas | boussinesq.
Add-ons put their settings under their own key: `setup.thermal`, `setup.vof`, `setup.species`, or in `cells.<zone>` / `bc.<zone>`; missing keys mean "off".
Numeric boundary fields may be expressions in x,y,z,t (MR.expr).

## Schema: how a setting appears on screen
`MR.schema = {panels:[], bc:{<type>:[Field]}, cell:[Field], fields:[...result fields...], search:[...]}`, created by schema.js. Add-on files append to it, defensively:
`(MR.schemaExt = MR.schemaExt || []).push({panels:[...], bc:{wall:[...]}, cell:[...], results:[...], search:[...], examples:[...], templates:[...]})`.
- Panel: `{id, group:'mesh'|'setup'|'solution'|'results'|'help', title, alias:['other names people look for'], note?, fields:[Field], show?:(setup)=>bool, parent?, of?, at?, tab?}`.
  The list is the outline, results included: `parent` puts an entry under another, `of` + `at` opens another entry's panel at one setting, `tab` also switches to that view tab.
  Ids: mesh, general, models (viscous, energy, tracer), material, cells, bcs, ref, methods, controls, monitors (residuals, reportdefs), init, run, graphics (meshview, contours,
  vectors, lines, tracks), surfaces (planes, iso, line, point), plots (xyplot, resplot), reports (fluxes, forces, surfint, volint), checks. Older ids and `#section` links still work.
- Field: `{path:'models.visc', label, type:'select'|'number'|'expr'|'bool'|'vec3'|'text'|'heading'|'note'|'fixed', options?:[[value,label]], unit?, help?, min?, max?, step?, def?, show?:(root, local)=>bool}`; in bc and cell lists, path is relative to that zone's object. `fixed` only informs: `value(setup, geo)` gives its text.
- Result field: `{id:'temperature', label:'Static Temperature', unit:'K', group:'Temperature', show?:(setup)=>bool, signed?, alias?}`; id is what `S.field(id)` takes.
- Search entry: `{term:'Under-Relaxation Factors', go:'controls', alias:['URF','relaxation'], text?, arg?, unless?}`; `arg` goes to a page add-on's `open(arg)`, `unless()` hides the entry.
- schema.js puts what add-ons bring into the same style (`MR.titleCase`), gives known panels and settings their usual names (`PANEL_NAMES`, `FIELD_NAMES`, `OPTION_NAMES`), places them
  next to what they belong to (`NEXT_TO`) and keeps the old names as aliases. `cellTypes: [['fluid','Fluid'],['solid','Solid']]` switches on the Type menu for cell zones.
- Example: `{id, title, text, template, params, extra?, setup:(s)=>void, init?, run:{iter}|{steps,dt,inner}, view?:{field,...}}`.
schema.js and the add-on files are loaded by BOTH the page and the worker, so keep them free of DOM code. Functions never cross the worker boundary: only plain data does.

## Worker protocol (worker.js)
Page sends `{id, cmd, ...}`, worker answers `{id, ok:true, result}` or `{id, ok:false, error:'plain sentence'}`. Arrays go as transferables.
- `mesh.build {template, params, extra}`, `mesh.import {kind:'msh'|'stl'|'step', name, data, params}`, `mesh.export {}` -> text, `mesh.mark {name, expr, type}`, `mesh.periodic {a,b}`, `mesh.scale {k}`; each mesh-changing command returns Geo.
- `setup {setup}` applies settings live; `init {options}`; `run {iters}` or `run {steps, inner, dt}`; `stop {}`; `state {}` / `restore {state}`.
- `patch {field, value, cells, where}` changes one variable in part of the flow; `bc.values {zone}` -> averages a boundary sets; `mesh.zonetype {name, type}`.
  `init {mode:'saved', start}` starts from a flow in `MR.starts`. `state` holds earlier time levels, running averages and boundary values, so a reopened case carries on exactly.
  `report.surface` also takes `surf: {plane:{origin, normal}}|{iso:{field, value}}|{line:{a, b}}|{point}` and how = flow|size; `report.volume` takes `cells`, how = mass|size.
- `field {name}` -> `{node:Float32Array(nn), cell:Float32Array(nc), bnd:Float32Array(nb), min, max, time, step, iter}`; `vectors {n, field, plane?}` -> `{pos, vec, val}`
- `cut {origin, normal, field}` / `iso {field, value, color}` -> `{pos, val}` triangles; `lines {seeds|zone|line, n, field, both, particle}` -> `{lines:[{p,v,t}], fates}`
- `plot.line {a,b,n,field}`, `plot.zone {zone, field, axis}` -> `[[x,y],...]`; `report.forces {zones}`, `report.flux {}`, `report.surface {zone, field, how}`, `report.volume {field, how}`, `probe {x,y,z,fields}`, `quality {}`
- Events without id: `{ev:'progress', iter, step, time, res:{u,v,cont,...}, mon:{<name>:value}, ms}` (batched, at most ~10 per second, arrays of samples), `{ev:'done', why:'finished'|'stopped'|'converged'|'error', error?}`.
Runs yield to the message queue between iterations (MessageChannel or setTimeout 0) so stop, setup and field requests are answered while solving.
- Geo: `{dim, nn, nc, nb, pos:Float32Array(3*nn), bounds:{lo,hi}, zones:[{name,type,start,count,tri:Uint32Array, triFace:Uint32Array, edge:Uint32Array}], domain:{tri, triCell, edge}|null (2D only), cellZones:[{name,type,cells}], quality, axi, name}`.
  tri and edge hold node indices; triFace is the boundary-face index (0..nb-1), triCell the cell index. In 2D each zone has only `edge` (its boundary segments).

## Registries (so a new file plugs in without editing anyone else's)
- `parts.json`: `{"worker":[...], "both":[...], "page":[...]}`, load order as listed. The page loads `both` and `page` files as scripts; the worker gets delaunator, mesh.js, solver.js, then `worker` and `both` files, then worker.js. A listed file that is missing is skipped quietly.
- `MR.importers = {<extension>: (data, params, name) => mesh}` and `MR.exporters = {<id>: {label, ext, kind:'mesh'|'results', make(ctx, options) -> string|ArrayBuffer}}`: `mesh.import` and `export {id, options}` look here first; the File and Mesh menus list the exporters.
- `MR.openers = {<extension>: file => Promise}` (page side): File > Open and dropped files go here before `MR.importers`, so an add-on can show its own page first (cadpage.js does for CAD and STL files).
- `mesh.notes = ['sentence', ...]`: what a reader skipped, guessed or turned into something else. The console shows each once as a warning; the engine then drops the list.
- `app.leave(sentence, button)` resolves to false when the person would rather keep the case on screen: ask it before replacing a case. `app.ask(title, text, [[id, label], ...])` gives the chosen id or null. `app.issues()` lists what Check Case knows.
- Results count as unsaved from the first run a person starts until the case is written to a file (`settled()` in app.js). The browser keeps case, mesh and last results in its own database and restores them on reload; with `MR.desk` that is left to the desktop shell.
- Extra engine commands: `mesh.space {axi}`, `unpatch`, `report.surface` with how `vflow` (m³/s). Results from worker.js: dynamic-pressure, stream-function (2D), orthogonal-quality, skewness. `geo.quality` has `orth` and `skew`.
- Directions of drag, lift and side force come from `MR.forceWays(ref, dim, angle)`; in 3D they follow `ref.along` and `ref.up`.
- Settings: `run.every`, `run.advance` ('fixed' | 'adaptive'), `run.cfl`, `run.dtMin`, `run.dtMax`, `conv.print`, `conv.reports`, `conv.window`, `conv.within` (percent).
- Sentences from add-ons pass through `MR.wording`, which puts in today's page names and American spelling.
- `MR.commands = {'<name>': (ctx, args) => result|Promise}`: extra worker commands. `ctx = {S (solver or null), mesh, setup, recipe, setMesh(mesh, {keep:true|false, state?}) -> Geo, emit(event), busy()}`.
- `MR.templates.push({...})` adds geometry (same shape as in mesh.js, plus optional `group` and `text`).
- `MR.units = {parse(text, unit) -> SI number or null, show(value, unit) -> {text, unit}, set(system), system}`: every number field and result readout in the app goes through it when present. Settings and the engine stay in SI.
- Hooks still missing for your feature? Add a guarded one, so that ordinary cases stay the same to the last digit.

## Page add-ons
Page-side modules register `(MR.pageExt = MR.pageExt || []).push({id, panel:{group, title, alias:[...], parent?, wide?}, mount(el, app), unmount?(), start?(app), status?(), save?(), load?(data), open?(arg)})`;
the outline lists them like any other entry. `wide` asks for more room beside the picture; `start` runs once when the app is ready; `status` is short text in the outline;
`save`/`load` keep the add-on's data in the case file.
`app` = {call(cmd, args) -> Promise, setup (current settings object), set(path, value), get(path), geo, recipe:{template, params, extra}, mesh(template, params, extra, {name}) -> Promise<Geo> (`name` names the case; `extra` is kept once in the case file), init(options) -> Promise,
run({iters}|{steps, dt, inner}) -> Promise<{why}>, stop(), on(event, fn) / off(event, fn) for 'progress'|'done'|'mesh'|'setup', log(text, kind), save(filename, data, mime) -> Promise<bool>, copy(text), esc(text),
chart(el, {series:[{name, points:[[x,y]...], style:'line'|'dots'|'both'}], x:{label, log}, y:{label, log}, marks?}), snapshot() -> Promise<Blob>, view() -> plain data | view(settings) -> Promise, open(entry, {zone, path}), do(action), exec(line), commands, example(id), examples, templates,
load({recipe, setup, state, view}, {quiet}), refresh(), stage(el | null), history (samples, with .res and .mon as curves), caseName, busy, h (element maker that keeps the naming style)}.
`set` and `get` take a path as text or as an array; `recipe.steps` lists what was done to the mesh after building it.
Material library: `MR.materials = [{id, name, kind:'fluid'|'solid', rho, mu?, cp, kt, M?, beta?, note, source}]`, defined in models.js; the Material panel lets people pick from it.

## Viewer (gfx.js, WebGL2, no libraries)
```
const V = new MR.Viewer(canvas, {onPick({zone,cell,point}), onHover({point,zone,value}), onView(), onBand({x0,y0,x1,y1}|null)})
V.setGeo(geo); V.setField(field|null, {map:'current'|'thermal'|'diverging'|'classic'|'gray', range:[lo,hi]|null, bands:0|n, smooth:true, log:false})
V.set({mesh:bool, outline:bool, faces:bool, zones:{name:bool}, opacity:0..1, light:bool, repeat?})
V.setLayer(id, {type:'tris', pos, val}|{type:'lines', lines, width}|{type:'vectors', pos, vec, val, scale}|{type:'points', pos, size, color}|{type:'sketch', loops}|null)
V.highlight(zoneName|null); V.fit(); V.view('front'|'back'|'top'|'bottom'|'left'|'right'|'iso'); V.camera get/set (plain object)
V.margin = CSS pixels at the right that fit() keeps free; line layers take edge:true for a dark rim; V.set({stretch: k}) draws 2D heights k times larger
V.pan(dx, dy); V.zoom(factor, x?, y?) (below 1 zooms in); V.turn(yaw, pitch)
V.mouse = {left, middle, right, shiftLeft, ctrlLeft, shiftMiddle, ctrlMiddle} of 'rotate'|'pan'|'zoom'|'box'|'none', or MR.Viewer.mouse for every viewer at once
V.unproject(clientX, clientY) -> [x,y,z] on the z=0 plane; V.snapshot(scale) -> Promise<Blob>; V.theme({bg, ink, grid, accent}); V.colorAt(map, t) -> css; V.render()
```
2D meshes: pan with drag, zoom to cursor with wheel or pinch. 3D: left drag orbits, right or shift drag pans, wheel zooms; View > Mouse Buttons offers other maps, shared by every viewer. Works with touch.
The diverging map has a second version for dark pages (its middle follows the background); it is picked by itself. Falls back with a clear message if WebGL2 is missing.

## Look
Working name on screen: Rillwork. Mark: a small water wheel, drawn by us. Not yellow-and-black, not anyone's icons.
Type: "Barlow" (500/600) for the interface, "Barlow Semi Condensed" for dense labels and table heads, "IBM Plex Mono" for the console; system fallbacks. 13px smallest, 14px body in panels.
Colour tokens (light / dark): --bg #ffffff/#0d1b1e, --panel #f3f5f4/#132529, --line #d5dcda/#25393d, --ink #10211f/#e6efed, --dim #54655f/#94a8a4, --river #0e5a5e/#2f9a9c (top bar, selected, primary), --river-ink #ffffff, --spark #e8443a/#ff6a5c (running, errors, one accent only), --field #ffffff/#0f2024 inputs.
The viewer's background is --bg. Both themes and the no-attribute default must read well (data-theme on :root; see the artifact pages rules).
Words: names on screen (entries, settings, buttons, choices, results) are the usual CFD terms in Title Case; help, notes and messages are plain, short sentences.
Errors say what happened and what to try. American spelling. Contours start with the rainbow map in 20 levels, blue low to red high; signed results use the diverging map.

# The desktop version: processor core, graphics card, program

The same app and the same answers, in an installed program that uses every core and the graphics cards. The JavaScript solver stays the reference and the fallback.
The files and settings called `millrace` and `MILLRACE_` carry the working name of the first weeks. They are internal, and saved cases don't depend on them.

## Pieces
| Piece | Folder | Produces |
|---|---|---|
| Processor core | `core/`, `native.js` | `millrace-core.node` for win-x64, mac-arm64, mac-x64, linux-x64 |
| Graphics card | `gpu/`, `gpu.js` | `millrace-gpu.node` for the same four |
| Desktop program | `desktop/` | Electron app: installer and portable zip for Windows, app for Mac |

## Loading
- The shell starts the engine worker with Node access. Before any engine file runs, the worker sets `self.MRHOST = {addons: '<folder>', require, cores, os}`.
- Load order in the worker: mesh.js, solver.js, then `native.js`, `gpu.js`, then the add-ons from parts.json. Both files do nothing when MRHOST or their addon is missing, so the
  web version is untouched and a broken addon falls back to JavaScript with a line in the console.
- `native.js` sets `MR.core` and overrides `MR.AMG`, `MR.ILU` and methods of `MR.Solver.prototype` under the same names and signatures. Add-ons that call `new MR.AMG` or `S.grad` speed up without edits.
- `gpu.js` loads after it and takes over the linear solves above a size where that pays, falling back to `MR.core`, then JavaScript.

## Settings (one place, both pieces read it)
`MR.parallel = {threads: 0, gpu: 'auto' | 'off', devices: []}`; threads 0 means all. Functions both files provide:
- `MR.core.info()` -> `{threads, max, version}`; `MR.core.setThreads(n)`
- `MR.gpu.info()` -> `{devices: [{id, name, vendor, type, memory, fp64, units}], active: [ids]}`; `MR.gpu.use(ids)`; `[]` turns it off
- `MR.speedTest(onProgress)` -> rows `{what, cells, msPerIteration, speedup}` for one core JavaScript, one core native, all cores, each GPU, all GPUs

## Rules for native code
- C11, no dependencies beyond the system. Built here with `python3 -m ziglang cc -target ...` for all four targets. N-API functions are looked up at run time in the host program
  (GetProcAddress on Windows, dlsym elsewhere), so no import library is needed.
- Arrays are the solver's own Float64Array and Int32Array, passed without copying. Never keep a pointer after the call returns.
- Results must not depend on the number of threads: split work into a fixed number of blocks that depends only on the mesh, hand blocks out dynamically (the target laptop has 8 fast and
  16 slow cores), and add block sums in order.
- Every kernel has a test that compares it with the JavaScript it replaces on small meshes of every kind (quads, triangles, polyhedra, axisymmetric, periodic, moving).
