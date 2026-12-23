/* Cribwork native engine: sparse L D L' of a symmetric (real or complex) matrix, supernodal, left-looking, on all cores. */
#pragma once
#include <atomic>
#include <cstdint>
#include <memory>
#include <mutex>
#include <vector>
#include "kern.h"
#include "pool.h"
namespace cw {
void *bigAlloc(size_t bytes);   /* 64-byte aligned, null when the computer has not enough memory */
void bigFree(void *p);
struct Buf { double *p = nullptr; size_t n = 0; double *need(size_t m); ~Buf() { bigFree(p); } Buf() {} Buf(const Buf &) = delete; Buf &operator=(const Buf &) = delete; };

/* everything js/la.js worked out from the pattern alone. Shared by all factors of one pattern */
struct Symbolic {
  i64 n = 0, ns = 0, ng = 0, size = 0; int maxW = 0, maxB = 0;
  std::vector<i64> px, rp;                    /* panel starts in numbers, row list starts */
  std::vector<int> fc, rows, perm, iperm, spar, first, snCol;
  std::vector<int> gs, vw, lp, li, bpos, inv, eqAt, snOf; /* where the entries of A go */
  std::vector<double> own, sub;               /* work of a supernode, of its subtree */
  void finish();
};
struct Run { i64 a, b; };                     /* supernodes a .. b-1: a complete subtree handled by one thread */
struct Plan { int T = 0; std::vector<Run> sub; std::vector<int> top; std::vector<char> isTop; };

class Ldl {
 public:
  std::shared_ptr<const Symbolic> S;
  const int z;                                /* 1 real, 2 complex */
  double *L = nullptr;
  i64 neg = 0; double minp = 0; bool nan = false, redo = false, cancelled = false;
  std::vector<int> tiny;                      /* new numbering */
  std::atomic<int> stop{0};
  std::atomic<double> done{0};                /* 0 .. 1 */
  std::vector<double> s;                      /* scale per equation */

  Ldl(std::shared_ptr<const Symbolic> S, int z);
  ~Ldl();
  void load(const int *ptr, const int *idx, const double *a, const double *ai);
  void factor(double tol, double pert);
  void suspects();
  void again(const int *ptr, const int *idx, const double *a, const std::vector<int> &tinyEq);
  /* q numbers per equation: K right-hand sides (1, W or 2W) or one complex one. x in the new numbering */
  void solve(double *x, int K, int what = 7);
  void solveMany(const double *const *b, double *const *x, i64 k);
  void solveZ(const double *br, const double *bi, double *xr, double *xi);
  int width() const { return kern().W; }

 private:
  struct Runner { std::vector<int> map, list, rel, crel; std::vector<i64> p2; Buf dg, big, tbp, tmp, w; i64 neg = 0; double minp = 0; bool nan = false; std::vector<int> tiny; };
  std::vector<std::unique_ptr<Runner>> crew;
  std::unique_ptr<std::atomic<int>[]> head, kids;
  std::vector<int> next, lpos;
  std::vector<unsigned char> force;
  Plan plan;
  double tol = 0, pert = 0, total = 1; std::atomic<double> flops{0};
  bool fresh = true;
  void scatter(const int *ptr, const double *a, int im);
  void clear();
  void makePlan();
  bool halted() const { return stop.load(std::memory_order_relaxed) != 0; }
  void push(int owner, int d) { int h = head[owner].load(std::memory_order_relaxed); do next[d] = h; while (!head[owner].compare_exchange_weak(h, d)); }
  void process(i64 sn, Runner &R);
  void tile(i64 sn, const std::vector<int> &list, const std::vector<i64> &p2, const int *map, i64 jc0, i64 jc1, i64 jr0, i64 jr1);
  double pivot(Runner &R, double d, i64 col);
  void panel(Runner &R, double *P, i64 w, i64 nr, i64 col0, bool many);
  void down(i64 sn, double *x, int K, bool many, double *tmp, i64 lim, const int *map, double *out);
  void up(i64 sn, double *x, int K, int what, bool many, double *tmp);
};
}  // namespace cw
