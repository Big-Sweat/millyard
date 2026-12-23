/* Rillwork page: outline, settings, viewer controls, charts, console, search and files.
   The engine runs in a worker (worker.js); what appears in the panels comes from schema.js and the add-ons. Sections:
   1 helpers  2 loading  3 engine link  4 case and settings  5 log and commands  6 charts  7 view, color scale and mouse
   8 outline  9 panels  10 mesh and sketch panels  11 result panels  12 search  13 menus, sheets, files  14 start
   Names on screen (entries, settings, buttons, choices) are in Title Case; help, notes and messages are plain sentences. */
(function () {
  'use strict';
  const MR = (globalThis.MR = globalThis.MR || {}),
    desk = MR.desk || null; // the desktop program (desktop/page/shell.js); null on the web, where every line that asks for it does nothing

  /* ================= 1 helpers ================= */
  const $ = s => document.querySelector(s),
    $$ = s => [...document.querySelectorAll(s)];
  // h('button.btn.main', {onclick}, 'Text'): text always goes in as text, never as markup
  function h(tag, props, ...kids) {
    const [t, ...cls] = tag.split('.'),
      e = document.createElement(t || 'div');
    if (cls.length) e.className = cls.join(' ');
    for (const k in props || {}) {
      const v = props[k];
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'value' && t === 'input') e.defaultValue = e.value = v; // what the box started with, so clearing it counts as a change
      else if (['value', 'checked', 'disabled', 'selected'].includes(k)) e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    e.append(...kids.flat(9).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
    return e;
  }
  const PATHS = {
    play: '<path d="M5 3.2v9.600l8-4.800z" fill="currentColor" stroke="none"/>',
    stop: '<rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" stroke="none"/>',
    close: '<path d="m4 4 8 8M12 4l-8 8"/>',
    plus: '<path d="M8 3.500v9M3.500 8h9"/>',
    trash: '<path d="M3.500 4.500h9M6.500 4.500V3h3v1.500M4.500 4.500l.6 8.500h5.800l.6-8.500"/>',
    copy: '<rect x="5.500" y="5.500" width="7.500" height="7.500" rx="1.200"/><path d="M10.500 3.500v-.5H3v7.500h.5"/>',
    fit: '<path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3"/>',
    grid: '<path d="M2.500 2.500h11v11h-11zM2.500 6.200h11M2.500 9.800h11M6.200 2.500v11M9.800 2.500v11"/>',
    camera: '<rect x="2" y="4.500" width="12" height="8.500" rx="1.500"/><circle cx="8" cy="8.700" r="2.400"/><path d="M5.800 4.500 6.600 3h2.800l.8 1.500"/>',
    names: '<path d="M2.500 4.500h6l5 3.500-5 3.500h-6zM5 8h2.500"/>',
    arrows: '<path d="M2.500 11.500 8 9M8 9l-2.200-.2M8 9 6.700 10.800M7 5.500 13.500 4M13.500 4l-2.200-.4M13.500 4 12 5.600"/>',
    lines: '<path d="M2 5c3-2 5 2 8 .500 1.500-.8 2.500-1 4-.5M2 11c3-2 5 2 8 .500 1.500-.8 2.500-1 4-.5"/>',
    inlet: '<path d="M2 8h8M7 5l3 3-3 3M13 3v10"/>',
    outlet: '<path d="M3 3v10M6 8h8M11 5l3 3-3 3"/>',
    wall: '<path d="M5 2.500v11M5 4 2 7M5 7.500l-3 3M5 11l-2.500 2.500"/>',
    symmetry: '<path d="M8 2v2.500M8 6.700v2.600M8 11.500V14M5 6 2.500 8 5 10M11 6l2.500 2L11 10"/>',
    axis: '<path d="M2 8h3.500M7.500 8h1M10.500 8H14"/>',
    far: '<circle cx="8" cy="8" r="5.500" stroke-dasharray="2.200 2.200"/>',
    box: '<path d="M3 5.500 8 3l5 2.500v5L8 13l-5-2.500zM3 5.500 8 8l5-2.500M8 8v5"/>',
    target: '<circle cx="8" cy="8" r="4.500"/><path d="M8 1.500v4M8 10.500v4M1.500 8h4M10.500 8h4"/>',
    undo: '<path d="M6 3.500 3 6.500l3 3M3 6.500h6.500a3 3 0 0 1 0 6H7"/>',
    redo: '<path d="m10 3.500 3 3-3 3M13 6.500H6.500a3 3 0 0 0 0 6H9"/>',
    open: '<path d="m6 4 4 4-4 4"/>',
    dots: '<path d="M4 8h.01M8 8h.01M12 8h.01" stroke-width="2.400"/>',
    help: '<circle cx="8" cy="8" r="5.800"/><path d="M6.300 6.300c.1-1.100.8-1.700 1.800-1.700s1.700.6 1.700 1.500c0 1.300-1.700 1.300-1.700 2.700M8.100 11.100h.01"/>',
    contour: '<path d="M2.500 11c1-5 4-7.500 7-7.500s4.300 2.300 3.500 5-3 4.500-6 4.500-5-.5-4.500-2zM5.500 10c.6-2.600 2-4 3.700-4s2.200 1.200 1.700 2.500-1.500 2.200-3.200 2.200-2.400 0-2.200-.7z"/>',
    plane: '<path d="m2.500 10 4-6h7l-4 6zM2.500 12.800h7l1.300-2"/>',
    line: '<path d="M4 12 12 4"/><circle cx="3.300" cy="12.700" r="1.200"/><circle cx="12.700" cy="3.300" r="1.200"/>',
    split: '<path d="M2.500 3.500h11v9h-11zM8 3.500v9M9.800 10l1.200-3 1 2"/>',
    wide: '<path d="M2.500 3.500h11v9h-11zM6 3.500v9M8.500 8h3M10 6.500 11.500 8 10 9.500"/>'
  };
  function icon(name) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', 'i');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = PATHS[name] || '';
    return s;
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v)),
    sleep = ms => new Promise(r => setTimeout(r, ms)),
    clone = o => JSON.parse(JSON.stringify(o)),
    esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]),
    later = (fn, ms) => {
      let t = 0;
      const f = (...a) => {
        clearTimeout(t);
        t = setTimeout(() => ((t = 0), fn(...a)), ms);
      };
      f.now = (...a) => (clearTimeout(t), (t = 0), fn(...a));
      f.waiting = () => !!t;
      return f;
    };
  // short, honest numbers: four significant digits, powers of ten only when needed
  function fmt(v, n = 4) {
    if (v === null || v === undefined || v === '') return '';
    v = +v;
    if (!isFinite(v)) return '–';
    if (v === 0) return '0';
    const a = Math.abs(v);
    if (a >= 1e6 || a < 1e-3) return v.toExponential(n - 1).replace(/\.?0+e/, 'e').replace('e+', 'e');
    return String(+v.toPrecision(n));
  }
  // all numbers with a unit pass through here; units.js converts for display, settings stay in SI
  const U = {
    // rounded text for readouts
    show(v, unit, n) {
      if (MR.units && unit && isFinite(v)) return MR.units.show(+v, unit, { digits: n || 4 });
      return { text: fmt(v, n), unit: unit || '' };
    },
    // full precision for boxes people edit
    edit(v, unit) {
      if (v === undefined || v === null || v === '') return { text: '', unit: U.label(unit) };
      if (MR.units && unit) return MR.units.edit(typeof v === 'number' ? +v.toPrecision(8) : v, unit);
      return { text: isNum(v) ? fmt(+v, 9) : String(v), unit: unit || '' };
    },
    // {ok, value | expr, note?} or {ok:false, error}
    read(text, unit, o = {}) {
      if (MR.units) return MR.units.read(text, unit || '', { rho: A.setup && A.setup.material.rho, ...o });
      text = String(text).trim().replace(/,(?=\d{3}\b)/g, '');
      if (unit && text.endsWith(unit) && isNum(text.slice(0, -unit.length))) text = text.slice(0, -unit.length).trim();
      if (text !== '' && isFinite(+text)) return { ok: true, value: +text };
      if (o.expr && text) return { ok: true, expr: text };
      return { ok: false, error: text ? `"${text}" is not a number.` : 'Type a number.' };
    },
    parse(text, unit) {
      const r = U.read(text, unit);
      return r.ok && r.value !== undefined ? r.value : null;
    },
    label: unit => (MR.units && unit ? MR.units.label(unit) : unit || ''),
    to: unit => (MR.units && unit ? MR.units.display(unit).to : v => v),
    text(v, unit, n) {
      const r = U.show(v, unit, n);
      return r.text + (r.unit ? ' ' + r.unit : '');
    }
  };
  const isNum = v => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && isFinite(+v));
  const plural = (n, one, many) => n.toLocaleString('en-US') + ' ' + (n === 1 ? one : many || one + 's');
  // resolved colors for canvas drawing; custom properties alone come back unresolved
  const ink = (() => {
    let probe,
      cache = {};
    const f = name => {
      if (cache[name]) return cache[name];
      if (!probe) document.body.append((probe = h('i', { hidden: true })));
      probe.style.color = `var(--${name})`;
      return (cache[name] = getComputedStyle(probe).color);
    };
    f.reset = () => (cache = {});
    return f;
  })();
  const store = {
    get(k) {
      try {
        return JSON.parse(localStorage.getItem('millrace.' + k));
      } catch (e) {
        return null;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem('millrace.' + k, JSON.stringify(v));
        return true;
      } catch (e) {
        return false;
      }
    }
  };
  // for screen readers only: the status line itself changes too often to be read out
  const announce = text => ($('#say').textContent = text);
  function toast(text, ms = 4200) {
    const t = $('#toast');
    t.textContent = MR.wording ? MR.wording(text) : text;
    t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (t.hidden = true), ms);
  }

  /* ================= 2 loading ================= */
  // parts.json names the add-on files; anything missing is left out without fuss
  const source = {};
  async function load() {
    const text = async f => {
      try {
        const r = await fetch(f);
        return r.ok ? await r.text() : null;
      } catch (e) {
        return null;
      }
    };
    let parts = { worker: [], both: [], page: [] };
    try {
      parts = { ...parts, ...JSON.parse((await text('parts.json')) || '{}') };
    } catch (e) {
      /* no manifest: the core still runs */
    }
    const core = ['delaunator.min.js', 'mesh.js', 'solver.js'],
      engine = [...core, ...(desk ? ['native.js', 'gpu.js'] : []), ...parts.worker, ...parts.both, 'schema.js', 'worker.js'],
      page = [...core, ...parts.worker, ...parts.both, 'schema.js', 'gfx.js', ...parts.page],
      all = [...new Set([...engine, ...page, 'checks.json'])];
    let n = 0;
    await Promise.all(
      all.map(async f => {
        source[f] = await text(f);
        $('#status').textContent = `Loading ${++n} of ${all.length}`;
      })
    );
    for (const f of ['mesh.js', 'solver.js', 'schema.js', 'worker.js', 'gfx.js']) if (!source[f]) throw Error('A part of the program (' + f + ') did not load. Check the connection and reload.');
    for (const f of page) {
      if (!source[f]) continue;
      if (desk) {
        await desk.script(f);
        continue;
      }
      const s = document.createElement('script');
      s.textContent = source[f] + '\n//# sourceURL=' + f;
      document.head.append(s);
    }
    // one broken add-on must not take the engine down, so each part runs on its own
    const code = engine.filter(f => source[f]).map(f => `try {\n${source[f]}\n} catch (e) { postMessage({ ev: 'part', name: ${JSON.stringify(f)}, error: String(e && e.message || e) }); }`);
    MR.schemaMerge && MR.schemaMerge();
    if (desk) return engine; // it reads the files itself, in this order
    return URL.createObjectURL(new Blob([code.join('\n;\n')], { type: 'text/javascript' }));
  }

  /* ================= 3 engine link ================= */
  const engine = {
    w: null,
    n: 0,
    wait: new Map(),
    start(url) {
      this.w = desk ? desk.engine(url) : new Worker(url);
      return new Promise((ok, no) => {
        this.w.onmessage = e => {
          const m = e.data;
          if (m.id) {
            const p = this.wait.get(m.id);
            this.wait.delete(m.id);
            if (p) m.ok ? p[0](m.result) : p[1](Error(m.error));
          } else if (m.ev === 'ready') ok();
          else if (m.ev === 'trouble') log('Something went wrong inside the engine: ' + m.error, 'err');
          else if (m.ev === 'part') log(`The add-on ${m.name} could not start: ${m.error}`, 'err');
          else hear(m);
        };
        this.w.onerror = e => {
          no(Error('The engine could not start: ' + (e.message || 'unknown reason') + '.'));
          log('The engine stopped: ' + (e.message || 'unknown reason'), 'err');
        };
      });
    }
  };
  function call(cmd, args = {}, transfer = []) {
    if (!engine.w) return Promise.reject(Error('The engine is still loading.'));
    return new Promise((ok, no) => {
      const id = ++engine.n;
      engine.wait.set(id, [ok, no]);
      try {
        engine.w.postMessage({ id, cmd, args }, transfer); // args stay apart: some commands have an id of their own
      } catch (e) {
        engine.wait.delete(id);
        no(e);
      }
    });
  }
  const ears = {};
  const on = (ev, fn) => (ears[ev] || (ears[ev] = new Set())).add(fn),
    off = (ev, fn) => ears[ev] && ears[ev].delete(fn),
    emit = (ev, d) => {
      for (const fn of ears[ev] || [])
        try {
          fn(d);
        } catch (e) {
          console.warn(e);
        }
    };

  /* ================= 4 case and settings ================= */
  const MAP0 = 'classic', // blue for low to red for high, the usual contour colors
    BANDS0 = 20;
  const newView = () => ({
    field: 'velocity-magnitude',
    fill: true, // contours on; off shows the plain mesh
    map: MAP0,
    ownMap: false, // someone chose this map, so it stays when the result changes
    range: null,
    bands: BANDS0,
    smooth: true,
    log: false,
    mesh: false,
    outline: true,
    names: false,
    light: true,
    opacity: 1,
    zones: {},
    vectors: { on: false, n: 700, scale: 1, even: false, field: 'velocity-magnitude', plane: -1 },
    // from: 'zone', 'line' (a to b), 'point', or 'surface' (a line, point or plane made under Surfaces, by name)
    lines: { on: false, from: 'zone', zone: '', surface: '', a: [0, 0, 0], b: [0, 1, 0], point: [0, 0, 0], n: 30, both: false, width: 2, field: 'velocity-magnitude' },
    particles: { on: false, from: 'zone', zone: '', surface: '', a: [0, 0, 0], b: [0, 1, 0], point: [0, 0, 0], n: 40, d: 2e-5, rho: 2000, width: 1.6 },
    planes: [], // {name, origin, normal, on}
    rakes: [], // line surfaces: {name, a, b, on}
    points: [], // point surfaces: {name, p, on}
    iso: { on: false, field: 'pressure', value: 0, color: 'velocity-magnitude' },
    custom: [],
    stretch: false, // draw a long thin 2D flow taller than it is
    axes: {} // limits set for the charts, by chart
  });
  const A = {
    name: 'Untitled',
    geo: null,
    setup: null,
    recipe: null, // {template, params, sketch?, ops:[]} or {import:name}
    draft: null, // shape settings being edited in the mesh panel
    view: newView(),
    sel: 'mesh',
    running: false,
    needInit: true,
    iter: 0,
    time: 0,
    solved: false,
    bad: {}, // path -> message for boxes that do not parse
    setupError: null,
    field: null,
    sketch: null
  };
  const trace = { x: [], t: [], res: {}, mon: {}, list: [] }; // residuals and monitors so far; list keeps the samples as they came
  const curves = box => Object.fromEntries(Object.entries(box).map(([k, a]) => [k, a.map((y, i) => [trace.x[i], y]).filter(p => p[1] !== null)]));
  const energyOn = () => A.setup && (A.setup.models.energy || A.setup.material.density === 'ideal-gas'),
    transient = () => A.setup && A.setup.general.time === 'transient',
    is3 = () => A.geo && A.geo.dim === 3;

  // 'bc.<zone>.U' may have dots inside the zone name, so match zone names first
  function keys(path) {
    if (Array.isArray(path)) return path.slice();
    for (const [head, names] of [
      ['bc.', A.setup ? Object.keys(A.setup.bc) : []],
      ['cells.', A.setup ? Object.keys(A.setup.cells) : []]
    ])
      if (path.startsWith(head)) {
        const rest = path.slice(head.length),
          z = names.filter(n => rest === n || rest.startsWith(n + '.')).sort((a, b) => b.length - a.length)[0];
        if (z !== undefined) return [head.slice(0, -1), z, ...(rest.length > z.length ? rest.slice(z.length + 1).split('.') : [])];
      }
    return path.split('.');
  }
  function get(path) {
    let o = A.setup;
    for (const k of keys(path)) {
      if (o === undefined || o === null) return undefined;
      o = o[k];
    }
    return o;
  }
  function put(path, value) {
    const K = keys(path),
      last = K.pop();
    let o = A.setup;
    for (const k of K) o = o[k] && typeof o[k] === 'object' ? o[k] : (o[k] = {});
    if (value === undefined) delete o[last];
    else o[last] = value;
  }
  const badText = {}; // what was typed in boxes that could not be read, so it is still there on return
  const undo = { past: [], next: [], path: '', at: 0 };
  function remember(path) {
    const t = Date.now();
    if (path && path === undo.path && t - undo.at < 1200) {
      undo.at = t;
      return;
    }
    undo.past.push({ s: JSON.stringify(A.setup), what: called(path) });
    if (undo.past.length > 200) undo.past.shift();
    undo.next = [];
    undo.path = path;
    undo.at = t;
  }
  // what a change is called when it is taken back: a setting by its name, a group of them by its page
  function called(path) {
    const K = keys(path || ''),
      zone = K.length > 1 && /^(bc|cells)$/.test(K[0]) ? ' on ' + K[1] : '',
      f = safe(() => findField(K.join('.')));
    if (f && f.label) return f.label + zone;
    return zone ? 'Conditions' + zone : { copy: 'Copied Conditions', material: 'Material', ref: 'Reference Values', methods: 'Solution Methods', controls: 'Under-Relaxation Factors', monitors: 'Report Definitions', init: 'Initial Values', load: 'Loaded Settings' }[K[0]] || 'Settings';
  }
  async function step(back) {
    if (sk.on) return sk.step(back);
    const from = back ? undo.past : undo.next,
      to = back ? undo.next : undo.past;
    if (!from.length) return toast(back ? 'Nothing to undo.' : 'Nothing to redo.');
    const e = from.pop();
    if (e.case || e.op) {
      // over a change of mesh: the mesh is built again as it was
      if (!(await mayDrop('Going back to the other mesh starts the solution over.', back ? 'Undo' : 'Redo'))) return void from.push(e);
      echo(back ? 'undo' : 'redo');
      const now = before(),
        rest = to.slice();
      if (e.case) await backTo(e.case);
      else await meshOp({ ...e.op, undoing: true });
      if (now && e.case) ((back ? undo.next : undo.past).push(...(back ? rest : []), { case: now, what: e.what }));
      log(`${back ? 'Undid' : 'Redid'}: ${e.what}.`);
      toast(`${back ? 'Undid' : 'Redid'}: ${e.what}.`, 2500);
      return changed();
    }
    if (e.patch) {
      echo('undo');
      if (await call('unpatch')) log(`Undid: ${e.what}.`);
      return refresh();
    }
    to.push({ s: JSON.stringify(A.setup), what: e.what });
    A.setup = MR.fitSetup(JSON.parse(e.s), A.geo);
    if (MR.units) newUnits();
    undo.path = '';
    A.bad = {};
    echo(back ? 'undo' : 'redo');
    log(`${back ? 'Undid' : 'Redid'}: ${e.what}.`);
    toast(`${back ? 'Undid' : 'Redid'}: ${e.what}.`, 2500);
    applySoon();
    changed();
  }
  const show4 = v => (Array.isArray(v) && !v.some(x => x && typeof x === 'object') ? v.join(' ') : v === undefined ? '' : v && typeof v === 'object' ? JSON.stringify(v) : String(v));
  // the one way a setting changes, whether by mouse, console, search or add-on
  function set(path, value, o = {}) {
    if (!A.setup) return;
    const K = keys(path),
      was = get(path);
    path = K.join('.');
    if (/^general\.units/.test(path)) setTimeout(newUnits, 0);
    if (K[0] === 'bc' && K[2] === 'type') return setType(K[1], value, o);
    if (JSON.stringify(was) === JSON.stringify(value)) return;
    remember(o.path || path);
    put(path, value);
    delete A.bad[path];
    delete badText[path];
    // some choices fill in others: a material that can freeze brings its liquid and solid values with it
    const own = K[0] === 'cells' ? MR.schema.cell : K[0] === 'bc' ? MR.schema.bc[(A.setup.bc[K[1]] || {}).type] || [] : MR.schema.panels.flatMap(p => p.fields || []),
      at = K[0] === 'cells' || K[0] === 'bc' ? K.slice(2).join('.') : path,
      fill = own.find(f => f.path === at && f.apply);
    if (fill) safe(() => fill.apply(K[0] === 'cells' || K[0] === 'bc' ? A.setup[K[0]][K[1]] : A.setup, value));
    if (K[0] === 'ref') delete A.setup.ref.from;
    if (K[0] === 'material' && ['rho', 'mu', 'cp', 'kt', 'M', 'beta'].includes(K[1])) A.setup.material.name = 'Custom';
    if (o.echo !== false) echo(K[0] === 'bc' ? `boundary ${quote(K[1])} ${K.slice(2).join('.')} ${show4(value)}` : K[0] === 'cells' ? `cell-zone ${quote(K[1])} ${K.slice(2).join('.')} ${show4(value)}` : `set ${path} ${show4(value)}`);
    if (path === 'general.time' && value === 'transient' && A.setup.run.dt === MR.defaultSetup().run.dt) suggestStep();
    if (path === 'general.time' && A.running) (log('The run was stopped, because Time changed.', 'warn'), stop());
    if (path === 'general.time') suggestMomentum();
    else if (K[0] === 'controls') delete A.setup.controls.auto;
    applySoon();
    changed(path);
  }
  function setType(zone, type, o = {}) {
    const old = A.setup.bc[zone];
    if (!old || old.type === type) return;
    const def = MR.defaultBC(type, zone);
    if (!def) return log(`There is no boundary type "${type}".`, 'err');
    remember('bc.' + zone);
    const b = { ...def };
    for (const k of ['T', 's', 'TI', 'mr']) if (k in def && old[k] !== undefined) b[k] = old[k];
    A.setup.bc[zone] = b;
    const z = A.geo.zones.find(z => z.name === zone);
    if (z) z.type = type;
    if (o.echo !== false) echo(`boundary ${quote(zone)} type ${type}`);
    A.needInit = A.needInit || !A.solved;
    // a set outflow starts from what leaves here now, so it matches what the inlets bring in
    if (type === 'mass-flow-outlet' && b.mdot === 1)
      call('report.surface', { zone, how: 'flow' })
        .then(q => q < 0 && A.setup.bc[zone] === b && ((b.mdot = +(-q).toPrecision(6)), applySoon(), changed('bc')))
        .catch(() => 0);
    applySoon();
    changed('bc');
    if (type === 'axis' && A.geo.dim === 2 && !A.geo.axi && !scripted && !quiet)
      act(ask('Make the Case Axisymmetric?', `${zone} is now an axis. An axis only works when the mesh is taken as half a section through something round.`, [['yes', 'Make Axisymmetric'], ['', 'Keep Planar']]).then(say => say && setSpace(true)));
  }
  // planar or axisymmetric. Shapes that offer both are built again; any other 2D mesh is read the other way
  async function setSpace(axi, say = true) {
    if (is3()) throw Error('Only a 2D mesh can be axisymmetric.');
    if (!!A.geo.axi === axi || !(await mayDrop('Changing this starts the solution over.', axi ? 'Make Axisymmetric' : 'Make Planar'))) return;
    if (say) echo('mesh space ' + (axi ? 'axisymmetric' : 'planar'));
    const t = A.recipe && A.recipe.template && templateOf(A.recipe.template),
      round = q => /axisym/.test(q),
      p = t && t.params.find(q => q.opts && q.opts.some(round)),
      zones = Object.keys(A.setup.bc);
    if (p) await buildMesh({ ...A.recipe, params: { ...A.recipe.params, [p.k]: p.opts.find(q => round(q) === axi) } }, { keep: true });
    else {
      const g = await meshOp({ op: 'space', axi }, '', (s, g) => {
        for (const z of axi ? g.flat : zones.filter(z => s.bc[z].type === 'axis')) s.bc[z] = MR.defaultBC(axi ? 'axis' : 'symmetry', z);
      });
      if (axi) log(g.flat.length ? `On the axis: ${g.flat.join(', ')}.` : 'No boundary lies on y = 0, so the shape is hollow around the axis.');
    }
  }
  // time steps settle best with momentum near its full update. Steady runs get the usual value back, and a value someone set stays
  function suggestMomentum(say = true) {
    const c = A.setup.controls,
      usual = MR.defaultSetup().controls.u;
    if (transient() && c.u === usual) Object.assign(c, { u: 0.9, auto: true });
    else if (!transient() && c.auto && c.u === 0.9) ((c.u = usual), delete c.auto);
    else return;
    if (say) log(`The under-relaxation factor for momentum is now ${c.u}, the usual value for ${transient() ? 'transient' : 'steady'} runs.`);
  }
  // first guess for a time step: a fiftieth of the time to cross the domain
  function suggestStep() {
    const s = A.setup,
      b = A.geo.bounds,
      L = b.hi[0] - b.lo[0] || 1;
    let v = 0;
    for (const z in s.bc) for (const k of ['U', 'u', 'v']) if (/inlet|wall/.test(s.bc[z].type) && isNum(s.bc[z][k]) && (s.bc[z].type !== 'wall' || s.bc[z].motion === 'moving')) v = Math.max(v, Math.abs(+s.bc[z][k]));
    if (v > 0) s.run.dt = +(L / v / 200).toPrecision(1);
  }
  // the unit system lives in the case, and carries over to the next one
  const unitKeys = ['units', 'unitsBase', 'unitsFor'],
    unitsOf = s => Object.fromEntries(unitKeys.filter(k => s && s.general[k] !== undefined).map(k => [k, clone(s.general[k])]));
  function newUnits() {
    if (MR.units) MR.units.fromSetup(A.setup.general);
    store.set('units', unitsOf(A.setup));
    bar.sig = '';
    panes.sig = '';
    drawPanel(true, '#');
    drawOutline();
    drawLegend();
    drawStatus();
    drawCharts();
    refreshPlots();
  }
  const quote = s => (/[\s"]/.test(s) ? '"' + s.replace(/"/g, '') + '"' : s);

  const applySoon = later(() => applyNow(), 140);
  let applying = Promise.resolve();
  function applyNow() {
    return (applying = applying.then(async () => {
      if (!A.geo || !A.setup) return;
      const now = forEngine(),
        sent = JSON.stringify(now);
      if (sent === applyNow.sent) return;
      try {
        const r = await call('setup', { setup: now });
        applyNow.sent = sent;
        A.setupError = null;
        if (r.warning) log(r.warning + '.', 'warn');
        if (r.stale && !A.stale) log('The solution was computed with another density law. Calculate will ask whether to carry on from it or start over.', 'warn');
        A.stale = !!r.stale;
        emit('setup', A.setup);
        if (!A.running) refresh();
      } catch (e) {
        A.setupError = e.message;
        log(e.message, 'err');
      }
      drawOutline();
      if (A.setupError || $('#panel .issue')) drawPanel(true);
    }));
  }
  // after any change of settings: redraw what shows them, and keep a copy
  function changed() {
    drawRunbar();
    drawOutline();
    panelSoon(); // after the event that caused this, so tabbing to the next box still works
    drawLegend();
    autosave();
  }
  const autosave = later(() => {
    if (desk) return desk.changed();
    if (!touched || !A.setup || !A.recipe) return;
    keepCase();
  }, 900);
  /* The case stays in this browser, with its mesh where that cannot be built again and the results of the last run, so a reload loses nothing.
     Three records in the browser's database: case, mesh and results; each names the mesh it belongs to. Without a database, only the settings are kept. */
  const shelf = {
    has: '', // the run these results are from
    mesh: '',
    off: false,
    db() {
      return (this.p = this.p || new Promise((ok, no) => {
        const r = indexedDB.open('millrace', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('last');
        r.onsuccess = () => ok(r.result);
        r.onerror = r.onblocked = () => no(r.error || Error('blocked'));
      }));
    },
    async do(mode, fn) {
      const d = await this.db();
      return new Promise((ok, no) => {
        const t = d.transaction('last', mode),
          out = fn(t.objectStore('last'));
        t.oncomplete = () => ok(out);
        t.onerror = t.onabort = () => no(t.error || Error('not stored'));
      });
    },
    async read() {
      const got = {};
      await this.do('readonly', s => ['case', 'mesh', 'results'].forEach(k => ((q => (q.onsuccess = () => (got[k] = q.result)))(s.get(k)))));
      return got;
    }
  };
  const stamp = () => [A.meshKey, A.iter, A.time].join(':'),
    ownMesh = () => !!(A.recipe.import || A.recipe.stl || A.recipe.changed || A.slow),
    light = () => ({ ...caseState(), at: Date.now(), key: A.meshKey, mine: A.mine, clean: signed() === A.clean, solved: A.solved, iter: A.iter, time: A.time });
  let keeping = Promise.resolve();
  const keepCase = results => (keeping = keeping.then(() => keepNow(results)));
  async function keepNow(results) {
    if (MR.desk || !A.setup || !A.recipe || !A.geo) return;
    const now = light(),
      key = A.meshKey,
      pages = {};
    for (const x of MR.pageExt || []) {
      const d = x.save && safe(() => x.save());
      if (d) pages[x.id] = d;
    }
    try {
      if (shelf.off) throw Error('off');
      if (ownMesh() && shelf.mesh !== key) {
        const mesh = await call('mesh.dump');
        if (key !== A.meshKey) return; // another mesh meanwhile
        await shelf.do('readwrite', s => s.put({ key, mesh }, 'mesh'));
        shelf.mesh = key;
      }
      await shelf.do('readwrite', s => s.put(JSON.parse(JSON.stringify({ ...now, pages })), 'case'));
      if (results && A.solved && stamp() !== shelf.has) {
        const at = stamp(),
          state = await call('state');
        if (key !== A.meshKey) return;
        await shelf.do('readwrite', s => s.put({ key, at, state, trace: { x: trace.x.slice(), t: trace.t.slice(), res: clone(trace.res), mon: clone(trace.mon) } }, 'results'));
        shelf.has = at;
      }
      return true;
    } catch (e) {
      // no database here, or it is full: at least the settings
      if (/^(SecurityError|InvalidStateError|UnknownError)$/.test(e.name)) shelf.off = true;
      if (results && !shelf.told) {
        shelf.told = true;
        log(`These results ${e.name === 'QuotaExceededError' ? 'are too large for this browser to keep' : 'could not be kept in this browser'}. Write Case and Data under File saves them.`, 'warn');
      }
      store.set('last', now);
      return false;
    }
  }
  // results that a reload would lose
  const atRisk = () => !MR.desk && A.mine && (A.running || (A.solved && shelf.has !== stamp()));
  const OURS = ['Rillwork', 'Millrace']; // the second is the name this program had at first
  const caseState = () => ({ app: 'Rillwork', version: 1, name: A.name, recipe: A.recipe, setup: A.setup, view: A.view, sel: A.sel });

  /* ---------- meshes ---------- */
  function busy(text) {
    $('#busy').hidden = !text;
    if (text) $('#busy span').textContent = text;
  }
  async function guarded(text, fn) {
    busy(text);
    await sleep(20);
    try {
      return await fn();
    } catch (e) {
      log(e.message, 'err');
      toast(e.message);
      e.told = true;
      throw e;
    } finally {
      busy('');
    }
  }
  const templateOf = id => (MR.templates || []).find(t => t.id === id);
  const NEW_SHAPE = 'A new shape starts a new case with its own settings.',
    NEW_MESH = 'A new mesh keeps your settings and starts the solution over.';
  // recipe: {template, params, sketch, file, ops}. keep: hold on to the settings of boundaries that still exist
  async function buildMesh(recipe, o = {}) {
    const t = templateOf(recipe.template);
    if (!t) throw Error('There is no shape called "' + recipe.template + '".');
    const wrong = shapeError(t, { ...MR.defaults(recipe.template), ...recipe.params }) || (t.sketch && recipe.sketch ? sketchError(recipe.sketch) : '');
    if (wrong) throw Error(wrong);
    if (A.running) await stop();
    const t0 = performance.now(),
      was = o.undo === false ? null : before();
    if (t.stl && !recipe.file) recipe.file = A.partFile;
    return guarded('Building the mesh…', async () => {
      const extra = t.sketch ? recipe.sketch : t.stl ? recipe.file : recipe.extra;
      let g = await call('mesh.build', { template: recipe.template, params: recipe.params || {}, extra });
      for (const op of recipe.ops || [])
        try {
          g = await call('mesh.' + op.op, op);
        } catch (e) {
          log(`Skipped "mesh ${op.op}" on the new mesh: ${e.message}`, 'warn');
        }
      A.recipe = { template: recipe.template, params: { ...MR.defaults(recipe.template), ...recipe.params }, ops: recipe.ops || [] };
      if (recipe.sketch) A.recipe.sketch = clone(recipe.sketch);
      if (recipe.extra) A.recipe.extra = recipe.extra;
      if (t.stl) ((A.recipe.stl = recipe.fileName || (was && was.recipe.stl) || 'part.stl'), (A.partFile = recipe.file));
      // the directions picked for a part in a stream are those of drag and lift
      const q = A.recipe.params,
        q0 = (was && o.keep && was.recipe.params) || {},
        ways1 = q.dir && q.upAxis && q.flow !== 'inside' && (q.dir !== q0.dir || q.upAxis !== q0.upAxis) ? { along: q.dir, up: '+' + q.upAxis } : null;
      if (ways1 && !o.setup) o = { ...o, ways: ways1 };
      A.slow = performance.now() - t0 > 1500; // quicker to keep than to build again
      await adopt(g, o);
      if (was) undo.past.push({ case: was, what: o.keep ? 'New Mesh Settings' : 'New Shape' });
      log(`Built ${t.name}: ${plural(g.nc, 'cell')}, ${plural(g.zones.length, 'boundary', 'boundaries')}, in ${fmt((performance.now() - t0) / 1000, 2)} s.`, 'ok');
      return g;
    });
  }
  // walls have no speed, so a new 3D case would be one dark color: show a cut through the middle of it and see-through walls
  function lookInside() {
    const b = A.geo.bounds,
      body = A.geo.zones.find(z => /^(body|part|car|wing|sphere|cylinder|box|building|cube)/i.test(z.name)),
      n = MR.forceWays(A.setup.ref, 3, 0).side.map(Math.abs),
      mid = z => {
        const X = A.geo.pos,
          lo = b.hi.slice(),
          hi = b.lo.slice();
        for (const i of z.tri) for (let k = 0; k < 3; k++) ((lo[k] = Math.min(lo[k], X[3 * i + k])), (hi[k] = Math.max(hi[k], X[3 * i + k])));
        return lo.map((v, k) => (v + hi[k]) / 2);
      },
      size = b.hi.map((v, k) => v - b.lo[k]),
      at = body ? mid(body) : b.lo.map((v, k) => v + size[k] / 2),
      // half models: stay just inside the mirror plane
      in1 = at.map((v, k) => clamp(v, b.lo[k] + 0.002 * size[k], b.hi[k] - 0.002 * size[k]));
    Object.assign(A.view, { planes: [{ on: true, name: 'plane-1', origin: in1.map(v => +v.toPrecision(6)), normal: n }], opacity: body ? 0.35 : 0.25 });
  }
  // the case as it stands, if its mesh can be built again: what undo needs to go back over a change of mesh
  function before() {
    const r = A.recipe;
    if (!A.setup || !r || !r.template || (r.template === 'stl' && !A.partFile) || (MR.study && MR.study.running)) return null;
    return { recipe: { ...r, ops: (r.ops || []).slice() }, file: A.partFile, name: A.name, setup: JSON.stringify(A.setup), view: clone(A.view), past: undo.past.slice(-20) };
  }
  async function backTo(c) {
    await buildMesh({ ...c.recipe, file: c.file, fileName: c.recipe.stl }, { setup: s => Object.assign(s, JSON.parse(c.setup)), view: c.view, undo: false });
    A.name = c.name;
    undo.past = c.past;
  }
  // take a new mesh into the case
  async function adopt(g, o = {}) {
    if (g.warning) log(g.warning, 'warn');
    for (const n of g.notes || []) log(n, 'warn');
    const same = A.geo && A.geo.dim === g.dim && o.keep;
    A.geo = g;
    const units = A.setup ? unitsOf(A.setup) : store.get('units') || {};
    A.setup = o.keep && A.setup ? MR.fitSetup(A.setup, g) : MR.newSetup(g);
    Object.assign(A.setup.general, units);
    if (o.setup) o.setup(A.setup);
    if (o.ways) Object.assign(A.setup.ref, o.ways);
    for (const z of g.zones) z.type = (A.setup.bc[z.name] || z).type;
    A.setup = MR.fitSetup(A.setup, g);
    if (MR.units) MR.units.fromSetup(A.setup.general);
    if (!o.keep) {
      undo.past = [];
      undo.next = [];
      A.view = { ...newView(), ...(o.view || {}) };
      const v = A.view;
      if (g.dim === 3 && (!o.view || (o.fresh && !v.planes.length && !v.lines.on && !v.iso.on && v.opacity === 1 && /velocity/.test(v.field)))) lookInside();
      if (!o.setup && !A.setup.monitors.length) guessMonitors();
    } else {
      const names = g.zones.map(z => z.name);
      A.setup.monitors = A.setup.monitors.filter(m => (m.zones || (m.zone ? [m.zone] : [])).every(z => names.includes(z)));
      caseNote = null;
      for (const k of ['lines', 'particles']) if (!names.includes(A.view[k].zone)) A.view[k].zone = '';
    }
    A.bad = {};
    A.setupError = null;
    applyNow.sent = null;
    A.solved = A.mine = A.stale = false;
    A.needInit = true;
    A.iter = A.time = 0;
    clearTrace();
    sk.leave();
    A.draft = null;
    A.meshKey = Date.now().toString(36) + Math.random().toString(36).slice(2, 6); // which mesh the kept results belong to
    if (!o.keep) go('graphics'); // the picture is fitted while it can be seen
    if (V) {
      V.setGeo(g, { keepView: same });
      V.set({ zones: zonesShown(), mesh: A.view.mesh, outline: A.view.outline, stretch: tall() });
    }
    drawTools();
    await applyNow();
    await initCase({ quiet: true });
    emit('mesh', g);
    changed();
  }
  // ops that change the current mesh (mark, periodic, scale) are kept so the case can be rebuilt
  async function meshOp(op, text, setup) {
    if (A.running) await stop();
    const was = before(),
      back = !was && op.op === 'scale' ? { op: 'scale', k: 1 / op.k } : null, // a mesh from a file
      name = { mark: 'Marked Region', periodic: 'Periodic Zones', scale: 'Scale', space: '2D Space', zonetype: 'Cell Zone Type' }[op.op] || 'Mesh Change';
    return guarded(text || 'Changing the mesh…', async () => {
      const g = await call('mesh.' + op.op, op);
      if (A.recipe && A.recipe.ops) A.recipe.ops = [...A.recipe.ops, op];
      else if (A.recipe) A.recipe.changed = true;
      await adopt(g, { keep: true, setup: setup && (s => setup(s, g)) });
      if (was || (back && !op.undoing)) undo.past.push(was ? { case: was, what: name } : { op: back, what: name });
      if (op.op === 'mark') log(`Marked ${plural(g.marked, 'cell')} as "${op.name}".`, 'ok');
      return g;
    });
  }
  async function importMesh(file, params) {
    const ext = (/\.([a-z0-9]+)$/i.exec(file.name) || [])[1] || '',
      kind = ext.toLowerCase().replace(/^stp$/, 'step').replace(/^cas$/, k => (MR.importers && MR.importers.cas ? k : 'msh')), // a text case file holds its mesh the same way
      text = kind === 'msh' && !(MR.importers && MR.importers.msh);
    if (A.running) await stop();
    return guarded('Reading ' + file.name + '…', async () => {
      const data = text ? await file.text() : await file.arrayBuffer(),
        g = await call('mesh.import', { kind, name: file.name, data, params: params || {} }, text ? [] : [data]);
      A.recipe = { import: file.name };
      A.name = file.name.replace(/\.[^.]+$/, '');
      await adopt(g, {});
      log(`Read ${file.name}: ${plural(g.nc, 'cell')}, ${plural(g.zones.length, 'boundary', 'boundaries')}.`, 'ok');
      return g;
    });
  }
  // drag and lift on anything that looks like a body in a stream
  function guessMonitors() {
    const names = A.geo.zones.filter(z => /^(body|airfoil|part|car|wing)/i.test(z.name)).map(z => z.name);
    if (names.length)
      A.setup.monitors = [
        { id: 'drag', name: 'Drag Coefficient', kind: 'coef', dir: 'drag', angle: 0, zones: names },
        { id: 'lift', name: 'Lift Coefficient', kind: 'coef', dir: 'lift', angle: 0, zones: names }
      ];
  }

  /* ---------- results and settings that are not in a file yet are never dropped without a question ---------- */
  let scripted = 0; // a script is running: its lines are followed as they stand
  const signed = () => JSON.stringify([A.recipe && A.recipe.params, A.setup]);
  // the case is now as it is in its file, or fresh
  const settled = () => ((A.mine = false), (A.clean = signed()));
  // a question in a small window. choices: [[id, label], ...], the first is the main one. Gives the id, or null when it is closed
  function ask(title, text, choices) {
    return new Promise(done => {
      const d = $('#sheet');
      let said = null;
      openSheet(title, [h('p', {}, text), h('div.btns.ask', {}, ...choices.map(([id, label], i) => h('button.btn' + (i ? '' : '.main'), { onclick: () => ((said = id), d.close()) }, label)))], { small: true });
      const end = () => {
        if (d.open) return; // the news of an earlier window closing
        d.removeEventListener('close', end);
        done(said);
      };
      d.addEventListener('close', end);
      d.querySelector('.ask .main').focus();
    });
  }
  // happens: what is about to happen, as a sentence. all: a different case is coming, so changed settings count too
  async function mayDrop(happens, yes, all) {
    const results = A.solved && A.mine;
    if (scripted || (!results && !(all && A.clean && signed() !== A.clean))) return true;
    const say = await ask(
      results ? 'Results Not Saved' : 'Settings Not Saved',
      `${results ? `The solution you have (${transient() ? U.text(A.time, 's') + ' of flow time' : plural(A.iter, 'iteration')})` : 'What you set up in this case'} is not in a file yet. ${happens}`,
      [['go', yes], ['save', 'Write Case and Data First'], ['', 'Cancel']]
    );
    return say === 'go' || (say === 'save' && !!(await saveCase()));
  }
  // before another case takes the place of this one
  const leave = (happens, yes) => (MR.desk ? MR.desk.leave() : mayDrop(happens, yes, true));
  const startOver = async () => (await mayDrop('Initializing replaces it with a first guess.', 'Initialize')) && initCase();
  const changeMesh = async op => (await mayDrop('Changing the mesh starts the solution over.', 'Change the Mesh')) && meshOp(op);

  /* ---------- start and run ---------- */
  function clearTrace() {
    trace.x = [];
    trace.t = [];
    trace.res = {};
    trace.mon = {};
    trace.list = [];
    drawCharts();
  }
  const initOptions = () => {
    const i = A.setup.init,
      o = { mode: i.mode };
    if (i.mode === 'saved') o.start = i.start;
    if (i.mode === 'values' || i.mode === 'expr') for (const k of ['u', 'v', 'w', 'p', 'T', 's', 'TI', 'mr']) if (i[k] !== undefined && i[k] !== '') o[k] = i[k];
    if (i.mode === 'values') {
      // empty boxes mean "as at the inlet"
      const inlet = Object.values(A.setup.bc).find(b => /inlet/.test(b.type));
      if (o.T === undefined && inlet && isNum(inlet.T)) o.T = +inlet.T;
    }
    return o;
  };
  async function initCase(o = {}) {
    if (!A.geo) throw Error('Build a mesh first.');
    if (A.running) await stop();
    if (!o.quiet) echo('initialize');
    await applyNow();
    if (A.setupError) throw Error(A.setupError);
    const began = await call('init', { options: o.options || initOptions() });
    if (began.note && !o.quiet) log(began.note, 'warn');
    A.needInit = false;
    A.solved = A.mine = A.stale = false;
    A.iter = A.time = 0;
    undo.past = undo.past.filter(e => !e.patch);
    clearTrace();
    if (!o.quiet) log(`Initialized: ${{ hybrid: 'hybrid initialization', values: 'standard initialization', expr: 'initial values from formulas', inlet: 'inlet values everywhere', previous: 'from the last result', saved: 'the saved flow of this example' }[A.setup.init.mode] || A.setup.init.mode}.`, 'ok');
    await refresh();
    drawRunbar();
    drawOutline();
    drawStatus();
  }
  let finish = null;
  // the second half of a double click does not stop what the first half started
  const calc = () => (A.running ? performance.now() - A.runStart > 600 && act(stop()) : act(run()));
  let starting = false; // between asking for a run and the engine taking it on
  async function run(o = {}) {
    if (A.running || starting) return { why: 'busy' };
    starting = true;
    try {
      return await begin(o);
    } finally {
      starting = false;
    }
  }
  async function begin(o) {
    if (!A.geo) throw Error('Build a mesh first.');
    if (sk.on) throw Error('Build the mesh from your sketch first.');
    await applyNow();
    if (A.setupError) throw Error(A.setupError);
    const d = A.draft;
    if (d && !o.auto && !o.addon && !scripted && A.recipe && !(d.template === 'stl' && !d.file) && (d.template !== A.recipe.template || changedShape())) {
      const say = await ask('The Mesh Is Not the Shape on the Page', `The page shows ${(templateOf(d.template) || {}).name || 'a shape'} with settings that have not been built. The mesh on screen is still ${A.name}.`, [['old', 'Calculate on This Mesh'], ['', 'Go Back']]);
      if (!say) return { why: 'canceled' };
      A.draft = null;
      if (A.sel === 'mesh') drawPanel(true, '#');
    }
    const stopper = blockers()[0];
    if (stopper) {
      select(stopper.go);
      throw Error(stopper.text);
    }
    if (A.needInit) await initCase({ quiet: true });
    else if (A.stale && A.solved && !scripted && !o.auto) {
      const say = await ask(
        'Carry On or Start Over?',
        `The solution you have was computed with ${energyOn() && A.setup.material.density === 'ideal-gas' ? 'another density law. The density now follows the ideal gas law' : 'the ideal gas law. The density now follows another law'}. The calculation can carry on from it, or start from a fresh first guess.`,
        [['on', 'Carry On'], ['over', 'Start Over'], ['', 'Cancel']]
      );
      if (!say) return { why: 'canceled' };
      if (say === 'over') await initCase({ quiet: true });
    }
    A.stale = false;
    undo.past = undo.past.filter(e => !e.patch);
    const tr = transient(),
      n = Math.max(1, Math.round((tr ? o.steps : o.iters) || o.n || (tr ? A.setup.run.steps : A.setup.run.iter)));
    if (o.echo !== false) echo('calculate ' + n);
    if (desk && !o.auto) desk.mine();
    caseNote = null;
    A.running = true;
    if (!o.auto) touched = true;
    A.mine = A.mine || !o.auto; // results of an example's own first run are not worth a question
    A.runStart = performance.now();
    A.began = Date.now();
    A.runTotal = n;
    A.runDone = 0;
    document.body.classList.add('running');
    drawRunbar();
    drawStatus();
    announce('Calculating.');
    if (/^(run|residuals)$/.test(A.sel)) drawPanel(true);
    // the first run someone starts shows the residuals next to the picture, unless they said otherwise before
    if (!o.auto && !o.addon && !A.sideShown && store.get('split') === null && !A.split && A.tab !== 'plot') ((A.sideShown = true), beside(true, false));
    tape.box = null;
    tape.n = 0;
    const ended = new Promise(r => (finish = r));
    try {
      await call('run', tr ? { steps: n, inner: o.inner, dt: o.dt } : { iters: n });
    } catch (e) {
      A.running = false;
      document.body.classList.remove('running');
      drawRunbar();
      throw e;
    }
    starting = false;
    return ended;
  }
  async function stop() {
    if (!A.running) return;
    const p = new Promise(r => {
      const f = finish;
      finish = d => (f && f(d), r());
    });
    call('stop');
    await p;
  }
  const keepSoon = later(() => !A.running && keepCase(true), 400);
  setInterval(() => A.running && A.mine && Date.now() - (keepSoon.at || A.began) > 3e5 && ((keepSoon.at = Date.now()), keepCase(true)), 2e4); // and every five minutes of a long run
  // events the engine sends on its own
  function hear(m) {
    if (m.ev === 'progress') {
      for (const s of m.samples) {
        const i = trace.x.length;
        trace.x.push(m.transient ? s.step : s.iter);
        trace.t.push(s.time);
        trace.list.push(s);
        for (const [box, from] of [
          [trace.res, s.res],
          [trace.mon, s.mon]
        ]) {
          for (const k in from) if (!box[k]) box[k] = new Array(i).fill(null);
          for (const k in box) box[k].push(from[k] === undefined || !isFinite(from[k]) ? null : from[k]);
        }
        A.iter = s.iter;
        A.time = s.time;
      }
      A.runDone = m.n;
      A.ms = m.ms;
      A.courant = m.courant;
      A.solved = true;
      drawStatus();
      drawCharts();
      printRun(m);
      live();
      emit('progress', m);
    } else if (m.ev === 'done') {
      A.running = false;
      document.body.classList.remove('running');
      const secs = (performance.now() - (A.runStart || 0)) / 1000,
        what = m.transient ? plural(m.n, 'time step') : plural(m.n, 'iteration');
      if (m.why === 'error') {
        log(m.error, 'err');
        toast(m.error, 7000);
        A.needInit = true;
      } else if (m.why === 'converged' && still()) log(`Converged after ${what}, but nothing moves.${still().replace(/^[^.]*\./, '')}`, 'warn');
      else if (m.why === 'converged' && m.by === 'reports') log(`Stopped after ${what}, in ${fmt(secs, 3)} s: every report has stayed within ${fmt(A.setup.conv.within || 0.1)}% over the last ${fmt(A.setup.conv.window || 100)} iterations.`, 'ok');
      else if (m.why === 'converged') log(`Solution converged after ${what}, in ${fmt(secs, 3)} s.`, 'ok');
      else if (m.why === 'stopped') log(`Stopped after ${what}.`);
      else if (m.transient) log(`Calculation complete: ${what} in ${fmt(secs, 3)} s, flow time ${U.text(m.time, 's')}.`, 'ok');
      else {
        const more = A.setup.conv.on ? standing() : '';
        log(more ? `Not converged yet after ${what} in ${fmt(secs, 3)} s.${more}` : `Calculation complete: ${what} in ${fmt(secs, 3)} s.`, more ? 'warn' : 'ok');
      }
      for (const [k, v] of lastMonitors()) log(`${k}: ${v}`);
      drawRunbar();
      drawOutline();
      drawStatus();
      drawCharts();
      drawPanel(true);
      refresh();
      emit('done', m);
      if (m.why === 'error') A.mine = false; // nothing worth keeping
      else if (A.mine) keepSoon();
      const f = finish;
      announce(m.why === 'converged' ? 'Solution converged.' : m.why === 'error' ? 'The run stopped with an error.' : 'The run ended.');
      finish = null;
      if (f) f({ why: m.why, error: m.error });
    } else if (m.ev === 'log') {
      log(m.text, m.kind);
    } else if (m.ev === 'mesh') {
      // an add-on replaced the mesh and carried the solution over
      const keep = A.view,
        s = A.setup;
      A.geo = m.geo;
      A.setup = MR.fitSetup(s, m.geo);
      if (A.recipe) A.recipe = { ...A.recipe, changed: true }; // building the shape again would not give this mesh, so a case file has to hold it
      for (const z of m.geo.zones) z.type = A.setup.bc[z.name].type;
      A.view = keep;
      if (V) {
        V.setGeo(m.geo, { keepView: true });
        V.set({ zones: zonesShown(), mesh: A.view.mesh, outline: A.view.outline, stretch: tall() });
      }
      if (!m.keep) A.needInit = true;
      refresh();
      changed();
      emit('mesh', m.geo);
    } else emit(m.ev, m);
  }
  // the run in the console, a line for each iteration or time step: residuals, then report values. A heading comes back every 20 lines
  const tape = { box: null, n: 0 };
  function printRun(m) {
    if (mute || A.setup.conv.print === false) return;
    const log1 = $('#log'),
      tr = m.transient,
      every = Math.max(1, Math.round(+A.setup.run.every || 1)),
      R = resKeys(),
      M = A.setup.monitors.filter(q => trace.mon[q.id]),
      cut = s => (s.length > 20 ? s.slice(0, 19) + '…' : s),
      heads = [tr ? 'Time Step' : 'Iteration', ...(tr ? ['Flow Time'] : []), ...R.map(k => (RES[k] ? RES[k][0] : k)), ...M.map(q => cut(q.name))],
      wide = heads.map(t => Math.max(t.length, 9) + 2),
      line = L => L.map((t, i) => t.padStart(wide[i])).join('') + '\n',
      stick = log1.scrollHeight - log1.scrollTop - log1.clientHeight < 40;
    for (const s of m.samples) {
      const at = tr ? s.step : s.iter;
      if (at % every) continue;
      if (!tape.box || tape.box !== log1.lastElementChild) {
        // something was said in between: go on below it
        if (tape.box) while (tape.box.childNodes.length > 200) tape.box.firstChild.remove();
        log1.append((tape.box = h('div.its', { 'aria-live': 'off' })));
        tape.n = 0;
      }
      if (tape.n++ % 20 === 0) tape.box.append(h('b', {}, line(heads)));
      tape.box.append(
        line([String(at), ...(tr ? [U.text(s.time, 's', 4)] : []), ...R.map(k => (s.res[k] === undefined || !isFinite(s.res[k]) ? '' : (+s.res[k]).toExponential(3))), ...M.map(q => (isFinite(s.mon[q.id]) ? fmt(U.to(monitorUnit(q))(s.mon[q.id]), 5) : ''))])
      );
    }
    if (tape.box) while (tape.box.childNodes.length > 1000) tape.box.firstChild.remove();
    if (stick) log1.scrollTop = log1.scrollHeight;
  }
  const lastMonitors = () =>
    A.setup.monitors
      .filter(m => trace.mon[m.id] && trace.mon[m.id].length)
      .map(m => [m.name, U.text(trace.mon[m.id][trace.mon[m.id].length - 1], monitorUnit(m), 5)]);
  const monitorUnit = m => (m.kind === 'coef' || m.kind === 'moment' ? '' : m.kind === 'force' ? 'N' : m.kind === 'flow' ? 'kg/s' : m.kind === 'vflow' ? 'm³/s' : (fieldInfo(m.field) || {}).unit || '');

  /* ---------- things worth pointing out ---------- */
  const zero = v => v === undefined || v === '' || (isNum(v) && !+v),
    big = v => (+v.toPrecision(2)).toLocaleString('en-US');
  // why nothing would move in this case, or null when something drives the flow
  function still() {
    const s = A.setup,
      on = q => q && q.on;
    if (!s || !A.geo || on(s.motion) || on(s.vof) || s.init.mode === 'expr' || s.init.mode === 'saved') return null;
    if (s.init.mode === 'values' && ['u', 'v', 'w'].some(k => !zero(s.init[k])) && transient()) return null;
    if (s.general.gravity.some(v => +v) && (s.material.density !== 'constant' || (s.species && s.species.on))) return null;
    if (Object.values(s.jumps || {}).some(d => d && d.on !== false)) return null;
    if (Object.values(s.cells).some(c => ['fx', 'fy', 'fz', 'omega'].some(k => !zero(c[k])))) return null;
    const P = [];
    for (const b of Object.values(s.bc)) {
      if (/fan|mass-flow|far-field/.test(b.type)) return null;
      if (b.type === 'velocity-inlet' && !(b.mode === 'components' ? ['u', 'v', 'w'].every(k => zero(b[k])) : zero(b.U))) return null;
      if (b.type === 'wall' && ((b.motion === 'moving' && ['u', 'v', 'w'].some(k => !zero(b[k]))) || (b.motion === 'rotating' && !zero(b.omega)))) return null;
      if (/pressure|vent/.test(b.type)) P.push(zero(b.p0 !== undefined && b.type !== 'pressure-outlet' ? b.p0 : b.p) ? 0 : String(b.p0 !== undefined && b.type !== 'pressure-outlet' ? b.p0 : b.p));
    }
    if (new Set(P).size > 1 || P.some(v => v !== 0 && !isNum(v))) return null; // openings at different pressures
    return 'Nothing here makes the fluid move. Give an inlet a speed, let a wall move or spin, set a zone rotating, or add gravity with a density that varies.';
  }
  // the size of a boundary in each direction, from its picture
  function spread(z) {
    const X = A.geo.pos,
      I = z.edge && z.edge.length ? z.edge : z.tri,
      lo = [1e300, 1e300, 1e300],
      hi = [-1e300, -1e300, -1e300];
    for (const i of I || []) for (let k = 0; k < 3; k++) ((lo[k] = Math.min(lo[k], X[3 * i + k])), (hi[k] = Math.max(hi[k], X[3 * i + k])));
    return hi.map((v, k) => v - lo[k]);
  }
  // a rough Reynolds number: on the body in the stream if there is one, otherwise on the narrow side of the inlet
  function reynolds() {
    const s = A.setup,
      Z = A.geo.zones;
    let U = 0,
      L = 0;
    for (const z of Z) {
      const b = s.bc[z.name];
      if (!b || b.type !== 'velocity-inlet') continue;
      const u = b.mode === 'components' ? Math.hypot(...['u', 'v', 'w'].map(k => (isNum(b[k]) ? +b[k] : 0))) : isNum(b.U) ? Math.abs(+b.U) : 0,
        d = spread(z).filter(v => v > 1e-9);
      if (u > U && d.length) ((U = u), (L = Math.min(...d) * (A.geo.axi ? 2 : 1)));
    }
    if (!(U > 0) || !isNum(s.material.mu) || !(+s.material.mu > 0)) return null;
    const body = Z.filter(z => /^(body|airfoil|part|car|wing|foil|cylinder|sphere|box|building|blade)/i.test(z.name) && s.bc[z.name] && s.bc[z.name].type === 'wall')[0];
    if (body) L = Math.max(...spread(body));
    return { n: (+s.material.rho * U * L) / +s.material.mu, body: !!body };
  }
  // how a steady run that used up its iterations stands, and what to do next
  function standing() {
    const c = A.setup.conv,
      goal = k => (k === 'cont' ? c.cont : /^[uvw]$/.test(k) ? c.u : k === 'T' ? c.T : k === 's' ? c.s : c.turb),
      late = resKeys()
        .map(k => ({ k, v: trace.res[k][trace.res[k].length - 1], goal: goal(k) }))
        .filter(q => q.goal > 0 && q.v > q.goal)
        .sort((a, b) => b.v / b.goal - a.v / a.goal)[0];
    if (!late) return '';
    const a = trace.res[late.k],
      n = a.length,
      mid = L => L.slice().sort((x, y) => x - y)[L.length >> 1],
      flat1 = n > 120 && mid(a.slice(-40)) > 0.75 * mid(a.slice(-100, -60)),
      hint = issues().find(i => /turbulent, but|inside out/.test(i.text));
    return (
      ` ${RES[late.k] ? RES[late.k][0] : late.k} is at ${late.v.toExponential(1)} and should fall below ${late.goal.toExponential(0)}. ` +
      (hint ? hint.text : flat1 ? 'It has stopped falling: check that your report values are steady, or try First Order Upwind, a finer mesh, or a transient run if the flow swings.' : 'It is still falling, so press Calculate to go on.')
    );
  }
  function issues() {
    const s = A.setup,
      out = [];
    if (!s || !A.geo) return out;
    const add = (go, text, block) => out.push({ go, text, block });
    const types = Object.values(s.bc).map(b => b.type),
      has = t => types.includes(t);
    if (A.draft && !sk.on && A.recipe && A.recipe.template === A.draft.template) add('mesh', 'The shape settings have changed since this mesh was built. Rebuild the mesh to use them.');
    if (A.geo.quality.bad) add('mesh', plural(A.geo.quality.bad, 'cell is', 'cells are') + ' inside out. Change the mesh settings and rebuild.', true);
    if ((has('velocity-inlet') || has('mass-flow-inlet')) && !types.some(t => /outlet|outflow|far-field|pressure-inlet|vent|fan/.test(t))) add('bcs', 'Fluid enters but has no way out. Make one boundary a pressure outlet.', true);
    if (has('outflow') && (has('pressure-outlet') || has('pressure-inlet'))) add('bcs', 'Outflow cannot be combined with pressure boundaries. Change it to a pressure outlet.', true);
    if (has('far-field') && s.material.density !== 'ideal-gas') add('material', 'A pressure far-field boundary needs the density set to Ideal Gas under Materials.', true);
    if (has('axis') && !A.geo.axi) add('general', 'An axis boundary needs 2D Space set to Axisymmetric.', true);
    if (s.models.visc === 'les' && s.general.time !== 'transient') add('general', 'Large eddy simulation needs a transient run.');
    if (s.models.visc === 'les' && A.geo.dim === 2) add('models', 'Large eddies are three-dimensional. Extrude the mesh to 3D for a meaningful result.');
    const quietNow = still(),
      Re = quietNow ? 0 : reynolds();
    if (quietNow) add('bcs', quietNow);
    if (Re && s.models.visc === 'laminar' && Re.n > (Re.body ? 2e4 : 4000)) add('models', `The Reynolds number is about ${big(Re.n)}, where this flow is normally turbulent, but the model is Laminar. SST k-omega suits most cases; a laminar run may never settle.`);
    if (Re && !/^(laminar|inviscid)$/.test(s.models.visc) && Re.n < 1000) add('models', `The Reynolds number is about ${big(Re.n)}. That is laminar, so a turbulence model adds mixing that is not there.`);
    if (s.general.gravity.some(v => +v) && s.material.density === 'constant' && !s.vof) add('general', 'Gravity has no effect while the density is constant.');
    if (!(s.ref.U > 0)) add('ref', 'The reference velocity is zero, so coefficients cannot be computed.');
    if (A.courant > 20 && transient()) add('run', `The Courant number is ${fmt(A.courant, 2)}. A smaller time step size would follow the flow better.`);
    if (A.setupError) add(A.badGo || 'run', A.setupError, true);
    for (const p in A.bad) {
      const K = keys(p);
      add(K[0] === 'bc' ? 'bc:' + K[1] : K[0] === 'cells' ? 'cell:' + K[1] : panelOf(p), A.bad[p] + (/^(bc|cells)$/.test(K[0]) ? ` (${K[1]})` : ''), true);
    }
    for (const f of MR.schema.issues || [])
      try {
        out.push(...(f(s, A.geo) || []).map(i => ({ ...i, text: MR.wording(i.text) })));
      } catch (e) {
        /* an add-on's check must not break the page */
      }
    return out;
  }
  const blockers = () => issues().filter(i => i.block);
  const panelOf = path => (MR.schema.panels.find(p => !p.of && (p.fields || []).some(f => f.path === path)) || { id: 'run' }).id;

  /* ================= 5 log and commands ================= */
  let mute = 0;
  function log(text, kind = 'info') {
    const box = $('#log');
    if (!box || !text || (mute && kind !== 'err')) return;
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 40,
      last = box.lastElementChild;
    if (kind === 'cmd') taped.push(text);
    else if (MR.wording) text = MR.wording(String(text));
    for (const line of String(text).split('\n')) box.append(h('p.' + kind, {}, line));
    while (box.childElementCount > 600) box.firstElementChild.remove();
    if (stick || !last) box.scrollTop = box.scrollHeight;
    // an answer someone just asked for is shown over the page while the console is folded or on another tab
    if (/^(info|ok|warn)$/.test(kind) && !A.running && !quiet && performance.now() - asked < 2500 && ($('#console').classList.contains('shut') || (innerWidth < 640 && document.body.dataset.tab !== 'console'))) {
      told = performance.now() - told.at < 900 ? { at: performance.now(), text: told.text + '\n' + text } : { at: performance.now(), text: String(text) };
      toast(told.text.split('\n').slice(0, 14).join('\n'), 7000);
    }
  }
  let asked = -1e9, // when a button, key or menu was last used
    told = { at: -1e9, text: '' };
  for (const e of ['pointerdown', 'keydown']) addEventListener(e, () => (asked = performance.now()), true);
  const taped = []; // every command so far, clicked or typed: what the script window offers
  // what a click would have been, typed: teaches the commands and makes scripts easy to copy
  let quiet = 0;
  const echo = text => {
    if (!quiet) log(text, 'cmd');
  };
  // do what a line in the console does, and show the line there
  async function doLine(line) {
    echo(line);
    const w = words(line);
    await COMMANDS[w[0]].run(w.slice(1), line.slice(w[0].length));
  }
  const words = s => [...s.matchAll(/"([^"]*)"|(\S+)/g)].map(m => (m[1] !== undefined ? m[1] : m[2]));
  const pairs = list => {
    const o = {},
      rest = [];
    for (const w of list) {
      const m = /^([A-Za-z]\w*)=(.*)$/.exec(w);
      if (m) o[m[1]] = m[2];
      else rest.push(w);
    }
    return [o, rest];
  };
  const point = s => {
    const p = String(s)
      .split(',')
      .map(Number);
    if (p.length < 2 || p.some(v => !isFinite(v))) throw Error('Write a point as x,y or x,y,z without spaces.');
    return [p[0], p[1], p[2] || 0];
  };
  const onOff = (w, was) => (w === undefined ? !was : /^(on|yes|true|1)$/i.test(w));
  const lower = s => String(s).toLowerCase();
  // short and foreign names of results
  const FIELD_SAME = { speed: 'velocity-magnitude', velocity: 'velocity-magnitude', vel: 'velocity-magnitude', u: 'x-velocity', v: 'y-velocity', w: 'z-velocity', p: 'pressure', cp: 'pressure-coefficient', t: 'temperature', mach: 'mach-number', k: 'turbulent-kinetic-energy', tke: 'turbulent-kinetic-energy', 'turb kinetic energy': 'turbulent-kinetic-energy', epsilon: 'turbulent-dissipation', 'turb diss rate': 'turbulent-dissipation', omega: 'specific-dissipation', 'specific diss rate': 'specific-dissipation', 'viscosity turb': 'turbulent-viscosity', yplus: 'y-plus', 'y+': 'y-plus', 'y plus': 'y-plus', 'wall shear': 'wall-shear-stress', 'skin friction coef': 'skin-friction-coefficient', cf: 'skin-friction-coefficient', 'heat flux': 'wall-heat-flux', 'vorticity mag': 'vorticity', 'vorticity magnitude': 'vorticity', 'cell size': 'cell-volume' };
  const near = (word, list) => {
    // forgiving name match: exact, then start, then inside
    const w = lower(word).replace(/[\s_]+/g, '-');
    return list.find(x => lower(x) === w) || list.find(x => lower(x).startsWith(w)) || list.find(x => lower(x).includes(w));
  };
  const zoneNames = () => (A.geo ? A.geo.zones.map(z => z.name) : []),
    zoneOf = w => {
      const z = near(w, zoneNames());
      if (!z) throw Error(`There is no boundary called "${w}". You have: ${zoneNames().join(', ')}.`);
      return z;
    },
    fieldOf = w => {
      if (String(w).startsWith('=')) return w;
      const L = shownFields(),
        q = flat(w).replace(/^(the|static) (?=\w)/, '').replace(/\bvelocity mag$/, 'velocity magnitude'),
        same = FIELD_SAME[q],
        names = f => [f.id, f.label, ...(f.alias || [])].map(flat),
        f = L.find(f => names(f).includes(q)) || (same && L.find(f => f.id === same)) || L.find(f => names(f).some(n => n.startsWith(q))) || (q.length > 2 && L.find(f => names(f).some(n => n.includes(q))));
      if (!f) {
        const off = MR.schema.fields.find(f => names(f).includes(q) || f.id === same);
        throw Error(off ? `${off.label} is not part of this case. Turn on the model that solves for it first.` : `There is no result called "${w}". Try: ${L.slice(0, 8).map(f => f.id).join(', ')}.`);
      }
      return f.id;
    },
    need = (v, use) => {
      if (v === undefined || v === '') throw Error('Write it like this: ' + use);
      return v;
    };
  const allFields = () => MR.schema.panels.flatMap(p => (p.fields || []).filter(f => f.path)),
    findField = path => {
      const K = keys(path);
      if (K[0] === 'bc') return (MR.schema.bc[(A.setup.bc[K[1]] || {}).type] || []).find(f => f.path === K.slice(2).join('.'));
      if (K[0] === 'cells') return MR.schema.cell.find(f => f.path === K.slice(2).join('.'));
      return allFields().find(f => f.path === path);
    };
  // turn typed text into the kind of value a setting holds
  function coerce(path, text, f = findField(path), bare = 'stored') {
    const was = get(path);
    if (f && f.type === 'select') {
      const ids = f.options.map(o => o[0]),
        v = near(text, ids) || (f.options.find(o => lower(o[1]).startsWith(lower(text))) || [])[0];
      if (v === undefined) throw Error(`${f.label} can be: ${ids.join(', ')}.`);
      return v;
    }
    if ((f && f.type === 'bool') || typeof was === 'boolean') return onOff(text, was);
    if ((f && f.type === 'vec3') || Array.isArray(was)) {
      const v = text.trim().split(/[\s,]+/).map(Number);
      if (v.length < 2 || v.some(q => !isFinite(q))) throw Error('This needs numbers for x, y and z.');
      return [v[0], v[1], v[2] || 0];
    }
    if (f && /^(expr|number)$/.test(f.type) && text.trim() === '') {
      if (f.opt || f.def !== undefined) return undefined;
      const K = keys(path),
        d = K[0] === 'bc' ? (MR.defaultBC((A.setup.bc[K[1]] || {}).type, K[1]) || {})[K[2]] : K[0] === 'cells' ? 0 : K.reduce((o, k) => (o || {})[k], MR.defaultSetup());
      if (d === 0) return 0; // an empty flux, force or gauge pressure means none
      if (d !== undefined || f.type === 'number') throw Error('This needs a value.');
      return undefined;
    }
    if (f && f.type === 'expr') {
      const r = U.read(text, f.unit, { expr: true, bare });
      if (!r.ok) throw Error(r.error);
      if (r.note) coerce.note = r.note;
      if (r.expr === undefined) return r.value;
      check(r.expr);
      return r.expr;
    }
    if ((f && f.type === 'number') || typeof was === 'number') {
      const r = U.read(text, f && f.unit, { bare }),
        v = r.value;
      if (!r.ok || v === undefined) throw Error(r.error || `"${text}" is not a number.`);
      if (r.note) coerce.note = r.note;
      if (f && f.min !== undefined && v < f.min) throw Error(`${f.label} cannot be below ${fmt(f.min)}.`);
      if (f && f.max !== undefined && v > f.max) throw Error(`${f.label} cannot be above ${fmt(f.max)}.`);
      return v;
    }
    return isNum(text) ? +text : text;
  }
  // formulas are read with the engine's own parser, and tried once so unknown names show at once
  function check(text) {
    const e = MR.expr(text);
    e({ x: 0.1, y: 0.1, z: 0.1, t: 0.1, iter: 1, u: 1, v: 1, w: 1, T: 300, p: 0, V: 1, rho: 1, mu: 1, mut: 1, k: 1, s: 0 });
    return e;
  }

  /* ---------- the commands. Names follow the menus and the outline; older and other common words are accepted too (SAME, HABITS) ---------- */
  const splitOn = w => {
    // 'static pressure on wall-1 wall-2' -> the words before 'on' and those after it
    const i = w.findIndex(x => /^(on|at|in|over|for)$/i.test(x));
    return i < 0 ? [w, []] : [w.slice(0, i), w.slice(i + 1)];
  };
  const HOWS = { 'area-average': 'area', 'mass-average': 'mass', min: 'min', max: 'max', integral: 'integral', 'mass-flow': 'flow', 'volume-flow': 'vflow', area: 'size', 'volume-average': 'mean', 'volume-mass-average': 'mass', 'volume-integral': 'integral', 'volume-min': 'min', 'volume-max': 'max', volume: 'size' },
    VOLS = /^volume(-(average|mass-average|integral|min|max))?$/, // over cells, not over a surface
    HOW_SAME = { 'volume-flow-rate': 'volume-flow', 'volumetric-flow-rate': 'volume-flow', average: 'area-average', mean: 'area-average', avg: 'area-average', mass: 'mass-average', minimum: 'min', maximum: 'max', 'facet-minimum': 'min', 'facet-maximum': 'max', 'mass-flow-rate': 'mass-flow', 'area-weighted-average': 'area-average', 'area-weighted-avg': 'area-average', 'mass-weighted-average': 'mass-average', 'mass-weighted-avg': 'mass-average', 'volume-avg': 'volume-average', 'volume-minimum': 'volume-min', 'volume-maximum': 'volume-max' };
  const COMMANDS = {
    help: {
      use: 'help [command]',
      text: 'Lists the commands, or explains one.',
      words: () => Object.keys(COMMANDS),
      run([c]) {
        if (c) {
          const k = COMMANDS[lower(c)] ? lower(c) : SAME[lower(c)] || near(c, Object.keys(COMMANDS)),
            d = COMMANDS[k];
          if (!d) throw Error(`There is no command "${c}".`);
          const also = Object.keys(SAME).filter(s => SAME[s] === k);
          return log(`${d.use}\n  ${d.text}${d.eg ? '\n  Example: ' + d.eg : ''}${also.length ? '\n  Also: ' + also.join(', ') : ''}`);
        }
        log(
          Object.entries(COMMANDS)
            .map(([k, d]) => '  ' + d.use.padEnd(52) + d.text)
            .join('\n') + '\nPress Tab to complete a word. Ctrl K searches everything. Close guesses are answered with the exact command.'
        );
      }
    },
    /* ----- files ----- */
    open: {
      use: 'open <example | outline entry>',
      text: 'Opens a ready-made example, or shows a part of the outline.',
      eg: 'open airfoil',
      words: () => [...MR.schema.examples.map(x => x.id), ...entries().flatMap(([, L]) => L.map(p => lower(p.title).replace(/\s+/g, '-')))],
      async run(w) {
        const q = need(w.join(' '), 'open airfoil'),
          id = near(q, MR.schema.examples.map(x => x.id)) || (MR.schema.examples.find(x => flat(x.title).startsWith(flat(q))) || {}).id,
          exact = id && lower(id) === lower(q),
          p = !exact && entryNamed(q);
        if (p) return select(p.id);
        const x = MR.schema.examples.find(x => x.id === id);
        if (!x) throw Error('The examples are: ' + MR.schema.examples.map(x => x.id).join(', ') + '.');
        await openExample(x, { echo: false });
      }
    },
    read: {
      use: 'read <case | mesh>',
      text: 'Asks for a file and reads it: a saved case with its results, or a mesh.',
      words: () => ['case', 'mesh'],
      run([k]) {
        pickFile(/^(mesh|grid)/i.test(k || '') ? readable().join(',') + ',.zip,.stl' : '', f => act(openFile(f)));
        log(`Choose the ${/^(mesh|grid)/i.test(k || '') ? 'mesh' : 'case'} file in the window that opens. If none opens, use File, ${/^(mesh|grid)/i.test(k || '') ? 'Read Mesh' : 'Read Case and Data'}.`);
      }
    },
    write: {
      use: 'write <case | mesh | picture | plot | ...>',
      text: 'Saves the case with its results, the mesh, a picture, the plot data, or another format.',
      words: () => ['case', 'mesh', 'picture', 'plot', ...Object.keys(MR.exporters || {})],
      run([k]) {
        const a = lower(k || 'case');
        if (/^(case|data|all)/.test(a)) return saveCase();
        if (/^(mesh|grid)$/.test(a)) return exportWith('msh');
        if (/^(plot|csv)$/.test(a)) return savePlot();
        if (/^(picture|image|png)$/.test(a)) return savePicture();
        const id = near(a, Object.keys(MR.exporters || {}));
        if (!id) throw Error('You can write: case, mesh, picture, plot' + Object.keys(MR.exporters || {}).map(x => ', ' + x).join('') + '.');
        return exportWith(id);
      }
    },
    script: { use: 'script', text: 'Opens the script window, to run or copy a list of commands.', run: () => scriptSheet() },
    /* ----- mesh ----- */
    new: {
      use: 'new <shape> [name=value ...]',
      text: 'Builds a mesh from a shape and starts a new case.',
      eg: 'new cylinder D=0.05 n=80',
      words: () => MR.templates.map(t => t.id),
      async run(w) {
        const [o, [id]] = pairs(w),
          t = near(need(id, 'new cylinder D=0.05'), MR.templates.map(t => t.id));
        if (!t) throw Error('The shapes are: ' + MR.templates.map(t => t.id).join(', ') + '.');
        if (templateOf(t).sketch) return select('mesh', { template: t });
        if (!(await leave(NEW_SHAPE, 'Build Mesh'))) return;
        A.name = templateOf(t).name;
        await buildMesh({ template: t, params: numbers(o) });
        settled();
      }
    },
    mesh: {
      use: 'mesh <check | quality | name=value ... | ...>',
      text: 'Checks or changes the mesh. Also: mesh scale <k>, mesh mark <name> <condition>, mesh periodic <a> <b>, mesh space <planar | axisymmetric>, mesh extrude <depth> [cells].',
      eg: 'mesh n=120 hmax=1',
      words: a => (a.length > 1 && a[0] === 'periodic' ? zoneNames() : ['check', 'quality', 'scale', 'mark', 'periodic', 'space', 'extrude', ...(A.recipe && A.recipe.template ? templateOf(A.recipe.template).params.map(p => p.k + '=') : [])]),
      async run(w, rest) {
        const a = lower(w[0] || 'check');
        if (!A.geo) throw Error('Build or read a mesh first.');
        if (a === 'check') return meshCheck();
        if (/^(quality|info|size)$/.test(a)) return log(qualityText());
        if (a === 'mark') return changeMesh({ op: 'mark', name: need(w[1], 'mesh mark filter x > 0.4 && x < 0.5'), expr: need(rest.replace(/^\s*mark\s+("[^"]*"|\S+)\s*/i, ''), 'mesh mark filter x > 0.4 && x < 0.5'), type: 'fluid' });
        if (a === 'periodic') return changeMesh({ op: 'periodic', a: zoneOf(need(w[1], 'mesh periodic inlet outlet')), b: zoneOf(need(w[2], 'mesh periodic inlet outlet')) });
        if (a === 'space') return setSpace(/^axi/i.test(need(w[1], 'mesh space axisymmetric')), false);
        if (a === 'scale') {
          const k = +need(w[1], 'mesh scale 0.001');
          if (!(k > 0)) throw Error('Write it like this: mesh scale 0.001');
          return changeMesh({ op: 'scale', k });
        }
        if (!A.recipe || !A.recipe.template) throw Error('This mesh was read from a file, so it has no shape settings to change.');
        const p = a === 'extrude' ? { depth: +need(w[1], 'mesh extrude 0.1 8'), nz: +w[2] || 8 } : numbers(pairs(w)[0]);
        if (!Object.keys(p).length) throw Error(`I don't know "mesh ${w[0]}". Try: mesh check, mesh quality, mesh scale 0.001, or a setting such as mesh n=120.`);
        if (!(await mayDrop(NEW_MESH, 'Rebuild Mesh'))) return;
        await buildMesh({ ...A.recipe, params: { ...A.recipe.params, ...p } }, { keep: true });
      }
    },
    'mesh-part': {
      use: 'mesh-part [name=value ...]',
      text: 'Meshes the part that is open, a CAD or STL file, again with other settings.',
      eg: 'mesh-part size=0.01 layers=8',
      async run(w) {
        const r = A.recipe || {};
        if (!r.template || !(r.template === 'cad' || (templateOf(r.template) || {}).stl)) throw Error('Open the part first, with Read Case and Data or CAD Part, and mesh it once.');
        if (!(await mayDrop(NEW_MESH, 'Rebuild Mesh'))) return;
        await buildMesh({ ...r, params: { ...r.params, ...numbers(pairs(w)[0]) } }, { keep: true });
      }
    },
    /* ----- setup ----- */
    set: {
      use: 'set <setting> <value>',
      text: 'Changes any setting by its path.',
      eg: 'set models.visc sst',
      words: a => (a.length < 2 ? allFields().map(f => f.path) : optionWords(a[0])),
      run(w, rest) {
        const path = near(need(w[0], 'set models.visc sst'), allFields().map(f => f.path)) || w[0],
          text = rest.replace(/^\s*\S+\s*/, '');
        if (get(path) === undefined && !findField(path)) {
          const z = zoneNames().find(n => lower(n) === lower(w[0]));
          if (z) throw Error(`${z} is a ${lower(typeLabel(A.setup.bc[z].type))}, which has: ${visible(MR.schema.bc[A.setup.bc[z].type] || [], A.setup.bc[z]).filter(f => f.path).map(f => lower(f.label)).join(', ') || 'nothing to set'}. Change the type with: boundary ${quote(z)} type velocity-inlet`);
          throw Object.assign(Error(`There is no setting "${w[0]}". Press Tab after "set" to see them.`), { near: true });
        }
        set(path, coerce(path, need(text, 'set ' + path + ' <value>')), { echo: false });
      }
    },
    get: {
      use: 'get <setting>',
      text: 'Shows a setting.',
      words: () => allFields().map(f => f.path),
      run([p]) {
        const path = near(need(p, 'get models.visc'), allFields().map(f => f.path)) || p,
          v = get(path),
          f = findField(path);
        if (v === undefined) throw Error(`There is no setting "${p}".`);
        log(`${path} = ${typeof v === 'object' ? JSON.stringify(v) : v}${f && f.unit ? ' ' + f.unit : ''}`);
      }
    },
    boundary: {
      use: 'boundary [zone] [type <type> | <field> <value> | copy <zones>]',
      text: 'Lists the boundary conditions, shows one, or changes it.',
      eg: 'boundary inlet U 2.5',
      words: a => {
        const b = a.length > 1 && A.setup && A.setup.bc[near(a[0], zoneNames())];
        if (a.length < 2) return zoneNames();
        if (a.length === 2) return ['type', 'copy', ...(MR.schema.bc[b.type] || []).filter(f => f.path).map(f => f.path)];
        return a[1] === 'copy' ? zoneNames() : a[1] === 'type' ? MR.schema.bcTypes.map(t => t[0]) : optionWords('bc.' + near(a[0], zoneNames()) + '.' + a[1]);
      },
      run(w, rest) {
        if (!w.length) return log(zoneNames().map(z => '  ' + z.padEnd(24) + typeLabel(A.setup.bc[z].type)).join('\n'));
        const z = zoneOf(w[0]),
          b = A.setup.bc[z];
        if (w.length === 1) return log(z + '\n' + Object.entries(b).map(([k, v]) => '  ' + k.padEnd(10) + v).join('\n'));
        if (w[1] === 'copy') return copyBC(z, w.slice(2).filter(q => lower(q) !== 'to').map(zoneOf), false);
        const text = rest.replace(/^\s*("[^"]*"|\S+)\s+\S+\s*/, '');
        if (w[1] === 'type') {
          const t = typeOf(need(text, 'boundary inlet type velocity-inlet'));
          if (!t || !typesFor(z).some(q => q[0] === t)) throw Error('The types for ' + z + ' are: ' + typesFor(z).map(t => t[0]).join(', ') + '.');
          return setType(z, t, { echo: false });
        }
        const F = (MR.schema.bc[b.type] || []).filter(f => f.path),
          known = F.map(f => f.path),
          k = known.includes(w[1]) ? w[1] : near(w[1], known) || (F.find(f => flat(f.label).startsWith(flat(w[1]))) || {}).path;
        if (!k) throw Error(`A ${lower(typeLabel(b.type))} has: ${known.join(', ')}.`);
        const path = 'bc.' + z + '.' + k;
        set(path, coerce(path, need(text, `boundary ${z} ${k} <value>`)), { echo: false });
      }
    },
    'cell-zone': {
      use: 'cell-zone <zone> <field> <value>',
      text: 'Changes a cell zone condition, such as making a zone porous.',
      eg: 'cell-zone filter porous on',
      words: a => (a.length < 2 ? Object.keys((A.setup || {}).cells || {}) : MR.schema.cell.filter(f => f.path).map(f => f.path)),
      run(w, rest) {
        const names = Object.keys(A.setup.cells);
        if (!w.length) return log(A.geo.cellZones.map(z => '  ' + z.name.padEnd(24) + cellNote(z)).join('\n'));
        const z = near(w[0], names);
        if (!z) throw Error('The cell zones are: ' + names.join(', ') + '.');
        const known = MR.schema.cell.filter(f => f.path).map(f => f.path),
          k = near(need(w[1], 'cell-zone ' + z + ' porous on'), known);
        if (!k) throw Error('A cell zone has: ' + known.join(', ') + '.');
        set('cells.' + z + '.' + k, coerce('cells.' + z + '.' + k, rest.replace(/^\s*("[^"]*"|\S+)\s+\S+\s*/, '')), { echo: false });
      }
    },
    material: {
      use: 'material <name>',
      text: 'Fills in the properties of a known fluid.',
      eg: 'material water',
      words: () => library('fluid').map(m => m.id),
      run(w, rest) {
        const L = library('fluid'),
          q = lower(need(rest.trim(), 'material water')),
          m = L.find(m => lower(m.id) === q || lower(m.name) === q) || L.find(m => lower(m.name).startsWith(q)) || L.find(m => lower(m.name).includes(q));
        if (!m) throw Error(`No material matches "${rest.trim()}".`);
        useMaterial(m, false);
      }
    },
    'compute-from': { use: 'compute-from <boundary>', text: 'Takes the reference velocity and density from a boundary.', words: zoneNames, run: ([z]) => computeRef(zoneOf(need(z, 'compute-from inlet')), false) },
    /* ----- solution ----- */
    monitor: {
      use: 'monitor <drag | lift | moment | force-x> <wall ...>',
      text: 'Adds a report definition to watch while solving. Also: monitor <result> [max | min | mass-average | integral] on <surface>, monitor <result> at x,y, monitor mass-flow on <surface>, monitor volume-average <result>. Add name="..." or angle=... if you like.',
      eg: 'monitor temperature on outlet',
      words: a => (a.length < 2 ? ['drag', 'lift', 'moment', 'force-x', 'force-y', 'mass-flow', 'volume-flow', 'volume-average', ...shownFields().map(f => f.id)] : surfaces().map(s => s.name)),
      run(w0) {
        const [o, w] = pairs(w0),
          a = lower(need(w[0], 'monitor drag body')),
          add = (m, name) => addMonitor({ ...m, name: o.name || name }, false),
          on1 = L => (L.length ? L.filter(x => lower(x) !== 'on') : walls()).map(zoneOf);
        if (/^(drag|lift)$/.test(a)) return add({ kind: 'coef', dir: a, angle: +o.angle || 0, zones: on1(w.slice(1)) }, a === 'drag' ? 'Drag Coefficient' : 'Lift Coefficient');
        if (a === 'moment') {
          const k = /^[xyz]$/i.test(w[1] || '') ? lower(w[1]) : 'z';
          return add({ kind: 'moment', axis: k, zones: on1(w.slice(/^[xyz]$/i.test(w[1] || '') ? 2 : 1)) }, 'Moment Coefficient' + (is3() ? ' about ' + k.toUpperCase() : ''));
        }
        if (/^force-[xyz]$/.test(a)) {
          const z = on1(w.slice(1));
          return add({ kind: 'force', dir: a.slice(6), zones: z }, `Force, ${a.slice(6).toUpperCase()} on ${z.join(', ')}`);
        }
        if (VOLS.test(a) && a !== 'volume') {
          const f = fieldOf(need(w.slice(1).join(' '), 'monitor volume-average temperature'));
          return add({ kind: 'volume', field: f, how: HOWS[a] }, `${fieldLabel(f)} over the Volume`);
        }
        const at = w.findIndex(x => lower(x) === 'at'),
          [f0, on] = splitOn(w);
        if (at > 0 && /^-?[\d.]+,/.test(w[at + 1] || '')) {
          const f = fieldOf(w.slice(0, at).join(' '));
          return add({ kind: 'point', field: f, point: point(w[at + 1]) }, `${fieldLabel(f)} at ${w[at + 1]}`);
        }
        const s = surfaceOf(need(on[0] || (f0.length > 1 ? f0.pop() : ''), 'monitor temperature on outlet'));
        if (/^(mass|volum\w*)-?flow/.test(a)) return add({ kind: a[0] === 'm' ? 'flow' : 'vflow', ...onSurface(s) }, `${a[0] === 'm' ? 'Mass' : 'Volume'} Flow Rate on ${s.name}`);
        const last = lower(f0[f0.length - 1] || ''),
          how = f0.length > 1 && !VOLS.test(last) && HOWS[HOW_SAME[last] || last];
        if (how) f0.pop();
        const f = fieldOf(f0.join(' '));
        add({ kind: 'surface', field: f, ...onSurface(s), how: how || 'area' }, `${how === 'max' ? 'Maximum ' : how === 'min' ? 'Minimum ' : ''}${fieldLabel(f)} on ${s.name}`);
      }
    },
    initialize: {
      use: 'initialize [hybrid | standard [from <boundary>] | previous] [u=... T=...]',
      text: 'Starts the solution over from a fresh first guess.',
      eg: 'initialize standard from inlet',
      words: a => (a.includes('from') ? zoneNames() : ['hybrid', 'standard', 'previous', 'from']),
      async run(w) {
        const [o, [mode, ...more]] = pairs(w),
          from = lower(mode || '') === 'from' ? more[0] : more.length ? more[more.length - 1] : null;
        if (mode || Object.keys(o).length) {
          remember('init');
          const id = { hybrid: 'hybrid', standard: 'values', values: 'values', from: 'values', previous: 'previous', last: 'previous', inlet: 'inlet', formula: 'expr', expr: 'expr' }[lower(mode || 'values')];
          if (!id) throw Error('Write it like this: initialize hybrid, initialize previous, or initialize standard from inlet');
          A.setup.init = { ...A.setup.init, mode: id, ...numbers(o) };
          if (from) await computeInit(zoneOf(from), false);
          changed('init');
        }
        quiet++;
        try {
          await startOver();
        } finally {
          quiet--;
        }
      }
    },
    patch: {
      use: 'patch <variable> <value> [in <cell zone>] [where <condition>]',
      text: 'Changes one variable in part of the flow without starting over.',
      eg: 'patch temperature 350 where x < 0.1',
      words: a => (a.length < 2 ? patchable().map(p => p[0]) : a.includes('in') ? A.geo.cellZones.map(z => z.name) : ['in', 'where']),
      run(w, rest) {
        const m = /^\s*(.+?)\s+(?:to\s+|=\s*)?([-+(]?[\d.(][^\s]*|"[^"]+")(?:\s+in\s+("[^"]*"|\S+))?(?:\s+where\s+(.+))?\s*$/i.exec(rest);
        if (!m) throw Error('Write it like this: patch temperature 350 where x < 0.1');
        const v = patchable().find(p => [p[0], p[1]].some(n => flat(n) === flat(m[1]))) || patchable().find(p => flat(p[1]).includes(flat(m[1])) || p[0].includes(lower(m[1])));
        if (!v) throw Error('You can patch: ' + patchable().map(p => p[0]).join(', ') + '.');
        const cells = m[3] ? near(m[3].replace(/"/g, ''), A.geo.cellZones.map(z => z.name)) : '';
        if (m[3] && !cells) throw Error('The cell zones are: ' + A.geo.cellZones.map(z => z.name).join(', ') + '.');
        return patchFlow({ field: v[0], value: m[2].replace(/"/g, ''), cells, where: m[4] || '' }, false);
      }
    },
    calculate: {
      use: 'calculate [count]',
      text: 'Runs iterations, or time steps in a transient case.',
      eg: 'calculate 300',
      async run([n]) {
        if (n !== undefined && !(+n > 0)) throw Error('Write it like this: calculate 300');
        const r = await run({ n: n ? +n : undefined, echo: false });
        if (r && r.why === 'error') throw Error('The run ended early.');
      }
    },
    stop: { use: 'stop', text: 'Stops the run after the current iteration.', run: () => stop() },
    'check-case': { use: 'check-case', text: 'Looks for settings that do not fit together.', run: () => checkCase() },
    /* ----- results ----- */
    display: {
      use: 'display <mesh | contour ... | vectors | pathlines | ...>',
      text: 'Shows one of the graphics.',
      eg: 'display contour pressure',
      words: a => (a.length < 2 ? ['mesh', 'contour', 'vectors', 'pathlines', 'particle-tracks'] : /^contour/.test(a[0]) ? shownFields().map(f => f.id) : []),
      run(w, rest) {
        const a = lower(w[0] || 'mesh'),
          more = rest.replace(/^\s*\S+\s*/, '');
        go('graphics');
        if (/^(mesh|grid)/.test(a)) return viewSet({ fill: false, mesh: true }, false);
        if (/^contour/.test(a)) return COMMANDS.contour.run(w.slice(1), ' ' + (more || A.view.field));
        if (/^vector/.test(a)) return viewSet({ vectors: { on: true } }, false);
        if (/^(path|stream)/.test(a)) return COMMANDS.pathlines.run(w.length > 1 ? w.slice(1) : ['on']);
        if (/^particle/.test(a)) return COMMANDS['particle-tracks'].run(w.length > 1 ? w.slice(1) : ['on']);
        if (/^resid/.test(a)) return showPane('residuals');
        return COMMANDS.contour.run(w, rest);
      }
    },
    contour: {
      use: 'contour <result | off>',
      text: 'Colors the picture by a result, or by your own formula after an equals sign.',
      eg: 'contour =sqrt(u^2+v^2)/2',
      words: () => ['off', ...shownFields().map(f => f.id)],
      run(w, rest) {
        const t = need(rest.trim().replace(/^(of|by)\s+/i, ''), 'contour pressure');
        go('graphics');
        if (/^(off|none)$/i.test(t)) return viewSet({ fill: false }, false);
        if (/^on$/i.test(t)) return viewSet({ fill: true }, false);
        if (t.startsWith('=')) check(t.slice(1));
        return showField(t.startsWith('=') ? t : fieldOf(t), false);
      }
    },
    range: {
      use: 'range <min> <max> | auto',
      text: 'Sets the ends of the color scale.',
      words: () => ['auto'],
      run([a, b]) {
        if (!a || lower(a) === 'auto') return viewSet({ range: null }, false);
        const u = (fieldInfo(A.view.field) || {}).unit,
          r = [a, need(b, 'range 0 1.5')].map(t => U.read(t, u, { bare: 'stored' }).value);
        if (r.includes(undefined) || r[0] >= r[1]) throw Error('Write the lower value first, then the higher one.');
        return viewSet({ range: r }, false);
      }
    },
    levels: { use: 'levels <count | smooth>', text: 'Splits the colors into flat levels, or blends them.', words: () => ['20', 'smooth'], run: ([n]) => viewSet({ bands: clamp(Math.round(+n) || 0, 0, 100) }, false) },
    colormap: {
      use: 'colormap <name>',
      text: 'Chooses the colors: classic (blue to red), current, thermal, diverging or gray.',
      words: () => MR.Viewer.maps.map(m => m.id),
      run([m]) {
        const id = near(/^rainbow|^jet|^bgrb?/i.test(m || '') ? 'classic' : need(m, 'colormap classic'), MR.Viewer.maps.map(m => m.id));
        if (!id) throw Error('The colormaps are: ' + MR.Viewer.maps.map(m => m.id).join(', ') + '.');
        return viewSet({ map: id, ownMap: true }, false);
      }
    },
    'node-values': { use: 'node-values <on | off>', text: 'Blends colors between cells, or gives each cell one flat color.', words: () => ['on', 'off'], run: ([w]) => viewSet({ smooth: onOff(w, A.view.smooth) }, false) },
    'log-scale': { use: 'log-scale <on | off>', text: 'Spreads the colors by powers of ten.', words: () => ['on', 'off'], run: ([w]) => viewSet({ log: onOff(w, A.view.log) }, false) },
    edges: { use: 'edges <on | off>', text: 'Draws the mesh edges over the picture, or hides them.', words: () => ['on', 'off'], run: ([w]) => viewSet({ mesh: onOff(w, A.view.mesh) }, false) },
    'zone-names': { use: 'zone-names <on | off>', text: 'Labels the boundary zones in the picture.', words: () => ['on', 'off'], run: ([w]) => viewSet({ names: onOff(w, A.view.names) }, false) },
    hide: { use: 'hide <boundary>', text: 'Hides a boundary of a 3D mesh. show-only keeps just the ones you name; show-all brings every wall back.', words: zoneNames, run: w => viewSet({ zones: Object.fromEntries(w.map(z => [zoneOf(z), false])) }, false) },
    'show-only': { use: 'show-only <boundary ...>', text: 'Shows only these boundaries of a 3D mesh.', words: zoneNames, run: w => showOnly(w.map(zoneOf), false) },
    'show-all': { use: 'show-all', text: 'Shows the usual boundaries again.', run: () => showOnly(null, false) },
    fit: { use: 'fit [boundary]', text: 'Fits the picture to everything, or to one boundary.', words: zoneNames, run: ([z]) => V.fit(z ? zoneOf(z) : undefined) },
    view: {
      use: 'view <front | top | right | iso ...>',
      text: 'Turns a 3D picture.',
      words: () => ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'],
      run: ([d]) => V.view(near(need(d, 'view iso'), ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso']) || 'iso')
    },
    vectors: { use: 'vectors <on | off> [count]', text: 'Draws velocity vectors.', words: () => ['on', 'off'], run: ([w, n]) => viewSet({ vectors: { on: onOff(w, A.view.vectors.on), ...(+n ? { n: +n } : {}) } }, false) },
    pathlines: {
      use: 'pathlines from <surface> [count] | at x,y | off',
      text: 'Draws the paths the fluid follows.',
      eg: 'pathlines from inlet 30',
      words: a => (a[0] === 'from' ? surfaces().map(s => s.name) : ['from', 'at', 'off']),
      run([a, b, n]) {
        if (!a || /^(off|on)$/i.test(a)) return viewSet({ lines: { on: a ? lower(a) === 'on' : !A.view.lines.on } }, false);
        if (lower(a) === 'at') return viewSet({ lines: { on: true, from: 'point', point: point(need(b, 'pathlines at 0.5,0.2')), ...(+n ? { n: +n } : {}) } }, false);
        const from = lower(a) === 'from';
        return viewSet({ lines: { on: true, ...releaseFrom(surfaceOf(from ? need(b, 'pathlines from inlet 30') : a)), ...(+(from ? n : b) ? { n: +(from ? n : b) } : {}) } }, false);
      }
    },
    'particle-tracks': {
      use: 'particle-tracks from <surface> [d=2e-5 rho=2000 n=40] | off',
      text: 'Releases particles with drag and reports where they end up.',
      words: a => (a[0] === 'from' ? surfaces().map(s => s.name) : ['from', 'off']),
      run(w) {
        const [o, [a, b]] = pairs(w);
        if (!a || /^(off|on)$/i.test(a)) return viewSet({ particles: { on: !!a && lower(a) === 'on' } }, false);
        return viewSet({ particles: { on: true, ...releaseFrom(surfaceOf(lower(a) === 'from' ? need(b, 'particle-tracks from inlet d=2e-5') : a)), ...numbers(o) } }, false);
      }
    },
    'delete-surface': {
      use: 'delete-surface <name>',
      text: 'Deletes a plane, line or point surface.',
      words: () => surfaces().filter(s => s.kind !== 'zone').map(s => s.name),
      run([n]) {
        const v = A.view,
          q = surfaceOf(need(n, 'delete-surface line-1'));
        if (q.kind === 'zone') throw Error(q.name + ' is a boundary of the mesh and stays.');
        viewSet({ planes: v.planes.filter(p => p.name !== q.name), rakes: v.rakes.filter(p => p.name !== q.name), points: v.points.filter(p => p.name !== q.name) }, false);
      }
    },
    plane: {
      use: 'plane <x | y | z> <position> [name] | off',
      text: 'Creates a plane surface in a 3D flow.',
      words: () => ['x', 'y', 'z', 'off'],
      run([a, p, name]) {
        if (lower(a) === 'off') return viewSet({ planes: [] }, false);
        const add = (origin, normal) => viewSet({ planes: [...A.view.planes.filter(q => q.name !== name), { name: name || freeName('plane'), origin, normal, on: true }] }, false);
        if (/,/.test(a || '') && is3()) return add(point(need(p, 'plane 1,1,0 0,0,0')), point(a)); // any direction: normal, then a point on it
        const i = 'xyz'.indexOf(lower(need(a, 'plane x 0.1')));
        if (i < 0) throw Error('Write it like this: plane x 0.1');
        if (!is3()) throw Error('Planes need a 3D mesh. In 2D, create a line instead: line 0.5,0 0.5,1');
        const o = mid(),
          n = [0, 0, 0];
        n[i] = 1;
        if (p !== undefined) o[i] = +p;
        return add(o, n);
      }
    },
    'iso-surface': {
      use: 'iso-surface <result> <value> | off',
      text: 'Creates the surface, or in 2D the line, where a result has one value.',
      eg: 'iso-surface temperature 320',
      words: () => ['off', ...shownFields().map(f => f.id)],
      run(w) {
        if (!w.length || lower(w[0]) === 'off') return viewSet({ iso: { on: false } }, false);
        const v = w[w.length - 1];
        if (!isNum(v)) throw Error('Write it like this: iso-surface temperature 320');
        return viewSet({ iso: { on: true, field: fieldOf(w.slice(0, -1).join(' ')), value: +v } }, false);
      }
    },
    line: {
      use: 'line x,y x,y [name]',
      text: 'Creates a line surface, for plots, pathlines and averages.',
      eg: 'line 0.5,0 0.5,1',
      run([a, b, n]) {
        const L = { name: n || freeName('line'), a: point(need(a, 'line 0.5,0 0.5,1')), b: point(need(b, 'line 0.5,0 0.5,1')), on: true };
        viewSet({ rakes: A.view.rakes.filter(q => q.name !== L.name).concat(L) }, false);
        log(`Created ${L.name}.`, 'ok');
      }
    },
    point: {
      use: 'point x,y[,z] [name]',
      text: 'Creates a point surface, for report definitions and pathlines.',
      run([p, n]) {
        const P = { name: n || freeName('point'), p: point(need(p, 'point 0.5,0.1')), on: true };
        viewSet({ points: A.view.points.filter(q => q.name !== P.name).concat(P) }, false);
        log(`Created ${P.name}.`, 'ok');
      }
    },
    plot: {
      use: 'plot <result> on <surface> | from x,y to x,y',
      text: 'Draws an XY plot along a boundary or a line. Also: plot residuals.',
      eg: 'plot pressure-coefficient on airfoil',
      words: a => (a.includes('on') ? plottable().map(s => s.name) : a.length > 1 ? ['on', 'from', 'to'] : ['residuals', ...shownFields().map(f => f.id)]),
      async run(w) {
        need(w[0], 'plot pressure on ' + (walls()[0] || zoneNames()[0]));
        if (/^(scaled-?)?residuals?$/i.test(w[0])) return showPane('residuals');
        if (/^monitors?$/i.test(w[0])) return showPane('monitors');
        const i = w.findIndex(x => /^(on|from|along)$/i.test(x)),
          use = 'plot pressure on ' + (walls()[0] || zoneNames()[0]);
        if (i < 1) throw Error('Write it like this: ' + use);
        const f = fieldOf(w.slice(0, i).join(' '));
        if (lower(w[i]) === 'from') await makePlot({ field: f, along: 'line', a: point(need(w[i + 1], 'plot x-velocity from 0,0 to 0,1')), b: point(need(w[i + 3], 'plot x-velocity from 0,0 to 0,1')) });
        else await makePlot({ field: f, ...plotOn(need(w[i + 1], use)), axis: w[i + 2] === 'by' ? w[i + 3] : 'x' });
        go('plot');
      }
    },
    report: {
      use: 'report <forces | fluxes | area-average ... on ... | ...>',
      text: 'Prints forces, fluxes, and surface or volume integrals. Also: mass-average, min, max, integral, mass-flow, area, volume-average.',
      eg: 'report area-average pressure on inlet',
      words: a => (a.length < 2 ? ['forces', 'fluxes', ...Object.keys(HOWS)] : a[0] === 'forces' ? walls() : a.includes('on') ? surfaces().map(s => s.name) : ['on', ...shownFields().map(f => f.id)]),
      async run(w) {
        const a = lower(need(w[0], 'report forces'));
        if (a.startsWith('force')) {
          const z = w.length > 1 ? w.slice(1).filter(x => lower(x) !== 'on').map(zoneOf) : walls(),
            F = await call('report.forces', { zones: z }),
            c = coefs(F);
          rep.zones = z;
          rep.forces = F;
          panelSoon();
          const N = v => fmt(U.to('N')(v), 5);
          return log(`Forces on ${z.join(', ')}\n${columns([['', 'Pressure', 'Viscous', 'Total'], ...['x', 'y', 'z'].slice(0, A.geo.dim).map(k => [`${k.toUpperCase()}, ${U.label('N')}`, N(F['p' + k]), N(F['v' + k]), N(F[k])])])}\n${columns(coefRows(c).map(([n, v]) => [n, fmt(v, 5)]))}`);
        }
        if (/^flux|^mass-balance/.test(a)) {
          const L = await call('report.flux');
          rep.flux = L;
          panelSoon();
          const e = energyOn(),
            sc = A.setup.models.scalar,
            row = (n, z) => [n, U.show(z.mdot, 'kg/s', 5).text, ...(e ? [U.show(z.heat, 'W', 5).text] : []), ...(sc ? [fmt(z.scalar, 5)] : [])],
            sum = k => L.reduce((t, z) => t + (z[k] || 0), 0);
          return log(
            columns([
              ['Boundary', `Mass Flow Rate, ${U.label('kg/s')}`, ...(e ? [`Heat Transfer Rate, ${U.label('W')}`] : []), ...(sc ? ['Tracer'] : [])],
              ...L.filter(z => z.mdot || z.heat || !/wall|symmetry|axis/.test(z.type)).map(z => row(z.name, z)),
              row('Net', { mdot: sum('mdot'), heat: sum('heat'), scalar: sum('scalar') })
            ])
          );
        }
        const how = HOWS[a] ? a : HOW_SAME[a];
        if (!how) throw Error('Write it like this: report area-average pressure on inlet');
        let [f0, on] = splitOn(w.slice(1));
        const vol = VOLS.test(how);
        if (!on.length && f0.length > 1 && !vol) on = [f0.pop()];
        const bare = /^(mass-flow|volume-flow|area|volume)$/.test(how),
          f = bare ? null : fieldOf(need(f0.join(' '), `report ${how} pressure${vol ? '' : ' on inlet'}`)),
          unit = { 'mass-flow': 'kg/s', 'volume-flow': 'm³/s', area: 'm²', volume: 'm³', integral: '', 'volume-integral': '' }[how],
          name = (vol ? VHOW : HOW).find(q => q[0] === HOWS[how])[1],
          say = (list, where, v) => {
            // the same line in the console and on the page that asked
            const t = U.text(v, unit === undefined ? unitOf(f) : unit, 5);
            log(`${where}, ${lower(name)}${bare ? '' : ' of ' + fieldLabel(f)}: ${t}`);
            rep[list].unshift([`${where}: ${name}${bare ? '' : ' of ' + fieldLabel(f)}`, t]);
            rep[list].splice(24);
          };
        if (vol) {
          const cells = on.length ? near(on[0], A.geo.cellZones.map(z => z.name)) : '';
          if (on.length && !cells) throw Error('The cell zones are: ' + A.geo.cellZones.map(z => z.name).join(', ') + '.');
          say('vfound', cells || 'All cell zones', await call('report.volume', { field: f, how: HOWS[how], cells }));
          return panelSoon();
        }
        const S = (on.length ? on : bare ? w.slice(1) : []).map(surfaceOf);
        if (!S.length) throw Error(`Say where: report ${how}${f ? ' ' + f : ''} on ${zoneNames()[0]}`);
        for (const q of S) say('found', q.name, await call('report.surface', { ...target(q), field: f, how: HOWS[how] }));
        panelSoon();
      }
    },
    probe: {
      use: 'probe x,y[,z]',
      text: 'Prints the results at a point.',
      async run([p]) {
        const q = point(need(p, 'probe 0.5,0.1')),
          ids = probeFields(),
          r = await call('probe', { x: q[0], y: q[1], z: q[2], fields: ids });
        if (!r) throw Error('That point is outside the flow.');
        log(ids.map(f => '  ' + fieldLabel(f).padEnd(24) + U.text(r[f], unitOf(f), 5)).join('\n'));
      }
    },
    mouse: { use: 'mouse', text: 'Chooses which mouse button rotates, pans and zooms.', run: () => mouseSheet() },
    undo: { use: 'undo', text: 'Takes back the last change of settings.', run: () => (quiet++, step(true), quiet--) },
    redo: { use: 'redo', text: 'Puts it back.', run: () => (quiet++, step(false), quiet--) },
    stretch: { use: 'stretch <on | off>', text: 'Draws a long thin 2D flow taller, so that it fills the picture.', words: () => ['on', 'off'], run: ([v]) => viewSet({ stretch: onOff(v || 'on', A.view.stretch) }, false) },
    clear: { use: 'clear', text: 'Empties this log.', run: () => $('#log').replaceChildren() }
  };
  // other words for the same commands: earlier names, and what other programs call them
  const SAME = {
    '?': 'help', commands: 'help', example: 'open', examples: 'open', goto: 'open', load: 'read', import: 'read', save: 'write', export: 'write', journal: 'script',
    shape: 'new', create: 'new', grid: 'mesh', bc: 'boundary', boundaries: 'boundary', 'boundary-conditions': 'boundary', cell: 'cell-zone', cells: 'cell-zone', 'cell-zones': 'cell-zone', 'cell-zone-conditions': 'cell-zone',
    materials: 'material', fluid: 'material', reference: 'compute-from', 'report-definition': 'monitor', 'report-definitions': 'monitor', monitors: 'monitor',
    init: 'initialize', initialise: 'initialize', initialization: 'initialize', reset: 'initialize', restart: 'initialize',
    run: 'calculate', iterate: 'calculate', it: 'calculate', solve: 'calculate', go: 'calculate', quit: 'stop', halt: 'stop', interrupt: 'stop',
    contours: 'contour', show: 'contour', color: 'contour', colour: 'contour', bands: 'levels', map: 'colormap', smooth: 'node-values', logscale: 'log-scale', lines: 'edges', names: 'zone-names', look: 'view', views: 'view',
    vector: 'vectors', arrows: 'vectors', streamlines: 'pathlines', streamline: 'pathlines', pathline: 'pathlines', particles: 'particle-tracks', particle: 'particle-tracks',
    iso: 'iso-surface', isosurface: 'iso-surface', slice: 'plane', cut: 'plane', rake: 'line', 'xy-plot': 'plot', forces: 'report', fluxes: 'report', flux: 'report', print: 'report'
  };
  const numbers = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, isNum(v) && !/^0\d+$/.test(v) ? +v : v]));
  const optionWords = path => {
    const f = findField(path);
    return f && f.options ? f.options.map(o => o[0]) : f && f.type === 'bool' ? ['on', 'off'] : [];
  };
  const walls = () => A.geo.zones.filter(z => A.setup.bc[z.name].type === 'wall').map(z => z.name);
  const typeLabel = t => (MR.schema.bcTypes.find(q => q[0] === t) || [t, t])[1];
  // the wall between a solid and a fluid stays what it is, and no other boundary can become one
  const typesFor = z => {
    const now = (A.setup.bc[z] || {}).type;
    return MR.schema.bcTypes.filter(t => (/^interface/.test(now) ? t[0] === now : !/^interface/.test(t[0])));
  };
  // 'velocity inlet', 'Velocity-Inlet', 'pressure far-field' -> the type's id
  const typeOf = text => {
    const q = flat(text),
      L = MR.schema.bcTypes;
    return (L.find(t => flat(t[0]) === q || flat(t[1]) === q) || L.find(t => flat(t[0]).startsWith(q) || flat(t[1]).startsWith(q)) || (/far.?field|freestream/.test(q) ? ['far-field'] : null) || [])[0];
  };
  const entryNamed = text => {
    const q = flat(text);
    let part = null;
    for (const [, L] of entries())
      for (const p of L) {
        if (p.id === text || flat(p.title) === q || (p.alias || []).some(a => flat(a) === q)) return p;
        if (!part && q.length > 3 && flat(p.title).startsWith(q)) part = p;
      }
    return part;
  };
  // the setting of a boundary someone means by 'inlet velocity 2', 'outlet gauge pressure 0' or 'wall temperature 350'
  function boundaryGuess(text) {
    if (!A.geo) return null;
    const m = /^(?:set |change |define |make |put )?(?:the )?(.+?)(?: to| =|:| of| at)? ([-+]?[\d.]+(?:e[-+]?\d+)?(?: ?[^\s\d]\S*)?)$/i.exec(text);
    if (!m) return null;
    const w = words(m[1]),
      kind = [[/^walls?$/i, 'wall'], [/^inlets?$/i, 'inlet'], [/^outlets?$/i, 'outlet']].find(k => w.some(x => k[0].test(x))),
      alike = kind ? zoneNames().filter(n => A.setup.bc[n].type.includes(kind[1])) : [],
      z = zoneNames().find(n => w.some(x => lower(x) === lower(n))) || (alike.length === 1 ? alike[0] : null);
    if (!z) return null;
    const q = flat(w.filter(x => lower(x) !== lower(z) && !(alike.length === 1 && kind[0].test(x)) && !/^(of|at|on|the|for|boundary|bc|condition)$/i.test(x)).join(' '));
    if (!q) return null;
    const b = A.setup.bc[z],
      all = (MR.schema.bc[b.type] || []).filter(f => f.path && f.type !== 'select'),
      seen = visible(all, b),
      find = L => (/^(velocity|speed)$/.test(q) && L.find(f => f.path === 'U')) || L.find(f => f.path === q || flat(f.label) === q || (f.alias || []).some(a => flat(a) === q)) || L.find(f => q.split(' ').every(t => flat(f.label).includes(t))),
      hit = find(seen);
    if (hit) return `boundary ${quote(z)} ${hit.path} ${m[2]}`;
    // a wall temperature or heat flux needs the energy equation and the right thermal condition first
    const way = b.type === 'wall' && { T: 'temp', q: 'flux', h: 'convection' }[(find(all) || {}).path];
    return way ? [energyOn() ? '' : 'set models.energy on', b.thermal === way ? '' : `boundary ${quote(z)} thermal ${way}`, `boundary ${quote(z)} ${find(all).path} ${m[2]}`].filter(Boolean) : null;
  }
  const URF = [[/^press/, 'p'], [/^dens/, 'rho'], [/^mom/, 'u'], [/^(turbulent[- ]visc|mut)/, 'mut'], [/^(k$|turbulent[- ]kin|tke|modified)/, 'k'], [/^(eps|omega|diss|specific|turbulent[- ]diss)/, 'e'], [/^(energy|temp)/, 'T'], [/^tracer/, 's']],
    VISC = [[/^inv/, 'inviscid'], [/^lam/, 'laminar'], [/^(sa$|spal)/, 'sa'], [/real/, 'rke'], [/rng/, 'rng'], [/sst/, 'sst'], [/^(k-?w$|k-?o|kw)/, 'kw'], [/^(k-?e|ke)/, 'ke'], [/^(les|large)/, 'les'], [/^(des|ddes|detached)/, 'sstdes']],
    viscOf = t => {
      const has = optionWords('models.visc'),
        v = (VISC.find(q => q[0].test(lower(t).trim())) || [])[1];
      return has.includes(v) ? v : v === 'kw' ? 'sst' : v === 'rke' ? 'rng' : null;
    };
  /* What people type out of habit from other programs, turned into our own commands. First match wins; a function may say no by returning null.
     Typed paths such as solve/iterate 200 arrive here as separate words. */
  const HABITS = [
    [/^(?:report )?facet[- ](max(?:imum)?|min(?:imum)?|average|avg)(?: of)? (.+?)(?: (?:on|at) (.+))?$/, m => `report ${{ ma: 'max', mi: 'min', av: 'area-average' }[m[1].slice(0, 2)]} ${m[2]}${m[3] ? ' on ' + m[3] : ''}`],
    [/^(?:set )?(?:residuals?|convergence)(?: absolute)?[- ](?:criteri(?:a|on)|limits?|targets?)(?: (?:to|=|of))? ?([\d.]+(?:e-?\d+)?)$/, m => ['cont', 'u', 'T', 'turb', 's'].map(k => `set conv.${k} ${m[1]}`)],
    [/^(?:display )?filled[- ]contours?(?: (?:of )?(.+))?$/, m => (m[1] && !/^(on|yes)$/.test(m[1]) ? 'contour ' + m[1] : 'contour on')],
    [/^print[- ]residuals?$/, () => 'set conv.print on'],
    [/^(?:solve )?(?:iterate|iter|it|calc|calculate|run|solve|go|start|run (?:the )?(?:calculation|solver|solution|simulation))(?: for)?(?: (\d+))?(?: more)?(?: (?:iterations?|iters?|time[- ]?steps?|steps?))?$/, m => 'calculate' + (m[1] ? ' ' + m[1] : '')],
    [/^(?:solve )?(?:dual[- ]time[- ]iterate|advance) (\d+)(?: (\d+))?$/, m => [m[2] && 'set run.inner ' + m[2], 'calculate ' + m[1]]],
    [/^(?:solve )?(?:initialize )?(?:hyb(?:rid)?[- ]?init\w*|(?:init|initiali[sz]e|initialization)(?: the)?(?: solution| flow| field| case)?(?: with| using)? hybrid.*)$/, 'initialize hybrid'],
    [/^(?:solve )?(?:initialize )?(?:initialize[- ]flow|init(?:iali[sz]e|ialization)?(?: the)?(?: solution| flow| flow field| field| case| all))$/, 'initialize'],
    [/^(?:solve )?(?:init(?:iali[sz]e)?|standard init\w*|initialize standard)(?: (?:compute[- ]?defaults?|compute[- ]?from|from|standard|standard from))+(?: (?:velocity-inlet|pressure-inlet|all-zones))? (\S+)$/, m => 'initialize standard from ' + m[1]],
    [/^(?:define |general |file )?(?:check (?:the )?(?:mesh|grid)|(?:mesh|grid)[- ]check|check)$/, 'mesh check'],
    [/^(?:report |mesh |grid )?(?:the )?(?:mesh |grid )?(?:quality|(?:mesh|grid)[- ](?:info|statistics|stats|size(?:[- ]info)?))$/, 'mesh quality'],
    [/^(?:mesh |grid )?scale(?: (?:the )?(?:mesh|grid))?(?: by)? ([\d.e+-]+)(?: [\d.e+-]+)*$/, m => 'mesh scale ' + m[1]],
    [/^(?:file )?(?:read|open|load|import)[- ](?:a |the )?case(?:[- ](?:and[- ])?data)?(?: .*)?$|^(?:file )?(?:read|load)[- ]data(?: .*)?$/, 'read case'],
    [/^(?:file )?(?:read|open|load|import)[- ](?:a |the )?(?:mesh|grid|msh|geometry|cad|stl|step)(?: .*)?$/, m => (MR.schema.examples.some(x => m[0] === 'open ' + x.id) ? null : 'read mesh')],
    [/^(?:file )?(?:write|save|export)[- ](?:a |the )?(?:case|data|project|session|case[- ](?:and[- ]|& )?data)(?: .*)?$/, 'write case'],
    [/^(?:file )?(?:write|save|export)[- ](?:a |the )?(?:mesh|grid)(?: .*)?$/, 'write mesh'],
    [/^(?:display |file )?(?:save|write|export|take)[- ]?(?:a |the )?(?:picture|image|screenshot|hardcopy|png)(?: .*)?$|^(?:display )?hardcopy.*$|^screenshot$/, 'write picture'],
    [/^(?:file )?(?:(?:read|run|start|write)[- ])?(?:a |the )?(?:journal|script)(?: .*)?$/, 'script'],
    [/^(?:display|show|draw|plot) (?:the )?(?:mesh|grid)(?: only)?$/, 'display mesh'],
    [/^(?:show|hide|display) (?:the )?(?:mesh )?(?:edges|lines|mesh lines)$/, m => 'edges ' + (/^hide/.test(m[0]) ? 'off' : 'on')],
    [/^(?:hide|clear|remove|turn off) (?:the )?(contours?|vectors?|pathlines?|streamlines?|particle[- ]?tracks?|particles?)$/, m => ({ c: 'contour off', v: 'vectors off', s: 'pathlines off' })[m[1][0]] || (/^path/.test(m[1]) ? 'pathlines off' : 'particle-tracks off')],
    [/^(?:display |show |plot |draw |results graphics |graphics )?(?:the )?(?:filled[- ])?contours?(?: plot| map)?(?: of| for)? (.+)$/, m => (/^(on|off)$/.test(m[1]) ? null : 'contour ' + m[1])],
    [/^(?:display |show |plot |draw )?(?:the )?(?:filled[- ])?contours?$/, () => 'contour ' + A.view.field],
    [/^(?:display|show|draw|plot) (?:the )?(?:velocity[- ])?vectors?$|^velocity[- ]vectors?$/, 'vectors on'],
    [/^(?:display |show |draw |plot )?(?:the )?(?:path|stream)[- ]?lines?(?: (?:released )?(?:from) (.+))?$/, m => (m[1] ? 'pathlines from ' + m[1] : 'pathlines on')],
    [/^(?:display |show |draw |plot )?(?:the )?particle[- ]?tracks?$/, 'particle-tracks on'],
    [/^(?:monitors? |plot |show |display |open )?(?:the )?(?:scaled )?residuals?(?: plot\??)?(?: yes)?$/, 'plot residuals'],
    [/^report forces wall-(?:forces|moments).*$/, 'report forces'],
    [/^(?:report )?surface[- ]integrals? (area|mass)-weighted-avg (.+?) \(\) (\S+)(?: (?:yes|no).*)?$/, m => `report ${m[1]}-average ${m[3]} on ${m[2]}`],
    [/^(?:report )?volume[- ](?:weighted[- ])?(average|avg|integral|minimum|maximum|min|max)(?: of)? (.+)$/, m => `report volume-${m[1].replace('avg', 'average').replace(/imum/, '')} ${m[2]}`],
    [/^(?:report |print |show |compute |get )?(?:the )?(?:wall[- ])?forces?(?: (?:on|for) (.+))?$/, m => 'report forces' + (m[1] ? ' ' + m[1] : '')],
    [/^(?:report |print |show |compute |get |what is )?(?:the )?(?:drag|lift|cd|cl)(?:[- ]coefficient)?(?: (?:on|for|of) (.+))?$/, m => 'report forces' + (m[1] ? ' ' + m[1] : '')],
    [/^(?:report |print |show |compute |check )?(?:the )?(?:flux(?:es)?|fluxes mass[- ]flow|mass[- ]?(?:flow(?:[- ]rate)?|balance|imbalance)|heat[- ]?(?:transfer(?:[- ]rate)?|balance)|continuity)$/, 'report fluxes'],
    [/^(?:report )?(?:surface[- ]integrals? )?(area|mass)[- ](?:weighted[- ])?(?:avg|average|mean)(?: of)? (.+)$/, m => `report ${m[1]}-average ${m[2]}`],
    [/^(?:report |compute |get )?(?:the )?(?:average|mean) (?!.*volume)(.+ (?:on|at|over) .+)$/, m => 'report area-average ' + m[1]],
    [/^(?:report )?(?:surface[- ]integrals? )?(?:facet[- ])?(max|min)(?:imum)?(?: of)? (.+ (?:on|at|over) .+)$/, m => `report ${m[1]} ${m[2]}`],
    [/^(?:report )?volume[- ]integrals? (?:volume[- ])?(?:avg|average)(?: of)? (.+)$/, m => 'report volume-average ' + m[1]],
    [/^(?:define )?(?:boundary-conditions )?(?:set |change |make |turn )?(?:the )?(?:(?:boundary|zone|bc)[- ](?:conditions? )?)?(?:type )?(?:of )?(\S+)(?: (?:to|as|into|a|an|is|=|type))* (.+)$/, m => typeChange(m[1], m[2])],
    [/^(?:define )?(?:boundary-conditions )?(?:set |edit )?([a-z-]+) (\S+)(?: (?:yes|no)\b.*| \(\).*)?$/, m => (typeOf(m[1]) && typeOf(m[1]) === m[1] && zoneNames().includes(m[2]) ? 'boundary ' + quote(m[2]) : null)],
    [/^(?:set )?(?:the )?time[- ]?step(?:[- ]?size)?(?: to| =)? (\S+)$/, m => 'set run.dt ' + m[1]],
    [/^(?:set )?(?:the )?(?:number[- ]of[- ])?(?:time[- ]?steps|steps)(?: to| =)? (\d+)$/, m => 'set run.steps ' + m[1]],
    [/^(?:set )?(?:the )?(?:number[- ]of[- ])?iterations?(?: to| =)? (\d+)$/, m => 'set run.iter ' + m[1]],
    [/^(?:set )?max(?:imum)?[- ]iter\w*(?: ?(?:per|\/) ?time[- ]?step)?(?: to| =)? (\d+)$/, m => 'set run.inner ' + m[1]],
    [/^(?:solve )?(?:set )?(?:the )?(?:under[- ]?relax\w*(?:[- ]factors?)?|urf|relax\w*(?:[- ]factors?)?)(?: for| of)? (.+?)(?: to| =)? ([\d.]+)$/, m => (k => (k ? `set controls.${k[1]} ${m[2]}` : null))(URF.find(q => q[0].test(lower(m[1]))))],
    [/^(?:set )?(?:the )?(.+?) (?:under[- ]?relax\w*(?:[- ]factors?)?|urf|relax\w*)(?: to| =)? ([\d.]+)$/, m => (k => (k ? `set controls.${k[1]} ${m[2]}` : null))(URF.find(q => q[0].test(lower(m[1]))))],
    [/^(?:define )?(?:models? )?(?:set |use |change )?(?:the )?(?:viscous|turbulence)(?:[- ]model)?(?: to| =)? (.+?)(?: (?:yes|on|\?))?$/, m => (v => (v ? 'set models.visc ' + v : null))(viscOf(m[1]))],
    [/^(?:use |switch to |set )?(?:the )?((?:laminar|inviscid|sst|k-?(?:omega|epsilon|w|e)|spalart|realizable|rng|standard k|large eddy|les$|sa$)[\w -]*?)(?: model)?$/, m => (v => (v ? 'set models.visc ' + v : null))(viscOf(m[1]))],
    [/^(?:define )?(?:models? )?(?:set |turn )?(on |off )?(?:the )?energy(?:[- ]equation)?(?: (on|off|yes|no|true|false|\?))?$/, m => 'set models.energy ' + (/off|no|false/.test((m[1] || '') + (m[2] || '')) ? 'off' : 'on')],
    [/^(?:define )?(?:models? )?(?:set )?(?:solver )?(?:time )?(steady|transient|unsteady)(?:[- ]?state)?(?: .*)?$/, m => 'set general.time ' + (m[1] === 'steady' ? 'steady' : 'transient')],
    [/^(?:solve )?(?:set )?(?:p-v[- ]coupling|pressure[- ]velocity[- ]coupling|coupling|scheme)(?: to| =)? (.+)$/, m => 'set methods.scheme ' + m[1]],
    [/^(simplec?|piso)$/, m => 'set methods.scheme ' + lower(m[1])],
    [/^(?:set )?(first|second)[- ]order(?:[- ]upwind)?$/, m => 'set methods.mom ' + lower(m[1])],
    [/^(?:set )?(?:define )?(?:operating-conditions )?(?:operating-?conditions )?gravity(?: (?:yes|on))? (-?[\d.]+)[ ,]+(-?[\d.]+)(?:[ ,]+(-?[\d.]+))?$/, m => `set general.gravity ${m[1]} ${m[2]} ${m[3] || 0}`],
    [/^(?:set )?(?:define )?(?:operating-conditions )?operating[- ]pressure(?: to| =)? (\S+)$/, m => 'set general.pop ' + m[1]],
    [/^(?:define )?(?:use |set |change )?(?:the )?(?:materials?|fluid)(?: change-create| copy fluid| copy| to| =)+ (\S+)(?: .*)?$/, m => 'material ' + m[1]],
    [/^(?:report )?(?:reference[- ]?values? )?compute(?:[- ]from)?(?: (?:velocity|pressure|mass-flow)-inlet)? (\S+)$/, m => 'compute-from ' + m[1]],
    [/^(?:display )?(?:views? )?(?:auto[- ]?scale|reset(?:[- ]?(?:view|picture))|zoom[- ]?(?:all|out all|fit|extents|to fit)|fit[- ](?:to[- ]window|view|all|window)|home)$/, 'fit'],
    [/^(?:display )?(?:views? )?(?:restore-view )?(front|back|left|right|top|bottom|iso(?:metric)?)(?: view)?$/, m => 'view ' + m[1].slice(0, 6).replace('isomet', 'iso')],
    [/^(?:surface )?(?:create )?(?:a )?(?:plane|zone) (?:surface )?(?:at )?([xyz]) ?= ?(-?[\d.]+)$/, m => `plane ${m[1]} ${m[2]}`],
    [/^(?:use )?(?:the )?(?:rainbow|jet)(?: colou?r ?map| colou?rs)?$/, 'colormap classic'],
    [/^(?:set )?(?:colou?r )?(?:auto(?:matic)?[- ]?(?:range|scale)|range[- ]auto(?:matic)?|rescale)$/, 'range auto'],
    [/^(?:check[- ]?(?:my )?(?:case|setup|settings)|case[- ]check)$/, 'check-case'],
    [/^(?:exit|bye|close|quit fluent)$/, () => (log(atRisk() ? 'To leave, close the browser tab. These results are not kept anywhere yet: use File, Write Case and Data first.' : 'To leave, close the browser tab. The case is kept in this browser for next time; a file from Write Case and Data is safer.'), '')]
  ];
  function typeChange(a, b) {
    const Z = zoneNames(),
      z = x => Z.find(n => lower(n) === lower(String(x).replace(/"/g, '')));
    if (z(a) && typeOf(b)) return `boundary ${quote(z(a))} type ${typeOf(b)}`;
    if (z(b) && typeOf(a)) return `boundary ${quote(z(b))} type ${typeOf(a)}`;
    return null;
  }
  const known = w => !!(COMMANDS[lower(w)] || SAME[lower(w)]);
  // our own command for a line typed out of habit, or null when it already reads as one of ours
  function translate(text) {
    let t = text.replace(/^\s*[>/]?\s*/, '').trim();
    if (/^[a-z][\w?-]*(\/[a-z][\w?-]*)+\/?(\s|$)/i.test(t)) t = t.replace(/^\S+/, p => p.replace(/\//g, ' ').trim());
    t = t.replace(/\s+/g, ' ');
    const one = t => {
      const own = /^open (\S+)$/i.exec(t);
      if (own && MR.schema.examples.some(x => x.id === lower(own[1]))) return null; // 'open step' is the example of that name
      for (const [re, to] of HABITS) {
        const m = re.exec(/["=]/.test(t) ? t : lower(t));
        if (!m) continue;
        const r = typeof to === 'string' ? to : to(m);
        if (r || r === '') return r;
      }
      if (!/^(set \S+\.|(boundary|bc|cell\S*|mesh|range|probe|new|plot|report|patch|plane|levels|material|iso\S*|pathlines|vectors|point|line|help|monitor|calculate) )/i.test(t)) return boundaryGuess(t);
      return null;
    };
    const r = one(t);
    if (r || r === '') return r;
    // 'solve initialize', 'define material water': the first word was only a menu
    const m = /^(?:solve|define|file|solution|setup|results|surface|display|views?|general|physics|domain) (.+)$/i.exec(t);
    if (m && !/^\d+$/.test(m[1]) && !/^display (mesh|contour|vector|path|stream|particle)/i.test(t)) {
      const q = translate(m[1]) || (known(words(m[1])[0]) ? m[1] : null);
      if (q || /^(solve|define|file)/i.test(t)) return q || m[1];
    }
    return t !== text.trim() ? t : null;
  }
  // the command that does what a search entry leads to, with the value someone typed filled in
  function commandFor(e, val) {
    if (e.missing) return '';
    const g = e.go,
      f = e.field || '';
    if (g.startsWith('show:')) return 'contour ' + g.slice(5);
    if (g.startsWith('new:')) return 'new ' + g.slice(4).replace(/\?(\w+)=(.*)$/, ' $1="$2"');
    if (g.startsWith('open:')) return 'open ' + g.slice(5);
    if (g.startsWith('mat:')) return 'material ' + lower(g.slice(4));
    if (g.startsWith('do:')) return { save: 'write case', open: 'read case', examples: 'open airfoil', script: 'script', image: 'write picture', undo: 'undo', mouse: 'mouse' }[g.slice(3)] || '';
    if (g === 'bcs' && f && A.geo) {
      if (f.startsWith('type:')) return `boundary ${quote(zoneNames()[0])} type ${f.slice(5)}`;
      const [key, type] = f.replace(/^bc:/, '').split('@'),
        z = zoneNames().find(z => (!type || A.setup.bc[z].type === type) && (MR.schema.bc[A.setup.bc[z].type] || []).some(q => q.path === key));
      return z ? `boundary ${quote(z)} ${key} ${val || show4(A.setup.bc[z][key]) || '1'}` : '';
    }
    if (f && !f.startsWith('#') && findField(f)) return `set ${f} ${val || show4(get(f))}`.trim();
    const at = zoneNames().length ? inletName() : 'inlet',
      mesh = { '#quality': 'mesh quality', '#files': 'read mesh', '#tools': 'mesh scale 0.001', '#mark': 'mesh mark filter x > 0.4 && x < 0.5' }[f];
    if (g === 'mesh' && mesh) return mesh;
    const own = { fluxes: 'report fluxes', forces: 'report forces', surfint: 'report area-average pressure on ' + quote(at), volint: 'report volume-average pressure', xyplot: 'plot pressure on ' + quote(walls()[0] || at), lines: 'pathlines on', vectors: 'vectors on', tracks: 'particle-tracks on', residuals: 'plot residuals', planes: 'plane x 0.1', iso: 'iso-surface pressure 0', meshview: 'display mesh', init: 'initialize', run: 'calculate' }[g];
    if (own) return own;
    const p = panelDef(g);
    return p ? 'open ' + lower(p.title).replace(/\s+/g, '-') : '';
  }
  // what is closest to a line that is no command: {list: up to three commands, note: something to know, gone: a feature that is not here}
  function suggest(text) {
    const out = [],
      add = c => c && !out.includes(c) && out.length < 3 && out.push(c),
      val = (/\s([-+]?\d[\d.]*(?:e[-+]?\d+)?)\s*$/i.exec(text) || [])[1],
      q = text.replace(/\s[-+]?\d[\d.]*(e[-+]?\d+)?\s*$/i, '').replace(/\b(set|change|please|the|to|of|a|an|show|display|solve|define|report|edit|open|make|put|load|yes|no|use|with|my|how|do|i)\b/gi, ' ').replace(/[/_?]/g, ' '),
      first = lower(words(text)[0] || ''),
      index = searchIndex();
    for (const k of [...Object.keys(COMMANDS), ...Object.keys(SAME)]) if (close1(first, k) || (first.length > 4 && k.startsWith(first.slice(0, 5)))) add(text.replace(/^\S+/, SAME[k] || k));
    let hits = searchFor(q, index);
    if (!hits.length) {
      // no entry has every word: rank by how many it has
      const Q = flat(q).split(' ').filter(w => w.length > 3);
      hits = index
        .map(e => ({ e, n: Math.max(...e.words.map(w => (W => Q.filter(x => W.some(y => y.startsWith(x) || close1(x, y))).length)(w.split(' ')))) + 0.5 * (new Set(Q.filter(x => e.words.some(w => w.includes(x)))).size) }))
        .filter(x => x.n >= 1)
        .sort((a, b) => b.n - a.n)
        .map(x => x.e);
    }
    const best = hits[0];
    if (best && best.missing && !out.length) return { list: [], gone: best };
    for (const e of hits.slice(0, 4)) add(commandFor(e, e.note ? '' : val));
    return { list: out, note: best && best.note && best.kind !== 'help' ? `${best.term}: ${best.note}` : '' };
  }
  // commands in the log that a click puts into the box, ready to run or change
  function offer(lead, list) {
    log(lead);
    const p = h('p.info.offer', {}, ...list.map(c => h('button', { type: 'button', title: 'Put this in the command box', onclick: () => (($('#con-in').value = c), $('#con-in').focus()) }, c)));
    $('#log').append(p);
    $('#log').scrollTop = 1e9;
  }
  async function exec(line, o = {}) {
    const text = line.replace(/^\s*[>]\s*/, '').replace(/\s+#.*$|^#.*$/, '').trim();
    if (!text) return true;
    if (o.echo !== false) {
      log(text, 'cmd');
      $('#log').lastElementChild.classList.add('typed');
    }
    const ours = safe(() => translate(text)),
      steps = [ours || ours === '' ? ours : text].flat().filter(Boolean);
    if (ours) {
      // say which command that was, unless only a word was swapped for its twin
      const plain = words(text),
        k = SAME[lower(plain[0])] || lower(plain[0]);
      if (steps.join('; ') !== [k, ...plain.slice(1)].join(' ')) log('Same as: ' + steps.join('; '), 'same');
    }
    try {
      for (const t of steps) {
        const w = words(t),
          head = lower(w[0]),
          k = COMMANDS[head] ? head : SAME[head] || (head.length > 1 ? near(head, Object.keys(COMMANDS).filter(c => c.startsWith(head))) : null);
        if (!k) {
          guess(text, w[0]);
          return false;
        }
        const same = /^(forces|fluxes|flux)$/.test(head) ? [head] : [];
        typing1++;
        setTimeout(() => typing1--, 0); // the part a command does at once
        await COMMANDS[k].run([...same, ...w.slice(1)], t.slice(t.match(/^\S+/)[0].length));
      }
      return true;
    } catch (e) {
      if (!e.told) log(e.message, 'err');
      if (e.near) guess(text);
      return false;
    }
  }
  // answer an unknown line with the exact commands closest to it
  function guess(text, word) {
    const { list = [], note, gone } = safe(() => suggest(text)) || {};
    if (gone) return log(`${gone.term} is not in this version. ${gone.near}`, 'err');
    if (note) log(note);
    if (list.length) offer(note ? 'The command for it:' : word ? `I don't know "${text}". The closest ${list.length > 1 ? 'commands are' : 'command is'}:` : 'Closest:', list);
    else if (word) log(`I don't know "${word}". Type help for the list, or press ${cmdKey}K to search.`, 'err');
  }
  // runs line by line, waiting for each; stops at the first line that fails
  async function script(text) {
    const L = text.split('\n').filter(l => l.trim() && !/^\s*#/.test(l));
    log(`Running a script of ${plural(L.length, 'line')}.`);
    scripted++;
    try {
      for (const l of L)
        if (!(await exec(l))) {
          log('The script stopped here.', 'err');
          return false;
        }
    } finally {
      scripted--;
    }
    log('Script finished.', 'ok');
    return true;
  }
  function complete(line) {
    const w = line.split(/\s+/),
      last = w[w.length - 1],
      done = w.slice(0, -1);
    let list = [...Object.keys(COMMANDS), ...(last ? Object.keys(SAME).filter(k => /^\w/.test(k) && !Object.keys(COMMANDS).some(c => c.startsWith(lower(last)))) : [])];
    if (done.length) {
      const k = COMMANDS[lower(done[0])] ? lower(done[0]) : SAME[lower(done[0])];
      try {
        list = k && COMMANDS[k].words ? COMMANDS[k].words(w.slice(1)) : [];
      } catch (e) {
        list = [];
      }
    }
    const q = lower(last);
    return { stem: line.slice(0, line.length - last.length), hits: [...new Set(list)].filter(x => lower(x).startsWith(q)).concat(q ? [...new Set(list)].filter(x => !lower(x).startsWith(q) && lower(x).includes(q)) : []) };
  }
  function startConsole() {
    const box = $('#con-in'),
      hint = $('#con-hint'),
      past = store.get('typed') || [];
    let at = past.length,
      hits = [],
      pick = 0,
      stem = '';
    const hide = () => ((hint.hidden = true), (hits = []));
    const draw = () => {
      hint.replaceChildren(...hits.slice(0, 40).map((x, i) => h('button' + (i === pick ? '.on' : ''), { type: 'button', tabindex: '-1', onmousedown: e => (e.preventDefault(), take(i)) }, x)));
      hint.hidden = !hits.length;
      const on = hint.querySelector('.on');
      if (on) on.scrollIntoView({ block: 'nearest' });
    };
    const take = i => {
      const x = hits[i];
      box.value = stem + (/\s/.test(x) ? '"' + x + '"' : x) + (x.endsWith('=') ? '' : ' ');
      hide();
      box.focus();
    };
    box.addEventListener('keydown', e => {
      if (e.key === 'Tab' && !e.shiftKey && box.value.trim()) {
        e.preventDefault();
        if (hits.length) return take(pick);
        const c = complete(box.value);
        stem = c.stem;
        hits = c.hits;
        pick = 0;
        if (hits.length === 1) take(0);
        else draw();
      } else if (hits.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        pick = (pick + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % Math.min(hits.length, 40);
        draw();
      } else if (hits.length && e.key === 'Enter') {
        e.preventDefault();
        take(pick);
      } else if (e.key === 'Escape') hide();
      else if (e.key === 'ArrowUp' && at > 0) {
        e.preventDefault();
        box.value = past[--at];
      } else if (e.key === 'ArrowDown' && at < past.length) {
        e.preventDefault();
        box.value = past[++at] || '';
      }
    });
    box.addEventListener('input', hide);
    box.addEventListener('blur', hide);
    box.addEventListener('paste', e => {
      const t = e.clipboardData && e.clipboardData.getData('text');
      if (t && t.trim().includes('\n')) {
        e.preventDefault();
        script(t);
      }
    });
    $('#con-form').addEventListener('submit', e => {
      e.preventDefault();
      const t = box.value.trim();
      if (!t) return;
      past.push(t);
      at = past.length;
      store.set('typed', past.slice(-80));
      box.value = '';
      $('#log').scrollTop = 1e9;
      exec(t);
    });
    $('#b-clear').onclick = () => $('#log').replaceChildren();
    $('#b-script').onclick = () => scriptSheet();
    const shut = v => {
      $('#console').classList.toggle('shut', v);
      $('#b-con').setAttribute('aria-expanded', String(!v));
      store.set('console', { shut: v, h: conH });
    };
    let conH = (store.get('console') || {}).h || 172;
    const size = px => {
      conH = clamp(px, 90, Math.max(120, $('#stage').clientHeight - 180));
      document.documentElement.style.setProperty('--con', conH + 'px');
    };
    if (conH !== 172) size(conH);
    $('#b-con').onclick = () => shut(!$('#console').classList.contains('shut'));
    if (innerHeight < 620 || (store.get('console') || {}).shut) shut(true);
    const bar = $('#con-size');
    bar.addEventListener('pointerdown', e => {
      bar.setPointerCapture(e.pointerId);
      const y = e.clientY,
        h0 = $('#console').clientHeight,
        move = q => size(h0 + y - q.clientY),
        up = () => {
          bar.removeEventListener('pointermove', move);
          store.set('console', { shut: false, h: conH });
        };
      bar.addEventListener('pointermove', move);
      bar.addEventListener('pointerup', up, { once: true });
      bar.addEventListener('pointercancel', up, { once: true });
    });
    bar.addEventListener('keydown', e => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        size($('#console').clientHeight + (e.key === 'ArrowUp' ? 24 : -24));
      }
    });
  }

  /* ================= 6 charts ================= */
  // one small canvas chart used for residuals, monitors, plots and add-ons
  const ticksFor = (lo, hi, n) => {
    if (!(hi > lo)) return [lo];
    const raw = (hi - lo) / Math.max(1, n),
      p = 10 ** Math.floor(Math.log10(raw)),
      s = [1, 2, 2.5, 5, 10].map(m => m * p).find(v => v >= raw) || 10 * p,
      out = [];
    for (let v = Math.ceil(lo / s - 1e-9) * s; v <= hi + 1e-9 * s; v += s) out.push(Math.abs(v) < 1e-12 * s ? 0 : v);
    return out;
  };
  class Chart {
    constructor(el, spec) {
      this.key = h('div.key');
      this.canvas = h('canvas', { role: 'img' });
      this.tip = h('div.tip', { hidden: true });
      this.plot = h('div.plot', {}, this.canvas, this.tip);
      this.el = h('div.chart', {}, this.key, this.plot);
      el.append(this.el);
      this.hidden = new Set();
      this.obs = new ResizeObserver(() => this.draw());
      this.obs.observe(this.plot);
      this.plot.addEventListener('pointermove', e => this.hover(e));
      this.plot.addEventListener('pointerleave', () => ((this.at = null), (this.tip.hidden = true), this.draw()));
      this.set(spec);
    }
    set(spec) {
      this.spec = spec;
      const names = JSON.stringify([spec.title, spec.series.map(s => s.name)]);
      if (names !== this.names) {
        this.names = names;
        this.key.replaceChildren(
          spec.title ? h('b', {}, spec.title) : '',
          ...(spec.series.length > 1 || !spec.title
            ? spec.series.map((s, i) => h('span', {}, h('i.swatch', { style: `background:var(--s${(s.slot !== undefined ? s.slot : i) % 8 + 1})` }), s.name))
            : []),
          (this.now = h('b.now', {})),
          h('span.acts', {}, h('button.mini', { type: 'button', onclick: () => axesSheet(this) }, 'Axes…'), h('button.mini', { type: 'button', onclick: () => act(this.save()) }, 'Write to File…'), h('button.mini', { type: 'button', onclick: () => this.copy() }, 'Copy Data'))
        );
        this.canvas.setAttribute('aria-label', `${spec.title || 'Chart'}: ${spec.series.map(s => s.name).join(', ')}`);
      }
      this.now.textContent = spec.now || '';
      this.draw();
    }
    // limits someone set for this chart; they are saved with the case
    get axes() {
      const all = (A.view && A.view.axes) || {};
      return all[this.spec.id || this.spec.title] || {};
    }
    save() {
      return saveFile(fileName(lower(this.spec.title || 'plot').replace(/,.*$/, '').replace(/[^\w]+/g, '-')) + '.csv', this.csv());
    }
    copy() {
      copyText(this.csv('\t'), 'The numbers are copied. Paste them into a spreadsheet.');
    }
    csv(sep = ',') {
      const S = this.spec.series,
        q = s => (sep === ',' && /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s),
        x = (this.spec.x && this.spec.x.label) || 'x',
        head = s => s.name + (s.unit ? ` (${s.unit})` : ''),
        same = S.length > 1 && S.every(s => s.xs === S[0].xs);
      if (same) return [[x, ...S.map(head)].map(q).join(sep), ...S[0].xs.map((v, i) => [v, ...S.map(s => (s.ys[i] === null ? '' : s.ys[i]))].join(sep))].join('\n');
      const n = Math.max(0, ...S.map(s => s.xs.length)),
        out = [S.flatMap(s => [q(x), q(head(s))]).join(sep)];
      for (let i = 0; i < n; i++) out.push(S.flatMap(s => (i < s.xs.length ? [s.xs[i], s.ys[i] === null ? '' : s.ys[i]] : ['', ''])).join(sep));
      return out.join('\n');
    }
    draw() {
      const w = this.plot.clientWidth,
        H = this.plot.clientHeight;
      if (!w || !H || !this.spec) return;
      const d = Math.min(3, devicePixelRatio || 1),
        c = this.canvas,
        g = c.getContext('2d'),
        { series, marks = [] } = this.spec,
        X = this.spec.x || {},
        Y = this.spec.y || {};
      if (c.width !== Math.round(w * d) || c.height !== Math.round(H * d)) {
        c.width = Math.round(w * d);
        c.height = Math.round(H * d);
      }
      g.setTransform(d, 0, 0, d, 0, 0);
      g.clearRect(0, 0, w, H);
      const ok = (v, L) => v !== null && isFinite(v) && (!L.log || v > 0);
      let x0 = Infinity,
        x1 = -Infinity,
        y0 = Infinity,
        y1 = -Infinity;
      const A1 = this.axes,
        set = v => typeof v === 'number' && isFinite(v);
      for (const s of series)
        for (let i = 0; i < s.xs.length; i++) {
          const a = s.xs[i],
            b = s.ys[i];
          if (!ok(a, X) || !ok(b, Y) || (set(A1.x0) && a < A1.x0) || (set(A1.x1) && a > A1.x1)) continue;
          if (i < (s.skip || 0)) {
            // the first jumps of a run do not set the scale
            if (a < x0) x0 = a;
            continue;
          }
          if (a < x0) x0 = a;
          if (a > x1) x1 = a;
          if (b < y0) y0 = b;
          if (b > y1) y1 = b;
        }
      if (!(x0 <= x1)) return;
      for (const m of marks) if (m.y !== undefined && ok(m.y, Y) && m.fit !== false) ((y0 = Math.min(y0, m.y)), (y1 = Math.max(y1, m.y)));
      const fx = X.log ? Math.log10 : v => v,
        fy = Y.log ? Math.log10 : v => v;
      if (set(A1.x0) && ok(A1.x0, X)) x0 = A1.x0;
      if (set(A1.x1) && ok(A1.x1, X)) x1 = A1.x1;
      const fix0 = set(A1.y0) && ok(A1.y0, Y),
        fix1 = set(A1.y1) && ok(A1.y1, Y);
      if (fix0) y0 = A1.y0;
      if (fix1) y1 = A1.y1;
      if (y0 > y1) [y0, y1] = [y1, y0];
      let [a0, a1, b0, b1] = [fx(x0), fx(x1), fy(y0), fy(y1)];
      if (a1 - a0 < 1e-12 * Math.max(1, Math.abs(a1))) ((a0 -= 0.5), (a1 += 0.5));
      if (b1 - b0 < 1e-9 * Math.max(1e-6, Math.abs(b1))) {
        const p = Math.abs(b1) * 0.05 || 0.5;
        b0 -= p;
        b1 += p;
      }
      if (Y.log) ((b0 = fix0 ? b0 : Math.floor(b0 + 0.02)), (b1 = fix1 ? b1 : Math.ceil(b1 - 0.02)));
      else {
        const p = (b1 - b0) * 0.06;
        if (!fix0) b0 -= p;
        if (!fix1) b1 += p;
      }
      const up = v => (A1.flip ? (v - b0) / (b1 - b0) : 1 - (v - b0) / (b1 - b0)); // 0 at the top, 1 at the bottom
      g.font = `13px ${getComputedStyle(this.el).fontFamily}`;
      const dec = (a, b, room) => {
          const st = Math.max(1, Math.ceil((b - a) / Math.max(1, room))),
            o = [];
          for (let v = Math.ceil(a); v <= b + 1e-9; v += st) o.push(v);
          return o;
        },
        ty = Y.log ? dec(b0, b1, H / 34) : ticksFor(b0, b1, clamp(Math.floor(H / 48), 2, 8)),
        ly = v => (Y.log ? '1e' + Math.round(v) : fmt(v, 4)),
        left = Math.ceil(Math.max(...ty.map(v => g.measureText(ly(v)).width))) + 12,
        top = 8,
        bottom = X.label ? 40 : 24,
        right = 14,
        pw = w - left - right,
        ph = H - top - bottom;
      if (pw < 30 || ph < 30) return;
      const tx = X.log ? dec(a0, a1, pw / 60) : ticksFor(a0, a1, clamp(Math.floor(pw / 86), 2, 10)),
        lx = v => (X.log ? '1e' + Math.round(v) : fmt(v, 5)),
        px = v => left + ((fx(v) - a0) / (a1 - a0)) * pw,
        py = v => top + up(fy(v)) * ph;
      this.map = { px, py, left, right: left + pw, top, bottom: top + ph };
      g.lineWidth = 1;
      g.textBaseline = 'middle';
      g.textAlign = 'right';
      for (const v of ty) {
        const y = Math.round(top + up(v) * ph) + 0.5;
        g.strokeStyle = ink('line');
        g.beginPath();
        g.moveTo(left, y);
        g.lineTo(left + pw, y);
        g.stroke();
        g.fillStyle = ink('dim');
        g.fillText(ly(v), left - 7, y);
      }
      g.textAlign = 'center';
      g.textBaseline = 'top';
      for (const v of tx) {
        const x = left + ((v - a0) / (a1 - a0)) * pw;
        g.fillStyle = ink('dim');
        g.fillText(lx(v), clamp(x, left + 8, left + pw - 8), top + ph + 6);
      }
      if (X.label) g.fillText(X.label, left + pw / 2, top + ph + 23);
      for (const m of marks)
        if (m.y !== undefined && ok(m.y, Y) && fy(m.y) >= b0 && fy(m.y) <= b1) {
          const y = py(m.y);
          g.strokeStyle = m.slot !== undefined ? ink('s' + (m.slot + 1)) : ink('dim');
          g.setLineDash([5, 4]);
          g.beginPath();
          g.moveTo(left, y);
          g.lineTo(left + pw, y);
          g.stroke();
          g.setLineDash([]);
          if (m.label) {
            g.textAlign = 'right';
            g.textBaseline = 'bottom';
            g.fillStyle = ink('dim');
            g.fillText(m.label, left + pw - 2, y - 2);
          }
        }
      g.save();
      g.beginPath();
      g.rect(left - 4, top - 4, pw + 8, ph + 8);
      g.clip();
      g.lineJoin = 'round';
      series.forEach((s, i) => {
        const col = ink('s' + (((s.slot !== undefined ? s.slot : i) % 8) + 1)),
          n = s.xs.length;
        g.strokeStyle = g.fillStyle = col;
        g.lineWidth = 2;
        if (s.style !== 'dots') {
          g.setLineDash(s.dash ? [6, 4] : []);
          g.beginPath();
          let pen = false,
            col0 = -1,
            lo = 0,
            hi = 0,
            lastY = 0;
          const dense = n > 3 * pw && monotone(s);
          for (let k = 0; k < n; k++) {
            if (!ok(s.xs[k], X) || !ok(s.ys[k], Y)) {
              pen = false;
              continue;
            }
            const x = px(s.xs[k]),
              y = py(s.ys[k]);
            if (dense) {
              // more points than pixels: draw each column's extremes
              const cx = Math.round(x);
              if (cx !== col0) {
                if (col0 >= 0) (g.lineTo(col0, lo), g.lineTo(col0, hi), g.lineTo(col0, lastY));
                else g.moveTo(cx, y);
                col0 = cx;
                lo = hi = y;
              }
              lo = Math.min(lo, y);
              hi = Math.max(hi, y);
              lastY = y;
            } else if (pen) g.lineTo(x, y);
            else g.moveTo(x, y);
            pen = true;
          }
          if (dense && col0 >= 0) (g.lineTo(col0, lo), g.lineTo(col0, lastY));
          g.stroke();
          g.setLineDash([]);
        }
        if (s.style === 'dots' || s.style === 'both')
          for (let k = 0; k < n; k++)
            if (ok(s.xs[k], X) && ok(s.ys[k], Y)) {
              g.beginPath();
              g.arc(px(s.xs[k]), py(s.ys[k]), 4, 0, 7);
              g.fill();
              g.lineWidth = 1.5;
              g.strokeStyle = ink('bg');
              g.stroke();
              g.strokeStyle = col;
            }
      });
      if (this.at) {
        g.strokeStyle = ink('dim');
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(Math.round(this.at.x) + 0.5, top);
        g.lineTo(Math.round(this.at.x) + 0.5, top + ph);
        g.stroke();
        for (const p of this.at.pts) {
          g.beginPath();
          g.arc(p.x, p.y, 4.5, 0, 7);
          g.fillStyle = p.col;
          g.fill();
          g.lineWidth = 2;
          g.strokeStyle = ink('bg');
          g.stroke();
        }
      }
      g.restore();
    }
    hover(e) {
      if (!this.map) return;
      const r = this.plot.getBoundingClientRect(),
        mx = e.clientX - r.left,
        { px, py } = this.map,
        pts = [];
      let ref = null;
      this.spec.series.forEach((s, i) => {
        let b = -1,
          bd = 1e9;
        for (let k = 0; k < s.xs.length; k++) {
          if (s.ys[k] === null || !isFinite(s.ys[k])) continue;
          const dx = Math.abs(px(s.xs[k]) - mx),
            dy = s.style === 'dots' || !monotone(s) ? Math.abs(py(s.ys[k]) - (e.clientY - r.top)) * 0.6 : 0;
          if (dx + dy < bd) ((bd = dx + dy), (b = k));
        }
        if (b >= 0) {
          pts.push({ x: px(s.xs[b]), y: py(s.ys[b]), v: s.ys[b], xv: s.xs[b], name: s.name, slot: ((s.slot !== undefined ? s.slot : i) % 8) + 1, col: ink('s' + (((s.slot !== undefined ? s.slot : i) % 8) + 1)) });
          if (!ref || Math.abs(px(s.xs[b]) - mx) < Math.abs(ref.x - mx)) ref = pts[pts.length - 1];
        }
      });
      if (!ref) return;
      const show = pts.filter(p => Math.abs(p.x - ref.x) < 3 || pts.length < 3);
      this.at = { x: ref.x, pts: show };
      this.tip.replaceChildren(h('div', {}, `${(this.spec.x && this.spec.x.short) || (this.spec.x && this.spec.x.label) || 'x'} ${fmt(ref.xv, 5)}`), ...show.map(p => h('div', {}, h('i.swatch', { style: `background:var(--s${p.slot})` }), `${p.name}  ${fmt(p.v, 5)}`)));
      this.tip.hidden = false;
      const tw = this.tip.offsetWidth,
        th = this.tip.offsetHeight;
      this.tip.style.left = clamp(ref.x + 14 + tw > this.plot.clientWidth ? ref.x - 14 - tw : ref.x + 14, 0, Math.max(0, this.plot.clientWidth - tw)) + 'px';
      this.tip.style.top = clamp(e.clientY - r.top - th / 2, 0, Math.max(0, this.plot.clientHeight - th)) + 'px';
      this.draw();
    }
    destroy() {
      this.obs.disconnect();
      this.el.remove();
    }
  }
  // limits of a chart's axes; empty boxes are automatic
  function axesSheet(c) {
    const id = c.spec.id || c.spec.title,
      a = { ...c.axes },
      put = () => ((A.view.axes = { ...A.view.axes, [id]: a }), c.draw(), autosave()),
      box = (k, label) =>
        h('div.row', {}, h('label', { for: 'ax-' + k }, label), h('div.ctl', {}, h('input.in', { id: 'ax-' + k, inputmode: 'decimal', placeholder: 'Automatic', value: a[k] === undefined ? '' : String(a[k]), onchange: e => {
          const v = e.target.value.trim();
          e.target.setAttribute('aria-invalid', String(v !== '' && !isNum(v)));
          if (v === '') delete a[k];
          else if (isNum(v)) a[k] = +v;
          put();
        } })));
    openSheet(
      'Axes: ' + String(c.spec.title || 'Chart').replace(/,.*$/, ''),
      [
        box('y0', 'Y Minimum'),
        box('y1', 'Y Maximum'),
        box('x0', 'X Minimum'),
        box('x1', 'X Maximum'),
        h('div.checks', {}, h('label', {}, h('input', { type: 'checkbox', checked: !!a.flip, onchange: e => ((a.flip = e.target.checked), put()) }), h('span', {}, 'Low values at the top, as for pressure coefficients'))),
        h('div.btns', {}, h('button.btn.main', { onclick: () => $('#sheet').close() }, 'OK'), h('button.btn', { onclick: () => (Object.keys(a).forEach(k => delete a[k]), put(), $('#sheet').close()) }, 'Automatic'))
      ],
      { small: true }
    );
  }
  const monotone = s => {
    if (s._n === s.xs.length) return s._m;
    let m = true;
    for (let k = 1; k < s.xs.length && m; k++) if (s.xs[k] < s.xs[k - 1]) m = false;
    s._n = s.xs.length;
    return (s._m = m);
  };
  // the form add-ons use: {series:[{name, points, style}], x:{label, log}, y, marks}
  function chart(el, spec) {
    const conv = q => ({ ...q, series: q.series.map(s => (s.points ? { ...s, xs: s.points.map(p => p[0]), ys: s.points.map(p => p[1]) } : s)) }),
      c = new Chart(el, conv(spec)),
      set = c.set.bind(c);
    c.set = q => set(conv(q));
    return c;
  }
  const RES = { cont: ['Continuity', 0], u: ['X Velocity', 1], v: ['Y Velocity', 2], w: ['Z Velocity', 3], T: ['Energy', 4], k: ['k', 5], eps: ['Epsilon', 6], omega: ['Omega', 6], nut: ['Nut', 6], s: ['Tracer', 7] };
  const resKeys = () => (O => Object.keys(trace.res).sort((a, b) => (O.indexOf(a) + 1 || 99) - (O.indexOf(b) + 1 || 99)))(Object.keys(RES)); // in the usual order
  const panes = { residuals: null, monitors: [], plot: null };
  const visiblePane = id => !$('#pane-' + id).hidden;
  function empty(el, ...kids) {
    el.replaceChildren(h('div.empty', {}, h('div', {}, ...kids)));
  }
  function drawCharts() {
    if (!A.setup) return;
    if (visiblePane('residuals')) drawResiduals();
    if (visiblePane('monitors')) drawMonitors();
  }
  function drawResiduals() {
    const el = $('#pane-residuals'),
      K = resKeys();
    if (!K.length) {
      panes.residuals = null;
      return empty(el, h('p', {}, 'Residuals show how far each equation is from balance. They appear here when you calculate.'), h('button.btn.main', { onclick: () => act(run()) }, icon('play'), 'Calculate'));
    }
    const c = A.setup.conv,
      extra = K.filter(k => !RES[k]),
      wild = a => (a.length > 2 && a[0] > 1e4 * a[1] ? 1 : 0), // the first value has nothing to be scaled by
      series = K.map(k => ({ skip: wild(trace.res[k]), name: RES[k] ? RES[k][0] : k, slot: RES[k] ? RES[k][1] : 7 - (extra.indexOf(k) % 3), xs: trace.x, ys: trace.res[k] })),
      marks = c.on
        ? [
            { y: c.cont, label: 'Continuity criterion', slot: 0 },
            { y: c.u, label: 'Velocity criterion', slot: 1 }
          ]
        : [],
      spec = { title: transient() ? 'Scaled Residuals at the End of Each Time Step' : 'Scaled Residuals', series, x: { label: transient() ? 'Time Step' : 'Iteration', short: transient() ? 'Time step' : 'Iteration' }, y: { log: true }, marks };
    if (!panes.residuals) {
      el.replaceChildren();
      panes.residuals = new Chart(el.appendChild(h('div.charts')), spec);
    } else panes.residuals.set(spec);
  }
  // values that share a unit share a chart; everything else gets its own, never a second axis
  function drawMonitors() {
    const el = $('#pane-monitors'),
      M = A.setup.monitors.filter(m => m.on !== false),
      live = M.filter(m => trace.mon[m.id] && trace.mon[m.id].some(v => v !== null));
    if (!live.length) {
      panes.monitors = [];
      panes.sig = '';
      return empty(
        el,
        h('p', {}, M.length ? `Watching ${M.map(m => m.name).join(', ')}. The curves appear when you calculate.` : 'Watch drag, a temperature at a point or any average while the solver runs.'),
        h('button.btn', { onclick: () => select('reportdefs', { focus: '#add' }) }, icon('plus'), 'New Report Definition')
      );
    }
    const groups = new Map();
    for (const m of live) {
      groups.set(m.id, [m]);
    }
    const sig = [...groups.values()].map(g => g.map(m => m.id + m.name).join()).join('|');
    if (sig !== panes.sig) {
      for (const c of panes.monitors) c.destroy();
      el.replaceChildren(h('div.charts'));
      panes.monitors = [];
      panes.sig = sig;
    }
    const tr = transient();
    [...groups.values()].forEach((g, i) => {
      const unit = U.label(monitorUnit(g[0])),
        to = U.to(monitorUnit(g[0])),
        spec = {
          id: 'monitor:' + g[0].id,
          title: g[0].name + (unit ? `, ${unit}` : ''),
          now: (v => (v === null || v === undefined ? '' : fmt(to(v), 5)))(trace.mon[g[0].id][trace.mon[g[0].id].length - 1]),
          series: g.map(m => ({ name: m.name, slot: i % 8, unit, skip: skipStart(trace.mon[m.id]), xs: tr ? trace.t : trace.x, ys: trace.mon[m.id].map(v => (v === null ? null : to(v))) })),
          x: { label: tr ? 'Flow Time, s' : 'Iteration', short: tr ? 't' : 'Iteration' },
          y: {}
        };
      if (panes.monitors[i]) panes.monitors[i].set(spec);
      else panes.monitors.push(new Chart(el.firstElementChild, spec));
    });
  }
  // the first few values are start-up noise that would flatten everything after them
  const skipStart = a => {
    return a.length < 30 ? 0 : Math.min(12, Math.floor(a.length / 10));
  };

  /* ================= 7 view, color scale and mouse ================= */
  let V = null; // the viewer
  const shownFields = () => MR.schema.fields.filter(f => !f.show || f.show(A.setup, A.geo)),
    fieldInfo = id => {
      if (id && id.startsWith('=')) {
        const c = A.view.custom.find(c => '=' + c.expr === id);
        return { id, label: c ? c.name : id.slice(1), unit: c ? c.unit || '' : '' };
      }
      return MR.schema.fields.find(f => f.id === id);
    },
    fieldLabel = id => (fieldInfo(id) || { label: id }).label,
    unitOf = id => (fieldInfo(id) || {}).unit || '',
    // the rainbow in levels for everything but signed results, which blend away from a pale zero; a map someone chose stays
    autoLook = id => (A.view.ownMap ? {} : (fieldInfo(id) || {}).signed ? { map: 'diverging', bands: 0 } : { map: MAP0, ...(A.view.map === 'diverging' ? { bands: BANDS0 } : {}) });
  const mid = () => A.geo.bounds.lo.map((v, i) => (v + A.geo.bounds.hi[i]) / 2);
  function zonesShown() {
    if (!is3()) return {};
    const base = V ? V.recommendedZones() : {},
      out = {};
    for (const z of A.geo.zones) {
      const v = A.view.zones[z.name] !== undefined ? A.view.zones[z.name] : base[z.name];
      out[z.name] = v ? A.view.opacity : false;
    }
    return out;
  }
  function startViewer() {
    const cv = $('#gl');
    if (!MR.Viewer) return noView('The viewer did not load. Everything else still works.');
    useMouse();
    V = new MR.Viewer(cv, {
      onError: noView,
      onBand: band,
      onView: () => {
        placeLabels();
        if (sk.on) sk.moved();
        if (A.view.vectors.on && !is3()) arrowsSoon();
      },
      onHover: p => {
        if (sk.on) return sk.hover(p);
        const o = $('#hover'),
          mark = $('#legend .mark');
        if (!p.point || (p.value === null && !p.zone)) {
          o.hidden = true;
          if (mark) mark.hidden = true;
          return;
        }
        const L = v => U.show(v, 'm', 4).text,
          at = `x ${L(p.point[0])}   y ${L(p.point[1])}${is3() ? `   z ${L(p.point[2])}` : ''}`,
          has = p.value !== null && isFinite(p.value);
        o.replaceChildren(has ? h('b', {}, U.text(p.value, unitOf(A.view.field))) : '', has ? '   ' : '', at, p.zone ? `   ${p.zone}` : '');
        o.hidden = false;
        if (mark && V.range && has) {
          const [a, b] = V.range,
            t = A.view.log && a > 0 ? Math.log(p.value / a) / Math.log(b / a) : (p.value - a) / (b - a || 1);
          mark.hidden = false;
          mark.style.bottom = clamp(t, 0, 1) * 100 + '%';
        }
      },
      onGrab: p => (sk.on ? sk.grab(p) : null),
      onPick: p => {
        if (sk.on) return sk.pick(p);
        if (picking) {
          if (!p.point) return;
          const f = picking;
          picking = null;
          $('#tab-note').textContent = '';
          return f(p.point, p.zone);
        }
        if (p.zone && A.setup.bc[p.zone]) {
          select('bc:' + p.zone, { stay: true });
          V.highlight(p.zone);
          if (innerWidth < 640) toast(`${p.zone}: ${typeLabel(A.setup.bc[p.zone].type)}`, 2500);
        } else V.highlight(null);
      },
      onMenu: p => {
        if (sk.on || !A.geo) return;
        const at = { x: p.clientX, y: p.clientY },
          here = p.point && p.point.map(v => +v.toPrecision(5));
        openMenu(at, [
          ...(p.zone && A.setup.bc[p.zone] ? zoneActions(p.zone, at, true) : [{ head: 'Picture' }]),
          p.point && { label: 'Values Here', do: () => exec('probe ' + here.join(',')) },
          p.point && { label: 'Pathlines Through Here', do: () => viewSet({ lines: { on: true, from: 'point', point: here, both: true } }) },
          p.point && { label: 'New Point Surface Here', do: () => (viewSet({ points: A.view.points.concat({ name: freeName('point'), p: here, on: true }) }), select('point')) },
          p.point && { label: 'Monitor This Point', do: () => addMonitor({ kind: 'point', field: A.view.field, point: here, name: `${fieldLabel(A.view.field)} at ${p.point.slice(0, A.geo.dim).map(v => fmt(v, 3)).join(', ')}` }) },
          { sep: 1 },
          { label: 'Contours', check: A.view.fill, do: () => viewSet({ fill: !A.view.fill }) },
          { label: 'Mesh Edges', check: A.view.mesh, do: () => viewSet({ mesh: !A.view.mesh }) },
          !(p.zone && A.setup.bc[p.zone]) && is3() && { label: 'Show All', do: () => showOnly(null) },
          { sep: 1 },
          { label: 'Fit to Window', do: () => V.fit() },
          { label: 'Reset View', do: () => (is3() ? V.view('iso') : V.fit()) },
          { label: 'Mouse Buttons…', do: mouseSheet }
        ].filter(Boolean));
      }
    });
    V.margin = 48;
    if (V.ok === false) return;
    paint();
  }
  function noView(text) {
    const b = $('#blank');
    b.hidden = false;
    b.textContent = text || 'This browser cannot draw the picture. Results are still available as plots, reports and console output.';
  }
  function paint() {
    ink.reset();
    if (V && V.ok !== false) V.theme({ bg: ink('bg'), ink: ink('ink'), grid: ink('line'), accent: ink('spark'), river: ink('river') });
    drawLegend();
    drawCharts();
    if (panes.plot) panes.plot.draw();
  }
  let picking = null;
  // ask for a point in the view; resolves with [x, y, z]
  function pickPoint(note) {
    go('graphics');
    if (innerWidth < 640) phoneTab('view');
    $('#tab-note').textContent = note;
    toast('Click a place in the picture. Escape cancels.', 5000);
    return new Promise(r => (picking = (p, z) => r(p, z)));
  }

  /* ---------- drawing results ---------- */
  const R = { busy: null, again: false, last: 0, cost: 60, slow: 0 };
  const fieldOptions = () => ({ map: A.view.map, range: A.view.range, bands: A.view.bands, smooth: A.view.smooth, log: A.view.log });
  async function refresh(o = {}) {
    if (!A.geo || !A.setup || sk.on) return;
    if (R.busy) {
      R.again = true;
      return R.busy;
    }
    R.busy = (async () => {
      const t = performance.now();
      try {
        await drawField();
        if (!o.light) await drawLayers();
      } catch (e) {
        if (e.message !== 'Build a mesh first.') log(e.message, 'err'); // asked between two meshes, like the field below
      }
      if (A.sel === 'contours' && !A.view.range && !A.running && V) (r => r !== R.shown && ((R.shown = r), panelSoon()))(String(V.range));
      R.last = performance.now();
      R.cost = R.last - t;
      if (!o.light) R.slow = R.last;
    })();
    await R.busy;
    R.busy = null;
    if (R.again) {
      R.again = false;
      return refresh();
    }
  }
  // while solving: often enough to look alive, never so often that it slows the solver
  let liveT = 0;
  function live() {
    if (R.busy || liveT || !visiblePane('graphics') || (innerWidth < 640 && document.body.dataset.tab !== 'view') || document.hidden) return;
    const wait = Math.max(0, Math.max(70, 2.5 * R.cost) - (performance.now() - R.last));
    liveT = setTimeout(() => {
      liveT = 0;
      if (A.running) refresh({ light: performance.now() - R.slow < Math.max(500, 6 * R.cost) });
    }, wait);
  }
  async function drawField() {
    const v = A.view;
    if (!v.field.startsWith('=') && !shownFields().some(f => f.id === v.field)) {
      v.field = 'velocity-magnitude';
      v.range = null;
      Object.assign(v, autoLook(v.field));
    }
    let f;
    try {
      f = await call('field', { name: v.field });
    } catch (e) {
      if (e.message === 'Build a mesh first.') return; // asked between two meshes; the next one draws itself when it is ready
      if (v.field === 'velocity-magnitude') throw e;
      log(e.message, 'err');
      v.field = 'velocity-magnitude';
      v.range = null;
      Object.assign(v, autoLook(v.field));
      f = await call('field', { name: v.field });
    }
    A.field = f;
    if (V) V.setField(v.fill ? f : null, fieldOptions());
    drawLegend();
    emit('field', f);
  }
  const seedsOf = q => {
    const s = q.from === 'surface' && surfaces().find(s => s.name === q.surface);
    return s && s.kind === 'line' ? { line: { a: s.of.a, b: s.of.b } } : s && s.kind === 'point' ? { point: s.of.p } : s && s.kind === 'plane' ? { plane: s.of } : plainSeeds(q);
  };
  const plainSeeds = q =>
    q.from === 'line' ? { line: { a: q.a, b: q.b } } : q.from === 'point' ? { point: q.point } : { zone: q.zone && A.setup.bc[q.zone] ? q.zone : inletName() };
  const inletName = () => {
    const z = A.geo.zones.find(z => /inlet|far-field/.test(A.setup.bc[z.name].type)) || A.geo.zones[0];
    return z.name;
  };
  // the part of a 2D mesh now on screen, so arrows stay evenly spread when you zoom in
  function windowBox() {
    if (is3() || !V) return null;
    const r = $('#gl').getBoundingClientRect(),
      a = V.unproject(r.left, r.bottom),
      b = V.unproject(r.right, r.top),
      g = A.geo.bounds,
      lo = [Math.max(a[0], g.lo[0]), Math.max(a[1], g.lo[1]), -1],
      hi = [Math.min(b[0], g.hi[0]), Math.min(b[1], g.hi[1]), 1];
    return lo[0] < hi[0] && lo[1] < hi[1] ? { lo, hi } : null;
  }
  async function drawArrows() {
    const q = A.view.vectors;
    if (!V) return;
    if (!q.on) return keyed.delete('vectors'), V.setLayer('vectors', null);
    const pl = is3() && q.plane >= 0 ? A.view.planes[q.plane] : null,
      r = await call('vectors', { n: q.n, field: q.field, plane: pl ? { origin: pl.origin, normal: pl.normal } : null, box: windowBox() });
    V.setLayer('vectors', { type: 'vectors', pos: r.pos, vec: r.vec, val: r.val, scale: q.scale, even: q.even, ...own(q.field) });
    noteKey('vectors', 'Vectors', q.field, [r.val]);
    drawKeys();
  }
  const arrowsSoon = later(() => act(drawArrows()), 220);
  // a layer colored by another result than the surface keeps its own range
  // what each colored layer shows, for its key: the values it was given, or nothing while the main scale covers it
  const keyed = new Map();
  function noteKey(id, label, f, values) {
    if (f === A.view.field && scaleShown()) return void keyed.delete(id);
    let lo = Infinity,
      hi = -Infinity;
    for (const v of values) for (let i = 0; i < v.length; i++) ((lo = Math.min(lo, v[i])), (hi = Math.max(hi, v[i])));
    if (!(lo <= hi)) return void keyed.delete(id);
    keyed.set(id, { label, f, lo, hi, map: A.view.map === 'diverging' ? MAP0 : A.view.map });
  }
  const scaleShown = () => A.view.fill || (is3() && A.view.planes.some(p => p.on !== false));
  // layers of the same variable share a key when their ranges agree
  function drawKeys() {
    let box = $('#keys');
    if (!box) $('#view').append((box = h('div', { id: 'keys' })));
    box.replaceChildren(
      ...(sk.on ? [] : [...keyed.values()]).map(k => {
        const u = unitOf(k.f),
          to = U.to(u),
          t = scaleText([to(k.lo), to((k.lo + k.hi) / 2), to(k.hi)]);
        return h('div.key1', {}, h('b', {}, k.label), ` ${fieldLabel(k.f)}${u ? ', ' + U.label(u) : ''}`, h('i', { style: 'background:' + (V && V.gradient ? V.gradient(k.map, A.view.bands, 'to right') : '') }), h('div', {}, ...t.map(x => h('span', {}, x))));
      })
    );
  }
  const own = f => (f === A.view.field && A.view.fill ? {} : { map: A.view.map === 'diverging' ? MAP0 : A.view.map, range: undefined, auto: true });
  async function drawPaths(id, extra) {
    const q = A.view[id];
    if (!V) return;
    if (!q.on) return keyed.delete(id), V.setLayer(id, null);
    const from = seedsOf(q);
    if (from.plane) {
      // spread over a plane: start where evenly spaced arrows on it would sit
      const at = (await call('vectors', { n: q.n, field: 'pressure', plane: { origin: from.plane.origin, normal: from.plane.normal } })).pos;
      delete from.plane;
      from.seeds = Array.from({ length: at.length / 3 }, (_, i) => [at[3 * i], at[3 * i + 1], at[3 * i + 2]]);
      if (!from.seeds.length) return V.setLayer(id, null);
    }
    const r = await call('lines', { ...from, n: q.n, field: q.field || A.view.field, both: q.both, ...extra });
    if (id === 'particles') {
      A.fates = r.fates;
      const p = $('#fates');
      if (p) p.replaceWith(fatesTable());
    }
    V.setLayer(id, { type: 'lines', lines: r.lines, width: q.width, edge: scaleShown(), ...own(q.field || A.view.field) });
    noteKey(id, id === 'lines' ? 'Pathlines' : 'Particle Tracks', (extra && extra.field) || q.field || A.view.field, r.lines.map(l => l.v).filter(Boolean));
  }
  async function drawLayers() {
    const v = A.view;
    if (!V) return;
    await drawArrows();
    await drawPaths('lines');
    await drawPaths('particles', { particle: { d: v.particles.d, rho: v.particles.rho }, field: 'velocity-magnitude' });
    const L = is3() ? v.planes : [];
    for (let i = 0; i < Math.max(L.length, drawLayers.n || 0); i++) {
      const p = L[i];
      if (!p || p.on === false) V.setLayer('plane' + i, null);
      else {
        const r = await call('cut', { origin: p.origin, normal: p.normal, field: v.field });
        V.setLayer('plane' + i, { type: 'tris', pos: r.pos, val: r.val });
      }
    }
    drawLayers.n = L.length;
    keyed.delete('iso');
    if (!v.iso.on) V.setLayer('iso', null);
    else if (is3()) {
      const r = await call('iso', { field: v.iso.field, value: v.iso.value, color: v.iso.color });
      V.setLayer('iso', { type: 'tris', pos: r.pos, val: r.val, light: true, ...own(v.iso.color) });
      noteKey('iso', 'Iso-Surface', v.iso.color, [r.val]);
    } else {
      const r = await call('iso', { field: v.iso.field, value: v.iso.value });
      V.setLayer('iso', { type: 'lines', lines: r.lines, width: 2.2, color: ink('ink') });
    }
    drawMarks();
    drawKeys();
  }
  // line and point surfaces, drawn thinly so people see where they are
  function drawMarks() {
    if (!V) return;
    const L = A.view.rakes.filter(q => q.on !== false),
      Q = A.view.points.filter(q => q.on !== false);
    V.setLayer('rakes', L.length ? { type: 'lines', lines: L.map(q => ({ p: Float32Array.from([...q.a, ...q.b]), v: new Float32Array(2), t: new Float32Array(2) })), width: 1.6, color: ink('spark') } : null);
    V.setLayer('points', Q.length ? { type: 'points', pos: Float32Array.from(Q.flatMap(q => q.p)), size: 9, color: ink('spark') } : null);
  }
  const layersSoon = later(() => refresh(), 90);
  // how much taller a long thin 2D flow is drawn when that is switched on: enough to fill the picture
  const tall = () => {
    if (!A.view.stretch || !A.geo || is3()) return 1;
    const b = A.geo.bounds,
      w = b.hi[0] - b.lo[0],
      e = b.hi[1] - b.lo[1],
      c = $('#view');
    return +Math.max(1, (w / e) * 0.55 * ((c.clientHeight || 500) / (c.clientWidth || 800))).toPrecision(2);
  };
  // change what is shown; nested groups merge
  function viewSet(o, say = true) {
    const v = A.view;
    for (const k in o) {
      if (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) && v[k]) Object.assign(v[k], o[k]);
      else v[k] = o[k];
    }
    if (say) for (const k in o) sayView(k, o[k], o);
    if ('map' in o && !('range' in o) && o.map === 'diverging' && !v.range && V && V.range && V.range[0] < 0 && V.range[1] > 0) {
      const m = Math.max(-V.range[0], V.range[1]);
      v.range = [-m, m];
    }
    if (V) V.set({ zones: zonesShown(), mesh: v.mesh, outline: v.outline, stretch: tall() });
    if ('stretch' in o && V) (V.fit(), drawLegend());
    if (['planes', 'rakes', 'points', 'iso'].some(k => k in o) && A.setup.monitors.some(m => m.surface)) applySoon();
    const only = Object.keys(o).every(k => ['mesh', 'outline', 'names', 'zones', 'opacity'].includes(k));
    if (!only) {
      if (Object.keys(o).every(k => ['map', 'ownMap', 'range', 'bands', 'smooth', 'log', 'fill'].includes(k)) && A.field && V) {
        V.setField(v.fill ? A.field : null, fieldOptions());
        drawLegend();
      } else layersSoon();
    }
    if (['planes', 'rakes', 'points'].some(k => k in o)) (typing1 || quiet ? noteSurfaces : noteSoon)();
    drawTools();
    placeLabels();
    drawOutline();
    if (/^(graphics|meshview|contours|vectors|lines|tracks|surfaces|planes|iso|line|point|reportdefs|surfint|xyplot)$/.test(A.sel)) panelSoon();
    drawLegend();
    autosave();
  }
  // planes, lines and points as the commands that make them. Whatever changes, by a name, a box or a drag, is written once it rests
  let typing1 = 0; // a line of the console is being carried out: it is on record already
  const surfaceLines = () => {
    const f = v => +(+v).toPrecision(6),
      at = p => p.slice(0, A.geo.dim).map(f).join(',');
    return new Map([
      ...A.view.planes.map(p => [p.name, planeAxis(p) >= 0 ? `plane ${AXES[planeAxis(p)]} ${f(p.origin[planeAxis(p)])} ${quote(p.name)}` : `plane ${p.normal.map(f).join(',')} ${at(p.origin)} ${quote(p.name)}`]),
      ...A.view.rakes.map(q => [q.name, `line ${at(q.a)} ${at(q.b)} ${quote(q.name)}`]),
      ...A.view.points.map(q => [q.name, `point ${at(q.p)} ${quote(q.name)}`])
    ]);
  };
  let onRecord = new Map();
  const noteSurfaces = () => A.geo && (onRecord = surfaceLines()),
    noteSoon = later(() => {
      if (!A.geo) return;
      const now = surfaceLines(),
        was = onRecord;
      onRecord = now;
      for (const n of was.keys()) if (!now.has(n)) echo('delete-surface ' + quote(n));
      for (const [n, l] of now) if (was.get(n) !== l) echo(l);
    }, 500);
  function sayView(k, v, all = {}) {
    const f = v => (v && v.toPrecision ? +v.toPrecision(5) : v);
    const run1 = q => `from ${quote(q.from === 'surface' ? q.surface : seedsOf(q).zone)}`,
      t = {
        field: () => 'contour ' + (/\s/.test(v) ? '"' + v + '"' : v),
        fill: () => ('field' in t.all ? '' : v ? 'contour on' : 'contour off'),
        map: () => ('field' in t.all ? '' : 'colormap ' + v),
        range: () => ('field' in t.all && !v ? '' : v ? `range ${f(v[0])} ${f(v[1])}` : 'range auto'),
        bands: () => ('field' in t.all ? '' : 'levels ' + (v || 'smooth')),
        smooth: () => 'node-values ' + (v ? 'on' : 'off'),
        log: () => 'log-scale ' + (v ? 'on' : 'off'),
        mesh: () => 'edges ' + (v ? 'on' : 'off'),
        stretch: () => 'stretch ' + (v ? 'on' : 'off'),
        names: () => 'zone-names ' + (v ? 'on' : 'off'),
        zones: () => (Object.values(v).every(x => x === undefined) ? 'show-all' : Object.keys(v).length === 1 ? (Object.values(v)[0] ? '' : 'hide ' + quote(Object.keys(v)[0])) : Object.values(v).some(Boolean) ? 'show-only ' + Object.keys(v).filter(k => v[k]).map(quote).join(' ') : ''),
        vectors: () => ('on' in v || 'n' in v ? `vectors ${A.view.vectors.on ? 'on ' + A.view.vectors.n : 'off'}` : ''),
        lines: () => {
          const q = A.view.lines;
          return !('on' in v || 'n' in v || 'zone' in v || 'point' in v) ? '' : !q.on ? 'pathlines off' : q.from === 'point' ? `pathlines at ${q.point.map(f).join(',')} ${q.n}` : q.from !== 'line' ? `pathlines ${run1(q)} ${q.n}` : '';
        },
        particles: () => {
          const q = A.view.particles;
          return !('on' in v) ? '' : !q.on ? 'particle-tracks off' : q.from === 'zone' || q.from === 'surface' ? `particle-tracks ${run1(q)} d=${q.d} rho=${q.rho} n=${q.n}` : '';
        },
        iso: () => ('on' in v || 'value' in v ? (A.view.iso.on ? `iso-surface ${A.view.iso.field} ${f(A.view.iso.value)}` : 'iso-surface off') : '')
      };
    t.all = all;
    const s = t[k] && t[k]();
    if (s) echo(s);
  }
  // with a mesh on screen, this one message means that something was asked while one mesh was being replaced by the next
  const act = p => Promise.resolve(p).catch(e => e.told || (e.message === 'Build a mesh first.' && A.geo) || (log(e.message, 'err'), toast(e.message)));

  /* ---------- names in the view ---------- */
  function placeLabels() {
    const box = $('#labels');
    if (!V || !A.geo || sk.on || !(A.view.names || A.sel === 'bcs')) {
      if (box.firstChild) box.replaceChildren();
      return;
    }
    const w = box.clientWidth,
      H = box.clientHeight,
      put = [];
    const spans = A.geo.zones.map(z => {
      const a = V.anchor(z.name),
        p = a && V.project(a);
      if (!p || !p.visible) return '';
      const x = clamp(p.x, 40, w - 60),
        y = clamp(p.y, 12, H - 12);
      if (Math.abs(x - p.x) > 80 || Math.abs(y - p.y) > 60 || put.some(q => Math.abs(q[0] - x) < 70 && Math.abs(q[1] - y) < 20)) return '';
      put.push([x, y]);
      return h('span', { style: `left:${x}px;top:${y}px` }, z.name);
    });
    box.replaceChildren(...spans.filter(Boolean));
  }

  /* ---------- buttons over the view ---------- */
  function drawTools() {
    const v = A.view,
      b = (name, label, fn, pressed) => h('button', { title: label, 'aria-label': label, 'aria-pressed': pressed === undefined ? null : String(!!pressed), onclick: fn }, typeof name === 'string' && PATHS[name] ? icon(name) : name),
      look = (t, d, label) => b(t, label, () => (V.view(d), echo('view ' + d)));
    if (sk.on) {
      $('#viewtools').replaceChildren(h('div.grp', {}, b('fit', 'Fit to Window', () => sk.fit())));
      return;
    }
    $('#viewtools').replaceChildren(
      h('div.grp', {}, b('fit', 'Fit to Window', () => (V && V.fit(), echo('fit'))), is3() ? [look('box', 'iso', 'Isometric View'), look('X', 'right', 'View Along X'), look('Y', 'top', 'View Along Y'), look('Z', 'front', 'View Along Z')] : ''),
      h('div.grp', {}, b('grid', 'Mesh Edges', () => viewSet({ mesh: !v.mesh }), v.mesh), b('contour', 'Contours', () => viewSet({ fill: !v.fill }), v.fill), b('arrows', 'Vectors', () => viewSet({ vectors: { on: !v.vectors.on } }), v.vectors.on), b('lines', 'Pathlines', () => viewSet({ lines: { on: !v.lines.on } }), v.lines.on), b('names', 'Zone Names', () => viewSet({ names: !v.names }), v.names)),
      h('div.grp', {}, b('camera', 'Save Picture', () => act(savePicture())))
    );
  }

  /* ---------- the color scale at the left of the picture ---------- */
  const bar = {};
  const MAPNAME = { classic: 'Rainbow (Blue to Red)', current: 'Current', thermal: 'Thermal', diverging: 'Diverging', gray: 'Gray' };
  function fieldSelect(id, value, onchange, extra = []) {
    const groups = new Map();
    for (const f of shownFields()) (groups.get(f.group) || groups.set(f.group, []).get(f.group)).push(f);
    const s = h('select.in', { id, onchange: e => onchange(e.target.value) }, ...extra, ...[...groups].map(([g, L]) => h('optgroup', { label: g }, ...L.map(f => h('option', { value: f.id }, f.label)))), A.view.custom.length ? h('optgroup', { label: 'Custom Field Functions' }, ...A.view.custom.map(c => h('option', { value: '=' + c.expr }, c.name))) : '');
    if (value && ![...s.options].some(o => o.value === value)) s.append(h('option', { value }, fieldLabel(value)));
    s.value = value;
    return s;
  }
  // numbers down a scale share one style: as many decimals as their steps need, or powers of ten
  function scaleText(list) {
    const top = Math.max(...list.map(Math.abs)),
      d = list.length > 1 ? Math.min(...list.slice(1).map((v, i) => Math.abs(v - list[i])).filter(v => v > 0)) : top;
    if (!(top > 0)) return list.map(() => '0');
    if (top >= 1e5 || top < 1e-2) return list.map(v => (Math.abs(v) < top * 1e-9 ? '0' : v.toExponential(2).replace('e+', 'e')));
    const n = clamp(1 - Math.floor(Math.log10(d)), 0, 6);
    return list.map(v => (Math.abs(v) < d * 1e-6 ? 0 : v).toFixed(n));
  }
  // the levels of the scale from low to high: [position 0..1, text]. room: how many numbers fit
  function levels(room) {
    const v = A.view,
      [a, b] = v.range || (V && V.range) || (A.field ? [A.field.min, A.field.max] : [0, 1]),
      lg = v.log && a > 0,
      to = U.to(unitOf(v.field)),
      n = v.bands || 10,
      step = [1, 2, 4, 5, 10, 20, 25, 50].find(s => n / s <= room - 1 && (n % s === 0 || s >= n)) || n,
      out = [];
    for (let i = 0; i <= n; i += step) {
      const t = i / n;
      out.push([t, to(lg ? a * (b / a) ** t : a + t * (b - a))]);
    }
    const text = lg ? out.map(o => fmt(o[1], 3)) : scaleText(out.map(o => o[1]));
    return out.map((o, i) => [o[0], text[i]]);
  }
  function scaleMenu(at) {
    const v = A.view;
    openMenu(at, [
      { head: fieldLabel(v.field) },
      { label: 'Edit Contours…', do: () => select('contours', { enter: true }) },
      { label: 'Auto Range', check: !v.range, do: () => viewSet({ range: v.range ? null : V.range.slice() }) },
      { label: 'Log Scale', check: v.log, do: () => viewSet({ log: !v.log }) },
      { sep: 1 },
      ...[10, 20, 40, 0].map(n => ({ label: n ? n + ' Levels' : 'Smooth Coloring', check: v.bands === n, do: () => viewSet({ bands: n }) })),
      { sep: 1 },
      ...MR.Viewer.maps.map(m => ({ label: MAPNAME[m.id] || m.label, check: v.map === m.id, do: () => viewSet({ map: m.id, ownMap: true }) }))
    ]);
  }
  function drawLegend() {
    const el = $('#legend');
    if (!A.setup || !MR.Viewer) return;
    el.hidden = sk.on || !scaleShown();
    $('#what-box').hidden = sk.on;
    const v = A.view,
      sig = JSON.stringify([shownFields().map(f => f.id), v.custom, v.field, v.fill]);
    if (bar.sig !== sig) {
      bar.sig = sig;
      const num = (id, label, i) =>
        h('input.in.num', {
          id,
          'aria-label': label,
          title: label + '. Type a number to set it.',
          autocomplete: 'off',
          onfocus: e => e.target.select(),
          onkeydown: e => e.key === 'Enter' && e.target.blur(),
          onchange: e => {
            const x = U.parse(e.target.value, unitOf(v.field)),
              r = (v.range || (V && V.range) || [0, 1]).slice();
            if (x === null) return drawLegend();
            r[i] = x;
            if (r[0] < r[1]) viewSet({ range: r });
            else (toast('The minimum must be below the maximum.'), drawLegend());
          }
        });
      bar.lo = num('lo', 'Minimum of the color scale', 0);
      bar.hi = num('hi', 'Maximum of the color scale', 1);
      bar.grad = h('button.grad', { type: 'button', title: 'Color scale settings', 'aria-label': 'Color scale settings', 'aria-haspopup': 'menu', onclick: e => scaleMenu(e.currentTarget) });
      bar.ticks = h('div.ticks');
      const what = fieldSelect('what', v.fill ? v.field : '', x => (x ? showField(x) : exec('display mesh')), [h('option', { value: '' }, 'Mesh')]);
      what.setAttribute('aria-label', 'Result shown in the picture');
      $('#what-box').replaceChildren(what, h('span', { id: 'what-unit' }));
      el.replaceChildren(h('div.bar', {}, bar.grad, h('i.mark', { hidden: true }), bar.ticks, bar.hi, bar.lo));
    }
    const u = unitOf(v.field);
    $('#what-unit').textContent = (v.fill && u ? U.label(u) : '') + (v.fill && !A.solved && !sk.on ? (u ? ', ' : '') + 'starting guess' : '') + (tall() > 1 ? `${v.fill && (u || !A.solved) ? ', ' : ''}height × ${tall()}` : '');
    $('#tab-note').textContent = picking ? $('#tab-note').textContent : '';
    if (el.hidden) return;
    const H = bar.ticks.clientHeight || 400,
      L = levels(clamp(Math.floor(H / 17), 3, 26));
    bar.grad.style.background = V && V.gradient ? V.gradient(v.map, v.bands, 'to top') : '';
    for (const [e, t] of [[bar.lo, L[0][1]], [bar.hi, L[L.length - 1][1]]]) if (document.activeElement !== e) e.value = t;
    for (const e of [bar.lo, bar.hi]) e.classList.toggle('set', !!v.range);
    bar.ticks.replaceChildren(...L.slice(1, -1).map(([t, text]) => h('span', { style: `bottom:${t * 100}%` }, text)));
  }

  /* ---------- mouse buttons: what a drag does in 3D. In 2D there is nothing to rotate, so that button pans ---------- */
  const MOUSE = [
      { id: 'zoombox', label: 'Left Rotates, Middle Zooms, Right Pans', map: { left: 'rotate', middle: 'box', right: 'pan' } },
      { id: 'pan', label: 'Left Rotates, Middle Pans, Right Zooms', map: { left: 'rotate', middle: 'pan', right: 'zoom' } },
      { id: 'middle', label: 'Middle Rotates, Ctrl + Middle Pans, Shift + Middle Zooms', map: { left: 'none', middle: 'rotate', ctrlMiddle: 'pan', shiftMiddle: 'zoom', right: 'box' } },
      { id: 'leftpan', label: 'Left Pans, Middle Rotates, Right Zooms', map: { left: 'pan', middle: 'rotate', right: 'zoom' } }
    ],
    DOES = { rotate: 'Rotate', pan: 'Pan', zoom: 'Zoom (drag up or down)', box: 'Zoom to a box (drag right; drag left to zoom out)', none: 'Select only' },
    mouseNow = () => MOUSE.find(m => m.id === store.get('mouse')) || MOUSE[0],
    useMouse = () => (MR.Viewer.mouse = { shiftLeft: 'pan', ctrlLeft: 'zoom', ...mouseNow().map });
  // the frame of a drag that zooms to a box
  function band(b) {
    const z = $('#zoombox');
    z.hidden = !b;
    if (!b) return;
    z.classList.toggle('out', b.x1 < b.x0);
    Object.assign(z.style, { left: Math.min(b.x0, b.x1) + 'px', top: Math.min(b.y0, b.y1) + 'px', width: Math.abs(b.x1 - b.x0) + 'px', height: Math.abs(b.y1 - b.y0) + 'px' });
  }
  function mouseSheet() {
    const body = h('div'),
      draw = () => {
        const m = mouseNow().map,
          row = (b, d) => h('tr', {}, h('td', {}, b), h('td', {}, d));
        body.replaceChildren(
          h('div.checks.radio', { role: 'radiogroup', 'aria-label': 'Mouse buttons' }, ...MOUSE.map(q => h('label', {}, h('input', { type: 'radio', name: 'mouse', checked: q.id === mouseNow().id, onchange: () => (store.set('mouse', q.id), useMouse(), draw()) }), q.label))),
          h('h3', {}, 'What Each Button Does Now'),
          h('div.table', {}, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Drag With'), h('th', {}, 'In 3D (In 2D, Rotate Becomes Pan)'))), h('tbody', {}, row('Left', DOES[m.left]), row('Middle', DOES[m.middle]), m.ctrlMiddle ? row('Ctrl + Middle', DOES[m.ctrlMiddle]) : '', m.shiftMiddle ? row('Shift + Middle', DOES[m.shiftMiddle]) : '', row('Right', DOES[m.right]), row('Shift + Left', DOES.pan), row('Ctrl + Left', DOES.zoom)))),
          h('p.note', {}, 'Always: the wheel zooms to the pointer, a click selects a boundary, a double click centers the view, and a right click opens a menu. On a touch screen, one finger rotates or pans and two fingers pan and zoom.')
        );
      };
    draw();
    openSheet('Mouse Buttons', [body, h('div.btns', {}, h('button.btn.main', { onclick: () => $('#sheet').close() }, 'OK'))], { small: true });
  }

  /* ---------- status and run controls ---------- */
  function drawStatus() {
    const s = $('#status');
    if (!A.geo) return;
    if (A.running) {
      const r = trace.res.cont,
        c = r && r[r.length - 1];
      s.textContent = [transient() ? `Time step ${A.runDone} of ${A.runTotal}` : `Iteration ${A.runDone} of ${A.runTotal}`, transient() ? `flow time ${U.text(A.time, 's')}` : '', transient() && A.courant ? `Courant ${fmt(A.courant, 2)}` : '', c ? `continuity ${fmt(c, 2)}` : '', A.ms ? `${fmt(A.ms, 2)} ms per iteration` : ''].filter(Boolean).join('  ·  ');
    } else if (!A.solved) s.textContent = `${plural(A.geo.nc, 'cell')}, ready to calculate`;
    else s.textContent = [transient() ? `Flow time ${U.text(A.time, 's')}` : plural(A.iter, 'iteration'), trace.res.cont ? `continuity ${fmt(trace.res.cont[trace.res.cont.length - 1], 2)}` : '', plural(A.geo.nc, 'cell')].filter(Boolean).join('  ·  ');
  }
  // a chart next to the picture, or one thing at a time
  function beside(on, keep = true) {
    A.split = on;
    if (keep) store.set('split', on);
    if (on && !A.side) A.side = 'residuals';
    go(on && !keep ? 'graphics' : A.tab || 'graphics');
  }
  function drawRunbar() {
    const b = $('#b-run'),
      n = $('#run-n');
    if (A.setup && document.activeElement !== n) n.value = transient() ? A.setup.run.steps : A.setup.run.iter;
    $('#run-unit').textContent = transient() ? 'time steps' : 'iterations';
    n.setAttribute('aria-label', transient() ? 'Number of Time Steps' : 'Number of Iterations');
    b.replaceChildren(icon(A.running ? 'stop' : 'play'), h('span', {}, A.running ? 'Stop' : 'Calculate'));
    b.disabled = !A.geo || sk.on;
    $('#b-init').disabled = !A.geo || sk.on;
    if (document.activeElement !== $('#case-name')) $('#case-name').value = A.name;
  }
  const roomy = () => !!A.split && innerWidth >= 1000 && $('#stage').clientWidth >= 640; // side by side only where both can be read
  function go(tab, focus) {
    const all = $('#panes'),
      two = roomy() && !sk.on;
    if (tab !== 'graphics') A.side = tab;
    for (const t of ['graphics', 'residuals', 'monitors', 'plot']) {
      const b = $('#t-' + t),
        onIt = t === tab;
      b.setAttribute('aria-selected', String(onIt));
      b.tabIndex = onIt ? 0 : -1;
      $('#pane-' + t).hidden = two ? t !== 'graphics' && t !== (A.side || 'residuals') : !onIt;
      if (onIt && focus) b.focus();
    }
    all.classList.toggle('two', two);
    all.classList.toggle('over', two && all.clientWidth < 1.25 * all.clientHeight);
    $('#b-split').setAttribute('aria-pressed', String(!!A.split));
    A.tab = tab;
    drawCharts();
    if (tab === 'plot') drawPlot();
    if (tab === 'graphics' && A.running) live();
  }
  function phoneTab(t) {
    document.body.dataset.tab = t;
    for (const b of $$('#phone button')) b.setAttribute('aria-current', String(b.dataset.go === t));
    if (t === 'view' && V) requestAnimationFrame(() => (V.render(), drawCharts()));
  }

  /* ================= 8 outline ================= */
  const optionLabel = (path, v) => {
    const f = findField(path),
      o = f && f.options && f.options.find(o => o[0] === v);
    return o ? o[1] : v;
  };
  const isOn = b => (b ? 'On' : 'Off');
  // current choice shown beside each entry
  const CHOICE = {
    mesh: () => (A.draft && !sk.on ? 'Not Rebuilt' : A.geo ? A.geo.nc.toLocaleString('en-US') + (A.geo.nc < 1e4 ? ' cells' : '') : ''),
    general: s => (transient() ? 'Transient' : 'Steady'),
    models: s => shortVisc(s) + (energyOn() ? ', Energy' : '') + (s.models.scalar ? ', Tracer' : ''),
    viscous: s => shortVisc(s),
    energy: () => isOn(energyOn()),
    tracer: s => isOn(s.models.scalar),
    material: s => s.material.name || 'Custom',
    cells: () => A.geo.cellZones.length + '',
    bcs: () => A.geo.zones.length + '',
    ref: s => U.text(s.ref.U, 'm/s', 3),
    methods: s => optionLabel('methods.scheme', s.methods.scheme),
    controls: s => (s.methods.scheme === 'simplec' ? '' : fmt(s.controls.p) + ', ') + fmt(s.controls.u),
    residuals: s => (s.conv.on ? fmt(s.conv.cont) : ''),
    reportdefs: s => s.monitors.length + '',
    init: s => (A.needInit ? 'Needed' : { hybrid: 'Hybrid', inlet: 'From Inlet', values: 'Standard', expr: 'Formula', saved: 'Saved Flow' }[s.init.mode]),
    run: s => (transient() ? `${s.run.steps} × ${U.text(s.run.dt, 's', 3)}` : s.run.iter + ''),
    meshview: () => isOn(A.view.mesh),
    contours: () => (A.view.fill ? fieldLabel(A.view.field) : 'Off'),
    vectors: () => isOn(A.view.vectors.on),
    lines: () => isOn(A.view.lines.on),
    tracks: () => isOn(A.view.particles.on),
    planes: () => (is3() && A.view.planes.length ? A.view.planes.length + '' : ''),
    iso: () => (A.view.iso.on ? 'On' : ''),
    line: () => (A.view.rakes.length ? A.view.rakes.length + '' : ''),
    point: () => (A.view.points.length ? A.view.points.length + '' : '')
  };
  const shortVisc = s => ({ inviscid: 'Inviscid', laminar: 'Laminar', sa: 'Spalart-Allmaras', ke: 'k-epsilon', rng: 'RNG k-epsilon', rke: 'Realizable k-epsilon', kw: 'k-omega', sst: 'SST k-omega', les: 'LES', smag: 'LES', dsmag: 'LES', sstdes: 'DES', sades: 'DES' })[s.models.visc] || optionLabel('models.visc', s.models.visc);
  const bcIcon = t => (/inlet/.test(t) ? 'inlet' : /outlet|outflow/.test(t) ? 'outlet' : t === 'symmetry' ? 'symmetry' : t === 'axis' ? 'axis' : t === 'far-field' ? 'far' : /inter/.test(t) ? 'axis' : 'wall');
  const GROUPS = [['mesh', 'Mesh'], ['setup', 'Setup'], ['solution', 'Solution'], ['results', 'Results'], ['help', 'Help']],
    AFTER = { motion: 'bcs', devices: 'bcs', adapt: 'mesh', study: 'run', parallel: 'run' }; // add-on entries that belong next to one of ours
  // every entry in order, as [group name, [entries]]; an entry's children follow it and carry its id as parent
  function entries() {
    const s = A.setup,
      all = [
        ...MR.schema.panels.filter(p => !p.show || safe(() => p.show(s, A.geo))),
        ...(MR.pageExt || []).map(x => ({ id: 'ext:' + x.id, title: MR.titleCase(x.panel.title), alias: [...(x.panel.alias || []), x.panel.title], group: x.id === 'guide' ? 'help' : x.panel.group || 'results', parent: x.panel.parent, ext: x }))
      ],
      ids = new Set(all.map(p => p.id));
    return GROUPS.map(([id, name]) => {
      const L = all.filter(p => (p.group || 'results') === id),
        top = L.filter(p => !p.parent || !ids.has(p.parent)),
        out = [];
      for (const p of top.slice()) {
        const i = top.findIndex(q => q.id === AFTER[p.id.replace(/^ext:/, '')]);
        if (i >= 0) (top.splice(top.indexOf(p), 1), top.splice(top.findIndex(q => q.id === AFTER[p.id.replace(/^ext:/, '')]) + 1, 0, p));
      }
      for (const p of top) out.push(p, ...L.filter(k => k.parent === p.id));
      return [name, out];
    }).filter(g => g[1].length);
  }
  const kidsOf = id => entries().flatMap(([, L]) => L.filter(p => p.parent === id));
  const open = { models: false, cells: true, bcs: true, monitors: true, graphics: true, surfaces: false, plots: false, reports: false, ...(store.get('open') || {}) };
  function fold(id, to = !open[id]) {
    open[id] = to;
    store.set('open', open);
    drawOutline();
  }
  // two quick clicks on the same entry; the outline is redrawn by the first, so the browser's own double click is not reliable
  const twice = { id: '', t: 0, open: false };
  function clicked(id) {
    const t = performance.now(),
      yes = twice.id === id && t - twice.t < 420;
    twice.id = yes ? '' : id;
    twice.t = t;
    return yes;
  }
  const choiceOf = p => {
    try {
      if (p.ext) return (p.ext.status && p.ext.status()) || '';
      if (CHOICE[p.id]) return CHOICE[p.id](A.setup);
      if (p.choice) return p.choice(A.setup, A.geo);
      const f = (p.fields || []).find(f => f.path);
      return f && f.type === 'bool' && /\.on$|^\w+\.\w+$/.test(f.path) ? isOn(get(f.path)) : '';
    } catch (e) {
      return '';
    }
  };
  function drawOutline() {
    if (!A.setup || !A.geo) return;
    const flags = {};
    for (const i of issues()) (flags[place(i.go).id] || (flags[place(i.go).id] = [])).push(i.text);
    const under = ids => ids.flatMap(k => flags[k] || []),
      node = (id, title, value, o = {}) => {
        const shut = o.kids && !open[id],
          f = [...(flags[id] || []), ...(shut ? under(o.kids) : [])];
        return h(
          'button.node' + (o.kid ? '.kid' : '') + (o.kids ? '.top' : ''),
          {
            'data-id': id,
            'aria-current': A.sel === id ? 'true' : null,
            'aria-expanded': o.kids ? String(!shut) : null,
            title: f.length ? f.join(' ') : null,
            onclick: () => {
              if (clicked(id)) {
                // a double click opens the entry for editing, or folds one that was already open
                if (o.kids && twice.open) return fold(id, false);
                select(id, { enter: true });
              } else {
                twice.open = !!open[id];
                if (o.kids && !open[id]) fold(id, true);
                select(id);
              }
              narrow();
            },
            oncontextmenu: e => (e.preventDefault(), entryMenu(id, e.clientX || e.detail ? { x: e.clientX, y: e.clientY } : e.currentTarget))
          },
          o.kids ? h('span.tw', { onclick: e => (e.stopPropagation(), fold(id)) }, icon('open')) : '',
          o.icon ? icon(o.icon) : '',
          h('span.t', {}, title),
          h('span.v', {}, value || ''),
          f.length ? h('i.flag', { role: 'img', 'aria-label': 'Needs attention' }) : ''
        );
      },
      out = [];
    for (const [name, list] of entries()) {
      out.push(h('h2', {}, name));
      for (const p of list) {
        if (p.parent && list.some(q => q.id === p.parent)) {
          if (open[p.parent]) out.push(node(p.id, p.title, choiceOf(p), { kid: 1 }));
          continue;
        }
        const zones = p.id === 'cells' ? A.geo.cellZones.map(z => ['cell:' + z.name, z.name, cellNote(z), 'box']) : p.id === 'bcs' ? A.geo.zones.map(z => ['bc:' + z.name, z.name, typeLabel(A.setup.bc[z.name].type), bcIcon(A.setup.bc[z.name].type)]) : [],
          kids = [...zones.map(z => z[0]), ...list.filter(q => q.parent === p.id).map(q => q.id)];
        out.push(node(p.id, p.title, choiceOf(p), { kids: kids.length ? kids : null }));
        if (open[p.id]) for (const [id, n, v, ic] of zones) out.push(node(id, n, v, { kid: 1, icon: ic }));
      }
    }
    const el = $('#outline'),
      top = el.scrollTop,
      focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.id : null,
      inside = el.contains(document.activeElement);
    el.replaceChildren(...out);
    el.scrollTop = top;
    if (inside && focus) {
      const b = [...el.querySelectorAll('.node')].find(n => n.dataset.id === focus);
      if (b) b.focus({ preventScroll: true });
    }
  }
  const cellNote = z => {
    const c = A.setup.cells[z.name] || {};
    return [MR.titleCase(z.type || 'fluid'), c.porous ? 'Porous' : '', ['fx', 'fy', 'fz', 'q'].some(k => c[k] !== undefined && c[k] !== '' && c[k] !== 0) ? 'Source' : ''].filter(Boolean).join(', ');
  };
  // earlier entry names and '#section' links, kept so that search, add-ons and old cases still land in the right place
  const MOVED = { 'monitors#add': 'reportdefs', 'monitors#list': 'reportdefs', 'lines#particles': 'tracks', 'lines#streamlines': 'lines', 'planes#iso': 'iso', 'plots#overlay': 'xyplot', 'plots#export': 'xyplot', 'reports#forces': 'forces', 'reports#flux': 'fluxes', 'reports#surface': 'surfint', 'reports#volume': 'volint', 'reports#probe': 'point', 'contours#surfaces': 'meshview', guide: 'ext:guide', compare: 'xyplot' };
  function place(id, focus) {
    if (focus && MOVED[id + focus]) return { id: MOVED[id + focus], focus: /#(add|overlay|export|list)$/.test(focus) ? focus : '' };
    if (focus && id === 'monitors' && focus.startsWith('conv.')) return { id: 'residuals', focus };
    if (id === 'boundaries') return { id: 'bcs', focus };
    if (MOVED[id]) return { id: MOVED[id], focus: focus || (id === 'compare' ? '#overlay' : '') };
    if (/^(bc|cell):/.test(id) || panelDef(id)) return { id, focus };
    return panelDef('ext:' + id) ? { id: 'ext:' + id, focus } : { id, focus };
  }
  let mounted = null;
  // whatever is half-typed in the panel is taken over before the panel changes
  function commit() {
    const e = document.activeElement;
    if (e && e !== document.body && $('#panel').contains(e) && e.matches('input,textarea,select')) e.blur();
  }
  function select(id0, o = {}) {
    commit();
    const to = place(id0, o.focus),
      id = to.id,
      p = panelDef(id);
    let focus = to.focus;
    if (id === 'bcs' && A.sel !== 'bcs') setTimeout(placeLabels, 0);
    A.sel = id;
    if (id.startsWith('bc:')) chosen.bcs = id.slice(3);
    if (id.startsWith('cell:')) chosen.cells = id.slice(5);
    const home = id.startsWith('bc:') ? 'bcs' : id.startsWith('cell:') ? 'cells' : p && p.parent;
    if (home && !open[home]) ((open[home] = true), store.set('open', open));
    if (V && !sk.on) V.highlight(id.startsWith('bc:') ? id.slice(3) : null);
    if (o.template) A.draft = { template: o.template, params: MR.defaults(o.template) };
    drawOutline();
    drawPanel(false);
    placeLabels();
    const n = [...$$('#outline .node')].find(n => n.dataset.id === id);
    if (n) n.scrollIntoView({ block: 'nearest' });
    if (innerWidth < 640 && document.body.dataset.tab !== 'panel' && o.stay !== true) phoneTab('panel');
    if (!focus && p && p.at) focus = p.at;
    if (focus) flash(focus, o.focus || o.enter);
    else if (o.enter) requestAnimationFrame(() => (e => e && e.focus({ preventScroll: true }))($('#panel section input, #panel .row input, #panel .row select, #panel .btn')));
    if (p && p.tab) go(p.tab);
  }
  // point out one box in the panel: '#section' or a setting's path
  function flash(what, focus = true) {
    requestAnimationFrame(() => {
      const el = what[0] === '#' ? $('#panel [data-sec="' + what.slice(1) + '"]') : $$('#panel [data-path]').find(e => e.dataset.path === what);
      if (!el) return;
      const row = el.closest('.row') || el;
      row.scrollIntoView({ block: 'center' });
      row.classList.remove('flash');
      void row.offsetWidth;
      row.classList.add('flash');
      const f = row.matches('input,select,textarea,button') ? row : row.querySelector('input,select,textarea,button');
      if (f && focus) f.focus({ preventScroll: true });
    });
  }
  const narrow = () => {
    document.body.classList.remove('drawer');
    $('#scrim').hidden = true;
    $('#b-outline').setAttribute('aria-expanded', 'false');
  };

  /* ---------- what a right click, or the dots beside a title, offers for each entry ---------- */
  const entryMenu = (id, at) => {
    const L = actionsFor(id, at).filter(Boolean);
    if (L.length) openMenu(at, L);
  };
  const typeMenu = (z, at) => openMenu(at, [{ head: 'Type of ' + z }, ...typesFor(z).map(t => ({ label: t[1], check: A.setup.bc[z].type === t[0], do: () => setType(z, t[0]) }))]);
  const shows = (k, o = {}) => ({ label: A.view[k].on ? 'Hide' : 'Display', do: () => (go('graphics'), viewSet({ [k]: { on: !A.view[k].on, ...o } })) });
  // actions on one boundary, shared by the outline, the list of zones and the picture
  const zoneActions = (z, at, inView) => {
    const seen = !is3() || !!zonesShown()[z],
      wall = A.setup.bc[z].type === 'wall';
    return [
      { head: z },
      { label: 'Edit…', do: () => select('bc:' + z, { enter: true }) },
      { label: 'Type', hint: typeLabel(A.setup.bc[z].type) + ' ▸', do: () => typeMenu(z, at) },
      { label: 'Copy To…', do: () => copySheet('bcs', z) },
      { sep: 1 },
      is3() && { label: seen ? 'Hide' : 'Show', do: () => viewSet({ zones: { [z]: !seen } }) },
      is3() && { label: 'Show Only This', do: () => showOnly([z]) },
      is3() && { label: 'Show All', do: () => showOnly(null) },
      { label: 'Fit to This', do: () => (go('graphics'), V && V.fit(z)) },
      { sep: 1 },
      { label: 'XY Plot Along It', do: () => makePlot({ field: A.view.field, along: 'zone', zone: z, axis: 'x' }).then(() => showPane('plot')) },
      wall ? { label: 'Report Forces', do: () => exec('report forces ' + quote(z)) } : { label: 'Report Mass Flow Rate', do: () => exec('report mass-flow on ' + quote(z)) },
      !inView && { label: 'Pathlines from Here', do: () => viewSet({ lines: { on: true, from: 'zone', zone: z } }) }
    ];
  };
  function actionsFor(id, at) {
    const p = panelDef(id),
      s = A.setup,
      edit = { label: 'Edit…', do: () => select(id, { enter: true }) },
      title = { head: p ? p.title : id.replace(/^\w+:/, '') },
      make = (label, what) => ({ label, do: () => newSurface(what) });
    if (id.startsWith('bc:')) return zoneActions(id.slice(3), at);
    if (id.startsWith('cell:')) return [title, edit, A.geo.cellZones.length > 1 && { label: 'Copy To…', do: () => copySheet('cells', id.slice(5)) }, { label: (s.cells[id.slice(5)] || {}).porous ? 'Turn Porous Zone Off' : 'Make Porous', do: () => (set('cells.' + id.slice(5) + '.porous', !(s.cells[id.slice(5)] || {}).porous), select(id)) }];
    const L = {
      mesh: () => [edit, { label: 'Check', do: meshCheck }, { label: 'Report Quality', do: () => exec('mesh quality') }, { label: 'Scale…', do: () => select('mesh', { focus: '#tools' }) }, { label: 'Read Mesh…', do: readMesh }, { label: 'Display Mesh', do: () => exec('display mesh') }],
      general: () => [edit, { label: transient() ? 'Switch to Steady' : 'Switch to Transient', do: () => set('general.time', transient() ? 'steady' : 'transient') }, { label: 'Check Mesh', do: meshCheck }],
      models: () => [edit, { label: 'Viscous Model…', do: () => select('viscous', { enter: true }) }, { label: 'Energy Equation', check: energyOn(), off: s.material.density === 'ideal-gas', do: () => set('models.energy', !s.models.energy) }],
      energy: () => [edit, { label: 'Energy Equation', check: energyOn(), off: s.material.density === 'ideal-gas', do: () => set('models.energy', !s.models.energy) }],
      tracer: () => [edit, { label: 'Tracer Equation', check: s.models.scalar, do: () => set('models.scalar', !s.models.scalar) }],
      viscous: () => [edit, ...findField('models.visc').options.map(o => ({ label: o[1], check: s.models.visc === o[0], do: () => set('models.visc', o[0]) }))],
      bcs: () => [edit, { label: 'Copy…', do: () => copySheet('bcs', chosen.bcs || zoneNames()[0]) }, { label: 'Operating Conditions…', do: () => select('general', { focus: 'general.pop' }) }, { label: 'Zone Names', check: A.view.names, do: () => viewSet({ names: !A.view.names }) }],
      cells: () => [edit, A.geo.cellZones.length > 1 && { label: 'Copy…', do: () => copySheet('cells', chosen.cells || A.geo.cellZones[0].name) }, { label: 'Mark a Region…', do: () => select('cells', { focus: '#mark' }) }],
      methods: () => [edit, { label: 'Default', do: () => resetPart('methods') }],
      controls: () => [edit, { label: 'Default', do: () => resetPart('controls') }],
      residuals: () => [edit, { label: 'Plot', do: () => showPane('residuals') }],
      resplot: () => [{ label: 'Plot', do: () => showPane('residuals') }, { label: 'Convergence Criteria…', do: () => select('residuals', { focus: 'conv.on' }) }],
      monitors: () => [edit, { label: 'Plot Residuals', do: () => showPane('residuals') }, { label: 'Plot Report Definitions', do: () => showPane('monitors') }],
      reportdefs: () => [edit, { label: 'New…', do: () => select('reportdefs', { focus: '#add' }) }, { label: 'Plot', do: () => showPane('monitors') }],
      init: () => [edit, { label: 'Initialize', off: A.running, do: startOver }, { label: 'Patch…', do: () => select('init', { focus: '#patch' }) }],
      run: () => [edit, { label: A.running ? 'Stop' : 'Calculate', do: () => (A.running ? stop() : run()) }, { label: 'Check Case', do: checkCase }],
      meshview: () => [edit, { label: 'Display', do: () => exec('display mesh') }, { label: 'Edges', check: A.view.mesh, do: () => viewSet({ mesh: !A.view.mesh }) }],
      contours: () => [edit, { label: A.view.fill ? 'Hide' : 'Display', do: () => (go('graphics'), viewSet({ fill: !A.view.fill })) }, { label: 'Auto Range', check: !A.view.range, do: () => viewSet({ range: A.view.range ? null : V.range.slice() }) }],
      vectors: () => [edit, shows('vectors')],
      lines: () => [edit, shows('lines')],
      tracks: () => [edit, shows('particles')],
      surfaces: () => [edit, is3() && make('New Plane', 'plane'), make('New Iso-Surface', 'iso'), make('New Line', 'line'), make('New Point', 'point')],
      planes: () => [edit, is3() ? make('New', 'plane') : { label: 'New Line', do: () => newSurface('line') }],
      iso: () => [edit, shows('iso')],
      line: () => [edit, make('New', 'line')],
      point: () => [edit, make('New', 'point')],
      plots: () => [edit, { label: 'XY Plot…', do: () => select('xyplot', { enter: true }) }, { label: 'Plot Residuals', do: () => showPane('residuals') }],
      xyplot: () => [edit, { label: 'Plot', do: () => makePlot({}).then(() => showPane('plot')) }],
      fluxes: () => [edit, { label: 'Report Fluxes', do: () => exec('report fluxes') }],
      forces: () => [edit, { label: 'Report Forces', do: () => exec('report forces') }],
      reports: () => [edit, { label: 'Report Fluxes', do: () => exec('report fluxes') }, { label: 'Report Forces', do: () => exec('report forces') }]
    }[id];
    return [title, ...(L ? L() : [edit])];
  }

  /* ================= 9 panels ================= */
  let rowN = 0;
  // one labelled setting; root and local let show-conditions look at both the case and the zone
  function fieldRow(f, base, local) {
    const s = A.setup;
    if (f.type === 'heading') return h('h3', {}, f.label);
    if (f.type === 'note') return h('p.note', {}, f.label);
    if (f.type === 'space')
      return h('div.row', { 'data-sec': 'space' }, h('label', { for: 'space' }, f.label), h('div.ctl', {}, menuOf('space', A.geo.axi ? 'axi' : 'planar', [['planar', 'Planar'], ['axi', 'Axisymmetric']], v => act(setSpace(v === 'axi').finally(() => panelSoon())))), h('div.help', {}, f.help));
    if (f.type === 'fixed') return h('div.row', {}, h('span.lab', {}, f.label), h('div.ctl.fixed', {}, safe(() => f.value(s, A.geo)) || ''), f.help ? h('div.help', {}, f.help) : '');
    const path = base + f.path,
      id = 'f' + ++rowN,
      v = get(path),
      say = m => {
        const r = $('#' + id),
          row = r && r.closest('.row');
        if (!row) return;
        const old = row.querySelector('.bad');
        if (old) old.remove();
        for (const e of row.querySelectorAll('.in')) e.setAttribute('aria-invalid', String(!!m));
        if (m) row.append(h('div.bad', { role: 'alert' }, m));
      };
    let ctl,
      wide = false;
    if (f.type === 'select') {
      const L = f.options.filter(o => !o[2] || o[2](s, A.geo));
      if (L.length === 2 && L.every(o => o[1].length < 11)) ctl = h('div.seg', { id, role: 'group', 'aria-label': f.label, 'data-path': path }, ...L.map(o => h('button', { type: 'button', 'aria-pressed': String(v === o[0]), onclick: () => set(path, o[0]) }, o[1])));
      else {
        ctl = h('select.in', { id, 'data-path': path, onchange: e => set(path, L[e.target.selectedIndex][0]) }, ...L.map(o => h('option', { value: String(o[0]) }, o[1])));
        ctl.value = String(v === undefined ? (f.def !== undefined ? f.def : L[0][0]) : v);
        wide = L.some(o => o[1].length > 18);
      }
    } else if (f.type === 'bool') ctl = h('label.switch', {}, h('input', { type: 'checkbox', id, 'data-path': path, checked: v === undefined ? !!f.def : !!v, onchange: e => set(path, e.target.checked) }), h('span'));
    else if (f.type === 'vec3') {
      const a = v || f.def || [0, 0, 0],
        n = f.dims || (is3() || f.path === 'general.gravity' ? 3 : 2);
      ctl = h(
        'div.vec',
        { id, 'data-path': path, role: 'group', 'aria-label': f.label },
        ...[0, 1, 2].slice(0, n).map(i =>
          h('input.in', {
            value: U.edit(a[i], f.unit).text,
            'aria-label': f.label + ' ' + 'xyz'[i],
            title: 'xyz'[i],
            autocomplete: 'off',
            onchange: e => {
              if (e.target.value === e.target.defaultValue) return say('');
              const r = U.read(e.target.value, f.unit);
              if (!r.ok || r.value === undefined) return say(r.error || 'Type a number.');
              const b = (get(path) || a).slice();
              b[i] = r.value;
              say('');
              set(path, b);
            }
          })
        )
      );
      wide = true;
    } else {
      const expr = f.type === 'expr',
        text = f.type === 'text',
        shown = v === undefined ? (f.def !== undefined ? f.def : '') : v,
        plain = !text && isNum(shown);
      ctl = h('input.in', {
        id,
        'data-path': path,
        value: badText[path] !== undefined ? badText[path] : plain && shown !== '' ? U.edit(+shown, f.unit).text : shown,
        'aria-invalid': badText[path] !== undefined ? 'true' : null,
        inputmode: expr || text || MR.units ? null : 'decimal',
        autocomplete: 'off',
        spellcheck: 'false',
        placeholder: f.hint || (f.opt ? (f.path.startsWith('init') && !(s.init.mode === 'values' && /^init\.[uvwps]$/.test(f.path)) ? 'as at the inlet' : '0') : null),
        onchange: e => {
          const raw = e.target.value.trim();
          if (e.target.value === e.target.defaultValue && !A.bad[path]) return; // untouched: do not re-round it
          if (raw === '' && f.opt) {
            say('');
            delete A.bad[path];
            delete badText[path];
            return set(path, undefined);
          }
          try {
            coerce.note = '';
            const x = text ? raw : coerce(path, raw, f, 'display');
            say('');
            delete A.bad[path];
            delete badText[path];
            set(path, x);
            if (raw === '' && x === 0) e.target.value = '0';
            else if (!text && isNum(x)) e.target.value = U.edit(+x, f.unit).text; // 72 F reads as kelvin at once
            if (coerce.note) toast(coerce.note);
          } catch (err) {
            say(err.message);
            A.bad[path] = `${f.label}: ${err.message}`;
            badText[path] = raw;
            drawOutline();
          }
        },
        onkeydown: e => {
          if (e.key === 'Enter') e.target.blur();
          const st = f.step || 0;
          if (st && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && isNum(e.target.value)) {
            e.preventDefault();
            const x = clamp(+(+e.target.value + (e.key === 'ArrowUp' ? st : -st)).toPrecision(6), f.min !== undefined ? f.min : -Infinity, f.max !== undefined ? f.max : Infinity);
            e.target.value = x;
          }
        }
      });
      if (expr && !plain && String(shown).length > 12) wide = true;
    }
    const unit = f.unit && f.type !== 'vec3' ? h('span.unit', {}, isNum(v === undefined ? 0 : v) ? U.label(f.unit) : f.unit) : '', // formulas work in SI
      row = h(
        'div.row' + (wide ? '.wide' : ''),
        {},
        f.type === 'vec3' || (f.type === 'select' && ctl.tagName !== 'SELECT') ? h('span.lab', {}, f.label + (f.type === 'vec3' && f.unit ? `, ${U.label(f.unit)}` : '')) : h('label', { for: id }, f.label),
        h('div.ctl', {}, ctl, unit),
        f.help ? h('div.help', {}, f.help) : ''
      );
    if (A.bad[path]) row.append(h('div.bad', {}, A.bad[path].replace(/^[^:]*: /, '')));
    return row;
  }
  const visible = (list, local) => list.filter(f => !f.show || safe(() => f.show(A.setup, local || A.setup, A.geo))),
    safe = fn => {
      try {
        return fn();
      } catch (e) {
        return false;
      }
    };
  // a heading with nothing under it is dropped
  function fieldRows(list, base = '', local) {
    const L = visible(list, local);
    return L.filter((f, i) => f.type !== 'heading' || (L[i + 1] && L[i + 1].type !== 'heading')).map(f => fieldRow(f, base, local));
  }
  const panelDef = id => {
    for (const [, L] of entries()) for (const p of L) if (p.id === id) return p;
    return null;
  };
  const guide = () => (MR.pageExt || []).find(x => x.id === 'guide' && x.open);
  const section = (id, title, ...kids) => h('section', { 'data-sec': id }, title ? h('h3', { tabindex: '-1' }, title) : '', ...kids);
  // keepScroll: redraw in place after a change, holding on to focus and scroll position
  function drawPanel(keep, path) {
    if (!A.setup || !A.geo) return;
    const el = $('#panel'),
      top = el.scrollTop,
      act = document.activeElement,
      inside = el.contains(act),
      key = inside ? act.dataset.path || act.id || (act.closest('[data-path]') || { dataset: {} }).dataset.path : null,
      typing = inside && act.matches('input:not([type=checkbox]),textarea') && keep && !path,
      nth = inside ? [...el.querySelectorAll('input,select,button,textarea')].indexOf(act) : -1;
    if (typing) return; // never pull a box out from under someone
    if (!keep) commit();
    const id = A.sel;
    if (mounted && (!keep || mounted.id !== id)) {
      safe(() => mounted.ext.unmount && mounted.ext.unmount());
      mounted = null;
    }
    if (keep && mounted) return;
    rowN = 0;
    let title,
      body = [],
      lead = '',
      back = null,
      kind = '';
    document.body.classList.remove('wide');
    const at = e => entryMenu(id, e.currentTarget),
      tools = () => [
        guide() && id !== 'ext:guide' ? h('button.icon', { 'aria-label': 'Help on this', title: 'Help on this', onclick: () => (select('ext:guide'), guide().open('for/' + id.replace(/^ext:/, '').replace(/^(bc|cell):.*/, (_, k) => (k === 'bc' ? 'bcs' : 'cells')))) }, icon('help')) : '',
        h('button.icon', { 'aria-label': 'Actions', title: 'Actions', 'aria-haspopup': 'menu', onclick: at }, icon('dots'))
      ];
    const here = issues().filter(i => place(i.go).id === id && i.text);
    if (id.startsWith('bc:') && A.setup.bc[id.slice(3)]) {
      title = id.slice(3);
      kind = typeLabel(A.setup.bc[title].type);
      back = 'bcs';
      body = bcPanel(title);
    } else if (id.startsWith('cell:') && A.setup.cells[id.slice(5)]) {
      title = id.slice(5);
      kind = MR.titleCase((A.geo.cellZones.find(z => z.name === title) || {}).type || 'fluid');
      back = 'cells';
      body = cellPanel(title);
    } else {
      const p0 = panelDef(id),
        p = p0 && p0.of ? panelDef(p0.of) : p0;
      if (!p) {
        A.sel = 'mesh';
        return drawPanel(keep);
      }
      title = p.title;
      lead = p.note || '';
      if (p.ext) {
        const box = h('div.ext'),
          wide = !!p.ext.panel.wide;
        document.body.classList.toggle('wide', wide && store.get('wide') !== false);
        el.replaceChildren(
          h(
            'header',
            {},
            h('h1', {}, title),
            wide ? h('button.icon.wider', { 'aria-label': 'Wide or narrow', title: 'Wide or narrow', onclick: () => store.set('wide', document.body.classList.toggle('wide')) }, icon('wide')) : '',
            ...tools()
          ),
          box
        );
        mounted = { id, ext: p.ext };
        try {
          p.ext.mount(box, app);
        } catch (e) {
          box.append(h('p.issue', {}, 'This part could not start: ' + e.message));
        }
        return;
      }
      body = PANEL[p.id] ? PANEL[p.id](p) : fieldRows(p.fields || []);
    }
    el.replaceChildren(
      h('header', {}, back ? h('button.icon', { 'aria-label': 'Back to the list', title: 'Back to the list', onclick: () => select(back) }, icon('undo')) : '', h('h1', {}, title, kind ? h('small', {}, kind) : ''), ...tools()),
      ...here.map(i => h('p.issue', { role: 'alert' }, i.text)),
      lead ? h('p.lead', {}, lead) : '',
      ...body.flat(9).filter(Boolean)
    );
    el.scrollTop = keep ? top : 0;
    if (inside && keep) {
      const L = [...el.querySelectorAll('input,select,button,textarea')],
        t = (key && L.find(e => e.dataset.path === key || e.id === key)) || L[nth];
      if (t) t.focus({ preventScroll: true });
    }
  }

  /* ---------- surfaces: everything a result can be shown, released, plotted or reported on ---------- */
  function surfaces() {
    if (!A.geo) return [];
    const v = A.view;
    return [
      ...A.geo.zones.map(z => ({ name: z.name, kind: 'zone', type: typeLabel(A.setup.bc[z.name].type) })),
      ...(is3() ? v.planes.map(p => ({ name: p.name, kind: 'plane', type: 'Plane', of: p })) : []),
      ...(v.iso.on ? [{ name: ISO, kind: 'iso', type: 'Iso-Surface', of: v.iso }] : []),
      ...v.rakes.map(q => ({ name: q.name, kind: 'line', type: 'Line', of: q })),
      ...v.points.map(q => ({ name: q.name, kind: 'point', type: 'Point', of: q }))
    ];
  }
  const ISO = 'iso-surface-1',
    freeName = base => {
      const used = surfaces().map(s => s.name);
      let n = 1;
      while (used.includes(base + '-' + n)) n++;
      return base + '-' + n;
    },
    surfaceOf = w => {
      const L = surfaces(),
        s = L.find(s => s.name === near(w, L.map(q => q.name)));
      if (!s) throw Error(`There is no surface called "${w}". You have: ${L.map(q => q.name).join(', ')}.`);
      return s;
    },
    defOf = s => (s.kind === 'plane' ? { plane: { origin: s.of.origin, normal: s.of.normal } } : s.kind === 'iso' ? { iso: { field: s.of.field, value: s.of.value } } : s.kind === 'line' ? { line: { a: s.of.a, b: s.of.b } } : { point: s.of.p }),
    target = s => (s.kind === 'zone' ? { zone: s.name } : { surf: defOf(s) }), // as the engine wants it
    onSurface = s => (s.kind === 'zone' ? { zone: s.name } : { surface: s.name }), // as a report definition keeps it
    releaseFrom = s => (s.kind === 'zone' ? { from: 'zone', zone: s.name } : { from: 'surface', surface: s.name }),
    plottable = () => surfaces().filter(s => s.kind === 'zone' || s.kind === 'line'),
    plotOn = w => {
      const L = plottable(),
        s = L.find(s => s.name === near(w, L.map(q => q.name)));
      if (!s) throw Error(`There is no boundary or line called "${w}". You have: ${L.map(q => q.name).join(', ')}.`);
      return s.kind === 'zone' ? { along: 'zone', zone: s.name } : { along: 'line', a: s.of.a.slice(), b: s.of.b.slice(), line: s.name };
    };
  // report definitions name their surface; the engine gets where it is now
  const forEngine = () => ({
    ...A.setup,
    monitors: A.setup.monitors.map(m => {
      const s = m.surface && surfaces().find(q => q.name === m.surface);
      return m.surface ? { ...m, surf: s ? defOf(s) : { point: [NaN, NaN, NaN] } } : m;
    })
  });
  const middle = () => {
    const b = A.geo.bounds,
      m = mid(),
      n = v => +v.toPrecision(5);
    return { m: m.map(n), at: x => n(b.lo[0] + x * (b.hi[0] - b.lo[0])), lo: b.lo.map(n), hi: b.hi.map(n) };
  };
  function newSurface(kind) {
    const q = middle(),
      show = { planes: 'planes', iso: 'iso', rakes: 'line', points: 'point' };
    let o;
    if (kind === 'plane') o = { planes: A.view.planes.concat({ name: freeName('plane'), origin: q.m, normal: [0, 0, 1], on: true }) };
    else if (kind === 'line') o = { rakes: A.view.rakes.concat({ name: freeName('line'), a: [q.at(0.8), q.lo[1], q.m[2]], b: [q.at(0.8), q.hi[1], q.m[2]], on: true }) };
    else if (kind === 'point') o = { points: A.view.points.concat({ name: freeName('point'), p: [q.at(0.75), q.m[1], q.m[2]], on: true }) };
    else return middleOf(A.view.iso.field).then(v => (viewSet({ iso: { on: true, value: A.view.iso.value || v } }), select('iso')));
    viewSet(o);
    select(show[Object.keys(o)[0]]);
  }
  const showField = (id, say = true) => viewSet({ field: id, range: null, ...autoLook(id), fill: true }, say),
    showOnly = (list, say = true) => viewSet({ zones: Object.fromEntries(A.geo.zones.map(z => [z.name, list ? list.includes(z.name) : undefined])) }, say);

  /* ---------- text typed into boxes that wait for a button is kept, whatever panel is open ---------- */
  const kept = {};
  function keepBox(tag, props) {
    const e = h(tag, { autocomplete: 'off', ...props });
    e.addEventListener('input', () => (kept[props.id] = e.value));
    if (kept[props.id] !== undefined) e.value = kept[props.id];
    return e;
  }
  const drop = (...ids) => ids.forEach(i => delete kept[i]);

  /* ---------- a parent entry: its parts, each with what it is set to ---------- */
  function hub(id) {
    return kidsOf(id).map(p =>
      h(
        'div.item',
        {},
        h('div.t', {}, p.title, h('small', {}, choiceOf(p) || ' ')),
        ({ vectors: 'vectors', lines: 'lines', tracks: 'particles', iso: 'iso' })[p.id]
          ? h('button.btn', { 'aria-pressed': String(A.view[{ vectors: 'vectors', lines: 'lines', tracks: 'particles', iso: 'iso' }[p.id]].on), onclick: () => shows({ vectors: 'vectors', lines: 'lines', tracks: 'particles', iso: 'iso' }[p.id]).do() }, 'Display')
          : p.id === 'contours'
            ? h('button.btn', { 'aria-pressed': String(A.view.fill), onclick: () => viewSet({ fill: !A.view.fill }) }, 'Display')
            : p.id === 'meshview'
              ? h('button.btn', { 'aria-pressed': String(!A.view.fill && A.view.mesh), onclick: () => exec('display mesh') }, 'Display')
              : p.id === 'resplot' || p.id === 'residuals'
                ? h('button.btn', { onclick: () => showPane('residuals') }, 'Plot')
                : '',
        h('button.btn', { onclick: () => select(p.id, { enter: true }) }, 'Edit…')
      )
    );
  }

  /* ---------- zone lists: pick one, then Type, Edit or Copy; a double click edits ---------- */
  const chosen = { bcs: '', cells: '' };
  function zoneList(kind, rows) {
    const pre = kind === 'bcs' ? 'bc:' : 'cell:',
      q = lower(kept['zf-' + kind] || ''),
      L = rows.filter(r => !q || lower(r[0] + ' ' + r[1]).includes(q));
    return [
      rows.length > 9 ? h('div.row.wide', {}, keepBox('input.in', { id: 'zf-' + kind, placeholder: 'Filter by name or type', 'aria-label': 'Filter', oninput: () => setTimeout(() => (drawPanel(true, '#'), (e => e && (e.focus(), e.setSelectionRange(99, 99)))($('#zf-' + kind))), 0) })) : '',
      h(
        'div.list',
        { role: 'group', 'aria-label': kind === 'bcs' ? 'Boundary zones' : 'Cell zones' },
        ...L.map(([name, note, ic]) =>
          h(
            'button.node',
            {
              'data-zone': name,
              'aria-pressed': String(chosen[kind] === name),
              onclick: () => {
                if (clicked('list:' + name)) return select(pre + name, { enter: true });
                chosen[kind] = name;
                if (V && kind === 'bcs') V.highlight(name);
                drawPanel(true, '#');
              },
              oncontextmenu: e => (e.preventDefault(), (chosen[kind] = name), entryMenu(pre + name, { x: e.clientX, y: e.clientY }))
            },
            icon(ic),
            h('span.t', {}, name),
            h('span.v', {}, note)
          )
        ),
        L.length ? '' : h('p.note', {}, 'No zone matches.')
      )
    ];
  }
  const typeSelect = (zone, id) => {
    const s = h('select.in', { id, 'aria-label': 'Type of ' + zone, 'data-path': 'type.' + zone, onchange: e => setType(zone, e.target.value) }, ...typesFor(zone).map(t => h('option', { value: t[0] }, t[1])));
    s.value = A.setup.bc[zone].type;
    return s;
  };
  function bcPanel(z) {
    const b = A.setup.bc[z],
      fields = fieldRows(MR.schema.bc[b.type] || [], 'bc.' + z + '.', b);
    return [
      h('div.row', {}, h('label', { for: 'bct' }, 'Type'), h('div.ctl', {}, typeSelect(z, 'bct'))),
      ...fields,
      fields.length && b.type === 'wall' && !energyOn() ? h('p.note', {}, 'Turn on the energy equation under Models to set thermal conditions.') : '',
      h('div.btns', {}, h('button.btn', { onclick: () => copySheet('bcs', z) }, icon('copy'), 'Copy…'), h('button.btn', { onclick: () => (go('graphics'), V && V.fit(z)) }, icon('target'), 'Fit to This'))
    ];
  }
  function copyBC(from, to, say = true) {
    to = to.filter(z => z !== from);
    if (!to.length) return toast('Choose at least one other boundary.');
    remember('copy');
    for (const z of to) {
      A.setup.bc[z] = clone(A.setup.bc[from]);
      const g = A.geo.zones.find(q => q.name === z);
      if (g) g.type = A.setup.bc[z].type;
    }
    if (say) echo(`boundary ${quote(from)} copy ${to.map(quote).join(' ')}`);
    log(`Copied the conditions of ${from} to ${to.join(', ')}.`, 'ok');
    applySoon();
    changed('bc');
  }
  function copyCells(from, to) {
    if (!to.length) return toast('Choose at least one other cell zone.');
    remember('copy');
    for (const z of to) A.setup.cells[z] = clone(A.setup.cells[from]);
    log(`Copied the conditions of ${from} to ${to.join(', ')}.`, 'ok');
    applySoon();
    changed('cells');
  }
  // from one zone to any others
  function copySheet(kind, from) {
    const names = kind === 'bcs' ? zoneNames() : A.geo.cellZones.map(z => z.name),
      sel = new Set(),
      box = h('div.checks.tall'),
      draw = () =>
        box.replaceChildren(
          ...names
            .filter(n => n !== from)
            .map(n => h('label', {}, h('input', { type: 'checkbox', checked: sel.has(n), onchange: e => (e.target.checked ? sel.add(n) : sel.delete(n)) }), n, kind === 'bcs' ? h('span.dim', {}, typeLabel(A.setup.bc[n].type)) : ''))
        ),
      all = f => () => (names.filter(n => n !== from).forEach(n => (f(n) ? sel.add(n) : sel.delete(n))), draw());
    draw();
    openSheet(
      'Copy Conditions',
      [
        h('div.row', {}, h('label', { for: 'cp-from' }, 'From Zone'), h('div.ctl', {}, menuOf('cp-from', from, names, v => ((from = v), sel.delete(v), draw())))),
        h('div.row.wide', {}, h('span.lab', {}, 'To Zones'), box),
        h('div.btns', {}, h('button.btn', { onclick: all(() => true) }, 'All'), kind === 'bcs' ? h('button.btn', { onclick: all(n => A.setup.bc[n].type === A.setup.bc[from].type) }, 'Same Type') : '', h('button.btn', { onclick: all(() => false) }, 'None')),
        h('div.btns', {}, h('button.btn.main', { onclick: () => (sel.size ? ($('#sheet').close(), (kind === 'bcs' ? copyBC : copyCells)(from, [...sel])) : toast('Tick at least one zone to copy to.')) }, 'Copy'), h('button.btn', { onclick: () => $('#sheet').close() }, 'Close'))
      ],
      { small: true }
    );
  }
  const PANEL = {};
  PANEL.general = p => [
    section(
      'mesh',
      'Mesh',
      h(
        'div.btns',
        {},
        h('button.btn', { onclick: () => select('mesh', { focus: '#tools' }) }, 'Scale…'),
        h('button.btn', { onclick: () => act(meshCheck()) }, 'Check'),
        h('button.btn', { onclick: () => act(exec('mesh quality')) }, 'Report Quality'),
        h('button.btn', { onclick: () => select('meshview') }, 'Display…'),
        MR.units ? h('button.btn', { onclick: () => flash((p.fields.find(f => /^general\.units/.test(f.path)) || {}).path || '#mesh') }, 'Units…') : ''
      )
    ),
    ...fieldRows(p.fields)
  ];
  PANEL.models = p => {
    const more = kidsOf('models').filter(k => !k.of);
    return [...fieldRows(p.fields), more.length ? section('more', 'More Models', ...more.map(k => h('div.item', {}, h('div.t', {}, k.title, h('small', {}, choiceOf(k) || 'Off')), h('button.btn', { onclick: () => select(k.id, { enter: true }) }, 'Edit…')))) : ''];
  };
  PANEL.bcs = () => {
    const Z = zoneNames(),
      z = (chosen.bcs = Z.includes(chosen.bcs) ? chosen.bcs : Z.find(n => /inlet/.test(A.setup.bc[n].type)) || Z[0]);
    return [
      ...zoneList('bcs', A.geo.zones.map(q => [q.name, typeLabel(A.setup.bc[q.name].type), bcIcon(A.setup.bc[q.name].type)])),
      h('div.row', {}, h('label', { for: 'bct' }, 'Type'), h('div.ctl', {}, typeSelect(z, 'bct'))),
      h('div.btns', {}, h('button.btn.main', { onclick: () => select('bc:' + z, { enter: true }) }, 'Edit…'), h('button.btn', { onclick: () => copySheet('bcs', z) }, 'Copy…'), h('button.btn', { onclick: () => select('general', { focus: 'general.pop' }) }, 'Operating Conditions…'), h('button.btn', { onclick: () => select('mesh', { focus: '#tools' }) }, 'Periodic…')),
      h('p.note', {}, matchMedia('(pointer: coarse)').matches ? 'Tap a boundary in the picture to open it. The dots at the top offer more.' : 'Click a boundary in the picture to open it. Right-click for more.')
    ];
  };
  PANEL.cells = () => {
    const Z = A.geo.cellZones.map(z => z.name),
      z = (chosen.cells = Z.includes(chosen.cells) ? chosen.cells : Z[0]),
      kinds = MR.schema.cellTypes || [['fluid', 'Fluid']],
      cur = A.geo.cellZones.find(q => q.name === z) || {},
      ty = menuOf('czt', cur.type || 'fluid', kinds, v => act(changeMesh({ op: 'zonetype', name: z, type: v }).then(() => select('cells'))));
    return [
      ...zoneList('cells', A.geo.cellZones.map(q => [q.name, cellNote(q), 'box'])),
      h('div.row', {}, h('label', { for: 'czt' }, 'Type'), h('div.ctl', {}, ty), kinds.length < 2 ? h('div.help', {}, 'Every cell zone is a fluid in this version. Solid parts are not included.') : ''),
      h('div.btns', {}, h('button.btn.main', { onclick: () => select('cell:' + z, { enter: true }) }, 'Edit…'), h('button.btn', { disabled: Z.length < 2, onclick: () => copySheet('cells', z) }, 'Copy…'), h('button.btn', { onclick: () => select('general', { focus: 'general.pop' }) }, 'Operating Conditions…')),
      markForm()
    ];
  };
  function cellPanel(z) {
    return [...fieldRows(MR.schema.cell, 'cells.' + z + '.', A.setup.cells[z]), h('div.btns', {}, h('button.btn', { disabled: A.geo.cellZones.length < 2, onclick: () => copySheet('cells', z) }, icon('copy'), 'Copy…'))];
  }
  function markForm() {
    const kinds = MR.schema.cellTypes || null;
    const name = keepBox('input.in', { id: 'mk-name', placeholder: 'filter' }),
      ex = keepBox('input.in', { id: 'mk-expr', placeholder: 'x > 0.4 && x < 0.5', spellcheck: 'false' }),
      type = kinds ? h('select.in', { id: 'mk-type' }, ...kinds.map(k => h('option', { value: k[0] }, k[1]))) : null;
    return section(
      'mark',
      'Mark a Region as a New Cell Zone',
      h('div.row', {}, h('label', { for: 'mk-name' }, 'Name'), h('div.ctl', {}, name)),
      type ? h('div.row', {}, h('label', { for: 'mk-type' }, 'Type'), h('div.ctl', {}, type)) : '',
      h('div.row.wide', {}, h('label', { for: 'mk-expr' }, 'Cells Where'), h('div.ctl', {}, ex), h('div.help', {}, 'A condition on x, y and z of the cell centers, in meters.')),
      h(
        'div.btns',
        {},
        h(
          'button.btn',
          {
            onclick: () => {
              const n = name.value.trim().replace(/\s+/g, '-'),
                t = ex.value.trim();
              if (!n || !t) return toast('Give the region a name and a condition.');
              drop('mk-name', 'mk-expr');
              echo(`mesh mark ${quote(n)} ${t}`);
              act(changeMesh({ op: 'mark', name: n, expr: t, type: type ? type.value : 'fluid' }).then(g => g && select('cell:' + n)));
            }
          },
          'Create'
        )
      )
    );
  }

  /* ---------- materials ---------- */
  const library = kind => (MR.materials && MR.materials.length ? MR.materials : MR.defaultMaterials).filter(m => (m.kind || 'fluid') === kind);
  function useMaterial(m, say = true) {
    remember('material');
    const M = A.setup.material;
    for (const k of ['rho', 'mu', 'cp', 'kt', 'M', 'beta']) if (m[k] !== undefined && m[k] !== null) M[k] = m[k];
    if (m.set) Object.assign(M, m.set); // a library entry may bring its own viscosity law
    M.name = m.name;
    if (say) echo('material ' + (m.id || m.name));
    applySoon();
    changed('material');
  }
  PANEL.material = p => {
    const L = library('fluid'),
      s = h('select.in', { id: 'lib', onchange: e => e.target.value && useMaterial(L[+e.target.value]) }, h('option', { value: '' }, A.setup.material.name && !L.some(m => m.name === A.setup.material.name) ? A.setup.material.name : 'Choose a fluid…'));
    const groups = new Map();
    L.forEach((m, i) => (groups.get(m.group || '') || groups.set(m.group || '', []).get(m.group || '')).push([m, i]));
    for (const [g, list] of groups) (g ? s.appendChild(h('optgroup', { label: MR.titleCase(g) })) : s).append(...list.map(([m, i]) => h('option', { value: i }, m.name)));
    const i = L.findIndex(m => m.name === A.setup.material.name);
    if (i >= 0) s.value = i;
    const cur = L[i];
    return [h('div.row.wide', { 'data-sec': 'library' }, h('label', { for: 'lib' }, 'Fluid Database'), h('div.ctl', {}, s), cur && (cur.note || cur.source) ? h('div.help', {}, [cur.note, cur.source].filter(Boolean).join(' ')) : ''), ...fieldRows(p.fields)];
  };
  /* ---------- reference values ---------- */
  const zonePick = (id, value, first, fn) => menuOf(id, value || '', [['', first], ...zoneNames()], v => v && act(fn(v)));
  async function computeRef(z, say = true) {
    await applyNow();
    const q = await call('bc.values', { zone: z }),
      r = {},
      n = v => +(+v).toPrecision(6);
    if (q.U > 1e-12) r.U = n(q.U);
    if (q.rho > 0) r.rho = n(q.rho);
    remember('ref');
    Object.assign(A.setup.ref, r, { from: z });
    if (say) echo('compute-from ' + quote(z));
    log(`Reference values from ${z}: ${[r.U && 'velocity ' + U.text(r.U, 'm/s'), r.rho && 'density ' + U.text(r.rho, 'kg/m³')].filter(Boolean).join(', ')}.${r.U ? '' : ' The fluid stands still there, so the reference velocity is unchanged.'}`, 'ok');
    applySoon();
    changed('ref');
  }
  PANEL.ref = p => [section('from', '', h('div.row', {}, h('label', { for: 'rf' }, 'Compute From'), h('div.ctl', {}, zonePick('rf', zoneNames().includes(A.setup.ref.from) ? A.setup.ref.from : '', 'Choose a zone…', z => computeRef(z))), h('div.help', {}, 'Takes the velocity and density from a boundary. Set the area and length yourself.'))), section('', 'Reference Values', ...fieldRows(p.fields))];
  /* ---------- methods and controls ---------- */
  function resetPart(k) {
    remember(k);
    A.setup[k] = clone(MR.defaultSetup()[k]);
    if (k === 'controls') suggestMomentum(false);
    log(`${k === 'methods' ? 'Solution methods' : 'Under-relaxation factors'} are back at their defaults.`, 'ok');
    applySoon();
    changed(k);
  }
  PANEL.methods = p => [...fieldRows(p.fields), h('div.btns', {}, h('button.btn', { onclick: () => resetPart('methods') }, 'Default')), h('p.note', {}, 'If a case will not settle, run it with First Order Upwind for momentum for a hundred iterations, then switch to Second Order Upwind and carry on.')];
  PANEL.controls = p => [...fieldRows(p.fields), h('div.btns', {}, h('button.btn', { onclick: () => resetPart('controls') }, 'Default'), h('button.btn', { onclick: () => relax({ p: 0.2, u: 0.5, k: 0.5, e: 0.5, mut: 0.7, T: 0.8, s: 0.8, rho: 0.7 }) }, 'Gentle'))];
  function relax(o) {
    remember('controls');
    Object.assign(A.setup.controls, o);
    log('Under-relaxation factors set to gentle values, for cases that will not settle.', 'ok');
    applySoon();
    changed('controls');
  }

  /* ---------- residuals and report definitions ---------- */
  const resTable = () =>
    trace.x.length
      ? h('div.table', {}, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Residual'), h('th.n', {}, 'Now'))), h('tbody', {}, ...resKeys().map(k => h('tr', {}, h('td', {}, RES[k] ? RES[k][0] : k), h('td.n', {}, fmt(trace.res[k][trace.res[k].length - 1], 3)))))))
      : '';
  PANEL.residuals = p => [h('div.btns', {}, h('button.btn.main', { onclick: () => showPane('residuals') }, 'Plot')), ...fieldRows(p.fields), A.running ? '' : resTable()];
  PANEL.monitors = () => [...hub('monitors'), h('div.btns', {}, h('button.btn', { disabled: !A.setup.monitors.length, onclick: () => showPane('monitors') }, 'Plot Report Definitions'))];
  function addMonitor(m, say = true) {
    remember('monitors');
    let id = m.dir && /drag|lift/.test(m.dir) ? m.dir : m.kind,
      n = 1;
    while (A.setup.monitors.some(q => q.id === id + (n > 1 ? n : ''))) n++;
    A.setup.monitors.push({ ...m, id: id + (n > 1 ? n : '') });
    if (say) echo(monitorLine(m));
    log(`Added the report definition ${m.name}.`, 'ok');
    applySoon();
    changed('monitors');
  }
  // the console line that makes this report definition again
  const monitorLine = m => {
    const Z = (m.zones || []).map(quote).join(' '),
      at = () => quote(m.zone || m.surface || ''),
      how = m.how && m.how !== 'area' ? ' ' + Object.keys(HOWS).find(k => HOWS[k] === m.how && !VOLS.test(k)) : '',
      line = {
        coef: () => `${m.dir}${m.angle ? ' angle=' + m.angle : ''} ${Z}`,
        moment: () => `moment ${m.axis || 'z'} ${Z}`,
        force: () => `force-${m.dir} ${Z}`,
        point: () => `${m.field} at ${m.point.join(',')}`,
        surface: () => `${m.field}${how} on ${at()}`,
        flow: () => `mass-flow on ${at()}`,
        vflow: () => `volume-flow on ${at()}`,
        volume: () => `${Object.keys(HOWS).find(k => VOLS.test(k) && HOWS[k] === (m.how || 'mean'))} ${m.field}`
      }[m.kind]();
    return `monitor ${line} name="${String(m.name).replace(/"/g, '')}"`;
  };
  const mform = { kind: 'drag', zones: null, on: '', field: 'temperature', how: 'area', point: [0, 0, 0], angle: 0, edit: '' },
    MKINDS = [
      ['drag', 'Drag Coefficient'],
      ['lift', 'Lift Coefficient'],
      ['moment', 'Moment Coefficient'],
      ['forcex', 'Force, X'],
      ['forcey', 'Force, Y'],
      ['forcez', 'Force, Z'],
      ['surface', 'Surface Report'],
      ['flow', 'Mass Flow Rate'],
      ['vflow', 'Volume Flow Rate'],
      ['volume', 'Volume Report'],
      ['point', 'Value at a Point']
    ];
  function editMonitor(m) {
    Object.assign(mform, { edit: m.id, kind: m.kind === 'coef' ? m.dir : m.kind === 'force' ? 'force' + m.dir : m.kind, zones: m.zones ? m.zones.slice() : mform.zones, on: m.zone || m.surface || '', field: m.field || mform.field, how: m.how || mform.how, point: m.point ? m.point.slice() : mform.point, angle: m.angle || 0, axis: m.axis || 'z' });
    kept['mo-name'] = m.name;
    drawPanel(true, '#');
    flash('#add');
  }
  PANEL.reportdefs = () => {
    const M = A.setup.monitors,
      f = mform,
      again = () => panelSoon(),
      kinds = MKINDS.filter(k => k[0] !== 'forcez' || is3()),
      force = /drag|lift|moment|force/.test(f.kind),
      S = surfaces().filter(s => s.kind !== 'point');
    if (f.edit && !M.some(m => m.id === f.edit)) ((f.edit = ''), drop('mo-name'));
    if (!shownFields().some(x => x.id === f.field)) f.field = 'velocity-magnitude';
    if (!f.zones || !f.zones.every(z => A.setup.bc[z])) f.zones = walls().filter(z => /body|airfoil|part/i.test(z));
    if (!f.zones.length) f.zones = walls().slice(0, 1);
    if (!S.some(s => s.name === f.on)) f.on = (S.find(s => /outlet/.test(s.name)) || S[0]).name;
    const hows = (f.kind === 'volume' ? VHOW : HOW).filter(o => !/^(flow|vflow|size)$/.test(o[0]));
    if (!hows.some(o => o[0] === f.how)) f.how = hows[0][0];
    const save = () => {
      const s = S.find(q => q.name === f.on),
        label = kinds.find(k => k[0] === f.kind)[1],
        z = f.zones;
      if (force && !z.length) return toast('Tick at least one wall zone.');
      const m = /drag|lift/.test(f.kind)
          ? { kind: 'coef', dir: f.kind, angle: +f.angle || 0, zones: z.slice(), name: label + (M.some(m => m.name === label && m.id !== f.edit) ? ' of ' + z.join(', ') : '') }
          : f.kind === 'moment'
            ? { kind: 'moment', axis: is3() ? f.axis || 'z' : 'z', zones: z.slice(), name: label + (is3() ? ' about ' + (f.axis || 'z').toUpperCase() : '') }
            : force
              ? { kind: 'force', dir: f.kind.slice(5), zones: z.slice(), name: label + ' on ' + z.join(', ') }
              : f.kind === 'surface'
                ? { kind: 'surface', ...onSurface(s), field: f.field, how: f.how, name: `${fieldLabel(f.field)} on ${s.name}` }
                : /flow/.test(f.kind)
                  ? { kind: f.kind, ...onSurface(s), name: label + ' on ' + s.name }
                  : f.kind === 'point'
                    ? { kind: 'point', field: f.field, point: f.point.slice(), name: `${fieldLabel(f.field)} at ${f.point.slice(0, A.geo.dim).map(v => fmt(v, 3)).join(', ')}` }
                    : { kind: 'volume', field: f.field, how: f.how, name: `${fieldLabel(f.field)} over the Volume` },
        typed = (kept['mo-name'] || '').trim(),
        i = M.findIndex(q => q.id === f.edit);
      if (typed) m.name = typed;
      drop('mo-name');
      if (i < 0) return addMonitor(m);
      remember('monitors');
      M[i] = { ...m, id: f.edit };
      f.edit = '';
      log(`Changed the report definition ${m.name}.`, 'ok');
      applySoon();
      changed('monitors');
    };
    return [
      section(
        'list',
        '',
        ...M.map(m =>
          h(
            'div.item' + (m.id === f.edit ? '.on' : ''),
            { ondblclick: () => editMonitor(m) },
            h('div.t', {}, m.name, h('small', {}, trace.mon[m.id] && trace.mon[m.id].length ? U.text(trace.mon[m.id][trace.mon[m.id].length - 1], monitorUnit(m), 5) : m.zones ? m.zones.join(', ') : m.zone || m.surface || '')),
            h('button.btn', { onclick: () => editMonitor(m) }, 'Edit…'),
            h('button.icon', { 'aria-label': 'Delete ' + m.name, title: 'Delete', onclick: () => (remember('monitors'), (A.setup.monitors = M.filter(q => q !== m)), applySoon(), changed('monitors'), drawCharts()) }, icon('trash'))
          )
        ),
        M.length ? h('div.btns', {}, h('button.btn', { onclick: () => showPane('monitors') }, 'Plot')) : h('p.note', {}, 'Nothing is watched yet besides the residuals. Create one below, and its curve appears under Monitors when you run.')
      ),
      section(
        'add',
        f.edit ? 'Edit ' + ((M.find(m => m.id === f.edit) || {}).name || '') : 'New',
        h('div.row', {}, h('label', { for: 'mo-kind' }, 'Report Type'), h('div.ctl', {}, menuOf('mo-kind', f.kind, kinds, v => ((f.kind = v), (f.how = v === 'volume' ? 'mean' : 'area'), again())))),
        force ? zoneChecks(f.zones, z => (f.zones = z)) : '',
        ...(/drag|lift/.test(f.kind) ? ways() : []),
        /drag|lift/.test(f.kind) ? numRow('mo-angle', is3() ? 'Stream Angle' : 'Flow Direction', f.angle, '°', v => (f.angle = v), is3() ? 'Turns the stream from the drag direction towards the lift direction.' : 'Angle of the oncoming stream above the x axis. Drag acts along it, lift across it.') : '',
        f.kind === 'moment' && is3() ? h('div.row', {}, h('label', { for: 'mo-ax' }, 'Moment Axis'), h('div.ctl', {}, menuOf('mo-ax', f.axis || 'z', [['x', 'X'], ['y', 'Y'], ['z', 'Z']], v => (f.axis = v)))) : '',
        /surface|flow/.test(f.kind) ? h('div.row', {}, h('label', { for: 'mo-zone' }, 'Surface'), h('div.ctl', {}, menuOf('mo-zone', f.on, S.map(s => s.name), v => (f.on = v)))) : '',
        /surface|volume/.test(f.kind) ? h('div.row.wide', {}, h('label', { for: 'mo-how' }, 'Average or Extreme'), h('div.ctl', {}, menuOf('mo-how', f.how, hows, v => (f.how = v)))) : '',
        /surface|point|volume/.test(f.kind) ? h('div.row', {}, h('label', { for: 'mo-field' }, 'Field Variable'), h('div.ctl', {}, fieldSelect('mo-field', f.field, v => (f.field = v)))) : '',
        f.kind === 'point' ? pointRow('mo-pt', 'Point', f.point, v => (f.point = v)) : '',
        f.kind === 'point' && A.view.points.length ? h('div.row', {}, h('label', { for: 'mo-ps' }, 'Point Surface'), h('div.ctl', {}, menuOf('mo-ps', '', [['', 'Choose…'], ...A.view.points.map(p => p.name)], v => v && ((f.point = A.view.points.find(p => p.name === v).p.slice()), again())))) : '',
        h('div.row', {}, h('label', { for: 'mo-name' }, 'Name'), h('div.ctl', {}, keepBox('input.in', { id: 'mo-name', placeholder: 'Automatic' }))),
        h('div.btns', {}, h('button.btn.main', { onclick: save }, f.edit ? 'OK' : 'Create'), f.edit ? h('button.btn', { onclick: () => ((f.edit = ''), drop('mo-name'), again()) }, 'Cancel') : '')
      )
    ];
  };
  const showPane = t => {
    go(t);
    if (innerWidth < 640) phoneTab('view');
  };
  function zoneChecks(sel, set, list = walls(), label = 'Wall Zones') {
    if (!list.length) return h('p.note', {}, 'This mesh has no walls.');
    const S = new Set(sel);
    return h('div.row.wide', {}, h('span.lab', {}, label), h('div.checks' + (list.length > 8 ? '.tall' : ''), {}, ...list.map(z => h('label', {}, h('input', { type: 'checkbox', checked: S.has(z), onchange: e => (e.target.checked ? S.add(z) : S.delete(z), set([...S])) }), z))));
  }
  function numRow(id, label, v, unit, set, help, o = {}) {
    const was = kept['num:' + id],
      e = h('input.in', {
      id,
      value: was ? was.text : U.edit(v, unit).text,
      'aria-invalid': was ? 'true' : null,
      autocomplete: 'off',
      onkeydown: ev => ev.key === 'Enter' && ev.target.blur(),
      onchange: ev => {
        const box = ev.target;
        if (box.value === box.defaultValue && !was) return;
        const r = U.read(box.value, unit),
          bad = !r.ok || r.value === undefined,
          row = box.closest('.row'),
          old = row.querySelector('.bad');
        if (old) old.remove();
        box.setAttribute('aria-invalid', String(bad));
        if (bad) return (kept['num:' + id] = { text: box.value, error: r.error || 'Type a number.' }), row.append(h('div.bad', { role: 'alert' }, r.error || 'Type a number.'));
        drop('num:' + id);
        if (r.note) toast(r.note);
        set(o.int ? Math.round(r.value) : r.value);
      }
    });
    return h('div.row', {}, h('label', { for: id }, label), h('div.ctl', {}, e, unit ? h('span.unit', {}, U.label(unit)) : ''), help ? h('div.help', {}, help) : '', was ? h('div.bad', {}, was.error) : '');
  }
  function pointRow(id, label, v, set, pick = true, unit = 'm') {
    const n = A.geo.dim,
      boxes = [0, 1, 2].slice(0, n).map(i =>
        h('input.in', {
          id: i ? null : id,
          value: U.edit(v[i], unit).text,
          'aria-label': label + ' ' + 'XYZ'[i],
          title: 'XYZ'[i],
          autocomplete: 'off',
          onchange: e => {
            if (e.target.value === e.target.defaultValue) return;
            const x = U.parse(e.target.value, unit);
            e.target.setAttribute('aria-invalid', String(x === null));
            if (x === null) return;
            const q = v.slice();
            q[i] = x;
            v = q;
            set(q);
          }
        })
      );
    return h(
      'div.row.wide',
      {},
      h('label', { for: id }, `${label}, ${'XYZ'.slice(0, n).split('').join(', ')}${unit ? ' (' + U.label(unit) + ')' : ''}`),
      h(
        'div.ctl',
        {},
        h('div.vec', { style: `grid-template-columns:repeat(${n},minmax(0,1fr))` }, ...boxes),
        pick
          ? h('button.icon', { 'aria-label': `Pick ${lower(label)} in the picture`, title: 'Pick in the Picture', onclick: async () => {
              const p = await pickPoint(`Click the picture to place the ${lower(label)}`);
              set(p.map(x => +x.toPrecision(5)));
              if (innerWidth < 640) phoneTab('panel');
              drawPanel(true, '#');
            } }, icon('target'))
          : ''
      )
    );
  }

  /* ---------- initialization and run ---------- */
  // variables that can be patched, with their units
  const patchable = () => {
    const s = A.setup,
      f = shownFields().map(q => q.id);
    return [
      ['pressure', 'Gauge Pressure', 'Pa'],
      ['x-velocity', 'X Velocity', 'm/s'],
      ['y-velocity', 'Y Velocity', 'm/s'],
      is3() && ['z-velocity', 'Z Velocity', 'm/s'],
      energyOn() && ['temperature', 'Temperature', 'K'],
      s.models.scalar && ['tracer', 'Tracer', ''],
      f.includes('turbulent-kinetic-energy') && ['k', 'Turbulent Kinetic Energy', 'm²/s²'],
      f.includes('turbulent-dissipation') && ['e', 'Turbulent Dissipation Rate', 'm²/s³'],
      f.includes('specific-dissipation') && ['e', 'Specific Dissipation Rate', '1/s'],
      f.includes('modified-viscosity') && ['nt', 'Modified Turbulent Viscosity', 'm²/s']
    ].filter(Boolean);
  };
  async function patchFlow(o, say = true) {
    const v = patchable().find(p => p[0] === o.field) || patchable()[0],
      r = U.read(String(o.value), v[2], { expr: true, bare: say ? 'display' : 'stored' });
    if (!r.ok) throw Error(r.error);
    if (r.expr !== undefined) check(r.expr);
    if (o.where) check(o.where);
    if (A.running) await stop();
    if (A.needInit) await initCase({ quiet: true });
    const n = await call('patch', { field: v[0], value: r.expr !== undefined ? r.expr : r.value, cells: o.cells || '', where: o.where || '' });
    if (say) echo(`patch ${v[0]} ${/\s/.test(o.value) ? '"' + o.value + '"' : o.value}${o.cells ? ' in ' + quote(o.cells) : ''}${o.where ? ' where ' + o.where : ''}`);
    if (n.cells) undo.past.push({ patch: true, what: 'Patch of ' + v[1] });
    undo.path = '';
    log(n.cells ? `Patched ${v[1].toLowerCase()} in ${plural(n.cells, 'cell')}.` : 'No cell matches that condition, so nothing changed.', n.cells ? 'ok' : 'warn');
    await refresh();
    drawStatus();
  }
  async function computeInit(z, say = true) {
    await applyNow();
    const q = await call('bc.values', { zone: z }),
      n = v => +(Math.abs(v) < 1e-12 ? 0 : +v).toPrecision(6),
      i = { ...A.setup.init, mode: 'values', from: z };
    for (const k of ['u', 'v', 'w', 'p']) i[k] = n(q[k] || 0);
    if (!is3()) delete i.w;
    if (energyOn() && q.T > 0) i.T = n(q.T);
    if (A.setup.models.scalar) i.s = n(q.s || 0);
    for (const k of ['TI', 'mr']) if (q[k] !== undefined) i[k] = q[k];
    if (say) remember('init');
    A.setup.init = i;
    log(`Initial values computed from ${z}.`, 'ok');
    changed('init');
  }
  const pform = { field: 'pressure', cells: '' };
  PANEL.init = p => {
    const i = A.setup.init,
      L = patchable(),
      Z = A.geo.cellZones.map(z => z.name);
    if (!L.some(v => v[0] === pform.field)) pform.field = L[0][0];
    if (!Z.includes(pform.cells)) pform.cells = '';
    const v = L.find(q => q[0] === pform.field),
      rows = fieldRows(p.fields),
      from = i.mode === 'values' ? h('div.row', { 'data-sec': 'from' }, h('label', { for: 'if' }, 'Compute From'), h('div.ctl', {}, zonePick('if', zoneNames().includes(i.from) ? i.from : '', 'Choose a zone…', z => computeInit(z))), h('div.help', {}, 'Fills in the values below from a boundary.')) : '';
    return [
      rows[0],
      from,
      ...rows.slice(1),
      h('div.btns', {}, h('button.btn.main', { onclick: () => act(startOver()) }, 'Initialize')),
      h('p.note', {}, 'Initializing throws away the current solution. Changing settings and calculating again does not.'),
      section(
        'patch',
        'Patch',
        h('div.row', {}, h('label', { for: 'pt-f' }, 'Variable'), h('div.ctl', {}, menuOf('pt-f', pform.field, L.map(q => [q[0], q[1]]), x => ((pform.field = x), panelSoon())))),
        h('div.row', {}, h('label', { for: 'pt-v' }, 'Value'), h('div.ctl', {}, keepBox('input.in', { id: 'pt-v', spellcheck: 'false' }), v[2] ? h('span.unit', {}, U.label(v[2])) : '')),
        h('div.row', {}, h('label', { for: 'pt-z' }, 'Zones to Patch'), h('div.ctl', {}, menuOf('pt-z', pform.cells, [['', 'All Cell Zones'], ...Z], x => (pform.cells = x)))),
        h('div.row.wide', {}, h('label', { for: 'pt-w' }, 'Only Where'), h('div.ctl', {}, keepBox('input.in', { id: 'pt-w', placeholder: 'x < 0.1 && y > 0', spellcheck: 'false' })), h('div.help', {}, 'Leave empty for the whole zone. Changes one variable and keeps the rest of the solution.')),
        h('div.btns', {}, h('button.btn', { onclick: () => ((kept['pt-v'] || '').trim() ? act(patchFlow({ field: pform.field, value: kept['pt-v'].trim(), cells: pform.cells, where: (kept['pt-w'] || '').trim() })) : toast('Type the value to patch first.')) }, 'Patch'))
      )
    ];
  };
  // everything that does not fit together, in one list
  let caseNote = null;
  function checkCase() {
    const L = issues();
    caseNote = L;
    if (!L.length) log('Checked the case: no problems found.', 'ok');
    for (const i of L) log(`${i.block ? 'Must fix' : 'Worth a look'}: ${i.text}`, i.block ? 'err' : 'warn');
    if (A.sel === 'run') panelSoon();
    else toast(L.length ? `${plural(L.length, 'thing')} to look at. See the console.` : 'No problems found.');
  }
  PANEL.run = p => {
    const s = A.setup;
    return [
      h('div.btns', {}, h('button.btn', { onclick: checkCase }, 'Check Case…')),
      caseNote ? section('check', '', caseNote.length ? caseNote.map(i => h('div.item', {}, h('div.t', {}, i.text), h('button.btn', { onclick: () => select(i.go) }, 'Show'))) : h('p.note', {}, 'No problems found.')) : '',
      ...fieldRows(p.fields),
      transient() ? h('p.note', {}, `${s.run.advance === 'adaptive' ? 'With the first step size this would cover' : 'This covers'} ${U.text(s.run.dt * s.run.steps, 's', 3)} of flow time.${A.courant ? ` Courant number now: ${fmt(A.courant, 3)}.` : ''}`) : '',
      h('div.btns', {}, h('button.btn.main' + (A.running ? '.stop' : ''), { id: 'p-calc', onclick: calc }, icon(A.running ? 'stop' : 'play'), A.running ? 'Stop' : 'Calculate'), h('button.btn', { onclick: () => act(startOver()) }, 'Initialize')),
      h('p.note', {}, A.solved ? 'Calculate carries on from the present solution.' : ''),
      A.running ? '' : resTable()
    ];
  };

  /* ================= 10 mesh and sketch panels ================= */
  const SHAPE_TEXT = {
    channel: 'A straight duct, or a round pipe drawn as half a section.',
    cavity: 'A closed box, for a sliding lid or natural convection.',
    step: 'A duct that suddenly gets taller.',
    nozzle: 'A passage that narrows to a throat and opens again.',
    cylinder: 'A round, square or slender bar in a wide stream.',
    airfoil: 'Any NACA four-digit wing section in a wide stream. The angle of attack turns the section, not the stream, so lift is the force along y. The quarter chord sits at x = 0.',
    plate: 'A thin plate with the stream running along it.',
    tee: 'Two streams that join.',
    fins: 'A row of blocks on the floor of a duct.',
    wedge: 'A ramp for supersonic flow.',
    elbow: 'A round pipe with a bend.',
    sketch: 'Your own outline and bodies, drawn or typed.',
    stl: 'A closed part from an STL file, in a box of air.'
  };
  const groupOf = t => (g => ({ 'Heat Transfer': 'Heat', '3D': '3D Shapes' })[g] || g)(groupName(t)),
    groupName = t => MR.titleCase(t.group || (t.sketch ? 'Your own' : t.three ? '3D' : '2D'));
  const changedShape = () => {
    const a = A.draft.params,
      b = { ...MR.defaults(A.recipe.template), ...A.recipe.params };
    return Object.keys(a).some(k => String(a[k]) !== String(b[k] === undefined ? a[k] : b[k]));
  };
  // sizes and counts a mesher cannot use, said before it tries
  function shapeError(t, params) {
    const usual = MR.defaults(t.id);
    for (const p of t.params) {
      const v = params[p.k];
      if (p.opts || p.text || (p.show && !safe(() => p.show(params)))) continue;
      if (!isNum(v)) return `${MR.titleCase(p.label)} needs a number.`;
      if (p.min !== undefined && +v < p.min) return `${MR.titleCase(p.label)} cannot be below ${fmt(p.min)}.`;
      if (p.max !== undefined && +v > p.max) return `${MR.titleCase(p.label)} cannot be above ${fmt(p.max)}.`;
      if (+usual[p.k] > 0 && !/angle|offset|attack|position|bias/i.test(p.label) && p.min === undefined && !(+v >= 1e-9) && !(+v === 0 && /layer|gap/i.test(p.label))) return `${MR.titleCase(p.label)} must be above zero.`;
    }
    return '';
  }
  // an outline that crosses itself, doubles a point or encloses nothing cannot be meshed at any cell size
  function sketchError(d) {
    const loops = [['The outline', d.outer], ...(d.bodies || []).map(b => ['The body ' + b.name, b.pts])],
      side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
      say = p => p.map(v => fmt(U.to('m')(v), 3)).join(', ');
    for (const [name, P] of loops) {
      const n = P.length,
        size = Math.max(...[0, 1].map(k => Math.max(...P.map(p => p[k])) - Math.min(...P.map(p => p[k])))),
        area = P.reduce((s, p, i) => s + p[0] * P[(i + 1) % n][1] - P[(i + 1) % n][0] * p[1], 0) / 2;
      for (let i = 0; i < n; i++) if (Math.hypot(P[i][0] - P[(i + 1) % n][0], P[i][1] - P[(i + 1) % n][1]) < 1e-9 * size) return `${name} has two points in the same place, at ${say(P[i])}. Delete one of them.`;
      if (n < 400)
        for (let i = 0; i < n; i++)
          for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            const [a, b, c, e] = [P[i], P[i + 1], P[j], P[(j + 1) % n]];
            if (side(a, b, c) * side(a, b, e) < 0 && side(c, e, a) * side(c, e, b) < 0) return `${name} crosses itself: the edge that starts at ${say(a)} meets the one that starts at ${say(c)}. Move a point so that no edges cross.`;
          }
      if (!(Math.abs(area) > 1e-6 * size * size)) return `${name} encloses no area: its points lie on one line.`;
    }
    return '';
  }
  // about how many cells these settings give: the mesh there is, or a usual one of this shape, scaled by the counts and sizes that changed
  function guessCells(t, params) {
    const same = A.recipe && A.recipe.template === t.id && A.geo,
      from = same ? { ...MR.defaults(t.id), ...A.recipe.params } : MR.defaults(t.id),
      three = t.three || t.stl || /3D/i.test(groupOf(t) + t.name) || +params.depth > 0,
      dims = three ? 3 : 2,
      counts = t.params.filter(p => !p.opts && !p.text && (/cells|elements? (along|across|around)|number of/i.test(p.label) || /^n[a-z]?$/.test(p.k)) && !/layer/i.test(p.label)),
      sizes = t.params.filter(p => !p.opts && !p.text && /element size|cell size/i.test(p.label));
    if (!sizes.length && counts.length > 1 && counts.every(p => /cells/i.test(p.label)) && !same) return { n: counts.reduce((k, p) => k * +params[p.k], +params.depth > 0 ? +params.nz || 8 : 1), sure: true };
    let n = same ? A.geo.nc : t.stl ? 160000 : three ? 30000 : 8000,
      by = 1;
    const single = counts.length === 1; // one number that sets the fineness everywhere
    for (const p of counts) by *= Math.max(1e-6, +params[p.k] / (+from[p.k] || 1)) ** (single ? (t.stl ? dims : Math.min(dims, 2)) : 1);
    for (const p of sizes) by *= ((+from[p.k] || 1) / Math.max(1e-30, +params[p.k])) ** dims;
    const deep = q => (+q.depth > 0 && !t.three ? +q.nz || 8 : 1);
    n *= (by * deep(params)) / (same ? deep(from) : 1);
    return { n, sure: same || by !== 1 };
  }
  const draftNow = () => {
    if (A.draft) return A.draft;
    if (A.recipe && A.recipe.template && templateOf(A.recipe.template)) return { template: A.recipe.template, params: { ...MR.defaults(A.recipe.template), ...A.recipe.params }, sketch: A.recipe.sketch, extra: A.recipe.extra };
    return null;
  };
  const pickFile = (accept, fn) => {
    const f = $('#file');
    f.value = '';
    f.accept = accept;
    f.onchange = () => f.files[0] && fn(f.files[0]);
    f.click();
  };
  const readable = () => ['.msh', '.cas', ...Object.keys(MR.importers || {}).map(k => '.' + k), ...((MR.importers || {}).step ? ['.stp'] : []), ...Object.keys(MR.openers || {}).map(k => '.' + k)].filter((x, i, a) => a.indexOf(x) === i);
  function qualityText() {
    const q = A.geo.quality;
    return `${plural(q.cells, 'cell')}, ${plural(q.faces, 'face')}, ${plural(q.nodes, 'node')}\n  Minimum orthogonal quality ${fmt(q.orth, 3)} (1 is best), maximum skewness ${fmt(q.skew, 3)} (0 is best)\n  Worst face angle ${fmt(q.maxNon, 3)}°, average ${fmt(q.meanNon, 3)}°\n  Longest cell ${fmt(q.maxAR, 3)} times its width\n  Smallest cell ${fmt(q.minV, 3)}, largest ${fmt(q.maxV, 3)} ${is3() ? 'm³' : 'm²'}`;
  }
  const clone2 = d => ({ ...d, params: { ...d.params } }); // keeps file buffers by reference
  // the usual questions about a mesh, answered in the console
  function meshCheck() {
    if (!A.geo) throw Error('Build or read a mesh first.');
    const g = A.geo,
      q = g.quality,
      b = g.bounds,
      names = g.zones.map(z => z.name),
      twin = names.filter((n, i) => names.indexOf(n) !== i),
      wrong = [q.bad ? `${plural(q.bad, 'cell is', 'cells are')} inside out (negative volume). Rebuild with a larger or smoother cell size.` : '', !(q.minV > 0) && !q.bad ? 'The smallest cell has no volume.' : '', q.maxNon >= 80 ? `The worst face angle is ${fmt(q.maxNon, 3)}°, which can upset the solver.` : '', twin.length ? 'Two boundaries share the name ' + twin[0] + '.' : ''].filter(Boolean);
    log(
      `Domain extents\n${['x', 'y', 'z']
        .slice(0, g.dim)
        .map((a, i) => `  ${a}: ${U.text(b.lo[i], 'm')} to ${U.text(b.hi[i], 'm')}`)
        .join('\n')}\nCell volumes\n  Smallest ${fmt(q.minV, 3)}, largest ${fmt(q.maxV, 3)} ${is3() ? 'm³' : 'm²'}\nCells, faces, nodes\n  ${q.cells.toLocaleString('en-US')}, ${q.faces.toLocaleString('en-US')}, ${q.nodes.toLocaleString('en-US')} in ${plural(g.cellZones.length, 'cell zone')} and ${plural(g.zones.length, 'boundary zone')}`
    );
    if (wrong.length) for (const w of wrong) log(w, 'err');
    else log('Mesh check done: no problems found.', 'ok');
  }
  const readMesh = () => desk ? act(desk.ask('mesh')) : pickFile(readable().join(',') + ',.zip,.stl', f => act(openFile(f)));
  PANEL.mesh = () => {
    const d = draftNow(),
      t = d && templateOf(d.template),
      groups = new Map(),
      fresh = !!A.draft;
    for (const q of MR.templates) (groups.get(groupOf(q)) || groups.set(groupOf(q), []).get(groupOf(q))).push(q);
    const s = h(
      'select.in',
      {
        id: 'shape',
        onchange: e => {
          if (!e.target.value) return;
          A.draft = { template: e.target.value, params: MR.defaults(e.target.value) };
          if (templateOf(e.target.value).sketch) sk.enter(sk.data || sampleSketch());
          else if (sk.on) sk.leave(true);
          drawPanel(true, '#');
        }
      },
      d ? '' : h('option', { value: '' }, A.recipe && A.recipe.import ? 'Read from ' + A.recipe.import : 'Choose a shape…'),
      ...[...groups].map(([g, L]) => h('optgroup', { label: g }, ...L.map(q => h('option', { value: q.id }, q.name))))
    );
    if (d) s.value = d.template;
    const put = (k, v) => {
      if (!A.draft) A.draft = clone2(d);
      A.draft.params[k] = v;
      panelSoon();
      drawOutline();
    };
    const rows = [];
    if (t) {
      for (const p of t.params) {
        if (p.show && !safe(() => p.show(d.params))) continue;
        const v = d.params[p.k],
          id = 'p-' + p.k;
        if (p.opts) {
          const o = h('select.in', { id, onchange: e => put(p.k, e.target.value) }, ...p.opts.map(x => (Array.isArray(x) ? h('option', { value: x[0] }, x[1]) : h('option', {}, x))));
          o.value = v;
          rows.push(h('div.row', {}, h('label', { for: id }, p.label === 'Shape' ? 'Cross-Section' : p.label), h('div.ctl', {}, o), p.help ? h('div.help', {}, p.help) : ''));
        } else if (p.text) rows.push(h('div.row', {}, h('label', { for: id }, p.label), h('div.ctl', {}, h('input.in', { id, value: v, autocomplete: 'off', onchange: e => put(p.k, e.target.value.trim()) })), p.help ? h('div.help', {}, p.help) : ''));
        else rows.push(numRow(id, p.label, v, p.unit === 'm' ? 'm' : '', x => put(p.k, x), p.help, p));
        if (p.unit && p.unit !== 'm' && !p.opts && !p.text) rows[rows.length - 1].querySelector('.ctl').append(h('span.unit', {}, p.unit));
      }
      const flat = !t.three && !/3D/i.test(groupOf(t) + t.name) && !/axisym/.test(String(d.params.kind || '')) && !t.flat;
      if (flat)
        rows.push(
          numRow('p-depth', 'Depth', d.params.depth || 0, 'm', x => put('depth', Math.max(0, x)), 'Leave at 0 to stay in 2D. Any other value stretches the shape into 3D.'),
          d.params.depth > 0 ? numRow('p-nz', 'Cells Through the Depth', d.params.nz || 8, '', x => put('nz', Math.max(1, Math.round(x)))) : ''
        );
    }
    const q = A.geo.quality,
      bin = Math.max(...q.hist, 1),
      size = A.geo.bounds.hi.map((v, i) => v - A.geo.bounds.lo[i]).slice(0, A.geo.dim),
      rate = q.maxNon < 65 ? 'good' : q.maxNon < 80 ? 'usable' : 'poor',
      build = async () => {
        const r = d,
          own = t.sketch ? { sketch: sk.on ? sk.export() : r.sketch } : {};
        if (t.stl && !r.file && !(A.recipe && A.recipe.template === 'stl')) return toast('Choose an STL file first.');
        const same = A.recipe && A.recipe.template === r.template,
          from = same ? { ...MR.defaults(r.template), ...A.recipe.params } : MR.defaults(r.template),
          diff = Object.entries(r.params).filter(([k, v]) => from[k] !== v);
        const wrong = shapeError(t, r.params);
        if (wrong) return void (log(wrong, 'err'), toast(wrong));
        const about = guessCells(t, r.params).n,
          many = MR.desk ? 1e7 : 1.5e6;
        if (about > many && !(await ask('A Very Large Mesh', `These settings give roughly ${big(about)} cells, which need about ${fmt((about * 1.4) / 1e6, 2)} GB of memory${MR.desk ? '' : '. A browser tab stops at about 4 GB'}. Fewer or larger cells give an answer much sooner.`, [['go', 'Build Anyway'], ['', 'Cancel']]))) return;
        if (!(await (same ? mayDrop(NEW_MESH, 'Rebuild Mesh') : leave(NEW_SHAPE, 'Build Mesh')))) return;
        echo(`${same ? 'mesh' : 'new ' + r.template} ${diff.map(([k, v]) => k + '=' + (/\s/.test(v) ? '"' + v + '"' : v)).join(' ')}`.trim());
        if (!same) A.name = t.name;
        await buildMesh({ template: r.template, params: r.params, file: r.file, fileName: r.fileName, extra: r.extra, ops: same ? A.recipe.ops : [], ...own }, { keep: same });
        if (!same) settled();
        go('graphics');
      };
    return [
      section('template', '', h('div.row.wide', {}, h('label', { for: 'shape' }, 'Shape'), h('div.ctl', {}, s), t ? h('div.help', {}, t.text || SHAPE_TEXT[t.id] || '') : '')),
      t && t.stl ? h('div.btns', {}, h('button.btn', { onclick: () => pickFile('.stl', async f => ((A.draft = { ...clone2(d), file: await f.arrayBuffer(), fileName: f.name }), drawPanel(true, '#'))) }, d.fileName || (A.recipe && A.recipe.stl) || 'Choose an STL file…')) : '',
      t && t.sketch ? sk.panel() : '',
      t ? section('params', '', ...rows) : '',
      t ? h('div.btns', {}, h('button.btn' + (fresh || sk.on ? '.main' : ''), { id: 'b-build', onclick: () => act(build()) }, A.recipe && A.recipe.template === d.template ? 'Rebuild Mesh' : 'Build Mesh'), fresh || sk.on ? h('button.btn', { onclick: () => ((A.draft = null), sk.leave(true), drawPanel(true, '#'), drawOutline()) }, 'Cancel') : '') : '',
      section(
        'quality',
        'Mesh Quality',
        h(
          'div.table',
          {},
          h(
            'table',
            {},
            h(
              'tbody',
              {},
              ...[
                ['Cells', q.cells.toLocaleString('en-US')],
                ['Faces', q.faces.toLocaleString('en-US')],
                ['Size', size.map(v => U.show(v, 'm', 3).text).join(' × ') + ' ' + U.label('m')],
                ['Minimum Orthogonal Quality', `${fmt(q.orth, 3)}, ${q.orth > 0.15 ? 'good' : q.orth > 0.05 ? 'usable' : 'poor'}`],
                ['Maximum Skewness', `${fmt(q.skew, 3)}, ${q.skew < 0.85 ? 'good' : q.skew < 0.95 ? 'usable' : 'poor'}`],
                ['Worst Face Angle', `${fmt(q.maxNon, 3)}°, ${rate}`],
                ['Average Face Angle', fmt(q.meanNon, 3) + '°'],
                ['Largest Aspect Ratio', fmt(q.maxAR, 3)],
                q.bad ? ['Inside Out', q.bad] : null
              ]
                .filter(Boolean)
                .map(([a, b]) => h('tr', {}, h('td', {}, a), h('td.n', {}, b)))
            )
          )
        ),
        h('div.hist', { role: 'img', 'aria-label': 'Cells by face angle, from 0 to 90 degrees: ' + q.hist.join(', ') }, ...q.hist.map((n, i) => h('i', { style: `height:${n ? Math.max(4, (100 * Math.log1p(n)) / Math.log1p(bin)) : 0}%`, title: `${i * 10} to ${i * 10 + 10}°: ${plural(n, 'cell')}` }))),
        h('div.hist-x', {}, h('span', {}, '0°'), h('span', {}, 'Cells by Face Angle'), h('span', {}, '90°')),
        h('p.note', {}, 'The angle between a face and the line joining the cells on each side of it. Zero is ideal; above 80° expect trouble.'),
        h('div.btns', {}, h('button.btn', { onclick: () => act(meshCheck()) }, 'Check'), h('button.btn', { onclick: () => act(exec('mesh quality')) }, 'Report Quality'), h('button.btn', { onclick: () => act(exec('display mesh')) }, 'Display Mesh'))
      ),
      section(
        'files',
        'Files',
        h('div.btns', {}, h('button.btn', { onclick: readMesh }, 'Read Mesh…'), saver.ok() ? h('button.btn', { onclick: exportSheet }, 'Write Mesh…') : ''),
        h('p.note', {}, `Reads ${readable().join(', ')} files. A .msh or .cas file must be saved as text (ASCII).`)
      ),
      toolsSection()
    ];
  };
  const tool = { a: '', b: '', k: '' };
  function toolsSection() {
    const Z = zoneNames();
    if (!Z.includes(tool.a)) tool.a = Z.find(z => /inlet|left|back/.test(z)) || Z[0];
    if (!Z.includes(tool.b)) tool.b = Z.find(z => /outlet|right|front/.test(z)) || Z[Z.length - 1];
    const sel = (id, k) => {
      const s = h('select.in', { id, onchange: e => (tool[k] = e.target.value) }, ...Z.map(z => h('option', {}, z)));
      s.value = tool[k];
      return s;
    };
    return section(
      'tools',
      'Scale, Periodic and Zones',
      h('div.row', {}, h('label', { for: 'pa' }, 'Periodic Zone'), h('div.ctl', {}, sel('pa', 'a'))),
      h('div.row', {}, h('label', { for: 'pb' }, 'Shadow Zone'), h('div.ctl', {}, sel('pb', 'b')), h('div.help', {}, 'Joins two matching boundaries, so what leaves one enters the other. Drive the flow with a momentum source in the cell zone.')),
      h('div.btns', {}, h('button.btn', { onclick: () => (echo(`mesh periodic ${quote(tool.a)} ${quote(tool.b)}`), act(changeMesh({ op: 'periodic', a: tool.a, b: tool.b }))) }, 'Make Periodic')),
      h('div', { 'data-sec': 'scale' }, numRow('scale', 'Scale Factor', tool.k, '', v => (tool.k = v), 'Every size is multiplied by it. Use 0.001 when the file was in millimeters.')),
      h('div.btns', {}, h('button.btn', { onclick: () => (tool.k > 0 ? (echo('mesh scale ' + tool.k), act(changeMesh({ op: 'scale', k: tool.k }))) : toast('Type a scale factor first.')) }, 'Scale')),
      markForm()
    );
  }

  /* ---------- sketcher ---------- */
  const EDGE = { wall: 'Wall', inlet: 'Inlet', outlet: 'Outlet', symmetry: 'Symmetry' },
    edgeType = n => ({ 'velocity-inlet': 'inlet', 'pressure-outlet': 'outlet', symmetry: 'symmetry' })[MR.guessType(n || 'wall')] || 'wall';
  const sampleSketch = () => ({
    outer: [[0, 0], [1.2, 0], [1.5, 0.2], [3, 0.2], [3, 1], [0, 1]],
    names: ['wall', 'wall', 'wall', 'outlet', 'wall', 'inlet'],
    bodies: [makeBody({ type: 'circle', cx: 0.75, cy: 0.52, d: 0.24, n: 48 }, 'body')]
  });
  function makeBody(shape, name) {
    const q = shape,
      rot = ((q.rot || 0) * Math.PI) / 180,
      turn = (x, y) => [+(q.cx + x * Math.cos(rot) - y * Math.sin(rot)).toFixed(9), +(q.cy + x * Math.sin(rot) + y * Math.cos(rot)).toFixed(9)];
    let pts;
    if (q.type === 'circle') pts = Array.from({ length: Math.round(q.n) }, (_, i) => turn((q.d / 2) * Math.cos((2 * Math.PI * i) / q.n), (q.d / 2) * Math.sin((2 * Math.PI * i) / q.n)));
    else if (q.type === 'rect') pts = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([a, b]) => turn(a * q.w, b * q.h));
    else if (q.type === 'naca') pts = MR.naca(String(q.code), q.c, 0, 40).map(([x, y]) => turn(x, y));
    else pts = q.raw.map(([x, y]) => turn(x * q.k, y * q.k));
    return { name, shape: q, pts, curve: q.type !== 'rect' && pts.length > 12 };
  }
  const niceStep = L => {
    const p = 10 ** Math.floor(Math.log10(L)),
      m = L / p;
    return p * (m >= 5 ? 5 : m >= 2 ? 2 : 1);
  };
  const sk = {
    on: false,
    data: null,
    mode: 'select',
    sel: { loop: 0, point: -1, edge: -1 },
    hot: { loop: -1, point: -1, edge: -1 },
    cursor: null,
    snap: true,
    grid: 0.1,
    past: [],
    next: [],
    enter(d) {
      this.data = clone(d);
      this.on = true;
      this.mode = d.outer.length ? 'select' : 'draw';
      this.past = [];
      this.next = [];
      this.sel = { loop: 0, point: -1, edge: -1 };
      const b = this.box();
      this.grid = niceStep((Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1]) || 1) / 24);
      $('#hover').hidden = true;
      $('#labels').replaceChildren();
      if (V) {
        V.setGeo(null);
        for (const id of ['vectors', 'lines', 'particles', 'iso', 'plane0', 'plane1', 'plane2', 'plane3']) V.setLayer(id, null);
      }
      go('graphics');
      this.draw();
      this.fit();
      drawLegend();
      drawTools();
      drawRunbar();
      if (innerWidth < 640) phoneTab('view');
    },
    // back: put the current mesh on screen again
    leave(back) {
      if (!this.on) return;
      this.on = false;
      if (V) {
        V.setLayer('sketch', null);
        V.set({ grid: false });
      }
      $('#sketchbar').hidden = true;
      bar.sig = '';
      if (back && A.geo && V) {
        V.setGeo(A.geo);
        V.set({ zones: zonesShown(), mesh: A.view.mesh, outline: A.view.outline, stretch: tall() });
        refresh();
      }
      drawLegend();
      drawTools();
      drawRunbar();
    },
    loops() {
      return [this.data.outer, ...this.data.bodies.map(b => b.pts)];
    },
    box() {
      const P = this.loops().flat(),
        lo = [Infinity, Infinity, 0],
        hi = [-Infinity, -Infinity, 0];
      for (const p of P) for (const i of [0, 1]) ((lo[i] = Math.min(lo[i], p[i])), (hi[i] = Math.max(hi[i], p[i])));
      return P.length > 1 ? { lo, hi } : { lo: [0, 0, 0], hi: [2, 1, 0] };
    },
    fit() {
      if (!V) return;
      const b = this.box(),
        m = 0.12 * Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1]);
      V.fit({ lo: [b.lo[0] - m, b.lo[1] - m, 0], hi: [b.hi[0] + m, b.hi[1] + m, 0] });
    },
    keep() {
      this.past.push(JSON.stringify(this.data));
      if (this.past.length > 100) this.past.shift();
      this.next = [];
    },
    step(back) {
      const a = back ? this.past : this.next,
        b = back ? this.next : this.past;
      if (!a.length) return toast(back ? 'Nothing to undo.' : 'Nothing to redo.');
      b.push(JSON.stringify(this.data));
      this.data = JSON.parse(a.pop());
      this.sel = { loop: 0, point: -1, edge: -1 };
      this.changed();
    },
    changed() {
      this.draw();
      panelSoon();
    },
    snapped(p) {
      if (!this.snap) return [+p[0].toPrecision(6), +p[1].toPrecision(6)];
      return [0, 1].map(i => +(Math.round(p[i] / this.grid) * this.grid).toFixed(9));
    },
    draw() {
      if (!V || !this.on) return;
      const col = { wall: ink('ink'), inlet: ink('s1'), outlet: ink('s2'), symmetry: ink('s7') },
        S = this.sel,
        H = this.hot,
        L = this.loops().map((pts, i) => ({
          pts,
          closed: i > 0 || this.mode !== 'draw',
          kind: i ? 'body' : 'outer',
          colors: i ? undefined : pts.map((_, k) => col[edgeType(this.data.names[k])]),
          active: S.loop === i ? S.point : -1,
          hover: H.loop === i ? H.point : -1,
          edge: S.loop === i ? S.edge : -1
        }));
      V.set({ grid: this.grid });
      V.setLayer('sketch', { type: 'sketch', loops: L, cursor: this.mode === 'draw' ? this.cursor : null, fill: true });
      const b = $('#sketchbar'),
        sig = [this.mode, this.snap, this.data.outer.length > 2].join();
      b.hidden = false;
      if (b.dataset.sig === sig && b.firstChild) return;
      b.dataset.sig = sig;
      const btn = (label, fn, on, ic) => h('button.btn', { onclick: fn, 'aria-pressed': on === undefined ? null : String(on) }, ic ? icon(ic) : '', label);
      b.replaceChildren(
        btn('Edit', () => ((this.mode = 'select'), this.changed()), this.mode === 'select'),
        btn('Draw Outline', () => (this.keep(), (this.data.outer = []), (this.data.names = []), (this.mode = 'draw'), (this.cursor = null), this.changed()), this.mode === 'draw'),
        h('button.btn', { onclick: e => this.addMenu(e.currentTarget), 'aria-haspopup': 'menu' }, icon('plus'), 'Add Body'),
        btn('Snap', () => ((this.snap = !this.snap), this.draw()), this.snap),
        h('button.icon', { title: 'Undo', 'aria-label': 'Undo', onclick: () => this.step(true) }, icon('undo')),
        h('button.icon', { title: 'Redo', 'aria-label': 'Redo', onclick: () => this.step(false) }, icon('redo')),
        h('output', { id: 'sk-at' }, this.mode === 'draw' ? (this.data.outer.length > 2 ? 'Click the first point to close the outline' : 'Click to place points') : 'Drag points; click an edge to name it')
      );
    },
    near(p) {
      const tol = (V ? V.pixel : 0.01) * (matchMedia('(pointer: coarse)').matches ? 22 : 11);
      let best = null,
        bd = tol;
      this.loops().forEach((pts, i) => {
        if (!i || !this.data.bodies[i - 1].curve)
          pts.forEach((q, k) => {
            const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
            if (d < bd) ((bd = d), (best = { loop: i, point: k, edge: -1 }));
          });
      });
      if (best) return best;
      this.loops().forEach((pts, i) => {
        const n = pts.length;
        for (let k = 0; k < (this.mode === 'draw' && !i ? n - 1 : n); k++) {
          const a = pts[k],
            b = pts[(k + 1) % n],
            L = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1e-30,
            t = clamp(((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / L, 0, 1),
            d = Math.hypot(p[0] - a[0] - t * (b[0] - a[0]), p[1] - a[1] - t * (b[1] - a[1]));
          if (d < bd) ((bd = d), (best = { loop: i, point: -1, edge: k }));
        }
      });
      return best;
    },
    inside(p) {
      for (let i = this.data.bodies.length; i > 0; i--) {
        const P = this.data.bodies[i - 1].pts;
        let c = false;
        for (let a = 0, b = P.length - 1; a < P.length; b = a++) if (P[a][1] > p[1] !== P[b][1] > p[1] && p[0] < ((P[b][0] - P[a][0]) * (p[1] - P[a][1])) / (P[b][1] - P[a][1]) + P[a][0]) c = !c;
        if (c) return i;
      }
      return 0;
    },
    hover(p) {
      if (!p.point) return;
      const q = this.snapped(p.point);
      if (this.mode === 'draw') {
        this.cursor = q;
        this.draw();
      } else {
        const n = this.near(p.point) || { loop: -1, point: -1, edge: -1 };
        if (JSON.stringify(n) !== JSON.stringify(this.hot)) {
          this.hot = n;
          this.draw();
        }
      }
      if ($('#sk-at')) $('#sk-at').textContent = `x ${U.show(q[0], 'm').text}   y ${U.show(q[1], 'm').text}`;
    },
    grab(p) {
      if (this.mode !== 'select' || !p.point) return null;
      const n = this.near(p.point),
        body = n ? (n.loop && (n.point < 0 || this.data.bodies[n.loop - 1].curve) ? n.loop : 0) : this.inside(p.point);
      if (!n && !body) return null;
      if (n && n.loop === 0 && n.point < 0) return null; // edges of the outline are for clicking
      this.keep();
      const from = p.point.slice(),
        B = body ? this.data.bodies[body - 1] : null,
        was = B ? clone(B) : null;
      this.sel = B ? { loop: body, point: -1, edge: -1 } : { loop: n.loop, point: n.point, edge: -1 };
      return {
        move: m => {
          if (B) {
            let d = [m.point[0] - from[0], m.point[1] - from[1]];
            if (this.snap) d = d.map(v => Math.round((2 * v) / this.grid) * this.grid * 0.5);
            B.pts = was.pts.map(q => [+(q[0] + d[0]).toFixed(9), +(q[1] + d[1]).toFixed(9)]);
            if (B.shape) B.shape = { ...was.shape, cx: +(was.shape.cx + d[0]).toFixed(9), cy: +(was.shape.cy + d[1]).toFixed(9) };
          } else {
            this.loops()[n.loop][n.point] = this.snapped(m.point);
            if (n.loop) this.data.bodies[n.loop - 1].shape = null;
          }
          this.draw();
        },
        up: e => {
          if (!e.moved) this.past.pop();
          this.changed();
        },
        cancel: () => ((this.data = JSON.parse(this.past.pop())), this.changed())
      };
    },
    pick(p) {
      if (!p.point) return;
      if (this.mode === 'draw') {
        const O = this.data.outer,
          tol = V.pixel * 13;
        if (O.length > 2 && Math.hypot(O[0][0] - p.point[0], O[0][1] - p.point[1]) < tol) return this.close();
        const q = this.snapped(p.point);
        if (O.length && Math.hypot(O[O.length - 1][0] - q[0], O[O.length - 1][1] - q[1]) < 1e-9) return;
        this.keep();
        O.push(q);
        this.data.names.push('wall');
        return this.changed();
      }
      const i = this.inside(p.point);
      this.sel = this.near(p.point) || { loop: i || this.sel.loop, point: -1, edge: -1 };
      this.changed();
    },
    close() {
      const O = this.data.outer;
      if (O.length < 3) return toast('An outline needs at least three points.');
      this.mode = 'select';
      this.cursor = null;
      // sensible names at once: the leftmost upright edge is the inlet, the rightmost the outlet
      const b = this.box();
      this.data.names = O.map((p, i) => {
        const q = O[(i + 1) % O.length],
          m = (p[0] + q[0]) / 2,
          up = Math.abs(q[1] - p[1]) > Math.abs(q[0] - p[0]);
        return up && m <= b.lo[0] + 1e-9 ? 'inlet' : up && m >= b.hi[0] - 1e-9 ? 'outlet' : 'wall';
      });
      this.changed();
    },
    moved() {
      /* the viewer redraws the sketch itself when the camera moves */
    },
    key(e) {
      if (e.key === 'Enter' && this.mode === 'draw') this.close();
      else if (e.key === 'Escape' && this.mode === 'draw') ((this.mode = 'select'), this.data.outer.length < 3 && this.past.length ? this.step(true) : this.changed());
      else if ((e.key === 'Backspace' || e.key === 'Delete') && (this.sel.point >= 0 || this.sel.loop)) this.remove();
      else return false;
      e.preventDefault();
      return true;
    },
    remove() {
      const { loop, point } = this.sel;
      if (loop && (point < 0 || this.data.bodies[loop - 1].pts.length <= 3)) {
        this.keep();
        this.data.bodies.splice(loop - 1, 1);
      } else if (point >= 0) {
        if (this.loops()[loop].length <= 3) return toast('An outline needs at least three points.');
        this.keep();
        this.loops()[loop].splice(point, 1);
        if (!loop) this.data.names.splice(point, 1);
        else this.data.bodies[loop - 1].shape = null;
      } else return;
      this.sel = { loop: 0, point: -1, edge: -1 };
      this.changed();
    },
    addMenu(at) {
      const b = this.box(),
        c = [0, 1].map(i => +((b.lo[i] + b.hi[i]) / 2).toPrecision(4)),
        L = +((b.hi[1] - b.lo[1]) * 0.25).toPrecision(2) || 0.2,
        put = (shape, base) => {
          this.keep();
          let n = base,
            k = 2;
          while (this.data.bodies.some(q => q.name === n)) n = base + '-' + k++;
          this.data.bodies.push(makeBody(shape, n));
          this.sel = { loop: this.data.bodies.length, point: -1, edge: -1 };
          this.mode = 'select';
          this.changed();
        };
      openMenu(at, [
        { label: 'Circle', do: () => put({ type: 'circle', cx: c[0], cy: c[1], d: L, n: 48 }, 'circle') },
        { label: 'Rectangle', do: () => put({ type: 'rect', cx: c[0], cy: c[1], w: L, h: L, rot: 0 }, 'block') },
        { label: 'Airfoil', do: () => put({ type: 'naca', cx: c[0], cy: c[1], c: 2 * L, code: '2412', rot: -5 }, 'airfoil') },
        { sep: 1 },
        { label: 'From a List of Points…', do: () => pointsSheet((raw, name) => put({ type: 'raw', cx: c[0], cy: c[1], k: 1, rot: 0, raw }, name)) }
      ]);
    },
    export() {
      const d = this.data;
      if (d.outer.length < 3) throw Error('Draw an outer boundary with at least three points.');
      return { outer: d.outer.map(p => p.slice()), names: d.names.slice(), bodies: d.bodies.map(b => ({ name: b.name, pts: b.pts.map(p => p.slice()), curve: b.curve, shape: b.shape || null })) };
    },
    rename(i, type) {
      let n = type;
      if (type !== 'wall' && type !== 'symmetry') {
        let k = 2;
        while (this.data.names.some((q, j) => j !== i && q === n)) n = type + '-' + k++;
      }
      this.data.names[i] = n;
    },
    panel() {
      if (!this.on) return h('div.btns', {}, h('button.btn', { onclick: () => (this.enter((A.recipe && A.recipe.sketch) || this.data || sampleSketch()), drawPanel(true, '#')) }, 'Edit Sketch'));
      const d = this.data,
        S = this.sel,
        O = d.outer,
        num = (label, v, fn, unit = 'm') => numRow('sk' + ++rowN, label, v, unit, x => (this.keep(), fn(x), this.changed())),
        cell = (p, i, fn) =>
          h('input.in', {
            value: U.edit(p[i], 'm').text,
            'aria-label': 'xy'[i],
            autocomplete: 'off',
            onchange: e => {
              const x = U.parse(e.target.value, 'm');
              if (x !== null) (this.keep(), fn(x), this.changed());
            }
          }),
        pick = h('select.in', { id: 'sk-loop', onchange: e => ((this.sel = { loop: +e.target.value, point: -1, edge: -1 }), this.changed()) }, h('option', { value: 0 }, 'Outline'), ...d.bodies.map((b, i) => h('option', { value: i + 1 }, b.name)));
      pick.value = S.loop;
      const out = [h('div.row', {}, h('label', { for: 'sk-loop' }, 'Editing'), h('div.ctl', {}, pick))];
      if (!S.loop) {
        out.push(
          h(
            'div.table',
            {},
            h(
              'table',
              {},
              h('thead', {}, h('tr', {}, h('th', {}, 'x'), h('th', {}, 'y'), h('th', {}, 'Edge'), h('th'))),
              h(
                'tbody',
                {},
                ...O.map((p, i) => {
                  const t = h('select.in', { 'aria-label': 'Edge type', onchange: e => (this.keep(), this.rename(i, e.target.value), this.changed()) }, ...Object.entries(EDGE).map(([k, v]) => h('option', { value: k }, v)));
                  t.value = edgeType(d.names[i]);
                  return h('tr', { style: S.edge === i || S.point === i ? 'background:var(--hover)' : null }, h('td', {}, cell(p, 0, x => (O[i] = [x, p[1]]))), h('td', {}, cell(p, 1, x => (O[i] = [p[0], x]))), h('td', {}, t), h('td', {}, h('button.icon', { 'aria-label': 'Remove this point', title: 'Remove this point', onclick: () => ((this.sel = { loop: 0, point: i, edge: -1 }), this.remove()) }, icon('close'))));
                })
              )
            )
          )
        );
        if (O.length > 2)
          out.push(
            h(
              'div.btns',
              {},
              h(
                'button.btn',
                {
                  onclick: () => {
                    this.keep();
                    const i = S.edge >= 0 ? S.edge : O.length - 1,
                      a = O[i],
                      b = O[(i + 1) % O.length];
                    O.splice(i + 1, 0, [+((a[0] + b[0]) / 2).toPrecision(6), +((a[1] + b[1]) / 2).toPrecision(6)]);
                    d.names.splice(i + 1, 0, d.names[i]);
                    this.sel = { loop: 0, point: i + 1, edge: -1 };
                    this.changed();
                  }
                },
                'Add Point'
              )
            )
          );
        if (S.edge >= 0) {
          const ty = edgeType(d.names[S.edge]);
          out.push(
            h(
              'div.row',
              {},
              h('label', { for: 'sk-name' }, 'Name of This Edge'),
              h(
                'div.ctl',
                {},
                h('input.in', {
                  id: 'sk-name',
                  value: d.names[S.edge],
                  autocomplete: 'off',
                  onchange: e => {
                    this.keep();
                    const n = e.target.value.trim().replace(/[\s.]+/g, '-') || ty;
                    d.names[S.edge] = edgeType(n) === ty ? n : ty + '-' + n;
                    this.changed();
                  }
                })
              ),
              h('div.help', {}, 'Edges with the same name become one boundary.')
            )
          );
        }
      } else {
        const b = d.bodies[S.loop - 1],
          q = b.shape,
          re = o => (d.bodies[S.loop - 1] = makeBody({ ...q, ...o }, b.name));
        out.push(h('div.row', {}, h('label', { for: 'sk-bn' }, 'Name'), h('div.ctl', {}, h('input.in', { id: 'sk-bn', value: b.name, autocomplete: 'off', onchange: e => (this.keep(), (b.name = e.target.value.trim().replace(/[\s.]+/g, '-') || 'body'), this.changed()) }))));
        if (q) {
          out.push(num('Center X', q.cx, x => re({ cx: x })), num('Center Y', q.cy, x => re({ cy: x })));
          if (q.type === 'circle') out.push(num('Diameter', q.d, x => re({ d: Math.max(1e-9, x) })), num('Points Around', q.n, x => re({ n: clamp(Math.round(x), 8, 400) }), ''));
          if (q.type === 'rect') out.push(num('Width', q.w, x => re({ w: Math.max(1e-9, x) })), num('Height', q.h, x => re({ h: Math.max(1e-9, x) })));
          if (q.type === 'naca') out.push(h('div.row', {}, h('label', { for: 'sk-nc' }, 'Section'), h('div.ctl', {}, h('input.in', { id: 'sk-nc', value: q.code, onchange: e => (/^\d{4}$/.test(e.target.value.trim()) ? (this.keep(), re({ code: e.target.value.trim() }), this.changed()) : toast('Enter a four-digit section such as 0012 or 2412.')) }))), num('Chord', q.c, x => re({ c: Math.max(1e-9, x) })));
          if (q.type === 'raw') out.push(num('Scale', q.k, x => re({ k: x || 1 }), ''));
          if (q.type !== 'circle') out.push(num('Rotation', q.rot || 0, x => re({ rot: x }), '°'));
        } else out.push(h('div.table', {}, h('table', {}, h('tbody', {}, ...b.pts.map((p, i) => h('tr', {}, h('td', {}, cell(p, 0, x => (b.pts[i] = [x, p[1]]))), h('td', {}, cell(p, 1, x => (b.pts[i] = [p[0], x])))))))));
        out.push(h('div.btns', {}, h('button.btn', { onclick: () => ((this.sel = { ...S, point: -1 }), this.remove()) }, icon('trash'), 'Delete Body')));
      }
      out.push(numRow('sk-grid', 'Grid Spacing', this.grid, 'm', x => ((this.grid = Math.abs(x) || this.grid), this.draw())));
      return section('sketch', '', ...out);
    }
  };
  // x y pairs, one per line; reads the two common airfoil file layouts
  function parsePoints(text) {
    let P = text
      .split(/\r?\n/)
      .map(l => l.trim().split(/[\s,;]+/).map(Number))
      .filter(a => a.length >= 2 && isFinite(a[0]) && isFinite(a[1]))
      .map(a => [a[0], a[1]]);
    if (P.length > 6 && P[0][0] > 1.5 && P[0][1] > 1.5 && Math.abs(P[0][0] + P[0][1] - (P.length - 1)) < 1.5) {
      const n = Math.round(P[0][0]);
      P = P.slice(1, 1 + n)
        .reverse()
        .concat(P.slice(1 + n));
    }
    const out = [];
    for (const p of P) if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 1e-9) out.push(p);
    while (out.length > 3 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 1e-6) out.pop();
    return out;
  }
  function pointsSheet(done) {
    const t = h('textarea.in', { id: 'pts', rows: 10, 'aria-label': 'Points', placeholder: '1.000  0.000\n0.950  0.011\n0.900  0.021', spellcheck: 'false' }),
      name = h('input.in', { id: 'pts-n', value: 'part', autocomplete: 'off' }),
      say = h('p.note', {}, 'One x and y pair per line, going once around the shape. Airfoil .dat files work as they are.');
    const add = () => {
      const Q = parsePoints(t.value);
      if (Q.length < 3) return (say.textContent = 'At least three points are needed. Found ' + Q.length + '.');
      const c = [0, 1].map(i => (Math.min(...Q.map(p => p[i])) + Math.max(...Q.map(p => p[i]))) / 2);
      $('#sheet').close();
      done(Q.map(p => [p[0] - c[0], p[1] - c[1]]), name.value.trim().replace(/[\s.]+/g, '-') || 'part');
    };
    openSheet('Body from Points', [say, t, h('div.row', {}, h('label', { for: 'pts-n' }, 'Name'), h('div.ctl', {}, name)), h('div.btns', {}, h('button.btn.main', { onclick: add }, 'Add Body'), h('button.btn', { onclick: () => pickFile('.dat,.txt,.csv', async f => ((t.value = await f.text()), (name.value = f.name.replace(/\.[^.]+$/, '')))) }, 'Load File…'))], { small: true });
  }

  /* ================= 11 result panels ================= */
  let togN = 0;
  const toggle = (label, v, fn, help) => {
    const id = 'tg' + (label.replace(/\W/g, '') || ++togN);
    return h('div.row', {}, h('label', { for: id }, label), h('div.ctl', {}, h('label.switch', {}, h('input', { type: 'checkbox', id, checked: v, onchange: e => fn(e.target.checked) }), h('span'))), help ? h('div.help', {}, help) : '');
  };
  const rangeRow = (label, i) => {
    const r = A.view.range || (V && V.range) || [0, 1];
    return numRow('c-r' + i, label, +(+r[i]).toPrecision(5), unitOf(A.view.field), x => {
      const q = (A.view.range || (V && V.range) || [0, 1]).slice();
      q[i] = x;
      q[0] < q[1] ? viewSet({ range: q }) : toast('The minimum must be below the maximum.');
    });
  };
  // the button every graphics entry ends with
  const displayButtons = (on, show, hide) => h('div.btns', {}, h('button.btn.main', { onclick: () => (go('graphics'), innerWidth < 640 && phoneTab('view'), act(show())) }, 'Display'), on ? h('button.btn', { onclick: () => act(hide()) }, 'Hide') : '');
  const seg = (label, value, list, set) => h('div.row', {}, h('span.lab', {}, label), h('div.ctl', {}, h('div.seg', { role: 'group', 'aria-label': label, style: 'flex:1' }, ...list.map(([v, t]) => h('button', { type: 'button', 'aria-pressed': String(v === value), onclick: () => set(v) }, t)))));
  const zonesSection = () =>
    is3()
      ? section(
          'surfaces',
          'Surfaces',
          h('div.checks', {}, ...A.geo.zones.map(z => h('label', {}, h('input', { type: 'checkbox', checked: !!zonesShown()[z.name], onchange: e => viewSet({ zones: { [z.name]: e.target.checked } }) }), z.name)), ...A.view.planes.map(p => h('label', {}, h('input', { type: 'checkbox', checked: p.on !== false, onchange: e => ((p.on = e.target.checked), viewSet({ planes: A.view.planes }, false)) }), p.name))),
          h('div.row', {}, h('label', { for: 'c-op' }, 'Transparency'), h('div.ctl', {}, h('input', { type: 'range', id: 'c-op', min: 0, max: 0.95, step: 0.05, value: 1 - A.view.opacity, oninput: e => ((A.view.opacity = 1 - e.target.value), V && V.set({ zones: zonesShown() })), onchange: () => autosave() }))),
          h('div.btns', {}, h('button.btn', { onclick: () => showOnly(A.geo.zones.map(z => z.name)) }, 'All'), h('button.btn', { onclick: () => showOnly([]) }, 'None'), h('button.btn', { onclick: () => showOnly(null) }, 'Walls Only'))
        )
      : '';
  for (const id of ['graphics', 'plots', 'reports']) PANEL[id] = () => hub(id);
  PANEL.meshview = () => {
    const v = A.view;
    return [
      section('options', 'Options', toggle('Edges', v.mesh, x => viewSet({ mesh: x })), toggle('Outline', v.outline, x => viewSet({ outline: x }, false)), toggle('Zone Names', v.names, x => viewSet({ names: x })), toggle('Contours', v.fill, x => viewSet({ fill: x }), 'Off shows the mesh alone, colored by boundary type.')),
      zonesSection(),
      displayButtons(false, () => exec('display mesh'))
    ];
  };
  PANEL.contours = () => {
    const v = A.view,
      mp = h('select.in', { id: 'c-map', onchange: e => viewSet({ map: e.target.value, ownMap: true }) }, ...(MR.Viewer ? MR.Viewer.maps : []).map(m => h('option', { value: m.id }, MAPNAME[m.id] || m.label)));
    mp.value = v.map;
    const nm = keepBox('input.in', { id: 'cu-n', placeholder: 'kinetic-energy' }),
      ex = keepBox('input.in', { id: 'cu-e', placeholder: '0.5*rho*(u^2+v^2)', spellcheck: 'false' });
    return [
      h('div.row.wide', {}, h('label', { for: 'c-field' }, 'Contours Of'), h('div.ctl', {}, fieldSelect('c-field', v.field, x => showField(x)))),
      section(
        'range',
        'Range',
        toggle('Auto Range', !v.range, x => viewSet({ range: x ? null : V.range.slice() })),
        rangeRow('Min', 0),
        rangeRow('Max', 1)
      ),
      section(
        'colour',
        'Coloring',
        seg('Coloring', v.bands ? 'b' : 's', [['b', 'Banded'], ['s', 'Smooth']], x => viewSet({ bands: x === 'b' ? BANDS0 : 0 })),
        v.bands ? numRow('c-bands', 'Number of Levels', v.bands, '', x => viewSet({ bands: clamp(Math.round(x), 2, 100) }), '', { int: true }) : '',
        h('div.row', {}, h('label', { for: 'c-map' }, 'Colormap'), h('div.ctl', {}, mp)),
        toggle('Node Values', v.smooth, x => viewSet({ smooth: x }), 'Blends the colors between cells. Off gives each cell one flat color.'),
        toggle('Log Scale', v.log, x => viewSet({ log: x }), 'For results that span several orders of magnitude.'),
        toggle('Draw Mesh', v.mesh, x => viewSet({ mesh: x }))
      ),
      zonesSection(),
      displayButtons(v.fill, () => viewSet({ fill: true }), () => viewSet({ fill: false })),
      section(
        'custom',
        'Custom Field Functions',
        ...v.custom.map((c, i) => h('div.item', {}, h('div.t', {}, c.name, h('small', {}, c.expr)), h('button.btn', { onclick: () => showField('=' + c.expr) }, 'Display'), h('button.icon', { 'aria-label': 'Delete ' + c.name, title: 'Delete', onclick: () => ((A.view.custom = v.custom.filter((_, j) => j !== i)), v.field === '=' + c.expr ? showField('velocity-magnitude', false) : viewSet({}, false)) }, icon('trash')))),
        h('div.row', {}, h('label', { for: 'cu-n' }, 'Name'), h('div.ctl', {}, nm)),
        h('div.row.wide', {}, h('label', { for: 'cu-e' }, 'Definition'), h('div.ctl', {}, ex), h('div.help', {}, 'Use x, y, z, t, u, v, w, V (velocity magnitude), p, T, rho, mu, mut, k and s, in SI units.')),
        h(
          'div.btns',
          {},
          h(
            'button.btn',
            {
              onclick: () => {
                const e = ex.value.trim();
                if (!e) return toast('Type a formula first.');
                try {
                  check(e);
                } catch (err) {
                  return toast(err.message);
                }
                A.view.custom = v.custom.concat({ name: nm.value.trim() || e, expr: e });
                drop('cu-n', 'cu-e');
                showField('=' + e);
              }
            },
            'Define and Display'
          )
        )
      )
    ];
  };
  PANEL.vectors = () => {
    const q = A.view.vectors,
      pl = menuOf('v-pl', String(q.plane), [['-1', 'Interior (All Cells)'], ...A.view.planes.map((p, i) => [String(i), p.name])], v => viewSet({ vectors: { plane: +v } }));
    return [
      h('div.row', {}, h('span.lab', {}, 'Vectors Of'), h('div.ctl.fixed', {}, 'Velocity')),
      h('div.row', {}, h('label', { for: 'v-f' }, 'Color By'), h('div.ctl', {}, fieldSelect('v-f', q.field, x => viewSet({ vectors: { field: x } })))),
      numRow('v-s', 'Scale', q.scale, '', x => viewSet({ vectors: { scale: clamp(x, 0.05, 20) } }), '1 fits the arrows to their spacing.'),
      numRow('v-n', 'Number of Vectors', q.n, '', x => viewSet({ vectors: { on: true, n: clamp(x, 10, 20000) } }), '', { int: true }),
      toggle('Fixed Length', q.even, x => viewSet({ vectors: { even: x } }), 'Shows direction clearly where the flow is slow.'),
      is3() ? h('div.row', {}, h('label', { for: 'v-pl' }, 'Surface'), h('div.ctl', {}, pl)) : h('p.note', {}, 'Zoom in and the arrows fill the new view.'),
      displayButtons(q.on, () => viewSet({ vectors: { on: true } }), () => viewSet({ vectors: { on: false } }))
    ];
  };
  // where lines or particles start: any boundary, line, point or plane
  const releaseRow = (id, q, set) => {
    const S = surfaces().filter(s => s.kind !== 'iso'),
      now = q.from === 'surface' && S.some(s => s.name === q.surface) ? q.surface : q.from === 'zone' || q.from === 'surface' ? seedsOf({ ...q, from: 'zone' }).zone : '';
    return [
      h('div.row', {}, h('label', { for: id + '-from' }, 'Release From'), h('div.ctl', {}, menuOf(id + '-from', now, [...(now ? [] : [['', q.from === 'line' ? 'Two Points' : 'One Point']]), ...S.map(s => s.name)], v => v && set({ ...releaseFrom(S.find(s => s.name === v)), on: true })))),
      now ? '' : q.from === 'line' ? [pointRow(id + '-a', 'From', q.a, v => set({ a: v, on: true })), pointRow(id + '-b', 'To', q.b, v => set({ b: v, on: true }))] : pointRow(id + '-p', 'Point', q.point, v => set({ point: v, on: true })),
      h('div.btns', {}, h('button.btn', { onclick: () => newSurface('line') }, 'New Line…'), h('button.btn', { onclick: () => newSurface('point') }, 'New Point…'))
    ];
  };
  PANEL.lines = () => {
    const q = A.view.lines,
      set = o => viewSet({ lines: o });
    return [
      h('div.row', {}, h('label', { for: 'sl-f' }, 'Color By'), h('div.ctl', {}, fieldSelect('sl-f', q.field, x => set({ field: x })))),
      ...releaseRow('sl', q, set),
      numRow('sl-n', 'Number of Pathlines', q.n, '', x => set({ n: clamp(x, 1, 2000) }), '', { int: true }),
      toggle('Trace Both Ways', q.both, x => set({ both: x }), 'Also follows each path back to where the fluid came from.'),
      numRow('sl-w', 'Line Width', q.width, '', x => set({ width: clamp(x, 0.5, 12) })),
      displayButtons(q.on, () => set({ on: true }), () => set({ on: false }))
    ];
  };
  const fatesTable = () => {
    const f = A.fates || {},
      n = Object.values(f).reduce((a, b) => a + b, 0);
    return h('div.table', { id: 'fates' }, n ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Fate'), h('th.n', {}, 'Particles'), h('th.n', {}, 'Share'))), h('tbody', {}, ...Object.entries(f).map(([k, v]) => h('tr', {}, h('td', {}, k === 'tracked' ? 'Still moving' : k), h('td.n', {}, v), h('td.n', {}, fmt((100 * v) / n, 3) + '%'))))) : '');
  };
  PANEL.tracks = () => {
    const p = A.view.particles,
      set = o => viewSet({ particles: o });
    return [
      h('p.lead', {}, 'Small spheres carried by the flow with drag and gravity. They do not push back on it.'),
      ...releaseRow('pt', p, set),
      numRow('pt-n', 'Number of Particles', p.n, '', x => set({ n: clamp(x, 1, 2000) }), '', { int: true }),
      numRow('pt-d', 'Diameter', p.d, 'm', x => set({ d: Math.max(1e-9, x) })),
      numRow('pt-r', 'Density', p.rho, 'kg/m³', x => set({ rho: Math.max(1e-6, x) })),
      displayButtons(p.on, () => set({ on: true }), () => set({ on: false })),
      p.on ? fatesTable() : ''
    ];
  };

  /* ---------- surfaces ---------- */
  const AXES = ['x', 'y', 'z'],
    PLANES = [['x', 'YZ Plane'], ['y', 'ZX Plane'], ['z', 'XY Plane'], ['free', 'Point and Normal']],
    planeAxis = p => p.normal.findIndex(q => Math.abs(q) > 0.999 * Math.hypot(...p.normal)),
    planeName = p => (i => (i < 0 ? 'Point and Normal' : `${'XYZ'[i]} = ${U.text(p.origin[i], 'm', 3)}`))(planeAxis(p));
  const nameRow = (id, q, list, key) => h('div.row', {}, h('label', { for: id }, 'Name'), h('div.ctl', {}, h('input.in', { id, value: q.name, autocomplete: 'off', onchange: e => {
    const n = e.target.value.trim().replace(/\s+/g, '-'),
      was = q.name;
    if (!n || surfaces().some(s => s.name === n && s.of !== q)) return (e.target.value = was), toast(n ? 'Another surface already has that name.' : 'A surface needs a name.');
    q.name = n;
    for (const k of ['lines', 'particles']) if (A.view[k].surface === was) A.view[k].surface = n;
    for (const m of A.setup.monitors) if (m.surface === was) m.surface = n;
    viewSet({ [key]: list }, false);
  } })));
  const surfaceItem = (q, key, note, ...more) =>
    h('div.item', {}, h('div.t', {}, q.name, h('small', {}, note)), h('button.btn', { 'aria-pressed': String(q.on !== false), onclick: () => ((q.on = q.on === false), viewSet({ [key]: A.view[key] }, false)) }, 'Display'), ...more, h('button.icon', { 'aria-label': 'Delete ' + q.name, title: 'Delete', onclick: () => viewSet({ [key]: A.view[key].filter(x => x !== q) }, false) }, icon('trash')));
  PANEL.surfaces = () => {
    const go2 = { zone: s => select('bc:' + s.name), plane: () => select('planes'), iso: () => select('iso'), line: () => select('line'), point: () => select('point') };
    return [
      h('div.btns', {}, is3() ? h('button.btn', { onclick: () => newSurface('plane') }, icon('plus'), 'Plane') : '', h('button.btn', { onclick: () => newSurface('iso') }, icon('plus'), 'Iso-Surface'), h('button.btn', { onclick: () => newSurface('line') }, icon('plus'), 'Line'), h('button.btn', { onclick: () => newSurface('point') }, icon('plus'), 'Point')),
      h('div.list', {}, ...surfaces().map(s => h('button.node', { onclick: () => go2[s.kind](s) }, icon({ zone: 'wall', plane: 'plane', iso: 'contour', line: 'line', point: 'target' }[s.kind]), h('span.t', {}, s.name), h('span.v', {}, s.type)))),
      h('p.note', {}, is3() ? 'Results can be shown, plotted and reported on any of these.' : 'In 2D the whole flow is already in view, so there are no planes. Lines take their place.')
    ];
  };
  PANEL.planes = () => {
    if (!is3()) return [h('p.lead', {}, 'Planes cut through a 3D flow. In 2D the whole flow is already in view; use a line for plots and averages.'), h('div.btns', {}, h('button.btn.main', { onclick: () => newSurface('line') }, 'New Line…'))];
    const v = A.view,
      b = A.geo.bounds;
    return [
      h('div.btns', {}, h('button.btn.main', { onclick: () => newSurface('plane') }, icon('plus'), 'New Plane'), v.planes.length && v.opacity > 0.6 ? h('button.btn', { onclick: () => ((A.view.opacity = 0.2), viewSet({}, false)) }, 'Fade the Walls') : ''),
      ...v.planes.map((p, k) => {
        const i = planeAxis(p),
          redo = () => viewSet({ planes: v.planes }, false);
        return section(
          'plane' + k,
          '',
          surfaceItem(p, 'planes', planeName(p)),
          nameRow('pn-n' + k, p, v.planes, 'planes'),
          h('div.row', {}, h('label', { for: 'pm' + k }, 'Method'), h('div.ctl', {}, menuOf('pm' + k, i < 0 || p.free ? 'free' : AXES[i], PLANES, x => {
            p.free = x === 'free';
            if (!p.free) p.normal = AXES.map(a => (a === x ? 1 : 0));
            redo();
          }))),
          i < 0 || p.free
            ? [pointRow('po' + k, 'Point', p.origin, x => ((p.origin = x), redo())), pointRow('pv' + k, 'Normal', p.normal, x => ((p.normal = Math.hypot(...x) ? x : p.normal), redo()), false, '')]
            : [
                numRow('pq' + k, 'XYZ'[i], p.origin[i], 'm', x => ((p.origin = p.origin.map((q, j) => (j === i ? x : q))), redo())),
                h('div.row.wide', {}, h('input', { type: 'range', 'aria-label': 'Position of ' + p.name, id: 'pl' + k, min: b.lo[i], max: b.hi[i], step: (b.hi[i] - b.lo[i]) / 200, value: p.origin[i], oninput: e => ((p.origin = p.origin.map((q, j) => (j === i ? +e.target.value : q))), layersSoon()), onchange: () => (echo(`plane ${AXES[i]} ${+p.origin[i].toPrecision(4)}`), redo()) }))
              ]
        );
      })
    ];
  };
  PANEL.iso = () => {
    const v = A.view,
      F = A.field && A.field.name === v.iso.field ? [A.field.min, A.field.max] : null;
    return [
      h('div.row', {}, h('label', { for: 'i-f' }, 'Surface of Constant'), h('div.ctl', {}, fieldSelect('i-f', v.iso.field, async x => viewSet({ iso: { field: x, value: await middleOf(x) } })))),
      numRow('i-v', 'Iso-Value', v.iso.value, unitOf(v.iso.field), x => viewSet({ iso: { value: x, on: true } }), F ? `Between ${U.text(F[0], unitOf(v.iso.field), 3)} and ${U.text(F[1], unitOf(v.iso.field), 3)}.` : ''),
      is3() ? h('div.row', {}, h('label', { for: 'i-c' }, 'Color By'), h('div.ctl', {}, fieldSelect('i-c', v.iso.color, x => viewSet({ iso: { color: x } })))) : h('p.note', {}, 'In 2D this draws the line where the result has that value.'),
      displayButtons(v.iso.on, async () => viewSet({ iso: { on: true, value: v.iso.value || (await middleOf(v.iso.field)) } }), () => viewSet({ iso: { on: false } }))
    ];
  };
  PANEL.line = () => [
    h('div.btns', {}, h('button.btn' + (A.view.rakes.length ? '' : '.main'), { onclick: () => newSurface('line') }, icon('plus'), 'New Line')),
    A.view.rakes.length ? '' : h('p.note', {}, 'A line between two points. Use it for XY plots, pathlines, averages and report definitions.'),
    ...A.view.rakes.map((q, k) =>
      section('line' + k, '', surfaceItem(q, 'rakes', fmt(Math.hypot(...q.b.map((v, i) => v - q.a[i])), 3) + ' m long', h('button.btn', { onclick: () => act(makePlot({ field: A.view.field, ...plotOn(q.name) }).then(() => showPane('plot'))) }, 'Plot')), nameRow('ln-n' + k, q, A.view.rakes, 'rakes'), pointRow('ln-a' + k, 'Start', q.a, x => ((q.a = x), viewSet({ rakes: A.view.rakes }, false))), pointRow('ln-b' + k, 'End', q.b, x => ((q.b = x), viewSet({ rakes: A.view.rakes }, false))))
    )
  ];
  PANEL.point = () => {
    const P0 = A.view.points;
    return [
      h('div.btns', {}, h('button.btn' + (P0.length ? '' : '.main'), { onclick: () => newSurface('point') }, icon('plus'), 'New Point')),
      P0.length ? '' : h('p.note', {}, 'Create a point to read every result there, watch it while solving, or release a pathline from it.'),
      ...P0.map((q, k) =>
        section('point' + k, '', surfaceItem(q, 'points', q.p.slice(0, A.geo.dim).map(v => U.show(v, 'm', 4).text).join(', ')), nameRow('pt-n' + k, q, P0, 'points'), pointRow('pt-p' + k, 'Coordinates', q.p, x => ((q.p = x), viewSet({ points: P0 }, false))), h('div.btns', {}, h('button.btn', { onclick: () => act(readPoint(q)) }, 'Report Values'), h('button.btn', { onclick: () => addMonitor({ kind: 'point', field: A.view.field, point: q.p.slice(), name: `${fieldLabel(A.view.field)} at ${q.name}` }) }, 'Monitor')), rep.probe && rep.at === q.name ? grid(['Result', 'Value'], rep.probe, 'The values') : '')
      )
    ];
  };
  async function readPoint(q) {
    const ids = probeFields(),
      r = await call('probe', { x: q.p[0], y: q.p[1], z: q.p[2], fields: ids });
    echo('probe ' + q.p.slice(0, A.geo.dim).join(','));
    if (!r) throw Error('That point is outside the flow.');
    rep.at = q.name;
    rep.probe = ids.map(f => [fieldLabel(f), U.text(r[f], unitOf(f), 5)]);
    panelSoon();
  }
  async function middleOf(f) {
    try {
      const r = await call('field', { name: f });
      return +((r.min + r.max) / 2).toPrecision(4);
    } catch (e) {
      return 0;
    }
  }

  /* ---------- plots ---------- */
  const P = { along: 'line', field: 'x-velocity', zone: '', line: '', axis: 'x', a: null, b: null, n: 200, keep: false, items: [], tests: [] };
  const plotDefaults = () => {
    if (!A.setup.bc[P.zone]) P.zone = walls()[0] || zoneNames()[0];
    if (P.a && P.geo === A.geo) return;
    P.geo = A.geo;
    const b = A.geo.bounds,
      x = b.lo[0] + 0.8 * (b.hi[0] - b.lo[0]),
      m = mid();
    P.a = [x, b.lo[1], m[2]].map(v => +v.toPrecision(5));
    P.b = [x, b.hi[1], m[2]].map(v => +v.toPrecision(5));
  };
  async function plotData(d) {
    const u = unitOf(d.field),
      pts = d.along === 'zone' ? await call('plot.zone', { zone: d.zone, field: d.field, axis: d.axis }) : await call('plot.line', { a: d.a, b: d.b, n: d.n, field: d.field }),
      dif = d.along === 'line' ? d.a.map((v, i) => d.b[i] - v) : [0, 0, 0],
      k = dif.filter(v => Math.abs(v) > 1e-12).length === 1 ? dif.findIndex(v => Math.abs(v) > 1e-12) : -1,
      L = Math.hypot(...dif);
    // along a coordinate line, plot against that coordinate rather than distance
    const len = U.to('m'),
      val = U.to(u);
    return { xs: pts.map(p => len(k >= 0 ? d.a[k] + (p[0] / L) * dif[k] : p[0])), ys: pts.map(p => val(p[1])), xname: d.along === 'zone' ? (d.axis === 'arc' ? 'Curve Length' : d.axis.toUpperCase()) : k >= 0 ? 'XYZ'[k] : 'Distance Along the Line' };
  }
  const plotName = d => {
    if (d.along === 'zone') return `${fieldLabel(d.field)} on ${d.zone}`;
    const same = [0, 1, 2].slice(0, A.geo.dim).filter(i => Math.abs(d.a[i] - d.b[i]) < 1e-12).map(i => 'XYZ'[i] + ' = ' + U.show(d.a[i], 'm', 3).text);
    return `${fieldLabel(d.field)}${d.line ? ' on ' + d.line : same.length ? ' at ' + same.join(', ') : ' along the line'}`;
  };
  async function makePlot(o) {
    plotDefaults();
    const d = { along: P.along, field: P.field, zone: P.zone, line: o.along ? '' : P.line, axis: P.axis, a: P.a, b: P.b, n: P.n, ...o };
    if (d.line) Object.assign(d, plotOn(d.line)); // where that line is now
    if (!A.solved && !quiet) log('There is no solution yet, so the plot shows the initial guess.', 'warn');
    const r = await plotData(d);
    if (!r.xs.length) throw Error('That line does not cross the flow.');
    Object.assign(P, { along: d.along, field: d.field, zone: d.zone, line: d.line || '', axis: d.axis, a: d.a, b: d.b });
    if (!P.keep) P.items = [];
    P.items.push({ d, ...r, name: plotName(d) });
    if (P.items.length > 8) P.items.shift();
    drawPlot();
    return r;
  }
  function drawPlot() {
    const el = $('#pane-plot');
    if (!P.items.length && !P.tests.length) {
      panes.plot = null;
      return empty(el, h('p', {}, 'Plot any result along a line or along a boundary.'), h('button.btn.main', { onclick: () => (select('xyplot', { stay: true }), act(makePlot({}))) }, 'Plot'));
    }
    const same = new Set(P.items.map(i => i.d.field)).size <= 1,
      f = P.items[0] && P.items[0].d.field,
      u = f ? unitOf(f) : '',
      spec = {
        title: same && f ? fieldLabel(f) + (u ? `, ${U.label(u)}` : '') : 'XY Plot',
        series: [...P.items.map((i, k) => ({ name: i.name, unit: U.label(unitOf(i.d.field)), xs: i.xs, ys: i.ys, slot: k })), ...P.tests.map((t, k) => ({ name: t.name, xs: t.xs, ys: t.ys, style: 'dots', slot: P.items.length + k }))],
        x: { label: ((P.items[0] && P.items[0].xname) || 'x') + `, ${U.label('m')}` },
        y: {}
      };
    if (!panes.plot || !panes.plot.el.isConnected) {
      el.replaceChildren(h('div.charts'));
      panes.plot = new Chart(el.firstElementChild, spec);
    } else panes.plot.set(spec);
  }
  async function refreshPlots() {
    for (const i of P.items)
      try {
        Object.assign(i, await plotData(i.d));
      } catch (e) {
        /* the boundary may be gone after a rebuild */
      }
    if (visiblePane('plot')) drawPlot();
  }
  on('done', () => refreshPlots());
  on('mesh', () => ((P.items = []), (P.a = null), visiblePane('plot') && drawPlot()));
  function savePlot() {
    if (!panes.plot) throw Error('Make a plot first.');
    return saveFile(fileName('plot') + '.csv', panes.plot.csv());
  }
  // the numbers behind the charts of one tab, or of the plot when the picture is up
  async function saveTab(tab) {
    if (tab === 'residuals') return drawResiduals(), panes.residuals.save();
    if (tab !== 'monitors') return drawPlot(), savePlot();
    const M = A.setup.monitors.filter(m => trace.mon[m.id]),
      q = s => (/[",]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s),
      head = [transient() ? 'Time Step' : 'Iteration', ...(transient() ? ['Flow Time (s)'] : []), ...M.map(m => q(m.name + (monitorUnit(m) ? ` (${U.label(monitorUnit(m))})` : '')))];
    return saveFile(fileName('reports') + '.csv', [head.join(','), ...trace.x.map((x, i) => [x, ...(transient() ? [trace.t[i]] : []), ...M.map(m => (trace.mon[m.id][i] === null ? '' : U.to(monitorUnit(m))(trace.mon[m.id][i])))].join(','))].join('\n'));
  }
  PANEL.xyplot = () => {
    plotDefaults();
    const L = plottable(),
      now = P.along === 'zone' ? P.zone : P.line && L.some(s => s.name === P.line) ? P.line : '',
      sf = menuOf('pl-z', now, [...L.map(s => s.name), ['', 'Two Points…']], v => {
        const s = L.find(q => q.name === v);
        if (!s) Object.assign(P, { along: 'line', line: '' });
        else Object.assign(P, plotOn(s.name), s.kind === 'zone' ? { line: '' } : {});
        panelSoon();
      }),
      ax = menuOf('pl-ax', P.axis, [['x', 'X Coordinate'], ['y', 'Y Coordinate'], is3() && ['z', 'Z Coordinate'], ['arc', 'Curve Length']].filter(Boolean), v => (P.axis = v)),
      tx = keepBox('textarea.in', { id: 'pl-t', rows: 4, placeholder: '0.00  0.00\n0.25  0.84\n0.50  1.02', spellcheck: 'false' }),
      tn = keepBox('input.in', { id: 'pl-tn', placeholder: 'Test data' });
    const draw = async () => {
      await makePlot({});
      const d = P.items[P.items.length - 1].d,
        pt = p => p.slice(0, A.geo.dim).join(',');
      echo(d.along === 'zone' ? `plot ${d.field} on ${quote(d.zone)}${d.axis !== 'x' ? ' by ' + d.axis : ''}` : d.line ? `plot ${d.field} on ${quote(d.line)}` : `plot ${d.field} from ${pt(d.a)} to ${pt(d.b)}`);
      showPane('plot');
      panelSoon();
    };
    const add = () => {
      const q = tx.value
        .split('\n')
        .map(l => l.trim().split(/[\s,;]+/).map(Number))
        .filter(a => a.length > 1 && isFinite(a[0]) && isFinite(a[1]));
      if (!q.length) return toast('Paste two columns of numbers first.');
      P.tests.push({ name: tn.value.trim() || 'Test data', xs: q.map(a => a[0]), ys: q.map(a => a[1]) });
      drop('pl-t', 'pl-tn');
      showPane('plot');
      drawPlot();
      panelSoon();
    };
    return [
      h('div.row', {}, h('label', { for: 'pl-f' }, 'Y Axis Function'), h('div.ctl', {}, fieldSelect('pl-f', P.field, x => (P.field = x)))),
      P.along === 'zone' ? h('div.row', {}, h('label', { for: 'pl-ax' }, 'X Axis Function'), h('div.ctl', {}, ax)) : h('div.row', {}, h('span.lab', {}, 'X Axis Function'), h('div.ctl.fixed', {}, 'Position Along the Line')),
      h('div.row', {}, h('label', { for: 'pl-z' }, 'Surface'), h('div.ctl', {}, sf)),
      now ? '' : [pointRow('pl-a', 'From', P.a, v => (P.a = v)), pointRow('pl-b', 'To', P.b, v => (P.b = v))],
      toggle('Add to Current Plot', P.keep, x => (P.keep = x), 'Keeps the curves already there.'),
      h('div.btns', {}, h('button.btn.main', { onclick: () => act(draw()) }, 'Plot'), P.items.length || P.tests.length ? h('button.btn', { onclick: () => ((P.items = []), (P.tests = []), drawPlot(), panelSoon()) }, 'Clear') : '', h('button.btn', { onclick: () => newSurface('line') }, 'New Line…')),
      section('export', '', P.items.length ? h('div.btns', {}, saver.ok() ? h('button.btn', { onclick: () => act(savePlot()) }, 'Write to File (CSV)') : '', h('button.btn', { onclick: () => panes.plot && panes.plot.copy() }, icon('copy'), 'Copy Data')) : ''),
      section(
        'overlay',
        'Compare with Test Data',
        ...P.tests.map((t, i) => h('div.item', {}, h('div.t', {}, t.name, h('small', {}, plural(t.xs.length, 'point'))), h('button.icon', { 'aria-label': 'Remove ' + t.name, title: 'Remove', onclick: () => (P.tests.splice(i, 1), drawPlot(), panelSoon()) }, icon('trash')))),
        h('div.row', {}, h('label', { for: 'pl-tn' }, 'Name'), h('div.ctl', {}, tn)),
        h('div.row.wide', {}, h('label', { for: 'pl-t' }, 'Two Columns: Position and Value'), tx),
        h('div.btns', {}, h('button.btn', { onclick: add }, 'Add'), h('button.btn', { onclick: () => pickFile('.txt,.csv,.dat,.xy', async f => ((kept['pl-t'] = await f.text()), (kept['pl-tn'] = f.name.replace(/\.[^.]+$/, '')), drawPanel(true, '#'))) }, 'Load File…'))
      )
    ];
  };

  /* ---------- reports ---------- */
  const rep = { zones: null, angle: 0, on: null, field: 'pressure', how: 'area', vfield: 'temperature', vhow: 'mean', cells: '', forces: null, flux: null, found: [], vfound: [], probe: null, at: '' };
  // coefficients from forces, with the stream at an angle to x
  function coefs(F, deg = rep.angle) {
    const r = A.setup.ref,
      q = 0.5 * r.rho * r.U * r.U * r.A || 1,
      w = MR.forceWays(r, A.geo.dim, deg),
      along = v => (F.x * v[0] + F.y * v[1] + F.z * v[2]) / q,
      m = q * r.L || 1;
    return { cd: along(w.drag), cl: along(w.lift), cs: along(w.side), cm: F.mz / m, cmx: F.mx / m, cmy: F.my / m };
  }
  // the coefficients as rows of name and value. In 3D there is a side force, and a moment about each axis
  const coefRows = c =>
    is3()
      ? [['Drag Cd', c.cd], ['Lift Cl', c.cl], ['Side Force Cs', c.cs], ['Moment Cm about X', c.cmx], ['Moment Cm about Y', c.cmy], ['Moment Cm about Z', c.cm]]
      : [['Drag Cd', c.cd], ['Lift Cl', c.cl], ['Moment Cm', c.cm]];
  const probeFields = () => ['velocity-magnitude', 'x-velocity', 'y-velocity', is3() && 'z-velocity', 'pressure', energyOn() && 'temperature', A.setup.models.scalar && 'tracer', A.setup.material.density === 'ideal-gas' && 'mach-number'].filter(Boolean);
  on('mesh', () => Object.assign(rep, { zones: null, forces: null, flux: null, found: [], vfound: [], probe: null, on: null, cells: '' }));
  on('done', async () => {
    if (rep.forces) rep.forces = await call('report.forces', { zones: rep.zones }).catch(() => null);
    if (rep.flux) rep.flux = await call('report.flux').catch(() => null);
    if (/^(reports|fluxes|forces)$/.test(A.sel)) drawPanel(true);
  });
  const tsv = rows => rows.map(r => r.join('\t')).join('\n');
  function grid(head, rows, copyName) {
    return h('div', {}, h('div.table', {}, h('table', {}, h('thead', {}, h('tr', {}, ...head.map((t, i) => h(i ? 'th.n' : 'th', {}, t)))), h('tbody', {}, ...rows.map(r => h('tr', {}, ...r.map((t, i) => h(i ? 'td.n' : 'td', {}, t))))))), h('button.mini', { onclick: () => copyText(tsv([head, ...rows]), (copyName || 'The table') + ' is copied.') }, 'Copy This Table'));
  }
  const menuOf = (id, value, list, set) => {
    const s = h('select.in', { id, onchange: e => set(e.target.value, e.target.options[e.target.selectedIndex].text) }, ...list.map(o => (Array.isArray(o) ? h('option', { value: o[0] }, o[1]) : h('option', {}, o))));
    s.value = value;
    return s;
  };
  // lines of text in columns: the first to the left, the numbers to the right
  const columns = rows => {
    const n = Math.max(...rows.map(r => r.length)),
      wide = Array.from({ length: n }, (_, i) => Math.max(...rows.map(r => String(r[i] === undefined ? '' : r[i]).length)));
    return rows.map(r => '  ' + r.map((t, i) => (i ? String(t).padStart(wide[i] + 3) : String(t).padEnd(wide[0]))).join('')).join('\n');
  };
  const HOW = [['area', 'Area-Weighted Average'], ['mass', 'Mass-Weighted Average'], ['integral', 'Integral'], ['min', 'Minimum'], ['max', 'Maximum'], ['flow', 'Mass Flow Rate'], ['vflow', 'Volume Flow Rate'], ['size', 'Area']],
    VHOW = [['mean', 'Volume-Average'], ['mass', 'Mass-Average'], ['integral', 'Volume Integral'], ['min', 'Minimum'], ['max', 'Maximum'], ['size', 'Volume']];
  function balance() {
    const L = rep.flux.filter(z => z.mdot || z.heat || !/wall|symmetry|axis/.test(z.type)),
      sum = k => rep.flux.reduce((s, z) => s + z[k], 0),
      into = k => rep.flux.reduce((s, z) => s + Math.max(0, z[k]), 0),
      e = energyOn(),
      sc = A.setup.models.scalar,
      row = (n, a, b, c) => [n, U.show(a, 'kg/s', 4).text, ...(e ? [U.show(b, 'W', 4).text] : []), ...(sc ? [fmt(c)] : [])],
      m = into('mdot'),
      q = into('heat');
    return [
      grid(['Boundary', 'Mass, ' + U.label('kg/s'), ...(e ? ['Heat, ' + U.label('W')] : []), ...(sc ? ['Tracer'] : [])], [...L.map(z => row(z.name, z.mdot, z.heat, z.scalar)), row('Net', sum('mdot'), sum('heat'), sum('scalar'))], 'The fluxes'),
      h('p.note', {}, `Positive goes into the domain.${m ? ` Mass is out of balance by ${fmt((100 * Math.abs(sum('mdot'))) / m, 2)}%.` : ''}${e && q ? ` Heat is out of balance by ${fmt((100 * Math.abs(sum('heat'))) / q, 2)}% of what enters.` : ''}${A.geo.dim === 2 && !A.geo.axi ? ' Amounts are per meter of depth.' : ''}`)
    ];
  }
  PANEL.fluxes = () => [
    h('p.lead', {}, 'What passes through each boundary: mass, and heat when the energy equation is on.'),
    h('div.btns', {}, h('button.btn.main', { onclick: () => act(doLine('report fluxes')) }, 'Compute')),
    rep.flux ? balance() : ''
  ];
  // the directions of drag and lift, which every force report of the case shares
  const ways = () => (is3() ? fieldRows(MR.schema.panels.find(p => p.id === 'ref').fields.filter(f => /^ref\.(along|up)$/.test(f.path || ''))) : []);
  PANEL.forces = () => {
    const W = walls();
    if (!rep.zones || !rep.zones.every(z => A.setup.bc[z])) rep.zones = W.filter(z => /body|airfoil|part|circle|block/i.test(z));
    if (!rep.zones.length) rep.zones = W.slice(0, 1);
    const F = rep.forces,
      N = v => U.show(v, 'N', 4).text,
      c = F && coefs(F),
      go1 = async () => {
        if (!rep.zones.length) throw Error('Tick at least one wall zone.');
        await doLine('report forces ' + rep.zones.map(quote).join(' '));
      };
    return [
      zoneChecks(rep.zones, z => (rep.zones = z)),
      ...ways(),
      numRow('rp-a', is3() ? 'Stream Angle' : 'Flow Direction', rep.angle, '°', v => ((rep.angle = v), panelSoon()), is3() ? 'Turns the stream from the drag direction towards the lift direction.' : 'Angle of the oncoming stream above the x axis. Drag acts along it, lift across it.'),
      h('div.btns', {}, h('button.btn.main', { onclick: () => act(go1()) }, 'Compute'), h('button.btn', { onclick: () => select('ref') }, 'Reference Values…')),
      F
        ? [
            grid(['Force, ' + U.label('N'), 'Pressure', 'Viscous', 'Total'], [['X', N(F.px), N(F.vx), N(F.x)], ['Y', N(F.py), N(F.vy), N(F.y)], ...(is3() ? [['Z', N(F.pz), N(F.vz), N(F.z)]] : [])], 'The forces'),
            grid(['Coefficient', 'Value'], coefRows(c).map(([n, v]) => [n, fmt(v, 5)]), 'The coefficients'),
            h('p.note', {}, 'Coefficients use the velocity, density, area and length under Reference Values.')
          ]
        : ''
    ];
  };
  PANEL.surfint = () => {
    const S = surfaces().filter(s => s.kind !== 'point');
    if (!shownFields().some(f => f.id === rep.field)) rep.field = 'pressure';
    if (!rep.on || !rep.on.every(n => S.some(s => s.name === n)) || !rep.on.length) rep.on = [(S.find(s => /outlet/.test(s.name)) || S[0]).name];
    const bare = /^(flow|vflow|size)$/.test(rep.how),
      go1 = async () => {
        if (!rep.on.length) throw Error('Tick at least one surface.');
        await doLine(`report ${Object.keys(HOWS).find(k => HOWS[k] === rep.how && !VOLS.test(k))}${bare ? '' : ' ' + rep.field} on ${rep.on.map(quote).join(' ')}`);
      };
    return [
      h('div.row.wide', {}, h('label', { for: 'rp-h' }, 'Report Type'), h('div.ctl', {}, menuOf('rp-h', rep.how, HOW, x => ((rep.how = x), panelSoon())))),
      bare ? '' : h('div.row', {}, h('label', { for: 'rp-f' }, 'Field Variable'), h('div.ctl', {}, fieldSelect('rp-f', rep.field, x => (rep.field = x)))),
      zoneChecks(rep.on, z => ((rep.on = z), /flow$/.test(rep.how) && panelSoon()), S.map(s => s.name), 'Surfaces'),
      /flow$/.test(rep.how) && S.some(s => s.kind !== 'zone' && rep.on.includes(s.name)) ? h('p.note', {}, 'Boundaries give the exact flow rate. On a plane, line or iso-surface it is interpolated between cells and can be several percent off on a coarse mesh.') : '',
      h('div.btns', {}, h('button.btn.main', { onclick: () => act(go1()) }, 'Compute'), h('button.btn', { onclick: () => newSurface(is3() ? 'plane' : 'line') }, is3() ? 'New Plane…' : 'New Line…')),
      rep.found.length ? [grid(['Computed', 'Value'], rep.found, 'The list'), h('button.mini', { onclick: () => ((rep.found = []), panelSoon()) }, 'Clear')] : ''
    ];
  };
  PANEL.volint = () => {
    const Z = A.geo.cellZones.map(z => z.name),
      bare = rep.vhow === 'size';
    if (!shownFields().some(f => f.id === rep.vfield)) rep.vfield = 'velocity-magnitude';
    if (!Z.includes(rep.cells)) rep.cells = '';
    const go1 = () => doLine(`report ${bare ? 'volume' : Object.keys(HOWS).find(k => VOLS.test(k) && HOWS[k] === rep.vhow) + ' ' + rep.vfield}${rep.cells ? ' in ' + quote(rep.cells) : ''}`);
    return [
      h('div.row', {}, h('label', { for: 'rp-vh' }, 'Report Type'), h('div.ctl', {}, menuOf('rp-vh', rep.vhow, VHOW, x => ((rep.vhow = x), panelSoon())))),
      bare ? '' : h('div.row', {}, h('label', { for: 'rp-vf' }, 'Field Variable'), h('div.ctl', {}, fieldSelect('rp-vf', rep.vfield, x => (rep.vfield = x)))),
      h('div.row', {}, h('label', { for: 'rp-vz' }, 'Cell Zones'), h('div.ctl', {}, menuOf('rp-vz', rep.cells, [['', 'All'], ...Z], x => (rep.cells = x)))),
      h('div.btns', {}, h('button.btn.main', { onclick: () => act(go1()) }, 'Compute')),
      rep.vfound.length ? [grid(['Computed', 'Value'], rep.vfound, 'The list'), h('button.mini', { onclick: () => ((rep.vfound = []), panelSoon()) }, 'Clear')] : ''
    ];
  };

  /* ---------- checks ---------- */
  let checks = null;
  async function loadChecks() {
    if (checks) return checks;
    try {
      checks = JSON.parse(source['checks.json'] || '[]');
    } catch (e) {
      checks = [];
    }
    return checks;
  }
  const offBy = c => (c.errorPct === null || c.errorPct === undefined ? '–' : fmt(Math.abs(c.errorPct), 2) + '%');
  PANEL.checks = () => {
    loadChecks();
    const C = checks || [];
    return [
      h('p.lead', {}, 'How Rillwork compares with published tests and exact solutions. Every number was measured with this version.'),
      C.length ? [h('div.btns', {}, h('button.btn.main', { onclick: checksSheet }, 'Open Full Table')), h('div.table', {}, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Test'), h('th.n', {}, 'Off By'))), h('tbody', {}, ...C.map(c => h('tr', {}, h('td', {}, c.title), h('td.n', {}, offBy(c)))))))] : h('p.note', {}, 'The table of measured results is not part of this copy.'),
      section('limits', 'What It Cannot Do', h('ul', { style: 'padding-inline-start:18px;margin:6px 0' }, ...MR.schema.limits.map(l => h('li', { style: 'margin:5px 0' }, l.text))))
    ];
  };
  function checksSheet() {
    openSheet('Measured Against Known Answers', [
      h('p', {}, '"Off by" is the difference from the published or exact value. Some published values are themselves uncertain by a few percent.'),
      h(
        'div.table',
        {},
        h(
          'table',
          {},
          h('thead', {}, h('tr', {}, ...['Case', 'Compared', 'Reference', 'Rillwork', 'Off By', 'Cells'].map((t, i) => h(i > 2 ? 'th.n' : 'th', {}, t)))),
          h('tbody', {}, ...checks.map(c => h('tr', {}, h('td', {}, h('b', { style: 'font-weight:600' }, c.title), c.note ? h('div', { style: 'color:var(--dim)' }, c.note) : ''), h('td', {}, c.what || ''), h('td', {}, c.refText || U.text(c.ref, c.unit || '')), h('td.n', {}, U.text(c.value, c.unit || '', 4)), h('td.n', {}, offBy(c)), h('td.n', {}, c.cells ? c.cells.toLocaleString('en-US') : ''))))
        )
      )
    ]);
  }

  /* ================= 12 search ================= */
  const flat = s => lower(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[–—_-]/g, ' ').replace(/\s+/g, ' ').trim();
  // one letter off still counts for longer words
  const close1 = (a, b) => {
    if (Math.abs(a.length - b.length) > 1 || a.length < 5) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  };
  function searchIndex() {
    const out = [],
      add = (term, alias, where, go, field, note, kind, missing, near, more) => out.push({ term, words: [term, ...(alias || [])].map(flat), where, go, field, note, kind, missing, near, ...more });
    const title = id => (panelDef(place(id).id) || { title: '' }).title || { 'do:save': 'File', 'do:open': 'File', 'do:examples': 'File', 'do:script': 'File', 'do:image': 'File', 'do:undo': 'File', 'do:mouse': 'View', export: 'File' }[id] || '';
    for (const e of MR.schema.search) if (!e.unless || !e.unless()) add(e.term, e.alias, title(e.go), e.go, e.field, e.note || e.text, e.arg ? 'help' : 'term', e.missing, e.near, { arg: e.arg });
    for (const [group, L] of entries()) for (const p of L) add(p.title, p.alias, p.parent ? (panelDef(p.parent) || {}).title || group : group, p.id, null, '', 'panel');
    for (const p of MR.schema.panels) if (!p.of) for (const f of visible(p.fields || [])) if (f.path) add(f.label, f.alias, p.title, p.id, f.path, '', 'field');
    for (const z of A.geo.zones) add(z.name, [], typeLabel(A.setup.bc[z.name].type), 'bc:' + z.name, null, '', 'zone');
    for (const z of A.geo.cellZones) add(z.name, [], 'Cell Zone', 'cell:' + z.name, null, '', 'zone');
    for (const f of shownFields()) add(f.label, [f.id, ...(f.alias || [])], 'Contours', 'show:' + f.id, null, '', 'result');
    for (const t of MR.templates) add(t.name, [t.id], 'New Shape', 'new:' + t.id, null, t.text || SHAPE_TEXT[t.id], 'shape');
    for (const x of MR.schema.examples) add(x.title, [x.id], 'Example', 'open:' + x.id, null, x.text, 'example');
    for (const m of library('fluid')) add(m.name, [m.id], 'Fluid', 'mat:' + m.name, null, '', 'mat');
    // a real entry with the same words beats "not here"
    const real = new Set(out.filter(e => !e.missing).flatMap(e => e.words));
    // a "not here" entry goes when its own name is taken by a real one; otherwise it only gives up the words they share
    return out
      .filter(e => !e.missing || !real.has(e.words[0]))
      .map(e => (e.missing ? { ...e, words: e.words.filter(w => !real.has(w)) } : e));
  }
  function searchFor(q, index) {
    const Q = flat(q),
      parts = Q.split(' ').filter(Boolean);
    if (!Q) return [];
    const kindBonus = { term: 6, field: 5, panel: 7, zone: 3, result: 2, shape: 1, example: 1, mat: 0, help: -8 },
      seen = new Set();
    return index
      .map(e => {
        let best = 0;
        e.words.forEach((w, i) => {
          const own = i ? 0 : 6;
          let s = 0;
          if (w === Q) s = 100;
          else if (w.startsWith(Q)) s = 80 - Math.min(20, w.length - Q.length);
          else {
            const W = w.split(' ');
            if (parts.every(p => W.some(x => x.startsWith(p)))) s = 62 - Math.min(20, w.length - Q.length);
            else if (Q.length > 2 && w.includes(Q)) s = 45;
            else if (parts.every(p => W.some(x => x.startsWith(p) || close1(p, x)))) s = 34;
          }
          if (s) best = Math.max(best, s + own);
        });
        return best ? { e, s: best + (kindBonus[e.kind] || 0) - (e.missing ? 4 : 0) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.s - a.s)
      .filter(({ e }) => {
        const k = flat(e.term) + '|' + e.go + '|' + (e.field || '');
        return seen.has(k) ? false : seen.add(k);
      })
      .slice(0, 40)
      .map(x => x.e);
  }
  const doIt = id => ({ save: () => act(saveCase()), open: openAny, examples: examplesSheet, script: scriptSheet, image: () => act(savePicture()), undo: () => step(true), mouse: mouseSheet, export: exportSheet, reports: () => act(Object.keys(trace.mon).length ? saveTab('monitors') : Promise.reject(Error('Calculate with a report definition first; then its values can be written.'))) })[id]();
  // where a hit leads: a section, a setting, a boundary of the right type, or something to do
  function follow(e) {
    const go1 = e.go,
      f = e.field;
    if (e.note) toast(e.note, 6500);
    if (e.missing && e.near) toast(`${e.term} is not in this version. ${e.near}`, 7500);
    if (go1.startsWith('do:') || go1 === 'export') return doIt(go1.replace('do:', ''));
    if (go1.startsWith('show:')) return go('graphics'), showField(go1.slice(5));
    if (go1.startsWith('new:')) {
      const [id, with1] = go1.slice(4).split('?');
      select('mesh', { template: id, focus: '#template' });
      if (with1) (Object.assign(A.draft.params, pairs([with1])[0]), drawPanel(true, '#'));
      if (templateOf(id).sketch) (sk.enter(sk.data || sampleSketch()), drawPanel(true, '#'));
      return;
    }
    if (go1.startsWith('open:')) return act(openExample(MR.schema.examples.find(x => x.id === go1.slice(5))));
    if (go1.startsWith('mat:')) return useMaterial(library('fluid').find(m => m.name === go1.slice(4))), select('material');
    if (go1 === 'bcs' && f) {
      const Z = A.geo.zones.map(z => z.name);
      if (f.startsWith('type:')) {
        const z = Z.find(z => A.setup.bc[z].type === f.slice(5));
        return select(z ? 'bc:' + z : 'bcs');
      }
      const [key, type] = f.replace(/^bc:/, '').split('@'),
        z = Z.find(z => (!type || A.setup.bc[z].type === type) && visible(MR.schema.bc[A.setup.bc[z].type] || [], A.setup.bc[z]).some(q => q.path === key));
      if (z) return select('bc:' + z, { focus: 'bc.' + z + '.' + key });
      return select('bcs');
    }
    if (go1 === 'cells' && f) {
      const z = A.geo.cellZones[A.geo.cellZones.length - 1].name;
      return select('cell:' + z, { focus: 'cells.' + z + '.' + f.replace(/^cell[.:]/, '') });
    }
    select(go1, f ? { focus: f } : {});
    // an entry of an add-on may name the page it wants
    const x = e.arg && (MR.pageExt || []).find(x => 'ext:' + x.id === place(go1).id);
    if (x && x.open) safe(() => x.open(e.arg));
  }
  function openSearch() {
    const d = $('#find'),
      index = searchIndex(),
      box = h('input', { id: 'q', type: 'text', placeholder: 'URF, y+, porous, drag, hybrid initialization…', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'hits' }),
      list = h('div.hits', { id: 'hits', role: 'listbox', 'aria-label': 'Results' });
    let hits = [],
      at = 0;
    const start = ['Under-Relaxation Factors', 'Turbulent Intensity', 'Drag Coefficient', 'Hybrid Initialization', 'Contours', 'Mouse Buttons', 'Examples', 'Script'];
    const draw = () => {
      const q = box.value.trim();
      hits = q ? searchFor(q, index) : start.map(t => index.find(e => e.term === t)).filter(Boolean);
      at = Math.min(at, Math.max(0, hits.length - 1));
      list.replaceChildren(
        ...(q && !hits.length ? [h('p.note', { style: 'padding:10px 12px' }, `Nothing here is called "${q}". Try another word for it, or see what this version cannot do.`), h('button.btn', { style: 'margin:0 12px 12px', onclick: () => (d.close(), select('checks', { focus: '#limits' })) }, 'What It Cannot Do')] : []),
        ...(q ? [] : [h('p.note', { style: 'padding:4px 12px 2px' }, 'Type the term you know from any flow program.')]),
        ...hits.map((e, i) => h('button.hit' + (i === at ? '.on' : '') + (e.missing ? '.no' : ''), { role: 'option', id: 'hit-' + i, tabindex: '-1', 'aria-selected': String(i === at), onclick: () => (d.close(), follow(e)), onpointermove: () => at !== i && ((at = i), mark()) }, h('b', {}, e.term), h('span.w', {}, e.missing ? 'Not in this version' : e.where), e.missing ? h('small', {}, e.near) : e.note ? h('small', {}, e.note) : ''))
      );
    };
    const mark = () => {
      list.querySelectorAll('.hit').forEach((b, i) => (b.classList.toggle('on', i === at), b.setAttribute('aria-selected', String(i === at))));
      const b = list.querySelectorAll('.hit')[at];
      if (b) b.scrollIntoView({ block: 'nearest' });
      point1();
    };
    const point1 = () => (hits.length ? box.setAttribute('aria-activedescendant', 'hit-' + at) : box.removeAttribute('aria-activedescendant'));
    box.addEventListener('input', () => ((at = 0), draw(), point1()));
    box.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (hits.length) ((at = (at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length), mark());
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (hits[at]) (d.close(), follow(hits[at]));
      }
    });
    d.replaceChildren(box, list);
    draw();
    d.showModal();
    box.focus();
  }

  /* ================= 13 menus, sheets, files ================= */
  const panelSoon = later(() => drawPanel(true, '#'), 0);
  function openMenu(at, items) {
    const m = $('#menu'),
      opener = at instanceof Element ? at : null;
    closeMenu();
    if (opener) openMenu.last = opener;
    m.replaceChildren(
      ...items.filter(Boolean).map(i =>
        i.sep
          ? h('hr')
          : i.head
            ? h('h4', {}, i.head)
            : h('button', { role: i.check === undefined ? 'menuitem' : 'menuitemcheckbox', 'aria-checked': i.check === undefined ? null : String(!!i.check), disabled: !!i.off, onclick: () => (closeMenu(), i.do && act(i.do())) }, i.check === undefined ? '' : h('span.c', {}, i.check ? '✓' : ''), h('span' + (i.in ? '.in2' : ''), {}, i.label), i.hint ? h('span.k', {}, i.hint) : '')
      )
    );
    m.hidden = false;
    const r = opener ? opener.getBoundingClientRect() : { left: at.x, right: at.x, top: at.y, bottom: at.y },
      w = m.offsetWidth,
      H = m.offsetHeight;
    m.style.left = clamp(r.left, 8, Math.max(8, innerWidth - w - 8)) + 'px';
    m.style.top = (r.bottom + 4 + H > innerHeight - 8 && r.top - H - 4 > 8 ? r.top - H - 4 : clamp(r.bottom + 4, 8, Math.max(8, innerHeight - H - 8))) + 'px';
    openMenu.from = opener;
    if (opener) opener.setAttribute('aria-expanded', 'true');
    const first = m.querySelector('button:not(:disabled)');
    if (first) first.focus({ preventScroll: true });
  }
  function closeMenu(focus) {
    const m = $('#menu');
    if (m.hidden) return;
    m.hidden = true;
    if (openMenu.from) {
      openMenu.from.setAttribute('aria-expanded', 'false');
      if (focus) openMenu.from.focus();
    }
    openMenu.from = null;
  }
  let cameFrom = null; // where the keyboard was before a window opened, to go back there
  function openSheet(title, body, o = {}) {
    const d = $('#sheet');
    if (!d.open) {
      const at = document.activeElement;
      cameFrom = at && at !== document.body && at.isConnected && !at.closest('#menu') ? at : openMenu.last;
      const back = () => {
        if (d.open) return;
        d.removeEventListener('close', back);
        const now = document.activeElement;
        if ((!now || now === document.body || now.closest('#menu') || !now.offsetParent) && cameFrom && cameFrom.isConnected) cameFrom.focus();
      };
      d.addEventListener('close', back);
    }
    d.className = o.small ? 'small' : '';
    d.setAttribute('aria-label', title);
    d.replaceChildren(h('header', {}, h('h2', {}, title), h('button.icon', { 'aria-label': 'Close', title: 'Close', onclick: () => d.close() }, icon('close'))), h('div.sheet', {}, ...[body].flat(9)));
    if (!d.open) d.showModal();
    return d.querySelector('.sheet');
  }
  async function copyText(text, say = 'Copied.') {
    try {
      await navigator.clipboard.writeText(text);
      toast(say);
      return true;
    } catch (e) {
      // no clipboard here: show the text, selected, to copy by hand
      const t = h('textarea.in', { rows: 14, readonly: true, 'aria-label': 'Text to copy' });
      t.value = text;
      openSheet('Copy This Text', [h('p.note', {}, 'Copying is blocked here. Select the text and copy it yourself.'), t], { small: true });
      t.select();
      return false;
    }
  }

  /* ---------- saving: through Claude where the page runs there, as a normal download elsewhere ---------- */
  const saver = {
    way: window.claude && window.claude.use ? null : 'link',
    api: null,
    ok() {
      return !!this.way;
    },
    async find() {
      if (this.way || !(window.claude && window.claude.use)) return;
      try {
        this.api = await window.claude.use('downloads');
      } catch (e) {
        this.api = null;
      }
      if (this.api) {
        this.way = 'claude';
        panelSoon();
        drawTools();
      }
    }
  };
  const SAFE_EXT = 'gif png jpg jpeg webp mp4 webm mov txt json md docx pptx epub csv ttf html svg pdf xlsx zip fig ics mp3 m4a tif tiff otf woff2 psd ai sketch step stp stl 3mf'.split(' ');
  const fileName = tail => (A.name || 'case').trim().replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, '-').slice(0, 60) + (tail ? '-' + tail : '');
  async function saveFile(name, data) {
    if (desk) return desk.write(name, data);
    if (!saver.ok()) {
      if (typeof data === 'string' && data.length < 3e6) return copyText(data, 'Saving is not available here, so the text is copied instead.');
      throw Error('Saving files is not available here. Open Rillwork from claude.ai to save.');
    }
    const ext = lower((/\.([^.]+)$/.exec(name) || [])[1] || '');
    if (saver.way === 'claude') {
      if (!SAFE_EXT.includes(ext)) {
        data = await zip([{ name, data }]);
        name += '.zip';
      }
      try {
        await saver.api.save({ filename: name, data });
      } catch (e) {
        if (e && e.code === 'declined') return false;
        throw Error('The file was not saved: ' + ((e && e.message) || 'the page may not save files here') + '.');
      }
      log(`Saved ${name}.`, 'ok');
      return true;
    }
    const a = h('a', { href: URL.createObjectURL(data instanceof Blob ? data : new Blob([data])), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
    log(`Saved ${name}.`, 'ok');
    return true;
  }
  const bytesOf = async d => (typeof d === 'string' ? new TextEncoder().encode(d) : d instanceof Blob ? new Uint8Array(await d.arrayBuffer()) : d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
  const crc = (() => {
    const T = Array.from({ length: 256 }, (_, n) => {
      for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
      return n >>> 0;
    });
    return b => {
      let c = ~0;
      for (let i = 0; i < b.length; i++) c = T[(c ^ b[i]) & 255] ^ (c >>> 8);
      return ~c >>> 0;
    };
  })();
  const pipe = async (b, s) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(s)).arrayBuffer());
  async function zip(files) {
    const parts = [],
      dir = [];
    let at = 0;
    for (const f of files) {
      const raw = await bytesOf(f.data),
        nm = new TextEncoder().encode(f.name),
        z = window.CompressionStream ? await pipe(raw, new CompressionStream('deflate-raw')) : raw,
        how = window.CompressionStream ? 8 : 0,
        head = sig => {
          const v = new DataView(new ArrayBuffer(sig === 0x04034b50 ? 30 : 46)),
            o = sig === 0x04034b50 ? 4 : 6;
          v.setUint32(0, sig, true);
          if (o === 6) v.setUint16(4, 20, true);
          v.setUint16(o, 20, true);
          v.setUint16(o + 2, 0x800, true);
          v.setUint16(o + 4, how, true);
          v.setUint32(o + 6, 0x5a210000, true);
          v.setUint32(o + 10, crc(raw), true);
          v.setUint32(o + 14, z.length, true);
          v.setUint32(o + 18, raw.length, true);
          v.setUint16(o + 22, nm.length, true);
          if (o === 6) v.setUint32(42, at, true);
          return new Uint8Array(v.buffer);
        };
      dir.push(head(0x02014b50), nm);
      const l = head(0x04034b50);
      parts.push(l, nm, z);
      at += l.length + nm.length + z.length;
    }
    const size = dir.reduce((s, b) => s + b.length, 0),
      e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, files.length, true);
    e.setUint16(10, files.length, true);
    e.setUint32(12, size, true);
    e.setUint32(16, at, true);
    return new Blob([...parts, ...dir, e.buffer], { type: 'application/zip' });
  }
  async function unzip(buf) {
    const v = new DataView(buf),
      u = new Uint8Array(buf);
    let e = buf.byteLength - 22;
    while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw Error('That zip file could not be read.');
    let p = v.getUint32(e + 16, true);
    const out = [];
    for (let i = v.getUint16(e + 10, true); i > 0 && v.getUint32(p, true) === 0x02014b50; i--) {
      const how = v.getUint16(p + 10, true),
        size = v.getUint32(p + 20, true),
        n = v.getUint16(p + 28, true),
        at = v.getUint32(p + 42, true),
        name = new TextDecoder().decode(u.subarray(p + 46, p + 46 + n)),
        from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true),
        z = u.slice(from, from + size);
      p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
      if (name.endsWith('/') || name.startsWith('__MACOSX')) continue;
      out.push(new File([how ? await pipe(z, new DecompressionStream('deflate-raw')) : z], name.split('/').pop()));
    }
    return out;
  }
  // typed arrays inside JSON
  const TYPES = { f4: Float32Array, f8: Float64Array, i4: Int32Array, u4: Uint32Array, i2: Int16Array, u1: Uint8Array, i1: Int8Array };
  function pack(v, small) {
    if (ArrayBuffer.isView(v)) {
      const same = v.length > 8 && v.every(x => x === v[0]) && isFinite(v[0]); // a variable that is not in use: one value says it all
      if (same) return { $a: Object.keys(TYPES).find(k => v instanceof TYPES[k]), n: v.length, v: Number(v[0]) };
      if (small && v instanceof Float64Array) v = Float32Array.from(v);
      const k = Object.keys(TYPES).find(k => v instanceof TYPES[k]),
        b = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      let s = '';
      for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768));
      return { $a: k, d: btoa(s) };
    }
    if (Array.isArray(v)) return v.map(x => pack(x, small));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pack(x, small)]));
    return v;
  }
  function unpack(v) {
    if (ArrayBuffer.isView(v)) return v;
    if (v && v.$a && v.n) return new TYPES[v.$a](v.n).fill(v.v);
    if (v && v.$a) {
      const s = atob(v.d),
        b = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
      return new TYPES[v.$a](b.buffer);
    }
    if (Array.isArray(v)) return v.map(unpack);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unpack(x)]));
    return v;
  }
  const pagesNow = () => (MR.pageExt || []).map(x => [x.id, x.save && safe(() => x.save())]).filter(d => d[1]);
  async function saveCase(as) {
    if (!A.geo) throw Error('There is nothing to save yet.');
    if (desk) {
      const kept = await desk.save(as === true);
      if (kept) settled();
      return kept;
    }
    const o = caseState();
    if (ownMesh()) o.mesh = pack(await call('mesh.dump'));
    if (A.solved) {
      o.results = pack(await call('state'), A.geo.nc > 60000);
      o.trace = { x: trace.x, t: trace.t, res: trace.res, mon: trace.mon };
    }
    // what the add-on pages keep, such as saved views and studies
    for (const [k, d] of pagesNow()) (o.pages || (o.pages = {}))[k] = d;
    const done = await saveFile(fileName() + '.rillwork.json', JSON.stringify(o));
    if (done) settled();
    return done;
  }
  async function openCase(o, name) {
    if (!o || !OURS.includes(o.app) || !o.setup) throw Error((name || 'That file') + ' is not a Rillwork case.');
    if (A.running) await stop();
    quiet++;
    try {
      const setup = clone(o.setup);
      // the vortex street used to start from a jump in velocity
      if (setup.init && /^x > 0\.5 && x < 4 && abs\(y\) < 1\.2/.test(setup.init.v || '')) setup.init = { mode: 'saved', start: 'street' };
      const opt = { setup: s => Object.assign(s, clone(setup)), view: mergeView(o.view) };
      if (o.mesh)
        await guarded('Opening the case…', async () => {
          const g = await call('mesh.load', { mesh: unpack(o.mesh), name: o.name });
          A.recipe = o.recipe || { import: o.name };
          A.slow = true; // it was worth keeping once
          await adopt(g, opt);
        });
      else await buildMesh(o.recipe, opt);
      A.name = o.name || 'Untitled';
      if (o.results) {
        const r = await call('restore', { state: unpack(o.results) });
        A.solved = true;
        A.needInit = false;
        A.iter = r.iter;
        A.time = r.time;
        if (o.trace) {
          Object.assign(trace, o.trace);
          const at = (box, i) => Object.fromEntries(Object.entries(box).map(([k, a]) => [k, a[i]]));
          trace.list = trace.x.map((x, i) => ({ iter: transient() ? i + 1 : x, step: transient() ? x : 0, time: trace.t[i], res: at(trace.res, i), mon: at(trace.mon, i) }));
        }
      }
      for (const x of MR.pageExt || []) if (o.pages && o.pages[x.id] !== undefined && x.load) safe(() => x.load(o.pages[x.id]));
      if (o.sel) A.sel = o.sel;
      changed();
      await refresh();
      if (V && is3()) V.view('iso'); // from a corner, close enough to see the part and not only the space around it
      drawStatus();
      drawCharts();
      touched = true;
      settled();
      autosave();
    } finally {
      quiet--;
    }
    log(`Opened ${A.name}${o.results ? ' with its results' : ''}.`, 'ok');
  }
  const mergeView = v => {
    const n = newView();
    // cases from earlier versions: planes had no names
    if (v && v.planes) v = { ...v, planes: v.planes.map((p, i) => ({ on: true, ...p, name: p.name || 'plane-' + (i + 1) })) };
    if (v && v.map && v.ownMap === undefined) v = { ...v, ownMap: false, ...(v.map === 'current' ? { map: MAP0, bands: v.bands || BANDS0 } : {}) };
    for (const k in v || {}) if (k in n) n[k] = n[k] && typeof n[k] === 'object' && !Array.isArray(n[k]) && v[k] ? { ...n[k], ...v[k] } : v[k];
    return n;
  };
  // a case written by the desktop program: a first line, the case as JSON, then its arrays end to end (see desktop/engine.js)
  async function openPacked(f) {
    const b = await f.arrayBuffer(),
      n = new DataView(b).getUint32(12, true),
      from = Math.ceil((16 + n) / 8) * 8,
      o = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 16, n))),
      find = v => {
        if (!v || typeof v !== 'object') return v;
        if (v.$a && v.at !== undefined) return new TYPES[v.$a](b.slice(from + v.at, from + v.at + v.n * TYPES[v.$a].BYTES_PER_ELEMENT));
        return v.$a ? unpack(v) : Array.isArray(v) ? v.map(find) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, find(x)]));
      };
    for (const k of ['mesh', 'results']) if (o[k]) o[k] = find(o[k]);
    return openCase(o, f.name);
  }
  async function openFile(f) {
    const ext = lower((/\.([a-z0-9]+)$/i.exec(f.name) || [])[1] || '');
    if (ext === 'zip') {
      const L = await unzip(await f.arrayBuffer()),
        g = L.find(q => /\.(json|rillwork|millrace)$/i.test(q.name)) || L.find(q => readable().includes('.' + lower(q.name.split('.').pop()))) || L[0];
      if (!g) throw Error('That zip file is empty.');
      return openFile(g);
    }
    if (ext === 'h5' && !(MR.importers && MR.importers.h5)) throw Error('HDF5 files (.cas.h5, .msh.h5) cannot be read here. In the program that wrote it, save the mesh as text (ASCII) .msh or .cas.');
    if (ext === 'json' || ext === 'rillwork' || ext === 'millrace') {
      if ((await f.slice(0, 8).text()) === 'MILLRACE') return openPacked(f);
      let o;
      try {
        o = JSON.parse(await f.text());
      } catch (e) {
        throw Error(f.name + ' could not be read as a case file.');
      }
      if (o && OURS.includes(o.app) && !(await leave('Opening another case replaces it.', 'Open'))) return;
      return openCase(o, f.name);
    }
    if (MR.openers && MR.openers[ext]) return MR.openers[ext](f); // an add-on that asks how to use the file first
    if (ext === 'stl' && !(MR.importers && MR.importers.stl)) {
      select('mesh', { template: 'stl' });
      A.draft.file = await f.arrayBuffer();
      A.draft.fileName = f.name;
      drawPanel(true, '#');
      return toast('Check the scale and size of the tunnel, then build the mesh.');
    }
    if (ext === 'dat' || ext === 'txt') {
      const Q = parsePoints(await f.text());
      if (Q.length < 3) throw Error('No list of points was found in ' + f.name + '.');
      select('mesh', { template: 'sketch' });
      const c = [0, 1].map(i => (Math.min(...Q.map(p => p[i])) + Math.max(...Q.map(p => p[i]))) / 2),
        L = Math.max(...Q.map(p => p[0])) - Math.min(...Q.map(p => p[0])) || 1;
      sk.enter({ outer: [[-2 * L, -2 * L], [5 * L, -2 * L], [5 * L, 2 * L], [-2 * L, 2 * L]], names: ['symmetry', 'outlet', 'symmetry', 'inlet'], bodies: [makeBody({ type: 'raw', cx: 0, cy: 0, k: 1, rot: 0, raw: Q.map(p => [p[0] - c[0], p[1] - c[1]]) }, f.name.replace(/\.[^.]+$/, '').replace(/[\s.]+/g, '-'))] });
      A.draft.params = { ...A.draft.params, h: +(L / 5).toPrecision(2), hb: +(L / 60).toPrecision(2), first: +(L / 400).toPrecision(2) };
      return drawPanel(true, '#');
    }
    if (!(await leave('Reading a mesh starts a new case.', 'Read Mesh'))) return;
    await importMesh(f);
    settled();
  }
  const openAny = () => desk ? act(desk.ask('case')) : pickFile(['.json', '.rillwork', '.millrace', '.zip', '.stl', '.dat', '.txt', ...readable()].join(','), f => act(openFile(f)));
  const exporters = kind => Object.entries(MR.exporters || {}).filter(([, x]) => x.kind === kind).map(([id, x]) => ({ id, ...x }));
  async function exportWith(id) {
    const x = MR.exporters[id];
    if (!x) throw Error('There is no export called "' + id + '".');
    if (desk) return desk.export(id, x, fileName(x.kind === 'mesh' ? 'mesh' : 'results') + '.' + x.ext);
    busy('Writing the file…');
    // the picture is never covered for good: after a while the note goes and the file still comes when it is ready
    const slow = setTimeout(() => (busy(''), log('The file is still being written. You can go on working.', 'warn')), 45000),
      twins = exporters(x.kind).filter(q => q.ext === x.ext).length > 1; // formats that share an ending get their own name
    try {
      const data = await call('export', { id, options: {} });
      return await saveFile(fileName(twins ? id : x.kind === 'mesh' ? 'mesh' : 'results') + '.' + x.ext, data);
    } finally {
      clearTimeout(slow);
      busy('');
    }
  }
  // every format the mesh and the results can be written in
  function exportSheet() {
    const rows = (kind, off) => exporters(kind).map(x => h('div.item', {}, h('div.t', {}, x.label), h('button.btn', { disabled: off, onclick: () => ($('#sheet').close(), act(exportWith(x.id))) }, 'Write')));
    openSheet('Export', [h('h3', {}, 'Mesh'), ...rows('mesh', !A.geo), h('h3', {}, 'Results'), A.solved ? '' : h('p.note', {}, 'Calculate first; then the results can be written too.'), ...rows('results', !A.solved)], { small: true });
  }
  // the picture with its color scale and title
  async function savePicture() {
    if (!V) throw Error('There is no picture to save.');
    const tab = A.tab || 'graphics';
    if (tab !== 'graphics') {
      const c = tab === 'residuals' ? panes.residuals : tab === 'plot' ? panes.plot : panes.monitors[0];
      if (!c) throw Error('There is no chart to save.');
      const s = document.createElement('canvas'),
        k = c.canvas.width / c.canvas.clientWidth;
      s.width = c.canvas.width;
      s.height = c.canvas.height + 34 * k;
      const g = s.getContext('2d');
      g.fillStyle = ink('bg');
      g.fillRect(0, 0, s.width, s.height);
      g.drawImage(c.canvas, 0, 34 * k);
      g.scale(k, k);
      g.font = '600 15px Barlow, sans-serif';
      g.textBaseline = 'middle';
      let x = 12;
      const put = (t, col) => {
        if (col) (g.fillStyle = col, g.fillRect(x, 16, 14, 3), (x += 20));
        g.fillStyle = ink('ink');
        g.fillText(t, x, 18);
        x += g.measureText(t).width + 18;
      };
      if (c.spec.title) put(c.spec.title);
      g.font = '14px Barlow, sans-serif';
      if (c.spec.series.length > 1) c.spec.series.forEach((q, i) => put(q.name, ink('s' + (((q.slot !== undefined ? q.slot : i) % 8) + 1))));
      return saveFile(fileName(tab) + '.png', await new Promise(r => s.toBlob(r)));
    }
    return saveFile(fileName(sk.on ? 'sketch' : A.view.field.replace(/[^\w-]+/g, '')) + '.png', await picture());
  }
  async function picture() {
    const k = 2,
      img = await createImageBitmap(await V.snapshot(k)),
      c = document.createElement('canvas'),
      with1 = !sk.on && A.view.fill,
      side = with1 ? 104 * k : 0;
    c.width = img.width + side;
    c.height = img.height;
    const g = c.getContext('2d');
    g.fillStyle = ink('bg');
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, side, 0);
    if (with1) {
      const L = levels(26),
        u = unitOf(A.view.field),
        n = A.view.bands || 200,
        x = 14 * k,
        y0 = 52 * k,
        H = c.height - y0 - 40 * k;
      for (let i = 0; i < n; i++) {
        g.fillStyle = V.colorAt(A.view.map, A.view.bands ? (i + 0.5) / n : i / (n - 1));
        g.fillRect(x, y0 + H * (1 - (i + 1) / n), 18 * k, H / n + 1);
      }
      g.fillStyle = ink('ink');
      g.textBaseline = 'middle';
      g.font = `600 ${14 * k}px Barlow, sans-serif`;
      g.fillText(fieldLabel(A.view.field) + (u ? ` (${U.label(u)})` : ''), x, 24 * k);
      g.font = `${13 * k}px Barlow, sans-serif`;
      for (const [t, text] of L) g.fillText(text, x + 25 * k, y0 + H * (1 - t));
    }
    return new Promise(r => c.toBlob(r, 'image/png'));
  }

  /* ---------- examples ---------- */
  const flow = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"',
    DRAW = {
      cylinder: `<path ${flow} opacity=".55" d="M0 18h52c14 0 18-7 30-7s20 8 38 8 24-6 42-6 40 5 78 5M0 56h52c14 0 18 7 30 7s20-8 38-8 24 6 42 6 40-5 78-5"/><path ${flow} d="M112 30c8-6 18 0 14 7s-14 3-11-3M150 46c8 6 18 0 14-7s-14-3-11 3M192 30c8-6 18 0 14 7s-14 3-11-3"/><circle cx="82" cy="37" r="12" fill="currentColor"/>`,
      airfoil: `<path ${flow} opacity=".55" d="M0 24c50 0 60-14 104-14s80 14 136 20M0 40c40 0 50 0 58 1M0 56c60 0 90 2 130 6s70 2 110 4M186 47c20 3 34 5 54 7"/><path d="M58 40c10-13 54-17 128 7-60 2-124 6-128-7z" fill="currentColor"/>`,
      step: `<path d="M0 36h70v26h170v12H0z" fill="currentColor"/><path ${flow} d="M0 12h240M0 22h70c50 0 70 30 170 28M80 54c10-9 34-9 44 0-10 6-34 6-44 0"/>`,
      fins: `<path d="M0 62h36V40h18v22h26V40h18v22h26V40h18v22h26V40h18v22h54v12H0z" fill="currentColor"/><path ${flow} d="M0 14h240M0 28c60 0 60-4 120-4s80 6 120 6"/>`,
      tee: `<path d="M0 8h240M0 52h84v22M116 74V52h124" fill="none" stroke="currentColor" stroke-width="5"/><path ${flow} d="M0 22h240M0 36h70c30 0 60-6 170-4M100 74c0-24 10-32 140-32"/>`,
      nozzle: `<path d="M0 0h240v10c-60 0-90 16-130 16S50 10 0 10zM0 74h240V64c-60 0-90-16-130-16S50 64 0 64z" fill="currentColor"/><path ${flow} d="M0 24c50 0 80 8 110 8s70-6 130-8M0 37h240M0 50c50 0 80-8 110-8s70 6 130 8"/>`,
      wedge: `<path d="M0 62h90l150-34v46H0z" fill="currentColor"/><path ${flow} stroke-width="2.4" d="M90 62 178 0"/><path ${flow} opacity=".55" d="M0 16h154l86-19M0 32h132l108-25M0 48h110l130-30"/>`,
      cavity: `<path ${flow} d="M70 6h100v62H70z"/><path ${flow} d="M84 18c10-6 62-6 72 0 6 10 6 28 0 38-10 6-62 6-72 0-6-10-6-28 0-38zM100 30c6-3 34-3 40 0 3 4 3 10 0 14-6 3-34 3-40 0-3-4-3-10 0-14z"/>`,
      channel: `<path d="M0 6h240M0 68h240" stroke="currentColor" stroke-width="5" fill="none"/><path ${flow} d="M60 12c44 10 44 40 0 50M60 12v50M60 24h28M60 37h33M60 50h28M150 12c44 10 44 40 0 50M150 12v50M150 24h28M150 37h33M150 50h28"/>`,
      elbow: `<path d="M0 50h110c26 0 34-12 34-50M0 74h120c42 0 50-28 50-74" fill="none" stroke="currentColor" stroke-width="4"/><path ${flow} d="M0 62h116c32 0 40-22 40-62"/>`
    };
  function thumb(x) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 240 74');
    s.setAttribute('preserveAspectRatio', 'xMidYMid slice');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = (typeof x.draw === 'string' && x.draw) || DRAW[x.template] || `<path ${flow} d="M0 24c30-14 60-14 90 0s60 14 90 0 40-10 60-6M0 48c30-14 60-14 90 0s60 14 90 0 40-10 60-6"/>`;
    return s;
  }
  function examplesSheet() {
    openSheet('Examples', [
      h('p', {}, 'Each one opens set up and ready to run. Change anything you like.'),
      h('div.cards', {}, ...MR.schema.examples.map(x => h('button.card', { onclick: () => ($('#sheet').close(), act(openExample(x))) }, thumb(x), h('b', {}, x.title), h('span', {}, x.text))))
    ]);
  }
  async function openExample(x, o = {}) {
    if (!(await leave('Opening an example replaces it.', 'Open'))) return;
    if (o.echo !== false) echo('open ' + x.id);
    quiet++;
    try {
      A.name = x.title;
      const v = x.view || {},
        look = { ...v };
      delete look.zoom;
      delete look.plot;
      if (look.planes) look.planes = look.planes.map((p, i) => ({ on: true, name: 'plane-' + (i + 1), ...p }));
      if (!look.map || look.map === 'diverging' || look.map === 'current') (look.map && look.bands === 0 && delete look.bands, (look.map = MAP0)); // every example opens in the usual bands from blue to red
      for (const k of ['lines', 'vectors', 'particles', 'iso'])
        if (look[k]) {
          look[k] = { on: true, ...look[k] };
          if (look[k].line) Object.assign(look[k], { from: 'line', a: look[k].line.a, b: look[k].line.b });
          delete look[k].line;
        }
      await buildMesh(
        { template: x.template, params: x.params || {}, extra: x.extra, sketch: x.sketch, ops: x.ops || [] },
        {
          setup: s => {
            x.setup && x.setup(s);
            if (x.init) s.init = { ...s.init, ...x.init };
            if (x.run) Object.assign(s.run, x.run);
          },
          view: mergeView(look),
          fresh: true
        }
      );
      go('graphics');
      if (V && v.zoom) V.fit({ lo: [...v.zoom.lo, 0].slice(0, 3), hi: [...v.zoom.hi, 0].slice(0, 3) });
      else if (V && is3()) V.view('iso');
      if (v.plot) await makePlot({ along: 'line', ...v.plot });
      if (!o.keepPanel) select('mesh', { stay: true });
      changed();
    } finally {
      quiet--;
    }
    log(x.text);
    settled();
    if (desk) desk.fresh();
    if (o.run || (x.auto && !o.still)) act(run({ echo: false, auto: true }));
  }
  function scriptSheet() {
    const t = h('textarea.in', { id: 'script', rows: 12, 'aria-label': 'Script', spellcheck: 'false', placeholder: 'open airfoil\nset models.visc sst\nboundary inlet U 60\ncalculate 200\nreport forces airfoil' });
    t.value = store.get('script') || '';
    const past = () =>
      taped.filter(l => !l.startsWith('#')).join('\n');
    openSheet(
      'Script',
      [
        h('p', {}, 'One command per line, the same ones the console takes. Lines starting with # are skipped. What you do with the mouse is written to the console as commands, so you can build a script from it. Files you open and parameter studies are not part of a script.'),
        t,
        h('div.btns', {}, h('button.btn.main', { onclick: () => (store.set('script', t.value), $('#sheet').close(), innerWidth < 640 && phoneTab('console'), act(script(t.value))) }, icon('play'), 'Run Script'), h('button.btn', { onclick: () => (t.value = past()) }, 'Fill In What I Did So Far'), h('button.btn', { onclick: () => copyText(t.value, 'The script is copied.') }, icon('copy'), 'Copy'))
      ],
      { small: true }
    );
    t.focus();
  }

  /* ---------- the menus, in the order of the work ---------- */
  const cmdKey = /Mac|iP(hone|ad)/.test(navigator.platform || '') ? '⌘' : 'Ctrl ';
  let install = null; // set when the Claude desktop app offers to install this page
  const groupItems = name => (entries().find(g => g[0] === name) || [0, []])[1].map(p => ({ label: p.title + '…', hint: choiceOf(p), in: !!p.parent, do: () => select(p.id, { enter: true }) }));
  const MENUS = {
    help: () => [
      guide() && { label: 'Guide', do: () => select('ext:guide') },
      { label: 'Search…', hint: cmdKey + 'K', do: () => openSearch() },
      { label: 'Examples…', do: examplesSheet },
      { label: 'Checks and Limits', do: () => select('checks') },
      { sep: 1 },
      { label: 'Console Commands', do: () => (phoneTab && innerWidth < 640 && phoneTab('console'), exec('help')) }
    ],
    file: () => [
      { label: 'Read Case and Data…', hint: cmdKey + 'O', do: openAny },
      { label: 'Read Mesh…', do: readMesh },
      { label: 'Examples…', do: examplesSheet },
      ...(desk ? desk.menu.recent() : []),
      { sep: 1 },
      saver.ok() && { label: 'Write Case and Data', hint: cmdKey + 'S', do: saveCase },
      desk && { label: 'Write Case and Data As…', hint: cmdKey + 'Shift S', do: () => saveCase(true) },
      saver.ok() && { label: 'Export…', do: exportSheet },
      saver.ok() && { label: 'Write Plot Data (CSV)', off: !trace.x.length && !P.items.length && !P.tests.length, do: () => saveTab(/^(residuals|monitors)$/.test(A.tab) ? A.tab : P.items.length || P.tests.length ? 'plot' : A.setup.monitors.some(m => trace.mon[m.id]) ? 'monitors' : 'residuals') },
      saver.ok() && { label: 'Save Picture', do: savePicture },
      { sep: 1 },
      { label: 'Undo', hint: cmdKey + 'Z', off: !(sk.on ? sk.past : undo.past).length, do: () => step(true) },
      { label: 'Redo', hint: cmdKey + 'Shift Z', off: !(sk.on ? sk.next : undo.next).length, do: () => step(false) },
      { sep: 1 },
      { label: 'Script…', do: scriptSheet },
      install && { sep: 1 },
      install,
      ...(desk ? desk.menu.file() : [])
    ],
    mesh: () => [
      { label: 'Geometry and Mesh…', do: () => select('mesh', { focus: '#template' }) },
      { label: 'Check', do: meshCheck },
      { label: 'Report Quality', do: () => exec('mesh quality') },
      { label: 'Scale…', do: () => select('mesh', { focus: '#scale' }) },
      { sep: 1 },
      { label: 'Read Mesh…', do: readMesh },
      saver.ok() && { label: 'Write Mesh…', do: exportSheet },
      { sep: 1 },
      { label: 'Mark a Region…', do: () => select('mesh', { focus: '#mark' }) },
      { label: 'Make Periodic…', do: () => select('mesh', { focus: '#tools' }) },
      ...groupItems('Mesh').slice(1),
      { sep: 1 },
      { label: 'Display Mesh', do: () => exec('display mesh') }
    ],
    setup: () => groupItems('Setup'),
    solution: () => [{ label: 'Initialize', do: startOver }, { label: A.running ? 'Stop' : 'Calculate', hint: cmdKey + 'Enter', do: () => (A.running ? stop() : run()) }, { label: 'Check Case', do: checkCase }, { sep: 1 }, ...groupItems('Solution')],
    results: () => groupItems('Results'),
    view: () => {
      const v = A.view;
      return [
        { label: 'Fit to Window', do: () => (sk.on ? sk.fit() : V && V.fit()) },
        ...(is3() ? [['iso', 'Isometric View'], ['front', 'View Along Z'], ['top', 'View Along Y'], ['right', 'View Along X']].map(([d, l]) => ({ label: l, do: () => V && V.view(d) })) : []),
        { label: 'Mouse Buttons…', do: mouseSheet },
        { sep: 1 },
        { label: 'Contours', check: v.fill, do: () => viewSet({ fill: !v.fill }) },
        !is3() && { label: 'Stretch Height to Fill', check: v.stretch, do: () => viewSet({ stretch: !v.stretch }) },
        { label: 'Mesh Edges', check: v.mesh, do: () => viewSet({ mesh: !v.mesh }) },
        { label: 'Outline', check: v.outline, do: () => viewSet({ outline: !v.outline }, false) },
        { label: 'Zone Names', check: v.names, do: () => viewSet({ names: !v.names }) },
        { label: 'Vectors', check: v.vectors.on, do: () => viewSet({ vectors: { on: !v.vectors.on } }) },
        { label: 'Pathlines', check: v.lines.on, do: () => viewSet({ lines: { on: !v.lines.on } }) },
        { label: 'Particle Tracks', check: v.particles.on, do: () => viewSet({ particles: { on: !v.particles.on } }) },
        { sep: 1 },
        { label: 'Console', check: !$('#console').classList.contains('shut'), do: () => $('#b-con').click() },
        ...(desk ? desk.menu.view() : [])
      ];
    },
    parallel: () => (MR.parallelMenu ? MR.parallelMenu(app) : [])
  };

  /* ================= 14 start ================= */
  let touched = false; // has the person changed anything worth keeping?
  // what page add-ons may use (see SPEC.md)
  const app = {
    call,
    get setup() {
      return A.setup;
    },
    get geo() {
      return A.geo;
    },
    // steps: what was done to the mesh after building it, as engine commands
    get recipe() {
      return A.recipe && { ...A.recipe, steps: (A.recipe.ops || []).map(o => ({ cmd: 'mesh.' + o.op, args: o })) };
    },
    get running() {
      return A.running;
    },
    get name() {
      return A.name;
    },
    get caseName() {
      return A.name;
    },
    get busy() {
      return A.running || !$('#busy').hidden || !!(MR.study && MR.study.running);
    },
    get templates() {
      return (MR.templates || []).map(t => ({ id: t.id, name: t.name, group: groupOf(t), text: t.text || SHAPE_TEXT[t.id] || '', params: t.params.map(p => ({ k: p.k, label: p.label, val: p.val, unit: p.unit, opts: p.opts, text: p.text, help: p.help })) }));
    },
    get examples() {
      return MR.schema.examples.map(x => ({ id: x.id, title: x.title, text: x.text }));
    },
    get commands() {
      return Object.entries(COMMANDS).map(([name, d]) => ({ name, usage: d.use, text: d.text, example: d.eg, alias: Object.keys(SAME).filter(k => SAME[k] === name) }));
    },
    // every sample since the last start, oldest first; also as curves: history.res.cont = [[x, y], ...], history.mon.<id>
    get history() {
      return Object.defineProperties(trace.list.slice(), { res: { get: () => curves(trace.res) }, mon: { get: () => curves(trace.mon) } });
    },
    get viewState() {
      return A.view;
    },
    get viewer() {
      return V;
    },
    get trace() {
      return trace;
    },
    set: (p, v) => set(p, v),
    get: p => get(p),
    apply: () => applyNow(),
    // o.name: what to call the case. Extra data is an outline for sketched shapes, and the add-on's own business for others
    mesh(template, params, extra, o = {}) {
      if (o.name) A.name = o.name;
      const same = A.recipe && A.recipe.template === template,
        t = templateOf(template) || {},
        data = extra === undefined ? {} : t.sketch ? { sketch: extra } : t.stl ? { file: extra } : { extra };
      if (!(MR.study && MR.study.running)) {
        const from = same ? { ...MR.defaults(template), ...A.recipe.params } : MR.defaults(template),
          list = Object.entries({ ...from, ...params })
            .filter(([k, v]) => from[k] !== v && typeof v !== 'object')
            .map(([k, v]) => `${k}=${/\s/.test(v) ? '"' + v + '"' : v}`)
            .join(' ');
        if (template === 'cad' || t.stl) echo('mesh-part ' + list);
        else if (!t.sketch) echo((same ? 'mesh ' : 'new ' + template + ' ') + list);
      }
      return buildMesh({ ...(same ? A.recipe : {}), template, params, ...data }, { keep: !!same });
    },
    init: o => initCase({ quiet: true, options: o }),
    run: o => run({ ...o, echo: false, addon: true }),
    stop,
    on,
    off,
    log,
    save: (name, data) => saveFile(name, data),
    canSave: () => saver.ok(),
    copy: copyText,
    esc,
    chart,
    snapshot: () => picture(),
    // no argument: everything about how results are shown, as plain data; with one: change that, resolved once drawn
    view(o) {
      if (!o) return { ...clone(A.view), camera: V ? V.camera : null };
      const { camera, ...v } = o;
      viewSet(v, false);
      return refresh().then(() => camera && V && (V.camera = camera));
    },
    refresh: () => refresh().then(() => (drawCharts(), drawStatus(), refreshPlots())),
    // put something over the Graphics pane, or take it away again
    stage(el) {
      if (app.stage.el && app.stage.el !== el) app.stage.el.remove();
      app.stage.el = el || null;
      if (el) (go('graphics'), $('#pane-graphics').append(el));
    },
    exec: line => exec(line),
    do: id => doIt(id),
    issues,
    search: q => searchFor(q, searchIndex()),
    leave: (happens, yes) => leave(happens, yes), // false when the person would rather keep the case on screen
    ask,
    example: id => {
      const x = MR.schema.examples.find(x => x.id === id);
      return x ? openExample(x, { keepPanel: true }) : Promise.reject(Error('There is no example called "' + id + '".'));
    },
    open: (entry, o = {}) => select(o.zone && !/^(bc|cell):/.test(entry) ? 'bc:' + o.zone : entry, { focus: o.path || undefined }),
    go: (entry, o) => select(entry, o),
    // a whole case in one go: {recipe, setup, state, view}. quiet leaves the undo list and the console alone
    async load(c, o = {}) {
      const key = r => JSON.stringify([r.template, { ...MR.defaults(r.template), ...r.params }, r.ops || (r.steps || []).map(s => s.args), r.sketch || 0]);
      if (A.running) await stop();
      if (o.quiet) (mute++, quiet++);
      try {
        if (c.recipe && c.recipe.template && !(A.recipe && A.recipe.template && key(A.recipe) === key(c.recipe))) await buildMesh({ ...c.recipe, ops: c.recipe.ops || (c.recipe.steps || []).map(s => s.args) }, { keep: true });
        if (c.setup) {
          if (!o.quiet) remember('load');
          A.setup = MR.fitSetup(clone(c.setup), A.geo);
          for (const z of A.geo.zones) z.type = A.setup.bc[z.name].type;
          await applyNow();
        }
        if (c.view) A.view = mergeView(c.view);
        if (c.state) {
          const r = await call('restore', { state: c.state });
          Object.assign(A, { solved: true, needInit: false, iter: r.iter, time: r.time });
        }
        changed();
        await refresh();
        drawStatus();
      } finally {
        if (o.quiet) (mute--, quiet--);
      }
    },
    sheet: openSheet,
    select,
    tab: go,
    pick: pickPoint,
    openCase,
    caseState,
    forces: async (zones, angle) => {
      const F = await call('report.forces', { zones });
      return { ...F, ...coefs(F, angle || 0) };
    },
    fields: () => shownFields(),
    fieldLabel,
    unitOf,
    show: U.show,
    parse: U.parse,
    text: U.text,
    toast,
    h: (tag, props, ...kids) => h(tag, props, ...MR.named(tag, kids, props)),
    icon
  };
  MR.app = app;

  // the edge between the page and the picture can be dragged, like the one above the console
  function wireEdge() {
    const bar = h('div', { id: 'page-size', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize the page', tabindex: '0', title: 'Drag to make the page wider' }),
      panel = $('#panel'),
      root = document.documentElement;
    panel.before(bar);
    const size = px => {
        const w = clamp(px, 280, Math.max(300, innerWidth - 560));
        root.style.setProperty('--page', w + 'px');
        return w;
      },
      w0 = store.get('page');
    if (w0) size(w0);
    bar.addEventListener('pointerdown', e => {
      bar.setPointerCapture(e.pointerId);
      const x = e.clientX,
        from = panel.clientWidth,
        move = q => store.set('page', size(from + q.clientX - x)),
        up = () => bar.removeEventListener('pointermove', move);
      bar.addEventListener('pointermove', move);
      bar.addEventListener('pointerup', up, { once: true });
      bar.addEventListener('pointercancel', up, { once: true });
    });
    bar.addEventListener('dblclick', () => (store.set('page', null), root.style.removeProperty('--page')));
    bar.addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      store.set('page', size(panel.clientWidth + (e.key === 'ArrowRight' ? 24 : -24)));
    });
  }
  function wire() {
    wireEdge();
    $('.skip').onclick = e => (e.preventDefault(), $('#panel').focus());
    A.split = !!store.get('split');
    $('#tabs').append(h('button', { id: 'b-split', 'aria-pressed': String(A.split), title: 'Show a chart next to the picture', onclick: () => beside(!A.split) }, icon('split'), h('span', {}, 'Side by Side')));
    const order = [...$('#menus').children].map(b => b.id.slice(2)).filter(m => MENUS[m]); // left to right, as on the bar
    for (const m of order) {
      const b = $('#m-' + m);
      b.onclick = () => (openMenu.from === b && !$('#menu').hidden ? closeMenu() : openMenu(b, MENUS[m]()));
      b.onpointerenter = () => openMenu.from && openMenu.from !== b && /^m-/.test(openMenu.from.id) && openMenu(b, MENUS[m]());
    }
    $('#m-all').onclick = e => (openMenu.from === e.currentTarget && !$('#menu').hidden ? closeMenu() : openMenu(e.currentTarget, [{ head: 'File' }, ...MENUS.file(), { head: 'Mesh' }, ...MENUS.mesh(), { head: 'View' }, ...MENUS.view(), { head: 'Parallel' }, ...MENUS.parallel(), { head: 'Help' }, ...MENUS.help(), { sep: 1 }, { label: 'Initialize', off: A.running || !A.geo, do: startOver }]));
    addEventListener('pointerdown', e => {
      if (!$('#menu').hidden && !$('#menu').contains(e.target) && !(openMenu.from && openMenu.from.contains(e.target))) closeMenu();
    });
    $('#menu').addEventListener('keydown', e => {
      const L = [...$('#menu').querySelectorAll('button:not(:disabled)')],
        i = L.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        L[(i + (e.key === 'ArrowDown' ? 1 : L.length - 1)) % L.length].focus();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        closeMenu(true);
      } else if (e.key === 'Tab') closeMenu();
      else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && openMenu.from && order.includes(openMenu.from.id.slice(2))) {
        const n = order[(order.indexOf(openMenu.from.id.slice(2)) + (e.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length];
        openMenu($('#m-' + n), MENUS[n]());
      }
    });
    $('#outline').addEventListener('keydown', e => {
      const n = e.target.closest('.node'),
        id = n && n.dataset.id;
      if (!id) return;
      const L = [...$$('#outline .node')],
        i = L.indexOf(n);
      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && n.hasAttribute('aria-expanded')) fold(id, e.key === 'ArrowRight');
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') (L[i + (e.key === 'ArrowDown' ? 1 : -1)] || n).focus();
      else return;
      e.preventDefault();
    });
    $('#b-search').onclick = openSearch;
    $('#k-search').textContent = cmdKey + 'K';
    $('#b-init').onclick = () => act(startOver());
    $('#b-run').onclick = () => calc();
    const n = $('#run-n');
    n.onchange = () => {
      const x = Math.round(+n.value);
      if (x > 0) set(transient() ? 'run.steps' : 'run.iter', x);
      else drawRunbar();
    };
    n.onkeydown = e => {
      if (e.key === 'Enter') {
        n.blur();
        act(run());
      }
    };
    $('#case-name').onchange = e => {
      A.name = e.target.value.trim() || 'Untitled';
      touched = true;
      drawRunbar();
      autosave();
    };
    $('#case-name').onkeydown = e => {
      if (e.key === 'Escape') e.target.value = A.name;
      if (e.key === 'Enter' || e.key === 'Escape') e.target.blur();
    };
    for (const t of ['graphics', 'residuals', 'monitors', 'plot']) $('#t-' + t).onclick = () => go(t);
    $('#tabs').addEventListener('keydown', e => {
      const o = ['graphics', 'residuals', 'monitors', 'plot'],
        i = o.indexOf(A.tab || 'graphics');
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') go(o[(i + (e.key === 'ArrowRight' ? 1 : 3)) % 4], true);
    });
    $('#b-outline').onclick = () => {
      const o = document.body.classList.toggle('drawer');
      $('#scrim').hidden = !o;
      $('#b-outline').setAttribute('aria-expanded', String(o));
      if (o) ($('#outline [aria-current]') || $('#outline .node')).focus();
    };
    $('#scrim').onclick = narrow;
    for (const b of $$('#phone button')) b.onclick = () => phoneTab(b.dataset.go);
    phoneTab('view');
    for (const d of ['#find', '#sheet']) $(d).addEventListener('click', e => e.target === $(d) && $(d).close());
    addEventListener('keydown', e => {
      const mod = e.ctrlKey || e.metaKey,
        typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '') && document.activeElement.type !== 'checkbox';
      if (mod && lower(e.key) === 'k') (e.preventDefault(), $('#find').open || openSearch());
      else if (mod && lower(e.key) === 's') (e.preventDefault(), act(saveCase(!!desk && e.shiftKey)));
      else if (mod && lower(e.key) === 'o') (e.preventDefault(), openAny());
      else if (mod && e.key === 'Enter') (e.preventDefault(), act(A.running ? stop() : run()));
      else if (mod && lower(e.key) === 'z' && !typing) (e.preventDefault(), step(!e.shiftKey));
      else if (mod && lower(e.key) === 'y' && !typing) (e.preventDefault(), step(false));
      else if (sk.on && !typing && !mod && !$('dialog[open]')) sk.key(e);
      else if (e.key === 'Escape') (narrow(), picking && ((picking = null), drawLegend()));
    });
    // files dropped anywhere
    addEventListener('dragover', e => e.dataTransfer && [...e.dataTransfer.types].includes('Files') && e.preventDefault());
    addEventListener('drop', e => {
      if (!e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault();
      act(desk ? desk.dropped(e.dataTransfer.files[0]) : openFile(e.dataTransfer.files[0]));
    });
    new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);
    addEventListener('resize', later(() => (placeLabels(), drawLegend()), 120));
    // the number of figures on the color scale follows its height
    let tall = 0;
    new ResizeObserver(() => {
      const now = $('#legend').clientHeight;
      if (now && now !== tall) ((tall = now), requestAnimationFrame(drawLegend));
    }).observe($('#legend'));
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => drawCharts());
  }
  async function findDesktop() {
    if (!(window.claude && window.claude.use)) return;
    try {
      const d = await window.claude.use('desktop');
      if (!d) return;
      if (d.app && d.app.dock) d.app.dock.setIcon(appIcon()).catch(() => {});
      if (d.fs || !d.install) return;
      const s = await d.install.state();
      if (s === 'available') install = { label: 'Install as an app…', do: async () => (await d.install.request()) === 'installed' && log('Rillwork is being installed as an app.', 'ok') };
      else if (s === 'installed' && d.install.open) install = { label: 'Open the installed app', do: () => d.install.open() };
    } catch (e) {
      /* not in the desktop app */
    }
  }
  // our water wheel on a square, for the installed app
  function appIcon() {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#0e5a5e';
    g.beginPath();
    g.roundRect(0, 0, 256, 256, 56);
    g.fill();
    g.strokeStyle = '#ffffff';
    g.fillStyle = '#ffffff';
    g.lineCap = 'round';
    g.translate(128, 108);
    g.lineWidth = 13;
    g.beginPath();
    g.arc(0, 0, 54, 0, 7);
    g.stroke();
    g.beginPath();
    g.arc(0, 0, 13, 0, 7);
    g.fill();
    for (let i = 0; i < 8; i++) {
      g.save();
      g.rotate((i * Math.PI) / 4);
      g.beginPath();
      g.moveTo(0, -20);
      g.lineTo(0, -80);
      g.moveTo(-15, -80);
      g.lineTo(15, -80);
      g.stroke();
      g.restore();
    }
    g.lineWidth = 15;
    g.strokeStyle = '#8fd8d4';
    g.beginPath();
    g.moveTo(-92, 104);
    for (let i = 0; i < 4; i++) g.quadraticCurveTo(-69 + i * 46, 104 + (i % 2 ? 22 : -22), -46 + i * 46, 104);
    g.stroke();
    return c.toDataURL('image/png');
  }
  async function start(saved) {
    wire();
    startConsole();
    let url;
    try {
      url = await load();
    } catch (e) {
      $('#status').textContent = e.message;
      $('#outline').replaceChildren();
      $('#panel').replaceChildren(h('p.issue', {}, e.message), h('button.btn', { onclick: () => location.reload() }, 'Try again'));
      return;
    }
    startViewer();
    go('graphics');
    new ResizeObserver(later(() => !sk.on && roomy() !== $('#panes').classList.contains('two') && go(A.tab), 60)).observe($('#stage'));
    try {
      await engine.start(url);
    } catch (e) {
      $('#status').textContent = e.message;
      $('#panel').replaceChildren(h('p.issue', {}, e.message));
      return;
    }
    saver.find();
    findDesktop();
    drawTools();
    for (const x of MR.pageExt || []) if (x.start) safe(() => x.start(app));
    if (desk) return desk.start({ A, trace, engine, app, act, log, toast, h, icon, clone, on, openSheet, openCase, openFile, openExample, examplesSheet, openAny, buildMesh, initCase, run, stop, step, caseState, pagesNow, select, drawPanel, drawRunbar, drawOutline, saveCase, saveFile, refresh, hear, busy, copyText, MENUS, groupItems, cmdKey, plural, fmt });
    // what this browser kept: the newest of the settings and, if they belong to them, the mesh and the results
    const had = saved && saved.setup ? {} : (await Promise.race([shelf.read().catch(() => ((shelf.off = true), {})), sleep(4000)])) || {},
      flat1 = store.get('last'),
      last = saved && saved.setup ? saved : [had.case, flat1].filter(q => q && q.setup && q.recipe).sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    if (last)
      try {
        const r = last.recipe,
          mine = k => (had[k] && had[k].key === last.key && last.key ? had[k] : null),
          mesh = mine('mesh'),
          res = mine('results'),
          file = r.import || r.stl;
        if (!mesh && (file || r.changed || !templateOf(r.template))) {
          log(`The case you had open used ${file ? 'the file ' + file : 'a mesh'}, which this browser could not keep. Read it again from the File menu; here is an example meanwhile.`, 'warn');
          toast(`${file || 'The mesh'} was not kept. Read the file again.`, 7000);
        } else {
          await openCase({ ...last, pages: last.pages || (had.case && had.case.pages), mesh: mesh ? mesh.mesh : undefined, results: res ? res.state : undefined, trace: res ? res.trace : undefined });
          A.meshKey = last.key || A.meshKey;
          if (mesh) shelf.mesh = A.meshKey;
          if (res) shelf.has = stamp();
          A.mine = !!(res && last.mine);
          if (last.clean === false) A.clean = '-';
          log(res ? 'This is the case you had open, with its results. Press Calculate to go on.' : last.solved ? 'This is the case you had open. Its results were not kept, so press Calculate to solve it again.' : 'This is the case you had open. Press Calculate to solve it, or choose File, Examples.', res || !last.solved ? 'info' : 'warn');
          if (last.solved && !res) toast('The settings are back, but the results were not kept.', 6000);
          return;
        }
      } catch (e) {
        log('Your last case could not be reopened: ' + e.message, 'err');
      }
    const first = MR.schema.examples[0];
    await act(openExample(first, { keepPanel: true }));
    if (!last) {
      log('This is a ready-made example, running live. Stop pauses it. File, Examples has more; Help, Guide shows how to set up your own.');
      toast('A ready-made example is running. For your own case, start with Help, Guide.', 9000);
    }
    drawPanel(false);
  }
  on('setup', () => undo.past.length && (touched = true));
  addEventListener('beforeunload', e => {
    if (atRisk()) (e.preventDefault(), (e.returnValue = ''));
  });
  addEventListener('pagehide', () => touched && !MR.desk && A.setup && A.recipe && store.set('last', light()));
  const hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(() => (A.setup && A.recipe && !A.recipe.import ? clone(caseState()) : {}));
  if (hot && hot.ready) hot.ready(start);
  else start((hot && hot.data) || {});
})();
