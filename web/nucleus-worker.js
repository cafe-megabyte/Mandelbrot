// "Centre minibrot": all orbit arithmetic runs in nucleus.wasm (core/nucleus.c),
// a module of its own that the render engines never load. This worker only
// sequences its calls and turns the result into a view: nucleus, size and
// rotation give the minibrot's frame, its optical centre and the zoom at which
// it fills at most half the width and half the height of the screen.
import {writeCentre} from './view.js';

const UNSURE = 0xffffffff;
// Convex hull of the Mandelbrot set (upper half, mirrored below), from an
// escape-time grid. Only the outline matters: a minibrot is approximately
// nucleus + size * M, rotated and scaled by the complex size estimate.
const UPPER = [[-2, 0], [-0.165, 1.037], [-0.043, 0.987], [0.36, 0.685], [0.445, 0.373]];
export const HULL = [...UPPER, ...UPPER.slice(1).reverse().map(([x, y]) => [x, -y])];
// Lower periods first; atoms that are disks (bulbs) are skipped.
const CANDIDATES = 8;

// The visible window at zoom 0 (web/view.js: max(3/width, 2.5/height) per pixel).
export function windowSize(width, height) {
  const base = Math.max(3 / width, 2.5 / height);
  return {width: width * base, height: height * base};
}
const log2Of = (real, imag, exponent) => exponent + Math.log2(Math.hypot(real, imag));
// value * 2^exponent as a Number, for a BigInt value of any length.
function scaledNumber(value, exponent) {
  if (!value) return 0;
  const negative = value < 0n; if (negative) value = -value;
  const extra = Math.max(0, value.toString(2).length - 60);
  const result = Number(value >> BigInt(extra)) * 2 ** (exponent + extra);
  return negative ? -result : result;
}
// round(value * 2^(exponent + bits)) for a Number value and an integer exponent.
function fixedFrom(value, exponent, bits) {
  if (!value) return 0n;
  const sign = value < 0 ? -1n : 1n; value = Math.abs(value);
  const e = Math.floor(Math.log2(value));
  const significand = BigInt(Math.round(value * 2 ** (52 - e)));
  const shift = bits + exponent + e - 52;
  return sign * (shift >= 0 ? significand << BigInt(shift) : significand >> BigInt(-shift));
}
// A fixed-point value rounded to `places` decimal places, without trailing zeros.
export function roundedDecimal(value, bits, places) {
  const negative = value < 0n; if (negative) value = -value;
  const scaled = (value * 10n ** BigInt(places) + (1n << BigInt(bits - 1))) >> BigInt(bits);
  const text = scaled.toString().padStart(places + 1, '0');
  const whole = text.slice(0, -places), fraction = text.slice(-places).replace(/0+$/, '');
  return (negative && scaled ? '-' : '') + whole + (fraction ? `.${fraction}` : '');
}
// The minibrot's frame in units of |size|: optical centre and extent of the
// rotated outline, relative to the nucleus.
export function minibrotFrame(real, imag) {
  const length = Math.hypot(real, imag), ur = real / length, ui = imag / length;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [hx, hy] of HULL) {
    const x = hx * ur - hy * ui, y = hx * ui + hy * ur;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return {x: (x0 + x1) / 2, y: (y0 + y1) / 2, width: x1 - x0, height: y1 - y0};
}

// request: {real, imag, bits} of the view centre (binary fixed point), zoom,
// the CSS size of the screen and the highest period to look for.
export function findMinibrot(engine, request, now = () => performance.now()) {
  const started = now(), screen = windowSize(request.width, request.height);
  const zoom = request.zoom, whole = Math.floor(zoom), part = zoom - whole;
  const centre = {real: BigInt(request.real), imag: BigInt(request.imag), bits: request.bits};
  // Search radius: a quarter of the shorter side, as mantissa * 2^-whole.
  const radius = 0.25 * Math.min(screen.width, screen.height) * 2 ** -part;
  let bits = request.bits + 64, after = 0, newtonSteps = 0;
  const periods = [];
  const precision = () => 32 * (engine.nucleus_digits() - 1);
  const result = () => ({real: engine.nucleus_real(), imag: engine.nucleus_imag(), exponent: engine.nucleus_exponent()});
  function load(bits) {
    if (!engine.nucleus_allocate(bits)) throw new Error('Deep zoom memory exhausted');
    writeCentre({memory: engine.memory, deep_digits: engine.nucleus_digits, deep_input_address: engine.nucleus_input_address}, centre);
    engine.nucleus_begin(centre.real < 0n ? -1 : 1, centre.imag < 0n ? -1 : 1);
  }
  // Newton until the step is below the fixed-point grid or its own error bound.
  function converge(period) {
    // A step beyond four screens is no longer near the view: diverged.
    const far = Math.log2(4 * Math.max(screen.width, screen.height)) - zoom;
    for (let step = 0; step < 64; ++step) {
      ++newtonSteps;
      if (!engine.nucleus_newton(period)) return false;
      const {real, imag, exponent} = result(), size = real || imag ? log2Of(real, imag, exponent) : -Infinity;
      if (size > far) return false;
      const error = engine.nucleus_error_mantissa() ? Math.log2(engine.nucleus_error_mantissa()) + engine.nucleus_error_exponent() : -Infinity;
      if (size < -precision() + 8 || size < error + 2) return true;
    }
    return false;
  }
  function refine(period) {
    load(bits);
    for (let round = 0; ; ++round) {
      if (round === 8 || !converge(period) || !engine.nucleus_size(period)) return null;
      const size = result(), sizeLog2 = log2Of(size.real, size.imag, size.exponent);
      if (!Number.isFinite(sizeLog2)) return null;
      const error = engine.nucleus_error_mantissa() ? Math.log2(engine.nucleus_error_mantissa()) + engine.nucleus_error_exponent() : -Infinity;
      // The target view needs about zoom + 160 bits (web/view.js); keep 64 more
      // so the nucleus is far more precise than one pixel there.
      let need = Math.ceil((224 + Math.max(0, -sizeLog2)) / 32) * 32;
      if (error > sizeLog2 - 48) need = Math.max(need, precision() + 64);
      if (need > precision()) {
        if (!engine.nucleus_grow_precision(need)) throw new Error('Deep zoom memory exhausted');
        continue;
      }
      if (!engine.nucleus_shape(period)) return null;
      // Disks (bulbs) have a shape near 0, cardioids (minibrots) near 1.
      const shape = engine.nucleus_real() * 2 ** engine.nucleus_exponent();
      if (!(shape > 0.5)) return null;
      return finish(period, size, sizeLog2, shape);
    }
  }
  function finish(period, size, sizeLog2, shape) {
    const nucleus = {real: 0n, imag: 0n, bits: precision()};
    const n = engine.nucleus_digits(), limbs = new Uint32Array(engine.memory.buffer, engine.nucleus_input_address(), 2 * n);
    for (const [index, name, sign] of [[0, 'real', engine.nucleus_real_sign()], [1, 'imag', engine.nucleus_imag_sign()]]) {
      let value = 0n;
      for (let j = n; j--;) value = (value << 32n) | BigInt(limbs[index * n + j]);
      nucleus[name] = sign < 0 ? -value : value;
    }
    // Offsets from the current centre in units of 2^-zoom: the screen spans
    // screen.width x screen.height of them.
    const shift = BigInt(nucleus.bits - centre.bits);
    const offset = value => scaledNumber(value, whole - nucleus.bits) * 2 ** part;
    const nx = offset(nucleus.real - (centre.real << shift)), ny = offset(nucleus.imag - (centre.imag << shift));
    if (!(Math.abs(nx) <= screen.width / 2 && Math.abs(ny) <= screen.height / 2)) return null;
    const frame = minibrotFrame(size.real, size.imag);
    const target = Math.min(Math.log2(screen.width / (2 * frame.width)), Math.log2(screen.height / (2 * frame.height))) - sizeLog2;
    const level = Math.max(0, Math.floor(target * 1e4) / 1e4);
    // The optical centre, rounded to digits far below one pixel of the target.
    const exponent = Math.floor(sizeLog2), scale = 2 ** (sizeLog2 - exponent);
    const real = nucleus.real + fixedFrom(frame.x * scale, exponent, nucleus.bits);
    const imag = nucleus.imag + fixedFrom(frame.y * scale, exponent, nucleus.bits);
    const places = Math.ceil((level + 48) * Math.log10(2)) + 2;
    const units = 2 ** (sizeLog2 + zoom);
    return {found: true, period, shape, sizeLog2, x: roundedDecimal(real, nucleus.bits, places),
      y: roundedDecimal(imag, nucleus.bits, places), zoom: String(level),
      // The frame on the current screen, as fractions of its width and height
      // from the centre (y upwards).
      marker: {x: (nx + frame.x * units) / screen.width, y: (ny + frame.y * units) / screen.height,
        width: frame.width * units / screen.width, height: frame.height * units / screen.height},
      nucleus: {x: nx / screen.width, y: ny / screen.height},
      bits: nucleus.bits, newtonSteps, milliseconds: now() - started};
  }
  for (let candidate = 0; candidate < CANDIDATES; ++candidate) {
    let period = UNSURE;
    for (let attempt = 0; attempt < 8 && period === UNSURE; ++attempt) {
      load(bits);
      period = engine.nucleus_period(radius, -whole, after, request.limit) >>> 0;
      if (period === UNSURE) bits += 64;
    }
    if (!period || period === UNSURE) break;
    after = period;
    // Multiples of a rejected period lead back to the same atoms.
    if (periods.some(previous => period % previous === 0)) continue;
    periods.push(period);
    const found = refine(period);
    if (found) return found;
  }
  return {found: false, periods, newtonSteps, milliseconds: now() - started};
}

if (typeof self !== 'undefined') self.onmessage = ({data}) => {
  if (data?.type !== 'search') return;
  try {
    const engine = new WebAssembly.Instance(data.module, {}).exports;
    if (WebAssembly.Module.imports(data.module).length || engine.nucleus_abi?.() !== 1) throw new Error('Unsupported nucleus module');
    self.postMessage({type: 'result', id: data.id, ...findMinibrot(engine, data.request)});
  } catch (error) {
    self.postMessage({type: 'error', id: data.id, message: String(error?.message || error)});
  }
};
