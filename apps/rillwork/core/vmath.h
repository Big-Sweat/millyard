/* exp, log, pow and tanh for four numbers at once, within about one unit in the last place (rational approximations after Cephes by S. Moshier,
   public domain). They give the same digits on every machine with the same instruction set, whatever its C library. */
#ifndef MR_VMATH_H
#define MR_VMATH_H
#include "core.h"
typedef uint64_t vu __attribute__((vector_size(32)));
INL vd vround(vd x) { return __builtin_elementwise_rint(x); }
/* 2^n for whole n between -1022 and 1023 */
INL vd vtwo(vd n) {
  const vd magic = sp(6755399441055744.0); /* 1.5 * 2^52: the low bits then hold n as an integer */
  const vl i = (vl)(n + magic) - (vl)magic;
  return (vd)((i + 1023) << 52);
}
INL vd vexp(vd x) {
  const vd hi = sp(709.0), lo = sp(-708.0), y = vmin(vmax(x, lo), hi);
  const vd n = vround(y * 1.4426950408889634073599);
  const vd r = y - n * 6.93145751953125E-1 - n * 1.42860682030941723212E-6, q = r * r;
  const vd p = r * ((1.26177193074810590878E-4 * q + 3.02994407707441961300E-2) * q + 9.99999999999999999910E-1);
  const vd s = ((3.00198505138664455042E-6 * q + 2.52448340349684104192E-3) * q + 2.27265548208155028766E-1) * q + 2.00000000000000000009E0;
  vd e = (1 + 2 * (p / (s - p))) * vtwo(n);
  e = sel(x > hi, sp(INFINITY), e);
  return sel(x < lo, sp(0), sel(x == x, e, x));
}
/* ordinary positive numbers; zero gives minus infinity, negative numbers give NaN */
INL vd vlog(vd x) {
  const vl b = (vl)x;
  const vd one = sp(1);
  vl e = ((b >> 52) & 0x7ff) - 1022;
  vd m = (vd)((b & 0x000fffffffffffffLL) | 0x3fe0000000000000LL); /* between 1/2 and 1 */
  const vl small = m < 0.70710678118654752440;
  e += small; /* true is -1 */
  const vd f = sel(small, 2 * m - one, m - one), k = __builtin_convertvector(e, vd), z = f * f;
  const vd p = ((((1.01875663804580931796E-4 * f + 4.97494994976747001425E-1) * f + 4.70579119878881725854E0) * f + 1.44989225341610930846E1) * f +
                1.79368678507819816313E1) * f + 7.70838733755885391666E0;
  const vd q = ((((f + 1.12873587189167450590E1) * f + 4.52279145837532221105E1) * f + 8.29875266912776603211E1) * f + 7.11544750618563894466E1) * f +
               2.31251620126765340583E1;
  vd y = f * (z * p / q) - k * 2.121944400546905827679e-4 - 0.5 * z;
  y = f + y + k * 0.693359375;
  y = sel(x > 0, y, sel(x == 0, sp(-INFINITY), sp(NAN)));
  return sel(x == sp(INFINITY), x, y);
}
INL vd vpow(vd x, vd y) { return vexp(y * vlog(x)); }
INL vd vtanh(vd x) {
  const vd a = vabs(x), z = x * x;
  const vd p = (-9.64399179425052238628E-1 * z - 9.92877231001918586564E1) * z - 1.61468768441708447952E3;
  const vd q = ((z + 1.12811678491632931402E2) * z + 2.23548839060100448583E3) * z + 4.84406305325125486048E3;
  const vd small = x + x * z * p / q, big = 1 - 2 / (vexp(2 * a) + 1), s = sel(x < 0, -big, big);
  return sel(a < 0.625, small, s);
}
INL double sexp(double x) { return vexp(sp(x))[0]; }
INL double slog(double x) { return vlog(sp(x))[0]; }
INL double spow(double x, double y) { return vpow(sp(x), sp(y))[0]; }
#endif
