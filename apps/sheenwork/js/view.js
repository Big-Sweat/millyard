/* The 3D picture. Triangles are filled by the processor into a plain picture with a depth for every dot, so shapes may overlap and be open.
   The graphics card is not used. */
(function () {
  'use strict';
  const SW = globalThis.SW, h = SW.ui.h;
  const RAMP = [[36, 40, 74], [92, 44, 110], [156, 48, 100], [212, 86, 78], [240, 150, 74], [250, 222, 128]];
  const color = (SW.ramp = (t) => { t = Math.max(0, Math.min(1, t)) * (RAMP.length - 1); const i = Math.min(RAMP.length - 2, Math.floor(t)), f = t - i; return RAMP[i].map((v, c) => Math.round(v + (RAMP[i + 1][c] - v) * f)); });
  SW.View = function () {
    const cv = h('canvas', { tabindex: 0, 'aria-label': '3D view of the shape. Drag or use the arrow keys to turn it.' }), g = cv.getContext('2d'), v = { el: cv, az: 0.62, up: 0.36, zoom: 1, V: null, value: null, lo: 0, hi: 1, edges: false, radars: [] }, pic = document.createElement('canvas'), pg = pic.getContext('2d'); let due = false, img = null, dots = null, deep = null;
    const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), hex = (s) => { const m = /^#(..)(..)(..)/.exec(s); return m ? m.slice(1).map((q) => parseInt(q, 16)) : [60, 60, 60]; };
    const draw = () => {
      due = false; const W = cv.clientWidth, H = cv.clientHeight, dp = Math.min(2, devicePixelRatio || 1); if (!W || !v.V) return; const w = Math.round(W * dp), hh = Math.round(H * dp); if (cv.width !== w || cv.height !== hh) { cv.width = pic.width = w; cv.height = pic.height = hh; img = null; }
      if (!img) { img = pg.createImageData(w, hh); dots = new Uint32Array(img.data.buffer); deep = new Float32Array(w * hh); }
      g.setTransform(dp, 0, 0, dp, 0, 0); const bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, css('--view0')); bg.addColorStop(1, css('--view1')); g.fillStyle = bg; g.fillRect(0, 0, W, H);
      const ca = Math.cos(v.az), sa = Math.sin(v.az), cu = Math.cos(v.up), su = Math.sin(v.up), S = (0.31 * Math.min(W, H) * v.zoom) / v.radius, cx = W / 2, cy = H / 2 + 6, m = v.mid;
      /* camera sits at (az, up) looking in; right, up and toward-the-eye axes */
      const ex = [-sa, ca, 0], ey = [-ca * su, -sa * su, cu], ez = [ca * cu, sa * cu, su], put = (p) => [cx + S * SW.dot(p, ex), cy - S * SW.dot(p, ey)]; // p is measured from the middle of the shape
      const arrow = (r) => {
        const R = v.radius, a = put(r.dir.map((q) => q * 1.75 * R)), b = put(r.dir.map((q) => q * 1.12 * R)), from = r.out ? b : a, to = r.out ? a : b, l = Math.hypot(to[0] - from[0], to[1] - from[1]), u = l > 6 ? [(to[0] - from[0]) / l, (to[1] - from[1]) / l] : [0, 1]; g.strokeStyle = g.fillStyle = css('--accent'); g.lineWidth = 2;
        if (l > 6) { g.beginPath(); g.moveTo(from[0], from[1]); g.lineTo(to[0] - 8 * u[0], to[1] - 8 * u[1]); g.stroke(); g.beginPath(); g.moveTo(to[0], to[1]); g.lineTo(to[0] - 11 * u[0] - 5 * u[1], to[1] - 11 * u[1] + 5 * u[0]); g.lineTo(to[0] - 11 * u[0] + 5 * u[1], to[1] - 11 * u[1] - 5 * u[0]); g.fill(); } else { g.beginPath(); g.arc(a[0], a[1], 5, 0, 7); g.fill(); }
        const p = put(r.dir.map((q, i) => q * 1.5 * R + 0.2 * R * r.e[i])), q = put(r.dir.map((q, i) => q * 1.5 * R - 0.2 * R * r.e[i])); g.lineWidth = 1.5; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke();
        const left = a[0] < cx; g.font = '500 13px ' + css('--ui'); g.fillStyle = css('--ink'); g.textAlign = left ? 'right' : 'left'; g.lineWidth = 4; g.lineJoin = 'round'; g.strokeStyle = css('--view1'); g.strokeText(r.name, a[0] + (left ? -8 : 8), a[1] + 4); g.fillText(r.name, a[0] + (left ? -8 : 8), a[1] + 4);
      };
      const behind = (r) => SW.dot(r.dir, ez) < 0; v.radars.filter(behind).forEach(arrow);
      /* fill */
      dots.fill(0); deep.fill(-Infinity); const { V, value } = v, n = V.length / 9, s = S * dp, ox = cx * dp, oy = cy * dp, light = SW.unit([0.35, 0.45, 0.82]), P = new Float64Array(9);
      const tone = Array.from({ length: 65 }, (_, i) => color(i / 64)), base = hex(css('--metal') || '#9aa3aa');
      for (let t = 0; t < n; t++) {
        for (let c = 0; c < 3; c++) { const o = 9 * t + 3 * c, x = V[o] - m[0], y = V[o + 1] - m[1], z = V[o + 2] - m[2]; P[3 * c] = ox + s * (x * ex[0] + y * ex[1]); P[3 * c + 1] = oy - s * (x * ey[0] + y * ey[1] + z * ey[2]); P[3 * c + 2] = s * (x * ez[0] + y * ez[1] + z * ez[2]); }
        const ax = P[3] - P[0], ay = P[4] - P[1], az = P[5] - P[2], bx = P[6] - P[0], by = P[7] - P[1], bz = P[8] - P[2]; let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx; const area = nz; if (Math.abs(area) < 1e-9) continue;
        const x0 = Math.max(0, Math.ceil(Math.min(P[0], P[3], P[6]) - 0.5)), x1 = Math.min(w - 1, Math.floor(Math.max(P[0], P[3], P[6]) + 0.5)), y0 = Math.max(0, Math.ceil(Math.min(P[1], P[4], P[7]) - 0.5)), y1 = Math.min(hh - 1, Math.floor(Math.max(P[1], P[4], P[7]) + 0.5)); if (x1 < x0 || y1 < y0) continue;
        const l = Math.hypot(nx, ny, nz) * (nz < 0 ? -1 : 1); nx /= l; ny /= -l; nz /= l; const lit = Math.max(0, nx * light[0] + ny * light[1] + nz * light[2]), k = value ? tone[Math.max(0, Math.min(64, Math.round((64 * (value[t] - v.lo)) / (v.hi - v.lo))))] : base, f = value ? 0.8 + 0.2 * lit : 0.5 + 0.5 * lit, dot = 0xff000000 | (Math.min(255, k[2] * f) << 16) | (Math.min(255, k[1] * f) << 8) | Math.min(255, k[0] * f), q = 1 / area;
        for (let y = y0; y <= y1; y++) for (let x = x0, i = y * w + x0; x <= x1; x++, i++) { const px = x - P[0], py = y - P[1], a = (px * by - py * bx) * q, b = (ax * py - ay * px) * q; if (a < -1e-6 || b < -1e-6 || a + b > 1.000001) continue; const z = P[2] + a * az + b * bz; if (z > deep[i]) { deep[i] = z; dots[i] = dot; } }
      }
      if (v.edges && v.lines) { const e = hex(css('--edge')), dot = 0xff000000 | (e[2] << 16) | (e[1] << 8) | e[0], L = v.lines; for (let j = 0; j < L.length; j += 6) { const q = []; for (let c = 0; c < 6; c += 3) { const x = L[j + c] - m[0], y = L[j + c + 1] - m[1], z = L[j + c + 2] - m[2]; q.push(ox + s * (x * ex[0] + y * ex[1]), oy - s * (x * ey[0] + y * ey[1] + z * ey[2]), s * (x * ez[0] + y * ez[1] + z * ez[2])); } const steps = Math.min(4000, Math.ceil(Math.max(Math.abs(q[3] - q[0]), Math.abs(q[4] - q[1])))) || 1; for (let c = 0; c <= steps; c++) { const f = c / steps, x = Math.round(q[0] + f * (q[3] - q[0])), y = Math.round(q[1] + f * (q[4] - q[1])); if (x < 0 || y < 0 || x >= w || y >= hh) continue; const i = y * w + x; if (q[2] + f * (q[5] - q[2]) > deep[i] - 2) dots[i] = dot; } } }
      pg.putImageData(img, 0, 0); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(pic, 0, 0); g.setTransform(dp, 0, 0, dp, 0, 0); v.radars.filter((r) => !behind(r)).forEach(arrow);
      /* axes in the corner */
      const o = [46, H - 46]; [['X', ex[0], ey[0], '#c4453a'], ['Y', ex[1], ey[1], '#3c8f4d'], ['Z', ex[2], ey[2], '#3b6fc9']].forEach(([t, x, y, k]) => { g.strokeStyle = g.fillStyle = k; g.lineWidth = 2; g.beginPath(); g.moveTo(...o); g.lineTo(o[0] + 24 * x, o[1] - 24 * y); g.stroke(); g.font = '600 12px ' + css('--ui'); g.textAlign = 'center'; g.fillText(t, o[0] + 34 * x, o[1] - 34 * y + 4); });
    };
    v.draw = () => { if (!due) { due = true; requestAnimationFrame(draw); } };
    /* the solid shape in grey, from a prepared model */
    v.show = (M) => { v.model = M; v.mid = M.lo.map((q, c) => (q + M.hi[c]) / 2); v.radius = M.size / 2; const T = M.T, P = M.P, seen = new Set(), L = []; if (T.length < 6e5) for (let i = 0; i < T.length; i += 3) for (let c = 0; c < 3; c++) { const a = T[i + c], b = T[i + ((c + 1) % 3)], k = a < b ? a * 4294967296 + b : b * 4294967296 + a; if (seen.has(k)) continue; seen.add(k); L.push(P[3 * a], P[3 * a + 1], P[3 * a + 2], P[3 * b], P[3 * b + 1], P[3 * b + 2]); } v.lines = Float32Array.from(L); v.plain(); };
    v.plain = () => { v.V = v.model.fc.V; v.value = null; v.draw(); };
    v.paint = (V, value, lo, hi) => { v.V = V; v.value = value; v.lo = lo; v.hi = hi; v.draw(); };
    v.fit = () => { v.az = 0.62; v.up = 0.36; v.zoom = 1; v.draw(); };
    const turn = (dx, dy) => { v.az -= dx; v.up = Math.max(-1.5, Math.min(1.5, v.up + dy)); v.draw(); };
    cv.addEventListener('pointerdown', (e) => cv.setPointerCapture(e.pointerId)); cv.addEventListener('pointermove', (e) => { if (e.buttons) turn(e.movementX * 0.008, e.movementY * 0.008); });
    cv.addEventListener('wheel', (e) => { e.preventDefault(); v.zoom = Math.max(0.3, Math.min(8, v.zoom * Math.exp(-e.deltaY * 0.001))); v.draw(); }, { passive: false });
    cv.addEventListener('keydown', (e) => { const k = { ArrowLeft: [0.1, 0], ArrowRight: [-0.1, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] }[e.key]; if (k) { e.preventDefault(); turn(...k); } });
    new ResizeObserver(v.draw).observe(cv); matchMedia('(prefers-color-scheme: dark)').addEventListener('change', v.draw); return v;
  };
})();
