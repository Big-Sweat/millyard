/* Rillwork guide: built-in help as a page add-on (see SPEC.md, "Page add-ons").
   First steps, a page for people who know another flow package, guided cases that can set themselves up and check their own answers, short guides
   to one subject each, advice on choosing, what to do when a run goes wrong, the equations behind the solver, a glossary and the console commands.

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
    lead: 'Five minutes from an example to a number you have checked yourself.',
    text: `
Cold water runs along a duct and a warm side branch joins it. You will solve the flow, read the temperature at the outlet, and check it with a sum on paper.

## Find your way around
- The **outline** on the left lists everything in the order you work: Mesh, Setup, Solution, Results. Click an entry and its settings open beside it.
- The tabs above the picture switch between Graphics, [[tab:residuals|Residuals]], [[tab:monitors|Monitors]] and [[tab:plot|XY Plot]].
- The **console** at the bottom writes each step down as a command you can repeat.
- Can't find something? Press **Ctrl K** and type its name, or the name you know it by.

## Solve it
1. Open the example [[ex:tee|Mixing Tee]]. The mesh, which is the set of small cells the water is divided into, and every setting arrive filled in.
2. Open [[models|Models]] to see what is switched on. The Energy Equation gives temperature. The turbulence model stands in for eddies too small to follow. The tracer is a dye carried along with the flow. The [[bc/inlet-main|main inlet]] brings in water at 290 K, the [[bc/inlet-branch|branch inlet]] water at 330 K.
3. Press **Calculate** at the top right. The solver now goes round and round, and each round, or iteration, brings the equations closer to balance. The [[tab:residuals|residuals]] show how far off they still are, so falling lines are good. The run ends by itself, here after 400 iterations at the latest. If the last message says it has not converged yet, that is all right for this lesson: the number below settles within the first hundred.

## Look at it
4. Under [[contours|Contours]], set Contours Of to Static Temperature. Move the pointer over the flow to read values.
5. Under [[lines|Pathlines]], release from \`inlet-branch\`, press Display, and follow the warm water downstream.

## Get the number, then check it
6. Under [[surfint|Surface Integrals]], choose Mass-Weighted Average, Static Temperature and \`outlet\`, then press Compute. It should read **305.0 K**.
7. Now do it by hand. The duct is 0.1 m high at 1 m/s and the branch 0.04 m wide at 1.5 m/s, so they carry 0.10 and 0.06 parts:
= (0.10 × 290 + 0.06 × 330) ÷ 0.16 = 305.0 K
8. Open [[fluxes|Fluxes]] and press Compute. It lists what crosses each boundary. The Net line at the bottom should be a tiny part of what comes in.

## Change one thing
9. Raise the [[bc/inlet-branch:U|branch speed]] to 3 m/s and press Calculate again. It carries on from the answer you have. By the same sum the outlet should settle at 311.8 K.
10. Keep it with [[do:save|Write Case and Data]]. One file holds the mesh, the settings and the results.

! That is the whole habit: solve, read a number, check it against something you can work out another way. Every guided case here ends with a check like this.

Next: [[#cases|the guided cases]], [[#how|a short guide to one subject]], or [[#switch|the page for people who know another flow package]].
`,
  };

  /* ================================================================ 2. coming from another package */
  const COMING = {
    // what a newcomer from another package will trip over
    differs: `
- **Edits apply at once.** There is no OK or Apply. [[do:undo|Undo]] (Ctrl Z) takes changes back one at a time.
- **Angle of attack turns the wing section, not the stream.** The inlet stays straight, drag acts along x and lift along y.
- **Contours, vectors and pathlines stack.** Showing one does not put away the others. Switch each off with its button at the edge of the picture or in the View menu.
- **Case and data are one file.** Write Case and Data saves the mesh, the settings and the results together, and Read Case brings them all back.
- **Everything starts second order,** turbulence included.
- **Steady runs pace every cell separately.** This is the Local Time Step under [[methods:methods.pace|Solution Methods]]. Thin wall layers settle in far fewer iterations with it.
- **Continuity is measured against the flow coming in.** A residual you remember from another program does not carry over. Judge by your own [[reportdefs|report definitions]].
- **A run stops by itself** when every residual meets its criterion.
- **Gravity does nothing while the density is constant,** unless a free surface is on. Choose Boussinesq or Ideal Gas under [[material|Materials]].
- **Reference Values are filled only when you ask,** with Compute From. Area and length start at 1.
- **One fluid material fills the whole mesh.** Solid zones each have their own.
`,
    has: `
| You want | Where it is |
| Heat through solids | A solid [[cells|cell zone]] with a material from the list. [[#how/solids|Short guide]] |
| Rotating zones | [[cells|Cell Zone Conditions]], Frame Motion: steady, one rotating frame per zone. [[#how/rotating|Short guide]] |
| Radiation | [[radiation|Radiation]], under Models: the P1 model |
| Free surface | [[vof|Multiphase]], under Models: volume of fluid, two fluids. [[#how/surface|Short guide]] |
| Gas mixtures and burning | [[species|Species]], under Models: common gases, and one-step burning of methane, propane or hydrogen |
| Particles, droplets, wear | [[particles|Discrete Phase]] and [[injections|Injections]], under Models: one-way or two-way |
| Moving meshes | [[motion|Dynamic Mesh]]: bodies that follow a path, move freely on springs or change shape |
| Freezing and melting | [[melt|Solidification and Melting]], under Models |
| Thin fans, filters, radiators | [[devices|Fans and Porous Jumps]] |
| Refining the mesh from the solution | [[adapt|Mesh Adaption]] |
| CAD parts | [[cad|CAD Part]]: STEP, IGES, BREP, STL, OBJ and 3MF. [[#how/cad|Short guide]] |
| Parameter studies | [[study|Parameter Study]], and [[find|Find a Value]] to search for the best setting |
| Mesh independence | [[mesh-check|Mesh Independence]] solves the case on three or four meshes and compares |
| Large and detached eddies | [[models:models.visc|Viscous Model]] |
`,
    lacks: `
- **Solver:** no coupled scheme, no density-based solver, no choice of pressure interpolation, nothing above second order. Time steps do not adapt by themselves.
- **Turbulence:** no Reynolds stress model, and no model that predicts where a wall layer turns turbulent.
- **Moving parts:** no sliding or overlapping meshes. A rotor is solved in its own frame, not swept past the blades. Axisymmetric cases have no swirl and no rotating zones.
- **Several phases:** no boiling, condensation or cavitation, no more than two fluids, no model for clouds of bubbles. Heat, the tracer and the ideal gas do not work with the free surface yet.
- **Radiation:** P1 only. No view factors between surfaces, no beams, no sun.
- **Burning:** one complete step, so no soot, carbon monoxide or nitrogen oxides, and peaks 100 to 150 K too hot.
- **Gases:** the ideal gas law only, no real-gas equations.
- **Periodic pairs** are straight shifts, not turned ones.
- **Your own code:** formulas in x, y, z and t, not compiled functions.
- **Files:** no HDF5 (.h5) or CGNS, and settings are never read from another program's case file, only the mesh.
- **Noise:** no acoustics model. [[signals|Signals]] does give the spectrum of anything you monitor.
`,
  };
  // [what you want to do, where it is here, typed command, what may surprise you, more words to find it by]
  const SWITCH = [
    [
      'Mesh and files',
      [
        [
          'Read a mesh',
          '[[mesh:#files|Geometry and Mesh]], Read Mesh',
          'read mesh',
          'Reads text .msh and .cas files, Gmsh, SU2, OpenFOAM and VTK, zipped or not. Boundary names come across. From a .cas file only the mesh is read.',
          'import open load msh cas gmsh openfoam su2 h5 hdf5',
        ],
        [
          'Start from CAD',
          '[[cad|CAD Part]], under Mesh',
          '',
          'Name the faces, say where the fluid is, and it builds the mesh with wall layers. See [[#how/cad|the short guide]].',
          'step iges stl geometry import part meshing',
        ],
        [
          'Check the mesh',
          '[[mesh:#quality|Geometry and Mesh]], Mesh Quality',
          'mesh quality',
          'Gives the angle between each face and the line joining its two cells. 0° is perfect, so low is good. There is no orthogonal quality from 0 to 1 and no skewness.',
          'skewness orthogonal quality',
        ],
        [
          'Scale it',
          '[[mesh:#tools|Geometry and Mesh]], Scale Factor',
          'mesh scale 0.001',
          'Built-in shapes are already in meters. Use 0.001 when a file was drawn in millimeters.',
          'units mm inches',
        ],
        [
          'Make it axisymmetric',
          '[[general:#space|General]], 2D Space',
          'mesh space axisymmetric',
          'The axis is always the x axis. Only the half above y = 0 is drawn.',
          'axis planar 2d space swirl',
        ],
        [
          'Split off a region',
          '[[mesh:#mark|Geometry and Mesh]], Mark a Region as a New Cell Zone',
          'mesh mark filter x > 0.4 && x < 0.5',
          'You describe the region with a condition, not by picking cells. It can be fluid or solid.',
          'separate register cell zone',
        ],
        [
          'Join periodic sides',
          '[[mesh:#tools|Geometry and Mesh]], Make Periodic',
          'mesh periodic inlet outlet',
          'Straight shifts only, and the faces must match. The pair becomes interior, so drive the flow with a [[cells|momentum source]].',
          'cyclic shadow translational rotational',
        ],
        [
          'Refine where it matters',
          '[[adapt|Mesh Adaption]]',
          '',
          'By gradient, curvature, a range of values, wall y+, a region or a boundary. The solution is kept.',
          'adapt adaption refine coarsen gradient amr',
        ],
      ],
    ],
    [
      'Models and materials',
      [
        ['Steady or transient', '[[general:general.time|General]], Time', 'set general.time transient', 'One pressure-based solver does both.', 'unsteady time'],
        [
          'Pick a turbulence model',
          '[[models:models.visc|Viscous Model]]',
          'set models.visc sst',
          'A new case starts laminar. SST works at any wall spacing. The k-epsilon models use wall functions unless you choose the two-layer treatment. See [[#how/turbulence|the short guide]].',
          'viscous rans k-epsilon k-omega sst enhanced wall treatment',
        ],
        [
          'Solve for temperature',
          '[[models:models.energy|Energy Equation]]',
          'set models.energy on',
          'The ideal gas law switches it on for you. Viscous Heating has its own switch just below, off to begin with.',
          'energy equation viscous heating',
        ],
        [
          'Turn on gravity',
          '[[general:general.gravity|General]], Gravity',
          'set general.gravity 0 -9.81 0',
          'Pressures leave out the weight of the still fluid.',
          'buoyancy operating density',
        ],
        [
          'Choose the fluid',
          '[[material|Materials]], Fluid Database',
          'material water',
          'Fills in the numbers below it. The two fluids of a free surface are typed under [[vof|Multiphase]] instead.',
          'properties database air water',
        ],
        [
          'Set the operating pressure',
          '[[general:general.pop|General]], Operating Conditions',
          'set general.pop 101325',
          'Every pressure you type or read is gauge: measured from this value.',
          'gauge absolute',
        ],
        [
          'Track a dye',
          '[[models:models.scalar|Models]], Tracer Equation',
          'set models.scalar on',
          'A share from 0 to 1 that never changes the density. For real gases use [[species|Species]].',
          'scalar uds user-defined',
        ],
      ],
    ],
    [
      'Cell zones and boundaries',
      [
        [
          'Add a porous zone',
          '[[cells|Cell Zone Conditions]], Porous Zone',
          'cell-zone filter porous on',
          'Viscous resistance is one over the permeability, in 1/m². The pressure drop per meter is μ·D·u + ½·ρ·C₂·u².',
          'filter darcy forchheimer packed bed',
        ],
        [
          'Spin a zone',
          '[[cells|Cell Zone Conditions]], Frame Motion',
          '',
          'Walls inside turn along with the zone. Set a casing that stands still to Absolute. You can type 300 rpm.',
          'mrf rotating reference frame rotor rpm',
        ],
        [
          'Set an inlet',
          '[[bcs|Boundary Conditions]], the inlet, Edit',
          'boundary inlet U 5',
          'A positive value goes into the domain. Turbulence starts as an intensity and a viscosity ratio; length scale, hydraulic diameter and k with epsilon or omega are there too.',
          'velocity inlet turbulent intensity',
        ],
        [
          'Give a profile',
          'Type a formula in the value box, or set Velocity Specification Method to Profile',
          'boundary inlet U 1.5*(1-(y/0.05)^2)',
          'Formulas in x, y, z and t do the job of simple user-written functions. Profile takes a table of numbers.',
          'udf profile expression table',
        ],
        [
          'Let flow out',
          '[[bcs|Boundary Conditions]], Type, Pressure Outlet',
          'boundary outlet type pressure-outlet',
          'The backflow values are used only where flow comes back in.',
          'backflow gauge pressure',
        ],
        [
          'Move a wall',
          '[[bcs|Boundary Conditions]], the wall, Wall Motion',
          'boundary wall-top motion moving',
          'The surface slides or spins and the mesh stays put. To move the body itself, use [[motion|Dynamic Mesh]].',
          'moving rotating wall lid',
        ],
        [
          'Heat a wall',
          '[[bcs|Boundary Conditions]], the wall, Thermal Conditions',
          'boundary wall q 500',
          'A positive flux goes into the fluid. Walls start out insulated.',
          'thermal flux temperature convection',
        ],
        ['Repeat a boundary', '[[bcs|Boundary Conditions]], Copy…', 'boundary inlet copy inlet-2', 'Copies every setting to the boundaries you tick.', 'copy'],
      ],
    ],
    [
      'Solving',
      [
        [
          'Choose the pressure-velocity coupling',
          '[[methods:methods.scheme|Solution Methods]], Scheme',
          'set methods.scheme simple',
          'SIMPLE, SIMPLEC or PISO. New cases start on SIMPLEC.',
          'simple simplec piso coupled',
        ],
        [
          'Set under-relaxation',
          '[[controls|Solution Controls]]',
          'set controls.u 0.5',
          'Default and Gentle fill in a set for you. With SIMPLEC the pressure factor is always 1.',
          'urf relaxation factors',
        ],
        [
          'Start with first order',
          '[[methods:methods.mom|Solution Methods]], Momentum',
          'set methods.mom first',
          'For a rough start, run about 100 iterations on First Order Upwind, then switch back and carry on. The solution is kept.',
          'upwind discretization',
        ],
        [
          'Initialize',
          '[[init|Initialization]]',
          'initialize hybrid',
          'Hybrid starts from an ideal flow that already goes around the shape. Standard takes one value for the whole domain, from a boundary if you like.',
          'hybrid standard compute from',
        ],
        [
          'Patch a region',
          '[[init:#patch|Initialization]], Patch',
          'patch temperature 350 where x < 0.1',
          'Changes one variable in a cell zone, where a condition holds, or both. The rest of the solution stays.',
          'patch region values',
        ],
        [
          'Set the residual criteria',
          '[[residuals|Residuals]], under Monitors',
          'plot residuals',
          'See [[#how/residuals|when is a run done?]]',
          'residual criteria convergence absolute',
        ],
        [
          'Follow drag, a flow rate or a point',
          '[[reportdefs|Report Definitions]], under Monitors',
          'monitor drag body',
          'Values are plotted under Monitors and printed in the console as the run goes on.',
          'monitor report definition surface report',
        ],
        [
          'Run',
          '**Calculate**, top right, or [[run|Run Calculation]]',
          'calculate 300',
          'Carries on from where it stopped, even after you change a setting. [[do:check|Check Case]] in the Solution menu looks for settings that do not fit together.',
          'iterate calculate check case time step courant',
        ],
      ],
    ],
    [
      'Results and repeat jobs',
      [
        [
          'Show contours',
          '[[contours|Contours]]',
          'contour pressure',
          'Bands from blue to red to begin with. Turn Node Values off to see the one value each cell really holds.',
          'contour node values filled levels',
        ],
        [
          'Cut a plane or pick a level',
          '[[planes|Plane]], [[iso|Iso-Surface]], [[line|Line]] and [[point|Point]], under Surfaces',
          'plane z 0',
          'Planes are for 3D. In 2D you use lines.',
          'surface clip slice iso',
        ],
        [
          'Make an XY plot',
          '[[xyplot|XY Plot]], under Plots',
          'plot pressure on body',
          'Along a line or a boundary. Paste measured points beside it to compare.',
          'graph line profile',
        ],
        [
          'Read forces',
          '[[forces|Forces]], under Reports',
          'report forces body',
          'In 2D, per meter of depth. In axisymmetric cases, for the whole circle. In 3D, pick the drag and lift directions under [[ref|Reference Values]].',
          'drag lift coefficient moment',
        ],
        ['Check mass and heat', '[[fluxes|Fluxes]], under Reports', 'report fluxes', 'Positive goes into the domain.', 'flux imbalance net'],
        [
          'Average over a surface',
          '[[surfint|Surface Integrals]], under Reports',
          'report mass-average temperature on outlet',
          'By area for pressure, by mass flow for temperature.',
          'integral mass weighted facet',
        ],
        [
          'Define your own field',
          '[[contours:#custom|Contours]], Custom Field Functions',
          'contour =p+0.5*rho*V^2',
          'Names you can use: x y z t u v w V p T rho mu mut k s.',
          'custom field function calculator',
        ],
        [
          'Replay a journal',
          '[[do:script|File, Script]]',
          'script',
          'The console writes what you do as commands. Copy them, change them, paste them back. It also understands many typed paths from habit, such as solve/iterate 200, and answers with its own word for it.',
          'journal batch macro tui',
        ],
        [
          'Take results elsewhere',
          '[[do:export|File, Export…]]',
          '',
          'ParaView files with every field, or tables of field and wall values. Meshes also go out as .msh, Gmsh, SU2 and OpenFOAM.',
          'export paraview csv write',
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
    period: [5.6, 6.1, 5.88],
    strouhal: [0.164, 0.179, 0.17],
    straight: [1200, 1350, 1286],
    bent: [1350, 1650, 1494],
    hottest: [380, 402, 390.7],
    low: [0, 0.05, 0.0001],
    high: [0.7, 0.88, 0.79],
    ball: [1.0, 1.2, 1.12],
    heat: [2.25, 2.4, 2.327],
    nusselt: [8.6, 9.1, 8.85],
    grid: [2.3231, 2.3275, 2.3371, 1.5],
  };
  const LIFT = { 0: [-0.01, 0.01, 0], 4: [0.4, 0.45, 0.4205], 8: [0.79, 0.88, 0.8354] };

  const CASES = [
    {
      id: 'lift',
      title: 'Lift of a wing section',
      minutes: 4,
      learn: 'Flow around a body, wall spacing, coefficients, and a curve to hold against theory.',
      steps: [
        {
          say: 'Build the shape. Under [[mesh:#template|Geometry and Mesh]], set Shape to Airfoil (NACA 4-Digit), Section to 0012 and Angle of Attack to 0°, then press Build Mesh. The angle turns the wing, not the wind, so drag acts along x and lift along y.',
          set: app => shape(app, 'airfoil', { code: '0012', aoa: 0 }),
        },
        {
          say: 'Pick the turbulence model. [[models:models.visc|Spalart-Allmaras]] was made for flow that stays attached to a wing.',
          cmd: 'set models.visc sa',
          set: app => app.set('models.visc', 'sa'),
        },
        {
          say: 'The [[material|fluid]] is air at 15 °C, which every new case starts with: 1.225 kg/m³ and 1.79 × 10⁻⁵ Pa·s.',
          set: app => setAll(app, AIR),
        },
        {
          say: 'Set the wind at the [[bc/inlet|inlet]]: 50 m/s, turbulence intensity 1%, viscosity ratio 3. With a 1 m chord that is a Reynolds number of 3.4 million.',
          cmd: 'boundary inlet U 50',
          set: app => zoneSet(app, 'inlet', { U: 50, TI: 1, mr: 3 }),
        },
        {
          say: 'Say what the coefficients are measured against. [[ref|Reference Values]]: velocity 50 m/s, density 1.225 kg/m³, area 1 m² (the chord times 1 m of depth), length 1 m.',
          set: app => setAll(app, { 'ref.U': 50, 'ref.rho': 1.225, 'ref.A': 1, 'ref.L': 1 }),
        },
        {
          say: 'Watch the numbers that matter. [[reportdefs|Report Definitions]] lists what is followed during the run. Create a Drag Coefficient and a Lift Coefficient for `airfoil` if they are not there.',
          cmd: 'monitor lift airfoil',
          set: app => follows(app, 'airfoil'),
        },
        {
          say: 'Calculate. The run stops by itself, after about 250 iterations here. Watch the lift line in [[tab:monitors|Monitors]]: it goes flat well before that.',
          cmd: 'calculate 600',
          run: { iters: 600 },
        },
        {
          say: 'Look at the [[contours|Wall Y+]]. This model takes any value, but near 1 it resolves the wall layer instead of assuming it.',
          cmd: 'contour y-plus',
        },
        {
          say: 'Note the lift coefficient. A symmetric section at 0° must give practically zero. If it does not, the run has not settled or the mesh is lopsided.',
          check: 'lift',
        },
        {
          say: 'Go back to the [[mesh:#params|shape settings]], set the Angle of Attack to 4°, press Rebuild Mesh and calculate again. Every other setting stays as it is.',
          cmd: 'mesh aoa=4',
          set: app => shape(app, 'airfoil', { ...(app.recipe && app.recipe.params), code: '0012', aoa: 4 }),
          label: 'Set 4°',
          run: { iters: 600 },
        },
        { say: 'Read the lift again.', check: 'lift' },
        {
          say: 'The same at 8°.',
          cmd: 'mesh aoa=8',
          set: app => shape(app, 'airfoil', { ...(app.recipe && app.recipe.params), code: '0012', aoa: 8 }),
          label: 'Set 8°',
          run: { iters: 600 },
        },
        {
          say: 'Put the three on paper, lift against angle. They should fall on a straight line through zero. A [[study|Parameter Study]] can do such a sweep for you.',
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
        'Thin-wing theory says lift grows by 2π per radian, which is 0.110 per degree: 0.44 at 4° and 0.88 at 8°. A real section with thickness and a wall layer lands a little below; ours comes out 5% lower. Drag is far smaller than lift here, so it needs a finer mesh and more patience before you believe it.',
    },
    {
      id: 'shedding',
      title: 'Vortex shedding and its rhythm',
      minutes: 4,
      learn: 'A run through time, choosing a time step, and reading a frequency.',
      steps: [
        { say: 'Open the example [[ex:street|Vortex Street]]: flow past a round bar at Reynolds number 100. It starts running by itself.', example: 'street' },
        {
          say: 'See how time is set. [[general:general.time|General]] says Transient. The flow crosses the bar in 1 s and one full swing takes about 6 s, so the [[run:run.dt|time step size]] of 0.12 s gives about 50 steps per swing.',
        },
        {
          say: 'See how it starts. [[init|Initialization]] loads a wake that has already developed, so the swinging is there from the first step. From a perfectly even start the flow would sit still for a long time first.',
        },
        { say: 'Let it run to the end of its 320 steps, or press Calculate if it has stopped. The picture of [[contours|vorticity]], which is how fast the fluid spins, shows swirls leaving from alternate sides.', cmd: 'calculate 320', run: { steps: 320 } },
        {
          say: 'Open [[tab:monitors|Monitors]]. Lift swings evenly about zero. If you want more swings to measure, calculate again: it carries on where it stopped.',
          run: { steps: 320 },
          label: 'Calculate 320 more',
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
        'Careful experiments in a wide stream give 0.164 to 0.166 at this Reynolds number (Williamson, 1989). The example keeps the outer edges close to stay quick to watch, which squeezes the flow and raises the number slightly. Move them out to 15 sizes and it comes down.',
    },
    {
      id: 'bend',
      title: 'Pressure lost in a pipe bend',
      minutes: 3,
      learn: 'A 3D case, a pressure drop, and separating one effect from another by running both.',
      steps: [
        {
          say: 'Start with the straight pipe, so there is something to compare with. Under [[mesh:#template|Geometry and Mesh]], set Shape to Channel or Pipe, Type to pipe (axisymmetric), Length to 0.407 m, Height or Radius to 0.025 m, Cells Along to 100 and Cells Across to 24, then press Build Mesh.',
          cmd: 'new channel kind=pipe L=0.407 H=0.025 nx=100 ny=24',
          set: app => shape(app, 'channel', { kind: 'pipe (axisymmetric)', L: 0.407, H: 0.025, nx: 100, ny: 24, bias: 3 }),
        },
        {
          say: 'Fill it with [[material|engine oil]] at 47 °C: 871.8 kg/m³ and 0.141 Pa·s.',
          cmd: 'material engine oil',
          set: app => setAll(app, OIL),
        },
        {
          say: 'Send it in at 1 m/s through the [[bc/inlet|inlet]]. The Reynolds number is 309, far below 2,300, so [[models|Laminar]] is right.',
          cmd: 'boundary inlet U 1',
          set: app => zoneSet(app, 'inlet', { U: 1 }),
        },
        { say: 'Run it. It stops by itself.', cmd: 'calculate 400', run: { iters: 400 } },
        {
          say: 'Read the average pressure on `inlet` in [[surfint|Surface Integrals]]. The outlet sits at zero, so this is the whole loss.',
          cmd: 'report area-average pressure on inlet',
          check: 'straight',
        },
        {
          say: 'Now the bend. Set [[mesh:#template|Shape]] to Pipe Bend (3D), leave its sizes as they are and press Build Mesh. Its centerline is just as long: 0.1 m, a quarter circle of 0.1 m radius, and 0.15 m.',
          cmd: 'new elbow',
          set: app => shape(app, 'elbow', {}),
        },
        { say: 'Same oil, same 1 m/s.', set: async app => (await setAll(app, OIL), await zoneSet(app, 'inlet', { U: 1 })) },
        { say: 'Run it.', cmd: 'calculate 300', run: { iters: 300 } },
        {
          say: 'Read the inlet pressure again. The difference between the two is what the bend costs.',
          cmd: 'report area-average pressure on inlet',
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
        'In a very long pipe the loss would be 32·μ·L·U ÷ D² = 735 Pa. Yours is higher because the oil enters with a flat profile and has to bend into its curved one on the way. A published formula for that start-up stretch (Shah, 1978) gives 1,208 Pa. Ours reads 6% more, because the pressure right at a flat inlet is uneven: about 1,140 Pa in the middle and over 1,500 Pa at the rim. The bend must cost something on top, so if the second number is not larger, look for a mistake.',
    },
    {
      id: 'blocks',
      title: 'Heated blocks in a duct',
      minutes: 2,
      learn: 'Heat going into a stream, a heat balance, and finding the hottest spot.',
      steps: [
        {
          say: 'Open the example [[ex:blocks|Heated Blocks in a Duct]]: four warm blocks on the floor of a duct 20 mm high, like parts on a circuit board.',
          example: 'blocks',
        },
        {
          say: 'Slow the air to 0.3 m/s at the [[bc/inlet|inlet]], so the flow stays steady.',
          cmd: 'boundary inlet U 0.3',
          set: app => zoneSet(app, 'inlet', { U: 0.3 }),
        },
        {
          say: 'Look at the [[bc/blocks|blocks]]. Each square meter of their surface puts 300 W into the air. A positive flux always goes into the fluid.',
        },
        {
          say: 'Work out the answer before you run. The four blocks have 0.096 m² of surface per meter of depth, so 28.8 W goes in. The air carries 1.1614 × 0.3 × 0.02 = 0.00697 kg/s. The outlet must be warmer by 28.8 ÷ (0.00697 × 1007) = 4.1 K.',
        },
        { say: 'Run. Temperature settles later than speed, so let it meet its own criterion.', cmd: 'calculate 1000', run: { iters: 1000 } },
        {
          say: 'Read the [[surfint|average temperature on the outlet]], weighted by mass flow.',
          cmd: 'report mass-average temperature on outlet',
          check: 'outlet',
        },
        {
          say: 'Find the hottest point on `blocks`: ask the same report for the maximum.',
          cmd: 'report max temperature on blocks',
          check: 'hottest',
        },
        {
          say: 'See where it is. Show [[contours|Static Temperature]] with [[lines|Pathlines]]: the air trapped between blocks turns in place and carries little heat away.',
          cmd: 'contour temperature',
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
        { say: 'Open the example [[ex:tee|Mixing Tee]]: cold water at 1 m/s, a warm dyed branch at 1.5 m/s.', example: 'tee' },
        {
          say: 'Check the [[models|Models]]: k-epsilon turbulence, energy and a tracer. The tracer is 1 in the branch and 0 in the main, so it reads directly as the share of branch water.',
        },
        {
          say: 'Predict the average. The branch brings 0.06 parts out of 0.16, so the mixed tracer is 0.375 and the mixed temperature 305.0 K, no matter how well it mixes.',
        },
        { say: 'Run until it stops.', cmd: 'calculate 600', run: { iters: 600 } },
        { say: 'Check the averages on `outlet`, weighted by mass flow.', cmd: 'report mass-average tracer on outlet', check: 'mean' },
        {
          say: 'Now the spread: the lowest and highest tracer on `outlet`. The gap between them says how far from mixed the water still is.',
          check: 'low',
        },
        { say: 'And the highest.', check: 'high' },
        {
          say: 'See it across the duct with an [[xyplot|XY Plot]] of the tracer from bottom to top at x = 0.5 m, then at 1.0 m.',
          cmd: 'plot tracer from 0.5,0 to 0.5,0.1',
        },
        {
          say: 'Double the [[mesh:#params|Length After Branch]] to 1.4 m, press Rebuild Mesh and calculate again. The average must not move. The gap should shrink.',
          cmd: 'mesh L2=1.4',
          set: app => app.mesh('tee', { ...(app.recipe && app.recipe.params), L2: 1.4 }),
          label: 'Set 1.4 m',
          run: { iters: 600 },
          check: 'mean',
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
          say: 'Practice with a ball first, because its drag is known. This button makes a 1 m ball as an STL file and puts it in a tunnel, 14 cells across. For your own part, export one closed solid as STL and load it with the shape [[mesh:#template|STL Part in a Wind Tunnel (3D)]].',
          label: 'Use the ball',
          set: app => shape(app, 'stl', { scale: 1, cells: 14, up: 3, side: 3, down: 6, growth: 1.25 }, ballSTL(0.5)),
        },
        {
          say: 'Check the size first. STL files carry no units; most are drawn in millimeters. The [[mesh:#quality|mesh report]] shows how big the tunnel came out. If it is a thousand times off, change the scale.',
        },
        {
          say: 'Choose a [[material|fluid]] and a speed that give Reynolds number 100: density 1, viscosity 0.01, 1 m/s. The wake of a ball is steady and well measured there.',
          set: async app => (await setAll(app, { 'material.rho': 1, 'material.mu': 0.01 }), await zoneSet(app, 'inlet', { U: 1 })),
        },
        {
          say: 'Set the [[ref|reference area]] to what the wind sees: π/4 = 0.785 m² for the ball. Velocity 1 m/s, density 1.',
          set: app => setAll(app, { 'ref.U': 1, 'ref.rho': 1, 'ref.A': 0.7854, 'ref.L': 1 }),
        },
        {
          say: 'Follow the [[reportdefs|drag]] on `body` and run. 3D cases are slower; watch the drag line and stop once it is flat.',
          cmd: 'calculate 200',
          set: app => follows(app, 'body'),
          run: { iters: 200 },
        },
        { say: 'Read the drag coefficient in [[forces|Forces]].', cmd: 'report forces body', check: 'drag' },
        {
          say: 'Look at the flow behind it with a [[planes|plane]] at z = 0 and a few [[lines|Pathlines]]. The fluid should close into one smooth ring behind the ball.',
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
          say: 'Open the example [[ex:convection|Natural Convection]]: air in a closed box, one wall 305 K, the other 295 K.',
          example: 'convection',
        },
        {
          say: 'Make the [[mesh:#params|box]] 0.103 m wide and high. That puts the Rayleigh number, which compares buoyancy with friction and conduction, at one million.',
          cmd: 'mesh L=0.103 H=0.103',
          set: app => app.mesh('cavity', { ...(app.recipe && app.recipe.params), L: 0.103, H: 0.103 }),
        },
        {
          say: 'See what drives it. [[general:general.gravity|Gravity]] points down, and the [[material:material.density|density]] is set to Boussinesq: warmer air is lighter, by an amount set by the thermal expansion coefficient and the operating temperature of 300 K.',
        },
        { say: 'Run until it stops by itself.', cmd: 'calculate 1500', run: { iters: 1500 } },
        {
          say: 'Look at the [[contours|temperature]]. The middle settles into flat layers, warm above cool. All the action is in two thin sheets along the side walls.',
          cmd: 'contour temperature',
        },
        {
          say: 'Read the heat through the warm wall in the [[fluxes|flux report]]. The cold wall must take out exactly as much.',
          cmd: 'report fluxes',
          check: 'heat',
        },
        { say: 'Turn it into a Nusselt number, heat moved compared with still air: Nu = q ÷ (k × ΔT) = q ÷ (0.0263 × 10).', check: 'nusselt' },
        {
          say: 'Rebuild with 80 × 80 cells, calculate again and see how little the number moves. An answer that stays put on a finer mesh is called mesh-independent.',
          cmd: 'mesh nx=80 ny=80',
          set: app => app.mesh('cavity', { ...(app.recipe && app.recipe.params), nx: 80, ny: 80 }),
          label: 'Set 80 × 80',
          run: { iters: 1500 },
          check: 'nusselt',
        },
      ],
      checks: {
        heat: {
          label: 'Heat through the warm wall',
          unit: 'W per meter of depth',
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

  /* ================================================================ 4. short guides, one subject each */
  const HOW = {
    id: 'how',
    title: 'Short guides',
    lead: 'One subject to a page, with the steps in order and what to watch for.',
    parts: [
      {
        id: 'solids',
        title: 'Heat through solids',
        learn: 'Metal, fluid and the surface between them, solved together.',
        text: `
Heat spreads through a solid part and passes into the fluid that touches it, and both are solved in one go. The usual name is conjugate heat transfer.

## Set it up
1. Get a mesh that has the solid in it. A **cell zone** is a named group of cells, and here one of them is the solid.
- Built in: under [[mesh:#template|Geometry and Mesh]], choose Solid Blocks on a Base Plate, Pipe or Channel with a Thick Wall, or Double-Pipe Heat Exchanger.
- Your own region: [[mesh:#mark|mark a region as a new cell zone]] and give it the Type Solid.
- A mesh you read in: open [[cells|Cell Zone Conditions]], select the zone and set its Type to Solid.
2. Tick the [[energy|Energy Equation]]. It solves for temperature.
3. Under [[cells|Cell Zone Conditions]], open the solid and pick its Material. The conductivity says how easily heat spreads. Density and specific heat only matter while temperatures change with time.
4. If the part makes heat itself, such as a chip, type it as Energy under Source Terms, in W/m³: the power divided by the volume of the part.
5. Under [[bcs|Boundary Conditions]], give the outer walls a temperature, a heat flux or convection to the air outside. The surface between solid and fluid is listed as a **Coupled Wall**, with a twin for the solid side. Leave both on Coupled and heat passes by itself. Contact Resistance there stands for glue, paste or a poor fit.
6. Press **Calculate**.

## Check it
- Open [[fluxes|Fluxes]]. The heat that goes into the part must come out somewhere, so the Net line should be close to zero.
- Show [[contours|Static Temperature]]. A good conductor is nearly one color. If a plastic part is too, look at its material again.

## When surfaces glow
Above a few hundred degrees, and in still air well below that, surfaces also send heat to each other as [[?radiation|radiation]]. Turn on P1 under [[radiation|Radiation]]. It suits smoke and large volumes of gas, and reads too high through clear air.
`,
      },
      {
        id: 'rotating',
        title: 'Rotating zones',
        learn: 'Stirrers, fans and pumps in a steady run.',
        text: `
A rotating zone is a round region of fluid whose flow is solved as if you were riding on the rotor. From there the blades stand still, so a steady run is enough. The usual names are moving reference frame and MRF.

## Set it up
1. The rotor needs a cell zone of its own, round and a little larger than the blades. The shapes [[mesh:#template|Stirrer in a Round Tank, Simple]], Stirred Tank from Above and Radial Fan with Casing have one. In your own mesh, [[mesh:#mark|mark one]] with a condition such as \`x^2 + y^2 < 0.04\`.
2. Under [[cells|Cell Zone Conditions]], open the zone and fill in Rotational Velocity under Frame Motion. The unit is rad/s, but you can type \`300 rpm\`. Counter-clockwise is positive in 2D. In 3D, set the origin and direction of the axis too.
3. Walls inside the zone turn with it. If a casing touches the zone but stands still, open that wall under [[bcs|Boundary Conditions]] and set Stationary Relative To to **Absolute**.
4. Press **Calculate**. These cases settle slowly, so allow a few thousand iterations.

## Look at it and check it
- [[contours|Relative Velocity Magnitude]] shows the flow as the blades meet it. Velocity Magnitude shows it as you would see it standing beside the tank.
- Add a Moment Coefficient on the rotor under [[reportdefs|Report Definitions]] and wait for it to go flat.

## Know what it leaves out
The rotor is frozen in one position, so nothing changes as a blade passes a baffle or a tongue. That is good for a rotor with plenty of room around it. It is rough when blades pass close to fixed parts. In our test of a stirrer in a tank with baffles, the torque on the stirrer and the torque on the tank differed by about a third.
- Meshes that slide past each other are not available.
- Axisymmetric cases cannot have a rotating zone. Use 3D.
- For a plain cylinder, disc or wheel you need no zone. Give the wall a [[bcs|Wall Motion]] of Moving Wall, Rotational.
`,
      },
      {
        id: 'surface',
        title: 'Free surface: water and air',
        learn: 'Tanks, waves, spills and jets, with a sharp surface.',
        text: `
Two fluids that do not mix, such as water and air, with the surface between them followed through time. Each cell stores its **volume fraction**: 1 is all liquid, 0 all gas. The usual name for the method is volume of fluid, or VOF.

## Set it up
See it work first: open the example [[ex:dam-break|Dam Break]] and press Calculate. For your own case:
1. Leave room in the mesh for the gas as well as the liquid. It can be flat or 3D, but not axisymmetric.
2. Under [[general|General]], set Time to Transient and type the gravity, for example −9.81 along y.
3. Under [[vof|Multiphase]], tick Volume of Fluid (VOF) and fill in both fluids. Surface tension only matters for drops and films of a few millimeters.
4. Still there, say where the liquid starts: up to a flat level, or in a region given by a condition. Then press **Initialize**, or the change is not used.
5. Every inlet has its own Volume Fraction, Liquid. Every [[bcs|pressure outlet]] has one for what comes back in.
6. Set the [[run:run.dt|Time Step Size]] and press **Calculate**.

## The time step
The Courant number is how many cells something crosses in one step. The surface may cross 0.4 of a cell at once, so each step is split into as many smaller ones as that needs. A long time step stays safe but takes longer to work through. With Time set to Steady the run marches on with the largest safe step and never stops by itself.

## Look at it and check it
- Show [[contours|Contours]] of Volume Fraction. In 3D, an [[iso|Iso-Surface]] of volume fraction at 0.5 is the water surface.
- Watch the total: [[volint|Volume Integrals]] of volume fraction is the amount of liquid. In a closed tank it must not change.

Heat, the tracer and the ideal gas law do not work together with the free surface yet. Boiling, condensation and a third fluid are not included.
`,
      },
      {
        id: 'cad',
        title: 'Mesh a CAD part',
        learn: 'From a STEP file to a mesh around the part or inside it.',
        text: `
[[cad|CAD Part]] opens a part, lets you name its faces, and fills the space around it or inside it with cells. No file at hand? The page has three parts of its own to practice on.

## Set it up
1. Press **Open a Part…**. It reads STEP, IGES, BREP, STL, OBJ and 3MF. Choose STEP if you can: it carries the units and the true faces. Files that belong to one CAD program have to be exported first.
2. Check the size it shows. If the part is a thousand times too big or small, correct the unit under Units, scale and direction.
3. Under **Faces**, name the ones that matter and give each a type. Click a face in the picture to find it in the list. Every name becomes a boundary.
4. Under **Fluid**, set the Flow Region:
- **Around the Part,** for a car, a wing or a building. The page adds the wind tunnel.
- **The Part Itself,** when the file is the shape of the fluid. Name one face inlet and one outlet.
- **Inside a Hollow Part,** when the file is the pipe or the housing. Its openings must be flat and sit at the ends of the part. They become the inlet and the outlets by themselves.
5. If the file is only a skin with holes in it, the page says so. Close Flat Openings puts a lid on each hole, named \`opening-1\`, \`opening-2\` and so on.
6. Under **Cells**, Cells Across the Part sets the size at the surface. Twice as many gives four to eight times the cells. Wall Layers adds thin cells along the walls, where the speed drops to zero. The page says about how many cells to expect.
7. Press **Build the Mesh**, look at the [[mesh:#quality|mesh quality]], then set the boundaries and run as usual.

## Smaller cells where they matter
**Local Sizing** gives some faces smaller cells than the rest: half, a quarter or an eighth of the surface size. Choose one face, or a group such as *wing (all)* when several names begin alike. **Cells Along Edges** adds one or two more halvings along sharp edges and wherever the skin curves strongly, such as the front and rear edge of a wing. The size changes step by step, and wall layers run on across the change. In the console: \`mesh-part finer=wing*:2,body:0 edges=1\`.

## Half a part
Is the part the same on both sides, and the flow too? Then half of it is enough. **Mesh One Half Only** cuts it on its middle plane. If the file already holds one half, set the Up Direction away from the cut and choose *Symmetry plane of a half model* under Plane Under the Part. Forces are those on the half: double them for the whole.

## Watch out for
- A part with missing faces cannot be filled. Small gaps are fine; larger holes have to be closed in CAD.
- Leave out screws, threads and lettering. Small details cost many cells and seldom change the flow.
- Start with the default sizes, get an answer, then refine. [[#how/trust|Can I trust this result?]] says how to judge it.
`,
      },
      {
        id: 'turbulence',
        title: 'Choose a turbulence model',
        learn: 'Which one to pick, and what it asks of the mesh at the wall.',
        text: `
Real flows are full of eddies too small and too quick to follow. A turbulence model stands in for them. First check that you need one: work out the [[#choose/regime|Reynolds number]], and stay with Laminar if it is low.

| You have | Choose | Why, and what to watch |
| Flow that may leave the surface: cars, buildings, valves. Or you are not sure | **k-omega, SST** | Works at any wall spacing. Behind a step it put the point where the flow comes back down 3% too far |
| Wings and smooth bodies, flow attached | **Spalart-Allmaras** | One extra equation, quick and steady. Any wall spacing. Friction in pipes reads a few percent high |
| Ducts, mixing, jets, coarse walls | **k-epsilon, Realizable** | Behind the same step, 2% too short. Friction on a flat plate reads 7 to 9% low |
| Pipes with fast flow and little time | **k-epsilon, Standard** | The oldest and sturdiest. Weak where flow leaves a smooth curve |
| Strongly curved streams | **k-epsilon, RNG** | Same wall rules as the other two |
| Pipes and wall layers with a well-known inlet | **k-omega, Standard** | Good at walls. Sensitive to what you give at the inlet |
| Large swinging wakes where the average is not enough | **Detached Eddy** | Averages near walls, follows big eddies elsewhere. 3D, transient, small time steps |
| The eddies themselves | **Large Eddy Simulation** | 3D, transient, very small cells. Not checked here against measured statistics |

Set it under [[models:models.visc|Viscous Model]]. The percentages come from our own tests, listed under [[checks|Checks and Limits]].

## What each asks of the mesh
y+ is the distance from the wall to the center of the first cell, measured in units of the thin layer where friction rules. [[contours|Wall Y+]] shows it once the case has run, and the [[calculators|calculator]] works out the first cell for you.
| Model | y+ |
| SST, Spalart-Allmaras | Any. Near 1 when heat transfer or separation is the point |
| k-epsilon, all three | 30 to 300 with Standard Wall Functions. Any with the Enhanced (Two-Layer) Treatment |
| k-omega, Standard | Near 1, or above 30 |
| Detached and large eddy | Near 1 |

SST takes the friction from the model's own exact wall solution. It stays within about 5% whether the first cell sits at y+ 0.5 or 250, and it settles fully on both.

## If you still cannot decide
Run two that make sense. The gap between their answers is a fair measure of how far to trust either. No model here predicts where a smooth wall layer turns turbulent; all of them treat it as turbulent from the front edge.
`,
      },
      {
        id: 'residuals',
        title: 'Read the residuals, and know when a run is done',
        learn: 'What the falling lines mean, and the three signs that you can stop.',
        text: `
The solver goes round and round, and each round, or **iteration**, brings the equations closer to balance. A **residual** is what is still left over, added up over all cells. Each line in the [[tab:residuals|Residuals]] tab is one equation. Lower is better, and each step on the scale is a factor of ten.

| Line | What it says | Stops below |
| Continuity | Mass that does not balance, compared with all that flows in | 0.0001 |
| X, Y and Z Velocity | Forces that do not balance | 0.00001 |
| Energy | Heat that does not balance | 0.000001 |
| k, epsilon, omega | The same for the turbulence model | 0.0001 |
These are the values a new case starts with. Examples set their own. Change them under [[residuals:conv.cont|Residuals]].

## What the lines tell you
- **Up and down for the first 10 to 50 iterations:** normal. The first guess is being corrected.
- **Falling steadily:** good. Leave it alone.
- **Flat and low:** done, or nearly.
- **Flat and high:** something does not fit. See [[#trouble/stall|residuals stopped falling]].
- **A regular wave:** the flow itself may be swinging. Run it [[general:general.time|through time]].
- **Shooting up:** the run is failing. See [[#trouble/blowup|it blew up]].
- **A saw blade:** normal in a transient run. Every time step starts high and falls again.

## Three signs that it is done
1. **Your number has gone flat.** Add the drag, pressure drop or temperature you came for under [[reportdefs|Report Definitions]] and watch it under [[tab:monitors|Monitors]]. A line that creeps one way is not flat, however slowly.
2. **It balances.** In [[fluxes|Fluxes]], the Net line is under about 0.1% of what comes in, for heat as well as mass.
3. **The residuals are below their limits,** or have dropped a thousandfold and level off.

The message at the end of a run is green when the third is met. It is amber when it is not, and suggests what to do. It cannot know about the first two. To be sure, make the limits ten times smaller, press Calculate again and see whether your number moves.

## How long it takes
Each cell is paced by how fast the flow passes through it. This is the Local Time Step under [[methods:methods.pace|Solution Methods]], and it lets thin wall layers settle as quickly as the rest. The wing, the pipe bend, the warm blocks and the box of air among the [[#cases|guided cases]] each finish within 400 iterations. Temperature often comes last.
`,
      },
      {
        id: 'trust',
        title: 'Can I trust this result?',
        learn: 'Ten minutes of checks that catch most mistakes.',
        text: `
A converged run has solved its equations. It cannot know whether they describe your problem. Go down this list before you use a number.
1. **Ask the program.** [[do:check|Check Case]], in the Solution menu, looks for settings that do not fit together, such as a laminar model at a high Reynolds number or nothing that drives the flow.
2. **Has it settled?** See [[#how/residuals|when is a run done]].
3. **Does it balance?** [[fluxes|Fluxes]] must close for mass, and for heat if it is on.
4. **Does a sum on paper agree?** Outlet temperature from a heat balance, pressure in a nozzle from Bernoulli, friction in a pipe from a chart. Within 10 or 20% is a good sign. Off by ten times is usually a wrong unit.
5. **Is the wall spacing right?** Show [[contours|Wall Y+]] and compare it with [[#how/turbulence|what the model wants]].
6. **Does the mesh matter?** [[mesh-check|Mesh Independence]] solves the case on three or four meshes and estimates the error that is left. Do not skip this one.
7. **Are the edges far enough away?** Make the domain half as large again. See [[#choose/domain|domain size]].
8. **Does another model agree?** Run a second turbulence model that also makes sense.
9. **Does a known case work?** Solve something close to yours with a published answer first.

## How close it comes
[[checks|Checks and Limits]] sets our results beside published ones, the poor ones included. In short:
| Kind of number | How far off in our checks |
| Pressure drop, laminar channel and pipe | about 0.1% |
| Heat across a box of slowly turning air | under 1% |
| Friction in a smooth turbulent pipe | up to 5% |
| Friction on a flat plate | 4 to 13% low |
| Where flow comes back down behind a step | 2 to 8% |
| Lift of a wing section at 10° | 1 to 2% low |
| Its drag | 2 to 7% low |
Your own case adds its own errors: a coarse mesh, a guessed inlet, a shape that was simplified.

! Say how sure you are when you pass a number on. The [[report|Written Report]] has a section for it. Nobody has certified this program, so never make it the only evidence where people could get hurt.
`,
      },
      {
        id: 'parallel',
        title: 'Parallel: several cores and graphics cards',
        learn: 'What the desktop program adds, and how to set it.',
        text: `
**This needs the desktop program for Windows or Mac.** In the browser, Rillwork solves on one processor core, and the graphics card only draws the picture. The desktop program solves on all the cores and on the graphics cards. Both open the same case files.

## Set it
In the desktop program, open **Parallel** under Solution.
- **Solver Threads** is how many cores work on your case at once. It starts with all of them, which is fastest. Choose fewer to keep the computer free for other work.
- **Graphics Cards** lists the cards that can solve. Tick the ones to use. Larger cases go to the cards, and small ones stay on the processor because it is quicker for them.
- **Active Now** shows what is really in use.

## See what it gains you
Press **Run Speed Test**. It solves one case with one core, all cores and each card, and shows the time for one iteration and the speedup. Close other programs first. The gain depends on the computer and the size of the case, so trust your own test over any number you read.

## If a card is missing
Its driver may be missing or out of date. Rillwork then solves on the processor instead, and the page says so.

It works on one computer at a time. Spreading one case over several computers is not included.
`,
      },
    ],
  };

  /* ================================================================ 5. how to choose */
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
- **2D** when the shape is long and the same all the way along: a wing section, a duct wider than it is high. Forces and flows are per meter of depth.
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
        id: 'yplus',
        title: 'Wall spacing: which y+ to aim for',
        text: `
Speed drops to zero at a wall through a very thin layer. y+ says how far the center of the first cell sits from the wall, measured in units of that layer:
= y+ = u* · y ÷ ν,   u* = √(τ ÷ ρ)
- **SST and Spalart-Allmaras** work at any spacing. SST gives nearly the same friction from y+ 0.5 to 250.
- **k-epsilon,** all three kinds, wants 30 to 300 with Standard Wall Functions. With the Enhanced (Two-Layer) Treatment under [[models:models.nearWall|Viscous Model]] it works at any spacing.
- **k-omega, Standard** wants to be near 1 or above 30.
- When heat transfer or separation is the point, aim for 1 with every model that allows it.
Estimate the first layer before you mesh. The height below is the whole layer, twice the distance to the cell center.
`,
        widget: 'yplus',
        after: `
Grow each layer by about 1.2 until the stack covers the whole boundary layer: around 10 layers with a wall law, 20 to 30 when you go down to y+ near 1. Afterwards, check the real thing: show [[contours|Wall Y+]]. It moves in step with the first layer, so half the height gives half the y+.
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
For a swinging flow, run past the start, then switch on [[run:run.mean|Data Sampling for Time Statistics]] and collect at least ten cycles.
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
First order upwind is hard to upset but smears everything, as if the fluid were thicker. Second order upwind keeps edges and vortices sharp. Cases here [[methods:methods.mom|start second order]].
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
        id: 'grid',
        title: 'Is the mesh fine enough? Solve it three times',
        text: `
One mesh gives a number. Three meshes tell you what it is worth. Shrink every cell by the same factor each time, at least 1.3, and compare the result that matters.
Type in your three answers. The estimate follows Roache's grid convergence index.
`,
        widget: 'gci',
        after: `
If the order comes out near 2, the meshes are behaving and the extrapolated value is a fair guess at a perfect mesh. If it comes out negative or wild, the coarsest mesh is not yet in the running: refine all three.
[[mesh-check|Mesh Independence]] can build and run the three meshes for you, where it is installed. A fine mesh removes mesh error only. It does nothing for a wrong turbulence model or a wrong boundary.
`,
      },
    ],
  };

  /* ================================================================ 6. when it goes wrong */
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
    transient: { done: 'The case now runs through time. Check the time step size under Run Calculation.', run: app => app.set('general.time', 'transient') },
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
2. [[mesh:#quality|Size]]: is the shape in meters? A part drawn in millimeters and read as meters is a thousand times too big.
3. [[bcs|Boundary Conditions]]: is there a way out as well as a way in? Is any speed or pressure off by a power of ten?
4. Start with [[init:init.mode|Hybrid Initialization]], not from zero or a uniform value. {{hybrid|Use Hybrid Initialization}}
5. Still no? Start gently, run 100 iterations, then go back to normal. {{safe|Use safe settings}} {{normal|Back to normal}}
`,
          },
          {
            when: 'After it had been going well',
            text: `
One spot is going unstable. Find it, then calm it.
1. Initialize, run to just before the failure, and show [[contours|Velocity Magnitude]]. A few cells with a silly value mark the place.
2. Look at the [[contours|mesh]] there: a sharp corner, a jump in cell size, or a stack of wall layers meeting big cells. Smooth that out if you can.
3. Lower the [[controls|under-relaxation factors]] by about a third: momentum 0.7 to 0.5, pressure 0.3 to 0.2 (with SIMPLE), turbulence 0.8 to 0.5.
4. Put the [[methods:methods.limiter|slope limiter]] on Always. {{limiter|Set the limiter to Always}}
`,
          },
          {
            when: 'When I switched on turbulence, heat or the ideal gas',
            text: `
Build the case up in stages. Each stage hands the next one a sensible flow.
1. Run laminar and without the energy equation for 100 iterations, even if the answer is wrong. {{laminar|Turbulence off for now}}
2. Switch on turbulence and run 200 more.
3. Switch on the [[models:models.energy|energy equation]], then buoyancy or the ideal gas last.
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
1. High from the start: look for bad cells with [[contours|Mass Imbalance]]. Bright cells show where the equations refuse to close.
2. Outlet too close to a swirl: see [[#trouble/backflow|flow coming back in]].
3. Creeping: it is only slow. Keep [[methods:methods.pace|Pseudo Time Method]] on Local Time Step, raise momentum to 0.8 with SIMPLEC, or simply give it more iterations. Temperature in slow or closed flows can need thousands.
4. Only continuity stays high while all else is low: it is measured against the inflow. With very little coming in, the number looks worse than it is. Trust the [[fluxes|flux report]].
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
4. If inflow there is real, as at an open window, give the incoming fluid honest values: the backflow temperature, tracer and turbulence of the [[bcs|pressure outlet]].
5. Do not swap to an [[?outflow|outflow]] boundary to hide it. That one assumes the flow has stopped changing, which is exactly what is not true here.
`,
      },
      {
        id: 'mass',
        title: 'Mass in and mass out do not match',
        text: `
Open the [[fluxes|flux report]] and compare the difference with the inflow, not with zero. Below 0.1% is good.
1. Not converged yet. Run on; mass is one of the first things to close.
2. Look for the leak: show [[contours|Mass Imbalance]] and find the bright cells. They usually sit in bad corners of the mesh.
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
2. Is the flow almost still there? Then a real wall would shed heat by [[radiation|radiation]] and [[#how/solids|through the solid behind it]]. Use a set [[bcs|temperature or outside convection]] if that is closer to the truth.
3. Refine the layers on that wall. The peak depends on them more than anything else.
`,
          },
          {
            when: 'The outlet does not match a hand calculation',
            text: `
Work out ΔT = Q ÷ (mass flow × specific heat) and compare with the average on the outlet weighted by **mass flow**, not by area.
1. Different? Look at the heat column of the [[fluxes|flux report]]. If it does not close, run on: temperature settles last.
2. In 2D, power and mass flow are both per meter of depth. In axisymmetric cases both are for the whole circle.
3. Check the specific heat under [[material:material.cp|Materials]]: water is about 4180 J/kg·K, air about 1006.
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
5. Loosen the [[residuals:conv.cont|criteria]] to 0.001 while you compare designs, then tighten them for the final run.
6. Keep this tab in front. Browsers slow down pages you cannot see.
7. Use the desktop program. It solves on every core and on the graphics cards. See [[#how/parallel|Parallel]].
`,
      },
      {
        id: 'wrong',
        title: 'It converged, but the answer looks wrong',
        text: `
Converged means the equations balance. It does not mean they describe your problem. Check the setup against reality:
1. [[ref|Reference Values]]: a drag coefficient that is off by a clean factor is nearly always a wrong area, speed or density.
2. [[material|Fluid]]: is it still air when you meant water?
3. Forces in 2D are per meter of depth, and your part may not be a meter wide.
4. [[models:models.visc|Viscous Model]]: laminar at a high Reynolds number, or turbulent at a low one.
5. [[contours|Wall Y+]]: in the range the model wants?
6. [[#choose/domain|Edges too close]], or [[#choose/grid|mesh too coarse]]? Change each once and see whether the answer cares.
7. Compare with a case whose answer is known. The [[checks|Checks and Limits]] page lists what this program has been measured against, and the [[#cases|guided cases]] are quick to repeat.
`,
      },
    ],
  };

  /* ================================================================ 7. equations and limits */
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
- **Buoyancy.** Boussinesq: density is constant except in the weight, ρβ(T₀ − T)g. Ideal gas: the difference between the local density and the operating density, which is the average at the start unless you [[general:general.rhoOp|set it]].
- **Porous zones.** ∇p = −(μD + ½ρC₂|**u**|)**u**, the Darcy and Forchheimer terms, with the speed taken over the whole cross-section.
- **Viscosity.** Constant, Sutherland's law for air, a curve or table against temperature, or one of the laws for fluids that thin or thicken when sheared: power law, Carreau, Cross and Herschel–Bulkley.
- **Viscous heating.** Off to begin with. When it is on, friction inside the fluid is added to the heat. The ideal gas always includes it.
- **Axisymmetric.** The same equations on a wedge swept through the full circle, without swirl.
- **Solids.** Heat spreads by conduction only. At the surface where a solid meets the fluid, both sides share the heat that crosses, less any contact resistance.
- **Rotating zones.** Velocities stay those a bystander would see. Inside the zone the flow is carried relative to the turning frame, and momentum gains the source −ρ**ω** × **u**.
- **Free surface.** The volume fraction is carried with the flow and the surface is rebuilt in every cell as a flat piece, so it stays sharp.
`,
      },
      {
        id: 'turbulence',
        title: 'Turbulence models',
        text: `
The averaged models add transport equations and turn them into the turbulent viscosity μₜ. The pressure you see includes the turbulent part, ⅔ρk, for the two-equation models.
- **Spalart-Allmaras.** One equation for a modified viscosity ν̃, without the trip and without the term that delays transition [SA92].
- **Standard k-ε.** Cμ 0.09, C₁ 1.44, C₂ 1.92, σₖ 1, σε 1.3 [LS74].
- **RNG k-ε.** The same two equations with Cμ 0.0845, C₁ 1.42, C₂ 1.68 and the extra strain term with η₀ 4.38 and β 0.012 [Yak92].
- **Realizable k-ε.** Cμ follows the local strain and rotation, which keeps the stresses physical [Shih95].
- **Standard k-ω.** The 2006 form [Wil06].
- **k-ω SST.** The 2003 form, with production limited to ten times the destruction of k [Men94, Men03].
- **Detached eddy.** SST or Spalart-Allmaras near walls, turning into a large eddy model away from them, with the delay that keeps wall layers averaged [Gri12, Spa06].
- **Large eddy.** An algebraic viscosity for the eddies too small for the mesh: WALE with constant 0.325 [ND99], Smagorinsky, or Smagorinsky with the constant worked out from the flow.

## At the wall
- The k-ε models use a wall law built on k, held at y+ 11.2 or above so that fine meshes do not break it. The first cell gets its ε and its production of k from the same law [LS74]. With the two-layer treatment a simpler model takes over near the wall and any y+ works.
- SST takes the friction, ω and the production of k in the first cell from the model's own solution beside a smooth wall, stored as a table. Friction then stays within about 5% from y+ 0.5 to 250.
- Standard k-ω solves down to the wall below y+ 11.2 and uses the wall law above it.
- Spalart-Allmaras and large eddy use one formula that covers the whole layer [Spa61].
- For heat, the wall law carries a correction for fluids whose Prandtl number is far from 1 [Jay69].
Walls are smooth unless you give them a [[bcs|Roughness]]. All models treat the wall layer as turbulent from its first edge.
`,
      },
      {
        id: 'numerics',
        title: 'From equations to numbers',
        text: `
- **Finite volumes, any cell shape.** All unknowns sit at cell centers. Fluxes are worked out once per face, so what leaves one cell enters the next exactly.
- **Gradients** by least squares, weighted by one over distance squared, or by Green–Gauss.
- **What the flow carries** uses upwind values: the cell value (first order), or the cell value plus its gradient (second order). The central option mixes 90% central with 10% upwind. A limiter trims gradients that would create new highs and lows: Venkatakrishnan's for speed and temperature [Ven95], a strict one for turbulence and tracer.
- **What spreads** is split into a part along the line between cells, solved directly, and a correction for the angle between that line and the face.
- **Pressure and speed** are tied together by SIMPLE [PS72], SIMPLEC [VDR84] or PISO [Iss86]. Face fluxes carry the pressure term of Rhie and Chow [RC83], corrected so that the answer does not depend on the relaxation or the time step [Maj88].
- **Under-relaxation** is built into the equations, as Patankar did it. A factor of 0.7 means each cell moves about 70% of the way.
- **Pacing.** In steady runs each cell is held back in step with the flow passing through it, not with the whole of its equation. That is the [[methods:methods.pace|Local Time Step]]. Thin wall layers would otherwise need thousands of iterations. The converged answer is the same with it or without it.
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
- **Force** on a boundary: pressure times area plus wall friction, added up face by face. In 2D per meter of depth, in axisymmetric cases for the full circle.
= C_d = F ÷ (½ · ρ · U² · A),   C_p = p ÷ (½ · ρ · U²)
with ρ, U and A from [[ref|Reference Values]].
- **Heat in the flux report:** through walls, conduction; through openings, mass flow times cₚ(T − 298.15 K), plus the energy of motion for an ideal gas. Positive is into the domain.
- **Averages on a surface:** by area, or by the size of the mass flow through each face.
- **y+** uses the distance from the wall to the center of the first cell.
- **Node values** average cell and boundary values to the mesh points before coloring. With Node Values off, each cell shows its raw value.
`,
      },
      {
        id: 'boundaries',
        title: 'What each boundary does',
        text: `
| Boundary | Holds | Leaves free |
| Velocity inlet | Speed, temperature, tracer, turbulence | Pressure |
| Mass-flow inlet | Total flow, spread evenly by area and density | Pressure |
| Pressure inlet | Total pressure and temperature, flow straight in | Speed |
| Pressure outlet | Pressure | Speed; other values come from inside unless flow returns |
| Mass-flow outlet | The flow you ask for, by adjusting the pressure | The shape of the profile |
| Inlet and outlet vent | Outside pressure, less a loss for the grille | Speed |
| Inlet and outlet fan | Outside pressure, plus what the fan curve gives | Speed |
| Outflow | The total, matched to what enters | Everything else |
| Wall | No slip, sliding, spinning or free slip; heat by flux, temperature or outside convection | |
| Coupled wall | Nothing: heat passes between solid and fluid by itself | |
| Symmetry | No flow and no gradient across | |
| Pressure far-field | Pressure, Mach number, temperature and direction, for an ideal gas | What the flow carries out |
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
- Specific heat and conductivity stay constant with temperature unless you choose a curve, a table or the library under [[material|Materials]].
- Periodic boundaries are straight shifts. Turned pairs, such as one blade passage of a rotor, are not supported.
- A tracer never changes the density. Use [[species|Species]] when it should.
- Heat, the tracer and the ideal gas law do not work together with the [[vof|free surface]].
- In the browser it solves on one core. See [[#how/parallel|several cores and graphics cards]].
- [[#switch/lacks|What is not here]] is the same list in the words of other packages.
`,
      },
      {
        id: 'unchecked',
        title: 'What has been checked, and what has not',
        text: `
The [[checks|Checks and Limits]] page lists every benchmark with the published value beside ours, the poor ones included. If a feature you rely on is not on that list, treat its answers as untested, and compare with something you know before you use them.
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
      'Shih95',
      'T.-H. Shih, W. W. Liou, A. Shabbir, Z. Yang and J. Zhu, 1995. A new k-ε eddy viscosity model for high Reynolds number turbulent flows. Computers and Fluids 24, 227–238.',
    ],
    ['Wil06', 'D. C. Wilcox, 2006. Turbulence Modeling for CFD, third edition. DCW Industries.'],
    [
      'Gri12',
      'M. S. Gritskevich, A. V. Garbaruk, J. Schütze and F. R. Menter, 2012. Development of DDES and IDDES formulations for the k-ω shear stress transport model. Flow, Turbulence and Combustion 88, 431–449.',
    ],
    [
      'Spa06',
      'P. R. Spalart, S. Deck, M. L. Shur, K. D. Squires, M. K. Strelets and A. Travin, 2006. A new version of detached-eddy simulation, resistant to ambiguous grid densities. Theoretical and Computational Fluid Dynamics 20, 181–195.',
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

  /* ================================================================ 8. glossary */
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
      'An average in which every square centimeter of a surface counts the same. Right for pressure on a duct section.',
      'surfint',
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
    ['Body force', 'momentum source|volume force', 'A push on every bit of fluid, such as gravity, given as newtons per cubic meter.', 'cells'],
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
    ['Cell pacing', 'local time step|pseudo time|pseudo transient', 'Letting every cell move toward the answer at its own rate, set by how fast the flow passes through it. Thin wall layers then settle in far fewer iterations.', 'methods'],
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
      'fluxes',
    ],
    [
      'Contact angle',
      'wetting angle|wall adhesion',
      'The angle at which a liquid surface meets a wall. Small angles wet it, large ones bead up.',
      'bcs',
    ],
    ['Contact resistance', 'thermal contact|interface resistance|TIM', 'What glue, paste or a poor fit between two parts does to the heat passing through. Zero is perfect contact.', 'bcs'],
    [
      'Continuity',
      'mass conservation|mass equation',
      'The rule that mass is neither made nor lost. Its residual shows how much each cell is still out.',
      'residuals',
    ],
    ['Contour', 'color plot|colour plot|filled contour|isolines', 'A picture in which color shows a value at every point.', 'contours'],
    ['Convection', 'advection|transport', 'Being carried along by the flow, as smoke is by the wind.', 'methods'],
    [
      'Convergence',
      'converged solution|settled',
      'The point where more iterations no longer change the answer. A run that has merely ended may not be there.',
      'residuals',
    ],
    ['Coupled wall', 'wall shadow|two-sided wall|fluid-solid interface', 'The surface between a solid zone and the fluid. Heat passes through it by itself.', 'bcs'],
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
      'viscous',
    ],
    [
      'Diffusion',
      'conduction|molecular transport',
      'Spreading from high to low without being carried: heat in still air, dye in still water.',
      'material',
    ],
    ['Dirichlet condition', 'fixed value', 'A boundary where the value itself is given, such as a wall at 350 K.', 'bcs'],
    ['Discrete phase', 'DPM|particle tracking|lagrangian particles', 'Droplets, dust or bubbles followed one by one through the flow.', 'particles'],
    ['Discretisation', 'discretization|numerical scheme', 'Turning smooth equations into sums over cells.', 'methods'],
    ['Dissipation rate', 'epsilon|turbulent dissipation', 'How quickly turbulence turns into heat, written ε.', 'contours'],
    ['Divergence', 'blow-up|floating point error|unstable run', 'A run whose errors grow until the numbers mean nothing.', 'controls'],
    ['Drag coefficient', 'Cd|CD|drag', 'Drag divided by ½ρU² times a reference area. It lets you compare shapes of any size.', 'forces'],
    ['Dynamic mesh', 'moving mesh|deforming mesh|ALE', 'A mesh whose points move during the run to follow a moving part.', 'motion'],
    [
      'Eddy dissipation',
      'EDM|mixing-controlled burning',
      'A combustion model in which fuel burns as fast as turbulence mixes it with air.',
      'species',
    ],
    ['Energy equation', 'heat equation|temperature equation', 'The balance that gives temperature. Switch on heat transfer to solve it.', 'energy'],
    [
      'Entrance length',
      'development length|entry length',
      'The stretch of pipe the flow needs to settle into its final profile: about 0.06·Re diameters when laminar, some 20 to 40 diameters when turbulent.',
      'mesh',
    ],
    ['Equation of state', 'gas law', 'The link between pressure, temperature and density.', 'material', 1],
    ['Euler equations', 'inviscid equations', 'The flow equations with friction left out.', 'models'],
    ['Fan curve', 'performance curve|fan characteristic|pump curve', 'How much pressure a fan adds at each flow rate. The flow settles where it meets the resistance of the rest.', 'devices'],
    ['Far field', 'free stream|freestream boundary', 'The undisturbed stream a long way from the body, or the boundary that stands for it.', 'bcs'],
    [
      'Finite volume method',
      'FVM',
      'Keeping accounts for every cell: what crosses its faces must explain what changes inside. This is how the solver works.',
      'methods',
    ],
    ['First-order upwind', 'upwind differencing|UDS', 'Assumes each face carries the value of the cell upstream. Sturdy and smeary.', 'methods'],
    ['Fluid-structure interaction', 'FSI|flow-induced vibration', 'The flow pushes a part, the part moves, and that changes the flow.', 'motion'],
    ['Flux', 'flow rate through a face', 'The amount of something crossing a surface each second: mass, heat, momentum.', 'fluxes'],
    ['Free surface', 'liquid surface|interface', 'The boundary between a liquid and a gas that is free to move, as in a tank or a river.', 'vof'],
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
      'mesh-check',
    ],
    ['Growth rate', 'expansion ratio|inflation ratio', 'How much bigger each cell is than its neighbor. Around 1.2 is comfortable.', 'calculators'],
    [
      'Hanging node',
      'non-conforming mesh|2:1 refinement',
      'A mesh point that sits in the middle of a neighbor\u2019s face, left by local refinement. The solver accepts them.',
      'mesh',
    ],
    ['Heat flux', 'q\u2033|W/m2', 'Heat crossing one square meter each second. Positive goes into the fluid.', 'bcs'],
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
    ['Isosurface', 'iso-surface|surface of constant value', 'The surface, or in 2D the line, on which a result has one chosen value.', 'iso'],
    ['Iteration', 'pass|round', 'One round of updating speed, pressure and the rest toward balance.', 'run'],
    [
      'k-epsilon model',
      'k-e|KE model',
      'A turbulence model with one equation for the energy of the eddies and one for how fast it is lost. Sturdy in ducts; weak where flow leaves a smooth surface.',
      'viscous',
    ],
    [
      'k-omega SST model',
      'SST|shear stress transport|Menter model',
      'Uses ω near walls and ε-like behaviour in the stream, with a cap that helps it predict separation. The usual first choice.',
      'viscous',
    ],
    [
      'Kinematic viscosity',
      'nu|momentum diffusivity',
      'Viscosity divided by density. About 1.5 × 10⁻⁵ m²/s for air and 1.0 × 10⁻⁶ for water at 20 °C.',
      'material',
    ],
    ['Laminar flow', 'smooth flow|streamline flow', 'Flow that moves in smooth layers, without eddies.', 'models'],
    ['Large eddy simulation', 'LES', 'Follows the big eddies in time and models only those too small for the mesh. Costly and detailed.', 'viscous'],
    [
      'Latent heat',
      'heat of fusion|heat of vaporisation',
      'Heat taken up or given out by melting, freezing, boiling or condensing, at a steady temperature.',
      'melt',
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
      'Fits the best slope through a cell and its neighbors. The starting choice here.',
      'methods',
    ],
    ['Lift coefficient', 'Cl|CL|downforce coefficient', 'The force across the stream, divided by ½ρU² times a reference area.', 'forces'],
    ['Mach number', 'Ma|M', 'Speed divided by the speed of sound. Above about 0.3, treat air as compressible; above 1 there are shocks.', 'contours'],
    ['Mass flow rate', 'kg/s|throughput', 'Kilograms crossing a surface each second.', 'fluxes'],
    [
      'Mass-weighted average',
      'flow-weighted average|bulk temperature|mixing cup temperature',
      'An average in which fast, dense parts of the stream count more. Right for the temperature or tracer leaving a duct.',
      'surfint',
    ],
    ['Mesh', 'grid', 'All the cells together.', 'mesh'],
    [
      'Mesh adaption',
      'AMR|adaptive refinement|grid adaption',
      'Splitting cells where the solution changes fast, using the solution itself as the guide.',
      'adapt',
    ],
    [
      'Mesh independence',
      'grid independence|grid convergence',
      'Reached when a finer mesh no longer moves the answer by an amount you care about.',
      'mesh-check',
    ],
    ['Mixture fraction', 'non-premixed variable', 'The share of the local mixture that came from the fuel stream.', 'species'],
    [
      'Moment coefficient',
      'Cm|pitching moment|torque coefficient',
      'A turning force divided by ½ρU² times an area and a length, about a center you choose.',
      'forces',
    ],
    ['Monitor', 'report definition|convergence monitor|probe history', 'A value followed while the run goes on.', 'reportdefs'],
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
    ['Phase change material', 'PCM|melting|solidification', 'A material used for the heat it stores by melting.', 'melt'],
    ['PISO', 'pressure implicit with splitting', 'Corrects pressure twice in each pass. Suits runs through time.', 'methods'],
    ['Porous jump', 'thin porous sheet|screen|perforated plate|baffle', 'A filter or screen so thin that it is treated as a step in pressure on one layer of cell faces.', 'devices'],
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
      'iso',
    ],
    [
      'Radiation',
      'thermal radiation|P-1|P1 model',
      'Heat sent as light. It starts to matter above a few hundred degrees, and sooner in still air.',
      'radiation',
    ],
    ['RANS', 'reynolds-averaged|time-averaged equations', 'Solving for the average flow and modeling all the turbulence.', 'models'],
    [
      'Rayleigh number',
      'Ra',
      'Buoyancy compared with friction and conduction. Below about 1,700 a layer heated from below stays still; near 10⁹ a warm wall\u2019s layer turns turbulent.',
      'general',
    ],
    ['Real gas', 'redlich-kwong|peng-robinson|cubic equation of state', 'A gas near the point of turning liquid, or at very high pressure, where the ideal gas law no longer fits.', 'material'],
    ['Realizable k-epsilon', 'realisable|RKE', 'A k-ε model whose constant adapts to the strain, so it does better in jets and swirls.', 'models'],
    ['Reattachment length', 'recirculation length|bubble length', 'The distance from where flow leaves a wall to where it rejoins it.', 'plots'],
    [
      'Reference Values',
      'reference area|reference velocity',
      'The speed, density, area and length used to turn forces into coefficients. They do not change the flow.',
      'ref',
    ],
    [
      'Residual',
      'residuals|scaled residual|imbalance',
      'How far an equation is from balancing, added up over all cells. Falling is good; low and flat is done.',
      'residuals',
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
      'The way face fluxes include the pressure difference between neighbors, which stops zigzag pressure.',
      'methods',
    ],
    [
      'Richardson extrapolation',
      'extrapolated value|zero grid spacing',
      'Uses the trend over several meshes to guess the answer on a perfect one.',
      'mesh-check',
    ],
    ['RNG k-epsilon', 'renormalisation group', 'A k-ε variant with an extra term for fast strain, better around curves.', 'models'],
    ['Roughness', 'wall roughness|sand grain|roughness height', 'How bumpy a wall is, given as the height of sand grains with the same friction.', 'bcs'],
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
    ['Spalart\u2013Allmaras model', 'SA model|one-equation model', 'A turbulence model with a single equation, made for wings.', 'viscous'],
    [
      'Species transport',
      'mass fraction|mixture|component',
      'Following each gas of a mixture as it is carried, spreads and perhaps reacts.',
      'species',
    ],
    [
      'Specific dissipation rate',
      'omega|turbulence frequency',
      'Dissipation divided by the energy of the eddies, written ω. High close to walls.',
      'contours',
    ],
    ['Spectrum', 'FFT|power spectrum|frequency content', 'How much of a wobbling signal sits at each frequency. A sharp peak is a steady beat.', 'signals'],
    ['Stagnation point', 'stagnation pressure point', 'Where the stream meets a body head-on and stops. Pressure is highest there.', 'contours'],
    ['Steady flow', 'steady state', 'Flow that no longer changes with time.', 'general'],
    [
      'STL file',
      'stereolithography|triangulated surface',
      'A part described by a skin of triangles. It has no units and no names, so check the scale.',
      'mesh',
    ],
    ['Strain rate', 'shear rate', 'How fast neighbouring bits of fluid slide past or pull away from each other.', 'contours'],
    ['Pathline', 'streamline|flow line', 'A line that follows the direction of the flow. In steady flow, fluid travels along it.', 'lines'],
    [
      'Strouhal number',
      'St|shedding frequency',
      'Shedding frequency times size over speed: fD/U. Near 0.2 for round bars at everyday speeds.',
      'signals',
    ],
    ['Structured mesh', 'mapped mesh|block mesh', 'Cells in regular rows and columns. Efficient, but only fits simple shapes.', 'mesh'],
    ['Subgrid model', 'SGS model|WALE|smagorinsky', 'Stands in for the eddies too small for the mesh in a large eddy run.', 'models'],
    ['Surface tension', 'capillary force', 'The pull that rounds off drops and bubbles. It matters at a few millimeters and below.', 'vof'],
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
    ['Tracer', 'passive scalar|dye|user-defined scalar', 'A marker carried by the flow without affecting it.', 'tracer'],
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
    ['Viscous heating', 'friction heating|viscous dissipation', 'Heat made by fluid rubbing on itself. Off until you switch it on under Models; the ideal gas law always includes it.', 'energy'],
    ['Viscous sublayer', 'laminar sublayer', 'The innermost skin of a turbulent wall layer, below y+ of about 5, where friction rules.', 'mesh'],
    ['Volume fraction', 'VOF|phase fraction|alpha', 'The share of a cell filled by one fluid when two are present.', 'vof'],
    ['Vortex shedding', 'karman vortex street|von karman', 'Swirls leaving a blunt body from one side, then the other, at a steady beat.', 'general'],
    ['Vorticity', 'spin|curl of velocity', 'How fast the fluid spins locally. In 2D, positive is counter-clockwise.', 'contours'],
    ['Wake', 'separated wake|velocity deficit', 'The slow, disturbed flow behind a body.', 'contours'],
    ['Wall function', 'wall treatment|log-law wall', 'A formula for the wall layer that spares you from meshing it.', 'models'],
    ['Wall shear stress', 'tau_w|wall friction|skin friction', 'Friction of the fluid on a wall, per square meter.', 'contours'],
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
        const v = JSON.parse(localStorage.getItem('millrace.guide.' + k));
        return v === null || v === undefined ? d : v;
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem('millrace.guide.' + k, JSON.stringify(v));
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
      mesh: 'Geometry and Mesh',
      cells: 'Cell Zone Conditions',
      bcs: 'Boundary Conditions',
      contours: 'Contours',
      vectors: 'Vectors',
      lines: 'Pathlines',
      planes: 'Plane',
      plots: 'Plots',
      reports: 'Reports',
      checks: 'Checks and Limits',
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
  // (a panel of settings with the same id comes first: 'particles' is both)
  const listed = id => (!panels().some(p => p.id === id) && pageEntries().includes(id) ? 'ext:' + id : id);
  function openEntry(t) {
    let { entry, path } = t;
    if (t.zone && !zones().includes(t.zone)) {
      say('This case has no boundary called \u201c' + t.zone + '\u201d, so here is the list.');
      entry = 'bcs';
      path = '';
    }
    if (has('select')) return void app.select(listed(entry), path ? { focus: path } : {});
    document.dispatchEvent(new CustomEvent('millrace:open', { detail: { entry, path } }));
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
  // the person kept the case that was open; said in place, not as an error
  class Kept extends Error {}
  const KEPT = 'Your case was kept, so nothing changed.';
  async function openExample(id) {
    if (!((MR.schema && MR.schema.examples) || []).some(x => x.id === id)) throw Error('That example is not in this version.');
    let built = false;
    const f = () => (built = true);
    app.on('mesh', f);
    try {
      await app.example(id);
    } finally {
      app.off('mesh', f);
    }
    if (!built) throw new Kept(KEPT);
  }
  // build a shape for a guided case; asks first when another case would go
  async function shape(a, template, params, extra) {
    const same = a.recipe && a.recipe.template === template;
    if (!same && a.leave && !(await a.leave('Building this shape replaces it.', 'Build'))) throw new Kept(KEPT);
    return a.mesh(template, params, extra);
  }
  // drag and lift reports for these walls, unless the case has them
  async function follows(a, wall) {
    for (const dir of ['drag', 'lift'])
      if (!(a.setup.monitors || []).some(m => m.kind === 'coef' && m.dir === dir && (m.zones || []).includes(wall))) await exec('monitor ' + dir + ' ' + wall);
  }
  const byId = id => document.getElementById(id);
  // menu actions, with the control a person would use as the fallback
  function act(id) {
    if (id === 'check') return exec('check-case');
    if (has('do')) return app.do(id);
    if (id === 'save' || id === 'undo') return exec(id);
    if (id === 'image') return exec('export image');
    const b = byId(id === 'script' ? 'b-script' : 'm-file');
    if (!b) return say('Look in the File menu.');
    // let the click that opened this finish first, or the menu would close again at once
    setTimeout(() => {
      b.click();
      const want = { examples: /examples/i, open: /read case/i }[id],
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
          .split(/\|(?![^[\]]*\]\])/) // not the bar inside a [[link|label]]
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
      tell((e && e.message) || String(e), !(e instanceof Kept));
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
    { id: 'start', title: START.title, text: 'From an example to a checked number, in five minutes' },
    { id: 'switch', title: 'If you know another flow package', text: 'What differs, what is included, what is not, and where everything is' },
    { id: 'cases', title: 'Guided cases', text: 'Seven problems, step by step, with the answers to expect' },
    { id: 'how', title: HOW.title, text: 'Solids, rotating zones, free surface, CAD, turbulence, residuals, trust, several cores' },
    { id: 'choose', title: CHOOSE.title, text: 'Dimensions, wall spacing, time step, domain, mesh' },
    { id: 'trouble', title: TROUBLE.title, text: 'Blow-ups, stalled runs, odd temperatures, lost mass' },
    { id: 'theory', title: THEORY.title, text: 'What is solved, how, and what is left out' },
    { id: 'words', title: 'Glossary', text: WORDS.length + ' terms in a sentence or two each' },
    { id: 'console', title: 'Console commands', text: 'Everything you can type' },
  ];
  // the most useful page for each settings panel: open('for/<panel>')
  const FOR = {
    mesh: 'choose/quality',
    adapt: 'choose/quality',
    cad: 'how/cad',
    general: 'choose/time',
    models: 'how/turbulence',
    viscous: 'how/turbulence',
    energy: 'how/solids',
    tracer: 'words/tracer',
    radiation: 'how/solids',
    vof: 'how/surface',
    species: 'words/species-transport',
    particles: 'words/discrete-phase',
    injections: 'words/discrete-phase',
    melt: 'words/phase-change-material',
    material: 'choose/regime',
    bcs: 'theory/boundaries',
    motion: 'words/dynamic-mesh',
    devices: 'words/porous-jump',
    ref: 'theory/reported',
    calculators: 'choose/yplus',
    methods: 'choose/order',
    controls: 'words/under-relaxation',
    monitors: 'how/residuals',
    residuals: 'how/residuals',
    reportdefs: 'how/residuals',
    init: 'words/initialization',
    run: 'how/residuals',
    parallel: 'how/parallel',
    graphics: 'theory/reported',
    meshview: 'choose/quality',
    contours: 'theory/reported',
    vectors: 'words/vorticity',
    lines: 'words/pathline',
    tracks: 'words/discrete-phase',
    surfaces: 'words/isosurface',
    planes: 'words/isosurface',
    iso: 'words/isosurface',
    line: 'theory/reported',
    point: 'theory/reported',
    plots: 'choose/grid',
    xyplot: 'choose/grid',
    resplot: 'how/residuals',
    reports: 'theory/reported',
    fluxes: 'theory/reported',
    forces: 'theory/reported',
    surfint: 'theory/reported',
    volint: 'theory/reported',
    signals: 'words/spectrum',
    checks: 'how/trust',
    report: 'how/trust',
    study: 'choose/grid',
    find: 'choose/grid',
    'mesh-check': 'choose/grid',
  };
  // parts that now have a short guide of their own; old links still find them
  const MOVED = { 'choose/model': 'how/turbulence', 'choose/converged': 'how/residuals' };
  // cell zones cover several subjects: help with the one this case uses
  const forCells = () =>
    Object.values((app && app.setup && app.setup.cells) || {}).some(z => z && +z.omega)
      ? 'how/rotating'
      : ((app && app.geo && app.geo.cellZones) || []).some(z => z.type === 'solid')
        ? 'how/solids'
        : 'theory/equations';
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
          s.label || (s.example ? 'Open it' : 'Set it for me'),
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
                  // an example can start by itself; then wait for that run
                  if (app.running) return new Promise(ok => { const f = () => (app.off('done', f), ok()); app.on('done', f); }); // prettier-ignore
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
      ...heading('Guided cases', 'Each one is 8 to 13 short steps. Do them by hand to learn, or let the buttons do the typing.'),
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

  /* ---------- for people who know another package ---------- */
  function switchPage() {
    const facts = [
      { id: 'differs', title: 'What will feel different', text: COMING.differs },
      { id: 'has', title: 'What is included', text: COMING.has },
      { id: 'lacks', title: 'What is not here', text: COMING.lacks },
    ];
    return [
      ...heading(
        'If you know another flow package',
        'The order of work is the one you know: mesh, models, materials, cell zones, boundary conditions, methods, initialize, calculate, results.',
      ),
      render('Most names are the usual ones too. Press **Ctrl K** and type the term you know, or type a command you know in the console.'),
      contents('switch', [...facts, ...SWITCH.map(([group]) => ({ id: slug(group), title: group + ': where things are' }))]),
      facts.map(p => part('switch', p)),
      SWITCH.map(([group, rows]) =>
        h(
          'section',
          { id: 'mg-switch-' + slug(group) },
          h('h3', {}, group + ': where things are'),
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

  /* ---------- short guides ---------- */
  const howList = () => [
    ...heading(HOW.title, HOW.lead),
    h(
      'ul.mg-cards',
      {},
      HOW.parts.map(p => h('li', {}, h('button', { type: 'button', onclick: () => open('how/' + p.id) }, h('b', {}, p.title), h('span', {}, p.learn)))),
    ),
  ];
  const howPage = p => [
    h(
      'p.mg-crumb',
      {},
      link('in', () => open('how'), HOW.title),
    ),
    ...heading(p.title, p.learn),
    h('div.mg-start', {}, render(p.text)),
  ];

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
      // what has a page of its own is here, whatever the list says
      own = [...panels(), ...(MR.pageExt || []).map(p => p.panel || {})].flatMap(p => [p.title || '', ...(p.alias || [])].map(flat)),
      real = new Set([...S.filter(e => !e.missing).flatMap(e => e.words), ...own]);
    return new Set(S.filter(e => e.missing && !e.words.some(w => real.has(w))).flatMap(e => e.words));
  }
  const absent = w => {
    if (w[4]) return false; // the idea is here, even if one kind of it is not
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
        '- Press **Tab** to complete a word and the **up arrow** to bring back earlier lines.\n- Names can be shortened as long as they stay clear: `boundary in U 5` finds `inlet`.\n- Words from other programs mostly work too: `iterate 200` or `solve/iterate 200`. A close guess is answered with the exact command.\n- Put quotes around names with spaces.\n- To run several lines at once, use [[do:script|File, Script]].',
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
        render('Paste this into File, Script. It builds a pipe, fills it with water and reports the pressure drop.'),
        h('pre', {}, SCRIPT),
        h('p', {}, copyButton(SCRIPT)),
      ),
    ];
  }
  const SCRIPT = [
    'new channel kind=pipe L=2 H=0.025 nx=80 ny=20',
    'material water',
    'set models.visc ke',
    'boundary inlet U 0.5',
    'calculate 300',
    'report area-average pressure on inlet',
    'plot x-velocity from 1.8,0 to 1.8,0.0249',
  ].join('\n');

  /* ---------- search inside the guide ---------- */
  let index = null;
  function buildIndex() {
    const L = [],
      add = (kind, title, text, to, more) =>
        L.push({ kind, title, text: plain(text), to, more: (more || '').toLowerCase(), t: title.toLowerCase(), b: plain(text).toLowerCase() });
    add('Page', START.title, START.lead + ' ' + START.text, 'start');
    add('Switching', 'What will feel different', COMING.differs, 'switch/differs', 'different surprises other package');
    add('Switching', 'What is included', COMING.has, 'switch/has', 'features capabilities included');
    add('Switching', 'What is not here', COMING.lacks, 'switch/lacks', 'missing limits not included');
    for (const p of HOW.parts) add('Page', p.title, p.learn + ' ' + p.text, 'how/' + p.id);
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
    if (to.startsWith('for/')) {
      to = to.slice(4).split(':')[0].replace(/^bc$/, 'bcs').replace(/^cell$/, 'cells');
      to = (to === 'cells' ? forCells() : FOR[to]) || 'home';
    }
    to = MOVED[to] || to;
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
    if (page === 'how') {
      const p = HOW.parts.find(p => p.id === at);
      return p ? howPage(p) : howList();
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
      if (at && page !== 'cases' && page !== 'how')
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
    // the way back is a courtesy, not part of a job: it leaves by itself, so it never stays in front of a field
    if (!keep.case) {
      const mine = card,
        go = () => card === mine && (mine.matches(':hover, :focus-within') ? setTimeout(go, 4000) : hideFollow());
      setTimeout(go, 15000);
    }
  }
  // sit just above the console, or above the phone's bottom bar
  function placeFollow() {
    if (!card) return;
    const top = ['console', 'phone'].map(byId).filter(e => e && e.offsetParent !== null).map(e => e.getBoundingClientRect().top).filter(y => y > innerHeight * 0.4);
    card.style.setProperty('--mg-bottom', (top.length ? Math.max(10, innerHeight - Math.min(...top) + 12) : 16) + 'px');
  }
  addEventListener('resize', placeFollow);

  /* ================================================================ look: the app's own color tokens */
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
    parts: { HOW, CHOOSE, TROUBLE, THEORY, COMING, SWITCH, START, REFS },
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
