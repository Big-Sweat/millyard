/* turns member functions of a Sim into functions JS can call: numbers pass as they are, pointers as offsets into the shared memory */
#pragma once
#include <node_api.h>
#include <type_traits>
#include <utility>
#include "sim.h"
namespace cw {
namespace {
template <class C> struct Held { C c; napi_env env = nullptr; napi_ref mem = nullptr; };
template <class T> T arg(napi_env env, napi_value v, Sim &s) {
  double d = 0; napi_get_value_double(env, v, &d); (void)s;
  if constexpr (std::is_pointer<T>::value) return reinterpret_cast<T>(d != 0 ? s.base + (uint64_t)d : nullptr);
  else return (T)d;
}
template <class R> napi_value back(napi_env env, R r, Sim &s) {
  napi_value v; (void)s;
  if constexpr (std::is_pointer<R>::value) napi_create_double(env, (double)s.handle(r), &v); else napi_create_double(env, (double)r, &v);
  return v;
}
/* an error of the class a trap in WebAssembly has, so callers need no second path */
inline void trap(napi_env env) {
  napi_value g, wa, cls, msg, e; bool pending = false; napi_is_exception_pending(env, &pending); if (pending) { napi_value x; napi_get_and_clear_last_exception(env, &x); }
  napi_get_global(env, &g); napi_create_string_utf8(env, "out of memory", NAPI_AUTO_LENGTH, &msg);
  if (napi_get_named_property(env, g, "WebAssembly", &wa) == napi_ok && napi_get_named_property(env, wa, "RuntimeError", &cls) == napi_ok && napi_new_instance(env, cls, 1, &msg, &e) == napi_ok) napi_throw(env, e);
  else { pending = false; napi_is_exception_pending(env, &pending); if (!pending) napi_throw_error(env, nullptr, "out of memory"); }
}
template <class C> bool growTo(void *who, uint64_t bytes) {
  Held<C> *h = static_cast<Held<C> *>(who); napi_env env = h->env; napi_value mem, fn, n, out, buf; void *data = nullptr; size_t len = 0;
  const uint64_t pages = (bytes - h->c.have + 65535) >> 16;
  /* ask for a good deal more than needed, since growing is slow; settle for the bare need */
  uint64_t ask = pages + h->c.have / 65536 / 4 + 16; if (h->c.have / 65536 + ask > 65536) ask = pages;
  for (int t = 0; t < 2; t++, ask = pages) {
    if (napi_get_reference_value(env, h->mem, &mem) != napi_ok || napi_get_named_property(env, mem, "grow", &fn) != napi_ok) return false;
    napi_create_double(env, (double)ask, &n);
    if (napi_call_function(env, mem, fn, 1, &n, &out) == napi_ok) break;
    napi_value x; napi_get_and_clear_last_exception(env, &x); if (t) return false;
  }
  if (napi_get_named_property(env, mem, "buffer", &buf) != napi_ok || napi_get_arraybuffer_info(env, buf, &data, &len) != napi_ok) return false;
  if (data != h->c.base) return false;
  h->c.have = len; return len >= bytes;
}
template <auto F> struct Bind;
template <class C, class R, class... A, R (C::*F)(A...)> struct Bind<F> {
  template <size_t... K> static napi_value go(napi_env env, C &c, napi_value *v, std::index_sequence<K...>) {
    (void)v;
    if constexpr (std::is_void<R>::value) { (c.*F)(arg<A>(env, v[K], c)...); return nullptr; } else return back<R>(env, (c.*F)(arg<A>(env, v[K], c)...), c);
  }
  static napi_value call(napi_env env, napi_callback_info info) {
    napi_value v[16]; size_t n = 16; void *d = nullptr; napi_get_cb_info(env, info, &n, v, nullptr, &d);
    Held<C> *h = static_cast<Held<C> *>(d); h->env = env;
    try { return go(env, h->c, v, std::index_sequence_for<A...>{}); } catch (const Oom &) { h->c.failed(); trap(env); return nullptr; }
  }
};
struct Entry { const char *name; napi_callback fn; };
/* new model: argument 0 is a WebAssembly.Memory. Returns an object with one function per entry */
template <class C> napi_value create(napi_env env, napi_callback_info info, const Entry *list, size_t count) {
  napi_value v[1], buf, o; size_t n = 1; napi_get_cb_info(env, info, &n, v, nullptr, nullptr);
  Held<C> *h = new (std::nothrow) Held<C>(); if (!h) { trap(env); return nullptr; }
  void *data = nullptr; size_t len = 0;
  if (napi_get_named_property(env, v[0], "buffer", &buf) != napi_ok || napi_get_arraybuffer_info(env, buf, &data, &len) != napi_ok) { delete h; napi_throw_type_error(env, nullptr, "a WebAssembly.Memory is needed"); return nullptr; }
  napi_create_reference(env, v[0], 1, &h->mem);
  h->env = env; h->c.base = static_cast<unsigned char *>(data); h->c.have = len; h->c.grow = growTo<C>; h->c.who = h; h->c.open();
  napi_create_object(env, &o);
  for (size_t i = 0; i < count; i++) { napi_value f; napi_create_function(env, list[i].name, NAPI_AUTO_LENGTH, list[i].fn, h, &f); napi_set_named_property(env, o, list[i].name, f); }
  /* lives as long as the object; the functions keep a hidden link to it so none outlives the model */
  napi_wrap(env, o, h, [](napi_env e, void *p, void *) { Held<C> *q = static_cast<Held<C> *>(p); napi_delete_reference(e, q->mem); delete q; }, nullptr, nullptr);
  return o;
}
}  // namespace
}  // namespace cw
