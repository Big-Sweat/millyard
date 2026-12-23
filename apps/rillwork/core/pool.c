/* Thread pool of the Millrace native core. One pool per process; it starts when first used and never stops the host from exiting. */
#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE
#endif
#include "core.h"
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
typedef SRWLOCK Mutex;
typedef CONDITION_VARIABLE Cond;
#define LOCK(m) AcquireSRWLockExclusive(m)
#define UNLOCK(m) ReleaseSRWLockExclusive(m)
#define WAIT(c, m) SleepConditionVariableSRW(c, m, INFINITE, 0)
#define WAKEALL(c) WakeAllConditionVariable(c)
#define MUTEX0 SRWLOCK_INIT
#define COND0 CONDITION_VARIABLE_INIT
#define YIELD() SwitchToThread()
#else
#include <pthread.h>
#include <sched.h>
#include <time.h>
#include <unistd.h>
#ifdef __APPLE__
#include <pthread/qos.h>
#include <sys/sysctl.h>
#endif
typedef pthread_mutex_t Mutex;
typedef pthread_cond_t Cond;
#define LOCK(m) pthread_mutex_lock(m)
#define UNLOCK(m) pthread_mutex_unlock(m)
#define WAIT(c, m) pthread_cond_wait(c, m)
#define WAKEALL(c) pthread_cond_broadcast(c)
#define MUTEX0 PTHREAD_MUTEX_INITIALIZER
#define COND0 PTHREAD_COND_INITIALIZER
#define YIELD() sched_yield()
#endif
#if defined(__x86_64__) || defined(_M_X64)
#define PAUSE() __builtin_ia32_pause()
#elif defined(__aarch64__)
#define PAUSE() __asm__ __volatile__("isb" ::: "memory") /* yield does nothing on Apple cores; isb waits a few dozen cycles */
#else
#define PAUSE() ((void)0)
#endif

#define MAXT 256
#define GEN 0xffffffu
/* the blocks a thread still has to do: generation (24 bits), first (20), one past the last (20), changed only by compare-and-swap */
#define PACK(g, lo, hi) (((uint64_t)((g) & GEN) << 40) | ((uint64_t)(lo) << 20) | (uint64_t)(hi))
typedef struct {
  _Alignas(128) _Atomic uint64_t r;
} Queue;
typedef struct {
  Task fn;
  void *arg;
  int n, T;
} Job;
static _Alignas(128) _Atomic uint32_t gen;
static _Alignas(128) _Atomic int done;
static _Alignas(128) _Atomic int sleepers;
static _Alignas(128) Queue queue[MAXT];
static Job jobs[64]; /* a worker that wakes late may still look at an old job, so the last 64 are kept */
static Mutex region = MUTEX0, door = MUTEX0;
static Cond bell = COND0;
static int T, wanted, started, cpus;
static _Atomic int quit;
static double spin = 0; /* seconds a worker waits awake for the next task */
static int spinAsked = -1;
static void *pad[MAXT];
static size_t padSize[MAXT];
double pool_serial, pool_wall;
int pool_clock;
/* For planning on a machine that is not at hand: with one real thread and pool_clock 2, every block is timed and the region is replayed on `fast` cores of
   this speed and `slow` ones of a fraction of it, each block going to whoever is free first. pool_modelled adds up the times the regions would take. */
double pool_modelled, pool_regions, pool_fast = 8, pool_slow = 16, pool_rate = 0.6, pool_cost = 3e-6;
static double pool_cpu(void) { /* time this thread really had the processor, where the system can tell */
#ifdef CLOCK_THREAD_CPUTIME_ID
  struct timespec t;
  clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t);
  return t.tv_sec + 1e-9 * t.tv_nsec;
#else
  return pool_now();
#endif
}
static void replay(const double *d, int n) {
  double at[MAXT] = {0}, end = 0;
  const int f = (int)pool_fast, T = imin(MAXT, imax(1, f + (int)pool_slow));
  for (int b = 0; b < n; b++) {
    int k = 0;
    for (int t = 1; t < T; t++)
      if (at[t] < at[k]) k = t;
    at[k] += k < f ? d[b] : d[b] / pool_rate;
    if (at[k] > end) end = at[k];
  }
  pool_modelled += end + (n > 1 ? pool_cost : 0);
  pool_regions += n > 1;
}
#ifdef _WIN32
static HANDLE thr[MAXT];
#else
static pthread_t thr[MAXT];
#endif

double pool_now(void) {
#ifdef _WIN32
  static LARGE_INTEGER f;
  LARGE_INTEGER t;
  if (!f.QuadPart) QueryPerformanceFrequency(&f);
  QueryPerformanceCounter(&t);
  return (double)t.QuadPart / (double)f.QuadPart;
#else
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + 1e-9 * t.tv_nsec;
#endif
}
void *alloc64(size_t bytes) {
  bytes = (bytes + 191) & ~(size_t)63;
#ifdef _WIN32
  return _aligned_malloc(bytes, 64);
#else
  void *p = 0;
  return posix_memalign(&p, 64, bytes) ? 0 : p;
#endif
}
void free64(void *p) {
#ifdef _WIN32
  _aligned_free(p);
#else
  free(p);
#endif
}
void *scratch(int t, size_t bytes) {
  if (padSize[t] < bytes) {
    free64(pad[t]);
    padSize[t] = bytes + bytes / 4 + 4096;
    pad[t] = alloc64(padSize[t]);
    memset(pad[t], 0, padSize[t]);
  }
  return pad[t];
}
int pool_max(void) {
  if (!cpus) {
#ifdef _WIN32
    cpus = (int)GetActiveProcessorCount(ALL_PROCESSOR_GROUPS);
#else
    cpus = (int)sysconf(_SC_NPROCESSORS_ONLN);
#ifdef __linux__
    cpu_set_t s;
    if (!sched_getaffinity(0, sizeof s, &s) && CPU_COUNT(&s) > 0) cpus = CPU_COUNT(&s);
#endif
#endif
    if (cpus < 1) cpus = 1;
    if (cpus > MAXT) cpus = MAXT;
  }
  return cpus;
}

static void work(uint32_t g, int t) {
  const Job *j = &jobs[g & 63];
  const int n = j->T;
  int did = 0;
  for (;;) {
    uint64_t r = atomic_load_explicit(&queue[t].r, memory_order_acquire);
    const uint32_t lo = (r >> 20) & 0xfffff, hi = r & 0xfffff;
    if ((r >> 40) != (g & GEN) || lo >= hi) break;
    if (atomic_compare_exchange_weak_explicit(&queue[t].r, &r, r + (1u << 20), memory_order_acq_rel, memory_order_relaxed)) {
      j->fn(j->arg, (int)lo, t);
      did++;
    }
  }
  for (int k = 1; k < n; k++) {
    int v = t + k;
    if (v >= n) v -= n;
    for (;;) {
      uint64_t r = atomic_load_explicit(&queue[v].r, memory_order_acquire);
      const uint32_t lo = (r >> 20) & 0xfffff, hi = r & 0xfffff;
      if ((r >> 40) != (g & GEN) || lo >= hi) break;
      if (atomic_compare_exchange_weak_explicit(&queue[v].r, &r, r - 1, memory_order_acq_rel, memory_order_relaxed)) {
        j->fn(j->arg, (int)hi - 1, t);
        did++;
      }
    }
  }
  if (did) atomic_fetch_add_explicit(&done, did, memory_order_release);
}
#ifdef _WIN32
static DWORD WINAPI worker(void *p)
#else
static void *worker(void *p)
#endif
{
  const int t = (int)(intptr_t)p;
#ifdef _WIN32
  /* ask Windows not to park these threads on slow clocks when the window is in the background */
  typedef BOOL(WINAPI * SetInfo)(HANDLE, int, void *, DWORD);
  struct {
    ULONG version, control, state;
  } q = {1, 1, 0};
  SetInfo f = (SetInfo)(void *)GetProcAddress(GetModuleHandleA("kernel32.dll"), "SetThreadInformation");
  if (f) f(GetCurrentThread(), 3 /* ThreadPowerThrottling */, &q, sizeof q);
#elif defined(__APPLE__)
  pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED, 0); /* performance cores first, efficiency cores as well */
#endif
  uint32_t seen = atomic_load(&gen);
  while (!atomic_load_explicit(&quit, memory_order_relaxed)) {
    uint32_t g = atomic_load_explicit(&gen, memory_order_acquire);
    if (g == seen) {
      if (spin > 0) {
        const double t0 = pool_now();
        do
          for (int i = 0; i < 64 && g == seen; i++) {
            PAUSE();
            g = atomic_load_explicit(&gen, memory_order_acquire);
          }
        while (g == seen && pool_now() - t0 < spin && !atomic_load_explicit(&quit, memory_order_relaxed));
      }
      if (g == seen) {
        LOCK(&door);
        atomic_fetch_add(&sleepers, 1);
        while (atomic_load(&gen) == seen && !atomic_load(&quit)) WAIT(&bell, &door);
        atomic_fetch_sub(&sleepers, 1);
        UNLOCK(&door);
      }
      continue;
    }
    seen = g;
    work(g, t);
  }
  return 0;
}
static void stop(void) {
  if (!started) return;
  LOCK(&door);
  atomic_store(&quit, 1);
  WAKEALL(&bell);
  UNLOCK(&door);
  for (int t = 1; t < started; t++) {
#ifdef _WIN32
    WaitForSingleObject(thr[t], INFINITE);
    CloseHandle(thr[t]);
#else
    pthread_join(thr[t], 0);
#endif
  }
  started = 0;
  atomic_store(&quit, 0);
}
static void start(void) {
  T = wanted > 0 ? imin(wanted, MAXT) : pool_max();
  /* waiting awake only pays when every thread has a core of its own */
  spin = spinAsked >= 0 ? 1e-6 * spinAsked : T > pool_max() ? 0 : pool_max() <= 2 ? 20e-6 : 300e-6;
  started = T;
  for (int t = 1; t < T; t++) {
#ifdef _WIN32
    thr[t] = CreateThread(0, 1 << 20, worker, (void *)(intptr_t)t, 0, 0);
    if (!thr[t]) {
#else
    pthread_attr_t a;
    pthread_attr_init(&a);
    pthread_attr_setstacksize(&a, 1 << 20);
    const int bad = pthread_create(&thr[t], &a, worker, (void *)(intptr_t)t);
    pthread_attr_destroy(&a);
    if (bad) {
#endif
      T = started = t;
      break;
    }
  }
}
void pool_set(int threads, int spin_us) {
  LOCK(&region);
  stop();
  wanted = threads;
  spinAsked = spin_us;
  T = wanted > 0 ? imin(wanted, MAXT) : pool_max();
  UNLOCK(&region);
}
int pool_threads(void) { return T ? T : wanted > 0 ? imin(wanted, MAXT) : pool_max(); }

void par(int n, Task fn, void *arg) {
  if (n <= 0) return;
  const double t0 = pool_clock == 2 ? pool_cpu() : pool_clock ? pool_now() : 0;
  LOCK(&region); /* several workers of one program may call in; they take turns */
  if (!started && n > 1) start();
  if (T < 2 || n < 2) {
    if (pool_clock == 2 && n <= 1024) {
      static double d[1024];
      double t = pool_cpu();
      for (int b = 0; b < n; b++) {
        fn(arg, b, 0);
        const double e = pool_cpu();
        d[b] = e - t;
        t = e;
      }
      replay(d, n);
    } else
      for (int b = 0; b < n; b++) fn(arg, b, 0);
    if (pool_clock) {
      const double d = (pool_clock == 2 ? pool_cpu() : pool_now()) - t0;
      pool_wall += d;
      if (n < 2) pool_serial += d;
    }
    UNLOCK(&region);
    return;
  }
  const uint32_t g = atomic_load_explicit(&gen, memory_order_relaxed) + 1;
  jobs[g & 63] = (Job){fn, arg, n, T};
  atomic_store_explicit(&done, 0, memory_order_relaxed);
  for (int t = 0; t < T; t++)
    atomic_store_explicit(&queue[t].r, PACK(g, (uint64_t)((int64_t)n * t / T), (uint64_t)((int64_t)n * (t + 1) / T)), memory_order_release);
  atomic_store(&gen, g);
  if (atomic_load(&sleepers) > 0) {
    LOCK(&door);
    WAKEALL(&bell);
    UNLOCK(&door);
  }
  work(g, 0);
  for (int k = 0; atomic_load_explicit(&done, memory_order_acquire) != n; k++) {
    if (k < 2000 && spin > 0) PAUSE();
    else YIELD();
  }
  if (pool_clock) pool_wall += pool_now() - t0;
  UNLOCK(&region);
}
