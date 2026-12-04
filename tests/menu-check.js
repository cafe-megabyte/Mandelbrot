// Coordinate entry: separators, pasted URLs/metadata and URL-parser limits.
const {parseDecimal, parseIterations, extractView, viewInput, viewFromFragment} = new Function(
  readText('web/view.js').replace(/^export /gm, '') + '\n' +
  readText('web/menu.js').replace(/^import .*\n/gm, '').replace(/^export /gm, '') +
  '\nreturn {parseDecimal, parseIterations, extractView, viewInput, viewFromFragment};')();
const {overviewPoint} = new Function(
  readText('web/view.js').replace(/^export /gm, '') + '\n' +
  readText('web/overview.js').replace(/^import .*\n/gm, '').replace(/^export /gm, '').replace(/import\.meta/g, '({url: "file:///test/"})') +
  '\nreturn {overviewPoint};')();
const assert = (ok, message) => { if (!ok) throw new Error(message); };
let checks = 0;
const same = (actual, expected, label) => {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${label}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
  ++checks;
};
for (const [input, expected] of [
  ['-0,75', '-0.75'], ['-0.75', '-0.75'], [' −0,743 643 887 ', '-0.743643887'], ['+.5', '0.5'], ['3,', '3'],
  ['1e-5', '0.00001'], ['-1.5E3', '-1500'], ['0', '0'], ['-0', '0'], ['007.50', '7.5'], ['24', '24'],
  ['-0.7436438870371587047522227691112940', '-0.7436438870371587047522227691112940'.replace(/0+$/, '')],
  ['1.234,5', null], ['', null], ['-', null], ['abc', null], ['1e99999', null], ['0x10', null], ['1/2', null]
]) same(parseDecimal(input), expected, `parseDecimal(${JSON.stringify(input)})`);

const json = '{"schema_version":1,"fractal":"Mandelbrot","center_x":"-0.743643887037151","center_y":"0.13182590420533",' +
  '"zoom_exponent":"40.125","zoom_base":2,"width":3840,"height":2160,"iterations":4096}';
for (const [input, expected] of [
  ['https://example.test/mandelbrot/#x=-0.75&y=0.1&zoom=7', {x: '-0.75', y: '0.1', zoom: '7'}],
  ['#x=-1.25&y=0&zoom=3.5', {x: '-1.25', y: '0', zoom: '3.5'}],
  ['https://example.test/?x=1&y=%2D0.5&zoom=2', {x: '1', y: '-0.5', zoom: '2'}],
  [json, {x: '-0.743643887037151', y: '0.13182590420533', zoom: '40.125'}],
  // Pretty-printed, truncated, escaped and German-formatted text is enough.
  ['{\n  "center_x": "-0,5",\n  "center_y": "0,25",\n  "zoom_exponent": "12"', {x: '-0,5', y: '0,25', zoom: '12'}],
  ['{\\"center_x\\":\\"-0.5\\",\\"center_y\\":\\"0.25\\",\\"zoom_exponent\\":\\"9\\"}', {x: '-0.5', y: '0.25', zoom: '9'}],
  ['Mandelbrot.CenterX: -1.1\nMandelbrot.CenterY: 0.2\nMandelbrot.ZoomExponent: 5', {x: '-1.1', y: '0.2', zoom: '5'}],
  ['<mb:CenterX>-1.1</mb:CenterX><mb:CenterY>0.2</mb:CenterY><mb:ZoomExponent>5</mb:ZoomExponent>', {x: '-1.1', y: '0.2', zoom: '5'}],
  ['"zoom_base": 2, "zoom_exponent": "8"', {zoom: '8'}],
  ['max=3 index=4 zoomed=5', {}],
  ['nothing here', {}],
  ['100% broken %E0 x=1', {x: '1'}]
]) same(extractView(input), expected, `extractView(${JSON.stringify(input.slice(0, 40))})`);

// Iteration limits in links and metadata. "iterations" alone is the standard
// limit of the image it came from and therefore not a manual setting.
for (const [input, expected] of [
  ['https://example.test/#x=0.25&y=0&zoom=33.7&iter=sampled', {x: '0.25', y: '0', zoom: '33.7', iterationMode: 'sampled'}],
  ['#x=0.25&y=0&zoom=33.7&iter=50000', {x: '0.25', y: '0', zoom: '33.7', iterationMode: 'manual', iterations: '50000'}],
  ['{"center_x":"0.25","center_y":"0","zoom_exponent":"33.7","iterations":12032,"iteration_mode":"sampled"}',
    {x: '0.25', y: '0', zoom: '33.7', iterationMode: 'sampled'}],
  ['{"center_x":"0.25","center_y":"0","zoom_exponent":"33.7","iterations":50000,"iteration_mode":"manual"}',
    {x: '0.25', y: '0', zoom: '33.7', iterationMode: 'manual', iterations: '50000'}],
  ['<mb:CenterX>0.25</mb:CenterX><mb:Iterations>777</mb:Iterations><mb:IterationMode>manual</mb:IterationMode>',
    {x: '0.25', iterationMode: 'manual', iterations: '777'}],
  ['{"center_x":"0.25","iterations":9216,"iteration_mode":"standard"}', {x: '0.25', iterationMode: 'standard'}],
  ['{"center_x":"0.25","iteration_mode":"manual"}', {x: '0.25'}],
  ['#x=1&y=0&zoom=2&iter=auto', {x: '1', y: '0', zoom: '2'}],
  // Colourings: color= in links, "coloring" in metadata (JSON and XMP).
  ['#x=1&y=0&zoom=2&color=binary', {x: '1', y: '0', zoom: '2', colouring: 'binary'}],
  ['{"center_x":"0.25","iteration_mode":"standard","coloring":"distance"}', {x: '0.25', colouring: 'distance', iterationMode: 'standard'}],
  ['<mb:CenterX>0.25</mb:CenterX><mb:Coloring>smooth</mb:Coloring>', {x: '0.25', colouring: 'smooth'}],
  ['#x=1&y=0&zoom=2&color=bw', {x: '1', y: '0', zoom: '2', colouring: 'bw'}],
  ['{"center_x":"0.25","coloring":"bw"}', {x: '0.25', colouring: 'bw'}],
  ['#x=1&y=0&zoom=2&color=bwx', {x: '1', y: '0', zoom: '2'}],
  ['#x=1&y=0&zoom=2&color=rainbow', {x: '1', y: '0', zoom: '2'}]
]) same(extractView(input), expected, `extractView(${JSON.stringify(input.slice(0, 50))})`);
for (const [input, expected] of [['50.000', 50000], ['50,000', 50000], [' 1 234 567 ', 1234567], ["10'000", 10000],
  ['9216', 9216], ['', null], ['1e5', null], ['-20', null], ['12a', null]])
  same(parseIterations(input), expected, `parseIterations(${JSON.stringify(input)})`);
same(viewInput({x: '0.25', y: '0', zoom: '33.7', iterationMode: 'manual', iterations: '50.000'}, viewFromFragment).fragment,
  '#x=0.25&y=0&zoom=33.7&iter=50000', 'manual limit in the typed link');
same(viewInput({x: '0.25', y: '0', zoom: '1', iterationMode: 'manual', iterations: '777', colouring: 'distance'}, viewFromFragment).fragment,
  '#x=0.25&y=0&zoom=1&iter=777&color=distance', 'colouring in the typed link');
same(viewInput({x: '0.25', y: '0', zoom: '1', colouring: 'smooth'}, viewFromFragment).fragment,
  '#x=0.25&y=0&zoom=1', 'default colouring adds nothing to the typed link');
same(viewInput({x: '0.25', y: '0', zoom: '33.7', iterationMode: 'sampled', iterations: '12.032'}, viewFromFragment).fragment,
  '#x=0.25&y=0&zoom=33.7&iter=sampled', 'sampled mode ignores the shown number');
same(viewInput({x: '0.25', y: '0', zoom: '33.7', iterationMode: 'standard', iterations: 'x'}, viewFromFragment).fragment,
  '#x=0.25&y=0&zoom=33.7', 'standard mode has no parameter');
for (const iterations of ['', '15', '10000001', 'abc'])
  same(viewInput({x: '0', y: '0', zoom: '1', iterationMode: 'manual', iterations}, viewFromFragment).errors,
    {iterations: 'iterationsRange'}, `manual limit ${JSON.stringify(iterations)} rejected`);
same(viewInput({x: '-0,75', y: '0,1', zoom: '7'}, viewFromFragment).target,
  viewFromFragment('#x=-0.75&y=0.1&zoom=7'), 'typed view equals the linked view');
const deepX = '-1.' + '7'.repeat(2000);
const deep = viewInput({x: deepX, y: '0', zoom: '1600'}, viewFromFragment).target;
same([deep.real, deep.zoom, deep.bits >= 2000], [deepX, 1600, true], 'deep coordinates keep every digit');
same(viewInput({x: 'a', y: '', zoom: '-1'}, viewFromFragment).errors, {x: 'number', y: 'number', zoom: 'zoomRange'}, 'field errors');
same(viewInput({x: '0', y: '0', zoom: '1e9'}, viewFromFragment).errors, {zoom: 'zoomLarge'}, 'zoom bound');
same(viewInput({x: '0', y: '0', zoom: '-0'}, viewFromFragment).target.zoom, 0, 'negative zero zoom');
// Location overview: the start view's centre and corners in CSS pixels, on a 2x display.
const round = point => ({x: Math.round(point.x * 1e6) / 1e6, y: Math.round(point.y * 1e6) / 1e6});
same(round(overviewPoint(-0.75, 0, {cssWidth: 600, cssHeight: 400, width: 1200, height: 800})), {x: 300, y: 200}, 'overview centre');
same(round(overviewPoint(-2.625, 1.25, {cssWidth: 600, cssHeight: 400, width: 1200, height: 800})), {x: 0, y: 0}, 'overview wide corner');
same(round(overviewPoint(-0.75, -1.875, {cssWidth: 400, cssHeight: 500, width: 800, height: 1000})), {x: 200, y: 500}, 'overview tall edge');
report(`${checks} menu checks passed.`);
var testDone = true;
