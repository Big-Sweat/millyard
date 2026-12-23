/* compiled with AVX2 switched on; only called when the processor has it */
#if defined(__x86_64__) || defined(_M_X64)
#define ELEM elemAvx2
#include "elem_impl.h"
#endif
