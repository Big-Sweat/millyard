/* A few helper threads for copying and checking; blocks are handed out as threads become free. */
#ifndef MR_POOL_H
#define MR_POOL_H
int pool_start(int threads);                                    /* number of threads that will work, the caller included */
void pool_run(void (*fn)(void *, int), void *arg, int blocks); /* returns when fn was called for every block */
double now_ms(void);
#endif
