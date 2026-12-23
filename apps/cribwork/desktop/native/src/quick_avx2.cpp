/* compiled with AVX2 and FMA switched on */
#if (defined(__x86_64__) || defined(_M_X64)) && !defined(CW_PLAIN)
#define K_AVX2 1
#define QSPACE quickAvx2
#define QSPACE_NEW newQuickAvx2
#include "quick_impl.h"
#endif
