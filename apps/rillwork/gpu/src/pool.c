#include "pool.h"
#include <stdatomic.h>
#include <stdint.h>
#ifdef _WIN32
#include <windows.h>
static SRWLOCK lock = SRWLOCK_INIT, caller = SRWLOCK_INIT; // caller: one engine thread at a time may use the pool
static CONDITION_VARIABLE wake = CONDITION_VARIABLE_INIT, done = CONDITION_VARIABLE_INIT;
#define LOCK() AcquireSRWLockExclusive(&lock)
#define UNLOCK() ReleaseSRWLockExclusive(&lock)
#define ENTER() AcquireSRWLockExclusive(&caller)
#define LEAVE() ReleaseSRWLockExclusive(&caller)
#define WAIT(c) SleepConditionVariableSRW(&(c), &lock, INFINITE, 0)
#define ALL(c) WakeAllConditionVariable(&(c))
#define THREAD DWORD WINAPI
double now_ms(void) {
  LARGE_INTEGER f, t;
  QueryPerformanceFrequency(&f);
  QueryPerformanceCounter(&t);
  return 1000.0 * (double)t.QuadPart / (double)f.QuadPart;
}
#else
#include <pthread.h>
#include <time.h>
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER, caller = PTHREAD_MUTEX_INITIALIZER; // caller: one engine thread at a time may use the pool
static pthread_cond_t wake = PTHREAD_COND_INITIALIZER, done = PTHREAD_COND_INITIALIZER;
#define LOCK() pthread_mutex_lock(&lock)
#define UNLOCK() pthread_mutex_unlock(&lock)
#define ENTER() pthread_mutex_lock(&caller)
#define LEAVE() pthread_mutex_unlock(&caller)
#define WAIT(c) pthread_cond_wait(&(c), &lock)
#define ALL(c) pthread_cond_broadcast(&(c))
#define THREAD void *
double now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return 1000.0 * (double)t.tv_sec + 1e-6 * (double)t.tv_nsec;
}
#endif
static int workers, busy;
static unsigned round_no;
static void (*job)(void *, int);
static void *job_arg;
static int job_blocks;
static atomic_int next_block;
static void work(void) {
  int b;
  while ((b = atomic_fetch_add(&next_block, 1)) < job_blocks) job(job_arg, b);
}
static THREAD loop(void *start) {
  unsigned seen = (unsigned)(uintptr_t)start; // the round before this thread was counted in
  LOCK();
  for (;;) {
    while (round_no == seen) WAIT(wake);
    seen = round_no;
    UNLOCK();
    work();
    LOCK();
    if (--busy == 0) ALL(done);
  }
  return 0;
}
int pool_start(int threads) {
  ENTER();
  while (workers + 1 < threads) {
#ifdef _WIN32
    HANDLE h = CreateThread(NULL, 256 * 1024, loop, (void *)(uintptr_t)round_no, 0, NULL);
    if (!h) break;
    CloseHandle(h);
#else
    pthread_t t;
    if (pthread_create(&t, NULL, loop, (void *)(uintptr_t)round_no)) break;
    pthread_detach(t);
#endif
    workers++;
  }
  const int n = workers + 1;
  LEAVE();
  return n;
}
void pool_run(void (*fn)(void *, int), void *arg, int blocks) {
  if (!workers || blocks < 2) {
    for (int b = 0; b < blocks; b++) fn(arg, b);
    return;
  }
  ENTER();
  LOCK();
  job = fn;
  job_arg = arg;
  job_blocks = blocks;
  atomic_store(&next_block, 0);
  busy = workers;
  round_no++;
  ALL(wake);
  UNLOCK();
  work();
  LOCK();
  while (busy) WAIT(done);
  UNLOCK();
  LEAVE();
}
