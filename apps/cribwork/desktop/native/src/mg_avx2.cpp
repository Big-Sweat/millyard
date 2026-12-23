/* compiled with AVX2 and FMA switched on */
#if (defined(__x86_64__) || defined(_M_X64)) && !defined(CW_PLAIN)
#define M_AVX2 1
#define MSPACE mgSpaceAvx2
#define MTABLE mgAvx2
#include "mg_impl.h"
#endif
