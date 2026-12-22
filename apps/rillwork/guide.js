/* Rillwork guide: built-in help as a page add-on (see SPEC.md, "Page add-ons").
   First steps, a table for people who know another flow package, guided cases that can set themselves up and check their own answers,
   advice on choosing models and meshes, what to do when a run goes wrong, the equations behind the solver, a glossary and the console commands.

   The text is written in a small markup, turned into DOM nodes by render() below:
     ## heading    - bullet    1. numbered    | table | row |    = equation    ! remark    ~ quiet note    blank line = new paragraph
     **bold**  `code`  [[entry|label]] opens an outline entry   [[entry:setting.path|label]] and points at one field   [[bc/inlet:U|label]] a boundary
     [[#page/part|label]] another page of the guide   [[?word|label]] a glossary word   [[do:save|label]] a menu action   [[tab:residuals|label]] a view tab
   Numbers quoted as "ours" were measured with tests/guide/measure.js. */
(function () {
  'use strict';
  const MR = (globalThis.MR = globalThis.MR || {});

  /* ================================================================ 1. first steps */
  const START = {
    id: 'start',
    title: 'First steps',
    lead: 'Five minutes from a ready-made case to a number you have checked yourself.',
    text: `
Cold water runs along a duct and a warm side branch joins it. You will solve the flow, read the temperature at the outlet, and check it with a sum on paper.

## Solve it
1. Open the ready-made case [[ex:tee|Mixing tee]]. The mesh and every setting arrive filled in.
2. Look at what is switched on. [[models|Models]] shows a turbulence model, heat transfer and a tracer. The [[bc/inlet-main|main inlet]] brings in water at 290 K, the [[bc/inlet-branch|branch inlet]] water at 330 K.
3. Press **Run** at the top right. The picture changes while it solves, and [[tab:residuals|Residuals]] shows how far each equation still is from balancing. The run stops by itself once they reach their targets.

## Look at it
4. Under [[contours|Contours]], pick Temperature. Move the pointer over the flow to read values.
5. Add [[lines|streamlines]] that start at \`inlet-branch\` and follow the warm water downstream.

## Get the number, then check it
6. In [[reports:#surface|Reports]], under Value on a boundary, choose Temperature, \`outlet\` and Average by mass flow. It should read **305.0 K**.
7. Now do it by hand. The duct is 0.1 m high at 1 m/s, the branch 0.04 m wide at 1.5 m/s, so they carry 0.10 and 0.06 parts:
= (0.10 × 290 + 0.06 × 330) ÷ 0.16 = 305.0 K
8. Further up the same panel, **Check the balance** lists what crosses every boundary. In and out should cancel to a small fraction of a percent.

## Change one thing
9. Raise the [[bc/inlet-branch:U|branch speed]] to 3 m/s and press Run again. It carries on from the answer you already have. By the same sum the outlet should settle at 311.8 K.
10. Keep it with [[do:save|Save the case]]. One file holds the mesh, the settings and the results.

! That is the whole habit: solve, read a number, check it against something you can work out another way. Every guided case here ends with a check like this.

Next: [[#cases|the guided cases]], or [[#switch|the table for people who already use another flow package]].
`,
  };

  /* ================================================================ 2. coming from another package */
  // [what you want to do, where it is here, typed command, what may surprise you]
  const SWITCH = [
    [
      'Mesh',
      [
        [
          'Read a mesh',
          '[[mesh:#files|Shape and mesh]], Files',
          '',
          'Reads text (ASCII) .msh files. Boundary names and types come across. Binary and .h5 files have to be saved as text first.',
          'import open load msh',
        ],
        [
          'Check the mesh',
          '[[mesh:#quality|Shape and mesh]], This mesh',
          'mesh quality',
          'Reports the angle between each face and the line joining its two cells. 0° is perfect, so low is good. There is no 0 to 1 score.',
          'skewness orthogonal',
        ],
        [
          'Scale it',
          '[[mesh:#tools|Shape and mesh]], Change this mesh',
          'mesh scale 0.001',
          'Built-in shapes are already in metres. An STL part has its own scale, set for millimetres to begin with.',
          'units mm inches',
        ],
        [
          'Split off a region',
          '[[mesh:#mark|Shape and mesh]], Mark a region',
          'mesh mark filter x > 0.4 && x < 0.5',
          'You describe the region with a formula, not by picking cells.',
          'separate register cell zone',
        ],
        [
          'Make two sides periodic',
          '[[mesh:#tools|Shape and mesh]], Make periodic',
          'mesh periodic inlet outlet',
          'Straight shifts only, and the faces must match. The pair becomes interior, so drive the flow with a [[cells|force per volume]].',
          'cyclic',
        ],
        [
          'Make the mesh finer',
          '[[mesh:#params|Shape and mesh]], sizes',
          'mesh n=120',
          'Change the sizes and build again. Settings for boundaries with the same names are kept.',
          'refine adapt',
        ],
      ],
    ],
    [
      'Physics',
      [
        ['Steady or through time', '[[general:general.time|General]]', 'set general.time transient', 'One solver does both.', 'unsteady transient'],
        [
          'Pick a turbulence model',
          '[[models:models.visc|Models]]',
          'set models.visc sst',
          'A new case starts laminar. k-ε always uses wall functions; SST and Spalart–Allmaras adapt to the wall spacing by themselves.',
          'viscous RANS',
        ],
        [
          'Solve for temperature',
          '[[models:models.energy|Models]], Heat transfer',
          'set models.energy on',
          'The ideal gas law switches it on for you. Heating by friction inside the fluid is not included.',
          'energy equation',
        ],
        [
          'Turn on gravity',
          '[[general:general.gravity|General]]',
          'set general.gravity 0 -9.81 0',
          'Does nothing while the density is constant. Pressures leave out the weight of the still fluid.',
          'buoyancy operating density',
        ],
        ['Choose the fluid', '[[material|Material]]', 'material water', 'One fluid fills the whole mesh.', 'properties'],
        [
          'Enter a pressure',
          '[[general:general.pop|General]], Operating pressure',
          '',
          'Every pressure you type or read is measured from the operating pressure, 101,325 Pa unless you change it.',
          'gauge absolute',
        ],
        [
          'Track a dye or a gas',
          '[[models:models.scalar|Models]], Tracer',
          'set models.scalar on',
          'A passive concentration from 0 to 1. It does not change the density.',
          'scalar species UDS',
        ],
        [
          'Add a porous zone',
          '[[cells|Cell zones]]',
          'cell filter porous on',
          'Viscous resistance is one over the permeability, in 1/m². The pressure drop per metre is μ·D·u + ½·ρ·C₂·u².',
          'filter darcy forchheimer',
        ],
        [
          'Set coefficients\u2019 reference values',
          '[[ref|Reference values]]',
          'set ref.U 50',
          'Never filled in from the inlet. Area starts at 1 m² and speed at 1 m/s, so set them before you trust a drag coefficient.',
          'area length',
        ],
      ],
    ],
    [
      'Boundaries',
      [
        [
          'Set an inlet speed',
          '[[bcs|Boundaries]], the inlet',
          'bc inlet U 5',
          'A positive speed goes into the domain. Turbulence is given as an intensity and a viscosity ratio.',
          'velocity inlet',
        ],
        [
          'Type a profile',
          'Any boundary box takes a formula',
          'bc inlet U 1.5*(1-(y/0.05)^2)',
          'Formulas in x, y, z and t do the job of simple user-written functions. There is no compiled code.',
          'UDF profile expression',
        ],
        [
          'Let flow out',
          '[[bcs|Boundaries]], Pressure outlet',
          'bc outlet type pressure-outlet',
          'The \u201creturning\u201d values are used only where flow comes back in.',
          'backflow',
        ],
        [
          'Set a wall moving',
          '[[bcs|Boundaries]], the wall, Motion',
          'bc wall-top motion moving',
          'Slides or spins. The mesh itself stays put.',
          'moving rotating wall lid',
        ],
        [
          'Heat or insulate a wall',
          '[[bcs|Boundaries]], the wall, Heat',
          'bc wall q 500',
          'A positive flux goes into the fluid. Walls start out insulated.',
          'thermal flux temperature',
        ],
      ],
    ],
    [
      'Solving',
      [
        [
          'Set under-relaxation',
          '[[controls|Controls]]',
          'set controls.u 0.5',
          'With SIMPLEC the pressure factor is not used. It matters with SIMPLE and with steady PISO.',
          'URF relaxation factors',
        ],
        [
          'Choose the pressure coupling',
          '[[methods:methods.scheme|Methods]]',
          'set methods.scheme simple',
          'Starts on SIMPLEC. There is no fully coupled option.',
          'SIMPLE PISO coupled',
        ],
        [
          'Start with first order',
          '[[methods:methods.mom|Methods]], Momentum',
          'set methods.mom first',
          'Everything, turbulence included, starts second order. For a rough start, switch to first order, run about 100 iterations, then switch back.',
          'upwind discretisation',
        ],
        [
          'Initialize',
          '[[init|Initialize]]',
          'init',
          'Starts from an ideal-flow guess that already goes around the shape. Any earlier solution is wiped.',
          'hybrid standard',
        ],
        [
          'Patch a region',
          '[[init:init.mode|Initialize]], start from Formulas',
          'set init.T x < 0.1 ? 350 : 300',
          'Patching is part of starting over, not something done to a running solution.',
          'patch region values',
        ],
        [
          'Judge convergence',
          '[[monitors|Monitors]]',
          '',
          'A run stops by itself at its targets. Continuity is measured against the total inflow, so the numbers cannot be compared with another program\u2019s. See [[#choose/converged|converged or just finished]].',
          'residual criteria',
        ],
        [
          'Follow drag or a point',
          '[[monitors:#add|Monitors]], Add',
          'monitor drag body',
          'Watch at least one number you care about; residuals alone can mislead.',
          'monitor report definition',
        ],
        [
          'Set the time step',
          '[[run:run.dt|Run]]',
          'set run.dt 0.01',
          'The Courant number shows in the status line while it runs.',
          'dt courant CFL',
        ],
        [
          'Run more iterations',
          '**Run**, top right',
          'run 300',
          'Carries on from where it stopped, even after you change a setting.',
          'iterate calculate',
        ],
      ],
    ],
    [
      'Results',
      [
        [
          'Check y+',
          '[[contours|Contours]], Wall y+',
          'show y-plus',
          'Measured at the centre of the cell next to the wall. The layer itself is twice as thick.',
          'yplus wall spacing',
        ],
        [
          'Colour by a field',
          '[[contours|Contours]]',
          'show pressure',
          'Smooth by default. Switch to per-cell colours to see the values the solver really holds.',
          'contour node values',
        ],
        [
          'Make an XY plot',
          '[[plots|Plots]]',
          'plot pressure on body',
          'Along a straight line, or along a wall. The numbers export as CSV.',
          'graph line profile',
        ],
        [
          'Read forces',
          '[[reports:#forces|Reports]], Forces',
          'report forces body',
          'In 2D, per metre of depth. In axisymmetric cases, for the whole circle.',
          'drag lift coefficient',
        ],
        ['Check the mass balance', '[[reports:#flux|Reports]], What goes in and out', 'report flux', 'Positive means into the domain.', 'flux imbalance'],
        [
          'Average over a surface',
          '[[reports:#surface|Reports]], Value on a boundary',
          'report mass temperature on outlet',
          'Choose by area for pressure, by mass flow for temperature and tracer.',
          'integral mass weighted',
        ],
        [
          'Make your own field',
          '[[contours:#custom|Contours]], Your own field',
          'show =p+0.5*rho*V^2',
          'Names you can use: x y z t u v w V p T rho mu mut k s.',
          'custom field function calculator',
        ],
        [
          'Sweep a setting',
          '[[study|Parameter study]] or [[do:script|a script]]',
          '',
          'Each point starts from the last answer when the mesh stays the same.',
          'parametric design points',
        ],
        [
          'Save everything',
          '[[do:save|File, Save the case]]',
          '',
          'One .rillwork file holds the mesh, settings and results. Case files from other programs cannot be opened.',
          'cas dat',
        ],
        [
          'Replay a journal',
          '[[do:script|Console, Run a script]]',
          '',
          'What you do with the mouse is written in the console as commands. Copy them, change them, paste them back.',
          'journal batch macro TUI',
        ],
      ],
    ],
  ];

  /* ================================================================ 3. guided cases */
  // want = [low, high]: the range our own runs and the published value sit in. get(app) reads the number from the current solution.
  const flux = (app, zone) => app.call('report.flux', {}).then(r => r.find(z => z.name === zone) || {});
  const surf = (app, zone, field, how) => app.call('report.surface', { zone, field, how });
  const zoneSet = async (app, zone, values) => {
    for (const k in values) await app.set('bc.' + zone + '.' + k, values[k]);
  };
  const setAll = async (app, values) => {
    for (const k in values) await app.set(k, values[k]);
  };
  const AIR = { 'material.rho': 1.225, 'material.mu': 1.7894e-5, 'material.cp': 1006.43, 'material.kt': 0.0242 },
    AIR27 = { 'material.rho': 1.1614, 'material.mu': 1.846e-5, 'material.cp': 1007, 'material.kt': 0.0263, 'material.beta': 3.33e-3 },
    WATER = { 'material.rho': 998.2, 'material.mu': 1.003e-3, 'material.cp': 4182, 'material.kt': 0.6 },
    OIL = { 'material.rho': 871.8, 'material.mu': 0.141 };
  // a closed box or ball as binary STL, so the imported-part case works without a file of your own
  function ballSTL(r, n = 32) {
    const m = n / 2,
      tris = [],
      P = (i, j) => {
        const a = (2 * Math.PI * i) / n,
          b = (Math.PI * j) / m;
        return [r * Math.sin(b) * Math.cos(a), r * Math.cos(b), r * Math.sin(b) * Math.sin(a)];
      };
    for (let i = 0; i < n; i++)
      for (let j = 0; j < m; j++) {
        if (j) tris.push([P(i, j), P(i + 1, j), P(i + 1, j + 1)]);
        if (j < m - 1) tris.push([P(i, j), P(i + 1, j + 1), P(i, j + 1)]);
      }
    const buf = new ArrayBuffer(84 + 50 * tris.length),
      v = new DataView(buf);
    v.setUint32(80, tris.length, true);
    tris.forEach((t, i) => t.forEach((p, k) => p.forEach((x, d) => v.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * d, x, true))));
    return buf;
  }

  // measured with our own solver (tests/guide/measure.js): [lowest accepted, highest accepted, our value]
  const MEASURED = {
    period: [5.3, 6.1, 5.7],
    strouhal: [0.164, 0.188, 0.175],
    straight: [1150, 1300, 1208],
    bent: [1200, 1700, 1400],
    hottest: [330, 420, 370],
    low: [0, 0.2, 0.05],
    high: [0.5, 0.9, 0.7],
    ball: [1.0, 1.2, 1.12],
    heat: [2.25, 2.4, 2.32],
    nusselt: [8.6, 9.1, 8.82],
    grid: [2.316, 2.32, 2.33, 1.5],
  };
  const LIFT = { 0: [-0.01, 0.01, 0], 4: [0.41, 0.46, 0.44], 8: [0.8, 0.9, 0.86] };

  const CASES = [
    {
      id: 'lift',
      title: 'Lift of a wing section',
      minutes: 4,
      learn: 'Flow around a body, wall spacing, coefficients, and a curve to hold against theory.',
      steps: [
        {
          say: 'Build the shape. Under [[mesh|Shape and mesh]] choose Airfoil (NACA 4-digit), section 0012, angle of attack 0°. The mesh tilts the wing, not the wind, so drag stays along x and lift along y.',
          set: app => app.mesh('airfoil', { code: '0012', aoa: 0 }),
        },
        {
          say: 'Pick the turbulence model. [[models:models.visc|Spalart–Allmaras]] was made for flow that stays attached to a wing.',
          cmd: 'set models.visc sa',
          set: app => app.set('models.visc', 'sa'),
        },
        {
          say: 'The [[material|fluid]] is air at 15 °C, which every new case starts with: 1.225 kg/m³ and 1.79 × 10⁻⁵ Pa·s.',
          set: app => setAll(app, AIR),
        },
        {
          say: 'Set the wind at the [[bc/inlet|inlet]]: 50 m/s, turbulence intensity 1%, viscosity ratio 3. With a 1 m chord that is a Reynolds number of 3.4 million.',
          cmd: 'bc inlet U 50',
          set: app => zoneSet(app, 'inlet', { U: 50, TI: 1, mr: 3 }),
        },
        {
          say: 'Say what the coefficients are measured against. [[ref|Reference values]]: speed 50 m/s, density 1.225 kg/m³, area 1 m² (the chord times 1 m of depth), length 1 m.',
          set: app => setAll(app, { 'ref.U': 50, 'ref.rho': 1.225, 'ref.A': 1, 'ref.L': 1 }),
        },
        {
          say: 'Watch the numbers that matter. [[monitors|Monitors]] should list drag and lift for `airfoil`; add them if not.',
          cmd: 'monitor lift airfoil',
          set: app => app.set('monitors', coefMonitors(['airfoil'])),
        },
        {
          say: 'Run it, and stop when the lift line in [[tab:monitors|Monitors]] has gone flat. The residuals keep falling long after that.',
          cmd: 'run 600',
          run: { iters: 600 },
        },
        {
          say: 'Look at the [[contours|wall y+]]. This model takes any value, but near 1 it resolves the wall layer instead of assuming it.',
          cmd: 'show y-plus',
        },
        {
          say: 'Note the lift coefficient. A symmetric section at 0° must give practically zero. If it does not, the run has not settled or the mesh is lopsided.',
          check: 'lift',
        },
        {
          say: 'Go back to the [[mesh:#params|shape settings]], set the angle to 4°, build and run again. Then 8°. The settings stay as they are.',
          cmd: 'mesh aoa=4',
          set: app => app.mesh('airfoil', { ...(app.recipe && app.recipe.params), code: '0012', aoa: 4 }),
          label: 'Set 4°',
        },
        {
          say: 'Plot lift against angle on paper, or let [[study|Parameter study]] do the sweep. Three points should fall on a straight line through zero.',
          check: 'lift',
        },
      ],
      checks: {
        lift: {
          label: 'Lift coefficient',
          get: async app => (await app.call('report.forces', { zones: ['airfoil'] })).y / (0.5 * 1.225 * 2500),
          want: app => LIFT[angleOf(app)],
          text: app =>
            LIFT[angleOf(app)]
              ? 'We measured ' + num(LIFT[angleOf(app)][2]) + ' at ' + angleOf(app) + '°.'
              : 'We measured this case at 0°, 4° and 8°.',
        },
      },
      sense:
        'Thin-wing theory says lift grows by 2π per radian, which is 0.110 per degree: 0.44 at 4° and 0.88 at 8°. A real section with thickness and a wall layer lands close to that, a little below. Drag is a hundred times smaller than lift here, so it needs a finer mesh and more patience before you believe it.',
    },
    {
      id: 'shedding',
      title: 'Vortex shedding and its rhythm',
      minutes: 4,
      learn: 'A run through time, choosing a time step, and reading a frequency.',
      steps: [
        { say: 'Open the ready-made case [[ex:street|Vortex street]]: flow past a round bar at Reynolds number 100.', example: 'street' },
        {
          say: 'See how time is set. [[general:general.time|General]] says Transient. The flow crosses the bar in 1 s and one full swing takes about 6 s, so the [[run:run.dt|time step]] of 0.12 s gives about 50 steps per swing.',
        },
        {
          say: 'See how it starts. [[init|Initialize]] gives the wake a small sideways push. Without it, a perfectly even start would sit still for a long time before the swinging begins.',
        },
        { say: 'Run. The [[contours|vorticity]] picture shows swirls leaving from alternate sides.', cmd: 'run 320', run: { steps: 320 } },
        {
          say: 'Open [[tab:monitors|Monitors]]. Lift grows, then swings evenly about zero. If the peaks are still growing, run again: it carries on where it stopped.',
          run: { steps: 320 },
          label: 'Run 320 more',
        },
        { say: 'Measure the time from one lift peak to the next. That is the period, T.', check: 'period' },
        { say: 'Turn it into a Strouhal number: St = D ÷ (U × T), with D = 1 m and U = 1 m/s.', check: 'strouhal' },
        {
          say: 'Halve the time step to 0.06 s, run 400 more steps and measure again. If St moves by more than a percent or two, the first step was too long.',
          cmd: 'set run.dt 0.06',
          set: app => app.set('run.dt', 0.06),
        },
        {
          say: 'Use it. The same number works for any size: f = St × U ÷ D. A 10 mm wire in air at 0.146 m/s has the same Reynolds number, so it sheds about two and a half times a second. At everyday speeds, Reynolds numbers above about 300, St settles near 0.2.',
        },
      ],
      checks: {
        period: {
          label: 'Period',
          unit: 's',
          get: app => period(app, 'lift'),
          want: () => MEASURED.period,
          text: () => 'We measured ' + num(MEASURED.period[2]) + ' s.',
        },
        strouhal: {
          label: 'Strouhal number',
          get: async app => 1 / (await period(app, 'lift')),
          want: () => MEASURED.strouhal,
          text: () => 'We measured ' + num(MEASURED.strouhal[2]) + '.',
        },
      },
      sense:
        'Careful experiments in a wide stream give 0.164 to 0.166 at this Reynolds number (Williamson, 1989). The ready-made case keeps the outer edges close to stay quick to watch, which squeezes the flow and raises the number slightly. Move them out to 15 sizes and it comes down.',
    },
    {
      id: 'bend',
      title: 'Pressure lost in a pipe bend',
      minutes: 3,
      learn: 'A 3D case, a pressure drop, and separating one effect from another by running both.',
      steps: [
        {
          say: 'Start with the straight pipe, so there is something to compare with. [[mesh|Shape]]: Channel or pipe, type pipe (axisymmetric), length 0.407 m, radius 0.025 m, 100 cells along and 24 across.',
          cmd: 'new channel kind=pipe L=0.407 H=0.025 nx=100 ny=24',
          set: app => app.mesh('channel', { kind: 'pipe (axisymmetric)', L: 0.407, H: 0.025, nx: 100, ny: 24, bias: 3 }),
        },
        {
          say: 'Fill it with [[material|engine oil]] at 47 °C: 871.8 kg/m³ and 0.141 Pa·s.',
          cmd: 'material engine oil',
          set: app => setAll(app, OIL),
        },
        {
          say: 'Send it in at 1 m/s through the [[bc/inlet|inlet]]. The Reynolds number is 309, far below 2,300, so [[models|Laminar]] is right.',
          cmd: 'bc inlet U 1',
          set: app => zoneSet(app, 'inlet', { U: 1 }),
        },
        { say: 'Run it. It stops by itself.', cmd: 'run 400', run: { iters: 400 } },
        {
          say: 'Read the average pressure on `inlet` in [[reports:#surface|Reports]]. The outlet sits at zero, so this is the whole loss.',
          cmd: 'report average pressure on inlet',
          check: 'straight',
        },
        {
          say: 'Now the bend. [[mesh|Shape]]: Pipe bend (3D), as it comes. Its centreline is just as long: 0.1 m, a quarter circle of 0.1 m radius, and 0.15 m.',
          cmd: 'new elbow',
          set: app => app.mesh('elbow', {}),
        },
        { say: 'Same oil, same 1 m/s.', set: async app => (await setAll(app, OIL), await zoneSet(app, 'inlet', { U: 1 })) },
        { say: 'Run it.', cmd: 'run 300', run: { iters: 300 } },
        {
          say: 'Read the inlet pressure again. The difference between the two is what the bend costs.',
          cmd: 'report average pressure on inlet',
          check: 'bent',
        },
        {
          say: 'See why. Add a [[planes|plane]] through the middle at z = 0: the fast oil is thrown to the outside of the bend. Then look at the outlet: two swirls sit side by side, and turning the oil round costs pressure.',
          cmd: 'plane z 0',
        },
      ],
      checks: {
        straight: {
          label: 'Straight pipe',
          unit: 'Pa',
          get: app => surf(app, 'inlet', 'pressure', 'area'),
          want: () => MEASURED.straight,
          text: () => 'We measured ' + num(MEASURED.straight[2]) + ' Pa.',
        },
        bent: {
          label: 'Pipe with the bend',
          unit: 'Pa',
          get: app => surf(app, 'inlet', 'pressure', 'area'),
          want: () => MEASURED.bent,
          text: () => 'We measured ' + num(MEASURED.bent[2]) + ' Pa.',
        },
      },
      sense:
        'In a very long pipe the loss would be 32·μ·L·U ÷ D² = 735 Pa. Yours is higher because the oil enters with a flat profile and has to bend into its curved one on the way; a published formula for that start-up stretch (Shah, 1978) gives 1,208 Pa. The bend must cost something on top, so if the second number is not larger, look for a mistake.',
    },
    {
      id: 'blocks',
      title: 'Heated blocks in a duct',
      minutes: 2,
      learn: 'Heat going into a stream, a heat balance, and finding the hottest spot.',
      steps: [
        {
          say: 'Open the ready-made case [[ex:blocks|Heated blocks in a duct]]: four warm blocks on the floor of a duct 20 mm high, like parts on a circuit board.',
          example: 'blocks',
        },
        {
          say: 'Slow the air to 0.3 m/s at the [[bc/inlet|inlet]], so the flow stays steady.',
          cmd: 'bc inlet U 0.3',
          set: app => zoneSet(app, 'inlet', { U: 0.3 }),
        },
        {
          say: 'Look at the [[bc/blocks|blocks]]. Each square metre of their surface puts 300 W into the air. A positive flux always goes into the fluid.',
        },
        {
          say: 'Work out the answer before you run. The four blocks have 0.096 m² of surface per metre of depth, so 28.8 W goes in. The air carries 1.1614 × 0.3 × 0.02 = 0.00697 kg/s. The outlet must be warmer by 28.8 ÷ (0.00697 × 1007) = 4.1 K.',
        },
        { say: 'Run. Temperature settles later than speed, so let it reach its own target.', cmd: 'run 1000', run: { iters: 1000 } },
        {
          say: 'Read the [[reports:#surface|average temperature on the outlet]], weighted by mass flow.',
          cmd: 'report mass temperature on outlet',
          check: 'outlet',
        },
        {
          say: 'Find the hottest point on `blocks`: ask the same report for the maximum.',
          cmd: 'report max temperature on blocks',
          check: 'hottest',
        },
        {
          say: 'See where it is. Show [[contours|Temperature]] with [[lines|streamlines]]: the air trapped between blocks turns in place and carries little heat away.',
          cmd: 'show temperature',
        },
        {
          say: 'Try to help it. Double the speed, or widen the gap between blocks in the [[mesh:#params|shape settings]], and see which one brings the peak down more.',
        },
      ],
      checks: {
        outlet: {
          label: 'Outlet temperature',
          unit: 'K',
          get: app => surf(app, 'outlet', 'temperature', 'mass'),
          want: () => [303.9, 304.3, 304.1],
          text: () => 'The heat balance says 304.1 K.',
        },
        hottest: {
          label: 'Hottest point',
          unit: 'K',
          get: app => surf(app, 'blocks', 'temperature', 'max'),
          want: () => MEASURED.hottest,
          text: () => 'We measured ' + num(MEASURED.hottest[2]) + ' K.',
        },
      },
      sense:
        'The outlet number has to match the hand sum, whatever the mesh, because it is only energy in and energy out. The hottest point does not come from a balance: it depends on the thin warm layer on the blocks, so check that one on a finer mesh before you use it. The blocks here only have a skin; heat does not travel inside them.',
    },
    {
      id: 'mix',
      title: 'How far does a mixing tee need?',
      minutes: 3,
      learn: 'Turbulent mixing, a tracer, and telling an average from its spread.',
      steps: [
        { say: 'Open the ready-made case [[ex:tee|Mixing tee]]: cold water at 1 m/s, a warm dyed branch at 1.5 m/s.', example: 'tee' },
        {
          say: 'Check the [[models|models]]: k-ε turbulence, heat transfer and a tracer. The tracer is 1 in the branch and 0 in the main, so it reads directly as the share of branch water.',
        },
        {
          say: 'Predict the average. The branch brings 0.06 parts out of 0.16, so the mixed tracer is 0.375 and the mixed temperature 305.0 K, no matter how well it mixes.',
        },
        { say: 'Run until it stops.', cmd: 'run 600', run: { iters: 600 } },
        { say: 'Check the averages on `outlet`, weighted by mass flow.', cmd: 'report mass tracer on outlet', check: 'mean' },
        {
          say: 'Now the spread: the lowest and highest tracer on `outlet`. The gap between them says how far from mixed the water still is.',
          check: 'low',
        },
        { say: 'And the highest.', check: 'high' },
        {
          say: 'See it across the duct with an [[plots|XY plot]] of the tracer from bottom to top at x = 0.5 m, then at 1.0 m.',
          cmd: 'plot tracer from 0.5,0 to 0.5,0.1',
        },
        {
          say: 'Double the [[mesh:#params|length after the branch]] to 1.4 m, build and run again. The average must not move. The gap should shrink.',
          cmd: 'mesh L2=1.4',
          set: app => app.mesh('tee', { ...(app.recipe && app.recipe.params), L2: 1.4 }),
        },
      ],
      checks: {
        mean: {
          label: 'Average tracer',
          get: app => surf(app, 'outlet', 'tracer', 'mass'),
          want: () => [0.372, 0.378, 0.375],
          text: () => 'The mass balance says 0.375.',
        },
        low: {
          label: 'Lowest tracer',
          get: app => surf(app, 'outlet', 'tracer', 'min'),
          want: () => MEASURED.low,
          text: () => 'We measured ' + num(MEASURED.low[2]) + '.',
        },
        high: {
          label: 'Highest tracer',
          get: app => surf(app, 'outlet', 'tracer', 'max'),
          want: () => MEASURED.high,
          text: () => 'We measured ' + num(MEASURED.high[2]) + '.',
        },
      },
      sense:
        'The average is bookkeeping and has to be right. The spread is a prediction and depends on the turbulence model: an averaged model like k-ε tends to mix a jet entering a crossflow too slowly. Treat the distance it gives you as a guide, and add margin if the mixing matters.',
    },
    {
      id: 'part',
      title: 'Drag of a part you import',
      minutes: 4,
      learn: 'Reading an STL file, sizing the tunnel, and judging a rough 3D mesh.',
      steps: [
        {
          say: 'Practise with a ball first, because its drag is known. This button makes a 1 m ball as an STL file and puts it in a tunnel, 14 cells across. For your own part, export one closed solid as STL and load it under [[mesh:#template|STL part in a wind tunnel]].',
          label: 'Use the ball',
          set: app => app.mesh('stl', { scale: 1, cells: 14, up: 3, side: 3, down: 6, growth: 1.25 }, ballSTL(0.5)),
        },
        {
          say: 'Check the size first. STL files carry no units; most are drawn in millimetres. The [[mesh:#quality|mesh report]] shows how big the tunnel came out. If it is a thousand times off, change the scale.',
        },
        {
          say: 'Choose a [[material|fluid]] and a speed that give Reynolds number 100: density 1, viscosity 0.01, 1 m/s. The wake of a ball is steady and well measured there.',
          set: async app => (await setAll(app, { 'material.rho': 1, 'material.mu': 0.01 }), await zoneSet(app, 'inlet', { U: 1 })),
        },
        {
          say: 'Set the [[ref|reference area]] to what the wind sees: π/4 = 0.785 m² for the ball. Speed 1 m/s, density 1.',
          set: app => setAll(app, { 'ref.U': 1, 'ref.rho': 1, 'ref.A': 0.7854, 'ref.L': 1 }),
        },
        {
          say: 'Follow the [[monitors|drag]] on `body` and run. 3D cases are slower; watch the drag line and stop once it is flat.',
          cmd: 'run 200',
          set: app => app.set('monitors', coefMonitors(['body'])),
          run: { iters: 200 },
        },
        { say: 'Read the drag coefficient in [[reports:#forces|Reports]].', cmd: 'report forces body', check: 'drag' },
        {
          say: 'Look at the flow behind it with a [[planes|plane]] at z = 0 and a few [[lines|streamlines]]. The fluid should close into one smooth ring behind the ball.',
          cmd: 'plane z 0',
        },
        {
          say: 'Build again with 20 cells across and compare. A change of more than a few percent means the first mesh was too coarse.',
          cmd: 'mesh cells=20',
        },
        {
          say: 'Now your own part, with its real fluid and speed. Use [[models:models.visc|SST]] once the Reynolds number is above a few thousand, and compare the drag with the table below.',
        },
      ],
      checks: {
        drag: {
          label: 'Drag coefficient',
          get: async app => (await app.call('report.forces', { zones: ['body'] })).x / (0.5 * 0.7854),
          want: () => MEASURED.ball,
          text: () => 'We measured ' + num(MEASURED.ball[2]) + '; published values are near 1.09.',
        },
      },
      sense: `
Typical drag coefficients at everyday speeds, on frontal area (Hoerner, 1965, and common handbook values):
| Shape | About |
| Streamlined body | 0.05 |
| Modern car | 0.25 to 0.35 |
| Ball | 0.47 |
| Cube, flat face on | 1.05 |
| Long round bar | 1.2 |
| Flat disc, face on | 1.17 |
! This mesh follows the surface but adds no thin wall layers. Blunt parts, where drag comes from pressure, do well. For smooth, slender shapes, where friction and the exact point of separation decide, treat the number as rough.`,
    },
    {
      id: 'convection',
      title: 'Air turning in a closed box',
      minutes: 2,
      learn: 'Buoyancy without a fan, and a benchmark you can match to a fraction of a percent.',
      steps: [
        {
          say: 'Open the ready-made case [[ex:convection|Natural convection]]: air in a closed box, one wall 305 K, the other 295 K.',
          example: 'convection',
        },
        {
          say: 'Make the [[mesh:#params|box]] 0.103 m wide and high. That puts the Rayleigh number, which compares buoyancy with friction and conduction, at one million.',
          cmd: 'mesh L=0.103 H=0.103',
          set: app => app.mesh('cavity', { ...(app.recipe && app.recipe.params), L: 0.103, H: 0.103 }),
        },
        {
          say: 'See what drives it. [[general:general.gravity|Gravity]] points down, and the [[material:material.density|density]] is set to Boussinesq: warmer air is lighter, by an amount set by the thermal expansion and the neutral temperature of 300 K.',
        },
        { say: 'Run until it stops by itself.', cmd: 'run 1500', run: { iters: 1500 } },
        {
          say: 'Look at the [[contours|temperature]]. The middle settles into flat layers, warm above cool. All the action is in two thin sheets along the side walls.',
          cmd: 'show temperature',
        },
        {
          say: 'Read the heat through the warm wall in the [[reports:#flux|flux report]]. The cold wall must take out exactly as much.',
          cmd: 'report flux',
          check: 'heat',
        },
        { say: 'Turn it into a Nusselt number, heat moved compared with still air: Nu = q ÷ (k × ΔT) = q ÷ (0.0263 × 10).', check: 'nusselt' },
        {
          say: 'Rebuild with 80 × 80 cells and see how little it moves. That is a mesh-independent answer.',
          cmd: 'mesh nx=80 ny=80',
          set: app => app.mesh('cavity', { ...(app.recipe && app.recipe.params), nx: 80, ny: 80 }),
        },
      ],
      checks: {
        heat: {
          label: 'Heat through the warm wall',
          unit: 'W per metre of depth',
          get: async app => (await flux(app, 'wall-left')).heat,
          want: () => MEASURED.heat,
          text: () => 'We measured ' + num(MEASURED.heat[2]) + ' W.',
        },
        nusselt: {
          label: 'Nusselt number',
          get: async app => (await flux(app, 'wall-left')).heat / (0.0263 * 10),
          want: () => MEASURED.nusselt,
          text: () => 'We measured ' + num(MEASURED.nusselt[2]) + '.',
        },
      },
      sense:
        'The reference solution for this box is 8.80 at a Rayleigh number of one million (de Vahl Davis, 1983). Still air would give exactly 1, so the slow drift you see moves almost nine times as much heat as conduction alone.',
    },
  ];

  /* ================================================================ 4. how to choose */
  const CHOOSE = {
    id: 'choose',
    title: 'How to choose',
    lead: 'The decisions that change the answer, in the order you meet them.',
    parts: [
      {
        id: 'dimension',
        title: 'Start in 2D if the shape allows it',
        text: `
A 2D or axisymmetric case solves in seconds, so you learn what matters before you pay for 3D.
- **2D** when the shape is long and the same all the way along: a wing section, a duct wider than it is high. Forces and flows are per metre of depth.
- **Axisymmetric** for round things with the flow along the axis: pipes, nozzles, orifices. The axis lies on y = 0. Swirl around the axis is not solved.
- **3D** for everything else, and for any case where the ends, the corners or the swirl are the point.
`,
      },
      {
        id: 'regime',
        title: 'Laminar or turbulent: work out the Reynolds number',
        text: `
The Reynolds number compares the push of the moving fluid with its stickiness:
= Re = ρ · U · L ÷ μ
L is the size that matters: the diameter of a pipe, the chord of a wing, the width of a body. For a duct use the hydraulic diameter, four times the area over the wetted edge.
`,
        widget: 'reynolds',
        after: `
| Flow | Laminar below about | Turbulent above about |
| Pipe or duct (diameter) | 2,300 | 4,000 |
| Smooth plate or wing (length) | 500,000 | 3 million |
| Round bar (diameter) | 47: steady wake; to about 190: even shedding | 300: turbulent wake |
| Warm wall, still air (Rayleigh, height) | 100 million | 1 to 10 billion |
In between, the real flow can be either. The turbulence models here treat the wall layer as turbulent from the first edge, so on short smooth surfaces they predict too much friction.
Set it under [[models:models.visc|Models]].
`,
      },
      {
        id: 'model',
        title: 'Turbulence model: SST unless you have a reason',
        text: `
| Model | Good at | Take care |
| **SST** | Most flows, and anything that may separate from a smooth surface | Best with thin wall layers |
| **Spalart–Allmaras** | Wings and bodies with attached flow; quick and steady | Jets and free mixing |
| **k-ε** | Ducts, mixing, coarse wall layers | Separation from smooth curves; y+ under 30 |
| **RNG k-ε** | As k-ε, with strong curvature | Same wall rules as k-ε |
| **Large eddy** | Swirling, unsteady detail | 3D and transient only; small cells, long runs |
| **Laminar** | Low Reynolds numbers | Not a fallback when a turbulent run misbehaves |
| **Inviscid** | Shocks, pressure forces on slender shapes | No friction, no separation from smooth surfaces |
If two sensible models disagree on the number you need, that difference is a fair measure of how far to trust it. Run both.
`,
        dynamic: 'models',
      },
      {
        id: 'yplus',
        title: 'Wall spacing: y+ near 1, or above 30, not in between',
        text: `
Speed drops to zero at a wall through a very thin layer. y+ says how far the first cell centre sits from the wall, measured in units of that layer:
= y+ = u* · y ÷ ν,   u* = √(τ ÷ ρ)
- **k-ε and RNG** never look inside the layer; they use a wall law. They want y+ between about 30 and 300. Finer is worse, not better.
- **SST and Spalart–Allmaras** work at any spacing. Near 1 they resolve the layer. Above 30 they use the wall law. Between 5 and 30 they are at their weakest.
- For heat transfer or separation, aim for 1.
Estimate the first layer before you mesh. The height below is the whole layer, twice the distance to the cell centre.
`,
        widget: 'yplus',
        after: `
Grow each layer by about 1.2 until the stack covers the whole boundary layer: around 10 layers with a wall law, 20 to 30 when you go down to y+ near 1. Afterwards, check the real thing: show [[contours|Wall y+]]. It moves in step with the first layer, so half the height gives half the y+.
`,
      },
      {
        id: 'time',
        title: 'Steady first, through time when the flow insists',
        text: `
Steady is quicker and usually what you want. Switch to [[general:general.time|Transient]] when:
- you need something that changes: a start-up, a pulse, a frequency;
- the residuals settle into a regular wobble and your monitored number wobbles with them. That is often the flow itself swinging, behind bluff bodies above all;
- you use [[models:models.visc|large eddy simulation]], which is always through time.
For a swinging flow, run past the start, then switch on [[run:run.mean|time averages]] and collect at least ten cycles.
`,
      },
      {
        id: 'step',
        title: 'Time step: 50 to 100 steps for each swing',
        text: `
Pick the fastest thing you care about and split it finely.
- **Shedding or pulsing:** find the period and divide by 50 to 100. Behind a bar or a building it is roughly D ÷ (0.2 × U).
- **Start-ups and moving fronts:** the time the flow needs to cross one or two cells where it matters.
- **Large eddy:** a Courant number under 1 in the region of interest.
The Courant number is the number of cells the flow crosses in one step. It shows in the status line. The scheme stays stable above 1, but anything moving faster than the step can follow gets smeared. Up to about 5 is fine for averaged models.
Each step repeats until it balances. If steps often end at the [[run:run.inner|limit of iterations]], halve the time step rather than raising the limit.
`,
      },
      {
        id: 'order',
        title: 'Second order for answers, first order for rescue',
        text: `
First-order upwind is hard to upset but smears everything, as if the fluid were thicker. Second-order upwind keeps edges and vortices sharp. Cases here [[methods:methods.mom|start second order]].
If a run will not start, do 100 iterations with first order, switch back, and carry on. Never report a number from the first-order stage.
Central differencing adds the least smearing of all. Keep it for large eddy runs; on a coarse steady case it leaves ripples.
`,
      },
      {
        id: 'domain',
        title: 'Domain size: keep the edges out of the answer',
        text: `
| Case | Ahead | Each side | Behind |
| 2D body in a stream | 10 to 20 sizes | 10 to 20 sizes | 20 to 30 sizes |
| 3D body in a stream | 3 to 5 lengths | 3 to 5 lengths | 8 to 15 lengths |
| Wing section, for exact lift | 15 to 50 chords | 15 to 50 chords | 20 to 50 chords |
| Building in wind | 5 heights | 5 heights | 15 heights |
- The body should block less than about 3 to 5% of the tunnel.
- In ducts, put the inlet where you know the profile, or 20 to 40 diameters ahead so it can develop.
- Put the outlet after any swirl or recirculation has closed. If flow comes back in there, it is too near.
To test it, make the domain half as large again. If the answer moves more than you can accept, the edges are too close.
`,
      },
      {
        id: 'quality',
        title: 'Mesh quality: worst angle under 70°, gentle growth',
        text: `
Look at the [[mesh:#quality|quality report]] before you run.
- **Angle** between each face and the line joining the two cells it separates: 0° is perfect. Under 50° is good, up to 70° works, above 80° expect trouble. A few bad cells matter if they sit where the flow turns.
- **Growth** from one cell to the next: 1.2 is comfortable, more than about 1.4 costs accuracy.
- **Long thin cells** are fine flat against a wall, with the flow along them. Elsewhere keep the sides within about 5 to 1.
- **Inside-out cells** must be zero. The run is blocked until they are gone.
Then spend cells where things change fast: walls, wakes, edges, jets. Empty stream can stay coarse.
`,
      },
      {
        id: 'converged',
        title: 'Converged, or only finished?',
        text: `
A run that ended has not necessarily settled. Ask four questions:
1. Has the number you care about stopped moving? Add it as a [[monitors:#add|monitor]] and look for a flat line over the last hundred iterations.
2. Does it balance? In the [[reports:#flux|flux report]], what goes in and out should cancel to about 0.1% of the inflow. Check heat as well as mass.
3. Did the residuals reach their targets, or at least fall a thousandfold and level off?
4. Tighten the [[monitors:conv.cont|targets]] tenfold and run on. If your number holds, it is done.
Temperature often lags the flow by hundreds of iterations. A lift or drag line that creeps in one direction is not flat, however slowly it creeps.
`,
      },
      {
        id: 'grid',
        title: 'Is the mesh fine enough? Solve it three times',
        text: `
One mesh gives a number. Three meshes tell you what it is worth. Shrink every cell by the same factor each time, at least 1.3, and compare the result that matters.
Type in your three answers. The estimate follows Roache's grid convergence index.
`,
        widget: 'gci',
        after: `
If the order comes out near 2, the meshes are behaving and the extrapolated value is a fair guess at a perfect mesh. If it comes out negative or wild, the coarsest mesh is not yet in the running: refine all three.
[[study|Parameter study]] can build and run the three meshes for you, where it is installed. A fine mesh removes mesh error only. It does nothing for a wrong turbulence model or a wrong boundary.
`,
      },
    ],
  };

  /* ================================================================ 5. when it goes wrong */
  // buttons inside the text: {{id|label}}
  const ACTIONS = {
    safe: {
      done: 'Safe settings are on: SIMPLE, first order, small steps.',
      run: app =>
        setAll(app, {
          'methods.scheme': 'simple',
          'methods.mom': 'first',
          'methods.turb': 'first',
          'methods.energy': 'first',
          'controls.p': 0.2,
          'controls.u': 0.5,
          'controls.k': 0.5,
          'controls.e': 0.5,
          'controls.T': 0.8,
        }),
    },
    normal: {
      done: 'The usual settings are back: SIMPLEC, second order.',
      run: app =>
        setAll(app, {
          'methods.scheme': 'simplec',
          'methods.mom': 'second',
          'methods.turb': 'second',
          'methods.energy': 'second',
          'controls.p': 0.3,
          'controls.u': 0.7,
          'controls.k': 0.8,
          'controls.e': 0.8,
          'controls.T': 1,
        }),
    },
    hybrid: { done: 'Initialize now starts from the smooth guess.', run: app => app.set('init.mode', 'hybrid') },
    limiter: { done: 'The limiter is always on.', run: app => app.set('methods.limiter', 'on') },
    coolT: { done: 'Temperature now uses first order and smaller steps.', run: app => setAll(app, { 'methods.energy': 'first', 'controls.T': 0.8 }) },
    transient: { done: 'The case now runs through time. Check the time step under Run.', run: app => app.set('general.time', 'transient') },
    laminar: { done: 'Turbulence is off for now.', run: app => app.set('models.visc', 'laminar') },
  };
  const TROUBLE = {
    id: 'trouble',
    title: 'When it goes wrong',
    lead: 'Pick what you see. Each path starts with the most likely cause.',
    parts: [
      {
        id: 'blowup',
        title: 'It blew up: \u201cthe solution diverged\u201d',
        ask: 'When did it happen?',
        paths: [
          {
            when: 'In the first 20 iterations or so',
            text: `
Something it starts from is wrong. Check in this order:
1. [[mesh:#quality|Mesh report]]: any inside-out cells, or a worst angle over 80°? Fix the mesh first; no setting makes up for it.
2. [[mesh:#quality|Size]]: is the shape in metres? A part drawn in millimetres and read as metres is a thousand times too big.
3. [[bcs|Boundaries]]: is there a way out as well as a way in? Is any speed or pressure off by a power of ten?
4. [[init:init.mode|Start from the smooth guess]], not from zero or a uniform value. {{hybrid|Use the smooth guess}}
5. Still no? Start gently, run 100 iterations, then go back to normal. {{safe|Use safe settings}} {{normal|Back to normal}}
`,
          },
          {
            when: 'After it had been going well',
            text: `
One spot is going unstable. Find it, then calm it.
1. Initialize, run to just before the failure, and show [[contours|speed]]. A few cells with a silly value mark the place.
2. Look at the [[contours|mesh]] there: a sharp corner, a jump in cell size, or a stack of wall layers meeting big cells. Smooth that out if you can.
3. Lower the [[controls|factors]] by about a third: momentum 0.7 to 0.5, pressure 0.3 to 0.2 (with SIMPLE), turbulence 0.8 to 0.5.
4. Put the [[methods:methods.limiter|slope limiter]] on Always. {{limiter|Set the limiter to Always}}
`,
          },
          {
            when: 'When I switched on turbulence, heat or the ideal gas',
            text: `
Build the case up in stages. Each stage hands the next one a sensible flow.
1. Run laminar and without heat for 100 iterations, even if the answer is wrong. {{laminar|Turbulence off for now}}
2. Switch on turbulence and run 200 more.
3. Switch on [[models:models.energy|heat]], then buoyancy or the ideal gas last.
4. For ideal gas at high speed use SIMPLE with momentum 0.5 and temperature 0.8. Changing to or from the ideal gas starts the run over, because the old density no longer fits.
`,
          },
          {
            when: 'In a transient run',
            text: `
1. Cut the [[run:run.dt|time step]] to a fifth. If that cures it, raise it slowly while watching the Courant number in the status line.
2. Use PISO or SIMPLEC, and allow 10 to 20 [[run:run.inner|iterations per step]].
3. Begin from a settled steady solution where one exists: run steady first, then switch to transient without initializing.
`,
          },
        ],
      },
      {
        id: 'stall',
        title: 'Residuals stopped falling',
        ask: 'What does the number you care about do?',
        paths: [
          {
            when: 'It is flat, and mass and heat balance',
            text: `
Then you are probably done. Some residuals level off because a [[?slope-limiter|limiter]] flickers in a few cells. Run 200 more iterations; if nothing you care about moves, accept it and say so when you report the result.
`,
          },
          {
            when: 'It wobbles in step with the residuals',
            text: `
The flow itself is probably swinging, and no steady answer exists. This is common behind bluff bodies and in strong jets.
1. Run it through time and average. {{transient|Switch to transient}}
2. Or, if you only need a rough average, take the middle of the wobble over several cycles, and say that you did.
3. If the case is symmetric and you want the symmetric answer, solve half of it with a [[bcs|symmetry]] boundary down the middle.
`,
          },
          {
            when: 'It creeps, or never settled at all',
            text: `
1. High from the start: look for bad cells with [[contours|Mass imbalance]]. Bright cells show where the equations refuse to close.
2. Outlet too close to a swirl: see [[#trouble/backflow|flow coming back in]].
3. Creeping: it is only slow. Raise momentum to 0.8 with SIMPLEC, or simply give it more iterations. Temperature in slow or closed flows can need thousands.
4. Only continuity stays high while all else is low: it is measured against the inflow. With very little coming in, the number looks worse than it is. Trust the [[reports:#flux|flux report]].
`,
          },
        ],
      },
      {
        id: 'backflow',
        title: 'Flow comes back in at the outlet',
        text: `
You see arrows pointing inward at the outlet, or temperatures there that make no sense.
1. In the first fifty iterations, ignore it. It often clears by itself.
2. Move the outlet downstream until the swirl that feeds it has closed. This is the real cure.
3. If you cannot, squeeze the last stretch gently, so the flow leaves faster than it can turn back.
4. If inflow there is real, as at an open window, give the incoming fluid honest values: the \u201creturning\u201d temperature, tracer and turbulence of the [[bcs|pressure outlet]].
5. Do not swap to an [[?outflow|outflow]] boundary to hide it. That one assumes the flow has stopped changing, which is exactly what is not true here.
`,
      },
      {
        id: 'mass',
        title: 'Mass in and mass out do not match',
        text: `
Open the [[reports:#flux|flux report]] and compare the difference with the inflow, not with zero. Below 0.1% is good.
1. Not converged yet. Run on; mass is one of the first things to close.
2. Look for the leak: show [[contours|Mass imbalance]] and find the bright cells. They usually sit in bad corners of the mesh.
3. An ideal gas in a transient run really does store and release mass. The difference should equal what is building up inside.
4. A closed box with an inlet and no outlet can never balance. Add a way out.
5. With several outlets, do not mix [[?outflow|outflow]] and pressure outlets. Use pressure outlets throughout.
`,
      },
      {
        id: 'temperature',
        title: 'Temperatures look wrong',
        ask: 'Wrong in what way?',
        paths: [
          {
            when: 'Hotter than anything heating it, or colder than anything cooling it',
            text: `
1. Check the units. Temperatures are in kelvin unless you typed another unit: 20 °C is 293 K.
2. Check the sign. A positive heat flux goes into the fluid.
3. Small overshoots beside sharp changes come from the numerics. Turn the limiter fully on, or use first order for temperature while you look for the cause. {{limiter|Set the limiter to Always}} {{coolT|Calm the temperature equation}}
4. With the ideal gas, fast flow is cooler than its supply and warms again where it stops. That is physics.
`,
          },
          {
            when: 'Very hot spots on a wall with a set heat flux',
            text: `
A set flux keeps pouring heat in whether or not the flow can carry it away.
1. Is it W/m², not W? Divide the power by the area.
2. Is the flow almost still there? Then a real wall would shed heat by radiation and through the solid behind it. Use a set [[bcs|temperature or outside convection]] if that is closer to the truth.
3. Refine the layers on that wall. The peak depends on them more than anything else.
`,
          },
          {
            when: 'The outlet does not match a hand calculation',
            text: `
Work out ΔT = Q ÷ (mass flow × specific heat) and compare with the average on the outlet weighted by **mass flow**, not by area.
1. Different? Look at the heat column of the [[reports:#flux|flux report]]. If it does not close, run on: temperature settles last.
2. In 2D, power and mass flow are both per metre of depth. In axisymmetric cases both are for the whole circle.
3. Check the specific heat under [[material:material.cp|Material]]: water is about 4180 J/kg·K, air about 1006.
`,
          },
        ],
      },
      {
        id: 'slow',
        title: 'It takes too long',
        text: `
The time for one iteration grows in step with the number of cells, and finer meshes also need more iterations. The status line shows the time per iteration.
1. Do your exploring on a coarse mesh. Halving the cell size in 2D costs roughly eight times the wait; in 3D, sixteen or more.
2. Use symmetry: solve half, a quarter, or a 2D slice.
3. Put cells only where they earn their keep: [[mesh:#params|raise the largest element size]] away from walls and wakes.
4. Stay on [[methods:methods.scheme|SIMPLEC]] with momentum at 0.7 to 0.8 for steady cases. Safe settings are slow settings.
5. Loosen the [[monitors:conv.cont|targets]] to 0.001 while you compare designs, then tighten them for the final run.
6. Keep this tab in front. Browsers slow down pages you cannot see.
`,
      },
      {
        id: 'wrong',
        title: 'It converged, but the answer looks wrong',
        text: `
Converged means the equations balance. It does not mean they describe your problem. Check the setup against reality:
1. [[ref|Reference values]]: a drag coefficient that is off by a clean factor is nearly always a wrong area, speed or density.
2. [[material|Fluid]]: is it still air when you meant water?
3. Forces in 2D are per metre of depth, and your part may not be a metre wide.
4. [[models:models.visc|Model]]: laminar at a high Reynolds number, or turbulent at a low one.
5. [[contours|Wall y+]]: in the range the model wants?
6. [[#choose/domain|Edges too close]], or [[#choose/grid|mesh too coarse]]? Change each once and see whether the answer cares.
7. Compare with a case whose answer is known. The [[checks|Checks]] page lists what this program has been measured against, and the [[#cases|guided cases]] are quick to repeat.
`,
      },
    ],
  };

  /* ================================================================ 6. equations and limits */
  const THEORY = {
    id: 'theory',
    title: 'Equations and limits',
    lead: 'What is solved, how, and what is left out.',
    parts: [
      {
        id: 'equations',
        title: 'The equations',
        text: `
The mesh divides the fluid into cells. In every cell, what flows in through the faces, minus what flows out, plus what is made inside, equals what builds up. Written for mass and momentum:
= ∂ρ/∂t + ∇·(ρ**u**) = 0
= ∂(ρ**u**)/∂t + ∇·(ρ**u** **u**) = −∇p + ∇·[(μ + μₜ)(∇**u** + ∇**u**ᵀ)] + **f**
**u** is the velocity, p the pressure above the operating pressure, μ the viscosity and μₜ the extra viscosity that stands in for turbulence. **f** holds buoyancy, porous resistance and any force you add. For an ideal gas the stress also loses the part that comes from expansion, ⅔(∇·**u**).
Heat, when it is switched on, is solved for temperature:
= ∂(ρcₚT)/∂t + ∇·(ρ**u**cₚT) = ∇·[(k + cₚμₜ/Prₜ)∇T] + q
For an ideal gas the energy of motion and the work done by changing pressure are added, so total enthalpy is conserved. A tracer follows the same pattern, with its own diffusivity:
= ∂(ρφ)/∂t + ∇·(ρ**u**φ) = ∇·[(ρD + μₜ/Scₜ)∇φ]
- **Buoyancy.** Boussinesq: density is constant except in the weight, ρβ(T₀ − T)g. Ideal gas: the difference between the local density and the average at the start.
- **Porous zones.** ∇p = −(μD + ½ρC₂|**u**|)**u**, the Darcy and Forchheimer terms, with the speed taken over the whole cross-section.
- **Viscosity.** Constant, Sutherland's law for air, or a power law in the strain rate, held between a thousandth and a thousand times its base value.
- **Axisymmetric.** The same equations on a wedge swept through the full circle, without swirl.
`,
      },
      {
        id: 'turbulence',
        title: 'Turbulence models',
        text: `
The averaged models add transport equations and turn them into the turbulent viscosity μₜ. The pressure you see includes the turbulent part, ⅔ρk, for the two-equation models.
- **Spalart–Allmaras.** One equation for a modified viscosity ν̃, without the trip and without the term that delays transition [SA92].
- **Standard k-ε.** Cμ 0.09, C₁ 1.44, C₂ 1.92, σₖ 1, σε 1.3 [LS74].
- **RNG k-ε.** The same two equations with Cμ 0.0845, C₁ 1.42, C₂ 1.68 and the extra strain term with η₀ 4.38 and β 0.012 [Yak92].
- **k-ω SST.** The 2003 form, with production limited to ten times the destruction of k [Men94, Men03].
- **Large eddy, WALE.** An algebraic viscosity for the eddies too small for the mesh, with constant 0.325 [ND99].

## At the wall
- k-ε and RNG use a wall law built on k, held at y+ 11.2 or above so that fine meshes do not break it. The first cell gets its ε and its production of k from the same law [LS74].
- SST sets ω in the first cell by blending the viscous and the logarithmic value, and uses the wall law only where y+ is above 11.2.
- Spalart–Allmaras and large eddy use one formula that covers the whole layer [Spa61].
- For heat, the wall law carries a correction for fluids whose Prandtl number is far from 1 [Jay69].
All walls are smooth, and all models treat the wall layer as turbulent from its first edge.
`,
      },
      {
        id: 'numerics',
        title: 'From equations to numbers',
        text: `
- **Finite volumes, any cell shape.** All unknowns sit at cell centres. Fluxes are worked out once per face, so what leaves one cell enters the next exactly.
- **Gradients** by least squares, weighted by one over distance squared, or by Green–Gauss.
- **What the flow carries** uses upwind values: the cell value (first order), or the cell value plus its gradient (second order). The central option mixes 90% central with 10% upwind. A limiter trims gradients that would create new highs and lows: Venkatakrishnan's for speed and temperature [Ven95], a strict one for turbulence and tracer.
- **What spreads** is split into a part along the line between cells, solved directly, and a correction for the angle between that line and the face.
- **Pressure and speed** are tied together by SIMPLE [PS72], SIMPLEC [VDR84] or PISO [Iss86]. Face fluxes carry the pressure term of Rhie and Chow [RC83], corrected so that the answer does not depend on the relaxation or the time step [Maj88].
- **Under-relaxation** is built into the equations, as Patankar did it. A factor of 0.7 means each cell moves about 70% of the way.
- **Through time,** implicit steps of first order, or second order with three time levels.
- **Shocks.** One pressure-based method covers all speeds: density follows pressure, and faces take their density from upstream.
- **The equation sets** are solved with algebraic multigrid as a helper to conjugate gradients (pressure), or to BiCGStab (temperature, tracer, compressible pressure) [Vor92]. Speed and turbulence use Gauss–Seidel sweeps, or a stronger solver when the mesh has very thin cells.
- **The first guess** is an ideal flow around the shape, found from one pressure-like equation.
`,
      },
      {
        id: 'reported',
        title: 'What the reported numbers mean',
        text: `
- **Residual of speed, temperature, turbulence:** the sum of what is out of balance in all cells, divided by the sum of the main term, so about 1 means nothing fits and 0.00001 means it fits to five digits.
- **Residual of continuity:** the sum of the mass out of balance in all cells, divided by the mass flowing in.
- **Force** on a boundary: pressure times area plus wall friction, added up face by face. In 2D per metre of depth, in axisymmetric cases for the full circle.
= C_d = F ÷ (½ · ρ · U² · A),   C_p = p ÷ (½ · ρ · U²)
with ρ, U and A from [[ref|Reference values]].
- **Heat in the flux report:** through walls, conduction; through openings, mass flow times cₚ(T − 298.15 K), plus the energy of motion for an ideal gas. Positive is into the domain.
- **Averages on a surface:** by area, or by the size of the mass flow through each face.
- **y+** uses the distance from the wall to the centre of the first cell.
- **Smooth colours** come from averaging cell and boundary values to the mesh points. Per-cell colours show the raw values.
`,
      },
      {
        id: 'boundaries',
        title: 'What each boundary does',
        text: `
| Boundary | Holds | Leaves free |
| Velocity inlet | Speed, temperature, tracer, turbulence | Pressure |
| Mass flow inlet | Total flow, spread evenly by area and density | Pressure |
| Pressure inlet | Total pressure and temperature, flow straight in | Speed |
| Pressure outlet | Pressure | Speed; other values come from inside unless flow returns |
| Outflow | The total, matched to what enters | Everything else |
| Wall | No slip, sliding, spinning or free slip; heat by flux, temperature or outside convection | |
| Symmetry | No flow and no gradient across | |
| Far field | Pressure, Mach number, temperature and direction, for an ideal gas | What the flow carries out |
Inlet turbulence starts from the intensity I and the viscosity ratio r: k = 1.5(I·U)², with ε = ρCμk²/(μr) or ω = ρk/(μr).
`,
      },
      {
        id: 'limits',
        title: 'What it does not do',
        dynamic: 'limits',
        text: `
This list comes from the program itself, so it changes as parts are added.
`,
        after: `
And some smaller gaps that are easy to trip over:
- Friction inside the fluid does not heat it. That matters in very viscous flow, such as bearings, and at high Mach number near walls.
- Specific heat and conductivity stay constant with temperature unless a property model is chosen.
- Axisymmetric cases cannot swirl.
- Periodic boundaries are straight shifts; turned pairs, such as one blade passage of a rotor, are not supported.
- A tracer never changes the density.
`,
      },
      {
        id: 'unchecked',
        title: 'What has been checked, and what has not',
        text: `
The [[checks|Checks]] page lists every benchmark with the published value beside ours, the poor ones included. If a feature you rely on is not on that list, treat its answers as untested, and compare with something you know before you use them.
Not checked at all: large eddy simulation against measured statistics, power-law fluids with turbulence, particles against measured tracks, and shocks above Mach 2.
Nobody has certified this program. Do not use it as the only evidence for anything where people could get hurt.
`,
      },
      {
        id: 'sources',
        title: 'Papers behind the methods',
        refs: true,
        text: '',
      },
    ],
  };
  const REFS = [
    [
      'PS72',
      'S. V. Patankar and D. B. Spalding, 1972. A calculation procedure for heat, mass and momentum transfer in three-dimensional parabolic flows. International Journal of Heat and Mass Transfer 15, 1787–1806.',
    ],
    [
      'VDR84',
      'J. P. Van Doormaal and G. D. Raithby, 1984. Enhancements of the SIMPLE method for predicting incompressible fluid flows. Numerical Heat Transfer 7, 147–163.',
    ],
    [
      'Iss86',
      'R. I. Issa, 1986. Solution of the implicitly discretised fluid flow equations by operator-splitting. Journal of Computational Physics 62, 40–65.',
    ],
    [
      'RC83',
      'C. M. Rhie and W. L. Chow, 1983. Numerical study of the turbulent flow past an airfoil with trailing edge separation. AIAA Journal 21, 1525–1532.',
    ],
    [
      'Maj88',
      'S. Majumdar, 1988. Role of underrelaxation in momentum interpolation for calculation of flow with nonstaggered grids. Numerical Heat Transfer 13, 125–132.',
    ],
    [
      'Ven95',
      'V. Venkatakrishnan, 1995. Convergence to steady state solutions of the Euler equations on unstructured grids with limiters. Journal of Computational Physics 118, 120–130.',
    ],
    [
      'Vor92',
      'H. A. van der Vorst, 1992. Bi-CGSTAB: a fast and smoothly converging variant of Bi-CG for the solution of nonsymmetric linear systems. SIAM Journal on Scientific and Statistical Computing 13, 631–644.',
    ],
    ['SA92', 'P. R. Spalart and S. R. Allmaras, 1992. A one-equation turbulence model for aerodynamic flows. AIAA Paper 92-0439.'],
    [
      'LS74',
      'B. E. Launder and D. B. Spalding, 1974. The numerical computation of turbulent flows. Computer Methods in Applied Mechanics and Engineering 3, 269–289.',
    ],
    [
      'Yak92',
      'V. Yakhot, S. A. Orszag, S. Thangam, T. B. Gatski and C. G. Speziale, 1992. Development of turbulence models for shear flows by a double expansion technique. Physics of Fluids A 4, 1510–1520.',
    ],
    ['Men94', 'F. R. Menter, 1994. Two-equation eddy-viscosity turbulence models for engineering applications. AIAA Journal 32, 1598–1605.'],
    [
      'Men03',
      'F. R. Menter, M. Kuntz and R. Langtry, 2003. Ten years of industrial experience with the SST turbulence model. Turbulence, Heat and Mass Transfer 4, 625–632.',
    ],
    [
      'ND99',
      'F. Nicoud and F. Ducros, 1999. Subgrid-scale stress modelling based on the square of the velocity gradient tensor. Flow, Turbulence and Combustion 62, 183–200.',
    ],
    ['Spa61', 'D. B. Spalding, 1961. A single formula for the law of the wall. Journal of Applied Mechanics 28, 455–458.'],
    [
      'Jay69',
      'C. L. V. Jayatilleke, 1969. The influence of Prandtl number and surface roughness on the resistance of the laminar sub-layer to momentum and heat transfer. Progress in Heat and Mass Transfer 1, 193–329.',
    ],
    [
      'Roa94',
      'P. J. Roache, 1994. Perspective: a method for uniform reporting of grid refinement studies. Journal of Fluids Engineering 116, 405–413.',
    ],
    [
      'DVD83',
      'G. de Vahl Davis, 1983. Natural convection of air in a square cavity: a bench mark numerical solution. International Journal for Numerical Methods in Fluids 3, 249–264.',
    ],
    [
      'Wil89',
      'C. H. K. Williamson, 1989. Oblique and parallel modes of vortex shedding in the wake of a circular cylinder at low Reynolds numbers. Journal of Fluid Mechanics 206, 579–627.',
    ],
    [
      'Shah78',
      'R. K. Shah, 1978. A correlation for laminar hydrodynamic entry length solutions for circular and noncircular ducts. Journal of Fluids Engineering 100, 177–179.',
    ],
    ['Hoe65', 'S. F. Hoerner, 1965. Fluid-Dynamic Drag. Published by the author.'],
  ];

  /* ================================================================ 7. glossary */
  // [term, other names people use, meaning, where it lives in the app]
  const WORDS = [
    ['Adiabatic wall', 'insulated wall|zero heat flux', 'A wall that no heat crosses. Walls start out this way: a heat flux of zero.', 'bcs'],
    [
      'Algebraic multigrid',
      'AMG|multigrid|V-cycle',
      'A quick way to solve very large sets of equations by also solving smaller, simplified copies of them. It runs by itself; there is nothing to set.',
      'methods',
    ],
    ['Angle of attack', 'AoA|incidence|alpha', 'The angle between a wing\u2019s chord line and the wind that meets it.', 'mesh'],
    [
      'Area-weighted average',
      'area average|facet average',
      'An average in which every square centimetre of a surface counts the same. Right for pressure on a duct section.',
      'reports',
    ],
    [
      'Aspect ratio',
      'stretched cells|cell aspect ratio',
      'The long side of a cell over its short side. High values are fine flat against a wall and troublesome elsewhere.',
      'mesh',
    ],
    [
      'Axisymmetric',
      '2D axisymmetric|body of revolution',
      'Round about a line, so one flat slice describes the whole thing. The line is y = 0 here.',
      'mesh',
    ],
    [
      'Backflow',
      'reversed flow|reverse flow at outlet',
      'Fluid coming back in through an outlet. Usually the outlet sits too close to a swirl.',
      'bcs',
    ],
    [
      'Backward-facing step',
      'BFS|sudden expansion test',
      'A channel whose floor drops suddenly. The flow separates at the edge and rejoins the floor downstream, which makes it a standard test.',
      'mesh',
    ],
    [
      'Bernoulli\u2019s equation',
      'bernoulli',
      'Along a streamline without friction, pressure plus ½ρU² stays the same: faster means lower pressure. A good first check on nozzles.',
      'reports',
    ],
    [
      'Blockage',
      'blockage ratio|solid blockage',
      'The share of a tunnel\u2019s cross-section taken up by the body in it. Above about 5% the walls squeeze the flow and raise the drag.',
      'mesh',
    ],
    ['Body force', 'momentum source|volume force', 'A push on every bit of fluid, such as gravity, given as newtons per cubic metre.', 'cells'],
    [
      'Boundary condition',
      'BC|boundary settings',
      'What you know about the flow at an edge of the domain. The solver works out everything else from these.',
      'bcs',
    ],
    [
      'Boundary layer',
      'wall layer|viscous layer',
      'The thin zone next to a surface where the speed climbs from zero to that of the stream. Friction and heat transfer are decided in it.',
      'mesh',
    ],
    [
      'Boussinesq approximation',
      'boussinesq',
      'Treats density as constant except where gravity acts on it. Good for warm air or water when temperatures differ by a few tens of degrees.',
      'material',
    ],
    ['Buoyancy', 'natural convection force|thermal lift', 'Warm fluid is lighter, so it rises. Needs gravity and a density that changes.', 'general'],
    [
      'Cell',
      'control volume|element|finite volume',
      'One of the small pieces the fluid is divided into. Each holds a single value of speed, pressure and temperature.',
      'mesh',
    ],
    [
      'Cell zone',
      'fluid zone|region|sub-domain',
      'A named group of cells that can have its own settings, such as porous resistance or a heat source.',
      'cells',
    ],
    [
      'Central differencing',
      'CDS|bounded central|linear interpolation',
      'Takes the value at a face from both sides equally. It smears least and ripples most, so it suits large eddy runs.',
      'methods',
    ],
    [
      'Checkerboarding',
      'odd-even decoupling|pressure wiggles',
      'A false zigzag in pressure from cell to cell. The way face fluxes are built here prevents it.',
      'methods',
    ],
    [
      'Collocated grid',
      'co-located|cell-centred|cell-centered',
      'Speed and pressure stored at the same points. Simple on any cell shape, given the right treatment of face fluxes.',
      'methods',
    ],
    [
      'Compressible flow',
      'variable density|gas dynamics',
      'Flow fast enough for the gas to be squeezed noticeably, from about Mach 0.3. Choose the ideal gas law.',
      'material',
    ],
    [
      'Conjugate heat transfer',
      'CHT|solid conduction|coupled wall',
      'Solving heat in the fluid and in the solid it touches at the same time.',
      'cells',
    ],
    [
      'Conservation',
      'balance|conservative scheme',
      'What leaves one cell enters the next, so nothing is lost inside the domain. The flux report is the test of it.',
      'reports',
    ],
    [
      'Contact angle',
      'wetting angle|wall adhesion',
      'The angle at which a liquid surface meets a wall. Small angles wet it, large ones bead up.',
      'bcs',
    ],
    [
      'Continuity',
      'mass conservation|mass equation',
      'The rule that mass is neither made nor lost. Its residual shows how much each cell is still out.',
      'monitors',
    ],
    ['Contour', 'colour plot|filled contour|isolines', 'A picture in which colour shows a value at every point.', 'contours'],
    ['Convection', 'advection|transport', 'Being carried along by the flow, as smoke is by the wind.', 'methods'],
    [
      'Convergence',
      'converged solution|settled',
      'The point where more iterations no longer change the answer. A run that has merely ended may not be there.',
      'monitors',
    ],
    ['Courant number', 'CFL|CFL number', 'How many cells the flow crosses in one time step.', 'run'],
    [
      'Darcy friction factor',
      'friction factor|moody chart',
      'Pipe friction as a plain number: f = Δp ÷ (L/D × ½ρU²). It is 64/Re in laminar flow and about 0.018 at Re 100,000 in a smooth pipe.',
      'reports',
    ],
    ['Dean vortices', 'secondary flow|bend swirl', 'A pair of swirls that appear in a bend because the faster core is thrown outward.', 'lines'],
    [
      'Detached eddy simulation',
      'DES|DDES|hybrid RANS-LES',
      'Averaged turbulence near walls, resolved eddies away from them. Transient and 3D.',
      'models',
    ],
    [
      'Diffusion',
      'conduction|molecular transport',
      'Spreading from high to low without being carried: heat in still air, dye in still water.',
      'material',
    ],
    ['Dirichlet condition', 'fixed value', 'A boundary where the value itself is given, such as a wall at 350 K.', 'bcs'],
    ['Discrete phase', 'DPM|particle tracking|lagrangian particles', 'Droplets, dust or bubbles followed one by one through the flow.', 'lines'],
    ['Discretisation', 'discretization|numerical scheme', 'Turning smooth equations into sums over cells.', 'methods'],
    ['Dissipation rate', 'epsilon|turbulent dissipation', 'How quickly turbulence turns into heat, written ε.', 'contours'],
    ['Divergence', 'blow-up|floating point error|unstable run', 'A run whose errors grow until the numbers mean nothing.', 'controls'],
    ['Drag coefficient', 'Cd|CD|drag', 'Drag divided by ½ρU² times a reference area. It lets you compare shapes of any size.', 'monitors'],
    ['Dynamic mesh', 'moving mesh|deforming mesh|ALE', 'A mesh whose points move during the run to follow a moving part.', 'mesh'],
    [
      'Eddy dissipation',
      'EDM|mixing-controlled burning',
      'A combustion model in which fuel burns as fast as turbulence mixes it with air.',
      'models',
    ],
    ['Energy equation', 'heat equation|temperature equation', 'The balance that gives temperature. Switch on heat transfer to solve it.', 'models'],
    [
      'Entrance length',
      'development length|entry length',
      'The stretch of pipe the flow needs to settle into its final profile: about 0.06·Re diameters when laminar, some 20 to 40 diameters when turbulent.',
      'mesh',
    ],
    ['Equation of state', 'gas law|real gas', 'The link between pressure, temperature and density.', 'material'],
    ['Euler equations', 'inviscid equations', 'The flow equations with friction left out.', 'models'],
    ['Far field', 'free stream|freestream boundary', 'The undisturbed stream a long way from the body, or the boundary that stands for it.', 'bcs'],
    [
      'Finite volume method',
      'FVM',
      'Keeping accounts for every cell: what crosses its faces must explain what changes inside. This is how the solver works.',
      'methods',
    ],
    ['First-order upwind', 'upwind differencing|UDS', 'Assumes each face carries the value of the cell upstream. Sturdy and smeary.', 'methods'],
    ['Fluid-structure interaction', 'FSI|flow-induced vibration', 'The flow pushes a part, the part moves, and that changes the flow.', 'mesh'],
    ['Flux', 'flow rate through a face', 'The amount of something crossing a surface each second: mass, heat, momentum.', 'reports'],
    ['Free surface', 'liquid surface|interface', 'The boundary between a liquid and a gas that is free to move, as in a tank or a river.', 'models'],
    [
      'Friction velocity',
      'shear velocity|u-tau|u*',
      'Wall friction written as a speed: the square root of wall shear stress over density. It sets the scale of the wall layer.',
      'contours',
    ],
    ['Fully developed flow', 'developed profile', 'Flow whose profile no longer changes along the duct, only its pressure.', 'plots'],
    [
      'Gauge pressure',
      'relative pressure',
      'Pressure measured from the operating pressure. All pressures you type and read here are gauge.',
      'general',
    ],
    ['Grashof number', 'Gr', 'Buoyancy compared with friction. Times the Prandtl number it gives the Rayleigh number.', 'general'],
    ['Green\u2013Gauss gradient', 'green gauss', 'Finds the slope of a value in a cell from its values on the faces.', 'methods'],
    [
      'Grid convergence index',
      'GCI|discretisation error|mesh uncertainty',
      'A standard estimate of the error left by the mesh, worked out from two or three meshes.',
      'plots',
    ],
    ['Growth rate', 'expansion ratio|inflation ratio', 'How much bigger each cell is than its neighbour. Around 1.2 is comfortable.', 'mesh'],
    [
      'Hanging node',
      'non-conforming mesh|2:1 refinement',
      'A mesh point that sits in the middle of a neighbour\u2019s face, left by local refinement. The solver accepts them.',
      'mesh',
    ],
    ['Heat flux', 'q\u2033|W/m2', 'Heat crossing one square metre each second. Positive goes into the fluid.', 'bcs'],
    [
      'Heat transfer coefficient',
      'HTC|film coefficient|h value',
      'Heat flux divided by a temperature difference. Always ask which difference was used.',
      'bcs',
    ],
    ['Hybrid mesh', 'mixed mesh', 'Thin four-sided layers along walls with triangles filling the rest.', 'mesh'],
    [
      'Hydraulic diameter',
      'Dh|equivalent diameter',
      'Four times the area of a duct divided by its wetted edge. It lets pipe rules work for other shapes.',
      'bcs',
    ],
    ['Ideal gas', 'perfect gas', 'A gas whose density follows pressure and temperature: ρ = p ÷ (R·T).', 'material'],
    [
      'Implicit scheme',
      'implicit time stepping',
      'Works out the new values from each other, all at once. Long steps stay stable, though not always accurate.',
      'methods',
    ],
    [
      'Incompressible flow',
      'constant density flow',
      'Flow in which density does not depend on pressure. Right for liquids, and for air below about 100 m/s.',
      'material',
    ],
    ['Initialization', 'initialisation|initial guess|starting values', 'Filling every cell with a first guess before the run.', 'init'],
    ['Inner iterations', 'iterations per step|sub-iterations', 'The iterations that settle one time step before the next begins.', 'run'],
    ['Inviscid flow', 'frictionless flow', 'Flow with friction ignored.', 'models'],
    ['Isosurface', 'iso-surface|surface of constant value', 'The surface, or in 2D the line, on which a result has one chosen value.', 'planes'],
    ['Iteration', 'pass|sweep', 'One round of updating speed, pressure and the rest toward balance.', 'run'],
    [
      'k-epsilon model',
      'k-e|KE model',
      'A turbulence model with one equation for the energy of the eddies and one for how fast it is lost. Sturdy in ducts; weak where flow leaves a smooth surface.',
      'models',
    ],
    [
      'k-omega SST model',
      'SST|shear stress transport|Menter model',
      'Uses ω near walls and ε-like behaviour in the stream, with a cap that helps it predict separation. The usual first choice.',
      'models',
    ],
    [
      'Kinematic viscosity',
      'nu|momentum diffusivity',
      'Viscosity divided by density. About 1.5 × 10⁻⁵ m²/s for air and 1.0 × 10⁻⁶ for water at 20 °C.',
      'material',
    ],
    ['Laminar flow', 'smooth flow|streamline flow', 'Flow that moves in smooth layers, without eddies.', 'models'],
    ['Large eddy simulation', 'LES', 'Follows the big eddies in time and models only those too small for the mesh. Costly and detailed.', 'models'],
    [
      'Latent heat',
      'heat of fusion|heat of vaporisation',
      'Heat taken up or given out by melting, freezing, boiling or condensing, at a steady temperature.',
      'material',
    ],
    [
      'Law of the wall',
      'log law|logarithmic layer|u+ y+',
      'The near-universal speed profile in a turbulent wall layer: straight at first, logarithmic from y+ of about 30.',
      'models',
    ],
    [
      'Least-squares gradient',
      'LSQ gradient|least squares cell based',
      'Fits the best slope through a cell and its neighbours. The starting choice here.',
      'methods',
    ],
    ['Lift coefficient', 'Cl|CL|downforce coefficient', 'The force across the stream, divided by ½ρU² times a reference area.', 'monitors'],
    ['Mach number', 'Ma|M', 'Speed divided by the speed of sound. Above about 0.3, treat air as compressible; above 1 there are shocks.', 'contours'],
    ['Mass flow rate', 'kg/s|throughput', 'Kilograms crossing a surface each second.', 'reports'],
    [
      'Mass-weighted average',
      'flow-weighted average|bulk temperature|mixing cup temperature',
      'An average in which fast, dense parts of the stream count more. Right for the temperature or tracer leaving a duct.',
      'reports',
    ],
    ['Mesh', 'grid', 'All the cells together.', 'mesh'],
    [
      'Mesh adaption',
      'AMR|adaptive refinement|grid adaption',
      'Splitting cells where the solution changes fast, using the solution itself as the guide.',
      'mesh',
    ],
    [
      'Mesh independence',
      'grid independence|grid convergence',
      'Reached when a finer mesh no longer moves the answer by an amount you care about.',
      'mesh',
    ],
    ['Mixture fraction', 'non-premixed variable', 'The share of the local mixture that came from the fuel stream.', 'models'],
    [
      'Moment coefficient',
      'Cm|pitching moment|torque coefficient',
      'A turning force divided by ½ρU² times an area and a length, about a centre you choose.',
      'monitors',
    ],
    ['Monitor', 'report definition|convergence monitor|probe history', 'A value followed while the run goes on.', 'monitors'],
    [
      'Moving reference frame',
      'MRF|frame motion|frozen rotor',
      'Solves a spinning region as if you stood on it, so a rotor can be treated as steady.',
      'cells',
    ],
    [
      'Navier\u2013Stokes equations',
      'momentum equations',
      'Newton\u2019s second law for a fluid with friction. Together with mass conservation they describe nearly every everyday flow.',
      'models',
    ],
    ['Neumann condition', 'fixed gradient|zero gradient', 'A boundary where the slope is given, not the value; a heat flux is one.', 'bcs'],
    ['No-slip condition', 'no slip|sticking wall', 'Fluid touching a wall moves with the wall.', 'bcs'],
    [
      'Non-Newtonian fluid',
      'shear thinning|shear thickening|blood|slurry',
      'A fluid whose viscosity depends on how fast it is sheared, such as paint, ketchup or blood.',
      'material',
    ],
    [
      'Non-orthogonality',
      'orthogonality|face angle',
      'The angle between a face and the line joining the two cells it separates. 0° is best; over 80° is trouble.',
      'mesh',
    ],
    [
      'Numerical diffusion',
      'false diffusion|artificial viscosity|smearing',
      'Blurring that comes from the scheme and the mesh, not from physics. A finer mesh or second order reduces it.',
      'methods',
    ],
    [
      'Nusselt number',
      'Nu',
      'Heat moved by a flowing fluid compared with what still fluid would conduct. 1 means the flow does not help.',
      'reports',
    ],
    [
      'Operating pressure',
      'reference pressure|ambient pressure',
      'The level all other pressures are measured from. Only an ideal gas cares about its actual value.',
      'general',
    ],
    [
      'Order of accuracy',
      'first order|second order',
      'How fast the error falls as cells shrink. Halving the cells halves a first-order error and quarters a second-order one.',
      'methods',
    ],
    ['Outflow', 'fully developed outlet', 'An outlet that assumes nothing changes across it. Use it only far downstream.', 'bcs'],
    [
      'Overset mesh',
      'chimera|overlapping mesh',
      'Meshes that overlap and swap values, so that one can move through another. Not available here.',
      'mesh',
    ],
    [
      'Péclet number',
      'Pe|cell peclet',
      'Being carried compared with spreading. High values mean sharp fronts, which are harder to keep crisp.',
      'methods',
    ],
    [
      'Periodic boundary',
      'cyclic boundary|repeating section',
      'Two edges joined so that what leaves one enters the other. One repeat then stands for a whole row.',
      'mesh',
    ],
    ['Phase change material', 'PCM|melting|solidification', 'A material used for the heat it stores by melting.', 'material'],
    ['PISO', 'pressure implicit with splitting', 'Corrects pressure twice in each pass. Suits runs through time.', 'methods'],
    ['Porous zone', 'porous media|packed bed|filter|darcy', 'A region that resists the flow like a filter, without meshing its holes.', 'cells'],
    ['Potential flow', 'ideal flow|irrotational flow', 'Flow without friction or swirl. Quick to solve, and the smooth first guess here.', 'init'],
    [
      'Power-law fluid',
      'flow index|consistency index',
      'A simple rule for fluids that thin or thicken when sheared: viscosity = K × (shear rate)ⁿ⁻¹.',
      'material',
    ],
    ['Prandtl number', 'Pr', 'How fast momentum spreads compared with heat: 0.7 for air, 7 for water, hundreds for oil.', 'material'],
    [
      'Pressure coefficient',
      'Cp|CP',
      'Pressure divided by ½ρU². It is 1 where the stream is brought to rest and negative where it speeds up.',
      'contours',
    ],
    [
      'Pressure\u2013velocity coupling',
      'coupling scheme|p-v coupling',
      'The method that finds a pressure field which makes the speeds conserve mass.',
      'methods',
    ],
    ['Prism layers', 'inflation layers|boundary layer mesh', 'Thin flat cells stacked along a wall, called wall layers here.', 'mesh'],
    [
      'Q-criterion',
      'Q criterion|vortex identification',
      'Positive where the fluid turns more than it stretches. An isosurface of a small positive value shows vortices.',
      'planes',
    ],
    [
      'Radiation',
      'thermal radiation|P-1|P1 model',
      'Heat sent as light. It starts to matter above a few hundred degrees, and sooner in still air.',
      'models',
    ],
    ['RANS', 'reynolds-averaged|time-averaged equations', 'Solving for the average flow and modelling all the turbulence.', 'models'],
    [
      'Rayleigh number',
      'Ra',
      'Buoyancy compared with friction and conduction. Below about 1,700 a layer heated from below stays still; near 10⁹ a warm wall\u2019s layer turns turbulent.',
      'general',
    ],
    ['Realizable k-epsilon', 'realisable|RKE', 'A k-ε model whose constant adapts to the strain, so it does better in jets and swirls.', 'models'],
    ['Reattachment length', 'recirculation length|bubble length', 'The distance from where flow leaves a wall to where it rejoins it.', 'plots'],
    [
      'Reference values',
      'reference area|reference velocity',
      'The speed, density, area and length used to turn forces into coefficients. They do not change the flow.',
      'ref',
    ],
    [
      'Residual',
      'residuals|scaled residual|imbalance',
      'How far an equation is from balancing, added up over all cells. Falling is good; low and flat is done.',
      'monitors',
    ],
    [
      'Reynolds number',
      'Re',
      'The push of the moving fluid compared with its friction: ρUL/μ. Low is smooth and syrupy, high is turbulent.',
      'material',
    ],
    ['Reynolds stresses', 'turbulent stresses', 'The extra mixing of momentum caused by eddies, as it appears in the averaged equations.', 'models'],
    [
      'Rhie\u2013Chow interpolation',
      'momentum interpolation|pressure smoothing',
      'The way face fluxes include the pressure difference between neighbours, which stops zigzag pressure.',
      'methods',
    ],
    [
      'Richardson extrapolation',
      'extrapolated value|zero grid spacing',
      'Uses the trend over several meshes to guess the answer on a perfect one.',
      'plots',
    ],
    ['RNG k-epsilon', 'renormalisation group', 'A k-ε variant with an extra term for fast strain, better around curves.', 'models'],
    ['Schmidt number', 'Sc|turbulent Schmidt number', 'How fast momentum spreads compared with a dissolved substance.', 'material'],
    [
      'Second-order upwind',
      'linear upwind|SOU',
      'Uses the upstream cell and its slope, so edges stay sharp. The normal choice for results.',
      'methods',
    ],
    [
      'Separation',
      'flow separation|stall|detached flow',
      'Where the flow can no longer follow a surface and lifts off, leaving a swirl behind.',
      'lines',
    ],
    ['Shock wave', 'shock|oblique shock', 'A jump in pressure, thinner than a hair, that slows supersonic flow at a stroke.', 'contours'],
    [
      'SIMPLE',
      'semi-implicit pressure linked',
      'Guesses the pressure, finds the speeds, corrects both, repeats. Slower than SIMPLEC and hard to upset.',
      'methods',
    ],
    [
      'SIMPLEC',
      'simple consistent',
      'SIMPLE with a better correction, so pressure can take its full step. The starting choice for steady runs.',
      'methods',
    ],
    ['Skewness', 'skewed cell|equiangle skew', 'How far a cell is from its ideal shape. The mesh report here gives the face angle instead.', 'mesh'],
    ['Skin friction coefficient', 'Cf|friction coefficient', 'Wall shear stress divided by ½ρU².', 'contours'],
    [
      'Slope limiter',
      'limiter|gradient limiter|venkatakrishnan',
      'Trims gradients that would create false highs and lows next to a sharp change.',
      'methods',
    ],
    ['Source term', 'sink|volumetric source', 'Something made or removed inside the fluid: heat, force, tracer.', 'cells'],
    ['Spalart\u2013Allmaras model', 'SA model|one-equation model', 'A turbulence model with a single equation, made for wings.', 'models'],
    [
      'Species transport',
      'mass fraction|mixture|component',
      'Following each gas of a mixture as it is carried, spreads and perhaps reacts.',
      'models',
    ],
    [
      'Specific dissipation rate',
      'omega|turbulence frequency',
      'Dissipation divided by the energy of the eddies, written ω. High close to walls.',
      'contours',
    ],
    ['Stagnation point', 'stagnation pressure point', 'Where the stream meets a body head-on and stops. Pressure is highest there.', 'contours'],
    ['Steady flow', 'steady state', 'Flow that no longer changes with time.', 'general'],
    [
      'STL file',
      'stereolithography|triangulated surface',
      'A part described by a skin of triangles. It has no units and no names, so check the scale.',
      'mesh',
    ],
    ['Strain rate', 'shear rate', 'How fast neighbouring bits of fluid slide past or pull away from each other.', 'contours'],
    ['Streamline', 'pathline|flow line', 'A line that follows the direction of the flow. In steady flow, fluid travels along it.', 'lines'],
    [
      'Strouhal number',
      'St|shedding frequency',
      'Shedding frequency times size over speed: fD/U. Near 0.2 for round bars at everyday speeds.',
      'monitors',
    ],
    ['Structured mesh', 'mapped mesh|block mesh', 'Cells in regular rows and columns. Efficient, but only fits simple shapes.', 'mesh'],
    ['Subgrid model', 'SGS model|WALE|smagorinsky', 'Stands in for the eddies too small for the mesh in a large eddy run.', 'models'],
    ['Surface tension', 'capillary force', 'The pull that rounds off drops and bubbles. It matters at a few millimetres and below.', 'material'],
    ['Sutherland\u2019s law', 'sutherland', 'How the viscosity of a gas rises with temperature.', 'material'],
    ['Symmetry plane', 'mirror plane', 'A cut where one side mirrors the other, so half the problem is enough.', 'bcs'],
    [
      'Thermal conductivity',
      'k value|lambda',
      'How readily heat passes through a material: 0.026 W/m·K for air, 0.6 for water, about 400 for copper.',
      'material',
    ],
    ['Time step', 'dt|delta t|time step size', 'The slice of time each step of a transient run covers.', 'run'],
    [
      'Total pressure',
      'stagnation pressure|p0|pitot pressure',
      'The pressure the fluid would reach if brought gently to rest: p + ½ρU² at low speed. Losses show up as a drop in it.',
      'contours',
    ],
    ['Total temperature', 'stagnation temperature|T0', 'The temperature a fast gas reaches when brought to rest.', 'bcs'],
    ['Tracer', 'passive scalar|dye|user-defined scalar', 'A marker carried by the flow without affecting it.', 'models'],
    ['Transient run', 'unsteady|time-dependent|URANS', 'A run that follows the flow through time.', 'general'],
    [
      'Transition',
      'laminar-turbulent transition|critical reynolds number',
      'The change from smooth to turbulent flow in a wall layer. No model here predicts where it happens.',
      'models',
    ],
    [
      'Turbulence intensity',
      'TI|Tu|free-stream turbulence',
      'The size of the speed fluctuations as a share of the speed. Under 1% in a good wind tunnel, about 5% in ducts, 10% and more behind machinery.',
      'bcs',
    ],
    ['Turbulent kinetic energy', 'TKE|k', 'The energy of the eddies in each kilogram of fluid.', 'contours'],
    ['Turbulent Prandtl number', 'Prt', 'How well eddies mix momentum compared with heat. About 0.85.', 'material'],
    [
      'Turbulent viscosity',
      'eddy viscosity|mut',
      'The extra stirring by eddies, written as if it were viscosity. Often hundreds of times the real thing.',
      'contours',
    ],
    [
      'Turbulent viscosity ratio',
      'eddy viscosity ratio|mut/mu',
      'Turbulent viscosity over the real one. At an inlet: 1 to 10 in clean external flow, 10 to 100 in ducts.',
      'bcs',
    ],
    [
      'Under-relaxation',
      'URF|relaxation factor|damping',
      'Taking only part of each correction so the run stays steady. Lower is safer and slower.',
      'controls',
    ],
    ['Unstructured mesh', 'triangular mesh|tet mesh|polyhedral', 'Cells of any shape joined in any pattern. It fits complicated parts.', 'mesh'],
    ['User-defined function', 'UDF|named expression|user code', 'Your own rule for a value. Here you type it as a formula in x, y, z and t.', 'bcs'],
    ['Validation', 'compare with experiment', 'Asking whether the right equations were solved: does the answer match reality?', 'checks'],
    ['Venturi', 'throat|flow meter', 'A pipe that narrows and widens again. The pressure dip at the throat gives the flow rate.', 'mesh'],
    [
      'Verification',
      'code verification|exact solution test',
      'Asking whether the equations were solved right: does the answer match a known solution?',
      'checks',
    ],
    ['View factor', 'shape factor|surface to surface radiation', 'The share of the heat leaving one surface that lands on another.', 'bcs'],
    ['Viscosity', 'dynamic viscosity|mu', 'How strongly a fluid resists being sheared. Honey is high, air is low.', 'material'],
    ['Viscous heating', 'friction heating|viscous dissipation', 'Heat made by fluid rubbing on itself. Left out here.', 'models'],
    ['Viscous sublayer', 'laminar sublayer', 'The innermost skin of a turbulent wall layer, below y+ of about 5, where friction rules.', 'mesh'],
    ['Volume fraction', 'VOF|phase fraction|alpha', 'The share of a cell filled by one fluid when two are present.', 'contours'],
    ['Vortex shedding', 'karman vortex street|von karman', 'Swirls leaving a blunt body from one side, then the other, at a steady beat.', 'general'],
    ['Vorticity', 'spin|curl of velocity', 'How fast the fluid spins locally. In 2D, positive is counter-clockwise.', 'contours'],
    ['Wake', 'separated wake|velocity deficit', 'The slow, disturbed flow behind a body.', 'contours'],
    ['Wall function', 'wall treatment|log-law wall', 'A formula for the wall layer that spares you from meshing it.', 'models'],
    ['Wall shear stress', 'tau_w|wall friction|skin friction', 'Friction of the fluid on a wall, per square metre.', 'contours'],
    [
      'y+',
      'yplus|y plus|wall unit|dimensionless wall distance',
      'Distance from the wall measured in units of the viscous layer. It tells you whether the first cell suits the turbulence model.',
      'contours',
    ],
  ];

  /* ================================================================ helpers */
  const slug = s =>
      String(s)
        .toLowerCase()
        .replace(/\+/g, ' plus')
        .replace(/[\u2019']/g, '')
        .replace(/[^a-z0-9\u00c0-\u024f]+/g, '-')
        .replace(/^-|-$/g, ''),
    num = (v, n = 4) => {
      if (v === null || v === undefined || !isFinite(v)) return '\u2013';
      if (v === 0) return '0';
      const a = Math.abs(v);
      if (a >= 1e7 || a < 1e-4) {
        const [m, e] = v.toExponential(n - 1).split('e');
        return +m + ' × 10' + String(+e).replace(/[-\d]/g, c => '⁻⁰¹²³⁴⁵⁶⁷⁸⁹'['-0123456789'.indexOf(c)]);
      }
      const r = +v.toPrecision(n);
      return a >= 1e4 ? Math.round(r).toLocaleString('en-US') : String(r);
    };
  function h(tag, props, ...kids) {
    const [t, ...cls] = tag.split('.'),
      e = document.createElement(t || 'div');
    if (cls.length) e.className = cls.join(' ');
    for (const k in props || {}) {
      const v = props[k];
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    e.append(...kids.flat(9).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
    return e;
  }
  const store = {
    get(k, d) {
      try {
        const v = JSON.parse(localStorage.getItem('rillwork.guide.' + k));
        return v === null || v === undefined ? d : v;
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem('rillwork.guide.' + k, JSON.stringify(v));
      } catch (e) {
        /* private browsing: nothing is remembered */
      }
    },
  };

  /* ================================================================ talking to the app
     The app object is described in SPEC.md. Everything beyond that list is looked for by name and has a fallback,
     so the guide keeps working if the app changes. */
  let app = null;
  const has = f => app && typeof app[f] === 'function',
    zones = () => ((app && app.geo && app.geo.zones) || []).map(z => z.name),
    panels = () => (MR.schema && MR.schema.panels) || [],
    pageEntries = () => (MR.pageExt || []).map(p => p.id),
    // outline entries that exist without a panel of settings
    FIXED = {
      mesh: 'Shape and mesh',
      cells: 'Cell zones',
      bcs: 'Boundaries',
      contours: 'Contours',
      vectors: 'Vectors',
      lines: 'Streamlines and particles',
      planes: 'Planes and isosurfaces',
      plots: 'Plots',
      reports: 'Reports',
      checks: 'Checks',
    };
  const entryTitle = id => {
    const p = panels().find(p => p.id === id),
      e = (MR.pageExt || []).find(p => p.id === id);
    return (p && p.title) || (e && e.panel && e.panel.title) || FIXED[id] || '';
  };
  const entryExists = id =>
    !!FIXED[id] || /^(bc|cell):/.test(id) || panels().some(p => p.id === id) || pageEntries().includes(id) || (!MR.schema && id !== 'study');
  // 'bc/inlet:U' -> {entry:'bc:inlet', path:'bc.inlet.U', zone:'inlet'}
  function target(s) {
    const i = s.indexOf(':'),
      head = i < 0 ? s : s.slice(0, i),
      path = i < 0 ? '' : s.slice(i + 1);
    if (head.startsWith('bc/')) {
      const zone = head.slice(3);
      return { entry: 'bc:' + zone, zone, path: path && 'bc.' + zone + '.' + path };
    }
    return { entry: head, path };
  }
  // the app lists page add-ons as 'ext:<id>'
  const listed = id => (pageEntries().includes(id) ? 'ext:' + id : id);
  function openEntry(t) {
    let { entry, path } = t;
    if (t.zone && !zones().includes(t.zone)) {
      say('This case has no boundary called \u201c' + t.zone + '\u201d, so here is the list.');
      entry = 'bcs';
      path = '';
    }
    if (has('select')) return void app.select(listed(entry), path ? { focus: path } : {});
    document.dispatchEvent(new CustomEvent('rillwork:open', { detail: { entry, path } }));
  }
  const say = (text, kind) => (has('toast') ? app.toast(text) : has('log') && app.log(text, kind || 'info'));
  // run a console line; without app.exec, type it into the console the way a person would
  async function exec(line) {
    if (has('exec')) {
      if ((await app.exec(line)) === false) throw Error('The console could not do that. Its last line says why.');
      return;
    }
    const box = document.getElementById('con-in'),
      form = document.getElementById('con-form');
    if (!box || !form) throw Error('Type this in the console: ' + line);
    box.value = line;
    form.requestSubmit();
  }
  async function openExample(id) {
    if (has('example')) return app.example(id);
    const known = ((MR.schema && MR.schema.examples) || []).some(x => x.id === id);
    if (!known) throw Error('That ready-made case is not in this version.');
    const opened = new Promise((ok, no) => {
      const f = () => (clearTimeout(t), app.off('mesh', f), ok()),
        t = setTimeout(() => (app.off('mesh', f), no(Error('The case did not open. The last line of the console says why.'))), 40000);
      app.on('mesh', f);
    });
    const reading = !!root;
    await exec('open ' + id);
    await opened;
    // the app shows the mesh settings after opening a case; bring the reader back to where they were
    for (let i = 0; reading && root && i < 60; i++) await new Promise(r => setTimeout(r, 50));
    if (reading && !root) openEntry({ entry: 'guide', path: '' });
  }
  const byId = id => document.getElementById(id);
  // menu actions, with the control a person would use as the fallback
  function act(id) {
    if (has('do')) return app.do(id);
    if (id === 'save' || id === 'undo') return exec(id);
    if (id === 'image') return exec('export image');
    const b = byId(id === 'script' ? 'b-script' : 'm-file');
    if (!b) return say('Look in the File menu.');
    // let the click that opened this finish first, or the menu would close again at once
    setTimeout(() => {
      b.click();
      const want = { examples: /ready-made/i, open: /open/i }[id],
        hit = want && [...document.querySelectorAll('#menu button')].find(e => want.test(e.textContent));
      if (hit) hit.click();
    }, 0);
  }
  function openTab(id) {
    if (has('tab')) return app.tab(id);
    const b = byId('t-' + id);
    if (b) b.click();
  }

  // the history of a monitor, as [time, value] pairs
  function historyOf(id) {
    const T = app && app.trace;
    if (!T || !T.mon || !T.mon[id]) return [];
    return T.mon[id].map((v, i) => [T.t[i], v]).filter(p => p[1] !== null && isFinite(p[1]));
  }
  // period of a swinging monitor: mean time between upward crossings of its middle over the last cycles
  function period(a, id) {
    const L = historyOf(id);
    if (L.length < 40) throw Error('There is not enough history yet. Run about 300 steps first.');
    const tail = L.slice(-Math.min(L.length, 600)),
      late = tail.slice(Math.floor(tail.length / 2)),
      mid = (Math.max(...late.map(p => p[1])) + Math.min(...late.map(p => p[1]))) / 2,
      up = [];
    for (let i = 1; i < tail.length; i++)
      if (tail[i - 1][1] < mid && tail[i][1] >= mid)
        up.push(tail[i - 1][0] + ((tail[i][0] - tail[i - 1][0]) * (mid - tail[i - 1][1])) / (tail[i][1] - tail[i - 1][1]));
    if (up.length < 3) throw Error('Lift has not completed two swings yet. Run about 300 more steps.');
    const last = up.slice(-5);
    return (last[last.length - 1] - last[0]) / (last.length - 1);
  }
  const angleOf = a => {
    const p = a.recipe && a.recipe.params;
    return p && p.aoa !== undefined ? +p.aoa : NaN;
  };
  const coefMonitors = z => [
    { id: 'drag', name: 'Drag coefficient', kind: 'coef', dir: 'drag', angle: 0, zones: z },
    { id: 'lift', name: 'Lift coefficient', kind: 'coef', dir: 'lift', angle: 0, zones: z },
  ];

  /* ================================================================ markup to DOM */
  const TOKEN = /(\*\*[^*]+\*\*|`[^`]+`|\[\[[^\]]+\]\]|\{\{[^}]+\}\}|\[(?:[A-Z][A-Za-z]*\d{2})(?:, [A-Z][A-Za-z]*\d{2})*\])/;
  function link(kind, fn, label, title) {
    return h('button.mg-link.' + kind, { type: 'button', title: title || null, onclick: fn }, label);
  }
  function inline(text) {
    const out = [];
    for (const part of String(text).split(TOKEN)) {
      if (!part) continue;
      if (part.startsWith('**')) out.push(h('strong', {}, inline(part.slice(2, -2))));
      else if (part.startsWith('`')) out.push(h('code', {}, part.slice(1, -1)));
      else if (part.startsWith('[[')) {
        const [to, ...rest] = part.slice(2, -2).split('|'),
          label = rest.join('|') || to;
        if (to.startsWith('#')) out.push(link('in', () => open(to.slice(1)), label));
        else if (to.startsWith('?')) out.push(link('word', () => open('words/' + to.slice(1)), label, meaning(to.slice(1))));
        else if (to.startsWith('do:')) out.push(link('app', e => leave(() => act(to.slice(3)), e), label));
        else if (to.startsWith('tab:')) out.push(link('app', e => leave(() => openTab(to.slice(4)), e), label));
        else if (to.startsWith('ex:')) out.push(link('app', e => attempt(e.currentTarget, () => openExample(to.slice(3))), label));
        else {
          const t = target(to);
          out.push(entryExists(t.entry) ? link('app', e => leave(() => openEntry(t), e), label) : label);
        }
      } else if (part.startsWith('{{')) {
        const [id, label] = part.slice(2, -2).split('|');
        out.push(actionButton(id, label));
      } else if (/^\[[A-Z]/.test(part)) {
        const ids = part.slice(1, -1).split(', ');
        out.push(
          h(
            'sup.mg-cite',
            {},
            ids.map((id, i) => {
              const n = REFS.findIndex(r => r[0] === id) + 1;
              return [i ? ', ' : '', link('in', () => open('theory/sources'), String(n), n ? REFS[n - 1][1] : '')];
            }),
          ),
        );
      } else out.push(part);
    }
    // a citation number hugs the word before it
    out.forEach((n, i) => {
      if (typeof n === 'string' && out[i + 1] && out[i + 1].className === 'mg-cite') out[i] = n.trimEnd();
    });
    return out;
  }
  // block markup, see the top of the file
  function render(text) {
    const out = document.createDocumentFragment(),
      lines = String(text).trim().split('\n');
    let list = null,
      table = null,
      para = [];
    const flush = () => {
      if (para.length) out.append(h('p', {}, inline(para.join(' '))));
      para = [];
    };
    const close = () => {
      flush();
      list = table = null;
    };
    for (const raw of lines) {
      const l = raw.trim();
      if (!l) {
        flush();
        table = null;
        continue;
      }
      let m;
      if ((m = /^## (.*)/.exec(l))) {
        close();
        out.append(h('h4', {}, inline(m[1])));
      } else if ((m = /^- (.*)/.exec(l))) {
        flush();
        if (!list || list.tagName !== 'UL') out.append((list = h('ul')));
        list.append(h('li', {}, inline(m[1])));
      } else if ((m = /^(\d+)\. (.*)/.exec(l))) {
        flush();
        if (!list || list.tagName !== 'OL') out.append((list = h('ol', { start: m[1] })));
        list.append(h('li', {}, inline(m[2])));
      } else if (l.startsWith('|')) {
        flush();
        const cells = l
          .slice(1, l.endsWith('|') ? -1 : undefined)
          .split('|')
          .map(c => c.trim());
        if (!table) {
          table = h('tbody');
          out.append(
            h(
              'div.mg-scroll',
              { tabindex: '0' },
              h(
                'table',
                {},
                h(
                  'thead',
                  {},
                  h(
                    'tr',
                    {},
                    cells.map(c => h('th', { scope: 'col' }, inline(c))),
                  ),
                ),
                table,
              ),
            ),
          );
        } else
          table.append(
            h(
              'tr',
              {},
              cells.map((c, i) => h(i ? 'td' : 'th', i ? {} : { scope: 'row' }, inline(c))),
            ),
          );
      } else if (l.startsWith('= ')) {
        close();
        out.append(h('div.mg-eq', { tabindex: '0' }, inline(l.slice(2))));
      } else if (l.startsWith('! ')) {
        close();
        out.append(h('p.mg-note', {}, inline(l.slice(2))));
      } else if (l.startsWith('~ ')) {
        close();
        out.append(h('p.mg-quiet', {}, inline(l.slice(2))));
      } else {
        if (list && !para.length) list = null;
        para.push(l);
      }
    }
    flush();
    return out;
  }
  const plain = t =>
    String(t)
      .replace(/\{\{[^}]+\}\}/g, '')
      .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
      .replace(/\*\*|`|^[#=!~|-] ?|\|/gm, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  // run something from a button, show that it is busy, and say in place how it went
  async function attempt(button, fn, done) {
    const box = button.closest('li, p, .mg-steps > li, .mg-follow, section') || button.parentElement,
      old = box.querySelector(':scope > .mg-said');
    if (old) old.remove();
    const tell = (text, bad) => box.append(h('p.mg-said' + (bad ? '.bad' : ''), { role: 'status' }, text));
    if (!app) return tell('Open this inside Rillwork to use the button.', true);
    button.disabled = true;
    button.classList.add('busy');
    try {
      await fn();
      if (done) tell(done);
      return true;
    } catch (e) {
      tell((e && e.message) || String(e), true);
      return false;
    } finally {
      button.disabled = false;
      button.classList.remove('busy');
    }
  }
  function actionButton(id, label) {
    const a = ACTIONS[id];
    return h('button.mg-btn', { type: 'button', onclick: e => attempt(e.currentTarget, () => a.run(app), a.done) }, label);
  }

  /* ================================================================ small calculators */
  const parse = (text, unit) => {
    text = String(text).trim();
    if (MR.units && MR.units.parse && unit)
      try {
        const v = MR.units.parse(text, unit);
        if (v !== null && v !== undefined && isFinite(v)) return +v;
      } catch (e) {
        /* fall through to a plain number */
      }
    return text !== '' && isFinite(+text.replace(/,/g, '')) ? +text.replace(/,/g, '') : NaN;
  };
  // [id, label, unit, starting value]
  function sheet(id, inputs, work) {
    const out = h('div.mg-out', { 'aria-live': 'polite' }),
      box = {},
      form = h(
        'form.mg-sheet',
        { onsubmit: e => e.preventDefault(), oninput: () => update() },
        inputs.map(([k, label, unit, value]) => {
          const name = 'mg-' + id + '-' + k;
          box[k] = Array.isArray(unit)
            ? h(
                'select',
                { id: name },
                unit.map(o => h('option', { value: o[0] }, o[1])),
              )
            : h('input', { id: name, inputmode: 'decimal', autocomplete: 'off', value: value === undefined ? '' : String(value) });
          return h(
            'label',
            { for: name },
            h('span', {}, label),
            h('span.mg-in', {}, box[k], typeof unit === 'string' && unit ? h('i', {}, unit) : null),
          );
        }),
        out,
      );
    const update = () => {
      const v = {};
      for (const [k, , unit] of inputs) v[k] = Array.isArray(unit) ? box[k].value : parse(box[k].value, unit);
      out.replaceChildren(render(work(v)));
    };
    update();
    return form;
  }
  // what the current case already knows, to fill the boxes
  function current() {
    const s = (app && app.setup) || {},
      m = s.material || {},
      b = Object.values(s.bc || {}).find(b => b.type === 'velocity-inlet'),
      U = b && isFinite(+b.U) ? +b.U : 10;
    return { rho: isFinite(+m.rho) ? +m.rho : 1.225, mu: isFinite(+m.mu) ? +m.mu : 1.7894e-5, U };
  }
  const bad = v => !(v > 0) || !isFinite(v);
  const WIDGETS = {
    reynolds() {
      const c = current();
      return sheet(
        're',
        [
          [
            'kind',
            'Flow',
            [
              ['duct', 'Inside a pipe or duct'],
              ['plate', 'Along a plate or wing'],
              ['body', 'Around a round bar or blunt body'],
            ],
          ],
          ['U', 'Speed', 'm/s', c.U],
          ['L', 'Size', 'm', 0.1],
          ['rho', 'Density', 'kg/m³', c.rho],
          ['mu', 'Viscosity', 'Pa·s', c.mu],
        ],
        v => {
          if (['U', 'L', 'rho', 'mu'].some(k => bad(v[k]))) return 'Fill in every box with a number above zero.';
          const Re = (v.rho * v.U * v.L) / v.mu,
            say = {
              duct:
                Re < 2300
                  ? 'Laminar. Leave turbulence off.'
                  : Re < 4000
                    ? 'In between. It may flip either way; run it both ways and treat the gap as your uncertainty.'
                    : 'Turbulent. Use a turbulence model.',
              plate:
                Re < 5e5
                  ? 'Mostly laminar, if the stream is clean and the surface smooth.'
                  : Re < 3e6
                    ? 'Starts laminar and turns turbulent somewhere along the surface.'
                    : 'Turbulent over most of its length. Use a turbulence model.',
              body:
                Re < 47
                  ? 'Laminar, with a steady wake.'
                  : Re < 190
                    ? 'Laminar, but the wake swings from side to side. Run it through time.'
                    : Re < 1000
                      ? 'The wake is breaking up into turbulence, and it swings. Run it through time.'
                      : 'Turbulent wake. Use a turbulence model, and expect it to swing.',
            }[v.kind];
          return '**Re = ' + num(Re, 3) + '.** ' + say;
        },
      );
    },
    yplus() {
      const c = current();
      return sheet(
        'yp',
        [
          [
            'kind',
            'Wall',
            [
              ['out', 'Outside surface in a stream'],
              ['in', 'Inside a pipe or duct'],
            ],
          ],
          ['U', 'Speed', 'm/s', c.U],
          ['L', 'Length, or pipe diameter', 'm', 1],
          ['rho', 'Density', 'kg/m³', c.rho],
          ['mu', 'Viscosity', 'Pa·s', c.mu],
          ['y', 'Target y+', '', 1],
        ],
        v => {
          if (['U', 'L', 'rho', 'mu', 'y'].some(k => bad(v[k]))) return 'Fill in every box with a number above zero.';
          const Re = (v.rho * v.U * v.L) / v.mu,
            inside = v.kind === 'in',
            us = inside ? v.U * Math.sqrt((0.316 * Re ** -0.25) / 8) : v.U * Math.sqrt((0.058 * Re ** -0.2) / 2),
            first = (2 * v.y * v.mu) / (v.rho * us),
            thick = inside ? v.L / 2 : 0.37 * v.L * Re ** -0.2,
            n = Math.ceil(Math.log(1 + (thick * 0.2) / first) / Math.log(1.2)),
            low = inside ? Re < 4000 : Re < 1e5;
          return (
            '**First layer: ' +
            len(first) +
            '** high, at Re = ' +
            num(Re, 3) +
            '.\nThe wall layer is about ' +
            len(thick) +
            ' thick, so ' +
            (n > 0 ? '**' + n + ' layers** growing by 1.2 cover it.' : 'one layer already covers it.') +
            (low ? '\n~ This flow is probably laminar, where y+ has no meaning. Give the layer 10 or more cells and leave it at that.' : '')
          );
        },
      );
    },
    gci() {
      const g = MEASURED.grid;
      return sheet(
        'gci',
        [
          ['f1', 'Finest mesh', '', g[0]],
          ['f2', 'Middle mesh', '', g[1]],
          ['f3', 'Coarsest mesh', '', g[2]],
          ['r', 'Refinement factor', '', g[3]],
        ],
        v => {
          if (![v.f1, v.f2, v.f3].every(isFinite) || !(v.r > 1)) return 'Type three answers and a refinement factor above 1.';
          const a = v.f3 - v.f2,
            b = v.f2 - v.f1;
          if (b === 0)
            return a === 0
              ? 'All three agree to every digit you typed. Type more digits, or accept it.'
              : '**No change** between the two finest meshes. The middle one is fine enough for this number.';
          if (a / b < 0)
            return (
              'The answer goes **up and down** as the mesh gets finer, so no trend can be drawn. Use finer meshes, or quote half the spread, ' +
              num(Math.max(v.f1, v.f2, v.f3) / 2 - Math.min(v.f1, v.f2, v.f3) / 2, 2) +
              ', as the uncertainty.'
            );
          const p = Math.log(a / b) / Math.log(v.r);
          if (p < 0.3) return 'The changes are **not getting smaller** as the mesh gets finer. All three are still too coarse to judge.';
          const q = v.r ** Math.min(p, 3) - 1,
            ext = v.f1 - b / q,
            gci = (1.25 * Math.abs(b / v.f1)) / q;
          return (
            '**Best estimate ' +
            num(ext, 5) +
            '**, with the finest mesh within about **' +
            num(gci * 100, 2) +
            '%** of it.\nObserved order ' +
            num(p, 3) +
            (p > 3
              ? '. That is higher than the method can really give, so the estimate uses 3.'
              : p > 1.4
                ? ', close to the 2 the method should show.'
                : '. Lower than the 2 the method should show; treat the estimate with care.')
          );
        },
      );
    },
  };
  const len = m => (m < 1e-3 ? num(m * 1e6, 3) + ' µm' : m < 1 ? num(m * 1e3, 3) + ' mm' : num(m, 3) + ' m');

  /* ================================================================ pages */
  const PAGES = [
    { id: 'start', title: START.title, text: 'From a ready-made case to a checked number, in five minutes' },
    { id: 'switch', title: 'If you know another flow package', text: 'Where everything lives here, and what behaves differently' },
    { id: 'cases', title: 'Guided cases', text: 'Seven problems, step by step, with the answers to expect' },
    { id: 'choose', title: CHOOSE.title, text: 'Turbulence model, wall spacing, time step, domain, mesh' },
    { id: 'trouble', title: TROUBLE.title, text: 'Blow-ups, stalled runs, odd temperatures, lost mass' },
    { id: 'theory', title: THEORY.title, text: 'What is solved, how, and what is left out' },
    { id: 'words', title: 'Glossary', text: WORDS.length + ' terms in a sentence or two each' },
    { id: 'console', title: 'Console commands', text: 'Everything you can type' },
  ];
  // the most useful page for each settings panel: open('for/<panel>')
  const FOR = {
    mesh: 'choose/quality',
    general: 'choose/time',
    models: 'choose/model',
    material: 'choose/regime',
    cells: 'theory/equations',
    bcs: 'theory/boundaries',
    ref: 'theory/reported',
    methods: 'choose/order',
    controls: 'trouble/blowup',
    monitors: 'choose/converged',
    init: 'trouble/blowup',
    run: 'choose/step',
    contours: 'theory/reported',
    lines: 'words/streamline',
    planes: 'words/isosurface',
    vectors: 'words/vorticity',
    plots: 'choose/grid',
    reports: 'theory/reported',
    checks: 'theory/unchecked',
    study: 'choose/grid',
  };
  const wordAt = s => WORDS.find(w => slug(w[0]) === s),
    meaning = s => {
      const w = wordAt(s);
      return w ? w[2] : '';
    };

  const heading = (title, lead) => [h('h2', { tabindex: '-1' }, title), lead ? h('p.mg-lead', {}, lead) : null];
  function part(page, p) {
    const s = h('section', { id: 'mg-' + page + '-' + p.id }, h('h3', {}, p.title));
    s.append(render(p.text || ''));
    if (p.widget) s.append(WIDGETS[p.widget]());
    if (p.dynamic) s.append(...DYNAMIC[p.dynamic]());
    if (p.refs)
      s.append(
        h(
          'ol.mg-refs',
          {},
          REFS.map(r => h('li', {}, r[1])),
        ),
      );
    if (p.paths) {
      const box = h('div.mg-paths', {}, h('p.mg-ask', {}, p.ask));
      p.paths.forEach(q => box.append(h('details', { name: 'mg-' + p.id }, h('summary', {}, q.when), h('div', {}, render(q.text)))));
      s.append(box);
    }
    if (p.after) s.append(render(p.after));
    return s;
  }
  const contents = (page, parts) =>
    h(
      'nav.mg-contents',
      { 'aria-label': 'On this page' },
      h(
        'ul',
        {},
        parts.map(p =>
          h(
            'li',
            {},
            link('in', () => open(page + '/' + p.id), p.title),
          ),
        ),
      ),
    );
  const DYNAMIC = {
    // models added by other parts of the program
    models() {
      const known = ['laminar', 'inviscid', 'sa', 'ke', 'rng', 'sst', 'les'],
        f = (panels().find(p => p.id === 'models') || { fields: [] }).fields.find(f => f.path === 'models.visc'),
        more = ((f && f.options) || []).filter(o => !known.includes(o[0]));
      return more.length
        ? [
            h(
              'p',
              {},
              'Also available here: ',
              more.map(o => o[1]).join(', '),
              '. The note under each in ',
              link('app', () => leave(() => openEntry(target('models'))), 'Models'),
              ' says what it is for.',
            ),
          ]
        : [];
    },
    limits() {
      const L = (MR.schema && MR.schema.limits) || [];
      return [
        L.length
          ? h(
              'ul',
              {},
              L.map(l => h('li', {}, l.text)),
            )
          : h('p', {}, 'The list is not loaded.'),
      ];
    },
  };

  /* ---------- guided cases ---------- */
  const ticks = store.get('done', {});
  const isDone = (c, i) => !!(ticks[c.id] || [])[i];
  function tick(c, i, on = true) {
    (ticks[c.id] = ticks[c.id] || [])[i] = on;
    store.set('done', ticks);
  }
  async function judge(c, key, where) {
    const k = c.checks[key],
      v = await k.get(app);
    if (!isFinite(v)) throw Error('There is no result to read yet. Run the case first.');
    const want = k.want(app),
      ok = want ? v >= want[0] && v <= want[1] : null,
      unit = k.unit ? ' ' + k.unit : '';
    where.replaceChildren(
      h('strong', {}, k.label + ': ' + num(v) + unit),
      ok === null
        ? ''
        : h('span.mg-verdict' + (ok ? '.ok' : '.off'), {}, ok ? 'As expected' : 'Expected ' + num(want[0]) + ' to ' + num(want[1]) + unit),
      h('span', {}, k.text(app) + (ok === false ? ' Has the run settled? Are the settings as in the steps above?' : '')),
    );
    where.hidden = false;
    return ok;
  }
  // the buttons of one step; shared by the page and the floating card
  function stepTools(c, i, onDone) {
    const s = c.steps[i],
      box = h('div.mg-tools'),
      result = h('p.mg-result', { hidden: true, role: 'status' }),
      finish = () => {
        tick(c, i);
        // opening a case redraws the page, and then these buttons are no longer the ones on screen
        if (root && !box.isConnected) show();
        else if (onDone) onDone();
      };
    if (s.set || s.example)
      box.append(
        h(
          'button.mg-btn',
          {
            type: 'button',
            onclick: async e => {
              if (await attempt(e.currentTarget, () => (s.example ? openExample(s.example) : s.set(app)))) if (!s.run) finish();
            },
          },
          s.label && !s.run ? s.label : s.example ? 'Open it' : s.label || 'Set it for me',
        ),
      );
    if (s.run)
      box.append(
        h(
          'button.mg-btn.go',
          {
            type: 'button',
            onclick: async e => {
              let why;
              if (
                await attempt(e.currentTarget, async () => {
                  const r = await app.run(s.run);
                  why = r && r.why;
                  if (why === 'error') throw Error(r.error || 'The run stopped with an error. See \u201cWhen it goes wrong\u201d.');
                })
              )
                if (why !== 'stopped') finish();
            },
          },
          s.set || !s.label ? 'Run' : s.label,
        ),
      );
    if (s.check)
      box.append(
        h(
          'button.mg-btn',
          {
            type: 'button',
            onclick: async e => {
              let ok;
              if (await attempt(e.currentTarget, async () => (ok = await judge(c, s.check, result)))) if (ok !== false) finish();
            },
          },
          'Check my result',
        ),
      );
    if (s.cmd) box.append(typed(s.cmd));
    return box.childNodes.length ? [box, result] : [];
  }
  function typed(cmd) {
    return h('span.mg-typed', {}, h('code', {}, cmd), copyButton(cmd));
  }
  function copyButton(text) {
    return h(
      'button.mg-copy',
      {
        type: 'button',
        'aria-label': 'Copy ' + text,
        onclick: async e => {
          const b = e.currentTarget;
          try {
            await (has('copy') ? app.copy(text) : navigator.clipboard.writeText(text));
            b.textContent = 'Copied';
          } catch (err) {
            b.textContent = 'Select and copy';
          }
          setTimeout(() => (b.textContent = 'Copy'), 1500);
        },
      },
      'Copy',
    );
  }
  function caseList() {
    return [
      ...heading('Guided cases', 'Each one is 8 to 11 short steps. Do them by hand to learn, or let the buttons do the typing.'),
      h(
        'ul.mg-cards',
        {},
        CASES.map(c => {
          const n = (ticks[c.id] || []).filter(Boolean).length;
          return h(
            'li',
            {},
            h(
              'button',
              { type: 'button', onclick: () => open('cases/' + c.id) },
              h('b', {}, c.title),
              h('span', {}, c.learn),
              h('small', {}, c.steps.length + ' steps' + (n ? ', ' + n + ' done' : '')),
            ),
          );
        }),
      ),
    ];
  }
  function casePage(c) {
    const list = h('ol.mg-steps');
    c.steps.forEach((s, i) => {
      const li = h('li', { id: 'mg-step-' + i, class: isDone(c, i) ? 'done' : null });
      li.append(
        h('input', {
          type: 'checkbox',
          id: 'mg-tick-' + c.id + '-' + i,
          'aria-label': 'Step ' + (i + 1) + ' done',
          checked: isDone(c, i),
          onchange: e => {
            tick(c, i, e.target.checked);
            li.classList.toggle('done', e.target.checked);
          },
        }),
        h(
          'div',
          {},
          h('p', {}, inline(s.say)),
          stepTools(c, i, () => {
            li.classList.add('done');
            li.querySelector('input').checked = true;
          }),
        ),
      );
      list.append(li);
    });
    return [
      h(
        'p.mg-crumb',
        {},
        link('in', () => open('cases'), 'Guided cases'),
      ),
      ...heading(c.title, c.learn),
      h(
        'p.mg-tools',
        {},
        h(
          'button.mg-btn',
          {
            type: 'button',
            onclick: () => follow({ case: c, i: firstOpen(c) }),
          },
          'Keep the steps on screen',
        ),
        link('in', () => (delete ticks[c.id], store.set('done', ticks), show()), 'Clear the ticks'),
      ),
      list,
      h('section', {}, h('h3', {}, 'Does it make sense?'), render(c.sense)),
    ];
  }

  /* ---------- the switching table ---------- */
  function switchPage() {
    return [
      ...heading(
        'If you know another flow package',
        'The order of work is the one you know: mesh, models, material, boundaries, methods, initialize, run, results.',
      ),
      h(
        'div',
        {},
        render(
          'These are the differences most likely to catch you out:\n- Every equation starts **second order**, turbulence included.\n- **Gravity does nothing** until the density can change.\n- **Reference values** are never filled in for you.\n- **Residuals are scaled differently**, so judge by your own monitors, not by a number you remember.\n- A run **stops by itself** when it reaches its targets.',
        ),
      ),
      SWITCH.map(([group, rows]) =>
        h(
          'section',
          { id: 'mg-switch-' + slug(group) },
          h('h3', {}, group),
          h(
            'div.mg-switch',
            { role: 'table', 'aria-label': group },
            h(
              'div.mg-row.head',
              { role: 'row' },
              ['You want to', 'Here', 'Worth knowing'].map(t => h('span', { role: 'columnheader' }, t)),
            ),
            rows.map(([want, where, cmd, note]) =>
              h(
                'div.mg-row',
                { role: 'row' },
                h('b', { role: 'rowheader' }, want),
                h('div', { role: 'cell' }, h('p', {}, inline(where)), cmd ? typed(cmd) : null),
                h('p', { role: 'cell' }, inline(note)),
              ),
            ),
          ),
        ),
      ),
    ];
  }

  /* ---------- glossary ---------- */
  function wordsPage(at) {
    const list = h('dl.mg-words'),
      count = h('p.mg-quiet', { role: 'status' }),
      fill = q => {
        q = q.trim().toLowerCase();
        const L = WORDS.filter(w => !q || (w[0] + '|' + w[1]).toLowerCase().includes(q) || (q.length > 3 && w[2].toLowerCase().includes(q)));
        L.sort((a, b) => (q ? +!a[0].toLowerCase().startsWith(q) - +!b[0].toLowerCase().startsWith(q) : 0));
        list.replaceChildren(...L.map(wordEntry));
        count.textContent = L.length ? (q ? L.length + ' of ' + WORDS.length + ' terms' : '') : 'Nothing matches. Try a shorter word.';
      },
      box = h('input.mg-filter', {
        type: 'search',
        id: 'mg-word-filter',
        placeholder: 'Find a term',
        'aria-label': 'Find a term',
        oninput: e => fill(e.target.value),
      });
    fill('');
    if (at) setTimeout(() => jump('mg-word-' + at));
    return [...heading('Glossary', 'Plain meanings, with the other names each term goes by.'), box, count, list];
  }
  function wordEntry(w) {
    const id = slug(w[0]),
      title = entryTitle(w[3]);
    return h(
      'div',
      { id: 'mg-word-' + id },
      h('dt', {}, w[0]),
      h(
        'dd',
        {},
        w[2],
        absent(w) ? ' Not in this version.' : '',
        h(
          'small',
          {},
          w[1] ? 'Also: ' + w[1].split('|').join(', ') + '. ' : '',
          title ? link('app', () => leave(() => openEntry(target(w[3]))), title) : null,
        ),
      ),
    );
  }
  // the app's own search marks what this version lacks; an add-on that covers any of those words takes the mark away
  const flat = s =>
    String(s)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[–—_-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  function lacking() {
    const S = ((MR.schema && MR.schema.search) || []).filter(e => e.kind !== 'meaning').map(e => ({ missing: e.missing, words: [e.term, ...(e.alias || [])].map(flat) })),
      real = new Set(S.filter(e => !e.missing).flatMap(e => e.words));
    return new Set(S.filter(e => e.missing && !e.words.some(w => real.has(w))).flatMap(e => e.words));
  }
  const absent = w => {
    const L = lacking();
    return [w[0], ...w[1].split('|')].some(a => L.has(flat(a)));
  };

  /* ---------- console commands ---------- */
  function commandList() {
    const c = (app && app.commands) || MR.consoleCommands;
    if (!c) return [];
    const L = Array.isArray(c) ? c : Object.entries(c).map(([name, d]) => ({ name, ...d }));
    return L.map(d => ({
      name: d.name,
      usage: d.usage || d.use || d.name,
      text: d.text || d.help || '',
      example: d.example || d.eg || '',
      alias: d.alias || [],
    }));
  }
  function consolePage() {
    const L = commandList();
    return [
      ...heading('Console commands', 'Whatever you do with the mouse appears in the console as a command. Copy those lines to repeat a job.'),
      render(
        '- Press **Tab** to complete a word and the **up arrow** to bring back earlier lines.\n- Names can be shortened as long as they stay clear: `bc in U 5` finds `inlet`.\n- Put quotes around names with spaces.\n- To run several lines at once, use [[do:script|Run a script]].',
      ),
      L.length
        ? h(
            'dl.mg-commands',
            {},
            L.map(d =>
              h(
                'div',
                { id: 'mg-command-' + slug(d.name) },
                h('dt', {}, h('code', {}, d.usage)),
                h('dd', {}, d.text, d.example ? h('span.mg-eg', {}, 'Example: ', typed(d.example)) : null),
              ),
            ),
          )
        : h('p', {}, 'Type ', h('code', {}, 'help'), ' in the console for the list, or ', h('code', {}, 'help run'), ' for one command.'),
      h(
        'section',
        {},
        h('h3', {}, 'A script to start from'),
        render('Paste this into Run a script. It builds a pipe, fills it with water and reports the pressure drop.'),
        h('pre', {}, SCRIPT),
        h('p', {}, copyButton(SCRIPT)),
      ),
    ];
  }
  const SCRIPT = [
    'new channel kind=pipe L=2 H=0.025 nx=80 ny=20',
    'material water',
    'set models.visc ke',
    'bc inlet U 0.5',
    'run 300',
    'report average pressure on inlet',
    'plot x-velocity from 1.8,0 to 1.8,0.0249',
  ].join('\n');

  /* ---------- search inside the guide ---------- */
  let index = null;
  function buildIndex() {
    const L = [],
      add = (kind, title, text, to, more) =>
        L.push({ kind, title, text: plain(text), to, more: (more || '').toLowerCase(), t: title.toLowerCase(), b: plain(text).toLowerCase() });
    add('Page', START.title, START.lead + ' ' + START.text, 'start');
    for (const [g, rows] of SWITCH) for (const r of rows) add('Switching', r[0], r[3], 'switch/' + slug(g), r[4] + ' ' + r[2]);
    for (const c of CASES) add('Guided case', c.title, c.learn + ' ' + c.steps.map(s => s.say).join(' '), 'cases/' + c.id);
    for (const P of [CHOOSE, TROUBLE, THEORY])
      for (const p of P.parts)
        add('Page', p.title, [p.text, p.after, ...(p.paths || []).map(q => q.when + ' ' + q.text)].join(' '), P.id + '/' + p.id);
    for (const w of WORDS) add('Glossary', w[0], w[2], 'words/' + slug(w[0]), w[1]);
    for (const c of commandList()) add('Command', c.usage, c.text, 'console/' + slug(c.name), c.example);
    return L;
  }
  function search(q) {
    index = index || buildIndex();
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    // match from the start of words, so "urf" does not find "surface"
    const starts = terms.map(w => new RegExp('(^|[^a-z0-9\u00e0-\u024f])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'u')),
      whole = terms.join(' ');
    return index
      .map(e => {
        let s = e.t === whole || e.more.split('|').includes(whole) ? 60 : e.t.startsWith(whole) ? 30 : 0;
        for (const w of starts) {
          const v = (w.test(e.t) ? 12 : 0) + (w.test(e.more) ? 8 : 0) + (w.test(e.b) ? 3 : 0);
          if (!v) return null;
          s += v;
        }
        return [s + (e.kind === 'Page' ? 2 : 0), e];
      })
      .filter(Boolean)
      .sort((a, b) => b[0] - a[0])
      .slice(0, 24)
      .map(r => r[1]);
  }
  function snippet(e, q) {
    const w = q.toLowerCase().split(/\s+/)[0],
      i = e.b.indexOf(w);
    if (i < 60) return e.text.slice(0, 130) + (e.text.length > 130 ? '…' : '');
    const a = e.text.indexOf(' ', i - 50) + 1;
    return '…' + e.text.slice(a, a + 130) + '…';
  }

  /* ================================================================ frame */
  let root = null, // the mounted element
    state = store.get('at', { to: 'home', y: 0 }),
    query = '';
  const scroller = () => {
    for (let e = root; e && e !== document.body; e = e.parentElement) if (/(auto|scroll)/.test(getComputedStyle(e).overflowY)) return e;
    return document.scrollingElement;
  };
  function jump(id, focus) {
    const e = root && root.querySelector('#' + CSS.escape(id));
    if (!e) return;
    const s = scroller(),
      top = e.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop,
      bar = root.querySelector('.mg-top');
    s.scrollTop = Math.max(0, top - (bar ? bar.offsetHeight : 0) - 8);
    if (id.startsWith('mg-word-') || id.startsWith('mg-command-')) {
      e.classList.add('hit');
      setTimeout(() => e.classList.remove('hit'), 1800);
    }
    if (focus) {
      const t = e.querySelector('h3, dt') || e;
      t.setAttribute('tabindex', '-1');
      t.focus({ preventScroll: true });
    }
  }
  // open('choose/yplus'), open('words/residual'), open('for/controls')
  function open(to) {
    to = String(to || 'home').replace(/^#/, '');
    if (to.startsWith('for/')) to = FOR[to.slice(4).split(':')[0].replace(/^bc$/, 'bcs')] || 'home';
    state = { to, y: 0 };
    query = '';
    store.set('at', state);
    if (root) show(true);
  }
  function body() {
    const [page, at] = state.to.split('/');
    if (page === 'start') return [...heading(START.title, START.lead), h('div.mg-start', {}, render(START.text))];
    if (page === 'switch') return switchPage();
    if (page === 'cases') {
      const c = CASES.find(c => c.id === at);
      return c ? casePage(c) : caseList();
    }
    const P = { choose: CHOOSE, trouble: TROUBLE, theory: THEORY }[page];
    if (P) return [...heading(P.title, P.lead), contents(P.id, P.parts), P.parts.map(p => part(P.id, p))];
    if (page === 'words') return wordsPage(at);
    if (page === 'console') return consolePage();
    const titled = root.parentElement && root.parentElement.previousElementSibling && root.parentElement.previousElementSibling.querySelector('h1');
    return [
      ...(titled ? [h('p.mg-lead', {}, HOME_LEAD)] : heading('Guide', HOME_LEAD)),
      h('ul.mg-cards', {}, PAGES.map(p => h('li', {}, h('button', { type: 'button', onclick: () => open(p.id) }, h('b', {}, p.title), h('span', {}, p.text)))))
    ];
  }
  const HOME_LEAD = 'How to use Rillwork, how to choose, and what to do when a run misbehaves.';
  function results() {
    const L = search(query);
    return [
      h('h2', { tabindex: '-1' }, L.length ? 'Results for \u201c' + query + '\u201d' : 'Nothing found for \u201c' + query + '\u201d'),
      L.length ? null : h('p', {}, 'Try one word, or the plain name for it: \u201cwall spacing\u201d instead of a model\u2019s full title.'),
      h(
        'ul.mg-hits',
        {},
        L.map(e =>
          h(
            'li',
            {},
            h('button', { type: 'button', onclick: () => open(e.to) }, h('b', {}, e.title), h('small', {}, e.kind), h('span', {}, snippet(e, query))),
          ),
        ),
      ),
    ];
  }
  function show(moved) {
    if (!root) return;
    const [page, at] = state.to.split('/'),
      art = root.querySelector('.mg-body');
    art.replaceChildren(...(query ? results() : body()).flat(9).filter(Boolean));
    root.querySelectorAll('.mg-nav button').forEach(b => b.setAttribute('aria-current', !query && b.dataset.to === page ? 'page' : 'false'));
    root.querySelector('.mg-home').hidden = state.to === 'home' && !query;
    root.classList.toggle('home', state.to === 'home' && !query);
    if (query) return void (scroller().scrollTop = 0);
    if (moved) {
      scroller().scrollTop = 0;
      if (at && page !== 'cases')
        setTimeout(() => jump((page === 'words' ? 'mg-word-' : page === 'console' ? 'mg-command-' : 'mg-' + page + '-') + at, true));
      else {
        const t = art.querySelector('h2');
        t && t.focus({ preventScroll: true });
      }
    }
  }
  function mount(el, a) {
    app = a || app;
    style();
    root = h(
      'div.mg',
      {},
      h(
        'div.mg-top',
        {},
        h('button.mg-home', { type: 'button', onclick: () => open('home'), 'aria-label': 'Back to all guide pages' }, 'All pages'),
        h('input', {
          type: 'search',
          id: 'mg-search',
          placeholder: 'Search the guide',
          'aria-label': 'Search the guide',
          autocomplete: 'off',
          oninput: e => {
            query = e.target.value.trim();
            show();
          },
        }),
      ),
      h(
        'nav.mg-nav',
        { 'aria-label': 'Guide pages' },
        PAGES.map(p =>
          h('button', { type: 'button', 'data-to': p.id, onclick: () => ((root.querySelector('#mg-search').value = ''), open(p.id)) }, p.title),
        ),
      ),
      h('article.mg-body'),
    );
    // The app's search points at a box by its path. Here a path is a deep link, so hidden markers carry them and open the page
    // when the app flashes one. Not needed once the app calls open() itself (see REQUESTS.md, 4).
    const marks = h('div', { hidden: true }, ((MR.schema && MR.schema.search) || []).filter(e => e.go === 'ext:guide' && e.field).map(e => h('i', { 'data-path': e.field })));
    root.append(marks);
    new MutationObserver(L => {
      const m = L.find(m => m.target.classList.contains('flash'));
      if (m) open(m.target.dataset.path);
    }).observe(marks, { subtree: true, attributes: true, attributeFilter: ['class'] });
    el.append(root);
    index = null;
    show();
    const y = state.y,
      s = scroller();
    if (y) requestAnimationFrame(() => (s.scrollTop = y));
    root.keep = () => {
      state.y = scroller().scrollTop;
      store.set('at', state);
    };
    s.addEventListener('scroll', root.keep, { passive: true });
    hideFollow();
  }
  function unmount() {
    if (!root) return;
    scroller().removeEventListener('scroll', root.keep);
    root.remove();
    root = null;
  }

  /* ---------- a small card that keeps the current step in view while people work in the app ---------- */
  let card = null,
    keep = null; // {case, i} or {to}
  const firstOpen = c => {
    const i = c.steps.findIndex((s, i) => !isDone(c, i));
    return i < 0 ? 0 : i;
  };
  // for links that lead out of the guide: do it, then leave a card that knows the way back
  function leave(fn, e) {
    const from = e && e.currentTarget;
    if (!(from && from.closest('.mg-follow'))) {
      const [page, at] = state.to.split('/'),
        c = page === 'cases' && CASES.find(c => c.id === at),
        li = from && from.closest('.mg-steps > li');
      keep = c ? { case: c, i: li ? [...li.parentElement.children].indexOf(li) : firstOpen(c) } : { to: state.to };
    }
    fn();
    setTimeout(() => {
      if (!root || !root.isConnected) drawFollow();
    }, 60);
  }
  function follow(k) {
    keep = k;
    drawFollow();
  }
  function hideFollow() {
    if (card) card.remove();
    card = null;
  }
  const back = to => {
    open(to);
    openEntry({ entry: 'guide', path: '' });
  };
  function drawFollow() {
    if (!keep) return;
    style();
    hideFollow();
    const close = h('button.mg-x', { type: 'button', 'aria-label': 'Close this card', onclick: () => (hideFollow(), (keep = null)) }, '×');
    if (keep.case) {
      const { case: c, i } = keep,
        go = d => ((keep.i = Math.max(0, Math.min(c.steps.length - 1, i + d))), drawFollow());
      card = h(
        'aside.mg-follow',
        { 'aria-label': 'Guided case, current step' },
        h('header', {}, h('b', {}, c.title), h('span', {}, 'Step ' + (i + 1) + ' of ' + c.steps.length), close),
        h('div', {}, h('p', {}, inline(c.steps[i].say)), stepTools(c, i)),
        h(
          'footer',
          {},
          h('button.mg-btn', { type: 'button', disabled: i === 0, onclick: () => go(-1) }, 'Back'),
          i < c.steps.length - 1
            ? h('button.mg-btn.go', { type: 'button', onclick: () => (tick(c, i), go(1)) }, 'Next step')
            : h('button.mg-btn.go', { type: 'button', onclick: () => (tick(c, i), back('cases/' + c.id)) }, 'Finish'),
          link('in', () => back('cases/' + c.id), 'All steps')
        )
      );
    } else {
      const P = PAGES.find(p => p.id === keep.to.split('/')[0]);
      card = h('aside.mg-follow.small', { 'aria-label': 'Guide' }, h('button.mg-btn', { type: 'button', onclick: () => back(keep.to) }, 'Back to: ' + (P ? P.title : 'Guide')), close);
    }
    document.body.append(card);
    placeFollow();
  }
  // sit just above the console, or above the phone's bottom bar
  function placeFollow() {
    if (!card) return;
    const top = ['console', 'phone'].map(byId).filter(e => e && e.offsetParent !== null).map(e => e.getBoundingClientRect().top).filter(y => y > innerHeight * 0.4);
    card.style.setProperty('--mg-bottom', (top.length ? Math.max(10, innerHeight - Math.min(...top) + 12) : 16) + 'px');
  }
  addEventListener('resize', placeFollow);

  /* ================================================================ look: the app's own colour tokens */
  function style() {
    if (document.getElementById('mg-css')) return;
    document.head.append(h('style', { id: 'mg-css' }, CSS_TEXT));
  }
  const CSS_TEXT = `
.mg{--well:var(--bg);container-type:inline-size;color:var(--ink);font:14.5px/1.55 var(--ui,'Barlow',system-ui,sans-serif);min-height:100%}
.mg *{box-sizing:border-box;min-width:0}
.mg [hidden],.mg-follow [hidden]{display:none!important}
.mg-top{position:sticky;top:0;z-index:2;display:flex;gap:8px;align-items:center;padding:8px 0 10px;background:var(--panel);border-bottom:1px solid var(--line)}
.mg-top input,.mg-filter{flex:1;width:100%;height:32px;padding:0 10px;border:1px solid var(--line);border-radius:5px;background:var(--field);color:var(--ink);font:inherit}
.mg-home{flex:none;border:0;background:none;color:var(--river);font:inherit;font-weight:600;padding:6px 0;cursor:pointer}
.mg-nav{display:none}
.mg-body{padding:14px 0 48px;max-width:66ch;overflow-wrap:break-word}
.mg h2{font-size:21px;line-height:1.2;font-weight:600;margin:0 0 6px;text-wrap:balance;outline:0}
.mg h3{font-size:16.5px;line-height:1.25;font-weight:600;margin:0 0 8px;text-wrap:balance;outline:0}
.mg h4{font-size:14.5px;line-height:1.3;font-weight:600;margin:18px 0 6px}
.mg p{margin:0 0 10px}
.mg section{margin-top:28px;padding-top:18px;border-top:1px solid var(--line)}
.mg ul,.mg ol{margin:0 0 12px;padding-left:22px}
.mg li{margin-bottom:6px}
.mg li::marker{color:var(--dim)}
.mg code,.mg-follow code{font:12.5px/1.45 var(--mono,'IBM Plex Mono',monospace);background:var(--well,var(--panel));border:1px solid var(--line);border-radius:4px;padding:0 4px;overflow-wrap:anywhere}
.mg pre{margin:0 0 10px;padding:10px 12px;overflow-x:auto;background:var(--well);border:1px solid var(--line);border-radius:6px;font:12.5px/1.6 var(--mono,'IBM Plex Mono',monospace)}
.mg-lead{color:var(--dim);font-size:15.5px;margin-bottom:16px!important}
.mg-note{padding:10px 12px;border-radius:6px;background:var(--well)}
.mg-quiet,.mg small{color:var(--dim);font-size:13px}
.mg-crumb{margin-bottom:4px!important}
.mg-eq{margin:0 0 12px;padding:8px 12px;overflow-x:auto;white-space:nowrap;background:var(--well);border-radius:6px;font:15.5px/1.6 'STIX Two Text','Cambria',Georgia,'Times New Roman',serif}
.mg-link{display:inline;padding:0;border:0;background:none;color:var(--river);font:inherit;text-align:start;text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:2.5px;cursor:pointer}
.mg-link.word{text-decoration-style:dotted;color:inherit}
.mg-link:hover,.mg-home:hover{text-decoration-thickness:2px}
.mg-cite{font-size:11px;line-height:0}.mg-cite .mg-link{text-decoration:none}
.mg-scroll{overflow-x:auto;margin:0 0 12px}
.mg table{border-collapse:collapse;width:100%;font-size:13.5px;line-height:1.4}
.mg th,.mg td{text-align:start;vertical-align:top;padding:6px 10px 6px 0;border-bottom:1px solid var(--line)}
.mg thead th{color:var(--dim);font:600 13px/1.3 var(--tight,inherit)}
.mg tbody th{font-weight:500}
.mg-cards,.mg-hits{list-style:none;padding:0!important}
.mg-cards li,.mg-hits li{margin:0}
.mg-cards button,.mg-hits button{display:grid;gap:2px;width:100%;padding:11px 0;border:0;border-bottom:1px solid var(--line);background:none;color:inherit;font:inherit;text-align:start;cursor:pointer}
.mg-cards b,.mg-hits b{font-weight:600;color:var(--river)}
.mg-cards button:hover b,.mg-hits button:hover b{text-decoration:underline;text-underline-offset:3px}
.mg-cards span,.mg-hits span{color:var(--dim);font-size:13.5px;line-height:1.4}
.mg-hits button{grid-template-columns:1fr auto}.mg-hits span{grid-column:1/-1}
.mg-contents{margin:0 0 8px}.mg-contents ul{list-style:none;padding:0;margin:0}.mg-contents li{margin:0 0 5px}
.mg-btn{display:inline-flex;align-items:center;min-height:30px;margin:2px 6px 2px 0;padding:4px 11px;border:1px solid var(--line);border-radius:5px;background:var(--field);color:var(--ink);font:500 13.5px/1.25 var(--ui,inherit);cursor:pointer}
.mg-btn:hover{border-color:var(--river)}
.mg-btn.go{background:var(--river);border-color:var(--river);color:var(--river-ink)}
.mg-btn:disabled{opacity:.6;cursor:default}
.mg-btn.busy::after{content:'';width:11px;height:11px;margin-left:8px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:mg-turn .8s linear infinite}
@keyframes mg-turn{to{transform:rotate(1turn)}}
.mg-tools{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;margin:2px 0 8px!important}
.mg-typed{display:inline-flex;align-items:center;gap:6px;max-width:100%;color:var(--dim)}
.mg-copy{flex:none;border:0;background:none;padding:4px 2px;color:var(--river);font:500 13px/1 var(--ui,inherit);cursor:pointer}
.mg-said{margin:4px 0 8px!important;font-size:13.5px;color:var(--river)}.mg-said.bad{color:var(--spark)}
.mg-result{display:grid;gap:2px;margin:4px 0 10px!important;padding:9px 12px;border-radius:6px;background:var(--well,var(--panel));font-size:13.5px}
.mg-verdict{font-weight:600}.mg-verdict.ok{color:var(--river)}.mg-verdict.off{color:var(--spark)}
.mg-steps{list-style:none;counter-reset:s;padding:0!important}
.mg-steps>li{counter-increment:s;display:grid;grid-template-columns:20px minmax(0,1fr);gap:10px;margin:0;padding:12px 0;border-bottom:1px solid var(--line)}
.mg-steps>li>div>p:first-child::before{content:counter(s) '. ';color:var(--dim);font-weight:600}
.mg-steps>li>div>p:first-child{margin-bottom:6px}
.mg-steps input{width:18px;height:18px;margin:2px 0 0;accent-color:var(--river)}
.mg-steps>li.done>div>p:first-child{color:var(--dim)}
.mg-paths{margin:0 0 10px}.mg-ask{font-weight:600;margin-bottom:6px!important}
.mg details{border-bottom:1px solid var(--line)}
.mg summary{padding:9px 0;cursor:pointer;color:var(--river);font-weight:500}
.mg details[open] summary{color:var(--ink);font-weight:600}
.mg details>div{padding:0 0 8px 2px}
.mg-sheet{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px 14px;margin:0 0 14px;padding:12px 14px 14px;background:var(--well);border-radius:8px}
.mg-sheet label{display:grid;gap:3px;font-size:13px;color:var(--dim)}
.mg-in{display:flex;align-items:center;gap:6px}.mg-in i{flex:none;font-style:normal;font-size:13px}
.mg-sheet input,.mg-sheet select{flex:1;width:100%;height:32px;padding:0 8px;border:1px solid var(--line);border-radius:5px;background:var(--field);color:var(--ink);font:14.5px var(--ui,inherit)}
.mg-out{grid-column:1/-1;padding-top:4px}.mg-out p{margin:0 0 4px;font-size:15px}
.mg-row{display:grid;gap:3px;padding:11px 0;border-bottom:1px solid var(--line)}
.mg-row p{margin:0}.mg-row>p{color:var(--dim);font-size:13.5px;line-height:1.45}.mg-row b{font-weight:600}
.mg-row.head{display:none}
.mg-words,.mg-commands{margin:0}
.mg-words>div,.mg-commands>div{padding:10px 0;border-bottom:1px solid var(--line);border-radius:4px;transition:background .6s}
.mg-words>div.hit,.mg-commands>div.hit{background:var(--hover,var(--panel));box-shadow:0 0 0 6px var(--hover,var(--panel))}
.mg dt{font-weight:600;outline:0}.mg dd{margin:2px 0 0}.mg dd small{display:block;margin-top:2px}.mg-eg{display:block;margin-top:4px;color:var(--dim);font-size:13.5px}
.mg-refs li{font-size:13.5px;line-height:1.45}
.mg-follow{position:fixed;z-index:40;right:16px;bottom:var(--mg-bottom,190px);width:min(350px,calc(100vw - 24px));max-height:min(56vh,440px);overflow:auto;padding:10px 14px 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);box-shadow:var(--shadow,0 8px 28px rgb(0 0 0/.25));font:14px/1.5 var(--ui,'Barlow',system-ui,sans-serif)}
.mg-follow header{display:grid;grid-template-columns:1fr auto;gap:0 8px;margin-bottom:6px}.mg-follow header b{font-weight:600}.mg-follow header span{grid-column:1;color:var(--dim);font-size:13px}
.mg-follow p{margin:0 0 6px}.mg-follow footer{display:flex;align-items:center;gap:4px;margin-top:8px;padding-top:8px;border-top:1px solid var(--line)}
.mg-x{grid-column:2;grid-row:1;width:28px;height:28px;margin:-4px -6px 0 0;border:0;border-radius:5px;background:none;color:var(--dim);font:20px/1 var(--ui,inherit);cursor:pointer}
.mg-follow.small{display:flex;align-items:center;gap:10px;width:auto;padding:7px 8px 7px 14px}.mg-follow.small .mg-x{margin:0}
.mg :focus-visible,.mg-follow :focus-visible{outline:2px solid var(--river);outline-offset:1px}
.mg :is(h2,h3,dt):focus-visible{outline:0}
@container (min-width:560px){
 .mg-body{padding:22px 26px 60px}.mg-top{padding-inline:26px}.mg-top input{max-width:420px}
 .mg h2{font-size:26px}.mg h3{font-size:18.5px}
 .mg-row{grid-template-columns:minmax(120px,.8fr) minmax(190px,1.2fr) minmax(0,1.5fr);gap:14px}
 .mg-row.head{display:grid;padding:6px 0;color:var(--dim);font:600 13px/1.3 var(--tight,inherit)}
}
@container (min-width:900px){
 .mg-body{max-width:none;padding:28px 40px 80px 264px;font-size:15.5px}
 .mg-body>*{max-width:68ch}.mg-body>section:has(.mg-switch){max-width:940px}
 .mg-nav{display:grid;gap:2px;position:sticky;top:53px;width:220px;height:0;padding:28px 0 0 26px;overflow:visible;align-content:start}
 .mg-nav button{padding:6px 10px;border:0;border-radius:5px;background:none;color:var(--ink);font:inherit;font-size:14px;line-height:1.3;text-align:start;cursor:pointer}
 .mg-nav button:hover{background:var(--hover,var(--panel))}.mg-nav button[aria-current=page]{font-weight:600;color:var(--river)}
 .mg-home{display:none}
}
@media (pointer:coarse){.mg-btn{min-height:40px}.mg-top input,.mg-filter,.mg-sheet input,.mg-sheet select{height:42px;font-size:16px}.mg-link{padding-block:4px}.mg-steps input{width:24px;height:24px}.mg-steps>li{grid-template-columns:26px minmax(0,1fr)}.mg-x{width:40px;height:40px}}
@media (max-width:700px){.mg-follow{right:12px;bottom:var(--mg-bottom,72px)}}
@media (prefers-reduced-motion:reduce){.mg *,.mg-follow *{animation:none!important;transition:none!important}}
`;

  /* ================================================================ register */
  MR.guide = {
    open,
    search: q => search(q),
    pages: PAGES,
    cases: CASES,
    words: WORDS,
    parts: { CHOOSE, TROUBLE, THEORY, SWITCH, START, REFS },
    measured: MEASURED,
    slug,
  };
  (MR.pageExt = MR.pageExt || []).push({
    id: 'guide',
    panel: {
      group: 'results',
      title: 'Guide',
      wide: true,
      alias: ['help', 'manual', 'tutorial', 'documentation', 'how to', 'getting started', 'glossary', 'theory', 'user guide', 'learn'],
    },
    mount,
    unmount,
    open,
    status: () => {
      const n = CASES.filter(c => c.steps.every((s, i) => isDone(c, i))).length;
      return n ? n + ' of ' + CASES.length + ' cases done' : '';
    },
  });
  // every glossary term can be found from the app's own search box; words the app lists as missing are left to the app
  const missing = lacking();
  (MR.schemaExt = MR.schemaExt || []).push({
    search: WORDS.map(w => ({
      term: w[0] + ' (meaning)',
      alias: [w[0], ...w[1].split('|')].filter(a => a && !missing.has(flat(a))),
      kind: 'meaning',
      text: w[2],
      note: w[2],
      go: 'ext:guide',
      arg: 'words/' + slug(w[0]),
      field: 'words/' + slug(w[0]),
    })).concat(
      [
        ['Guided cases', 'cases', 'tutorials|walkthrough|step by step|lesson', 'Seven problems worked step by step, with the answers to expect.'],
        [
          'Help choosing a turbulence model',
          'choose/model',
          'which turbulence model|best model|model selection',
          'What each model is good at and where to take care.',
        ],
        [
          'First layer height calculator',
          'choose/yplus',
          'y+ calculator|first cell height|wall spacing calculator',
          'Works out the first layer from speed, size and fluid.',
        ],
        [
          'Reynolds number calculator',
          'choose/regime',
          're calculator|laminar or turbulent',
          'Tells you whether to expect laminar or turbulent flow.',
        ],
        [
          'Mesh independence calculator',
          'choose/grid',
          'GCI calculator|grid study|three meshes',
          'Turns three answers into an estimate and an error band.',
        ],
        ['Help: the run diverged', 'trouble/blowup', 'blow up help|floating point exception|diverged help', 'What to check, in order.'],
        [
          'Help: residuals will not fall',
          'trouble/stall',
          'stalled residuals|oscillating residuals|flat residuals',
          'What it means and what to try.',
        ],
        ['Help: mass does not balance', 'trouble/mass', 'mass imbalance help|net flux not zero', 'Where to look for the leak.'],
        [
          'Help: strange temperatures',
          'trouble/temperature',
          'temperature too high|unphysical temperature|hot spot',
          'Units, signs, balances and hot spots.',
        ],
        ['Help: it is slow', 'trouble/slow', 'speed up|faster|takes too long|run time', 'Ways to get answers sooner.'],
        [
          'Equations solved',
          'theory/equations',
          'theory|governing equations|documentation|references',
          'The equations, methods and papers behind them.',
        ],
        ['Coming from another package', 'switch', 'migrate|switching|where is|equivalent', 'Where familiar tasks live here, and what differs.'],
        ['Console command list', 'console', 'commands|command reference|help console', 'Everything you can type.'],
      ].map(([term, arg, alias, text]) => ({ term, alias: alias.split('|'), kind: 'meaning', text, note: text, go: 'ext:guide', arg, field: arg })),
    ),
  });
})();
