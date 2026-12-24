/* Opening shapes. STL (plain or binary) has no units, so the page always asks. STEP says its units and is turned into triangles by vendor/occt-import-js,
   a WebAssembly build of Open CASCADE under LGPL-2.1 (license files beside it), loaded only when a STEP file is opened.
   Both give { P, T } in the file's own unit for STL and millimeters for STEP. */
(function () {
  'use strict';
  const SW = globalThis.SW, io = (SW.io = {}); let kit = null;
  io.UNITS = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254, ft: 0.3048 };
  io.stl = function (u8) {
    const n = u8.length >= 84 ? new DataView(u8.buffer, u8.byteOffset).getUint32(80, true) : 0; let P;
    if (n && u8.length >= 84 + 50 * n && u8.length < 84 + 50 * n + 4096) { const d = new DataView(u8.buffer, u8.byteOffset); P = new Float64Array(9 * n); for (let t = 0; t < n; t++) for (let i = 0; i < 9; i++) P[9 * t + i] = d.getFloat32(84 + 50 * t + 12 + 4 * i, true); }
    else { const s = new TextDecoder('latin1').decode(u8), Q = [], re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi; let m; if (!/^\s*solid/i.test(s)) throw Error('This is not an STL file, or it is cut short.'); while ((m = re.exec(s))) Q.push(+m[1], +m[2], +m[3]); if (!Q.length || Q.length % 9) throw Error('This STL file has no complete triangles.'); P = Float64Array.from(Q); }
    for (let i = 0; i < P.length; i++) if (!isFinite(P[i])) throw Error('This STL file has corners that are not numbers.');
    return { P, T: Uint32Array.from({ length: P.length / 3 }, (_, i) => i) };
  };
  /* sag: how far a flat triangle may stray from the true surface, in mm */
  io.step = async function (u8, sag) {
    if (!kit) { let make = globalThis.occtimportjs; if (!make) { if (typeof importScripts === 'function') { importScripts('../vendor/occt-import-js.js'); make = globalThis.occtimportjs; } else make = io.make; } kit = await make(typeof importScripts === 'function' ? { locateFile: (f) => '../vendor/' + f } : {}); }
    const r = kit.ReadStepFile(u8, { linearUnit: 'millimeter', linearDeflectionType: sag ? 'absolute_value' : 'bounding_box_ratio', linearDeflection: sag || 0.001, angularDeflection: 0.35 }); if (!r.success || !r.meshes.length) throw Error('No solid or surface could be read from this STEP file.');
    const P = [], T = []; for (const m of r.meshes) { const a = m.attributes.position.array, x = m.index.array, k = P.length / 3; for (let i = 0; i < a.length; i++) P.push(a[i]); for (let i = 0; i < x.length; i++) T.push(k + x[i]); }
    return { P: Float64Array.from(P), T: Uint32Array.from(T) };
  };
  io.read = (name, u8, sag) => (/\.stl$/i.test(name) ? io.stl(u8) : /\.(step|stp)$/i.test(name) ? io.step(u8, sag) : Promise.reject(Error('Open an STL or STEP file.')));
  io.box = (P) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i++) { const c = i % 3; if (P[i] < lo[c]) lo[c] = P[i]; if (P[i] > hi[c]) hi[c] = P[i]; } return hi.map((v, c) => v - lo[c]); };
})();
