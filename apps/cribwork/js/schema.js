/* Cribwork schema: every object a project can hold, its fields, defaults, units and the names people search for.
   The interface draws its settings pane from this. The solver reads the same field names. Change a field here and both sides follow.

   field: { k:key, label, t:type, q:quantity(for numbers), d:default, opts:[[value,label],...], show:(obj,ctx)=>bool, tip, load:true (value may be constant | {tab} | {fn}), min, max }
   types: num int bool opt vec(3 numbers) dirs(3 numbers or null = free) scope ref text table color
   scope value: null | { kind:'face'|'edge'|'vertex'|'body', items:[[partId, entityId],...] } | { kind:'named', id } | { kind:'all' }    (body items are [partId, 0]) */
(function () {
  'use strict';
  const TR = globalThis.TR, S = (TR.schema = {});
  const f = (k, label, t, d, o) => Object.assign({ k, label, t, d }, o || {});
  const scope = (allow, o) => f('scope', 'Applied to', 'scope', null, Object.assign({ allow }, o || {}));

  /* ================= analyses ================= */
  const nl = (d) => [
    f('steps', 'Load steps', 'int', 1, { min: 1, max: 50, tip: 'Tables can use time beyond 1 s when there is more than one step. Each step lasts 1 s unless you set end times.' }),
    f('endTimes', 'Step end times', 'table', null, { cols: [['End time', 'time']], show: (o) => o.steps > 1 }),
    f('large', 'Large deflection', 'bool', !!d, { aka: 'nlgeom geometric nonlinearity large displacement' }),
    f('autoSub', 'Automatic substeps', 'bool', true, { aka: 'auto time stepping' }),
    f('sub0', 'Starting substeps', 'int', 1, { min: 1 }),
    f('subMin', 'Fewest substeps', 'int', 1, { min: 1, show: (o) => o.autoSub }),
    f('subMax', 'Most substeps', 'int', 100, { min: 1, show: (o) => o.autoSub }),
    f('tolF', 'Force tolerance', 'num', 0.005, { q: 'percent', aka: 'convergence residual' }),
    f('tolU', 'Displacement tolerance', 'num', 0.01, { q: 'percent' }),
    f('maxIt', 'Most iterations per substep', 'int', 26, { min: 2 }),
    f('lineSearch', 'Line search', 'bool', true),
    f('stabil', 'Stabilization damping', 'num', 0, { tip: 'Small artificial damping for parts that would otherwise slide off or snap. 0 is off. The energy it absorbs is reported.' })
  ];
  const solverF = [
    f('solver', 'Equation solver', 'opt', 'auto', { opts: [['auto', 'Automatic'], ['direct', 'Direct (sparse)'], ['iterative', 'Iterative (PCG)'], ['gpu', 'Graphics card']], aka: 'sparse pcg gpu graphics card cuda' }),
    f('weak', 'Weak springs', 'opt', 'off', { opts: [['off', 'Off'], ['on', 'On'], ['auto', 'Only if the model can move freely']] }),
    f('inertiaRelief', 'Inertia relief', 'bool', false)
  ];
  const damp = [
    f('zeta', 'Damping ratio', 'num', 0.02, { q: 'percent' }),
    f('alpha', 'Mass damping (alpha)', 'num', 0, { aka: 'rayleigh' }),
    f('beta', 'Stiffness damping (beta)', 'num', 0, { aka: 'rayleigh' })
  ];
  const modesF = [
    f('nModes', 'Modes to find', 'int', 6, { min: 1, max: 200 }),
    f('fMin', 'Lowest frequency', 'num', 0, { q: 'freq' }),
    f('fMax', 'Highest frequency', 'num', 0, { q: 'freq', tip: '0 means no upper limit.' })
  ];
  S.analysis = {
    static: { label: 'Static structural', phys: 'struct', aka: 'static structural stress linear nonlinear', fields: [...nl(false), ...solverF], from: ['thermal', 'thermalT'] },
    modal: { label: 'Modal', phys: 'struct', aka: 'natural frequency eigenvalue mode shapes vibration', fields: [...modesF], from: ['static'], fromLabel: 'Prestress from' },
    harmonic: { label: 'Harmonic response', phys: 'struct', aka: 'frequency response sine sweep FRF', fields: [
      f('f0', 'From', 'num', 0, { q: 'freq' }), f('f1', 'To', 'num', 1000, { q: 'freq' }), f('nf', 'Frequencies', 'int', 60, { min: 1, max: 2000 }),
      f('spacing', 'Spacing', 'opt', 'lin', { opts: [['lin', 'Even'], ['log', 'Logarithmic'], ['cluster', 'Clustered around modes']] }),
      f('method', 'Method', 'opt', 'msup', { opts: [['msup', 'Mode superposition'], ['full', 'Full']] }),
      f('nModes', 'Modes to use', 'int', 12, { min: 1, max: 200, show: (o) => o.method !== 'full' }), ...damp], from: ['static'], fromLabel: 'Prestress from' },
    transient: { label: 'Transient structural', phys: 'struct', aka: 'time history dynamic impact flexible dynamic', fields: [
      f('tEnd', 'End time', 'num', 0.1, { q: 'time' }), f('dt', 'Time step', 'num', 0.001, { q: 'time' }), f('autoDt', 'Automatic time steps', 'bool', false),
      f('method', 'Method', 'opt', 'full', { opts: [['full', 'Full'], ['msup', 'Mode superposition']] }), f('nModes', 'Modes to use', 'int', 12, { show: (o) => o.method === 'msup' }),
      f('large', 'Large deflection', 'bool', false), f('numDamp', 'Numerical damping', 'num', 0.05, { tip: 'Hilber-Hughes-Taylor alpha, 0 to 0.33.' }),
      f('tolF', 'Force tolerance', 'num', 0.005, { q: 'percent' }), f('maxIt', 'Most iterations per step', 'int', 20),
      f('v0', 'Starting velocity', 'vec', [0, 0, 0], { q: 'velocity' }), f('outEvery', 'Keep every n-th step', 'int', 1, { min: 1 }), ...damp.slice(1)], from: ['static'], fromLabel: 'Start from' },
    explicit: { label: 'Explicit dynamics', phys: 'struct', aka: 'drop test crash impact LS-DYNA', fields: [
      f('tEnd', 'End time', 'num', 0.001, { q: 'time' }), f('safety', 'Time step safety factor', 'num', 0.8), f('massScale', 'Smallest time step (mass scaling)', 'num', 0, { q: 'time' }),
      f('v0', 'Starting velocity', 'vec', [0, 0, 0], { q: 'velocity' }), f('nOut', 'Results to keep', 'int', 40), f('visc', 'Bulk viscosity', 'num', 0.06),
      /* impact */ f('auto', 'Contact between all surfaces', 'bool', true, { aka: 'automatic single surface self contact' }), f('mu', 'Friction coefficient', 'num', 0.2, { min: 0 }), f('hexForm', 'Brick elements', 'opt', 'one', { opts: [['one', 'One point (fast)'], ['full', 'Eight points (slow)']], aka: 'reduced integration hourglass' }), f('nip', 'Points through a shell', 'int', 5, { min: 1, max: 5 })] },
    buckling: { label: 'Eigenvalue buckling', phys: 'struct', aka: 'linear buckling load multiplier stability', fields: [f('nModes', 'Modes to find', 'int', 3, { min: 1, max: 50 }), f('negative', 'Include reversed loads', 'bool', false)], from: ['static'], fromLabel: 'Load case from', needsFrom: true },
    spectrum: { label: 'Response spectrum', phys: 'struct', aka: 'shock seismic earthquake SRS', fields: [
      f('nModes', 'Modes to use', 'int', 12), f('combine', 'Combine modes by', 'opt', 'srss', { opts: [['srss', 'SRSS'], ['cqc', 'CQC'], ['abs', 'Absolute sum']] }), f('zeta', 'Damping ratio', 'num', 0.05, { q: 'percent' }), f('missing', 'Add missing mass', 'bool', false)] },
    random: { label: 'Random vibration', phys: 'struct', aka: 'PSD power spectral density', fields: [f('nModes', 'Modes to use', 'int', 12), f('zeta', 'Damping ratio', 'num', 0.02, { q: 'percent' })] },
    thermal: { label: 'Steady-state thermal', phys: 'heat', aka: 'heat transfer conduction temperature', fields: [f('t0', 'Starting temperature', 'num', 295.15, { q: 'temp' }), f('tol', 'Tolerance', 'num', 1e-4), f('maxIt', 'Most iterations', 'int', 50), solverF[0]] },
    thermalT: { label: 'Transient thermal', phys: 'heat', aka: 'heat up cool down time', fields: [
      f('t0', 'Starting temperature', 'num', 295.15, { q: 'temp' }), f('tEnd', 'End time', 'num', 100, { q: 'time' }), f('dt', 'First time step', 'num', 1, { q: 'time' }), f('autoDt', 'Automatic time steps', 'bool', true), f('dtMax', 'Longest time step', 'num', 10, { q: 'time', show: (o) => o.autoDt }), f('tol', 'Tolerance', 'num', 1e-4), f('maxIt', 'Most iterations per step', 'int', 20)], from: ['thermal'], fromLabel: 'Start from' },
    topo: { label: 'Topology optimization', phys: 'struct', aka: 'structural optimization lightweight generative', fields: [
      f('keep', 'Material to keep', 'num', 0.4, { q: 'percent' }), f('penal', 'Penalty', 'num', 3), f('rmin', 'Smallest member size', 'num', 0, { q: 'length', tip: '0 picks about 2.5 elements.' }), f('iters', 'Most iterations', 'int', 60),
      f('exclude', 'Keep solid next to', 'opt', 'bc', { opts: [['bc', 'Loads and supports'], ['none', 'Nothing']] }),
      f('sym', 'Symmetry plane', 'opt', 'none', { opts: [['none', 'None'], ['x', 'YZ through the center'], ['y', 'XZ through the center'], ['z', 'XY through the center']] })] }
  };

  /* ================= loads and supports ================= */
  const st = ['static', 'transient', 'harmonic', 'explicit', 'topo'], sup = ['static', 'modal', 'harmonic', 'transient', 'explicit', 'spectrum', 'random', 'topo'], heat = ['thermal', 'thermalT'];
  const F = (o) => Object.assign({ load: true }, o);
  const how = f('by', 'Set by', 'opt', 'vector', { opts: [['vector', 'Direction and size'], ['comp', 'Components']] });
  const vecF = (q, label) => [how,
    f('mag', label || 'Magnitude', 'num', 0, F({ q, show: (o) => o.by === 'vector' })), f('dir', 'Direction', 'vec', [0, 0, -1], { dir: true, show: (o) => o.by === 'vector' }),
    f('x', 'X', 'num', 0, F({ q, show: (o) => o.by === 'comp' })), f('y', 'Y', 'num', 0, F({ q, show: (o) => o.by === 'comp' })), f('z', 'Z', 'num', 0, F({ q, show: (o) => o.by === 'comp' }))];
  const csys = f('cs', 'Axes', 'ref', 'global', { of: 'coords' });
  const phase = f('phase', 'Phase angle', 'num', 0, { q: 'angle', show: (o, c) => c && c.type === 'harmonic' });
  const remote = [f('at', 'Remote point', 'vec', null, { q: 'length', point: true, tip: 'Empty uses the center of the selected geometry.' }), f('behave', 'Behavior', 'opt', 'deform', { opts: [['deform', 'Deformable'], ['rigid', 'Rigid']], aka: 'RBE3 RBE2' })];
  const free = (k, q) => f(k, k.slice(-1).toUpperCase(), 'num', null, F({ q, free: true })); // null = free
  S.load = {
    /* supports */
    fixed: { label: 'Fixed support', group: 'Supports', on: sup, aka: 'encastre clamp fix', fields: [scope('face edge vertex body')] },
    disp: { label: 'Displacement', group: 'Supports', on: sup, aka: 'enforced prescribed displacement roller', fields: [scope('face edge vertex body'), csys, free('ux', 'length'), free('uy', 'length'), free('uz', 'length')] },
    remoteDisp: { label: 'Remote displacement', group: 'Supports', on: sup, fields: [scope('face edge vertex'), ...remote, csys, free('ux', 'length'), free('uy', 'length'), free('uz', 'length'), free('rx', 'angle'), free('ry', 'angle'), free('rz', 'angle')] },
    frictionless: { label: 'Frictionless support', group: 'Supports', on: sup, aka: 'symmetry normal roller', fields: [scope('face edge')] },
    compOnly: { label: 'Compression only support', group: 'Supports', on: ['static'], fields: [scope('face'), f('stiff', 'Stiffness factor', 'num', 1)] },
    cylSup: { label: 'Cylindrical support', group: 'Supports', on: sup, aka: 'pin bearing hinge', fields: [scope('face'), f('radial', 'Radial', 'opt', 'fixed', { opts: [['fixed', 'Fixed'], ['free', 'Free']] }), f('axial', 'Axial', 'opt', 'fixed', { opts: [['fixed', 'Fixed'], ['free', 'Free']] }), f('tangential', 'Tangential', 'opt', 'free', { opts: [['fixed', 'Fixed'], ['free', 'Free']] })] },
    elasticSup: { label: 'Elastic support', group: 'Supports', on: sup, aka: 'foundation winkler', fields: [scope('face edge'), f('k', 'Foundation stiffness', 'num', 1e9, { q: 'foundation' })] },
    simpleSup: { label: 'Simply supported', group: 'Supports', on: sup, fields: [scope('edge vertex')] },
    fixedRot: { label: 'Fixed rotation', group: 'Supports', on: sup, fields: [scope('edge vertex face'), f('rx', 'X', 'bool', true), f('ry', 'Y', 'bool', true), f('rz', 'Z', 'bool', true)] },
    /* loads */
    force: { label: 'Force', group: 'Loads', on: st, fields: [scope('face edge vertex body'), csys, ...vecF('force'), phase] },
    pressure: { label: 'Pressure', group: 'Loads', on: st, fields: [scope('face edge'), f('p', 'Pressure', 'num', 0, F({ q: 'pressure', tip: 'Positive pushes into the surface.' })), f('dirBy', 'Direction', 'opt', 'normal', { opts: [['normal', 'Normal to the surface'], ['vector', 'Along a vector']] }), f('dir', 'Vector', 'vec', [0, 0, -1], { dir: true, show: (o) => o.dirBy === 'vector' }), phase] },
    hydro: { label: 'Hydrostatic pressure', group: 'Loads', on: ['static'], fields: [scope('face'), f('rho', 'Fluid density', 'num', 1000, { q: 'density' }), f('g', 'Acceleration', 'num', 9.80665, { q: 'accel' }), f('surf', 'Point on the free surface', 'vec', [0, 0, 0], { q: 'length', point: true }), f('dir', 'Down direction', 'vec', [0, 0, -1], { dir: true })] },
    linePressure: { label: 'Line pressure', group: 'Loads', on: st, fields: [scope('edge'), csys, ...vecF('linePressure'), phase] },
    remoteForce: { label: 'Remote force', group: 'Loads', on: st, fields: [scope('face edge vertex'), ...remote, csys, ...vecF('force'), phase] },
    bearing: { label: 'Bearing load', group: 'Loads', on: ['static', 'harmonic', 'topo'], fields: [scope('face'), csys, ...vecF('force'), phase] },
    moment: { label: 'Moment', group: 'Loads', on: st, aka: 'torque couple', fields: [scope('face edge vertex body'), csys, ...vecF('moment'), f('behave', 'Behavior', 'opt', 'deform', { opts: [['deform', 'Deformable'], ['rigid', 'Rigid']] }), phase] },
    bolt: { label: 'Bolt pretension', group: 'Loads', on: ['static'], aka: 'preload bolt load', fields: [scope('face body', { tip: 'Pick the bolt shank face, or the bolt body and an axis.' }), f('define', 'Define by', 'opt', 'load', { opts: [['load', 'Preload'], ['adjust', 'Adjustment'], ['torque', 'Tightening torque']] }), f('F', 'Preload', 'num', 0, { q: 'force', show: (o) => o.define === 'load' }), f('adj', 'Adjustment', 'num', 0, { q: 'length', show: (o) => o.define === 'adjust' }), f('torque', 'Torque', 'num', 0, { q: 'moment', show: (o) => o.define === 'torque' }), f('nut', 'Nut factor K', 'num', 0.2, { show: (o) => o.define === 'torque' }), f('dia', 'Nominal diameter', 'num', 0.01, { q: 'length', show: (o) => o.define === 'torque' }), f('axis', 'Axis (body picks only)', 'vec', null, { dir: true }), f('lock', 'Lock after first step', 'bool', true)] },
    gravity: { label: 'Standard gravity', group: 'Inertia', on: st, aka: 'self weight', fields: [f('dir', 'Direction', 'vec', [0, 0, -1], { dir: true })] },
    accel: { label: 'Acceleration', group: 'Inertia', on: st, aka: 'g-load inertial', fields: [csys, ...vecF('accel'), phase] },
    rotvel: { label: 'Rotational velocity', group: 'Inertia', on: ['static', 'transient'], aka: 'spin centrifugal rpm', fields: [f('scope', 'Applied to', 'scope', { kind: 'all' }, { allow: 'body' }), f('w', 'Speed', 'num', 0, F({ q: 'rotvel' })), f('o', 'Point on the axis', 'vec', [0, 0, 0], { q: 'length', point: true }), f('dir', 'Axis direction', 'vec', [0, 0, 1], { dir: true })] },
    rotacc: { label: 'Rotational acceleration', group: 'Inertia', on: ['static', 'transient'], fields: [f('scope', 'Applied to', 'scope', { kind: 'all' }, { allow: 'body' }), f('a', 'rad/s²', 'num', 0, F({})), f('o', 'Point on the axis', 'vec', [0, 0, 0], { q: 'length', point: true }), f('dir', 'Axis direction', 'vec', [0, 0, 1], { dir: true })] },
    tempLoad: { label: 'Thermal condition', group: 'Loads', on: ['static', 'transient'], aka: 'body temperature thermal expansion', fields: [f('scope', 'Applied to', 'scope', { kind: 'all' }, { allow: 'body' }), f('T', 'Temperature', 'num', 295.15, F({ q: 'temp' }))] },
    baseExc: { label: 'Base excitation', group: 'Loads', on: ['harmonic', 'transient'], aka: 'base motion shaker', fields: [f('dir', 'Direction', 'vec', [0, 0, 1], { dir: true }), f('a', 'Acceleration', 'num', 9.80665, F({ q: 'accel' })), phase] },
    spectrumIn: { label: 'Spectrum input', group: 'Loads', on: ['spectrum'], aka: 'RS acceleration displacement', fields: [f('dir', 'Direction', 'vec', [0, 0, 1], { dir: true }), f('vals', 'Values are', 'opt', 'accel', { opts: [['accel', 'Acceleration'], ['vel', 'Velocity'], ['disp', 'Displacement']] }), f('tab', 'Spectrum', 'table', [[1, 9.80665], [10, 29.41995], [100, 9.80665]], { cols: [['Frequency', 'freq'], ['Value', 'accel']] }), f('scale', 'Scale factor', 'num', 1)] },
    psdIn: { label: 'PSD base excitation', group: 'Loads', on: ['random'], aka: 'PSD G acceleration', fields: [f('dir', 'Direction', 'vec', [0, 0, 1], { dir: true }), f('tab', 'Acceleration PSD', 'table', [[20, 0.01], [80, 0.04], [350, 0.04], [2000, 0.007]], { cols: [['Frequency', 'freq'], ['Level', 'psdG']], tip: 'Straight lines on log-log axes between rows.' })] },
    /* impact */
    initVel: { label: 'Starting velocity', group: 'Impact', on: ['explicit'], aka: 'initial velocity drop speed', fields: [scope('body'), ...vecF('velocity', 'Speed').map((x) => (x.load ? Object.assign({}, x, { load: false }) : x)), f('w', 'Spin', 'num', 0, { q: 'rotvel' }), f('axis', 'Spin axis', 'vec', [0, 0, 1], { dir: true, show: (o) => o.w !== 0 })] },
    rigidWall: { label: 'Rigid wall', group: 'Impact', on: ['explicit'], aka: 'floor ground barrier rigidwall planar', fields: [f('p', 'Point on the wall', 'vec', [0, 0, 0], { q: 'length', point: true }), f('dir', 'Faces toward', 'vec', [0, 0, 1], { dir: true }), f('mu', 'Friction coefficient', 'num', 0.2, { min: 0 }), f('size', 'Radius', 'num', 0, { q: 'length', tip: '0 is endless.' }),
      f('motion', 'Motion', 'opt', 'still', { opts: [['still', 'Stands still'], ['speed', 'Driven at a speed'], ['mass', 'Moving mass']] }), f('v', 'Speed the way it faces', 'num', 0, F({ q: 'velocity', show: (o) => o.motion !== 'still' })), f('m', 'Mass', 'num', 10, { q: 'mass', show: (o) => o.motion === 'mass' })] },
    /* thermal */
    temp: { label: 'Temperature', group: 'Thermal', on: heat, fields: [scope('face edge vertex body'), f('T', 'Temperature', 'num', 373.15, F({ q: 'temp' }))] },
    convection: { label: 'Convection', group: 'Thermal', on: heat, aka: 'film coefficient', fields: [scope('face edge'), f('h', 'Film coefficient', 'num', 10, F({ q: 'filmCoef' })), f('T', 'Ambient temperature', 'num', 295.15, F({ q: 'temp' }))] },
    radiation: { label: 'Radiation', group: 'Thermal', on: heat, fields: [scope('face edge'), f('eps', 'Emissivity', 'num', 0.8, { min: 0, max: 1 }), f('T', 'Ambient temperature', 'num', 295.15, F({ q: 'temp' }))] },
    heatFlux: { label: 'Heat flux', group: 'Thermal', on: heat, fields: [scope('face edge'), f('q', 'Heat flux', 'num', 0, F({ q: 'heatFlux' }))] },
    heatFlow: { label: 'Heat flow', group: 'Thermal', on: heat, fields: [scope('face edge vertex body'), f('Q', 'Heat flow', 'num', 0, F({ q: 'heatFlow' }))] },
    heatGen: { label: 'Internal heat generation', group: 'Thermal', on: heat, fields: [scope('body'), f('g', 'Heat per volume', 'num', 0, F({ q: 'heatGen' }))] },
    insulated: { label: 'Perfectly insulated', group: 'Thermal', on: heat, aka: 'adiabatic', fields: [scope('face')] }
  };

  /* ================= connections ================= */
  const side = (k, label) => f(k, label, 'scope', null, { allow: 'face edge vertex' });
  S.connection = {
    contact: { label: 'Contact', fields: [side('a', 'Contact side'), side('b', 'Target side'),
      f('type', 'Type', 'opt', 'bonded', { opts: [['bonded', 'Bonded'], ['nosep', 'No separation'], ['frictionless', 'Frictionless'], ['rough', 'Rough'], ['frictional', 'Frictional']], aka: 'glued tied slip' }),
      f('mu', 'Friction coefficient', 'num', 0.2, { min: 0, show: (o) => o.type === 'frictional' }),
      f('form', 'Formulation', 'opt', 'auto', { opts: [['auto', 'Automatic'], ['auglag', 'Augmented Lagrange'], ['penalty', 'Pure penalty'], ['mpc', 'MPC (bonded)']] }),
      f('kn', 'Normal stiffness factor', 'num', 1, { min: 1e-4 }), f('pinball', 'Pinball radius', 'num', 0, { q: 'length', tip: '0 picks it from the element size.' }),
      f('offset', 'Interface treatment', 'opt', 'asis', { opts: [['asis', 'As modeled'], ['touch', 'Adjust to touch'], ['offset', 'Add an offset']] }), f('offBy', 'Offset (positive overlaps)', 'num', 0, { q: 'length', show: (o) => o.offset === 'offset', aka: 'interference shrink press fit' }),
      f('tcc', 'Thermal conductance', 'num', 0, { q: 'filmCoef', tip: '0 means near-perfect conduction.' })] },
    joint: { label: 'Joint', fields: [side('a', 'Reference side'), side('b', 'Moving side'), f('ground', 'Reference is ground', 'bool', false), f('type', 'Type', 'opt', 'revolute', { opts: [['fixed', 'Fixed'], ['revolute', 'Revolute'], ['cylindrical', 'Cylindrical'], ['translational', 'Translational'], ['spherical', 'Spherical'], ['planar', 'Planar'], ['universal', 'Universal']], aka: 'hinge pin slider ball' }), f('axis', 'Axis', 'vec', null, { dir: true, tip: 'Empty uses the axis of the first cylindrical face.' }), f('behave', 'Behavior', 'opt', 'rigid', { opts: [['rigid', 'Rigid'], ['deform', 'Deformable']] })] },
    spring: { label: 'Spring', fields: [side('a', 'First end'), side('b', 'Second end'), f('ground', 'First end is ground', 'bool', false), f('gp', 'Ground point', 'vec', [0, 0, 0], { q: 'length', point: true, show: (o) => o.ground }), f('k', 'Stiffness', 'num', 1e6, { q: 'stiffness' }), f('c', 'Damping (N·s/m)', 'num', 0), f('preload', 'Preload', 'num', 0, { q: 'force' }), f('works', 'Works in', 'opt', 'both', { opts: [['both', 'Tension and compression'], ['tension', 'Tension only'], ['compression', 'Compression only']] })] },
    beamConn: { label: 'Beam connection', aka: 'bolt simplified', fields: [side('a', 'First end'), side('b', 'Second end'), f('r', 'Radius', 'num', 0.005, { q: 'length' }), f('mat', 'Material', 'ref', 'steel', { of: 'materials' })] },
    pointMass: { label: 'Point mass', aka: 'lumped mass', fields: [f('a', 'Attached to', 'scope', null, { allow: 'face edge vertex' }), f('m', 'Mass', 'num', 1, { q: 'mass' }), ...remote, f('Ix', 'Inertia X (kg·m²)', 'num', 0), f('Iy', 'Inertia Y (kg·m²)', 'num', 0), f('Iz', 'Inertia Z (kg·m²)', 'num', 0)] }
  };

  /* ================= mesh ================= */
  S.mesh = { fields: [
    f('size', 'Element size', 'num', 0, { q: 'length', tip: '0 picks one from the size of the part.' }),
    f('order', 'Element order', 'opt', 'quadratic', { opts: [['quadratic', 'Quadratic (recommended)'], ['linear', 'Linear']], aka: 'midside nodes' }),
    f('method', 'Solid method', 'opt', 'auto', { opts: [['auto', 'Automatic'], ['tet', 'Tetrahedra'], ['hex', 'Hexahedra where possible']] }),
    f('capture', 'Refine curved faces', 'bool', true), f('angle', 'Curvature angle', 'num', Math.PI / 6, { q: 'angle', show: (o) => o.capture }), f('minSize', 'Smallest size', 'num', 0, { q: 'length' }), f('growth', 'Growth rate', 'num', 1.6, { min: 1.05, max: 4 })] };
  S.meshLocal = {
    size: { label: 'Sizing', fields: [scope('body face edge vertex'), f('how', 'Set by', 'opt', 'size', { opts: [['size', 'Element size'], ['div', 'Number of divisions'], ['sphere', 'Sphere of influence']] }), f('size', 'Element size', 'num', 0.002, { q: 'length', show: (o) => o.how !== 'div' }), f('div', 'Divisions', 'int', 10, { min: 1, show: (o) => o.how === 'div' }), f('c', 'Sphere center', 'vec', [0, 0, 0], { q: 'length', point: true, show: (o) => o.how === 'sphere' }), f('r', 'Sphere radius', 'num', 0.01, { q: 'length', show: (o) => o.how === 'sphere' })] },
    method: { label: 'Method', fields: [scope('body'), f('method', 'Method', 'opt', 'hex', { opts: [['tet', 'Tetrahedra'], ['hex', 'Hexahedra (sweep)'], ['auto', 'Automatic']] })] },
    refine: { label: 'Refinement', fields: [scope('face edge vertex'), f('level', 'Level', 'int', 1, { min: 1, max: 3 })] },
    contactSize: { label: 'Contact sizing', fields: [f('contact', 'Contact', 'ref', null, { of: 'connections' }), f('size', 'Element size', 'num', 0.002, { q: 'length' })] }
  };

  /* ================= results ================= */
  const all = ['static', 'modal', 'harmonic', 'transient', 'explicit', 'buckling', 'spectrum', 'random', 'topo'], stressy = ['static', 'harmonic', 'transient', 'explicit', 'spectrum', 'random', 'modal', 'buckling'];
  const rs = f('scope', 'Shown on', 'scope', { kind: 'all' }, { allow: 'body face edge vertex' });
  const at = f('set', 'Display at', 'opt', 'last', { opts: 'sets', tip: 'A time, frequency or mode from the solved list, or the largest over all of them.' });
  const comp = (o) => f('comp', 'Component', 'opt', o[0][0], { opts: o });
  const axes3 = [['x', 'X'], ['y', 'Y'], ['z', 'Z']], shear = [['xy', 'XY'], ['yz', 'YZ'], ['xz', 'XZ']];
  const avg = f('avg', 'Values at nodes', 'opt', 'avg', { opts: [['avg', 'Averaged'], ['raw', 'Unaveraged'], ['elem', 'Element mean']] });
  S.result = {
    /* field: the name passed to TR.post.field */
    deform: { label: 'Total deformation', group: 'Deformation', on: all, q: 'length', field: () => 'u.sum', aka: 'displacement usum mode shape', fields: [rs, at] },
    deformDir: { label: 'Directional deformation', group: 'Deformation', on: all, q: 'length', field: (o) => 'u.' + o.comp, fields: [rs, comp(axes3), f('cs', 'Axes', 'ref', 'global', { of: 'coords' }), at] },
    velocity: { label: 'Velocity', group: 'Deformation', on: ['transient', 'explicit', 'harmonic', 'random'], q: 'velocity', field: () => 'v.sum', fields: [rs, at] },
    acceleration: { label: 'Acceleration', group: 'Deformation', on: ['transient', 'explicit', 'harmonic', 'random'], q: 'accel', field: () => 'a.sum', fields: [rs, at] },
    vonMises: { label: 'Equivalent stress', group: 'Stress', on: stressy, q: 'stress', field: () => 's.vm', aka: 'von mises seqv', fields: [rs, avg, at] },
    principal: { label: 'Principal stress', group: 'Stress', on: stressy, q: 'stress', field: (o) => 's.' + o.comp, aka: 'maximum minimum middle', fields: [rs, comp([['1', 'Maximum'], ['2', 'Middle'], ['3', 'Minimum']]), avg, at] },
    intensity: { label: 'Stress intensity', group: 'Stress', on: stressy, q: 'stress', field: () => 's.int', aka: 'tresca', fields: [rs, avg, at] },
    maxShear: { label: 'Maximum shear stress', group: 'Stress', on: stressy, q: 'stress', field: () => 's.shear', fields: [rs, avg, at] },
    normalStress: { label: 'Normal stress', group: 'Stress', on: stressy, q: 'stress', field: (o) => 's.' + o.comp + o.comp, fields: [rs, comp(axes3), f('cs', 'Axes', 'ref', 'global', { of: 'coords' }), avg, at] },
    shearStress: { label: 'Shear stress', group: 'Stress', on: stressy, q: 'stress', field: (o) => 's.' + o.comp, fields: [rs, comp(shear), f('cs', 'Axes', 'ref', 'global', { of: 'coords' }), avg, at] },
    vectorPrin: { label: 'Vector principal stress', group: 'Stress', on: stressy, q: 'stress', field: () => 's.vec', vector: true, fields: [rs, at] },
    eqStrain: { label: 'Equivalent strain', group: 'Strain', on: stressy, q: 'strain', field: () => 'e.vm', fields: [rs, avg, at] },
    prinStrain: { label: 'Principal strain', group: 'Strain', on: stressy, q: 'strain', field: (o) => 'e.' + o.comp, fields: [rs, comp([['1', 'Maximum'], ['2', 'Middle'], ['3', 'Minimum']]), avg, at] },
    normalStrain: { label: 'Normal strain', group: 'Strain', on: stressy, q: 'strain', field: (o) => 'e.' + o.comp + o.comp, fields: [rs, comp(axes3), avg, at] },
    shearStrain: { label: 'Shear strain', group: 'Strain', on: stressy, q: 'strain', field: (o) => 'e.' + o.comp, fields: [rs, comp(shear), avg, at] },
    plasticStrain: { label: 'Equivalent plastic strain', group: 'Strain', on: ['static', 'transient', 'explicit'], q: 'strain', field: () => 'ep.eq', aka: 'epeq', fields: [rs, avg, at] },
    thermalStrain: { label: 'Thermal strain', group: 'Strain', on: ['static', 'transient'], q: 'strain', field: () => 'eth', fields: [rs, at] },
    energy: { label: 'Strain energy', group: 'Energy', on: stressy, q: 'energyDensity', field: () => 'w', fields: [rs, at] },
    error: { label: 'Structural error', group: 'Energy', on: ['static'], q: 'energy', field: () => 'err', aka: 'mesh convergence', fields: [rs, at] },
    safety: { label: 'Safety factor', group: 'Stress tool', on: ['static', 'transient'], q: 'none', aka: 'factor of safety margin', field: (o) => 'sf.' + o.theory + '.' + o.against, low: true, fields: [rs, f('theory', 'Theory', 'opt', 'vm', { opts: [['vm', 'Maximum equivalent stress'], ['tresca', 'Maximum shear stress'], ['mohr', 'Mohr-Coulomb'], ['max', 'Maximum tensile stress']] }), f('against', 'Compare with', 'opt', 'yield', { opts: [['yield', 'Yield strength'], ['ult', 'Ultimate strength']] }), at] },
    fatigue: { label: 'Fatigue', group: 'Fatigue tool', on: ['static', 'transient'], q: 'cycles', aka: 'life damage S-N strain life goodman', field: (o) => 'fat.' + o.show, low: true, fields: [rs,
      f('show', 'Show', 'opt', 'life', { opts: [['life', 'Life'], ['damage', 'Damage'], ['safety', 'Safety factor'], ['biax', 'Biaxiality'], ['alt', 'Equivalent alternating stress']] }),
      f('method', 'Method', 'opt', 'sn', { opts: [['sn', 'Stress life'], ['en', 'Strain life']] }), f('loading', 'Loading', 'opt', 'rev', { opts: [['rev', 'Fully reversed'], ['zero', 'Zero to peak'], ['ratio', 'Ratio'], ['hist', 'Load history']] }), f('R', 'Load ratio', 'num', -1, { show: (o) => o.loading === 'ratio' }), f('hist', 'Load history (scale factors)', 'table', [[1], [-0.6], [0.8], [-1], [1]], { cols: [['Scale', 'none']], show: (o) => o.loading === 'hist' }),
      f('mean', 'Mean stress correction', 'opt', 'goodman', { opts: [['none', 'None'], ['goodman', 'Goodman'], ['soderberg', 'Soderberg'], ['gerber', 'Gerber'], ['swt', 'SWT (strain life)'], ['morrow', 'Morrow (strain life)']] }), f('comp', 'Stress used', 'opt', 'svm', { opts: [['svm', 'Signed equivalent'], ['vm', 'Equivalent'], ['1', 'Maximum principal']] }), f('kf', 'Strength factor Kf', 'num', 1, { min: 0.01, max: 1 }), f('scale', 'Load scale', 'num', 1), f('design', 'Design life', 'num', 1e9, { q: 'cycles' }), at] },
    contactTool: { label: 'Contact results', group: 'Contact', on: ['static', 'transient'], q: 'pressure', field: (o) => 'c.' + o.show, aka: 'contact pressure gap status', fields: [f('contact', 'Contact', 'ref', 'all', { of: 'connections' }), f('show', 'Show', 'opt', 'pressure', { opts: [['pressure', 'Pressure'], ['status', 'Status'], ['gap', 'Gap'], ['penetration', 'Penetration'], ['friction', 'Friction stress'], ['slide', 'Sliding distance']] }), at] },
    density: { label: 'Material layout', group: 'Optimization', on: ['topo'], q: 'none', field: () => 'rho', fields: [f('cut', 'Keep above', 'num', 0.5, { min: 0.05, max: 0.95 }), at] },
    beamForces: { label: 'Beam and shell forces', group: 'Beams and shells', on: ['static', 'transient'], q: 'force', field: (o) => 'b.' + o.show, aka: 'axial bending moment shear diagram', fields: [f('show', 'Show', 'opt', 'axial', { opts: [['axial', 'Axial force'], ['shearY', 'Shear Y'], ['shearZ', 'Shear Z'], ['torsion', 'Torsion'], ['momentY', 'Bending moment Y'], ['momentZ', 'Bending moment Z'], ['combined', 'Combined stress']] }), at] },
    /* heat */
    temperature: { label: 'Temperature', group: 'Thermal', on: ['thermal', 'thermalT'], q: 'temp', field: () => 'T', fields: [rs, at] },
    heatFluxR: { label: 'Total heat flux', group: 'Thermal', on: ['thermal', 'thermalT'], q: 'heatFlux', field: () => 'q.sum', fields: [rs, at] },
    heatFluxDir: { label: 'Directional heat flux', group: 'Thermal', on: ['thermal', 'thermalT'], q: 'heatFlux', field: (o) => 'q.' + o.comp, fields: [rs, comp(axes3), at] },
    /* numbers and charts */
    reaction: { label: 'Force reaction', group: 'Probes', probe: true, on: ['static', 'transient', 'harmonic'], q: 'force', aka: 'support reaction', fields: [f('load', 'Support', 'ref', null, { of: 'loads' }), at] },
    momentR: { label: 'Moment reaction', group: 'Probes', probe: true, on: ['static', 'transient', 'harmonic'], q: 'moment', fields: [f('load', 'Support', 'ref', null, { of: 'loads' }), at] },
    heatReaction: { label: 'Heat flow reaction', group: 'Probes', probe: true, on: ['thermal', 'thermalT'], q: 'heatFlow', fields: [f('load', 'Boundary', 'ref', null, { of: 'loads' }), at] },
    probe: { label: 'Point probe', group: 'Probes', probe: true, on: ['static', 'modal', 'harmonic', 'transient', 'explicit', 'buckling', 'spectrum', 'random', 'thermal', 'thermalT'], q: 'none', fields: [f('p', 'Location', 'vec', [0, 0, 0], { q: 'length', point: true }), f('field', 'Value', 'opt', 'u.sum', { opts: 'fields' }), at] },
    freqResp: { label: 'Frequency response', group: 'Charts', chart: true, on: ['harmonic', 'random'], q: 'length', aka: 'bode FRF RPSD', fields: [scope('face edge vertex'), f('field', 'Value', 'opt', 'u', { opts: [['u', 'Displacement'], ['v', 'Velocity'], ['a', 'Acceleration'], ['s', 'Equivalent stress']] }), comp(axes3), f('stat', 'Over the selection', 'opt', 'avg', { opts: [['avg', 'Average'], ['max', 'Maximum']] })] },
    history: { label: 'Time history', group: 'Charts', chart: true, on: ['static', 'transient', 'explicit', 'thermalT'], q: 'none', fields: [scope('body face edge vertex'), f('field', 'Value', 'opt', 'u.sum', { opts: 'fields' }), f('stat', 'Over the selection', 'opt', 'max', { opts: [['avg', 'Average'], ['max', 'Maximum'], ['min', 'Minimum']] })] },
    path: { label: 'Path plot', group: 'Charts', chart: true, on: ['static', 'transient', 'modal', 'buckling', 'thermal', 'thermalT'], q: 'none', aka: 'stress linearization construction geometry', fields: [f('a', 'Start', 'vec', [0, 0, 0], { q: 'length', point: true }), f('b', 'End', 'vec', [0, 0, 0.01], { q: 'length', point: true }), f('n', 'Points', 'int', 49, { min: 2, max: 500 }), f('field', 'Value', 'opt', 's.vm', { opts: 'fields' }), f('linear', 'Linearize stress', 'bool', false, { tip: 'Splits the stress through a wall into membrane, bending and peak.' }), at] },
    custom: { label: 'User-defined result', group: 'Custom', on: ['static', 'modal', 'transient', 'thermal', 'thermalT'], q: 'none', field: (o) => '=' + o.expr, aka: 'UDR expression', fields: [rs, f('expr', 'Formula', 'text', 'sqrt(sx^2+3*sxy^2)', { tip: 'Uses ux uy uz sx sy sz sxy syz sxz s1 s2 s3 seqv ex ey ez T x y z.' }), at] }
  };
  /* what a probe, path or history can read, by physics */
  S.fields = {
    struct: [['u.sum', 'Total deformation', 'length'], ['u.x', 'Deformation X', 'length'], ['u.y', 'Deformation Y', 'length'], ['u.z', 'Deformation Z', 'length'], ['s.vm', 'Equivalent stress', 'stress'], ['s.1', 'Maximum principal stress', 'stress'], ['s.3', 'Minimum principal stress', 'stress'], ['s.xx', 'Normal stress X', 'stress'], ['s.yy', 'Normal stress Y', 'stress'], ['s.zz', 'Normal stress Z', 'stress'], ['s.xy', 'Shear stress XY', 'stress'], ['s.yz', 'Shear stress YZ', 'stress'], ['s.xz', 'Shear stress XZ', 'stress'], ['e.vm', 'Equivalent strain', 'strain'], ['ep.eq', 'Equivalent plastic strain', 'strain']],
    heat: [['T', 'Temperature', 'temp'], ['q.sum', 'Total heat flux', 'heatFlux'], ['q.x', 'Heat flux X', 'heatFlux'], ['q.y', 'Heat flux Y', 'heatFlux'], ['q.z', 'Heat flux Z', 'heatFlux']]
  };

  /* ================= materials =================
     Temperature dependence: E, nu, alpha, k, cp may each be a number or {tab:[[T(K), value],...]}.
     Models present are used by the solver in this order: hyper > plastic > ortho > isotropic. */
  S.material = { fields: [
    f('name', 'Name', 'text', 'New material'), f('rho', 'Density', 'num', 7850, { q: 'density' }),
    f('E', 'Young’s modulus', 'num', 2e11, { q: 'stress', tdep: true, group: 'Elastic' }), f('nu', 'Poisson’s ratio', 'num', 0.3, { min: -0.99, max: 0.4999, tdep: true, group: 'Elastic' }),
    f('alpha', 'Thermal expansion', 'num', 1.2e-5, { q: 'cte', tdep: true, group: 'Thermal' }), f('Tref', 'Zero-strain temperature', 'num', 295.15, { q: 'temp', group: 'Thermal' }), f('k', 'Thermal conductivity', 'num', 50, { q: 'conductivity', tdep: true, group: 'Thermal' }), f('cp', 'Specific heat', 'num', 460, { q: 'specificHeat', tdep: true, group: 'Thermal' }),
    f('Sy', 'Yield strength', 'num', 2.5e8, { q: 'stress', group: 'Strength' }), f('Syc', 'Compressive yield strength', 'num', 0, { q: 'stress', group: 'Strength', tip: '0 uses the tensile value.' }), f('Su', 'Ultimate strength', 'num', 4.6e8, { q: 'stress', group: 'Strength' }), f('Suc', 'Compressive ultimate strength', 'num', 0, { q: 'stress', group: 'Strength' }),
    f('ortho', 'Orthotropic elasticity', 'table', null, { cols: [['Ex', 'stress'], ['Ey', 'stress'], ['Ez', 'stress'], ['nuxy', 'none'], ['nuyz', 'none'], ['nuxz', 'none'], ['Gxy', 'stress'], ['Gyz', 'stress'], ['Gxz', 'stress']], one: true, group: 'Elastic' }),
    f('plastic', 'Plasticity', 'opt', 'none', { opts: [['none', 'None'], ['bilinear', 'Bilinear'], ['multi', 'Multilinear']], group: 'Plasticity', aka: 'BISO MISO BKIN MKIN' }), f('hard', 'Hardening', 'opt', 'iso', { opts: [['iso', 'Isotropic'], ['kin', 'Kinematic']], group: 'Plasticity', show: (o) => o.plastic !== 'none' }), f('Et', 'Tangent modulus', 'num', 1.45e9, { q: 'stress', group: 'Plasticity', show: (o) => o.plastic === 'bilinear' }), f('curve', 'Plastic strain and stress', 'table', null, { cols: [['Plastic strain', 'strain'], ['Stress', 'stress']], group: 'Plasticity', show: (o) => o.plastic === 'multi' }),
    f('hyper', 'Hyperelasticity', 'opt', 'none', { opts: [['none', 'None'], ['neo', 'Neo-Hookean'], ['mr2', 'Mooney-Rivlin, 2 term'], ['mr5', 'Mooney-Rivlin, 5 term'], ['yeoh', 'Yeoh, 3rd order'], ['ogden1', 'Ogden, 1st order']], group: 'Rubber' }), f('hc', 'Constants', 'table', null, { cols: [['Value', 'none']], group: 'Rubber', show: (o) => o.hyper !== 'none', tip: 'SI. Neo: mu. MR2: C10 C01. MR5: C10 C01 C20 C11 C02. Yeoh: C10 C20 C30. Ogden: mu1 alpha1.' }), f('d1', 'Incompressibility D1 (1/Pa)', 'num', 0, { group: 'Rubber', show: (o) => o.hyper !== 'none' }),
    f('sn', 'S-N curve', 'table', null, { cols: [['Cycles', 'cycles'], ['Alternating stress', 'stress']], group: 'Fatigue' }), f('snLog', 'S-N interpolation', 'opt', 'loglog', { opts: [['loglog', 'Log-log'], ['semilog', 'Semi-log'], ['linear', 'Linear']], group: 'Fatigue' }),
    f('en', 'Strain-life constants', 'table', null, { cols: [['Strength coefficient', 'stress'], ['Strength exponent', 'none'], ['Ductility coefficient', 'none'], ['Ductility exponent', 'none'], ['Cyclic strength', 'stress'], ['Cyclic hardening', 'none']], one: true, group: 'Fatigue' }),
    /* impact */
    f('rate', 'Speed effects', 'opt', 'none', { opts: [['none', 'None'], ['cs', 'Cowper-Symonds'], ['jc', 'Johnson-Cook']], group: 'Impact', aka: 'strain rate' }), f('csC', 'Cowper-Symonds C (1/s)', 'num', 40, { group: 'Impact', show: (o) => o.rate === 'cs' }), f('csP', 'Cowper-Symonds P', 'num', 5, { group: 'Impact', show: (o) => o.rate === 'cs' }),
    f('jc', 'Johnson-Cook strength', 'table', null, { cols: [['A', 'stress'], ['B', 'stress'], ['n', 'none'], ['C', 'none'], ['m', 'none'], ['Rate (1/s)', 'none'], ['Melting', 'temp']], one: true, group: 'Impact', show: (o) => o.rate === 'jc' }), f('jcD', 'Johnson-Cook damage', 'table', null, { cols: [['D1', 'none'], ['D2', 'none'], ['D3', 'none'], ['D4', 'none'], ['D5', 'none']], one: true, group: 'Impact', show: (o) => o.rate === 'jc' }),
    f('failStrain', 'Strain at failure', 'num', 0, { q: 'percent', group: 'Impact', tip: 'Elements that reach this plastic strain are removed. 0 never removes any.', aka: 'erosion' }), f('foam', 'Crushable foam', 'table', null, { cols: [['Crush', 'strain'], ['Stress', 'stress']], group: 'Impact', tip: 'Stress it takes to crush the foam by each amount.' }), f('foamCut', 'Foam tension limit', 'num', 0, { q: 'stress', group: 'Impact', show: (o) => !!o.foam }),
    f('zetaM', 'Material damping ratio', 'num', 0, { q: 'percent', group: 'Damping' }), f('color', 'Color', 'color', '#9aa5a8')] };

  /* ================= bodies, coordinate systems ================= */
  S.part = { fields: [f('name', 'Name', 'text', 'Part'), f('mat', 'Material', 'ref', 'steel', { of: 'materials' }), f('suppressed', 'Leave out', 'bool', false), f('Tref', 'Zero-strain temperature', 'num', null, { q: 'temp', tip: 'Empty uses the material’s.' }),
    f('thick', 'Thickness', 'num', 0.002, { q: 'length', show: (o, c) => c && c.kind === 'surface' }), f('shellOff', 'Offset', 'opt', 'mid', { opts: [['mid', 'Middle'], ['top', 'Top'], ['bot', 'Bottom']], show: (o, c) => c && c.kind === 'surface' }),
    f('flat', '2D behavior', 'opt', 'shell', { opts: [['shell', 'Shell in 3D'], ['pstress', 'Plane stress'], ['pstrain', 'Plane strain'], ['axi', 'Axisymmetric (about Y)']], show: (o, c) => c && c.kind === 'surface' }),
    f('sec', 'Section', 'opt', 'circ', { opts: [['circ', 'Solid round'], ['pipe', 'Pipe'], ['rect', 'Rectangle'], ['box', 'Hollow rectangle'], ['I', 'I-beam'], ['C', 'Channel'], ['L', 'Angle'], ['T', 'Tee'], ['user', 'By numbers']], show: (o, c) => c && c.kind === 'line' }),
    f('dims', 'Section sizes', 'table', [[0.01]], { cols: [['Size', 'length']], show: (o, c) => c && c.kind === 'line', tip: 'Round: radius. Pipe: outer radius, wall. Rectangle: width, height. Box: width, height, wall. I, C, T: width, height, web, flange. L: width, height, thickness. By numbers: A, Iyy, Izz, J in SI.' }), f('up', 'Section up direction', 'vec', [0, 0, 1], { dir: true, show: (o, c) => c && c.kind === 'line' }),
    f('stiffness', 'Stiffness', 'opt', 'flex', { opts: [['flex', 'Flexible'], ['rigid', 'Rigid']] })] };
  S.coord = { fields: [f('name', 'Name', 'text', 'Coordinate system'), f('type', 'Type', 'opt', 'cart', { opts: [['cart', 'Cartesian'], ['cyl', 'Cylindrical']] }), f('o', 'Origin', 'vec', [0, 0, 0], { q: 'length', point: true }), f('x', 'X axis', 'vec', [1, 0, 0], { dir: true }), f('z', 'Z axis', 'vec', [0, 0, 1], { dir: true })] };

  /* ================= built-in shapes (metres). kind: solid | surface | line ================= */
  const L = (k, label, d) => f(k, label, 'num', d, { q: 'length' });
  S.shape = {
    box: { label: 'Block', kind: 'solid', fields: [L('x', 'Length X', 0.1), L('y', 'Width Y', 0.02), L('z', 'Height Z', 0.01)] },
    cyl: { label: 'Cylinder', kind: 'solid', fields: [L('r', 'Radius', 0.01), L('h', 'Height', 0.05)] },
    tube: { label: 'Tube', kind: 'solid', fields: [L('ro', 'Outer radius', 0.02), L('ri', 'Inner radius', 0.015), L('h', 'Height', 0.06)] },
    sphere: { label: 'Sphere', kind: 'solid', fields: [L('r', 'Radius', 0.02), L('ri', 'Hollow radius', 0)] },
    cone: { label: 'Cone', kind: 'solid', fields: [L('r1', 'Bottom radius', 0.02), L('r2', 'Top radius', 0.01), L('h', 'Height', 0.04)] },
    plateHole: { label: 'Plate with hole', kind: 'solid', fields: [L('x', 'Length X', 0.2), L('y', 'Width Y', 0.1), L('z', 'Thickness Z', 0.01), L('r', 'Hole radius', 0.01)] },
    bracket: { label: 'L-bracket', kind: 'solid', fields: [L('a', 'Leg X', 0.06), L('b', 'Leg Z', 0.06), L('w', 'Width Y', 0.04), L('t', 'Thickness', 0.006), L('rf', 'Inside fillet', 0.006), L('rh', 'Bolt hole radius', 0.0045), f('nh', 'Holes per leg', 'int', 2, { min: 0, max: 2 })] },
    ibeam: { label: 'I-beam', kind: 'solid', fields: [L('l', 'Length X', 1), L('w', 'Flange width Y', 0.1), L('h', 'Height Z', 0.2), L('tw', 'Web', 0.0056), L('tf', 'Flange', 0.0085)] },
    channel: { label: 'Channel', kind: 'solid', fields: [L('l', 'Length X', 0.5), L('w', 'Flange width Y', 0.05), L('h', 'Height Z', 0.1), L('t', 'Thickness', 0.006)] },
    vessel: { label: 'Pressure vessel', kind: 'solid', fields: [L('r', 'Inner radius', 0.15), L('t', 'Wall', 0.01), L('h', 'Straight length', 0.4)] },
    bolt: { label: 'Hex bolt', kind: 'solid', fields: [L('d', 'Shank diameter', 0.01), L('l', 'Shank length', 0.04), L('af', 'Head across flats', 0.016), L('hh', 'Head height', 0.0064), f('nut', 'Add a nut', 'bool', true)] },
    flange: { label: 'Bolted flange', kind: 'solid', fields: [L('ro', 'Outer radius', 0.075), L('ri', 'Bore radius', 0.025), L('t', 'Thickness', 0.014), L('rc', 'Bolt circle radius', 0.055), L('rb', 'Bolt hole radius', 0.0055), f('n', 'Holes', 'int', 6, { min: 0, max: 24 })] },
    disk: { label: 'Rotor disk', kind: 'solid', fields: [L('ro', 'Outer radius', 0.15), L('ri', 'Bore radius', 0.025), L('t', 'Thickness', 0.02)] },
    fin: { label: 'Heat sink', kind: 'solid', fields: [L('x', 'Length X', 0.06), L('y', 'Width Y', 0.05), L('b', 'Base', 0.004), L('h', 'Fin height', 0.02), L('t', 'Fin thickness', 0.0015), f('n', 'Fins', 'int', 8, { min: 1, max: 40 })] },
    extrude: { label: 'Extruded profile', kind: 'solid', fields: [f('pts', 'Outline', 'table', [[0, 0], [0.05, 0], [0.05, 0.02], [0.02, 0.02], [0.02, 0.05], [0, 0.05]], { cols: [['X', 'length'], ['Y', 'length']] }), f('holes', 'Round holes', 'table', null, { cols: [['X', 'length'], ['Y', 'length'], ['Radius', 'length']] }), L('h', 'Height Z', 0.01)] },
    revolve: { label: 'Revolved profile', kind: 'solid', fields: [f('pts', 'Outline', 'table', [[0.02, 0], [0.05, 0], [0.05, 0.01], [0.03, 0.01], [0.03, 0.04], [0.02, 0.04]], { cols: [['Radius', 'length'], ['Z', 'length']] }), f('deg', 'Sweep', 'num', Math.PI * 2, { q: 'angle' })] },
    sheet: { label: 'Flat sheet', kind: 'surface', fields: [L('x', 'Length X', 0.2), L('y', 'Width Y', 0.1), L('r', 'Hole radius', 0)] },
    sheetProfile: { label: 'Flat profile', kind: 'surface', fields: [f('pts', 'Outline', 'table', [[0, 0], [0.1, 0], [0.1, 0.05], [0, 0.05]], { cols: [['X', 'length'], ['Y', 'length']] }), f('holes', 'Round holes', 'table', null, { cols: [['X', 'length'], ['Y', 'length'], ['Radius', 'length']] })] },
    shellCyl: { label: 'Thin cylinder', kind: 'surface', fields: [L('r', 'Radius', 0.1), L('h', 'Height', 0.3), f('deg', 'Sweep', 'num', Math.PI * 2, { q: 'angle' })] },
    beamLine: { label: 'Beam', kind: 'line', fields: [f('a', 'Start', 'vec', [0, 0, 0], { q: 'length' }), f('b', 'End', 'vec', [1, 0, 0], { q: 'length' })] },
    frame: { label: 'Frame', kind: 'line', fields: [f('nodes', 'Points', 'table', [[0, 0, 0], [0, 0, 3], [4, 0, 3], [4, 0, 0]], { cols: [['X', 'length'], ['Y', 'length'], ['Z', 'length']] }), f('members', 'Members (point numbers)', 'table', [[1, 2], [2, 3], [3, 4]], { cols: [['From', 'none'], ['To', 'none']] })] }
  };

  /* ================= new objects and a new project ================= */
  S.defaults = function (def) { const o = {}; for (const x of def.fields) if (x.d !== undefined) o[x.k] = x.d && typeof x.d === 'object' ? JSON.parse(JSON.stringify(x.d)) : x.d; return o; };
  S.make = function (group, type, over) { const def = S[group][type]; return Object.assign({ id: TR.uid(group[0]), type, name: def.label, off: false }, S.defaults(def), group === 'connection' ? { type: S.defaults(def).type } : {}, { kind: type }, over || {}); };
  /* note: every made object has kind (its key in the schema group). Connections also have their own `type` field, e.g. kind 'contact', type 'frictional'. */

  const M = (id, name, o) => Object.assign(S.defaults(S.material), { id, name }, o);
  S.library = [
    M('steel', 'Structural steel', { sn: [[10, 3.999e9], [20, 2.827e9], [50, 1.896e9], [100, 1.413e9], [200, 1.069e9], [2000, 4.41e8], [10000, 2.62e8], [20000, 2.14e8], [1e5, 1.38e8], [2e5, 1.14e8], [1e6, 8.62e7]], en: [[9.2e8, -0.106, 0.213, -0.47, 1e9, 0.2]], k: 60.5, cp: 434, color: '#8d979c' }),
    M('steel4140', 'Steel 4140, quenched and tempered', { E: 2.05e11, nu: 0.29, Sy: 6.55e8, Su: 1.02e9, k: 42.6, cp: 473, alpha: 1.23e-5, color: '#7d878d' }),
    M('ss304', 'Stainless steel 304', { rho: 8000, E: 1.93e11, nu: 0.29, alpha: 1.73e-5, k: 16.2, cp: 500, Sy: 2.15e8, Su: 5.05e8, color: '#aab3b6' }),
    M('ss316', 'Stainless steel 316', { rho: 8000, E: 1.93e11, nu: 0.27, alpha: 1.6e-5, k: 16.3, cp: 500, Sy: 2.05e8, Su: 5.15e8, color: '#b0b8ba' }),
    M('al6061', 'Aluminum 6061-T6', { rho: 2700, E: 6.89e10, nu: 0.33, alpha: 2.36e-5, k: 167, cp: 896, Sy: 2.76e8, Su: 3.1e8, Et: 5e8, color: '#c3cacc' }),
    M('al7075', 'Aluminum 7075-T6', { rho: 2810, E: 7.17e10, nu: 0.33, alpha: 2.34e-5, k: 130, cp: 960, Sy: 5.03e8, Su: 5.72e8, Et: 6.7e8, color: '#bcc6ca' }),
    M('ti64', 'Titanium Ti-6Al-4V', { rho: 4430, E: 1.138e11, nu: 0.342, alpha: 8.6e-6, k: 6.7, cp: 526, Sy: 8.8e8, Su: 9.5e8, Et: 1.25e9, color: '#a2a49e' }),
    M('in718', 'Inconel 718', { rho: 8190, E: 2e11, nu: 0.294, alpha: 1.3e-5, k: 11.4, cp: 435, Sy: 1.1e9, Su: 1.375e9, color: '#a59f94' }),
    M('cu', 'Copper', { rho: 8960, E: 1.17e11, nu: 0.34, alpha: 1.68e-5, k: 390, cp: 385, Sy: 7e7, Su: 2.2e8, color: '#c07a52' }),
    M('brass', 'Brass 360', { rho: 8490, E: 9.7e10, nu: 0.31, alpha: 2.05e-5, k: 115, cp: 380, Sy: 3.1e8, Su: 4e8, color: '#c7a75a' }),
    M('iron', 'Gray cast iron, class 30', { rho: 7150, E: 1.03e11, nu: 0.26, alpha: 1.05e-5, k: 46, cp: 490, Sy: 0, Su: 2.14e8, Suc: 7.52e8, color: '#6c7173' }),
    M('concrete', 'Concrete', { rho: 2400, E: 3e10, nu: 0.18, alpha: 1.4e-5, k: 1.7, cp: 880, Sy: 0, Su: 3e6, Suc: 3e7, color: '#b3aea3' }),
    M('abs', 'ABS plastic', { rho: 1050, E: 2.3e9, nu: 0.35, alpha: 9e-5, k: 0.2, cp: 1400, Sy: 4e7, Su: 4.3e7, color: '#d9d5c7' }),
    M('pla', 'PLA (printed, solid)', { rho: 1240, E: 3.3e9, nu: 0.35, alpha: 6.8e-5, k: 0.13, cp: 1800, Sy: 5e7, Su: 5.5e7, color: '#7fa7c4' }),
    M('nylon', 'Nylon 6/6', { rho: 1140, E: 2.9e9, nu: 0.39, alpha: 8e-5, k: 0.25, cp: 1700, Sy: 6e7, Su: 8e7, color: '#e2dfd2' }),
    M('rubber', 'Rubber (neo-Hookean)', { rho: 1100, E: 3e6, nu: 0.49, alpha: 2e-4, k: 0.16, cp: 1900, Sy: 0, Su: 1.5e7, hyper: 'neo', hc: [[1e6]], d1: 2e-8, color: '#3b3d3f' }),
    M('cfrp', 'Carbon/epoxy, unidirectional', { rho: 1540, E: 1.4e11, nu: 0.3, Sy: 0, Su: 1.5e9, k: 5, cp: 900, alpha: 2e-6, ortho: [[1.35e11, 1e10, 1e10, 0.3, 0.45, 0.3, 5e9, 3.5e9, 5e9]], color: '#2e3133' })
  ];
  S.newDoc = function (name) {
    return { v: 1, app: 'cribwork', name: name || 'Untitled', units: 'mm', parts: [], coords: [], materials: [JSON.parse(JSON.stringify(S.library[0]))], named: [], connections: [], mesh: Object.assign(S.defaults(S.mesh), { locals: [] }), analyses: [], params: [] };
  };
  S.newPart = (kind, src, over) => Object.assign({ id: TR.uid('p'), kind, src, place: { t: [0, 0, 0], r: [0, 0, 0] } }, S.defaults(S.part), over || {});
  S.newAnalysis = (type, over) => Object.assign({ id: TR.uid('a'), type, name: S.analysis[type].label, set: S.defaults(S.analysis[type]), from: null, loads: [], results: [] }, over || {});
  S.newLoad = (kind, over) => S.make('load', kind, over);
  S.newResult = (kind, over) => S.make('result', kind, over);
  S.newConnection = (kind, over) => S.make('connection', kind, over);
  S.newMeshLocal = (kind, over) => S.make('meshLocal', kind, over);

  /* load as [fx, fy, fz] in SI at time t for the {by,mag,dir,x,y,z} pattern; R optional 3x3 of the load's axes */
  TR.loadVec = function (o, t, p, freq, R) {
    p = p || [0, 0, 0];
    let v;
    if (o.by === 'comp') v = [TR.val(o.x, t, ...p, freq), TR.val(o.y, t, ...p, freq), TR.val(o.z, t, ...p, freq)];
    else { const m = TR.val(o.mag, t, ...p, freq), d = TR.v3.unit(o.dir || [0, 0, -1]); v = [d[0] * m, d[1] * m, d[2] * m]; }
    return R ? TR.mv(R, v) : v;
  };
  /* axes of a coordinate system: columns of R are its x, y, z in global */
  TR.csys = function (doc, id) {
    const c = id && id !== 'global' && (doc.coords || []).find((q) => q.id === id);
    if (!c) return { type: 'cart', o: [0, 0, 0], R: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
    const z = TR.v3.unit(c.z), x0 = TR.v3.sub(c.x, TR.v3.mul(z, TR.v3.dot(c.x, z))), x = TR.v3.len(x0) > 1e-9 ? TR.v3.unit(x0) : TR.v3.perp(z), y = TR.v3.cross(z, x);
    return { type: c.type, o: c.o, R: [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]] };
  };
})();
