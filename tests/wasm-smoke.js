const wasmModule = new WebAssembly.Module(new Uint8Array(moduleBytes));
if (WebAssembly.Module.imports(wasmModule).length) throw new Error('WASM must have zero imports');
const engine = new WebAssembly.Instance(wasmModule, {}).exports;
if (engine.abi_version() !== 1 || engine.tile_width() !== 256 || engine.tile_height() !== 64) throw new Error('WASM ABI mismatch');
if (engine.configure(0,1) || engine.render_tile(0,0,1,1)) throw new Error('Invalid viewport accepted');
if (engine.configure(3,3) !== 512 || engine.render_tile(1,1,1,1) !== 4) throw new Error('WASM render failed');
const pixel = new Uint8Array(engine.memory.buffer, engine.output_address(), 4);
if (pixel.join(',') !== '0,0,0,255') throw new Error('Known interior must be opaque black');
// Raw modules add two float tiles (z_n) next to the output tile.
if (engine.memory.buffer.byteLength > (engine.raw_format ? 393216 : 262144)) throw new Error('Unexpected fixed WASM memory');
if (engine.raw_format) {
  // An escaped pixel stores its iteration count and z_n instead of a colour.
  engine.configure_view(1, 1, 1, 1, 1e-3, 512);
  if (engine.render_tile(0, 0, 1, 1) !== 4) throw new Error('Raw render failed');
  const n = new Uint32Array(engine.memory.buffer, engine.output_address(), 1)[0];
  const re = new Float32Array(engine.memory.buffer, engine.raw_real_address(), 1)[0];
  const im = new Float32Array(engine.memory.buffer, engine.raw_imag_address(), 1)[0];
  // c=1+i: z1=1+i, z2=1+3i escapes (|z2|^2=10).
  if (n !== 2 || re !== 1 || im !== 3) throw new Error(`Raw escape mismatch: ${n} ${re} ${im}`);
}
report('WASM ABI, zero imports, fixed tile memory and known pixel passed.');
var testDone = true;
