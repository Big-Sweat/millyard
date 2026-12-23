/* Parallel: which processors and graphics cards the solver uses, what is active now, and a speed test of this computer.
   Settings live in MR.parallel (see NATIVE.md); native.js and gpu.js act on them. On the web there is one core and no graphics
   card to solve with, and the page says so. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});

  /* ---------- in the engine ---------- */
  const has = f => {
    try {
      return MRHOST.require('fs').existsSync(MRHOST.addons + '/' + f);
    } catch (e) {
      return false;
    }
  };
  const look = async () => {
    const H = typeof MRHOST === 'object' && MRHOST;
    return {
      host: !!H,
      cores: H ? H.cores : (typeof navigator === 'object' && navigator.hardwareConcurrency) || 1,
      core: MR.core ? await MR.core.info() : null,
      gpu: MR.gpu ? await MR.gpu.info() : null,
      test: !!MR.speedTest,
      files: H ? { core: has('millrace-core.node'), gpu: has('millrace-gpu.node') } : null,
      want: MR.parallel || null,
    };
  };
  Object.assign((MR.commands = MR.commands || {}), {
    'parallel.info': look,
    async 'parallel.set'(ctx, o) {
      const P = (MR.parallel = Object.assign({ threads: 0, gpu: 'auto', devices: [] }, MR.parallel));
      if (o.threads !== undefined) {
        P.threads = Math.max(0, Math.round(+o.threads || 0));
        if (MR.core) await MR.core.setThreads(P.threads);
      }
      if (o.gpu !== undefined || o.devices !== undefined) {
        if (o.gpu !== undefined) P.gpu = o.gpu === 'off' ? 'off' : 'auto';
        if (o.devices !== undefined) P.devices = o.devices.slice();
        if (MR.gpu) {
          const all = (await MR.gpu.info()).devices.map(d => d.id);
          await MR.gpu.use(P.gpu === 'off' ? [] : P.devices.length ? all.filter(i => P.devices.map(String).includes(String(i))) : all);
        }
      }
      return look();
    },
    async 'parallel.test'(ctx, o = {}) {
      if (ctx.busy()) throw Error('Stop the calculation first. The speed test needs the whole computer.');
      if (!MR.speedTest) throw Error('This copy of Rillwork has no speed test.');
      return MR.speedTest(p => ctx.emit({ ev: 'speedtest', now: p }), o.stress ? { stress: true } : undefined);
    },
  });
  if (typeof document === 'undefined') return;

  /* ---------- on the page ---------- */
  const desk = MR.desk || null;
  let app = null,
    info = null, // the engine's last answer
    testing = null, // {text} while the test runs
    rows = null, // its last result, {at, rows}
    big = null, // the same for the stress test
    redraw = new Set(); // forms on screen
  const KEY = 'millrace.speedtest',
    KEY2 = 'millrace.stresstest';
  try {
    rows = JSON.parse(localStorage.getItem(KEY));
    big = JSON.parse(localStorage.getItem(KEY2));
  } catch (e) {
    /* none yet */
  }
  const h = (...a) => app.h(...a),
    many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`,
    gb = b => (b >= 2 ** 30 ? (b / 2 ** 30 >= 10 ? Math.round(b / 2 ** 30) : (b / 2 ** 30).toFixed(1)) + ' GB' : Math.round(b / 2 ** 20) + ' MB'),
    num = v => (!(v > 0) ? '–' : v >= 100 ? Math.round(v).toLocaleString('en-US') : String(+v.toPrecision(3)));
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter(Boolean)); // leave out what does not apply
  const table = (head, body) =>
    h(
      'div.table',
      {},
      h('table', {}, head ? h('thead', {}, h('tr', {}, ...head.map((t, i) => h(i ? 'th.n' : 'th', {}, t)))) : null, h('tbody', {}, ...body)),
    );
  const cards = () => (info && info.gpu && info.gpu.devices) || [],
    active = () => cards().filter(d => (info.gpu.active || []).map(String).includes(String(d.id)));
  async function refresh() {
    try {
      info = await app.call('parallel.info');
    } catch (e) {
      /* the engine is on its way */
    }
    for (const f of redraw) f();
  }
  async function set(o) {
    if (desk) await desk.parallel(o);
    try {
      info = await app.call('parallel.set', o);
    } catch (e) {
      app.toast(e.message);
    }
    for (const f of redraw) f();
    if (desk) desk.outline(); // it shows the number of threads and cards
  }
  const summary = () => {
    if (!info) return '';
    if (!info.core && !active().length) return '1 Core';
    const n = info.core ? info.core.threads : 1;
    return many(n, 'Thread') + (active().length ? ', ' + many(active().length, 'GPU') : '');
  };
  async function test(stress) {
    stress = stress === true;
    if (testing) return;
    if (app.running) return app.toast('Stop the calculation first. The speed test needs the whole computer.');
    testing = { text: 'Starting the test' };
    for (const f of redraw) f();
    try {
      const r = await app.call('parallel.test', { stress }),
        out = {
          at: Date.now(),
          rows: r.map(x => ({
            what: String(x.what),
            cells: +x.cells,
            msPerIteration: +x.msPerIteration,
            speedup: +x.speedup,
            estimated: !!x.estimated,
            skipped: !!x.skipped,
            memory: +x.memory || 0,
          })),
        };
      if (stress) big = out;
      else rows = out;
      localStorage.setItem(stress ? KEY2 : KEY, JSON.stringify(out));
    } catch (e) {
      app.log(e.message, 'err');
      app.toast(e.message);
    }
    testing = null;
    refresh();
  }

  /* the choices themselves; used by the Parallel page and by the start page of the desktop program */
  function form(box) {
    const draw = () => {
      if (box.contains(document.activeElement) && document.activeElement.type === 'text') return; // someone is typing
      if (!info) return box.replaceChildren(h('p.note', {}, 'Looking at this computer…'));
      const max = (info.core && info.core.max) || info.cores,
        now = info.core ? info.core.threads : 1,
        n = h('input.in', {
          type: 'text',
          inputmode: 'numeric',
          id: 'par-n',
          value: String(now),
          disabled: !info.core,
          'aria-label': 'Solver Threads',
          autocomplete: 'off',
        }),
        put = v => set({ threads: v >= max ? 0 : Math.max(1, v) });
      n.addEventListener('change', () => {
        const v = Math.round(+n.value);
        n.blur();
        if (v > 0) put(v);
        else draw();
      });
      n.addEventListener('keydown', e => e.key === 'Enter' && n.blur());
      const list = cards(),
        on = active().map(d => String(d.id));
      const tick = (d, yes) => {
        const ids = yes ? [...on, String(d.id)] : on.filter(i => i !== String(d.id)),
          all = ids.length === list.length;
        set(ids.length ? { gpu: 'auto', devices: all ? [] : list.map(q => q.id).filter(i => ids.includes(String(i))) } : { gpu: 'off', devices: [] });
      };
      fill(
        box,
        h(
          'div.row',
          {},
          h('label', { for: 'par-n' }, 'Solver Threads'),
          h(
            'div.ctl',
            {},
            n,
            h('span.unit', {}, 'of ' + max),
            info.core && now < max ? h('button.btn', { type: 'button', onclick: () => put(max) }, 'All') : null,
          ),
        ),
        info.core
          ? h(
              'p.note',
              {},
              now < max
                ? 'Fewer leave more of the computer free for other work. All of them is fastest.'
                : 'All of them. Fewer leave more of the computer free for other work.',
            )
          : h(
              'p.note',
              {},
              info.files && !info.files.core
                ? 'The part that solves on several cores is not in this copy of Rillwork, so it solves on one core.'
                : 'The part that solves on several cores could not be started on this computer, so Rillwork solves on one core.',
            ),
        h('h3', {}, 'Graphics Cards'),
        ...(list.length
          ? [
              h(
                'div.checks.tall',
                {},
                ...list.map(d =>
                  h(
                    'label',
                    {},
                    h('input', { type: 'checkbox', checked: on.includes(String(d.id)), onchange: e => tick(d, e.target.checked) }),
                    h('span', {}, d.name),
                    d.memory ? h('span.dim', {}, gb(d.memory)) : null,
                  ),
                ),
              ),
              h('p.note', {}, 'Larger cases are solved on the cards that are ticked. Small ones stay on the processor, which is quicker for them.'),
            ]
          : [
              h(
                'p.note',
                {},
                info.gpu
                  ? 'No graphics card that can solve was found. Its driver may be missing or out of date.'
                  : info.files && !info.files.gpu
                    ? 'The part that solves on graphics cards is not in this copy of Rillwork. The card still draws the picture.'
                    : 'Solving on graphics cards could not be started on this computer. The card still draws the picture.',
              ),
            ]),
      );
      const off = desk && desk.switchedOff();
      if (off) box.append(h('p.issue', {}, off.text), h('div.btns', {}, h('button.btn', { type: 'button', onclick: off.again }, 'Switch On Again')));
    };
    redraw.add(draw);
    draw();
    if (!info) refresh();
    return () => redraw.delete(draw);
  }

  const page = {
    id: 'parallel',
    panel: {
      group: 'solution',
      title: 'Parallel',
      alias: [
        'Processors',
        'Cores',
        'Threads',
        'GPU',
        'GPGPU',
        'Graphics Card',
        'Number of Processes',
        'Solver Processes',
        'Multi-Core',
        'Partition',
        'MPI',
        'Speed Test',
        'Benchmark',
        'Timer Usage',
        'CUDA',
        'OpenCL',
        'Performance',
      ],
    },
    status: summary,
    start(a) {
      app = a;
      if (desk) refresh();
      app.on('speedtest', m => {
        const p = m.now;
        testing = {
          text:
            typeof p === 'string'
              ? p
              : p && (p.text || p.what)
                ? String(p.text || p.what) + (p.total ? ` (${p.done + 1} of ${p.total})` : '')
                : p && p.part !== undefined
                  ? Math.round(100 * p.part) + '%'
                  : 'Measuring',
        };
        for (const f of redraw) f();
      });
    },
    mount(el, a) {
      app = a;
      if (!desk) {
        el.replaceChildren(
          h('p', {}, 'Rillwork in the browser solves on one processor core.'),
          h(
            'p',
            {},
            `Solving on ${(navigator.hardwareConcurrency || 1) > 1 ? `all ${navigator.hardwareConcurrency} processors of this computer` : 'several processors'} and on its graphics cards needs the desktop program for Windows or Mac. It opens the same case files.`,
          ),
        );
        return;
      }
      const box = h('div'),
        rest = h('div'),
        drop = form(box);
      const draw = () => {
        const on = active(),
          A = desk.about;
        fill(
          rest,
          h('h3', {}, 'Active Now'),
          table(
            null,
            [
              [
                'Computer',
                [
                  A.cpu
                    .replace(/\((R|TM|r|tm)\)/g, '')
                    .replace(/\s+/g, ' ')
                    .trim(),
                  many(A.cores, 'processor'),
                  gb(A.memory),
                ]
                  .filter(Boolean)
                  .join(', '),
              ],
              [
                'Processor',
                info && info.core
                  ? `${many(info.core.threads, 'thread')}, compiled code${info.core.isa ? ' (' + info.core.isa + ')' : ''}`
                  : '1 core, JavaScript',
              ],
              ['Graphics', on.length ? on.map(d => d.name).join(', ') : cards().length ? 'Not used for solving' : 'None that can solve'],
            ].map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))),
          ),
          h('h3', {}, 'Speed Test'),
          h(
            'p.note',
            {},
            'Times an iteration with one core, all cores and each graphics card, on cases of several sizes. The larger ones take a while. Close other programs for a fair result.',
          ),
          h(
            'div.btns',
            {},
            h('button.btn', { type: 'button', disabled: !!testing || !(info && info.test), onclick: () => test() }, testing ? 'Testing…' : 'Run Speed Test'),
            h('button.btn', { type: 'button', disabled: !!testing || !(info && info.test), onclick: () => test(true) }, 'Run Stress Test'),
            testing ? h('span.note', { role: 'status' }, testing.text) : null,
          ),
          info && !info.test
            ? h('p.note', {}, 'This copy of Rillwork does not have the speed test yet.')
            : null,
          rows && rows.rows.length
            ? table(
                ['Solved With', 'Cells', 'ms per Iteration', 'Speedup'],
                rows.rows.map(r =>
                  h(
                    'tr',
                    {},
                    h('td', {}, r.what),
                    h('td.n', {}, r.cells > 0 ? r.cells.toLocaleString('en-US') : '–'),
                    h('td.n', {}, (r.estimated ? '≈ ' : '') + num(r.msPerIteration)),
                    h('td.n', {}, r.speedup > 0 ? (r.estimated ? '≈ ' : '') + num(r.speedup) + '×' : '–'),
                  ),
                ),
              )
            : null,
          rows && rows.rows.length
            ? h(
                'p.note',
                {},
                `Measured on ${new Date(rows.at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })} on this computer. Speedup is against one core in JavaScript.${rows.rows.some(r => r.estimated) ? ' ≈ is worked out from the smaller cases, not timed.' : ''}`,
              )
            : null,
          h('h3', {}, 'Stress Test'),
          h(
            'p.note',
            {},
            'Finds out how large a mesh this computer can take: 1, 2, 4, 6 and 8 million cells on all cores and on each graphics card, stopping before memory runs out. Save your work and close other programs first. It can take several minutes.',
          ),
          big && big.rows.length
            ? table(
                ['Solved With', 'Cells', 's per Iteration', 'Memory'],
                big.rows.map(r =>
                  h(
                    'tr',
                    {},
                    h('td', {}, r.what),
                    h('td.n', {}, r.cells > 0 ? r.cells.toLocaleString('en-US') : '–'),
                    h('td.n', {}, r.skipped ? '–' : num(r.msPerIteration / 1000)),
                    h('td.n', {}, r.memory ? gb(r.memory) : '–'),
                  ),
                ),
              )
            : null,
          big && big.rows.length ? h('p.note', {}, `Measured on ${new Date(big.at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}: air in a duct, SST, steady. A complex shape needs somewhat more memory for each cell.`) : null,
        );
      };
      redraw.add(draw);
      page.unmount = () => (drop(), redraw.delete(draw));
      el.replaceChildren(box, rest);
      draw();
      refresh();
    },
  };
  (MR.pageExt = MR.pageExt || []).push(page);
  MR.parallelForm = (a, box) => ((app = a), form(box));
  MR.parallelRefresh = () => app && desk && refresh();
  MR.parallelNow = () => info;
  MR.parallelMenu = a => {
    app = app || a;
    const go = () => app.select('ext:parallel');
    return [
      { label: 'Processors and Graphics Cards…', hint: summary(), do: go },
      ...(desk
        ? [
            cards().length
              ? {
                  label: 'Solve on Graphics Cards',
                  check: active().length > 0,
                  do: () => set(active().length ? { gpu: 'off', devices: [] } : { gpu: 'auto', devices: [] }),
                }
              : null,
            { sep: 1 },
            { label: 'Run Speed Test', off: !!testing || app.running || !(info && info.test), do: () => (go(), test()) },
            { label: 'Run Stress Test', off: !!testing || app.running || !(info && info.test), do: () => (go(), test(true)) },
          ]
        : []),
    ];
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
