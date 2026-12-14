// Zoom video geometry. Instead of computing every video frame, the video is
// composed from keyframes at evenly spaced zoom levels (at most one doubling
// apart). A frame between keyframes j and j+1 is keyframe j, scaled up by at
// most 2^delta, with the sharper keyframe j+1 drawn over its centre.
// Keyframes are oversampled by 2^(quality*delta). With quality 1 every frame
// pixel is backed by at least one computed pixel and usually by several
// (anti-aliasing); quality 0.5 halves the pixels and enlarges the outer ring of
// a frame by up to 2^(delta/2) late in each interval, while the sharper next
// keyframe already covers most of the frame.
//
// All keyframes share the target centre. The frame centre starts at the start
// view's centre and approaches the target: the target's offset from the frame
// centre, in frame widths/heights, decays like 2^-z and is zero at the end.
// Keyframes get a margin for that offset, so each covers all frames that use it.
// Every second keyframe (counted back from the last) leaves out its inner
// part ("hole"), which keyframe j+1 always covers: about a quarter of its
// pixels. Holes in consecutive keyframes would nest without end, since j+1's
// hole would need j+2 and so on; alternating keeps three keyframes in use.

export const VIDEO_START = {real: -0.75, imag: 0};
// Real pixels beyond the covered area; the hole stays this far inside the next
// keyframe so that the edge of the next keyframe never shows the hole.
const BORDER = 2, HOLE_INSET = 3;

// Constant zoom speed with a short smooth acceleration and deceleration.
export function zoomEase(u, ramp) {
  u = Math.min(1, Math.max(0, u));
  if (!(ramp > 0)) return u;
  const speed = 1 / (1 - ramp);
  if (u < ramp) return speed * u * u / (2 * ramp);
  if (u <= 1 - ramp) return speed * (u - ramp / 2);
  return 1 - speed * (1 - u) ** 2 / (2 * ramp);
}

// width/height: video raster; zoom: target zoom (> 0); offset: the target
// centre relative to the start view centre, in start-view widths/heights
// (imaginary axis up). Targets outside the start view start at its edge.
export function videoPlan({width, height, zoom, offset, secondsPerLevel = 1, fps = 30, quality = 1, startHold = 0.5, endHold = 1}) {
  if (!(zoom > 0) || !Number.isFinite(zoom)) throw new Error('A zoom video needs a zoom above 0');
  if (!(width > 0 && height > 0 && width % 2 === 0 && height % 2 === 0)) throw new Error('Invalid video size');
  if (!(quality > 0 && quality <= 1)) throw new Error('Invalid video quality');
  const levels = Math.max(1, Math.ceil(zoom - 1e-9)), delta = zoom / levels, oversample = 2 ** (quality * delta);
  const logBase = Math.log2(Math.max(3 / width, 2.5 / height));
  const clamp = value => Math.max(-0.5, Math.min(0.5, Number.isFinite(value) ? value : 0));
  const start = {x: clamp(offset?.x), y: clamp(offset?.y)};
  const end = 2 ** -zoom;
  function offsetAt(z) {
    const decay = z >= zoom ? 0 : Math.max(0, (2 ** -z - end) / (1 - end));
    return {x: start.x * decay, y: start.y * decay};
  }
  const even = value => 2 * Math.ceil(value / 2 - 1e-9);
  const keyframes = [];
  for (let index = 0; index <= levels; ++index) {
    const level = index === levels ? zoom : index * delta, p = offsetAt(level);
    // Real pixels beyond the covered area, still at least BORDER frame
    // pixels when a reduced quality enlarges the keyframe.
    const border = 2 * Math.ceil(BORDER * 2 ** (delta - quality * delta));
    const keyWidth = even(oversample * width * (1 + 2 * Math.abs(p.x)) + border);
    const keyHeight = even(oversample * height * (1 + 2 * Math.abs(p.y)) + border);
    // log2 of the keyframe's pixel spacing, and the app zoom that gives it.
    const logSpacing = logBase - level - quality * delta;
    const keyZoom = Math.log2(Math.max(3 / keyWidth, 2.5 / keyHeight)) - logSpacing;
    keyframes.push({index, level, width: keyWidth, height: keyHeight, zoom: keyZoom, logSpacing, hole: null});
  }
  for (let index = levels - 1; index >= 0; index -= 2) {
    const frame = keyframes[index], next = keyframes[index + 1];
    const ratio = 2 ** (next.logSpacing - frame.logSpacing);
    const halfWidth = next.width * ratio / 2 - HOLE_INSET, halfHeight = next.height * ratio / 2 - HOLE_INSET;
    if (halfWidth > 0 && halfHeight > 0) frame.hole = {x0: frame.width / 2 - halfWidth, x1: frame.width / 2 + halfWidth,
      y0: frame.height / 2 - halfHeight, y1: frame.height / 2 + halfHeight};
  }
  const zoomSeconds = Math.max(1, zoom * secondsPerLevel);
  const zoomFrames = Math.max(2, Math.round(zoomSeconds * fps) + 1);
  const ramp = Math.min(0.3, 1 / zoomSeconds);
  const leading = Math.round(startHold * fps), trailing = Math.round(endHold * fps);
  const frameCount = leading + zoomFrames + trailing;
  function zoomAt(frame) {
    const f = frame - leading;
    if (f <= 0) return 0;
    if (f >= zoomFrames - 1) return zoom;
    return zoom * zoomEase(f / (zoomFrames - 1), ramp);
  }
  // Frames between levels j and j+1 use keyframes j and j+1, plus j+2 when
  // j+1 has a hole (drawKeyframes).
  const interval = z => Math.max(0, Math.min(levels - 1, Math.floor(z / delta + 1e-9)));
  // Where keyframe pixel coordinate (u, v) lands in the frame at zoom z:
  // (x + u*scale, y + v*scale) in frame pixels.
  function placement(keyframe, z) {
    const scale = 2 ** (keyframe.logSpacing - (logBase - z)), p = offsetAt(z);
    return {scale, x: width / 2 + p.x * width - keyframe.width / 2 * scale,
      y: height / 2 - p.y * height - keyframe.height / 2 * scale};
  }
  const pixels = keyframes.reduce((sum, frame) => sum + frame.width * frame.height -
    (frame.hole ? Math.max(0, (frame.hole.x1 - frame.hole.x0) * (frame.hole.y1 - frame.hole.y0)) : 0), 0);
  return {width, height, zoom, fps, quality, levels, delta, oversample, start, keyframes, frameCount, zoomFrames,
    duration: frameCount / fps, pixels, offsetAt, zoomAt, interval, placement,
    drawKeyframes: j => keyframes[j + 1].hole && j + 2 <= levels ? [j, j + 1, j + 2] : [j, j + 1]};
}

// Whether a render job (and its mirrored rows) lies wholly inside a hole.
export function insideHole(hole, job) {
  if (!hole) return false;
  const inside = y => job.x >= hole.x0 && job.x + job.width <= hole.x1 && y >= hole.y0 && y + job.height <= hole.y1;
  return inside(job.y) && (job.mirrorY === null || job.mirrorY === undefined || inside(job.mirrorY));
}

// Pixels of a rectangle outside the hole. Tiles on the hole's edge are computed
// whole, but only these count towards the keyframe's progress, which therefore
// reaches 100% with its last tile.
export function pixelsOutsideHole(hole, x, y, width, height) {
  if (!hole) return width * height;
  const across = Math.min(x + width, hole.x1) - Math.max(x, hole.x0), down = Math.min(y + height, hole.y1) - Math.max(y, hole.y0);
  return width * height - (across > 0 && down > 0 ? across * down : 0);
}

// Whether the running keyframe deserves its own progress ring: it will take at
// least 5 s at its pace so far. The pace counts after 1 s; without any finished
// pixel (reference orbit, first tiles) the ring waits for 3 s.
export const SLOW_KEYFRAME = 5000;
export function slowKeyframe(elapsed, fraction) {
  return fraction > 0 ? elapsed >= 1000 && elapsed / fraction >= SLOW_KEYFRAME : elapsed >= 3000;
}

// Smallest H.264 level whose frame size and macroblock rate fit.
export function avcLevel(width, height, fps) {
  const size = Math.ceil(width / 16) * Math.ceil(height / 16), rate = size * fps;
  const levels = [[0x1f, 3600, 108000], [0x20, 5120, 216000], [0x28, 8192, 245760], [0x2a, 8704, 522240],
    [0x32, 22080, 589824], [0x33, 36864, 983040], [0x34, 36864, 2073600], [0x3c, 139264, 4177920]];
  return (levels.find(([, frames, macroblocks]) => size <= frames && rate <= macroblocks) || levels.at(-1))[0];
}
