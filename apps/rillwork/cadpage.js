/* Rillwork CAD panel: open a part, look at its faces and name them, set units, scale and direction, choose where the fluid is and how fine
   the cells are, then build the mesh. Page only; the work is done by cad.js in the worker. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {}),
    cad = MR.cad;
  if (!cad) return;
  const FILES = ['step', 'stp', 'iges', 'igs', 'brep', 'stl', 'obj', '3mf'],
    ACCEPT = FILES.map(x => '.' + x).join(','),
    REGION = ['flow', 'point', 'up', 'down', 'side', 'dir', 'upAxis', 'floor', 'gap', 'half'],
    SIZING = ['finer', 'edges'],
    SPLIT = [
      ['face', 'Sharp edges'],
      ['cad', 'CAD faces'],
      ['part', 'Whole bodies'],
    ];
  let app, h, box; // the app, its element maker, and our place in the panel
  const job = { parts: [], cur: null, face: null, params: null, est: null, notes: null, busy: '', error: '', built: null, ask: 0 };
  const defaults = () => Object.fromEntries(cad.template.params.map(q => [q.k, q.val])),
    part = () => job.parts.find(p => p.id === job.cur) || job.parts[0],
    types = () => ((MR.schema && MR.schema.bcTypes) || [['wall', 'Wall']]).filter(t => !/axis|far-field/.test(t[0]));

  /* ---------- the part in the viewer, in place of the mesh ---------- */
  const stage = {
    on: false,
    async show(keep) {
      const V = app.viewer;
      if (!V || V.ok === false || !job.parts.length) return;
      const geo = await app.call('cad.show', {});
      if (!box) return; // the panel was closed meanwhile
      if (!this.on) {
        this.on = true;
        this.opts = V.opts;
        V.opts = { ...V.opts, onPick: p => pick(p), onMenu: null };
        for (const id of [...V.layers.keys()]) V.setLayer(id, null);
        V.setLayer = () => {}; // results that arrive now belong to the mesh, not to the part
        app.tab('graphics');
      }
      V.setGeo(geo, { keepView: keep });
      V.set({ zones: Object.fromEntries(geo.zones.map(z => [z.name, true])), mesh: false, outline: true });
      const f = part() && part().faces[job.face];
      V.highlight(f ? f.name : null);
    },
    // back to the mesh; redraw is false when the app has just put a new mesh in the viewer itself
    hide(redraw = true) {
      const V = app.viewer;
      if (!this.on) return;
      this.on = false;
      V.opts = this.opts;
      delete V.setLayer;
      if (!redraw) return;
      V.highlight(null);
      V.setGeo(app.geo);
      app.view({ field: app.viewState.field });
    },
  };
  async function pick(p) {
    if (!p.zone || !p.point) return select(null);
    const at = await app.call('cad.at', { point: p.point });
    if (at) select(at.id, at.face, true);
  }
  function select(id, face, scroll) {
    if (id) job.cur = id;
    job.face = id ? face : null;
    draw();
    const f = id && part().faces[face];
    if (app.viewer && stage.on) app.viewer.highlight(f ? f.name : null);
    const row = scroll && box && box.querySelector('[data-face="' + face + '"]');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  /* ---------- actions ---------- */
  // run something slow: say what is going on, then show the outcome or the reason it failed
  async function work(text, fn) {
    job.busy = text;
    job.error = '';
    draw();
    try {
      return await fn();
    } catch (e) {
      job.error = e.message;
      app.log(e.message, 'err');
    } finally {
      job.busy = '';
      draw();
    }
  }
  const tell = t => {
    job.busy = t + '…';
    draw();
  };
  function took(cards) {
    job.parts = cards;
    if (!part() || part().id !== job.cur) {
      job.cur = cards.length ? cards[0].id : null;
      job.face = null;
    }
    job.notes = null;
    estimate();
  }
  async function open(file, more) {
    const ext = (/\.([a-z0-9]+)$/i.exec(file.name) || [])[1] || '';
    return work('Reading ' + file.name + '…', async () => {
      const data = await file.arrayBuffer();
      let c;
      if (cad.isStep(file.name)) {
        const raw = await cad.readStep(file.name, data, { tell });
        tell('Looking for faces');
        c = await app.call('cad.open', { raw, fresh: !more });
      } else c = await app.call('cad.open', { name: file.name, data, fresh: !more });
      job.cur = c.id;
      job.face = null;
      job.built = null;
      if (!more) {
        job.params = { ...defaults(), ...guess(c) };
        job.wrapSize = job.wrapGap = 0;
        job.fresh = true;
      }
      took(await app.call('cad.list'));
      app.log(`Opened ${file.name} (${ext.toUpperCase()}): ${c.report.says.join(' ')}`, c.report.warn ? 'warn' : 'ok');
      await stage.show(more);
    });
  }
  // a first idea of the region: a part with several flat ends named as openings is the fluid itself
  function guess(c) {
    const io = c.faces.some(f => /inlet/.test(f.type)) && c.faces.some(f => /outlet/.test(f.type));
    return io ? { flow: 'inside', levels: 1 } : {};
  }
  const sample = q =>
    work('Making the part…', async () => {
      const c = await app.call('cad.make', { make: q.id, fresh: true });
      job.cur = c.id;
      job.face = null;
      job.built = null;
      job.fresh = true;
      job.params = { ...defaults(), flow: q.flow, ...(q.flow === 'external' ? { floor: 'yes' } : { cells: 44, levels: 1 }) };
      took(await app.call('cad.list'));
      await stage.show();
    });
  const change = (o, keep) =>
    work('Updating the part…', async () => {
      await app.call('cad.set', { part: part().id, ...o });
      job.face = null;
      took(await app.call('cad.list'));
      await stage.show(keep);
    });
  // an open skin, such as a pipe drawn without its ends, turned into a closed fluid volume
  const cap = () =>
    work('Closing openings…', async () => {
      const c = await app.call('cad.cap', { part: part().id });
      app.log(
        `Closed ${c.capped} flat ${c.capped === 1 ? 'opening' : 'openings'}${c.uncapped ? `; ${c.uncapped} more are not flat and stay open` : ''}. Each is now a face that can be an inlet or an outlet.`,
        'ok',
      );
      job.params = { ...job.params, flow: 'inside', levels: Math.min(+job.params.levels || 1, 2) };
      took(await app.call('cad.list'));
      await stage.show(true);
    });
  // a torn, open or overlapping model gets one sealed skin
  const wrap = undo => {
    job.wrapping = !undo; // so that the steps are shown
    if (!undo) sign('Wrapping the part…');
    return work(undo ? 'Going back to the original…' : 'Wrapping the part…', async () => {
      const longest = Math.max(
        ...[0, 1, 2].map(d => Math.max(...job.parts.map(p => p.bounds.hi[d])) - Math.min(...job.parts.map(p => p.bounds.lo[d]))),
      );
      await app.call('cad.wrap', undo ? { undo } : { size: job.wrapSize || longest / 200, gap: job.wrapGap || 0 });
      job.cur = null;
      took(await app.call('cad.list'));
      const p = part();
      if (!undo)
        app.log(
          `Wrapped in one skin of ${p.report.triangles.toLocaleString('en-US')} triangles, ${p.report.shells} ${p.report.shells === 1 ? 'piece' : 'pieces'}, step ${long(p.wrapped.size).text} ${long(1).unit}. Gaps up to ${long(p.wrapped.gap).text} ${long(1).unit} are closed.`,
          'ok',
        );
      await stage.show();
    }).finally(() => {
      job.wrapping = false;
      sign('');
      draw();
    });
  };
  const name = (face, o) =>
    work('', async () => {
      await app.call('cad.name', { names: [{ id: part().id, face, ...o }] });
      took(await app.call('cad.list'));
      if (stage.on) await stage.show(true);
    });
  const close = id =>
    work('', async () => {
      await app.call('cad.close', { part: id });
      took(job.parts.length > 1 ? await app.call('cad.list') : []);
      if (job.parts.length) await stage.show();
      else stage.hide();
    });
  let wait = 0;
  function estimate() {
    clearTimeout(wait);
    job.est = null;
    if (!job.parts.length) return;
    wait = setTimeout(async () => {
      const n = ++job.ask,
        r = await app.call('cad.estimate', { params: job.params }).catch(e => ({ error: e.message }));
      if (n !== job.ask) return;
      job.est = r;
      draw();
    }, 350);
  }
  // the app's own sign of work over the view, so that something is seen to happen from the first moment
  const sign = text => {
    const b = document.getElementById('busy'),
      t = b && b.querySelector('span');
    if (!t) return;
    b.hidden = !text;
    if (text) t.textContent = text;
  };
  const step = m => {
    if (!job.building && !job.wrapping) return;
    job.busy = m.text + '…';
    sign(job.busy);
    const now = document.getElementById('cad-step');
    if (now) now.textContent = job.busy;
  };
  async function build() {
    clearTimeout(wait);
    job.building = true;
    sign('Preparing the part…');
    await work('Preparing the part…', async () => {
      const p = job.parts[0],
        extra = job.parts.length === 1 && p.make ? { make: p.make } : await app.call('cad.pack', {}),
        g = await app.mesh('cad', { ...job.params }, extra);
      if (app.recipe) delete app.recipe.sketch; // the app keeps extra data under both names; one copy is enough
      // types chosen here win over what a boundary of the same name had before
      for (const z of g.zones)
        for (const q of job.parts)
          for (const f of q.faces)
            if (f.name === z.name && app.setup.bc[z.name] && app.setup.bc[z.name].type !== f.type) app.set('bc.' + z.name + '.type', f.type);
      const r = await app.call('cad.notes');
      job.notes = r ? r.notes : null;
      // easy to miss among the notes, and it changes what the drag means
      for (const q of (r && r.notes) || []) if (/no wall layers on this mesh/.test(q)) app.log(q, 'warn');
      job.built = g.nc;
      job.face = null;
      const look = { mesh: true }; // show the cells that were just made
      if (job.fresh) {
        // another part is another case: its own name, and colours that start over
        const e = document.getElementById('case-name');
        if (e) {
          e.value = (p.make ? cad.samples.find(q => q.id === p.make).name : (p.file || p.name).replace(/\.[^.]+$/, '')) || 'CAD part';
          e.dispatchEvent(new Event('change'));
        }
        Object.assign(look, { field: 'velocity-magnitude', range: null, map: 'classic', bands: 20, log: false });
        job.fresh = false;
      }
      app.view(look);
      if (app.viewer && job.params.flow === 'external') {
        const lo = [0, 1, 2].map(d => Math.min(...job.parts.map(q => q.bounds.lo[d]))),
          hi = [0, 1, 2].map(d => Math.max(...job.parts.map(q => q.bounds.hi[d]))),
          m = 0.25 * Math.max(...hi.map((v, d) => v - lo[d]));
        app.viewer.fit({ lo: lo.map(v => v - m), hi: hi.map(v => v + m) });
      }
    });
    job.building = false;
    sign('');
    draw();
  }
  async function put(k, v) {
    job.params = { ...job.params, [k]: v };
    estimate();
    draw();
  }

  /* ---------- the panel ---------- */
  const section = (id, title, ...kids) => h('section', { 'data-sec': id }, title ? h('h3', { tabindex: '-1' }, title) : '', ...kids),
    row = (id, label, control, help, unit) =>
      h(
        'div.row',
        {},
        h('label', { for: id }, label),
        h('div.ctl', {}, control, unit ? h('span.unit', {}, unit) : ''),
        help ? h('div.help', {}, help) : '',
      ),
    pickList = (id, options, value, set, label) => {
      const s = h(
        'select.in',
        { id, 'aria-label': label, onchange: e => set(e.target.value) },
        ...options.map(o => (Array.isArray(o) ? h('option', { value: o[0] }, o[1]) : h('option', { value: o }, o))),
      );
      s.value = value;
      return s;
    },
    number = (id, value, set, unit) =>
      h('input.in', {
        id,
        value: unit ? app.show(value, unit, 6).text : String(value),
        autocomplete: 'off',
        inputmode: 'decimal',
        onchange: e => {
          const v = unit ? app.parse(e.target.value, unit) : e.target.value.trim() === '' ? NaN : +e.target.value;
          e.target.setAttribute('aria-invalid', String(!(v !== null && isFinite(v))));
          if (v !== null && isFinite(v)) set(v);
        },
      });
  const long = v => app.show(v, 'm', 4),
    size = p => p.report.size.map(v => long(v).text).join(' × ') + ' ' + long(1).unit;
  function choose(more) {
    const f = h('input', { type: 'file', accept: ACCEPT });
    f.onchange = () => f.files[0] && open(f.files[0], more);
    f.click();
  }
  function param(k) {
    const q = cad.template.params.find(q => q.k === k),
      v = job.params[k],
      id = 'cad-' + k;
    if (q.show && !q.show(job.params)) return '';
    if (q.opts)
      return row(
        id,
        q.label,
        pickList(id, q.opts, String(v), x => put(k, x)),
        q.help,
      );
    if (q.text)
      return row(
        id,
        q.label,
        h('input.in', { id, value: v, autocomplete: 'off', placeholder: 'automatic', onchange: e => put(k, e.target.value.trim()) }),
        q.help,
      );
    const m = q.unit === 'm';
    return row(
      id,
      q.label,
      number(id, v, x => put(k, x), m ? 'm' : ''),
      q.help,
      m ? long(1).unit : q.unit,
    );
  }
  function partCard(p) {
    const many = job.parts.length > 1;
    return h(
      'div.item',
      { style: many && p === part() ? 'border-color:var(--river)' : null },
      h(
        many ? 'button.t' : 'span.t',
        many
          ? { style: 'border:0;background:none;text-align:start;padding:0', 'aria-pressed': String(p === part()), onclick: () => select(p.id, null) }
          : {},
        p.file || p.name,
        h('small', {}, `${size(p)}, ${p.faces.length} ${p.faces.length === 1 ? 'face' : 'faces'}`),
      ),
      h('button.icon', { 'aria-label': 'Close ' + (p.file || p.name), title: 'Close this part', onclick: () => close(p.id) }, app.icon('close')),
    );
  }
  function faceRow(p, f, i) {
    const on = job.face === i;
    return h(
      'div',
      {
        'data-face': i,
        style: `display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:4px;margin:3px -5px;padding:3px 5px;border-radius:6px;${on ? 'background:color-mix(in srgb,var(--river) 16%,transparent)' : ''}`,
        onfocusin: () => {
          if (job.face === i && part() === p) return;
          job.cur = p.id;
          job.face = i;
          if (stage.on) app.viewer.highlight(f.name);
          for (const e of box.querySelectorAll('[data-face]'))
            e.style.background = e.dataset.face === String(i) ? 'color-mix(in srgb,var(--river) 16%,transparent)' : '';
        },
      },
      h('input.in', {
        id: `cad-n${i}`,
        value: f.name,
        autocomplete: 'off',
        'aria-label': 'Name of face ' + (i + 1),
        onchange: e => e.target.value.trim() && name(i, { name: e.target.value }),
      }),
      pickList(`cad-t${i}`, types(), f.type, t => name(i, { type: t }), 'Type of ' + f.name),
    );
  }
  const TURN = { x: [1, 0, 0, 0, 0, -1, 0, 1, 0], y: [0, 0, 1, 0, 1, 0, -1, 0, 0], z: [0, -1, 0, 1, 0, 0, 0, 0, 1] },
    times = (a, b) => a.map((_, i) => [0, 1, 2].reduce((s, k) => s + a[3 * ((i / 3) | 0) + k] * b[3 * k + (i % 3)], 0));
  function body() {
    const p = part(),
      off = !!job.busy;
    if (!p)
      return [
        section(
          'part',
          '',
          h('p.lead', {}, 'Open a part to see its faces, name them, and mesh the flow around it or inside it.'),
          h('div.btns', {}, h('button.btn.main', { disabled: off, onclick: () => choose() }, 'Open a part…')),
          h('p.note', {}, 'Reads STEP, IGES, BREP, STL, OBJ and 3MF. SolidWorks, Fusion, Inventor and others can export STEP.'),
          h('h3', {}, 'No file at hand?'),
          h('div.btns', {}, ...cad.samples.map(q => h('button.btn', { disabled: off, onclick: () => sample(q) }, q.name))),
        ),
      ];
    const e = job.est,
      says = p.report.says.slice(1),
      units = Object.keys(cad.units).map(u => [
        u,
        { m: 'meters', cm: 'centimeters', mm: 'millimeters', um: 'micrometers', in: 'inches', ft: 'feet' }[u] || u,
      ]);
    return [
      section(
        'part',
        '',
        ...job.parts.map(partCard),
        p.report.warn
          ? h(
              'p.issue',
              { role: 'alert' },
              p.report.warn,
              h(
                'div.btns',
                {},
                h('button.btn', { disabled: off, onclick: cap }, 'Close flat openings'),
                h('button.btn', { disabled: off, onclick: () => wrap() }, 'Wrap the part'),
              ),
            )
          : '',
        h('p.note', {}, `${p.report.triangles.toLocaleString('en-US')} triangles. ${says.filter(t => t !== p.report.warn).join(' ')}`),
        h(
          'div.btns',
          {},
          h('button.btn', { disabled: off, onclick: () => choose() }, 'Open another file…'),
          h('button.btn', { disabled: off, title: 'Overlapping bodies are joined into one', onclick: () => choose(true) }, 'Add a part…'),
        ),
      ),
      wrapping(p, off),
      section(
        'place',
        'Units, scale and direction',
        p.unitKnown
          ? h('p.note', {}, `Units come from the file. The part is ${size(p)}.`)
          : row(
              'cad-unit',
              'File is in',
              pickList('cad-unit', units, p.place.unit, u => change({ unit: u })),
              `The part is now ${size(p)}.`,
            ),
        row(
          'cad-scale',
          'Scale by',
          number('cad-scale', p.place.scale, v => (v > 0 ? change({ scale: v }) : 0)),
        ),
        h(
          'div.row',
          {},
          h('span.lab', {}, 'Turn 90° about'),
          h(
            'div.ctl',
            {},
            h(
              'div.seg',
              { role: 'group', 'aria-label': 'Turn the part by 90 degrees', style: 'flex:1' },
              ...['x', 'y', 'z'].map(a => h('button', { onclick: () => change({ rot: times(TURN[a], p.place.rot).map(v => v + 0) }) }, a)),
            ),
          ),
          p.place.rot.some((v, i) => v !== (i % 4 ? 0 : 1))
            ? h('div.help', {}, h('button.btn', { onclick: () => change({ rot: [1, 0, 0, 0, 1, 0, 0, 0, 1] }) }, 'Back to how the file has it'))
            : '',
        ),
      ),
      section(
        'faces',
        'Faces',
        row(
          'cad-by',
          'Split at',
          pickList(
            'cad-by',
            SPLIT.filter(o => o[0] !== 'cad' || p.hasCad),
            p.how.by,
            v => change({ by: v }, true),
          ),
        ),
        p.how.by === 'face'
          ? row(
              'cad-angle',
              'Feature angle',
              number('cad-angle', p.how.angle, v => (v > 0 && v < 180 ? change({ angle: v }, true) : 0)),
              '',
              '°',
            )
          : '',
        h('p.note', {}, 'Every name becomes a boundary; faces with the same name become one. Click a face in the view to find it here.'),
        h(
          'div',
          { style: 'max-height:340px;overflow:auto;padding:0 5px;margin:0 -5px' },
          ...p.faces.map((f, i) => (f.hidden ? '' : faceRow(p, f, i))),
        ),
        p.faces.some(f => f.hidden) ? h('p.note', {}, `${p.faces.filter(f => f.hidden).length} more lie inside other bodies and are left out.`) : '',
      ),
      section('region', 'Fluid', ...REGION.map(param)),
      sizing(e),
      section(
        'cells',
        'Cells',
        ...cad.template.params.filter(q => !REGION.includes(q.k) && !SIZING.includes(q.k)).map(q => param(q.k)),
        h(
          'p.note',
          { id: 'cad-est', 'aria-live': 'polite' },
          !e
            ? 'Counting cells…'
            : e.error
              ? ''
              : `About ${(+e.cells.toPrecision(2)).toLocaleString('en-US')} cells, ${long(e.size).text} ${long(e.size).unit} at the surface.${e.over ? ' That is over the limit set above.' : ''}`,
        ),
        e && e.error ? h('p.issue', { role: 'alert' }, e.error) : '',
        inlets(),
      ),
      h(
        'div.btns',
        {},
        h(
          'button.btn.main',
          { id: 'cad-build', disabled: off || !!(e && e.error), onclick: build },
          job.building ? 'Building…' : job.built ? 'Rebuild the mesh' : 'Build the mesh',
        ),
        job.building ? h('p.note', { id: 'cad-step', role: 'status', style: 'flex-basis:100%' }, job.busy) : '',
        job.built && app.viewer
          ? h(
              'button.btn',
              { disabled: off, onclick: () => (stage.on ? (stage.hide(), draw()) : stage.show().then(draw)) },
              stage.on ? 'Show the mesh' : 'Show the part',
            )
          : '',
      ),
      job.notes ? h('p.note', {}, job.notes.join(' ')) : '',
    ];
  }
  // names that several faces share, with a * for what differs: wing-top and wing-tip-2 make wing*
  function groups(names) {
    const n = new Map(),
      add = q => n.set(q, (n.get(q) || 0) + 1);
    for (const q of names) {
      const a = q.replace(/[-_ ]?\d+$/, ''),
        b = q.split(/[-_ ]/)[0];
      for (const x of new Set([a, b])) if (x) add(x);
    }
    return [...n].filter(([, c]) => c > 1).map(([q]) => q + '*');
  }
  // one line for every face or group that gets smaller cells
  function sizing(e) {
    let L = [];
    try {
      L = cad.sizing(job.params.finer);
    } catch (err) {
      L = [];
    }
    const names = [...new Set(job.parts.flatMap(p => p.faces.filter(f => !f.hidden).map(f => f.name)))],
      all = [...groups(names), ...names],
      put2 = q => put('finer', q.map(([k, n]) => k + ':' + n).join(', ')),
      size = n => (e && e.size ? `, ${long(e.size / 2 ** n).text} ${long(1).unit}` : '');
    return section(
      'sizing',
      'Local Sizing',
      h(
        'p.note',
        {},
        'Smaller cells on some faces. The size changes step by step around them. Where two lines name the same face, the lower one counts.',
      ),
      ...L.map(([k, n], i) =>
        h(
          'div.row',
          { 'data-size': i },
          pickList(
            'cad-size-face-' + i,
            (all.includes(k) ? all : [k, ...all]).map(q => [q, q.endsWith('*') ? q.slice(0, -1) + ' (all)' : q]),
            k,
            v => put2(L.map((q, j) => (j === i ? [v, q[1]] : q))),
            'Face or group',
          ),
          h(
            'div.ctl',
            {},
            pickList(
              'cad-size-' + i,
              ['Surface size', 'Half', 'A quarter', 'An eighth'].map((t, j) => [String(j), t + size(j)]),
              String(n),
              v => put2(L.map((q, j) => (j === i ? [q[0], +v] : q))),
              'Cell size on ' + k,
            ),
            h('button.btn', { 'aria-label': 'Remove the line for ' + k, onclick: () => put2(L.filter((_, j) => j !== i)) }, 'Remove'),
          ),
        ),
      ),
      h(
        'div.btns',
        {},
        h(
          'button.btn',
          { id: 'cad-size-add', disabled: !all.length, onclick: () => put2([...L, [all.find(q => !L.some(x => x[0] === q)) || all[0], 1]]) },
          'Add a Line',
        ),
      ),
      param('edges'),
    );
  }
  function wrapping(p, off) {
    const L = Math.max(...p.report.size);
    if (p.wrapped)
      return section(
        'wrap',
        'Wrap',
        h(
          'p.note',
          {},
          `Wrapped with a step of ${long(p.wrapped.size).text} ${long(1).unit}; gaps up to ${long(p.wrapped.gap).text} ${long(1).unit} are closed, and nothing inside counts. Edges are rounded to about one step.`,
        ),
        p.canUnwrap ? h('div.btns', {}, h('button.btn', { disabled: off, onclick: () => wrap(true) }, 'Back to the original')) : '',
      );
    return section(
      'wrap',
      'Wrap',
      h(
        'p.note',
        {},
        'For a model that is torn, open, or made of many overlapping pieces: lays one sealed skin round it. Set units and direction first.',
      ),
      row(
        'cad-wrap',
        'Wrap size',
        number('cad-wrap', job.wrapSize || +(L / 200).toPrecision(2), v => (v > 0 ? ((job.wrapSize = v), draw()) : 0), 'm'),
        'Detail that is kept. Half the surface cell size is a good choice.',
        long(1).unit,
      ),
      row(
        'cad-wrapgap',
        'Close gaps up to',
        number('cad-wrapgap', job.wrapGap || 2 * (job.wrapSize || +(L / 200).toPrecision(2)), v => (v > 0 ? ((job.wrapGap = v), draw()) : 0), 'm'),
        'At least twice the wrap size. Raise it if the result comes out hollow.',
        long(1).unit,
      ),
      h('div.btns', {}, h('button.btn', { id: 'cad-dowrap', disabled: off, onclick: () => wrap() }, 'Wrap the part')),
    );
  }
  // flow inside a part needs a way in and a way out
  function inlets() {
    if (job.params.flow !== 'inside') return '';
    const F = job.parts.flatMap(p => p.faces),
      ins = F.some(f => /inlet/.test(f.type)),
      outs = F.some(f => /outlet|outflow/.test(f.type));
    return ins && outs
      ? ''
      : h(
          'p.issue',
          { role: 'alert' },
          `No face is ${ins ? 'an outlet' : outs ? 'an inlet' : 'an inlet or an outlet'} yet. Choose its type under Faces.`,
        );
  }
  function draw() {
    if (!box) return;
    const act = document.activeElement,
      id = act && box.contains(act) ? act.id : '',
      list = box.querySelector('[data-face]'),
      top = list ? list.parentNode.scrollTop : 0;
    box.replaceChildren(
      ...[job.error ? h('p.issue', { role: 'alert' }, job.error) : '', job.busy ? h('p.note', { role: 'status' }, job.busy) : '', ...body()]
        .flat(9)
        .filter(Boolean),
    );
    const now = box.querySelector('[data-face]');
    if (now) now.parentNode.scrollTop = top;
    const back = id && document.getElementById(id);
    if (back) back.focus({ preventScroll: true });
  }
  // settings changed elsewhere, such as by mesh-part in the console, show up here too
  const follow = () => {
    const r = app.recipe;
    if (!r || r.template !== 'cad' || !r.params || !job.parts.length) return;
    const now = JSON.stringify(r.params);
    if (now === job.seen) return;
    job.seen = now;
    job.params = { ...defaults(), ...r.params };
    estimate();
  };
  const onMesh = () => {
    follow();
    if (stage.on) stage.hide(false);
    if (app.viewer) app.viewer.highlight(null);
    job.built = app.recipe && app.recipe.template === 'cad' ? app.geo.nc : null;
    draw();
  };
  // a case that was opened with a part in it: put the part back in the list
  async function resume() {
    const r = app.recipe;
    if (!r || r.template !== 'cad' || !r.extra || !(r.extra.parts || r.extra.make)) return;
    if (job.parts.length && job.built) return;
    await work('Reading the part of this case…', async () => {
      await app.call('cad.load', r.extra);
      job.params = { ...defaults(), ...r.params };
      job.built = app.geo.nc;
      took(await app.call('cad.list'));
    });
  }
  const panel = {
    id: 'cad',
    panel: { group: 'mesh', title: 'CAD part', alias: ['STEP', 'STL', 'IGES', 'import geometry', 'geometry import'] },
    mount(el, a) {
      app = a;
      h = app.h;
      box = el;
      if (!job.params) job.params = defaults();
      if (job.built) follow();
      app.on('mesh', onMesh);
      app.on('cad', step);
      el.addEventListener('dragover', e => e.preventDefault());
      el.addEventListener('drop', e => {
        const f = e.dataTransfer && e.dataTransfer.files[0];
        if (!f || !FILES.includes(f.name.split('.').pop().toLowerCase())) return;
        e.preventDefault();
        e.stopPropagation();
        open(f);
      });
      draw();
      resume().then(() => job.parts.length && !job.built && box && stage.show());
    },
    unmount() {
      app.off('mesh', onMesh);
      app.off('cad', step);
      stage.hide();
      box = null;
    },
  };
  (MR.pageExt = MR.pageExt || []).push(panel);
  // File > Open and files dropped on the window
  MR.openers = MR.openers || {};
  for (const x of FILES)
    MR.openers[x] = f => {
      MR.app.select('ext:cad');
      return open(f);
    };
})(typeof globalThis !== 'undefined' ? globalThis : self);
