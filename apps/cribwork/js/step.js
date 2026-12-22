/* Cribwork STEP reader. The heavy lifting (reading the exact surfaces and turning them into triangles) is done by
   vendor/occt-import-js, a WebAssembly build of Open CASCADE under LGPL-2.1; its licence files sit beside it. It is loaded
   only when a STEP, IGES or BREP file is opened.

   await TR.step.load(getBytes, { factory, script })
       getBytes: async () => the .wasm file as ArrayBuffer/Uint8Array, or the same bytes as base64 text (plain, inside JSON
       or inside a .js file), gzip-compressed or not. Fetching is the caller's job, so any file name or address works.
       factory: the function vendor/occt-import-js.js defines. Left out, the global `occtimportjs` is used; in a worker
       `script` (its address) is loaded with importScripts first when that global is missing.
   const asset = await TR.step.read(bytes, { name, format:'step'|'iges'|'brep', quality: 0.13 })
       -> { kind:'file', name, format, bodies:[{ name, color, geom:GPart }], notes:[text] }   sizes in metres, faces as in the file
   TR.step.loaded  true once it is ready */
(function () {
  'use strict';
  const TR = globalThis.TR, S = (TR.step = { loaded: false });
  let lib = null, loading = null;

  function fromBase64(text) {
    if (typeof Buffer === 'function') return new Uint8Array(Buffer.from(text, 'base64'));
    const bin = atob(text), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  async function gunzip(u8) {
    const r = new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip')));
    return new Uint8Array(await r.arrayBuffer());
  }
  /* whatever came down the wire -> the WebAssembly file itself */
  S.unpack = async function (data) {
    let u8 = typeof data === 'string' ? null : data instanceof Uint8Array ? data : new Uint8Array(data);
    if (!u8 || (u8[0] !== 0 && u8[0] !== 0x1f)) {
      const t = u8 || new TextEncoder().encode(data);
      /* the longest run of base64 characters is the payload, whatever is written round it */
      let from = 0, a = 0, z = 0;
      for (let i = 0; i <= t.length; i++) {
        const c = t[i], good = (c > 64 && c < 91) || (c > 96 && c < 123) || (c > 46 && c < 58) || c === 43 || c === 61 || c === 10 || c === 13;
        if (good) continue;
        if (i - from > z - a) { a = from; z = i; }
        from = i + 1;
      }
      const best = z - a > 200 ? new TextDecoder('latin1').decode(t.subarray(a, z)) : '';
      if (!best) TR.fail('The STEP reader file couldn’t be recognised.', 'Reload the page and try again.');
      u8 = fromBase64(best.replace(/[\r\n]/g, ''));
    }
    if (u8[0] === 0x1f && u8[1] === 0x8b) u8 = await gunzip(u8);
    if (u8[0] !== 0 || u8[1] !== 0x61 || u8[2] !== 0x73 || u8[3] !== 0x6d) TR.fail('The STEP reader file is damaged or incomplete.', 'Reload the page and try again.');
    return u8;
  };
  /* The library normally builds two kinds of small functions from text. Many pages forbid that, so those two spots are pointed at the plain
     versions below while it loads. The file on disk is used as it is, and if its text ever changes it is simply loaded unaltered. */
  const PLAIN = `
function crInvoker(name, types, isMethod, returns, stack, call, target, runDestructors, fail) {
  const n = types.length - 2, first = isMethod ? 1 : 2;
  return function (...args) {
    if (args.length !== n) fail('function ' + name + ' called with ' + args.length + ' arguments, expected ' + n);
    const undo = stack ? [] : null, wired = [target], sent = [];
    if (isMethod) { const me = types[1].toWireType(undo, this); wired.push(me); sent[1] = me; }
    for (let i = 0; i < n; i++) { const w = types[i + 2].toWireType(undo, args[i]); wired.push(w); sent[i + 2] = w; }
    const out = call(...wired);
    if (stack) runDestructors(undo); else for (let i = first; i < types.length; i++) if (types[i].destructorFunction !== null) types[i].destructorFunction(sent[i]);
    return returns ? types[0].fromWireType(out) : undefined;
  };
}
function crMethod(types, ret, kind, give) {
  return function (obj, func, undo, at) {
    const args = []; let p = at; for (const t of types) { args.push(t.readValueFromPointer(p)); p += t.argPackAdvance; }
    const out = kind === 1 ? new func(...args) : kind === 0 ? func.call(obj, ...args) : func.call(...args);
    return ret.isVoid ? undefined : give(ret, undo, out);
  };
}
`;
  const SPOTS = [
    ['var invokerFn=newFunc(Function,args)(...closureArgs);', 'var invokerFn=crInvoker(humanName,argTypes,isClassMethodFunc,returns,needsDestructorStack,cppInvokerFunc,cppTargetFunc,runDestructors,throwBindingError);'],
    ['var invokerFunction=newFunc(Function,params)(...args);', 'var invokerFunction=crMethod(types,retType,kind,emval_returnValue);']
  ];
  S.plain = (text) => (SPOTS.every(([a]) => text.includes(a)) ? PLAIN + SPOTS.reduce((t, [a, b]) => t.replace(a, () => b), text) : text);
  async function bring(url) {
    try {
      const u = URL.createObjectURL(new Blob([S.plain(await (await fetch(url)).text())], { type: 'text/javascript' }));
      /* the library looks for Node by name; in the desktop app's worker both worlds are present, and it is the browser one that is wanted */
      const node = globalThis.process; if (node && typeof importScripts === 'function') globalThis.process = undefined;
      try { importScripts(u); } finally { if (node) globalThis.process = node; }
    } catch (e) { importScripts(url); }
  }
  S.load = function (getBytes, o) {
    o = o || {};
    if (lib) return Promise.resolve(S);
    if (loading) return loading;
    loading = (async () => {
      let make = o.factory || globalThis.occtimportjs;
      if (!make && o.script && typeof importScripts === 'function') { await bring(o.script); make = globalThis.occtimportjs; }
      if (!make) TR.fail('The STEP reader isn’t available here.', 'Open the file as STL or 3MF instead.');
      const bytes = await S.unpack(await getBytes());
      lib = await make({ wasmBinary: bytes, locateFile: (f) => f, print() {}, printErr() {} });
      S.loaded = true;
      return S;
    })();
    loading.catch(() => { loading = null; });
    return loading;
  };

  const hex = (c) => (c ? '#' + c.map((x) => { const s = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; return Math.round(Math.max(0, Math.min(1, s)) * 255).toString(16).padStart(2, '0'); }).join('') : null);
  const nameless = (n) => !n || /^(open cascade|shape|solid|compound|=>|product|unnamed|none$|\s*$)/i.test(n);

  S.read = async function (bytes, o) {
    o = o || {};
    if (!lib) TR.fail('The STEP reader hasn’t been loaded yet.', 'Try the file again in a moment.');
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), fmt = o.format || 'step', base = String(o.name || 'Part').replace(/\.[^.]+$/, '');
    if (fmt === 'step' && !/ISO-10303-21/.test(new TextDecoder('latin1').decode(u8.subarray(0, 4000)))) TR.fail('This doesn’t look like a STEP file.', 'Check the file, or export it again as STEP AP214 or AP242.');
    const run = { step: 'ReadStepFile', iges: 'ReadIgesFile', brep: 'ReadBrepFile' }[fmt];
    let r;
    try { r = lib[run](u8, { linearUnit: 'meter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: o.chord || 0.001, angularDeflection: o.quality || 0.13 }); }
    catch (e) { TR.fail('The STEP reader ran into a problem with this file.', 'Try exporting it again, or simplify it in the CAD program.'); }
    if (!r || !r.success) TR.fail('This file couldn’t be read.', 'Export it again as STEP AP214 or AP242.');
    /* the name of the nearest named level of the tree above each mesh */
    const names = r.meshes.map((m) => (nameless(m.name) ? '' : m.name));
    (function walk(n, up) { const nm = nameless(n.name) ? up : n.name; for (const i of n.meshes || []) if (!names[i]) names[i] = nm; for (const c of n.children || []) walk(c, nm); })(r.root || {}, '');
    const bodies = [], notes = [];
    let open = 0, bare = 0;
    r.meshes.forEach((m, mi) => {
      const idx = m.index && m.index.array;
      if (!idx || !idx.length) { bare++; return; }
      const TF = new Int32Array(idx.length / 3).fill(-1);
      m.brep_faces.forEach((f, k) => { for (let t = f.first; t <= f.last; t++) TF[t] = k; });
      if (TF.includes(-1)) for (let t = 0; t < TF.length; t++) if (TF[t] < 0) TF[t] = m.brep_faces.length;
      const g = TR.geom.tessellationFromTriangles(Float64Array.from(m.attributes.position.array), Uint32Array.from(idx), { TF });
      for (const n of g.notes) if (/gap|crack/i.test(n) && !notes.includes(n)) notes.push(n);
      g.bodies.forEach((b, k) => {
        if (b.kind !== 'solid') open++;
        /* the body's own colour, or the colour of the face that covers most of it */
        let col = m.color; if (!col) { let a = 0; b.source.forEach((s, f) => { const q = m.brep_faces[s]; if (q && q.color && b.faces[f].area > a) { a = b.faces[f].area; col = q.color; } }); }
        const nm = names[mi] || base; delete b.source;
        bodies.push({ name: g.bodies.length > 1 ? nm + ' ' + (k + 1) : nm, color: hex(col), geom: b });
      });
    });
    if (!bodies.length) TR.fail('There are no solids or surfaces in this file.', 'Export the part itself, not just its sketches or drawing.');
    /* same names get numbers */
    const seen = {}; for (const b of bodies) seen[b.name] = (seen[b.name] || 0) + 1;
    const nth = {}; for (const b of bodies) if (seen[b.name] > 1) { nth[b.name] = (nth[b.name] || 0) + 1; b.name += ' ' + nth[b.name]; }
    if (open) notes.push(open + (open > 1 ? ' bodies aren’t closed solids and came' : ' body isn’t a closed solid and came') + ' in as ' + (open > 1 ? 'surfaces.' : 'a surface.'));
    if (bare) notes.push(bare + ' item' + (bare > 1 ? 's' : '') + ' with no surfaces left out.');
    return { kind: 'file', name: base, format: fmt, bodies, notes };
  };
})();
