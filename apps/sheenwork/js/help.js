/* Help: first steps, which method, reading the results, where familiar things are, keys, what to trust, and who made what. */
(function () {
  'use strict';
  const SW = globalThis.SW, ui = SW.ui, h = ui.h, H = (t) => h('h3', null, t), P = (...t) => h('p', null, ...t), table = (rows, head) => h('table', null, head && h('thead', null, h('tr', null, head.map((c) => h('th', null, c)))), h('tbody', null, rows.map((r) => h('tr', null, r.map((c) => h('td', null, c))))));
  const link = (t, url) => h('a', { href: url, target: '_blank', rel: 'noopener' }, t);
  const PAGES = {
    start: ['First steps', () => [
      P('Sheenwork works out how strongly a shape reflects radar. Work down the outline on the left, then press Solve.'),
      h('ol', null, [
        ['Geometry. ', 'Pick a built-in shape, or open an STL or STEP file. You can also drop a file on the window. Check the size it asks about: STL files don’t say what unit they use, and a wrong size gives a wrong answer.'],
        ['Material. ', 'Leave it as bare metal, or type in the layers of a coating.'],
        ['Radar. ', 'Same spot means one radar sends and listens. Separate puts the receiver somewhere else.'],
        ['Sweep. ', 'Go round the shape at one frequency, or stay put and change the frequency.'],
        ['Solver. ', 'It says which method fits your case, how long it will take and how much memory it needs.'],
        ['Solve. ', 'The plot appears below the picture. Click any point on it to see that angle or frequency, with a map of which parts reflect the most.']
      ].map(([a, b]) => h('li', null, h('b', null, a), b))),
      H('Directions'), P('Azimuth turns from X toward Y. Elevation goes up from the XY plane. At azimuth 0° and elevation 0° the radar sits out along +X, looking back at the shape. The axes are drawn in the corner of the picture.')]],
    method: ['Which method', () => [
      P('The Solver page picks for you. This is what it goes by.'),
      table([['Good for', 'Shapes many wavelengths across', 'Small shapes and low frequencies'], ['Includes', 'Direct reflection, bounces between surfaces, sharp edges', 'Everything the shape does to the wave'], ['Leaves out', 'Waves creeping round the back, waves passed from edge to edge, waves guided by a coating', 'Nothing, but the mesh has to be fine enough'], ['Weak spot', 'Faint echoes, such as nose-on and edge-on: 5 to 10 dB off is common', 'Memory grows as the fourth power of frequency'], ['Typical time', 'Seconds', 'Seconds to minutes']], ['', 'Rays', 'Full-wave']),
      H('Under five wavelengths across'), P('Use full-wave. Rays are wrong here.'), H('Five to twenty'), P('Use full-wave if it fits. Rays get the main reflections right and the faint ones roughly.'), H('Over twenty'), P('Use rays. If full-wave still fits, it is a good way to check them.'),
      H('Triangles per wavelength'), P('Ten is the usual choice for full-wave. To see whether the answer depends on the mesh, solve again with 14 and compare.')]],
    results: ['Reading the results', () => [
      H('Square meters and dBsm'), P('Radar cross-section is an area: how big a perfect scatterer would have to be to send back the same echo. dBsm is the same number on a log scale.'),
      table([['20 dBsm', '100 m²'], ['0 dBsm', '1 m²'], ['−20 dBsm', '0.01 m²'], ['−40 dBsm', '0.0001 m²']]), P('Every 10 dB is ten times. 3 dB is about double.'),
      H('HH and VV'), P('H means the wave’s electric field lies flat, V means it stands upright. The first letter is what is received and the second what was sent. Save CSV also gives HV and VH.'),
      H('Lobes'), P('Large shapes flash brightly at some angles and nearly vanish a degree away. If the Sweep page says the lobes are narrow, use a smaller step, or the plot will miss peaks.'),
      H('Reflection map'), P('Each spot shows what a patch about a wavelength wide would echo by itself. Neighbouring parts can cancel, so the map doesn’t add up to the total in dB.')]],
    coat: ['Coatings', () => [
      P('A coating is up to eight layers over metal. Layer 1 lies on the metal. The outside of the coating is the surface of your shape, so the metal underneath is that much smaller.'),
      table([['Permittivity, real', 'How strongly the material responds to the electric field. Empty space is 1.'], ['Permittivity, loss', 'The part that turns the wave into heat. Type it as a positive number.'], ['Permeability, real', 'The same for the magnetic field. 1 for anything not magnetic.'], ['Permeability, loss', 'Magnetic loss, as a positive number.']]),
      P('Data sheets often give a loss tangent instead. Multiply it by the real part to get the loss.'), H('Limits'),
      P('The values stay the same at every frequency, while real materials change. For a wide sweep, solve in pieces with the values for each.'), P('The coating is treated as flat, so a thick coating on a small or sharply curved shape is rough. Full-wave can only coat solid shapes. With rays, coated edges are a rule of thumb.')]],
    from: ['Coming from another tool', () => [
      P('The words are the ones radar engineers share. This is where common jobs live here.'),
      table([['Import CAD and set the unit', 'Open, above the picture. Geometry → Change size puts it right later.'], ['Monostatic or bistatic', 'Radar → Same spot, or Separate.'], ['Plane wave excitation', 'Radar, or Sweep when the radar itself moves.'], ['Theta and phi', 'Azimuth is phi. Elevation is 90° less theta.'], ['Theta and phi polarization', 'V lies along theta, H along phi.'], ['Method of moments, MoM', 'Solver → Full-wave.'], ['PO, SBR, PTD', 'Solver → Rays. Most bounces 1 and Edges off leaves plain physical optics.'], ['Mesh size, lambda over 10', 'Mesh or Solver → Triangles per wavelength.'], ['Impedance sheet or RAM', 'Material → Coated, from thickness and material values.'], ['Surface currents', 'Results → Reflection map. It shows what each part echoes, not the current itself.'], ['Export', 'Radar cross-section → Save CSV.'], ['Multilevel fast multipole, dielectric solids, antennas', 'Not in Sheenwork.']])]],
    keys: ['Keys and mouse', () => [table([['Turn the picture', 'Drag, or click it and use the arrow keys'], ['Zoom', 'Mouse wheel over the picture'], ['Zoom to fit', 'The button above the picture'], ['Choose an angle or frequency', 'Click the plot'], ['Accept a number', 'Enter or Tab'], ['Open a file', 'Drop it on the window'], ['Stop a solve', 'Press Stop, where Solve was'], ['Help', 'F1'], ['Close a window like this one', 'Escape']])]],
    trust: ['What to trust', () => [
      P('Sheenwork is for measuring and learning. Nobody has certified it.'), H('Checks it does for you'), P('The ', h('button', { type: 'button', class: 'link', on: { click: () => { close(); SW.app.go('checks'); } } }, 'Checks page'), ' solves more than a hundred cases again on your computer: exact spheres, plates, corners, NASA’s almond and other published shapes. It shows the error on each, misses included.'),
      P('It also warns you when a mesh is too coarse, when a shape is too small for rays, and when a solve won’t fit in memory.'), H('Checks that are yours'),
      h('ul', null, ['Is the size right? Twice the size can mean four or sixteen times the echo.', 'Does a finer mesh or a smaller step change the answer?', 'Where both methods fit, do they agree?', 'Is the shape close to the real thing? Gaps, seams, screws and inlets can matter more than the smooth skin.'].map((t) => h('li', null, t))),
      H('What it can’t do'), P('Solid plastic or glass, antennas, moving parts, ground or sea around the shape, and coatings designed for you.')]],
    about: ['About', () => [
      P(h('b', null, 'Sheenwork ' + (ui.version || '')), ', part of Millyard. Free and open source, under the MIT or Apache 2.0 license, whichever you prefer. ', link('Source code', 'https://github.com/Big-Sweat/millyard')), P('Your shapes never leave this computer. The app doesn’t go online; links open in your browser.'), H('Parts from other people'),
      table([['STEP reader', 'occt-import-js by Viktor Kovacs, with Open CASCADE Technology. LGPL 2.1. Used unmodified, as a separate file you can replace.', link('Source', 'https://github.com/kovacsv/occt-import-js')], ['Almond reference data', 'Austin RCS Benchmark Suite', link('Source', 'https://github.com/UTAustinCEMGroup/AustinCEMBenchmarks')], ['Barlow typeface', 'The Barlow Project Authors. SIL Open Font License 1.1.', ''], ['Desktop window', 'Electron and Chromium, with their licenses beside the program', link('Source', 'https://www.electronjs.org')]]), P('The license texts come with the app, in its vendor and fonts folders. Sources for every published number are on the Checks page.')]]
  };
  let close = () => {};
  ui.help = (page) => {
    close(); const was = document.activeElement, body = h('div', { class: 'help', tabindex: 0, role: 'tabpanel', 'aria-label': 'Help page' }), tabs = Object.entries(PAGES).map(([k, [t]]) => h('button', { type: 'button', role: 'tab', 'data-k': k, on: { click: () => show(k) } }, t));
    const show = (k) => { tabs.forEach((b) => { const on = b.dataset.k === k; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }); body.replaceChildren(...PAGES[k][1]()); body.scrollTop = 0; };
    const x = h('button', { class: 'btn', type: 'button', on: { click: () => close() } }, 'Close'), list = h('div', { class: 'helptabs', role: 'tablist', 'aria-label': 'Help pages', 'aria-orientation': 'vertical', on: { keydown(e) { const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (!d) return; e.preventDefault(); const b = tabs[(tabs.indexOf(document.activeElement) + d + tabs.length) % tabs.length]; b.focus(); b.click(); } } }, tabs);
    const box = h('div', { class: 'dlg wide', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Help' }, h('div', { class: 'head' }, h('h2', null, 'Help'), x), h('div', { class: 'helpbox' }, list, body));
    const veil = h('div', { class: 'veil', on: { click(e) { if (e.target === veil) close(); }, keydown(e) { if (e.key === 'Escape') close(); if (e.key === 'Tab') { const f = [...box.querySelectorAll('button,a,[tabindex="0"]')].filter((q) => q.tabIndex >= 0), a = f[0], z = f[f.length - 1]; if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); } } } } }, box);
    close = () => { veil.remove(); close = () => {}; if (was && was.focus) was.focus(); }; document.body.append(veil); show(page || 'start'); tabs.find((b) => b.tabIndex === 0).focus();
  };
  ui.helpPages = Object.keys(PAGES); addEventListener('keydown', (e) => { if (e.key === 'F1') { e.preventDefault(); if (!document.querySelector('.veil')) ui.help(); } });
  fetch('system.json').then((r) => r.json()).then((m) => { ui.version = m.version || ''; }).catch(() => {});
})();
