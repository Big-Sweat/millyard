/* The pictures beside the programs. Each one is a small sum of the kind that program does, and follows the pointer.
   They move for a few seconds after the window opens and while the pointer is on them, and otherwise stand still. */
(function () {
  'use strict';
  const pics = (window.pictures = {}), calm = matchMedia('(prefers-reduced-motion: reduce)');
  const mix = (stops, t) => { t = Math.max(0, Math.min(0.9999, t)) * (stops.length - 1); const i = Math.floor(t), f = t - i, a = stops[i], b = stops[i + 1]; return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]; };
  /* a canvas that fills its box. step(dt, pointer) says whether it still has something to show */
  function stage(box, label, draw, lead) {
    const c = document.createElement('canvas'), g = c.getContext('2d'), at = { x: 0, y: 0, on: false }; c.setAttribute('role', 'img'); c.setAttribute('aria-label', label); box.append(c);
    let w = 0, h = 0, going = false, last = 0, until = performance.now() + lead;
    const tick = (t) => { going = false; if (!w || !h) return; const dt = Math.min(0.05, (t - last) / 1000 || 0.016); last = t; const more = draw(g, w, h, dt, at, calm.matches); if (!document.hidden && !calm.matches && (at.on || more || t < until)) wake(); }, wake = () => { if (!going) { going = true; requestAnimationFrame(tick); } };
    new ResizeObserver(() => { const r = box.getBoundingClientRect(), d = devicePixelRatio || 1; w = r.width; h = r.height; c.width = Math.round(w * d); c.height = Math.round(h * d); g.setTransform(d, 0, 0, d, 0, 0); wake(); }).observe(box);
    box.addEventListener('pointermove', (e) => { const r = box.getBoundingClientRect(); at.x = (e.clientX - r.left) / r.width; at.y = (e.clientY - r.top) / r.height; at.on = true; wake(); });
    box.addEventListener('pointerleave', () => { at.on = false; until = performance.now() + 1200; wake(); }); document.addEventListener('visibilitychange', () => { last = 0; wake(); });
  }

  /* Cribwork: a steel beam on two supports, 1 m long, 100 mm deep, 20 mm thick, with 5 kN where the pointer is. Bending stress is moment times
     distance from the middle over I, and the bent shape is the textbook one, drawn 160 times too large. */
  pics.cribwork = function (box) {
    const L = 1, D = 0.1, B = 0.02, P = 5000, E = 2.1e11, I = (B * D ** 3) / 12, COLD = [[72, 98, 112], [47, 139, 142], [150, 190, 150], [226, 178, 62], [214, 104, 44], [196, 58, 36]], top = (P * L * D) / (8 * I);
    let a = 0.5, load = 0, sway = 0;
    stage(box, 'A steel beam on two supports, bending under a load that follows the pointer', (g, w, h, dt, at, still) => {
      const x0 = w * 0.12, S = w * 0.76, y0 = h * 0.5, want = at.on ? Math.max(0.06, Math.min(0.94, (at.x * w - x0) / S)) : 0.5 + (still ? 0.12 : 0.27 * Math.sin((sway += dt * 0.8)));
      a += (want - a) * (still ? 1 : 1 - Math.exp(-dt * 9)); load += (1 - load) * (still ? 1 : 1 - Math.exp(-dt * 5));
      const b = L - a, F = P * load, down = (x) => (x <= a ? (F * b * x * (L * L - b * b - x * x)) / (6 * E * I * L) : (F * a * (L - x) * (L * L - a * a - (L - x) ** 2)) / (6 * E * I * L)), M = (x) => (x <= a ? (F * b * x) / L : (F * a * (L - x)) / L);
      const nx = 40, ny = 6, big = 160, deep = S * D * 1.35, X = [], Y = [];
      for (let i = 0; i <= nx; i++) { const x = (i / nx) * L, e = 1e-3, tilt = ((down(Math.min(L, x + e)) - down(Math.max(0, x - e))) / (2 * e)) * big; for (let j = 0; j <= ny; j++) { const s = (j / ny - 0.5) * deep; X.push(x0 + x * S - s * Math.sin(Math.atan(tilt)) * 0.9); Y.push(y0 + down(x) * big * S + s); } }
      g.fillStyle = '#26343c'; g.fillRect(0, 0, w, h);
      /* supports and ground */
      g.fillStyle = '#7f929a'; for (const x of [x0, x0 + S]) { g.beginPath(); g.moveTo(x, y0 + deep / 2 + 1); g.lineTo(x - 13, y0 + deep / 2 + 24); g.lineTo(x + 13, y0 + deep / 2 + 24); g.fill(); g.fillRect(x - 21, y0 + deep / 2 + 26, 42, 3); }
      for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
        const s = Math.abs((M(((i + 0.5) / nx) * L) * ((j + 0.5) / ny - 0.5) * D) / I), c = mix(COLD, s / top), p = i * (ny + 1) + j, q = p + ny + 1; g.fillStyle = g.strokeStyle = `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
        g.beginPath(); g.moveTo(X[p], Y[p]); g.lineTo(X[q], Y[q]); g.lineTo(X[q + 1], Y[q + 1]); g.lineTo(X[p + 1], Y[p + 1]); g.closePath(); g.fill(); g.lineWidth = 0.7; g.stroke();
      }
      g.strokeStyle = 'rgba(20,30,36,.34)'; g.lineWidth = 1; g.beginPath(); for (let i = 0; i <= nx; i += 2) { const p = i * (ny + 1); g.moveTo(X[p], Y[p]); for (let j = 1; j <= ny; j++) g.lineTo(X[p + j], Y[p + j]); } for (let j = 0; j <= ny; j += 2) { g.moveTo(X[j], Y[j]); for (let i = 1; i <= nx; i++) g.lineTo(X[i * (ny + 1) + j], Y[i * (ny + 1) + j]); } g.stroke();
      const lx = x0 + a * S, ly = y0 + down(a) * big * S - deep / 2 - 3; g.strokeStyle = g.fillStyle = '#f4f7f7'; g.lineWidth = 3; g.beginPath(); g.moveTo(lx, ly - 46); g.lineTo(lx, ly - 10); g.stroke(); g.beginPath(); g.moveTo(lx, ly); g.lineTo(lx - 7, ly - 13); g.lineTo(lx + 7, ly - 13); g.fill();
      const right = lx < w - 150; g.font = '500 15px Barlow, sans-serif'; g.textAlign = right ? 'left' : 'right'; g.fillText('5 kN', lx + (right ? 12 : -12), ly - 34); g.fillStyle = '#b9c7cc'; g.fillText(Math.round((M(a) * D) / 2 / I / 1e6) + ' MPa', lx + (right ? 12 : -12), ly - 16);
      return Math.abs(want - a) > 0.002 && at.on;
    }, 9000);
  };

  /* Rillwork: air past a round post, worked out on a grid as it is shown (lattice Boltzmann, nine directions). Colour is spin, one way or the other. */
  pics.rillwork = function (box) {
    const nx = 210, ny = 110, N = nx * ny, U = 0.105, om = 1 / (3 * 0.0125 + 0.5), cx = [0, 1, 0, -1, 0, 1, -1, -1, 1], cy = [0, 0, 1, 0, -1, 1, 1, -1, -1], W = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36], back = [0, 3, 4, 1, 2, 7, 8, 5, 6];
    let f = new Float32Array(9 * N), q = new Float32Array(9 * N); const ux = new Float32Array(N), uy = new Float32Array(N), wall = new Uint8Array(N), R = 9; let px = 0.24 * nx, py = 0.5 * ny, steps = 0;
    const calmAir = (k, vx, vy, r) => { const e = 1.5 * (vx * vx + vy * vy); for (let d = 0; d < 9; d++) { const c = 3 * (cx[d] * vx + cy[d] * vy); f[9 * k + d] = W[d] * r * (1 + c + 0.5 * c * c - e); } }, post = () => { for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) { const k = y * nx + x, s = (x - px) ** 2 + (y - py) ** 2 < R * R ? 1 : 0; if (!s && wall[k]) calmAir(k, 0, 0, 1); wall[k] = s; } };
    for (let k = 0; k < N; k++) calmAir(k, U, 0.02 * Math.sin((k % nx) / 9) * U, 1); post();
    function step() {
      for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const k = y * nx + x, o = 9 * k; if (wall[k]) { ux[k] = uy[k] = 0; continue; }
        const a = f[o], b = f[o + 1], c = f[o + 2], d = f[o + 3], e = f[o + 4], g = f[o + 5], h = f[o + 6], i = f[o + 7], j = f[o + 8], r = a + b + c + d + e + g + h + i + j, vx = (b + g + j - d - h - i) / r, vy = (c + g + h - e - i - j) / r, s = 1 - 1.5 * (vx * vx + vy * vy); ux[k] = vx; uy[k] = vy;
        for (let n = 0; n < 9; n++) { const v = 3 * (cx[n] * vx + cy[n] * vy); f[o + n] += om * (W[n] * r * (s + v + 0.5 * v * v) - f[o + n]); }
      }
      for (let y = 0; y < ny; y++) { const y1 = y === ny - 1 ? 0 : y + 1, y0 = y === 0 ? ny - 1 : y - 1; for (let x = 1; x < nx - 1; x++) { const k = y * nx + x, o = 9 * k; if (wall[k]) continue; q[o] = f[o]; for (let n = 1; n < 9; n++) { const m = (cy[n] === 0 ? y : cy[n] === 1 ? y0 : y1) * nx + x - cx[n]; q[o + n] = wall[m] ? f[o + back[n]] : f[9 * m + n]; } } }
      const t = f; f = q; q = t; for (let y = 0; y < ny; y++) { calmAir(y * nx, U, 0, 1); const o = 9 * (y * nx + nx - 1); for (let n = 0; n < 9; n++) f[o + n] = f[o - 9 + n]; } steps++;
    }
    const pic = document.createElement('canvas'); pic.width = nx; pic.height = ny; const pg = pic.getContext('2d'), im = pg.createImageData(nx, ny), RAMP = new Uint8Array(3 * 512), L = [[226, 247, 242], [98, 190, 190], [30, 112, 122], [33, 66, 77], [38, 52, 60], [78, 66, 48], [184, 128, 28], [240, 190, 86], [255, 240, 204]]; for (let i = 0; i < 512; i++) RAMP.set(mix(L, i / 511), 3 * i);
    stage(box, 'Air flowing past a round post that follows the pointer, shedding swirls behind it', (g, w, h, dt, at, still) => {
      const s = Math.max(w / nx, h / ny), dx = (w - nx * s) / 2, dy = (h - ny * s) / 2;
      if (at.on) { const tx = Math.max(14, Math.min(nx * 0.7, (at.x * w - dx) / s)), ty = Math.max(14, Math.min(ny - 14, (at.y * h - dy) / s)), d = Math.hypot(tx - px, ty - py), m = Math.min(1, 0.9 / (d || 1)); if (d > 0.3) { px += (tx - px) * m; py += (ty - py) * m; post(); } }
      const t = performance.now(), many = still ? 2600 : 14, room = still ? 2500 : steps < 1500 ? 13 : 8; for (let n = 0; n < many && performance.now() - t < room; n++) step();
      if (!(f[9 * 50 + 1] < 9) || !(Math.abs(ux[N >> 1]) < 1)) { for (let k = 0; k < N; k++) calmAir(k, U, 0, 1); } // a post moved too hard can upset the sum: start it again
      const D = im.data; for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) { const k = y * nx + x, spin = uy[k + 1] - uy[k - 1] - ux[k + nx] + ux[k - nx], c = 3 * Math.max(0, Math.min(511, (256 + spin * 3600) | 0)); D[4 * k] = RAMP[c]; D[4 * k + 1] = RAMP[c + 1]; D[4 * k + 2] = RAMP[c + 2]; D[4 * k + 3] = 255; }
      pg.putImageData(im, 0, 0); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.fillStyle = '#26343c'; g.fillRect(0, 0, w, h); g.drawImage(pic, 1, 1, nx - 2, ny - 2, dx, dy, nx * s, ny * s);
      g.fillStyle = '#e9eff0'; g.beginPath(); g.arc(dx + px * s, dy + py * s, R * s, 0, 7); g.fill(); return false;
    }, 14000);
  };

  /* any program without a picture of its own: the yard's roofs */
  pics.other = function (box) { stage(box, '', (g, w, h) => { g.fillStyle = '#26343c'; g.fillRect(0, 0, w, h); g.fillStyle = '#3a4d57'; const n = 5, s = w / n, y = h * 0.62; g.beginPath(); g.moveTo(0, h); for (let i = 0; i < n; i++) { g.lineTo(i * s, y - s * 0.42); g.lineTo((i + 1) * s, y); } g.lineTo(w, h); g.fill(); return false; }, 0); };
})();
