// "Centre minibrot": nucleus.wasm with the production worker script.
var testDone = false;
const {writeCentre, decimalFixed} = new Function(readText('web/view.js').replace(/^export /gm, '') +
  '\nreturn {writeCentre, decimalFixed};')();
const {findMinibrot, roundedDecimal, minibrotFrame} = new Function('writeCentre', 'self',
  readText('web/nucleus-worker.js').replace(/^import .*\n/gm, '').replace(/^export /gm, '') +
  '\nreturn {findMinibrot, roundedDecimal, minibrotFrame};')(writeCentre, undefined);
const nucleusModule = new WebAssembly.Module(new Uint8Array(moduleBytes));
if (WebAssembly.Module.imports(nucleusModule).length) throw new Error('nucleus.wasm must have zero imports');
const check = (ok, message) => { if (!ok) throw new Error(message); };
const near = (actual, expected, tolerance, label) =>
  check(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} != ${expected}`);
function search(x, y, zoom, width = 1600, height = 1000) {
  const engine = new WebAssembly.Instance(nucleusModule, {}).exports;
  check(engine.nucleus_abi() === 1, 'nucleus ABI');
  const bits = Math.ceil(Math.max(160, zoom + 160, 4 * Math.max(x.length, y.length)) / 32) * 32;
  return findMinibrot(engine, {real: decimalFixed(x, bits).toString(), imag: decimalFixed(y, bits).toString(), bits,
    zoom, width, height, limit: 100000}, () => 0);
}
check(roundedDecimal(-3n << 62n, 64, 3) === '-0.75', 'rounded decimal');
check(roundedDecimal(1n, 64, 3) === '0', 'rounded zero');
const unrotated = minibrotFrame(1, 0);
near(unrotated.x, -0.7775, 1e-12, 'optical centre of M');
near(unrotated.height, 2.074, 1e-12, 'height of M');

// A period-3 minibrot on the real axis (nucleus -1.75487766624669276...).
const small = search('-1.7549', '0', 6);
check(small.found && small.period === 3, `period 3: ${JSON.stringify(small)}`);
near(small.shape, 1, 0.1, 'period 3 is a cardioid');
// Optical centre = nucleus + size * frame centre, size about 1/52 here.
near(Number(small.x), -1.754877666 + unrotated.x * 2 ** small.sizeLog2, 1e-9, 'period 3 optical centre');
check(small.y === '0', `period 3 stays on the axis: ${small.y}`);

// The deep example: an embedded Julia set whose centre is a period-299 minibrot.
const deep = search('-1.6242699736706052755403680831988925625886518486791723142064381053828459045007548411376774311065673828125',
  '-0.00001665943893533727508222867381087735272016014369301115265512534813208134210071875713765621185302734375', 47.38905029296879);
check(deep.found && deep.period === 299, `period 299: ${JSON.stringify(deep)}`);
near(deep.shape, 1, 0.1, 'period 299 is a cardioid');
near(deep.sizeLog2, Math.log2(1.4411e-25), 0.01, 'period 299 size');
const nucleusX = '-1.62426997367060481563167537836777089900183788479399595299092901343101013166193206997487455';
check(Number(deep.zoom) > 80 && Number(deep.zoom) < 83, `period 299 zoom ${deep.zoom}`);
// The optical centre lies within the minibrot's own extent of the nucleus.
const bits = 512, dx = Number(decimalFixed(deep.x, bits) - decimalFixed(nucleusX, bits)) * 2 ** -bits;
check(Math.abs(dx) < 2 * 2 ** deep.sizeLog2 && dx !== 0, `period 299 optical offset ${dx}`);
check(Math.abs(deep.nucleus.x) < 0.05 && Math.abs(deep.nucleus.y) < 0.05, 'nucleus near the centre');
check(deep.marker.width < 1e-6 && Math.abs(deep.marker.x - deep.nucleus.x) < 1e-6, 'sub-pixel frame at the current zoom');
// The period-3 frame on its screen: about the minibrot's own extent.
near(small.marker.width, 2.98 / 4, 0.01, 'period 3 marker width');

// Escaping centre far outside the set: nothing to find.
const none = search('1.5', '1.5', 3);
check(!none.found, 'no minibrot outside the set');
report(`nucleus.wasm: periods 3 and 299 found (${deep.newtonSteps} Newton steps, zoom ${deep.zoom}).`);
testDone = true;
