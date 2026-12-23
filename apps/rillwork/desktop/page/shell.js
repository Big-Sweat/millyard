/* The page's side of the desktop program; loaded before app.js, only in the installed version.
   app.js asks MR.desk wherever a browser and a desktop program differ: the engine's process, files, autosave, closing, menus. */
(function () {
  'use strict';
  const host = window.millraceHost;
  if (!host) return;
  const MR = (globalThis.MR = globalThis.MR || {}),
    about = host.about,
    MAC = about.os === 'darwin';
  document.documentElement.classList.add('desk', MAC ? 'mac' : about.os === 'win32' ? 'win' : 'linux');

  let X = null, // what app.js hands over at the start: its state A and the functions used below
    prefs = {},
    list = [], // the engine's files, in order
    worker = null,
    file = null, // the case file that Save writes to, {name}
    source = 0, // the number of the file on screen, case or mesh
    recents = [];
  let hear = null;
  const early = [];
  host.on((what, d) => (what === 'engine-gone' ? gone(d) : hear ? hear(what, d) : early.push([what, d])));
  const act = p => X.act(p),
    h = (...a) => X.h(...a),
    plainTime = t => {
      const d = new Date(t),
        today = new Date().toDateString() === d.toDateString();
      return (
        (today ? 'today' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' })) +
        ' at ' +
        d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      );
    };

  /* ---------- the engine, in a process of its own ---------- */
  // files left out since a crash, with the day it happened: {files: ['gpu.js'], at}
  const off = () => (prefs.parallel && prefs.parallel.note && JSON.parse(prefs.parallel.note)) || null;
  addEventListener('message', e => {
    if (e.source !== window || e.data !== 'millrace-engine-port' || !worker) return;
    const w = worker;
    w.port = e.ports[0];
    w.port.onmessage = m => w === worker && w.onmessage && w.onmessage(m);
    for (const m of w.queue.splice(0)) w.port.postMessage(m);
  });
  function engine(files) {
    list = files;
    const w = (worker = {
      port: null,
      queue: [],
      ready: false,
      onmessage: null,
      onerror: null,
      postMessage: m => (w.port ? w.port.postMessage(m) : w.queue.push(m)),
      terminate: () => host.engine.stop(),
    });
    host.settings.get().then(p => {
      prefs = p;
      host.engine.start({ list, without: (off() || { files: [] }).files });
    });
    return w;
  }
  // start it anew and put the case back: from the autosave where that has results, else from what is set up on the page
  async function revive() {
    const { A } = X,
      left = await host.auto.left();
    await X.engine.start(list);
    down = false;
    applied();
    if (left.own && dirty) {
      const r = await host.auto.take(left.own);
      await X.openCase(JSON.parse(r.head), A.name);
    } else if (file || !A.recipe.template) await take(await host.file.open(source));
    else await X.openCase(X.caseState(), A.name);
    if (MR.parallelRefresh) MR.parallelRefresh();
    look();
  }
  const applied = () => prefs.parallel && X.app.call('parallel.set', prefs.parallel).catch(() => 0);

  const PIECE = { gpu: 'the part that solves on the graphics card', core: 'the part that solves on all processor cores' };
  // it stopped before the page was up: say so in plain page elements and offer to start without the pieces in compiled code
  function neverStarted(d) {
    const el = (t, x, fn) => Object.assign(document.createElement(t), { textContent: x, ...(fn ? { className: 'btn', onclick: fn } : {}) }),
      go = files => async () => (
        await host.settings.set({ parallel: { ...prefs.parallel, note: files ? JSON.stringify({ files, at: Date.now() }) : '' } }), location.reload()
      ),
      box = document.createElement('div');
    box.className = 'btns';
    box.append(
      el('button', 'Start Without the Graphics Card', go(['gpu.js'])),
      el('button', 'Start With One Core Only', go(['native.js', 'gpu.js'])),
      el('button', 'Try Again', go(null)),
    );
    document
      .querySelector('#panel')
      .replaceChildren(
        el('p', `The solver stopped while it was starting${PIECE[d.piece] ? ', in ' + PIECE[d.piece] : ''}. Error code ${d.code}.`),
        box,
      );
    document.querySelector('#status').textContent = 'The solver did not start.';
  }
  function gone(d) {
    if (!X) return neverStarted(d);
    down = true;
    const { A } = X,
      was = A.running,
      waiting = [...X.engine.wait.values()];
    X.engine.wait.clear();
    X.engine.w = null; // requests from here on are refused at once instead of waiting for an answer that never comes
    for (const p of waiting) p[1](Error('The solver stopped unexpectedly.'));
    if (was) X.hear({ ev: 'done', why: 'error', error: 'The solver stopped unexpectedly.', n: A.runDone, total: A.runTotal });
    look();
    const sent = (MR.parallelNow && MR.parallelNow()) || {},
      without = (off() || { files: [] }).files,
      gpuOn = sent.gpu && !without.includes('gpu.js'),
      coreOn = sent.core && !without.includes('native.js'),
      piece = d.piece === 'gpu' && !gpuOn && coreOn ? 'core' : d.piece || (gpuOn && was ? 'gpu' : coreOn && was ? 'core' : '');
    const go = files => {
      sheet.close();
      return act(
        (async () => {
          if (files) {
            prefs.parallel = { ...prefs.parallel, note: JSON.stringify({ files, at: Date.now() }) };
            await host.settings.set({ parallel: prefs.parallel });
          }
          await revive();
          X.log(
            files
              ? 'Solving again, without ' + (files.includes('native.js') ? 'compiled code: on one core, in JavaScript.' : 'the graphics card.')
              : 'The solver is running again.',
            'ok',
          );
        })(),
      );
    };
    const noGpu = { text: 'Continue Without the Graphics Card', files: ['gpu.js'] },
      noCore = { text: 'Continue With One Core Only', files: ['native.js', 'gpu.js'] },
      again = { text: 'Try Again as Before', files: null },
      ways = piece === 'gpu' ? [noGpu, again] : piece === 'core' ? [noCore, again] : [again, ...(gpuOn ? [noGpu] : []), ...(coreOn ? [noCore] : [])],
      sheet = X.openSheet(
        'The Solver Stopped Unexpectedly',
        [
          h(
            'p',
            {},
            piece && PIECE[piece] ? `It happened in ${PIECE[piece]}${d.driver ? ` (its driver, ${d.driver})` : ''}.` : 'What caused it is not known.',
            ' Your case is safe: the settings are as you left them',
            A.solved || was ? ', and the results come back from the last autosave.' : '.',
          ),
          h('div.btns', {}, ...ways.map((w, i) => h('button.btn' + (i ? '' : '.main'), { onclick: () => go(w.files) }, w.text))),
          h(
            'p.note',
            {},
            `Error code ${d.code}${d.failed ? ' in ' + d.failed : ''}. `,
            h('button.btn', { onclick: () => host.logs() }, 'Show the Log File'),
          ),
        ],
        { small: true },
      ).closest('dialog');
  }

  /* ---------- has anything changed since the case was opened or saved? ---------- */
  let clean = null, // null until the first case is up
    ran = false, // the person started a run, so the results are theirs
    dirty = false,
    mesh = Date.now(), // a new number for each mesh, so the autosave writes a large one only once
    kept = { head: '', mesh: 0, iter: -1, at: 0, took: 0 };
  const sign = () => {
    const { A } = X,
      v = A.view;
    return JSON.stringify([A.name, A.recipe, A.setup, v.planes, v.rakes, v.points, v.custom, X.pagesNow()]);
  };
  function look(ended) {
    const { A } = X;
    if (!A.setup) return;
    dirty = clean !== null && (ran || sign() !== clean);
    document.body.classList.toggle('unsaved', dirty);
    host.state({ dirty, running: A.running, done: A.runDone, total: A.runTotal, name: file ? file.name : A.name, ended });
    menuSoon();
  }
  // the case on screen is now the same as on the disk (or a fresh example)
  function settled() {
    clean = sign();
    ran = false;
    kept = { head: '', mesh: 0, iter: -1, at: 0, took: 0 };
    host.auto.clear();
    look();
  }

  /* ---------- autosave ---------- */
  const ownMesh = () => !!(X.A.recipe.import || X.A.recipe.stl || X.A.recipe.changed); // cannot be built again from its recipe
  function head() {
    const o = X.caseState(),
      p = X.pagesNow();
    if (p.length) o.pages = Object.fromEntries(p);
    return o;
  }
  const trace = () => ({ x: X.trace.x, t: X.trace.t, res: X.trace.res, mon: X.trace.mon });
  let keeping = null,
    down = false; // the solver has stopped and is not back yet
  async function keep(results) {
    const { A } = X;
    if (!A.setup || !A.recipe || down || !dirty) return;
    if (keeping) return (keeping.more = keeping.more || results);
    // results that are not in the folder yet go in with the next change of any kind; during a run they wait for their turn
    results = A.solved && (kept.iter !== A.iter || kept.mesh !== mesh) && (results || !A.running);
    const text = JSON.stringify(head()),
      own = ownMesh();
    if (!results && text === kept.head && kept.mesh === mesh) return;
    const t0 = performance.now(),
      job = (keeping = {}),
      iter = A.iter,
      m = mesh;
    try {
      await host.auto.keep({
        head: text,
        name: A.name,
        mesh: own,
        meshKey: m,
        state: !!results,
        results: !!A.solved && (results || (kept.iter > 0 && kept.mesh === m)),
        trace: results ? JSON.stringify(trace()) : '',
        iter: results ? iter : Math.max(0, kept.iter),
      });
      kept = {
        head: text,
        mesh: m,
        iter: results ? iter : A.solved ? kept.iter : -1,
        at: results ? Date.now() : kept.at,
        took: results ? performance.now() - t0 : kept.took,
      };
    } catch (e) {
      if (!keep.told) X.log('The autosave could not be written: ' + e.message, 'warn');
      keep.told = true;
    }
    keeping = null;
    if (job.more) keep(true);
  }
  // results of short runs that follow each other closely, as in a study, wait their turn
  let later = 0;
  const keepResults = () => {
    clearTimeout(later);
    later = setTimeout(() => keep(true), Math.max(200, Math.min(60000, kept.at + 20 * kept.took - Date.now())));
  };
  setInterval(() => X && X.A.running && Date.now() - Math.max(kept.at, X.runAt || 0) > (prefs.autosave || 5) * 60000 && keep(true), 5000);

  /* ---------- opening and saving ---------- */
  // before something else takes the place of the case on screen
  async function leave() {
    if (!X || !dirty) return true;
    const say = await host.leave();
    return say === 'drop' || (say === 'save' && !!(await X.saveCase()));
  }
  async function take(r) {
    if (!r) return false;
    if (r.kind === 'case') await X.openCase(JSON.parse(r.head), r.name);
    else {
      // a CAD part goes to the page that prepares one
      const f = new File([r.data], r.name),
        cad = /\.(step|stp|iges|igs|brep)$/i.exec(r.name);
      await (cad && MR.openers && MR.openers[cad[1].toLowerCase()] ? MR.openers[cad[1].toLowerCase()](f) : X.openFile(f));
    }
    const t = await host.file.taken(r.id);
    file = t && t.saves ? { name: t.name } : null;
    source = r.id;
    settled();
    again();
    return true;
  }
  const again = async () => {
    recents = (await host.recent.list()).filter(r => r.there);
    menuSoon();
  };
  const busily = async (text, fn) => {
    X.busy(text);
    try {
      return await fn();
    } finally {
      X.busy('');
    }
  };
  // a case that arrives from the file manager or by dropping it answers what the start page asks
  const pastStart = () => X.$sheet.open && X.$sheet.querySelector('.start') && X.$sheet.close();
  const openById = async id => (pastStart(), await leave()) && take(await busily('Reading the file…', () => host.file.open(id)));
  async function save(as) {
    const { A } = X,
      o = head();
    if (A.solved) o.trace = trace();
    const r = await busily(
      'Writing the case…',
      () => host.file.save({ head: JSON.stringify(o), mesh: ownMesh() || !!A.slow, state: A.solved, as, name: A.name }), // a mesh that took a while goes into the file, so that it opens in seconds
    );
    if (!r) return false;
    if (r.title) {
      A.name = r.title;
      X.drawRunbar();
    }
    file = { name: r.name };
    source = r.id;
    settled();
    again();
    X.log(`Saved ${r.name}.`, 'ok');
    X.toast(`Saved ${r.name}.`, 2500);
    return true;
  }
  const PART = 32 * 2 ** 20;
  async function write(name, data) {
    const b = data instanceof Blob ? data : new Blob([data]),
      t = await host.file.write(name);
    if (!t) return false;
    let good = false;
    try {
      for (let i = 0; i < b.size; i += PART) await host.file.part(t.id, new Uint8Array(await b.slice(i, i + PART).arrayBuffer()));
      good = true;
    } finally {
      await host.file.end(t.id, good);
    }
    X.log(`Saved ${t.name}.`, 'ok');
    X.toast(`Saved ${t.name}.`, 2500);
    return true;
  }
  async function exportTo(id, x, name) {
    const r = await host.file.export({ id, options: {}, name, label: x.label }).finally(() => X.busy(''));
    if (!r) return false;
    X.log(`Saved ${r.name}.`, 'ok');
    X.toast(`Saved ${r.name}.`, 2500);
    return true;
  }

  /* ---------- pages of the program itself ---------- */
  const tick = (label, on, fn) =>
    h('label', {}, h('input', { type: 'checkbox', checked: on, onchange: e => fn(e.target.checked) }), h('span', {}, label));
  const pref = o => ((prefs = { ...prefs, ...o }), host.settings.set(o));
  function startPage() {
    const par = h('div'),
      shut = () => X.$sheet.close(),
      go = fn => () => (shut(), act(Promise.resolve().then(fn))),
      drop = MR.parallelForm(X.app, par);
    X.$sheet = X.openSheet('Rillwork', [
      h(
        'div.start',
        {},
        h(
          'section',
          {},
          h('h3', {}, 'Open'),
          h(
            'div.btns',
            {},
            h('button.btn.main', { onclick: go(() => ask('case')) }, 'Read Case or Mesh…'),
            h('button.btn', { onclick: go(X.examplesSheet) }, 'Examples…'),
            h('button.btn', { onclick: go(() => X.select('mesh', { focus: '#template' })) }, 'New From a Shape'),
          ),
          h('h3', {}, 'Recent'),
          recents.length
            ? h(
                'div.recent',
                {},
                ...recents
                  .slice(0, 7)
                  .map(r => h('button', { onclick: go(() => openById(r.id)), title: r.folder }, h('b', {}, r.name), h('small', {}, r.folder))),
              )
            : h('p.note', {}, 'Cases and meshes you open or save are listed here.'),
        ),
        h('section', {}, h('h3', {}, 'Processors'), par),
      ),
      h(
        'div.checks',
        {},
        tick('Show this page when Rillwork starts', prefs.startSheet !== false, v => pref({ startSheet: v })),
      ),
    ]).closest('dialog');
    X.$sheet.addEventListener('close', drop, { once: true });
  }
  function settingsPage() {
    const n = h('input.in', {
      type: 'text',
      inputmode: 'numeric',
      value: String(prefs.autosave || 5),
      'aria-label': 'Autosave during a run, every',
      onchange: e => pref({ autosave: Math.min(120, Math.max(1, Math.round(+e.target.value) || 5)) }),
    });
    X.openSheet(
      'Settings',
      [
        h(
          'div.checks',
          {},
          tick('Show the start page when Rillwork starts', prefs.startSheet !== false, v => pref({ startSheet: v })),
          tick('Tell me when a calculation ends while I use another program', prefs.notify !== false, v => pref({ notify: v })),
        ),
        h('div.row', {}, h('span.lab', {}, 'Autosave During a Run'), h('div.ctl', {}, n, h('span.unit', {}, 'minutes'))),
        h(
          'p.note',
          {},
          'Settings are kept as you change them, and results at the end of every run. If Rillwork or the computer stops, it offers them the next time it starts.',
        ),
        h(
          'div.btns',
          {},
          h('button.btn', { onclick: e => (e.target.closest('dialog').close(), X.select('ext:parallel')) }, 'Processors and Graphics Cards…'),
        ),
      ],
      { small: true },
    );
  }
  function aboutPage() {
    X.openSheet(
      'About Rillwork',
      [
        h('p', {}, `Version ${about.version}${about.build ? ' (' + about.build + ')' : ''}${about.built ? ', built on ' + about.built : ''}`),
        h(
          'p.note',
          {},
          `${{ win32: 'Windows', darwin: 'Mac', linux: 'Linux' }[about.os] || about.os}, ${{ arm64: MAC ? 'Apple silicon' : 'Arm', x64: MAC ? 'Intel' : 'x64' }[about.arch] || about.arch}${about.portable ? ', portable copy' : ''}. It works without the internet and sends nothing.`,
        ),
        h('p.note', {}, 'Built with Electron, Open CASCADE Technology (through occt-import-js), Delaunator, Barlow and IBM Plex Mono.'),
        h(
          'div.btns',
          {},
          h('button.btn', { onclick: () => host.licenses() }, 'Licenses'),
          h('button.btn', { onclick: () => host.logs() }, 'Show the Log File'),
        ),
      ],
      { small: true },
    );
  }
  function recoverPage(left) {
    const box = h('div');
    const draw = () => {
      if (!left.length) return box.closest('dialog').close();
      box.replaceChildren(
        ...left.map(r =>
          h(
            'div.item',
            {},
            h(
              'span.t',
              {},
              r.name,
              h(
                'small',
                {},
                `Autosaved ${plainTime(r.at)}${r.results && r.iter ? `, with ${r.iter.toLocaleString('en-US')} iterations` : ''}${r.file ? `, from ${r.file}` : ''}`,
              ),
            ),
            h('button.btn.main', { onclick: () => (box.closest('dialog').close(), act(recover(r.id))) }, 'Recover'),
            h('button.btn', { onclick: () => act(host.auto.drop(r.id).then(() => ((left = left.filter(q => q !== r)), draw()))) }, 'Discard'),
          ),
        ),
      );
    };
    X.openSheet(
      'Recover Unsaved Work',
      [h('p', {}, 'Rillwork did not close properly the last time. This was open then:'), box, h('p.note', {}, 'Close this window to decide later.')],
      { small: true },
    );
    draw();
  }
  async function recover(id, own) {
    const r = await busily('Reading the autosave…', () => host.auto.take(id));
    await X.openCase(JSON.parse(r.head), r.name);
    file = r.file ? { name: r.file } : null;
    source = 0;
    clean = '';
    ran = true; // not on the disk yet, as far as the person is concerned
    look();
    await keep(true);
    if (!own) await host.auto.drop(id);
    X.log(`Recovered ${r.name}. Save it to keep it.`, 'ok');
  }

  /* ---------- menus ---------- */
  const menu = {
    recent: () => (recents.length ? [{ head: 'Recent' }, ...recents.slice(0, 6).map(r => ({ label: r.name, do: () => openById(r.id) }))] : []),
    file: () => [
      { sep: 1 },
      { label: 'Start Page…', do: startPage },
      ...(MAC
        ? []
        : [
            { label: 'Settings…', do: settingsPage },
            { label: 'About Rillwork', do: aboutPage },
            { sep: 1 },
            { label: 'Exit', hint: 'Alt F4', do: () => host.close() },
          ]),
    ],
    view: () =>
      MAC
        ? []
        : [
            { sep: 1 },
            { label: 'Larger Text', hint: 'Ctrl +', do: () => host.view('in') },
            { label: 'Smaller Text', hint: 'Ctrl -', do: () => host.view('out') },
            { label: 'Normal Size', hint: 'Ctrl 0', do: () => host.view('reset') },
            { label: 'Full Screen', hint: 'F11', do: () => host.view('full') },
          ],
  };
  // on a Mac the page's menus go to the menu bar; it is sent again whenever something in it has changed
  let acts = new Map(),
    sent = '',
    soon = 0;
  function menus() {
    if (!MAC || !X || !X.A.setup) return;
    const next = new Map();
    let n = 0;
    const key = k =>
        k && k.startsWith(X.cmdKey) ? (/Shift/.test(k) ? 'Shift+' : '') + 'Cmd+' + k.slice(X.cmdKey.length).replace(/Shift\s*/, '') : undefined,
      items = L =>
        L.filter(Boolean)
          .filter(i => !/^(Undo|Redo)$/.test(i.label || ''))
          .map(i =>
            i.sep
              ? { sep: 1 }
              : i.head
                ? { id: 0, label: i.head, off: true }
                : (next.set(++n, i.do), { id: n, label: i.label, key: key(i.hint), check: i.check, off: !!i.off }),
          ),
      tidy = L => L.filter((i, k) => !i.sep || (k && k < L.length - 1 && !L[k - 1].sep));
    const M = Object.entries({
        file: 'File',
        mesh: 'Mesh',
        setup: 'Setup',
        solution: 'Solution',
        results: 'Results',
        view: 'View',
        parallel: 'Parallel',
      }).map(([id, label]) => ({ id, label, items: tidy(items(X.MENUS[id]())) })),
      text = JSON.stringify(M);
    acts = next;
    if (text !== sent) host.menu(M);
    sent = text;
  }
  const menuSoon = () => MAC && (clearTimeout(soon), (soon = setTimeout(menus, 250)));
  if (MAC) setInterval(menus, 2000);
  const typing = () => /^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '') && document.activeElement.type !== 'checkbox';
  const COMMANDS = {
    about: aboutPage,
    settings: settingsPage,
    undo: () => (typing() ? document.execCommand('undo') : X.step(true)),
    redo: () => (typing() ? document.execCommand('redo') : X.step(false)),
  };

  /* ---------- the start ---------- */
  async function start(x) {
    X = x;
    const { app, A } = X,
      name = document.querySelector('#case-name');
    name.after(X.h('i', { id: 'unsaved', title: 'Not saved yet', role: 'img', 'aria-label': 'Not saved yet' }));
    prefs = await host.settings.get();
    host.file.reads(Object.keys(MR.importers || {}));
    app.on('mesh', () => (mesh++, look()));
    app.on('setup', () => look());
    app.on('progress', () => {
      const t = performance.now();
      if (t - (look.at || 0) > 400) (look.at = t), look();
    });
    app.on('done', m => {
      const study = MR.study && MR.study.running,
        secs = (performance.now() - (A.runStart || 0)) / 1000,
        what = m.transient ? X.plural(m.n, 'time step') : X.plural(m.n, 'iteration');
      look(
        study || m.why === 'stopped' || secs < 8
          ? null
          : {
              title: { converged: 'Solution converged', error: 'The calculation stopped with an error' }[m.why] || 'Calculation complete',
              text: m.why === 'error' ? m.error : `${A.name}: ${what} in ${secs < 100 ? X.fmt(secs, 2) + ' s' : Math.round(secs / 60) + ' min'}`,
            },
      );
      if (A.solved) keepResults();
    });
    hear = (what, d) => {
      if (what === 'open') act(openById(d.id));
      else if (what === 'menu') {
        const fn = COMMANDS[d] || acts.get(d);
        if (fn) act(Promise.resolve().then(fn));
      } else if (what === 'writing') X.busy('Writing ' + d + '…');
      else if (what === 'save-and-close')
        act(
          X.saveCase().then(
            ok => host.saved(!!ok),
            e => {
              host.saved(false);
              throw e;
            },
          ),
        );
    };
    for (const m of early.splice(0)) hear(...m);
    applied();
    const { open: want, reloaded } = await host.ready(),
      left = await host.auto.left(),
      first = () => X.openExample(MR.schema.examples[0], { keepPanel: true, still: !!prefs.seen });
    await again();
    try {
      if (left.own && reloaded) {
        await recover(left.own, true);
        X.openSheet(
          'The Window Was Loaded Again',
          [h('p', {}, 'The part of Rillwork that draws the window stopped unexpectedly. Your work is back from the last autosave.')],
          { small: true },
        );
        return;
      }
      if (want) {
        await take(await host.file.open(want.id));
        X.drawPanel(false);
        return left.list.length ? recoverPage(left.list) : undefined;
      }
    } catch (e) {
      X.log(e.message, 'err');
      X.toast(e.message, 7000);
    }
    await act(first());
    X.drawPanel(false);
    host.settings.set({ seen: true });
    if (left.list.length) recoverPage(left.list);
    else if (!want && prefs.startSheet !== false) startPage();
  }

  const ask = async kind => (await leave()) && take(await host.file.ask(kind));
  MR.desk = {
    about,
    engine,
    script: f =>
      new Promise((ok, no) => {
        const s = document.createElement('script');
        s.src = f;
        s.onload = ok;
        s.onerror = () => no(Error('A part of the program (' + f + ') is missing. Install Rillwork again.'));
        document.head.append(s);
      }),
    start,
    ask,
    dropped: async f => {
      pastStart();
      if (!(await leave())) return;
      const r = await busily('Reading ' + f.name + '…', () => host.file.dropped(f));
      return r ? take(r) : X.openFile(f);
    },
    leave,
    save,
    write,
    export: exportTo,
    changed: () => (look(), keep(false)),
    fresh: () => {
      file = null;
      source = 0;
      host.file.taken(null);
      settled();
    },
    mine: () => {
      ran = true;
      X.runAt = Date.now();
      look();
    },
    menu,
    outline: () => X && X.A.setup && X.drawOutline(),
    parallel: o => {
      prefs.parallel = { ...prefs.parallel, ...o };
      return host.settings.set({ parallel: prefs.parallel });
    },
    // the Parallel page says so when a crash switched something off, and switches it on again
    switchedOff() {
      const o = off();
      return (
        o && {
          text: `${o.files.includes('native.js') ? 'Solving on several cores and on graphics cards' : 'Solving on graphics cards'} was switched off after a crash on ${new Date(o.at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}.`,
          again: () =>
            act(
              (async () => {
                if (X.A.running) await X.stop();
                prefs.parallel = { ...prefs.parallel, note: '' };
                await host.settings.set({ parallel: prefs.parallel });
                if (X.A.solved) {
                  dirty = true;
                  await keep(true);
                }
                await revive();
              })(),
            ),
        }
      );
    },
  };
})();
