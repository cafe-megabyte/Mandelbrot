// Raw modules (MANDELBROT_RAW): every pixel must agree with the default module.
// Interior pixels are identical; an escaped pixel's (n, z_n) must give the
// default module's palette index (floats for z_n allow one index step).
// Also checks the JavaScript colourings (web/colouring.js) on real output.
var testDone = false;
const {createView, decimalFixed, writeCentre, renderBands} = new Function(readText('web/view.js').replace(/^export /gm, '') +
  '\nreturn {createView, decimalFixed, writeCentre, renderBands};')();
const {colourTile, apronRegion, usesRaw, PALETTE, RAW_INTERIOR} = new Function(readText('web/colouring.js').replace(/^export /gm, '') +
  '\nreturn {colourTile, apronRegion, usesRaw, PALETTE, RAW_INTERIOR};')();
const check = (condition, message) => { if (!condition) throw new Error(message); };
const load = name => new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(readBytes(`build/internal/wasm/${name}.wasm`))), {}).exports;
const pairs = ['scalar', 'simd'].map(variant => ({variant, plain: load(`engine-${variant}`), raw: load(`engine-${variant}-raw`)}));

// The JavaScript palette is the core's.
{
  const engine = pairs[0].plain, packed = new Uint32Array(PALETTE.buffer);
  check(engine.configure(3, 3) === 512, 'configure');
  const seen = new Set(packed);
  check(packed.length === 4096 && !seen.has(0xff000000), 'Palette must not contain black');
}

function phaseIndex(n, re, im) {
  const magnitude = re * re + im * im;
  return Math.floor(96 * (n + 1 - Math.log2(0.5 * Math.log2(magnitude)))) & 4095;
}
let pixels = 0, exact = 0, escaped = 0;
function compare(label, plainOutput, counts, real, imag) {
  const palette = new Uint32Array(PALETTE.buffer);
  for (let i = 0; i < counts.length; ++i) {
    ++pixels;
    const colour = plainOutput[i], n = counts[i];
    if (n === RAW_INTERIOR) { check(colour === 0xff000000, `${label}: raw interior, default colour at ${i}`); ++exact; continue; }
    check(colour !== 0xff000000, `${label}: default interior, raw escape n=${n} at ${i}`);
    // Floats may round z_n onto the escape circle (c near -2), never inside.
    check(real[i] * real[i] + imag[i] * imag[i] >= 4 * (1 - 2 ** -21), `${label}: z_n inside the escape radius at ${i}`);
    ++escaped;
    const index = phaseIndex(n, real[i], imag[i]);
    if (palette[index] === colour) { ++exact; continue; }
    check(palette[(index + 1) & 4095] === colour || palette[(index + 4095) & 4095] === colour,
      `${label}: palette index mismatch at ${i} (n=${n}, z=${real[i]},${imag[i]})`);
  }
}
function outputs(engine, count) {
  const memory = engine.memory.buffer;
  return {colours: new Uint32Array(memory, engine.output_address(), count).slice(),
    real: engine.raw_real_address ? new Float32Array(memory, engine.raw_real_address(), count).slice() : null,
    imag: engine.raw_imag_address ? new Float32Array(memory, engine.raw_imag_address(), count).slice() : null};
}

// Shallow views: full set, seahorse valley, a mini-brot spiral, the cusp.
for (const {variant, plain, raw} of pairs) {
  check(raw.raw_format() === 1 && !plain.raw_format, 'raw_format export');
  for (const [cr, ci, spacing, limit] of [[-0.75, 0, 3 / 200, 512], [-0.7453, 0.1127, 6.5e-7, 2048],
      [-0.10109636384562, 0.95628651080914, 1e-11, 4096], [0.25000011, 0, 1e-10, 9472], [-1.25, 0.3, 1e-3, 64]]) {
    for (const engine of [plain, raw]) check(engine.configure_view(300, 150, cr, ci, spacing, limit) === limit, 'configure_view');
    for (const [x, y, w, h] of [[0, 0, 256, 64], [44, 86, 256, 64], [100, 40, 37, 11], [299, 149, 1, 1]]) {
      check(plain.render_tile(x, y, w, h) === w * h * 4 && raw.render_tile(x, y, w, h) === w * h * 4, 'render_tile');
      const a = outputs(plain, w * h), b = outputs(raw, w * h);
      compare(`${variant} shallow ${cr},${ci}`, a.colours, b.colours, b.real, b.imag);
    }
  }
}

// Deep views: the reference comes from the default module and is copied into
// the raw module, as the app does (the payload is position independent).
function deepTile(engine, view, exponent, width, height, reference) {
  const sign = BigInt(view.real) < 0n ? -1 : 1, imagSign = BigInt(view.imag) < 0n ? -1 : 1;
  let bits = view.bits;
  for (;;) {
    check(engine.deep_allocate(bits, view.iterations), 'deep_allocate');
    writeCentre(engine, {...view, bits: view.bits});
    if (reference) {
      check(reference.byteLength === engine.deep_data_size(), 'reference size');
      new Uint8Array(engine.memory.buffer, engine.deep_data_address(), reference.byteLength).set(reference);
    } else {
      engine.deep_begin(sign, imagSign, 1, exponent, width, height);
      while (!engine.deep_reference(128)) {}
      if (engine.deep_needs_precision()) { bits += 64; continue; }
      engine.deep_finish();
    }
    engine.deep_configure(width, height, 1, exponent, view.iterations, sign, imagSign);
    let bytes = engine.deep_render_tile(0, 0, width, height);
    while (!bytes && (engine.deep_reference_paused?.() || engine.deep_needs_precision())) {
      if (!engine.deep_reference_paused?.()) { bits += 64; check(engine.deep_grow_precision(bits), 'grow'); }
      bytes = engine.deep_render_tile_resume(0, 0, width, height);
    }
    check(bytes === width * height * 4, 'deep tile');
    return new Uint8Array(engine.memory.buffer, engine.deep_data_address(), engine.deep_data_size()).slice();
  }
}
for (const {variant, plain, raw} of pairs) {
  for (const fixture of [{r: '-0.743643887037151', i: '0.13182590420533', e: -32, limit: 4096},
      {r: '-1.7490812690237', i: '0.0000018', e: -60, limit: 4096},
      {r: '-2', i: '0', e: -400, limit: 2048}, {r: '0', i: '1', e: -1600, limit: 4096}]) {
    const bits = Math.ceil((-2 * fixture.e + 192) / 32) * 32;
    const view = {bits, real: decimalFixed(fixture.r, bits).toString(), imag: decimalFixed(fixture.i, bits).toString(), iterations: fixture.limit};
    const reference = deepTile(plain, view, fixture.e, 64, 32);
    const a = outputs(plain, 64 * 32);
    deepTile(raw, view, fixture.e, 64, 32, fixture.e < -80 ? reference : null);
    const b = outputs(raw, 64 * 32);
    compare(`${variant} deep 2^${fixture.e}`, a.colours, b.colours, b.real, b.imag);
  }
}
check(escaped > 10000 && exact / pixels > 0.999, `Too few exact palette matches: ${exact}/${pixels}`);

// Colourings on real raw output.
{
  const engine = pairs[1].raw, width = 200, height = 120, spacing = 3 / width;
  engine.configure_view(width, height, -0.75, 0, spacing, 512);
  const geometry = {centreReal: -0.75, centreImag: 0, spacing, frameWidth: width, frameHeight: height};
  // A binary decomposition pixel and its conjugate lie in opposite half planes.
  const tile = {x: 0, y: 0, width, height: 60};
  check(engine.render_tile(0, 0, width, 60) === width * 60 * 4, 'render');
  const {colours, real, imag} = outputs(engine, width * 60);
  const rgba = new Uint8Array(width * 60 * 4);
  colourTile('binary', rgba, colours, real, imag, width, 60, {...geometry, x: 0, y: 0}, apronRegion('binary', tile, width, height).inner);
  // Upper half plane cells keep the palette colour, lower ones are darker.
  const palette = new Uint32Array(PALETTE.buffer), packed = new Uint32Array(rgba.buffer);
  let dark = 0, light = 0;
  for (let i = 0; i < width * 60; ++i) if (colours[i] !== RAW_INTERIOR) {
    if (palette.includes(packed[i])) ++light; else ++dark;
  }
  check(dark > 100 && light > 100, `Binary decomposition shows both half planes (${dark}/${light})`);
  // Distance: the apron region stays inside the frame and the core's tile.
  const region = apronRegion('distance', {x: 10, y: 0, width: 254, height: 62}, 300, 200);
  check(region.x === 9 && region.y === 0 && region.width === 256 && region.height === 63 &&
    region.inner.x === 1 && region.inner.y === 0, 'apron region');
  // Pixels next to the set are dark, far ones bright, and a tile gives the
  // same colours as the same pixels inside a larger tile.
  const big = {x: 40, y: 20, width: 120, height: 40};
  const render = t => {
    const r = apronRegion('distance', t, width, height);
    engine.render_tile(r.x, r.y, r.width, r.height);
    const o = outputs(engine, r.width * r.height), out = new Uint8Array(t.width * t.height * 4);
    colourTile('distance', out, o.colours, o.real, o.imag, r.width, r.height, {...geometry, x: r.x, y: r.y}, r.inner);
    return out;
  };
  const whole = render(big), part = render({x: 70, y: 30, width: 17, height: 9});
  for (let row = 0; row < 9; ++row) for (let column = 0; column < 17; ++column) for (let k = 0; k < 4; ++k)
    check(part[(row * 17 + column) * 4 + k] === whole[((row + 10) * 120 + column + 30) * 4 + k], 'Distance colours depend on the tile');
  const corner = render({x: 0, y: 0, width: 4, height: 4});
  check(corner[0] + corner[1] + corner[2] < 300, 'Far pixel must be dark');
  // Next to an interior pixel the distance is 0: white.
  let boundary = 0;
  for (let row = 1; row < 39; ++row) for (let column = 1; column < 119; ++column) {
    const i = (row * 120 + column) * 4;
    if (whole[i] + whole[i + 1] + whole[i + 2] === 765) ++boundary;
  }
  check(boundary > 100, 'Boundary pixels must be white');
  check(usesRaw('binary') && usesRaw('distance') && !usesRaw('smooth') && !usesRaw(undefined), 'usesRaw');
}
// Binary decomposition never mirrors rows; distance keeps the mirroring.
{
  const view = createView(); view.set({real: '-0.5', imag: '0', zoom: 1, colouring: 'binary'});
  check(!renderBands(101, view.snapshot(200, 101)).mirroredRows, 'Binary rows must not be mirrored');
  view.set({real: '-0.5', imag: '0', zoom: 1, colouring: 'distance'});
  check(renderBands(101, view.snapshot(200, 101)).mirroredRows > 0, 'Distance rows are mirrored');
}
// Distance jobs leave room for the apron and stop splitting at 8 rows.
{
  const {createTileQueue} = new Function('renderBands', readText('web/tile-queue.js').replace(/^import .*$/gm, '').replace(/^export /gm, '') +
    '\nreturn {createTileQueue};')(renderBands);
  const view = createView(); view.set({real: '-0.7436438870371587', imag: '0.1318259042053', zoom: 40, colouring: 'distance'});
  const target = view.snapshot(1000, 700), queue = createTileQueue(1000, 700, target);
  let covered = 0;
  queue.observe(1000, 100);
  for (let job; (job = queue.take());) {
    check(job.width <= 254 && job.height <= 62 && (job.height >= 8 || job.y + job.height === 700 || job.height === target.height), `Distance job ${JSON.stringify(job)}`);
    covered += job.width * job.height * (job.mirrorY === null ? 1 : 2);
  }
  check(covered === 1000 * 700, 'Distance jobs cover the frame');
}
report(`Raw modules match the default modules (${pixels} pixels, ${(100 * exact / pixels).toFixed(3)}% exact palette index, shallow and deep to 2^-1600); colourings passed.`);
testDone = true;
