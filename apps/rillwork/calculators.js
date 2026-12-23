/* Rillwork calculators: first cell height, inlet turbulence, dimensionless numbers and the viscosity curve.
   Page add-on (DOM lives here); the formulas are plain functions in models.js. */
(function () {
  'use strict';
  const MR = (globalThis.MR = globalThis.MR || {});
  const el = (tag, props, ...kids) => {
    const e = document.createElement(tag);
    for (const k in props || {})
      k === 'class' ? (e.className = props[k]) : k.startsWith('on') ? e.addEventListener(k.slice(2), props[k]) : e.setAttribute(k, props[k]);
    if (MR.named) kids = MR.named(tag, kids, props);
    e.append(...kids.filter(k => k !== null && k !== undefined && k !== false));
    return e;
  };
  // a value with its unit, in whatever units the app is set to
  const show = (v, unit) => {
    if (!isFinite(v)) return '–';
    if (MR.units && MR.units.show && unit) {
      const r = MR.units.show(v, unit);
      if (r && r.text !== undefined) return r.text + ' ' + r.unit;
    }
    const a = Math.abs(v),
      t = v === 0 ? '0' : a >= 1e5 || a < 1e-3 ? v.toExponential(3).replace('e', ' × 10^').replace('^+', '^') : String(+v.toPrecision(4));
    return unit ? t + ' ' + unit : t;
  };
  const parse = (text, unit) => {
    const v = MR.units && MR.units.parse && unit ? MR.units.parse(text, unit) : +text;
    return v === null || !isFinite(v) ? NaN : v;
  };
  const table = rows =>
    el(
      'div',
      { class: 'table' },
      el(
        'table',
        {},
        el(
          'tbody',
          {},
          ...rows.map(([a, b, note]) =>
            el(
              'tr',
              {},
              el('td', {}, a, note ? el('small', { class: 'note', style: 'display:block;margin:0' }, note) : null),
              el('td', { class: 'n' }, b),
            ),
          ),
        ),
      ),
    );

  let keep = null; // what was typed stays while the page is open
  function mount(box, app) {
    const s = app.setup,
      M = s.material,
      T = 300,
      rho = () => MR.property(M, 'rho', T) || M.rho,
      mu = () => MR.property(M, 'mu', T) || M.mu;
    const inlet = Object.values(s.bc || {}).find(b => b.type === 'velocity-inlet'),
      U0 = inlet && isFinite(+inlet.U) ? Math.abs(+inlet.U) : +s.ref.U || 1;
    const v = (keep = keep || { U: U0, L: +s.ref.L || 1, y: 1, kind: 'plate', g: 1.2, TI: 5, by: 'Dh', size: 0.1 });
    let n = 0;
    const field = (label, key, unit, help) => {
      const id = 'calc-' + key + n++,
        i = el('input', {
          class: 'in',
          id,
          inputmode: 'decimal',
          value: unit && MR.units && MR.units.show ? MR.units.show(v[key], unit).text : v[key],
          oninput: () => {
            const q = parse(i.value, unit);
            i.setAttribute('aria-invalid', String(!(q > 0)));
            if (q > 0) {
              v[key] = q;
              refresh();
            }
          },
        });
      const u = unit && MR.units && MR.units.show ? MR.units.show(1, unit).unit : unit;
      return el(
        'div',
        { class: 'row' },
        el('label', { for: id }, label),
        el('div', { class: 'ctl' }, i, u ? el('span', { class: 'unit' }, u) : null),
        help ? el('div', { class: 'help' }, help) : null,
      );
    };
    const choose = (label, key, options) => {
      const id = 'calc-' + key + n++,
        c = el(
          'select',
          {
            class: 'in',
            id,
            onchange: () => {
              v[key] = c.value;
              draw();
            },
          },
          ...options.map(([a, b]) => el('option', { value: a }, b)),
        );
      c.value = v[key];
      return el('div', { class: 'row' }, el('label', { for: id }, label), el('div', { class: 'ctl' }, c));
    };
    const out = { layer: el('div'), inlet: el('div'), nums: el('div'), curve: el('div', { style: 'min-height:200px' }) };

    // the wall-layer setting of the current geometry, if it has one
    const layerUnit = () => {
      const r = app.recipe || {},
        t = (MR.templates || []).find(t => t.id === r.template),
        p = t && t.params.find(p => p.k === 'first');
      if (!p) return null;
      const q = { ...Object.fromEntries(t.params.map(p => [p.k, p.val])), ...r.params },
        size = p.unit === 'sizes' ? +q.D : p.unit === 'chords' ? +q.c : 1;
      return { r, t, size: size > 0 ? size : 1, layers: t.params.some(p => p.k === 'nl') };
    };
    function refresh() {
      let c;
      try {
        c = MR.firstLayer({ U: v.U, L: v.L, rho: rho(), mu: mu(), yplus: v.y, kind: v.kind, growth: v.g });
        out.layer.replaceChildren(
          table([
            ['Height of the first cell', show(c.first, 'm'), 'wall to the top of the cell'],
            [v.kind === 'plate' ? 'Boundary layer at the far end' : 'Half the diameter', show(c.delta, 'm')],
            ['Layers to cover it', String(c.layers), 'at the growth above'],
            ['Reynolds number', show(c.Re)],
            ['Friction velocity', show(c.utau, 'm/s')],
            ['Wall shear stress', show(c.tauw, 'Pa')],
          ]),
        );
      } catch (e) {
        out.layer.replaceChildren(el('p', { class: 'note' }, e.message));
      }
      const nu = mu() / rho(),
        t = MR.inletTurbulence({ U: v.U, TI: v.TI, nu, [v.by]: v.size });
      out.inlet.replaceChildren(
        table([
          ['k', show(t.k, 'm²/s²')],
          ['ε', show(t.eps, 'm²/s³')],
          ['ω', show(t.omega, '1/s')],
          ['ν̃', show(t.nuTilda, 'm²/s')],
          [
            'Turbulent viscosity ratio',
            show(t.ratio),
            t.ratio > 1000 ? 'very high: check the size you gave' : t.ratio < 1 ? 'low: close to laminar at the inlet' : '',
          ],
          ['Eddy length', show(t.L, 'm')],
        ]),
      );
      const q = MR.numbers({ ...caseBase(), U: v.U, L: v.L });
      out.nums.replaceChildren(
        table(
          [
            [
              'Reynolds',
              q.Re,
              v.kind === 'plate'
                ? q.Re < 5e5
                  ? 'laminar along a smooth surface'
                  : 'turbulent along most of a surface'
                : q.Re < 2300
                  ? 'laminar in a pipe'
                  : q.Re < 4000
                    ? 'between laminar and turbulent in a pipe'
                    : 'turbulent in a pipe',
            ],
            ['Prandtl', q.Pr],
            ['Mach', q.Mach, q.Mach > 0.3 ? 'density changes matter: use the ideal gas law' : ''],
            ['Grashof', q.Gr],
            ['Rayleigh', q.Ra],
            [
              'Richardson',
              q.Ri,
              q.Ri > 10 ? 'buoyancy drives the flow' : q.Ri > 0.1 ? 'buoyancy and forced flow both matter' : q.Ri > 0 ? 'buoyancy is negligible' : '',
            ],
            ['Peclet', q.Pe],
          ]
            .filter(r => r[1] !== undefined && isFinite(r[1]))
            .map(r => [r[0], show(r[1]), r[2]]),
        ),
      );
    }
    const caseBase = () => {
      const T = Object.values(s.bc || {})
          .filter(b => (b.type === 'wall' && b.thermal === 'temp') || /inlet/.test(b.type))
          .map(b => +b.T)
          .filter(t => t > 0),
        Tm = T.length ? T.reduce((a, b) => a + b, 0) / T.length : 300,
        g = s.general ? Math.hypot(...s.general.gravity) : 0;
      return {
        rho: MR.property(M, 'rho', Tm) || M.rho,
        mu: MR.property(M, 'mu', Tm) || M.mu,
        cp: MR.property(M, 'cp', Tm),
        kt: MR.property(M, 'kt', Tm),
        M: +M.M,
        T: Tm,
        beta: M.density === 'ideal-gas' ? 1 / Tm : +M.beta,
        dT: T.length ? Math.max(...T) - Math.min(...T) : 0,
        g,
      };
    };
    function curve() {
      // how viscosity changes, only when it does
      const shear = ['power-law', 'carreau', 'cross', 'herschel-bulkley'].includes(M.muModel),
        temp = ['sutherland', 'poly', 'table', 'library', 'vogel'].includes(M.muModel);
      if (!shear && !temp) return null;
      const pts = [];
      try {
        if (shear) for (let e = -3; e <= 5.001; e += 0.1) pts.push([10 ** e, MR.viscosity(M, 10 ** e)]);
        else {
          const [a, b] = /[Ww]ater/.test(M.name || '') ? [273.15, 373.15] : M.muModel === 'sutherland' ? [200, 1000] : [280, 400];
          for (let i = 0; i <= 60; i++) pts.push([a + ((b - a) * i) / 60, MR.viscosity(M, 0, a + ((b - a) * i) / 60)]);
        }
      } catch (e) {
        return el('p', { class: 'note' }, e.message);
      }
      if (app.chart)
        app.chart(out.curve, {
          series: [{ name: 'Viscosity', points: pts.filter(p => p[1] > 0), style: 'line' }],
          x: { label: shear ? 'Shear rate, 1/s' : 'Temperature, K', log: shear },
          y: { label: 'Viscosity, Pa·s', log: true },
        });
      return out.curve;
    }
    function draw() {
      const lu = layerUnit(),
        cv = curve();
      box.replaceChildren(
        el('p', { class: 'note' }, 'Uses the current fluid: ' + (M.name || 'custom') + '.'),
        el('h3', {}, 'First cell height'),
        choose('Flow', 'kind', [
          ['plate', 'Along a surface'],
          ['pipe', 'Inside a pipe or duct'],
        ]),
        field('Velocity', 'U', 'm/s'),
        field(v.kind === 'plate' ? 'Length along the flow' : 'Hydraulic diameter', 'L', 'm'),
        field('Target y+', 'y', '', '1 to resolve the wall, 30 to 100 for wall functions.'),
        field('Growth from layer to layer', 'g', ''),
        out.layer,
        lu
          ? el(
              'div',
              { class: 'btns' },
              el(
                'button',
                {
                  class: 'btn',
                  onclick: () => {
                    const c = MR.firstLayer({ U: v.U, L: v.L, rho: rho(), mu: mu(), yplus: v.y, kind: v.kind, growth: v.g });
                    const params = {
                      ...lu.r.params,
                      first: +(c.first / lu.size).toPrecision(3),
                      ...(lu.layers ? { nl: Math.min(40, c.layers), ratio: v.g } : {}),
                    };
                    app
                      .mesh(lu.r.template, params, lu.r.extra)
                      .then(() => app.log && app.log('Wall layers set for a y+ of ' + v.y + '.', 'ok'))
                      .catch(e => app.log && app.log(e.message, 'bad'));
                  },
                },
                'Rebuild the mesh with these layers',
              ),
            )
          : null,
        el('h3', {}, 'Turbulence at an inlet'),
        field('Intensity, %', 'TI', '', 'About 1 in a wind tunnel, 5 in ducts, 10 or more after fans and grilles.'),
        choose('Eddy size from', 'by', [
          ['Dh', 'Hydraulic diameter'],
          ['L', 'Length scale'],
          ['mr', 'Viscosity ratio'],
        ]),
        field(v.by === 'mr' ? 'Viscosity ratio' : v.by === 'L' ? 'Length scale' : 'Hydraulic diameter', 'size', v.by === 'mr' ? '' : 'm'),
        out.inlet,
        el('h3', {}, 'This case in numbers'),
        out.nums,
        ...(cv ? [el('h3', {}, 'Viscosity curve'), cv] : []),
      );
      refresh();
    }
    draw();
  }
  (MR.pageExt = MR.pageExt || []).push({
    id: 'calculators',
    panel: {
      group: 'setup',
      title: 'Calculators',
      alias: ['y+ calculator', 'y plus calculator', 'first layer height', 'Reynolds number', 'dimensionless numbers', 'turbulence calculator'],
    },
    mount,
  });
  (MR.schemaExt = MR.schemaExt || []).push({
    search: [
      {
        term: 'y+ calculator',
        go: 'ext:calculators',
        alias: ['y plus calculator', 'yplus', 'first cell height', 'first layer thickness', 'wall distance estimation', 'inflation calculator'],
      },
      {
        term: 'Reynolds number',
        go: 'ext:calculators',
        alias: ['Re', 'dimensionless numbers', 'Prandtl number', 'Grashof number', 'Rayleigh number', 'Mach number of the case', 'Richardson number'],
      },
      {
        term: 'Inlet turbulence calculator',
        go: 'ext:calculators',
        alias: ['k epsilon calculator', 'omega from intensity', 'turbulence properties calculator', 'eddy length scale'],
      },
      { term: 'Viscosity curve', go: 'ext:calculators', alias: ['rheology curve', 'viscosity against shear rate', 'viscosity against temperature'] },
    ],
  });
})();
