// Coordinates use binary fixed point; only input geometry uses ordinary doubles.
// Increasing precision appends zero bits, so a chosen point never jumps.
export function decimalFixed(text, bits) {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(text));
  if (!match || !(match[2] || match[3])) throw new Error('Invalid coordinate');
  const places = (match[3] || '').length - Number(match[4] || 0);
  let n = BigInt((match[2] || '0') + (match[3] || ''));
  n = places >= 0 ? (n << BigInt(bits)) / (10n ** BigInt(places)) : (n * 10n ** BigInt(-places)) << BigInt(bits);
  return match[1] === '-' ? -n : n;
}
function fixedDouble(value, exponent, bits) {
  if (!value) return 0n;
  const sign = value < 0 ? -1n : 1n; value = Math.abs(value);
  const e = Math.floor(Math.log2(value));
  const significand = BigInt(Math.round(value * 2 ** (52-e)));
  const shift = bits + exponent + e - 52;
  return sign * (shift >= 0 ? significand << BigInt(shift) : significand >> BigInt(-shift));
}
export function fixedNumber(value, bits) {
  if (!value) return 0;
  const sign = value < 0n ? -1 : 1; value = value < 0n ? -value : value;
  const shift = Math.max(0, value.toString(2).length-53);
  return sign * Number(value >> BigInt(shift)) * 2 ** (shift-bits);
}
// A binary fixed-point number has a terminating decimal expansion. Keep every
// digit: converting the absolute coordinate to Number would lose deep pans.
export function fixedDecimal(value, bits) {
  value = BigInt(value);
  if (!value) return '0';
  const sign = value < 0n ? '-' : ''; value = value < 0n ? -value : value;
  while (bits && !(value & 1n)) { value >>= 1n; --bits; }
  if (!bits) return sign + value.toString();
  const digits = (value * 5n ** BigInt(bits)).toString().padStart(bits+1, '0');
  return sign + digits.slice(0, -bits) + '.' + digits.slice(-bits);
}
// Iteration limit modes. Sampling was added because the cusp at x=0.25000011,
// y=0 turned black at zoom 33.7 (details: docs/NOTES.md).
// Standard (no URL parameter) grows with the zoom only;
// "sampled" raises it from the escape times of sampled points (web/app.js);
// "manual" is a fixed number. The limit never changes an escaped pixel's colour.
export const ITERATION_MODES = ['standard', 'sampled', 'manual'];
export const MANUAL_ITERATIONS = {min: 16, max: 10000000};
export function validManualIterations(value) {
  return Number.isSafeInteger(value) && value >= MANUAL_ITERATIONS.min && value <= MANUAL_ITERATIONS.max;
}
// The iteration parameter of a link, or '' for the standard limit.
export function iterationParameter(mode, manual) {
  return mode === 'sampled' ? '&iter=sampled' : mode === 'manual' ? `&iter=${manual}` : '';
}
// Colourings (web/colouring.js): "smooth" is the core's palette colouring and
// the default; "binary" (binary decomposition) and "distance" (distance
// estimate) colour the raw modules' escape data; "bw" (black and white: the set
// black, everything else white) maps the default modules' colours.
export const COLOURINGS = ['smooth', 'binary', 'distance', 'bw'];
export function validColouring(value) { return COLOURINGS.includes(value); }
// The colouring parameter of a link, or '' for the default smooth colouring:
// links without it stay valid and are generated exactly as before.
export function colouringParameter(colouring) {
  return validColouring(colouring) && colouring !== 'smooth' ? `&color=${colouring}` : '';
}
export function viewFragment(view) {
  const x = fixedDecimal(view.real, view.bits), y = fixedDecimal(view.imag, view.bits);
  const options = iterationParameter(view.iterationMode, view.manualIterations) + colouringParameter(view.colouring);
  if (!view.zoom && x === '-0.75' && y === '0' && !options) return '';
  return `#x=${x}&y=${y}&zoom=${view.zoom}${options}`;
}
export function viewFromFragment(fragment) {
  try {
    const fields = new Map();
    for (const entry of fragment.replace(/^#/, '').split('&')) {
      const [name, ...rest] = entry.split('=');
      if (!['x','y','zoom','iter','color'].includes(name)) continue;
      if (fields.has(name)) return null;
      fields.set(name, decodeURIComponent(rest.join('=')));
    }
    const real = fields.get('x'), imag = fields.get('y'), level = fields.get('zoom'), iter = fields.get('iter'), color = fields.get('color');
    // Our links contain plain decimal coordinates, never rounded doubles or
    // huge decimal exponents that could allocate unbounded powers of ten.
    const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
    if (!decimal.test(real || '') || !decimal.test(imag || '') || !level?.trim()) return null;
    const zoom = Number(level);
    if (!Number.isFinite(zoom) || zoom < 0 || 512+256*Math.ceil(zoom) > 0x7fffffbf) return null;
    let iterationMode = 'standard', manualIterations = null;
    if (iter !== undefined) {
      if (iter === 'standard' || iter === 'sampled') iterationMode = iter;
      else if (/^\d{1,9}$/.test(iter) && validManualIterations(Number(iter))) {
        iterationMode = 'manual'; manualIterations = Number(iter);
      } else return null;
    }
    if (color !== undefined && !validColouring(color)) return null;
    const colouring = color ?? 'smooth';
    // An exact binary decimal with k fractional digits needs at most k bits.
    // This also preserves guard bits retained after zooming back out.
    const places = text => (text.split('.')[1] || '').length;
    const bits = Math.ceil(Math.max(160,zoom+160,places(real),places(imag))/32)*32;
    return {real, imag, zoom, bits, iterationMode, manualIterations, colouring};
  } catch { return null; }
}
// The zoom-only budget for a physical raster; snapshot uses the same code.
export function standardIterations(zoom, physicalWidth, physicalHeight) {
  const base=Math.max(3/physicalWidth,2.5/physicalHeight), exponent=Math.floor(Math.log2(base)-zoom);
  const physical=base*2**(-zoom-exponent);
  const level=Math.max(0,-9-exponent-Math.log2(physical));
  return Math.max(512,512+256*Math.ceil(level));
}
// Sampled mode: nine pixel centres (columns and rows at 1/6, 1/2 and 5/6 of
// the raster) depend only on the view and raster, so a link stays
// reproducible. Points that are known members are left out: exactly real
// points in [-2, 1/4] and points in the main cardioid or period-2 disk.
export function probePoints(view, width, height) {
  const points = [], real = BigInt(view.real), imag = BigInt(view.imag);
  for (const row of [1, 3, 5]) for (const column of [1, 3, 5]) {
    const px = Math.floor(width*column/6), py = Math.floor(height*row/6);
    const pr = real + fixedDouble((px+0.5-width/2)*view.mantissa, view.exponent, view.bits);
    const pi = imag + fixedDouble((height/2-py-0.5)*view.mantissa, view.exponent, view.bits);
    const x = fixedNumber(pr, view.bits), y = fixedNumber(pi, view.bits);
    if (!pi && x >= -2 && x <= 0.25) continue;
    const q = (x-0.25)**2+y*y;
    if (q*(q+x-0.25) < 0.25*y*y || (x+1)**2+y*y < 0.0625) continue;
    points.push({real: pr.toString(), imag: pi.toString(), bits: view.bits});
  }
  return points;
}
// Probes iterate up to four times the standard budget. The limit is 1.25
// times the latest escape, in steps of 256, and never below the standard.
export function probeLimit(standard) { return Math.min(0x7fffffbf, 4*standard); }
export function sampledIterations(standard, escapes) {
  const latest = Math.max(0, ...escapes);
  return {escape: latest, iterations: Math.min(0x7fffffbf, Math.max(standard, Math.ceil(1.25*latest/256)*256))};
}
export function createView(saved) {
  let bits = 160, real = decimalFixed('-0.75',bits), imag = 0n, zoom = 0, revision = 0;
  let iterationMode = 'standard', manualIterations = null, colouring = 'smooth';
  if(saved){if(validColouring(saved.colouring))colouring=saved.colouring;bits=saved.bits;real=BigInt(saved.real);imag=BigInt(saved.imag);zoom=saved.zoom;revision=saved.revision;
    if(ITERATION_MODES.includes(saved.iterationMode))iterationMode=saved.iterationMode;
    if(iterationMode==='manual'){manualIterations=saved.manualIterations;if(!validManualIterations(manualIterations))iterationMode='standard';}}
  function precision(minimum=160) {
    const next = Math.ceil(Math.max(minimum,160,zoom+160)/32)*32;
    if (next>bits) { real <<= BigInt(next-bits); imag <<= BigInt(next-bits); bits=next; }
  }
  function scale(width,height) {
    const base = Math.max(3/width,2.5/height), exponent = Math.floor(Math.log2(base)-zoom);
    return {mantissa: 2 ** (Math.log2(base)-zoom-exponent), exponent};
  }
  function snapshot(width,height,physicalWidth=width,physicalHeight=height*physicalWidth/width) {
    precision();
    const base=Math.max(3/physicalWidth,2.5/physicalHeight), exponent=Math.floor(Math.log2(base)-zoom);
    const physical=base*2**(-zoom-exponent);
    const standard=standardIterations(zoom,physicalWidth,physicalHeight);
    if (!Number.isSafeInteger(standard) || standard>0x7fffffbf) throw new Error('Iteration memory exhausted');
    const deep=exponent+Math.log2(physical)<-26;
    const perturb=deep && exponent < -80;
    // Sampled frames start with the standard limit; web/app.js raises it
    // from the probes before any reference or tile is computed.
    const iterations=iterationMode==='manual' ? manualIterations : standard;
    return {revision,zoom,bits,real:real.toString(),imag:imag.toString(),mantissa:physical,exponent,
      iterations,standardIterations:standard,iterationMode,manualIterations,colouring,
      deep,perturb,centreReal:fixedNumber(real,bits),centreImag:fixedNumber(imag,bits)};
  }
  function change(factor,from,to,width,height) {
    const before=scale(width,height);zoom=Math.max(0,zoom+Math.log2(factor));precision();
    const after=scale(width,height);
    real += fixedDouble((from.x-width/2)*before.mantissa,before.exponent,bits)-
      fixedDouble((to.x-width/2)*after.mantissa,after.exponent,bits);
    imag += fixedDouble((height/2-from.y)*before.mantissa,before.exponent,bits)-
      fixedDouble((height/2-to.y)*after.mantissa,after.exponent,bits);
    if (!zoom) {real=decimalFixed('-0.75',bits);imag=0n;}
    ++revision;
  }
  function set({real:r='-0.75',imag:i='0',zoom:z=0,bits:minimum=160,iterationMode:mode='standard',manualIterations:manual=null,colouring:colours='smooth'}) {
    if(!Number.isFinite(z)||z<0)throw new Error('Invalid zoom');
    if(!Number.isSafeInteger(minimum)||minimum<0||minimum>0x7fffffbf)throw new Error('Invalid precision');
    if(!ITERATION_MODES.includes(mode))throw new Error('Invalid iteration mode');
    if(mode==='manual' && !validManualIterations(manual))throw new Error('Invalid iteration limit');
    if(!validColouring(colours))throw new Error('Invalid colouring');
    zoom=z;precision(minimum);real=decimalFixed(r,bits);imag=decimalFixed(i,bits);
    iterationMode=mode;manualIterations=mode==='manual'?manual:null;colouring=colours;++revision;
  }
  // Changes only the colouring; the view stays where it is.
  function setColouring(colours){
    if(!validColouring(colours))throw new Error('Invalid colouring');
    if(colours!==colouring){colouring=colours;++revision;}
  }
  function reset(){set({});}
  // At the end of a navigation, move the centre by at most a quarter pixel
  // onto the half-pixel grid of the real axis when the axis is visible and the
  // move lets renderBands reuse conjugate rows. Every pixel is still exact.
  function alignAxis(width,height,physicalWidth,physicalHeight) {
    const v=snapshot(width,height,physicalWidth,physicalHeight);
    const rows=physicalHeight ?? height*(physicalWidth ?? width)/width;
    const spacing=v.mantissa*2**v.exponent;
    if (!zoom || !(Math.abs(v.centreImag)<rows/2*spacing)) return false;
    const bytes=new DataView(new ArrayBuffer(8));bytes.setFloat64(0,v.mantissa);
    const high=bytes.getUint32(0),low=bytes.getUint32(4),e=(high>>>20)&2047;
    if (!e) return false;
    const significand=(BigInt(high&0xfffff)<<32n)|BigInt(low)|(1n<<52n);
    // Half spacing = significand*2^power in units of the fixed-point grid.
    const power=bits+(e-1075)+v.exponent-1;
    if (power<0) return false;
    const step=significand<<BigInt(power);
    const sign=imag<0n?-1n:1n,magnitude=imag<0n?-imag:imag;
    const next=sign*((magnitude+step/2n)/step)*step;
    if (next===imag) return false;
    // Shallow rows mirror only for exactly opposite doubles; keep the view
    // unchanged unless the snapped raster actually reuses rows.
    const previous=imag;imag=next;
    if (!renderBands(Math.round(rows),snapshot(width,height,physicalWidth,physicalHeight)).mirroredRows) { imag=previous; return false; }
    ++revision;return true;
  }
  return {snapshot,change,set,setColouring,reset,alignAxis};
}
export function previewTransform(before,after,width,height) {
  if (!before || !after) return '';
  const factor=2 ** (after.zoom-before.zoom);
  if(!Number.isFinite(factor)||factor<1e-6||factor>1e6)return '';
  const bits=Math.max(before.bits,after.bits);
  const dr=(BigInt(before.real)<<BigInt(bits-before.bits))-(BigInt(after.real)<<BigInt(bits-after.bits));
  const di=(BigInt(before.imag)<<BigInt(bits-before.bits))-(BigInt(after.imag)<<BigInt(bits-after.bits));
  // Convert the SMALL difference, never the absolute coordinates, to pixels.
  const base=Math.max(3/width,2.5/height), e=Math.floor(Math.log2(base)-after.zoom);
  const denominator=2 ** (Math.log2(base)-after.zoom-e);
  const x=fixedNumber(dr,bits+e)/denominator,y=-fixedNumber(di,bits+e)/denominator;
  return `translate(${x}px,${y}px) scale(${factor})`;
}
// Conjugate pixels can share a result only when reflection maps pixel centres
// to pixel centres. Test the binary ratio exactly; alignAxis may have moved a
// navigated view onto that grid, but this test never assumes it.
// Binary decomposition is not symmetric (conjugation flips the sign of Im z),
// so its rows are never mirrored.
export function renderBands(height, view, tileHeight = 64) {
  const bytes = new DataView(new ArrayBuffer(8));
  function binary(value) {
    bytes.setFloat64(0, value);
    const high = bytes.getUint32(0), low = bytes.getUint32(4), e = (high >>> 20) & 2047;
    let n = (BigInt(high & 0xfffff) << 32n) | BigInt(low);
    if (e) n |= 1n << 52n;
    if (high >>> 31) n = -n;
    return {n, exponent: e ? e - 1075 : -1074};
  }
  let {n: numerator, exponent} = view.deep ? {n: BigInt(view.imag), exponent: -view.bits} : binary(view.centreImag);
  const scale = binary(view.mantissa);
  let denominator = scale.n;
  const shift = exponent + 1 - (view.exponent + scale.exponent);
  if (shift >= 0) numerator <<= BigInt(shift);
  else denominator <<= BigInt(-shift);
  const offset = numerator / denominator;
  const aligned = view.colouring !== 'binary' && numerator % denominator === 0n && offset > -BigInt(height) && offset < BigInt(height);
  const sum = aligned ? height - 1 + Number(offset) : -1;
  const upper = sum >= height - 1;
  const spacing = view.mantissa * 2 ** view.exponent;
  const imaginary = y => view.centreImag + (height / 2 - (y + 0.5)) * spacing;
  function mirror(y) {
    const other = sum - y;
    if (!aligned || other < 0 || other >= height || other === y) return -1;
    // Addition/multiplication may round differently in the shallow C path.
    // Reuse only exactly opposite sampled doubles, including signed zero.
    return view.deep || imaginary(y) === -imaginary(other) ? other : -1;
  }
  const bands = [];
  let computedRows = 0;
  const copied = (y, other) => other >= 0 && (upper ? other < y : other > y);
  for (let y = 0; y < height;) {
    const other = mirror(y);
    if (copied(y, other)) { ++y; continue; }
    const paired = other >= 0, start = y++;
    while (y < height && y - start < tileHeight) {
      const next = mirror(y);
      if (copied(y, next) || (next >= 0) !== paired) break;
      ++y;
    }
    const rows = y - start;
    computedRows += rows;
    bands.push({y: start, height: rows, mirrorY: paired ? sum - (y - 1) : null});
  }
  return {bands, computedRows, mirroredRows: height - computedRows};
}
export function writeCentre(engine,view) {
  const n=engine.deep_digits(),out=new Uint32Array(engine.memory.buffer,engine.deep_input_address(),2*n);
  out.fill(0);
  for(const [index,text] of [view.real,view.imag].entries()) {
    let value=BigInt(text);if(value<0n)value=-value;
    const shift=n*32-32-view.bits;
    value=shift>=0?value<<BigInt(shift):value>>BigInt(-shift);
    for(let j=0;j<n;++j){out[index*n+j]=Number(value&0xffffffffn);value>>=32n;}
  }
}
