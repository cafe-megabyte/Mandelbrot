/* nucleus.wasm: the minibrot search (core/nucleus.c) with the deep-zoom
 * fixed-point arithmetic it reuses. A separate module, so the render engines
 * (wasm-adapter.c) are compiled exactly as before and never contain it.
 * The WASM linker keeps every external function, so the engine sources get
 * internal linkage here: Clang drops all the search does not use. */
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunused-function"
#pragma clang attribute push(__attribute__((internal_linkage)), apply_to = function)
#include "../../core/mandelbrot.c"
#include "../../core/deep-zoom.c"
#pragma clang attribute pop
#pragma clang diagnostic pop
#include "../../core/nucleus.c"
