/* Cribwork Commands workspace: a script editor with results written beside the lines that made them, a console, the model in 3D,
   tables and charts, saved scripts and samples, and command help. The language itself is js/script.js.

   TR.scriptSamples = [{ name, text, src }]     also used by the tests
   app.scripts() -> { name: text }              saved scripts and samples, for "include"
   app.showResult(spec)                         draws what a script shows on this workspace's own viewer */
(function () {
  'use strict';
  const TR = globalThis.TR;
  TR.scriptSamples = [
    { name: 'Beam height sweep', text: 'Solves a cantilever for five heights and compares the sag with the formula.', src: `# How stiff does a cantilever get as it gets taller?
new project "Beam height sweep"
units mm

L = 200mm            # length
b = 20mm             # width
P = 100N             # load at the end

part bar = block L b 10mm material=al6061
mesh size 5mm

table sweep = "Height", "Stress", "Sag", "Sag by hand"

for h in [6mm, 8mm, 10mm, 12mm, 14mm]
  bar.z = h
  analysis bend = static
  fix bar.x-
  force pull = bar.x+ P down
  solve
  I = b * h^3 / 12
  add h, max(stress), -min(deformation.z), P * L^3 / (3 * al6061.E * I) to sweep
end

print sweep
chart sweep x="Height" y=["Sag", "Sag by hand"] title="Sag against height"
show stress
` },
    { name: 'Plate with a hole', text: 'Refines the mesh at the hole until the peak stress settles near three times the pull.', src: `# The stress at the edge of a hole, and how fine the mesh has to be
new project "Plate with a hole"
units mm

pull = 10MPa
# thin and flat, so a 2D plane stress model is enough
part plate = sheet 200mm 100mm 5mm thick=5mm flat=pstress material=steel
rim = edges of plate where type = circle
table steps = "Size at the hole", "Peak stress", "Times the pull"

for size in [5mm, 2.5mm, 1.25mm]
  mesh size 8mm
  mesh size size on rim named "At the hole"
  analysis tension = static
  fix plate.x-
  pressure ends = plate.x+ -pull        # minus pulls
  solve
  peak = max(stress.x on rim)
  add size, peak, peak / pull to steps
end

print steps
chart steps x="Size at the hole" y="Times the pull"
print "A hole this small in a wide plate should give about 3."
show max stress.x on rim
` },
    { name: 'Column buckling', text: 'Finds the load that makes a slim column give way, and checks it against Euler.', src: `# When does a slim column buckle?
new project "Column buckling"
units mm

L = 800mm
w = 20mm
t = 10mm
part column = beam [0, 0, 0] [0, 0, L] sec=rect dims=[w, t] up=+y material=steel
mesh size 40mm

analysis push = static
fix column.start
force load = column.end 1kN down
solve

analysis give = buckling from push modes=2
solve

E = steel.E
P_euler = pi^2 * E * (w * t^3 / 12) / (2 * L)^2      # held at one end only
P = multiplier(1) * 1kN
print "Buckles at {P:4}. Euler says {P_euler:4}."
assert P = P_euler within 3%
show deformation at 1
` },
    { name: 'Bracket modes', text: 'Natural frequencies of an L-bracket, and what a thicker leg does to them.', src: `# How a bracket likes to vibrate
new project "Bracket modes"
units mm

table modes = "Thickness", "Mode 1", "Mode 2", "Mode 3", "Mass"

for t in [5mm, 8mm]
  part bracket = bracket a=60mm b=60mm w=40mm t=t rf=6mm rh=4.5mm nh=2 material=al6061
  mesh size 5mm
  analysis ring = modal modes=3
  # held by the bolt holes in the bottom leg
  fix faces of bracket where hole and axis = z
  solve
  f = frequencies()
  add t, f[1], f[2], f[3], mass(bracket) to modes
end

print modes
show deformation at 1
` },
    { name: 'Fatigue check', text: 'Life of a bar that is bent back and forth, and the largest load it can take forever.', src: `# How long does a bar last under a load that keeps reversing?
new project "Fatigue check"
units mm

part arm = block 120mm 20mm 8mm material=steel
mesh size 4mm

table lives = "Load", "Stress", "Cycles"
for P in [300N, 400N, 600N]
  analysis bend = static
  fix arm.x-
  force swing = arm.x+ P down
  solve
  # the root itself is a sharp corner, so look a little way along the arm
  add P, stress at [10mm, 10mm, 8mm], life at [10mm, 10mm, 8mm] to lives
end

print lives
chart lives x="Load" y="Cycles" log=y title="Life against load"

safe = 86.2MPa / (stress at [10mm, 10mm, 8mm]) * 600N    # the steel's limit at a million cycles
print "It lasts a million cycles at about {safe:3}."
show life
` },
    { name: 'Heat, then stress', text: 'Temperatures in a heated plate, then the stress they cause because it can’t grow.', src: `# A plate that is hot on one side and held at both ends
new project "Heat, then stress"
units mm

part plate = block 100mm 40mm 10mm material=al6061
mesh size 5mm

analysis heat = thermal
temperature hot = plate.z- 120degC
convection air = plate.z+ 50W/m^2/K 20degC
solve
print "Hot side {max(temperature)}, cool side {min(temperature)}"
print "Heat through the plate:", heat_reaction(hot)

analysis squeeze = static from heat
displacement end1 = plate.x- x=0
displacement end2 = plate.x+ x=0
displacement under = plate.z- z=0
displacement side = plate.y- y=0
solve

rise = 120degC - 22degC
by_hand = al6061.E * al6061.alpha * rise
print "Stress along the plate {avg(stress.x):4}, by hand about {-by_hand:4}"
show stress.x
` },
    { name: 'Bolted joint', text: 'Two plates clamped by a bolt with 8 kN of preload, then pulled apart.', src: `# Does the joint stay closed when it is pulled?
new project "Bolted joint"
units mm

r = 5mm
part lower = plateHole 50mm 40mm 8mm 5.5mm material=steel
part upper = plateHole 50mm 40mm 8mm 5.5mm at 0 0 8mm material=steel
part bolt1 = bolt d=10mm l=26mm af=16mm hh=6.4mm nut=on at 25mm 20mm -10mm material=steel4140
mesh size 8mm

contact faces1 = frictional lower.z+ to upper.z- mu=0.2
contact head = bonded faces of bolt1 where normal = -z and z > 0 to upper.z+
contact nut = bonded faces of bolt1 where normal = +z and z < 1mm to lower.z-

analysis joint = static
fix lower.x-
displacement guide = upper.x- x=0 y=0
bolt clamp = bolt1.face(1) 8kN
force lift = upper.x- 500N up
solve

print "The held end carries", reaction(fixed_support)
print "Stress in the joint up to {max(stress):3}, in the bolt {max(stress on bolt1):3}"
show stress
` },
    { name: 'Drop test', text: 'A plastic block hits the floor at the speed of a one metre fall.', src: `# What a plastic block feels when it lands flat after a 1 m fall
new project "Drop test"
units mm

height = 1m
v = sqrt(2 * 1g * height)
print "It lands at {v in m/s:3}"

part case = block 60mm 40mm 20mm material=abs
mesh size 5mm order=linear method=hex

analysis hit = explicit tEnd=0.4ms v0=[0m/s, 0m/s, -v] nOut=20
wall ground = up at 0 0 -0.1mm
solve

chart history(stress) title="Highest stress during the impact"
print "Highest stress {max(stress on case)}, yield is {abs.Sy}"
show stress on case
` }
  ];

  const app = TR.app, T = TR.script;
  if (!app || !app.workspace || !T) return;
  const ui = app.ui, h = ui.h, LH = 20, PAD = 8;

  /* ================= looks: only the app's own colours and fonts ================= */
  const CSS = `
.sc { position: absolute; inset: 0; container-type: inline-size; container-name: sc; font: 14px/1.4 var(--ui); }
.sc-g { height: 100%; display: grid; grid-template: auto minmax(0, 1.45fr) auto minmax(0, 1fr) / minmax(0, 1.2fr) minmax(0, 1fr); gap: 1px; background: var(--line); }
.sc-bar { grid-column: 1 / -1; display: flex; align-items: center; gap: 6px; padding: 6px 10px; background: var(--panel); }
.sc-bar .sc-name { width: 190px; font-weight: 600; background: transparent; border: 1px solid transparent; border-radius: var(--r); height: var(--row); padding: 0 8px; }
.sc-bar .sc-name:hover { border-color: var(--line2); } .sc-bar .sc-name:focus { background: var(--field); border-color: var(--line2); }
.sc-state { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink2); font: 13px var(--tight); padding: 0 6px; } .sc-state.bad { color: var(--bad); }
.sc-edit { grid-row: 2 / 4; background: var(--field); position: relative; overflow: hidden; container-type: inline-size; container-name: sced; }
.sc-roll { position: absolute; inset: 0; overflow: auto; }
.sc-page { position: relative; display: grid; grid-template-columns: 46px minmax(0, 1fr) clamp(150px, 30%, 300px); min-height: 100%; }
.sc-code, .sc-code pre, .sc-code textarea, .sc-gut, .sc-in, .sc-log, .sc-ex { font: 13.5px/${LH}px ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, "Liberation Mono", monospace; font-variant-ligatures: none; tab-size: 2; }
.sc-gut { text-align: right; color: var(--ink3); padding: ${PAD}px 8px ${PAD}px 0; user-select: none; background: var(--panel2); border-right: 1px solid var(--line); }
.sc-gut i { display: block; height: ${LH}px; font-style: normal; } .sc-gut i.bad { color: var(--onaccent); background: var(--bad); margin-left: 8px; border-radius: 2px; padding-right: 3px; margin-right: -3px; } .sc-gut i.now { color: var(--ink); font-weight: 700; }
.sc-code { position: relative; overflow: auto hidden; } .sc-code pre, .sc-code textarea { margin: 0; padding: ${PAD}px 12px 60px; white-space: pre; border: 0; letter-spacing: 0; }
.sc-code pre { pointer-events: none; min-width: max-content; } .sc-code textarea { position: absolute; inset: 0; width: 100%; height: 100%; min-width: 100%; resize: none; overflow: hidden; background: transparent; color: transparent; caret-color: var(--ink); outline: none; }
.sc-code textarea::selection { background: color-mix(in srgb, var(--accent) 24%, transparent); color: transparent; }
.sc-now { position: absolute; left: 0; right: 0; height: ${LH}px; background: var(--hover); pointer-events: none; } .sc-now.run { background: var(--tint); box-shadow: inset 3px 0 var(--accent); }
.sc-notes { position: relative; border-left: 1px solid var(--line); background: var(--panel2); overflow: hidden; }
.sc-notes button { position: absolute; left: 0; right: 0; height: ${LH}px; border: 0; background: none; text-align: left; padding: 0 10px; font: 13px/${LH}px var(--tight); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; color: var(--ink); }
.sc-notes button:hover { background: var(--hover); } .sc-notes .k-done, .sc-notes .k-note { color: var(--ink3); } .sc-notes .k-warn { color: var(--warn); } .sc-notes .k-error { color: var(--bad); font-weight: 600; } .sc-notes small { color: var(--ink3); font-size: 12px; }
@container sced (max-width: 620px) { .sc-page { grid-template-columns: 40px minmax(0, 1fr); } .sc-notes { display: none; } }
.t-cmd { color: var(--accent); font-weight: 600; } .t-kw { color: var(--s4); } .t-num, .t-fn { color: var(--s1); } .t-unit { color: color-mix(in srgb, var(--s3) 72%, var(--ink)); } .t-str { color: var(--ok); } .t-com { color: var(--ink3); font-style: italic; } .t-side { color: var(--warn); } .t-field, .t-op { color: var(--ink2); } .t-name { color: var(--ink); }
.sc-err { text-decoration: underline wavy var(--bad) 1px; text-underline-offset: 3px; }
.sc-view { background: linear-gradient(var(--view0), var(--view1)); position: relative; grid-column: 2; grid-row: 2; } .sc-view canvas, .sc-view .sc-hud { position: absolute; inset: 0; width: 100%; height: 100%; } .sc-view .empty { position: relative; z-index: 1; }
.sc-tabs { grid-column: 2; grid-row: 3; display: flex; gap: 2px; background: var(--panel); padding: 4px 8px 0; border-bottom: 1px solid var(--line); overflow-x: auto; }
.sc-tabs button { border: 0; background: none; padding: 5px 11px 6px; color: var(--ink2); border-bottom: 2px solid transparent; cursor: pointer; white-space: nowrap; } .sc-tabs button:hover { color: var(--ink); } .sc-tabs button[aria-selected=true] { color: var(--ink); font-weight: 600; border-color: var(--accent); }
.sc-tabs .sc-low { display: none; }
.sc-con { grid-column: 1; grid-row: 4; background: var(--panel); display: flex; flex-direction: column; min-height: 0; }
.sc-log { flex: 1; min-height: 0; overflow: auto; padding: 6px 12px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; }
.sc-log > div { min-height: ${LH}px; } .sc-log .k-echo { color: var(--ink2); } .sc-log .k-echo b { color: var(--accent); font-weight: 600; } .sc-log .k-done, .sc-log .k-note { color: var(--ink3); } .sc-log .k-warn { color: var(--warn); } .sc-log .k-error { color: var(--bad); } .sc-log .k-error span { color: var(--ink2); display: block; } .sc-log a { color: var(--accent); cursor: pointer; text-decoration: underline; } .sc-log .k-rec { color: var(--ink2); border-left: 2px solid var(--s3); padding-left: 8px; }
.sc-ask { display: flex; align-items: flex-start; gap: 8px; border-top: 1px solid var(--line); padding: 5px 8px 5px 12px; position: relative; } .sc-ask b { color: var(--accent); font: 600 13.5px/${LH}px ui-monospace, Menlo, Consolas, monospace; padding-top: 4px; white-space: pre; }
.sc-in { flex: 1 1 0; width: 0; min-width: 80px; border: 0; background: transparent; outline: none; resize: none; padding: 4px 0; height: ${LH + 8}px; max-height: 130px; overflow: auto; } .sc-ask:focus-within { box-shadow: inset 0 0 0 2px var(--accent); }
.sc-apdl { display: flex; align-items: center; gap: 6px; flex: none; height: ${LH + 8}px; white-space: nowrap; color: var(--ink2); font-size: 13px; }
.sc-side { grid-column: 2; grid-row: 4; background: var(--panel); overflow: auto; padding: 10px 12px; display: none; }
.sc[data-tab=results] .sc-results, .sc[data-tab=library] .sc-library, .sc[data-tab=help] .sc-help, .sc[data-tab=console] .sc-results, .sc[data-tab=model] .sc-results { display: block; }
@container sc (max-width: 860px) {
  .sc-g { grid-template: auto minmax(0, 1fr) auto minmax(0, 1fr) / minmax(0, 1fr); } .sc-edit { grid-row: 2; } .sc-tabs { grid-column: 1; grid-row: 3; } .sc-tabs .sc-low { display: block; }
  .sc-con, .sc-view, .sc-side { grid-column: 1; grid-row: 4; display: none; } .sc[data-tab=console] .sc-results, .sc[data-tab=model] .sc-results { display: none; } .sc[data-tab=console] .sc-con { display: flex; } .sc[data-tab=model] .sc-view { display: block; }
  .sc-state { display: none; } .sc-bar .sc-name { flex: 1; width: 90px; }
}
.sc-card { border: 1px solid var(--line); border-radius: var(--r); margin-bottom: 12px; } .sc-card header { display: flex; align-items: center; gap: 6px; padding: 4px 6px 4px 10px; background: var(--panel2); border-bottom: 1px solid var(--line); } .sc-card header b { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .sc-card .tblwrap { max-height: 300px; overflow: auto; }
.sc-item { display: flex; align-items: center; gap: 6px; border-top: 1px solid var(--line); } .sc-item > button:first-child { flex: 1; text-align: left; border: 0; background: none; padding: 7px 4px; cursor: pointer; } .sc-item > button:first-child:hover { background: var(--hover); } .sc-item b { display: block; font-weight: 600; } .sc-item span { color: var(--ink2); font-size: 13px; }
.sc-side h3 { margin: 14px 0 4px; } .sc-side h3:first-child { margin-top: 0; } .sc-side .sc-find { width: 100%; margin-bottom: 8px; } .sc-ex { background: var(--panel2); border-left: 2px solid var(--line2); padding: 6px 10px; margin: 6px 0 10px; overflow-x: auto; white-space: pre; font-size: 13px; }
.sc-help p { margin: 5px 0; max-width: 68ch; } .sc-help dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 2px 14px; margin: 6px 0; } .sc-help dt { font: 13px/20px ui-monospace, Menlo, Consolas, monospace; color: var(--accent); } .sc-help dd { margin: 0; color: var(--ink2); font-size: 13px; line-height: 20px; }
.sc-pop { position: fixed; z-index: 60; background: var(--panel); border: 1px solid var(--line2); border-radius: var(--r); box-shadow: var(--shade); max-height: 218px; min-width: 220px; max-width: min(460px, 92vw); overflow: auto; padding: 3px; font: 13px/1.4 var(--ui); } .sc-pop div { display: flex; gap: 14px; padding: 4px 8px; border-radius: 2px; cursor: pointer; } .sc-pop div b { font: 13px/18px ui-monospace, Menlo, Consolas, monospace; white-space: nowrap; } .sc-pop div span { color: var(--ink3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-left: auto; } .sc-pop div[aria-selected=true] { background: var(--tint); }
`;

  /* ================= state ================= */
  const st = { text: '', name: 'My script', tab: 'results', dirty: false, problems: [], notes: new Map(), run: null, session: null, history: [], at: -1, deck: false, deckId: 'c' + Date.now(), record: false, shown: null };
  const saved = () => app.pref('scripts') || {};
  const samples = () => Object.fromEntries(TR.scriptSamples.map((s) => [s.name, s.src]));
  app.scripts = () => Object.assign(samples(), saved());
  let E = null, view = null, popup = null, checkT = 0, lastDoc = null, partsOf = null;
  const session = () => st.session || (st.session = T.session(app));
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

  /* ================= editor ================= */
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  function paint() {
    const src = E.area.value, lines = src.split('\n').length, mark = new Uint8Array(src.length + 1);
    for (const p of st.problems) if (p.line) { const s = offset(src, p.line, p.col); for (let i = s; i < Math.min(src.length, s + Math.max(1, p.len)); i++) mark[i] = 1; }
    let html = '', i = 0;
    const put = (a, b, c) => { while (a < b) { let e = a; const m = mark[a]; while (e < b && mark[e] === m) e++; const t = esc(src.slice(a, e)); html += (c || m) ? '<span class="' + (c ? 't-' + c : '') + (m ? ' sc-err' : '') + '">' + t + '</span>' : t; a = e; } };
    let toks = []; try { toks = T.tokens(src); } catch (e) { /* half-typed text */ }
    for (const t of toks) { if (t.s < i) continue; put(i, t.s); put(t.s, t.e, t.c); i = t.e; }
    put(i, src.length); E.pre.innerHTML = html + '\n';
    const bad = new Set(st.problems.map((p) => p.line)), now = lineAt(src, E.area.selectionStart);
    let g = ''; for (let k = 1; k <= lines; k++) g += '<i class="' + (bad.has(k) ? 'bad' : k === now ? 'now' : '') + '">' + k + '</i>'; E.gut.innerHTML = g;
    E.now.style.top = PAD + (now - 1) * LH + 'px'; E.area.style.width = Math.max(E.pre.scrollWidth, E.code.clientWidth) + 'px';
  }
  const lineAt = (s, i) => s.slice(0, i).split('\n').length;
  function offset(s, line, col) { let i = 0; for (let k = 1; k < line; k++) { i = s.indexOf('\n', i) + 1; if (!i) return s.length; } return Math.min(s.length, i + (col || 1) - 1); }
  function moved() { const n = lineAt(E.area.value, E.area.selectionStart); E.now.style.top = PAD + (n - 1) * LH + 'px'; [...E.gut.children].forEach((c, i) => c.classList.toggle('now', i + 1 === n && !c.classList.contains('bad'))); const p = st.problems.find((q) => q.line === n); if (!st.run) state(p ? p.message + (p.hint ? ' ' + p.hint : '') : '', !!p); }
  function changed() {
    st.text = E.area.value; st.dirty = true; st.problems = st.problems.filter((p) => !p.ran); if (st.notes.size) { st.notes.clear(); notes(); } paint();
    clearTimeout(checkT); checkT = setTimeout(() => { let l = []; try { l = T.check(st.text); } catch (e) { /* shown when run */ } st.problems = l; paint(); moved(); app.pref('script', { text: st.text, name: st.name }); }, 350);
  }
  function setText(t, name) { E.area.value = t; st.text = t; st.problems = []; st.notes.clear(); if (name) { st.name = name; E.name.value = name; } notes(); paint(); E.roll.scrollTop = 0; changed(); st.dirty = false; }
  function insert(t) { E.area.focus(); if (!document.execCommand || !document.execCommand('insertText', false, t)) { E.area.setRangeText(t, E.area.selectionStart, E.area.selectionEnd, 'end'); changed(); } }
  function gotoLine(n, col) { const a = E.area, i = offset(a.value, n, col); a.focus(); a.setSelectionRange(i, i); E.roll.scrollTop = Math.max(0, (n - 4) * LH); moved(); }
  /* what each line gave, written beside it */
  function notes() {
    E.notes.replaceChildren(...[...st.notes].map(([n, l]) => { const o = l[l.length - 1], t = o.kind === 'table' ? 'Table ' + o.table.name : o.kind === 'chart' ? 'Chart ' + (o.text || '') : o.kind === 'help' ? 'Help' : o.text.split('\n')[0]; return h('button', { type: 'button', class: 'k-' + o.kind, style: 'top:' + (PAD + (n - 1) * LH) + 'px', title: l.slice(-12).map((x) => x.text).join('\n'), on: { click: () => { if (['table', 'chart'].includes(o.kind)) { tab('results'); const c = E.results.querySelector('[data-n="' + o.n + '"]'); if (c) c.scrollIntoView({ block: 'nearest' }); } else if (o.kind === 'help') tab('help'); else gotoLine(n, 1); } } }, t, l.length > 1 ? h('small', null, '  ×' + l.length) : null); }));
  }
  function onKey(e) {
    const a = E.area, s = a.selectionStart, src = a.value;
    if (popup && popKey(e)) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (e.shiftKey) runLine(); else runAll(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === ' ') { e.preventDefault(); suggest(a, true); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === '/') { e.preventDefault(); toggleComment(); return; }
    if (e.key === 'Tab') { e.preventDefault(); const l0 = src.lastIndexOf('\n', s - 1) + 1, l1 = a.selectionEnd; if (s !== l1 || e.shiftKey) { const b = src.slice(l0, l1), t = e.shiftKey ? b.replace(/^ {1,2}/gm, '') : b.replace(/^/gm, '  '); a.setSelectionRange(l0, l1); insert(t); a.setSelectionRange(l0, l0 + t.length); } else insert('  '); return; }
    if (e.key === 'Enter' && !e.shiftKey) { const line = src.slice(src.lastIndexOf('\n', s - 1) + 1, s), pad = /^ */.exec(line)[0], opens = /^\s*(for|while|repeat|function|else|elseif)\b/.test(line) || (/^\s*if\b/.test(line) && !/\bthen\b\s*\S/.test(line)); e.preventDefault(); insert('\n' + pad + (opens ? '  ' : '')); }
    if (e.key === 'd' && /^\s+en$/.test(src.slice(src.lastIndexOf('\n', s - 1) + 1, s))) setTimeout(() => { const p = a.selectionStart, l0 = a.value.lastIndexOf('\n', p - 1) + 1; if (/^ {2,}end$/.test(a.value.slice(l0, p))) { a.setSelectionRange(l0, l0 + 2); insert(''); a.setSelectionRange(p - 2, p - 2); } }, 0); // "end" steps back out of the block
  }
  function toggleComment() { const a = E.area, src = a.value, l0 = src.lastIndexOf('\n', a.selectionStart - 1) + 1; let l1 = src.indexOf('\n', a.selectionEnd); if (l1 < 0) l1 = src.length; const b = src.slice(l0, l1), on = b.split('\n').every((l) => !l.trim() || /^\s*#/.test(l)); a.setSelectionRange(l0, l1); const t = on ? b.replace(/^(\s*)# ?/gm, '$1') : b.replace(/^(?=.*\S)/gm, '# '); insert(t); a.setSelectionRange(l0, l0 + t.length); }

  /* ---------- completion, for the editor and the prompt ---------- */
  function closePop() { if (popup) { popup.el.remove(); popup = null; } }
  function suggest(input, forced) {
    closePop(); if (st.deck && input === E.in) return;
    const pos = input.selectionStart, src = input.value; if (pos !== input.selectionEnd) return;
    const c = T.complete(src, pos, app.doc, st.session ? Object.fromEntries(st.session.globals) : null);
    if (!c || !c.items.length || (!forced && c.word.length < 2 && src[pos - 1] !== '.') || (c.items.length === 1 && c.items[0].text === c.word)) return;
    const el = h('div', { class: 'sc-pop', role: 'listbox' }), items = c.items.slice(0, 40).map((i, k) => h('div', { role: 'option', 'aria-selected': String(k === 0), on: { mousedown: (e) => { e.preventDefault(); popup.k = k; take(); } } }, h('b', null, i.text), h('span', null, i.detail)));
    el.append(...items); document.body.append(el);
    const r = input.getBoundingClientRect(), line = lineAt(src, c.from) - 1, col = c.from - (src.lastIndexOf('\n', c.from - 1) + 1), x = r.left + parseFloat(getComputedStyle(input).paddingLeft) + col * E.cw, y = r.top + (input === E.area ? PAD : 4) - (input === E.in ? input.scrollTop : 0) + (line + 1) * LH;
    el.style.left = Math.max(4, Math.min(x, innerWidth - el.offsetWidth - 8)) + 'px'; el.style.top = (y + el.offsetHeight > innerHeight - 8 ? Math.max(4, y - LH - el.offsetHeight - 2) : y + 2) + 'px';
    popup = { el, items, c, k: 0, input };
  }
  function take() { const { c, k, input } = popup; closePop(); input.focus(); input.setSelectionRange(c.from, input.selectionStart); const t = c.items[k].text; if (!document.execCommand('insertText', false, t)) { input.setRangeText(t, c.from, input.selectionStart, 'end'); input.dispatchEvent(new Event('input')); } closePop(); if (t.endsWith('=')) suggest(input, true); }
  function popKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(); return true; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = popup.items.length; popup.items[popup.k].setAttribute('aria-selected', 'false'); popup.k = (popup.k + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; popup.items[popup.k].setAttribute('aria-selected', 'true'); popup.items[popup.k].scrollIntoView({ block: 'nearest' }); return true; }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && popup.c.items[popup.k].text !== popup.c.word && popup.c.word)) { e.preventDefault(); take(); return true; }
    if (e.key === 'Enter') closePop();
    return false;
  }

  /* ================= running ================= */
  function state(t, bad, pct) { E.state.textContent = t || ''; E.state.classList.toggle('bad', !!bad); void pct; }
  function buttons() { const on = !!st.run; E.run.hidden = on; E.line.disabled = on; E.stop.hidden = !on; E.now.classList.toggle('run', on); }
  let outN = 0;
  function log(kind, t, extra) { const d = h('div', { class: 'k-' + kind }, ...(Array.isArray(t) ? t : [t]), extra || null); const near = E.log.scrollHeight - E.log.scrollTop - E.log.clientHeight < 60; E.log.append(d); while (E.log.children.length > 1500) E.log.firstChild.remove(); if (near || kind === 'echo') E.log.scrollTop = E.log.scrollHeight; return d; }
  function item(o, base) {
    if (o.kind === 'progress') { if (st.run) state((o.text || 'Working') + (o.pct ? ', ' + Math.round(100 * o.pct) + '%' : '')); return; }
    o.n = ++outN;
    if (base != null && o.line) { const n = o.line + base; if (!st.notes.has(n)) st.notes.set(n, []); st.notes.get(n).push(o); ui.later ? ui.later('sc-notes', notes) : notes(); }
    if (o.kind === 'table') { tableCard(o); log('note', 'Table ' + o.table.name + ', ' + plural(o.table.rows.length, 'row') + (o.more ? ' shown, ' + o.more + ' more' : '') + '. See Results.'); } else if (o.kind === 'chart') { chartCard(o); log('note', 'Chart' + (o.text ? ' of ' + o.text : '') + '. See Results.'); } else if (o.kind === 'help') { showHelp(o.help); tab('help'); log('note', o.text.split('\n').slice(0, 3).join('\n')); } else log(o.kind, o.text);
  }
  async function execute(src, base, follow) {
    if (st.run) return false;
    if (!src.trim()) { state('There is nothing to run yet. Pick a sample under Library, or type a command.'); return false; }
    const ctl = new AbortController(); st.run = ctl; closePop(); buttons(); state('Running');
    if (app.job) { state('Waiting for the current job'); app.cancel(); for (let i = 0; i < 100 && app.job; i++) await new Promise((r) => setTimeout(r, 50)); } // another workspace may still be solving
    const s = session();
    try {
      await s.run(src, { signal: ctl.signal, onLine: (o) => item(o, base), onStep: follow ? (n) => { if (!s.files.length) { const k = (base || 0) + n.line; E.now.style.top = PAD + (k - 1) * LH + 'px'; } } : null });
      state('Done.'); return true;
    } catch (e) {
      const cancelled = e.cancelled; state(cancelled ? 'Stopped.' : (e.line && base != null ? 'Line ' + (e.line + base) + ': ' : '') + e.message, !cancelled);
      if (cancelled) log('note', 'Stopped.'); else {
        const n = e.line && !e.file ? e.line + (base || 0) : 0;
        log('error', [(e.file ? 'In “' + e.file + '”, line ' + e.line + ': ' : n && base != null ? 'Line ' + n + ', column ' + e.col + ': ' : '') + e.message], e.hint ? h('span', null, e.hint) : null);
        if (base != null && n) { st.problems = st.problems.filter((p) => !p.ran).concat({ line: n, col: e.col, len: e.len, message: e.message, hint: e.hint, ran: true }); st.notes.set(n, (st.notes.get(n) || []).concat({ kind: 'error', text: e.message + (e.hint ? '\n' + e.hint : '') })); notes(); paint(); if (follow) gotoLine(n, e.col); }
      }
      return false;
    } finally { s.files.length = 0; st.run = null; buttons(); geometry(); }
  }
  async function runAll() { st.session = null; st.notes.clear(); st.problems = st.problems.filter((p) => !p.ran); notes(); E.results.querySelectorAll('.sc-card').forEach((c) => c.remove()); emptyResults(); log('echo', [h('b', null, 'run '), st.name]); await execute(E.area.value, 0, true); }
  /* the line with the cursor, or the selection; a line that opens a block takes the whole block along */
  async function runLine() {
    const a = E.area, L = a.value.split('\n'), n0 = lineAt(a.value, a.selectionStart); let n1 = a.selectionStart !== a.selectionEnd ? lineAt(a.value, a.selectionEnd - 1) : n0;
    let src = L.slice(n0 - 1, n1).join('\n'); while (n1 < L.length && T.needsMore(src)) src = L.slice(n0 - 1, ++n1).join('\n');
    for (let k = n0; k <= n1; k++) st.notes.delete(k); log('echo', [h('b', null, '› '), src]);
    if (await execute(src, n0 - 1)) { let k = n1 + 1; while (k < L.length && !L[k - 1].trim()) k++; gotoLine(Math.min(k, L.length), 1); }
  }

  /* ---------- prompt ---------- */
  async function enter() {
    const src = E.in.value; if (!src.trim()) return;
    if (st.deck) return deckLines(src);
    if (T.needsMore(src) && !/\n\s*$/.test(src)) { insertAt(E.in, '\n'); return; }
    st.history.push(src); st.at = -1; E.in.value = ''; size(); log('echo', [h('b', null, '› '), src]);
    if (/^\s*clear\s*$/.test(src)) { E.log.replaceChildren(); return; }
    await execute(src, null); E.in.focus();
  }
  const insertAt = (el, t) => { el.setRangeText(t, el.selectionStart, el.selectionEnd, 'end'); size(); };
  const size = () => { E.in.style.height = 'auto'; E.in.style.height = Math.min(130, Math.max(LH + 8, E.in.scrollHeight)) + 'px'; };
  function promptKey(e) {
    if (popup && popKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); enter().catch(app.error); return; }
    if (e.key === 'Tab') { e.preventDefault(); suggest(E.in, true); return; }
    const one = !E.in.value.includes('\n');
    if (e.key === 'ArrowUp' && (one || E.in.selectionStart === 0) && st.history.length) { e.preventDefault(); st.at = st.at < 0 ? st.history.length - 1 : Math.max(0, st.at - 1); E.in.value = st.history[st.at]; size(); } else if (e.key === 'ArrowDown' && one && st.at >= 0) { e.preventDefault(); st.at++; E.in.value = st.at < st.history.length ? st.history[st.at] : ((st.at = -1), ''); size(); } else if (e.key === 'c' && e.ctrlKey && st.run && E.in.selectionStart === E.in.selectionEnd) { e.preventDefault(); stop(); }
  }
  const stop = () => { if (st.run) { st.run.abort(); state('Stopping'); } };

  /* ---------- decks: typed line by line, or opened as a file ---------- */
  function setDeck(on) { st.deck = on; E.ps.textContent = on ? 'deck › ' : '› '; E.in.placeholder = on ? 'N,1,0,0' : 'print max(stress)'; E.deck.checked = on; E.mk.hidden = !on; E.in.setAttribute('aria-label', on ? 'Deck command' : 'Command'); if (on) log('note', 'Lines are now read as APDL. “Make project” turns what you typed into a project you can solve.'); }
  async function deckLines(src) {
    st.history.push(src); st.at = -1; E.in.value = ''; size();
    for (const t of src.split('\n')) { log('echo', [h('b', null, 'deck › '), t]); const r = await app.rpc('apdl.line', { sid: st.deckId, text: t }); r.out.forEach((x) => log('text', x)); r.issues.forEach((i) => log(i.level === 'skipped' ? 'error' : 'note', i.why)); if (r.solve) log('note', 'Ready to solve. Press “Make project”.'); }
  }
  async function deckProject() { try { const r = await app.rpc('apdl.build', { sid: st.deckId }); await acceptDeck(r, 'typed deck'); } catch (e) { app.error(e); } }
  async function acceptDeck(r, name) {
    if (!r.doc.parts.length) { app.say('This deck builds nothing to open. The console lists why.', 'bad'); r.issues.forEach((i) => log(i.level === 'skipped' ? 'error' : 'note', (i.line ? 'Line ' + i.line + ': ' : '') + i.why)); return; }
    if (app.doc.parts.length && !(await ui.confirm('This takes the place of the project that is open now.', { ok: 'Open the deck' }))) return;
    app.load(r.doc, { assets: r.assets }); st.session = null; if (r.script) setText(r.script, name.replace(/\.\w+$/, ''));
    const s = r.summary, bad = r.issues.filter((i) => i.level === 'skipped');
    log('done', 'Opened ' + name + ': ' + [s.nodes && plural(s.nodes, 'node'), s.elements && plural(s.elements, 'element'), plural(s.parts, 'part'), plural(s.analyses, 'analysis').replace('analysiss', 'analyses')].filter(Boolean).join(', ') + '.');
    E.results.replaceChildren(h('div', { class: 'sc-card' }, h('header', null, h('b', null, bad.length ? plural(bad.length, 'line') + ' of the deck not used' : 'Every line of the deck was used')), ui.table({ cols: [{ label: 'Line', type: 'text' }, { label: 'Deck', type: 'text' }, { label: 'Why', type: 'text' }], rows: r.issues.map((i) => [i.line ? String(i.line) : '', i.text.slice(0, 60), i.why]) }))); tab('results');
  }
  function openDeck() { const i = h('input', { type: 'file', accept: '.inp,.mac,.txt,.dat,.cdb,.ans', style: 'display:none', on: { change: async () => { const f = i.files[0]; i.remove(); if (!f) return; state('Reading ' + f.name); try { await acceptDeck(await app.rpc('apdl.read', { text: await f.text(), name: f.name }), f.name); state(''); } catch (e) { state(''); app.error(e); } } } }); document.body.append(i); i.click(); }

  /* ================= results: tables and charts ================= */
  const emptyResults = () => { if (!E.results.children.length) E.results.append(ui.empty('Tables and charts from “print” and “chart” collect here.')); };
  function card(title, o, actions, body) { const e = E.results.querySelector('.empty'); if (e) e.remove(); const c = h('div', { class: 'sc-card', 'data-n': String(o.n) }, h('header', null, h('b', null, title), ...actions), body); E.results.append(c); if (E.root.dataset.tab !== 'help' || st.run) tab('results'); c.scrollIntoView({ block: 'nearest' }); return c; }
  function tableCard(o) {
    const t = o.table, num = (v) => (typeof v === 'number' ? app.num(v, 5) : v == null ? '' : String(v)), wide = t.cols.map((c) => c.num);
    card(t.name, o, [ui.button({ label: 'Save .csv', kind: 'quiet', onClick: () => app.save(t.name + '.csv', T.tableCSV(t)) })], h('div', { class: 'tblwrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, t.cols.map((c, i) => h('th', { class: wide[i] ? null : 'l' }, c.label, c.unit ? h('span', { class: 'u' }, ' ' + c.unit) : null)))), h('tbody', null, t.rows.slice(0, 500).map((r) => h('tr', null, r.map((v, i) => h('td', { class: wide[i] ? null : 'l' }, num(v)))))))));
  }
  function chartCard(o) {
    const c = o.chart, lab = (a) => ({ label: a.label + (a.unit && (a.q === 'none' || !a.q) ? ' (' + a.unit + ')' : ''), q: a.q || 'none', log: a.log });
    const el = c.cats ? ui.chart({ height: 230, bars: true, x: { label: c.x.label, q: 'none' }, y: lab(c.y), series: c.series.map((s) => ({ name: s.name, pts: s.si.map((v, i) => [i + 1, v]) })), marks: c.cats.map((n, i) => ({ x: i + 1, label: n })) }) : ui.chart({ height: 230, x: lab(c.x), y: lab(c.y), series: c.series.map((s) => ({ name: s.name, pts: s.si, dots: s.si.length < 30 })) });
    card(c.title || c.series.map((s) => s.name).join(', ') + (c.x.label ? ' against ' + c.x.label.toLowerCase() : ''), o, [], el);
  }

  /* ================= library ================= */
  function library() {
    const mine = saved(), row = (name, text, src, own) => h('div', { class: 'sc-item' }, h('button', { type: 'button', on: { click: () => openScript(name, src) } }, h('b', null, name), h('span', null, text)), own ? ui.button({ icon: 'trash', kind: 'quiet', title: 'Delete ' + name, onClick: async () => { if (await ui.confirm('Delete the script “' + name + '”?', { ok: 'Delete', danger: true })) { const l = saved(); delete l[name]; app.pref('scripts', l); library(); } } }) : null);
    E.library.replaceChildren(h('h3', null, 'Your scripts'), ...(Object.keys(mine).length ? Object.keys(mine).sort().map((n) => row(n, plural(mine[n].split('\n').filter((l) => l.trim()).length, 'line'), mine[n], true)) : [h('p', { class: 'muted' }, 'Save keeps the script in this browser. Another script can use it with include "name".')]), h('h3', null, 'Samples'), ...TR.scriptSamples.map((s) => row(s.name, s.text, s.src)));
  }
  async function openScript(name, src) { if (st.dirty && st.text.trim() && !Object.values(app.scripts()).includes(st.text) && !(await ui.confirm('The script in the editor has changes you haven’t saved.', { ok: 'Open anyway' }))) return; setText(src, name); state(''); }
  async function save() { let n = E.name.value.trim(); if (!n || samples()[n]) n = await ui.ask('Name for this script', n ? n + ' (mine)' : 'My script', { ok: 'Save' }); if (!n) return; const l = saved(); l[n] = E.area.value; app.pref('scripts', l); st.name = n; E.name.value = n; st.dirty = false; library(); state('Saved “' + n + '”.'); }

  /* ================= help ================= */
  function showHelp(t) {
    const one = (q) => [h('h3', null, q.title), ...(q.text || []).map((x) => h('p', null, x)), q.use ? h('div', { class: 'sc-ex' }, q.use) : null, q.also && q.also.length ? h('p', { class: 'muted' }, 'Also: ' + [...new Set(q.also)].join(', ')) : null, q.example ? h('div', { class: 'sc-ex' }, q.example.join('\n')) : null, q.example ? ui.button({ label: 'Put in the editor', kind: 'quiet', onClick: () => insert(q.example.join('\n') + '\n') }) : null,
      q.fields && q.fields.length ? h('dl', null, q.fields.flatMap((f) => [h('dt', null, f.key), h('dd', null, f.label + (f.opts ? ': ' + f.opts.map((o) => o[0]).join(', ') : f.unit ? ', like ' + f.unit : '') + (f.def ? '. Starts at ' + f.def : ''))])) : null, q.list ? h('dl', null, q.list.flatMap(([a, b]) => [h('dt', null, a), h('dd', null, b)])) : null];
    E.helpBody.replaceChildren(ui.button({ label: 'All topics', kind: 'quiet', onClick: () => findHelp('') }), ...[t, ...(t.more || [])].flatMap(one).filter(Boolean)); E.help.scrollTop = 0;
  }
  function findHelp(q) {
    q = q.trim().toLowerCase(); const hit = T.topics().filter((t) => !q || q.split(/\s+/).every((w) => t.words.includes(w) || t.text.toLowerCase().includes(w))).sort((a, b) => (q ? (b.name.startsWith(q) ? 1 : 0) - (a.name.startsWith(q) ? 1 : 0) : 0)), by = new Map(); for (const t of q ? hit.slice(0, 60) : hit) { if (!by.has(t.group)) by.set(t.group, []); by.get(t.group).push(t); }
    E.helpBody.replaceChildren(...(hit.length ? [...by].flatMap(([g, l]) => [h('h3', null, g), ...l.map((t) => h('div', { class: 'sc-item' }, h('button', { type: 'button', on: { click: () => showHelp(T.help(t.name)) } }, h('b', null, t.title), h('span', null, t.text))))]) : [ui.empty('Nothing matches “' + q + '”.')]));
  }

  /* ================= 3D view ================= */
  function geometry() { // the model as it is now, unless a result is on show and still fits
    if (!view || app.ws !== 'commands') return;
    if (!app.doc.parts.some((p) => !p.suppressed)) { view.setField(null); view.setMesh(null); view.setParts([]); partsOf = null; E.vacant.hidden = false; st.shown = null; return; }
    E.vacant.hidden = true;
    app.build().then((g) => {
      const live = new Map(app.doc.parts.map((p) => [p.id, p])), fresh = !partsOf; if (partsOf !== g) { view.setParts(g.parts.map((p) => { const d = live.get(p.id) || {}, m = app.doc.materials.find((x) => x.id === d.mat); return { id: p.id, kind: p.kind, name: d.name, color: (m && m.color) || '#9aa5a8', visible: true, V: Float32Array.from(p.V), T: p.T, TF: p.TF, edges: p.edges.map((e) => ({ id: e.id, P: e.P })), verts: p.verts, sec: d.sec, dims: d.dims, thick: d.thick }; })); partsOf = g; setTimeout(() => view && view.fit(!fresh), 30); }
      if (st.shown && (st.shown.kind !== 'field' || app.status(st.shown.analysis) !== 'solved')) st.shown = st.shown.kind === 'field' ? null : st.shown; if (!st.shown) { view.stop(); view.setField(null); view.setDeform(null); view.setExtremes(null); view.mode = 'geometry'; }
    }).catch((e) => { if (e.plain && !st.run) state(e.message, true); });
  }
  app.showResult = async function (s) {
    if (!view) return;
    if (s.kind === 'view') { if (s.view === 'fit') view.fit(); else view.view(s.view); return; }
    if (s.kind === 'select') { await app.build(); st.shown = null; geometry(); view.setHighlight([{ items: (s.scope.items || []).map((i) => ({ part: i[0], kind: s.scope.kind, id: i[1] })), color: app.theme().accent }]); return; }
    view.setHighlight([]); view.stop();
    if (s.kind === 'geometry') { st.shown = null; geometry(); return; }
    if (s.kind === 'mesh') { const m = app.mesh(); st.shown = { kind: 'mesh' }; geometry(); view.setMesh({ X: m.X, groups: m.groups }); view.mode = 'mesh'; return; }
    const m = (app.results[s.analysis] || {}).mesh || app.mesh(), f = s.data; if (!m || !f || !f.v) return;
    const first = !st.shown; geometry(); st.shown = s; view.setMesh({ X: m.X, groups: m.groups });
    let d = null; if (!/^thermal/.test(app.results[s.analysis].type)) try { d = await app.rpc('deform', { id: s.analysis, set: s.set === 'max' ? 'last' : s.set }); } catch (e) { d = null; }
    const u = TR.unit(f.q || s.q || 'none', app.units), p = (a) => (a ? { p: [a.x, a.y, a.z], node: a.node } : null), Y = (v) => app.fmt(v, f.q || s.q || 'none'), sets = app.results[s.analysis].sets || [], lab = sets.length > 1 && s.set !== 'max' ? (sets[s.set === 'last' ? sets.length - 1 : s.set] || {}).label : '';
    view.setField({ kind: f.kind, v: f.v, min: f.min, max: f.max, bands: 9, style: 'bands', unitScale: u[1], unitOffset: u[2] || 0, unit: u[0], title: s.label, sub: lab || '', low: !!f.low, digits: 4, cats: f.cats });
    view.setDeform(d && d.u && d.max ? { u: d.u, ui: d.ui || undefined, scale: s.scale != null ? s.scale : TR.Viewer.autoScale(d.u, m.X), undeformed: 'none' } : null);
    const hi = p(f.maxAt), lo = p(f.minAt); view.setExtremes({ max: hi && s.mark !== 'min' ? Object.assign(hi, { text: Y(s.marks ? s.marks.max : f.max) }) : null, min: lo && s.mark !== 'max' ? Object.assign(lo, { text: Y(s.marks ? s.marks.min : f.min) }) : null }); view.mode = 'result'; if (first) setTimeout(() => view && view.fit(), 30);
  };

  /* ================= clicks as commands ================= */
  app.on('doc', () => {
    const now = app.doc; if (st.record && !st.run && lastDoc && lastDoc !== now) { let l = []; try { l = T.diff(lastDoc, now, { geom: app.geom() }); } catch (e) { console.warn(e); } if (l.length && E) l.join('\n').split('\n').forEach((t) => { st.rec.push(t); log('rec', t); }); }
    lastDoc = now; if (E && !st.run) geometry();
  });
  app.on('load', () => { lastDoc = null; if (!st.run) st.session = null; partsOf = null; });
  function setRecord(on) { st.record = on; lastDoc = app.doc; if (on) { st.rec = []; log('note', 'Recording. What you click in the other workspaces is written here as commands.'); } else if (st.rec && st.rec.length) { const l = st.rec.slice(); log('note', [plural(l.length, 'line') + ' recorded. ', h('a', { on: { click: () => insert(l.join('\n') + '\n') } }, 'Put them in the editor')]); } }
  async function fromProject() { let g = null; try { g = app.doc.parts.length ? await app.build() : null; } catch (e) { g = null; } openScript(app.doc.name, T.fromDoc(app.doc, { geom: g })); }

  /* ================= putting it together ================= */
  function tab(t) { if (!E) return; E.root.dataset.tab = t; for (const b of E.tabs.children) b.setAttribute('aria-selected', String(b.dataset.t === t)); if (t === 'model' && view) view.invalidate(); }
  function mount(el) {
    if (!document.getElementById('sc-css')) document.head.append(h('style', { id: 'sc-css', text: CSS }));
    E = {}; const B = ui.button, R = (k, v) => (E[k] = v);
    const tabs = [['console', 'Console', 1], ['model', 'Model', 1], ['results', 'Results'], ['library', 'Library'], ['help', 'Help']];
    R('root', h('div', { class: 'sc', 'data-tab': 'library' }, h('div', { class: 'sc-g' },
      h('div', { class: 'sc-bar' }, R('name', h('input', { class: 'sc-name', 'aria-label': 'Name of the script', spellcheck: false, on: { change: () => { st.name = E.name.value.trim() || 'My script'; } } })), R('run', B({ label: 'Run', icon: 'play', kind: 'primary', title: 'Run the whole script (Ctrl+Enter)', onClick: () => runAll().catch(app.error) })), R('stop', B({ label: 'Stop', kind: 'primary', title: 'Stop after the current step', onClick: stop })), R('line', B({ label: 'Run line', title: 'Run the line with the cursor, or the selection (Ctrl+Shift+Enter)', onClick: () => runLine().catch(app.error) })), R('state', h('div', { class: 'sc-state', role: 'status' })), B({ label: 'Save', kind: 'quiet', onClick: () => save() }),
        B({ label: 'More', kind: 'quiet', menu: () => [{ label: 'New script', onClick: () => openScript('My script', '') }, { label: 'Write a script from this project', onClick: fromProject }, { label: 'Record what I click', checked: st.record, onClick: () => setRecord(!st.record) }, '-', { label: 'Open an APDL deck…', onClick: openDeck }, { label: 'Read typed lines as APDL', checked: st.deck, onClick: () => { setDeck(!st.deck); tab('console'); } }, '-', { label: 'Save as a file', onClick: () => app.save((st.name || 'script') + '.txt', E.area.value) }] })),
      h('div', { class: 'sc-edit' }, R('roll', h('div', { class: 'sc-roll' }, h('div', { class: 'sc-page' }, R('gut', h('div', { class: 'sc-gut', 'aria-hidden': 'true' })), R('code', h('div', { class: 'sc-code' }, R('now', h('div', { class: 'sc-now' })), R('pre', h('pre', { 'aria-hidden': 'true' })), R('area', h('textarea', { spellcheck: false, autocapitalize: 'off', autocomplete: 'off', wrap: 'off', 'aria-label': 'Script' })))), R('notes', h('div', { class: 'sc-notes', 'aria-label': 'What each line gave' })))))),
      R('view', h('div', { class: 'sc-view' }, R('canvas', h('canvas')), R('hud', h('div', { class: 'sc-hud' })), R('vacant', ui.empty('The model appears here when a script makes a part.')))),
      R('tabs', h('div', { class: 'sc-tabs', role: 'tablist' }, tabs.map(([t, l, low]) => h('button', { type: 'button', role: 'tab', class: low ? 'sc-low' : null, 'data-t': t, on: { click: () => tab(t) } }, l)))),
      h('div', { class: 'sc-con' }, R('log', h('div', { class: 'sc-log', role: 'log', 'aria-label': 'Console' })), h('div', { class: 'sc-ask' }, R('ps', h('b', null, '› ')), R('in', h('textarea', { class: 'sc-in', rows: 1, spellcheck: false, autocapitalize: 'off', autocomplete: 'off', placeholder: 'print max(stress)', 'aria-label': 'Command' })), R('mk', B({ label: 'Make project', kind: 'quiet', onClick: deckProject })), h('label', { class: 'sc-apdl', title: 'Read what you type as an APDL deck' }, R('deck', h('input', { type: 'checkbox', on: { change: () => setDeck(E.deck.checked) } })), ' Read as APDL'))),
      R('results', h('div', { class: 'sc-side sc-results' })), R('library', h('div', { class: 'sc-side sc-library' })), R('help', h('div', { class: 'sc-side sc-help' }, h('input', { class: 'in sc-find', type: 'search', placeholder: 'Search commands, shapes, results', 'aria-label': 'Search help', on: { input: (e) => findHelp(e.target.value) } }), R('helpBody', h('div')))))));
    el.append(E.root); E.mk.hidden = true;
    const probe = h('span', { style: 'visibility:hidden;position:absolute;white-space:pre' }, 'M'.repeat(50)); E.code.append(probe); E.cw = probe.getBoundingClientRect().width / 50 || 8.1; probe.remove();
    E.area.addEventListener('input', (e) => { changed(); if (e.inputType !== 'insertFromPaste' && /[\w.=]$/.test(E.area.value.slice(0, E.area.selectionStart)) && !st.quiet) suggest(E.area); else closePop(); }); E.area.addEventListener('keydown', onKey); E.area.addEventListener('blur', closePop); for (const ev of ['click', 'keyup']) E.area.addEventListener(ev, () => { if (!st.run) moved(); });
    E.roll.addEventListener('scroll', closePop, { passive: true }); E.in.addEventListener('keydown', promptKey); E.in.addEventListener('input', () => { size(); if (/[\w.=]$/.test(E.in.value.slice(0, E.in.selectionStart))) suggest(E.in); else closePop(); }); E.in.addEventListener('blur', closePop); E.log.addEventListener('click', () => { if (!String(getSelection())) E.in.focus({ preventScroll: true }); });
    try { view = new TR.Viewer(E.canvas, E.hud); view.setTheme(app.viewerTheme()); view.setUnits && view.setUnits(app.units); view.pickKind = 'none'; view.leftDrag = 'orbit'; view.ground = 'none'; } catch (e) { view = null; E.view.append(ui.empty('This browser can’t show the 3D picture, but scripts still run.')); E.vacant.hidden = true; }
    app.on('theme', () => { if (view) view.setTheme(app.viewerTheme()); }); app.on('units', () => { if (view && view.setUnits) view.setUnits(app.units); });
    const last = app.pref('script'), s0 = TR.scriptSamples[0]; st.quiet = true; if (last && last.text && last.text.trim()) setText(last.text, last.name); else setText(s0.src, s0.name); st.quiet = false; st.dirty = !!(last && last.text) && !Object.values(app.scripts()).includes(st.text);
    library(); findHelp(''); emptyResults(); tab('library'); buttons(); geometry();
    log('note', 'Type a command and press Enter. “help” explains everything; Tab completes; the up arrow brings back earlier lines.');
  }
  app.workspace({ id: 'commands', label: 'Commands', hint: 'Typed commands and scripts', keep: true, mount, unmount() { if (view) view.dispose(); view = null; E = null; }, show() { if (view) view.invalidate(); geometry(); }, hide() { closePop(); }, onDoc() {} });
  TR.scriptUI = { state: st, run: runAll, runLine, setText, get view() { return view; } };
})();
