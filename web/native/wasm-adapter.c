/* One translation unit exposes the entire core to Clang's -O3 optimizer. */
#include "../../core/mandelbrot.c"
#include "../../core/deep-zoom.c"
unsigned abi_version(void) { return 1; }
unsigned output_address(void) { return (unsigned)(uintptr_t)mandelbrot_output(); }
unsigned tile_width(void) { return MANDELBROT_TILE_WIDTH; }
unsigned tile_height(void) { return MANDELBROT_TILE_HEIGHT; }
#ifdef MANDELBROT_RAW
/* Raw module only: escape points of the last tile (see ESCAPE in mandelbrot.c). */
unsigned raw_format(void) { return 1; }
unsigned raw_real_address(void) { return (unsigned)(uintptr_t)mandelbrot_raw_real(); }
unsigned raw_imag_address(void) { return (unsigned)(uintptr_t)mandelbrot_raw_imag(); }
#endif
