// Colourings. "smooth" is the core's own palette colouring (the default WASM
// modules, unchanged). The others colour the raw modules' output: per pixel the
// escape iteration n (0xff000000 for interior pixels) and z_n as two floats.
//
// Each escaped orbit is continued here from z_n until |z| > 2^16. Once |z| > 2
// an orbit never returns, so this equals running the core with escape radius
// 2^16: the escape time levels then follow the equipotential lines and arg(z_N)
// the external rays (both are exact in the limit of a large radius).
// - binary: binary decomposition, the half plane of z_N (Im >= 0 or < 0) shades
//   the smooth palette colour; the cell edges are external rays and
//   equipotentials ("field lines" and level lines of the potential).
// - distance: distance estimate to the boundary of the set, in pixels, from the
//   gradient of the smooth iteration count nu between neighbouring pixels:
//   G = 2 ln2 2^-nu is the potential, and d = G/|grad G| = 1/(ln2 |grad nu|), the
//   geometric mean of the bounds G/(2|grad G|) <= distance <= 2G/|grad G| (small G).
//   The core computes no derivative; the gradient uses central differences
//   (one-sided at the frame's edges). A pixel next to an interior pixel has
//   distance 0. Bright near the boundary, darker further away.
// - bw: black and white, the default modules' output with every escaped
//   pixel white (the palette contains no black, see tests/raw-check.js).
// The list of colourings and their URL names are in web/view.js.
export const RAW_INTERIOR = 0xff000000;
const BAILOUT = 2 ** 32; // |z|^2 > 2^32, i.e. |z| > 2^16

// Only the default colouring uses the default WASM modules.
export function usesRaw(colouring) { return colouring === 'binary' || colouring === 'distance'; }

// Black and white: interior pixels stay black, all others become white.
// pixels: the default module's RGBA output as Uint32 (memory order).
export function blackWhite(pixels) {
  for (let i = 0; i < pixels.length; ++i) if (pixels[i] !== RAW_INTERIOR) pixels[i] = 0xffffffff;
}

// The core's palette (core/mandelbrot.c, prepare_palette), as RGBA in memory order.
export const PALETTE = (() => {
  const stops = [[0, 0, 7, 100], [655, 32, 107, 203], [1638, 180, 255, 255], [1966, 255, 245, 208],
    [2703, 255, 170, 0], [3522, 55, 13, 91], [4096, 0, 7, 100]];
  const palette = new Uint8Array(4096 * 4);
  for (let i = 0, segment = 0; i < 4096; ++i) {
    while (i >= stops[segment + 1][0]) ++segment;
    const a = stops[segment], b = stops[segment + 1], t = (i - a[0]) / (b[0] - a[0]);
    for (let k = 1; k <= 3; ++k) palette[i * 4 + k - 1] = Math.trunc(a[k] + t * (b[k] - a[k]) + 0.5);
    palette[i * 4 + 3] = 255;
  }
  return palette;
})();
// Distance ramp over log2(1 + d)/9: white at the boundary, so filaments
// thinner than a pixel light up instead of merging with the black set, then
// the palette's cyan, blue and deep blue, nearly black about 500 pixels away.
const DISTANCE_STOPS = [[0, 255, 255, 255], [0.1, 180, 255, 255], [0.35, 32, 107, 203], [0.7, 0, 7, 100], [1, 0, 2, 24]];
const DISTANCE_RAMP = (() => {
  const ramp = new Uint8Array(1024 * 4);
  for (let i = 0, segment = 0; i < 1024; ++i) {
    const t = i / 1023;
    while (t > DISTANCE_STOPS[segment + 1][0]) ++segment;
    const a = DISTANCE_STOPS[segment], b = DISTANCE_STOPS[segment + 1], u = (t - a[0]) / (b[0] - a[0]);
    for (let k = 1; k <= 3; ++k) ramp[i * 4 + k - 1] = Math.round(a[k] + u * (b[k] - a[k]));
    ramp[i * 4 + 3] = 255;
  }
  return ramp;
})();
const LOWER_HALF = 0.4; // brightness of cells with Im z_N < 0

// Colours the raw output of one rendered region (regionWidth x regionHeight
// pixels at geometry.x, geometry.y) into rgba, for its inner rectangle only
// (inner.width*inner.height*4 bytes). For "distance" the region is the tile
// plus a one-pixel apron (see apronRegion), so gradients never depend on tile
// boundaries; only the frame's own edges use one-sided differences.
// geometry: the frame's centre (doubles), pixel spacing and size, used to
// continue the orbits with c (its rounding to doubles is irrelevant once |z|>2).
// scratch: optional Float64Array reused between tiles.
export function colourTile(colouring, rgba, counts, real, imag, regionWidth, regionHeight, geometry, inner, scratch) {
  const pixels = regionWidth * regionHeight;
  const nu = scratch && scratch.length >= pixels ? scratch : new Float64Array(pixels);
  const binary = colouring === 'binary';
  const {centreReal, centreImag, spacing, frameWidth, frameHeight, x: regionX, y: regionY} = geometry;
  // Binary decomposition stores the half plane as the sign of nu.
  for (let row = 0, index = 0; row < regionHeight; ++row) {
    const ci = centreImag + (frameHeight / 2 - (regionY + row + 0.5)) * spacing;
    for (let column = 0; column < regionWidth; ++column, ++index) {
      const n = counts[index];
      if (n === RAW_INTERIOR) { nu[index] = NaN; continue; }
      const cr = centreReal + (regionX + column + 0.5 - frameWidth / 2) * spacing;
      let x = real[index], y = imag[index], xx = x * x, yy = y * y, k = n;
      // From |z|>2 the radius 2^16 is reached within 5 steps. As floats, z_n
      // can round onto |z|=2 (c near -2), where the orbit may stay: keep z_n.
      for (let step = 0; xx + yy <= BAILOUT && step < 8; ++step) { y = 2 * x * y + ci; x = xx - yy + cr; xx = x * x; yy = y * y; ++k; }
      if (!(xx + yy > BAILOUT)) { x = real[index]; y = imag[index]; xx = Math.max(4, x * x + y * y); yy = 0; k = n; }
      const value = k + 1 - Math.log2(0.5 * Math.log2(xx + yy));
      nu[index] = binary && y < 0 ? -value : value;
    }
  }
  const {x: innerX, y: innerY, width, height} = inner;
  for (let row = 0, out = 0; row < height; ++row) {
    for (let column = 0, index = (innerY + row) * regionWidth + innerX; column < width; ++column, ++index, out += 4) {
      const value = nu[index];
      if (value !== value) { rgba[out] = rgba[out + 1] = rgba[out + 2] = 0; rgba[out + 3] = 255; continue; }
      if (binary) {
        const p = (Math.floor(Math.abs(value) * 96) & 4095) * 4, scale = value < 0 ? LOWER_HALF : 1;
        rgba[out] = PALETTE[p] * scale + 0.5; rgba[out + 1] = PALETTE[p + 1] * scale + 0.5;
        rgba[out + 2] = PALETTE[p + 2] * scale + 0.5; rgba[out + 3] = 255;
        continue;
      }
      const d = distance(nu, index, innerX + column, innerY + row, regionWidth, regionHeight);
      const p = Math.round(Math.min(1, Math.log2(1 + d) / 9) * 1023) * 4;
      rgba[out] = DISTANCE_RAMP[p]; rgba[out + 1] = DISTANCE_RAMP[p + 1]; rgba[out + 2] = DISTANCE_RAMP[p + 2]; rgba[out + 3] = 255;
    }
  }
}

// The rectangle to render for a tile: one extra pixel on each side within the
// frame for "distance", else the tile itself. Tiles for "distance" are at most
// 254 x 62 (see createTileQueue), so the region fits the core's 256 x 64 tile.
export function apronRegion(colouring, tile, frameWidth, frameHeight) {
  if (colouring !== 'distance') return {x: tile.x, y: tile.y, width: tile.width, height: tile.height, inner: {x: 0, y: 0, width: tile.width, height: tile.height}};
  const x = Math.max(0, tile.x - 1), y = Math.max(0, tile.y - 1);
  const right = Math.min(frameWidth, tile.x + tile.width + 1), bottom = Math.min(frameHeight, tile.y + tile.height + 1);
  return {x, y, width: right - x, height: bottom - y, inner: {x: tile.x - x, y: tile.y - y, width: tile.width, height: tile.height}};
}

// Distance estimate in pixels; 0 next to an interior pixel.
function distance(nu, index, column, row, width, height) {
  const left = column > 0 ? nu[index - 1] : undefined, right = column < width - 1 ? nu[index + 1] : undefined;
  const up = row > 0 ? nu[index - width] : undefined, down = row < height - 1 ? nu[index + width] : undefined;
  // NaN (interior) neighbours; undefined only outside the tile.
  if (left !== left || right !== right || up !== up || down !== down) return 0;
  const value = nu[index];
  const gx = left !== undefined && right !== undefined ? (right - left) / 2 : right !== undefined ? right - value : left !== undefined ? value - left : 0;
  const gy = up !== undefined && down !== undefined ? (down - up) / 2 : down !== undefined ? down - value : up !== undefined ? value - up : 0;
  const gradient = Math.hypot(gx, gy);
  return gradient > 0 ? 1 / (Math.LN2 * gradient) : Infinity;
}
