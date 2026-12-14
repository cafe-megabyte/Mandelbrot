// Zoom video: keyframe geometry (coverage, holes, density, path) and the MP4 box layout.
// The JavaScriptCore runner has no TextEncoder; the muxer needs UTF-8.
const {videoPlan, zoomEase, insideHole, pixelsOutsideHole, slowKeyframe, avcLevel, mp4Header} = new Function(
  'class TextEncoder{encode(value){return Uint8Array.from(unescape(encodeURIComponent(value)),c=>c.charCodeAt(0));}}\n' +
  readText('web/video-plan.js').replace(/^export /gm, '') + '\n' +
  readText('web/mp4-muxer.js').replace(/^export /gm, '') +
  '\nreturn {videoPlan, zoomEase, insideHole, pixelsOutsideHole, slowKeyframe, avcLevel, mp4Header};')();
const assert = (ok, message) => { if (!ok) throw new Error(message); };
let checks = 0;

for (const ramp of [0, 0.02, 0.3]) {
  let previous = -1;
  for (let i = 0; i <= 1000; ++i) {
    const value = zoomEase(i / 1000, ramp);
    assert(value >= previous - 1e-12 && value >= 0 && value <= 1 + 1e-12, `zoomEase monotone (${ramp})`);
    previous = value;
  }
  assert(zoomEase(0, ramp) === 0 && Math.abs(zoomEase(1, ramp) - 1) < 1e-12, `zoomEase ends (${ramp})`);
  ++checks;
}

const cases = [
  {width: 1920, height: 1080, zoom: 40.3, offset: {x: 0.001, y: 0.04}},
  {width: 1280, height: 720, zoom: 0.4, offset: {x: -0.2, y: 0.3}},
  {width: 1080, height: 1920, zoom: 12, offset: {x: 0.5, y: -0.5}},
  {width: 3840, height: 2160, zoom: 3.7, offset: {x: 2, y: -9}, fps: 60, secondsPerLevel: 0.5},
  {width: 1920, height: 1080, zoom: 1, offset: {x: 0, y: 0}},
  {width: 1920, height: 1080, zoom: 25.5, offset: {x: 0.3, y: -0.1}, quality: 0.5},
  {width: 720, height: 1280, zoom: 2, offset: {x: -0.4, y: 0.2}, quality: 0.5, fps: 60}
];
// Keyframe progress: the tiles that are sent add up to exactly 100%.
for (const options of cases) for (const {width, height, hole} of videoPlan({fps: 30, ...options}).keyframes) {
  let sum = 0;
  for (let y = 0; y < height; y += 64) for (let x = 0; x < width; x += 256) {
    const tile = {x, y, width: Math.min(256, width - x), height: Math.min(64, height - y)};
    if (!insideHole(hole, tile)) sum += pixelsOutsideHole(hole, x, y, tile.width, tile.height);
  }
  const target = width * height - (hole ? (hole.x1 - hole.x0) * (hole.y1 - hole.y0) : 0);
  assert(Math.abs(sum / target - 1) < 1e-9, `keyframe progress ends at ${sum / target}`);
  ++checks;
}
assert(!slowKeyframe(900, 0.01) && !slowKeyframe(1000, 0.5) && slowKeyframe(1000, 0.2) && slowKeyframe(60000, 0.99) &&
  !slowKeyframe(2900, 0) && slowKeyframe(3000, 0) && !slowKeyframe(4500, 0.95), 'ring only for slow keyframes');
++checks;
for (const options of cases) {
  const plan = videoPlan({fps: 30, ...options}), label = JSON.stringify(options);
  const {width: W, height: H} = plan;
  assert(plan.keyframes.length === plan.levels + 1 && plan.keyframes.at(-1).level === options.zoom, `${label}: levels`);
  assert(plan.delta <= 1 + 1e-12 && plan.keyframes.every(k => k.width % 2 === 0 && k.height % 2 === 0), `${label}: spacing/parity`);
  assert(plan.keyframes.at(-1).hole === null && plan.keyframes.every((k, i) => !k.hole || !plan.keyframes[i + 1].hole),
    `${label}: holes alternate and the last keyframe is whole`);
  assert(plan.zoomAt(0) === 0 && plan.zoomAt(plan.frameCount - 1) === options.zoom, `${label}: path ends`);
  const start = plan.offsetAt(0), end = plan.offsetAt(options.zoom);
  assert(Math.abs(start.x) <= 0.5 && Math.abs(start.y) <= 0.5 && end.x === 0 && end.y === 0, `${label}: centre path`);
  let previousZoom = 0;
  for (let frame = 0; frame < plan.frameCount; ++frame) {
    const z = plan.zoomAt(frame), j = plan.interval(z), used = plan.drawKeyframes(j);
    assert(z >= previousZoom && z >= plan.keyframes[j].level - 1e-9 && z <= plan.keyframes[j + 1].level + 1e-9,
      `${label}: frame ${frame} interval`);
    previousZoom = z;
    const rects = used.map(index => {
      const k = plan.keyframes[index], p = plan.placement(k, z);
      return {k, p, x0: p.x, y0: p.y, x1: p.x + k.width * p.scale, y1: p.y + k.height * p.scale};
    });
    // The first keyframe covers the frame with real pixels to spare, at a
    // density of at least one computed pixel per frame pixel.
    // (Reduced quality enlarges by at most 2^((1-quality)*delta).)
    const base = rects[0];
    assert(base.p.scale <= 2 ** ((1 - plan.quality) * plan.delta) + 1e-9, `${label}: frame ${frame} density ${base.p.scale}`);
    assert(base.x0 <= -base.p.scale && base.y0 <= -base.p.scale && base.x1 >= W + base.p.scale && base.y1 >= H + base.p.scale,
      `${label}: frame ${frame} coverage ${JSON.stringify(base)}`);
    // Every visible hole lies at least one frame pixel inside the next keyframe.
    rects.forEach((rect, n) => {
      const hole = rect.k.hole;
      if (!hole) return;
      const next = rects[n + 1];
      assert(next && next.k.index === rect.k.index + 1, `${label}: frame ${frame} hole has no cover`);
      const hx0 = rect.x0 + hole.x0 * rect.p.scale, hx1 = rect.x0 + hole.x1 * rect.p.scale;
      const hy0 = rect.y0 + hole.y0 * rect.p.scale, hy1 = rect.y0 + hole.y1 * rect.p.scale;
      const margin = Math.min(1, 2 * rect.p.scale);
      assert(hx0 >= next.x0 + margin && hx1 <= next.x1 - margin && hy0 >= next.y0 + margin && hy1 <= next.y1 - margin,
        `${label}: frame ${frame} hole outside its cover`);
    });
  }
  checks += 2;
}
// A plan saves pixels: holes leave out about a quarter of every second keyframe.
{
  const plan = videoPlan({width: 1920, height: 1080, zoom: 20, offset: {x: 0, y: 0}});
  const full = plan.keyframes.reduce((sum, k) => sum + k.width * k.height, 0);
  assert(plan.pixels < 0.9 * full && plan.pixels > 0.8 * full, `hole saving ${plan.pixels / full}`);
  assert(plan.frameCount > 25 * plan.keyframes.length, 'keyframes are far fewer than frames');
  ++checks;
}
assert(insideHole({x0: 0, x1: 100, y0: 0, y1: 100}, {x: 10, y: 10, width: 20, height: 20, mirrorY: null}), 'job inside hole');
assert(!insideHole({x0: 0, x1: 100, y0: 0, y1: 100}, {x: 10, y: 10, width: 20, height: 20, mirrorY: 90}), 'mirrored rows outside hole');
assert(!insideHole(null, {x: 0, y: 0, width: 1, height: 1, mirrorY: null}), 'no hole');
assert(avcLevel(1280, 720, 30) === 0x1f && avcLevel(1920, 1080, 30) === 0x28 && avcLevel(1920, 1080, 60) === 0x2a &&
  avcLevel(3840, 2160, 30) === 0x33 && avcLevel(3840, 2160, 60) === 0x34, 'H.264 levels');
checks += 2;

// MP4: walk every box and check sizes, sample tables and the chunk offset.
{
  const avcC = Uint8Array.from([1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x28, 1, 0, 4, 0x68, 0xee, 0x3c, 0x80]);
  const samples = Array.from({length: 75}, (_, i) => ({size: 100 + i, timestamp: Math.round(i * 1e6 / 30), key: i % 60 === 0}));
  const comment = JSON.stringify({center_x: '-0.75', note: 'Zoom'});
  const header = mp4Header({width: 1920, height: 1080, fps: 30, avcC, samples, title: 'Mandelbrot', comment});
  const view = new DataView(header.buffer), name = offset => String.fromCharCode(...header.subarray(offset + 4, offset + 8));
  const found = new Map();
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'dinf', 'stbl', 'udta', 'ilst', '\xa9nam', '\xa9cmt']);
  function walk(start, end, depth) {
    let offset = start;
    while (offset < end) {
      const size = view.getUint32(offset), type = name(offset);
      if (type === 'mdat') { found.set('mdat', {offset, size}); return; }
      assert(size >= 8 && offset + size <= end, `box ${type} bounds`);
      found.set(type, {offset, size});
      if (containers.has(type)) walk(offset + 8, offset + size, depth + 1);
      if (type === 'meta') walk(offset + 12, offset + size, depth + 1);
      if (type === 'stsd') walk(offset + 16, offset + size, depth + 1);
      if (type === 'avc1') walk(offset + 86, offset + size, depth + 1);
      offset += size;
    }
    assert(offset === end, 'boxes fill their parent');
  }
  walk(0, header.length, 0);
  for (const type of ['ftyp', 'moov', 'mvhd', 'tkhd', 'mdhd', 'hdlr', 'vmhd', 'dref', 'stsd', 'avc1', 'avcC', 'stts', 'stss',
    'stsc', 'stsz', 'stco', 'udta', 'meta', 'ilst', '\xa9cmt', 'data', 'mdat']) assert(found.has(type), `MP4 box ${type}`);
  const mdat = found.get('mdat'), total = samples.reduce((sum, sample) => sum + sample.size, 0);
  assert(mdat.offset + 8 === header.length && mdat.size === 8 + total, 'mdat header ends the header');
  assert(view.getUint32(found.get('stco').offset + 16) === header.length, 'chunk offset points at the first sample');
  assert(view.getUint32(found.get('stsz').offset + 16) === samples.length, 'sample count');
  const stss = found.get('stss').offset;
  assert(view.getUint32(stss + 12) === 2 && view.getUint32(stss + 16) === 1 && view.getUint32(stss + 20) === 61, 'sync samples');
  const stts = found.get('stts').offset;
  let ticks = 0;
  for (let i = 0; i < view.getUint32(stts + 12); ++i) ticks += view.getUint32(stts + 16 + 8 * i) * view.getUint32(stts + 20 + 8 * i);
  assert(ticks === 75 * 3000 && view.getUint32(found.get('mdhd').offset + 24) === ticks, 'sample durations');
  assert(!found.has('ctts'), 'no composition offsets for ordered frames');
  const avc = found.get('avcC');
  assert(String(header.subarray(avc.offset + 8, avc.offset + avc.size)) === String(avcC), 'avcC copied unchanged');
  assert(view.getUint16(found.get('avc1').offset + 32) === 1920 && view.getUint16(found.get('avc1').offset + 34) === 1080, 'avc1 size');
  const cmt = found.get('\xa9cmt');
  const data = header.subarray(cmt.offset + 24, cmt.offset + cmt.size);
  assert(String.fromCharCode(...data) === comment, 'JSON comment');
  checks += 4;
}
report(`Zoom video plan and MP4 checks passed (${checks}).`);
var testDone = true;
