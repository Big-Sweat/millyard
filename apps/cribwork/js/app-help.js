/* Help: first steps, where familiar things are, keys, and what to trust. */
(function () {
  'use strict';
  const TR = globalThis.TR, app = TR.app, ui = app.ui, h = ui.h, A = TR.analyze;
  const go = (label, fn) => ({ label, fn });
  /* what you want to do -> where it is here. Written for someone who already knows how to do it elsewhere. */
  const MAP = [
    ['Edit material data before you start', 'Materials in the outline. The library adds ready ones; select a material to change it. Curves, S-N data and rubber models are in the same pane.', go('Library', () => A.library())],
    ['Assign a material to a body', 'Select the part and use Material, or right-click it. Select several parts to set them together.'],
    ['Make automatic contacts', 'Connections, then Find contacts. Touching faces are paired and bonded; change the type on each.', go('Find contacts', () => A.findContacts())],
    ['Set body sizing, face sizing, a sweep', 'Mesh, then Add control: Sizing for bodies, faces, edges or a sphere; Method for bricks or tetrahedra.'],
    ['Insert a load by right-clicking', 'Pick faces on the model and right-click, right-click the analysis in the outline, or use the loads key listed under Keys and mouse. Only loads that fit that analysis are offered.'],
    ['Change what an existing load applies to', 'Drag it from the outline onto the model. Drop it on picked faces to use all of them; hold Ctrl to add instead of replace.'],
    ['Copy loads to another analysis', 'Copy and paste them in the outline, drag them across with Ctrl held, or right-click and use Copy to.'],
    ['Use a tabular or function load', 'Open the small arrow beside any load value and choose Table or Formula.'],
    ['Turn on large deflection, substeps, weak springs, inertia relief', 'Settings, the first row inside each analysis.'],
    ['Link a thermal run to a stress run, or prestress a modal run', 'Select the later analysis and choose the earlier one under “from”. Solving the later one solves the earlier one when needed.'],
    ['Preload a bolt', 'Add Bolt pretension to a static analysis and pick the shank face. With two load steps the bolt locks after the first.'],
    ['Suppress something', 'Turn off in its menu. Parts say Leave out of the model.'],
    ['Create a named selection with a worksheet', 'Add a named selection, pick one face, then Choose a rule: same radius, same size, same direction, same plane, tangent chain.'],
    ['Work in a cylindrical system', 'Pick a round face, then add a coordinate system. Loads and directional results have an Axes choice.'],
    ['Scope a result to a face, or switch averaging', 'Both are on the result itself: Shown on, and Values at nodes.'],
    ['Probe, label the maximum, change the legend', 'The probe and min/max buttons above the model. Click the top or bottom number on the legend to set its range.'],
    ['Linearize stress through a wall', 'Add a Path plot, set its two ends on the wall, and turn on Linearize stress.'],
    ['Check convergence', 'The chart under the model follows it while solving. For the mesh, use Mesh study.', go('Mesh study', () => A.meshStudy())],
    ['Run design points', 'Parameter study: choose any numbers in the project, fill a table, watch any results.', go('Parameter study', () => A.paramStudy())],
    ['Write a command snippet', 'Use the Commands workspace. It works on the same project.'],
    ['Do a quick interactive check first', 'Use the Quick workspace, then come back here with the same parts.'],
    ['Run a crash or a drop', 'Explicit dynamics here, or the Impact workspace for full crash models.']
  ];
  const PAGES = {
    start: ['First steps', () => [h('p', null, h('button', { type: 'button', class: 'link', on: { click: () => { close(); A.sw.guide.start(); } } }, 'Solve a first part with me'), ', six short steps, or set the ', h('button', { type: 'button', class: 'link', on: { click: () => { close(); A.sw.prefs(); } } }, 'mouse, keys and panels'), ' to what you are used to.'), h('h3', null, 'Work down the outline'), h('p', null, 'The outline on the left is the order of work: geometry, materials, connections, mesh, then each analysis with its loads and results. The mark beside each row says how it stands. A dashed ring needs something from you, a half-filled ring is out of date, a tick is solved.'), h('h3', null, 'Point at the model'), h('p', null, 'Click a load’s “Applied to” box, pick faces, press Enter. Or pick first and add the load after; it goes where you picked. Drag with the left button to pick everything inside a box.'), h('h3', null, 'Type units if you like'), h('p', null, 'Every number box takes other units and small sums: 10 in, 3 kN, 1/4 in, 2*4.5 mm, 250 psi, 80 F. The project’s own units are in the bar at the top.'), h('h3', null, 'Solve'), h('p', null, 'Solve meshes first when it needs to. If something is missing, the item that needs it is selected for you. You can keep working on other things while it runs, and stop it at any time.'), h('h3', null, 'Your work'), h('p', null, 'The project is kept in this browser as you go. Save the project file to keep it safe or move it. Results aren’t stored in the file; they are solved again when you open it.')]],
    bring: ['Bring your work', () => A.sw.bringPage()],
    from: ['Coming from another FEA tool', () => [h('p', null, 'The terms are the standard ones, so search works with the words you already use, including command and keyword names. This is where common jobs live here.'), h('table', null, h('tbody', null, MAP.map(([a, b, g]) => h('tr', null, h('td', null, a), h('td', null, b, g ? [' ', h('button', { type: 'button', class: 'link', on: { click: () => { close(); g.fn(); } } }, g.label)] : null)))))]],
    keys: ['Keys and mouse', () => [h('table', null, h('tbody', null, A.sw.actions.filter((a) => A.sw.keysText(a.id)).map((a) => h('tr', null, h('td', null, h('kbd', null, A.sw.keysText(a.id))), h('td', null, a.label))))), h('p', { style: 'margin-top:10px' }, h('button', { type: 'button', class: 'link', on: { click: () => { close(); A.sw.prefs('keys'); } } }, 'Change the keys or the mouse')), h('h3', null, 'Mouse and touch'), h('table', null, h('tbody', null, [['Turn', 'Drag with ' + A.sw.mouseText('rotate') + ', or one finger'], ['Slide', 'Drag with ' + A.sw.mouseText('pan') + ', or two fingers'], ['Zoom', 'Wheel, or pinch. It zooms to the pointer' + (A.sw.cfg.mouse.zoom ? '. Or drag with ' + A.sw.mouseText('zoom') : '')], ...(A.sw.cfg.mouse.box ? [['Zoom to a box', 'Drag with ' + A.sw.mouseText('box')]] : []), ['Pick', 'Click. Hold Ctrl to add, drag for a box'], ['Menu', 'Right-click the model or the outline']].map(([a, b]) => h('tr', null, h('td', null, a), h('td', null, b)))))]],
    trust: ['What to trust', () => [h('h3', null, 'Checks that are done for you'), h('p', null, 'The Solution page lists reactions against applied loads, an estimate of the mesh error, and anything that looks wrong: yielding in an elastic run, large movement without large deflection, stress peaks at supports.'), h('h3', null, 'Checks that are yours'), h('p', null, 'Do a hand calculation for the size of the answer. Run a mesh study on any number you will act on. Look at the deformed shape: does it move the way the real part would? Stress at a sharp inside corner, a point load or the edge of a stiff support has no true value and will keep rising as the mesh gets finer.'), h('p', null, 'Cribwork solves in your browser with its own solver. Its results have been compared with published solutions, but it holds no certification. Have a qualified engineer review anything that safety depends on.')]]
  };
  let d = null; const close = () => { if (d) d.close(); d = null; };
  A.closeHelp = close;
  A.help = function (page) {
    close(); const body = h('div', { class: 'help', style: 'padding:18px 22px;overflow:auto' }), list = h('ul', { class: 'list' }); const show = (k) => { for (const li of list.children) li.setAttribute('aria-selected', String(li.dataset.k === k)); body.replaceChildren(...PAGES[k][1]()); body.scrollTop = 0; };
    list.append(...Object.entries(PAGES).map(([k, [t]]) => h('li', { role: 'option', tabIndex: 0, 'data-k': k, on: { click: () => show(k), keydown: (e) => { if (e.key === 'Enter') show(k); } } }, t))); d = ui.dialog({ title: 'Help', wide: true, body: null, onClose: () => { d = null; } }); d.body.style.cssText = 'padding:0;height:min(620px,72vh)'; d.body.append(h('div', { class: 'two-col' }, list, body)); show(page || 'start');
  };
})();
