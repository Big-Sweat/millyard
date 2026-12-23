/* The part of Node-API that Millrace uses (stable C ABI), looked up at run time in the program that loads the addon. */
#ifndef MR_NAPI_H
#define MR_NAPI_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef int napi_status;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
typedef void (*napi_finalize)(napi_env, void *, void *);
enum { napi_undefined, napi_null, napi_boolean, napi_number, napi_string, napi_symbol, napi_object, napi_function, napi_external };
enum { napi_int8_array, napi_uint8_array, napi_uint8_clamped_array, napi_int16_array, napi_uint16_array, napi_int32_array, napi_uint32_array, napi_float32_array, napi_float64_array };
#define NAPI_FUNCS(F) \
  F(napi_get_undefined, (napi_env, napi_value *)) \
  F(napi_get_null, (napi_env, napi_value *)) \
  F(napi_get_boolean, (napi_env, bool, napi_value *)) \
  F(napi_create_object, (napi_env, napi_value *)) \
  F(napi_create_array, (napi_env, napi_value *)) \
  F(napi_create_double, (napi_env, double, napi_value *)) \
  F(napi_create_string_utf8, (napi_env, const char *, size_t, napi_value *)) \
  F(napi_create_function, (napi_env, const char *, size_t, napi_callback, void *, napi_value *)) \
  F(napi_create_external, (napi_env, void *, napi_finalize, void *, napi_value *)) \
  F(napi_get_value_external, (napi_env, napi_value, void **)) \
  F(napi_get_value_double, (napi_env, napi_value, double *)) \
  F(napi_get_value_bool, (napi_env, napi_value, bool *)) \
  F(napi_get_value_string_utf8, (napi_env, napi_value, char *, size_t, size_t *)) \
  F(napi_typeof, (napi_env, napi_value, int *)) \
  F(napi_get_cb_info, (napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **)) \
  F(napi_set_named_property, (napi_env, napi_value, const char *, napi_value)) \
  F(napi_get_named_property, (napi_env, napi_value, const char *, napi_value *)) \
  F(napi_get_element, (napi_env, napi_value, uint32_t, napi_value *)) \
  F(napi_set_element, (napi_env, napi_value, uint32_t, napi_value)) \
  F(napi_is_typedarray, (napi_env, napi_value, bool *)) \
  F(napi_get_typedarray_info, (napi_env, napi_value, int *, size_t *, void **, napi_value *, size_t *)) \
  F(napi_throw_error, (napi_env, const char *, const char *))
#define NAPI_DECL(N, A) typedef napi_status(*N##_fn) A; extern N##_fn N;
NAPI_FUNCS(NAPI_DECL)
int napi_load(void); /* 0 when every function was found */
#if defined(_WIN32)
#define MR_EXPORT __declspec(dllexport)
#else
#define MR_EXPORT __attribute__((visibility("default")))
#endif
#endif
