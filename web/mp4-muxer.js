// Minimal ISO base media (MP4) writer for one H.264 video track, e.g. from
// WebCodecs with avc.format 'avc' (length-prefixed NAL units plus avcC).
// Layout: ftyp, moov, mdat ("fast start"); all samples form one chunk.
// Only the header is built here; the sample bytes follow it unchanged, so a
// Blob of [header, ...samples] is the complete file without another copy.

const TIMESCALE = 90000;

function bytes(...values) { return Uint8Array.from(values); }
function u16(value) { return bytes(value >>> 8 & 255, value & 255); }
function u32(value) { return bytes(value >>> 24 & 255, value >>> 16 & 255, value >>> 8 & 255, value & 255); }
function i32(value) { return u32(value >>> 0); }
// Box types are four Latin-1 bytes ('©cmt' starts with 0xa9).
function type(name) { return Uint8Array.from(name, character => character.charCodeAt(0)); }
function concat(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
function box(name, ...parts) {
  const body = concat(parts);
  return concat([u32(8 + body.length), type(name), body]);
}
function fullBox(name, version, flags, ...parts) {
  return box(name, bytes(version, flags >>> 16 & 255, flags >>> 8 & 255, flags & 255), ...parts);
}
const MATRIX = concat([0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(u32));

function metadataItem(name, text) {
  // iTunes-style item: UTF-8 'data' (type 1), default locale.
  return box(name, box('data', u32(1), u32(0), new TextEncoder().encode(text)));
}

// samples: [{size, timestamp, key}] in decode order; timestamps in µs.
export function mp4Header({width, height, fps, avcC, samples, title = '', comment = ''}) {
  if (!samples.length) throw new Error('No video samples');
  const ticks = microseconds => Math.round(microseconds * TIMESCALE / 1e6);
  const frameTicks = Math.round(TIMESCALE / fps);
  const presentation = samples.map(sample => ticks(sample.timestamp));
  // Decode times are the sorted presentation times; reordered samples (none
  // in WebCodecs output today) get signed composition offsets.
  const decode = [...presentation].sort((a, b) => a - b);
  const durations = decode.map((time, index) => index + 1 < decode.length ? decode[index + 1] - time : frameTicks);
  const total = decode.at(-1) - decode[0] + frameTicks;
  const runs = [];
  for (const duration of durations) {
    if (runs.length && runs.at(-1)[1] === duration) ++runs.at(-1)[0];
    else runs.push([1, duration]);
  }
  const stts = fullBox('stts', 0, 0, u32(runs.length), ...runs.flatMap(([count, delta]) => [u32(count), u32(delta)]));
  const offsets = presentation.map((time, index) => time - decode[index]);
  const ctts = offsets.some(Boolean)
    ? [fullBox('ctts', 1, 0, u32(offsets.length), ...offsets.flatMap(offset => [u32(1), i32(offset)]))] : [];
  const keys = samples.flatMap((sample, index) => sample.key ? [index + 1] : []);
  const stss = keys.length === samples.length ? [] : [fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32))];
  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(samples.length), u32(1));
  const stsz = fullBox('stsz', 0, 0, u32(0), u32(samples.length), ...samples.map(sample => u32(sample.size)));
  const dataBytes = samples.reduce((sum, sample) => sum + sample.size, 0);
  const compressor = new Uint8Array(32);
  const avc1 = box('avc1', new Uint8Array(6), u16(1), new Uint8Array(16), u16(width), u16(height),
    u32(0x00480000), u32(0x00480000), u32(0), u16(1), compressor, u16(0x18), u16(0xffff),
    box('avcC', avcC), box('pasp', u32(1), u32(1)));
  const stsd = fullBox('stsd', 0, 0, u32(1), avc1);
  const movieDuration = Math.round(total * 1000 / TIMESCALE);
  const udta = title || comment ? [box('udta', fullBox('meta', 0, 0,
    fullBox('hdlr', 0, 0, u32(0), type('mdir'), type('appl'), u32(0), u32(0), bytes(0)),
    box('ilst', ...(title ? [metadataItem('\xa9nam', title)] : []), ...(comment ? [metadataItem('\xa9cmt', comment)] : []))))] : [];
  function moov(chunkOffset) {
    return box('moov',
      fullBox('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(movieDuration), u32(0x00010000), u16(0x0100),
        new Uint8Array(10), MATRIX, new Uint8Array(24), u32(2)),
      box('trak',
        fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(movieDuration), new Uint8Array(8),
          u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width * 65536), u32(height * 65536)),
        box('mdia',
          fullBox('mdhd', 0, 0, u32(0), u32(0), u32(TIMESCALE), u32(total), u16(0x55c4), u16(0)),
          fullBox('hdlr', 0, 0, u32(0), type('vide'), new Uint8Array(12), new TextEncoder().encode('VideoHandler\0')),
          box('minf',
            fullBox('vmhd', 0, 1, new Uint8Array(8)),
            box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1))),
            box('stbl', stsd, stts, ...ctts, ...stss, stsc, stsz, fullBox('stco', 0, 0, u32(1), u32(chunkOffset)))))),
      ...udta);
  }
  const ftyp = box('ftyp', type('isom'), u32(512), type('isom'), type('iso2'), type('avc1'), type('mp41'));
  // stco's value never changes the size of moov.
  const offset = ftyp.length + moov(0).length + 8;
  if (offset + dataBytes > 0xffffffff) throw new Error('Video is larger than 4 GB');
  return concat([ftyp, moov(offset), u32(8 + dataBytes), type('mdat')]);
}
