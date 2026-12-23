#include "pool.h"
#include <condition_variable>
#include <mutex>
#include <thread>
#include <vector>
#include <cstdlib>
#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#elif defined(__APPLE__)
#include <sys/sysctl.h>
#else
#include <cstdio>
#include <sched.h>
#endif

namespace cw {
namespace {
struct Job { std::atomic<i64> next; i64 n; void (*fn)(void *, i64); void *ctx; };
/* A job may only go away once nobody is inside its slot, and until then nobody else may have the slot (taken). Without that a job inside the job
   could be handed the same slot, and each would wait for the other to leave. */
struct alignas(64) Slot { std::atomic<Job *> job{nullptr}; std::atomic<int> users{0}; std::atomic<bool> taken{false}; };
const int SLOTS = 64;

struct Pool {
  Slot slot[SLOTS];
  std::atomic<int> size{1}, sleepers{0};
  std::atomic<unsigned> gen{0};
  std::atomic<bool> stop{false};
  std::mutex mu, admin;
  std::condition_variable cv;
  std::vector<std::thread> crew;

  static void work(Job *j) { for (;;) { const i64 i = j->next.fetch_add(1, std::memory_order_relaxed); if (i >= j->n) return; j->fn(j->ctx, i); } }
  bool look(bool one) {
    bool did = false;
    for (int s = 0; s < SLOTS; s++) {
      Slot &q = slot[s];
      Job *peek = q.job.load(std::memory_order_relaxed);
      if (!peek) continue;
      q.users.fetch_add(1);
      Job *j = q.job.load();
      if (j) {
        const i64 i = j->next.fetch_add(1, std::memory_order_relaxed);
        if (i < j->n) { did = true; j->fn(j->ctx, i); if (!one) work(j); }
      }
      q.users.fetch_sub(1);
      if (did && one) return true;
    }
    return did;
  }
  void loop() {
    for (;;) {
      unsigned seen = gen.load();
      if (look(false)) continue;
      bool woke = false;
      for (int k = 0; k < 6000 && !woke; k++) { if (gen.load(std::memory_order_relaxed) != seen) woke = true; else if (k < 1500 || k & 15) relax(); else std::this_thread::yield(); }
      if (woke) continue;
      std::unique_lock<std::mutex> lk(mu);
      sleepers.fetch_add(1);
      cv.wait(lk, [&] { return gen.load() != seen || stop.load(); });
      sleepers.fetch_sub(1);
      if (stop.load()) return;
    }
  }
  void quit() {
    { std::lock_guard<std::mutex> lk(mu); stop.store(true); gen.fetch_add(1); }
    cv.notify_all();
    for (auto &t : crew) t.join();
    crew.clear(); stop.store(false);
  }
  void resize(int n) {
    std::lock_guard<std::mutex> lk(admin);
    if (n < 1) n = 1;
    if (n == size.load()) return;
    quit(); size.store(n);
    for (int i = 1; i < n; i++) crew.emplace_back([this] { loop(); });
  }
  void run(i64 n, void (*fn)(void *, i64), void *ctx) {
    Job j; j.next.store(0, std::memory_order_relaxed); j.n = n; j.fn = fn; j.ctx = ctx;
    int s = 0;
    for (; s < SLOTS; s++) if (!slot[s].taken.load(std::memory_order_relaxed) && !slot[s].taken.exchange(true)) { slot[s].job.store(&j); break; }
    if (s < SLOTS) { gen.fetch_add(1); if (sleepers.load() > 0) { { std::lock_guard<std::mutex> lk(mu); } cv.notify_all(); } }
    work(&j);
    if (s == SLOTS) return;
    slot[s].job.store(nullptr);
    for (int k = 0; slot[s].users.load() > 0; k++) { if (k < 4000) relax(); else std::this_thread::yield(); }
    slot[s].taken.store(false);
  }
};
/* never destroyed: the process may exit while workers sleep */
Pool &pool() { static Pool *p = new Pool; return *p; }
std::once_flag sized;
void first() { std::call_once(sized, [] { int n = 0; if (const char *e = std::getenv("CRIBWORK_THREADS")) n = std::atoi(e); pool().resize(n > 0 ? n : physicalCores()); }); }
}  // namespace

int logicalCores() {
#if defined(__linux__)
  cpu_set_t set; if (!sched_getaffinity(0, sizeof set, &set)) { const int n = CPU_COUNT(&set); if (n > 0) return n; }
#endif
  const int n = (int)std::thread::hardware_concurrency(); return n > 0 ? n : 1;
}
/* two threads on one core share its arithmetic units, so a second one per core gains nothing in these kernels */
int physicalCores() {
  const int all = logicalCores(); int n = 0;
#if defined(_WIN32)
  DWORD len = 0; GetLogicalProcessorInformationEx(RelationProcessorCore, nullptr, &len);
  std::vector<char> b(len);
  if (len && GetLogicalProcessorInformationEx(RelationProcessorCore, reinterpret_cast<PSYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX>(b.data()), &len))
    for (DWORD at = 0; at < len; n++) at += reinterpret_cast<PSYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX>(b.data() + at)->Size;
#elif defined(__APPLE__)
  size_t len = sizeof n; if (sysctlbyname("hw.physicalcpu", &n, &len, nullptr, 0)) n = 0;
#else
  for (int c = 0; c < 1024; c++) {
    char p[96]; std::snprintf(p, sizeof p, "/sys/devices/system/cpu/cpu%d/topology/thread_siblings_list", c);
    FILE *f = std::fopen(p, "r"); if (!f) { if (c > all) break; continue; }
    int lead = -1; if (std::fscanf(f, "%d", &lead) == 1 && lead == c) n++;
    std::fclose(f);
  }
#endif
  if (n < 1 || n > all) n = all;
  if (n == 1 && all > 1) n = all; /* small virtual machines often hide what the cores are */
  return n;
}
int threads() { first(); return pool().size.load(std::memory_order_relaxed); }
void setThreads(int n) { first(); pool().resize(n > 0 ? n : physicalCores()); }
void run(i64 n, void (*fn)(void *, i64), void *ctx) { pool().run(n, fn, ctx); }
bool help() { return pool().look(true); }
void nap() { std::this_thread::yield(); }
}  // namespace cw
