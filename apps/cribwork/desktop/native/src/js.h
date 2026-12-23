/* Cribwork native engine: reading and making typed arrays, for the files that bring their own entry points (order.cpp, elem.cpp) */
#pragma once
#include <node_api.h>
#include <cstdint>
#include <exception>
#include <new>
#include <string>
namespace cw {
namespace js {
inline void *raw(napi_env env, napi_value v, napi_typedarray_type want, size_t need, size_t *len = nullptr) {
  bool is = false; napi_is_typedarray(env, v, &is); if (!is) throw std::string("an array is missing");
  napi_typedarray_type t; void *p = nullptr; size_t n = 0; napi_get_typedarray_info(env, v, &t, &n, &p, nullptr, nullptr);
  if (t != want) throw std::string("wrong kind of array");
  if (n < need) throw std::string("array too short");
  if (len) *len = n;
  return p;
}
inline bool given(napi_env env, napi_value v) { bool is = false; napi_is_typedarray(env, v, &is); return is; }
inline int *ints(napi_env env, napi_value v, size_t need = 0, size_t *len = nullptr) { return static_cast<int *>(raw(env, v, napi_int32_array, need, len)); }
inline double *reals(napi_env env, napi_value v, size_t need = 0, size_t *len = nullptr) { return static_cast<double *>(raw(env, v, napi_float64_array, need, len)); }
inline double num(napi_env env, napi_value v) { double d = 0; napi_get_value_double(env, v, &d); return d; }
inline napi_value get(napi_env env, napi_value o, const char *k) { napi_value v; napi_get_named_property(env, o, k, &v); return v; }
inline void set(napi_env env, napi_value o, const char *k, double d) { napi_value v; napi_create_double(env, d, &v); napi_set_named_property(env, o, k, v); }
/* a new array on o under the name k; the memory belongs to JavaScript */
template <class T> T *make(napi_env env, napi_value o, const char *k, size_t n) {
  static_assert(sizeof(T) == 4 || sizeof(T) == 8, "Int32Array or Float64Array");
  napi_value b, v; void *p = nullptr;
  if (napi_create_arraybuffer(env, n * sizeof(T), &p, &b) != napi_ok || (n && !p)) { bool pend = false; napi_is_exception_pending(env, &pend); if (pend) { napi_value x; napi_get_and_clear_last_exception(env, &x); } throw std::bad_alloc(); }
  napi_create_typedarray(env, sizeof(T) == 4 ? napi_int32_array : napi_float64_array, n, b, 0, &v); napi_set_named_property(env, o, k, v);
  return static_cast<T *>(p);
}
typedef napi_value (*Fn)(napi_env, napi_value *v, size_t n);
template <Fn F> napi_value safe(napi_env env, napi_callback_info info) {
  napi_value v[16]; size_t n = 16; napi_get_cb_info(env, info, &n, v, nullptr, nullptr);
  try { return F(env, v, n); }
  catch (const std::string &s) { napi_throw_error(env, "ENATIVE", s.c_str()); }
  catch (const std::bad_alloc &) { napi_throw_error(env, "ENOMEM", "out of memory"); }
  catch (const std::exception &x) { napi_throw_error(env, "ENATIVE", x.what()); }
  return nullptr;
}
}  // namespace js
}  // namespace cw
