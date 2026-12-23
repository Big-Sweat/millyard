/* compiled with AVX-512 switched on */
#if (defined(__x86_64__) || defined(_M_X64)) && !defined(CW_PLAIN)
#define K_AVX512 1
#define KTABLE kernAvx512
#define KNAME "avx512"
#define KRATE 4.5e10
#include "kern_impl.h"
#endif
