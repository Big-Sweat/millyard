/* Rillwork flow solver: cell-centred finite volume on arbitrary polyhedra.
   Collocated variables, Rhie-Chow face fluxes, SIMPLE / SIMPLEC / PISO pressure coupling, algebraic multigrid. */
(function (G) {
  'use strict';
  const MR = (G.MR = G.MR || {});
  const RU = 8314.462,
    KAPPA = 0.4187,
    E_WALL = 9.793,
    CMU = 0.09;

  /* ---------- expressions: x, y, z, t, fields, functions, comparisons, a ? b : c ---------- */
  const FN = {
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    asin: Math.asin,
    acos: Math.acos,
    atan: Math.atan,
    atan2: Math.atan2,
    sinh: Math.sinh,
    cosh: Math.cosh,
    tanh: Math.tanh,
    exp: Math.exp,
    log: Math.log,
    log10: Math.log10,
    sqrt: Math.sqrt,
    abs: Math.abs,
    min: Math.min,
    max: Math.max,
    pow: Math.pow,
    floor: Math.floor,
    step: v => (v >= 0 ? 1 : 0),
    if: (c, a, b) => (c ? a : b),
  };
  MR.expr = function (src) {
    if (typeof src === 'number') return Object.assign(() => src, { constant: true, value: src });
    const s = String(src).trim();
    if (s !== '' && isFinite(+s)) {
      const v = +s;
      return Object.assign(() => v, { constant: true, value: v });
    }
    const tk = s.match(/\d*\.?\d+(?:[eE][-+]?\d+)?|[A-Za-z_]\w*|<=|>=|==|!=|&&|\|\||\*\*|[-+*/^()<>?:,!%]/g) || [];
    let i = 0;
    if (!s || tk.join('') !== s.replace(/\s+/g, '')) throw Error('Cannot read the expression "' + s + '".');
    const eat = t => tk[i] === t && ++i,
      need = t => {
        if (!eat(t)) throw Error('Expected "' + t + '" in "' + s + '".');
      };
    const bin = (next, ops) => () => {
      let a = next();
      while (Object.prototype.hasOwnProperty.call(ops, tk[i])) {
        const o = ops[tk[i++]],
          l = a,
          r = next();
        a = e => o(l(e), r(e));
      }
      return a;
    };
    const prim = () => {
      const t = tk[i++];
      if (t === undefined) throw Error('The expression "' + s + '" ends early.');
      if (t === '(') {
        const a = tern();
        need(')');
        return a;
      }
      if (/^[\d.]/.test(t)) {
        const v = +t;
        return () => v;
      }
      if (/^[A-Za-z_]/.test(t)) {
        if (eat('(')) {
          const f = Object.prototype.hasOwnProperty.call(FN, t) && FN[t];
          if (!f) throw Error('Unknown function "' + t + '".');
          const a = [];
          if (!eat(')')) {
            do a.push(tern());
            while (eat(','));
            need(')');
          }
          return e => f(...a.map(q => q(e)));
        }
        if (/^pi$/i.test(t)) return () => Math.PI;
        return e => {
          const v = e[t];
          if (v === undefined) throw Error('Unknown name "' + t + '".');
          return v;
        };
      }
      throw Error('Unexpected "' + t + '" in "' + s + '".');
    };
    const un = () => {
      if (eat('-')) {
        const a = un();
        return e => -a(e);
      }
      if (eat('+')) return un();
      if (eat('!')) {
        const a = un();
        return e => (a(e) ? 0 : 1);
      }
      const b = prim();
      if (tk[i] === '^' || tk[i] === '**') {
        i++;
        const p = un();
        return e => Math.pow(b(e), p(e));
      }
      return b;
    };
    const mul = bin(un, { '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b }),
      add = bin(mul, { '+': (a, b) => a + b, '-': (a, b) => a - b });
    const CMP = {
        '<': (a, b) => (a < b ? 1 : 0),
        '>': (a, b) => (a > b ? 1 : 0),
        '<=': (a, b) => (a <= b ? 1 : 0),
        '>=': (a, b) => (a >= b ? 1 : 0),
        '==': (a, b) => (a === b ? 1 : 0),
        '!=': (a, b) => (a !== b ? 1 : 0),
      },
      isCmp = () => Object.prototype.hasOwnProperty.call(CMP, tk[i]);
    const cmp = () => {
      const a = add();
      if (!isCmp()) return a;
      const o = CMP[tk[i++]],
        b = add();
      if (isCmp()) throw Error('Write "' + s + '" as two comparisons joined by &&, for example 0.2 < x && x < 0.5.');
      return e => o(a(e), b(e));
    };
    const and = bin(cmp, { '&&': (a, b) => (a && b ? 1 : 0) }),
      or = bin(and, { '||': (a, b) => (a || b ? 1 : 0) });
    const tern = () => {
      const c = or();
      if (eat('?')) {
        const a = tern();
        need(':');
        const b = tern();
        return e => (c(e) ? a(e) : b(e));
      }
      return c;
    };
    const r = tern();
    if (i < tk.length) throw Error('Unexpected "' + tk[i] + '" in "' + s + '".');
    return r;
  };

  /* The SST model's own solution next to a smooth wall (constant shear), in wall units, at y+ = 0.2 * 1.25^j. Taking the first cell's shear, omega and
     production of k from here makes the friction nearly independent of where that cell sits: within about 5% from y+ 0.5 to 250, where a switch at
     y+ 11 swings from 14% low to 19% high and never settles. Made with a separate one-dimensional solver on a very fine mesh. */
  const SSTW = (() => {
    const U = [
        0.1993, 0.2491, 0.3114, 0.3892, 0.4865, 0.6081, 0.7602, 0.9502, 1.188, 1.485, 1.856, 2.319, 2.895, 3.606, 4.466, 5.458, 6.528, 7.606, 8.644,
        9.628, 10.54, 11.38, 12.17, 12.92, 13.63, 14.3, 14.96, 15.6, 16.21, 16.82, 17.42, 18, 18.58, 19.16, 19.73, 20.29, 20.85, 21.41, 21.97, 22.53,
        23.08, 23.64, 24.19, 24.74,
      ],
      W = [
        2000, 1280, 819.2, 524.3, 335.6, 214.8, 137.5, 88.01, 56.37, 36.14, 23.23, 15.01, 9.804, 6.534, 4.492, 3.201, 2.344, 1.741, 1.299, 0.9694,
        0.7238, 0.5436, 0.4112, 0.3133, 0.2403, 0.1855, 0.1439, 0.1122, 0.08785, 0.06901, 0.05438, 0.04296, 0.03401, 0.02697, 0.02142, 0.01704,
        0.01357, 0.01081, 0.008622, 0.006881, 0.005495, 0.00439, 0.003509, 0.002806,
      ],
      P = [
        8.98e-9, 2.87e-8, 9.191e-8, 2.945e-7, 9.445e-7, 3.03e-6, 9.721e-6, 3.119e-5, 1e-4, 3.201e-4, 0.00102, 0.003216, 0.009864, 0.02839, 0.07141,
        0.1426, 0.2134, 0.2468, 0.2404, 0.2116, 0.1744, 0.1393, 0.1101, 0.08644, 0.06771, 0.05304, 0.04161, 0.0327, 0.02575, 0.02032, 0.01607,
        0.01273, 0.01009, 0.008018, 0.006376, 0.005075, 0.004043, 0.003223, 0.00257, 0.002051, 0.001637, 0.001307, 0.001044, 8.339e-4,
      ],
      n = U.length,
      L0 = Math.log(0.2),
      H = Math.log(1.25),
      ln = a => Float64Array.from(a, Math.log),
      LU = ln(U),
      LW = ln(W),
      LP = ln(P),
      LR = LU.map((v, j) => v + L0 + j * H), // log of y+ U+
      at = (A, y, lo, hi) => {
        const x = (Math.log(y) - L0) / H;
        if (x <= 0) return Math.exp(A[0] + lo * x * H);
        if (x >= n - 1) return Math.exp(A[n - 1] + hi * (x - n + 1) * H);
        const j = x | 0;
        return Math.exp(A[j] + (x - j) * (A[j + 1] - A[j]));
      };
    return {
      u: y => (y < 0.2 ? y : at(LU, y, 1, 0.1)),
      w: y => at(LW, y, -2, -1),
      p: y => at(LP, y, 4, -1),
      // y+ from the cell Reynolds number U y / nu = y+ U+
      y(R) {
        if (R <= Math.exp(LR[0])) return Math.sqrt(R);
        const x = Math.log(R);
        let a = 0,
          b = n - 1;
        if (x >= LR[b]) return Math.exp(L0 + b * H + (x - LR[b]) / 1.1);
        while (b - a > 1) {
          const m = (a + b) >> 1;
          LR[m] <= x ? (a = m) : (b = m);
        }
        return Math.exp(L0 + (a + (x - LR[a]) / (LR[b] - LR[a])) * H);
      },
    };
  })();
  const EDGE = ['pb', 'ub', 'vb', 'wb', 'Tb', 'kb', 'eb', 'ntb', 'sb', 'rhob', 'mw', 'utau', 'yp', 'gamb'];
  const PACE = +(typeof process !== 'undefined' && process.env.PACE) || 2,
    PFLOOR = +(typeof process !== 'undefined' && process.env.PFLOOR) || 0.03,
    PTURN = +(typeof process !== 'undefined' && process.env.PTURN) || 0.05;
  /* ---------- algebraic multigrid ---------- */
  class AMG {
    constructor(n, ia, ja) {
      this.L = [{ n, ia, ja, a: null, d: null }];
    }
    pair(n, ia, ja, a) {
      const agg = new Int32Array(n).fill(-1);
      let nc = 0;
      for (let i = 0; i < n; i++) {
        if (agg[i] >= 0) continue;
        let b = -1,
          m = 0,
          b2 = -1,
          m2 = 0;
        for (let k = ia[i]; k < ia[i + 1]; k++) {
          const v = -a[k],
            j = ja[k];
          if (j === i) continue; // a periodic pair one cell wide: the cell is its own neighbour
          if (agg[j] < 0) {
            if (v > m) {
              m = v;
              b = j;
            }
          } else if (v > m2) {
            m2 = v;
            b2 = j;
          }
        }
        if (b >= 0 && m >= 0.25 * m2) agg[i] = agg[b] = nc++;
        else if (b2 >= 0) agg[i] = agg[b2];
        else if (b >= 0) agg[i] = agg[b] = nc++;
        else agg[i] = nc++;
      }
      return [agg, nc];
    }
    coarse(n, ia, ja, a, d, agg, nc) {
      // Galerkin sum with a reusable map
      const cnt = new Int32Array(nc + 1);
      for (let i = 0; i < n; i++) cnt[agg[i] + 1]++;
      for (let i = 0; i < nc; i++) cnt[i + 1] += cnt[i];
      const mem = new Int32Array(n),
        pos = cnt.slice();
      for (let i = 0; i < n; i++) mem[pos[agg[i]]++] = i;
      const cia = new Int32Array(nc + 1),
        cja = new Int32Array(ja.length),
        map = new Int32Array(ja.length),
        mark = new Int32Array(nc).fill(-1);
      let q = 0;
      for (let c = 0; c < nc; c++) {
        const st = q;
        for (let m = cnt[c]; m < cnt[c + 1]; m++) {
          const i = mem[m];
          for (let k = ia[i]; k < ia[i + 1]; k++) {
            const e = agg[ja[k]];
            if (e === c) map[k] = -1;
            else {
              if (mark[e] < st) {
                mark[e] = q;
                cja[q++] = e;
              }
              map[k] = mark[e];
            }
          }
        }
        cia[c + 1] = q;
      }
      const lv = { n: nc, ia: cia, ja: cja.slice(0, q), a: new Float64Array(q), d: new Float64Array(nc) };
      this.fill(n, ia, a, d, agg, map, lv);
      return [lv, map];
    }
    fill(n, ia, a, d, agg, map, c) {
      c.a.fill(0);
      c.d.fill(0);
      for (let i = 0; i < n; i++) {
        const I = agg[i];
        c.d[I] += d[i];
        for (let k = ia[i]; k < ia[i + 1]; k++) {
          const m = map[k];
          if (m < 0) c.d[I] += a[k];
          else c.a[m] += a[k];
        }
      }
    }
    setup(a, d, rebuild) {
      const L = this.L;
      L[0].a = a;
      L[0].d = d;
      if (!rebuild && this.ready) {
        for (let l = 0; l + 1 < L.length; l++) this.fill(L[l].n, L[l].ia, L[l].a, L[l].d, L[l].agg, L[l].map, L[l + 1]);
        return;
      }
      L.length = 1;
      for (let l = 0; l < 14 && L[l].n > 24; l++) {
        const f = L[l],
          [g1, n1] = this.pair(f.n, f.ia, f.ja, f.a),
          [m1] = this.coarse(f.n, f.ia, f.ja, f.a, f.d, g1, n1),
          [g2, n2] = this.pair(n1, m1.ia, m1.ja, m1.a);
        if (n2 > 0.9 * f.n) break;
        const agg = new Int32Array(f.n);
        for (let i = 0; i < f.n; i++) agg[i] = g2[g1[i]];
        const [c, map] = this.coarse(f.n, f.ia, f.ja, f.a, f.d, agg, n2);
        f.agg = agg;
        f.map = map;
        L.push(c);
      }
      for (const v of L) {
        v.x = new Float64Array(v.n);
        v.b = new Float64Array(v.n);
        v.r = new Float64Array(v.n);
        v.q = new Float64Array(v.n);
      }
      this.ready = true;
    }
    static gs(L, x, b, fwd) {
      const { n, ia, ja, a, d } = L;
      if (fwd)
        for (let i = 0; i < n; i++) {
          let s = b[i];
          for (let k = ia[i]; k < ia[i + 1]; k++) s -= a[k] * x[ja[k]];
          x[i] = s / d[i];
        }
      else
        for (let i = n - 1; i >= 0; i--) {
          let s = b[i];
          for (let k = ia[i]; k < ia[i + 1]; k++) s -= a[k] * x[ja[k]];
          x[i] = s / d[i];
        }
    }
    static mul(L, x, y) {
      const { n, ia, ja, a, d } = L;
      for (let i = 0; i < n; i++) {
        let s = d[i] * x[i];
        for (let k = ia[i]; k < ia[i + 1]; k++) s += a[k] * x[ja[k]];
        y[i] = s;
      }
    }
    cycle(l, x, b) {
      const f = this.L[l];
      x.fill(0);
      if (l === this.L.length - 1) {
        for (let k = 0; k < 12; k++) {
          AMG.gs(f, x, b, true);
          AMG.gs(f, x, b, false);
        }
        return;
      }
      AMG.gs(f, x, b, true);
      AMG.gs(f, x, b, false);
      const c = this.L[l + 1],
        r = f.r;
      AMG.mul(f, x, r);
      c.b.fill(0);
      for (let i = 0; i < f.n; i++) c.b[f.agg[i]] += b[i] - r[i];
      this.cycle(l + 1, c.x, c.b);
      AMG.mul(c, c.x, c.q);
      let nu = 0,
        de = 0;
      for (let i = 0; i < c.n; i++) {
        nu += c.x[i] * c.b[i];
        de += c.x[i] * c.q[i];
      }
      const w = de > 0 && nu > 0 ? Math.min(3, nu / de) : 1;
      for (let i = 0; i < f.n; i++) x[i] += w * c.x[f.agg[i]];
      AMG.gs(f, x, b, true);
      AMG.gs(f, x, b, false);
    }
    solve(x, b, tol, maxIt, sym) {
      const f = this.L[0],
        n = f.n,
        W = this.w || (this.w = Array.from({ length: 8 }, () => new Float64Array(n))),
        [r, z, p, q, r0, s, t, y] = W,
        dot = (a, c) => {
          let v = 0;
          for (let i = 0; i < n; i++) v += a[i] * c[i];
          return v;
        };
      AMG.mul(f, x, q);
      for (let i = 0; i < n; i++) r[i] = b[i] - q[i];
      const n0 = Math.sqrt(dot(r, r));
      if (!(n0 > 1e-300)) return 0;
      let it = 0;
      if (sym) {
        let rz = 1;
        p.fill(0);
        for (; it < maxIt; it++) {
          this.cycle(0, z, r);
          const nz = dot(r, z),
            be = it ? (nz - dot(r0, z)) / rz : 0;
          for (let i = 0; i < n; i++) p[i] = z[i] + be * p[i];
          rz = nz;
          AMG.mul(f, p, q);
          const pq = dot(p, q);
          if (!(Math.abs(pq) > 1e-300)) break;
          const al = rz / pq;
          r0.set(r);
          for (let i = 0; i < n; i++) {
            x[i] += al * p[i];
            r[i] -= al * q[i];
          }
          if (Math.sqrt(dot(r, r)) < tol * n0) {
            it++;
            break;
          }
        }
      } else {
        const x0 = this.x0 || (this.x0 = new Float64Array(n));
        x0.set(x);
        r0.set(r);
        let rho = 1,
          al = 1,
          w = 1;
        p.fill(0);
        q.fill(0);
        for (; it < maxIt; it++) {
          const rh = dot(r0, r);
          if (Math.abs(rh) < 1e-300) break;
          const be = ((rh / rho) * al) / w;
          rho = rh;
          for (let i = 0; i < n; i++) p[i] = r[i] + be * (p[i] - w * q[i]);
          this.cycle(0, y, p);
          AMG.mul(f, y, q);
          const d1 = dot(r0, q);
          if (!(Math.abs(d1) > 1e-300)) break;
          al = rho / d1;
          for (let i = 0; i < n; i++) {
            s[i] = r[i] - al * q[i];
            x[i] += al * y[i];
          }
          this.cycle(0, z, s);
          AMG.mul(f, z, t);
          const tt = dot(t, t);
          w = tt > 0 ? dot(t, s) / tt : 0;
          for (let i = 0; i < n; i++) {
            x[i] += w * z[i];
            r[i] = s[i] - w * t[i];
          }
          if (Math.sqrt(dot(r, r)) < tol * n0) {
            it++;
            break;
          }
          if (!w) break;
        }
        // the preconditioner varies from call to call, which can break BiCGStab down: start again with a method that cannot diverge
        if (!(Math.sqrt(dot(r, r)) <= n0)) {
          x.set(x0);
          it += this.gcr(x, b, tol, maxIt);
        }
      }
      return it;
    }
    // generalised conjugate residuals, keeping the last few directions: the residual never grows, whatever the preconditioner does
    gcr(x, b, tol, maxIt) {
      const f = this.L[0],
        n = f.n,
        K = 8,
        P = this.gp || (this.gp = Array.from({ length: K }, () => [new Float64Array(n), new Float64Array(n), 1])),
        r = this.w[0],
        dot = (a, c) => {
          let v = 0;
          for (let i = 0; i < n; i++) v += a[i] * c[i];
          return v;
        };
      AMG.mul(f, x, this.w[3]);
      for (let i = 0; i < n; i++) r[i] = b[i] - this.w[3][i];
      const n0 = Math.sqrt(dot(r, r));
      let it = 0;
      for (; it < maxIt; it++) {
        const D = P[it % K],
          [z, q] = D;
        this.cycle(0, z, r);
        AMG.mul(f, z, q);
        for (let k = Math.max(0, it - K + 1); k < it; k++) {
          const [zk, qk, nk] = P[k % K],
            be = dot(q, qk) / nk;
          for (let i = 0; i < n; i++) {
            z[i] -= be * zk[i];
            q[i] -= be * qk[i];
          }
        }
        D[2] = dot(q, q);
        if (!(D[2] > 1e-300)) break;
        const al = dot(r, q) / D[2];
        for (let i = 0; i < n; i++) {
          x[i] += al * z[i];
          r[i] -= al * q[i];
        }
        if (Math.sqrt(dot(r, r)) < tol * n0) {
          it++;
          break;
        }
      }
      return it;
    }
  }

  /* ---------- DILU-preconditioned BiCGStab for transport equations ---------- */
  class ILU {
    constructor(n, ia, ja) {
      // position of the transposed entry
      this.n = n;
      this.ia = ia;
      this.ja = ja;
      const tp = (this.tp = new Int32Array(ja.length));
      for (let i = 0; i < n; i++)
        for (let k = ia[i]; k < ia[i + 1]; k++) {
          const j = ja[k];
          for (let q = ia[j]; q < ia[j + 1]; q++)
            if (ja[q] === i) {
              tp[k] = q;
              break;
            }
        }
      this.D = new Float64Array(n);
      this.W = Array.from({ length: 7 }, () => new Float64Array(n));
    }
    factor(a, d) {
      this.a = a;
      this.d = d;
      const { n, ia, ja, tp, D } = this;
      for (let i = 0; i < n; i++) {
        let s = d[i];
        for (let k = ia[i]; k < ia[i + 1]; k++) {
          const j = ja[k];
          if (j < i) s -= a[k] * a[tp[k]] * D[j];
        }
        D[i] = 1 / s;
      }
    }
    apply(x, b) {
      const { n, ia, ja, a, D } = this;
      for (let i = 0; i < n; i++) {
        let s = b[i];
        for (let k = ia[i]; k < ia[i + 1]; k++) {
          const j = ja[k];
          if (j < i) s -= a[k] * x[j];
        }
        x[i] = s * D[i];
      }
      for (let i = n - 1; i >= 0; i--) {
        let s = 0;
        for (let k = ia[i]; k < ia[i + 1]; k++) {
          const j = ja[k];
          if (j > i) s += a[k] * x[j];
        }
        x[i] -= s * D[i];
      }
    }
    mul(x, y) {
      const { n, ia, ja, a, d } = this;
      for (let i = 0; i < n; i++) {
        let s = d[i] * x[i];
        for (let k = ia[i]; k < ia[i + 1]; k++) s += a[k] * x[ja[k]];
        y[i] = s;
      }
    }
    solve(x, b, tol, max) {
      const n = this.n,
        [r, r0, p, v, s, t, y] = this.W;
      this.mul(x, v);
      let n0 = 0;
      for (let i = 0; i < n; i++) {
        r[i] = b[i] - v[i];
        r0[i] = r[i];
        n0 += r[i] * r[i];
      }
      if (!(n0 > 1e-300)) return;
      let rho = 1,
        al = 1,
        w = 1;
      p.fill(0);
      v.fill(0);
      for (let it = 0; it < max; it++) {
        let rh = 0;
        for (let i = 0; i < n; i++) rh += r0[i] * r[i];
        if (Math.abs(rh) < 1e-300) break;
        const be = ((rh / rho) * al) / w;
        rho = rh;
        for (let i = 0; i < n; i++) p[i] = r[i] + be * (p[i] - w * v[i]);
        this.apply(y, p);
        this.mul(y, v);
        let q = 0;
        for (let i = 0; i < n; i++) q += r0[i] * v[i];
        if (!(Math.abs(q) > 1e-300)) break;
        al = rho / q;
        for (let i = 0; i < n; i++) {
          x[i] += al * y[i];
          s[i] = r[i] - al * v[i];
        }
        this.apply(y, s);
        this.mul(y, t);
        let ts = 0,
          tt = 0;
        for (let i = 0; i < n; i++) {
          ts += t[i] * s[i];
          tt += t[i] * t[i];
        }
        w = tt > 0 ? ts / tt : 0;
        let rn = 0;
        for (let i = 0; i < n; i++) {
          x[i] += w * y[i];
          r[i] = s[i] - w * t[i];
          rn += r[i] * r[i];
        }
        if (rn < tol * tol * n0 || !w) break;
      }
    }
  }

  /* ---------- extensions ----------
     Physics add-ons live in their own files and push an object of optional hooks onto MR.ext:
       reset(S)                        first thing in every initialize(): forget what the last run left behind
       init(S)                         after the solver object exists and after every initialize()
       set(S)                          after setup is applied
       props(S)                        after density and viscosity are updated (may overwrite S.rho, S.mu)
       momentum(S, d, bu, bv, bw)      add implicit (d) and explicit (bu, bv, bw) momentum terms, already times volume
       energy(S, Su, Sp)               add to the temperature equation, per volume and divided by cp
       boundary(S)                     after boundary values and wall laws are refreshed (may overwrite S.mw, S.gamb, S.kb, S.eb, ...)
       tracer(S, Su, Sp)               add to the tracer equation, per volume (mass added to the flow itself goes in S.msrc, kg/s per cell)
       before(S, coef) / after(S, res, coef)   start and end of every iteration; coef = [t0, t1, t2]; put residuals in res
       flux(S, init)                   after the face mass fluxes S.md are formed (rotating zones make them relative here)
       pressure(S, b)                  add mass sources to the pressure-correction equation
       step(S) / stepped(S)            start and end of every time step
       converged(S, res)               return false to keep iterating
       field(S, name, set)             return {c, b} for a field this add-on provides, or undefined
     Each hook runs only when active(S) is true (leave active out to run always). */
  MR.ext = MR.ext || [];
  MR.SKEWCAP = 1.2; // longest skewness offset used, in widths of the smaller neighbouring cell
  /* Extra turbulence models: MR.turb.<name> = {family:'sa'|'ke'|'sst'|'les', step?(S, res, coef), eddy?(S, relax)}.
     step replaces the built-in transport step (it must finish by updating mut and calling S.applyBC()); eddy replaces the viscosity formula. */
  MR.turb = MR.turb || {};
  /* ---------- default case ---------- */
  MR.defaultSetup = () => ({
    general: { time: 'steady', gravity: [0, 0, 0], pop: 101325 },
    models: { visc: 'laminar', energy: false, scalar: false },
    material: {
      name: 'air',
      density: 'constant',
      rho: 1.225,
      mu: 1.7894e-5,
      muModel: 'constant',
      n: 1,
      cp: 1006.43,
      kt: 0.0242,
      M: 28.966,
      beta: 0.00343,
      Tref: 288.16,
      Dm: 2.88e-5,
      Prt: 0.85,
      Sct: 0.7,
    },
    cells: {},
    bc: {},
    methods: { scheme: 'simplec', grad: 'lsq', mom: 'second', turb: 'second', energy: 'second', limiter: 'auto', time: 'second' },
    controls: { p: 0.3, u: 0.7, k: 0.8, e: 0.8, mut: 1, T: 1, s: 1, rho: 1, mutMax: '' },
    ref: { rho: 1.225, U: 1, A: 1, L: 1, cx: 0, cy: 0, cz: 0 },
    conv: { on: true, cont: 1e-4, u: 1e-5, T: 1e-6, turb: 1e-4, s: 1e-5 },
    run: { iter: 300, dt: 0.01, steps: 200, inner: 20 },
  });
  MR.defaultBC = (type, name = '') =>
    ({
      'velocity-inlet': { type, mode: 'normal', U: 1, u: 1, v: 0, w: 0, T: 300, s: /branch/.test(name) ? 1 : 0, TI: 5, mr: 10 },
      'mass-flow-inlet': { type, mdot: 1, T: 300, s: 0, TI: 5, mr: 10 },
      'pressure-inlet': { type, p0: 10, T: 300, s: 0, TI: 5, mr: 10 },
      'pressure-outlet': { type, p: 0, T: 300, s: 0, TI: 5, mr: 10 },
      outflow: { type, weight: 1 },
      symmetry: { type },
      axis: { type },
      'far-field': { type, p: 0, M: 2, dx: 1, dy: 0, dz: 0, T: 300, s: 0, TI: 1, mr: 1 },
      wall: {
        type,
        slip: 'no-slip',
        motion: 'fixed',
        u: 0,
        v: 0,
        w: 0,
        omega: 0,
        ox: 0,
        oy: 0,
        oz: 0,
        thermal: 'flux',
        q: 0,
        T: 300,
        h: 10,
        Tinf: 300,
        sbc: 'zero',
        s: 0,
      },
    })[type];
  const NOSHIFT = [0, 0, 0];
  // boundary settings that are always numbers or formulas
  const FORMULAS = new Set('U u v w T p p0 s TI mr mdot M dx dy dz q h Tinf omega ox oy oz'.split(' '));
  const WALL = 0,
    INLET = 1,
    POUT = 2,
    SYM = 3,
    PIN = 4,
    OUTF = 5,
    FAR = 6;
  const KIND = {
    wall: WALL,
    'velocity-inlet': INLET,
    'mass-flow-inlet': INLET,
    'pressure-outlet': POUT,
    symmetry: SYM,
    axis: SYM,
    'pressure-inlet': PIN,
    outflow: OUTF,
    'far-field': FAR,
  };
  MR.KIND = KIND; // add-ons may map their own boundary types onto these kinds
  MR.bcText = MR.bcText || {}; // boundary settings that hold words, not expressions

  // main axes of a symmetric 3 x 3 matrix [xx, xy, xz, yy, yz, zz]: unit vectors into T, their sizes returned
  function axes3(A, T) {
    const a = [
        [A[0], A[1], A[2]],
        [A[1], A[3], A[4]],
        [A[2], A[4], A[5]],
      ],
      v = [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ];
    for (let turn = 0; turn < 12; turn++) {
      if (Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]) < 1e-14) break;
      for (const [p, q] of [
        [0, 1],
        [0, 2],
        [1, 2],
      ]) {
        if (Math.abs(a[p][q]) < 1e-300) continue;
        const h = (a[q][q] - a[p][p]) / (2 * a[p][q]),
          t = (h < 0 ? -1 : 1) / (Math.abs(h) + Math.sqrt(h * h + 1)),
          c = 1 / Math.sqrt(t * t + 1),
          s = t * c;
        for (let i = 0; i < 3; i++) [a[i][p], a[i][q]] = [c * a[i][p] - s * a[i][q], s * a[i][p] + c * a[i][q]];
        for (let i = 0; i < 3; i++) [a[p][i], a[q][i]] = [c * a[p][i] - s * a[q][i], s * a[p][i] + c * a[q][i]];
        for (let i = 0; i < 3; i++) [v[i][p], v[i][q]] = [c * v[i][p] - s * v[i][q], s * v[i][p] + c * v[i][q]];
      }
    }
    for (let k = 0; k < 3; k++) for (let i = 0; i < 3; i++) T[k][i] = v[i][k];
    return [a[0][0], a[1][1], a[2][2]];
  }
  class Solver {
    constructor(mesh, setup) {
      this.m = mesh;
      this.g = MR.geometry(mesh);
      this.time = 0;
      this.iter = 0;
      this.step = 0;
      this.hist = [];
      const m = mesh,
        g = this.g,
        { nf, nc, nInt } = m,
        nb = nf - nInt;
      this.nb = nb;
      const F = n => new Float64Array(n);
      this.D = m.dim;
      this.two = m.dim === 2;
      if (g.bad) this.warn = g.bad + ' cells have negative volume';
      // everything that depends on node positions; motion.js calls geom() again whenever the mesh moves
      const pool = [];
      const geom = (this.geom = () => {
        let ip = 0;
        const g = this.g,
          F = n => (pool[ip] ? pool[ip++].fill(0) : (pool[ip++] = new Float64Array(n)));
        // connection vectors (periodic faces carry a shift)
        const rPx = (this.rPx = F(nf)),
          rPy = (this.rPy = F(nf)),
          rPz = (this.rPz = F(nf)),
          rNx = (this.rNx = F(nInt)),
          rNy = (this.rNy = F(nInt)),
          rNz = (this.rNz = F(nInt)),
          dx = (this.dx = F(nf)),
          dy = (this.dy = F(nf)),
          dz = (this.dz = F(nf)),
          gD = (this.gD = F(nf)),
          fw = (this.fw = F(nInt)),
          Sm = (this.Sm = F(nf)),
          sk = (this.sk = F(3 * nInt)), // from the point where the line of centres crosses the face to the face centre
          skf = (this.skf = new Uint8Array(nInt)), // 1 where that offset matters
          half = (this.half = F(nc)); // half the surface of each cell: the widest passage through it
        const sh = (this.sh = new Int8Array(nInt).fill(-1)); // which periodic pair a face belongs to, or -1
        (m.per || []).forEach((p, i) => {
          for (let f = p.start; f < p.start + p.count; f++) sh[f] = i;
        });
        if (m.axi) {
          this.pS = [g.Sx.slice(), g.Sy.slice(), g.Sz];
          this.pV = g.V.slice();
          for (let f = 0; f < nf; f++) {
            const w = 2 * Math.PI * Math.max(g.fy[f], 0);
            g.Sx[f] *= w;
            g.Sy[f] *= w;
          }
          for (let c = 0; c < nc; c++) g.V[c] *= 2 * Math.PI * Math.abs(g.cy[c]);
        } else {
          this.pS = [g.Sx, g.Sy, g.Sz];
          this.pV = g.V;
        }
        for (let f = 0; f < nf; f++) {
          const c = m.owner[f],
            [px, py, pz] = [this.pS[0][f], this.pS[1][f], this.pS[2][f]],
            s = Math.hypot(px, py, pz) || 1e-300,
            S = Math.hypot(g.Sx[f], g.Sy[f], g.Sz[f]);
          Sm[f] = S;
          half[c] += S / 2;
          if (f < nInt) half[m.neigh[f]] += S / 2;
          rPx[f] = g.fx[f] - g.cx[c];
          rPy[f] = g.fy[f] - g.cy[c];
          rPz[f] = g.fz[f] - g.cz[c];
          const dn = (rPx[f] * px + rPy[f] * py + rPz[f] * pz) / s;
          if (f < nInt) {
            const n = m.neigh[f],
              T = sh[f] >= 0 ? m.per[sh[f]].T : [0, 0, 0];
            rNx[f] = g.fx[f] + T[0] - g.cx[n];
            rNy[f] = g.fy[f] + T[1] - g.cy[n];
            rNz[f] = g.fz[f] + T[2] - g.cz[n];
            dx[f] = rPx[f] - rNx[f];
            dy[f] = rPy[f] - rNy[f];
            dz[f] = rPz[f] - rNz[f];
            const dN = -(rNx[f] * px + rNy[f] * py + rNz[f] * pz) / s,
              den = (dx[f] * px + dy[f] * py + dz[f] * pz) / s,
              L = Math.hypot(dx[f], dy[f], dz[f]);
            gD[f] = S / Math.max(den, 0.15 * L);
            fw[f] = Math.min(0.95, Math.max(0.05, dN / (dn + dN)));
            let X = rPx[f] - (1 - fw[f]) * dx[f],
              Y = rPy[f] - (1 - fw[f]) * dy[f],
              Z = rPz[f] - (1 - fw[f]) * dz[f];
            const off = Math.hypot(X, Y, Z);
            if (off > 1e-7 * L) {
              sk[3 * f] = X;
              sk[3 * f + 1] = Y;
              sk[3 * f + 2] = Z;
              skf[f] = 1;
            }
          } else {
            const L = Math.hypot(rPx[f], rPy[f], rPz[f]),
              d = Math.max(dn, 0.15 * L);
            gD[f] = S / d;
            dx[f] = (d * px) / s;
            dy[f] = (d * py) / s;
            dz[f] = (d * pz) / s;
          }
        }
        // an offset longer than the smaller of the two cells is wide says more about a bad cell than about the flow: shorten it
        const size = c => ((m.dim === 3 ? 1.5 : 1) * this.pV[c] * (m.axi ? 2 * Math.PI * Math.abs(g.cy[c]) : 1)) / half[c];
        for (let f = 0; f < nInt; f++)
          if (skf[f]) {
            const o = Math.hypot(sk[3 * f], sk[3 * f + 1], sk[3 * f + 2]),
              k = (MR.SKEWCAP * Math.min(size(m.owner[f]), size(m.neigh[f]))) / o;
            if (k < 1) for (let q = 0; q < 3; q++) sk[3 * f + q] *= k;
          }
      });
      geom();
      // cell -> face adjacency and matrix structure
      const cnt = new Int32Array(nc + 1),
        cf = new Int32Array(nc + 1);
      for (let f = 0; f < nf; f++) {
        cf[m.owner[f] + 1]++;
        if (f < nInt) {
          cf[m.neigh[f] + 1]++;
          cnt[m.owner[f] + 1]++;
          cnt[m.neigh[f] + 1]++;
        }
      }
      for (let c = 0; c < nc; c++) {
        cnt[c + 1] += cnt[c];
        cf[c + 1] += cf[c];
      }
      const ja = new Int32Array(cnt[nc]),
        pO = (this.pO = new Int32Array(nInt)),
        pN = (this.pN = new Int32Array(nInt)),
        q = cnt.slice(),
        q2 = cf.slice(),
        cfl = new Int32Array(cf[nc]);
      for (let f = 0; f < nf; f++) {
        cfl[q2[m.owner[f]]++] = f;
        if (f < nInt) {
          cfl[q2[m.neigh[f]]++] = f;
          pO[f] = q[m.owner[f]]++;
          ja[pO[f]] = m.neigh[f];
          pN[f] = q[m.neigh[f]]++;
          ja[pN[f]] = m.owner[f];
        }
      }
      this.ia = cnt;
      this.ja = ja;
      this.cf = cf;
      this.cfl = cfl;
      this.a = F(ja.length);
      this.diag = F(nc);
      this.mat = { n: nc, ia: cnt, ja, a: this.a, d: this.diag };
      this.ap = F(ja.length);
      this.dp = F(nc);
      this.amg = new AMG(nc, cnt, ja);
      {
        const q = MR.quality(m, m.axi ? MR.geometry(m) : g);
        this.stiff = q.maxAR > 25;
      }
      this.lsq();
      for (const k of ['u', 'v', 'w', 'p', 'T', 'k', 'e', 'nt', 's']) {
        this[k] = F(nc);
        this[k + 'b'] = F(nb);
      }
      for (const k of [
        'rho',
        'mu',
        'mut',
        'bu',
        'bv',
        'bw',
        'bb',
        'pc',
        'DU',
        'DC',
        'Su',
        'Sp',
        'Sr',
        'sx',
        'sy',
        'sz',
        'du',
        'dv',
        'dw',
        'gam',
        'f1',
      ])
        this[k] = F(nc);
      for (const k of ['rhob', 'mub', 'gamb', 'q']) this[k] = F(nb);
      this.zero = F(nc);
      this.md = F(nf);
      this.uf = F(nf); // face volume flux of the last iteration, and the plain interpolated one that goes with it
      this.ubar = F(nf);
      this.rf = F(nf);
      this.gr = {};
      this.yp = F(nb);
      this.utau = F(nb);
      this.fix = new Uint8Array(nb);
      this.set(setup);
      this.initialize({ mode: 'hybrid' });
    }
    lsq() {
      const { nc, nInt, nf, owner, neigh } = this.m,
        M = new Float64Array(6 * nc),
        { dx, dy, dz, two } = this;
      const add = (c, x, y, z) => {
        const w = 1 / (x * x + y * y + z * z),
          k = 6 * c;
        M[k] += w * x * x;
        M[k + 1] += w * x * y;
        M[k + 2] += w * x * z;
        M[k + 3] += w * y * y;
        M[k + 4] += w * y * z;
        M[k + 5] += w * z * z;
      };
      for (let f = 0; f < nf; f++) {
        const b = f >= nInt;
        const x = b ? this.rPx[f] : dx[f],
          y = b ? this.rPy[f] : dy[f],
          z = b ? this.rPz[f] : dz[f];
        add(owner[f], x, y, z);
        if (!b) add(neigh[f], x, y, z);
      }
      for (let c = 0; c < nc; c++) {
        const k = 6 * c,
          a = M[k],
          b = M[k + 1],
          d = M[k + 2],
          e = M[k + 3],
          f = M[k + 4],
          i = two ? 1 : M[k + 5],
          A = e * i - f * f,
          B = d * f - b * i,
          C = b * f - d * e,
          D = 1 / (a * A + b * B + d * C);
        M[k] = A * D;
        M[k + 1] = B * D;
        M[k + 2] = C * D;
        M[k + 3] = (a * i - d * d) * D;
        M[k + 4] = (b * d - a * f) * D;
        M[k + 5] = two ? 0 : (a * e - b * b) * D;
      }
      this.M = M;
      if (!two) this.flatCells();
    }
    /* A cell squeezed into a corner can have open neighbours that lie almost in one plane with it. The slope across that plane is then hardly a
       difference at all divided by hardly a distance: the pressure slope drives the speed, the speed raises the pressure, and one cell in a million
       runs away with the whole flow. Walls do not help, since the pressure on them is itself taken from that slope. In such cells the slope stays in
       the plane its neighbours can speak for. Corners of tetrahedral meshes with one or two neighbours are left alone; they hold still by themselves. */
    flatCells() {
      const { nc, nInt, nf, owner, neigh } = this.m,
        { M, dx, dy, dz } = this,
        slot = new Int32Array(nc).fill(-1);
      let n = 0;
      for (let f = nInt; f < nf; f++) if (slot[owner[f]] < 0) slot[owner[f]] = n++;
      for (let c = 0; c < nc; c++) if (slot[c] < 0 && !(M[6 * c] + M[6 * c + 3] + M[6 * c + 5] < 5)) slot[c] = n++;
      const N = new Float64Array(6 * n), // from the open sides only
        W = new Float64Array(6 * n), // from the sides on the boundary
        open = new Uint8Array(n),
        shut = new Uint8Array(n);
      const add = (A, k, x, y, z) => {
        const w = 1 / (x * x + y * y + z * z);
        A[k] += w * x * x;
        A[k + 1] += w * x * y;
        A[k + 2] += w * x * z;
        A[k + 3] += w * y * y;
        A[k + 4] += w * y * z;
        A[k + 5] += w * z * z;
      };
      for (let f = 0; f < nInt; f++)
        for (let k = slot[owner[f]], q = 0; q < 2; q++, k = slot[neigh[f]])
          if (k >= 0) {
            add(N, 6 * k, dx[f], dy[f], dz[f]);
            open[k]++;
          }
      for (let f = nInt; f < nf; f++) {
        const k = slot[owner[f]];
        add(W, 6 * k, this.rPx[f], this.rPy[f], this.rPz[f]);
        shut[k]++;
      }
      this.flat = 0;
      const A = new Float64Array(6),
        T = [new Float64Array(3), new Float64Array(3), new Float64Array(3)];
      for (let c = 0; c < nc; c++) {
        const k = slot[c];
        if (k < 0 || (open[k] < 3 && open[k] + shut[k] < 5)) continue;
        for (let q = 0; q < 6; q++) A[q] = N[6 * k + q];
        // cheap test first: the determinant of a sound cell is far from zero
        const det = A[0] * (A[3] * A[5] - A[4] * A[4]) - A[1] * (A[1] * A[5] - A[4] * A[2]) + A[2] * (A[1] * A[4] - A[3] * A[2]),
          tr = A[0] + A[3] + A[5];
        if (det > 0.1 * 0.25 * tr * tr) continue;
        const L = axes3(A, T);
        if (!(Math.min(...L) < 0.1)) continue;
        this.flat++;
        for (let q = 0; q < 6; q++) A[q] += W[6 * k + q];
        const on = [0, 1, 2].filter(i => L[i] >= 0.1),
          F = (a, b) =>
            a[0] * (A[0] * b[0] + A[1] * b[1] + A[2] * b[2]) +
            a[1] * (A[1] * b[0] + A[3] * b[1] + A[4] * b[2]) +
            a[2] * (A[2] * b[0] + A[4] * b[1] + A[5] * b[2]);
        const put = (q, i, j) => {
          let v = 0;
          if (on.length === 1) v = (T[on[0]][i] * T[on[0]][j]) / F(T[on[0]], T[on[0]]);
          else if (on.length === 2) {
            const [s, t] = [T[on[0]], T[on[1]]],
              a = F(s, s),
              b = F(s, t),
              d = F(t, t),
              D = 1 / (a * d - b * b);
            v = D * (d * s[i] * s[j] - b * (s[i] * t[j] + t[i] * s[j]) + a * t[i] * t[j]);
          }
          M[6 * c + q] = v;
        };
        put(0, 0, 0);
        put(1, 0, 1);
        put(2, 0, 2);
        put(3, 1, 1);
        put(4, 1, 2);
        put(5, 2, 2);
      }
    }
    /* ---------- setup ---------- */
    set(setup) {
      const s = (this.s_ = JSON.parse(JSON.stringify(setup))),
        m = this.m,
        nb = this.nb;
      this.kind = new Uint8Array(nb);
      this.bz = new Int16Array(nb);
      this.zb = m.zones.map(z => s.bc[z.name] || MR.defaultBC(z.type, z.name));
      m.zones.forEach((z, i) => {
        for (let f = z.start; f < z.start + z.count; f++) {
          this.kind[f - m.nInt] = KIND[this.zb[i].type];
          this.bz[f - m.nInt] = i;
        }
      });
      this.ex = this.zb.map(b => {
        b = Object.fromEntries(Object.entries(b).filter(e => e[1] === null || typeof e[1] !== 'object'));
        const o = {};
        for (const k in b) if (!['type', 'mode', 'slip', 'motion', 'thermal', 'sbc'].includes(k) && !MR.bcText[k]) o[k] = MR.expr(b[k]);
        return o;
      });
      m.zones.forEach((z, i) => {
        if (!z.count) return;
        const E = this.ex[i];
        for (const k in E)
          if (typeof E[k] === 'function' && !E[k].constant)
            for (const f of [z.start, z.start + (z.count >> 1), z.start + z.count - 1]) {
              const e = this.env(f);
              let v = 0;
              try {
                v = E[k](e);
              } catch (x) {
                if (FORMULAS.has(k)) throw Error(`${x.message.replace(/\.$/, '')}, in "${k}" on ${z.name}.`);
                break; // an add-on's own setting that holds a word
              }
              if (typeof v === 'number' && !isFinite(v))
                throw Error(
                  `The formula for "${k}" on ${z.name} gives no number at x = ${+e.x.toPrecision(4)}, y = ${+e.y.toPrecision(4)}. Check for a division by zero or the root of a negative value.`,
                );
            }
      });
      this.turb = !['laminar', 'inviscid'].includes(s.models.visc);
      this.inv = s.models.visc === 'inviscid';
      // add-on turbulence models name the built-in family whose variables and wall laws they share
      this.xt = MR.turb[s.models.visc] || null;
      this.fam = this.xt ? this.xt.family : s.models.visc;
      this.sstw = s.models.visc === 'sst' || s.models.visc === 'sstdes'; // near-wall values from the SST table
      this.comp = s.material.density === 'ideal-gas';
      if (this.comp) s.models.energy = true;
      this.hasP = this.kind.some(k => k === POUT || k === PIN || k === FAR);
      this.tr = s.general.time === 'transient';
      this.R = RU / s.material.M;
      this.zsrc = m.cellZones.map(z => {
        const c = s.cells[z.name] || {},
          o = { por: c.porous ? c : null };
        for (const k of ['fx', 'fy', 'fz', 'q']) if (c[k] !== undefined && c[k] !== '' && +c[k] !== 0) o[k] = MR.expr(c[k]);
        return o;
      });
      const walls = m.zones.map((z, i) => (KIND[this.zb[i].type] === WALL && this.zb[i].slip !== 'slip' ? z.name : '')).join('|');
      if (this.wd && this.wallsWere !== undefined && walls !== this.wallsWere) this.wd = null; // a wall became something else, or the reverse
      this.wallsWere = walls;
      if (this.turb && !this.wd) this.wallDist();
      const g = s.general.gravity;
      this.grav = g.some(v => v) && s.material.density !== 'constant' ? g : null;
      this.rhoOp = +s.general.rhoOp > 0 ? +s.general.rhoOp : this.rhoAuto || 0; // operating density for buoyancy
      const L = s.methods.limiter;
      // Second-order extrapolation in thin, curved wall cells overshoots badly without a limiter, so it is on unless switched off.
      // Changes smaller than limTol times the field's range pass untouched: loose for smooth flow, tight where shocks can form.
      this.lim = L !== 'off';
      this.shock = this.comp && this.kind.some(k => k === FAR || k === PIN);
      this.limTol = this.shock ? 0.02 : 0.1;
      this.vofWall = null; // wall pressure from the free-surface add-on, when it is on
      this.lidOf = undefined; // see lid()
      this.held = null;
      this.hook('set');
      this.mutAir = this.mutCap; // an open-air wind profile asks for a ceiling of its own
      if (this.rho[0] && this.inited) {
        this.props(1);
        this.applyBC();
      }
      this.capMut();
    }
    /* Ceiling for the turbulent viscosity, in molecular ones. The usual 1e5 is meant for ordinary sizes: mixing behind a body grows with its size,
       to about 0.02 of speed times width, and for a ship in the open that is hundreds of times more. Held at 1e5 such a wake never settles. */
    capMut() {
      const M = this.s_.material,
        set = +this.s_.controls.mutMax;
      this.mutCap = this.mutAir || 0;
      if (!this.turb) return;
      if (set > 0) return void (this.mutCap = set);
      const g = this.g,
        lo = [1e300, 1e300, 1e300],
        hi = [-1e300, -1e300, -1e300];
      this.m.zones.forEach((z, q) => {
        if (KIND[this.zb[q].type] !== WALL || this.zb[q].slip === 'slip') return;
        for (let f = z.start; f < z.start + z.count; f++)
          [g.fx[f], g.fy[f], g.fz[f]].forEach((x, d) => {
            if (x < lo[d]) lo[d] = x;
            if (x > hi[d]) hi[d] = x;
          });
      });
      const L = lo.map((v, d) => Math.max(0, hi[d] - v)),
        breadth = this.two ? Math.min(L[0], L[1]) : Math.min(...L);
      let u = 0;
      for (let i = 0; i < this.nb; i++)
        if (this.kind[i] === INLET || this.kind[i] === FAR) u = Math.max(u, Math.hypot(this.ub[i], this.vb[i], this.wb[i]));
      const most = (0.02 * M.rho * u * breadth) / M.mu,
        least = this.mutCap || (this.fam === 'sa' ? 1e6 : 1e5);
      if (most > least && !this.inv) this.mutCap = most;
    }
    /* What a steady gas can reach when all its energy comes in at the boundaries: no more speed than a fall from the highest total temperature there to next to
       nothing gives, and no temperature near zero. Cells far past that are a fault of the mesh or of the first iterations, and they spoil the cells around them.
       The limits are wide enough for a free stream at Mach 6 and widen with colder ones. null where something else adds energy: sources, moving or heated
       walls, fans, rotating zones, particles, mixtures. */
    lid() {
      const s = this.s_,
        m = this.m,
        cp = s.material.cp;
      this.lidMoves = false;
      if (!this.comp || this.tr || this.grav || this.zsrc.some(z => z.q || z.fx || z.fy || z.fz)) return null;
      for (const k of ['ale', 'spin', 'jf', 'vi', 'sp', 'dpm', 'msrc', 'solid', '_mp']) if (this[k]) return null;
      if (this.tx && this.tx.rad) return null;
      let top = 0,
        low = 1e300;
      const see = (T, u2 = 0) => {
        top = Math.max(top, T + u2 / 2 / cp);
        low = Math.min(low, T);
      };
      for (let q = 0; q < m.zones.length; q++) {
        const z = m.zones[q],
          b = this.zb[q],
          E = this.ex[q],
          K = KIND[b.type];
        if (this.inl && this.inl[q] && this.inl[q].vals) return null; // values from a table
        if (K === WALL && ((b.motion && b.motion !== 'fixed') || b.thermal === 'coupled' || +b.eext > 0)) return null;
        // these change from one iteration to the next
        if (b.type === 'mass-flow-inlet' || Object.values(b).some(v => typeof v === 'string' && /\biter\b/.test(v))) this.lidMoves = true;
        for (let f = z.start; f < z.start + z.count; f++) {
          const e = this.env(f),
            i = f - m.nInt;
          if (K === WALL) {
            if (b.thermal === 'temp') see(E.T(e));
            else if (b.thermal === 'convection') see(E.Tinf(e));
            else if (E.q && E.q(e) !== 0) return null;
          } else if (K === FAR) see(E.T(e), E.M(e) ** 2 * this.gamma() * this.R * E.T(e));
          else if (K === INLET) see(E.T(e), this.ub[i] ** 2 + this.vb[i] ** 2 + this.wb[i] ** 2);
          else if (K === PIN || K === POUT) see(E.T(e));
        }
      }
      if (!(top > 0 && low > 0 && low < 1e299)) return null;
      const T = Math.min(0.1 * top, 0.5 * low);
      return { T, u: Math.sqrt(2 * cp * (top - T)) };
    }
    // holds the speed within lid(); energy() does it for the temperature. this.held says how many cells are held by either, and where the fastest of them is
    bound() {
      if (this.lidOf === undefined || this.lidMoves) this.lidOf = this.lid();
      const L = this.lidOf;
      this.held = null;
      if (!L) return;
      const { u, v, w, T, g } = this,
        top = L.u * L.u,
        cold = L.T * (1 + 1e-6);
      let n = 0,
        most = -1,
        at = 0;
      for (let c = 0; c < this.m.nc; c++) {
        const q = u[c] * u[c] + v[c] * v[c] + w[c] * w[c];
        if (!(q > top) && !(T[c] <= cold)) continue;
        n++;
        if (q > most) (most = q), (at = c);
        if (q > top) {
          const k = L.u / Math.sqrt(q);
          u[c] *= k;
          v[c] *= k;
          w[c] *= k;
        }
      }
      if (n) this.held = { n, x: g.cx[at], y: g.cy[at], z: g.cz[at] };
    }
    env(f) {
      const g = this.g;
      return { x: g.fx[f], y: g.fy[f], z: g.fz[f], t: this.time, iter: this.iter };
    }
    wallDist() {
      const m = this.m,
        g = this.g,
        { nc, nInt } = m,
        near = new Int32Array(nc).fill(-1),
        d = (this.wd = new Float64Array(nc).fill(1e30)),
        X = m.nodes,
        T = new Float64Array(9),
        o = [0, 0, 0];
      const dist = (c, f) => {
        if (m.dim === 2) {
          const a = 3 * m.fN[2 * f],
            b = 3 * m.fN[2 * f + 1],
            ux = X[b] - X[a],
            uy = X[b + 1] - X[a + 1],
            t = Math.max(0, Math.min(1, ((g.cx[c] - X[a]) * ux + (g.cy[c] - X[a + 1]) * uy) / (ux * ux + uy * uy)));
          return Math.hypot(g.cx[c] - X[a] - t * ux, g.cy[c] - X[a + 1] - t * uy);
        }
        let best = 1e300;
        const n0 = m.fOff[f],
          n1 = m.fOff[f + 1];
        for (let k = n0 + 1; k + 1 < n1; k++) {
          for (let q = 0; q < 3; q++) {
            T[q] = X[3 * m.fN[n0] + q];
            T[3 + q] = X[3 * m.fN[k] + q];
            T[6 + q] = X[3 * m.fN[k + 1] + q];
          }
          best = Math.min(best, MR.nearestOnTri([g.cx[c], g.cy[c], g.cz[c]], T, 0, o));
        }
        return Math.sqrt(best);
      };
      let Q = [];
      for (let f = nInt; f < m.nf; f++)
        if (this.kind[f - nInt] === WALL && this.zb[this.bz[f - nInt]].slip !== 'slip') {
          const c = m.owner[f],
            v = dist(c, f);
          if (v < d[c]) {
            d[c] = v;
            near[c] = f;
          }
          Q.push(c);
        }
      while (Q.length) {
        const N = new Set();
        for (const c of Q)
          for (let k = this.ia[c]; k < this.ia[c + 1]; k++) {
            const n = this.ja[k];
            if (near[n] === near[c]) continue;
            const v = dist(n, near[c]);
            if (v < d[n] * (1 - 1e-9)) {
              d[n] = v;
              near[n] = near[c];
              N.add(n);
            }
          }
        Q = [...N];
      }
    }
    initialize(o = {}) {
      const m = this.m,
        g = this.g,
        s = this.s_,
        nc = m.nc;
      this.time = 0;
      this.iter = 0;
      this.step = 0;
      this.levels = 0; // completed time steps since this start: decides when second order in time may begin
      this.dtNow = 0;
      this.have = false;
      this.hist = [];
      this.scale = null;
      this.old = null;
      this.mean = null;
      this.md.fill(0);
      this.uf.fill(0);
      this.mut.fill(0);
      this.pc.fill(0);
      /* What the first iteration reads from the one before it. After a run that blew up any of it would spoil this one too: gradients, the
         strain rate, boundary values, and whatever the add-ons keep. */
      this.inited = false;
      this.gr = {};
      this.S_ = null;
      for (const k of ['ub', 'vb', 'wb', 'pb', 'Tb', 'kb', 'eb', 'ntb', 'sb', 'q']) this[k].fill(0);
      this.hook('reset');
      this.moni = [];
      let U = [0, 0, 0],
        T = 300,
        p = 0,
        TI = 5,
        mr = 10,
        sc = 0,
        Um = 0;
      const zi = this.zb.findIndex(b => /inlet|far/.test(b.type));
      if (zi >= 0) {
        const z = m.zones[zi],
          b = this.zb[zi],
          n = z.count;
        this.T.fill(300);
        this.rho.fill(s.material.density === 'ideal-gas' ? s.general.pop / (this.R * 300) : s.material.rho);
        for (let c = 0; c < m.nf - m.nInt; c++) this.rhob[c] = this.rho[0];
        this.inletU(true);
        for (let f = z.start; f < z.start + n; f++) {
          const i = f - m.nInt;
          U[0] += this.ub[i] / n;
          U[1] += this.vb[i] / n;
          U[2] += this.wb[i] / n;
        }
        const E = this.ex[zi],
          e = this.env(z.start);
        if (E.T) T = E.T(e);
        if (E.p) p = E.p(e);
        if (E.TI) {
          TI = E.TI(e);
          mr = E.mr(e);
        }
      } else {
        for (let i = 0; i < this.zb.length; i++) {
          const b = this.zb[i];
          if (b.type === 'wall') {
            const E = this.ex[i],
              e = this.env(m.zones[i].start);
            Um = Math.max(Um, Math.hypot(E.u(e), E.v(e), E.w(e)));
            if (b.thermal === 'temp') T = E.T(e);
          }
        }
        const Ts = this.zb
          .map((b, i) => (b.type === 'wall' && b.thermal === 'temp' ? this.ex[i].T(this.env(m.zones[i].start)) : null))
          .filter(v => v !== null);
        if (Ts.length) T = Ts.reduce((a, b) => a + b, 0) / Ts.length;
      }
      if (o.mode === 'values') {
        U = [+o.u || 0, +o.v || 0, +o.w || 0];
        p = +o.p || 0;
        if (o.T) T = +o.T;
        if (o.s !== undefined) sc = +o.s;
        if (o.TI) TI = +o.TI;
        if (o.mr) mr = +o.mr;
      } else if (m.axi || !this.zb.some(b => b.type === 'far-field')) {
        if (zi >= 0 && o.mode !== 'inlet') U = U.map((v, i) => v * (this.zb[zi].type === 'far-field' ? 1 : 0.9));
      }
      this.p.fill(p);
      this.T.fill(T);
      this.s.fill(sc);
      this.props(1, true);
      for (let c = 0; c < nc; c++) {
        this.u[c] = U[0];
        this.v[c] = U[1];
        this.w[c] = U[2];
      }
      if (o.mode === 'expr')
        for (const k of ['u', 'v', 'w', 'p', 'T', 's'])
          if (o[k] !== undefined && o[k] !== '') {
            const E = MR.expr(o[k]);
            for (let c = 0; c < nc; c++) this[k][c] = E({ x: g.cx[c], y: g.cy[c], z: g.cz[c], t: 0 });
          }
      this.zb.forEach((b, i) => {
        if (b.type === 'pressure-inlet') Um = Math.max(Um, Math.sqrt((2 * Math.abs(this.ex[i].p0(this.env(m.zones[i].start)))) / this.rho[0]));
      });
      const Ur = Math.max(Math.hypot(...U), Um * 0.3, 1e-3),
        nu = this.mu[0] / this.rho[0],
        k = Math.max(1.5 * ((Ur * TI) / 100) ** 2, 1e-10);
      this.k.fill(k);
      this.e.fill(this.fam === 'sst' ? k / (nu * mr) : (CMU * k * k) / (nu * mr));
      this.nt.fill(nu * nuTilda(mr));
      this.props(1, true);
      this.capMut();
      if (this.turb && s.models.visc !== 'les') this.eddy(1);
      this.applyBC();
      if (o.mode === 'hybrid' && !o.quick) this.potential(U);
      this.flux(true);
      this.inited = true;
      this.rhoAuto = this.rho.reduce((a, b) => a + b, 0) / nc;
      this.rhoOp = +s.general.rhoOp > 0 ? +s.general.rhoOp : this.rhoAuto;
      this.mass0 = 0;
      if (this.comp && !this.kind.some(k => k !== WALL && k !== SYM)) for (let c = 0; c < nc; c++) this.mass0 += this.rho[c] * g.V[c];
      this.hook('init', o);
      this.saveOld(true);
    }
    // potential-flow start: gives a mass-conserving first guess
    potential(U) {
      if (this.comp && this.kind.some(k => k === FAR)) return;
      const { nInt, nf, nc, owner, neigh } = this.m,
        g = this.g,
        a = this.ap,
        d = this.dp,
        b = this.bb;
      d.fill(0);
      b.fill(0);
      let any = 0;
      if (!this.hasP && !this.kind.some(k => k === INLET)) return;
      for (let f = 0; f < nInt; f++) {
        const G = this.gD[f];
        a[this.pO[f]] = a[this.pN[f]] = -G;
        d[owner[f]] += G;
        d[neigh[f]] += G;
      }
      let inn = 0,
        out = 0;
      const fed = this.kind.some(k => k === INLET),
        drop = fed ? 0 : this.idealSpeed();
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          k = this.kind[i],
          c = owner[f];
        if (k === INLET || k === PIN) {
          const F = this.ub[i] * g.Sx[f] + this.vb[i] * g.Sy[f] + this.wb[i] * g.Sz[f];
          if (k === INLET) {
            b[c] += F;
            inn += F;
            any = 1;
          }
        }
        if (k === POUT || k === OUTF || k === PIN) {
          d[c] += this.gD[f];
          out++;
          if (k === PIN && !fed) b[c] -= this.gD[f]; // pressure-driven: unit potential difference, scaled to the ideal speed below
        }
      }
      if ((!any && !drop) || !out) return;
      // Open sides along the stream (air past a plate or a car): held at one potential they would suck the whole stream out sideways,
      // and the first iterations then build a false layer ahead of the body that takes a thousand more to wash away. Let the stream pass them instead.
      let open = null;
      if (fed && !drop) {
        let X = 0,
          Y = 0,
          Z = 0,
          A = 0;
        for (let f = nInt; f < nf; f++) {
          const i = f - nInt;
          if (this.kind[i] !== INLET) continue;
          X += this.ub[i] * this.Sm[f];
          Y += this.vb[i] * this.Sm[f];
          Z += this.wb[i] * this.Sm[f];
          A += this.Sm[f];
        }
        X /= A;
        Y /= A;
        Z /= A;
        let cap = 0,
          side = 0;
        const U = Math.hypot(X, Y, Z),
          q = new Float64Array(this.nb);
        for (let f = nInt; f < nf; f++) {
          const i = f - nInt,
            k = this.kind[i];
          if (k !== POUT && k !== OUTF) continue;
          const F = X * g.Sx[f] + Y * g.Sy[f] + Z * g.Sz[f];
          if (F < 0.2 * U * this.Sm[f]) side += this.Sm[f];
          if (F > 0) cap += q[i] = F;
        }
        if (cap > 0.5 * -inn && side > A && !this.kind.some(k => k === PIN)) {
          open = q;
          for (let f = nInt; f < nf; f++) {
            const i = f - nInt,
              k = this.kind[i];
            if (k !== POUT && k !== OUTF) continue;
            q[i] *= -inn / cap;
            d[owner[f]] -= this.gD[f];
            b[owner[f]] += q[i];
          }
        }
      }
      const phi = new Float64Array(nc);
      this.amg.setup(a, d, true);
      this.amg.solve(phi, b, 1e-8, 150, true);
      this.amg.ready = false;
      const pb = new Float64Array(this.nb),
        b0 = b.slice();
      // two more passes for faces that are not square to the line between their cells, or the start is patchy on triangles
      for (let pass = 0; pass < 3; pass++) {
        if (pass) {
          const G = this.grad('p0', phi, pb);
          b.set(b0);
          for (let f = 0; f < nInt; f++) {
            const P = owner[f],
              N = neigh[f],
              q = this.fw[f],
              r = 1 - q,
              h = this.gD[f],
              t =
                (q * G[3 * P] + r * G[3 * N]) * (g.Sx[f] - h * this.dx[f]) +
                (q * G[3 * P + 1] + r * G[3 * N + 1]) * (g.Sy[f] - h * this.dy[f]) +
                (q * G[3 * P + 2] + r * G[3 * N + 2]) * (g.Sz[f] - h * this.dz[f]);
            b[P] += t;
            b[N] -= t;
          }
          this.amg.setup(a, d, true);
          this.amg.solve(phi, b, 1e-4, 60, true);
          this.amg.ready = false;
        }
        for (let f = nInt; f < nf; f++) {
          const i = f - nInt,
            k = this.kind[i];
          pb[i] =
            open && (k === POUT || k === OUTF)
              ? phi[owner[f]] + open[i] / this.gD[f]
              : k === POUT || k === OUTF || k === PIN
                ? k === PIN && !fed
                  ? -1
                  : 0
                : phi[owner[f]] +
                  (k === INLET
                    ? (((this.ub[i] * g.Sx[f] + this.vb[i] * g.Sy[f] + this.wb[i] * g.Sz[f]) / (this.Sm[f] || 1e-300)) * this.Sm[f]) / this.gD[f]
                    : 0);
        }
      }
      let mx = 0;
      if (drop) {
        // scale so the mean speed through the outlets is the loss-free one
        let q = 0,
          A = 0;
        for (let f = nInt; f < nf; f++)
          if (this.kind[f - nInt] === POUT) {
            q -= this.gD[f] * phi[owner[f]];
            A += this.Sm[f];
          }
        const k = q > 0 ? (drop * A) / q : 0;
        for (let c = 0; c < nc; c++) phi[c] *= k;
        for (let i = 0; i < this.nb; i++) pb[i] *= k;
        mx = drop;
      }
      const G = this.grad('p0', phi, pb);
      if (drop && this.comp) {
        // gas: start no faster than sonic at the narrowest place, which is also close to the answer when the flow is choked
        const zi = this.zb.findIndex(b => b.type === 'pressure-inlet'),
          top = this.sonicLimit(this.ex[zi].T(this.env(this.m.zones[zi].start)));
        let q = 0;
        for (let c = 0; c < nc; c++) q = Math.max(q, Math.hypot(G[3 * c], G[3 * c + 1], G[3 * c + 2]));
        if (q > top) for (let i = 0; i < G.length; i++) G[i] *= top / q;
      }
      for (let i = 0; i < this.nb; i++) if (this.kind[i] === INLET) mx = Math.max(mx, Math.hypot(this.ub[i], this.vb[i], this.wb[i]));
      for (let c = 0; c < nc; c++) {
        let x = G[3 * c],
          y = G[3 * c + 1],
          z = G[3 * c + 2];
        const q = Math.hypot(x, y, z),
          L = 4 * mx * (this.m.axi ? 6 : 1);
        if (q > L) {
          x *= L / q;
          y *= L / q;
          z *= L / q;
        }
        this.u[c] = x;
        this.v[c] = y;
        this.w[c] = z;
      }
      this.applyBC();
    }
    // loss-free outlet speed for the largest total-to-static pressure drop between pressure inlets and outlets
    idealSpeed() {
      const m = this.m;
      let hi = -1e300,
        lo = 1e300,
        T0 = 300;
      m.zones.forEach((z, q) => {
        const t = this.zb[q].type,
          e = this.env(z.start);
        if (t === 'pressure-inlet') {
          hi = Math.max(hi, this.ex[q].p0(e));
          T0 = this.ex[q].T(e);
        } else if (t === 'pressure-outlet') lo = Math.min(lo, this.ex[q].p(e));
      });
      if (!(hi > lo) || lo > 1e299) return 0;
      if (!this.comp) return Math.sqrt((2 * (hi - lo)) / this.rho[0]);
      const pop = this.s_.general.pop,
        gm = this.gamma(),
        r = Math.max(0.1, (lo + pop) / (hi + pop)),
        cp = this.s_.material.cp;
      return Math.min(Math.sqrt(2 * cp * T0 * (1 - Math.pow(r, (gm - 1) / gm))), 0.95 * Math.sqrt((2 * cp * T0 * (gm - 1)) / (gm + 1)));
    }
    /* Pressure inlet: static pressure falls as the entering flow speeds up (total pressure is fixed), so the face speed and the
       face pressure are solved together. D is the momentum coefficient of the cell; returns the normal speed (negative = inflow). */
    totalPressureFace(f, D, keep = 0) {
      const m = this.m,
        i = f - m.nInt,
        c = m.owner[f],
        g = this.g,
        E = this.ex[this.bz[i]],
        e = this.env(f),
        G = this.gr.pm,
        S = this.Sm[f] || 1e-300,
        K = D * this.gD[f],
        q = this.u[c] * g.Sx[f] + this.v[c] * g.Sy[f] + this.w[c] * g.Sz[f] + keep,
        pe = this.p[c] + (G ? G[3 * c] * this.rPx[f] + G[3 * c + 1] * this.rPy[f] + G[3 * c + 2] * this.rPz[f] : 0),
        lim = this.comp ? this.sonicLimit(E.T(e)) : 1e300;
      let u = Math.max(-lim, Math.min(0, this.md[f] / (this.rhob[i] * S)));
      for (let k = 0; k < 12; k++) {
        this.totalState(i, E, e, u);
        const F = S * u - q + K * (this.pb[i] - pe),
          du = F / (S + K * this.rhob[i] * Math.abs(u));
        u = Math.max(-lim, u - du);
        if (Math.abs(du) < 1e-7 * (Math.abs(u) + 1e-9)) break;
      }
      this.totalState(i, E, e, Math.min(u, 0));
      return u;
    }
    sonicLimit(T0) {
      const gm = this.gamma();
      return 0.999 * Math.sqrt((2 * this.s_.material.cp * T0 * (gm - 1)) / (gm + 1));
    }
    // static pressure, temperature and density at a pressure-inlet face for normal speed u (zero for outflow)
    totalState(i, E, e, u) {
      const M = this.s_.material,
        T0 = E.T(e),
        p0 = E.p0(e);
      u = Math.min(u, 0);
      if (this.comp) {
        const gm = this.gamma(),
          pop = this.s_.general.pop,
          T = T0 - (u * u) / 2 / M.cp;
        this.Tb[i] = T;
        this.pb[i] = (p0 + pop) * Math.pow(T / T0, gm / (gm - 1)) - pop;
        this.rhob[i] = (this.pb[i] + pop) / (this.R * T);
      } else {
        this.Tb[i] = T0;
        this.pb[i] = p0 - 0.5 * this.rhob[i] * u * u;
      }
    }
    props(al, force) {
      const M = this.s_.material,
        nc = this.m.nc,
        pop = this.s_.general.pop,
        { rho, mu, T, p } = this;
      if (this.comp)
        for (let c = 0; c < nc; c++) {
          const r = Math.max(p[c] + pop, 0.02 * pop) / (this.R * T[c]);
          rho[c] = force ? r : rho[c] + al * (r - rho[c]);
        }
      else if (force || rho[0] !== M.rho) rho.fill(M.rho);
      if (this.inv) mu.fill(1e-30);
      else if (M.muModel === 'sutherland')
        for (let c = 0; c < nc; c++) mu[c] = (1.716e-5 * Math.pow(T[c] / 273.11, 1.5) * (273.11 + 110.56)) / (T[c] + 110.56);
      else if (M.muModel === 'power-law' && this.gr.u) {
        const S = this.strain();
        for (let c = 0; c < nc; c++) mu[c] = Math.min(1e3 * M.mu, Math.max(1e-3 * M.mu, M.mu * Math.pow(Math.max(S[c], 1e-4), M.n - 1)));
      } else mu.fill(M.mu);
      this.hook('props', al, force);
    }
    inletU(first) {
      const m = this.m,
        g = this.g;
      m.zones.forEach((z, q) => {
        const b = this.zb[q],
          E = this.ex[q];
        if (!['velocity-inlet', 'mass-flow-inlet', 'far-field'].includes(b.type)) return;
        let A = 0;
        if (b.type === 'mass-flow-inlet') for (let f = z.start; f < z.start + z.count; f++) A += this.Sm[f] * this.rhob[f - m.nInt];
        for (let f = z.start; f < z.start + z.count; f++) {
          const i = f - m.nInt,
            e = this.env(f),
            S = this.Sm[f] || 1e-300;
          if (b.type === 'far-field') {
            const c = Math.sqrt(this.gamma() * this.R * E.T(e)),
              dx = E.dx(e),
              dy = E.dy(e),
              dz = this.two ? 0 : E.dz(e),
              l = Math.hypot(dx, dy, dz) || 1,
              U = (E.M(e) * c) / l;
            this.ub[i] = U * dx;
            this.vb[i] = U * dy;
            this.wb[i] = U * dz;
          } else if (b.mode === 'components' && b.type === 'velocity-inlet') {
            this.ub[i] = E.u(e);
            this.vb[i] = E.v(e);
            this.wb[i] = this.two ? 0 : E.w(e);
          } else {
            const U = b.type === 'mass-flow-inlet' ? E.mdot(e) / (A || 1) : E.U(e);
            this.ub[i] = (-U * g.Sx[f]) / S;
            this.vb[i] = (-U * g.Sy[f]) / S;
            this.wb[i] = (-U * g.Sz[f]) / S;
          }
        }
      });
      this.hook('inlet');
    }
    gamma() {
      const c = this.s_.material.cp;
      return c / (c - this.R);
    }
    /* ---------- boundary values ---------- */
    applyBC() {
      const m = this.m,
        g = this.g,
        { nInt, owner } = m,
        M = this.s_.material,
        visc = this.fam,
        pop = this.s_.general.pop,
        en = this.s_.models.energy;
      this.inletU();
      m.zones.forEach((z, q) => {
        const b = this.zb[q],
          E = this.ex[q],
          K = KIND[b.type];
        for (let f = z.start; f < z.start + z.count; f++) {
          const i = f - nInt,
            c = owner[f],
            S = this.Sm[f] || 1e-300,
            nx = g.Sx[f] / S,
            ny = g.Sy[f] / S,
            nz = g.Sz[f] / S;
          let fix = 0;
          if (K === WALL) {
            const e = this.env(f);
            let U = 0,
              V = 0,
              W = 0;
            if (b.motion === 'moving') {
              U = E.u(e);
              V = E.v(e);
              W = this.two ? 0 : E.w(e);
            } else if (b.motion === 'rotating') {
              const w = E.omega(e);
              if (this.two) {
                U = -w * (g.fy[f] - E.oy(e));
                V = w * (g.fx[f] - E.ox(e));
              } else {
                U = 0;
                V = -w * (g.fz[f] - E.oz(e));
                W = w * (g.fy[f] - E.oy(e));
              }
            }
            let uw = 0; // normal speed of the wall itself, only non-zero in rotating zones
            const spin = this.spin && this.spin[m.cellZone[c]];
            if (spin && b.motion === 'fixed' && b.frame !== 'lab') {
              [U, V, W] = spin.at(g.fx[f], g.fy[f], g.fz[f]);
              uw = U * nx + V * ny + W * nz;
            }
            if (b.slip === 'slip' || this.inv) {
              const un = this.u[c] * nx + this.v[c] * ny + this.w[c] * nz - uw;
              U = this.u[c] - un * nx;
              V = this.v[c] - un * ny;
              W = this.w[c] - un * nz;
            }
            if (this.ale) [U, V, W] = this.ale.wall(i, nx, ny, nz, U, V, W, b.slip === 'slip' || this.inv);
            this.ub[i] = U;
            this.vb[i] = V;
            this.wb[i] = W;
            this.kb[i] = this.k[c];
            this.eb[i] = this.e[c];
            this.ntb[i] = 0;
            if (en && this.tx) {
              this.Tb[i] = this.tx.Tw[i];
              this.q[i] = this.tx.q[i];
              fix = 4;
            } else if (en) {
              const G = (this.gamb[i] * M.cp * this.gD[f]) / S,
                Tn = this.T[c] + (this.gr.T ? this.along(this.gr.T, f, c) : 0); // temperature straight behind the face centre
              if (b.thermal === 'temp') {
                this.Tb[i] = E.T(e);
                fix = 1;
              } else if (b.thermal === 'convection') {
                const h = E.h(e);
                this.Tb[i] = (G * Tn + h * E.Tinf(e)) / (G + h || 1);
                fix = 1;
              } else {
                const qw = E.q(e);
                this.q[i] = qw;
                this.Tb[i] = Tn + (G > 0 ? qw / G : 0);
              }
            } else this.Tb[i] = this.T[c];
            if (b.sbc === 'value') {
              this.sb[i] = E.s(e);
              fix |= 2;
            } else this.sb[i] = this.s[c];
            this.pb[i] = this.pbx(f);
          } else if (K === SYM) {
            const un = this.u[c] * nx + this.v[c] * ny + this.w[c] * nz;
            this.ub[i] = this.u[c] - un * nx;
            this.vb[i] = this.v[c] - un * ny;
            this.wb[i] = this.w[c] - un * nz;
            for (const k of ['T', 'k', 'e', 'nt', 's']) this[k + 'b'][i] = this[k][c];
            this.pb[i] = this.pbx(f);
          } else if (K === OUTF) {
            this.ub[i] = this.u[c];
            this.vb[i] = this.v[c];
            this.wb[i] = this.w[c];
            for (const k of ['T', 'k', 'e', 'nt', 's']) this[k + 'b'][i] = this[k][c];
            this.pb[i] = this.pbx(f);
          } else {
            const e = this.env(f),
              inflow = K === INLET || K === FAR || this.md[f] < 0;
            let U = this.ub[i],
              V = this.vb[i],
              W = this.wb[i];
            let Tin = null;
            if (K === FAR) {
              const gm = this.gamma(),
                Tf = E.T(e),
                pf = E.p(e),
                cf = Math.sqrt(gm * this.R * Tf),
                c0 = Math.sqrt(gm * this.R * this.T[c]),
                un = this.u[c] * nx + this.v[c] * ny + this.w[c] * nz,
                uf = U * nx + V * ny + W * nz;
              if (uf <= -0.999 * cf) {
                // faster than sound coming in: everything is set outside
                this.pb[i] = pf;
                this.fix[i] = 255;
              } else if (un >= c0) {
                // faster than sound going out: everything comes from inside
                this.pb[i] = this.pbx(f);
                this.ub[i] = this.u[c];
                this.vb[i] = this.v[c];
                this.wb[i] = this.w[c];
                this.fix[i] = 1;
                for (const k of ['T', 'k', 'e', 'nt', 's']) this[k + 'b'][i] = this[k][c];
                continue;
              } else {
                // one pressure wave travels each way (Riemann invariants): speed and sound speed on the boundary follow from both
                const Rp = un + (2 * c0) / (gm - 1),
                  Rm = uf - (2 * cf) / (gm - 1),
                  w = 0.5 * (Rp + Rm),
                  cb = Math.max(0.2 * cf, 0.25 * (gm - 1) * (Rp - Rm)),
                  Tn = (cb * cb) / (gm * this.R),
                  k = gm / (gm - 1);
                this.fix[i] = 2;
                // The pressure here answers the speed of one iteration ago. In slow air it answers so strongly that each correction overshoots
                // the last one (below about Mach 0.35), so there it only goes part of the way. The settled answer is the same.
                const gain = this.have && this.DU ? (0.5 * this.rho[c] * c0 * this.DU[c] * this.gD[f]) / S : 0,
                  part = gain > 0.35 ? 0.35 / gain : 1,
                  was = this.pb[i];
                if (w < 0) {
                  this.pb[i] = (pf + pop) * Math.pow(Tn / Tf, k) - pop;
                  if (part < 1) this.pb[i] = was + part * (this.pb[i] - was);
                  Tin = Tn;
                  U = this.ub[i] = U + (w - uf) * nx;
                  V = this.vb[i] = V + (w - uf) * ny;
                  W = this.wb[i] = W + (w - uf) * nz;
                } else {
                  this.pb[i] = Math.max(this.p[c] + pop, 0.02 * pop) * Math.pow(Tn / this.T[c], k) - pop;
                  if (part < 1) this.pb[i] = was + part * (this.pb[i] - was);
                  this.ub[i] = this.u[c] + (w - un) * nx;
                  this.vb[i] = this.v[c] + (w - un) * ny;
                  this.wb[i] = this.w[c] + (w - un) * nz;
                  for (const q of ['k', 'e', 'nt', 's']) this[q + 'b'][i] = this[q][c];
                  this.Tb[i] = Tn;
                  continue;
                }
              }
            } else if (K === POUT) {
              const sup = this.comp && this.u[c] * nx + this.v[c] * ny + this.w[c] * nz > Math.sqrt(this.gamma() * this.R * this.T[c]);
              this.pb[i] = sup ? this.pbx(f) : E.p(e);
              this.fix[i] = sup ? 1 : 2;
              const un = this.md[f] / (this.rhob[i] * S || 1e-300);
              if (this.md[f] < 0) {
                U = un * nx;
                V = un * ny;
                W = un * nz;
              } else {
                U = this.u[c];
                V = this.v[c];
                W = this.w[c];
              }
              if (this.ale && this.md[f] < 0) {
                U += (this.ale.mf[f] / S) * nx;
                V += (this.ale.mf[f] / S) * ny;
                W += (this.ale.mf[f] / S) * nz;
              }
              this.ub[i] = U;
              this.vb[i] = V;
              this.wb[i] = W;
            } else if (K === PIN) {
              const un = Math.max(this.comp ? -this.sonicLimit(E.T(e)) : -1e300, Math.min(0, this.md[f] / (this.rhob[i] * S)));
              this.totalState(i, E, e, un);
              this.fix[i] = 2;
              U = this.ub[i] = un * nx;
              V = this.vb[i] = un * ny;
              W = this.wb[i] = un * nz;
            } else this.pb[i] = this.pbx(f);
            if (inflow) {
              if (Tin !== null) this.Tb[i] = Tin;
              else if (K !== PIN || !this.comp) this.Tb[i] = E.T(e);
              this.sb[i] = E.s(e);
              if (this.turb) {
                const q2 = Math.max(U * U + V * V + W * W, K === POUT || K === PIN ? (0.5 * (this.Uref || 0)) ** 2 : 0, 1e-12),
                  TI = E.TI(e) / 100,
                  mr = E.mr(e),
                  nu = this.mub[i] / this.rhob[i] || M.mu / M.rho,
                  k = Math.max(1.5 * q2 * TI * TI, 1e-14);
                this.kb[i] = k;
                this.eb[i] = visc === 'sst' ? k / (nu * mr) : (CMU * k * k) / (nu * mr);
                this.ntb[i] = nu * nuTilda(mr);
              }
            } else for (const k of ['T', 'k', 'e', 'nt', 's']) this[k + 'b'][i] = this[k][c];
            continue;
          }
          this.fix[i] = fix;
        }
      });
      this.hook('bc');
      for (let f = nInt; f < m.nf; f++) {
        const i = f - nInt,
          c = owner[f];
        this.rhob[i] = this.comp ? Math.max(this.pb[i] + pop, 0.02 * pop) / (this.R * this.Tb[i]) : this.rho[c];
        this.mub[i] = this.mu[c];
        const k = this.kind[i];
        if (k === INLET || (k === FAR && this.fix[i] === 255))
          this.md[f] = this.rhob[i] * (this.ub[i] * g.Sx[f] + this.vb[i] * g.Sy[f] + this.wb[i] * g.Sz[f]);
        else if (k === WALL || k === SYM) this.md[f] = 0;
        if (this.ale && (k === INLET || (k === FAR && this.fix[i] === 255))) this.md[f] -= this.rhob[i] * this.ale.mf[f];
      }
      this.hook('phases'); // free surface: density, viscosity and mass flux of the mixture at the boundary
      this.wallVisc();
      this.hook('boundary');
    }
    pbx(f) {
      if (this.vofWall) return this.vofWall[f - this.m.nInt];
      const c = this.m.owner[f],
        G = this.shock ? this.gr.pl : this.gr.p;
      return G ? this.p[c] + G[3 * c] * this.rPx[f] + G[3 * c + 1] * this.rPy[f] + G[3 * c + 2] * this.rPz[f] : this.p[c];
    }
    // Pressure force on every cell: sum of face pressure times face area, so momentum is conserved exactly.
    // Face pressure is the mean of the linear extrapolations from both sides, or the plain weighted mean where shocks can form,
    // because that always lies between its neighbours.
    pressureForce(G) {
      const m = this.m,
        { nc, nInt, nf, owner, neigh } = m,
        { p, pb, fw, rPx, rPy, rPz, rNx, rNy, rNz } = this,
        plain = this.shock,
        { Sx, Sy, Sz, V } = this.g,
        [, Py] = this.pS,
        F = this.fp || (this.fp = new Float64Array(3 * nc));
      F.fill(0);
      for (let f = 0; f < nInt; f++) {
        const P = owner[f],
          N = neigh[f],
          a = 3 * P,
          b = 3 * N,
          q = plain
            ? fw[f] * p[P] + (1 - fw[f]) * p[N]
            : 0.5 * (p[P] + G[a] * rPx[f] + G[a + 1] * rPy[f] + G[a + 2] * rPz[f] + p[N] + G[b] * rNx[f] + G[b + 1] * rNy[f] + G[b + 2] * rNz[f]);
        const x = q * Sx[f],
          y = q * (m.axi ? Py[f] : Sy[f]),
          z = q * Sz[f];
        F[a] += x;
        F[a + 1] += y;
        F[a + 2] += z;
        F[b] -= x;
        F[b + 1] -= y;
        F[b + 2] -= z;
      }
      if (this.jf) this.jumpForce(F, plain); // each side of a fan or filter feels its own pressure
      for (let f = nInt; f < nf; f++) {
        const a = 3 * owner[f],
          q = pb[f - nInt];
        F[a] += q * Sx[f];
        F[a + 1] += q * (m.axi ? Py[f] : Sy[f]);
        F[a + 2] += q * Sz[f];
      }
      // axisymmetric: the hoop term cancels the change of ring area, which leaves the flat-area sum times the ring length
      if (m.axi) for (let c = 0; c < nc; c++) F[3 * c + 1] *= V[c] / this.pV[c];
      // the matching mean gradient, used again when face fluxes are smoothed (the two must agree or thin cells ring)
      const H = this.gr.pm || (this.gr.pm = new Float64Array(3 * nc));
      for (let c = 0; c < nc; c++) {
        const w = 1 / V[c];
        H[3 * c] = F[3 * c] * w;
        H[3 * c + 1] = F[3 * c + 1] * w;
        H[3 * c + 2] = F[3 * c + 2] * w;
      }
      return F;
    }
    // effective viscosity and conductivity at each boundary face, with wall laws
    wallVisc() {
      const m = this.m,
        { nInt, nf, owner } = m,
        M = this.s_.material,
        visc = this.fam,
        g = this.g;
      if (!this.mw) this.mw = new Float64Array(this.nb);
      if (!this.ys) {
        this.ys = new Float64Array(this.nb); // distance of the first cell in wall units, by the velocity scale the wall law uses
        this.ws = new Float64Array(this.nb); // slope of wall shear against speed, less one
      }
      this.ws.fill(0);
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          c = owner[f],
          mu = this.mu[c];
        if (this.kind[i] !== WALL) {
          this.mw[i] = mu + this.mut[c];
          this.gamb[i] = (this.inv ? 0 : M.kt / M.cp) + this.mut[c] / M.Prt;
          continue;
        }
        const S = this.Sm[f] || 1e-300,
          y = S / this.gD[f],
          r = this.rho[c];
        let mw = mu,
          kw = this.inv ? 0 : M.kt / M.cp;
        if (this.turb && this.zb[this.bz[i]].slip !== 'slip') {
          const nx = g.Sx[f] / S,
            ny = g.Sy[f] / S,
            nz = g.Sz[f] / S;
          let du = this.u[c] - this.ub[i],
            dv = this.v[c] - this.vb[i],
            dw = this.w[c] - this.wb[i];
          const dn = du * nx + dv * ny + dw * nz,
            Ut = Math.max(Math.hypot(du - dn * nx, dv - dn * ny, dw - dn * nz), 1e-12),
            nu = mu / r;
          const Ew = this.rgh ? this.rgh(i, c, y, nu) : E_WALL; // lower for rough walls
          let yp, ut;
          if (visc === 'sa' || visc === 'les') {
            ut = this.utau[i] || Math.sqrt((nu * Ut) / y);
            for (let k = 0; k < 8; k++) {
              const up = Ut / ut,
                ku = Math.min(KAPPA * up, 50),
                ex = Math.exp(ku),
                F = up - (y * ut) / nu + (ex - 1 - ku * (1 + (ku / 2) * (1 + ku / 3))) / Ew,
                dF = -up / ut - y / nu - (((KAPPA * up) / ut) * (ex - 1 - ku - (ku * ku) / 2)) / Ew,
                n = ut - F / dF;
              const q = Math.max(n, ut * 0.3);
              if (Math.abs(q - ut) < 1e-6 * ut) {
                ut = q;
                break;
              }
              ut = q;
            }
            mw = Math.max(mu, (r * ut * ut * y) / Ut);
            yp = (y * ut) / nu;
            if (yp > 1) {
              const up = Ut / ut,
                ku = Math.min(KAPPA * up, 50);
              this.ws[i] = Math.max(2 / (1 + yp / (up * (1 + (KAPPA * (Math.exp(ku) - 1 - ku - (ku * ku) / 2)) / Ew))) - 1, 0);
            }
          } else if (this.sstw && !this.rgh) {
            // velocity scale: from the speed, or from k where that is larger (separated and reattaching flow)
            const uu = (SSTW.y((Ut * y) / nu) * nu) / y,
              uk = Math.pow(CMU, 0.25) * Math.sqrt(Math.max(this.k[c], 0)),
              us = Math.max(uu, uk),
              ys = (y * us) / nu,
              Pr = (mu * M.cp) / M.kt,
              q = (0.01 * (Pr * ys) ** 4) / (1 + 5 * Pr ** 3 * ys);
            mw = (mu * ys) / SSTW.u(ys);
            ut = Math.sqrt((mw * Ut) / y / r);
            this.ys[i] = ys;
            if (uu >= uk) this.ws[i] = Math.max(2 / (1 + Math.log(SSTW.u(1.05 * ys) / SSTW.u(ys)) / Math.log(1.05)) - 1, 0);
            this.utau[i] = ut;
            this.yp[i] = (y * ut) / nu;
            this.mw[i] = mw;
            // heat: Kader's smooth temperature law
            const tp =
              Pr * ys * Math.exp(-q) +
              (q > 1e-3 ? (2.12 * Math.log(1 + ys) + (3.85 * Math.cbrt(Pr) - 1.3) ** 2 + 2.12 * Math.log(Pr)) * Math.exp(-1 / q) : 0);
            this.gamb[i] = this.inv ? 0 : (mu * ys) / Math.max(tp, 1e-12);
            continue;
          } else {
            const us = Math.pow(CMU, 0.25) * Math.sqrt(Math.max(this.k[c], 0));
            yp = (y * us) / nu;
            if (visc !== 'sst') yp = Math.max(yp, 11.225);
            if (yp > 11.225) mw = (mu * yp * KAPPA) / Math.log(Ew * yp);
            ut = Math.sqrt((mw * Ut) / y / r);
            this.us = us;
            if (yp <= 11.225 || visc === 'sst') {
              const yv = (y * ut) / nu;
              if (yv < 11.225) yp = yv;
            }
          }
          this.utau[i] = ut;
          this.yp[i] = yp;
          if (yp > 11.225) {
            const Pr = (mu * M.cp) / M.kt,
              Pf = 9.24 * (Math.pow(Pr / M.Prt, 0.75) - 1) * (1 + 0.28 * Math.exp((-0.007 * Pr) / M.Prt));
            kw = Math.max(kw, (mu * yp) / (M.Prt * (Math.log(Ew * yp) / KAPPA + Pf)));
          }
        } else {
          const du = this.u[c] - this.ub[i],
            dv = this.v[c] - this.vb[i],
            dw = this.w[c] - this.wb[i];
          this.utau[i] = Math.sqrt((mu * Math.hypot(du, dv, dw)) / y / r);
          this.yp[i] = (y * this.utau[i] * r) / mu;
          if (this.zb[this.bz[i]].slip === 'slip' || this.inv) mw = 0;
        }
        this.mw[i] = mw;
        this.gamb[i] = kw;
      }
    }
    // omega and production of k in the first cell, from the SST table
    sstWall(i, c, y, nu, r) {
      const ys = this.ys[i],
        us = (ys * nu) / y;
      this.pin[c] += (SSTW.w(ys) * us * us) / nu;
      this.Gk[c] += (r * SSTW.p(ys) * this.utau[i] ** 4) / nu;
    }
    /* ---------- gradients ---------- */
    grad(name, phi, phib, lim) {
      const { nc, nInt, nf, owner, neigh } = this.m,
        G = this.gr[name] || (this.gr[name] = new Float64Array(3 * nc));
      G.fill(0);
      if (this.s_.methods.grad === 'gg') {
        const [X, Y, Z] = this.pS,
          V = this.pV;
        for (let f = 0; f < nInt; f++) {
          const P = 3 * owner[f],
            N = 3 * neigh[f],
            v = this.fw[f] * phi[owner[f]] + (1 - this.fw[f]) * phi[neigh[f]];
          G[P] += v * X[f];
          G[P + 1] += v * Y[f];
          G[P + 2] += v * Z[f];
          G[N] -= v * X[f];
          G[N + 1] -= v * Y[f];
          G[N + 2] -= v * Z[f];
        }
        for (let f = nInt; f < nf; f++) {
          const P = 3 * owner[f],
            v = phib[f - nInt];
          G[P] += v * X[f];
          G[P + 1] += v * Y[f];
          G[P + 2] += v * Z[f];
        }
        if (this.jf && (phi === this.p || phi.jump)) this.jumpGrad(G, phi, true);
        for (let c = 0; c < nc; c++) {
          G[3 * c] /= V[c];
          G[3 * c + 1] /= V[c];
          G[3 * c + 2] /= V[c];
        }
      } else {
        const { dx, dy, dz, M, rPx, rPy, rPz } = this;
        for (let f = 0; f < nInt; f++) {
          const x = dx[f],
            y = dy[f],
            z = dz[f],
            w = (phi[neigh[f]] - phi[owner[f]]) / (x * x + y * y + z * z),
            P = 3 * owner[f],
            N = 3 * neigh[f];
          G[P] += w * x;
          G[P + 1] += w * y;
          G[P + 2] += w * z;
          G[N] += w * x;
          G[N + 1] += w * y;
          G[N + 2] += w * z;
        }
        for (let f = nInt; f < nf; f++) {
          const x = rPx[f],
            y = rPy[f],
            z = rPz[f],
            w = (phib[f - nInt] - phi[owner[f]]) / (x * x + y * y + z * z),
            P = 3 * owner[f];
          G[P] += w * x;
          G[P + 1] += w * y;
          G[P + 2] += w * z;
        }
        if (this.jf && (phi === this.p || phi.jump)) this.jumpGrad(G, phi, false);
        for (let c = 0; c < nc; c++) {
          const k = 6 * c,
            q = 3 * c,
            a = G[q],
            b = G[q + 1],
            d = G[q + 2];
          G[q] = M[k] * a + M[k + 1] * b + M[k + 2] * d;
          G[q + 1] = M[k + 1] * a + M[k + 3] * b + M[k + 4] * d;
          G[q + 2] = M[k + 2] * a + M[k + 4] * b + M[k + 5] * d;
        }
      }
      if (lim) this.limit(G, phi, phib, lim === 2);
      return G;
    }
    limit(G, phi, phib, strict) {
      // Venkatakrishnan, or strictly monotone for turbulence quantities
      const { nc, nInt, nf, owner, neigh } = this.m,
        mn = Float64Array.from(phi),
        mx = Float64Array.from(phi),
        L = new Float64Array(nc).fill(1);
      let lo = 1e300,
        hi = -1e300;
      for (let f = 0; f < nInt; f++) {
        const a = phi[owner[f]],
          b = phi[neigh[f]],
          P = owner[f],
          N = neigh[f];
        if (b < mn[P]) mn[P] = b;
        if (b > mx[P]) mx[P] = b;
        if (a < mn[N]) mn[N] = a;
        if (a > mx[N]) mx[N] = a;
      }
      for (let f = nInt; f < nf; f++) {
        const b = phib[f - nInt],
          P = owner[f];
        if (b < mn[P]) mn[P] = b;
        if (b > mx[P]) mx[P] = b;
      }
      for (let c = 0; c < nc; c++) {
        if (phi[c] < lo) lo = phi[c];
        if (phi[c] > hi) hi = phi[c];
      }
      const e2 = (this.limTol * (hi - lo)) ** 2 + 1e-60,
        go = (c, x, y, z) => {
          const d = G[3 * c] * x + G[3 * c + 1] * y + G[3 * c + 2] * z;
          if (d * d < 1e-60) return;
          const D = d > 0 ? mx[c] - phi[c] : mn[c] - phi[c],
            v = strict
              ? Math.min(1, Math.min(mx[c] - phi[c], phi[c] - mn[c]) / Math.abs(d))
              : (D * D + e2 + 2 * d * D) / (D * D + 2 * d * d + D * d + e2);
          if (v < L[c]) L[c] = v;
        };
      for (let f = 0; f < nInt; f++) {
        go(owner[f], this.rPx[f], this.rPy[f], this.rPz[f]);
        go(neigh[f], this.rNx[f], this.rNy[f], this.rNz[f]);
      }
      for (let f = nInt; f < nf; f++) go(owner[f], this.rPx[f], this.rPy[f], this.rPz[f]);
      for (let c = 0; c < nc; c++) {
        G[3 * c] *= L[c];
        G[3 * c + 1] *= L[c];
        G[3 * c + 2] *= L[c];
      }
    }
    /* Omega falls as 1/y^2 beside a wall and as 1/y further out, far too steeply for the usual straight-line face rule: on ordinary wall meshes
       that rule reads friction 4 to 10% low. omFace() gives the diffusivity at each interior face that carries the flux of the true power law between
       the two cells, and omCell the ratio of the cell average of omega^2 to its centre value. Both tend to the plain scheme away from walls. */
    omFace(gam) {
      const { nc, nInt, nf, owner, neigh } = this.m,
        { wd, e, mu, rho, fw } = this,
        g = this.g,
        gf = this.omf || (this.omf = new Float64Array(nInt)),
        R = this.omr || (this.omr = new Float64Array(nc)),
        X = this.omx || (this.omx = new Float64Array(nc));
      if (this.wthFor !== wd) {
        // thickness of every cell across the wall-normal direction
        const wb = new Float64Array(nf - nInt);
        for (let f = nInt; f < nf; f++) wb[f - nInt] = this.kind[f - nInt] === WALL ? 0 : wd[owner[f]];
        const G = this.grad('wd', wd, wb),
          A = new Float64Array(nc);
        for (let f = 0; f < nf; f++) {
          const P = owner[f];
          A[P] += 0.5 * Math.abs(g.Sx[f] * G[3 * P] + g.Sy[f] * G[3 * P + 1] + g.Sz[f] * G[3 * P + 2]);
          if (f < nInt) {
            const N = neigh[f];
            A[N] += 0.5 * Math.abs(g.Sx[f] * G[3 * N] + g.Sy[f] * G[3 * N + 1] + g.Sz[f] * G[3 * N + 2]);
          }
        }
        this.wth = new Float64Array(nc);
        for (let c = 0; c < nc; c++) this.wth[c] = A[c] > 0 ? (g.V[c] / A[c]) * Math.hypot(G[3 * c], G[3 * c + 1], G[3 * c + 2]) : 0;
        this.wthFor = wd;
      }
      X.fill(1);
      for (let f = 0; f < nInt; f++) {
        const P = owner[f],
          N = neigh[f],
          x = fw[f];
        gf[f] = x * gam[P] + (1 - x) * gam[N];
        const p = wd[P] < wd[N] ? P : N,
          q = p === P ? N : P,
          d1 = wd[p],
          d2 = wd[q],
          L = Math.hypot(this.dx[f], this.dy[f], this.dz[f]);
        if (!(d2 > 1.01 * d1) || !(e[p] > e[q]) || d2 - d1 < 0.5 * L) continue;
        const df = x * wd[P] + (1 - x) * wd[N],
          n = Math.min(Math.log(e[p] / e[q]) / Math.log(d2 / d1), 2.2),
          ex = (n * e[p] * Math.pow(d1 / df, n)) / df,
          k = Math.min(Math.max((ex * (d2 - d1)) / (e[p] - e[q]), 0.3), 1.5),
          al = Math.min((d2 - d1) / L, 1);
        gf[f] *= 1 + al * al * (k - 1);
        if (n < X[q] || X[q] === 1) X[q] = n;
      }
      for (let c = 0; c < nc; c++) {
        const d = wd[c],
          h = 0.5 * Math.min(this.wth[c], 1.8 * d),
          W = Math.min((6 * mu[c]) / (0.075 * rho[c] * d * d * e[c]), 1),
          q = 2 * X[c];
        R[c] = 1;
        if (W < 0.01 || h < 0.02 * d || q < 1.2) continue;
        R[c] = 1 + W * (((Math.pow(d - h, 1 - q) - Math.pow(d + h, 1 - q)) / (q - 1) / (2 * h)) * Math.pow(d, q) - 1);
      }
      return gf;
    }
    strain() {
      const { nc } = this.m,
        { sx: S } = this,
        a = this.gr.u,
        b = this.gr.v,
        c = this.gr.w;
      if (!a) return S.fill(0);
      for (let i = 0; i < nc; i++) {
        const q = 3 * i;
        let s = 2 * (a[q] ** 2 + b[q + 1] ** 2 + c[q + 2] ** 2) + (a[q + 1] + b[q]) ** 2 + (a[q + 2] + c[q]) ** 2 + (b[q + 2] + c[q + 1]) ** 2;
        if (this.m.axi) s += 2 * (this.v[i] / this.g.cy[i]) ** 2;
        S[i] = Math.sqrt(s);
      }
      return S;
    }
    vort() {
      const { nc } = this.m,
        S = this.sy,
        a = this.gr.u,
        b = this.gr.v,
        c = this.gr.w;
      for (let i = 0; i < nc; i++) {
        const q = 3 * i;
        S[i] = Math.hypot(b[q] - a[q + 1], c[q] - a[q + 2], c[q + 1] - b[q + 2]);
      }
      return S;
    }
    /* ---------- one SIMPLE iteration ---------- */
    timeCoef() {
      // weights of the new and the two old time levels; the second-order formula allows steps of unequal length
      if (!this.tr) return [0, 0, 0];
      const h = this.dtNow || this.s_.run.dt;
      if (this.s_.methods.time === 'second' && this.levels > 1 && this.old2) {
        const q = h / this.dtWas;
        return [(1 + 2 * q) / ((1 + q) * h), (1 + q) / h, (-q * q) / ((1 + q) * h)];
      }
      return [1 / h, 1 / h, 0]; // first step after a start or after opening a saved run: only one older state to lean on
    }
    saveOld(first) {
      const o = this.old,
        n = this.old2,
        S = {};
      for (const k of ['u', 'v', 'w', 'T', 'k', 'e', 'nt', 's', 'rho', 'p', 'uf', 'ubar'])
        (S[k] = n ? n[k] : new Float64Array(this[k].length)), S[k].set(this[k]);
      this.old2 = first ? null : o;
      this.old = S;
    }
    iterate() {
      for (const x of MR.ext) if (x.iterate && (!x.active || x.active(this))) return x.iterate(this);
      const m = this.m,
        { nc, nInt, nf, owner, neigh } = m,
        g = this.g,
        { u, v, w, p, md, a, diag: d, bu, bv, bw, gD } = this,
        me = this.s_.methods,
        ct = this.s_.controls,
        M = this.s_.material,
        res = {};
      const V = g.V,
        [t0, t1, t2] = this.timeCoef(),
        o1 = this.old,
        o2 = this.old2 || this.old,
        three = !this.two;
      this.hook('before', [t0, t1, t2]);
      if (this.tr || this.iter % 10 === 0 || this.comp) this.applyBC();
      const Gp = this.grad('p', p, this.pb);
      if (this.shock) this.grad('pl', p, this.pb, true);
      {
        const { pb, kind } = this;
        for (let f = nInt; f < nf; f++) {
          const i = f - nInt,
            k = kind[i];
          if (k === WALL || k === SYM || k === INLET || k === OUTF) pb[i] = this.pbx(f);
        }
      }
      this.grad('p', p, this.pb);
      const Gu = this.grad('u', u, this.ub, this.lim),
        Gv = this.grad('v', v, this.vb, this.lim),
        Gw = three ? this.grad('w', w, this.wb, this.lim) : this.gr.w || (this.gr.w = new Float64Array(3 * nc));
      if (M.muModel !== 'constant') this.props(1);
      /* momentum */
      d.fill(0);
      bu.fill(0);
      bv.fill(0);
      bw.fill(0);
      const ho = me.mom === 'first' ? 0 : me.mom === 'central' ? 2 : 1,
        full = this.turb || this.comp || M.muModel !== 'constant';
      for (let f = 0; f < nInt; f++) {
        const P = owner[f],
          N = neigh[f],
          F = md[f],
          wP = this.fw[f],
          wN = 1 - wP,
          mu = this.muf ? this.muf[f] : wP * (this.mu[P] + this.mut[P]) + wN * (this.mu[N] + this.mut[N]),
          D = mu * gD[f],
          aO = D + Math.max(-F, 0),
          aN = D + Math.max(F, 0);
        a[this.pO[f]] = -aO;
        a[this.pN[f]] = -aN;
        d[P] += aO;
        d[N] += aN;
        const p3 = 3 * P,
          n3 = 3 * N,
          tx = g.Sx[f] - gD[f] * this.dx[f],
          ty = g.Sy[f] - gD[f] * this.dy[f],
          tz = g.Sz[f] - gD[f] * this.dz[f];
        const ux = wP * Gu[p3] + wN * Gu[n3],
          uy = wP * Gu[p3 + 1] + wN * Gu[n3 + 1],
          uz = wP * Gu[p3 + 2] + wN * Gu[n3 + 2],
          vx = wP * Gv[p3] + wN * Gv[n3],
          vy = wP * Gv[p3 + 1] + wN * Gv[n3 + 1],
          vz = wP * Gv[p3 + 2] + wN * Gv[n3 + 2],
          wx = wP * Gw[p3] + wN * Gw[n3],
          wy = wP * Gw[p3 + 1] + wN * Gw[n3 + 1],
          wz = wP * Gw[p3 + 2] + wN * Gw[n3 + 2];
        let x = mu * (ux * tx + uy * ty + uz * tz),
          y = mu * (vx * tx + vy * ty + vz * tz),
          z = mu * (wx * tx + wy * ty + wz * tz);
        if (full) {
          const dv = this.comp ? (2 / 3) * (ux + vy + wz + (m.axi && g.fy[f] > 0 ? (wP * v[P] + wN * v[N]) / g.fy[f] : 0)) : 0;
          x += mu * (ux * g.Sx[f] + vx * g.Sy[f] + wx * g.Sz[f] - dv * g.Sx[f]);
          y += mu * (uy * g.Sx[f] + vy * g.Sy[f] + wy * g.Sz[f] - dv * g.Sy[f]);
          z += mu * (uz * g.Sx[f] + vz * g.Sy[f] + wz * g.Sz[f] - dv * g.Sz[f]);
        }
        if (ho) {
          let hx, hy, hz;
          if (F >= 0) {
            const X = this.rPx[f],
              Y = this.rPy[f],
              Z = this.rPz[f];
            hx = Gu[p3] * X + Gu[p3 + 1] * Y + Gu[p3 + 2] * Z;
            hy = Gv[p3] * X + Gv[p3 + 1] * Y + Gv[p3 + 2] * Z;
            hz = Gw[p3] * X + Gw[p3 + 1] * Y + Gw[p3 + 2] * Z;
          } else {
            const X = this.rNx[f],
              Y = this.rNy[f],
              Z = this.rNz[f];
            hx = Gu[n3] * X + Gu[n3 + 1] * Y + Gu[n3 + 2] * Z;
            hy = Gv[n3] * X + Gv[n3 + 1] * Y + Gv[n3 + 2] * Z;
            hz = Gw[n3] * X + Gw[n3 + 1] * Y + Gw[n3 + 2] * Z;
          }
          if (ho === 2) {
            const q = F >= 0 ? P : N,
              b = 0.9;
            hx = b * (wP * u[P] + wN * u[N] - u[q]) + (1 - b) * hx;
            hy = b * (wP * v[P] + wN * v[N] - v[q]) + (1 - b) * hy;
            hz = b * (wP * w[P] + wN * w[N] - w[q]) + (1 - b) * hz;
          }
          x -= F * hx;
          y -= F * hy;
          z -= F * hz;
        }
        bu[P] += x;
        bv[P] += y;
        bw[P] += z;
        bu[N] -= x;
        bv[N] -= y;
        bw[N] -= z;
      }
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          c = owner[f],
          k = this.kind[i],
          D = this.mw[i] * gD[f],
          S = this.Sm[f] || 1e-300,
          nx = g.Sx[f] / S,
          ny = g.Sy[f] / S,
          nz = g.Sz[f] / S;
        if (k === WALL || k === SYM) {
          if (k === WALL && !this.mw[i]) continue;
          const U = k === WALL ? this.ub[i] : 0,
            Y = k === WALL ? this.vb[i] : 0,
            Z = k === WALL ? this.wb[i] : 0,
            un = (u[c] - U) * nx + (v[c] - Y) * ny + (w[c] - Z) * nz;
          d[c] += D;
          if (k === WALL) {
            // wall shear grows faster than the speed under a wall law: follow its slope, or the first cell swings back and forth
            const E = D * this.ws[i];
            d[c] += E;
            bu[c] += D * (U + un * nx) + E * u[c];
            bv[c] += D * (Y + un * ny) + E * v[c];
            bw[c] += D * (Z + un * nz) + E * w[c];
          } else {
            bu[c] += D * (u[c] - un * nx);
            bv[c] += D * (v[c] - un * ny);
            bw[c] += D * (w[c] - un * nz);
          }
        } else {
          const F = md[f],
            q = (k === INLET || k === FAR ? D : 0) + Math.max(-F, 0);
          d[c] += q;
          bu[c] += q * this.ub[i];
          bv[c] += q * this.vb[i];
          bw[c] += q * this.wb[i];
          if (this.muf) {
            // strongly varying viscosity: keep the transposed part of the viscous stress on open boundaries too
            const j = 3 * c,
              t = this.mw[i];
            bu[c] += t * (Gu[j] * g.Sx[f] + Gv[j] * g.Sy[f] + Gw[j] * g.Sz[f]);
            bv[c] += t * (Gu[j + 1] * g.Sx[f] + Gv[j + 1] * g.Sy[f] + Gw[j + 1] * g.Sz[f]);
            bw[c] += t * (Gu[j + 2] * g.Sx[f] + Gv[j + 2] * g.Sy[f] + Gw[j + 2] * g.Sz[f]);
          }
        }
      }
      const zs = this.zsrc,
        cz = m.cellZone,
        gv = this.grav,
        bous = M.density === 'boussinesq';
      let sAll = zs.some(z => z.por || z.fx || z.fy || z.fz);
      const Fp = this.pressureForce(Gp);
      for (let c = 0; c < nc; c++) {
        const q = 3 * c;
        bu[c] -= Fp[q];
        bv[c] -= Fp[q + 1];
        bw[c] -= Fp[q + 2];
        if (gv) {
          const r = (bous ? -M.rho * M.beta * (this.T[c] - M.Tref) : this.rho[c] - this.rhoOp) * V[c];
          bu[c] += r * gv[0];
          bv[c] += r * gv[1];
          bw[c] += r * gv[2];
        }
        if (m.axi) {
          const h = ((full ? 2 : 1) * (this.mu[c] + this.mut[c]) * V[c]) / g.cy[c] ** 2;
          d[c] += h;
          bu[c] += h * u[c];
          if (this.comp) bv[c] += ((2 / 3) * (this.mu[c] + this.mut[c]) * V[c] * (Gu[q] + Gv[q + 1] + v[c] / g.cy[c])) / g.cy[c];
        }
        if (sAll) {
          const z = zs[cz[c]];
          if (z.por) {
            const U = Math.hypot(u[c], v[c], w[c]);
            d[c] += V[c] * (this.mu[c] * (+z.por.perm || 0) + 0.5 * this.rho[c] * (+z.por.C2 || 0) * U);
          }
          if (z.fx || z.fy || z.fz) {
            const e = { x: g.cx[c], y: g.cy[c], z: g.cz[c], t: this.time, u: u[c], v: v[c], w: w[c], T: this.T[c] };
            if (z.fx) bu[c] += V[c] * z.fx(e);
            if (z.fy) bv[c] += V[c] * z.fy(e);
            if (z.fz) bw[c] += V[c] * z.fz(e);
          }
        }
        if (this.ale && t0) {
          const a1 = t1 * this.ale.m1[c],
            a2 = t2 * this.ale.m2[c];
          d[c] += a1 + a2;
          bu[c] += a1 * o1.u[c] + a2 * o2.u[c];
          bv[c] += a1 * o1.v[c] + a2 * o2.v[c];
          bw[c] += a1 * o1.w[c] + a2 * o2.w[c];
        } else if (t0) {
          // the old densities belong here, because convection is written without the net inflow of mass
          const r1 = t1 * o1.rho[c] * V[c],
            r2 = t2 * o2.rho[c] * V[c];
          d[c] += r1 + r2;
          bu[c] += r1 * o1.u[c] + r2 * o2.u[c];
          bv[c] += r1 * o1.v[c] + r2 * o2.v[c];
          bw[c] += r1 * o1.w[c] + r2 * o2.w[c];
        }
      }
      this.hook('momentum', d, bu, bv, bw);
      const al = ct.u;
      let Uref = 1e-30;
      for (let c = 0; c < nc; c++) {
        const q = u[c] * u[c] + v[c] * v[c] + w[c] * w[c];
        if (q > Uref) Uref = q;
      }
      for (let i = 0; i < this.nb; i++) {
        const q = this.ub[i] ** 2 + this.vb[i] ** 2 + this.wb[i] ** 2;
        if (q > Uref) Uref = q;
      }
      Uref = Math.sqrt(Uref);
      this.Uref = Uref;
      // a cell that almost nothing flows through (stagnation point, dead corner) would be divided by next to nothing:
      // hold it to its last value a little. The term is on both sides, so it is gone from the converged result.
      for (let c = 0; c < nc; c++) {
        const e = 0.02 * this.rho[c] * Uref * this.half[c] - d[c];
        if (e > 0) {
          d[c] += e;
          bu[c] += e * u[c];
          bv[c] += e * v[c];
          bw[c] += e * w[c];
        }
      }
      const rs = this.resid3(Uref);
      res.u = rs[0];
      res.v = rs[1];
      if (three) res.w = rs[2];
      const con = me.scheme === 'simplec' && !this.shock; // the larger SIMPLEC steps are not stable through shocks
      this.through();
      const RX = this.RX || (this.RX = new Float64Array(nc));
      for (let c = 0; c < nc; c++) {
        let nbs = 0;
        if (con) for (let k = this.ia[c]; k < this.ia[c + 1]; k++) nbs -= a[k];
        const x = d[c] * this.hold1(c, al, d[c]),
          D = d[c] + x;
        bu[c] += x * u[c];
        bv[c] += x * v[c];
        bw[c] += x * w[c];
        d[c] = D;
        RX[c] = x / D;
        this.DU[c] = V[c] / D;
        this.DC[c] = V[c] / Math.max(D - nbs, this.local && con ? Math.min(x, 0.08 * D) : 0.08 * D);
      }
      const L = this.ilu || (this.ilu = new ILU(nc, this.ia, this.ja));
      if (this.stiff) {
        L.factor(a, d);
        L.solve(u, bu, 0.05, 4);
        L.solve(v, bv, 0.05, 4);
        if (three) L.solve(w, bw, 0.05, 4);
      } else {
        this.gs3(true);
        this.gs3(false);
      }
      /* continuity */
      this.uprev = al;
      this.flux(false, al, t0, t1, t2);
      const Dc = this.DC;
      res.cont = this.pcorr(Dc, con || (this.tr && me.scheme === 'piso') ? 1 : ct.p, t0);
      if (me.scheme === 'piso') {
        // second corrector with neighbour velocity corrections
        const { du, dv, dw } = this,
          hx = this.sx.fill(0),
          hy = this.sy.fill(0),
          hz = this.sz.fill(0);
        for (let c = 0; c < nc; c++) {
          for (let k = this.ia[c]; k < this.ia[c + 1]; k++) {
            const q = a[k],
              n = this.ja[k];
            hx[c] -= q * du[n];
            hy[c] -= q * dv[n];
            hz[c] -= q * dw[n];
          }
          hx[c] /= d[c];
          hy[c] /= d[c];
          hz[c] /= d[c];
        }
        for (let c = 0; c < nc; c++) {
          u[c] += hx[c];
          v[c] += hy[c];
          w[c] += hz[c];
        }
        for (let f = 0; f < nInt; f++) {
          const P = owner[f],
            N = neigh[f],
            q = this.fw[f],
            r = 1 - q;
          md[f] += this.rf[f] * ((q * hx[P] + r * hx[N]) * g.Sx[f] + (q * hy[P] + r * hy[N]) * g.Sy[f] + (q * hz[P] + r * hz[N]) * g.Sz[f]);
        }
        this.pcorr(Dc, this.tr ? 1 : ct.p, t0);
      }
      for (let f = 0; f < nf; f++) this.uf[f] = md[f] / this.rf[f];
      if (this.ale) for (let f = 0; f < nf; f++) this.uf[f] += this.ale.mf[f];
      if (this.comp) this.bound();
      this.wallUpdate();
      /* scalars */
      if (this.s_.models.energy) res.T = this.energy(t0, t1, t2);
      if (this.comp) {
        this.props(ct.rho);
        this.applyBC();
      }
      if (this.turb) this.turbulence(res, t0, t1, t2);
      if (this.s_.models.scalar) {
        const D = M.Dm;
        for (let c = 0; c < nc; c++) {
          this.gam[c] = this.rho[c] * D + this.mut[c] / M.Sct;
          this.Su[c] = 0;
          this.Sp[c] = 0;
        }
        this.hook('tracer', this.Su, this.Sp);
        const gb = this.sgb || (this.sgb = new Float64Array(this.nb));
        for (let i = 0; i < this.nb; i++) gb[i] = this.gam[owner[i + nInt]];
        res.s = this.scalar(
          's',
          gb,
          i => (this.kind[i] === WALL ? this.fix[i] & 2 : this.kind[i] === INLET || this.kind[i] === FAR || this.kind[i] === PIN),
          ct.s,
          me.energy,
          t0,
          t1,
          t2,
        );
      }
      this.hook('after', res, [t0, t1, t2]);
      this.iter++;
      const bad = !isFinite(res.cont) || !isFinite(res.u) || Uref > 1e7;
      this.last = res;
      if (bad)
        throw Error(
          'The solution diverged at iteration ' +
            this.iter +
            '. Lower the under-relaxation factors, start with first-order upwind, or check the mesh and boundaries.',
        );
      return res;
    }
    /* How strongly a cell is held to its last value. The usual rule, a share (1/al - 1) of the whole diagonal, freezes thin wall layers: their diagonal
       is nearly all cross-layer diffusion, thousands of times the flow through them, so upstream news takes thousands of iterations to pass. In steady
       runs the hold is therefore measured against the flow through the cell, with a small floor. The converged answer is the same either way. */
    through() {
      const { nInt, nf, owner, neigh } = this.m,
        md = this.md,
        t = this.thr || (this.thr = new Float64Array(this.m.nc));
      t.fill(0);
      this.local = !this.tr && this.s_.methods.pace !== 'uniform';
      if (!this.local) return;
      for (let f = 0; f < nInt; f++) {
        const q = 0.5 * Math.abs(md[f]);
        t[owner[f]] += q;
        t[neigh[f]] += q;
      }
      for (let f = nInt; f < nf; f++) t[owner[f]] += 0.5 * Math.abs(md[f]);
      // turbulence and shear feed each other within one turnover of the eddies (1/strain); without this the buffer layer can swing between two states for ever
      if (this.turb && this.gr.u) {
        const S = this.strain(),
          V = this.g.V,
          rho = this.rho;
        for (let c = 0; c < this.m.nc; c++) t[c] += PTURN * rho[c] * S[c] * V[c];
      }
    }
    hold1(c, al, d) {
      const h = 1 / al - 1;
      return this.local ? Math.min(h, Math.max((PACE * h * this.thr[c]) / d, PFLOOR)) : h;
    }
    resid3(Uref) {
      const { a, diag: d, ia, ja, u, v, w, bu, bv, bw } = this,
        n = this.m.nc;
      let x = 0,
        y = 0,
        z = 0,
        s = 0;
      for (let i = 0; i < n; i++) {
        let q = bu[i] - d[i] * u[i],
          r = bv[i] - d[i] * v[i],
          t = bw[i] - d[i] * w[i];
        for (let k = ia[i]; k < ia[i + 1]; k++) {
          const j = ja[k],
            A = a[k];
          q -= A * u[j];
          r -= A * v[j];
          t -= A * w[j];
        }
        x += Math.abs(q);
        y += Math.abs(r);
        z += Math.abs(t);
        s += d[i] * Math.max(Math.hypot(u[i], v[i], w[i]), 0.02 * Uref);
      }
      s = Math.max(s, 1e-30);
      return [x / s, y / s, z / s];
    }
    gs3(fwd) {
      const { a, diag: d, ia, ja, u, v, w, bu, bv, bw } = this,
        n = this.m.nc,
        three = !this.two;
      for (let q = 0; q < n; q++) {
        const i = fwd ? q : n - 1 - q;
        let x = bu[i],
          y = bv[i],
          z = bw[i];
        for (let k = ia[i]; k < ia[i + 1]; k++) {
          const j = ja[k],
            A = a[k];
          x -= A * u[j];
          y -= A * v[j];
          if (three) z -= A * w[j];
        }
        u[i] = x / d[i];
        v[i] = y / d[i];
        if (three) w[i] = z / d[i];
      }
    }
    // interpolated face volume flux; corr adds the skewness correction that keeps second order on triangles and skewed cells
    faceU(f, corr) {
      const { owner, neigh } = this.m,
        g = this.g,
        P = owner[f],
        N = neigh[f],
        a = this.fw[f],
        b = 1 - a,
        { u, v, w } = this;
      let x = a * u[P] + b * u[N],
        y = a * v[P] + b * v[N],
        z = a * w[P] + b * w[N];
      if (corr && this.skf[f]) {
        const { sk, gr } = this,
          A = gr.u,
          B = gr.v,
          C = gr.w,
          X = sk[3 * f],
          Y = sk[3 * f + 1],
          Z = sk[3 * f + 2],
          p = 3 * P,
          q = 3 * N;
        x += (a * A[p] + b * A[q]) * X + (a * A[p + 1] + b * A[q + 1]) * Y + (a * A[p + 2] + b * A[q + 2]) * Z;
        y += (a * B[p] + b * B[q]) * X + (a * B[p + 1] + b * B[q + 1]) * Y + (a * B[p + 2] + b * B[q + 2]) * Z;
        if (!this.two) z += (a * C[p] + b * C[q]) * X + (a * C[p + 1] + b * C[q + 1]) * Y + (a * C[p + 2] + b * C[q + 2]) * Z;
      }
      return x * g.Sx[f] + y * g.Sy[f] + z * g.Sz[f];
    }
    // what a boundary face keeps from the last iteration and the old time levels, so results don't depend on relaxation or step
    keepU(f, c, al, t0, t1, t2) {
      if (!this.have) return 0;
      let U = (this.RX ? this.RX[c] : 1 - al) * (this.uf[f] - this.ubar[f]);
      const o1 = this.old,
        o2 = this.old2 || o1;
      if (t0 && o1 && !this.ale) {
        U += this.DU[c] * t1 * o1.rho[c] * (o1.uf[f] - o1.ubar[f]);
        if (t2) U += this.DU[c] * t2 * o2.rho[c] * (o2.uf[f] - o2.ubar[f]);
      }
      return U;
    }
    // face mass flux with Rhie-Chow pressure smoothing
    flux(init, al = 1, t0 = 0, t1 = 0, t2 = 0) {
      const m = this.m,
        { nInt, nf, owner, neigh } = m,
        g = this.g,
        { u, v, w, p, rho, md, fw, gD, DU, uf } = this,
        Gp = this.gr.pm,
        o1 = this.old,
        o2 = this.old2 || this.old,
        prv = this.ubar;
      const up = this.comp,
        Gr = up ? this.grad('rho', rho, this.rhob, true) : null;
      for (let f = 0; f < nInt; f++) {
        const P = owner[f],
          N = neigh[f],
          a = fw[f],
          b = 1 - a;
        let U = this.faceU(f, !init);
        if (!init && Gp) {
          const D = a * DU[P] + b * DU[N],
            q = 3 * P,
            r = 3 * N;
          U -=
            D *
            gD[f] *
            (p[N] -
              p[P] -
              ((a * Gp[q] + b * Gp[r]) * this.dx[f] + (a * Gp[q + 1] + b * Gp[r + 1]) * this.dy[f] + (a * Gp[q + 2] + b * Gp[r + 2]) * this.dz[f]));
          if (this.have) {
            U += (this.RX ? a * this.RX[P] + b * this.RX[N] : 1 - al) * (uf[f] - prv[f]);
            if (this.ale && t0) U += this.ale.past(f, 0.5 * (rho[P] * DU[P] + rho[N] * DU[N]), t1, t2);
            else if (t0 && o1) {
              U += 0.5 * (o1.rho[P] * DU[P] + o1.rho[N] * DU[N]) * t1 * (o1.uf[f] - o1.ubar[f]);
              if (t2) U += 0.5 * (o2.rho[P] * DU[P] + o2.rho[N] * DU[N]) * t2 * (o2.uf[f] - o2.ubar[f]);
            }
          }
          if (this.ji && this.ji[f] >= 0) U = this.jumpU(this.ji[f], f, U, D * gD[f]);
        }
        if (this.ale) U -= this.ale.mf[f];
        let r;
        if (up) {
          const c = U >= 0 ? P : N,
            X = U >= 0 ? this.rPx : this.rNx,
            Y = U >= 0 ? this.rPy : this.rNy,
            Z = U >= 0 ? this.rPz : this.rNz;
          r = Math.max(0.1 * rho[c], rho[c] + Gr[3 * c] * X[f] + Gr[3 * c + 1] * Y[f] + Gr[3 * c + 2] * Z[f]);
        } else r = a * rho[P] + b * rho[N];
        this.rf[f] = r;
        md[f] = r * U;
        if (init) uf[f] = prv[f] = U;
      }
      let inn = 0,
        out = 0,
        wsum = 0;
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          k = this.kind[i],
          c = owner[f];
        this.rf[f] = this.rhob[i];
        if (k === POUT || k === PIN || (k === FAR && this.fix[i] !== 255)) {
          if (k === PIN && !init && Gp) {
            const un = this.totalPressureFace(f, DU[c], this.keepU(f, c, al, t0, t1, t2));
            this.rf[f] = this.rhob[i];
            md[f] = this.rhob[i] * un * this.Sm[f];
            continue;
          }
          let U = u[c] * g.Sx[f] + v[c] * g.Sy[f] + w[c] * g.Sz[f];
          if (!init && Gp && this.fix[i] === 2)
            U -= DU[c] * gD[f] * (this.pb[i] - p[c] - (Gp[3 * c] * this.rPx[f] + Gp[3 * c + 1] * this.rPy[f] + Gp[3 * c + 2] * this.rPz[f]));
          if (!init) U += this.keepU(f, c, al, t0, t1, t2);
          if (this.vi && this.vi[i] && !init && Gp && this.fix[i] === 2) U = this.ventU(i, f, U, DU[c] * gD[f]);
          if (init) uf[f] = prv[f] = U;
          if (this.ale) U -= this.ale.mf[f];
          md[f] = this.rhob[i] * U;
        } else if (k === OUTF) {
          md[f] = Math.max(1e-30, this.rhob[i] * (u[c] * g.Sx[f] + v[c] * g.Sy[f] + w[c] * g.Sz[f]));
          out += md[f];
        } else if (k === INLET) inn -= md[f];
      }
      if (this.msrc) for (let c = 0; c < this.m.nc; c++) inn += this.msrc[c];
      if (out && !this.hasP) {
        const s = inn / out;
        for (let f = nInt; f < nf; f++) if (this.kind[f - nInt] === OUTF) md[f] *= s;
      }
      if (this.outSplit) this.outSplit(inn);
      this.hook('flux', init);
    }
    // change of outward mass flux per unit rise of cell pressure at a pressure boundary
    outCoef(f, D) {
      const i = f - this.m.nInt,
        r = this.rhob[i],
        K = D * this.gD[f];
      if (this.kind[i] !== PIN) return r * K;
      const S = this.Sm[f] || 1e-300;
      return (r * K) / (1 + (K * Math.max(0, -this.md[f])) / (S * S)); // total pressure held: faster inflow also lowers the face pressure
    }
    pcorr(D, alp, t0) {
      const m = this.m,
        { nc, nInt, nf, owner, neigh } = m,
        { ap: a, dp: d, bb: b, md, fw, gD, pc, u, v, w } = this,
        comp = this.comp;
      d.fill(0);
      b.fill(0);
      pc.fill(0);
      for (let f = 0; f < nInt; f++) {
        const P = owner[f],
          N = neigh[f],
          G = this.rf[f] * (fw[f] * D[P] + (1 - fw[f]) * D[N]) * gD[f];
        let aO = -G,
          aN = -G,
          dP = G,
          dN = G;
        if (comp) {
          const U = md[f] / this.rf[f],
            F = (alp * U) / (this.R * this.T[U >= 0 ? P : N]); // density follows the pressure change that will really be applied
          if (U >= 0) {
            dP += F;
            aN -= F;
          } else {
            dN -= F;
            aO += F;
          }
        }
        a[this.pO[f]] = aO;
        a[this.pN[f]] = aN;
        d[P] += dP;
        d[N] += dN;
        b[P] -= md[f];
        b[N] += md[f];
      }
      if (this.jf) this.jumpMat(D, a, d);
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          c = owner[f],
          k = this.kind[i];
        b[c] -= md[f];
        if (k === POUT || k === PIN || k === FAR) {
          if (this.fix[i] === 2) d[c] += this.outCoef(f, D[c]);
          else if (this.fix[i] === 1) d[c] += (alp * Math.max(0, md[f] / this.rhob[i])) / (this.R * this.T[c]);
        }
      }
      if (this.vi) this.ventMat(D, d);
      if (comp && !t0) {
        // pseudo-time damping in step with the momentum relaxation: tames impulsive starts, fades out as corrections go to zero
        const al = this.s_.controls.u,
          w = (alp * (1 - al)) / al / 2;
        for (let f = 0; f < nInt; f++) {
          const U = (w * Math.abs(md[f] / this.rf[f])) / this.R;
          d[owner[f]] += U / this.T[owner[f]];
          d[neigh[f]] += U / this.T[neigh[f]];
        }
      }
      if (this.ale && t0) {
        const V = this.g.V,
          [, t1, t2] = this.timeCoef();
        for (let c = 0; c < nc; c++) {
          if (comp) d[c] += (t0 * V[c]) / (this.R * this.T[c]);
          b[c] -= t0 * this.rho[c] * V[c] - t1 * this.ale.m1[c] - t2 * this.ale.m2[c];
        }
      } else if (comp && t0) {
        const V = this.g.V,
          o1 = this.old,
          o2 = this.old2 || o1,
          [, t1, t2] = this.timeCoef();
        for (let c = 0; c < nc; c++) {
          d[c] += (alp * t0 * V[c]) / (this.R * this.T[c]);
          b[c] -= V[c] * (t0 * this.rho[c] - t1 * o1.rho[c] - t2 * o2.rho[c]);
        }
      }
      // mass added inside the domain by an add-on, kg/s per cell
      if (this.msrc) for (let c = 0; c < nc; c++) b[c] += this.msrc[c];
      // density that follows temperature or mixture (S.rhoVar or S.varRho, set by add-ons): mass stored in the cell over the step
      if (!comp && (this.rhoVar || this.varRho) && t0) {
        const o1 = this.old,
          o2 = this.old2 || o1,
          [, t1, t2] = this.timeCoef();
        for (let c = 0; c < nc; c++) b[c] -= this.g.V[c] * (t0 * this.rho[c] - t1 * o1.rho[c] - t2 * o2.rho[c]);
      }
      this.hook('pressure', b);
      const sol = this.solid || null,
        ref0 = this.ref0 || 0; // first fluid cell
      let r = 0;
      for (let c = 0; c < nc; c++) r += Math.abs(b[c]);
      if (!this.hasP) {
        let s = 0;
        for (let c = 0; c < nc; c++) s += b[c];
        s /= sol ? this.nFluid : nc;
        if (!(comp && t0)) for (let c = 0; c < nc; c++) if (!sol || !sol[c]) b[c] -= s;
      }
      this.amg.setup(a, d, !this.amg.ready || this.iter % 40 === 0);
      this.pit = this.amg.solve(pc, b, this.tr ? 0.01 : 0.05, 30, !comp);
      const pcb = this.q2 || (this.q2 = new Float64Array(this.nb));
      if (!this.hasP && !comp) {
        const p0 = pc[ref0];
        for (let c = 0; c < nc; c++) pc[c] -= p0;
      }
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt;
        pcb[i] = this.fix[i] === 2 && this.kind[i] !== WALL ? 0 : pc[owner[f]];
      }
      if (this.vi) this.ventPc(D, pc, pcb);
      if (this.jf) this.jumpPc(D, pc, alp);
      let G = this.grad('pc', pc, pcb);
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          k = this.kind[i];
        if (k === WALL || k === SYM || k === INLET || k === OUTF) {
          const c = owner[f];
          pcb[i] = pc[c] + G[3 * c] * this.rPx[f] + G[3 * c + 1] * this.rPy[f] + G[3 * c + 2] * this.rPz[f];
        }
      }
      G = this.grad('pc', pc, pcb);
      const { du, dv, dw, p } = this;
      for (let c = 0; c < nc; c++) {
        const q = 3 * c;
        du[c] = -D[c] * G[q];
        dv[c] = -D[c] * G[q + 1];
        dw[c] = -D[c] * G[q + 2];
      }
      for (let f = 0; f < nInt; f++) {
        md[f] += a[this.pO[f]] * pc[neigh[f]] - a[this.pN[f]] * pc[owner[f]];
      }
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          c = owner[f],
          k = this.kind[i];
        if (k === POUT || k === PIN || k === FAR) {
          if (this.fix[i] === 2) md[f] += this.outCoef(f, D[c]) * pc[c];
          else if (this.fix[i] === 1) md[f] += ((alp * Math.max(0, md[f] / this.rhob[i])) / (this.R * this.T[c])) * pc[c];
        }
      }
      if (this.vi) this.ventMd(D, pc);
      for (let c = 0; c < nc; c++) {
        let dp = alp * pc[c];
        if (comp) {
          // gas: at most 30% of the absolute pressure per iteration, so a start-up spike cannot empty a cell
          const m = 0.3 * (p[c] + this.s_.general.pop);
          dp = dp > m ? m : dp < -m ? -m : dp;
          if (t0) this.rho[c] += dp / (this.R * this.T[c]); // so that a second correction doesn't count the same storage again
        }
        p[c] += dp;
        u[c] += du[c];
        v[c] += dv[c];
        w[c] += dw[c];
      }
      if (!this.hasP && !comp) {
        const p0 = p[ref0];
        for (let c = 0; c < nc; c++) p[c] -= p0;
      } else if (comp && !t0 && !this.hasP && this.mass0 && !this.msrc) {
        // steady gas in a closed box: hold the mass it started with
        const V = this.g.V;
        let M = 0,
          C = 0;
        for (let c = 0; c < nc; c++)
          if (!sol || !sol[c]) {
            const k = V[c] / (this.R * this.T[c]);
            M += (p[c] + this.s_.general.pop) * k;
            C += k;
          }
        const dp = (this.mass0 - M) / C;
        for (let c = 0; c < nc; c++) p[c] += dp;
      }
      const g = this.g,
        pr = this.ubar;
      for (let f = 0; f < nInt; f++) pr[f] = this.faceU(f, true);
      for (let f = nInt; f < nf; f++) {
        const c = owner[f];
        pr[f] = u[c] * g.Sx[f] + v[c] * g.Sy[f] + w[c] * g.Sz[f];
      }
      this.have = true;
      let ref = 0;
      for (let f = nInt; f < nf; f++) if (md[f] < 0) ref -= md[f];
      if (!ref) {
        for (let f = 0; f < nInt; f++) ref += this.rf[f] * this.Sm[f];
        ref *= 0.05 * this.Uref;
      }
      return r / Math.max(ref, 1e-30);
    }
    wallUpdate() {
      // refresh velocities that follow the cell, between full boundary passes
      const { nInt, nf, owner } = this.m,
        g = this.g;
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          k = this.kind[i],
          c = owner[f];
        if (k === SYM || (k === WALL && (this.zb[this.bz[i]].slip === 'slip' || this.inv))) {
          const S = this.Sm[f] || 1e-300,
            nx = g.Sx[f] / S,
            ny = g.Sy[f] / S,
            nz = g.Sz[f] / S,
            un = this.u[c] * nx + this.v[c] * ny + this.w[c] * nz;
          this.ub[i] = this.u[c] - un * nx;
          this.vb[i] = this.v[c] - un * ny;
          this.wb[i] = this.w[c] - un * nz;
          if (this.ale && k === WALL) [this.ub[i], this.vb[i], this.wb[i]] = this.ale.wall(i, nx, ny, nz, this.ub[i], this.vb[i], this.wb[i], true);
        } else if (k === POUT || k === OUTF) {
          let un = this.md[f] / (this.rhob[i] * (this.Sm[f] || 1e-300));
          if (this.ale) un += this.ale.mf[f] / (this.Sm[f] || 1e-300);
          if (this.md[f] >= 0) {
            this.ub[i] = this.u[c];
            this.vb[i] = this.v[c];
            this.wb[i] = this.w[c];
          } else {
            this.ub[i] = (un * g.Sx[f]) / this.Sm[f];
            this.vb[i] = (un * g.Sy[f]) / this.Sm[f];
            this.wb[i] = (un * g.Sz[f]) / this.Sm[f];
          }
        }
      }
      if (this.turb || this.kind.some(k => k === PIN || k === POUT)) if (!this.comp) this.applyBC();
    }
    // change of a quantity along the face, from the foot of the cell centre to the face centre
    along(G, f, c) {
      const X = this.rPx[f] - this.dx[f],
        Y = this.rPy[f] - this.dy[f],
        Z = this.rPz[f] - this.dz[f],
        L = Math.abs(this.dx[f]) + Math.abs(this.dy[f]) + Math.abs(this.dz[f]);
      return Math.abs(X) + Math.abs(Y) + Math.abs(Z) > 1e-7 * L ? G[3 * c] * X + G[3 * c + 1] * Y + G[3 * c + 2] * Z : 0;
    }
    /* generic transported scalar; Su and -Sp are per volume; pin: optional fixed cells */
    scalar(name, gb, fixed, al, scheme, t0, t1, t2, pin, lo = -1e300) {
      const m = this.m,
        { nc, nInt, nf, owner, neigh } = m,
        g = this.g,
        V = g.V,
        phi = this[name],
        pb = this[name + 'b'],
        { a, diag: d, bb: b, md, gam, Su, Sp, gD } = this,
        gf = this.gf || null, // add-ons may supply the diffusivity at each interior face (set only around their own solve)
        o1 = this.old,
        o2 = this.old2 || o1,
        pos = name === 'k' || name === 'e' || name === 'nt', // quantities that must stay positive
        G = this.grad(name, phi, pb, pos || name === 's' ? 2 : this.lim),
        ho = scheme !== 'first',
        tx = name === 'T' && this.tx ? this.tx : null; // thermal add-on: implicit walls, solids and joined faces
      d.fill(0);
      b.fill(0);
      for (let f = 0; f < nInt; f++) {
        const P = owner[f],
          N = neigh[f],
          F = md[f],
          x = this.fw[f],
          y = 1 - x,
          ga = gf ? gf[f] : x * gam[P] + y * gam[N],
          D = ga * gD[f],
          aO = D + Math.max(-F, 0),
          aN = D + Math.max(F, 0),
          q = 3 * P,
          r = 3 * N;
        a[this.pO[f]] = -aO;
        a[this.pN[f]] = -aN;
        d[P] += aO;
        d[N] += aN;
        let z =
          ga *
          ((x * G[q] + y * G[r]) * (g.Sx[f] - gD[f] * this.dx[f]) +
            (x * G[q + 1] + y * G[r + 1]) * (g.Sy[f] - gD[f] * this.dy[f]) +
            (x * G[q + 2] + y * G[r + 2]) * (g.Sz[f] - gD[f] * this.dz[f]));
        if (pos) {
          // on skewed faces the cross term must not outweigh the direct one, or it can drive the value below zero
          const c = 0.5 * D * Math.abs(phi[N] - phi[P]);
          z = z > c ? c : z < -c ? -c : z;
        }
        if (ho)
          z -=
            F *
            (F >= 0
              ? G[q] * this.rPx[f] + G[q + 1] * this.rPy[f] + G[q + 2] * this.rPz[f]
              : G[r] * this.rNx[f] + G[r + 1] * this.rNy[f] + G[r + 2] * this.rNz[f]);
        b[P] += z;
        b[N] -= z;
      }
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt,
          c = owner[f];
        if (tx && this.kind[i] === WALL) {
          d[c] += tx.D[i];
          b[c] += tx.B[i];
          continue;
        }
        const fx = fixed(i),
          q = (fx ? gb[i] * gD[f] : 0) + Math.max(-md[f], 0);
        d[c] += q;
        b[c] += q * pb[i];
        if (fx) b[c] -= gb[i] * gD[f] * this.along(G, f, c); // the cell centre is not straight behind the face centre
      }
      for (let c = 0; c < nc; c++) {
        b[c] += Su[c] * V[c];
        d[c] += Sp[c] * V[c];
        if (this.ale && t0) {
          const a1 = t1 * this.ale.m1[c],
            a2 = t2 * this.ale.m2[c];
          d[c] += a1 + a2;
          b[c] += a1 * o1[name][c] + a2 * o2[name][c];
        } else if (t0) {
          const r1 = t1 * (tx ? tx.rc[c] : o1.rho[c]) * V[c],
            r2 = t2 * (tx ? tx.rc[c] : o2.rho[c]) * V[c];
          d[c] += r1 + r2;
          b[c] += r1 * o1[name][c] + r2 * o2[name][c];
        }
      }
      if (pin)
        for (let c = 0; c < nc; c++)
          if (pin[c] > 0) {
            for (let k = this.ia[c]; k < this.ia[c + 1]; k++) a[k] = 0;
            d[c] = 1;
            b[c] = pin[c];
            phi[c] = pin[c];
          }
      if (tx) return tx.solve(this, al, lo);
      const tke = name === 'k' || name === 'e';
      let r = 0,
        s = 0;
      for (let i = 0; i < nc; i++) {
        if (pin && pin[i] > 0) continue;
        let q = b[i] - d[i] * phi[i];
        for (let k = this.ia[i]; k < this.ia[i + 1]; k++) q -= a[k] * phi[this.ja[k]];
        r += Math.abs(q);
        s += Math.abs(d[i] * phi[i]);
      }
      for (let i = 0; i < nc; i++) {
        if (pin && pin[i] > 0) continue;
        let h = this.hold1(i, al, d[i]);
        // k, epsilon and omega: where decay outpaces the flow through the cell, keep the usual share for the decay term or the pair flips for ever
        if (tke && this.local) h = Math.max(h, (1 / al - 1) * Math.min(1, (1.5 * Sp[i] * V[i]) / d[i]));
        const D = d[i] * (1 + h);
        b[i] += (D - d[i]) * phi[i];
        d[i] = D;
      }
      const was = name === 'k' || name === 'e' ? this.was || (this.was = new Float64Array(nc)) : null;
      if (was) was.set(phi);
      const hot = name === 'T' && this.comp ? this.hot || (this.hot = new Float64Array(nc)) : null; // same idea for gas temperature
      if (hot) hot.set(phi);
      if (name === 'T' || name === 's') {
        const A = this.amgT || (this.amgT = new AMG(nc, this.ia, this.ja));
        A.setup(a, d, !A.ready || this.iter % 40 === 0);
        A.solve(phi, b, 0.02, 12, false);
      } else if (this.stiff && this.ilu) {
        this.ilu.factor(a, d);
        this.ilu.solve(phi, b, 0.02, 5);
      } else for (let k = 0; k < 3; k++) AMG.gs(this.mat, phi, b, k % 2 === 0);
      // k, epsilon and omega may change by at most a factor of ten per iteration: stops start-up spikes, has no effect once settled
      if (was)
        for (let i = 0; i < nc; i++) {
          if (pin && pin[i] > 0) continue;
          if (!(phi[i] > 0.1 * was[i])) phi[i] = 0.1 * was[i];
          else if (phi[i] > 10 * was[i]) phi[i] = 10 * was[i];
        }
      if (hot) for (let i = 0; i < nc; i++) phi[i] = Math.min(Math.max(phi[i], 0.7 * hot[i]), 1.4 * hot[i]);
      if (lo > -1e299) for (let i = 0; i < nc; i++) if (!(phi[i] > lo)) phi[i] = lo;
      return r / Math.max(s, 1e-30);
    }
    energy(t0, t1, t2) {
      const m = this.m,
        { nc, nInt, nf, owner, neigh } = m,
        M = this.s_.material,
        { Su, Sp, gam, T, md } = this,
        cp = M.cp,
        k0 = this.inv ? 1e-12 : M.kt / cp,
        g = this.g;
      Sp.fill(0);
      Su.fill(0);
      for (let c = 0; c < nc; c++) gam[c] = k0 + this.mut[c] / M.Prt;
      const zs = this.zsrc;
      if (zs.some(z => z.q))
        for (let c = 0; c < nc; c++) {
          const z = zs[m.cellZone[c]];
          if (z.q) Su[c] += z.q({ x: g.cx[c], y: g.cy[c], z: g.cz[c], t: this.time, T: T[c] }) / cp;
        }
      for (let f = nInt; f < nf; f++) {
        const i = f - nInt;
        if (this.kind[i] === WALL && !(this.fix[i] & 5)) Su[owner[f]] += (this.q[i] * this.Sm[f]) / cp / g.V[owner[f]];
      }
      if (this.comp) {
        // kinetic energy transport and pressure work
        const { u, v, w } = this,
          Gu = this.gr.u,
          Gv = this.gr.v,
          Gw = this.gr.w,
          K = c => 0.5 * (u[c] * u[c] + v[c] * v[c] + w[c] * w[c]),
          ho = this.s_.methods.mom !== 'first';
        for (let f = 0; f < nInt; f++) {
          const P = owner[f],
            N = neigh[f],
            F = md[f],
            c = F >= 0 ? P : N,
            X = ho ? (F >= 0 ? this.rPx[f] : this.rNx[f]) : 0,
            Y = ho ? (F >= 0 ? this.rPy[f] : this.rNy[f]) : 0,
            Z = ho ? (F >= 0 ? this.rPz[f] : this.rNz[f]) : 0,
            q = 3 * c,
            a = u[c] + Gu[q] * X + Gu[q + 1] * Y + Gu[q + 2] * Z,
            b = v[c] + Gv[q] * X + Gv[q + 1] * Y + Gv[q + 2] * Z,
            e = w[c] + Gw[q] * X + Gw[q + 1] * Y + Gw[q + 2] * Z,
            k = 0.5 * (a * a + b * b + e * e);
          Su[P] -= (F * (k - K(P))) / cp / g.V[P];
          Su[N] += (F * (k - K(N))) / cp / g.V[N];
        }
        for (let f = nInt; f < nf; f++) {
          const i = f - nInt,
            c = owner[f];
          if (md[f] < 0) Su[c] -= (md[f] * (0.5 * (this.ub[i] ** 2 + this.vb[i] ** 2 + this.wb[i] ** 2) - K(c))) / cp / g.V[c];
        }
        if (t0) {
          const a = this.old,
            b = this.old2 || a;
          for (let c = 0; c < nc; c++) {
            Su[c] += (t0 * this.p[c] - t1 * a.p[c] - t2 * b.p[c]) / cp;
            const Ko = o => 0.5 * (o.u[c] ** 2 + o.v[c] ** 2 + o.w[c] ** 2);
            Su[c] -= (t1 * a.rho[c] * (K(c) - Ko(a)) + t2 * b.rho[c] * (K(c) - Ko(b))) / cp;
          }
        }
      }
      if (!this.inv && this.comp) {
        const { u, v, w, mu, mut } = this;
        for (let f = 0; f < nInt; f++) {
          const P = owner[f],
            N = neigh[f],
            a = this.fw[f],
            b = 1 - a,
            D = (this.muf ? this.muf[f] : a * (mu[P] + mut[P]) + b * (mu[N] + mut[N])) * this.gD[f],
            W = D * ((u[N] - u[P]) * (a * u[P] + b * u[N]) + (v[N] - v[P]) * (a * v[P] + b * v[N]) + (w[N] - w[P]) * (a * w[P] + b * w[N]));
          Su[P] += W / cp / g.V[P];
          Su[N] -= W / cp / g.V[N];
        }
        for (let f = nInt; f < nf; f++) {
          const i = f - nInt;
          if (this.kind[i] !== WALL || !this.mw[i]) continue;
          const c = owner[f],
            U = this.ub[i],
            V = this.vb[i],
            Z = this.wb[i];
          if (U || V || Z) Su[c] += (this.mw[i] * this.gD[f] * ((U - u[c]) * U + (V - v[c]) * V + (Z - w[c]) * Z)) / cp / g.V[c];
        }
      } else if (!this.inv && this.s_.models.heating && this.gr.u) {
        const S = this.strain();
        for (let c = 0; c < nc; c++) Su[c] += ((this.mu[c] + this.mut[c]) * S[c] * S[c]) / cp;
      }
      this.hook('energy', Su, Sp);
      const r = this.scalar(
        'T',
        this.gamb,
        i =>
          this.kind[i] === WALL ? this.fix[i] & 1 : this.kind[i] === INLET || (this.kind[i] === FAR && this.fix[i] === 255) || this.kind[i] === PIN,
        this.s_.controls.T,
        this.s_.methods.energy,
        t0,
        t1,
        t2,
        null,
        this.comp ? (this.lidOf ? this.lidOf.T : 1) : -1e300,
      );
      this.applyBC();
      return r;
    }
    /* ---------- turbulence ---------- */
    turbulence(res, t0, t1, t2) {
      if (this.xt && this.xt.step) return this.xt.step(this, res, [t0, t1, t2]);
      const m = this.m,
        { nc, nInt, nf, owner } = m,
        { rho, mu, mut, Su, Sp, gam, k, e, nt, wd, kind } = this,
        vm = this.fam,
        ct = this.s_.controls,
        sch = this.s_.methods.turb;
      const inflow = i => kind[i] === INLET || kind[i] === FAR || kind[i] === PIN,
        gb = this.tgb || (this.tgb = new Float64Array(this.nb)),
        setG = () => {
          for (let i = 0; i < this.nb; i++) gb[i] = kind[i] === WALL ? mu[owner[i + nInt]] * (vm === 'sa' ? 1.5 : 1) : gam[owner[i + nInt]];
        };
      this.grad('u', this.u, this.ub);
      this.grad('v', this.v, this.vb);
      if (!this.two) this.grad('w', this.w, this.wb);
      if (vm === 'les') {
        // WALE subgrid viscosity
        const A = this.gr.u,
          B = this.gr.v,
          C = this.gr.w || this.zero3 || (this.zero3 = new Float64Array(3 * nc)),
          Cw2 = 0.325 ** 2;
        for (let c = 0; c < nc; c++) {
          const q = 3 * c,
            g = [
              [A[q], A[q + 1], A[q + 2]],
              [B[q], B[q + 1], B[q + 2]],
              [C[q], C[q + 1], C[q + 2]],
            ],
            h = [
              [0, 0, 0],
              [0, 0, 0],
              [0, 0, 0],
            ];
          for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) h[i][j] = g[i][0] * g[0][j] + g[i][1] * g[1][j] + g[i][2] * g[2][j];
          const tr = (h[0][0] + h[1][1] + h[2][2]) / 3;
          let sd = 0,
            ss = 0;
          for (let i = 0; i < 3; i++)
            for (let j = 0; j < 3; j++) {
              const a = 0.5 * (h[i][j] + h[j][i]) - (i === j ? tr : 0),
                b = 0.5 * (g[i][j] + g[j][i]);
              sd += a * a;
              ss += b * b;
            }
          const L = Math.min(KAPPA * wd[c], Math.sqrt(Cw2) * Math.pow(this.pV[c], 1 / this.D)),
            den = Math.pow(ss, 2.5) + Math.pow(sd, 1.25);
          mut[c] = den > 1e-60 ? (rho[c] * L * L * Math.pow(sd, 1.5)) / den : 0;
        }
        this.applyBC();
        return;
      }
      if (vm === 'sa') {
        const O = this.vort(),
          G = this.grad('nt', nt, this.ntb),
          cb1 = 0.1355,
          cb2 = 0.622,
          sg = 2 / 3,
          kp = 0.41,
          cw1 = cb1 / kp ** 2 + (1 + cb2) / sg;
        // growth minus decay of nt, per unit mass
        const net = (n, nu, O, d) => {
          const X = n / nu,
            f1 = X ** 3 / (X ** 3 + 357.911),
            f2 = 1 - X / (1 + X * f1),
            kd = (kp * d) ** 2,
            S = Math.max(O + (n / kd) * f2, 0.3 * O, 1e-12),
            R = Math.min(n / (S * kd), 10),
            gg = R + 0.3 * (R ** 6 - R),
            fw = gg * Math.pow(65 / (gg ** 6 + 64), 1 / 6);
          return cb1 * S * n - cw1 * fw * (n / d) ** 2;
        };
        for (let c = 0; c < nc; c++) {
          const r = rho[c],
            nu = mu[c] / r,
            n = Math.max(nt[c], 1e-6 * nu),
            q = 3 * c,
            F = net(n, nu, O[c], wd[c]),
            // the decay term bends sharply: follow its slope (Newton), or the buffer layer flips between two states from one iteration to the next
            J = Math.max((F - net(1.001 * n, nu, O[c], wd[c])) / (0.001 * n), -F / n, 0);
          gam[c] = (mu[c] + r * n) / sg;
          Su[c] = r * (F + J * n + (cb2 / sg) * (G[q] ** 2 + G[q + 1] ** 2 + G[q + 2] ** 2));
          Sp[c] = r * J;
        }
        setG();
        // over rough open ground (y0) larger steps make the lowest cells swing back and forth for ever
        res.nut = this.scalar('nt', gb, i => inflow(i) || kind[i] === WALL, this.y0 ? Math.min(ct.k, 0.5) : ct.k, sch, t0, t1, t2, null, 0);
      } else {
        const S = Float64Array.from(this.strain()),
          sst = vm === 'sst',
          pin = this.pin || (this.pin = new Float64Array(nc)),
          Gk = this.Gk || (this.Gk = new Float64Array(nc)),
          cn = this.cn || (this.cn = new Float64Array(nc));
        pin.fill(0);
        cn.fill(0);
        Gk.fill(-1);
        for (let f = nInt; f < nf; f++) {
          const i = f - nInt;
          if (kind[i] !== WALL || this.zb[this.bz[i]].slip === 'slip') continue;
          const c = owner[f],
            y = this.Sm[f] / this.gD[f] + (this.y0 ? this.y0[i] : 0), // y0: roughness length of open terrain
            r = rho[c],
            nu = mu[c] / r,
            us = Math.pow(CMU, 0.25) * Math.sqrt(k[c]);
          if (Gk[c] < 0) Gk[c] = 0;
          if (sst && !this.rgh) this.sstWall(i, c, y, nu, r);
          else if (sst) {
            const wv = (6 * nu) / (0.075 * y * y),
              wl = Math.sqrt(k[c]) / (Math.pow(CMU, 0.25) * KAPPA * y);
            pin[c] += Math.hypot(wv, wl);
            const ys = (y * us) / nu;
            if (ys > 11.225) {
              const tw = r * this.utau[i] ** 2;
              Gk[c] += (tw * tw) / (KAPPA * r * us * y);
            } else Gk[c] += Math.min(mut[c] * S[c] ** 2, 10 * CMU * r * k[c] * e[c]);
          } else {
            const tw = r * this.utau[i] ** 2;
            Gk[c] += (tw * tw) / (KAPPA * r * Math.max(us, (11.225 * nu) / y) * y);
            pin[c] += (Math.pow(CMU, 0.75) * Math.pow(k[c], 1.5)) / (KAPPA * y);
          }
          cn[c]++;
        }
        for (let c = 0; c < nc; c++)
          if (cn[c]) {
            pin[c] = Math.max(pin[c] / cn[c], 1e-20);
            Gk[c] /= cn[c];
          }
        if (sst) {
          const Ga = this.grad('k', k, this.kb),
            Gw = this.grad('e', e, this.eb),
            F1 = this.f1,
            CD = this.sz;
          for (let c = 0; c < nc; c++) {
            const q = 3 * c,
              cd = ((2 * 0.856) / e[c]) * (Ga[q] * Gw[q] + Ga[q + 1] * Gw[q + 1] + Ga[q + 2] * Gw[q + 2]),
              y = wd[c],
              nu = mu[c] / rho[c],
              a1 = Math.min(
                Math.max(Math.sqrt(k[c]) / (0.09 * e[c] * y), (500 * nu) / (y * y * e[c])),
                (4 * 0.856 * k[c]) / (Math.max(cd, 1e-10) * y * y),
              );
            F1[c] = Math.tanh(a1 ** 4);
            CD[c] = cd;
          }
          for (let c = 0; c < nc; c++) {
            const f = F1[c],
              r = rho[c],
              ga = (f * 5) / 9 + (1 - f) * 0.44,
              be = f * 0.075 + (1 - f) * 0.0828,
              P = Math.min(mut[c] * S[c] ** 2, 10 * CMU * r * k[c] * e[c]);
            gam[c] = mu[c] + mut[c] * (f * 0.5 + (1 - f) * 0.856);
            const cr = (1 - f) * r * CD[c];
            Su[c] = ((ga * r) / Math.max(mut[c], 1e-12 * mu[c])) * P + Math.max(cr, 0);
            Su[c] = Math.min(Su[c], ga * r * S[c] ** 2 + Math.max(cr, 0));
            Sp[c] = be * r * e[c] + Math.max(-cr, 0) / e[c];
          }
          setG();
          const keep = this.gf,
            gf = this.omFace(gam);
          for (let c = 0; c < nc; c++) if (this.omr[c] !== 1) Sp[c] += (this.omr[c] - 1) * (F1[c] * 0.075 + (1 - F1[c]) * 0.0828) * rho[c] * e[c];
          this.gf = gf;
          res.omega = this.scalar('e', gb, inflow, ct.e, sch, t0, t1, t2, pin, 1e-12);
          this.gf = keep;
          for (let c = 0; c < nc; c++) {
            const f = F1[c];
            gam[c] = mu[c] + mut[c] * (f * 0.85 + 1 - f);
            Su[c] = Gk[c] >= 0 ? Gk[c] : Math.min(mut[c] * S[c] ** 2, 10 * CMU * rho[c] * k[c] * e[c]);
            Sp[c] = CMU * rho[c] * e[c];
          }
          setG();
          res.k = this.scalar('k', gb, inflow, ct.k, sch, t0, t1, t2, null, 1e-14);
        } else {
          const rng = vm === 'rng',
            se = rng ? 0.7194 : this.sigE || 1.3, // sigE: value that keeps a wind profile in balance
            sk = rng ? 0.7194 : 1,
            C1 = rng ? 1.42 : 1.44,
            C2 = rng ? 1.68 : 1.92,
            Cm = rng ? 0.0845 : CMU;
          for (let c = 0; c < nc; c++) {
            const P = Gk[c] >= 0 ? Gk[c] : mut[c] * S[c] ** 2;
            let c2 = C2;
            if (rng) {
              const et = Math.min((S[c] * k[c]) / e[c], 50);
              c2 += (Cm * et ** 3 * (1 - et / 4.38)) / (1 + 0.012 * et ** 3);
            }
            gam[c] = mu[c] + mut[c] / se;
            Su[c] = (C1 * P * e[c]) / k[c] + (Math.max(0, -c2) * rho[c] * e[c] ** 2) / k[c];
            Sp[c] = (Math.max(0, c2) * rho[c] * e[c]) / k[c];
          }
          setG();
          res.eps = this.scalar('e', gb, inflow, ct.e, sch, t0, t1, t2, pin, 1e-14);
          for (let c = 0; c < nc; c++) {
            gam[c] = mu[c] + mut[c] / sk;
            Su[c] = Gk[c] >= 0 ? Gk[c] : mut[c] * S[c] ** 2;
            Sp[c] = (rho[c] * e[c]) / k[c];
          }
          setG();
          res.k = this.scalar('k', gb, inflow, ct.k, sch, t0, t1, t2, null, 1e-14);
        }
        this.S_ = S;
      }
      this.eddy(ct.mut);
      this.applyBC();
    }
    eddy(al) {
      if (this.xt && this.xt.eddy) return this.xt.eddy(this, al);
      const { nc } = this.m,
        { rho, mu, mut, k, e, nt, wd } = this,
        vm = this.fam,
        S = vm === 'sst' ? this.S_ || this.zero : null,
        cap = this.mutCap || (vm === 'sa' ? 1e6 : 1e5); // open-air flow needs a far higher ceiling
      for (let c = 0; c < nc; c++) {
        let v;
        if (vm === 'sa') {
          const X = (Math.max(nt[c], 0) * rho[c]) / mu[c];
          v = (mu[c] * X ** 4) / (X ** 3 + 357.911);
        } else if (vm === 'sst') {
          const nu = mu[c] / rho[c],
            y = wd[c],
            a2 = Math.max((2 * Math.sqrt(k[c])) / (0.09 * e[c] * y), (500 * nu) / (y * y * e[c])),
            F2 = Math.tanh(a2 * a2);
          v = (rho[c] * 0.31 * k[c]) / Math.max(0.31 * e[c], S[c] * F2);
        } else v = (rho[c] * (vm === 'rng' ? 0.0845 : CMU) * k[c] ** 2) / e[c];
        v = Math.min(v, cap * mu[c]);
        mut[c] += al * (v - mut[c]);
      }
    }
    /* ---------- time stepping ---------- */
    advance(inner) {
      // one time step
      for (const x of MR.ext) if (x.advance && (!x.active || x.active(this))) return x.advance(this, inner);
      this.saveOld();
      this.step++;
      this.dtWas = this.dtNow;
      this.dtNow = this.s_.run.dt;
      this.levels = (this.levels || 0) + 1;
      this.time += this.dtNow;
      this.hook('step');
      this.applyBC();
      let r, r0;
      const c = this.s_.conv,
        done = k => !(r[k] > Math.max(1e-3 * r0[k], 1e-9)); // each step is finished when its own start-of-step residual has dropped a thousandfold
      for (let i = 0; i < inner || (this.hold && i < 4 * inner); i++) {
        r = this.iterate();
        if (!i) r0 = r;
        if (!this.hold && i > 1 && c.on && r.cont < c.cont && done('u') && done('v') && done('w') && done('T')) break;
      }
      this.hook('stepped');
      this.averages();
      return r;
    }
    // run an extension hook on every active add-on
    hook(name, ...a) {
      for (const x of MR.ext) if (x[name] && (!x.active || x.active(this))) x[name](this, ...a);
    }
    averages() {
      if (!this.wantMean) return;
      const M =
        this.mean ||
        (this.mean = {
          n: 0,
          u: new Float64Array(this.m.nc),
          v: new Float64Array(this.m.nc),
          w: new Float64Array(this.m.nc),
          p: new Float64Array(this.m.nc),
        });
      M.n++;
      for (const k of ['u', 'v', 'w', 'p']) {
        const a = M[k],
          b = this[k];
        for (let c = 0; c < a.length; c++) a[c] += (b[c] - a[c]) / M.n;
      }
    }
    courant() {
      const { nc, nInt, owner, neigh } = this.m,
        s = new Float64Array(nc);
      let m = 0;
      for (let f = 0; f < nInt; f++) {
        const q = Math.abs(this.uf[f]) / 2;
        s[owner[f]] += q;
        s[neigh[f]] += q;
      }
      for (let c = 0; c < nc; c++) m = Math.max(m, s[c] / this.g.V[c]);
      return m * this.s_.run.dt;
    }
    converged(r) {
      const c = this.s_.conv;
      if (!c.on || this.iter < 10) return false;
      for (const x of MR.ext) if (x.converged && (!x.active || x.active(this)) && !x.converged(this, r)) return false;
      return (
        r.cont < c.cont &&
        r.u < c.u &&
        r.v < c.u &&
        !(r.w > c.u) &&
        !(r.T > c.T) &&
        !(r.s > c.s) &&
        !(r.k > c.turb) &&
        !(r.eps > c.turb) &&
        !(r.omega > c.turb) &&
        !(r.nut > c.turb)
      );
    }
    /* ---------- reports ---------- */
    forces(names) {
      const m = this.m,
        g = this.g,
        R = this.s_.ref,
        o = { px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, mx: 0, my: 0, mz: 0 };
      this.grad('p', this.p, this.pb);
      for (const z of m.zones)
        if (names.includes(z.name))
          for (let f = z.start; f < z.start + z.count; f++) {
            const i = f - m.nInt,
              c = m.owner[f],
              S = this.Sm[f] || 1e-300,
              nx = g.Sx[f] / S,
              ny = g.Sy[f] / S,
              nz = g.Sz[f] / S,
              p = this.pbx(f),
              px = p * g.Sx[f],
              py = p * g.Sy[f],
              pz = p * g.Sz[f];
            let a = this.u[c] - this.ub[i],
              b = this.v[c] - this.vb[i],
              e = this.w[c] - this.wb[i];
            const n = a * nx + b * ny + e * nz,
              D = this.mw[i] * this.gD[f];
            a = D * (a - n * nx);
            b = D * (b - n * ny);
            e = D * (e - n * nz);
            if (m.axi) {
              o.px += px;
              o.vx += a;
              continue;
            }
            o.px += px;
            o.py += py;
            o.pz += pz;
            o.vx += a;
            o.vy += b;
            o.vz += e;
            const X = g.fx[f] - R.cx,
              Y = g.fy[f] - R.cy,
              Z = g.fz[f] - R.cz,
              fx = px + a,
              fy = py + b,
              fz = pz + e;
            o.mx += Y * fz - Z * fy;
            o.my += Z * fx - X * fz;
            o.mz += X * fy - Y * fx;
          }
      o.x = o.px + o.vx;
      o.y = o.py + o.vy;
      o.z = o.pz + o.vz;
      return o;
    }
    // heat conducted into the domain through a boundary face with a known temperature, W
    conduct(i, c) {
      const f = i + this.m.nInt;
      return this.gamb[i] * this.s_.material.cp * this.gD[f] * (this.Tb[i] - this.T[c] - (this.gr.T ? this.along(this.gr.T, f, c) : 0));
    }
    fluxes() {
      const m = this.m,
        M = this.s_.material;
      return m.zones.map(z => {
        let q = 0,
          h = 0,
          A = 0,
          s = 0;
        for (let f = z.start; f < z.start + z.count; f++) {
          const i = f - m.nInt,
            c = m.owner[f];
          q -= this.md[f];
          A += this.Sm[f];
          s -= this.md[f] * this.sb[i];
          if (this.s_.models.energy)
            h +=
              this.kind[i] === WALL
                ? this.fix[i] & 1
                  ? this.conduct(i, c)
                  : this.q[i] * this.Sm[f]
                : (this.kind[i] === INLET || this.kind[i] === PIN || (this.kind[i] === FAR && this.fix[i] === 255) ? this.conduct(i, c) : 0) -
                  this.md[f] *
                    ((this.hOf ? this.hOf(this.Tb[i]) : M.cp * (this.Tb[i] - 298.15)) +
                      (this.comp ? 0.5 * (this.ub[i] ** 2 + this.vb[i] ** 2 + this.wb[i] ** 2) : 0));
        }
        return { name: z.name, type: this.zb[m.zones.indexOf(z)].type, mdot: q, heat: h, area: A, scalar: s };
      });
    }
    surf(name, field, how) {
      const m = this.m,
        z = m.zones.find(z => z.name === name);
      if (!z) return NaN;
      const F = this.field(field);
      let s = 0,
        W = 0,
        mn = 1e300,
        mx = -1e300;
      for (let f = z.start; f < z.start + z.count; f++) {
        const v = F.b[f - m.nInt],
          w = how === 'mass' ? Math.abs(this.md[f]) : this.Sm[f];
        s += v * w;
        W += w;
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      return how === 'integral' ? s : how === 'min' ? mn : how === 'max' ? mx : s / (W || 1);
    }
    vol(field, how) {
      const F = this.field(field).c,
        V = this.g.V;
      let s = 0,
        W = 0,
        mn = 1e300,
        mx = -1e300;
      for (let c = 0; c < F.length; c++) {
        s += F[c] * V[c];
        W += V[c];
        if (F[c] < mn) mn = F[c];
        if (F[c] > mx) mx = F[c];
      }
      return how === 'integral' ? s : how === 'min' ? mn : how === 'max' ? mx : s / W;
    }
    // any field at cells (c) and boundary faces (b)
    field(name) {
      const m = this.m,
        { nc, nInt, owner } = m,
        nb = this.nb,
        M = this.s_.material,
        R = this.s_.ref,
        g = this.g,
        C = new Float64Array(nc),
        B = new Float64Array(nb),
        q = 0.5 * R.rho * R.U * R.U || 1,
        set = (f, h) => {
          for (let c = 0; c < nc; c++) C[c] = f(c);
          for (let i = 0; i < nb; i++) B[i] = h ? h(i, owner[i + nInt]) : C[owner[i + nInt]];
          return { c: C, b: B };
        },
        pop = this.s_.general.pop;
      const Gr = () => {
          this.grad('u', this.u, this.ub);
          this.grad('v', this.v, this.vb);
          if (!this.two) this.grad('w', this.w, this.wb);
          else if (!this.gr.w) this.gr.w = new Float64Array(3 * nc);
        },
        sp = (a, b, c) => Math.hypot(a, b, c),
        wall = f => {
          for (let i = 0; i < nb; i++) B[i] = this.kind[i] === WALL ? f(i, owner[i + nInt]) : 0;
          return set(
            () => 0,
            i => B[i],
          );
        },
        tw = (i, c) =>
          (this.mw[i] * sp(this.u[c] - this.ub[i], this.v[c] - this.vb[i], this.w[c] - this.wb[i]) * this.gD[i + nInt]) /
          (this.Sm[i + nInt] || 1e-300),
        pb = i => (this.kind[i] === WALL || this.kind[i] === SYM ? this.pbx(i + nInt) : this.pb[i]);
      if (/pressure|cp|mach/.test(name)) this.grad('p', this.p, this.pb);
      switch (name) {
        case 'velocity-magnitude':
          return set(
            c => sp(this.u[c], this.v[c], this.w[c]),
            i => sp(this.ub[i], this.vb[i], this.wb[i]),
          );
        case 'x-velocity':
          return set(
            c => this.u[c],
            i => this.ub[i],
          );
        case 'y-velocity':
          return set(
            c => this.v[c],
            i => this.vb[i],
          );
        case 'z-velocity':
          return set(
            c => this.w[c],
            i => this.wb[i],
          );
        case 'pressure':
          return set(c => this.p[c], pb);
        case 'absolute-pressure':
          return set(
            c => this.p[c] + pop,
            i => pb(i) + pop,
          );
        case 'pressure-coefficient':
          return set(
            c => this.p[c] / q,
            i => pb(i) / q,
          );
        case 'total-pressure': {
          if (this.comp) {
            const gm = this.gamma(),
              e = gm / (gm - 1),
              f = (P, T, a, b, c) => (P + pop) * Math.pow(1 + (a * a + b * b + c * c) / (2 * M.cp * T), e) - pop;
            return set(
              c => f(this.p[c], this.T[c], this.u[c], this.v[c], this.w[c]),
              i => f(pb(i), this.Tb[i], this.ub[i], this.vb[i], this.wb[i]),
            );
          }
          return set(
            c => this.p[c] + 0.5 * this.rho[c] * (this.u[c] ** 2 + this.v[c] ** 2 + this.w[c] ** 2),
            i => pb(i) + 0.5 * this.rhob[i] * (this.ub[i] ** 2 + this.vb[i] ** 2 + this.wb[i] ** 2),
          );
        }
        case 'total-temperature':
          return set(
            c => this.T[c] + (this.u[c] ** 2 + this.v[c] ** 2 + this.w[c] ** 2) / (2 * M.cp),
            i => this.Tb[i] + (this.ub[i] ** 2 + this.vb[i] ** 2 + this.wb[i] ** 2) / (2 * M.cp),
          );
        case 'temperature':
          return set(
            c => this.T[c],
            i => this.Tb[i],
          );
        case 'density':
          return set(
            c => this.rho[c],
            i => this.rhob[i],
          );
        case 'tracer':
          return set(
            c => this.s[c],
            i => this.sb[i],
          );
        case 'mach-number': {
          const k = this.gamma() * this.R;
          return set(
            c => sp(this.u[c], this.v[c], this.w[c]) / Math.sqrt(k * this.T[c]),
            i => sp(this.ub[i], this.vb[i], this.wb[i]) / Math.sqrt(k * this.Tb[i]),
          );
        }
        case 'vorticity':
          Gr();
          if (this.two) return set(c => this.gr.v[3 * c] - this.gr.u[3 * c + 1]);
          this.vort();
          return set(c => this.sy[c]);
        case 'strain-rate':
          Gr();
          this.strain();
          return set(c => this.sx[c]);
        case 'q-criterion':
          Gr();
          return set(c => {
            const k = 3 * c,
              a = this.gr.u,
              b = this.gr.v,
              d = this.gr.w;
            return -0.5 * (a[k] ** 2 + b[k + 1] ** 2 + d[k + 2] ** 2) - a[k + 1] * b[k] - a[k + 2] * d[k] - b[k + 2] * d[k + 1];
          });
        case 'turbulent-viscosity':
          return set(
            c => this.mut[c],
            (i, c) => (this.kind[i] === WALL ? 0 : this.mut[c]),
          );
        case 'viscosity-ratio':
          return set(
            c => this.mut[c] / this.mu[c],
            (i, c) => (this.kind[i] === WALL ? 0 : this.mut[c] / this.mu[c]),
          );
        case 'viscosity':
          return set(c => this.mu[c]);
        case 'turbulent-kinetic-energy':
          return set(
            c => this.k[c],
            i => this.kb[i],
          );
        case 'turbulent-dissipation':
          return set(
            c => this.e[c],
            i => this.eb[i],
          );
        case 'specific-dissipation':
          return set(
            c => this.e[c],
            i => this.eb[i],
          );
        case 'modified-viscosity':
          return set(
            c => this.nt[c],
            i => this.ntb[i],
          );
        case 'y-plus':
          return wall(i => this.yp[i]);
        case 'wall-shear-stress':
          return wall(tw);
        case 'skin-friction-coefficient':
          return wall((i, c) => tw(i, c) / q);
        case 'wall-heat-flux':
          return wall((i, c) => (this.fix[i] & 1 ? this.conduct(i, c) / this.Sm[i + nInt] : this.q[i]));
        case 'wall-distance':
          if (!this.wd) this.wallDist();
          return set(
            c => this.wd[c],
            (i, c) => (this.kind[i] === WALL ? 0 : this.wd[c]),
          );
        case 'cell-volume':
          return set(c => this.pV[c]);
        case 'x-coordinate':
          return set(
            c => g.cx[c],
            i => g.fx[i + nInt],
          );
        case 'y-coordinate':
          return set(
            c => g.cy[c],
            i => g.fy[i + nInt],
          );
        case 'z-coordinate':
          return set(
            c => g.cz[c],
            i => g.fz[i + nInt],
          );
        case 'mass-imbalance': {
          const s = new Float64Array(nc);
          for (let f = 0; f < m.nf; f++) {
            s[owner[f]] -= this.md[f];
            if (f < nInt) s[m.neigh[f]] += this.md[f];
          }
          return set(c => s[c]);
        }
        case 'mean-velocity-magnitude': {
          const M = this.mean || this;
          return set(c => sp(M.u[c], M.v[c], M.w[c]));
        }
        case 'mean-pressure': {
          const M = this.mean || this;
          return set(c => M.p[c]);
        }
      }
      if (name.startsWith('=')) {
        const E = MR.expr(name.slice(1));
        return set(
          c =>
            E({
              x: g.cx[c],
              y: g.cy[c],
              z: g.cz[c],
              t: this.time,
              u: this.u[c],
              v: this.v[c],
              w: this.w[c],
              p: this.p[c],
              T: this.T[c],
              rho: this.rho[c],
              mu: this.mu[c],
              mut: this.mut[c],
              k: this.k[c],
              s: this.s[c],
              V: sp(this.u[c], this.v[c], this.w[c]),
            }),
          i => {
            const f = i + nInt;
            return E({
              x: g.fx[f],
              y: g.fy[f],
              z: g.fz[f],
              t: this.time,
              u: this.ub[i],
              v: this.vb[i],
              w: this.wb[i],
              p: pb(i),
              T: this.Tb[i],
              rho: this.rhob[i],
              mu: this.mub[i],
              mut: this.mut[owner[f]],
              k: this.kb[i],
              s: this.sb[i],
              V: sp(this.ub[i], this.vb[i], this.wb[i]),
            });
          },
        );
      }
      for (const x of MR.ext) {
        const F = x.field && (!x.active || x.active(this)) && x.field(this, name, set);
        if (F) return F;
      }
      throw Error('Unknown field "' + name + '".');
    }
    // cell field to nodes, honouring boundary values
    toNodes(F) {
      const m = this.m,
        g = this.g,
        nn = m.nodes.length / 3,
        S = new Float64Array(nn),
        W = new Float64Array(nn),
        X = m.nodes,
        isB = new Uint8Array(nn),
        { fOff, fN, nInt, nf, owner, neigh } = m;
      for (let f = nInt; f < nf; f++)
        for (let k = fOff[f]; k < fOff[f + 1]; k++) {
          const n = fN[k],
            w = 1 / (Math.hypot(X[3 * n] - g.fx[f], X[3 * n + 1] - g.fy[f], X[3 * n + 2] - g.fz[f]) + 1e-300);
          isB[n] = 1;
          S[n] += w * F.b[f - nInt];
          W[n] += w;
        }
      for (let f = 0; f < nf; f++)
        for (let k = fOff[f]; k < fOff[f + 1]; k++) {
          const n = fN[k];
          if (isB[n]) continue;
          for (const c of [owner[f], neigh[f]]) {
            if (c < 0) continue;
            const T = m.per && c === neigh[f] ? g.shift(f) : NOSHIFT,
              w = 1 / (Math.hypot(X[3 * n] + T[0] - g.cx[c], X[3 * n + 1] + T[1] - g.cy[c], X[3 * n + 2] + T[2] - g.cz[c]) + 1e-300);
            S[n] += w * F.c[c];
            W[n] += w;
          }
        }
      for (let n = 0; n < nn; n++) S[n] = W[n] ? S[n] / W[n] : 0;
      return S;
    }
    /* ---------- post-processing ---------- */
    // zero surface of a node function: planes and isosurfaces; returns triangles and interpolated values
    cut(sd, val) {
      const m = this.m,
        pos = [],
        out = [],
        { cf, cfl } = this,
        X = m.nodes;
      for (let c = 0; c < m.nc; c++) {
        let lo = 0,
          hi = 0;
        for (let k = cf[c]; k < cf[c + 1] && !(lo && hi); k++) {
          const f = cfl[k];
          for (let q = m.fOff[f]; q < m.fOff[f + 1]; q++)
            if (sd[m.fN[q]] >= 0) hi = 1;
            else lo = 1;
        }
        if (!lo || !hi) continue;
        const pts = new Map();
        let gx = 0,
          gy = 0,
          gz = 0;
        for (let k = cf[c]; k < cf[c + 1]; k++) {
          const f = cfl[k],
            a = m.fOff[f],
            n = m.fOff[f + 1] - a;
          for (let q = 0; q < n; q++) {
            const i = m.fN[a + q],
              j = m.fN[a + ((q + 1) % n)];
            if (sd[i] >= 0 === sd[j] >= 0) continue;
            const lo2 = Math.min(i, j),
              key = lo2 + '_' + Math.max(i, j);
            if (pts.has(key)) continue;
            const t = sd[i] / (sd[i] - sd[j]);
            pts.set(key, [
              X[3 * i] + t * (X[3 * j] - X[3 * i]),
              X[3 * i + 1] + t * (X[3 * j + 1] - X[3 * i + 1]),
              X[3 * i + 2] + t * (X[3 * j + 2] - X[3 * i + 2]),
              val[i] + t * (val[j] - val[i]),
            ]);
            const s = sd[i] >= 0 ? 1 : -1;
            gx += s * (X[3 * i] - X[3 * j]);
            gy += s * (X[3 * i + 1] - X[3 * j + 1]);
            gz += s * (X[3 * i + 2] - X[3 * j + 2]);
          }
        }
        const P = [...pts.values()];
        if (P.length < 3) continue;
        const L = Math.hypot(gx, gy, gz) || 1;
        gx /= L;
        gy /= L;
        gz /= L;
        const o = [0, 0, 0, 0];
        for (const p of P) for (let d = 0; d < 4; d++) o[d] += p[d] / P.length;
        const ax = Math.abs(gx) < 0.8 ? [1, 0, 0] : [0, 1, 0],
          e1 = [gy * ax[2] - gz * ax[1], gz * ax[0] - gx * ax[2], gx * ax[1] - gy * ax[0]],
          e2 = [gy * e1[2] - gz * e1[1], gz * e1[0] - gx * e1[2], gx * e1[1] - gy * e1[0]],
          an = p =>
            Math.atan2(
              (p[0] - o[0]) * e2[0] + (p[1] - o[1]) * e2[1] + (p[2] - o[2]) * e2[2],
              (p[0] - o[0]) * e1[0] + (p[1] - o[1]) * e1[1] + (p[2] - o[2]) * e1[2],
            );
        P.sort((a, b) => an(a) - an(b));
        for (let k = 1; k + 1 < P.length; k++)
          for (const p of [P[0], P[k], P[k + 1]]) {
            pos.push(p[0], p[1], p[2]);
            out.push(p[3]);
          }
      }
      return { pos: Float32Array.from(pos), val: Float32Array.from(out) };
    }
    locate(x, y, z, c0) {
      // walk through faces toward the point
      const m = this.m,
        g = this.g;
      let c = c0,
        was = -1;
      for (let it = 0; it < 400; it++) {
        let best = 1e-10,
          bf = -1;
        for (let k = this.cf[c]; k < this.cf[c + 1]; k++) {
          const f = this.cfl[k],
            own = m.owner[f] === c,
            s = own ? 1 : -1,
            T = !own && m.per && f < m.nInt ? g.shift(f) : NOSHIFT, // seen from the far side, a periodic face sits one period away
            v =
              (s * ((x - g.fx[f] - T[0]) * this.pS[0][f] + (y - g.fy[f] - T[1]) * this.pS[1][f] + (z - g.fz[f] - T[2]) * this.pS[2][f])) /
              (Math.hypot(this.pS[0][f], this.pS[1][f], this.pS[2][f]) * Math.cbrt(this.pV[c]) || 1e-300);
          if (v > best) {
            best = v;
            bf = f;
          }
        }
        if (bf < 0) return c;
        if (bf >= m.nInt || (m.per && this.sh[bf] >= 0)) return -1 - bf; // left the domain, or reached a periodic pair
        const to = m.owner[bf] === c ? m.neigh[bf] : m.owner[bf];
        if ((to === was || it > 60) && best < 0.2) return c; // between two cells whose shared face is bent: either will do
        was = c;
        c = to;
      }
      return -1;
    }
    find(x, y, z) {
      const g = this.g;
      let b = 0,
        d = 1e300;
      for (let c = 0; c < this.m.nc; c++) {
        const q = (g.cx[c] - x) ** 2 + (g.cy[c] - y) ** 2 + (g.cz[c] - z) ** 2;
        if (q < d) {
          d = q;
          b = c;
        }
      }
      const c = this.locate(x, y, z, b);
      return c >= 0 ? c : -1;
    }
    velAt(c, x, y, z) {
      const g = this.g,
        q = 3 * c,
        a = x - g.cx[c],
        b = y - g.cy[c],
        e = z - g.cz[c],
        U = this.gr.u,
        V = this.gr.v,
        W = this.gr.w;
      return [
        this.u[c] + U[q] * a + U[q + 1] * b + U[q + 2] * e,
        this.v[c] + V[q] * a + V[q + 1] * b + V[q + 2] * e,
        this.w[c] + W[q] * a + W[q + 1] * b + W[q + 2] * e,
      ];
    }
    trace(seeds, o = {}) {
      // streamlines, or particles with drag when o.particle = {d, rho}
      for (const [k, a] of [
        ['u', this.ub],
        ['v', this.vb],
        ['w', this.wb],
      ])
        if (!this.two || k !== 'w') this.grad(k, this[k], a);
        else if (!this.gr.w) this.gr.w = new Float64Array(3 * this.m.nc);
      const g = this.g,
        M = o.max || 3000,
        L = [],
        G = this.s_.general.gravity,
        F = o.field ? this.field(o.field) : null;
      const fates = {};
      for (const s of seeds)
        for (const dir of o.particle ? [1] : o.both ? [1, -1] : [1]) {
          let [x, y, z] = s,
            c = this.find(x, y, z);
          if (c < 0) continue;
          const P = [x, y, z],
            Q = [F ? F.c[c] : 0],
            tm = [0];
          let vp = this.velAt(c, x, y, z),
            t = 0,
            laps = 0,
            fate = 'tracked';
          if (o.particle && o.particle.v) vp = o.particle.v.slice();
          for (let n = 0; n < M; n++) {
            const h = Math.pow(this.pV[c], 1 / this.D),
              U = this.velAt(c, x, y, z),
              sp = Math.hypot(...(o.particle ? vp : U));
            if (sp < 1e-12) break;
            let dt = (0.35 * h) / sp,
              nx,
              ny,
              nz;
            if (o.particle) {
              const { d, rho } = o.particle,
                r = this.rho[c],
                mu = this.mu[c],
                rel = U.map((v, i) => v - vp[i]),
                Re = (r * Math.hypot(...rel) * d) / mu,
                Cd = Re < 1e-9 ? 0 : Re < 1000 ? (24 / Re) * (1 + 0.15 * Re ** 0.687) : 0.44,
                k = Re < 1e-9 ? (18 * mu) / (rho * d * d) : (0.75 * Cd * Re * mu) / (rho * d * d);
              const e = Math.exp(-k * dt),
                gb = G.map(v => (v * (1 - r / rho)) / k),
                vt = U.map((v, i) => v + gb[i]),
                vn = vp.map((v, i) => vt[i] + (v - vt[i]) * e);
              [nx, ny, nz] = [x, y, z].map((v, i) => v + dt * 0.5 * (vp[i] + vn[i]));
              vp = vn;
            } else {
              const mx = x + dir * 0.5 * dt * U[0],
                my = y + dir * 0.5 * dt * U[1],
                mz = z + dir * 0.5 * dt * U[2],
                cm = this.locate(mx, my, mz, c);
              const W = cm >= 0 ? this.velAt(cm, mx, my, mz) : U;
              nx = x + dir * dt * W[0];
              ny = y + dir * dt * W[1];
              nz = z + dir * dt * W[2];
            }
            const cn = this.locate(nx, ny, nz, c);
            x = nx;
            y = ny;
            z = nz;
            t += dt;
            if (cn < 0) {
              if (cn < -1) {
                const f = -1 - cn,
                  bz = this.bz[f - this.m.nInt];
                if (f < this.m.nInt) {
                  // through a periodic pair: finish this piece and carry on from the matching face
                  const s = this.m.owner[f] === c ? 1 : -1,
                    T = this.m.per[this.sh[f]].T;
                  P.push(x, y, z);
                  Q.push(Q[Q.length - 1]);
                  tm.push(t);
                  L.push({ p: Float32Array.from(P), v: Float32Array.from(Q), t: Float32Array.from(tm) });
                  c = s > 0 ? this.m.neigh[f] : this.m.owner[f];
                  x += s * T[0];
                  y += s * T[1];
                  z += s * T[2];
                  P.length = 0;
                  P.push(x, y, z);
                  Q.splice(0, Q.length - 1);
                  tm.splice(0, tm.length - 1);
                  if (++laps > 12) break;
                  continue;
                }
                if (this.kind[f - this.m.nInt] === SYM) {
                  if (o.particle) {
                    const S = this.Sm[f],
                      nn = [g.Sx[f] / S, g.Sy[f] / S, g.Sz[f] / S],
                      q = vp[0] * nn[0] + vp[1] * nn[1] + vp[2] * nn[2];
                    vp = vp.map((v, i) => v - 2 * q * nn[i]);
                    x = P[P.length - 3];
                    y = P[P.length - 2];
                    z = P[P.length - 1];
                    continue;
                  }
                }
                fate = this.m.zones[bz].name;
              }
              P.push(x, y, z);
              Q.push(Q[Q.length - 1]);
              tm.push(t);
              break;
            }
            c = cn;
            P.push(x, y, z);
            Q.push(F ? F.c[c] : sp);
            tm.push(t);
          }
          fates[fate] = (fates[fate] || 0) + 1;
          L.push({ p: Float32Array.from(P), v: Float32Array.from(Q), t: Float32Array.from(tm) });
        }
      return { lines: L, fates };
    }
    line(a, b, n, field) {
      const F = this.field(field),
        G = this.grad('_l', F.c, F.b),
        g = this.g,
        out = [];
      let c = -1;
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1),
          x = a[0] + t * (b[0] - a[0]),
          y = a[1] + t * (b[1] - a[1]),
          z = a[2] + t * (b[2] - a[2]);
        let q = c >= 0 ? this.locate(x, y, z, c) : -1;
        if (q < 0) q = this.find(x, y, z);
        if (q < 0) continue;
        c = q;
        out.push([
          t * Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
          F.c[c] + G[3 * c] * (x - g.cx[c]) + G[3 * c + 1] * (y - g.cy[c]) + G[3 * c + 2] * (z - g.cz[c]),
          x,
          y,
          z,
        ]);
      }
      return out;
    }
    probe(x, y, z, fields) {
      const c = this.find(x, y, z);
      if (c < 0) return null;
      const o = {};
      for (const f of fields) {
        const F = this.field(f),
          G = this.grad('_l', F.c, F.b),
          g = this.g;
        o[f] = F.c[c] + G[3 * c] * (x - g.cx[c]) + G[3 * c + 1] * (y - g.cy[c]) + G[3 * c + 2] * (z - g.cz[c]);
      }
      return o;
    }
    state() {
      const o = { time: this.time, iter: this.iter, step: this.step, hist: this.hist, f: {} };
      for (const k of ['u', 'v', 'w', 'p', 'T', 'k', 'e', 'nt', 's', 'mut', 'md', 'uf', 'ubar']) o.f[k] = Float64Array.from(this[k]);
      o.b = {}; // values on boundary faces that follow the last iteration rather than the settings
      for (const k of EDGE) if (this[k]) o.b[k] = Float64Array.from(this[k]);
      for (const x of MR.ext) if (x.save && (!x.active || x.active(this))) (o.x = o.x || {})[x.id] = x.save(this);
      return o;
    }
    restore(o) {
      for (const k in o.f) if (this[k] && this[k].length === o.f[k].length) this[k].set(o.f[k]);
      this.time = o.time;
      this.iter = o.iter;
      this.step = o.step;
      this.levels = 0;
      this.dtNow = 0;
      this.hist = o.hist || [];
      for (const x of MR.ext) if (x.load && o.x && o.x[x.id] && (!x.active || x.active(this))) x.load(this, o.x[x.id]);
      this.props(1, true);
      this.applyBC();
      this.saveOld(true);
      if (o.b) for (const k in o.b) if (this[k] && this[k].length === o.b[k].length) this[k].set(o.b[k]);
      // wall pressure is carried from the cell along its gradient, which must be there before the first step
      for (let i = 0; i < 3; i++) {
        this.grad('p', this.p, this.pb);
        if (this.shock) this.grad('pl', this.p, this.pb, true);
        if (!o.b) this.applyBC();
      }
      // the face velocities belong to the state: without them the first step after opening a case is a jolt that can upset a delicate run
      const { uf, ubar } = o.f;
      this.have = !!(uf && ubar && uf.length === this.uf.length && ubar.length === this.ubar.length && uf.some(v => v));
      this.inited = true;
    }
  }
  function nuTilda(r) {
    let X = r + 5;
    for (let i = 0; i < 40; i++) {
      const f = X ** 4 / (X ** 3 + 357.911) - r,
        d = (4 * X ** 3 * (X ** 3 + 357.911) - 3 * X ** 6) / (X ** 3 + 357.911) ** 2;
      X = Math.max(X - f / d, 0.1);
    }
    return X;
  }
  MR.Solver = Solver;
  MR.AMG = AMG;
  MR.ILU = ILU;
})(typeof globalThis !== 'undefined' ? globalThis : self);
