/* Cribwork viewer (TR.Viewer): 3D drawing in raw WebGL2, no library. Page only.

   v = new TR.Viewer(canvas, overlay, options?)
     canvas and overlay lie exactly on top of each other. The viewer adds class tv-hud to the overlay and fills it with the legend, labels, triad and scale bar.
     The overlay lets the pointer through except on those. It redraws only when something changes. Size follows the canvas by itself.

   WHAT TO SHOW
   setTheme({bg0 top, bg1 bottom, ink, accent, sel, hover, edge, font})   any CSS colours; missing ones keep their value
   setUnits('mm'|'m'|'in'|'ft'|'inksi' | {symbol, factor})               for the scale bar
   setInsets({top,right,bottom,left})                                    pixels covered by panels; legend, triad and fit() keep clear of them
   setParts([{id, kind:'solid'|'surface'|'line', name, color, visible, alpha?, radius? (metres, rods for line bodies), V, T, TF, edges:[{id,P}], verts:[{id,p}]}])
       cheap when the shapes are the same as before (only colour, visible, alpha are then taken over)
   setPartStyle(id, {visible?, color?, alpha?})
   setMesh({X, groups:[{part, tri, face, elem?, line, corner?, lcorner?}]} | null)     a group with an empty tri is a line body: its `line` pairs are drawn as rods, elem is then per line
       clears field, movement and cap
   setField({kind:'node'|'elemnode'|'elem', v, min, max, bands:9, style:'bands'|'smooth'|'iso', map, low, unitScale, unitOffset, unit, title, sub, digits:4,
             clip:{lo, hi, hide?} (hide: leave those places out instead of grey), cats:['Open','Sliding',...] (whole numbers 0,1,2.. with names), vi (imaginary part)} | null)
       values that are NaN, or outside clip, are drawn in plain grey. map: TR.Viewer.maps = clear, heat, rainbow, diverging, grey. low:true turns the map round.
   setDeform({u, ui?, scale, undeformed:'none'|'wire'|'ghost'} | null) ; TR.Viewer.autoScale(u, X) gives a scale that suits the model
   play({kind:'sine', period:2, contour:true} | {kind:'ramp', ...} | {kind:'sets', frames:[{u?, v?, label}] or (i)=>frame with count, rate (sets a second), loop, smooth})
       sine swings both ways (modes) and turns the phase when ui is given (harmonic) ; ramp goes 0 to full and back (static results)
   pause() toggles ; stop() ; seek(x) phase in radians, or set number (may be between two) ; playing (read)
   setSection([{o, n, flip?, color?}] | null)    up to 4. The side n points to is cut away. Solids are capped with hatching.
   setCap({pos, val?, tri?, u?, edge?} | [..] | null)   the cut from TR.post.slice, shown with contours in place of the hatching. edge: pairs of points, or of indices into pos
   setSheets([{pos, tri?, val?, u?, color, alpha}])     extra surfaces, such as iso surfaces
   setVectors({vec:3 per mesh node, density:0..1, px:34, uniform, color, map, max} | {p:3n, d:3n, node?:n, sign?:n, style:'double'} | what TR.post.vectors returns | null)
       double arrows: pointing apart = tension, together = compression

   MARKS       item = {part, kind:'face'|'edge'|'vertex'|'body'|'node', id}
   setSelection([item]) ; setHighlight([{items, color, label}])
   setSymbols([{kind, at:[x,y,z] or list, | on:[item], dir:[3]|'in'|'out', to, n, color, label, size (px), count, anchor:'tip'|'tail'}])
       on: puts the symbol on faces and edges. Pressure, supports, heat and the like are spread evenly, a force or moment gets one a face; count overrides how many. dir left out = the outward normal.
       kinds: arrow force pressure gravity accel disp flux convection wave fixed roller pin moment rotvel temp spring damper point mass bolt joint double squeeze axes line spider
       spring, damper, line and spider run from at to `to`. axes takes R (columns are x, y, z). Colours are set by kind unless given.
   setProbes([{p, text, id?, node?}]) ; setExtremes({min:{p,text,node?}, max:{p,text,node?}} | null)
       p is a place on the undeformed shape; a mesh node number wins over p. Labels follow the moving shape, keep clear of each other and can be dragged.

   CAMERA
   fit(smooth=true, items?) ; view('iso'|'x'|'-x'|'y'|'-y'|'z'|'-z') ; lookFrom(dir, up, {fit?, smooth?}) ; zoom(k) ; zoomToBox(x0,y0,x1,y1)
   getCamera() -> {t, R, h, persp} ; setCamera(c, smooth) ; project([x,y,z]) -> {x, y} CSS pixels
   pick(x, y, kind?) -> hit | null ; pickBox(x0, y0, x1, y1, whole) -> [item]
   toImage({w:1600, h:900, scale?, legend, triad, scaleBar, labels, bg?, bg2?, fit?, type, quality, canvas?}) -> data URL (or a canvas)
   stats() ; dispose() ; on(event, fn) -> function that removes it ; off(event, fn) ; invalidate()

   PROPERTIES (read or set)
   mode 'geometry'|'mesh'|'result' ; pickKind 'face'|'edge'|'vertex'|'body'|'node'|'elem'|'none' ; zoomBox true = the next left drag zooms ; probeMode true = clicks give 'probe'
   leftDrag 'select'|'orbit'|'pan'|'zoom' ; dragSelect 'box'|'paint' ; persp ; orbitStyle 'free'|'turntable' ; edges 'auto'|'feature'|'mesh'|'none' ; hiddenLines
   display 'shaded'|'xray'|'wire' ; ground 'shadow'|'grid'|'none' ; showNodes ; legend ; legendSide 'left'|'right' ; triad ; scaleBar ; labels ; symbolScale ; animate

   EVENTS
   pick {items, additive, p, at, node, elem, part, normal, value, x, y, box?}     p = place on the undeformed shape, at = place as drawn. Empty items = clicked beside the model.
   hover the same or null ; paint {items, additive} while painting ; probe the same as pick ; context {items, p, node, part, x, y, clientX, clientY}
   viewchange camera ; zoombox ; dblclick {items, p} ; frame {index, count, label} while sets play ; label {kind, index} on double-clicking a label
   legend {end, value, min, max} in SI after someone edits an end of the scale; return false to refuse it ; section {index, planes, done} while a cut is dragged
   contextlost, contextrestored (the picture comes back by itself)

   MOUSE  middle or right drag turns about the point under the cursor, with ctrl or shift pans, with alt rolls ; wheel zooms to the cursor ; left picks, ctrl adds,
          dragged to the right takes what is wholly inside, to the left what it touches ; alt + left turns and shift + left pans for laptops ; right click = context
   TOUCH  one finger turns, two pan, pinch and twist, tap picks, long press = context.   KEYS  f fit, arrows turn, shift + arrows pan, + and - zoom, Home iso */
(function () {
  'use strict';
  const TR = (globalThis.TR = globalThis.TR || {});
  const TW = 2048, SH = 11; // data textures are this wide; every WebGL2 device allows it
  const HOLE = 3e38; // stands for "no value here" inside value textures (NaN tests are unreliable on some GPUs)
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const perp = (n) => unit(cross(n, Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]));
  /* R is row-major 3x3, rows = screen right, screen up, towards the eye */
  const mul3 = (A, B) => { const o = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]; return o; };
  const app3 = (R, p) => [R[0] * p[0] + R[1] * p[1] + R[2] * p[2], R[3] * p[0] + R[4] * p[1] + R[5] * p[2], R[6] * p[0] + R[7] * p[1] + R[8] * p[2]];
  const appT = (R, p) => [R[0] * p[0] + R[3] * p[1] + R[6] * p[2], R[1] * p[0] + R[4] * p[1] + R[7] * p[2], R[2] * p[0] + R[5] * p[1] + R[8] * p[2]];
  const lookR = (dir, up) => { const b = unit(dir); let r = cross(up, b); if (len(r) < 1e-6) r = perp(b); r = unit(r); const u = cross(b, r); return [...r, ...u, ...b]; };
  const rotX = (a) => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; };
  const rotY = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
  const rotZ = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; };
  const toQ = (m) => {
    const t = m[0] + m[4] + m[8]; let s, q;
    if (t > 0) { s = Math.sqrt(t + 1) * 2; q = [(m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s, s / 4]; }
    else if (m[0] > m[4] && m[0] > m[8]) { s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2; q = [s / 4, (m[1] + m[3]) / s, (m[2] + m[6]) / s, (m[7] - m[5]) / s]; }
    else if (m[4] > m[8]) { s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2; q = [(m[1] + m[3]) / s, s / 4, (m[5] + m[7]) / s, (m[2] - m[6]) / s]; }
    else { s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2; q = [(m[2] + m[6]) / s, (m[5] + m[7]) / s, s / 4, (m[3] - m[1]) / s]; }
    const l = Math.hypot(...q); return q.map((x) => x / l);
  };
  const fromQ = ([x, y, z, w]) => [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
  const slerp = (a, b, t) => {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; if (d < 0) { b = b.map((x) => -x); d = -d; }
    let p = 1 - t, q = t; if (d < 0.9995) { const o = Math.acos(d), s = Math.sin(o); p = Math.sin((1 - t) * o) / s; q = Math.sin(t * o) / s; }
    const r = a.map((x, i) => x * p + b[i] * q), l = Math.hypot(...r); return r.map((x) => x / l);
  };
  const nice = (x) => { const e = Math.pow(10, Math.floor(Math.log10(x))), m = x / e; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * e; };

  /* numbers for legends and labels: one format for a whole set, so columns line up */
  function numFmt(vals, digits, step) {
    let m = 0; digits = digits || 4;
    for (const v of vals) if (Math.abs(v) > m && isFinite(v)) m = Math.abs(v);
    const neat = (s) => s.replace('-', '\u2212');
    if (!(m > 0)) return () => '0';
    const e = Math.floor(Math.log10(m) + 1e-9);
    if (e >= 6 || e < -3) return (v) => (v === 0 ? '0' : neat(v.toExponential(Math.max(1, digits - 1)).replace('e+', 'e')));
    let d = clamp(digits - 1 - e, 0, 9);
    if (step > 0) d = clamp(Math.max(d, Math.ceil(-Math.log10(step)) + 1), 0, 9);
    return (v) => neat((Math.abs(v) < 0.5 * Math.pow(10, -d) ? 0 : v).toFixed(d));
  }

  /* ---------- colour ---------- */
  let cssCtx = null; const cssCache = new Map();
  /* any CSS colour to [r,g,b,a] in 0..1 */
  function rgb(c) {
    if (Array.isArray(c)) return c.length > 3 ? c : [c[0], c[1], c[2], 1];
    let r = cssCache.get(c); if (r) return r;
    const h = /^#([0-9a-f]{6})$/i.exec(c);
    if (h) { const n = parseInt(h[1], 16); r = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1]; }
    else {
      if (!cssCtx) { const k = document.createElement('canvas'); k.width = k.height = 1; cssCtx = k.getContext('2d', { willReadFrequently: true }); }
      cssCtx.clearRect(0, 0, 1, 1); cssCtx.fillStyle = '#888'; cssCtx.fillStyle = c; cssCtx.fillRect(0, 0, 1, 1);
      const d = cssCtx.getImageData(0, 0, 1, 1).data; r = [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
    }
    if (cssCache.size > 500) cssCache.clear();
    cssCache.set(c, r); return r;
  }
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const hex = (c) => '#' + [0, 1, 2].map((i) => Math.round(clamp(c[i], 0, 1) * 255).toString(16).padStart(2, '0')).join('');
  const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  function oklch(L, C, H) { // to sRGB, chroma pulled in until it fits the screen's gamut
    const g = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
    for (let k = 0; k < 40; k++, C *= 0.96) {
      const a = C * Math.cos((H * Math.PI) / 180), b = C * Math.sin((H * Math.PI) / 180);
      const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
      const r = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
      if (Math.min(...r) > -0.002 && Math.max(...r) < 1.002) return r.map((x) => clamp(g(clamp(x, 0, 1)), 0, 1));
    }
    return [L, L, L];
  }
  const path = (stops) => (t) => { // stops [t, L, C, H]
    let i = 0; while (i < stops.length - 2 && t > stops[i + 1][0]) i++;
    const a = stops[i], b = stops[i + 1], f = clamp((t - a[0]) / (b[0] - a[0]), 0, 1), s = (k) => a[k] + (b[k] - a[k]) * f;
    return oklch(s(1), s(2), s(3));
  };
  const strip = (cols) => { const c = cols.map(rgb); return (t) => { const x = clamp(t, 0, 1) * (c.length - 1), i = Math.min(c.length - 2, Math.floor(x)); return mix(c[i], c[i + 1], x - i); }; };
  /* lightness rises evenly along "clear" and falls evenly along "heat", so order survives any colour vision and grey printing */
  const MAPS = {
    clear: { label: 'Clear (reads in any colour vision)', fn: path([[0, 0.40, 0.17, 275], [0.25, 0.53, 0.14, 245], [0.5, 0.665, 0.12, 180], [0.75, 0.80, 0.17, 128], [1, 0.935, 0.17, 102]]) },
    heat: { label: 'Pale to dark red', fn: path([[0, 0.95, 0.03, 95], [0.3, 0.84, 0.13, 82], [0.6, 0.67, 0.18, 47], [0.82, 0.50, 0.18, 22], [1, 0.33, 0.12, 5]]) },
    rainbow: { label: 'Rainbow', fn: strip(['#2038d0', '#2b86ee', '#25c4ea', '#2fd6a4', '#48c83a', '#aede2c', '#ffe12b', '#fb9820', '#dd2a22']) },
    diverging: { label: 'Blue, white, red', fn: path([[0, 0.40, 0.15, 258], [0.25, 0.66, 0.11, 250], [0.5, 0.96, 0.005, 250], [0.5001, 0.96, 0.005, 40], [0.75, 0.68, 0.14, 35], [1, 0.42, 0.16, 25]]) },
    grey: { label: 'Grey', fn: path([[0, 0.93, 0, 0], [1, 0.33, 0, 0]]) }
  };
  const mapFn = (id, low) => { const f = (MAPS[id] || MAPS.clear).fn; return low ? (t) => f(1 - t) : f; };

  /* ---------- shaders ---------- */
  const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp usampler2D;
`;
  /* The surface is drawn without vertex buffers: gl_VertexID walks the triangle table, which points into node tables held in textures.
     A new displacement or value set is then one small upload per node, whatever the number of triangles. */
  const COMMON = `
uniform mat4 uView, uProj; uniform vec2 uPx, uHalf; uniform vec4 uDef; uniform vec4 uPl[4]; uniform int uNPl, uClipOrig;
uniform sampler2D tX, tU, tU2;
ivec2 at(int i){ return ivec2(i & ${TW - 1}, i >> ${SH}); }
vec3 nodeX(int i){ return texelFetch(tX, at(i), 0).xyz; }
vec3 nodeD(int i){ vec3 d = vec3(0.); if (uDef.z > .5) { d = uDef.x * texelFetch(tU, at(i), 0).xyz; if (uDef.w > .5) d += uDef.y * texelFetch(tU2, at(i), 0).xyz; } return d; }
vec4 clipd(vec3 p){ vec4 c = vec4(1.); for (int i = 0; i < uNPl; i++) c[i] = dot(uPl[i].xyz, p) + uPl[i].w; return c; }
float pxAt(float z){ return uPx.x - uPx.y * z; }
`;
  const CLIPF = `
in vec4 vC; uniform int uNPl; uniform int uHard;
float cover(){ if (uNPl == 0) return 1.; if (uHard == 1) return min(min(vC.x, vC.y), min(vC.z, vC.w)) < 0. ? 0. : 1.;
  vec4 a = clamp(vC / max(fwidth(vC), vec4(1e-12)) + .5, 0., 1.); return min(min(a.x, a.y), min(a.z, a.w)); }
`;
  const RAMP = `
uniform sampler2D tLut; uniform vec4 uRange, uCut; uniform int uStyle; uniform float uDpr;
vec3 ramp(float t){ return texture(tLut, vec2((clamp(t, 0., 1.) * 255. + .5) / 256., .5)).rgb; }
vec3 contour(float v, vec3 base){
  float t = (v - uRange.x) * uRange.y, n = uRange.z, s = t * n, w = max(fwidth(s), 1e-6);
  if (uStyle == 2) return ramp(t);
  float k = floor(s + .5);
  if (uStyle == 1) {
    float hi = clamp(k, 0., n - 1.), lo = clamp(k - 1., 0., n - 1.), q = max(n - 1., 1.);
    vec3 c = mix(ramp(lo / q), ramp(hi / q), clamp((s - k) / w + .5, 0., 1.));
    return mix(c, ramp(t), smoothstep(1., 3., w));
  }
  float e = clamp(k, 0., n), d = abs(s - e) / w, h = 1.15 * uDpr;
  return mix(base, ramp(e / n), 1. - smoothstep(h - .5, h + .5, d));
}
`;
  const LIGHT = `
uniform float uSoft;
vec3 lit(vec3 c, vec3 n){
  float hemi = n.y * .5 + .5, key = max(dot(n, vec3(-.3813, .5217, .7625)), 0.), rim = 1. - max(n.z, 0.);
  float l = .585 + .185 * hemi + .335 * key - .11 * rim * rim * rim;
  l = mix(l, 1.02, uSoft);
  return c * l * mix(vec3(.985, .993, 1.012), vec3(1.008, 1., .99), clamp(key * 1.2, 0., 1.));
}
`;
  const SRC = {
    surf: [COMMON + `
uniform sampler2D tN, tFace, tVal, tVal2; uniform usampler2D tTri, tInfo, tCorner;
uniform int uBase, uValKind; uniform vec2 uVK; uniform float uTint, uLift;
out vec3 vN; out float vVal, vOk; out vec3 vB, vE; out vec4 vT, vC;
#ifdef ID
flat out uint vId;
#endif
#ifdef SHADOW
out float vH; uniform vec2 uGnd;
#endif
void main(){
  int c = gl_VertexID + uBase * 3, t = c / 3, k = c - 3 * t;
  int n0 = int(texelFetch(tTri, at(c), 0).r);
  uvec2 inf = texelFetch(tInfo, at(t), 0).rg;
  vec3 X = nodeX(n0), P = X, N = texelFetch(tN, at(c), 0).xyz * 2. - 1.;
  if (uDef.z > .5) {
    int n1 = int(texelFetch(tTri, at(3 * t + (k + 1) % 3), 0).r), n2 = int(texelFetch(tTri, at(3 * t + (k + 2) % 3), 0).r);
    vec3 a = nodeX(n1) - X, b = nodeX(n2) - X; P += nodeD(n0);
    vec3 a1 = nodeX(n1) + nodeD(n1) - P, b1 = nodeX(n2) + nodeD(n2) - P, g = cross(a, b), g1 = cross(a1, b1);
    float lg = length(g), lg1 = length(g1);
    if (lg > 0. && lg1 > 0.) { a = normalize(a); g /= lg; a1 = normalize(a1); g1 /= lg1; N = a1 * dot(N, a) + g1 * dot(N, g) + cross(g1, a1) * dot(N, cross(g, a)); }
  }
  vec4 V = uView * vec4(P, 1.); V.z += uLift * pxAt(V.z);
  gl_Position = uProj * V;
  vN = mat3(uView) * N; vC = clipd(uClipOrig == 1 ? X : P);
  vB = vec3(k == 0, k == 1, k == 2);
  uint f = inf.r >> 28; vE = vec3((f & 2u) != 0u, (f & 4u) != 0u, (f & 1u) != 0u);
  vT = uTint > .5 ? texelFetch(tFace, at(int(inf.r & 0xfffffffu)), 0) : vec4(0.);
  vVal = 0.; vOk = 0.;
  if (uValKind > 0) {
    int i = uValKind == 1 ? n0 : uValKind == 2 ? int(texelFetch(tCorner, at(c), 0).r) : int(inf.g);
    float v = texelFetch(tVal, at(i), 0).r; vOk = v < 1e38 ? 1. : 0.; vVal = v * uVK.x;
    if (uVK.y != 0.) { float w = texelFetch(tVal2, at(i), 0).r; vVal += w * uVK.y; if (w > 1e38) vOk = 0.; }
    if (vOk < .5) vVal = 0.;
  }
#ifdef ID
  vId = uint(t);
#endif
#ifdef SHADOW
  vH = clamp((P.z - uGnd.x) * uGnd.y, 0., 1.);
#endif
}`, CLIPF + RAMP + LIGHT + `
in vec3 vN; in float vVal, vOk; in vec3 vB, vE; in vec4 vT;
uniform vec4 uCol, uInk; uniform float uA2C;
#ifdef ID
flat in uint vId; out uvec4 o;
void main(){ if (cover() < .5) discard; o = uvec4((1u << 29) | (gl_FrontFacing ? 0u : 1u << 28) | vId, floatBitsToUint(gl_FragCoord.z), 0u, 0u); }
#elif defined(SHADOW)
in float vH; out vec4 o;
void main(){ if (cover() < .5) discard; o = vec4(1. - vH * .85); }
#else
out vec4 o;
void main(){
  float cv = cover(); if (cv <= 0.) discard;
  vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
  vec3 c = uCol.rgb; float a = uCol.a;
  if (uStyle > 0) { vec3 q = contour(vVal, c); bool in2 = vVal >= uCut.x && vVal <= uCut.y; if (vOk > .999 && in2) c = q; else if (uCut.z > .5 && !in2) discard; }
  c = mix(c, vT.rgb, vT.a); a = max(a, vT.a * .85);
  c = lit(c, n);
  if (!gl_FrontFacing) c *= .93;
  if (uInk.a > 0.) { // element edges from barycentric distance; fade out when elements get smaller than a few pixels
    vec3 g = max(fwidth(vB), vec3(1e-9)), d = vB / g, s = smoothstep(vec3(2.5 * uDpr), vec3(9. * uDpr), 1. / g), h = vec3(.55 * uDpr);
    vec3 e = vE * s * (1. - smoothstep(h - .5, h + .5, d));
    c = mix(c, uInk.rgb, uInk.a * max(e.x, max(e.y, e.z)));
  }
  o = vec4(c, uA2C > .5 ? cv : a * cv);
}
#endif
`],
    /* one instanced quad per segment, so width is in pixels on every screen. Thick lines get round ends; thin ones butt together, or joints would show as dots */
    line: [COMMON + `
#ifdef PULL
layout(location=0) in uvec2 iN; layout(location=1) in vec2 iV;
#else
layout(location=0) in vec3 iA; layout(location=1) in vec3 iB;
#ifdef VAL
layout(location=2) in vec2 iV;
#endif
#endif
uniform float uW, uWorldW, uBias, uCap; uniform int uBaseId;
out vec3 vL; out vec4 vC; out float vR, vVal, vOk;
#ifdef ID
flat out uint vId;
#endif
void main(){
  vVal = 0.; vOk = 0.; int e = gl_VertexID >> 1; float s = (gl_VertexID & 1) == 0 ? -1. : 1.;
#ifdef PULL
  vec3 Xa = nodeX(int(iN.x)), Xb = nodeX(int(iN.y)), A = Xa + nodeD(int(iN.x)), B = Xb + nodeD(int(iN.y));
  float v = e == 0 ? iV.x : iV.y; vOk = v < 1e38 ? 1. : 0.; vVal = vOk > .5 ? v : 0.;
#else
  vec3 Xa = iA, Xb = iB, A = iA, B = iB;
#ifdef VAL
  float v = e == 0 ? iV.x : iV.y; vOk = v < 1e38 ? 1. : 0.; vVal = vOk > .5 ? v : 0.;
#endif
#endif
  vec4 a = uView * vec4(A, 1.), b = uView * vec4(B, 1.);
  a.z += uBias * pxAt(a.z); b.z += uBias * pxAt(b.z);
  if (uPx.y > 0.) { float zn = -1e-4; if (a.z > zn && b.z < zn) a = mix(b, a, (zn - b.z) / (a.z - b.z)); else if (b.z > zn && a.z < zn) b = mix(a, b, (zn - a.z) / (b.z - a.z)); }
  vec4 ca = uProj * a, cb = uProj * b; vec2 sa = ca.xy / ca.w * uHalf, sb = cb.xy / cb.w * uHalf, d = sb - sa;
  float L = length(d); d = L > 1e-4 ? d / L : vec2(1., 0.);
  vR = max(uW, uWorldW / pxAt((a.z + b.z) * .5)) * .5; float r = vR + 1.;
  vec2 q = (e == 0 ? sa : sb) + d * (e == 0 ? -r : r) * uCap + vec2(-d.y, d.x) * s * r;
  vec4 c = e == 0 ? ca : cb; gl_Position = vec4(q / uHalf * c.w, c.zw);
  vL = vec3(e == 0 ? -r * uCap : L + r * uCap, s * r, L);
  vC = clipd(uClipOrig == 1 ? (e == 0 ? Xa : Xb) : (e == 0 ? A : B));
#ifdef ID
  vId = uint(uBaseId + gl_InstanceID);
#endif
}`, CLIPF + RAMP + `
in vec3 vL; in float vR, vVal, vOk; uniform vec4 uCol, uDash; uniform int uTube;
#ifdef ID
flat in uint vId; uniform uint uType; out uvec4 o;
void main(){ if (cover() < .5) discard; float x = vL.x < 0. ? vL.x : max(vL.x - vL.z, 0.); if (length(vec2(x, vL.y)) > vR + .5) discard; o = uvec4((uType << 29) | vId, floatBitsToUint(gl_FragCoord.z), 0u, 0u); }
#else
out vec4 o;
void main(){
  float cv = cover(); if (cv <= 0.) discard;
  float x = vL.x < 0. ? vL.x : max(vL.x - vL.z, 0.), a = clamp(vR + .5 - length(vec2(x, vL.y)), 0., 1.) * cv;
  if (uDash.x > 0. && mod(vL.x, uDash.x + uDash.y) > uDash.x) a = 0.;
  if (a <= 0.) discard;
  vec3 c = uCol.rgb;
  if (uStyle > 0 && vOk > .999) c = contour(vVal, c);
  if (uTube == 1) { float y = clamp(vL.y / vR, -1., 1.); c *= mix(.62, 1.04, sqrt(1. - y * y)); }
  o = vec4(c, uCol.a * a);
}
#endif
`],
    dot: [COMMON + `
layout(location=0) in vec3 iA; layout(location=1) in float iS; layout(location=2) in vec4 iC; uniform float uBias; uniform float uGrow;
out vec4 vK, vC; out float vS;
#ifdef ID
flat out uint vId;
#endif
void main(){ vec4 a = uView * vec4(iA, 1.); a.z += uBias * pxAt(a.z); gl_Position = uProj * a; vS = iS * uGrow; gl_PointSize = vS + 2.; vK = iC; vC = clipd(iA);
#ifdef ID
  vId = uint(gl_VertexID);
#endif
}`, CLIPF + `
in vec4 vK; in float vS; uniform vec4 uRing;
#ifdef ID
flat in uint vId; out uvec4 o;
void main(){ if (cover() < .5) discard; o = uvec4((3u << 29) | vId, floatBitsToUint(gl_FragCoord.z), 0u, 0u); }
#else
out vec4 o;
void main(){ if (cover() < .5) discard; float r = length(gl_PointCoord - .5) * (vS + 2.), a = clamp(vS * .5 + .5 - r, 0., 1.); if (a <= 0.) discard;
  float g = vS > 6. ? clamp(r - (vS * .5 - uRing.w) + .5, 0., 1.) : 0.; o = vec4(mix(vK.rgb, uRing.rgb, g), vK.a * a); }
#endif
`],
    /* symbols: small solid shapes that keep their size in pixels. uHull > 0 draws the outline that parts them from the body behind */
    glyph: [COMMON + `
layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in float aK;
layout(location=3) in vec3 iA; layout(location=4) in vec3 iD; layout(location=5) in vec4 iP; layout(location=6) in vec4 iC;
uniform float uHull, uDpx; out vec3 vN; out vec4 vK, vC;
void main(){
  vec4 o = uView * vec4(iA, 1.); float px = pxAt(o.z) * uDpx, s = iP.x * px, L = iP.y < 0. ? -iP.y : iP.y * px;
  if (iP.w > 0.) { float m = max(iP.w, s * .45); L *= min(1., m / s); s = min(s, m); }
  if (iP.y >= 0. && L < s) s = L;
  vec3 z = dot(iD, iD) > .01 ? normalize(mat3(uView) * iD) : vec3(0., 1., 0.);
  vec3 x = dot(iD, iD) > .01 ? normalize(mat3(uView) * (abs(iD.x) < .8 ? cross(iD, vec3(1., 0., 0.)) : cross(iD, vec3(0., 1., 0.)))) : vec3(1., 0., 0.), y = cross(z, x);
  mat3 B = mat3(x, y, z); vec3 n = B * aN;
  vec3 p = o.xyz + B * vec3(aP.xy * s, aP.z * s + aK * (L - s) + iP.z * L) + n * uHull * px; p.z += 1.5 * px;
  gl_Position = uProj * vec4(p, 1.); vN = n; vK = iC; vC = clipd(iA); if (min(min(vC.x, vC.y), min(vC.z, vC.w)) < -px) gl_Position = vec4(2., 2., 2., 1.);
}`, `
in vec3 vN; in vec4 vK, vC; uniform vec4 uCol; uniform float uFlat; out vec4 o;
void main(){ vec3 n = normalize(vN); float l = .64 + .19 * n.y + .38 * max(dot(n, vec3(-.3813, .5217, .7625)), 0.);
  o = vec4(mix(vK.rgb * l, uCol.rgb, uFlat), vK.a * uCol.a); }`],
    /* plain world-space triangles with a value each corner: section caps, iso surfaces */
    sheet: [COMMON + `
layout(location=0) in vec3 iA; layout(location=1) in float iV; layout(location=2) in vec3 iU;
out vec3 vP; out vec4 vC; out float vVal, vOk; uniform float uBias;
void main(){ vec3 p = iA + (uDef.z > .5 ? uDef.x * iU : vec3(0.)); vec4 a = uView * vec4(p, 1.); vP = a.xyz; a.z += uBias * pxAt(a.z); gl_Position = uProj * a; vC = clipd(uClipOrig == 1 ? iA : p); vOk = iV < 1e38 ? 1. : 0.; vVal = vOk > .5 ? iV : 0.; }`,
      CLIPF + RAMP + LIGHT + `
in vec3 vP; in float vVal, vOk; uniform vec4 uCol, uHatch; out vec4 o;
void main(){ float cv = cover(); if (cv < .5) discard; vec3 n = normalize(cross(dFdx(vP), dFdy(vP))); if (n.z < 0.) n = -n; vec3 c = uCol.rgb;
  if (uStyle > 0 && vOk > .999) c = contour(vVal, c);
  c = lit(c, n);
  if (uHatch.w != 0.) { float s = 6.5 * uDpr, h = abs(fract((gl_FragCoord.x + uHatch.w * gl_FragCoord.y) / (s * 1.4142)) - .5) * s * 1.4142 / 1.4142; c = mix(c, uHatch.rgb, .42 * (1. - smoothstep(.1 * uDpr, .1 * uDpr + 1., h))); }
  o = vec4(c, uCol.a); }`],
    back: [`out vec2 vT; void main(){ vT = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.); gl_Position = vec4(vT * 2. - 1., 0., 1.); }`,
      `in vec2 vT; uniform vec4 uA, uB; out vec4 o; void main(){ float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5; o = vec4(mix(uB.rgb, uA.rgb, smoothstep(0., 1., vT.y)) + n / 255., 1.); }`],
    blur: [`out vec2 vT; void main(){ vT = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.); gl_Position = vec4(vT * 2. - 1., 0., 1.); }`,
      `in vec2 vT; uniform sampler2D tSrc; uniform vec2 uD; out vec4 o; void main(){ float s = 0., w = 0.; for (int i = -12; i <= 12; i++) { float g = exp(-float(i * i) / 60.); s += g * texture(tSrc, vT + uD * float(i)).r; w += g; } o = vec4(s / w); }`],
    ground: [`uniform mat4 uView, uProj; uniform vec4 uQ; uniform float uZ; out vec2 vT; void main(){ vT = vec2(gl_VertexID & 1, gl_VertexID >> 1); gl_Position = uProj * uView * vec4(mix(uQ.xy, uQ.zw, vT), uZ, 1.); }`,
      `in vec2 vT; uniform sampler2D tSrc; uniform vec4 uCol, uQ, uGrid; uniform float uDpr; out vec4 o;
void main(){ float a;
  if (uGrid.x > 0.) { vec2 p = (mix(uQ.xy, uQ.zw, vT) + uGrid.zw) / uGrid.x, w = fwidth(p), d = abs(fract(p - .5) - .5) / w, q = p / 5., e = abs(fract(q - .5) - .5) / fwidth(q);
    float l = 1. - smoothstep(.0, 1., min(d.x, d.y) / uDpr), m = 1. - smoothstep(.0, 1.2, min(e.x, e.y) / uDpr); a = max(l * .4, m) * (1. - smoothstep(.25, 1., length(vT * 2. - 1.))); }
  else a = texture(tSrc, vT).r;
  o = vec4(uCol.rgb, uCol.a * a); }`]
  };

  /* ---------- one drawable surface set (all parts, or the whole mesh) kept as CPU arrays; GPU copies are made on demand ---------- */
  const U32 = (a) => (a instanceof Uint32Array ? a : a ? Uint32Array.from(a) : null);
  function packN(x, y, z) { // unit normal to RGB10A2
    return (((x * 0.5 + 0.5) * 1023 + 0.5) & 1023) | ((((y * 0.5 + 0.5) * 1023 + 0.5) & 1023) << 10) | ((((z * 0.5 + 0.5) * 1023 + 0.5) & 1023) << 20) | (3 << 30);
  }
  class Surf {
    /* groups: [{part, tri (node ids into X), face, elem, corner, line, lcorner}] ; X world metres */
    constructor(X, groups, org, wantEdges) {
      this.org = org; const nn = (this.nn = X.length / 3), P = (this.X = new Float32Array(3 * nn));
      for (let i = 0; i < 3 * nn; i += 3) { P[i] = X[i] - org[0]; P[i + 1] = X[i + 1] - org[1]; P[i + 2] = X[i + 2] - org[2]; }
      let nt = 0, nb = 0; const hasElem = groups.some((g) => g.elem), hasCorner = groups.some((g) => g.corner);
      for (const g of groups) { nt += g.tri ? g.tri.length / 3 : 0; if (!(g.tri && g.tri.length) && g.line) nb += g.line.length / 2; }
      this.nt = nt; const tri = (this.tri = new Uint32Array(3 * nt)), info = (this.info = new Uint32Array(2 * nt));
      this.corner = hasCorner ? new Uint32Array(3 * nt) : null; this.groups = []; this.faces = []; this.faceIdx = new Map();
      this.beam = { n: nb, node: new Uint32Array(2 * nb), corner: null, group: new Int32Array(nb), elem: new Int32Array(nb).fill(-1) };
      let t = 0, b = 0;
      for (const g of groups) {
        const m = g.tri ? g.tri.length / 3 : 0, gi = this.groups.length, o = { part: g.part, t0: t, nt: m, b0: b, nb: 0, box: [1e30, 1e30, 1e30, -1e30, -1e30, -1e30] };
        this.groups.push(o);
        if (m) {
          tri.set(g.tri, 3 * t); if (g.corner) this.corner.set(g.corner, 3 * t);
          let last = null, li = 0;
          for (let i = 0; i < m; i++) { const f = g.face ? g.face[i] : 0; if (f !== last) { li = this.face(g.part, f); last = f; } info[2 * (t + i)] = li; info[2 * (t + i) + 1] = g.elem ? g.elem[i] : i; }
          for (let i = 3 * t; i < 3 * (t + m); i++) grow(o.box, P, 3 * tri[i]);
          t += m;
        } else if (g.line && g.line.length) {
          const k = g.line.length / 2; o.nb = k; this.beam.node.set(g.line, 2 * b);
          if (g.lcorner) { this.beam.corner = this.beam.corner || new Uint32Array(2 * nb).fill(0xffffffff); this.beam.corner.set(g.lcorner, 2 * b); }
          for (let i = 0; i < k; i++) { this.beam.group[b + i] = gi; if (g.elem) this.beam.elem[b + i] = g.elem[i]; }
          for (let i = 0; i < 2 * k; i++) grow(o.box, P, 3 * g.line[i]);
          b += k;
        }
      }
      this.hasElem = hasElem; this.normals(); if (wantEdges) this.edges(groups);
      this.gpu = null; this.tintKey = -1;
    }
    face(part, id) { const k = part + ':' + id; let i = this.faceIdx.get(k); if (i === undefined) { i = this.faces.length; this.faces.push({ part, id }); this.faceIdx.set(k, i); } return i; }
    /* smooth inside one face, sharp between faces and across strong creases */
    normals() {
      const { X, tri, info, nt, nn } = this, head = new Int32Array(nn).fill(-1), slotOf = new Uint32Array(3 * nt), next = [], sf = [], acc = [], T = new Float32Array(3 * nt);
      for (let t = 0; t < nt; t++) {
        const a = 3 * tri[3 * t], b = 3 * tri[3 * t + 1], c = 3 * tri[3 * t + 2], f = info[2 * t];
        const ux = X[b] - X[a], uy = X[b + 1] - X[a + 1], uz = X[b + 2] - X[a + 2], vx = X[c] - X[a], vy = X[c + 1] - X[a + 1], vz = X[c + 2] - X[a + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (l > 0) { nx /= l; ny /= l; nz /= l; } T[3 * t] = nx; T[3 * t + 1] = ny; T[3 * t + 2] = nz;
        const w = Math.sqrt(l); // between plain and area weighting; steadier on slivers
        for (let k = 0; k < 3; k++) {
          const v = tri[3 * t + k]; let s = head[v]; while (s >= 0 && sf[s] !== f) s = next[s];
          if (s < 0) { s = sf.length; sf.push(f); next.push(head[v]); head[v] = s; acc.push(0, 0, 0); }
          acc[3 * s] += nx * w; acc[3 * s + 1] += ny * w; acc[3 * s + 2] += nz * w; slotOf[3 * t + k] = s;
        }
      }
      const N = (this.N = new Uint32Array(3 * nt));
      for (let i = 0; i < 3 * nt; i++) {
        const s = 3 * slotOf[i], t = 3 * ((i / 3) | 0); let x = acc[s], y = acc[s + 1], z = acc[s + 2]; const l = Math.sqrt(x * x + y * y + z * z) || 1; x /= l; y /= l; z /= l;
        if (x * T[t] + y * T[t + 1] + z * T[t + 2] < 0.8) { x = T[t]; y = T[t + 1]; z = T[t + 2]; }
        N[i] = packN(x, y, z);
      }
      this.T = T;
    }
    /* marks triangle sides that are element edges, and collects feature lines (between faces, open rims, creases) */
    edges(groups) {
      const { tri, info, nt, T } = this; let nl = 0; for (const g of groups) if (g.line && g.tri && g.tri.length) nl += g.line.length / 2;
      let cap = 1024; while (cap < 1.6 * (1.5 * nt + nl)) cap *= 2;
      const ka = new Uint32Array(cap).fill(0xffffffff), kb = new Uint32Array(cap), kt = new Int32Array(cap).fill(-1), kf = new Uint8Array(cap), mask = cap - 1;
      const find = (a, b) => { if (a > b) { const q = a; a = b; b = q; } let h = (Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b)) >>> 0; h = (h ^ (h >>> 15)) & mask; while (ka[h] !== 0xffffffff && (ka[h] !== a || kb[h] !== b)) h = (h + 1) & mask; if (ka[h] === 0xffffffff) { ka[h] = a; kb[h] = b; } return h; };
      /* kf: 1 element edge, 2 seen by a triangle, 4 two triangles, 8 feature */
      for (const g of groups) if (g.line && g.tri && g.tri.length) for (let i = 0; i < g.line.length; i += 2) kf[find(g.line[i], g.line[i + 1])] |= 1;
      const slot = new Int32Array(3 * nt);
      for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
        const h = (slot[3 * t + k] = find(tri[3 * t + k], tri[3 * t + ((k + 1) % 3)])), o = kt[h];
        if (o < 0) { kt[h] = t; kf[h] |= 2; }
        else { kf[h] |= 4; if ((info[2 * o] & 0xfffffff) !== (info[2 * t] & 0xfffffff) || T[3 * o] * T[3 * t] + T[3 * o + 1] * T[3 * t + 1] + T[3 * o + 2] * T[3 * t + 2] < 0.82) kf[h] |= 8; }
      }
      const feat = [], loose = [];
      for (const g of this.groups) {
        g.f0 = feat.length / 2; g.open = 0;
        for (let t = g.t0; t < g.t0 + g.nt; t++) for (let k = 0; k < 3; k++) {
          const h = slot[3 * t + k];
          if (kf[h] & 1) info[2 * t] |= (1 << (28 + k)) >>> 0;
          if (kt[h] === t) { if (!(kf[h] & 4)) g.open++; if (kf[h] & 8 || !(kf[h] & 4)) feat.push(ka[h], kb[h]); }
        }
        g.nf = feat.length / 2 - g.f0;
      }
      /* element edges that no triangle side carries (say, corner-to-corner lines over split sides) are drawn as separate lines */
      for (const g of this.groups) { g.l0 = loose.length / 2; const s = groups.find((q) => q.part === g.part && q.line && q.tri && q.tri.length === 3 * g.nt); if (s) for (let i = 0; i < s.line.length; i += 2) if (!(kf[find(s.line[i], s.line[i + 1])] & 2)) loose.push(s.line[i], s.line[i + 1]); g.nl = loose.length / 2 - g.l0; }
      this.feat = Uint32Array.from(feat); this.loose = Uint32Array.from(loose);
    }
    /* nearest surface nodes, through a bucket grid built on first use */
    grid() {
      if (this._g) return this._g;
      const { X, tri } = this, used = new Uint8Array(this.nn), ids = [], box = [1e30, 1e30, 1e30, -1e30, -1e30, -1e30];
      const add = (n) => { if (!used[n]) { used[n] = 1; ids.push(n); grow(box, X, 3 * n); } };
      for (let i = 0; i < tri.length; i++) add(tri[i]); for (let i = 0; i < this.beam.node.length; i++) add(this.beam.node[i]);
      const d = [0, 1, 2].map((k) => Math.max(box[3 + k] - box[k], 1e-12)), h = Math.max(Math.sqrt((d[0] * d[1] + d[1] * d[2] + d[0] * d[2]) / Math.max(1, ids.length)) * 1.6, Math.max(...d) / 200);
      const n = d.map((x) => Math.max(1, Math.ceil(x / h))), key = (i) => { const c = [0, 1, 2].map((k) => clamp(Math.floor((X[3 * i + k] - box[k]) / h), 0, n[k] - 1)); return c[0] + n[0] * (c[1] + n[1] * c[2]); };
      const start = new Int32Array(n[0] * n[1] * n[2] + 1), list = new Int32Array(ids.length); for (const i of ids) start[key(i) + 1]++; for (let i = 1; i < start.length; i++) start[i] += start[i - 1];
      const at = start.slice(); for (const i of ids) list[at[key(i)]++] = i;
      return (this._g = { box, h, n, start, list, ids: Int32Array.from(ids) });
    }
    near(p, k) { // p relative to org ; k nearest nodes as [[d2, node]...]
      const { X } = this, g = this.grid(), out = []; if (!g.list.length) return out;
      const c = [0, 1, 2].map((q) => clamp(Math.floor((p[q] - g.box[q]) / g.h), 0, g.n[q] - 1)), far = Math.max(...g.n);
      for (let r = 0; r <= far; r++) {
        if (out.length >= k && out[k - 1][0] < ((r - 1) * g.h) ** 2) break;
        for (let z = c[2] - r; z <= c[2] + r; z++) { if (z < 0 || z >= g.n[2]) continue; for (let y = c[1] - r; y <= c[1] + r; y++) { if (y < 0 || y >= g.n[1]) continue; const rim = Math.abs(z - c[2]) === r || Math.abs(y - c[1]) === r; for (let x = c[0] - r; x <= c[0] + r; x += rim || !r ? 1 : 2 * r) { if (x < 0 || x >= g.n[0]) continue; const q = x + g.n[0] * (y + g.n[1] * z);
          for (let i = g.start[q]; i < g.start[q + 1]; i++) { const m = g.list[i], d = (X[3 * m] - p[0]) ** 2 + (X[3 * m + 1] - p[1]) ** 2 + (X[3 * m + 2] - p[2]) ** 2; if (out.length < k || d < out[out.length - 1][0]) { let j = out.length; while (j && out[j - 1][0] > d) j--; out.splice(j, 0, [d, m]); if (out.length > k) out.pop(); } } } } }
      }
      return out;
    }
    group(part) { return this.groups.find((g) => g.part === part); }
    groupAt(t) { let a = 0, b = this.groups.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (this.groups[m].t0 <= t) a = m; else b = m - 1; } while (a && !this.groups[a].nt) a--; return this.groups[a]; }
  }
  function grow(b, X, i) { for (let k = 0; k < 3; k++) { const x = X[i + k]; if (x < b[k]) b[k] = x; if (x > b[3 + k]) b[3 + k] = x; } }

  /* ---------- symbol shapes. z runs along the symbol's direction, length 1; k says how a vertex moves when the shape is stretched ---------- */
  const SHAPES = (() => {
    const tri = (o, a, b, c, na, nb, nc, ka, kb, kc) => { o.push(...a, ...na, ka, ...b, ...nb, kb, ...c, ...nc, kc); };
    const quad = (o, a, b, c, d, n, k) => { tri(o, a, b, c, n, n, n, k[0], k[1], k[2]); tri(o, a, c, d, n, n, n, k[0], k[2], k[3]); };
    const N = 14, ring = (r, z) => Array.from({ length: N + 1 }, (_, i) => { const a = (2 * Math.PI * i) / N; return [r * Math.cos(a), r * Math.sin(a), z]; });
    const lathe = (o, r0, z0, r1, z1, k0, k1, capped) => { // frustum
      const A = ring(r0, z0), B = ring(r1, z1), s = (r0 - r1) / Math.hypot(r0 - r1, z1 - z0), c = Math.sqrt(1 - s * s);
      for (let i = 0; i < N; i++) { const n = (j) => { const a = (2 * Math.PI * j) / N; return [c * Math.cos(a), c * Math.sin(a), s]; }; tri(o, A[i], A[i + 1], B[i + 1], n(i), n(i + 1), n(i + 1), k0, k0, k1); if (r1 > 0) tri(o, A[i], B[i + 1], B[i], n(i), n(i + 1), n(i), k0, k1, k1);
        if (capped !== 0) { const d = [0, 0, -1]; if (r0 > 0) tri(o, [0, 0, z0], A[i + 1], A[i], d, d, d, k0, k0, k0); const u = [0, 0, 1]; if (r1 > 0) tri(o, [0, 0, z1], B[i], B[i + 1], u, u, u, k1, k1, k1); } }
    };
    const box = (o, c, h, slant, k) => { // slant shifts x with height
      const p = (x, y, z) => [c[0] + x * h[0] + (slant || 0) * z, c[1] + y * h[1], c[2] + z * h[2]], K = [k || 0, k || 0, k || 0, k || 0], l = Math.hypot(h[2], slant || 0);
      quad(o, p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1), [0, 0, 1], K); quad(o, p(-1, 1, -1), p(1, 1, -1), p(1, -1, -1), p(-1, -1, -1), [0, 0, -1], K);
      quad(o, p(1, -1, -1), p(1, 1, -1), p(1, 1, 1), p(1, -1, 1), [h[2] / l, 0, -(slant || 0) / l], K); quad(o, p(-1, 1, -1), p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), [-h[2] / l, 0, (slant || 0) / l], K);
      quad(o, p(1, 1, -1), p(-1, 1, -1), p(-1, 1, 1), p(1, 1, 1), [0, 1, 0], K); quad(o, p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1), [0, -1, 0], K);
    };
    const ball = (o, c, r, k) => { const m = 8, at = (i, j) => { const a = (Math.PI * i) / m, b = (2 * Math.PI * j) / N; return [Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a)]; }, pt = (n) => [c[0] + r * n[0], c[1] + r * n[1], c[2] + r * n[2]]; for (let i = 0; i < m; i++) for (let j = 0; j < N; j++) { const a = at(i, j), b = at(i + 1, j), d = at(i + 1, j + 1), e = at(i, j + 1); tri(o, pt(a), pt(b), pt(d), a, b, d, k, k, k); tri(o, pt(a), pt(d), pt(e), a, d, e, k, k, k); } };
    const tube = (o, P, r, K) => { // sweep a circle along points; K: stretch weight per point
      const M = 7, F = []; let u = null;
      for (let i = 0; i < P.length; i++) { const t = unit(sub(P[Math.min(i + 1, P.length - 1)], P[Math.max(i - 1, 0)])); u = u ? unit(sub(u, t.map((x) => x * dot(u, t)))) : perp(t); const w = cross(t, u); F.push(Array.from({ length: M + 1 }, (_, j) => { const a = (2 * Math.PI * j) / M; return [0, 1, 2].map((q) => Math.cos(a) * u[q] + Math.sin(a) * w[q]); })); }
      const pt = (i, j) => [0, 1, 2].map((q) => P[i][q] + r * F[i][j][q]);
      for (let i = 0; i + 1 < P.length; i++) for (let j = 0; j < M; j++) { const k = K ? K(i) : 0, l = K ? K(i + 1) : 0; tri(o, pt(i, j), pt(i, j + 1), pt(i + 1, j + 1), F[i][j], F[i][j + 1], F[i + 1][j + 1], k, k, l); tri(o, pt(i, j), pt(i + 1, j + 1), pt(i + 1, j), F[i][j], F[i + 1][j + 1], F[i + 1][j], k, l, l); }
    };
    const cone = (o, tip, dir, r, l, k) => { const s = [], d = unit(dir), x = perp(d), y = cross(d, x); lathe(s, r, -l, 0, 0, k, k); for (let i = 0; i < s.length; i += 7) { const p = [s[i], s[i + 1], s[i + 2]], n = [s[i + 3], s[i + 4], s[i + 5]], f = (v) => [0, 1, 2].map((q) => v[0] * x[q] + v[1] * y[q] + v[2] * d[q]); const P = f(p), M = f(n); o.push(P[0] + tip[0], P[1] + tip[1], P[2] + tip[2], ...M, s[i + 6]); } };
    const make = (f) => { const o = []; f(o); return new Float32Array(o); };
    const arrow = (o, r, R, h) => { lathe(o, r, 0, r, 1 - h * 0.95, 0, 1); lathe(o, R, 1 - h, 0, 1, 1, 1); };
    return {
      arrow: make((o) => arrow(o, 0.036, 0.115, 0.34)),
      vector: make((o) => arrow(o, 0.06, 0.2, 0.42)),
      push: make((o) => { arrow(o, 0.036, 0.115, 0.34); box(o, [0, 0, 0.02], [0.17, 0.17, 0.025]); }),
      double: make((o) => { lathe(o, 0.05, -0.3, 0.05, 0.3, -0.5, 0.5); lathe(o, 0.15, 0.2, 0, 0.5, 0.5, 0.5); cone(o, [0, 0, -0.5], [0, 0, -1], 0.15, 0.3, -0.5); }),
      squeeze: make((o) => { lathe(o, 0.05, 0.25, 0.05, 0.5, 0, 0.5); lathe(o, 0.05, -0.5, 0.05, -0.25, -0.5, 0); cone(o, [0, 0, 0.02], [0, 0, -1], 0.15, 0.3, 0); cone(o, [0, 0, -0.02], [0, 0, 1], 0.15, 0.3, 0); }),
      fixed: make((o) => { box(o, [0, 0, 0.09], [0.52, 0.52, 0.07]); for (const x of [-0.42, -0.14, 0.14, 0.42]) box(o, [x + 0.08, 0, 0.38], [0.05, 0.5, 0.22], 0.12); }),
      roller: make((o) => { for (const x of [-0.33, 0, 0.33]) { const s = []; lathe(s, 0.155, -0.5, 0.155, 0.5, 0, 0); for (let i = 0; i < s.length; i += 7) o.push(s[i] + x, s[i + 2], s[i + 1] + 0.17, s[i + 3], s[i + 5], s[i + 4], 0); } box(o, [0, 0, 0.42], [0.55, 0.55, 0.07]); }),
      pin: make((o) => { cone(o, [0, 0, 0], [0, 0, -1], 0.4, 0.7, 0); box(o, [0, 0, 0.77], [0.4, 0.4, 0.07]); }),
      moment: make((o) => { const P = []; for (let i = 0; i <= 30; i++) { const a = -0.5 + (4.9 * i) / 30; P.push([0.42 * Math.cos(a), 0.42 * Math.sin(a), 0]); } tube(o, P, 0.04); const e = -0.5 + 4.9 + 0.42; cone(o, [0.42 * Math.cos(e), 0.42 * Math.sin(e), 0], [-Math.sin(e - 0.2), Math.cos(e - 0.2), 0], 0.12, 0.3, 0); lathe(o, 0.02, -0.34, 0.02, 0.34, 0, 0); ball(o, [0, 0, 0], 0.06, 0); }),
      temp: make((o) => { ball(o, [0, 0, 0.2], 0.2, 0); lathe(o, 0.1, 0.3, 0.1, 0.88, 0, 0); ball(o, [0, 0, 0.88], 0.1, 0); }),
      spring: make((o) => { const P = [[0, 0, 0]], K = 110; for (let i = 0; i <= K; i++) { const t = i / K, a = 2 * Math.PI * 7 * t, r = 0.34 * Math.min(1, t * 9, (1 - t) * 9); P.push([r * Math.cos(a), r * Math.sin(a), 0.14 + 0.72 * t]); } P.push([0, 0, 1]); tube(o, P, 0.045, (i) => P[i][2]); }),
      damper: make((o) => { lathe(o, 0.05, 0, 0.05, 0.42, 0, 0.45); lathe(o, 0.26, 0.36, 0.26, 0.7, 0.4, 0.6); lathe(o, 0.05, 0.7, 0.05, 1, 0.6, 1); }),
      point: make((o) => ball(o, [0, 0, 0], 0.5, 0)),
      mass: make((o) => { ball(o, [0, 0, 0.5], 0.36, 0); const P = []; for (let i = 0; i <= 28; i++) { const a = (2 * Math.PI * i) / 28; P.push([0.5 * Math.cos(a), 0.5 * Math.sin(a), 0.5]); } tube(o, P, 0.05); }),
      bolt: make((o) => { const s = []; for (let i = 0; i < 6; i++) { const a = (Math.PI * i) / 3, b = a + Math.PI / 3, r = 0.36, p = (x, z) => [r * Math.cos(x), r * Math.sin(x), z], n = [Math.cos(a + Math.PI / 6), Math.sin(a + Math.PI / 6), 0]; quad(s, p(a, 0.3), p(b, 0.3), p(b, 0.56), p(a, 0.56), n, [0, 0, 0, 0]); tri(s, [0, 0, 0.56], p(a, 0.56), p(b, 0.56), [0, 0, 1], [0, 0, 1], [0, 0, 1], 0, 0, 0); tri(s, [0, 0, 0.3], p(b, 0.3), p(a, 0.3), [0, 0, -1], [0, 0, -1], [0, 0, -1], 0, 0, 0); } for (const x of s) o.push(x); lathe(o, 0.17, -0.6, 0.17, 0.32, 0, 0); for (let i = 0; i < 4; i++) lathe(o, 0.17, -0.56 + 0.12 * i, 0.22, -0.5 + 0.12 * i, 0, 0); }),
      wave: make((o) => { const P = []; for (let i = 0; i <= 34; i++) { const t = i / 34; P.push([0.13 * Math.sin(t * Math.PI * 4) * Math.min(1, (1 - t) * 6), 0, 0.72 * t]); } tube(o, P, 0.036); lathe(o, 0.115, 0.68, 0, 1, 0, 0); }),
      joint: make((o) => { lathe(o, 0.13, -0.6, 0.13, 0.6, 0, 0); for (const z of [-0.3, 0.3]) lathe(o, 0.27, z - 0.12, 0.27, z + 0.12, 0, 0); })
    };
  })();
  /* pixel size, extra dot size etc. for each kind the app may ask for; other names fall back to a dot */
  const KIND = {
    arrow: { n: 1, s: 60, c: '#cf4a2c' }, force: { g: 'arrow', n: 1, s: 60, c: '#cf4a2c' }, pressure: { g: 'arrow', s: 38, c: '#cf4a2c' }, gravity: { g: 'arrow', n: 1, s: 70, c: '#c2912a' }, accel: { g: 'arrow', n: 1, s: 70, c: '#c2912a' }, disp: { g: 'push', s: 44, c: '#2f73c0' }, flux: { g: 'arrow', s: 38, c: '#d9772b' }, wave: { s: 38, c: '#3a93a8' }, convection: { g: 'wave', s: 38, c: '#3a93a8' },
    fixed: { s: 27, c: '#2f73c0' }, roller: { s: 26, c: '#2f73c0' }, pin: { s: 28, c: '#2f73c0' }, moment: { n: 1, s: 56, c: '#b8407c' }, rotvel: { g: 'moment', n: 1, s: 70, c: '#c2912a' }, temp: { s: 30, c: '#d9772b' }, spring: { s: 40, c: '#4d8a4a' }, damper: { s: 40, c: '#4d8a4a' }, point: { n: 1, s: 9, c: '#6b5fb5' }, mass: { n: 1, s: 24, c: '#6b5fb5' }, bolt: { n: 1, s: 40, c: '#8a6d2f' }, joint: { n: 1, s: 34, c: '#4d8a4a' }, double: { s: 40, c: '#cf4a2c' }, squeeze: { s: 40, c: '#2f73c0' }, axes: { n: 1, s: 46, c: '#888' }
  };
  const AX = ['#cb4b3f', '#3f8f50', '#4273c8'], SUPPORT = { fixed: 1, roller: 1, pin: 1 };

  const OPTS = {
    mode: 'geometry', pickKind: 'face', zoomBox: false, leftDrag: 'select', dragSelect: 'box', probeMode: false,
    persp: false, orbitStyle: 'free', edges: 'auto', hiddenLines: false, display: 'shaded', ground: 'shadow', showNodes: false,
    legend: true, legendSide: 'left', triad: true, scaleBar: true, labels: true, symbolScale: 1, animate: true
  };
  const VIEWS = { iso: [[1, -1, 1], [0, 0, 1]], x: [[1, 0, 0], [0, 0, 1]], '-x': [[-1, 0, 0], [0, 0, 1]], y: [[0, 1, 0], [0, 0, 1]], '-y': [[0, -1, 0], [0, 0, 1]], z: [[0, 0, 1], [0, 1, 0]], '-z': [[0, 0, -1], [0, -1, 0]] };
  const FOV = (30 * Math.PI) / 180;
  const UNITS = { tX: 0, tU: 1, tU2: 2, tN: 3, tTri: 4, tInfo: 5, tFace: 6, tVal: 7, tVal2: 8, tCorner: 9, tLut: 10, tSrc: 11 };
  const UINT = { tTri: 1, tInfo: 1, tCorner: 1 };

  class Viewer {
    constructor(canvas, overlay, opts) {
      this.canvas = canvas; this.overlay = overlay || null; this._o = Object.assign({}, OPTS, opts || {}); this._ev = {};
      const gl = (this.gl = canvas.getContext('webgl2', { antialias: true, alpha: false, depth: true, stencil: true, powerPreference: 'high-performance' }));
      if (!gl) TR.fail('This browser can’t draw the 3D view.', 'Turn on hardware acceleration in the browser’s settings, or open Cribwork in a current Chrome, Edge, Firefox or Safari.');
      this.W = 1; this.H = 1; this.dpr = 1; this._q = 1; this._mem = { tex: 0, buf: 0, nTex: 0, nBuf: 0 };
      this.cam = { t: [0, 0, 0], R: lookR(...VIEWS.iso), h: 0.1 };
      this._parts = []; this._style = new Map(); this._geo = null; this._mesh = null; this._f = null; this._def = null; this._ph = { a: 0, b: 0, ua: null, ub: null, c: 1, d: 0, va: null, vb: null }; this._defV = 0;
      this._sel = []; this._hot = null; this._hi = []; this._tint = 1; this._sym = []; this._vec = null; this._probes = []; this._ext = null; this._sec = null; this._cap = null; this._sheets = [];
      this._insets = { top: 0, right: 0, bottom: 0, left: 0 }; this._unit = { s: 'mm', k: 1000 }; this._gpuReset(); this._labels = []; this._pt = new Map();
      this.setTheme({}); this._hud(); this._listen(); this._resize(); this.invalidate();
    }

    /* ---------- events ---------- */
    on(name, fn) { (this._ev[name] = this._ev[name] || []).push(fn); return () => this.off(name, fn); }
    off(name, fn) { this._ev[name] = (this._ev[name] || []).filter((f) => f !== fn); }
    _emit(name, d) { let keep = true; for (const f of (this._ev[name] || []).slice()) if (f(d) === false) keep = false; return keep; }

    /* ---------- what to show ---------- */
    setTheme(t) {
      this._theme = Object.assign({ bg0: '#eef1f3', bg1: '#cfd7dc', ink: '#1c2529', accent: '#0f6f8f', sel: '#2f9e5b', hover: '#f0a63a', edge: '#1d272c', font: '12px/1.35 system-ui, sans-serif' }, this._theme, t);
      const s = this.overlay && this.overlay.style;
      if (s) { const T = this._theme, dark = (this._dark = luma(rgb(T.bg1)) < 0.4); for (const k of ['ink', 'accent', 'sel', 'hover', 'edge']) s.setProperty('--tv-' + k, T[k]); s.setProperty('--tv-paper', hex(mix(rgb(T.bg0), dark ? [0.1, 0.12, 0.14] : [1, 1, 1], dark ? 0.25 : 0.7))); s.setProperty('--tv-halo', hex(mix(rgb(T.bg0), rgb(T.bg1), 0.5))); s.setProperty('--tv-font', /\d/.test(T.font) ? T.font : '12px/1.35 ' + T.font); }
      this._tint++; this._symDirty = true; this._hudDirty = true; this.invalidate();
    }
    setUnits(u) { this._unit = typeof u === 'string' ? { s: TR.unit('length', u)[0], k: TR.unit('length', u)[1] } : { s: u.symbol, k: u.factor }; this._hudDirty = true; this.invalidate(); }
    setInsets(i) { Object.assign(this._insets, i); this._hudDirty = true; this.invalidate(); }

    setParts(parts) {
      parts = parts || [];
      const old = this._parts, eq = (a, b) => { if (a === b) return true; if (!a || !b || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
      const same = this._geo && old.length === parts.length && parts.every((p, i) => { const q = old[i], e = p.edges || [], f = q.edges || []; return p.id === q.id && p.kind === q.kind && eq(p.T, q.T) && eq(p.TF, q.TF) && eq(p.V, q.V) && e.length === f.length && e.every((x, j) => x.id === f[j].id && eq(x.P, f[j].P)) && (p.verts || []).length === (q.verts || []).length; });
      this._parts = parts; this._style.clear();
      for (const p of parts) this._style.set(p.id, { visible: p.visible !== false, color: p.color || '#9aa5a8', alpha: p.alpha == null ? 1 : p.alpha, kind: p.kind, radius: p.radius || 0, name: p.name });
      if (!same) this._makeGeo();
      this._tint++; this._shadowDirty = this._symDirty = this._labDirty = true; this.invalidate(); this._firstFit();
    }
    /* change looks without rebuilding: { visible, color, alpha } */
    setPartStyle(id, s) { const o = this._style.get(id); if (o) { Object.assign(o, s); this._shadowDirty = this._symDirty = true; this.invalidate(); } }
    _makeGeo() {
      if (this._geo) this._dropSurf(this._geo.surf);
      this._geo = null; this._drop('edgeB'); this._drop('vertB'); this._hot = null;
      const ps = this._parts; if (!ps.length) return;
      let nv = 0; const box = [1e30, 1e30, 1e30, -1e30, -1e30, -1e30];
      for (const p of ps) { const V = p.V || []; nv += V.length / 3; for (let i = 0; i < V.length; i += 3) grow(box, V, i); for (const e of p.edges || []) for (let i = 0; i < e.P.length; i += 3) grow(box, e.P, i); for (const v of p.verts || []) grow(box, v.p, 0); }
      const org = box[0] > box[3] ? [0, 0, 0] : [0, 1, 2].map((k) => (box[k] + box[3 + k]) / 2), X = new Float64Array(3 * nv), groups = []; let v0 = 0;
      for (const p of ps) { const V = p.V || [], T = p.T || [], t = new Uint32Array(T.length); X.set(V, 3 * v0); for (let i = 0; i < t.length; i++) t[i] = T[i] + v0; groups.push({ part: p.id, tri: t, face: p.TF }); v0 += V.length / 3; }
      const surf = new Surf(X, groups, org, false);
      /* edges as one list of segments, vertices as one list of points */
      const E = [], seg = [], segE = [], VV = [], rng = new Map();
      for (const p of ps) {
        const s0 = segE.length;
        for (const e of p.edges || []) { const i = E.length, P = e.P; E.push({ part: p.id, id: e.id, P, s0: segE.length, line: p.kind === 'line' }); for (let k = 0; k + 5 < P.length; k += 3) { seg.push(P[k] - org[0], P[k + 1] - org[1], P[k + 2] - org[2], P[k + 3] - org[0], P[k + 4] - org[1], P[k + 5] - org[2]); segE.push(i); } E[i].n = segE.length - E[i].s0; }
        rng.set(p.id, [s0, segE.length - s0]);
        for (const v of p.verts || []) VV.push({ part: p.id, id: v.id, p: v.p });
      }
      for (const g of surf.groups) if (!g.nt && ps.find((p) => p.id === g.part)) { const [s, n] = rng.get(g.part); for (let i = 6 * s; i < 6 * (s + n); i += 3) grow(g.box, seg, i); }
      this._geo = { surf, org, edges: E, seg: new Float32Array(seg), segE: Int32Array.from(segE), verts: VV, rng };
    }
    setMesh(m) {
      if (this._mesh) this._dropSurf(this._mesh);
      this._drop('beamB'); this._drop('featB'); this._drop('looseB'); this._drop('nodeB'); this._dropDef(); this._mesh = null; this._hot = null; this._cap = null; this._dropCap();
      if (m) {
        const box = [1e30, 1e30, 1e30, -1e30, -1e30, -1e30];
        for (const g of m.groups) { const a = g.tri && g.tri.length ? g.tri : g.line || []; for (let i = 0; i < a.length; i++) grow(box, m.X, 3 * a[i]); }
        this._mesh = new Surf(m.X, m.groups.map((g) => Object.assign({}, g, { tri: U32(g.tri), line: U32(g.line), corner: U32(g.corner), lcorner: U32(g.lcorner) })), box[0] > box[3] ? [0, 0, 0] : [0, 1, 2].map((k) => (box[k] + box[3 + k]) / 2), true);
      }
      this._f = null; this._def = null; this._setPhase(); this._tint++; this._shadowDirty = this._symDirty = this._labDirty = this._hudDirty = true; this.invalidate(); this._firstFit();
    }
    _firstFit() { if (!this._fitted && this._bounds().r > 0) { this._fitted = true; this.fit(false); } }

    setField(f) {
      this._f = f ? Object.assign({ kind: 'node', bands: 9, style: 'bands', map: 'clear', unitScale: 1, unitOffset: 0, unit: '', title: '', digits: 4 }, f) : null;
      if (this._f && this._f.cats) { const n = this._f.cats.length; Object.assign(this._f, { bands: n, min: -0.5, max: n - 0.5, style: 'bands' }); }
      this._setPhase(); this._hudDirty = true; this._lutKey = null; this.invalidate();
    }
    setDeform(d) {
      const o = this._def; this._def = d ? Object.assign({ scale: 1, undeformed: 'none' }, d) : null;
      if (d && (!o || o.u !== d.u || o.ui !== d.ui)) { let m = 0; const u = d.u, w = d.ui; for (let i = 0; i < u.length; i += 3) { const a = u[i] * u[i] + u[i + 1] * u[i + 1] + u[i + 2] * u[i + 2] + (w ? w[i] * w[i] + w[i + 1] * w[i + 1] + w[i + 2] * w[i + 2] : 0); if (a > m) m = a; } this._def.umax = Math.sqrt(m); }
      else if (d) this._def.umax = o.umax;
      if (this._play && !d) this._play = null;
      this._setPhase(); this.invalidate();
    }
    /* a scale that makes the largest movement about 8% of the model's size */
    static autoScale(u, X) { let m = 0; const b = [1e30, 1e30, 1e30, -1e30, -1e30, -1e30]; for (let i = 0; i < u.length; i += 3) { m = Math.max(m, u[i] ** 2 + u[i + 1] ** 2 + u[i + 2] ** 2); grow(b, X, i); } return m > 0 ? (0.08 * Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2])) / Math.sqrt(m) : 1; }

    /* ---------- animation ---------- */
    play(o) {
      const now = performance.now(), old = this._play; o = Object.assign({ kind: 'sine', fps: 30, period: 2, contour: true, loop: true }, o || {});
      const n = o.kind === 'sets' ? (Array.isArray(o.frames) ? o.frames.length : o.count || 0) : 0; if (o.kind === 'sets' && !n) return;
      if (o.kind === 'sets') o.rate = o.rate || Math.max(1, Math.min(o.fps, n / Math.max(o.seconds || Math.min(6, Math.max(2, n / 12)), 0.1)));
      this._play = { o, n, x: old && old.o.kind === o.kind ? old.x : 0, last: now, shown: -1, run: true }; this.invalidate();
    }
    pause() { if (this._play) { this._play.run = !this._play.run; this._play.last = performance.now(); this.invalidate(); } }
    /* sine and ramp: x is the phase in radians. sets: x is a set number and may lie between two */
    seek(x) { if (!this._play) this._play = { o: { kind: 'sine', fps: 30, period: 2, contour: true, loop: true }, n: 0 }; Object.assign(this._play, { x, run: false }); this._setPhase(); this.invalidate(); }
    stop() { if (!this._play) return; this._play = null; this._setPhase(); this._hudDirty = true; this.invalidate(); }
    get playing() { return !!(this._play && this._play.run); }
    _tick(now) {
      const p = this._play; if (!p || !p.run) return; const dt = Math.min(0.25, (now - p.last) / 1000); p.last = now;
      if (p.o.kind === 'sets') { p.x += dt * p.o.rate; if (p.x > p.n - 1) { if (p.o.loop) p.x = p.x > p.n - 1 + 0.4 * p.o.rate ? 0 : p.x; else { p.x = p.n - 1; p.run = false; } } } // rest a moment on the last set
      else p.x = (p.x + (dt * 2 * Math.PI) / p.o.period) % (2 * Math.PI);
      this._setPhase();
      const i = p.n ? Math.min(p.n - 1, Math.round(p.x)) : 0; if (p.n && i !== p.shown) { p.shown = i; this._emit('frame', { index: i, count: p.n, label: (this._frame(i) || {}).label }); }
    }
    _frame(i) { const f = this._play.o.frames; return typeof f === 'function' ? f(i) : f[i]; }
    /* works out which displacement and value sets are mixed, and by how much */
    _setPhase() {
      const d = this._def, f = this._f, p = this._play, h = { a: 0, b: 0, ua: null, ub: null, c: 1, d: 0, va: f ? f.v : null, vb: null };
      if (d) { h.ua = d.u; h.a = d.scale; }
      if (p && p.o.kind === 'sets') {
        const x = clamp(p.x, 0, p.n - 1), i = Math.min(Math.floor(x), p.n - 1), t = p.o.smooth === false ? 0 : x - i, A = this._frame(i), B = t > 0 ? this._frame(i + 1) : null, s = d ? d.scale : p.o.scale || 0;
        h.ua = A.u || h.ua; h.a = s * (1 - t); if (B && B.u) { h.ub = B.u; h.b = s * t; } else h.a = s;
        if (f && A.v) { h.va = A.v; if (B && B.v) { h.vb = B.v; h.c = 1 - t; h.d = t; } }
      } else if (p && d) {
        const x = p.x, c = Math.cos(x), s = Math.sin(x);
        if (d.ui) { h.a = d.scale * c; h.ub = d.ui; h.b = -d.scale * s; if (f && f.vi && p.o.contour) { h.c = c; h.vb = f.vi; h.d = -s; } }
        else { const k = p.o.kind === 'ramp' ? 0.5 - 0.5 * c : s; h.a = d.scale * k; if (f && p.o.contour) h.c = f.min >= 0 ? Math.abs(k) : f.kind && f.max <= 0 ? Math.abs(k) : k; }
      }
      this._ph = h; this._defV++; this._idDirty = true;
    }
    _defOn() { return !!(this._mesh && this._ph.ua && this._o.mode !== 'geometry' && this._o.mode !== 'mesh' && (this._ph.a || this._ph.b)); }
    /* a node's movement now, metres */
    _move(n) { const h = this._ph, i = 3 * n, a = h.ua, b = h.ub; if (!a) return [0, 0, 0]; return b ? [h.a * a[i] + h.b * b[i], h.a * a[i + 1] + h.b * b[i + 1], h.a * a[i + 2] + h.b * b[i + 2]] : [h.a * a[i], h.a * a[i + 1], h.a * a[i + 2]]; }

    /* ---------- scopes, marks ---------- */
    setSelection(items) { this._sel = items || []; this._marksDirty(); }
    setHighlight(list) { this._hi = list || []; this._labDirty = true; this._marksDirty(); }
    _marksDirty() { this._tint++; this._markB = null; this.invalidate(); }
    setSymbols(list) { this._sym = list || []; this._symDirty = this._labDirty = true; this.invalidate(); }
    /* {vec:3 per node} or {p:3n, d:3n}; px longest arrow, density 0..1, style 'vector'|'double' , color (else coloured by size) */
    setVectors(o) { this._vec = o || null; this._symDirty = true; this.invalidate(); }
    setProbes(list) { this._probes = list || []; this._labDirty = true; this.invalidate(); }
    setExtremes(e) { this._ext = e || null; this._labDirty = true; this.invalidate(); }
    setSection(list) { this._sec = list && list.length ? list.slice(0, 4).map((s) => ({ o: s.o.slice(), n: unit(s.n), flip: !!s.flip, color: s.color })) : null; this._cap = null; this._dropCap(); this._idDirty = this._hudDirty = this._shadowDirty = true; this._secKey = null; this.invalidate(); }
    /* the cut from TR.post.slice: {pos:3 per corner, val?, tri?, u?, edge?} or an array of them, one for each plane */
    setCap(c) { this._cap = c ? (Array.isArray(c) ? c : [c]).filter((q) => q && q.pos) : null; if (this._cap && !this._cap.length) this._cap = null; this._dropCap(); this.invalidate(); }
    _dropCap() { this._drop('capB'); this._drop('capL'); this._drop('capS'); }
    /* extra surfaces, for iso surfaces: [{pos, tri?, val?, u?, color, alpha}] */
    setSheets(l) { this._sheets = l || []; this._drop('sheetB'); this.invalidate(); }

    /* ---------- camera ---------- */
    getCamera() { const c = this.cam; return { t: c.t.slice(), R: c.R.slice(), h: c.h, persp: this._o.persp }; }
    setCamera(c, smooth) { if (c.persp != null) this._o.persp = c.persp; this._go({ t: c.t || this.cam.t, R: c.R || this.cam.R, h: c.h || this.cam.h }, smooth); }
    view(name, o) { const v = VIEWS[name] || VIEWS.iso; this.lookFrom(v[0], v[1], o); }
    /* dir points from the model to the eye */
    lookFrom(dir, up, o) { const R = lookR(dir, up || [0, 0, 1]), c = this._fitCam(R); if (o && o.fit === false) { c.t = this.cam.t; c.h = this.cam.h; } this._go(c, !(o && o.smooth === false)); }
    /* everything visible, or just the given items */
    fit(smooth, items) { if (Array.isArray(smooth)) { items = smooth; smooth = true; } this._go(this._fitCam(this.cam.R, items), smooth !== false); }
    zoom(k) { this._go({ t: this.cam.t, R: this.cam.R, h: this.cam.h * k }, true); }
    _go(c, smooth) {
      const reduce = globalThis.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!smooth || !this._o.animate || reduce) { this._tween = null; this.cam = { t: c.t.slice(), R: c.R.slice(), h: c.h }; this._moved(); return; }
      this._tween = { t0: performance.now(), a: { t: this.cam.t, q: toQ(this.cam.R), h: this.cam.h }, b: { t: c.t.slice(), q: toQ(c.R), h: c.h, R: c.R.slice() } }; this.invalidate();
    }
    _tweenStep(now) {
      const w = this._tween; if (!w) return; const x = clamp((now - w.t0) / 420, 0, 1), k = x * x * x * (x * (6 * x - 15) + 10);
      if (x >= 1) { this.cam = { t: w.b.t, R: w.b.R, h: w.b.h }; this._tween = null; }
      else this.cam = { t: mix(w.a.t, w.b.t, k), R: fromQ(slerp(w.a.q, w.b.q, k)), h: w.a.h * Math.pow(w.b.h / w.a.h, k) };
      this._moved();
    }
    _moved() { this._idDirty = true; this.invalidate(); this._emit('viewchange', this.getCamera()); }
    _surf() { return this._o.mode !== 'geometry' && this._mesh ? this._mesh : this._geo ? this._geo.surf : null; }
    _vis(id) { const s = this._style.get(id); return !s || s.visible !== false; }
    /* ball around everything visible, in world metres */
    _bounds() {
      const s = this._surf(), b = [1e30, 1e30, 1e30, -1e30, -1e30, -1e30]; if (!s) return { c: [0, 0, 0], r: 0, box: null };
      for (const g of s.groups) if (this._vis(g.part) && g.box[0] <= g.box[3]) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], g.box[k] + s.org[k]); b[3 + k] = Math.max(b[3 + k], g.box[3 + k] + s.org[k]); }
      if (b[0] > b[3]) return { c: s.org.slice(), r: 0, box: null };
      const e = this._def && this._o.mode === 'result' ? this._def.umax * Math.abs(this._def.scale) : 0;
      return { c: [0, 1, 2].map((k) => (b[k] + b[3 + k]) / 2), r: Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2 + e || 1e-3, box: b };
    }
    _fitCam(R, items) {
      const s = this._surf(), lo = [1e30, 1e30, 1e30], hi = [-1e30, -1e30, -1e30]; let any = false;
      const pts = [], persp = this._o.persp; let np = 0; const thin = s && s.nt > 7000 ? 1 + 2 * Math.round(Math.min(s.nt, 66000) / 7000) : 1, add = (x, y, z) => { any = true; if (persp && np++ % thin === 0) pts.push([x, y, z]); for (let k = 0; k < 3; k++) { const v = R[3 * k] * x + R[3 * k + 1] * y + R[3 * k + 2] * z; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } };
      const defo = this._defOn();
      if (items && items.length) for (const it of items) for (const p of this._pointsOf(it)) add(...p);
      if (!any && s) for (const g of s.groups) if (this._vis(g.part)) {
        const X = s.X, o = s.org, step = Math.max(1, Math.floor((3 * g.nt) / 200000)); // a sample is enough on huge models
        for (let i = 3 * g.t0; i < 3 * (g.t0 + g.nt); i += step) { const n = s.tri[i], j = 3 * n, m = defo ? this._move(n) : null; add(X[j] + o[0] + (m ? m[0] : 0), X[j + 1] + o[1] + (m ? m[1] : 0), X[j + 2] + o[2] + (m ? m[2] : 0)); }
        if (!g.nt && g.box[0] <= g.box[3]) for (let c = 0; c < 8; c++) add(g.box[c & 1 ? 3 : 0] + o[0], g.box[c & 2 ? 4 : 1] + o[1], g.box[c & 4 ? 5 : 2] + o[2]);
      }
      if (!any) return { t: [0, 0, 0], R, h: this.cam.h };
      const I = this._insets, legend = this._f && this._o.legend && this._o.mode === 'result' ? 130 : 0, l = I.left + (this._o.legendSide === 'left' ? legend : 0) + 28, r = I.right + (this._o.legendSide === 'right' ? legend : 0) + 28, t = I.top + 34, b = I.bottom + 44;
      const w = Math.max(60, this.W - l - r), hh = Math.max(60, this.H - t - b), size = Math.max((hi[0] - lo[0]) / w, (hi[1] - lo[1]) / hh, len(sub(hi, lo)) / 1e4, 1e-12) ; // world metres in one pixel
      const h = (size * this.H) / 2, c = [(lo[0] + hi[0]) / 2 - ((l - r) / 2) * size, (lo[1] + hi[1]) / 2 - ((b - t) / 2) * size, (lo[2] + hi[2]) / 2];
      if (!this._o.persp) return { t: appT(R, c), R, h };
      /* perspective: near things look larger, so measure as seen and correct a few times */
      const cam = { t: appT(R, c), R, h }; for (let k = 0; k < 6; k++) { const s2 = (2 * Math.tan(FOV / 2)) / this.H, D = cam.h / Math.tan(FOV / 2), b0 = [1e30, 1e30, -1e30, -1e30]; for (const p of pts) { const v = app3(R, sub(p, cam.t)), z = Math.max(D - v[2], D * 0.05), x = v[0] / (s2 * z), y = v[1] / (s2 * z); b0[0] = Math.min(b0[0], x); b0[1] = Math.min(b0[1], y); b0[2] = Math.max(b0[2], x); b0[3] = Math.max(b0[3], y); } const g = Math.max((b0[2] - b0[0]) / w, (b0[3] - b0[1]) / hh), px = (2 * cam.h) / this.H, m = appT(R, [((b0[0] + b0[2]) / 2 - (l - r) / 2) * px, ((b0[1] + b0[3]) / 2 - (b - t) / 2) * px, 0]); cam.t = [cam.t[0] + m[0], cam.t[1] + m[1], cam.t[2] + m[2]]; cam.h *= g; }
      return cam;
    }
    _pointsOf(it) {
      const out = [], s = this._surf(), G = this._geo; if (!s) return out;
      if (it.kind === 'face' || it.kind === 'body') { const f = s.faceIdx.get(it.part + ':' + it.id), g = s.group(it.part); if (g) for (let t = g.t0; t < g.t0 + g.nt; t++) if (it.kind === 'body' || (s.info[2 * t] & 0xfffffff) === f) for (let k = 0; k < 3; k++) { const n = s.tri[3 * t + k]; out.push([s.X[3 * n] + s.org[0], s.X[3 * n + 1] + s.org[1], s.X[3 * n + 2] + s.org[2]]); } }
      else if (it.kind === 'node' && this._mesh) { const m = this._mesh, n = it.id; if (n < m.nn) out.push([m.X[3 * n] + m.org[0], m.X[3 * n + 1] + m.org[1], m.X[3 * n + 2] + m.org[2]]); }
      if (G && (it.kind === 'edge' || (it.kind === 'body' && !out.length))) for (const e of G.edges) if (e.part === it.part && (it.kind === 'body' || e.id === it.id)) for (let i = 0; i < e.P.length; i += 3) out.push([e.P[i], e.P[i + 1], e.P[i + 2]]);
      if (G && it.kind === 'vertex') for (const v of G.verts) if (v.part === it.part && v.id === it.id) out.push([v.p[0], v.p[1], v.p[2]]);
      return out;
    }
    /* matrices for a W by H (CSS pixels) picture */
    _mats(W, H) {
      const { t, R, h } = this.cam, B = this._bounds(), asp = W / H, persp = this._o.persp, D = persp ? h / Math.tan(FOV / 2) : 0; let rad = Math.max(B.r, 1e-9) * 1.25 + (this._o.ground !== 'none' ? B.r * 0.6 : 0) + 40 * ((2 * h) / H);
      const zc = dot([R[6], R[7], R[8]], sub(B.c, t)), P = new Float32Array(16);
      if (persp) { const f = 1 / Math.tan(FOV / 2), far = Math.max(D - zc + rad, D * 1e-3), near = Math.max(D - zc - rad, far * 1e-3); P[0] = f / asp; P[5] = f; P[10] = -(far + near) / (far - near); P[11] = -1; P[14] = (-2 * far * near) / (far - near); }
      else { P[0] = 1 / (h * asp); P[5] = 1 / h; P[10] = -1 / rad; P[14] = zc / rad; P[15] = 1; }
      const view = (org) => { const o = app3(R, sub(org, t)); return new Float32Array([R[0], R[3], R[6], 0, R[1], R[4], R[7], 0, R[2], R[5], R[8], 0, o[0], o[1], o[2] - D, 1]); };
      return { W, H, R, t, h, D, P, view, persp, px: persp ? [0, (2 * Math.tan(FOV / 2)) / H] : [(2 * h) / H, 0] };
    }
    /* world point to CSS pixels: [x, y, view depth, size of a pixel there] */
    _proj(M, p) { const v = app3(M.R, sub(p, M.t)), z = v[2] - M.D, s = M.persp ? M.px[1] * -z : M.px[0]; return [M.W / 2 + v[0] / s, M.H / 2 - v[1] / s, z, s]; }
    project(p) { const q = this._proj(this._mats(this.W, this.H), p); return { x: q[0], y: q[1] }; }

    /* ---------- drawing on demand ---------- */
    invalidate() { if (!this._raf && !this._dead) this._raf = requestAnimationFrame((t) => { this._raf = 0; this._frameDraw(t); }); }
    _frameDraw() {
      if (this._dead || this._lost) return;
      const now = performance.now(), busy = this._tween || this.playing || this._drag;
      if (this._play && this._play.run && now - this._play.last < 1000 / this._play.o.fps - 3 && !this._tween && !this._drag && !this._force) { this.invalidate(); return; }
      this._force = false; this._tweenStep(now); this._tick(now);
      /* if frames come too slowly while things move, draw fewer pixels until it settles */
      if (busy && this._lastDraw && now - this._lastDraw < 1000) { const dt = now - this._lastDraw; this._slow = dt > 55 ? (this._slow || 0) + 1 : Math.max(0, (this._slow || 0) - 0.5); if (this._slow > 4 && this._q > 0.5) { this._q = Math.max(0.5, this._q - 0.25); this._slow = 0; this._resize(true); } }
      this._lastDraw = now; const t0 = performance.now(); this._draw(this.W, this.H, this.dpr * this._q); this.drawMs = performance.now() - t0; this._hudUpdate();
      clearTimeout(this._idleT); if (!busy) this._idleT = setTimeout(() => this._idle(), 140);
      if (this._tween || this.playing) this.invalidate();
    }
    _idle() { if (this._dead || this._lost) return; if (this._q < 1) { this._q = 1; this._slow = 0; this._resize(true); this.invalidate(); return; } this._occlusion(); }
    _resize(keep) {
      const c = this.canvas, W = Math.max(1, c.clientWidth || c.width), H = Math.max(1, c.clientHeight || c.height), d = Math.min(globalThis.devicePixelRatio || 1, 3);
      if (!keep && W === this.W && H === this.H && d === this.dpr) return;
      this.W = W; this.H = H; this.dpr = d; const w = Math.round(W * d * this._q), h = Math.round(H * d * this._q);
      if (c.width !== w) c.width = w; if (c.height !== h) c.height = h;
      this._idDirty = this._hudDirty = true;
    }

    /* ---------- GPU helpers ---------- */
    _gpuReset() { this._progs = {}; this._gb = {}; this._gt = {}; this._idfb = null; this._sh = null; this._dummy = null; this._lutKey = null; this._shadowDirty = this._symDirty = this._idDirty = true; this._markB = null; this._mem = { tex: 0, buf: 0, nTex: 0, nBuf: 0 }; const x = this.gl.getExtension('WEBGL_provoking_vertex'); if (x) x.provokingVertexWEBGL(x.FIRST_VERTEX_CONVENTION_WEBGL); this.gl.getExtension('EXT_color_buffer_float'); this.gl.pixelStorei(this.gl.UNPACK_ALIGNMENT, 1); }
    _prog(key) {
      let p = this._progs[key]; if (p) return p;
      const gl = this.gl, [name, ...defs] = key.split(':'), src = SRC[name], head = HEAD + defs.map((d) => '#define ' + d + '\n').join(''), pr = gl.createProgram();
      [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].forEach((t, i) => { const s = gl.createShader(t); gl.shaderSource(s, head + src[i]); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) console.error('Cribwork shader', key, gl.getShaderInfoLog(s)); gl.attachShader(pr, s); gl.deleteShader(s); });
      gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS) && !gl.isContextLost()) console.error('Cribwork shader', key, gl.getProgramInfoLog(pr));
      const loc = {}, n = gl.getProgramParameter(pr, gl.ACTIVE_UNIFORMS) || 0; for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(pr, i), k = u.name.replace('[0]', ''); loc[k] = gl.getUniformLocation(pr, u.name); }
      gl.useProgram(pr); for (const k in UNITS) if (loc[k]) gl.uniform1i(loc[k], UNITS[k]);
      return (this._progs[key] = { p: pr, u: loc });
    }
    /* data texture of n texels ; fmt r32f rgb32f r32ui rg32ui rgb10 rgba8 */
    _tex(old, fmt, arr, n) {
      const gl = this.gl, F = { r32f: [gl.R32F, gl.RED, gl.FLOAT, 1, 4], rgb32f: [gl.RGB32F, gl.RGB, gl.FLOAT, 3, 12], r32ui: [gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, 1, 4], rg32ui: [gl.RG32UI, gl.RG_INTEGER, gl.UNSIGNED_INT, 2, 8], rgb10: [gl.RGB10_A2, gl.RGBA, gl.UNSIGNED_INT_2_10_10_10_REV, 1, 4], rgba8: [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, 4, 4] }[fmt], w = n > TW ? TW : Math.max(1, n), h = Math.max(1, Math.ceil(n / TW));
      let t = old; if (t && (t.w !== w || t.h !== h || t.fmt !== fmt)) { this._delTex(t); t = null; }
      gl.activeTexture(gl.TEXTURE12);
      if (!t) {
        t = { t: gl.createTexture(), w, h, fmt, bytes: w * h * F[4] }; this._mem.tex += t.bytes; this._mem.nTex++; gl.bindTexture(gl.TEXTURE_2D, t.t); gl.texStorage2D(gl.TEXTURE_2D, 1, F[0], w, h);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      } else gl.bindTexture(gl.TEXTURE_2D, t.t);
      const rows = Math.floor(n / w), rest = n - rows * w, c = F[3];
      if (rows) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, rows, F[1], F[2], arr, 0);
      if (rest) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, rows, rest, 1, F[1], F[2], arr, rows * w * c);
      return t;
    }
    _delTex(t) { if (t) { this.gl.deleteTexture(t.t); this._mem.tex -= t.bytes; this._mem.nTex--; } }
    _buf(key, data) { this._drop(key); const gl = this.gl, b = { b: gl.createBuffer(), bytes: data.byteLength }; gl.bindBuffer(gl.ARRAY_BUFFER, b.b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW); this._mem.buf += b.bytes; this._mem.nBuf++; return (this._gb[key] = b); }
    _drop(key) { const b = this._gb && this._gb[key]; if (b) { this.gl.deleteBuffer(b.b); this._mem.buf -= b.bytes; this._mem.nBuf--; delete this._gb[key]; } }
    _dropSurf(s) { if (s && s.gpu) { for (const k in s.gpu) this._delTex(s.gpu[k]); s.gpu = null; } }
    _dropDef(all) { for (const k in this._gt) if (all || k !== 'lut') { this._delTex(this._gt[k].t); delete this._gt[k]; } }
    _surfGpu(s) {
      if (!s.gpu) { s.gpu = { X: this._tex(null, 'rgb32f', s.X, s.nn), N: this._tex(null, 'rgb10', s.N, 3 * s.nt), tri: this._tex(null, 'r32ui', s.tri, 3 * s.nt), info: this._tex(null, 'rg32ui', s.info, 2 * s.nt / 2) }; if (s.corner) s.gpu.corner = this._tex(null, 'r32ui', s.corner, 3 * s.nt); s.tintKey = -1; }
      if (s.tintKey !== this._tint) { s.gpu.face = this._tex(s.gpu.face, 'rgba8', this._tints(s), s.faces.length); s.tintKey = this._tint; }
      return s.gpu;
    }
    /* a per-node or per-corner array on the GPU, uploaded again only when the array itself changes. Two slots swap roles while sets play. */
    _dataTex(slot, arr, comp, n) {
      const g = this._gt; let e = g[slot]; if (e && e.arr === arr) return e.t;
      const twin = { U: 'U2', U2: 'U', V: 'V2', V2: 'V' }[slot]; if (g[twin] && g[twin].arr === arr) { const q = g[twin]; if (e) g[twin] = e; else delete g[twin]; g[slot] = q; return q.t; }
      let a = arr; if (comp === 1) { let bad = false; for (let i = 0; i < a.length; i++) if (!(a[i] < 1e38 && a[i] > -1e38)) { bad = true; break; } if (bad || !(a instanceof Float32Array)) { a = Float32Array.from(a); for (let i = 0; i < a.length; i++) if (!(a[i] < 1e38 && a[i] > -1e38)) a[i] = HOLE; } } else if (!(a instanceof Float32Array)) a = Float32Array.from(a);
      n = Math.min(n || Infinity, Math.floor(a.length / comp)); e = { arr, t: this._tex(e && e.t, comp === 3 ? 'rgb32f' : 'r32f', a, n) }; g[slot] = e; return e.t;
    }
    /* face colours: tagged scopes, then selection, then hover on top */
    _tints(s) {
      const c = new Float32Array(4 * s.faces.length), T = this._theme;
      const put = (it, col, a) => { if (it.kind === 'body') { s.faces.forEach((f, i) => { if (f.part === it.part) one(i, col, a); }); return; } if (it.kind !== 'face') return; const i = s.faceIdx.get(it.part + ':' + it.id); if (i !== undefined) one(i, col, a); };
      const one = (i, col, a) => { const o = 4 * i, q = c[o + 3], w = a + q * (1 - a); for (let k = 0; k < 3; k++) c[o + k] = (col[k] * a + c[o + k] * q * (1 - a)) / w; c[o + 3] = w; };
      const res = this._o.mode === 'result' && this._f ? 0.72 : 1;
      for (const h of this._hi) for (const it of h.items || []) put(it, rgb(h.color || T.accent), 0.72 * res);
      for (const it of this._sel) put(it, rgb(T.sel), 0.85 * res);
      if (this._hot) put(this._hot, rgb(T.hover), 0.5);
      const o = new Uint8Array(c.length); for (let i = 0; i < c.length; i++) o[i] = Math.round(255 * clamp(c[i], 0, 1)); return o;
    }
    _bind(k, tex) {
      const gl = this.gl; if (!this._dummy) this._dummy = { f: this._tex(null, 'rgba8', new Uint8Array(4), 1), u: this._tex(null, 'r32ui', new Uint32Array(1), 1) };
      gl.activeTexture(gl.TEXTURE0 + UNITS[k]); gl.bindTexture(gl.TEXTURE_2D, (tex || (UINT[k] ? this._dummy.u : this._dummy.f)).t);
    }
    _lut() {
      const f = this._f, key = f ? f.map + '|' + !!f.low : 'clear|'; if (this._lutKey === key) return; this._lutKey = key;
      const fn = mapFn(f && f.map, f && f.low), d = new Uint8Array(1024); for (let i = 0; i < 256; i++) { const c = fn(i / 255); for (let k = 0; k < 3; k++) d[4 * i + k] = Math.round(255 * clamp(c[k], 0, 1)); d[4 * i + 3] = 255; }
      this._gt.lut = { arr: d, t: this._tex(this._gt.lut && this._gt.lut.t, 'rgba8', d, 256) }; const gl = this.gl; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    }
    /* uniforms shared by every program. org = origin of the positions fed in, s = surface whose node tables are read */
    _use(key, C, org, s, o) {
      const gl = this.gl, pr = this._prog(key), u = pr.u; o = o || {}; gl.useProgram(pr.p);
      if (u.uView) gl.uniformMatrix4fv(u.uView, false, C.M.view(org)); if (u.uProj) gl.uniformMatrix4fv(u.uProj, false, C.M.P);
      if (u.uPx) gl.uniform2f(u.uPx, C.M.px[0] / C.dpr, C.M.px[1] / C.dpr); if (u.uHalf) gl.uniform2f(u.uHalf, C.w / 2, C.h / 2); if (u.uDpr) gl.uniform1f(u.uDpr, C.dpr); if (u.uDpx) gl.uniform1f(u.uDpx, C.dpr);
      const pl = o.planes === undefined ? this._sec : o.planes, d = new Float32Array(16); let n = 0;
      if (pl) for (const q of pl) { const g = q.flip ? 1 : -1, m = q.n; d[4 * n] = g * m[0]; d[4 * n + 1] = g * m[1]; d[4 * n + 2] = g * m[2]; d[4 * n + 3] = -g * dot(m, sub(q.o, org)); n++; }
      if (u.uNPl) gl.uniform1i(u.uNPl, n); if (u.uPl) gl.uniform4fv(u.uPl, d); if (u.uClipOrig) gl.uniform1i(u.uClipOrig, this._cap && this._cap.some((c) => c.u) ? 1 : 0); if (u.uHard) gl.uniform1i(u.uHard, o.hard ? 1 : 0);
      const h = this._ph, def = o.def !== false && s === this._mesh && s && this._defOn();
      if (u.uDef) gl.uniform4f(u.uDef, h.a, h.b, def ? 1 : 0, def && h.ub ? 1 : 0);
      if (s && u.tX) { const g = this._surfGpu(s); this._bind('tX', g.X); this._bind('tU', def ? this._dataTex('U', h.ua, 3, s.nn) : null); this._bind('tU2', def && h.ub ? this._dataTex('U2', h.ub, 3, s.nn) : null); if (u.tN) this._bind('tN', g.N); if (u.tTri) this._bind('tTri', g.tri); if (u.tInfo) this._bind('tInfo', g.info); if (u.tFace) this._bind('tFace', g.face); if (u.tCorner) this._bind('tCorner', g.corner); }
      if (u.uStyle) { const f = o.field; gl.uniform1i(u.uStyle, f ? { bands: 1, smooth: 2, iso: 3 }[f.style] || 1 : 0); if (f) { const lo = f.min, r = f.max - f.min; gl.uniform4f(u.uRange, lo, r > 0 ? 1 / r : 0, f.bands, 0); const c = f.clip || {}; if (u.uCut) gl.uniform4f(u.uCut, c.lo == null ? -1e38 : c.lo, c.hi == null ? 1e38 : c.hi, c.hide ? 1 : 0, 0); } this._lut(); this._bind('tLut', this._gt.lut.t); }
      return u;
    }
    _surfVals(u, s, f) {
      const gl = this.gl; if (!f) { gl.uniform1i(u.uValKind, 0); if (u.tVal) this._bind('tVal', null); if (u.tVal2) this._bind('tVal2', null); return; }
      const h = this._ph, k = f.kind === 'elemnode' ? 2 : f.kind === 'elem' ? 3 : 1; gl.uniform1i(u.uValKind, k); gl.uniform2f(u.uVK, h.c, h.vb ? h.d : 0);
      this._bind('tVal', this._dataTex('V', h.va, 1)); this._bind('tVal2', h.vb ? this._dataTex('V2', h.vb, 1) : null);
    }

    /* ---------- one picture ---------- */
    _draw(W, H, dpr) {
      const gl = this.gl; if (gl.isContextLost()) return;
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, M = this._mats(W, H), C = { M, w, h, dpr: w / W, W, H }, o = this._o, T = this._theme, s = this._surf(), res = o.mode === 'result' && s === this._mesh, f = res ? this._f : null;
      if (o.ground === 'shadow' && this._shadowDirty && s) this._shadow(s);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST); gl.colorMask(true, true, true, true); gl.depthMask(true); gl.stencilMask(255); gl.clearColor(0, 0, 0, 1); gl.clearDepth(1); gl.clearStencil(0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      for (let i = 0; i < 7; i++) gl.disableVertexAttribArray(i);
      let u = this._use('back', C, [0, 0, 0]); gl.depthMask(false); gl.uniform4f(u.uA, ...rgb(this._bgA || T.bg0)); gl.uniform4f(u.uB, ...rgb(this._bgB || T.bg1)); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
      if (!s) return;
      this._ground(C, M);
      const ink = rgb(T.edge), xray = o.display === 'xray', wire = o.display === 'wire', edges = o.edges === 'auto' ? (o.mode === 'mesh' ? 'mesh' : 'feature') : o.edges, elem = s === this._mesh && edges === 'mesh';
      const style = (g) => this._style.get(g.part) || { visible: true, color: '#9aa5a8', alpha: 1 }, live = s.groups.filter((g) => g.nt && style(g).visible !== false), clear = (g) => xray || style(g).alpha < 0.995;
      const look = (g) => { let c = rgb(style(g).color); if (s === this._mesh && !f) c = mix(c, [0.93, 0.95, 0.96], 0.25); if (f && f.style === 'iso') c = mix(c, this._dark ? [0.62, 0.65, 0.68] : [0.93, 0.94, 0.95], 0.75); else if (f) c = [0.70, 0.72, 0.735]; return c; };
      const surf = (list, opt) => {
        const v = this._use('surf', C, s.org, s, { field: f, def: opt.def, hard: opt.hard }); this._surfVals(v, s, opt.def === false ? null : f); if (opt.def === false && v.uStyle) gl.uniform1i(v.uStyle, 0);
        gl.uniform1f(v.uTint, opt.tint === false ? 0 : 1); gl.uniform1f(v.uSoft, f && f.style !== 'iso' ? 0.62 : 0); gl.uniform1f(v.uLift, opt.lift || 0); gl.uniform1f(v.uA2C, opt.a2c ? 1 : 0); gl.uniform4f(v.uInk, ink[0], ink[1], ink[2], elem && opt.def !== false ? (f ? 0.42 : 0.6) : 0);
        for (const g of list) { const c = opt.col || look(g); gl.uniform4f(v.uCol, c[0], c[1], c[2], opt.a != null ? opt.a : xray ? Math.min(0.24, style(g).alpha) : style(g).alpha); gl.uniform1i(v.uBase, g.t0); gl.drawArrays(gl.TRIANGLES, 0, 3 * g.nt); }
      };
      const cut = !!this._sec;
      if (!wire) {
        const solid = live.filter((g) => !clear(g)), glass = live.filter(clear);
        if (cut) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE); surf(solid, { a2c: cut }); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
        if (cut) this._caps(C, s, f, xray ? live : solid, look, style);
        this._drawSheets(C, s, f);
        if (glass.length) {
          const eye = [M.R[6], M.R[7], M.R[8]]; glass.sort((a, b) => dot(eye, [a.box[0] + a.box[3], a.box[1] + a.box[4], a.box[2] + a.box[5]]) - dot(eye, [b.box[0] + b.box[3], b.box[1] + b.box[4], b.box[2] + b.box[5]]));
          gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.enable(gl.CULL_FACE);
          for (const g of glass) { gl.cullFace(gl.FRONT); surf([g], {}); gl.cullFace(gl.BACK); surf([g], {}); }
          gl.disable(gl.CULL_FACE); gl.depthMask(true); gl.disable(gl.BLEND);
        }
        if (this._def && res && this._def.undeformed === 'ghost') { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); surf(live, { def: false, tint: false, a: 0.16, lift: -3 * C.dpr, col: mix(rgb(T.ink), rgb(T.bg0), 0.35) }); gl.disable(gl.CULL_FACE); gl.depthMask(true); gl.disable(gl.BLEND); }
        if (xray && o.hiddenLines) { gl.colorMask(false, false, false, false); surf(live, { hard: true }); gl.colorMask(true, true, true, true); } // depth only, so hidden lines can be told apart
      }
      this._linesAll(C, s, f, { ink, edges, elem, wire, xray, style, res });
      this._marks(C, s);
      this._symbols(C);
      this._secFrame(C);
      if (this._pivot) this._dots(C, [{ p: this._pivot, r: 8, c: rgb(T.accent) }], 'pivB');
    }
    _lines(C, o) { // o: {buf, n, off (segments), pull, w, col, a, bias, dash, field, tube, world, org, s, def, planes, id, type, base}
      const gl = this.gl; if (!o.n) return; const u = this._use('line' + (o.pull ? ':PULL' : o.val ? ':VAL' : '') + (o.id ? ':ID' : ''), C, o.org, o.pull ? o.s : null, { field: o.field, def: o.def, planes: o.planes, hard: false });
      gl.uniform1f(u.uW, o.w * C.dpr); gl.uniform1f(u.uWorldW, o.world || 0); gl.uniform1f(u.uCap, o.id || o.w > 2 ? 1 : 0); gl.uniform1f(u.uBias, (o.bias == null ? 1.6 : o.bias) * C.dpr);
      if (o.id) { gl.uniform1ui(u.uType, o.type); gl.uniform1i(u.uBaseId, o.base || 0); }
      else { gl.uniform4f(u.uCol, o.col[0], o.col[1], o.col[2], o.a == null ? 1 : o.a); const d = o.dash || [0, 0]; gl.uniform4f(u.uDash, d[0] * C.dpr, d[1] * C.dpr, 0, 0); gl.uniform1i(u.uTube, o.tube ? 1 : 0); }
      gl.bindBuffer(gl.ARRAY_BUFFER, o.buf.b); const off = o.off || 0;
      gl.enableVertexAttribArray(0); gl.vertexAttribDivisor(0, 1);
      if (o.pull) { const st = o.pull === 'beam' ? 16 : 8; gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, st, off * st); if (st === 16) { gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, st, off * st + 8); gl.vertexAttribDivisor(1, 1); } else { gl.disableVertexAttribArray(1); gl.vertexAttrib2f(1, HOLE, HOLE); } }
      else { const st = o.val ? 32 : 24; gl.vertexAttribPointer(0, 3, gl.FLOAT, false, st, off * st); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, st, off * st + 12); gl.vertexAttribDivisor(1, 1); if (o.val) { gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, st, 24); gl.vertexAttribDivisor(2, 1); } }
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, o.n);
      for (let i = 0; i < 3; i++) { gl.vertexAttribDivisor(i, 0); gl.disableVertexAttribArray(i); }
    }
    /* buffer that follows a CPU array; key is dropped when its owner changes */
    _keep(key, make) { return this._gb[key] || this._buf(key, make()); }
    _beamBuf() { // node pairs with their values
      const s = this._mesh, B = s.beam, f = this._o.mode === 'result' ? this._f : null, h = this._ph, key = f ? this._defV + '|' + f.kind : 'none';
      if (this._gb.beamB && this._beamKey === key) return this._gb.beamB; this._beamKey = key;
      const a = new ArrayBuffer(16 * B.n), u = new Uint32Array(a), v = new Float32Array(a), val = (i) => { let x = h.va[i]; if (x === undefined) return HOLE; x *= h.c; if (h.vb) x += h.vb[i] * h.d; return x === x ? x : HOLE; };
      for (let i = 0; i < B.n; i++) { u[4 * i] = B.node[2 * i]; u[4 * i + 1] = B.node[2 * i + 1]; for (let k = 0; k < 2; k++) v[4 * i + 2 + k] = !f ? HOLE : f.kind === 'node' ? val(B.node[2 * i + k]) : f.kind === 'elem' ? (B.elem[i] >= 0 ? val(B.elem[i]) : HOLE) : B.corner ? val(B.corner[2 * i + k]) : HOLE; }
      return this._buf('beamB', a);
    }
    _linesAll(C, s, f, q) {
      const gl = this.gl, o = this._o, G = this._geo, dots = []; gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      /* line bodies: rods, drawn solid. Edges are smoothed by sample coverage, so joints between segments stay closed */
      gl.disable(gl.BLEND); gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      if (s === this._mesh && s.beam.n) { const buf = this._beamBuf(); for (const g of s.groups) if (g.nb && q.style(g).visible !== false) { const st = q.style(g), c = rgb(st.color); this._lines(C, { buf, off: g.b0, n: g.nb, pull: 'beam', s, org: s.org, w: 6, world: 2 * (st.radius || 0), col: c, field: f, tube: 1, bias: 0 }); if (q.elem) dots.push(() => this._dots(C, null, 'beamDots:' + g.part, () => { const m = new Set(s.beam.node.subarray(2 * g.b0, 2 * (g.b0 + g.nb))); return [...m].map((n) => ({ n, r: 5, c: q.ink })); })); } }
      else if (G && s === G.surf) { for (const g of s.groups) { const st = q.style(g); if (st.kind === 'line' && st.visible !== false) { const [a, n] = G.rng.get(g.part), sel = this._sel.some((i) => i.kind === 'body' && i.part === g.part), hot = this._hot && this._hot.kind === 'body' && this._hot.part === g.part; this._lines(C, { buf: this._keep('edgeB', () => G.seg), off: a, n, org: G.org, w: 6, world: 2 * (st.radius || 0), col: hot ? rgb(this._theme.hover) : sel ? rgb(this._theme.sel) : rgb(st.color), tube: 1, bias: 0 }); } } }
      gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE); for (const f2 of dots) f2(); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      const runs = []; // [buffer, offset, count, how]
      if (q.edges !== 'none') {
        if (s === this._mesh) { if (s.feat.length) for (const g of s.groups) if (g.nf && q.style(g).visible !== false) runs.push({ buf: this._keep('featB', () => s.feat), off: g.f0, n: g.nf, pull: 1, s, org: s.org, w: 1.25 }); }
        else if (G) for (const g of s.groups) { const st = q.style(g); if (g.nt && st.visible !== false) { const [a, n] = G.rng.get(g.part); if (n) runs.push({ buf: this._keep('edgeB', () => G.seg), off: a, n, org: G.org, w: 1.25 }); } }
      }
      const loose = q.elem && s.loose && s.loose.length ? s.groups.filter((g) => g.nl && q.style(g).visible !== false).map((g) => ({ buf: this._keep('looseB', () => s.loose), off: g.l0, n: g.nl, pull: 1, s, org: s.org, w: 1, a: 0.45 })) : [];
      if (o.hiddenLines && !q.wire) { gl.depthFunc(gl.GREATER); for (const r of runs) this._lines(C, Object.assign({}, r, { col: q.ink, a: 0.32, w: 1, dash: [4, 3] })); gl.depthFunc(gl.LEQUAL); }
      const inkOn = q.wire && this._dark ? rgb(this._theme.ink) : q.ink;
      for (const r of runs.concat(loose)) this._lines(C, Object.assign({ col: inkOn }, r));
      if (this._def && q.res && this._def.undeformed === 'wire' && s.feat.length) for (const g of s.groups) if (g.nf && q.style(g).visible !== false) this._lines(C, { buf: this._keep('featB', () => s.feat), off: g.f0, n: g.nf, pull: 1, s, org: s.org, w: 1, a: 0.55, col: rgb(this._theme.ink), def: false });
      const key = this._cutLines(s); if (key) for (const c of key) this._lines(C, { buf: this._gb[c.key], n: c.n, org: s.org, w: 1.5, col: inkOn, planes: c.rest, bias: 2 });
      if (this._sec && this._capOn(f)) {
        const L = [], S = [], o3 = s.org, num = (x) => (x < 1e38 && x > -1e38 ? x : HOLE); if (!this._gb.capL) { for (const c of this._cap) { if (c.edge && c.edge.length) { const ix = !(c.edge instanceof Float32Array || c.edge instanceof Float64Array); for (let i = 0; i < c.edge.length; i += ix ? 1 : 3) for (let k = 0; k < 3; k++) L.push((ix ? c.pos[3 * c.edge[i] + k] : c.edge[i + k]) - o3[k]); } if (c.seg && c.seg.pos) for (let i = 0; i < c.seg.pos.length; i += 6) { for (let k = 0; k < 6; k++) S.push(c.seg.pos[i + k] - o3[k % 3]); S.push(num(c.seg.val ? c.seg.val[i / 3] : NaN), num(c.seg.val ? c.seg.val[i / 3 + 1] : NaN)); } } this._buf('capL', new Float32Array(L)).n = L.length / 6; this._buf('capS', new Float32Array(S)).n = S.length / 8; }
        if (q.elem) this._lines(C, { buf: this._gb.capL, n: this._gb.capL.n, org: o3, w: 1, a: 0.45, col: q.ink, planes: null, bias: 2.5 }); this._lines(C, { buf: this._gb.capS, n: this._gb.capS.n, org: o3, w: 4, col: q.ink, val: 1, field: f, planes: null, bias: 3 });
      }
      gl.depthMask(true); gl.disable(gl.BLEND);
    }
    /* outline of the cut, found on the CPU: one pass over the triangles for each plane */
    _cutLines(s) {
      if (!this._sec) { if (this._cutL) { for (const c of this._cutL) this._drop(c.key); this._cutL = null; } return null; }
      const def = s === this._mesh && this._defOn(), orig = this._cap && this._cap.some((c) => c.u), key = this._tintless() + (def ? this._defV : '') + JSON.stringify(this._sec) + !!orig; if (this._secKey === key && this._cutL) return this._cutL;
      if (this._cutL) for (const c of this._cutL) this._drop(c.key); this._secKey = key; this._cutL = [];
      const { X, tri, org } = s, P = [0, 0, 0].map(() => new Float64Array(3)), Q = [0, 0, 0].map(() => new Float64Array(3));
      this._sec.forEach((pl, i) => {
        const n = pl.n, d = dot(n, sub(pl.o, org)), out = [];
        for (const g of s.groups) if (this._vis(g.part)) for (let t = 3 * g.t0; t < 3 * (g.t0 + g.nt); t += 3) {
          const D = [0, 0, 0]; let pos = 0;
          for (let k = 0; k < 3; k++) { const m = tri[t + k], q = P[k], r = Q[k]; q[0] = r[0] = X[3 * m]; q[1] = r[1] = X[3 * m + 1]; q[2] = r[2] = X[3 * m + 2]; if (def) { const v = this._move(m); q[0] += v[0]; q[1] += v[1]; q[2] += v[2]; } const e = orig ? r : q; D[k] = n[0] * e[0] + n[1] * e[1] + n[2] * e[2] - d; if (D[k] >= 0) pos++; }
          if (pos === 0 || pos === 3) continue;
          for (let k = 0; k < 3; k++) { const j = (k + 1) % 3; if (D[k] >= 0 !== D[j] >= 0) { const f = D[k] / (D[k] - D[j]); for (let c = 0; c < 3; c++) out.push(P[k][c] + f * (P[j][c] - P[k][c])); } }
        }
        if (out.length) { const k = 'cut' + i; this._buf(k, new Float32Array(out)); this._cutL.push({ key: k, n: out.length / 6, rest: this._sec.filter((x) => x !== pl) }); }
      });
      return this._cutL;
    }
    _tintless() { return this._o.mode + '|' + [...this._style].map(([k, v]) => k + (v.visible ? 1 : 0)).join() + '|'; }
    /* fills the cut: with the values from setCap when given, else hatched like a section drawing, using the stencil to find the inside */
    _caps(C, s, f, list, look, style) {
      const gl = this.gl, B = this._bounds(), org = s.org;
      if (this._capOn(f)) { const buf = this._packSheets('capB', this._cap, s); for (const c of this._cap) this._sheet(C, buf, c._o, c._n, org, { field: f, col: f ? [0.70, 0.72, 0.735] : [0.80, 0.83, 0.85], planes: null, soft: f ? 0.8 : 0.3, bias: 0.4, def: c.u && this._defOn() }); return; }
      this._sec.forEach((pl, i) => {
        const rest = this._sec.filter((x) => x !== pl), a = perp(pl.n), b = cross(pl.n, a), r = B.r * 1.5, d = dot(pl.n, sub(B.c, pl.o)), c = sub([0, 1, 2].map((k) => B.c[k] - d * pl.n[k]), org), P = (x, y) => [0, 1, 2].map((k) => c[k] + r * (x * a[k] + y * b[k])), hv = [];
        for (const q of [P(-1, -1), P(1, -1), P(1, 1), P(-1, -1), P(1, 1), P(-1, 1)]) hv.push(...q, HOLE, 0, 0, 0);
        const quad = this._buf('capQ' + i, new Float32Array(hv));
        list.forEach((g, j) => {
          const st = style(g); if (st.kind === 'line' || (s === this._mesh ? g.open && st.kind !== 'solid' : st.kind === 'surface')) return;
          gl.enable(gl.STENCIL_TEST); gl.clear(gl.STENCIL_BUFFER_BIT); gl.colorMask(false, false, false, false); gl.depthMask(false); gl.disable(gl.DEPTH_TEST);
          gl.stencilFunc(gl.ALWAYS, 0, 255); gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.DECR_WRAP); gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.INCR_WRAP);
          const u = this._use('surf', C, org, s, { planes: [pl], hard: true }); this._surfVals(u, s, null); gl.uniform1i(u.uStyle, 0); gl.uniform1f(u.uLift, 0); gl.uniform1f(u.uA2C, 0); gl.uniform1i(u.uBase, g.t0); gl.drawArrays(gl.TRIANGLES, 0, 3 * g.nt);
          gl.colorMask(true, true, true, true); gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.stencilFunc(gl.NOTEQUAL, 0, 255); gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
          const col = mix(f ? [0.72, 0.74, 0.755] : rgb(st.color), [1, 1, 1], f ? 0.1 : 0.35); this._sheet(C, quad, 0, 6, org, { col, hatch: j % 2 ? 1 : -1, planes: rest, soft: 0.45, bias: 0.3 });
          gl.disable(gl.STENCIL_TEST);
        });
      });
    }
    /* a cut made for the shape at rest doesn't fit while it moves, unless it brings its own movement */
    _capOn(f) { return !!(this._cap && (f || this._o.mode === 'mesh') && (!this._play || this._cap.some((c) => c.u))); }
    /* triangles handed in by the app: {pos, val?, tri?, u?} packed as position, value, movement */
    _packSheets(key, list, s) {
      if (this._gb[key]) return this._gb[key]; const count = (c) => (c.tri ? c.tri.length : c.pos.length / 3); let n = 0, k = 0; for (const c of list) n += count(c);
      const d = new Float32Array(7 * n);
      for (const c of list) {
        const m = count(c); c._o = k / 7; c._n = m;
        for (let i = 0; i < m; i++, k += 7) { const j = c.tri ? c.tri[i] : i, v = c.val ? c.val[j] : NaN; for (let q = 0; q < 3; q++) { d[k + q] = c.pos[3 * j + q] - s.org[q]; d[k + 4 + q] = c.u ? c.u[3 * j + q] : 0; } d[k + 3] = v < 1e38 && v > -1e38 ? v : HOLE; }
      }
      return this._buf(key, d);
    }
    _sheet(C, buf, first, n, org, o) {
      const gl = this.gl, a = o.a == null ? 1 : o.a, k = rgb(this._theme.edge); if (!n) return; if (a < 1) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
      const u = this._use('sheet', C, org, null, { field: o.field, planes: o.planes }); gl.uniform4f(u.uCol, o.col[0], o.col[1], o.col[2], a); gl.uniform4f(u.uHatch, k[0], k[1], k[2], o.hatch || 0); gl.uniform1f(u.uSoft, o.soft || 0); gl.uniform1f(u.uBias, o.bias || 0); if (o.def) gl.uniform4f(u.uDef, this._ph.a, 0, 1, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf.b); [[0, 3, 0], [1, 1, 12], [2, 3, 16]].forEach(([l, m, off]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, m, gl.FLOAT, false, 28, off); });
      gl.drawArrays(gl.TRIANGLES, first, n); for (let l = 0; l < 3; l++) gl.disableVertexAttribArray(l); if (a < 1) { gl.depthMask(true); gl.disable(gl.BLEND); }
    }
    _drawSheets(C, s, f) {
      if (!this._sheets.length) return; const buf = this._packSheets('sheetB', this._sheets, s);
      for (const c of this._sheets) { const g = c.val ? f : null; this._sheet(C, buf, c._o, c._n, s.org, { field: g, col: rgb(c.color || '#8fb3c4'), a: c.alpha, soft: g ? 0.5 : 0, def: c.u && this._defOn() }); }
    }
    /* round dots: list of {p world | n mesh node, r pixels, c colour} */
    _dots(C, list, key, make) {
      const gl = this.gl, s = this._surf(), org = s ? s.org : [0, 0, 0]; let b = make && !this.playing ? this._gb[key] : null;
      if (!b || b.v !== this._defV) {
        if (make) list = make(); const a = new ArrayBuffer(20 * list.length), d = new Float32Array(a), k = new Uint8Array(a), m = this._mesh, def = this._defOn();
        list.forEach((q, i) => { let p; if (q.n != null && m) { const u = def ? this._move(q.n) : [0, 0, 0]; p = [m.X[3 * q.n] + u[0], m.X[3 * q.n + 1] + u[1], m.X[3 * q.n + 2] + u[2]]; if (org !== m.org) p = [0, 1, 2].map((j) => p[j] + m.org[j] - org[j]); } else p = sub(q.p, org); d.set(p, 5 * i); d[5 * i + 3] = q.r * 1; for (let j = 0; j < 4; j++) k[20 * i + 16 + j] = Math.round(255 * (q.c[j] == null ? 1 : q.c[j])); });
        b = this._buf(key, a); b.n = list.length; b.v = this._defV;
      }
      if (!b.n) return; gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      const u = this._use('dot', C, org, null), T = this._theme; gl.uniform1f(u.uBias, 4 * C.dpr); gl.uniform1f(u.uGrow, C.dpr); gl.uniform4f(u.uRing, ...rgb(T.bg0).slice(0, 3), 1.2 * C.dpr); this._dotAttr(b); gl.drawArrays(gl.POINTS, 0, b.n);
      for (let i = 0; i < 3; i++) gl.disableVertexAttribArray(i); gl.depthMask(true); gl.disable(gl.BLEND);
    }
    _dotAttr(b) { const gl = this.gl; gl.bindBuffer(gl.ARRAY_BUFFER, b.b); for (let i = 0; i < 3; i++) gl.enableVertexAttribArray(i); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 12); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 20, 16); }

    /* a point tied to the four nearest mesh nodes, so marks ride on the deformed shape */
    _tie(p) { const m = this._mesh; if (!m) return null; const n = m.near(sub(p, m.org), 4); if (!n.length) return null; if (n[0][0] < 1e-18) return [[n[0][1], 1]]; let s = 0; const w = n.map(([d, i]) => { const q = 1 / d; s += q; return [i, q]; }); return w.map(([i, q]) => [i, q / s]); }
    _now(p, tie) { if (!tie || !this._defOn()) return p; let x = p[0], y = p[1], z = p[2]; for (const [n, w] of tie) { const u = this._move(n); x += w * u[0]; y += w * u[1]; z += w * u[2]; } return [x, y, z]; }
    /* outward normal of the surface nearest a point */
    _normalAt(p, items) {
      const s = this._geo ? this._geo.surf : this._surf(); if (!s || !s.nt) return [0, 0, 1]; const q = sub(p, s.org); let best = 1e60, bt = -1; const want = items ? new Set(items.filter((i) => i.kind === 'face').map((i) => s.faceIdx.get(i.part + ':' + i.id))) : null;
      for (let t = 0; t < s.nt; t++) { if (want && want.size && !want.has(s.info[2 * t] & 0xfffffff)) continue; const d = triDist2(s.X, s.tri, t, q); if (d < best) { best = d; bt = t; } }
      return bt < 0 ? [0, 0, 1] : [s.T[3 * bt], s.T[3 * bt + 1], s.T[3 * bt + 2]];
    }
    /* evenly spread places on faces, edges or vertices: [{p, n}] ; the same input always gives the same places */
    _spread(items, count) {
      const s = this._geo ? this._geo.surf : this._surf(), out = []; if (!s) return out; const size = this._bounds().r * 2;
      for (const it of items) {
        if (it.kind === 'face') {
          const f = s.faceIdx.get(it.part + ':' + it.id), g = s.group(it.part); if (f === undefined || !g) continue; const ts = [], cum = []; let A = 0;
          for (let t = g.t0; t < g.t0 + g.nt; t++) if ((s.info[2 * t] & 0xfffffff) === f) { const P = [0, 1, 2].map((k) => { const n = 3 * s.tri[3 * t + k]; return [s.X[n], s.X[n + 1], s.X[n + 2]]; }); A += len(cross(sub(P[1], P[0]), sub(P[2], P[0]))) / 2; ts.push([t, P]); cum.push(A); }
          if (!(A > 0)) continue;
          const n = count || clamp(Math.round(A / (0.13 * size) ** 2), 1, 36), m = Math.min(1200, 40 * n + 60), cand = []; let j = 0;
          for (let i = 0; i < m; i++) { const a = ((i + 0.5) / m) * A; while (j < cum.length - 1 && cum[j] < a) j++; let r1 = (i * 0.754877666 + 0.5) % 1, r2 = (i * 0.569840291 + 0.5) % 1; if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; } const [t, P] = ts[j]; cand.push({ p: [0, 1, 2].map((k) => P[0][k] + r1 * (P[1][k] - P[0][k]) + r2 * (P[2][k] - P[0][k])), t }); }
          const c = [0, 1, 2].map((k) => cand.reduce((q, x) => q + x.p[k], 0) / m), dist = cand.map((x) => len(sub(x.p, c))); let pick = n < 3 ? dist.indexOf(Math.min(...dist)) : dist.indexOf(Math.max(...dist)); const D = new Float64Array(m).fill(1e30);
          const chosen = []; for (let k = 0; k < n; k++) { chosen.push(cand[pick]); let b = -1; for (let i = 0; i < m; i++) { const d = len(sub(cand[i].p, cand[pick].p)); if (d < D[i]) D[i] = d; if (b < 0 || D[i] > D[b]) b = i; } pick = b; }
          /* pull places in from the rim by averaging each one's share of the candidates */
          if (n > 1) for (let r = 0; r < 4; r++) { const S = chosen.map(() => [0, 0, 0, 0]); for (const x of cand) { let b = 0, bd = 1e60; chosen.forEach((q, i) => { const d = (q.p[0] - x.p[0]) ** 2 + (q.p[1] - x.p[1]) ** 2 + (q.p[2] - x.p[2]) ** 2; if (d < bd) { bd = d; b = i; } }); S[b][0] += x.p[0]; S[b][1] += x.p[1]; S[b][2] += x.p[2]; S[b][3]++; } S.forEach((q, i) => { if (!q[3]) return; const mid = [q[0] / q[3], q[1] / q[3], q[2] / q[3]]; let b = null, bd = 1e60; for (const x of cand) { const d = len(sub(x.p, mid)); if (d < bd) { bd = d; b = x; } } chosen[i] = b; }); }
          const gap = Math.sqrt(A / n); for (const x of chosen) out.push({ p: [x.p[0] + s.org[0], x.p[1] + s.org[1], x.p[2] + s.org[2]], n: [s.T[3 * x.t], s.T[3 * x.t + 1], s.T[3 * x.t + 2]], gap });
        } else if (it.kind === 'body') { const g = s.group(it.part); if (g) { const b = g.box; out.push({ p: [0, 1, 2].map((k) => (b[k] + b[3 + k]) / 2 + s.org[k]), n: [0, 0, 1], gap: 0 }); } }
        else if (it.kind === 'edge') {
          const P = this._pointsOf(it); if (!P.length) continue; let L = 0; const c = [0]; for (let i = 1; i < P.length; i++) c.push((L += len(sub(P[i], P[i - 1])))); const n = count || clamp(Math.round(L / (0.12 * size)) + 1, 2, 24), closed = len(sub(P[0], P[P.length - 1])) < 1e-9 * size; let j = 1;
          for (let k = 0; k < n; k++) { const d = closed ? (L * k) / n : (L * (k + 0.5)) / n; while (j < P.length - 1 && c[j] < d) j++; const f = (d - c[j - 1]) / (c[j] - c[j - 1] || 1), p = mix(P[j - 1], P[j], f); out.push({ p, n: null, gap: L / n }); }
        } else for (const p of this._pointsOf(it)) out.push({ p, n: null, gap: 0 });
      }
      return out;
    }

    /* ---------- symbols ---------- */
    /* list items: { kind, at:[x,y,z] | [[x,y,z],...] | on:[{part,kind,id}], dir:[3] | 'in' | 'out', to:[3] (spring, damper, line), color, label, size (px), count, anchor:'tip'|'tail', n:[3] } */
    _makeSymbols() {
      this._symDirty = false; const inst = (this._inst = []), T = this._theme, lines = []; this._symTags = [];
      const push = (g, at, dir, col, o) => inst.push(Object.assign({ g, at, dir, col, s: 40, len: 0, shift: 0, max: 0, tie: null }, o));
      for (const y of this._sym) {
        const K = KIND[y.kind] || KIND.point, g = K.g || (SHAPES[y.kind] ? y.kind : 'point'), col = rgb(y.color || K.c), S = (y.size || K.s) * this._o.symbolScale; let P;
        if (y.on) P = this._spread(y.on, y.count || K.n); else { const a = y.at ? (Array.isArray(y.at[0]) ? y.at : [y.at]) : []; P = a.map((p) => ({ p: [p[0], p[1], p[2]], n: y.n || null, gap: 0 })); }
        if (y.on && y.on.length && !P.length) continue;
        if (y.kind === 'line' || y.kind === 'spider') { const to = y.to ? (Array.isArray(y.to[0]) ? y.to : [y.to]) : []; for (const q of P) for (const t of to) lines.push({ a: q.p, b: t, col }); if (y.kind === 'spider') for (const q of P) push('point', q.p, [0, 0, 0], col, { s: KIND.point.s }); this._tagFor(y, P[0], col); continue; }
        if (y.kind === 'axes') { const R = y.R || [1, 0, 0, 0, 1, 0, 0, 0, 1]; for (const q of P) for (let k = 0; k < 3; k++) push('arrow', q.p, [R[k], R[3 + k], R[6 + k]], rgb(AX[k]), { s: S }); this._tagFor(y, P[0], col, { d: [-R[0] - R[1] - R[2], -R[3] - R[4] - R[5], -R[6] - R[7] - R[8]], k: 4 }); continue; }
        const arrow = g === 'arrow' || g === 'push' || g === 'wave', many = P.length > 1; let first = null;
        for (const q of P) {
          let n = q.n, d = y.dir;
          if (!n && (typeof d === 'string' || (!d && y.kind !== 'point' && y.kind !== 'temp' && y.kind !== 'mass'))) n = this._normalAt(q.p, y.on);
          if (d === 'in') d = [-n[0], -n[1], -n[2]]; else if (d === 'out' || !d) d = n || [0, 0, 0]; d = [d[0], d[1], d[2]];
          const o = { s: many && arrow ? S * (S > 45 ? 0.72 : 1) : S, tie: null };
          if (y.to) { const v = sub(y.to, q.p); d = v; o.len = -len(v); }
          if (g === 'temp') d = [0, 0, 0];
          if (arrow) { const nn = q.n || y.n; const tip = y.anchor ? y.anchor === 'tip' : nn ? dot(nn, d) < 1e-6 : false; o.shift = tip ? -1 : 0; }
          if (q.gap && many) o.max = q.gap * (SUPPORT[g] ? 0.8 : 1.6);
          if (y.length) { o.len = y.length; }
          push(g, q.p, d, col, o); first = first || { p: q.p, d, o, S: o.s };
        }
        if (first) this._tagFor(y, first, col, { d: len(first.d) ? first.d : null, k: arrow ? (first.o.shift < 0 ? -first.S : first.S * 0.95) : first.S * ({ fixed: 0.62, roller: 0.5, pin: 0.78, moment: 0.4, bolt: 0.56, temp: 1, mass: 1, joint: 0.6, double: 0.5, squeeze: 0.5, damper: 1 }[g] || 0.3) });
      }
      this._vectors(push);
      const m = this._mesh; for (const i of inst) if (i.tie === null && m && i.node == null) i.tie = this._tie(i.at);
      for (const l of lines) { l.ta = this._tie(l.a); l.tb = this._tie(l.b); } this._symLines = lines; this._instV = -1; void T;
    }
    _tagFor(y, q, col, off) { if (y.label && q) this._symTags.push({ text: y.label, p: q.p, color: hex(col), off: off || null }); }
    _vectors(push) {
      const o = this._vec, m = this._mesh; if (!o) return; let P, D, node = null, n;
      if (o.p && Array.isArray(o.d) && o.d[0] && o.d[0].length > 1) { // straight from TR.post.vectors: one list of directions, or three for principal values
        const k = o.d.length, c = o.p.length / 3, s = o.s || []; let hi = o.max || 0; if (!hi) for (const a of s) for (const x of a) hi = Math.max(hi, Math.abs(x)); const p = new Float32Array(3 * c * k), d = new Float32Array(3 * c * k), sign = new Float32Array(c * k), nd = new Int32Array(c * k).fill(-1);
        for (let q = 0; q < k; q++) for (let i = 0; i < c; i++) { const j = q * c + i, v = [o.d[q][3 * i], o.d[q][3 * i + 1], o.d[q][3 * i + 2]], l = len(v) || 1, w = s[q] ? Math.abs(s[q][i]) : l; for (let x = 0; x < 3; x++) { p[3 * j + x] = o.p[3 * i + x]; d[3 * j + x] = (v[x] / l) * w; } sign[j] = s[q] ? s[q][i] : 1; if (o.node) nd[j] = o.node[i]; }
        const keep = this._vec; this._vec = Object.assign({}, o, { p, d, node: o.node ? nd : null, sign: k > 1 ? sign : null, style: k > 1 ? 'double' : o.style, max: hi }); this._vectors(push); this._vec = keep; return;
      }
      if (o.p) { P = o.p; D = o.d || o.v; n = P.length / 3; node = o.node || null; }
      else { if (!m) return; D = o.vec || o.d; const keep = new Map(), B = this._bounds(), cell = (B.r * 2) / (12 + 46 * (o.density == null ? 0.5 : o.density)); for (const i of m.grid().ids) { const g = m.X, k = Math.floor(g[3 * i] / cell) + ',' + Math.floor(g[3 * i + 1] / cell) + ',' + Math.floor(g[3 * i + 2] / cell); if (!keep.has(k)) keep.set(k, i); } node = [...keep.values()]; n = node.length; P = new Float32Array(3 * n); node.forEach((i, k) => { for (let q = 0; q < 3; q++) P[3 * k + q] = m.X[3 * i + q] + m.org[q]; }); const E = new Float32Array(3 * n); node.forEach((i, k) => { for (let q = 0; q < 3; q++) E[3 * k + q] = D[3 * i + q]; }); D = E; }
      let hi = 0; for (let i = 0; i < 3 * n; i += 3) hi = Math.max(hi, Math.hypot(D[i], D[i + 1], D[i + 2])); hi = o.max || hi; if (!(hi > 0)) return;
      const f = this._f, fn = mapFn(o.map || (f && f.map), f && f.low), px = o.px || (o.style === 'double' ? 50 : 34), fixed = o.color ? rgb(o.color) : null;
      for (let i = 0; i < n; i++) { const d = [D[3 * i], D[3 * i + 1], D[3 * i + 2]], l = len(d); if (!(l > hi * 1e-4)) continue; const k = Math.min(1, l / hi); const sgn = o.sign ? o.sign[i] : 1; push(o.style === 'double' ? (sgn < 0 ? 'squeeze' : 'double') : 'vector', [P[3 * i], P[3 * i + 1], P[3 * i + 2]], d, fixed || (o.sign ? rgb(sgn < 0 ? KIND.squeeze.c : KIND.double.c) : fn(k)), { s: Math.min(17, 5 + px * k * 0.4), len: o.uniform ? px : Math.max(5, px * k), node: node ? node[i] : null, tie: node ? undefined : null, plain: 1 }); }
    }
    _symbols(C) {
      if (this._symDirty) this._makeSymbols(); const L = this._inst, gl = this.gl; if (this._symLines.length) this._symLinesDraw(C); if (!L.length) return;
      const s = this._surf(), org = s ? s.org : [0, 0, 0], key = this._defV + '|' + org.join();
      if (this._instV !== key) { // pack instances shape by shape
        this._instV = key; const by = {}; for (const i of L) (by[i.g] = by[i.g] || []).push(i); this._instR = [];
        const a = new ArrayBuffer(44 * L.length), f = new Float32Array(a), k = new Uint8Array(a), def = this._defOn(); let j = 0;
        for (const g in by) { this._instR.push([g, j, by[g].length, !!by[g][0].plain]); for (const i of by[g]) { let p = i.at; if (def) { if (i.node != null) { const u = this._move(i.node); p = [p[0] + u[0], p[1] + u[1], p[2] + u[2]]; } else if (i.tie) p = this._now(p, i.tie); } const o = 11 * j; f[o] = p[0] - org[0]; f[o + 1] = p[1] - org[1]; f[o + 2] = p[2] - org[2]; const l = len(i.dir) || 1; f[o + 3] = i.dir[0] / l; f[o + 4] = i.dir[1] / l; f[o + 5] = i.dir[2] / l; f[o + 6] = i.s; f[o + 7] = i.len || i.s; f[o + 8] = i.shift; f[o + 9] = i.max; for (let c = 0; c < 3; c++) k[44 * j + 40 + c] = Math.round(255 * i.col[c]); k[44 * j + 43] = 255; j++; } }
        this._buf('instB', a);
      }
      const u = this._use('glyph', C, org, null), paper = mix(rgb(this._theme.bg0), this._dark ? [0, 0, 0] : [1, 1, 1], 0.55);
      for (let l = 0; l < 7; l++) gl.enableVertexAttribArray(l); for (let l = 3; l < 7; l++) gl.vertexAttribDivisor(l, 1); gl.enable(gl.CULL_FACE);
      const run = (plainToo) => { for (const [g, o, n, plain] of this._instR) { if (plain && !plainToo) continue; const b = this._gb['shape:' + g] || this._buf('shape:' + g, SHAPES[g]); gl.bindBuffer(gl.ARRAY_BUFFER, b.b); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24); gl.bindBuffer(gl.ARRAY_BUFFER, this._gb.instB.b); const z = 44 * o; gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 44, z); gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 44, z + 12); gl.vertexAttribPointer(5, 4, gl.FLOAT, false, 44, z + 24); gl.vertexAttribPointer(6, 4, gl.UNSIGNED_BYTE, true, 44, z + 40); gl.drawArraysInstanced(gl.TRIANGLES, 0, SHAPES[g].length / 7, n); } };
      /* faint where the body hides them, then a thin outline, then the shape itself */
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.depthFunc(gl.GREATER); gl.cullFace(gl.BACK); gl.uniform1f(u.uHull, 0); gl.uniform1f(u.uFlat, 0); gl.uniform4f(u.uCol, 1, 1, 1, 0.3); gl.enable(gl.STENCIL_TEST); gl.clear(gl.STENCIL_BUFFER_BIT); gl.stencilFunc(gl.EQUAL, 0, 255); gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR); run(false); gl.disable(gl.STENCIL_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND);
      gl.cullFace(gl.FRONT); gl.depthMask(false); gl.uniform1f(u.uHull, 1.1 * C.dpr); gl.uniform1f(u.uFlat, 1); gl.uniform4f(u.uCol, paper[0], paper[1], paper[2], 1); run(true); gl.depthMask(true); // no depth, or outlines would show between the pieces of one shape
      gl.cullFace(gl.BACK); gl.uniform1f(u.uHull, 0); gl.uniform1f(u.uFlat, 0); gl.uniform4f(u.uCol, 1, 1, 1, 1); run(true);
      gl.disable(gl.CULL_FACE); for (let l = 0; l < 7; l++) { gl.vertexAttribDivisor(l, 0); gl.disableVertexAttribArray(l); }
    }
    _symLinesDraw(C) {
      const L = this._symLines, s = this._surf(), org = s ? s.org : [0, 0, 0], gl = this.gl, by = new Map(); for (const l of L) { const k = hex(l.col); if (!by.has(k)) by.set(k, []); by.get(k).push(...sub(this._now(l.a, l.ta), org), ...sub(this._now(l.b, l.tb), org)); }
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); let i = 0; for (const [k, d] of by) { const o = { buf: this._buf('symL' + i++, new Float32Array(d)), n: d.length / 6, org, w: 1.4, col: rgb(k), planes: null, bias: 2 }; gl.depthFunc(gl.GREATER); this._lines(C, Object.assign({ a: 0.35 }, o)); gl.depthFunc(gl.LEQUAL); this._lines(C, o); } gl.depthMask(true); gl.disable(gl.BLEND);
    }

    /* picked and hovered edges, vertices and nodes */
    _marks(C, s) {
      const G = this._geo, T = this._theme, gl = this.gl;
      if (!this._markB || this._markB.v !== this._defV) {
        const def = s === this._mesh && this._defOn(), L = [], D = []; const org = s.org;
        const add = (it, col, w) => {
          if (it.kind === 'edge' && G) { for (const e of G.edges) if (e.part === it.part && e.id === it.id) { const P = this._edgePts(e, def), d = []; for (let i = 0; i + 1 < P.length; i++) d.push(...sub(P[i], org), ...sub(P[i + 1], org)); L.push({ d, col, w: e.line ? 8 : w }); } }
          else if (it.kind === 'vertex' && G) { for (const v of G.verts) if (v.part === it.part && v.id === it.id) D.push({ p: this._now([v.p[0], v.p[1], v.p[2]], def ? this._tie(v.p) : null), r: 6.5 + w, c: col }); }
          else if (it.kind === 'node' && this._mesh && it.id < this._mesh.nn) D.push({ n: it.id, r: 5 + w, c: col });
        };
        if (this._o.pickKind === 'vertex' && G) for (const v of G.verts) if (this._vis(v.part)) D.push({ p: [v.p[0], v.p[1], v.p[2]], r: 6, c: rgb(T.edge) });
        for (const h of this._hi) for (const it of h.items || []) add(it, rgb(h.color || T.accent), 3); for (const it of this._sel) add(it, rgb(T.sel), 3.5); if (this._hot) add(this._hot, rgb(T.hover), 4);
        const by = new Map(); for (const l of L) { const k = hex(l.col) + l.w; if (!by.has(k)) by.set(k, { col: l.col, w: l.w, d: [] }); for (const x of l.d) by.get(k).d.push(x); }
        if (this._markB && this._markB.L) this._markB.L.forEach((_, i) => this._drop('mark' + i));
        this._markB = { v: this._defV, D, L: [...by.values()].map((l, i) => ({ buf: this._buf('mark' + i, new Float32Array(l.d)), n: l.d.length / 6, w: l.w, col: l.col })) };
      }
      const m = this._markB; if (m.L.length) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); for (const l of m.L) { const o = { buf: l.buf, n: l.n, w: l.w, col: l.col, org: s.org, bias: 4 }; gl.depthFunc(gl.GREATER); this._lines(C, Object.assign({ a: 0.35 }, o)); gl.depthFunc(gl.LEQUAL); this._lines(C, o); } gl.depthMask(true); gl.disable(gl.BLEND); }
      if (this._mesh && s === this._mesh && (this._o.showNodes || this._o.pickKind === 'node') && !this.playing) this._dots(C, null, 'nodeB', () => { const c = rgb(T.edge), l = []; const seen = new Uint8Array(s.nn); for (const g of s.groups) if (this._vis(g.part)) for (let i = 3 * g.t0; i < 3 * (g.t0 + g.nt); i++) { const n = s.tri[i]; if (!seen[n]) { seen[n] = 1; l.push({ n, r: 3.4, c }); } } return l; });
      if (m.D.length) this._dots(C, m.D, 'markD');
    }
    _edgePts(e, def) { const P = []; for (let i = 0; i < e.P.length; i += 3) { const p = [e.P[i], e.P[i + 1], e.P[i + 2]]; P.push(def ? this._now(p, this._tie(p)) : p); } return P; }

    /* ---------- section frame, ground ---------- */
    _secRect(pl) { // corners of the plane's frame, a little larger than the model
      const B = this._bounds(); if (!B.box) return null; const n = pl.n, a = Math.abs(n[2]) > 0.95 ? unit(cross([0, 1, 0], n)) : unit(cross([0, 0, 1], n)), b = cross(n, a), lo = [1e30, 1e30], hi = [-1e30, -1e30];
      for (let c = 0; c < 8; c++) { const p = [B.box[c & 1 ? 3 : 0], B.box[c & 2 ? 4 : 1], B.box[c & 4 ? 5 : 2]], u = dot(p, a), v = dot(p, b); lo[0] = Math.min(lo[0], u); hi[0] = Math.max(hi[0], u); lo[1] = Math.min(lo[1], v); hi[1] = Math.max(hi[1], v); }
      const m = B.r * 0.07, d = dot(pl.o, n), P = (u, v) => [0, 1, 2].map((k) => a[k] * u + b[k] * v + n[k] * d); return [P(lo[0] - m, lo[1] - m), P(hi[0] + m, lo[1] - m), P(hi[0] + m, hi[1] + m), P(lo[0] - m, hi[1] + m)];
    }
    _secFrame(C) {
      if (!this._sec || C.image) return; const gl = this.gl, s = this._surf(), org = s.org; gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      this._sec.forEach((pl, i) => { const R = this._secRect(pl); if (!R) return; const d = []; for (let k = 0; k < 4; k++) d.push(...sub(R[k], org), ...sub(R[(k + 1) % 4], org)); const o = { buf: this._buf('secF' + i, new Float32Array(d)), n: 4, org, w: 1.4, col: rgb(pl.color || this._theme.accent), planes: null, bias: 0 }; gl.depthFunc(gl.GREATER); this._lines(C, Object.assign({ a: 0.25 }, o)); gl.depthFunc(gl.LEQUAL); this._lines(C, Object.assign({ a: 0.9 }, o)); });
      gl.depthMask(true); gl.disable(gl.BLEND);
    }
    /* soft contact shadow: the model seen from straight above, blurred, laid on the ground under it */
    _shadow(s) {
      this._shadowDirty = false; const gl = this.gl, N = 256, B = this._bounds(); if (this._sh) this._sh.on = false; if (!B.box || !s.nt) return;
      if (!this._sh) { const mk = () => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE12); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, N, N); for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR); for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE); const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); this._mem.tex += 4 * N * N; this._mem.nTex++; return { t, f }; }; this._sh = { a: mk(), b: mk() }; }
      const b = B.box, dx = b[3] - b[0], dy = b[4] - b[1], dz = b[5] - b[2], half = Math.max(dx, dy) * 0.5 + 0.22 * Math.max(dx, dy) + 0.1 * dz, cx = (b[0] + b[3]) / 2, cy = (b[1] + b[4]) / 2;
      const M = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], P: new Float32Array([1 / half, 0, 0, 0, 0, 1 / half, 0, 0, 0, 0, 1 / (4 * dz + half), 0, 0, 0, 0, 1]), px: [1, 0], view: (o) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, o[0] - cx, o[1] - cy, o[2] - b[2], 1]) }, C = { M, w: N, h: N, dpr: 1 };
      gl.viewport(0, 0, N, N); gl.disable(gl.BLEND); gl.bindFramebuffer(gl.FRAMEBUFFER, this._sh.a.f); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE);
      const u = this._use('surf:SHADOW', C, s.org, s, { def: false, hard: true }); this._surfVals(u, s, null); gl.uniform2f(u.uGnd, b[2] - s.org[2], 1 / Math.max(0.6 * Math.max(dx, dy), 1e-12)); for (const g of s.groups) { const st = this._style.get(g.part); if (g.nt && (!st || (st.visible !== false && st.alpha > 0.5))) { gl.uniform1i(u.uBase, g.t0); gl.drawArrays(gl.TRIANGLES, 0, 3 * g.nt); } }
      gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND); const p = this._use('blur', C, [0, 0, 0]); gl.activeTexture(gl.TEXTURE0 + UNITS.tSrc); const q = 1.6 / N;
      for (const [src, dst, x, y] of [['a', 'b', q, 0], ['b', 'a', 0, q], ['a', 'b', q * 0.6, 0], ['b', 'a', 0, q * 0.6]]) { gl.bindFramebuffer(gl.FRAMEBUFFER, this._sh[dst].f); gl.bindTexture(gl.TEXTURE_2D, this._sh[src].t); gl.uniform2f(p.uD, x, y); gl.drawArrays(gl.TRIANGLES, 0, 3); }
      Object.assign(this._sh, { on: true, q: [cx - half, cy - half, cx + half, cy + half], z: b[2] - 0.004 * B.r });
    }
    _ground(C, M) {
      const gl = this.gl, k = this._o.ground, up = M.R[8]; if (k === 'none' || (this._o.display === 'wire' && k === 'shadow')) return; const see = clamp((up - 0.04) / 0.2, 0, 1); if (see <= 0) return; let q, z, col, grid = [0, 0, 0, 0], a;
      if (k === 'grid') { const B = this._bounds(); if (!B.box) return; const r = B.r * 2.6, st = nice((B.r * 2 * this._unit.k) / 14) / this._unit.k; q = [B.c[0] - r, B.c[1] - r, B.c[0] + r, B.c[1] + r]; z = B.box[2] - 0.002 * B.r; grid = [st, 0, 0, 0]; col = rgb(this._theme.ink); a = 0.3; }
      else { if (!this._sh || !this._sh.on) return; q = this._sh.q; z = this._sh.z; col = this._dark ? [0, 0, 0] : mix(rgb(this._theme.ink), [0, 0, 0], 0.4); a = this._dark ? 0.55 : 0.26; }
      const u = this._use('ground', C, [0, 0, 0]); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.uniform4f(u.uQ, ...q); gl.uniform1f(u.uZ, z); gl.uniform4f(u.uCol, col[0], col[1], col[2], a * see); gl.uniform4f(u.uGrid, ...grid); gl.activeTexture(gl.TEXTURE0 + UNITS.tSrc); gl.bindTexture(gl.TEXTURE_2D, this._sh ? this._sh.a.t : null); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.depthMask(true); gl.disable(gl.BLEND);
    }

    /* ---------- picking through a buffer of ids, drawn only when needed ---------- */
    _ids() {
      const gl = this.gl, W = Math.ceil(this.W), H = Math.ceil(this.H); if (gl.isContextLost()) return false;
      if (this._idfb && (this._idfb.W !== W || this._idfb.H !== H)) { gl.deleteFramebuffer(this._idfb.f); gl.deleteTexture(this._idfb.t); gl.deleteRenderbuffer(this._idfb.d); this._idfb = null; }
      if (!this._idfb) { const f = gl.createFramebuffer(), t = gl.createTexture(), d = gl.createRenderbuffer(); gl.activeTexture(gl.TEXTURE12); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32UI, W, H); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); gl.bindRenderbuffer(gl.RENDERBUFFER, d); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, W, H); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, d); this._idfb = { f, t, d, W, H }; this._idDirty = true; }
      const key = this._o.pickKind + this._o.mode + this._defV + this._tintless(); if (!this._idDirty && this._idKey === key) { gl.bindFramebuffer(gl.FRAMEBUFFER, this._idfb.f); return true; }
      const t0 = performance.now(); this._idDirty = false; this._idKey = key; const M = this._mats(this.W, this.H), C = { M, w: W, h: H, dpr: 1 }, s = this._surf(), G = this._geo, k = this._o.pickKind; this._idM = M;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._idfb.f); gl.viewport(0, 0, W, H); gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.colorMask(true, true, true, true); gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST); gl.clearBufferuiv(gl.COLOR, 0, new Uint32Array(4)); gl.clearBufferfv(gl.DEPTH, 0, new Float32Array([1]));
      if (!s) return true; const def = s === this._mesh && this._defOn();
      if (s.nt) { const u = this._use('surf:ID', C, s.org, s, { hard: true }); this._surfVals(u, s, null); gl.uniform1f(u.uTint, 0); gl.uniform1f(u.uLift, 0); for (const g of s.groups) if (g.nt && this._vis(g.part)) { gl.uniform1i(u.uBase, g.t0); gl.drawArrays(gl.TRIANGLES, 0, 3 * g.nt); } }
      if (s === this._mesh && s.beam.n) for (const g of s.groups) if (g.nb && this._vis(g.part)) this._lines(C, { buf: this._beamBuf(), off: g.b0, n: g.nb, pull: 'beam', s, org: s.org, w: 8, id: true, type: 4, base: g.b0 });
      if (G) {
        let buf = null; if (def && k === 'edge') { const d = []; for (const e of G.edges) { const P = this._edgePts(e, true); for (let i = 0; i + 1 < P.length; i++) d.push(...sub(P[i], G.org), ...sub(P[i + 1], G.org)); } buf = this._buf('edgeD', new Float32Array(d)); }
        for (const [id, [a, n]] of G.rng) { const st = this._style.get(id), line = st && st.kind === 'line'; if (!n || !this._vis(id)) continue; if (k === 'edge' || (line && s === G.surf)) this._lines(C, { buf: buf || this._keep('edgeB', () => G.seg), off: a, n, org: G.org, w: line ? 8 : 3, id: true, type: 2, base: a, bias: 5 }); }
        if (k === 'vertex' && G.verts.length) {
          const vb = new ArrayBuffer(20 * G.verts.length), f = new Float32Array(vb); G.verts.forEach((v, i) => { const p = this._now([v.p[0], v.p[1], v.p[2]], def ? this._tie(v.p) : null); f.set(sub(p, G.org), 5 * i); f[5 * i + 3] = this._vis(v.part) ? 5 : 0; });
          const b = this._buf('vertB', vb), u = this._use('dot:ID', C, G.org, null); gl.uniform1f(u.uBias, 6); gl.uniform1f(u.uGrow, 1); this._dotAttr(b); gl.drawArrays(gl.POINTS, 0, G.verts.length); for (let i = 0; i < 3; i++) gl.disableVertexAttribArray(i);
        }
      }
      this.idMs = performance.now() - t0; return true;
    }
    _read(x, y, w, h) { const gl = this.gl, F = this._idfb, x0 = clamp(Math.floor(x), 0, F.W - 1), x1 = clamp(Math.ceil(x + w), x0 + 1, F.W), y0 = clamp(Math.floor(y), 0, F.H - 1), y1 = clamp(Math.ceil(y + h), y0 + 1, F.H), n = (x1 - x0) * (y1 - y0), a = new Uint32Array(4 * n); gl.readPixels(x0, F.H - y1, x1 - x0, y1 - y0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, a); return { a, x0, y0, w: x1 - x0, h: y1 - y0 }; }
    /* corners of a triangle now, world metres */
    _tri(s, t) { const def = s === this._mesh && this._defOn(); return [0, 1, 2].map((k) => { const n = s.tri[3 * t + k], u = def ? this._move(n) : [0, 0, 0]; return [s.X[3 * n] + s.org[0] + u[0], s.X[3 * n + 1] + s.org[1] + u[1], s.X[3 * n + 2] + s.org[2] + u[2]]; }); }
    _ray(M, x, y) { const s = M.persp ? M.px[1] : M.px[0], a = (x - M.W / 2) * s, b = (M.H / 2 - y) * s; if (M.persp) { const o = [M.t[0] + M.R[6] * M.D, M.t[1] + M.R[7] * M.D, M.t[2] + M.R[8] * M.D]; return { o, d: unit(appT(M.R, [a, b, -1])) }; } const w = appT(M.R, [a, b, 0]); return { o: [M.t[0] + w[0], M.t[1] + w[1], M.t[2] + w[2]], d: [-M.R[6], -M.R[7], -M.R[8]] }; }
    /* what is under a pixel (CSS pixels from the canvas corner); null when nothing */
    pick(x, y, kind) {
      const keep = this._o.pickKind; if (kind && kind !== keep) this._o.pickKind = kind; const k = this._o.pickKind; let hit = null;
      try {
        if (x < 0 || y < 0 || x >= this.W || y >= this.H || !this._ids()) return null; const s = this._surf(); if (!s) return null;
        const r = k === 'edge' ? 7 : k === 'vertex' ? 10 : 3, b = this._read(x - r, y - r, 2 * r + 1, 2 * r + 1), G = this._geo; let best = null, bd = 1e9, mid = null;
        for (let j = 0; j < b.h; j++) for (let i = 0; i < b.w; i++) { const o = 4 * (b.w * j + i), v = b.a[o]; if (!v) continue; const px = b.x0 + i, py = b.y0 + b.h - 1 - j, d = (px + 0.5 - x) ** 2 + (py + 0.5 - y) ** 2, ty = v >>> 29, id = v & 0x1fffffff; const c = { ty, id: ty === 1 ? id & 0xfffffff : id, back: ty === 1 && !!(id & 0x10000000), z: b.a[o + 1] }; if (px === Math.floor(x) && py === Math.floor(y)) mid = c; const want = k === 'edge' ? ty === 2 : k === 'vertex' ? ty === 3 : ty === 2 || ty === 4; if (want && d < bd) { bd = d; best = c; } }
        const M = this._idM, ray = this._ray(M, x, y); const c = best && (k === 'edge' || k === 'vertex' || !mid || mid.ty !== 1) ? best : mid; if (!c) return null;
        hit = { part: null, face: null, edge: null, vert: null, elem: null, node: null, p: null, at: null, n: null, value: null, back: c.back, items: [] };
        if (c.ty === 1) {
          const t = c.id, g = s.groupAt(t), f = s.faces[s.info[2 * t] & 0xfffffff], T = this._tri(s, t); hit.part = g.part; hit.face = f.id; hit.elem = s === this._mesh && s.hasElem ? s.info[2 * t + 1] : null; hit.tri = t;
          const e1 = sub(T[1], T[0]), e2 = sub(T[2], T[0]), n = cross(e1, e2), nn = dot(n, n) || 1, dn = dot(n, ray.d), l = Math.abs(dn) > 1e-30 ? dot(n, sub(T[0], ray.o)) / dn : 0, q = [0, 1, 2].map((i) => ray.o[i] + l * ray.d[i]), w = sub(q, T[0]); let v2 = clamp(dot(cross(e1, w), n) / nn, 0, 1), v1 = clamp(dot(cross(w, e2), n) / nn, 0, 1); const v0 = Math.max(0, 1 - v1 - v2), W = [v0, v1, v2], S = v0 + v1 + v2;
          hit.at = [0, 1, 2].map((i) => (W[0] * T[0][i] + W[1] * T[1][i] + W[2] * T[2][i]) / S); hit.p = [0, 1, 2].map((i) => [0, 1, 2].reduce((a, j) => a + (W[j] * (s.X[3 * s.tri[3 * t + j] + i] + s.org[i])) / S, 0)); hit.n = [s.T[3 * t], s.T[3 * t + 1], s.T[3 * t + 2]];
          if (s === this._mesh) { let bn = -1, bq = 1e60; for (let j = 0; j < 3; j++) { const a = this._proj(M, T[j]), d = (a[0] - x) ** 2 + (a[1] - y) ** 2; if (d < bq) { bq = d; bn = j; } } hit.node = s.tri[3 * t + bn]; hit.value = this._valueAt(s, t, W.map((z) => z / S)); }
          if (c.back && this._cap && this._sec) this._capHit(hit, ray);
        } else if (c.ty === 4) { const i = c.id, B = s.beam, a = B.node[2 * i], e = B.node[2 * i + 1], g = s.groups[B.group[i]], A = this._nodeNow(a), E = this._nodeNow(e), pa = this._proj(M, A), pe = this._proj(M, E), f = clamp(((x - pa[0]) * (pe[0] - pa[0]) + (y - pa[1]) * (pe[1] - pa[1])) / ((pe[0] - pa[0]) ** 2 + (pe[1] - pa[1]) ** 2 || 1), 0, 1); hit.part = g.part; hit.elem = B.elem[i] >= 0 ? B.elem[i] : null; hit.node = f < 0.5 ? a : e; hit.at = mix(A, E, f); hit.p = [0, 1, 2].map((q) => s.X[3 * a + q] * (1 - f) + s.X[3 * e + q] * f + s.org[q]); if (this._gb.beamB && this._f && this._f.kind === 'node') { const h = this._ph; hit.value = (h.va[a] * (1 - f) + h.va[e] * f) * h.c; } }
        else if (c.ty === 2) { const sg = c.id, e = G.edges[G.segE[sg]], j = 3 * (sg - e.s0), A = [e.P[j], e.P[j + 1], e.P[j + 2]], E = [e.P[j + 3], e.P[j + 4], e.P[j + 5]], pa = this._proj(M, A), pe = this._proj(M, E), f = clamp(((x - pa[0]) * (pe[0] - pa[0]) + (y - pa[1]) * (pe[1] - pa[1])) / ((pe[0] - pa[0]) ** 2 + (pe[1] - pa[1]) ** 2 || 1), 0, 1); hit.part = e.part; hit.edge = e.id; hit.p = hit.at = mix(A, E, f); }
        else if (c.ty === 3) { const v = G.verts[c.id]; hit.part = v.part; hit.vert = v.id; hit.p = hit.at = [v.p[0], v.p[1], v.p[2]]; }
        const it = k === 'body' ? { part: hit.part, kind: 'body', id: 0 } : k === 'face' && hit.face != null && !(c.back && this._sec) ? { part: hit.part, kind: 'face', id: hit.face } : k === 'edge' && hit.edge != null ? { part: hit.part, kind: 'edge', id: hit.edge } : k === 'vertex' && hit.vert != null ? { part: hit.part, kind: 'vertex', id: hit.vert } : k === 'node' && hit.node != null ? { part: hit.part, kind: 'node', id: hit.node } : k === 'elem' && hit.elem != null ? { part: hit.part, kind: 'elem', id: hit.elem } : null;
        if (it) hit.items.push(it); return hit;
      } finally { this._o.pickKind = keep; if (kind && kind !== keep) this._idDirty = true; this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null); }
    }
    _nodeNow(n) { const m = this._mesh, u = this._defOn() ? this._move(n) : [0, 0, 0]; return [m.X[3 * n] + m.org[0] + u[0], m.X[3 * n + 1] + m.org[1] + u[1], m.X[3 * n + 2] + m.org[2] + u[2]]; }
    _valueAt(s, t, W) { const f = this._f, h = this._ph; if (!f || !h.va) return null; let v = 0; for (let j = 0; j < 3; j++) { const i = f.kind === 'elemnode' ? s.corner[3 * t + j] : f.kind === 'elem' ? s.info[2 * t + 1] : s.tri[3 * t + j]; v += W[j] * (h.va[i] * h.c + (h.vb ? h.vb[i] * h.d : 0)); } return isFinite(v) ? v : null; }
    _capHit(hit, ray) { let best = 1e60; for (const c of this._cap) { const n = c.tri ? c.tri.length : c.pos.length / 3; for (let i = 0; i < n; i += 3) { const I = c.tri ? [c.tri[i], c.tri[i + 1], c.tri[i + 2]] : [i, i + 1, i + 2], P = I.map((j) => [c.pos[3 * j], c.pos[3 * j + 1], c.pos[3 * j + 2]]), a = sub(P[1], P[0]), b = sub(P[2], P[0]), q = cross(ray.d, b), det = dot(a, q); if (Math.abs(det) < 1e-300) continue; const s = sub(ray.o, P[0]), u = dot(s, q) / det; if (u < -1e-6 || u > 1 + 1e-6) continue; const r = cross(s, a), v = dot(ray.d, r) / det; if (v < -1e-6 || u + v > 1 + 1e-6) continue; const l = dot(b, r) / det; if (l < best) { best = l; hit.at = hit.p = [0, 1, 2].map((k) => ray.o[k] + l * ray.d[k]); if (c.val) hit.value = c.val[I[0]] * (1 - u - v) + c.val[I[1]] * u + c.val[I[2]] * v; } } } }
    /* everything of the current kind seen inside a rectangle ; whole = only items lying fully inside */
    pickBox(x0, y0, x1, y1, whole) {
      if (x1 < x0) [x0, x1] = [x1, x0]; if (y1 < y0) [y0, y1] = [y1, y0]; if (!this._ids()) return []; const s = this._surf(), G = this._geo, k = this._o.pickKind; if (!s) return []; const b = this._read(x0, y0, x1 - x0, y1 - y0), seen = new Set(), M = this._idM; let last = 0; for (let i = 0; i < b.a.length; i += 4) { const v = b.a[i]; if (v && v !== last) { seen.add(v); last = v; } } this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
      const out = new Map(), put = (part, kind, id) => out.set(part + ':' + id, { part, kind, id }), inside = (p) => { const q = this._proj(M, p); return q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1; }, nodes = new Set();
      for (const v of seen) { const ty = v >>> 29, id = v & 0x1fffffff; if (ty === 1) { if (id & 0x10000000 && this._sec) continue; const t = id & 0xfffffff, g = s.groupAt(t); if (k === 'face') put(g.part, 'face', s.faces[s.info[2 * t] & 0xfffffff].id); else if (k === 'body') put(g.part, 'body', 0); else if (k === 'node' && s === this._mesh) for (let j = 0; j < 3; j++) nodes.add(s.tri[3 * t + j] + '|' + g.part); else if (k === 'elem' && s.hasElem) put(g.part, 'elem', s.info[2 * t + 1]); } else if (ty === 2 && G) { const e = G.edges[G.segE[id]]; if (k === 'edge') put(e.part, 'edge', e.id); else if (k === 'body') put(e.part, 'body', 0); } else if (ty === 3 && k === 'vertex') { const q = G.verts[id]; put(q.part, 'vertex', q.id); } else if (ty === 4) { const g = s.groups[s.beam.group[id]]; if (k === 'body') put(g.part, 'body', 0); else if (k === 'node') { nodes.add(s.beam.node[2 * id] + '|' + g.part); nodes.add(s.beam.node[2 * id + 1] + '|' + g.part); } } }
      for (const q of nodes) { const j = q.indexOf('|'), n = +q.slice(0, j); if (inside(this._nodeNow(n))) out.set(q, { part: q.slice(j + 1), kind: 'node', id: n }); }
      let L = [...out.values()]; if (whole && k !== 'node') L = L.filter((it) => this._pointsOf(it).every(inside)); return L;
    }

    /* ---------- overlay: legend, labels, triad, scale bar ---------- */
    _hud() {
      const root = this.overlay; if (!root) return; if (!document.getElementById('tv-css')) { const c = document.createElement('style'); c.id = 'tv-css'; c.textContent = CSS; document.head.appendChild(c); }
      root.classList.add('tv-hud'); const add = (tag, cls) => { const e = document.createElement(tag); e.className = cls; root.appendChild(e); return e; };
      const E = (this._el = {}); E.svg = svgEl('svg', { class: 'tv-lead' }); root.appendChild(E.svg); E.leads = svgEl('g', {}); E.grips = svgEl('g', {}); E.svg.append(E.leads, E.grips);
      E.labs = add('div', 'tv-labs'); E.legend = add('div', 'tv-legend'); E.scale = add('div', 'tv-scale'); E.scale.innerHTML = '<span></span><i></i>'; E.rubber = add('div', 'tv-rubber'); E.tip = add('div', 'tv-tip'); E.triad = svgEl('svg', { class: 'tv-triad', viewBox: '0 0 92 92', width: 92, height: 92, role: 'group', 'aria-label': 'View direction' }); root.appendChild(E.triad);
      E.ends = ['x', 'y', 'z', '-x', '-y', '-z'].map((k) => { const g = svgEl('g', { class: 'tv-end', role: 'button', 'aria-label': 'View from ' + k.toUpperCase() }), neg = k[0] === '-', col = AX['xyz'.indexOf(k.slice(-1))]; const t = svgEl('title', {}); t.textContent = 'View from ' + k.toUpperCase(); g.append(t); const line = neg ? null : svgEl('line', { stroke: col, 'stroke-width': 2.4, 'stroke-linecap': 'round' }), hit = svgEl('circle', { r: 11, fill: 'transparent' }), c = svgEl('circle', { r: neg ? 4.5 : 8.6, fill: neg ? 'var(--tv-halo)' : col, stroke: col, 'stroke-width': neg ? 1.8 : 0 }); if (line) g.append(line); g.append(hit, c); let tx = null; if (!neg) { tx = svgEl('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: '#fff' }); tx.textContent = k.toUpperCase(); g.append(tx); } g.addEventListener('click', () => this.view(k)); E.triad.append(g); return { k, g, line, hit, c, tx, neg, col }; });
      E.iso = svgEl('circle', { r: 5, cx: 46, cy: 46, class: 'tv-iso' }); const it = svgEl('title', {}); it.textContent = 'Isometric view'; E.iso.append(it); E.iso.addEventListener('click', () => this.view('iso')); E.triad.append(E.iso);
      E.labs.addEventListener('pointerdown', (e) => this._labelDrag(e)); E.labs.addEventListener('dblclick', (e) => { const l = this._labels.find((q) => q.el === e.target.closest('.tv-lab')); if (l) { l.user = null; this._emit('label', { kind: l.kind, index: l.index }); this.invalidate(); } });
      E.grips.addEventListener('pointerdown', (e) => this._gripDrag(e));
    }
    _hudUpdate() {
      const E = this._el; if (!E) return; const M = this._mats(this.W, this.H), o = this._o, I = this._insets; if (this._labDirty) this._makeLabels();
      if (this._hudDirty) { this._hudDirty = false; this._legendDom(); E.triad.style.display = o.triad ? '' : 'none'; E.triad.style.left = I.left + 6 + 'px'; E.triad.style.bottom = I.bottom + 6 + 'px'; E.scale.style.display = o.scaleBar ? '' : 'none'; E.scale.style.right = I.right + 18 + 'px'; E.scale.style.bottom = I.bottom + 14 + 'px'; }
      if (o.triad) { const T = this._triadModel(); let key = ''; for (const a of T) { const e = E.ends.find((q) => q.k === a.k), x = 46 + a.x, y = 46 + a.y; if (e.line) { const l = Math.hypot(a.x, a.y) || 1, c = Math.max(0, l - 8) / l; e.line.setAttribute('x1', 46); e.line.setAttribute('y1', 46); e.line.setAttribute('x2', 46 + a.x * c); e.line.setAttribute('y2', 46 + a.y * c); e.tx.setAttribute('x', x); e.tx.setAttribute('y', y + 0.5); } for (const c of [e.hit, e.c]) { c.setAttribute('cx', x); c.setAttribute('cy', y); } e.g.style.opacity = a.z < -0.35 && e.neg ? 0.45 : 1; key += a.k; } if (key !== this._triKey) { this._triKey = key; let mid = false; for (const a of T) { if (!mid && a.z >= 0) { mid = true; E.triad.append(E.iso); } E.triad.append(E.ends.find((q) => q.k === a.k).g); } if (!mid) E.triad.append(E.iso); } }
      if (o.scaleBar) { const s = this._scaleModel(M); if (s.text !== this._scText) { this._scText = s.text; E.scale.firstChild.textContent = s.text; } E.scale.lastChild.style.width = s.px.toFixed(1) + 'px'; }
      this._grips(M); this._place(this._labels, M, this._obstacles(this.W, this.H));
      const nl = this._labels.length; while (E.leads.childNodes.length < 2 * nl) E.leads.append(svgEl('line', {}), svgEl('circle', { r: 3 })); while (E.leads.childNodes.length > 2 * nl) E.leads.lastChild.remove();
      this._labels.forEach((l, i) => { const a = E.leads.childNodes[2 * i], c = E.leads.childNodes[2 * i + 1], off = l.off2 ? 'none' : ''; l.el.style.display = off; const bare = off || l.kind === 'tag' ? 'none' : ''; a.style.display = l.leadLen < 2 ? 'none' : bare; c.style.display = bare; if (off) return; l.el.style.transform = `translate(${l.x.toFixed(1)}px,${l.y.toFixed(1)}px)`; l.el.classList.toggle('tv-behind', !!l.behind); if (!bare) { a.setAttribute('x1', l.ax); a.setAttribute('y1', l.ay); a.setAttribute('x2', l.lx); a.setAttribute('y2', l.ly); a.setAttribute('class', l.behind ? 'tv-behind' : ''); c.setAttribute('cx', l.ax); c.setAttribute('cy', l.ay); c.setAttribute('fill', l.color || 'var(--tv-ink)'); } });
    }
    _obstacles(W, H) { const I = this._insets, r = []; if (this._legendM) { const L = this._legendM; r.push([L.x - 4, L.y - 4, L.w + 8, L.h + 8]); } if (this._o.triad) r.push([I.left + 6, H - I.bottom - 98, 92, 92]); if (this._o.scaleBar) r.push([W - I.right - 180, H - I.bottom - 44, 172, 36]); return r; }
    _triadModel() { const R = this.cam.R, L = 31; return ['x', 'y', 'z', '-x', '-y', '-z'].map((k) => { const i = 'xyz'.indexOf(k.slice(-1)), s = k[0] === '-' ? -1 : 1; return { k, x: s * R[i] * L, y: -s * R[3 + i] * L, z: s * R[6 + i], neg: s < 0, col: AX[i] }; }).sort((a, b) => a.z - b.z); }
    _scaleModel(M) { const s = M.persp ? M.px[1] * M.D : M.px[0], v = nice(s * 110 * this._unit.k), f = v >= 1e5 || v < 1e-3 ? v.toExponential(0).replace('e+', 'e') : String(+v.toPrecision(3)); return { px: v / this._unit.k / s, text: f + ' ' + this._unit.s }; }

    /* everything needed to draw the legend, for the page and for pictures alike */
    _legendModel(W, H) {
      const f = this._f; if (!f || !this._o.legend || this._o.mode !== 'result') return null; const I = this._insets, n = f.bands, fn = mapFn(f.map, f.low), cat = f.cats, head = (f.title ? 18 : 0) + (f.unit || f.sub ? 17 : 0) + 10;
      const room = H - I.top - I.bottom - 24 - head - (this._o.legendSide === 'left' && this._o.triad ? 104 : 50), h = clamp(room, 60, Math.max(120, Math.min(n * 27, 300))), show = (v) => v * f.unitScale + f.unitOffset, vals = Array.from({ length: n + 1 }, (_, i) => f.max - ((f.max - f.min) * i) / n), S = vals.map(show), fmt = numFmt(S, f.digits, Math.abs(S[0] - S[1])), every = Math.max(1, Math.ceil(15 / (h / n)));
      const cells = []; if (f.style === 'smooth') for (let i = 0; i < 48; i++) cells.push({ y: (i * h) / 48, h: h / 48, c: hex(fn(1 - (i + 0.5) / 48)) }); else for (let i = 0; i < n; i++) cells.push({ y: (i * h) / n, h: h / n, c: hex(fn(f.style === 'iso' ? 1 - (i + 0.5) / n : n > 1 ? 1 - i / (n - 1) : 1)) });
      const ticks = cat ? cat.slice().reverse().map((t, i) => ({ y: ((i + 0.5) * h) / n, text: t })) : S.map((v, i) => ({ y: (i * h) / n, text: fmt(v), end: i === 0 ? 'max' : i === n ? 'min' : null, v: vals[i] })).filter((t, i) => t.end || (i % every === 0 && n - i >= every * 0.99));
      const w = 26 + 8 + Math.max(...ticks.map((t) => t.text.length)) * 7.4 + 8, wide = Math.max(w, Math.min(200, (f.title || '').length * 7)); return { x: this._o.legendSide === 'right' ? W - I.right - wide - 16 : I.left + 16, y: I.top + 14, w: wide, h: head + h + 8, head, barH: h, barW: 18, cells, ticks, title: f.title, sub: [f.unit, f.sub].filter(Boolean).join(' · '), iso: f.style === 'iso' };
    }
    _legendDom() {
      const E = this._el.legend, L = (this._legendM = this._legendModel(this.W, this.H)); if (!L) { E.style.display = 'none'; E.textContent = ''; return; } if (E.querySelector('input')) return;
      E.style.display = ''; E.style.left = L.x + 'px'; E.style.top = L.y + 'px'; E.style.width = L.w + 'px'; E.textContent = ''; const mk = (t, c, p, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; p.append(e); return e; };
      if (L.title) mk('div', 'tv-title', E, L.title); if (L.sub) mk('div', 'tv-sub', E, L.sub); const b = mk('div', 'tv-bar', E); b.style.height = L.barH + 'px';
      for (const c of L.cells) { const i = mk('i', '', b); i.style.cssText = `top:${c.y}px;height:${c.h + (this._f.style === 'smooth' ? 0.6 : 0)}px;background:${c.c}`; }
      for (const t of L.ticks) { const e = mk(t.end ? 'button' : 'span', 'tv-tick', b, t.text); e.style.top = t.y + 'px'; if (t.end) { e.type = 'button'; e.title = t.end === 'max' ? 'Change the top of the scale' : 'Change the bottom of the scale'; e.addEventListener('click', () => this._tickEdit(e, t)); } }
    }
    _tickEdit(btn, t) {
      const f = this._f, i = document.createElement('input'); i.className = 'tv-tick'; i.style.top = btn.style.top; i.value = btn.textContent.replace('\u2212', '-'); i.setAttribute('aria-label', btn.title); btn.replaceWith(i); i.focus(); i.select(); let done = false;
      const end = (ok) => { if (done) return; done = true; const x = parseFloat(i.value.replace('\u2212', '-').replace(',', '.')), v = (x - f.unitOffset) / f.unitScale; i.remove(); if (ok && isFinite(v) && this._f === f && (t.end === 'max' ? v > f.min : v < f.max) && this._emit('legend', { end: t.end, value: v, min: t.end === 'min' ? v : f.min, max: t.end === 'max' ? v : f.max })) f[t.end] = v; this._hudDirty = true; this.invalidate(); this.canvas.focus({ preventScroll: true }); };
      i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); }); i.addEventListener('blur', () => end(true));
    }

    _makeLabels() {
      this._labDirty = false; const old = new Map(this._labels.map((l) => [l.key, l])), L = [], E = this._el, m = this._mesh, add = (key, kind, text, p, o, node) => { const on = m && node != null && node >= 0 && node < m.nn; if (on) p = [0, 1, 2].map((k) => m.X[3 * node + k] + m.org[k]); const q = old.get(key), l = Object.assign({ key, kind, text: String(text), p: [p[0], p[1], p[2]], tie: on ? [[node, 1]] : this._tie(p), prio: 5, user: q && q.user && len(sub(q.p, p)) < 1e-12 ? q.user : null, last: q ? q.last : -1, behind: q ? q.behind : false }, o); L.push(l); };
      if (this._ext) for (const k of ['max', 'min']) { const e = this._ext[k]; if (e && e.p) add(k, k, new RegExp(k, 'i').test(e.text) ? e.text : (k === 'max' ? 'Max ' : 'Min ') + e.text, e.p, { prio: k === 'max' ? 0 : 1, color: k === 'max' ? '#cf3f2e' : '#3667b8' }, e.node); }
      this._probes.forEach((p, i) => { if (p.p) add('p' + (p.id != null ? p.id : i), 'probe', p.text, p.p, { prio: 2, index: i }, p.node); });
      if (this._o.labels) { this._hi.forEach((h, i) => { if (!h.label || !(h.items || []).length) return; const c = this._centre(h.items); if (c) add('h' + i, 'scope', h.label, c, { prio: 4, color: hex(rgb(h.color || this._theme.accent)) }); }); if (this._symDirty) this._makeSymbols(); (this._symTags || []).forEach((t, i) => add('s' + i + t.text, 'tag', t.text, t.p, { prio: 3, color: t.color, dir: t.off })); this._labDirty = false; }
      L.sort((a, b) => a.prio - b.prio); this._labels = L; if (!E) return; E.labs.textContent = '';
      for (const l of L) { const e = (l.el = document.createElement('div')); e.className = 'tv-lab tv-' + l.kind; if (l.color) { e.style.setProperty('--c', l.color); if (l.kind === 'tag') e.style.color = luma(rgb(l.color)) > 0.55 ? '#111' : '#fff'; } if (l.kind === 'max' || l.kind === 'min') e.append(svgTri(l.kind)); e.append(document.createTextNode(l.text)); E.labs.append(e); }
      for (const l of L) { l.w = l.el.offsetWidth; l.h = l.el.offsetHeight; }
    }
    /* middle of a scope, moved onto its surface */
    _centre(items) { let best = null, n = 0; for (const it of items.slice(0, 60)) { const P = it.kind === 'face' || it.kind === 'body' ? this._spread([it], 1).map((q) => q.p) : this._pointsOf(it); if (P.length) { const p = it.kind === 'edge' ? P[P.length >> 1] : P[0]; if (!best) best = p; n++; } } return n ? best : null; }
    /* choose a spot for every label: near its point, inside the view, clear of the others, and steady from frame to frame */
    _place(list, M, obst) {
      const done = obst.map((r) => r.slice()), W = M.W, H = M.H, dirs = [[1, -1], [-1, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [0, -1], [0, 1]], pts = [];
      for (const l of list) { let p = this._now(l.p, l.tie); const q0 = this._proj(M, p); if (l.dir) { const d = l.dir.d ? unit(l.dir.d) : [M.R[3], M.R[4], M.R[5]]; p = [0, 1, 2].map((k) => p[k] + d[k] * l.dir.k * q0[3]); } const q = this._proj(M, p), gone = this._sec && this._sec.some((c) => dot(c.n, sub(q0.w || (q0.w = this._now(l.p, l.tie)), c.o)) * (c.flip ? -1 : 1) > 2 * q0[3]); l.ax = q[0]; l.ay = q[1]; l.off2 = gone || !(q[0] > -20 && q[0] < W + 20 && q[1] > -20 && q[1] < H + 20 && q[2] < 0 === (M.persp || q[2] < 0)) || !this._labelOn(l); l.dv = [0, -1]; if (l.dir) { const a = l.ax - q0[0], b = l.ay - q0[1], s = Math.hypot(a, b); if (s > 4) l.dv = [a / s, b / s]; } if (!l.off2) pts.push(l); }
      const over = (x, y, w, h, r) => Math.max(0, Math.min(x + w, r[0] + r[2]) - Math.max(x, r[0])) * Math.max(0, Math.min(y + h, r[1] + r[3]) - Math.max(y, r[1]));
      for (const l of pts) {
        const { w, h } = l; let bx = 0, by = 0, bc = 1e9, bi = -1;
        if (l.user) { bx = l.ax + l.user[0]; by = l.ay + l.user[1]; }
        else {
          const tag = l.kind === 'tag', test = (x, y, c, i) => { for (const r of done) { const a = over(x - 3, y - 2, w + 6, h + 4, r); if (a > 0) c += 40 + (60 * a) / (w * h); } for (const q of pts) if (q !== l && !tag && q.ax > x - 4 && q.ax < x + w + 4 && q.ay > y - 4 && q.ay < y + h + 4) c += 14; if (x < 4 || y < 4 || x + w > W - 4 || y + h > H - 4) c += 70; if (i === l.last) c -= 5; if (c < bc) { bc = c; bx = x; by = y; bi = i; } };
          if (tag) { const r = 5 + Math.abs(l.dv[0]) * w * 0.5 + Math.abs(l.dv[1]) * h * 0.5; for (let k = 0; k < 9; k++) { const a = k * 0.7 * (k & 1 ? 1 : -1), c = Math.cos(a), s = Math.sin(a), dx = l.dv[0] * c - l.dv[1] * s, dy = l.dv[0] * s + l.dv[1] * c, rr = r + (k > 4 ? 14 : 0); test(l.ax + dx * rr - w / 2, l.ay + dy * rr - h / 2, k * 3, k); } }
          else for (let j = 0; j < 4; j++) { const d = [16, 38, 66, 100][j]; for (let i = 0; i < 8; i++) { const [sx, sy] = dirs[i], e = sx && sy ? d * 0.8 : d; test(l.ax + sx * e - (sx < 0 ? w : sx ? 0 : w / 2), l.ay + sy * e - (sy < 0 ? h : sy ? 0 : h / 2), i * 1.2 + j * 6, 8 * j + i); } if (bc < 12 && j) break; }
        }
        l.last = bi; l.x = bx; l.y = by; done.push([bx, by, w, h]); l.lx = clamp(l.ax, bx, bx + w); l.ly = clamp(l.ay, by, by + h); l.leadLen = Math.hypot(l.lx - l.ax, l.ly - l.ay);
      }
    }
    _labelOn(l) { return l.kind === 'max' || l.kind === 'min' || l.kind === 'probe' ? this._o.mode === 'result' || l.kind === 'probe' : true; }
    _labelDrag(e) {
      const el = e.target.closest('.tv-lab'), l = this._labels.find((q) => q.el === el); if (!l || e.button) return; e.preventDefault(); e.stopPropagation(); const x0 = e.clientX - l.x, y0 = e.clientY - l.y; el.setPointerCapture(e.pointerId); el.classList.add('tv-grab');
      const mv = (q) => { l.user = [q.clientX - x0 - l.ax, q.clientY - y0 - l.ay]; this.invalidate(); }, up = () => { el.classList.remove('tv-grab'); el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); }; el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    }
    /* once the view rests, labels whose point is hidden behind the body are dimmed */
    _occlusion() {
      const L = this._labels.filter((l) => !l.off2); if (!L.length || !this._surf() || !this._ids()) return; let ch = false; const M = this._idM, P = M.P;
      for (const l of L) { if (l.ax < 0 || l.ay < 0 || l.ax >= this.W || l.ay >= this.H) continue; const r = this._read(l.ax - 1, l.ay - 1, 3, 3), q = this._proj(M, l.kind === 'tag' ? this._tagPoint(M, l) : this._now(l.p, l.tie)), z = q[2] + 7 * q[3], nd = M.persp ? (P[10] * z + P[14]) / -z : P[10] * z + P[14], mine = nd * 0.5 + 0.5; let front = 0, n = 0; for (let i = 0; i < r.a.length; i += 4) { n++; if (r.a[i]) { F1[0] = r.a[i + 1]; if (F2[0] < mine) front++; } } const b = front === n; if (b !== !!l.behind) { l.behind = b; ch = true; } }
      this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null); if (ch) for (const l of L) { l.el && l.el.classList.toggle('tv-behind', !!l.behind); } if (ch) { const E = this._el; if (E) this._labels.forEach((l, i) => { const a = E.leads.childNodes[2 * i]; if (a) a.setAttribute('class', l.behind ? 'tv-behind' : ''); }); }
    }

    _tagPoint(M, l) { const p = this._now(l.p, l.tie), q = this._proj(M, p), d = l.dir ? (l.dir.d ? unit(l.dir.d) : [M.R[3], M.R[4], M.R[5]]) : [0, 0, 0], k = l.dir ? l.dir.k * q[3] : 0; return [p[0] + d[0] * k, p[1] + d[1] * k, p[2] + d[2] * k]; }
    /* handles that slide the section planes */
    _grips(M) {
      const G = this._el.grips, S = this._sec || []; while (G.childNodes.length > S.length) G.lastChild.remove(); while (G.childNodes.length < S.length) { const g = svgEl('g', { class: 'tv-grip' }); const t = svgEl('title', {}); t.textContent = 'Drag to move the cut'; g.append(t, svgEl('circle', { r: 13 }), svgEl('path', { d: 'M-9 0H9M-9 0l4-3.6M-9 0l4 3.6M9 0l-4-3.6M9 0l-4 3.6' })); G.append(g); }
      S.forEach((pl, i) => { const R = this._secRect(pl), g = G.childNodes[i]; if (!R) return; let best = null; for (const p of R) { const q = this._proj(M, p); if (!best || q[1] < best[1] - 0.5) best = q.concat(p); } const p = best.slice(4), a = this._proj(M, p), k = a[3] * 40, b = this._proj(M, [p[0] + pl.n[0] * k, p[1] + pl.n[1] * k, p[2] + pl.n[2] * k]), dx = (b[0] - a[0]) / 40, dy = (b[1] - a[1]) / 40, l = Math.hypot(dx, dy); pl._d = l > 0.12 ? [dx / (l * l), dy / (l * l), a[3]] : [0, -1, a[3]]; const x = clamp(a[0], 18, M.W - 18), y = clamp(a[1], 18, M.H - 18); g.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${l > 0.12 ? ((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(1) : 90})`); g._i = i; g.style.setProperty('--c', pl.color || 'var(--tv-accent)'); });
    }
    _gripDrag(e) {
      const g = e.target.closest('.tv-grip'); if (!g || e.button) return; e.preventDefault(); e.stopPropagation(); const i = g._i, pl = this._sec[i], o0 = pl.o.slice(), x0 = e.clientX, y0 = e.clientY, d = pl._d; g.setPointerCapture(e.pointerId); this._drag = this._drag || { grip: 1 }; const B = this._bounds();
      const mv = (q) => { let s = ((q.clientX - x0) * d[0] + (q.clientY - y0) * d[1]) * d[2]; const c = dot(pl.n, sub(o0, B.c)); s = clamp(c + s, -B.r * 1.02, B.r * 1.02) - c; pl.o = [0, 1, 2].map((k) => o0[k] + pl.n[k] * s); this._cap = null; this._dropCap(); this._idDirty = this._shadowDirty = true; this.invalidate(); this._emit('section', { index: i, planes: this._plain(), done: false }); };
      const up = () => { this._drag = null; g.removeEventListener('pointermove', mv); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up); this._emit('section', { index: i, planes: this._plain(), done: true }); this.invalidate(); }; g.addEventListener('pointermove', mv); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
    }
    _plain() { return (this._sec || []).map((p) => ({ o: p.o.slice(), n: p.n.slice(), flip: p.flip })); }

    /* ---------- picture for a report ---------- */
    toImage(opt) {
      const o = Object.assign({ w: 1600, h: 900, legend: true, triad: true, scaleBar: true, labels: true, type: 'image/png' }, opt || {}), s = o.scale || Math.max(1, Math.min(o.w / 960, o.h / 540)), W = o.w / s, H = o.h / s, c = this.canvas, cam = this.cam, keep = [this.W, this.H, c.width, c.height, Object.assign({}, this._o), Object.assign({}, this._insets), this._hot], asp = W / H, asp0 = this.W / this.H;
      if (this._tween) { this.cam = { t: this._tween.b.t, R: this._tween.b.R, h: this._tween.b.h }; this._tween = null; } const base = this.cam; this.cam = { t: base.t, R: base.R, h: base.h * (asp < asp0 ? asp0 / asp : 1) }; if (this._hot) { this._hot = null; this._tint++; this._markB = null; }
      Object.assign(this._o, { legend: o.legend && keep[4].legend, triad: o.triad && keep[4].triad, scaleBar: o.scaleBar && keep[4].scaleBar }); this._insets = { top: 0, right: 0, bottom: 0, left: 0 }; if (o.bg) { this._bgA = o.bg; this._bgB = o.bg2 || o.bg; } this.W = W; this.H = H; if (o.fit) this.cam = this._fitCam(base.R);
      const out = document.createElement('canvas'); out.width = o.w; out.height = o.h; const x = out.getContext('2d');
      try { c.width = o.w; c.height = o.h; this._draw(W, H, s); x.drawImage(c, 0, 0, o.w, o.h); x.scale(s, s); this._paint(x, W, H, o); }
      finally { this._bgA = this._bgB = null; this.W = keep[0]; this.H = keep[1]; c.width = keep[2]; c.height = keep[3]; this._o = keep[4]; this._insets = keep[5]; this.cam = base === cam ? cam : base; this._idDirty = this._hudDirty = true; this._labDirty = true; this._draw(this.W, this.H, this.dpr * this._q); this.invalidate(); }
      return o.canvas ? out : out.toDataURL(o.type, o.quality);
    }
    _paint(x, W, H, o) { // the overlay again, on a 2D canvas
      const T = this._theme, ink = T.ink, bg = o.bg ? rgb(o.bg) : mix(rgb(T.bg0), rgb(T.bg1), 0.5), halo = hex(bg), fam = (/(?:\d+(?:\.\d+)?(?:px|pt|em|rem)(?:\/[\d.]+)?)\s+(.+)$/.exec(T.font) || [0, /\d/.test(T.font) ? 'sans-serif' : T.font])[1], dark = luma(bg) < 0.4, paper = hex(mix(bg, dark ? [0.1, 0.12, 0.14] : [1, 1, 1], dark ? 0.25 : 0.7)), inkC = o.bg && luma(rgb(ink)) > 0.5 === !dark ? (dark ? '#f2f5f6' : '#1c2529') : ink;
      const M = this._mats(W, H), text = (s, X, Y, font, col, al) => { x.font = font + ' ' + fam; x.textAlign = al || 'left'; x.textBaseline = 'middle'; x.lineJoin = 'round'; x.strokeStyle = halo; x.lineWidth = 3; x.strokeText(s, X, Y); x.fillStyle = col || inkC; x.fillText(s, X, Y); };
      const L = (this._legendM = this._legendModel(W, H)); if (L) { let y = L.y; if (L.title) { text(L.title, L.x, y + 9, '600 13px'); y += 18; } if (L.sub) { text(L.sub, L.x, y + 8, '12px'); } y = L.y + L.head; for (const c of L.cells) { x.fillStyle = c.c; x.fillRect(L.x, y + c.y, L.barW, c.h + 0.6); } x.strokeStyle = inkC; x.globalAlpha = 0.55; x.lineWidth = 1; x.strokeRect(L.x, y, L.barW, L.barH); x.globalAlpha = 1; for (const t of L.ticks) { x.strokeStyle = inkC; x.lineWidth = 1; x.beginPath(); x.moveTo(L.x + L.barW, y + t.y); x.lineTo(L.x + L.barW + 4, y + t.y); x.stroke(); text(t.text, L.x + L.barW + 9, y + t.y, t.end ? '600 12px' : '12px'); } }
      if (this._o.triad) { const cx = 52, cy = H - 52; for (const a of this._triadModel()) { const l = Math.hypot(a.x, a.y) || 1, k = Math.max(0, l - 8) / l; if (!a.neg) { x.strokeStyle = a.col; x.lineWidth = 2.4; x.lineCap = 'round'; x.beginPath(); x.moveTo(cx, cy); x.lineTo(cx + a.x * k, cy + a.y * k); x.stroke(); } x.beginPath(); x.arc(cx + a.x, cy + a.y, a.neg ? 4.5 : 8.6, 0, 7); x.fillStyle = a.neg ? halo : a.col; x.fill(); if (a.neg) { x.strokeStyle = a.col; x.lineWidth = 1.8; x.stroke(); } else { x.font = '600 12px ' + fam; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#fff'; x.fillText(a.k.toUpperCase(), cx + a.x, cy + a.y + 0.5); } } }
      if (this._o.scaleBar) { const s = this._scaleModel(M), X = W - 18 - s.px, Y = H - 18; x.strokeStyle = halo; x.lineWidth = 4; const bar = () => { x.beginPath(); x.moveTo(X, Y - 5); x.lineTo(X, Y); x.lineTo(X + s.px, Y); x.lineTo(X + s.px, Y - 5); x.stroke(); }; bar(); x.strokeStyle = inkC; x.lineWidth = 1.5; bar(); text(s.text, X + s.px / 2, Y - 13, '12px', null, 'center'); }
      if (o.labels) { this._makeLabelsIfNeeded(); const ls = this._labels.map((l) => Object.assign({}, l)); this._place(ls, M, this._obstacles(W, H)); for (const l of ls) { if (l.off2) continue; const tag = l.kind === 'tag'; x.save(); if (l.behind) x.globalAlpha = 0.65; if (!tag) { if (l.leadLen >= 2) { x.strokeStyle = inkC; x.lineWidth = 1; if (l.behind) x.setLineDash([2, 2]); x.beginPath(); x.moveTo(l.ax, l.ay); x.lineTo(l.lx, l.ly); x.stroke(); x.setLineDash([]); } x.beginPath(); x.arc(l.ax, l.ay, 3, 0, 7); x.fillStyle = l.color || inkC; x.fill(); } x.beginPath(); if (x.roundRect) x.roundRect(l.x, l.y, l.w, l.h, 4); else x.rect(l.x, l.y, l.w, l.h); x.fillStyle = tag ? l.color : paper; x.fill(); if (!tag) { x.strokeStyle = l.color || inkC; x.save(); if (!l.color) x.globalAlpha *= 0.35; x.lineWidth = 1; x.stroke(); x.restore(); } const tri = l.kind === 'max' || l.kind === 'min'; if (tri) { const X = l.x + 12, Y = l.y + l.h / 2, d = l.kind === 'max' ? 1 : -1; x.fillStyle = l.color; x.beginPath(); x.moveTo(X, Y - 4 * d); x.lineTo(X + 4.5, Y + 4 * d); x.lineTo(X - 4.5, Y + 4 * d); x.fill(); } x.font = (tag ? '600 ' : '') + '12px ' + fam; x.textAlign = tri ? 'right' : 'center'; x.textBaseline = 'middle'; x.fillStyle = tag ? (luma(rgb(l.color)) > 0.55 ? '#111' : '#fff') : inkC; x.fillText(l.text, tri ? l.x + l.w - 8 : l.x + l.w / 2, l.y + l.h / 2 + 0.5); x.restore(); } }
    }
    _makeLabelsIfNeeded() { if (this._labDirty) this._makeLabels(); }

    /* ---------- mouse, touch, keys ---------- */
    _listen() {
      const c = this.canvas; if (!c.hasAttribute('tabindex')) c.tabIndex = 0; if (!c.hasAttribute('aria-label')) { c.setAttribute('role', 'img'); c.setAttribute('aria-label', '3D view of the model'); } c.style.touchAction = 'none'; const L = (this._offs = []), on = (t, e, f, o) => { t.addEventListener(e, f, o); L.push(() => t.removeEventListener(e, f, o)); };
      on(c, 'pointerdown', (e) => this._down(e)); on(c, 'pointermove', (e) => this._moveEv(e)); on(c, 'pointerup', (e) => this._up(e)); on(c, 'pointercancel', (e) => this._up(e, true)); on(c, 'pointerleave', () => this._hover(null)); on(c, 'contextmenu', (e) => e.preventDefault()); on(c, 'wheel', (e) => this._wheel(e), { passive: false }); on(c, 'keydown', (e) => this._key(e)); on(c, 'dblclick', (e) => { const h = this.pick(...this._xy(e)); this._emit('dblclick', { items: h ? h.items : [], p: h && h.p }); });
      on(c, 'mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // no autoscroll on the middle button
      on(c, 'webglcontextlost', (e) => { e.preventDefault(); this._lost = true; this._emit('contextlost', {}); }); on(c, 'webglcontextrestored', () => { this._lost = false; for (const s of [this._geo && this._geo.surf, this._mesh]) if (s) s.gpu = null; this._cutL = null; this._secKey = null; this._gpuReset(); this.invalidate(); this._emit('contextrestored', {}); });
      this._ro = new ResizeObserver(() => { const w = this.W, h = this.H; this._resize(); if (w !== this.W || h !== this.H) { if (this._fitted && w < 8) this.fit(false); this._force = true; if (this._raf) cancelAnimationFrame(this._raf); this._raf = 0; this._frameDraw(performance.now()); } }); this._ro.observe(c);
    }
    _xy(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
    _down(e) {
      const [x, y] = this._xy(e), c = this.canvas; c.focus({ preventScroll: true }); try { c.setPointerCapture(e.pointerId); } catch (_) {} this._tween = null; this._pt.set(e.pointerId, { x, y }); this._setHot(null); clearTimeout(this._long);
      if (e.pointerType === 'touch') {
        if (this._pt.size === 2) { this._drag = { how: 'pinch', moved: true }; this._pinch = this._pinchState(); return; } if (this._pt.size > 2) return;
        this._drag = { how: 'orbit', touch: true, x, y, x0: x, y0: y, moved: false, b: 0 }; this._long = setTimeout(() => { const d = this._drag; if (d && d.touch && !d.moved) { this._drag = null; this._context(e, x, y); } }, 550); return;
      }
      const L = this._o.leftDrag, how = e.button === 0 ? (this._o.zoomBox ? 'zoombox' : e.altKey ? 'orbit' : e.shiftKey ? 'pan' : L === 'select' ? (this._o.dragSelect === 'paint' ? 'paint' : 'box') : L) : e.button === 1 || e.button === 2 ? (e.ctrlKey || e.metaKey || e.shiftKey ? 'pan' : e.altKey ? 'roll' : 'orbit') : null; if (!how) return;
      this._drag = { how, x, y, x0: x, y0: y, moved: false, b: e.button, add: e.ctrlKey || e.metaKey };
    }
    _pinchState() { const [a, b] = [...this._pt.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1, a: Math.atan2(b.y - a.y, b.x - a.x) }; }
    _moveEv(e) {
      const [x, y] = this._xy(e), d = this._drag, p = this._pt.get(e.pointerId); if (p) { p.x = x; p.y = y; }
      if (!d || d.grip) { if (e.pointerType !== 'touch' && !d) this._hover([x, y]); return; }
      if (d.how === 'pinch') { if (this._pt.size < 2) return; const s = this._pinchState(), o = this._pinch; this._pan(s.x - o.x, s.y - o.y); this._zoomAt(s.x, s.y, o.d / s.d); this._orbit(0, 0, s.a - o.a, [s.x, s.y]); this._pinch = s; return; }
      if (!d.moved) { if (Math.hypot(x - d.x0, y - d.y0) < (d.touch ? 8 : 4)) return; d.moved = true; clearTimeout(this._long); if (d.how === 'orbit' || d.how === 'roll') { const h = this._heavy() ? null : this.pick(d.x0, d.y0, 'body'); this._pivot = h && h.at ? h.at : this._bounds().c; } if (d.how === 'paint') { d.items = new Map(); this._paintPick(d, d.x0, d.y0); } }
      const dx = x - d.x, dy = y - d.y; d.x = x; d.y = y;
      if (d.how === 'orbit') this._orbit(dx, dy, 0); else if (d.how === 'roll') this._orbit(0, 0, (dx + dy) * 0.008); else if (d.how === 'pan') this._pan(dx, dy); else if (d.how === 'zoom') this._zoomAt(d.x0, d.y0, Math.exp(dy * 0.008)); else if (d.how === 'paint') { const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 6)); for (let i = 1; i <= n; i++) this._paintPick(d, x - dx + (dx * i) / n, y - dy + (dy * i) / n); } else this._rubber(d, x, y);
    }
    _heavy() { return (this.idMs || 0) > 250; }
    _up(e, cancel) {
      const [x, y] = this._xy(e), d = this._drag, touch = e.pointerType === 'touch'; this._pt.delete(e.pointerId); clearTimeout(this._long); if (this._el) this._el.rubber.style.display = 'none';
      if (!d || d.grip) return; if (d.how === 'pinch') { if (this._pt.size === 1) { const p = [...this._pt.values()][0]; this._drag = { how: 'orbit', touch: true, x: p.x, y: p.y, x0: p.x, y0: p.y, moved: true }; this._pivot = this._bounds().c; } else if (!this._pt.size) this._drag = null; this.invalidate(); return; }
      this._drag = null; if (this._pivot) { this._pivot = null; this.invalidate(); } if (cancel) { this.invalidate(); return; }
      const add = e.ctrlKey || e.metaKey || !!d.add;
      if (!d.moved) { if (d.b === 2) { this._context(e, x, y); return; } if (d.b === 0) this._click(x, y, add, e, touch); return; }
      if (d.how === 'zoombox') { this._o.zoomBox = false; this.zoomToBox(d.x0, d.y0, x, y); this._emit('zoombox', {}); }
      else if (d.how === 'box' && this._o.pickKind !== 'none') { const items = this.pickBox(d.x0, d.y0, x, y, x > d.x0); this._emit('pick', { items, additive: add, box: true, p: null, node: null }); }
      else if (d.how === 'paint') this._emit('pick', { items: [...d.items.values()], additive: add, box: true, p: null, node: null });
      this.invalidate();
    }
    _click(x, y, add, e, touch) {
      let h = this.pick(x, y); if (touch && (!h || !h.items.length)) for (const [a, b] of [[8, 0], [-8, 0], [0, 8], [0, -8]]) { const q = this.pick(x + a, y + b); if (q && q.items.length) { h = q; break; } }
      const d = { items: h ? h.items : [], additive: add, p: h ? h.p : null, at: h ? h.at : null, node: h ? h.node : null, elem: h ? h.elem : null, part: h ? h.part : null, normal: h ? h.n : null, value: h ? h.value : null, x, y, event: e }; if (this._o.probeMode) { if (h) this._emit('probe', d); return; } if (this._o.pickKind !== 'none') this._emit('pick', d);
    }
    _context(e, x, y) { const h = this.pick(x, y); this._emit('context', { x, y, clientX: e.clientX, clientY: e.clientY, items: h ? h.items : [], p: h ? h.p : null, node: h ? h.node : null, part: h ? h.part : null }); }
    _paintPick(d, x, y) { const h = this.pick(x, y); if (h) for (const i of h.items) { const k = i.part + ':' + i.id; if (!d.items.has(k)) { d.items.set(k, i); this._emit('paint', { items: [...d.items.values()], additive: d.add }); } } }
    _rubber(d, x, y) { if (!this._el) return; const s = this._el.rubber.style; s.display = 'block'; s.left = Math.min(x, d.x0) + 'px'; s.top = Math.min(y, d.y0) + 'px'; s.width = Math.abs(x - d.x0) + 'px'; s.height = Math.abs(y - d.y0) + 'px'; s.borderStyle = x > d.x0 || d.how === 'zoombox' ? 'solid' : 'dashed'; }
    /* hover is looked up at most once a frame, and only while nothing moves */
    _hover(q) { this._hq = q; if (!q) { this._setHot(null); this._tip(null); if (this._hh) { this._hh = false; this._emit('hover', null); } return; } if (this._hr) return; const run = () => { this._hr = 0; const p = this._hq; if (!p || this._drag || this.playing || this._tween || this._dead || this._lost || (this._o.pickKind === 'none' && !this._o.probeMode)) return; const h = this.pick(p[0], p[1]); this._setHot(h && h.items[0] && !this._o.probeMode ? h.items[0] : null); this._tip(this._o.probeMode ? h : null, p); this.canvas.style.cursor = this._o.probeMode || this._o.zoomBox ? 'crosshair' : h && h.items.length ? 'pointer' : ''; this._hh = !!h; this._emit('hover', h ? { items: h.items, p: h.p, at: h.at, node: h.node, elem: h.elem, part: h.part, value: h.value, x: p[0], y: p[1] } : null); }; this._hr = this._heavy() ? setTimeout(run, 120) : requestAnimationFrame(run); }
    _setHot(it) { const a = this._hot, same = a === it || (a && it && a.part === it.part && a.kind === it.kind && a.id === it.id); if (same) return; this._hot = it; this._marksDirty(); }
    _tip(h, p) { if (!this._el) return; const t = this._el.tip, f = this._f; if (!h || h.value == null || !f) { t.style.display = 'none'; return; } const s = (v) => v * f.unitScale + f.unitOffset; t.textContent = numFmt([s(f.min), s(f.max)], f.digits, Math.abs(s(f.max) - s(f.min)) / 100)(s(h.value)) + (f.unit ? ' ' + f.unit : ''); t.style.display = 'block'; const w = t.offsetWidth; t.style.transform = `translate(${p[0] + 16 + w > this.W ? p[0] - w - 12 : p[0] + 16}px,${Math.max(4, p[1] - 30)}px)`; }

    _orbit(dx, dy, roll, at) {
      const c = this.cam, k = 0.0085, P = this._pivot || this._bounds().c, v = app3(c.R, sub(P, c.t)); let R;
      if (roll) { R = mul3(rotZ(-roll), c.R); } else if (this._o.orbitStyle === 'turntable') { R = mul3(rotX(dy * k), mul3(c.R, rotZ(dx * k))); if (R[5] < 0 && c.R[5] >= 0) R = mul3(c.R, rotZ(dx * k)); } else R = mul3(mul3(rotX(dy * k), rotY(dx * k)), c.R);
      const r0 = unit([R[0], R[1], R[2]]), b0 = unit(cross(r0, [R[3], R[4], R[5]])), u0 = cross(b0, r0); R = [...r0, ...u0, ...b0]; let w = v; if (at) { const M = this._mats(this.W, this.H), s = M.px[0] || M.px[1] * M.D; w = [(at[0] - this.W / 2) * s, (this.H / 2 - at[1]) * s, 0]; const p = appT(c.R, w); this.cam = { t: sub([c.t[0] + p[0], c.t[1] + p[1], c.t[2] + p[2]], appT(R, w)), R, h: c.h }; } else this.cam = { t: sub(P, appT(R, w)), R, h: c.h };
      this._moved();
    }
    _pan(dx, dy) { const c = this.cam, s = (2 * c.h) / this.H, d = appT(c.R, [-dx * s, dy * s, 0]); this.cam = { t: [c.t[0] + d[0], c.t[1] + d[1], c.t[2] + d[2]], R: c.R, h: c.h }; this._moved(); }
    _zoomAt(x, y, k) { const c = this.cam, B = this._bounds().r || 1, h = clamp(c.h * k, B * 1e-6, B * 200); k = h / c.h; const s = (2 * c.h) / this.H, d = appT(c.R, [(x - this.W / 2) * s * (1 - k), (this.H / 2 - y) * s * (1 - k), 0]); this.cam = { t: [c.t[0] + d[0], c.t[1] + d[1], c.t[2] + d[2]], R: c.R, h }; this._moved(); }
    _wheel(e) {
      e.preventDefault(); this._tween = null; const [x, y] = this._xy(e), d = e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1);
      if (this._o.persp && (!this._wz || performance.now() - this._wz > 400)) { const h = this._heavy() ? null : this.pick(x, y, 'body'), c = this.cam; if (h && h.at) { const z = dot([c.R[6], c.R[7], c.R[8]], sub(h.at, c.t)), D = c.h / Math.tan(FOV / 2); if (D - z > D * 0.02) this.cam = { t: [c.t[0] + c.R[6] * z, c.t[1] + c.R[7] * z, c.t[2] + c.R[8] * z], R: c.R, h: (c.h * (D - z)) / D }; } }
      this._wz = performance.now(); this._zoomAt(x, y, Math.exp(clamp(d, -240, 240) * (e.ctrlKey ? 0.008 : 0.0016)));
    }
    zoomToBox(x0, y0, x1, y1) { const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0); if (w < 5 || h < 5) return; const c = this.cam, s = (2 * c.h) / this.H, k = Math.max(w / this.W, h / this.H), d = appT(c.R, [((x0 + x1) / 2 - this.W / 2) * s, (this.H / 2 - (y0 + y1) / 2) * s, 0]); this._go({ t: [c.t[0] + d[0], c.t[1] + d[1], c.t[2] + d[2]], R: c.R, h: c.h * k }, true); }
    _key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return; const a = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; let ok = true;
      if (a) { if (e.shiftKey) this._pan(a[0] * 40, a[1] * 40); else { const s = Math.PI / 12 / 0.0085, c = this.cam; this._pivot = null; const from = { t: c.t, R: c.R, h: c.h }; if (this._tween) { this.cam = { t: this._tween.b.t, R: this._tween.b.R, h: c.h }; this._tween = null; } this._orbit(a[0] * s, a[1] * s, 0); const to = this.cam; this.cam = from; this._go(to, true); } }
      else if (e.key === 'f' || e.key === 'F') this.fit(true); else if (e.key === 'Home') this.view('iso'); else if (e.key === '+' || e.key === '=') this.zoom(0.8); else if (e.key === '-' || e.key === '_') this.zoom(1.25); else if (e.key === 'Escape') { this._o.zoomBox = false; if (this._drag) { this._drag = null; if (this._el) this._el.rubber.style.display = 'none'; } ok = false; } else ok = false;
      if (ok) { e.preventDefault(); e.stopPropagation(); }
    }

    /* sizes and timing, for tests and the status bar */
    stats() { const s = this._surf(); return { triangles: s ? s.nt : 0, nodes: s ? s.nn : 0, drawMs: this.drawMs || 0, idMs: this.idMs || 0, textures: this._mem.nTex, buffers: this._mem.nBuf, bytes: this._mem.tex + this._mem.buf, quality: this._q }; }
    dispose() {
      this._dead = true; cancelAnimationFrame(this._raf); clearTimeout(this._idleT); clearTimeout(this._long); this._ro.disconnect(); for (const f of this._offs) f(); for (const s of [this._geo && this._geo.surf, this._mesh]) if (s) this._dropSurf(s); for (const k of Object.keys(this._gb)) this._drop(k); this._dropDef(true);
      if (this._el) { this.overlay.textContent = ''; this.overlay.classList.remove('tv-hud'); } const x = this.gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); this._ev = {};
    }
  }
  /* plain properties: read or set them at any time */
  for (const k of Object.keys(OPTS)) Object.defineProperty(Viewer.prototype, k, { get() { return this._o[k]; }, set(x) { if (this._o[k] === x) return; this._o[k] = x; this._changed(k); } });
  Viewer.prototype._changed = function (k) {
    if (k === 'mode') { this._setPhase(); this._shadowDirty = this._symDirty = this._labDirty = true; this._hot = null; } if (k === 'ground') this._shadowDirty = true; if (k === 'labels' || k === 'symbolScale') this._symDirty = this._labDirty = true;
    if (k === 'persp') this._idDirty = true; if (k === 'pickKind' || k === 'mode' || k === 'probeMode') { this._hot = null; this._tint++; this._markB = null; this._idDirty = true; this._tip(null); } if (k === 'zoomBox' || k === 'probeMode') this.canvas.style.cursor = this._o.zoomBox || this._o.probeMode ? 'crosshair' : ''; this._hudDirty = true; this.invalidate();
  };
  const F2 = new Float32Array(1), F1 = new Uint32Array(F2.buffer);
  function triDist2(X, T, t, p) { // squared distance from p to a triangle
    const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2], ax = X[a], ay = X[a + 1], az = X[a + 2], ux = X[b] - ax, uy = X[b + 1] - ay, uz = X[b + 2] - az, vx = X[c] - ax, vy = X[c + 1] - ay, vz = X[c + 2] - az, wx = p[0] - ax, wy = p[1] - ay, wz = p[2] - az;
    const uu = ux * ux + uy * uy + uz * uz, vv = vx * vx + vy * vy + vz * vz, uv = ux * vx + uy * vy + uz * vz, wu = wx * ux + wy * uy + wz * uz, wv = wx * vx + wy * vy + wz * vz, D = uu * vv - uv * uv; let s = D > 0 ? (wu * vv - wv * uv) / D : 0, r = D > 0 ? (wv * uu - wu * uv) / D : 0;
    const d2 = (q, z) => (wx - q * ux - z * vx) ** 2 + (wy - q * uy - z * vy) ** 2 + (wz - q * uz - z * vz) ** 2; if (s >= 0 && r >= 0 && s + r <= 1) return d2(s, r);
    const e1 = clamp(uu > 0 ? wu / uu : 0, 0, 1), e2 = clamp(vv > 0 ? wv / vv : 0, 0, 1), ee = uu - 2 * uv + vv, e3 = clamp(ee > 0 ? (wv - wu + uu - uv) / ee : 0, 0, 1); return Math.min(d2(e1, 0), d2(0, e2), d2(1 - e3, e3));
  }
  const svgEl = (t, a) => { const e = document.createElementNS('http://www.w3.org/2000/svg', t); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const svgTri = (k) => { const s = svgEl('svg', { width: 11, height: 10, viewBox: '0 0 11 10', class: 'tv-ico' }); s.append(svgEl('path', { d: k === 'max' ? 'M5.5 1L10 9H1z' : 'M5.5 9L10 1H1z', fill: 'var(--c)' })); return s; };
  const CSS = `
:where(.tv-hud){position:absolute;inset:0;overflow:hidden}
.tv-hud{pointer-events:none;font:var(--tv-font);color:var(--tv-ink);user-select:none;-webkit-user-select:none}
.tv-hud svg{display:block}
.tv-lead{position:absolute;inset:0;width:100%;height:100%;overflow:hidden}
.tv-lead line{stroke:var(--tv-ink);stroke-width:1;opacity:.8}
.tv-lead circle{stroke:var(--tv-paper);stroke-width:1.2}
.tv-lead line.tv-behind{stroke-dasharray:2 2;opacity:.75}
.tv-lab{position:absolute;left:0;top:0;padding:3px 8px;border-radius:4px;background:var(--tv-paper);color:var(--tv-ink);border:1px solid var(--c,color-mix(in srgb,var(--tv-ink) 32%,transparent));white-space:nowrap;font-size:12px;line-height:16px;font-variant-numeric:tabular-nums;pointer-events:auto;cursor:grab;will-change:transform;touch-action:none}
.tv-lab.tv-grab{cursor:grabbing}
.tv-lab.tv-behind{opacity:.55}
.tv-lab .tv-ico{display:inline-block;margin:0 5px 0 -1px;vertical-align:-0.5px}
.tv-lab.tv-tag{padding:0 5px;min-width:9px;text-align:center;background:var(--c);border-color:var(--tv-paper);font-weight:600;border-radius:4px;pointer-events:none}
.tv-legend{position:absolute;text-shadow:0 0 3px var(--tv-halo),0 0 3px var(--tv-halo),0 0 5px var(--tv-halo)}
.tv-title{font-size:13px;line-height:18px;font-weight:600;white-space:nowrap}
.tv-sub{font-size:12px;line-height:17px;opacity:.85;white-space:nowrap}
.tv-bar{position:relative;width:18px;margin-top:10px;box-shadow:0 0 0 1px color-mix(in srgb,var(--tv-ink) 55%,transparent)}
.tv-bar i{position:absolute;left:0;width:18px}
.tv-tick{position:absolute;left:18px;padding:0 4px 0 9px;margin:-8px 0 0;font:inherit;font-size:12px;line-height:16px;font-variant-numeric:tabular-nums;color:inherit;white-space:nowrap;background:none;border:0;text-shadow:inherit;text-align:left}
.tv-tick::before{content:"";position:absolute;left:0;top:50%;width:4px;border-top:1px solid var(--tv-ink);opacity:.7}
button.tv-tick{font-weight:600;pointer-events:auto;cursor:text;border-radius:3px;text-decoration:underline dotted color-mix(in srgb,var(--tv-ink) 45%,transparent);text-underline-offset:3px}
button.tv-tick:hover{background:var(--tv-paper);color:var(--tv-accent)}
button.tv-tick:focus-visible,input.tv-tick:focus{outline:2px solid var(--tv-accent);outline-offset:0}
input.tv-tick{pointer-events:auto;left:24px;width:84px;margin-top:-11px;padding:2px 5px;line-height:18px;background:var(--tv-paper);border-radius:3px;user-select:text;-webkit-user-select:text}
.tv-triad{position:absolute;overflow:visible}
.tv-triad text{font:600 12px/1 system-ui,sans-serif}
.tv-end,.tv-iso{pointer-events:auto;cursor:pointer}
.tv-end:hover circle:last-of-type{stroke:var(--tv-ink);stroke-width:2}
.tv-iso{fill:var(--tv-paper);stroke:var(--tv-ink);stroke-width:1.2;opacity:.9}
.tv-iso:hover{fill:var(--tv-accent)}
.tv-scale{position:absolute;display:flex;flex-direction:column;align-items:flex-end;gap:3px;font-size:12px;line-height:16px;text-shadow:0 0 3px var(--tv-halo),0 0 3px var(--tv-halo),0 0 5px var(--tv-halo)}
.tv-scale span{align-self:center;font-variant-numeric:tabular-nums}
.tv-scale i{display:block;height:5px;border:1.5px solid var(--tv-ink);border-top:0;box-sizing:border-box;filter:drop-shadow(0 0 1px var(--tv-halo))}
.tv-rubber{position:absolute;display:none;border:1.5px solid var(--tv-accent);background:color-mix(in srgb,var(--tv-accent) 12%,transparent);box-sizing:border-box}
.tv-tip{position:absolute;left:0;top:0;display:none;padding:2px 7px;border-radius:4px;background:var(--tv-ink);color:var(--tv-paper);font-size:12px;line-height:17px;font-variant-numeric:tabular-nums;white-space:nowrap}
.tv-grip{pointer-events:auto;cursor:grab;touch-action:none}
.tv-grip:active{cursor:grabbing}
.tv-grip circle{fill:var(--tv-paper);stroke:var(--c);stroke-width:2}
.tv-grip path{fill:none;stroke:var(--c);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.tv-grip:hover circle{fill:var(--c)}.tv-grip:hover path{stroke:var(--tv-paper)}
`;

  Viewer.maps = MAPS; // id -> {label, fn(t in 0..1) -> [r,g,b]}
  Viewer.symbols = Object.keys(KIND);
  Viewer.numFmt = numFmt;
  Viewer.mapColor = (id, low, t) => hex(mapFn(id, low)(t));
  TR.Viewer = Viewer;
})();
