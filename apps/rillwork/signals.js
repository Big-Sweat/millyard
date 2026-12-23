/* Rillwork signals: what a recorded monitor says once the start-up has died away.
   Part 1 is plain arithmetic on arrays (MR.signals), tested on its own in Node.
   Part 2 is the "Signals" entry on the page. No libraries; charts are drawn on canvas.

   Methods, all textbook: end of start-up by the marginal standard error rule (White 1997), applied to a running mean and a running
   RMS; confidence of a mean from the integral time scale, or from whole cycles when the signal repeats; spectra by Welch's
   averaged windowed periodograms (1967); peak frequencies refined on the continuous transform. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {}),
    TAU = 2 * Math.PI;

  /* ================================================================ part 1: arithmetic ================================================================ */
  const meanOf = a => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return a.length ? s / a.length : 0;
  };
  const varOf = (a, m = meanOf(a)) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += (a[i] - m) ** 2;
    return a.length ? s / a.length : 0;
  };
  const quantile = (a, q) => {
    const s = Float64Array.from(a).sort(),
      p = q * (s.length - 1),
      i = Math.floor(p);
    return i + 1 < s.length ? s[i] + (p - i) * (s[i + 1] - s[i]) : s[s.length - 1];
  };

  // keep finite pairs, in order of x, one value per x
  function clean(x, y) {
    const n = Math.min(x.length, y.length);
    let k = [];
    for (let i = 0; i < n; i++) if (isFinite(x[i]) && isFinite(y[i]) && x[i] !== null && y[i] !== null) k.push(i);
    let sorted = true;
    for (let i = 1; i < k.length && sorted; i++) sorted = x[k[i]] >= x[k[i - 1]];
    if (!sorted) k.sort((a, b) => x[a] - x[b] || a - b);
    const X = [],
      Y = [];
    for (const i of k)
      if (X.length && X[X.length - 1] === +x[i]) Y[Y.length - 1] = +y[i];
      else {
        X.push(+x[i]);
        Y.push(+y[i]);
      }
    return { x: Float64Array.from(X), y: Float64Array.from(Y), dropped: n - k.length };
  }
  const lowerBound = (a, v) => {
    let l = 0,
      r = a.length;
    while (l < r) {
      const m = (l + r) >> 1;
      if (a[m] < v) l = m + 1;
      else r = m;
    }
    return l;
  };
  // the part of a signal between two values of x, ends included
  function cut(x, y, a, b) {
    const w = 1e-9 * (Math.abs(a) + Math.abs(b)),
      i = lowerBound(x, a - w);
    let j = lowerBound(x, b + w);
    if (j < i) j = i;
    return { x: x.subarray(i, j), y: y.subarray(i, j) };
  }

  /* ---------- quantiles of the usual distributions ---------- */
  // normal quantile, Acklam's rational fit
  function normQ(p) {
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239],
      b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572],
      c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783],
      d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
    if (p < 0.02425) {
      const q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p > 1 - 0.02425) return -normQ(1 - p);
    const q = p - 0.5,
      r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  // Student's t for a two-sided interval of confidence 1 - P (Hill 1970); nu need not be whole
  function tQ(nu, P = 0.05) {
    if (!(nu > 1.0001)) return Math.cos((P * Math.PI) / 2) / Math.sin((P * Math.PI) / 2);
    if (Math.abs(nu - 2) < 1e-6) return Math.sqrt(2 / (P * (2 - P)) - 2);
    if (nu > 1e6) return -normQ(P / 2);
    const a = 1 / (nu - 0.5),
      b = 48 / (a * a);
    let c = (((20700 * a) / b - 98) * a - 16) * a + 96.36;
    const d = ((94.5 / (b + c) - 3) / b + 1) * Math.sqrt((a * Math.PI) / 2) * nu;
    let x = d * P,
      y = Math.pow(x, 2 / nu);
    if (y > 0.05 + a) {
      x = normQ(P / 2);
      y = x * x;
      if (nu < 5) c += 0.3 * (nu - 4.5) * (x + 0.6);
      c = (((0.05 * d * x - 5) * x - 7) * x - 2) * x + b + c;
      y = (((((0.4 * y + 6.3) * y + 36) * y + 94.5) / c - y - 3) / b + 1) * x;
      y = a * y * y;
      y = y > 0.002 ? Math.exp(y) - 1 : 0.5 * y * y + y;
    } else y = ((1 / (((nu + 6) / (nu * y) - 0.089 * d - 0.822) * (nu + 2) * 3) + 0.5 / (nu + 4)) * y - 1) * ((nu + 1) / (nu + 2)) + 1 / y;
    return Math.sqrt(nu * y);
  }
  // chi-squared quantile (Wilson and Hilferty)
  const chi2Q = (p, nu) => nu * Math.max(1 - 2 / (9 * nu) + normQ(p) * Math.sqrt(2 / (9 * nu)), 0) ** 3;

  /* ---------- even spacing ---------- */
  function steps(x) {
    const n = x.length,
      d = new Float64Array(Math.max(1, n - 1));
    for (let i = 1; i < n; i++) d[i - 1] = x[i] - x[i - 1];
    const med = quantile(d, 0.5);
    let j = 0;
    for (const v of d) j = Math.max(j, Math.abs(v - med));
    return { dt: med, even: j < 0.01 * med, max: quantile(d, 0.95), d };
  }
  // natural cubic spline through (x, y), read off at evenly spaced points
  function spline(x, y, x0, dt, m) {
    const n = x.length,
      M = new Float64Array(n),
      c = new Float64Array(n),
      out = new Float64Array(m);
    if (n > 2) {
      for (let i = 1; i < n - 1; i++) {
        const h0 = x[i] - x[i - 1],
          h1 = x[i + 1] - x[i],
          r = 6 * ((y[i + 1] - y[i]) / h1 - (y[i] - y[i - 1]) / h0),
          w = 2 * (h0 + h1) - h0 * c[i - 1];
        c[i] = h1 / w;
        M[i] = (r - h0 * M[i - 1]) / w;
      }
      for (let i = n - 2; i > 0; i--) M[i] -= c[i] * M[i + 1];
    }
    let k = 0;
    for (let i = 0; i < m; i++) {
      const t = Math.min(x0 + i * dt, x[n - 1]);
      while (k < n - 2 && x[k + 1] < t) k++;
      const h = x[k + 1] - x[k],
        a = (x[k + 1] - t) / h,
        b = 1 - a;
      out[i] = a * y[k] + b * y[k + 1] + (((a ** 3 - a) * M[k] + (b ** 3 - b) * M[k + 1]) * h * h) / 6;
    }
    return out;
  }
  // evenly spaced copy. fmax is the highest frequency the original samples can support
  function toEven(x, y, limit = 1 << 18) {
    const n = x.length;
    if (n < 3) return { x0: x[0] || 0, dt: 1, y: Float64Array.from(y), resampled: false, fmax: 0.5 };
    const s = steps(x),
      T = x[n - 1] - x[0];
    if (s.even) return { x0: x[0], dt: T / (n - 1), y: Float64Array.from(y), resampled: false, fmax: (0.5 * (n - 1)) / T };
    const m = Math.min(limit, Math.max(8, Math.round(T / s.dt) + 1)),
      dt = T / (m - 1);
    return { x0: x[0], dt, y: spline(x, y, x[0], dt, m), resampled: true, fmax: 0.5 / Math.max(s.max, dt) };
  }

  // block means of a long even record: keeps the slow behaviour and the variance of the mean, at a fraction of the cost
  function thin(E, limit) {
    const q = Math.ceil(E.y.length / limit);
    if (q < 2) return E;
    const m = Math.floor(E.y.length / q),
      y = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      let s = 0;
      for (let k = 0; k < q; k++) s += E.y[i * q + k];
      y[i] = s / q;
    }
    return { ...E, x0: E.x0 + ((q - 1) / 2) * E.dt, dt: E.dt * q, y, blocks: q };
  }

  /* ---------- Fourier transform ---------- */
  const twiddles = new Map();
  const pow2 = n => {
    let p = 1;
    while (p < n) p *= 2;
    return p;
  };
  // in place, length a power of two
  function fft(re, im) {
    const n = re.length;
    let w = twiddles.get(n);
    if (!w) {
      w = { c: new Float64Array(n >> 1), s: new Float64Array(n >> 1) };
      for (let i = 0; i < n >> 1; i++) {
        w.c[i] = Math.cos((TAU * i) / n);
        w.s[i] = -Math.sin((TAU * i) / n);
      }
      if (twiddles.size > 6) twiddles.clear();
      twiddles.set(n, w);
    }
    for (let i = 1, j = 0; i < n; i++) {
      let b = n >> 1;
      for (; j & b; b >>= 1) j ^= b;
      j ^= b;
      if (i < j) {
        let t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
    }
    for (let len = 2; len <= n; len *= 2) {
      const h = len >> 1,
        st = n / len;
      for (let i = 0; i < n; i += len)
        for (let k = 0, q = 0; k < h; k++, q += st) {
          const a = i + k,
            b = a + h,
            c = w.c[q],
            s = w.s[q],
            x = re[b] * c - im[b] * s,
            y = re[b] * s + im[b] * c;
          re[b] = re[a] - x;
          im[b] = im[a] - y;
          re[a] += x;
          im[a] += y;
        }
    }
  }

  // cosine-sum windows: w(t) = a0 - a1 cos(2 pi t) + a2 cos(4 pi t) - ...
  const WINDOWS = {
    hann: { label: 'Hann', a: [0.5, 0.5], note: 'A good all-round choice.' },
    none: { label: 'None', a: [1], note: 'Sharpest peaks, but strong peaks smear into their neighbours.' },
    hamming: { label: 'Hamming', a: [0.54, 0.46], note: 'Slightly sharper than Hann, with a flat floor of leakage.' },
    blackman: { label: 'Blackman', a: [0.42, 0.5, 0.08], note: 'Wider peaks, very little leakage: finds weak peaks beside strong ones.' },
    flattop: {
      label: 'Flat top',
      a: [0.21557895, 0.41663158, 0.277263158, 0.083578947, 0.006947368],
      note: 'Most accurate peak height, poorest at separating close peaks.',
    },
  };
  function windowOf(name, n) {
    const a = (WINDOWS[name] || WINDOWS.hann).a,
      w = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let j = 0; j < a.length; j++) v += (j % 2 ? -1 : 1) * a[j] * Math.cos((TAU * j * i) / n);
      w[i] = v;
    }
    return w;
  }
  // height of the leakage skirt k bins from a peak of height 1
  const leak = (name, k) => {
    const a = (WINDOWS[name] || WINDOWS.hann).a;
    let s = 0;
    for (let j = 0; j < a.length; j++) s += ((j % 2 ? -1 : 1) * a[j] * k) / (k * k - j * j || 1e-9);
    return Math.abs(s) / (Math.PI * a[0]);
  };
  const lobe = name => (WINDOWS[name] || WINDOWS.hann).a.length; // half width of the main peak, in bins

  /* Welch spectrum of one signal, or auto and cross spectra of two sampled together.
     amp: height of the sine that would give this peak; psd: power density, one-sided, whose area is the variance. */
  function spectrum(y, dt, o = {}) {
    const n = y.length,
      K = Math.max(1, Math.round(o.segments || 1)),
      name = o.window || 'hann',
      L = Math.max(8, Math.min(n, Math.floor(n / (1 + (K - 1) * 0.5)))),
      hop = K > 1 ? (n - L) / (K - 1) : 0,
      N = Math.min(1 << 20, pow2(L) * (o.pad || 4)),
      w = windowOf(name, L),
      z = o.with || null,
      h = N / 2 + 1,
      Sxx = new Float64Array(h),
      Syy = z && new Float64Array(h),
      Cr = z && new Float64Array(h),
      Ci = z && new Float64Array(h),
      re = new Float64Array(N),
      im = new Float64Array(N);
    let sw = 0,
      sw2 = 0;
    for (const v of w) {
      sw += v;
      sw2 += v * v;
    }
    const line = a => {
      // straight line or level to take out
      const m = meanOf(a);
      if (o.detrend !== 'linear') return () => m;
      let sx = 0,
        sxx = 0;
      const c = (a.length - 1) / 2;
      for (let i = 0; i < a.length; i++) {
        sx += (i - c) * a[i];
        sxx += (i - c) ** 2;
      }
      const b = sx / (sxx || 1);
      return i => m + b * (i - c);
    };
    const ly = line(y),
      lz = z && line(z);
    for (let s = 0; s < K; s++) {
      const p = Math.min(n - L, Math.round(s * hop));
      re.fill(0);
      im.fill(0);
      for (let i = 0; i < L; i++) {
        re[i] = w[i] * (y[p + i] - ly(p + i));
        if (z) im[i] = w[i] * (z[p + i] - lz(p + i));
      }
      fft(re, im);
      if (!z) for (let k = 0; k < h; k++) Sxx[k] += re[k] ** 2 + im[k] ** 2;
      else
        for (let k = 0; k < h; k++) {
          const q = (N - k) % N,
            ar = (re[k] + re[q]) / 2,
            ai = (im[k] - im[q]) / 2,
            br = (im[k] + im[q]) / 2,
            bi = (re[q] - re[k]) / 2;
          Sxx[k] += ar * ar + ai * ai;
          Syy[k] += br * br + bi * bi;
          Cr[k] += ar * br + ai * bi;
          Ci[k] += ar * bi - ai * br;
        }
    }
    const f = new Float64Array(h),
      amp = new Float64Array(h),
      psd = new Float64Array(h),
      df = 1 / (N * dt);
    for (let k = 0; k < h; k++) {
      const one = k === 0 || k === N / 2 ? 1 : 2;
      f[k] = k * df;
      amp[k] = (Math.sqrt(Sxx[k] / K) * one) / sw;
      psd[k] = ((Sxx[k] / K) * one * dt) / sw2;
    }
    return { f, amp, psd, df, n, L, K, window: name, bin: 1 / (L * dt), enbw: (L * sw2) / (sw * sw), Sxx, Syy, Cr, Ci };
  }

  // continuous transform of the windowed signal at one frequency: [amplitude of a sine, phase]
  function tone(y, dt, f, name = 'hann', m = meanOf(y), w = windowOf(name, y.length)) {
    const n = y.length,
      c = Math.cos(TAU * f * dt),
      s = Math.sin(TAU * f * dt);
    let a = 1,
      b = 0,
      re = 0,
      im = 0,
      sw = 0;
    for (let i = 0; i < n; i++) {
      const v = w[i] * (y[i] - m);
      re += v * a;
      im -= v * b;
      sw += w[i];
      const t = a * c - b * s;
      b = a * s + b * c;
      a = t;
      if ((i & 1023) === 1023) {
        const q = 1 / Math.hypot(a, b);
        a *= q;
        b *= q;
      }
    }
    return [(2 * Math.hypot(re, im)) / sw, Math.atan2(im, re)];
  }
  // sharpen a frequency by climbing to the top of the continuous transform (golden section)
  function refine(y, dt, f0, half, name = 'hann') {
    const g = (Math.sqrt(5) - 1) / 2,
      m = meanOf(y),
      climb = name === 'flattop' ? 'hann' : name, // a flat top has no summit to climb to
      wc = windowOf(climb, y.length),
      h = f => tone(y, dt, f, climb, m, wc)[0];
    let a = Math.max(f0 - half, 1e-9 * half),
      b = f0 + half,
      c = b - g * (b - a),
      d = a + g * (b - a),
      fc = h(c),
      fd = h(d);
    for (let i = 0; i < 18; i++)
      if (fc > fd) {
        b = d;
        d = c;
        fd = fc;
        c = b - g * (b - a);
        fc = h(c);
      } else {
        a = c;
        c = d;
        fc = fd;
        d = a + g * (b - a);
        fd = h(d);
      }
    // the last step is a parabola through three heights
    const e = (b - a) / 2,
      f1 = a + e,
      l = h(f1 - e),
      t = h(f1),
      r = h(f1 + e),
      q = l - 2 * t + r,
      f = q < 0 ? f1 + Math.max(-e, Math.min(e, (0.5 * e * (l - r)) / q)) : f1,
      [amp, phase] = tone(y, dt, f, name, m, name === climb ? wc : windowOf(name, y.length));
    return { f, amp, phase };
  }

  /* Peaks that stand clear of the local noise floor and of the skirts of stronger peaks. */
  function peaks(S, y, dt, o = {}) {
    const { f, amp, psd, bin, K, window: name } = S,
      per = bin / S.df, // stored points per true bin
      hw = lobe(name),
      nu = K > 1 ? (2 * K) / (1 + 0.056 * ((2 * (K - 1)) / K)) : 2,
      bins = Math.max(4, f.length / per),
      far = (1.1 * chi2Q(1 - 0.002 / bins, nu)) / chi2Q(0.5, nu), // about two false alarms in a hundred spectra of plain noise
      fmax = o.fmax || Infinity,
      cand = [];
    for (let k = Math.max(1, Math.floor(per)); k + 1 < f.length && f[k] < fmax; k++) if (amp[k] > amp[k - 1] && amp[k] >= amp[k + 1]) cand.push(k);
    cand.sort((a, b) => amp[b] - amp[a]);
    const out = [];
    for (const k of cand.slice(0, 80)) {
      if (out.length >= (o.max || 6)) break;
      if (out.length && amp[k] < 0.01 * out[0].amp) break;
      let skirt = 0,
        inside = false;
      for (const p of out) {
        const d = Math.abs(f[k] - p.f) / bin;
        if (d < hw + 0.5) inside = true;
        else skirt += p.amp * leak(name, d);
      }
      if (inside || amp[k] < 2 * skirt) continue;
      // local floor: median power around the peak, leaving out the peak itself
      const near = [],
        r = Math.round(per),
        a = Math.max(1, k - 24 * r),
        b = Math.min(f.length - 1, k + 24 * r);
      for (let i = a; i <= b; i += Math.max(1, r >> 1)) if (Math.abs(i - k) > (hw + 0.5) * per) near.push(psd[i]);
      const floor = near.length > 4 ? quantile(near, 0.5) : 0;
      if (psd[k] < far * floor) continue;
      let F = f[k],
        A = amp[k],
        phase = null;
      if (K === 1) {
        const t = refine(y, dt, f[k], 0.6 * bin, name);
        F = t.f;
        A = t.amp;
        phase = t.phase;
      } else if (name === 'flattop') {
        // no summit to interpolate: take the middle of the plateau
        let a = k,
          b = k,
          sw = 0,
          sf = 0;
        while (a > 1 && amp[a - 1] > 0.5 * amp[k]) a--;
        while (b + 2 < f.length && amp[b + 1] > 0.5 * amp[k]) b++;
        for (let i = a; i <= b; i++) {
          sw += psd[i];
          sf += psd[i] * f[i];
        }
        F = sf / sw;
      } else {
        const l = Math.log(amp[k - 1]),
          c = Math.log(amp[k]),
          e = Math.log(amp[k + 1]),
          q = l - 2 * c + e;
        if (q < 0) F += ((0.5 * (l - e)) / q) * S.df;
      }
      out.push({ f: F, amp: A, phase, above: floor > 0 ? 10 * Math.log10(psd[k] / floor) : Infinity });
    }
    // name the harmonics of the strongest peak
    if (out.length) {
      const f1 = out[0].f;
      for (const p of out.slice(1))
        for (const [m, t] of [
          [2, 'twice the main'],
          [3, '3 times the main'],
          [4, '4 times the main'],
          [5, '5 times the main'],
          [0.5, 'half the main'],
          [1 / 3, 'a third of the main'],
        ])
          if (Math.abs(p.f - m * f1) < Math.max(0.6 * bin, 0.01 * p.f)) p.note = t;
      out[0].note = 'main';
    }
    return out;
  }

  /* ---------- correlation in time ---------- */
  // autocorrelation of an evenly spaced signal
  function acf(y) {
    const n = y.length,
      N = pow2(2 * n),
      re = new Float64Array(N),
      im = new Float64Array(N),
      m = meanOf(y);
    for (let i = 0; i < n; i++) re[i] = y[i] - m;
    fft(re, im);
    for (let i = 0; i < N; i++) {
      re[i] = re[i] ** 2 + im[i] ** 2;
      im[i] = 0;
    }
    fft(re, im);
    const r = new Float64Array(n),
      r0 = re[0] || 1;
    for (let k = 0; k < n; k++) r[k] = re[k] / r0;
    return r;
  }
  // integral time scale: area under the autocorrelation up to its first zero
  function timeScale(y, dt, r = acf(y)) {
    let s = 0.5;
    for (let k = 1; k < r.length; k++) {
      if (r[k] <= 0) {
        s += (0.5 * r[k - 1] * r[k - 1]) / (r[k - 1] - r[k]) - 0.5 * r[k - 1]; // last sliver, to the crossing itself
        break;
      }
      s += r[k];
    }
    return Math.max(s, 0.5) * dt;
  }
  // the time after which the signal repeats, if it does: {f, P, r}, r = correlation of one cycle with the next
  function period(y, dt, r = null) {
    const n = y.length,
      T = n * dt;
    if (n < 12 || !(varOf(y) > 0)) return null;
    const S = spectrum(y, dt, { pad: 2 });
    let k = 0;
    for (let i = Math.ceil(1.4 / (T * S.df)); i + 1 < S.f.length; i++)
      if (S.amp[i] > S.amp[i - 1] && S.amp[i] >= S.amp[i + 1] && (!k || S.amp[i] > S.amp[k])) k = i;
    if (!k) return null;
    const top = refine(y, dt, S.f[k], 0.7 * S.bin);
    r = r || acf(y);
    const u = k => (r[k] * n) / (n - k), // corrected for the shrinking overlap
      at = t => {
        const q = t / dt,
          i = Math.floor(q);
        if (i + 1 >= n * 0.8) return -1;
        // parabola through the nearest three lags
        const j = Math.max(1, Math.round(q)),
          e = q - j;
        return u(j) + 0.5 * e * (u(j + 1) - u(j - 1)) + 0.5 * e * e * (u(j + 1) - 2 * u(j) + u(j - 1));
      };
    let m = 1,
      best = at(1 / top.f);
    for (const q of [2, 3]) {
      if (q / top.f > 0.45 * T) break;
      const v = at(q / top.f); // the strongest peak may be a harmonic of the real cycle
      if (v > best + 0.1) {
        best = v;
        m = q;
      }
    }
    if (best < -0.5) return null;
    return { f: top.f / m, P: m / top.f, r: Math.min(1, best), top: top.f, amp: top.amp };
  }

  /* ---------- where the start-up ends ---------- */
  // marginal standard error rule: drop the first d values that minimise (spread of the rest) / (count of the rest)
  function mser(z, eps, cap) {
    const n = z.length,
      s = new Float64Array(cap + 1);
    let c = 0,
      m = 0,
      M2 = 0;
    for (let i = n - 1; i >= 0; i--) {
      c++;
      const d = z[i] - m;
      m += d / c;
      M2 += d * (z[i] - m);
      if (i <= cap) s[i] = (M2 + c * eps * eps) / (c * c);
    }
    let b = 0;
    for (let i = 1; i <= cap; i++) if (s[i] < s[b]) b = i;
    let d = 0;
    while (s[d] > 1.1 * s[b]) d++; // earliest start that is as good as the best, within a tenth
    return { d, edge: cap > 0 && b >= 0.97 * cap && d > 0.5 * cap };
  }
  function startup(x, y) {
    const none = { x: x[0], i: 0, capped: false, cycle: null };
    if (x.length < 16) return none;
    const E = thin(toEven(x, y), 1 << 13),
      v = E.y,
      n = v.length,
      late = v.subarray(n >> 1),
      p = period(late, E.dt),
      cyc = p && p.r > 0.5 && (n - (n >> 1)) * E.dt >= 1.8 * p.P,
      w = cyc ? Math.max(2, Math.round(p.P / E.dt)) : Math.max(1, Math.round(n / 64)),
      q = n - w + 1,
      m = meanOf(late),
      scale = Math.max(Math.abs(m), 2 * Math.sqrt(varOf(late, m)));
    if (!(scale > 0) || q < 8) return none;
    // running mean and running RMS: the first catches a drifting level, the second a growing or dying oscillation
    const A = new Float64Array(q),
      B = new Float64Array(q);
    let s = 0,
      s2 = 0;
    for (let i = 0; i < n; i++) {
      const d = v[i] - m;
      s += d;
      s2 += d * d;
      if (i >= w) {
        const e = v[i - w] - m;
        s -= e;
        s2 -= e * e;
      }
      if (i >= w - 1) {
        A[i - w + 1] = s / w;
        B[i - w + 1] = Math.sqrt(Math.max(0, s2 / w - (s / w) ** 2));
      }
    }
    const cap = Math.min(Math.floor(n / 2), Math.max(0, q - Math.max(4, Math.ceil(0.15 * q)))),
      eps = 1.5e-3 * scale,
      da = mser(A, eps, cap),
      db = w > 1 ? mser(B, eps, cap) : { d: 0 },
      d = Math.max(da.d, db.d),
      X = E.x0 + d * E.dt;
    return { x: d ? X : x[0], i: lowerBound(x, X - 1e-9 * E.dt), capped: !!(da.edge || db.edge), cycle: cyc ? p : null };
  }

  /* ---------- statistics with honest uncertainty ---------- */
  function peakNear(x, y, i) {
    // vertex of the parabola through an extreme and its neighbours
    if (i < 1 || i + 1 >= y.length) return y[i];
    const a = y[i - 1],
      b = y[i],
      c = y[i + 1],
      q = a - 2 * b + c;
    return q ? b - (a - c) ** 2 / (8 * q) : b;
  }
  function stats(x, y) {
    const n = x.length;
    if (n < 2) return null;
    const T = x[n - 1] - x[0];
    let s = 0,
      s2 = 0,
      W = 0,
      lo = 0,
      hi = 0;
    for (let i = 0; i < n; i++) {
      const w = (x[Math.min(i + 1, n - 1)] - x[Math.max(i - 1, 0)]) / 2;
      s += w * y[i];
      W += w;
      if (y[i] < y[lo]) lo = i;
      if (y[i] > y[hi]) hi = i;
    }
    let mean = s / W;
    for (let i = 0; i < n; i++) s2 += ((x[Math.min(i + 1, n - 1)] - x[Math.max(i - 1, 0)]) / 2) * (y[i] - mean) ** 2;
    const sd = Math.sqrt(s2 / W),
      E = toEven(x, y),
      out = {
        n,
        T,
        x0: x[0],
        x1: x[n - 1],
        min: y[lo],
        max: y[hi],
        xmin: x[lo],
        xmax: x[hi],
        sd,
        even: !E.resampled,
        dt: E.dt,
        fmax: E.fmax,
        cycle: null,
      };
    const size = Math.max(Math.abs(mean), sd, 1e-300);
    if (sd < 1e-9 * size || n < 8) {
      Object.assign(out, {
        mean,
        rms: Math.hypot(mean, sd),
        scale: 0,
        neff: n,
        se: n < 8 ? NaN : 0,
        ci: n < 8 ? NaN : 0,
        how: n < 8 ? 'few' : 'constant',
      });
      out.state = settled(x, y, out);
      return out;
    }
    const B = thin(E, 1 << 14),
      r = acf(B.y);
    out.scale = timeScale(B.y, B.dt, r); // integral time scale
    const p = period(B.y, B.dt, r),
      span = E.y.length * E.dt;
    if (p && p.r >= 0.5 && span / p.P >= 2.98) {
      /* A repeating signal: average over whole cycles, and let the scatter between cycles set the uncertainty. */
      const K = Math.floor(span / p.P + 0.02),
        C = new Float64Array(E.y.length), // running integrals, for exact cycle ends
        Q = new Float64Array(E.y.length);
      for (let i = 1; i < C.length; i++) {
        const a = E.y[i - 1] - mean,
          b = E.y[i] - mean;
        C[i] = C[i - 1] + (E.dt * (a + b)) / 2;
        Q[i] = Q[i - 1] + (E.dt * (a * a + a * b + b * b)) / 3;
      }
      const read = (A, t) => {
          const q = Math.min(Math.max(t / E.dt, 0), A.length - 1),
            i = Math.min(Math.floor(q), A.length - 2);
          return A[i] + (q - i) * (A[i + 1] - A[i]);
        },
        end = (E.y.length - 1) * E.dt,
        P = Math.min(p.P, end / K),
        cm = [],
        cr = [],
        cp = [];
      for (let j = 0; j < K; j++) {
        const a = end - (K - j) * P,
          b = a + P,
          m = (read(C, b) - read(C, a)) / P;
        cm.push(mean + m);
        cr.push(Math.sqrt(Math.max(0, (read(Q, b) - read(Q, a)) / P - m * m)));
        let i0 = Math.max(0, Math.round(a / E.dt)),
          u = i0,
          l = i0;
        for (let i = i0; i <= Math.min(E.y.length - 1, Math.round(b / E.dt)); i++) {
          if (E.y[i] > E.y[u]) u = i;
          if (E.y[i] < E.y[l]) l = i;
        }
        cp.push(peakNear(null, E.y, u) - peakNear(null, E.y, l));
      }
      const m = meanOf(cm),
        sm = Math.sqrt((varOf(cm, m) * K) / Math.max(1, K - 1));
      let c1 = 0;
      for (let j = 1; j < K; j++) c1 += (cm[j] - m) * (cm[j - 1] - m);
      const rho = K > 4 ? Math.min(0.9, Math.max(0, c1 / ((varOf(cm, m) || 1) * K) + 1 / K)) : 0,
        se = (sm / Math.sqrt(K)) * Math.sqrt((1 + rho) / (1 - rho));
      out.cycle = { P: p.P, f: p.f, r: p.r, top: p.top, count: span / p.P, K, means: cm, rms: cr, swing: cp, pp: meanOf(cp) };
      Object.assign(out, { mean: m, neff: K, se, ci: tQ(K - 1) * se, how: 'cycles' });
    } else {
      const ne = Math.min(B.y.length, Math.max(1, span / (2 * out.scale))),
        s = Math.sqrt(varOf(B.y)) * Math.sqrt(ne / Math.max(ne - 1, 0.5)),
        se = s / Math.sqrt(ne);
      Object.assign(out, {
        mean,
        neff: B.blocks ? Math.min(n, Math.max(ne, (sd / se) ** 2)) : ne,
        se,
        ci: tQ(Math.max(1, ne - 1)) * se,
        how: 'scale',
      });
    }
    out.rms = Math.sqrt(out.mean ** 2 + sd ** 2);
    out.state = settled(x, y, out);
    return out;
  }
  // slope of a least-squares line, its standard error, and the share of variance it explains
  function trend(v) {
    const n = v.length,
      c = (n - 1) / 2,
      m = meanOf(v);
    let sxy = 0,
      sxx = 0,
      syy = 0;
    for (let i = 0; i < n; i++) {
      sxy += (i - c) * (v[i] - m);
      sxx += (i - c) ** 2;
      syy += (v[i] - m) ** 2;
    }
    const b = sxy / (sxx || 1),
      sse = Math.max(0, syy - b * sxy);
    // neighbours that resemble each other carry less information: widen the error to match
    let c1 = 0,
      p = 0;
    for (let i = 0; i < n; i++) {
      const e = v[i] - m - b * (i - c);
      if (i) c1 += e * p;
      p = e;
    }
    const r = sse > 0 ? c1 / sse : 0,
      rho = n > 5 ? Math.min(0.95, Math.max(0, r + (1 + 4 * Math.max(r, 0)) / n)) : 0,
      fewer = (1 - rho) / (1 + rho);
    return { b, se: Math.sqrt(sse / Math.max(1, n - 2) / (sxx || 1) / fewer), nu: Math.max(1, n * fewer - 2), r2: syy > 0 ? 1 - sse / syy : 0 };
  }
  /* Has it settled into a repeating or a statistically steady state?
     id: constant | repeating | varying | growing | dying | drifting | steady | short */
  function settled(x, y, s) {
    const size = Math.max(Math.abs(s.mean), 1e-300);
    if (s.how === 'few') return { id: 'short', ok: false };
    if (s.how === 'constant' || (s.max - s.min) / size < 1e-3) return { id: 'constant', ok: true };
    if (s.cycle) {
      const c = s.cycle,
        a = meanOf(c.rms),
        ta = trend(c.rms),
        tm = trend(c.means),
        K = c.K,
        ga = (ta.b * (K - 1)) / a,
        gm = (tm.b * (K - 1)) / a,
        spread = Math.sqrt(varOf(c.rms, a)) / a,
        real = t => t.r2 > 0.85 || Math.abs(t.b) > tQ(t.nu, 0.01) * t.se; // a plain slope, or one too big to be chance
      // changes too small to matter beside the mean itself are not worth raising
      const small = 0.004 * Math.abs(s.mean);
      if (Math.abs(ga) > 0.03 && Math.abs(ga) * a > small && real(ta))
        return { id: ga > 0 ? 'growing' : 'dying', ok: false, per: ta.b / a, change: ga };
      if (Math.abs(gm) > 0.05 && Math.abs(gm) * a > small && real(tm))
        return { id: 'drifting', ok: false, per: tm.b / a, change: gm, cyc: true, rel: (tm.b * (K - 1)) / size };
      return { id: c.r > 0.95 && spread < 0.03 ? 'repeating' : 'varying', ok: true, spread, few: K < 6 };
    }
    // irregular signals: compare the two halves, and look for a plain slope
    const E = toEven(x, y).y,
      t = trend(E),
      rise = t.b * (E.length - 1),
      h = E.length >> 1,
      m1 = meanOf(E.subarray(0, h)),
      m2 = meanOf(E.subarray(h)),
      v1 = varOf(E.subarray(0, h), m1),
      v2 = varOf(E.subarray(h), m2),
      z = Math.abs(m2 - m1) / (2 * s.se || 1e-300),
      lr = Math.log((v2 || 1e-300) / (v1 || 1e-300)),
      zr = Math.abs(lr) / Math.sqrt(8 / Math.max(2, s.neff));
    if (t.r2 > 0.5) return { id: 'drifting', ok: false, change: rise / Math.max(size, s.sd), rel: rise / size };
    if (s.neff >= 10 && z > 3) return { id: 'drifting', ok: false, change: (m2 - m1) / Math.max(size, s.sd), rel: (m2 - m1) / size };
    if (s.neff >= 10 && zr > 3 && Math.abs(lr) > Math.log(1.6)) return { id: lr > 0 ? 'growing' : 'dying', ok: false, change: Math.exp(lr / 2) - 1 };
    if (s.neff < 10) return { id: 'short', ok: false };
    return { id: 'steady', ok: true };
  }

  // how well a frequency is known: 95% half width from independent stretches of the record, or null when it is too short
  function freqCI(y, dt, f) {
    const cyc = y.length * dt * f,
      m = Math.min(8, Math.floor(cyc / 4));
    if (m < 3) return null;
    const L = Math.floor(y.length / m),
      v = [];
    for (let j = 0; j < m; j++) v.push(refine(y.subarray(j * L, (j + 1) * L), dt, f, 0.5 / (L * dt)).f);
    const a = meanOf(v);
    return (tQ(m - 1) * Math.sqrt((varOf(v, a) * m) / (m - 1))) / Math.sqrt(m);
  }

  /* ---------- the average cycle ---------- */
  function phaseAverage(x, y, f, bins) {
    const n = x.length,
      T = x[n - 1] - x[0],
      perCycle = n / (T * f),
      B = Math.max(8, Math.min(72, bins || Math.round(Math.min(48, Math.max(perCycle, n / 24))))),
      E = toEven(x, y),
      [, ph] = tone(E.y, E.dt, f),
      t0 = x[0] - (ph + Math.PI / 2) / (TAU * f), // phase 0: the main wave rises through its mean
      s = new Float64Array(B),
      s2 = new Float64Array(B),
      c = new Float64Array(B),
      phase = i => ((((x[i] - t0) * f) % 1) + 1) % 1;
    const m = meanOf(y);
    for (let i = 0; i < n; i++) {
      const k = Math.min(B - 1, Math.floor(phase(i) * B)),
        v = y[i] - m;
      s[k] += v;
      s2[k] += v * v;
      c[k]++;
    }
    const out = { phase: [], mean: [], sd: [], count: [], cycles: T * f };
    let inside = 0,
      total = 0;
    for (let k = 0; k < B; k++) {
      if (!c[k]) continue;
      const a = s[k] / c[k],
        v = Math.max(0, s2[k] / c[k] - a * a);
      out.phase.push((k + 0.5) / B);
      out.mean.push(m + a);
      out.sd.push(Math.sqrt(v));
      out.count.push(c[k]);
      inside += v * c[k];
    }
    total = varOf(y, m) * n;
    out.share = total > 0 ? Math.max(0, 1 - inside / total) : 0; // part of the variation that the average cycle explains
    out.swing = Math.max(...out.mean) - Math.min(...out.mean);
    return out;
  }

  /* ---------- two signals together ---------- */
  // phase in degrees: positive means b comes after a. Coherence needs at least 4 averaged segments to mean anything.
  function compare(xa, ya, xb, yb, o = {}) {
    const x0 = Math.max(xa[0], xb[0]),
      x1 = Math.min(xa[xa.length - 1], xb[xb.length - 1]);
    if (!(x1 > x0)) return null;
    const A = cut(xa, ya, x0, x1),
      B = cut(xb, yb, x0, x1);
    if (A.x.length < 16 || B.x.length < 16) return null;
    const same = A.x.length === B.x.length && A.x.every((v, i) => v === B.x[i]),
      ea = toEven(A.x, A.y),
      eb = same ? toEven(B.x, B.y) : null,
      a = ea.y,
      dt = ea.dt,
      b = same ? eb.y : spline(B.x, B.y, A.x[0], dt, a.length),
      T = a.length * dt,
      p = period(a, dt),
      f = o.f || (p && p.top) || 0;
    if (!f) return null;
    const K = Math.max(1, Math.min(8, Math.floor((2 * T * f) / 4 - 1))),
      S = spectrum(a, dt, { with: b, segments: K, window: o.window || 'hann', pad: 4 }),
      h = S.f.length,
      coh = new Float64Array(h),
      ph = new Float64Array(h);
    for (let k = 0; k < h; k++) {
      coh[k] = S.Sxx[k] * S.Syy[k] > 0 ? (S.Cr[k] ** 2 + S.Ci[k] ** 2) / (S.Sxx[k] * S.Syy[k]) : 0;
      ph[k] = (-Math.atan2(S.Ci[k], S.Cr[k]) * 180) / Math.PI;
    }
    const k = Math.min(h - 1, Math.round(f / S.df)),
      ta = tone(a, dt, f),
      tb = tone(b, dt, f);
    let d = ((ta[1] - tb[1]) * 180) / Math.PI;
    d = ((((d + 180) % 360) + 360) % 360) - 180;
    const g = coh[k],
      err = K >= 4 ? (Math.sqrt(Math.max(0, 1 - g) / (2 * g * (K / 1.06))) * 1.96 * 180) / Math.PI : null;
    let cab = 0;
    const ma = meanOf(a),
      mb = meanOf(b);
    for (let i = 0; i < a.length; i++) cab += (a[i] - ma) * (b[i] - mb);
    return {
      f,
      phase: d,
      lag: d / 360 / f,
      err,
      coherence: K >= 4 ? g : null,
      ratio: tb[0] / (ta[0] || 1e-300),
      corr: cab / a.length / Math.sqrt(varOf(a, ma) * varOf(b, mb) || 1),
      K,
      spec: { f: S.f, coh, phase: ph },
      n: a.length,
    };
  }

  /* ---------- steady runs: has the number levelled off? ----------
     Smooths out any regular wobble, then fits y = end + A exp(-x / tau) to the last part of the history.
     tol is relative; floor keeps it meaningful for values near zero (0.1 for coefficients: 0.1% of it is one drag count). */
  function steady(x, y, tol = 1e-3, floor = 0) {
    const n = x.length;
    if (n < 24) return { id: 'short', n };
    const i0 = Math.max(0, n - Math.max(24, Math.ceil(0.5 * n))),
      X = x.subarray(i0),
      Y = y.subarray(i0),
      m = X.length,
      dx = (X[m - 1] - X[0]) / (m - 1),
      xe = X[m - 1],
      late = Math.floor(0.6 * m),
      scale = Math.max(Math.abs(meanOf(Y.subarray(late))), floor, 1e-300);
    // for a given tau the best end value and amplitude follow from a line fit, so only tau is searched
    const settle = (U, V) => {
      const q = U.length,
        range = U[q - 1] - U[0],
        fit = tau => {
          let sx = 0,
            sy = 0,
            sxx = 0,
            sxy = 0,
            sse = 0;
          for (let i = 0; i < q; i++) {
            const e = Math.exp(-(U[i] - U[0]) / tau);
            sx += e;
            sy += V[i];
            sxx += e * e;
            sxy += e * V[i];
          }
          const D = q * sxx - sx * sx,
            A = D > 1e-13 * q * sxx ? (q * sxy - sx * sy) / D : 0,
            c = (sy - A * sx) / q;
          for (let i = 0; i < q; i++) sse += (V[i] - c - A * Math.exp(-(U[i] - U[0]) / tau)) ** 2;
          return { tau, A, c, sse, at: u => c + A * Math.exp(-(u - U[0]) / tau) };
        },
        at = k => fit(range * 0.02 * Math.pow(500, k / 24));
      let k0 = 0,
        best = at(0);
      for (let k = 1; k <= 24; k++) {
        const f = at(k);
        if (f.sse < best.sse) {
          best = f;
          k0 = k;
        }
      }
      for (let h = 0.5; h > 0.002; h /= 2)
        for (const k of [k0 - h, k0 + h]) {
          const f = at(k);
          if (f.sse < best.sse) {
            best = f;
            k0 = k;
          }
        }
      return { ...best, range };
    };
    let best = settle(X, Y),
      Z = Y,
      XZ = X;
    // a regular wobble shows in what the curve leaves over; average it out over its own period and fit again
    const p = period(
        Float64Array.from(Y, (v, i) => v - best.at(X[i])),
        1,
      ),
      wob = p && p.r > 0.4 && m / p.P >= 1.8 ? p : null,
      w = wob ? Math.min(Math.floor(m / 3), Math.max(1, Math.round(wob.P))) : 1;
    if (w > 1) {
      Z = new Float64Array(m - w + 1);
      XZ = new Float64Array(m - w + 1);
      let s = 0;
      for (let i = 0; i < m; i++) {
        s += Y[i] - (i >= w ? Y[i - w] : 0);
        if (i >= w - 1) {
          Z[i - w + 1] = s / w;
          XZ[i - w + 1] = X[i] - ((w - 1) / 2) * dx;
        }
      }
      best = settle(XZ, Z);
    }
    let hi = -Infinity,
      lo = Infinity;
    for (let i = late; i < m; i++) {
      const v = Y[i] - best.at(X[i]);
      if (v > hi) hi = v;
      if (v < lo) lo = v;
    }
    const q = Z.length,
      swing = (hi - lo) / 2,
      half = ((w - 1) * dx) / (2 * best.tau),
      left = (best.at(xe) - best.c) / (half > 1e-6 ? Math.sinh(half) / half : 1), // how far the curve still is from its end value
      lz = trend(Z),
      lineSSE = varOf(Z) * q * (1 - lz.r2),
      j = Math.floor(0.6 * q),
      tail = trend(Z.subarray(j)),
      recent = (tail.b * (q - 1 - j)) / scale, // change over the last stretch, relative
      curved = best.tau < 1.5 * best.range && (best.sse < 0.7 * lineSSE || Math.abs(lz.b * (q - 1)) / scale < tol),
      now = curved ? best.c + left : Z[q - 1] + tail.b * ((xe - XZ[q - 1]) / dx),
      goal = curved ? Math.max(Math.abs(best.c), floor, 0.05 * scale) : scale, // size that "within tol" refers to
      base = {
        n,
        tol,
        now,
        end: curved ? best.c : now,
        swing,
        wobble: wob ? { P: wob.P * dx } : null,
        drift: (tail.b * (100 / dx)) / scale, // change per 100 iterations, relative
        left: left / goal,
        tau: best.tau,
        scale,
        last: y[n - 1],
      },
      wobbling = swing / scale > tol && swing / scale > 1.5 * Math.abs(recent),
      levelled = Math.abs(recent) < tol && (!curved || Math.abs(left) / goal < tol);
    if (levelled && !wobbling) return { id: 'level', ok: true, ...base };
    if (levelled || (wobbling && Math.abs(recent) < 0.5 * (swing / scale))) return { id: 'wobble', ok: false, ...base };
    if (curved && Math.abs(left) / goal >= tol && swing / scale < (2 * Math.abs(left)) / goal)
      return { id: 'closing', ok: false, ...base, more: Math.max(1, best.tau * Math.log(Math.abs(left) / (tol * goal) + 1e-300)) };
    return { id: 'moving', ok: false, ...base };
  }

  /* ---------- text tables in and out ---------- */
  function parseTable(text) {
    const lines = String(text)
      .replace(/^\uFEFF/, '')
      .split(/\r\n?|\n/);
    let skipped = 0,
      names = null;
    const body = lines.filter(l => l.trim() && !/^\s*(#|%|\/\/|!)/.test(l));
    if (!body.length) throw Error('There is nothing to read yet. Paste two columns of numbers: time, then value.');
    const probe = body.slice(0, 50).join('\n'),
      sep = /;/.test(probe)
        ? ';'
        : /\t/.test(probe)
          ? '\t'
          : /,\s*[-+.\d]|,\s*"|[A-Za-z")\]],/.test(probe) && !/^[ ]*[-+]?\d+,\d+([ ]+[-+]?\d+,\d+)+[ ]*$/m.test(probe)
            ? ','
            : ' ',
      split = l => {
        if (sep === ' ') return l.trim().split(/\s+/);
        const out = [];
        let q = false,
          t = '';
        for (const ch of l)
          if (ch === '"') q = !q;
          else if (ch === sep && !q) {
            out.push(t.trim());
            t = '';
          } else t += ch;
        out.push(t.trim());
        return out;
      },
      num = t => {
        if (t === undefined || t === '') return NaN;
        if (sep !== ',' && /^[-+]?\d*,\d+(e[-+]?\d+)?$/i.test(t)) t = t.replace(',', '.'); // decimal comma
        return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? +t : NaN;
      },
      rows = [];
    for (const l of body) {
      const t = split(l),
        v = t.map(num);
      if (!v.some(q => isFinite(q))) {
        if (!rows.length) names = t;
        else skipped++;
        continue;
      }
      if (rows.length >= 500000) throw Error('That is more than 500,000 rows. Thin the data out first.');
      rows.push(v);
    }
    if (rows.length < 2) throw Error('No numbers found. Paste columns of numbers separated by commas, tabs or spaces.');
    const count = {};
    for (const r of rows) count[r.length] = (count[r.length] || 0) + 1;
    const w = +Object.keys(count).sort((a, b) => count[b] - count[a] || b - a)[0],
      cols = [];
    for (let c = 0; c < w; c++) {
      const d = Float64Array.from(rows, r => (c < r.length ? r[c] : NaN));
      if (d.some(v => isFinite(v))) cols.push({ name: (names && names.length === w && names[c]) || 'Column ' + (c + 1), data: d });
    }
    // the first column that only ever rises is taken as time
    let x = cols.findIndex(c => {
      let up = 0,
        n = 0;
      for (let i = 1; i < c.data.length; i++)
        if (isFinite(c.data[i]) && isFinite(c.data[i - 1])) {
          n++;
          if (c.data[i] > c.data[i - 1]) up++;
        }
      return n > 0 && up > 0.98 * n;
    });
    if (cols.length === 1) x = -1; // a single column is a list of values: number them
    return { cols, x, rows: rows.length, skipped };
  }
  function toCSV(rows) {
    const cell = v => {
      if (typeof v === 'number') return isFinite(v) ? String(+v.toPrecision(10)) : '';
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) || /^[=+\-@\t]/.test(s) ? '"' + (/^[=+\-@\t]/.test(s) ? "'" : '') + s.replace(/"/g, '""') + '"' : s;
    };
    return rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
  }

  MR.signals = {
    clean,
    cut,
    toEven,
    spline,
    fft,
    WINDOWS,
    windowOf,
    leak,
    spectrum,
    tone,
    refine,
    peaks,
    acf,
    timeScale,
    period,
    startup,
    stats,
    settled,
    trend,
    freqCI,
    phaseAverage,
    compare,
    steady,
    parseTable,
    toCSV,
    tQ,
    normQ,
    chi2Q,
  };

  /* ================================================================ part 2: the page entry ================================================================ */
  if (typeof document === 'undefined') return; // loaded without a page: the arithmetic is all there is

  const M = MR.signals,
    TIGHT = '"Barlow Semi Condensed", "Barlow", "Segoe UI", system-ui, sans-serif';

  /* ---------- words and numbers ---------- */
  const sup = n => String(n).replace(/./g, c => '⁰¹²³⁴⁵⁶⁷⁸⁹'[c] || (c === '-' ? '⁻' : ''));
  const minus = t => t.replace(/-/g, '−');
  function num(v, d = 4) {
    if (v === null || v === undefined || !isFinite(v)) return '–';
    const a = Math.abs(v);
    if (a < 1e-14) return '0';
    if (a >= 1e6 || a < 1e-4) {
      const [m, e] = v.toExponential(Math.max(0, d - 1)).split('e');
      return minus(m.replace(/\.?0+$/, '')) + ' × 10' + sup(+e);
    }
    const t = a >= 1e4 ? Math.round(v).toLocaleString('en-US') : String(+v.toPrecision(d));
    return minus(t);
  }
  // a value and its uncertainty, rounded together: 0.3312 ± 0.0021
  function pm(v, e) {
    if (!isFinite(e)) return num(v);
    const a = Math.max(Math.abs(v), Math.abs(e));
    if (!(e > 1e-9 * a)) return num(v, 5);
    if (a >= 1e5 || a < 1e-4) {
      const k = Math.floor(Math.log10(a)),
        s = 10 ** k,
        d = Math.min(6, Math.max(0, 1 - Math.floor(Math.log10(e / s))));
      return '(' + minus((v / s).toFixed(d)) + ' ± ' + (e / s).toFixed(d) + ') × 10' + sup(k);
    }
    const d = Math.min(7, Math.max(0, 1 - Math.floor(Math.log10(e))));
    return minus(v.toFixed(d)) + ' ± ' + e.toFixed(d);
  }
  // a value to the last digit its uncertainty allows
  const near = (v, e) =>
    e > 0 && isFinite(e) && Math.abs(v) < 1e5 ? minus(v.toFixed(Math.min(7, Math.max(0, 1 - Math.floor(Math.log10(e)))))) : num(v, 4);
  const pct = v => (Math.abs(v) < 1e-5 ? 'under 0.001%' : num(100 * Math.abs(v), 2) + '%'),
    give = t => (t.startsWith('under') ? t : '±' + t),
    many = (n, w) => `${num(n, 3)} ${w}${Math.round(n) === 1 ? '' : 's'}`;

  /* ---------- small DOM helpers: text always goes in as text ---------- */
  function h(tag, at = {}, ...kids) {
    const e = document.createElement(tag);
    for (const k in at) {
      const v = at[k];
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'class') e.className = v;
      else if (k === 'value') e.value = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    if (MR.named) kids = MR.named(tag, kids, at);
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
    return e;
  }
  const fill = (e, ...kids) => (e.replaceChildren(...kids.flat().filter(c => c !== null && c !== undefined && c !== false)), e);

  const CSS = `
.sg{container-type:inline-size;display:block;padding-bottom:16px}
.sg h3{margin:18px 0 6px;font-size:14px;font-weight:600}
.sg-pick{display:grid;gap:8px;grid-template-columns:minmax(0,1fr)}
.sg-pick label{display:grid;gap:3px;font:500 13px/1.3 var(--tight,sans-serif);color:var(--dim)}
.sg-say{margin:14px 0 3px;font-size:16px;line-height:1.35;font-weight:600;text-wrap:pretty}
.sg-more{margin:0 0 6px;line-height:1.45;text-wrap:pretty}
.sg-say.warn::before{content:"";display:inline-block;width:8px;height:8px;margin-inline-end:7px;border-radius:50%;background:var(--spark,#d9382f);vertical-align:1px}
.sg-hint{margin:0 0 8px;color:var(--dim);font-size:13px;line-height:1.4;text-wrap:pretty}
.sg-chart{position:relative;margin:8px 0 2px}
.sg-chart canvas{display:block;width:100%;border-radius:4px;touch-action:pan-y;outline-offset:2px}
.sg-chart.brush canvas{cursor:crosshair}
.sg-chart.grab canvas{cursor:ew-resize}
.sg-tip{position:absolute;top:6px;z-index:3;max-width:min(230px,80%);padding:5px 9px;border:1px solid var(--line);border-radius:5px;background:var(--field,#fff);box-shadow:0 3px 12px rgb(6 25 27/.16);font:13px/1.4 var(--tight,sans-serif);pointer-events:none;font-variant-numeric:tabular-nums}
.sg-tip b{font-weight:600}.sg-tip div{display:flex;align-items:center;gap:6px}.sg-tip span{color:var(--dim)}
.sg-key{display:flex;flex-wrap:wrap;gap:2px 14px;margin:2px 0 0;font:13px/1.4 var(--tight,sans-serif);color:var(--dim)}
.sg-key span{display:inline-flex;align-items:center;gap:6px}
.sg-key i,.sg-tip i{display:inline-block;width:14px;height:0;border-top:2px solid;flex:none}
.sg-win{display:grid;grid-template-columns:auto minmax(0,1fr) auto minmax(0,1fr);gap:6px 8px;align-items:center;margin:6px 0 4px;font-size:13px}
.sg-win .btn{grid-column:1/-1}
.sg .seg{margin:14px 0 4px}
.sg .seg button{flex:1 1 auto;padding-inline:6px;white-space:nowrap}
.sg-opts{display:grid;grid-template-columns:repeat(auto-fill,minmax(118px,1fr));align-items:end;gap:8px;margin:8px 0}
.sg-opts label{display:grid;gap:3px;font:500 13px/1.3 var(--tight,sans-serif);color:var(--dim)}
.sg-opts .full{grid-column:1/-1}
.sg-table{overflow-x:auto;margin:8px 0}
.sg-table td:first-child,.sg-table th:first-child{padding-inline-start:0}
.sg-table th[scope=row]{font-weight:500;color:var(--ink)}
.sg-table .why{display:block;font-weight:400;color:var(--dim);font-size:13px;line-height:1.3;white-space:normal}
.sg-table td.n{font-weight:500}
.sg-table td.n,.sg-table th.n{padding-inline-start:5px}
.sg-table td.n small{display:block;white-space:normal;font-size:13px;font-weight:400;color:var(--dim)}
.sg-load{margin:10px 0;padding:12px;border:1px solid var(--line);border-radius:6px;background:var(--panel)}
.sg-load textarea,.sg-load input[type=file]{width:100%;font-size:13px}
.sg-load .bad{margin:6px 0;color:var(--spark,#d9382f);font-size:13px}
.sg-out{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:16px 0 0;padding-top:12px;border-top:1px solid var(--line)}
.sg-out .said{color:var(--dim);font-size:13px}
.sg-blank{padding:4px 0 10px;line-height:1.5}
@container (min-width:560px){.sg-pick{grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;align-items:end}.sg-win{grid-template-columns:auto minmax(0,130px) auto minmax(0,130px) auto 1fr}.sg-win .btn{grid-column:auto}.sg-say{font-size:19px}.sg-more{font-size:15px;max-width:75ch}}
@container (min-width:860px){.sg-two{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(280px,1fr);gap:0 28px;align-items:start}}
:where(.sg) .in{width:100%}
:where(.sg .btn,.sg .in,.sg .seg button){font:inherit;color:inherit;min-height:30px;border:1px solid var(--line,#d5dcda);border-radius:5px;background:var(--field,#fff);padding:4px 9px}
:where(.sg .seg){display:flex;gap:2px}
:where(.sg table){width:100%;border-collapse:collapse;font-size:13px}
:where(.sg th,.sg td){text-align:start;padding:5px 8px 5px 0;border-bottom:1px solid var(--line,#d5dcda);vertical-align:top}
:where(.sg td.n,.sg th.n){text-align:end;white-space:nowrap}`;

  /* ---------- chart: a line plot on canvas with a crosshair, marks and an optional draggable window ---------- */
  let probe = null;
  const inks = {};
  function ink(name, fallback) {
    // canvas needs a finished colour, so let the browser resolve the token
    const key = name + fallback;
    if (inks[key]) return inks[key];
    if (!probe || !probe.isConnected) document.body.append((probe = h('span', { hidden: true, 'aria-hidden': 'true' })));
    probe.style.color = `var(${name}, ${fallback})`;
    return (inks[key] = getComputedStyle(probe).color);
  }
  const SERIES = [
    ['--s1', '#0080a0'],
    ['--s2', '#c4570f'],
  ];
  const alpha = (c, a) => {
    const m = c.match(/[\d.]+%?/g) || [];
    return /^rgba?\(/.test(c) ? `rgb(${m.slice(0, 3).join(' ')} / ${a})` : `color-mix(in srgb, ${c} ${100 * a}%, transparent)`;
  };
  function ticks(lo, hi, n, log) {
    if (log) {
      const a = Math.log10(lo),
        b = Math.log10(hi),
        out = [],
        every = Math.max(1, Math.ceil((b - a) / n)),
        fine = b - a < 1.4 ? [1, 2, 5] : [1];
      for (let k = Math.floor(a); k <= Math.ceil(b); k++)
        if ((k - Math.floor(a)) % every === 0 || every === 1)
          for (const m of fine) if (m * 10 ** k >= lo * 0.9999 && m * 10 ** k <= hi * 1.0001) out.push(m * 10 ** k);
      return { at: out, text: v => num(v, 2) };
    }
    const raw = (hi - lo) / Math.max(1, n),
      p = 10 ** Math.floor(Math.log10(raw)),
      st = [1, 2, 2.5, 5, 10].find(m => m * p >= raw * 0.999) * p,
      out = [];
    for (let v = Math.ceil(lo / st - 1e-6) * st; v <= hi + 1e-6 * st; v += st) out.push(Math.abs(v) < 1e-9 * st ? 0 : v);
    const big = Math.max(Math.abs(lo), Math.abs(hi)),
      d = Math.max(0, Math.min(8, -Math.floor(Math.log10(st * 1.0001)) + (Math.abs((st / p) % 1) > 1e-6 ? 1 : 0)));
    if (big >= 1e6 || (big > 0 && big < 1e-3)) {
      const k = Math.floor(Math.log10(big)),
        q = Math.max(0, d + k);
      return { at: out, text: v => (v ? minus((v / 10 ** k).toFixed(Math.min(4, q))) : '0'), times: k };
    }
    return { at: out, text: v => minus(big >= 1e4 ? Math.round(v).toLocaleString('en-US') : v.toFixed(d)) };
  }
  class Chart {
    constructor(host, o = {}) {
      this.o = o;
      this.host = host;
      this.canvas = h('canvas', { tabindex: '0', role: 'img', 'aria-label': o.label || 'Chart' });
      this.tip = h('div', { class: 'sg-tip', hidden: true });
      this.key = h('div', { class: 'sg-key', hidden: true });
      host.classList.add('sg-chart');
      host.append(this.canvas, this.tip, this.key);
      if (o.onWindow) host.classList.add('brush');
      this.ro = new ResizeObserver(() => this.draw());
      this.ro.observe(host);
      const c = this.canvas;
      c.addEventListener('pointermove', e => this.move(e));
      c.addEventListener('pointerleave', () => !this.drag && this.hover(null));
      c.addEventListener('pointerdown', e => this.down(e));
      c.addEventListener('pointerup', e => this.up(e));
      c.addEventListener('pointercancel', () => ((this.drag = null), this.draw()));
      c.addEventListener('dblclick', () => o.onReset && o.onReset());
      c.addEventListener('blur', () => this.hover(null));
      c.addEventListener('keydown', e => {
        const s = this.d && this.d.series[0];
        if (!s || !s.x.length) return;
        const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: 10, PageDown: -10 }[e.key];
        if (e.key === 'Escape') this.hover(null);
        else if (step) {
          const big = Math.max(1, Math.round(s.x.length / 200)) * (e.shiftKey ? 10 : 1);
          this.hover(Math.max(0, Math.min(s.x.length - 1, (this.at === null || this.at === undefined ? s.x.length - 1 : this.at) + step * big)));
          e.preventDefault();
        }
      });
    }
    destroy() {
      this.ro.disconnect();
    }
    set(d) {
      this.d = d;
      this.at = null;
      this.tip.hidden = true;
      const many = d.series.length > 1;
      this.key.hidden = !many;
      if (many)
        fill(
          this.key,
          d.series.map((s, i) =>
            h('span', {}, h('i', { style: `border-color:var(${SERIES[s.slot === undefined ? i : s.slot].join(', ')})` }), s.name),
          ),
        );
      if (d.label) this.canvas.setAttribute('aria-label', d.label);
      this.draw();
    }
    px(v) {
      const { a, b, l, w, log } = this.X;
      return l + ((log ? Math.log(v / a) / Math.log(b / a) : (v - a) / (b - a)) || 0) * w;
    }
    py(v) {
      const { a, b, t, h, log } = this.Y;
      return t + h - ((log ? Math.log(Math.max(v, a) / a) / Math.log(b / a) : (v - a) / (b - a)) || 0) * h;
    }
    back(px) {
      const { a, b, l, w, log } = this.X,
        q = Math.max(0, Math.min(1, (px - l) / w));
      return log ? a * Math.pow(b / a, q) : a + q * (b - a);
    }
    draw() {
      const d = this.d,
        c = this.canvas,
        W = Math.floor(this.host.clientWidth);
      if (!d || W < 40) return;
      const H = this.o.height ? this.o.height(W) : Math.max(170, Math.min(300, Math.round(W * 0.42))),
        r = Math.min(3, window.devicePixelRatio || 1);
      if (c.width !== Math.round(W * r) || c.height !== Math.round(H * r)) {
        c.width = Math.round(W * r);
        c.height = Math.round(H * r);
        c.style.height = H + 'px';
      }
      const g = c.getContext('2d');
      g.setTransform(r, 0, 0, r, 0, 0);
      g.clearRect(0, 0, W, H);
      g.font = '13px ' + TIGHT;
      const dim = ink('--dim', '#54655f'),
        line = ink('--line', '#d5dcda'),
        fore = ink('--ink', '#10211f'),
        river = ink('--river', '#0e5a5e'),
        bg = ink(this.o.surface || '--bg', '#ffffff'),
        cols = d.series.map((s, i) => ink(...SERIES[s.slot === undefined ? i : s.slot]));
      /* ranges */
      let xa = Infinity,
        xb = -Infinity,
        ya = Infinity,
        yb = -Infinity;
      for (const s of d.series) {
        if (!s.x.length) continue;
        xa = Math.min(xa, s.x[0]);
        xb = Math.max(xb, s.x[s.x.length - 1]);
      }
      if (d.x.lim) [xa, xb] = d.x.lim;
      if (!(xb > xa)) xb = xa + 1;
      if (d.x.log && !(xa > 0)) xa = xb * 1e-3;
      const seen = (v, x) => {
        if (!isFinite(v) || x < xa || x > xb || (d.y.log && !(v > 0))) return;
        if (v < ya) ya = v;
        if (v > yb) yb = v;
      };
      for (const s of d.series) for (let i = 0; i < s.x.length; i++) seen(s.y[i], s.x[i]);
      if (d.band) for (let i = 0; i < d.band.x.length; i++) seen(d.band.lo[i], d.band.x[i]), seen(d.band.hi[i], d.band.x[i]);
      if (d.y.lim) [ya, yb] = d.y.lim;
      if (!(yb >= ya)) [ya, yb] = [0, 1];
      if (d.y.log) {
        ya = Math.max(ya, yb * 10 ** -(d.y.decades || 7));
        const k = (yb / ya) ** 0.06;
        ya /= k;
        yb *= k;
        if (!(yb > ya * 1.01)) (yb *= 3), (ya /= 3);
      } else if (!d.y.lim) {
        if (d.y.zero) ya = Math.min(0, ya);
        const s = yb - ya || Math.abs(yb) * 0.02 || 1;
        if (!(d.y.zero && ya === 0)) ya -= 0.07 * s;
        yb += (d.top ? 0.16 : 0.08) * s;
      }
      const yt = ticks(ya, yb, H < 200 ? 4 : 5, d.y.log),
        lab = yt.at.map(v => yt.text(v)),
        L = Math.ceil(Math.max(18, ...lab.map(t => g.measureText(t).width))) + 9,
        top = 24,
        bot = 40,
        R = 10;
      this.X = { a: xa, b: xb, l: L, w: W - L - R, log: d.x.log };
      this.Y = { a: ya, b: yb, t: top, h: H - top - bot, log: d.y.log };
      const { l, w } = this.X,
        { t, h: hh } = this.Y,
        X = v => this.px(v),
        Y = v => this.py(v);
      /* frame */
      g.lineWidth = 1;
      g.textBaseline = 'middle';
      g.textAlign = 'right';
      yt.at.forEach((v, i) => {
        const y = Math.round(Y(v)) + 0.5;
        g.strokeStyle = line;
        g.beginPath();
        g.moveTo(l, y);
        g.lineTo(l + w, y);
        g.stroke();
        g.fillStyle = dim;
        g.fillText(lab[i], l - 7, y);
      });
      const xt = ticks(xa, xb, Math.max(3, Math.floor(w / 62)), d.x.log);
      g.textAlign = 'center';
      g.textBaseline = 'top';
      let edge = -Infinity;
      for (const v of xt.at) {
        const x = X(v),
          s = xt.text(v),
          q = g.measureText(s).width / 2,
          xx = Math.min(x, W - q - 1);
        if (xx - q < edge + 6) continue;
        edge = xx + q;
        g.strokeStyle = line;
        g.beginPath();
        g.moveTo(Math.round(x) + 0.5, t + hh);
        g.lineTo(Math.round(x) + 0.5, t + hh + 4);
        g.stroke();
        g.fillStyle = dim;
        g.fillText(s, xx, t + hh + 6);
      }
      g.fillStyle = dim;
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.fillText(d.x.label + (xt.times ? ' × 10' + sup(xt.times) : ''), l + w / 2, H - 4);
      g.textAlign = 'left';
      g.fillText(fit(g, d.y.label + (yt.times ? ' × 10' + sup(yt.times) : ''), W - 8), 2, 14);
      g.save();
      g.beginPath();
      g.rect(l, t - 2, w, hh + 4);
      g.clip();
      /* band */
      if (d.band) {
        g.fillStyle = alpha(cols[0], 0.16);
        g.beginPath();
        const b = d.band;
        for (let i = 0; i < b.x.length; i++) g[i ? 'lineTo' : 'moveTo'](X(b.x[i]), Y(b.hi[i]));
        for (let i = b.x.length - 1; i >= 0; i--) g.lineTo(X(b.x[i]), Y(b.lo[i]));
        g.fill();
      }
      /* level marks sit under the data */
      for (const k of d.marks || [])
        if (k.y !== undefined) {
          const y = Y(k.y);
          if (k.pm > 0) {
            g.fillStyle = alpha(dim, 0.2);
            g.fillRect(l, Y(k.y + k.pm), w, Math.max(1, Y(k.y - k.pm) - Y(k.y + k.pm)));
          }
          g.strokeStyle = dim;
          g.lineWidth = 1.5;
          g.setLineDash([6, 4]);
          g.beginPath();
          g.moveTo(k.from === undefined ? l : X(k.from), y);
          g.lineTo(k.to === undefined ? l + w : X(k.to), y);
          g.stroke();
          g.setLineDash([]);
        }
      /* lines, thinned to what the pixels can show */
      d.series.forEach((s, i) => {
        g.strokeStyle = cols[i];
        g.fillStyle = cols[i];
        g.lineWidth = s.width || 2;
        g.lineJoin = g.lineCap = 'round';
        const n = s.x.length;
        g.beginPath();
        if (n < 3 * w) {
          let on = false;
          for (let k = 0; k < n; k++) {
            if (!isFinite(s.y[k]) || (d.x.log && !(s.x[k] > 0))) {
              on = false;
              continue;
            }
            g[on ? 'lineTo' : 'moveTo'](X(s.x[k]), Y(s.y[k]));
            on = true;
          }
        } else {
          g.lineWidth = Math.min(g.lineWidth, 1.5);
          let k = 0;
          while (k < n && s.x[k] < xa) k++;
          for (let px = 0; px <= w && k < n; px++) {
            const end = this.back(l + px + 1);
            let a = Infinity,
              b = -Infinity,
              f = NaN,
              e = NaN;
            for (; k < n && (s.x[k] < end || px >= w); k++) {
              const v = s.y[k];
              if (!isFinite(v)) continue;
              if (f !== f) f = v;
              e = v;
              if (v < a) a = v;
              if (v > b) b = v;
            }
            if (f !== f) continue;
            g[px ? 'lineTo' : 'moveTo'](l + px, Y(f));
            g.lineTo(l + px, Y(a));
            g.lineTo(l + px, Y(b));
            g.lineTo(l + px, Y(e));
          }
        }
        g.stroke();
      });
      g.restore();
      /* the part left out of the analysis fades back */
      const win = this.drag && this.drag.win ? this.drag.win : d.win;
      if (win) {
        const p = X(Math.max(xa, win[0])),
          q = X(Math.min(xb, win[1]));
        g.fillStyle = alpha(bg, 0.68);
        g.fillRect(l, t - 2, p - l, hh + 3);
        g.fillRect(q, t - 2, l + w - q + 1, hh + 3);
        for (const x of [p, q]) {
          g.fillStyle = river;
          g.fillRect(Math.round(x) - 1, t, 2, hh);
          g.beginPath();
          g.roundRect(Math.round(x) - 5, t + hh / 2 - 13, 10, 26, 4);
          g.fill();
          g.fillStyle = bg;
          g.fillRect(Math.round(x) - 2, t + hh / 2 - 6, 1, 12);
          g.fillRect(Math.round(x) + 1, t + hh / 2 - 6, 1, 12);
        }
        if (d.startLabel && p - l > g.measureText(d.startLabel).width + 14) {
          g.fillStyle = dim;
          g.textAlign = 'center';
          g.textBaseline = 'top';
          g.fillText(d.startLabel, l + (p - l) / 2, t + 3);
        }
      }
      /* names of marks, skipped where they would collide */
      const used = [];
      const free = (x0, y0, x1, y1) => !used.some(u => x0 < u[2] && x1 > u[0] && y0 < u[3] && y1 > u[1]);
      for (const k of d.marks || []) {
        g.textBaseline = 'alphabetic';
        g.fillStyle = fore;
        if (k.y !== undefined && k.label) {
          // names of level marks go on the title row, clear of the data
          const tw = g.measureText(k.label).width,
            room = W - R - g.measureText(fit(g, d.y.label, W - 8)).width - 16;
          if (tw + 26 < room) {
            g.textAlign = 'left';
            g.fillStyle = dim;
            g.fillText(k.label, W - R - tw, 14);
            g.strokeStyle = dim;
            g.lineWidth = 1.5;
            g.setLineDash([6, 4]);
            g.beginPath();
            g.moveTo(W - R - tw - 24, 10);
            g.lineTo(W - R - tw - 6, 10);
            g.stroke();
            g.setLineDash([]);
          }
        }
        if (k.x !== undefined) {
          const x = X(k.x);
          if (x < l - 1 || x > l + w + 1) continue;
          g.strokeStyle = dim;
          g.lineWidth = 1.5;
          g.setLineDash([6, 4]);
          g.beginPath();
          g.moveTo(x, k.at === undefined ? t : Math.max(t, Y(k.at) - 4));
          g.lineTo(x, k.at === undefined ? t + hh : Math.max(t, Y(k.at) - 14));
          g.stroke();
          g.setLineDash([]);
          if (k.label) {
            const tw = g.measureText(k.label).width,
              yy = k.at === undefined ? t + 12 : Math.max(t + 11, Y(k.at) - 17),
              x0 = Math.max(l + 2, Math.min(l + w - tw - 2, k.at === undefined ? x + 5 : x - tw / 2));
            if (free(x0 - 4, yy - 13, x0 + tw + 4, yy + 4)) {
              halo(g, k.label, x0, yy, bg, fore);
              used.push([x0 - 4, yy - 13, x0 + tw + 4, yy + 4]);
            }
          }
        }
      }
      /* crosshair */
      if (this.at !== null && this.at !== undefined) {
        const s0 = d.series[0],
          x = X(s0.x[this.at]);
        if (x >= l - 1 && x <= l + w + 1) {
          g.strokeStyle = alpha(fore, 0.45);
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(Math.round(x) + 0.5, t);
          g.lineTo(Math.round(x) + 0.5, t + hh);
          g.stroke();
          d.series.forEach((s, i) => {
            const k = nearest(s.x, s0.x[this.at]);
            if (!isFinite(s.y[k]) || (d.y.log && !(s.y[k] > 0))) return;
            g.beginPath();
            g.arc(X(s.x[k]), Y(s.y[k]), 6, 0, TAU);
            g.fillStyle = bg;
            g.fill();
            g.beginPath();
            g.arc(X(s.x[k]), Y(s.y[k]), 4, 0, TAU);
            g.fillStyle = cols[i];
            g.fill();
          });
        }
      }
    }
    hover(i) {
      if (i === this.at) return;
      this.at = i;
      this.draw();
      const d = this.d;
      if (i === null || !d) {
        this.tip.hidden = true;
        return;
      }
      const x0 = d.series[0].x[i];
      fill(
        this.tip,
        h('div', {}, h('span', {}, d.x.tip ? d.x.tip(x0) : `${d.x.label.replace(/ \(.*/, '')} ${num(x0)}`)),
        d.series.map((s, k) => {
          const v = s.y[nearest(s.x, x0)],
            color = `var(${SERIES[s.slot === undefined ? k : s.slot].join(', ')})`;
          return h(
            'div',
            {},
            d.series.length > 1 && h('i', { style: 'border-color:' + color }),
            h('b', {}, num(v, 5) + (s.unit ? '\u00a0' + s.unit : '')),
            h('span', {}, s.short || s.name),
          );
        }),
      );
      this.tip.hidden = false;
      const x = this.px(x0),
        w = this.tip.offsetWidth,
        W = this.host.clientWidth;
      this.tip.style.left = Math.max(2, Math.min(W - w - 2, x + 14 + w > W ? x - w - 14 : x + 14)) + 'px';
    }
    spot(e) {
      const r = this.canvas.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    }
    grip(px, touch) {
      const w = this.d && this.d.win,
        near = touch ? 24 : 9;
      if (!w || !this.X) return -1;
      const a = Math.abs(px - this.px(Math.max(this.X.a, w[0]))),
        b = Math.abs(px - this.px(Math.min(this.X.b, w[1])));
      return a <= near && a <= b ? 0 : b <= near ? 1 : -1;
    }
    down(e) {
      if (!this.o.onWindow || !this.d || e.button > 0) return;
      const [x] = this.spot(e),
        g = this.grip(x, e.pointerType === 'touch');
      if (e.pointerType === 'touch' && g < 0) return; // a finger elsewhere on the chart scrolls the panel
      this.drag = { g, x0: x, v0: this.back(x), win: g >= 0 ? this.d.win.slice() : null };
      this.canvas.setPointerCapture(e.pointerId);
      e.preventDefault();
    }
    move(e) {
      if (!this.d || !this.X) return;
      const [x] = this.spot(e),
        q = this.drag;
      if (q) {
        const v = this.back(x);
        if (q.g >= 0) q.win[q.g] = v;
        else if (Math.abs(x - q.x0) > 5) q.win = [q.v0, v];
        if (q.win) {
          this.tip.hidden = true;
          this.at = null;
          const s = q.win.slice().sort((a, b) => a - b),
            keep = q.win;
          q.win = s;
          this.draw();
          if (q.g >= 0) q.win = keep;
        }
        return;
      }
      if (this.o.onWindow) this.host.classList.toggle('grab', this.grip(x, false) >= 0);
      const s = this.d.series[0];
      if (s && s.x.length) this.hover(nearest(s.x, this.back(x)));
    }
    up() {
      const q = this.drag;
      this.drag = null;
      if (!q) return;
      if (q.win) {
        const w = q.win.slice().sort((a, b) => a - b);
        this.o.onWindow(w[0], w[1] >= this.X.b - 1e-3 * (this.X.b - this.X.a) ? null : w[1]);
      } else this.draw();
    }
  }
  function nearest(a, v) {
    let l = 0,
      r = a.length - 1;
    while (r - l > 1) {
      const m = (l + r) >> 1;
      if (a[m] < v) l = m;
      else r = m;
    }
    return Math.abs(a[l] - v) <= Math.abs(a[r] - v) ? l : r;
  }
  function halo(g, text, x, y, bg, fore) {
    g.textAlign = 'left';
    g.lineWidth = 4;
    g.lineJoin = 'round';
    g.strokeStyle = bg;
    g.strokeText(text, x, y);
    g.fillStyle = fore;
    g.fillText(text, x, y);
  }
  function fit(g, t, w) {
    if (g.measureText(t).width <= w) return t;
    while (t.length > 3 && g.measureText(t + '…').width > w) t = t.slice(0, -1);
    return t.trim() + '…';
  }

  /* ---------- where signals come from ---------- */
  // kept while the page is open, so closing the entry loses nothing
  const mem = {
    a: null,
    own: false, // true once the person has picked a signal
    b: '',
    auto: true,
    win: null,
    tab: null,
    window: 'hann',
    seg: 'auto',
    qty: 'amp',
    xs: 'f',
    logx: false,
    logy: false,
    tol: 0.1,
    L: '',
    U: '',
    tables: [],
    heard: [],
    last: null,
  };
  let app = null,
    listening = null,
    view = null;
  function listen(a) {
    if (listening === a || !a || !a.on) return;
    listening = app = a;
    a.on('progress', e => {
      for (const s of Array.isArray(e) ? e : (e && e.samples) || (e && e.mon ? [e] : [])) {
        const p = mem.heard[mem.heard.length - 1];
        if (p && (s.iter < p.iter || s.time < p.time)) mem.heard.length = 0; // a fresh start
        mem.heard.push(s);
      }
      if (view) view.soon();
    });
    a.on('done', () => view && view.soon(true));
    a.on('mesh', () => {
      mem.heard.length = 0;
      if (view) view.soon(true);
    });
    a.on('setup', () => view && view.soon());
  }
  const FIELD_UNITS = { velocity: 'm/s', pressure: 'Pa', temperature: 'K', density: 'kg/m³', 'mass-flow': 'kg/s' };
  function unitOf(m) {
    if (!m) return '';
    if (m.unit) return m.unit;
    if (m.kind === 'force') return app && app.geo && app.geo.dim === 2 && !app.geo.axi ? 'N/m' : 'N';
    if (m.kind === 'flow') return 'kg/s';
    if (!m.field) return '';
    const f = MR.schema && (MR.schema.fields || []).find(f => f.id === m.field),
      u = f && f.unit !== undefined ? f.unit : (Object.entries(FIELD_UNITS).find(([k]) => m.field.includes(k)) || [, ''])[1];
    return m.how === 'integral' ? (u ? u + '·m²' : 'm²') : u;
  }
  const isCoef = s => s.kind === 'coef' || s.kind === 'moment' || /coefficient|^c[dlmp]$/i.test(s.name);
  function nameOf(m) {
    if (m.name || m.label) return m.name || m.label;
    const z = m.zone || (m.zones || []).join(', ');
    return (
      ({
        coef: 'Force coefficient',
        force: 'Force',
        moment: 'Moment coefficient',
        surface: m.field,
        volume: m.field,
        point: m.field,
        flow: 'Mass flow',
      }[m.kind] || m.id) + (z ? ' on ' + z : '')
    );
  }
  function runSignals() {
    let hist = app && app.history;
    if (typeof hist === 'function') hist = hist.call(app);
    const defs = ((app && app.setup && app.setup.monitors) || []).reduce((o, m) => ((o[m.id] = m), o), {});
    if (!hist && app && app.trace && app.trace.mon) hist = app.trace;
    if (hist && hist.mon && hist.x && hist.t) {
      const t = hist.t,
        n = t.length,
        inTime = n > 1 ? t[n - 1] > t[n - 2] : t[0] > 0;
      let k = n - 1;
      while (k > 0 && (inTime ? t[k - 1] < t[k] : hist.x[k - 1] < hist.x[k] && t[k - 1] === t[k])) k--;
      return Object.keys(hist.mon).map(id =>
        make('run:' + id, defs[id] || { id, name: id }, M.clean((inTime ? t : hist.x).slice(k), hist.mon[id].slice(k)), inTime),
      );
    }
    if (hist && !Array.isArray(hist) && hist.mon)
      return Object.keys(hist.mon).map(id => {
        const c = M.clean(
            hist.mon[id].map(p => p[0]),
            hist.mon[id].map(p => p[1]),
          ),
          t = app.setup && app.setup.general && app.setup.general.time === 'transient';
        return make('run:' + id, defs[id] || { id, name: id }, c, t);
      });
    const S = Array.isArray(hist) && hist.length ? hist : mem.heard,
      n = S.length;
    if (!n) return [];
    // use the latest unbroken stretch in one mode: time steps or steady iterations
    const inTime = n > 1 ? S[n - 1].time > S[n - 2].time : S[n - 1].time > 0;
    let k = n - 1;
    while (k > 0 && (inTime ? S[k - 1].time < S[k].time : S[k - 1].iter < S[k].iter && S[k - 1].time === S[k].time)) k--;
    if (inTime && S[k].time === 0 && k < n - 1) k++;
    const ids = new Set();
    for (const s of [S[k], S[(k + n) >> 1], S[n - 1]]) for (const id in s.mon || {}) ids.add(id);
    return [...ids].map(id => {
      const x = [],
        y = [];
      for (let i = k; i < n; i++) {
        const v = S[i].mon && S[i].mon[id];
        if (v === undefined || v === null) continue;
        x.push(inTime ? S[i].time : S[i].iter);
        y.push(v);
      }
      return make('run:' + id, defs[id] || { id, name: id }, M.clean(x, y), inTime);
    });
  }
  function make(id, m, c, inTime) {
    // work in the units on screen: converting the samples themselves keeps every statistic right, temperatures included
    let unit = unitOf(m),
      y = c.y;
    const d = unit && MR.units && MR.units.display ? MR.units.display(unit) : null;
    if (d && d.unit && d.unit !== unit) {
      y = Float64Array.from(y, d.to);
      unit = d.unit;
    }
    return { id, name: nameOf(m), kind: m.kind, dir: m.dir, unit, x: c.x, y, inTime, group: 'This run' };
  }
  function allSignals() {
    const out = runSignals().filter(s => s.x.length);
    mem.tables.forEach((t, i) => {
      t.cols.forEach((c, j) => {
        if (j === t.x) return;
        if (!t.made) t.made = {};
        const d = t.made[j] || (t.made[j] = M.clean(t.x >= 0 ? t.cols[t.x].data : Float64Array.from(c.data, (_, k) => k + 1), c.data));
        out.push({ id: `data:${i}:${j}`, name: c.name, unit: '', x: d.x, y: d.y, inTime: t.inTime, group: t.name, table: i });
      });
    });
    return out;
  }

  /* ---------- the finding: a headline, then what it rests on ---------- */
  function sayTime(s, st, Lr, Ur) {
    const n = s.name,
      u = s.unit ? '\u00a0' + s.unit : '',
      q = st.state,
      c = st.cycle,
      St = f => (Lr > 0 && Ur > 0 ? `, Strouhal number ${num((f * Lr) / Ur, 3)}` : ''),
      beat = () => `every ${num(c.P, 4)}\u00a0s (${num(c.f, 4)}\u00a0Hz${St(c.f)})`,
      // a mean lost in its own uncertainty is zero for all we know
      nil = c && Math.abs(st.mean) < 1.5 * st.ci && Math.abs(st.mean) < 0.02 * c.pp,
      mean = nil ? `zero, give or take ${num(st.ci, 2)}${u}` : `${pm(st.mean, st.ci)}${u}`,
      few = c && c.K < 6 ? ['That is only a few cycles, so let it run on to be sure.'] : [];
    switch (q.id) {
      case 'constant':
        return { head: `${n} holds steady at ${num(st.mean, 5)}${u}.`, more: [], good: true };
      case 'repeating':
        return {
          head: `${n} repeats ${beat()}.`,
          more: [`It swings by ${num(c.pp, 4)}${u} from peak to peak. The mean over ${c.K} whole cycles is ${mean}.`, ...few],
          good: !few.length,
        };
      case 'varying':
        return {
          head: `${n} keeps oscillating ${beat()}.`,
          more: [`Its strength varies by about ${pct(q.spread)} from cycle to cycle. The mean over ${c.K} cycles is ${mean}.`, ...few],
          good: !few.length,
        };
      case 'growing':
      case 'dying': {
        const up = q.id === 'growing';
        return {
          head: c
            ? `${n} is still ${up ? 'building up' : 'dying down'}.`
            : `The fluctuations of ${n} are still ${up ? 'getting stronger' : 'fading'}.`,
          more: [
            c
              ? `Each cycle is about ${pct(q.per)} ${up ? 'stronger' : 'weaker'} than the last. Run longer before using these numbers.`
              : 'Run longer before using these numbers.',
          ],
          good: false,
        };
      }
      case 'drifting':
        return Math.abs(q.rel) < 0.02
          ? {
              head: `${n} averages ${mean}, and is still drifting slightly.`,
              more: [`It has moved ${q.rel > 0 ? 'up' : 'down'} by ${pct(q.rel)} across this window.`],
              good: false,
            }
          : {
              head: `${n} is still drifting ${q.change > 0 ? 'up' : 'down'}.`,
              more: ['Its average doesn’t mean much yet. Run longer, or start the window later.'],
              good: false,
            };
      case 'steady':
        return {
          head: `${n} has settled around ${mean}, with irregular fluctuations.`,
          more: [`Their standard deviation is ${num(st.sd, 3)}${u}.`],
          good: true,
        };
      default:
        return {
          head: `${n} averages ${mean} so far.`,
          more: [
            `This window holds only about ${many(Math.max(1, Math.round(st.neff || 1)), 'independent sample')}. Run longer for a dependable mean.`,
          ],
          good: false,
        };
    }
  }
  const tiny = r => Math.abs(r.end) < 0.5 * r.scale;
  const roundUp = v => (v < 10 ? 10 : +v.toPrecision(2));
  function saySteady(s, r) {
    const n = s.name,
      u = s.unit ? '\u00a0' + s.unit : '',
      tol = num(100 * r.tol, 2) + '%',
      rel = v => (tiny(r) ? num(Math.abs(v) * r.scale, 2) + u : pct(v)); // percentages of almost nothing mislead
    switch (r.id) {
      case 'short':
        return { head: `${n} has only ${many(r.n, 'iteration')} behind it.`, more: ['Run at least 24 to judge it.'], good: false };
      case 'level':
        return {
          head: `${n} has levelled off at ${num(r.end, 5)}${u}.`,
          more: [`It now changes by less than ${tiny(r) ? num(r.tol * r.scale, 2) + u : tol}, so more iterations aren’t worth it.`],
          good: true,
        };
      case 'wobble':
        return r.wobble
          ? {
              head: `${n} has levelled off around ${num(r.end, 5)}${u}, with a ripple of ${give(rel(r.swing / r.scale))}.`,
              more: [
                `The ripple repeats about every ${num(r.wobble.P, 2)} iterations, and more iterations won’t remove it. If it matters, lower the under-relaxation factors, or run in time if the flow itself is unsteady.`,
              ],
              good: false,
            }
          : {
              head: `${n} has levelled off around ${num(r.end, 5)}${u}, but still jitters by ${give(rel(r.swing / r.scale))}.`,
              more: ['More iterations are unlikely to calm it. Try lower under-relaxation factors.'],
              good: false,
            };
      case 'closing':
        return {
          head: `${n} is closing in on about ${num(r.end, 4)}${u}.`,
          more: [`It is ${rel(r.left)} away. About ${num(roundUp(r.more), 3)} more iterations should bring it within ${tol}.`],
          good: false,
        };
      default:
        return {
          head: `${n} is still moving, by ${rel(r.drift)} per 100 iterations.`,
          more: ['It is too early to tell where it will end. Keep going.'],
          good: false,
        };
    }
  }
  const STATE = {
    constant: 'Constant',
    repeating: 'Yes, it repeats',
    varying: 'Yes, with uneven cycles',
    growing: 'No, still building up',
    dying: 'No, still dying down',
    drifting: 'No, still drifting',
    steady: 'Yes, irregular but steady',
    short: 'Too short to say',
  };

  /* ---------- the view ---------- */
  class View {
    constructor(el) {
      this.el = el;
      this.charts = {};
      if (!document.getElementById('sg-css')) document.head.append(h('style', { id: 'sg-css' }, CSS));
      this.root = h('div', { class: 'sg' });
      el.append(this.root);
      this.build();
      this.theme = new MutationObserver(() => this.repaint());
      this.theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
      this.mq = matchMedia('(prefers-color-scheme: dark)');
      this.onmq = () => this.repaint();
      this.mq.addEventListener('change', this.onmq);
      if (document.fonts) document.fonts.ready.then(() => this.repaint());
      this.update();
    }
    destroy() {
      clearTimeout(this.timer);
      this.theme.disconnect();
      this.mq.removeEventListener('change', this.onmq);
      for (const k in this.charts) this.charts[k].destroy();
      this.root.remove();
    }
    repaint() {
      for (const k in inks) delete inks[k];
      for (const k in this.charts) this.charts[k].draw();
    }
    // new samples arrive several times a second; analysis runs at a pace it can keep
    soon(now) {
      if (this.timer && !now) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(
        () => {
          this.timer = null;
          if (!this.el.isConnected || (document.hidden && !now)) return;
          const t = performance.now();
          this.update();
          this.cost = performance.now() - t;
        },
        now ? 0 : Math.max(450, 5 * (this.cost || 0)),
      );
    }
    build() {
      const id = k => 'sg-' + k;
      this.selA = h('select', {
        class: 'in',
        id: id('a'),
        onchange: () => ((mem.a = this.selA.value), (mem.own = true), (mem.auto = true), (mem.win = null), (mem.tab = null), this.update()),
      });
      this.selB = h('select', { class: 'in', id: id('b'), onchange: () => ((mem.b = this.selB.value), mem.b && (mem.tab = 'pair'), this.update()) });
      this.loadBtn = h(
        'button',
        { class: 'btn', type: 'button', id: id('load'), 'aria-expanded': 'false', onclick: () => this.toggleLoad() },
        'Paste or load data',
      );
      this.pickA = h('label', {}, 'Signal', this.selA);
      this.pickB = h('label', {}, 'Compare with', this.selB);
      this.load = h('div', { class: 'sg-load', hidden: true });
      this.say = h('p', { class: 'sg-say', 'aria-live': 'polite' });
      this.more = h('p', { class: 'sg-more' });
      this.hint = h('p', { class: 'sg-hint' });
      this.main = h('div');
      this.from = h('input', { class: 'in', id: id('from'), inputmode: 'decimal', autocomplete: 'off', onchange: () => this.typed() });
      this.to = h('input', {
        class: 'in',
        id: id('to'),
        inputmode: 'decimal',
        autocomplete: 'off',
        placeholder: 'end',
        onchange: () => this.typed(),
      });
      this.autoBtn = h(
        'button',
        { class: 'btn', type: 'button', id: id('auto'), onclick: () => ((mem.auto = true), (mem.win = null), this.update()) },
        'Find the end of the start-up again',
      );
      this.tabs = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'What to look at' });
      this.pane = h('div', { role: 'tabpanel', id: id('pane'), tabindex: '-1' });
      this.out = h('div', { class: 'sg-out' });
      this.said = h('span', { class: 'said', role: 'status' });
      this.body = h(
        'div',
        { hidden: true },
        this.say,
        this.more,
        this.hint,
        h(
          'div',
          { class: 'sg-two' },
          h(
            'div',
            {},
            this.main,
            h(
              'div',
              { class: 'sg-win' },
              h('label', { for: id('from') }, 'From'),
              this.from,
              h('label', { for: id('to') }, 'to'),
              this.to,
              this.autoBtn,
            ),
          ),
          h('div', {}, this.tabs, this.pane),
        ),
        this.out,
      );
      this.blank = h('div', { class: 'sg-blank', hidden: true });
      fill(this.root, h('div', { class: 'sg-pick' }, this.pickA, this.pickB, this.loadBtn), this.load, this.blank, this.body);
      this.charts.main = new Chart(this.main, {
        label: 'Signal against time',
        surface: this.surface(),
        height: w => Math.max(178, Math.min(330, Math.round(w * 0.4))),
        onWindow: (a, b) => ((mem.auto = false), (mem.win = [a, b]), this.update()),
        onReset: () => ((mem.auto = true), (mem.win = null), this.update()),
      });
      fill(
        this.out,
        h('button', { class: 'btn', type: 'button', onclick: () => this.copy() }, 'Copy the summary'),
        h('button', { class: 'btn', type: 'button', onclick: () => this.save('signal') }, 'Signal CSV'),
        h('button', { class: 'btn', type: 'button', onclick: () => this.save('statistics') }, 'Statistics CSV'),
        (this.specBtn = h('button', { class: 'btn', type: 'button', onclick: () => this.save('spectrum') }, 'Spectrum CSV')),
        this.said,
      );
    }
    // the settings column has its own background; charts must blend with whatever they sit on
    surface() {
      for (let e = this.el; e && e !== document.documentElement; e = e.parentElement) {
        const c = getComputedStyle(e).backgroundColor;
        if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) {
          if (!probe || !probe.isConnected) document.body.append((probe = h('span', { hidden: true })));
          for (const t of ['--panel', '--field', '--bg']) {
            probe.style.color = `var(${t}, #123456)`;
            if (getComputedStyle(probe).color === c) return t;
          }
          break;
        }
      }
      return '--bg';
    }
    typed() {
      const num = t => {
          const v = parseFloat(String(t).replace(/[−–]/g, '-').replace(/,/g, ''));
          return isFinite(v) ? v : null;
        },
        a = num(this.from.value),
        b = num(this.to.value),
        s = this.sig;
      if (!s) return;
      const x0 = s.x[0],
        x1 = s.x[s.x.length - 1],
        lo = a === null ? x0 : a,
        hi = b === null || b >= x1 ? null : b,
        bad = (hi === null ? x1 : hi) <= lo;
      this.from.setAttribute('aria-invalid', bad);
      if (bad) return void (this.hint.textContent = 'The window must end after it starts.');
      mem.auto = false;
      mem.win = [lo, hi];
      this.update();
    }

    /* ---------- everything on screen follows from the chosen signals and window ---------- */
    update() {
      const all = allSignals(),
        pick = id => all.find(s => s.id === id);
      let a = mem.own ? pick(mem.a) : null;
      if (!a && all.length) {
        // start with the one people usually ask about first
        a = (all[0].inTime && all.find(s => /lift/i.test(s.name))) || all.find(s => isCoef(s)) || all[0];
        mem.a = a.id;
      }
      const b = mem.b && mem.b !== mem.a ? pick(mem.b) : null;
      this.options(all, a);
      this.pickA.hidden = this.pickB.hidden = !all.length;
      this.body.hidden = !a || a.x.length < 2;
      this.blank.hidden = !this.body.hidden;
      if (!this.blank.hidden) {
        mem.last = null;
        const defs = (app && app.setup && app.setup.monitors) || [];
        fill(
          this.blank,
          h(
            'p',
            {},
            defs.length
              ? `Nothing recorded yet for ${defs.length === 1 ? 'the monitor' : 'the ' + defs.length + ' monitors'} in this case. Run it, and the signal appears here as it is solved.`
              : 'Nothing to analyse yet. Add a monitor (a force, a point or a surface average), run the case, and its history appears here.',
          ),
          h('p', {}, 'You can also paste or load two columns of numbers from anywhere else.'),
          h(
            'div',
            { class: 'btns' },
            !defs.length && this.link('monitors', 'Add a monitor'),
            h('button', { class: 'btn', type: 'button', onclick: () => this.sample() }, 'Try a made-up example'),
          ),
        );
        return;
      }
      this.sig = a;
      const steadyRun = !a.inTime,
        x = a.x,
        y = a.y,
        n = x.length,
        x1 = x[n - 1];
      const key = `${a.id}|${n}|${x1}|${a.unit}`;
      if (this.startKey !== key) {
        this.start = M.startup(x, y);
        this.startKey = key;
      }
      const win = mem.auto || !mem.win ? [this.start.x, x1] : [Math.max(x[0], mem.win[0]), mem.win[1] === null ? x1 : Math.min(x1, mem.win[1])],
        W = M.cut(x, y, win[0], win[1]);
      if (W.x.length < 3) {
        // the window was drawn on another signal: fall back to finding it
        mem.auto = true;
        mem.win = null;
        return this.update2(a, b, [this.start.x, x1], steadyRun);
      }
      this.update2(a, b, win, steadyRun);
    }
    update2(a, b, win, steadyRun) {
      const W = M.cut(a.x, a.y, win[0], win[1]),
        st = W.x.length > 1 ? M.stats(W.x, W.y) : null,
        E = M.toEven(W.x, W.y),
        ref = (app && app.setup && app.setup.ref) || {},
        L = parseFloat(mem.L) > 0 ? parseFloat(mem.L) : +ref.L || 0,
        U = parseFloat(mem.U) > 0 ? parseFloat(mem.U) : +ref.U || 0,
        sr = steadyRun ? M.steady(a.x, a.y, Math.max(1e-6, mem.tol / 100), isCoef(a) ? 0.1 : 0) : null,
        { head, more, good } = sr ? saySteady(a, sr) : sayTime(a, st, L, U),
        text = [head, ...more].join(' ');
      this.r = { a, b, W, E, st, sr, L, U, win };
      mem.last = { text: sr ? num(sr.end, 4) : num(st.mean, 4), good };
      this.say.textContent = head;
      this.more.textContent = more.join(' ');
      this.more.hidden = !more.length;
      this.text = text;
      this.say.classList.toggle('warn', !good);
      const share = (win[0] - a.x[0]) / (a.x[a.x.length - 1] - a.x[0] || 1);
      this.hint.textContent = steadyRun
        ? ''
        : mem.auto
          ? share > 0.001
            ? `The first ${num(win[0] - a.x[0], 3)} s look like start-up and are left out${this.start.capped ? '. That is about half of the record, so a longer run would be safer' : ''}. Drag the handles to change that.`
            : 'No start-up found, so the whole record is used. Drag across the chart to choose a part.'
          : 'You chose this window.';
      this.hint.hidden = !this.hint.textContent;
      const wd = this.main.nextSibling;
      wd.hidden = steadyRun;
      this.autoBtn.hidden = mem.auto;
      if (document.activeElement !== this.from) this.from.value = num(win[0], 5);
      if (document.activeElement !== this.to) this.to.value = !mem.auto && mem.win && mem.win[1] !== null ? num(win[1], 5) : '';
      this.from.removeAttribute('aria-invalid');
      /* main chart */
      const u = a.unit ? ` (${a.unit})` : '',
        marks = [];
      if (sr) {
        if (sr.id !== 'short' && sr.id !== 'moving')
          marks.push({
            y: sr.end,
            pm: sr.tol * sr.scale,
            from: a.x[Math.max(0, a.x.length - Math.ceil(a.x.length / 2))],
            label: `${sr.id === 'closing' ? 'heading for' : 'level at'} ${num(sr.end, 5)}`,
          });
      } else if (st && st.state.id !== 'constant')
        marks.push({ y: st.mean, pm: st.ci, from: win[0], to: win[1], label: 'mean ' + near(st.mean, st.ci) });
      this.charts.main.set({
        series: [{ name: a.name, unit: a.unit, x: a.x, y: a.y }],
        x: {
          label: a.inTime ? 'Time (s)' : 'Iteration',
          tip: v => (a.inTime ? `at ${num(v, 5)} s` : `iteration ${num(v, 6)}`),
          lim: a.x[0] >= 0 && a.x[0] < 0.04 * a.x[a.x.length - 1] ? [0, a.x[a.x.length - 1]] : null, // start the axis at zero when the record does
        },
        y: { label: a.name + u, lim: this.ylim(a, steadyRun) },
        win: steadyRun ? null : win,
        startLabel: 'start-up',
        marks,
        top: true,
        label: `${a.name} against ${a.inTime ? 'time' : 'iteration'}. ${text}`,
      });
      /* tabs */
      const list = steadyRun
        ? [
            ['level', 'Levelling off'],
            ['stats', 'Statistics'],
          ]
        : [
            ['stats', 'Statistics'],
            ['spec', 'Spectrum'],
            ['cycle', 'Cycle'],
          ];
      if (b) list.push(['pair', 'Both']);
      if (!list.some(t => t[0] === mem.tab)) mem.tab = list[0][0];
      this.specBtn.hidden = steadyRun;
      fill(
        this.tabs,
        list.map(([id, name]) =>
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              id: 'sg-tab-' + id,
              'aria-selected': String(id === mem.tab),
              'aria-pressed': String(id === mem.tab),
              'aria-controls': 'sg-pane',
              tabindex: id === mem.tab ? '0' : '-1',
              onclick: () => this.go(id),
              onkeydown: e => this.tabKey(e, list),
            },
            name,
          ),
        ),
      );
      this.pane.setAttribute('aria-labelledby', 'sg-tab-' + mem.tab);
      if (this.shown !== mem.tab + a.id) {
        for (const k of ['spec', 'cycle', 'pair'])
          if (this.charts[k]) {
            this.charts[k].destroy();
            delete this.charts[k];
          }
        this.pane.replaceChildren();
        this.shown = mem.tab + a.id;
      }
      this['pane_' + mem.tab]();
    }
    // early iterations of a steady run can be wild; look at the part that matters
    ylim(a, steadyRun) {
      const y = a.y,
        n = y.length;
      if (n < 40) return null;
      const late = y.subarray(steadyRun ? n >> 2 : n >> 1);
      let lo = Infinity,
        hi = -Infinity,
        LO = Infinity,
        HI = -Infinity;
      for (const v of late) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      for (const v of y) {
        if (v < LO) LO = v;
        if (v > HI) HI = v;
      }
      const s = Math.max(hi - lo, 0.02 * Math.max(Math.abs(hi), Math.abs(lo)), 1e-12);
      if (HI - LO < 6 * s) return null;
      return [lo - 1.2 * s, hi + 1.6 * s]; // first spikes run off the top; the CSV still has them
    }
    go(id) {
      mem.tab = id;
      this.update();
      const t = document.getElementById('sg-tab-' + id);
      if (t) t.focus();
    }
    tabKey(e, list) {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      const i = list.findIndex(t => t[0] === mem.tab);
      this.go(list[(i + d + list.length) % list.length][0]);
      e.preventDefault();
    }
    options(all, a) {
      const sig = all.map(s => s.id + s.name).join('|') + (a ? a.id : '') + mem.b;
      if (sig === this.optKey) return;
      this.optKey = sig;
      const groups = {};
      for (const s of all) (groups[s.group] = groups[s.group] || []).push(s);
      const opts = skip =>
        Object.keys(groups).map(g =>
          h(
            'optgroup',
            { label: g },
            groups[g].filter(s => s.id !== skip).map(s => h('option', { value: s.id }, s.name)),
          ),
        );
      fill(this.selA, opts());
      if (a) this.selA.value = a.id;
      fill(this.selB, h('option', { value: '' }, 'Nothing'), a ? opts(a.id) : []);
      this.selB.value = all.some(s => s.id === mem.b && a && s.id !== a.id) ? mem.b : '';
      this.selB.disabled = all.length < 2;
    }
    link(id, text) {
      const open = app && (app.select || app.go || app.open);
      return open ? h('button', { class: 'btn main', type: 'button', onclick: () => open.call(app, id) }, text) : null;
    }
    rows(list) {
      return h(
        'div',
        { class: 'sg-table' },
        h(
          'table',
          {},
          h(
            'tbody',
            {},
            list
              .filter(Boolean)
              .map(([k, v, why]) => h('tr', {}, h('th', { scope: 'row' }, k, why && h('span', { class: 'why' }, why)), h('td', { class: 'n' }, v))),
          ),
        ),
      );
    }

    /* ---------- panes ---------- */
    statRows() {
      const { a, st } = this.r,
        u = a.unit ? '\u00a0' + a.unit : '',
        t = a.inTime ? ' s' : ' iterations',
        c = st.cycle;
      return [
        ['Settled?', STATE[st.state.id] || '–', null],
        [
          'Mean',
          pm(st.mean, st.ci) + u,
          isFinite(st.ci) && st.how !== 'constant'
            ? `95% interval, from ${st.how === 'cycles' ? `the scatter between ${st.neff} whole cycles` : 'the number of independent samples'}`
            : null,
        ],
        ['Standard deviation', num(st.sd) + u, 'size of the fluctuations'],
        ['RMS', num(st.rms) + u, 'includes the mean'],
        ['Smallest', num(st.min, 5) + u, `at ${num(st.xmin, 5)}${a.inTime ? ' s' : ''}`],
        ['Largest', num(st.max, 5) + u, `at ${num(st.xmax, 5)}${a.inTime ? ' s' : ''}`],
        c && ['Peak to peak', num(c.pp) + u, 'average over the cycles'],
        c && ['Period', num(c.P) + t, `${num(c.count, 3)} cycles in the window`],
        ['Integral time scale', num(st.scale, 3) + t, 'how long the signal remembers itself'],
        !c && [
          'Independent samples',
          num(st.neff, 3),
          st.neff < 10 ? 'too few for a dependable mean' : `out of ${st.n.toLocaleString('en-US')} recorded`,
        ],
        ['Window', num(st.T, 4) + t, `${st.n.toLocaleString('en-US')} samples${st.even ? '' : ', uneven steps'}`],
      ].filter(Boolean);
    }
    pane_stats() {
      fill(this.pane, this.rows(this.statRows()));
    }
    pane_level() {
      const { a, sr } = this.r,
        u = a.unit ? '\u00a0' + a.unit : '';
      if (!this.tolIn) {
        this.tolIn = h('input', {
          class: 'in',
          id: 'sg-tol',
          inputmode: 'decimal',
          autocomplete: 'off',
          value: mem.tol,
          onchange: () => {
            const v = parseFloat(this.tolIn.value);
            if (v > 0 && v <= 50) mem.tol = v;
            this.tolIn.value = mem.tol;
            this.update();
          },
        });
      }
      const head = h('div', { class: 'sg-opts' }, h('label', { class: 'full' }, 'Close enough, as a percentage', this.tolIn));
      if (sr.id === 'short') return void fill(this.pane, head);
      const rel = v => (tiny(sr) ? num(Math.abs(v) * sr.scale, 2) + u : pct(v));
      const more = sr.more ? roundUp(sr.more) : null;
      fill(
        this.pane,
        head,
        this.rows([
          ['Now', num(sr.now, 5) + u, 'ripple averaged out'],
          sr.id !== 'moving' && ['Heading for', num(sr.end, 5) + u, sr.id === 'closing' ? 'from the way it is flattening out' : null],
          ['Still to go', sr.id === 'moving' ? 'can’t tell yet' : rel(sr.left), null],
          ['Drift per 100 iterations', rel(sr.drift).startsWith('under') ? rel(sr.drift) : (sr.drift < 0 ? '−' : '+') + rel(sr.drift), null],
          ['Ripple', give(rel(sr.swing / sr.scale)), sr.wobble ? `repeats every ${num(sr.wobble.P, 2)} iterations` : 'no regular pattern'],
          [
            'Worth running on?',
            sr.id === 'level' ? 'No' : sr.id === 'wobble' ? 'No, not as it is' : more ? `Yes, about ${num(more, 3)} more` : 'Yes',
            null,
          ],
        ]),
        isCoef(a) &&
          Math.abs(sr.end) < 0.1 &&
          h('p', { class: 'sg-hint' }, 'Values this close to zero are judged against 0.1, so a tolerance of 0.1% means 0.0001.'),
      );
    }
    select(id, value, list, on) {
      return h(
        'select',
        { class: 'in', id, onchange: e => on(e.target.value) },
        list.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t)),
      );
    }
    spectrumNow() {
      const { E, st, L, U } = this.r,
        n = E.y.length;
      if (n < 16) return null;
      const c = st.cycle,
        auto = c && c.r > 0.8 ? 1 : Math.max(1, Math.min(8, Math.floor((n * E.dt) / (60 * (st.scale || E.dt))))),
        K = mem.seg === 'auto' ? auto : +mem.seg,
        key = [this.sig.id, this.sig.unit, n, E.x0, E.dt, mem.window, K].join();
      if (this.specKey !== key) {
        this.specKey = key;
        const S = M.spectrum(E.y, E.dt, { window: mem.window, segments: K, pad: n > 60000 ? 1 : 4 });
        this.spec = { S, K, P: M.peaks(S, E.y, E.dt, { fmax: E.fmax }) };
        this.spec.ci = this.spec.P.length && K === 1 ? M.freqCI(E.y, E.dt, this.spec.P[0].f) : null;
      }
      return { ...this.spec, k: L > 0 && U > 0 ? L / U : 0 };
    }
    pane_spec() {
      const { a, E, L, U } = this.r,
        Q = this.spectrumNow();
      if (!Q) return void fill(this.pane, h('p', { class: 'sg-hint' }, 'A spectrum needs at least 16 samples in the window.'));
      if (!this.pane.firstChild) {
        const set = (k, v) => ((mem[k] = v), this.update()),
          chart = h('div'),
          ref = k =>
            h('input', {
              class: 'in',
              id: 'sg-' + k,
              inputmode: 'decimal',
              autocomplete: 'off',
              value: mem[k],
              onchange: e => set(k, parseFloat(e.target.value) > 0 ? e.target.value : ''),
            });
        this.refL = ref('L');
        this.refU = ref('U');
        this.peakBox = h('div');
        this.specNote = h('p', { class: 'sg-hint' });
        fill(
          this.pane,
          chart,
          this.peakBox,
          this.specNote,
          h(
            'div',
            { class: 'sg-opts' },
            h(
              'label',
              {},
              'Show',
              this.select(
                'sg-qty',
                mem.qty,
                [
                  ['amp', 'Wave height'],
                  ['psd', 'Power density'],
                ],
                v => set('qty', v),
              ),
            ),
            h(
              'label',
              {},
              'Against',
              this.select(
                'sg-xs',
                mem.xs,
                [
                  ['f', 'Frequency'],
                  ['st', 'Strouhal number'],
                ],
                v => set('xs', v),
              ),
            ),
            h(
              'label',
              {},
              'Window shape',
              this.select(
                'sg-window',
                mem.window,
                Object.entries(M.WINDOWS).map(([k, w]) => [k, w.label]),
                v => set('window', v),
              ),
            ),
            h(
              'label',
              {},
              'Averaging',
              this.select(
                'sg-seg',
                mem.seg,
                [
                  ['auto', 'Automatic'],
                  [1, 'None'],
                  [2, '2 pieces'],
                  [4, '4 pieces'],
                  [8, '8 pieces'],
                  [16, '16 pieces'],
                ],
                v => set('seg', v),
              ),
            ),
            h(
              'label',
              {},
              'Scales',
              this.select(
                'sg-log',
                (mem.logx ? 'x' : '') + (mem.logy ? 'y' : ''),
                [
                  ['', 'Linear'],
                  ['y', 'Log height'],
                  ['xy', 'Log both'],
                ],
                v => ((mem.logx = v.includes('x')), (mem.logy = v.includes('y')), this.update()),
              ),
            ),
            h('label', {}, 'Reference length (m)', this.refL),
            h('label', {}, 'Reference speed (m/s)', this.refU),
          ),
        );
        this.charts.spec = new Chart(chart, { surface: this.surface(), height: w => Math.max(178, Math.min(300, Math.round(w * 0.5))) });
      }
      this.refL.placeholder = L ? num(L) : 'not set';
      this.refU.placeholder = U ? num(U) : 'not set';
      const { S, P, K, ci, k } = Q,
        useSt = mem.xs === 'st' && k > 0,
        q = useSt ? k : 1,
        val = mem.qty === 'psd' ? S.psd : S.amp,
        // show up to where nearly all of the power lies, and always the peaks
        total = S.psd.reduce((s, v) => s + v, 0);
      let c = 0,
        i = 1;
      while (i < S.psd.length - 1 && c < 0.995 * total) c += S.psd[i++];
      const far = Math.min(E.fmax, Math.max(1.3 * S.f[i], P.length ? 1.35 * Math.max(...P.map(p => p.f)) : 0, 12 * S.bin)),
        m = Math.min(S.f.length, Math.ceil(far / S.df) + 1),
        X = Float64Array.from(S.f.subarray(0, m), v => v * q),
        Y = val.subarray(0, m),
        u = a.unit || '',
        yl =
          mem.qty === 'psd'
            ? `Power density (${u ? (u.includes('/') || u.includes('·') ? '(' + u + ')' : u) + '²' : 'squared'} per Hz)`
            : `Wave height${u ? ' (' + u + ')' : ''}`,
        at = f => val[Math.min(m - 1, Math.round(f / S.df))];
      this.charts.spec.set({
        series: [{ name: mem.qty === 'psd' ? 'power density' : 'wave height', unit: mem.qty === 'psd' ? '' : u, x: X, y: Y }],
        x: {
          label: useSt ? 'Strouhal number' : 'Frequency (Hz)',
          log: mem.logx,
          lim: [mem.logx ? S.bin * q * 0.8 : 0, far * q],
          tip: v => (useSt ? `Strouhal number ${num(v, 4)}` : `${num(v, 4)} Hz, period ${num(1 / v, 4)} s`),
        },
        y: { label: yl, log: mem.logy, zero: true, decades: 8 },
        top: true,
        marks: P.slice(0, 3).map(p => ({ x: p.f * q, at: at(p.f), label: num(p.f * q, 3) + (useSt ? '' : ' Hz') })),
        label: P.length ? `Spectrum. Main peak at ${num(P[0].f)} hertz.` : 'Spectrum without a clear peak.',
      });
      fill(
        this.peakBox,
        P.length
          ? h(
              'div',
              { class: 'sg-table' },
              h(
                'table',
                {},
                h(
                  'thead',
                  {},
                  h(
                    'tr',
                    {},
                    h('th', {}, 'Peak'),
                    h('th', { class: 'n' }, 'Frequency, period'),
                    k > 0 && h('th', { class: 'n' }, 'Strouhal'),
                    h('th', { class: 'n' }, 'Height'),
                  ),
                ),
                h(
                  'tbody',
                  {},
                  P.map((p, i) =>
                    h(
                      'tr',
                      {},
                      h('td', {}, p.note ? p.note[0].toUpperCase() + p.note.slice(1) : String(i + 1)),
                      h(
                        'td',
                        { class: 'n' },
                        num(p.f) + ' Hz',
                        h('small', {}, (i === 0 && ci > 0 && ci < 0.2 * p.f ? `± ${num(ci, 2)}, ` : '') + num(1 / p.f) + ' s'),
                      ),
                      k > 0 && h('td', { class: 'n' }, num(p.f * k, 3)),
                      h('td', { class: 'n' }, num(p.amp, 3) + (u ? ' ' + u : '')),
                    ),
                  ),
                ),
              ),
            )
          : h('p', { class: 'sg-hint' }, 'No peak stands clear of the background here, so nothing suggests a regular beat.'),
      );
      const drag = a.dir === 'drag' || /drag/i.test(a.name);
      this.specNote.textContent =
        `Peaks closer together than ${num(S.bin * (M.WINDOWS[mem.window].a.length > 1 ? 2 : 1), 2)} Hz can’t be told apart, and nothing above ${num(E.fmax, 3)} Hz can be seen with these time steps.` +
        (K > 1 ? ` Averaged over ${K} overlapping pieces.` : '') +
        (k > 0
          ? ` Strouhal numbers use a length of ${num(L)} m and a speed of ${num(U)} m/s.`
          : ' Set a reference length and speed to get Strouhal numbers.') +
        (drag && P.length ? ' Behind a symmetric body, drag beats twice for each shedding cycle; use the lift for the shedding frequency.' : '');
    }
    pane_cycle() {
      const { a, W, st } = this.r,
        c = st.cycle,
        u = a.unit ? '\u00a0' + a.unit : '';
      if (!c) {
        this.dropChart('cycle');
        return void fill(
          this.pane,
          h(
            'p',
            { class: 'sg-hint' },
            st.state.id === 'constant'
              ? 'The signal is constant, so there is no cycle to average.'
              : 'No repeating cycle covers at least three periods of this window. Run longer, or look at the spectrum.',
          ),
        );
      }
      if (!this.charts.cycle) {
        const chart = h('div');
        this.cycBox = h('div');
        fill(
          this.pane,
          h(
            'p',
            { class: 'sg-hint' },
            'Every cycle laid on top of the others: the line is their average, the band one standard deviation either side.',
          ),
          chart,
          this.cycBox,
        );
        this.charts.cycle = new Chart(chart, { surface: this.surface(), height: w => Math.max(170, Math.min(280, Math.round(w * 0.46))) });
      }
      const p = M.phaseAverage(W.x, W.y, c.f),
        X = Float64Array.from([...p.phase, p.phase[0] + 1]),
        Y = Float64Array.from([...p.mean, p.mean[0]]),
        sd = [...p.sd, p.sd[0]],
        spread = Math.sqrt(c.rms.reduce((s, v) => s + (v - meanOf(c.rms)) ** 2, 0) / c.rms.length) / meanOf(c.rms);
      this.charts.cycle.set({
        series: [{ name: 'average', unit: a.unit, x: X, y: Y }],
        band: { x: X, lo: Y.map((v, i) => v - sd[i]), hi: Y.map((v, i) => v + sd[i]) },
        x: { label: 'Part of the cycle', lim: [0, 1], tip: v => `${num(100 * (v % 1), 3)}% through the cycle` },
        y: { label: a.name + (a.unit ? ` (${a.unit})` : '') },
        marks: [{ y: st.mean }],
        label: `Average cycle of ${a.name}, swinging by ${num(p.swing)}.`,
      });
      this.phaseNow = p;
      fill(
        this.cycBox,
        this.rows([
          ['Period', num(c.P) + ' s', `${c.K} whole cycles averaged`],
          ['Swing of the average cycle', num(p.swing) + u, null],
          [
            'Variation it explains',
            num(100 * p.share, 3) + '%',
            p.share > 0.97 ? 'the signal is almost purely periodic' : 'the rest changes from cycle to cycle',
          ],
          ['Strength, cycle to cycle', give(pct(spread)), 'one standard deviation'],
        ]),
      );
    }
    dropChart(k) {
      if (this.charts[k]) {
        this.charts[k].destroy();
        delete this.charts[k];
      }
    }
    pane_pair() {
      const { a, b, W, st } = this.r;
      if (!b) return;
      const B = M.cut(b.x, b.y, W.x[0], W.x[W.x.length - 1]),
        c = a.inTime === b.inTime && B.x.length > 15 ? M.compare(W.x, W.y, B.x, B.y) : null;
      if (!c) {
        this.dropChart('pair');
        return void fill(
          this.pane,
          h(
            'p',
            { class: 'sg-hint' },
            a.inTime !== b.inTime
              ? 'One of these is recorded in time and the other by iteration, so they can’t be compared.'
              : 'These two don’t overlap enough in this window, or neither of them oscillates.',
          ),
        );
      }
      if (!this.charts.pair) {
        const chart = h('div');
        this.pairBox = h('div');
        fill(this.pane, chart, this.pairBox);
        this.charts.pair = new Chart(chart, { surface: this.surface(), height: w => Math.max(170, Math.min(280, Math.round(w * 0.46))) });
      }
      // the last few cycles, each signal measured from its mean in units of its own spread, so one scale serves both
      const from = Math.max(W.x[0], W.x[W.x.length - 1] - 6 / c.f),
        norm = (x, y) => {
          const m = meanOf(y),
            s = Math.sqrt(varOf(y, m)) || 1,
            q = M.cut(x, y, from, x[x.length - 1]);
          return { x: q.x, y: Float64Array.from(q.y, v => (v - m) / s) };
        },
        na = norm(W.x, W.y),
        nb = norm(B.x, B.y),
        lead = Math.abs(c.phase) < 4 ? 'move together' : Math.abs(Math.abs(c.phase) - 180) < 4 ? 'move in opposite directions' : null,
        t = a.inTime ? ' s' : ' iterations';
      this.charts.pair.set({
        series: [
          { name: a.name, slot: 0, ...na },
          { name: b.name, slot: 1, ...nb },
        ],
        x: { label: a.inTime ? 'Time (s)' : 'Iteration' },
        y: { label: 'Standard deviations from the mean' },
        label: `${a.name} and ${b.name} over the last cycles`,
      });
      fill(
        this.pairBox,
        this.rows([
          [
            'At the main frequency',
            num(c.f) + (a.inTime ? ' Hz' : ' per iteration'),
            lead ? `they ${lead}` : `${c.phase > 0 ? b.name : a.name} comes later`,
          ],
          [
            'Shift',
            (lead && Math.abs(c.phase) < 4 ? num(Math.abs(c.phase), 2) : num(Math.abs(c.phase), 3)) +
              '°' +
              (c.err ? ' ± ' + num(c.err, 2) + '°' : ''),
            `${num(Math.abs(c.lag), 3)}${t}, or ${num(Math.abs(c.phase) / 3.6, 2)}% of a cycle`,
          ],
          ['Wave height, second to first', num(c.ratio, 3), null],
          c.coherence !== null && [
            'Coherence',
            num(c.coherence, 3),
            c.coherence > 0.8 ? 'near 1: they beat together' : c.coherence < 0.5 ? 'near 0: probably unrelated' : 'loosely related',
          ],
          ['Correlation, no shift', num(c.corr, 3), null],
        ]),
      );
    }

    /* ---------- data from elsewhere ---------- */
    toggleLoad(open = this.load.hidden) {
      this.load.hidden = !open;
      this.loadBtn.setAttribute('aria-expanded', String(open));
      if (!open) return;
      const ta = h('textarea', {
          class: 'in',
          id: 'sg-text',
          rows: '6',
          spellcheck: 'false',
          placeholder: 'time, lift\n0.00, 0.012\n0.05, 0.019',
          oninput: () => this.preview(ta.value),
        }),
        file = h('input', {
          type: 'file',
          id: 'sg-file',
          accept: '.csv,.txt,.dat,.tsv,text/plain,text/csv',
          onchange: async () => {
            const f = file.files[0];
            if (!f) return;
            if (f.size > 40e6) return void fill(this.read, h('p', { class: 'bad' }, 'That file is over 40 MB. Thin the data out first.'));
            this.fileName = f.name;
            this.preview(await f.text());
          },
        });
      this.fileName = '';
      this.read = h('div', { 'aria-live': 'polite' });
      fill(
        this.load,
        h('label', { for: 'sg-text' }, 'Columns of numbers, with or without names on top'),
        ta,
        h('p', { class: 'sg-hint' }, 'or choose a file: ', file),
        this.read,
        h(
          'div',
          { class: 'btns' },
          (this.useBtn = h('button', { class: 'btn main', type: 'button', disabled: true, onclick: () => this.use && this.use() }, 'Analyse this')),
          h('button', { class: 'btn', type: 'button', onclick: () => (this.toggleLoad(false), this.loadBtn.focus()) }, 'Cancel'),
        ),
      );
      ta.focus();
    }
    preview(text) {
      this.use = null;
      this.useBtn.disabled = true;
      if (!text.trim()) return void this.read.replaceChildren();
      let t;
      try {
        t = M.parseTable(text);
      } catch (e) {
        return void fill(this.read, h('p', { class: 'bad' }, e.message));
      }
      let x = t.x,
        kind = t.x >= 0 && /iter/i.test(t.cols[t.x].name) ? 'iter' : 'time';
      this.useBtn.disabled = false;
      this.use = () => {
        mem.tables.push({
          name: this.fileName || (mem.tables.length ? `Pasted data ${mem.tables.length + 1}` : 'Pasted data'),
          cols: t.cols,
          x,
          inTime: kind === 'time',
        });
        const i = mem.tables.length - 1,
          j = t.cols.findIndex((_, q) => q !== x);
        Object.assign(mem, { own: true, a: `data:${i}:${j}`, b: '', auto: true, win: null, tab: null });
        this.toggleLoad(false);
        this.update();
        this.selA.focus();
        if (app && app.log) app.log(`Signals: read ${t.rows.toLocaleString('en-US')} rows from ${mem.tables[i].name}.`);
      };
      fill(
        this.read,
        h(
          'p',
          { class: 'sg-hint' },
          `${t.rows.toLocaleString('en-US')} rows, ${many(t.cols.length, 'column')}${t.skipped ? `, ${many(t.skipped, 'line')} skipped because they weren’t numbers` : ''}.`,
        ),
        h(
          'div',
          { class: 'sg-opts' },
          h(
            'label',
            {},
            'Time or iteration is in',
            this.select('sg-xcol', x, [[-1, 'No column, just count'], ...t.cols.map((c, i) => [i, c.name])], v => (x = +v)),
          ),
          h(
            'label',
            {},
            'It is measured in',
            this.select(
              'sg-xkind',
              kind,
              [
                ['time', 'Seconds'],
                ['iter', 'Iterations'],
              ],
              v => (kind = v),
            ),
          ),
        ),
      );
    }
    sample() {
      // a made-up wake signal: an oscillation that grows out of rest, with a little noise
      let q = 7;
      const r = () => ((q = (q * 16807) % 2147483647), q / 2147483647 - 0.5),
        t = [],
        cl = [],
        cd = [];
      for (let i = 0; i < 2400; i++) {
        const s = i * 0.05,
          g = 1 / (1 + Math.exp(-(s - 38) / 4)),
          w = TAU * 0.165 * s;
        t.push(s);
        cl.push(0.33 * g * Math.sin(w) + 0.004 * r());
        cd.push(1.12 + 1.4 * Math.exp(-s / 3) + 0.23 * g + 0.009 * g * Math.sin(2 * w + 0.6) + 0.002 * r());
      }
      mem.tables.push({
        name: 'Made-up example',
        x: 0,
        inTime: true,
        cols: [
          { name: 'Time', data: Float64Array.from(t) },
          { name: 'Lift coefficient (made up)', data: Float64Array.from(cl) },
          { name: 'Drag coefficient (made up)', data: Float64Array.from(cd) },
        ],
      });
      mem.own = true;
      mem.a = `data:${mem.tables.length - 1}:1`;
      mem.auto = true;
      mem.win = null;
      this.update();
    }

    /* ---------- out ---------- */
    csv(what) {
      const { a, b, W, E, st, sr, L, U } = this.r,
        x = a.inTime ? 'Time (s)' : 'Iteration',
        col = s => s.name + (s.unit ? ` (${s.unit})` : '');
      if (what === 'signal') {
        const same = b && b.x.length === a.x.length;
        return [
          [x, col(a), ...(same ? [col(b)] : []), 'In the window'],
          ...Array.from(a.x, (v, i) => [v, a.y[i], ...(same ? [b.y[i]] : []), v >= this.r.win[0] && v <= this.r.win[1] ? 1 : 0]),
        ];
      }
      if (what === 'spectrum') {
        const Q = this.spectrumNow();
        if (!Q) return null;
        const { S, k } = Q;
        return [
          [
            'Frequency (Hz)',
            ...(k ? ['Strouhal number'] : []),
            'Wave height' + (a.unit ? ` (${a.unit})` : ''),
            'Power density (squared units per Hz)',
          ],
          ...Array.from(S.f, (f, i) => [f, ...(k ? [f * k] : []), S.amp[i], S.psd[i]]).filter(r => r[0] <= E.fmax * 1.0001),
        ];
      }
      const out = [
        ['Quantity', 'Value', 'Unit'],
        ['Signal', a.name, a.unit],
        ['Finding', this.text, ''],
        ['Window start', W.x[0], a.inTime ? 's' : 'iterations'],
        ['Window end', W.x[W.x.length - 1], a.inTime ? 's' : 'iterations'],
        ['Samples', st.n, ''],
        ['Mean', st.mean, a.unit],
        ['95% interval of the mean, half width', st.ci, a.unit],
        ['Independent samples or whole cycles', st.neff, ''],
        ['Standard deviation', st.sd, a.unit],
        ['RMS', st.rms, a.unit],
        ['Smallest', st.min, a.unit],
        ['Largest', st.max, a.unit],
        ['Integral time scale', st.scale, a.inTime ? 's' : 'iterations'],
        ['Settled', STATE[st.state.id], ''],
      ];
      if (st.cycle)
        out.push(
          ['Period', st.cycle.P, a.inTime ? 's' : 'iterations'],
          ['Frequency', st.cycle.f, a.inTime ? 'Hz' : 'per iteration'],
          ['Peak to peak, average', st.cycle.pp, a.unit],
        );
      if (sr && sr.end !== undefined)
        out.push(
          ['Heading for', sr.end, a.unit],
          ['Still to go, relative', sr.left, ''],
          ['Drift per 100 iterations, relative', sr.drift, ''],
          ['Iterations still needed', sr.more || 0, ''],
        );
      if (!sr) {
        const Q = this.spectrumNow();
        if (Q)
          for (const p of Q.P)
            out.push(
              [`Peak${p.note ? ', ' + p.note : ''}: frequency`, p.f, 'Hz'],
              [`Peak${p.note ? ', ' + p.note : ''}: wave height`, p.amp, a.unit],
              ...(Q.k ? [[`Peak${p.note ? ', ' + p.note : ''}: Strouhal number`, p.f * Q.k, '']] : []),
            );
        out.push(['Reference length', L, 'm'], ['Reference speed', U, 'm/s']);
      }
      if (this.phaseNow && mem.tab === 'cycle')
        this.phaseNow.phase.forEach((p, i) => out.push([`Average cycle at ${num(100 * p, 3)}%`, this.phaseNow.mean[i], a.unit]));
      return out;
    }
    async save(what) {
      const rows = this.csv(what);
      if (!rows) return void (this.said.textContent = 'There isn’t enough data in the window for that.');
      const text = M.toCSV(rows),
        name =
          [app && (app.name || app.caseName), this.r.a.name, what]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .replace(/[^\p{L}\d]+/gu, '-')
            .replace(/^-|-$/g, '') + '.csv';
      let ok = false;
      try {
        ok = !!(app && app.save) && (await app.save(name, text, 'text/csv')) !== false;
      } catch (e) {
        ok = false;
      }
      if (ok) return void (this.said.textContent = 'Saved as ' + name);
      this.said.textContent = (await this.clip(text))
        ? 'Saving wasn’t possible, so it was copied instead. Paste it into a spreadsheet.'
        : 'Saving and copying were both refused here.';
    }
    async copy() {
      this.said.textContent = (await this.clip(this.text)) ? 'Copied' : 'Copying was refused here.';
    }
    async clip(t) {
      try {
        if (app && app.copy) return (await app.copy(t)) !== false;
        await navigator.clipboard.writeText(t);
        return true;
      } catch (e) {
        return false;
      }
    }
  }

  (MR.pageExt = MR.pageExt || []).push({
    id: 'signals',
    panel: { group: 'results', title: 'Signals', alias: ['spectrum', 'FFT', 'statistics', 'time average', 'Strouhal number'], wide: true },
    start: listen, // called once by the app, if it offers that, so nothing recorded is missed
    status: () => (mem.last ? mem.last.text : ''),
    mount(el, a) {
      listen(a);
      app = a;
      if (view) view.destroy();
      view = new View(el);
    },
    unmount() {
      if (view) view.destroy();
      view = null;
    },
  });
  const T = (term, alias) => ({ term, go: 'ext:signals', alias: alias.split('|') });
  (MR.schemaExt = MR.schemaExt || []).push({
    search: [
      T('Spectrum', 'FFT|fourier|fast fourier transform|frequency content|spectral analysis'),
      T('Power spectral density', 'PSD|power spectrum|energy spectrum|Welch|periodogram'),
      T('Strouhal number', 'strouhal|shedding frequency|vortex shedding frequency|reduced frequency|St'),
      T('Dominant frequency', 'main frequency|peak frequency|natural frequency|hertz|Hz|period'),
      T('Window function', 'Hann|Hanning|Hamming|Blackman|flat top|leakage|windowing'),
      T('Statistics of a monitor', 'mean|average|RMS|standard deviation|min max|fluctuation|time statistics'),
      T('Time average', 'time-averaged|averaging window|data sampling|sampling for time statistics|mean value'),
      T('Confidence interval', 'uncertainty|error bar|statistical error|95%|standard error|effective samples'),
      T('Integral time scale', 'autocorrelation|correlation time|decorrelation|independent samples'),
      T('End of the start-up', 'initial transient|flow-through|discard transient|statistically steady|burn-in|MSER'),
      T('Convergence of forces', 'has the drag converged|force convergence|levelled off|lift converged|monitor convergence|drift|asymptote'),
      T('Limit cycle', 'oscillating residuals|oscillating forces|ripple|unsteady steady run|wobble'),
      T('Phase average', 'phase averaging|average cycle|ensemble average|phase-locked'),
      T('Phase shift between signals', 'cross spectrum|coherence|time lag|lead lag|cross-correlation'),
      T('Harmonics', 'second harmonic|overtone|multiples of the main frequency'),
      T('Analyse outside data', 'paste data|load csv|experiment signal|import signal|pressure trace'),
    ],
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
