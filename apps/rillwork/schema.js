/* Rillwork schema: what each setting is called, where it lives, how people look for it, and the ready-made cases.
   Loaded by the page and by the worker, so no DOM code here. Add-ons append through MR.schemaExt (see SPEC.md).
   Names of things (panels, settings, choices, results) are in Title Case and use the usual CFD terms; help and notes are plain sentences. */
(function () {
  'use strict';
  const MR = (globalThis.MR = globalThis.MR || {});
  const F = (path, label, type, extra) => ({ path, label, type, ...extra });
  const energy = s => s.models.energy || s.material.density === 'ideal-gas',
    turb = s => !['laminar', 'inviscid', 'les'].includes(s.models.visc),
    gas = s => s.material.density === 'ideal-gas',
    tr = s => s.general.time === 'transient',
    viscous = s => s.models.visc !== 'inviscid',
    d3 = (s, l, geo) => !!geo && geo.dim === 3,
    SIX = [['+x', '+X'], ['-x', '-X'], ['+y', '+Y'], ['-y', '-Y'], ['+z', '+Z'], ['-z', '-Z']];
  // which two turbulence quantities a model solves for: sa, ke, or sst (k and omega)
  function family(s) {
    const v = s.models.visc,
      x = MR.turb && MR.turb[v];
    return x ? x.family : v === 'rng' ? 'ke' : v;
  }
  const fam = f => s => turb(s) && family(s) === f,
    hasK = s => turb(s) && family(s) !== 'sa';

  /* ---------- small built-in material list; models.js replaces it with a full library ---------- */
  const materials = [
    { id: 'air', name: 'Air, 15 °C', kind: 'fluid', rho: 1.225, mu: 1.7894e-5, cp: 1006.43, kt: 0.0242, M: 28.966, beta: 3.47e-3 },
    { id: 'air300', name: 'Air, 27 °C', kind: 'fluid', rho: 1.1614, mu: 1.846e-5, cp: 1007, kt: 0.0263, M: 28.966, beta: 3.33e-3 },
    { id: 'water', name: 'Water, 20 °C', kind: 'fluid', rho: 998.2, mu: 1.003e-3, cp: 4182, kt: 0.6, M: 18.015, beta: 2.07e-4 },
    { id: 'oil', name: 'Engine oil, 47 °C', kind: 'fluid', rho: 871.8, mu: 0.141, cp: 1993, kt: 0.143, M: 380, beta: 7e-4 },
    { id: 'glycerin', name: 'Glycerin, 20 °C', kind: 'fluid', rho: 1261, mu: 1.41, cp: 2427, kt: 0.285, M: 92.09, beta: 5e-4 },
    { id: 'helium', name: 'Helium, 15 °C', kind: 'fluid', rho: 0.1693, mu: 1.96e-5, cp: 5193, kt: 0.1513, M: 4.0026, beta: 3.47e-3 }
  ];

  /* ---------- the outline: every entry, in order. parent: shown under that entry. of + at: opens another entry's panel at one place.
     type 'fixed' is a line that only informs. ---------- */
  const panels = [
    { id: 'mesh', group: 'mesh', title: 'Geometry and Mesh', alias: ['shape and mesh', 'shape', 'geometry', 'mesh', 'grid', 'domain'], fields: [] },
    {
      id: 'general',
      group: 'setup',
      title: 'General',
      alias: ['solver settings', 'time', 'steady', 'transient', 'gravity', 'operating conditions'],
      fields: [
        F('', 'Solver', 'heading'),
        F('', 'Type', 'fixed', { value: () => 'Pressure-Based' }),
        F('', '2D Space', 'space', { help: 'Axisymmetric turns the mesh about the x axis: only the half above y = 0 is drawn.', show: (s, l, g) => !!g && g.dim === 2 }),
        F('general.time', 'Time', 'select', { options: [['steady', 'Steady'], ['transient', 'Transient']], help: 'Steady finds the settled flow. Transient follows it through time.' }),
        F('', 'Gravity', 'heading'),
        F('general.gravity', 'Gravitational Acceleration', 'vec3', { unit: 'm/s²', help: 'Acts where density varies: choose Boussinesq or Ideal Gas under Materials.' }),
        F('', 'Operating Conditions', 'heading'),
        F('general.pop', 'Operating Pressure', 'number', { unit: 'Pa', help: 'Every gauge pressure you enter is measured from this value.' }),
        F('general.rhoOp', 'Operating Density', 'number', { unit: 'kg/m³', min: 0, opt: 1, hint: 'Automatic', alias: ['specified operating density'], help: 'Buoyancy is measured from this density. Empty uses the average at the start; for a room open to the outside, type the density of the outside air.', show: s => s.general.gravity.some(v => +v) && !['constant', 'boussinesq'].includes(s.material.density) })
      ]
    },
    {
      id: 'models',
      group: 'setup',
      title: 'Models',
      alias: ['physics', 'flow model', 'turbulence', 'heat transfer'],
      fields: [
        F('', 'Energy', 'heading'),
        F('models.energy', 'Energy Equation', 'bool', { help: 'Solves for temperature.', alias: ['heat transfer'], show: s => !gas(s) }),
        F('', 'The energy equation is on because the density follows the ideal gas law, and it includes viscous heating.', 'note', { show: gas }),
        F('models.heating', 'Viscous Heating', 'bool', { alias: ['heat from friction', 'viscous dissipation'], help: 'Friction inside the fluid warms it. Matters for thick fluids and thin gaps, such as polymers and bearings.', show: s => energy(s) && !gas(s) && viscous(s) }),
        F('', 'Viscous Model', 'heading'),
        F('models.visc', 'Model', 'select', {
          alias: ['flow model', 'viscous model', 'turbulence model'],
          options: [
            ['inviscid', 'Inviscid'],
            ['laminar', 'Laminar'],
            ['sa', 'Spalart-Allmaras (1 Equation)'],
            ['ke', 'k-epsilon, Standard'],
            ['rng', 'k-epsilon, RNG'],
            ['sst', 'k-omega, SST'],
            ['les', 'Large Eddy Simulation (WALE)']
          ]
        }),
        F('', 'One extra equation, built for wings and attached flow. Works at any wall spacing.', 'note', { show: s => s.models.visc === 'sa' }),
        F('', 'Robust general choice for ducts and mixing. Wants the first cell at y+ of about 30 to 300.', 'note', { show: s => s.models.visc === 'ke' }),
        F('', 'Like the standard k-epsilon model, better where streamlines curve strongly. Wants y+ of about 30 to 300.', 'note', { show: s => s.models.visc === 'rng' }),
        F('', 'Best all-round choice when separation matters. Blends near-wall and wall-function treatment, so any y+ works; about 1 is best.', 'note', { show: s => s.models.visc === 'sst' }),
        F('', 'Resolves the large eddies in time. Needs a 3D mesh, a transient run and small cells to mean anything.', 'note', { show: s => s.models.visc === 'les' }),
        F('', 'No friction at all. Walls slip. Useful for shocks and pressure-driven flow.', 'note', { show: s => s.models.visc === 'inviscid' }),
        F('', 'Tracer', 'heading'),
        F('models.scalar', 'Tracer Equation', 'bool', { alias: ['tracer'], help: 'Carries a passive concentration from 0 to 1 with the flow, such as dye or smoke.' })
      ]
    },
    { id: 'viscous', group: 'setup', parent: 'models', of: 'models', at: 'models.visc', title: 'Viscous Model', alias: ['turbulence model', 'flow model'] },
    { id: 'energy', group: 'setup', parent: 'models', of: 'models', at: 'models.energy', title: 'Energy', alias: ['heat transfer', 'energy equation'] },
    { id: 'tracer', group: 'setup', parent: 'models', of: 'models', at: 'models.scalar', title: 'Tracer', alias: ['passive scalar'] },
    {
      id: 'material',
      group: 'setup',
      title: 'Materials',
      alias: ['material', 'fluid properties', 'air', 'water', 'density', 'viscosity'],
      fields: [
        F('', 'Properties', 'heading'),
        F('material.density', 'Density', 'select', { options: [['constant', 'Constant'], ['boussinesq', 'Boussinesq'], ['ideal-gas', 'Ideal Gas']] }),
        F('material.rho', 'Density Value', 'number', { unit: 'kg/m³', min: 1e-12, show: s => !gas(s) }),
        F('material.beta', 'Thermal Expansion Coefficient', 'number', { unit: '1/K', alias: ['thermal expansion'], show: s => s.material.density === 'boussinesq' }),
        F('material.Tref', 'Operating Temperature', 'number', { unit: 'K', alias: ['neutral temperature'], help: 'Fluid at this temperature neither rises nor sinks.', show: s => s.material.density === 'boussinesq' }),
        F('material.M', 'Molecular Weight', 'number', { unit: 'g/mol', min: 1e-6, alias: ['molar mass'], show: gas }),
        F('material.muModel', 'Viscosity', 'select', { options: [['constant', 'Constant'], ['sutherland', 'Sutherland (Air)'], ['power-law', 'Power Law (Non-Newtonian)']], show: viscous }),
        F('material.mu', 'Viscosity Value', 'number', { unit: 'Pa·s', min: 1e-30, show: s => viscous(s) && s.material.muModel === 'constant' }),
        F('material.mu', 'Consistency Index', 'number', { unit: 'Pa·sⁿ', min: 1e-30, show: s => viscous(s) && s.material.muModel === 'power-law' }),
        F('material.n', 'Power-Law Index n', 'number', { min: 0.05, alias: ['flow index'], help: 'Below 1 thins when sheared, above 1 thickens.', show: s => viscous(s) && s.material.muModel === 'power-law' }),
        F('material.cp', 'Specific Heat Cp', 'number', { unit: 'J/kg·K', min: 1e-9, show: energy }),
        F('material.kt', 'Thermal Conductivity', 'number', { unit: 'W/m·K', min: 1e-12, show: energy }),
        F('material.Prt', 'Turbulent Prandtl Number', 'number', { min: 0.01, show: s => energy(s) && turb(s) }),
        F('material.Dm', 'Tracer Diffusivity', 'number', { unit: 'm²/s', min: 0, show: s => s.models.scalar }),
        F('material.Sct', 'Turbulent Schmidt Number', 'number', { min: 0.01, show: s => s.models.scalar && turb(s) })
      ]
    },
    { id: 'cells', group: 'setup', title: 'Cell Zone Conditions', alias: ['cell zones', 'porous media', 'source terms', 'fluid zone'], fields: [] },
    { id: 'bcs', group: 'setup', title: 'Boundary Conditions', alias: ['boundaries', 'boundary', 'BC'], fields: [] },
    {
      id: 'ref',
      group: 'setup',
      title: 'Reference Values',
      alias: ['reference area', 'reference length', 'coefficients'],
      note: 'Used only to turn forces and pressures into coefficients. They never change the flow.',
      fields: [
        F('ref.A', 'Area', 'number', { unit: 'm²', min: 1e-30, help: 'In 2D, the length facing the flow or the chord, times 1 m of depth.' }),
        F('ref.rho', 'Density', 'number', { unit: 'kg/m³', min: 1e-30 }),
        F('ref.L', 'Length', 'number', { unit: 'm', min: 1e-30 }),
        F('ref.U', 'Velocity', 'number', { unit: 'm/s', min: 1e-30, alias: ['speed', 'reference speed'] }),
        F('', 'Moment Center', 'heading'),
        F('ref.cx', 'X-Coordinate', 'number', { unit: 'm' }),
        F('ref.cy', 'Y-Coordinate', 'number', { unit: 'm' }),
        F('ref.cz', 'Z-Coordinate', 'number', { unit: 'm', show: d3 }),
        F('', 'Directions of Drag and Lift', 'heading', { show: d3 }),
        F('ref.along', 'Drag Direction', 'select', { alias: ['force vector', 'drag vector', 'stream direction'], options: SIX, def: '+x', show: d3, help: 'The way the stream flows.' }),
        F('ref.up', 'Lift Direction', 'select', { alias: ['force vector', 'lift vector', 'up direction', 'up axis'], options: SIX, def: '+y', show: d3, help: 'Up, for lift. Side force is measured across both.' })
      ]
    },
    {
      id: 'methods',
      group: 'solution',
      title: 'Solution Methods',
      alias: ['methods', 'discretization', 'schemes', 'upwind', 'SIMPLE'],
      fields: [
        F('', 'Pressure-Velocity Coupling', 'heading'),
        F('methods.scheme', 'Scheme', 'select', { alias: ['pressure-velocity coupling'], options: [['simple', 'SIMPLE'], ['simplec', 'SIMPLEC'], ['piso', 'PISO']], help: 'SIMPLEC is quickest for most steady cases. SIMPLE is the most forgiving. PISO suits transient runs.' }),
        F('methods.pace', 'Pseudo Time Method', 'select', { alias: ['pseudo transient', 'local time step', 'pseudo time'], options: [['uniform', 'Off'], ['local', 'Local Time Step']], def: 'local', help: 'Holds each cell back by how fast the flow passes through it, so thin wall layers settle in far fewer iterations; the converged answer is the same. Off uses the under-relaxation factors alone.', show: s => !tr(s) }),
        F('', 'Spatial Discretization', 'heading'),
        F('methods.grad', 'Gradient', 'select', { alias: ['gradients'], options: [['lsq', 'Least Squares Cell Based'], ['gg', 'Green-Gauss Cell Based']] }),
        F('methods.mom', 'Momentum', 'select', { options: [['second', 'Second Order Upwind'], ['first', 'First Order Upwind'], ['central', 'Central Differencing, 90% Blend']] }),
        F('methods.turb', 'Turbulence', 'select', { options: [['second', 'Second Order Upwind'], ['first', 'First Order Upwind']], show: turb }),
        F('methods.energy', 'Energy', 'select', { alias: ['temperature and tracer'], options: [['second', 'Second Order Upwind'], ['first', 'First Order Upwind']], show: energy }),
        F('methods.energy', 'Tracer', 'select', { options: [['second', 'Second Order Upwind'], ['first', 'First Order Upwind']], show: s => s.models.scalar && !energy(s) }),
        F('methods.limiter', 'Slope Limiter', 'select', { options: [['auto', 'Automatic'], ['on', 'Always'], ['off', 'Off']], help: 'Automatic limits only where values would overshoot.' }),
        F('', 'Transient', 'heading'),
        F('methods.time', 'Transient Formulation', 'select', { alias: ['time stepping'], options: [['first', 'First Order Implicit'], ['second', 'Second Order Implicit']], show: tr })
      ]
    },
    {
      id: 'controls',
      group: 'solution',
      title: 'Solution Controls',
      alias: ['controls', 'under-relaxation', 'URF', 'relaxation factors'],
      fields: [
        F('', 'Under-Relaxation Factors', 'heading'),
        F('controls.p', 'Pressure', 'number', { min: 0.01, max: 1, step: 0.05, show: s => s.methods.scheme !== 'simplec' }),
        F('', 'Pressure', 'fixed', { value: () => '1', help: 'SIMPLEC always takes the full pressure update.', show: s => s.methods.scheme === 'simplec' }),
        F('controls.rho', 'Density', 'number', { min: 0.01, max: 1, step: 0.05, show: gas }),
        F('controls.u', 'Momentum', 'number', { min: 0.01, max: 1, step: 0.05 }),
        F('controls.k', 'Modified Turbulent Viscosity', 'number', { min: 0.01, max: 1, step: 0.05, show: fam('sa') }),
        F('controls.k', 'Turbulent Kinetic Energy', 'number', { min: 0.01, max: 1, step: 0.05, show: hasK }),
        F('controls.e', 'Turbulent Dissipation Rate', 'number', { min: 0.01, max: 1, step: 0.05, show: fam('ke') }),
        F('controls.e', 'Specific Dissipation Rate', 'number', { min: 0.01, max: 1, step: 0.05, show: s => hasK(s) && family(s) !== 'ke' }),
        F('controls.mut', 'Turbulent Viscosity', 'number', { min: 0.01, max: 1, step: 0.05, show: turb }),
        F('controls.T', 'Energy', 'number', { min: 0.01, max: 1, step: 0.05, show: energy }),
        F('controls.s', 'Tracer', 'number', { min: 0.01, max: 1, step: 0.05, show: s => s.models.scalar }),
        F('', 'How much of each update is applied per iteration. Lower is steadier, higher is quicker.', 'note'),
        F('', 'Limits', 'heading', { show: turb }),
        F('controls.mutMax', 'Maximum Turbulent Viscosity Ratio', 'number', { min: 1, opt: 1, hint: 'Automatic', alias: ['turbulent viscosity limit', 'viscosity ratio limit'], help: 'Turbulent over molecular viscosity. Empty uses 100,000, or more for a very large body, because the mixing behind it grows with its size.', show: turb })
      ]
    },
    { id: 'monitors', group: 'solution', title: 'Monitors', alias: ['convergence'], fields: [] },
    {
      id: 'residuals',
      group: 'solution',
      parent: 'monitors',
      title: 'Residuals',
      alias: ['residual monitors', 'scaled residuals', 'convergence criteria', 'convergence targets'],
      fields: [
        F('conv.print', 'Print to Console', 'bool', { def: true, alias: ['print residuals', 'iteration history'], help: 'Writes the residuals and your report values as numbers while it calculates.' }),
        F('conv.reports', 'Stop When Reports Are Steady', 'bool', { def: false, alias: ['monitor convergence', 'stop when settled', 'report convergence'], help: 'Ends a steady run once every report value has stood still for a while, whatever the residuals say.', show: s => !tr(s) }),
        F('conv.window', 'Iterations to Watch', 'number', { min: 10, step: 10, def: 100, show: s => !tr(s) && s.conv.reports }),
        F('conv.within', 'Steady Within', 'number', { unit: '%', min: 1e-9, def: 0.1, show: s => !tr(s) && s.conv.reports }),
        F('conv.on', 'Check Convergence', 'bool', { alias: ['stop at these residuals'], help: 'Stops a steady run, and ends each time step, once every residual is below its criterion.' }),
        F('', 'Absolute Criteria', 'heading'),
        F('conv.cont', 'Continuity', 'number', { min: 0, show: s => s.conv.on }),
        F('conv.u', 'Velocity', 'number', { min: 0, show: s => s.conv.on }),
        F('conv.T', 'Energy', 'number', { min: 0, show: s => s.conv.on && energy(s) }),
        F('conv.turb', 'Turbulence', 'number', { min: 0, show: s => s.conv.on && turb(s) }),
        F('conv.s', 'Tracer', 'number', { min: 0, show: s => s.conv.on && s.models.scalar })
      ]
    },
    { id: 'reportdefs', group: 'solution', parent: 'monitors', title: 'Report Definitions', alias: ['monitors', 'report plots', 'monitor point', 'force monitor'], fields: [] },
    {
      id: 'init',
      group: 'solution',
      title: 'Initialization',
      alias: ['initialize', 'solution initialization', 'initial conditions', 'patch', 'start from'],
      fields: [
        F('init.mode', 'Initialization Method', 'select', {
          alias: ['start from'],
          options: [
            ['hybrid', 'Hybrid Initialization'],
            ['values', 'Standard Initialization'],
            ['expr', 'Initialization by Formula'],
            ['previous', 'From the Last Result'],
            ['inlet', 'Inlet Values Everywhere', s => s.init.mode === 'inlet'],
            ['saved', 'Saved Flow of This Example', s => !!s.init.start]
          ]
        }),
        F('', 'Solves a quick ideal-flow problem first, so the first iterations already follow the shape.', 'note', { show: s => s.init.mode === 'hybrid' }),
        F('', 'Starts from a flow that has already developed, stored with the example.', 'note', { show: s => s.init.mode === 'saved' }),
        F('', 'Run a coarse mesh first, then build a finer one: its run starts from the coarse answer and settles in far fewer iterations.', 'note', { show: s => s.init.mode === 'previous' }),
        F('', 'Use x, y and z. Example: x < 0.1 && y < 0.2 ? 350 : 300. Leave a box empty to keep the inlet value.', 'note', { show: s => s.init.mode === 'expr' }),
        F('', 'Initial Values', 'heading'),
        F('init.p', 'Gauge Pressure', 'expr', { unit: 'Pa', opt: 1, show: s => /values|expr/.test(s.init.mode) }),
        F('init.u', 'X Velocity', 'expr', { unit: 'm/s', opt: 1, show: s => /values|expr/.test(s.init.mode) }),
        F('init.v', 'Y Velocity', 'expr', { unit: 'm/s', opt: 1, show: s => /values|expr/.test(s.init.mode) }),
        F('init.w', 'Z Velocity', 'expr', { unit: 'm/s', opt: 1, show: (s, l, g) => /values|expr/.test(s.init.mode) && d3(s, l, g) }),
        F('init.T', 'Temperature', 'expr', { unit: 'K', opt: 1, show: s => /values|expr/.test(s.init.mode) && energy(s) }),
        F('init.s', 'Tracer', 'expr', { opt: 1, show: s => /values|expr/.test(s.init.mode) && s.models.scalar }),
        F('init.TI', 'Turbulent Intensity', 'number', { unit: '%', opt: 1, show: s => s.init.mode === 'values' && turb(s) }),
        F('init.mr', 'Turbulent Viscosity Ratio', 'number', { opt: 1, show: s => s.init.mode === 'values' && turb(s) })
      ]
    },
    {
      id: 'run',
      group: 'solution',
      title: 'Run Calculation',
      alias: ['run', 'calculate', 'iterate', 'time step', 'number of iterations'],
      fields: [
        F('run.iter', 'Number of Iterations', 'number', { min: 1, step: 1, alias: ['iterations'], show: s => !tr(s) }),
        F('run.steps', 'Number of Time Steps', 'number', { min: 1, step: 1, alias: ['number of steps'], show: tr }),
        F('run.advance', 'Time Advancement', 'select', { alias: ['adaptive time step', 'variable time step'], options: [['fixed', 'Fixed'], ['adaptive', 'Adaptive']], def: 'fixed', help: 'Adaptive changes the step so that the Courant number stays near a target.', show: tr }),
        F('run.cfl', 'Target Courant Number', 'number', { min: 0.01, def: 2, alias: ['CFL'], show: s => tr(s) && s.run.advance === 'adaptive' }),
        F('run.dtMin', 'Smallest Time Step', 'number', { unit: 's', min: 0, opt: 1, hint: 'No limit', show: s => tr(s) && s.run.advance === 'adaptive' }),
        F('run.dtMax', 'Largest Time Step', 'number', { unit: 's', min: 0, opt: 1, hint: 'No limit', show: s => tr(s) && s.run.advance === 'adaptive' }),
        F('run.dt', 'Time Step Size', 'number', { unit: 's', min: 1e-15, alias: ['time step', 'dt'], show: tr }),
        F('run.inner', 'Max Iterations/Time Step', 'number', { min: 1, step: 1, alias: ['iterations per step'], show: tr }),
        F('run.every', 'Reporting Interval', 'number', { min: 1, step: 1, def: 1, alias: ['print every', 'print interval'], help: 'A line in the console every so many iterations or time steps.', show: s => s.conv.print !== false }),
        F('run.mean', 'Data Sampling for Time Statistics', 'bool', { alias: ['time averages'], help: 'Adds mean velocity and mean pressure to the results.', show: tr })
      ]
    },
    { id: 'graphics', group: 'results', title: 'Graphics', alias: ['display', 'results', 'view'], fields: [] },
    { id: 'meshview', group: 'results', parent: 'graphics', title: 'Mesh', alias: ['mesh display', 'display mesh', 'grid display', 'mesh lines', 'edges'], fields: [] },
    { id: 'contours', group: 'results', parent: 'graphics', title: 'Contours', alias: ['color', 'contour plot', 'filled contours'], fields: [] },
    { id: 'vectors', group: 'results', parent: 'graphics', title: 'Vectors', alias: ['arrows', 'velocity vectors'], fields: [] },
    { id: 'lines', group: 'results', parent: 'graphics', title: 'Pathlines', alias: ['streamlines', 'streamlines and particles', 'path lines'], fields: [] },
    { id: 'tracks', group: 'results', parent: 'graphics', title: 'Particle Tracks', alias: ['particles', 'droplets', 'dust'], fields: [] },
    { id: 'surfaces', group: 'results', title: 'Surfaces', alias: ['create surface', 'planes and isosurfaces'], fields: [] },
    { id: 'planes', group: 'results', parent: 'surfaces', title: 'Plane', alias: ['cut plane', 'section', 'slice'], fields: [] },
    { id: 'iso', group: 'results', parent: 'surfaces', title: 'Iso-Surface', alias: ['isosurface', 'constant value', 'isoline'], fields: [] },
    { id: 'line', group: 'results', parent: 'surfaces', title: 'Line', alias: ['line/rake', 'rake', 'line surface'], fields: [] },
    { id: 'point', group: 'results', parent: 'surfaces', title: 'Point', alias: ['point surface', 'probe', 'value at a point'], fields: [] },
    { id: 'plots', group: 'results', title: 'Plots', alias: ['graph', 'chart'], fields: [] },
    { id: 'xyplot', group: 'results', parent: 'plots', title: 'XY Plot', alias: ['line plot', 'profile plot', 'graph'], fields: [] },
    { id: 'resplot', group: 'results', parent: 'plots', of: 'residuals', tab: 'residuals', title: 'Residuals', alias: ['residual plot', 'plot residuals'] },
    { id: 'reports', group: 'results', title: 'Reports', alias: ['averages'], fields: [] },
    { id: 'fluxes', group: 'results', parent: 'reports', title: 'Fluxes', alias: ['mass balance', 'heat balance', 'what goes in and out', 'mass flow rate'], fields: [] },
    { id: 'forces', group: 'results', parent: 'reports', title: 'Forces', alias: ['drag', 'lift', 'moments'], fields: [] },
    { id: 'surfint', group: 'results', parent: 'reports', title: 'Surface Integrals', alias: ['value on a boundary', 'surface averages', 'area-weighted average'], fields: [] },
    { id: 'volint', group: 'results', parent: 'reports', title: 'Volume Integrals', alias: ['value over the volume', 'volume averages'], fields: [] },
    { id: 'checks', group: 'help', title: 'Checks and Limits', alias: ['checks', 'validation', 'verification', 'benchmarks', 'limits'], fields: [] }
  ];

  /* ---------- boundaries ---------- */
  const inT = F('T', 'Temperature', 'expr', { unit: 'K', show: energy }),
    inS = F('s', 'Tracer', 'expr', { help: 'From 0 to 1.', show: s => s.models.scalar }),
    inTI = F('TI', 'Turbulent Intensity', 'expr', { unit: '%', alias: ['turbulence intensity'], show: turb }),
    inMr = F('mr', 'Turbulent Viscosity Ratio', 'expr', { help: 'Turbulent over molecular viscosity. 1 to 10 is typical.', show: turb }),
    head = label => F('', label, 'heading'),
    flowT = [head('Turbulence'), inTI, inMr],
    back = f => ({ ...f, label: 'Backflow ' + f.label });
  const bc = {
    'velocity-inlet': [
      head('Momentum'),
      F('mode', 'Velocity Specification Method', 'select', { alias: ['set by'], options: [['normal', 'Magnitude, Normal to Boundary'], ['components', 'Components']] }),
      F('U', 'Velocity Magnitude', 'expr', { unit: 'm/s', alias: ['speed'], help: 'A number, or a formula in x, y, z and t.', show: (s, l) => l.mode !== 'components' }),
      F('u', 'X Velocity', 'expr', { unit: 'm/s', show: (s, l) => l.mode === 'components' }),
      F('v', 'Y Velocity', 'expr', { unit: 'm/s', show: (s, l) => l.mode === 'components' }),
      F('w', 'Z Velocity', 'expr', { unit: 'm/s', show: (s, l, g) => l.mode === 'components' && d3(s, l, g) }),
      ...flowT,
      head('Thermal'),
      inT,
      head('Tracer'),
      inS
    ],
    'mass-flow-inlet': [head('Momentum'), F('mdot', 'Mass Flow Rate', 'expr', { unit: 'kg/s', help: 'In 2D, per meter of depth. For axisymmetric cases, the whole circle.' }), ...flowT, head('Thermal'), inT, head('Tracer'), inS],
    'pressure-inlet': [head('Momentum'), F('p0', 'Gauge Total Pressure', 'expr', { unit: 'Pa', alias: ['total pressure'], help: 'Pressure the fluid would have at rest, above the operating pressure.' }), ...flowT, head('Thermal'), { ...inT, label: 'Total Temperature' }, head('Tracer'), inS],
    'pressure-outlet': [head('Momentum'), F('p', 'Gauge Pressure', 'expr', { unit: 'Pa', alias: ['pressure', 'static pressure'], help: 'Above the operating pressure.' }), head('Turbulence'), back(inTI), back(inMr), head('Thermal'), back(inT), head('Tracer'), back(inS)],
    outflow: [F('', 'Everything that enters leaves here, with nothing changing across the boundary. Use it only where the flow is fully developed, and never beside a pressure outlet.', 'note')],
    symmetry: [F('', 'A mirror. Nothing crosses it and it causes no friction.', 'note')],
    axis: [F('', 'The centerline of an axisymmetric case. It must lie along y = 0.', 'note')],
    'far-field': [
      head('Momentum'),
      F('p', 'Gauge Pressure', 'expr', { unit: 'Pa', help: 'Above the operating pressure.' }),
      F('M', 'Mach Number', 'expr'),
      F('dx', 'X-Component of Flow Direction', 'expr'),
      F('dy', 'Y-Component of Flow Direction', 'expr'),
      F('dz', 'Z-Component of Flow Direction', 'expr', { show: d3 }),
      ...flowT,
      head('Thermal'),
      F('T', 'Temperature', 'expr', { unit: 'K' }),
      head('Tracer'),
      inS,
      F('', 'The undisturbed stream around a body in high-speed flow. Needs the ideal gas law under Materials.', 'note')
    ],
    wall: [
      head('Momentum'),
      F('motion', 'Wall Motion', 'select', { alias: ['motion'], options: [['fixed', 'Stationary Wall'], ['moving', 'Moving Wall, Translational'], ['rotating', 'Moving Wall, Rotational']], show: (s, l) => viscous(s) && l.slip !== 'slip' }),
      F('u', 'X Velocity', 'expr', { unit: 'm/s', show: (s, l) => l.motion === 'moving' && l.slip !== 'slip' }),
      F('v', 'Y Velocity', 'expr', { unit: 'm/s', show: (s, l) => l.motion === 'moving' && l.slip !== 'slip' }),
      F('w', 'Z Velocity', 'expr', { unit: 'm/s', show: (s, l, g) => l.motion === 'moving' && l.slip !== 'slip' && d3(s, l, g) }),
      F('omega', 'Rotational Speed', 'expr', { unit: 'rad/s', alias: ['spin rate'], help: 'Counter-clockwise in 2D. In 3D, about a line along x through the point below.', show: (s, l) => l.motion === 'rotating' && l.slip !== 'slip' }),
      F('ox', 'Rotation Origin X', 'expr', { unit: 'm', show: (s, l, g) => l.motion === 'rotating' && l.slip !== 'slip' && !d3(s, l, g) }),
      F('oy', 'Rotation Origin Y', 'expr', { unit: 'm', show: (s, l) => l.motion === 'rotating' && l.slip !== 'slip' }),
      F('oz', 'Rotation Origin Z', 'expr', { unit: 'm', show: (s, l, g) => l.motion === 'rotating' && l.slip !== 'slip' && d3(s, l, g) }),
      F('slip', 'Shear Condition', 'select', { alias: ['surface'], options: [['no-slip', 'No Slip'], ['slip', 'Zero Shear (Slip)']], show: viscous }),
      head('Thermal'),
      F('thermal', 'Thermal Conditions', 'select', { alias: ['heat'], options: [['flux', 'Heat Flux'], ['temp', 'Temperature'], ['convection', 'Convection']], show: energy }),
      F('q', 'Heat Flux', 'expr', { unit: 'W/m²', help: 'Into the fluid. 0 is insulated.', show: (s, l) => energy(s) && l.thermal === 'flux' }),
      F('T', 'Temperature', 'expr', { unit: 'K', show: (s, l) => energy(s) && l.thermal === 'temp' }),
      F('h', 'Heat Transfer Coefficient', 'expr', { unit: 'W/m²·K', alias: ['outside coefficient'], show: (s, l) => energy(s) && l.thermal === 'convection' }),
      F('Tinf', 'Free Stream Temperature', 'expr', { unit: 'K', alias: ['outside temperature'], show: (s, l) => energy(s) && l.thermal === 'convection' }),
      head('Tracer'),
      F('sbc', 'Tracer Condition', 'select', { options: [['zero', 'Zero Flux'], ['value', 'Specified Value']], show: s => s.models.scalar }),
      F('s', 'Tracer Value', 'expr', { show: (s, l) => s.models.scalar && l.sbc === 'value' })
    ]
  };
  const bcTypes = [
    ['axis', 'Axis'],
    ['mass-flow-inlet', 'Mass-Flow Inlet'],
    ['outflow', 'Outflow'],
    ['far-field', 'Pressure Far-Field'],
    ['pressure-inlet', 'Pressure Inlet'],
    ['pressure-outlet', 'Pressure Outlet'],
    ['symmetry', 'Symmetry'],
    ['velocity-inlet', 'Velocity Inlet'],
    ['wall', 'Wall']
  ];

  /* ---------- cell zones ---------- */
  // a solid zone has no flow, so it shows neither resistance nor momentum sources
  const flows = (s, l, geo) => !(geo && geo.cellZones.find(z => s.cells[z.name] === l) || { type: 'fluid' }).type.includes('solid');
  const cell = [
    F('porous', 'Porous Zone', 'bool', { alias: ['porous'], help: 'Adds the resistance of a filter, screen or packed bed.', show: flows }),
    F('perm', 'Viscous Resistance', 'number', { unit: '1/m²', min: 0, def: 0, help: 'One over the permeability.', show: (s, l, geo) => !!l.porous && flows(s, l, geo) }),
    F('C2', 'Inertial Resistance', 'number', { unit: '1/m', min: 0, def: 0, show: (s, l, geo) => !!l.porous && flows(s, l, geo) }),
    F('', 'Source Terms', 'heading'),
    F('fx', 'X Momentum', 'expr', { unit: 'N/m³', opt: 1, alias: ['force along x'], show: flows }),
    F('fy', 'Y Momentum', 'expr', { unit: 'N/m³', opt: 1, alias: ['force along y'], show: flows }),
    F('fz', 'Z Momentum', 'expr', { unit: 'N/m³', opt: 1, alias: ['force along z'], show: (s, l, geo) => d3(s, l, geo) && flows(s, l, geo) }),
    F('q', 'Energy', 'expr', { unit: 'W/m³', opt: 1, alias: ['heat source'], show: energy })
  ];

  /* ---------- result fields. signed: drawn with the diverging map unless another one is chosen ---------- */
  const R = (id, label, unit, group, show, extra) => ({ id, label, unit, group, show, ...extra });
  const fields = [
    R('pressure', 'Static Pressure', 'Pa', 'Pressure', undefined, { alias: ['pressure'] }),
    R('pressure-coefficient', 'Pressure Coefficient', '', 'Pressure'),
    R('total-pressure', 'Total Pressure', 'Pa', 'Pressure'),
    R('dynamic-pressure', 'Dynamic Pressure', 'Pa', 'Pressure', undefined, { alias: ['velocity pressure'] }),
    R('absolute-pressure', 'Absolute Pressure', 'Pa', 'Pressure'),
    R('mean-pressure', 'Mean Static Pressure', 'Pa', 'Pressure', s => tr(s) && !!s.run.mean),
    R('velocity-magnitude', 'Velocity Magnitude', 'm/s', 'Velocity', undefined, { alias: ['speed', 'velocity'] }),
    R('x-velocity', 'X Velocity', 'm/s', 'Velocity'),
    R('y-velocity', 'Y Velocity', 'm/s', 'Velocity'),
    R('z-velocity', 'Z Velocity', 'm/s', 'Velocity', (s, g) => !!g && g.dim === 3),
    R('mach-number', 'Mach Number', '', 'Velocity', gas),
    R('vorticity', 'Vorticity', '1/s', 'Velocity'),
    R('stream-function', 'Stream Function', 'kg/s', 'Velocity', (s, g) => !!g && g.dim === 2, { alias: ['streamfunction'] }),
    R('strain-rate', 'Strain Rate', '1/s', 'Velocity'),
    R('q-criterion', 'Q-Criterion', '1/s²', 'Velocity'),
    R('mean-velocity-magnitude', 'Mean Velocity Magnitude', 'm/s', 'Velocity', s => tr(s) && !!s.run.mean),
    R('density', 'Density', 'kg/m³', 'Density', gas),
    R('temperature', 'Static Temperature', 'K', 'Temperature', energy, { alias: ['temperature'] }),
    R('tracer', 'Tracer', '', 'Tracer', s => s.models.scalar),
    R('viscosity', 'Molecular Viscosity', 'Pa·s', 'Properties', s => s.material.muModel !== 'constant'),
    R('turbulent-kinetic-energy', 'Turbulent Kinetic Energy (k)', 'm²/s²', 'Turbulence', hasK),
    R('turbulent-dissipation', 'Turbulent Dissipation Rate (Epsilon)', 'm²/s³', 'Turbulence', fam('ke')),
    R('specific-dissipation', 'Specific Dissipation Rate (Omega)', '1/s', 'Turbulence', fam('sst')),
    R('modified-viscosity', 'Modified Turbulent Viscosity', 'm²/s', 'Turbulence', fam('sa')),
    R('turbulent-viscosity', 'Turbulent Viscosity', 'Pa·s', 'Turbulence', s => turb(s) || s.models.visc === 'les'),
    R('viscosity-ratio', 'Turbulent Viscosity Ratio', '', 'Turbulence', s => turb(s) || s.models.visc === 'les'),
    R('y-plus', 'Wall Y+', '', 'Wall Values', viscous, { alias: ['y+', 'yplus', 'y plus', 'wall yplus'] }),
    R('wall-shear-stress', 'Wall Shear Stress', 'Pa', 'Wall Values', viscous),
    R('skin-friction-coefficient', 'Skin Friction Coefficient', '', 'Wall Values', viscous),
    R('wall-heat-flux', 'Wall Heat Flux', 'W/m²', 'Wall Values', energy, { alias: ['surface heat flux', 'total surface heat flux'] }),
    R('orthogonal-quality', 'Orthogonal Quality', '', 'Mesh', undefined, { alias: ['cell quality', 'mesh quality'] }),
    R('skewness', 'Skewness', '', 'Mesh', undefined, { alias: ['cell skewness'] }),
    R('wall-distance', 'Wall Distance', 'm', 'Mesh'),
    R('cell-volume', 'Cell Volume', 'm³', 'Mesh', undefined, { alias: ['cell size'] }),
    R('mass-imbalance', 'Mass Imbalance', 'kg/s', 'Mesh')
  ];

  /* ---------- search: what people type, and where it leads ---------- */
  const T = (term, go, alias, field, note) => ({ term, go, alias: alias ? alias.split('|') : [], field, note });
  const search = [
    // mesh
    T('Number of Cells', 'mesh', 'cell count|element count|mesh size|mesh density|node count|mesh info', '#quality'),
    T('Element Size', 'mesh', 'sizing|body sizing|edge sizing|face sizing|global size|refine the mesh', '#params'),
    T('Inflation Layers', 'mesh', 'wall layers|inflation|prism layers|boundary layer mesh|first layer height|first cell height', '#params'),
    T('Growth Rate', 'mesh', 'layer growth|expansion ratio|transition ratio|bias factor', '#params'),
    T('Mesh Quality', 'mesh', 'report quality|orthogonal quality|skewness|aspect ratio|non-orthogonality|cell quality', '#quality'),
    T('Mesh Check', 'mesh', 'check mesh|check the mesh|grid check', '#quality'),
    T('Read Mesh', 'mesh', 'import a mesh|open mesh|import mesh|.msh|msh file|load mesh', '#files'),
    T('Write Mesh', 'mesh', 'export the mesh|save mesh|export mesh', '#files'),
    T('Scale Mesh', 'mesh', 'scale the mesh|millimeters|mm to m|convert units|mesh scale', '#tools'),
    T('Mark a Region', 'mesh', 'cell register|separate cells|region adaption|body of influence|split zone', '#tools'),
    T('Periodic Boundaries', 'mesh', 'periodic|make periodic|shadow zone|translational periodic|cyclic|streamwise periodic', '#tools'),
    T('Extrude to 3D', 'mesh', '3D|depth|sweep mesh|extrusion', '#params'),
    T('STL Part', 'mesh', 'geometry import|cad|import geometry|wind tunnel|external aero|enclosure', '#template'),
    T('Sketch a Shape', 'mesh', 'draw geometry|sketcher|own geometry|2d geometry', '#template'),
    T('Airfoil Shape', 'mesh', 'NACA|wing section|aerofoil|naca 0012', '#template'),
    T('Axisymmetric', 'general', '2D axisymmetric|body of revolution|2D space|planar|rotational symmetry', '#space'),
    T('Pipe, Axisymmetric', 'new:channel?kind=pipe (axisymmetric)', 'pipe mesh|round pipe|axisymmetric pipe|tube'),
    T('Zone Names', 'bcs', 'boundary names|named selections|zones'),
    // general
    T('Steady or Transient', 'general', 'unsteady|transient|time dependent|steady state', 'general.time'),
    T('Gravity', 'general', 'gravitational acceleration|buoyancy|hydrostatic', 'general.gravity'),
    T('Operating Pressure', 'general', 'reference pressure|operating conditions|atmospheric pressure', 'general.pop'),
    T('Pressure-Based Solver', 'general', 'solver type|segregated solver|pressure based', '', 'Rillwork always solves pressure-based.'),
    // models
    T('Viscous Model', 'models', 'flow model|turbulence model|RANS|eddy viscosity', 'models.visc'),
    T('Laminar Flow', 'models', 'laminar|low Reynolds number', 'models.visc'),
    T('Inviscid Flow', 'models', 'inviscid|euler equations|frictionless', 'models.visc'),
    T('Spalart-Allmaras', 'models', 'SA|spalart allmaras|one equation model', 'models.visc'),
    T('k-epsilon', 'models', 'k-e|k epsilon|k-ε|standard k-epsilon|two equation model|KE model', 'models.visc'),
    T('RNG k-epsilon', 'models', 'RNG|renormalisation group', 'models.visc'),
    T('SST k-omega', 'models', 'SST|k-w|k omega|k-omega SST|k-ω|menter|shear stress transport|kw sst', 'models.visc'),
    T('Large Eddy Simulation', 'models', 'LES|WALE|subgrid|scale resolving', 'models.visc'),
    T('Wall Functions', 'models', 'wall function|near-wall treatment|enhanced wall treatment|standard wall functions|scalable wall functions|wall treatment|low Re', 'models.visc', 'Chosen for you: k-epsilon uses wall functions, SST and Spalart-Allmaras adapt to the wall spacing.'),
    T('Energy Equation', 'models', 'heat transfer|energy|thermal|temperature equation', 'models.energy'),
    T('Tracer', 'models', 'passive scalar|UDS|user-defined scalar|dye|concentration|smoke|pollutant|mixing', 'models.scalar'),
    // materials
    T('Density', 'material', 'rho|fluid density|incompressible', 'material.rho'),
    T('Viscosity', 'material', 'mu|dynamic viscosity|molecular viscosity|kinematic viscosity', 'material.mu'),
    T('Ideal Gas', 'material', 'compressible|compressible flow|ideal gas law|gas density|high speed', 'material.density'),
    T('Boussinesq', 'material', 'natural convection|free convection|buoyant flow', 'material.density'),
    T('Sutherland Viscosity', 'material', 'sutherland|viscosity with temperature|temperature-dependent viscosity', 'material.muModel'),
    T('Non-Newtonian Power Law', 'material', 'power-law fluid|non-newtonian|shear thinning|shear thickening|blood|polymer|slurry', 'material.muModel'),
    T('Specific Heat', 'material', 'cp|heat capacity', 'material.cp'),
    T('Thermal Conductivity', 'material', 'k value|conductivity', 'material.kt'),
    T('Molecular Weight', 'material', 'molar mass|gas constant', 'material.M'),
    T('Thermal Expansion Coefficient', 'material', 'thermal expansion|beta|expansion coefficient', 'material.beta'),
    T('Turbulent Prandtl Number', 'material', 'prandtl|Prt', 'material.Prt'),
    T('Tracer Diffusivity', 'material', 'diffusivity|diffusion coefficient|mass diffusivity|schmidt number', 'material.Dm'),
    T('Fluid Database', 'material', 'material library|materials|fluid materials|air|water|oil|create material', '#library'),
    // cell zones
    T('Porous Zone', 'cells', 'porous media|porous medium|viscous resistance|inertial resistance|darcy|forchheimer|ergun|filter|screen|packed bed|permeability', 'cell:porous'),
    T('Momentum Source', 'cells', 'source terms|source term|body force|driving force|pressure gradient source', 'cell:fx'),
    T('Energy Source', 'cells', 'heat source|volumetric heat|heat generation|power density', 'cell:q'),
    // boundaries
    T('Velocity Inlet', 'bcs', 'inlet|inlet velocity|inflow|entrance', 'type:velocity-inlet'),
    T('Mass-Flow Inlet', 'bcs', 'mass flow inlet|mass flow rate inlet|flow rate|kg/s', 'type:mass-flow-inlet'),
    T('Pressure Inlet', 'bcs', 'total pressure inlet|gauge total pressure|stagnation pressure|p0|reservoir', 'type:pressure-inlet'),
    T('Pressure Outlet', 'bcs', 'outlet|exit|gauge pressure|static pressure|back pressure', 'type:pressure-outlet'),
    T('Outflow', 'bcs', 'fully developed outlet|zero gradient outlet', 'type:outflow'),
    T('Backflow', 'bcs', 'reversed flow|backflow temperature|backflow turbulence|returning flow', 'type:pressure-outlet'),
    T('Wall', 'bcs', 'no slip|solid boundary|surface', 'type:wall'),
    T('Moving Wall', 'bcs', 'wall motion|sliding wall|belt|translating wall|lid driven|road', 'bc:motion@wall'),
    T('Rotating Wall', 'bcs', 'rotational wall|rotational speed|spinning cylinder|wheel|angular velocity|rpm', 'bc:motion@wall'),
    T('Shear Condition', 'bcs', 'slip wall|zero shear|free slip|specified shear|frictionless wall', 'bc:slip@wall'),
    T('Symmetry', 'bcs', 'symmetry plane|mirror', 'type:symmetry'),
    T('Axis', 'bcs', 'centreline|centerline|axis boundary', 'type:axis'),
    T('Pressure Far-Field', 'bcs', 'far field|freestream|free stream|supersonic inlet|riemann', 'type:far-field'),
    T('Turbulent Intensity', 'bcs', 'TI|turbulence intensity|inlet turbulence|turbulence specification method|k at inlet', 'bc:TI'),
    T('Turbulent Viscosity Ratio', 'bcs', 'viscosity ratio|eddy viscosity ratio|mut/mu', 'bc:mr'),
    T('Hydraulic Diameter', 'bcs', 'length scale|turbulent length scale|intensity and hydraulic diameter', 'bc:TI', 'Set the intensity and the viscosity ratio instead; 5% and 10 suit most ducts.'),
    T('Wall Temperature', 'bcs', 'thermal conditions|fixed temperature|isothermal wall|dirichlet', 'bc:thermal@wall'),
    T('Heat Flux', 'bcs', 'wall heat flux|neumann|heated wall', 'bc:thermal@wall'),
    T('Convection', 'bcs', 'convection outside|heat transfer coefficient|htc|convective boundary|ambient|film coefficient|free stream temperature', 'bc:thermal@wall'),
    T('Insulated Wall', 'bcs', 'adiabatic|adiabatic wall|zero heat flux', 'bc:thermal@wall'),
    T('Inlet Profile', 'bcs', 'velocity profile|parabolic profile|fully developed inlet|profile file', 'bc:U', 'Type a formula in any boundary box, such as 1.5*(1-(y/0.05)^2).'),
    T('User-Defined Function', 'bcs', 'UDF|define_profile|custom function|c code|compiled udf|interpreted udf', 'bc:U', 'No compiled code, but any boundary value, source or initial value can be a formula in x, y, z and t.'),
    T('Formulas', 'bcs', 'named expressions|expression|equation|function of time|time varying|pulsating', 'bc:U', 'Any boundary, source or initial value can be a formula in x, y, z and t.'),
    T('Copy Boundary Conditions', 'bcs', 'copy boundary settings|copy bc|copy conditions|same settings'),
    // reference
    T('Reference Values', 'ref', 'reference velocity|normalisation|coefficients', 'ref.U'),
    T('Reference Area', 'ref', 'frontal area|planform area|area', 'ref.A'),
    T('Reference Length', 'ref', 'chord|characteristic length', 'ref.L'),
    T('Compute From', 'ref', 'compute from inlet|take from the inlet', '#from'),
    T('Moment Center', 'ref', 'moment centre|quarter chord|pitching moment', 'ref.cx'),
    // methods
    T('Pseudo Time Method', 'methods', 'pseudo transient|pseudo-transient|local time step|false time step', 'methods.pace'),
    T('Viscous Heating', 'models', 'viscous dissipation|frictional heating|shear heating|heat from friction', 'models.heating'),
    T('Operating Density', 'general', 'specified operating density|buoyancy reference density', 'general.rhoOp'),
    T('Pressure-Velocity Coupling', 'methods', 'p-v coupling|coupling scheme|coupling', 'methods.scheme'),
    T('SIMPLE', 'methods', 'simple scheme', 'methods.scheme'),
    T('SIMPLEC', 'methods', 'simple-consistent|consistent simple', 'methods.scheme'),
    T('PISO', 'methods', 'splitting operators|transient coupling', 'methods.scheme'),
    T('Spatial Discretization', 'methods', 'discretization|discretisation|schemes', 'methods.mom'),
    T('First Order Upwind', 'methods', 'first-order upwind|upwind|1st order', 'methods.mom'),
    T('Second Order Upwind', 'methods', 'second-order upwind|2nd order|higher order', 'methods.mom'),
    T('Central Differencing', 'methods', 'bounded central|central scheme', 'methods.mom'),
    T('Gradient', 'methods', 'least squares gradients|least squares cell based|gradient scheme|LSQ', 'methods.grad'),
    T('Green-Gauss', 'methods', 'green gauss|green–gauss gradients|green-gauss cell based|green-gauss node based', 'methods.grad'),
    T('Slope Limiter', 'methods', 'limiter|venkatakrishnan|barth jespersen|TVD|wiggles', 'methods.limiter'),
    T('Pressure Interpolation', 'methods', 'PRESTO|rhie-chow|body force weighted|checkerboard|pressure scheme', 'methods.scheme', 'Fixed: momentum-weighted face fluxes that prevent pressure checkerboarding.'),
    T('Transient Formulation', 'methods', 'time stepping scheme|implicit|bdf2|second order implicit|first order implicit|temporal discretization', 'methods.time'),
    T('Multigrid', 'methods', 'AMG|algebraic multigrid|linear solver|V-cycle', 'methods.scheme', 'Built in and automatic; there is nothing to set.'),
    // controls
    T('Under-Relaxation Factors', 'controls', 'URF|relaxation|under relaxation|relaxation factors|damping', 'controls.u'),
    T('Solution Limits', 'controls', 'limits|maximum turbulent viscosity ratio|turbulent viscosity limited|viscosity ratio limit', 'controls.mutMax'),
    T('Interpolate Solution', 'init', 'interpolate data|interpolate solution|start from coarse|from the last result|full multigrid|FMG', 'init.mode', 'Run a coarse mesh, set the method to From the Last Result, then build the fine mesh.'),
    T('Pressure Under-Relaxation', 'controls', 'pressure relaxation|pressure URF', 'controls.p'),
    T('Diverging Solution', 'controls', 'divergence|blow up|floating point|unstable|not converging|diverged', 'controls.u', 'Lower these, or switch Momentum to First Order Upwind for the first iterations.'),
    // monitors
    T('Residuals', 'residuals', 'scaled residuals|residual plot|convergence history|residual monitors'),
    T('Convergence Criteria', 'residuals', 'convergence targets|absolute criteria|residual criteria|stopping criteria|1e-3|tolerance', 'conv.cont'),
    T('Drag Coefficient', 'reportdefs', 'cd|drag|drag monitor|force monitor|drag report definition', '#add'),
    T('Lift Coefficient', 'reportdefs', 'cl|lift|lift monitor|downforce|lift report definition', '#add'),
    T('Moment Coefficient', 'reportdefs', 'cm|moment|torque|pitching', '#add'),
    T('Monitor Point', 'reportdefs', 'point monitor|probe over time|point probe|sensor|vertex average', '#add'),
    T('Surface Report Definition', 'reportdefs', 'surface monitor|report definition|report file|surface average over time|outlet temperature', '#add'),
    // start and run
    T('Hybrid Initialization', 'init', 'smooth starting guess|hybrid init|potential flow|initial guess', 'init.mode'),
    T('Standard Initialization', 'init', 'uniform start|initial values|compute from inlet', 'init.mode'),
    T('Patch', 'init', 'patch values|initial region|starting region|set region', '#patch'),
    T('Initialize', 'init', 'initialise|initialization|reset solution|start over', 'init.mode'),
    T('Number of Iterations', 'run', 'iterate|iterations|calculate|run calculation', 'run.iter'),
    T('Time Step Size', 'run', 'time step|delta t|dt|timestep', 'run.dt'),
    T('Number of Time Steps', 'run', 'time steps|flow time', 'run.steps'),
    T('Max Iterations/Time Step', 'run', 'iterations per time step|inner iterations|sub-iterations', 'run.inner'),
    T('Data Sampling for Time Statistics', 'run', 'time averages|data sampling|time statistics|mean values|averaging|RMS', 'run.mean'),
    T('Courant Number', 'run', 'CFL|courant|time step limit', 'run.dt', 'Shown in the status line during a transient run. Keep it below about 5.'),
    T('Check Case', 'run', 'case check|is my setup right', '#check'),
    // results
    T('Contours', 'contours', 'contour plot|colour plot|color plot|filled contours'),
    T('Colormap', 'contours', 'color map|colour map|rainbow|legend|scale|bands|levels', '#colour'),
    T('Contour Levels', 'contours', 'banded|smooth coloring|number of levels|steps', '#colour'),
    T('Contour Range', 'contours', 'colour range|min max|auto range|clip to range|global range|local range|scale limits', '#colour'),
    T('Mesh Display', 'meshview', 'display mesh|mesh lines|edges|grid display|show mesh'),
    T('Vectors', 'vectors', 'arrows|velocity vectors|glyphs|vector plot'),
    T('Pathlines', 'lines', 'streamlines|path lines|flow lines|streaklines'),
    T('Particle Tracks', 'tracks', 'particles|discrete phase|DPM|injection|droplets|dust|lagrangian'),
    T('Plane', 'planes', 'cut plane|section|slice|clip plane|surface of constant x|create surface'),
    T('Iso-Surface', 'iso', 'isosurface|constant value surface|isolines|iso clip'),
    T('Line Surface', 'line', 'line/rake|rake|centerline'),
    T('Point Surface', 'point', 'probe|value at a point|sample|point value'),
    T('XY Plot', 'xyplot', 'line plot|profile plot|graph|chart|centreline plot'),
    T('Adaptive Time Step', 'run', 'adaptive time stepping|variable time step|automatic time step|CFL based time step', 'run.advance'),
    T('Stop When Reports Are Steady', 'residuals', 'stop when settled|monitor convergence|report convergence|convergence conditions', 'conv.reports'),
    T('Orthogonal Quality', 'mesh', 'skewness|mesh quality|mesh metrics', '#quality'),
    T('Force Vector', 'forces', 'force direction|drag direction|lift direction', ''),
    T('Plane Surface', 'surfaces', 'create plane|slice|section plane|cut plane'),
    T('Export Report Values', 'do:reports', 'export monitor|write monitor|monitor file|report file|write to file|save monitor data'),
    T('Inlet Speed', 'bcs', 'speed|wind speed|flow speed|inlet velocity|free stream velocity', 'U@velocity-inlet'),
    T('Contour Lines', 'contours', 'unfilled contours|line contours|isolines|filled contours|filled', '', 'Contours are filled bands here. For single lines, use an iso-surface; in 2D it draws a line.'),
    T('Compare with Test Data', 'xyplot', 'experimental data|overlay data|measured data|file data|load file', '#overlay'),
    T('Forces', 'forces', 'force report|drag force|lift force|pressure force|viscous force'),
    T('Fluxes', 'fluxes', 'mass balance|flux report|mass flow rate|net flux|continuity check|conservation'),
    T('Total Heat Transfer Rate', 'fluxes', 'heat balance|heat transfer rate|heat flux report'),
    T('Surface Integrals', 'surfint', 'surface averages|facet maximum|facet minimum|volume flow rate|flow rate|facet maximum|facet minimum|volume flow rate|flow rate|area-weighted average|mass-weighted average|facet average|facet maximum|integral|outlet average'),
    T('Volume Integrals', 'volint', 'volume averages|volume-average|mass average'),
    T('Pressure Drop', 'surfint', 'delta p|pressure loss|head loss', '', 'Compute the area-weighted average of static pressure on the inlet and on the outlet, then subtract.'),
    T('Custom Field Function', 'contours', 'your own field|user field|field formula|calculator|derived quantity|custom field functions', '#custom'),
    T('Nusselt Number', 'contours', 'nusselt|heat transfer coefficient result|stanton', '#custom', 'Show the wall heat flux, then divide by k ΔT / L.'),
    T('Checks and Limits', 'checks', 'validation|verification|benchmark|accuracy|test cases|certified'),
    // files and working
    T('Write Case and Data', 'do:save', 'save the case|save|save case|case and data|.cas|.dat|save project|write case|write data'),
    T('Read Case and Data', 'do:open', 'open a case|open|load case|read data|open project'),
    T('Examples', 'do:examples', 'ready-made cases|tutorial|sample|demo|getting started|templates'),
    T('Script', 'do:script', 'journal|journal file|read journal|TUI|text commands|batch|macro|scheme|python|automation|console commands'),
    T('Save Picture', 'do:image', 'save a picture|export image|hardcopy|screenshot|png'),
    T('Mouse Buttons', 'do:mouse', 'mouse|rotate view|pan|zoom|mouse mapping|orbit|mouse settings'),
    T('Export Plot Data', 'xyplot', 'export numbers|csv|export data|excel|ascii export', '#export'),
    T('Undo', 'do:undo', 'step back|revert')
  ];
  // things people look for that this version does not have; a real entry with the same words replaces these
  const M = (term, alias, near, go, field) => ({ term, alias: alias.split('|'), missing: true, near, go, field });
  search.push(
    M('Rename a Zone', 'rename zone|zone name|rename boundary', 'Name zones in the program that made the mesh, in the sketch, or on the CAD page.', 'bcs'),
    M('Species and Combustion', 'reacting flow|species transport|flame|eddy dissipation|burning|chemistry|reaction|premixed|non-premixed|pdf|combustion', 'The tracer shows how two streams mix, without reactions.', 'models', 'models.scalar'),
    M('Multiphase', 'VOF|volume of fluid|free surface|eulerian|mixture model|bubbles|sloshing|open channel|two phase|two-phase|surface tension', 'Particles follow the flow one way, which covers thin sprays and dust.', 'tracks'),
    M('Boiling and Condensation', 'phase change|evaporation|cavitation|melting|solidification|freezing', 'Nothing close yet.', 'models'),
    M('Radiation', 'thermal radiation|discrete ordinates|DO model|P-1|P1|surface to surface|S2S|view factor|solar', 'Use a heat transfer coefficient that includes radiation.', 'bcs'),
    M('Conjugate Heat Transfer', 'solid heat conduction|CHT|solid zone|shell conduction|thin wall|coupled wall|heat sink|fin', 'Set the wall temperature or heat flux directly.', 'bcs'),
    M('Moving Reference Frame', 'rotating zone|MRF|frame motion|multiple reference frame|sliding mesh|rotor|impeller|turbomachinery|mixing plane|propeller|stirrer', 'A wall can spin about a center, which covers cylinders, wheels and discs.', 'bcs'),
    M('Dynamic Mesh', 'moving mesh|6DOF|overset|chimera|remeshing|smoothing|FSI|fluid structure', 'A wall can slide or spin without changing the mesh.', 'bcs'),
    M('Detached Eddy Simulation', 'DES|DDES|IDDES|SAS|hybrid RANS LES', 'Use SST for averages or large eddy for resolved turbulence.', 'models', 'models.visc'),
    M('Realizable k-epsilon', 'realizable|realisable|rke', 'RNG k-epsilon is the closest.', 'models', 'models.visc'),
    M('Standard k-omega', 'wilcox|k-omega standard|BSL|GEKO', 'SST is the closest.', 'models', 'models.visc'),
    M('Sliding Mesh', 'sliding mesh|sliding interface|mixing plane|rotor-stator|overset|chimera', 'A rotating cell zone gives the averaged flow around a rotor.', 'cells'),
    M('Reynolds Stress Model', 'RSM|second moment closure|seven equation', 'SST is the closest.', 'models', 'models.visc'),
    M('Transition Model', 'transition|gamma-re-theta|intermittency|k-kl-omega|laminar-turbulent transition', 'All turbulence models here treat the boundary layer as turbulent from the start.', 'models', 'models.visc'),
    M('Coupled Solver', 'coupled|coupled scheme|pseudo-transient coupled', 'SIMPLEC is the quickest here.', 'methods', 'methods.scheme'),
    M('Density-Based Solver', 'density based|roe|AUSM|hypersonic|explicit solver', 'The pressure-based solver handles shocks with the ideal gas law; Mach 2 is checked.', 'material', 'material.density'),
    M('QUICK Scheme', 'quick|MUSCL|third order', 'Second Order Upwind is the closest.', 'methods', 'methods.mom'),
    M('Full Multigrid Initialization', 'FMG|full multigrid start', 'Hybrid Initialization does the same job.', 'init', 'init.mode'),
    M('Mesh Adaption', 'adapt|adaptive mesh|adaptive refinement|gradient adaption|AMR|y+ adaption', 'Change the element size or inflation layers and rebuild.', 'mesh'),
    M('Mesh Interface', 'non-conformal|nonconformal interface|interface zone|mesh merge', 'The mesh must be joined before you read it in.', 'mesh', '#files'),
    M('Porous Jump', 'thin porous|baffle|perforated plate|pressure jump', 'Mark a thin region as a cell zone and make it porous.', 'cells'),
    M('Fan', 'fan boundary|fan curve|exhaust fan|intake fan|performance curve', 'Put a momentum source in a marked region.', 'cells'),
    M('Wall Roughness', 'roughness height|sand grain|rough wall|roughness constant', 'Walls are smooth in every model here.', 'bcs'),
    M('Swirl', 'axisymmetric swirl|swirling flow|tangential velocity', 'Use a 3D mesh, where swirl needs nothing special.', 'mesh'),
    M('Real Gas', 'redlich-kwong|peng-robinson|NIST|refprop|equation of state', 'Only the ideal gas law is available.', 'material', 'material.density'),
    M('Acoustics', 'FW-H|ffowcs|noise|aeroacoustics|broadband noise', 'Nothing close yet.', 'monitors'),
    M('Heat Exchanger Model', 'heat exchanger|radiator|NTU', 'Make the core a porous zone with an energy source.', 'cells'),
    MR.desk ? { term: 'Parallel and GPU', go: 'ext:parallel', alias: ['parallel', 'HPC', 'cores', 'GPU', 'multi-core', 'processors'] } : M('Parallel and GPU', 'parallel|HPC|cluster|cores|MPI|GPU|multi-core|processors', 'The solver runs on one processor core in your browser.', 'run'),
    M('Parameter Study', 'design points|parametric|sweep|parameter set|DOE|optimisation|optimization|adjoint', 'A script can step through values one after the other.', 'do:script'),
    M('Report Document', 'report generator|html report|pdf report|summary report', 'Save pictures and plot data, or copy the report tables.', 'reports'),
    { ...M('Animation', 'solution animation|movie|video|frames', 'Transient results update on screen while they run; save pictures as you go.', 'do:image'), unless: () => !!MR.movie },
    M('Spectrum', 'FFT|frequency|strouhal|power spectral density|PSD', 'Read the period off the monitor plot, or copy its numbers.', 'monitors'),
    M('Batteries and Electromagnetics', 'battery|fuel cell|MHD|electric field|joule heating|electrochemistry', 'Use an energy source for known losses.', 'cells')
  );

  /* ---------- examples ---------- */
  const mat = (s, id) => {
    const m = (MR.materials || materials).find(m => m.id === id) || materials.find(m => m.id === id);
    for (const k of ['rho', 'mu', 'cp', 'kt', 'M', 'beta']) if (m[k] !== undefined) s.material[k] = m[k];
    s.material.name = m.name;
  };
  const coef = (zones, angle) => [
    { id: 'drag', name: 'Drag Coefficient', kind: 'coef', dir: 'drag', angle: angle || 0, zones },
    { id: 'lift', name: 'Lift Coefficient', kind: 'coef', dir: 'lift', angle: angle || 0, zones }
  ];
  // unit vectors of drag, lift and side force. In 3D they follow the directions under Reference Values; angle (degrees) turns the stream from drag towards lift
  MR.forceWays = (ref, dim, angle) => {
    const way = (t, d) => ((t = String(dim === 3 ? t || d : d)), [0, 1, 2].map(i => ('xyz'[i] === t.slice(-1) ? (t[0] === '-' ? -1 : 1) : 0))),
      a = ((+angle || 0) * Math.PI) / 180,
      s = way(ref && ref.along, '+x'),
      u = way(ref && ref.up, '+y'),
      drag = s.map((v, i) => v * Math.cos(a) + u[i] * Math.sin(a)),
      lift = u.map((v, i) => v * Math.cos(a) - s[i] * Math.sin(a));
    return { drag, lift, side: [0, 1, 2].map(i => drag[(i + 1) % 3] * lift[(i + 2) % 3] - drag[(i + 2) % 3] * lift[(i + 1) % 3]) };
  };
  const examples = [
    {
      id: 'street',
      title: 'Vortex street',
      text: 'Flow past a round bar at Reynolds number 100 sheds swirls from alternate sides. A transient run you can watch live, started from a wake that has already developed.',
      template: 'cylinder',
      params: { up: 6, down: 18, side: 6, n: 64, hw: 0.21, hmax: 1.5, nl: 7, first: 0.022, ratio: 1.25 },
      setup(s) {
        s.general.time = 'transient';
        Object.assign(s.material, { name: 'Scaled for Re 100', rho: 1, mu: 0.01 });
        s.methods.scheme = 'piso';
        Object.assign(s.controls, { u: 0.9 });
        Object.assign(s.conv, { cont: 2e-3 });
        Object.assign(s.run, { dt: 0.12, steps: 320, inner: 6 });
        Object.assign(s.ref, { rho: 1, U: 1, A: 1, L: 1 });
        s.init = { mode: 'saved', start: 'street' };
        s.monitors = coef(['body']);
      },
      auto: true,
      view: { field: 'vorticity', bands: 21, range: [-3, 3], zoom: { lo: [-2.2, -2.7], hi: [12.5, 2.7] } }
    },
    {
      id: 'airfoil',
      title: 'Airfoil lift',
      text: 'A NACA 2412 wing section at 5°, with lift and drag coefficients settling as it runs.',
      template: 'airfoil',
      params: { code: '2412', aoa: 5 },
      setup(s) {
        mat(s, 'air');
        s.models.visc = 'sa';
        s.bc.inlet.U = 50;
        Object.assign(s.bc.inlet, { TI: 1, mr: 3 });
        Object.assign(s.ref, { rho: 1.225, U: 50, A: 1, L: 1 });
        s.run.iter = 600;
        s.monitors = coef(['airfoil']);
      },
      view: { field: 'pressure-coefficient', range: [-2, 1], zoom: { lo: [-0.55, -0.5], hi: [1.15, 0.5] } }
    },
    {
      id: 'step',
      title: 'Backward-facing step',
      text: 'The classic separation test: flow leaves a step, curls back on itself and reattaches downstream.',
      template: 'step',
      params: { Li: 3, Lo: 16, n: 18 },
      setup(s) {
        Object.assign(s.material, { name: 'Scaled for Re 200', rho: 1, mu: 0.01 });
        s.bc.inlet.U = '6*(y-1)*(2-y)';
        Object.assign(s.ref, { rho: 1, U: 1, A: 1, L: 1 });
        s.run.iter = 500;
      },
      view: { field: 'x-velocity', lines: { line: { a: [0.4, 0.05, 0], b: [0.4, 1.95, 0] }, n: 16, both: true }, zoom: { lo: [-3, 0], hi: [11, 2] } }
    },
    {
      id: 'blocks',
      title: 'Heated blocks in a duct',
      text: 'Cool air passes four hot blocks, as on a circuit board. See which block runs hottest and where heat gets trapped.',
      template: 'fins',
      params: {},
      setup(s) {
        mat(s, 'air300');
        s.models.energy = true;
        s.bc.inlet.U = 0.6;
        s.bc.inlet.T = 300;
        Object.assign(s.bc.blocks, { thermal: 'flux', q: 300 });
        Object.assign(s.ref, { rho: 1.1614, U: 0.6, A: 0.02, L: 0.02 });
        s.run.iter = 500;
        // the flow behind the blocks never stops swaying a little, so the run ends when the temperature stands still
        Object.assign(s.conv, { reports: true, window: 200, within: 0.1 });
        s.monitors = [{ id: 'hot', name: 'Hottest Block Surface', kind: 'surface', zone: 'blocks', field: 'temperature', how: 'max' }];
      },
      view: { field: 'temperature' }
    },
    {
      id: 'tee',
      title: 'Mixing tee',
      text: 'A warm, dyed branch joins a cold main in turbulent water. Follow the temperature and the tracer to the outlet.',
      template: 'tee',
      params: {},
      setup(s) {
        mat(s, 'water');
        s.models.visc = 'ke';
        s.models.energy = true;
        s.models.scalar = true;
        Object.assign(s.bc['inlet-main'], { U: 1, T: 290, s: 0 });
        Object.assign(s.bc['inlet-branch'], { U: 1.5, T: 330, s: 1 });
        Object.assign(s.ref, { rho: 998.2, U: 1, A: 0.1, L: 0.1 });
        s.run.iter = 600;
        s.monitors = [
          { id: 'tout', name: 'Outlet Temperature', kind: 'surface', zone: 'outlet', field: 'temperature', how: 'mass' },
          { id: 'mix', name: 'Highest Tracer at the Outlet', kind: 'surface', zone: 'outlet', field: 'tracer', how: 'max' }
        ];
        // mass settles last by far; the mixing at the outlet is what this case is about, so the run ends when that stands still
        Object.assign(s.conv, { reports: true, window: 100, within: 0.05 });
      },
      view: { field: 'tracer' }
    },
    {
      id: 'nozzle',
      title: 'Venturi',
      text: 'Air speeds up through a throat and the pressure drops, the principle behind flow meters and carburettors.',
      template: 'nozzle',
      params: {},
      setup(s) {
        mat(s, 'air');
        s.models.visc = 'sst';
        s.bc.inlet.U = 10;
        Object.assign(s.ref, { rho: 1.225, U: 10, A: 0.00785, L: 0.1 });
        s.run.iter = 400;
      },
      view: { field: 'pressure' }
    },
    {
      id: 'ramp',
      title: 'Supersonic ramp',
      text: 'Mach 2 air meets a 15° ramp and forms a straight oblique shock you can check against theory.',
      template: 'wedge',
      params: { nx: 96, ny: 64 },
      setup(s) {
        mat(s, 'air');
        s.models.visc = 'inviscid';
        s.models.energy = true;
        s.material.density = 'ideal-gas';
        for (const z of ['farfield-inlet', 'farfield-top']) Object.assign(s.bc[z], { M: 2, T: 300, p: 0 });
        s.methods.scheme = 'simple';
        Object.assign(s.controls, { p: 0.3, u: 0.5, T: 0.8 });
        Object.assign(s.ref, { rho: 1.177, U: 694, A: 1, L: 1 });
        s.run.iter = 700;
      },
      view: { field: 'mach-number' }
    },
    {
      id: 'convection',
      title: 'Natural convection',
      text: 'One wall warm, one cool, and nothing else pushing the air. Buoyancy alone sets it turning.',
      template: 'cavity',
      params: { L: 0.1, H: 0.1, nx: 60, ny: 60, bias: 6 },
      setup(s) {
        mat(s, 'air300');
        Object.assign(s.material, { density: 'boussinesq', Tref: 300 });
        s.models.energy = true;
        s.general.gravity = [0, -9.81, 0];
        Object.assign(s.bc['wall-left'], { thermal: 'temp', T: 305 });
        Object.assign(s.bc['wall-right'], { thermal: 'temp', T: 295 });
        s.methods.scheme = 'simple';
        Object.assign(s.controls, { p: 0.3, u: 0.6, T: 0.9 });
        Object.assign(s.ref, { rho: 1.1614, U: 0.1, A: 0.1, L: 0.1 });
        s.run.iter = 500;
      },
      view: { field: 'temperature', lines: { line: { a: [0.003, 0.05, 0], b: [0.05, 0.05, 0] }, n: 9 } }
    },
    {
      id: 'pipe',
      title: 'Turbulent pipe',
      text: 'Water in a smooth pipe at Reynolds number 100,000. The pressure drop should match the textbook friction factor.',
      template: 'channel',
      params: { kind: 'pipe (axisymmetric)', L: 5, H: 0.05, nx: 120, ny: 14, bias: 1.5 },
      setup(s) {
        mat(s, 'water');
        s.models.visc = 'ke';
        s.bc.inlet.U = 1.005;
        Object.assign(s.ref, { rho: 998.2, U: 1.005, A: 0.00785, L: 0.1 });
        s.run.iter = 300;
      },
      view: { field: 'velocity-magnitude', stretch: true, plot: { a: [4.8, 0, 0], b: [4.8, 0.0499, 0], field: 'x-velocity' } }
    },
    {
      id: 'bend',
      title: 'Pipe bend in 3D',
      text: 'Slow water rounds a 90° bend and swirls into a pair of vortices. Turn it with the mouse and cut through it.',
      template: 'elbow',
      params: { n: 32, ns: 56 },
      setup(s) {
        mat(s, 'water');
        s.bc.inlet.U = 0.01;
        Object.assign(s.ref, { rho: 998.2, U: 0.01, A: 0.00196, L: 0.05 });
        s.run.iter = 200;
      },
      view: { field: 'velocity-magnitude', opacity: 0.25, lines: { zone: 'inlet', n: 28 }, planes: [{ origin: [0, 0, 0], normal: [0, 0, 1] }] }
    },
    {
      id: 'filter',
      title: 'Filter in a duct',
      text: 'A porous plug evens out a lopsided stream and costs pressure. Shows how to mark a region and give it resistance.',
      template: 'channel',
      params: { L: 1, H: 0.2, nx: 90, ny: 28, bias: 3 },
      ops: [{ op: 'mark', name: 'filter', expr: 'x > 0.45 && x < 0.55', type: 'fluid' }],
      setup(s) {
        mat(s, 'air');
        s.bc.inlet.U = '0.3*(1+0.8*cos(15.7*y))';
        s.cells.filter = { porous: true, perm: 2e6, C2: 20 };
        Object.assign(s.ref, { rho: 1.225, U: 0.3, A: 0.2, L: 0.2 });
        s.run.iter = 300;
      },
      view: { field: 'velocity-magnitude' }
    }
  ];

  /* ---------- what this version cannot do; add-ons strike lines out by id ---------- */
  const limits = [
    ['multiphase', 'Free surfaces, bubbles, boiling or any flow of two fluids at once. Particles follow the flow but do not push back.'],
    ['reactions', 'Combustion and chemical reactions.'],
    ['solids', 'Heat conducted through solid parts joined to the fluid.'],
    ['radiation', 'Thermal radiation.'],
    ['rotation', 'Rotating zones, sliding or deforming meshes. A single wall can spin or slide.'],
    ['cad', 'Meshing complicated CAD. One closed STL part in a tunnel works; assemblies do not.'],
    ['transition', 'Predicting where a boundary layer turns turbulent.'],
    ['roughness', 'Rough walls.'],
    ['size', MR.desk ? 'Meshes beyond the memory of one computer.' : 'Very large meshes. In the browser it runs on one processor core, so a few hundred thousand cells is the practical limit.'],
    ['signoff', 'Certified results. Check anything that matters against a second method or a test before you rely on it.']
  ].map(([id, text]) => ({ id, text }));

  /* ---------- writers that come with the engine ---------- */
  MR.exporters = MR.exporters || {};
  MR.exporters.msh = MR.exporters.msh || {
    label: 'Mesh (.msh, ASCII)',
    ext: 'msh',
    kind: 'mesh',
    make: c => MR.writeMSH(c.mesh, Object.fromEntries(Object.entries((c.setup && c.setup.bc) || {}).map(([k, b]) => [k, b.type])))
  };

  /* ---------- a developed flow to start from: values on two small grids, rings around the bar and a rectangle over the wake ---------- */
  MR.starts = {
    street: {
      far: { x0: -2.5, x1: 18, y0: -3, y1: 3, nx: 75, ny: 25, lo: [-0.2269, -0.5841, -0.6767], hi: [1.3559, 0.5354, 0.5873], d: 'yH2SyXyRynuQy3uOzHqMzXmKznmI0HqG0XqE03uC1H2A1X5/1YB/1YF/1YJ/1IOA1ISC1ISD1ISE1YSF1YSG1oaH14iH14mH1oyI1Y6I1JCJ0pKJz5SKzZOKypKLyJCMx4+MxoqMxIeOxYONxX+Nx3qOynmOznaO0XeO1XqN136N2ICM14aN1Y2P1o6M05CM0JKOzpKNypGNyZCOx46NxYqNxIiOw4SNw3+NwnyNxXeMx3OMy3KM0XKK1HOJ1nmK2X+J2YeJ2I6J1pKK1JSI0ZSIz5OIy46JyIqJxoaJw4OJyHyTyHuSyXqQynmOzHiNzXeKz3eI0XeF03iC1HqA1Xx+1n591oB81oJ91oN+1YR/1YSB1ISC1ISE1YOF1oSG14aH2IeH2IqH2I2H15CH1ZOJ0paJ0JeJzZeKypWLx5SMxJGMw4yOwoiOwoKOwn2PxXmPyXWPzXGO0nKO13WN23mM3YKL24eM2pCM15SM1JeMz5eNzJeNyZaNxpONw5GNwY6Nv4mNvYaOvn+NwHeNw3CMxmuLy2iL0mmK1m+J23aJ3H+J24qI2pKI2JeI05mI0ZaIzZWJyZWKxZCKwISLvoCMx3uUyHqTyXmRynePy3aNzXWKz3WH0nSE1HaB1nh+13p72H162IB62IJ614R71oV91YWA1YSC1YOE1oKF1oKG2IOH2oaH24qH246H2pOI15eH05qJ0JuKzZuKypqLxpiMw5ONwI+Ov4mOv4KOvnqPwXWPxG+PymuOz2mN12+N3XaN4IGN4oqJ4JOI2pmM1pyK0p+JzJyLyJuMw5iMwJWMvZGNu4yMuoWNun2OvXSMwGyNxGOOzGGL0mGL2GeK3HGJ4H2G3oyI3ZOG2ZuH056J0JyJy5qJx5iKwIuIvoeJvIOKx3uVx3mUyHiTyXWRy3SOzXOLz3GI0nKD1nN/2HZ72Xh42n132oB22YN32IZ41od81YZ/1ISB1IKE1YCG13+H2oGH3ISH3oqH3ZCH3JaH2puG1p2I0aCJzaCKyJ6LxJyMwZeMvZGOu4uOuoKOu3qOvHKOv2mOxGKOzGCN1GKL3G2K4n6K5YqJ45eI3Z6K2KKJ0qWJy6KLx6OLwp6LvZiNupaNuI6Nt4WNt3yNu3GMvmqMxF2NzVqK0lWK2F+J3m6G4H2F34uG3ZuH2KGG0qSIzqWHx6GJwJOGvo+HvIqHu4aIxnqXxniWx3aUyHOTynKQzG+Mz22H022C12592nJ33Xd03n1y3oJx24Zz2Yh21ol61Ih+04SB04CF1H2H13yI23yI34KJ4oiG45CF4ZmG3p+G2KSG06eIzaeJx6SKwqGLvpyMupSNt42OtYSOs3uPs2+PtWSOu1qNxFOLz1aK22OJ4nOG5YyG5ZuG4KaH2auI0qyJyquMxaiMwaOLup6OuJiNt46MtISNt3qMu2mLv12LxVaLzk6H01GG2FuG3mqC3nuD3ZGE2p+D1qeF0KuHzKqGxaiKwqSKvZKFu46GuYmGxXqYxXeYxnWWx3KVyG6Sy2uOz2mI1GiB2Wl53W1y4XRt4nxq4oJq34ps241y1o530ox9z4eDz4CH0nqJ2XOJ33SI5XqG6YOE6JGD55yD4qaD2q2E1K+Gza6IxqyJwKiLuqKMtZuNsJGNrIeOqnyOqmyNrl2MtVGLv0eJyUiI1FOD3mmD5oZ/5qOC4a6E2LaG0raGyrWIw7CJvauLt6WMtJ2LsJKNsoSNtHaKt2SNvlSJw0yJy0SH0UeE11OD3WKA3HuB3ZF+2KaD1K6DzbWGybGGw62Iv6qHvpqEuZGEt42Ew3qaw3eaxHWaxXCYxmuVyWeRzWKK1GCA3GF14mds53Fl6Hth54Zi5I5k3ZVr1ZZ0zpB9yoiEyn+Lz3SO1WyO4W6M7HaI94J99pR+8aJ96a9/3baC1LmEy7iHw7aIvbCKtqmLsKGMqpmNpYyMo32MpmqLrleJtUWJvzuHyDmF00aD22CA44B646B73reA2L+C0MGEyL2HwraIu7KItKyKsZ+KrJSMroSLsm+JtV+MvVCJwkWHxz6HzkOD1E2A1mB/13t+2JV71KeA0bWByrmDxLmGvrSHurCHtpuHs4aGsXCFwnucwXedwXSdwW+cwmmaxWKVy1qN1FaA31Zv6F9h72xY8XtU74lV65ZY4aFj1aFvypx7wo+Gvn2OvmyRxV+RzFqO2mGD7Hd79JF59ax17b944cV91ceAycOFwL6HuLmJsbKJqauKoaGLnZCKn3iKpWCLrUuJtjyGvjCFxy2BzTh+1lZ423943KB52rx61Ml/zMqCxcaFvsCHt7iJsbCJrKSKq5OKq4CKr2qKs1eJuEmJvjuGwjmDxzuBzEh9z1570Xt50JZ7zq18yryAxcGCv8CFuruHtLWIrqGKqIONpnaOwXufwHigv3WgvW+hvmegv12cxVCT0EWB4kNm8lJR+mdG/HtC+JBC76NK5K9Wz7VnwKx7r5uJpYOTmXCWlFyVnUqOskiCzFt134Bw7Kxs6slw4dd31Nd8yNGBvcqEtMOGrL2Ho7WIm6eImJCHnXCHpVSGrkCFtTOEuyaCwSR9xzJ5zU500ntx06Vx0cJ2y9F8x9OAwM+DucmFs8KGrbiHqamHp5SHqH2IrGaHsFGHtUKHuTeEvTKCwDZ/xEN7xlx5x3p4x5h5xbF7wsF/vseBuseEtcKGr7iKqZiJp4uLpX+Mv32hvnqjvHekunGmt2iot1unuUafxyuH5yFV/0At7Wwr2oQw1ZQt17AyzshDts9dosl1hrOJbZ6TXH2TYlOQcDWKhiiAojlzvWRm0p5h2stm2eRvz+Z4xeB+udeCsM+Dp8mEnMKEla6DloyCnGaCpUmDrTeDtCyBtyKAuxx7vit2wUlxxXduxqZwxcRzxNd5wNp+u9aBtdGDr8qEqb+Fpa6FpJSFpXmFqWCFrUuFsTyEtTKDty6BuTN+ukB7vFp4vXl3vZp4u7N6u8V9uMyBtcyDsceGrr+IqrKFppOIpIeKvn+ivH2luXqotXWssGyxql61pkKzrQ2ZtwkzJIcANIcgRXotZIMme6UfgdIweulQYuVqQ9h8OrCCQnaCVUGBZB9/cQ56hBdwm0Rjs4ZdwcNgyOZqxfFzv+x7tuJ+rduAo9aAmc1/lLJ9loZ8nVx9pj1+rS6Asid/tB99tBt6tSZ1tkZwuXNtuaRvu8dzvNp4ud99ttx/stiBrNKCp8aCo7CCopOBpHSCp1uCq0aDrziCsS6CsyuAszF+skB7s1l5s3h4s5l5tLR7tMd+s8+AsNCDrs2ErceDqrWCppyGo4+IvYKku4Gnt4Crsnuwqne4nm3Di1PQag7MJYVMJYVMJYVMHmAvJmgqKpciMNIrI/lBHv9aHuZjMqJmSlhqYipwcRB0dQR1dABwgylmlmtfqLFjs+Bpt/NytvR4sex8quZ9oOV8mNZ5lbJ3mIB2oVB3qTN6ryh8sSN9sR98rhp7rCl2rEZzrHRxrqJxr8N0std4tN98s+B+r95/q9iAp8p/o7J+o5R+pHN+p1Z/qkKArjSBry6BryyArTN+rUB8rFp7q3l6q5h7rLN8rsZ/rs+BrdKDrM+DrcuBq7iAqaZ/o5eFvYWluoSotoSssIWzqIO8mYPLfIHgM4D/JYVMJYVMJYVMI2w/DnI8AJo5AM89BvdHFfROMsdKUHxLbDhVexVkhgduhAdzfAdyeR1ugldokp1moNNsqvBzrfV5rPF7qPB6oO94m9x0nK9woXZvqEdyryt2siN6siR8sCN9rCJ7pyx5pEh2pHJ0pZ51qb93rdR6r918sOF+ruJ+q919qM58prR6ppJ6p3B6qlJ8rT5+rzN/ry6ArS6AqzWAqEN/p1t+pnl9p5d+qLF/qsSBq8+Cq9ODq9CDqsWCq6+Bq5mArIN/vYikuomot4qssY2yqpG6nZnGibHVZvDWJYVMJYVMJYVMIYBLFIlNDKVQEcJVJttPR89FaJw8hFg+lyJLnQhfngVulhF2ihh4fCB3eEp0g4lxksF0nuR4p/F6qfN7pvd5o/Z2o95upqtrrG5qsz5utyZ1uCJ5tSd+sSh+qyl+pTN9oUx7n3F6oZl6pbp8qs59rtp+sOJ+sOR+ruF9rNB5rLZ4rJF3rWx3r095sTt8sjJ/sDCArjKBqjmCp0eBpF2Bo3iBpZWBp6+CqcKDqs6Eq9OFq9KFq8iEsLaDs5x/o4OGvouku4ymuI+qtJSvr5u0qKm6osO7pvenq/hPJIMnLoVDMoVPNohYQZ5dULNearVTh6JFpXk7uURAwBxOuwxlshBxpR56mCx/hzSAe0h+fnt8iq98l9V+oul9p/J9qPl6qfV0rdhttaFou2ZpwDhuwSZ1viZ7uSt+tDCArTKBpTqAoE+AnXB/oJZ/pLSAqsqAr9aAsd+AsuZ/tON8s9N5tLZ2tZF0tmt1t014uDp7tjF/tDOCsDaDrD6Ep0mEpV6EpHiEpJSFpqyGqcCGq82GrNKHrdGHrcaHsrOEq5CCqX6Fvo2jvZClu5OnuJiqtaGttK2utcGpwN2V3Olr8M9L1ahMuZNVpY9coJRgpJletJhVy4BI3FxG4zpM2yJazh1qviJ2sC9/oz6ElEqGhVSGf3WFhaCEk8WEnd6Dpe2Aq/Z8se92us9uxJdpzV1pzjdwyip3xCx9vjOBtzmDrzyEqEOEoVWEnnCDoJCEpa2Dq8GDsdGDtNyBt+KAuuB8vNJ5vrZ1v490wGp1v0x5vzt8vDaAuDiDsz2FrkOGqlCHpmGHpXiHppKIqKmIq7yIrcqJr9KIr9GIr8iKs7CFsIyBrnqEwI+hvpGjvZWkvJumu6KmvK2kwbqcysaO2sp46cFn8bJf8aVf7pxh6Zdi8JBh8YVY9nJY+VlV8UJe4zRn1DFwxDZ6tkCCqk2HoFuKlGeLiHiMhpWMj7aKm9GHpeSFr+qBu+F6ycBy1olu3Flv2jt00zJ7yjaAwjyDukKGskiIq06HpVyHonGHo42Hp6WHrbmGs8qFuNaEvd6Bwdt+xc16yLF3yo52y2t2yVB6xUB/wTuBvD6Et0KGskqIrVSJqmWJqHiKqY+Kq6WLrreKsMaLs86KtNCKs8yMuJl8toiAs3aEwZCfwJKgwJehwJuhwKKgwqmdx7GXz7eM2bl/4rNz6atr7aNo8Jto9JRn9Y5l+X9k+XFj919j7lBp4Uhx00V2x0d9u0+DsVqIqWaLoXWOmYSPk5OOkqyPm8OMp9SKt9qFx8yB26t15YBy51l24kV62D5/zkCExUeGvkyHtlCJr1WJqWOJpXOJpoeJqp2JsLKJtsKIvNCGwdiEyNWBzcd90a161Ip51G160VR9zUaAx0KDwEWHu0uItVGJsFyLrWiLq3mMrI2MrqGNsrWMtMGNt8yMu8+Kvc+IxbSEu4N/uXKDw5GewpOewpaew5udxKCcxqWZyqqT0a6L2K6C3qt65KV06J9w65du7ZJt8Ihs8X5q8HJr7Ght5WBw21h30VZ8yViBwF2Ft2aLsnCNrn+Pq42SppyRpamRqrmRssKPwsOJ1baF5Zl/7Ht+7GB+5FKA2k6F0U6HyFGIwVWKulmLtGCMrmiKqXSNqYSMrZiLsaqLt7uKvsiIxs6Gy86F0sGC16aA3o5723B81lmC00uBzUyFxU2JvlCKuVmKs16Lr2mNr3qMrYmPs52NtK2PuryOvsaNwcyLxseKy7CIz5eJ036JxJGcxJOcxZabxZmax52ZyaCWzaSR0aaL16aE3KR+4KB55Jp155Vz6Y5y6odx6n5x6HVy5m1z4GZ32mF60l1/y2CDxGSHvmuKuXSNtoCPt42RtZuSuaaRwa+RyLSO1a+L5KGI64+D7nWE6mWD4luF2leH0VeJylmKw12LvmKLuGeNs26MrneNroaMrpKMs6WMuLSMv7+Lx8iIzcSI1ruF26OD34qA4G+A212G1lWFzlKJx1SKwVmMvF6LtmWNsm2PsXmNsImQtZmMt6mPvbiPw8GNx8SNzMGL0LCN056M1piJxZCaxZOaxpWZx5iYyZqWy52TzqCQ0qGL1qCG2p+C3Zt+4ZZ645F45Ix35YZ25YB25Hl34XF43Wx62Gl90miAzWiEx22GwnKKv3mNvYOOvYyQwJiQxJ+RyqeQ1qSP3aKN5ZiK6oeI6XuI5W6H32aI12GK0WGJymGLxWSMv2iNum6OtnSNtH2NsoWNspCNtZ6NuauMwLaLyLyKz7mJ2bCE3Z2E3oOH4HGE3GWG1l6J0FyLy16Kw2KOv2aOvGuNtnOQtnuPtomOt5aQu6SPv7GPxbqOyryOz7uM062N15qJ2ZOIxpCZx5KZx5SYyJaXypiUzJqSzpuQ0pyL1ZuH2JmE25eB3pN935B84Yt64YZ64YB54Ht63XZ82nN91m9/0m6Czm+FyXKIxnaJxH2LwoONwYuPxZGQyJiQzp2Q1ZuO3JmN4I+N44aJ4nyJ33SK2m+K1WqL0GiLy2iMxmuNwW6NvnOOu3mNuH+OtoaOt4+NtpuQu6SOwqyMyLCP0LCN2aSJ3peJ4YeJ4nSI3mmH12eK02aKzGSLxmqNwmmNvm+OuneOuHuPuIePuZOPvZ2PwqqOxbORzreN1LuO2JyJ2pWI3I6Hx4+Yx5GXyJOWypWVy5aTzZeRz5iO0pmL1JiI15aF2ZWC25KA3Y5+3op93oZ93oF93Hx92nl/2HZ/1HOC0nODznSFynaIyHqJxn2LxYONxoqPyZCPy5OOz5SP05SO2JON24yM3oaK3X6L2neM13KL1G+L0G6My2+Nx3CNxHONwHeOv3yNu4KPuoiPuo+OupeQvaCQxKWNyqiO0aWP2ZyM35KK4IGM33iL3XCJ1myL0WyMzWuMyG+Nw3GOwXONvXmOun6Qu4eOu4+QvpiQw6ONxqqQzrCM1qyK2peI3JCH3omGx4+XyJCWyZKVypOUy5SSzZWQz5WO0ZWL05WJ1pOH15GE2Y+C2oyB24mA24V/24J/2n+A2XyA13mB1HeD0neEz3iGzHmIynyJyH+LyIOMyYiNyoyNzI+P0JGO05CO1o+N2IuO2oWL2X+M2HqN1XaM03SMz3SMy3ONyHSNxXeOwnmOwH+PwIOPv4mPv4+PwJWOxJqOyJ6OzaGN1ZuL2ZeM3I2L3IKL3X6M2XWM1XKN0XGNznKOynOOxnaPxHmPwHuPv4CPv4ePvY2Qv5WQw5+PyKKOzqaN1aiL2p6K34uG4YSFyI6WyY+VyZCUypGTzJKSzZOQz5OO0ZOM0pKK1JGI1o+G146E2IuD2YiC2YaB2YOB2ICC132B1X2D03uE0XmEz3uGzXyIy32JyoGKyoSLyoaMy4mNzYyNz4yO0oyN1IuN1YmN1oOO14CL1X6N03uN0XeMzneNy3eOyXiNx3qOxH2OxICPw4SOw4qOxIuPxo+Px5OPypWP0JiM0paM1ZGN2YmN2YWM2ICM1XqO1XiN0neN0HeOzHiOyXuPx3yPxX+Pw4GQwoaPwo2PwpOPxZmPyJ2Oy6CN0ZqO1ZeO2ZON3ZCN' },
      ring: { r0: 0.5, r1: 1.7, nr: 13, na: 48, g: 1.22, lo: [-0.235, -0.6902, -0.6771], hi: [1.3617, 0.6464, 0.6179], d: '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' }
    }
  };
  // lay a stored flow over the engine's own first guess, blending into it at the edges
  MR.startFrom = function (S, id) {
    const d = MR.starts[id];
    if (!d) return false;
    const read = g => {
        const s = atob(g.d);
        return (i, k) => g.lo[k] + (s.charCodeAt(3 * i + k) / 255) * (g.hi[k] - g.lo[k]);
      },
      far = read(d.far),
      ring = read(d.ring),
      { x0, x1, y0, y1, nx, ny } = d.far,
      { r0, r1, nr, na, g } = d.ring,
      grow = g ** (nr - 1) - 1,
      ease = t => ((t = Math.max(0, Math.min(1, t))), t * t * (3 - 2 * t)),
      four = (get, i, j, i2, j2, a, b, k) => (1 - b) * ((1 - a) * get(i + j, k) + a * get(i2 + j, k)) + b * ((1 - a) * get(i + j2, k) + a * get(i2 + j2, k)),
      { cx, cy } = S.g;
    for (let c = 0; c < S.m.nc; c++) {
      const x = cx[c],
        y = cy[c],
        r = Math.hypot(x, y),
        q = ease((r - 0.82 * r1) / (0.18 * r1)), // 0 on the rings, 1 on the rectangle
        w = q * ease((x - x0) / 1) * ease((x1 - x) / 2) * ease((y - y0) / 1) * ease((y1 - y) / 1),
        out = [0, 0, 0];
      if (q < 1) {
        const a = Math.max(0, Math.min(nr - 1.001, Math.log(1 + ((r - r0) / (r1 - r0)) * grow) / Math.log(g))),
          t = ((Math.atan2(y, x) / (2 * Math.PI) + 1) % 1) * na,
          i = Math.floor(a),
          j = Math.floor(t);
        for (let k = 0; k < 3; k++) out[k] += (1 - q) * four(ring, (j % na) + 0, i * na, ((j + 1) % na) + 0, (i + 1) * na, t - j, a - i, k);
      }
      if (w > 0) {
        const a = ((x - x0) / (x1 - x0)) * (nx - 1),
          b = ((y - y0) / (y1 - y0)) * (ny - 1),
          i = Math.min(nx - 2, Math.floor(a)),
          j = Math.min(ny - 2, Math.floor(b));
        for (let k = 0; k < 3; k++) out[k] += w * four(far, i, j * nx, i + 1, (j + 1) * nx, a - i, b - j, k);
      }
      const keep = q * (1 - w / (q || 1));
      S.u[c] = out[0] + keep * S.u[c];
      S.v[c] = out[1] + keep * S.v[c];
      S.p[c] = out[2] + keep * S.p[c];
    }
    S.props(1, true);
    S.applyBC();
    S.flux(true);
    S.have = false;
    S.saveOld(true);
    return true;
  };

  /* ---------- names: one style for everything on screen, add-ons included ---------- */
  const UNIT = /^(in|ft|yd|mi|mil|mph|kn|lb|lbf|oz|dyn|erg|cal|kcal|gpm|cfm|psi|psf|rpm|deg|rad|bar|atm|torr|poise|slug)$/;
  const SMALL = /^(a|an|the|of|in|on|at|to|by|for|from|with|and|or|per|as|than|but|nor|via)$/,
    US = [[/metre/g, 'meter'], [/Metre/g, 'Meter'], [/olour/g, 'olor'], [/\bcentre/g, 'center'], [/\bCentre/g, 'Center'], [/litre/g, 'liter'], [/fluidised/g, 'fluidized'], [/optimis/g, 'optimiz'], [/apour/g, 'apor'], [/luminium/g, 'luminum'], [/\bGrey/g, 'Gray']];
  // "Second-order upwind" -> "Second-Order Upwind"; symbols, units and words with capitals stay as they are
  MR.titleCase = function (s) {
    if (typeof s !== 'string' || !s) return s;
    if (!/\s/.test(s) && (/[/²³·°]/.test(s) || UNIT.test(s))) return s; // a unit
    const units = /\([^()]*\w\/\w[^()]*\)/.exec(s); // units in brackets
    if (units) return MR.titleCase(s.slice(0, units.index).trimEnd()) + ' ' + units[0] + MR.titleCase(s.slice(units.index + units[0].length));
    for (const [a, b] of US) s = s.replace(a, b);
    let first = true;
    return s.replace(/[\p{L}\p{N}][\p{L}\p{N}'’²³ⁿ+]*/gu, (w, at) => {
      const start = first || at + w.length === s.length || /[:(]\s*$/.test(s.slice(0, at)),
        joined = /[-–/]$/.test(s.slice(0, at));
      first = false;
      if (s[at - 1] === '.' && at > 1) return w; // a file ending
      if (/^[xyz]$/.test(w)) return w.toUpperCase();
      if (/[A-Z\d]/.test(w) || /^[a-z]$/.test(w) || /^[α-ωͰ-Ͽ]/.test(w)) return w;
      if (/^(epsilon|omega|theta|kappa|tau)$/.test(w) && joined) return w;
      if (/^(rad|kg|mm|cm|km|rpm|psi|bar)$/.test(w)) return w;
      if (!start && SMALL.test(w)) return w;
      return w[0].toUpperCase() + w.slice(1);
    });
  };
  // for the pages add-ons draw themselves: buttons, labels, table heads and choices are names too. Sentences, and names of zones, are left alone
  MR.named = (tag, kids, props) =>
    /^(button|label|h3|h4|th|legend|option)\b/.test(tag)
      ? kids.map(k => (Array.isArray(k) ? MR.named(tag, k, props) : typeof k === 'string' && /^\p{Lu}/u.test(k) && k.length < 48 && !/[.?!:;,]( |$)/.test(k) && !(props && props.value === k) ? MR.titleCase(k) : k))
      : kids;
  // the usual names for what the add-ons bring; their own names stay searchable
  const PANEL_NAMES = {
    species: ['Species', 'models'],
    vof: ['Multiphase', 'models'],
    multiphase: ['Multiphase', 'models'],
    radiation: ['Radiation', 'models'],
    particles: ['Discrete Phase', 'models'],
    injections: ['Injections', 'models'],
    melt: ['Solidification and Melting', 'models'],
    thermal: ['Heat Transfer', 'models'],
    motion: ['Dynamic Mesh', ''],
    devices: ['Fans and Porous Jumps', ''],
    adapt: ['Mesh Adaption', '']
  };
  const FIELD_NAMES = {
    'models.nearWall': 'Near-Wall Treatment',
    'models.prodLimit': 'Production Limiter',
    'material.mu0': 'Zero-Shear Viscosity',
    'material.muInf': 'Infinite-Shear Viscosity',
    'material.K': 'Consistency Index',
    'material.n': 'Power-Law Index n',
    'material.cpModel': 'Specific Heat Cp',
    'material.ktModel': 'Thermal Conductivity',
    'motion.on': 'Dynamic Mesh',
    'melt.on': 'Solidification and Melting',
    'particles.on': 'Discrete Phase',
    'particles.coupling': 'Interaction with Continuous Phase',
    turbBy: 'Turbulence Specification Method',
    Lt: 'Turbulent Length Scale',
    Dh: 'Hydraulic Diameter',
    kin: 'Turbulent Kinetic Energy',
    ein: 'Dissipation Rate (Epsilon or Omega)',
    weight: 'Flow Rate Weighting',
    data: 'Profile'
  };
  const OPTION_NAMES = {
    mode: { data: 'Profile' },
    'models.visc': { rke: 'k-epsilon, Realizable', kw: 'k-omega, Standard', bsl: 'k-omega, BSL', sstdes: 'Detached Eddy, SST k-omega', sades: 'Detached Eddy, Spalart-Allmaras', smag: 'Large Eddy Simulation (Smagorinsky)', dsmag: 'Large Eddy Simulation (Dynamic Smagorinsky)' },
    'models.nearWall': { 'wall-function': 'Standard Wall Functions', 'two-layer': 'Enhanced (Two-Layer) Treatment' },
    turbBy: { ratio: 'Intensity and Viscosity Ratio', length: 'Intensity and Length Scale', diameter: 'Intensity and Hydraulic Diameter', values: 'k and Epsilon or Omega' }
  };
  const VISC_ORDER = ['inviscid', 'laminar', 'sa', 'ke', 'rng', 'rke', 'kw', 'bsl', 'sst', 'sstdes', 'sades', 'les', 'smag', 'dsmag'];
  // a new setting for an existing panel goes next to what it belongs to: [its path, the setting it follows]
  const NEXT_TO = [
    [/^models\./, 'models.visc'],
    [/^material\.rho/, 'material.rho'],
    [/^material\.(mu|lambda$|a$|tau0$|K$|n$|m$)/, 'material.n'],
    [/^material\.cp/, 'material.cp'],
    [/^material\.kt/, 'material.kt']
  ];
  // sentences from add-ons: the names of pages as they are on screen, and one spelling
  const SAYS = [[/\bParticles and droplets\b/g, 'Discrete Phase'], [/\bunder Boundaries\b/g, 'under Boundary Conditions'], [/\bunder Material\b(?!s)/g, 'under Materials'], [/\bunder Methods\b/g, 'under Solution Methods'], [/\bunder Controls\b/g, 'under Solution Controls'], [/\bColumns of numbers\b/g, 'Profile'], [/\bThe (forces|coefficients|values|fluxes) is\b/g, 'The $1 are']];
  MR.wording = s => {
    if (typeof s !== 'string') return s;
    for (const [a, b] of SAYS.concat(US)) s = s.replace(a, b);
    return s;
  };
  function rename(f) {
    if (!f || f.named) return f;
    if (f.help) f.help = MR.wording(f.help);
    if (f.type === 'note') return (f.label = MR.wording(f.label)), (f.named = true), f;
    f.named = true;
    const was = f.label,
      path = f.path || '';
    let to = FIELD_NAMES[path] || MR.titleCase(was);
    if (/^Returning /.test(to)) to = 'Backflow ' + to.slice(10);
    to = to.replace(/\bTurbulence Intensity\b/, 'Turbulent Intensity');
    if (to !== was) {
      f.label = to;
      f.alias = (f.alias || []).concat(was);
    }
    const own = Object.getOwnPropertyDescriptor(f, 'options'); // some add-ons work their list out when it is asked for
    if (own && !own.get && Array.isArray(f.options)) f.options = f.options.map(o => [o[0], (OPTION_NAMES[path] && OPTION_NAMES[path][o[0]]) || MR.titleCase(o[1]), ...o.slice(2)]);
    if (path === 'models.visc' && f.options) f.options.sort((a, b) => (VISC_ORDER.indexOf(a[0]) + 1 || 99) - (VISC_ORDER.indexOf(b[0]) + 1 || 99));
    return f;
  }

  /* ---------- assemble, then add what the add-ons bring ---------- */
  MR.schema = { panels, bc, bcTypes, cell, fields, search, examples, limits };
  MR.defaultMaterials = materials;
  function join(old, list) {
    let slot = null; // where the setting before this one went, so its notes stay with it
    for (const f of list || []) {
      if (f.path === 'models.viscousHeating') continue; // the solver does this itself now: models.heating
      const i = f.path ? old.fields.findIndex(q => q.path === f.path && q.type === f.type && (!q.show || !f.show || f.options)) : -1;
      if (i >= 0) {
        if (f.options && old.fields[i].options) {
          old.fields[i].named = false;
          for (const o of f.options) if (!old.fields[i].options.some(q => q[0] === o[0])) old.fields[i].options.push(o);
        } else old.fields[i] = f;
        slot = f.path ? (NEXT_TO.find(n => n[0].test(f.path)) || [])[1] || null : slot;
        continue;
      }
      if (f.path || f.type === 'heading') slot = f.path ? (NEXT_TO.find(n => n[0].test(f.path)) || [])[1] || null : null;
      let at = -1;
      if (slot) old.fields.forEach((q, k) => (q.path === slot || q.slot === slot || (at === k - 1 && q.type === 'note' && !q.slot)) && (at = k));
      if (at < 0) old.fields.push(f);
      else old.fields.splice(at + 1, 0, Object.assign(f, { slot }));
    }
  }
  MR.schemaMerge = function () {
    const S = MR.schema;
    for (const x of (MR.schemaExt || []).splice(0)) {
      for (const p of x.panels || []) {
        const old = S.panels.find(q => q.id === p.id);
        if (!old) S.panels.push(p);
        else {
          // same id as an existing panel: its fields join that panel; a select with a known path adds its options
          join(old, p.fields);
          if (p.alias) old.alias = (old.alias || []).concat(p.alias);
          if (p.note && !old.note) old.note = p.note;
        }
      }
      for (const t in x.bc || {}) {
        const box = { fields: S.bc[t] || (S.bc[t] = []) },
          n = x.panels && x.panels[0] && PANEL_NAMES[x.panels[0].id],
          own = x.bc[t];
        // a part of its own gets its own heading; extra ways to give speed or turbulence join those sections
        if (n && n[1] && own[0] && own[0].type !== 'heading') box.fields.push(F('', n[0], 'heading'), ...own);
        else if (own[0] && own[0].type === 'heading') box.fields.push(...own);
        else {
          const turb = own.filter(f => /^(turbBy|Lt|Dh|kin|ein)$/.test(f.path || '')),
            rest = own.filter(f => !turb.includes(f)),
            put = (list, after) => {
              let i = box.fields.findIndex(f => f.type === 'heading' && after.includes(f.label));
              i = i < 0 ? -1 : box.fields.findIndex((f, k) => k > i && f.type === 'heading');
              const known = f => f.path && box.fields.find(q => q.path === f.path && q.options && f.options);
              for (const f of list.filter(known)) for (const o of f.options) if (!known(f).options.some(q => q[0] === o[0])) known(f).options.push(o);
              list = list.filter(f => !known(f));
              i < 0 ? box.fields.push(...list) : box.fields.splice(i, 0, ...list);
            };
          const profile = f => t === 'wall' && f.path === 'data'; // temperature or heat flux along the wall
          put(rest.filter(f => !profile(f)), ['Momentum']);
          put(rest.filter(profile), ['Thermal']);
          put(turb.filter(f => f.path !== 'turbBy'), ['Turbulence']);
          const by = turb.find(f => f.path === 'turbBy');
          if (by) box.fields.splice(box.fields.findIndex(f => f.type === 'heading' && f.label === 'Turbulence') + 1, 0, by);
        }
      }
      for (const t of x.bcTypes || []) if (!S.bcTypes.some(q => q[0] === t[0])) S.bcTypes.push(t);
      // what a solid is made of comes before its sources
      const first = (x.cell || []).findIndex(f => f.label === 'Solid Material'),
        end = first < 0 ? -1 : (x.cell || []).findIndex((f, i) => i > first && f.type === 'heading');
      if (first >= 0) S.cell.unshift(...x.cell.slice(first, end < 0 ? undefined : end));
      S.cell.push(...(x.cell || []).filter((f, i) => first < 0 || i < first || (end >= 0 && i >= end)));
      if (x.cellTypes) S.cellTypes = (S.cellTypes || []).concat(x.cellTypes);
      S.fields.push(...(x.results || []).filter(r => !S.fields.some(q => q.id === r.id)));
      S.search.push(...(x.search || []).filter(e => e.field !== 'models.viscousHeating'));
      S.examples.push(...(x.examples || []));
      if (x.templates && MR.templates) MR.templates.push(...x.templates.filter(t => !MR.templates.some(q => q.id === t.id)));
      if (x.limits) S.limits = S.limits.filter(l => !(x.limits.remove || []).includes(l.id)).concat((x.limits.add || []).map(l => (typeof l === 'string' ? { id: l, text: l } : l)));
    }
    for (const p of S.panels) {
      if (!p.named) {
        p.named = true;
        const n = PANEL_NAMES[p.id],
          was = p.title;
        p.title = (n && n[0]) || MR.titleCase(p.title || p.id);
        if (n && n[1] && !p.parent) p.parent = n[1];
        if (p.title !== was) p.alias = (p.alias || []).concat(was || []);
      }
      (p.fields || (p.fields = [])).forEach(rename);
      // a property that can follow a law: the law first, then its value while it is constant
      for (const [law, val, name] of [['cpModel', 'cp', 'Cp Value'], ['ktModel', 'kt', 'Conductivity Value']]) {
        const a = p.fields.findIndex(f => f.path === 'material.' + law),
          b = p.fields.findIndex(f => f.path === 'material.' + val);
        if (a < 0 || b < 0 || p.fields[b].law) continue;
        const f = p.fields[b],
          was = f.show;
        Object.assign(f, { law, label: name, alias: (f.alias || []).concat(f.label), show: (s, l, g) => was(s, l, g) && (s.material[law] || 'constant') === 'constant' });
        if (a > b) p.fields.splice(b, 0, ...p.fields.splice(a, 1));
      }
    }
    for (const t in S.bc) S.bc[t].forEach(rename);
    S.cell.forEach(rename);
    for (const f of S.fields)
      if (!f.named) {
        f.named = true;
        const was = f.label;
        f.label = MR.titleCase(f.label).replace(/^Turbulence Intensity$/, 'Turbulent Intensity');
        f.group = MR.titleCase(f.group || 'Other');
        if (f.label !== was) f.alias = (f.alias || []).concat(was);
      }
    S.bcTypes.sort((a, b) => a[1].localeCompare(b[1])).forEach(t => (t[1] = MR.titleCase(t[1]).replace(/^Mass Flow/, 'Mass-Flow')));
    for (const list of [S.search.map(e => [e, 'term']), S.examples.map(e => [e, 'title']), (MR.templates || []).map(t => [t, 'name'])])
      for (const [o, k] of list)
        if (!o.named) {
          o.named = true;
          o[k] = MR.titleCase(o[k]);
        }
    for (const t of MR.templates || [])
      for (const p of t.params || [])
        if (!p.named) {
          p.named = true;
          p.label = MR.titleCase(p.label);
        }
    for (const x of Object.values(MR.exporters || {})) x.label = MR.titleCase(x.label);
    return S;
  };
  // the settings a new mesh starts with
  MR.newSetup = function (geo) {
    const s = MR.defaultSetup();
    Object.assign(s, { init: { mode: 'hybrid' }, monitors: [] });
    s.run.mean = false;
    return MR.fitSetup(s, geo);
  };
  // give every boundary and cell zone an entry; keep what is already set
  MR.fitSetup = function (s, geo) {
    const d = MR.defaultSetup();
    for (const k in d) {
      if (s[k] === undefined) s[k] = d[k];
      else if (d[k] && typeof d[k] === 'object' && !Array.isArray(d[k])) for (const q in d[k]) if (s[k][q] === undefined) s[k][q] = d[k][q];
    }
    if (s.models.viscousHeating !== undefined) {
      if (s.models.viscousHeating) s.models.heating = true;
      delete s.models.viscousHeating;
    }
    s.init = s.init || { mode: 'hybrid' };
    s.monitors = s.monitors || [];
    const old = s.bc || {};
    s.bc = {};
    for (const z of geo.zones) {
      const def = MR.defaultBC(z.type, z.name) || MR.defaultBC('wall', z.name);
      s.bc[z.name] = old[z.name] ? { ...(MR.defaultBC(old[z.name].type, z.name) || {}), ...old[z.name] } : def;
    }
    const cells = s.cells || {};
    s.cells = {};
    for (const z of geo.cellZones) s.cells[z.name] = cells[z.name] || {};
    return s;
  };
  MR.schemaMerge();
})();
